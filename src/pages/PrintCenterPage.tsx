import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Link, useParams, useSearchParams} from 'react-router-dom';
import {scrollPageToTop} from '../utils/scroll';
import {
  ArrowRight,
  Calculator,
  CheckCircle2,
  ChevronLeft,
  Clock,
  CloudUpload,
  Download,
  ExternalLink,
  FileUp,
  FolderOpen,
  Link2,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Printer,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {db, getDriveAccessToken} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {countPdfPages} from '../utils/pdfPageCount';
import {
  DEFAULT_LIBRARY_PRICING,
  PRINT_STATUS_LABELS,
  PRODUCT_STOCK_LABELS,
  type LibraryChatThread,
  type LibraryPricing,
  type LibraryProduct,
  type LibraryProductImage,
  type LibraryProfileDoc,
  type LibraryProfileImage,
  type PrintColorMode,
  type PrintOrder,
  type PrintOrderFile,
  type PrintOrderFileItem,
  type PrintOrderStatus,
  type PrintPaperSize,
  type PrintSides,
  type ProductStockStatus,
  type UserRoleTag,
} from '../types';
import {buildLibraryChatThreadId, dispatchOpenLibraryChat, getFileTypeLabel, getOrderFiles} from '../utils/printFiles';
import {formatArabicDate, normalizeArabicSearch} from '../utils/arabic';
import {triggerPushForPrintOrder} from '../utils/browserNotifications';
import {
  buildResolvedLibraries,
  doesProductBelongToLibrary,
  formatTelUrl,
  type ResolvedLibrary,
} from '../utils/libraries';
import {
  DriveAuthExpiredError,
  getLibraryPrintDrivePath,
  uploadFileToDrive,
  uploadPrintFileViaServerResumable,
} from '../utils/googleDrive';
import {useSEO} from '../utils/seo';

type DetailTab = 'upload' | 'products' | 'orders';

const MAX_DIRECT_BYTES = 650 * 1024; // ~650 KB raw file => < 890 KB base64 inside 1 MB Firestore doc

function defaultPickupInput(): string {
  const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatPickupArabic(ms: number): string {
  return new Date(ms).toLocaleString('ar-EG', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read_failed'));
    reader.readAsDataURL(file);
  });
}

async function compressImageIfNeeded(
  file: File,
): Promise<{dataUrl: string; mimeType: string; sizeBytes: number}> {
  if (file.size <= MAX_DIRECT_BYTES) {
    const dataUrl = await readFileAsDataUrl(file);
    return {dataUrl, mimeType: file.type || 'image/jpeg', sizeBytes: file.size};
  }
  const rawUrl = await readFileAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('img_failed'));
    el.src = rawUrl;
  });

  const maxDim = 1600;
  let {width, height} = img;
  if (width > maxDim || height > maxDim) {
    const ratio = Math.min(maxDim / width, maxDim / height);
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  for (const quality of [0.8, 0.65, 0.5, 0.35]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const approxBytes = Math.ceil(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
    if (approxBytes <= MAX_DIRECT_BYTES) {
      return {dataUrl, mimeType: 'image/jpeg', sizeBytes: approxBytes};
    }
  }
  throw new Error('too_large_after_compress');
}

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

function generatePickupCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return `P-${code}`;
}

function calculateEstimatedPrintPrice(params: {
  pricing: LibraryPricing;
  pagesCount: number;
  copies: number;
  colorMode: PrintColorMode;
  sides: PrintSides;
  paperSize: PrintPaperSize;
}): number {
  const {pricing, pagesCount, copies, colorMode, sides, paperSize} = params;
  if (!Number.isFinite(pagesCount) || pagesCount <= 0 || !Number.isFinite(copies) || copies <= 0) {
    return 0;
  }
  const sheets = sides === 'double' ? Math.ceil(pagesCount / 2) : pagesCount;
  const unitPrice =
    colorMode === 'color'
      ? sides === 'double'
        ? pricing.colorDouble
        : pricing.colorSingle
      : sides === 'double'
        ? pricing.bwDouble
        : pricing.bwSingle;
  const sizeMultiplier =
    paperSize === 'A3'
      ? pricing.a3Multiplier
      : paperSize === 'A5'
        ? pricing.a5Multiplier
        : 1;
  return Math.round(sheets * unitPrice * sizeMultiplier * copies * 100) / 100;
}

export const PrintCenterPage: React.FC = () => {
  const {libraryUid: routeLibraryUid} = useParams<{libraryUid?: string}>();
  const [searchParams] = useSearchParams();
  const prefillQueryUrl = (searchParams.get('fileUrl') || '').trim();
  const prefillQueryName = (searchParams.get('fileName') || '').trim();
  const prefillQueryPages = Number(searchParams.get('pages') || '');
  const safePrefillQueryUrl = /^https?:\/\//i.test(prefillQueryUrl) ? prefillQueryUrl.slice(0, 1000) : '';
  const safePrefillQueryString = useMemo(() => {
    const sp = new URLSearchParams();
    if (safePrefillQueryUrl) sp.set('fileUrl', safePrefillQueryUrl);
    if (prefillQueryName) sp.set('fileName', prefillQueryName.slice(0, 180));
    if (Number.isFinite(prefillQueryPages) && prefillQueryPages > 0) {
      sp.set('pages', String(Math.min(5000, Math.round(prefillQueryPages))));
    }
    const str = sp.toString();
    return str ? `?${str}` : '';
  }, [safePrefillQueryUrl, prefillQueryName, prefillQueryPages]);
  const {
    user,
    authReady,
    profile,
    adminRole,
    isLibrarian,
    isFullAdmin,
    publicStaff,
    adminDisplayName,
    libraryInfo,
    libraryLogoUrl,
    driveConnected,
    connectGoogleDrive,
    loginWithGoogle,
    showToast,
    isViewAsSandbox,
  } = useApp();

  // Per-library directory data
  const [libraryProfiles, setLibraryProfiles] = useState<LibraryProfileDoc[]>([]);
  const [libraryImages, setLibraryImages] = useState<Record<string, string>>({});
  const [loadingProfiles, setLoadingProfiles] = useState(true);

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'libraryProfiles'), limit(100)),
      (snap) => {
        setLibraryProfiles(snap.docs.map((d) => d.data() as LibraryProfileDoc));
        setLoadingProfiles(false);
      },
      () => {
        setLibraryProfiles([]);
        setLoadingProfiles(false);
      },
    );
    return unsub;
  }, []);

  // Lazy-load isolated library logos/photos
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

  const libraries = useMemo<ResolvedLibrary[]>(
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

  const selectedLibrary = useMemo<ResolvedLibrary | null>(() => {
    if (!routeLibraryUid) return null;
    return libraries.find((l) => l.uid === routeLibraryUid) || null;
  }, [libraries, routeLibraryUid]);

  useSEO({
    title: selectedLibrary ? `${selectedLibrary.name} — المكتبات` : 'المكتبات — كل المكتبات المتاحة',
    description: selectedLibrary
      ? `تصفح منتجات ${selectedLibrary.name} وأرسل ملفاتك للطباعة مباشرة وتواصل عبر الهاتف أو المحادثة المباشرة.`
      : 'دليل مكتبات الطباعة المعتمدة: تصفح كل المكتبات ببياناتها الأساسية ووسائل التواصل واضغط على أي مكتبة لرفع ملفاتك وعرض منتجاتها.',
    path: selectedLibrary ? `/print/${selectedLibrary.uid}` : '/print',
  });

  // Detail page state
  const [detailTab, setDetailTab] = useState<DetailTab>(isLibrarian ? 'products' : 'upload');
  const [products, setProducts] = useState<LibraryProduct[]>([]);
  const [productImageMap, setProductImageMap] = useState<Record<string, string>>({});
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [productCategory, setProductCategory] = useState('all');

  const [myOrders, setMyOrders] = useState<PrintOrder[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [myChats, setMyChats] = useState<LibraryChatThread[]>([]);

  // Upload-only print order form state (supports multiple files per order + prefilled library link)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [prefilledFileUrl, setPrefilledFileUrl] = useState<string>(() => safePrefillQueryUrl);
  const [fileName, setFileName] = useState<string>(() => prefillQueryName.slice(0, 180));
  const [pagesCount, setPagesCount] = useState<string>(() =>
    Number.isFinite(prefillQueryPages) && prefillQueryPages > 0
      ? String(Math.min(5000, Math.round(prefillQueryPages)))
      : '',
  );
  const [copies, setCopies] = useState(1);
  const [colorMode, setColorMode] = useState<PrintColorMode>('bw');
  const [sides, setSides] = useState<PrintSides>('single');
  const [paperSize, setPaperSize] = useState<PrintPaperSize>('A4');
  const [pickupValue, setPickupValue] = useState<string>(() => defaultPickupInput());
  const [requesterPhone, setRequesterPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadFileStatus, setUploadFileStatus] = useState<string>('');

  useEffect(() => {
    if (safePrefillQueryUrl) setPrefilledFileUrl(safePrefillQueryUrl);
    if (prefillQueryName) setFileName((prev) => prev || prefillQueryName.slice(0, 180));
    if (Number.isFinite(prefillQueryPages) && prefillQueryPages > 0) {
      setPagesCount((prev) => prev || String(Math.min(5000, Math.round(prefillQueryPages))));
    }
  }, [safePrefillQueryUrl, prefillQueryName, prefillQueryPages]);

  useEffect(() => {
    setDetailTab(isLibrarian ? 'products' : 'upload');
    setProductSearch('');
    setProductCategory('all');
  }, [routeLibraryUid, isLibrarian]);

  useEffect(() => {
    if (profile?.phone && !requesterPhone) {
      setRequesterPhone(profile.phone);
    }
  }, [profile?.phone, requesterPhone]);

  // Fetch products only on the library detail view
  useEffect(() => {
    if (!routeLibraryUid) {
      setProducts([]);
      setLoadingProducts(false);
      return;
    }
    setLoadingProducts(true);
    const unsub = onSnapshot(
      query(collection(db, 'libraryProducts'), limit(150)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<LibraryProduct, 'id'>)}))
          .sort((a, b) => a.orderIndex - b.orderIndex || a.title.localeCompare(b.title, 'ar'));
        setProducts(list);
        setLoadingProducts(false);
      },
      () => {
        setProducts([]);
        setLoadingProducts(false);
      },
    );
    return unsub;
  }, [routeLibraryUid]);

  const libraryProducts = useMemo(() => {
    if (!routeLibraryUid) return [];
    return products.filter((p) =>
      doesProductBelongToLibrary(p, routeLibraryUid, libraries.length),
    );
  }, [products, routeLibraryUid, libraries.length]);

  // Lazy-load product images only for products shown inside the selected library
  useEffect(() => {
    if (!routeLibraryUid) return;
    let active = true;
    const toFetch = libraryProducts.filter((p) => p.hasImage && !productImageMap[p.id]);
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
          // Non-blocking image fetch
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [routeLibraryUid, libraryProducts, productImageMap]);

  // Live user orders (used for badge count + detail page orders tab)
  const userUid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !userUid || isLibrarian) {
      setMyOrders([]);
      setLoadingOrders(false);
      return;
    }
    setLoadingOrders(true);
    const q = query(
      collection(db, 'printOrders'),
      where('requesterUid', '==', userUid),
      orderBy('createdAt', 'desc'),
      limit(60),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setMyOrders(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)})));
        setLoadingOrders(false);
      },
      () => {
        const fallbackUnsub = onSnapshot(
          query(collection(db, 'printOrders'), where('requesterUid', '==', userUid), limit(60)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)}))
              .sort((a, b) => (b.createdAt?.seconds ?? 0) - (a.createdAt?.seconds ?? 0));
            setMyOrders(list);
            setLoadingOrders(false);
          },
          () => {
            setMyOrders([]);
            setLoadingOrders(false);
          },
        );
        return fallbackUnsub;
      },
    );
    return unsub;
  }, [authReady, userUid, isLibrarian]);

  // Live user chats (for unread badge)
  useEffect(() => {
    if (!authReady || !userUid || isLibrarian) {
      setMyChats([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'libraryChatThreads'), where('userUid', '==', userUid), limit(50)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LibraryChatThread)
          .sort((a, b) => (b.updatedAt?.seconds ?? 0) - (a.updatedAt?.seconds ?? 0));
        setMyChats(list);
      },
      () => setMyChats([]),
    );
    return unsub;
  }, [authReady, userUid, isLibrarian]);

  const libraryOrders = useMemo(() => {
    if (!routeLibraryUid) return myOrders;
    return myOrders.filter((o) => {
      if (o.libraryUid) return o.libraryUid === routeLibraryUid;
      return routeLibraryUid === 'main' || libraries.length <= 1;
    });
  }, [myOrders, routeLibraryUid, libraries.length]);

  const activeOrderCountForLibrary = useMemo(
    () =>
      libraryOrders.filter(
        (o) => o.status === 'pending' || o.status === 'received' || o.status === 'ready',
      ).length,
    [libraryOrders],
  );

  const productCategories = useMemo(() => {
    const set = new Set<string>();
    for (const p of libraryProducts) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return Array.from(set);
  }, [libraryProducts]);

  const filteredProducts = useMemo(() => {
    const q = normalizeArabicSearch(productSearch);
    return libraryProducts.filter((p) => {
      if (productCategory !== 'all' && p.category.trim() !== productCategory) return false;
      if (q) {
        const hay = normalizeArabicSearch(`${p.title} ${p.category} ${p.description || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [libraryProducts, productCategory, productSearch]);

  const unreadByLibrary = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of myChats) {
      map.set(t.libraryUid, (map.get(t.libraryUid) || 0) + (t.unreadForUser || 0));
    }
    return map;
  }, [myChats]);

  const targetDrivePathSegments = useMemo(
    () => (selectedLibrary ? getLibraryPrintDrivePath(selectedLibrary.name) : []),
    [selectedLibrary],
  );
  const targetDrivePathLabel = useMemo(
    () =>
      targetDrivePathSegments.length > 0
        ? `static data / ${targetDrivePathSegments.join(' / ')}`
        : '',
    [targetDrivePathSegments],
  );

  const activePricing = useMemo<LibraryPricing>(
    () => selectedLibrary?.pricing || DEFAULT_LIBRARY_PRICING,
    [selectedLibrary?.pricing],
  );

  const parsedPagesCount = useMemo(() => {
    const n = Number(pagesCount);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(5000, Math.round(n));
  }, [pagesCount]);

  const estimatedTotalPrice = useMemo(
    () =>
      calculateEstimatedPrintPrice({
        pricing: activePricing,
        pagesCount: parsedPagesCount,
        copies,
        colorMode,
        sides,
        paperSize,
      }),
    [activePricing, parsedPagesCount, copies, colorMode, sides, paperSize],
  );

  const MAX_ORDER_FILES = 15;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const incomingList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (incomingList.length === 0) return;

    setSelectedFiles((prev) => {
      const merged = [...prev];
      for (const f of incomingList) {
        if (merged.length >= MAX_ORDER_FILES) break;
        const dup = merged.some(
          (x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified,
        );
        if (!dup) merged.push(f);
      }
      if (prev.length + incomingList.length > MAX_ORDER_FILES) {
        showToast(`يمكن رفع حتى ${MAX_ORDER_FILES} ملفًا في الطلب الواحد.`, 'info');
      }
      if (!fileName.trim() && merged.length > 0) {
        setFileName(
          merged.length === 1
            ? merged[0].name.slice(0, 180)
            : `${merged[0].name} (+${merged.length - 1} ملفات)`.slice(0, 180),
        );
      }
      return merged;
    });

    const hadExistingFiles = selectedFiles.length > 0;
    const pdfs = incomingList.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    if (pdfs.length > 0) {
      void (async () => {
        let totalPages = 0;
        let countedAny = false;
        for (const pdf of pdfs) {
          const n = await countPdfPages(pdf);
          if (n && n > 0) {
            totalPages += n;
            countedAny = true;
          }
        }
        if (countedAny && totalPages > 0) {
          setPagesCount((prev) => {
            const existing = Number(prev) || 0;
            const nextVal = existing > 0 && hadExistingFiles ? existing + totalPages : totalPages;
            return String(Math.min(5000, nextVal));
          });
          showToast(`تم حساب عدد الصفحات تلقائيًا: ${totalPages} صفحة لحساب السعر بدقة.`, 'success');
        }
      })();
    }
  };

  const handleRemoveSelectedFile = (idx: number) => {
    setSelectedFiles((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length === 0) {
        setFileName('');
        setPagesCount('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
      return next;
    });
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLibrary) return;
    if (!user) {
      await loginWithGoogle();
      return;
    }
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم إرسال أو حفظ طلبات الطباعة عند الخروج.', 'info');
      return;
    }
    if (!selectedLibrary.printEnabled) {
      showToast('استقبال طلبات الطباعة متوقف مؤقتًا من هذه المكتبة.', 'error');
      return;
    }
    if (selectedFiles.length === 0 && !prefilledFileUrl) {
      showToast('يرجى اختيار ملف واحد على الأقل من جهازك لرفعه للطباعة.', 'error');
      return;
    }
    const cleanOrderTitle = (
      fileName.trim() ||
      (selectedFiles.length === 1
        ? selectedFiles[0].name
        : selectedFiles.length > 1
          ? `${selectedFiles[0].name} (+${selectedFiles.length - 1} ملفات)`
          : 'ملف من مكتبة المنصة')
    ).slice(0, 180);
    const pickupMs = new Date(pickupValue).getTime();
    if (!Number.isFinite(pickupMs) || pickupMs < Date.now() - 5 * 60 * 1000) {
      showToast('اختر موعد استلام صحيحًا في المستقبل.', 'error');
      return;
    }

    setSubmitting(true);
    setUploadProgress(null);
    setUploadFileStatus('');

    try {
      const orderRef = doc(collection(db, 'printOrders'));
      const requesterRole: UserRoleTag = adminRole ?? 'student';
      const requesterName = (
        adminRole
          ? adminDisplayName || user.displayName || 'مستخدم'
          : profile?.displayName || user.displayName || 'طالب'
      )
        .trim()
        .slice(0, 120);
      const pickupLabel = formatPickupArabic(pickupMs).slice(0, 120);
      const pickupCode = generatePickupCode();

      const uploadedItems: PrintOrderFileItem[] = [];
      let drivePathForOrder = targetDrivePathLabel;
      let anyDriveUploaded = false;
      const usingPrefilledLink = selectedFiles.length === 0 && Boolean(prefilledFileUrl);
      const totalFiles = selectedFiles.length;

      let activeDriveToken = usingPrefilledLink ? null : getDriveAccessToken();
      let serverIdToken: string | null = null;

      for (let i = 0; i < totalFiles; i++) {
        const currentFile = selectedFiles[i];
        const itemDocId = i === 0 ? orderRef.id : `${orderRef.id}__${i}`;
        const itemCleanName = (totalFiles === 1 ? cleanOrderTitle : currentFile.name).slice(0, 180);

        if (totalFiles > 1) {
          setUploadFileStatus(`جاري رفع الملف ${i + 1} من ${totalFiles}: ${currentFile.name}`);
        } else {
          setUploadFileStatus(`جاري رفع: ${currentFile.name}`);
        }

        let uploadedDriveFile: {
          fileId: string;
          viewUrl: string;
          sizeBytes: number;
          mimeType: string;
          drivePathLabel: string;
        } | null = null;
        let preparedLocalFile: {dataUrl: string; mimeType: string; sizeBytes: number} | null = null;

        // 1) If browser has an active Google Drive token, upload directly (resumable for > 4 MB => any size)
        if (activeDriveToken) {
          try {
            setUploadProgress(5);
            const driveRes = await uploadFileToDrive({
              file: currentFile,
              folderSegments: targetDrivePathSegments,
              accessToken: activeDriveToken,
              onProgress: (pct) => setUploadProgress(pct),
            });
            uploadedDriveFile = {
              fileId: driveRes.fileId,
              viewUrl: driveRes.viewUrl,
              sizeBytes: currentFile.size,
              mimeType: driveRes.mimeType,
              drivePathLabel: `static data / ${driveRes.drivePathLabel}`,
            };
          } catch (driveErr) {
            if (driveErr instanceof DriveAuthExpiredError) {
              activeDriveToken = null;
              showToast('انتهت جلسة Google Drive. سيتم استخدام الرفع التلقائي السحابي.', 'info');
            } else {
              throw driveErr;
            }
          }
        }

        // 2) Otherwise use server-authorized resumable upload to Google Drive (supports arbitrary file sizes!)
        if (!uploadedDriveFile) {
          try {
            if (!serverIdToken) serverIdToken = await user.getIdToken();
            setUploadProgress(3);
            const serverDriveRes = await uploadPrintFileViaServerResumable({
              file: currentFile,
              libraryName: selectedLibrary.name,
              idToken: serverIdToken,
              onProgress: (pct) => setUploadProgress(pct),
            });
            if (serverDriveRes) {
              uploadedDriveFile = {
                fileId: serverDriveRes.fileId,
                viewUrl: serverDriveRes.viewUrl,
                sizeBytes: currentFile.size,
                mimeType: serverDriveRes.mimeType,
                drivePathLabel: serverDriveRes.drivePathLabel,
              };
            } else {
              setUploadProgress(null);
            }
          } catch (srvErr) {
            setUploadProgress(null);
            if (!currentFile.type.startsWith('image/') && currentFile.size > MAX_DIRECT_BYTES) {
              throw srvErr;
            }
          }
        }

        // 3) Fallback for small files when server Drive service account is not configured yet
        if (!uploadedDriveFile) {
          if (currentFile.type.startsWith('image/')) {
            preparedLocalFile = await compressImageIfNeeded(currentFile);
          } else {
            if (currentFile.size > MAX_DIRECT_BYTES) {
              showToast(
                isFullAdmin
                  ? `الملف «${currentFile.name}» كبير على الرفع المباشر. اربط Google Drive بالأعلى أو فعّل حساب الخدمة على الخادم.`
                  : `حجم الملف «${currentFile.name}» كبير للرفع حاليًا. يرجى اختيار ملف أصغر من 650 KB أو الانتظار حتى تفعيل خدمة الرفع السحابي.`,
                'error',
              );
              setSubmitting(false);
              setUploadProgress(null);
              setUploadFileStatus('');
              return;
            }
            const dataUrl = await readFileAsDataUrl(currentFile);
            preparedLocalFile = {
              dataUrl,
              mimeType: currentFile.type || 'application/octet-stream',
              sizeBytes: currentFile.size,
            };
          }

          await setDoc(doc(db, 'printOrderFiles', itemDocId), {
            orderId: orderRef.id,
            requesterUid: user.uid,
            fileName: itemCleanName,
            mimeType: preparedLocalFile.mimeType.slice(0, 120),
            dataUrl: preparedLocalFile.dataUrl,
            sizeBytes: preparedLocalFile.sizeBytes,
            createdAt: serverTimestamp(),
          });
        }

        if (uploadedDriveFile) {
          anyDriveUploaded = true;
          drivePathForOrder = uploadedDriveFile.drivePathLabel;
          uploadedItems.push({
            id: itemDocId,
            fileName: itemCleanName,
            fileUrl: uploadedDriveFile.viewUrl.slice(0, 1000),
            driveFileId: uploadedDriveFile.fileId.slice(0, 128),
            fileMimeType: uploadedDriveFile.mimeType.slice(0, 120),
            fileSizeBytes: uploadedDriveFile.sizeBytes,
            hasStoredFile: false,
          });
        } else if (preparedLocalFile) {
          uploadedItems.push({
            id: itemDocId,
            fileName: itemCleanName,
            fileMimeType: preparedLocalFile.mimeType.slice(0, 120),
            fileSizeBytes: preparedLocalFile.sizeBytes,
            hasStoredFile: true,
          });
        }
      }

      const firstItem = uploadedItems[0];
      const totalBytes = uploadedItems.reduce((acc, f) => acc + (f.fileSizeBytes || 0), 0);

      const orderPayload: Record<string, unknown> = {
        requesterUid: user.uid,
        requesterName,
        requesterRole,
        libraryUid: selectedLibrary.uid,
        libraryName: selectedLibrary.name.slice(0, 120),
        fileName: cleanOrderTitle,
        fileSource: usingPrefilledLink ? 'link' : 'upload',
        hasStoredFile: usingPrefilledLink ? false : Boolean(firstItem?.hasStoredFile),
        copies: Math.max(1, Math.min(200, Math.round(copies))),
        colorMode,
        sides,
        paperSize,
        pickupAtMs: Math.round(pickupMs),
        pickupLabel,
        pickupCode,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (!usingPrefilledLink && uploadedItems.length > 0) {
        orderPayload.files = uploadedItems;
        if (isFullAdmin && (drivePathForOrder || targetDrivePathLabel)) {
          orderPayload.drivePath = (drivePathForOrder || targetDrivePathLabel).slice(0, 300);
        }
      }
      if (usingPrefilledLink && prefilledFileUrl) {
        orderPayload.fileUrl = prefilledFileUrl.slice(0, 1000);
      }
      if (parsedPagesCount > 0) {
        orderPayload.pagesCount = parsedPagesCount;
      }
      if (estimatedTotalPrice > 0) {
        orderPayload.estimatedPrice = Math.min(1000000, estimatedTotalPrice);
      }
      if (requesterPhone.trim()) orderPayload.requesterPhone = requesterPhone.trim().slice(0, 25);
      if (!adminRole && profile?.gradeId && profile.gradeId >= 4 && profile.gradeId <= 9) {
        orderPayload.gradeId = profile.gradeId;
      }
      if (!usingPrefilledLink && firstItem?.fileUrl) orderPayload.fileUrl = firstItem.fileUrl.slice(0, 1000);
      if (!usingPrefilledLink && firstItem?.driveFileId) orderPayload.driveFileId = firstItem.driveFileId.slice(0, 128);
      if (!usingPrefilledLink && firstItem?.fileMimeType) orderPayload.fileMimeType = firstItem.fileMimeType.slice(0, 120);
      if (totalBytes > 0) orderPayload.fileSizeBytes = Math.round(totalBytes);
      if (notes.trim()) orderPayload.notes = notes.trim().slice(0, 500);

      await setDoc(orderRef, orderPayload);

      const filesCountNote = uploadedItems.length > 1 ? ` · ${uploadedItems.length} ملفات` : '';
      triggerPushForPrintOrder({
        direction: 'to_library',
        title: `طلب طباعة جديد إلى ${selectedLibrary.name}`,
        body: `من ${requesterName} — ${cleanOrderTitle}${filesCountNote} (${copies} نسخة · ${paperSize} · كود ${pickupCode})`,
        url: '/admin?tab=print',
        tag: `print-new-${orderRef.id}`,
      });

      setSelectedFiles([]);
      setPrefilledFileUrl('');
      setFileName('');
      setPagesCount('');
      setCopies(1);
      setNotes('');
      setPickupValue(defaultPickupInput());
      if (fileInputRef.current) fileInputRef.current.value = '';
      showToast(
        usingPrefilledLink
          ? `تم إرسال طلب الطباعة بنجاح! كود الاستلام الخاص بك: ${pickupCode}`
          : anyDriveUploaded && isFullAdmin
            ? `تم رفع ${uploadedItems.length > 1 ? `${uploadedItems.length} ملفات` : 'الملف'} وحفظها داخل ${drivePathForOrder} — كود الاستلام: ${pickupCode}`
            : `تم إرسال طلب الطباعة للمكتبة بنجاح! كود الاستلام: ${pickupCode}`,
        'success',
      );
      setDetailTab('orders');
    } catch (err) {
      console.error('Submit print order error:', err);
      showToast(
        err instanceof Error ? err.message : 'تعذر رفع الملفات وإرسال الطلب. حاول مرة أخرى.',
        'error',
      );
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
      setUploadFileStatus('');
    }
  };

  const handleDownloadStoredFile = async (order: PrintOrder) => {
    if (!order.hasStoredFile) return;
    setDownloadingId(order.id);
    try {
      const snap = await getDoc(doc(db, 'printOrderFiles', order.id));
      if (!snap.exists()) {
        showToast('لم يُعثر على الملف المرفق.', 'error');
        return;
      }
      const data = snap.data() as PrintOrderFile;
      const a = document.createElement('a');
      a.href = data.dataUrl;
      a.download = data.fileName || order.fileName || 'file';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      showToast('تعذر تحميل الملف المرفق.', 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCancelOrder = async (order: PrintOrder) => {
    if (order.status !== 'pending') return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم تعديل أو إلغاء طلبات الطباعة عند الخروج.', 'info');
      return;
    }
    setCancellingId(order.id);
    try {
      await updateDoc(doc(db, 'printOrders', order.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      showToast('تم إلغاء طلب الطباعة.', 'info');
    } catch {
      showToast('تعذر إلغاء الطلب حاليًا.', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  const openChatWithLibrary = (lib: ResolvedLibrary) => {
    if (!user) {
      showToast('يرجى تسجيل الدخول أولًا لمراسلة المكتبة.', 'info');
      void loginWithGoogle();
      return;
    }
    const role: UserRoleTag = adminRole ?? 'student';
    const senderName = (
      adminRole
        ? adminDisplayName || user.displayName || 'مستخدم'
        : profile?.displayName || user.displayName || 'طالب'
    )
      .trim()
      .slice(0, 120);
    dispatchOpenLibraryChat({
      threadId: buildLibraryChatThreadId(lib.uid, user.uid),
      libraryUid: lib.uid,
      libraryName: lib.name,
      libraryPhotoURL: lib.photoURL || undefined,
      userUid: user.uid,
      userName: senderName,
      userRole: role,
      userPhone: profile?.phone || undefined,
    });
  };

  // =========================================================================
  // VIEW 1: /print — VERTICAL DIRECTORY OF ALL LIBRARIES (BASIC INFO ONLY)
  // =========================================================================
  if (!routeLibraryUid) {
    return (
      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1.5">
            <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">
              المكتبات
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              جميع المكتبات المتاحة على المنصة — اختر أي مكتبة لفتح صفحتها الكاملة، رفع ملفاتك للطباعة، وتصفح منتجاتها.
            </p>
          </div>
          {isLibrarian && (
            <Link
              to="/admin?tab=print"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0]"
            >
              <Printer className="w-4 h-4" />
              فتح لوحة المطبعة
            </Link>
          )}
        </div>

        {loadingProfiles && libraries.length === 0 ? (
          <div className="flex flex-col gap-4">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="h-32 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {libraries.map((lib) => {
              const phone = lib.phone.trim();
              const telUrl = formatTelUrl(phone);
              const unread = unreadByLibrary.get(lib.uid) || 0;
              const hasTel = Boolean(telUrl);
              const hasChat = !isLibrarian;
              const secondaryColsClass = hasTel && hasChat ? 'grid-cols-2' : 'grid-cols-1';

              return (
                <article
                  key={lib.uid}
                  className="group rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#0B57D0]/50 hover:shadow-sm transition-all p-4 sm:p-5 md:p-6 shadow-xs"
                >
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3.5 md:gap-6">
                    {/* Clickable Main Info Block */}
                    <Link
                      to={`/print/${encodeURIComponent(lib.uid)}${safePrefillQueryString}`}
                      className="flex flex-col md:flex-row md:items-start gap-3 md:gap-4 min-w-0 flex-1"
                    >
                      {/* Top Header Row: Avatar + Name + Status (compact on mobile, side-by-side on desktop) */}
                      <div className="flex items-center gap-3.5 md:contents">
                        {lib.photoURL ? (
                          <img
                            src={lib.photoURL}
                            alt={lib.name}
                            className="h-16 w-16 sm:h-20 sm:w-20 md:h-24 md:w-24 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 shrink-0"
                          />
                        ) : (
                          <div className="h-16 w-16 sm:h-20 sm:w-20 md:h-24 md:w-24 rounded-2xl bg-[#0B57D0]/[0.08] dark:bg-blue-500/15 border border-[#0B57D0]/15 dark:border-blue-500/25 flex items-center justify-center text-[#0B57D0] dark:text-blue-400 shrink-0">
                            <Printer className="h-7 w-7 md:h-8 md:w-8" />
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1.5 md:hidden">
                          <h2 className="text-[17px] leading-snug font-extrabold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors line-clamp-2">
                            {lib.name}
                          </h2>
                          <div
                            className={`inline-flex items-center gap-1.5 text-[11px] font-bold ${
                              lib.printEnabled
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${
                                lib.printEnabled ? 'bg-emerald-500' : 'bg-amber-500'
                              }`}
                            />
                            <span>{lib.printEnabled ? 'متاح للطباعة' : 'متوقف مؤقتًا'}</span>
                          </div>
                        </div>
                      </div>

                      {/* Desktop Title + Full-Width Metadata Block */}
                      <div className="min-w-0 flex-1 md:space-y-2.5">
                        <div className="hidden md:flex flex-wrap items-center gap-2.5">
                          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white group-hover:text-[#0B57D0] dark:group-hover:text-blue-400 transition-colors">
                            {lib.name}
                          </h2>
                          <span
                            className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-md ${
                              lib.printEnabled
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                lib.printEnabled ? 'bg-emerald-500' : 'bg-amber-500'
                              }`}
                            />
                            {lib.printEnabled ? 'متاح للطباعة' : 'متوقف مؤقتًا'}
                          </span>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 dark:bg-slate-800/45 border border-slate-100 dark:border-slate-800 px-3 py-2.5 space-y-2 md:rounded-none md:bg-transparent md:dark:bg-transparent md:border-0 md:p-0 md:space-y-1.5 text-[13px] sm:text-sm text-slate-600 dark:text-slate-300">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="inline-flex h-6 w-6 md:h-auto md:w-auto items-center justify-center rounded-lg bg-[#0B57D0]/10 md:bg-transparent text-[#0B57D0] dark:text-blue-400 shrink-0">
                              <Phone className="h-3.5 w-3.5 md:h-4 md:w-4" />
                            </span>
                            {phone ? (
                              <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100 truncate">
                                {phone}
                              </span>
                            ) : (
                              <span className="text-slate-400 text-xs sm:text-sm">رقم الهاتف غير مضاف بعد</span>
                            )}
                          </div>

                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="inline-flex h-6 w-6 md:h-auto md:w-auto items-center justify-center rounded-lg bg-slate-200/70 dark:bg-slate-700/60 md:bg-transparent md:dark:bg-transparent text-slate-500 dark:text-slate-400 shrink-0 mt-0.5 md:mt-0">
                              <MapPin className="h-3.5 w-3.5 md:h-4 md:w-4" />
                            </span>
                            <span
                              className={`leading-relaxed break-words min-w-0 ${
                                lib.address ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 text-xs sm:text-sm'
                              }`}
                            >
                              {lib.address || 'العنوان غير مضاف بعد'}
                            </span>
                          </div>

                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="inline-flex h-6 w-6 md:h-auto md:w-auto items-center justify-center rounded-lg bg-slate-200/70 dark:bg-slate-700/60 md:bg-transparent md:dark:bg-transparent text-slate-500 dark:text-slate-400 shrink-0 mt-0.5 md:mt-0">
                              <Clock className="h-3.5 w-3.5 md:h-4 md:w-4" />
                            </span>
                            <span
                              className={`leading-relaxed break-words min-w-0 ${
                                lib.workingHours ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 text-xs sm:text-sm'
                              }`}
                            >
                              {lib.workingHours || 'مواعيد العمل غير محددة'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </Link>

                    {/* Actions: Full-width primary + symmetric 2-col secondary on mobile, vertical stack on desktop */}
                    <div className="flex flex-col gap-2 shrink-0 md:w-[196px]">
                      <Link
                        to={`/print/${encodeURIComponent(lib.uid)}${safePrefillQueryString}`}
                        className="inline-flex items-center justify-center gap-1.5 h-11 md:h-10 rounded-xl bg-[#0B57D0] px-4 text-sm font-bold text-white hover:bg-[#0842A0] active:scale-[0.99] transition-all"
                      >
                        <span>فتح صفحة المكتبة</span>
                        <ChevronLeft className="h-4 w-4 shrink-0" />
                      </Link>

                      {(hasTel || hasChat) && (
                        <div className={`grid ${secondaryColsClass} md:grid-cols-1 gap-2`}>
                          {hasTel && (
                            <a
                              href={telUrl!}
                              className="inline-flex items-center justify-center gap-1.5 h-10 md:h-9 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs sm:text-[13px] font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                            >
                              <Phone className="h-3.5 w-3.5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                              <span>اتصال</span>
                            </a>
                          )}
                          {hasChat && (
                            <button
                              type="button"
                              onClick={() => openChatWithLibrary(lib)}
                              className="relative inline-flex items-center justify-center gap-1.5 h-10 md:h-9 rounded-xl md:rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/75 dark:bg-blue-950/35 px-3 text-xs sm:text-[13px] font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100/75 dark:hover:bg-blue-950/55 transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                              <span>محادثة مباشرة</span>
                              {unread > 0 && (
                                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold font-mono text-white">
                                  {unread}
                                </span>
                              )}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

      </main>
    );
  }

  // =========================================================================
  // VIEW 2: /print/:libraryUid — DEDICATED LIBRARY DETAIL PAGE
  // =========================================================================
  if (!selectedLibrary) {
    return (
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-12 text-center space-y-4">
        {loadingProfiles ? (
          <div className="flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            جاري تحميل بيانات المكتبة...
          </div>
        ) : (
          <>
            <Printer className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto" />
            <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
              لم يتم العثور على هذه المكتبة
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              قد تكون المكتبة غير مفعّلة حاليًا أو تم تغيير الرابط.
            </p>
            <Link
              to="/print"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0]"
            >
              <ArrowRight className="h-4 w-4" />
              العودة إلى قائمة المكتبات
            </Link>
          </>
        )}
      </main>
    );
  }

  const libPhone = selectedLibrary.phone.trim();
  const telUrl = formatTelUrl(libPhone);
  const unreadForThisLib = unreadByLibrary.get(selectedLibrary.uid) || 0;

  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-5 sm:py-10 space-y-5 sm:space-y-6">
      {/* Back breadcrumb */}
      <div className="flex items-center justify-between gap-3">
        <Link
          to="/print"
          className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0B57D0] dark:text-blue-400 hover:underline"
        >
          <ArrowRight className="h-4 w-4" />
          كل المكتبات
        </Link>
        {isLibrarian && (
          <Link
            to="/admin?tab=print"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0]"
          >
            <Printer className="w-4 h-4" />
            فتح لوحة المطبعة
          </Link>
        )}
      </div>

      {/* Full Library Details & Contact Card */}
      <section className="rounded-2xl border border-blue-200/80 dark:border-blue-900/60 bg-gradient-to-l from-blue-50/90 via-white to-slate-50 dark:from-blue-950/30 dark:via-slate-900 dark:to-slate-900 p-4 sm:p-6 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 md:gap-6">
          <div className="flex flex-col md:flex-row md:items-start gap-3.5 md:gap-4 min-w-0 flex-1">
            <div className="flex items-center gap-3.5 md:contents">
              {selectedLibrary.photoURL ? (
                <img
                  src={selectedLibrary.photoURL}
                  alt={selectedLibrary.name}
                  className="h-16 w-16 sm:h-20 sm:w-20 md:h-28 md:w-28 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                />
              ) : (
                <div className="h-16 w-16 sm:h-20 sm:w-20 md:h-28 md:w-28 rounded-2xl bg-[#0B57D0]/10 text-[#0B57D0] dark:bg-blue-500/15 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Printer className="h-8 w-8 md:h-10 md:w-10" />
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-1.5 md:hidden">
                <h1 className="text-xl leading-snug font-extrabold text-slate-900 dark:text-white">
                  {selectedLibrary.name}
                </h1>
                <div
                  className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                    selectedLibrary.printEnabled
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      selectedLibrary.printEnabled ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                  />
                  <span>
                    {selectedLibrary.printEnabled
                      ? 'متاح لاستقبال طلبات الطباعة'
                      : 'استقبال الطلبات متوقف مؤقتًا'}
                  </span>
                </div>
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-3">
              <div className="hidden md:flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
                  {selectedLibrary.name}
                </h1>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-md ${
                    selectedLibrary.printEnabled
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      selectedLibrary.printEnabled ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                  />
                  {selectedLibrary.printEnabled
                    ? 'متاح لاستقبال طلبات الطباعة'
                    : 'استقبال الطلبات متوقف مؤقتًا'}
                </span>
              </div>

              <div className="rounded-xl bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3.5 py-3 md:rounded-none md:bg-transparent md:dark:bg-transparent md:border-0 md:p-0 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 text-[13px] sm:text-sm text-slate-700 dark:text-slate-200">
                <div className="flex items-center gap-2 min-w-0">
                  <Phone className="h-4 w-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">الهاتف:</span>
                  {libPhone ? (
                    <span dir="ltr" className="font-mono font-bold truncate">
                      {libPhone}
                    </span>
                  ) : (
                    <span className="text-slate-400">غير مضاف</span>
                  )}
                </div>

                <div className="flex items-start gap-2 min-w-0">
                  <Clock className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">المواعيد:</span>
                  <span className="break-words">{selectedLibrary.workingHours || 'غير محددة'}</span>
                </div>

                <div className="flex items-start gap-2 min-w-0 sm:col-span-2">
                  <MapPin className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">العنوان:</span>
                  <span className="break-words">{selectedLibrary.address || 'غير مضاف'}</span>
                </div>
              </div>

              {selectedLibrary.notes && (
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 bg-white/75 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 rounded-xl px-3.5 py-2.5 max-w-2xl leading-relaxed">
                  {selectedLibrary.notes}
                </p>
              )}
            </div>
          </div>

          {/* All Contact Buttons */}
          {(telUrl || !isLibrarian) && (
            <div
              className={`grid ${
                telUrl && !isLibrarian ? 'grid-cols-2' : 'grid-cols-1'
              } md:grid-cols-1 gap-2 shrink-0 md:w-[190px]`}
            >
              {telUrl && (
                <a
                  href={telUrl}
                  className="inline-flex items-center justify-center gap-2 h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 sm:px-4 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <Phone className="h-4 w-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                  <span>اتصال مباشر</span>
                </a>
              )}
              {!isLibrarian && (
                <button
                  type="button"
                  onClick={() => openChatWithLibrary(selectedLibrary)}
                  className="inline-flex items-center justify-center gap-2 h-11 rounded-xl bg-[#0B57D0] px-3 sm:px-4 text-xs sm:text-sm font-bold text-white hover:bg-[#0842A0] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" />
                  <span>محادثة مباشرة</span>
                  {unreadForThisLib > 0 && (
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold font-mono text-white">
                      {unreadForThisLib}
                    </span>
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Section Tabs */}
      <div className="flex flex-nowrap sm:flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 overflow-x-auto no-scrollbar max-w-full">
        {!isLibrarian && (
          <button
            type="button"
            onClick={() => {
              setDetailTab('upload');
              scrollPageToTop();
            }}
            className={`inline-flex items-center gap-2 rounded-xl sm:rounded-lg px-4 py-2 min-h-[42px] text-xs sm:text-sm font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              detailTab === 'upload'
                ? 'bg-[#0B57D0] text-white'
                : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <FileUp className="w-4 h-4 shrink-0" />
            رفع ملف للطباعة
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setDetailTab('products');
            scrollPageToTop();
          }}
          className={`inline-flex items-center gap-2 rounded-xl sm:rounded-lg px-4 py-2 min-h-[42px] text-xs sm:text-sm font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            detailTab === 'products'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <ShoppingBag className="w-4 h-4 shrink-0" />
          المنتجات والأسعار ({libraryProducts.length})
        </button>
        {!isLibrarian && (
          <button
            type="button"
            onClick={() => {
              setDetailTab('orders');
              scrollPageToTop();
            }}
            className={`inline-flex items-center gap-2 rounded-xl sm:rounded-lg px-4 py-2 min-h-[42px] text-xs sm:text-sm font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              detailTab === 'orders'
                ? 'bg-[#0B57D0] text-white'
                : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Package className="w-4 h-4 shrink-0" />
            طلباتي {activeOrderCountForLibrary > 0 ? `(${activeOrderCountForLibrary})` : ''}
          </button>
        )}
      </div>

      {/* TAB 1: UPLOAD ONLY PRINT FILE */}
      {!isLibrarian && detailTab === 'upload' && (
        <section className="max-w-2xl space-y-4">
          {!user ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-4">
              <Printer className="w-10 h-10 text-[#0B57D0] mx-auto" />
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                سجّل الدخول لرفع ملف إلى {selectedLibrary.name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                حتى نربط طلبك بحسابك ونرسل لك إشعارًا فوريًا عند الاستلام وعند جهوزية الطباعة.
              </p>
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                تسجيل الدخول بحساب Google
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleSubmitOrder(e)}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
            >
              <div className="space-y-3 border-b border-slate-100 dark:border-slate-800 pb-4">
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                  طلب طباعة جديد
                </h2>
                {(() => {
                  const hasFiles = selectedFiles.length > 0 || Boolean(prefilledFileUrl);
                  const hasOptions = parsedPagesCount > 0 && estimatedTotalPrice > 0;
                  const hasPickup = Boolean(pickupValue);
                  const steps = [
                    {num: '1', label: 'اختيار الملفات', done: hasFiles},
                    {num: '2', label: 'الخيارات والسعر', done: hasFiles && hasOptions},
                    {num: '3', label: 'الاستلام والتأكيد', done: hasFiles && hasPickup},
                  ];
                  return (
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      {steps.map((st) => (
                        <div
                          key={st.num}
                          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 font-semibold transition-colors ${
                            st.done
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300'
                              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400'
                          }`}
                        >
                          <span
                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold tabular-nums ${
                              st.done
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {st.done ? '✓' : st.num}
                          </span>
                          <span className="truncate">{st.label}</span>
                        </div>
                      ))}
                    </div>
                  );
                })()}
                {isFullAdmin && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <FolderOpen className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                    <span>مسار الحفظ التلقائي:</span>
                    <span
                      dir="rtl"
                      className="font-mono font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded"
                    >
                      {targetDrivePathLabel}
                    </span>
                  </div>
                )}
              </div>

              {isFullAdmin && !driveConnected && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    اربط Google Drive لرفع الملفات الكبيرة تلقائيًا مباشرة إلى مجلد المكتبة.
                  </span>
                  <button
                    type="button"
                    onClick={() => void connectGoogleDrive()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    ربط Google Drive
                  </button>
                </div>
              )}

              {!selectedLibrary.printEnabled && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900 p-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  استقبال طلبات الطباعة الجديدة متوقف مؤقتًا من هذه المكتبة. يرجى التواصل معها عبر الهاتف أو المحادثة المباشرة.
                </div>
              )}

              {safePrefillQueryUrl && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0 font-semibold text-blue-900 dark:text-blue-200">
                    <Link2 className="w-4 h-4 shrink-0 text-[#0B57D0] dark:text-blue-400" />
                    <span className="truncate">
                      {prefilledFileUrl
                        ? `ملف مرتبط من مكتبة المنصة: ${prefillQueryName || fileName || 'ملزمة جاهزة للطباعة'}`
                        : 'تم إزالة الملف المرتبط من الطلب.'}
                    </span>
                  </div>
                  {prefilledFileUrl && (
                    <button
                      type="button"
                      onClick={() => setPrefilledFileUrl('')}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      إزالة
                    </button>
                  )}
                </div>
              )}

              {/* Direct File Upload Dropzone — Multi-file supported */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                  {prefilledFileUrl
                    ? `أو أضف ملفات من جهازك (اختياري — حتى ${MAX_ORDER_FILES} ملفًا)`
                    : `اختر ملفًا أو أكثر من جهازك (PDF أو Word أو صور — حتى ${MAX_ORDER_FILES} ملفًا)`}
                </label>
                <div className="rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40 p-5 text-center space-y-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.doc,.docx,image/*"
                    onChange={handleFileChange}
                    className="hidden"
                    id="print-file-input"
                  />
                  <label
                    htmlFor="print-file-input"
                    className="inline-flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shadow-xs"
                  >
                    <FileUp className="w-4 h-4 text-[#0B57D0]" />
                    {selectedFiles.length > 0 ? 'إضافة ملفات أخرى' : 'اختيار ملف أو أكثر للرفع'}
                  </label>

                  {selectedFiles.length > 0 ? (
                    <div className="space-y-2 text-right max-w-xl mx-auto">
                      <div className="flex items-center justify-between text-[11px] font-bold text-emerald-700 dark:text-emerald-300 px-1">
                        <span>تم اختيار {selectedFiles.length} {selectedFiles.length === 1 ? 'ملف' : 'ملفات'}</span>
                        <span className="font-mono">
                          الإجمالي: {formatBytes(selectedFiles.reduce((s, f) => s + f.size, 0))}
                        </span>
                      </div>
                      <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                        {selectedFiles.map((f, idx) => (
                          <li
                            key={`${f.name}-${f.size}-${f.lastModified}-${idx}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold font-mono text-slate-600 dark:text-slate-300">
                                {idx + 1}
                              </span>
                              <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                {f.name}
                              </span>
                              <span className="shrink-0 rounded bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                                {getFileTypeLabel(f.type, f.name)}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] text-slate-500">
                                {formatBytes(f.size)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveSelectedFile(idx)}
                              className="text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded p-1 cursor-pointer shrink-0"
                              aria-label="إزالة الملف"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {driveConnected
                        ? 'Google Drive متصل — يمكنك رفع ملف واحد أو عدة ملفات مهما كان حجمها.'
                        : 'يمكنك اختيار ملف واحد أو أكثر. الملفات الكبيرة تُرفع سحابيًا عند التفعيل، والصور تُضغط تلقائيًا.'}
                    </p>
                  )}

                  {(uploadProgress !== null || uploadFileStatus) && (
                    <div className="max-w-xs mx-auto space-y-1 pt-1">
                      {uploadFileStatus && (
                        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                          {uploadFileStatus}
                        </div>
                      )}
                      {uploadProgress !== null && (
                        <>
                          <progress
                            value={uploadProgress}
                            max={100}
                            className="w-full h-2 rounded-full overflow-hidden accent-[#0B57D0]"
                          />
                          <div className="text-[11px] font-mono text-slate-500">{uploadProgress}%</div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  اسم الملف / الوصف المختصر
                </label>
                <input
                  type="text"
                  required
                  maxLength={180}
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  placeholder="مثال: ملزمة مراجعة العلوم - الصف الأول الإعدادي"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    عدد الصفحات
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    value={pagesCount}
                    onChange={(e) => setPagesCount(e.target.value)}
                    placeholder="اختياري"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    عدد النسخ
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    required
                    value={copies}
                    onChange={(e) => setCopies(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    الألوان
                  </label>
                  <select
                    value={colorMode}
                    onChange={(e) => setColorMode(e.target.value as PrintColorMode)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="bw">أبيض وأسود</option>
                    <option value="color">ألوان</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    وجه الطباعة
                  </label>
                  <select
                    value={sides}
                    onChange={(e) => setSides(e.target.value as PrintSides)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="single">وش واحد</option>
                    <option value="double">وش وظهر</option>
                  </select>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    مقاس الورق
                  </label>
                  <select
                    value={paperSize}
                    onChange={(e) => setPaperSize(e.target.value as PrintPaperSize)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="A4">A4</option>
                    <option value="A3">A3</option>
                    <option value="A5">A5</option>
                  </select>
                </div>
              </div>

              {parsedPagesCount > 0 && estimatedTotalPrice > 0 && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-900 dark:text-emerald-200">
                    <Calculator className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      التكلفة التقديرية ({parsedPagesCount} صفحة × {copies} نسخة ·{' '}
                      {sides === 'double' ? 'وش وظهر' : 'وش واحد'} ·{' '}
                      {colorMode === 'color' ? 'ألوان' : 'أبيض وأسود'} · {paperSize})
                    </span>
                  </div>
                  <span className="text-lg font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                    {estimatedTotalPrice} ج.م
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    موعد الاستلام المفضل
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={pickupValue}
                    onChange={(e) => setPickupValue(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    رقم تليفون للتواصل (اختياري)
                  </label>
                  <input
                    type="tel"
                    dir="ltr"
                    maxLength={25}
                    value={requesterPhone}
                    onChange={(e) => setRequesterPhone(e.target.value)}
                    placeholder="01012345678"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-right font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  ملاحظات إضافية للمكتبة (مثل التجليد أو التدبيس)
                </label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="مثال: تكعيب سلك، طباعة الصفحات من 1 إلى 20 فقط..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={
                  submitting ||
                  !selectedLibrary.printEnabled ||
                  (selectedFiles.length === 0 && !prefilledFileUrl)
                }
                className="inline-flex items-center justify-center gap-2 w-full sm:w-auto rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                {submitting
                  ? 'جاري إرسال الطلب...'
                  : selectedFiles.length > 1
                    ? `إرسال ${selectedFiles.length} ملفات إلى ${selectedLibrary.name}`
                    : `إرسال الطلب إلى ${selectedLibrary.name}`}
              </button>
            </form>
          )}
        </section>
      )}

      {/* TAB 2: LIBRARY PRODUCTS (VIEW + PRICE ONLY) */}
      {detailTab === 'products' && (
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="search"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder={`ابحث في منتجات ${selectedLibrary.name}...`}
              className="w-full sm:w-auto sm:flex-1 sm:min-w-[220px] min-w-0 max-w-md rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm"
            />
            {productCategories.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setProductCategory('all')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    productCategory === 'all'
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  الكل
                </button>
                {productCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setProductCategory(cat)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      productCategory === cat
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                        : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}
          </div>

          {loadingProducts ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
                />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-10 text-center space-y-2">
              <ShoppingBag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="font-bold text-slate-800 dark:text-slate-100">
                لا توجد منتجات معروضة في {selectedLibrary.name} حاليًا
              </div>
              {!isLibrarian && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  يمكنك رفع ملفك للطباعة مباشرة من تبويب «رفع ملف للطباعة».
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredProducts.map((p) => {
                const imgSrc = productImageMap[p.id] || p.imageUrl || '';
                const stockKey: ProductStockStatus =
                  p.stockStatus || (p.isAvailable ? 'in_stock' : 'out_of_stock');
                const stockClass =
                  stockKey === 'in_stock'
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                    : stockKey === 'low_stock'
                      ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                      : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300';
                return (
                  <article
                    key={p.id}
                    className="flex flex-col rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden min-w-0"
                  >
                    {imgSrc && (
                      <div className="h-44 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <img
                          src={imgSrc}
                          alt={p.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    )}
                    <div className="p-4 flex-1 flex flex-col gap-2 min-w-0">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 min-w-0 break-words">
                          {p.category}
                        </span>
                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md shrink-0 ${stockClass}`}>
                          {PRODUCT_STOCK_LABELS[stockKey]}
                        </span>
                      </div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug break-words">
                        {p.title}
                      </h3>
                      {p.description && (
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed flex-1 break-words">
                          {p.description}
                        </p>
                      )}
                      <div className="pt-3 mt-auto border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-slate-500 dark:text-slate-400">السعر</span>
                          <span className="text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                            {p.price} {p.currencyLabel || 'ج.م'}
                          </span>
                        </div>
                        {!isLibrarian && (
                          <button
                            type="button"
                            onClick={() => openChatWithLibrary(selectedLibrary)}
                            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-3 py-2 text-xs font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100/70 dark:hover:bg-blue-950/50 cursor-pointer"
                          >
                            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                            احجز / استفسر عن التوفر
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
            للاستفسار أو الحجز تواصل مع {selectedLibrary.name} عبر الهاتف أو المحادثة المباشرة بالأعلى.
          </p>
        </section>
      )}

      {/* TAB 3: USER'S PRINT ORDERS IN THIS LIBRARY */}
      {!isLibrarian && detailTab === 'orders' && (
        <section className="space-y-4">
          {!user ? (
            <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                سجّل الدخول لعرض طلبات الطباعة الخاصة بك.
              </p>
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="min-h-[42px] rounded-xl sm:rounded-lg bg-[#0B57D0] px-5 py-2 text-sm font-bold text-white cursor-pointer"
              >
                تسجيل الدخول
              </button>
            </div>
          ) : loadingOrders ? (
            <div className="h-40 rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ) : libraryOrders.length === 0 ? (
            <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-10 text-center space-y-3">
              <Package className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="font-bold text-slate-800 dark:text-slate-100">
                لا توجد لك طلبات طباعة في {selectedLibrary.name} بعد
              </div>
              <button
                type="button"
                onClick={() => setDetailTab('upload')}
                className="min-h-[40px] rounded-xl sm:rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                رفع ملف للطباعة
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {libraryOrders.map((order) => (
                <div
                  key={order.id}
                  className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 min-w-0"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white break-words">
                          {order.fileName}
                        </h3>
                        {order.pickupCode && (
                          <span className="inline-flex items-center rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-2 py-0.5 text-[11px] font-bold font-mono tracking-wide">
                            كود الاستلام: {order.pickupCode}
                          </span>
                        )}
                        {getOrderFiles(order).length > 1 && (
                          <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-2 py-0.5 text-[11px] font-bold text-[#0B57D0] dark:text-blue-300">
                            {getOrderFiles(order).length} ملفات
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>{order.copies} نسخة</span>
                        {order.pagesCount ? <span>· {order.pagesCount} صفحة</span> : null}
                        <span>· {order.colorMode === 'color' ? 'ألوان' : 'أبيض وأسود'}</span>
                        <span>· {order.sides === 'double' ? 'وش وظهر' : 'وش واحد'}</span>
                        <span>· {order.paperSize}</span>
                        {order.fileSizeBytes ? (
                          <span className="font-mono">· {formatBytes(order.fileSizeBytes)}</span>
                        ) : null}
                      </div>
                      {getOrderFiles(order).length > 1 && (
                        <ul className="flex flex-wrap gap-1.5 pt-1">
                          {getOrderFiles(order).map((f, idx) => (
                            <li
                              key={f.id || idx}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-200 max-w-full"
                            >
                              <span className="font-mono text-slate-400">{idx + 1}.</span>
                              <span className="truncate max-w-[160px] sm:max-w-[180px]">{f.fileName}</span>
                              <span className="text-[10px] font-bold text-[#0B57D0] dark:text-blue-400">
                                {getFileTypeLabel(f.fileMimeType, f.fileName)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {isFullAdmin && order.drivePath && (
                        <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                          <FolderOpen className="w-3 h-3 text-[#0B57D0] shrink-0" />
                          <span className="font-mono truncate">{order.drivePath}</span>
                          {order.driveFileId && (
                            <span className="text-emerald-700 dark:text-emerald-400 font-bold ms-1">
                              (محفوظ على Drive)
                            </span>
                          )}
                        </div>
                      )}
                      {order.status === 'delivered' && !order.driveFileId && !order.hasStoredFile && !order.fileUrl && (
                        <div className="text-[11px] font-semibold text-slate-400">
                          تم حذف الملف تلقائيًا بعد تأكيد التسليم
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

                  {order.status !== 'cancelled' && (
                    <div className="grid grid-cols-4 gap-1 sm:gap-1.5 pt-1">
                      {[
                        {key: 'pending', label: 'مُرسل'},
                        {key: 'received', label: 'تم الاستلام'},
                        {key: 'ready', label: 'جاهز للاستلام'},
                        {key: 'delivered', label: 'تم التسليم'},
                      ].map((step, idx) => {
                        const rankMap: Record<PrintOrderStatus, number> = {
                          pending: 0,
                          received: 1,
                          ready: 2,
                          delivered: 3,
                          cancelled: -1,
                        };
                        const reached = rankMap[order.status] >= idx;
                        return (
                          <div key={step.key} className="space-y-1">
                            <div
                              className={`h-1.5 rounded-full ${
                                reached
                                  ? order.status === 'ready' || order.status === 'delivered'
                                    ? 'bg-emerald-500'
                                    : 'bg-[#0B57D0]'
                                  : 'bg-slate-200 dark:bg-slate-800'
                              }`}
                            />
                            <div
                              className={`text-[10px] sm:text-[11px] font-semibold text-center leading-tight ${
                                reached ? 'text-slate-800 dark:text-slate-100' : 'text-slate-400'
                              }`}
                            >
                              {step.label}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-700 dark:text-slate-200">
                        موعد الاستلام المحدد: <span className="font-mono">{order.pickupLabel}</span>
                      </div>
                      {typeof order.estimatedPrice === 'number' && order.estimatedPrice > 0 && (
                        <div className="font-bold text-emerald-700 dark:text-emerald-300">
                          التكلفة التقديرية: {order.estimatedPrice} ج.م
                        </div>
                      )}
                      {order.libraryNote && (
                        <div className="text-slate-600 dark:text-slate-300">
                          <span className="font-semibold">رد المكتبة:</span> {order.libraryNote}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {order.fileUrl && (
                        <a
                          href={order.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          فتح الملف
                        </a>
                      )}
                      {order.hasStoredFile && (
                        <button
                          type="button"
                          disabled={downloadingId === order.id}
                          onClick={() => void handleDownloadStoredFile(order)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {downloadingId === order.id ? 'جاري التحميل...' : 'تحميل الملف'}
                        </button>
                      )}
                      {order.status === 'pending' && (
                        <button
                          type="button"
                          disabled={cancellingId === order.id}
                          onClick={() => void handleCancelOrder(order)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900 px-3 py-1.5 font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          إلغاء الطلب
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

    </main>
  );
};
