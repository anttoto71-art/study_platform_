import React, {useEffect, useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {ArrowLeft, ClipboardCheck, Clock, Eye, Lock, QrCode, Search, SlidersHorizontal, Timer, Trash2, X} from 'lucide-react';
import {deleteDoc, doc} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {useSectionUpdates} from '../contexts/SectionUpdatesContext';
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
import {useVisibleInterval} from '../hooks/useVisibleInterval';
import {QrShareModal} from '../components/QrShareModal';
import {deleteDriveContentFileViaServer, extractGoogleDriveFileId} from '../utils/googleDrive';

export const ExamsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    profile,
    user,
    authReady,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isStaff,
    isViewAsSandbox,
    loginWithGoogle,
    activeSubjectNames,
    selectedSubject,
    setSelectedSubject,
    publicStaff,
    showToast,
  } = useApp();
  const {approvedTeacherUids} = useStudentEnrollments();
  const {sharedExams, sharedExamsLoaded, sharedExamOpenIds, sharedAttemptByExam} = useSectionUpdates();
  const [searchText, setSearchText] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [myTeachersOnly, setMyTeachersOnly] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [qrExam, setQrExam] = useState<{id: string; title: string; subtitle: string} | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const isTeacherOrAdmin = isTeacher || isAdmin;
  const studentGradeId = !isStaff && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;
  const userUid = user?.uid ?? null;

  const canDeleteExam = (ex: Exam): boolean => {
    if (isFullAdmin) return true;
    if (!isTeacher || !userUid) return false;
    return ex.createdBy === userUid || (Boolean(ex.teacherUid) && ex.teacherUid === userUid);
  };

  // Derived from shared SectionUpdatesContext — zero duplicate Firestore listeners
  const exams = useMemo(
    () => sharedExams.filter((ex) => studentGradeId === null || Number(ex.gradeId) === studentGradeId),
    [sharedExams, studentGradeId],
  );
  const loading = !authReady || !sharedExamsLoaded;

  const enteredIds = useMemo(() => {
    if (!authReady || !userUid || isStaff) return new Set<string>();
    const next = new Set<string>(sharedExamOpenIds);
    sharedAttemptByExam.forEach((_attemptId, examId) => {
      if (examId) next.add(examId);
    });
    return next;
  }, [authReady, userUid, isStaff, sharedExamOpenIds, sharedAttemptByExam]);

  const attemptByExam = useMemo(
    () => (!authReady || !userUid || isStaff ? new Map<string, string>() : sharedAttemptByExam),
    [authReady, userUid, isStaff, sharedAttemptByExam],
  );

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

  const hasTimedExams = useMemo(() => exams.some((ex) => ex.examType === 'timed'), [exams]);
  useVisibleInterval(() => setNowMs(Date.now()), hasTimedExams ? 1000 : null);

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

  const handleDeleteExam = async (ex: Exam) => {
    if (!canDeleteExam(ex)) return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): الحذف معطّل لحماية البيانات.', 'info');
      return;
    }
    const safeDocId = makeSafeId(ex.id);
    const driveId = ex.sourceFileUrl ? extractGoogleDriveFileId(ex.sourceFileUrl) : null;
    const sharedByOther = Boolean(
      driveId &&
        exams.some((other) => other.id !== ex.id && other.sourceFileUrl && extractGoogleDriveFileId(other.sourceFileUrl) === driveId),
    );
    setDeletingId(ex.id);
    let driveDeleted = false;
    try {
      if (driveId && !sharedByOther && user) {
        try {
          const idToken = await user.getIdToken();
          const driveRes = await deleteDriveContentFileViaServer({
            idToken,
            fileId: driveId,
            docCollection: 'exams',
            docId: safeDocId,
          });
          driveDeleted = Boolean(driveRes.deleted);
        } catch {
          // Best-effort Drive cleanup: still allow removing the Firestore exam
        }
      }
      await deleteDoc(doc(db, 'exams', safeDocId));
      setConfirmDeleteId(null);
      showToast(driveDeleted ? 'تم حذف الامتحان وملفه من Google Drive' : 'تم حذف الامتحان', 'info');
    } catch {
      showToast('تعذر حذف الامتحان.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-8">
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

        <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 rounded-xl overflow-x-auto no-scrollbar max-w-full">
          <button
            onClick={() => setType('all')}
            className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap shrink-0 ${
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
              className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap shrink-0 ${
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
            <span className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 min-h-[40px] inline-flex items-center text-xs font-semibold text-slate-700 dark:text-slate-200">
              امتحانات {getGradeName(studentGradeId)}
            </span>
          ) : (
            <select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="w-full sm:w-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100"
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
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 min-h-[40px] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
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
              className="w-full sm:w-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100"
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
            يمكنك تجربة 5 أسئلة من أي امتحان عادي بدون تسجيل، أو سجّل الدخول بحساب Google لحفظ إجاباتك ونتائجك في لوحة الشرف.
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
            const alreadyEntered = isTimed && !isTeacherOrAdmin && enteredIds.has(ex.id);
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
                className={`rounded-2xl sm:rounded-xl border bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col justify-between gap-4 sm:gap-5 min-w-0 transition-colors ${
                  isTimed && !isExpired && !isUpcoming && !alreadyEntered
                    ? 'border-emerald-500 ring-1 ring-emerald-500/20'
                    : 'border-slate-200 dark:border-slate-800 hover:border-[#0B57D0]'
                }`}
              >
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="min-w-0 break-words">
                      {getExamTypeLabel(ex.examType)} · {ex.subject}
                    </span>
                    {isTimed && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold shrink-0 ${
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
                  <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-snug break-words">{ex.title}</h2>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums pt-0.5">
                    <span>{getGradeName(ex.gradeId)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {ex.durationMinutes} دقيقة
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{ex.questionsCount} سؤال</span>
                    <span aria-hidden="true">·</span>
                    <span>{ex.totalMarks} درجة</span>
                  </div>
                  {ex.teacherName && (
                    <div className="inline-flex items-center gap-1 rounded bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 text-[11px] font-semibold text-[#0B57D0] dark:text-blue-300 max-w-full truncate">
                      أ/ {ex.teacherName}
                    </div>
                  )}
                  {isTimed && (
                    <div className="mt-2 rounded-xl sm:rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5 tabular-nums">
                      <div>من: {formatWindow(ex.availableFromMs!)}</div>
                      <div>إلى: {formatWindow(ex.availableUntilMs!)}</div>
                      <div className="font-semibold text-amber-700 dark:text-amber-400">
                        محاولة واحدة فقط لكل طالب
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                {isTeacherOrAdmin ? (
                  <Link
                    to={`/exams/${ex.id}`}
                    className="w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-4 py-2.5 text-sm font-semibold text-white transition-colors"
                  >
                    <Eye className="w-4 h-4 shrink-0" />
                    عرض الامتحان
                  </Link>
                ) : alreadyEntered ? (
                  attemptByExam.get(ex.id) ? (
                    <Link
                      to={`/results/${attemptByExam.get(ex.id)}`}
                      className="w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-[#0B57D0] bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/40 px-4 py-2.5 text-sm font-semibold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                    >
                      مراجعة النتيجة والتفاصيل
                      <ArrowLeft className="w-4 h-4 shrink-0" />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-slate-200 dark:bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4 shrink-0" />
                      تم دخول الامتحان مسبقًا
                    </button>
                  )
                ) : isUpcoming ? (
                  <Link
                    to={`/exams/${ex.id}`}
                    className="w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-4 py-2.5 text-sm font-semibold text-amber-900 dark:text-amber-200"
                  >
                    <Clock className="w-4 h-4 shrink-0" />
                    يبدأ خلال <span className="font-mono tabular-nums" dir="ltr">{formatShortLeft(ex.availableFromMs! - nowMs)}</span>
                  </Link>
                ) : isExpired ? (
                  <button
                    type="button"
                    disabled
                    className="w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-slate-200 dark:bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  >
                    انتهى موعد الامتحان
                  </button>
                ) : (
                  <Link
                    to={`/exams/${ex.id}`}
                    className={`w-full inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-colors ${
                      isTimed ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-[#0B57D0] hover:bg-[#0842A0]'
                    }`}
                  >
                    {isTimed ? 'بدء الامتحان المؤقت' : !user ? 'جرّب 5 أسئلة' : 'بدء الامتحان'}
                    <ArrowLeft className="w-4 h-4 shrink-0" />
                  </Link>
                )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setQrExam({
                        id: ex.id,
                        title: ex.title,
                        subtitle: `${getExamTypeLabel(ex.examType)} · ${ex.subject} · ${getGradeName(ex.gradeId)}`,
                      })
                    }
                    title="مشاركة الامتحان بـ QR Code"
                    aria-label={`مشاركة ${ex.title} برمز QR`}
                    className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:border-[#0B57D0] transition-colors cursor-pointer"
                  >
                    <QrCode className="w-4 h-4" />
                  </button>
                  {canDeleteExam(ex) && (
                    confirmDeleteId === ex.id ? (
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={deletingId === ex.id}
                          onClick={() => void handleDeleteExam(ex)}
                          className="min-h-[44px] rounded-xl sm:rounded-lg bg-red-600 px-2.5 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer disabled:opacity-50"
                        >
                          {deletingId === ex.id ? '...' : 'تأكيد'}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === ex.id}
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[44px] rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer disabled:opacity-50"
                        >
                          إلغاء
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(ex.id)}
                        title="حذف الامتحان"
                        aria-label={`حذف ${ex.title}`}
                        className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl sm:rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {qrExam && (
        <QrShareModal
          title={qrExam.title}
          subtitle={qrExam.subtitle}
          url={`${window.location.origin}/exams/${qrExam.id}`}
          onClose={() => setQrExam(null)}
        />
      )}
    </main>
  );
};
