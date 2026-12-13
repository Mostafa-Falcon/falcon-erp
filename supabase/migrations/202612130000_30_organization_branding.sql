-- Falcon ERP: per-organization visual identity (additive, non-destructive).
-- Values are validated by the application and again before being applied to CSS.
alter table public.organizations
  add column if not exists brand_primary_color text,
  add column if not exists brand_accent_color text;

comment on column public.organizations.brand_primary_color is
  'Optional tenant primary brand color in #RRGGBB format.';
comment on column public.organizations.brand_accent_color is
  'Optional tenant accent brand color in #RRGGBB format.';
