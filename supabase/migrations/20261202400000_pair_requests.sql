-- Vincular un PC escaneando su QR: el agente pide un código de petición (r), enseña el QR y espera; la app del
-- usuario lo "reclama" y deja ahí un código de vinculación normal, que el agente recoge una sola vez.
-- Solo la API (service_role) toca esta tabla; el código en claro dura como mucho 10 minutos.
create table public.pair_requests (
  r text primary key check (r ~ '^[A-Z0-9]{8}$'),
  poll_hash text not null unique check (poll_hash ~ '^[0-9a-f]{64}$'),  -- sha256 del secreto que solo conoce el agente
  code text,
  expires_at timestamptz not null
);
alter table public.pair_requests enable row level security;
revoke all on public.pair_requests from anon, authenticated;
create index pair_requests_expires_idx on public.pair_requests (expires_at);
