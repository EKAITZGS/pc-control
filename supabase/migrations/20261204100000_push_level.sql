-- Qué avisos recibe cada dispositivo: todos, solo los importantes o ninguno (p. ej. el móvil solo lo grave, el PC de la oficina todo).
alter table public.push_subscriptions
  add column level text not null default 'all' check (level in ('all', 'important', 'none'));
