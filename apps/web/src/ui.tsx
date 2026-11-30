import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Monitor } from "lucide-react";

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <span className="logo" style={{ fontSize: size }}>
      <Monitor size={size * 1.35} strokeWidth={2.2} className="accent" aria-hidden />
      <span>PC CONTROL</span>
    </span>
  );
}

/** Screen title row: optional back chevron, centered title on mobile, optional right action. */
export function Header({ title, back, right, sub }: { title: ReactNode; back?: boolean; right?: ReactNode; sub?: ReactNode }) {
  return (
    <header className={`screen-head ${back ? "with-back" : ""}`}>
      {back && <button className="icon-btn" onClick={() => history.back()} aria-label="Volver"><ChevronLeft size={24} /></button>}
      <div className="titles"><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
      <div className="head-right">{right}</div>
    </header>
  );
}

/** Abstract screen art for a PC (CSS only); greyed out when the PC is offline. */
export function PcArt({ online, big }: { online: boolean; big?: boolean }) {
  return (
    <div className={`pc-art ${big ? "big" : ""} ${online ? "" : "off"}`} aria-hidden>
      <div className="screen"><div className="bloom" /></div>
      {big && <><div className="neck" /><div className="foot" /></>}
    </div>
  );
}

export function Dot({ on }: { on: boolean }) {
  return <span className={`dot ${on ? "on" : ""}`} aria-hidden />;
}

export function Bar({ value }: { value: number | null }) {
  return <div className="bar" role="presentation"><span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>;
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`toggle ${on ? "on" : ""}`} onClick={(e) => { e.stopPropagation(); onChange(!on); }}>
      <span />
    </button>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden />
        <div className="sheet-head"><h2>{title}</h2><button className="link" onClick={onClose}>Cerrar</button></div>
        {children}
      </div>
    </div>
  );
}

/**
 * Single-series area sparkline (0-100 scale). 2px line, soft fill, hover/touch crosshair with value + time.
 * Gaps (null) break the line instead of being drawn as 0.
 */
export function Spark({ points, unit = "%", max = 100, label }: {
  points: { ts: number; v: number | null }[]; unit?: string; max?: number; label: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 160, H = 56, pad = 3;
  const valid = points.filter((p) => p.v !== null);
  if (valid.length < 2) return <div className="spark-empty muted">{valid.length ? "Recopilando datos…" : "Sin datos"}</div>;
  const t0 = points[0].ts, t1 = points[points.length - 1].ts || t0 + 1;
  const x = (ts: number) => ((ts - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - pad - (Math.min(v, max) / max) * (H - pad * 2);

  // Split into segments at nulls so missing data is visible as a gap.
  const segs: { ts: number; v: number }[][] = [];
  let cur: { ts: number; v: number }[] = [];
  for (const p of points) {
    if (p.v === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push({ ts: p.ts, v: p.v });
  }
  if (cur.length) segs.push(cur);
  const line = (s: { ts: number; v: number }[]) => s.map((p, i) => `${i ? "L" : "M"}${x(p.ts).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const area = (s: { ts: number; v: number }[]) => `${line(s)}L${x(s[s.length - 1].ts).toFixed(1)},${H}L${x(s[0].ts).toFixed(1)},${H}Z`;

  function move(clientX: number) {
    const r = ref.current!.getBoundingClientRect();
    const ts = t0 + ((clientX - r.left) / r.width) * (t1 - t0);
    let best = 0;
    valid.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(valid[best].ts - ts)) best = i; });
    setHover(best);
  }
  const h = hover !== null ? valid[hover] : null;
  const fmtT = (ts: number) => new Date(ts).toLocaleString("es-ES", t1 - t0 > 86_400_000 ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="spark">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
        aria-label={`${label}: ${valid.length} lecturas, última ${Math.round(valid[valid.length - 1].v!)}${unit}`}
        onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--green)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--green)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {segs.map((s, i) => <path key={`a${i}`} d={area(s)} fill="url(#sparkFill)" />)}
        {segs.map((s, i) => <path key={`l${i}`} d={line(s)} fill="none" stroke="var(--green)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />)}
        {h && <line x1={x(h.ts)} x2={x(h.ts)} y1="0" y2={H} stroke="var(--muted)" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="2 2" />}
      </svg>
      {h && (
        <div className="spark-tip" style={{ left: `${(x(h.ts) / W) * 100}%` }}>
          <strong>{Math.round(h.v!)}{unit}</strong><span>{fmtT(h.ts)}</span>
        </div>
      )}
    </div>
  );
}
