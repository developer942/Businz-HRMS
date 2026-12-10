import 'dart:convert';
import 'dart:typed_data';

import 'package:businz_hrms_mobile/features/attendance/presentation/face_capture_screen.dart';
import 'package:businz_hrms_mobile/features/attendance_log/presentation/attendance_log_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('Face attendance photo encoding and decoding', () {
    test('formatFacePhotoDataUri encodes JPEG bytes as data:image/jpeg;base64,...', () {
      // JPEG SOI + EXIF header + payload (>= 40 base64 chars)
      final jpegBytes = Uint8List.fromList([
        0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x18, 0x45, 0x78, 0x69, 0x66,
        ...List<int>.filled(48, 0x42),
      ]);

      final dataUri = formatFacePhotoDataUri(jpegBytes);

      expect(dataUri, startsWith('data:image/jpeg;base64,/9j/'));
      expect(decodeAttendancePhotoBytes(dataUri), equals(jpegBytes));
    });

    test('formatFacePhotoDataUri detects PNG and WebP magic headers', () {
      final pngBytes = Uint8List.fromList([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        ...List<int>.filled(40, 0x00),
      ]);
      final webpBytes = Uint8List.fromList([
        0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
        0x57, 0x45, 0x42, 0x50,
        ...List<int>.filled(40, 0x11),
      ]);

      expect(
        formatFacePhotoDataUri(pngBytes),
        startsWith('data:image/png;base64,iVBORw0KGgo'),
      );
      expect(
        formatFacePhotoDataUri(webpBytes),
        startsWith('data:image/webp;base64,UklGR'),
      );
    });

    test('decodeAttendancePhotoBytes decodes both data URIs and legacy raw base64', () {
      final rawBytes = Uint8List.fromList([
        0xFF, 0xD8, 0xFF, 0xE0,
        ...List<int>.generate(48, (i) => i),
      ]);
      final rawBase64 = base64Encode(rawBytes);
      final withNewlines =
          '${rawBase64.substring(0, 20)}\n  ${rawBase64.substring(20)}';

      expect(decodeAttendancePhotoBytes(rawBase64), equals(rawBytes));
      expect(decodeAttendancePhotoBytes(withNewlines), equals(rawBytes));
      expect(
        decodeAttendancePhotoBytes('data:image/jpeg;base64,$rawBase64'),
        equals(rawBytes),
      );
      expect(decodeAttendancePhotoBytes(''), isNull);
      expect(decodeAttendancePhotoBytes('not-valid-base64!!!'), isNull);
      expect(decodeAttendancePhotoBytes('/uploads/face.jpg'), isNull);
      expect(decodeAttendancePhotoBytes('https://hrms.businz.com/a.jpg'), isNull);
    });

    test('resolveAttendancePhotoUrl handles absolute and server-relative URLs', () {
      expect(
        resolveAttendancePhotoUrl('https://hrms.businz.com/uploads/in.jpg'),
        'https://hrms.businz.com/uploads/in.jpg',
      );
      expect(
        resolveAttendancePhotoUrl('/uploads/attendance/in.jpg'),
        'https://hrms.businz.com/uploads/attendance/in.jpg',
      );
      expect(resolveAttendancePhotoUrl('data:image/jpeg;base64,/9j/'), isNull);
      expect(resolveAttendancePhotoUrl(''), isNull);
    });
  });
}
