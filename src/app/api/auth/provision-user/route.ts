import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase-admin';

/**
 * Staff Auth provisioning is owner/admin-only and tenant-bound.
 * Public registration uses the separate register-user endpoint.
 */
interface ProvisionBody {
  action?: 'ensure' | 'ban' | 'unban';
  email: string;
  oldEmail?: string;
  password?: string;
  fullName?: string;
  orgId?: string;
  role?: string;
}

const isValidEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const STAFF_ROLES = new Set(['admin', 'manager', 'cashier', 'accountant', 'warehouse_keeper', 'supervisor', 'delivery']);

async function findAuthUserByEmail(admin: ReturnType<typeof createAdminClient>, email: string) {
  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw error;
  return data.users.find((user) => user.email?.toLowerCase() === email.toLowerCase()) ?? null;
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as ProvisionBody;
    const action = body?.action || 'ensure';
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const lookupEmail = String(body?.oldEmail || cleanEmail).trim().toLowerCase();
    if (!isValidEmail(cleanEmail) || !isValidEmail(lookupEmail)) {
      return NextResponse.json({ error: 'بريد إلكتروني صالح مطلوب.' }, { status: 400 });
    }
    if (!['ensure', 'ban', 'unban'].includes(action)) {
      return NextResponse.json({ error: 'الإجراء غير مسموح.' }, { status: 400 });
    }

    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return NextResponse.json({ error: 'يلزم تسجيل الدخول بحساب مالك المنشأة.' }, { status: 401 });
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) return NextResponse.json({ error: 'إعدادات Supabase غير مكتملة.' }, { status: 503 });

    const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user?.email) return NextResponse.json({ error: 'جلسة الدخول غير صالحة.' }, { status: 401 });

    const admin = createAdminClient();
    // Never authorize from user_metadata: it is user-editable. Resolve the caller from the tenant user table.
    const { data: caller, error: callerError } = await admin
      .from('users')
      .select('id, org_id, role, is_active, email')
      .eq('email', authData.user.email.toLowerCase())
      .eq('is_active', true)
      .maybeSingle();
    if (callerError || !caller || !['owner', 'super_admin', 'admin'].includes(caller.role)) {
      return NextResponse.json({ error: 'هذه العملية متاحة لمالك المنشأة أو المدير المخول فقط.' }, { status: 403 });
    }
    if (!body.orgId || body.orgId !== caller.org_id) {
      return NextResponse.json({ error: 'لا يمكن إدارة مستخدمين خارج المنشأة الحالية.' }, { status: 403 });
    }

    const target = await findAuthUserByEmail(admin, lookupEmail);
    const { data: targetProfile, error: targetProfileError } = await admin
      .from('users')
      .select('id, org_id, role, is_active, email')
      .eq('email', lookupEmail)
      .maybeSingle();

    if (targetProfileError) throw targetProfileError;
    if (targetProfile && targetProfile.org_id !== caller.org_id) {
      return NextResponse.json({ error: 'المستخدم المستهدف لا يتبع هذه المنشأة.' }, { status: 403 });
    }

    if (action === 'ban' || action === 'unban') {
      if (!target || !targetProfile) return NextResponse.json({ error: 'المستخدم المستهدف غير موجود داخل المنشأة.' }, { status: 404 });
      if (targetProfile.role === 'owner' || targetProfile.role === 'super_admin') {
        return NextResponse.json({ error: 'لا يمكن تعليق حساب مالك المنشأة من شاشة الموظفين.' }, { status: 403 });
      }
      const { error } = await admin.auth.admin.updateUserById(target.id, {
        ban_duration: action === 'ban' ? '8760h' : 'none',
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ success: true, authUserId: target.id, action });
    }

    if (body.password && body.password.length < 8) {
      return NextResponse.json({ error: 'كلمة مرور الموظف يجب ألا تقل عن 8 أحرف.' }, { status: 400 });
    }
    if (!target && !body.password) {
      return NextResponse.json({ error: 'كلمة مرور مطلوبة لإنشاء حساب الموظف.' }, { status: 400 });
    }
    if (!targetProfile && target && (target.user_metadata?.org_id !== caller.org_id || ['owner', 'super_admin'].includes(String(target.user_metadata?.role)))) {
      return NextResponse.json({ error: 'البريد الإلكتروني مرتبط بحساب خارج المنشأة.' }, { status: 403 });
    }
    if (targetProfile && !STAFF_ROLES.has(String(targetProfile.role))) {
      return NextResponse.json({ error: 'لا يمكن تغيير أو إنشاء حساب مالك من مسار الموظفين.' }, { status: 403 });
    }
    const requestedRole = String(body.role || targetProfile?.role || 'cashier');
    if (caller.role === 'admin' && (requestedRole === 'admin' || targetProfile?.role === 'admin')) {
      return NextResponse.json({ error: 'المدير لا يمكنه إنشاء أو تعديل حساب مدير آخر.' }, { status: 403 });
    }
    if (!STAFF_ROLES.has(requestedRole)) {
      return NextResponse.json({ error: 'الدور المطلوب غير مسموح من مسار الموظفين.' }, { status: 403 });
    }

    const metadata = {
      ...(target?.user_metadata || {}),
      org_id: caller.org_id,
      full_name: String(body.fullName || targetProfile?.email || cleanEmail).trim(),
      role: requestedRole,
      account_type: 'employee',
    };

    if (target) {
      const updatePayload = {
        email: cleanEmail,
        email_confirm: true,
        user_metadata: metadata,
        ...(body.password ? { password: body.password } : {}),
      };
      const { error } = await admin.auth.admin.updateUserById(target.id, updatePayload);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ success: true, authUserId: target.id, action: 'updated' });
    }

    const { data, error } = await admin.auth.admin.createUser({
      email: cleanEmail,
      password: body.password,
      email_confirm: true,
      user_metadata: metadata,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ success: true, authUserId: data.user?.id, action: 'created' });
  } catch (error) {
    console.error('[provision-user] failed:', error);
    return NextResponse.json({ error: 'تعذر تنفيذ إجراء حساب الموظف.' }, { status: 500 });
  }
}
