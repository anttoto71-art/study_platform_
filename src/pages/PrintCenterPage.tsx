import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileUp,
  Link as LinkIcon,
  Loader2,
  MessageCircle,
  Package,
  Printer,
  ShoppingBag,
  Trash2,
  Upload,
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
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  PRINT_STATUS_LABELS,
  type LibraryChatThread,
  type LibraryProduct,
  type LibraryProductImage,
  type PrintColorMode,
  type PrintOrder,
  type PrintOrderFile,
  type PrintOrderStatus,
  type PrintPaperSize,
  type PrintSides,
  type UserRoleTag,
} from '../types';
import {LibraryContactBar} from '../components/LibraryContactBar';
import {LibraryChatDrawer, type ChatTargetLibrary} from '../components/LibraryChatDrawer';
import {UserAvatar} from '../components/UserAvatar';
import {formatArabicDate, normalizeArabicSearch} from '../utils/arabic';
import {triggerPushForPrintOrder} from '../utils/browserNotifications';
import {useSEO} from '../utils/seo';

type PageTab = 'products' | 'new_order' | 'my_orders' | 'my_chats';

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

async function compressImageIfNeeded(file: File): Promise<{dataUrl: string; mimeType: string; sizeBytes: number}> {
  if (file.size <= MAX_DIRECT_BYTES) {
    const dataUrl = await readFileAsDataUrl(file);
    return {dataUrl, mimeType: file.type || 'image/jpeg', sizeBytes: file.size};
  }
  // Compress image via canvas down to fit under MAX_DIRECT_BYTES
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

export const PrintCenterPage: React.FC = () => {
  const {
    user,
    authReady,
    profile,
    adminRole,
    isLibrarian,
    publicStaff,
    adminDisplayName,
    libraryInfo,
    libraryLogoUrl,
    loginWithGoogle,
    showToast,
  } = useApp();

  useSEO({
    title: 'منتجات المكتبة وطباعة الملفات',
    description: 'تصفح منتجات المكتبة وأسعارها وارفع ملفك للطباعة مع تحديد موعد الاستلام ومتابعة حالة الطلب لحظيًا.',
    path: '/print',
  });

  const [tab, setTab] = useState<PageTab>('products');
  const [products, setProducts] = useState<LibraryProduct[]>([]);
  const [productImageMap, setProductImageMap] = useState<Record<string, string>>({});
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [productSearch, setProductSearch] = useState('');
  const [productCategory, setProductCategory] = useState('all');

  const [myOrders, setMyOrders] = useState<PrintOrder[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [myChats, setMyChats] = useState<LibraryChatThread[]>([]);
  const [activeChatLibrary, setActiveChatLibrary] = useState<ChatTargetLibrary | null>(null);

  // Print order form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileSource, setFileSource] = useState<'upload' | 'link'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileLink, setFileLink] = useState('');
  const [copies, setCopies] = useState(1);
  const [colorMode, setColorMode] = useState<PrintColorMode>('bw');
  const [sides, setSides] = useState<PrintSides>('single');
  const [paperSize, setPaperSize] = useState<PrintPaperSize>('A4');
  const [pickupValue, setPickupValue] = useState<string>(() => defaultPickupInput());
  const [requesterPhone, setRequesterPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (profile?.phone && !requesterPhone) {
      setRequesterPhone(profile.phone);
    }
  }, [profile?.phone, requesterPhone]);

  // Live products catalog (publicly readable)
  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'libraryProducts'), limit(120)),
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
  }, []);

  // Lazy-load uploaded product photos when hasImage === true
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
          // Non-blocking image fetch
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [products, productImageMap]);

  // Live user print orders (skip for librarians — libraries receive orders, never submit them)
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
      limit(50),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setMyOrders(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)})));
        setLoadingOrders(false);
      },
      () => {
        // Fallback query without orderBy in case index is still building
        const fallbackUnsub = onSnapshot(
          query(collection(db, 'printOrders'), where('requesterUid', '==', userUid), limit(50)),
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
  }, [authReady, userUid]);

  const productCategories = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = normalizeArabicSearch(productSearch);
    return products.filter((p) => {
      if (productCategory !== 'all' && p.category.trim() !== productCategory) return false;
      if (q) {
        const hay = normalizeArabicSearch(`${p.title} ${p.category} ${p.description || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, productCategory, productSearch]);

  const activeOrderCount = useMemo(
    () => myOrders.filter((o) => o.status === 'pending' || o.status === 'received' || o.status === 'ready').length,
    [myOrders],
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    setSelectedFile(file);
    if (!fileName.trim()) {
      setFileName(file.name.slice(0, 180));
    } else {
      setFileName(file.name.slice(0, 180));
    }
    if (!file.type.startsWith('image/') && file.size > MAX_DIRECT_BYTES) {
      showToast(
        'حجم الملف أكبر من 650 كيلوبايت. للطباعة المباشرة ارفع ملفًا أصغر أو ضع رابط Google Drive.',
        'info',
      );
    }
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      await loginWithGoogle();
      return;
    }
    if (!libraryInfo.printEnabled) {
      showToast('استقبال طلبات الطباعة متوقف مؤقتًا من إدارة المكتبة.', 'error');
      return;
    }
    const cleanFileName = fileName.trim().slice(0, 180);
    if (!cleanFileName) {
      showToast('أدخل اسم الملف المطلوب طباعته.', 'error');
      return;
    }
    const pickupMs = new Date(pickupValue).getTime();
    if (!Number.isFinite(pickupMs) || pickupMs < Date.now() - 5 * 60 * 1000) {
      showToast('اختر موعد استلام صحيحًا في المستقبل.', 'error');
      return;
    }

    let preparedFile: {dataUrl: string; mimeType: string; sizeBytes: number} | null = null;
    let cleanUrl = '';
    if (fileSource === 'upload') {
      if (!selectedFile) {
        showToast('اختر الملف من جهازك أو بدّل إلى خيار رابط الملف.', 'error');
        return;
      }
      setSubmitting(true);
      try {
        if (selectedFile.type.startsWith('image/')) {
          preparedFile = await compressImageIfNeeded(selectedFile);
        } else {
          if (selectedFile.size > MAX_DIRECT_BYTES) {
            showToast(
              'حجم ملف PDF/Word يتجاوز 650 KB للرفع المباشر. ارفعه على Google Drive وضع الرابط هنا.',
              'error',
            );
            setSubmitting(false);
            return;
          }
          const dataUrl = await readFileAsDataUrl(selectedFile);
          preparedFile = {
            dataUrl,
            mimeType: selectedFile.type || 'application/octet-stream',
            sizeBytes: selectedFile.size,
          };
        }
      } catch {
        showToast('تعذر تجهيز الملف للرفع. جرّب ملفًا أصغر أو استخدم رابط Google Drive.', 'error');
        setSubmitting(false);
        return;
      }
    } else {
      cleanUrl = fileLink.trim();
      if (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('http://')) {
        showToast('أدخل رابطًا صالحًا يبدأ بـ https:// (مثل Google Drive).', 'error');
        return;
      }
      setSubmitting(true);
    }

    try {
      const orderRef = doc(collection(db, 'printOrders'));
      const requesterRole: UserRoleTag = adminRole ?? 'student';
      const requesterName = (
        adminRole ? adminDisplayName || user.displayName || 'مستخدم' : profile?.displayName || user.displayName || 'طالب'
      )
        .trim()
        .slice(0, 120);
      const pickupLabel = formatPickupArabic(pickupMs).slice(0, 120);

      const orderPayload: Record<string, unknown> = {
        requesterUid: user.uid,
        requesterName,
        requesterRole,
        fileName: cleanFileName,
        fileSource,
        hasStoredFile: Boolean(preparedFile),
        copies: Math.max(1, Math.min(200, Math.round(copies))),
        colorMode,
        sides,
        paperSize,
        pickupAtMs: Math.round(pickupMs),
        pickupLabel,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (requesterPhone.trim()) orderPayload.requesterPhone = requesterPhone.trim().slice(0, 25);
      if (!adminRole && profile?.gradeId && profile.gradeId >= 4 && profile.gradeId <= 9) {
        orderPayload.gradeId = profile.gradeId;
      }
      if (cleanUrl) orderPayload.fileUrl = cleanUrl.slice(0, 1000);
      if (preparedFile) {
        orderPayload.fileMimeType = preparedFile.mimeType.slice(0, 120);
        orderPayload.fileSizeBytes = preparedFile.sizeBytes;
      }
      if (notes.trim()) orderPayload.notes = notes.trim().slice(0, 500);

      if (preparedFile) {
        await setDoc(doc(db, 'printOrderFiles', orderRef.id), {
          orderId: orderRef.id,
          requesterUid: user.uid,
          fileName: cleanFileName,
          mimeType: preparedFile.mimeType.slice(0, 120),
          dataUrl: preparedFile.dataUrl,
          sizeBytes: preparedFile.sizeBytes,
          createdAt: serverTimestamp(),
        });
      }

      await setDoc(orderRef, orderPayload);

      triggerPushForPrintOrder({
        direction: 'to_library',
        title: `طلب طباعة جديد من ${requesterName}`,
        body: `الملف: ${cleanFileName} (${copies} نسخة · ${paperSize}) — الاستلام: ${pickupLabel}`,
        url: '/admin?tab=print',
        tag: `print-new-${orderRef.id}`,
      });

      setSelectedFile(null);
      setFileName('');
      setFileLink('');
      setCopies(1);
      setNotes('');
      setPickupValue(defaultPickupInput());
      if (fileInputRef.current) fileInputRef.current.value = '';
      showToast('تم إرسال طلب الطباعة للمكتبة بنجاح!', 'success');
      setTab('my_orders');
    } catch (err) {
      console.error('Submit print order error:', err);
      showToast('تعذر إرسال طلب الطباعة. تأكد من تسجيل الدخول وحجم الملف.', 'error');
    } finally {
      setSubmitting(false);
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

  const availableLibraries = useMemo<ChatTargetLibrary[]>(() => {
    const libs = publicStaff
      .filter((s) => s.role === 'librarian' && s.isActive)
      .map((s) => ({
        uid: s.uid,
        name: s.specialty || s.displayName || 'المكتبة',
        photoURL: s.photoURL || libraryLogoUrl || undefined,
      }));
    if (libs.length > 0) return libs;
    return [
      {
        uid: 'main',
        name: libraryInfo.libraryName || 'مكتبة منصة المذاكرة',
        photoURL: libraryLogoUrl || undefined,
      },
    ];
  }, [publicStaff, libraryInfo.libraryName, libraryLogoUrl]);

  const unreadUserChatsCount = useMemo(
    () => myChats.reduce((sum, t) => sum + (t.unreadForUser || 0), 0),
    [myChats],
  );

  // Live user's direct library chats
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

  // Keep librarian strictly on products view inside /print
  useEffect(() => {
    if (isLibrarian && tab !== 'products') {
      setTab('products');
    }
  }, [isLibrarian, tab]);

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">المكتبة والطباعة</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {isLibrarian
            ? 'معاينة منتجات المكتبة وأسعارها كما تظهر للطلاب والمعلمين.'
            : 'تصفح منتجات المكتبة بصورتها وسعرها فقط، أو أرسل ملفك للطباعة، أو تواصل مباشرة مع أي مكتبة داخل المنصة.'}
        </p>
      </div>

      {/* Public Library Phone & Contact Info */}
      <LibraryContactBar />

      {isLibrarian && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100">
            أنت مسجل بحساب المكتبة — دورك هو عرض المنتجات واستقبال طلبات الطباعة والرد على المحادثات.
          </div>
          <Link
            to="/admin?tab=print"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0]"
          >
            <Printer className="w-4 h-4" />
            فتح لوحة المطبعة
          </Link>
        </div>
      )}

      {/* Available Libraries — Direct Chat Bar (Students, Teachers, Admins) */}
      {!isLibrarian && availableLibraries.length > 0 && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <MessageCircle className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
              محادثة مباشرة مع المكتبات ({availableLibraries.length})
            </h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              متاحة للطلاب والمعلمين والإدارة للاستفسار عن أي منتج أو طلب طباعة
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {availableLibraries.map((lib) => (
              <div
                key={lib.uid}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {lib.photoURL ? (
                    <img
                      src={lib.photoURL}
                      alt={lib.name}
                      className="h-10 w-10 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
                    />
                  ) : (
                    <UserAvatar name={lib.name} size="sm" />
                  )}
                  <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white truncate">
                    {lib.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveChatLibrary(lib)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0842A0] shrink-0 cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  محادثة
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setTab('products')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition-colors cursor-pointer ${
            tab === 'products'
              ? 'bg-[#0B57D0] text-white'
              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          منتجات المكتبة والأسعار ({products.length})
        </button>
        {!isLibrarian && (
          <>
            <button
              type="button"
              onClick={() => setTab('new_order')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition-colors cursor-pointer ${
                tab === 'new_order'
                  ? 'bg-[#0B57D0] text-white'
                  : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Printer className="w-4 h-4" />
              رفع ملف للطباعة
            </button>
            <button
              type="button"
              onClick={() => setTab('my_orders')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition-colors cursor-pointer ${
                tab === 'my_orders'
                  ? 'bg-[#0B57D0] text-white'
                  : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Package className="w-4 h-4" />
              طلباتي {activeOrderCount > 0 ? `(${activeOrderCount})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setTab('my_chats')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition-colors cursor-pointer ${
                tab === 'my_chats'
                  ? 'bg-[#0B57D0] text-white'
                  : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <MessageCircle className="w-4 h-4" />
              محادثاتي ({myChats.length})
              {unreadUserChatsCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold font-mono text-white">
                  {unreadUserChatsCount}
                </span>
              )}
            </button>
          </>
        )}
      </div>

      {/* TAB 1: PRODUCTS (VIEW + PRICE ONLY) */}
      {tab === 'products' && (
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="search"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder="ابحث عن منتج (ملازم، كتب، أدوات...)"
              className="flex-1 min-w-[220px] max-w-md rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm"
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
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
              <ShoppingBag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="font-bold text-slate-800 dark:text-slate-100">لا توجد منتجات معروضة حاليًا</div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                يمكنك إرسال ملفك للطباعة مباشرة من تبويب «رفع ملف للطباعة».
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredProducts.map((p) => {
                const imgSrc = productImageMap[p.id] || p.imageUrl || '';
                return (
                <article
                  key={p.id}
                  className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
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
                  <div className="p-4 flex-1 flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        {p.category}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                          p.isAvailable
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                        }`}
                      >
                        {p.isAvailable ? 'متوفر' : 'غير متوفر حاليًا'}
                      </span>
                    </div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug">
                      {p.title}
                    </h3>
                    {p.description && (
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed flex-1">
                        {p.description}
                      </p>
                    )}
                    <div className="pt-3 mt-auto border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span className="text-xs text-slate-500 dark:text-slate-400">السعر</span>
                      <span className="text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                        {p.price} {p.currencyLabel || 'ج.م'}
                      </span>
                    </div>
                  </div>
                </article>
                );
              })}
            </div>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
            هذا القسم لعرض المنتجات والأسعار فقط — للاستلام أو الاستفسار تواصل عبر رقم المكتبة الظاهر بالأعلى.
          </p>
        </section>
      )}

      {/* TAB 2: NEW PRINT ORDER */}
      {!isLibrarian && tab === 'new_order' && (
        <section className="max-w-2xl">
          {!user ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-4">
              <Printer className="w-10 h-10 text-[#0B57D0] mx-auto" />
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">سجّل الدخول لإرسال ملف للطباعة</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                حتى نتمكن من ربط الطلب بحسابك وإرسال إشعار فوري لك عند استلام الملف وعند الانتهاء من الطباعة.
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
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
            >
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">إرسال ملف جديد للطباعة</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    متاح للطلاب والمعلمين والإدارة — ستصلك إشارة عند الاستلام وعند الانتهاء.
                  </p>
                </div>
              </div>

              {!libraryInfo.printEnabled && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900 p-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  استقبال طلبات الطباعة الجديدة متوقف مؤقتًا من إدارة المكتبة. يرجى التواصل عبر رقم المكتبة.
                </div>
              )}

              {/* File source switcher */}
              <div className="space-y-3">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">طريقة إرفاق الملف</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setFileSource('upload')}
                    className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                      fileSource === 'upload'
                        ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Upload className="w-4 h-4" />
                    رفع ملف مباشرة
                  </button>
                  <button
                    type="button"
                    onClick={() => setFileSource('link')}
                    className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                      fileSource === 'link'
                        ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <LinkIcon className="w-4 h-4" />
                    رابط Google Drive / مباشر
                  </button>
                </div>

                {fileSource === 'upload' ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40 p-4 text-center space-y-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.doc,.docx,image/*"
                      onChange={handleFileChange}
                      className="hidden"
                      id="print-file-input"
                    />
                    <label
                      htmlFor="print-file-input"
                      className="inline-flex items-center gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <FileUp className="w-4 h-4 text-[#0B57D0]" />
                      {selectedFile ? 'تغيير الملف المختار' : 'اختر PDF أو Word أو صورة'}
                    </label>
                    {selectedFile ? (
                      <div className="flex items-center justify-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                        <span className="truncate max-w-[260px]">{selectedFile.name}</span>
                        <span className="font-mono">({formatBytes(selectedFile.size)})</span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFile(null);
                            if (fileInputRef.current) fileInputRef.current.value = '';
                          }}
                          className="text-red-500 cursor-pointer"
                          aria-label="إزالة الملف"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        الصور تُضغط تلقائيًا لتناسب الرفع السريع. لملفات PDF/Word الأكبر من 650 KB استخدم خيار الرابط.
                      </p>
                    )}
                  </div>
                ) : (
                  <input
                    type="url"
                    dir="ltr"
                    required
                    value={fileLink}
                    onChange={(e) => setFileLink(e.target.value)}
                    placeholder="https://drive.google.com/file/d/..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-left font-mono"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">اسم الملف / الوصف المختصر</label>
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

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">عدد النسخ</label>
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
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">الألوان</label>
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
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">وجه الطباعة</label>
                  <select
                    value={sides}
                    onChange={(e) => setSides(e.target.value as PrintSides)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="single">وش واحد</option>
                    <option value="double">وش وظهر</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">مقاس الورق</label>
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
                disabled={submitting || !libraryInfo.printEnabled}
                className="inline-flex items-center justify-center gap-2 w-full sm:w-auto rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                {submitting ? 'جاري رفع الملف وإرسال الطلب...' : 'إرسال طلب الطباعة للمكتبة'}
              </button>
            </form>
          )}
        </section>
      )}

      {/* TAB 3: MY PRINT ORDERS */}
      {!isLibrarian && tab === 'my_orders' && (
        <section className="space-y-4">
          {!user ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                سجّل الدخول لعرض طلبات الطباعة الخاصة بك.
              </p>
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="rounded-lg bg-[#0B57D0] px-5 py-2 text-sm font-bold text-white cursor-pointer"
              >
                تسجيل الدخول
              </button>
            </div>
          ) : loadingOrders ? (
            <div className="h-40 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ) : myOrders.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
              <Package className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="font-bold text-slate-800 dark:text-slate-100">لا توجد طلبات طباعة بعد</div>
              <button
                type="button"
                onClick={() => setTab('new_order')}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                رفع أول ملف للطباعة
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {myOrders.map((order) => (
                <div
                  key={order.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <h3 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white break-words">
                        {order.fileName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>{order.copies} نسخة</span>
                        <span>· {order.colorMode === 'color' ? 'ألوان' : 'أبيض وأسود'}</span>
                        <span>· {order.sides === 'double' ? 'وش وظهر' : 'وش واحد'}</span>
                        <span>· {order.paperSize}</span>
                        {order.fileSizeBytes ? <span className="font-mono">· {formatBytes(order.fileSizeBytes)}</span> : null}
                      </div>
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

                  {/* Visual progress bar */}
                  {order.status !== 'cancelled' && (
                    <div className="grid grid-cols-4 gap-1.5 pt-1">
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
                                reached ? (order.status === 'ready' || order.status === 'delivered' ? 'bg-emerald-500' : 'bg-[#0B57D0]') : 'bg-slate-200 dark:bg-slate-800'
                              }`}
                            />
                            <div
                              className={`text-[10px] sm:text-[11px] font-semibold text-center ${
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
                      {order.fileSource === 'link' && order.fileUrl && (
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

      {/* TAB 4: MY DIRECT CHATS WITH LIBRARIES */}
      {!isLibrarian && tab === 'my_chats' && (
        <section className="space-y-4">
          {!user ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-4">
              <MessageCircle className="w-10 h-10 text-[#0B57D0] mx-auto" />
              <div className="font-bold text-slate-900 dark:text-white">سجّل الدخول لعرض محادثاتك مع المكتبات</div>
              <button
                type="button"
                onClick={() => void loginWithGoogle()}
                className="rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-bold text-white cursor-pointer"
              >
                تسجيل الدخول بحساب Google
              </button>
            </div>
          ) : myChats.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
              <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="font-bold text-slate-800 dark:text-slate-100">لا توجد محادثات بعد</div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اضغط زر «محادثة» بجانب أي مكتبة بالأعلى لبدء التواصل المباشر.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {myChats.map((t) => {
                const matchLib = availableLibraries.find((l) => l.uid === t.libraryUid);
                return (
                  <button
                    key={t.threadId}
                    type="button"
                    onClick={() =>
                      setActiveChatLibrary(
                        matchLib || {uid: t.libraryUid, name: t.libraryName, photoURL: libraryLogoUrl || undefined},
                      )
                    }
                    className="w-full text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between gap-3 hover:border-[#0B57D0] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatar name={t.libraryName} photoURL={matchLib?.photoURL} size="sm" />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-slate-900 dark:text-white truncate">
                            {t.libraryName}
                          </span>
                          {t.unreadForUser > 0 && (
                            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold font-mono text-white">
                              {t.unreadForUser}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {t.lastMessageText}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {formatArabicDate(t.updatedAt)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      <LibraryChatDrawer library={activeChatLibrary} onClose={() => setActiveChatLibrary(null)} />
    </main>
  );
};
