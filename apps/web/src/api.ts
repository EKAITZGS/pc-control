import { createClient } from "@supabase/supabase-js";

// Public values: the publishable key is meant to ship to browsers; RLS protects the data.
const SUPABASE_URL = "https://pwpivkgtgcrtkgzukitj.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_7QyrKhHy0vlplyG_2MSyBw_Mc6aarxJ";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

export type Device = { id: string; name: string; os_version: string | null; created_at: string };
export type Status = {
  device_id: string; online: boolean; last_seen_at: string | null; cpu_percent: number | null;
  ram_used_bytes: number | null; ram_total_bytes: number | null; temperature_c: number | null;
  uptime_seconds: number | null; disks: { name: string; total_bytes: number; free_bytes: number }[] | null;
  system_info: Record<string, unknown> | null;
};
export type Command = {
  id: string; device_id: string; operation: string; status: string; created_at: string;
  finished_at: string | null; error: string | null; result: Record<string, unknown> | null;
};

/** Calls the PC CONTROL API (same origin) with the current session. Throws with the API error code. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}`, ...init.headers },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}
