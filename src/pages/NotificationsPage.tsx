import React, {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Bell, CheckCheck} from 'lucide-react';
import {collection, doc, limit, onSnapshot, query, serverTimestamp, setDoc, where} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {NotificationItem} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {useSEO} from '../utils/seo';

export const NotificationsPage: React.FC = () => {
  const {user, profile, isAdmin, refreshUnreadCount, loginWithGoogle, showToast} = useApp();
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
    if (!userUid) {
      setItems([]);
      setReadIds(new Set());
      setLoading(false);
      return;
    }
    setLoading(true);

    const unsubNotifs = onSnapshot(
      query(collection(db, 'notifications'), limit(60)),
      (notifSnap) => {
        const list = notifSnap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)}))
          .filter(
            (n) =>
              n.target === 'all' ||
              n.targetUid === userUid ||
              (!isAdmin && studentGradeId !== null && n.gradeId === studentGradeId),
          )
          .sort((a, b) => {
            const am = a.createdAt?.seconds ?? 0;
            const bm = b.createdAt?.seconds ?? 0;
            return bm - am;
          });
        setItems(list);
        setLoading(false);
      },
      () => {
        setItems([]);
        setLoading(false);
      },
    );

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(150)),
      (readSnap) => {
        setReadIds(new Set(readSnap.docs.map((d) => String(d.data().notifId))));
      },
      () => {},
    );

    return () => {
      unsubNotifs();
      unsubReads();
    };
  }, [userUid, studentGradeId, isAdmin]);

  const markRead = async (notifId: string) => {
    if (!user?.emailVerified || readIds.has(notifId)) return;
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
    if (!user?.emailVerified) return;
    const unread = items.filter((n) => !readIds.has(n.id));
    if (unread.length === 0) return;
    for (const n of unread) {
      await markRead(n.id);
    }
    showToast('تم تحديد جميع الإشعارات كمقروءة', 'success');
  };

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
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">الإشعارات</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            تنبيهات الامتحانات الجديدة ومراجعات الدرجات.
          </p>
        </div>
        <button
          onClick={() => void markAllRead()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <CheckCheck className="w-4 h-4" />
          تحديد الكل كمقروء
        </button>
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
            const isRead = readIds.has(n.id);
            return (
              <div
                key={n.id}
                onClick={() => void markRead(n.id)}
                className={`p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer transition-colors ${
                  isRead ? 'opacity-80 hover:bg-slate-50 dark:hover:bg-slate-800/30' : 'bg-blue-50/40 dark:bg-blue-950/20 hover:bg-blue-50/70'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {!isRead && <span className="font-semibold text-[#0B57D0] dark:text-blue-400">جديد ·</span>}
                    <span>{formatArabicDate(n.createdAt)}</span>
                  </div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">{n.title}</h2>
                  <p className="text-sm text-slate-600 dark:text-slate-300">{n.body}</p>
                </div>
                {n.link && (
                  <Link
                    to={n.link}
                    className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                  >
                    عرض التفاصيل
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
};
