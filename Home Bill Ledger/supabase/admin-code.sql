-- Run this ONCE, after schema.sql, in the Supabase SQL Editor.
-- 1) Replace the text between the quotes with your own secret code (a long phrase only you know).
-- 2) Run it. You will type this code once on the "Admin login" screen to create the admin account.
insert into public.app_settings (key, value)
values ('admin_setup_code', 'MUKAHUMURE Marie Claire')
on conflict (key) do update set value = excluded.value;
