export type LibraryCategory = 'textbooks' | 'external' | 'notes' | 'summaries';
export type ExamType = 'lesson' | 'unit' | 'comprehensive' | 'models' | 'timed';
export type QuestionType = 'true_false' | 'mcq' | 'order' | 'essay';
export type AdminRole = 'admin' | 'viewer' | 'teacher' | 'librarian';
export type UserRoleTag = 'student' | 'admin' | 'viewer' | 'teacher' | 'librarian';
export type GradingStatus = 'graded' | 'grading_ai' | 'pending' | 'manual';
export type ContentVisibility = 'public' | 'teacher_students';
export type EnrollmentStatus = 'pending' | 'approved' | 'rejected';

export interface TeacherEnrollment {
  id: string;
  teacherUid: string;
  teacherName: string;
  studentUid: string;
  studentName: string;
  studentPhotoURL?: string;
  gradeId: number;
  status: EnrollmentStatus;
  requestedAt?: TimestampLike | null;
  decidedAt?: TimestampLike | null;
  decidedBy?: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
  admin: 'مدير',
  viewer: 'مشاهد (عرض فقط)',
  teacher: 'معلم',
  librarian: 'مكتبة الطباعة',
};

export const isAdminOrViewerRole = (role?: AdminRole | null): boolean =>
  role === 'admin' || role === 'viewer';
export const isTeacherRole = (role?: AdminRole | null): boolean => role === 'teacher';
export const isLibrarianRole = (role?: AdminRole | null): boolean => role === 'librarian';
export const isStaffRole = (role?: AdminRole | null): boolean =>
  role === 'admin' || role === 'viewer' || role === 'teacher' || role === 'librarian';

export interface GradeInfo {
  id: number;
  name: string;
  shortName: string;
  stage: 'ابتدائي' | 'إعدادي' | 'ثانوي';
}

export const MIN_GRADE_ID = 4;
export const MAX_GRADE_ID = 9;

export const GRADES: GradeInfo[] = [
  {id: 4, name: 'الصف الرابع الابتدائي', shortName: '4 ابتدائي', stage: 'ابتدائي'},
  {id: 5, name: 'الصف الخامس الابتدائي', shortName: '5 ابتدائي', stage: 'ابتدائي'},
  {id: 6, name: 'الصف السادس الابتدائي', shortName: '6 ابتدائي', stage: 'ابتدائي'},
  {id: 7, name: 'الصف الأول الإعدادي', shortName: '1 إعدادي', stage: 'إعدادي'},
  {id: 8, name: 'الصف الثاني الإعدادي', shortName: '2 إعدادي', stage: 'إعدادي'},
  {id: 9, name: 'الصف الثالث الإعدادي', shortName: '3 إعدادي', stage: 'إعدادي'},
];

export const isSupportedGrade = (id: number): boolean =>
  Number.isInteger(id) && id >= MIN_GRADE_ID && id <= MAX_GRADE_ID;

export const LIBRARY_CATEGORIES: Array<{id: LibraryCategory; label: string; description: string}> = [
  {id: 'textbooks', label: 'الكتاب المدرسي', description: 'الكتب الرسمية المعتمدة لكل مادة وصف دراسي.'},
  {id: 'external', label: 'الكتب الخارجية', description: 'مراجع تدريبية وأسئلة متنوعة لدعم الفهم.'},
  {id: 'notes', label: 'الملازم', description: 'مذكرات شرح مرتبة ومنسقة للمراجعة المستمرة.'},
  {id: 'summaries', label: 'الملخصات', description: 'ملخصات مركّزة لمراجعة ليلة الامتحان.'},
];

export const EXAM_TYPES: Array<{id: ExamType; label: string; description: string}> = [
  {id: 'lesson', label: 'اختبار على كل درس', description: 'قياس سريع للفهم بعد الانتهاء من الدرس.'},
  {id: 'unit', label: 'اختبار على كل وحدة', description: 'اختبار شامل لأفكار الوحدة بالكامل.'},
  {id: 'comprehensive', label: 'اختبارات شاملة', description: 'اختبارات تغطي المنهج بأسئلة متنوعة.'},
  {id: 'models', label: 'نماذج امتحانات', description: 'نماذج محاكاة بمؤقت فعلي وتصحيح تلقائي.'},
  {id: 'timed', label: 'الامتحانات المؤقتة', description: 'امتحانات بموعد بداية ونهاية محدد ومحاولة واحدة فقط.'},
];

export const HERO_IMAGES = {
  hero: '/src/assets/images/hero_study_desk_1797683223895.jpg',
  textbooks: '/src/assets/images/library_textbooks_1797683224365.jpg',
  notes: '/src/assets/images/library_notes_1797683224580.jpg',
  exams: '/src/assets/images/exam_focus_1797683224876.jpg',
};

export const BOOTSTRAP_ADMIN_EMAIL = 'anttoto71@gmail.com';

export interface TimestampLike {
  toMillis?: () => number;
  seconds?: number;
}

export interface AdminMember {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: AdminRole;
  specialty?: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  isActive?: boolean;
  requireApproval?: boolean;
  canBroadcast?: boolean;
  canLive?: boolean;
  canDeleteOwn?: boolean;
  driveFolderName?: string;
  driveFolderId?: string;
  createdBy?: string;
  createdAt?: TimestampLike | null;
}

export interface PublicStaffMember {
  uid: string;
  displayName: string;
  photoURL?: string;
  role: 'teacher' | 'librarian';
  specialty: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  isActive: boolean;
  updatedAt?: TimestampLike | null;
}

export interface LibraryPricing {
  bwSingle: number;
  bwDouble: number;
  colorSingle: number;
  colorDouble: number;
  a3Multiplier: number;
  a5Multiplier: number;
}

export const DEFAULT_LIBRARY_PRICING: LibraryPricing = {
  bwSingle: 1,
  bwDouble: 1.5,
  colorSingle: 3,
  colorDouble: 5,
  a3Multiplier: 2,
  a5Multiplier: 0.75,
};

export interface LibraryInfoSettings {
  libraryName: string;
  phone: string;
  whatsapp?: string;
  address?: string;
  workingHours?: string;
  printEnabled: boolean;
  hasImage?: boolean;
  notes?: string;
  pricing?: LibraryPricing;
  quickReplies?: string[];
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export interface LibraryLogoData {
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export interface LibraryProfileDoc {
  libraryUid: string;
  libraryName: string;
  phone: string;
  whatsapp?: string;
  address?: string;
  workingHours?: string;
  printEnabled: boolean;
  hasImage?: boolean;
  notes?: string;
  pricing?: LibraryPricing;
  quickReplies?: string[];
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export interface LibraryProfileImage {
  libraryUid: string;
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export type StaffRequestStatus = 'pending' | 'approved' | 'rejected';

export interface StaffRequest {
  uid: string;
  email: string;
  accountType: 'teacher' | 'librarian';
  status: StaffRequestStatus;
  displayName: string;
  phone: string;
  photoURL?: string;
  specialty?: string;
  requestedSubjects?: string[];
  requestedGrades?: number[];
  libraryName?: string;
  whatsapp?: string;
  address?: string;
  workingHours?: string;
  hasLibraryImage?: boolean;
  notes?: string;
  adminNote?: string;
  reviewedBy?: string;
  reviewedAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface StaffRequestImage {
  uid: string;
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
  updatedAt?: TimestampLike | null;
}

export const DEFAULT_LIBRARY_INFO: LibraryInfoSettings = {
  libraryName: 'مكتبة منصة المذاكرة',
  phone: '',
  whatsapp: '',
  address: '',
  workingHours: 'يومياً من 9 صباحاً حتى 9 مساءً',
  printEnabled: true,
  notes: '',
};

export type ProductStockStatus = 'in_stock' | 'low_stock' | 'out_of_stock';

export const PRODUCT_STOCK_LABELS: Record<ProductStockStatus, string> = {
  in_stock: 'متوفر',
  low_stock: 'كمية محدودة',
  out_of_stock: 'نفدت الكمية',
};

export interface LibraryProduct {
  id: string;
  title: string;
  category: string;
  price: number;
  currencyLabel: string;
  description?: string;
  imageUrl?: string;
  hasImage?: boolean;
  isAvailable: boolean;
  stockStatus?: ProductStockStatus;
  orderIndex: number;
  libraryUid?: string;
  libraryName?: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface LibraryProductImage {
  productId: string;
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export interface LibraryChatThread {
  threadId: string;
  libraryUid: string;
  libraryName: string;
  userUid: string;
  userName: string;
  userRole: UserRoleTag;
  userPhone?: string;
  lastMessageText: string;
  lastSenderUid: string;
  lastSenderName: string;
  unreadForLibrary: number;
  unreadForUser: number;
  userLastReadAt?: TimestampLike | null;
  libraryLastReadAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface LibraryChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: UserRoleTag;
  text: string;
  createdAt?: TimestampLike | null;
}

export interface TeacherStudentThread {
  threadId: string;
  teacherUid: string;
  teacherName: string;
  teacherPhotoURL?: string;
  studentUid: string;
  studentName: string;
  studentPhotoURL?: string;
  gradeId: number;
  lastMessageText: string;
  lastSenderUid: string;
  lastSenderName: string;
  unreadForTeacher: number;
  unreadForStudent: number;
  teacherLastReadAt?: TimestampLike | null;
  studentLastReadAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface TeacherStudentMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: UserRoleTag;
  text: string;
  createdAt?: TimestampLike | null;
}

export type VoiceCallContextKind = 'support' | 'library' | 'teacher_student' | 'direct';
export type VoiceCallStatus = 'ringing' | 'accepted' | 'rejected' | 'missed' | 'ended' | 'busy';

export interface VoiceCall {
  callId: string;
  roomName: string;
  callerUid: string;
  callerName: string;
  callerPhotoURL?: string;
  callerRole: UserRoleTag;
  calleeUid: string;
  calleeName: string;
  calleePhotoURL?: string;
  calleeRole: UserRoleTag;
  context: VoiceCallContextKind;
  threadId?: string;
  status: VoiceCallStatus;
  endedBy?: string;
  durationSeconds?: number;
  acceptedAt?: TimestampLike | null;
  endedAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export type PrintOrderStatus = 'pending' | 'received' | 'ready' | 'delivered' | 'cancelled';
export type PrintColorMode = 'bw' | 'color';
export type PrintSides = 'single' | 'double';
export type PrintPaperSize = 'A4' | 'A3' | 'A5';
export type PrintFileSource = 'upload' | 'link';

export const PRINT_STATUS_LABELS: Record<PrintOrderStatus, string> = {
  pending: 'في انتظار الاستلام',
  received: 'تم الاستلام وجاري الطباعة',
  ready: 'تم الانتهاء وجاهز للاستلام',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
};

export interface PrintOrderFileItem {
  id: string;
  fileName: string;
  fileUrl?: string;
  driveFileId?: string;
  fileMimeType?: string;
  fileSizeBytes?: number;
  hasStoredFile: boolean;
}

export interface PrintOrder {
  id: string;
  requesterUid: string;
  requesterName: string;
  requesterRole: UserRoleTag;
  requesterPhone?: string;
  gradeId?: number;
  fileName: string;
  fileSource: PrintFileSource;
  fileUrl?: string;
  fileMimeType?: string;
  fileSizeBytes?: number;
  hasStoredFile: boolean;
  files?: PrintOrderFileItem[];
  libraryUid?: string;
  libraryName?: string;
  driveFileId?: string;
  drivePath?: string;
  copies: number;
  pagesCount?: number;
  colorMode: PrintColorMode;
  sides: PrintSides;
  paperSize: PrintPaperSize;
  pickupAtMs: number;
  pickupLabel: string;
  pickupCode?: string;
  notes?: string;
  status: PrintOrderStatus;
  estimatedPrice?: number;
  libraryNote?: string;
  handledByUid?: string;
  handledByName?: string;
  receivedAt?: TimestampLike | null;
  readyAt?: TimestampLike | null;
  deliveredAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface PrintOrderFile {
  orderId: string;
  requesterUid: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes: number;
  createdAt?: TimestampLike | null;
}

export interface StudentProfile {
  uid: string;
  displayName: string;
  email: string;
  phone?: string;
  gradeId: number;
  school: string;
  photoURL?: string;
  hideInLeaderboard: boolean;
  lastSeenAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface LeaderboardEntry {
  uid: string;
  displayName: string;
  aliasName: string;
  gradeId: number;
  hideInLeaderboard: boolean;
  avgScore: number;
  attemptsCount: number;
  bestScore: number;
  updatedAt?: TimestampLike | null;
}

export interface ClassmateEntry {
  uid: string;
  displayName: string;
  photoURL?: string;
  gradeId: number;
  updatedAt?: TimestampLike | null;
}

export const TEACHER_APPROVAL_THRESHOLD_MB = 100;
export const TEACHER_DAILY_QUOTA_MB = 300;
export const TEACHER_TOTAL_QUOTA_MB = 600;
export const ADMIN_MAX_UPLOAD_MB = 500;

export interface LibraryItem {
  id: string;
  title: string;
  category: LibraryCategory;
  gradeId: number;
  folder: string;
  subject: string;
  description?: string;
  fileUrl: string;
  driveFileId?: string;
  fileSizeMb?: number;
  pagesCount: number;
  orderIndex: number;
  isHealthy: boolean;
  teacherUid?: string;
  teacherName?: string;
  visibility?: ContentVisibility;
  approvedBy?: string;
  approvedAt?: TimestampLike | null;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface PendingLibraryUpload {
  id: string;
  title: string;
  category: LibraryCategory;
  gradeId: number;
  folder: string;
  subject: string;
  description?: string;
  fileUrl: string;
  driveFileId?: string;
  fileSizeMb: number;
  fileSizeBytes?: number;
  pagesCount: number;
  orderIndex: number;
  teacherUid?: string;
  teacherName?: string;
  visibility?: ContentVisibility;
  status: 'pending';
  reason?: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface ExamQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  correctAnswer: string;
  marks: number;
  section?: string;
  explanation?: string;
}

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';

export interface QuestionBankItem {
  id: string;
  type: QuestionType;
  gradeId: number;
  subject: string;
  section?: string;
  prompt: string;
  options: string[];
  correctAnswer: string;
  explanation?: string;
  marks: number;
  difficulty?: QuestionDifficulty;
  teacherName?: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface Exam {
  id: string;
  title: string;
  examType: ExamType;
  gradeId: number;
  subject: string;
  durationMinutes: number;
  totalMarks: number;
  questionsCount: number;
  questions: ExamQuestion[];
  sourceFileName?: string;
  sourceFileUrl?: string;
  availableFromMs?: number;
  availableUntilMs?: number;
  publishAtMs?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  singleAttempt?: boolean;
  shareAnswersWithTeachers?: boolean;
  isPublished: boolean;
  visibility?: ContentVisibility;
  teacherUid?: string;
  teacherName?: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface ExamTeacherView {
  id: string;
  examId: string;
  examCreatedBy: string;
  examTeacherUid?: string;
  teacherUid: string;
  teacherName: string;
  viewedAt?: TimestampLike | null;
}

export interface SubjectItem {
  id: string;
  name: string;
  orderIndex: number;
  isActive: boolean;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export const DEFAULT_SUBJECT_NAMES = ['عربي', 'علوم', 'رياضيات'];

export interface AttemptItem {
  questionId: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  studentAnswer: string;
  correctAnswer: string;
  maxMarks: number;
  earnedMarks: number;
  feedback: string;
  source: 'local' | 'ai' | 'manual' | 'pending';
  isCorrect: boolean;
}

export interface ExamAttempt {
  id: string;
  uid: string;
  studentName: string;
  gradeId: number;
  examId: string;
  examTitle: string;
  examType: ExamType;
  examCreatedBy?: string;
  subject: string;
  items: AttemptItem[];
  objectiveScore: number;
  essayScore: number;
  totalScore: number;
  maxScore: number;
  percentage: number;
  hasPendingEssay: boolean;
  hasManualGrade: boolean;
  isLate: boolean;
  durationSeconds: number;
  gradingStatus: GradingStatus;
  gradingStartedAtMs?: number;
  gradingNextRetryAtMs?: number;
  gradingRetryCount?: number;
  gradingLastError?: string;
  gradingErrorCode?: string;
  submittedAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface FileView {
  id: string;
  uid: string;
  itemId: string;
  itemTitle: string;
  category: LibraryCategory;
  gradeId: number;
  viewedAt?: TimestampLike | null;
}

export interface MistakeLog {
  id: string;
  uid: string;
  examId: string;
  examTitle: string;
  subject: string;
  questionId: string;
  prompt: string;
  questionType: 'true_false' | 'mcq' | 'order';
  options: string[];
  correctAnswer: string;
  wrongCount: number;
  mastered: boolean;
  updatedAt?: TimestampLike | null;
}

export interface NotificationItem {
  id: string;
  target: string;
  targetUid?: string;
  targetTeacherUid?: string;
  gradeId?: number;
  title: string;
  body: string;
  type: 'new_exam' | 'manual_grade' | 'ai_graded' | 'announcement' | 'reply_mention' | 'live_session' | 'print_order';
  link: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
}

export const NOTIFICATION_REACTION_EMOJIS = ['👍', '❤️', '🔥', '👏', '🎉', '😮'] as const;
export type NotificationReactionEmoji = (typeof NOTIFICATION_REACTION_EMOJIS)[number];

export interface NotificationReaction {
  uid: string;
  userName: string;
  photoURL?: string;
  role: UserRoleTag;
  gradeId?: number;
  emoji: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface NotificationComment {
  id: string;
  uid: string;
  userName: string;
  photoURL?: string;
  role: UserRoleTag;
  gradeId?: number;
  text: string;
  replyToId?: string;
  replyToName?: string;
  replyToText?: string;
  isPinned?: boolean;
  editedAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
}

export interface NotificationActivityItem {
  id: string;
  notifId: string;
  notifTitle: string;
  uid: string;
  userName: string;
  role: UserRoleTag;
  gradeId?: number;
  kind: 'reaction' | 'comment' | 'comment_reaction';
  emoji?: string;
  text?: string;
  replyToName?: string;
  commentId?: string;
  commentText?: string;
  createdAt?: TimestampLike | null;
}

export interface NotificationHidden {
  uid: string;
  notifId: string;
  hiddenAt?: TimestampLike | null;
}

export interface NotificationBlock {
  uid: string;
  studentName: string;
  gradeId?: number;
  reason?: string;
  blockedBy: string;
  createdAt?: TimestampLike | null;
}

export interface PlatformSettings {
  showModelAnswers: boolean;
  aiGradingEnabled: boolean;
  aiDailyLimit: number;
  aiPerStudentDailyLimit?: number;
  pdfProtection: boolean;
  activityRetentionDays: number;
  alertPendingThreshold: number;
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  showModelAnswers: true,
  aiGradingEnabled: true,
  aiDailyLimit: 250,
  aiPerStudentDailyLimit: 10,
  pdfProtection: true,
  activityRetentionDays: 90,
  alertPendingThreshold: 25,
};

export interface SystemAlert {
  id: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  category: string;
  status: 'open' | 'acknowledged' | 'ignored';
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface AiUsageLog {
  id: string;
  uid: string;
  model: string;
  success: boolean;
  latencyMs: number;
  examId: string;
  attemptId: string;
  errorMessage?: string;
  createdAt?: TimestampLike | null;
}

export interface AdminAudit {
  id: string;
  adminUid: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  createdAt?: TimestampLike | null;
}

export interface SupportRequest {
  id: string;
  uid: string;
  studentName: string;
  phone?: string;
  gradeId: number;
  note: string;
  status: 'pending' | 'resolved' | 'ignored';
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export type SupportChatStatus = 'ai' | 'waiting_admin' | 'admin_active' | 'resolved';
export type SupportChatMessageSender = 'student' | 'ai' | 'admin' | 'system';

export interface SupportChat {
  studentUid: string;
  studentName: string;
  studentEmail: string;
  studentPhotoURL?: string;
  gradeId: number;
  status: SupportChatStatus;
  lastMessageText: string;
  lastMessageSender: SupportChatMessageSender;
  lastMessageAt?: TimestampLike | null;
  unreadForAdmin: number;
  unreadForStudent: number;
  studentLastReadAt?: TimestampLike | null;
  adminLastReadAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface SupportChatMessage {
  id: string;
  sender: SupportChatMessageSender;
  senderUid?: string;
  senderName: string;
  senderPhotoURL?: string;
  text: string;
  createdAt?: TimestampLike | null;
}

export interface PresenceDoc {
  uid: string;
  displayName: string;
  photoURL?: string;
  role: UserRoleTag;
  gradeId?: number;
  isOnline: boolean;
  lastSeenAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface AdminPresenceStatusDoc {
  isOnline: boolean;
  displayName?: string;
  photoURL?: string;
  adminUid?: string;
  lastSeenAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export type PwaInstallStatus = 'not_installed' | 'installed' | 'uninstalled';
export type PwaPlatform = 'android' | 'ios' | 'desktop' | 'other';

export interface PwaDeviceDoc {
  deviceId: string;
  uid: string;
  displayName: string;
  role: UserRoleTag;
  gradeId?: number;
  status: PwaInstallStatus;
  everInstalled: boolean;
  installCount?: number;
  platform: PwaPlatform;
  visitCount: number;
  userAgent?: string;
  installedAt?: TimestampLike | null;
  uninstalledAt?: TimestampLike | null;
  lastSeenAt?: TimestampLike | null;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface PushSubscriptionDoc {
  uid: string;
  role: UserRoleTag;
  gradeId?: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  updatedAt?: TimestampLike | null;
}

export type QuestionReportReason = 'typo' | 'wrong_answer' | 'unclear' | 'other';

export interface QuestionReport {
  id: string;
  uid: string;
  studentName: string;
  gradeId: number;
  examId: string;
  examTitle: string;
  examCreatedBy?: string;
  questionId: string;
  questionPrompt: string;
  reason: QuestionReportReason;
  note?: string;
  status: 'open' | 'resolved' | 'ignored';
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface NotificationTemplate {
  id: string;
  label: string;
  title: string;
  body: string;
  link: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
}

export interface QuickReply {
  id: string;
  text: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
}

export type LiveSessionStatus = 'scheduled' | 'live' | 'ended';
export type LiveProviderId = 'livekit';
export type LiveProviderPreference = 'auto' | LiveProviderId | 'jitsi';
export type LiveActiveProvider = LiveProviderId | 'jitsi';

export interface LiveProviderSettings {
  livekitMonthlyLimit: number;
  livekitDailyLimit: number;
  updatedBy?: string;
  updatedAt?: TimestampLike | null;
}

export const DEFAULT_LIVE_PROVIDER_SETTINGS: LiveProviderSettings = {
  livekitMonthlyLimit: 5000,
  livekitDailyLimit: 170,
};

export interface LiveProviderUsageDoc {
  periodId: string;
  kind: 'day' | 'month';
  livekitMinutes: number;
  livekitSessions: number;
  updatedAt?: TimestampLike | null;
}

export type LiveSessionAudienceType = 'all' | 'grade' | 'teachers' | 'libraries' | 'custom';

export interface LiveSessionInvitee {
  uid: string;
  name: string;
  role: UserRoleTag;
}

export interface LiveSession {
  id: string;
  title: string;
  description?: string;
  subject: string;
  gradeId: number; // 0 = all grades or non-grade audience, or supported grade id
  audienceType?: LiveSessionAudienceType;
  invitedUids?: string[];
  invitedUsers?: LiveSessionInvitee[];
  teacherName: string;
  hostUid?: string;
  hostName?: string;
  roomName: string;
  provider?: LiveProviderPreference;
  activeProvider?: LiveActiveProvider;
  scheduledAt?: TimestampLike | null;
  durationMinutes: number;
  status: LiveSessionStatus;
  allowStudentMic?: boolean;
  allowStudentCamera?: boolean;
  allowStudentScreenShare?: boolean;
  isLocked?: boolean;
  visibility?: ContentVisibility;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  attachedResourceType?: 'library' | 'exam';
  attachedResourceId?: string;
  attachedResourceTitle?: string;
  attachedResourceUrl?: string;
  createdBy: string;
  createdAt?: TimestampLike | null;
  updatedAt?: TimestampLike | null;
}

export interface LiveAttendance {
  uid: string;
  studentName: string;
  gradeId: number;
  joinedAt?: TimestampLike | null;
  lastActiveAt?: TimestampLike | null;
  joinCount: number;
}

export interface LiveKick {
  uid: string;
  studentName: string;
  kickedBy: string;
  createdAt?: TimestampLike | null;
}

export interface LiveRaisedHand {
  uid: string;
  studentName: string;
  gradeId: number;
  note?: string;
  raisedAt?: TimestampLike | null;
}

export interface LiveChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: 'host' | 'student';
  text: string;
  createdAt?: TimestampLike | null;
}

export interface PublicLeaderboardEntry {
  aliasName: string;
  gradeId: number;
  avgScore: number;
  bestScore: number;
  attemptsCount: number;
  updatedAt?: TimestampLike | null;
}

export interface PublicLiveScheduleItem {
  id: string;
  title: string;
  subject: string;
  gradeId?: number;
  teacherName: string;
  scheduledAt?: TimestampLike | null;
  durationMinutes: number;
  status: 'scheduled' | 'live';
  updatedAt?: TimestampLike | null;
}

export const getGradeName = (id: number) => GRADES.find((g) => g.id === id)?.name ?? `الصف ${id}`;
export const getGradeShort = (id: number) => GRADES.find((g) => g.id === id)?.shortName ?? `صف ${id}`;
export const getCategoryLabel = (cat: LibraryCategory) => LIBRARY_CATEGORIES.find((c) => c.id === cat)?.label ?? cat;
export const getExamTypeLabel = (t: ExamType) => EXAM_TYPES.find((e) => e.id === t)?.label ?? t;
