'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ShieldCheck, LayoutDashboard, Building2, Settings2, ClipboardList, LogOut, Menu, X, Users, Activity } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AuthRepository } from '@/modules/auth/auth_repository';
import { supabase } from '@/core/supabase/supabase_client';
import { toast } from 'sonner';

const navItems = [
  { href: '/platform-admin', label: 'نظرة عامة', icon: LayoutDashboard, exact: true },
  { href: '/platform-admin/organizations', label: 'المنشآت والاشتراكات', icon: Building2 },
  { href: '/platform-admin/accounts', label: 'الحسابات والصلاحيات', icon: Users },
  { href: '/platform-admin/health', label: 'صحة النظام والتنبيهات', icon: Activity },
  { href: '/platform-admin/settings', label: 'إعدادات الموقع', icon: Settings2 },
  { href: '/platform-admin/audit', label: 'سجل التدقيق', icon: ClipboardList },
];

export function PlatformAdminFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    let active = true;
    const verify = async () => {
      try {
        const isPlatformAdmin = await AuthRepository.isCurrentSessionPlatformAdmin();
        if (!isPlatformAdmin) throw new Error('not authorized');
        if (active) setVerified(true);
      } catch {
        if (!active) return;
        AuthRepository.clearPlatformAdminMode();
        setVerified(false);
        await supabase.auth.signOut().catch(() => {});
        router.replace('/login');
      }
    };
    void verify();
    const timer = window.setInterval(() => { void verify(); }, 30000);
    const onFocus = () => { void verify(); };
    window.addEventListener('focus', onFocus);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [router]);

  const logout = async () => {
    setLoggingOut(true);
    try {
      const cleared = await AuthRepository.logoutPlatformAdmin();
      AuthRepository.clearPlatformAdminMode();
      toast.success(cleared ? 'تم تسجيل الخروج وتنظيف بيانات الجهاز.' : 'تم تسجيل الخروج مع الاحتفاظ بالعمليات المحلية المعلقة لحمايتها من الفقد.');
      window.location.assign('/login');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تسجيل الخروج.');
    } finally { setLoggingOut(false); }
  };

  if (!verified) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#100B0C] text-sm text-[#C8B7A7]">جارٍ التحقق من صلاحيات مسؤول المنصة...</div>;

  return <div dir="rtl" className="h-screen overflow-y-auto bg-[#100B0C] text-[#F7F0E7]">
    <header className="sticky top-0 z-40 border-b border-[#C49A52]/20 bg-[#170F10]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1680px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#C49A52]/40 bg-[#2A1719]"><ShieldCheck className="h-5 w-5 text-[#D6B16E]" /></div>
          <div className="min-w-0">
            <p className="truncate text-sm font-black sm:text-base">لوحة تحكم Logixa</p>
            <p className="truncate text-[10px] text-[#B9A89A] sm:text-[11px]">إدارة منظومة Falcon ERP — مساحة مسؤول المنصة</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-bold text-emerald-300 lg:inline-flex"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> صلاحية نشطة</span>
          <Button variant="ghost" size="sm" onClick={() => void logout()} disabled={loggingOut} className="min-h-10 rounded-xl px-3 text-[#D8C9B8] hover:bg-white/5"><LogOut className="h-4 w-4 sm:ml-2" /><span className="hidden sm:inline">{loggingOut ? 'جارٍ الخروج...' : 'تسجيل الخروج'}</span></Button>
          <Button variant="outline" size="icon" className="min-h-10 min-w-10 rounded-xl border-[#C49A52]/25 bg-transparent text-[#E8D7BD] md:hidden" onClick={() => setMenuOpen((v) => !v)} aria-label="القائمة">{menuOpen ? <X /> : <Menu />}</Button>
        </div>
      </div>
    </header>
    <div className="mx-auto grid max-w-[1680px] md:grid-cols-[264px_minmax(0,1fr)]">
      <aside className={`${menuOpen ? 'block' : 'hidden'} border-b border-[#C49A52]/15 bg-[#170F10] p-4 md:sticky md:top-[69px] md:block md:h-[calc(100vh-69px)] md:overflow-y-auto md:border-b-0 md:border-l`}>
        <div className="mb-6 rounded-2xl border border-[#C49A52]/20 bg-gradient-to-l from-[#2A1719] to-[#1B1213] p-4">
          <p className="text-xs font-black text-[#E8D7BD]">مركز إدارة Logixa</p>
          <p className="mt-2 text-[11px] leading-6 text-[#9B887A]">إدارة الحسابات والاشتراكات ومراقبة سلامة الخدمات من مكان واحد.</p>
        </div>
        <p className="mb-3 px-3 text-[10px] font-black tracking-widest text-[#8E7C70]">القائمة الرئيسية</p>
        <nav className="space-y-1.5">
          {navItems.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
            return (
              <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} className={`flex items-center gap-3 rounded-xl px-3 py-3 text-[13px] font-bold transition ${active ? 'border border-[#C49A52]/35 bg-[#C49A52]/10 text-[#F0D8A9]' : 'border border-transparent text-[#C8B7A7] hover:bg-white/5 hover:text-white'}`}>
                <item.icon className={`h-[18px] w-[18px] ${active ? 'text-[#D6B16E]' : 'text-[#9B887A]'}`} />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-8 rounded-2xl border border-[#C49A52]/15 bg-black/20 p-4 text-[11px] leading-6 text-[#9B887A]">
          لوحة مستقلة عن بيانات المنشآت. كل إجراء إداري يُسجّل في سجل التدقيق ويُراجع على الخادم.
        </div>
      </aside>
      <main className="min-w-0 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
    </div>
  </div>;
}
