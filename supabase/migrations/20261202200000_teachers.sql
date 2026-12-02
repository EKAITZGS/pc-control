-- Centro: la cuenta administradora comparte sus PCs, grupos y avisos con profesores. Un profesor "actúa como" el centro.
create table public.center_members (
  member_id uuid primary key references auth.users(id) on delete cascade,  -- un profesor pertenece a un solo centro
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 200),        -- nombre y correo del profesor, para la lista del administrador
  center_name text not null check (char_length(center_name) <= 80),
  created_at timestamptz not null default now(),
  check (member_id <> owner_id)
);
create index center_members_owner_idx on public.center_members (owner_id);
alter table public.center_members enable row level security;
create policy center_members_read on public.center_members for select to authenticated
  using (member_id = (select auth.uid()) or owner_id = (select auth.uid()));

-- Invitaciones de un solo uso (hash SHA-256; solo la API).
create table public.center_invites (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);
alter table public.center_invites enable row level security;

revoke insert, update, delete on public.center_members from authenticated, anon;
revoke all on public.center_invites from authenticated, anon;
revoke select on public.center_members from anon;

/** La cuenta cuyos datos ve quien ha iniciado sesión: su centro si es profesor, si no él mismo. */
create function public.account_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce((select owner_id from public.center_members where member_id = auth.uid()), auth.uid())
$$;
revoke execute on function public.account_id() from public, anon;
grant execute on function public.account_id() to authenticated, service_role;

-- Solo lectura compartida. Renombrar PCs y el perfil siguen siendo de cada usuario.
alter policy "own plan read" on public.user_subscriptions using (user_id = (select public.account_id()));
alter policy "own devices read" on public.devices using (user_id = (select public.account_id()));
alter policy "own status read" on public.device_status
  using (exists (select 1 from public.devices d where d.id = device_id and d.user_id = (select public.account_id())));
alter policy "own commands read" on public.commands using (user_id = (select public.account_id()));
alter policy "own schedules read" on public.schedules using (user_id = (select public.account_id()));
alter policy device_settings_select_own on public.device_settings using (user_id = (select public.account_id()));
alter policy notifications_select_own on public.notifications using (user_id = (select public.account_id()));
alter policy device_groups_select_own on public.device_groups using (user_id = (select public.account_id()));

-- Canjea una invitación. Solo cuentas vacías: así nadie pierde de vista sus propios PCs ni se encadenan centros.
create function public.join_center(p_code_hash text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  delete from public.center_invites where code_hash = p_code_hash and expires_at > now() returning owner_id into v_owner;
  if v_owner is null then raise exception 'INVALID_CODE' using errcode = 'P0001'; end if;
  if v_owner = p_user
     or exists (select 1 from public.center_members where member_id in (p_user, v_owner) or owner_id = p_user)
     or exists (select 1 from public.devices where user_id = p_user and revoked_at is null)
  then raise exception 'CANNOT_JOIN' using errcode = 'P0001'; end if;
  insert into public.center_members (member_id, owner_id, name, center_name)
    select p_user, v_owner,
      left(coalesce((select display_name from public.profiles where id = p_user), '') || ' · ' || coalesce((select email from auth.users where id = p_user), ''), 200),
      coalesce((select display_name from public.profiles where id = v_owner), 'Centro');
end $$;
revoke execute on function public.join_center(text, uuid) from public, anon, authenticated;
grant execute on function public.join_center(text, uuid) to service_role;

alter publication supabase_realtime add table public.center_members;
