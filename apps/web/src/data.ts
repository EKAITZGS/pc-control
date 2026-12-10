import { useCallback, useEffect, useState } from "react";
import { api, supabase, TERMS, type CenterRequest, type Device, type Group, type Member, type Note, type OrgKind, type Schedule, type Share, type Status, type Terms } from "./api";

export type Data = {
  loaded: boolean;
  me: string;
  /** Invitations to single PCs: mine (as guest) and the ones I gave on my PCs. */
  shares: Share[];
  devices: Device[];
  groups: Group[];
  notes: Note[];
  /** Set when the signed-in user is a teacher of someone else's center. */
  center: Member | null;
  teachers: Member[];
  /** This account's own request to be a center. */
  myRequest: CenterRequest | null;
  /** Requests waiting for the platform owner; null when the signed-in user is not the owner. */
  pending: CenterRequest[] | null;
  /** Every request, for the owner's Administration screen. */
  requests: CenterRequest[];
  status: Record<string, Status>;
  schedules: Schedule[];
  ops7d: number;
  profile: { display_name: string | null } | null;
  plan: { plan: string; max_devices: number } | null;
  reload: () => Promise<void>;
};

/** The kind of account being used: a teacher/manager inherits it from their organization; a request counts only once approved. */
export function orgOf(d: Data): "personal" | OrgKind {
  if (d.center) return d.center.org_kind ?? "center";
  return d.myRequest?.status === "approved" ? d.myRequest.kind ?? "center" : "personal";
}
export const termsOf = (d: Data): Terms => TERMS[orgOf(d)];

/** Everything the screens show, kept live with Supabase Realtime (RLS applies to the stream too). */
export function useData(): Data {
  const [state, setState] = useState<Omit<Data, "reload">>({
    loaded: false, me: "", shares: [], devices: [], groups: [], notes: [], center: null, teachers: [], myRequest: null, pending: null, requests: [], status: {}, schedules: [], ops7d: 0, profile: null, plan: null,
  });

  const reload = useCallback(async () => {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const me = (await supabase.auth.getSession()).data.session?.user.id ?? "";
    const [d, s, sc, ops, pr, pl, gr, nt, cm, rq, ad, sh] = await Promise.all([
      supabase.from("devices").select("id,name,os_version,created_at,group_id,user_id").is("revoked_at", null).order("created_at"),
      supabase.from("device_status").select("*"),
      supabase.from("schedules").select("*").order("created_at", { ascending: false }),
      supabase.from("commands").select("id", { count: "exact", head: true }).gte("created_at", since),
      supabase.from("profiles").select("display_name").eq("id", me).maybeSingle(),
      supabase.from("user_subscriptions").select("plan,max_devices").maybeSingle(),
      supabase.from("device_groups").select("id,name,settings,user_id").order("name"),
      supabase.from("notifications").select("id,device_id,title,body,created_at,user_id").order("created_at", { ascending: false }).limit(200),
      supabase.from("center_members").select("member_id,owner_id,name,center_name,org_kind,all_groups,center_member_groups(group_id)"),
      supabase.from("center_requests").select("user_id,email,center_name,pcs,kind,status,created_at").order("created_at"),
      supabase.from("app_admins").select("user_id"),
      supabase.from("device_shares").select("device_id,user_id,can_control,name").order("created_at"),
    ]);
    const center = ((cm.data ?? []) as Member[]).find((x) => x.member_id === me) ?? null;
    // Inside a center (the platform owner as support may also have PCs of their own): only that center's things.
    const mine = <T,>(rows: T[] | null) => ((rows ?? []) as (T & { user_id?: string })[]).filter((r) => !center || r.user_id === center.owner_id) as T[];
    const shares = (sh.data ?? []) as Share[];
    setState({
      loaded: true, me, shares,
      // PCs shared with me by invitation are shown too, also inside a center.
      devices: ((d.data ?? []) as Device[]).filter((x) => !center || x.user_id === center.owner_id || shares.some((s) => s.device_id === x.id && s.user_id === me)),
      groups: mine(gr.data) as Group[],
      notes: mine(nt.data) as Note[],
      center,
      teachers: ((cm.data ?? []) as Member[]).filter((x) => x.owner_id === me),
      myRequest: ((rq.data ?? []) as CenterRequest[]).find((x) => x.user_id === me) ?? null,
      requests: ad.data?.length ? ((rq.data ?? []) as CenterRequest[]) : [],
      pending: ad.data?.length ? ((rq.data ?? []) as CenterRequest[]).filter((x) => x.status === "pending") : null,
      status: Object.fromEntries((s.data ?? []).map((x: Status) => [x.device_id, x])),
      schedules: mine(sc.data) as Schedule[],
      ops7d: ops.count ?? 0,
      profile: pr.data, plan: pl.data,
    });
  }, []);

  useEffect(() => {
    reload();
    // An order to a whole class changes hundreds of rows at once: reload once per burst, not once per row.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { pending ??= setTimeout(() => { pending = undefined; reload(); }, 1000); };
    const ch = supabase.channel("pccontrol")
      .on("postgres_changes", { event: "*", schema: "public", table: "device_status" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "commands" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "schedules" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "center_members" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "center_member_groups" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "center_requests" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "device_shares" }, soon)
      .subscribe();
    const t = setInterval(reload, 60_000); // fallback if the realtime socket drops; also refreshes "hace X min"
    return () => { supabase.removeChannel(ch); clearInterval(t); clearTimeout(pending); };
  }, [reload]);

  return { ...state, reload };
}

/** PCs stay quiet until someone looks: while this screen is visible, asks the PC for metrics (they stop 90 s later). */
export function useWatch(deviceId: string | undefined, online: boolean) {
  useEffect(() => {
    if (!deviceId || !online) return;
    const ping = () => { if (document.visibilityState === "visible") api(`/api/devices/${deviceId}/watch`, { method: "POST" }).catch(() => {}); };
    ping();
    const t = setInterval(ping, 60_000);
    document.addEventListener("visibilitychange", ping);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", ping); };
  }, [deviceId, online]);
}

/** Alerts newer than the last visit to the alerts screen (remembered on this phone or computer only). */
const SEEN = "pcc-alerts-seen";
export const lastSeenAlert = () => Number(localStorage.getItem(SEEN) ?? 0);
export const markAlertsSeen = (id: number) => localStorage.setItem(SEEN, String(Math.max(id, lastSeenAlert())));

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
