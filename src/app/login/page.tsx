'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AuthBrandingPanel } from '@/components/auth/AuthBrandingPanel';
import { AuthRepository } from '@/modules/auth/auth_repository';
import { useSessionStore } from '@/core/state/useSessionStore';
import { toast } from 'sonner';
import { db } from '@/core/db/app_database';
import { Eye, EyeOff, Lock, User, Sun, Moon, LogIn, ShieldCheck } from 'lucide-react';

export default function LoginPage() {
    const router = useRouter();
    const { currentUser, setCurrentUser } = useSessionStore();

    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isDarkMode, setIsDarkMode] = useState(false);
    const [isCheckingAuth, setIsCheckingAuth] = useState(true);
    const [isRegistrationEnabled, setIsRegistrationEnabled] = useState(true);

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

        // Check if registration is enabled
        Promise.all([
            db.app_settings.get('enable_registration'),
            db.app_settings.get('allow_public_registration')
        ]).then(([s1, s2]) => {
            const val1 = s1?.value?.toLowerCase();
            const val2 = s2?.value?.toLowerCase();
            if (val1 === 'false' || val2 === 'false') {
                setIsRegistrationEnabled(false);
            }
        }).catch(() => { });
    }, []);

    const toggleTheme = () => {
        const next = !isDarkMode;
        setIsDarkMode(next);
        if (next) {
            document.documentElement.classList.add('dark');
            document.documentElement.setAttribute('data-theme', 'dark');
            localStorage.setItem('falcon_theme', 'dark');
        } else {
            document.documentElement.classList.remove('dark');
            document.documentElement.setAttribute('data-theme', 'light');
            localStorage.setItem('falcon_theme', 'light');
        }
        window.dispatchEvent(new Event('falcon_theme_change'));
    };

    // If already authenticated, redirect to home and prevent returning to login
    useEffect(() => {
        let active = true;
        const storedUser = AuthRepository.getCurrentUser();
        void AuthRepository.isCurrentSessionPlatformAdmin().then((isPlatformAdmin) => {
            if (!active) return;
            if (isPlatformAdmin) {
                router.replace('/platform-admin');
                return;
            }
            if (storedUser || currentUser) router.replace('/dashboard');
            else setIsCheckingAuth(false);
        }).catch(() => {
            if (!active) return;
            if (storedUser || currentUser) router.replace('/dashboard');
            else setIsCheckingAuth(false);
        });
        return () => { active = false; };
    }, [currentUser, router]);

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsLoading(true);

        try {
            // Platform admins must be routed before tenant login can seed or expose tenant data.
            if (email.includes('@') && await AuthRepository.loginAsPlatformAdmin(email, password)) {
                window.dispatchEvent(new Event('falcon:identity-changed'));
                router.replace('/platform-admin');
                return;
            }

            // 1. PIN or Quick code login (especially for cashiers)
            if (/^\d{4,6}$/.test(password) && !email.includes('@')) {
                const userByPin = await AuthRepository.loginWithPin(password);
                if (userByPin) {
                    toast.success(`مرحباً بك مجدداً يا ${userByPin.full_name}`);
                    setCurrentUser(userByPin);
                    window.dispatchEvent(new Event('falcon:identity-changed'));
                    router.replace('/dashboard');
                    return;
                }
            }

            // 2. Email / Username credential authentication
            const result = await AuthRepository.loginWithEmail(email, password);
            if (result.user) {
                toast.success(`تم تسجيل الدخول بنجاح! مرحباً بك يا ${result.user.full_name}`);
                setCurrentUser(result.user);
                window.dispatchEvent(new Event('falcon:identity-changed'));
                router.replace('/dashboard');
            } else {
                toast.error(result.error || 'فشل تسجيل الدخول. يرجى التحقق من البيانات.');
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'حدث خطأ غير متوقع أثناء تسجيل الدخول.';
            toast.error(msg);
        } finally {
            setIsLoading(false);
        }
    };

    const cachedPlatformOperator = currentUser?.role === 'super_admin' || AuthRepository.getCurrentUser()?.role === 'super_admin';

    if (cachedPlatformOperator && !isCheckingAuth && !isLoading) {
        return (
            <div className="grid min-h-[100dvh] place-items-center bg-[#120C0D] px-5 text-center text-[#F7F0E7]" dir="rtl">
                <div className="max-w-md rounded-3xl border border-[#C49A52]/25 bg-[#1A1213] p-7 shadow-2xl">
                    <ShieldCheck className="mx-auto mb-4 h-10 w-10 text-[#D6B16E]"/>
                    <h1 className="text-xl font-black">حساب مسؤول المنصة</h1>
                    <p className="mt-3 text-sm leading-7 text-[#C8B7A7]">هذا الحساب لا يفتح مساحة بيانات منشأة. يلزم اتصال مباشر للتحقق من صلاحية إدارة منصة Logixa.</p>
                    <Button className="mt-5 bg-[#9A2634] hover:bg-[#B23845]" onClick={() => window.location.reload()}>إعادة التحقق</Button>
                </div>
            </div>
        );
    }

    if (isCheckingAuth || currentUser || isLoading) {
        return (
            <div className="min-h-[100dvh] w-full flex items-center justify-center bg-[#F7F2EA] dark:bg-[#120C0D]">
                <div className="flex flex-col items-center gap-3">
                    <div className="h-14 w-14 rounded-2xl border border-[#C49A52]/40 bg-gradient-to-br from-[#3A2022] to-[#160F10] p-3 shadow-[0_18px_55px_rgba(154,38,52,.28)]">
                        <ShieldCheck className="h-full w-full text-[#E0BD79]" />
                    </div>
                    <div className="h-1 w-36 overflow-hidden rounded-full bg-[#C49A52]/15"><div className="h-full w-1/2 animate-[falcon-progress_1.4s_ease-in-out_infinite] rounded-full bg-gradient-to-l from-[#C49A52] to-[#9A2634]" /></div>
                    <span className="text-sm font-bold text-[#6B5550] dark:text-[#E6D7C8]">{isLoading ? 'جارٍ التحقق من بيانات الدخول وتأمين الجلسة...' : 'جارٍ التحقق من الجلسة...'}</span>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-[100dvh] w-full flex flex-col lg:flex-row bg-[#F7F2EA] dark:bg-[#120C0D] select-none overflow-x-hidden transition-colors duration-300">
            {/* 1. Mobile & Tablet Top Branding Banner (< lg) */}
            <div className="lg:hidden w-full bg-gradient-to-br from-[#2A1719] via-[#170F10] to-[#100B0C] text-white px-6 py-8 flex flex-col items-center text-center shadow-lg relative overflow-hidden">
                <div className="absolute -top-16 -right-16 w-44 h-44 rounded-full bg-[#9A2634]/20 blur-[60px] pointer-events-none" />

                {/* Emblem */}
                <div className="relative w-16 h-16 overflow-hidden rounded-2xl border border-[#C49A52]/40 bg-[#241a1b] shadow-lg mb-3 z-10">
                    <Image src="/falcon-emblem.webp" alt="شعار Falcon ERP" fill sizes="64px" className="object-contain p-0.5" priority />
                </div>

                <h1 className="text-2xl font-black text-white tracking-tight z-10">
                    Falcon ERP
                </h1>
                <p className="text-xs font-semibold text-[#E8C98C]/90 z-10 mt-1">
                    منظومة الإدارة المالية والمخزنية المتكاملة
                </p>
            </div>

            {/* 2. Desktop Right Branding Panel (>= lg) */}
            <div className="hidden lg:block lg:w-[50%] xl:w-[52%] min-h-screen">
                <AuthBrandingPanel />
            </div>

            {/* 3. Form Side (Left on Desktop, Below Banner on Mobile) */}
            <div className="w-full lg:w-[50%] xl:w-[48%] min-h-screen flex flex-col items-center py-6 sm:py-8 px-4 sm:px-8 relative overflow-y-auto">
                <div className="w-full max-w-[430px] my-auto flex flex-col items-center">
                    {/* Top bar controls */}
                    <div className="w-full flex items-center justify-between mb-3 sm:mb-4">
                        <span className="text-xs font-bold text-muted-foreground">Falcon System Access</span>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={toggleTheme}
                            className="w-9 h-9 rounded-xl text-muted-foreground hover:text-foreground"
                            title={isDarkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
                        >
                            {isDarkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-600" />}
                        </Button>
                    </div>

                    <Card className="w-full border-[#E6D9CA] dark:border-[#3B2928] bg-[#FFFCF7] dark:bg-[#1A1213] shadow-2xl shadow-slate-200/50 dark:shadow-black/60 rounded-3xl overflow-hidden">
                        {/* shadcn Tabs Switcher */}
                        <div className="p-5 sm:p-6 pb-0">
                            <Tabs defaultValue="login" className="w-full">
                                <TabsList className="grid w-full grid-cols-2 bg-[#F1E9DF] dark:bg-[#24191A] p-1 rounded-2xl h-11 border border-[#E6D9CA] dark:border-[#3B2928]">
                                    <TabsTrigger
                                        value="login"
                                        className="rounded-xl text-xs font-black cursor-default data-[state=active]:bg-[#9A2634] data-[state=active]:text-white data-[state=active]:shadow-md transition-all"
                                    >
                                        تسجيل الدخول
                                    </TabsTrigger>
                                    <TabsTrigger
                                        value="register"
                                        onClick={() => router.push('/register')}
                                        className="rounded-xl text-xs font-bold cursor-pointer text-muted-foreground hover:text-foreground transition-all"
                                    >
                                        إنشاء حساب منشأة
                                    </TabsTrigger>
                                </TabsList>
                            </Tabs>
                        </div>

                        <CardHeader className="text-center pb-3 pt-5">
                            <CardTitle className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
                                تسجيل الدخول
                            </CardTitle>
                            <CardDescription className="text-xs sm:text-sm font-medium text-muted-foreground">
                                سجل دخولك الآن للوصول إلى لوحة التحكم الخاصة بمنشأتك
                            </CardDescription>
                        </CardHeader>

                        <CardContent className="space-y-4">
                            <form onSubmit={handleLogin} className="space-y-4">
                                {/* Email / Username Field */}
                                <div className="space-y-2">
                                    <Label htmlFor="email" className="block text-foreground font-bold text-xs sm:text-sm text-right">
                                        البريد الإلكتروني أو اسم المستخدم
                                    </Label>
                                    <Input
                                        id="email"
                                        type="text"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        placeholder="example@domain.com"
                                        required
                                        className="h-11 sm:h-12 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-sm"
                                        icon={<User className="w-4 h-4 text-muted-foreground" />}
                                    />
                                </div>

                                {/* Password Field */}
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between">
                                        <span className="text-2xs font-semibold text-muted-foreground hover:text-primary transition-colors cursor-pointer">
                                            نسيت كلمة المرور؟
                                        </span>
                                        <Label htmlFor="password" className="block text-foreground font-bold text-xs sm:text-sm text-right">
                                            كلمة المرور
                                        </Label>
                                    </div>
                                    <Input
                                        id="password"
                                        type={showPassword ? 'text' : 'password'}
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        placeholder="••••••••"
                                        required
                                        className="h-11 sm:h-12 bg-[#F7F2EA] dark:bg-[#100B0C] border-[#E6D9CA] dark:border-[#3B2928] rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30 text-sm tracking-wider"
                                        icon={<Lock className="w-4 h-4 text-muted-foreground" />}
                                        trailingIcon={
                                            <button
                                                type="button"
                                                onClick={() => setShowPassword(!showPassword)}
                                                className="cursor-pointer text-muted-foreground hover:text-foreground focus:outline-none"
                                                title={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                                            >
                                                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                            </button>
                                        }
                                    />
                                </div>

                                {/* Submit Button */}
                                <Button
                                    type="submit"
                                    disabled={isLoading}
                                    className="w-full h-12 bg-gradient-to-l from-[#7F202C] via-[#9A2634] to-[#B64A4E] hover:from-[#6E1B25] hover:to-[#9A2634] text-white font-black text-base rounded-xl shadow-lg shadow-[#9A2634]/25 transition-all mt-4 active:scale-[0.99] cursor-pointer flex items-center justify-center gap-2"
                                >
                                    {isLoading ? (
                                        <div className="flex items-center gap-2">
                                            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                            <span>جاري التحقق من الحساب...</span>
                                        </div>
                                    ) : (
                                        <>
                                            <LogIn className="w-4 h-4 ml-1.5" />
                                            <span>تسجيل الدخول</span>
                                        </>
                                    )}
                                </Button>
                            </form>
                        </CardContent>

                        {isRegistrationEnabled && (
                            <CardFooter className="flex justify-center border-t border-slate-100 dark:border-slate-800/80 pt-4 pb-4">
                                <p className="text-xs font-semibold text-muted-foreground">
                                    ليس لديك حساب؟{''}
                                    <Link href="/register" className="text-primary font-bold hover:underline mr-1">
                                        إنشاء حساب جديد
                                    </Link>
                                </p>
                            </CardFooter>
                        )}
                    </Card>
                </div>
            </div>
        </div>
    );
}