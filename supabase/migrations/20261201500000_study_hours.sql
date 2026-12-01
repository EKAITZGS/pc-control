-- Horas de estudio: dentro de ese horario el modo estudio se activa solo.
alter table public.device_settings
  add column study_from time,
  add column study_to time,
  add constraint device_settings_study_window check ((study_from is null) = (study_to is null));
