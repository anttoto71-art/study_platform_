import React, {useMemo, useState} from 'react';
import {AlertTriangle, Shuffle, Sparkles} from 'lucide-react';
import {collection, doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {
  getGradeName,
  GRADES,
  type ExamQuestion,
  type ExamType,
  type QuestionBankItem,
} from '../types';
import {normalizeArabicSearch} from '../utils/arabic';

interface Props {
  bankItems: QuestionBankItem[];
  subjects: string[];
  allowedGrades?: number[];
  actorUid: string;
  actorName: string;
  isTeacher: boolean;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export const QuestionBankExamGenerator: React.FC<Props> = ({
  bankItems,
  subjects,
  allowedGrades,
  actorUid,
  actorName,
  isTeacher,
  onAudit,
  showToast,
}) => {
  const availableGrades = allowedGrades && allowedGrades.length > 0 ? allowedGrades : GRADES.map((g) => g.id);
  const [title, setTitle] = useState('');
  const [gradeId, setGradeId] = useState(availableGrades[0] || 4);
  const [subject, setSubject] = useState(subjects[0] || 'عربي');
  const [examType, setExamType] = useState<ExamType>('lesson');
  const [durationMinutes, setDurationMinutes] = useState(20);
  const [easyCount, setEasyCount] = useState(3);
  const [mediumCount, setMediumCount] = useState(4);
  const [hardCount, setHardCount] = useState(3);
  const [generating, setGenerating] = useState(false);

  const pool = useMemo(() => {
    const normSub = normalizeArabicSearch(subject);
    return bankItems.filter(
      (q) => q.gradeId === gradeId && normalizeArabicSearch(q.subject) === normSub,
    );
  }, [bankItems, gradeId, subject]);

  const counts = useMemo(
    () => ({
      easy: pool.filter((q) => (q.difficulty || 'medium') === 'easy').length,
      medium: pool.filter((q) => (q.difficulty || 'medium') === 'medium').length,
      hard: pool.filter((q) => (q.difficulty || 'medium') === 'hard').length,
    }),
    [pool],
  );

  const requestedTotal = easyCount + mediumCount + hardCount;

  const handleGenerate = async () => {
    const cleanTitle = title.trim() || `امتحان ${subject} — ${getGradeName(gradeId)}`;
    if (requestedTotal < 1) {
      showToast('اختر سؤالًا واحدًا على الأقل لتوليد الامتحان.', 'error');
      return;
    }

    const pickedEasy = shuffle(pool.filter((q) => (q.difficulty || 'medium') === 'easy')).slice(0, easyCount);
    const pickedMedium = shuffle(pool.filter((q) => (q.difficulty || 'medium') === 'medium')).slice(0, mediumCount);
    const pickedHard = shuffle(pool.filter((q) => (q.difficulty || 'medium') === 'hard')).slice(0, hardCount);
    const combined = [...pickedEasy, ...pickedMedium, ...pickedHard];

    // Deduplicate by normalized prompt
    const seen = new Set<string>();
    const unique: QuestionBankItem[] = [];
    for (const q of combined) {
      const k = normalizeArabicSearch(q.prompt);
      if (seen.has(k)) continue;
      seen.add(k);
      unique.push(q);
    }

    const limited = unique.slice(0, 50);
    if (limited.length === 0) {
      showToast('لا توجد أسئلة مطابقة لهذا الصف والمادة في بنك الأسئلة.', 'error');
      return;
    }

    const safeTitle = (cleanTitle.length >= 2 ? cleanTitle : `امتحان ${subject}`).slice(0, 180);

    setGenerating(true);
    try {
      const questions: ExamQuestion[] = limited.map((q, idx) => ({
        id: `q_${idx + 1}_${q.id.slice(0, 6)}`,
        type: q.type,
        prompt: q.prompt,
        options: Array.isArray(q.options) ? q.options : [],
        correctAnswer: q.correctAnswer,
        marks: Math.max(0.5, Number(q.marks) || 1),
        ...(q.section ? {section: q.section} : {}),
        ...(q.explanation ? {explanation: q.explanation} : {}),
      }));
      const rawTotalMarks = questions.reduce((s, q) => s + q.marks, 0);
      const totalMarks = Math.min(1000, Math.max(1, rawTotalMarks));
      const safeDuration = Math.round(Math.max(5, Math.min(300, Number(durationMinutes) || 20)));
      const ref = doc(collection(db, 'exams'));
      await setDoc(ref, {
        title: safeTitle,
        examType,
        gradeId,
        subject: subject.trim().slice(0, 80),
        durationMinutes: safeDuration,
        totalMarks,
        questionsCount: questions.length,
        questions,
        shuffleQuestions: true,
        shuffleOptions: true,
        singleAttempt: examType === 'timed',
        isPublished: false,
        visibility: isTeacher ? 'teacher_students' : 'public',
        ...(isTeacher ? {teacherUid: actorUid, teacherName: actorName.slice(0, 120)} : {}),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        'generate_exam_from_bank',
        'exam',
        ref.id,
        `توليد مسودة امتحان تلقائي «${cleanTitle}» (${questions.length} سؤال)`,
      );
      setTitle('');
      showToast(`تم إنشاء مسودة امتحان (${questions.length} سؤال) — راجعها وانشرها من تبويب الامتحانات.`, 'success');
    } catch (err) {
      console.error('Generate exam error:', err);
      showToast('تعذر توليد الامتحان حاليًا.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
          <Sparkles className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
          مولّد الامتحانات التلقائي من بنك الأسئلة
        </div>
        <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
          المتاح: سهل {counts.easy} · متوسط {counts.medium} · صعب {counts.hard}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="عنوان الامتحان (اختياري)"
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
        />
        <select
          value={gradeId}
          onChange={(e) => setGradeId(Number(e.target.value))}
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
        >
          {GRADES.filter((g) => availableGrades.includes(g.id)).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <select
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
        >
          {subjects.map((sub) => (
            <option key={sub} value={sub}>
              {sub}
            </option>
          ))}
        </select>
        <select
          value={examType}
          onChange={(e) => setExamType(e.target.value as ExamType)}
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
        >
          <option value="lesson">اختبار على درس</option>
          <option value="unit">اختبار على وحدة</option>
          <option value="comprehensive">اختبار شامل</option>
          <option value="models">نموذج امتحان</option>
        </select>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
        <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          <span>سهل ({counts.easy} متاح)</span>
          <input
            type="number"
            min={0}
            max={50}
            value={easyCount}
            onChange={(e) => setEasyCount(Math.max(0, Number(e.target.value) || 0))}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
          />
        </label>
        <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          <span>متوسط ({counts.medium} متاح)</span>
          <input
            type="number"
            min={0}
            max={50}
            value={mediumCount}
            onChange={(e) => setMediumCount(Math.max(0, Number(e.target.value) || 0))}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
          />
        </label>
        <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          <span>صعب ({counts.hard} متاح)</span>
          <input
            type="number"
            min={0}
            max={50}
            value={hardCount}
            onChange={(e) => setHardCount(Math.max(0, Number(e.target.value) || 0))}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
          />
        </label>
        <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          <span>المدة (دقائق)</span>
          <input
            type="number"
            min={5}
            max={240}
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(Math.max(5, Number(e.target.value) || 20))}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {pool.length === 0 ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <AlertTriangle className="w-3.5 h-3.5" />
            لا توجد أسئلة لهذا الصف والمادة في بنك الأسئلة بعد.
          </span>
        ) : (
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            سيتم إنشاء مسودة غير منشورة بدون تكرار أسئلة مع خلط تلقائي للأسئلة والاختيارات.
          </span>
        )}
        <button
          type="button"
          onClick={() => void handleGenerate()}
          disabled={generating || pool.length === 0 || requestedTotal === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer"
        >
          <Shuffle className="w-3.5 h-3.5" />
          {generating ? 'جاري التوليد...' : `توليد مسودة (${requestedTotal} سؤال)`}
        </button>
      </div>
    </div>
  );
};
