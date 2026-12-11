import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AlertTriangle, ChevronLeft, Monitor } from "lucide-react";

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <span className="logo" style={{ fontSize: size }}>
      <Monitor size={size * 1.35} strokeWidth={2.2} className="accent" aria-hidden />
      <span>PC CONTROL</span>
    </span>
  );
}

/**
 * Page header: optional back chevron (phone) or breadcrumbs (computer), eyebrow, title, subtitle and actions.
 * Crumbs are [label, href] pairs; the last one is the current page.
 */
export function Header({ title, back, right, sub, eyebrow, crumbs }: {
  title: ReactNode; back?: boolean; right?: ReactNode; sub?: ReactNode; eyebrow?: ReactNode; crumbs?: [string, string?][];
}) {
  return (
    <header className={`screen-head ${back ? "with-back" : ""}`}>
      {back && <button className="icon-btn back-btn" onClick={() => history.back()} aria-label="Volver"><ChevronLeft size={24} /></button>}
      <div className="titles">
        {crumbs && (
          <nav className="crumbs" aria-label="Ruta">
            {crumbs.map(([label, href], i) => <span key={i}>{href ? <a href={href}>{label}</a> : <span aria-current="page">{label}</span>}</span>)}
          </nav>
        )}
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {sub && <p className="muted sub">{sub}</p>}
      </div>
      <div className="head-right">{right}</div>
    </header>
  );
}

/** A headline number with its context. `of` shows the denominator ("/ 10 equipos"); never pass a made-up value. */
export function MetricCard({ label, value, of, foot, tone = "neutral", onClick }: {
  label: string; value: ReactNode; of?: string; foot?: ReactNode; tone?: "neutral" | "ok" | "warn" | "info" | "bad"; onClick?: () => void;
}) {
  const body = (
    <>
      <span className="metric-label"><span className="metric-dot" aria-hidden />{label}</span>
      <span className="metric-value"><strong>{value}</strong>{of && <span className="muted">{of}</span>}</span>
      {foot && <span className="metric-foot">{foot}</span>}
    </>
  );
  return onClick
    ? <button className={`card metric metric-${tone}`} onClick={onClick}>{body}</button>
    : <div className={`card metric metric-${tone}`}>{body}</div>;
}

export function StatusBadge({ online, label }: { online: boolean; label?: string }) {
  return <span className={`status-badge ${online ? "on" : ""}`}><span className="dot" aria-hidden />{label ?? (online ? "Conectado" : "Desconectado")}</span>;
}

/** Card with a title row (title, optional subtitle and action) used by every dashboard block. */
export function Panel({ title, sub, action, children, className = "" }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card panel ${className}`}>
      <div className="panel-head"><div><h2>{title}</h2>{sub && <p className="muted small">{sub}</p>}</div>{action}</div>
      {children}
    </section>
  );
}

export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <span className="empty-icon" aria-hidden>{icon}</span>}
      <strong>{title}</strong>
      {text && <p className="muted small">{text}</p>}
      {action}
    </div>
  );
}

export function LoadingState({ text }: { text?: string }) {
  // A specific wait ("Consultando el ordenador…") says what is happening; a plain list load shows the shape of what is coming.
  if (!text) return <div className="skeleton" role="status"><span className="sr-only">Cargando…</span><i /><i /><i /></div>;
  return <div className="loading" role="status"><span className="spinner" aria-hidden />{text}</div>;
}

export function ErrorState({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="error-state" role="alert">
      <AlertTriangle size={18} aria-hidden /><span className="grow">{text}</span>
      {retry && <button className="btn small" onClick={retry}>Reintentar</button>}
    </div>
  );
}

/** Accessible tabs (arrow keys move between them). Scrolls sideways on a phone. */
export function Tabs<K extends string>({ tabs, value, onChange, label }: { tabs: [K, string][]; value: K; onChange: (k: K) => void; label: string }) {
  function key(e: KeyboardEvent) {
    const i = tabs.findIndex(([k]) => k === value), d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = tabs[(i + d + tabs.length) % tabs.length][0];
    onChange(next);
    document.getElementById(`tab-${next}`)?.focus();
  }
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={key}>
      {tabs.map(([k, l]) => (
        <button key={k} id={`tab-${k}`} role="tab" aria-selected={value === k} tabIndex={value === k ? 0 : -1}
          className={value === k ? "active" : ""} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

/** Asks before anything that can't be undone or can lose work. */
export function ConfirmDialog({ title, text, confirm, danger, onConfirm, onClose }: {
  title: string; text: ReactNode; confirm: string; danger?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="muted">{text}</p>
      <button className={`btn ${danger ? "danger-fill" : "primary"}`} onClick={() => { onClose(); onConfirm(); }}>{confirm}</button>
      <button className="btn" onClick={onClose}>Cancelar</button>
    </Sheet>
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
  return <div className={`bar ${value != null && value >= 90 ? "hot" : ""}`} role="presentation"><span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>;
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`toggle ${on ? "on" : ""}`} onClick={(e) => { e.stopPropagation(); onChange(!on); }}>
      <span />
    </button>
  );
}

/** Bottom sheet on a phone, centered dialog on a computer. Escape closes it. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !document.fullscreenElement) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className={`sheet ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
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

// ---------- theme: dark by default, light optional, remembered per device ----------
export type Theme = "dark" | "light";
export const currentTheme = (): Theme => (localStorage.getItem("theme") === "light" ? "light" : "dark");
export function applyTheme(t: Theme): Theme {
  localStorage.setItem("theme", t);
  if (t === "light") document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#F4F6F9" : "#0B0D10");
  return t;
}
