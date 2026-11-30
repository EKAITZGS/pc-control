export interface SupabaseEnv {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string; // sb_secret_… (or legacy service_role JWT). Worker only — never in web or agent.
}

/** PostgREST call with the secret key. Bypasses RLS: callers must check ownership themselves. */
export function db(env: SupabaseEnv, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("apikey", env.SUPABASE_SECRET_KEY);
  if (env.SUPABASE_SECRET_KEY.startsWith("eyJ")) headers.set("Authorization", `Bearer ${env.SUPABASE_SECRET_KEY}`);
  if (init.body) headers.set("Content-Type", "application/json");
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { ...init, headers });
}

export const patch = (env: SupabaseEnv, path: string, body: unknown) =>
  db(env, path, { method: "PATCH", body: JSON.stringify(body), headers: { Prefer: "return=minimal" } });
