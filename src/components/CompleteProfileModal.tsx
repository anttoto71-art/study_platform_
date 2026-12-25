import React, {useRef, useState} from 'react';
import {
  ArrowDown,
  Building2,
  GraduationCap,
  ImagePlus,
  Loader2,
  LogOut,
  Plus,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {
  GRADES,
  isSupportedGrade,
  type StaffRequest,
  type StudentProfile,
} from '../types';
import {isValidEgyptianPhone, normalizeDigits} from '../utils/arabic';
import {compressImageToDataUrl} from '../utils/imageCompress';
import {triggerPushToAdmin} from '../utils/browserNotifications';

type AccountChoice = 'student' | 'teacher' | 'librarian';

interface Props {
  uid: string;
  email: string;
  photoURL?: string;
  initialProfile: StudentProfile | null;
  initialStaffRequest?: StaffRequest | null;
  initialStaffImageUrl?: string;
  availableSubjects: string[];
  allowClose?: boolean;
  onClose?: () => void;
  onCompleted: () => Promise<void>;
  onLogout: () => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

export const CompleteProfileModal: React.FC<Props> = ({
  uid,
  email,
  photoURL,
  initialProfile,
  initialStaffRequest = null,
  initialStaffImageUrl = '',
  availableSubjects,
  allowClose = false,
  onClose,
  onCompleted,
  onLogout,
  showToast,
}) => {
  const defaultType: AccountChoice = initialStaffRequest
    ? initialStaffRequest.accountType
    : 'student';

  const [accountType, setAccountType] = useState<AccountChoice>(defaultType);

  // Student fields
  const [displayName, setDisplayName] = useState(
    initialProfile?.displayName || initialStaffRequest?.displayName || '',
  );
  const [phone, setPhone] = useState(
    initialProfile?.phone || initialStaffRequest?.phone || '',
  );
  const [gradeId, setGradeId] = useState<number>(
    initialProfile && isSupportedGrade(initialProfile.gradeId) ? initialProfile.gradeId : 4,
  );
  const [school, setSchool] = useState(initialProfile?.school || '');

  // Teacher fields
  const [specialty, setSpecialty] = useState(initialStaffRequest?.specialty || '');
  const [selectedSubjects, setSelectedSubjects] = useState<string[]>(
    initialStaffRequest?.requestedSubjects || [],
  );
  const [customSubject, setCustomSubject] = useState('');
  const [selectedGrades, setSelectedGrades] = useState<number[]>(
    initialStaffRequest?.requestedGrades || [],
  );
  const [notes, setNotes] = useState(initialStaffRequest?.notes || '');

  // Library fields
  const [libraryName, setLibraryName] = useState(initialStaffRequest?.libraryName || '');
  const [address, setAddress] = useState(initialStaffRequest?.address || '');
  const [workingHours, setWorkingHours] = useState(
    initialStaffRequest?.workingHours || 'يوميًا من 9 صباحًا حتى 9 مساءً',
  );
  const [libImageDataUrl, setLibImageDataUrl] = useState(initialStaffImageUrl || '');
  const [libImageMime, setLibImageMime] = useState('image/jpeg');
  const [libImageBytes, setLibImageBytes] = useState(0);
  const [libImageChanged, setLibImageChanged] = useState(false);
  const [compressingImg, setCompressingImg] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const normalizeSubjectName = (value: string) =>
    value.trim().replace(/\s+/g, ' ').slice(0, 60);

  const toggleSubject = (sub: string) => {
    setError('');
    setSelectedSubjects((prev) => {
      if (prev.includes(sub)) {
        return prev.filter((s) => s !== sub);
      }
      if (prev.length >= 30) {
        setError('الحد الأقصى للمواد هو 30 مادة.');
        return prev;
      }
      return [...prev, sub];
    });
  };

  const handleAddCustomSubject = () => {
    const cleaned = normalizeSubjectName(customSubject);
    if (cleaned.length < 2) {
      setError('اكتب اسم المادة التي تدرّسها (حرفين على الأقل).');
      return;
    }
    const existingPreset = availableSubjects.find(
      (s) => s.trim().toLowerCase() === cleaned.toLowerCase(),
    );
    const finalName = existingPreset || cleaned;
    const alreadySelected = selectedSubjects.some(
      (s) => s.trim().toLowerCase() === finalName.toLowerCase(),
    );
    if (alreadySelected) {
      setCustomSubject('');
      setError('');
      return;
    }
    if (selectedSubjects.length >= 30) {
      setError('الحد الأقصى للمواد هو 30 مادة.');
      return;
    }
    setSelectedSubjects((prev) => [...prev, finalName]);
    setCustomSubject('');
    setError('');
  };

  const toggleGrade = (gId: number) => {
    setSelectedGrades((prev) =>
      prev.includes(gId) ? prev.filter((g) => g !== gId) : [...prev, gId].sort((a, b) => a - b),
    );
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setCompressingImg(true);
    try {
      const compressed = await compressImageToDataUrl(file, {maxDim: 720, maxBytes: 220_000, quality: 0.8});
      setLibImageDataUrl(compressed.dataUrl);
      setLibImageMime(compressed.mimeType);
      setLibImageBytes(compressed.sizeBytes);
      setLibImageChanged(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل صورة المكتبة.');
    } finally {
      setCompressingImg(false);
    }
  };

  const handleRemoveImage = () => {
    setLibImageDataUrl('');
    setLibImageBytes(0);
    setLibImageChanged(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanName = displayName.trim();
    const cleanPhone = normalizeDigits(phone.trim());

    if (cleanName.length < 2) {
      setError(
        accountType === 'librarian'
          ? 'من فضلك أدخل اسم المسؤول عن المكتبة (حرفين على الأقل).'
          : 'من فضلك أدخل الاسم الكامل (حرفين على الأقل).',
      );
      return;
    }

    if (!cleanPhone || !/^01[0-9]{9}$/.test(cleanPhone)) {
      setError('رقم التليفون مطلوب ويجب أن يكون 11 رقمًا ويبدأ بـ 01 (الأرقام العربية مقبولة).');
      return;
    }

    setSaving(true);
    try {
      if (accountType === 'student') {
        const cleanSchool = school.trim();
        if (!isSupportedGrade(gradeId)) {
          setError('اختر سنة دراسية من الصف الرابع الابتدائي حتى الصف الثالث الإعدادي.');
          setSaving(false);
          return;
        }
        if (cleanSchool.length < 2) {
          setError('اسم المدرسة مطلوب لإكمال إنشاء حساب الطالب.');
          setSaving(false);
          return;
        }

        const payload = {
          uid,
          displayName: cleanName.slice(0, 100),
          email: email.slice(0, 160),
          phone: cleanPhone,
          gradeId,
          school: cleanSchool.slice(0, 120),
          photoURL: (photoURL || initialProfile?.photoURL || '').slice(0, 500),
          hideInLeaderboard: Boolean(initialProfile?.hideInLeaderboard),
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        if (initialProfile?.createdAt) {
          await setDoc(doc(db, 'students', uid), payload, {merge: true});
        } else {
          await setDoc(doc(db, 'students', uid), {
            ...payload,
            createdAt: serverTimestamp(),
          });
        }

        const lbRef = doc(db, 'leaderboardEntries', uid);
        const lbSnap = await getDoc(lbRef);
        if (lbSnap.exists()) {
          await updateDoc(lbRef, {
            displayName: cleanName.slice(0, 100),
            aliasName: `طالب #${uid.slice(0, 4).toUpperCase()}`,
            gradeId,
            hideInLeaderboard: Boolean(initialProfile?.hideInLeaderboard),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(lbRef, {
            uid,
            displayName: cleanName.slice(0, 100),
            aliasName: `طالب #${uid.slice(0, 4).toUpperCase()}`,
            gradeId,
            hideInLeaderboard: Boolean(initialProfile?.hideInLeaderboard),
            avgScore: 0,
            attemptsCount: 0,
            bestScore: 0,
            updatedAt: serverTimestamp(),
          });
        }

        // Remove any old pending staff request if user switched to student
        if (initialStaffRequest && initialStaffRequest.status !== 'approved') {
          await deleteDoc(doc(db, 'staffRequests', uid)).catch(() => {});
          await deleteDoc(doc(db, 'staffRequestImages', uid)).catch(() => {});
        }

        showToast('تم إنشاء حساب الطالب بنجاح — مرحبًا بك في المنصة!', 'success');
        await onCompleted();
        onClose?.();
        return;
      }

      // Teacher or Library registration request (requires admin approval)
      let effectiveTeacherSubjects = selectedSubjects;
      if (accountType === 'teacher') {
        const cleanSpecialty = specialty.trim();
        if (cleanSpecialty.length < 2) {
          setError('التخصص مطلوب للمعلم (مثال: معلم رياضيات للمرحلة الإعدادية).');
          setSaving(false);
          return;
        }
        const pendingCustom = normalizeSubjectName(customSubject);
        if (pendingCustom.length >= 2) {
          const existingPreset = availableSubjects.find(
            (s) => s.trim().toLowerCase() === pendingCustom.toLowerCase(),
          );
          const finalName = existingPreset || pendingCustom;
          const alreadySelected = effectiveTeacherSubjects.some(
            (s) => s.trim().toLowerCase() === finalName.toLowerCase(),
          );
          if (!alreadySelected && effectiveTeacherSubjects.length < 30) {
            effectiveTeacherSubjects = [...effectiveTeacherSubjects, finalName];
            setSelectedSubjects(effectiveTeacherSubjects);
            setCustomSubject('');
          }
        }
        if (effectiveTeacherSubjects.length === 0) {
          setError('اختر مادة واحدة على الأقل أو اكتب اسم المادة التي تدرّسها.');
          setSaving(false);
          return;
        }
      }

      if (accountType === 'librarian') {
        const cleanLibName = libraryName.trim();
        if (cleanLibName.length < 2) {
          setError('اسم المكتبة مطلوب.');
          setSaving(false);
          return;
        }
      }

      const hasImg = accountType === 'librarian' && Boolean(libImageDataUrl);
      const reqPayload: Record<string, unknown> = {
        uid,
        email: email.slice(0, 160),
        accountType,
        status: 'pending',
        displayName: cleanName.slice(0, 120),
        phone: cleanPhone,
        photoURL: (photoURL || initialStaffRequest?.photoURL || '').slice(0, 500),
        updatedAt: serverTimestamp(),
      };

      if (accountType === 'teacher') {
        reqPayload.specialty = specialty.trim().slice(0, 120);
        reqPayload.requestedSubjects = effectiveTeacherSubjects.slice(0, 30);
        reqPayload.requestedGrades = selectedGrades.slice(0, 10);
      } else {
        reqPayload.libraryName = libraryName.trim().slice(0, 120);
        reqPayload.address = address.trim().slice(0, 240);
        reqPayload.workingHours = workingHours.trim().slice(0, 160);
        reqPayload.hasLibraryImage = hasImg;
      }

      if (notes.trim()) {
        reqPayload.notes = notes.trim().slice(0, 500);
      }

      if (initialStaffRequest && initialStaffRequest.status !== 'approved') {
        await updateDoc(doc(db, 'staffRequests', uid), reqPayload);
      } else {
        await setDoc(doc(db, 'staffRequests', uid), {
          ...reqPayload,
          createdAt: serverTimestamp(),
        });
      }

      if (accountType === 'librarian') {
        if (libImageChanged) {
          if (libImageDataUrl) {
            await setDoc(doc(db, 'staffRequestImages', uid), {
              uid,
              dataUrl: libImageDataUrl,
              mimeType: libImageMime.slice(0, 60),
              sizeBytes: Math.max(1, libImageBytes || Math.round((libImageDataUrl.length * 3) / 4)),
              updatedAt: serverTimestamp(),
            });
          } else {
            await deleteDoc(doc(db, 'staffRequestImages', uid)).catch(() => {});
          }
        }
      } else if (initialStaffRequest?.hasLibraryImage) {
        await deleteDoc(doc(db, 'staffRequestImages', uid)).catch(() => {});
      }

      // Send instant push notification to admin so they can review & approve quickly
      void triggerPushToAdmin({
        title:
          accountType === 'teacher'
            ? `طلب تسجيل معلم جديد: ${cleanName}`
            : `طلب تسجيل مكتبة جديدة: ${libraryName.trim()}`,
        body:
          accountType === 'teacher'
            ? `التخصص: ${specialty.trim()} — هاتف: ${cleanPhone}`
            : `المسؤول: ${cleanName} — هاتف: ${cleanPhone}`,
        url: '/admin?tab=admins',
        tag: `staff-req-${uid}`,
      });

      showToast(
        accountType === 'teacher'
          ? 'تم إرسال طلب تسجيل المعلم بنجاح وبانتظار موافقة الإدارة.'
          : 'تم إرسال طلب تسجيل المكتبة بنجاح وبانتظار موافقة الإدارة.',
        'success',
      );
      await onCompleted();
      onClose?.();
    } catch (err) {
      console.error('CompleteProfileModal submit error:', err);
      setError('تعذر حفظ البيانات حاليًا. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.');
    } finally {
      setSaving(false);
    }
  };

  const validPhonePreview = isValidEgyptianPhone(phone) && phone.trim().length > 0;
  const scrollToContact = () => {
    onClose?.();
    setTimeout(() => {
      window.scrollTo({top: document.body.scrollHeight, behavior: 'smooth'});
    }, 80);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-950/70 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-xl my-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-400">
              {accountType === 'teacher' ? (
                <GraduationCap className="w-4 h-4" />
              ) : accountType === 'librarian' ? (
                <Building2 className="w-4 h-4" />
              ) : (
                <UserCheck className="w-4 h-4" />
              )}
              {initialStaffRequest ? 'تعديل بيانات طلب الانضمام' : 'إنشاء حساب جديد في منصة المذاكرة'}
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">
              {accountType === 'student'
                ? 'أكمل بياناتك كطالب'
                : accountType === 'teacher'
                  ? 'بيانات حساب المعلم'
                  : 'بيانات حساب المكتبة'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              الحساب المرتبط: {email}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {allowClose && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
          </div>
        </div>

        {/* Account Type Selector */}
        {!initialProfile && (
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">اختر نوع الحساب:</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {id: 'student', label: 'طالب', hint: 'دخول فوري', icon: UserCheck},
                  {id: 'teacher', label: 'معلم', hint: 'بموافقة الإدارة', icon: GraduationCap},
                  {id: 'librarian', label: 'مكتبة', hint: 'بموافقة الإدارة', icon: Building2},
                ] as const
              ).map(({id, label, hint, icon: Icon}) => {
                const active = accountType === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setAccountType(id);
                      setError('');
                    }}
                    className={`flex flex-col items-center gap-1 rounded-xl border p-3 text-center transition-all cursor-pointer ${
                      active
                        ? 'border-[#0B57D0] bg-blue-50/80 text-[#0B57D0] ring-1 ring-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                    <span className="text-sm font-extrabold">{label}</span>
                    <span className="text-[10px] font-medium opacity-80">{hint}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {accountType !== 'student' && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 leading-relaxed flex flex-wrap items-center justify-between gap-2">
            <span>
              حسابات <strong>المعلم</strong> و<strong>المكتبة</strong> تتطلب موافقة الأدمن قبل التفعيل. بعد إرسال الطلب يمكنك التواصل معنا عبر الرقم الموجود بالأسفل.
            </span>
            {allowClose && (
              <button
                type="button"
                onClick={scrollToContact}
                className="inline-flex items-center gap-1 font-bold underline cursor-pointer shrink-0"
              >
                <ArrowDown className="w-3 h-3" />
                رقم التواصل
              </button>
            )}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3.5 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {/* Library Name first for librarian */}
          {accountType === 'librarian' && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                اسم المكتبة <span className="text-red-600">*</span>
              </label>
              <input
                type="text"
                required
                value={libraryName}
                onChange={(e) => setLibraryName(e.target.value)}
                placeholder="مثال: مكتبة النور للطباعة والأدوات الدراسية"
                maxLength={120}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {accountType === 'librarian' ? 'اسم صاحب المكتبة / المسؤول' : 'الاسم الكامل'}{' '}
                <span className="text-red-600">*</span>
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={accountType === 'teacher' ? 'مثال: أ. محمد أحمد' : 'مثال: أحمد محمد علي'}
                maxLength={100}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                رقم التليفون (11 رقم) <span className="text-red-600">*</span>
              </label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="01012345678"
                dir="ltr"
                className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-right font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0] ${
                  validPhonePreview ? 'border-emerald-500' : 'border-slate-300 dark:border-slate-700'
                }`}
              />
            </div>
          </div>

          {/* Student Fields */}
          {accountType === 'student' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  السنة الدراسية <span className="text-red-600">*</span>
                </label>
                <select
                  required
                  value={gradeId}
                  onChange={(e) => setGradeId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                >
                  {GRADES.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  اسم المدرسة <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={school}
                  onChange={(e) => setSchool(e.target.value)}
                  placeholder="مثال: مدرسة النصر الإعدادية"
                  maxLength={120}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>
            </div>
          )}

          {/* Teacher Fields */}
          {accountType === 'teacher' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  التخصص (سيظهر للجميع في المنصة) <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={specialty}
                  onChange={(e) => setSpecialty(e.target.value)}
                  placeholder="مثال: معلم علوم للمرحلة الإعدادية / معلمة لغة عربية"
                  maxLength={120}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="custom-teacher-subject"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  المواد التي تدرّسها <span className="text-red-600">*</span>
                </label>

                {availableSubjects.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {availableSubjects.map((sub) => {
                      const active = selectedSubjects.includes(sub);
                      return (
                        <button
                          key={sub}
                          type="button"
                          onClick={() => toggleSubject(sub)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                            active
                              ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          {sub}
                        </button>
                      );
                    })}
                  </div>
                )}

                {selectedSubjects.some((sub) => !availableSubjects.includes(sub)) && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedSubjects
                      .filter((sub) => !availableSubjects.includes(sub))
                      .map((sub) => (
                        <span
                          key={sub}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#0B57D0] bg-[#0B57D0] px-2.5 py-1 text-xs font-semibold text-white"
                        >
                          <span>{sub}</span>
                          <button
                            type="button"
                            onClick={() => toggleSubject(sub)}
                            aria-label={`إزالة مادة ${sub}`}
                            className="inline-flex items-center justify-center rounded hover:bg-white/20 p-0.5 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    id="custom-teacher-subject"
                    type="text"
                    value={customSubject}
                    onChange={(e) => setCustomSubject(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomSubject();
                      }
                    }}
                    maxLength={60}
                    placeholder={
                      availableSubjects.length > 0
                        ? 'أو اكتب اسم المادة التي تدرّسها'
                        : 'اكتب اسم المادة التي تدرّسها (مثال: تكنولوجيا المعلومات)'
                    }
                    className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomSubject}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#0B57D0] bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-xs font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة
                  </button>
                </div>

                {selectedSubjects.length === 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {availableSubjects.length > 0
                      ? 'اختر مادة واحدة على الأقل من المواد المتاحة أو اكتب اسم المادة ثم اضغط إضافة.'
                      : 'اكتب اسم المادة التي تدرّسها ثم اضغط إضافة (مادة واحدة على الأقل).'}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  الصفوف التي تدرّسها (اختياري)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRADES.map((g) => {
                    const active = selectedGrades.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => toggleGrade(g.id)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {g.shortName}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  نبذة أو ملاحظات للإدارة (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={500}
                  placeholder="المدرسة أو سنوات الخبرة أو أي توضيح للإدارة..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>
            </div>
          )}

          {/* Library Fields */}
          {accountType === 'librarian' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  مواعيد العمل
                </label>
                <input
                  type="text"
                  value={workingHours}
                  onChange={(e) => setWorkingHours(e.target.value)}
                  placeholder="يوميًا من 9 صباحًا حتى 9 مساءً"
                  maxLength={160}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  عنوان المكتبة
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="الشارع / المنطقة / أقرب معلم للاستلام"
                  maxLength={240}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>

              {/* Library Photo Upload */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  صورة أو شعار المكتبة (اختياري — ستظهر للجميع بعد الموافقة)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleImagePick(e)}
                  className="hidden"
                />
                {libImageDataUrl ? (
                  <div className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3">
                    <img
                      src={libImageDataUrl}
                      alt="معاينة صورة المكتبة"
                      className="h-16 w-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                        تم تجهيز صورة المكتبة للرفع
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          تغيير الصورة
                        </button>
                        <button
                          type="button"
                          onClick={handleRemoveImage}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          إزالة
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={compressingImg}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 py-5 px-4 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-[#0B57D0] hover:text-[#0B57D0] transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {compressingImg ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        جاري ضغط الصورة...
                      </>
                    ) : (
                      <>
                        <ImagePlus className="w-5 h-5" />
                        اضغط لرفع صورة أو شعار المكتبة (JPG / PNG / WebP)
                      </>
                    )}
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  ملاحظات أو نبذة عن خدمات الطباعة (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={500}
                  placeholder="الطباعة ألوان وأبيض وأسود، تجليد، أدوات مدرسية..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={saving || compressingImg}
            className="w-full rounded-lg bg-[#0B57D0] py-3 text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {saving
              ? 'جاري الحفظ...'
              : accountType === 'student'
                ? 'حفظ البيانات والدخول فورًا'
                : initialStaffRequest
                  ? 'حفظ التعديلات وإعادة الإرسال للمراجعة'
                  : 'إرسال طلب الانضمام لموافقة الإدارة'}
          </button>

          {accountType !== 'student' && (
            <p className="text-center text-[11px] text-slate-500 dark:text-slate-400">
              للتواصل مع الإدارة وتفعيل حسابك سريعًا: واتساب{' '}
              <a
                href="https://wa.me/201095468793"
                target="_blank"
                rel="noopener noreferrer"
                dir="ltr"
                className="font-mono font-bold text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                01095468793
              </a>
            </p>
          )}
        </form>
      </div>
    </div>
  );
};
