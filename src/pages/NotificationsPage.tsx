import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {Bell, CheckCheck, Trash2} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {isSupportedGrade, type ClassmateEntry, type NotificationItem} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {subscribeToUserNotifications} from '../utils/notificationQueries';
import {NotificationEngagement} from '../components/NotificationEngagement';
import {PushNotificationsPanel} from '../components/PushNotificationsPanel';
import {NotificationPrefsPanel} from '../components/NotificationPrefsPanel';
import {
  getNotificationPrefs,
  saveNotificationPrefs,
  type NotificationPrefs,
} from '../utils/studyEnhancements';
import {useStudentEnrollments} from '../hooks/useStudentEnrollments';

export const NotificationsPage: React.FC = () => {
  const {
    user,
    authReady,
    profileReady,
    profile,
    isAdmin,
    isFullAdmin,
    isStaff,
    isTeacher,
    isLibrarian,
    adminRole,
    adminDisplayName,
    adminPhotoURL,
    unreadCount,
    loginWithGoogle,
    showToast,
    isViewAsSandbox,
  } = useApp();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [isCurrentUserBlocked, setIsCurrentUserBlocked] = useState(false);
  const [blockedUids, setBlockedUids] = useState<Set<string>>(new Set());
  const [gradeClassmates, setGradeClassmates] = useState<ClassmateEntry[]>([]);
  const [confirmDeleteNotifId, setConfirmDeleteNotifId] = useState<string | null>(null);
  const [deletingNotifId, setDeletingNotifId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchParams] = useSearchParams();
  const targetNotifId = searchParams.get('notif');
  const targetCommentId = searchParams.get('comment');
  const [highlightedNotifId, setHighlightedNotifId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [showPrefs, setShowPrefs] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPrefs>(() => getNotificationPrefs());
  const scrolledNotifRef = useRef<string | null>(null);

  useSEO({
    title: 'الإشعارات',
    description: 'تابع إشعارات الامتحانات الجديدة ونتائج التصحيح اليدوي وتصحيح الأسئلة المقالية بالذكاء الاصطناعي.',
    path: '/notifications',
  });

  const {approvedTeacherUidList} = useStudentEnrollments();
  const enrolledTeachersKey = approvedTeacherUidList.join(',');

  const userUid = user?.uid ?? null;
  const studentGradeId = !isStaff && profile ? profile.gradeId : null;

  useEffect(() => {
    if (!authReady) return;
    if (!userUid) {
      setItems([]);
      setReadIds(new Set());
      setHiddenIds(new Set());
      setIsCurrentUserBlocked(false);
      setBlockedUids(new Set());
      setLoading(false);
      return;
    }
    if (!profileReady) {
      setLoading(true);
      return;
    }
    setLoading(true);

    const enrolledTeacherUids = enrolledTeachersKey ? enrolledTeachersKey.split(',') : [];
    const unsubNotifs = subscribeToUserNotifications({
      uid: userUid,
      isAdmin,
      gradeId: studentGradeId,
      enrolledTeacherUids,
      onData: (list) => {
        setItems(list);
        setLoading(false);
      },
      onError: () => {
        setItems([]);
        setLoading(false);
      },
    });

    if (isAdmin) {
      setReadIds(new Set());
      setHiddenIds(new Set());
      setIsCurrentUserBlocked(false);
      const unsubBlocks = onSnapshot(
        query(collection(db, 'notificationBlocks'), limit(200)),
        (snap) => {
          setBlockedUids(new Set(snap.docs.map((d) => d.id)));
        },
        (err) => {
          console.error('NotificationsPage blocks error:', err);
        },
      );
      return () => {
        unsubNotifs();
        unsubBlocks();
      };
    }

    setBlockedUids(new Set());

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(300)),
      (readSnap) => {
        setReadIds(new Set(readSnap.docs.map((d) => String(d.data().notifId))));
      },
      (err) => {
        console.error('NotificationsPage reads error:', err);
      },
    );

    const unsubHidden = onSnapshot(
      query(collection(db, 'notificationHidden'), where('uid', '==', userUid), limit(300)),
      (hiddenSnap) => {
        setHiddenIds(new Set(hiddenSnap.docs.map((d) => String(d.data().notifId))));
      },
      (err) => {
        console.error('NotificationsPage hidden error:', err);
      },
    );

    const unsubMyBlock = onSnapshot(
      doc(db, 'notificationBlocks', userUid),
      (snap) => {
        setIsCurrentUserBlocked(snap.exists());
      },
      () => {
        setIsCurrentUserBlocked(false);
      },
    );

    return () => {
      unsubNotifs();
      unsubReads();
      unsubHidden();
      unsubMyBlock();
    };
  }, [authReady, profileReady, userUid, studentGradeId, isAdmin, enrolledTeachersKey]);

  // One-time load of non-PII classmates for @mentions (same grade for students; all grades for admins)
  useEffect(() => {
    if (!authReady || !profileReady || !userUid) {
      setGradeClassmates([]);
      return;
    }
    if (!isAdmin && (studentGradeId === null || !isSupportedGrade(studentGradeId))) {
      setGradeClassmates([]);
      return;
    }
    let cancelled = false;

    const loadClassmates = async () => {
      try {
        const classmatesQuery = isAdmin
          ? query(collection(db, 'classmates'), limit(300))
          : query(collection(db, 'classmates'), where('gradeId', '==', studentGradeId), limit(300));
        const leaderboardQuery = isAdmin
          ? query(collection(db, 'leaderboardEntries'), limit(300))
          : query(collection(db, 'leaderboardEntries'), where('gradeId', '==', studentGradeId), limit(300));

        const [classmatesRes, leaderboardRes] = await Promise.allSettled([
          getDocs(classmatesQuery),
          getDocs(leaderboardQuery),
        ]);

        const byUid = new Map<string, ClassmateEntry>();

        if (leaderboardRes.status === 'fulfilled') {
          for (const d of leaderboardRes.value.docs) {
            const data = d.data() as {uid?: string; displayName?: string; gradeId?: number};
            const uid = String(data.uid || d.id);
            const name = String(data.displayName || '').trim();
            if (!uid || uid === userUid || !name || typeof data.gradeId !== 'number') continue;
            if (!isAdmin && data.gradeId !== studentGradeId) continue;
            byUid.set(uid, {uid, displayName: name, gradeId: data.gradeId});
          }
        }

        if (classmatesRes.status === 'fulfilled') {
          for (const d of classmatesRes.value.docs) {
            const data = d.data() as {uid?: string; displayName?: string; gradeId?: number};
            const uid = String(data.uid || d.id);
            const name = String(data.displayName || '').trim();
            if (!uid || uid === userUid || !name || typeof data.gradeId !== 'number') continue;
            if (!isAdmin && data.gradeId !== studentGradeId) continue;
            byUid.set(uid, {uid, displayName: name, gradeId: data.gradeId});
          }
        }

        if (!cancelled) {
          const list = Array.from(byUid.values()).sort((a, b) =>
            a.displayName.localeCompare(b.displayName, 'ar'),
          );
          setGradeClassmates(list);
        }
      } catch (err) {
        console.error('Load classmates error:', err);
      }
    };

    void loadClassmates();
    return () => {
      cancelled = true;
    };
  }, [authReady, profileReady, userUid, isAdmin, studentGradeId]);

  const visibleItems = useMemo(
    () =>
      (isAdmin ? items : items.filter((n) => !hiddenIds.has(n.id))).filter((n) => {
        if (typeFilter === 'all') return true;
        if (typeFilter === 'unread') return !readIds.has(n.id);
        return n.type === typeFilter;
      }),
    [items, hiddenIds, isAdmin, typeFilter, readIds],
  );

  const markRead = useCallback(async (notifId: string) => {
    if (isAdmin || !user?.emailVerified || readIds.has(notifId)) return;
    setReadIds((p) => new Set(p).add(notifId));
    if (isViewAsSandbox) return;
    try {
      await setDoc(doc(db, 'notificationReads', makeSafeId(`${user.uid}_${notifId}`)), {
        uid: user.uid,
        notifId,
        readAt: serverTimestamp(),
      });
    } catch {
      // ignore
    }
  }, [isAdmin, user, readIds, isViewAsSandbox]);

  useEffect(() => {
    if (!targetNotifId || loading || visibleItems.length === 0) return;
    const key = `${targetNotifId}:${targetCommentId || ''}`;
    if (scrolledNotifRef.current === key) return;
    const exists = visibleItems.some((n) => n.id === targetNotifId);
    if (!exists) return;
    scrolledNotifRef.current = key;
    if (!isAdmin && !readIds.has(targetNotifId)) {
      void markRead(targetNotifId);
    }
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`notif-card-${targetNotifId}`);
      if (el) {
        el.scrollIntoView({behavior: 'smooth', block: 'center'});
        setHighlightedNotifId(targetNotifId);
        window.setTimeout(() => {
          setHighlightedNotifId((curr) => (curr === targetNotifId ? null : curr));
        }, 3200);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [targetNotifId, targetCommentId, loading, visibleItems, isAdmin, readIds, markRead]);

  const markAllRead = async () => {
    if (isAdmin || !user?.emailVerified) return;
    const unread = visibleItems.filter((n) => !readIds.has(n.id));
    if (unread.length === 0) return;
    for (const n of unread) {
      await markRead(n.id);
    }
    showToast('تم تحديد جميع الإشعارات كمقروءة', 'success');
  };

  // Student hides/deletes ONLY from their own view; Admin deletes for everyone
  const handleDeleteNotification = async (notifId: string) => {
    if (!user || deletingNotifId) return;
    if (isViewAsSandbox) {
      setHiddenIds((prev) => new Set(prev).add(notifId));
      setConfirmDeleteNotifId(null);
      showToast('وضع المحاكاة (حساب جديد): تم إخفاء الإشعار للمعاينة فقط دون حفظ.', 'info');
      return;
    }
    if (!isAdmin && !user.emailVerified) {
      showToast('يجب توثيق البريد الإلكتروني أولًا.', 'error');
      return;
    }

    setDeletingNotifId(notifId);
    setConfirmDeleteNotifId(null);

    try {
      if (isFullAdmin) {
        await deleteDoc(doc(db, 'notifications', notifId));
        showToast('تم حذف الإشعار عن الجميع بنجاح', 'success');
      } else if (!isAdmin) {
        await setDoc(doc(db, 'notificationHidden', makeSafeId(`${user.uid}_${notifId}`)), {
          uid: user.uid,
          notifId,
          hiddenAt: serverTimestamp(),
        });
        setHiddenIds((prev) => new Set(prev).add(notifId));
        if (!readIds.has(notifId)) {
          void markRead(notifId);
        }
        showToast('تم حذف الإشعار من عندك فقط', 'info');
      }
    } catch (err) {
      console.error('Delete notification error:', err);
      showToast('تعذر حذف الإشعار، حاول مرة أخرى.', 'error');
    } finally {
      setDeletingNotifId(null);
    }
  };

  const handleToggleBlockStudent = useCallback(
    async (params: {
      uid: string;
      studentName: string;
      gradeId?: number;
      currentlyBlocked: boolean;
    }) => {
      if (!user || !isFullAdmin || isViewAsSandbox) return;
      try {
        if (params.currentlyBlocked) {
          await deleteDoc(doc(db, 'notificationBlocks', params.uid));
          showToast(`تم إلغاء حجب ${params.studentName} بنجاح`, 'success');
        } else {
          const payload: Record<string, unknown> = {
            uid: params.uid,
            studentName: (params.studentName || 'طالب').trim().slice(0, 100),
            reason: 'حجب من التفاعل والتعليق على الإشعارات',
            blockedBy: user.uid,
            createdAt: serverTimestamp(),
          };
          if (typeof params.gradeId === 'number' && isSupportedGrade(params.gradeId)) {
            payload.gradeId = params.gradeId;
          }
          await setDoc(doc(db, 'notificationBlocks', params.uid), payload);
          showToast(`تم حجب ${params.studentName} من التفاعل والتعليق`, 'success');
        }
      } catch (err) {
        console.error('Toggle block student error:', err);
        showToast('تعذر تحديث حالة الحجب، حاول مرة أخرى.', 'error');
      }
    },
    [user, isFullAdmin, showToast],
  );

  if (!authReady) {
    return (
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
        <div className="h-10 w-48 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-52 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">الإشعارات</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">سجّل الدخول لعرض إشعارات صفّك الدراسي ونتائج التصحيح.</p>
        <button onClick={() => void loginWithGoogle()} className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer">
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  const canDeleteNotif = !isAdmin || isFullAdmin;

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">الإشعارات</h1>
            {!isAdmin && unreadCount > 0 && (
              <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[#0B57D0] px-2 text-xs font-bold font-mono tabular-nums text-white">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isAdmin
              ? 'سجل الإشعارات والتنويهات الصادرة على المنصة مع كامل صلاحيات الإدارة والحجب والحذف للجميع.'
              : 'جميع إشعاراتك محفوظة هنا، ويمكنك التفاعل والتعليق والرد وحذف أي إشعار من عندك فقط.'}
          </p>
        </div>
        {!isAdmin && unreadCount > 0 && (
          <button
            onClick={() => void markAllRead()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <CheckCheck className="w-4 h-4" />
            تحديد الكل كمقروء
          </button>
        )}
      </div>

      <PushNotificationsPanel compact />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
        <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {[
            {id: 'all', label: 'الكل'},
            ...(!isAdmin ? [{id: 'unread', label: unreadCount > 0 ? `غير مقروء (${unreadCount})` : 'غير مقروء'}] : []),
            {id: 'new_exam', label: 'امتحانات'},
            {id: 'live_session', label: 'حصص مباشرة'},
            {id: 'manual_grade', label: 'تصحيح يدوي'},
            {id: 'ai_graded', label: 'تصحيح ذكي'},
            {id: 'reply_mention', label: 'ردود'},
            {id: 'print_order', label: 'طباعة'},
            {id: 'announcement', label: 'عام'},
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTypeFilter(tab.id)}
              className={`min-h-[36px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg border px-3 py-1.5 font-semibold cursor-pointer ${
                typeFilter === tab.id
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowPrefs((v) => !v)}
          className="min-h-[36px] w-full sm:w-auto shrink-0 rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          {showPrefs ? 'إخفاء التفضيلات' : 'تفضيلات وساعات الهدوء'}
        </button>
      </div>

      {showPrefs && (
        <NotificationPrefsPanel
          prefs={prefs}
          onChange={(next) => {
            setPrefs(next);
            saveNotificationPrefs(next);
            showToast('تم حفظ تفضيلات الإشعارات', 'success');
          }}
        />
      )}

      {loading ? (
        <div className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : visibleItems.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-12 text-center space-y-2">
          <Bell className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد إشعارات حاليًا</h2>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {visibleItems.map((n) => {
            const isUnreadStudent = !isAdmin && !readIds.has(n.id);
            const isConfirmingDelete = confirmDeleteNotifId === n.id;
            const isHighlighted = highlightedNotifId === n.id;
            return (
              <div
                id={`notif-card-${n.id}`}
                key={n.id}
                onClick={isAdmin ? undefined : () => void markRead(n.id)}
                className={`p-4 sm:p-5 transition-colors ${
                  isHighlighted
                    ? 'bg-amber-50/80 dark:bg-amber-950/30 ring-2 ring-inset ring-amber-400/70'
                    : isAdmin
                      ? 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                      : isUnreadStudent
                        ? 'cursor-pointer bg-slate-100 dark:bg-slate-800/75 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                        : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/30'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      {isUnreadStudent && (
                        <span className="inline-flex items-center gap-1 font-bold text-[#0B57D0] dark:text-blue-400">
                          <span className="h-2 w-2 rounded-full bg-[#0B57D0] dark:bg-blue-400" />
                          جديد ·
                        </span>
                      )}
                      <span className={isUnreadStudent ? 'font-bold text-slate-700 dark:text-slate-300' : ''}>
                        {formatArabicDate(n.createdAt)}
                      </span>
                    </div>
                    <h2
                      className={`text-sm ${
                        isUnreadStudent
                          ? 'font-extrabold text-slate-950 dark:text-white'
                          : 'font-semibold text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {n.title}
                    </h2>
                    <p
                      className={`text-sm ${
                        isUnreadStudent
                          ? 'font-bold text-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {n.body}
                    </p>
                  </div>

                  <div
                    className="flex items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {n.link && (
                      <Link
                        to={n.link}
                        className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
                      >
                        عرض التفاصيل
                      </Link>
                    )}

                    {canDeleteNotif && (
                      isConfirmingDelete ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingNotifId === n.id}
                            onClick={() => void handleDeleteNotification(n.id)}
                            className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                          >
                            {isFullAdmin ? 'حذف للجميع' : 'حذف من عندي'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteNotifId(null)}
                            className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                          >
                            إلغاء
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteNotifId(n.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:border-red-900 dark:hover:bg-red-950/30 cursor-pointer transition-colors"
                          title={isFullAdmin ? 'حذف الإشعار عن جميع الطلاب' : 'حذف الإشعار من عندي فقط'}
                          aria-label={isFullAdmin ? 'حذف الإشعار عن الجميع' : 'حذف الإشعار من عندي'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">
                            {isFullAdmin ? 'حذف للجميع' : 'حذف'}
                          </span>
                        </button>
                      )
                    )}
                  </div>
                </div>

                <NotificationEngagement
                  notifId={n.id}
                  notifTitle={n.title}
                  user={user}
                  isAdmin={isAdmin}
                  isFullAdmin={isFullAdmin}
                  userRoleTag={
                    adminRole === 'admin'
                      ? 'admin'
                      : adminRole === 'viewer'
                        ? 'viewer'
                        : isTeacher
                          ? 'teacher'
                          : isLibrarian
                            ? 'librarian'
                            : 'student'
                  }
                  displayName={
                    isStaff
                      ? adminDisplayName || user.displayName || (isTeacher ? 'المعلم' : isLibrarian ? 'المكتبة' : 'إدارة المنصة')
                      : profile?.displayName || user.displayName || 'طالب'
                  }
                  photoURL={
                    isStaff
                      ? adminPhotoURL || user.photoURL || ''
                      : profile?.photoURL || user.photoURL || ''
                  }
                  studentGradeId={!isStaff ? profile?.gradeId : null}
                  gradeClassmates={gradeClassmates}
                  isCurrentUserBlocked={!isStaff && isCurrentUserBlocked}
                  blockedUids={isAdmin ? blockedUids : undefined}
                  onToggleBlockStudent={isFullAdmin ? handleToggleBlockStudent : undefined}
                  onStudentInteract={isStaff ? undefined : () => void markRead(n.id)}
                  defaultOpenComments={n.id === targetNotifId && Boolean(targetCommentId)}
                  initialHighlightCommentId={n.id === targetNotifId ? targetCommentId : null}
                  showToast={showToast}
                />
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
};
