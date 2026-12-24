import {getDownloadURL, ref, uploadBytesResumable} from 'firebase/storage';
import {storage} from '../lib/firebase';
import type {LibraryCategory} from '../types';

export const MAX_UPLOAD_SIZE_MB = 100;
export const MAX_UPLOAD_SIZE_BYTES = MAX_UPLOAD_SIZE_MB * 1024 * 1024;

export const ALLOWED_EXTENSIONS = [
  '.pdf',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
  '.txt',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp3',
  '.wav',
  '.m4a',
];

export const ACCEPT_ATTR = ALLOWED_EXTENSIONS.join(',');

function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
}

export function stripFileExtension(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateLibraryFile(file: File, maxSizeMb: number = MAX_UPLOAD_SIZE_MB): string | null {
  if (!file || file.size <= 0) {
    return 'الملف فارغ أو غير صالح.';
  }
  const safeMaxMb = Math.max(1, maxSizeMb);
  if (file.size > safeMaxMb * 1024 * 1024) {
    return `حجم الملف (${(file.size / (1024 * 1024)).toFixed(1)} MB) يتجاوز الحد الأقصى المسموح للملف الواحد (${safeMaxMb} MB).`;
  }
  const ext = getFileExtension(file.name);
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return `نوع الملف (${ext || 'غير معروف'}) غير مدعوم. المسموح: PDF، Word، PowerPoint، Excel، صور (PNG/JPG/WEBP)، أو صوت (MP3/WAV).`;
  }
  return null;
}

function makeSafeStorageFileName(originalName: string): string {
  const ext = getFileExtension(originalName);
  const base = originalName
    .slice(0, originalName.length - ext.length)
    .replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 60);
  return `${Date.now()}_${base || 'file'}${ext}`;
}

export interface UploadResult {
  downloadUrl: string;
  sizeMb: number;
  fileName: string;
}

export function uploadLibraryFile(params: {
  file: File;
  gradeId: number;
  category: LibraryCategory;
  onProgress?: (percent: number) => void;
}): Promise<UploadResult> {
  const {file, gradeId, category, onProgress} = params;
  const err = validateLibraryFile(file);
  if (err) {
    return Promise.reject(new Error(err));
  }

  const safeName = makeSafeStorageFileName(file.name);
  const storagePath = `library/${gradeId}/${category}/${safeName}`;
  const storageRef = ref(storage, storagePath);

  return new Promise<UploadResult>((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, file, {
      contentType: file.type || undefined,
    });

    task.on(
      'state_changed',
      (snap) => {
        if (snap.totalBytes > 0) {
          const pct = Math.round((snap.bytesTransferred / snap.totalBytes) * 100);
          onProgress?.(pct);
        }
      },
      (error: {code?: string; message?: string}) => {
        const code = error?.code || '';
        if (code === 'storage/unauthorized') {
          reject(
            new Error(
              'تعذر الرفع إلى Firebase Storage بسبب صلاحيات التخزين (storage/unauthorized). فعّل Storage Rules في لوحة Firebase أو استخدم تبويب «رابط مباشر / Google Drive».',
            ),
          );
        } else if (code === 'storage/bucket-not-found' || code === 'storage/project-not-found') {
          reject(
            new Error(
              'مساحة Firebase Storage غير مفعّلة بعد على المشروع. فعّلها من لوحة Firebase أو استخدم تبويب «رابط مباشر / Google Drive».',
            ),
          );
        } else if (code === 'storage/canceled') {
          reject(new Error('تم إلغاء رفع الملف.'));
        } else {
          reject(new Error('تعذر رفع الملف إلى التخزين السحابي حاليًا. يمكنك المحاولة مرة أخرى أو إضافة رابط Google Drive مباشر.'));
        }
      },
      async () => {
        try {
          const downloadUrl = await getDownloadURL(task.snapshot.ref);
          const sizeMb = Math.max(0.01, Math.round((file.size / (1024 * 1024)) * 100) / 100);
          resolve({downloadUrl, sizeMb, fileName: file.name});
        } catch {
          reject(new Error('تم رفع الملف لكن تعذر توليد رابط التنزيل.'));
        }
      },
    );
  });
}

export function extractGoogleDriveFileId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes('drive.google.com')) return null;
    const match = parsed.pathname.match(/\/file\/d\/([^/]+)/);
    if (match?.[1]) return match[1];
    const idParam = parsed.searchParams.get('id');
    return idParam || null;
  } catch {
    return null;
  }
}

export function getGoogleDriveEmbedUrl(url: string): string | null {
  const fileId = extractGoogleDriveFileId(url);
  if (!fileId) return null;
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
}

export type ViewerType = 'pdf' | 'gdrive' | 'image' | 'audio' | 'office' | 'other';

export function detectViewerType(rawUrl: string): ViewerType {
  const url = (rawUrl || '').trim();
  if (!url) return 'other';
  if (getGoogleDriveEmbedUrl(url)) return 'gdrive';

  const cleanPath = (() => {
    try {
      const parsed = new URL(url, 'https://example.com');
      return decodeURIComponent(parsed.pathname).toLowerCase();
    } catch {
      return url.split('?')[0].toLowerCase();
    }
  })();

  if (cleanPath.endsWith('.pdf')) return 'pdf';
  if (/\.(png|jpe?g|webp|gif)$/.test(cleanPath)) return 'image';
  if (/\.(mp3|wav|m4a|ogg)$/.test(cleanPath)) return 'audio';
  if (/\.(docx?|pptx?|xlsx?)$/.test(cleanPath)) return 'office';
  return 'other';
}
