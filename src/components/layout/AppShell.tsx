'use client';

import React, { useState, useEffect, useSyncExternalStore, Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { AppSidebar } from './AppSidebar';
import { AppHeader } from './AppHeader';
import { useSessionStore } from '@/core/state/useSessionStore';
import { useGlobalShortcuts } from '@/core/hooks/useGlobalShortcuts';
import { useIsDesktop } from '@/core/hooks/useMediaQuery';
import { PageContainer, PageHeader } from './PageContainer';
import { realtimeSyncListener } from '@/core/sync/realtime_sync_listener';
import { syncCoordinator } from '@/core/sync/sync_coordinator';
import { PullSyncService } from '@/core/sync/pull_sync_service';
import { createReconcileController } from '@/core/sync/reconcile_controller';
import { notifyCloudDataChanged } from '@/core/sync/sync_events';
import { networkListener } from '@/core/sync/network_listener';
import { restoreOrgTransportToken, supabase } from '@/core/supabase/supabase_client';
import { ensureCleanLookupState } from '@/core/db/seed';
import { AccountSuspensionGuard } from '@/components/auth/AccountSuspensionGuard';
import { AuthRepository } from '@/modules/auth/auth_repository';

import { MobileBottomNav } from './MobileBottomNav';
import { ShieldCheck } from 'lucide-react';

interface AppShellProps {
    title?: string;
    subtitle?: string;
    actions?: React.ReactNode;
    children: React.ReactNode;
    hideHeaderBanner?: boolean;
    defaultSidebarCollapsed?: boolean;
}

const subscribeTheme = (callback: () => void) => {
    window.addEventListener('storage', callback);
    window.addEventListener('falcon_theme_change', callback);
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    mql.addEventListener('change', callback);
    return () => {
        window.removeEventListener('storage', callback);
        window.removeEventListener('falcon_theme_change', callback);
        mql.removeEventListener('change', callback);
    };
};

const getThemeSnapshot = () => {
    if (typeof window === 'undefined') return false;
    const savedTheme = localStorage.getItem('falcon_theme');
    return savedTheme === 'dark';
};

const getThemeServerSnapshot = () => false;

/**
 * 🦅 Falcon ERP Universal Responsive AppShell
 * Unifies the Top Header, Collapsible Sidebar, Breadcrumbs, and Content Container.
 * Keeps every ERP page DRY and consistent across the whole system.
 */
export const AppShell: React.FC<AppShellProps> = ({
    title,
    subtitle,
    actions,
    children,
    hideHeaderBanner = false,
    defaultSidebarCollapsed = false,
}) => {
    const router = useRouter();
    const { currentUser } = useSessionStore();

    useGlobalShortcuts();

    const [mounted, setMounted] = useState(false);
    const [trialBanner, setTrialBanner] = useState<{ visible: boolean; expired: boolean }>({ visible: false, expired: false });

    useEffect(() => {
        setMounted(true);
    }, []);
    const isDark = useSyncExternalStore(
        subscribeTheme,
        getThemeSnapshot,
        getThemeServerSnapshot
    );
    const [sidebarOpen, setSidebarOpen] = useState(!defaultSidebarCollapsed);

    const isDesktop = useIsDesktop();

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const isDesktopWidth = window.innerWidth >= 1024;
            if (defaultSidebarCollapsed) {
                setSidebarOpen(false);
            } else if (isDesktopWidth) {
                setSidebarOpen(true);
            }
        }
    }, [defaultSidebarCollapsed, isDesktop]);

    useEffect(() => {
        if (isDark) {
            document.documentElement.classList.add('dark');
            document.documentElement.setAttribute('data-theme', 'dark');
        } else {
            document.documentElement.classList.remove('dark');
            document.documentElement.setAttribute('data-theme', 'light');
        }
    }, [isDark]);

    const [identityChecked, setIdentityChecked] = useState(false);

    useEffect(() => {
        if (!mounted) return;
        let active = true;
        if (!currentUser) {
            router.replace('/login');
            setIdentityChecked(true);
            return;
        }
        setIdentityChecked(false);
        // A platform administrator is not a tenant user, even if an old cached
        // profile still contains an org_id. The server role table is authoritative.
        void AuthRepository.isCurrentSessionPlatformAdmin().then((isPlatformAdmin) => {
            if (!active) return;
            if (isPlatformAdmin) router.replace('/platform-admin');
            else if (!currentUser.org_id || currentUser.role === 'super_admin') router.replace('/login');
            setIdentityChecked(true);
        }).catch(() => {
            if (!active) return;
            if (!currentUser.org_id || currentUser.role === 'super_admin') router.replace('/login');
            setIdentityChecked(true);
        });
        return () => { active = false; };
    }, [mounted, currentUser, router]);

    // An expired/absent Supabase session must not leave a tenant workspace open.
    // Offline devices stay usable; we only enforce this when online.
    useEffect(() => {
        if (!mounted || !currentUser) return;
        let active = true;
        let warned = false;
        let misses = 0;
        const checkSession = async () => {
            if (!active || !networkListener.getStatus()) return;
            // Offline/PIN-only sign-ins never had a Supabase session to expire.
            if (!AuthRepository.isSupabaseSessionExpected()) return;
            const { data } = await supabase.auth.getSession();
            if (data.session) { misses = 0; return; }
            // Do not react to the transient gap immediately after sign-in.
            misses += 1;
            if (misses < 2 || !active) return;
            try {
                // Store logout clears the in-memory user too; AuthRepository
                // syncs first and refuses to discard an unsynced outbox.
                await useSessionStore.getState().logout();
                router.replace('/login');
            } catch (error) {
                if (!warned) {
                    warned = true;
                    console.warn('[AppShell] Session expired but local cleanup was deferred:', error);
                }
            }
        };
        const timer = window.setInterval(() => { void checkSession(); }, 60000);
        const onFocus = () => { void checkSession(); };
        window.addEventListener('focus', onFocus);
        return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
    }, [mounted, currentUser, router]);

    // Load tenant branding from the authenticated organization's local record.
    // Invalid CSS values are ignored; Falcon's official palette remains the fallback.
    useEffect(() => {
        if (!currentUser?.org_id) return;
        let cancelled = false;
        const isHexColor = (value?: string) => !!value && /^#[0-9a-fA-F]{6}$/.test(value);
        const root = document.documentElement;
        root.style.setProperty('--primary', '#9A2634');
        root.style.setProperty('--ring', '#9A2634');
        root.style.setProperty('--brand', '#9A2634');
        root.style.setProperty('--brand-hover', '#9A2634');
        root.style.setProperty('--tenant-accent', '#C49A52');
        const loadTenantPresentation = async () => {
            try {
                const { db } = await import('@/core/db/app_database');
                const organization = await db.organizations.get(currentUser.org_id);
                if (cancelled || !organization) return;
                const trialIsConfigured = organization.subscription_status === 'trial' || organization.subscription_tier === 'trial';
                const trialExpired = !organization.trial_ends_at || new Date(organization.trial_ends_at).getTime() <= Date.now();
                setTrialBanner({ visible: trialIsConfigured, expired: trialExpired });
                const primary = isHexColor(organization.brand_primary_color) ? organization.brand_primary_color! : '#9A2634';
                const accent = isHexColor(organization.brand_accent_color) ? organization.brand_accent_color! : '#C49A52';
                root.style.setProperty('--primary', primary);
                root.style.setProperty('--ring', primary);
                root.style.setProperty('--brand', primary);
                root.style.setProperty('--brand-hover', primary);
                root.style.setProperty('--tenant-accent', accent);
            } catch (error) {
                console.warn('[AppShell] Tenant branding unavailable:', error);
            }
        };
        void loadTenantPresentation();
        window.addEventListener('falcon:organization-updated', loadTenantPresentation);
        return () => {
            cancelled = true;
            window.removeEventListener('falcon:organization-updated', loadTenantPresentation);
        };
    }, [currentUser?.org_id]);

    // تفعيل المزامنة اللحظية مع Supabase Realtime + دورة سحب (pull) ودفع (push) ذكية
    useEffect(() => {
        if (!currentUser?.org_id) return;
        const orgId = currentUser.org_id;

        let reconcileInterval: ReturnType<typeof setInterval> | null = null;
        let skipFirstNetworkCallback = true;
        let disposed = false;

        // سحب أولاً (تحديث الحالة من السحابة) ثم دفع العمليات المعلقة.
        // الطلبات التي تصل أثناء دورة نشطة تُجدول لدورة لاحقة بدل إسقاطها.
        const controller = createReconcileController({
            pullAll: () => PullSyncService.pullAll(orgId),
            pushAll: () => syncCoordinator.triggerSync({ skipPull: true }),
            onNotify: notifyCloudDataChanged,
            onPullError: (pullError) => {
                // لا ندفع تغييرات قديمة إذا فشل Pull؛ نترك الطابور للمحاولة التالية.
                console.warn('[AppShell] Pull incomplete; push deferred:', pullError);
            },
            onPushError: (pushError) => {
                console.error(pushError);
            }
        });
        const reconcile = () => controller.reconcile();

        ensureCleanLookupState().catch(console.warn);
        restoreOrgTransportToken()
            .then(() => {
                if (disposed) return;
                realtimeSyncListener.start(orgId);
                return reconcile();
            })
            .catch(console.warn);

        // عند عودة الاتصال: سحب ما فات ثم دفع
        const unsubscribeNetwork = networkListener.subscribe((isOnline) => {
            // subscribe() يستدعي المشترك فور التسجيل — نتجاهل أول استدعاء لأن
            // restoreOrgTransportToken يستدعي reconcile() بالفعل عند البدء.
            if (skipFirstNetworkCallback) {
                skipFirstNetworkCallback = false;
                return;
            }
            if (isOnline && !disposed) {
                void reconcile();
            }
        });

        // دورة أمان احتياطية متباعدة (Realtime مسؤول عن اللحظية) — سحب كل
        // 5 دقائق بدل 20 ثانية لتقليل ضغط الشبكة وIndexedDB وتهنيج الجهاز.
        reconcileInterval = setInterval(() => {
            if (!disposed && networkListener.getStatus()) {
                void reconcile();
            }
        }, 300000);

        return () => {
            disposed = true;
            controller.dispose();
            realtimeSyncListener.stop();
            unsubscribeNetwork();
            if (reconcileInterval) {
                clearInterval(reconcileInterval);
            }
        };
    }, [currentUser?.org_id]);

    const toggleTheme = () => {
        const nextTheme = !isDark;
        localStorage.setItem('falcon_theme', nextTheme ? 'dark' : 'light');
        window.dispatchEvent(new Event('falcon_theme_change'));
    };

    if (currentUser?.role === 'super_admin' && identityChecked) {
        return (
            <div className="grid h-[100dvh] place-items-center bg-[#120C0D] px-5 text-center text-[#F7F0E7]" dir="rtl">
                <div className="max-w-md rounded-3xl border border-[#C49A52]/25 bg-[#1A1213] p-7 shadow-2xl">
                    <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-[#C49A52]/10 text-[#D6B16E]"><ShieldCheck className="h-6 w-6"/></div>
                    <h2 className="text-lg font-black">مساحة المنشآت غير متاحة لهذا الحساب</h2>
                    <p className="mt-3 text-sm leading-7 text-[#C8B7A7]">حساب مسؤول المنصة يُستخدم من خلال لوحة إدارة Logixa المستقلة فقط.</p>
                    <button onClick={() => router.replace('/platform-admin')} className="mt-5 rounded-xl bg-[#9A2634] px-5 py-3 text-sm font-bold text-white">فتح لوحة إدارة المنصة</button>
                </div>
            </div>
        );
    }

    if (!mounted || !currentUser || !identityChecked) {
        return (
            <div className="flex h-[100dvh] min-h-[100dvh] w-full items-center justify-center bg-app">
                <div className="flex flex-col items-center gap-3">
                    <div className="h-9 w-9 animate-spin rounded-full border-3 border-items border-t-transparent" />
                    <span className="text-xs font-bold text-muted-foreground">جاري التحقق من بيانات الدخول...</span>
                </div>
            </div>
        );
    }

    return (
        <AccountSuspensionGuard>
            <div className="flex h-[100dvh] min-h-[100dvh] w-full overflow-hidden bg-app transition-colors duration-200 select-none">
                <Suspense fallback={<div className="w-(--spacing-sidebar) shrink-0" />}>
                    <AppSidebar
                        isOpen={sidebarOpen}
                        isDesktop={isDesktop}
                        onClose={() => setSidebarOpen(false)}
                    />
                </Suspense>

                <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
                    <AppHeader
                        sidebarOpen={sidebarOpen}
                        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
                        isDark={isDark}
                        onToggleTheme={toggleTheme}
                        title={title}
                    />

                    {trialBanner.visible && (
                        <div className="flex items-center justify-between gap-3 border-b border-amber-400/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-200">
                            <span className="flex items-center gap-2">
                                <span className="h-2 w-2 rounded-full bg-amber-400" />
                                {trialBanner.expired ? 'انتهت فترة التجربة المجانية — يرجى تفعيل الاشتراك' : 'فترة التجربة المجانية — 48 ساعة من إنشاء الحساب'}
                            </span>
                            <a href="/activate" className="font-bold underline underline-offset-2">تفعيل الحساب</a>
                        </div>
                    )}

                    <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-16 lg:pb-0">
                        <PageContainer>
                            {!hideHeaderBanner && <PageHeader title={title} subtitle={subtitle} actions={actions} />}
                            {children}
                        </PageContainer>
                    </main>

                    {/* Mobile Bottom Navigation */}
                    <MobileBottomNav
                        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
                        sidebarOpen={sidebarOpen}
                    />
                </div>
            </div>
        </AccountSuspensionGuard>
    );
};