import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CloudUpload,
  Eye,
  FileText,
  FolderOpen,
  ImagePlus,
  LayoutGrid,
  List,
  Loader2,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Printer,
  Save,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {db, getDriveAccessToken} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  ADMIN_ROLE_LABELS,
  DEFAULT_LIBRARY_PRICING,
  PRINT_STATUS_LABELS,
  PRODUCT_STOCK_LABELS,
  getGradeName,
  type AdminRole,
  type LibraryChatThread,
  type LibraryItem,
  type LibraryPricing,
  type LibraryProduct,
  type LibraryProductImage,
  type LibraryProfileDoc,
  type LibraryProfileImage,
  type PrintOrder,
  type PrintOrderFile,
  type PrintOrderFileItem,
  type PrintOrderStatus,
  type ProductStockStatus,
} from '../../types';
import {formatArabicDate, normalizeArabicSearch} from '../../utils/arabic';
import {triggerPushForPrintOrder} from '../../utils/browserNotifications';
import {compressImageToDataUrl} from '../../utils/imageCompress';
import {buildResolvedLibraries, doesProductBelongToLibrary} from '../../utils/libraries';
import {
  deletePrintDriveFileViaServer,
  getDrivePreviewUrl,
  getLibraryPrintDrivePath,
  trashDriveFile,
  uploadFileToDrive,
} from '../../utils/googleDrive';
import {
  buildLibraryChatThreadId,
  dispatchOpenLibraryChat,
  formatFileSize,
  getFileTypeLabel,
  getOrderFileDocId,
  getOrderFiles,
} from '../../utils/printFiles';
import {AdminLibraryChatsPanel} from './AdminLibraryChatsPanel';
import {SuggestionsPanel, type SuggestionItem} from '../../components/SuggestionsPanel';

interface Props {
  canEdit: boolean;
  actorUid: string;
  actorName: string;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

type InnerTab = 'orders' | 'products' | 'messages' | 'info';

function getStatusBadgeClass(status: PrintOrderStatus): string {
  switch (status) {
    case 'ready':
      return 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
    case 'received':
      return 'bg-blue-100 text-[#0B57D0] border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800';
    case 'delivered':
      return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    case 'cancelled':
      return 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900';
    default:
      return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900';
  }
}

const VALID_INNER_TABS: InnerTab[] = ['orders', 'products', 'messages', 'info'];

type UrgencyFilter = 'all' | 'today' | 'soon2h' | 'overdue';

const DEFAULT_QUICK_REPLIES = [
  'تم الاستلام وجاري التنفيذ',
  'الطلب جاهز للاستلام الآن',
  'يرجى التواصل لتأكيد المواصفات',
  'تم تأجيل الموعد قليلًا',
];

function sanitizePricing(p?: Partial<LibraryPricing> | null): LibraryPricing {
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
  };
  return {
    bwSingle: num(p?.bwSingle, DEFAULT_LIBRARY_PRICING.bwSingle, 0, 1000),
    bwDouble: num(p?.bwDouble, DEFAULT_LIBRARY_PRICING.bwDouble, 0, 1000),
    colorSingle: num(p?.colorSingle, DEFAULT_LIBRARY_PRICING.colorSingle, 0, 1000),
    colorDouble: num(p?.colorDouble, DEFAULT_LIBRARY_PRICING.colorDouble, 0, 1000),
    a3Multiplier: num(p?.a3Multiplier, DEFAULT_LIBRARY_PRICING.a3Multiplier, 0.1, 10),
    a5Multiplier: num(p?.a5Multiplier, DEFAULT_LIBRARY_PRICING.a5Multiplier, 0.1, 10),
  };
}

function getStockBadgeClass(status: ProductStockStatus): string {
  switch (status) {
    case 'in_stock':
      return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300';
    case 'low_stock':
      return 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
    default:
      return 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300';
  }
}

export const AdminPrintTab: React.FC<Props> = ({canEdit, actorUid, actorName, onAudit, showToast}) => {
  const {
    user,
    libraryInfo,
    libraryLogoUrl,
    publicStaff,
    isFullAdmin,
    connectGoogleDrive,
  } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section') as InnerTab | null;
  const innerTab: InnerTab =
    sectionParam && VALID_INNER_TABS.includes(sectionParam)
      ? sectionParam
      : 'orders';

  const setInnerTab = useCallback(
    (next: InnerTab) => {
      const sp = new URLSearchParams(searchParams);
      if (next === 'orders') sp.delete('section');
      else sp.set('section', next);
      setSearchParams(sp, {replace: true});
    },
    [searchParams, setSearchParams],
  );

  // Per-library profiles state
  const [libraryProfiles, setLibraryProfiles] = useState<LibraryProfileDoc[]>([]);
  const [libraryImages, setLibraryImages] = useState<Record<string, string>>({});

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'libraryProfiles'), limit(100)),
      (snap) => setLibraryProfiles(snap.docs.map((d) => d.data() as LibraryProfileDoc)),
      () => {},
    );
    return unsub;
  }, []);

  useEffect(() => {
    let active = true;
    const toFetch = libraryProfiles.filter((lp) => lp.hasImage && !libraryImages[lp.libraryUid]);
    if (toFetch.length === 0) return;
    void Promise.all(
      toFetch.map(async (lp) => {
        try {
          const snap = await getDoc(doc(db, 'libraryProfileImages', lp.libraryUid));
          if (snap.exists() && active) {
            const data = snap.data() as LibraryProfileImage;
            if (data.dataUrl) {
              setLibraryImages((prev) =>
                prev[lp.libraryUid] ? prev : {...prev, [lp.libraryUid]: data.dataUrl},
              );
            }
          }
        } catch {
          // Non-blocking logo fetch
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [libraryProfiles, libraryImages]);

  const allLibraries = useMemo(
    () =>
      buildResolvedLibraries({
        publicStaff,
        libraryProfiles,
        libraryImages,
        fallbackInfo: libraryInfo,
        fallbackLogoUrl: libraryLogoUrl,
      }),
    [publicStaff, libraryProfiles, libraryImages, libraryInfo, libraryLogoUrl],
  );

  const [selectedLibUid, setSelectedLibUid] = useState<string>(() => (isFullAdmin ? 'main' : actorUid));

  useEffect(() => {
    if (!isFullAdmin) {
      setSelectedLibUid(actorUid);
      return;
    }
    if (!allLibraries.some((l) => l.uid === selectedLibUid) && allLibraries[0]) {
      setSelectedLibUid(allLibraries[0].uid);
    }
  }, [isFullAdmin, actorUid, allLibraries, selectedLibUid]);

  const activeLibrary = useMemo(() => {
    const found = allLibraries.find((l) => l.uid === selectedLibUid);
    if (found) return found;
    return {
      uid: isFullAdmin ? 'main' : actorUid,
      name: isFullAdmin ? libraryInfo.libraryName : actorName || 'المكتبة',
      phone: isFullAdmin ? libraryInfo.phone : '',
      whatsapp: isFullAdmin ? libraryInfo.whatsapp || '' : '',
      address: isFullAdmin ? libraryInfo.address || '' : '',
      workingHours: isFullAdmin ? libraryInfo.workingHours || '' : '',
      printEnabled: isFullAdmin ? libraryInfo.printEnabled : true,
      notes: isFullAdmin ? libraryInfo.notes || '' : '',
      photoURL: isFullAdmin ? libraryLogoUrl : '',
      pricing: isFullAdmin ? libraryInfo.pricing : undefined,
      quickReplies: isFullAdmin ? libraryInfo.quickReplies : undefined,
      isMain: isFullAdmin,
      hasProfileDoc: false,
    };
  }, [allLibraries, selectedLibUid, isFullAdmin, actorUid, actorName, libraryInfo, libraryLogoUrl]);

  // Library Info form state synced to activeLibrary
  const [libName, setLibName] = useState(activeLibrary.name);
  const [libPhone, setLibPhone] = useState(activeLibrary.phone);
  const [libAddress, setLibAddress] = useState(activeLibrary.address);
  const [libHours, setLibHours] = useState(activeLibrary.workingHours);
  const [libPrintEnabled, setLibPrintEnabled] = useState(activeLibrary.printEnabled);
  const [libNotes, setLibNotes] = useState(activeLibrary.notes);
  const [libPricing, setLibPricing] = useState<LibraryPricing>(() => sanitizePricing(activeLibrary.pricing));
  const [libQuickRepliesText, setLibQuickRepliesText] = useState<string>(() =>
    (activeLibrary.quickReplies?.length ? activeLibrary.quickReplies : DEFAULT_QUICK_REPLIES).join('\n'),
  );
  const [libLogoDraft, setLibLogoDraft] = useState<string>(activeLibrary.photoURL);
  const [libLogoDirty, setLibLogoDirty] = useState(false);
  const [compressingLogo, setCompressingLogo] = useState(false);
  const [savingInfo, setSavingInfo] = useState(false);

  useEffect(() => {
    setLibName(activeLibrary.name);
    setLibPhone(activeLibrary.phone);
    setLibAddress(activeLibrary.address);
    setLibHours(activeLibrary.workingHours);
    setLibPrintEnabled(activeLibrary.printEnabled);
    setLibNotes(activeLibrary.notes);
    setLibPricing(sanitizePricing(activeLibrary.pricing));
    setLibQuickRepliesText(
      (activeLibrary.quickReplies?.length ? activeLibrary.quickReplies : DEFAULT_QUICK_REPLIES).join('\n'),
    );
    setLibLogoDirty(false);
    setLibLogoDraft(activeLibrary.photoURL);
  }, [activeLibrary.uid, activeLibrary.name, activeLibrary.phone, activeLibrary.address, activeLibrary.workingHours, activeLibrary.printEnabled, activeLibrary.notes, activeLibrary.photoURL, activeLibrary.pricing, activeLibrary.quickReplies]);

  const handleSelectLibraryLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCompressingLogo(true);
    try {
      const compressed = await compressImageToDataUrl(file);
      setLibLogoDraft(compressed.dataUrl);
      setLibLogoDirty(true);
      showToast('تم تجهيز الصورة. اضغط «حفظ ونشر بيانات المكتبة» لاعتمادها.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر قراءة الصورة.', 'error');
    } finally {
      setCompressingLogo(false);
    }
  };

  // Products state
  const [products, setProducts] = useState<LibraryProduct[]>([]);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [prodTitle, setProdTitle] = useState('');
  const [prodCategory, setProdCategory] = useState('ملازم ومذكرات');
  const [prodPrice, setProdPrice] = useState('');
  const [prodCurrency, setProdCurrency] = useState('ج.م');
  const [prodDesc, setProdDesc] = useState('');
  const [prodImg, setProdImg] = useState('');
  const [prodUploadedImg, setProdUploadedImg] = useState('');
  const [prodUploadedDirty, setProdUploadedDirty] = useState(false);
  const [compressingProdImg, setCompressingProdImg] = useState(false);
  const [productImageMap, setProductImageMap] = useState<Record<string, string>>({});
  const [prodAvailable, setProdAvailable] = useState(true);
  const [prodStockStatus, setProdStockStatus] = useState<ProductStockStatus>('in_stock');
  const [prodLibraryUid, setProdLibraryUid] = useState<string>(isFullAdmin ? 'main' : actorUid);
  const [savingProduct, setSavingProduct] = useState(false);
  const [confirmDeleteProdId, setConfirmDeleteProdId] = useState<string | null>(null);
  const [platformPickerOpen, setPlatformPickerOpen] = useState(false);
  const [platformItems, setPlatformItems] = useState<LibraryItem[]>([]);
  const [loadingPlatformItems, setLoadingPlatformItems] = useState(false);
  const [platformSearch, setPlatformSearch] = useState('');

  useEffect(() => {
    if (!isFullAdmin) {
      setProdLibraryUid(actorUid);
    } else if (!editingProductId && allLibraries.some((l) => l.uid === selectedLibUid)) {
      setProdLibraryUid(selectedLibUid);
    }
  }, [isFullAdmin, actorUid, selectedLibUid, editingProductId, allLibraries]);

  // Direct chat threads state
  const [chatThreads, setChatThreads] = useState<LibraryChatThread[]>([]);
  const [adminActiveChatThreadId, setAdminActiveChatThreadId] = useState<string | null>(null);

  // Print orders state
  const [orders, setOrders] = useState<PrintOrder[]>([]);
  const [orderFilter, setOrderFilter] = useState<'all' | PrintOrderStatus>('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyFilter>('all');
  const [orderViewMode, setOrderViewMode] = useState<'list' | 'kanban'>('list');
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [selectedFileIdxByOrder, setSelectedFileIdxByOrder] = useState<Record<string, number>>({});
  const [busyFileActionKey, setBusyFileActionKey] = useState<string | null>(null);
  const [archivingDriveId, setArchivingDriveId] = useState<string | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [confirmDeleteOrderId, setConfirmDeleteOrderId] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<{
    order: PrintOrder;
    fileIndex: number;
    url: string;
    mimeType: string;
    isBlobUrl: boolean;
    isDriveEmbed: boolean;
    printHint: boolean;
  } | null>(null);

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'libraryProducts'), limit(120)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<LibraryProduct, 'id'>)}))
          .sort((a, b) => a.orderIndex - b.orderIndex || a.title.localeCompare(b.title, 'ar'));
        setProducts(list);
      },
      () => {},
    );
    return unsub;
  }, []);

  // Lazy-load uploaded product images only when hasImage === true
  useEffect(() => {
    let active = true;
    const toFetch = products.filter((p) => p.hasImage && !productImageMap[p.id]);
    if (toFetch.length === 0) return;
    void Promise.all(
      toFetch.map(async (p) => {
        try {
          const snap = await getDoc(doc(db, 'libraryProductImages', p.id));
          if (snap.exists() && active) {
            const data = snap.data() as LibraryProductImage;
            if (data.dataUrl) {
              setProductImageMap((prev) => (prev[p.id] ? prev : {...prev, [p.id]: data.dataUrl}));
            }
          }
        } catch {
          // Non-blocking thumbnail fetch
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [products, productImageMap]);

  // Live direct chat threads for full admins and active librarians (fixes /admin?tab=print&section=messages)
  useEffect(() => {
    const q = isFullAdmin
      ? query(collection(db, 'libraryChatThreads'), limit(100))
      : query(
          collection(db, 'libraryChatThreads'),
          where('libraryUid', 'in', [actorUid, 'main']),
          limit(100),
        );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setChatThreads(
          snap.docs.map((d) => ({
            threadId: d.id,
            ...(d.data() as Omit<LibraryChatThread, 'threadId'>),
          })),
        );
      },
      (err) => {
        console.error('[AdminPrintTab] chatThreads listener error:', err);
        setChatThreads([]);
      },
    );
    return unsub;
  }, [isFullAdmin, actorUid]);

  useEffect(() => {
    const q = isFullAdmin
      ? query(collection(db, 'printOrders'), orderBy('createdAt', 'desc'), limit(120))
      : query(
          collection(db, 'printOrders'),
          where('libraryUid', 'in', [actorUid, 'main']),
          limit(120),
        );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)}))
          .sort((a, b) => (b.createdAt?.seconds ?? 0) - (a.createdAt?.seconds ?? 0));
        setOrders(list);
      },
      () => {
        if (!isFullAdmin) {
          setOrders([]);
          return;
        }
        const fallbackUnsub = onSnapshot(
          query(collection(db, 'printOrders'), limit(120)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)}))
              .sort((a, b) => (b.createdAt?.seconds ?? 0) - (a.createdAt?.seconds ?? 0));
            setOrders(list);
          },
          () => {},
        );
        return fallbackUnsub;
      },
    );
    return unsub;
  }, [isFullAdmin, actorUid]);

  const visibleProducts = useMemo(() => {
    if (isFullAdmin) return products;
    return products.filter((p) =>
      doesProductBelongToLibrary(p, actorUid, allLibraries.length),
    );
  }, [products, isFullAdmin, actorUid, allLibraries.length]);

  const activeQuickReplies = useMemo(
    () =>
      activeLibrary.quickReplies && activeLibrary.quickReplies.length > 0
        ? activeLibrary.quickReplies
        : DEFAULT_QUICK_REPLIES,
    [activeLibrary.quickReplies],
  );

  const filteredOrders = useMemo(() => {
    const q = normalizeArabicSearch(orderSearch);
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const todayStartMs = startOfToday.getTime();
    const todayEndMs = endOfToday.getTime();

    return orders.filter((o) => {
      if (orderViewMode === 'list' && orderFilter !== 'all' && o.status !== orderFilter) {
        return false;
      }
      if (urgencyFilter !== 'all') {
        const isActive = o.status === 'pending' || o.status === 'received' || o.status === 'ready';
        if (!isActive) return false;
        if (urgencyFilter === 'today' && !(o.pickupAtMs >= todayStartMs && o.pickupAtMs <= todayEndMs)) {
          return false;
        }
        if (urgencyFilter === 'soon2h' && !(o.pickupAtMs >= now && o.pickupAtMs <= now + 2 * 60 * 60 * 1000)) {
          return false;
        }
        if (urgencyFilter === 'overdue' && !(o.pickupAtMs < now)) {
          return false;
        }
      }
      if (q) {
        const hay = normalizeArabicSearch(
          `${o.pickupCode || ''} ${o.fileName} ${o.requesterName} ${o.requesterPhone || ''}`,
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [orders, orderFilter, orderSearch, urgencyFilter, orderViewMode]);

  const libraryAnalytics = useMemo(() => {
    const now = new Date();
    const startTodayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startMonthMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

    let completedToday = 0;
    let completedMonth = 0;
    let estimatedRevenueMonth = 0;
    const hourCounts = new Map<number, number>();
    const fileCounts = new Map<string, number>();

    for (const o of orders) {
      if (o.pickupAtMs) {
        const h = new Date(o.pickupAtMs).getHours();
        hourCounts.set(h, (hourCounts.get(h) || 0) + 1);
      }
      const key = (o.fileName || '').trim();
      if (key) fileCounts.set(key, (fileCounts.get(key) || 0) + 1);

      const tsMs =
        o.deliveredAt?.toMillis?.() ??
        (o.deliveredAt?.seconds ? o.deliveredAt.seconds * 1000 : undefined) ??
        o.updatedAt?.toMillis?.() ??
        (o.updatedAt?.seconds ? o.updatedAt.seconds * 1000 : 0);
      if (o.status === 'delivered') {
        if (tsMs >= startTodayMs) completedToday++;
        if (tsMs >= startMonthMs) {
          completedMonth++;
          if (typeof o.estimatedPrice === 'number' && o.estimatedPrice > 0) {
            estimatedRevenueMonth += o.estimatedPrice;
          }
        }
      }
    }

    let peakHour: number | null = null;
    let peakCount = 0;
    hourCounts.forEach((c, h) => {
      if (c > peakCount) {
        peakCount = c;
        peakHour = h;
      }
    });

    const topFiles = Array.from(fileCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    return {
      completedToday,
      completedMonth,
      estimatedRevenueMonth: Math.round(estimatedRevenueMonth * 100) / 100,
      peakHour,
      peakCount,
      topFiles,
    };
  }, [orders]);

  const pendingCount = useMemo(() => orders.filter((o) => o.status === 'pending').length, [orders]);
  const unreadChatCount = useMemo(
    () => chatThreads.reduce((sum, t) => sum + (t.unreadForLibrary || 0), 0),
    [chatThreads],
  );
  const receivedCount = useMemo(() => orders.filter((o) => o.status === 'received').length, [orders]);
  const readyCount = useMemo(() => orders.filter((o) => o.status === 'ready').length, [orders]);

  const librarySuggestions = useMemo<SuggestionItem[]>(() => {
    const items: SuggestionItem[] = [];
    if (pendingCount > 0) {
      items.push({
        id: 'pending-orders',
        title: `لديك ${pendingCount} طلب طباعة جديد`,
        description: 'راجع الملفات المرسلة وأكّد استلامها للبدء في الطباعة في الموعد.',
        ctaLabel: 'عرض الطلبات',
        onClick: () => setInnerTab('orders'),
        tone: 'amber',
      });
    }
    if (unreadChatCount > 0) {
      items.push({
        id: 'unread-chats',
        title: `لديك ${unreadChatCount} رسالة غير مقروءة`,
        description: 'رد على استفسارات الطلاب والمعلمين بسرعة لرفع رضا العملاء.',
        ctaLabel: 'فتح المحادثات',
        onClick: () => setInnerTab('messages'),
        tone: 'amber',
      });
    }
    if (!activeLibrary.printEnabled) {
      items.push({
        id: 'print-paused',
        title: 'استقبال طلبات الطباعة متوقف مؤقتًا',
        description: 'فعّل استقبال الطلبات عندما تكون جاهزًا لاستلام ملفات جديدة.',
        ctaLabel: 'تحديث الحالة',
        onClick: () => setInnerTab('info'),
        tone: 'amber',
      });
    }
    const missingDetails =
      !activeLibrary.phone.trim() ||
      !activeLibrary.address.trim() ||
      !activeLibrary.workingHours.trim();
    if (missingDetails) {
      items.push({
        id: 'missing-info',
        title: 'أكمل بيانات المكتبة الأساسية',
        description: 'إضافة رقم الهاتف والعنوان ومواعيد العمل تسهّل وصول الطلاب إليك.',
        ctaLabel: 'تعديل البيانات',
        onClick: () => setInnerTab('info'),
        tone: 'primary',
      });
    }
    if (visibleProducts.length === 0) {
      items.push({
        id: 'add-products',
        title: 'أضف منتجاتك وأسعار الطباعة',
        description: 'عرض الملازم والأدوات بأسعارها يزيد الطلبات القادمة إلى مكتبتك.',
        ctaLabel: 'إضافة منتج',
        onClick: () => setInnerTab('products'),
        tone: 'emerald',
      });
    }
    if (readyCount > 0) {
      items.push({
        id: 'ready-orders',
        title: `${readyCount} طلب جاهز للاستلام`,
        description: 'تأكد من تأكيد التسليم بعد استلام الطالب للمطبوعات لتنظيف الملفات تلقائيًا.',
        ctaLabel: 'متابعة الطلبات',
        onClick: () => {
          setOrderFilter('ready');
          setInnerTab('orders');
        },
        tone: 'emerald',
      });
    }
    return items.slice(0, 3);
  }, [
    pendingCount,
    unreadChatCount,
    activeLibrary.printEnabled,
    activeLibrary.phone,
    activeLibrary.address,
    activeLibrary.workingHours,
    visibleProducts.length,
    readyCount,
    setInnerTab,
  ]);

  const handleSaveInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    if (libName.trim().length < 2) {
      showToast('أدخل اسم المكتبة.', 'error');
      return;
    }
    setSavingInfo(true);
    try {
      const targetUid = isFullAdmin ? activeLibrary.uid : actorUid;
      const nextHasImage = Boolean(
        libLogoDirty ? libLogoDraft : activeLibrary.photoURL,
      );
      if (libLogoDirty) {
        if (libLogoDraft) {
          await setDoc(doc(db, 'libraryProfileImages', targetUid), {
            libraryUid: targetUid,
            dataUrl: libLogoDraft,
            mimeType: 'image/jpeg',
            sizeBytes: Math.min(280000, Math.max(1, libLogoDraft.length)),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });
          setLibraryImages((prev) => ({...prev, [targetUid]: libLogoDraft}));
        } else {
          await deleteDoc(doc(db, 'libraryProfileImages', targetUid)).catch(() => {});
          setLibraryImages((prev) => {
            const next = {...prev};
            delete next[targetUid];
            return next;
          });
        }
      }

      const cleanPricing = sanitizePricing(libPricing);
      const cleanQuickReplies = libQuickRepliesText
        .split('\n')
        .map((s) => s.trim().slice(0, 140))
        .filter(Boolean)
        .slice(0, 20);

      const profilePayload = {
        libraryUid: targetUid,
        libraryName: libName.trim().slice(0, 120),
        phone: libPhone.trim().slice(0, 30),
        whatsapp: '',
        address: libAddress.trim().slice(0, 240),
        workingHours: libHours.trim().slice(0, 160),
        printEnabled: libPrintEnabled,
        notes: libNotes.trim().slice(0, 400),
        hasImage: nextHasImage,
        pricing: cleanPricing,
        quickReplies: cleanQuickReplies,
        updatedBy: actorUid,
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'libraryProfiles', targetUid), profilePayload);

      // Keep legacy global settings/libraryInfo in sync for main or single-library setups
      if (targetUid === 'main' || allLibraries.length <= 1) {
        if (libLogoDirty) {
          if (libLogoDraft) {
            await setDoc(doc(db, 'settings', 'libraryLogo'), {
              dataUrl: libLogoDraft,
              mimeType: 'image/jpeg',
              sizeBytes: Math.min(280000, Math.max(1, libLogoDraft.length)),
              updatedBy: actorUid,
              updatedAt: serverTimestamp(),
            });
          } else {
            await deleteDoc(doc(db, 'settings', 'libraryLogo')).catch(() => {});
          }
        }
        await setDoc(doc(db, 'settings', 'libraryInfo'), {
          libraryName: profilePayload.libraryName,
          phone: profilePayload.phone,
          whatsapp: profilePayload.whatsapp,
          address: profilePayload.address,
          workingHours: profilePayload.workingHours,
          printEnabled: profilePayload.printEnabled,
          notes: profilePayload.notes,
          hasImage: profilePayload.hasImage,
          pricing: cleanPricing,
          quickReplies: cleanQuickReplies,
          updatedBy: actorUid,
          updatedAt: serverTimestamp(),
        });
      }

      setLibLogoDirty(false);
      await onAudit('update_library_info', 'libraryProfile', targetUid, `تحديث بيانات وصورة المكتبة: ${libName.trim()}`);
      showToast('تم حفظ بيانات وصورة المكتبة وأصبحت ظاهرة في دليل المكتبات.', 'success');
    } catch {
      showToast('تعذر حفظ بيانات المكتبة.', 'error');
    } finally {
      setSavingInfo(false);
    }
  };

  const handleSelectProductImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCompressingProdImg(true);
    try {
      const compressed = await compressImageToDataUrl(file);
      setProdUploadedImg(compressed.dataUrl);
      setProdUploadedDirty(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر قراءة صورة المنتج.', 'error');
    } finally {
      setCompressingProdImg(false);
    }
  };

  const handleOpenPlatformPicker = async () => {
    setPlatformPickerOpen(true);
    setPlatformSearch('');
    if (platformItems.length > 0) return;
    setLoadingPlatformItems(true);
    try {
      const snap = await getDocs(query(collection(db, 'libraryItems'), limit(60)));
      const list = snap.docs
        .map((d) => ({id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)}))
        .sort((a, b) => a.gradeId - b.gradeId || a.title.localeCompare(b.title, 'ar'));
      setPlatformItems(list);
    } catch {
      showToast('تعذر تحميل ملازم المنصة حاليًا.', 'error');
    } finally {
      setLoadingPlatformItems(false);
    }
  };

  const resetProductForm = () => {
    setEditingProductId(null);
    setProdTitle('');
    setProdCategory('ملازم ومذكرات');
    setProdPrice('');
    setProdCurrency('ج.م');
    setProdDesc('');
    setProdImg('');
    setProdUploadedImg('');
    setProdUploadedDirty(false);
    setProdAvailable(true);
    setProdStockStatus('in_stock');
  };

  const handleEditProduct = (p: LibraryProduct) => {
    setEditingProductId(p.id);
    setProdTitle(p.title);
    setProdCategory(p.category);
    setProdPrice(String(p.price));
    setProdCurrency(p.currencyLabel || 'ج.م');
    setProdDesc(p.description || '');
    setProdImg(p.imageUrl || '');
    setProdUploadedImg(productImageMap[p.id] || '');
    setProdUploadedDirty(false);
    const derivedStock: ProductStockStatus =
      p.stockStatus || (p.isAvailable ? 'in_stock' : 'out_of_stock');
    setProdStockStatus(derivedStock);
    setProdAvailable(derivedStock !== 'out_of_stock');
    setProdLibraryUid(isFullAdmin ? p.libraryUid || activeLibrary.uid : actorUid);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    const priceNum = Number(prodPrice);
    if (prodTitle.trim().length < 2 || !Number.isFinite(priceNum) || priceNum < 0) {
      showToast('أدخل اسم المنتج وسعرًا صحيحًا.', 'error');
      return;
    }
    const cleanImg = prodImg.trim();
    if (cleanImg && !cleanImg.startsWith('https://') && !cleanImg.startsWith('http://') && !cleanImg.startsWith('/')) {
      showToast('رابط الصورة يجب أن يبدأ بـ https://', 'error');
      return;
    }
    const targetLibUid = isFullAdmin ? prodLibraryUid || activeLibrary.uid : actorUid;
    const targetLibName =
      allLibraries.find((l) => l.uid === targetLibUid)?.name || activeLibrary.name || actorName || 'المكتبة';

    setSavingProduct(true);
    try {
      if (editingProductId) {
        const existingProd = products.find((x) => x.id === editingProductId);
        const nextHasImage = prodUploadedDirty
          ? Boolean(prodUploadedImg)
          : Boolean(existingProd?.hasImage || productImageMap[editingProductId]);

        if (prodUploadedDirty) {
          if (prodUploadedImg) {
            await setDoc(doc(db, 'libraryProductImages', editingProductId), {
              productId: editingProductId,
              dataUrl: prodUploadedImg,
              mimeType: 'image/jpeg',
              sizeBytes: Math.min(280000, Math.max(1, prodUploadedImg.length)),
              updatedBy: actorUid,
              updatedAt: serverTimestamp(),
            });
            setProductImageMap((prev) => ({...prev, [editingProductId]: prodUploadedImg}));
          } else {
            await deleteDoc(doc(db, 'libraryProductImages', editingProductId)).catch(() => {});
            setProductImageMap((prev) => {
              const next = {...prev};
              delete next[editingProductId];
              return next;
            });
          }
        }

        const effectiveAvailable = prodStockStatus !== 'out_of_stock';
        const patch: Record<string, unknown> = {
          title: prodTitle.trim().slice(0, 140),
          category: (prodCategory.trim() || 'منتجات').slice(0, 80),
          price: Math.round(priceNum * 100) / 100,
          currencyLabel: (prodCurrency.trim() || 'ج.م').slice(0, 16),
          description: prodDesc.trim().slice(0, 500),
          imageUrl: cleanImg.slice(0, 1000),
          hasImage: nextHasImage,
          isAvailable: effectiveAvailable,
          stockStatus: prodStockStatus,
          libraryUid: targetLibUid,
          libraryName: targetLibName.slice(0, 120),
          updatedAt: serverTimestamp(),
        };
        await updateDoc(doc(db, 'libraryProducts', editingProductId), patch);
        await onAudit('update_product', 'libraryProduct', editingProductId, `تعديل منتج "${prodTitle.trim()}"`);
        showToast('تم تحديث المنتج.', 'success');
      } else {
        const ref = doc(collection(db, 'libraryProducts'));
        const hasUploaded = Boolean(prodUploadedImg);
        if (hasUploaded) {
          await setDoc(doc(db, 'libraryProductImages', ref.id), {
            productId: ref.id,
            dataUrl: prodUploadedImg,
            mimeType: 'image/jpeg',
            sizeBytes: Math.min(280000, Math.max(1, prodUploadedImg.length)),
            updatedBy: actorUid,
            updatedAt: serverTimestamp(),
          });
          setProductImageMap((prev) => ({...prev, [ref.id]: prodUploadedImg}));
        }
        await setDoc(ref, {
          title: prodTitle.trim().slice(0, 140),
          category: (prodCategory.trim() || 'منتجات').slice(0, 80),
          price: Math.round(priceNum * 100) / 100,
          currencyLabel: (prodCurrency.trim() || 'ج.م').slice(0, 16),
          ...(prodDesc.trim() ? {description: prodDesc.trim().slice(0, 500)} : {}),
          ...(cleanImg ? {imageUrl: cleanImg.slice(0, 1000)} : {}),
          hasImage: hasUploaded,
          isAvailable: prodStockStatus !== 'out_of_stock',
          stockStatus: prodStockStatus,
          orderIndex: Math.min(10000, products.length + 1),
          libraryUid: targetLibUid,
          libraryName: targetLibName.slice(0, 120),
          createdBy: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await onAudit('create_product', 'libraryProduct', ref.id, `إضافة منتج "${prodTitle.trim()}"`);
        showToast('تمت إضافة المنتج بنجاح.', 'success');
      }
      resetProductForm();
    } catch {
      showToast('تعذر حفظ المنتج.', 'error');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async (p: LibraryProduct) => {
    if (!canEdit) return;
    try {
      await deleteDoc(doc(db, 'libraryProducts', p.id));
      await deleteDoc(doc(db, 'libraryProductImages', p.id)).catch(() => {});
      setProductImageMap((prev) => {
        const next = {...prev};
        delete next[p.id];
        return next;
      });
      setConfirmDeleteProdId(null);
      await onAudit('delete_product', 'libraryProduct', p.id, `حذف منتج "${p.title}"`);
      showToast('تم حذف المنتج.', 'info');
    } catch {
      showToast('تعذر حذف المنتج.', 'error');
    }
  };

  const closePreview = useCallback(() => {
    setPreviewState((prev) => {
      if (prev?.isBlobUrl && prev.url.startsWith('blob:')) {
        URL.revokeObjectURL(prev.url);
      }
      return null;
    });
  }, []);

  const resolveFileForPreviewOrPrint = async (
    order: PrintOrder,
    fileItem: PrintOrderFileItem,
    fileIndex: number,
  ): Promise<{
    url: string;
    mimeType: string;
    isBlobUrl: boolean;
    isDriveEmbed: boolean;
    directPrintable: boolean;
  }> => {
    // 1) Stored in Firestore printOrderFiles (same-origin dataUrl => native preview & direct print!)
    if (fileItem.hasStoredFile) {
      const docId = getOrderFileDocId(order.id, fileItem, fileIndex);
      const snap = await getDoc(doc(db, 'printOrderFiles', docId));
      if (!snap.exists()) {
        throw new Error('لم يُعثر على بيانات الملف المرفق.');
      }
      const data = snap.data() as PrintOrderFile;
      const blobResp = await fetch(data.dataUrl);
      const blob = await blobResp.blob();
      const mimeType = data.mimeType || blob.type || fileItem.fileMimeType || 'application/octet-stream';
      const blobUrl = URL.createObjectURL(new Blob([blob], {type: mimeType}));
      return {url: blobUrl, mimeType, isBlobUrl: true, isDriveEmbed: false, directPrintable: true};
    }

    // 2) Stored in Google Drive: prefer authenticated same-origin stream proxy for clean native printing (no download button!)
    if (fileItem.driveFileId) {
      if (user) {
        try {
          const idToken = await user.getIdToken();
          const resp = await fetch(
            `/api/print/drive/stream/${encodeURIComponent(fileItem.driveFileId)}?orderId=${encodeURIComponent(order.id)}`,
            {headers: {Authorization: `Bearer ${idToken}`}},
          );
          if (resp.ok) {
            const blob = await resp.blob();
            const mimeType = resp.headers.get('content-type') || fileItem.fileMimeType || blob.type || 'application/pdf';
            const blobUrl = URL.createObjectURL(new Blob([blob], {type: mimeType}));
            return {url: blobUrl, mimeType, isBlobUrl: true, isDriveEmbed: false, directPrintable: true};
          }
          if (resp.status !== 503) {
            const errJson = (await resp.json().catch(() => ({}))) as {error?: string};
            console.warn('Drive stream failed:', errJson.error || resp.status);
          }
        } catch (err) {
          console.warn('Drive stream error:', err);
        }
      }
      // Fallback to Drive embed preview when server stream isn't configured
      return {
        url: getDrivePreviewUrl(fileItem.driveFileId),
        mimeType: fileItem.fileMimeType || 'application/pdf',
        isBlobUrl: false,
        isDriveEmbed: true,
        directPrintable: false,
      };
    }

    // 3) Legacy URL fallback
    if (fileItem.fileUrl) {
      return {
        url: fileItem.fileUrl,
        mimeType: fileItem.fileMimeType || 'application/octet-stream',
        isBlobUrl: false,
        isDriveEmbed: true,
        directPrintable: false,
      };
    }

    throw new Error('لا يوجد ملف متاح للعرض أو الطباعة في هذا الطلب.');
  };

  const printResolvedBlob = (url: string, mimeType: string, title: string, revokeAfter: boolean) => {
    const isImage = mimeType.toLowerCase().startsWith('image/');
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.left = '-9999px';
    iframe.style.top = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';

    const cleanup = () => {
      window.setTimeout(() => {
        try {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        } catch {
          // ignore
        }
        if (revokeAfter && url.startsWith('blob:')) {
          URL.revokeObjectURL(url);
        }
      }, 60_000);
    };

    document.body.appendChild(iframe);

    if (isImage) {
      const safeTitle = title.replace(/[<>&"']/g, '');
      iframe.srcdoc = `<!doctype html><html dir="rtl"><head><title>${safeTitle}</title><style>@page{margin:8mm;}body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;}img{max-width:100%;max-height:100vh;object-fit:contain;}</style></head><body><img src="${url}" onload="setTimeout(function(){window.focus();window.print();},150);" /></body></html>`;
      cleanup();
      return;
    }

    iframe.onload = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        showToast('تعذر فتح نافذة الطباعة مباشرة لهذا النوع من الملفات.', 'error');
      } finally {
        cleanup();
      }
    };
    iframe.src = url;
  };

  const handleOpenPreview = async (order: PrintOrder, fileIndex: number, showPrintHint = false) => {
    const files = getOrderFiles(order);
    const safeIdx = Math.max(0, Math.min(files.length - 1, fileIndex));
    const fileItem = files[safeIdx];
    if (!fileItem) return;

    const actionKey = `${order.id}:preview:${safeIdx}`;
    setBusyFileActionKey(actionKey);
    try {
      const resolved = await resolveFileForPreviewOrPrint(order, fileItem, safeIdx);
      setPreviewState((prev) => {
        if (prev?.isBlobUrl && prev.url.startsWith('blob:')) {
          URL.revokeObjectURL(prev.url);
        }
        return {
          order,
          fileIndex: safeIdx,
          url: resolved.url,
          mimeType: resolved.mimeType,
          isBlobUrl: resolved.isBlobUrl,
          isDriveEmbed: resolved.isDriveEmbed,
          printHint: showPrintHint || (!resolved.directPrintable && showPrintHint),
        };
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر فتح ومعاينة الملف.', 'error');
    } finally {
      setBusyFileActionKey(null);
    }
  };

  const handlePrintFile = async (order: PrintOrder, fileIndex: number) => {
    const files = getOrderFiles(order);
    const safeIdx = Math.max(0, Math.min(files.length - 1, fileIndex));
    const fileItem = files[safeIdx];
    if (!fileItem) return;

    const actionKey = `${order.id}:print:${safeIdx}`;
    setBusyFileActionKey(actionKey);
    try {
      const resolved = await resolveFileForPreviewOrPrint(order, fileItem, safeIdx);
      if (resolved.directPrintable) {
        printResolvedBlob(resolved.url, resolved.mimeType, fileItem.fileName, resolved.isBlobUrl);
      } else {
        // Cross-origin Drive embed cannot be invoked via contentWindow.print(); open viewer with print hint (still NO download button)
        setPreviewState((prev) => {
          if (prev?.isBlobUrl && prev.url.startsWith('blob:')) {
            URL.revokeObjectURL(prev.url);
          }
          return {
            order,
            fileIndex: safeIdx,
            url: resolved.url,
            mimeType: resolved.mimeType,
            isBlobUrl: false,
            isDriveEmbed: true,
            printHint: true,
          };
        });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر طباعة الملف.', 'error');
    } finally {
      setBusyFileActionKey(null);
    }
  };

  const handleOpenChatWithSender = async (order: PrintOrder) => {
    const libUid = order.libraryUid || (isFullAdmin ? activeLibrary.uid : actorUid);
    const libName =
      order.libraryName ||
      allLibraries.find((l) => l.uid === libUid)?.name ||
      activeLibrary.name ||
      actorName ||
      'المكتبة';
    const threadId = buildLibraryChatThreadId(libUid, order.requesterUid);

    if (!isFullAdmin) {
      dispatchOpenLibraryChat({
        threadId,
        libraryUid: libUid,
        libraryName: libName,
        userUid: order.requesterUid,
        userName: order.requesterName,
        userRole: order.requesterRole,
        userPhone: order.requesterPhone,
      });
      return;
    }

    // Full admin: ensure thread doc exists, select it, and switch to messages tab
    try {
      const ref = doc(db, 'libraryChatThreads', threadId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const payload: Record<string, unknown> = {
          threadId,
          libraryUid: libUid,
          libraryName: libName.slice(0, 120),
          userUid: order.requesterUid,
          userName: (order.requesterName || 'مستخدم').slice(0, 120),
          userRole: order.requesterRole || 'student',
          lastMessageText: '',
          lastSenderUid: actorUid,
          lastSenderName: (actorName || 'الإدارة').slice(0, 120),
          unreadForLibrary: 0,
          unreadForUser: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (order.requesterPhone) payload.userPhone = order.requesterPhone.slice(0, 30);
        await setDoc(ref, payload);
      }
      setAdminActiveChatThreadId(threadId);
      setInnerTab('messages');
    } catch (err) {
      console.error('Open chat from order error:', err);
      showToast('تعذر فتح المحادثة مع المرسل.', 'error');
    }
  };

  const handleArchiveOrderToDrive = async (order: PrintOrder) => {
    if (!canEdit || !order.hasStoredFile) return;
    setArchivingDriveId(order.id);
    try {
      let token = getDriveAccessToken();
      if (!token) {
        token = await connectGoogleDrive();
      }
      if (!token) {
        showToast('يرجى ربط Google Drive أولًا لحفظ الملف داخل مجلد المكتبة.', 'info');
        return;
      }
      const snap = await getDoc(doc(db, 'printOrderFiles', order.id));
      if (!snap.exists()) {
        showToast('لم يُعثر على الملف المرفق.', 'error');
        return;
      }
      const data = snap.data() as PrintOrderFile;
      const blobResp = await fetch(data.dataUrl);
      const blob = await blobResp.blob();
      const file = new File([blob], data.fileName || order.fileName || 'file', {
        type: data.mimeType || blob.type || 'application/octet-stream',
      });
      const libNameForFolder =
        order.libraryName ||
        allLibraries.find((l) => l.uid === order.libraryUid)?.name ||
        activeLibrary.name ||
        'مكتبة عامة';
      const driveRes = await uploadFileToDrive({
        file,
        folderSegments: getLibraryPrintDrivePath(libNameForFolder),
        accessToken: token,
      });
      const drivePathLabel = `static data / ${driveRes.drivePathLabel}`.slice(0, 300);
      await updateDoc(doc(db, 'printOrders', order.id), {
        fileUrl: driveRes.viewUrl.slice(0, 1000),
        driveFileId: driveRes.fileId.slice(0, 128),
        drivePath: drivePathLabel,
        updatedAt: serverTimestamp(),
      });
      await onAudit('archive_print_order_drive', 'printOrder', order.id, `حفظ ملف "${order.fileName}" في ${drivePathLabel}`);
      showToast(
        isFullAdmin ? `تم حفظ الملف في ${drivePathLabel} بنجاح!` : 'تم حفظ الملف على التخزين السحابي بنجاح!',
        'success',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ الملف في Google Drive.', 'error');
    } finally {
      setArchivingDriveId(null);
    }
  };

  const handleUpdateOrderStatus = async (order: PrintOrder, nextStatus: PrintOrderStatus) => {
    if (!canEdit) return;
    setUpdatingOrderId(order.id);
    try {
      const noteText = (noteDrafts[order.id] ?? order.libraryNote ?? '').trim().slice(0, 400);
      const rawPrice = priceDrafts[order.id] ?? (order.estimatedPrice !== undefined ? String(order.estimatedPrice) : '');
      const parsedPrice = rawPrice.trim() ? Number(rawPrice) : NaN;

      const patch: Record<string, unknown> = {
        status: nextStatus,
        handledByUid: actorUid,
        handledByName: actorName.slice(0, 120) || 'المكتبة',
        updatedAt: serverTimestamp(),
      };
      if (noteText) patch.libraryNote = noteText;
      if (Number.isFinite(parsedPrice) && parsedPrice >= 0) {
        patch.estimatedPrice = Math.round(parsedPrice * 100) / 100;
      }
      if (nextStatus === 'received') patch.receivedAt = serverTimestamp();
      if (nextStatus === 'ready') patch.readyAt = serverTimestamp();
      let deletedFromStorage = false;
      if (nextStatus === 'delivered') {
        patch.deliveredAt = serverTimestamp();

        const orderFiles = getOrderFiles(order);
        const serverIdToken = user ? await user.getIdToken().catch(() => null) : null;
        const browserToken = getDriveAccessToken();
        const updatedFilesList: PrintOrderFileItem[] = [];
        let topFileCleared = false;

        for (let idx = 0; idx < orderFiles.length; idx++) {
          const item = orderFiles[idx];
          let nextItem: PrintOrderFileItem = {...item};

          // Delete from Google Drive if stored there
          if (item.driveFileId) {
            try {
              let removed = false;
              if (serverIdToken) {
                removed = await deletePrintDriveFileViaServer({
                  orderId: order.id,
                  fileId: item.driveFileId,
                  idToken: serverIdToken,
                });
              }
              if (!removed && browserToken) {
                await trashDriveFile(item.driveFileId, browserToken);
                removed = true;
              }
              if (removed) {
                nextItem = {...nextItem, fileUrl: '', driveFileId: ''};
                deletedFromStorage = true;
                if (idx === 0) topFileCleared = true;
              }
            } catch (delErr) {
              console.warn('Auto-delete Drive file on delivery failed:', delErr);
            }
          }

          // Delete from Firestore printOrderFiles if stored there
          if (item.hasStoredFile) {
            const fileDocId = getOrderFileDocId(order.id, item, idx);
            await deleteDoc(doc(db, 'printOrderFiles', fileDocId)).catch(() => {});
            nextItem = {...nextItem, hasStoredFile: false};
            deletedFromStorage = true;
            if (idx === 0) patch.hasStoredFile = false;
          }

          updatedFilesList.push(nextItem);
        }

        if (order.driveFileId && topFileCleared) {
          patch.fileUrl = '';
          patch.driveFileId = '';
        }
        if (order.hasStoredFile && !updatedFilesList[0]?.hasStoredFile) {
          await deleteDoc(doc(db, 'printOrderFiles', order.id)).catch(() => {});
          patch.hasStoredFile = false;
          deletedFromStorage = true;
        }
        if (Array.isArray(order.files) && order.files.length > 0) {
          patch.files = updatedFilesList;
        }
      }

      await updateDoc(doc(db, 'printOrders', order.id), patch);

      // Build notification message & push signal to requester
      const phonePart = libraryInfo.phone ? ` · رقم المكتبة: ${libraryInfo.phone}` : '';
      const pricePart = Number.isFinite(parsedPrice) && parsedPrice > 0 ? ` · التكلفة: ${parsedPrice} ج.م` : '';
      let notifTitle = '';
      let notifBody = '';
      const orderLib = allLibraries.find((l) => l.uid === order.libraryUid) || activeLibrary;
      const orderLibLink = order.libraryUid ? `/print/${encodeURIComponent(order.libraryUid)}` : '/print';
      const orderLibName = order.libraryName || orderLib.name || libraryInfo.libraryName;
      const dynamicPhonePart = orderLib.phone ? ` · رقم المكتبة: ${orderLib.phone}` : phonePart;
      if (nextStatus === 'received') {
        notifTitle = 'تم استلام ملفك للطباعة';
        notifBody = `استلمت ${orderLibName} ملف «${order.fileName}» وجاري الطباعة الآن.${pricePart}${noteText ? ` — ${noteText}` : ''}`;
      } else if (nextStatus === 'ready') {
        notifTitle = 'ملفك جاهز للاستلام!';
        notifBody = `انتهت طباعة «${order.fileName}» لدى ${orderLibName} وهو جاهز للاستلام (${order.pickupLabel}).${pricePart}${dynamicPhonePart}`;
      } else if (nextStatus === 'delivered') {
        notifTitle = 'تم تسليم طلب الطباعة';
        notifBody = `تم تسليم ملف «${order.fileName}». شكرًا لتعاملك مع ${orderLibName}!`;
      } else if (nextStatus === 'cancelled') {
        notifTitle = 'تم إلغاء طلب الطباعة';
        notifBody = `تم إلغاء طلب «${order.fileName}».${noteText ? ` السبب: ${noteText}` : ''}${dynamicPhonePart}`;
      }

      if (notifTitle && notifBody) {
        const notifRef = doc(collection(db, 'notifications'));
        await setDoc(notifRef, {
          target: `user_${order.requesterUid}`,
          targetUid: order.requesterUid,
          title: notifTitle.slice(0, 140),
          body: notifBody.slice(0, 500),
          type: 'print_order',
          link: orderLibLink,
          createdBy: actorUid,
          createdAt: serverTimestamp(),
        }).catch(() => {});

        triggerPushForPrintOrder({
          direction: 'to_requester',
          targetUid: order.requesterUid,
          title: notifTitle,
          body: notifBody,
          url: orderLibLink,
          tag: `print-${nextStatus}-${order.id}`,
        });
      }

      await onAudit(
        `print_order_${nextStatus}`,
        'printOrder',
        order.id,
        `تحديث طلب "${order.fileName}" إلى ${PRINT_STATUS_LABELS[nextStatus]}`,
      );
      showToast(
        nextStatus === 'delivered' && deletedFromStorage
          ? 'تم تأكيد التسليم وحذف الملف تلقائيًا من التخزين السحابي!'
          : `تم تحديث الحالة إلى «${PRINT_STATUS_LABELS[nextStatus]}» وإرسال إشارة لصاحب الطلب.`,
        'success',
      );
    } catch {
      showToast('تعذر تحديث حالة الطلب.', 'error');
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const handleDeleteOrder = async (order: PrintOrder) => {
    if (!isFullAdmin) return;
    try {
      const orderFiles = getOrderFiles(order);
      await Promise.allSettled(
        orderFiles.map((f, idx) =>
          deleteDoc(doc(db, 'printOrderFiles', getOrderFileDocId(order.id, f, idx))),
        ),
      );
      await deleteDoc(doc(db, 'printOrderFiles', order.id)).catch(() => {});
      await deleteDoc(doc(db, 'printOrders', order.id));
      setConfirmDeleteOrderId(null);
      await onAudit('delete_print_order', 'printOrder', order.id, `حذف طلب طباعة "${order.fileName}"`);
      showToast('تم حذف طلب الطباعة.', 'info');
    } catch {
      showToast('تعذر حذف الطلب.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-4">
          <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">طلبات جديدة</div>
          <div className="text-2xl font-extrabold font-mono tabular-nums text-amber-900 dark:text-amber-200">{pendingCount}</div>
        </div>
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 p-4">
          <div className="text-xs font-semibold text-[#0B57D0] dark:text-blue-300">جاري الطباعة</div>
          <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">{receivedCount}</div>
        </div>
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4">
          <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">جاهز للاستلام</div>
          <div className="text-2xl font-extrabold font-mono tabular-nums text-emerald-800 dark:text-emerald-200">{readyCount}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-semibold text-slate-500">منتجات معروضة</div>
          <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">{visibleProducts.length}</div>
        </div>
      </div>

      {/* Personalized Library Suggestions */}
      <SuggestionsPanel
        title="اقتراحات للمكتبة"
        subtitle="إجراءات مقترحة بناءً على الطلبات الجديدة والرسائل وبيانات المكتبة."
        items={librarySuggestions}
      />

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setInnerTab('orders')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer ${
            innerTab === 'orders'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
          }`}
        >
          <Printer className="w-4 h-4" />
          طلبات الطباعة ({orders.length})
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('products')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer ${
            innerTab === 'products'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          المنتجات والأسعار ({visibleProducts.length})
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('messages')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer ${
            innerTab === 'messages'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
          }`}
        >
          <MessageCircle className="w-4 h-4" />
          المحادثات ({chatThreads.length})
          {unreadChatCount > 0 && (
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold font-mono text-white">
              {unreadChatCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('info')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer ${
            innerTab === 'info'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
          }`}
        >
          <Phone className="w-4 h-4" />
          رقم وبيانات المكتبة
        </button>
      </div>

      {/* INNER TAB 1: PRINT ORDERS */}
      {innerTab === 'orders' && (
        <div className="space-y-4">
          {/* Toolbar: Search + View Mode + Analytics Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="بحث بكود الاستلام (P-XXXX)، اسم الملف أو الطالب..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 ps-9 pe-3 py-2 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAnalytics((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer ${
                  showAnalytics
                    ? 'bg-emerald-600 text-white'
                    : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                إحصاءات المكتبة
              </button>
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
                <button
                  type="button"
                  onClick={() => setOrderViewMode('list')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold cursor-pointer ${
                    orderViewMode === 'list'
                      ? 'bg-[#0B57D0] text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  قائمة
                </button>
                <button
                  type="button"
                  onClick={() => setOrderViewMode('kanban')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold cursor-pointer ${
                    orderViewMode === 'kanban'
                      ? 'bg-[#0B57D0] text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  كانبان
                </button>
              </div>
            </div>
          </div>

          {showAnalytics && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">مكتملة اليوم</div>
                  <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {libraryAnalytics.completedToday}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">مكتملة هذا الشهر</div>
                  <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {libraryAnalytics.completedMonth}
                  </div>
                </div>
                <div className="rounded-lg bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/60 dark:border-emerald-900/50 p-3">
                  <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    إيراد تقديري (الشهر)
                  </div>
                  <div className="text-xl font-extrabold font-mono text-emerald-800 dark:text-emerald-200">
                    {libraryAnalytics.estimatedRevenueMonth} ج.م
                  </div>
                </div>
                <div className="rounded-lg bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/60 dark:border-blue-900/50 p-3">
                  <div className="text-[11px] font-semibold text-[#0B57D0] dark:text-blue-300">
                    ساعة الذروة للاستلام
                  </div>
                  <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {libraryAnalytics.peakHour !== null
                      ? `${String(libraryAnalytics.peakHour).padStart(2, '0')}:00`
                      : '—'}
                  </div>
                </div>
              </div>
              {libraryAnalytics.topFiles.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    أكثر الملفات طباعة
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {libraryAnalytics.topFiles.map(([name, count]) => (
                      <span
                        key={name}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                      >
                        <span className="truncate max-w-[200px]">{name}</span>
                        <span className="font-mono font-bold text-[#0B57D0] dark:text-blue-300">
                          ×{count}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Status & Urgency Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {orderViewMode === 'list' && (
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['all', 'الكل'],
                    ['pending', 'جديدة'],
                    ['received', 'تم الاستلام'],
                    ['ready', 'جاهز للاستلام'],
                    ['delivered', 'تم التسليم'],
                    ['cancelled', 'ملغي'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setOrderFilter(id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      orderFilter === id
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                        : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-500">الأولوية:</span>
              {(
                [
                  ['all', 'الكل'],
                  ['today', 'اليوم'],
                  ['soon2h', 'خلال ساعتين'],
                  ['overdue', 'متأخر'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setUrgencyFilter(id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                    urgencyFilter === id
                      ? id === 'overdue'
                        ? 'bg-red-600 text-white'
                        : id === 'soon2h'
                          ? 'bg-amber-600 text-white'
                          : 'bg-[#0B57D0] text-white'
                      : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {orderViewMode === 'kanban' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              {(
                [
                  {id: 'pending', title: 'جديدة', tone: 'border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/15'},
                  {id: 'received', title: 'تم الاستلام', tone: 'border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/15'},
                  {id: 'ready', title: 'جاهز للاستلام', tone: 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/15'},
                  {id: 'delivered', title: 'تم التسليم', tone: 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60'},
                ] as const
              ).map((col) => {
                const colOrders = filteredOrders.filter((o) => o.status === col.id);
                return (
                  <div key={col.id} className={`rounded-xl border p-3 space-y-2.5 ${col.tone}`}>
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        {col.title}
                      </h4>
                      <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                        {colOrders.length}
                      </span>
                    </div>
                    {colOrders.length === 0 ? (
                      <div className="text-[11px] text-slate-400 text-center py-6">لا توجد طلبات</div>
                    ) : (
                      <div className="space-y-2 max-h-[60vh] overflow-y-auto">
                        {colOrders.map((order) => {
                          const busy = updatingOrderId === order.id;
                          return (
                            <div
                              key={order.id}
                              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2 text-xs"
                            >
                              <div className="flex items-start justify-between gap-1.5">
                                <span className="font-bold text-slate-900 dark:text-white line-clamp-2">
                                  {order.fileName}
                                </span>
                                {order.pickupCode && (
                                  <span className="shrink-0 rounded bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-1.5 py-0.5 text-[10px] font-mono font-bold">
                                    {order.pickupCode}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                                <div className="font-semibold text-slate-700 dark:text-slate-200">
                                  {order.requesterName}
                                </div>
                                <div>
                                  {order.copies} نسخة{order.pagesCount ? ` · ${order.pagesCount} ص` : ''} · {order.paperSize}
                                </div>
                                <div className="text-[#0B57D0] dark:text-blue-400 font-semibold">
                                  {order.pickupLabel}
                                </div>
                              </div>
                              {canEdit && (
                                <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                                  {order.status === 'pending' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleUpdateOrderStatus(order, 'received')}
                                      className="rounded bg-[#0B57D0] px-2 py-1 text-[10px] font-bold text-white cursor-pointer disabled:opacity-50"
                                    >
                                      استلام
                                    </button>
                                  )}
                                  {(order.status === 'pending' || order.status === 'received') && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleUpdateOrderStatus(order, 'ready')}
                                      className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white cursor-pointer disabled:opacity-50"
                                    >
                                      جاهز
                                    </button>
                                  )}
                                  {order.status === 'ready' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleUpdateOrderStatus(order, 'delivered')}
                                      className="rounded bg-slate-900 dark:bg-slate-100 px-2 py-1 text-[10px] font-bold text-white dark:text-slate-900 cursor-pointer disabled:opacity-50"
                                    >
                                      تسليم
                                    </button>
                                  )}
                                  {order.status !== 'delivered' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenPreview(order, 0)}
                                      className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[10px] font-semibold cursor-pointer"
                                    >
                                      معاينة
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
              })}
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
              لا توجد طلبات طباعة في هذا التصنيف.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredOrders.map((order) => {
                const roleLabel =
                  order.requesterRole === 'student'
                    ? 'طالب'
                    : ADMIN_ROLE_LABELS[order.requesterRole as AdminRole] || 'مستخدم';
                const busy = updatingOrderId === order.id;
                const orderFiles = getOrderFiles(order);
                const hasMultipleFiles = orderFiles.length > 1;
                const activeFileIdx = Math.max(
                  0,
                  Math.min(orderFiles.length - 1, selectedFileIdxByOrder[order.id] ?? 0),
                );
                const activeFile = orderFiles[activeFileIdx];
                const activeFileHasPayload = Boolean(
                  activeFile?.driveFileId || activeFile?.hasStoredFile || activeFile?.fileUrl,
                );
                const anyFileHasPayload = orderFiles.some(
                  (f) => f.driveFileId || f.hasStoredFile || f.fileUrl,
                );
                const previewBusy = busyFileActionKey === `${order.id}:preview:${activeFileIdx}`;
                const printBusy = busyFileActionKey === `${order.id}:print:${activeFileIdx}`;

                return (
                  <div
                    key={order.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
                  >
                    {/* Header: Order Title + Status Badge */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white break-words">
                            {order.fileName}
                          </span>
                          {order.pickupCode && (
                            <span className="inline-flex items-center rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-2 py-0.5 text-[11px] font-bold font-mono tracking-wide">
                              {order.pickupCode}
                            </span>
                          )}
                          {hasMultipleFiles && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-2 py-0.5 text-[11px] font-bold text-[#0B57D0] dark:text-blue-300">
                              <FileText className="w-3 h-3" />
                              عدد الملفات: {orderFiles.length}
                            </span>
                          )}
                        </div>

                        {/* Full Sender Details + Small Direct Chat Icon */}
                        <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-2.5 space-y-1.5 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-slate-500">المرسل:</span>
                            <span className="font-bold text-slate-900 dark:text-white">
                              {order.requesterName}
                            </span>
                            <span className="rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                              {roleLabel}
                            </span>
                            {order.gradeId ? (
                              <span className="rounded bg-indigo-50 dark:bg-indigo-950/50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                {getGradeName(order.gradeId)}
                              </span>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleOpenChatWithSender(order)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#0B57D0]/10 text-[#0B57D0] hover:bg-[#0B57D0] hover:text-white dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white transition-colors cursor-pointer ms-auto sm:ms-1"
                              title="محادثة مباشرة مع المرسل"
                              aria-label="محادثة مباشرة مع المرسل"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                            {order.requesterPhone ? (
                              <a
                                href={`tel:${order.requesterPhone.replace(/\s+/g, '')}`}
                                dir="ltr"
                                className="inline-flex items-center gap-1 font-mono font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                              >
                                <Phone className="w-3 h-3" />
                                {order.requesterPhone}
                              </a>
                            ) : (
                              <span className="text-slate-400">رقم الهاتف: غير مسجل</span>
                            )}
                            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                              <Clock className="w-3 h-3" />
                              وقت الطلب: {formatArabicDate(order.createdAt)}
                            </span>
                            <span className="font-bold text-[#0B57D0] dark:text-blue-400">
                              موعد الاستلام: {order.pickupLabel}
                            </span>
                          </div>
                        </div>

                        {/* Multi-file switcher + Active file details */}
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2">
                          {hasMultipleFiles && (
                            <div className="space-y-1.5 pb-2 border-b border-slate-100 dark:border-slate-800">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                                  التحكم في الملفات ({activeFileIdx + 1} من {orderFiles.length})
                                </span>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={activeFileIdx <= 0}
                                    onClick={() =>
                                      setSelectedFileIdxByOrder((prev) => ({
                                        ...prev,
                                        [order.id]: Math.max(0, activeFileIdx - 1),
                                      }))
                                    }
                                    className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                                    aria-label="الملف السابق"
                                    title="الملف السابق"
                                  >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={activeFileIdx >= orderFiles.length - 1}
                                    onClick={() =>
                                      setSelectedFileIdxByOrder((prev) => ({
                                        ...prev,
                                        [order.id]: Math.min(orderFiles.length - 1, activeFileIdx + 1),
                                      }))
                                    }
                                    className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                                    aria-label="الملف التالي"
                                    title="الملف التالي"
                                  >
                                    <ChevronLeft className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {orderFiles.map((f, idx) => {
                                  const selected = idx === activeFileIdx;
                                  return (
                                    <button
                                      key={f.id || idx}
                                      type="button"
                                      onClick={() =>
                                        setSelectedFileIdxByOrder((prev) => ({
                                          ...prev,
                                          [order.id]: idx,
                                        }))
                                      }
                                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer max-w-full ${
                                        selected
                                          ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                                          : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                                      }`}
                                    >
                                      <span className="font-mono text-[10px] opacity-80">{idx + 1}.</span>
                                      <span className="truncate max-w-[160px]">{f.fileName}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Active file metadata */}
                          {activeFile && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 dark:text-white min-w-0">
                                <FileText className="w-3.5 h-3.5 text-[#0B57D0] shrink-0" />
                                <span className="truncate max-w-[260px] sm:max-w-[380px]">
                                  {activeFile.fileName}
                                </span>
                              </span>
                              <span className="rounded bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                                {getFileTypeLabel(activeFile.fileMimeType, activeFile.fileName)}
                              </span>
                              {activeFile.fileSizeBytes ? (
                                <span className="font-mono text-[11px] text-slate-500">
                                  {formatFileSize(activeFile.fileSizeBytes)}
                                </span>
                              ) : null}
                            </div>
                          )}

                          {/* Print specifications */}
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 pt-0.5">
                            <span className="font-semibold">عدد النسخ: {order.copies}</span>
                            {order.pagesCount ? <span>· الصفحات: {order.pagesCount}</span> : null}
                            <span>· الألوان: {order.colorMode === 'color' ? 'ألوان' : 'أبيض وأسود'}</span>
                            <span>· الوجه: {order.sides === 'double' ? 'وش وظهر' : 'وش واحد'}</span>
                            <span>· المقاس: {order.paperSize}</span>
                          </div>
                        </div>

                        {order.notes && (
                          <div className="text-xs text-slate-700 dark:text-slate-300 bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-900/50 rounded-lg px-2.5 py-1.5">
                            <span className="font-bold">ملاحظة المرسل:</span> {order.notes}
                          </div>
                        )}
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold shrink-0 ${getStatusBadgeClass(
                          order.status,
                        )}`}
                      >
                        {order.status === 'ready' || order.status === 'delivered' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                        {PRINT_STATUS_LABELS[order.status]}
                      </span>
                    </div>

                    {/* File Actions Row — STRICTLY 2 buttons ONLY: فتح ومعاينة + طباعة (NO download button) */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      {order.libraryName && isFullAdmin && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                          <Printer className="w-3 h-3 text-[#0B57D0]" />
                          {order.libraryName}
                        </span>
                      )}
                      {isFullAdmin && order.drivePath && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/40 px-2 py-1 text-[11px] font-mono text-[#0B57D0] dark:text-blue-300">
                          <FolderOpen className="w-3 h-3 shrink-0" />
                          {order.drivePath}
                          {order.driveFileId && ' ✓'}
                        </span>
                      )}

                      {order.status !== 'delivered' && activeFileHasPayload && (
                        <>
                          <button
                            type="button"
                            disabled={previewBusy || printBusy}
                            onClick={() => void handleOpenPreview(order, activeFileIdx)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0] bg-white dark:bg-slate-900 px-3.5 py-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer disabled:opacity-60"
                          >
                            {previewBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                            فتح ومعاينة
                          </button>
                          <button
                            type="button"
                            disabled={printBusy || previewBusy}
                            onClick={() => void handlePrintFile(order, activeFileIdx)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-60"
                          >
                            {printBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Printer className="w-3.5 h-3.5" />
                            )}
                            طباعة
                          </button>
                        </>
                      )}

                      {order.status === 'delivered' && !anyFileHasPayload && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          <Trash2 className="w-3 h-3" />
                          تم حذف الملف تلقائيًا بعد التسليم
                        </span>
                      )}

                      {isFullAdmin && order.status !== 'delivered' && order.hasStoredFile && !order.driveFileId && (
                        <button
                          type="button"
                          disabled={archivingDriveId === order.id}
                          onClick={() => void handleArchiveOrderToDrive(order)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/80 dark:bg-blue-950/40 px-3 py-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100/70 cursor-pointer disabled:opacity-60"
                        >
                          {archivingDriveId === order.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CloudUpload className="w-3.5 h-3.5" />
                          )}
                          {archivingDriveId === order.id ? 'جاري الحفظ...' : 'حفظ في مجلد Drive'}
                        </button>
                      )}
                    </div>

                    {canEdit && (
                      <div className="space-y-2 pt-1">
                        <div className="flex flex-wrap gap-1.5">
                          {activeQuickReplies.map((reply) => (
                            <button
                              key={reply}
                              type="button"
                              onClick={() =>
                                setNoteDrafts((prev) => ({...prev, [order.id]: reply}))
                              }
                              className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-blue-50 hover:text-[#0B57D0] dark:hover:bg-blue-950/40 cursor-pointer"
                            >
                              {reply}
                            </button>
                          ))}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            type="number"
                            min={0}
                            step="0.5"
                            placeholder={order.estimatedPrice ? `التكلفة (${order.estimatedPrice} ج.م)` : 'التكلفة التقديرية (ج.م)'}
                            value={priceDrafts[order.id] ?? (order.estimatedPrice !== undefined ? String(order.estimatedPrice) : '')}
                            onChange={(e) => setPriceDrafts((prev) => ({...prev, [order.id]: e.target.value}))}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
                          />
                          <input
                            type="text"
                            maxLength={400}
                            placeholder="ملاحظة للمرسل (تصل مع الإشعار)..."
                            value={noteDrafts[order.id] ?? order.libraryNote ?? ''}
                            onChange={(e) => setNoteDrafts((prev) => ({...prev, [order.id]: e.target.value}))}
                            className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                          />
                        </div>
                      </div>
                    )}

                    {canEdit && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {order.status === 'pending' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateOrderStatus(order, 'received')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
                          >
                            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                            تم الاستلام وجاري الطباعة
                          </button>
                        )}
                        {(order.status === 'pending' || order.status === 'received') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateOrderStatus(order, 'ready')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            تم الانتهاء وجاهز للاستلام
                          </button>
                        )}
                        {order.status === 'ready' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateOrderStatus(order, 'delivered')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 px-3.5 py-1.5 text-xs font-bold text-white dark:text-slate-900 disabled:opacity-60 cursor-pointer"
                          >
                            تأكيد التسليم
                          </button>
                        )}
                        {order.status !== 'cancelled' && order.status !== 'delivered' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateOrderStatus(order, 'cancelled')}
                            className="rounded-lg border border-red-200 dark:border-red-900 px-3 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                          >
                            إلغاء الطلب
                          </button>
                        )}
                        {isFullAdmin &&
                          (confirmDeleteOrderId === order.id ? (
                            <span className="inline-flex items-center gap-1 ms-auto">
                              <button
                                type="button"
                                onClick={() => void handleDeleteOrder(order)}
                                className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer"
                              >
                                تأكيد الحذف
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteOrderId(null)}
                                className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] cursor-pointer"
                              >
                                تراجع
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOrderId(order.id)}
                              className="ms-auto p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                              title="حذف الطلب"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* INNER TAB 2: LIBRARY PRODUCTS (VIEW + PRICE ONLY) */}
      {innerTab === 'products' && (
        <div className="space-y-5">
          {canEdit && (
            <form
              onSubmit={(e) => void handleSaveProduct(e)}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Plus className="w-4 h-4 text-[#0B57D0]" />
                  {editingProductId ? 'تعديل منتج' : 'إضافة منتج جديد (عرض وسعر فقط)'}
                </h3>
                <div className="flex items-center gap-2">
                  {!editingProductId && (
                    <button
                      type="button"
                      onClick={() => void handleOpenPlatformPicker()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 px-3 py-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-300 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      أضف ملزمة من المنصة
                    </button>
                  )}
                  {editingProductId && (
                    <button
                      type="button"
                      onClick={resetProductForm}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      إلغاء التعديل
                    </button>
                  )}
                </div>
              </div>

              {platformPickerOpen && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      اختر ملزمة أو كتابًا من المنصة لتعبئة بيانات المنتج
                    </span>
                    <button
                      type="button"
                      onClick={() => setPlatformPickerOpen(false)}
                      className="p-1 rounded hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="search"
                    value={platformSearch}
                    onChange={(e) => setPlatformSearch(e.target.value)}
                    placeholder="ابحث باسم الملزمة أو المادة..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                  />
                  {loadingPlatformItems ? (
                    <div className="text-xs text-slate-500 py-3 text-center">جاري تحميل الملازم...</div>
                  ) : (
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                      {platformItems
                        .filter((it) => {
                          const q = normalizeArabicSearch(platformSearch);
                          if (!q) return true;
                          return normalizeArabicSearch(`${it.title} ${it.subject}`).includes(q);
                        })
                        .slice(0, 30)
                        .map((it) => (
                          <button
                            key={it.id}
                            type="button"
                            onClick={() => {
                              setProdTitle(it.title.slice(0, 140));
                              setProdCategory('ملازم ومذكرات');
                              setProdDesc(
                                `${getGradeName(it.gradeId)} · ${it.subject}${it.pagesCount ? ` · ${it.pagesCount} صفحة` : ''}`.slice(0, 500),
                              );
                              setPlatformPickerOpen(false);
                              showToast('تمت تعبئة بيانات المنتج — أدخل السعر واضغط حفظ.', 'info');
                            }}
                            className="w-full text-right px-3 py-2 text-xs hover:bg-blue-50/70 dark:hover:bg-blue-950/30 flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                              {it.title}
                            </span>
                            <span className="text-[11px] text-slate-500 shrink-0">
                              {getGradeName(it.gradeId)} · {it.subject}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {isFullAdmin && allLibraries.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 px-3 py-2">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0">
                    المكتبة المالكة للمنتج:
                  </label>
                  <select
                    value={prodLibraryUid}
                    onChange={(e) => setProdLibraryUid(e.target.value)}
                    className="flex-1 min-w-[180px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-semibold"
                  >
                    {allLibraries.map((lib) => (
                      <option key={lib.uid} value={lib.uid}>
                        {lib.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={prodTitle}
                  onChange={(e) => setProdTitle(e.target.value)}
                  placeholder="اسم المنتج"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  required
                  value={prodCategory}
                  onChange={(e) => setProdCategory(e.target.value)}
                  placeholder="القسم (مثال: ملازم، كتب)"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  type="number"
                  required
                  min={0}
                  step="0.5"
                  value={prodPrice}
                  onChange={(e) => setProdPrice(e.target.value)}
                  placeholder="السعر"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
                <input
                  type="text"
                  value={prodCurrency}
                  onChange={(e) => setProdCurrency(e.target.value)}
                  placeholder="العملة (ج.م)"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                {prodUploadedImg || prodImg.trim() ? (
                  <img
                    src={prodUploadedImg || prodImg.trim()}
                    alt={prodTitle || 'صورة المنتج'}
                    className="h-16 w-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                  />
                ) : (
                  <div className="h-16 w-16 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center text-slate-400 shrink-0">
                    <ImagePlus className="h-5 w-5" />
                  </div>
                )}
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                    صورة المنتج (رفع مباشر من جهازك أو رابط)
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                      {compressingProdImg ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5 text-[#0B57D0] dark:text-blue-400" />}
                      {prodUploadedImg ? 'تغيير الصورة' : 'رفع صورة للمنتج'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        disabled={compressingProdImg}
                        onChange={(e) => void handleSelectProductImage(e)}
                      />
                    </label>
                    {prodUploadedImg && (
                      <button
                        type="button"
                        onClick={() => {
                          setProdUploadedImg('');
                          setProdUploadedDirty(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900 px-2.5 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        حذف الصورة
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={prodDesc}
                  onChange={(e) => setProdDesc(e.target.value)}
                  placeholder="وصف مختصر (اختياري)"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <input
                  type="url"
                  dir="ltr"
                  value={prodImg}
                  onChange={(e) => setProdImg(e.target.value)}
                  placeholder="أو رابط صورة خارجي https://... (اختياري)"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-left font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    حالة المخزون:
                  </label>
                  <select
                    value={prodStockStatus}
                    onChange={(e) => {
                      const next = e.target.value as ProductStockStatus;
                      setProdStockStatus(next);
                      setProdAvailable(next !== 'out_of_stock');
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <option value="in_stock">{PRODUCT_STOCK_LABELS.in_stock}</option>
                    <option value="low_stock">{PRODUCT_STOCK_LABELS.low_stock}</option>
                    <option value="out_of_stock">{PRODUCT_STOCK_LABELS.out_of_stock}</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingProduct ? 'جاري الحفظ...' : editingProductId ? 'حفظ التعديل' : 'إضافة المنتج'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
            {visibleProducts.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">لا توجد منتجات مضافة بعد.</div>
            ) : (
              visibleProducts.map((p) => {
                const thumb = productImageMap[p.id] || p.imageUrl || '';
                return (
                <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={p.title}
                        className="h-12 w-12 rounded-lg object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                      />
                    ) : (
                      <div className="h-12 w-12 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-400 shrink-0">
                        <ShoppingBag className="w-4 h-4" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 dark:text-white">{p.title}</span>
                      <span className="text-[11px] text-slate-500">{p.category}</span>
                      {isFullAdmin && p.libraryName && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300">
                          {p.libraryName}
                        </span>
                      )}
                      {(() => {
                        const stockKey: ProductStockStatus =
                          p.stockStatus || (p.isAvailable ? 'in_stock' : 'out_of_stock');
                        return (
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${getStockBadgeClass(stockKey)}`}>
                            {PRODUCT_STOCK_LABELS[stockKey]}
                          </span>
                        );
                      })()}
                    </div>
                    {p.description && <div className="text-xs text-slate-500">{p.description}</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-extrabold text-sm text-[#0B57D0] dark:text-blue-400">
                      {p.price} {p.currencyLabel || 'ج.م'}
                    </span>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleEditProduct(p)}
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                          title="تعديل"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        {confirmDeleteProdId === p.id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteProduct(p)}
                              className="rounded bg-red-600 px-2 py-1 text-[11px] font-bold text-white cursor-pointer"
                            >
                              تأكيد
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteProdId(null)}
                              className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteProdId(p.id)}
                            className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/30 text-red-600 cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 className="w-4 h-4" />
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
        </div>
      )}

      {/* INNER TAB 3: DIRECT MESSAGES (admins and librarians) */}
      {innerTab === 'messages' && (
        <AdminLibraryChatsPanel
          threads={chatThreads}
          actorUid={actorUid}
          actorName={actorName}
          isFullAdmin={isFullAdmin}
          canReply={canEdit}
          initialThreadId={adminActiveChatThreadId}
          showToast={showToast}
        />
      )}

      {/* INNER TAB 4: PUBLIC LIBRARY PHONE & INFO */}
      {innerTab === 'info' && (
        <form
          onSubmit={(e) => void handleSaveInfo(e)}
          className="max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4"
        >
          <div>
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">بيانات وصورة المكتبة (ظاهرة في دليل المكتبات)</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              تظهر هذه البيانات في صفحة «الطباعة والمنتجات» وفي الصفحة الخاصة بالمكتبة
              {isFullAdmin && (
                <>
                  ، كما تُحفظ ملفات الطباعة تحت <span className="font-mono">static data / المكتبات / {libName || activeLibrary.name}</span>
                </>
              )}
              .
            </p>
          </div>
          {isFullAdmin && allLibraries.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 flex flex-wrap items-center gap-3">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0">
                اختر المكتبة لتعديل بياناتها:
              </label>
              <select
                value={selectedLibUid}
                onChange={(e) => setSelectedLibUid(e.target.value)}
                className="flex-1 min-w-[200px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-semibold"
              >
                {allLibraries.map((lib) => (
                  <option key={lib.uid} value={lib.uid}>
                    {lib.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4">
            {libLogoDraft ? (
              <img
                src={libLogoDraft}
                alt={libName || 'صورة المكتبة'}
                className="h-16 w-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
              />
            ) : (
              <div className="h-16 w-16 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center text-slate-400 shrink-0">
                <Printer className="h-6 w-6" />
              </div>
            )}
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200">صورة أو شعار المكتبة (اختياري)</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                تظهر بجانب اسم المكتبة في الصفحة الرئيسية والمكتبة والطباعة. تُضغط تلقائيًا لتناسب العرض السريع.
              </p>
              {canEdit && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                    {compressingLogo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5 text-[#0B57D0] dark:text-blue-400" />}
                    {libLogoDraft ? 'تغيير الصورة' : 'رفع صورة للمكتبة'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={compressingLogo}
                      onChange={(e) => void handleSelectLibraryLogo(e)}
                    />
                  </label>
                  {libLogoDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        setLibLogoDraft('');
                        setLibLogoDirty(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900 px-2.5 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      إزالة الصورة
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold mb-1">اسم المكتبة</label>
              <input
                type="text"
                required
                disabled={!canEdit}
                value={libName}
                onChange={(e) => setLibName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm disabled:opacity-70"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">رقم تليفون المكتبة (ظاهر للكل)</label>
              <input
                type="tel"
                dir="ltr"
                disabled={!canEdit}
                value={libPhone}
                onChange={(e) => setLibPhone(e.target.value)}
                placeholder="01012345678"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-right font-mono disabled:opacity-70"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">مواعيد العمل</label>
              <input
                type="text"
                disabled={!canEdit}
                value={libHours}
                onChange={(e) => setLibHours(e.target.value)}
                placeholder="يوميًا من 9 ص إلى 9 م"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm disabled:opacity-70"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">العنوان (اختياري)</label>
            <input
              type="text"
              disabled={!canEdit}
              value={libAddress}
              onChange={(e) => setLibAddress(e.target.value)}
              placeholder="مثال: بجوار المدرسة..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm disabled:opacity-70"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">تنويه عام يظهر للطلاب (اختياري)</label>
            <textarea
              rows={2}
              disabled={!canEdit}
              value={libNotes}
              onChange={(e) => setLibNotes(e.target.value)}
              placeholder="مثال: خصم خاص على طباعة الملازم فوق 100 ورقة..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm disabled:opacity-70"
            />
          </div>
          {/* Pricing Matrix Editor */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-4 space-y-3">
            <div>
              <h4 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                أسعار الطباعة (تُستخدم لحساب التكلفة التقديرية تلقائيًا للطلاب)
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                السعر للورقة الواحدة بالجنيه المصري (A4 كأساس).
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">أبيض وأسود (وش)</label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.25"
                  disabled={!canEdit}
                  value={libPricing.bwSingle}
                  onChange={(e) => setLibPricing((p) => ({...p, bwSingle: Number(e.target.value) || 0}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">أبيض وأسود (وش وظهر)</label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.25"
                  disabled={!canEdit}
                  value={libPricing.bwDouble}
                  onChange={(e) => setLibPricing((p) => ({...p, bwDouble: Number(e.target.value) || 0}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">ألوان (وش)</label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.25"
                  disabled={!canEdit}
                  value={libPricing.colorSingle}
                  onChange={(e) => setLibPricing((p) => ({...p, colorSingle: Number(e.target.value) || 0}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">ألوان (وش وظهر)</label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.25"
                  disabled={!canEdit}
                  value={libPricing.colorDouble}
                  onChange={(e) => setLibPricing((p) => ({...p, colorDouble: Number(e.target.value) || 0}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">معامل مقاس A3</label>
                <input
                  type="number"
                  min={0.1}
                  max={10}
                  step="0.05"
                  disabled={!canEdit}
                  value={libPricing.a3Multiplier}
                  onChange={(e) => setLibPricing((p) => ({...p, a3Multiplier: Number(e.target.value) || 1}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">معامل مقاس A5</label>
                <input
                  type="number"
                  min={0.1}
                  max={10}
                  step="0.05"
                  disabled={!canEdit}
                  value={libPricing.a5Multiplier}
                  onChange={(e) => setLibPricing((p) => ({...p, a5Multiplier: Number(e.target.value) || 1}))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          </div>

          {/* Quick Replies Editor */}
          <div>
            <label className="block text-xs font-semibold mb-1">
              ردود سريعة للطلبات (سطر لكل رد — حتى 20 ردًا)
            </label>
            <textarea
              rows={3}
              disabled={!canEdit}
              value={libQuickRepliesText}
              onChange={(e) => setLibQuickRepliesText(e.target.value)}
              placeholder={DEFAULT_QUICK_REPLIES.join('\n')}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs leading-relaxed disabled:opacity-70"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={libPrintEnabled}
              onChange={(e) => setLibPrintEnabled(e.target.checked)}
              className="w-4 h-4 accent-[#0B57D0]"
            />
            تفعيل استقبال طلبات الطباعة الجديدة
          </label>
          {canEdit && (
            <div>
              <button
                type="submit"
                disabled={savingInfo}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {savingInfo ? 'جاري الحفظ...' : 'حفظ ونشر بيانات المكتبة'}
              </button>
            </div>
          )}
        </form>
      )}
      {/* In-app Print Preview & Direct Print Modal — NO download button */}
      {previewState && (() => {
        const modalFiles = getOrderFiles(previewState.order);
        const modalFile = modalFiles[previewState.fileIndex] ?? modalFiles[0];
        const hasPrev = previewState.fileIndex > 0;
        const hasNext = previewState.fileIndex < modalFiles.length - 1;
        const isImg = previewState.mimeType.toLowerCase().startsWith('image/');
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-[2px] p-3 sm:p-6">
            <div className="w-full max-w-4xl h-[88vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                      {modalFile?.fileName || previewState.order.fileName}
                    </h3>
                    {modalFiles.length > 1 && (
                      <span className="shrink-0 rounded bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300 font-mono">
                        {previewState.fileIndex + 1}/{modalFiles.length}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {previewState.order.requesterName} · {previewState.order.copies} نسخة ·{' '}
                    {previewState.order.colorMode === 'color' ? 'ألوان' : 'أبيض وأسود'} ·{' '}
                    {previewState.order.sides === 'double' ? 'وش وظهر' : 'وش واحد'} ·{' '}
                    {previewState.order.paperSize}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {modalFiles.length > 1 && (
                    <div className="inline-flex items-center gap-1 me-1">
                      <button
                        type="button"
                        disabled={!hasPrev || Boolean(busyFileActionKey)}
                        onClick={() => void handleOpenPreview(previewState.order, previewState.fileIndex - 1)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                        aria-label="الملف السابق"
                        title="الملف السابق"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!hasNext || Boolean(busyFileActionKey)}
                        onClick={() => void handleOpenPreview(previewState.order, previewState.fileIndex + 1)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                        aria-label="الملف التالي"
                        title="الملف التالي"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {!previewState.isDriveEmbed && (
                    <button
                      type="button"
                      onClick={() =>
                        printResolvedBlob(
                          previewState.url,
                          previewState.mimeType,
                          modalFile?.fileName || previewState.order.fileName,
                          false,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      طباعة
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={closePreview}
                    className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    aria-label="إغلاق المعاينة"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {previewState.printHint && previewState.isDriveEmbed && (
                <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/60 text-xs font-semibold text-amber-800 dark:text-amber-300 shrink-0">
                  اضغط على أيقونة الطباعة داخل عارض الملف بالأعلى أو اضغط Ctrl+P للطباعة مباشرة.
                </div>
              )}

              <div className="flex-1 bg-slate-100 dark:bg-slate-950 min-h-0 flex items-center justify-center overflow-auto">
                {isImg && !previewState.isDriveEmbed ? (
                  <img
                    src={previewState.url}
                    alt={modalFile?.fileName || previewState.order.fileName}
                    className="max-w-full max-h-full object-contain"
                  />
                ) : (
                  <iframe
                    title={modalFile?.fileName || previewState.order.fileName}
                    src={previewState.url}
                    className="w-full h-full border-0"
                    allow="autoplay"
                  />
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
