import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return NextResponse.json({ error: 'يلزم تسجيل الدخول.' }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return NextResponse.json({ error: 'إعدادات المصادقة غير مكتملة.' }, { status: 503 });

  try {
    const auth = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: identity, error: identityError } = await auth.auth.getUser(token);
    if (identityError || !identity.user) return NextResponse.json({ error: 'جلسة الدخول غير صالحة.' }, { status: 401 });

    const admin = createAdminClient();
    const { data: platformAdmin, error: roleError } = await admin.from('platform_admins')
      .select('user_id').eq('user_id', identity.user.id).eq('is_active', true).maybeSingle();
    if (roleError) throw roleError;
    if (!platformAdmin) return NextResponse.json({ error: 'غير مخول.' }, { status: 403 });

    const [organizations, users, tenantSuperAdmins, platformAdmins, subscriptions, payments, auditLogs, authUsers] = await Promise.all([
      admin.from('organizations').select('id', { count: 'exact', head: true }),
      admin.from('users').select('id', { count: 'exact', head: true }),
      admin.from('users').select('id', { count: 'exact', head: true }).eq('role', 'super_admin'),
      admin.from('platform_admins').select('user_id', { count: 'exact', head: true }).eq('is_active', true),
      admin.from('organization_subscriptions').select('id', { count: 'exact', head: true }),
      admin.from('subscription_payments').select('id', { count: 'exact', head: true }),
      admin.from('platform_audit_logs').select('id', { count: 'exact', head: true }),
      admin.auth.admin.listUsers({ page: 1, perPage: 1 }),
    ]);

    const checksOut = [
      { key: 'organizations', ok: !organizations.error, count: organizations.count, error: organizations.error?.message || null },
      { key: 'users', ok: !users.error, count: users.count, error: users.error?.message || null },
      { key: 'tenant_super_admin', ok: !tenantSuperAdmins.error, count: tenantSuperAdmins.count, error: tenantSuperAdmins.error?.message || null },
      { key: 'platform_admins', ok: !platformAdmins.error, count: platformAdmins.count, error: platformAdmins.error?.message || null },
      { key: 'organization_subscriptions', ok: !subscriptions.error, count: subscriptions.count, error: subscriptions.error?.message || null },
      { key: 'subscription_payments', ok: !payments.error, count: payments.count, error: payments.error?.message || null },
      { key: 'platform_audit_logs', ok: !auditLogs.error, count: auditLogs.count, error: auditLogs.error?.message || null },
      { key: 'supabase_auth', ok: !authUsers.error, count: authUsers.error ? null : 'connected', error: authUsers.error?.message || null },
    ];
    const superAdminCount = checksOut[2].count;
    const warnings: string[] = [];
    if (typeof superAdminCount === 'number' && superAdminCount > 0) warnings.push(`يوجد ${superAdminCount} مستخدم داخل users بدور super_admin؛ يجب مراجعته لأن صلاحية المنصة مستقلة في platform_admins.`);
    if (checksOut.some((check) => !check.ok)) warnings.push('بعض جداول أو خدمات المنصة لم تستجب. افتح تفاصيل الفحص لمعرفة المكوّن المتأثر.');
    warnings.push('فحص سياسات RLS الخاصة بالفروع يحتاج تدقيق SQL catalog واختبارات أدوار على Staging؛ لا يمكن إثباته من هذا الفحص.');
    warnings.push('لا يوجد في النسخة الحالية سجل مركزي لأخطاء المتصفح وطلبات API؛ سجل التدقيق يسجل الإجراءات الإدارية فقط وليس كل الاستثناءات التشغيلية.');

    return NextResponse.json({
      checkedAt: new Date().toISOString(),
      status: checksOut.every((check) => check.ok) && !(typeof superAdminCount === 'number' && superAdminCount > 0) ? 'healthy' : 'needs_attention',
      checks: checksOut,
      warnings,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    console.error('[platform-admin/health] failed:', error);
    return NextResponse.json({ error: 'تعذر إجراء فحص صحة المنصة.' }, { status: 500 });
  }
}
