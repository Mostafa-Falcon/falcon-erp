'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ShieldCheck, LayoutDashboard, Building2, Settings2, ClipboardList,
  LogOut, Menu, X, Users, Activity, Search,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { AuthRepository } from '@/modules/auth/auth_repository';
import { supabase } from '@/core/supabase/supabase_client';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

type AdminNavItem = { href: string; label: string; icon: typeof LayoutDashboard; exact?: boolean };

const navGroups: { label: string; items: AdminNavItem[] }[] = [
  {
    label: 'المتابعة',
    items: [{ href: '/platform-admin', label: 'نظرة عامة', icon: LayoutDashboard, exact: true }],
  },
  {
    label: 'الإدارة',
    items: [
      { href: '/platform-admin/organizations', label: 'المنشآت والاشتراكات', icon: Building2 },
      { href: '/platform-admin/accounts', label: 'الحسابات والصلاحيات', icon: Users },
    ],
  },
  {
    label: 'النظام',
    items: [
      { href: '/platform-admin/health', label: 'صحة النظام والتنبيهات', icon: Activity },
      { href: '/platform-admin/settings', label: 'إعدادات الموقع', icon: Settings2 },
      { href: '/platform-admin/audit', label: 'سجل التدقيق', icon: ClipboardList },
    ],
  },
];

export function PlatformAdminFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [verified, setVerified] = useState(false);
  const [query, setQuery] = useState('');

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

  const filteredGroups = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return navGroups;
    return navGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => item.label.toLocaleLowerCase().includes(term)) }))
      .filter((group) => group.items.length > 0);
  }, [query]);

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

  if (!verified) {
    return (
      <div dir="rtl" className="grid min-h-screen place-items-center bg-[#100B0C] text-sm font-bold text-[#C8B7A7]">
        جارٍ التحقق من صلاحيات مسؤول المنصة...
      </div>
    );
  }

  return (
    <div dir="rtl" className="h-screen overflow-y-auto bg-[#100B0C] text-[#F7F0E7]">
      <header className="sticky top-0 z-40 border-b border-[#C49A52]/20 bg-[#170F10]/95 backdrop-blur-md">
        <div className="mx-auto flex h-[65px] max-w-[1680px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#C49A52]/40 bg-[#2A1719]">
              <ShieldCheck className="h-5 w-5 text-[#D6B16E]" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-black sm:text-base">لوحة تحكم Logixa</p>
              <p className="hidden truncate text-[11px] text-[#B9A89A] sm:block">إدارة منظومة Falcon ERP</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-bold text-emerald-300 lg:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> صلاحية نشطة
            </span>
            <Button variant="ghost" size="sm" onClick={() => void logout()} disabled={loggingOut} className="min-h-10 rounded-xl px-3 text-[#D8C9B8] hover:bg-white/5">
              <LogOut className="h-4 w-4 sm:ml-2" />
              <span className="hidden sm:inline">{loggingOut ? 'جارٍ الخروج...' : 'تسجيل الخروج'}</span>
            </Button>
            <Button variant="outline" size="icon" className="min-h-10 min-w-10 rounded-xl border-[#C49A52]/25 bg-transparent text-[#E8D7BD] hover:bg-white/5 md:hidden" onClick={() => setMenuOpen((v) => !v)} aria-label="القائمة">
              {menuOpen ? <X /> : <Menu />}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1680px] md:grid-cols-[264px_minmax(0,1fr)]">
        {menuOpen && (
          <div className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden" onClick={() => setMenuOpen(false)} aria-hidden />
        )}

        <aside className={cn(
          'fixed inset-y-0 right-0 z-50 flex w-[280px] max-w-[85vw] flex-col border-l border-[#C49A52]/15 bg-[#170F10] transition-transform duration-300 md:sticky md:top-[65px] md:z-0 md:h-[calc(100vh-65px)] md:w-auto md:max-w-none md:translate-x-0 md:border-l md:border-b-0',
          menuOpen ? 'translate-x-0' : 'translate-x-full md:translate-x-0',
        )}>
          <div className="flex items-center justify-between gap-2 p-4 pb-3 md:hidden">
            <span className="text-xs font-black text-[#E8D7BD]">أقسام الإدارة</span>
            <button type="button" onClick={() => setMenuOpen(false)} className="rounded-lg p-1.5 text-[#8E7C70] hover:bg-white/5 hover:text-white" aria-label="إغلاق القائمة"><X className="h-4 w-4" /></button>
          </div>

          <div className="hidden p-4 pb-3 md:block">
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E7C70]" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="بحث في أقسام الإدارة..."
                className="h-10 rounded-xl border-[#C49A52]/15 bg-[#100B0C] pr-9 pl-3 text-xs font-bold text-[#E8D7BD] placeholder:text-[#7E6D61]"
              />
            </div>
          </div>

          <Separator className="hidden bg-[#C49A52]/10 md:block" />

          <ScrollArea className="flex-1 px-3">
            <nav className="space-y-6 py-5">
              {filteredGroups.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-[#8E7C70]">لا يوجد قسم مطابق للبحث.</p>
              ) : filteredGroups.map((group) => (
                <div key={group.label}>
                  <p className="mb-2 px-3 text-[10px] font-black tracking-widest text-[#7E6D61]">{group.label}</p>
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMenuOpen(false)}
                          className={cn(
                            'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-bold transition-colors',
                            active
                              ? 'bg-[#C49A52]/10 text-[#F0D8A9]'
                              : 'text-[#C8B7A7] hover:bg-white/5 hover:text-white',
                          )}
                        >
                          {active && <span className="absolute right-0 top-2 bottom-2 w-1 rounded-l-full bg-[#C49A52]" />}
                          <item.icon className={cn('h-[18px] w-[18px] shrink-0', active ? 'text-[#D6B16E]' : 'text-[#8E7C70] group-hover:text-[#D6B16E]')} />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          </ScrollArea>

          <div className="border-t border-[#C49A52]/10 p-4">
            <div className="flex items-center gap-2.5 rounded-xl border border-[#C49A52]/15 bg-[#100B0C] px-3 py-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#C49A52]/10 text-[#D6B16E]"><ShieldCheck className="h-4 w-4" /></span>
              <div className="min-w-0">
                <p className="truncate text-[11px] font-black text-[#E8D7BD]">مسؤول المنصة</p>
                <p className="truncate text-[10px] text-[#8E7C70]">Falcon ERP · Logixa</p>
              </div>
            </div>
          </div>
        </aside>

        <main className="min-w-0">{children}</main>
      </div>
    </div>
  );
}
