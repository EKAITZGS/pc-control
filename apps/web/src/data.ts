import { useCallback, useEffect, useState } from "react";
import { supabase, type Device, type Schedule, type Status } from "./api";

export type Data = {
  loaded: boolean;
  devices: Device[];
  status: Record<string, Status>;
  schedules: Schedule[];
  ops7d: number;
  profile: { display_name: string | null } | null;
  plan: { plan: string; max_devices: number } | null;
  reload: () => void;
};

/** Everything the screens show, kept live with Supabase Realtime (RLS applies to the stream too). */
export function useData(): Data {
  const [state, setState] = useState<Omit<Data, "reload">>({
    loaded: false, devices: [], status: {}, schedules: [], ops7d: 0, profile: null, plan: null,
  });

  const reload = useCallback(async () => {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [d, s, sc, ops, pr, pl] = await Promise.all([
      supabase.from("devices").select("id,name,os_version,created_at").is("revoked_at", null).order("created_at"),
      supabase.from("device_status").select("*"),
      supabase.from("schedules").select("*").order("created_at", { ascending: false }),
      supabase.from("commands").select("id", { count: "exact", head: true }).gte("created_at", since),
      supabase.from("profiles").select("display_name").maybeSingle(),
      supabase.from("user_subscriptions").select("plan,max_devices").maybeSingle(),
    ]);
    setState({
      loaded: true,
      devices: d.data ?? [],
      status: Object.fromEntries((s.data ?? []).map((x: Status) => [x.device_id, x])),
      schedules: (sc.data ?? []) as Schedule[],
      ops7d: ops.count ?? 0,
      profile: pr.data, plan: pl.data,
    });
  }, []);

  useEffect(() => {
    reload();
    const ch = supabase.channel("pccontrol")
      .on("postgres_changes", { event: "*", schema: "public", table: "device_status" }, reload)
      .on("postgres_changes", { event: "*", schema: "public", table: "commands" }, reload)
      .on("postgres_changes", { event: "*", schema: "public", table: "schedules" }, reload)
      .subscribe();
    const t = setInterval(reload, 60_000); // fallback if the realtime socket drops; also refreshes "hace X min"
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [reload]);

  return { ...state, reload };
}

/** Minimal hash router: #/devices/abc → ["devices", "abc"]. Keeps the phone's back button working. */
export function useRoute(): [string[], (path: string) => void] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => { setRoute(read()); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return [route, (path) => { location.hash = path; }];
}

export function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    addEventListener("online", on); addEventListener("offline", off);
    return () => { removeEventListener("online", on); removeEventListener("offline", off); };
  }, []);
  return online;
}
