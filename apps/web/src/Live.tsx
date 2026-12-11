import { useEffect, useRef, useState } from "react";
import { Maximize2, Mic, MicOff, MousePointer2, Volume2, VolumeX } from "lucide-react";
import { api, errText } from "./api";

export const liveSupported = typeof window !== "undefined" && "VideoDecoder" in window;

/** Windows virtual-key codes for the non-text keys we forward; printable keys are typed as Unicode instead. */
const VK: Record<string, number> = {
  Enter: 13, Tab: 9, Backspace: 8, Escape: 27, Delete: 46, Insert: 45,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34,
  Shift: 16, Control: 17, Alt: 18, Meta: 91, CapsLock: 20,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123,
};

/** Annex B (00 00 01 start codes) → NAL units. */
export function nalUnits(d: Uint8Array): Uint8Array[] {
  const starts: number[] = [];
  for (let i = 0; i + 2 < d.length; i++) if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1) { starts.push(i + 3); i += 2; }
  return starts.map((s, k) => {
    let end = k + 1 < starts.length ? starts[k + 1] - 3 : d.length;
    if (end > s && d[end - 1] === 0) end--; // 4-byte start code of the next one
    return d.subarray(s, end);
  });
}

/** Length-prefixed (AVCC) access unit, the form every WebCodecs implementation accepts with an avcC description. */
export function toAvcc(nals: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(nals.reduce((n, x) => n + 4 + x.length, 0));
  let o = 0;
  for (const n of nals) { new DataView(out.buffer).setUint32(o, n.length); out.set(n, o + 4); o += 4 + n.length; }
  return out;
}

/** Decoder config from a keyframe's SPS/PPS, or null when they are missing. */
export function configFrom(nals: Uint8Array[]): VideoDecoderConfig | null {
  const sps = nals.find((n) => (n[0] & 31) === 7), pps = nals.find((n) => (n[0] & 31) === 8);
  if (!sps || !pps || sps.length < 4) return null;
  const hex = (b: number) => b.toString(16).padStart(2, "0");
  const avcC = new Uint8Array([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps]);
  return { codec: `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`, description: avcC, optimizeForLatency: true };
}

/** Agent audio chunk (after the flags byte) = [u16 LE sample rate][mono PCM16 LE] → playable buffer. */
export function pcmChunk(b: Uint8Array): { rate: number; samples: Float32Array } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), n = (b.length - 2) >> 1, samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = dv.getInt16(2 + i * 2, true) / 32768;
  return { rate: dv.getUint16(0, true), samples };
}

/**
 * View-only live video of the PC's screen. Opening it starts the capture on the PC; closing it stops it.
 * Status, frame rate and resolution come from the frames actually received. Sound is off until the viewer turns it on.
 */
export function LiveView({ deviceId, name, canControl }: { deviceId: string; name: string; canControl?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), wrap = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false), [err, setErr] = useState(""), [full, setFull] = useState(false);
  const [attempt, setAttempt] = useState(0), [stats, setStats] = useState<{ fps: number; w: number; h: number } | null>(null);
  const [control, setControl] = useState(false), [sound, setSound] = useState(false), [mic, setMic] = useState(false);
  // flag 2 = what the PC plays (speakers), flag 4 = its microphone. Each stream keeps its own play clock so they don't fight.
  const soundOn = useRef(false), micOn = useRef(false), audio = useRef<AudioContext | undefined>(undefined), playAt = useRef<Record<number, number>>({});
  soundOn.current = sound; micOn.current = mic;

  // The AudioContext must be created inside the click (autoplay rules, iPhone).
  const toggle = (kind: "AUDIO" | "MIC", next: boolean, setOn: (v: boolean) => void) => {
    if (next && !audio.current) audio.current = new AudioContext();
    if (next) audio.current?.resume().catch(() => {});
    setOn(next);
    const w = sock.current;
    if (w?.readyState === WebSocket.OPEN) w.send(JSON.stringify({ t: kind, on: next }));
  };
  const play = (flag: number, b: Uint8Array) => {
    const ctx = audio.current;
    if (!ctx || (flag === 2 ? !soundOn.current : !micOn.current)) return;
    const { rate, samples } = pcmChunk(b);
    if (!samples.length) return;
    const now = ctx.currentTime;
    let at = playAt.current[flag] ?? 0;
    if (at < now + 0.05) at = now + 0.2;   // first chunk or a gap: small cushion against jitter
    else if (at > now + 1) return;         // fell 1 s behind: drop to stay in sync with the picture
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.connect(ctx.destination); src.start(at);
    playAt.current[flag] = at + buf.duration;
  };
  useEffect(() => () => { audio.current?.close().catch(() => {}); }, []);
  const sock = useRef<WebSocket | undefined>(undefined), ctrl = useRef(false), lastMove = useRef(0);
  ctrl.current = control && live;

  // ---- remote control: send input over the same live socket (normalized 0..1 of the frame = the whole primary screen) ----
  const send = (events: object[]) => { const w = sock.current; if (w?.readyState === WebSocket.OPEN && events.length) w.send(JSON.stringify({ t: "INPUT", e: events })); };
  const at = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const btn = (b: number) => (b === 2 ? 1 : b === 1 ? 2 : 0); // browser button → 0 left, 1 right, 2 middle
  const onMove = (e: React.PointerEvent) => { if (!ctrl.current) return; const t = performance.now(); if (t - lastMove.current < 15) return; lastMove.current = t; send([{ t: "m", ...at(e) }]); };
  const onDown = (e: React.PointerEvent) => { if (!ctrl.current) return; canvas.current?.focus(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ok */ } send([{ t: "b", b: btn(e.button), down: true, ...at(e) }]); };
  const onUp = (e: React.PointerEvent) => { if (!ctrl.current) return; send([{ t: "b", b: btn(e.button), down: false, ...at(e) }]); };
  const onKey = (e: React.KeyboardEvent) => {
    if (!ctrl.current) return;
    e.preventDefault();
    const down = e.type === "keydown", mod = e.ctrlKey || e.altKey || e.metaKey;
    if (!mod && e.key.length === 1) { if (down) send([{ t: "c", c: e.key }]); return; } // plain text: type the exact character
    const vk = VK[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase().charCodeAt(0) : 0); // shortcuts and named keys: virtual-key
    if (vk) send([{ t: "k", vk, down }]);
  };
  // Wheel must be a non-passive native listener, or the browser scrolls the page instead of the PC.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !control) return;
    const h = (e: WheelEvent) => { if (!ctrl.current) return; e.preventDefault(); send([{ t: "w", d: -Math.round(e.deltaY) }]); };
    c.addEventListener("wheel", h, { passive: false });
    return () => c.removeEventListener("wheel", h);
  }, [control]);

  // iPhone only allows real fullscreen for <video>: there the fixed black overlay (CSS) is what fills the screen.
  function toggleFull() {
    const next = !full;
    setFull(next);
    if (next) wrap.current?.requestFullscreen?.().catch(() => { /* iPhone: CSS overlay only */ });
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  useEffect(() => {
    const off = () => { if (!document.fullscreenElement) setFull(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    document.addEventListener("fullscreenchange", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("fullscreenchange", off); document.removeEventListener("keydown", esc); };
  }, []);

  useEffect(() => {
    let ws: WebSocket | undefined, dec: VideoDecoder | undefined, closed = false, waitKey = true, frames = 0;
    setErr(""); setLive(false); setStats(null);
    // keeps the PC streaming; with sound on the keep-alive repeats it, so the server never forgets
    const ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send(micOn.current ? JSON.stringify({ t: "MIC", on: true }) : soundOn.current ? JSON.stringify({ t: "AUDIO", on: true }) : "ping"), 20_000);
    const meter = setInterval(() => { const c = canvas.current; if (c && frames) setStats({ fps: frames, w: c.width, h: c.height }); frames = 0; }, 1000);
    const fail = (m: string) => { if (!closed) { setErr(m); setLive(false); setStats(null); } };
    (async () => {
      try {
        const { ticket } = await api<{ ticket: string }>(`/api/devices/${deviceId}/live`, { method: "POST" });
        if (closed) return;
        ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/live/${deviceId}?t=${ticket}`);
        ws.binaryType = "arraybuffer";
        sock.current = ws;
        ws.onclose = () => fail("El directo se ha cortado.");
        ws.onopen = () => { if (soundOn.current) ws?.send(JSON.stringify({ t: "AUDIO", on: true })); if (micOn.current) ws?.send(JSON.stringify({ t: "MIC", on: true })); }; // reconnect keeps sound/mic
        ws.onmessage = (e) => {
          const b = new Uint8Array(e.data as ArrayBuffer);
          if (b[0] === 2 || b[0] === 4) { play(b[0], b.subarray(1)); return; }
          const key = b[0] === 1, nals = nalUnits(b.subarray(1));
          if (!dec && key) {
            const cfg = configFrom(nals);
            if (!cfg) return;
            dec = new VideoDecoder({
              output: (f) => {
                const c = canvas.current;
                if (c) { if (c.width !== f.displayWidth) { c.width = f.displayWidth; c.height = f.displayHeight; } c.getContext("2d")!.drawImage(f, 0, 0); }
                f.close(); frames++; setLive(true);
              },
              error: (x) => fail(`Este navegador no puede reproducir el directo (${x.message}).`),
            });
            dec.configure(cfg);
          }
          if (!dec || dec.state !== "configured") return;
          if (dec.decodeQueueSize > 8) waitKey = true; // falling behind: drop until the next keyframe (every 2 s)
          if (waitKey && !key) return;
          waitKey = false;
          dec.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: Math.round(performance.now() * 1000), data: toAvcc(nals) }));
        };
      } catch (e) { fail(errText((e as Error).message)); }
    })();
    return () => { closed = true; clearInterval(ping); clearInterval(meter); sock.current = undefined; ws?.close(); try { dec?.close(); } catch { /* closed */ } };
  }, [deviceId, attempt]);

  return (
    <div className="live">
      <div className="live-bar" role="status">
        <span className={`live-state ${err ? "bad" : live ? "on" : ""}`}><i aria-hidden />{err ? "Desconectado" : live ? "En directo" : "Conectando…"}</span>
        {stats && <span className="muted small">{stats.w} × {stats.h} · {stats.fps} fps</span>}
        <span className="grow" />
        {err && <button className="btn small" onClick={() => setAttempt((n) => n + 1)}>Reconectar</button>}
        {canControl && <button className={`btn small${control ? " primary" : ""}`} disabled={!live}
          onClick={() => { const n = !control; setControl(n); if (n) setTimeout(() => canvas.current?.focus(), 0); }}>
          <MousePointer2 size={16} />{control ? "Dejar de controlar" : "Controlar"}</button>}
        <button className={`btn small${sound ? " primary" : ""}`} disabled={!live} aria-pressed={sound} onClick={() => toggle("AUDIO", !sound, setSound)}>
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}{sound ? "Sonido activado" : "Sonido"}</button>
        <button className={`btn small${mic ? " primary" : ""}`} disabled={!live} aria-pressed={mic} onClick={() => toggle("MIC", !mic, setMic)}>
          {mic ? <Mic size={16} /> : <MicOff size={16} />}{mic ? "Micrófono activado" : "Micrófono"}</button>
        <button className="btn small" disabled={!live} onClick={toggleFull}><Maximize2 size={16} />Pantalla completa</button>
      </div>
      {control && <p className="notice">Controlando el PC: tu ratón y teclado van a su pantalla. Pulsa «Dejar de controlar» para soltarlo.</p>}
      {mic && <p className="notice">Escuchando el micrófono. En la pantalla del PC se muestra un aviso visible mientras esté activo.</p>}
      {err && <p className="notice bad">{err}</p>}
      <div ref={wrap} className={`live-wrap${full ? " live-full" : ""}`} onClick={() => full && toggleFull()}>
        <canvas ref={canvas} aria-label={`Pantalla de ${name} en directo`} className={control ? "controlling" : ""}
          tabIndex={control ? 0 : undefined}
          onPointerMove={onMove} onPointerDown={onDown} onPointerUp={onUp}
          onContextMenu={(e) => { if (control) e.preventDefault(); }} onKeyDown={onKey} onKeyUp={onKey} />
        {!live && !err && <div className="live-wait"><span className="spinner" /> Conectando con el PC…</div>}
        {full && <span className="live-exit">Toca o pulsa Esc para salir</span>}
      </div>
    </div>
  );
}
