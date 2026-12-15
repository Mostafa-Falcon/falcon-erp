import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Server-authoritative role check. Never infer platform access from a tenant user row. */
export async function GET(request: Request) {
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return NextResponse.json({ isPlatformAdmin: false }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return NextResponse.json({ error: 'إعدادات المصادقة غير مكتملة.' }, { status: 503 });

  try {
    const auth = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await auth.auth.getUser(token);
    if (error || !data.user) return NextResponse.json({ isPlatformAdmin: false }, { status: 401 });

    const admin = createAdminClient();
    const { data: role, error: roleError } = await admin
      .from('platform_admins')
      .select('display_name')
      .eq('user_id', data.user.id)
      .eq('is_active', true)
      .maybeSingle();
    if (roleError) return NextResponse.json({ error: 'تعذر التحقق من صلاحية مسؤول المنصة.' }, { status: 503 });
    return NextResponse.json({ isPlatformAdmin: Boolean(role), displayName: role?.display_name || null }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch {
    return NextResponse.json({ error: 'تعذر التحقق من صلاحية الحساب.' }, { status: 500 });
  }
}
