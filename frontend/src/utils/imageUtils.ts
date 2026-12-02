/**
 * Normalizes stored or captured image payloads into a browser-renderable URL or
 * `data:image/<mime>;base64,...` data URI.
 *
 * Fixes historical and mobile-captured face attendance photos that were stored
 * as raw base64 strings (e.g. `/9j/4ShJ...` JPEG without the `data:image/jpeg;base64,`
 * prefix, which browsers otherwise interpret as a broken relative URL path).
 */
export function normalizeImageDataUri(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Already a valid data URI, HTTP(S) URL, blob URL, or known static path
  if (
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed) ||
    /^https?:\/\//i.test(trimmed) ||
    /^blob:/i.test(trimmed) ||
    /^\/(uploads|api|assets|images|static)\//i.test(trimmed)
  ) {
    return trimmed;
  }

  // Strip whitespace/newlines from potential raw base64 payloads
  const compact = trimmed.replace(/\s+/g, '');
  if (compact.length < 40) return trimmed;

  // Detect common image formats by base64 magic header
  let mime: string | null = null;
  if (compact.startsWith('/9j/')) {
    mime = 'image/jpeg';
  } else if (compact.startsWith('iVBORw0KGgo')) {
    mime = 'image/png';
  } else if (compact.startsWith('UklGR')) {
    mime = 'image/webp';
  } else if (compact.startsWith('R0lGOD')) {
    mime = 'image/gif';
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length >= 100) {
    // Generic raw base64 image fallback (mobile camera captures are JPEG)
    mime = 'image/jpeg';
  }

  if (mime) {
    return `data:${mime};base64,${compact}`;
  }

  return trimmed;
}
