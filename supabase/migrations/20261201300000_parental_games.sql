-- Horario de juegos (fuera de él se cierran los juegos, el PC sigue usable) y avisos de encendido/apagado.
alter table public.device_settings
  add column games_blocked boolean not null default false,  -- sin juegos (el PC se puede usar)
  add column games_from time,
  add column games_to time,
  add column notify_power_on boolean not null default false,
  add column notify_power_off boolean not null default false,
  add constraint device_settings_games_window check ((games_from is null) = (games_to is null));
