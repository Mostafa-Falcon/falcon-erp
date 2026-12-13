import { NextResponse, type NextRequest } from 'next/server';

/**
 * يمرّر نطاق الطلب كـ header داخلي عشان طبقة البيانات تقدر تحدد المنشأة
 * عند التشغيل متعدد النطاقات. لا يوقف الطلب ولا يقرأ أي سر.
 */
export function proxy(request: NextRequest) {
  const host = request.headers.get('host') || '';
  const domain = host.split(':')[0];

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-falcon-domain', domain);

  return NextResponse.next({
    request: { headers: requestHeaders }
  });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)']
};
