import React, {useMemo} from 'react';
import {GraduationCap} from 'lucide-react';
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

export const TeachersStrip: React.FC<Props> = ({
  title = 'المعلمون والتخصصات',
  subtitle = 'تعرّف على معلمي المنصة وتخصص كل معلم.',
  filterSubject = 'all',
  filterGradeId = null,
  compact = false,
}) => {
  const {publicStaff} = useApp();

  const teachers = useMemo(() => {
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

  if (teachers.length === 0) return null;

  return (
    <section className={compact ? 'space-y-2.5' : 'space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GraduationCap className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
          <div>
            <h2 className={`${compact ? 'text-sm' : 'text-lg'} font-extrabold text-slate-900 dark:text-white`}>
              {title}
            </h2>
            {!compact && subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
        </div>
        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          {teachers.length} {teachers.length === 1 ? 'معلم' : 'معلمين'}
        </span>
      </div>

      <div
        className={`grid gap-3 ${
          compact
            ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
        }`}
      >
        {teachers.map((t) => (
          <div
            key={t.uid}
            className="flex items-start gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5"
          >
            <UserAvatar name={t.displayName} photoURL={t.photoURL} size="md" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-bold text-sm text-slate-900 dark:text-white truncate">{t.displayName}</div>
              <div className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 leading-snug">
                {t.specialty || 'معلم بالمنصة'}
              </div>
              {!compact &&
                ((t.allowedSubjects && t.allowedSubjects.length > 0) ||
                  (t.allowedGrades && t.allowedGrades.length > 0)) && (
                  <div className="flex flex-wrap gap-1 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {t.allowedSubjects?.slice(0, 3).map((sub) => (
                      <span
                        key={sub}
                        className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-medium text-slate-700 dark:text-slate-300"
                      >
                        {sub}
                      </span>
                    ))}
                    {t.allowedGrades && t.allowedGrades.length > 0 && t.allowedGrades.length < 6 && (
                      <span className="rounded bg-blue-50 dark:bg-blue-950/40 px-1.5 py-0.5 font-medium text-[#0B57D0] dark:text-blue-300">
                        {t.allowedGrades.map((g) => getGradeShort(g)).join(' · ')}
                      </span>
                    )}
                  </div>
                )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
