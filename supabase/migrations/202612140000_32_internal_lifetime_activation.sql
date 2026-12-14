-- Falcon ERP Migration 32: internal "lifetime activation" capability.
-- Internal-only: granted exclusively through the Logixa platform-admin API,
-- never offered on the public pricing/signup pages. Additive, no historical data edits.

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
  -- Internal lifetime accounts have no expiry; never treat NULL as expired for them.
  if coalesce(v_org.subscription_status, '') = 'lifetime' then
    return true;
  end if;
  if coalesce(v_org.subscription_status, 'trial') = 'trial' or coalesce(v_org.subscription_tier, 'trial') = 'trial' then
    v_expiry := coalesce(v_org.trial_ends_at, v_org.subscription_expires_at);
    return v_expiry is not null and v_expiry > now();
  end if;
  -- Paid subscriptions must have a recorded expiry; NULL is not an unlimited plan.
  return v_org.subscription_expires_at is not null and v_org.subscription_expires_at > now();
end;
$$;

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
    'active', (coalesce(v_row.subscription_status, '') = 'lifetime'
      or v_row.subscription_status <> 'trial'
      or v_row.trial_ends_at is null
      or v_row.trial_ends_at > now()),
    'activation_code', v_row.activation_code
  );
end;
$$;

-- Lifetime accounts must be re-activatable without a new payment after suspension.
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
  if p_status not in ('active', 'suspended', 'cancelled', 'past_due', 'trial', 'lifetime') then raise exception 'invalid_status'; end if;
  if p_status = 'active' and not exists (
    select 1 from public.organizations o where o.id = p_org_id and (
      coalesce(o.subscription_status, '') = 'lifetime' or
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

-- Grant internal lifetime activation. Only service_role + an active platform admin can call it.
create or replace function public.falcon_admin_set_lifetime(
  p_org_id uuid,
  p_admin_user_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org public.organizations%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role_required';
  end if;
  if not exists (select 1 from public.platform_admins where user_id = p_admin_user_id and is_active = true) then
    raise exception 'platform_admin_required';
  end if;
  select * into v_org from public.organizations where id = p_org_id for update;
  if not found then raise exception 'organization_not_found'; end if;

  update public.organizations set
    subscription_tier = case when coalesce(v_org.subscription_tier, 'trial') = 'trial' then 'standard' else v_org.subscription_tier end,
    subscription_status = 'lifetime',
    subscription_expires_at = null,
    trial_ends_at = null,
    is_active = true,
    updated_at = now()
  where id = p_org_id;

  insert into public.platform_audit_logs(actor_user_id, action, org_id, details)
  values (p_admin_user_id, 'lifetime_activation_granted', p_org_id,
    jsonb_build_object('previous_status', v_org.subscription_status, 'previous_tier', v_org.subscription_tier,
      'reason', nullif(trim(p_reason), '')));

  return jsonb_build_object('success', true, 'org_id', p_org_id, 'status', 'lifetime');
end;
$$;
revoke all on function public.falcon_admin_set_lifetime(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.falcon_admin_set_lifetime(uuid, uuid, text) to service_role;
