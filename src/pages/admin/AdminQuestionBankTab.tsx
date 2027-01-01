import React, {useEffect, useMemo, useState} from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {Download, Import, Pencil, Plus, Search, Trash2, X} from 'lucide-react';
import {db} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  getGradeName,
  GRADES,
  type Exam,
  type QuestionBankItem,
  type QuestionDifficulty,
  type QuestionType,
} from '../../types';
import {normalizeArabicSearch} from '../../utils/arabic';
import {downloadCsvFile} from '../../utils/exportCsv';
import {findDuplicateQuestions} from '../../utils/studyEnhancements';
import {QuestionBankExamGenerator} from '../../components/QuestionBankExamGenerator';

interface Props {
  exams: Exam[];
  subjects: string[];
  isFullAdmin: boolean;
  isTeacher: boolean;
  actorUid: string;
  actorName: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'اختيار من متعدد',
  true_false: 'صح أو خطأ',
  order: 'ترتيب',
  essay: 'مقالي',
};

const DIFF_LABELS: Record<QuestionDifficulty, string> = {
  easy: 'سهل',
  medium: 'متوسط',
  hard: 'صعب',
};

const EMPTY_FORM = {
  type: 'mcq' as QuestionType,
  gradeId: 4,
  subject: '',
  section: '',
  prompt: '',
  optionsText: '',
  correctAnswer: '',
  explanation: '',
  marks: 1,
  difficulty: 'medium' as QuestionDifficulty,
};

export const AdminQuestionBankTab: React.FC<Props> = ({
  exams,
  subjects,
  isFullAdmin,
  isTeacher,
  actorUid,
  actorName,
  allowedSubjects,
  allowedGrades,
  onAudit,
  showToast,
}) => {
  const {isViewAsSandbox} = useApp();
  const blockSandbox = () => {
    if (!isViewAsSandbox) return false;
    showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
    return true;
  };
  const [items, setItems] = useState<QuestionBankItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<QuestionType | 'all'>('all');
  const [diffFilter, setDiffFilter] = useState<QuestionDifficulty | 'all'>('all');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(() => ({
    ...EMPTY_FORM,
    subject: subjects[0] || 'عربي',
    gradeId: allowedGrades && allowedGrades.length > 0 ? allowedGrades[0] : 4,
  }));
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showGenerator, setShowGenerator] = useState(false);
  const [showDuplicatesOnly, setShowDuplicatesOnly] = useState(false);

  const duplicateGroups = useMemo(() => findDuplicateQuestions(items), [items]);
  const duplicateIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const g of duplicateGroups) {
      for (const it of g.items) s.add(it.id);
    }
    return s;
  }, [duplicateGroups]);

  useEffect(() => {
    const q = query(
      collection(db, 'questionBank'),
      where('gradeId', '>=', 1),
      orderBy('gradeId', 'asc'),
      limit(400),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setItems(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<QuestionBankItem, 'id'>)})));
        setLoading(false);
      },
      (err) => {
        console.error('QuestionBank listener error:', err);
        setLoading(false);
      },
    );
    return unsub;
  }, []);

  const gradeOptions = useMemo(() => {
    if (isTeacher && allowedGrades && allowedGrades.length > 0) {
      return GRADES.filter((g) => allowedGrades.includes(g.id));
    }
    return GRADES;
  }, [isTeacher, allowedGrades]);

  const subjectOptions = useMemo(() => {
    if (isTeacher && allowedSubjects && allowedSubjects.length > 0) {
      return allowedSubjects;
    }
    return subjects.length > 0 ? subjects : ['عربي', 'علوم', 'رياضيات'];
  }, [isTeacher, allowedSubjects, subjects]);

  const filtered = useMemo(() => {
    const q = normalizeArabicSearch(searchText);
    return items.filter((it) => {
      if (gradeFilter !== 'all' && it.gradeId !== gradeFilter) return false;
      if (subjectFilter !== 'all' && it.subject !== subjectFilter) return false;
      if (typeFilter !== 'all' && it.type !== typeFilter) return false;
      if (diffFilter !== 'all' && (it.difficulty || 'medium') !== diffFilter) return false;
      if (showDuplicatesOnly && !duplicateIdSet.has(it.id)) return false;
      if (q) {
        const hay = normalizeArabicSearch(`${it.prompt} ${it.section || ''} ${it.subject} ${it.correctAnswer}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, searchText, gradeFilter, subjectFilter, typeFilter, diffFilter, showDuplicatesOnly, duplicateIdSet]);

  const openCreate = () => {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      subject: subjectOptions[0] || 'عربي',
      gradeId: gradeOptions[0]?.id ?? 4,
    });
    setShowForm(true);
  };

  const openEdit = (item: QuestionBankItem) => {
    setEditingId(item.id);
    setForm({
      type: item.type,
      gradeId: item.gradeId,
      subject: item.subject,
      section: item.section || '',
      prompt: item.prompt,
      optionsText: (item.options || []).join('\n'),
      correctAnswer: item.correctAnswer,
      explanation: item.explanation || '',
      marks: item.marks,
      difficulty: item.difficulty || 'medium',
    });
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockSandbox()) return;
    if (!form.prompt.trim() || !form.subject.trim()) {
      showToast('اكتب نص السؤال والمادة.', 'error');
      return;
    }
    const options =
      form.type === 'true_false'
        ? ['صح', 'خطأ']
        : form.type === 'essay'
          ? []
          : form.optionsText
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 10);

    setSaving(true);
    try {
      const payload = {
        type: form.type,
        gradeId: Number(form.gradeId),
        subject: form.subject.trim().slice(0, 80),
        section: form.section.trim().slice(0, 120),
        prompt: form.prompt.trim().slice(0, 1000),
        options,
        correctAnswer: form.correctAnswer.trim().slice(0, 1000),
        explanation: form.explanation.trim().slice(0, 600),
        marks: Math.max(0.5, Math.min(100, Number(form.marks) || 1)),
        difficulty: form.difficulty,
        teacherName: actorName.slice(0, 120),
      };

      if (editingId) {
        await updateDoc(doc(db, 'questionBank', editingId), {
          ...payload,
          updatedAt: serverTimestamp(),
        });
        await onAudit('update_bank_question', 'questionBank', editingId, `تعديل سؤال في بنك الأسئلة (${payload.subject})`);
        showToast('تم تحديث السؤال بنجاح', 'success');
      } else {
        const ref = doc(collection(db, 'questionBank'));
        await setDoc(ref, {
          ...payload,
          createdBy: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await onAudit('create_bank_question', 'questionBank', ref.id, `إضافة سؤال لبنك الأسئلة (${payload.subject})`);
        showToast('تمت إضافة السؤال إلى بنك الأسئلة', 'success');
      }
      setShowForm(false);
    } catch (err) {
      console.error('Save bank question error:', err);
      showToast('تعذر حفظ السؤال. تأكد من الصلاحيات.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: QuestionBankItem) => {
    if (blockSandbox()) return;
    try {
      await deleteDoc(doc(db, 'questionBank', item.id));
      await onAudit('delete_bank_question', 'questionBank', item.id, `حذف سؤال من بنك الأسئلة (${item.subject})`);
      showToast('تم حذف السؤال', 'info');
    } catch {
      showToast('لا تملك صلاحية حذف هذا السؤال.', 'error');
    }
  };

  const handleImportFromExam = async (examId: string) => {
    if (blockSandbox()) return;
    const ex = exams.find((e) => e.id === examId);
    if (!ex) return;
    setImporting(true);
    try {
      const existingPrompts = new Set(items.map((it) => normalizeArabicSearch(it.prompt)));
      let added = 0;
      for (const q of ex.questions) {
        const key = normalizeArabicSearch(q.prompt);
        if (!key || existingPrompts.has(key)) continue;
        existingPrompts.add(key);
        await setDoc(doc(collection(db, 'questionBank')), {
          type: q.type,
          gradeId: ex.gradeId,
          subject: ex.subject,
          section: (q.section || ex.title).slice(0, 120),
          prompt: q.prompt.slice(0, 1000),
          options: (q.options || []).slice(0, 10),
          correctAnswer: (q.correctAnswer || '').slice(0, 1000),
          explanation: (q.explanation || '').slice(0, 600),
          marks: Math.max(0.5, Math.min(100, Number(q.marks) || 1)),
          difficulty: 'medium',
          teacherName: (ex.teacherName || actorName).slice(0, 120),
          createdBy: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        added += 1;
      }
      await onAudit('import_exam_to_bank', 'questionBank', ex.id, `استيراد ${added} سؤال من "${ex.title}"`);
      showToast(added > 0 ? `تم استيراد ${added} سؤال جديد إلى البنك` : 'كل أسئلة هذا الامتحان موجودة بالفعل في البنك', 'success');
    } catch {
      showToast('تعذر استيراد الأسئلة.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const exportCsv = () => {
    downloadCsvFile({
      filename: 'بنك_الأسئلة.csv',
      headers: ['الصف', 'المادة', 'القسم/الوحدة', 'النوع', 'الصعوبة', 'السؤال', 'الإجابة النموذجية', 'الشرح', 'الدرجة'],
      rows: filtered.map((q) => [
        getGradeName(q.gradeId),
        q.subject,
        q.section || '',
        TYPE_LABELS[q.type] || q.type,
        DIFF_LABELS[q.difficulty || 'medium'],
        q.prompt,
        q.correctAnswer,
        q.explanation || '',
        q.marks,
      ]),
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">بنك الأسئلة المركزي</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            احفظ أسئلتك مرة واحدة واستوردها بسهولة داخل أي امتحان جديد.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            disabled={importing || exams.length === 0}
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) {
                void handleImportFromExam(e.target.value);
                e.target.value = '';
              }
            }}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <option value="">{importing ? 'جاري الاستيراد...' : 'استيراد من امتحان موجود...'}</option>
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title} ({ex.questionsCount})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            تصدير CSV
          </button>
          {(isFullAdmin || isTeacher) && (
            <button
              type="button"
              onClick={() => setShowGenerator((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 px-3 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 cursor-pointer"
            >
              {showGenerator ? 'إخفاء المولّد' : 'توليد امتحان تلقائي'}
            </button>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            سؤال جديد
          </button>
        </div>
      </div>

      {duplicateGroups.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">
            تنبيه: تم اكتشاف {duplicateGroups.length} مجموعة أسئلة متشابهة أو مكررة في بنك الأسئلة. راجعها واحذف النسخ الزائدة.
          </span>
          <button
            type="button"
            onClick={() => setShowDuplicatesOnly((v) => !v)}
            className="rounded-lg border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900 px-3 py-1 font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 cursor-pointer shrink-0"
          >
            {showDuplicatesOnly ? 'إظهار كل الأسئلة' : `عرض المكررات فقط (${duplicateIdSet.size})`}
          </button>
        </div>
      )}

      {showGenerator && (isFullAdmin || isTeacher) && (
        <QuestionBankExamGenerator
          bankItems={items}
          subjects={subjects}
          allowedGrades={allowedGrades}
          actorUid={actorUid}
          actorName={actorName}
          isTeacher={isTeacher}
          onAudit={onAudit}
          showToast={showToast}
        />
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="ابحث بنص السؤال أو القسم..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs"
          />
        </div>
        <select
          value={gradeFilter}
          onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الصفوف</option>
          {GRADES.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
        <select
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل المواد</option>
          {subjectOptions.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as QuestionType | 'all')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الأنواع</option>
          {(Object.keys(TYPE_LABELS) as QuestionType[]).map((t) => (
            <option key={t} value={t}>{TYPE_LABELS[t]}</option>
          ))}
        </select>
        <select
          value={diffFilter}
          onChange={(e) => setDiffFilter(e.target.value as QuestionDifficulty | 'all')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل المستويات</option>
          {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((d) => (
            <option key={d} value={d}>{DIFF_LABELS[d]}</option>
          ))}
        </select>
      </div>

      {/* Count bar */}
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Import className="w-3.5 h-3.5" />
        <span>إجمالي المعروض: <strong className="font-mono text-slate-900 dark:text-white">{filtered.length}</strong> من {items.length} سؤال</span>
      </div>

      {loading ? (
        <div className="h-32 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          لا توجد أسئلة مطابقة. يمكنك إضافة سؤال جديد أو استيراد أسئلة من امتحان موجود.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((q) => {
            const canModify = isFullAdmin || q.createdBy === actorUid;
            return (
              <div
                key={q.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                      <span className="rounded bg-blue-50 dark:bg-blue-950/40 text-[#0B57D0] dark:text-blue-300 px-2 py-0.5">
                        {TYPE_LABELS[q.type]}
                      </span>
                      <span className="text-slate-500">{getGradeName(q.gradeId)} · {q.subject}</span>
                      {q.section && <span className="text-slate-400">· {q.section}</span>}
                      <span className="text-amber-700 dark:text-amber-400">{DIFF_LABELS[q.difficulty || 'medium']}</span>
                      <span className="font-mono text-slate-500">{q.marks} درجة</span>
                    </div>
                    <p className="text-sm font-bold text-slate-900 dark:text-white leading-relaxed">{q.prompt}</p>
                    {q.options && q.options.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {q.options.map((opt, idx) => (
                          <span
                            key={idx}
                            className={`rounded border px-2 py-0.5 text-xs ${
                              opt === q.correctAnswer
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 font-bold'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {opt}
                          </span>
                        ))}
                      </div>
                    )}
                    {q.correctAnswer && (!q.options || q.options.length === 0) && (
                      <p className="text-xs text-emerald-700 dark:text-emerald-400">
                        <strong>الإجابة النموذجية: </strong>{q.correctAnswer}
                      </p>
                    )}
                    {q.explanation && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        <strong>الشرح: </strong>{q.explanation}
                      </p>
                    )}
                  </div>
                  {canModify && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(q)}
                        className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                        title="تعديل"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(q)}
                        className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/30 text-red-600 cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Form */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-auto">
          <form
            onSubmit={(e) => void handleSave(e)}
            className="w-full max-w-2xl max-h-[90dvh] overscroll-contain overflow-y-auto rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingId ? 'تعديل سؤال في البنك' : 'إضافة سؤال جديد للبنك'}
              </h3>
              <button type="button" onClick={() => setShowForm(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الصف</label>
                <select
                  value={form.gradeId}
                  onChange={(e) => setForm((p) => ({...p, gradeId: Number(e.target.value)}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {gradeOptions.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">المادة</label>
                <select
                  value={form.subject}
                  onChange={(e) => setForm((p) => ({...p, subject: e.target.value}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {subjectOptions.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">النوع</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm((p) => ({...p, type: e.target.value as QuestionType}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {(Object.keys(TYPE_LABELS) as QuestionType[]).map((t) => (
                    <option key={t} value={t}>{TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الوحدة / القسم</label>
                <input
                  type="text"
                  value={form.section}
                  onChange={(e) => setForm((p) => ({...p, section: e.target.value}))}
                  placeholder="مثال: الوحدة الأولى"
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الصعوبة</label>
                <select
                  value={form.difficulty}
                  onChange={(e) => setForm((p) => ({...p, difficulty: e.target.value as QuestionDifficulty}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((d) => (
                    <option key={d} value={d}>{DIFF_LABELS[d]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الدرجة</label>
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  max={100}
                  value={form.marks}
                  onChange={(e) => setForm((p) => ({...p, marks: Number(e.target.value)}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">نص السؤال</label>
              <textarea
                rows={3}
                required
                value={form.prompt}
                onChange={(e) => setForm((p) => ({...p, prompt: e.target.value}))}
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            {(form.type === 'mcq' || form.type === 'order') && (
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  الخيارات (كل خيار في سطر مستقل)
                </label>
                <textarea
                  rows={4}
                  value={form.optionsText}
                  onChange={(e) => setForm((p) => ({...p, optionsText: e.target.value}))}
                  placeholder={'الخيار الأول\nالخيار الثاني\nالخيار الثالث\nالخيار الرابع'}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
            )}

            <div>
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الإجابة النموذجية</label>
              {form.type === 'true_false' ? (
                <select
                  value={form.correctAnswer || 'صح'}
                  onChange={(e) => setForm((p) => ({...p, correctAnswer: e.target.value}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  <option value="صح">صح</option>
                  <option value="خطأ">خطأ</option>
                </select>
              ) : (
                <textarea
                  rows={2}
                  value={form.correctAnswer}
                  onChange={(e) => setForm((p) => ({...p, correctAnswer: e.target.value}))}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              )}
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">شرح الإجابة للطالب (اختياري)</label>
              <textarea
                rows={2}
                value={form.explanation}
                onChange={(e) => setForm((p) => ({...p, explanation: e.target.value}))}
                placeholder="يظهر للطالب بعد تسليم الامتحان لتوضيح سبب الإجابة الصحيحة."
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-60"
              >
                {saving ? 'جاري الحفظ...' : editingId ? 'حفظ التعديلات' : 'إضافة السؤال'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
