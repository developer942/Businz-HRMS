/// Canonical Indian Rupee Amount-in-Words formatter with exact Paise preservation.
/// Mirrors Backend (`amountInWords.ts`) and Web (`CompanyDocumentParts.tsx` / `exportUtils.ts`).
class IndianAmountWords {
  static const List<String> _ones = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
  ];

  static const List<String> _teens = [
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];

  static const List<String> _tens = [
    '',
    '',
    'Twenty',
    'Thirty',
    'Forty',
    'Fifty',
    'Sixty',
    'Seventy',
    'Eighty',
    'Ninety',
  ];

  static String _twoDigits(int val) {
    if (val <= 0) return '';
    if (val < 10) return _ones[val];
    if (val < 20) return _teens[val - 10];
    final t = val ~/ 10;
    final o = val % 10;
    return [if (_tens[t].isNotEmpty) _tens[t], if (_ones[o].isNotEmpty) _ones[o]]
        .join(' ');
  }

  static String _intWords(int num) {
    if (num <= 0) return 'Zero';
    final parts = <String>[];
    final crore = num ~/ 10000000;
    final lakh = (num % 10000000) ~/ 100000;
    final thousand = (num % 100000) ~/ 1000;
    final hundred = (num % 1000) ~/ 100;
    final rest = num % 100;

    if (crore > 0) parts.add('${_intWords(crore)} Crore');
    if (lakh > 0) parts.add('${_twoDigits(lakh)} Lakh');
    if (thousand > 0) parts.add('${_twoDigits(thousand)} Thousand');
    if (hundred > 0) parts.add('${_ones[hundred]} Hundred');
    if (rest > 0) parts.add(_twoDigits(rest));

    return parts.join(' ');
  }

  static String format(double value) {
    if (!value.isFinite || value <= 0) return 'INR Zero only';
    final totalPaise = (value * 100).round();
    final rupees = totalPaise ~/ 100;
    final paise = totalPaise % 100;

    if (rupees == 0 && paise == 0) return 'INR Zero only';
    if (rupees == 0 && paise > 0) {
      return 'INR ${_twoDigits(paise)} ${paise == 1 ? 'Paisa' : 'Paise'} only';
    }
    if (paise == 0) {
      return 'INR ${_intWords(rupees)} only';
    }
    return 'INR ${_intWords(rupees)} and ${_twoDigits(paise)} ${paise == 1 ? 'Paisa' : 'Paise'} only';
  }
}
