import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { applyTheme, currentTheme } from "./ui";

applyTheme(currentTheme()); // before the first paint, so a light-theme user never sees a dark flash

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);

if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("/sw.js");

// iOS keeps a home-screen app suspended and resumes the old copy instead of reloading it.
// So on every return to the app (and every 5 min) compare our bundle with the published one and reload if it changed.
if (import.meta.env.PROD) {
  const BUNDLE = /\/assets\/index-[\w-]+\.js/;
  const current = [...document.scripts].map((s) => s.src.match(BUNDLE)?.[0]).find(Boolean);
  const check = async () => {
    try {
      const html = await (await fetch("/", { cache: "no-store" })).text();
      const latest = html.match(BUNDLE)?.[0];
      if (current && latest && latest !== current) location.reload();
    } catch { /* offline: keep the current version */ }
  };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
  setInterval(check, 5 * 60_000);
}
