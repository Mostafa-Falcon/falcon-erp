import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { Toaster } from '@/components/ui/sonner';
import { DirectionProvider } from '@radix-ui/react-direction';
import { PwaRegister } from '@/components/layout/PwaRegister';
import Script from 'next/script';

// Self-hosted so the app never depends on fonts.googleapis.com at build or runtime.
const cairo = localFont({
  src: [
    { path: '../fonts/Cairo-300.ttf', weight: '300', style: 'normal' },
    { path: '../fonts/Cairo-400.ttf', weight: '400', style: 'normal' },
    { path: '../fonts/Cairo-500.ttf', weight: '500', style: 'normal' },
    { path: '../fonts/Cairo-600.ttf', weight: '600', style: 'normal' },
    { path: '../fonts/Cairo-700.ttf', weight: '700', style: 'normal' },
    { path: '../fonts/Cairo-800.ttf', weight: '800', style: 'normal' },
    { path: '../fonts/Cairo-900.ttf', weight: '900', style: 'normal' },
  ],
  display: 'swap',
  variable: '--font-cairo',
});

/**
 * Applies the persisted theme before first paint so there is no flash of the
 * wrong colour scheme. Exported so the login screen and the app shell can reuse
 * the exact same boot logic instead of duplicating the inline script.
 */
export const themeBootScript = `(function(){try{var t=localStorage.getItem('falcon_theme');var d=t==='dark';var e=document.documentElement;e.classList.toggle('dark',d);e.setAttribute('data-theme',d?'dark':'light');}catch(e){}})();`;

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#9A2634' },
    { media: '(prefers-color-scheme: dark)', color: '#120C0D' },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://falcon-erp-sys.vercel.app'),
  title: {
    default: 'Falcon ERP | Logixa Digital Systems',
    template: '%s | Falcon ERP',
  },
  description: 'Falcon ERP من Logixa Digital Systems — منظومة إدارة ومحاسبة متعددة الأنشطة تعمل أونلاين وأوفلاين.',
  keywords: ['Falcon ERP', 'Logixa', 'محاسبة', 'مخزون', 'نقطة بيع', 'إدارة منشآت', 'ERP عربي'],
  applicationName: 'Falcon ERP',
  icons: {
    icon: [{ url: '/falcon-emblem.webp', type: 'image/webp' }],
    apple: [{ url: '/falcon-emblem.webp', type: 'image/webp' }],
  },
  openGraph: {
    type: 'website',
    locale: 'ar_EG',
    siteName: 'Falcon ERP',
    title: 'Falcon ERP | Logixa Digital Systems',
    description: 'منظومة إدارة ومحاسبة ومخزون متعددة الأنشطة للمنشآت العربية.',
    images: ['/falcon-emblem.webp'],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Falcon ERP | Logixa Digital Systems',
    description: 'منظومة إدارة ومحاسبة ومخزون متعددة الأنشطة للمنشآت العربية.',
    images: ['/falcon-emblem.webp'],
  },
  robots: { index: true, follow: true },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="ar"
      dir="rtl"
      className={`${cairo.variable} ${cairo.className}`}
      suppressHydrationWarning
    >
      <head>
        <link rel="manifest" href="/manifest.json" />
        <Script
          id="falcon-theme-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: themeBootScript }}
        />
      </head>
      <body className="min-h-[100dvh] h-[100dvh] w-full overflow-hidden font-sans antialiased text-foreground bg-app">
        <PwaRegister />
        <DirectionProvider dir="rtl">
          <div className="min-h-[100dvh] h-[100dvh] w-full overflow-hidden flex flex-col font-sans">
            {children}
          </div>
          <Toaster />
        </DirectionProvider>
      </body>
    </html>
  );
}
