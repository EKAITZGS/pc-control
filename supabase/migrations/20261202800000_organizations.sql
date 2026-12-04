-- Organizaciones: centro educativo o empresa. Mismo modelo que ya existe (administrador + responsables con grupos);
-- solo cambia el nombre de las cosas. Todo son columnas nuevas con valor por defecto: lo que ya existe sigue igual.

-- Tipo de organización que se pide (y que heredan sus responsables, para ver los mismos nombres).
alter table public.center_requests add column kind text not null default 'center' check (kind in ('center', 'company'));
alter table public.center_members add column org_kind text not null default 'center' check (org_kind in ('center', 'company'));

-- Quién bloqueó cada PC: solo esa persona o el administrador lo desbloquean (lo comprueba la API).
alter table public.device_settings add column locked_by uuid references auth.users(id) on delete set null;

-- Una invitación ya lleva los grupos que verá el responsable, así no entra sin ver nada.
alter table public.center_invites
  add column all_groups boolean not null default false,
  add column group_ids uuid[] not null default '{}' check (cardinality(group_ids) <= 200);

/** Pide (o vuelve a pedir tras un rechazo) ser centro o empresa. Una organización ya aprobada no se toca. */
create function public.request_org(p_user uuid, p_name text, p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind not in ('center', 'company') then raise exception 'INVALID_KIND' using errcode = 'P0001'; end if;
  insert into public.center_requests (user_id, email, center_name, pcs, kind)
    values (p_user, (select email from auth.users where id = p_user), p_name, 1, p_kind)
    on conflict (user_id) do update set center_name = excluded.center_name, kind = excluded.kind, status = 'pending', created_at = now()
    where public.center_requests.status <> 'approved';
  if not found then raise exception 'ALREADY_CENTER' using errcode = 'P0001'; end if;
end $$;
revoke execute on function public.request_org(uuid, text, text) from public, anon, authenticated;
grant execute on function public.request_org(uuid, text, text) to service_role;

-- Canjea una invitación (mismas reglas que antes) y además aplica sus grupos y el tipo de organización.
create or replace function public.join_center(p_code_hash text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_all boolean; v_groups uuid[];
begin
  delete from public.center_invites where code_hash = p_code_hash and expires_at > now()
    returning owner_id, all_groups, group_ids into v_owner, v_all, v_groups;
  if v_owner is null then raise exception 'INVALID_CODE' using errcode = 'P0001'; end if;
  if v_owner = p_user
     or exists (select 1 from public.center_members where member_id in (p_user, v_owner) or owner_id = p_user)
     or exists (select 1 from public.devices where user_id = p_user and revoked_at is null)
  then raise exception 'CANNOT_JOIN' using errcode = 'P0001'; end if;
  insert into public.center_members (member_id, owner_id, name, center_name, org_kind, all_groups)
    select p_user, v_owner,
      left(coalesce((select display_name from public.profiles where id = p_user), '') || ' · ' || coalesce((select email from auth.users where id = p_user), ''), 200),
      coalesce((select display_name from public.profiles where id = v_owner), 'Centro'),
      coalesce((select kind from public.center_requests where user_id = v_owner), 'center'),
      v_all;
  -- Solo grupos que siguen siendo del administrador (pudo borrar alguno desde que invitó).
  insert into public.center_member_groups (member_id, group_id)
    select p_user, g.id from public.device_groups g where g.user_id = v_owner and g.id = any(v_groups);
end $$;
revoke execute on function public.join_center(text, uuid) from public, anon, authenticated;
grant execute on function public.join_center(text, uuid) to service_role;

-- down (manual, en este orden):
--   restaurar join_center de 20261202200000_teachers.sql (con all_groups = false, como hoy);
--   drop function public.request_org(uuid, text, text);
--   alter table public.center_invites drop column group_ids, drop column all_groups;
--   alter table public.device_settings drop column locked_by;
--   alter table public.center_members drop column org_kind;
--   alter table public.center_requests drop column kind;
