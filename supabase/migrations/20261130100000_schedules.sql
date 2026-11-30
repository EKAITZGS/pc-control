-- Automatizaciones (fase 6): ejecutadas por el Cron Trigger del Worker, no por el móvil.
create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  operation text not null check (operation in ('SHUTDOWN','RESTART','SLEEP')),
  kind text not null check (kind in ('once','weekly')),
  time_of_day time,                 -- weekly: hora local
  days smallint[],                  -- weekly: 0=domingo … 6=sábado
  timezone text not null default 'Europe/Madrid' check (char_length(timezone) <= 64),
  next_run_at timestamptz,          -- null = no volverá a ejecutarse
  enabled boolean not null default true,
  last_run_at timestamptz,
  last_status text,                 -- estado de la orden que generó la última ejecución
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'once' or (time_of_day is not null and cardinality(days) between 1 and 7 and days <@ array[0,1,2,3,4,5,6]::smallint[]))
);
create index schedules_due_idx on public.schedules (next_run_at) where enabled;
create index schedules_user_idx on public.schedules (user_id, created_at desc);
create trigger schedules_updated_at before update on public.schedules
  for each row execute function public.set_updated_at();

alter table public.schedules enable row level security;
create policy "own schedules read" on public.schedules for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.schedules from anon, authenticated;
revoke select on public.schedules from anon;

-- Qué automatización generó cada orden (null = la lanzó el usuario).
alter table public.commands add column schedule_id uuid references public.schedules(id) on delete set null;

-- Al desvincular un PC, sus automatizaciones dejan de ejecutarse.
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
  update public.schedules set enabled = false, next_run_at = null where device_id = p_device_id;
  insert into public.activity_logs (user_id, device_id, event) values (p_user_id, p_device_id, 'DEVICE_UNLINKED');
  return true;
end $$;

alter publication supabase_realtime add table public.schedules;
