import React, {useEffect, useMemo, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {collection, getDocs, limit, query} from 'firebase/firestore';
import {
  Eye,
  GraduationCap,
  Search,
  ShieldCheck,
  Store,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  getGradeName,
  GRADES,
  type AdminMember,
  type StudentProfile,
} from '../types';
import {getViewAsDefaultRoute, type ViewAsTarget} from '../types/viewAs';

type ModalTab = 'teacher' | 'student' | 'librarian' | 'guest';

export const ViewAsModal: React.FC = () => {
  const {
    realIsFullAdmin,
    realUser,
    activeSubjectNames,
    viewAsModalOpen,
    setViewAsModalOpen,
    startViewAs,
  } = useApp();
  const navigate = useNavigate();

  const [tab, setTab] = useState<ModalTab>('teacher');
  const [loading, setLoading] = useState(false);
  const [adminsList, setAdminsList] = useState<AdminMember[]>([]);
  const [studentsList, setStudentsList] = useState<StudentProfile[]>([]);
  const [searchText, setSearchText] = useState('');

  // Virtual/new sandbox configs
  const [newTeacherName, setNewTeacherName] = useState('معلم تجريبي جديد');
  const [newTeacherSpecialty, setNewTeacherSpecialty] = useState('');
  const [newTeacherSubject, setNewTeacherSubject] = useState('all');
  const [newTeacherGrade, setNewTeacherGrade] = useState<number | 'all'>('all');

  const [newStudentName, setNewStudentName] = useState('طالب تجريبي جديد');
  const [newStudentGrade, setNewStudentGrade] = useState<number>(4);

  const [newLibName, setNewLibName] = useState('مكتبة تجريبية جديدة');

  useEffect(() => {
    if (!viewAsModalOpen || !realIsFullAdmin) return;
    let cancelled = false;
    setLoading(true);
    setSearchText('');

    Promise.all([
      getDocs(query(collection(db, 'admins'), limit(60))),
      getDocs(query(collection(db, 'students'), limit(200))),
    ])
      .then(([adminsSnap, studentsSnap]) => {
        if (cancelled) return;
        const admins = adminsSnap.docs.map((d) => ({
          ...(d.data() as AdminMember),
          uid: d.data().uid || d.id,
        }));
        const adminUids = new Set(admins.map((a) => a.uid));
        if (realUser?.uid) adminUids.add(realUser.uid);
        const adminEmails = new Set(admins.map((a) => (a.email || '').trim().toLowerCase()));
        adminEmails.add(BOOTSTRAP_ADMIN_EMAIL.toLowerCase());

        const students = studentsSnap.docs
          .map((d) => ({...(d.data() as StudentProfile), uid: d.data().uid || d.id}))
          .filter(
            (s) => !adminUids.has(s.uid) && !adminEmails.has((s.email || '').trim().toLowerCase()),
          )
          .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '', 'ar'));

        setAdminsList(admins);
        setStudentsList(students);
      })
      .catch((err) => {
        console.error('Failed to load accounts for ViewAsModal:', err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [viewAsModalOpen, realIsFullAdmin, realUser?.uid]);

  const teachers = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return adminsList
      .filter((m) => m.role === 'teacher')
      .filter((m) => !q || `${m.displayName} ${m.email} ${m.specialty || ''}`.toLowerCase().includes(q))
      .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '', 'ar'));
  }, [adminsList, searchText]);

  const librarians = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return adminsList
      .filter((m) => m.role === 'librarian')
      .filter((m) => !q || `${m.displayName} ${m.email}`.toLowerCase().includes(q))
      .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '', 'ar'));
  }, [adminsList, searchText]);

  const filteredStudents = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return studentsList.filter(
      (s) =>
        !q ||
        `${s.displayName} ${s.email} ${s.school || ''} ${s.phone || ''}`.toLowerCase().includes(q),
    );
  }, [studentsList, searchText]);

  if (!realIsFullAdmin || !viewAsModalOpen) return null;

  const launch = (target: ViewAsTarget) => {
    startViewAs(target);
    setViewAsModalOpen(false);
    navigate(getViewAsDefaultRoute(target));
  };

  const launchNewTeacher = () => {
    const name = newTeacherName.trim() || 'معلم تجريبي جديد';
    const member: AdminMember = {
      uid: 'sandbox_teacher_preview',
      email: 'new-teacher@preview.local',
      displayName: name,
      role: 'teacher',
      specialty: newTeacherSpecialty.trim() || (newTeacherSubject !== 'all' ? newTeacherSubject : 'تجريبي'),
      allowedSubjects: newTeacherSubject !== 'all' ? [newTeacherSubject] : [],
      allowedGrades: newTeacherGrade !== 'all' ? [newTeacherGrade] : [],
      isActive: true,
      requireApproval: false,
      canBroadcast: true,
      canLive: true,
      canDeleteOwn: true,
      createdAt: null,
    };
    launch({kind: 'new_teacher', uid: member.uid, member});
  };

  const launchNewStudent = () => {
    const name = newStudentName.trim() || 'طالب تجريبي جديد';
    const student: StudentProfile = {
      uid: 'sandbox_student_preview',
      displayName: name,
      email: 'new-student@preview.local',
      phone: '01000000000',
      gradeId: newStudentGrade,
      school: 'حساب محاكاة تجريبي',
      hideInLeaderboard: true,
      createdAt: null,
      updatedAt: null,
    };
    launch({kind: 'new_student', uid: student.uid, student});
  };

  const launchNewLibrarian = () => {
    const name = newLibName.trim() || 'مكتبة تجريبية جديدة';
    const member: AdminMember = {
      uid: 'sandbox_librarian_preview',
      email: 'new-library@preview.local',
      displayName: name,
      role: 'librarian',
      isActive: true,
      canDeleteOwn: true,
      createdAt: null,
    };
    launch({kind: 'new_librarian', uid: member.uid, member});
  };

  const tabs: Array<{id: ModalTab; label: string; icon: React.ReactNode}> = [
    {id: 'teacher', label: 'معلم', icon: <GraduationCap className="w-4 h-4" />},
    {id: 'student', label: 'طالب', icon: <Users className="w-4 h-4" />},
    {id: 'librarian', label: 'مكتبة', icon: <Store className="w-4 h-4" />},
    {id: 'guest', label: 'زائر', icon: <UserX className="w-4 h-4" />},
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="الدخول كدور أو حساب آخر"
      onClick={(e) => {
        if (e.target === e.currentTarget) setViewAsModalOpen(false);
      }}
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4 shrink-0">
          <div className="space-y-1">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Eye className="w-4.5 h-4.5 text-[#0B57D0]" />
              الدخول كـ (معاينة المنصة من منظور آخر)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              محاكاة كاملة للواجهة: الحساب الفعلي يعرض بياناته كاملة ويُرسل له إشعار فقط إذا أجريت تعديلًا، أما الدور الجديد أو الزائر فبدون أي حفظ.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setViewAsModalOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 shrink-0">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setSearchText('');
              }}
              className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-bold transition-colors cursor-pointer border-b-2 ${
                tab === t.id
                  ? 'border-[#0B57D0] text-[#0B57D0] dark:text-blue-400 bg-white dark:bg-slate-900'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {tab === 'guest' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center mx-auto">
                <UserX className="w-6 h-6 text-slate-700 dark:text-slate-300" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  تصفح المنصة كزائر بدون تسجيل دخول
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  ستظهر لك الصفحة الرئيسية والمكتبة والامتحانات والمطبعة تمامًا كما يراها أي زائر جديد غير مسجّل، بدون أي حفظ أو أثر.
                </p>
              </div>
              <button
                type="button"
                onClick={() => launch({kind: 'guest'})}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-5 py-2.5 text-xs font-bold text-white cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                بدء المعاينة كزائر
              </button>
            </div>
          )}

          {tab === 'teacher' && (
            <>
              <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/25 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-sky-900 dark:text-sky-200">
                  <UserPlus className="w-4 h-4" />
                  معلم جديد (محاكاة بدون أي حفظ)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={newTeacherName}
                    onChange={(e) => setNewTeacherName(e.target.value)}
                    placeholder="اسم المعلم التجريبي"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="text"
                    value={newTeacherSpecialty}
                    onChange={(e) => setNewTeacherSpecialty(e.target.value)}
                    placeholder="التخصص (اختياري)"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <select
                    value={newTeacherSubject}
                    onChange={(e) => setNewTeacherSubject(e.target.value)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="all">كل المواد</option>
                    {activeSubjectNames.map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))}
                  </select>
                  <select
                    value={String(newTeacherGrade)}
                    onChange={(e) =>
                      setNewTeacherGrade(e.target.value === 'all' ? 'all' : Number(e.target.value))
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="all">كل الصفوف</option>
                    {GRADES.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={launchNewTeacher}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 px-4 py-1.5 text-xs font-bold text-white cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  الدخول كمعلم جديد
                </button>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    معلم موجود فعليًا ({teachers.length})
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="ابحث باسم المعلم..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {loading ? (
                  <div className="py-6 text-center text-xs text-slate-500">جاري تحميل المعلمين...</div>
                ) : teachers.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500">لا يوجد معلمون مطابقون.</div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {teachers.map((m) => (
                      <div
                        key={m.uid}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {m.displayName}
                            {m.isActive === false && (
                              <span className="mr-2 rounded bg-amber-100 dark:bg-amber-950 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-300">
                                مجمّد
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {m.specialty ? `${m.specialty} · ` : ''}
                            {m.email}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => launch({kind: 'existing_teacher', uid: m.uid, member: m})}
                          className="rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-1.5 text-[11px] font-bold text-white shrink-0 cursor-pointer"
                        >
                          دخول كـ
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'student' && (
            <>
              <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/25 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-sky-900 dark:text-sky-200">
                  <UserPlus className="w-4 h-4" />
                  طالب جديد (محاكاة بدون أي حفظ)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={newStudentName}
                    onChange={(e) => setNewStudentName(e.target.value)}
                    placeholder="اسم الطالب التجريبي"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <select
                    value={newStudentGrade}
                    onChange={(e) => setNewStudentGrade(Number(e.target.value))}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    {GRADES.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={launchNewStudent}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 px-4 py-1.5 text-xs font-bold text-white cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  الدخول كطالب جديد
                </button>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    طالب موجود فعليًا ({filteredStudents.length})
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="ابحث بالاسم أو الهاتف..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {loading ? (
                  <div className="py-6 text-center text-xs text-slate-500">جاري تحميل الطلاب...</div>
                ) : filteredStudents.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500">لا يوجد طلاب مطابقون.</div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {filteredStudents.slice(0, 60).map((s) => (
                      <div
                        key={s.uid}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {s.displayName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {getGradeName(s.gradeId)}
                            {s.school ? ` · ${s.school}` : ''}
                            {s.phone ? ` · ${s.phone}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => launch({kind: 'existing_student', uid: s.uid, student: s})}
                          className="rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-1.5 text-[11px] font-bold text-white shrink-0 cursor-pointer"
                        >
                          دخول كـ
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'librarian' && (
            <>
              <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/25 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-extrabold text-sky-900 dark:text-sky-200">
                  <UserPlus className="w-4 h-4" />
                  مكتبة جديدة (محاكاة بدون أي حفظ)
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={newLibName}
                    onChange={(e) => setNewLibName(e.target.value)}
                    placeholder="اسم المكتبة التجريبية"
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={launchNewLibrarian}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 px-4 py-1.5 text-xs font-bold text-white shrink-0 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    الدخول كمكتبة جديدة
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    مكتبة موجودة فعليًا ({librarians.length})
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="ابحث باسم المكتبة..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {loading ? (
                  <div className="py-6 text-center text-xs text-slate-500">جاري تحميل المكتبات...</div>
                ) : librarians.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500">لا توجد مكتبات مطابقة.</div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {librarians.map((m) => (
                      <div
                        key={m.uid}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {m.displayName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">{m.email}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => launch({kind: 'existing_librarian', uid: m.uid, member: m})}
                          className="rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-1.5 text-[11px] font-bold text-white shrink-0 cursor-pointer"
                        >
                          دخول كـ
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
