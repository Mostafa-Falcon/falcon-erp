import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.json(
      { displayed_user_count: 0, facebook_page_url: null, public_likes_enabled: true },
      { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } },
    );
  }

  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client
    .from('platform_public_settings')
    // The table is constrained to a single row (id = 1); filtering by `id`
    // would require a column-level SELECT grant that anon deliberately lacks.
    .select('displayed_user_count, facebook_page_url, public_likes_enabled')
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json(
      { displayed_user_count: 0, facebook_page_url: null, public_likes_enabled: true },
      { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } },
    );
  }

  const facebookPageUrl = typeof data.facebook_page_url === 'string'
    && /^https:\/\/(www\.)?(facebook\.com|fb\.com)\//i.test(data.facebook_page_url)
    ? data.facebook_page_url
    : null;

  return NextResponse.json({
    displayed_user_count: Number.isInteger(data.displayed_user_count) && data.displayed_user_count >= 0
      ? data.displayed_user_count
      : 0,
    facebook_page_url: facebookPageUrl,
    public_likes_enabled: data.public_likes_enabled === true,
  }, { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } });
}
