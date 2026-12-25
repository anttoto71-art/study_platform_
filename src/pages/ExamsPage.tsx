import React, {useEffect, useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {ArrowLeft, ClipboardCheck, Clock, Lock, Search, SlidersHorizontal, Timer, X} from 'lucide-react';
import {collection, limit, onSnapshot, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  EXAM_TYPES,
  getExamTypeLabel,
  getGradeName,
  GRADES,
  isSupportedGrade,
  type Exam,
  type ExamType,
} from '../types';
import {normalizeArabicSearch} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {matchesSubjectName, SubjectBar} from '../components/SubjectBar';
import {canStudentViewItem, useStudentEnrollments} from '../hooks/useStudentEnrollments';

export const ExamsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    profile,
    user,
    authReady,
    isAdmin,
    isStaff,
    loginWithGoogle,
    activeSubjectNames,
    selectedSubject,
    setSelectedSubject,
    publicStaff,
  } = useApp();
  const {approvedTeacherUids} = useStudentEnrollments();
  const [exams, setExams] = useState<Exam[]>([]);
  const [enteredIds, setEnteredIds] = useState<Set<string>>(new Set());
  const [attemptByExam, setAttemptByExam] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [myTeachersOnly, setMyTeachersOnly] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const availableTeachers = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of publicStaff) {
      if (s.role === 'teacher' && s.isActive && s.displayName.trim()) {
        map.set(s.displayName.trim(), s.displayName.trim());
      }
    }
    for (const ex of exams) {
      const name = (ex.teacherName || '').trim();
      if (name && !map.has(name)) {
        map.set(name, name);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [publicStaff, exams]);

  const studentGradeId = !isStaff && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;
  const userUid = user?.uid ?? null;

  const typeParam = searchParams.get('type');
  const activeType: ExamType | 'all' = EXAM_TYPES.some((t) => t.id === typeParam)
    ? (typeParam as ExamType)
    : 'all';

  const subjectParam = searchParams.get('subject');
  const activeSubject = subjectParam || selectedSubject || 'all';

  useEffect(() => {
    if (subjectParam && subjectParam !== selectedSubject) {
      setSelectedSubject(subjectParam);
    }
  }, [subjectParam, selectedSubject, setSelectedSubject]);

  const handleSelectSubject = (sub: string) => {
    setSelectedSubject(sub);
    const next = new URLSearchParams(searchParams);
    if (sub === 'all') next.delete('subject');
    else next.set('subject', sub);
    setSearchParams(next, {replace: true});
  };

  useSEO({
    title: 'الامتحانات الإلكترونية',
    description: 'اختبارات على كل درس ووحدة واختبارات شاملة ونماذج امتحانات بمؤقت فعلي وتصحيح فوري وتصحيح ذكي للأسئلة المقالية.',
    path: '/exams',
  });

  useEffect(() => {
    if (studentGradeId !== null) setGradeFilter(studentGradeId);
  }, [studentGradeId]);

  useEffect(() => {
    if (!authReady) return;
    setLoading(true);
    const unsub = onSnapshot(
      query(collection(db, 'exams'), where('isPublished', '==', true), limit(150)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)}))
          .filter((ex) => studentGradeId === null || Number(ex.gradeId) === studentGradeId);
        setExams(list);
        setLoading(false);
      },
      (err) => {
        console.error('ExamsPage live listener error:', err);
        setExams([]);
        setLoading(false);
      },
    );
    return unsub;
  }, [authReady, studentGradeId]);

  useEffect(() => {
    if (!authReady || !userUid || isStaff) {
      setEnteredIds(new Set());
      return;
    }
    let openIds = new Set<string>();
    let attemptIds = new Set<string>();
    const sync = () => {
      const next = new Set<string>();
      openIds.forEach((id) => next.add(id));
      attemptIds.forEach((id) => next.add(id));
      setEnteredIds(next);
    };
    const unsubOpens = onSnapshot(
      query(collection(db, 'examOpens'), where('uid', '==', userUid), limit(100)),
      (snap) => {
        openIds = new Set(snap.docs.map((d) => String(d.data().examId || '')));
        sync();
      },
      () => {},
    );
    const unsubAttempts = onSnapshot(
      query(collection(db, 'attempts'), where('uid', '==', userUid), limit(100)),
      (snap) => {
        const map = new Map<string, string>();
        attemptIds = new Set(
          snap.docs.map((d) => {
            const eid = String(d.data().examId || '');
            if (eid && !map.has(eid)) map.set(eid, d.id);
            return eid;
          }),
        );
        setAttemptByExam(map);
        sync();
      },
      () => {},
    );
    return () => {
      unsubOpens();
      unsubAttempts();
    };
  }, [authReady, userUid, isStaff]);

  const hasTimedExams = useMemo(() => exams.some((ex) => ex.examType === 'timed'), [exams]);
  useEffect(() => {
    if (!hasTimedExams) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasTimedExams]);

  const filtered = useMemo(() => {
    const q = normalizeArabicSearch(searchText);
    return exams.filter((ex) => {
      if (!canStudentViewItem(ex, approvedTeacherUids, isStaff)) return false;
      if (myTeachersOnly) {
        const matchesTeacher =
          (ex.teacherUid && approvedTeacherUids.has(ex.teacherUid)) ||
          (ex.createdBy && approvedTeacherUids.has(ex.createdBy));
        if (!matchesTeacher) return false;
      }
      if (activeType !== 'all' && ex.examType !== activeType) return false;
      if (activeSubject !== 'all' && !matchesSubjectName(ex.subject, activeSubject)) return false;
      if (studentGradeId !== null && ex.gradeId !== studentGradeId) return false;
      if (studentGradeId === null && gradeFilter !== 'all' && ex.gradeId !== gradeFilter) return false;
      if (!isStaff && typeof ex.publishAtMs === 'number' && ex.publishAtMs > nowMs) return false;
      if (teacherFilter !== 'all' && (ex.teacherName || '').trim() !== teacherFilter) return false;
      if (q) {
        const hay = normalizeArabicSearch(`${ex.title} ${ex.subject} ${ex.teacherName || ''} ${getGradeName(ex.gradeId)}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [exams, activeType, activeSubject, studentGradeId, gradeFilter, teacherFilter, myTeachersOnly, approvedTeacherUids, isStaff, nowMs, searchText]);

  const setType = (t: ExamType | 'all') => {
    const next = new URLSearchParams(searchParams);
    if (t === 'all') next.delete('type');
    else next.set('type', t);
    setSearchParams(next);
  };

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">
          الامتحانات الإلكترونية{activeSubject !== 'all' ? ` — ${activeSubject}` : ''}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          الأسئلة الموضوعية تُصحَّح فورًا، والأسئلة المقالية تُقيَّم بالذكاء الاصطناعي في الخلفية أو يدويًا بواسطة الإدارة.
        </p>
      </div>

      {/* Subject Separation Bar */}
      <SubjectBar
        subjects={activeSubjectNames}
        selectedSubject={activeSubject}
        onSelect={handleSelectSubject}
        label="اختر المادة الدراسية:"
      />

      {/* Search + Mobile Filter Trigger */}
      <div className="flex items-center gap-2 max-w-2xl">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="ابحث باسم الامتحان أو المادة..."
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-10 pl-4 py-2.5 min-h-[44px] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
          />
        </div>
        {(() => {
          const activeCount =
            (activeType !== 'all' ? 1 : 0) +
            (studentGradeId === null && gradeFilter !== 'all' ? 1 : 0) +
            (teacherFilter !== 'all' ? 1 : 0) +
            (myTeachersOnly ? 1 : 0);
          return (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              className={`lg:hidden inline-flex items-center gap-1.5 rounded-xl border px-3.5 min-h-[44px] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                activeCount > 0 || mobileFiltersOpen
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-700'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>تصفية</span>
              {activeCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B57D0] px-1 text-[10px] font-bold font-mono tabular-nums text-white">
                  {activeCount}
                </span>
              )}
            </button>
          );
        })()}
      </div>

      {/* Filters (always visible on desktop, expandable panel on mobile) */}
      <div
        className={`${
          mobileFiltersOpen ? 'flex' : 'hidden lg:flex'
        } flex-col lg:flex-row lg:flex-wrap lg:items-center lg:justify-between gap-3.5 rounded-xl lg:rounded-none border border-slate-200 dark:border-slate-800 lg:border-0 lg:border-b bg-white dark:bg-slate-900 lg:bg-transparent p-4 lg:p-0 lg:pb-4`}
      >
        <div className="flex items-center justify-between lg:hidden pb-2 border-b border-slate-100 dark:border-slate-800">
          <span className="text-sm font-bold text-slate-900 dark:text-white">خيارات التصفية</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setType('all');
                if (studentGradeId === null) setGradeFilter('all');
                setTeacherFilter('all');
                setMyTeachersOnly(false);
              }}
              className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 cursor-pointer"
            >
              مسح الكل
            </button>
            <button
              type="button"
              onClick={() => setMobileFiltersOpen(false)}
              aria-label="إغلاق التصفية"
              className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
          <button
            onClick={() => setType('all')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
              activeType === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            الكل
          </button>
          {EXAM_TYPES.map((t) => (
            <button
              key={t.id}
              onClick={() => setType(t.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                activeType === t.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {studentGradeId !== null ? (
            <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
              امتحانات {getGradeName(studentGradeId)}
            </span>
          ) : (
            <select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
            >
              <option value="all">كل الصفوف</option>
              {GRADES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
          {!isStaff && approvedTeacherUids.size > 0 && (
            <button
              type="button"
              onClick={() => setMyTeachersOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                myTeachersOnly
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-700'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
              }`}
            >
              من معلميني فقط ({approvedTeacherUids.size})
            </button>
          )}
          {availableTeachers.length > 0 && (
            <select
              value={teacherFilter}
              onChange={(e) => setTeacherFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
              aria-label="تصفية حسب المعلم"
            >
              <option value="all">كل المعلمين</option>
              {availableTeachers.map((name) => (
                <option key={name} value={name}>
                  أ/ {name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {!user && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-slate-800 dark:text-slate-200">
            سجّل الدخول بحساب Google قبل بدء الامتحان لحفظ إجاباتك تلقائيًا ورصد نتيجتك في لوحة الشرف.
          </p>
          <button
            onClick={() => void loginWithGoogle()}
            className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer whitespace-nowrap shrink-0"
          >
            تسجيل الدخول الآن
          </button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {Array.from({length: 3}).map((_, i) => (
            <div key={i} className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <ClipboardCheck className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد امتحانات مطابقة</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {studentGradeId !== null
              ? `لا توجد امتحانات منشورة حاليًا لـ ${getGradeName(studentGradeId)} في هذا القسم أو البحث.`
              : 'جرّب اختيار «كل الصفوف» أو قسم آخر. يمكن للإدارة رفع ملفات امتحانات Word جديدة من لوحة الإدارة.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {activeSubject !== 'all' && (
              <button
                onClick={() => handleSelectSubject('all')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
              >
                عرض كل المواد
              </button>
            )}
            {studentGradeId === null && gradeFilter !== 'all' && (
              <button
                onClick={() => setGradeFilter('all')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
              >
                عرض كل الصفوف
              </button>
            )}
            {teacherFilter !== 'all' && (
              <button
                onClick={() => setTeacherFilter('all')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
              >
                عرض كل المعلمين
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filtered.map((ex) => {
            const isTimed = ex.examType === 'timed' && typeof ex.availableFromMs === 'number' && typeof ex.availableUntilMs === 'number';
            const isUpcoming = isTimed && nowMs < ex.availableFromMs!;
            const isExpired = isTimed && nowMs >= ex.availableUntilMs!;
            const alreadyEntered = isTimed && !isAdmin && enteredIds.has(ex.id);
            const formatWindow = (ms: number) =>
              new Date(ms).toLocaleString('ar-EG', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });
            const formatShortLeft = (ms: number) => {
              const s = Math.max(0, Math.ceil(ms / 1000));
              const d = Math.floor(s / 86400);
              const h = Math.floor((s % 86400) / 3600);
              const m = Math.floor((s % 3600) / 60);
              const sec = s % 60;
              const pad = (n: number) => String(n).padStart(2, '0');
              return d > 0 ? `${d}ي ${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(h)}:${pad(m)}:${pad(sec)}`;
            };

            return (
              <div
                key={ex.id}
                className={`rounded-xl border bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5 transition-colors ${
                  isTimed && !isExpired && !isUpcoming && !alreadyEntered
                    ? 'border-emerald-500 ring-1 ring-emerald-500/20'
                    : 'border-slate-200 dark:border-slate-800 hover:border-[#0B57D0]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {getExamTypeLabel(ex.examType)} · {ex.subject}
                    </span>
                    {isTimed && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold ${
                          alreadyEntered
                            ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            : isUpcoming
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                              : isExpired
                                ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                        }`}
                      >
                        <Timer className="w-3 h-3" />
                        {alreadyEntered ? 'تم الدخول' : isUpcoming ? 'قادم' : isExpired ? 'انتهى' : 'متاح الآن'}
                      </span>
                    )}
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white leading-snug">{ex.title}</h2>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-3 tabular-nums pt-1">
                    <span>{getGradeName(ex.gradeId)}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {ex.durationMinutes} دقيقة
                    </span>
                    <span>·</span>
                    <span>{ex.questionsCount} سؤال</span>
                    <span>·</span>
                    <span>{ex.totalMarks} درجة</span>
                  </div>
                  {ex.teacherName && (
                    <div className="inline-flex items-center gap-1 rounded bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 text-[11px] font-semibold text-[#0B57D0] dark:text-blue-300">
                      أ/ {ex.teacherName}
                    </div>
                  )}
                  {isTimed && (
                    <div className="mt-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                      <div>من: {formatWindow(ex.availableFromMs!)}</div>
                      <div>إلى: {formatWindow(ex.availableUntilMs!)}</div>
                      <div className="font-semibold text-amber-700 dark:text-amber-400">
                        محاولة واحدة فقط لكل طالب
                      </div>
                    </div>
                  )}
                </div>

                {alreadyEntered ? (
                  attemptByExam.get(ex.id) ? (
                    <Link
                      to={`/results/${attemptByExam.get(ex.id)}`}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#0B57D0] bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/40 px-4 py-2.5 text-sm font-semibold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                    >
                      مراجعة النتيجة والتفاصيل
                      <ArrowLeft className="w-4 h-4" />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-200 dark:bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      تم دخول الامتحان مسبقًا
                    </button>
                  )
                ) : isUpcoming && !isAdmin ? (
                  <Link
                    to={`/exams/${ex.id}`}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-4 py-2.5 text-sm font-semibold text-amber-900 dark:text-amber-200"
                  >
                    <Clock className="w-4 h-4" />
                    يبدأ خلال <span className="font-mono" dir="ltr">{formatShortLeft(ex.availableFromMs! - nowMs)}</span>
                  </Link>
                ) : isExpired && !isAdmin ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-200 dark:bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  >
                    انتهى موعد الامتحان
                  </button>
                ) : (
                  <Link
                    to={`/exams/${ex.id}`}
                    className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-colors ${
                      isTimed ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-[#0B57D0] hover:bg-[#0842A0]'
                    }`}
                  >
                    {isTimed ? 'بدء الامتحان المؤقت' : 'بدء الامتحان'}
                    <ArrowLeft className="w-4 h-4" />
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
};
