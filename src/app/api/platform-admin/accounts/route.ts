import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TENANT_ROLES = new Set([
  'owner', 'admin', 'manager', 'accountant', 'cashier', 'employee',
  'warehouse_keeper', 'supervisor', 'delivery',
]);

async function authorize(request: Request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { response: NextResponse.json({ error: 'يلزم تسجيل الدخول.' }, { status: 401 }) };

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { response: NextResponse.json({ error: 'إعدادات المصادقة غير مكتملة.' }, { status: 503 }) };

  const auth = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await auth.auth.getUser(token);
  if (error || !data.user) return { response: NextResponse.json({ error: 'جلسة الدخول غير صالحة.' }, { status: 401 }) };

  const admin = createAdminClient();
  const { data: platformAdmin, error: roleError } = await admin
    .from('platform_admins').select('user_id').eq('user_id', data.user.id).eq('is_active', true).maybeSingle();
  if (roleError) return { response: NextResponse.json({ error: 'تعذر التحقق من صلاحية المنصة.' }, { status: 503 }) };
  if (!platformAdmin) return { response: NextResponse.json({ error: 'غير مخول لإدارة الحسابات.' }, { status: 403 }) };
  return { admin, actor: data.user };
}

async function writeAudit(admin: ReturnType<typeof createAdminClient>, actorId: string, action: string, orgId: string | null, details: Record<string, unknown>) {
  const { error } = await admin.from('platform_audit_logs').insert({
    actor_user_id: actorId, action, org_id: orgId, details,
  });
  if (error) throw error;
}

export async function GET(request: Request) {
  try {
    const context = await authorize(request);
    if ('response' in context) return context.response;

    const url = new URL(request.url);
    const page = Math.max(1, Math.min(1000, Number(url.searchParams.get('page') || 1) || 1));
    const perPage = 50;
    let authUsers: Array<{ id: string; email?: string | null; created_at: string; last_sign_in_at?: string | null; banned_until?: string | null; user_metadata: Record<string, unknown> }> = [];
    let authDirectoryUnavailable = false;
    try {
      const { data: authResult, error: authError } = await context.admin.auth.admin.listUsers({ page, perPage });
      if (authError) throw authError;
      authUsers = authResult.users || [];
    } catch (directoryError) {
      // Supabase Auth admin listing can fail independently of the database.
      // Fall back to the authoritative tenant/profile tables so the page still
      // works, and report the degraded state instead of a generic 500.
      console.warn('[platform-admin/accounts] Auth directory unavailable:', directoryError);
      authDirectoryUnavailable = true;
      const [profileFallback, adminFallback] = await Promise.all([
        context.admin.from('users').select('id, email, full_name, created_at, is_active').order('created_at', { ascending: false }).limit(perPage),
        context.admin.from('platform_admins').select('user_id, display_name, is_active, created_at').eq('is_active', true),
      ]);
      if (profileFallback.error) throw profileFallback.error;
      if (adminFallback.error) throw adminFallback.error;
      const fallback = new Map<string, typeof authUsers[number]>();
      for (const row of profileFallback.data || []) {
        fallback.set(row.id, {
          id: row.id, email: row.email, created_at: row.created_at,
          last_sign_in_at: null, banned_until: row.is_active ? null : 'indefinite',
          user_metadata: { full_name: row.full_name },
        });
      }
      for (const row of adminFallback.data || []) {
        if (!fallback.has(row.user_id)) {
          fallback.set(row.user_id, {
            id: row.user_id, email: null, created_at: row.created_at,
            last_sign_in_at: null, banned_until: row.is_active ? null : 'indefinite',
            user_metadata: { full_name: row.display_name },
          });
        }
      }
      authUsers = [...fallback.values()];
    }
    const ids = authUsers.map((user) => user.id);
    let profiles: Record<string, any>[] = [];
    if (ids.length) {
      const [byAuthId, byLegacyId] = await Promise.all([
        context.admin.from('users').select('id, auth_user_id, org_id, branch_id, username, full_name, email, phone, role, is_active, created_at').in('auth_user_id', ids),
        context.admin.from('users').select('id, auth_user_id, org_id, branch_id, username, full_name, email, phone, role, is_active, created_at').in('id', ids),
      ]);
      if (byAuthId.error) throw byAuthId.error;
      if (byLegacyId.error) throw byLegacyId.error;
      const unique = new Map<string, Record<string, any>>();
      for (const row of [...(byLegacyId.data || []), ...(byAuthId.data || [])]) unique.set(row.id, row);
      profiles = [...unique.values()];
    }

    const orgIds = [...new Set(profiles.map((row) => row.org_id).filter(Boolean))];
    const branchIds = [...new Set(profiles.map((row) => row.branch_id).filter(Boolean))];
    const [orgResult, branchResult, platformResult] = await Promise.all([
      orgIds.length ? context.admin.from('organizations').select('id, name, activity_type, is_active, subscription_status, subscription_tier, trial_ends_at, subscription_expires_at').in('id', orgIds) : Promise.resolve({ data: [], error: null }),
      branchIds.length ? context.admin.from('branches').select('id, name, code, is_active').in('id', branchIds) : Promise.resolve({ data: [], error: null }),
      ids.length ? context.admin.from('platform_admins').select('user_id, display_name, is_active, created_at').in('user_id', ids) : Promise.resolve({ data: [], error: null }),
    ]);
    if (orgResult.error) throw orgResult.error;
    if (branchResult.error) throw branchResult.error;
    if (platformResult.error) throw platformResult.error;

    const profileByAuth = new Map<string, Record<string, any>>();
    for (const profile of profiles) {
      profileByAuth.set(profile.auth_user_id || profile.id, profile);
    }
    const orgById = new Map((orgResult.data || []).map((row) => [row.id, row]));
    const branchById = new Map((branchResult.data || []).map((row) => [row.id, row]));
    const platformById = new Map((platformResult.data || []).map((row) => [row.user_id, row]));

    const accounts = authUsers.map((user) => {
      const profile = profileByAuth.get(user.id) || null;
      const platform = platformById.get(user.id) || null;
      return {
        id: user.id,
        email: user.email || null,
        displayName: profile?.full_name || user.user_metadata?.full_name || user.user_metadata?.name || platform?.display_name || null,
        createdAt: user.created_at,
        lastSignInAt: user.last_sign_in_at || null,
        bannedUntil: user.banned_until || null,
        platformAdmin: platform ? { displayName: platform.display_name, isActive: platform.is_active, createdAt: platform.created_at } : null,
        tenantUser: profile ? {
          id: profile.id, orgId: profile.org_id, branchId: profile.branch_id,
          username: profile.username, fullName: profile.full_name, email: profile.email,
          phone: profile.phone, role: profile.role, isActive: profile.is_active,
          createdAt: profile.created_at, organization: orgById.get(profile.org_id) || null,
          branch: branchById.get(profile.branch_id) || null,
        } : null,
      };
    });

    return NextResponse.json({
      accounts,
      authDirectoryUnavailable,
      pagination: { page, perPage, hasMore: authUsers.length === perPage },
      summary: {
        returned: accounts.length,
        platformAdmins: (platformResult.data || []).filter((row) => row.is_active).length,
        tenantUsers: profiles.length,
      },
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    console.error('[platform-admin/accounts] GET failed:', error);
    return NextResponse.json({ error: 'تعذر تحميل الحسابات. تحقق من تطبيق Migration ربط حسابات Auth بالمستخدمين.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const context = await authorize(request);
    if ('response' in context) return context.response;

    const body = await request.json() as { action?: string; email?: string; password?: string; displayName?: string };
    if (body.action !== 'create_platform_admin') {
      return NextResponse.json({ error: 'إنشاء حسابات المنشآت يتم من مسار التسجيل أو إدارة موظفي المنشأة.' }, { status: 400 });
    }
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.displayName || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || displayName.length < 2 || displayName.length > 100 || password.length < 12) {
      return NextResponse.json({ error: 'أدخل بريدًا صحيحًا واسمًا واضحًا وكلمة مرور لا تقل عن 12 حرفًا.' }, { status: 400 });
    }

    const { data: created, error: createError } = await context.admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: displayName, account_type: 'platform_admin' },
    });
    if (createError || !created.user) {
      return NextResponse.json({ error: createError?.message || 'تعذر إنشاء حساب الدخول.' }, { status: 400 });
    }

    const { error: insertError } = await context.admin.from('platform_admins').insert({
      user_id: created.user.id, display_name: displayName, is_active: true, created_by: context.actor.id,
    });
    if (insertError) {
      await context.admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
      return NextResponse.json({ error: 'تعذر ربط الحساب بصلاحية المنصة؛ تم التراجع عن إنشاء حساب الدخول.' }, { status: 500 });
    }

    try {
      await writeAudit(context.admin, context.actor.id, 'platform_admin_created', null, { target_user_id: created.user.id, email });
    } catch (auditError) {
      await context.admin.from('platform_admins').delete().eq('user_id', created.user.id);
      await context.admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
      throw auditError;
    }
    return NextResponse.json({ success: true, userId: created.user.id });
  } catch (error) {
    console.error('[platform-admin/accounts] POST failed:', error);
    return NextResponse.json({ error: 'تعذر إنشاء مسؤول المنصة.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const context = await authorize(request);
    if ('response' in context) return context.response;

    const body = await request.json() as {
      action?: string; userId?: string; role?: string; isActive?: boolean;
    };
    if (!body.userId || !UUID.test(body.userId)) return NextResponse.json({ error: 'معرّف الحساب غير صالح.' }, { status: 400 });

    if (body.action === 'set_tenant_role') {
      if (!TENANT_ROLES.has(String(body.role))) return NextResponse.json({ error: 'الصلاحية المطلوبة غير مسموح بها.' }, { status: 400 });
      const { data: target, error } = await context.admin.from('users')
        .select('id, org_id, role, is_active').eq('id', body.userId).maybeSingle();
      if (error) throw error;
      if (!target) return NextResponse.json({ error: 'حساب المنشأة غير موجود.' }, { status: 404 });
      if (target.role === 'owner' && body.role !== 'owner') {
        const { count, error: countError } = await context.admin.from('users')
          .select('id', { count: 'exact', head: true }).eq('org_id', target.org_id).eq('role', 'owner').eq('is_active', true);
        if (countError) throw countError;
        if ((count || 0) <= 1) return NextResponse.json({ error: 'لا يمكن سحب صلاحية آخر مالك نشط للمنشأة.' }, { status: 409 });
      }
      const { error: updateError } = await context.admin.from('users').update({ role: body.role, updated_at: new Date().toISOString() }).eq('id', target.id);
      if (updateError) throw updateError;
      try {
        await writeAudit(context.admin, context.actor.id, 'tenant_user_role_changed', target.org_id, { target_user_id: target.id, previous_role: target.role, new_role: body.role });
      } catch (auditError) {
        // Compensate: never leave a permission change with no audit record.
        await context.admin.from('users').update({ role: target.role, updated_at: new Date().toISOString() }).eq('id', target.id);
        throw auditError;
      }
      return NextResponse.json({ success: true });
    }

    if (body.action === 'set_tenant_status') {
      if (typeof body.isActive !== 'boolean') return NextResponse.json({ error: 'حالة الحساب غير محددة.' }, { status: 400 });
      const { data: target, error } = await context.admin.from('users')
        .select('id, org_id, role, is_active').eq('id', body.userId).maybeSingle();
      if (error) throw error;
      if (!target) return NextResponse.json({ error: 'حساب المنشأة غير موجود.' }, { status: 404 });
      if (target.role === 'owner' && !body.isActive) {
        const { count, error: countError } = await context.admin.from('users')
          .select('id', { count: 'exact', head: true }).eq('org_id', target.org_id).eq('role', 'owner').eq('is_active', true);
        if (countError) throw countError;
        if ((count || 0) <= 1) return NextResponse.json({ error: 'لا يمكن إيقاف آخر مالك نشط للمنشأة.' }, { status: 409 });
      }
      const { error: updateError } = await context.admin.from('users').update({ is_active: body.isActive, updated_at: new Date().toISOString() }).eq('id', target.id);
      if (updateError) throw updateError;
      try {
        await writeAudit(context.admin, context.actor.id, body.isActive ? 'tenant_user_activated' : 'tenant_user_suspended', target.org_id, { target_user_id: target.id, role: target.role });
      } catch (auditError) {
        await context.admin.from('users').update({ is_active: target.is_active, updated_at: new Date().toISOString() }).eq('id', target.id);
        throw auditError;
      }
      return NextResponse.json({ success: true });
    }

    if (body.action === 'set_platform_admin_status') {
      if (typeof body.isActive !== 'boolean') return NextResponse.json({ error: 'حالة مسؤول المنصة غير محددة.' }, { status: 400 });
      if (body.userId === context.actor.id && !body.isActive) return NextResponse.json({ error: 'لا يمكنك إيقاف صلاحية الحساب المستخدم حاليًا.' }, { status: 409 });
      const { data: target, error } = await context.admin.from('platform_admins')
        .select('user_id, is_active').eq('user_id', body.userId).maybeSingle();
      if (error) throw error;
      if (!target) return NextResponse.json({ error: 'مسؤول المنصة غير موجود.' }, { status: 404 });
      if (target.is_active && !body.isActive) {
        const { count, error: countError } = await context.admin.from('platform_admins')
          .select('user_id', { count: 'exact', head: true }).eq('is_active', true);
        if (countError) throw countError;
        if ((count || 0) <= 1) return NextResponse.json({ error: 'لا يمكن إيقاف آخر مسؤول نشط للمنصة.' }, { status: 409 });
      }
      const { error: updateError } = await context.admin.from('platform_admins')
        .update({ is_active: body.isActive }).eq('user_id', body.userId);
      if (updateError) throw updateError;
      try {
        await writeAudit(context.admin, context.actor.id, body.isActive ? 'platform_admin_activated' : 'platform_admin_revoked', null, { target_user_id: body.userId });
      } catch (auditError) {
        await context.admin.from('platform_admins').update({ is_active: target.is_active }).eq('user_id', body.userId);
        throw auditError;
      }
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'الإجراء غير معروف.' }, { status: 400 });
  } catch (error) {
    console.error('[platform-admin/accounts] PATCH failed:', error);
    return NextResponse.json({ error: 'تعذر تحديث الحساب أو الصلاحية.' }, { status: 500 });
  }
}

/**
 * Account removal. Two explicit modes:
 * - archive (default, reversible): sign-in is blocked and roles are revoked,
 *   while every financial/history record keeps its author.
 * - purge (irreversible): only allowed when the account has no financial
 *   footprint, and only after the caller types the account email exactly.
 */
export async function DELETE(request: Request) {
  try {
    const context = await authorize(request);
    if ('response' in context) return context.response;

    const body = await request.json() as {
      userId?: string; authId?: string; email?: string;
      mode?: 'archive' | 'purge'; confirmEmail?: string;
    };
    if (!body.userId || !UUID.test(body.userId)) return NextResponse.json({ error: 'معرّف الحساب غير صالح.' }, { status: 400 });
    if (body.userId === context.actor.id) return NextResponse.json({ error: 'لا يمكنك حذف الحساب المستخدم حاليًا.' }, { status: 409 });
    const mode = body.mode === 'purge' ? 'purge' : 'archive';
    const authId = body.authId && UUID.test(body.authId) ? body.authId : null;

    const [tenantRow, adminRow] = await Promise.all([
      context.admin.from('users').select('id, org_id, role, is_active').or(`id.eq.${body.userId},auth_user_id.eq.${body.userId}`).maybeSingle(),
      context.admin.from('platform_admins').select('user_id, is_active').eq('user_id', authId || body.userId).maybeSingle(),
    ]);
    if (tenantRow.error) throw tenantRow.error;
    if (adminRow.error) throw adminRow.error;
    const tenant = tenantRow.data as { id: string; org_id: string; role: string; is_active: boolean } | null;
    const admin = adminRow.data as { user_id: string; is_active: boolean } | null;
    if (!tenant && !admin && !authId) return NextResponse.json({ error: 'الحساب غير موجود.' }, { status: 404 });

    if (mode === 'archive' && admin?.is_active) {
      const { count, error } = await context.admin.from('platform_admins')
        .select('user_id', { count: 'exact', head: true }).eq('is_active', true);
      if (error) throw error;
      if ((count || 0) <= 1) return NextResponse.json({ error: 'لا يمكن أرشفة آخر مسؤول نشط للمنصة.' }, { status: 409 });
    }
    if (mode === 'archive' && tenant?.role === 'owner' && tenant.is_active) {
      const { count, error } = await context.admin.from('users')
        .select('id', { count: 'exact', head: true }).eq('org_id', tenant.org_id).eq('role', 'owner').eq('is_active', true);
      if (error) throw error;
      if ((count || 0) <= 1) return NextResponse.json({ error: 'لا يمكن أرشفة آخر مالك نشط للمنشأة.' }, { status: 409 });
    }

    if (mode === 'purge') {
      const typed = String(body.confirmEmail || '').trim().toLowerCase();
      const expected = String(body.email || '').trim().toLowerCase();
      if (!expected || typed !== expected) return NextResponse.json({ error: 'تأكيد الحذف غير مطابق لبريد الحساب.' }, { status: 400 });

      // Never purge an identity that owns posted financial records.
      const footprintTables = [
        'sales_invoices', 'purchase_invoices', 'journal_entries', 'financial_vouchers',
        'cashier_shifts', 'inventory_transactions', 'expenses', 'sales_returns', 'purchase_returns',
      ];
      const actorId = tenant?.id || authId || body.userId;
      for (const table of footprintTables) {
        const { count, error } = await context.admin.from(table)
          .select('id', { count: 'exact', head: true }).eq('created_by', actorId);
        if (error) continue; // table/column may not exist in older schemas
        if ((count || 0) > 0) {
          return NextResponse.json({ error: `لا يمكن الحذف النهائي: الحساب له ${count} سجل في ${table}. استخدم الأرشفة للحفاظ على السجل المالي.` }, { status: 409 });
        }
      }
      const { count: auditCount, error: auditError } = await context.admin.from('platform_audit_logs')
        .select('id', { count: 'exact', head: true }).eq('actor_user_id', actorId);
      if (!auditError && (auditCount || 0) > 0) {
        return NextResponse.json({ error: 'لا يمكن الحذف النهائي: الحساب له سجل تدقيق محفوظ. استخدم الأرشفة.' }, { status: 409 });
      }

      if (tenant) {
        const { error } = await context.admin.from('users').delete().eq('id', tenant.id);
        if (error) throw error;
      }
      if (admin) {
        const { error } = await context.admin.from('platform_admins').delete().eq('user_id', admin.user_id);
        if (error) throw error;
      }
      if (authId) {
        const { error } = await context.admin.auth.admin.deleteUser(authId);
        if (error) throw error;
      }
      try {
        await writeAudit(context.admin, context.actor.id, 'platform_account_purged', tenant?.org_id || null, {
          target_user_id: authId || body.userId, email: expected, mode,
        });
      } catch (auditError) {
        console.error('[platform-admin/accounts] purge audit failed:', auditError);
      }
      return NextResponse.json({ success: true, mode });
    }

    // archive mode: revoke access everywhere but keep the audit trail intact.
    if (tenant) {
      const { error } = await context.admin.from('users')
        .update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', tenant.id);
      if (error) throw error;
    }
    if (admin) {
      const { error } = await context.admin.from('platform_admins').update({ is_active: false }).eq('user_id', admin.user_id);
      if (error) throw error;
    }
    if (authId) {
      const { error } = await context.admin.auth.admin.updateUserById(authId, { ban_duration: '876000h' });
      if (error) throw error;
    }
    try {
      await writeAudit(context.admin, context.actor.id, 'platform_account_archived', tenant?.org_id || null, {
        target_user_id: authId || body.userId, email: body.email || null, mode,
      });
    } catch (auditError) {
      console.error('[platform-admin/accounts] archive audit failed:', auditError);
    }
    return NextResponse.json({ success: true, mode });
  } catch (error) {
    console.error('[platform-admin/accounts] DELETE failed:', error);
    return NextResponse.json({ error: 'تعذر حذف الحساب. راجع السجلات والصلاحيات.' }, { status: 500 });
  }
}
