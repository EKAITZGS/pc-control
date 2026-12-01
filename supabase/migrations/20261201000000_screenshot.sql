-- Ver la pantalla (solo ver, sin control). La imagen no se guarda aquí: el Durable Object guarda solo la última.
alter table public.commands drop constraint commands_operation_check;
alter table public.commands add constraint commands_operation_check
  check (operation in ('SHUTDOWN','RESTART','SLEEP','GET_STATUS','GET_METRICS','GET_SYSTEM_INFO','LIST_APPS','CLOSE_APP','SCREENSHOT'));
