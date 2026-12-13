-- Falcon ERP Phase 4: platform administration, durable subscriptions and server-side trial enforcement.
-- Additive migration. Apply to staging first; do not edit historical invoices or balances.


-- Bind Supabase Auth identities to tenant users. Do not trust editable user_metadata.org_id for RLS.
alter table public.users add column if not exists auth_user_id uuid references auth.users(id) on delete set null;
create unique index if not exists users_auth_user_id_unique_idx on public.users(auth_user_id) where auth_user_id is not null;
update public.users u
set auth_user_id = au.id
from auth.users au
where u.auth_user_id is null
  and u.email is not null
  and lower(au.email) = lower(u.email)
  and (nullif(au.raw_user_meta_data ->> 'org_id', '') is null or au.raw_user_meta_data ->> 'org_id' = u.org_id::text);

create or replace function public.falcon_link_auth_user_to_tenant_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_auth_user_id uuid;
begin
  if new.auth_user_id is null and new.email is not null then
    select au.id into v_auth_user_id
    from auth.users au
    where lower(au.email) = lower(new.email)
      and (nullif(au.raw_user_meta_data ->> 'org_id', '') is null or au.raw_user_meta_data ->> 'org_id' = new.org_id::text)
    order by au.created_at desc
    limit 1;
    if v_auth_user_id is not null then new.auth_user_id := v_auth_user_id; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_falcon_link_auth_user_to_tenant_user on public.users;
create trigger trg_falcon_link_auth_user_to_tenant_user
before insert or update of email, org_id on public.users
for each row execute function public.falcon_link_auth_user_to_tenant_user();

create or replace function public.current_org_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select u.org_id from public.users u where u.auth_user_id = auth.uid() and u.is_active = true limit 1),
    (select u.org_id from public.users u where u.id = auth.uid() and u.is_active = true limit 1),
    (select o.id from public.organizations o where o.transport_token = public.request_transport_token() limit 1)
  )
$$;
revoke all on function public.current_org_id() from public;
grant execute on function public.current_org_id() to anon, authenticated;

-- Track partial/full employee advance deductions across payroll periods.
alter table public.employee_advances add column if not exists remaining_amount numeric(15,4);
alter table public.employee_advances add column if not exists deducted_amount numeric(15,4) not null default 0;
alter table public.employee_advances add column if not exists paid_at timestamptz;
update public.employee_advances set remaining_amount = amount where remaining_amount is null;
update public.employee_advances set remaining_amount = 0 where status = 'deducted_from_salary' and coalesce(remaining_amount, amount) > 0;

-- Auditable payroll approval metadata.
alter table public.salary_statements add column if not exists approved_by uuid references public.users(id) on delete set null;
alter table public.salary_statements add column if not exists approved_at timestamptz;
alter table public.salary_statements add column if not exists employee_deduction_amount numeric(15,4) not null default 0;

-- Branch attribution for financial documents that were previously organization-only.
alter table public.expenses add column if not exists branch_id uuid references public.branches(id) on delete set null;
alter table public.financial_vouchers add column if not exists branch_id uuid references public.branches(id) on delete set null;
update public.expenses e set branch_id = t.branch_id
from public.treasuries t where e.treasury_id = t.id and e.branch_id is null and t.branch_id is not null;
update public.financial_vouchers v set branch_id = t.branch_id
from public.treasuries t where v.treasury_id = t.id and v.branch_id is null and t.branch_id is not null;
create index if not exists expenses_org_branch_date_idx on public.expenses(org_id, branch_id, created_at desc);
create index if not exists financial_vouchers_org_branch_date_idx on public.financial_vouchers(org_id, branch_id, created_at desc);

-- Public organization logos are non-sensitive assets; writes are restricted to the owning tenant folder.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('organization-branding', 'organization-branding', true, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists falcon_org_branding_insert on storage.objects;
drop policy if exists falcon_org_branding_update on storage.objects;
drop policy if exists falcon_org_branding_delete on storage.objects;
create policy falcon_org_branding_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'organization-branding' and (storage.foldername(name))[1] = public.current_org_id()::text);
create policy falcon_org_branding_update on storage.objects for update to anon, authenticated
  using (bucket_id = 'organization-branding' and (storage.foldername(name))[1] = public.current_org_id()::text)
  with check (bucket_id = 'organization-branding' and (storage.foldername(name))[1] = public.current_org_id()::text);
create policy falcon_org_branding_delete on storage.objects for delete to anon, authenticated
  using (bucket_id = 'organization-branding' and (storage.foldername(name))[1] = public.current_org_id()::text);

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

create table if not exists public.organization_subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  plan_code text not null check (plan_code in ('monthly', 'annual')),
  payment_type text not null check (payment_type in ('activation', 'renewal')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  activation_fee numeric(12,2) not null default 0 check (activation_fee >= 0),
  renewal_amount numeric(12,2) not null check (renewal_amount >= 0),
  status text not null default 'active' check (status in ('active', 'expired', 'cancelled')),
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (period_end > period_start)
);
create index if not exists organization_subscriptions_org_period_idx
  on public.organization_subscriptions(org_id, period_end desc);

create table if not exists public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.organization_subscriptions(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'EGP' check (currency = 'EGP'),
  payment_method text not null default 'vodafone_cash' check (payment_method in ('vodafone_cash', 'cash', 'bank_transfer', 'other')),
  payment_reference text,
  received_at timestamptz not null default now(),
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists subscription_payments_org_date_idx
  on public.subscription_payments(org_id, received_at desc);

create table if not exists public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  org_id uuid references public.organizations(id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists platform_audit_logs_created_idx on public.platform_audit_logs(created_at desc);

alter table public.platform_admins enable row level security;
alter table public.organization_subscriptions enable row level security;
alter table public.subscription_payments enable row level security;
alter table public.platform_audit_logs enable row level security;
-- Intentionally no client-facing policies: these tables are accessed only by the server API using service_role.

create or replace function public.falcon_org_write_allowed(p_org_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org public.organizations%rowtype;
  v_expiry timestamptz;
begin
  if p_org_id is null or p_org_id is distinct from public.current_org_id() then
    return false;
  end if;
  select * into v_org from public.organizations where id = p_org_id;
  if not found or coalesce(v_org.is_active, false) = false then
    return false;
  end if;
  if coalesce(v_org.subscription_status, '') in ('suspended', 'cancelled', 'past_due') then
    return false;
  end if;
  if coalesce(v_org.subscription_status, 'trial') = 'trial' or coalesce(v_org.subscription_tier, 'trial') = 'trial' then
    v_expiry := coalesce(v_org.trial_ends_at, v_org.subscription_expires_at);
    return v_expiry is not null and v_expiry > now();
  end if;
  -- Paid subscriptions must have a recorded expiry; NULL is not an unlimited plan.
  return v_org.subscription_expires_at is not null and v_org.subscription_expires_at > now();
end;
$$;
revoke all on function public.falcon_org_write_allowed(uuid) from public;
grant execute on function public.falcon_org_write_allowed(uuid) to anon, authenticated;

-- Close tenant tables that were created without RLS in later feature migrations.
-- Only tables with org_id are included; platform billing/audit tables remain server-only.
do $$
declare r record;
begin
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join information_schema.columns col on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'org_id'
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false
      and c.relname not in ('platform_admins', 'organization_subscriptions', 'subscription_payments', 'platform_audit_logs')
  loop
    execute format('alter table public.%I enable row level security', r.relname);
    execute format('drop policy if exists falcon_tenant_select on public.%I', r.relname);
    execute format('drop policy if exists falcon_tenant_insert on public.%I', r.relname);
    execute format('drop policy if exists falcon_tenant_update on public.%I', r.relname);
    execute format('drop policy if exists falcon_tenant_delete on public.%I', r.relname);
    execute format('create policy falcon_tenant_select on public.%I for select using (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_insert on public.%I for insert with check (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_update on public.%I for update using (org_id = public.current_org_id()) with check (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_delete on public.%I for delete using (org_id = public.current_org_id())', r.relname);
  end loop;
end $$;

-- Some feature migrations enabled RLS but did not create policies. Add tenant-only defaults only where a table has no policy at all.
do $$
declare r record;
begin
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join information_schema.columns col on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'org_id'
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = true
      and c.relname not in ('platform_admins', 'organization_subscriptions', 'subscription_payments', 'platform_audit_logs')
      and not exists (select 1 from pg_policy pol where pol.polrelid = c.oid)
  loop
    execute format('create policy falcon_tenant_select on public.%I for select using (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_insert on public.%I for insert with check (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_update on public.%I for update using (org_id = public.current_org_id()) with check (org_id = public.current_org_id())', r.relname);
    execute format('create policy falcon_tenant_delete on public.%I for delete using (org_id = public.current_org_id())', r.relname);
  end loop;
end $$;

-- Add restrictive write policies to every tenant table that has org_id and already uses RLS.
-- SELECT stays available after expiry so customers can review/export their records.
do $$
declare r record;
begin
  for r in
    select n.nspname, c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join information_schema.columns col
      on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'org_id'
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = true
      and c.relname not in ('platform_admins', 'organization_subscriptions', 'subscription_payments', 'platform_audit_logs')
  loop
    execute format('drop policy if exists falcon_trial_insert_guard on %I.%I', r.nspname, r.relname);
    execute format('drop policy if exists falcon_trial_update_guard on %I.%I', r.nspname, r.relname);
    execute format('drop policy if exists falcon_trial_delete_guard on %I.%I', r.nspname, r.relname);
    execute format('create policy falcon_trial_insert_guard on %I.%I as restrictive for insert to anon, authenticated with check (public.falcon_org_write_allowed(org_id))', r.nspname, r.relname);
    execute format('create policy falcon_trial_update_guard on %I.%I as restrictive for update to anon, authenticated using (public.falcon_org_write_allowed(org_id)) with check (public.falcon_org_write_allowed(org_id))', r.nspname, r.relname);
    execute format('create policy falcon_trial_delete_guard on %I.%I as restrictive for delete to anon, authenticated using (public.falcon_org_write_allowed(org_id))', r.nspname, r.relname);
  end loop;
end $$;

-- Ensure maintenance ticket line items are tenant-scoped (the historical migration created the table without policies).
select public.falcon_enable_rls('maintenance_ticket_items');
drop policy if exists falcon_maintenance_items_select on public.maintenance_ticket_items;
drop policy if exists falcon_maintenance_items_insert on public.maintenance_ticket_items;
drop policy if exists falcon_maintenance_items_update on public.maintenance_ticket_items;
drop policy if exists falcon_maintenance_items_delete on public.maintenance_ticket_items;
create policy falcon_maintenance_items_select on public.maintenance_ticket_items for select
  using (exists (select 1 from public.maintenance_tickets mt where mt.id = maintenance_ticket_items.ticket_id and mt.org_id = public.current_org_id()));
create policy falcon_maintenance_items_insert on public.maintenance_ticket_items for insert
  with check (exists (select 1 from public.maintenance_tickets mt where mt.id = maintenance_ticket_items.ticket_id and mt.org_id = public.current_org_id()));
create policy falcon_maintenance_items_update on public.maintenance_ticket_items for update
  using (exists (select 1 from public.maintenance_tickets mt where mt.id = maintenance_ticket_items.ticket_id and mt.org_id = public.current_org_id()))
  with check (exists (select 1 from public.maintenance_tickets mt where mt.id = maintenance_ticket_items.ticket_id and mt.org_id = public.current_org_id()));
create policy falcon_maintenance_items_delete on public.maintenance_ticket_items for delete
  using (exists (select 1 from public.maintenance_tickets mt where mt.id = maintenance_ticket_items.ticket_id and mt.org_id = public.current_org_id()));

-- Child tables without org_id inherit the write gate from their owning document/session.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('journal_entry_lines', 'journal_entries', 'entry_id'),
      ('sales_invoice_items', 'sales_invoices', 'invoice_id'),
      ('purchase_invoice_items', 'purchase_invoices', 'invoice_id'),
      ('product_units', 'products', 'product_id'),
      ('stocktake_items', 'stocktake_sessions', 'session_id'),
      ('maintenance_ticket_items', 'maintenance_tickets', 'ticket_id')
    ) as mappings(child_table, parent_table, fk_column)
  loop
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = r.child_table and c.relkind = 'r' and c.relrowsecurity = true
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = r.child_table and column_name = r.fk_column
    ) then
      execute format('drop policy if exists falcon_trial_child_insert_guard on public.%I', r.child_table);
      execute format('drop policy if exists falcon_trial_child_update_guard on public.%I', r.child_table);
      execute format('drop policy if exists falcon_trial_child_delete_guard on public.%I', r.child_table);
      execute format(
        'create policy falcon_trial_child_insert_guard on public.%I as restrictive for insert to anon, authenticated with check (exists (select 1 from public.%I p where p.id = public.%I.%I and public.falcon_org_write_allowed(p.org_id)))',
        r.child_table, r.parent_table, r.child_table, r.fk_column
      );
      execute format(
        'create policy falcon_trial_child_update_guard on public.%I as restrictive for update to anon, authenticated using (exists (select 1 from public.%I p where p.id = public.%I.%I and public.falcon_org_write_allowed(p.org_id))) with check (exists (select 1 from public.%I p where p.id = public.%I.%I and public.falcon_org_write_allowed(p.org_id)))',
        r.child_table, r.parent_table, r.child_table, r.fk_column, r.parent_table, r.child_table, r.fk_column
      );
      execute format(
        'create policy falcon_trial_child_delete_guard on public.%I as restrictive for delete to anon, authenticated using (exists (select 1 from public.%I p where p.id = public.%I.%I and public.falcon_org_write_allowed(p.org_id)))',
        r.child_table, r.parent_table, r.child_table, r.fk_column
      );
    end if;
  end loop;
end $$;

-- A tenant client must never be able to grant itself a paid tier or extend its own subscription.
create or replace function public.falcon_protect_subscription_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and (
    new.subscription_tier is distinct from old.subscription_tier or
    new.subscription_status is distinct from old.subscription_status or
    new.subscription_expires_at is distinct from old.subscription_expires_at or
    new.trial_ends_at is distinct from old.trial_ends_at or
    new.activation_code is distinct from old.activation_code or
    new.is_active is distinct from old.is_active
  ) then
    raise exception 'Subscription and organization activation fields are managed by Logixa platform administration.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_falcon_protect_subscription_fields on public.organizations;
create trigger trg_falcon_protect_subscription_fields
before update on public.organizations
for each row execute function public.falcon_protect_subscription_fields();

create or replace function public.falcon_admin_activate_subscription(
  p_org_id uuid,
  p_plan_code text,
  p_payment_type text,
  p_amount numeric,
  p_payment_reference text,
  p_admin_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org public.organizations%rowtype;
  v_expected numeric(12,2);
  v_activation_fee numeric(12,2) := 0;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_subscription_id uuid := gen_random_uuid();
  v_payment_id uuid := gen_random_uuid();
  v_has_prior_payment boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role_required';
  end if;
  if not exists (select 1 from public.platform_admins where user_id = p_admin_user_id and is_active = true) then
    raise exception 'platform_admin_required';
  end if;
  if p_plan_code is null or p_payment_type is null or p_plan_code not in ('monthly', 'annual') or p_payment_type not in ('activation', 'renewal') then
    raise exception 'invalid_plan_or_payment_type';
  end if;
  select * into v_org from public.organizations where id = p_org_id for update;
  if not found then raise exception 'organization_not_found'; end if;
  select exists(select 1 from public.subscription_payments where org_id = p_org_id) into v_has_prior_payment;
  if p_payment_type = 'activation' and v_has_prior_payment then
    raise exception 'activation_already_recorded_use_renewal';
  end if;
  if p_payment_type = 'renewal' and not v_has_prior_payment then
    raise exception 'cannot_renew_before_first_activation';
  end if;

  if p_plan_code = 'monthly' then
    v_expected := case when p_payment_type = 'activation' then 900 else 200 end;
    v_activation_fee := case when p_payment_type = 'activation' then 900 else 0 end;
  else
    v_expected := 3000;
  end if;
  if round(coalesce(p_amount, 0), 2) <> v_expected then
    raise exception 'incorrect_payment_amount_expected_%', v_expected;
  end if;

  v_period_start := greatest(now(), coalesce(v_org.subscription_expires_at, now()));
  if p_plan_code = 'monthly' then
    v_period_end := v_period_start + interval '1 month';
  else
    v_period_end := v_period_start + interval '1 year';
  end if;

  insert into public.organization_subscriptions(
    id, org_id, plan_code, payment_type, period_start, period_end,
    activation_fee, renewal_amount, status, recorded_by
  ) values (
    v_subscription_id, p_org_id, p_plan_code, p_payment_type, v_period_start, v_period_end,
    v_activation_fee, case when p_plan_code = 'monthly' then 200 else 3000 end,
    'active', p_admin_user_id
  );
  insert into public.subscription_payments(
    id, subscription_id, org_id, amount, payment_method, payment_reference, recorded_by
  ) values (
    v_payment_id, v_subscription_id, p_org_id, v_expected, 'vodafone_cash', nullif(trim(p_payment_reference), ''), p_admin_user_id
  );
  update public.organizations set
    subscription_tier = 'standard',
    subscription_status = 'active',
    subscription_expires_at = v_period_end,
    is_active = true,
    updated_at = now()
  where id = p_org_id;
  insert into public.platform_audit_logs(actor_user_id, action, org_id, details)
  values (p_admin_user_id, 'subscription_activated', p_org_id,
    jsonb_build_object('plan_code', p_plan_code, 'payment_type', p_payment_type, 'amount', v_expected,
      'period_start', v_period_start, 'period_end', v_period_end, 'subscription_id', v_subscription_id, 'payment_id', v_payment_id));

  return jsonb_build_object('success', true, 'subscription_id', v_subscription_id,
    'payment_id', v_payment_id, 'period_start', v_period_start, 'period_end', v_period_end,
    'amount', v_expected, 'plan_code', p_plan_code);
end;
$$;
revoke all on function public.falcon_admin_activate_subscription(uuid, text, text, numeric, text, uuid) from public, anon, authenticated;
grant execute on function public.falcon_admin_activate_subscription(uuid, text, text, numeric, text, uuid) to service_role;

create or replace function public.falcon_admin_set_organization_status(
  p_org_id uuid,
  p_is_active boolean,
  p_status text,
  p_admin_user_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role_required'; end if;
  if not exists (select 1 from public.platform_admins where user_id = p_admin_user_id and is_active = true) then
    raise exception 'platform_admin_required';
  end if;
  if p_status not in ('active', 'suspended', 'cancelled', 'past_due', 'trial') then raise exception 'invalid_status'; end if;
  if p_status = 'active' and not exists (
    select 1 from public.organizations o where o.id = p_org_id and (
      (o.subscription_tier = 'trial' and coalesce(o.trial_ends_at, o.subscription_expires_at) > now()) or
      (o.subscription_tier <> 'trial' and o.subscription_expires_at is not null and o.subscription_expires_at > now())
    )
  ) then
    raise exception 'payment_required_before_reactivation';
  end if;
  update public.organizations set is_active = p_is_active, subscription_status = p_status, updated_at = now()
  where id = p_org_id;
  if not found then raise exception 'organization_not_found'; end if;
  insert into public.platform_audit_logs(actor_user_id, action, org_id, details)
  values (p_admin_user_id, 'organization_status_changed', p_org_id,
    jsonb_build_object('is_active', p_is_active, 'status', p_status, 'reason', nullif(trim(p_reason), '')));
  return jsonb_build_object('success', true, 'org_id', p_org_id, 'is_active', p_is_active, 'status', p_status);
end;
$$;
revoke all on function public.falcon_admin_set_organization_status(uuid, boolean, text, uuid, text) from public, anon, authenticated;
grant execute on function public.falcon_admin_set_organization_status(uuid, boolean, text, uuid, text) to service_role;

-- Manual bootstrap (run once by the project owner with the real Auth UID):
-- insert into public.platform_admins(user_id, display_name) values ('YOUR_AUTH_USER_UUID', 'Logixa Platform Admin');
