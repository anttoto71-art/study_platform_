import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Link, useNavigate, useParams, useSearchParams} from 'react-router-dom';
import {Bookmark, BookmarkCheck, Check, Download, FileText, FolderOpen, Printer, QrCode, RefreshCw, Search, SlidersHorizontal, Trash2, WifiOff, X} from 'lucide-react';
import {collection, deleteDoc, doc, getDocs, limit, query, serverTimestamp, setDoc, where} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  getCategoryLabel,
  getGradeName,
  GRADES,
  isSupportedGrade,
  LIBRARY_CATEGORIES,
  type LibraryCategory,
  type LibraryItem,
} from '../types';
import {naturalCompareAr, normalizeArabicSearch} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {getBookmarks, setRecentFile, toggleBookmark} from '../utils/storage';
import {
  createBookmarkCollection,
  deleteBookmarkCollection,
  getBookmarkCollections,
  toggleItemInCollection,
  type BookmarkCollection,
} from '../utils/studyEnhancements';
import {
  cacheFileOffline,
  canAttemptOfflineCache,
  getCachedFileIdsSet,
  removeOfflineFile,
} from '../utils/offlineFiles';
import {ProtectedPdfModal} from '../components/ProtectedPdfModal';
import {QrShareModal} from '../components/QrShareModal';
import {matchesSubjectName, SubjectBar} from '../components/SubjectBar';
import {canStudentViewItem, useStudentEnrollments} from '../hooks/useStudentEnrollments';
import {deleteDriveContentFileViaServer, extractGoogleDriveFileId} from '../utils/googleDrive';

export const LibraryPage: React.FC = () => {
  const {category} = useParams<{category?: string}>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const {
    user,
    authReady,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isStaff,
    isViewAsSandbox,
    selectedGradeId,
    setSelectedGradeId,
    activeSubjectNames,
    selectedSubject,
    setSelectedSubject,
    publicStaff,
    loginWithGoogle,
    showToast,
  } = useApp();
  const {approvedTeacherUids} = useStudentEnrollments();

  const subjectParam = searchParams.get('subject');
  const activeSubject = subjectParam || selectedSubject || 'all';

  useEffect(() => {
    if (subjectParam && subjectParam !== selectedSubject) {
      setSelectedSubject(subjectParam);
    }
  }, [subjectParam, selectedSubject, setSelectedSubject]);

  const handleSelectSubject = (sub: string) => {
    setSelectedSubject(sub);
    const next = new URLSearchParams(searchParams);
    if (sub === 'all') next.delete('subject');
    else next.set('subject', sub);
    setSearchParams(next, {replace: true});
  };

  const navigateCategory = (catPath: string) => {
    const qs = activeSubject !== 'all' ? `?subject=${encodeURIComponent(activeSubject)}` : '';
    navigate(`${catPath}${qs}`);
  };

  const studentGradeId = !isStaff && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;

  const activeCategory: LibraryCategory | 'all' = LIBRARY_CATEGORIES.some((c) => c.id === category)
    ? (category as LibraryCategory)
    : 'all';

  const [items, setItems] = useState<LibraryItem[]>([]);
  const [viewedIds, setViewedIds] = useState<Set<string>>(new Set());
  const [allBookmarks, setAllBookmarks] = useState(() => getBookmarks());
  const [searchText, setSearchText] = useState('');
  const [showBookmarksOnly, setShowBookmarksOnly] = useState(false);
  const [showOfflineOnly, setShowOfflineOnly] = useState(false);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => getCachedFileIdsSet());
  const [cachingId, setCachingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeItem, setActiveItem] = useState<LibraryItem | null>(null);
  const [previewItem, setPreviewItem] = useState<LibraryItem | null>(null);
  const [qrItem, setQrItem] = useState<LibraryItem | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [myTeachersOnly, setMyTeachersOnly] = useState(false);
  const [collections, setCollections] = useState<BookmarkCollection[]>(() => getBookmarkCollections());
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const canDeleteItem = useCallback(
    (item: LibraryItem): boolean => {
      if (isFullAdmin) return true;
      if (!isTeacher || !user?.uid) return false;
      return item.createdBy === user.uid || (Boolean(item.teacherUid) && item.teacherUid === user.uid);
    },
    [isFullAdmin, isTeacher, user?.uid],
  );

  const handleDeleteItem = async (item: LibraryItem) => {
    if (!canDeleteItem(item)) return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): الحذف معطّل لحماية البيانات.', 'info');
      return;
    }
    setDeletingId(item.id);
    const driveId = item.driveFileId || extractGoogleDriveFileId(item.fileUrl);
    const sharedByOther = Boolean(
      driveId &&
        items.some(
          (other) =>
            other.id !== item.id && (other.driveFileId || extractGoogleDriveFileId(other.fileUrl)) === driveId,
        ),
    );
    let driveDeleted = false;
    try {
      if (driveId && !sharedByOther && user) {
        try {
          const idToken = await user.getIdToken();
          const driveRes = await deleteDriveContentFileViaServer({
            idToken,
            fileId: driveId,
            docCollection: 'libraryItems',
            docId: item.id,
          });
          driveDeleted = Boolean(driveRes.deleted);
        } catch {
          // Best-effort Drive cleanup: still allow removing the Firestore record
        }
      }
      await deleteDoc(doc(db, 'libraryItems', item.id));
      void removeOfflineFile(item.id).catch(() => {});
      setOfflineIds((prev) => {
        if (!prev.has(item.id)) return prev;
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setConfirmDeleteId(null);
      showToast(driveDeleted ? 'تم حذف الملف ونسخته من Google Drive' : 'تم حذف الملف', 'info');
    } catch {
      showToast('تعذر حذف الملف.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const availableTeachers = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of publicStaff) {
      if (s.role === 'teacher' && s.isActive && s.displayName.trim()) {
        map.set(s.displayName.trim(), s.displayName.trim());
      }
    }
    for (const it of items) {
      const name = (it.teacherName || '').trim();
      if (name && !map.has(name)) {
        map.set(name, name);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [publicStaff, items]);

  const bookmarks = useMemo(() => {
    if (studentGradeId !== null) return allBookmarks.filter((b) => b.gradeId === studentGradeId);
    return allBookmarks;
  }, [allBookmarks, studentGradeId]);

  useSEO({
    title: activeCategory === 'all' ? 'المناهج والملازم' : getCategoryLabel(activeCategory),
    description: 'تصفح الكتب المدرسية والكتب الخارجية والملازم والملخصات المرتّبة حسب الصف الدراسي مع بحث عربي ذكي وعارض محمي.',
    path: activeCategory === 'all' ? '/library' : `/library/${activeCategory}`,
    schema: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: activeCategory === 'all' ? 'المناهج والملازم — منصة المذاكرة' : getCategoryLabel(activeCategory),
      inLanguage: 'ar',
    },
  });

  useEffect(() => {
    if (studentGradeId !== null) {
      setGradeFilter(studentGradeId);
    }
  }, [studentGradeId]);

  const loadLibraryItems = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    else setLoading(true);
    try {
      const q =
        studentGradeId !== null
          ? query(collection(db, 'libraryItems'), where('gradeId', '==', studentGradeId), limit(200))
          : query(collection(db, 'libraryItems'), limit(200));
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)}));
      setItems(list);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [studentGradeId]);

  useEffect(() => {
    if (!authReady) return;
    void loadLibraryItems(false);
  }, [authReady, loadLibraryItems]);

  const userUid = user?.uid ?? null;
  useEffect(() => {
    if (!userUid) {
      setViewedIds(new Set());
      return;
    }
    let cancelled = false;
    void getDocs(query(collection(db, 'fileViews'), where('uid', '==', userUid), limit(200)))
      .then((snap) => {
        if (!cancelled) setViewedIds(new Set(snap.docs.map((d) => String(d.data().itemId))));
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      cancelled = true;
    };
  }, [userUid]);

  const bookmarkSet = useMemo(() => new Set(bookmarks.map((b) => b.id)), [bookmarks]);

  const filtered = useMemo(() => {
    const q = normalizeArabicSearch(searchText);
    return items
      .filter((it) => {
        if (!canStudentViewItem(it, approvedTeacherUids, isStaff)) return false;
        if (myTeachersOnly) {
          const matchesTeacher =
            (it.teacherUid && approvedTeacherUids.has(it.teacherUid)) ||
            (it.createdBy && approvedTeacherUids.has(it.createdBy));
          if (!matchesTeacher) return false;
        }
        if (activeCategory !== 'all' && it.category !== activeCategory) return false;
        if (activeSubject !== 'all' && !matchesSubjectName(it.subject, activeSubject)) return false;
        if (studentGradeId !== null && it.gradeId !== studentGradeId) return false;
        if (studentGradeId === null && gradeFilter !== 'all' && it.gradeId !== gradeFilter) return false;
        if (teacherFilter !== 'all' && (it.teacherName || '').trim() !== teacherFilter) return false;
        if (showBookmarksOnly && !bookmarkSet.has(it.id)) return false;
        if (activeCollectionId) {
          const col = collections.find((c) => c.id === activeCollectionId);
          if (!col || !col.itemIds.includes(it.id)) return false;
        }
        if (showOfflineOnly && !offlineIds.has(it.id)) return false;
        if (q) {
          const hay = normalizeArabicSearch(`${it.title} ${it.folder} ${it.subject} ${it.teacherName || ''} ${it.description || ''}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const fCmp = naturalCompareAr(a.folder, b.folder);
        if (fCmp !== 0) return fCmp;
        if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex;
        return naturalCompareAr(a.title, b.title);
      });
  }, [items, activeCategory, activeSubject, studentGradeId, gradeFilter, teacherFilter, myTeachersOnly, approvedTeacherUids, isStaff, searchText, showBookmarksOnly, activeCollectionId, collections, showOfflineOnly, offlineIds, bookmarkSet]);

  // Group filtered items by folder
  const grouped = useMemo(() => {
    const map = new Map<string, LibraryItem[]>();
    for (const it of filtered) {
      const key = it.folder || 'ملفات عامة';
      const arr = map.get(key) ?? [];
      arr.push(it);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const openFile = async (item: LibraryItem) => {
    if (!user) {
      setPreviewItem(item);
      return;
    }
    setActiveItem(item);
    setRecentFile({
      id: item.id,
      title: item.title,
      category: item.category,
      gradeId: item.gradeId,
    });
    if (user?.emailVerified) {
      setViewedIds((prev) => new Set(prev).add(item.id));
      try {
        const viewId = makeSafeId(`${user.uid}_${item.id}`);
        await setDoc(doc(db, 'fileViews', viewId), {
          uid: user.uid,
          itemId: item.id,
          itemTitle: item.title.slice(0, 180),
          category: item.category,
          gradeId: item.gradeId,
          viewedAt: serverTimestamp(),
        });
      } catch {
        // non-blocking view marker
      }
    }
  };

  const handleToggleBookmark = (item: LibraryItem) => {
    const next = toggleBookmark({
      id: item.id,
      title: item.title,
      category: item.category,
      gradeId: item.gradeId,
      subject: item.subject,
    });
    setAllBookmarks(next);
    showToast(next.some((b) => b.id === item.id) ? 'تم حفظ الملف في المفضلة المحلية' : 'تمت إزالة الملف من المفضلة', 'info');
  };

  const handleToggleOfflineCache = async (item: LibraryItem) => {
    if (cachingId) return;
    if (offlineIds.has(item.id)) {
      await removeOfflineFile(item.id, item.fileUrl);
      setOfflineIds(getCachedFileIdsSet());
      showToast('تمت إزالة النسخة المحفوظة بدون إنترنت', 'info');
      return;
    }
    setCachingId(item.id);
    const res = await cacheFileOffline({id: item.id, url: item.fileUrl, title: item.title});
    setCachingId(null);
    if (res.ok) {
      setOfflineIds(getCachedFileIdsSet());
      showToast('تم حفظ الملف للقراءة بدون إنترنت بنجاح', 'success');
    } else if (res.reason === 'external_drive') {
      showToast('روابط Google Drive تحتاج اتصالًا بالإنترنت للمعاينة.', 'info');
    } else if (res.reason === 'cors') {
      showToast('المصدر الخارجي يمنع التخزين المباشر بدون إنترنت.', 'info');
    } else {
      showToast('تعذر حفظ الملف بدون إنترنت حاليًا.', 'error');
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-8">
      <div className="space-y-1.5 sm:space-y-2">
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
          المناهج والملازم{activeSubject !== 'all' ? ` — ${activeSubject}` : ''}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          الكتب والملازم والملخصات مرتّبة طبيعيًا حسب المادة والمجلدات والصف الدراسي. لا تُحمَّل الملفات إلا عند فتحها لتوفير الإنترنت.
        </p>
      </div>

      {/* Subject Separation Bar */}
      <SubjectBar
        subjects={activeSubjectNames}
        selectedSubject={activeSubject}
        onSelect={handleSelectSubject}
        label="اختر المادة الدراسية:"
      />

      {/* Arabic Smart Search + Mobile Filter Trigger */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 w-full sm:flex-1 sm:min-w-[240px] min-w-0 max-w-2xl">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="ابحث باسم الملف أو المادة أو المجلد..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-10 pl-4 py-2.5 min-h-[44px] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowBookmarksOnly((v) => !v)}
            title="عرض الملفات المحفوظة في المفضلة"
            aria-pressed={showBookmarksOnly}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 min-h-[44px] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              showBookmarksOnly
                ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-700'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-[#0B57D0]'
            }`}
          >
            {showBookmarksOnly ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
            <span className="hidden sm:inline">المحفوظة</span>
            <span className="font-mono tabular-nums">{bookmarks.length}</span>
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadLibraryItems(true)}
            title="تحديث قائمة الملفات"
            aria-label="تحديث قائمة الملفات"
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:border-[#0B57D0] disabled:opacity-50 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          {(() => {
            const activeCount =
              (activeCategory !== 'all' ? 1 : 0) +
              (studentGradeId === null && gradeFilter !== 'all' ? 1 : 0) +
              (teacherFilter !== 'all' ? 1 : 0) +
              (myTeachersOnly ? 1 : 0) +
              (showBookmarksOnly ? 1 : 0) +
              (showOfflineOnly ? 1 : 0);
            return (
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((v) => !v)}
                aria-expanded={mobileFiltersOpen}
                className={`lg:hidden inline-flex items-center gap-1.5 rounded-xl border px-3.5 min-h-[44px] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  activeCount > 0 || mobileFiltersOpen
                    ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-700'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>تصفية</span>
                {activeCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B57D0] px-1 text-[10px] font-bold font-mono tabular-nums text-white">
                    {activeCount}
                  </span>
                )}
              </button>
            );
          })()}
        </div>
        {user && filtered.length > 0 && (() => {
          const doneCount = filtered.filter((it) => viewedIds.has(it.id)).length;
          const pct = Math.round((doneCount / filtered.length) * 100);
          return (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 w-full sm:w-auto sm:min-w-[210px] space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span>نسبة الإنجاز{activeSubject !== 'all' ? ` (${activeSubject})` : ''}</span>
                <span className="font-mono text-[#0B57D0] dark:text-blue-400 tabular-nums">
                  {doneCount}/{filtered.length} ({pct}%)
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{width: `${pct}%`}}
                />
              </div>
            </div>
          );
        })()}
      </div>

      {/* Category & Secondary Filters (Always visible on desktop, clean expandable drawer on mobile) */}
      <div
        className={`${
          mobileFiltersOpen ? 'flex' : 'hidden lg:flex'
        } flex-col lg:flex-row lg:flex-wrap lg:items-center lg:justify-between gap-3.5 rounded-xl lg:rounded-none border border-slate-200 dark:border-slate-800 lg:border-0 lg:border-b bg-white dark:bg-slate-900 lg:bg-transparent p-4 lg:p-0 lg:pb-4`}
      >
        <div className="flex items-center justify-between lg:hidden pb-2 border-b border-slate-100 dark:border-slate-800">
          <span className="text-sm font-bold text-slate-900 dark:text-white">خيارات التصفية</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                navigateCategory('/library');
                if (studentGradeId === null) setGradeFilter('all');
                setTeacherFilter('all');
                setMyTeachersOnly(false);
                setShowBookmarksOnly(false);
                setShowOfflineOnly(false);
              }}
              className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 cursor-pointer"
            >
              مسح الكل
            </button>
            <button
              type="button"
              onClick={() => setMobileFiltersOpen(false)}
              aria-label="إغلاق التصفية"
              className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 rounded-xl overflow-x-auto no-scrollbar max-w-full">
          <button
            onClick={() => navigateCategory('/library')}
            className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeCategory === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            الكل
          </button>
          {LIBRARY_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              onClick={() => navigateCategory(`/library/${cat.id}`)}
              className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                activeCategory === cat.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {studentGradeId !== null ? (
            <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
              محتوى {getGradeName(studentGradeId)}
            </span>
          ) : (
            <select
              value={gradeFilter}
              onChange={(e) => {
                const v = e.target.value === 'all' ? 'all' : Number(e.target.value);
                setGradeFilter(v);
                if (typeof v === 'number') setSelectedGradeId(v);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
            >
              <option value="all">كل الصفوف ({selectedGradeId ? 'الافتراضي الكل' : ''})</option>
              {GRADES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}

          {!isStaff && approvedTeacherUids.size > 0 && (
            <button
              type="button"
              onClick={() => setMyTeachersOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                myTeachersOnly
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-700'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
              }`}
            >
              من معلميني فقط ({approvedTeacherUids.size})
            </button>
          )}

          {availableTeachers.length > 0 && (
            <select
              value={teacherFilter}
              onChange={(e) => setTeacherFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
              aria-label="تصفية حسب المعلم"
            >
              <option value="all">كل المعلمين</option>
              {availableTeachers.map((name) => (
                <option key={name} value={name}>
                  أ/ {name}
                </option>
              ))}
            </select>
          )}

          <button
            onClick={() => setShowBookmarksOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showBookmarksOnly
                ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            المحفوظة ({bookmarks.length})
          </button>

          <button
            onClick={() => setShowOfflineOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showOfflineOnly
                ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            <WifiOff className="w-3.5 h-3.5" />
            بدون نت ({offlineIds.size})
          </button>
        </div>
      </div>

      {/* Custom Bookmark Collections Bar */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-slate-600 dark:text-slate-400">قوائمي الدراسية:</span>
        <button
          type="button"
          onClick={() => setActiveCollectionId(null)}
          className={`rounded-lg border px-2.5 py-1 font-semibold cursor-pointer ${
            activeCollectionId === null
              ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          الكل
        </button>
        {collections.map((col) => (
          <div key={col.id} className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
            <button
              type="button"
              onClick={() => setActiveCollectionId(activeCollectionId === col.id ? null : col.id)}
              className={`px-2.5 py-1 font-semibold cursor-pointer ${
                activeCollectionId === col.id
                  ? 'bg-[#0B57D0] text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {col.name} ({col.itemIds.length})
            </button>
            <button
              type="button"
              title="حذف القائمة"
              onClick={() => {
                const next = deleteBookmarkCollection(col.id);
                setCollections(next);
                if (activeCollectionId === col.id) setActiveCollectionId(null);
              }}
              className="px-1.5 py-1 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
            >
              ×
            </button>
          </div>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!newCollectionName.trim()) return;
            const next = createBookmarkCollection(newCollectionName);
            setCollections(next);
            setNewCollectionName('');
            showToast('تم إنشاء القائمة الدراسية', 'success');
          }}
          className="inline-flex items-center gap-1"
        >
          <input
            type="text"
            value={newCollectionName}
            onChange={(e) => setNewCollectionName(e.target.value)}
            placeholder="قائمة جديدة (مثلاً: ليلة الامتحان)"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] w-44"
          />
          <button
            type="submit"
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            + إنشاء
          </button>
        </form>
      </div>

      {/* Listing */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({length: 6}).map((_, i) => (
            <div key={i} className="h-32 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ))}
        </div>
      ) : grouped.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-12 text-center space-y-3">
          <FileText className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد ملفات مطابقة حاليًا</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {studentGradeId !== null
              ? `لا توجد ملفات منشورة حاليًا لـ ${getGradeName(studentGradeId)} في هذا القسم أو البحث.`
              : 'جرّب تغيير الصف الدراسي أو إزالة كلمات البحث. يمكن للإدارة رفع ملفات جديدة أو تحميل محتوى تجريبي من لوحة الإدارة.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {activeSubject !== 'all' && (
              <button
                onClick={() => handleSelectSubject('all')}
                className="mt-2 min-h-[40px] rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                عرض كل المواد
              </button>
            )}
            {studentGradeId === null && gradeFilter !== 'all' && (
              <button
                onClick={() => setGradeFilter('all')}
                className="mt-2 min-h-[40px] rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                عرض كل الصفوف الدراسية
              </button>
            )}
            {teacherFilter !== 'all' && (
              <button
                onClick={() => setTeacherFilter('all')}
                className="mt-2 min-h-[40px] rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                عرض كل المعلمين
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-8">
          {grouped.map(([folderName, folderItems]) => (
            <section key={folderName} className="space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-200 min-w-0">
                <FolderOpen className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                <span className="truncate">{folderName}</span>
                <span className="text-xs font-normal text-slate-500 tabular-nums shrink-0">· {folderItems.length} ملف</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {folderItems.map((item) => {
                  const isViewed = viewedIds.has(item.id);
                  const isSaved = bookmarkSet.has(item.id);
                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0 hover:border-[#0B57D0] transition-colors"
                    >
                      <div className="space-y-2 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                          <span className="min-w-0 break-words">
                            {getCategoryLabel(item.category)} · {item.subject}
                          </span>
                          {isViewed && (
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                              <Check className="w-3.5 h-3.5" />
                              شُوهد
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => void openFile(item)}
                          className="block w-full min-w-0 text-right text-base font-bold text-slate-900 dark:text-white hover:text-[#0B57D0] dark:hover:text-blue-400 transition-colors cursor-pointer leading-snug break-words"
                        >
                          {item.title}
                        </button>
                        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {getGradeName(item.gradeId)} · {item.pagesCount} صفحة{item.fileSizeMb ? ` · ${item.fileSizeMb} MB` : ''}
                        </div>
                        {item.teacherName && (
                          <div className="inline-flex items-center gap-1 rounded bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 text-[11px] font-semibold text-[#0B57D0] dark:text-blue-300 max-w-full truncate">
                            أ/ {item.teacherName}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => void openFile(item)}
                            className="min-h-[38px] rounded-xl sm:rounded-lg bg-[#0B57D0] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0] transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {user ? 'فتح الملف' : 'معاينة'}
                          </button>
                          <Link
                            to={`/print?${new URLSearchParams({
                              fileUrl: item.fileUrl,
                              fileName: item.title,
                              ...(item.pagesCount > 0 ? {pages: String(item.pagesCount)} : {}),
                            }).toString()}`}
                            className="inline-flex h-[38px] w-[38px] items-center justify-center rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:border-[#0B57D0] transition-colors shrink-0"
                            title="اطبع هذه الملزمة مباشرةً"
                            aria-label="اطبع هذه الملزمة مباشرةً"
                          >
                            <Printer className="w-4 h-4" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => setQrItem(item)}
                            className="inline-flex h-[38px] w-[38px] items-center justify-center rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:border-[#0B57D0] transition-colors shrink-0 cursor-pointer"
                            title="مشاركة الملف بـ QR Code"
                            aria-label={`مشاركة ${item.title} برمز QR`}
                          >
                            <QrCode className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {canAttemptOfflineCache(item.fileUrl) && (
                            <button
                              type="button"
                              disabled={cachingId === item.id}
                              onClick={() => void handleToggleOfflineCache(item)}
                              className={`inline-flex min-h-[36px] items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                                offlineIds.has(item.id)
                                  ? 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                                  : 'text-slate-500 dark:text-slate-400 hover:text-[#0B57D0] hover:bg-slate-50 dark:hover:bg-slate-800'
                              }`}
                              title={offlineIds.has(item.id) ? 'متاح بدون نت — اضغط للإزالة' : 'حفظ للفتح بدون إنترنت'}
                            >
                              {offlineIds.has(item.id) ? <WifiOff className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
                              <span>{cachingId === item.id ? '...' : offlineIds.has(item.id) ? 'بدون نت' : 'تنزيل'}</span>
                            </button>
                          )}
                          <button
                            onClick={() => handleToggleBookmark(item)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer px-2.5 py-1 whitespace-nowrap"
                            aria-label="حفظ في المفضلة"
                          >
                            {isSaved ? <BookmarkCheck className="w-4 h-4 text-[#0B57D0]" /> : <Bookmark className="w-4 h-4" />}
                            {isSaved ? 'محفوظ' : 'حفظ'}
                          </button>
                          {collections.length > 0 && (
                            <select
                              value=""
                              onChange={(e) => {
                                const cid = e.target.value;
                                if (!cid) return;
                                const next = toggleItemInCollection(cid, item.id);
                                setCollections(next);
                                const targetCol = next.find((c) => c.id === cid);
                                if (targetCol) {
                                  const added = targetCol.itemIds.includes(item.id);
                                  showToast(
                                    added
                                      ? `أُضيف إلى قائمة «${targetCol.name}»`
                                      : `أُزيل من قائمة «${targetCol.name}»`,
                                    'info',
                                  );
                                }
                              }}
                              aria-label="إضافة لقائمة"
                              className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 max-w-[125px]"
                            >
                              <option value="">+ قائمة</option>
                              {collections.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.itemIds.includes(item.id) ? '✓ ' : ''}{c.name}
                                </option>
                              ))}
                            </select>
                          )}
                          {canDeleteItem(item) && (
                            confirmDeleteId === item.id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={deletingId === item.id}
                                  onClick={() => void handleDeleteItem(item)}
                                  className="min-h-[32px] rounded-lg bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-700 cursor-pointer disabled:opacity-50"
                                >
                                  {deletingId === item.id ? '...' : 'تأكيد'}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === item.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-[32px] rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer disabled:opacity-50"
                                >
                                  إلغاء
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.id)}
                                title="حذف الملف"
                                aria-label={`حذف ${item.title}`}
                                className="inline-flex h-[36px] w-[36px] items-center justify-center rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Helpful footer link to exams */}
      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between border-t border-slate-200 dark:border-slate-800 pt-5">
        <span>جاهز تختبر نفسك؟</span>
        <Link
          to={activeSubject !== 'all' ? `/exams?subject=${encodeURIComponent(activeSubject)}` : '/exams'}
          className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
        >
          الانتقال إلى الامتحانات الإلكترونية
        </Link>
      </div>

      {activeItem && (
        <ProtectedPdfModal
          item={activeItem}
          isBookmarked={bookmarkSet.has(activeItem.id)}
          onToggleBookmark={() => handleToggleBookmark(activeItem)}
          onClose={() => setActiveItem(null)}
        />
      )}

      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="library-preview-title"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {getCategoryLabel(previewItem.category)} · {previewItem.subject} · {getGradeName(previewItem.gradeId)}
                </div>
                <h2
                  id="library-preview-title"
                  className="text-lg font-extrabold text-slate-900 dark:text-white leading-snug break-words"
                >
                  {previewItem.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="إغلاق المعاينة"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 text-xs">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">المجلد</dt>
                <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white break-words">
                  {previewItem.folder || 'ملفات عامة'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">عدد الصفحات</dt>
                <dd className="mt-0.5 font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
                  {previewItem.pagesCount > 0 ? `${previewItem.pagesCount} صفحة` : 'غير محدد'}
                  {previewItem.fileSizeMb ? ` · ${previewItem.fileSizeMb} MB` : ''}
                </dd>
              </div>
              {previewItem.teacherName && (
                <div className="col-span-2">
                  <dt className="text-slate-500 dark:text-slate-400">إعداد المعلم</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    أ/ {previewItem.teacherName}
                  </dd>
                </div>
              )}
            </dl>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">وصف الملف</div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                {previewItem.description?.trim()
                  ? previewItem.description
                  : 'ملف دراسي منظم وجاهز للمذاكرة والطباعة. سجّل الدخول بحساب Google لفتحه داخل العارض المحمي أو حفظه بدون إنترنت.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                إغلاق
              </button>
              <Link
                to={`/print?${new URLSearchParams({
                  fileUrl: previewItem.fileUrl,
                  fileName: previewItem.title,
                  ...(previewItem.pagesCount > 0 ? {pages: String(previewItem.pagesCount)} : {}),
                }).toString()}`}
                onClick={() => setPreviewItem(null)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:border-[#0B57D0] transition-colors whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                فتح للطباعة
              </Link>
              <button
                type="button"
                onClick={() => {
                  setPreviewItem(null);
                  void loginWithGoogle();
                }}
                className="min-h-[40px] rounded-xl bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] transition-colors cursor-pointer whitespace-nowrap"
              >
                سجّل الدخول للتحميل والحفظ بدون إنترنت
              </button>
            </div>
          </div>
        </div>
      )}
      {qrItem && (
        <QrShareModal
          title={qrItem.title}
          subtitle={`${getCategoryLabel(qrItem.category)} · ${qrItem.subject} · ${getGradeName(qrItem.gradeId)}`}
          url={`${window.location.origin}/print?${new URLSearchParams({
            fileUrl: qrItem.fileUrl,
            fileName: qrItem.title,
            ...(qrItem.pagesCount > 0 ? {pages: String(qrItem.pagesCount)} : {}),
          }).toString()}`}
          onClose={() => setQrItem(null)}
        />
      )}
    </main>
  );
};
