import { describe, it, expect } from 'vitest';
import { normalizeAttendancePhotoDataUri } from '../src/repositories/attendanceRepository.js';
import { normalizeImageDataUri } from '../../frontend/src/utils/imageUtils.ts';

const SAMPLE_RAW_JPEG_BASE64 =
  '/9j/4ShJRXhpZgAATU0AKgAAAAgACwEbAAUAAAABAAAAlgEcAAUAAAABAAAAnqAAAAAAAAAAAAAAAAAAAAAA';
const SAMPLE_RAW_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SAMPLE_RAW_WEBP_BASE64 =
  'UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

describe('Face attendance photo normalization (Backend + Web parity)', () => {
  it('wraps legacy mobile raw JPEG base64 (/9j/...) in a valid data:image/jpeg;base64 URI', () => {
    const backendOut = normalizeAttendancePhotoDataUri(SAMPLE_RAW_JPEG_BASE64);
    const webOut = normalizeImageDataUri(SAMPLE_RAW_JPEG_BASE64);

    expect(backendOut).toBe(`data:image/jpeg;base64,${SAMPLE_RAW_JPEG_BASE64}`);
    expect(webOut).toBe(backendOut);
  });

  it('wraps raw PNG and WebP base64 payloads with their matching MIME types', () => {
    expect(normalizeAttendancePhotoDataUri(SAMPLE_RAW_PNG_BASE64)).toBe(
      `data:image/png;base64,${SAMPLE_RAW_PNG_BASE64}`,
    );
    expect(normalizeImageDataUri(SAMPLE_RAW_PNG_BASE64)).toBe(
      `data:image/png;base64,${SAMPLE_RAW_PNG_BASE64}`,
    );

    expect(normalizeAttendancePhotoDataUri(SAMPLE_RAW_WEBP_BASE64)).toBe(
      `data:image/webp;base64,${SAMPLE_RAW_WEBP_BASE64}`,
    );
    expect(normalizeImageDataUri(SAMPLE_RAW_WEBP_BASE64)).toBe(
      `data:image/webp;base64,${SAMPLE_RAW_WEBP_BASE64}`,
    );
  });

  it('strips embedded whitespace/newlines in raw base64 payloads before adding data URI prefix', () => {
    const chunked = `${SAMPLE_RAW_JPEG_BASE64.slice(0, 24)}\n  ${SAMPLE_RAW_JPEG_BASE64.slice(24)}`;
    expect(normalizeAttendancePhotoDataUri(chunked)).toBe(
      `data:image/jpeg;base64,${SAMPLE_RAW_JPEG_BASE64}`,
    );
    expect(normalizeImageDataUri(chunked)).toBe(
      `data:image/jpeg;base64,${SAMPLE_RAW_JPEG_BASE64}`,
    );
  });

  it('preserves already-valid data URIs, HTTPS URLs, and static paths unchanged', () => {
    const dataUri = `data:image/jpeg;base64,${SAMPLE_RAW_JPEG_BASE64}`;
    const httpsUrl = 'https://hrms.businz.com/uploads/face-123.jpg';
    const staticPath = '/uploads/face-123.jpg';

    expect(normalizeAttendancePhotoDataUri(dataUri)).toBe(dataUri);
    expect(normalizeImageDataUri(dataUri)).toBe(dataUri);

    expect(normalizeAttendancePhotoDataUri(httpsUrl)).toBe(httpsUrl);
    expect(normalizeImageDataUri(httpsUrl)).toBe(httpsUrl);

    expect(normalizeAttendancePhotoDataUri(staticPath)).toBe(staticPath);
    expect(normalizeImageDataUri(staticPath)).toBe(staticPath);
  });

  it('returns undefined for empty or nullish inputs', () => {
    expect(normalizeAttendancePhotoDataUri(undefined)).toBeUndefined();
    expect(normalizeAttendancePhotoDataUri(null)).toBeUndefined();
    expect(normalizeAttendancePhotoDataUri('   ')).toBeUndefined();

    expect(normalizeImageDataUri(undefined)).toBeUndefined();
    expect(normalizeImageDataUri(null)).toBeUndefined();
    expect(normalizeImageDataUri('')).toBeUndefined();
  });
});
