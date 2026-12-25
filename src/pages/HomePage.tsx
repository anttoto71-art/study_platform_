import React, {useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, BookOpen, CalendarClock, ChevronDown, ClipboardCheck, Flame, RotateCcw, Video} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {collection, getCountFromServer, getDocs, limit, onSnapshot, orderBy, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {useSectionUpdates} from '../contexts/SectionUpdatesContext';
import {recordFirestoreUsage} from '../utils/firestoreUsageTracker';
import {
  EXAM_TYPES,
  getCategoryLabel,
  getExamTypeLabel,
  getGradeName,
  getGradeShort,
  isSupportedGrade,
  LIBRARY_CATEGORIES,
  type Exam,
  type ExamAttempt,
  type LibraryCategory,
  type LibraryItem,
  type LibraryProfileDoc,
  type LiveSession,
  type PublicLiveScheduleItem,
  type QuestionReport,
} from '../types';
import {ONBOARDING_STEPS, PUBLIC_FAQS} from '../data/publicInfo';
import {useSEO} from '../utils/seo';
import {getBookmarks, getRecentFile} from '../utils/storage';
import {formatArabicDate} from '../utils/arabic';
import {TeacherWorkspaceHome} from '../components/TeacherWorkspaceHome';
import {HomeHeroBanner} from '../components/HomeHeroBanner';
import {SuggestionsPanel, type SuggestionItem} from '../components/SuggestionsPanel';
import {DailyStudyPlanCard} from '../components/DailyStudyPlanCard';
import {computeStudyStreak, tsToMs} from '../utils/insights';

export const HomePage: React.FC = () => {
  const {
    user,
    authReady,
    profile,
    selectedGradeId,
    loginWithGoogle,
    isAdmin,
    isTeacher,
    isStaff,
    adminMember,
    adminDisplayName,
    activeSubjectNames,
    setSelectedSubject,
    publicStaff,
  } = useApp();
  const {sharedExams, sharedLiveSessions} = useSectionUpdates();

  // Shared student/catalog state
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [mistakesCount, setMistakesCount] = useState(0);
  const [classCount, setClassCount] = useState(0);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [examsTotal, setExamsTotal] = useState(0);
  const [publishedGradeExams, setPublishedGradeExams] = useState<Exam[]>([]);
  const [upcomingLive, setUpcomingLive] = useState<LiveSession[]>([]);
  const [guestSchedule, setGuestSchedule] = useState<PublicLiveScheduleItem[]>([]);
  const [guestLibraries, setGuestLibraries] = useState<LibraryProfileDoc[]>([]);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  // Teacher workspace state
  const [teacherExams, setTeacherExams] = useState<Exam[]>([]);
  const [teacherFiles, setTeacherFiles] = useState<LibraryItem[]>([]);
  const [teacherPendingAttempts, setTeacherPendingAttempts] = useState<ExamAttempt[]>([]);
  const [teacherReports, setTeacherReports] = useState<QuestionReport[]>([]);
  const [teacherPendingEnrollments, setTeacherPendingEnrollments] = useState(0);
  const [teacherLive, setTeacherLive] = useState<LiveSession[]>([]);
  const [teacherLoading, setTeacherLoading] = useState(true);

  const isStudentView = Boolean(user && !isStaff);
  const studentGradeId =
    isStudentView && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;

  const recentFile = useMemo(() => {
    const recent = getRecentFile();
    if (!recent) return null;
    if (studentGradeId !== null && recent.gradeId !== studentGradeId) return null;
    return recent;
  }, [studentGradeId]);

  const bookmarksCount = useMemo(() => {
    const all = getBookmarks();
    if (studentGradeId !== null) return all.filter((b) => b.gradeId === studentGradeId).length;
    return all.length;
  }, [studentGradeId]);

  useSEO({
    title: 'منصة المذاكرة – مكتبة تعليمية وامتحانات إلكترونية ذكية',
    description:
      'منصة المذاكرة العربية للصفوف من الرابع الابتدائي حتى الثالث الإعدادي: كتب وملازم وملخصات، وامتحانات إلكترونية بتصحيح تلقائي وذكي للأسئلة المقالية.',
    path: '/',
    schema: {
      '@context': 'https://schema.org',
      '@type': 'EducationalOrganization',
      name: 'منصة المذاكرة',
      description: 'منصة تعليمية عربية تضم مكتبة دراسية وامتحانات إلكترونية وتدريب ذكي على الأخطاء.',
      inLanguage: 'ar',
    },
  });

  const userUid = user?.uid ?? null;

  // Derive published grade exams from shared SectionUpdatesContext (zero extra reads)
  useEffect(() => {
    if (!authReady || isTeacher) return;
    const filtered =
      studentGradeId !== null
        ? sharedExams.filter((ex) => Number(ex.gradeId) === studentGradeId)
        : sharedExams;
    setPublishedGradeExams(filtered.slice(0, 4));
    if (filtered.length > 0) {
      setExamsTotal((prev) => (prev < filtered.length ? filtered.length : prev));
    }
  }, [authReady, isTeacher, studentGradeId, sharedExams]);

  // Exact catalog totals via getCountFromServer (1 read per 1,000 docs instead of loading full collections)
  useEffect(() => {
    if (!authReady || isTeacher) return;
    let active = true;
    const libCountQuery =
      studentGradeId !== null
        ? query(collection(db, 'libraryItems'), where('gradeId', '==', studentGradeId))
        : collection(db, 'libraryItems');
    const examCountQuery =
      studentGradeId !== null
        ? query(
            collection(db, 'exams'),
            where('isPublished', '==', true),
            where('gradeId', '==', studentGradeId),
          )
        : query(collection(db, 'exams'), where('isPublished', '==', true));

    void getCountFromServer(libCountQuery)
      .then((snap) => {
        recordFirestoreUsage('reads', 1, 'home_lib_count');
        if (active) setLibraryTotal(snap.data().count);
      })
      .catch(() => {});

    void getCountFromServer(examCountQuery)
      .then((snap) => {
        recordFirestoreUsage('reads', 1, 'home_exam_count');
        if (active) setExamsTotal(snap.data().count);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [authReady, isTeacher, studentGradeId]);

  // Derive upcoming live classes from shared SectionUpdatesContext (zero duplicate listener)
  useEffect(() => {
    if (!authReady || !userUid || isStaff) {
      setUpcomingLive([]);
      return;
    }
    const active = sharedLiveSessions
      .filter((s) => {
        if (s.status !== 'live' && s.status !== 'scheduled') return false;
        if (s.approvalStatus === 'pending' || s.approvalStatus === 'rejected') return false;
        if (studentGradeId !== null && s.gradeId && s.gradeId !== studentGradeId) return false;
        return true;
      })
      .sort((a, b) => (a.status === 'live' ? -1 : b.status === 'live' ? 1 : 0));
    setUpcomingLive(active.slice(0, 2));
  }, [authReady, userUid, isStaff, studentGradeId, sharedLiveSessions]);

  // One-time lightweight public fetches for logged-out guests (zero listeners)
  useEffect(() => {
    if (!authReady || userUid) {
      setGuestSchedule([]);
      setGuestLibraries([]);
      return;
    }
    let active = true;
    void getDocs(query(collection(db, 'publicLiveSchedule'), limit(4)))
      .then((snap) => {
        if (!active) return;
        recordFirestoreUsage('reads', snap.size || 1, 'home_guest_schedule');
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<PublicLiveScheduleItem, 'id'>)}))
          .sort((a, b) => {
            if (a.status !== b.status) return a.status === 'live' ? -1 : 1;
            return tsToMs(a.scheduledAt) - tsToMs(b.scheduledAt);
          });
        setGuestSchedule(list);
      })
      .catch(() => {});

    void getDocs(query(collection(db, 'libraryProfiles'), limit(4)))
      .then((snap) => {
        if (!active) return;
        recordFirestoreUsage('reads', snap.size || 1, 'home_guest_libraries');
        setGuestLibraries(snap.docs.map((d) => d.data() as LibraryProfileDoc));
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [authReady, userUid]);

  const publicTeachers = useMemo(
    () => publicStaff.filter((s) => s.role === 'teacher' && s.isActive),
    [publicStaff],
  );
  const publicLibrariesCount = useMemo(
    () => publicStaff.filter((s) => s.role === 'librarian' && s.isActive).length,
    [publicStaff],
  );
  const firstTrialExam = useMemo(
    () =>
      publishedGradeExams.find(
        (ex) => ex.isPublished && ex.visibility !== 'teacher_students' && ex.examType !== 'timed',
      ) ?? null,
    [publishedGradeExams],
  );

  // Live student progress
  const studentLbGrade = profile?.gradeId ?? selectedGradeId;
  useEffect(() => {
    if (!authReady || !userUid || isStaff) {
      setAttempts([]);
      setMistakesCount(0);
      setClassCount(0);
      return;
    }

    const unsubAtt = onSnapshot(
      query(
        collection(db, 'attempts'),
        where('uid', '==', userUid),
        orderBy('submittedAt', 'desc'),
        limit(15),
      ),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'home_attempts');
        setAttempts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)})));
      },
      () => {},
    );

    const unsubMis = onSnapshot(
      query(
        collection(db, 'mistakeLogs'),
        where('uid', '==', userUid),
        where('mastered', '==', false),
        limit(50),
      ),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'home_mistakes');
        setMistakesCount(snap.size);
      },
      () => {},
    );

    let active = true;
    void getCountFromServer(
      query(collection(db, 'leaderboardEntries'), where('gradeId', '==', studentLbGrade)),
    )
      .then((clsSnap) => {
        recordFirestoreUsage('reads', 1, 'home_class_count');
        if (active) setClassCount(clsSnap.data().count);
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubAtt();
      unsubMis();
    };
  }, [authReady, userUid, isStaff, studentLbGrade]);

  // Live Teacher workspace subscriptions
  useEffect(() => {
    if (!authReady || !userUid || !isTeacher) {
      setTeacherLoading(false);
      return;
    }
    setTeacherLoading(true);
    let done = 0;
    const markReady = () => {
      done += 1;
      if (done >= 2) setTeacherLoading(false);
    };

    const unsubExams = onSnapshot(
      query(collection(db, 'exams'), where('createdBy', '==', userUid), limit(100)),
      (snap) => {
        setTeacherExams(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)})));
        markReady();
      },
      () => markReady(),
    );

    const createdFilesMap = new Map<string, LibraryItem>();
    const attributedFilesMap = new Map<string, LibraryItem>();
    let createdFilesDone = false;
    let attributedFilesDone = false;
    const emitTeacherFiles = () => {
      const merged = new Map<string, LibraryItem>();
      for (const [id, item] of attributedFilesMap.entries()) merged.set(id, item);
      for (const [id, item] of createdFilesMap.entries()) merged.set(id, item);
      setTeacherFiles(Array.from(merged.values()));
      if (createdFilesDone && attributedFilesDone) markReady();
    };

    const unsubFilesCreated = onSnapshot(
      query(collection(db, 'libraryItems'), where('createdBy', '==', userUid), limit(100)),
      (snap) => {
        createdFilesMap.clear();
        for (const d of snap.docs) {
          createdFilesMap.set(d.id, {id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)});
        }
        createdFilesDone = true;
        emitTeacherFiles();
      },
      () => {
        createdFilesDone = true;
        emitTeacherFiles();
      },
    );

    const unsubFilesAttributed = onSnapshot(
      query(collection(db, 'libraryItems'), where('teacherUid', '==', userUid), limit(100)),
      (snap) => {
        attributedFilesMap.clear();
        for (const d of snap.docs) {
          attributedFilesMap.set(d.id, {id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)});
        }
        attributedFilesDone = true;
        emitTeacherFiles();
      },
      () => {
        attributedFilesDone = true;
        emitTeacherFiles();
      },
    );
    const unsubFiles = () => {
      unsubFilesCreated();
      unsubFilesAttributed();
    };

    const unsubAttempts = onSnapshot(
      query(collection(db, 'attempts'), where('examCreatedBy', '==', userUid), limit(120)),
      (snap) => {
        const pending = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)}))
          .filter((a) => a.hasPendingEssay || a.gradingStatus === 'pending' || a.gradingStatus === 'grading_ai');
        setTeacherPendingAttempts(pending);
      },
      () => {},
    );

    const unsubReports = onSnapshot(
      query(collection(db, 'questionReports'), where('examCreatedBy', '==', userUid), limit(100)),
      (snap) => {
        const open = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<QuestionReport, 'id'>)}))
          .filter((r) => r.status === 'open');
        setTeacherReports(open);
      },
      () => {},
    );

    const unsubLive = onSnapshot(
      query(collection(db, 'liveSessions'), where('createdBy', '==', userUid), limit(40)),
      (snap) => {
        setTeacherLive(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)})));
      },
      () => {},
    );

    const unsubEnrollments = onSnapshot(
      query(collection(db, 'teacherEnrollments'), where('teacherUid', '==', userUid), limit(200)),
      (snap) => {
        const count = snap.docs.filter((d) => d.data().status === 'pending').length;
        setTeacherPendingEnrollments(count);
      },
      () => {},
    );

    return () => {
      unsubExams();
      unsubFiles();
      unsubAttempts();
      unsubReports();
      unsubLive();
      unsubEnrollments();
    };
  }, [authReady, userUid, isTeacher]);

  const avgScore = useMemo(() => {
    if (attempts.length === 0) return 0;
    return Math.round(attempts.reduce((s, a) => s + a.percentage, 0) / attempts.length);
  }, [attempts]);

  const streak = useMemo(
    () => computeStudyStreak(attempts.map((a) => tsToMs(a.submittedAt))),
    [attempts],
  );

  const weakestSubject = useMemo(() => {
    if (attempts.length === 0) return null;
    const bySub = new Map<string, {sum: number; count: number}>();
    for (const a of attempts) {
      const cur = bySub.get(a.subject) ?? {sum: 0, count: 0};
      cur.sum += a.percentage;
      cur.count += 1;
      bySub.set(a.subject, cur);
    }
    let weakest: {name: string; avg: number} | null = null;
    for (const [k, v] of bySub.entries()) {
      const avg = Math.round(v.sum / v.count);
      if (!weakest || avg < weakest.avg) weakest = {name: k, avg};
    }
    return weakest;
  }, [attempts]);

  const chartData = useMemo(() => {
    return [...attempts]
      .reverse()
      .map((a, idx) => ({
        name: a.examTitle.length > 14 ? `${a.examTitle.slice(0, 14)}…` : a.examTitle,
        score: Math.round(a.percentage),
        idx: idx + 1,
      }));
  }, [attempts]);

  const studentSuggestions = useMemo<SuggestionItem[]>(() => {
    const items: SuggestionItem[] = [];
    const liveNow = upcomingLive.find((s) => s.status === 'live');
    if (liveNow) {
      items.push({
        id: 'live-now',
        title: `انضم الآن: ${liveNow.title}`,
        description: `حصة مباشرة جارية الآن في مادة ${liveNow.subject} مع ${liveNow.teacherName}.`,
        ctaLabel: 'دخول الحصة',
        to: '/live',
        tone: 'amber',
      });
    }
    if (mistakesCount > 0) {
      items.push({
        id: 'mistakes',
        title: `راجع ${mistakesCount} خطأ سابقًا`,
        description: 'التدريب على الأسئلة التي أخطأت فيها يرفع درجاتك بسرعة بدون التأثير على نتيجتك الرسمية.',
        ctaLabel: 'ابدأ التدريب',
        to: '/practice',
        tone: 'amber',
      });
    }
    if (weakestSubject && weakestSubject.avg < 80) {
      items.push({
        id: 'weak-subject',
        title: `ركّز على مادة «${weakestSubject.name}»`,
        description: `متوسطك الحالي فيها ${weakestSubject.avg}% — راجع الملخصات ثم اختبر نفسك مجددًا.`,
        ctaLabel: 'افتح الملخصات',
        to: `/library/summaries?subject=${encodeURIComponent(weakestSubject.name)}`,
        tone: 'primary',
      });
    }
    if (recentFile) {
      items.push({
        id: 'resume-file',
        title: 'استكمل آخر ملف ذاكرته',
        description: `${recentFile.title} (${getCategoryLabel(recentFile.category as LibraryCategory)}).`,
        ctaLabel: 'متابعة القراءة',
        to: `/library/${recentFile.category}`,
        tone: 'primary',
      });
    }
    if (profile && (!profile.phone?.trim() || !profile.school?.trim())) {
      items.push({
        id: 'complete-profile',
        title: 'أكمل بيانات ملفك الشخصي',
        description: 'أضف رقم الهاتف واسم المدرسة لتسهيل التواصل وتصلك تنبيهات صفك بدقة.',
        ctaLabel: 'تحديث البيانات',
        to: '/profile',
        tone: 'amber',
      });
    }
    if (items.length < 3 && publishedGradeExams.length > 0) {
      const nextExam = publishedGradeExams[0];
      items.push({
        id: 'next-exam',
        title: attempts.length === 0 ? 'ابدأ أول امتحان لك' : `جرّب امتحان: ${nextExam.title}`,
        description: `مادة ${nextExam.subject} · ${getExamTypeLabel(nextExam.examType)} بتصحيح فوري.`,
        ctaLabel: 'ابدأ الامتحان',
        to: `/exams/${nextExam.id}`,
        tone: 'emerald',
      });
    }
    if (items.length < 3) {
      items.push({
        id: 'explore-teachers',
        title: 'تعرّف على معلمي المنصة',
        description: 'تصفح ملازم وامتحانات وحصص كل معلم في صفحة واحدة.',
        ctaLabel: 'عرض المعلمين',
        to: '/teachers',
        tone: 'primary',
      });
    }
    return items.slice(0, 3);
  }, [upcomingLive, mistakesCount, weakestSubject, recentFile, profile, publishedGradeExams, attempts.length]);

  const guestOrAdminSuggestions = useMemo<SuggestionItem[]>(() => {
    if (user && isAdmin) {
      return [
        {
          id: 'admin-panel',
          title: 'مراجعة لوحة الإدارة اليومية',
          description: 'تابع الطلاب والمعلمين والمكتبات والتنبيهات المفتوحة وطلبات الدعم.',
          ctaLabel: 'فتح لوحة الإدارة',
          to: '/admin',
          tone: 'primary',
        },
        {
          id: 'admin-live',
          title: 'متابعة الحصص المباشرة',
          description: 'راجع الحصص الجارية أو المجدولة وأنهِ أو احذف أي حصة عالقة.',
          ctaLabel: 'إدارة الحصص',
          to: '/admin?tab=live',
          tone: 'amber',
        },
        {
          id: 'admin-staff',
          title: 'إدارة المعلمين والمكتبات',
          description: 'راقب نشاط كل معلم ومكتبة وعدّل أو احذف الحسابات عند الحاجة.',
          ctaLabel: 'فتح القسم',
          to: '/admin?tab=teachers_libraries',
          tone: 'emerald',
        },
      ];
    }
    return [
      {
        id: 'guest-trial-exam',
        title: 'جرّب 5 أسئلة مجانًا الآن',
        description: 'اختبر سرعة التصحيح الفوري وشاهد الشرح والنتيجة فورًا بدون إنشاء حساب.',
        ctaLabel: 'جرّب 5 أسئلة مجانًا',
        to: firstTrialExam ? `/exams/${firstTrialExam.id}` : '/exams',
        tone: 'emerald',
      },
      {
        id: 'guest-curricula',
        title: 'ابدأ بالمناهج والملازم',
        description: 'تصفح الكتب المدرسية والملخصات المرتبطة بكل صف دراسي ومادة ومعاينة التفاصيل.',
        ctaLabel: 'تصفح المناهج',
        to: '/library',
        tone: 'primary',
      },
      {
        id: 'guest-libraries',
        title: 'اطبع ملازمك بسهولة',
        description: 'اختر أقرب مكتبة معتمدة وأرسل ملفاتك للطباعة أو تواصل معها مباشرة.',
        ctaLabel: 'عرض المكتبات',
        to: '/print',
        tone: 'primary',
      },
    ];
  }, [user, isAdmin, firstTrialExam]);

  // ---------------------------------------------------------------------------
  // 1. TEACHER WORKSPACE HOME
  // ---------------------------------------------------------------------------
  if (authReady && isTeacher) {
    const tName = adminDisplayName || adminMember?.displayName || user?.displayName || 'المعلم';
    const tEyebrow = [
      `مرحبًا، ${tName}`,
      adminMember?.specialty || 'معلم بالمنصة',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-10 space-y-6 sm:space-y-10">
        <HomeHeroBanner
          eyebrow={tEyebrow}
          title="مساحة عملك لإدارة المحتوى والامتحانات"
          description="ارفع ملازمك وملخصاتك، أنشئ الامتحانات وتابع تصحيح إجابات الطلاب، قدّم حصصك المباشرة، وراجع بلاغات الأسئلة بسهولة."
          primaryAction={{label: 'إنشاء أو إدارة امتحان', to: '/admin?tab=exams'}}
          secondaryAction={{label: 'فتح لوحة المعلم', to: '/admin'}}
        />
        <TeacherWorkspaceHome
          displayName={tName}
          adminMember={adminMember}
          exams={teacherExams}
          libraryItems={teacherFiles}
          pendingAttempts={teacherPendingAttempts}
          openQuestionReports={teacherReports}
          pendingEnrollmentsCount={teacherPendingEnrollments}
          liveSessions={teacherLive}
          hideHeader
          loading={teacherLoading}
        />
      </main>
    );
  }

  // ---------------------------------------------------------------------------
  // 2. LOGGED-IN STUDENT STUDY DESK
  // ---------------------------------------------------------------------------
  if (authReady && isStudentView) {
    const firstName = (profile?.displayName || user?.displayName || 'طالبنا').trim();
    const gradeLabel = profile ? getGradeName(profile.gradeId) : 'حدد صفك الدراسي من الملف الشخصي';

    return (
      <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-10 space-y-6 sm:space-y-10">
        <HomeHeroBanner
          eyebrow={`مرحبًا، ${firstName} · ${gradeLabel}${bookmarksCount > 0 ? ` · ${bookmarksCount} ملف محفوظ` : ''}`}
          title="مكانك للمذاكرة اليومية في كل مادة"
          description="تصفّح الكتب والملازم حسب صفّك، حل امتحانات إلكترونية بتصحيح فوري وذكي، وتدرّب على أخطائك واحضر الحصص المباشرة وتابع درجاتك."
          primaryAction={{label: 'ابدأ امتحانًا', to: '/exams'}}
          secondaryAction={{label: 'تصفح المناهج والملازم', to: '/library'}}
        />

        {/* 5-Column Flat KPI Strip */}
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 sm:gap-6 border-b border-slate-200 dark:border-slate-800 pb-5 sm:pb-6">
          <div className="space-y-0.5 sm:space-y-1">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">متوسط درجاتك</div>
            <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {attempts.length > 0 ? `${avgScore}%` : '—'}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {attempts.length > 0 ? `من ${attempts.length} محاولة` : 'لم تبدأ بعد'}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">أخطاء للمراجعة</div>
            <div
              className={`text-3xl font-bold font-mono tabular-nums ${
                mistakesCount > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-white'
              }`}
            >
              {mistakesCount}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {mistakesCount > 0 ? (
                <Link to="/practice" className="text-[#0B57D0] dark:text-blue-400 hover:underline font-medium">
                  ابدأ التدريب
                </Link>
              ) : (
                'ممتاز، لا أخطاء معلّقة'
              )}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">ملفات صفّك</div>
            <div className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {libraryTotal}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {examsTotal} امتحان منشور
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">زملاء صفّك</div>
            <div className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {classCount}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <Link to="/leaderboard" className="text-[#0B57D0] dark:text-blue-400 hover:underline font-medium">
                لوحة الشرف
              </Link>
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
              <Flame className={`w-3.5 h-3.5 ${streak.current > 0 ? 'text-orange-500' : 'text-slate-400'}`} />
              سلسلة المذاكرة
            </div>
            <div
              className={`text-3xl font-bold font-mono tabular-nums ${
                streak.current > 0 ? 'text-orange-600 dark:text-orange-400' : 'text-slate-900 dark:text-white'
              }`}
            >
              {streak.current}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {streak.activeToday
                ? 'أحسنت! ذاكرت اليوم'
                : streak.current > 0
                  ? 'حل امتحانًا للحفاظ عليها'
                  : 'ابدأ سلسلتك اليوم'}
            </div>
          </div>
        </section>

        {/* Daily 3-Task Interactive Study Plan */}
        <DailyStudyPlanCard
          hasAttemptToday={streak.activeToday}
          mistakesCount={mistakesCount}
          hasViewedFileRecently={Boolean(recentFile && Date.now() - recentFile.openedAt < 24 * 60 * 60 * 1000)}
          weakestSubjectName={weakestSubject?.name}
        />

        {/* Personalized Student Suggestions */}
        <SuggestionsPanel
          title="اقتراحات لك اليوم"
          subtitle="خطوات ذكية مبنية على درجاتك وأخطائك وحصصك الحالية لمساعدتك على التقدم أسرع."
          items={studentSuggestions}
        />

        {/* Primary 2-Column Study Desk: Progress Chart + Continue / Next Actions */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-stretch">
          {/* Chart */}
          <div className="lg:col-span-7 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 mb-4 sm:mb-5">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">تطور درجاتك</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {weakestSubject
                    ? `نقطة للمراجعة: ${weakestSubject.name} (${weakestSubject.avg}%)`
                    : 'نتائجك في آخر الامتحانات المكتملة'}
                </p>
              </div>
              <Link
                to="/results"
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                كل النتائج
              </Link>
            </div>

            {chartData.length > 0 ? (
              <div className="h-52 sm:h-60 w-full mt-auto" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{top: 10, right: 16, left: -12, bottom: 0}}>
                    <defs>
                      <linearGradient id="scoreFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0B57D0" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#0B57D0" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.5} />
                    <XAxis dataKey="name" tick={{fontSize: 11, fill: '#64748B'}} />
                    <YAxis domain={[0, 100]} tick={{fontSize: 11, fill: '#64748B'}} unit="%" />
                    <Tooltip
                      formatter={(val) => [`${val ?? 0}%`, 'النسبة']}
                      contentStyle={{borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 12}}
                    />
                    <Area
                      type="monotone"
                      dataKey="score"
                      stroke="#0B57D0"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#scoreFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex-1 min-h-[210px] flex flex-col items-center justify-center text-center gap-2.5 text-slate-500 dark:text-slate-400">
                <ClipboardCheck className="w-7 h-7 opacity-60" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  لم تحل أي امتحان بعد
                </p>
                <p className="text-xs max-w-xs">
                  ابدأ بأول امتحان من صفّك ليظهر هنا منحنى مستواك وأهم المواد التي تحتاج مراجعة.
                </p>
                <Link
                  to="/exams"
                  className="mt-1 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                >
                  استعرض امتحانات صفّك
                </Link>
              </div>
            )}
          </div>

          {/* Action Deck: Continue, Mistakes, Live, Latest Exams */}
          <div className="lg:col-span-5 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col gap-4 sm:gap-5">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-3">
              تابع مذاكرتك
            </h2>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
              {recentFile && (
                <Link
                  to={`/library/${recentFile.category}`}
                  className="group flex items-center justify-between gap-3 py-3 first:pt-0 hover:text-[#0B57D0] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#0B57D0] dark:text-blue-400">آخر ملف فتحته</div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate mt-0.5">
                      {recentFile.title}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {getCategoryLabel(recentFile.category as LibraryCategory)}
                    </div>
                  </div>
                  <BookOpen className="w-4.5 h-4.5 text-slate-400 group-hover:text-[#0B57D0] shrink-0" />
                </Link>
              )}

              {mistakesCount > 0 && (
                <Link
                  to="/practice"
                  className="group flex items-center justify-between gap-3 py-3 first:pt-0 hover:text-amber-700 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-amber-700 dark:text-amber-400">تدريب سريع</div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                      راجع {mistakesCount} سؤال أخطأت فيه
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">بدون التأثير على درجاتك الرسمية</div>
                  </div>
                  <RotateCcw className="w-4.5 h-4.5 text-amber-600 shrink-0" />
                </Link>
              )}

              {upcomingLive.map((session) => (
                <Link
                  key={session.id}
                  to="/live"
                  className="group flex items-center justify-between gap-3 py-3 first:pt-0 hover:text-[#0B57D0] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {session.status === 'live' ? 'حصة مباشرة الآن' : 'حصة قادمة'}
                    </div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate mt-0.5">
                      {session.title}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {session.subject} · {session.teacherName}
                    </div>
                  </div>
                  <Video className="w-4.5 h-4.5 text-slate-400 group-hover:text-[#0B57D0] shrink-0" />
                </Link>
              ))}

              {publishedGradeExams.slice(0, recentFile || mistakesCount > 0 ? 2 : 4).map((ex) => (
                <Link
                  key={ex.id}
                  to={`/exams/${ex.id}`}
                  className="group flex items-center justify-between gap-3 py-3 first:pt-0 hover:text-[#0B57D0] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {ex.title}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {ex.subject} · {getExamTypeLabel(ex.examType)}
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 whitespace-nowrap shrink-0">
                    ابدأ
                  </span>
                </Link>
              ))}

              {!recentFile &&
                mistakesCount === 0 &&
                upcomingLive.length === 0 &&
                publishedGradeExams.length === 0 && (
                  <p className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">
                    تصفح المناهج والملازم أو الامتحانات للبدء في مذاكرتك اليوم.
                  </p>
                )}
            </div>
          </div>
        </section>

        {/* Subjects Hub — Clean Hairline Grid */}
        {activeSubjectNames.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">المواد الدراسية</h2>
              <Link
                to="/library"
                onClick={() => setSelectedSubject('all')}
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                عرض كل المواد
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {activeSubjectNames.map((sub) => (
                <div
                  key={sub}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 flex items-center justify-between gap-4 hover:border-[#0B57D0] transition-colors"
                >
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">{sub}</h3>
                    <div className="mt-1 flex items-center gap-3 text-xs font-semibold">
                      <Link
                        to={`/library?subject=${encodeURIComponent(sub)}`}
                        onClick={() => setSelectedSubject(sub)}
                        className="text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
                      >
                        المناهج والملازم
                      </Link>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <Link
                        to={`/exams?subject=${encodeURIComponent(sub)}`}
                        onClick={() => setSelectedSubject(sub)}
                        className="text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 hover:underline whitespace-nowrap"
                      >
                        الامتحانات
                      </Link>
                    </div>
                  </div>
                  <ArrowLeft className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Recent Attempts & Quick Sections */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6">
          <div className="lg:col-span-7 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">آخر محاولاتك</h2>
              <Link to="/results" className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline">
                كل النتائج
              </Link>
            </div>
            {attempts.slice(0, 5).length > 0 ? (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {attempts.slice(0, 5).map((a) => (
                  <Link
                    key={a.id}
                    to={`/results/${a.id}`}
                    className="flex items-center justify-between gap-3 py-3 hover:text-[#0B57D0] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {a.examTitle}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {a.subject} · {formatArabicDate(a.submittedAt)}
                      </div>
                    </div>
                    <span className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white shrink-0">
                      {Math.round(a.percentage)}%
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
                ستظهر هنا أحدث نتائجك وتفاصيل التصحيح بمجرد إتمام أول امتحان.
              </p>
            )}
          </div>

          <div className="lg:col-span-5 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
            <div className="space-y-2.5">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">أقسام المناهج والملازم</h2>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {LIBRARY_CATEGORIES.map((cat) => (
                  <Link
                    key={cat.id}
                    to={`/library/${cat.id}`}
                    className="py-1.5 text-slate-700 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 font-medium border-b border-slate-100 dark:border-slate-800"
                  >
                    {cat.label}
                  </Link>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">أنواع الامتحانات</h2>
              <div className="grid grid-cols-1 gap-y-1.5 text-sm">
                {EXAM_TYPES.map((type) => (
                  <Link
                    key={type.id}
                    to={`/exams?type=${type.id}`}
                    className="flex items-center justify-between py-1.5 text-slate-700 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 font-medium border-b border-slate-100 dark:border-slate-800 last:border-b-0"
                  >
                    <span>{type.label}</span>
                    <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. GUEST & ADMIN EDITORIAL LANDING VIEW
  // ---------------------------------------------------------------------------
  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-12 space-y-7 sm:space-y-12">
      <HomeHeroBanner
        eyebrow={
          user && isAdmin
            ? `مرحبًا، ${adminDisplayName || user.displayName || 'الإدارة'} · إدارة المنصة`
            : 'من الصف الرابع الابتدائي حتى الثالث الإعدادي'
        }
        title="كل كتبك وملازمك وامتحاناتك الذكية في مكان واحد"
        description={
          user && isAdmin
            ? 'تابع الطلاب، أدر المناهج والملازم والامتحانات الإلكترونية، راقب الحصص المباشرة وطلبات الطباعة، ونظّم صلاحيات الفريق.'
            : 'ذاكر بانتظام من مكتبة مصنفة حسب الصف الدراسي، وحل امتحانات إلكترونية بمؤقت فعلي وتصحيح فوري للموضوعي وتقييم ذكي للأسئلة المقالية.'
        }
        primaryAction={
          user && isAdmin
            ? {label: 'فتح لوحة الإدارة', to: '/admin'}
            : {label: 'تسجيل الدخول بحساب Google', onClick: () => void loginWithGoogle()}
        }
        secondaryAction={
          user && isAdmin
            ? {label: 'المناهج والملازم', to: '/library'}
            : {label: 'جرّب 5 أسئلة مجانًا', to: firstTrialExam ? `/exams/${firstTrialExam.id}` : '/exams'}
        }
      />

      <SuggestionsPanel
        title={user && isAdmin ? 'اقتراحات سريعة للإدارة' : 'اقتراحات للبدء'}
        subtitle={
          user && isAdmin
            ? 'أهم الأقسام التي تساعدك على متابعة نشاط المنصة بسرعة.'
            : 'خطوات بسيطة للاستفادة الكاملة من منصة المذاكرة.'
        }
        items={guestOrAdminSuggestions}
      />

      {/* Full-width Live Platform Counts Strip */}
      <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 sm:gap-6 border-y border-slate-200 dark:border-slate-800 py-5 sm:py-6">
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">ملفات المكتبة</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{libraryTotal}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">4 أقسام · 6 صفوف</div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">الامتحانات المنشورة</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{examsTotal}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">موضوعي + مقالي ذكي</div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">المواد الدراسية</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {activeSubjectNames.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {getGradeShort(4)} حتى {getGradeShort(9)}
          </div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">المعلمون المعتمدون</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {publicTeachers.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">ملازم وامتحانات وحصص</div>
        </div>
        <div className="space-y-1 col-span-2 md:col-span-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">مكتبات الطباعة</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {publicLibrariesCount}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">استلام سريع للملازم</div>
        </div>
      </section>

      {/* Public Upcoming / Live Classes Preview Strip (Guests only) */}
      {!user && guestSchedule.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">الحصص المباشرة القادمة</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                اطّلع على المواعيد العامة القادمة وسجّل الدخول للانضمام للبث
              </p>
            </div>
            <Link to="/live" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
              عرض الجدول الكامل
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {guestSchedule.map((s) => {
              const isLive = s.status === 'live';
              const gradeLabel =
                typeof s.gradeId === 'number' && isSupportedGrade(s.gradeId)
                  ? getGradeShort(s.gradeId)
                  : 'جميع الصفوف';
              return (
                <article
                  key={s.id}
                  className={`rounded-xl border bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-3 ${
                    isLive
                      ? 'border-red-300 dark:border-red-800'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span
                        className={
                          isLive
                            ? 'font-bold text-red-600 dark:text-red-400'
                            : 'font-semibold text-[#0B57D0] dark:text-blue-400'
                        }
                      >
                        {isLive ? 'مباشر الآن' : 'مجدولة'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{s.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span>{gradeLabel}</span>
                    </div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white leading-snug break-words">
                      {s.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>أ/ {s.teacherName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                        {formatArabicDate(s.scheduledAt)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{s.durationMinutes} د</span>
                    </div>
                  </div>
                  <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                    <Link
                      to="/live"
                      className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:underline whitespace-nowrap"
                    >
                      عرض التفاصيل
                    </Link>
                    <button
                      type="button"
                      onClick={() => void loginWithGoogle()}
                      className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      سجّل الدخول للانضمام
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Subjects Grid */}
      {activeSubjectNames.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">المواد الدراسية</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                اختر المادة للوصول المباشر لكتبها وملازمها وامتحاناتها
              </p>
            </div>
            <Link to="/library" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
              عرض الكل
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {activeSubjectNames.map((sub) => (
              <div
                key={sub}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 flex items-center justify-between gap-4 hover:border-[#0B57D0] transition-colors"
              >
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">{sub}</h3>
                  <div className="mt-1 flex items-center gap-3 text-xs font-semibold">
                    <Link
                      to={`/library?subject=${encodeURIComponent(sub)}`}
                      onClick={() => setSelectedSubject(sub)}
                      className="text-[#0B57D0] dark:text-blue-400 hover:underline"
                    >
                      المناهج والملازم
                    </Link>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                    <Link
                      to={`/exams?subject=${encodeURIComponent(sub)}`}
                      onClick={() => setSelectedSubject(sub)}
                      className="text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:underline"
                    >
                      الامتحانات
                    </Link>
                  </div>
                </div>
                <ArrowLeft className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Library 4-Section Grid */}
      <section className="space-y-4">
        <div className="flex items-end justify-between gap-4">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">المناهج والملازم</h2>
          <Link to="/library" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
            عرض الكل
          </Link>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {LIBRARY_CATEGORIES.map((cat) => (
            <Link
              key={cat.id}
              to={`/library/${cat.id}`}
              className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-3 hover:border-[#0B57D0] transition-colors"
            >
              <div className="space-y-1.5">
                <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors">
                  {cat.label}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{cat.description}</p>
              </div>
              <span className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400">فتح القسم</span>
            </Link>
          ))}
        </div>
      </section>

      {/* Exams 5-Type Grid */}
      <section className="space-y-4">
        <div className="flex items-end justify-between gap-4">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">الامتحانات الإلكترونية</h2>
          <Link to="/exams" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
            كل الامتحانات
          </Link>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
          {EXAM_TYPES.map((type, idx) => (
            <Link
              key={type.id}
              to={`/exams?type=${type.id}`}
              className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2 hover:border-[#0B57D0] transition-colors"
            >
              <div className="text-xs font-mono tabular-nums text-slate-400">0{idx + 1}</div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400">
                {type.label}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{type.description}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Featured Teachers & Print Libraries Showcase (Guests only) */}
      {!user && (publicTeachers.length > 0 || guestLibraries.length > 0) && (
        <section className="space-y-8">
          {publicTeachers.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-bold text-slate-900 dark:text-white">نخبة المعلمين</h2>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    تعرّف على معلمي المنصة وتصفّح ملازمهم وامتحاناتهم
                  </p>
                </div>
                <Link to="/teachers" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
                  كل المعلمين
                </Link>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {publicTeachers.slice(0, 4).map((t) => (
                  <Link
                    key={t.uid}
                    to={`/teachers/${t.uid}`}
                    className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-3 hover:border-[#0B57D0] transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 truncate">
                        {t.displayName}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {t.specialty?.trim() || (t.allowedSubjects && t.allowedSubjects.length > 0 ? t.allowedSubjects.join(' · ') : 'معلم معتمد')}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400">عرض الصفحة</span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {guestLibraries.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-bold text-slate-900 dark:text-white">مكتبات الطباعة المعتمدة</h2>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    اطبع ملازمك من أقرب مكتبة وتابع جاهزية طلبك بسهولة
                  </p>
                </div>
                <Link to="/print" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
                  مركز الطباعة
                </Link>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {guestLibraries.slice(0, 4).map((lib) => (
                  <Link
                    key={lib.libraryUid}
                    to={`/print/${lib.libraryUid}`}
                    className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-3 hover:border-[#0B57D0] transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 truncate">
                        {lib.libraryName}
                      </h3>
                      {(lib.address || lib.workingHours) && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed line-clamp-2">
                          {[lib.address, lib.workingHours].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400">إرسال طلب طباعة</span>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3-Step Onboarding Guide per Role (Guests only) */}
      {!user && (
        <section className="space-y-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">كيف تبدأ حسب دورك؟</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              ثلاث خطوات واضحة للطالب والمعلم ومكتبة الطباعة
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {ONBOARDING_STEPS.map((group) => (
              <div
                key={group.title}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5"
              >
                <div className="space-y-3">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{group.title}</h3>
                  <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside leading-relaxed">
                    {group.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>
                <Link
                  to={group.cta.to}
                  className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline self-start whitespace-nowrap"
                >
                  {group.cta.label}
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* FAQs Accordion (Guests only) */}
      {!user && (
        <section className="space-y-4">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">الأسئلة الشائعة</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                إجابات مختصرة عن أكثر ما يسأل عنه الطلاب وأولياء الأمور والمعلمون
              </p>
            </div>
            <Link to="/services" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
              كل الخدمات
            </Link>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
            {PUBLIC_FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    aria-expanded={isOpen}
                    className="w-full px-5 py-4 flex items-center justify-between gap-4 text-right text-sm font-bold text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
};
