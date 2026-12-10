-- Sesiones abiertas de la propia cuenta (móvil, navegador…), para cerrar las que se quiera desde Perfil.
-- Cerrar una borra su fila de auth.sessions (y con ella su token de refresco): ese dispositivo ya no puede renovar
-- la sesión y sale en cuanto caduca su token actual (máximo 1 hora). Deshacer: drop de las dos funciones.

create function public.my_sessions()
returns table (id uuid, user_agent text, ip text, created_at timestamptz, last_active timestamptz, current boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.user_agent, host(s.ip), s.created_at, coalesce(s.refreshed_at::timestamptz, s.updated_at, s.created_at),
         s.id::text = (auth.jwt() ->> 'session_id')
  from auth.sessions s where s.user_id = auth.uid()
  order by 5 desc;
$$;

create function public.end_session(p_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from auth.sessions where id = p_id and user_id = auth.uid();
$$;

revoke execute on function public.my_sessions(), public.end_session(uuid) from public, anon;
grant execute on function public.my_sessions(), public.end_session(uuid) to authenticated;
