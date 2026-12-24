import type {
  LibraryInfoSettings,
  LibraryPricing,
  LibraryProfileDoc,
  PublicStaffMember,
} from '../types';

export interface ResolvedLibrary {
  uid: string;
  name: string;
  phone: string;
  whatsapp: string;
  address: string;
  workingHours: string;
  printEnabled: boolean;
  notes: string;
  photoURL: string;
  pricing?: LibraryPricing;
  quickReplies?: string[];
  isMain: boolean;
  hasProfileDoc: boolean;
}

export function formatWhatsAppUrl(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const normalized =
    digits.startsWith('0') && digits.length === 11 ? `2${digits}` : digits;
  return `https://wa.me/${normalized}`;
}

export function formatTelUrl(raw: string): string {
  const clean = (raw || '').replace(/[^\d+]/g, '');
  return clean ? `tel:${clean}` : '';
}

/**
 * Merges active librarian accounts from `publicStaff`, per-library docs from `libraryProfiles`,
 * their isolated images from `libraryProfileImages`, and falls back to global `settings/libraryInfo`
 * if no dedicated librarian accounts exist yet.
 */
export function buildResolvedLibraries(params: {
  publicStaff: PublicStaffMember[];
  libraryProfiles: LibraryProfileDoc[];
  libraryImages: Record<string, string>;
  fallbackInfo: LibraryInfoSettings;
  fallbackLogoUrl: string;
}): ResolvedLibrary[] {
  const {publicStaff, libraryProfiles, libraryImages, fallbackInfo, fallbackLogoUrl} = params;
  const profileMap = new Map<string, LibraryProfileDoc>();
  for (const prof of libraryProfiles) {
    profileMap.set(prof.libraryUid, prof);
  }

  const seenUids = new Set<string>();
  const result: ResolvedLibrary[] = [];

  // 1) Active librarians from publicStaff
  const librarians = publicStaff.filter((s) => s.role === 'librarian' && s.isActive);
  for (const lib of librarians) {
    seenUids.add(lib.uid);
    const prof = profileMap.get(lib.uid);
    const image = libraryImages[lib.uid] || lib.photoURL || (librarians.length === 1 ? fallbackLogoUrl : '') || '';
    const isSingle = librarians.length === 1;
    result.push({
      uid: lib.uid,
      name: (prof?.libraryName || lib.specialty || lib.displayName || 'مكتبة الطباعة').trim(),
      phone: (prof?.phone ?? (isSingle ? fallbackInfo.phone : '') ?? '').trim(),
      whatsapp: (prof?.whatsapp ?? (isSingle ? fallbackInfo.whatsapp : '') ?? '').trim(),
      address: (prof?.address ?? (isSingle ? fallbackInfo.address : '') ?? '').trim(),
      workingHours: (prof?.workingHours ?? (isSingle ? fallbackInfo.workingHours : '') ?? '').trim(),
      printEnabled: prof ? prof.printEnabled : (isSingle ? fallbackInfo.printEnabled : true),
      notes: (prof?.notes ?? (isSingle ? fallbackInfo.notes : '') ?? '').trim(),
      photoURL: image,
      pricing: prof?.pricing ?? (isSingle ? fallbackInfo.pricing : undefined),
      quickReplies: prof?.quickReplies ?? (isSingle ? fallbackInfo.quickReplies : undefined),
      isMain: lib.uid === 'main',
      hasProfileDoc: Boolean(prof),
    });
  }

  // 2) Any standalone libraryProfiles docs not already represented in publicStaff
  for (const prof of libraryProfiles) {
    if (seenUids.has(prof.libraryUid)) continue;
    seenUids.add(prof.libraryUid);
    result.push({
      uid: prof.libraryUid,
      name: (prof.libraryName || 'مكتبة الطباعة').trim(),
      phone: (prof.phone || '').trim(),
      whatsapp: (prof.whatsapp || '').trim(),
      address: (prof.address || '').trim(),
      workingHours: (prof.workingHours || '').trim(),
      printEnabled: prof.printEnabled,
      notes: (prof.notes || '').trim(),
      photoURL: libraryImages[prof.libraryUid] || (prof.libraryUid === 'main' ? fallbackLogoUrl : '') || '',
      pricing: prof.pricing,
      quickReplies: prof.quickReplies,
      isMain: prof.libraryUid === 'main',
      hasProfileDoc: true,
    });
  }

  // 3) Fallback to global main library if nothing else is listed
  if (result.length === 0) {
    result.push({
      uid: 'main',
      name: (fallbackInfo.libraryName || 'مكتبة منصة المذاكرة').trim(),
      phone: (fallbackInfo.phone || '').trim(),
      whatsapp: (fallbackInfo.whatsapp || '').trim(),
      address: (fallbackInfo.address || '').trim(),
      workingHours: (fallbackInfo.workingHours || '').trim(),
      printEnabled: fallbackInfo.printEnabled,
      notes: (fallbackInfo.notes || '').trim(),
      photoURL: fallbackLogoUrl || '',
      pricing: fallbackInfo.pricing,
      quickReplies: fallbackInfo.quickReplies,
      isMain: true,
      hasProfileDoc: false,
    });
  }

  return result.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

export function doesProductBelongToLibrary(
  product: {libraryUid?: string; createdBy: string},
  libraryUid: string,
  allLibraryCount: number,
): boolean {
  if (product.libraryUid) {
    return product.libraryUid === libraryUid;
  }
  if (product.createdBy === libraryUid) {
    return true;
  }
  if (libraryUid === 'main' || allLibraryCount <= 1) {
    return true;
  }
  return false;
}
