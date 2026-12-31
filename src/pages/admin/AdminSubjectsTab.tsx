import React, {useState} from 'react';
import {CheckCircle2, FolderPlus, Loader2, Pencil, Plus, Trash2} from 'lucide-react';
import {collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {DEFAULT_SUBJECT_NAMES, type Exam, type LibraryItem, type SubjectItem} from '../../types';
import {DriveAuthExpiredError, ensureSubjectDriveStructure} from '../../utils/googleDrive';
import {matchesSubjectName} from '../../components/SubjectBar';

interface Props {
  libraryItems: LibraryItem[];
  exams: Exam[];
  isFullAdmin: boolean;
  adminUid: string;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

export const AdminSubjectsTab: React.FC<Props> = ({
  libraryItems,
  exams,
  isFullAdmin,
  adminUid,
  onAudit,
  showToast,
}) => {
  const {subjects, refreshSubjects, driveConnected, connectGoogleDrive, disconnectGoogleDrive} = useApp();

  const [newName, setNewName] = useState('');
  const [newOrder, setNewOrder] = useState(subjects.length + 1);
  const [createDriveFolders, setCreateDriveFolders] = useState(true);
  const [saving, setSaving] = useState(false);
  const [folderStatus, setFolderStatus] = useState('');
  const [buildingForId, setBuildingForId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editOrder, setEditOrder] = useState(1);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin) return;
    const cleanName = newName.replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!cleanName) {
      showToast('أدخل اسم المادة الدراسية.', 'error');
      return;
    }
    if (subjects.some((s) => matchesSubjectName(s.name, cleanName))) {
      showToast('هذه المادة موجودة بالفعل.', 'info');
      return;
    }

    setSaving(true);
    try {
      const ref = doc(collection(db, 'subjects'));
      await setDoc(ref, {
        name: cleanName,
        orderIndex: Math.max(0, Math.min(1000, Math.round(Number(newOrder) || subjects.length + 1))),
        isActive: true,
        createdBy: adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await onAudit('create_subject', 'subject', ref.id, `إضافة مادة دراسية "${cleanName}"`);
      setNewName('');
      setNewOrder(subjects.length + 2);
      await refreshSubjects();
      showToast(`تمت إضافة مادة «${cleanName}» بنجاح`, 'success');

      if (createDriveFolders && driveConnected) {
        setBuildingForId(ref.id);
        try {
          await ensureSubjectDriveStructure({
            subject: cleanName,
            onStatus: (msg) => setFolderStatus(msg),
          });
          showToast(`تم إنشاء كامل تقسيمة مجلدات «${cleanName}» داخل Google Drive`, 'success');
        } catch (err) {
          if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
          showToast(
            err instanceof Error
              ? `أُضيفت المادة، لكن تعذر إنشاء مجلداتها في Drive: ${err.message}`
              : 'أُضيفت المادة، ويمكن إنشاء مجلداتها لاحقًا تلقائيًا عند الرفع.',
            'info',
          );
        } finally {
          setBuildingForId(null);
          setFolderStatus('');
        }
      }
    } catch (err) {
      console.error('Failed to add subject:', err);
      showToast('تعذر إضافة المادة الدراسية.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleInitDefaults = async () => {
    if (!isFullAdmin) return;
    setSaving(true);
    try {
      let added = 0;
      for (let i = 0; i < DEFAULT_SUBJECT_NAMES.length; i++) {
        const name = DEFAULT_SUBJECT_NAMES[i];
        if (subjects.some((s) => matchesSubjectName(s.name, name))) continue;
        const ref = doc(collection(db, 'subjects'));
        await setDoc(ref, {
          name,
          orderIndex: i + 1,
          isActive: true,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        added++;
      }
      await refreshSubjects();
      showToast(added > 0 ? `تمت تهيئة ${added} مواد أساسية` : 'المواد الأساسية موجودة بالفعل', 'success');
    } catch {
      showToast('تعذر تهيئة المواد الأساسية.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleBuildDriveTree = async (sub: SubjectItem) => {
    if (!isFullAdmin) return;
    setBuildingForId(sub.id);
    try {
      let token: string | null = null;
      if (!driveConnected) {
        token = await connectGoogleDrive();
        if (!token) return;
      }
      await ensureSubjectDriveStructure({
        subject: sub.name,
        accessToken: token,
        onStatus: (msg) => setFolderStatus(msg),
      });
      showToast(`تم تجهيز مجلدات «${sub.name}» بنجاح`, 'success');
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
      showToast(err instanceof Error ? err.message : 'تعذر إنشاء مجلدات المادة في Drive.', 'error');
    } finally {
      setBuildingForId(null);
      setFolderStatus('');
    }
  };

  const handleSaveEdit = async (sub: SubjectItem) => {
    if (!isFullAdmin) return;
    const clean = editName.replace(/[\\/]+/g, ' ').trim().slice(0, 80);
    if (!clean) {
      showToast('أدخل اسمًا صحيحًا للمادة.', 'error');
      return;
    }
    try {
      await updateDoc(doc(db, 'subjects', sub.id), {
        name: clean,
        orderIndex: Math.max(0, Math.min(1000, Math.round(Number(editOrder) || sub.orderIndex))),
        updatedAt: serverTimestamp(),
      });
      setEditingId(null);
      await onAudit('update_subject', 'subject', sub.id, `تعديل المادة إلى "${clean}"`);
      await refreshSubjects();
      showToast('تم تحديث المادة بنجاح', 'success');
    } catch {
      showToast('تعذر تحديث المادة.', 'error');
    }
  };

  const handleToggleActive = async (sub: SubjectItem) => {
    if (!isFullAdmin) return;
    try {
      await updateDoc(doc(db, 'subjects', sub.id), {
        isActive: !sub.isActive,
        updatedAt: serverTimestamp(),
      });
      await refreshSubjects();
      showToast(!sub.isActive ? 'تم تفعيل المادة' : 'تم إخفاء المادة مؤقتًا', 'info');
    } catch {
      showToast('تعذر تغيير حالة المادة.', 'error');
    }
  };

  const handleDelete = async (sub: SubjectItem) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'subjects', sub.id));
      setConfirmDeleteId(null);
      await onAudit('delete_subject', 'subject', sub.id, `حذف المادة "${sub.name}"`);
      await refreshSubjects();
      showToast('تم حذف المادة من القائمة', 'info');
    } catch {
      showToast('تعذر حذف المادة.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">المواد الدراسية</h2>
          {isFullAdmin && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              كل مادة تقابل مجلدًا رئيسيًا داخل <span className="font-mono">static data</span> بالترتيب: <span className="font-mono" dir="ltr">static data / المادة / اسم المدرس / الصف / الأقسام والامتحانات</span>.
            </p>
          )}
        </div>
        {isFullAdmin && subjects.length === 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleInitDefaults()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0] px-3.5 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            تهيئة المواد الأساسية (عربي، علوم، رياضيات)
          </button>
        )}
      </div>

      {isFullAdmin && (
        <form
          onSubmit={(e) => void handleAddSubject(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">إضافة مادة جديدة</h3>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="اسم المادة (مثال: عربي، علوم، رياضيات، لغة إنجليزية)"
              className="sm:col-span-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
            <input
              type="number"
              min={1}
              max={1000}
              value={newOrder}
              onChange={(e) => setNewOrder(Number(e.target.value))}
              placeholder="الترتيب"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={saving}
              className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {saving ? 'جاري الإضافة...' : 'إضافة المادة'}
            </button>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={createDriveFolders}
              onChange={(e) => setCreateDriveFolders(e.target.checked)}
              className="w-3.5 h-3.5 accent-[#0B57D0]"
            />
            إنشاء كامل مجلداتها داخل Google Drive تلقائيًا عند الإضافة (إذا كان Drive متصلًا)
          </label>
          {folderStatus && (
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {folderStatus}
            </div>
          )}
        </form>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-sm text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="py-3 px-4">المادة</th>
              <th className="py-3 px-4 text-center">الترتيب</th>
              <th className="py-3 px-4 text-center">ملفات المكتبة</th>
              <th className="py-3 px-4 text-center">الامتحانات</th>
              <th className="py-3 px-4 text-center">الحالة</th>
              {isFullAdmin && <th className="py-3 px-4">إجراءات</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {subjects.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                  تظهر حاليًا المواد الافتراضية ({DEFAULT_SUBJECT_NAMES.join('، ')}). أضف موادك أو اضغط «تهيئة المواد الأساسية» لحفظها في قاعدة البيانات.
                </td>
              </tr>
            ) : (
              subjects.map((sub) => {
                const libCnt = libraryItems.filter((it) => matchesSubjectName(it.subject, sub.name)).length;
                const exCnt = exams.filter((ex) => matchesSubjectName(ex.subject, sub.name)).length;
                const isEditing = editingId === sub.id;
                const confirming = confirmDeleteId === sub.id;
                return (
                  <tr key={sub.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                        />
                      ) : (
                        sub.name
                      )}
                    </td>
                    <td className="py-3 px-4 text-center font-mono tabular-nums">
                      {isEditing ? (
                        <input
                          type="number"
                          value={editOrder}
                          onChange={(e) => setEditOrder(Number(e.target.value))}
                          className="w-16 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-center"
                        />
                      ) : (
                        sub.orderIndex
                      )}
                    </td>
                    <td className="py-3 px-4 text-center font-mono tabular-nums">{libCnt}</td>
                    <td className="py-3 px-4 text-center font-mono tabular-nums">{exCnt}</td>
                    <td className="py-3 px-4 text-center">
                      {isFullAdmin ? (
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(sub)}
                          className={`rounded-md border px-2 py-0.5 text-xs font-semibold cursor-pointer ${
                            sub.isActive
                              ? 'border-emerald-200 text-emerald-700 dark:border-emerald-800 dark:text-emerald-400'
                              : 'border-slate-300 text-slate-500 dark:border-slate-700'
                          }`}
                        >
                          {sub.isActive ? 'نشطة' : 'مخفية'}
                        </button>
                      ) : (
                        <span className="text-xs">{sub.isActive ? 'نشطة' : 'مخفية'}</span>
                      )}
                    </td>
                    {isFullAdmin && (
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleSaveEdit(sub)}
                                className="rounded bg-[#0B57D0] px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
                              >
                                حفظ
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="text-xs text-slate-500 px-1.5 cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={buildingForId === sub.id}
                                onClick={() => void handleBuildDriveTree(sub)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 disabled:opacity-50 cursor-pointer"
                                title="إنشاء كامل تقسيمة المادة داخل Google Drive"
                              >
                                {buildingForId === sub.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <FolderPlus className="w-3.5 h-3.5" />
                                )}
                                مجلدات Drive
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(sub.id);
                                  setEditName(sub.name);
                                  setEditOrder(sub.orderIndex);
                                }}
                                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                                title="تعديل"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              {confirming ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleDelete(sub)}
                                    className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                                  >
                                    تأكيد
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="text-[11px] text-slate-500 px-1 cursor-pointer"
                                  >
                                    إلغاء
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(sub.id)}
                                  className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/30 text-red-600 cursor-pointer"
                                  title="حذف"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
