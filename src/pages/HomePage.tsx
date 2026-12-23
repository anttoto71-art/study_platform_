import React, {useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, BookMarked, BookOpen, ClipboardCheck, FileText, RotateCcw, Trophy} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {collection, getCountFromServer, limit, onSnapshot, orderBy, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  EXAM_TYPES,
  getCategoryLabel,
  getGradeName,
  HERO_IMAGES,
  isSupportedGrade,
  LIBRARY_CATEGORIES,
  type ExamAttempt,
  type LibraryCategory,
} from '../types';
import {useSEO} from '../utils/seo';
import {getBookmarks, getRecentFile} from '../utils/storage';
import {formatArabicDate} from '../utils/arabic';
import {LibraryContactBar} from '../components/LibraryContactBar';
import {TeachersStrip} from '../components/TeachersStrip';

export const HomePage: React.FC = () => {
  const {user, authReady, profile, selectedGradeId, loginWithGoogle, isAdmin, activeSubjectNames, setSelectedSubject} = useApp();
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [mistakesCount, setMistakesCount] = useState(0);
  const [classCount, setClassCount] = useState(0);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [examsTotal, setExamsTotal] = useState(0);

  const studentGradeId = !isAdmin && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;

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

  // Live catalog counts scoped to student's grade when logged in as a student
  useEffect(() => {
    if (!authReady) return;
    const libQuery =
      studentGradeId !== null
        ? query(collection(db, 'libraryItems'), where('gradeId', '==', studentGradeId), limit(200))
        : query(collection(db, 'libraryItems'), limit(200));
    const examQuery = query(collection(db, 'exams'), where('isPublished', '==', true), limit(150));

    const unsubLib = onSnapshot(
      libQuery,
      (snap) => setLibraryTotal(snap.size),
      () => {},
    );
    const unsubExam = onSnapshot(
      examQuery,
      (snap) => {
        if (studentGradeId !== null) {
          setExamsTotal(snap.docs.filter((d) => Number(d.data().gradeId) === studentGradeId).length);
        } else {
          setExamsTotal(snap.size);
        }
      },
      () => {},
    );
    return () => {
      unsubLib();
      unsubExam();
    };
  }, [authReady, studentGradeId]);

  // Live authenticated student progress (skip for admins — admins are never students)
  const userUid = user?.uid ?? null;
  const studentLbGrade = profile?.gradeId ?? selectedGradeId;

  useEffect(() => {
    if (!authReady || !userUid || isAdmin) {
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
        setMistakesCount(snap.size);
      },
      () => {},
    );

    let active = true;
    void getCountFromServer(
      query(collection(db, 'leaderboardEntries'), where('gradeId', '==', studentLbGrade)),
    )
      .then((clsSnap) => {
        if (active) setClassCount(clsSnap.data().count);
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubAtt();
      unsubMis();
    };
  }, [authReady, userUid, isAdmin, studentLbGrade]);

  const avgScore = useMemo(() => {
    if (attempts.length === 0) return 0;
    return Math.round(attempts.reduce((s, a) => s + a.percentage, 0) / attempts.length);
  }, [attempts]);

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

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-12 space-y-12">
      {/* 2-Column Editorial Hero Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
          <div className="space-y-3">
            <p className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400">
              {user && isAdmin
                ? `مرحبًا، ${user.displayName || 'الإدارة'} · إدارة المنصة (كل الصفوف من 4 ابتدائي حتى 3 إعدادي)`
                : user && profile
                  ? `مرحبًا، ${profile.displayName} · ${getGradeName(profile.gradeId)}`
                  : 'من الصف الرابع الابتدائي حتى الثالث الإعدادي'}
            </p>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.2]">
              كل كتبك وملازمك وامتحاناتك الذكية في مكان واحد
            </h1>
            <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
              ذاكر بانتظام من مكتبة مصنفة حسب الصف الدراسي، وحل امتحانات إلكترونية بمؤقت فعلي وتصحيح فوري للموضوعي وتقييم ذكي للأسئلة المقالية.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {user ? (
              <>
                <Link
                  to="/exams"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors"
                >
                  ابدأ امتحانًا الآن
                  <ArrowLeft className="w-4 h-4" />
                </Link>
                <Link
                  to="/library"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-6 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  تصفح المكتبة
                </Link>
              </>
            ) : (
              <>
                <button
                  onClick={() => void loginWithGoogle()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors cursor-pointer"
                >
                  تسجيل الدخول بحساب Google
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <Link
                  to="/library"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-6 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  استعراض المكتبة
                </Link>
              </>
            )}
            {isAdmin && (
              <Link
                to="/admin"
                className="text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 px-2 py-2"
              >
                فتح لوحة الإدارة
              </Link>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 min-h-[260px]">
          <img
            src={HERO_IMAGES.hero}
            alt="مكتب مذاكرة منظم لطلاب منصة المذاكرة"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover lg:h-full"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-slate-950/15 to-transparent flex flex-col justify-end p-6 text-white">
            <p className="text-sm font-semibold">حفظ تلقائي للمسودات · مؤقت سيرفر · علامة مائية للحماية</p>
            <p className="mt-1 text-xs text-slate-200">جاهز على الموبايل والحاسوب ويدعم التثبيت كتطبيق PWA</p>
          </div>
        </div>
      </section>

      {/* Full-width 4-column Summary Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 border-y border-slate-200 dark:border-slate-800 py-6">
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">ملفات المكتبة المتاحة</div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums">{libraryTotal}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {studentGradeId !== null ? `مخصص لـ ${getGradeName(studentGradeId)}` : '4 أقسام · 6 صفوف دراسية'}
          </div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">الامتحانات المنشورة</div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums">{examsTotal}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {studentGradeId !== null ? `امتحانات ${getGradeName(studentGradeId)}` : 'موضوعي + مقالي ذكي'}
          </div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {isAdmin ? 'نطاق الصلاحية' : 'متوسط درجاتك'}
          </div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {isAdmin ? 'كل الصفوف' : user && attempts.length > 0 ? `${avgScore}%` : '—'}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {isAdmin
              ? 'رفع وإدارة كل الأقسام'
              : user
                ? `${attempts.length} محاولة مكتملة`
                : 'سجّل الدخول لمتابعة مستواك'}
          </div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {isAdmin ? 'الصفوف المدعومة' : 'مجتمع صفّك الدراسي'}
          </div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {user && !isAdmin ? classCount : '6'}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {user && !isAdmin ? `${getGradeName(profile?.gradeId ?? selectedGradeId)}` : 'من 4 ابتدائي حتى 3 إعدادي'}
          </div>
        </div>
      </section>

      {/* Contextual Action Banners: Resume Last File & Mistake Trainer */}
      {(recentFile || mistakesCount > 0) && (
        <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {recentFile && (
            <Link
              to={`/library/${recentFile.category}`}
              className="group flex items-start justify-between gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 hover:border-[#0B57D0] transition-colors"
            >
              <div className="space-y-1.5 min-w-0">
                <div className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400">كمّل من آخر ملف</div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">{recentFile.title}</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {getCategoryLabel(recentFile.category as LibraryCategory)} · {getGradeName(recentFile.gradeId)}
                </p>
              </div>
              <BookOpen className="w-5 h-5 text-slate-400 group-hover:text-[#0B57D0] shrink-0 mt-1" />
            </Link>
          )}
          {mistakesCount > 0 && (
            <Link
              to="/practice"
              className="group flex items-start justify-between gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 hover:border-amber-600 transition-colors"
            >
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-400">تدريب ذكي مخصص</div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white tabular-nums">
                  تدرّب على أخطائك ({mistakesCount} سؤال)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  تدريب سريع بدون التأثير على درجاتك الرسمية أو لوحة الشرف
                </p>
              </div>
              <RotateCcw className="w-5 h-5 text-amber-600 shrink-0 mt-1" />
            </Link>
          )}
        </section>
      )}

      {/* Dynamic Subjects Grid */}
      {activeSubjectNames.length > 0 && (
        <section className="space-y-5">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">المواد الدراسية</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                اختر مادتك لتظهر لك فقط كتبها وملازمها وامتحاناتها بشكل منفصل ومنظّم
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedSubject('all')}
              className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              عرض كل المواد
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {activeSubjectNames.map((sub) => (
              <div
                key={sub}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5 hover:border-[#0B57D0] transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-[#0B57D0] dark:text-blue-400 flex items-center justify-center shrink-0">
                    <BookMarked className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white truncate">{sub}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">كتب وملازم وملخصات وامتحانات {sub}</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <Link
                    to={`/library?subject=${encodeURIComponent(sub)}`}
                    onClick={() => setSelectedSubject(sub)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] px-3 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] transition-colors"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    المكتبة
                  </Link>
                  <Link
                    to={`/exams?subject=${encodeURIComponent(sub)}`}
                    onClick={() => setSelectedSubject(sub)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    الامتحانات
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Library 4-Section Grid */}
      <section className="space-y-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">المكتبة الدراسية</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              ملفات مرتّبة ترتيبًا طبيعيًا مع بحث فوري وعلامة «شُوهد» لكل ملف {bookmarksCount > 0 ? `· ${bookmarksCount} محفوظ محليًا` : ''}
            </p>
          </div>
          <Link to="/library" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
            عرض الكل
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {LIBRARY_CATEGORIES.map((cat) => (
            <Link
              key={cat.id}
              to={`/library/${cat.id}`}
              className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-4 hover:border-[#0B57D0] transition-colors"
            >
              <div className="space-y-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors">
                  {cat.label}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{cat.description}</p>
              </div>
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400 group-hover:text-[#0B57D0]">
                <span>فتح القسم</span>
                <FileText className="w-4 h-4" />
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Exams 4-Type Grid */}
      <section className="space-y-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">الامتحانات الإلكترونية</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              صح/خطأ، اختيار من متعدد، ترتيب، ومقالي مع دعم الإدخال الصوتي على الموبايل
            </p>
          </div>
          <Link to="/exams" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0">
            كل الامتحانات
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {EXAM_TYPES.map((type, idx) => (
            <Link
              key={type.id}
              to={`/exams?type=${type.id}`}
              className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3 hover:border-[#0B57D0] transition-colors"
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

      {/* Public Teachers Specializations & Library Contact / Print Center */}
      <TeachersStrip />
      <LibraryContactBar showPrintCta />

      {/* Student Performance Chart & Quick Links (students only) */}
      {user && !isAdmin && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">تطور الدرجات</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {weakestSubject ? `أضعف نقطة للمراجعة: ${weakestSubject.name} (${weakestSubject.avg}%)` : 'أداءك في آخر الامتحانات'}
                </p>
              </div>
              <Link to="/results" className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline">
                كل النتائج
              </Link>
            </div>

            {chartData.length > 0 ? (
              <div className="h-60 w-full" dir="ltr">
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
              <div className="h-52 flex flex-col items-center justify-center text-center gap-3 text-slate-500 dark:text-slate-400">
                <ClipboardCheck className="w-8 h-8 opacity-60" />
                <p className="text-sm">لم تقم بحل أي امتحان بعد. ابدأ الآن لمتابعة منحنى تطورك.</p>
                <Link to="/exams" className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline">
                  استعرض الامتحانات المتاحة
                </Link>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">آخر المحاولات</h2>
                <Trophy className="w-4 h-4 text-slate-400" />
              </div>
              {attempts.slice(0, 4).length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {attempts.slice(0, 4).map((a) => (
                    <Link
                      key={a.id}
                      to={`/results/${a.id}`}
                      className="flex items-center justify-between gap-3 py-3 hover:text-[#0B57D0] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{a.examTitle}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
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
                <p className="text-sm text-slate-500 dark:text-slate-400">ستظهر هنا أحدث نتائجك وتفاصيل التصحيح.</p>
              )}
            </div>

            <Link
              to="/leaderboard"
              className="w-full text-center rounded-lg border border-slate-200 dark:border-slate-700 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              عرض ترتيب صفك في لوحة الشرف
            </Link>
          </div>
        </section>
      )}
    </main>
  );
};
