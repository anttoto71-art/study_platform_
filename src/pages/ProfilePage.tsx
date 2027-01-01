import React, {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  Bookmark,
  BookOpen,
  ClipboardCheck,
  Clock,
  GraduationCap,
  LogOut,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  Printer,
  Save,
  ShieldCheck,
  ShoppingBag,
  Upload,
  Video,
} from 'lucide-react';
import {collection, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  getCategoryLabel,
  getGradeName,
  getGradeShort,
  GRADES,
  isSupportedGrade,
  type ExamAttempt,
  type LibraryCategory,
  type MistakeLog,
} from '../types';
import {isValidEgyptianPhone, normalizeDigits} from '../utils/arabic';
import {getBookmarks} from '../utils/storage';
import {computeStudentBadges} from '../utils/studyEnhancements';
import {computeStudyStreak, tsToMs} from '../utils/insights';
import {useSEO} from '../utils/seo';
import {UserAvatar} from '../components/UserAvatar';
import {PushNotificationsPanel} from '../components/PushNotificationsPanel';
import {StudentBadgesPanel} from '../components/StudentBadgesPanel';
import {triggerPushToAdmin} from '../utils/browserNotifications';

export const ProfilePage: React.FC = () => {
  const {
    user,
    authReady,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isLibrarian,
    adminMember,
    libraryInfo,
    libraryLogoUrl,
    adminDisplayName,
    adminPhotoURL,
    updateAdminDisplayName,
    refreshProfile,
    loginWithGoogle,
    logout,
    showToast,
    isViewAsSandbox,
  } = useApp();
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [school, setSchool] = useState('');
  const [gradeId, setGradeId] = useState(4);
  const [hideInLeaderboard, setHideInLeaderboard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [supportNote, setSupportNote] = useState('');
  const [sendingSupport, setSendingSupport] = useState(false);
  const [adminNameDraft, setAdminNameDraft] = useState('');
  const [savingAdminName, setSavingAdminName] = useState(false);
  const [studentAttempts, setStudentAttempts] = useState<ExamAttempt[]>([]);
  const [studentMistakes, setStudentMistakes] = useState<MistakeLog[]>([]);
  const allBookmarks = getBookmarks();
  const bookmarks =
    !isAdmin && profile && isSupportedGrade(profile.gradeId)
      ? allBookmarks.filter((b) => b.gradeId === profile.gradeId)
      : allBookmarks;

  useSEO({
    title: 'الملف الشخصي',
    description: 'تحديث بيانات الطالب والصف الدراسي والمدرسة وخيار الخصوصية في لوحة الشرف.',
    path: '/profile',
  });

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName || '');
      setPhone(profile.phone || '');
      setSchool(profile.school || '');
      setGradeId(isSupportedGrade(profile.gradeId) ? profile.gradeId : 4);
      setHideInLeaderboard(Boolean(profile.hideInLeaderboard));
    }
  }, [profile]);

  useEffect(() => {
    if (isAdmin) {
      setAdminNameDraft(adminDisplayName || user?.displayName || '');
    }
  }, [isAdmin, adminDisplayName, user?.displayName]);

  const studentUid = !isAdmin && !isTeacher && !isLibrarian ? (user?.uid ?? null) : null;
  useEffect(() => {
    if (!authReady || !studentUid) {
      setStudentAttempts([]);
      setStudentMistakes([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      getDocs(query(collection(db, 'attempts'), where('uid', '==', studentUid), limit(100))),
      getDocs(query(collection(db, 'mistakeLogs'), where('uid', '==', studentUid), limit(100))),
    ])
      .then(([attSnap, misSnap]) => {
        if (cancelled) return;
        setStudentAttempts(attSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)})));
        setStudentMistakes(misSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<MistakeLog, 'id'>)})));
      })
      .catch(() => {
        // non-blocking stats load
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, studentUid]);

  if (!authReady) {
    return (
      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="h-10 w-48 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-64 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">الملف الشخصي</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">سجّل الدخول بحساب Google لتعديل بيانات حسابك.</p>
        <button onClick={() => void loginWithGoogle()} className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer">
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  if (isAdmin) {
    const handleSaveAdminName = async (e: React.FormEvent) => {
      e.preventDefault();
      if (isViewAsSandbox) {
        showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
        return;
      }
      if (savingAdminName) return;
      setSavingAdminName(true);
      try {
        await updateAdminDisplayName(adminNameDraft);
      } finally {
        setSavingAdminName(false);
      }
    };

    const currentAdminName = adminDisplayName || user.displayName || 'إدارة منصة المذاكرة';

    return (
      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-5 sm:py-12 space-y-5 sm:space-y-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-8 space-y-5 sm:space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4">
            <div className="flex items-center gap-3.5 sm:gap-4 min-w-0">
              <UserAvatar name={currentAdminName} photoURL={adminPhotoURL || user.photoURL} size="xl" />
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  {isFullAdmin ? 'مدير المنصة (صلاحيات كاملة)' : 'مشرف (صلاحية عرض ومتابعة)'}
                </div>
                <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white truncate">
                  {currentAdminName}
                </h1>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 truncate" dir="ltr">
                  {user.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-200 dark:border-red-900 px-3.5 py-2 min-h-[40px] text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0 self-start"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
          </div>

          {isFullAdmin && (
            <form
              onSubmit={(e) => void handleSaveAdminName(e)}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Pencil className="w-4 h-4 text-[#0B57D0]" />
                تعديل اسم حساب الإدارة
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                عند حفظ الاسم الجديد، يُعدَّل فورًا في حسابك وفي المحادثات والتعليقات والتفاعلات والحصص المباشرة عند جميع الطلاب.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={adminNameDraft}
                  onChange={(e) => setAdminNameDraft(e.target.value)}
                  maxLength={100}
                  placeholder="مثال: أ. محمد أحمد"
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:border-[#0B57D0] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingAdminName || adminNameDraft.trim().length < 2}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 px-5 py-2 text-sm font-semibold text-white cursor-pointer shrink-0"
                >
                  <Save className="w-4 h-4" />
                  {savingAdminName ? 'جاري التحديث...' : 'حفظ وتحديث للجميع'}
                </button>
              </div>
              {user.displayName && user.displayName.trim() !== currentAdminName.trim() && (
                <button
                  type="button"
                  onClick={() => setAdminNameDraft(user.displayName || '')}
                  className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  استخدام اسم حساب Google الحالي: {user.displayName}
                </button>
              )}
            </form>
          )}

          <PushNotificationsPanel compact />

          <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-4 text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
            {isFullAdmin
              ? 'حساب الإدارة غير مرتبط بفصل دراسي ولا بمدرسة، ولا يُدرَج ضمن قائمة الطلاب أو لوحة الشرف. يمكنك إدارة وتصفح جميع الصفوف (من الرابع الابتدائي حتى الثالث الإعدادي) وجميع أقسام المنصة والمطبعة.'
              : 'حسابك بصلاحية مشاهد (عرض فقط) لمتابعة الإحصائيات والمحتوى والنتائج دون صلاحية الحذف أو التعديل. غير مرتبط بفصل دراسي ولا يُدرَج ضمن لوحة الشرف.'}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <Link
              to="/admin"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-3 text-sm font-semibold text-white hover:bg-[#0842A0]"
            >
              <ShieldCheck className="w-4 h-4" />
              فتح لوحة الإدارة
            </Link>
            <Link
              to="/admin?tab=content"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Upload className="w-4 h-4" />
              إدارة المناهج والملازم
            </Link>
            <Link
              to="/admin?tab=exams"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ClipboardCheck className="w-4 h-4" />
              إدارة ورفع الامتحانات
            </Link>
            <Link
              to="/library"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <BookOpen className="w-4 h-4" />
              معاينة المناهج والملازم
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (isTeacher) {
    const teacherName = adminDisplayName || adminMember?.displayName || user.displayName || 'المعلم';
    const subjects = adminMember?.allowedSubjects || [];
    const grades = adminMember?.allowedGrades || [];
    return (
      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-5 sm:py-12 space-y-5 sm:space-y-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-8 space-y-5 sm:space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4">
            <div className="flex items-center gap-3.5 sm:gap-4 min-w-0">
              <UserAvatar name={teacherName} photoURL={adminPhotoURL || user.photoURL} size="xl" />
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-400">
                  <GraduationCap className="w-4 h-4 shrink-0" />
                  حساب معلم معتمد
                </div>
                <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white truncate">
                  {teacherName}
                </h1>
                {adminMember?.specialty && (
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                    {adminMember.specialty}
                  </p>
                )}
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate" dir="ltr">
                  {user.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-200 dark:border-red-900 px-3.5 py-2 min-h-[40px] text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0 self-start"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3 text-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
              <span>
                <span className="text-slate-500">حالة نشر الامتحانات: </span>
                <span className="font-bold">
                  {adminMember?.requireApproval === true ? 'تحتاج مراجعة الإدارة قبل النشر' : 'نشر مباشر للطلاب'}
                </span>
              </span>
              <span>
                <span className="text-slate-500">الحصص المباشرة: </span>
                <span className="font-bold">{adminMember?.canLive !== false ? 'مفعّلة' : 'غير مفعّلة'}</span>
              </span>
              <span>
                <span className="text-slate-500">إرسال إشعارات: </span>
                <span className="font-bold">{adminMember?.canBroadcast !== false ? 'مفعّل' : 'من الإدارة فقط'}</span>
              </span>
            </div>
            {subjects.length > 0 && (
              <div className="text-xs text-slate-700 dark:text-slate-300">
                <span className="text-slate-500">المواد المخصصة: </span>
                <span className="font-semibold">{subjects.join('، ')}</span>
              </div>
            )}
            {grades.length > 0 && (
              <div className="text-xs text-slate-700 dark:text-slate-300">
                <span className="text-slate-500">الصفوف المخصصة: </span>
                <span className="font-semibold">{grades.map((g) => getGradeShort(g)).join('، ')}</span>
              </div>
            )}
          </div>

          <PushNotificationsPanel compact />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <Link
              to="/admin"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-3 text-sm font-semibold text-white hover:bg-[#0842A0]"
            >
              <ClipboardCheck className="w-4 h-4" />
              فتح لوحة المعلم
            </Link>
            {adminMember?.canLive !== false && (
              <Link
                to="/admin?tab=live"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Video className="w-4 h-4" />
                إدارة الحصص المباشرة
              </Link>
            )}
            <Link
              to="/print"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="w-4 h-4" />
              طلباتي للمطبعة
            </Link>
            <Link
              to="/library"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <BookOpen className="w-4 h-4" />
              تصفح المناهج والملازم
            </Link>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            لتعديل تخصصك أو صلاحياتك أو صفوفك المخصصة، يرجى التواصل مع إدارة المنصة.
          </p>
        </div>
      </main>
    );
  }

  if (isLibrarian) {
    const libDisplayName = libraryInfo.libraryName || adminDisplayName || adminMember?.displayName || 'المكتبة';
    const libPhone = (libraryInfo.phone || '').trim();
    return (
      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              {libraryLogoUrl ? (
                <img
                  src={libraryLogoUrl}
                  alt={libDisplayName}
                  className="h-20 w-20 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                />
              ) : (
                <UserAvatar name={libDisplayName} photoURL={adminPhotoURL || user.photoURL} size="xl" />
              )}
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  <Printer className="w-4 h-4 shrink-0" />
                  حساب مكتبة الطباعة والمنتجات
                </div>
                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white truncate">
                  {libDisplayName}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate" dir="ltr">
                  {user.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <span className="inline-flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400" />
                <span>رقم المكتبة العام:</span>
                <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-white">
                  {libPhone || 'غير مضاف بعد'}
                </span>
              </span>
              <span
                className={`font-bold ${
                  libraryInfo.printEnabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {libraryInfo.printEnabled ? 'استقبال طلبات الطباعة: مفعّل' : 'استقبال طلبات الطباعة: متوقف مؤقتًا'}
              </span>
            </div>
            {libraryInfo.workingHours && (
              <div className="inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                {libraryInfo.workingHours}
              </div>
            )}
            {libraryInfo.address && (
              <div className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400" />
                {libraryInfo.address}
              </div>
            )}
          </div>

          <PushNotificationsPanel compact />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <Link
              to="/admin?tab=print&section=orders"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-3 text-sm font-semibold text-white hover:bg-[#0842A0]"
            >
              <Printer className="w-4 h-4" />
              طلبات الطباعة
            </Link>
            <Link
              to="/admin?tab=print&section=products"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ShoppingBag className="w-4 h-4" />
              المنتجات والأسعار
            </Link>
            <Link
              to="/print"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ShoppingBag className="w-4 h-4" />
              معاينة صفحة مركز الطباعة
            </Link>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            يمكنك تعديل اسم وصورة ورقم ومواعيد المكتبة والمنتجات مباشرة من «لوحة المطبعة».
          </p>
        </div>
      </main>
    );
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
      return;
    }
    const cleanPhone = normalizeDigits(phone.trim());
    const cleanSchool = school.trim();
    if (!displayName.trim() || displayName.trim().length < 2) {
      showToast('الاسم يجب أن يكون حرفين على الأقل.', 'error');
      return;
    }
    if (!cleanPhone || !/^01[0-9]{9}$/.test(cleanPhone) || !isValidEgyptianPhone(cleanPhone)) {
      showToast('رقم التليفون مطلوب ويجب أن يكون 11 رقمًا ويبدأ بـ 01 (الأرقام العربية مقبولة).', 'error');
      return;
    }
    if (!isSupportedGrade(gradeId)) {
      showToast('اختر سنة دراسية من الرابع الابتدائي حتى الثالث الإعدادي.', 'error');
      return;
    }
    if (cleanSchool.length < 2) {
      showToast('اسم المدرسة مطلوب.', 'error');
      return;
    }

    setSaving(true);
    try {
      await updateDoc(doc(db, 'students', user.uid), {
        displayName: displayName.trim().slice(0, 100),
        phone: cleanPhone,
        school: cleanSchool.slice(0, 120),
        gradeId,
        hideInLeaderboard,
        updatedAt: serverTimestamp(),
      });

      // Keep public leaderboard entry in sync without resetting existing stats
      const lbRef = doc(db, 'leaderboardEntries', user.uid);
      const lbSnap = await getDoc(lbRef);
      if (lbSnap.exists()) {
        await updateDoc(lbRef, {
          displayName: displayName.trim().slice(0, 100),
          aliasName: `طالب #${user.uid.slice(0, 4).toUpperCase()}`,
          gradeId,
          hideInLeaderboard,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(lbRef, {
          uid: user.uid,
          displayName: displayName.trim().slice(0, 100),
          aliasName: `طالب #${user.uid.slice(0, 4).toUpperCase()}`,
          gradeId,
          hideInLeaderboard,
          avgScore: 0,
          attemptsCount: 0,
          bestScore: 0,
          updatedAt: serverTimestamp(),
        });
      }

      await refreshProfile();
      showToast('تم حفظ بيانات الملف الشخصي بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ البيانات. حاول مرة أخرى.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSupportRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
      return;
    }
    if (supportNote.trim().length < 3) {
      showToast('اكتب وصف الطلب أولًا.', 'info');
      return;
    }
    setSendingSupport(true);
    try {
      const reqRef = doc(collection(db, 'supportRequests'));
      const studentLabel = (profile?.displayName || displayName || 'طالب').slice(0, 100);
      await setDoc(reqRef, {
        uid: user.uid,
        studentName: studentLabel,
        phone: normalizeDigits(phone.trim()).slice(0, 20),
        gradeId,
        note: supportNote.trim().slice(0, 400),
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      triggerPushToAdmin({
        title: `طلب دعم جديد من ${studentLabel}`,
        body: supportNote.trim().slice(0, 180),
        url: '/admin?tab=support',
        tag: `support-${reqRef.id}`,
      });
      setSupportNote('');
      showToast('تم إرسال طلبك للإدارة بنجاح', 'success');
    } catch {
      showToast('تعذر إرسال الطلب حاليًا.', 'error');
    } finally {
      setSendingSupport(false);
    }
  };

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <div className="flex items-center gap-4">
        <UserAvatar
          name={profile?.displayName || displayName || user.email || 'طالب'}
          photoURL={profile?.photoURL || user.photoURL}
          size="xl"
        />
        <div className="min-w-0">
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">الملف الشخصي</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1 truncate" dir="ltr">{user.email}</p>
        </div>
      </div>

      <form onSubmit={(e) => void handleSave(e)} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">الاسم الكامل</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={100}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              رقم التليفون (11 رقم يبدأ بـ 01)
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="01012345678"
              dir="ltr"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white text-right font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">الصف الدراسي</label>
            <select
              value={gradeId}
              onChange={(e) => setGradeId(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
            >
              {GRADES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">المدرسة</label>
            <input
              type="text"
              value={school}
              onChange={(e) => setSchool(e.target.value)}
              placeholder="اسم المدرسة"
              maxLength={120}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <label className="flex items-center gap-3 pt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={hideInLeaderboard}
            onChange={(e) => setHideInLeaderboard(e.target.checked)}
            className="w-4 h-4 accent-[#0B57D0] rounded"
          />
          <span className="text-sm text-slate-800 dark:text-slate-200">
            إخفاء اسمي في لوحة الشرف (يظهر باسم مستعار للطلاب الآخرين بينما يظهر ترتيبي لي)
          </span>
        </label>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {saving ? 'جاري الحفظ...' : 'حفظ التغييرات'}
          </button>
        </div>
      </form>

      {/* Saved Bookmarks in localStorage */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Bookmark className="w-4 h-4 text-[#0B57D0]" />
            الملفات المحفوظة محليًا ({bookmarks.length})
          </h2>
          <Link to="/library" className="text-xs font-semibold text-[#0B57D0] hover:underline">
            فتح المناهج والملازم
          </Link>
        </div>
        {bookmarks.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">لم تقم بحفظ أي ملف في المفضلة المحلية بعد.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {bookmarks.map((b) => (
              <Link
                key={b.id}
                to={`/library/${b.category}`}
                className="flex items-center justify-between py-2.5 text-sm hover:text-[#0B57D0]"
              >
                <span className="font-medium text-slate-900 dark:text-white">{b.title}</span>
                <span className="text-xs text-slate-500">
                  {getCategoryLabel(b.category as LibraryCategory)} · {getGradeName(b.gradeId)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Student Milestone Badges & Parent Read-Only Report */}
      {(() => {
        const attemptsCount = studentAttempts.length;
        const avgScore =
          attemptsCount > 0
            ? studentAttempts.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / attemptsCount
            : 0;
        const bestScore =
          attemptsCount > 0 ? Math.max(...studentAttempts.map((a) => Number(a.percentage) || 0)) : 0;
        const masteredMistakesCount = studentMistakes.filter((m) => m.mastered).length;
        const pendingMistakesCount = studentMistakes.filter((m) => !m.mastered).length;
        const streakInfo = computeStudyStreak(
          studentAttempts.map((a) => tsToMs(a.submittedAt)),
        );
        const badges = computeStudentBadges({
          attemptsCount,
          avgScore,
          bestScore,
          masteredMistakesCount,
          bookmarksCount: bookmarks.length,
          streakDays: streakInfo.current,
        });

        const copyParentSummary = async () => {
          const name = profile?.displayName || user.displayName || 'الطالب';
          const gradeLabel = getGradeName(profile?.gradeId ?? gradeId);
          const report = [
            `📊 تقرير متابعة ولي الأمر — منصة المذاكرة`,
            `الطالب: ${name} (${gradeLabel})`,
            `عدد الامتحانات المكتملة: ${attemptsCount}`,
            `المتوسط العام: ${attemptsCount > 0 ? `${Math.round(avgScore)}%` : 'لا توجد محاولات بعد'}`,
            `أعلى درجة: ${attemptsCount > 0 ? `${Math.round(bestScore)}%` : '—'}`,
            `سلسلة المذاكرة الحالية: ${streakInfo.current} يوم`,
            `أخطاء تم إتقانها بالتدريب: ${masteredMistakesCount}`,
            `أخطاء بانتظار المراجعة: ${pendingMistakesCount}`,
          ].join('\n');
          try {
            await navigator.clipboard.writeText(report);
            showToast('تم نسخ تقرير ولي الأمر لمشاركته عبر واتساب أو أي تطبيق.', 'success');
          } catch {
            showToast('تعذر نسخ التقرير تلقائيًا.', 'error');
          }
        };

        return (
          <>
            <StudentBadgesPanel badges={badges} />
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">تقرير متابعة ولي الأمر (للقراءة فقط)</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  انسخ ملخصًا فوريًا بدرجاتك، متوسطك العام، سلسلة مذاكرتك، والأخطاء التي تحتاج لمراجعة لمشاركته مع ولي الأمر بأمان دون مشاركة كلمة مرور أو بيانات حساب.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copyParentSummary()}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer shrink-0"
              >
                نسخ تقرير ولي الأمر
              </button>
            </section>
          </>
        );
      })()}

      <PushNotificationsPanel />

      {/* Support / Account Help Request */}
      <form onSubmit={(e) => void handleSupportRequest(e)} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">طلب مساعدة أو تعديل حساب من الإدارة</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            مخصص لطلبات تغيير الصف أو إعادة ضبط الحساب ومراجعة الإدارة.
          </p>
        </div>
        <textarea
          rows={3}
          value={supportNote}
          onChange={(e) => setSupportNote(e.target.value)}
          placeholder="اكتب طلبك للإدارة باختصار..."
          maxLength={400}
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-white"
        />
        <button
          type="submit"
          disabled={sendingSupport}
          className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          {sendingSupport ? 'جاري الإرسال...' : 'إرسال الطلب للإدارة'}
        </button>
      </form>
    </main>
  );
};
