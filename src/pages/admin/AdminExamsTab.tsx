import React, {useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  BookMarked,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import {collection, deleteDoc, doc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where} from 'firebase/firestore';
import {db, makeSafeId} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  EXAM_TYPES,
  getExamTypeLabel,
  getGradeName,
  GRADES,
  type ContentVisibility,
  type Exam,
  type ExamAttempt,
  type ExamQuestion,
  type ExamType,
  type QuestionBankItem,
  type QuestionDifficulty,
  type QuestionType,
} from '../../types';
import {detectGradeIdFromArabic, parseDocxExam, type ParsedDocxExam} from '../../utils/docxParser';
import {normalizeArabicSearch} from '../../utils/arabic';
import {matchesSubjectName, matchKnownSubject} from '../../components/SubjectBar';
import {triggerPushToStudents} from '../../utils/browserNotifications';
import {
  checkContentDriveServerStatus,
  deleteDriveContentFileViaServer,
  downloadDriveFileAsFile,
  downloadDriveFileViaServer,
  DRIVE_ROOT_FOLDER_ID,
  DriveAuthExpiredError,
  extractGoogleDriveFileId,
  getExamDrivePath,
  scanDriveContentViaServer,
  scanExamFilesInDrive,
  uploadContentFileToDriveViaServer,
  uploadFileToDrive,
  type DriveListedExamFile,
} from '../../utils/googleDrive';
import {matchTeacherFromFolder} from '../../utils/teacherMatch';

interface TeacherOption {
  uid: string;
  displayName: string;
  driveFolderName?: string;
  driveFolderId?: string;
}

interface Props {
  exams: Exam[];
  attempts: ExamAttempt[];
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

const emptyQuestion = (id = 'q_1'): ExamQuestion => ({
  id,
  type: 'mcq',
  prompt: '',
  options: ['', '', '', ''],
  correctAnswer: '',
  marks: 2,
  section: '',
  explanation: '',
});

function toLocalDateTimeInput(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatScheduleLabel(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('ar-EG', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function stripExamFileExtension(fileName: string): string {
  return fileName.replace(/\.(docx?|rtf|odt|pdf)$/i, '').trim();
}

function detectGradeFromText(raw: string): number | null {
  return detectGradeIdFromArabic(raw);
}

function buildAutoExamTitle(parsed: ParsedDocxExam, fallbackFileName: string, resolvedSubject: string): string {
  const baseTitle = (parsed.title || '').trim() || stripExamFileExtension(fallbackFileName).replace(/[_-]+/g, ' ').trim();
  const normBase = normalizeArabicSearch(baseTitle);
  const parts: string[] = [baseTitle];

  if (resolvedSubject) {
    const normSubj = normalizeArabicSearch(resolvedSubject).replace(/^ال/, '');
    if (normSubj.length >= 2 && !normBase.includes(normSubj)) {
      parts.push(resolvedSubject);
    }
  }

  const termYearParts: string[] = [];
  if (parsed.term && !normBase.includes(normalizeArabicSearch(parsed.term))) {
    termYearParts.push(parsed.term);
  }
  if (parsed.academicYear && !baseTitle.includes(parsed.academicYear)) {
    termYearParts.push(parsed.academicYear);
  }
  if (termYearParts.length > 0) {
    parts.push(termYearParts.join(' '));
  }

  return parts.join(' – ').slice(0, 140);
}

function detectExamTypeFromText(raw: string): ExamType | null {
  const n = normalizeArabicSearch(raw);
  if (!n) return null;
  if (/(?:نماذج\s*_?\s*امتحان|نموذج\s*امتحان|نماذج\s*04|نموذج|نماذج)/.test(n)) return 'models';
  if (/(?:امتحانات\s*_?\s*موقت|امتحان\s*موقت|اختبار\s*موقت|موقت)/.test(n)) return 'timed';
  if (/(?:اختبارات\s*_?\s*شامل|امتحان\s*شامل|اختبار\s*شامل|شامل|مراجعه\s*نهاي|نصف\s*العام|اخر\s*العام)/.test(n)) {
    return 'comprehensive';
  }
  if (/(?:اختبارات\s*_?\s*الوحد|علي\s*(?:كل\s*)?(?:ال)?وحد|اختبار\s*وحد|امتحان\s*وحد|\bوحد(?:ه|ات)\b)/.test(n)) {
    return 'unit';
  }
  if (/(?:اختبارات\s*_?\s*الدروس|علي\s*(?:كل\s*)?(?:ال)?درس|اختبار\s*درس|امتحان\s*درس|\bدروس\b|\bدرس\b)/.test(n)) {
    return 'lesson';
  }
  return null;
}

function detectSubjectExact(raw: string | undefined, availableSubjects: string[]): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  const exact = availableSubjects.find((s) => matchesSubjectName(clean, s));
  if (exact) return exact;
  const normRaw = normalizeArabicSearch(clean);
  const contained = availableSubjects.find((s) => {
    const ns = normalizeArabicSearch(s).replace(/^ال/, '');
    return ns.length >= 2 && normRaw.includes(ns);
  });
  return contained || null;
}

export const AdminExamsTab: React.FC<Props> = ({
  exams,
  attempts,
  isFullAdmin,
  isTeacher: isTeacherProp,
  teacherName: teacherNameProp = '',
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
    isTeacher: isTeacherCtx,
    adminMember,
    adminDisplayName,
    isViewAsSandbox,
  } = useApp();
  const blockSandboxWrite = () => {
    if (!isViewAsSandbox) return false;
    showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
    return true;
  };
  const isTeacher = isTeacherProp ?? isTeacherCtx;
  const canManage = isFullAdmin || isTeacher;
  const canSync = isFullAdmin && !isTeacher;
  const needsApproval = isTeacher && adminMember?.requireApproval === true;
  const [serverDriveConfigured, setServerDriveConfigured] = useState<boolean | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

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
    if (isTeacher && Array.isArray(allowedSubjects) && allowedSubjects.length > 0) {
      return allowedSubjects;
    }
    return activeSubjectNames;
  }, [isTeacher, allowedSubjects, activeSubjectNames]);

  const availableGrades = useMemo(() => {
    if (isTeacher && Array.isArray(allowedGrades) && allowedGrades.length > 0) {
      return GRADES.filter((g) => allowedGrades.includes(g.id));
    }
    return GRADES;
  }, [isTeacher, allowedGrades]);

  const defaultGradeId = availableGrades[0]?.id ?? 4;
  const defaultSubject = availableSubjects[0] || activeSubjectNames[0] || 'عربي';
  const resolvedSelfTeacherName = (teacherNameProp || adminDisplayName || '').trim();

  // Google Drive archiving state (uploaded strictly on Save!)
  const [archiveToDrive, setArchiveToDrive] = useState(true);
  const [pendingDocxFile, setPendingDocxFile] = useState<File | null>(null);
  const [driveArchiving, setDriveArchiving] = useState(false);
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [lastDrivePath, setLastDrivePath] = useState<string | null>(null);

  // Sequential Google Drive exam sync & review queue (Admin only)
  const [driveScanning, setDriveScanning] = useState(false);
  const [driveScanStatus, setDriveScanStatus] = useState('');
  const [driveSyncQueue, setDriveSyncQueue] = useState<DriveListedExamFile[]>([]);
  const [driveSyncIndex, setDriveSyncIndex] = useState(0);
  const [driveSyncLoadingItem, setDriveSyncLoadingItem] = useState(false);
  const [driveSyncApproved, setDriveSyncApproved] = useState(0);
  const [driveSyncSkipped, setDriveSyncSkipped] = useState(0);
  const [driveSyncError, setDriveSyncError] = useState<string | null>(null);
  const [syncTeacherName, setSyncTeacherName] = useState('');
  const [syncTeacherFolderId, setSyncTeacherFolderId] = useState('');
  const [syncTeacherUnmatched, setSyncTeacherUnmatched] = useState(false);
  const [driveUploadFailedConfirm, setDriveUploadFailedConfirm] = useState<string | null>(null);
  const [unmatchedExamFolders, setUnmatchedExamFolders] = useState<
    Array<{
      key: string;
      folderName: string;
      folderId?: string;
      filesCount: number;
      existingExamIds: string[];
    }>
  >([]);
  const [unmatchedFolderChoices, setUnmatchedFolderChoices] = useState<Record<string, string>>({});
  const [linkingFolderKey, setLinkingFolderKey] = useState<string | null>(null);
  const activeDriveSyncFile = driveSyncQueue.length > 0 ? driveSyncQueue[driveSyncIndex] ?? null : null;

  // Inline add-subject state
  const [addingSubject, setAddingSubject] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<ExamType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [storageFilter, setStorageFilter] = useState<'all' | 'db_only' | 'with_drive'>('all');
  const [showAnalytics, setShowAnalytics] = useState(false);

  // Creator / Editor State
  const [showCreator, setShowCreator] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState(() => defaultSubject);
  const [gradeId, setGradeId] = useState(() => defaultGradeId);
  const [examType, setExamType] = useState<ExamType>('lesson');
  const [selectedTeacherUid, setSelectedTeacherUid] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [availableFromStr, setAvailableFromStr] = useState('');
  const [availableUntilStr, setAvailableUntilStr] = useState('');
  const [publishAtStr, setPublishAtStr] = useState('');
  const [shuffleQuestions, setShuffleQuestions] = useState(false);
  const [shuffleOptions, setShuffleOptions] = useState(false);
  const [shareAnswersWithTeachers, setShareAnswersWithTeachers] = useState(false);
  const [isPublished, setIsPublished] = useState(true);
  const [visibility, setVisibility] = useState<ContentVisibility>('public');
  const [sourceFileName, setSourceFileName] = useState('');
  const [sourceFileUrl, setSourceFileUrl] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [parsingDocx, setParsingDocx] = useState(false);
  const [parsedBy, setParsedBy] = useState<'ai' | 'local' | null>(null);
  const [autoMetaSummary, setAutoMetaSummary] = useState<string>('');
  const [questions, setQuestions] = useState<ExamQuestion[]>([emptyQuestion('q_1')]);

  // Question Bank pull modal
  const [bankModalOpen, setBankModalOpen] = useState(false);
  const [bankItems, setBankItems] = useState<QuestionBankItem[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [bankDifficulty, setBankDifficulty] = useState<QuestionDifficulty | 'all'>('all');
  const [bankType, setBankType] = useState<QuestionType | 'all'>('all');
  const [bankSelectedIds, setBankSelectedIds] = useState<Set<string>>(new Set());
  const [bankRandomCount, setBankRandomCount] = useState(5);

  // Per-exam class analytics & re-grade
  const [analyticsExam, setAnalyticsExam] = useState<Exam | null>(null);
  const [regradingExamId, setRegradingExamId] = useState<string | null>(null);

  // Inline delete confirm & busy row
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const effectiveTeacher = useMemo(() => {
    if (isTeacher) {
      return {uid: adminUid, name: resolvedSelfTeacherName, driveFolderName: '', driveFolderId: ''};
    }
    if (selectedTeacherUid) {
      const matched = teachers.find((t) => t.uid === selectedTeacherUid);
      if (matched) {
        return {
          uid: matched.uid,
          name: matched.displayName.trim(),
          driveFolderName: matched.driveFolderName || matched.displayName.trim(),
          driveFolderId: matched.driveFolderId || '',
        };
      }
    }
    if (activeDriveSyncFile && (syncTeacherName || syncTeacherFolderId)) {
      const matched = matchTeacherFromFolder(teachers, syncTeacherName, syncTeacherFolderId);
      if (matched.teacher) {
        return {
          uid: matched.teacher.uid,
          name: matched.teacher.displayName.trim(),
          driveFolderName: matched.teacher.driveFolderName || matched.teacher.displayName.trim(),
          driveFolderId: matched.teacher.driveFolderId || '',
        };
      }
      return {
        uid: '',
        name: syncTeacherName.trim(),
        driveFolderName: syncTeacherName.trim(),
        driveFolderId: syncTeacherFolderId,
      };
    }
    return {uid: '', name: '', driveFolderName: '', driveFolderId: ''};
  }, [isTeacher, adminUid, resolvedSelfTeacherName, activeDriveSyncFile, syncTeacherName, syncTeacherFolderId, selectedTeacherUid, teachers]);

  const needsTeacherForDrive =
    isFullAdmin && !effectiveTeacher.driveFolderName && !effectiveTeacher.name;

  const targetDrivePathLabel = useMemo(() => {
    const folderTeacher = effectiveTeacher.driveFolderName || effectiveTeacher.name;
    if (folderTeacher) {
      return `static data / ${getExamDrivePath(
        subject || defaultSubject,
        gradeId,
        examType,
        folderTeacher,
      ).join(' / ')}`;
    }
    const base = getExamDrivePath(subject || defaultSubject, gradeId, examType);
    return isFullAdmin
      ? `static data / ${[base[0], '[اختر المدرس]', ...base.slice(1)].join(' / ')}`
      : `static data / ${base.join(' / ')}`;
  }, [subject, defaultSubject, gradeId, examType, effectiveTeacher.driveFolderName, effectiveTeacher.name, isFullAdmin]);

  const resetForm = () => {
    setEditingExamId(null);
    setTitle('');
    setSubject(defaultSubject);
    setGradeId(defaultGradeId);
    setExamType('lesson');
    setSelectedTeacherUid('');
    setSyncTeacherName('');
    setSyncTeacherFolderId('');
    setSyncTeacherUnmatched(false);
    setDriveUploadFailedConfirm(null);
    setDurationMinutes(30);
    setAutoMetaSummary('');
    setAvailableFromStr('');
    setAvailableUntilStr('');
    setPublishAtStr('');
    setShuffleQuestions(false);
    setShuffleOptions(false);
    setShareAnswersWithTeachers(false);
    setIsPublished(true);
    setVisibility('public');
    setSourceFileName('');
    setSourceFileUrl('');
    setPendingDocxFile(null);
    setWarnings([]);
    setParsedBy(null);
    setLastDrivePath(null);
    setQuestions([emptyQuestion('q_1')]);
  };

  const scrollToForm = () => {
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  };

  const openNewExam = () => {
    resetForm();
    setShowCreator(true);
    scrollToForm();
  };

  const openEditExam = (ex: Exam) => {
    setEditingExamId(ex.id);
    setTitle(ex.title);
    setSubject(ex.subject);
    setGradeId(ex.gradeId);
    setExamType(ex.examType);
    setSelectedTeacherUid(ex.teacherUid || '');
    setSyncTeacherName('');
    setDurationMinutes(ex.durationMinutes);
    setAvailableFromStr(toLocalDateTimeInput(ex.availableFromMs));
    setAvailableUntilStr(toLocalDateTimeInput(ex.availableUntilMs));
    setPublishAtStr(toLocalDateTimeInput(ex.publishAtMs));
    setShuffleQuestions(Boolean(ex.shuffleQuestions));
    setShuffleOptions(Boolean(ex.shuffleOptions));
    setShareAnswersWithTeachers(Boolean(ex.shareAnswersWithTeachers));
    setIsPublished(ex.isPublished !== false);
    setVisibility(ex.visibility === 'teacher_students' ? 'teacher_students' : 'public');
    setSourceFileName(ex.sourceFileName || '');
    setSourceFileUrl(ex.sourceFileUrl || '');
    setPendingDocxFile(null);
    setWarnings([]);
    setParsedBy(null);
    setQuestions(
      ex.questions.length > 0
        ? ex.questions.map((q, i) => ({
            id: q.id || `q_${i + 1}`,
            type: q.type || 'essay',
            prompt: q.prompt || '',
            options: Array.isArray(q.options) ? [...q.options] : [],
            correctAnswer: q.correctAnswer || '',
            marks: Math.max(0.5, Number(q.marks) || 1),
            section: q.section || '',
            explanation: q.explanation || '',
          }))
        : [emptyQuestion('q_1')],
    );
    setShowCreator(true);
    scrollToForm();
  };

  const openDuplicateExam = (ex: Exam) => {
    setEditingExamId(null);
    setTitle(`نسخة من ${ex.title}`.slice(0, 180));
    setSubject(ex.subject);
    setGradeId(ex.gradeId);
    setExamType(ex.examType);
    setSelectedTeacherUid(ex.teacherUid || '');
    setSyncTeacherName('');
    setDurationMinutes(ex.durationMinutes);
    setAvailableFromStr(toLocalDateTimeInput(ex.availableFromMs));
    setAvailableUntilStr(toLocalDateTimeInput(ex.availableUntilMs));
    setPublishAtStr('');
    setShuffleQuestions(Boolean(ex.shuffleQuestions));
    setShuffleOptions(Boolean(ex.shuffleOptions));
    setShareAnswersWithTeachers(false);
    setIsPublished(false);
    setVisibility(ex.visibility === 'teacher_students' ? 'teacher_students' : 'public');
    setSourceFileName(ex.sourceFileName || '');
    setWarnings(['تم نسخ الامتحان كمسودة جديدة. راجع العنوان والصف الدراسي ثم احفظه أو انشره.']);
    setParsedBy(null);
    setQuestions(
      ex.questions.length > 0
        ? ex.questions.map((q, i) => ({
            id: `q_${Date.now().toString(36)}_${i + 1}`,
            type: q.type || 'essay',
            prompt: q.prompt || '',
            options: Array.isArray(q.options) ? [...q.options] : [],
            correctAnswer: q.correctAnswer || '',
            marks: Math.max(0.5, Number(q.marks) || 1),
            section: q.section || '',
            explanation: q.explanation || '',
          }))
        : [emptyQuestion('q_1')],
    );
    setShowCreator(true);
    scrollToForm();
  };

  const handleConnectDrive = async () => {
    setDriveConnecting(true);
    try {
      const token = await connectGoogleDrive();
      if (token) {
        showToast('تم ربط Google Drive لحفظ نسخ ملفات الامتحانات', 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر ربط Google Drive', 'error');
    } finally {
      setDriveConnecting(false);
    }
  };

  const stopDriveExamSync = (summary?: {approved: number; skipped: number}) => {
    setDriveSyncQueue([]);
    setDriveSyncIndex(0);
    setDriveSyncLoadingItem(false);
    setDriveSyncError(null);
    setDriveSyncApproved(0);
    setDriveSyncSkipped(0);
    if (summary) {
      showToast(
        `اكتملت مراجعة امتحانات Drive: تمت الموافقة على ${summary.approved} امتحان وتخطي ${summary.skipped}.`,
        summary.approved > 0 ? 'success' : 'info',
      );
    }
  };

  const loadDriveQueueItem = async (
    queue: DriveListedExamFile[],
    index: number,
    tokenOverride?: string | null,
  ) => {
    const item = queue[index];
    if (!item) return;
    setEditingExamId(null);
    setPendingDocxFile(null);
    setDriveSyncError(null);
    setDriveSyncLoadingItem(true);
    setDriveSyncIndex(index);
    setShowCreator(true);
    setSourceFileName(item.name);
    setSourceFileUrl(item.viewUrl);
    setGradeId(item.gradeId);
    setExamType(item.examType);
    setSyncTeacherName(item.teacherName || '');
    setSyncTeacherFolderId(item.teacherFolderId || '');

    const match = item.teacherName || item.teacherFolderId
      ? matchTeacherFromFolder(teachers, item.teacherName, item.teacherFolderId)
      : {teacher: null, method: 'none' as const};
    setSelectedTeacherUid(match.teacher?.uid || '');
    setSyncTeacherUnmatched(Boolean((item.teacherName || item.teacherFolderId) && !match.teacher));

    const matchedSubj = detectSubjectExact(item.subject, activeSubjectNames);
    setSubject(matchedSubj || item.subject || activeSubjectNames[0] || 'عربي');
    setTitle(stripExamFileExtension(item.name));
    setDurationMinutes(item.examType === 'models' || item.examType === 'comprehensive' ? 60 : 30);
    setIsPublished(true);
    setQuestions([emptyQuestion('q_1')]);
    setWarnings([]);
    setParsedBy(null);
    setAutoMetaSummary('');

    const isPdf = item.name.toLowerCase().endsWith('.pdf') || item.mimeType === 'application/pdf';
    if (isPdf) {
      setWarnings([
        'هذا الملف بصيغة PDF: تم إرفاق رابطه بالامتحان، ويمكنك إضافة أو مراجعة الأسئلة يدويًا قبل الموافقة.',
      ]);
      setDriveSyncLoadingItem(false);
      window.setTimeout(() => formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'}), 80);
      return;
    }

    try {
      let file: File | null = null;
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      if (idToken) {
        file = await downloadDriveFileViaServer({
          idToken,
          fileId: item.id,
          fileName: item.name,
          mimeType: item.mimeType,
        });
      }
      if (!file) {
        file = await downloadDriveFileAsFile({
          fileId: item.id,
          fileName: item.name,
          mimeType: item.mimeType,
          accessToken: tokenOverride,
        });
      }
      const parsed = await parseDocxExam(file);
      if (parsed.questions.length > 0) setQuestions(parsed.questions);
      setWarnings(parsed.warnings || []);
      setParsedBy(parsed.parsedBy || 'local');
      if (parsed.durationMinutes > 0) setDurationMinutes(parsed.durationMinutes);
      const hintText = `${stripExamFileExtension(item.name)} ${parsed.title || ''} ${parsed.headerText || ''}`;
      const detectedSubj =
        (!matchedSubj && !item.subject && parsed.subject
          ? detectSubjectExact(parsed.subject, activeSubjectNames) || matchKnownSubject(parsed.subject, activeSubjectNames)
          : null) ||
        matchedSubj ||
        item.subject;
      if (detectedSubj && !matchedSubj && !item.subject) {
        setSubject(detectedSubj);
      }
      const detectedGrade =
        parsed.gradeId ??
        (availableGrades.some((g) => g.id === item.gradeId) ? item.gradeId : null) ??
        detectGradeFromText(hintText);
      if (detectedGrade !== null && availableGrades.some((g) => g.id === detectedGrade)) {
        setGradeId(detectedGrade);
      }
      const detectedType = parsed.examType ?? item.examType ?? detectExamTypeFromText(hintText);
      if (detectedType !== null) setExamType(detectedType);
      setTitle(buildAutoExamTitle(parsed, item.name, detectedSubj || parsed.subject || ''));
      const metaBits = [
        detectedSubj || parsed.subject,
        detectedGrade !== null ? getGradeName(detectedGrade) : '',
        parsed.term || '',
        parsed.academicYear || '',
        parsed.durationMinutes > 0 ? `${parsed.durationMinutes} دقيقة` : '',
        match.teacher ? `أ/ ${match.teacher.displayName}` : '',
      ].filter(Boolean);
      setAutoMetaSummary(metaBits.join(' · '));
      if (parsed.warnings?.length) {
        showToast(`تم قراءة «${item.name}» مع ${parsed.warnings.length} تنبيهات — راجع قبل الموافقة`, 'info');
      }
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        disconnectGoogleDrive();
        setDriveSyncError(err.message);
        showToast(err.message, 'error');
      } else {
        const msg = err instanceof Error ? err.message : 'تعذر قراءة ملف الامتحان من Drive.';
        setDriveSyncError(msg);
        showToast(msg, 'error');
      }
    } finally {
      setDriveSyncLoadingItem(false);
      window.setTimeout(() => formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'}), 80);
    }
  };

  const handleSyncExamsFromDrive = async () => {
    if (!canSync || driveScanning) return;

    setDriveScanning(true);
    setDriveScanStatus('جاري فحص مجلدات الامتحانات في Google Drive...');
    try {
      let discovered: DriveListedExamFile[] | null = null;
      let token: string | null = null;
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      if (idToken) {
        discovered = await scanDriveContentViaServer<DriveListedExamFile>({
          idToken,
          kind: 'exams',
          includePdfExams: true,
        });
      }
      if (discovered === null) {
        if (!driveConnected) {
          token = await connectGoogleDrive();
          if (!token) return;
        }
        discovered = await scanExamFilesInDrive({
          accessToken: token,
          includePdf: true,
          onStatus: setDriveScanStatus,
        });
      }

      const examsByDriveId = new Map<string, Exam[]>();
      for (const ex of exams) {
        if (!ex.sourceFileUrl) continue;
        const fid = extractGoogleDriveFileId(ex.sourceFileUrl);
        if (!fid) continue;
        const list = examsByDriveId.get(fid) || [];
        list.push(ex);
        examsByDriveId.set(fid, list);
      }

      // Backfill missing/mismatched teacher attribution on already-synced exams automatically
      // and collect any unmatched teacher folders so admin can link them in one click.
      let backfilledCount = 0;
      const unmatchedMap = new Map<
        string,
        {
          key: string;
          folderName: string;
          folderId?: string;
          filesCount: number;
          existingExamIds: string[];
        }
      >();
      const getFolderKey = (f: DriveListedExamFile) =>
        f.teacherFolderId || normalizeArabicSearch(f.teacherName || '') || 'unknown';

      for (const f of discovered) {
        if (!f.teacherName && !f.teacherFolderId) continue;
        const existingList = examsByDriveId.get(f.id);
        const matched = matchTeacherFromFolder(teachers, f.teacherName, f.teacherFolderId);

        if (!matched.teacher) {
          const key = getFolderKey(f);
          const entry = unmatchedMap.get(key) || {
            key,
            folderName: (f.teacherName || 'مجلد مدرس غير معروف').trim(),
            folderId: f.teacherFolderId,
            filesCount: 0,
            existingExamIds: [],
          };
          entry.filesCount += 1;
          if (existingList) {
            for (const existingExam of existingList) {
              if (!entry.existingExamIds.includes(existingExam.id)) {
                entry.existingExamIds.push(existingExam.id);
              }
              if (!existingExam.teacherName && f.teacherName) {
                try {
                  await updateDoc(doc(db, 'exams', makeSafeId(existingExam.id)), {
                    teacherName: f.teacherName.trim().slice(0, 100),
                    updatedAt: serverTimestamp(),
                  });
                  backfilledCount += 1;
                } catch (updErr) {
                  console.error('Failed to backfill teacherName on exam:', existingExam.id, updErr);
                }
              }
            }
          }
          unmatchedMap.set(key, entry);
          continue;
        }

        if (!existingList) continue;
        for (const existingExam of existingList) {
          if (
            existingExam.teacherUid !== matched.teacher.uid ||
            existingExam.teacherName !== matched.teacher.displayName
          ) {
            try {
              await updateDoc(doc(db, 'exams', makeSafeId(existingExam.id)), {
                teacherUid: matched.teacher.uid,
                teacherName: matched.teacher.displayName.slice(0, 100),
                updatedAt: serverTimestamp(),
              });
              backfilledCount += 1;
            } catch (updErr) {
              console.error('Failed to backfill teacher on exam:', existingExam.id, updErr);
            }
          }
        }
      }

      const unmatchedList = Array.from(unmatchedMap.values());
      setUnmatchedExamFolders(unmatchedList);

      if (backfilledCount > 0) {
        showToast(`تم تحديث نسب المدرس لـ ${backfilledCount} امتحان مستورد سابقًا.`, 'success');
        await onAudit('backfill_exam_teachers', 'exam', DRIVE_ROOT_FOLDER_ID, `تحديث نسب المدرس لـ ${backfilledCount} امتحان`);
        await onRefresh();
      }

      const fresh = discovered.filter((f) => !examsByDriveId.has(f.id));
      if (fresh.length === 0) {
        showToast(
          discovered.length === 0
            ? 'لا توجد ملفات امتحانات (.docx أو .pdf) في مجلدات الامتحانات على Drive.'
            : unmatchedList.length > 0
              ? `تم فحص ${discovered.length} امتحان — توجد ${unmatchedList.length} مجلدات مدرسين بحاجة لربط بحساب المعلم.`
              : backfilledCount > 0
                ? `لا توجد امتحانات جديدة — وتم تحديث نسب ${backfilledCount} امتحان سابق.`
                : `كل الامتحانات على Drive (${discovered.length}) متزامنة بالفعل ولا توجد امتحانات جديدة.`,
          unmatchedList.length > 0 ? 'info' : 'info',
        );
        return;
      }

      setDriveSyncQueue(fresh);
      setDriveSyncApproved(0);
      setDriveSyncSkipped(0);
      showToast(`تم العثور على ${fresh.length} امتحان جديد — سيتم عرضهم للمراجعة والموافقة بالترتيب.`, 'success');
      await loadDriveQueueItem(fresh, 0, token);
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        disconnectGoogleDrive();
      }
      showToast(err instanceof Error ? err.message : 'تعذرت مزامنة الامتحانات من Google Drive.', 'error');
    } finally {
      setDriveScanning(false);
      setDriveScanStatus('');
    }
  };

  const handleLinkUnmatchedExamFolder = async (folder: {
    key: string;
    folderName: string;
    folderId?: string;
    filesCount: number;
    existingExamIds: string[];
  }) => {
    const chosenUid = unmatchedFolderChoices[folder.key] || '';
    const chosen = teachers.find((t) => t.uid === chosenUid);
    if (!chosen) {
      showToast('اختر حساب المعلم من القائمة أولًا.', 'error');
      return;
    }
    setLinkingFolderKey(folder.key);
    try {
      const adminPatch: Record<string, unknown> = {
        driveFolderName: folder.folderName.slice(0, 120),
      };
      if (folder.folderId && /^[a-zA-Z0-9_-]{1,128}$/.test(folder.folderId)) {
        adminPatch.driveFolderId = folder.folderId;
      }
      await updateDoc(doc(db, 'admins', makeSafeId(chosen.uid)), adminPatch);

      let updatedExams = 0;
      for (const exId of folder.existingExamIds) {
        try {
          await updateDoc(doc(db, 'exams', makeSafeId(exId)), {
            teacherUid: chosen.uid,
            teacherName: chosen.displayName.trim().slice(0, 100),
            updatedAt: serverTimestamp(),
          });
          updatedExams += 1;
        } catch (err) {
          console.error('Failed to assign exam to teacher:', exId, err);
        }
      }

      const activeKey = activeDriveSyncFile
        ? activeDriveSyncFile.teacherFolderId || normalizeArabicSearch(activeDriveSyncFile.teacherName || '')
        : '';
      if (activeKey && activeKey === folder.key) {
        setSelectedTeacherUid(chosen.uid);
        setSyncTeacherUnmatched(false);
      }

      setUnmatchedExamFolders((prev) => prev.filter((item) => item.key !== folder.key));
      await onAudit(
        'link_drive_teacher_folder',
        'exam',
        chosen.uid,
        `ربط مجلد Drive "${folder.folderName}" بالمعلم "${chosen.displayName}" وتحديث ${updatedExams} امتحان`,
      );
      showToast(
        `تم ربط مجلد «${folder.folderName}» بالمعلم أ/ ${chosen.displayName}${updatedExams > 0 ? ` ونسب ${updatedExams} امتحان إليه` : ''}.`,
        'success',
      );
      await onRefresh();
    } catch (err) {
      console.error('Failed to link teacher folder:', err);
      showToast('تعذر ربط المجلد بحساب المعلم حاليًا.', 'error');
    } finally {
      setLinkingFolderKey(null);
    }
  };

  const handleSkipDriveQueueItem = async () => {
    if (!activeDriveSyncFile) return;
    const nextSkipped = driveSyncSkipped + 1;
    setDriveSyncSkipped(nextSkipped);
    const nextIndex = driveSyncIndex + 1;
    if (nextIndex >= driveSyncQueue.length) {
      setShowCreator(false);
      resetForm();
      stopDriveExamSync({approved: driveSyncApproved, skipped: nextSkipped});
      return;
    }
    await loadDriveQueueItem(driveSyncQueue, nextIndex);
  };

  const handleDocxUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx')) {
      showToast('يجب اختيار ملف Word بصيغة .docx', 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      showToast('الحد الأقصى لحجم ملف الامتحان 10 ميجابايت.', 'error');
      return;
    }
    setParsingDocx(true);
    setLastDrivePath(null);
    try {
      const parsed = await parseDocxExam(file);
      const cleanFileTitle = stripExamFileExtension(file.name);
      const hintText = `${cleanFileTitle} ${parsed.title || ''} ${parsed.headerText || ''}`;
      const detectedGrade = parsed.gradeId ?? detectGradeFromText(hintText);
      const detectedType = parsed.examType ?? detectExamTypeFromText(hintText);
      const detectedSubj =
        detectSubjectExact(parsed.subject, activeSubjectNames) ||
        detectSubjectExact(hintText, activeSubjectNames) ||
        matchKnownSubject(parsed.subject, activeSubjectNames) ||
        parsed.subject ||
        availableSubjects[0] ||
        '';
      const autoTitle = buildAutoExamTitle(parsed, file.name, detectedSubj);

      setEditingExamId(null);
      setTitle(autoTitle);
      setSubject(detectedSubj);
      if (detectedGrade !== null && availableGrades.some((g) => g.id === detectedGrade)) {
        setGradeId(detectedGrade);
      }
      if (detectedType !== null) setExamType(detectedType);
      setDurationMinutes(
        parsed.durationMinutes > 0
          ? parsed.durationMinutes
          : detectedType === 'models' || detectedType === 'comprehensive'
            ? 60
            : 30,
      );
      setIsPublished(true);
      setSourceFileName(file.name);
      setSourceFileUrl('');
      // IMPORTANT: Hold the Word file locally — NEVER upload to Drive until the admin clicks Save/Publish!
      setPendingDocxFile(file);
      setWarnings(parsed.warnings);
      setParsedBy(parsed.parsedBy || 'local');
      const metaBits = [
        detectedSubj,
        detectedGrade !== null ? getGradeName(detectedGrade) : '',
        parsed.term || '',
        parsed.academicYear || '',
        parsed.durationMinutes > 0 ? `${parsed.durationMinutes} دقيقة` : '',
      ].filter(Boolean);
      setAutoMetaSummary(metaBits.join(' · '));
      if (parsed.questions.length > 0) setQuestions(parsed.questions);
      setShowCreator(true);
      scrollToForm();
      const answeredCount = parsed.questions.filter((q) => q.correctAnswer.trim().length > 0).length;
      showToast(
        `تم استخراج ${parsed.questions.length} سؤال (${answeredCount} بإجابة جاهزة) وتعبئة بيانات الملف تلقائيًا بدون AI — راجع ثم أكد الحفظ`,
        answeredCount === parsed.questions.length && parsed.questions.length > 0 ? 'success' : 'info',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر قراءة ملف Word', 'error');
    } finally {
      setParsingDocx(false);
    }
  };

  const handleReparseWithAi = async () => {
    if (!pendingDocxFile || parsingDocx) return;
    setParsingDocx(true);
    try {
      const parsed = await parseDocxExam(pendingDocxFile, {forceAi: true});
      const cleanFileTitle = stripExamFileExtension(pendingDocxFile.name);
      const hintText = `${cleanFileTitle} ${parsed.title || ''} ${parsed.headerText || ''}`;
      const detectedSubj =
        detectSubjectExact(parsed.subject, activeSubjectNames) ||
        detectSubjectExact(hintText, activeSubjectNames) ||
        matchKnownSubject(parsed.subject, activeSubjectNames) ||
        parsed.subject ||
        subject;
      const detectedGrade = parsed.gradeId ?? detectGradeFromText(hintText);
      const detectedType = parsed.examType ?? detectExamTypeFromText(hintText);
      if (parsed.questions.length > 0) setQuestions(parsed.questions);
      if (parsed.durationMinutes > 0) setDurationMinutes(parsed.durationMinutes);
      if (detectedSubj) setSubject(detectedSubj);
      if (detectedGrade !== null && availableGrades.some((g) => g.id === detectedGrade)) {
        setGradeId(detectedGrade);
      }
      if (detectedType !== null) setExamType(detectedType);
      setTitle(buildAutoExamTitle(parsed, pendingDocxFile.name, detectedSubj));
      setWarnings(parsed.warnings || []);
      setParsedBy(parsed.parsedBy || 'local');
      if (parsed.parsedBy === 'ai') {
        showToast(`تمت إعادة استخراج ${parsed.questions.length} سؤال بالذكاء الاصطناعي`, 'success');
      } else {
        showToast('تعذر التحليل بالذكاء الاصطناعي — تم الاحتفاظ بالتحليل المحلي', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إعادة التحليل بالذكاء الاصطناعي', 'error');
    } finally {
      setParsingDocx(false);
    }
  };

  const handleQuickAddSubject = async () => {
    const added = await addSubjectQuick(newSubjectName);
    if (added) {
      setSubject(added);
      setNewSubjectName('');
      setAddingSubject(false);
    }
  };

  const addQuestion = (type: QuestionType) => {
    if (questions.length >= 50) {
      showToast('الحد الأقصى 50 سؤالًا في الامتحان الواحد.', 'info');
      return;
    }
    setQuestions((prev) => [
      ...prev,
      {
        id: `q_${Date.now().toString(36)}_${prev.length + 1}`,
        type,
        prompt: '',
        options:
          type === 'true_false' ? ['صح', 'خطأ'] : type === 'mcq' ? ['', '', '', ''] : type === 'order' ? ['', '', ''] : [],
        correctAnswer: type === 'true_false' ? 'صح' : '',
        marks: 2,
        section: '',
      },
    ]);
  };

  const updateQuestion = (idx: number, patch: Partial<ExamQuestion>) => {
    setQuestions((prev) => prev.map((q, i) => (i === idx ? {...q, ...patch} : q)));
  };

  const moveQuestion = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= questions.length) return;
    setQuestions((prev) => {
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const duplicateQuestion = (idx: number) => {
    if (questions.length >= 50) {
      showToast('الحد الأقصى 50 سؤالًا في الامتحان الواحد.', 'info');
      return;
    }
    setQuestions((prev) => {
      const copy: ExamQuestion = {
        ...prev[idx],
        id: `q_${Date.now().toString(36)}_${prev.length + 1}`,
        options: [...prev[idx].options],
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const executeSaveExam = async (skipDriveUpload = false, usePersonalDrive = false) => {
    if (!canManage || blockSandboxWrite()) return;
    const cleanQuestions = questions
      .filter((q) => q.prompt.trim().length > 0)
      .slice(0, 50)
      .map((q, idx) => ({
        id: q.id || `q_${idx + 1}`,
        type: q.type,
        prompt: q.prompt.trim().slice(0, 600),
        options: q.options.map((o) => o.trim()).filter(Boolean).slice(0, 10),
        correctAnswer: q.correctAnswer.trim().slice(0, 400),
        marks: Math.max(0.5, Number(q.marks) || 1),
        section: q.section?.slice(0, 80) || '',
        ...(q.explanation && q.explanation.trim()
          ? {explanation: q.explanation.trim().slice(0, 500)}
          : {}),
      }));

    if (title.trim().length < 2 || cleanQuestions.length === 0) {
      showToast('أدخل عنوان الامتحان وسؤالًا واحدًا على الأقل.', 'error');
      return;
    }

    const totalMarks = Math.round(cleanQuestions.reduce((s, q) => s + q.marks, 0) * 100) / 100;
    if (totalMarks < 1) {
      showToast('إجمالي درجات الامتحان يجب أن يكون درجة واحدة على الأقل.', 'error');
      return;
    }
    if (totalMarks > 1000) {
      showToast('إجمالي درجات الامتحان يجب ألا يتجاوز 1000 درجة.', 'error');
      return;
    }

    let availableFromMs: number | undefined;
    let availableUntilMs: number | undefined;
    if (examType === 'timed') {
      const fromParsed = availableFromStr ? new Date(availableFromStr).getTime() : NaN;
      const untilParsed = availableUntilStr ? new Date(availableUntilStr).getTime() : NaN;
      if (!Number.isFinite(fromParsed) || !Number.isFinite(untilParsed)) {
        showToast('يرجى تحديد موعد بداية وموعد انتهاء الامتحان المؤقت.', 'error');
        return;
      }
      if (untilParsed <= fromParsed) {
        showToast('موعد انتهاء الامتحان يجب أن يكون بعد موعد البداية.', 'error');
        return;
      }
      availableFromMs = Math.round(fromParsed);
      availableUntilMs = Math.round(untilParsed);
    }

    setSaving(true);
    const finalSubject = (subject.trim() || activeSubjectNames[0] || 'عربي').slice(0, 80);
    let finalSourceUrl = sourceFileUrl.trim().slice(0, 1000);
    try {
      // Upload pending Word exam file strictly on Save via server-side Drive proxy (zero teacher Drive login)
      if (pendingDocxFile && archiveToDrive && !skipDriveUpload) {
        if (isFullAdmin && needsTeacherForDrive) {
          showToast(
            'يرجى اختيار المدرس أولًا لحفظ ملف Word داخل المسار: static data / المادة / اسم المدرس / الصف.',
            'error',
          );
          setSaving(false);
          return;
        }
        setDriveArchiving(true);
        try {
          const idToken = user ? await user.getIdToken().catch(() => null) : null;
          let uploaded: {
            fileId: string;
            viewUrl: string;
            drivePathLabel?: string;
            shareWarning?: string;
          } | null = null;

          if (idToken && !usePersonalDrive) {
            uploaded = await uploadContentFileToDriveViaServer({
              file: pendingDocxFile,
              kind: 'exam',
              subject: finalSubject,
              gradeId,
              examType,
              ...(isFullAdmin && effectiveTeacher.driveFolderName
                ? {teacherFolderName: effectiveTeacher.driveFolderName}
                : {}),
              ...(isFullAdmin && effectiveTeacher.driveFolderId
                ? {teacherFolderId: effectiveTeacher.driveFolderId}
                : {}),
              idToken,
              isAdmin: isFullAdmin,
            });
          }

          if (!uploaded) {
            if (!isFullAdmin) {
              throw new Error('خدمة حفظ ملفات الامتحان غير متاحة حاليًا، يمكنك المحاولة لاحقًا أو المتابعة بدون إرفاق الملف.');
            }
            let token: string | null = null;
            if (!driveConnected) {
              token = await connectGoogleDrive();
              if (!token) {
                throw new Error('تم إلغاء ربط Google Drive — لم يُرفع ملف Word.');
              }
            }
            const folderSegments = getExamDrivePath(
              finalSubject,
              gradeId,
              examType,
              effectiveTeacher.driveFolderName || effectiveTeacher.name || undefined,
            );
            uploaded = await uploadFileToDrive({
              file: pendingDocxFile,
              folderSegments,
              accessToken: token,
            });
          }

          finalSourceUrl = uploaded.viewUrl;
          if (isFullAdmin && uploaded.drivePathLabel) {
            setLastDrivePath(uploaded.drivePathLabel.startsWith('static data') ? uploaded.drivePathLabel : `static data / ${uploaded.drivePathLabel}`);
          }
          await onAudit(
            'archive_exam_docx_drive',
            'exam_file',
            uploaded.fileId,
            isFullAdmin && uploaded.drivePathLabel
              ? `رفع ملف امتحان "${pendingDocxFile.name}" إلى ${uploaded.drivePathLabel}`
              : `رفع ملف امتحان "${pendingDocxFile.name}"`,
          );
          if (isFullAdmin && uploaded.shareWarning) {
            showToast(uploaded.shareWarning, 'info');
          }
          setDriveUploadFailedConfirm(null);
        } catch (driveErr) {
          if (driveErr instanceof DriveAuthExpiredError) {
            disconnectGoogleDrive();
          }
          const msg = driveErr instanceof Error ? driveErr.message : 'تعذر رفع ملف Word.';
          setDriveUploadFailedConfirm(msg);
          showToast(msg, 'error');
          setSaving(false);
          setDriveArchiving(false);
          return;
        } finally {
          setDriveArchiving(false);
        }
      }

      const emptyModelEssays = cleanQuestions.filter(
        (q) => q.type === 'essay' && !String(q.correctAnswer || '').trim(),
      ).length;
      if (emptyModelEssays > 0) {
        showToast(
          `تنبيه: يوجد ${emptyModelEssays} سؤال مقالي بدون إجابة نموذجية — يُنصح بإضافتها لضمان دقة التصحيح الذكي.`,
          'info',
        );
      }

      const payload: Record<string, unknown> = {
        title: title.trim().slice(0, 180),
        examType,
        gradeId,
        subject: finalSubject,
        durationMinutes: Math.round(Math.max(5, Math.min(300, Number(durationMinutes) || 30))),
        totalMarks,
        questionsCount: cleanQuestions.length,
        questions: cleanQuestions,
        sourceFileName: sourceFileName.slice(0, 180),
        isPublished: needsApproval ? false : isPublished,
        visibility,
        shuffleQuestions,
        shuffleOptions,
        shareAnswersWithTeachers,
      };
      if (publishAtStr) {
        const pubParsed = new Date(publishAtStr).getTime();
        if (Number.isFinite(pubParsed)) {
          payload.publishAtMs = Math.round(pubParsed);
        }
      }
      if (effectiveTeacher.uid && (!editingExamId || !isTeacher)) {
        payload.teacherUid = effectiveTeacher.uid;
      }
      if (effectiveTeacher.name) {
        payload.teacherName = effectiveTeacher.name.slice(0, 100);
      }
      if (finalSourceUrl) {
        payload.sourceFileUrl = finalSourceUrl;
      }
      if (examType === 'timed' && availableFromMs && availableUntilMs) {
        payload.availableFromMs = availableFromMs;
        payload.availableUntilMs = availableUntilMs;
        payload.singleAttempt = true;
      }

      if (editingExamId) {
        await updateDoc(doc(db, 'exams', makeSafeId(editingExamId)), {
          ...payload,
          updatedAt: serverTimestamp(),
        });
        await onAudit(
          'update_exam',
          'exam',
          editingExamId,
          `تعديل امتحان "${String(payload.title)}" (${getGradeName(gradeId)} - ${finalSubject})`,
        );
        showToast('تم حفظ تعديلات الامتحان بنجاح', 'success');
      } else {
        const ref = doc(collection(db, 'exams'));
        await setDoc(ref, {
          ...payload,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Automatically notify target audience only if published on creation
        if (!needsApproval && isPublished) {
          const examNotifTitle = `امتحان جديد: ${String(payload.title).slice(0, 100)}`;
          const ownerTeacherUid = String(effectiveTeacher.uid || adminUid);
          const isTeacherOnly = visibility === 'teacher_students';
          const examNotifBody = isTeacherOnly
            ? `تم إضافة ${getExamTypeLabel(examType)} جديد لطلاب المعلم في مادة ${finalSubject}.`
            : `تم إضافة ${getExamTypeLabel(examType)} في مادة ${finalSubject} لطلاب ${getGradeName(gradeId)}.`;
          try {
            const notifPayload: Record<string, unknown> = isTeacherOnly
              ? {
                  target: `teacher_${ownerTeacherUid}`,
                  targetTeacherUid: ownerTeacherUid,
                  title: examNotifTitle,
                  body: examNotifBody,
                  type: 'new_exam',
                  link: `/exams/${ref.id}`,
                  createdBy: adminUid,
                  createdAt: serverTimestamp(),
                }
              : {
                  target: `grade_${gradeId}`,
                  gradeId,
                  title: examNotifTitle,
                  body: examNotifBody,
                  type: 'new_exam',
                  link: `/exams/${ref.id}`,
                  createdBy: adminUid,
                  createdAt: serverTimestamp(),
                };
            await setDoc(doc(collection(db, 'notifications')), notifPayload);
          } catch (notifErr) {
            console.warn('Exam notification write skipped:', notifErr);
          }
          if (!isTeacherOnly) {
            triggerPushToStudents({
              target: 'grade',
              gradeId,
              title: examNotifTitle,
              body: examNotifBody,
              url: `/exams/${ref.id}`,
              tag: `exam-${ref.id}`,
            });
          }
        }

        await onAudit(
          'create_exam',
          'exam',
          ref.id,
          `${!needsApproval && isPublished ? 'نشر' : 'حفظ مسودة'} امتحان "${String(payload.title)}" لصف ${getGradeName(gradeId)} (${finalSubject})${finalSourceUrl ? ' · مؤرشف على Drive' : ' · قاعدة البيانات فقط بدون ملف Drive'}`,
        );
        showToast(
          !needsApproval && isPublished
            ? 'تم نشر الامتحان بنجاح وإرساله لطلاب الصف'
            : needsApproval
              ? 'تم حفظ الامتحان كمسودة بانتظار اعتماد ومراجعة الإدارة'
              : 'تم حفظ الامتحان كمسودة بنجاح',
          'success',
        );
      }

      if (activeDriveSyncFile) {
        const nextApproved = driveSyncApproved + 1;
        setDriveSyncApproved(nextApproved);
        const nextIndex = driveSyncIndex + 1;
        await onRefresh();
        if (nextIndex >= driveSyncQueue.length) {
          setShowCreator(false);
          resetForm();
          stopDriveExamSync({approved: nextApproved, skipped: driveSyncSkipped});
        } else {
          await loadDriveQueueItem(driveSyncQueue, nextIndex);
        }
        return;
      }

      setShowCreator(false);
      resetForm();
      await onRefresh();
    } catch (err) {
      console.error('Failed to save exam:', err);
      showToast('تعذر حفظ الامتحان. تأكد من اكتمال البيانات وصلاحيات الإدارة.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSaveExam(false);
  };

  const handleTogglePublish = async (ex: Exam) => {
    if (!canManage || needsApproval || blockSandboxWrite()) return;
    setTogglingId(ex.id);
    const nextState = !ex.isPublished;
    try {
      await updateDoc(doc(db, 'exams', makeSafeId(ex.id)), {
        isPublished: nextState,
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        nextState ? 'publish_exam' : 'unpublish_exam',
        'exam',
        ex.id,
        `${nextState ? 'نشر' : 'إخفاء'} امتحان "${ex.title}"`,
      );
      showToast(nextState ? 'أصبح الامتحان ظاهرًا للطلاب الآن' : 'تم تحويل الامتحان إلى مسودة مخفية', 'success');
      await onRefresh();
    } catch {
      showToast('تعذر تحديث حالة نشر الامتحان.', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggleShareAnswers = async (ex: Exam) => {
    if (!canManage || blockSandboxWrite()) return;
    const isOwner = isFullAdmin || ex.createdBy === adminUid || (Boolean(ex.teacherUid) && ex.teacherUid === adminUid);
    if (!isOwner) return;
    setTogglingId(`share_${ex.id}`);
    const nextState = !ex.shareAnswersWithTeachers;
    try {
      await updateDoc(doc(db, 'exams', makeSafeId(ex.id)), {
        shareAnswersWithTeachers: nextState,
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        'toggle_exam_teacher_answers',
        'exam',
        ex.id,
        `${nextState ? 'إتاحة' : 'إخفاء'} الإجابات النموذجية للمعلمين الآخرين في "${ex.title}"`,
      );
      showToast(
        nextState
          ? 'أصبحت الإجابات النموذجية ظاهرة للمعلمين الآخرين'
          : 'تم إخفاء الإجابات النموذجية عن المعلمين الآخرين',
        'success',
      );
      await onRefresh();
    } catch {
      showToast('تعذر تحديث إعداد مشاركة الإجابات للمعلمين.', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (ex: Exam) => {
    if (!canManage || deletingId || blockSandboxWrite()) return;
    if (isTeacher && ex.createdBy !== adminUid && (!ex.teacherUid || ex.teacherUid !== adminUid)) {
      showToast('يمكنك حذف الامتحانات الخاصة بك أو المنسوبة إليك فقط.', 'error');
      return;
    }
    const safeDocId = makeSafeId(ex.id);
    const driveId = ex.sourceFileUrl ? extractGoogleDriveFileId(ex.sourceFileUrl) : null;
    const sharedByOtherExam = Boolean(
      driveId &&
        exams.some((other) => other.id !== ex.id && other.sourceFileUrl && extractGoogleDriveFileId(other.sourceFileUrl) === driveId),
    );
    let driveDeleted = false;
    let driveDeleteNote = '';
    let driveToastSuffix = '';
    setDeletingId(ex.id);
    try {
      if (driveId && !sharedByOtherExam && user) {
        try {
          const idToken = await user.getIdToken();
          const driveRes = await deleteDriveContentFileViaServer({
            idToken,
            fileId: driveId,
            docCollection: 'exams',
            docId: safeDocId,
          });
          if (driveRes.deleted) {
            driveDeleted = true;
            driveDeleteNote = ' (وحُذف ملف Drive)';
          } else if (driveRes.mode === 'still_referenced') {
            driveDeleteNote = ' (أُبقي ملف Drive لأنه مستخدم في سجل آخر)';
            driveToastSuffix = ' (أُبقي ملف Drive لأنه مرتبط بسجل آخر)';
          }
        } catch {
          driveDeleteNote = ' (تعذر حذف ملف Drive)';
          driveToastSuffix = ' (تعذر حذف ملف Drive)';
        }
      } else if (driveId && sharedByOtherExam) {
        driveDeleteNote = ' (أُبقي ملف Drive لأنه مرتبط بامتحان آخر)';
        driveToastSuffix = ' (أُبقي ملف Drive لأنه مرتبط بامتحان آخر)';
      }

      await deleteDoc(doc(db, 'exams', safeDocId));
      setConfirmDeleteId(null);
      await onAudit('delete_exam', 'exam', ex.id, `حذف امتحان "${ex.title}"${driveDeleteNote}`);
      showToast(
        driveDeleted ? 'تم حذف الامتحان وملفه من Drive' : `تم حذف الامتحان${driveToastSuffix}`,
        'info',
      );
      await onRefresh();
    } catch {
      showToast('تعذر حذف الامتحان.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const openBankModal = async () => {
    setBankModalOpen(true);
    setBankSelectedIds(new Set());
    setBankLoading(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'questionBank'), where('gradeId', '==', gradeId), limit(150)),
      );
      const list = snap.docs
        .map((d) => ({id: d.id, ...(d.data() as Omit<QuestionBankItem, 'id'>)}))
        .filter((it) => !subject || matchesSubjectName(it.subject, subject));
      setBankItems(list);
    } catch {
      showToast('تعذر تحميل أسئلة بنك الأسئلة.', 'error');
      setBankItems([]);
    } finally {
      setBankLoading(false);
    }
  };

  const filteredBankItems = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    return bankItems.filter((it) => {
      if (bankDifficulty !== 'all' && it.difficulty !== bankDifficulty) return false;
      if (bankType !== 'all' && it.type !== bankType) return false;
      if (q && !`${it.prompt} ${it.section || ''} ${it.correctAnswer}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [bankItems, bankSearch, bankDifficulty, bankType]);

  const appendBankQuestions = (picked: QuestionBankItem[]) => {
    if (picked.length === 0) return;
    const remaining = Math.max(0, 50 - questions.length);
    if (remaining === 0) {
      showToast('وصلت للحد الأقصى (50 سؤالًا) في الامتحان.', 'info');
      return;
    }
    const slice = picked.slice(0, remaining);
    const added: ExamQuestion[] = slice.map((it, idx) => ({
      id: `q_${Date.now().toString(36)}_${questions.length + idx + 1}`,
      type: it.type,
      prompt: it.prompt,
      options: Array.isArray(it.options) ? [...it.options] : [],
      correctAnswer: it.correctAnswer,
      marks: Math.max(0.5, Number(it.marks) || 1),
      section: it.section || '',
      ...(it.explanation ? {explanation: it.explanation} : {}),
    }));
    setQuestions((prev) => {
      const cleaned = prev.length === 1 && !prev[0].prompt.trim() ? [] : prev;
      return [...cleaned, ...added];
    });
    setBankModalOpen(false);
    showToast(`تمت إضافة ${added.length} سؤال من بنك الأسئلة.`, 'success');
  };

  const handleRegradeExamObjective = async (ex: Exam) => {
    if (!canManage || regradingExamId || blockSandboxWrite()) return;
    const exAttempts = attempts.filter((a) => a.examId === ex.id);
    if (exAttempts.length === 0) {
      showToast('لا توجد محاولات مسجلة لهذا الامتحان لإعادة احتسابها.', 'info');
      return;
    }
    const qMap = new Map(ex.questions.map((q) => [q.id, q]));
    setRegradingExamId(ex.id);
    let updatedCount = 0;
    try {
      for (const att of exAttempts) {
        let obj = 0;
        let essay = 0;
        let changed = false;
        const nextItems = att.items.map((it) => {
          const modelQ = qMap.get(it.questionId);
          if (it.type === 'essay') {
            essay += Number(it.earnedMarks) || 0;
            return it;
          }
          if (!modelQ) {
            obj += Number(it.earnedMarks) || 0;
            return it;
          }
          const studentAns = (it.studentAnswer || '').trim();
          const isCorrect =
            modelQ.type === 'order'
              ? studentAns
                  .split('|')
                  .map((s) => normalizeArabicSearch(s))
                  .join('|') ===
                modelQ.correctAnswer
                  .split('|')
                  .map((s) => normalizeArabicSearch(s))
                  .join('|')
              : normalizeArabicSearch(studentAns) === normalizeArabicSearch(modelQ.correctAnswer);
          const earned = isCorrect ? modelQ.marks : 0;
          obj += earned;
          if (earned !== it.earnedMarks || modelQ.correctAnswer !== it.correctAnswer) {
            changed = true;
          }
          return {
            ...it,
            correctAnswer: modelQ.correctAnswer,
            maxMarks: modelQ.marks,
            earnedMarks: earned,
            isCorrect,
            feedback: isCorrect ? 'إجابة صحيحة.' : 'إجابة غير مطابقة للإجابة النموذجية.',
            source: 'local' as const,
          };
        });
        const total = Math.round((obj + essay) * 100) / 100;
        const maxScore = Math.max(1, att.maxScore);
        const pct = Math.min(100, Math.round((total / maxScore) * 100));
        if (changed || total !== att.totalScore) {
          await updateDoc(doc(db, 'attempts', att.id), {
            items: nextItems,
            objectiveScore: obj,
            essayScore: essay,
            totalScore: total,
            percentage: pct,
            updatedAt: serverTimestamp(),
          });
          updatedCount += 1;
        }
      }
      await onAudit(
        'regrade_exam_objective',
        'exam',
        ex.id,
        `إعادة احتساب درجات الأسئلة الموضوعية لامتحان "${ex.title}" (${updatedCount} محاولة محدّثة من ${exAttempts.length})`,
      );
      showToast(
        updatedCount > 0
          ? `تم تحديث درجات ${updatedCount} محاولة وفق الإجابات النموذجية الحالية.`
          : 'كل المحاولات متطابقة بالفعل مع الإجابات النموذجية.',
        'success',
      );
      await onRefresh();
    } catch {
      showToast('تعذر إعادة احتساب بعض المحاولات.', 'error');
    } finally {
      setRegradingExamId(null);
    }
  };

  const analyticsModalData = useMemo(() => {
    if (!analyticsExam) return null;
    const list = attempts.filter((a) => a.examId === analyticsExam.id);
    const buckets = [
      {label: '0% – 49%', count: 0, cls: 'bg-red-500'},
      {label: '50% – 69%', count: 0, cls: 'bg-amber-500'},
      {label: '70% – 84%', count: 0, cls: 'bg-blue-500'},
      {label: '85% – 100%', count: 0, cls: 'bg-emerald-500'},
    ];
    const wrongByQ = new Map<string, {prompt: string; wrong: number; total: number}>();
    for (const a of list) {
      const p = Number(a.percentage) || 0;
      if (p < 50) buckets[0].count += 1;
      else if (p < 70) buckets[1].count += 1;
      else if (p < 85) buckets[2].count += 1;
      else buckets[3].count += 1;

      for (const it of a.items) {
        if (it.source === 'pending') continue;
        const cur = wrongByQ.get(it.questionId) ?? {prompt: it.prompt, wrong: 0, total: 0};
        cur.total += 1;
        if (!it.isCorrect) cur.wrong += 1;
        wrongByQ.set(it.questionId, cur);
      }
    }
    const avg = list.length ? Math.round(list.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / list.length) : 0;
    const passRate = list.length
      ? Math.round((list.filter((a) => (Number(a.percentage) || 0) >= 50).length / list.length) * 100)
      : 0;
    const topMissed = [...wrongByQ.values()]
      .filter((q) => q.wrong > 0)
      .sort((a, b) => b.wrong - a.wrong)
      .slice(0, 5);
    return {count: list.length, avg, passRate, buckets, topMissed};
  }, [analyticsExam, attempts]);

  const examMatrixCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const ex of exams) {
      const key = `${ex.gradeId}_${ex.examType}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [exams]);

  const archiveStats = useMemo(() => {
    let withDrive = 0;
    let dbOnly = 0;
    for (const ex of exams) {
      if (ex.sourceFileUrl && /^https?:\/\//i.test(ex.sourceFileUrl.trim())) {
        withDrive += 1;
      } else {
        dbOnly += 1;
      }
    }
    return {total: exams.length, withDrive, dbOnly};
  }, [exams]);

  const filteredExams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return exams.filter((ex) => {
      if (gradeFilter !== 'all' && ex.gradeId !== gradeFilter) return false;
      if (typeFilter !== 'all' && ex.examType !== typeFilter) return false;
      if (statusFilter === 'published' && !ex.isPublished) return false;
      if (statusFilter === 'draft' && ex.isPublished) return false;
      if (isFullAdmin && storageFilter !== 'all') {
        const hasDrive = Boolean(ex.sourceFileUrl && /^https?:\/\//i.test(ex.sourceFileUrl.trim()));
        if (storageFilter === 'with_drive' && !hasDrive) return false;
        if (storageFilter === 'db_only' && hasDrive) return false;
      }
      if (q && !`${ex.title} ${ex.subject} ${ex.teacherName || ''} ${ex.sourceFileName || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [exams, searchQuery, gradeFilter, typeFilter, statusFilter, storageFilter, isFullAdmin]);

  const analytics = useMemo(() => {
    return filteredExams.map((ex) => {
      const exAttempts = attempts.filter((a) => a.examId === ex.id);
      const avg = exAttempts.length
        ? Math.round(exAttempts.reduce((s, a) => s + a.percentage, 0) / exAttempts.length)
        : 0;
      const passRate = exAttempts.length
        ? Math.round((exAttempts.filter((a) => a.percentage >= 50).length / exAttempts.length) * 100)
        : 0;

      const wrongByQ = new Map<string, {prompt: string; count: number}>();
      for (const a of exAttempts) {
        for (const it of a.items) {
          if (!it.isCorrect && it.source !== 'pending') {
            const cur = wrongByQ.get(it.questionId) ?? {prompt: it.prompt, count: 0};
            cur.count += 1;
            wrongByQ.set(it.questionId, cur);
          }
        }
      }
      let hardest: {prompt: string; count: number} | null = null;
      for (const v of wrongByQ.values()) {
        if (!hardest || v.count > hardest.count) hardest = v;
      }

      return {exam: ex, count: exAttempts.length, avg, passRate, hardest};
    });
  }, [filteredExams, attempts]);

  const liveMarksTotal = useMemo(
    () => Math.round(questions.filter((q) => q.prompt.trim()).reduce((s, q) => s + (Number(q.marks) || 0), 0) * 100) / 100,
    [questions],
  );
  const missingAnswersCount = useMemo(
    () => questions.filter((q) => q.prompt.trim() && !q.correctAnswer.trim()).length,
    [questions],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">إدارة الامتحانات</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            ارفع ملف Word (.docx) ليُقرأ محليًا فورًا بدون استهلاك كوتا الذكاء الاصطناعي، مع إمكانية التحليل الذكي الاختياري عند الحاجة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowAnalytics((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <BarChart3 className="w-4 h-4" />
            {showAnalytics ? 'عرض القائمة' : 'تحليل الامتحانات'}
          </button>

          {canManage && (
            <>
              <label
                className={`inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0] px-3.5 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 ${
                  parsingDocx ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <FileUp className="w-4 h-4" />
                {parsingDocx ? 'جاري قراءة الأسئلة والإجابات...' : 'رفع ملف Word'}
                <input
                  type="file"
                  accept=".docx"
                  disabled={parsingDocx}
                  className="hidden"
                  onChange={(e) => {
                    void handleDocxUpload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                onClick={openNewExam}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                امتحان جديد
              </button>
            </>
          )}
        </div>
      </div>

      {/* Google Drive Word Archive & Sync Bar — Full Admin ONLY (hidden from teachers!) */}
      {canSync && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <FolderOpen className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
              <span className="font-bold text-slate-900 dark:text-white">أرشفة ومزامنة ملفات الامتحان في Google Drive</span>
              {serverDriveConfigured ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  متصل تلقائيًا عبر الخادم
                </span>
              ) : driveConnected ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  متصل
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">غير متصل</span>
              )}
              <a
                href={`https://drive.google.com/drive/folders/${DRIVE_ROOT_FOLDER_ID}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[#0B57D0] dark:text-blue-400 hover:underline font-medium"
              >
                فتح مجلد Drive
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {driveScanning && driveScanStatus ? (
                <span className="inline-flex items-center gap-1 text-[#0B57D0] dark:text-blue-400 font-semibold">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {driveScanStatus}
                </span>
              ) : (
                <>
                  مسار الحفظ عند رفع Word:{' '}
                  <span
                    className={`font-mono ${
                      needsTeacherForDrive
                        ? 'text-amber-700 dark:text-amber-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-200'
                    }`}
                    dir="ltr"
                  >
                    {targetDrivePathLabel}
                  </span>
                  {driveArchiving && (
                    <span className="inline-flex items-center gap-1 mr-2 text-[#0B57D0] dark:text-blue-400 font-semibold">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      جاري حفظ نسخة Word...
                    </span>
                  )}
                  {!driveArchiving && lastDrivePath && (
                    <span className="mr-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                      · تم الحفظ في {lastDrivePath}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isFullAdmin && teachers.length > 0 && (
              <select
                value={selectedTeacherUid}
                onChange={(e) => setSelectedTeacherUid(e.target.value)}
                aria-label="اختيار مجلد المدرس في Google Drive"
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold bg-white dark:bg-slate-950 text-slate-900 dark:text-white ${
                  needsTeacherForDrive
                    ? 'border-amber-400 dark:border-amber-700'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <option value="">اختر المدرس للمسار...</option>
                {teachers.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    أ/ {t.displayName}
                  </option>
                ))}
              </select>
            )}
            {(serverDriveConfigured || driveConnected) && (
              <>
                <button
                  type="button"
                  disabled={driveScanning || driveSyncQueue.length > 0}
                  onClick={() => void handleSyncExamsFromDrive()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${driveScanning ? 'animate-spin' : ''}`} />
                  {driveScanning ? 'جاري الفحص...' : 'مزامنة من Drive'}
                </button>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={archiveToDrive}
                    onChange={(e) => setArchiveToDrive(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[#0B57D0]"
                  />
                  حفظ نسخة Word في Google Drive
                </label>
              </>
            )}
            {!serverDriveConfigured && (
              driveConnected ? (
                <button
                  type="button"
                  onClick={() => {
                    disconnectGoogleDrive();
                    showToast('تم فصل جلسة Google Drive مؤقتًا', 'info');
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  فصل الجلسة
                </button>
              ) : (
                <button
                  type="button"
                  disabled={driveConnecting}
                  onClick={() => void handleConnectDrive()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  {driveConnecting ? 'جاري الربط...' : 'ربط Google Drive'}
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Unmatched teacher folders discovered during Drive exam sync */}
      {canSync && unmatchedExamFolders.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-3">
          <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
            تم العثور على مجلدات مدرسين في Drive لم تُربط تلقائيًا بحساب معلم ({unmatchedExamFolders.length}):
          </div>
          <div className="space-y-2">
            {unmatchedExamFolders.map((folder) => (
              <div
                key={folder.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-900/70 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-slate-900 dark:text-white">{folder.folderName}</span>
                  <span className="text-slate-500 dark:text-slate-400 mr-2 tabular-nums">
                    ({folder.filesCount} ملف{folder.existingExamIds.length > 0 ? ` · ${folder.existingExamIds.length} مستورد` : ''})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={unmatchedFolderChoices[folder.key] || ''}
                    onChange={(e) =>
                      setUnmatchedFolderChoices((prev) => ({...prev, [folder.key]: e.target.value}))
                    }
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">اختر حساب المعلم...</option>
                    {teachers.map((t) => (
                      <option key={t.uid} value={t.uid}>
                        أ/ {t.displayName}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={linkingFolderKey === folder.key || !unmatchedFolderChoices[folder.key]}
                    onClick={() => void handleLinkUnmatchedExamFolder(folder)}
                    className="rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {linkingFolderKey === folder.key ? 'جاري الربط...' : 'ربط وتنسيب الامتحانات'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Grade x Exam Type Coverage Matrix */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            خريطة تغطية الامتحانات (كل مرحلة × كل قسم)
          </h3>
          <span className="text-[11px] text-slate-500">
            اضغط على أي خلية لتصفية القائمة وتحديد الصف والقسم الافتراضي للرفع
          </span>
        </div>
        <div className="overflow-x-auto">
        <table className="w-full text-xs text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <th className="py-2.5 px-4 font-semibold">الصف الدراسي</th>
              {EXAM_TYPES.map((t) => (
                <th key={t.id} className="py-2.5 px-3 text-center font-semibold">
                  {t.label}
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
                  {EXAM_TYPES.map((t) => {
                    const count = examMatrixCounts.get(`${g.id}_${t.id}`) ?? 0;
                    rowTotal += count;
                    const active = gradeFilter === g.id && typeFilter === t.id;
                    return (
                      <td key={t.id} className="py-1.5 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setGradeFilter(g.id);
                            setTypeFilter(t.id);
                            setGradeId(g.id);
                            setExamType(t.id);
                          }}
                          className={`inline-flex items-center justify-center min-w-[44px] rounded-md px-2 py-1 font-mono tabular-nums font-bold transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0B57D0] text-white'
                              : count > 0
                                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : 'bg-slate-100 text-slate-400 hover:bg-blue-50 hover:text-[#0B57D0] dark:bg-slate-800 dark:text-slate-500'
                          }`}
                          title={`اختيار ${g.name} — ${t.label}`}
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

      {/* Exam Creator / Editor / Docx Preview */}
      {showCreator && canManage && (
        <form
          ref={formRef}
          onSubmit={(e) => void handleSaveExam(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5"
        >
          {activeDriveSyncFile && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/80 dark:bg-blue-950/40 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-extrabold text-[#0B57D0] dark:text-blue-300">
                    مراجعة وموافقة امتحانات Google Drive: امتحان {driveSyncIndex + 1} من {driveSyncQueue.length}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                    {activeDriveSyncFile.name} · {activeDriveSyncFile.subject} · {getGradeName(activeDriveSyncFile.gradeId)} · {getExamTypeLabel(activeDriveSyncFile.examType)}
                    {activeDriveSyncFile.teacherName ? ` · مجلد المعلم: ${activeDriveSyncFile.teacherName}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px] font-semibold">
                  <span className="text-emerald-700 dark:text-emerald-400">موافق عليه: {driveSyncApproved}</span>
                  <span className="text-slate-500">·</span>
                  <span className="text-amber-700 dark:text-amber-400">تم تخطيه: {driveSyncSkipped}</span>
                </div>
              </div>
              <div className="w-full h-2 rounded-full bg-blue-100 dark:bg-blue-900/60 overflow-hidden">
                <div
                  className="h-full bg-[#0B57D0] transition-all"
                  style={{width: `${Math.round(((driveSyncIndex + 1) / Math.max(1, driveSyncQueue.length)) * 100)}%`}}
                />
              </div>
              {driveSyncLoadingItem && (
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  جاري تحميل وتحليل ملف الامتحان الحالي من Google Drive...
                </div>
              )}
              {effectiveTeacher.uid && (syncTeacherName || syncTeacherFolderId) && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/35 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  سيتم نسب الامتحان تلقائيًا للمعلم: أ/ {effectiveTeacher.name} (سيظهر في لوحة الإدارة ولوحة المعلم).
                </div>
              )}
              {syncTeacherUnmatched && !selectedTeacherUid && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                  مجلد المعلم «{syncTeacherName || syncTeacherFolderId}» لم يطابق أي حساب تلقائيًا — يرجى اختيار المعلم الصحيح من القائمة أدناه قبل الموافقة.
                </div>
              )}
              {driveSyncError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {driveSyncError} — يمكنك تعديل الأسئلة يدويًا أو الضغط على «تخطي للتالي».
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingExamId
                  ? `تعديل الامتحان: ${title || 'بدون عنوان'}`
                  : sourceFileName
                    ? `معاينة الامتحان المستورد (${sourceFileName})`
                    : 'إنشاء امتحان إلكتروني'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {questions.length} سؤال · إجمالي الدرجات: {liveMarksTotal}
                {missingAnswersCount > 0 ? ` · ${missingAnswersCount} سؤال بدون إجابة` : ' · جميع الإجابات جاهزة'}
                {parsedBy ? (parsedBy === 'ai' ? ' · استخراج ذكي (AI)' : ' · استخراج محلي (بدون AI)') : ''}
              </p>
              {autoMetaSummary && (
                <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 mt-1">
                  تمت التعبئة التلقائية من الملف: {autoMetaSummary}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              {canManage && pendingDocxFile && (
                <button
                  type="button"
                  disabled={parsingDocx}
                  onClick={() => void handleReparseWithAi()}
                  className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline disabled:opacity-50 cursor-pointer"
                >
                  {parsingDocx ? 'جاري التحليل بالـ AI...' : 'إعادة التحليل بالـ AI'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowCreator(false);
                  resetForm();
                  if (activeDriveSyncFile) {
                    stopDriveExamSync({approved: driveSyncApproved, skipped: driveSyncSkipped});
                  }
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                {activeDriveSyncFile ? 'إيقاف المزامنة' : 'إلغاء'}
              </button>
            </div>
          </div>

          {warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-xs text-amber-800 dark:text-amber-300 space-y-1">
              {warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          {pendingDocxFile && archiveToDrive && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-800 px-3.5 py-2.5 text-xs text-slate-800 dark:text-slate-200 space-y-1">
              <div className="font-bold text-[#0B57D0] dark:text-blue-400">
                ملف Word مرفق جاهز للرفع عند الحفظ فقط: {pendingDocxFile.name}
              </div>
              {canSync && (
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300" dir="ltr">
                  {targetDrivePathLabel}
                </div>
              )}
            </div>
          )}

          {driveUploadFailedConfirm && pendingDocxFile && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3.5 py-3 text-xs text-red-800 dark:text-red-200 flex flex-wrap items-center justify-between gap-2">
              <span className="leading-relaxed">تعذر رفع ملف Word المرفق: {driveUploadFailedConfirm}</span>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setDriveUploadFailedConfirm(null);
                    void executeSaveExam(false, false);
                  }}
                  className="rounded-md bg-[#0B57D0] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  إعادة المحاولة
                </button>
                {isFullAdmin && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setDriveUploadFailedConfirm(null);
                      void executeSaveExam(false, true);
                    }}
                    className="rounded-md bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                  >
                    رفع عبر Google Drive الخاص بي
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setDriveUploadFailedConfirm(null);
                    void executeSaveExam(true, false);
                  }}
                  className="rounded-md border border-red-300 dark:border-red-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-semibold cursor-pointer"
                >
                  حفظ الامتحان بدون الملف
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="عنوان الامتحان"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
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
            <input
              type="number"
              min={5}
              max={300}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              placeholder="المدة بالدقائق"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
            />
            {addingSubject && (
              <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-2.5">
                <input
                  type="text"
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  placeholder="اسم المادة الجديدة (مثال: دراسات اجتماعية، لغة إنجليزية)"
                  className="w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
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
            <select
              value={gradeId}
              onChange={(e) => setGradeId(Number(e.target.value))}
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {availableGrades.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <select
              value={examType}
              onChange={(e) => {
                const next = e.target.value as ExamType;
                setExamType(next);
                if (next === 'timed' && !availableFromStr && !availableUntilStr) {
                  const start = Date.now() + 15 * 60 * 1000;
                  const end = start + Math.max(30, Number(durationMinutes) || 30) * 60 * 1000;
                  setAvailableFromStr(toLocalDateTimeInput(start));
                  setAvailableUntilStr(toLocalDateTimeInput(end));
                }
              }}
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {EXAM_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            {!isTeacher && teachers.length > 0 && (
              <select
                value={selectedTeacherUid}
                onChange={(e) => setSelectedTeacherUid(e.target.value)}
                className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                <option value="">إسناد لمعلم (اختياري — عام)</option>
                {teachers.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    المعلم: {t.displayName}
                  </option>
                ))}
              </select>
            )}
          </div>

          {examType === 'timed' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 dark:border-amber-800/70 dark:bg-amber-950/30 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
                  إعدادات الامتحان المؤقت (متاح لمحاولة واحدة فقط لكل طالب)
                </div>
                <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                  يظهر عدّ تنازلي تلقائي في أعلى المنصة حتى موعد البداية
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-200 block">موعد بداية الإتاحة</span>
                  <input
                    type="datetime-local"
                    required
                    value={availableFromStr}
                    onChange={(e) => setAvailableFromStr(e.target.value)}
                    className="w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-200 block">موعد انتهاء الإتاحة</span>
                  <input
                    type="datetime-local"
                    required
                    value={availableUntilStr}
                    onChange={(e) => setAvailableUntilStr(e.target.value)}
                    className="w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
                  />
                </label>
              </div>
              <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80">
                بمجرد أن يضغط الطالب على بدء الامتحان المؤقت يُقفل عليه إعادة الدخول نهائيًا، وعند انتهاء مدة الحل ({durationMinutes} دقيقة) أو حلول موعد النهاية (أيهما أقرب) يُغلق الامتحان تلقائيًا وتُسجَّل درجته الحالية.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/40 p-3.5 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-slate-700 dark:text-slate-200 block">جدولة وقت النشر (اختياري)</span>
              <input
                type="datetime-local"
                value={publishAtStr}
                onChange={(e) => setPublishAtStr(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs"
              />
            </label>
            <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer pt-4 md:pt-5">
              <input
                type="checkbox"
                checked={shuffleQuestions}
                onChange={(e) => setShuffleQuestions(e.target.checked)}
                className="w-4 h-4 accent-[#0B57D0]"
              />
              <Shuffle className="w-3.5 h-3.5 text-[#0B57D0]" />
              ترتيب الأسئلة عشوائيًا لكل طالب
            </label>
            <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer pt-1 md:pt-5">
              <input
                type="checkbox"
                checked={shuffleOptions}
                onChange={(e) => setShuffleOptions(e.target.checked)}
                className="w-4 h-4 accent-[#0B57D0]"
              />
              <Shuffle className="w-3.5 h-3.5 text-[#0B57D0]" />
              خلط اختيارات MCQ لكل طالب
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            {needsApproval ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                سيُحفظ الامتحان كمسودة تلقائيًا بانتظار مراجعة واعتماد الإدارة قبل ظهوره للطلاب.
              </div>
            ) : (
              <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                نشر الامتحان وإتاحته للطلاب مباشرة
              </label>
            )}
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value === 'teacher_students' ? 'teacher_students' : 'public')}
              aria-label="الظهور للطلاب"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
            >
              <option value="public">الظهور: عام لكل طلاب الصف</option>
              <option value="teacher_students">الظهور: طلابي المنضمون فقط</option>
            </select>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={shareAnswersWithTeachers}
                onChange={(e) => setShareAnswersWithTeachers(e.target.checked)}
                className="w-4 h-4 accent-[#0B57D0]"
              />
              السماح للمعلمين الآخرين برؤية الإجابات النموذجية
            </label>
            {pendingDocxFile && (
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={archiveToDrive}
                  onChange={(e) => setArchiveToDrive(e.target.checked)}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                رفع ملف Word إلى Google Drive عند الضغط على حفظ
              </label>
            )}
          </div>

          <div className="space-y-4">
            {questions.map((q, idx) => {
              const missingAnswer = !q.correctAnswer.trim();
              return (
                <div
                  key={q.id}
                  className={`rounded-lg border p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 ${
                    missingAnswer
                      ? 'border-amber-300 dark:border-amber-700'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      <span className="tabular-nums">سؤال {idx + 1}</span>
                      <select
                        value={q.type}
                        onChange={(e) => {
                          const nextType = e.target.value as QuestionType;
                          updateQuestion(idx, {
                            type: nextType,
                            options:
                              nextType === 'true_false'
                                ? ['صح', 'خطأ']
                                : nextType === 'essay'
                                  ? []
                                  : q.options.length > 0
                                    ? q.options
                                    : ['', '', '', ''],
                            correctAnswer:
                              nextType === 'true_false' && !['صح', 'خطأ'].includes(q.correctAnswer)
                                ? 'صح'
                                : q.correctAnswer,
                          });
                        }}
                        className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                      >
                        <option value="mcq">اختيار من متعدد</option>
                        <option value="true_false">صح / خطأ</option>
                        <option value="order">ترتيب</option>
                        <option value="essay">مقالي</option>
                      </select>
                      <input
                        type="number"
                        step="0.5"
                        min="0.5"
                        value={q.marks}
                        onChange={(e) => updateQuestion(idx, {marks: Number(e.target.value)})}
                        className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-slate-400">درجة</span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveQuestion(idx, -1)}
                        className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
                        title="تحريك لأعلى"
                        aria-label="تحريك السؤال لأعلى"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === questions.length - 1}
                        onClick={() => moveQuestion(idx, 1)}
                        className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
                        title="تحريك لأسفل"
                        aria-label="تحريك السؤال لأسفل"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => duplicateQuestion(idx)}
                        className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                        title="نسخ السؤال"
                        aria-label="نسخ السؤال"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuestions((p) => p.filter((_, i) => i !== idx))}
                        className="mr-1 text-xs text-red-600 hover:underline cursor-pointer"
                      >
                        حذف
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={q.prompt}
                    onChange={(e) => updateQuestion(idx, {prompt: e.target.value})}
                    placeholder="نص السؤال..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />

                  {(q.type === 'mcq' || q.type === 'order') && (
                    <input
                      type="text"
                      value={q.options.join(' | ')}
                      onChange={(e) =>
                        updateQuestion(idx, {
                          options: e.target.value.split('|').map((s) => s.trim()),
                        })
                      }
                      placeholder="الاختيارات أو العناصر مفصولة بعلامة | (مثال: خيار 1 | خيار 2 | خيار 3)"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-800 dark:text-slate-200"
                    />
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label className="font-semibold text-slate-600 dark:text-slate-300">
                        {q.type === 'essay'
                          ? 'الإجابة النموذجية (تُستخدم لتصحيح الذكاء الاصطناعي)'
                          : 'الإجابة الصحيحة (تُستخدم للتصحيح التلقائي)'}
                      </label>
                      {missingAnswer && (
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          أضف الإجابة قبل النشر
                        </span>
                      )}
                    </div>
                    {q.type === 'true_false' ? (
                      <div className="flex gap-2">
                        {['صح', 'خطأ'].map((val) => (
                          <button
                            key={val}
                            type="button"
                            onClick={() => updateQuestion(idx, {correctAnswer: val})}
                            className={`rounded-lg border px-4 py-1.5 text-xs font-semibold cursor-pointer ${
                              q.correctAnswer === val
                                ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {val}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={q.correctAnswer}
                        onChange={(e) => updateQuestion(idx, {correctAnswer: e.target.value})}
                        placeholder={q.type === 'essay' ? 'الإجابة النموذجية للتصحيح بالذكاء الاصطناعي' : 'الإجابة الصحيحة'}
                        className={`w-full rounded-lg border bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-800 dark:text-slate-200 ${
                          missingAnswer
                            ? 'border-amber-400 dark:border-amber-600'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      />
                    )}
                  </div>
                  <input
                    type="text"
                    value={q.explanation || ''}
                    onChange={(e) => updateQuestion(idx, {explanation: e.target.value})}
                    placeholder="تفسير الإجابة يظهر للطالب بعد الحل (اختياري)..."
                    maxLength={500}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300"
                  />
                </div>
              );
            })}

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => addQuestion('mcq')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer">+ اختيار</button>
              <button type="button" onClick={() => addQuestion('true_false')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer">+ صح/خطأ</button>
              <button type="button" onClick={() => addQuestion('order')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer">+ ترتيب</button>
              <button type="button" onClick={() => addQuestion('essay')} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer">+ مقالي</button>
              <button
                type="button"
                onClick={() => void openBankModal()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0] bg-blue-50/60 dark:bg-blue-950/30 px-3 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/50 cursor-pointer"
              >
                <BookMarked className="w-3.5 h-3.5" />
                سحب من بنك الأسئلة
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="submit"
              disabled={saving || driveSyncLoadingItem}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {saving
                ? 'جاري الحفظ...'
                : activeDriveSyncFile
                  ? driveSyncIndex + 1 < driveSyncQueue.length
                    ? 'موافقة وحفظ والانتقال للتالي'
                    : 'موافقة وحفظ وإنهاء المزامنة'
                  : editingExamId
                    ? 'حفظ تعديلات الامتحان'
                    : isPublished
                      ? 'نشر الامتحان وإرسال إشعار للصف'
                      : 'حفظ كمسودة'}
            </button>
            {activeDriveSyncFile && (
              <button
                type="button"
                disabled={saving || driveSyncLoadingItem}
                onClick={() => void handleSkipDriveQueueItem()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/50 cursor-pointer"
              >
                <SkipForward className="w-4 h-4" />
                تخطي للتالي
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowCreator(false);
                resetForm();
                if (activeDriveSyncFile) {
                  stopDriveExamSync({approved: driveSyncApproved, skipped: driveSyncSkipped});
                }
              }}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              {activeDriveSyncFile ? 'إيقاف المزامنة' : 'إلغاء'}
            </button>
          </div>
        </form>
      )}

      {/* Admin Archive Monitoring Strip */}
      {isFullAdmin && archiveStats.total > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => setStorageFilter('all')}
            className={`text-right rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
              storageFilter === 'all'
                ? 'border-[#0B57D0] bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">إجمالي الامتحانات</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {archiveStats.total}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setStorageFilter(storageFilter === 'with_drive' ? 'all' : 'with_drive')}
            className={`text-right rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
              storageFilter === 'with_drive'
                ? 'border-emerald-600 bg-emerald-50/80 dark:bg-emerald-950/30 dark:border-emerald-500'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              <HardDrive className="w-3.5 h-3.5" />
              مؤرشف بملف Drive
            </div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-emerald-800 dark:text-emerald-300">
              {archiveStats.withDrive}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setStorageFilter(storageFilter === 'db_only' ? 'all' : 'db_only')}
            className={`text-right rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer ${
              storageFilter === 'db_only'
                ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/35 dark:border-amber-400'
                : archiveStats.dbOnly > 0
                  ? 'border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/80 dark:hover:bg-amber-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
              <Database className="w-3.5 h-3.5" />
              قاعدة البيانات فقط (بدون Drive)
            </div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-amber-800 dark:text-amber-300">
              {archiveStats.dbOnly}
            </div>
          </button>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بعنوان الامتحان أو المادة..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white"
          />
        </div>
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
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as ExamType | 'all')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الأنواع</option>
          {EXAM_TYPES.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'published' | 'draft')}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
        >
          <option value="all">كل الحالات</option>
          <option value="published">منشور للطلاب</option>
          <option value="draft">مسودة مخفية</option>
        </select>
        {isFullAdmin && (
          <select
            value={storageFilter}
            onChange={(e) => setStorageFilter(e.target.value as 'all' | 'db_only' | 'with_drive')}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <option value="all">كل أماكن التخزين</option>
            <option value="db_only">قاعدة البيانات فقط (بدون ملف)</option>
            <option value="with_drive">مؤرشف بملف Drive</option>
          </select>
        )}
      </div>

      {/* Analytics Table or Exam Listing */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        {showAnalytics ? (
          <table className="w-full text-sm text-right">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="py-3 px-4">الامتحان</th>
                <th className="py-3 px-4">الصف</th>
                <th className="py-3 px-4">المحاولات</th>
                <th className="py-3 px-4">المتوسط</th>
                <th className="py-3 px-4">نسبة النجاح</th>
                <th className="py-3 px-4">أصعب سؤال</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {analytics.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-sm text-slate-500">
                    لا توجد امتحانات مطابقة للبحث.
                  </td>
                </tr>
              ) : (
                analytics.map((row) => (
                  <tr key={row.exam.id}>
                    <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">{row.exam.title}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{getGradeName(row.exam.gradeId)}</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{row.count}</td>
                    <td className="py-3 px-4 font-mono tabular-nums font-semibold text-[#0B57D0]">{row.avg}%</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{row.passRate}%</td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-xs truncate">
                      {row.hardest ? `${row.hardest.prompt} (${row.hardest.count} خطأ)` : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <>
            {/* Mobile / Tablet card list so edit & delete actions are always visible without horizontal scrolling */}
            <div className="lg:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {filteredExams.length === 0 ? (
                <div className="py-8 px-4 text-center text-sm text-slate-500">
                  لا توجد امتحانات مطابقة. ارفع ملف Word أو أنشئ امتحانًا جديدًا.
                </div>
              ) : (
                filteredExams.map((ex) => {
                  const cnt = attempts.filter((a) => a.examId === ex.id).length;
                  const confirming = confirmDeleteId === ex.id;
                  const canEditDelete =
                    isFullAdmin ||
                    (isTeacher && (ex.createdBy === adminUid || (Boolean(ex.teacherUid) && ex.teacherUid === adminUid)));
                  return (
                    <div key={ex.id} className="p-4 space-y-3">
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            to={`/exams/${ex.id}`}
                            className="font-bold text-slate-900 dark:text-white hover:text-[#0B57D0] dark:hover:text-blue-400 leading-snug"
                          >
                            {ex.title}
                          </Link>
                          {canEditDelete ? (
                            <button
                              type="button"
                              disabled={togglingId === ex.id}
                              onClick={() => void handleTogglePublish(ex)}
                              className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                                ex.isPublished
                                  ? 'border-emerald-200 text-emerald-700 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-400'
                                  : 'border-slate-300 text-slate-600 bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              {ex.isPublished ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                              {ex.isPublished ? 'منشور' : 'مسودة'}
                            </button>
                          ) : (
                            <span
                              className={`shrink-0 text-[11px] font-semibold ${
                                ex.isPublished ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'
                              }`}
                            >
                              {ex.isPublished ? 'منشور' : 'مسودة'}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {getGradeName(ex.gradeId)} · {ex.subject} · {getExamTypeLabel(ex.examType)}
                          {ex.teacherName ? ` · أ/ ${ex.teacherName}` : ''}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                          <span>{ex.questionsCount} سؤال</span>
                          <span>{ex.durationMinutes} د</span>
                          <span>{cnt} محاولة</span>
                        </div>
                        {isFullAdmin && (
                          <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                            {ex.sourceFileUrl && /^https?:\/\//i.test(ex.sourceFileUrl.trim()) ? (
                              <a
                                href={ex.sourceFileUrl.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <HardDrive className="w-3 h-3" />
                                مؤرشف على Drive
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50/80 dark:border-amber-800 dark:bg-amber-950/30 px-1.5 py-0.5 font-semibold text-amber-800 dark:text-amber-300">
                                <Database className="w-3 h-3" />
                                قاعدة البيانات فقط
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                        {ex.examType === 'timed' && (
                          <Link
                            to={`/admin?tab=monitor&exam=${ex.id}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300"
                          >
                            <Radio className="w-3.5 h-3.5" />
                            مراقبة
                          </Link>
                        )}
                        <Link
                          to={`/exams/${ex.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-400"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          عرض
                        </Link>
                        <button
                          type="button"
                          onClick={() => setAnalyticsExam(ex)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 cursor-pointer"
                        >
                          <BarChart3 className="w-3.5 h-3.5" />
                          تحليل
                        </button>
                        {canEditDelete && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditExam(ex)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              تعديل
                            </button>
                            <button
                              type="button"
                              onClick={() => openDuplicateExam(ex)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              نسخ
                            </button>
                            {confirming ? (
                              <span className="inline-flex items-center gap-1 mr-auto">
                                <button
                                  type="button"
                                  disabled={deletingId === ex.id}
                                  onClick={() => void handleDelete(ex)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  {deletingId === ex.id ? 'جاري...' : 'تأكيد الحذف'}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === ex.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
                                >
                                  إلغاء
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(ex.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30 px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 cursor-pointer mr-auto"
                                title="حذف الامتحان"
                                aria-label={`حذف ${ex.title}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                حذف
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop table with sticky actions column so delete button is always visible */}
            <table className="hidden lg:table w-full text-sm text-right">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="py-3 px-4">الامتحان</th>
                <th className="py-3 px-4">الصف</th>
                <th className="py-3 px-4">الأسئلة</th>
                <th className="py-3 px-4">المدة</th>
                <th className="py-3 px-4">المحاولات</th>
                <th className="py-3 px-4">الحالة</th>
                <th className="py-3 px-4 sticky left-0 z-10 bg-white dark:bg-slate-900 border-r border-slate-100 dark:border-slate-800">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredExams.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                    لا توجد امتحانات مطابقة. ارفع ملف Word أو أنشئ امتحانًا جديدًا.
                  </td>
                </tr>
              ) : (
                filteredExams.map((ex) => {
                  const cnt = attempts.filter((a) => a.examId === ex.id).length;
                  const confirming = confirmDeleteId === ex.id;
                  return (
                    <tr key={ex.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                        <Link to={`/exams/${ex.id}`} className="hover:text-[#0B57D0] dark:hover:text-blue-400">
                          {ex.title}
                        </Link>
                        <div className="text-xs font-normal text-slate-500">
                          {ex.subject} · {getExamTypeLabel(ex.examType)}
                          {ex.teacherName ? ` · أ/ ${ex.teacherName}` : ''}
                        </div>
                        {isFullAdmin && (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                            {ex.sourceFileUrl && /^https?:\/\//i.test(ex.sourceFileUrl.trim()) ? (
                              <a
                                href={ex.sourceFileUrl.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                                title={ex.sourceFileName || 'فتح ملف الامتحان على Google Drive'}
                              >
                                <HardDrive className="w-3 h-3" />
                                مؤرشف على Drive
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50/80 dark:border-amber-800 dark:bg-amber-950/30 px-1.5 py-0.5 font-semibold text-amber-800 dark:text-amber-300"
                                title="الامتحان كامل داخل قاعدة البيانات (الأسئلة والإجابات والدرجات) بدون نسخة ملف مؤرشفة على Google Drive."
                              >
                                <Database className="w-3 h-3" />
                                قاعدة البيانات فقط (بدون ملف Drive)
                              </span>
                            )}
                            {!ex.sourceFileUrl?.trim() && ex.sourceFileName && (
                              <span className="text-[10px] text-slate-400 truncate max-w-[180px]" title={ex.sourceFileName}>
                                {ex.sourceFileName}
                              </span>
                            )}
                          </div>
                        )}
                        {ex.examType === 'timed' && ex.availableFromMs && ex.availableUntilMs && (
                          <div className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                            {Date.now() < ex.availableFromMs
                              ? 'قادم'
                              : Date.now() >= ex.availableUntilMs
                                ? 'انتهى'
                                : 'متاح الآن'}{' '}
                            · من {formatScheduleLabel(ex.availableFromMs)} إلى {formatScheduleLabel(ex.availableUntilMs)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {getGradeName(ex.gradeId)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">{ex.questionsCount}</td>
                      <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">{ex.durationMinutes} د</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{cnt}</td>
                      <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                        {canManage && !needsApproval ? (
                          <button
                            type="button"
                            disabled={togglingId === ex.id}
                            onClick={() => void handleTogglePublish(ex)}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-semibold cursor-pointer ${
                              ex.isPublished
                                ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/30'
                                : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                            title={ex.isPublished ? 'إخفاء عن الطلاب' : 'نشر للطلاب'}
                          >
                            {ex.isPublished ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                            {ex.isPublished ? 'منشور' : 'مسودة'}
                          </button>
                        ) : (
                          <span className={ex.isPublished ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'}>
                            {ex.isPublished ? 'منشور' : 'مسودة'}
                          </span>
                        )}
                        {ex.visibility === 'teacher_students' && (
                          <div className="mt-1">
                            <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                              لطلابي فقط
                            </span>
                          </div>
                        )}
                        {canManage && (isFullAdmin || ex.createdBy === adminUid || (Boolean(ex.teacherUid) && ex.teacherUid === adminUid)) && (
                          <div className="mt-1.5">
                            <button
                              type="button"
                              disabled={togglingId === `share_${ex.id}`}
                              onClick={() => void handleToggleShareAnswers(ex)}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer ${
                                ex.shareAnswersWithTeachers
                                  ? 'border-blue-200 bg-blue-50 text-[#0B57D0] hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                                  : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400'
                              }`}
                              title={
                                ex.shareAnswersWithTeachers
                                  ? 'إخفاء الإجابات النموذجية عن المعلمين الآخرين'
                                  : 'إظهار الإجابات النموذجية للمعلمين الآخرين'
                              }
                            >
                              {ex.shareAnswersWithTeachers ? (
                                <Eye className="w-3 h-3" />
                              ) : (
                                <EyeOff className="w-3 h-3" />
                              )}
                              {ex.shareAnswersWithTeachers ? 'الإجابات للمعلمين' : 'أسئلة فقط للمعلمين'}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-left whitespace-nowrap sticky left-0 z-10 bg-white dark:bg-slate-900 border-r border-slate-100 dark:border-slate-800">
                        <div className="inline-flex items-center gap-1.5">
                          {ex.examType === 'timed' && (
                            <Link
                              to={`/admin?tab=monitor&exam=${ex.id}`}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 px-2 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100"
                            >
                              <Radio className="w-3.5 h-3.5" />
                              مراقبة
                            </Link>
                          )}
                          <Link
                            to={`/exams/${ex.id}`}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            عرض
                          </Link>
                          <button
                            type="button"
                            onClick={() => setAnalyticsExam(ex)}
                            className="p-1.5 text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded cursor-pointer"
                            title="تحليل نتائج الفصل"
                            aria-label="تحليل نتائج الفصل"
                          >
                            <BarChart3 className="w-3.5 h-3.5" />
                          </button>
                          {canManage && (!isTeacher || ex.createdBy === adminUid || (Boolean(ex.teacherUid) && ex.teacherUid === adminUid)) && (
                            <>
                              <button
                                type="button"
                                disabled={regradingExamId === ex.id || cnt === 0}
                                onClick={() => void handleRegradeExamObjective(ex)}
                                className="p-1.5 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded cursor-pointer disabled:opacity-35"
                                title="إعادة احتساب درجات الموضوعي"
                                aria-label="إعادة احتساب درجات الموضوعي"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${regradingExamId === ex.id ? 'animate-spin' : ''}`} />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditExam(ex)}
                                className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                                title="تعديل الامتحان"
                                aria-label="تعديل الامتحان"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openDuplicateExam(ex)}
                                className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
                                title="نسخ الامتحان"
                                aria-label="نسخ الامتحان"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              {confirming ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={deletingId === ex.id}
                                    onClick={() => void handleDelete(ex)}
                                    className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                                  >
                                    {deletingId === ex.id ? 'جاري...' : 'تأكيد'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={deletingId === ex.id}
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer disabled:opacity-50"
                                  >
                                    إلغاء
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(ex.id)}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30 px-2 py-1 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 cursor-pointer"
                                  title="حذف الامتحان"
                                  aria-label={`حذف ${ex.title}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  حذف
                                </button>
                              )}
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
          </>
        )}
      </div>

      {/* Question Bank Pull Modal */}
      {bankModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-auto">
          <div className="w-full max-w-3xl max-h-[88dvh] overscroll-contain flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  سحب أسئلة من بنك الأسئلة
                </h3>
                <p className="text-xs text-slate-500">
                  {getGradeName(gradeId)} · {subject} ({filteredBankItems.length} سؤال متاح)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBankModalOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={bankSearch}
                onChange={(e) => setBankSearch(e.target.value)}
                placeholder="بحث في نص السؤال..."
                className="flex-1 min-w-[180px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
              />
              <select
                value={bankType}
                onChange={(e) => setBankType(e.target.value as QuestionType | 'all')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                <option value="all">كل الأنواع</option>
                <option value="mcq">اختيار</option>
                <option value="true_false">صح/خطأ</option>
                <option value="order">ترتيب</option>
                <option value="essay">مقالي</option>
              </select>
              <select
                value={bankDifficulty}
                onChange={(e) => setBankDifficulty(e.target.value as QuestionDifficulty | 'all')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                <option value="all">كل المستويات</option>
                <option value="easy">سهل</option>
                <option value="medium">متوسط</option>
                <option value="hard">صعب</option>
              </select>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={bankRandomCount}
                  onChange={(e) => setBankRandomCount(Math.max(1, Math.min(30, Number(e.target.value) || 5)))}
                  className="w-14 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono text-center"
                />
                <button
                  type="button"
                  disabled={filteredBankItems.length === 0}
                  onClick={() => {
                    const shuffled = [...filteredBankItems].sort(() => Math.random() - 0.5);
                    appendBankQuestions(shuffled.slice(0, bankRandomCount));
                  }}
                  className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40 px-2.5 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200 cursor-pointer disabled:opacity-40"
                >
                  سحب عشوائي
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 min-h-[200px] border border-slate-100 dark:border-slate-800 rounded-xl p-2">
              {bankLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">جاري تحميل أسئلة البنك...</div>
              ) : filteredBankItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  لا توجد أسئلة مطابقة لهذا الصف والمادة في بنك الأسئلة. يمكنك إضافتها أو استيرادها من تبويب «بنك الأسئلة».
                </div>
              ) : (
                filteredBankItems.map((it) => {
                  const checked = bankSelectedIds.has(it.id);
                  return (
                    <label
                      key={it.id}
                      className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs cursor-pointer transition-colors ${
                        checked
                          ? 'border-[#0B57D0] bg-blue-50/60 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setBankSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(it.id)) next.delete(it.id);
                            else next.add(it.id);
                            return next;
                          });
                        }}
                        className="mt-0.5 w-4 h-4 accent-[#0B57D0]"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-bold text-slate-900 dark:text-white leading-snug">{it.prompt}</div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap gap-2">
                          <span>{it.type}</span>
                          <span>· {it.difficulty === 'easy' ? 'سهل' : it.difficulty === 'hard' ? 'صعب' : 'متوسط'}</span>
                          <span>· {it.marks} درجة</span>
                          {it.section && <span>· {it.section}</span>}
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <span className="text-xs text-slate-500 tabular-nums">المحدد: {bankSelectedIds.size} سؤال</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBankModalOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={bankSelectedIds.size === 0}
                  onClick={() => appendBankQuestions(bankItems.filter((it) => bankSelectedIds.has(it.id)))}
                  className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
                >
                  إضافة الأسئلة المحددة
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Per-Exam Class Analytics Modal */}
      {analyticsExam && analyticsModalData && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-auto">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  تحليل نتائج الفصل: {analyticsExam.title}
                </h3>
                <p className="text-xs text-slate-500">
                  {getGradeName(analyticsExam.gradeId)} · {analyticsExam.subject}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAnalyticsExam(null)}
                className="p-1.5 text-slate-500 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500">عدد المحاولات</div>
                <div className="text-xl font-extrabold font-mono tabular-nums">{analyticsModalData.count}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500">متوسط الدرجات</div>
                <div className="text-xl font-extrabold font-mono tabular-nums text-[#0B57D0]">{analyticsModalData.avg}%</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500">نسبة النجاح</div>
                <div className="text-xl font-extrabold font-mono tabular-nums text-emerald-700">{analyticsModalData.passRate}%</div>
              </div>
            </div>

            <div className="space-y-2.5">
              <h4 className="text-xs font-bold text-slate-700 dark:text-slate-200">توزيع الدرجات</h4>
              {analyticsModalData.buckets.map((b) => {
                const pct = analyticsModalData.count > 0 ? Math.round((b.count / analyticsModalData.count) * 100) : 0;
                return (
                  <div key={b.label} className="space-y-1 text-xs">
                    <div className="flex justify-between tabular-nums">
                      <span className="font-mono">{b.label}</span>
                      <span className="font-bold">{b.count} طالب ({pct}%)</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div className={`h-full rounded-full ${b.cls}`} style={{width: `${pct}%`}} />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-700 dark:text-slate-200">أكثر 5 أسئلة أخطأ فيها الطلاب</h4>
              {analyticsModalData.topMissed.length === 0 ? (
                <p className="text-xs text-slate-500">لا توجد أخطاء مسجلة حتى الآن.</p>
              ) : (
                <div className="space-y-1.5">
                  {analyticsModalData.topMissed.map((m, i) => (
                    <div
                      key={i}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs flex items-center justify-between gap-3"
                    >
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">{m.prompt}</span>
                      <span className="shrink-0 font-mono font-bold text-red-600 dark:text-red-400">
                        {m.wrong} / {m.total} خطأ
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
