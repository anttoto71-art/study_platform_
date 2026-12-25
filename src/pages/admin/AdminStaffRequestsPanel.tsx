import React, {useEffect, useMemo, useState} from 'react';
import {
  CheckCircle2,
  Clock,
  GraduationCap,
  Loader2,
  MessageCircle,
  Phone,
  Printer,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {AdminMessageButton} from '../../components/AdminMessageButton';
import {
  getGradeShort,
  type StaffRequest,
  type StaffRequestImage,
  type StaffRequestStatus,
} from '../../types';
import {formatArabicDate} from '../../utils/arabic';
import {triggerPushToStudents} from '../../utils/browserNotifications';
import {UserAvatar} from '../../components/UserAvatar';

interface Props {
  requests: StaffRequest[];
  isFullAdmin: boolean;
  adminUid: string;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

interface ApprovalOptions {
  requireApproval: boolean;
  canLive: boolean;
  canBroadcast: boolean;
  canDeleteOwn: boolean;
  applyLibraryInfo: boolean;
}

function formatWhatsAppUrl(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  const normalized = digits.startsWith('0') && digits.length === 11 ? `2${digits}` : digits;
  return `https://wa.me/${normalized}`;
}

export const AdminStaffRequestsPanel: React.FC<Props> = ({
  requests,
  isFullAdmin,
  adminUid,
  onAudit,
  showToast,
}) => {
  const [filter, setFilter] = useState<'all' | StaffRequestStatus>('pending');
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [imageMap, setImageMap] = useState<Record<string, string>>({});
  const [optionsMap, setOptionsMap] = useState<Record<string, ApprovalOptions>>({});
  const [rejectDrafts, setRejectDrafts] = useState<Record<string, string>>({});
  const [rejectOpenUid, setRejectOpenUid] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'pending').length,
    [requests],
  );
  const approvedCount = useMemo(
    () => requests.filter((r) => r.status === 'approved').length,
    [requests],
  );
  const rejectedCount = useMemo(
    () => requests.filter((r) => r.status === 'rejected').length,
    [requests],
  );

  const filteredRequests = useMemo(() => {
    const sorted = [...requests].sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      const ta = a.updatedAt?.seconds ?? a.createdAt?.seconds ?? 0;
      const tb = b.updatedAt?.seconds ?? b.createdAt?.seconds ?? 0;
      return tb - ta;
    });
    if (filter === 'all') return sorted;
    return sorted.filter((r) => r.status === filter);
  }, [requests, filter]);

  // Lazy-load uploaded library images only for requests that have one
  useEffect(() => {
    let active = true;
    const toFetch = requests.filter(
      (r) => r.accountType === 'librarian' && r.hasLibraryImage && !imageMap[r.uid],
    );
    if (toFetch.length === 0) return;

    void Promise.all(
      toFetch.map(async (req) => {
        try {
          const snap = await getDoc(doc(db, 'staffRequestImages', req.uid));
          if (snap.exists() && active) {
            const data = snap.data() as StaffRequestImage;
            if (data.dataUrl) {
              setImageMap((prev) => (prev[req.uid] ? prev : {...prev, [req.uid]: data.dataUrl}));
            }
          }
        } catch {
          // Non-blocking preview fetch
        }
      }),
    );

    return () => {
      active = false;
    };
  }, [requests, imageMap]);

  const getOpts = (uid: string): ApprovalOptions =>
    optionsMap[uid] || {
      requireApproval: true,
      canLive: true,
      canBroadcast: false,
      canDeleteOwn: false,
      applyLibraryInfo: true,
    };

  const patchOpts = (uid: string, patch: Partial<ApprovalOptions>) => {
    setOptionsMap((prev) => ({
      ...prev,
      [uid]: {...getOpts(uid), ...patch},
    }));
  };

  const handleApprove = async (req: StaffRequest) => {
    if (!isFullAdmin) return;
    setBusyUid(req.uid);
    const opts = getOpts(req.uid);
    try {
      const displayName = (req.displayName || req.libraryName || req.email).trim().slice(0, 120);
      const isTeacherReq = req.accountType === 'teacher';
      const specialtyText = isTeacherReq
        ? (req.specialty || 'معلم').trim().slice(0, 120)
        : (req.libraryName || 'مكتبة المنصة').trim().slice(0, 120);

      // 1) Write staff role doc in admins/{uid}
      const adminDoc: Record<string, unknown> = {
        uid: req.uid,
        email: req.email,
        displayName,
        role: req.accountType,
        specialty: specialtyText,
        canDeleteOwn: opts.canDeleteOwn,
        isActive: true,
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      };
      if (isTeacherReq) {
        adminDoc.requireApproval = opts.requireApproval;
        adminDoc.canLive = opts.canLive;
        adminDoc.canBroadcast = opts.canBroadcast;
        if (req.requestedSubjects?.length) adminDoc.allowedSubjects = req.requestedSubjects.slice(0, 30);
        if (req.requestedGrades?.length) adminDoc.allowedGrades = req.requestedGrades.slice(0, 10);
      }
      if (req.photoURL) adminDoc.photoURL = req.photoURL;
      await setDoc(doc(db, 'admins', req.uid), adminDoc);

      // 2) Publish public staff card (no PII)
      const publicDoc: Record<string, unknown> = {
        uid: req.uid,
        displayName,
        role: req.accountType,
        specialty: specialtyText,
        isActive: true,
        updatedAt: serverTimestamp(),
      };
      if (isTeacherReq && req.requestedSubjects?.length) {
        publicDoc.allowedSubjects = req.requestedSubjects.slice(0, 30);
      }
      if (isTeacherReq && req.requestedGrades?.length) {
        publicDoc.allowedGrades = req.requestedGrades.slice(0, 10);
      }
      if (req.photoURL) publicDoc.photoURL = req.photoURL;
      await setDoc(doc(db, 'publicStaff', req.uid), publicDoc);

      // 3) Create per-library directory profile & photo (and optionally update legacy settings/libraryInfo)
      if (!isTeacherReq) {
        let libraryImgUrl = imageMap[req.uid] || '';
        if (!libraryImgUrl && req.hasLibraryImage) {
          const imgSnap = await getDoc(doc(db, 'staffRequestImages', req.uid)).catch(() => null);
          if (imgSnap && imgSnap.exists()) {
            libraryImgUrl = ((imgSnap.data() as StaffRequestImage).dataUrl || '').trim();
          }
        }
        const libName = (req.libraryName || displayName || 'مكتبة منصة المذاكرة').trim().slice(0, 120);
        if (libraryImgUrl) {
          await setDoc(doc(db, 'libraryProfileImages', req.uid), {
            libraryUid: req.uid,
            dataUrl: libraryImgUrl,
            mimeType: 'image/jpeg',
            sizeBytes: Math.min(280000, Math.max(1, libraryImgUrl.length)),
            updatedBy: adminUid,
            updatedAt: serverTimestamp(),
          });
        }
        await setDoc(
          doc(db, 'libraryProfiles', req.uid),
          {
            libraryUid: req.uid,
            libraryName: libName,
            phone: (req.phone || '').trim().slice(0, 30),
            whatsapp: '',
            address: (req.address || '').trim().slice(0, 240),
            workingHours: (req.workingHours || '').trim().slice(0, 160),
            printEnabled: true,
            ...(libraryImgUrl ? {hasImage: true} : {}),
            ...(req.notes ? {notes: req.notes.trim().slice(0, 400)} : {}),
            updatedBy: adminUid,
            updatedAt: serverTimestamp(),
          },
          {merge: true},
        );

        if (opts.applyLibraryInfo) {
          if (libraryImgUrl) {
            await setDoc(doc(db, 'settings', 'libraryLogo'), {
              dataUrl: libraryImgUrl,
              mimeType: 'image/jpeg',
              sizeBytes: Math.min(280000, Math.max(1, libraryImgUrl.length)),
              updatedBy: adminUid,
              updatedAt: serverTimestamp(),
            });
          }
          await setDoc(
            doc(db, 'settings', 'libraryInfo'),
            {
              libraryName: libName,
              phone: (req.phone || '').trim().slice(0, 30),
              whatsapp: '',
              address: (req.address || '').trim().slice(0, 240),
              workingHours: (req.workingHours || '').trim().slice(0, 160),
              printEnabled: true,
              ...(libraryImgUrl ? {hasImage: true} : {}),
              updatedBy: adminUid,
              updatedAt: serverTimestamp(),
            },
            {merge: true},
          );
        }
      }

      // 4) Mark request approved
      await updateDoc(doc(db, 'staffRequests', req.uid), {
        status: 'approved',
        adminNote: '',
        reviewedBy: adminUid,
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 5) Notify user (in-app + Web Push)
      const roleWord = isTeacherReq ? 'معلم' : 'مكتبة';
      const title = `تمت الموافقة على حسابك كـ${roleWord}!`;
      const body = isTeacherReq
        ? 'تم تفعيل حسابك كمعلم على منصة المذاكرة. يمكنك الآن الدخول إلى لوحة المعلم.'
        : 'تم تفعيل حساب المكتبة على منصة المذاكرة. يمكنك الآن إدارة المنتجات وطلبات الطباعة.';
      await setDoc(doc(collection(db, 'notifications')), {
        target: `user_${req.uid}`,
        targetUid: req.uid,
        title,
        body,
        type: 'announcement',
        link: '/admin',
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      }).catch(() => {});
      triggerPushToStudents({
        target: 'student',
        targetUid: req.uid,
        title,
        body,
        url: '/admin',
        tag: `staff-approved-${req.uid}`,
      });

      await onAudit(
        'approve_staff_request',
        'staffRequest',
        req.uid,
        `الموافقة على طلب انضمام (${roleWord}): ${displayName}`,
      );
      showToast(`تمت الموافقة وتفعيل حساب ${displayName} بنجاح.`, 'success');
    } catch (err) {
      console.error('Approve staff request failed:', err);
      showToast('تعذر اعتماد الطلب. تحقق من الاتصال وصلاحياتك.', 'error');
    } finally {
      setBusyUid(null);
    }
  };

  const handleReject = async (req: StaffRequest) => {
    if (!isFullAdmin) return;
    setBusyUid(req.uid);
    const note = (rejectDrafts[req.uid] || '').trim().slice(0, 400);
    try {
      await updateDoc(doc(db, 'staffRequests', req.uid), {
        status: 'rejected',
        adminNote: note,
        reviewedBy: adminUid,
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const roleWord = req.accountType === 'teacher' ? 'معلم' : 'مكتبة';
      const title = `تحديث حول طلب حساب ${roleWord}`;
      const body = note
        ? `نأسف، لم تتم الموافقة على الطلب حاليًا. ملاحظة الإدارة: ${note}`
        : 'لم تتم الموافقة على طلب الانضمام حاليًا. يمكنك تعديل البيانات أو التواصل مع الإدارة.';
      await setDoc(doc(collection(db, 'notifications')), {
        target: `user_${req.uid}`,
        targetUid: req.uid,
        title,
        body,
        type: 'announcement',
        link: '/',
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      }).catch(() => {});
      triggerPushToStudents({
        target: 'student',
        targetUid: req.uid,
        title,
        body,
        url: '/',
        tag: `staff-rejected-${req.uid}`,
      });

      setRejectOpenUid(null);
      await onAudit('reject_staff_request', 'staffRequest', req.uid, `رفض طلب انضمام: ${req.displayName}`);
      showToast('تم تحديث حالة الطلب إلى مرفوض وإشعار صاحبه.', 'info');
    } catch {
      showToast('تعذر رفض الطلب.', 'error');
    } finally {
      setBusyUid(null);
    }
  };

  const handleDelete = async (req: StaffRequest) => {
    if (!isFullAdmin) return;
    setBusyUid(req.uid);
    try {
      await deleteDoc(doc(db, 'staffRequests', req.uid));
      await deleteDoc(doc(db, 'staffRequestImages', req.uid)).catch(() => {});
      setConfirmDeleteUid(null);
      await onAudit('delete_staff_request', 'staffRequest', req.uid, `حذف سجل طلب: ${req.displayName}`);
      showToast('تم حذف سجل الطلب.', 'info');
    } catch {
      showToast('تعذر حذف الطلب.', 'error');
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
            طلبات انضمام المعلمين والمكتبات
            {pendingCount > 0 && (
              <span className="inline-flex items-center justify-center rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold font-mono text-white shrink-0">
                {pendingCount}
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            راجع البيانات وصورة المكتبة ثم اضغط «موافقة وتفعيل» أو «رفض» ليصل إشعار فوري لصاحب الطلب.
          </p>
        </div>

        <div className="flex flex-nowrap sm:flex-wrap gap-1.5 overflow-x-auto no-scrollbar w-full sm:w-auto pb-0.5">
          {(
            [
              ['pending', `قيد المراجعة (${pendingCount})`],
              ['approved', `مقبولة (${approvedCount})`],
              ['rejected', `مرفوضة (${rejectedCount})`],
              ['all', `الكل (${requests.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`min-h-[36px] whitespace-nowrap shrink-0 rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer ${
                filter === id
                  ? 'bg-[#0B57D0] text-white'
                  : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filteredRequests.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-sm text-slate-500">
          {filter === 'pending'
            ? 'لا توجد طلبات معلمين أو مكتبات بانتظار المراجعة حاليًا.'
            : 'لا توجد طلبات في هذا التصنيف.'}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredRequests.map((req) => {
            const isTeacherReq = req.accountType === 'teacher';
            const opts = getOpts(req.uid);
            const busy = busyUid === req.uid;
            const imgUrl = imageMap[req.uid];
            const waUrl = req.whatsapp || req.phone ? formatWhatsAppUrl(req.whatsapp || req.phone || '') : '';

            return (
              <div
                key={req.uid}
                className={`rounded-2xl sm:rounded-xl border p-3.5 sm:p-4 space-y-3 min-w-0 ${
                  req.status === 'pending'
                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/30 dark:bg-amber-950/10'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {!isTeacherReq && imgUrl ? (
                      <img
                        src={imgUrl}
                        alt={req.libraryName || req.displayName}
                        className="h-14 w-14 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                      />
                    ) : (
                      <UserAvatar name={req.displayName} photoURL={req.photoURL} size="md" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-sm text-slate-900 dark:text-white break-words">
                          {isTeacherReq ? req.displayName : req.libraryName || req.displayName}
                        </span>
                        {isFullAdmin && (
                          <AdminMessageButton
                            target={{
                              uid: req.uid,
                              name: isTeacherReq ? req.displayName : req.libraryName || req.displayName,
                              email: req.email,
                              photoURL: req.photoURL,
                              roleLabel: isTeacherReq ? 'طلب معلم' : 'طلب مكتبة',
                            }}
                          />
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold shrink-0 ${
                            isTeacherReq
                              ? 'bg-blue-100 text-[#0B57D0] dark:bg-blue-950/60 dark:text-blue-300'
                              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          }`}
                        >
                          {isTeacherReq ? <GraduationCap className="h-3 w-3 shrink-0" /> : <Printer className="h-3 w-3 shrink-0" />}
                          {isTeacherReq ? 'طلب معلم' : 'طلب مكتبة'}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatArabicDate(req.updatedAt || req.createdAt)}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                        {!isTeacherReq && <span>المسؤول: {req.displayName}</span>}
                        <span dir="ltr" className="font-mono text-slate-500 break-all">
                          {req.email}
                        </span>
                        {req.phone && (
                          <a
                            href={`tel:${req.phone.replace(/\s+/g, '')}`}
                            className="inline-flex items-center gap-1 font-mono font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                          >
                            <Phone className="h-3 w-3 shrink-0" />
                            <span dir="ltr">{req.phone}</span>
                          </a>
                        )}
                        {isTeacherReq && waUrl && (
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            <MessageCircle className="h-3 w-3 shrink-0" />
                            واتساب
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold shrink-0 ${
                      req.status === 'approved'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : req.status === 'rejected'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                    }`}
                  >
                    {req.status === 'approved' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : req.status === 'rejected' ? (
                      <XCircle className="h-3.5 w-3.5" />
                    ) : (
                      <Clock className="h-3.5 w-3.5" />
                    )}
                    {req.status === 'approved'
                      ? 'تمت الموافقة'
                      : req.status === 'rejected'
                        ? 'مرفوض'
                        : 'بانتظار المراجعة'}
                  </span>
                </div>

                {/* Details */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 rounded-lg border border-slate-200/70 dark:border-slate-800 p-3">
                  {isTeacherReq ? (
                    <>
                      <div>
                        <span className="text-slate-500">التخصص: </span>
                        <span className="font-bold">{req.specialty || '—'}</span>
                      </div>
                      {req.requestedSubjects && req.requestedSubjects.length > 0 && (
                        <div>
                          <span className="text-slate-500">المواد: </span>
                          <span className="font-semibold">{req.requestedSubjects.join('، ')}</span>
                        </div>
                      )}
                      {req.requestedGrades && req.requestedGrades.length > 0 && (
                        <div className="sm:col-span-2">
                          <span className="text-slate-500">الصفوف: </span>
                          <span className="font-semibold">
                            {req.requestedGrades.map((g) => getGradeShort(g)).join('، ')}
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div>
                        <span className="text-slate-500">مواعيد العمل: </span>
                        <span className="font-semibold">{req.workingHours || '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">العنوان: </span>
                        <span className="font-semibold">{req.address || '—'}</span>
                      </div>
                    </>
                  )}
                  {req.notes && (
                    <div className="sm:col-span-2">
                      <span className="text-slate-500">ملاحظات: </span>
                      <span>{req.notes}</span>
                    </div>
                  )}
                  {req.adminNote && req.status === 'rejected' && (
                    <div className="sm:col-span-2 text-red-700 dark:text-red-300">
                      <span className="font-bold">سبب الرفض المرسل: </span>
                      {req.adminNote}
                    </div>
                  )}
                </div>

                {/* Permission options & actions for pending/rejected */}
                {isFullAdmin && req.status === 'pending' && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
                      {isTeacherReq ? (
                        <>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.requireApproval}
                              onChange={(e) => patchOpts(req.uid, {requireApproval: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            مراجعة امتحاناته قبل النشر
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.canLive}
                              onChange={(e) => patchOpts(req.uid, {canLive: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            إدارة الحصص المباشرة
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.canBroadcast}
                              onChange={(e) => patchOpts(req.uid, {canBroadcast: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            إرسال إشعارات لطلابه
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.canDeleteOwn}
                              onChange={(e) => patchOpts(req.uid, {canDeleteOwn: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            حذف ما أنشأه فقط
                          </label>
                        </>
                      ) : (
                        <>
                          <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.applyLibraryInfo}
                              onChange={(e) => patchOpts(req.uid, {applyLibraryInfo: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            تحديث بيانات وصورة المكتبة العامة لتظهر للجميع
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={opts.canDeleteOwn}
                              onChange={(e) => patchOpts(req.uid, {canDeleteOwn: e.target.checked})}
                              className="w-4 h-4 accent-[#0B57D0]"
                            />
                            حذف ما أنشأه فقط
                          </label>
                        </>
                      )}
                    </div>

                    {rejectOpenUid === req.uid && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          maxLength={400}
                          value={rejectDrafts[req.uid] || ''}
                          onChange={(e) =>
                            setRejectDrafts((prev) => ({...prev, [req.uid]: e.target.value}))
                          }
                          placeholder="سبب الرفض أو ملاحظة تظهر لصاحب الطلب (اختياري)..."
                          className="w-full sm:w-auto sm:flex-1 sm:min-w-[220px] min-w-0 rounded-lg border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReject(req)}
                          className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
                        >
                          تأكيد الرفض
                        </button>
                        <button
                          type="button"
                          onClick={() => setRejectOpenUid(null)}
                          className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApprove(req)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                      >
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                        موافقة وتفعيل الحساب
                      </button>
                      {rejectOpenUid !== req.uid && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setRejectOpenUid(req.uid)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900 px-3.5 py-2 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          رفض الطلب
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isFullAdmin && req.status !== 'pending' && (
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {req.status === 'rejected' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApprove(req)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        موافقة وتفعيل الآن
                      </button>
                    )}
                    {confirmDeleteUid === req.uid ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(req)}
                          className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer"
                        >
                          تأكيد الحذف
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUid(null)}
                          className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] cursor-pointer"
                        >
                          تراجع
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteUid(req.uid)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-red-600 hover:border-red-200 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        حذف السجل
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
