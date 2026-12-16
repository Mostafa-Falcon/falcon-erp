import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase-admin';

export const runtime = 'nodejs';

async function requirePlatformAdmin(request: Request) {
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return { error: NextResponse.json({ error: 'يلزم تسجيل الدخول أولاً.' }, { status: 401 }) };

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return { error: NextResponse.json({ error: 'إعدادات Supabase العامة غير مكتملة على الخادم.' }, { status: 503 }) };
  }

  const authClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) {
    return { error: NextResponse.json({ error: 'جلسة الدخول غير صالحة أو منتهية.' }, { status: 401 }) };
  }

  const admin = createAdminClient();
  const { data: platformAdmin, error: adminError } = await admin
    .from('platform_admins')
    .select('user_id, display_name')
    .eq('user_id', authData.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (adminError || !platformAdmin) {
    return { error: NextResponse.json({ error: 'هذا الحساب غير مخول لإدارة منصة Logixa.' }, { status: 403 }) };
  }

  return { admin, user: authData.user, platformAdmin };
}

export async function GET(request: Request) {
  try {
    const context = await requirePlatformAdmin(request);
    if ('error' in context) return context.error;

    const url = new URL(request.url);
    const rawOffset = Number(url.searchParams.get('offset') || 0);
    const offset = Number.isSafeInteger(rawOffset) && rawOffset >= 0 ? Math.min(rawOffset, 10_000_000) : 0;
    const pageSize = 250;
    const [organizationResult, activeCountResult, trialCountResult, suspendedCountResult] = await Promise.all([
      context.admin.from('organizations')
        .select('id, name, email, phone, activity_type, subscription_tier, subscription_status, subscription_expires_at, trial_ends_at, is_active, created_at', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(offset, offset + pageSize - 1),
      context.admin.from('organizations').select('id', { count: 'exact', head: true })
        .eq('is_active', true).in('subscription_status', ['active', 'lifetime']),
      context.admin.from('organizations').select('id', { count: 'exact', head: true })
        .eq('subscription_tier', 'trial'),
      context.admin.from('organizations').select('id', { count: 'exact', head: true })
        .or('is_active.eq.false,subscription_status.eq.suspended'),
    ]);
    if (organizationResult.error) throw organizationResult.error;
    if (activeCountResult.error) throw activeCountResult.error;
    if (trialCountResult.error) throw trialCountResult.error;
    if (suspendedCountResult.error) throw suspendedCountResult.error;
    const organizations = organizationResult.data || [];

    const orgIds = (organizations || []).map((org) => org.id);
    let subscriptions: Record<string, unknown>[] = [];
    let payments: Record<string, unknown>[] = [];
    let tenantUsers: Record<string, unknown>[] = [];
    let branches: Record<string, unknown>[] = [];
    const publicSettingsPromise = context.admin.from('platform_public_settings')
      .select('displayed_user_count, facebook_page_url, public_likes_enabled, updated_at')
      .eq('id', 1).maybeSingle();
    const auditResultPromise = context.admin.from('platform_audit_logs')
      .select('id, actor_user_id, action, org_id, details, created_at')
      .order('created_at', { ascending: false }).limit(30);
    if (orgIds.length) {
      const [subscriptionResult, paymentResult, userResult, branchResult] = await Promise.all([
        context.admin.from('organization_subscriptions')
          .select('id, org_id, plan_code, payment_type, period_start, period_end, status, activation_fee, renewal_amount, created_at')
          .in('org_id', orgIds)
          .order('created_at', { ascending: false }),
        context.admin.from('subscription_payments')
          .select('id, org_id, subscription_id, amount, payment_method, payment_reference, received_at')
          .in('org_id', orgIds)
          .order('received_at', { ascending: false }),
        context.admin.from('users')
          .select('id, org_id, full_name, email, phone, role, is_active')
          .in('org_id', orgIds),
        context.admin.from('branches')
          .select('id, org_id, name, is_main, is_active')
          .in('org_id', orgIds),
      ]);
      if (subscriptionResult.error) throw subscriptionResult.error;
      if (paymentResult.error) throw paymentResult.error;
      if (userResult.error) throw userResult.error;
      if (branchResult.error) throw branchResult.error;
      subscriptions = subscriptionResult.data || [];
      payments = paymentResult.data || [];
      tenantUsers = userResult.data || [];
      branches = branchResult.data || [];
    }

    const latestByOrg = new Map<string, Record<string, unknown>>();
    for (const subscription of subscriptions) {
      const orgId = String(subscription.org_id);
      if (!latestByOrg.has(orgId)) latestByOrg.set(orgId, subscription);
    }
    const paymentByOrg = new Map<string, Record<string, unknown>>();
    for (const payment of payments) {
      const orgId = String(payment.org_id);
      if (!paymentByOrg.has(orgId)) paymentByOrg.set(orgId, payment);
    }

    const [publicSettingsResult, auditResult] = await Promise.all([publicSettingsPromise, auditResultPromise]);
    if (auditResult.error) throw auditResult.error;

    const rows = (organizations || []).map((org) => {
      const orgUsers = tenantUsers.filter((user) => user.org_id === org.id);
      const orgBranches = branches.filter((branch) => branch.org_id === org.id);
      const owner = orgUsers.find((user) => user.role === 'owner' && user.is_active !== false) || orgUsers.find((user) => user.role === 'owner') || null;
      return {
        ...org,
        owner: owner ? { id: owner.id, full_name: owner.full_name, email: owner.email, phone: owner.phone } : null,
        users_count: orgUsers.length,
        active_users_count: orgUsers.filter((user) => user.is_active !== false).length,
        branches_count: orgBranches.length,
        active_branches_count: orgBranches.filter((branch) => branch.is_active !== false).length,
        branches: orgBranches,
        latest_subscription: latestByOrg.get(org.id) || null,
        latest_payment: paymentByOrg.get(org.id) || null,
      };
    });

    return NextResponse.json({
      organizations: rows,
      auditLogs: auditResult.data || [],
      publicSettings: publicSettingsResult.data || { displayed_user_count: 0, facebook_page_url: null, public_likes_enabled: true },
      pagination: { offset, pageSize, total: organizationResult.count || 0 },
      summary: {
        total: organizationResult.count || 0,
        active: activeCountResult.count || 0,
        trials: trialCountResult.count || 0,
        suspended: suspendedCountResult.count || 0,
      },
    });
  } catch (error) {
    console.error('[platform-admin] GET failed:', error);
    return NextResponse.json({ error: 'تعذر تحميل بيانات إدارة المنصة.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const context = await requirePlatformAdmin(request);
    if ('error' in context) return context.error;

    const body = await request.json() as {
      action?: string;
      orgId?: string;
      planCode?: 'monthly' | 'annual';
      paymentType?: 'activation' | 'renewal';
      amount?: number;
      paymentReference?: string;
      isActive?: boolean;
      status?: 'active' | 'suspended' | 'cancelled' | 'past_due' | 'trial';
      reason?: string;
      displayedUserCount?: number;
      facebookPageUrl?: string | null;
      publicLikesEnabled?: boolean;
    };

    if (body.action === 'save_public_site_settings') {
      const count = body.displayedUserCount;
      const pageUrl = body.facebookPageUrl?.trim() || null;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 50_000_000) {
        return NextResponse.json({ error: 'عدد المستخدمين يجب أن يكون رقمًا صحيحًا بين صفر و50 مليون.' }, { status: 400 });
      }
      if (pageUrl && (!/^https:\/\/(www\.)?(facebook\.com|fb\.com)\//i.test(pageUrl) || pageUrl.length > 500)) {
        return NextResponse.json({ error: 'رابط Facebook غير صالح. استخدم رابط صفحة يبدأ بـ https://facebook.com/.' }, { status: 400 });
      }
      if (typeof body.publicLikesEnabled !== 'boolean') {
        return NextResponse.json({ error: 'حالة إظهار رابط صفحة Facebook غير محددة.' }, { status: 400 });
      }
      const { error } = await context.admin.from('platform_public_settings').upsert({
        id: 1,
        displayed_user_count: count,
        facebook_page_url: pageUrl,
        public_likes_enabled: body.publicLikesEnabled,
        updated_at: new Date().toISOString(),
        updated_by: context.user.id,
      }, { onConflict: 'id' });
      if (error) throw error;
      const { error: auditError } = await context.admin.from('platform_audit_logs').insert({
        actor_user_id: context.user.id,
        action: 'public_site_settings_updated',
        org_id: null,
        details: { displayed_user_count: count, facebook_page_url: pageUrl, public_likes_enabled: body.publicLikesEnabled },
      });
      if (auditError) {
        console.error('[platform-admin] Public settings audit write failed:', auditError);
        return NextResponse.json({ error: 'تم حفظ الإعدادات، لكن تعذر تسجيل العملية في سجل التدقيق. راجع السجل قبل إعادة المحاولة.' }, { status: 500 });
      }
      return NextResponse.json({ success: true });
    }

    if (!body.orgId || !/^[0-9a-f-]{36}$/i.test(body.orgId)) {
      return NextResponse.json({ error: 'معرّف المنشأة غير صالح.' }, { status: 400 });
    }

    if (body.action === 'activate_subscription') {
      if (!body.planCode || !body.paymentType || !Number.isFinite(body.amount)) {
        return NextResponse.json({ error: 'بيانات الاشتراك أو الدفع غير مكتملة.' }, { status: 400 });
      }
      const { data, error } = await context.admin.rpc('falcon_admin_activate_subscription', {
        p_org_id: body.orgId,
        p_plan_code: body.planCode,
        p_payment_type: body.paymentType,
        p_amount: body.amount,
        p_payment_reference: body.paymentReference || null,
        p_admin_user_id: context.user.id,
      });
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      return NextResponse.json({ success: true, data });
    }

    if (body.action === 'set_lifetime') {
      const { data, error } = await context.admin.rpc('falcon_admin_set_lifetime', {
        p_org_id: body.orgId,
        p_admin_user_id: context.user.id,
        p_reason: body.reason || 'منح تفعيل مدى الحياة — استخدام داخلي لشركة Logixa فقط',
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ success: true, data });
    }

    if (body.action === 'set_status') {
      if (typeof body.isActive !== 'boolean' || !body.status) {
        return NextResponse.json({ error: 'حالة المنشأة غير مكتملة.' }, { status: 400 });
      }
      const { data, error } = await context.admin.rpc('falcon_admin_set_organization_status', {
        p_org_id: body.orgId,
        p_is_active: body.isActive,
        p_status: body.status,
        p_admin_user_id: context.user.id,
        p_reason: body.reason || null,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ success: true, data });
    }

    return NextResponse.json({ error: 'الإجراء المطلوب غير معروف.' }, { status: 400 });
  } catch (error) {
    console.error('[platform-admin] POST failed:', error);
    return NextResponse.json({ error: 'تعذر تنفيذ الإجراء الإداري.' }, { status: 500 });
  }
}
