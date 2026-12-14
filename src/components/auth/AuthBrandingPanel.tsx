import React from 'react';
import Image from 'next/image';
import { ShieldCheck, Zap, RefreshCw, TrendingUp } from 'lucide-react';

interface AuthBrandingPanelProps {
    mode?: 'login' | 'register';
}

export const AuthBrandingPanel: React.FC<AuthBrandingPanelProps> = ({ mode = 'login' }) => {
    return (
        <div className="relative hidden lg:flex flex-col items-center justify-between w-full h-full p-8 xl:p-12 overflow-hidden bg-gradient-to-br from-[#2A1719] via-[#170F10] to-[#100B0C] text-white select-none border-l border-slate-800/60">
            {/* Ambient background glow effects */}
            <div className="absolute -top-32 -right-32 w-96 h-96 rounded-full bg-[#9A2634]/20 blur-[140px] pointer-events-none" />
            <div className="absolute -bottom-32 -left-32 w-96 h-96 rounded-full bg-[#C49A52]/12 blur-[150px] pointer-events-none" />
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-80 h-80 rounded-full bg-[#9A2634]/10 blur-[130px] pointer-events-none" />

            {/* Top Brand Tag */}
            <div className="w-full flex items-center justify-between z-10">
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/5 border border-white/10 backdrop-blur-md text-xs font-semibold text-[#E8C98C]">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    <span>منظومة فالكون لإدارة المؤسسات</span>
                </div>
                <span className="text-xs font-mono font-bold text-slate-400">v2.5 Enterprise</span>
            </div>

            {/* Center Hero Block */}
            <div className="flex flex-col items-center text-center max-w-lg z-10 my-auto py-8">
                {/* Sleek Falcon Emblem */}
                <div className="relative mb-6 flex items-center justify-center group falcon-float">
                    <div className="absolute inset-0 rounded-3xl bg-gradient-to-r from-[#C49A52] to-[#9A2634] blur-xl opacity-40 group-hover:opacity-60 transition-opacity" />
                    <div className="relative w-28 h-28 overflow-hidden rounded-3xl border border-[#C49A52]/40 bg-[#241a1b] shadow-[0_22px_60px_rgba(154,38,52,.28)]">
                        <Image src="/falcon-emblem.webp" alt="شعار Falcon ERP" fill sizes="112px" className="object-contain" priority />
                    </div>
                </div>

                {/* Main Brand Heading */}
                <h1 className="text-3xl xl:text-4xl font-black tracking-tight text-white mb-3">
                    Falcon ERP
                </h1>
                <p className="text-base font-bold text-[#E8C98C]/90 mb-1">
                    نظام الإدارة المالية والمخزنية المتكامل
                </p>
                <p className="text-xs text-slate-400 max-w-sm mb-8 leading-relaxed">
                    إدارة متكاملة لنقاط البيع، الحسابات العامة، المخازن، والرواتب بمعمارية Offline-First تساعدك على مواصلة العمليات الأساسية عند انقطاع الاتصال.
                </p>

                {/* Feature Highlights Grid */}
                <div className="w-full grid grid-cols-1 gap-3 text-right">
                    <div className="flex items-start gap-3.5 p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md shadow-lg">
                        <div className="w-9 h-9 rounded-xl bg-[#9A2634]/15 border border-[#B64A4E]/25 flex items-center justify-center text-[#E0BD79] shrink-0 mt-0.5">
                            <Zap className="w-4.5 h-4.5" />
                        </div>
                        <div>
                            <h4 className="text-xs font-black text-white">نقاط بيع سريعة (POS) دون انقطاع</h4>
                            <p className="text-2xs text-slate-400 mt-0.5 leading-relaxed">
                                استمر في البيع وإصدار الفواتير وطباعة الباركود والورديات حتى في حال انقطاع الإنترنت.
                            </p>
                        </div>
                    </div>

                    <div className="flex items-start gap-3.5 p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md shadow-lg">
                        <div className="w-9 h-9 rounded-xl bg-[#C49A52]/15 border border-[#C49A52]/25 flex items-center justify-center text-[#E0BD79] shrink-0 mt-0.5">
                            <TrendingUp className="w-4.5 h-4.5" />
                        </div>
                        <div>
                            <h4 className="text-xs font-black text-white">محاسبة تلقائية وقيود مزدوجة</h4>
                            <p className="text-2xs text-slate-400 mt-0.5 leading-relaxed">
                                تسجيل العمليات وربطها بالدورة المحاسبية لتسهيل متابعة القيود والأرصدة.
                            </p>
                        </div>
                    </div>

                    <div className="flex items-start gap-3.5 p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md shadow-lg">
                        <div className="w-9 h-9 rounded-xl bg-[#9A2634]/15 border border-[#B64A4E]/25 flex items-center justify-center text-[#E0BD79] shrink-0 mt-0.5">
                            <RefreshCw className="w-4.5 h-4.5" />
                        </div>
                        <div>
                            <h4 className="text-xs font-black text-white">مزامنة سحابية منظمة</h4>
                            <p className="text-2xs text-slate-400 mt-0.5 leading-relaxed">
                                مزامنة البيانات مع السحابة عند توفر الاتصال، مع متابعة حالة العمليات والأجهزة.
                            </p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Bottom Trust Indicators */}
            <div className="flex items-center justify-center gap-6 text-xs font-semibold text-slate-400 z-10 pt-4 border-t border-white/5 w-full">
                <span className="flex items-center gap-1.5 text-slate-300">
                    <ShieldCheck className="w-4 h-4 text-[#E0BD79]" />
                    حماية متعددة الطبقات
                </span>
                <span className="text-slate-600">•</span>
                <span className="flex items-center gap-1.5 text-slate-300">
                    <Zap className="w-4 h-4 text-[#E0BD79]" />
                    معمارية Offline-First
                </span>
                <span className="text-slate-600">•</span>
                <span className="flex items-center gap-1.5 text-slate-300">
                    <RefreshCw className="w-4 h-4 text-[#E0BD79]" />
                    مزامنة سحابية منظمة
                </span>
            </div>
        </div>
    );
};