import React, {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, CheckCircle2, RotateCcw, XCircle} from 'lucide-react';
import {getExamTypeLabel, getGradeName, type Exam, type ExamQuestion} from '../types';
import {normalizeArabicSearch} from '../utils/arabic';

const MAX_TRIAL_QUESTIONS = 5;

interface Props {
  exam: Exam;
  onLogin: () => Promise<void>;
}

function checkObjectiveAnswer(q: ExamQuestion, studentAnswer: string): boolean {
  const cleanStudent = studentAnswer.trim();
  if (!cleanStudent) return false;
  if (q.type === 'order') {
    const normStudent = cleanStudent
      .split('|')
      .map((s) => normalizeArabicSearch(s))
      .join('|');
    const normTarget = q.correctAnswer
      .split('|')
      .map((s) => normalizeArabicSearch(s))
      .join('|');
    return normStudent === normTarget;
  }
  return normalizeArabicSearch(cleanStudent) === normalizeArabicSearch(q.correctAnswer);
}

export const GuestTrialExam: React.FC<Props> = ({exam, onLogin}) => {
  const trialQuestions = useMemo(() => {
    const all = exam.questions || [];
    const objective = all.filter((q) => q.type !== 'essay');
    const essays = all.filter((q) => q.type === 'essay');
    return [...objective, ...essays].slice(0, MAX_TRIAL_QUESTIONS);
  }, [exam.questions]);

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);

  const objectiveCount = useMemo(
    () => trialQuestions.filter((q) => q.type !== 'essay').length,
    [trialQuestions],
  );

  const result = useMemo(() => {
    if (!submitted) return null;
    let earnedMarks = 0;
    let gradableMarks = 0;
    let correctCount = 0;
    const details = trialQuestions.map((q) => {
      const studentAnswer = (answers[q.id] || '').trim();
      if (q.type === 'essay') {
        return {q, studentAnswer, isEssay: true, isCorrect: false};
      }
      gradableMarks += q.marks;
      const isCorrect = checkObjectiveAnswer(q, studentAnswer);
      if (isCorrect) {
        earnedMarks += q.marks;
        correctCount += 1;
      }
      return {q, studentAnswer, isEssay: false, isCorrect};
    });
    const percentage = gradableMarks > 0 ? Math.round((earnedMarks / gradableMarks) * 100) : 0;
    return {earnedMarks, gradableMarks, correctCount, percentage, details};
  }, [submitted, trialQuestions, answers]);

  const answeredCount = trialQuestions.filter((q) => (answers[q.id] || '').trim().length > 0).length;

  const handleReset = () => {
    setAnswers({});
    setSubmitted(false);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  if (trialQuestions.length === 0) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-14 text-center space-y-4">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{exam.title}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          سجّل الدخول بحساب Google لبدء الامتحان وحفظ إجاباتك تلقائيًا.
        </p>
        <button
          type="button"
          onClick={() => void onLogin()}
          className="min-h-[44px] rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
        >
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-4 sm:px-6 py-6 sm:py-10 space-y-6">
      <div className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>وضع التجربة المجانية بدون تسجيل</span>
          <span aria-hidden="true">·</span>
          <span>{getExamTypeLabel(exam.examType)}</span>
          <span aria-hidden="true">·</span>
          <span>{exam.subject}</span>
          <span aria-hidden="true">·</span>
          <span>{getGradeName(exam.gradeId)}</span>
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white leading-tight">
          {exam.title}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          جرّب {trialQuestions.length} من أصل {exam.questionsCount || trialQuestions.length} سؤال مع تصحيح فوري داخل المتصفح. لحفظ النتيجة والظهور في لوحة الشرف وفتح الامتحان كاملًا سجّل الدخول بحساب Google.
        </p>
      </div>

      {submitted && result ? (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-4">
            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              نتيجة التجربة السريعة
            </div>
            {objectiveCount > 0 ? (
              <>
                <div className="text-4xl font-bold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                  {result.percentage}%
                </div>
                <div className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
                  أجبت إجابة صحيحة على {result.correctCount} من {objectiveCount} سؤال موضوعي · {result.earnedMarks} / {result.gradableMarks} درجة
                </div>
              </>
            ) : (
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                تتضمن هذه التجربة أسئلة مقالية — راجع الإجابات النموذجية بالأسفل، وسجّل الدخول للتصحيح الذكي.
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => void onLogin()}
                className="min-h-[44px] rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer whitespace-nowrap"
              >
                سجّل الدخول لحفظ نتيجتك وفتح الكل
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                إعادة التجربة
              </button>
              <Link
                to="/exams"
                className="inline-flex min-h-[44px] items-center gap-1.5 px-3 py-2 text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
              >
                كل الامتحانات
                <ArrowLeft className="w-4 h-4" />
              </Link>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">مراجعة الإجابات</h2>
            <div className="space-y-3">
              {result.details.map(({q, studentAnswer, isEssay, isCorrect}, idx) => (
                <div
                  key={q.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm font-bold text-slate-900 dark:text-white leading-relaxed min-w-0">
                      <span className="font-mono tabular-nums text-slate-400 ml-1.5">{idx + 1}.</span>
                      {q.prompt}
                    </div>
                    {!isEssay && (
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-bold shrink-0 ${
                          isCorrect
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {isCorrect ? (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            صحيحة
                          </>
                        ) : (
                          <>
                            <XCircle className="w-4 h-4" />
                            غير صحيحة
                          </>
                        )}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    <div>
                      إجابتك: <span className="font-semibold text-slate-900 dark:text-white">{studentAnswer || 'لم تتم الإجابة'}</span>
                    </div>
                    <div>
                      الإجابة النموذجية:{' '}
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {q.type === 'order' ? q.correctAnswer.replace(/\|/g, ' ← ') : q.correctAnswer}
                      </span>
                    </div>
                    {q.explanation && (
                      <p className="text-slate-500 dark:text-slate-400 pt-1 leading-relaxed">{q.explanation}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            window.scrollTo({top: 0, behavior: 'smooth'});
          }}
          className="space-y-4"
        >
          {trialQuestions.map((q, idx) => {
            const val = answers[q.id] || '';
            const tfOptions = q.options && q.options.length >= 2 ? q.options : ['صح', 'خطأ'];
            return (
              <div
                key={q.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-relaxed min-w-0">
                    <span className="font-mono tabular-nums text-slate-400 ml-1.5">{idx + 1}.</span>
                    {q.prompt}
                  </h2>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                    {q.marks} درجة
                  </span>
                </div>

                {q.type === 'mcq' && q.options && q.options.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {q.options.map((opt) => {
                      const active = val === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAnswers((prev) => ({...prev, [q.id]: opt}))}
                          className={`min-h-[44px] rounded-lg border px-3.5 py-2.5 text-right text-sm font-medium transition-colors cursor-pointer ${
                            active
                              ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                ) : q.type === 'true_false' ? (
                  <div className="grid grid-cols-2 gap-2.5">
                    {tfOptions.map((opt) => {
                      const active = val === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAnswers((prev) => ({...prev, [q.id]: opt}))}
                          className={`min-h-[44px] rounded-lg border px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                ) : q.type === 'essay' ? (
                  <textarea
                    rows={3}
                    value={val}
                    onChange={(e) => setAnswers((prev) => ({...prev, [q.id]: e.target.value}))}
                    placeholder="اكتب إجابتك هنا (ستظهر لك الإجابة النموذجية بعد إنهاء التجربة)..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                ) : q.type === 'order' ? (
                  <input
                    type="text"
                    value={val}
                    onChange={(e) => setAnswers((prev) => ({...prev, [q.id]: e.target.value}))}
                    placeholder="اكتب الترتيب مفصولًا بعلامة | (مثال: الأول | الثاني | الثالث)"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                ) : (
                  <input
                    type="text"
                    value={val}
                    onChange={(e) => setAnswers((prev) => ({...prev, [q.id]: e.target.value}))}
                    placeholder="اكتب إجابتك هنا..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                )}
              </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              تمت الإجابة على {answeredCount} من {trialQuestions.length}
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                className="min-h-[44px] rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer whitespace-nowrap"
              >
                تصحيح التجربة فورًا
              </button>
              <button
                type="button"
                onClick={() => void onLogin()}
                className="min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                دخول لفتح الامتحان كاملًا
              </button>
            </div>
          </div>
        </form>
      )}
    </main>
  );
};
