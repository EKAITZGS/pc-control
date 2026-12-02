-- Profesores por aula: un profesor solo ve y controla los PCs (y sus órdenes, ajustes, avisos y programaciones) de las
-- aulas que el centro le asigna, o todo el centro si el administrador marca «todas las aulas».
-- Compatibilidad: los profesores que ya existen conservan lo que veían (all_groups = true). Los nuevos no ven ningún
-- PC hasta que el administrador les asigne aulas. Los PCs del centro sin aula solo los ven quienes tienen «todas».
-- Además: quita privilegios sobrantes que RLS ya bloqueaba (defensa en profundidad).
-- Deshacer: bloque «down» al final.

alter table public.center_members add column all_groups boolean not null default false;
update public.center_members set all_groups = true;

create table public.center_member_groups (
  member_id uuid not null references public.center_members(member_id) on delete cascade,
  group_id uuid not null references public.device_groups(id) on delete cascade,
  primary key (member_id, group_id)
);
create index center_member_groups_group_idx on public.center_member_groups (group_id);
alter table public.center_member_groups enable row level security;
create policy center_member_groups_read on public.center_member_groups for select to authenticated
  using (member_id = (select auth.uid())
    or exists (select 1 from public.center_members m where m.member_id = center_member_groups.member_id and m.owner_id = (select auth.uid())));
revoke insert, update, delete on public.center_member_groups from authenticated, anon;
revoke select on public.center_member_groups from anon;

/** ¿Puede `p_me` ver lo del dueño `p_owner` en el aula `p_group`? El dueño siempre; un profesor solo sus aulas. */
create function public.member_sees(p_me uuid, p_owner uuid, p_group uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_me = p_owner or exists (
    select 1 from public.center_members m
    where m.member_id = p_me and m.owner_id = p_owner
      and (m.all_groups or exists (select 1 from public.center_member_groups g where g.member_id = p_me and g.group_id = p_group)));
$$;
-- Para RLS: siempre el usuario de la sesión (no se puede preguntar por otros).
create function public.sees(p_owner uuid, p_group uuid) returns boolean
language sql stable security definer set search_path = '' as $$ select public.member_sees((select auth.uid()), p_owner, p_group); $$;
-- Para el Worker (clave secreta): ¿puede `p_me` usar este PC (no revocado)?
create function public.can_access_device(p_me uuid, p_device uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.devices d where d.id = p_device and d.revoked_at is null and public.member_sees(p_me, d.user_id, d.group_id));
$$;
revoke execute on function public.member_sees(uuid, uuid, uuid), public.can_access_device(uuid, uuid) from public, anon, authenticated;
grant execute on function public.member_sees(uuid, uuid, uuid), public.can_access_device(uuid, uuid) to service_role;
revoke execute on function public.sees(uuid, uuid) from public, anon;
grant execute on function public.sees(uuid, uuid) to authenticated, service_role;

alter policy "own devices read" on public.devices using (public.sees(user_id, group_id));
alter policy "own status read" on public.device_status
  using (exists (select 1 from public.devices d where d.id = device_status.device_id and public.sees(d.user_id, d.group_id)));
alter policy "own commands read" on public.commands
  using (exists (select 1 from public.devices d where d.id = commands.device_id and public.sees(d.user_id, d.group_id)));
alter policy "own schedules read" on public.schedules
  using (exists (select 1 from public.devices d where d.id = schedules.device_id and public.sees(d.user_id, d.group_id)));
alter policy device_settings_select_own on public.device_settings
  using (exists (select 1 from public.devices d where d.id = device_settings.device_id and public.sees(d.user_id, d.group_id)));
alter policy notifications_select_own on public.notifications
  using (user_id = (select public.account_id())
    and (device_id is null or exists (select 1 from public.devices d where d.id = notifications.device_id and public.sees(d.user_id, d.group_id))));
alter policy device_groups_select_own on public.device_groups using (public.sees(user_id, id));

alter publication supabase_realtime add table public.center_member_groups;

-- Privilegios sobrantes (RLS ya los bloqueaba).
revoke all on public.push_subscriptions from anon, authenticated;
revoke select on public.device_settings, public.notifications from anon;

-- ---------------------------------------------------------------- down (deshacer)
-- alter publication supabase_realtime drop table public.center_member_groups;
-- alter policy "own devices read" on public.devices using (user_id = (select public.account_id()));
-- alter policy "own status read" on public.device_status using (exists (select 1 from public.devices d where d.id = device_id and d.user_id = (select public.account_id())));
-- alter policy "own commands read" on public.commands using (user_id = (select public.account_id()));
-- alter policy "own schedules read" on public.schedules using (user_id = (select public.account_id()));
-- alter policy device_settings_select_own on public.device_settings using (user_id = (select public.account_id()));
-- alter policy notifications_select_own on public.notifications using (user_id = (select public.account_id()));
-- alter policy device_groups_select_own on public.device_groups using (user_id = (select public.account_id()));
-- drop function public.can_access_device(uuid, uuid); drop function public.sees(uuid, uuid); drop function public.member_sees(uuid, uuid, uuid);
-- drop table public.center_member_groups; alter table public.center_members drop column all_groups;
