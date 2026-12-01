-- Abrir aplicaciones: solo accesos del menú Inicio, elegidos por id (nunca una ruta ni un comando).
alter table public.commands drop constraint commands_operation_check;
alter table public.commands add constraint commands_operation_check
  check (operation in ('SHUTDOWN','RESTART','SLEEP','GET_STATUS','GET_METRICS','GET_SYSTEM_INFO','LIST_APPS','CLOSE_APP','SCREENSHOT','LIST_SHORTCUTS','LAUNCH_APP'));
