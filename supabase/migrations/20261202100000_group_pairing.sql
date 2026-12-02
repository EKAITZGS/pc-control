-- Código de vinculación de aula: sirve para varios PCs, que entran ya en el grupo con sus ajustes.
alter table public.pairing_codes
  add column group_id uuid references public.device_groups(id) on delete cascade,  -- borrar el grupo anula el código
  add column max_uses int not null default 1 check (max_uses between 1 and 100),
  add column uses int not null default 0 check (uses >= 0);

-- Misma firma que antes (conserva sus permisos: solo service_role). Todo en una transacción: si falla el límite
-- de PCs, el uso del código no se gasta.
create or replace function public.pair_device(
  p_code_hash text, p_public_key text, p_name text, p_os_version text, p_agent_version text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_group uuid; v_device uuid; v_max int; v_count int; v_settings jsonb;
begin
  -- La fila queda bloqueada: dos PCs a la vez nunca gastan el mismo uso. used_at = agotado o anulado.
  update public.pairing_codes set uses = uses + 1, used_at = case when uses + 1 >= max_uses then now() end
    where code_hash = p_code_hash and used_at is null and expires_at > now()
    returning user_id, group_id into v_user, v_group;
  if v_user is null then raise exception 'INVALID_CODE' using errcode = 'P0001'; end if;

  select max_devices into v_max from public.user_subscriptions where user_id = v_user for update;
  select count(*) into v_count from public.devices where user_id = v_user and revoked_at is null;
  if v_count >= coalesce(v_max, 0) then raise exception 'DEVICE_LIMIT' using errcode = 'P0001'; end if;

  insert into public.devices (user_id, name, os_version, agent_version, group_id)
    values (v_user, p_name, p_os_version, p_agent_version, v_group) returning id into v_device;
  insert into public.device_credentials (device_id, public_key) values (v_device, p_public_key);
  insert into public.device_status (device_id) values (v_device);

  if v_group is not null then
    -- El trigger ya creó los ajustes por defecto: se sustituyen por esos mismos con los del grupo encima.
    select to_jsonb(s) || g.settings into v_settings
      from public.device_settings s, public.device_groups g where s.device_id = v_device and g.id = v_group;
    delete from public.device_settings where device_id = v_device;
    insert into public.device_settings select * from jsonb_populate_record(null::public.device_settings, v_settings);
  end if;

  update public.pairing_codes set device_id = v_device where code_hash = p_code_hash;
  insert into public.activity_logs (user_id, device_id, event) values (v_user, v_device, 'DEVICE_PAIRED');
  return v_device;
end $$;
