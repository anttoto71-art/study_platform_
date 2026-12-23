import React from 'react';
import {BrowserRouter, Navigate, Route, Routes} from 'react-router-dom';
import {AppProvider, useApp} from './contexts/AppContext';
import {ErrorBoundary} from './components/ErrorBoundary';
import {Header} from './components/Header';
import {Footer} from './components/Footer';
import {OfflineIndicator, PWAInstallModal} from './components/PWAInstallButton';
import {AppUpdateBanner} from './components/AppUpdateBanner';
import {FloatingSupportChat} from './components/FloatingSupportChat';
import {FloatingLibraryChat} from './components/FloatingLibraryChat';
import {TimedExamBanner} from './components/TimedExamBanner';
import {PendingStaffApprovalScreen} from './components/PendingStaffApprovalScreen';
import {StudentMobileNav} from './components/StudentMobileNav';
import {HomePage} from './pages/HomePage';
import {LibraryPage} from './pages/LibraryPage';
import {ExamsPage} from './pages/ExamsPage';
import {ExamRunnerPage} from './pages/ExamRunnerPage';
import {PracticePage} from './pages/PracticePage';
import {ResultsPage} from './pages/ResultsPage';
import {LeaderboardPage} from './pages/LeaderboardPage';
import {NotificationsPage} from './pages/NotificationsPage';
import {ProfilePage} from './pages/ProfilePage';
import {AdminPage} from './pages/AdminPage';
import {LiveClassesPage} from './pages/LiveClassesPage';
import {PrintCenterPage} from './pages/PrintCenterPage';
import {ServicesPage} from './pages/ServicesPage';
import {TeachersPage} from './pages/TeachersPage';
import {PrivacyPage} from './pages/PrivacyPage';
import {NotFoundPage} from './pages/NotFoundPage';

const AppShell: React.FC = () => {
  const {user, isStaff, isLibrarian, staffRequest} = useApp();
  const showPendingStaff = Boolean(
    user &&
      !isStaff &&
      staffRequest &&
      (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );
  const libRedirect = <Navigate to="/admin?tab=print" replace />;

  const showMobileStudentNav = Boolean(user && !isStaff && !showPendingStaff);

  return (
    <div
      className={`min-h-screen w-full min-w-0 overflow-x-clip flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 ${
        showMobileStudentNav ? 'pb-14 lg:pb-0' : ''
      }`}
    >
      <div className="sticky top-0 z-40 w-full no-print">
        <Header />
        {!showPendingStaff && !isLibrarian && <TimedExamBanner />}
      </div>
      <div className="flex-1 min-w-0">
        {showPendingStaff && staffRequest ? (
          <PendingStaffApprovalScreen request={staffRequest} />
        ) : (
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
        )}
      </div>
      <Footer />
      <OfflineIndicator />
      <PWAInstallModal />
      <AppUpdateBanner />
      {!showPendingStaff && !isLibrarian && <FloatingSupportChat />}
      {!showPendingStaff && isLibrarian && <FloatingLibraryChat />}
      <StudentMobileNav />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </AppProvider>
    </ErrorBoundary>
  );
}
