import React, {useMemo, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Flag,
  HelpCircle,
  Radio,
  UserPlus,
  FileText,
} from 'lucide-react';
import type {
  Exam,
  ExamAttempt,
  LiveSession,
  QuestionReport,
  StaffRequest,
  SupportRequest,
  SystemAlert,
} from '../../types';

interface ActionItem {
  id: string;
  label: string;
  count: number;
  detail: string;
  tone: 'amber' | 'red' | 'blue';
  targetTab: string;
  icon: React.FC<{className?: string}>;
}

interface Props {
  staffRequests: StaffRequest[];
  exams: Exam[];
  attempts: ExamAttempt[];
  questionReports: QuestionReport[];
  alerts: SystemAlert[];
  supportRequests: SupportRequest[];
  liveSessions?: LiveSession[];
  onNavigateTab: (tab: string) => void;
}

export const AdminActionCenter: React.FC<Props> = ({
  staffRequests,
  exams,
  attempts,
  questionReports,
  alerts,
  supportRequests,
  liveSessions = [],
  onNavigateTab,
}) => {
  const [toneFilter, setToneFilter] = useState<'all' | 'red' | 'amber'>('all');
  const items = useMemo<ActionItem[]>(() => {
    const pendingStaff = staffRequests.filter((r) => r.status === 'pending').length;
    const pendingEssays = attempts.filter((a) => a.hasPendingEssay || a.gradingStatus === 'pending').length;
    const openReports = questionReports.filter((r) => r.status === 'open').length;
    const pendingLive = liveSessions.filter((s) => s.approvalStatus === 'pending').length;
    const draftExams = exams.filter((e) => !e.isPublished).length;
    const openAlerts = alerts.filter((a) => a.status === 'open').length;
    const pendingSupport = supportRequests.filter((r) => r.status === 'pending').length;

    const list: ActionItem[] = [
      {
        id: 'staff',
        label: 'طلبات انضمام معلمين ومكتبات',
        count: pendingStaff,
        detail: 'مراجعة الطلبات والموافقة أو الرفض',
        tone: 'blue',
        targetTab: 'teachers_libraries',
        icon: UserPlus,
      },
      {
        id: 'live',
        label: 'حصص بث مباشر بانتظار الاعتماد',
        count: pendingLive,
        detail: 'اعتماد جدول الحصص المرسلة من المعلمين',
        tone: 'amber',
        targetTab: 'live',
        icon: Radio,
      },
      {
        id: 'exams',
        label: 'مسودات امتحانات غير منشورة',
        count: draftExams,
        detail: 'امتحانات بانتظار المراجعة أو النشر',
        tone: 'blue',
        targetTab: 'exams',
        icon: FileText,
      },
      {
        id: 'essays',
        label: 'محاولات بها مقالي معلّق',
        count: pendingEssays,
        detail: 'تحتاج تصحيحًا سريعًا أو إعادة تقييم',
        tone: 'amber',
        targetTab: 'results',
        icon: ClipboardCheck,
      },
      {
        id: 'reports',
        label: 'بلاغات أسئلة مفتوحة',
        count: openReports,
        detail: 'تصحيح أخطاء إملائية أو إجابات نموذجية',
        tone: 'red',
        targetTab: 'exams',
        icon: Flag,
      },
      {
        id: 'support',
        label: 'طلبات مساعدة الحسابات',
        count: pendingSupport,
        detail: 'استعادة حساب أو تعديل بيانات طالب',
        tone: 'blue',
        targetTab: 'support',
        icon: HelpCircle,
      },
      {
        id: 'alerts',
        label: 'تنبيهات نظام مفتوحة',
        count: openAlerts,
        detail: 'تنبيهات مراقبة الأداء والتشغيل',
        tone: 'red',
        targetTab: 'alerts',
        icon: AlertTriangle,
      },
    ];
    return list.filter((it) => it.count > 0);
  }, [staffRequests, exams, attempts, questionReports, alerts, supportRequests, liveSessions]);

  const visibleItems = useMemo(
    () => (toneFilter === 'all' ? items : items.filter((it) => it.tone === toneFilter)),
    [items, toneFilter],
  );
  const totalPending = items.reduce((sum, it) => sum + it.count, 0);

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">مركز الإجراءات الموحد</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            كل ما يحتاج إلى مراجعة أو اعتماد الآن في مكان واحد.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {items.length > 0 && (
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px] font-semibold">
              {(
                [
                  {id: 'all', label: 'الكل'},
                  {id: 'red', label: 'عاجل'},
                  {id: 'amber', label: 'متابعة'},
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setToneFilter(f.id)}
                  className={`rounded-md px-2 py-1 cursor-pointer ${
                    toneFilter === f.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold tabular-nums ${
              totalPending > 0
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
            }`}
          >
            {totalPending > 0 ? `${totalPending} إجراء منتظر` : 'لا توجد مهام معلّقة'}
          </span>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex items-center gap-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-4 text-sm text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span>كل الطلبات والبلاغات والمحاولات تمت مراجعتها بالكامل. عمل ممتاز!</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <p className="text-xs text-slate-500 py-4 text-center">لا توجد إجراءات مطابقة لهذه الأولوية حاليًا.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const toneClass =
              item.tone === 'red'
                ? 'border-red-200 dark:border-red-900/60 bg-red-50/50 dark:bg-red-950/20 text-red-700 dark:text-red-300'
                : item.tone === 'amber'
                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300'
                  : 'border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 text-[#0B57D0] dark:text-blue-300';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigateTab(item.targetTab)}
                className={`text-right rounded-xl border p-4 flex flex-col justify-between gap-3 hover:opacity-90 transition-opacity cursor-pointer ${toneClass}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="inline-flex items-center gap-2 font-bold text-sm">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </div>
                  <span className="font-mono text-lg font-extrabold tabular-nums shrink-0">{item.count}</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs opacity-90">
                  <span>{item.detail}</span>
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
