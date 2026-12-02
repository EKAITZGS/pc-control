import { useEffect, useRef, useState } from "react";
import { Check, ScanLine } from "lucide-react";
import { api, errText } from "./api";
import type { Data } from "./data";
import { Header, Sheet } from "./ui";

/** The request code inside a scanned link ("…/#/link?r=ABCD2345"), or null. */
export function requestFromLink(text: string): string | null {
  const m = text.match(/[#?&]r=([A-Za-z0-9-]{8,9})(?:&|$)/);
  return m ? m[1] : null;
}

/** Opened by scanning the QR a PC shows while it is being installed: confirms and sends the pairing code to that PC. */
export function LinkPc({ data, go }: { data: Data; go: (p: string) => void }) {
  const r = new URLSearchParams(location.hash.split("?")[1] ?? "").get("r") ?? "";
  const [group, setGroup] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [done, setDone] = useState(false);
  async function link() {
    setBusy(true); setErr("");
    try { await api("/api/pair-requests/claim", { method: "POST", body: JSON.stringify({ r, group_id: group || null }) }); setDone(true); }
    catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  if (data.center) return <><Header title="Vincular ordenador" back /><p className="notice bad">Solo el administrador de la organización puede vincular ordenadores.</p></>;
  return (
    <>
      <Header title="Vincular ordenador" back />
      <div className="card center-card">
        {done ? (
          <div className="paired"><Check size={32} className="accent" /><p>Enviado. El ordenador se vinculará en unos segundos.</p>
            <button className="btn primary" onClick={() => go("/devices")}>Ver mis ordenadores</button></div>
        ) : (
          <>
            <p className="muted">Vas a vincular a tu cuenta el ordenador que muestra este QR.</p>
            {data.groups.length > 0 && (
              <label className="sheet-form">Grupo (opcional)
                <select value={group} onChange={(e) => setGroup(e.target.value)}>
                  <option value="">Sin grupo</option>
                  {data.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              </label>
            )}
            <button className="btn primary" disabled={busy || !r} onClick={link}>{busy ? <span className="spinner" /> : "Vincular este ordenador"}</button>
            {!r && <p className="notice bad">El enlace no es válido: escanea de nuevo el QR del ordenador.</p>}
            {err && <p className="notice bad">{err}</p>}
          </>
        )}
      </div>
    </>
  );
}

// Chrome on Android has a QR detector; elsewhere the phone's camera app opens the link and lands on LinkPc.
declare const BarcodeDetector: (new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> }) | undefined;

/** In-app scanner for the PC's QR. */
export function ScanButton({ go }: { go: (p: string) => void }) {
  const [open, setOpen] = useState(false), [msg, setMsg] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const supported = typeof BarcodeDetector !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  useEffect(() => {
    if (!open || !supported) return;
    let stop = false, stream: MediaStream | undefined;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const v = video.current!; v.srcObject = stream; await v.play();
        const det = new BarcodeDetector!({ formats: ["qr_code"] });
        while (!stop) {
          const r = (await det.detect(v).catch(() => [])).map((c) => requestFromLink(c.rawValue)).find(Boolean);
          if (r) { setOpen(false); go(`/link?r=${r}`); return; }
          await new Promise((res) => setTimeout(res, 300));
        }
      } catch { setMsg("No se ha podido abrir la cámara. Dale permiso o escanea el QR con la cámara del móvil."); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [open, supported, go]);

  return (
    <>
      <button className="btn primary" onClick={() => { setMsg(""); setOpen(true); }}><ScanLine size={18} /> Escanear QR del ordenador</button>
      {open && (
        <Sheet title="Escanear QR" onClose={() => setOpen(false)}>
          {supported ? <video ref={video} className="scan" playsInline muted />
            : <p className="muted">Este navegador no puede escanear aquí. Abre la cámara del móvil, apunta al QR del ordenador y pulsa el enlace que aparece.</p>}
          {msg && <p className="notice bad">{msg}</p>}
        </Sheet>
      )}
    </>
  );
}
