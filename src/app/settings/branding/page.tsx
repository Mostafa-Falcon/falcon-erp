'use client';

import React, { useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { useSessionStore } from '@/core/state/useSessionStore';
import { SettingsRepository } from '@/modules/settings/settings_repository';
import { supabase } from '@/core/supabase/supabase_client';
import { db } from '@/core/db/app_database';
import type { Organization } from '@/types';
import { ImagePlus, Palette, RotateCcw, Save, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

const FALCON_PRIMARY = '#9A2634';
const FALCON_ACCENT = '#C49A52';
const MAX_LOGO_BYTES = 1024 * 1024;

export default function OrganizationBrandingPage() {
  const { currentUser } = useSessionStore();
  const isOwner = currentUser?.role === 'owner' || currentUser?.role === 'super_admin';
  const orgId = currentUser?.org_id || '';
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [logo, setLogo] = useState('');
  const [primary, setPrimary] = useState(FALCON_PRIMARY);
  const [accent, setAccent] = useState(FALCON_ACCENT);
  const [saving, setSaving] = useState(false);
  const [logoFile, setLogoFile] = useState<File | null>(null);

  useEffect(() => {
    if (!orgId) return;
    void db.organizations.get(orgId).then((org) => {
      if (!org) return;
      setOrganization(org);
      setLogo(org.logo_url || '');
      setPrimary(/^#[\da-f]{6}$/i.test(org.brand_primary_color || '') ? org.brand_primary_color! : FALCON_PRIMARY);
      setAccent(/^#[\da-f]{6}$/i.test(org.brand_accent_color || '') ? org.brand_accent_color! : FALCON_ACCENT);
    });
  }, [orgId]);

  const handleLogo = (file?: File) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error('صيغة الشعار يجب أن تكون PNG أو JPG أو WEBP');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast.error('حجم الشعار يجب ألا يتجاوز 1 ميجابايت');
      return;
    }
    setLogoFile(file);
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result || ''));
    reader.onerror = () => toast.error('تعذر قراءة ملف الشعار');
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (!orgId || !organization || !isOwner) return;
    setSaving(true);
    try {
      let persistedLogoUrl = logo;
      let fileToUpload = logoFile;
      if (!fileToUpload && logo.startsWith('data:image/')) {
        const legacyResponse = await fetch(logo);
        const legacyBlob = await legacyResponse.blob();
        fileToUpload = new File([legacyBlob], 'legacy-organization-logo', { type: legacyBlob.type });
      }
      if (fileToUpload) {
        const extension = fileToUpload.type === 'image/png' ? 'png' : fileToUpload.type === 'image/webp' ? 'webp' : 'jpg';
        const objectPath = `${orgId}/logo-${Date.now()}.${extension}`;
        const { error: uploadError } = await supabase.storage
          .from('organization-branding')
          .upload(objectPath, fileToUpload, { contentType: fileToUpload.type, upsert: true, cacheControl: '3600' });
        if (uploadError) throw new Error(`تعذر رفع شعار المنشأة: ${uploadError.message}`);
        const { data: publicUrl } = supabase.storage.from('organization-branding').getPublicUrl(objectPath);
        persistedLogoUrl = publicUrl.publicUrl;
      }
      await SettingsRepository.updateOrganization(orgId, {
        logo_url: persistedLogoUrl,
        brand_primary_color: primary,
        brand_accent_color: accent,
      });
      setLogo(persistedLogoUrl);
      setLogoFile(null);
      document.documentElement.style.setProperty('--primary', primary);
      document.documentElement.style.setProperty('--ring', primary);
      document.documentElement.style.setProperty('--brand', primary);
      document.documentElement.style.setProperty('--brand-hover', primary);
      document.documentElement.style.setProperty('--tenant-accent', accent);
      toast.success('تم حفظ الهوية البصرية للمنشأة');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر حفظ الهوية البصرية');
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setPrimary(FALCON_PRIMARY);
    setAccent(FALCON_ACCENT);
  };

  return (
    <AppShell title="الهوية البصرية للمنشأة" subtitle="خصص ألوان وشعار منشأتك دون التأثير على هوية المنشآت الأخرى.">
      {!isOwner ? (
        <div className="mx-auto max-w-2xl rounded-2xl border border-amber-300 bg-amber-50 p-5 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">هذه الإعدادات متاحة لصاحب المنشأة فقط.</div>
      ) : <div className="mx-auto grid max-w-5xl gap-5 lg:grid-cols-[1.1fr_.9fr]">
        <section className="rounded-2xl border border-line bg-surface p-5 shadow-sm space-y-5">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-primary/10 p-3 text-primary"><Palette className="h-5 w-5" /></div>
            <div><h2 className="font-black text-lg">شعار وألوان المنشأة</h2><p className="text-sm text-muted-foreground">تظهر الهوية في القائمة والفواتير والواجهات المدعومة.</p></div>
          </div>

          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-dashed border-line p-4">
            <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-xl border border-line bg-white">
              {logo ? <img src={logo} alt="شعار المنشأة" className="h-full w-full object-contain p-2" /> : <img src="/falcon-emblem.webp" alt="Falcon" className="h-full w-full object-contain p-2" />}
            </div>
            <div className="flex-1 space-y-1">
              <p className="font-bold">شعار {organization?.name || 'المنشأة'}</p>
              <p className="text-xs text-muted-foreground">يفضل PNG بخلفية شفافة. الحد الأقصى 1 ميجابايت. يُحفظ الشعار في مساحة تخزين المنشأة وليس داخل سجل البيانات.</p>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-bold hover:bg-muted">
                <ImagePlus className="h-4 w-4" /> اختيار شعار
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => handleLogo(e.target.files?.[0])} />
              </label>
              {logo && <button type="button" onClick={() => { setLogo(''); setLogoFile(null); }} className="mr-2 text-xs font-bold text-red-600">إزالة الشعار</button>}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-2"><span className="block text-sm font-bold">اللون الأساسي</span><span className="flex items-center gap-3 rounded-lg border border-line p-2"><input type="color" value={primary} onChange={(e) => setPrimary(e.target.value)} className="h-10 w-12 cursor-pointer rounded border-0 bg-transparent"/><span dir="ltr" className="font-mono text-sm">{primary}</span></span></label>
            <label className="space-y-2"><span className="block text-sm font-bold">اللون المساعد</span><span className="flex items-center gap-3 rounded-lg border border-line p-2"><input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-10 w-12 cursor-pointer rounded border-0 bg-transparent"/><span dir="ltr" className="font-mono text-sm">{accent}</span></span></label>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" onClick={reset}><RotateCcw className="ml-2 h-4 w-4"/> ألوان Falcon الافتراضية</Button>
            <Button type="button" onClick={save} disabled={saving || !organization || !isOwner}><Save className="ml-2 h-4 w-4"/>{saving ? 'جارٍ الحفظ...' : 'حفظ الهوية'}</Button>
          </div>
        </section>

        <section className="space-y-4">
          <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm space-y-4">
            <h2 className="font-black">معاينة مباشرة</h2>
            <div className="overflow-hidden rounded-xl border border-line">
              <div className="flex items-center gap-3 bg-slate-950 p-4 text-white">
                <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-lg bg-white">{logo ? <img src={logo} alt="" className="h-full w-full object-contain p-1"/> : <img src="/falcon-emblem.webp" alt="" className="h-full w-full object-contain p-1"/>}</div>
                <div><p className="font-black">{organization?.name || 'اسم المنشأة'}</p><p className="text-xs text-slate-300">نظام إدارة المنشأة</p></div>
              </div>
              <div className="space-y-3 bg-background p-4">
                <div className="rounded-lg p-3 text-white" style={{ backgroundColor: primary }}><p className="font-bold">لوحة التحكم</p><p className="text-xs opacity-90">مبيعات اليوم • المخزون • الحسابات</p></div>
                <div className="grid grid-cols-2 gap-2"><div className="rounded-lg border border-line p-3"><p className="text-xs text-muted-foreground">صافي المبيعات</p><p className="text-xl font-black">12,450 ج.م</p></div><div className="rounded-lg border p-3" style={{ borderColor: accent }}><p className="text-xs text-muted-foreground">حالة المخزون</p><p className="text-xl font-black" style={{ color: primary }}>مستقر</p></div></div>
                <div className="h-2 rounded-full" style={{ backgroundColor: accent }}/>
              </div>
            </div>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100">
            <div className="flex items-center gap-2 font-bold"><ShieldCheck className="h-5 w-5"/> عزل الهوية بين المنشآت</div>
            <p className="mt-2 text-sm leading-6">كل منشأة تحفظ شعارها وألوانها داخل سجلها الخاص. لا يتم تغيير شعار Falcon الرسمي أو ألوان أي منشأة أخرى.</p>
          </div>
        </section>
      </div>}
    </AppShell>
  );
}
