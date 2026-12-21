import React, {useEffect, useMemo, useState} from 'react';
import {Trophy} from 'lucide-react';
import {collection, limit, onSnapshot, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {getGradeName, GRADES, isSupportedGrade, type LeaderboardEntry} from '../types';
import {useSEO} from '../utils/seo';

export const LeaderboardPage: React.FC = () => {
  const {user, authReady, profile, isAdmin, selectedGradeId, loginWithGoogle} = useApp();
  const studentGradeId = !isAdmin && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;
  const [gradeId, setGradeId] = useState(studentGradeId ?? profile?.gradeId ?? selectedGradeId);
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useSEO({
    title: 'لوحة الشرف',
    description: 'ترتيب طلاب نفس الصف الدراسي حسب الأداء مع احترام خيار إخفاء الاسم المستعار.',
    path: '/leaderboard',
  });

  useEffect(() => {
    if (studentGradeId !== null) setGradeId(studentGradeId);
    else if (profile?.gradeId) setGradeId(profile.gradeId);
  }, [studentGradeId, profile?.gradeId]);

  const effectiveGradeId = studentGradeId ?? gradeId;

  const userUid = user?.uid ?? null;
  useEffect(() => {
    if (!userUid) {
      setEntries([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const unsub = onSnapshot(
      query(collection(db, 'leaderboardEntries'), where('gradeId', '==', effectiveGradeId), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LeaderboardEntry)
          .filter((e) => !(isAdmin && e.uid === userUid))
          .sort((a, b) => {
            if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
            return b.attemptsCount - a.attemptsCount;
          });
        setEntries(list);
        setLoading(false);
      },
      () => {
        setEntries([]);
        setLoading(false);
      },
    );
    return unsub;
  }, [userUid, isAdmin, effectiveGradeId]);

  const myRank = useMemo(() => {
    if (!user) return -1;
    return entries.findIndex((e) => e.uid === user.uid);
  }, [entries, user]);

  return (
    <main className="mx-auto max-w-5xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">لوحة الشرف</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            ترتيب طلاب {getGradeName(effectiveGradeId)} حسب متوسط الدرجات.
            {isAdmin
              ? ' حساب الإدارة غير مُدرَج ضمن الطلاب أو لوحة الشرف.'
              : ' يمكنك إخفاء اسمك من الملف الشخصي ليظهر باسم مستعار.'}
          </p>
        </div>

        {studentGradeId !== null ? (
          <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            ترتيب {getGradeName(studentGradeId)}
          </span>
        ) : (
          <select
            value={effectiveGradeId}
            onChange={(e) => setGradeId(Number(e.target.value))}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
          >
            {GRADES.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {!authReady ? (
        <div className="h-56 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : !user ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-4">
          <Trophy className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm text-slate-600 dark:text-slate-300">سجّل الدخول لعرض ترتيب صفك الدراسي ومعرفة مركزك.</p>
          <button
            onClick={() => void loginWithGoogle()}
            className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer"
          >
            تسجيل الدخول بحساب Google
          </button>
        </div>
      ) : loading ? (
        <div className="h-56 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد نتائج مسجّلة لهذا الصف بعد</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">كن أول طالب يتصدر لوحة الشرف بحل أول امتحان.</p>
        </div>
      ) : (
        <>
          {myRank >= 0 && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex flex-wrap items-center justify-between gap-4 text-sm">
              <span className="font-semibold text-slate-900 dark:text-white">
                ترتيبك الحالي في {getGradeName(effectiveGradeId)}: <strong className="font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">#{myRank + 1}</strong> من {entries.length}
              </span>
              <span className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                متوسطك: {Math.round(entries[myRank].avgScore)}% · المحاولات: {entries[myRank].attemptsCount}
              </span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-semibold w-20">المركز</th>
                  <th className="py-3 px-4 font-semibold">الطالب</th>
                  <th className="py-3 px-4 font-semibold">عدد المحاولات</th>
                  <th className="py-3 px-4 font-semibold">أعلى درجة</th>
                  <th className="py-3 px-4 font-semibold">المتوسط</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {entries.map((entry, idx) => {
                  const isMe = entry.uid === user.uid;
                  const shownName =
                    entry.hideInLeaderboard && !isMe ? entry.aliasName : entry.displayName;
                  return (
                    <tr
                      key={entry.uid}
                      className={isMe ? 'bg-blue-50/50 dark:bg-blue-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}
                    >
                      <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                        #{idx + 1}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-white">
                        {shownName}
                        {isMe && <span className="mr-2 text-xs text-[#0B57D0] dark:text-blue-400">(أنت)</span>}
                        {entry.hideInLeaderboard && isMe && (
                          <span className="mr-2 text-xs text-slate-500 font-normal">(يظهر باسم مستعار للآخرين)</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {entry.attemptsCount}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {Math.round(entry.bestScore)}%
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-[#0B57D0] dark:text-blue-400">
                        {Math.round(entry.avgScore)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
};
