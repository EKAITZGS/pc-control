-- Grupos (aulas): varios PCs con los mismos ajustes. Solo la API (clave secreta) escribe; el dueño solo lee lo suyo.
create table public.device_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 64),
  settings jsonb not null,  -- los ajustes comunes; se copian a device_settings de cada PC del grupo
  created_at timestamptz not null default now()
);
create index device_groups_user_idx on public.device_groups (user_id);
alter table public.device_groups enable row level security;
create policy device_groups_select_own on public.device_groups for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.device_groups from authenticated, anon;
revoke select on public.device_groups from anon;

-- El usuario no puede cambiar group_id directamente (no está en sus privilegios de columna): lo hace la API.
alter table public.devices add column group_id uuid references public.device_groups(id) on delete set null;
create index devices_group_idx on public.devices (group_id) where revoked_at is null;
