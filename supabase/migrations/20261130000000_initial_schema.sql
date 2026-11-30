-- PC CONTROL — esquema inicial (fases 1-3).
-- Regla: los usuarios LEEN sus datos con RLS; las escrituras con efectos las hace el Worker con la clave secreta.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

-- ---------- profiles ----------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- ---------- user_subscriptions (planes; sin cobros todavía) ----------
create table public.user_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'premium')),
  max_devices int not null default 3 check (max_devices >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger user_subscriptions_updated_at before update on public.user_subscriptions
  for each row execute function public.set_updated_at();

-- Alta automática de perfil y plan gratuito al registrarse.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
    values (new.id, left(coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)), 80));
  insert into public.user_subscriptions (user_id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- devices ----------
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 64),
  os_version text check (char_length(os_version) <= 128),
  agent_version text check (char_length(agent_version) <= 32),
  wol_mac text check (wol_mac ~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index devices_user_idx on public.devices (user_id) where revoked_at is null;
create trigger devices_updated_at before update on public.devices
  for each row execute function public.set_updated_at();

-- ---------- device_credentials (clave pública del agente; solo el Worker) ----------
create table public.device_credentials (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  algorithm text not null default 'ECDSA_P256_SHA256' check (algorithm = 'ECDSA_P256_SHA256'),
  public_key text not null check (char_length(public_key) between 80 and 400), -- SPKI DER en base64
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index device_credentials_one_active on public.device_credentials (device_id) where revoked_at is null;

-- ---------- device_status (última lectura, 1 fila por dispositivo) ----------
create table public.device_status (
  device_id uuid primary key references public.devices(id) on delete cascade,
  online boolean not null default false,
  last_seen_at timestamptz,
  cpu_percent real check (cpu_percent between 0 and 100),       -- null = no disponible
  ram_used_bytes bigint check (ram_used_bytes >= 0),
  ram_total_bytes bigint check (ram_total_bytes >= 0),
  temperature_c real,
  uptime_seconds bigint check (uptime_seconds >= 0),
  disks jsonb,          -- [{name, total_bytes, free_bytes}]
  system_info jsonb,    -- {hostname, os, cpu_model, ...}
  updated_at timestamptz not null default now()
);

-- ---------- pairing_codes (hash SHA-256, un solo uso; solo el Worker) ----------
create table public.pairing_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  device_id uuid references public.devices(id) on delete set null,
  created_at timestamptz not null default now()
);
create index pairing_codes_user_idx on public.pairing_codes (user_id, created_at desc);

-- ---------- commands (historial de órdenes; incluye el resultado: era 1:1 con command_results) ----------
create table public.commands (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  operation text not null check (operation in ('SHUTDOWN','RESTART','SLEEP','GET_STATUS','GET_METRICS','GET_SYSTEM_INFO')),
  status text not null default 'PENDING'
    check (status in ('PENDING','SENT','RECEIVED','EXECUTING','COMPLETED','FAILED','EXPIRED')),
  client_request_id text check (char_length(client_request_id) <= 64),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  received_at timestamptz,
  executing_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz not null,
  result jsonb,
  error text check (char_length(error) <= 500),
  unique (user_id, client_request_id)
);
create index commands_device_idx on public.commands (device_id, created_at desc);
create index commands_open_idx on public.commands (device_id, expires_at)
  where status in ('PENDING','SENT','RECEIVED','EXECUTING');

-- ---------- activity_logs (auditoría: vinculación, revocación, conexiones) ----------
create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid references public.devices(id) on delete set null,
  event text not null check (char_length(event) <= 64),
  details jsonb,
  created_at timestamptz not null default now()
);
create index activity_logs_user_idx on public.activity_logs (user_id, created_at desc);

-- ---------- RLS ----------
alter table public.profiles enable row level security;
alter table public.user_subscriptions enable row level security;
alter table public.devices enable row level security;
alter table public.device_credentials enable row level security;  -- sin políticas: inaccesible para usuarios
alter table public.device_status enable row level security;
alter table public.pairing_codes enable row level security;       -- sin políticas: inaccesible para usuarios
alter table public.commands enable row level security;
alter table public.activity_logs enable row level security;

create policy "own profile read"   on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "own profile update" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "own plan read"      on public.user_subscriptions for select to authenticated using (user_id = (select auth.uid()));
create policy "own devices read"   on public.devices for select to authenticated using (user_id = (select auth.uid()));
create policy "own devices rename" on public.devices for update to authenticated
  using (user_id = (select auth.uid()) and revoked_at is null) with check (user_id = (select auth.uid()));
create policy "own status read"    on public.device_status for select to authenticated
  using (exists (select 1 from public.devices d where d.id = device_id and d.user_id = (select auth.uid())));
create policy "own commands read"  on public.commands for select to authenticated using (user_id = (select auth.uid()));
create policy "own activity read"  on public.activity_logs for select to authenticated using (user_id = (select auth.uid()));

-- Privilegios por columna: el usuario solo puede cambiar nombre y MAC (nunca user_id ni revoked_at),
-- y solo su display_name.
revoke insert, update, delete on public.profiles, public.user_subscriptions, public.devices,
  public.device_credentials, public.device_status, public.pairing_codes, public.commands, public.activity_logs
  from anon, authenticated;
revoke select on public.device_credentials, public.pairing_codes from anon, authenticated;
revoke select on all tables in schema public from anon;
grant update (name, wol_mac) on public.devices to authenticated;
grant update (display_name) on public.profiles to authenticated;

-- ---------- RPC transaccionales (solo service_role / clave secreta) ----------
create or replace function public.pair_device(
  p_code_hash text, p_public_key text, p_name text, p_os_version text, p_agent_version text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_device uuid; v_max int; v_count int;
begin
  update public.pairing_codes set used_at = now()
    where code_hash = p_code_hash and used_at is null and expires_at > now()
    returning user_id into v_user;
  if v_user is null then raise exception 'INVALID_CODE' using errcode = 'P0001'; end if;

  select max_devices into v_max from public.user_subscriptions where user_id = v_user for update;
  select count(*) into v_count from public.devices where user_id = v_user and revoked_at is null;
  if v_count >= coalesce(v_max, 0) then raise exception 'DEVICE_LIMIT' using errcode = 'P0001'; end if;

  insert into public.devices (user_id, name, os_version, agent_version)
    values (v_user, p_name, p_os_version, p_agent_version) returning id into v_device;
  insert into public.device_credentials (device_id, public_key) values (v_device, p_public_key);
  insert into public.device_status (device_id) values (v_device);
  update public.pairing_codes set device_id = v_device where code_hash = p_code_hash;
  insert into public.activity_logs (user_id, device_id, event) values (v_user, v_device, 'DEVICE_PAIRED');
  return v_device;
end $$;

create or replace function public.unlink_device(p_device_id uuid, p_user_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices set revoked_at = now()
    where id = p_device_id and user_id = p_user_id and revoked_at is null;
  if not found then return false; end if;
  update public.device_credentials set revoked_at = now() where device_id = p_device_id and revoked_at is null;
  update public.device_status set online = false where device_id = p_device_id;
  update public.commands set status = 'EXPIRED', finished_at = now(), error = 'DEVICE_UNLINKED'
    where device_id = p_device_id and status in ('PENDING','SENT','RECEIVED','EXECUTING');
  insert into public.activity_logs (user_id, device_id, event) values (p_user_id, p_device_id, 'DEVICE_UNLINKED');
  return true;
end $$;

revoke execute on function public.pair_device(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.unlink_device(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.pair_device(text, text, text, text, text) to service_role;
grant execute on function public.unlink_device(uuid, uuid) to service_role;

-- Realtime: la app recibe cambios de estado de órdenes y dispositivos (RLS se aplica).
alter publication supabase_realtime add table public.commands, public.device_status;
