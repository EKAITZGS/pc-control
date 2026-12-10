-- Compartir un solo PC con otra cuenta, con un código de un solo uso: «solo ver» o «ver y controlar».
-- El invitado ve ese PC junto a los suyos; no puede renombrarlo, moverlo, desvincularlo, programarlo ni invitar.
-- Todo es nuevo salvo cuatro políticas de lectura, que ahora además dejan ver el PC compartido. Deshacer: «down» al final.

create table public.device_shares (
  device_id uuid not null references public.devices(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  can_control boolean not null default false,
  name text not null default '' check (char_length(name) <= 200),  -- nombre y correo del invitado, para la lista del dueño
  created_at timestamptz not null default now(),
  primary key (device_id, user_id)
);
create index device_shares_user_idx on public.device_shares (user_id);
alter table public.device_shares enable row level security;
create policy device_shares_read on public.device_shares for select to authenticated
  using (user_id = (select auth.uid())
    or exists (select 1 from public.devices d where d.id = device_shares.device_id and d.user_id = (select public.account_id())));
revoke insert, update, delete on public.device_shares from authenticated, anon;
revoke select on public.device_shares from anon;

-- Invitaciones (hash SHA-256; solo la API).
create table public.device_invites (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  device_id uuid not null references public.devices(id) on delete cascade,
  can_control boolean not null,
  expires_at timestamptz not null
);
alter table public.device_invites enable row level security;
revoke all on public.device_invites from authenticated, anon;

/** Para RLS: ¿me han compartido este PC? Siempre el usuario de la sesión. */
create function public.shared(p_device uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.device_shares s where s.device_id = p_device and s.user_id = (select auth.uid()));
$$;
revoke execute on function public.shared(uuid) from public, anon;
grant execute on function public.shared(uuid) to authenticated, service_role;

/** Para el Worker: qué puede hacer `p_me` con este PC (no revocado). null = nada. guest = entra por invitación. */
create function public.device_access(p_me uuid, p_device uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.member_sees(p_me, d.user_id, d.group_id)
      then jsonb_build_object('owner', d.user_id, 'control', true, 'guest', false)
      else (select jsonb_build_object('owner', d.user_id, 'control', s.can_control, 'guest', true)
              from public.device_shares s where s.device_id = d.id and s.user_id = p_me) end
  from public.devices d where d.id = p_device and d.revoked_at is null;
$$;
create or replace function public.can_access_device(p_me uuid, p_device uuid) returns boolean
language sql stable security definer set search_path = '' as $$ select public.device_access(p_me, p_device) is not null; $$;

/** Canjea una invitación. Volver a canjear otra del mismo PC cambia el permiso (ver ↔ controlar). */
create function public.join_device(p_code_hash text, p_user uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_device uuid; v_control boolean;
begin
  delete from public.device_invites where code_hash = p_code_hash and expires_at > now()
    returning device_id, can_control into v_device, v_control;
  if v_device is null then raise exception 'INVALID_CODE' using errcode = 'P0001'; end if;
  if exists (select 1 from public.devices d where d.id = v_device and (d.revoked_at is not null or public.member_sees(p_user, d.user_id, d.group_id)))
  then raise exception 'ALREADY_YOURS' using errcode = 'P0001'; end if;
  insert into public.device_shares (device_id, user_id, can_control, name)
    values (v_device, p_user, v_control,
      left(coalesce((select display_name from public.profiles where id = p_user), '') || ' · ' || coalesce((select email from auth.users where id = p_user), ''), 200))
    on conflict (device_id, user_id) do update set can_control = excluded.can_control;
  return v_device;
end $$;
revoke execute on function public.device_access(uuid, uuid), public.join_device(text, uuid) from public, anon, authenticated;
grant execute on function public.device_access(uuid, uuid), public.join_device(text, uuid) to service_role;

-- Lo que ve el invitado: el PC, su estado, sus órdenes y sus ajustes. No programaciones ni avisos (son del dueño).
alter policy "own devices read" on public.devices using (public.sees(user_id, group_id) or public.shared(id));
alter policy "own status read" on public.device_status
  using (exists (select 1 from public.devices d where d.id = device_status.device_id and (public.sees(d.user_id, d.group_id) or public.shared(d.id))));
alter policy "own commands read" on public.commands
  using (exists (select 1 from public.devices d where d.id = commands.device_id and (public.sees(d.user_id, d.group_id) or public.shared(d.id))));
alter policy device_settings_select_own on public.device_settings
  using (exists (select 1 from public.devices d where d.id = device_settings.device_id and (public.sees(d.user_id, d.group_id) or public.shared(d.id))));

alter publication supabase_realtime add table public.device_shares;

-- ---------------------------------------------------------------- down (deshacer)
-- alter publication supabase_realtime drop table public.device_shares;
-- alter policy "own devices read" on public.devices using (public.sees(user_id, group_id));
-- alter policy "own status read" on public.device_status using (exists (select 1 from public.devices d where d.id = device_status.device_id and public.sees(d.user_id, d.group_id)));
-- alter policy "own commands read" on public.commands using (exists (select 1 from public.devices d where d.id = commands.device_id and public.sees(d.user_id, d.group_id)));
-- alter policy device_settings_select_own on public.device_settings using (exists (select 1 from public.devices d where d.id = device_settings.device_id and public.sees(d.user_id, d.group_id)));
-- restaurar can_access_device de 20261202600000_teacher_groups.sql;
-- drop function public.join_device(text, uuid); drop function public.device_access(uuid, uuid); drop function public.shared(uuid);
-- drop table public.device_invites; drop table public.device_shares;
