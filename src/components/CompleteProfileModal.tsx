import React, {useState} from 'react';
import {LogOut, UserCheck} from 'lucide-react';
import {doc, getDoc, serverTimestamp, setDoc, updateDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {GRADES, isSupportedGrade, type StudentProfile} from '../types';
import {isValidEgyptianPhone, normalizeDigits} from '../utils/arabic';

interface Props {
  uid: string;
  email: string;
  photoURL?: string;
  initialProfile: StudentProfile | null;
  onCompleted: () => Promise<void>;
  onLogout: () => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

export const CompleteProfileModal: React.FC<Props> = ({
  uid,
  email,
  photoURL,
  initialProfile,
  onCompleted,
  onLogout,
  showToast,
}) => {
  const [displayName, setDisplayName] = useState(initialProfile?.displayName || '');
  const [phone, setPhone] = useState(initialProfile?.phone || '');
  const [gradeId, setGradeId] = useState<number>(
    initialProfile && isSupportedGrade(initialProfile.gradeId) ? initialProfile.gradeId : 4,
  );
  const [school, setSchool] = useState(initialProfile?.school || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanName = displayName.trim();
    const cleanPhone = normalizeDigits(phone.trim());
    const cleanSchool = school.trim();

    if (cleanName.length < 2) {
      setError('من فضلك أدخل الاسم الكامل (حرفين على الأقل).');
      return;
    }
    if (!cleanPhone || !/^01[0-9]{9}$/.test(cleanPhone)) {
      setError('رقم التليفون مطلوب ويجب أن يكون 11 رقمًا ويبدأ بـ 01 (الأرقام العربية مقبولة).');
      return;
    }
    if (!isSupportedGrade(gradeId)) {
      setError('اختر سنة دراسية من الصف الرابع الابتدائي حتى الصف الثالث الإعدادي.');
      return;
    }
    if (cleanSchool.length < 2) {
      setError('اسم المدرسة مطلوب لإكمال إنشاء الحساب.');
      return;
    }

    setSaving(true);
    try {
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

      showToast('تم إكمال بيانات حسابك بنجاح', 'success');
      await onCompleted();
    } catch (err) {
      console.error(err);
      setError('تعذر حفظ البيانات حاليًا. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.');
    } finally {
      setSaving(false);
    }
  };

  const validPhonePreview = isValidEgyptianPhone(phone) && phone.trim().length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-2xl space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400">
              <UserCheck className="w-4 h-4" />
              خطوة أخيرة لإنشاء حساب الطالب
            </div>
            <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white">أكمل بياناتك الدراسية</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              تُستخدم السنة الدراسية لعرض كتبك وامتحاناتك فقط. ({email})
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            خروج
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3.5 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              الاسم الكامل <span className="text-red-600">*</span>
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="مثال: أحمد محمد علي"
              maxLength={100}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              رقم التليفون (11 رقم يبدأ بـ 01) <span className="text-red-600">*</span>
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

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              السنة الدراسية (من 4 ابتدائي حتى 3 إعدادي) <span className="text-red-600">*</span>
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

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-lg bg-[#0B57D0] py-3 text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {saving ? 'جاري حفظ البيانات...' : 'حفظ البيانات والدخول للمنصة'}
          </button>
        </form>
      </div>
    </div>
  );
};
