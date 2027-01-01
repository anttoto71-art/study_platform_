import {
  clearDriveAccessToken,
  getDriveAccessToken,
} from '../lib/firebase';
import {
  EXAM_TYPES,
  LIBRARY_CATEGORIES,
  type ExamType,
  type LibraryCategory,
} from '../types';

export const DRIVE_ROOT_FOLDER_ID = '1hMrtF3pm45RruUVvYOcvdvHV8A7uMKng';

// Exact grade folder mapping inside each Subject folder under "static data"
export const DRIVE_GRADE_FOLDER_MAP: Record<number, string> = {
  4: 'B_4', // الصف الرابع الابتدائي
  5: 'B_5', // الصف الخامس الابتدائي
  6: 'B_6', // الصف السادس الابتدائي
  7: 'A_1', // الصف الأول الإعدادي
  8: 'A_2', // الصف الثاني الإعدادي
  9: 'A_3', // الصف الثالث الإعدادي
};

export const DRIVE_LIBRARY_FOLDER_MAP: Record<LibraryCategory, string> = {
  textbooks: 'الكتاب المدرسي',
  external: 'الكتب الخارجية',
  notes: 'الملازم',
  summaries: 'الملخصات',
};

export const DRIVE_EXAMS_ROOT_FOLDER = 'الامتحانات';
export const DRIVE_LIBRARIES_ROOT_FOLDER = 'المكتبات';

export const DRIVE_EXAM_TYPE_FOLDER_MAP: Record<ExamType, string> = {
  lesson: 'اختبارات_الدروس_01',
  unit: 'اختبارات_الوحدات_02',
  comprehensive: 'اختبارات_شاملة_03',
  models: 'نماذج_امتحانات_04',
  timed: 'امتحانات_مؤقتة_05',
};

export class DriveAuthExpiredError extends Error {
  constructor() {
    super('انتهت صلاحية ربط Google Drive. اضغط «ربط Google Drive» للمتابعة.');
    this.name = 'DriveAuthExpiredError';
  }
}

export function safeDriveFolderName(raw: string): string {
  const clean = (raw || '').replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean || 'مادة عامة';
}

function normalizeFolderMatch(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function normalizeGradeFolderKey(name: string): string {
  return normalizeFolderMatch(name).replace(/[\s\-_]+/g, '_').toLowerCase();
}

/**
 * Teacher-aware folder structure inside "static data":
 * static data / {subject} / {teacherName} / {B_4..A_3} / {الكتاب المدرسي | الكتب الخارجية | الملازم | الملخصات}
 * (Falls back to static data / {subject} / {B_4..A_3} / {category} if no teacherName is supplied.)
 */
export function getLibraryDrivePath(
  subject: string,
  gradeId: number,
  category: LibraryCategory,
  teacherName?: string,
): string[] {
  const subjectFolder = safeDriveFolderName(subject);
  const gradeFolder = DRIVE_GRADE_FOLDER_MAP[gradeId] || `G_${gradeId}`;
  const catFolder = DRIVE_LIBRARY_FOLDER_MAP[category] || category;
  const cleanTeacher = teacherName?.trim();
  if (cleanTeacher) {
    return [subjectFolder, safeDriveFolderName(cleanTeacher), gradeFolder, catFolder];
  }
  return [subjectFolder, gradeFolder, catFolder];
}

/**
 * Teacher-aware exam folder structure inside "static data":
 * static data / {subject} / {teacherName} / {B_4..A_3} / الامتحانات / {اختبارات_الدروس_01..امتحانات_مؤقتة_05}
 * (Falls back to static data / {subject} / {B_4..A_3} / الامتحانات / {type} if no teacherName is supplied.)
 */
export function getExamDrivePath(
  subject: string,
  gradeId: number,
  examType: ExamType,
  teacherName?: string,
): string[] {
  const subjectFolder = safeDriveFolderName(subject);
  const gradeFolder = DRIVE_GRADE_FOLDER_MAP[gradeId] || `G_${gradeId}`;
  const typeFolder = DRIVE_EXAM_TYPE_FOLDER_MAP[examType];
  if (!typeFolder) {
    throw new Error(`نوع الامتحان غير معروف: ${examType}`);
  }
  const cleanTeacher = teacherName?.trim();
  if (cleanTeacher) {
    return [subjectFolder, safeDriveFolderName(cleanTeacher), gradeFolder, DRIVE_EXAMS_ROOT_FOLDER, typeFolder];
  }
  return [subjectFolder, gradeFolder, DRIVE_EXAMS_ROOT_FOLDER, typeFolder];
}

/**
 * Print library upload folder inside "static data":
 * static data / المكتبات / {libraryName}
 */
export function getLibraryPrintDrivePath(libraryName: string): string[] {
  const cleanLib = (libraryName || '').replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
  return [DRIVE_LIBRARIES_ROOT_FOLDER, cleanLib || 'مكتبة عامة'];
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const folderIdCache = new Map<string, string>();

export function clearDriveFolderCache(): void {
  folderIdCache.clear();
}

interface DriveErrorPayload {
  error?: {
    message?: string;
    status?: string;
    errors?: Array<{reason?: string; message?: string}>;
  };
}

function formatDriveError(status: number, body: DriveErrorPayload | null): string {
  const message = body?.error?.message || '';
  const reason = body?.error?.errors?.[0]?.reason || body?.error?.status || '';
  const lower = `${reason} ${message}`.toLowerCase();

  if (status === 403) {
    if (
      lower.includes('accessnotconfigured') ||
      lower.includes('service_disabled') ||
      lower.includes('has not been used in project') ||
      lower.includes('drive api')
    ) {
      return 'خدمة Google Drive API غير مفعّلة بعد في مشروع Google Cloud (gen-lang-client-0491724109). افتح رابط التفعيل من Google Cloud Console ثم فعّلها وأعد المحاولة.';
    }
    if (
      lower.includes('insufficientpermissions') ||
      lower.includes('insufficient authentication scopes') ||
      lower.includes('access_token_scope_insufficient')
    ) {
      return 'لم يتم تفعيل مربّع صلاحية Google Drive أثناء تسجيل الدخول. اضغط «فصل الجلسة» ثم «ربط Google Drive» وتأكد من وضع علامة ✓ أمام صلاحية Google Drive.';
    }
    if (lower.includes('storagequotaexceeded')) {
      return 'مساحة التخزين في حساب Google Drive المتصل ممتلئة.';
    }
    return message
      ? `لا توجد صلاحية كافية على مجلد Google Drive. تأكد أن الحساب المتصل يملك صلاحية التعديل على المجلد. (تفاصيل Google: ${message})`
      : 'لا توجد صلاحية كافية على مجلد Google Drive. تأكد أن الحساب المتصل يملك صلاحية التعديل على المجلد.';
  }

  if (message) {
    return `خطأ من Google Drive (${status}): ${message}`;
  }
  return `فشل طلب Google Drive (${status})`;
}

async function driveFetchJson<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const resp = await fetch(url, {...init, headers});
  if (resp.status === 401) {
    clearDriveAccessToken();
    throw new DriveAuthExpiredError();
  }
  if (!resp.ok) {
    let errBody: DriveErrorPayload | null = null;
    try {
      errBody = (await resp.json()) as DriveErrorPayload;
    } catch {
      errBody = null;
    }
    console.error('Google Drive API error:', resp.status, errBody);
    throw new Error(formatDriveError(resp.status, errBody));
  }
  if (resp.status === 204) {
    return {} as T;
  }
  return (await resp.json()) as T;
}

async function listChildFolders(
  accessToken: string,
  parentId: string,
): Promise<Array<{id: string; name: string}>> {
  const out: Array<{id: string; name: string}> = [];
  let pageToken = '';
  const q = `'${escapeDriveQueryValue(parentId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  for (let page = 0; page < 25; page++) {
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q,
    )}&fields=nextPageToken,files(id,name)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const data = await driveFetchJson<{
      files?: Array<{id: string; name: string}>;
      nextPageToken?: string;
    }>(url, accessToken);
    if (Array.isArray(data.files)) out.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return out;
}

async function listFilesInFolder(
  accessToken: string,
  parentId: string,
): Promise<Array<{id: string; name: string; mimeType?: string; size?: string}>> {
  const out: Array<{id: string; name: string; mimeType?: string; size?: string}> = [];
  let pageToken = '';
  const q = `'${escapeDriveQueryValue(
    parentId,
  )}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`;
  for (let page = 0; page < 30; page++) {
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q,
    )}&fields=nextPageToken,files(id,name,mimeType,size)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const data = await driveFetchJson<{
      files?: Array<{id: string; name: string; mimeType?: string; size?: string}>;
      nextPageToken?: string;
    }>(url, accessToken);
    if (Array.isArray(data.files)) out.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return out;
}

async function findChildFolder(
  accessToken: string,
  parentId: string,
  folderName: string,
): Promise<string | null> {
  const targetNorm = normalizeFolderMatch(folderName);
  const cacheKey = `${parentId}::${targetNorm}`;
  const cached = folderIdCache.get(cacheKey);
  if (cached) return cached;

  // Query directly first
  const q = `'${escapeDriveQueryValue(parentId)}' in parents and name = '${escapeDriveQueryValue(
    folderName,
  )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    q,
  )}&fields=files(id,name)&pageSize=20&includeItemsFromAllDrives=true&supportsAllDrives=true`;

  const data = await driveFetchJson<{files?: Array<{id: string; name: string}>}>(url, accessToken);
  let found = data.files?.[0]?.id || null;

  // Resilient fallback: match trimmed/normalized NFC names inside parent folder so we never misplace or duplicate
  if (!found) {
    const children = await listChildFolders(accessToken, parentId);
    const matched = children.find((f) => normalizeFolderMatch(f.name) === targetNorm);
    if (matched) found = matched.id;
  }

  if (found) {
    folderIdCache.set(cacheKey, found);
  }
  return found;
}

async function createChildFolder(
  accessToken: string,
  parentId: string,
  folderName: string,
): Promise<string> {
  const cleanName = folderName.trim();
  const data = await driveFetchJson<{id: string}>(
    'https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true',
    accessToken,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
    },
  );
  if (!data.id) {
    throw new Error(`تعذر إنشاء المجلد «${cleanName}» في Google Drive.`);
  }
  folderIdCache.set(`${parentId}::${normalizeFolderMatch(cleanName)}`, data.id);
  return data.id;
}

/**
 * Resolves EVERY folder segment inside the Drive root folder strictly in order,
 * creating missing subfolders and refusing to fall back to a parent folder.
 */
export async function ensureDriveFolderPath(
  accessToken: string,
  segments: string[],
  rootFolderId = DRIVE_ROOT_FOLDER_ID,
): Promise<string> {
  let currentId = rootFolderId;
  for (const rawName of segments) {
    const name = rawName.trim();
    if (!name) continue;
    const existing = await findChildFolder(accessToken, currentId, name);
    const nextId = existing || (await createChildFolder(accessToken, currentId, name));
    if (!nextId || nextId === currentId) {
      throw new Error(`تعذر تجهيز المجلد الفرعي «${name}» داخل Google Drive.`);
    }
    currentId = nextId;
  }
  return currentId;
}

/**
 * Creates the complete folder structure for a new subject (optionally under a teacher folder) inside static data:
 * static data / {subject} / [{teacherName} /] {B_4..A_3} / {4 library folders + الامتحانات / exam subfolders}
 */
export async function ensureSubjectDriveStructure(params: {
  subject: string;
  teacherName?: string;
  accessToken?: string | null;
  onStatus?: (msg: string) => void;
}): Promise<void> {
  const accessToken = params.accessToken ?? getDriveAccessToken();
  if (!accessToken) throw new DriveAuthExpiredError();
  const subjectFolder = safeDriveFolderName(params.subject);
  const teacherFolder = params.teacherName?.trim() ? safeDriveFolderName(params.teacherName) : '';
  const baseSegments = teacherFolder ? [subjectFolder, teacherFolder] : [subjectFolder];
  const baseLabel = baseSegments.join(' / ');

  params.onStatus?.(`تجهيز مجلد «${baseLabel}»...`);
  const parentId = await ensureDriveFolderPath(accessToken, baseSegments);

  for (const gradeFolder of Object.values(DRIVE_GRADE_FOLDER_MAP)) {
    params.onStatus?.(`تجهيز ${baseLabel} / ${gradeFolder}...`);
    const gradeId = await ensureDriveFolderPath(accessToken, [gradeFolder], parentId);

    for (const cat of LIBRARY_CATEGORIES) {
      await ensureDriveFolderPath(accessToken, [DRIVE_LIBRARY_FOLDER_MAP[cat.id]], gradeId);
    }
    const examsRootId = await ensureDriveFolderPath(accessToken, [DRIVE_EXAMS_ROOT_FOLDER], gradeId);
    for (const t of EXAM_TYPES) {
      await ensureDriveFolderPath(accessToken, [DRIVE_EXAM_TYPE_FOLDER_MAP[t.id]], examsRootId);
    }
  }
}

export interface DriveUploadedFile {
  fileId: string;
  fileName: string;
  viewUrl: string;
  previewUrl: string;
  sizeMb: number;
  mimeType: string;
  drivePathLabel: string;
  shareWarning?: string;
}

function makeDriveReaderLinkPermission(accessToken: string, fileId: string): Promise<string | undefined> {
  return fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    },
  )
    .then((resp) => {
      if (resp.ok) return undefined;
      return 'تم رفع الملف لكن تأكد من مشاركة المجلد الرئيسي على Google Drive كـ «أي شخص لديه الرابط يمكنه العرض» حتى يراه الطلاب.';
    })
    .catch(() => 'تم رفع الملف لكن تعذر ضبط صلاحية المشاهدة العامة تلقائيًا.');
}

/**
 * Uploads a file directly into the deepest leaf Google Drive subfolder using multipart upload with progress.
 */
export async function uploadFileToDrive(params: {
  file: File;
  folderSegments: string[];
  accessToken?: string | null;
  rootFolderId?: string;
  onProgress?: (percent: number) => void;
}): Promise<DriveUploadedFile> {
  const {file, folderSegments, rootFolderId = DRIVE_ROOT_FOLDER_ID, onProgress} = params;
  const accessToken = params.accessToken ?? getDriveAccessToken();
  if (!accessToken) {
    throw new DriveAuthExpiredError();
  }

  const cleanSegments = folderSegments.map((s) => s.trim()).filter(Boolean);
  if (cleanSegments.length === 0) {
    throw new Error('مسار الرفع في Google Drive غير محدد.');
  }

  const targetFolderId = await ensureDriveFolderPath(accessToken, cleanSegments, rootFolderId);

  const metadata = {
    name: file.name,
    parents: [targetFolderId],
    mimeType: file.type || 'application/octet-stream',
  };

  let uploaded: {
    id: string;
    name: string;
    mimeType?: string;
    size?: string;
  };

  if (file.size > 4 * 1024 * 1024) {
    // Resumable upload handles arbitrarily large files reliably with live progress
    const initResp = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': metadata.mimeType,
          'X-Upload-Content-Length': String(file.size),
        },
        body: JSON.stringify(metadata),
      },
    );
    if (initResp.status === 401) {
      clearDriveAccessToken();
      throw new DriveAuthExpiredError();
    }
    if (!initResp.ok) {
      let errBody: DriveErrorPayload | null = null;
      try {
        errBody = (await initResp.json()) as DriveErrorPayload;
      } catch {
        errBody = null;
      }
      throw new Error(formatDriveError(initResp.status, errBody));
    }
    const uploadUrl = initResp.headers.get('location');
    if (!uploadUrl) {
      throw new Error('تعذر بدء جلسة رفع الملف الكبير إلى Google Drive.');
    }
    uploaded = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      xhr.setRequestHeader('Content-Type', metadata.mimeType);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(`فشل رفع الملف الكبير (${xhr.status}).`));
          return;
        }
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('تعذر قراءة استجابة Google Drive بعد الرفع.'));
        }
      };
      xhr.onerror = () => reject(new Error('انقطع الاتصال أثناء رفع الملف إلى Google Drive.'));
      xhr.send(file);
    });
  } else {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], {type: 'application/json'}));
    form.append('file', file);

    uploaded = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(
        'POST',
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size&supportsAllDrives=true',
      );
      xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };

      xhr.onload = () => {
        if (xhr.status === 401) {
          clearDriveAccessToken();
          reject(new DriveAuthExpiredError());
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          let errBody: DriveErrorPayload | null = null;
          try {
            errBody = JSON.parse(xhr.responseText) as DriveErrorPayload;
          } catch {
            errBody = null;
          }
          console.error('Google Drive upload error:', xhr.status, errBody);
          reject(new Error(formatDriveError(xhr.status, errBody)));
          return;
        }
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('تعذر قراءة استجابة Google Drive بعد الرفع.'));
        }
      };

      xhr.onerror = () => reject(new Error('انقطع الاتصال أثناء رفع الملف إلى Google Drive.'));
      xhr.send(form);
    });
  }

  onProgress?.(100);
  const shareWarning = await makeDriveReaderLinkPermission(accessToken, uploaded.id);
  const byteSize = Number(uploaded.size) || file.size;
  const sizeMb = Math.max(0.01, Math.round((byteSize / (1024 * 1024)) * 100) / 100);

  return {
    fileId: uploaded.id,
    fileName: uploaded.name || file.name,
    viewUrl: `https://drive.google.com/file/d/${uploaded.id}/view`,
    previewUrl: `https://drive.google.com/file/d/${uploaded.id}/preview`,
    sizeMb,
    mimeType: uploaded.mimeType || file.type || 'application/octet-stream',
    drivePathLabel: cleanSegments.join(' / '),
    shareWarning,
  };
}

export interface DriveListedFile {
  id: string;
  name: string;
  mimeType: string;
  sizeMb: number;
  viewUrl: string;
  subject: string;
  teacherName?: string;
  teacherFolderId?: string;
  gradeId: number;
  category: LibraryCategory;
}

/**
 * Discovers ALL subject folders directly under "static data" and scans metadata ONLY
 * (zero file bytes downloaded!) across BOTH:
 * - New layout:    static data / {subject} / {teacherName} / {B_4..A_3} / {category}
 * - Legacy layout: static data / {subject} / {B_4..A_3} / {category}
 */
export async function scanLibraryFilesInDrive(params: {
  accessToken?: string | null;
  rootFolderId?: string;
  onStatus?: (msg: string) => void;
}): Promise<DriveListedFile[]> {
  const accessToken = params.accessToken ?? getDriveAccessToken();
  if (!accessToken) throw new DriveAuthExpiredError();
  const rootFolderId = params.rootFolderId ?? DRIVE_ROOT_FOLDER_ID;

  const discovered: DriveListedFile[] = [];
  const gradeFolderToId = new Map<string, number>(
    Object.entries(DRIVE_GRADE_FOLDER_MAP).map(([gIdStr, name]) => [normalizeGradeFolderKey(name), Number(gIdStr)]),
  );
  const cats = Object.entries(DRIVE_LIBRARY_FOLDER_MAP) as Array<[LibraryCategory, string]>;

  const scanGradeFolder = async (
    subjectName: string,
    gradeFolderId: string,
    gradeFolderName: string,
    gradeId: number,
    teacherName?: string,
    teacherFolderId?: string,
  ) => {
    const labelPrefix = teacherName ? `${subjectName} / ${teacherName} / ${gradeFolderName}` : `${subjectName} / ${gradeFolderName}`;
    for (const [category, catFolderName] of cats) {
      params.onStatus?.(`جاري فحص ${labelPrefix} / ${catFolderName}...`);
      const catFolderId = await findChildFolder(accessToken, gradeFolderId, catFolderName);
      if (!catFolderId) continue;

      const files = await listFilesInFolder(accessToken, catFolderId);
      for (const f of files) {
        const bytes = Number(f.size) || 0;
        discovered.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType || 'application/octet-stream',
          sizeMb: bytes > 0 ? Math.max(0.01, Math.round((bytes / (1024 * 1024)) * 100) / 100) : 0,
          viewUrl: `https://drive.google.com/file/d/${f.id}/view`,
          subject: subjectName,
          ...(teacherName ? {teacherName} : {}),
          ...(teacherFolderId ? {teacherFolderId} : {}),
          gradeId,
          category,
        });
      }
    }
  };

  params.onStatus?.('جاري قراءة مجلدات المواد داخل static data...');
  const rootChildren = await listChildFolders(accessToken, rootFolderId);
  const libsNorm = normalizeFolderMatch(DRIVE_LIBRARIES_ROOT_FOLDER);
  const subjectFolders = rootChildren.filter((f) => {
    const norm = normalizeFolderMatch(f.name);
    return !gradeFolderToId.has(norm) && norm !== libsNorm;
  });

  for (const subjectFolder of subjectFolders) {
    const subjectName = subjectFolder.name.trim();
    const subjectChildren = await listChildFolders(accessToken, subjectFolder.id);
    for (const child of subjectChildren) {
      const directGradeId = gradeFolderToId.get(normalizeGradeFolderKey(child.name));
      if (directGradeId !== undefined) {
        await scanGradeFolder(subjectName, child.id, child.name.trim(), directGradeId);
      } else {
        const teacherName = child.name.trim();
        const teacherFolderId = child.id;
        const teacherChildren = await listChildFolders(accessToken, child.id);
        for (const tChild of teacherChildren) {
          const nestedGradeId = gradeFolderToId.get(normalizeGradeFolderKey(tChild.name));
          if (nestedGradeId === undefined) continue;
          await scanGradeFolder(
            subjectName,
            tChild.id,
            tChild.name.trim(),
            nestedGradeId,
            teacherName,
            teacherFolderId,
          );
        }
      }
    }
  }
  return discovered;
}

/**
 * Extracts a Google Drive file ID from common view/preview/open URLs.
 */
export function extractGoogleDriveFileId(url: string): string | null {
  if (!url) return null;
  const byPath = url.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (byPath) return byPath[1];
  const byParam = url.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (byParam) return byParam[1];
  return null;
}

export interface DriveListedExamFile {
  id: string;
  name: string;
  mimeType: string;
  sizeMb: number;
  viewUrl: string;
  subject: string;
  teacherName?: string;
  teacherFolderId?: string;
  gradeId: number;
  examType: ExamType;
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Discovers Word (.docx) exam files inside BOTH:
 * - New layout:    static data / {subject} / {teacherName} / {B_4..A_3} / الامتحانات / {type}
 * - Legacy layout: static data / {subject} / {B_4..A_3} / الامتحانات / {type}
 * Downloads metadata only; individual files are fetched one by one during sequential admin review.
 */
export async function scanExamFilesInDrive(params: {
  accessToken?: string | null;
  rootFolderId?: string;
  includePdf?: boolean;
  onStatus?: (msg: string) => void;
}): Promise<DriveListedExamFile[]> {
  const accessToken = params.accessToken ?? getDriveAccessToken();
  if (!accessToken) throw new DriveAuthExpiredError();
  const rootFolderId = params.rootFolderId ?? DRIVE_ROOT_FOLDER_ID;
  const includePdf = params.includePdf !== false;

  const discovered: DriveListedExamFile[] = [];
  const gradeFolderToId = new Map<string, number>(
    Object.entries(DRIVE_GRADE_FOLDER_MAP).map(([gIdStr, name]) => [normalizeGradeFolderKey(name), Number(gIdStr)]),
  );
  const examTypes = Object.entries(DRIVE_EXAM_TYPE_FOLDER_MAP) as Array<[ExamType, string]>;

  const scanGradeExamsFolder = async (
    subjectName: string,
    gradeFolderId: string,
    gradeFolderName: string,
    gradeId: number,
    teacherName?: string,
    teacherFolderId?: string,
  ) => {
    const examsRootId = await findChildFolder(accessToken, gradeFolderId, DRIVE_EXAMS_ROOT_FOLDER);
    if (!examsRootId) return;

    const labelPrefix = teacherName ? `${subjectName} / ${teacherName} / ${gradeFolderName}` : `${subjectName} / ${gradeFolderName}`;
    for (const [examType, typeFolderName] of examTypes) {
      params.onStatus?.(`جاري فحص امتحانات ${labelPrefix} / ${typeFolderName}...`);
      const typeFolderId = await findChildFolder(accessToken, examsRootId, typeFolderName);
      if (!typeFolderId) continue;

      const files = await listFilesInFolder(accessToken, typeFolderId);
      for (const f of files) {
        const lower = f.name.toLowerCase();
        const isDocx =
          lower.endsWith('.docx') ||
          f.mimeType === DOCX_MIME ||
          f.mimeType === 'application/vnd.google-apps.document';
        const isPdf = lower.endsWith('.pdf') || f.mimeType === 'application/pdf';
        if (!isDocx && !(includePdf && isPdf)) continue;
        const bytes = Number(f.size) || 0;
        discovered.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType || (isPdf ? 'application/pdf' : DOCX_MIME),
          sizeMb: bytes > 0 ? Math.max(0.01, Math.round((bytes / (1024 * 1024)) * 100) / 100) : 0,
          viewUrl: `https://drive.google.com/file/d/${f.id}/view`,
          subject: subjectName,
          ...(teacherName ? {teacherName} : {}),
          ...(teacherFolderId ? {teacherFolderId} : {}),
          gradeId,
          examType,
        });
      }
    }
  };

  params.onStatus?.('جاري قراءة مجلدات المواد داخل static data...');
  const rootChildren = await listChildFolders(accessToken, rootFolderId);
  const libsNorm = normalizeFolderMatch(DRIVE_LIBRARIES_ROOT_FOLDER);
  const subjectFolders = rootChildren.filter((f) => {
    const norm = normalizeFolderMatch(f.name);
    return !gradeFolderToId.has(norm) && norm !== libsNorm;
  });

  for (const subjectFolder of subjectFolders) {
    const subjectName = subjectFolder.name.trim();
    const subjectChildren = await listChildFolders(accessToken, subjectFolder.id);
    for (const child of subjectChildren) {
      const directGradeId = gradeFolderToId.get(normalizeGradeFolderKey(child.name));
      if (directGradeId !== undefined) {
        await scanGradeExamsFolder(subjectName, child.id, child.name.trim(), directGradeId);
      } else {
        const teacherName = child.name.trim();
        const teacherFolderId = child.id;
        const teacherChildren = await listChildFolders(accessToken, child.id);
        for (const tChild of teacherChildren) {
          const nestedGradeId = gradeFolderToId.get(normalizeGradeFolderKey(tChild.name));
          if (nestedGradeId === undefined) continue;
          await scanGradeExamsFolder(
            subjectName,
            tChild.id,
            tChild.name.trim(),
            nestedGradeId,
            teacherName,
            teacherFolderId,
          );
        }
      }
    }
  }
  return discovered;
}

/**
 * Downloads a single Drive file (or exports a Google Doc to .docx) as a browser File object.
 */
export async function downloadDriveFileAsFile(params: {
  fileId: string;
  fileName: string;
  mimeType: string;
  accessToken?: string | null;
}): Promise<File> {
  const accessToken = params.accessToken ?? getDriveAccessToken();
  if (!accessToken) throw new DriveAuthExpiredError();

  const isGoogleDoc = params.mimeType === 'application/vnd.google-apps.document';
  const url = isGoogleDoc
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        params.fileId,
      )}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        params.fileId,
      )}?alt=media&supportsAllDrives=true`;

  const resp = await fetch(url, {
    headers: {Authorization: `Bearer ${accessToken}`},
  });
  if (resp.status === 401) {
    clearDriveAccessToken();
    throw new DriveAuthExpiredError();
  }
  if (!resp.ok) {
    throw new Error(`تعذر تحميل الملف «${params.fileName}» من Google Drive (${resp.status}).`);
  }
  const blob = await resp.blob();
  const safeName = params.fileName.toLowerCase().endsWith('.docx')
    ? params.fileName
    : `${params.fileName}.docx`;
  return new File([blob], safeName, {type: DOCX_MIME});
}

/**
 * Moves a file to Trash in Google Drive (MUST only be called after explicit user confirmation!).
 */
export async function trashDriveFile(fileId: string, accessToken?: string | null): Promise<void> {
  const token = accessToken ?? getDriveAccessToken();
  if (!token) throw new DriveAuthExpiredError();

  await driveFetchJson(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    token,
    {
      method: 'PATCH',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({trashed: true}),
    },
  );
}

export function getDrivePreviewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
}

export function getDriveDirectDownloadUrl(fileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

/**
 * Initiates a server-authorized resumable Drive upload session so ANY user
 * can upload arbitrarily large files straight into Google Drive without needing Drive login.
 * Returns null if server-side Drive service account is not configured (HTTP 503).
 */
export async function uploadPrintFileViaServerResumable(params: {
  file: File;
  libraryName: string;
  idToken: string;
  onProgress?: (percent: number) => void;
}): Promise<DriveUploadedFile | null> {
  const {file, libraryName, idToken, onProgress} = params;
  const initResp = await fetch('/api/print/drive/init-upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      libraryName,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
    }),
  });

  if (initResp.status === 503) {
    return null;
  }

  const initJson = (await initResp.json().catch(() => ({}))) as {
    ok?: boolean;
    uploadUrl?: string;
    drivePathLabel?: string;
    error?: string;
  };
  if (!initResp.ok || !initJson.ok || !initJson.uploadUrl) {
    throw new Error(initJson.error || 'تعذر بدء رفع الملف إلى الخادم السحابي.');
  }

  const mimeType = sanitizeClientDriveMimeType(file.type);
  const uploaded = await new Promise<{id: string; name?: string; mimeType?: string; size?: string}>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', initJson.uploadUrl!);
      xhr.setRequestHeader('Content-Type', mimeType);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress?.(Math.min(96, Math.round((ev.loaded / ev.total) * 96)));
        }
      };

      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(formatDrivePutError(xhr.status, xhr.responseText, false)));
          return;
        }
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('تعذر قراءة استجابة Google Drive بعد اكتمال الرفع.'));
        }
      };

      xhr.onerror = () => reject(new Error('انقطع الاتصال أثناء رفع الملف إلى Google Drive.'));
      xhr.send(file);
    },
  );

  if (!uploaded.id) {
    throw new Error('لم يتم استلام معرّف الملف بعد الرفع.');
  }

  const finResp = await fetch('/api/print/drive/finalize-upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({fileId: uploaded.id}),
  });
  const finJson = (await finResp.json().catch(() => ({}))) as {
    viewUrl?: string;
    previewUrl?: string;
  };

  onProgress?.(100);
  const byteSize = Number(uploaded.size) || file.size;
  return {
    fileId: uploaded.id,
    fileName: uploaded.name || file.name,
    viewUrl: finJson.viewUrl || `https://drive.google.com/file/d/${uploaded.id}/view`,
    previewUrl: finJson.previewUrl || getDrivePreviewUrl(uploaded.id),
    sizeMb: Math.max(0.01, Math.round((byteSize / (1024 * 1024)) * 100) / 100),
    mimeType: uploaded.mimeType || mimeType,
    drivePathLabel: initJson.drivePathLabel || '',
  };
}

/**
 * Deletes (or trashes as fallback) a print-order file from Google Drive automatically via the server.
 * Returns true if deleted/trashed via server, false if server Drive credentials are not configured.
 */
export async function deletePrintDriveFileViaServer(params: {
  orderId: string;
  fileId: string;
  idToken: string;
}): Promise<boolean> {
  const resp = await fetch('/api/print/drive/delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({orderId: params.orderId, fileId: params.fileId}),
  });
  if (resp.status === 503) return false;
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || 'تعذر حذف الملف من Google Drive.');
  }
  return true;
}

export interface ServerContentUploadResult {
  fileId: string;
  fileName: string;
  viewUrl: string;
  previewUrl: string;
  sizeMb: number;
  fileSizeBytes?: number;
  mimeType: string;
  requiresApproval?: boolean;
  drivePathLabel?: string;
  shareWarning?: string;
}

/**
 * Checks whether the server-side Google Drive Service Account is configured.
 */
export async function checkContentDriveServerStatus(): Promise<boolean> {
  try {
    const resp = await fetch('/api/content/drive/status');
    if (!resp.ok) return false;
    const json = (await resp.json().catch(() => ({}))) as {configured?: boolean};
    return Boolean(json.configured);
  } catch {
    return false;
  }
}

/**
 * Uploads a library or exam file directly to Google Drive via server-side resumable upload session.
 * Returns null if the server returns 503 (service account not configured).
 * NEVER exposes folder paths to non-admin callers.
 */
function sanitizeClientDriveMimeType(raw: string): string {
  const cleaned = String(raw || '').split(';')[0].trim().slice(0, 120);
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(cleaned)
    ? cleaned
    : 'application/octet-stream';
}

function formatDrivePutError(status: number, responseText: string, showAdminDetails: boolean): string {
  let reason = '';
  let message = '';
  try {
    const parsed = JSON.parse(responseText || '{}') as {
      error?: {errors?: Array<{reason?: string}>; status?: string; message?: string};
    };
    reason = parsed.error?.errors?.[0]?.reason || parsed.error?.status || '';
    message = parsed.error?.message || '';
  } catch {
    // responseText may be empty (e.g. CORS-opaque body) or non-JSON
  }
  const lower = `${reason} ${message} ${responseText}`.toLowerCase();
  if (reason === 'storageQuotaExceeded' || lower.includes('storage quota')) {
    return showAdminDetails
      ? 'Google Drive رفض الرفع (403 / storageQuotaExceeded): حساب الخدمة لا يملك مساحة تخزين داخل My Drive الشخصي (أو انتهت صلاحية OAuth Refresh Token). استخدم «رفع عبر Google Drive الخاص بي» الآن، أو حدّث متغيرات GOOGLE_DRIVE_OAUTH_* على الخادم.'
      : 'مساحة التخزين السحابي غير مفعّلة حاليًا لحساب الرفع. يرجى التواصل مع الإدارة.';
  }
  if (reason === 'insufficientFilePermissions' || reason === 'forbidden' || lower.includes('permission')) {
    return showAdminDetails
      ? `لا توجد صلاحية كتابة داخل مجلد المدرس في Google Drive (${status}${reason ? ` / ${reason}` : ''}). تأكد من منح حساب الرفع صلاحية «محرر» على مجلد static data ومجلد المدرس.`
      : 'ليست لدى خدمة الرفع صلاحية حفظ الملف داخل المجلد حاليًا. يرجى التواصل مع الإدارة.';
  }
  if (reason === 'accessNotConfigured') {
    return showAdminDetails
      ? `Google Drive API غير مفعّل في مشروع Google Cloud (${status}).`
      : 'خدمة رفع الملفات غير مفعّلة حاليًا. يرجى التواصل مع الإدارة.';
  }
  if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || status === 429) {
    return 'تم الوصول لحد مؤقت في Google Drive، انتظر لحظة ثم أعد المحاولة.';
  }
  if (showAdminDetails && (reason || message)) {
    return `تعذر رفع الملف (${status}${reason ? ` / ${reason}` : ''}${message ? `: ${message.slice(0, 140)}` : ''}).`;
  }
  if (showAdminDetails && status === 403) {
    return 'تعذر رفع الملف (403 من Google Drive): غالبًا بسبب عدم وجود صلاحية محرر على المجلد أو انتهاء مساحة/صلاحية حساب الخدمة (أو OAuth Refresh Token). يمكنك استخدام «رفع عبر Google Drive الخاص بي».';
  }
  return `تعذر رفع الملف (${status}).`;
}

export async function uploadContentFileToDriveViaServer(params: {
  file: File;
  kind: 'library' | 'exam';
  subject: string;
  gradeId: number;
  category?: LibraryCategory;
  examType?: ExamType;
  teacherFolderName?: string;
  teacherFolderId?: string;
  batchTotalBytes?: number;
  idToken: string;
  isAdmin?: boolean;
  onProgress?: (percent: number) => void;
}): Promise<ServerContentUploadResult | null> {
  const {
    file,
    kind,
    subject,
    gradeId,
    category,
    examType,
    teacherFolderName,
    teacherFolderId,
    batchTotalBytes,
    idToken,
    isAdmin = false,
    onProgress,
  } = params;

  const initResp = await fetch('/api/content/drive/init-upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      kind,
      subject,
      gradeId,
      ...(category ? {category} : {}),
      ...(examType ? {examType} : {}),
      ...(teacherFolderName ? {teacherFolderName} : {}),
      ...(teacherFolderId ? {teacherFolderId} : {}),
      ...(typeof batchTotalBytes === 'number' && batchTotalBytes > 0 ? {batchTotalBytes} : {}),
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
    }),
  });

  if (initResp.status === 503) {
    return null;
  }

  const initJson = (await initResp.json().catch(() => ({}))) as {
    ok?: boolean;
    uploadUrl?: string;
    drivePathLabel?: string;
    requiresApproval?: boolean;
    error?: string;
  };
  if (!initResp.ok || !initJson.ok || !initJson.uploadUrl) {
    throw new Error(initJson.error || 'تعذر بدء رفع الملف إلى الخادم السحابي.');
  }

  const mimeType = sanitizeClientDriveMimeType(file.type);
  const uploaded = await new Promise<{id: string; name?: string; mimeType?: string; size?: string}>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', initJson.uploadUrl!);
      xhr.setRequestHeader('Content-Type', mimeType);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress?.(Math.min(96, Math.round((ev.loaded / ev.total) * 96)));
        }
      };

      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(formatDrivePutError(xhr.status, xhr.responseText, isAdmin)));
          return;
        }
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('تعذر قراءة استجابة الرفع بعد اكتماله.'));
        }
      };

      xhr.onerror = () => reject(new Error('انقطع الاتصال أثناء رفع الملف.'));
      xhr.send(file);
    },
  );

  if (!uploaded.id) {
    throw new Error('لم يتم استلام معرّف الملف بعد الرفع.');
  }

  const finResp = await fetch('/api/content/drive/finalize-upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      fileId: uploaded.id,
      ...(initJson.requiresApproval ? {skipPublicShare: true} : {}),
    }),
  });
  const finJson = (await finResp.json().catch(() => ({}))) as {
    viewUrl?: string;
    previewUrl?: string;
    requiresApproval?: boolean;
    shareWarning?: string;
  };

  onProgress?.(100);
  const byteSize = Number(uploaded.size) || file.size;
  return {
    fileId: uploaded.id,
    fileName: uploaded.name || file.name,
    viewUrl: finJson.viewUrl || `https://drive.google.com/file/d/${uploaded.id}/view`,
    previewUrl: finJson.previewUrl || getDrivePreviewUrl(uploaded.id),
    sizeMb: Math.max(0.01, Math.round((byteSize / (1024 * 1024)) * 100) / 100),
    fileSizeBytes: byteSize,
    mimeType: uploaded.mimeType || mimeType,
    ...(initJson.requiresApproval || finJson.requiresApproval ? {requiresApproval: true} : {}),
    ...(initJson.drivePathLabel ? {drivePathLabel: initJson.drivePathLabel} : {}),
    ...(finJson.shareWarning ? {shareWarning: finJson.shareWarning} : {}),
  };
}

/**
 * Admin-only server scan for Drive library or exam files (supports pagination & teacherFolderId).
 * Returns null if server Drive credentials are not configured (503).
 */
export async function scanDriveContentViaServer<T = DriveListedFile | DriveListedExamFile>(params: {
  idToken: string;
  kind: 'library' | 'exams';
  includePdfExams?: boolean;
}): Promise<T[] | null> {
  const resp = await fetch('/api/content/drive/scan', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      kind: params.kind,
      includePdfExams: params.includePdfExams !== false,
    }),
  });
  if (resp.status === 503) return null;
  const json = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    files?: T[];
    error?: string;
  };
  if (!resp.ok || !json.ok || !Array.isArray(json.files)) {
    throw new Error(json.error || 'تعذر فحص مجلدات Google Drive.');
  }
  return json.files;
}

/**
 * Admin-only server download for an exam file during Drive sync queue review.
 * Returns null if server returns 503.
 */
export async function downloadDriveFileViaServer(params: {
  idToken: string;
  fileId: string;
  fileName: string;
  mimeType: string;
}): Promise<File | null> {
  const isGoogleDoc = params.mimeType === 'application/vnd.google-apps.document';
  const url = `/api/content/drive/download/${encodeURIComponent(params.fileId)}${
    isGoogleDoc ? '?exportDocx=1' : ''
  }`;
  const resp = await fetch(url, {
    headers: {Authorization: `Bearer ${params.idToken}`},
  });
  if (resp.status === 503) return null;
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || `تعذر تحميل الملف «${params.fileName}» من Google Drive.`);
  }
  const blob = await resp.blob();
  const isPdf = params.fileName.toLowerCase().endsWith('.pdf') || params.mimeType === 'application/pdf';
  const safeName = isGoogleDoc && !params.fileName.toLowerCase().endsWith('.docx')
    ? `${params.fileName}.docx`
    : params.fileName;
  return new File([blob], safeName, {
    type: isGoogleDoc ? DOCX_MIME : isPdf ? 'application/pdf' : params.mimeType || DOCX_MIME,
  });
}

/**
 * Admin-only server trash helper for content files in Drive.
 * Returns false if server Drive credentials are not configured (503).
 */
export async function trashDriveContentFileViaServer(params: {
  idToken: string;
  fileId: string;
}): Promise<boolean> {
  const resp = await fetch('/api/content/drive/trash', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({fileId: params.fileId}),
  });
  if (resp.status === 503) return false;
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || 'تعذر نقل الملف إلى سلة مهملات Google Drive.');
  }
  return true;
}

/**
 * Grants public read access to an approved Drive file (called by Admin upon approving a >100 MB upload).
 */
export async function finalizeDriveContentFileViaServer(params: {
  idToken: string;
  fileId: string;
}): Promise<{ok: boolean; shareWarning?: string}> {
  const resp = await fetch('/api/content/drive/finalize-upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({fileId: params.fileId}),
  });
  if (resp.status === 503) return {ok: false};
  const json = (await resp.json().catch(() => ({}))) as {ok?: boolean; shareWarning?: string; error?: string};
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر نشر صلاحية عرض الملف.');
  }
  return {ok: true, ...(json.shareWarning ? {shareWarning: json.shareWarning} : {})};
}

/**
 * Permanently deletes (with trash fallback) a content file from Google Drive via the server.
 * Teachers must pass docCollection + docId so the server verifies ownership before deleting.
 * Returns {deleted: false, skipped: true} if server Drive credentials are not configured (503).
 */
export async function deleteDriveContentFileViaServer(params: {
  idToken: string;
  fileId: string;
  docCollection?: 'libraryItems' | 'pendingLibraryUploads' | 'exams';
  docId?: string;
}): Promise<{deleted: boolean; skipped?: boolean; mode?: string}> {
  const resp = await fetch('/api/content/drive/delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      fileId: params.fileId,
      ...(params.docCollection ? {docCollection: params.docCollection} : {}),
      ...(params.docId ? {docId: params.docId} : {}),
    }),
  });
  if (resp.status === 503) return {deleted: false, skipped: true};
  const json = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    deleted?: boolean;
    mode?: string;
    error?: string;
  };
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر حذف الملف من مساحة التخزين.');
  }
  return {deleted: Boolean(json.deleted), ...(json.mode ? {mode: json.mode} : {})};
}
