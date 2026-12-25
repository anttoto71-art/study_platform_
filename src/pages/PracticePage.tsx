import React, {useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowDown, ArrowUp, CheckCircle2, RotateCcw, XCircle} from 'lucide-react';
import {collection, doc, limit, onSnapshot, query, serverTimestamp, updateDoc, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {MistakeLog} from '../types';
import {normalizeArabicSearch} from '../utils/arabic';
import {incrementPracticeCompleted} from '../utils/storage';
import {getSrStageLabel, isSrDueToday, recordSrReview} from '../utils/studyEnhancements';
import {useSEO} from '../utils/seo';
import {matchesSubjectName, SubjectBar} from '../components/SubjectBar';

export const PracticePage: React.FC = () => {
  const {user, authReady, loginWithGoogle, showToast, activeSubjectNames} = useApp();
  const [mistakes, setMistakes] = useState<MistakeLog[]>([]);
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [correctMap, setCorrectMap] = useState<Record<string, boolean>>({});
  const [srFilter, setSrFilter] = useState<'all' | 'due' | 'repeated'>('all');
  const [srTick, setSrTick] = useState(0);

  useSEO({
    title: 'تدريب على الأخطاء',
    description: 'تدرب على الأسئلة الموضوعية التي أخطأت فيها سابقًا دون التأثير على نتائجك الرسمية أو لوحة الشرف.',
    path: '/practice',
  });

  const [reloadKey, setReloadKey] = useState(0);
  const loadMistakes = () => setReloadKey((k) => k + 1);
  const userUid = user?.uid ?? null;

  useEffect(() => {
    if (!authReady) return;
    if (!userUid) {
      setMistakes([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const unsub = onSnapshot(
      query(
        collection(db, 'mistakeLogs'),
        where('uid', '==', userUid),
        where('mastered', '==', false),
        limit(50),
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<MistakeLog, 'id'>)}))
          .sort((a, b) => b.wrongCount - a.wrongCount);
        setMistakes(list);
        setAnswers((prev) => {
          const next = {...prev};
          for (const m of list) {
            if (m.questionType === 'order' && m.options.length > 0 && !(m.id in next)) {
              next[m.id] = [...m.options].reverse().join(' | ');
            }
          }
          return next;
        });
        setLoading(false);
      },
      () => {
        setMistakes([]);
        setLoading(false);
      },
    );
    return unsub;
  }, [authReady, userUid, reloadKey]);

  const dueTodayCount = useMemo(
    () => mistakes.filter((m) => matchesSubjectName(m.subject, subjectFilter) && isSrDueToday(m.id)).length,
    [mistakes, subjectFilter, srTick],
  );

  const visibleMistakes = useMemo(
    () =>
      mistakes
        .filter((m) => matchesSubjectName(m.subject, subjectFilter))
        .filter((m) => {
          if (srFilter === 'due') return isSrDueToday(m.id);
          if (srFilter === 'repeated') return m.wrongCount >= 2;
          return true;
        })
        .slice(0, 10),
    [mistakes, subjectFilter, srFilter, srTick],
  );

  const checkAnswer = async (m: MistakeLog) => {
    const studentAnswer = (answers[m.id] || '').trim();
    if (!studentAnswer) {
      showToast('اختر أو رتّب إجابتك أولًا.', 'info');
      return;
    }

    let ok = false;
    if (m.questionType === 'order') {
      const s = studentAnswer.split('|').map(normalizeArabicSearch).join('|');
      const t = m.correctAnswer.split('|').map(normalizeArabicSearch).join('|');
      ok = s === t;
    } else {
      ok = normalizeArabicSearch(studentAnswer) === normalizeArabicSearch(m.correctAnswer);
    }

    setChecked((p) => ({...p, [m.id]: true}));
    setCorrectMap((p) => ({...p, [m.id]: ok}));

    try {
      recordSrReview(m.id, ok);
      setSrTick((t) => t + 1);
      if (ok) {
        await updateDoc(doc(db, 'mistakeLogs', m.id), {
          mastered: true,
          updatedAt: serverTimestamp(),
        });
        incrementPracticeCompleted(1);
        showToast('أحسنت! تمت إزالة السؤال من قائمة الأخطاء.', 'success');
      } else {
        await updateDoc(doc(db, 'mistakeLogs', m.id), {
          wrongCount: Math.min(999, m.wrongCount + 1),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // non-blocking update
    }
  };

  const moveOrder = (m: MistakeLog, idx: number, dir: -1 | 1) => {
    const list = (answers[m.id] || m.options.join(' | '))
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const copy = [...list];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    setAnswers((p) => ({...p, [m.id]: copy.join(' | ')}));
  };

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
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">تدريب على الأخطاء</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          سجّل الدخول لعرض الأسئلة الموضوعية التي أخطأت فيها سابقًا والتدرب عليها حتى إتقانها.
        </p>
        <button
          onClick={() => void loginWithGoogle()}
          className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">تدريب على الأخطاء</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            جلسة من حتى 10 أسئلة (الأكثر خطأً أولًا). التدريب لا يؤثر على درجاتك الرسمية أو لوحة الشرف.
          </p>
        </div>
        <button
          onClick={() => {
            setChecked({});
            setCorrectMap({});
            void loadMistakes();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          تحديث القائمة
        </button>
      </div>

      <SubjectBar
        subjects={activeSubjectNames}
        selectedSubject={subjectFilter}
        onSelect={setSubjectFilter}
        label="تصفية التدريب حسب المادة:"
      />

      <div className="flex flex-nowrap sm:flex-wrap items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 text-xs">
        <button
          type="button"
          onClick={() => setSrFilter('all')}
          className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg border px-3 py-1.5 font-semibold cursor-pointer ${
            srFilter === 'all'
              ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          كل الأخطاء ({mistakes.filter((m) => matchesSubjectName(m.subject, subjectFilter)).length})
        </button>
        <button
          type="button"
          onClick={() => setSrFilter('due')}
          className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg border px-3 py-1.5 font-semibold cursor-pointer ${
            srFilter === 'due'
              ? 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          مستحق اليوم بالتكرار المتباعد ({dueTodayCount})
        </button>
        <button
          type="button"
          onClick={() => setSrFilter('repeated')}
          className={`min-h-[38px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg border px-3 py-1.5 font-semibold cursor-pointer ${
            srFilter === 'repeated'
              ? 'border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          الأكثر تكرارًا (2+)
        </button>
      </div>

      {loading ? (
        <div className="h-48 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : visibleMistakes.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-12 text-center space-y-3">
          <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            {subjectFilter === 'all' ? 'لا توجد أخطاء معلّقة حاليًا' : `لا توجد أخطاء معلّقة في مادة ${subjectFilter}`}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            أحسنت! أتممت جميع الأسئلة السابقة بنجاح أو لم تحل امتحانات بها أخطاء موضوعية بعد.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {subjectFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setSubjectFilter('all')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                عرض كل المواد
              </button>
            )}
            <Link to="/exams" className="inline-block rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white">
              الانتقال للامتحانات
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {visibleMistakes.map((m, idx) => {
            const isChecked = checked[m.id];
            const isOk = correctMap[m.id];
            const orderItems =
              m.questionType === 'order'
                ? (answers[m.id] || m.options.join(' | '))
                    .split('|')
                    .map((s) => s.trim())
                    .filter(Boolean)
                : [];

            return (
              <section
                key={m.id}
                className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>سؤال {idx + 1} · {m.subject} · تكرر الخطأ {m.wrongCount} مرة</span>
                      {(() => {
                        const sr = getSrStageLabel(m.id);
                        return (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              sr.tone === 'due'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                : sr.tone === 'scheduled'
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                                  : 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                            }`}
                          >
                            {sr.label}
                          </span>
                        );
                      })()}
                    </div>
                    <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-relaxed break-words">{m.prompt}</h2>
                  </div>
                </div>

                {m.questionType !== 'order' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(m.options.length > 0 ? m.options : ['صح', 'خطأ']).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        disabled={isChecked && isOk}
                        onClick={() => setAnswers((p) => ({...p, [m.id]: opt}))}
                        className={`min-h-[46px] text-right rounded-xl sm:rounded-lg border px-4 py-2.5 text-sm font-medium cursor-pointer transition-colors break-words ${
                          answers[m.id] === opt
                            ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 font-semibold'
                            : 'border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {orderItems.map((it, itemIdx) => (
                      <div
                        key={`${it}_${itemIdx}`}
                        className="flex items-center justify-between gap-3 rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm min-w-0"
                      >
                        <span className="text-slate-900 dark:text-white min-w-0 break-words">
                          <span className="font-mono text-xs text-slate-500 ml-2">{itemIdx + 1}.</span>
                          {it}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => moveOrder(m, itemIdx, -1)}
                            disabled={itemIdx === 0 || (isChecked && isOk)}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 dark:border-slate-600 disabled:opacity-30 cursor-pointer"
                            aria-label="نقل لأعلى"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => moveOrder(m, itemIdx, 1)}
                            disabled={itemIdx === orderItems.length - 1 || (isChecked && isOk)}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 dark:border-slate-600 disabled:opacity-30 cursor-pointer"
                            aria-label="نقل لأسفل"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    disabled={isChecked && isOk}
                    onClick={() => void checkAnswer(m)}
                    className="min-h-[42px] w-full sm:w-auto rounded-xl sm:rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer"
                  >
                    تحقق من الإجابة
                  </button>

                  {isChecked && (
                    <div
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                        isOk ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {isOk ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          صحيح! تم إتقان هذا السؤال
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4" />
                          غير صحيح — الإجابة الصحيحة: {m.correctAnswer}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
};
