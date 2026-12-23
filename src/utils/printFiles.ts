import type {PrintOrder, PrintOrderFileItem, UserRoleTag} from '../types';

export const OPEN_LIBRARY_CHAT_EVENT = 'study-platform:open-library-chat';

export interface OpenLibraryChatEventDetail {
  threadId: string;
  libraryUid: string;
  libraryName: string;
  userUid: string;
  userName: string;
  userRole: UserRoleTag;
  userPhone?: string;
}

export function buildLibraryChatThreadId(libraryUid: string, userUid: string): string {
  return `${libraryUid}__${userUid}`;
}

export function dispatchOpenLibraryChat(detail: OpenLibraryChatEventDetail): void {
  window.dispatchEvent(new CustomEvent<OpenLibraryChatEventDetail>(OPEN_LIBRARY_CHAT_EVENT, {detail}));
}

/**
 * Returns the normalized list of attached files for a PrintOrder,
 * seamlessly supporting both multi-file orders and legacy single-file orders.
 */
export function getOrderFiles(order: PrintOrder): PrintOrderFileItem[] {
  if (Array.isArray(order.files) && order.files.length > 0) {
    return order.files;
  }
  return [
    {
      id: order.id,
      fileName: order.fileName,
      ...(order.fileUrl !== undefined ? {fileUrl: order.fileUrl} : {}),
      ...(order.driveFileId !== undefined ? {driveFileId: order.driveFileId} : {}),
      ...(order.fileMimeType !== undefined ? {fileMimeType: order.fileMimeType} : {}),
      ...(order.fileSizeBytes !== undefined ? {fileSizeBytes: order.fileSizeBytes} : {}),
      hasStoredFile: Boolean(order.hasStoredFile),
    },
  ];
}

export function getOrderFileDocId(orderId: string, fileItem: PrintOrderFileItem, index: number): string {
  if (fileItem.id && (fileItem.id === orderId || fileItem.id.startsWith(`${orderId}__`))) {
    return fileItem.id;
  }
  return index === 0 ? orderId : `${orderId}__${index}`;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getFileTypeLabel(mimeType?: string, fileName?: string): string {
  const mime = (mimeType || '').toLowerCase();
  const name = (fileName || '').toLowerCase();
  if (mime.includes('pdf') || name.endsWith('.pdf')) return 'PDF';
  if (
    mime.includes('wordprocessingml') ||
    mime.includes('msword') ||
    name.endsWith('.docx') ||
    name.endsWith('.doc')
  ) {
    return 'Word';
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/.test(name)) {
    return 'صورة';
  }
  return 'ملف';
}
