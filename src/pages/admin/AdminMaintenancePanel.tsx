import React, {useState} from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {Database, Loader2, ShieldAlert, Trash2} from 'lucide-react';
import {db} from '../../lib/firebase';

interface Props {
  retentionDays: number;
  isFullAdmin: boolean;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

type CleanupTarget = 'aiUsageLog' | 'adminAudit' | 'notifications' | 'printOrders';

const TARGET_LABELS: Record<CleanupTarget, {title: string; hint: string; dateField: string}> = {
  aiUsageLog: {
    title: 'سجلات استخدام الذكاء الاصطناعي (aiUsageLog)',
    hint: 'يحذف السجلات الأقدم من مدة الاحتفاظ لتخفيف حجم البيانات وتقليل التكلفة.',
    dateField: 'createdAt',
  },
  adminAudit: {
    title: 'سجل عمليات الإدارة (adminAudit)',
    hint: 'يحذف السجلات الإدارية الأقدم من المدة المحددة.',
    dateField: 'createdAt',
  },
  notifications: {
    title: 'الإشعارات القديمة (notifications)',
    hint: 'يحذف الإشعارات الأقدم من مدة الاحتفاظ (لن يحذف أحدث الإشعارات).',
    dateField: 'createdAt',
  },
  printOrders: {
    title: 'طلبات الطباعة المنتهية/الملغاة (printOrders)',
    hint: 'يحذف فقط الطلبات بحالة «تم التسليم» أو «ملغي» الأقدم من المدة المحددة.',
    dateField: 'updatedAt',
  },
};

export const AdminMaintenancePanel: React.FC<Props> = ({
  retentionDays,
  isFullAdmin,
  onAudit,
  showToast,
}) => {
  const [days, setDays] = useState(Math.max(7, retentionDays || 90));
  const [counts, setCounts] = useState<Partial<Record<CleanupTarget, number>>>({});
  const [loadingTarget, setLoadingTarget] = useState<CleanupTarget | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<CleanupTarget | null>(null);

  const getCutoff = () => Timestamp.fromMillis(Date.now() - Math.max(7, days) * 86_400_000);

  const scanTarget = async (target: CleanupTarget) => {
    setLoadingTarget(target);
    try {
      const cutoff = getCutoff();
      const meta = TARGET_LABELS[target];
      const snap = await getDocs(
        query(collection(db, target), where(meta.dateField, '<', cutoff), limit(250)),
      );
      const matched =
        target === 'printOrders'
          ? snap.docs.filter((d) => ['delivered', 'cancelled'].includes(String(d.data().status || ''))).length
          : snap.size;
      setCounts((prev) => ({...prev, [target]: matched}));
      showToast(`تم الفحص: ${matched} سجل قابل للتنظيف في ${target}`, 'info');
    } catch (err) {
      console.error('Maintenance scan error:', err);
      showToast('تعذر فحص السجلات القديمة. تأكد من صلاحياتك.', 'error');
    } finally {
      setLoadingTarget(null);
    }
  };

  const purgeTarget = async (target: CleanupTarget) => {
    if (!isFullAdmin) return;
    setLoadingTarget(target);
    try {
      const cutoff = getCutoff();
      const meta = TARGET_LABELS[target];
      const snap = await getDocs(
        query(collection(db, target), where(meta.dateField, '<', cutoff), limit(150)),
      );
      const toDelete =
        target === 'printOrders'
          ? snap.docs.filter((d) => ['delivered', 'cancelled'].includes(String(d.data().status || '')))
          : snap.docs;

      if (toDelete.length === 0) {
        setCounts((prev) => ({...prev, [target]: 0}));
        setConfirmTarget(null);
        showToast('لا توجد سجلات قديمة مطابقة للحذف.', 'info');
        return;
      }

      if (toDelete.length <= 25) {
        await Promise.all(toDelete.map((d) => deleteDoc(doc(db, target, d.id))));
      } else {
        const batch = writeBatch(db);
        toDelete.forEach((d) => batch.delete(doc(db, target, d.id)));
        await batch.commit();
      }

      await onAudit('maintenance_purge', target, `older_than_${days}d`, `حذف ${toDelete.length} سجل أقدم من ${days} يوم`);
      setCounts((prev) => ({...prev, [target]: 0}));
      setConfirmTarget(null);
      showToast(`تم تنظيف ${toDelete.length} سجل بنجاح`, 'success');
    } catch (err) {
      console.error('Maintenance purge error:', err);
      showToast('تعذر تنفيذ التنظيف. ربما يتطلب السجل فهرسًا أو صلاحية إضافية.', 'error');
    } finally {
      setLoadingTarget(null);
    }
  };

  if (!isFullAdmin) return null;

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
            <h3 className="text-base font-bold text-slate-900 dark:text-white">صيانة البيانات وسياسة الاحتفاظ</h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            تنظيف آمن على خطوتين (فحص أولًا ثم تأكيد الحذف) للحفاظ على سرعة المنصة وتقليل استهلاك قاعدة البيانات.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">حذف الأقدم من (يوم):</label>
          <input
            type="number"
            min={7}
            max={3650}
            value={days}
            onChange={(e) => setDays(Math.max(7, Math.min(3650, Number(e.target.value) || 90)))}
            className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
          />
        </div>
      </div>

      <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
        <span>الحذف دائم ولا يمكن التراجع عنه. يُنصح بتصدير نسخة احتياطية كاملة (JSON) قبل بدء أي تنظيف، وتُسجَّل كل عملية في سجل الإدارة.</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {(Object.keys(TARGET_LABELS) as CleanupTarget[]).map((target) => {
          const meta = TARGET_LABELS[target];
          const busy = loadingTarget === target;
          const count = counts[target];
          const confirming = confirmTarget === target;
          return (
            <div
              key={target}
              className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="text-sm font-bold text-slate-900 dark:text-white">{meta.title}</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{meta.hint}</p>
                {typeof count === 'number' && (
                  <div className="text-xs font-bold font-mono text-[#0B57D0] dark:text-blue-400 pt-1">
                    {count === 0 ? 'لا توجد سجلات أقدم من المدة المحددة' : `${count} سجل قابل للحذف (حتى 150 في الدفعة)`}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(loadingTarget)}
                  onClick={() => void scanTarget(target)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  فحص العدد
                </button>
                {confirming ? (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(loadingTarget)}
                      onClick={() => void purgeTarget(target)}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer disabled:opacity-60"
                    >
                      تأكيد الحذف النهائي
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmTarget(null)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs cursor-pointer"
                    >
                      إلغاء
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(loadingTarget) || count === 0}
                    onClick={() => setConfirmTarget(target)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-3 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    تنظيف
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
