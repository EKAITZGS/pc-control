-- Temperatura de la GPU (la de la CPU sigue en temperature_c). null = el equipo no la expone.
alter table public.device_status add column gpu_temperature_c real;
