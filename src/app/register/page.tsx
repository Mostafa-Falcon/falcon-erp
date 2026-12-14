'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AuthBrandingPanel } from '@/components/auth/AuthBrandingPanel';
import { db } from '@/core/db/app_database';
import { supabase, isSupabaseConfigured, setOrgTransportToken, generateOrgTransportToken } from '@/core/supabase/supabase_client';
import { SyncQueueManager } from '@/core/sync/sync_queue_manager';
import { AccountingRepository } from '@/modules/accounting/accounting_repository';
import { useSessionStore } from '@/core/state/useSessionStore';
import type { Organization, Branch, User, Warehouse, Treasury } from '@/types';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AuthRepository } from '@/modules/auth/auth_repository';
import { toast } from 'sonner';
import { Sun, Moon, UserPlus, User as UserIcon, Mail, Lock, ShieldCheck, Eye, EyeOff, Store, MessageCircle } from 'lucide-react';

export default function RegisterPage() {
    const router = useRouter();
    const { currentUser, setCurrentUser } = useSessionStore();

    const [fullName, setFullName] = useState('');
    const [orgName, setOrgName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [activityType, setActivityType] = useState('');
    const [enableInstallments, setEnableInstallments] = useState(true);
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isDarkMode, setIsDarkMode] = useState(false);
    const [isCheckingAuth, setIsCheckingAuth] = useState(true);
    const [trial, setTrial] = useState<{ orgName: string; email: string; expiresAt: string } | null>(null);

    // If already authenticated, redirect to home; if registration disabled, redirect to login
    useEffect(() => {
        const checkRegistrationAndAuth = async () => {
            const storedUser = AuthRepository.getCurrentUser();
            if (storedUser || currentUser) {
                router.replace('/dashboard');
                return;
            }

            try {
                const [s1, s2] = await Promise.all([
                    db.app_settings.get('enable_registration'),
                    db.app_settings.get('allow_public_registration')
                ]);
                const val1 = s1?.value?.toLowerCase();
                const val2 = s2?.value?.toLowerCase();
                if (val1 === 'false' || val2 === 'false') {
                    toast.error('التسجيل الذاتي مغلق حالياً، يتم إنشاء الحسابات وإدارتها عبر إدارة النظام فقط.');
                    router.replace('/login');
                    return;
                }
            } catch (err) {
                console.warn('Could not check registration setting:', err);
            }

            setIsCheckingAuth(false);
        };

        checkRegistrationAndAuth();
    }, [currentUser, router]);

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const savedTheme = localStorage.getItem('falcon_theme');
            const isDark = savedTheme === 'dark';
            setIsDarkMode(isDark);
            if (isDark) {
                document.documentElement.classList.add('dark');
                document.documentElement.setAttribute('data-theme', 'dark');
            } else {
                document.documentElement.classList.remove('dark');
                document.documentElement.setAttribute('data-theme', 'light');
            }
        }
    }, []);

    const toggleTheme = () => {
        if (typeof window !== 'undefined') {
            const newDark = !isDarkMode;
            setIsDarkMode(newDark);
            if (newDark) {
                document.documentElement.classList.add('dark');
                document.documentElement.setAttribute('data-theme', 'dark');
                localStorage.setItem('falcon_theme', 'dark');
            } else {
                document.documentElement.classList.remove('dark');
                document.documentElement.setAttribute('data-theme', 'light');
                localStorage.setItem('falcon_theme', 'light');
            }
            window.dispatchEvent(new Event('falcon_theme_change'));
        }
    };

    const handleRegister = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!activityType) {
            toast.error('اختر مجال النشاط حتى نجهز المنظومة بما يناسب طبيعة عملك.');
            return;
        }

        if (password !== confirmPassword) {
            toast.error('كلمة المرور وتأكيدها غير متطابقين.');
            return;
        }

        if (!phone.trim()) {
            toast.error('رقم الهاتف مطلوب لاستكمال بيانات المنشأة والتفعيل.');
            return;
        }

        if (password.length < 8) {
            toast.error('كلمة المرور يجب ألا تقل عن 8 خانات.');
            return;
        }

        setIsLoading(true);

        try {
            const now = new Date().toISOString();
            const orgId = uuidv4();
            const branchId = uuidv4();
            const warehouseId = uuidv4();
            const treasuryId = uuidv4();
            const userId = uuidv4();

            // Per-device transport token: authorizes this device for the org
            // via the`x-falcon-org-token`header (RLS hybrid identity).
            const transportToken = generateOrgTransportToken();

            // Derive clean organization name from owner's name
            const derivedOrgName = orgName.trim() || `مؤسسة ${fullName.trim()}`;

            // Trial Expiration Date: 48 hours from now
            const trialExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

            // 1. Organization Record (Default: 48-Hour Demo Trial Mode)
            const newOrg: Organization = {
                id: orgId,
                name: derivedOrgName,
                activity_type: activityType,
                phone: phone.trim(),
                subscription_tier: 'trial',
                subscription_status: 'trial',
                trial_ends_at: trialExpiresAt,
                subscription_expires_at: trialExpiresAt,
                currency: 'EGP',
                transport_token: transportToken,
                is_active: true,
                created_at: now,
                updated_at: now,
                sync_status: 'pending',
            };

            // 2. Main Branch Record
            const newBranch: Branch = {
                id: branchId,
                org_id: orgId,
                code: 'BR-01',
                name: 'الفرع الرئيسي',
                is_main: true,
                is_active: true,
                created_at: now,
                updated_at: now,
                sync_status: 'pending',
            };

            // 3. Main Warehouse Record
            const newWarehouse: Warehouse = {
                id: warehouseId,
                org_id: orgId,
                branch_id: branchId,
                code: 'WH-01',
                name: 'المستودع الرئيسي',
                is_main: true,
                is_active: true,
                created_at: now,
                updated_at: now,
                sync_status: 'pending',
            };

            // 4. Main Safe / Treasury Record
            const newTreasury: Treasury = {
                id: treasuryId,
                org_id: orgId,
                branch_id: branchId,
                name: 'الخزينة الرئيسية',
                account_code: '1110',
                type: 'safe',
                current_balance: 0,
                is_default: true,
                is_active: true,
                created_at: now,
                updated_at: now,
                sync_status: 'pending',
            };

            // 5. Super Admin / Owner User Record
            const newUser: User = {
                id: userId,
                org_id: orgId,
                branch_id: branchId,
                username: email.split('@')[0] || 'admin',
                full_name: fullName.trim(),
                email: email.trim(),
                phone: phone.trim(),
                role: 'owner', // Business owner; platform administration is a separate permission.
                pin_code_hash: password.trim(),
                is_active: true,
                created_at: now,
                updated_at: now,
                sync_status: 'pending',
            };

            // Standard Units & Expense Categories for the new organization
            const defaultUnits = [
                { id: uuidv4(), org_id: orgId, name: 'قطعة', symbol: 'قطعة', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'علبة', symbol: 'علبة', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'كرتونة', symbol: 'كرتونة', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'شريط', symbol: 'شريط', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'كيلوجرام', symbol: 'كجم', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
            ];

            const defaultExpenseCategories = [
                { id: uuidv4(), org_id: orgId, name: 'إيجارات ومقرات', code: 'EXP-01', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'كهرباء ومياه ومرافق', code: 'EXP-02', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'رواتب وأجور', code: 'EXP-03', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
                { id: uuidv4(), org_id: orgId, name: 'مصروفات عمومية وإدارية', code: 'EXP-06', is_active: true, created_at: now, updated_at: now, sync_status: 'pending' as const },
            ];

            // Atomic local storage in Dexie
            await db.transaction(
                'rw',
                [db.organizations, db.branches, db.warehouses, db.treasuries, db.users, db.units, db.expense_categories, db.app_settings, db.sync_queue],
                async () => {
                    await db.organizations.put(newOrg);
                    await db.branches.put(newBranch);
                    await db.warehouses.put(newWarehouse);
                    await db.treasuries.put(newTreasury);
                    await db.users.put(newUser);
                    await db.units.bulkPut(defaultUnits);
                    await db.expense_categories.bulkPut(defaultExpenseCategories);
                    await db.app_settings.put({
                        id: 'org_transport_token',
                        org_id: orgId,
                        value: transportToken,
                        description: 'Organization transport token for RLS (never synced to cloud).',
                        updated_at: now,
                        sync_status: 'synced',
                    });

                    await SyncQueueManager.enqueue('organizations', orgId, 'insert', newOrg);
                    await SyncQueueManager.enqueue('branches', branchId, 'insert', newBranch);
                    await SyncQueueManager.enqueue('warehouses', warehouseId, 'insert', newWarehouse);
                    await SyncQueueManager.enqueue('treasuries', treasuryId, 'insert', newTreasury);
                    await SyncQueueManager.enqueue('users', userId, 'insert', newUser);
                    for (const unit of defaultUnits) {
                        await SyncQueueManager.enqueue('units', unit.id, 'insert', unit);
                    }
                    for (const category of defaultExpenseCategories) {
                        await SyncQueueManager.enqueue('expense_categories', category.id, 'insert', category);
                    }
                }
            );

            // Seed the default chart of accounts for the new organization
            await AccountingRepository.ensureDefaultChartOfAccounts(orgId);

            // Direct online sync to Supabase if connected
            if (isSupabaseConfigured()) {
                try {
                    // Activate the org transport token for every subsequent cloud request
                    setOrgTransportToken(transportToken);

                    // 1. Register the organization row via SECURITY DEFINER RPC
                    // (no JWT / token exists yet, so the direct INSERT would be blocked by RLS).
                    const { error: rpcError } = await supabase.rpc('falcon_register_organization', {
                        p_id: orgId,
                        p_name: derivedOrgName,
                        p_currency: 'EGP',
                        p_transport_token: transportToken,
                    });
                    if (rpcError) {
                        throw rpcError;
                    }

                    // 2. Provision in cloud database via backend admin API route
                    try {
                        const provisionResponse = await fetch('/api/auth/register-user', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                email: email.trim(),
                                password: password.trim(),
                                fullName: fullName.trim(),
                                phone: phone.trim(),
                                orgId,
                                orgName: derivedOrgName,
                                activityType,
                                transportToken,
                                branchId,
                                warehouseId,
                                treasuryId,
                                userId,
                            }),
                        });
                        const provisionResult = await provisionResponse.json().catch(() => ({}));
                        if (!provisionResponse.ok) {
                            throw new Error(provisionResult.error || 'تعذر إنشاء الحساب السحابي. لم يتم تأكيد التسجيل.');
                        }
                    } catch (apiErr) {
                        console.error('Backend auth registration failed:', apiErr);
                        throw apiErr;
                    }

                    // 3. Direct client fallback upsert (strip offline-only sync_status)
                    const { sync_status: _s1, ...cleanBranch } = newBranch;
                    const { sync_status: _s2, ...cleanWarehouse } = newWarehouse;
                    const { sync_status: _s3, ...cleanTreasury } = newTreasury;
                    const { sync_status: _s4, ...cleanUser } = newUser;

                    await supabase.from('branches').upsert(cleanBranch, { onConflict: 'id' });
                    await supabase.from('warehouses').upsert(cleanWarehouse, { onConflict: 'id' });
                    await supabase.from('treasuries').upsert(cleanTreasury, { onConflict: 'id' });
                    await supabase.from('users').upsert(cleanUser, { onConflict: 'id' });

                    // 4. Attach session in Supabase Auth client if supported
                    try {
                        await supabase.auth.signUp({
                            email: email.trim(),
                            password: password.trim(),
                            options: {
                                data: {
                                    full_name: fullName.trim(),
                                    role: 'owner',
                                    org_id: orgId,
                                },
                            },
                        });
                    } catch (signUpErr) {
                        console.warn('Client-side signUp skipped:', signUpErr);
                    }
                } catch (cloudErr) {
                    console.warn('Supabase cloud registration queued:', cloudErr);
                }
            }

            // فترة تجربة مجانية 48 ساعة ثم رسالة تفعيل
            const expires = new Date(Date.now() + 48 * 60 * 60 * 1000);
            setTrial({
                orgName: newOrg.name,
                email: email.trim(),
                expiresAt: expires.toLocaleString('ar-EG', { dateStyle: 'long', timeStyle: 'short' })
            });
            toast.success('تم إنشاء حسابك — تجربة مجانية 48 ساعة');
            setCurrentUser(newUser);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'حدث خطأ أثناء إنشاء الحساب.';
            toast.error(msg);
        } finally {
            setIsLoading(false);
        }
    };

    if (trial) {
        const waText = `طلب تفعيل حساب Falcon ERP\n\nالمنشأة: ${trial.orgName}\nالبريد الإلكتروني: ${trial.email}\nانتهاء التجربة المجانية: ${trial.expiresAt}\n\nأرغب في تفعيل الحساب بعد انتهاء فترة التجربة.\n\nالباقة الشهرية: 900 جنيه رسوم تفعيل أول مرة ثم 200 جنيه شهريًا.\nالباقة السنوية: 3,000 جنيه مقدمًا لمدة 12 شهرًا، ثم 3,000 جنيه عند التجديد السنوي.`;
        return (
            <div className="min-h-screen w-full flex items-center justify-center bg-slate-950 px-5 py-12" dir="rtl">
                <div className="w-full max-w-xl rounded-3xl border border-white/10 bg-white/5 p-8 text-center text-white">
                    <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[#9A2634]/15 text-[#E0BD79]"><ShieldCheck className="h-7 w-7" /></div>
                    <h1 className="mt-5 text-2xl font-black">تم إنشاء حسابك بنجاح</h1>
                    <p className="mt-3 text-slate-300">استمتع بفترة تجربة مجانية كاملة لمدة <strong className="text-white">48 ساعة</strong> على كل مزايا المنظومة.</p>
                    <div className="mt-5 rounded-2xl border border-amber-400/20 bg-amber-500/10 p-4 text-sm text-amber-200">
                        تنتهي التجربة في: <strong>{trial.expiresAt}</strong>
                    </div>
                    <div className="mt-4 rounded-2xl border border-white/10 bg-slate-900/60 p-4 text-sm leading-relaxed text-slate-300">
                        بعد انتهاء التجربة يمكنك اختيار إحدى الباقتين: <strong className="text-amber-200">شهري: 900 ج.م رسوم تفعيل أول مرة ثم 200 ج.م شهريًا</strong>، أو <strong className="text-amber-200">سنوي: 3,000 ج.م لمدة 12 شهرًا</strong>. التحويل عبر فودافون كاش على <span dir="ltr" className="mx-1 font-black text-emerald-300">01034145441</span>.
                    </div>
                    <div className="mt-6 flex flex-wrap justify-center gap-3">
                        <a href={`https://wa.me/201034145441?text=${encodeURIComponent(waText)}`} target="_blank" rel="noreferrer">
                            <Button size="lg" className="h-12 gap-2 bg-emerald-600 hover:bg-emerald-500">
                                <MessageCircle className="h-5 w-5" /> إرسال بيانات التفعيل عبر واتساب
                            </Button>
                        </a>
                        <Button size="lg" variant="outline" className="h-12 border-white/20 bg-white/5 text-white hover:bg-white/10" onClick={() => router.push('/dashboard')}>
                            دخول المنظومة
                        </Button>
                    </div>
                    <p className="mt-5 text-xs text-slate-500">بيانات المنشأة والحساب تُرسل مع الطلب لتسريع التفعيل.</p>
                </div>
            </div>
        );
    }

    if (isCheckingAuth || currentUser || isLoading) {
        return (
            <div className="falcon-auth min-h-screen w-full flex items-center justify-center text-[#F7F0E7]">
                <div className="falcon-reveal flex flex-col items-center gap-4 rounded-3xl border border-[#C49A52]/25 bg-white/[.04] px-10 py-9 shadow-[0_24px_70px_rgba(0,0,0,.35)] backdrop-blur-xl">
                    <div className="relative h-16 w-16 overflow-hidden rounded-2xl border border-[#C49A52]/40 bg-[#241a1b] p-1 shadow-[0_18px_55px_rgba(154,38,52,.28)]">
                        <Image src="/falcon-emblem.webp" alt="Falcon ERP" fill sizes="64px" className="object-contain"/>
                    </div>
                    <div className="h-1 w-36 overflow-hidden rounded-full bg-[#C49A52]/15"><div className="h-full w-1/2 animate-[falcon-progress_1.4s_ease-in-out_infinite] rounded-full bg-gradient-to-l from-[#C49A52] to-[#9A2634]"/></div>
                    <span className="text-sm font-bold text-[#E6D7C8]">{isLoading ? 'جارٍ إنشاء حسابك وتجهيز مساحة العمل...' : 'جارٍ التحقق من الجلسة...'}</span>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen w-full flex flex-col lg:flex-row bg-[#F7F2EA] dark:bg-[#120C0D] select-none overflow-x-hidden transition-colors duration-300">
            {/* 1. Mobile & Tablet Top Branding Banner (< lg) */}
            <div className="lg:hidden w-full bg-gradient-to-br from-[#2A1719] via-[#170F10] to-[#100B0C] text-white px-6 py-6 flex flex-col items-center text-center shadow-lg relative overflow-hidden shrink-0">
                <div className="absolute -top-16 -right-16 w-44 h-44 rounded-full bg-[#9A2634]/20 blur-[60px] pointer-events-none" />

                {/* Compact Emblem */}
                <div className="relative w-14 h-14 overflow-hidden rounded-2xl border border-[#C49A52]/40 bg-[#241a1b] shadow-lg mb-2 z-10">
                    <Image src="/falcon-emblem.webp" alt="Falcon ERP" fill sizes="56px" className="object-contain p-1" />
                </div>

                <h1 className="text-xl font-black text-white tracking-tight z-10">
                    Falcon ERP
                </h1>
                <p className="text-2xs font-semibold text-[#E8C98C]/90 z-10 mt-0.5">
                    منظومة الإدارة المالية والمخزنية المتكاملة
                </p>
            </div>

            {/* 2. Desktop Right Branding Panel (>= lg) */}
            <div className="hidden lg:block lg:w-[50%] xl:w-[52%] min-h-screen shrink-0">
                <AuthBrandingPanel mode="register" />
            </div>

            {/* 3. Form Side (Left on Desktop, Below Banner on Mobile) */}
            <div className="w-full lg:w-[50%] xl:w-[48%] min-h-screen flex flex-col items-center justify-center py-6 px-4 sm:px-8 relative overflow-y-auto">
                <div className="w-full max-w-[460px] my-auto flex flex-col items-center py-2">
                    {/* Top bar controls */}
                    <div className="w-full flex items-center justify-between mb-2.5 sm:mb-3">
                        <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Falcon System Registration</span>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={toggleTheme}
                            className="w-8 h-8 rounded-xl text-muted-foreground hover:text-foreground cursor-pointer"
                            title={isDarkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
                        >
                            {isDarkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-600" />}
                        </Button>
                    </div>

                    <Card className="w-full border-[#E6D9CA] dark:border-[#3B2928] bg-[#FFFCF7] dark:bg-[#1A1213] shadow-2xl shadow-slate-200/50 dark:shadow-black/60 rounded-3xl overflow-hidden">
                        {/* shadcn Tabs Switcher */}
                        <div className="p-4 sm:p-5 pb-0">
                            <Tabs defaultValue="register" className="w-full">
                                <TabsList className="grid w-full grid-cols-2 bg-[#F1E9DF] dark:bg-[#24191A] p-1 rounded-2xl h-10 border border-[#E6D9CA] dark:border-[#3B2928]">
                                    <TabsTrigger
                                        value="login"
                                        onClick={() => router.push('/login')}
                                        className="rounded-xl text-xs font-black cursor-pointer text-slate-600 dark:text-slate-400 hover:text-foreground transition-all"
                                    >
                                        تسجيل الدخول
                                    </TabsTrigger>
                                    <TabsTrigger
                                        value="register"
                                        className="rounded-xl text-xs font-black cursor-default data-[state=active]:bg-[#9A2634] data-[state=active]:text-white data-[state=active]:shadow-md transition-all"
                                    >
                                        إنشاء حساب منشأة
                                    </TabsTrigger>
                                </TabsList>
                            </Tabs>
                        </div>

                        <CardHeader className="text-center pb-2 pt-3 sm:pt-4 px-4 sm:px-6">
                            <CardTitle className="text-xl sm:text-2xl font-black text-[#24191A] dark:text-[#F7F0E7] tracking-tight">
                                إنشاء حساب منشأة
                            </CardTitle>
                            <CardDescription className="text-xs font-medium text-slate-500 dark:text-slate-400">
                                أنشئ مساحة عمل لنشاطك، واختر المجال حتى نهيئ لك المصطلحات والواجهات المناسبة.
                            </CardDescription>
                        </CardHeader>

                        <CardContent className="p-4 sm:p-6 pt-1 sm:pt-2">
                            {/* Register Form */}
                            <form onSubmit={handleRegister} className="space-y-3">
                                {/* Full Name */}
                                <div className="space-y-1">
                                    <Label htmlFor="fullName" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                        الاسم الكامل
                                    </Label>
                                    <Input
                                        id="fullName"
                                        type="text"
                                        value={fullName}
                                        onChange={(e) => setFullName(e.target.value)}
                                        placeholder="أدخل اسمك بالكامل"
                                        required
                                        className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm"
                                        icon={<UserIcon className="w-4 h-4 text-slate-400" />}
                                    />
                                </div>

                                {/* Organization Name */}
                                <div className="space-y-1">
                                    <Label htmlFor="orgName" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                        اسم المنشأة
                                    </Label>
                                    <Input
                                        id="orgName"
                                        type="text"
                                        value={orgName}
                                        onChange={(e) => setOrgName(e.target.value)}
                                        placeholder="مثال: مؤسسة Falcon للتجارة"
                                        required
                                        className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm"
                                        icon={<Store className="w-4 h-4 text-slate-400" />}
                                    />
                                </div>

                                {/* Contact Phone */}
                                <div className="space-y-1">
                                    <Label htmlFor="phone" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                        رقم الهاتف / واتساب
                                    </Label>
                                    <Input
                                        id="phone"
                                        type="tel"
                                        value={phone}
                                        onChange={(e) => setPhone(e.target.value)}
                                        placeholder="01xxxxxxxxx"
                                        required
                                        className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm"
                                    />
                                </div>

                                {/* Email Address */}
                                <div className="space-y-1">
                                    <Label htmlFor="email" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                        البريد الإلكتروني
                                    </Label>
                                    <Input
                                        id="email"
                                        type="email"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        placeholder="example@domain.com"
                                        required
                                        className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm"
                                        icon={<Mail className="w-4 h-4 text-slate-400" />}
                                    />
                                </div>

                                {/* Activity Type */}
                                <div className="space-y-1">
                                    <Label htmlFor="activityType" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                        نوع النشاط التجاري
                                    </Label>
                                    <Select value={activityType} onValueChange={setActivityType}>
                                        <SelectTrigger className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm font-semibold flex items-center justify-between px-3">
                                            <div className="flex items-center gap-2 overflow-hidden">
                                                <Store className="w-4 h-4 text-slate-400 shrink-0" />
                                                <SelectValue placeholder="اختر مجال منشأتك" />
                                            </div>
                                        </SelectTrigger>
                                        <SelectContent className="rounded-xl">
                                            <SelectItem value="retail">التجارة العامة — جملة وتجزئة</SelectItem>
                                            <SelectItem value="supermarket">السوبر ماركت وتجارة الأغذية</SelectItem>
                                            <SelectItem value="pharmacy">الصيدليات والمستلزمات الطبية</SelectItem>
                                            <SelectItem value="clothing">الأزياء والملابس والأحذية</SelectItem>
                                            <SelectItem value="electronics">الإلكترونيات والأجهزة</SelectItem>
                                            <SelectItem value="mobile_shop">متاجر الهواتف وخدمات الصيانة</SelectItem>
                                            <SelectItem value="hardware">مواد البناء والأدوات والدهانات</SelectItem>
                                            <SelectItem value="restaurant">المطاعم وخدمات الأغذية</SelectItem>
                                            <SelectItem value="cafe">المقاهي والكافيهات</SelectItem>
                                            <SelectItem value="shop_fitting">التجهيزات والديكور والتشطيبات</SelectItem>
                                            <SelectItem value="education">التعليم والتدريب والمكتبات</SelectItem>
                                            <SelectItem value="services">الخدمات المهنية ومراكز الخدمات</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>

                                {/* Enable Installments Feature Toggle */}
                                <div className="p-2.5 rounded-xl bg-[#F7F0E7] dark:bg-[#24191A] border border-[#C49A52]/25 flex items-center justify-between cursor-pointer" onClick={() => setEnableInstallments(!enableInstallments)}>
                                    <div className="space-y-0.5 text-right">
                                        <span className="text-xs font-bold text-slate-800 dark:text-slate-200 block">
                                            تفعيل مبيعات التقسيط والضامنين (إمكانية إضافية)
                                        </span>
                                        <span className="text-3xs text-slate-500 dark:text-slate-400 block font-medium">
                                            تتيح جدولة الأقساط الشهريّة، حاسبة الفوائد، وتسجيل الضامنين
                                        </span>
                                    </div>
                                    <input
                                        type="checkbox"
                                        checked={enableInstallments}
                                        onChange={(e) => setEnableInstallments(e.target.checked)}
                                        className="w-4 h-4 rounded text-[#9A2634] focus:ring-[#9A2634] cursor-pointer"
                                    />
                                </div>

                                {/* Passwords - Grid for sm and up */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
                                    {/* Password */}
                                    <div className="space-y-1">
                                        <Label htmlFor="password" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                            كلمة المرور
                                        </Label>
                                        <Input
                                            id="password"
                                            type={showPassword ? 'text' : 'password'}
                                            value={password}
                                            onChange={(e) => setPassword(e.target.value)}
                                            placeholder="••••••••"
                                            required
                                            className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm tracking-wider"
                                            icon={<Lock className="w-4 h-4 text-slate-400" />}
                                            trailingIcon={
                                                <button
                                                    type="button"
                                                    onClick={() => setShowPassword(!showPassword)}
                                                    className="cursor-pointer text-slate-400 hover:text-slate-600 focus:outline-none"
                                                    title={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                                                >
                                                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                                </button>
                                            }
                                        />
                                    </div>

                                    {/* Confirm Password */}
                                    <div className="space-y-1">
                                        <Label htmlFor="confirmPassword" className="block text-slate-700 dark:text-slate-300 font-bold text-xs text-right">
                                            تأكيد كلمة المرور
                                        </Label>
                                        <Input
                                            id="confirmPassword"
                                            type={showConfirmPassword ? 'text' : 'password'}
                                            value={confirmPassword}
                                            onChange={(e) => setConfirmPassword(e.target.value)}
                                            placeholder="••••••••"
                                            required
                                            className="h-10 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-xs sm:text-sm tracking-wider"
                                            icon={<ShieldCheck className="w-4 h-4 text-slate-400" />}
                                            trailingIcon={
                                                <button
                                                    type="button"
                                                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                                    className="cursor-pointer text-slate-400 hover:text-slate-600 focus:outline-none"
                                                    title={showConfirmPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                                                >
                                                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                                </button>
                                            }
                                        />
                                    </div>
                                </div>

                                {/* Submit Button */}
                                <Button
                                    type="submit"
                                    disabled={isLoading}
                                    className="w-full h-10.5 sm:h-11 bg-gradient-to-l from-[#7F202C] via-[#9A2634] to-[#B64A4E] hover:from-[#6E1B25] hover:to-[#9A2634] text-white font-black text-xs sm:text-sm rounded-xl shadow-lg shadow-[#9A2634]/20 transition-all mt-3.5 active:scale-[0.99] cursor-pointer flex items-center justify-center gap-2"
                                >
                                    {isLoading ? (
                                        <div className="flex items-center gap-2">
                                            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                            <span>جارٍ إعداد منشأتك وتأمين مساحة العمل...</span>
                                        </div>
                                    ) : (
                                        <>
                                            <UserPlus className="w-4 h-4 ml-1.5" />
                                            <span>إنشاء الحساب</span>
                                        </>
                                    )}
                                </Button>
                            </form>
                        </CardContent>

                        <CardFooter className="flex justify-center border-t border-slate-100 dark:border-slate-800/80 py-3">
                            <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                                لديك حساب بالفعل؟{''}
                                <Link href="/login" className="text-primary font-bold hover:underline mr-1">
                                    تسجيل الدخول
                                </Link>
                            </p>
                        </CardFooter>
                    </Card>
                </div>
            </div>
        </div>
    );
}