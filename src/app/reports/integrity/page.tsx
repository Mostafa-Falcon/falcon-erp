'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { useSessionStore } from '@/core/state/useSessionStore';
import { IntegrityAuditRepository, type IntegrityAuditResult, type IntegrityIssue } from '@/modules/accounting/integrity_audit';
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck, CircleAlert } from 'lucide-react';
import { toast } from 'sonner';

const severityStyle: Record<IntegrityIssue['severity'], string> = {
  critical: 'border-red-500/25 bg-red-500/5 text-red-700 dark:text-red-300',
  warning: 'border-amber-500/25 bg-amber-500/5 text-amber-800 dark:text-amber-200',
  info: 'border-emerald-500/25 bg-emerald-500/5 text-emerald-800 dark:text-emerald-200',
};

export default function IntegrityReportPage() {
  const { currentUser } = useSessionStore();
  const orgId = currentUser?.org_id || '';
  const [result, setResult] = useState<IntegrityAuditResult | null>(null);
  const [loading, setLoading] = useState(false);

  const runAudit = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    try {
      setResult(await IntegrityAuditRepository.run(orgId));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر فحص سلامة البيانات.');
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => { void runAudit(); }, [runAudit]);

  return (
    <AppShell title="مركز سلامة البيانات" subtitle="فحص محلي للقيود والأرصدة والمخزون ومسيرات الرواتب — دون تعديل أي بيانات.">
      <div className="space-y-5" dir="rtl">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4">
          <div className="flex items-center gap-3"><div className="rounded-xl bg-primary/10 p-3 text-primary"><ShieldCheck className="h-5 w-5"/></div><div><h2 className="font-black">فحص الاتساق المحاسبي والتشغيلي</h2><p className="text-xs text-muted-foreground">الفحص للقراءة فقط. لا توجد معالجة تلقائية أو تعديل للأرصدة.</p></div></div>
          <Button onClick={() => void runAudit()} disabled={loading} className="gap-2"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}/> إعادة الفحص</Button>
        </div>

        {result && <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-red-500/20 bg-red-500/5 p-4"><div className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300"><CircleAlert className="h-4 w-4"/> حالات حرجة</div><div className="mt-2 text-3xl font-black tabular-nums">{result.totals.critical}</div></div>
            <div className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-4"><div className="flex items-center gap-2 text-sm text-amber-800 dark:text-amber-200"><AlertTriangle className="h-4 w-4"/> تحذيرات</div><div className="mt-2 text-3xl font-black tabular-nums">{result.totals.warning}</div></div>
            <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4"><div className="flex items-center gap-2 text-sm text-emerald-800 dark:text-emerald-200"><CheckCircle2 className="h-4 w-4"/> فحوص معلوماتية</div><div className="mt-2 text-3xl font-black tabular-nums">{result.totals.info}</div></div>
          </div>
          <div className="space-y-3">
            {result.issues.map((issue) => <article key={issue.id} className={`rounded-2xl border p-4 ${severityStyle[issue.severity]}`}><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><h3 className="font-black">{issue.title}</h3><span className="rounded-full bg-black/5 px-2 py-0.5 text-[10px] font-bold dark:bg-white/10">{issue.area}</span></div><span className="text-sm font-black tabular-nums">{issue.affectedCount} حالة</span></div><p className="mt-2 text-sm leading-6">{issue.detail}</p></article>)}
          </div>
          <p className="text-xs text-muted-foreground">آخر فحص: {new Date(result.checkedAt).toLocaleString('ar-EG')}. هذه النتائج تخص قاعدة Dexie على هذا الجهاز فقط؛ يلزم فحص السحابة ومقارنة الأجهزة قبل اعتماد سلامة المنظومة بالكامل.</p>
        </>}
        {loading && !result && <div className="py-12 text-center text-muted-foreground">جارٍ فحص البيانات المحلية...</div>}
      </div>
    </AppShell>
  );
}
