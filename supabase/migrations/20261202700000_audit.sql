-- Registro de actividad: quién (administrador o qué profesor) mandó cada orden. Vacío en las órdenes antiguas y en las
-- de programaciones. Las demás acciones (ver en directo, cambiar el control parental, asignar aulas) van a activity_logs,
-- que ya existe y solo lee el administrador (RLS user_id = auth.uid()).
-- Deshacer: alter table public.commands drop column actor_id;
alter table public.commands add column actor_id uuid references auth.users(id) on delete set null;
