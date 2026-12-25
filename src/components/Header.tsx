import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {Link, useLocation} from 'react-router-dom';
import {
  Award,
  Bell,
  ChevronDown,
  FileBarChart,
  GraduationCap,
  HelpCircle,
  LogOut,
  Menu,
  Moon,
  Phone,
  Printer,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sun,
  User,
  X,
} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {useSectionUpdates} from '../contexts/SectionUpdatesContext';
import {formatCallDuration, useVoiceCall} from '../contexts/VoiceCallContext';
import {ADMIN_ROLE_LABELS} from '../types';
import {UserAvatar} from './UserAvatar';
import {NavIcon, NavIconKey} from './NavIcons';

interface NavLinkItem {
  to: string;
  label: string;
  title?: string;
  iconKey: NavIconKey;
  match?: (pathname: string, search: string) => boolean;
}

const CORE_DESKTOP_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية', iconKey: 'home'},
  {to: '/library', label: 'المذاكرة', title: 'المناهج والملازم', iconKey: 'library'},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams'},
  {to: '/live', label: 'الحصص', title: 'الحصص المباشرة', iconKey: 'live'},
  {to: '/print', label: 'الطباعة', title: 'مركز الطباعة والمكتبات', iconKey: 'print'},
];

const MOBILE_PRIMARY_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية', iconKey: 'home'},
  {to: '/library', label: 'المذاكرة', title: 'المناهج والملازم', iconKey: 'library'},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams'},
  {to: '/live', label: 'الحصص', title: 'الحصص المباشرة', iconKey: 'live'},
];

const LIBRARIAN_NAV_LINKS: NavLinkItem[] = [
  {
    to: '/admin?tab=print&section=orders',
    label: 'الطلبات',
    iconKey: 'orders',
    match: (p, s) => {
      if (!p.startsWith('/admin')) return false;
      const sp = new URLSearchParams(s);
      const sec = sp.get('section');
      return !sec || sec === 'orders';
    },
  },
  {
    to: '/admin?tab=print&section=products',
    label: 'المنتجات',
    iconKey: 'products',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'products',
  },
  {
    to: '/admin?tab=print&section=info',
    label: 'بيانات المكتبة',
    iconKey: 'print',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'info',
  },
];

export const Header: React.FC = () => {
  const {
    user,
    authReady,
    profileReady,
    cachedUiHint,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isLibrarian,
    isStaff,
    staffRequest,
    adminRole,
    adminMember,
    adminDisplayName,
    adminPhotoURL,
    unreadCount,
    theme,
    toggleTheme,
    loginWithGoogle,
    logout,
  } = useApp();
  const location = useLocation();
  const {counts: updateCounts, hasLiveNow} = useSectionUpdates();
  const {phase: callPhase, elapsedSeconds: callElapsed, openCallHub, setMinimized: setCallMinimized} = useVoiceCall();
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const getBadgeForLink = (to: string): {count: number; live: boolean} => {
    if (isLibrarian) return {count: 0, live: false};
    if (to === '/') return {count: updateCounts.home, live: false};
    if (to.startsWith('/library')) return {count: updateCounts.library, live: false};
    if (to.startsWith('/exams')) return {count: updateCounts.exams, live: false};
    if (to.startsWith('/live')) return {count: updateCounts.live, live: hasLiveNow};
    if (to.startsWith('/print')) return {count: updateCounts.print, live: false};
    return {count: 0, live: false};
  };

  const renderBadgePill = (count: number, live: boolean, className = '') => {
    if (count <= 0) return null;
    return (
      <span
        className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold font-mono tabular-nums text-white leading-none ${
          live ? 'bg-red-600 animate-pulse' : 'bg-rose-600'
        } ${className}`}
      >
        {count > 99 ? '99+' : count}
      </span>
    );
  };

  const isInsideExamRunner = /^\/exams\/[^/]+/.test(location.pathname);

  useEffect(() => {
    setMenuOpen(false);
    setMoreOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  const isLinkActive = (item: NavLinkItem) => {
    if (item.match) return item.match(location.pathname, location.search);
    return item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to);
  };
  const isActive = (path: string) =>
    path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);

  const effectiveIsStaff = authReady ? isStaff : Boolean(cachedUiHint?.isAdmin);
  const panelLabel = isTeacher ? 'لوحة المعلم' : isLibrarian ? 'لوحة المطبعة' : 'لوحة الإدارة';
  const roleHeaderLabel = (() => {
    if (isFullAdmin) return 'حساب إدارة المنصة';
    if (isAdmin) return 'حساب مشرف (عرض فقط)';
    if (adminRole) return `حساب ${ADMIN_ROLE_LABELS[adminRole]}`;
    return 'حساب فريق المنصة';
  })();

  const isPendingStaff = Boolean(
    user && !isStaff && staffRequest && (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );

  const desktopLinks = (() => {
    if (isPendingStaff) return [];
    if (isLibrarian) return LIBRARIAN_NAV_LINKS;
    return CORE_DESKTOP_LINKS;
  })();

  const mobileLinks = (() => {
    if (isPendingStaff) return [];
    if (isLibrarian) return LIBRARIAN_NAV_LINKS;
    return MOBILE_PRIMARY_LINKS;
  })();

  const showMobileBottomBar = mobileLinks.length > 0 && !isInsideExamRunner;

  // Keep --mobile-nav-bottom-offset synced so floating chats & update banners always sit cleanly above the bottom bar
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const updateOffset = () => {
      const isMobile = window.innerWidth < 1024;
      document.documentElement.style.setProperty(
        '--mobile-nav-bottom-offset',
        showMobileBottomBar && isMobile ? 'calc(4rem + env(safe-area-inset-bottom, 0px))' : '0px',
      );
    };
    updateOffset();
    window.addEventListener('resize', updateOffset, {passive: true});
    return () => {
      window.removeEventListener('resize', updateOffset);
      document.documentElement.style.setProperty('--mobile-nav-bottom-offset', '0px');
    };
  }, [showMobileBottomBar]);

  const isMoreActive =
    moreOpen ||
    ['/results', '/teachers', '/print', '/practice', '/leaderboard', '/services', '/privacy'].some((p) =>
      location.pathname.startsWith(p),
    );

  const displayName = (() => {
    if (!authReady) return cachedUiHint?.displayName || '';
    if (!user) return '';
    if (isStaff) {
      return (
        adminDisplayName ||
        (cachedUiHint?.uid === user.uid ? cachedUiHint.displayName : '') ||
        (isTeacher ? 'المعلم' : isLibrarian ? 'المطبعة' : 'الإدارة')
      );
    }
    if (isPendingStaff) {
      return staffRequest?.displayName || 'طلب قيد المراجعة';
    }
    if (profile?.displayName) return profile.displayName;
    if (cachedUiHint?.uid === user.uid && cachedUiHint.displayName) return cachedUiHint.displayName;
    return profileReady ? 'حسابي' : '';
  })();

  const avatarPhotoURL = (() => {
    if (!authReady) return cachedUiHint?.photoURL || '';
    if (!user) return '';
    if (isStaff) return adminPhotoURL || user.photoURL || '';
    return profile?.photoURL || user.photoURL || (cachedUiHint?.uid === user.uid ? cachedUiHint.photoURL : '') || '';
  })();

  const showStudentUnread = !effectiveIsStaff && !isPendingStaff && unreadCount > 0;

  return (
    <>
      <header className="relative z-20 w-full border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-sm no-print">
        <div className="mx-auto max-w-7xl px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-8 min-w-0">
          {/* Zone 1: Single-line brand wordmark */}
          <Link
            to="/"
            className="text-lg sm:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B57D0] rounded"
          >
            منصة المذاكرة
          </Link>

          {/* Zone 2: Clean 5-link single-line desktop navigation */}
          <nav aria-label="التنقل الرئيسي" className="hidden lg:flex items-center gap-6 text-sm font-semibold min-w-0">
            {desktopLinks.map((link) => {
              const badge = getBadgeForLink(link.to);
              return (
                <Link
                  key={link.to}
                  to={link.to}
                  title={link.title || link.label}
                  aria-current={isLinkActive(link) ? 'page' : undefined}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 py-1.5 border-b-2 transition-colors duration-150 ${
                    isLinkActive(link)
                      ? 'border-[#0B57D0] text-[#0B57D0] dark:text-blue-400 font-bold'
                      : 'border-transparent text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <span>{link.label}</span>
                  {renderBadgePill(badge.count, badge.live)}
                </Link>
              );
            })}
          </nav>

          {/* Zone 3: Direct panel shortcut for staff + primary account controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 min-w-0">
            {authReady && user && isStaff && (
              <Link
                to="/admin"
                aria-label={panelLabel}
                title={panelLabel}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 min-h-[38px] text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                  isActive('/admin')
                    ? 'bg-[#0842A0] text-white'
                    : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
                }`}
              >
                <ShieldCheck className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                <span className="hidden sm:inline">{panelLabel}</span>
              </Link>
            )}
            {!authReady ? (
              cachedUiHint ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 sm:px-3 py-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap shrink-0">
                  <UserAvatar name={cachedUiHint.displayName} photoURL={cachedUiHint.photoURL} size="xs" />
                  {cachedUiHint.displayName ? (
                    <span className="hidden min-[380px]:inline max-w-[78px] sm:max-w-[110px] truncate">{cachedUiHint.displayName}</span>
                  ) : (
                    <span className="hidden min-[380px]:inline-block h-4 w-14 rounded bg-slate-200 dark:bg-slate-700 animate-pulse" />
                  )}
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                </div>
              ) : (
                <div
                  className="h-9 w-24 sm:w-28 rounded-lg bg-slate-200/80 dark:bg-slate-800 animate-pulse"
                  aria-hidden="true"
                />
              )
            ) : user ? (
              <div className="flex items-center gap-1.5 sm:gap-2">
                {!isLibrarian && (
                  <Link
                    to="/notifications"
                    className="relative inline-flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                    aria-label={showStudentUnread ? `الإشعارات (${unreadCount} غير مقروء)` : 'الإشعارات'}
                    title="الإشعارات"
                  >
                    <Bell className="h-4.5 w-4.5" />
                    {showStudentUnread && (
                      <span className="absolute -top-1.5 -left-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-white dark:border-slate-950 bg-[#0B57D0] px-1 text-[10px] font-bold font-mono tabular-nums text-white">
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </Link>
                )}
                <div className="relative">
                  <button
                    onClick={() => setMenuOpen((o) => !o)}
                    className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 sm:px-3 py-1.5 min-h-[40px] sm:min-h-[38px] text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    aria-expanded={menuOpen}
                  >
                    <UserAvatar name={displayName || user.email || 'مستخدم'} photoURL={avatarPhotoURL} size="xs" />
                    {displayName ? (
                      <span className="hidden min-[380px]:inline max-w-[74px] sm:max-w-[115px] truncate">{displayName}</span>
                    ) : (
                      <span className="hidden min-[380px]:inline-block h-4 w-14 rounded bg-slate-200 dark:bg-slate-700 animate-pulse" />
                    )}
                    <ChevronDown className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 shrink-0" />
                  </button>

                  {menuOpen && (
                    <>
                      <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                      <div className="absolute left-0 mt-2 w-60 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto z-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg py-1.5">
                        {isStaff && (
                          <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 mb-1">
                            <div className="text-xs font-bold text-[#0B57D0] dark:text-blue-400">
                              {roleHeaderLabel}
                            </div>
                            {adminMember?.specialty && (
                              <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">
                                {adminMember.specialty}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
                          </div>
                        )}
                        <Link
                          to="/profile"
                          onClick={() => setMenuOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <User className="w-4 h-4 text-slate-500" />
                          {isStaff ? 'بيانات حسابي' : 'الملف الشخصي'}
                        </Link>
                        {!isLibrarian && !isPendingStaff && (
                          <>
                            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                            <Link
                              to="/teachers"
                              onClick={() => setMenuOpen(false)}
                              className="flex items-center justify-between px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              <span className="flex items-center gap-2.5">
                                <GraduationCap className="w-4 h-4 text-slate-500" />
                                المعلمون
                              </span>
                              {renderBadgePill(updateCounts.teachers, false)}
                            </Link>
                            {!isStaff && (
                              <>
                                <Link
                                  to="/results"
                                  onClick={() => setMenuOpen(false)}
                                  className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                                >
                                  <FileBarChart className="w-4 h-4 text-slate-500" />
                                  نتائجي
                                </Link>
                                <Link
                                  to="/practice"
                                  onClick={() => setMenuOpen(false)}
                                  className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                                >
                                  <RotateCcw className="w-4 h-4 text-slate-500" />
                                  تدريب على الأخطاء
                                </Link>
                                <Link
                                  to="/leaderboard"
                                  onClick={() => setMenuOpen(false)}
                                  className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                                >
                                  <Award className="w-4 h-4 text-slate-500" />
                                  لوحة الشرف
                                </Link>
                              </>
                            )}
                            <Link
                              to="/print"
                              onClick={() => setMenuOpen(false)}
                              className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              <Printer className="w-4 h-4 text-slate-500" />
                              الطباعة والمكتبات
                            </Link>
                            <Link
                              to="/services"
                              onClick={() => setMenuOpen(false)}
                              className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              <HelpCircle className="w-4 h-4 text-slate-500" />
                              خدماتنا والمساعدة
                            </Link>
                          </>
                        )}
                        {!isLibrarian && (
                          <Link
                            to="/notifications"
                            onClick={() => setMenuOpen(false)}
                            className="flex items-center justify-between px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <span className="flex items-center gap-2.5">
                              <Bell className="w-4 h-4 text-slate-500" />
                              الإشعارات
                            </span>
                            {showStudentUnread && (
                              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B57D0] px-1.5 text-[11px] font-bold font-mono tabular-nums text-white">
                                {unreadCount > 99 ? '99+' : unreadCount}
                              </span>
                            )}
                          </Link>
                        )}
                        {isStaff && (
                          <Link
                            to="/admin"
                            onClick={() => setMenuOpen(false)}
                            className="flex items-center gap-2.5 px-4 py-2 text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50/70 dark:hover:bg-slate-800"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            {panelLabel}
                          </Link>
                        )}
                        <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                        <button
                          onClick={() => {
                            toggleTheme();
                            setMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {theme === 'dark' ? (
                            <Sun className="w-4 h-4 text-amber-500" />
                          ) : (
                            <Moon className="w-4 h-4 text-slate-500" />
                          )}
                          {theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                        </button>
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            void logout();
                          }}
                          className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <LogOut className="w-4 h-4" />
                          تسجيل الخروج
                        </button>
                      </div>
                    </>
                  )}
                </div>
                {!isPendingStaff && (
                  <button
                    type="button"
                    onClick={() => {
                      if (callPhase === 'connected' || callPhase === 'connecting' || callPhase === 'calling') {
                        setCallMinimized(false);
                      } else {
                        openCallHub();
                      }
                    }}
                    aria-label={
                      callPhase === 'connected'
                        ? `مكالمة صوتية نشطة (${formatCallDuration(callElapsed)})`
                        : callPhase === 'ringing_incoming'
                          ? 'مكالمة صوتية واردة'
                          : 'المكالمات الصوتية'
                    }
                    title={callPhase === 'connected' ? 'عرض المكالمة النشطة' : 'المكالمات الصوتية'}
                    className={`relative inline-flex items-center justify-center gap-1 rounded-lg border min-h-[40px] sm:min-h-[38px] transition-colors shrink-0 cursor-pointer ${
                      callPhase === 'connected'
                        ? 'border-emerald-600 bg-emerald-600 text-white px-2.5 hover:bg-emerald-700'
                        : callPhase === 'ringing_incoming' || callPhase === 'calling' || callPhase === 'connecting'
                          ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 h-10 w-10 sm:h-9 sm:w-9 animate-pulse'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 h-10 w-10 sm:h-9 sm:w-9'
                    }`}
                  >
                    <Phone className="h-4.5 w-4.5 shrink-0" />
                    {callPhase === 'connected' && (
                      <span className="hidden sm:inline text-[11px] font-mono font-bold tabular-nums leading-none">
                        {formatCallDuration(callElapsed)}
                      </span>
                    )}
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="inline-flex items-center justify-center w-10 h-10 sm:w-9 sm:h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                  title={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4" />}
                </button>
                <button
                  onClick={() => void loginWithGoogle()}
                  className="rounded-lg bg-[#0B57D0] px-3.5 sm:px-4 py-2 min-h-[40px] sm:min-h-[38px] text-xs sm:text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  تسجيل الدخول
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Fixed Labeled Mobile Bottom Tab Bar (5 ergonomic thumb-zone tabs) */}
      {showMobileBottomBar &&
        typeof document !== 'undefined' &&
        createPortal(
          <nav
            aria-label="شريط التنقل السفلي"
            className="lg:hidden fixed bottom-0 inset-x-0 z-40 no-print border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md pb-[env(safe-area-inset-bottom,0px)]"
          >
            <div className={`grid ${isLibrarian ? 'grid-cols-3' : 'grid-cols-5'} h-16 max-w-lg mx-auto`}>
              {mobileLinks.map((link) => {
                const active = isLinkActive(link);
                const badge = getBadgeForLink(link.to);
                return (
                  <Link
                    key={link.to}
                    to={link.to}
                    aria-current={active ? 'page' : undefined}
                    aria-label={badge.count > 0 ? `${link.label} (${badge.count} جديد)` : link.label}
                    className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-1 transition-colors duration-150 ${
                      active
                        ? 'text-[#0B57D0] dark:text-blue-400 font-bold'
                        : 'text-slate-500 dark:text-slate-400 font-medium hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute top-0 h-[2.5px] w-7 rounded-full bg-[#0B57D0] dark:bg-blue-400 transition-opacity duration-150 ${
                        active ? 'opacity-100' : 'opacity-0'
                      }`}
                    />
                    <span className="relative inline-flex">
                      <NavIcon name={link.iconKey} active={active} className="w-[21px] h-[21px]" />
                      {renderBadgePill(
                        badge.count,
                        badge.live,
                        'absolute -top-1.5 -left-2.5 border-2 border-white dark:border-slate-950 h-[19px] min-w-[19px]',
                      )}
                    </span>
                    <span className="text-[10.5px] sm:text-[11px] leading-tight whitespace-nowrap truncate max-w-full">{link.label}</span>
                  </Link>
                );
              })}

              {!isLibrarian && (
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  aria-expanded={moreOpen}
                  aria-label={
                    updateCounts.more > 0 ? `المزيد من الأقسام (${updateCounts.more} جديد)` : 'المزيد من الأقسام'
                  }
                  className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-1 cursor-pointer transition-colors duration-150 ${
                    isMoreActive
                      ? 'text-[#0B57D0] dark:text-blue-400 font-bold'
                      : 'text-slate-500 dark:text-slate-400 font-medium hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-0 h-[2.5px] w-7 rounded-full bg-[#0B57D0] dark:bg-blue-400 transition-opacity duration-150 ${
                      isMoreActive ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                  <span className="relative inline-flex">
                    <Menu className="w-[21px] h-[21px]" />
                    {renderBadgePill(
                      updateCounts.more,
                      false,
                      'absolute -top-1.5 -left-2.5 border-2 border-white dark:border-slate-950 h-[19px] min-w-[19px]',
                    )}
                  </span>
                  <span className="text-[10.5px] sm:text-[11px] leading-tight whitespace-nowrap truncate max-w-full">المزيد</span>
                </button>
              )}
            </div>
          </nav>,
          document.body,
        )}

      {/* Mobile "المزيد" Bottom Sheet */}
      {moreOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="lg:hidden fixed inset-0 z-50 no-print flex flex-col justify-end" dir="rtl">
            <div
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px]"
              onClick={() => setMoreOpen(false)}
              aria-hidden="true"
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="أقسام المنصة الإضافية"
              className="relative rounded-t-3xl bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-2xl pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] max-h-[82dvh] overflow-y-auto"
            >
              <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3 mb-2" />
              <div className="flex items-center justify-between px-5 pb-3 border-b border-slate-100 dark:border-slate-800">
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">المزيد من الأقسام</h2>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  aria-label="إغلاق القائمة"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 p-4">
                {!isStaff && (
                  <Link
                    to="/results"
                    onClick={() => setMoreOpen(false)}
                    className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                  >
                    <FileBarChart className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                    نتائجي
                  </Link>
                )}
                <Link
                  to="/teachers"
                  onClick={() => setMoreOpen(false)}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <GraduationCap className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                    <span className="truncate">المعلمون</span>
                  </span>
                  {renderBadgePill(updateCounts.teachers, false, 'shrink-0')}
                </Link>
                <Link
                  to="/print"
                  onClick={() => setMoreOpen(false)}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Printer className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                    <span className="truncate">الطباعة</span>
                  </span>
                  {renderBadgePill(updateCounts.print, false, 'shrink-0')}
                </Link>
                {!isStaff && (
                  <>
                    <Link
                      to="/practice"
                      onClick={() => setMoreOpen(false)}
                      className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                    >
                      <RotateCcw className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                      تدريب الأخطاء
                    </Link>
                    <Link
                      to="/leaderboard"
                      onClick={() => setMoreOpen(false)}
                      className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                    >
                      <Award className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                      لوحة الشرف
                    </Link>
                  </>
                )}
                <Link
                  to="/services"
                  onClick={() => setMoreOpen(false)}
                  className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100"
                >
                  <HelpCircle className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                  خدماتنا
                </Link>
                {isStaff && (
                  <Link
                    to="/admin"
                    onClick={() => setMoreOpen(false)}
                    className="flex items-center gap-3 rounded-xl border border-[#0B57D0]/30 bg-blue-50 dark:bg-blue-950/30 px-3.5 py-3 min-h-[52px] text-sm font-bold text-[#0B57D0] dark:text-blue-300"
                  >
                    <ShieldCheck className="w-5 h-5 shrink-0" />
                    {panelLabel}
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => {
                    toggleTheme();
                    setMoreOpen(false);
                  }}
                  className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 min-h-[52px] text-sm font-bold text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  {theme === 'dark' ? (
                    <Sun className="w-5 h-5 text-amber-500 shrink-0" />
                  ) : (
                    <Moon className="w-5 h-5 text-slate-500 shrink-0" />
                  )}
                  {theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                </button>
              </div>

              <div className="px-5 pt-1 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <Link
                  to="/privacy"
                  onClick={() => setMoreOpen(false)}
                  className="inline-flex items-center gap-1.5 hover:text-[#0B57D0] dark:hover:text-blue-400 py-2"
                >
                  <Shield className="w-3.5 h-3.5" />
                  سياسة الخصوصية والشروط
                </Link>
                {user && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      void logout();
                    }}
                    className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400 font-semibold py-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    خروج
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
