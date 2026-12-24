/**
 * Lightweight client-side PDF page counter that scans the PDF bytes without external dependencies.
 * Works on standard PDFs (both compressed xref and classic xref). Returns null if unreadable.
 */
export async function countPdfPages(file: File): Promise<number | null> {
  const isPdf =
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return null;

  // Limit direct in-memory scan to 40 MB to stay safe on low-memory tablets/phones
  if (file.size <= 0 || file.size > 40 * 1024 * 1024) return null;

  try {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    // Decode as latin1 so byte values map 1:1 to characters for regex scanning
    const decoder = new TextDecoder('latin1');
    const text = decoder.decode(bytes);

    // Confirm PDF header
    if (!text.slice(0, 1024).includes('%PDF-')) return null;

    // 1. Prefer the highest /Count inside a /Type /Pages dictionary (most accurate for large PDFs)
    const pagesDictMatches = text.match(/\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g);
    let maxCount = 0;
    if (pagesDictMatches) {
      for (const m of pagesDictMatches) {
        const cm = m.match(/\/Count\s+(\d+)/);
        if (cm) {
          const val = Number(cm[1]);
          if (Number.isInteger(val) && val > maxCount && val <= 10000) {
            maxCount = val;
          }
        }
      }
    }

    // 2. Fallback/cross-check: count direct /Type /Page (not /Pages) leaf objects
    const pageObjMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    const leafCount = pageObjMatches ? pageObjMatches.length : 0;

    const best = Math.max(maxCount, leafCount);
    return best >= 1 && best <= 10000 ? best : null;
  } catch {
    return null;
  }
}
