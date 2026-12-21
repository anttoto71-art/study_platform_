import React, {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Bell, CheckCheck} from 'lucide-react';
import {collection, doc, limit, onSnapshot, query, serverTimestamp, setDoc, where} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {NotificationItem} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {subscribeToUserNotifications} from '../utils/notificationQueries';
import {NotificationEngagement} from '../components/NotificationEngagement';

export const NotificationsPage: React.FC = () => {
  const {user, authReady, profileReady, profile, isAdmin, isFullAdmin, unreadCount, refreshUnreadCount, loginWithGoogle, showToast} = useApp();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);

  useSEO({
    title: 'الإشعارات',
    description: 'تابع إشعارات الامتحانات الجديدة ونتائج التصحيح اليدوي وتصحيح الأسئلة المقالية بالذكاء الاصطناعي.',
    path: '/notifications',
  });

  const userUid = user?.uid ?? null;
  const studentGradeId = !isAdmin && profile ? profile.gradeId : null;

  useEffect(() => {
    if (!authReady) return;
    if (!userUid) {
      setItems([]);
      setReadIds(new Set());
      setLoading(false);
      return;
    }
    if (!profileReady) {
      setLoading(true);
      return;
    }
    setLoading(true);

    const unsubNotifs = subscribeToUserNotifications({
      uid: userUid,
      isAdmin,
      gradeId: studentGradeId,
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
      return () => {
        unsubNotifs();
      };
    }

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(300)),
      (readSnap) => {
        setReadIds(new Set(readSnap.docs.map((d) => String(d.data().notifId))));
      },
      (err) => {
        console.error('NotificationsPage reads error:', err);
      },
    );

    return () => {
      unsubNotifs();
      unsubReads();
    };
  }, [authReady, profileReady, userUid, studentGradeId, isAdmin]);

  const markRead = async (notifId: string) => {
    if (isAdmin || !user?.emailVerified || readIds.has(notifId)) return;
    setReadIds((p) => new Set(p).add(notifId));
    try {
      await setDoc(doc(db, 'notificationReads', makeSafeId(`${user.uid}_${notifId}`)), {
        uid: user.uid,
        notifId,
        readAt: serverTimestamp(),
      });
      void refreshUnreadCount();
    } catch {
      // ignore
    }
  };

  const markAllRead = async () => {
    if (isAdmin || !user?.emailVerified) return;
    const unread = items.filter((n) => !readIds.has(n.id));
    if (unread.length === 0) return;
    for (const n of unread) {
      await markRead(n.id);
    }
    showToast('تم تحديد جميع الإشعارات كمقروءة', 'success');
  };

  if (!authReady) {
    return (
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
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

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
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
              ? 'سجل الإشعارات والتنويهات الصادرة على المنصة.'
              : 'جميع إشعاراتك محفوظة هنا بشكل دائم منذ إنشاء حسابك.'}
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

      {loading ? (
        <div className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-2">
          <Bell className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد إشعارات حاليًا</h2>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {items.map((n) => {
            const isUnreadStudent = !isAdmin && !readIds.has(n.id);
            return (
              <div
                key={n.id}
                onClick={isAdmin ? undefined : () => void markRead(n.id)}
                className={`p-5 transition-colors ${
                  isAdmin
                    ? 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                    : isUnreadStudent
                      ? 'cursor-pointer bg-slate-100 dark:bg-slate-800/75 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                      : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/30'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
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
                  {n.link && (
                    <Link
                      to={n.link}
                      onClick={(e) => e.stopPropagation()}
                      className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                    >
                      عرض التفاصيل
                    </Link>
                  )}
                </div>

                <NotificationEngagement
                  notifId={n.id}
                  notifTitle={n.title}
                  user={user}
                  isAdmin={isAdmin}
                  isFullAdmin={isFullAdmin}
                  displayName={
                    isAdmin
                      ? user.displayName || 'إدارة المنصة'
                      : profile?.displayName || user.displayName || 'طالب'
                  }
                  studentGradeId={!isAdmin ? profile?.gradeId : null}
                  onStudentInteract={isAdmin ? undefined : () => void markRead(n.id)}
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
