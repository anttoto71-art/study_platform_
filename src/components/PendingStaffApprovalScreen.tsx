import React, {useEffect, useState} from 'react';
import {
  ArrowDown,
  Building2,
  Clock,
  GraduationCap,
  LogOut,
  MessageCircle,
  Pencil,
  Phone,
  XCircle,
} from 'lucide-react';
import {doc, getDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {getGradeShort, type StaffRequest} from '../types';
import {CompleteProfileModal} from './CompleteProfileModal';

interface Props {
  request: StaffRequest;
}

export const PendingStaffApprovalScreen: React.FC<Props> = ({request}) => {
  const {user, logout, activeSubjectNames, refreshProfile, showToast} = useApp();
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let active = true;
    if (!request.hasLibraryImage) {
      setImageDataUrl('');
      return;
    }
    void getDoc(doc(db, 'staffRequestImages', request.uid))
      .then((snap) => {
        if (!active) return;
        if (snap.exists()) {
          setImageDataUrl(String(snap.data().dataUrl || ''));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [request.uid, request.hasLibraryImage]);

  const isRejected = request.status === 'rejected';
  const isTeacher = request.accountType === 'teacher';

  return (
    <main className="mx-auto max-w-2xl px-4 sm:px-6 py-10 sm:py-14 space-y-6">
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="flex items-start gap-4">
          <span
            className={`inline-flex h-12 w-12 items-center justify-center rounded-2xl shrink-0 ${
              isRejected
                ? 'bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-400'
                : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
            }`}
          >
            {isRejected ? <XCircle className="w-6 h-6" /> : <Clock className="w-6 h-6" />}
          </span>
          <div className="space-y-1 min-w-0 flex-1">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-400">
              {isTeacher ? <GraduationCap className="w-4 h-4" /> : <Building2 className="w-4 h-4" />}
              {isTeacher ? 'طلب حساب معلم' : 'طلب حساب مكتبة'}
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">
              {isRejected
                ? 'لم تتم الموافقة على الطلب حاليًا'
                : 'طلبك قيد المراجعة من الإدارة'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {isRejected
                ? 'يمكنك تعديل بياناتك وإعادة إرسال الطلب، أو التواصل مع الإدارة عبر الرقم الموجود بالأسفل.'
                : 'تم استلام بياناتك بنجاح! بمجرد موافقة الأدمن سيتفعل حسابك تلقائيًا فورًا دون الحاجة لإعادة التسجيل.'}
            </p>
          </div>
        </div>

        {isRejected && request.adminNote && (
          <div className="rounded-xl border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40 px-4 py-3 text-xs text-red-800 dark:text-red-200">
            <strong className="block mb-0.5">ملاحظة الإدارة:</strong>
            {request.adminNote}
          </div>
        )}

        {/* Summary of submitted info */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3 text-sm">
          {imageDataUrl && (
            <div className="flex items-center gap-3 pb-2 border-b border-slate-200 dark:border-slate-800">
              <img
                src={imageDataUrl}
                alt="صورة المكتبة"
                className="h-16 w-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700"
              />
              <div>
                <div className="font-extrabold text-slate-900 dark:text-white">{request.libraryName}</div>
                <div className="text-xs text-slate-500">صورة المكتبة المرفقة بالطلب</div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {!isTeacher && request.libraryName && !imageDataUrl && (
              <div>
                <span className="text-slate-500">اسم المكتبة: </span>
                <span className="font-bold text-slate-900 dark:text-white">{request.libraryName}</span>
              </div>
            )}
            <div>
              <span className="text-slate-500">{isTeacher ? 'الاسم: ' : 'المسؤول: '}</span>
              <span className="font-bold text-slate-900 dark:text-white">{request.displayName}</span>
            </div>
            <div>
              <span className="text-slate-500">الهاتف: </span>
              <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-white">{request.phone}</span>
            </div>
            <div>
              <span className="text-slate-500">البريد: </span>
              <span className="font-mono text-slate-700 dark:text-slate-300">{request.email}</span>
            </div>
            {isTeacher && request.specialty && (
              <div className="sm:col-span-2">
                <span className="text-slate-500">التخصص: </span>
                <span className="font-bold text-[#0B57D0] dark:text-blue-400">{request.specialty}</span>
              </div>
            )}
            {isTeacher && request.requestedSubjects && request.requestedSubjects.length > 0 && (
              <div className="sm:col-span-2">
                <span className="text-slate-500">المواد: </span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {request.requestedSubjects.join(' · ')}
                </span>
              </div>
            )}
            {isTeacher && request.requestedGrades && request.requestedGrades.length > 0 && (
              <div className="sm:col-span-2">
                <span className="text-slate-500">الصفوف: </span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {request.requestedGrades.map((g) => getGradeShort(g)).join(' · ')}
                </span>
              </div>
            )}
            {!isTeacher && request.workingHours && (
              <div>
                <span className="text-slate-500">مواعيد العمل: </span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">{request.workingHours}</span>
              </div>
            )}
            {!isTeacher && request.address && (
              <div className="sm:col-span-2">
                <span className="text-slate-500">العنوان: </span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">{request.address}</span>
              </div>
            )}
            {request.notes && (
              <div className="sm:col-span-2">
                <span className="text-slate-500">ملاحظات: </span>
                <span className="text-slate-700 dark:text-slate-300">{request.notes}</span>
              </div>
            )}
          </div>
        </div>

        {/* Contact Admin Box (plus Footer remains clearly visible below) */}
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 dark:border-emerald-900/70 dark:bg-emerald-950/30 p-4 space-y-3">
          <div className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
            هل تريد تفعيل حسابك سريعًا أو الاستفسار؟ تواصل مع الإدارة:
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://wa.me/201095468793"
              target="_blank"
              rel="noopener noreferrer"
              dir="ltr"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              واتساب: 01095468793
            </a>
            <a
              href="tel:01095468793"
              dir="ltr"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white dark:bg-slate-900 dark:border-emerald-800 px-4 py-2 text-xs font-bold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Phone className="w-4 h-4" />
              اتصال: 01095468793
            </a>
            <button
              type="button"
              onClick={() => window.scrollTo({top: document.body.scrollHeight, behavior: 'smooth'})}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5" />
              بيانات التواصل بالأسفل
            </button>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            {isRejected ? 'تعديل وإعادة الإرسال' : 'تعديل بيانات الطلب أو نوع الحساب'}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            تسجيل الخروج
          </button>
        </div>
      </div>

      {editing && user && (
        <CompleteProfileModal
          uid={user.uid}
          email={user.email || ''}
          photoURL={user.photoURL || ''}
          initialProfile={null}
          initialStaffRequest={request}
          initialStaffImageUrl={imageDataUrl}
          availableSubjects={activeSubjectNames}
          allowClose
          onClose={() => setEditing(false)}
          onCompleted={refreshProfile}
          onLogout={logout}
          showToast={showToast}
        />
      )}
    </main>
  );
};
