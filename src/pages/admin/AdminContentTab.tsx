import React, {useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FolderSync,
  HardDrive,
  Link as LinkIcon,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc, writeBatch} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  ADMIN_MAX_UPLOAD_MB,
  getCategoryLabel,
  getGradeName,
  getGradeShort,
  GRADES,
  LIBRARY_CATEGORIES,
  TEACHER_APPROVAL_THRESHOLD_MB,
  TEACHER_DAILY_QUOTA_MB,
  TEACHER_TOTAL_QUOTA_MB,
  type ContentVisibility,
  type LibraryCategory,
  type LibraryItem,
  type PendingLibraryUpload,
} from '../../types';
import {
  ACCEPT_ATTR,
  extractGoogleDriveFileId,
  stripFileExtension,
  validateLibraryFile,
} from '../../utils/fileStorage';
import {
  checkContentDriveServerStatus,
  deleteDriveContentFileViaServer,
  DRIVE_ROOT_FOLDER_ID,
  DriveAuthExpiredError,
  finalizeDriveContentFileViaServer,
  getLibraryDrivePath,
  scanDriveContentViaServer,
  scanLibraryFilesInDrive,
  trashDriveFile,
  uploadContentFileToDriveViaServer,
  uploadFileToDrive,
  type DriveListedFile,
} from '../../utils/googleDrive';
import {matchTeacherFromFolder} from '../../utils/teacherMatch';

interface TeacherOption {
  uid: string;
  displayName: string;
  driveFolderName?: string;
  driveFolderId?: string;
}

interface PendingSyncPlan {
  newFiles: DriveListedFile[];
  backfillCandidates: Array<{
    item: LibraryItem;
    file: DriveListedFile;
    matchedUid: string;
    matchedName: string;
  }>;
  unmatchedFolders: Array<{
    key: string;
    folderName: string;
    folderId?: string;
    filesCount: number;
  }>;
  totalScanned: number;
}

interface DeleteTarget {
  item: LibraryItem | PendingLibraryUpload;
  collection: 'libraryItems' | 'pendingLibraryUploads';
}

interface Props {
  items: LibraryItem[];
  pendingUploads?: PendingLibraryUpload[];
  isFullAdmin: boolean;
  isTeacher?: boolean;
  teacherName?: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  teachers?: TeacherOption[];
  adminUid: string;
  onRefresh: () => Promise<void>;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

function getCairoDayStartMs(nowMs: number = Date.now()): number {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = fmt.formatToParts(new Date(nowMs));
  const y = Number(parts.find((p) => p.type === 'year')?.value || '1970');
  const m = Number(parts.find((p) => p.type === 'month')?.value || '1');
  const d = Number(parts.find((p) => p.type === 'day')?.value || '1');
  const utcAsLocal = new Date(
    new Date(nowMs).toLocaleString('en-US', {timeZone: 'Africa/Cairo'}),
  ).getTime();
  const utcNow = new Date(
    new Date(nowMs).toLocaleString('en-US', {timeZone: 'UTC'}),
  ).getTime();
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) - (utcAsLocal - utcNow);
}

function getTimestampMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof v === 'object') {
    const t = v as {toMillis?: () => number; seconds?: number};
    if (typeof t.toMillis === 'function') return t.toMillis();
    if (typeof t.seconds === 'number') return t.seconds * 1000;
  }
  return 0;
}

function formatSizeMb(mb: number): string {
  const safe = Number.isFinite(mb) && mb > 0 ? mb : 0;
  return safe >= 10 ? `${safe.toFixed(1)} MB` : `${safe.toFixed(2)} MB`;
}

function resolveItemDriveId(item: {driveFileId?: string; fileUrl: string}): string | null {
  return item.driveFileId?.trim() || extractGoogleDriveFileId(item.fileUrl) || null;
}

function getItemMb(item: {fileSizeMb?: number; fileSizeBytes?: number}): number {
  if (typeof item.fileSizeBytes === 'number' && Number.isFinite(item.fileSizeBytes) && item.fileSizeBytes > 0) {
    return item.fileSizeBytes / (1024 * 1024);
  }
  return typeof item.fileSizeMb === 'number' && Number.isFinite(item.fileSizeMb) && item.fileSizeMb > 0
    ? item.fileSizeMb
    : 0;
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
  pendingUploads = [],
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
    user,
    driveConnected,
    connectGoogleDrive,
    disconnectGoogleDrive,
    activeSubjectNames,
    addSubjectQuick,
    isViewAsSandbox,
  } = useApp();
  const blockSandboxWrite = () => {
    if (!isViewAsSandbox) return false;
    showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
    return true;
  };
  const canManage = isFullAdmin || isTeacher;
  const canSync = isFullAdmin && !isTeacher;
  const [serverDriveConfigured, setServerDriveConfigured] = useState<boolean | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    let active = true;
    void checkContentDriveServerStatus().then((ok) => {
      if (active) setServerDriveConfigured(ok);
    });
    return () => {
      active = false;
    };
  }, []);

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

  // Coverage map always includes grades that have attributed/synced items even if outside default allowedGrades
  const coverageGrades = useMemo(() => {
    const allowedSet = new Set(availableGrades.map((g) => g.id));
    for (const it of items) {
      if (it.gradeId >= 4 && it.gradeId <= 9) allowedSet.add(it.gradeId);
    }
    return GRADES.filter((g) => allowedSet.has(g.id));
  }, [availableGrades, items]);

  const defaultGradeId = availableGrades[0]?.id ?? 4;
  const defaultSubject = availableSubjects[0] || activeSubjectNames[0] || 'عربي';

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<LibraryCategory | 'all'>('all');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [healthFilter, setHealthFilter] = useState<'all' | 'healthy' | 'review'>('all');

  // Drive sync state (Admin only)
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncPlan, setSyncPlan] = useState<PendingSyncPlan | null>(null);
  const [syncFolderChoices, setSyncFolderChoices] = useState<Record<string, string>>({});
  const [syncApplyBackfill, setSyncApplyBackfill] = useState(true);
  const [committingSync, setCommittingSync] = useState(false);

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
  const [visibility, setVisibility] = useState<ContentVisibility>('public');
  const [description, setDescription] = useState('');
  const [fileUrl, setFileUrl] = useState('');
  const [pagesCount, setPagesCount] = useState(0);
  const [orderIndex, setOrderIndex] = useState(1);
  const [saving, setSaving] = useState(false);
  const [uploadError, setUploadError] = useState<string>('');

  // Row inline controls & explicit Drive delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteAlsoFromDrive, setDeleteAlsoFromDrive] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [expandedTeacherUid, setExpandedTeacherUid] = useState<string | null>(null);
  const [copyingItem, setCopyingItem] = useState<LibraryItem | null>(null);
  const [copyTargetGrade, setCopyTargetGrade] = useState<number>(defaultGradeId);

  const maxSingleFileMb = isTeacher && !isFullAdmin ? TEACHER_DAILY_QUOTA_MB : ADMIN_MAX_UPLOAD_MB;

  // Teacher's own quota stats (combines approved libraryItems + pending >100 MB uploads)
  const teacherQuotaStats = useMemo(() => {
    const dayStartMs = getCairoDayStartMs(Date.now());
    const seen = new Map<string, {mb: number; createdMs: number}>();
    for (const it of items) {
      seen.set(`lib_${it.id}`, {mb: getItemMb(it), createdMs: getTimestampMs(it.createdAt)});
    }
    for (const p of pendingUploads) {
      seen.set(`pend_${p.id}`, {mb: getItemMb(p), createdMs: getTimestampMs(p.createdAt)});
    }
    let totalMb = 0;
    let dailyMb = 0;
    for (const entry of seen.values()) {
      totalMb += entry.mb;
      if (entry.createdMs >= dayStartMs) dailyMb += entry.mb;
    }
    return {
      totalMb: Math.round(totalMb * 100) / 100,
      dailyMb: Math.round(dailyMb * 100) / 100,
      totalPct: Math.min(100, Math.round((totalMb / TEACHER_TOTAL_QUOTA_MB) * 100)),
      dailyPct: Math.min(100, Math.round((dailyMb / TEACHER_DAILY_QUOTA_MB) * 100)),
      remainingTotalMb: Math.max(0, Math.round((TEACHER_TOTAL_QUOTA_MB - totalMb) * 100) / 100),
      remainingDailyMb: Math.max(0, Math.round((TEACHER_DAILY_QUOTA_MB - dailyMb) * 100) / 100),
    };
  }, [items, pendingUploads]);

  // Admin per-teacher storage dashboard rows (includes both approved & pending uploads)
  const teacherStorageRows = useMemo(() => {
    if (!isFullAdmin || isTeacher) return [];
    const dayStartMs = getCairoDayStartMs(Date.now());
    const teacherNameByUid = new Map<string, string>();
    const map = new Map<
      string,
      {
        uid: string;
        displayName: string;
        approvedItems: LibraryItem[];
        pendingItems: PendingLibraryUpload[];
        totalMb: number;
        dailyMb: number;
      }
    >();

    for (const t of teachers) {
      teacherNameByUid.set(t.uid, t.displayName);
      map.set(t.uid, {
        uid: t.uid,
        displayName: t.displayName,
        approvedItems: [],
        pendingItems: [],
        totalMb: 0,
        dailyMb: 0,
      });
    }

    const ensureRow = (uid: string, fallbackName: string) => {
      let row = map.get(uid);
      if (!row) {
        row = {
          uid,
          displayName: teacherNameByUid.get(uid) || fallbackName || 'معلم',
          approvedItems: [],
          pendingItems: [],
          totalMb: 0,
          dailyMb: 0,
        };
        map.set(uid, row);
      }
      return row;
    };

    for (const it of items) {
      const ownerUid = it.teacherUid || (it.createdBy !== adminUid ? it.createdBy : '');
      if (!ownerUid) continue;
      if (it.teacherUid || teacherNameByUid.has(ownerUid) || it.teacherName) {
        const row = ensureRow(ownerUid, it.teacherName || 'معلم');
        row.approvedItems.push(it);
        const mb = getItemMb(it);
        row.totalMb += mb;
        if (getTimestampMs(it.createdAt) >= dayStartMs) row.dailyMb += mb;
      }
    }

    for (const p of pendingUploads) {
      const ownerUid = p.teacherUid || p.createdBy;
      if (!ownerUid) continue;
      const row = ensureRow(ownerUid, p.teacherName || 'معلم');
      row.pendingItems.push(p);
      const mb = getItemMb(p);
      row.totalMb += mb;
      if (getTimestampMs(p.createdAt) >= dayStartMs) row.dailyMb += mb;
    }

    return Array.from(map.values())
      .map((r) => ({
        ...r,
        totalMb: Math.round(r.totalMb * 100) / 100,
        dailyMb: Math.round(r.dailyMb * 100) / 100,
        totalPct: Math.min(100, Math.round((r.totalMb / TEACHER_TOTAL_QUOTA_MB) * 100)),
        dailyPct: Math.min(100, Math.round((r.dailyMb / TEACHER_DAILY_QUOTA_MB) * 100)),
      }))
      .sort((a, b) => b.pendingItems.length - a.pendingItems.length || b.totalMb - a.totalMb);
  }, [isFullAdmin, isTeacher, teachers, items, pendingUploads, adminUid]);

  const totalTeachersUsedMb = useMemo(
    () => Math.round(teacherStorageRows.reduce((sum, r) => sum + r.totalMb, 0) * 100) / 100,
    [teacherStorageRows],
  );

  const effectiveTeacher = useMemo(() => {
    if (isTeacher) {
      return {uid: adminUid, name: teacherName.trim() || 'معلم', driveFolderName: '', driveFolderId: ''};
    }
    if (selectedTeacherUid) {
      const found = teachers.find((t) => t.uid === selectedTeacherUid);
      if (found) {
        return {
          uid: found.uid,
          name: found.displayName.trim(),
          driveFolderName: found.driveFolderName || found.displayName.trim(),
          driveFolderId: found.driveFolderId || '',
        };
      }
    }
    return {uid: '', name: '', driveFolderName: '', driveFolderId: ''};
  }, [isTeacher, adminUid, teacherName, selectedTeacherUid, teachers]);

  const needsTeacherForDrive =
    isFullAdmin && !isTeacher && !effectiveTeacher.driveFolderName && !effectiveTeacher.name;

  const targetDrivePath = useMemo(() => {
    const primaryGrade = editingId ? gradeId : targetGrades[0] ?? gradeId;
    const activeSub = subject.trim() || defaultSubject;
    const folderTeacher = effectiveTeacher.driveFolderName || effectiveTeacher.name;
    if (folderTeacher) {
      return getLibraryDrivePath(activeSub, primaryGrade, category, folderTeacher).join(' / ');
    }
    const base = getLibraryDrivePath(activeSub, primaryGrade, category);
    return isFullAdmin && !isTeacher
      ? [base[0], '[اختر المدرس]', ...base.slice(1)].join(' / ')
      : base.join(' / ');
  }, [editingId, gradeId, targetGrades, category, subject, defaultSubject, effectiveTeacher.driveFolderName, effectiveTeacher.name, isFullAdmin, isTeacher]);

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
    setVisibility('public');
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
    setVisibility(it.visibility === 'teacher_students' ? 'teacher_students' : 'public');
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
    if (canManage && !editingId) {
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
      const err = validateLibraryFile(file, maxSingleFileMb);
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

  const getFolderKey = (f: Pick<DriveListedFile, 'teacherName' | 'teacherFolderId'>) =>
    f.teacherFolderId || (f.teacherName || '').trim();

  const handleSyncFromDrive = async () => {
    if (!canSync) return;
    setSyncingDrive(true);
    setSyncStatus('جاري فحص ملفات Google Drive...');
    try {
      let driveFiles: DriveListedFile[] | null = null;
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      if (idToken) {
        driveFiles = await scanDriveContentViaServer<DriveListedFile>({
          idToken,
          kind: 'library',
        });
      }

      if (driveFiles === null) {
        // Fallback to Admin browser OAuth when server returns 503
        let token: string | null = null;
        if (!driveConnected) {
          token = await connectGoogleDrive();
          if (!token) return;
        }
        driveFiles = await scanLibraryFilesInDrive({
          accessToken: token,
          onStatus: (msg) => setSyncStatus(msg),
        });
      }

      const itemsByDriveId = new Map<string, LibraryItem[]>();
      for (const it of items) {
        const fid = extractGoogleDriveFileId(it.fileUrl);
        if (!fid) continue;
        const list = itemsByDriveId.get(fid) || [];
        list.push(it);
        itemsByDriveId.set(fid, list);
      }

      const newFiles: DriveListedFile[] = [];
      const backfillCandidates: PendingSyncPlan['backfillCandidates'] = [];
      const unmatchedMap = new Map<
        string,
        {key: string; folderName: string; folderId?: string; filesCount: number}
      >();

      for (const f of driveFiles) {
        const existingList = itemsByDriveId.get(f.id);
        const match = f.teacherName || f.teacherFolderId
          ? matchTeacherFromFolder(teachers, f.teacherName, f.teacherFolderId)
          : {teacher: null, method: 'none' as const};

        if ((f.teacherName || f.teacherFolderId) && !match.teacher) {
          const key = getFolderKey(f);
          const prev = unmatchedMap.get(key);
          if (prev) {
            prev.filesCount += 1;
          } else {
            unmatchedMap.set(key, {
              key,
              folderName: f.teacherName || 'مجلد غير مسمى',
              folderId: f.teacherFolderId,
              filesCount: 1,
            });
          }
        }

        if (!existingList || existingList.length === 0) {
          newFiles.push(f);
        } else if (f.teacherName || f.teacherFolderId) {
          for (const existingItem of existingList) {
            const matchedUid = match.teacher?.uid || '';
            const matchedName = match.teacher?.displayName || f.teacherName || '';
            const needsUidBackfill = matchedUid
              ? existingItem.teacherUid !== matchedUid
              : !existingItem.teacherUid;
            const needsNameBackfill = matchedName && existingItem.teacherName !== matchedName;
            if (needsUidBackfill || needsNameBackfill) {
              if (matchedUid || (!existingItem.teacherName && f.teacherName)) {
                backfillCandidates.push({
                  item: existingItem,
                  file: f,
                  matchedUid,
                  matchedName,
                });
              } else if (!matchedUid && !existingItem.teacherUid) {
                backfillCandidates.push({
                  item: existingItem,
                  file: f,
                  matchedUid: '',
                  matchedName: f.teacherName || '',
                });
              }
            }
          }
        }
      }

      const unmatchedFolders = Array.from(unmatchedMap.values());
      if (newFiles.length === 0 && backfillCandidates.length === 0) {
        showToast(
          driveFiles.length === 0
            ? 'لا توجد ملفات داخل مجلدات المكتبة في Google Drive بعد.'
            : 'جميع ملفات Google Drive مسجّلة ومربوطة بالمدرسين بالفعل.',
          'info',
        );
        return;
      }

      setSyncFolderChoices({});
      setSyncApplyBackfill(backfillCandidates.length > 0);
      setSyncPlan({
        newFiles,
        backfillCandidates,
        unmatchedFolders,
        totalScanned: driveFiles.length,
      });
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

  const handleConfirmSyncPlan = async () => {
    if (!canSync || !syncPlan) return;
    setCommittingSync(true);
    let importedCount = 0;
    let updatedCount = 0;
    let failedCount = 0;

    const resolveTeacherForFile = (f: DriveListedFile): {uid: string; name: string} => {
      if (!f.teacherName && !f.teacherFolderId) return {uid: '', name: ''};
      const direct = matchTeacherFromFolder(teachers, f.teacherName, f.teacherFolderId);
      if (direct.teacher) {
        return {uid: direct.teacher.uid, name: direct.teacher.displayName.trim()};
      }
      const chosenUid = syncFolderChoices[getFolderKey(f)] || '';
      if (chosenUid) {
        const chosen = teachers.find((t) => t.uid === chosenUid);
        if (chosen) return {uid: chosen.uid, name: chosen.displayName.trim()};
      }
      return {uid: '', name: (f.teacherName || '').trim()};
    };

    try {
      for (let i = 0; i < syncPlan.newFiles.length; i++) {
        const f = syncPlan.newFiles[i];
        try {
          const ref = doc(collection(db, 'libraryItems'));
          const cleanTitle = (stripFileExtension(f.name) || f.name).slice(0, 180);
          const resolved = resolveTeacherForFile(f);
          await setDoc(ref, {
            title: cleanTitle,
            category: f.category,
            gradeId: f.gradeId,
            folder: resolved.name ? `ملفات ${resolved.name}`.slice(0, 120) : 'ملفات Google Drive',
            subject: (f.subject || activeSubjectNames[0] || 'عربي').slice(0, 80),
            description: '',
            fileUrl: f.viewUrl,
            ...(f.id ? {driveFileId: f.id} : {}),
            fileSizeMb: f.sizeMb,
            pagesCount: 0,
            orderIndex: items.length + importedCount + 1,
            isHealthy: true,
            ...(resolved.name ? {teacherName: resolved.name.slice(0, 120)} : {}),
            ...(resolved.uid ? {teacherUid: resolved.uid} : {}),
            createdBy: adminUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          importedCount += 1;
        } catch (fileErr) {
          failedCount += 1;
          console.error('Failed to import Drive library file:', f.name, fileErr);
        }
      }

      if (syncApplyBackfill && syncPlan.backfillCandidates.length > 0) {
        for (const cand of syncPlan.backfillCandidates) {
          try {
            const resolved = resolveTeacherForFile(cand.file);
            if (!resolved.uid && !resolved.name) continue;
            if (cand.item.teacherUid === resolved.uid && cand.item.teacherName === resolved.name) {
              continue;
            }
            const patch: Record<string, unknown> = {updatedAt: serverTimestamp()};
            if (resolved.uid) patch.teacherUid = resolved.uid;
            if (resolved.name) patch.teacherName = resolved.name.slice(0, 120);
            await updateDoc(doc(db, 'libraryItems', cand.item.id), patch);
            updatedCount += 1;
          } catch (updErr) {
            failedCount += 1;
            console.error('Failed to backfill teacher on item:', cand.item.id, updErr);
          }
        }
      }

      await onAudit(
        'sync_drive_library',
        'library',
        DRIVE_ROOT_FOLDER_ID,
        `مزامنة Drive: استيراد ${importedCount} · تحديث نسب مدرس ${updatedCount}${failedCount ? ` · فشل ${failedCount}` : ''}`,
      );
      const parts: string[] = [];
      if (importedCount > 0) parts.push(`تم استيراد ${importedCount} ملف`);
      if (updatedCount > 0) parts.push(`تحديث نسب ${updatedCount} ملف`);
      if (failedCount > 0) parts.push(`فشل ${failedCount}`);
      showToast(parts.join(' · ') || 'لم تتغير أي ملفات.', failedCount > 0 ? 'error' : 'success');
      setSyncPlan(null);
      setSyncFolderChoices({});
      await onRefresh();
    } finally {
      setCommittingSync(false);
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
    if (blockSandboxWrite()) return;
    const added = await addSubjectQuick(newSubjectName);
    if (added) {
      setSubject(added);
      setNewSubjectName('');
      setAddingSubject(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || blockSandboxWrite()) return;
    setUploadError('');

    const cleanFolder = (folder.trim() || 'ملفات عامة').slice(0, 120);
    const cleanSubject = (subject.trim() || availableSubjects[0] || activeSubjectNames[0] || 'عربي').slice(0, 80);
    const cleanDesc = description.trim().slice(0, 500);
    const safePages = Math.round(Math.max(0, Math.min(5000, Number(pagesCount) || 0)));
    const safeOrder = Math.round(Math.max(0, Math.min(10000, Number(orderIndex) || 1)));

    const uploadViaServerOrFallback = async (file: File, targetGrade: number, batchTotalBytes?: number) => {
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      if (idToken) {
        const srvRes = await uploadContentFileToDriveViaServer({
          file,
          kind: 'library',
          subject: cleanSubject,
          gradeId: targetGrade,
          category,
          ...(typeof batchTotalBytes === 'number' && batchTotalBytes > 0 ? {batchTotalBytes} : {}),
          ...(isFullAdmin && effectiveTeacher.driveFolderName
            ? {teacherFolderName: effectiveTeacher.driveFolderName}
            : {}),
          ...(isFullAdmin && effectiveTeacher.driveFolderId
            ? {teacherFolderId: effectiveTeacher.driveFolderId}
            : {}),
          idToken,
          isAdmin: isFullAdmin,
          onProgress: (p) => setUploadProgress(p),
        });
        if (srvRes) return srvRes;
      }

      if (!isFullAdmin) {
        throw new Error('خدمة رفع الملفات غير متاحة حاليًا، يرجى المحاولة لاحقًا أو التواصل مع الإدارة.');
      }

      let token: string | null = null;
      if (!driveConnected) {
        token = await connectGoogleDrive();
        if (!token) throw new Error('تم إلغاء الاتصال.');
      }
      return uploadFileToDrive({
        file,
        folderSegments: getLibraryDrivePath(cleanSubject, targetGrade, category, effectiveTeacher.driveFolderName || effectiveTeacher.name || undefined),
        accessToken: token,
        onProgress: (p) => setUploadProgress(p),
      });
    };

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
        let nextDriveFileId: string | undefined;
        if (uploadMode === 'upload' && selectedFiles.length > 0) {
          if (needsTeacherForDrive) {
            setUploadError('يرجى اختيار المدرس أولًا لحفظ الملف داخل المسار: static data / المادة / اسم المدرس / الصف.');
            setSaving(false);
            return;
          }
          const replaceFile = selectedFiles[0];
          if (isTeacher && !isFullAdmin && replaceFile.size > TEACHER_APPROVAL_THRESHOLD_MB * 1024 * 1024) {
            setUploadError(`استبدال ملف مباشر بملف أكبر من ${TEACHER_APPROVAL_THRESHOLD_MB} MB يتطلب رفعه كملف جديد لموافقة الإدارة.`);
            setSaving(false);
            return;
          }
          setUploadingLabel(`جاري رفع ${replaceFile.name}...`);
          const res = await uploadViaServerOrFallback(replaceFile, gradeId, replaceFile.size);
          nextUrl = res.viewUrl;
          nextSizeMb = res.sizeMb;
          nextDriveFileId = res.fileId;
          if (isFullAdmin && res.shareWarning) showToast(res.shareWarning, 'info');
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
          visibility,
          updatedAt: serverTimestamp(),
        };
        if (nextDriveFileId) payload.driveFileId = nextDriveFileId;
        if (!isTeacher && effectiveTeacher.uid) payload.teacherUid = effectiveTeacher.uid;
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

    // Mode 1: Direct upload via server (no teacher Drive login required)
    if (uploadMode === 'upload') {
      if (selectedFiles.length === 0) {
        setUploadError('اختر ملفًا واحدًا على الأقل من جهازك أو بدّل إلى «رابط».');
        return;
      }
      if (needsTeacherForDrive) {
        setUploadError('يرجى اختيار المدرس أولًا لحفظ الملف داخل المسار: static data / المادة / اسم المدرس / الصف.');
        return;
      }

      const batchTotalBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);
      const batchTotalMb = batchTotalBytes / (1024 * 1024);

      if (isTeacher && !isFullAdmin) {
        if (teacherQuotaStats.totalMb + batchTotalMb > TEACHER_TOTAL_QUOTA_MB) {
          setUploadError(
            `تجاوزت الحد الكلي لمساحة التخزين (${TEACHER_TOTAL_QUOTA_MB} MB). المستخدم: ${formatSizeMb(teacherQuotaStats.totalMb)} · المتبقي: ${formatSizeMb(teacherQuotaStats.remainingTotalMb)}. احذف ملفات قديمة لتحرير مساحة.`,
          );
          return;
        }
        if (teacherQuotaStats.dailyMb + batchTotalMb > TEACHER_DAILY_QUOTA_MB) {
          setUploadError(
            `تجاوزت الحد اليومي للرفع (${TEACHER_DAILY_QUOTA_MB} MB). المرفوع اليوم: ${formatSizeMb(teacherQuotaStats.dailyMb)} · المتبقي اليوم: ${formatSizeMb(teacherQuotaStats.remainingDailyMb)}.`,
          );
          return;
        }
      }

      setSaving(true);
      try {
        let createdCount = 0;
        let pendingCount = 0;
        let lastWarning: string | undefined;

        for (let i = 0; i < selectedFiles.length; i++) {
          const file = selectedFiles[i];
          setUploadingLabel(
            isFullAdmin
              ? `جاري الرفع (${i + 1}/${selectedFiles.length}): ${file.name}`
              : `جاري رفع الملف (${i + 1}/${selectedFiles.length}): ${file.name}`,
          );
          setUploadProgress(0);
          const uploaded = await uploadViaServerOrFallback(file, gradesToPublish[0], batchTotalBytes);
          if (isFullAdmin && uploaded.shareWarning) lastWarning = uploaded.shareWarning;

          const itemTitle =
            selectedFiles.length === 1 && title.trim().length >= 2
              ? title.trim().slice(0, 180)
              : (stripFileExtension(file.name) || 'ملف دراسي').slice(0, 180);

          const requiresApproval =
            isTeacher &&
            !isFullAdmin &&
            (('requiresApproval' in uploaded && Boolean(uploaded.requiresApproval)) ||
              batchTotalMb > TEACHER_APPROVAL_THRESHOLD_MB ||
              file.size > TEACHER_APPROVAL_THRESHOLD_MB * 1024 * 1024);

          const uploadedBytes =
            'fileSizeBytes' in uploaded && typeof uploaded.fileSizeBytes === 'number' && uploaded.fileSizeBytes > 0
              ? Math.round(uploaded.fileSizeBytes)
              : Math.round(file.size);

          for (const gId of gradesToPublish) {
            if (requiresApproval) {
              const ref = doc(collection(db, 'pendingLibraryUploads'));
              await setDoc(ref, {
                title: itemTitle,
                category,
                gradeId: gId,
                folder: cleanFolder,
                subject: cleanSubject,
                description: cleanDesc,
                fileUrl: uploaded.viewUrl,
                ...(uploaded.fileId ? {driveFileId: uploaded.fileId} : {}),
                fileSizeMb: Math.min(TEACHER_DAILY_QUOTA_MB, uploaded.sizeMb),
                ...(uploadedBytes > 0 ? {fileSizeBytes: uploadedBytes} : {}),
                pagesCount: safePages,
                orderIndex: safeOrder + i,
                visibility,
                ...(effectiveTeacher.uid ? {teacherUid: effectiveTeacher.uid} : {}),
                ...(effectiveTeacher.name ? {teacherName: effectiveTeacher.name.slice(0, 120)} : {}),
                status: 'pending',
                reason: `حجم الرفع يتجاوز ${TEACHER_APPROVAL_THRESHOLD_MB} MB ويتطلب موافقة الإدارة قبل الظهور للطلاب`,
                createdBy: adminUid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              pendingCount += 1;
              await onAudit(
                'submit_large_upload',
                'pendingLibraryUpload',
                ref.id,
                `رفع ملف كبير بانتظار الموافقة: "${itemTitle}" (${uploaded.sizeMb} MB)`,
              );
            } else {
              const ref = doc(collection(db, 'libraryItems'));
              await setDoc(ref, {
                title: itemTitle,
                category,
                gradeId: gId,
                folder: cleanFolder,
                subject: cleanSubject,
                description: cleanDesc,
                fileUrl: uploaded.viewUrl,
                ...(uploaded.fileId ? {driveFileId: uploaded.fileId} : {}),
                fileSizeMb: uploaded.sizeMb,
                pagesCount: safePages,
                orderIndex: safeOrder + i,
                isHealthy: true,
                visibility,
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
                isFullAdmin && uploaded.drivePathLabel
                  ? `رفع "${itemTitle}" (${uploaded.drivePathLabel})`
                  : `رفع ملف "${itemTitle}" (${getGradeName(gId)} - ${getCategoryLabel(category)})`,
              );
            }
          }
        }
        if (pendingCount > 0 && createdCount === 0) {
          showToast(
            `تم رفع ${pendingCount} ملف بنجاح، وبما أن الحجم يتجاوز ${TEACHER_APPROVAL_THRESHOLD_MB} MB فلن يظهر للطلاب إلا بعد موافقة الإدارة.`,
            'info',
          );
        } else if (pendingCount > 0) {
          showToast(`تم نشر ${createdCount} ملف، وإرسال ${pendingCount} ملف لموافقة الإدارة.`, 'success');
        } else {
          showToast(
            isFullAdmin
              ? `تم رفع ونشر ${createdCount} ملف بنجاح`
              : `تم رفع ونشر ${createdCount} ملف في ${getCategoryLabel(category)} بنجاح`,
            'success',
          );
        }
        if (isFullAdmin && lastWarning) showToast(lastWarning, 'info');
        resetForm();
        await onRefresh();
      } catch (err) {
        if (err instanceof DriveAuthExpiredError) disconnectGoogleDrive();
        const msg = err instanceof Error ? err.message : 'تعذر رفع الملفات حاليًا.';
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
          visibility,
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
    if (!canManage || !copyingItem || blockSandboxWrite()) return;
    try {
      const ref = doc(collection(db, 'libraryItems'));
      const driveId = resolveItemDriveId(copyingItem);
      await setDoc(ref, {
        title: copyingItem.title,
        category: copyingItem.category,
        gradeId: copyTargetGrade,
        folder: copyingItem.folder,
        subject: copyingItem.subject,
        description: copyingItem.description || '',
        fileUrl: copyingItem.fileUrl,
        ...(driveId ? {driveFileId: driveId} : {}),
        fileSizeMb: copyingItem.fileSizeMb ?? 0,
        pagesCount: copyingItem.pagesCount,
        orderIndex: copyingItem.orderIndex,
        isHealthy: copyingItem.isHealthy,
        visibility: copyingItem.visibility === 'teacher_students' ? 'teacher_students' : 'public',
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

  const handleApprovePending = async (pending: PendingLibraryUpload) => {
    if (!isFullAdmin || isTeacher || blockSandboxWrite()) return;
    setApprovingId(pending.id);
    try {
      const driveId = resolveItemDriveId(pending);
      if (driveId) {
        const idToken = user ? await user.getIdToken().catch(() => null) : null;
        if (idToken) {
          const fin = await finalizeDriveContentFileViaServer({idToken, fileId: driveId});
          if (fin.shareWarning) showToast(fin.shareWarning, 'info');
        }
      }

      const batch = writeBatch(db);
      const libRef = doc(collection(db, 'libraryItems'));
      batch.set(libRef, {
        title: pending.title,
        category: pending.category,
        gradeId: pending.gradeId,
        folder: pending.folder,
        subject: pending.subject,
        description: pending.description || '',
        fileUrl: pending.fileUrl,
        ...(driveId ? {driveFileId: driveId} : {}),
        fileSizeMb: pending.fileSizeMb,
        pagesCount: pending.pagesCount,
        orderIndex: pending.orderIndex,
        isHealthy: true,
        visibility: pending.visibility === 'teacher_students' ? 'teacher_students' : 'public',
        teacherUid: pending.teacherUid || pending.createdBy,
        ...(pending.teacherName ? {teacherName: pending.teacherName} : {}),
        approvedBy: adminUid,
        approvedAt: serverTimestamp(),
        createdBy: pending.createdBy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.delete(doc(db, 'pendingLibraryUploads', pending.id));
      await batch.commit();

      await onAudit(
        'approve_library_upload',
        'libraryItem',
        libRef.id,
        `اعتماد ونشر ملف كبير للمعلم "${pending.teacherName || ''}" — "${pending.title}" (${pending.fileSizeMb} MB)`,
      );
      showToast(`تمت الموافقة ونشر «${pending.title}» للطلاب بنجاح`, 'success');
      await onRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اعتماد الملف حاليًا.', 'error');
    } finally {
      setApprovingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!canManage || !deleteTarget || blockSandboxWrite()) return;
    const {item, collection: colName} = deleteTarget;
    const driveId = resolveItemDriveId(item);

    // Prevent deleting a shared Drive file while another grade/record still references it
    const otherCopyExists = driveId
      ? [
          ...items.filter((x) => !(colName === 'libraryItems' && x.id === item.id)),
          ...pendingUploads.filter((x) => !(colName === 'pendingLibraryUploads' && x.id === item.id)),
        ].some((other) => resolveItemDriveId(other) === driveId)
      : false;

    // Teachers ALWAYS auto-delete from Drive when deleting their own file
    const shouldDeleteDrive = Boolean(driveId) && !otherCopyExists && (isTeacher || deleteAlsoFromDrive);

    setDeleting(true);
    try {
      let deletedFromDrive = false;
      if (shouldDeleteDrive && driveId) {
        const idToken = user ? await user.getIdToken().catch(() => null) : null;
        if (idToken) {
          const drvRes = await deleteDriveContentFileViaServer({
            idToken,
            fileId: driveId,
            docCollection: colName,
            docId: item.id,
          });
          if (drvRes.deleted) {
            deletedFromDrive = true;
          } else if (drvRes.skipped && isFullAdmin) {
            // Fallback to Admin browser OAuth only when server credentials are not configured
            let token: string | null = null;
            if (!driveConnected) {
              token = await connectGoogleDrive();
              if (!token) {
                setDeleting(false);
                return;
              }
            }
            await trashDriveFile(driveId, token);
            deletedFromDrive = true;
          }
        }
      }

      await deleteDoc(doc(db, colName, item.id));
      if (colName === 'libraryItems' && editingId === item.id) resetForm();
      await onAudit(
        colName === 'pendingLibraryUploads' ? 'delete_pending_upload' : 'delete_library_item',
        colName,
        item.id,
        deletedFromDrive
          ? `حذف ملف "${item.title}" من المنصة ومن Google Drive`
          : otherCopyExists
            ? `حذف نسخة "${item.title}" من المنصة فقط (يوجد نسخ أخرى لنفس الملف)`
            : `حذف ملف "${item.title}" من المنصة فقط`,
      );
      showToast(
        deletedFromDrive
          ? isFullAdmin
            ? 'تم حذف الملف من المنصة ومن Google Drive بنجاح'
            : 'تم حذف الملف من المنصة ومن مساحة التخزين تلقائيًا'
          : 'تم حذف الملف من قائمة المنصة',
        'info',
      );
      setDeleteTarget(null);
      setDeleteAlsoFromDrive(true);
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
      {/* Google Drive Connection & Sync Panel — Admin ONLY (never shown to teachers) */}
      {canSync && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/25 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <span>التخزين المرتبط: Google Drive</span>
              {serverDriveConfigured ? (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  متصل تلقائيًا عبر الخادم
                </span>
              ) : (
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    driveConnected
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                  }`}
                >
                  {driveConnected ? 'متصل في هذه الجلسة' : 'غير متصل'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              تُحفَظ الملفات بأمان وتُعرَض للطلاب عند فتحها فقط لتوفير الإنترنت.{' '}
              <a
                href={`https://drive.google.com/drive/folders/${DRIVE_ROOT_FOLDER_ID}`}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
              >
                فتح مجلد Drive
                <ExternalLink className="w-3 h-3" />
              </a>
            </p>
            {syncStatus && <p className="text-xs font-semibold text-[#0B57D0] dark:text-blue-300">{syncStatus}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(serverDriveConfigured || driveConnected) && (
              <button
                type="button"
                disabled={syncingDrive}
                onClick={() => void handleSyncFromDrive()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                <FolderSync className="w-4 h-4" />
                {syncingDrive ? 'جاري الفحص...' : 'مزامنة ملفات Drive'}
              </button>
            )}
            {!serverDriveConfigured && (
              driveConnected ? (
                <button
                  type="button"
                  onClick={disconnectGoogleDrive}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  فصل الجلسة
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void connectGoogleDrive()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <GoogleIcon />
                  ربط Google Drive للرفع والمزامنة
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Teacher Storage Quota Indicators (visible to Teachers) */}
      {isTeacher && !isFullAdmin && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <HardDrive className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
              <span>مساحة الرفع المخصصة لحسابك</span>
            </div>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              أكثر من {TEACHER_APPROVAL_THRESHOLD_MB} MB في المرة يتطلب موافقة الإدارة قبل الظهور للطلاب
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">المرفوع اليوم</span>
                <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                  {formatSizeMb(teacherQuotaStats.dailyMb)} / {TEACHER_DAILY_QUOTA_MB} MB
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    teacherQuotaStats.dailyPct >= 95
                      ? 'bg-red-500'
                      : teacherQuotaStats.dailyPct >= 75
                        ? 'bg-amber-500'
                        : 'bg-[#0B57D0]'
                  }`}
                  style={{width: `${teacherQuotaStats.dailyPct}%`}}
                />
              </div>
              <div className="text-[11px] text-slate-500">
                المتبقي اليوم: {formatSizeMb(teacherQuotaStats.remainingDailyMb)}
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">الإجمالي الكلي</span>
                <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                  {formatSizeMb(teacherQuotaStats.totalMb)} / {TEACHER_TOTAL_QUOTA_MB} MB
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    teacherQuotaStats.totalPct >= 95
                      ? 'bg-red-500'
                      : teacherQuotaStats.totalPct >= 75
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                  }`}
                  style={{width: `${teacherQuotaStats.totalPct}%`}}
                />
              </div>
              <div className="text-[11px] text-slate-500">
                المتبقي من الإجمالي: {formatSizeMb(teacherQuotaStats.remainingTotalMb)} · حذف أي ملف يحرر مساحته تلقائيًا
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Admin Queue: Pending Large Teacher Uploads (>100 MB) */}
      {isFullAdmin && !isTeacher && pendingUploads.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
              <Clock className="w-4 h-4 shrink-0" />
              <span>ملفات كبيرة بانتظار موافقة الإدارة ({pendingUploads.length})</span>
            </div>
            <span className="text-xs text-amber-800 dark:text-amber-300">
              لا تظهر للطلاب ولا تصبح متاحة للعرض إلا بعد موافقتك
            </span>
          </div>
          <div className="divide-y divide-amber-200/80 dark:divide-amber-900/60 rounded-lg border border-amber-200 dark:border-amber-900 bg-white dark:bg-slate-900 overflow-hidden">
            {pendingUploads.map((p) => (
              <div key={p.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{p.title}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    المعلم: <strong className="text-slate-700 dark:text-slate-200">{p.teacherName || 'غير محدد'}</strong> ·{' '}
                    {getGradeName(p.gradeId)} · {getCategoryLabel(p.category)} · {p.subject} ·{' '}
                    <strong className="text-amber-700 dark:text-amber-300">{formatSizeMb(getItemMb(p))}</strong>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {p.fileUrl && (
                    <a
                      href={p.fileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      معاينة
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={approvingId === p.id}
                    onClick={() => void handleApprovePending(p)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {approvingId === p.id ? 'جاري النشر...' : 'موافقة ونشر'}
                  </button>
                  <button
                    type="button"
                    disabled={approvingId === p.id}
                    onClick={() => {
                      setDeleteTarget({item: p, collection: 'pendingLibraryUploads'});
                      setDeleteAlsoFromDrive(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    رفض وحذف
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Teacher's Own Pending Uploads Notice */}
      {isTeacher && pendingUploads.length > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
            <Clock className="w-4 h-4 shrink-0" />
            <span>ملفاتك المرفوعة بانتظار موافقة الإدارة ({pendingUploads.length})</span>
          </div>
          <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50 rounded-lg border border-amber-200/80 dark:border-amber-900 bg-white dark:bg-slate-900">
            {pendingUploads.map((p) => (
              <div key={p.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">{p.title}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {getGradeName(p.gradeId)} · {getCategoryLabel(p.category)} · {p.subject} · {formatSizeMb(getItemMb(p))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                    بانتظار الموافقة
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteTarget({item: p, collection: 'pendingLibraryUploads'});
                      setDeleteAlsoFromDrive(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    حذف
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Admin Per-Teacher Storage Usage Dashboard & File Deletion Panel */}
      {isFullAdmin && !isTeacher && teacherStorageRows.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <HardDrive className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
                <span>مؤشرات مساحة رفع المعلمين وإدارة ملفاتهم</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                الحد اليومي: {TEACHER_DAILY_QUOTA_MB} MB · الحد الكلي لكل معلم: {TEACHER_TOTAL_QUOTA_MB} MB · الحد المباشر بدون موافقة: {TEACHER_APPROVAL_THRESHOLD_MB} MB
              </p>
            </div>
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-lg">
              إجمالي استهلاك المعلمين: <strong>{formatSizeMb(totalTeachersUsedMb)}</strong>
            </div>
          </div>

          <div className="space-y-2.5">
            {teacherStorageRows.map((row) => {
              const isOpen = expandedTeacherUid === row.uid;
              const allFiles = [
                ...row.pendingItems.map((p) => ({kind: 'pending' as const, data: p})),
                ...row.approvedItems.map((it) => ({kind: 'approved' as const, data: it})),
              ];
              return (
                <div
                  key={row.uid}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 overflow-hidden"
                >
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-[160px]">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                        <span>{row.displayName}</span>
                        {row.pendingItems.length > 0 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                            {row.pendingItems.length} بانتظار الموافقة
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {row.approvedItems.length} ملف منشور{row.pendingItems.length > 0 ? ` · ${row.pendingItems.length} معلّق` : ''}
                      </div>
                    </div>

                    <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[240px] min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-600 dark:text-slate-400">اليوم</span>
                          <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                            {formatSizeMb(row.dailyMb)} / {TEACHER_DAILY_QUOTA_MB} MB
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${
                              row.dailyPct >= 95 ? 'bg-red-500' : row.dailyPct >= 75 ? 'bg-amber-500' : 'bg-[#0B57D0]'
                            }`}
                            style={{width: `${row.dailyPct}%`}}
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-600 dark:text-slate-400">الإجمالي</span>
                          <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                            {formatSizeMb(row.totalMb)} / {TEACHER_TOTAL_QUOTA_MB} MB
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${
                              row.totalPct >= 95 ? 'bg-red-500' : row.totalPct >= 75 ? 'bg-amber-500' : 'bg-emerald-600'
                            }`}
                            style={{width: `${row.totalPct}%`}}
                          />
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedTeacherUid(isOpen ? null : row.uid)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      <span>{isOpen ? 'إخفاء الملفات' : `إدارة الملفات (${allFiles.length})`}</span>
                      {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {isOpen && (
                    <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                      {allFiles.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500">لم يرفع هذا المعلم أي ملفات بعد.</div>
                      ) : (
                        allFiles.map((entry) => {
                          const d = entry.data;
                          const isPending = entry.kind === 'pending';
                          return (
                            <div key={`${entry.kind}_${d.id}`} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                                  <span className="truncate max-w-[320px]">{d.title}</span>
                                  {isPending && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                      بانتظار الموافقة
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums">
                                  {getGradeName(d.gradeId)} · {getCategoryLabel(d.category)} · {d.subject} · {formatSizeMb(getItemMb(d))}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {d.fileUrl && (
                                  <a
                                    href={d.fileUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-1.5 text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded"
                                    title="فتح الملف"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                  </a>
                                )}
                                {isPending && (
                                  <button
                                    type="button"
                                    disabled={approvingId === d.id}
                                    onClick={() => void handleApprovePending(entry.data as PendingLibraryUpload)}
                                    className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                                  >
                                    موافقة
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteTarget({
                                      item: d,
                                      collection: isPending ? 'pendingLibraryUploads' : 'libraryItems',
                                    });
                                    setDeleteAlsoFromDrive(true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2.5 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  حذف
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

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
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            خريطة تغطية الملفات (كل مرحلة × كل قسم)
          </h3>
          <span className="text-[11px] text-slate-500">
            اضغط على أي خلية لتحديد السنة والقسم وتصفية القائمة
          </span>
        </div>
        <div className="overflow-x-auto">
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
            {coverageGrades.map((g) => {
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
      </div>

      {/* Add / Edit Library Resource Form */}
      {canManage && (
        <form
          ref={formRef}
          onSubmit={(e) => void handleSubmit(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingId ? `تعديل الملف: ${title}` : isFullAdmin ? 'رفع ملف جديد مباشرة إلى Google Drive' : 'رفع ملف جديد'}
              </h3>
              {isFullAdmin && !isTeacher && (
                <p className={`text-[11px] mt-0.5 font-mono ${needsTeacherForDrive ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-slate-500'}`} dir="ltr">
                  static data / {targetDrivePath}
                </p>
              )}
              {isTeacher && !editingId && (
                <p className="text-xs text-slate-500 mt-0.5">
                  اختر السنة الدراسية والقسم داخل السنة ثم ارفع الملف مباشرة.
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
                  {isFullAdmin ? 'رفع إلى Drive' : 'رفع ملف'}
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
                  ? `تم اختيار ${selectedFiles.length} ملف للرفع`
                  : 'اسحب الملفات هنا أو اضغط للاختيار من جهازك'}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                PDF، Word، PowerPoint، Excel، صور (PNG/JPG/WEBP)، أو صوت (MP3/WAV) — حتى {maxSingleFileMb} MB لكل ملف
                {isTeacher && !isFullAdmin
                  ? ` · أكثر من ${TEACHER_APPROVAL_THRESHOLD_MB} MB يُرفَع وينتظر موافقة الإدارة`
                  : isFullAdmin && !editingId
                    ? ' · يُحفَظ مباشرة داخل مجلد الصف والقسم في Drive'
                    : ''}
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
                  className="w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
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
              className="sm:col-span-2 lg:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value === 'teacher_students' ? 'teacher_students' : 'public')}
              aria-label="الظهور للطلاب"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-semibold text-slate-900 dark:text-white"
            >
              <option value="public">الظهور: عام لكل طلاب الصف</option>
              <option value="teacher_students">الظهور: طلابي المنضمون فقط</option>
            </select>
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
                    ? isFullAdmin
                      ? `رفع إلى Drive ونشر (${targetGrades.length} صف)`
                      : `رفع ونشر (${targetGrades.length} صف)`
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
        <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0">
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
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{it.title}</span>
                        {it.visibility === 'teacher_students' && (
                          <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                            لطلابي فقط
                          </span>
                        )}
                      </div>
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
                        {isTeacher && it.createdBy !== adminUid && it.teacherUid === adminUid && (
                          <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40">
                            منسوب من الإدارة
                          </span>
                        )}
                        {canManage && (!isTeacher || it.createdBy === adminUid || (Boolean(it.teacherUid) && it.teacherUid === adminUid)) && (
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
                                setDeleteTarget({item: it, collection: 'libraryItems'});
                                setDeleteAlsoFromDrive(true);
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

      {/* Explicit Confirmation Modal for Deleting Files (with Google Drive auto-delete) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">تأكيد حذف الملف</h4>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  هل أنت متأكد من حذف «{deleteTarget.item.title}» من منصة المذاكرة؟
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isTeacher && !isFullAdmin && resolveItemDriveId(deleteTarget.item) && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                سيتم حذف هذا الملف نهائيًا من المنصة ومن مساحة التخزين السحابي تلقائيًا، وسيتم تحرير مساحته من حصتك فورًا.
              </div>
            )}

            {isFullAdmin && resolveItemDriveId(deleteTarget.item) && (
              <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteAlsoFromDrive}
                  onChange={(e) => setDeleteAlsoFromDrive(e.target.checked)}
                  className="mt-0.5 accent-red-600"
                />
                <span className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  حذف الملف أيضًا من Google Drive تلقائيًا لتحرير المساحة.
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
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

      {/* Admin-only Sync Review Modal (with Teacher Folder Matching + Backfill) */}
      {canSync && syncPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl max-h-[88dvh] overscroll-contain overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">مراجعة نتائج مزامنة Google Drive</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  تم فحص {syncPlan.totalScanned} ملف · جديد: {syncPlan.newFiles.length} · تحديث نسب مدرس: {syncPlan.backfillCandidates.length}
                </p>
              </div>
              <button
                type="button"
                disabled={committingSync}
                onClick={() => setSyncPlan(null)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {syncPlan.unmatchedFolders.length > 0 && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-3">
                <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
                  تم العثور على مجلدات مدرسين غير مطابقة تلقائيًا — اختر المدرس الصحيح قبل الحفظ:
                </div>
                <div className="space-y-2.5">
                  {syncPlan.unmatchedFolders.map((uf) => (
                    <div key={uf.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-200/70 dark:border-amber-900/50 p-2.5">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white">{uf.folderName}</div>
                        <div className="text-[11px] text-slate-500">{uf.filesCount} ملف{uf.folderId ? ` · ID: ${uf.folderId.slice(0, 12)}...` : ''}</div>
                      </div>
                      <select
                        value={syncFolderChoices[uf.key] || ''}
                        onChange={(e) =>
                          setSyncFolderChoices((prev) => ({...prev, [uf.key]: e.target.value}))
                        }
                        className="w-full sm:w-auto sm:min-w-[200px] min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-semibold"
                      >
                        <option value="">ترك بدون ربط حساب معلم</option>
                        {teachers.map((t) => (
                          <option key={t.uid} value={t.uid}>
                            {t.displayName}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {syncPlan.backfillCandidates.length > 0 && (
              <label className="flex items-start gap-2.5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncApplyBackfill}
                  onChange={(e) => setSyncApplyBackfill(e.target.checked)}
                  className="mt-0.5 accent-[#0B57D0]"
                />
                <div className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                  <span className="font-bold">تحديث نسب المدرس للملفات المستوردة سابقًا ({syncPlan.backfillCandidates.length} ملف)</span>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    يحدّث حقلي `teacherUid` و `teacherName` فقط دون تغيير العنوان أو التعديلات اليدوية.
                  </div>
                </div>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={committingSync}
                onClick={() => setSyncPlan(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={committingSync}
                onClick={() => void handleConfirmSyncPlan()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                <FolderSync className="w-4 h-4" />
                {committingSync ? 'جاري التنفيذ...' : 'اعتماد المزامنة الآن'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
