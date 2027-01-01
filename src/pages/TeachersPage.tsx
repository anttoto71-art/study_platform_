import React, {useEffect, useMemo, useState} from 'react';
import {Link, useParams} from 'react-router-dom';
import {scrollPageToTop} from '../utils/scroll';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  ChevronLeft,
  ClipboardCheck,
  Clock,
  FileText,
  FolderOpen,
  GraduationCap,
  MessageSquare,
  Phone,
  Search,
  UserCheck,
  UserMinus,
  UserPlus,
  Video,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {canStudentViewItem, useStudentEnrollments} from '../hooks/useStudentEnrollments';
import {
  getCategoryLabel,
  getGradeShort,
  type Exam,
  type LibraryItem,
  type LiveSession,
  type PublicStaffMember,
} from '../types';
import {formatArabicDate, getTimestampMs, normalizeArabicSearch} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {getBookmarks, setRecentFile, toggleBookmark, type SavedBookmark} from '../utils/storage';
import {UserAvatar} from '../components/UserAvatar';
import {matchesSubjectName} from '../components/SubjectBar';
import {ProtectedPdfModal} from '../components/ProtectedPdfModal';
import {useVoiceCall} from '../contexts/VoiceCallContext';
import {dispatchOpenTeacherStudentChat} from '../utils/teacherStudentChat';

type ContentTab = 'library' | 'exams' | 'live';

function formatTeacherGrades(grades?: number[]): string {
  if (!grades || grades.length === 0) return 'جميع الصفوف الدراسية';
  if (grades.length >= 6) return 'كل الصفوف (4 ابتدائي – 3 إعدادي)';
  return [...grades]
    .sort((a, b) => a - b)
    .map((g) => getGradeShort(g))
    .join(' · ');
}

function buildTeacherBio(t: PublicStaffMember): string {
  const specialty = (t.specialty || '').trim();
  const subjects = (t.allowedSubjects || []).map((s) => s.trim()).filter(Boolean);
  const gradesText = formatTeacherGrades(t.allowedGrades);

  if (specialty && subjects.length > 0) {
    return `${specialty} — يقدّم الملازم والملخصات والامتحانات الإلكترونية والحصص المباشرة في ${subjects.join('، ')} لـ ${gradesText}.`;
  }
  if (specialty) {
    return `${specialty} — يشارك المحتوى التعليمي والملازم والامتحانات الإلكترونية والحصص المباشرة لـ ${gradesText}.`;
  }
  if (subjects.length > 0) {
    return `معلم متخصص في ${subjects.join('، ')} — يقدّم الملازم والملخصات والامتحانات الإلكترونية والحصص المباشرة لـ ${gradesText}.`;
  }
  return `معلم معتمد على منصة المذاكرة يشارك الملازم والامتحانات الإلكترونية والحصص المباشرة لـ ${gradesText}.`;
}

function formatTeacherCount(count: number): string {
  if (count === 0) return 'لا يوجد معلمون';
  if (count === 1) return 'معلم واحد';
  if (count === 2) return 'معلمان';
  if (count >= 3 && count <= 10) return `${count} معلمين`;
  return `${count} معلمًا`;
}

function matchesTeacherLibrary(item: LibraryItem, teacher: PublicStaffMember): boolean {
  if (item.teacherUid && item.teacherUid === teacher.uid) return true;
  if (item.createdBy && item.createdBy === teacher.uid) return true;
  if (
    !item.teacherUid &&
    item.teacherName &&
    teacher.displayName &&
    item.teacherName.trim() === teacher.displayName.trim()
  ) {
    return true;
  }
  return false;
}

function matchesTeacherExam(exam: Exam, teacher: PublicStaffMember): boolean {
  if (exam.teacherUid && exam.teacherUid === teacher.uid) return true;
  if (exam.createdBy && exam.createdBy === teacher.uid) return true;
  if (
    !exam.teacherUid &&
    exam.teacherName &&
    teacher.displayName &&
    exam.teacherName.trim() === teacher.displayName.trim()
  ) {
    return true;
  }
  return false;
}

function matchesTeacherSession(session: LiveSession, teacher: PublicStaffMember): boolean {
  if (session.hostUid && session.hostUid === teacher.uid) return true;
  if (session.createdBy && session.createdBy === teacher.uid) return true;
  if (
    !session.hostUid &&
    session.teacherName &&
    teacher.displayName &&
    session.teacherName.trim() === teacher.displayName.trim()
  ) {
    return true;
  }
  return false;
}

function getLiveStatusLabel(status: LiveSession['status']): {label: string; className: string} {
  if (status === 'live') {
    return {
      label: 'مباشر الآن',
      className: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900',
    };
  }
  if (status === 'ended') {
    return {
      label: 'منتهية',
      className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    };
  }
  return {
    label: 'قادمة',
    className: 'bg-blue-50 text-[#0B57D0] border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-900',
  };
}

interface TeacherAggregate {
  teacher: PublicStaffMember;
  library: LibraryItem[];
  exams: Exam[];
  sessions: LiveSession[];
  lastActivityMs: number;
  lastActivityLabel: string;
}

export const TeachersPage: React.FC = () => {
  const {teacherUid: routeTeacherUid} = useParams<{teacherUid?: string}>();
  const {user, profile, isStaff, isAdmin, isTeacher, publicStaff, loginWithGoogle, showToast, isViewAsSandbox} = useApp();
  const {startCall} = useVoiceCall();
  const {approvedTeacherUids, enrollmentByTeacher} = useStudentEnrollments();

  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loadingContent, setLoadingContent] = useState(true);
  const [enrollmentBusyUid, setEnrollmentBusyUid] = useState<string | null>(null);
  const [confirmLeaveTeacher, setConfirmLeaveTeacher] = useState<PublicStaffMember | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('all');
  const [detailTab, setDetailTab] = useState<ContentTab>('library');
  const [activePdfItem, setActivePdfItem] = useState<LibraryItem | null>(null);
  const [bookmarks, setBookmarks] = useState<SavedBookmark[]>(() => getBookmarks());

  const bookmarkSet = useMemo(() => new Set(bookmarks.map((b) => b.id)), [bookmarks]);

  useEffect(() => {
    let active = true;
    setLoadingContent(true);
    void Promise.allSettled([
      getDocs(query(collection(db, 'libraryItems'), limit(300))),
      getDocs(query(collection(db, 'exams'), where('isPublished', '==', true), limit(200))),
    ]).then(([libRes, examRes]) => {
      if (!active) return;
      if (libRes.status === 'fulfilled') {
        setLibraryItems(libRes.value.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)})));
      }
      if (examRes.status === 'fulfilled') {
        setExams(examRes.value.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)})));
      }
      setLoadingContent(false);
    });
    return () => {
      active = false;
    };
  }, []);

  // liveSessions list rule requires signed-in user
  useEffect(() => {
    if (!user) {
      setSessions([]);
      return;
    }
    let active = true;
    void getDocs(query(collection(db, 'liveSessions'), where('approvalStatus', '==', 'approved'), limit(150)))
      .then((snap) => {
        if (!active) return;
        setSessions(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)})));
      })
      .catch(() => {
        if (!active) return;
        setSessions([]);
      });
    return () => {
      active = false;
    };
  }, [user]);

  const activeTeachers = useMemo(() => {
    return publicStaff
      .filter((s) => s.role === 'teacher' && s.isActive)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ar'));
  }, [publicStaff]);

  const teacherAggregates = useMemo<TeacherAggregate[]>(() => {
    return activeTeachers.map((teacher) => {
      const teacherLib = libraryItems
        .filter(
          (item) =>
            matchesTeacherLibrary(item, teacher) &&
            canStudentViewItem(item, approvedTeacherUids, isStaff),
        )
        .sort((a, b) => {
          const timeDiff = getTimestampMs(b.updatedAt || b.createdAt) - getTimestampMs(a.updatedAt || a.createdAt);
          if (timeDiff !== 0) return timeDiff;
          return (a.orderIndex ?? 0) - (b.orderIndex ?? 0);
        });

      const teacherExams = exams
        .filter(
          (exam) =>
            matchesTeacherExam(exam, teacher) &&
            canStudentViewItem(exam, approvedTeacherUids, isStaff),
        )
        .sort(
          (a, b) => getTimestampMs(b.updatedAt || b.createdAt) - getTimestampMs(a.updatedAt || a.createdAt),
        );

      const teacherSessions = sessions
        .filter(
          (s) =>
            matchesTeacherSession(s, teacher) &&
            canStudentViewItem(
              {visibility: s.visibility, teacherUid: s.hostUid, createdBy: s.createdBy},
              approvedTeacherUids,
              isStaff,
            ),
        )
        .sort(
          (a, b) => getTimestampMs(b.scheduledAt || b.updatedAt || b.createdAt) - getTimestampMs(a.scheduledAt || a.updatedAt || a.createdAt),
        );

      let lastMs = 0;
      let lastTs: {toMillis?: () => number; seconds?: number} | null | undefined = null;
      const consider = (ts?: {toMillis?: () => number; seconds?: number} | null) => {
        const ms = getTimestampMs(ts);
        if (ms > lastMs) {
          lastMs = ms;
          lastTs = ts;
        }
      };
      for (const item of teacherLib) consider(item.updatedAt || item.createdAt);
      for (const exam of teacherExams) consider(exam.updatedAt || exam.createdAt);
      for (const s of teacherSessions) consider(s.scheduledAt || s.updatedAt || s.createdAt);
      if (lastMs === 0 && teacher.updatedAt) consider(teacher.updatedAt);

      return {
        teacher,
        library: teacherLib,
        exams: teacherExams,
        sessions: teacherSessions,
        lastActivityMs: lastMs,
        lastActivityLabel: lastTs ? formatArabicDate(lastTs) : '',
      };
    });
  }, [activeTeachers, libraryItems, exams, sessions, approvedTeacherUids, isStaff]);

  const selectedAggregate = useMemo<TeacherAggregate | null>(() => {
    if (!routeTeacherUid) return null;
    return teacherAggregates.find((agg) => agg.teacher.uid === routeTeacherUid) || null;
  }, [teacherAggregates, routeTeacherUid]);

  useEffect(() => {
    setDetailTab('library');
  }, [routeTeacherUid]);

  useSEO({
    title: selectedAggregate ? `${selectedAggregate.teacher.displayName} — المعلمون` : 'المعلمون',
    description: selectedAggregate
      ? `تعرّف على ${selectedAggregate.teacher.displayName} وتابع ملازمه وكتبه وامتحاناته وحصصه المباشرة على منصة المذاكرة.`
      : 'دليل معلمي منصة المذاكرة بنشاطهم ونبذة عن كل معلم وجميع الملازم والامتحانات والحصص التي يقدّمها.',
    path: selectedAggregate ? `/teachers/${encodeURIComponent(selectedAggregate.teacher.uid)}` : '/teachers',
  });

  const availableSubjects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of activeTeachers) {
      for (const sub of t.allowedSubjects || []) {
        const clean = sub.trim();
        if (!clean) continue;
        const already = Array.from(seen.values()).some((v) => matchesSubjectName(v, clean));
        if (!already) seen.set(clean, clean);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [activeTeachers]);

  const filteredAggregates = useMemo(() => {
    const qNorm = normalizeArabicSearch(searchQuery);
    return teacherAggregates.filter((agg) => {
      const t = agg.teacher;
      if (selectedSubject !== 'all') {
        const subs = t.allowedSubjects || [];
        const matchSub =
          subs.some((sub) => matchesSubjectName(sub, selectedSubject)) ||
          matchesSubjectName(t.specialty || '', selectedSubject);
        if (!matchSub) return false;
      }
      if (qNorm) {
        const haystack = normalizeArabicSearch(
          [t.displayName, t.specialty, ...(t.allowedSubjects || [])].filter(Boolean).join(' '),
        );
        if (!haystack.includes(qNorm)) return false;
      }
      return true;
    });
  }, [teacherAggregates, selectedSubject, searchQuery]);

  const handleOpenItem = (item: LibraryItem) => {
    setActivePdfItem(item);
    setRecentFile({
      id: item.id,
      title: item.title,
      category: item.category,
      gradeId: item.gradeId,
    });
  };

  const handleToggleBookmark = (item: LibraryItem) => {
    const next = toggleBookmark({
      id: item.id,
      title: item.title,
      category: item.category,
      gradeId: item.gradeId,
      subject: item.subject,
    });
    setBookmarks(next);
    const exists = next.some((b) => b.id === item.id);
    showToast(exists ? 'تم حفظ الملف في المفضلة.' : 'تمت إزالة الملف من المفضلة.', 'info');
  };

  const handleRequestJoin = async (teacher: PublicStaffMember) => {
    if (!user) {
      await loginWithGoogle();
      return;
    }
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم إرسال أو حفظ طلبات الانضمام عند الخروج.', 'info');
      return;
    }
    if (isStaff) {
      showToast('الانضمام للمعلمين متاح لحسابات الطلاب فقط.', 'info');
      return;
    }
    if (!profile) {
      showToast('يرجى استكمال بيانات حسابك الدراسي أولاً.', 'error');
      return;
    }
    const enrollmentId = `${teacher.uid}_${user.uid}`;
    setEnrollmentBusyUid(teacher.uid);
    try {
      const payload: Record<string, unknown> = {
        teacherUid: teacher.uid,
        teacherName: teacher.displayName.slice(0, 120),
        studentUid: user.uid,
        studentName: (profile.displayName || user.displayName || 'طالب').slice(0, 100),
        gradeId: profile.gradeId,
        status: 'pending',
        requestedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const photo = (profile.photoURL || user.photoURL || '').trim().slice(0, 500);
      if (photo) payload.studentPhotoURL = photo;
      await setDoc(doc(db, 'teacherEnrollments', enrollmentId), payload);
      showToast(`تم إرسال طلب الانضمام إلى ${teacher.displayName}. بانتظار موافقة المعلم.`, 'success');
    } catch (err) {
      console.error('[TeachersPage] join request failed:', err);
      showToast('تعذر إرسال طلب الانضمام حالياً. حاول مرة أخرى.', 'error');
    } finally {
      setEnrollmentBusyUid(null);
    }
  };

  const handleCancelOrLeave = async (teacher: PublicStaffMember, actionLabel: string) => {
    if (!user) return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم تعديل الانضمامات عند الخروج.', 'info');
      return;
    }
    const enrollmentId = `${teacher.uid}_${user.uid}`;
    setEnrollmentBusyUid(teacher.uid);
    try {
      await deleteDoc(doc(db, 'teacherEnrollments', enrollmentId));
      showToast(actionLabel, 'info');
    } catch (err) {
      console.error('[TeachersPage] leave/cancel failed:', err);
      showToast('تعذر تنفيذ العملية حالياً. حاول مرة أخرى.', 'error');
    } finally {
      setEnrollmentBusyUid(null);
    }
  };

  const renderFollowButton = (teacher: PublicStaffMember, compact = false) => {
    if (isStaff) return null;
    const enrollment = enrollmentByTeacher.get(teacher.uid);
    const busy = enrollmentBusyUid === teacher.uid;
    const padCls = compact ? 'px-3 py-1.5 text-xs' : 'px-4 py-2 text-xs sm:text-sm';

    if (!enrollment) {
      return (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRequestJoin(teacher)}
          className={`inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0]/30 bg-blue-50 dark:bg-blue-950/40 dark:border-blue-800 text-[#0B57D0] dark:text-blue-300 font-bold hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${padCls}`}
        >
          <UserPlus className="w-3.5 h-3.5 shrink-0" />
          <span>{busy ? 'جارٍ الإرسال...' : 'متابعة / انضمام'}</span>
        </button>
      );
    }

    if (enrollment.status === 'pending') {
      return (
        <div className="inline-flex items-center gap-1.5 shrink-0 flex-wrap">
          <span
            className={`inline-flex items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-bold ${padCls}`}
          >
            <Clock className="w-3.5 h-3.5 shrink-0" />
            بانتظار الموافقة
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCancelOrLeave(teacher, 'تم إلغاء طلب الانضمام.')}
            className="text-[11px] font-semibold text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 px-1.5 py-1 cursor-pointer disabled:opacity-50"
          >
            إلغاء الطلب
          </button>
        </div>
      );
    }

    if (enrollment.status === 'approved') {
      return (
        <div className="inline-flex items-center gap-1.5 shrink-0 flex-wrap">
          <span
            className={`inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold ${padCls}`}
          >
            <UserCheck className="w-3.5 h-3.5 shrink-0" />
            منضم
          </span>
          {user && !isStaff && (
            <>
              <button
                type="button"
                onClick={() =>
                  dispatchOpenTeacherStudentChat({
                    teacherUid: teacher.uid,
                    teacherName: teacher.displayName || 'المعلم',
                    teacherPhotoURL: teacher.photoURL,
                    studentUid: user.uid,
                    studentName: profile?.displayName || user.displayName || 'طالب',
                    studentPhotoURL: profile?.photoURL || user.photoURL || '',
                    studentGradeId: profile?.gradeId || 7,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <MessageSquare className="w-3 h-3" />
                مراسلة
              </button>
              <button
                type="button"
                onClick={() =>
                  void startCall({
                    uid: teacher.uid,
                    name: teacher.displayName || 'المعلم',
                    photoURL: teacher.photoURL,
                    role: 'teacher',
                    context: 'teacher_student',
                    threadId: `${teacher.uid}__${user.uid}`,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Phone className="w-3 h-3" />
                مكالمة
              </button>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmLeaveTeacher(teacher)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 px-1.5 py-1 cursor-pointer disabled:opacity-50"
          >
            <UserMinus className="w-3 h-3" />
            مغادرة
          </button>
        </div>
      );
    }

    return (
      <div className="inline-flex items-center gap-1.5 shrink-0 flex-wrap">
        <span className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 px-2.5 py-1.5 text-[11px] font-bold">
          لم تتم الموافقة
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            await handleCancelOrLeave(teacher, 'تمت إزالة الطلب السابق، يمكنك إعادة الطلب الآن.');
          }}
          className="text-[11px] font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline px-1 py-1 cursor-pointer disabled:opacity-50"
        >
          إعادة الطلب
        </button>
      </div>
    );
  };

  const renderLeaveConfirmModal = () => {
    if (!confirmLeaveTeacher) return null;
    const isBusy = enrollmentBusyUid === confirmLeaveTeacher.uid;
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leave-teacher-modal-title"
        onClick={() => {
          if (!isBusy) setConfirmLeaveTeacher(null);
        }}
      >
        <div
          className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-xl space-y-5"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900">
                <AlertTriangle className="w-5 h-5" />
              </span>
              <div className="space-y-1">
                <h2
                  id="leave-teacher-modal-title"
                  className="text-base font-extrabold text-slate-900 dark:text-white"
                >
                  تأكيد المغادرة من قائمة طلاب المعلم
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  هل أنت متأكد من أنك تريد الخروج من قائمة طلاب{' '}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {confirmLeaveTeacher.displayName}
                  </span>
                  ؟
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setConfirmLeaveTeacher(null)}
              className="rounded-lg p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            عند المغادرة سيتم إخفاء الملازم والامتحانات والحصص المخصصة لطلاب هذا المعلم وإيقاف إشعاراته الخاصة بك، وستحتاج لإرسال طلب انضمام جديد وموافقة المعلم للعودة.
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setConfirmLeaveTeacher(null)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
            >
              إلغاء، أريد البقاء
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                const target = confirmLeaveTeacher;
                await handleCancelOrLeave(target, `تمت المغادرة من قائمة طلاب ${target.displayName}.`);
                setConfirmLeaveTeacher(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
            >
              <UserMinus className="w-3.5 h-3.5" />
              {isBusy ? 'جارٍ المغادرة...' : 'نعم، تأكيد المغادرة'}
            </button>
          </div>
        </div>
      </div>
    );
  };

  // =========================================================================
  // VIEW 2: /teachers/:teacherUid — TEACHER PROFILE, ACTIVITY & ALL CONTENT
  // =========================================================================
  if (routeTeacherUid) {
    if (!selectedAggregate) {
      return (
        <main className="mx-auto max-w-4xl px-4 sm:px-6 py-12 text-center space-y-4">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500">
            <GraduationCap className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
            لم يتم العثور على ملف المعلم
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            قد يكون حساب المعلم غير مفعّل حاليًا أو تم تغيير الرابط.
          </p>
          <Link
            to="/teachers"
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B57D0] px-4 py-2 text-sm font-bold text-white hover:bg-[#0842A0]"
          >
            <ArrowRight className="w-4 h-4" />
            العودة إلى قائمة المعلمين
          </Link>
        </main>
      );
    }

    const {teacher, library, exams: teacherExams, sessions: teacherSessions, lastActivityLabel} =
      selectedAggregate;
    const subjectsList = (teacher.allowedSubjects || []).filter(Boolean);
    const gradesText = formatTeacherGrades(teacher.allowedGrades);
    const bio = buildTeacherBio(teacher);

    return (
      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
        <Link
          to="/teachers"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400"
        >
          <ArrowRight className="w-4 h-4" />
          العودة إلى كل المعلمين
        </Link>

        {/* Teacher Profile Summary */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start gap-4">
            <UserAvatar name={teacher.displayName} photoURL={teacher.photoURL} size="xl" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="space-y-0.5">
                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
                  {teacher.displayName}
                </h1>
                <p className="text-sm font-bold text-[#0B57D0] dark:text-blue-400">
                  {teacher.specialty || 'معلم بالمنصة'}
                </p>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
                {bio}
              </p>
              <dl className="flex flex-wrap gap-x-6 gap-y-2 pt-1 text-xs">
                {subjectsList.length > 0 && (
                  <div className="flex items-baseline gap-1.5">
                    <dt className="text-slate-500 dark:text-slate-400">المواد:</dt>
                    <dd className="font-semibold text-slate-800 dark:text-slate-200">
                      {subjectsList.join('، ')}
                    </dd>
                  </div>
                )}
                <div className="flex items-baseline gap-1.5">
                  <dt className="text-slate-500 dark:text-slate-400">الصفوف:</dt>
                  <dd className="font-semibold text-slate-800 dark:text-slate-200">{gradesText}</dd>
                </div>
                {lastActivityLabel && (
                  <div className="flex items-baseline gap-1.5">
                    <dt className="text-slate-500 dark:text-slate-400">آخر نشاط:</dt>
                    <dd className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                      {lastActivityLabel}
                    </dd>
                  </div>
                )}
              </dl>
              {!isStaff && (
                <div className="pt-2">{renderFollowButton(teacher)}</div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:gap-3 border-t border-slate-100 dark:border-slate-800 pt-4">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2 sm:px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                {library.length}
              </div>
              <div className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-tight">
                ملزمة وكتاب
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2 sm:px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                {teacherExams.length}
              </div>
              <div className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-tight">
                امتحان منشور
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2 sm:px-3 py-2.5 text-center">
              <div className="text-lg sm:text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                {user ? teacherSessions.length : '—'}
              </div>
              <div className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-tight">
                حصة مباشرة
              </div>
            </div>
          </div>
        </section>

        {/* Content Tabs */}
        <section className="space-y-4">
          <div
            role="tablist"
            aria-label="محتوى المعلم"
            className="flex flex-nowrap sm:flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full sm:w-fit max-w-full overflow-x-auto no-scrollbar"
          >
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'library'}
              onClick={() => {
                setDetailTab('library');
                scrollPageToTop();
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                detailTab === 'library'
                  ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>الملازم والكتب</span>
              <span className="font-mono tabular-nums text-xs opacity-80">({library.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'exams'}
              onClick={() => {
                setDetailTab('exams');
                scrollPageToTop();
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                detailTab === 'exams'
                  ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <ClipboardCheck className="w-4 h-4 shrink-0" />
              <span>الامتحانات</span>
              <span className="font-mono tabular-nums text-xs opacity-80">({teacherExams.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'live'}
              onClick={() => {
                setDetailTab('live');
                scrollPageToTop();
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                detailTab === 'live'
                  ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Video className="w-4 h-4 shrink-0" />
              <span>الحصص المباشرة</span>
              {user && (
                <span className="font-mono tabular-nums text-xs opacity-80">
                  ({teacherSessions.length})
                </span>
              )}
            </button>
          </div>

          {loadingContent ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
                />
              ))}
            </div>
          ) : detailTab === 'library' ? (
            library.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                لم يضف هذا المعلم ملازم أو ملفات حتى الآن.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {library.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-3 hover:border-[#0B57D0]/50 transition-colors"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                          {item.title}
                        </h3>
                        <FileText className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0 mt-0.5" />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>{getCategoryLabel(item.category)}</span>
                        <span>·</span>
                        <span>{getGradeShort(item.gradeId)}</span>
                        {item.subject && (
                          <>
                            <span>·</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {item.subject}
                            </span>
                          </>
                        )}
                        {item.visibility === 'teacher_students' && (
                          <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                            لطلاب المعلم فقط
                          </span>
                        )}
                      </div>
                      {item.folder && (
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                          <span>{item.folder}</span>
                        </div>
                      )}
                      {item.description && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                          {item.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {item.pagesCount > 0 ? `${item.pagesCount} صفحة · ` : ''}
                        {formatArabicDate(item.updatedAt || item.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleOpenItem(item)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] transition-colors cursor-pointer"
                      >
                        فتح الملف
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )
          ) : detailTab === 'exams' ? (
            teacherExams.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                لا توجد امتحانات منشورة لهذا المعلم حتى الآن.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {teacherExams.map((exam) => (
                  <article
                    key={exam.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-3 hover:border-[#0B57D0]/50 transition-colors"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                          {exam.title}
                        </h3>
                        <ClipboardCheck className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0 mt-0.5" />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>{getGradeShort(exam.gradeId)}</span>
                        {exam.subject && (
                          <>
                            <span>·</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {exam.subject}
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span className="tabular-nums">{exam.questionsCount} سؤال</span>
                        <span>·</span>
                        <span className="tabular-nums">{exam.totalMarks} درجة</span>
                        {exam.visibility === 'teacher_students' && (
                          <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                            لطلاب المعلم فقط
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <Clock className="w-3.5 h-3.5" />
                        {exam.durationMinutes} دقيقة
                      </span>
                      <Link
                        to={`/exams/${encodeURIComponent(exam.id)}`}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] transition-colors"
                      >
                        {isTeacher || isAdmin ? 'عرض الامتحان' : 'ابدأ الامتحان'}
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            )
          ) : !user ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                سجّل الدخول لعرض جدول الحصص المباشرة الخاصة بهذا المعلم.
              </p>
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                تسجيل الدخول
              </button>
            </div>
          ) : teacherSessions.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              لا توجد حصص مباشرة معتمدة لهذا المعلم حاليًا.
            </div>
          ) : (
            <div className="space-y-3">
              {teacherSessions.map((session) => {
                const statusInfo = getLiveStatusLabel(session.status);
                return (
                  <article
                    key={session.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          {session.title}
                        </h3>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusInfo.className}`}
                        >
                          {statusInfo.label}
                        </span>
                        {session.visibility === 'teacher_students' && (
                          <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                            لطلاب المعلم فقط
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>{session.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(session.gradeId)}</span>
                        {session.subject && (
                          <>
                            <span>·</span>
                            <span>{session.subject}</span>
                          </>
                        )}
                        {session.scheduledAt && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Calendar className="w-3.5 h-3.5" />
                              {formatArabicDate(session.scheduledAt)}
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span className="tabular-nums">{session.durationMinutes} دقيقة</span>
                      </div>
                      {session.description && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {session.description}
                        </p>
                      )}
                    </div>
                    <Link
                      to="/live"
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] shrink-0"
                    >
                      <Video className="w-3.5 h-3.5" />
                      صفحة الحصص
                    </Link>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {activePdfItem && (
          <ProtectedPdfModal
            item={activePdfItem}
            isBookmarked={bookmarkSet.has(activePdfItem.id)}
            onToggleBookmark={() => handleToggleBookmark(activePdfItem)}
            onClose={() => setActivePdfItem(null)}
          />
        )}
        {renderLeaveConfirmModal()}
      </main>
    );
  }

  // =========================================================================
  // VIEW 1: /teachers — DIRECTORY OF ALL TEACHERS WITH ACTIVITY, BIO & PREVIEW
  // =========================================================================
  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1.5">
          <div className="flex items-baseline gap-3">
            <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">المعلمون</h1>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
              {formatTeacherCount(filteredAggregates.length)}
            </span>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            تعرّف على كل معلمي المنصة، ونبذة عن تخصص كل معلم، ونشاطه وجميع ملازمه وامتحاناته وحصصه المباشرة في مكان واحد.
          </p>
        </div>

        <div className="relative w-full md:w-72 shrink-0">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث باسم المعلم أو التخصص..."
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
          />
        </div>
      </div>

      {availableSubjects.length >= 2 && (
        <div
          role="tablist"
          aria-label="تصفية المعلمين حسب المادة"
          className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 w-fit max-w-full"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedSubject === 'all'}
            onClick={() => setSelectedSubject('all')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              selectedSubject === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            الكل
          </button>
          {availableSubjects.map((sub) => {
            const active = selectedSubject !== 'all' && matchesSubjectName(sub, selectedSubject);
            return (
              <button
                key={sub}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedSubject(sub)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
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

      {filteredAggregates.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-10 text-center space-y-2">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {activeTeachers.length === 0
              ? 'لا يوجد معلمون مسجّلون حاليًا على المنصة.'
              : 'لا توجد نتائج مطابقة للبحث أو المادة المختارة.'}
          </p>
          {(selectedSubject !== 'all' || searchQuery.trim()) && (
            <button
              type="button"
              onClick={() => {
                setSelectedSubject('all');
                setSearchQuery('');
              }}
              className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
            >
              إعادة ضبط التصفية
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
          {filteredAggregates.map(({teacher, library, exams: teacherExams, sessions: teacherSessions, lastActivityLabel}) => {
            const bio = buildTeacherBio(teacher);
            const previewFiles = library.slice(0, 2);
            const previewExams = previewFiles.length < 2 ? teacherExams.slice(0, 2 - previewFiles.length) : [];

            return (
              <article
                key={teacher.uid}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col justify-between gap-4 min-w-0 hover:border-[#0B57D0]/60 transition-colors"
              >
                <div className="space-y-4 min-w-0">
                  {/* Header */}
                  <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
                    <UserAvatar name={teacher.displayName} photoURL={teacher.photoURL} size="lg" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <Link
                        to={`/teachers/${encodeURIComponent(teacher.uid)}`}
                        className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white hover:text-[#0B57D0] dark:hover:text-blue-400 transition-colors block truncate"
                      >
                        {teacher.displayName}
                      </Link>
                      <p className="text-xs sm:text-sm font-semibold text-[#0B57D0] dark:text-blue-400 break-words">
                        {teacher.specialty || 'معلم بالمنصة'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                        {formatTeacherGrades(teacher.allowedGrades)}
                      </p>
                    </div>
                  </div>

                  {/* Bio */}
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                    {bio}
                  </p>

                  {/* Activity Stats */}
                  <div className="grid grid-cols-3 gap-1.5 sm:gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5 text-center">
                    <div className="min-w-0">
                      <div className="text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                        {library.length}
                      </div>
                      <div className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">ملزمة وملف</div>
                    </div>
                    <div className="border-x border-slate-200 dark:border-slate-700 min-w-0 px-1">
                      <div className="text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                        {teacherExams.length}
                      </div>
                      <div className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">امتحان</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                        {user ? teacherSessions.length : '—'}
                      </div>
                      <div className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">حصة مباشرة</div>
                    </div>
                  </div>

                  {/* Preview of teacher's actual content */}
                  {(previewFiles.length > 0 || previewExams.length > 0) && (
                    <div className="space-y-1.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                        أحدث المحتوى المضاف:
                      </div>
                      <ul className="space-y-1">
                        {previewFiles.map((item) => (
                          <li key={item.id} className="flex min-h-[32px] items-center justify-between gap-2 text-xs min-w-0">
                            <button
                              type="button"
                              onClick={() => handleOpenItem(item)}
                              className="flex items-center gap-1.5 min-w-0 flex-1 text-right font-medium text-slate-700 dark:text-slate-200 hover:text-[#0B57D0] dark:hover:text-blue-400 cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                              <span className="truncate">{item.title}</span>
                            </button>
                            <span className="text-[11px] text-slate-400 shrink-0">
                              {getGradeShort(item.gradeId)}
                            </span>
                          </li>
                        ))}
                        {previewExams.map((exam) => (
                          <li key={exam.id} className="flex min-h-[32px] items-center justify-between gap-2 text-xs min-w-0">
                            <Link
                              to={`/exams/${encodeURIComponent(exam.id)}`}
                              className="flex items-center gap-1.5 min-w-0 flex-1 font-medium text-slate-700 dark:text-slate-200 hover:text-[#0B57D0] dark:hover:text-blue-400"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span className="truncate">{exam.title}</span>
                            </Link>
                            <span className="text-[11px] text-slate-400 shrink-0">
                              {getGradeShort(exam.gradeId)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* Footer Action */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    {renderFollowButton(teacher, true)}
                    {isStaff && (
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {lastActivityLabel ? `آخر نشاط: ${lastActivityLabel}` : 'نشط على المنصة'}
                      </span>
                    )}
                  </div>
                  <Link
                    to={`/teachers/${encodeURIComponent(teacher.uid)}`}
                    className="inline-flex min-h-[40px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] transition-colors shrink-0"
                  >
                    عرض الملف والمحتوى
                    <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {activePdfItem && (
        <ProtectedPdfModal
          item={activePdfItem}
          isBookmarked={bookmarkSet.has(activePdfItem.id)}
          onToggleBookmark={() => handleToggleBookmark(activePdfItem)}
          onClose={() => setActivePdfItem(null)}
        />
      )}
      {renderLeaveConfirmModal()}
    </main>
  );
};
