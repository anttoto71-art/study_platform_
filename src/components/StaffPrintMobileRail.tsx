import React, {useEffect, useState} from 'react';
import {Link, useLocation} from 'react-router-dom';
import {
  AlertCircle,
  Bell,
  BookMarked,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Database,
  FileBarChart,
  GraduationCap,
  LayoutDashboard,
  MessageSquare,
  Printer,
  Radio,
  Settings,
  Shield,
  Sparkles,
  Users,
  Video,
} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {ADMIN_ROLE_LABELS} from '../types';

interface RailLinkItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  active?: boolean;
}

export const StaffPrintMobileRail: React.FC = () => {
  const {isAdmin, isTeacher, isLibrarian, isStaff, adminRole, adminMember} = useApp();
  const {pathname} = useLocation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Hide on /admin (which renders its own live interactive rail with badges & search),
  // and on focused/sensitive views: active exam runner (/exams/:id) & live class room (/live)
  const isHiddenRoute =
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    /^\/exams\/[^/]+/.test(pathname) ||
    pathname === '/live' ||
    pathname.startsWith('/live/');

  if (!isStaff || isHiddenRoute) return null;

  const isPrintRoute = pathname === '/print' || pathname.startsWith('/print/');
  const isLibraryRoute = pathname === '/library' || pathname.startsWith('/library/');
  const isExamsRoute = pathname === '/exams';
  const panelTitle = isTeacher ? 'لوحة المعلم' : isLibrarian ? 'لوحة المطبعة والمنتجات' : 'لوحة الإدارة';

  const items: RailLinkItem[] = isAdmin
    ? [
        {to: '/admin?tab=overview', label: 'ملخص المنصة', icon: <LayoutDashboard className="w-4 h-4" />},
        {to: '/admin?tab=students', label: 'الطلاب', icon: <Users className="w-4 h-4" />},
        {to: '/admin?tab=my_students', label: 'طلاب المعلمين', icon: <Users className="w-4 h-4" />},
        {to: '/admin?tab=teachers_libraries', label: 'المعلمون والمكتبات', icon: <GraduationCap className="w-4 h-4" />},
        {to: '/admin?tab=support', label: 'طلبات الدعم والبلاغات', icon: <MessageSquare className="w-4 h-4" />},
        {to: '/admin?tab=subjects', label: 'المواد الدراسية', icon: <BookMarked className="w-4 h-4" />},
        {to: '/admin?tab=content', label: 'المناهج والملازم', icon: <BookOpen className="w-4 h-4" />, active: isLibraryRoute},
        {to: '/admin?tab=exams', label: 'الامتحانات', icon: <FileBarChart className="w-4 h-4" />, active: isExamsRoute},
        {to: '/admin?tab=question_bank', label: 'بنك الأسئلة', icon: <Database className="w-4 h-4" />},
        {to: '/admin?tab=results', label: 'النتائج والتصحيح', icon: <ClipboardList className="w-4 h-4" />},
        {to: '/admin?tab=monitor', label: 'مراقبة المؤقت', icon: <Radio className="w-4 h-4" />},
        {to: '/admin?tab=live', label: 'الحصص المباشرة', icon: <Video className="w-4 h-4" />},
        {to: '/admin?tab=print', label: 'طلبات الطباعة والمنتجات', icon: <Printer className="w-4 h-4" />, active: isPrintRoute},
        {to: '/admin?tab=notifications', label: 'الإشعارات', icon: <Bell className="w-4 h-4" />},
        {to: '/admin?tab=ai', label: 'الذكاء الاصطناعي', icon: <Sparkles className="w-4 h-4" />},
        {to: '/admin?tab=alerts', label: 'التنبيهات والتدقيق', icon: <AlertCircle className="w-4 h-4" />},
        {to: '/admin?tab=admins', label: 'الفريق والصلاحيات', icon: <Shield className="w-4 h-4" />},
        {to: '/admin?tab=settings', label: 'الإعدادات', icon: <Settings className="w-4 h-4" />},
      ]
    : isTeacher
      ? [
          {to: '/admin?tab=teacher_home', label: 'ملخصي', icon: <LayoutDashboard className="w-4 h-4" />},
          {to: '/admin?tab=my_students', label: 'طلابي', icon: <Users className="w-4 h-4" />},
          {to: '/admin?tab=exams', label: 'امتحاناتي', icon: <FileBarChart className="w-4 h-4" />, active: isExamsRoute},
          {to: '/admin?tab=question_bank', label: 'بنك الأسئلة', icon: <Database className="w-4 h-4" />},
          {to: '/admin?tab=content', label: 'ملفاتي وملازمي', icon: <BookOpen className="w-4 h-4" />, active: isLibraryRoute},
          {to: '/admin?tab=results', label: 'نتائج طلابي', icon: <ClipboardList className="w-4 h-4" />},
          ...(adminMember?.canLive !== false
            ? [{to: '/admin?tab=live', label: 'حصصي المباشرة', icon: <Video className="w-4 h-4" />}]
            : []),
          {to: '/admin?tab=support', label: 'بلاغات الأسئلة', icon: <MessageSquare className="w-4 h-4" />},
          {to: '/print', label: 'الطباعة والمكتبات', icon: <Printer className="w-4 h-4" />, active: isPrintRoute},
        ]
      : [
          {to: '/admin?tab=print', label: 'إدارة الطلبات والمنتجات', icon: <LayoutDashboard className="w-4 h-4" />},
          {to: '/print', label: 'صفحة المكتبات والطباعة', icon: <Printer className="w-4 h-4" />, active: isPrintRoute},
        ];

  return (
    <>
      <aside
        aria-label="شريط أقسام لوحة الإدارة"
        className="fixed left-0 top-14 sm:top-16 bottom-[var(--mobile-nav-bottom-offset,0px)] w-11 z-[35] md:hidden bg-white/15 dark:bg-slate-900/15 flex flex-col items-center py-2 gap-1.5 pointer-events-none"
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          aria-label="توسيع قائمة الأقسام"
          title="عرض أسماء الأقسام"
          className="pointer-events-auto w-9 h-9 rounded-lg bg-white/80 dark:bg-slate-900/80 backdrop-blur-sm text-slate-800 dark:text-slate-100 ring-1 ring-slate-300/70 dark:ring-slate-700/70 shadow-sm hover:bg-blue-50 hover:text-[#0B57D0] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <nav className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden flex flex-col items-center gap-1.5 px-1.5 py-0.5 pointer-events-auto">
          {items.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              title={item.label}
              aria-label={item.label}
              aria-current={item.active ? 'page' : undefined}
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 backdrop-blur-sm shadow-sm transition-colors ${
                item.active
                  ? 'bg-blue-50/90 text-[#0B57D0] dark:bg-blue-950/85 dark:text-blue-300 ring-1 ring-[#0B57D0]/45'
                  : 'bg-white/75 dark:bg-slate-900/75 text-slate-700 dark:text-slate-200 ring-1 ring-slate-200/75 dark:ring-slate-700/70 hover:bg-white/95 dark:hover:bg-slate-800/95'
              }`}
            >
              {item.icon}
            </Link>
          ))}
        </nav>
      </aside>

      {open && (
        <>
          <div
            onClick={() => setOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[1px] md:hidden"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="قائمة أقسام لوحة الإدارة"
            className="fixed inset-y-0 left-0 z-50 w-64 max-w-[82vw] md:hidden bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/70 dark:border-slate-800/70 shrink-0">
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{panelTitle}</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  الدور: {adminRole ? ADMIN_ROLE_LABELS[adminRole] : 'مستخدم'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="طي القائمة إلى أيقونات فقط"
                title="رجوع للأيقونات"
                className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-blue-50 hover:text-[#0B57D0] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>

            <nav className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-1">
              {items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setOpen(false)}
                  className={`flex items-center gap-2 rounded-lg px-3 py-2 min-h-[38px] text-xs font-semibold transition-colors ${
                    item.active
                      ? 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-400 font-bold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/80'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </Link>
              ))}
            </nav>
          </div>
        </>
      )}
    </>
  );
};
