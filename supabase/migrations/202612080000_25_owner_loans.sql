-- =============================================================
-- 202612080000_25_owner_loans.sql
-- استلافات من الغير / قروض صاحب المنشأة
-- Cloud mirror of the local Dexie `owner_loans` table. All writes are
-- org-scoped via the canonical public.current_org_id() helper.
-- =============================================================

create table if not exists public.owner_loans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  lender_id uuid not null references public.contacts(id) on delete restrict,
  loan_number text,
  amount numeric(15,4) not null check (amount > 0),
  loan_date timestamptz not null default now(),
  treasury_id uuid references public.treasuries(id) on delete set null,
  payee_contact_id uuid references public.contacts(id) on delete set null,
  owner_contact_id uuid references public.contacts(id) on delete set null,
  owner_withdrawal_amount numeric(15,4) not null default 0 check (owner_withdrawal_amount >= 0),
  notes text,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  is_reversed boolean not null default false
);

create index if not exists idx_owner_loans_org_date on public.owner_loans(org_id, loan_date desc);
create index if not exists idx_owner_loans_lender on public.owner_loans(lender_id);
create index if not exists idx_owner_loans_treasury on public.owner_loans(treasury_id);
create index if not exists idx_owner_loans_payee on public.owner_loans(payee_contact_id);
create index if not exists idx_owner_loans_owner_contact on public.owner_loans(owner_contact_id);
create index if not exists idx_owner_loans_number on public.owner_loans(org_id, loan_number);

-- Keep updated_at in sync with every local/cloud update.
drop trigger if exists trg_update_timestamp_owner_loans on public.owner_loans;
create trigger trg_update_timestamp_owner_loans
  before update on public.owner_loans
  for each row execute function public.update_timestamp_column();

-- Row Level Security: organizations may only see their own loans.
alter table public.owner_loans enable row level security;

drop policy if exists "t_owner_loans_select" on public.owner_loans;
create policy "t_owner_loans_select" on public.owner_loans
  for select using (org_id = public.current_org_id());

drop policy if exists "t_owner_loans_insert" on public.owner_loans;
create policy "t_owner_loans_insert" on public.owner_loans
  for insert with check (org_id = public.current_org_id());

drop policy if exists "t_owner_loans_update" on public.owner_loans;
create policy "t_owner_loans_update" on public.owner_loans
  for update using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

drop policy if exists "t_owner_loans_delete" on public.owner_loans;
create policy "t_owner_loans_delete" on public.owner_loans
  for delete using (org_id = public.current_org_id());

grant select, insert, update, delete on public.owner_loans to authenticated, anon;
