-- Falcon ERP Migration 33: public website controls managed by Logixa platform admins.
-- Safe additive configuration: only explicitly public marketing fields are exposed.

create table if not exists public.platform_public_settings (
  id smallint primary key default 1 check (id = 1),
  displayed_user_count integer not null default 0 check (displayed_user_count between 0 and 50000000),
  facebook_page_url text,
  public_likes_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint platform_public_facebook_url_valid check (
    facebook_page_url is null or facebook_page_url ~* '^https://(www\.)?(facebook\.com|fb\.com)/'
  )
);

insert into public.platform_public_settings (id, displayed_user_count, facebook_page_url, public_likes_enabled)
values (1, 0, null, true)
on conflict (id) do nothing;

alter table public.platform_public_settings enable row level security;
drop policy if exists platform_public_settings_read on public.platform_public_settings;
create policy platform_public_settings_read
  on public.platform_public_settings for select to anon, authenticated
  using (id = 1);

revoke all on public.platform_public_settings from anon, authenticated;
grant select (displayed_user_count, facebook_page_url, public_likes_enabled)
  on public.platform_public_settings to anon, authenticated;
grant all on public.platform_public_settings to service_role;
