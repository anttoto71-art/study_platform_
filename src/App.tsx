import React, {Suspense, lazy, useEffect, useMemo} from 'react';
import {BrowserRouter, Navigate, Route, Routes, useLocation} from 'react-router-dom';
import {scrollPageToTop} from './utils/scroll';
import {AppProvider, useApp} from './contexts/AppContext';
import {ErrorBoundary} from './components/ErrorBoundary';
import {Header} from './components/Header';
import {Footer} from './components/Footer';
import {OfflineIndicator, PWAInstallModal} from './components/PWAInstallButton';
import {AppUpdateBanner} from './components/AppUpdateBanner';
import {TimedExamBanner} from './components/TimedExamBanner';
import {SectionUpdateAlert} from './components/SectionUpdateAlert';
import {SectionUpdatesProvider} from './contexts/SectionUpdatesContext';
import {VoiceCallProvider} from './contexts/VoiceCallContext';
import {VoiceCallOverlay} from './components/VoiceCallOverlay';
import {PendingStaffApprovalScreen} from './components/PendingStaffApprovalScreen';
import {StaffPrintMobileRail} from './components/StaffPrintMobileRail';
import {EssayAutoRetryWorker} from './components/EssayAutoRetryWorker';
import {OfflineSubmitWorker} from './components/OfflineSubmitWorker';
import {ViewAsBanner} from './components/ViewAsBanner';
import {ViewAsModal} from './components/ViewAsModal';
import {HomePage} from './pages/HomePage';
import {NotFoundPage} from './pages/NotFoundPage';

const FloatingSupportChat = lazy(() =>
  import('./components/FloatingSupportChat').then((m) => ({default: m.FloatingSupportChat})),
);
const FloatingLibraryChat = lazy(() =>
  import('./components/FloatingLibraryChat').then((m) => ({default: m.FloatingLibraryChat})),
);
const ExamsPage = lazy(() => import('./pages/ExamsPage').then((m) => ({default: m.ExamsPage})));
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then((m) => ({default: m.NotificationsPage})),
);
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({default: m.ProfilePage})));
const ServicesPage = lazy(() => import('./pages/ServicesPage').then((m) => ({default: m.ServicesPage})));
const PrivacyPage = lazy(() => import('./pages/PrivacyPage').then((m) => ({default: m.PrivacyPage})));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({default: m.LibraryPage})));
const ExamRunnerPage = lazy(() => import('./pages/ExamRunnerPage').then((m) => ({default: m.ExamRunnerPage})));
const PracticePage = lazy(() => import('./pages/PracticePage').then((m) => ({default: m.PracticePage})));
const ResultsPage = lazy(() => import('./pages/ResultsPage').then((m) => ({default: m.ResultsPage})));
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage').then((m) => ({default: m.LeaderboardPage})));
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({default: m.AdminPage})));
const LiveClassesPage = lazy(() => import('./pages/LiveClassesPage').then((m) => ({default: m.LiveClassesPage})));
const PrintCenterPage = lazy(() => import('./pages/PrintCenterPage').then((m) => ({default: m.PrintCenterPage})));
const TeachersPage = lazy(() => import('./pages/TeachersPage').then((m) => ({default: m.TeachersPage})));

const RouteFallback: React.FC = () => (
  <div className="flex min-h-[50vh] items-center justify-center px-4 py-12">
    <div className="flex flex-col items-center gap-3 text-slate-500 dark:text-slate-400">
      <div className="h-8 w-8 animate-spin rounded-full border-3 border-[#0B57D0] border-t-transparent" />
      <span className="text-sm font-semibold">جاري تحميل الصفحة...</span>
    </div>
  </div>
);

const TAB_QUERY_KEYS = ['tab', 'section', 'category', 'libraryUid', 'teacherUid', 'attemptId', 'examId'] as const;

const ScrollToTop: React.FC = () => {
  const {pathname, search} = useLocation();

  const navKey = useMemo(() => {
    if (!search) return pathname;
    const sp = new URLSearchParams(search);
    const parts: string[] = [];
    for (const key of TAB_QUERY_KEYS) {
      const val = sp.get(key);
      if (val) parts.push(`${key}=${val}`);
    }
    return parts.length > 0 ? `${pathname}?${parts.join('&')}` : pathname;
  }, [pathname, search]);

  useEffect(() => {
    scrollPageToTop(true);
  }, [navKey]);

  useEffect(() => {
    const onNavClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      if (!anchor.closest('header, nav, aside, [role="dialog"]')) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref.startsWith('/') || rawHref.startsWith('//')) return;
      if (anchor.pathname === window.location.pathname && anchor.search === window.location.search) {
        scrollPageToTop(true);
      }
    };
    document.addEventListener('click', onNavClick);
    return () => document.removeEventListener('click', onNavClick);
  }, []);

  return null;
};

const AppShell: React.FC = () => {
  const {user, isStaff, isLibrarian, staffRequest} = useApp();
  const {pathname} = useLocation();
  const showPendingStaff = Boolean(
    user &&
      !isStaff &&
      staffRequest &&
      (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );
  const showStaffMobileRail =
    !showPendingStaff &&
    isStaff &&
    pathname !== '/admin' &&
    !pathname.startsWith('/admin/') &&
    !/^\/exams\/[^/]+/.test(pathname) &&
    pathname !== '/live' &&
    !pathname.startsWith('/live/');
  const libRedirect = <Navigate to="/admin?tab=print" replace />;

  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="sticky top-0 z-40 w-full no-print">
        <ViewAsBanner />
        <Header />
        {!showPendingStaff && !isLibrarian && <TimedExamBanner />}
      </div>
      <div className={`flex-1 min-w-0 ${showStaffMobileRail ? 'pl-11 md:pl-0' : ''}`}>
        {!showPendingStaff && !isLibrarian && <SectionUpdateAlert />}
        {showPendingStaff && staffRequest ? (
          <PendingStaffApprovalScreen request={staffRequest} />
        ) : (
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={isLibrarian ? libRedirect : <HomePage />} />
              <Route path="/library" element={isLibrarian ? libRedirect : <LibraryPage />} />
              <Route path="/library/:category" element={isLibrarian ? libRedirect : <LibraryPage />} />
              <Route path="/exams" element={isLibrarian ? libRedirect : <ExamsPage />} />
              <Route path="/exams/:examId" element={isLibrarian ? libRedirect : <ExamRunnerPage />} />
              <Route path="/practice" element={isLibrarian ? libRedirect : <PracticePage />} />
              <Route path="/results" element={isLibrarian ? libRedirect : <ResultsPage />} />
              <Route path="/results/:attemptId" element={isLibrarian ? libRedirect : <ResultsPage />} />
              <Route path="/leaderboard" element={isLibrarian ? libRedirect : <LeaderboardPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/live" element={isLibrarian ? libRedirect : <LiveClassesPage />} />
              <Route path="/print" element={<PrintCenterPage />} />
              <Route path="/print/:libraryUid" element={<PrintCenterPage />} />
              <Route path="/teachers" element={isLibrarian ? libRedirect : <TeachersPage />} />
              <Route path="/teachers/:teacherUid" element={isLibrarian ? libRedirect : <TeachersPage />} />
              <Route path="/services" element={<ServicesPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="*" element={isLibrarian ? libRedirect : <NotFoundPage />} />
            </Routes>
          </Suspense>
        )}
      </div>
      <Footer />
      <OfflineIndicator />
      <PWAInstallModal />
      <AppUpdateBanner />
      <EssayAutoRetryWorker />
      <OfflineSubmitWorker />
      {!showPendingStaff && isStaff && <StaffPrintMobileRail />}
      <Suspense fallback={null}>
        {!showPendingStaff && !isLibrarian && <FloatingSupportChat />}
        {!showPendingStaff && isLibrarian && <FloatingLibraryChat />}
      </Suspense>
      <ViewAsModal />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <BrowserRouter>
          <ScrollToTop />
          <SectionUpdatesProvider>
            <VoiceCallProvider>
              <AppShell />
              <VoiceCallOverlay />
            </VoiceCallProvider>
          </SectionUpdatesProvider>
        </BrowserRouter>
      </AppProvider>
    </ErrorBoundary>
  );
}
