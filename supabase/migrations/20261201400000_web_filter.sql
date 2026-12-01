-- Webs: bloquear una lista (BLOCK) o "modo estudio", que solo deja entrar a las webs de clase (STUDY).
-- El agente lo aplica con las políticas oficiales de Chrome, Edge, Brave y Firefox.
alter table public.device_settings
  add column web_mode text check (web_mode in ('BLOCK', 'STUDY')),
  add column web_block text[] not null default '{twitch.tv,youtube.com,kick.com,tiktok.com,instagram.com}',
  add column web_allow text[] not null default '{google.com,gstatic.com,googleusercontent.com,office.com,microsoft365.com,microsoftonline.com,live.com,sharepoint.com,wikipedia.org}',
  add constraint device_settings_web_lists check (cardinality(web_block) <= 100 and cardinality(web_allow) <= 100);
