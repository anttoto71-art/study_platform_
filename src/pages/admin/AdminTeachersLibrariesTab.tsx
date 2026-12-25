import React, {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  MapPin,
  MessageCircle,
  Package,
  Pencil,
  Phone,
  Power,
  Printer,
  Search,
  Store,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {
  getCategoryLabel,
  getGradeShort,
  PRINT_STATUS_LABELS,
  type AdminMember,
  type Exam,
  type LibraryChatThread,
  type LibraryItem,
  type LibraryProduct,
  type LibraryProfileDoc,
  type LiveSession,
  type PresenceDoc,
  type PrintOrder,
} from '../../types';
import {formatArabicDate, getTimestampMs, normalizeArabicSearch} from '../../utils/arabic';
import {formatLastSeenArabic, isUserOnlineNow} from '../../utils/browserNotifications';
import {UserAvatar} from '../../components/UserAvatar';
import {AdminMessageButton} from '../../components/AdminMessageButton';

type ViewFilter = 'all' | 'teachers' | 'libraries';
type TeacherActivityTab = 'library' | 'exams' | 'live';
type LibraryActivityTab = 'products' | 'orders' | 'chats';

interface AdminTeachersLibrariesTabProps {
  adminMembers: AdminMember[];
  libraryItems: LibraryItem[];
  exams: Exam[];
  liveSessions: LiveSession[];
  libraryProfiles: LibraryProfileDoc[];
  libraryProducts: LibraryProduct[];
  printOrders: PrintOrder[];
  libraryThreads: LibraryChatThread[];
  presenceMap: Record<string, PresenceDoc>;
  nowTick: number;
  isFullAdmin: boolean;
  currentUserUid: string;
  onEditStaff: (m: AdminMember) => void;
  onToggleActive: (m: AdminMember) => Promise<void>;
  onDeleteStaff: (m: AdminMember) => Promise<void>;
  onDeleteLibraryProfile: (libraryUid: string, libraryName: string) => Promise<void>;
  onJumpToTab: (tab: 'content' | 'exams' | 'live' | 'print' | 'monitor') => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
}

function matchesTeacher(
  item: {teacherUid?: string; teacherName?: string; createdBy?: string; hostUid?: string},
  m: AdminMember,
): boolean {
  if (item.teacherUid && item.teacherUid === m.uid) return true;
  if (item.hostUid && item.hostUid === m.uid) return true;
  if (item.createdBy && item.createdBy === m.uid) return true;
  if (
    !item.teacherUid &&
    !item.hostUid &&
    item.teacherName &&
    m.displayName &&
    item.teacherName.trim() === m.displayName.trim()
  ) {
    return true;
  }
  return false;
}

function getLiveStatusText(s: LiveSession): {label: string; cls: string} {
  if (s.status === 'live') {
    return {
      label: 'مباشر الآن',
      cls: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300',
    };
  }
  if (s.status === 'ended') {
    return {
      label: 'منتهية',
      cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    };
  }
  return {
    label: 'مجدولة',
    cls: 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300',
  };
}

function getOrderStatusCls(status: PrintOrder['status']): string {
  switch (status) {
    case 'delivered':
      return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300';
    case 'ready':
      return 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300';
    case 'received':
      return 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300';
    case 'cancelled':
      return 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300';
    default:
      return 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
  }
}

export const AdminTeachersLibrariesTab: React.FC<AdminTeachersLibrariesTabProps> = ({
  adminMembers,
  libraryItems,
  exams,
  liveSessions,
  libraryProfiles,
  libraryProducts,
  printOrders,
  libraryThreads,
  presenceMap,
  nowTick,
  isFullAdmin,
  currentUserUid,
  onEditStaff,
  onToggleActive,
  onDeleteStaff,
  onDeleteLibraryProfile,
  onJumpToTab,
  showToast,
  onAudit,
}) => {
  const [filter, setFilter] = useState<ViewFilter>('all');
  const [search, setSearch] = useState('');
  const [expandedTeacherUid, setExpandedTeacherUid] = useState<string | null>(null);
  const [teacherSubTab, setTeacherSubTab] = useState<TeacherActivityTab>('library');
  const [expandedLibUid, setExpandedLibUid] = useState<string | null>(null);
  const [libSubTab, setLibSubTab] = useState<LibraryActivityTab>('orders');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  // Quick edit modal for library public profile doc
  const [editingProfile, setEditingProfile] = useState<{uid: string; name: string} | null>(null);
  const [lpName, setLpName] = useState('');
  const [lpPhone, setLpPhone] = useState('');
  const [lpWhatsapp, setLpWhatsapp] = useState('');
  const [lpAddress, setLpAddress] = useState('');
  const [lpHours, setLpHours] = useState('');
  const [lpNotes, setLpNotes] = useState('');
  const [lpEnabled, setLpEnabled] = useState(true);
  const [savingLp, setSavingLp] = useState(false);

  const teacherStats = useMemo(() => {
    const teachers = adminMembers
      .filter((m) => m.role === 'teacher')
      .sort((a, b) => (a.displayName || a.email).localeCompare(b.displayName || b.email, 'ar'));

    return teachers.map((member) => {
      const files = libraryItems
        .filter((item) => matchesTeacher(item, member))
        .sort((a, b) => getTimestampMs(b.updatedAt || b.createdAt) - getTimestampMs(a.updatedAt || a.createdAt));

      const teacherExams = exams
        .filter((ex) => matchesTeacher(ex, member))
        .sort((a, b) => getTimestampMs(b.updatedAt || b.createdAt) - getTimestampMs(a.updatedAt || a.createdAt));

      const publishedCount = teacherExams.filter((ex) => ex.isPublished).length;
      const draftCount = teacherExams.length - publishedCount;

      const sessions = liveSessions
        .filter((s) => matchesTeacher(s, member))
        .sort(
          (a, b) =>
            getTimestampMs(b.scheduledAt || b.updatedAt || b.createdAt) -
            getTimestampMs(a.scheduledAt || a.updatedAt || a.createdAt),
        );

      const presence = presenceMap[member.uid];
      const online = isUserOnlineNow(presence?.isOnline, presence?.lastSeenAt, nowTick);

      return {
        member,
        files,
        exams: teacherExams,
        publishedCount,
        draftCount,
        sessions,
        presence,
        online,
      };
    });
  }, [adminMembers, libraryItems, exams, liveSessions, presenceMap, nowTick]);

  const libraryEntries = useMemo(() => {
    const profileMap = new Map<string, LibraryProfileDoc>();
    for (const lp of libraryProfiles) {
      profileMap.set(lp.libraryUid, lp);
    }

    const staffLibrarians = adminMembers.filter((m) => m.role === 'librarian');
    const seenUids = new Set<string>();
    const list: Array<{
      uid: string;
      name: string;
      member: AdminMember | null;
      profile: LibraryProfileDoc | null;
      products: LibraryProduct[];
      orders: PrintOrder[];
      pendingOrders: number;
      readyOrders: number;
      deliveredOrders: number;
      threads: LibraryChatThread[];
      unreadChats: number;
      presence?: PresenceDoc;
      online: boolean;
    }> = [];

    const totalLibCount = new Set([
      ...staffLibrarians.map((s) => s.uid),
      ...libraryProfiles.map((p) => p.libraryUid),
    ]).size;

    const pushEntry = (uid: string, member: AdminMember | null, profile: LibraryProfileDoc | null) => {
      const name = (profile?.libraryName || member?.specialty || member?.displayName || 'مكتبة طباعة').trim();
      const products = libraryProducts.filter((p) => {
        if (p.libraryUid) return p.libraryUid === uid;
        if (p.createdBy === uid) return true;
        return uid === 'main' || totalLibCount <= 1;
      });
      const orders = printOrders
        .filter((o) => {
          if (o.libraryUid) return o.libraryUid === uid;
          return uid === 'main' || totalLibCount <= 1;
        })
        .sort((a, b) => getTimestampMs(b.createdAt) - getTimestampMs(a.createdAt));

      const threads = libraryThreads
        .filter((t) => t.libraryUid === uid)
        .sort((a, b) => getTimestampMs(b.updatedAt || b.createdAt) - getTimestampMs(a.updatedAt || a.createdAt));

      const presence = member ? presenceMap[member.uid] : undefined;
      list.push({
        uid,
        name,
        member,
        profile,
        products,
        orders,
        pendingOrders: orders.filter((o) => o.status === 'pending').length,
        readyOrders: orders.filter((o) => o.status === 'ready').length,
        deliveredOrders: orders.filter((o) => o.status === 'delivered').length,
        threads,
        unreadChats: threads.reduce((sum, t) => sum + (Number(t.unreadForLibrary) || 0), 0),
        presence,
        online: isUserOnlineNow(presence?.isOnline, presence?.lastSeenAt, nowTick),
      });
    };

    for (const m of staffLibrarians) {
      seenUids.add(m.uid);
      pushEntry(m.uid, m, profileMap.get(m.uid) || null);
    }
    for (const lp of libraryProfiles) {
      if (seenUids.has(lp.libraryUid)) continue;
      seenUids.add(lp.libraryUid);
      pushEntry(lp.libraryUid, null, lp);
    }

    return list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [adminMembers, libraryProfiles, libraryProducts, printOrders, libraryThreads, presenceMap, nowTick]);

  const qNorm = normalizeArabicSearch(search);

  const filteredTeachers = useMemo(() => {
    if (!qNorm) return teacherStats;
    return teacherStats.filter(({member}) => {
      const hay = normalizeArabicSearch(
        [member.displayName, member.email, member.specialty, ...(member.allowedSubjects || [])]
          .filter(Boolean)
          .join(' '),
      );
      return hay.includes(qNorm);
    });
  }, [teacherStats, qNorm]);

  const filteredLibraries = useMemo(() => {
    if (!qNorm) return libraryEntries;
    return libraryEntries.filter((entry) => {
      const hay = normalizeArabicSearch(
        [
          entry.name,
          entry.member?.displayName,
          entry.member?.email,
          entry.profile?.phone,
          entry.profile?.address,
        ]
          .filter(Boolean)
          .join(' '),
      );
      return hay.includes(qNorm);
    });
  }, [libraryEntries, qNorm]);

  const totals = useMemo(() => {
    const teacherFiles = teacherStats.reduce((s, t) => s + t.files.length, 0);
    const teacherExams = teacherStats.reduce((s, t) => s + t.exams.length, 0);
    const teacherSessions = teacherStats.reduce((s, t) => s + t.sessions.length, 0);
    const libProducts = libraryEntries.reduce((s, l) => s + l.products.length, 0);
    const libOrders = libraryEntries.reduce((s, l) => s + l.orders.length, 0);
    const libPendingOrders = libraryEntries.reduce((s, l) => s + l.pendingOrders, 0);
    return {
      teacherCount: teacherStats.length,
      activeTeachers: teacherStats.filter((t) => t.member.isActive !== false).length,
      teacherFiles,
      teacherExams,
      teacherSessions,
      libraryCount: libraryEntries.length,
      activeLibraries: libraryEntries.filter((l) => l.member?.isActive !== false).length,
      libProducts,
      libOrders,
      libPendingOrders,
    };
  }, [teacherStats, libraryEntries]);

  const openEditLibraryProfile = (uid: string, name: string, profile: LibraryProfileDoc | null) => {
    setEditingProfile({uid, name});
    setLpName(profile?.libraryName || name || '');
    setLpPhone(profile?.phone || '');
    setLpWhatsapp(profile?.whatsapp || '');
    setLpAddress(profile?.address || '');
    setLpHours(profile?.workingHours || '');
    setLpNotes(profile?.notes || '');
    setLpEnabled(profile ? profile.printEnabled : true);
  };

  const handleSaveLibraryProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin || !editingProfile) return;
    if (lpName.trim().length < 2) {
      showToast('اكتب اسم المكتبة بشكل صحيح.', 'error');
      return;
    }
    setSavingLp(true);
    try {
      const existing = libraryProfiles.find((p) => p.libraryUid === editingProfile.uid);
      await setDoc(doc(db, 'libraryProfiles', editingProfile.uid), {
        libraryUid: editingProfile.uid,
        libraryName: lpName.trim().slice(0, 120),
        phone: lpPhone.trim().slice(0, 30),
        whatsapp: lpWhatsapp.trim().slice(0, 30),
        address: lpAddress.trim().slice(0, 200),
        workingHours: lpHours.trim().slice(0, 160),
        notes: lpNotes.trim().slice(0, 400),
        printEnabled: lpEnabled,
        hasImage: Boolean(existing?.hasImage),
        updatedBy: currentUserUid,
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        'update_library_profile',
        'libraryProfile',
        editingProfile.uid,
        `تعديل بيانات مكتبة ${lpName.trim()} (${lpEnabled ? 'متاحة للطباعة' : 'متوقفة'})`,
      );
      showToast('تم حفظ بيانات المكتبة بنجاح.', 'success');
      setEditingProfile(null);
    } catch {
      showToast('تعذر حفظ بيانات المكتبة.', 'error');
    } finally {
      setSavingLp(false);
    }
  };

  const showTeachers = filter === 'all' || filter === 'teachers';
  const showLibraries = filter === 'all' || filter === 'libraries';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">
            متابعة المعلمين والمكتبات
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            متابعة النشاط الكامل لكل معلم ومكتبة، مع إمكانية تعديل أو تجميد أو حذف أي حساب في أي وقت.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم أو البريد أو الهاتف..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <GraduationCap className="w-4 h-4 text-[#0B57D0] shrink-0" />
            <span className="truncate">المعلمون</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {totals.teacherCount}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {totals.activeTeachers} نشط حاليًا
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <BookOpen className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="truncate">نشاط المعلمين</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {totals.teacherFiles + totals.teacherExams + totals.teacherSessions}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums leading-snug">
            {totals.teacherFiles} ملف · {totals.teacherExams} امتحان · {totals.teacherSessions} حصة
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Store className="w-4 h-4 text-indigo-600 shrink-0" />
            <span className="truncate">المكتبات</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {totals.libraryCount}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {totals.activeLibraries} نشطة حاليًا
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Printer className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="truncate">طلبات الطباعة</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {totals.libOrders}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums leading-snug">
            {totals.libPendingOrders} معلّق · {totals.libProducts} منتج
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full sm:w-fit overflow-x-auto no-scrollbar">
        {(
          [
            {id: 'all', label: `الكل (${totals.teacherCount + totals.libraryCount})`},
            {id: 'teachers', label: `المعلمون (${totals.teacherCount})`},
            {id: 'libraries', label: `المكتبات (${totals.libraryCount})`},
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setFilter(item.id)}
            className={`min-h-[36px] whitespace-nowrap shrink-0 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
              filter === item.id
                ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* ================= TEACHERS SECTION ================= */}
      {showTeachers && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-[#0B57D0]" />
              المعلمون ({filteredTeachers.length})
            </h2>
          </div>

          {filteredTeachers.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
              لا يوجد معلمون مطابقون للبحث حاليًا.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTeachers.map(({member, files, exams: teacherExams, publishedCount, draftCount, sessions, presence, online}) => {
                const isExpanded = expandedTeacherUid === member.uid;
                const isConfirming = confirmDeleteKey === `staff:${member.uid}`;
                const isSelf = member.uid === currentUserUid;
                const isActive = member.isActive !== false;

                return (
                  <article
                    key={member.uid}
                    className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden min-w-0"
                  >
                    <div className="p-4 sm:p-5 space-y-4">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <UserAvatar name={member.displayName} photoURL={member.photoURL} size="lg" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                                {member.displayName || 'معلم'}
                              </h3>
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                  isActive
                                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                }`}
                              >
                                {isActive ? 'مفعّل' : 'مجمّد'}
                              </span>
                              {online && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  متصل الآن
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400 break-all">
                              {member.email}
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                              {member.specialty && (
                                <span className="font-semibold text-[#0B57D0] dark:text-blue-400">
                                  {member.specialty}
                                </span>
                              )}
                              {member.allowedSubjects && member.allowedSubjects.length > 0 && (
                                <span>المواد: {member.allowedSubjects.join('، ')}</span>
                              )}
                              {member.allowedGrades && member.allowedGrades.length > 0 && (
                                <span>الصفوف: {member.allowedGrades.map((g) => getGradeShort(g)).join(' · ')}</span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              آخر ظهور: {presence ? formatLastSeenArabic(presence.lastSeenAt, nowTick) : 'لم يُسجّل بعد'}
                              {member.requireApproval ? ' · يتطلب موافقة قبل نشر الامتحان' : ''}
                              {member.canLive === false ? ' · الحصص موقوفة' : ''}
                              {member.canBroadcast === false ? ' · الإشعارات موقوفة' : ''}
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <Link
                            to={`/teachers/${encodeURIComponent(member.uid)}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            معاينة
                          </Link>
                          {isFullAdmin && (
                            <>
                              {!isSelf && (
                                <AdminMessageButton
                                  target={{
                                    uid: member.uid,
                                    name: member.displayName || member.email,
                                    email: member.email,
                                    photoURL: member.photoURL,
                                    roleLabel: 'معلم',
                                  }}
                                  label="مراسلة"
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-900/60 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => onEditStaff(member)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                تعديل
                              </button>
                              {!isSelf && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void onToggleActive(member)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-900/60 px-2.5 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer"
                                  >
                                    <Power className="w-3.5 h-3.5" />
                                    {isActive ? 'تجميد' : 'تفعيل'}
                                  </button>
                                  {isConfirming ? (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setConfirmDeleteKey(null);
                                          void onDeleteStaff(member);
                                        }}
                                        className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer"
                                      >
                                        تأكيد الحذف
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteKey(null)}
                                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-xs cursor-pointer"
                                      >
                                        إلغاء
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteKey(`staff:${member.uid}`)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      حذف
                                    </button>
                                  )}
                                </>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      {/* Activity Metrics Row */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800 pt-3">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <FileText className="w-3.5 h-3.5 text-[#0B57D0]" />
                            <strong className="font-mono tabular-nums">{files.length}</strong> ملزمة وملف
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600" />
                            <strong className="font-mono tabular-nums">{teacherExams.length}</strong> امتحان
                            <span className="text-slate-400">
                              ({publishedCount} منشور{draftCount > 0 ? ` · ${draftCount} مسودة` : ''})
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <Video className="w-3.5 h-3.5 text-indigo-600" />
                            <strong className="font-mono tabular-nums">{sessions.length}</strong> حصة مباشرة
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (isExpanded) {
                              setExpandedTeacherUid(null);
                            } else {
                              setExpandedTeacherUid(member.uid);
                              setTeacherSubTab('library');
                            }
                          }}
                          className="inline-flex items-center gap-1 text-xs font-bold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {isExpanded ? 'إخفاء النشاط' : 'عرض النشاط الكامل'}
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Full Teacher Activity */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setTeacherSubTab('library')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              teacherSubTab === 'library'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            الملفات والملازم ({files.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setTeacherSubTab('exams')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              teacherSubTab === 'exams'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            الامتحانات ({teacherExams.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setTeacherSubTab('live')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              teacherSubTab === 'live'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            الحصص المباشرة ({sessions.length})
                          </button>
                        </div>

                        {teacherSubTab === 'library' && (
                          files.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد ملفات مرفوعة لهذا المعلم.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {files.map((item) => (
                                <div key={item.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 dark:text-white truncate">{item.title}</div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                      {getCategoryLabel(item.category)} · {getGradeShort(item.gradeId)}
                                      {item.subject ? ` · ${item.subject}` : ''}
                                      {` · ${formatArabicDate(item.updatedAt || item.createdAt)}`}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {item.fileUrl && (
                                      <a
                                        href={item.fileUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline"
                                      >
                                        فتح الملف
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onJumpToTab('content')}
                                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-semibold cursor-pointer"
                                    >
                                      إدارة المحتوى
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )
                        )}

                        {teacherSubTab === 'exams' && (
                          teacherExams.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد امتحانات لهذا المعلم.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {teacherExams.map((ex) => (
                                <div key={ex.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold text-slate-900 dark:text-white truncate">{ex.title}</span>
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                          ex.isPublished
                                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                            : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                        }`}
                                      >
                                        {ex.isPublished ? 'منشور' : 'مسودة'}
                                      </span>
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                      {getGradeShort(ex.gradeId)} · {ex.subject} · {ex.questionsCount} سؤال · {formatArabicDate(ex.updatedAt || ex.createdAt)}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onJumpToTab(ex.examType === 'timed' ? 'monitor' : 'exams')}
                                    className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer shrink-0"
                                  >
                                    إدارة الامتحان
                                  </button>
                                </div>
                              ))}
                            </div>
                          )
                        )}

                        {teacherSubTab === 'live' && (
                          sessions.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد حصص مباشرة لهذا المعلم.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {sessions.map((s) => {
                                const st = getLiveStatusText(s);
                                return (
                                  <div key={s.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-slate-900 dark:text-white">{s.title}</span>
                                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${st.cls}`}>
                                          {st.label}
                                        </span>
                                        {s.approvalStatus === 'pending' && (
                                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                            بانتظار الموافقة
                                          </span>
                                        )}
                                        {s.approvalStatus === 'rejected' && (
                                          <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:bg-red-950/50 dark:text-red-300">
                                            مرفوضة
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-slate-500 dark:text-slate-400">
                                        {s.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(s.gradeId)} · {s.subject}
                                        {s.scheduledAt ? ` · ${formatArabicDate(s.scheduledAt)}` : ''}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => onJumpToTab('live')}
                                      className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer shrink-0"
                                    >
                                      إدارة الحصص
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================= LIBRARIES SECTION ================= */}
      {showLibraries && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Store className="w-5 h-5 text-indigo-600" />
              المكتبات ({filteredLibraries.length})
            </h2>
          </div>

          {filteredLibraries.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
              لا توجد مكتبات مطابقة للبحث حاليًا.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredLibraries.map((entry) => {
                const isExpanded = expandedLibUid === entry.uid;
                const deleteKey = `lib:${entry.uid}`;
                const isConfirming = confirmDeleteKey === deleteKey;
                const isAccountActive = entry.member ? entry.member.isActive !== false : true;
                const printEnabled = entry.profile ? entry.profile.printEnabled : true;

                return (
                  <article
                    key={entry.uid}
                    className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden min-w-0"
                  >
                    <div className="p-4 sm:p-5 space-y-4">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="w-11 h-11 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-900/60 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                            <Store className="w-5 h-5" />
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                                {entry.name}
                              </h3>
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                  isAccountActive
                                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                }`}
                              >
                                {entry.member ? (isAccountActive ? 'حساب مفعّل' : 'حساب مجمّد') : 'ملف مكتبة'}
                              </span>
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                  printEnabled
                                    ? 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300'
                                    : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                }`}
                              >
                                {printEnabled ? 'متاح للطباعة' : 'الطباعة متوقفة'}
                              </span>
                              {entry.online && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  متصل الآن
                                </span>
                              )}
                            </div>

                            {entry.member?.email && (
                              <div className="text-xs text-slate-500 dark:text-slate-400 break-all">
                                {entry.member.displayName} · {entry.member.email}
                              </div>
                            )}

                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                              {entry.profile?.phone && (
                                <span className="inline-flex items-center gap-1 font-mono" dir="ltr">
                                  <Phone className="w-3.5 h-3.5 text-[#0B57D0]" />
                                  {entry.profile.phone}
                                </span>
                              )}
                              {entry.profile?.address && (
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                                  {entry.profile.address}
                                </span>
                              )}
                              {entry.profile?.workingHours && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                                  {entry.profile.workingHours}
                                </span>
                              )}
                            </div>

                            {entry.presence && (
                              <div className="text-[11px] text-slate-400">
                                آخر ظهور: {formatLastSeenArabic(entry.presence.lastSeenAt, nowTick)}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <Link
                            to={`/print/${encodeURIComponent(entry.uid)}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            صفحة المكتبة
                          </Link>
                          {isFullAdmin && (
                            <>
                              {entry.member && entry.member.uid !== currentUserUid && (
                                <AdminMessageButton
                                  target={{
                                    uid: entry.member.uid,
                                    name: entry.name,
                                    email: entry.member.email,
                                    photoURL: entry.member.photoURL,
                                    roleLabel: 'مكتبة',
                                  }}
                                  label="مراسلة"
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-900/60 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => openEditLibraryProfile(entry.uid, entry.name, entry.profile)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                تعديل البيانات
                              </button>
                              {entry.member && (
                                <button
                                  type="button"
                                  onClick={() => onEditStaff(entry.member!)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  الصلاحيات
                                </button>
                              )}
                              {entry.member && entry.member.uid !== currentUserUid && (
                                <button
                                  type="button"
                                  onClick={() => void onToggleActive(entry.member!)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-900/60 px-2.5 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer"
                                >
                                  <Power className="w-3.5 h-3.5" />
                                  {isAccountActive ? 'تجميد' : 'تفعيل'}
                                </button>
                              )}
                              {(!entry.member || entry.member.uid !== currentUserUid) && (
                                isConfirming ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDeleteKey(null);
                                        if (entry.member) {
                                          void onDeleteStaff(entry.member);
                                        } else {
                                          void onDeleteLibraryProfile(entry.uid, entry.name);
                                        }
                                      }}
                                      className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer"
                                    >
                                      تأكيد الحذف
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteKey(null)}
                                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-xs cursor-pointer"
                                    >
                                      إلغاء
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteKey(deleteKey)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    حذف
                                  </button>
                                )
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      {/* Activity Metrics Row */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800 pt-3">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <Package className="w-3.5 h-3.5 text-indigo-600" />
                            <strong className="font-mono tabular-nums">{entry.products.length}</strong> منتج
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <Printer className="w-3.5 h-3.5 text-[#0B57D0]" />
                            <strong className="font-mono tabular-nums">{entry.orders.length}</strong> طلب طباعة
                            <span className="text-slate-400">
                              ({entry.pendingOrders} معلّق · {entry.readyOrders} جاهز · {entry.deliveredOrders} مسلّم)
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                            <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
                            <strong className="font-mono tabular-nums">{entry.threads.length}</strong> محادثة
                            {entry.unreadChats > 0 && (
                              <span className="rounded bg-red-100 dark:bg-red-950/60 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                                {entry.unreadChats} غير مقروء
                              </span>
                            )}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (isExpanded) {
                              setExpandedLibUid(null);
                            } else {
                              setExpandedLibUid(entry.uid);
                              setLibSubTab('orders');
                            }
                          }}
                          className="inline-flex items-center gap-1 text-xs font-bold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {isExpanded ? 'إخفاء النشاط' : 'عرض النشاط الكامل'}
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Full Library Activity */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setLibSubTab('orders')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              libSubTab === 'orders'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            طلبات الطباعة ({entry.orders.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setLibSubTab('products')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              libSubTab === 'products'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            المنتجات ({entry.products.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setLibSubTab('chats')}
                            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              libSubTab === 'chats'
                                ? 'bg-[#0B57D0] text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            المحادثات ({entry.threads.length})
                          </button>
                        </div>

                        {libSubTab === 'orders' && (
                          entry.orders.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد طلبات طباعة لهذه المكتبة.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {entry.orders.slice(0, 50).map((order) => (
                                <div key={order.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-bold text-slate-900 dark:text-white">{order.requesterName}</span>
                                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getOrderStatusCls(order.status)}`}>
                                        {PRINT_STATUS_LABELS[order.status]}
                                      </span>
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                      {order.fileName} · {order.copies} نسخة · {formatArabicDate(order.createdAt)}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onJumpToTab('print')}
                                    className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer shrink-0"
                                  >
                                    فتح الطلبات
                                  </button>
                                </div>
                              ))}
                            </div>
                          )
                        )}

                        {libSubTab === 'products' && (
                          entry.products.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد منتجات مضافة لهذه المكتبة.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {entry.products.map((prod) => (
                                <div key={prod.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold text-slate-900 dark:text-white">{prod.title}</span>
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                          prod.isAvailable
                                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                        }`}
                                      >
                                        {prod.isAvailable ? 'متاح' : 'غير متاح'}
                                      </span>
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                      {prod.category} · {prod.price} {prod.currencyLabel}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onJumpToTab('print')}
                                    className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer shrink-0"
                                  >
                                    إدارة المنتجات
                                  </button>
                                </div>
                              ))}
                            </div>
                          )
                        )}

                        {libSubTab === 'chats' && (
                          entry.threads.length === 0 ? (
                            <p className="text-xs text-slate-500 py-3">لا توجد محادثات لهذه المكتبة.</p>
                          ) : (
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              {entry.threads.slice(0, 40).map((t) => (
                                <div key={t.threadId} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold text-slate-900 dark:text-white">{t.userName}</span>
                                      {t.unreadForLibrary > 0 && (
                                        <span className="rounded bg-red-100 dark:bg-red-950/60 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                                          {t.unreadForLibrary} جديد
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400 truncate max-w-md">
                                      {t.lastMessageText || 'بدون نص'} · {formatArabicDate(t.updatedAt || t.createdAt)}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onJumpToTab('print')}
                                    className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer shrink-0"
                                  >
                                    عرض المحادثات
                                  </button>
                                </div>
                              ))}
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Edit Library Profile Modal */}
      {editingProfile && isFullAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveLibraryProfile}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                تعديل بيانات المكتبة
              </h3>
              <button
                type="button"
                onClick={() => setEditingProfile(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">اسم المكتبة</label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={lpName}
                  onChange={(e) => setLpName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">رقم الهاتف</label>
                  <input
                    type="text"
                    maxLength={30}
                    dir="ltr"
                    value={lpPhone}
                    onChange={(e) => setLpPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">واتساب</label>
                  <input
                    type="text"
                    maxLength={30}
                    dir="ltr"
                    value={lpWhatsapp}
                    onChange={(e) => setLpWhatsapp(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">العنوان</label>
                <input
                  type="text"
                  maxLength={200}
                  value={lpAddress}
                  onChange={(e) => setLpAddress(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">مواعيد العمل</label>
                <input
                  type="text"
                  maxLength={160}
                  value={lpHours}
                  onChange={(e) => setLpHours(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">ملاحظات</label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={lpNotes}
                  onChange={(e) => setLpNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={lpEnabled}
                  onChange={(e) => setLpEnabled(e.target.checked)}
                  className="accent-[#0B57D0]"
                />
                استقبال طلبات الطباعة مفعّل
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
              <button
                type="button"
                onClick={() => setEditingProfile(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingLp}
                className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-60"
              >
                {savingLp ? 'جاري الحفظ...' : 'حفظ البيانات'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
