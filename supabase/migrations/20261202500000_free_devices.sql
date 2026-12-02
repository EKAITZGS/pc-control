-- La app es gratuita: sin tope práctico de ordenadores. Los centros siguen con el límite que acepta el propietario.
alter table public.user_subscriptions alter column max_devices set default 100000;
update public.user_subscriptions set max_devices = 100000 where max_devices = 3;
