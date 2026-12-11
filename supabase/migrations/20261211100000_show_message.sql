-- Mostrar un mensaje en una ventana de la pantalla del PC.
alter table public.commands drop constraint commands_operation_check;
alter table public.commands add constraint commands_operation_check
  check (operation in ('SHUTDOWN','RESTART','SLEEP','GET_STATUS','GET_METRICS','GET_SYSTEM_INFO','LIST_APPS','CLOSE_APP','SCREENSHOT','LIST_SHORTCUTS','LAUNCH_APP','OPEN_URL','SHOW_MESSAGE'));
