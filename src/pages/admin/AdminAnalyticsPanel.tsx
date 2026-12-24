import React, {useEffect, useMemo, useState} from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {AlertTriangle, BarChart3, Download, TrendingDown, Users} from 'lucide-react';
import {authedFetch} from '../../lib/firebase';
import {downloadCsvFile} from '../../utils/exportCsv';
import {getGradeShort, type AdminMember, type Exam, type ExamAttempt, type LibraryItem} from '../../types';

interface ServerDiagnostics {
  ok: boolean;
  aiConfigured: boolean;
  aiKeysCount?: number;
  aiKeysAvailable?: number;
  aiKeysCoolingDown?: number;
  aiUsedToday: number;
  aiDailyLimit: number;
  aiUsagePct: number;
  aiNearLimit: boolean;
  pushConfigured: boolean;
  driveConfigured: boolean;
  liveKitConfigured: boolean;
  activeRateBuckets: number;
  memoryMb: number;
  uptimeSeconds: number;
}

interface Props {
  attempts: ExamAttempt[];
  exams: Exam[];
  libraryItems: LibraryItem[];
  adminMembers: AdminMember[];
}

export const AdminAnalyticsPanel: React.FC<Props> = ({
  attempts,
  exams,
  libraryItems,
  adminMembers,
}) => {
  const [diag, setDiag] = useState<ServerDiagnostics | null>(null);

  useEffect(() => {
    let active = true;
    void authedFetch('/api/admin/diagnostics')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ServerDiagnostics | null) => {
        if (active && data?.ok) setDiag(data);
      })
      .catch(() => {
        // non-blocking for viewers or offline
      });
    return () => {
      active = false;
    };
  }, []);

  const gradePassStats = useMemo(() => {
    const map = new Map<number, {count: number; passed: number; sumPct: number}>();
    for (const a of attempts) {
      const cur = map.get(a.gradeId) || {count: 0, passed: 0, sumPct: 0};
      cur.count += 1;
      cur.sumPct += Number(a.percentage) || 0;
      if ((Number(a.percentage) || 0) >= 50) cur.passed += 1;
      map.set(a.gradeId, cur);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([gradeId, st]) => ({
        grade: getGradeShort(gradeId),
        passRate: st.count > 0 ? Math.round((st.passed / st.count) * 100) : 0,
        avgScore: st.count > 0 ? Math.round(st.sumPct / st.count) : 0,
        count: st.count,
      }));
  }, [attempts]);

  const hardestSubjects = useMemo(() => {
    const map = new Map<string, {count: number; sumPct: number}>();
    for (const a of attempts) {
      const sub = (a.subject || 'عام').trim();
      const cur = map.get(sub) || {count: 0, sumPct: 0};
      cur.count += 1;
      cur.sumPct += Number(a.percentage) || 0;
      map.set(sub, cur);
    }
    return Array.from(map.entries())
      .map(([subject, st]) => ({
        subject,
        avg: st.count > 0 ? Math.round(st.sumPct / st.count) : 0,
        count: st.count,
      }))
      .sort((a, b) => a.avg - b.avg)
      .slice(0, 6);
  }, [attempts]);

  const teacherActivity = useMemo(() => {
    const teachers = adminMembers.filter((m) => m.role === 'teacher');
    const examByTeacher = new Map<string, number>();
    const fileByTeacher = new Map<string, number>();
    const attemptsByTeacher = new Map<string, number>();
    for (const e of exams) {
      if (e.createdBy) examByTeacher.set(e.createdBy, (examByTeacher.get(e.createdBy) || 0) + 1);
    }
    for (const f of libraryItems) {
      if (f.createdBy) fileByTeacher.set(f.createdBy, (fileByTeacher.get(f.createdBy) || 0) + 1);
    }
    for (const a of attempts) {
      if (a.examCreatedBy) attemptsByTeacher.set(a.examCreatedBy, (attemptsByTeacher.get(a.examCreatedBy) || 0) + 1);
    }
    return teachers
      .map((t) => ({
        uid: t.uid,
        name: t.displayName || t.email,
        specialty: t.specialty || '—',
        examsCount: examByTeacher.get(t.uid) || 0,
        filesCount: fileByTeacher.get(t.uid) || 0,
        attemptsCount: attemptsByTeacher.get(t.uid) || 0,
        isActive: t.isActive !== false,
      }))
      .sort((a, b) => b.examsCount + b.filesCount - (a.examsCount + a.filesCount));
  }, [adminMembers, exams, libraryItems, attempts]);

  if (attempts.length === 0 && teacherActivity.length === 0) return null;

  return (
    <section className="space-y-5">
      {diag && (
        <div
          className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 text-xs ${
            diag.aiNearLimit
              ? 'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 text-slate-700 dark:text-slate-300'
          }`}
        >
          <div className="inline-flex items-center gap-2 font-semibold">
            {diag.aiNearLimit && <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />}
            <span>
              حالة الخادم والخدمات:
              {' '}AI (
              {diag.aiConfigured
                ? `${diag.aiUsedToday}/${diag.aiDailyLimit || '∞'} (${diag.aiUsagePct}%)${
                    typeof diag.aiKeysCount === 'number' && diag.aiKeysCount > 0
                      ? ` · ${diag.aiKeysAvailable ?? diag.aiKeysCount}/${diag.aiKeysCount} مفاتيح`
                      : ''
                  }${
                    typeof diag.aiKeysCoolingDown === 'number' && diag.aiKeysCoolingDown > 0
                      ? ` · ${diag.aiKeysCoolingDown} مؤقتاً`
                      : ''
                  }`
                : 'غير مضبوط'}
              )
              {' · '}Push ({diag.pushConfigured ? 'مفعّل' : 'غير مضبوط'})
              {' · '}Drive ({diag.driveConfigured ? 'مفعّل' : 'غير مضبوط'})
              {' · '}LiveKit ({diag.liveKitConfigured ? 'مفعّل' : 'غير مضبوط'})
            </span>
          </div>
          <span className="font-mono tabular-nums text-[11px] opacity-80">
            RAM: {diag.memoryMb} MB · Buckets: {diag.activeRateBuckets}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">نسبة النجاح ومتوسط الدرجات لكل صف</h3>
          </div>
          {gradePassStats.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">لا توجد محاولات كافية لعرض الرسم البياني.</p>
          ) : (
            <div className="h-56 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={gradePassStats} margin={{top: 8, right: 8, left: -16, bottom: 0}}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                  <XAxis dataKey="grade" tick={{fontSize: 11}} />
                  <YAxis domain={[0, 100]} tick={{fontSize: 11}} />
                  <Tooltip />
                  <Bar dataKey="passRate" name="نسبة النجاح %" fill="#0B57D0" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="avgScore" name="متوسط الدرجة %" fill="#10B981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <TrendingDown className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">المواد الأقل متوسطًا (الأصعب على الطلاب)</h3>
          </div>
          {hardestSubjects.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">لا توجد بيانات مواد بعد.</p>
          ) : (
            <div className="space-y-3">
              {hardestSubjects.map((s) => (
                <div key={s.subject} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{s.subject}</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {s.avg}% ({s.count} محاولة)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        s.avg < 50 ? 'bg-red-500' : s.avg < 70 ? 'bg-amber-500' : 'bg-emerald-500'
                      }`}
                      style={{width: `${Math.max(4, Math.min(100, s.avg))}%`}}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {teacherActivity.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">نشاط المعلمين على المنصة</h3>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadCsvFile({
                  filename: 'teacher-activity.csv',
                  headers: ['المعلم', 'التخصص', 'الامتحانات', 'ملفات المكتبة', 'محاولات الطلاب', 'الحالة'],
                  rows: teacherActivity.map((t) => [
                    t.name,
                    t.specialty,
                    t.examsCount,
                    t.filesCount,
                    t.attemptsCount,
                    t.isActive ? 'نشط' : 'موقوف',
                  ]),
                })
              }
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              تصدير CSV
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 px-3">المعلم</th>
                  <th className="py-2 px-3">التخصص</th>
                  <th className="py-2 px-3">الامتحانات</th>
                  <th className="py-2 px-3">ملفات المكتبة</th>
                  <th className="py-2 px-3">محاولات الطلاب</th>
                  <th className="py-2 px-3">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {teacherActivity.map((t) => (
                  <tr key={t.uid}>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white">{t.name}</td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">{t.specialty}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">{t.examsCount}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">{t.filesCount}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">{t.attemptsCount}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`font-semibold ${
                          t.isActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {t.isActive ? 'نشط' : 'موقوف'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
