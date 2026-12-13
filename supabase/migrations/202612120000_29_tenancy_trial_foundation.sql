-- =============================================================
-- 202612120000_29_tenancy_trial_foundation.sql
-- أساس التعدد (نطاقات/منشآت) وإدارة فترة التجربة.
-- =============================================================

-- 1) حالة الاشتراك والتجربة على المنشأة
alter table public.organizations
  add column if not exists trial_ends_at timestamptz,
  add column if not exists subscription_status text not null default 'trial',
  add column if not exists activation_code text;

update public.organizations
   set trial_ends_at = coalesce(trial_ends_at, now() + interval '48 hours')
 where subscription_status = 'trial' and trial_ends_at is null;

-- 2) النطاقات المرتبطة بالمنشآت
create table if not exists public.organization_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  domain text not null unique,
  is_primary boolean not null default false,
  verified boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists organization_domains_org_idx on public.organization_domains(org_id);

alter table public.organization_domains enable row level security;
drop policy if exists organization_domains_org_isolation on public.organization_domains;
create policy organization_domains_org_isolation on public.organization_domains
  for all using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

-- 3) ربط نطاق المنظومة الحالي بالمنشأة الرئيسية (قابل للتعديل)
insert into public.organization_domains (org_id, domain, is_primary, verified)
select '7902c35a-575b-49a4-8e6b-9425eca2c24a', 'falcon-erp-sys.vercel.app', true, true
where not exists (select 1 from public.organization_domains where domain='falcon-erp-sys.vercel.app');

-- 4) فحص التجربة
create or replace function public.falcon_check_trial(p_org_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.current_org_id();
  v_row public.organizations%rowtype;
begin
  if v_org is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ORG');
  end if;
  if p_org_id is distinct from v_org then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;
  select * into v_row from public.organizations where id = p_org_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;
  return jsonb_build_object(
    'ok', true,
    'status', v_row.subscription_status,
    'trial_ends_at', v_row.trial_ends_at,
    'active', (v_row.subscription_status <> 'trial' or v_row.trial_ends_at is null or v_row.trial_ends_at > now()),
    'activation_code', v_row.activation_code
  );
end;
$$;
grant execute on function public.falcon_check_trial(uuid) to authenticated;
