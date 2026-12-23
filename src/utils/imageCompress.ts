/**
 * Compresses an uploaded image file (PNG/JPG/WebP) into a compact JPEG/WebP data URL
 * suitable for storing inside Firestore documents (well under the 1 MiB document cap).
 */
export async function compressImageToDataUrl(
  file: File,
  options?: {maxDim?: number; maxBytes?: number; quality?: number},
): Promise<{dataUrl: string; sizeBytes: number; mimeType: string}> {
  const maxDim = options?.maxDim ?? 720;
  const maxBytes = options?.maxBytes ?? 220_000;
  let quality = options?.quality ?? 0.8;

  if (!file.type.startsWith('image/')) {
    throw new Error('الرجاء اختيار ملف صورة صالح (JPG أو PNG أو WebP).');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('حجم الصورة الأصلي كبير جدًا (الحد الأقصى 10 ميجابايت).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('تعذر معالجة الصورة في المتصفح.');
    // Paint white background so transparent PNGs convert cleanly to JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length > maxBytes && quality > 0.35) {
      quality = Math.max(0.32, quality - 0.12);
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }

    if (dataUrl.length > maxBytes) {
      // Final downscale fallback for very detailed images
      const smallCanvas = document.createElement('canvas');
      smallCanvas.width = Math.max(1, Math.round(width * 0.65));
      smallCanvas.height = Math.max(1, Math.round(height * 0.65));
      const sctx = smallCanvas.getContext('2d');
      if (sctx) {
        sctx.fillStyle = '#ffffff';
        sctx.fillRect(0, 0, smallCanvas.width, smallCanvas.height);
        sctx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
        dataUrl = smallCanvas.toDataURL('image/jpeg', 0.65);
      }
    }

    if (dataUrl.length > 270_000) {
      throw new Error('حجم الصورة ما زال كبيرًا بعد الضغط، جرّب صورة أخرى أصغر.');
    }

    const base64Part = dataUrl.split(',')[1] || '';
    const approxBytes = Math.max(1, Math.round((base64Part.length * 3) / 4));
    return {dataUrl, sizeBytes: approxBytes, mimeType: 'image/jpeg'};
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
