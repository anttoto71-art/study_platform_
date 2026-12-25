import React, {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {getGradeShort} from '../types';
import {UserAvatar} from './UserAvatar';
import {matchesSubjectName} from './SubjectBar';

interface Props {
  title?: string;
  subtitle?: string;
  filterSubject?: string;
  filterGradeId?: number | null;
  compact?: boolean;
}

function formatTeacherGrades(grades?: number[]): string {
  if (!grades || grades.length === 0) return 'جميع الصفوف الدراسية';
  if (grades.length >= 6) return 'كل الصفوف (4 ابتدائي – 3 إعدادي)';
  return [...grades]
    .sort((a, b) => a - b)
    .map((g) => getGradeShort(g))
    .join(' · ');
}

function formatTeacherCount(count: number): string {
  if (count === 1) return 'معلم واحد';
  if (count === 2) return 'معلمان';
  if (count >= 3 && count <= 10) return `${count} معلمين`;
  return `${count} معلمًا`;
}

export const TeachersStrip: React.FC<Props> = ({
  title = 'المعلمون والتخصصات',
  subtitle = 'اختر تخصصًا للتعرّف على المعلمين والوصول مباشرة لملازمهم وامتحاناتهم وحصصهم.',
  filterSubject = 'all',
  filterGradeId = null,
  compact = false,
}) => {
  const {publicStaff, setSelectedSubject} = useApp();
  const [selectedTab, setSelectedTab] = useState<string>('all');

  const baseTeachers = useMemo(() => {
    return publicStaff.filter((s) => {
      if (s.role !== 'teacher' || !s.isActive) return false;
      if (filterSubject && filterSubject !== 'all') {
        const subs = s.allowedSubjects || [];
        const matchSub =
          subs.some((sub) => matchesSubjectName(sub, filterSubject)) ||
          matchesSubjectName(s.specialty || '', filterSubject);
        if (subs.length > 0 && !matchSub) return false;
      }
      if (filterGradeId && Array.isArray(s.allowedGrades) && s.allowedGrades.length > 0) {
        if (!s.allowedGrades.includes(filterGradeId)) return false;
      }
      return true;
    });
  }, [publicStaff, filterSubject, filterGradeId]);

  const availableSubjects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of baseTeachers) {
      for (const sub of t.allowedSubjects || []) {
        const clean = sub.trim();
        if (!clean) continue;
        const already = Array.from(seen.values()).some((v) => matchesSubjectName(v, clean));
        if (!already) seen.set(clean, clean);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [baseTeachers]);

  const activeFilter = !compact && selectedTab !== 'all' ? selectedTab : 'all';

  const visibleTeachers = useMemo(() => {
    if (activeFilter === 'all') return baseTeachers;
    return baseTeachers.filter((t) => {
      const subs = t.allowedSubjects || [];
      return (
        subs.some((sub) => matchesSubjectName(sub, activeFilter)) ||
        matchesSubjectName(t.specialty || '', activeFilter)
      );
    });
  }, [baseTeachers, activeFilter]);

  if (baseTeachers.length === 0) return null;

  // Compact horizontal directory for ExamsPage / LiveClassesPage
  if (compact) {
    return (
      <section className="space-y-3 border-y border-slate-200 dark:border-slate-800 py-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">{title}</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {formatTeacherCount(visibleTeachers.length)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {visibleTeachers.map((t) => {
            const primarySub = t.allowedSubjects?.[0];
            return (
              <Link
                key={t.uid}
                to={`/teachers/${encodeURIComponent(t.uid)}`}
                className="flex items-center gap-2.5 min-w-0 hover:opacity-85 transition-opacity"
              >
                <UserAvatar name={t.displayName} photoURL={t.photoURL} size="sm" />
                <div className="min-w-0 leading-tight">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate hover:text-[#0B57D0] dark:hover:text-blue-400">
                    {t.displayName}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {t.specialty || primarySub || 'معلم بالمنصة'}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
    );
  }

  // Full structured directory for HomePage
  return (
    <section aria-label={title} className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              {title}
            </h2>
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
              {formatTeacherCount(visibleTeachers.length)}
            </span>
          </div>
          {subtitle && (
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">{subtitle}</p>
          )}
        </div>

        {availableSubjects.length >= 2 && (
          <div
            role="tablist"
            aria-label="تصفية المعلمين حسب المادة"
            className="flex flex-nowrap sm:flex-wrap items-center gap-1 p-1 rounded-xl sm:rounded-lg bg-slate-100 dark:bg-slate-900 w-full sm:w-fit max-w-full overflow-x-auto no-scrollbar"
          >
            <button
              type="button"
              role="tab"
              aria-selected={selectedTab === 'all'}
              onClick={() => setSelectedTab('all')}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg sm:rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedTab === 'all'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              الكل
            </button>
            {availableSubjects.map((sub) => {
              const active = selectedTab !== 'all' && matchesSubjectName(sub, selectedTab);
              return (
                <button
                  key={sub}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedTab(sub)}
                  className={`min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg sm:rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {sub}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {visibleTeachers.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-2">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            لا يوجد معلمون مسجّلون في مادة «{activeFilter}» حاليًا.
          </p>
          <button
            type="button"
            onClick={() => setSelectedTab('all')}
            className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
          >
            عرض جميع المعلمين
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {visibleTeachers.map((t) => {
            const subjectsText =
              t.allowedSubjects && t.allowedSubjects.length > 0
                ? t.allowedSubjects.join('، ')
                : '';
            const gradesText = formatTeacherGrades(t.allowedGrades);
            const primarySubject = t.allowedSubjects?.[0];
            const subjectQuery = primarySubject ? `?subject=${encodeURIComponent(primarySubject)}` : '';

            return (
              <article
                key={t.uid}
                className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0 hover:border-[#0B57D0]/60 transition-colors"
              >
                <div className="space-y-3 min-w-0">
                  <Link
                    to={`/teachers/${encodeURIComponent(t.uid)}`}
                    className="flex items-start gap-3 sm:gap-3.5 min-w-0 group/head"
                  >
                    <UserAvatar name={t.displayName} photoURL={t.photoURL} size="lg" />
                    <div className="min-w-0 flex-1 space-y-0.5 pt-0.5">
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white group-hover/head:text-[#0B57D0] dark:group-hover/head:text-blue-400 transition-colors truncate">
                        {t.displayName}
                      </h3>
                      <p className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 leading-snug break-words">
                        {t.specialty || 'معلم بالمنصة'}
                      </p>
                    </div>
                  </Link>

                  <dl className="space-y-1.5 text-xs border-t border-slate-100 dark:border-slate-800 pt-3">
                    {subjectsText && (
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-slate-500 dark:text-slate-400 shrink-0">المواد</dt>
                        <dd className="min-w-0 font-semibold text-slate-800 dark:text-slate-200 text-left break-words">
                          {subjectsText}
                        </dd>
                      </div>
                    )}
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 dark:text-slate-400 shrink-0">الصفوف</dt>
                      <dd className="min-w-0 font-medium text-slate-700 dark:text-slate-300 text-left break-words">
                        {gradesText}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-100 dark:border-slate-800 pt-3 text-xs font-semibold">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <Link
                      to={`/library${subjectQuery}`}
                      onClick={() => {
                        if (primarySubject) setSelectedSubject(primarySubject);
                      }}
                      className="inline-flex min-h-[32px] items-center text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      الملازم
                    </Link>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                    <Link
                      to={`/exams${subjectQuery}`}
                      onClick={() => {
                        if (primarySubject) setSelectedSubject(primarySubject);
                      }}
                      className="inline-flex min-h-[32px] items-center text-slate-700 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      الامتحانات
                    </Link>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                    <Link
                      to="/live"
                      className="inline-flex min-h-[32px] items-center text-slate-700 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      الحصص
                    </Link>
                  </div>
                  <Link
                    to={`/teachers/${encodeURIComponent(t.uid)}`}
                    aria-label={`عرض ملف ${t.displayName}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
