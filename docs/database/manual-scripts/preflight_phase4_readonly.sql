-- READ ONLY — Phase 4 preflight. Run in Supabase SQL Editor before migration 31.
-- This script does not change data or schema.

-- 1) Required source tables and important columns.
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and (table_name, column_name) in (
    ('users', 'id'), ('users', 'org_id'), ('users', 'email'),
    ('organizations', 'subscription_tier'), ('organizations', 'subscription_status'),
    ('organizations', 'subscription_expires_at'), ('organizations', 'trial_ends_at'),
    ('expenses', 'org_id'), ('expenses', 'treasury_id'),
    ('financial_vouchers', 'org_id'), ('financial_vouchers', 'treasury_id'),
    ('salary_statements', 'org_id'), ('salary_statements', 'status'),
    ('employee_advances', 'org_id'), ('employee_advances', 'status'),
    ('maintenance_tickets', 'org_id'), ('maintenance_ticket_items', 'ticket_id')
  )
order by table_name, ordinal_position;

-- 2) Tenant tables with org_id but RLS disabled (must be reviewed).
select c.relname as table_name
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join information_schema.columns col
  on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'org_id'
where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false
order by c.relname;

-- 3) Tenant tables with RLS enabled but no policies (must be reviewed).
select c.relname as table_name
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join information_schema.columns col
  on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'org_id'
where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = true
  and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
order by c.relname;

-- 4) Auth-to-tenant linking coverage (pre-migration baseline; auth_user_id appears after migration 31).
select
  count(*) as tenant_users,
  count(*) filter (where email is not null) as users_with_email
from public.users;

-- 5) Subscription status distribution and trial records missing expiration.
select subscription_tier, subscription_status,
       count(*) as organizations,
       count(*) filter (where trial_ends_at is null and (subscription_tier = 'trial' or subscription_status = 'trial')) as trials_missing_trial_end,
       count(*) filter (where subscription_status = 'active' and subscription_expires_at is null) as active_paid_missing_expiry
from public.organizations
group by subscription_tier, subscription_status
order by subscription_tier, subscription_status;

-- 6) Branch financial attribution gaps before migration backfill.
select 'expenses' as table_name, count(*) as rows_to_backfill
from public.expenses e
left join public.treasuries t on t.id = e.treasury_id
where t.branch_id is not null
union all
select 'financial_vouchers', count(*)
from public.financial_vouchers v
left join public.treasuries t on t.id = v.treasury_id
where t.branch_id is not null;
