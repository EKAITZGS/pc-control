import type { AgentPolicy } from "@pc-control/protocol";
import { isTimeZone } from "./schedule";
import { db, type SupabaseEnv } from "./supabase";

export type Settings = {
  device_id: string; user_id: string; timezone: string; locked: boolean; tracking: boolean;
  notify_game_start: boolean; notify_game_minutes: number | null; daily_game_limit: number | null;
  allowed_from: string | null; allowed_to: string | null; notify_night: boolean; night_from: string; night_to: string;
  notify_unlock_attempt: boolean; games_extra: string[]; games_ignored: string[];
  games_blocked: boolean; games_from: string | null; games_to: string | null; notify_power_on: boolean; notify_power_off: boolean;
  web_mode: "BLOCK" | "STUDY" | null; web_block: string[]; web_allow: string[]; study_from: string | null; study_to: string | null;
  devices?: { name: string } | null;
};

// ---------- settings sent by the phone ----------

const TIME = /^([01]\d|2[0-3]):[0-5]\d(:00)?$/;
const EXE = /^[\w .()+-]{1,116}\.exe$/i;
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/; // a domain like "twitch.tv" (covers its subdomains)
const BOOLS = ["locked", "tracking", "notify_game_start", "notify_night", "notify_unlock_attempt", "notify_power_on", "notify_power_off", "games_blocked"] as const;
const MINUTES = ["notify_game_minutes", "daily_game_limit"] as const;

/** Validates a partial update from the phone; returns the clean patch or an error code. Unknown keys are rejected. */
export function parseSettingsPatch(raw: unknown): { patch: Record<string, unknown> } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { error: "INVALID_REQUEST" };
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if ((BOOLS as readonly string[]).includes(k)) { if (typeof v !== "boolean") return { error: "INVALID_REQUEST" }; patch[k] = v; }
    else if ((MINUTES as readonly string[]).includes(k)) {
      if (v !== null && !(Number.isInteger(v) && (v as number) >= 15 && (v as number) <= 720)) return { error: "INVALID_MINUTES" };
      patch[k] = v;
    } else if (["allowed_from", "allowed_to", "games_from", "games_to", "study_from", "study_to", "night_from", "night_to"].includes(k)) {
      if (v === null && !k.startsWith("night")) patch[k] = null;
      else if (typeof v === "string" && TIME.test(v)) patch[k] = v.slice(0, 5);
      else return { error: "INVALID_TIME" };
    } else if (k === "timezone") { if (!isTimeZone(v)) return { error: "INVALID_TIMEZONE" }; patch[k] = v; }
    else if (k === "games_extra" || k === "games_ignored") {
      if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === "string" && EXE.test(x))) return { error: "INVALID_REQUEST" };
      patch[k] = [...new Set(v.map((x: string) => x.toLowerCase()))];
    } else if (k === "web_mode") { if (v !== null && v !== "BLOCK" && v !== "STUDY") return { error: "INVALID_REQUEST" }; patch[k] = v; }
    else if (k === "web_block" || k === "web_allow") {
      if (!Array.isArray(v) || v.length > 100 || !v.every((x) => typeof x === "string" && HOST.test(x))) return { error: "INVALID_WEBSITE" };
      patch[k] = [...new Set(v)];
    } else return { error: "INVALID_REQUEST" };
  }
  for (const w of ["allowed", "games", "study"]) // time windows are set or cleared as a pair
    if ((`${w}_from` in patch) !== (`${w}_to` in patch) || (patch[`${w}_from`] === null) !== (patch[`${w}_to`] === null)) return { error: "INVALID_TIME" };
  if (!Object.keys(patch).length) return { error: "INVALID_REQUEST" };
  return { patch };
}

/**
 * Whoever locks owns the lock: only they or the administrator (`account`) can unlock it. Locking again by someone else
 * takes the lock over. Returns the patch to save (with `locked_by`) or LOCKED_BY_OTHER. Patches without `locked` pass as-is.
 */
export function lockPatch(patch: Record<string, unknown>, lockedBy: string | null | undefined, me: string, account: string):
  { patch: Record<string, unknown> } | { error: "LOCKED_BY_OTHER" } {
  if (!("locked" in patch)) return { patch };
  if (patch.locked === true) return { patch: { ...patch, locked_by: me } };
  if (lockedBy && lockedBy !== me && me !== account) return { error: "LOCKED_BY_OTHER" };
  return { patch: { ...patch, locked_by: null } };
}

/** A new group starts from these (same values as the database defaults), so every PC in it ends up identical. */
export const GROUP_DEFAULTS = {
  timezone: "Europe/Madrid", locked: false, tracking: false, notify_game_start: false, notify_game_minutes: null, daily_game_limit: null,
  allowed_from: null, allowed_to: null, notify_night: false, night_from: "23:00", night_to: "07:00", notify_unlock_attempt: true,
  games_extra: [], games_ignored: [], games_blocked: false, games_from: null, games_to: null, notify_power_on: false, notify_power_off: false,
  web_mode: null, web_block: ["twitch.tv", "youtube.com", "kick.com", "tiktok.com", "instagram.com"],
  web_allow: ["google.com", "gstatic.com", "googleusercontent.com", "office.com", "microsoft365.com", "microsoftonline.com", "live.com", "sharepoint.com", "wikipedia.org"],
  study_from: null, study_to: null,
};

/** A PC that leaves its group (or whose group is deleted) drops every rule the group put on it; its time zone stays. */
const { timezone: _keepTimezone, ...groupRules } = GROUP_DEFAULTS;
export const RELEASED_SETTINGS = { ...groupRules, web_block: [], web_allow: [], locked_by: null };

// ---------- local time ----------

/** Local calendar day ("YYYY-MM-DD") and minute of the day in a time zone. */
export function localParts(tz: string, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Is minute m inside [from, to)? Windows may cross midnight (23:00 → 07:00). */
export function inWindow(m: number, from: string, to: string) {
  const a = toMin(from), b = toMin(to);
  return a === b ? true : a < b ? m >= a && m < b : m >= a || m < b;
}

/** What the PC must enforce right now. The whole PC locks only by hand or outside the PC hours; outside game
 *  hours or past the daily game limit only games are closed, so homework still works. */
export function computePolicy(s: Settings, minute: number, gameMinutesToday: number): AgentPolicy {
  const study = s.web_mode === "STUDY" || (!!s.study_from && !!s.study_to && inWindow(minute, s.study_from, s.study_to));
  // Study mode closes games too, not only game websites (a classroom in study mode must not run Rocket League).
  const games_reason = s.games_blocked ? "MANUAL" : study ? "STUDY" : s.games_from && s.games_to && !inWindow(minute, s.games_from, s.games_to) ? "SCHEDULE"
    : s.tracking && s.daily_game_limit && gameMinutesToday >= s.daily_game_limit ? "LIMIT" : null;
  const reason = s.locked ? "MANUAL" : s.allowed_from && s.allowed_to && !inWindow(minute, s.allowed_from, s.allowed_to) ? "SCHEDULE" : null;
  return { lock: reason !== null, reason, block_games: games_reason !== null, games_reason,
    report: s.tracking || s.notify_night || !!(s.allowed_from || s.games_from || s.study_from),
    tracking: s.tracking, games_extra: s.games_extra, games_ignored: s.games_ignored,
    // Study mode (by hand or during study hours) = the parent's list plus well-known game and entertainment sites;
    // everything else stays open.
    // Allowed sites are exceptions the administrator added: they stay open even if a list or study/work mode blocks them.
    // Blocked games also means game websites (Poki, Roblox…): otherwise they just play in the browser.
    web_mode: study || s.web_mode || games_reason ? "BLOCK" : null,
    web_block: [...new Set([...(study || s.web_mode ? s.web_block ?? [] : []), ...(study ? STUDY_BLOCK : []), ...(games_reason ? GAME_SITES : [])])]
      .filter((d) => !(s.web_allow ?? []).includes(d)),
    web_allow: [] };
}

/** Game websites and stores, blocked whenever games are (domains cover their subdomains). */
export const GAME_SITES = [
  "roblox.com", "minecraft.net", "fortnite.com", "epicgames.com", "steampowered.com", "steamcommunity.com", "ea.com", "xbox.com",
  "playstation.com", "nintendo.com", "battle.net", "riotgames.com", "leagueoflegends.com", "playvalorant.com", "gog.com", "itch.io",
  "poki.com", "poki.es", "friv.com", "miniclip.com", "crazygames.com", "y8.com", "coolmathgames.com", "kizi.com", "silvergames.com",
  "kongregate.com", "armorgames.com", "newgrounds.com", "addictinggames.com", "agar.io", "slither.io", "krunker.io", "minijuegos.com",
  "juegos.com", "juegosjuegos.com", "isladejuegos.com", "1001juegos.com", "juegosfriv2017.com", "gamedistribution.com", "now.gg",
];

/** Well-known game and entertainment sites blocked in study mode (domains cover their subdomains). */
export const STUDY_BLOCK = [
  // video, streaming and social
  "youtube.com", "youtu.be", "twitch.tv", "kick.com", "tiktok.com", "instagram.com", "facebook.com", "x.com", "twitter.com", "reddit.com",
  "snapchat.com", "pinterest.com", "threads.net", "bsky.app", "discord.com", "discord.gg", "web.whatsapp.com", "web.telegram.org",
  "netflix.com", "disneyplus.com", "primevideo.com", "max.com", "hbomax.com", "crunchyroll.com", "pluto.tv", "dailymotion.com",
  "atresplayer.com", "mitele.es", "rtve.es", "9gag.com", "spotify.com", "soundcloud.com",
  ...GAME_SITES,
];

// ---------- notifications ----------

export interface PushEnv extends SupabaseEnv { VAPID_PRIVATE_JWK?: string; VAPID_PUBLIC_KEY?: string; ALLOWED_ORIGIN: string }

const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = new TextEncoder();

// Only real browser push services (an endpoint is a URL the server will POST to).
export const PUSH_HOSTS = /^(([a-z0-9-]+\.)*push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

/** Payload-less Web Push ("tickle", same as MI-GYM): the service worker then asks /api/push/next for the text. */
async function tickle(env: PushEnv, endpoint: string): Promise<number> {
  if (!env.VAPID_PRIVATE_JWK || !env.VAPID_PUBLIC_KEY) return 0;
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.ALLOWED_ORIGIN })));
  const key = await crypto.subtle.importKey("jwk", JSON.parse(env.VAPID_PRIVATE_JWK), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${claims}`));
  const res = await fetch(endpoint, { method: "POST", headers: {
    Authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`, TTL: "86400", Urgency: "high", "Content-Length": "0" } });
  return res.status;
}

/** Alerts that still reach a device set to "only important" (the test alert too, so the button proves it works). */
export const IMPORTANT_ALERTS = ["PC CONTROL desactivado", "Intento de desbloqueo", "PC apagado", "Avisos activados"];
export const PUSH_LEVELS = ["all", "important", "none"] as const;
export const pushWanted = (level: string, title: string) => level === "all" || (level === "important" && IMPORTANT_ALERTS.includes(title));

/** Stores the notification (history in the app) and wakes every enabled phone of the account and its teachers
 *  (or only `onlyUser`'s, for the test alert). */
export async function notify(env: PushEnv, userId: string, deviceId: string | null, title: string, body: string, onlyUser?: string) {
  const res = await db(env, "notifications", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: userId, device_id: deviceId, title: title.slice(0, 80), body: body.slice(0, 240) }) });
  if (!res.ok) return console.error("notification insert failed", res.status, await res.text());
  let to = [onlyUser ?? userId];
  if (!onlyUser) {
    // Teachers only hear about PCs in their classrooms (same rule as RLS member_sees); center-wide alerts reach all.
    const m = await db(env, `center_members?owner_id=eq.${userId}&select=member_id,all_groups,center_member_groups(group_id)`);
    const d = deviceId ? await db(env, `devices?id=eq.${deviceId}&select=group_id`) : null;
    const group = d?.ok ? ((await d.json()) as { group_id: string | null }[])[0]?.group_id ?? null : null;
    if (m.ok) to = to.concat(((await m.json()) as { member_id: string; all_groups: boolean; center_member_groups: { group_id: string }[] }[])
      .filter((x) => !deviceId || x.all_groups || (group !== null && x.center_member_groups.some((g) => g.group_id === group)))
      .map((x) => x.member_id));
    else console.error("center members query failed", m.status);
  }
  // shortcut: one request per phone; past ~40 phones in a center the free Workers plan cuts them off, then batch with a queue.
  const subs = await db(env, `push_subscriptions?user_id=in.(${to})&select=id,endpoint,level`);
  for (const s of subs.ok ? ((await subs.json()) as { id: string; endpoint: string; level: string }[]).filter((x) => pushWanted(x.level, title)) : []) {
    const status = await tickle(env, s.endpoint).catch(() => 0);
    if (status === 404 || status === 410) await db(env, `push_subscriptions?id=eq.${s.id}`, { method: "DELETE" }); // phone unsubscribed
  }
}
