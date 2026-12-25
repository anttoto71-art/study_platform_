import React, {useMemo} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowLeft,
  BellRing,
  BookOpen,
  ClipboardList,
  FileBarChart,
  Flag,
  Printer,
  Users,
  Video,
} from 'lucide-react';
import {
  getExamTypeLabel,
  getGradeShort,
  type AdminMember,
  type Exam,
  type ExamAttempt,
  type LibraryItem,
  type LiveSession,
  type QuestionReport,
} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {SuggestionsPanel, type SuggestionItem} from './SuggestionsPanel';

export type TeacherTabTarget = 'my_students' | 'exams' | 'content' | 'results' | 'live' | 'support';

interface TeacherWorkspaceHomeProps {
  displayName: string;
  adminMember: AdminMember | null;
  exams: Exam[];
  libraryItems: LibraryItem[];
  pendingAttempts: ExamAttempt[];
  openQuestionReports: QuestionReport[];
  pendingEnrollmentsCount?: number;
  liveSessions?: LiveSession[];
  onNavigateTab?: (tab: TeacherTabTarget) => void;
  showPanelShortcut?: boolean;
  hideHeader?: boolean;
  loading?: boolean;
}

export const TeacherWorkspaceHome: React.FC<TeacherWorkspaceHomeProps> = ({
  displayName,
  adminMember,
  exams,
  libraryItems,
  pendingAttempts,
  openQuestionReports,
  pendingEnrollmentsCount = 0,
  liveSessions = [],
  onNavigateTab,
  showPanelShortcut = false,
  hideHeader = false,
  loading = false,
}) => {
  const canLive = adminMember?.canLive !== false;
  const requireApproval = adminMember?.requireApproval === true;

  const metaParts = useMemo(() => {
    const parts: string[] = [];
    if (adminMember?.specialty) parts.push(adminMember.specialty);
    if (adminMember?.allowedSubjects && adminMember.allowedSubjects.length > 0) {
      parts.push(adminMember.allowedSubjects.join('، '));
    }
    if (adminMember?.allowedGrades && adminMember.allowedGrades.length > 0) {
      parts.push(
        adminMember.allowedGrades.length >= 6
          ? 'كل الصفوف'
          : adminMember.allowedGrades.map((g) => getGradeShort(g)).join(' · '),
      );
    }
    parts.push(requireApproval ? 'النشر بعد مراجعة الإدارة' : 'نشر مباشر للطلاب');
    return parts;
  }, [adminMember, requireApproval]);

  const publishedExamsCount = useMemo(
    () => exams.filter((e) => e.isPublished).length,
    [exams],
  );

  const upcomingSessions = useMemo(
    () =>
      liveSessions
        .filter((s) => s.status === 'live' || s.status === 'scheduled')
        .slice(0, 3),
    [liveSessions],
  );

  const recentExams = useMemo(() => exams.slice(0, 5), [exams]);
  const recentFiles = useMemo(() => libraryItems.slice(0, 5), [libraryItems]);
  const totalTasks = pendingAttempts.length + openQuestionReports.length + pendingEnrollmentsCount;

  const teacherSuggestions = useMemo<SuggestionItem[]>(() => {
    const items: SuggestionItem[] = [];
    const navOrLink = (tab: TeacherTabTarget) =>
      onNavigateTab ? {onClick: () => onNavigateTab(tab)} : {to: `/admin?tab=${tab}`};

    if (pendingEnrollmentsCount > 0) {
      items.push({
        id: 'pending-enrollments',
        title: `لديك ${pendingEnrollmentsCount} طلب انضمام جديد`,
        description: 'طلاب بانتظار موافقتك للوصول إلى ملازمك وامتحاناتك الخاصة.',
        ctaLabel: 'مراجعة الطلبات',
        tone: 'amber',
        ...navOrLink('my_students'),
      });
    }
    if (pendingAttempts.length > 0) {
      items.push({
        id: 'grade-attempts',
        title: `صحّح ${pendingAttempts.length} إجابة معلّقة`,
        description: 'يوجد طلاب بانتظار مراجعة درجاتهم في الأسئلة المقالية.',
        ctaLabel: 'مراجعة النتائج',
        tone: 'amber',
        ...navOrLink('results'),
      });
    }
    if (openQuestionReports.length > 0) {
      items.push({
        id: 'open-reports',
        title: `راجع ${openQuestionReports.length} بلاغ سؤال`,
        description: 'أرسل الطلاب ملاحظات على أسئلة تحتاج فحصًا وتأكيدًا.',
        ctaLabel: 'فتح البلاغات',
        tone: 'amber',
        ...navOrLink('support'),
      });
    }
    const draftExamsCount = exams.filter((e) => !e.isPublished).length;
    if (draftExamsCount > 0) {
      items.push({
        id: 'draft-exams',
        title: `لديك ${draftExamsCount} امتحان غير منشور`,
        description: 'انشر مسودات الامتحانات الجاهزة لتظهر فورًا لطلاب صفك.',
        ctaLabel: 'إدارة الامتحانات',
        tone: 'primary',
        ...navOrLink('exams'),
      });
    }
    if (libraryItems.length === 0) {
      items.push({
        id: 'first-file',
        title: 'ارفع أول ملزمة أو ملخص',
        description: 'إضافة ملازمك تجعل صفحتك في دليل المعلمين أغنى وأكثر فائدة للطلاب.',
        ctaLabel: 'رفع ملف الآن',
        tone: 'primary',
        ...navOrLink('content'),
      });
    }
    if (canLive && upcomingSessions.length > 0) {
      const liveNow = upcomingSessions.find((s) => s.status === 'live');
      items.push({
        id: 'live-sessions',
        title: liveNow ? `حصة جارية: ${liveNow.title}` : `لديك ${upcomingSessions.length} حصة مجدولة`,
        description: liveNow
          ? 'يمكنك العودة للبث أو إنهاء الحصة مباشرة عند الانتهاء.'
          : 'تأكد من موعد البث القادم أو ابدأ الحصة في وقتها المحدد.',
        ctaLabel: 'إدارة الحصص',
        tone: liveNow ? 'amber' : 'primary',
        ...navOrLink('live'),
      });
    }
    if (items.length < 3 && exams.length === 0) {
      items.push({
        id: 'first-exam',
        title: 'أنشئ أول امتحان إلكتروني',
        description: 'اختبارات الدروس القصيرة تساعد الطلاب على متابعة مستواهم معك.',
        ctaLabel: 'إنشاء امتحان',
        tone: 'emerald',
        ...navOrLink('exams'),
      });
    }
    if (items.length < 3) {
      items.push({
        id: 'print-notes',
        title: 'اطبع ملازمك عبر مكتبات المنصة',
        description: 'ارفع نسختك للمكتبات المعتمدة وتابع حالة الطلب من مكان واحد.',
        ctaLabel: 'عرض المكتبات',
        to: '/print',
        tone: 'emerald',
      });
    }
    return items.slice(0, 3);
  }, [
    pendingEnrollmentsCount,
    pendingAttempts.length,
    openQuestionReports.length,
    exams,
    libraryItems.length,
    canLive,
    upcomingSessions,
    onNavigateTab,
  ]);

  const renderTabAction = (
    tab: TeacherTabTarget,
    label: string,
    sublabel: string,
    icon: React.ReactNode,
    count?: number,
  ) => {
    const content = (
      <>
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200">
            {icon}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{label}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{sublabel}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {count !== undefined && count > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 px-2 py-0.5 text-[11px] font-extrabold font-mono tabular-nums text-amber-800 dark:text-amber-300">
              {tab === 'my_students' && (
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
              )}
              {count}
            </span>
          )}
          <ArrowLeft className="w-4 h-4 text-slate-400 group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors" />
        </div>
      </>
    );

    const cls =
      'group w-full flex items-center justify-between gap-3 py-3.5 text-right hover:bg-slate-50/80 dark:hover:bg-slate-800/40 px-2 -mx-2 rounded-lg transition-colors cursor-pointer';

    if (onNavigateTab) {
      return (
        <button key={tab} type="button" onClick={() => onNavigateTab(tab)} className={cls}>
          {content}
        </button>
      );
    }

    return (
      <Link key={tab} to={`/admin?tab=${tab}`} className={cls}>
        {content}
      </Link>
    );
  };

  return (
    <div className="space-y-8">
      {/* Header Row */}
      {!hideHeader && (
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
          <div className="space-y-1.5 min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              أهلًا، {displayName || 'المعلم'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {metaParts.join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {onNavigateTab ? (
              <button
                type="button"
                onClick={() => onNavigateTab('exams')}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileBarChart className="w-4 h-4" />
                إدارة امتحاناتي
              </button>
            ) : (
              <Link
                to="/admin?tab=exams"
                className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0"
              >
                <FileBarChart className="w-4 h-4" />
                إنشاء أو إدارة امتحان
              </Link>
            )}
            {showPanelShortcut && (
              <Link
                to="/admin"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                فتح لوحة المعلم
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Urgent Pending Join Requests Banner */}
      {!loading && pendingEnrollmentsCount > 0 && (
        <div className="rounded-2xl sm:rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 p-3.5 sm:px-4 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500 text-white">
              <BellRing className="w-4 h-4" />
              <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-80" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500" />
              </span>
            </span>
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-amber-950 dark:text-amber-100">
                لديك {pendingEnrollmentsCount} طلب انضمام معلّق من الطلاب
              </div>
              <div className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                يرجى مراجعة الطلبات والموافقة أو الرفض ليتمكن الطلاب المقبولون من رؤية محتواك الخاص.
              </div>
            </div>
          </div>
          {onNavigateTab ? (
            <button
              type="button"
              onClick={() => onNavigateTab('my_students')}
              className="inline-flex min-h-[40px] w-full sm:w-auto items-center justify-center rounded-xl sm:rounded-lg bg-amber-600 hover:bg-amber-700 px-4 py-2 text-xs font-bold text-white cursor-pointer shrink-0"
            >
              مراجعة الطلبات الآن
            </button>
          ) : (
            <Link
              to="/admin?tab=my_students"
              className="inline-flex min-h-[40px] w-full sm:w-auto items-center justify-center rounded-xl sm:rounded-lg bg-amber-600 hover:bg-amber-700 px-4 py-2 text-xs font-bold text-white shrink-0"
            >
              مراجعة الطلبات الآن
            </Link>
          )}
        </div>
      )}

      {/* 4-Column Flat KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="space-y-1 min-w-0">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">امتحاناتي</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {loading ? '—' : exams.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {publishedExamsCount} منشور للطلاب
          </div>
        </div>

        <div className="space-y-1 min-w-0">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">ملفاتي وملازمي</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {loading ? '—' : libraryItems.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            كتب ومذكرات وملخصات
          </div>
        </div>

        <div className="space-y-1 min-w-0">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">بانتظار التصحيح</div>
          <div
            className={`text-2xl sm:text-3xl font-bold font-mono tabular-nums ${
              pendingAttempts.length > 0
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {loading ? '—' : pendingAttempts.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {pendingAttempts.length > 0 ? 'محاولة تحتاج مراجعة' : 'كل المحاولات مصححة'}
          </div>
        </div>

        <div className="space-y-1 min-w-0">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">بلاغات الأسئلة</div>
          <div
            className={`text-2xl sm:text-3xl font-bold font-mono tabular-nums ${
              openQuestionReports.length > 0
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {loading ? '—' : openQuestionReports.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {openQuestionReports.length > 0 ? 'بلاغ مفتوح من الطلاب' : 'لا توجد بلاغات مفتوحة'}
          </div>
        </div>
      </section>

      {/* Personalized Teacher Suggestions */}
      {!loading && (
        <SuggestionsPanel
          title="اقتراحات لك"
          subtitle="أولويات مقترحة بناءً على امتحاناتك وملازمك وتصحيح إجابات طلابك."
          items={teacherSuggestions}
        />
      )}

      {/* Main 2-Column Workspace */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-stretch">
        {/* Right / Primary: Pending Actions */}
        <div className="lg:col-span-7 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col gap-4 sm:gap-5 min-w-0">
          <div className="flex items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">مهام تحتاج متابعة</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {totalTasks > 0
                  ? [
                      pendingEnrollmentsCount > 0 ? `${pendingEnrollmentsCount} طلب انضمام` : '',
                      `${pendingAttempts.length} تصحيح`,
                      `${openQuestionReports.length} بلاغ سؤال`,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'كل مهامك الحالية مكتملة'}
              </p>
            </div>
            {onNavigateTab ? (
              <button
                type="button"
                onClick={() => onNavigateTab(pendingAttempts.length > 0 ? 'results' : 'support')}
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                عرض الكل
              </button>
            ) : (
              <Link
                to={`/admin?tab=${pendingAttempts.length > 0 ? 'results' : 'support'}`}
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                عرض الكل
              </Link>
            )}
          </div>

          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ))}
            </div>
          ) : totalTasks === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 gap-2">
              <ClipboardList className="w-7 h-7 text-slate-400" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                لا توجد إجابات معلّقة أو بلاغات جديدة
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                عندما يسلّم الطلاب إجابات مقالية أو يرسلون بلاغًا عن سؤال، ستظهر هنا مباشرة لتراجعها بسرعة.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {pendingAttempts.slice(0, 4).map((att) => {
                const rowContent = (
                  <>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {att.examTitle}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {att.studentName} · {att.subject} · {formatArabicDate(att.submittedAt)}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap shrink-0">
                      مراجعة التصحيح
                    </span>
                  </>
                );
                return onNavigateTab ? (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => onNavigateTab('results')}
                    className="w-full flex items-center justify-between gap-4 py-3 text-right hover:text-[#0B57D0] transition-colors cursor-pointer"
                  >
                    {rowContent}
                  </button>
                ) : (
                  <Link
                    key={att.id}
                    to="/admin?tab=results"
                    className="flex items-center justify-between gap-4 py-3 hover:text-[#0B57D0] transition-colors"
                  >
                    {rowContent}
                  </Link>
                );
              })}

              {openQuestionReports.slice(0, 3).map((rep) => {
                const rowContent = (
                  <>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        بلاغ في: {rep.examTitle}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {rep.studentName} · {rep.questionPrompt}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-red-700 dark:text-red-400 whitespace-nowrap shrink-0">
                      فتح البلاغ
                    </span>
                  </>
                );
                return onNavigateTab ? (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => onNavigateTab('support')}
                    className="w-full flex items-center justify-between gap-4 py-3 text-right hover:text-[#0B57D0] transition-colors cursor-pointer"
                  >
                    {rowContent}
                  </button>
                ) : (
                  <Link
                    key={rep.id}
                    to="/admin?tab=support"
                    className="flex items-center justify-between gap-4 py-3 hover:text-[#0B57D0] transition-colors"
                  >
                    {rowContent}
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        {/* Left / Secondary: Quick Tools & Live Classes */}
        <div className="lg:col-span-5 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col justify-between gap-5 sm:gap-6 min-w-0">
          <div className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-3">
              أدوات المعلم
            </h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {renderTabAction('my_students', 'طلابي وطلبات الانضمام', 'قبول أو رفض طلبات انضمام الطلاب', <Users className="w-4 h-4" />, pendingEnrollmentsCount)}
              {renderTabAction('content', 'رفع ملف أو ملزمة', 'إضافة مذكرات وملخصات لطلابك', <BookOpen className="w-4 h-4" />)}
              {renderTabAction('results', 'نتائج طلابي', 'متابعة الدرجات ومراجعة المقالي', <ClipboardList className="w-4 h-4" />, pendingAttempts.length)}
              {canLive && renderTabAction('live', 'حصصي المباشرة', 'جدولة وبدء البث المباشر', <Video className="w-4 h-4" />, upcomingSessions.length)}
              {renderTabAction('support', 'بلاغات الأسئلة', 'مراجعة ملاحظات الطلاب', <Flag className="w-4 h-4" />, openQuestionReports.length)}
              <Link
                to="/print"
                className="group w-full flex items-center justify-between gap-3 py-3.5 text-right hover:bg-slate-50/80 dark:hover:bg-slate-800/40 px-2 -mx-2 rounded-lg transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200">
                    <Printer className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">طلبات الطباعة</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">إرسال ملازمك للمكتبة</div>
                  </div>
                </div>
                <ArrowLeft className="w-4 h-4 text-slate-400 group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors shrink-0" />
              </Link>
            </div>
          </div>

          {canLive && upcomingSessions.length > 0 && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="text-xs font-bold text-slate-500 dark:text-slate-400">حصص قادمة / مباشرة الآن</div>
              <div className="space-y-2">
                {upcomingSessions.map((session) => (
                  <Link
                    key={session.id}
                    to="/live"
                    className="flex items-center justify-between gap-3 text-sm hover:text-[#0B57D0] transition-colors"
                  >
                    <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {session.title}
                    </span>
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                      {session.status === 'live' ? 'مباشر الآن' : getGradeShort(session.gradeId || 0)}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Bottom 2-Column Content Lists */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">أحدث امتحاناتي</h2>
            {onNavigateTab ? (
              <button
                type="button"
                onClick={() => onNavigateTab('exams')}
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
              >
                إدارة الكل
              </button>
            ) : (
              <Link
                to="/admin?tab=exams"
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
              >
                إدارة الكل
              </Link>
            )}
          </div>
          {recentExams.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
              لم تُنشئ أي امتحان بعد. ابدأ بإنشاء امتحان جديد أو رفع ملف Word.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentExams.map((ex) => (
                <div key={ex.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{ex.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {ex.subject} · {getGradeShort(ex.gradeId)} · {getExamTypeLabel(ex.examType)}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                      ex.isPublished
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {ex.isPublished ? 'منشور' : 'مسودة'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">أحدث ملفاتي وملازمي</h2>
            {onNavigateTab ? (
              <button
                type="button"
                onClick={() => onNavigateTab('content')}
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
              >
                إدارة الكل
              </button>
            ) : (
              <Link
                to="/admin?tab=content"
                className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
              >
                إدارة الكل
              </Link>
            )}
          </div>
          {recentFiles.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
              لم ترفع أي ملفات أو ملازم بعد. ارفع ملفك الأول لطلابك الآن.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentFiles.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{item.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {item.subject} · {getGradeShort(item.gradeId)}
                    </div>
                  </div>
                  <Link
                    to={`/library/${item.category}`}
                    className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                  >
                    عرض
                  </Link>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
