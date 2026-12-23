import React, {useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderSync,
  Link as LinkIcon,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  getCategoryLabel,
  getGradeName,
  getGradeShort,
  GRADES,
  LIBRARY_CATEGORIES,
  type LibraryCategory,
  type LibraryItem,
} from '../../types';
import {
  ACCEPT_ATTR,
  extractGoogleDriveFileId,
  MAX_UPLOAD_SIZE_MB,
  stripFileExtension,
  validateLibraryFile,
} from '../../utils/fileStorage';
import {
  DRIVE_ROOT_FOLDER_ID,
  DriveAuthExpiredError,
  getLibraryDrivePath,
  scanLibraryFilesInDrive,
  trashDriveFile,
  uploadFileToDrive,
} from '../../utils/googleDrive';

interface Props {
  items: LibraryItem[];
  isFullAdmin: boolean;
  isTeacher?: boolean;
  teacherName?: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  teachers?: Array<{uid: string; displayName: string}>;
  adminUid: string;
  onRefresh: () => Promise<void>;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

const GoogleIcon: React.FC = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

export const AdminContentTab: React.FC<Props> = ({
  items,
  isFullAdmin,
  isTeacher = false,
  teacherName = '',
  allowedSubjects,
  allowedGrades,
  teachers = [],
  adminUid,
  onRefresh,
  onAudit,
  showToast,
}) => {
  const {
    driveConnected,
    connectGoogleDrive,
    disconnectGoogleDrive,
    activeSubjectNames,
    addSubjectQuick,
  } = useApp();
  const canSync = isFullAdmin && !isTeacher;
  const formRef = useRef<HTMLFormElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const availableSubjects = useMemo(() => {
    if (isTeacher && allowedSubjects && allowedSubjects.length > 0) {
      const merged = new Set(allowedSubjects.map((s) => s.trim()).filter(Boolean));
      return Array.from(merged);
    }
    return activeSubjectNames;
  }, [isTeacher, allowedSubjects, activeSubjectNames]);

  const availableGrades = useMemo(() => {
    if (isTeacher && allowedGrades && allowedGrades.length > 0) {
      const set = new Set(allowedGrades);
      const list = GRADES.filter((g) => set.has(g.id));
      return list.length > 0 ? list : GRADES;
    }
    return GRADES;
  }, [isTeacher, allowedGrades]);

  const defaultGradeId = availableGrades[0]?.id ?? 4;
  const defaultSubject = availableSubjects[0] || activeSubjectNames[0] || 'عربي';

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<LibraryCategory | 'all'>('all');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [healthFilter, setHealthFilter] = useState<'all' | 'healthy' | 'review'>('all');

  // Drive sync state
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');

  // Form state (supports Add + Edit + Google Drive Upload + External URL + Multi-grade)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [uploadMode, setUploadMode] = useState<'upload' | 'url'>('upload');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadingLabel, setUploadingLabel] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [addingSubject, setAddingSubject] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<LibraryCategory>('textbooks');
  const [gradeId, setGradeId] = useState(defaultGradeId);
  const [targetGrades, setTargetGrades] = useState<number[]>([defaultGradeId]);
  const [folder, setFolder] = useState('الفصل الدراسي الأول');
  const [subject, setSubject] = useState(() => defaultSubject);
  const [selectedTeacherUid, setSelectedTeacherUid] = useState<string>('');
  const [description, setDescription] = useState('');
  const [fileUrl, setFileUrl] = useState('');
  const [pagesCount, setPagesCount] = useState(0);
  const [orderIndex, setOrderIndex] = useState(1);
  const [saving, setSaving] = useState(false);
  const [uploadError, setUploadError] = useState<string>('');

  // Row inline controls & explicit Drive delete confirmation modal
  const [deleteCandidate, setDeleteCandidate] = useState<LibraryItem | null>(null);
  const [deleteAlsoFromDrive, setDeleteAlsoFromDrive] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copyingItem, setCopyingItem] = useState<LibraryItem | null>(null);
  const [copyTargetGrade, setCopyTargetGrade] = useState<number>(defaultGradeId);

  const effectiveTeacher = useMemo(() => {
    if (isTeacher) {
      return {uid: adminUid, name: teacherName.trim() || 'معلم'};
    }
    if (selectedTeacherUid) {
      const found = teachers.find((t) => t.uid === selectedTeacherUid);
      if (found) return {uid: found.uid, name: found.displayName.trim()};
    }
    return {uid: '', name: ''};
  }, [isTeacher, adminUid, teacherName, selectedTeacherUid, teachers]);

  const targetDrivePath = useMemo(() => {
    const primaryGrade = editingId ? gradeId : targetGrades[0] ?? gradeId;
    const activeSub = subject.trim() || defaultSubject;
    return getLibraryDrivePath(activeSub, primaryGrade, category, effectiveTeacher.name || undefined).join(' / ');
  }, [editingId, gradeId, targetGrades, category, subject, defaultSubject, effectiveTeacher.name]);

  const resetForm = () => {
    setEditingId(null);
    setUploadMode('upload');
    setSelectedFiles([]);
    setUploadProgress(0);
    setUploadingLabel('');
    setUploadError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    setTitle('');
    setCategory('textbooks');
    setGradeId(defaultGradeId);
    setTargetGrades([defaultGradeId]);
    setFolder('الفصل الدراسي الأول');
    setSubject(defaultSubject);
    if (!isTeacher) setSelectedTeacherUid('');
    setDescription('');
    setFileUrl('');
    setPagesCount(0);
    setOrderIndex(items.length + 1);
  };

  const openEdit = (it: LibraryItem) => {
    setEditingId(it.id);
    setUploadMode('url');
    setSelectedFiles([]);
    setUploadError('');
    setTitle(it.title);
    setCategory(it.category);
    setGradeId(it.gradeId);
    setTargetGrades([it.gradeId]);
    setFolder(it.folder);
    setSubject(it.subject);
    if (!isTeacher) setSelectedTeacherUid(it.teacherUid || '');
    setDescription(it.description || '');
    setFileUrl(it.fileUrl);
    setPagesCount(it.pagesCount);
    setOrderIndex(it.orderIndex);
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  };

  const selectMatrixCell = (gId: number, cat: LibraryCategory) => {
    setGradeFilter(gId);
    setCategoryFilter(cat);
    if (isFullAdmin && !editingId) {
      setGradeId(gId);
      setTargetGrades([gId]);
      setCategory(cat);
      requestAnimationFrame(() => {
        formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
      });
    }
  };

  const toggleTargetGrade = (gId: number) => {
    setTargetGrades((prev) => {
      if (prev.includes(gId)) {
        if (prev.length === 1) return prev;
        return prev.filter((id) => id !== gId);
      }
      return [...prev, gId].sort((a, b) => a - b);
    });
  };

  const handleFilesSelected = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setUploadError('');
    const valid: File[] = [];
    for (const file of Array.from(list)) {
      const err = validateLibraryFile(file);
      if (err) {
        setUploadError(`${file.name}: ${err}`);
      } else {
        valid.push(file);
      }
    }
    if (valid.length > 0) {
      setSelectedFiles(valid);
      if (valid.length === 1 && !title.trim()) {
        setTitle(stripFileExtension(valid[0].name).slice(0, 180));
      }
    }
  };

  const handleSyncFromDrive = async () => {
    if (!canSync) return;
    setSyncingDrive(true);
    setSyncStatus('جاري تجهيز الاتصال بـ Google Drive...');
    try {
      let token: string | null = null;
      if (!driveConnected) {
        token = await connectGoogleDrive();
        if (!token) return;
      }
      const existingDriveIds = new Set(
        items
          .map((it) => extractGoogleDriveFileId(it.fileUrl))
          .filter((id): id is string => Boolean(id)),
      );

      const driveFiles = await scanLibraryFilesInDrive({
        accessToken: token,
        onStatus: (msg) => setSyncStatus(msg),
      });

      const newFiles = driveFiles.filter((f) => !existingDriveIds.has(f.id));
      if (newFiles.length === 0) {
        showToast(
          driveFiles.length === 0
            ? 'لا توجد ملفات داخل مجلدات المكتبة في Google Drive بعد.'
            : 'جميع ملفات Google Drive مسجّلة بالفعل في المنصة.',
          'info',
        );
        return;
      }

      setSyncStatus(`جاري تسجيل ${newFiles.length} ملف جديد بدون تحميل محتواها...`);
      for (let i = 0; i < newFiles.length; i++) {
        const f = newFiles[i];
        const ref = doc(collection(db, 'libraryItems'));
        const cleanTitle = (stripFileExtension(f.name) || f.name).slice(0, 180);
        const matchedTeacher = f.teacherName
          ? teachers.find((t) => t.displayName.trim() === f.teacherName?.trim())
          : undefined;
        await setDoc(ref, {
          title: cleanTitle,
          category: f.category,
          gradeId: f.gradeId,
          folder: f.teacherName ? `ملفات ${f.teacherName}`.slice(0, 120) : 'ملفات Google Drive',
          subject: (f.subject || activeSubjectNames[0] || 'عربي').slice(0, 80),
          description: '',
          fileUrl: f.viewUrl,
          fileSizeMb: f.sizeMb,
          pagesCount: 0,
          orderIndex: items.length + i + 1,
          isHealthy: true,
          ...(f.teacherName ? {teacherName: f.teacherName.slice(0, 120)} : {}),
          ...(matchedTeacher?.uid ? {teacherUid: matchedTeacher.uid} : {}),
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await onAudit(
        'sync_drive_library',
        'library',
        DRIVE_ROOT_FOLDER_ID,
        `مزامنة ${newFiles.length} ملف من Google Drive`,
      );
      showToast(`تمت مزامنة ${newFiles.length} ملف من Google Drive بنجاح`, 'success');
      await onRefresh();
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        disconnectGoogleDrive();
      }
      showToast(err instanceof Error ? err.message : 'تعذر مزامنة Google Drive.', 'error');
    } finally {
      setSyncingDrive(false);
      setSyncStatus('');
    }
  };

  const healthIssues = useMemo(() => {
    return items.filter(
      (it) => !it.isHealthy || !it.fileUrl.trim() || it.title.trim().length < 2 || it.pagesCount < 0,
    );
  }, [items]);

  const matrixCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items) {
      const key = `${it.gradeId}_${it.category}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items
      .filter((it) => {
        if (subjectFilter !== 'all' && it.subject.trim() !== subjectFilter.trim()) return false;
        if (categoryFilter !== 'all' && it.category !== categoryFilter) return false;
        if (gradeFilter !== 'all' && it.gradeId !== gradeFilter) return false;
        const healthy = it.isHealthy && it.fileUrl.trim().length > 0;
        if (healthFilter === 'healthy' && !healthy) return false;
        if (healthFilter === 'review' && healthy) return false;
        if (q && !`${it.title} ${it.subject} ${it.folder} ${it.description || ''}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.gradeId - b.gradeId || a.orderIndex - b.orderIndex);
  }, [items, searchQuery, subjectFilter, categoryFilter, gradeFilter, healthFilter]);

  const handleQuickAddSubject = async () => {
    const added = await addSubjectQuick(newSubjectName);
    if (added) {
      setSubject(added);
      setNewSubjectName('');
      setAddingSubject(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin) return;
    setUploadError('');

    const cleanFolder = (folder.trim() || 'ملفات عامة').slice(0, 120);
    const cleanSubject = (subject.trim() || activeSubjectNames[0] || 'عربي').slice(0, 80);
    const cleanDesc = description.trim().slice(0, 500);
    const safePages = Math.round(Math.max(0, Math.min(5000, Number(pagesCount) || 0)));
    const safeOrder = Math.round(Math.max(0, Math.min(10000, Number(orderIndex) || 1)));

    // EDIT existing record
    if (editingId) {
      if (title.trim().length < 2) {
        showToast('أدخل عنوان الملف.', 'error');
        return;
      }
      setSaving(true);
      try {
        let nextUrl = fileUrl.trim().slice(0, 1000);
        let nextSizeMb: number | undefined;
        if (uploadMode === 'upload' && selectedFiles.length > 0) {
          let token: string | null = null;
          if (!driveConnected) {
            token = await connectGoogleDrive();
            if (!token) {
              setSaving(false);
              return;
            }
          }
          setUploadingLabel(`جاري رفع ${selectedFiles[0].name} إلى Google Drive...`);
          const res = await uploadFileToDrive({
            file: selectedFiles[0],
            folderSegments: getLibraryDrivePath(cleanSubject, gradeId, category, effectiveTeacher.name || undefined),
            accessToken: token,
            onProgress: (p) => setUploadProgress(p),
          });
          nextUrl = res.viewUrl;
          nextSizeMb = res.sizeMb;
          if (res.shareWarning) showToast(res.shareWarning, 'info');
        }
        if (!/^(https?:\/\/|\/)/i.test(nextUrl)) {
          showToast('يجب أن يبدأ رابط الملف بـ https:// أو http:// أو /', 'error');
          setSaving(false);
          return;
        }
        const payload: Record<string, unknown> = {
          title: title.trim().slice(0, 180),
          category,
          gradeId,
          folder: cleanFolder,
          subject: cleanSubject,
          description: cleanDesc,
          fileUrl: nextUrl,
          pagesCount: safePages,
          orderIndex: safeOrder,
          isHealthy: true,
          updatedAt: serverTimestamp(),
        };
        if (effectiveTeacher.uid) payload.teacherUid = effectiveTeacher.uid;
        if (effectiveTeacher.name) payload.teacherName = effectiveTeacher.name.slice(0, 120);
        if (nextSizeMb !== undefined) payload.fileSizeMb = nextSizeMb;
        await updateDoc(doc(db, 'libraryItems', editingId), payload);
        await onAudit('update_library_item', 'libraryItem', editingId, `تعديل ملف "${title.trim()}"`);
        showToast('تم حفظ تعديلات الملف بنجاح', 'success');
        resetForm();
        await onRefresh();
      } catch (err) {
        if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
        const msg = err instanceof Error ? err.message : 'تعذر حفظ تعديلات الملف.';
        setUploadError(msg);
        showToast(msg, 'error');
      } finally {
        setSaving(false);
        setUploadingLabel('');
      }
      return;
    }

    // CREATE new record(s)
    const gradesToPublish = targetGrades.length > 0 ? targetGrades : [gradeId];

    // Mode 1: Upload directly to Google Drive exact grade/section folder
    if (uploadMode === 'upload') {
      if (selectedFiles.length === 0) {
        setUploadError('اختر ملفًا واحدًا على الأقل من جهازك أو بدّل إلى «رابط / Google Drive».');
        return;
      }
      setSaving(true);
      try {
        let token: string | null = null;
        if (!driveConnected) {
          token = await connectGoogleDrive();
          if (!token) {
            setSaving(false);
            return;
          }
        }

        let createdCount = 0;
        let lastWarning: string | undefined;
        const primaryFolderSegments = getLibraryDrivePath(cleanSubject, gradesToPublish[0], category, effectiveTeacher.name || undefined);

        for (let i = 0; i < selectedFiles.length; i++) {
          const file = selectedFiles[i];
          setUploadingLabel(
            `جاري الرفع إلى Google Drive (${i + 1}/${selectedFiles.length}): ${file.name}`,
          );
          setUploadProgress(0);
          const uploaded = await uploadFileToDrive({
            file,
            folderSegments: primaryFolderSegments,
            accessToken: token,
            onProgress: (p) => setUploadProgress(p),
          });
          if (uploaded.shareWarning) lastWarning = uploaded.shareWarning;

          const itemTitle =
            selectedFiles.length === 1 && title.trim().length >= 2
              ? title.trim().slice(0, 180)
              : (stripFileExtension(file.name) || 'ملف دراسي').slice(0, 180);

          for (const gId of gradesToPublish) {
            const ref = doc(collection(db, 'libraryItems'));
            await setDoc(ref, {
              title: itemTitle,
              category,
              gradeId: gId,
              folder: cleanFolder,
              subject: cleanSubject,
              description: cleanDesc,
              fileUrl: uploaded.viewUrl,
              fileSizeMb: uploaded.sizeMb,
              pagesCount: safePages,
              orderIndex: safeOrder + i,
              isHealthy: true,
              ...(effectiveTeacher.uid ? {teacherUid: effectiveTeacher.uid} : {}),
              ...(effectiveTeacher.name ? {teacherName: effectiveTeacher.name.slice(0, 120)} : {}),
              createdBy: adminUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            createdCount += 1;
            await onAudit(
              'add_library_item',
              'libraryItem',
              ref.id,
              `رفع إلى Drive "${itemTitle}" (${uploaded.drivePathLabel})`,
            );
          }
        }
        showToast(`تم رفع ونشر ${createdCount} ملف داخل Google Drive بنجاح`, 'success');
        if (lastWarning) showToast(lastWarning, 'info');
        resetForm();
        await onRefresh();
      } catch (err) {
        if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
        const msg = err instanceof Error ? err.message : 'تعذر رفع الملفات إلى Google Drive.';
        setUploadError(msg);
        showToast(msg, 'error');
      } finally {
        setSaving(false);
        setUploadingLabel('');
        setUploadProgress(0);
      }
      return;
    }

    // Mode 2: External URL / Google Drive link
    if (title.trim().length < 2 || !fileUrl.trim()) {
      showToast('أدخل عنوان الملف ورابطه (Google Drive أو PDF مباشر).', 'error');
      return;
    }
    const cleanUrl = fileUrl.trim().slice(0, 1000);
    if (!/^(https?:\/\/|\/)/i.test(cleanUrl)) {
      showToast('يجب أن يبدأ رابط الملف بـ https:// أو http:// أو /', 'error');
      return;
    }

    setSaving(true);
    try {
      for (const gId of gradesToPublish) {
        const ref = doc(collection(db, 'libraryItems'));
        await setDoc(ref, {
          title: title.trim().slice(0, 180),
          category,
          gradeId: gId,
          folder: cleanFolder,
          subject: cleanSubject,
          description: cleanDesc,
          fileUrl: cleanUrl,
          fileSizeMb: 0,
          pagesCount: safePages,
          orderIndex: safeOrder,
          isHealthy: true,
          ...(effectiveTeacher.uid ? {teacherUid: effectiveTeacher.uid} : {}),
          ...(effectiveTeacher.name ? {teacherName: effectiveTeacher.name.slice(0, 120)} : {}),
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await onAudit(
          'add_library_item',
          'libraryItem',
          ref.id,
          `إضافة رابط "${title.trim()}" (${getGradeName(gId)} - ${getCategoryLabel(category)})`,
        );
      }
      showToast(
        gradesToPublish.length > 1
          ? `تم نشر الملف في ${gradesToPublish.length} صفوف دراسية`
          : 'تمت إضافة الملف للمكتبة بنجاح',
        'success',
      );
      resetForm();
      await onRefresh();
    } catch {
      showToast('تعذر إضافة الملف.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyToGrade = async () => {
    if (!isFullAdmin || !copyingItem) return;
    try {
      const ref = doc(collection(db, 'libraryItems'));
      await setDoc(ref, {
        title: copyingItem.title,
        category: copyingItem.category,
        gradeId: copyTargetGrade,
        folder: copyingItem.folder,
        subject: copyingItem.subject,
        description: copyingItem.description || '',
        fileUrl: copyingItem.fileUrl,
        fileSizeMb: copyingItem.fileSizeMb ?? 0,
        pagesCount: copyingItem.pagesCount,
        orderIndex: copyingItem.orderIndex,
        isHealthy: copyingItem.isHealthy,
        ...(copyingItem.teacherUid ? {teacherUid: copyingItem.teacherUid} : {}),
        ...(copyingItem.teacherName ? {teacherName: copyingItem.teacherName} : {}),
        createdBy: adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        'copy_library_item',
        'libraryItem',
        ref.id,
        `نسخ "${copyingItem.title}" إلى ${getGradeName(copyTargetGrade)}`,
      );
      showToast(`تم نسخ الملف إلى ${getGradeName(copyTargetGrade)}`, 'success');
      setCopyingItem(null);
      await onRefresh();
    } catch {
      showToast('تعذر نسخ الملف.', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!isFullAdmin || !deleteCandidate) return;
    const driveId = extractGoogleDriveFileId(deleteCandidate.fileUrl);
    setDeleting(true);
    try {
      if (deleteAlsoFromDrive && driveId) {
        let token: string | null = null;
        if (!driveConnected) {
          token = await connectGoogleDrive();
          if (!token) {
            setDeleting(false);
            return;
          }
        }
        await trashDriveFile(driveId, token);
      }

      await deleteDoc(doc(db, 'libraryItems', deleteCandidate.id));
      if (editingId === deleteCandidate.id) resetForm();
      await onAudit(
        'delete_library_item',
        'libraryItem',
        deleteCandidate.id,
        deleteAlsoFromDrive && driveId
          ? `حذف ملف "${deleteCandidate.title}" ونقله لسلة مهملات Google Drive`
          : `حذف ملف "${deleteCandidate.title}" من المنصة فقط`,
      );
      showToast(
        deleteAlsoFromDrive && driveId
          ? 'تم حذف الملف من المنصة ونقله إلى سلة مهملات Google Drive'
          : 'تم حذف الملف من قائمة المنصة',
        'info',
      );
      setDeleteCandidate(null);
      setDeleteAlsoFromDrive(false);
      await onRefresh();
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
      showToast(err instanceof Error ? err.message : 'تعذر حذف الملف.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Google Drive Connection & Sync Panel */}
      <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/25 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <span>التخزين المرتبط: Google Drive</span>
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                driveConnected
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
              }`}
            >
              {driveConnected ? 'متصل في هذه الجلسة' : 'غير متصل'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            تُحفَظ الملفات بأمان وتُعرَض للطلاب عند فتحها فقط لتوفير الإنترنت.{' '}
            {isFullAdmin && (
              <a
                href={`https://drive.google.com/drive/folders/${DRIVE_ROOT_FOLDER_ID}`}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
              >
                فتح مجلد Drive
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </p>
          {syncStatus && <p className="text-xs font-semibold text-[#0B57D0] dark:text-blue-300">{syncStatus}</p>}
        </div>

        {isFullAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            {driveConnected ? (
              <>
                {canSync && (
                  <button
                    type="button"
                    disabled={syncingDrive}
                    onClick={() => void handleSyncFromDrive()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
                  >
                    <FolderSync className="w-4 h-4" />
                    {syncingDrive ? 'جاري المزامنة...' : 'مزامنة ملفات Drive'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={disconnectGoogleDrive}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  فصل الجلسة
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void connectGoogleDrive()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <GoogleIcon />
                {canSync ? 'ربط Google Drive للرفع والمزامنة' : 'ربط Google Drive لرفع الملفات'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Content Health Summary */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {healthIssues.length === 0 ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
          )}
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-white">
              إجمالي ملفات المكتبة المسجّلة: {items.length} ملف
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {healthIssues.length === 0
                ? 'جميع ملفات المكتبة سليمة وجاهزة للعرض عند الطلب.'
                : `تم رصد ${healthIssues.length} ملف يحتاج إلى مراجعة رابط أو بيانات.`}
            </div>
          </div>
        </div>
        {healthIssues.length > 0 && (
          <button
            type="button"
            onClick={() => setHealthFilter(healthFilter === 'review' ? 'all' : 'review')}
            className="rounded-lg border border-amber-300 dark:border-amber-700 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer"
          >
            {healthFilter === 'review' ? 'عرض الكل' : 'تصفية الملفات المحتاجة مراجعة'}
          </button>
        )}
      </div>

      {/* Interactive Grade x Section Coverage Matrix */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            خريطة تغطية الملفات (كل مرحلة × كل قسم)
          </h3>
          <span className="text-[11px] text-slate-500">
            اضغط على أي خلية لتحديد مجلد الرفع في Google Drive وتصفية القائمة
          </span>
        </div>
        <table className="w-full text-xs text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <th className="py-2.5 px-4 font-semibold">الصف الدراسي</th>
              {LIBRARY_CATEGORIES.map((c) => (
                <th key={c.id} className="py-2.5 px-3 text-center font-semibold">
                  {c.label}
                </th>
              ))}
              <th className="py-2.5 px-3 text-center font-semibold">الإجمالي</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {availableGrades.map((g) => {
              let rowTotal = 0;
              return (
                <tr key={g.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-2 px-4 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                    {g.name}
                  </td>
                  {LIBRARY_CATEGORIES.map((c) => {
                    const count = matrixCounts.get(`${g.id}_${c.id}`) ?? 0;
                    rowTotal += count;
                    const active = gradeFilter === g.id && categoryFilter === c.id;
                    return (
                      <td key={c.id} className="py-1.5 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => selectMatrixCell(g.id, c.id)}
                          className={`inline-flex items-center justify-center min-w-[44px] rounded-md px-2 py-1 font-mono tabular-nums font-bold transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0B57D0] text-white'
                              : count > 0
                                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : 'bg-slate-100 text-slate-400 hover:bg-blue-50 hover:text-[#0B57D0] dark:bg-slate-800 dark:text-slate-500'
                          }`}
                          title={`اختيار ${g.name} — ${c.label}`}
                        >
                          {count}
                        </button>
                      </td>
                    );
                  })}
                  <td className="py-2 px-3 text-center font-mono tabular-nums font-bold text-slate-700 dark:text-slate-200">
                    {rowTotal}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Library Resource Form */}
      {isFullAdmin && (
        <form
          ref={formRef}
          onSubmit={(e) => void handleSubmit(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingId ? `تعديل الملف: ${title}` : 'رفع ملف جديد مباشرة إلى Google Drive'}
              </h3>
              {isFullAdmin && (
                <p className="text-[11px] text-slate-500 mt-0.5 font-mono" dir="ltr">
                  static data / {targetDrivePath}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => {
                    setUploadMode('upload');
                    setUploadError('');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    uploadMode === 'upload'
                      ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  رفع إلى Drive
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUploadMode('url');
                    setUploadError('');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    uploadMode === 'url'
                      ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <LinkIcon className="w-3.5 h-3.5" />
                  رابط موجود
                </button>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  إلغاء التعديل
                </button>
              )}
            </div>
          </div>

          {uploadError && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3.5 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300 leading-relaxed">
              {uploadError}
            </div>
          )}

          {/* Upload Mode: Device Multi-File Drop Zone -> Google Drive */}
          {uploadMode === 'upload' && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleFilesSelected(e.dataTransfer.files);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`rounded-xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-[#0B57D0] bg-blue-50/70 dark:bg-blue-950/30'
                  : 'border-slate-300 dark:border-slate-700 hover:border-[#0B57D0] bg-slate-50/50 dark:bg-slate-950/50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple={!editingId}
                accept={ACCEPT_ATTR}
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />
              <Upload className="w-7 h-7 text-[#0B57D0] dark:text-blue-400 mx-auto mb-2" />
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                {selectedFiles.length > 0
                  ? `تم اختيار ${selectedFiles.length} ملف للرفع إلى Google Drive`
                  : 'اسحب الملفات هنا أو اضغط للاختيار من جهازك'}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                PDF، Word، PowerPoint، Excel، صور (PNG/JPG/WEBP)، أو صوت (MP3/WAV) — حتى {MAX_UPLOAD_SIZE_MB} MB لكل ملف
                {!editingId ? ' · يُحفَظ مباشرة داخل مجلد الصف والقسم في Drive' : ''}
              </p>
              {selectedFiles.length > 0 && (
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {selectedFiles.map((f, idx) => (
                    <span
                      key={`${f.name}_${idx}`}
                      className="inline-flex items-center gap-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                    >
                      {f.name} ({(f.size / (1024 * 1024)).toFixed(2)} MB)
                    </span>
                  ))}
                </div>
              )}
              {saving && uploadMode === 'upload' && (
                <div className="mt-4 max-w-md mx-auto space-y-1.5">
                  <div className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400">{uploadingLabel}</div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className="h-full bg-[#0B57D0] transition-all duration-200"
                      style={{width: `${uploadProgress}%`}}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Metadata fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <input
              type="text"
              required={uploadMode === 'url' || Boolean(editingId) || selectedFiles.length === 1}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                uploadMode === 'upload' && selectedFiles.length > 1
                  ? 'سيُستخدم اسم كل ملف تلقائيًا'
                  : 'عنوان الملف'
              }
              disabled={uploadMode === 'upload' && selectedFiles.length > 1}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white disabled:opacity-60"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as LibraryCategory)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {LIBRARY_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            {editingId ? (
              <select
                value={gradeId}
                onChange={(e) => setGradeId(Number(e.target.value))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                {availableGrades.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                placeholder="اسم المجلد داخل المنصة (مثال: الفصل الدراسي الأول)"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            )}
            {editingId && (
              <input
                type="text"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                placeholder="اسم المجلد داخل المنصة"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            )}
            <div className="flex gap-1.5">
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                {availableSubjects.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
                {subject && !availableSubjects.includes(subject) && (
                  <option value={subject}>{subject}</option>
                )}
              </select>
              {!isTeacher && (
                <button
                  type="button"
                  onClick={() => setAddingSubject((v) => !v)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 text-xs font-bold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer shrink-0"
                  title="إضافة مادة جديدة"
                >
                  + مادة
                </button>
              )}
            </div>
            {!isTeacher && teachers.length > 0 && (
              <select
                value={selectedTeacherUid}
                onChange={(e) => setSelectedTeacherUid(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                <option value="">بدون تحديد معلم (محتوى عام)</option>
                {teachers.map((t) => (
                  <option key={t.uid} value={t.uid}>المعلم: {t.displayName}</option>
                ))}
              </select>
            )}
            {addingSubject && (
              <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-2.5">
                <input
                  type="text"
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  placeholder="اسم المادة الجديدة (مثال: دراسات اجتماعية، لغة إنجليزية)"
                  className="flex-1 min-w-[200px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleQuickAddSubject()}
                  className="rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  حفظ المادة
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingSubject(false);
                    setNewSubjectName('');
                  }}
                  className="text-xs font-semibold text-slate-500 px-2 py-1 cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                min={0}
                value={pagesCount}
                onChange={(e) => setPagesCount(Number(e.target.value))}
                placeholder="الصفحات"
                title="عدد الصفحات"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
              />
              <input
                type="number"
                min={0}
                value={orderIndex}
                onChange={(e) => setOrderIndex(Number(e.target.value))}
                placeholder="الترتيب"
                title="ترتيب العرض"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
              />
            </div>
            {uploadMode === 'url' && (
              <input
                type="text"
                required
                dir="ltr"
                value={fileUrl}
                onChange={(e) => setFileUrl(e.target.value)}
                placeholder="https://drive.google.com/file/d/.../view"
                className="sm:col-span-2 lg:col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-right text-slate-900 dark:text-white"
              />
            )}
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف مختصر للملف (اختياري)..."
              className="sm:col-span-2 lg:col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>

          {/* Multi-grade selector for new uploads */}
          {!editingId && (
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  الصفوف المستهدفة بالنشر ({targetGrades.length} صف محدد)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setTargetGrades(
                      targetGrades.length === availableGrades.length ? [defaultGradeId] : availableGrades.map((g) => g.id),
                    )
                  }
                  className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {targetGrades.length === availableGrades.length ? 'إلغاء تحديد الكل' : 'تحديد كل الصفوف'}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {availableGrades.map((g) => {
                  const checked = targetGrades.includes(g.id);
                  return (
                    <label
                      key={g.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                        checked
                          ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTargetGrade(g.id)}
                        className="accent-[#0B57D0]"
                      />
                      {getGradeShort(g.id)}
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
            >
              {editingId ? <Pencil className="w-3.5 h-3.5" /> : uploadMode === 'upload' ? <Upload className="w-3.5 h-3.5" /> : <Plus className="w-4 h-4" />}
              {saving
                ? 'جاري الرفع والحفظ...'
                : editingId
                  ? 'حفظ التعديلات'
                  : uploadMode === 'upload'
                    ? `رفع إلى Drive ونشر (${targetGrades.length} صف)`
                    : `إضافة للمكتبة (${targetGrades.length} صف)`}
            </button>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
            )}
          </div>
        </form>
      )}

      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بالعنوان أو المادة أو المجلد..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white"
          />
        </div>
        <select
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل المواد</option>
          {availableSubjects.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as LibraryCategory | 'all')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الأقسام</option>
          {LIBRARY_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </select>
        <select
          value={gradeFilter}
          onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الصفوف</option>
          {availableGrades.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
        <select
          value={healthFilter}
          onChange={(e) => setHealthFilter(e.target.value as 'all' | 'healthy' | 'review')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الحالات</option>
          <option value="healthy">سليم</option>
          <option value="review">يحتاج مراجعة</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-sm text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="py-3 px-4">العنوان</th>
              <th className="py-3 px-4">القسم</th>
              <th className="py-3 px-4">الصف</th>
              <th className="py-3 px-4">المصدر</th>
              <th className="py-3 px-4">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredItems.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-sm text-slate-500">
                  لا توجد ملفات مطابقة للفلاتر الحالية.
                </td>
              </tr>
            ) : (
              filteredItems.map((it) => {
                const isDrive = Boolean(extractGoogleDriveFileId(it.fileUrl));
                return (
                  <tr key={it.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                      {it.title}
                      <div className="text-xs font-normal text-slate-500 tabular-nums">
                        {it.subject} · {it.folder}
                        {it.teacherName ? ` · المعلم: ${it.teacherName}` : ''}
                        {it.pagesCount > 0 ? ` · ${it.pagesCount} ص` : ''}
                        {it.fileSizeMb ? ` · ${it.fileSizeMb} MB` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {getCategoryLabel(it.category)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {getGradeName(it.gradeId)}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                      {isDrive ? (
                        <span className="text-[#0B57D0] dark:text-blue-400">Google Drive</span>
                      ) : (
                        <span className="text-slate-500">رابط خارجي</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-left whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {it.fileUrl && (
                          <a
                            href={it.fileUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1.5 text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded"
                            title="فتح الملف"
                            aria-label="فتح الملف"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        {isFullAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setCopyingItem(it);
                                setCopyTargetGrade(availableGrades.find((g) => g.id !== it.gradeId)?.id ?? defaultGradeId);
                              }}
                              className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                              title="نسخ لصف آخر"
                              aria-label="نسخ لصف آخر"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEdit(it)}
                              className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                              title="تعديل الملف"
                              aria-label="تعديل الملف"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteCandidate(it);
                                setDeleteAlsoFromDrive(false);
                              }}
                              className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                              title="حذف الملف"
                              aria-label="حذف الملف"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Explicit Confirmation Modal for Deleting Files (with optional Google Drive Trash) */}
      {deleteCandidate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">تأكيد حذف الملف</h4>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  هل أنت متأكد من حذف «{deleteCandidate.title}» من منصة المذاكرة؟
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteCandidate(null)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {extractGoogleDriveFileId(deleteCandidate.fileUrl) && (
              <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteAlsoFromDrive}
                  onChange={(e) => setDeleteAlsoFromDrive(e.target.checked)}
                  className="mt-0.5 accent-red-600"
                />
                <span className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  نقل الملف أيضًا إلى سلة مهملات Google Drive (لن يُحذف من Google Drive إلا إذا حدّدت هذا الخيار).
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteCandidate(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Copy to Another Grade Modal */}
      {copyingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">نسخ الملف لصف آخر</h4>
                <p className="text-xs text-slate-500 mt-0.5 truncate max-w-[240px]">{copyingItem.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setCopyingItem(null)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">اختر الصف المستهدف</label>
              <select
                value={copyTargetGrade}
                onChange={(e) => setCopyTargetGrade(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                {availableGrades.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCopyingItem(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void handleCopyToGrade()}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                نسخ الآن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
