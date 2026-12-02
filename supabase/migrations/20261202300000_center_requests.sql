-- Ser "centro" se solicita y lo aprueba el propietario de la plataforma.
-- El propietario se da de alta a mano (el correo no va en el repositorio):
--   insert into public.app_admins select id from auth.users where email = 'CORREO';
create table public.app_admins (user_id uuid primary key references auth.users(id) on delete cascade);
alter table public.app_admins enable row level security;
create policy app_admins_read_own on public.app_admins for select to authenticated using (user_id = (select auth.uid()));

create table public.center_requests (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  center_name text not null check (char_length(center_name) between 1 and 80),
  pcs int not null check (pcs between 1 and 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);
alter table public.center_requests enable row level security;
create policy center_requests_read on public.center_requests for select to authenticated
  using (user_id = (select auth.uid()) or exists (select 1 from public.app_admins a where a.user_id = (select auth.uid())));

revoke insert, update, delete on public.app_admins, public.center_requests from authenticated, anon;
revoke select on public.app_admins, public.center_requests from anon;

/** Pide (o vuelve a pedir tras un rechazo) ser centro. Un centro ya aprobado no se toca. */
create function public.request_center(p_user uuid, p_name text, p_pcs int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.center_requests (user_id, email, center_name, pcs)
    values (p_user, (select email from auth.users where id = p_user), p_name, p_pcs)
    on conflict (user_id) do update set center_name = excluded.center_name, pcs = excluded.pcs, status = 'pending', created_at = now()
    where public.center_requests.status <> 'approved';
  if not found then raise exception 'ALREADY_CENTER' using errcode = 'P0001'; end if;
end $$;

/** El propietario acepta (y fija el límite de ordenadores) o rechaza una solicitud pendiente. */
create function public.decide_center(p_admin uuid, p_user uuid, p_approve boolean, p_max int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if not exists (select 1 from public.app_admins where user_id = p_admin) then raise exception 'NOT_OWNER' using errcode = 'P0001'; end if;
  update public.center_requests set status = case when p_approve then 'approved' else 'rejected' end
    where user_id = p_user and status = 'pending' returning center_name into v_name;
  if v_name is null then raise exception 'NOT_PENDING' using errcode = 'P0001'; end if;
  if p_approve then
    update public.user_subscriptions set plan = 'premium', max_devices = greatest(max_devices, p_max) where user_id = p_user;
    update public.profiles set display_name = v_name where id = p_user;
  end if;
end $$;

revoke execute on function public.request_center(uuid, text, int), public.decide_center(uuid, uuid, boolean, int) from public, anon, authenticated;
grant execute on function public.request_center(uuid, text, int), public.decide_center(uuid, uuid, boolean, int) to service_role;

alter publication supabase_realtime add table public.center_requests;
