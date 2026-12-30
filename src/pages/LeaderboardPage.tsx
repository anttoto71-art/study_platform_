import React, {useEffect, useMemo, useState} from 'react';
import {Trophy} from 'lucide-react';
import {collection, getDocs, limit, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  getGradeName,
  GRADES,
  isSupportedGrade,
  type LeaderboardEntry,
  type PublicLeaderboardEntry,
} from '../types';
import {syncPublicLeaderboardEntry} from '../utils/publicPreviews';
import {useSEO} from '../utils/seo';

export const LeaderboardPage: React.FC = () => {
  const {user, authReady, profile, isAdmin, isFullAdmin, selectedGradeId, loginWithGoogle, showToast} = useApp();
  const studentGradeId = !isAdmin && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;
  const [gradeId, setGradeId] = useState(studentGradeId ?? profile?.gradeId ?? selectedGradeId);
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [publicTop, setPublicTop] = useState<PublicLeaderboardEntry[]>([]);
  const [syncingPublic, setSyncingPublic] = useState(false);
  const [sortMode, setSortMode] = useState<'avg' | 'best' | 'attempts' | 'week'>('avg');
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
    if (!authReady) return;
    if (!userUid) {
      let active = true;
      setEntries([]);
      setLoading(true);
      void getDocs(
        query(collection(db, 'publicLeaderboard'), where('gradeId', '==', effectiveGradeId), limit(30)),
      )
        .then((snap) => {
          if (!active) return;
          const list = snap.docs
            .map((d) => d.data() as PublicLeaderboardEntry)
            .filter((e) => e.attemptsCount > 0)
            .sort((a, b) => {
              if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
              return b.attemptsCount - a.attemptsCount;
            })
            .slice(0, 3);
          setPublicTop(list);
          setLoading(false);
        })
        .catch(() => {
          if (!active) return;
          setPublicTop([]);
          setLoading(false);
        });
      return () => {
        active = false;
      };
    }
    setPublicTop([]);
    setLoading(true);
    let active = true;
    void getDocs(
      query(collection(db, 'leaderboardEntries'), where('gradeId', '==', effectiveGradeId), limit(100)),
    )
      .then((snap) => {
        if (!active) return;
        const list = snap.docs
          .map((d) => d.data() as LeaderboardEntry)
          .filter((e) => !(isAdmin && e.uid === userUid))
          .sort((a, b) => {
            if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
            return b.attemptsCount - a.attemptsCount;
          });
        setEntries(list);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setEntries([]);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authReady, userUid, isAdmin, effectiveGradeId]);

  const handleSyncPublicTop = async () => {
    if (!isFullAdmin || syncingPublic) return;
    setSyncingPublic(true);
    try {
      const toSync = entries.filter((e) => e.attemptsCount > 0).slice(0, 30);
      await Promise.all(
        toSync.map((e) =>
          syncPublicLeaderboardEntry({
            uid: e.uid,
            gradeId: e.gradeId,
            avgScore: e.avgScore,
            bestScore: e.bestScore,
            attemptsCount: e.attemptsCount,
          }),
        ),
      );
      showToast(
        toSync.length > 0
          ? `تم تحديث ملخص الزوار (${toSync.length} طالب بأسماء مستعارة)`
          : 'لا توجد نتائج نشطة لهذا الصف بعد لنشرها للزوار.',
        'success',
      );
    } catch {
      showToast('تعذر تحديث ملخص لوحة الشرف للزوار.', 'error');
    } finally {
      setSyncingPublic(false);
    }
  };

  const displayedEntries = useMemo(() => {
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const base =
      sortMode === 'week'
        ? entries.filter((e) => {
            const ms = e.updatedAt?.toMillis?.() ?? (e.updatedAt?.seconds ? e.updatedAt.seconds * 1000 : 0);
            return ms >= weekAgo;
          })
        : entries;
    return [...base].sort((a, b) => {
      if (sortMode === 'best') return b.bestScore - a.bestScore || b.avgScore - a.avgScore;
      if (sortMode === 'attempts') return b.attemptsCount - a.attemptsCount || b.avgScore - a.avgScore;
      return b.avgScore - a.avgScore || b.attemptsCount - a.attemptsCount;
    });
  }, [entries, sortMode]);

  const myRank = useMemo(() => {
    if (!user) return -1;
    return displayedEntries.findIndex((e) => e.uid === user.uid);
  }, [displayedEntries, user]);

  return (
    <main className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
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

        <div className="flex flex-wrap items-center gap-2">
          {isFullAdmin && entries.length > 0 && (
            <button
              type="button"
              disabled={syncingPublic}
              onClick={() => void handleSyncPublicTop()}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {syncingPublic ? 'جاري التحديث...' : 'تحديث عرض الزوار'}
            </button>
          )}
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
      </div>

      {!authReady ? (
        <div className="h-56 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : !user ? (
        <div className="space-y-5">
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
              ))}
            </div>
          ) : publicTop.length > 0 ? (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                أوائل {getGradeName(effectiveGradeId)} (أسماء مستعارة حفاظًا على الخصوصية)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {publicTop.map((e, i) => {
                  const medalClass =
                    i === 0
                      ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/25'
                      : i === 1
                        ? 'border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/40'
                        : 'border-orange-200 dark:border-orange-800 bg-orange-50/50 dark:bg-orange-950/20';
                  return (
                    <div
                      key={`${e.aliasName}_${i}`}
                      className={`rounded-xl border p-4 flex sm:flex-col items-center justify-between sm:justify-center sm:text-center gap-2 sm:gap-1 min-w-0 ${medalClass}`}
                    >
                      <div className="flex sm:flex-col items-center gap-2.5 sm:gap-1 min-w-0">
                        <div className="text-xs font-extrabold font-mono text-slate-700 dark:text-slate-200 shrink-0">
                          #{i + 1}
                        </div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {e.aliasName}
                        </div>
                      </div>
                      <div className="flex sm:flex-col items-center gap-2 sm:gap-0.5 shrink-0">
                        <div className="text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                          {Math.round(e.avgScore)}%
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {e.attemptsCount} محاولة
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-10 text-center space-y-4">
            <Trophy className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="space-y-1.5">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {publicTop.length > 0 ? 'هل يمكنك الوصول إلى المراكز الأولى؟' : 'نافس طلاب صفك في لوحة الشرف'}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto leading-relaxed">
                سجّل الدخول بحساب Google لعرض الترتيب الكامل لصفك الدراسي، حل الامتحانات، ومتابعة مركزك لحظة بلحظة.
              </p>
            </div>
            <button
              onClick={() => void loginWithGoogle()}
              className="min-h-[44px] rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
            >
              تسجيل الدخول بحساب Google
            </button>
          </div>
        </div>
      ) : loading ? (
        <div className="h-56 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : entries.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-12 text-center space-y-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد نتائج مسجّلة لهذا الصف بعد</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">كن أول طالب يتصدر لوحة الشرف بحل أول امتحان.</p>
        </div>
      ) : (
        <>
          <div className="flex flex-nowrap sm:flex-wrap items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 text-xs">
            {(
              [
                {id: 'avg', label: 'الأعلى متوسطًا'},
                {id: 'best', label: 'أعلى درجة'},
                {id: 'attempts', label: 'الأكثر نشاطًا'},
                {id: 'week', label: 'نشط هذا الأسبوع'},
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSortMode(tab.id)}
                className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg border px-3 py-1.5 font-semibold cursor-pointer ${
                  sortMode === tab.id
                    ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {displayedEntries.length >= 1 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {displayedEntries.slice(0, 3).map((e, i) => {
                const isMe = e.uid === user.uid;
                const name = e.hideInLeaderboard && !isMe ? e.aliasName : e.displayName;
                const medalClass =
                  i === 0
                    ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/25'
                    : i === 1
                      ? 'border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/40'
                      : 'border-orange-200 dark:border-orange-800 bg-orange-50/50 dark:bg-orange-950/20';
                return (
                  <div
                    key={e.uid}
                    className={`rounded-2xl sm:rounded-xl border p-4 flex sm:flex-col items-center justify-between sm:justify-center sm:text-center gap-2 sm:gap-1 min-w-0 ${medalClass}`}
                  >
                    <div className="flex sm:flex-col items-center gap-2.5 sm:gap-1 min-w-0">
                      <div className="text-xs font-extrabold font-mono text-slate-700 dark:text-slate-200 shrink-0">
                        #{i + 1}
                      </div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{name}</div>
                    </div>
                    <div className="flex sm:flex-col items-center gap-2 sm:gap-0.5 shrink-0">
                      <div className="text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                        {Math.round(sortMode === 'best' ? e.bestScore : e.avgScore)}%
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {e.attemptsCount} محاولة
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {myRank >= 0 && (
            <div className="rounded-2xl sm:rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-2 sm:gap-4 text-sm">
              <span className="font-semibold text-slate-900 dark:text-white">
                ترتيبك الحالي في {getGradeName(effectiveGradeId)}: <strong className="font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">#{myRank + 1}</strong> من {displayedEntries.length}
              </span>
              <span className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                متوسطك: {Math.round(displayedEntries[myRank].avgScore)}% · المحاولات: {displayedEntries[myRank].attemptsCount}
              </span>
            </div>
          )}

          {/* Mobile Card List */}
          <div className="md:hidden space-y-2.5">
            {displayedEntries.map((entry, idx) => {
              const isMe = entry.uid === user.uid;
              const shownName =
                entry.hideInLeaderboard && !isMe ? entry.aliasName : entry.displayName;
              return (
                <div
                  key={entry.uid}
                  className={`rounded-2xl border p-3.5 flex items-center justify-between gap-3 min-w-0 ${
                    isMe
                      ? 'border-[#0B57D0]/50 bg-blue-50/60 dark:border-blue-500/50 dark:bg-blue-950/25'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-mono font-extrabold tabular-nums text-slate-800 dark:text-slate-200">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {shownName}
                        {isMe && <span className="mr-1.5 text-xs text-[#0B57D0] dark:text-blue-400">(أنت)</span>}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {entry.attemptsCount} محاولة · أعلى درجة {Math.round(entry.bestScore)}%
                        {entry.hideInLeaderboard && isMe ? ' · اسم مستعار' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="text-base font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400 shrink-0">
                    {Math.round(entry.avgScore)}%
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-semibold w-20 whitespace-nowrap">المركز</th>
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">الطالب</th>
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">عدد المحاولات</th>
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">أعلى درجة</th>
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">المتوسط</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {displayedEntries.map((entry, idx) => {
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
