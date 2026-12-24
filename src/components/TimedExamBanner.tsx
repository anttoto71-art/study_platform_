import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Link, useLocation} from 'react-router-dom';
import {ArrowLeft, Clock, Eye, Radio, Timer, Video} from 'lucide-react';
import {collection, limit, onSnapshot, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {getGradeShort, isSupportedGrade, type Exam, type LiveSession} from '../types';
import {getTimestampMs} from '../utils/arabic';
import {playAlertChime, showAppNotification} from '../utils/browserNotifications';

function formatLiveDiff(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) {
    return `${days}ي ${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

export const TimedExamBanner: React.FC = () => {
  const {user, authReady, profile, isAdmin, isStaff} = useApp();
  const location = useLocation();

  const [timedExams, setTimedExams] = useState<Exam[]>([]);
  const [liveSessions, setLiveSessions] = useState<LiveSession[]>([]);
  const [enteredExamIds, setEnteredExamIds] = useState<Set<string>>(new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const notifiedMilestonesRef = useRef<Set<string>>(new Set());
  const prevStateByExamRef = useRef<Map<string, 'upcoming' | 'live'>>(new Map());
  const prevStateBySessionRef = useRef<Map<string, 'upcoming' | 'live'>>(new Map());

  const isOnActiveExam = /^\/exams\/[^/]+$/.test(location.pathname);
  const isOnLivePage = location.pathname.startsWith('/live');
  const studentGradeId =
    !isStaff && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;
  const userUid = user?.uid ?? null;

  // Live published timed exams (bounded single-field query — no composite index required)
  useEffect(() => {
    if (!authReady) return;
    const unsub = onSnapshot(
      query(collection(db, 'exams'), where('isPublished', '==', true), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)}))
          .filter(
            (ex) =>
              ex.examType === 'timed' &&
              typeof ex.availableFromMs === 'number' &&
              typeof ex.availableUntilMs === 'number' &&
              ex.availableUntilMs > ex.availableFromMs,
          );
        setTimedExams(list);
      },
      () => {},
    );
    return unsub;
  }, [authReady]);

  // Approved scheduled & currently live classes (requires signed-in user per Firestore rules)
  useEffect(() => {
    if (!authReady || !userUid) {
      setLiveSessions([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'liveSessions'), where('approvalStatus', '==', 'approved'), limit(80)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}))
          .filter((s) => s.status !== 'ended');
        setLiveSessions(list);
      },
      () => {
        setLiveSessions([]);
      },
    );
    return unsub;
  }, [authReady, userUid]);

  // Track which timed exams the logged-in student already opened or submitted
  useEffect(() => {
    if (!authReady || !userUid || isStaff) {
      setEnteredExamIds(new Set());
      return;
    }

    let openIds = new Set<string>();
    let attemptIds = new Set<string>();

    const syncCombined = () => {
      const next = new Set<string>();
      openIds.forEach((id) => next.add(id));
      attemptIds.forEach((id) => next.add(id));
      setEnteredExamIds(next);
    };

    const unsubOpens = onSnapshot(
      query(collection(db, 'examOpens'), where('uid', '==', userUid), limit(100)),
      (snap) => {
        openIds = new Set(snap.docs.map((d) => String(d.data().examId || '')));
        syncCombined();
      },
      () => {},
    );

    const unsubAttempts = onSnapshot(
      query(collection(db, 'attempts'), where('uid', '==', userUid), limit(100)),
      (snap) => {
        attemptIds = new Set(snap.docs.map((d) => String(d.data().examId || '')));
        syncCombined();
      },
      () => {},
    );

    return () => {
      unsubOpens();
      unsubAttempts();
    };
  }, [authReady, userUid, isStaff]);

  // Build ordered list of active/upcoming timed exams
  const entries = useMemo(() => {
    const candidates = timedExams.filter((ex) => {
      if (studentGradeId !== null && Number(ex.gradeId) !== studentGradeId) return false;
      if (!isStaff && enteredExamIds.has(ex.id)) return false;
      return (ex.availableUntilMs ?? 0) > nowMs;
    });

    const liveNow = candidates
      .filter((ex) => (ex.availableFromMs ?? 0) <= nowMs && (ex.availableUntilMs ?? 0) > nowMs)
      .sort((a, b) => (a.availableUntilMs ?? 0) - (b.availableUntilMs ?? 0))
      .map((exam) => ({exam, state: 'live' as const}));

    const upcoming = candidates
      .filter((ex) => (ex.availableFromMs ?? 0) > nowMs)
      .sort((a, b) => (a.availableFromMs ?? 0) - (b.availableFromMs ?? 0))
      .map((exam) => ({exam, state: 'upcoming' as const}));

    if (isAdmin) {
      return [...liveNow, ...upcoming];
    }
    if (liveNow.length > 0) return [liveNow[0]];
    if (upcoming.length > 0) return [upcoming[0]];
    return [];
  }, [timedExams, studentGradeId, isStaff, isAdmin, enteredExamIds, nowMs]);

  // Build ordered list of live & scheduled classes
  const sessionEntries = useMemo(() => {
    const candidates = liveSessions
      .map((session) => ({
        session,
        scheduledMs: getTimestampMs(session.scheduledAt),
        durationMs: Math.max(15, Number(session.durationMinutes) || 60) * 60 * 1000,
      }))
      .filter(({session, scheduledMs, durationMs}) => {
        if (studentGradeId !== null && Number(session.gradeId) !== 0 && Number(session.gradeId) !== studentGradeId) {
          return false;
        }
        if (session.status === 'live') return true;
        if (scheduledMs > 0) {
          return scheduledMs + durationMs > nowMs;
        }
        return false;
      });

    const liveNow = candidates
      .filter(({session}) => session.status === 'live')
      .sort((a, b) => a.scheduledMs - b.scheduledMs)
      .map((item) => ({...item, state: 'live' as const}));

    const upcoming = candidates
      .filter(({session, scheduledMs}) => session.status !== 'live' && scheduledMs > nowMs)
      .sort((a, b) => a.scheduledMs - b.scheduledMs)
      .map((item) => ({...item, state: 'upcoming' as const}));

    if (isAdmin) {
      return [...liveNow, ...upcoming.slice(0, 2)];
    }
    if (liveNow.length > 0) return [liveNow[0]];
    if (upcoming.length > 0) return [upcoming[0]];
    return [];
  }, [liveSessions, studentGradeId, isAdmin, nowMs]);

  // Tick every second only when there is at least one future/live timed exam or scheduled class
  const hasRelevantSchedule = useMemo(
    () =>
      timedExams.some((ex) => (ex.availableUntilMs ?? 0) > nowMs) ||
      liveSessions.some((s) => {
        if (s.status === 'live') return true;
        const ms = getTimestampMs(s.scheduledAt);
        return ms > nowMs;
      }),
    [timedExams, liveSessions, nowMs],
  );

  useEffect(() => {
    if (!hasRelevantSchedule) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRelevantSchedule]);

  // Notify admin/student on timed exam 10-minute warning or exact transition to LIVE
  useEffect(() => {
    if (!user || entries.length === 0) return;
    const prevMap = prevStateByExamRef.current;

    for (const {exam, state} of entries) {
      const prevState = prevMap.get(exam.id);
      if (state === 'live' && prevState === 'upcoming') {
        const liveKey = `${exam.id}:live`;
        if (!notifiedMilestonesRef.current.has(liveKey)) {
          notifiedMilestonesRef.current.add(liveKey);
          playAlertChime();
          void showAppNotification({
            title: isAdmin ? `بدأ امتحان مؤقت الآن: ${exam.title}` : `امتحان مؤقت متاح الآن: ${exam.title}`,
            body: isAdmin
              ? `مادة ${exam.subject} (${getGradeShort(exam.gradeId)}) — اضغط لفتح شاشة المراقبة.`
              : `مادة ${exam.subject} — اضغط للدخول إلى الامتحان.`,
            tag: `timed-live-${exam.id}`,
            url: isAdmin ? `/admin?tab=monitor&exam=${exam.id}` : `/exams/${exam.id}`,
            type: 'new_exam',
          });
        }
      } else if (state === 'upcoming') {
        const untilStartMs = (exam.availableFromMs ?? 0) - nowMs;
        if (untilStartMs > 0 && untilStartMs <= 10 * 60 * 1000) {
          const warnKey = `${exam.id}:10m`;
          if (!notifiedMilestonesRef.current.has(warnKey)) {
            notifiedMilestonesRef.current.add(warnKey);
            const minsLeft = Math.max(1, Math.ceil(untilStartMs / 60000));
            void showAppNotification({
              title: `اقترب موعد امتحان: ${exam.title}`,
              body: `يبدأ خلال ${minsLeft} دقائق (${exam.subject} · ${getGradeShort(exam.gradeId)}).`,
              tag: `timed-warn-${exam.id}`,
              url: isAdmin ? `/admin?tab=monitor&exam=${exam.id}` : `/exams`,
              type: 'new_exam',
            });
          }
        }
      }
      prevMap.set(exam.id, state);
    }
  }, [entries, user, isAdmin, nowMs]);

  // Notify on scheduled live class 10-minute warning or transition to LIVE
  useEffect(() => {
    if (!user || sessionEntries.length === 0) return;
    const prevMap = prevStateBySessionRef.current;

    for (const {session, scheduledMs, state} of sessionEntries) {
      const prevState = prevMap.get(session.id);
      if (state === 'live' && prevState === 'upcoming') {
        const liveKey = `live:${session.id}:live`;
        if (!notifiedMilestonesRef.current.has(liveKey)) {
          notifiedMilestonesRef.current.add(liveKey);
          playAlertChime();
          void showAppNotification({
            title: `بدأت حصة مباشرة الآن: ${session.title}`,
            body: `${session.subject}${session.teacherName ? ` · أ. ${session.teacherName}` : ''} — اضغط للانضمام للحصة.`,
            tag: `live-session-start-${session.id}`,
            url: '/live',
            type: 'live_session',
          });
        }
      } else if (state === 'upcoming') {
        const untilStartMs = scheduledMs - nowMs;
        if (untilStartMs > 0 && untilStartMs <= 10 * 60 * 1000) {
          const warnKey = `live:${session.id}:10m`;
          if (!notifiedMilestonesRef.current.has(warnKey)) {
            notifiedMilestonesRef.current.add(warnKey);
            const minsLeft = Math.max(1, Math.ceil(untilStartMs / 60000));
            void showAppNotification({
              title: `اقترب موعد حصة مباشرة: ${session.title}`,
              body: `تبدأ خلال ${minsLeft} دقائق (${session.subject}${session.gradeId ? ` · ${getGradeShort(session.gradeId)}` : ''}).`,
              tag: `live-session-warn-${session.id}`,
              url: '/live',
              type: 'live_session',
            });
          }
        }
      }
      prevMap.set(session.id, state);
    }
  }, [sessionEntries, user, nowMs]);

  const visibleSessionEntries = isOnLivePage ? [] : sessionEntries;

  if (isOnActiveExam || (entries.length === 0 && visibleSessionEntries.length === 0)) {
    return null;
  }

  return (
    <div className="divide-y divide-black/10 no-print relative z-10">
      {entries.map(({exam, state}) => {
        const isLive = state === 'live';
        const targetMs = isLive ? exam.availableUntilMs! : exam.availableFromMs!;
        const remainingMs = Math.max(0, targetMs - nowMs);

        return (
          <div
            key={`exam-${exam.id}`}
            className={`border-b px-4 py-1.5 sm:py-2 text-xs sm:text-sm ${
              isLive
                ? 'border-emerald-700/40 bg-emerald-700 text-white'
                : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/95 dark:text-amber-100'
            }`}
          >
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {isLive ? (
                  <Timer className="h-4 w-4 shrink-0 animate-pulse" />
                ) : (
                  <Clock className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                )}
                <div className="min-w-0 truncate">
                  <span className="font-bold">
                    {isLive
                      ? isAdmin
                        ? 'جاري الآن (مراقبة): '
                        : 'امتحان مؤقت متاح الآن: '
                      : 'امتحان مؤقت قادم: '}
                  </span>
                  <span className="font-semibold">{exam.title}</span>
                  <span className="opacity-85">
                    {' '}
                    ({exam.subject}
                    {studentGradeId === null ? ` · ${getGradeShort(exam.gradeId)}` : ''})
                  </span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums ${
                    isLive
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-200/80 text-amber-950 dark:bg-amber-900/60 dark:text-amber-100'
                  }`}
                >
                  <span>{isLive ? 'يُغلق خلال' : 'يبدأ خلال'}</span>
                  <span dir="ltr">{formatLiveDiff(remainingMs)}</span>
                </div>

                {isAdmin ? (
                  <Link
                    to={`/admin?tab=monitor&exam=${exam.id}`}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold transition whitespace-nowrap ${
                      isLive
                        ? 'bg-white text-emerald-800 hover:bg-emerald-50'
                        : 'bg-amber-900 text-white hover:bg-amber-800 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400'
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {isLive ? 'مراقبة مباشرة' : 'تجهيز المراقبة'}
                  </Link>
                ) : (
                  isLive && (
                    <Link
                      to={`/exams/${exam.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-xs font-bold text-emerald-800 transition hover:bg-emerald-50 whitespace-nowrap"
                    >
                      دخول الامتحان الآن
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </Link>
                  )
                )}
              </div>
            </div>
          </div>
        );
      })}

      {visibleSessionEntries.map(({session, scheduledMs, state}) => {
        const isLive = state === 'live';
        const remainingMs = Math.max(0, scheduledMs - nowMs);

        return (
          <div
            key={`live-${session.id}`}
            className={`border-b px-4 py-1.5 sm:py-2 text-xs sm:text-sm ${
              isLive
                ? 'border-red-700/40 bg-red-600 text-white'
                : 'border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-800/70 dark:bg-blue-950/95 dark:text-blue-100'
            }`}
          >
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {isLive ? (
                  <Radio className="h-4 w-4 shrink-0 animate-pulse" />
                ) : (
                  <Video className="h-4 w-4 shrink-0 text-[#0B57D0] dark:text-blue-400" />
                )}
                <div className="min-w-0 truncate">
                  <span className="font-bold">
                    {isLive ? 'حصة مباشرة الآن: ' : 'حصة مباشرة قادمة: '}
                  </span>
                  <span className="font-semibold">{session.title}</span>
                  <span className="opacity-85">
                    {' '}
                    ({session.subject}
                    {studentGradeId === null && session.gradeId > 0
                      ? ` · ${getGradeShort(session.gradeId)}`
                      : ''}
                    {session.teacherName ? ` · ${session.teacherName}` : ''})
                  </span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {!isLive && scheduledMs > nowMs && (
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-blue-200/70 px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums text-blue-950 dark:bg-blue-900/60 dark:text-blue-100">
                    <span>تبدأ خلال</span>
                    <span dir="ltr">{formatLiveDiff(remainingMs)}</span>
                  </div>
                )}

                <Link
                  to="/live"
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold transition whitespace-nowrap ${
                    isLive
                      ? 'bg-white text-red-700 hover:bg-red-50'
                      : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
                  }`}
                >
                  {isLive ? 'دخول الحصة الآن' : 'عرض الحصة'}
                  <ArrowLeft className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
