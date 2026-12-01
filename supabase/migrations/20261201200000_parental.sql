-- Control parental: ajustes por PC, avisos al móvil y sus suscripciones push.
-- Solo la API (clave secreta) escribe; el dueño solo lee lo suyo.

create table public.device_settings (
  device_id uuid primary key references public.devices(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  timezone text not null default 'Europe/Madrid' check (char_length(timezone) <= 64),
  locked boolean not null default false,                       -- bloqueo manual desde el móvil
  tracking boolean not null default false,                     -- registrar apps y juegos
  notify_game_start boolean not null default false,
  notify_game_minutes smallint check (notify_game_minutes between 15 and 720),  -- aviso al llevar X min jugando hoy
  daily_game_limit smallint check (daily_game_limit between 15 and 720),        -- al pasarlo se bloquea
  allowed_from time,                                           -- horario permitido; fuera de él se bloquea
  allowed_to time,
  notify_night boolean not null default false,                 -- uso entre night_from y night_to
  night_from time not null default '23:00',
  night_to time not null default '07:00',
  notify_unlock_attempt boolean not null default true,
  games_extra text[] not null default '{}' check (cardinality(games_extra) <= 50),     -- exe que cuentan como juego
  games_ignored text[] not null default '{}' check (cardinality(games_ignored) <= 50), -- exe que no son juego
  updated_at timestamptz not null default now(),
  check ((allowed_from is null) = (allowed_to is null))
);
alter table public.device_settings enable row level security;
create policy device_settings_select_own on public.device_settings for select using (user_id = auth.uid());
revoke insert, update, delete on public.device_settings from authenticated, anon;

insert into public.device_settings (device_id, user_id) select id, user_id from public.devices on conflict do nothing;

create function public.create_device_settings() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.device_settings (device_id, user_id) values (new.id, new.user_id) on conflict do nothing;
  return new;
end $$;
create trigger devices_create_settings after insert on public.devices for each row execute function public.create_device_settings();

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid references public.devices(id) on delete cascade,
  title text not null check (char_length(title) <= 80),
  body text not null check (char_length(body) <= 240),
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
create policy notifications_select_own on public.notifications for select using (user_id = auth.uid());
revoke insert, update, delete on public.notifications from authenticated, anon;

-- id = sha256(endpoint) truncado: el service worker lo usa para pedir el texto del aviso (el push va sin datos).
create table public.push_subscriptions (
  id text primary key check (id ~ '^[0-9a-f]{32}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null check (char_length(endpoint) <= 1024),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;  -- sin políticas: solo la API

alter publication supabase_realtime add table public.device_settings, public.notifications;
