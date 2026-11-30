-- Ver y cerrar aplicaciones abiertas: dos operaciones nuevas y parámetros por orden (p. ej. {"pid":1234,"force":false}).
alter table public.commands add column params jsonb check (params is null or pg_column_size(params) <= 1024);
alter table public.commands drop constraint commands_operation_check;
alter table public.commands add constraint commands_operation_check
  check (operation in ('SHUTDOWN','RESTART','SLEEP','GET_STATUS','GET_METRICS','GET_SYSTEM_INFO','LIST_APPS','CLOSE_APP'));
