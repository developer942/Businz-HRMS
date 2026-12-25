/// BUSINZ HRMS — Canonical Shared Dynamic Statutory & Formula Calculation Engine (Dart)
///
/// Exact integer-scaled BigInt decimal arithmetic (scale = 10^12 = 12 fractional digits)
/// matching `backend/src/services/statutoryFormulaEngine.ts` and
/// `frontend/src/services/statutoryFormulaEngine.ts` 100%.
/// Zero external dependencies. No eval().
library;

final BigInt _decimalScale = BigInt.from(1000000000000); // 10^12
const int _decimalScaleDigits = 12;

const List<String> kStatutorySettingKeys = [
  'WAGE_PERCENT',
  'EPF_RATE',
  'EPF_LIMIT',
  'ESIC_RATE',
  'ESIC_LIMIT',
];

const Set<String> kSupportedFormulaFunctions = {'MIN', 'MAX', 'CEIL'};
const Set<String> kStandardIncludedEarningCodes = {'BASIC', 'DA'};
const Set<String> kStandardExcludedEarningCodes = {
  'HRA',
  'CONV',
  'CONVEYANCE',
  'OT',
  'OVERTIME',
};

/// Default seed history matching Migration 059.
/// Used ONLY as offline fallback when `/api/v1/payroll/statutory-settings` is unavailable.
const List<Map<String, dynamic>> kDefaultStatutorySettingHistory = [
  {
    'id': 'seed-wage-percent-2000',
    'sequenceNo': 1,
    'settingKey': 'WAGE_PERCENT',
    'label': 'Statutory Wage Floor Percentage',
    'value': 50.0,
    'unit': 'PERCENT',
    'effectiveFrom': '2000-01-01',
    'createdAt': '2000-01-01T00:00:00.000Z',
  },
  {
    'id': 'seed-epf-rate-2000',
    'sequenceNo': 2,
    'settingKey': 'EPF_RATE',
    'label': 'EPF Employee Contribution Rate',
    'value': 12.0,
    'unit': 'PERCENT',
    'effectiveFrom': '2000-01-01',
    'createdAt': '2000-01-01T00:00:00.000Z',
  },
  {
    'id': 'seed-epf-limit-2000',
    'sequenceNo': 3,
    'settingKey': 'EPF_LIMIT',
    'label': 'EPF Statutory Wage Ceiling',
    'value': 15000.0,
    'unit': 'INR',
    'effectiveFrom': '2000-01-01',
    'createdAt': '2000-01-01T00:00:00.000Z',
  },
  {
    'id': 'seed-epf-limit-2026-09-17',
    'sequenceNo': 4,
    'settingKey': 'EPF_LIMIT',
    'label': 'EPF Statutory Wage Ceiling',
    'value': 25000.0,
    'unit': 'INR',
    'effectiveFrom': '2026-09-17',
    'createdAt': '2026-09-17T00:00:00.000Z',
  },
  {
    'id': 'seed-esic-rate-2000',
    'sequenceNo': 5,
    'settingKey': 'ESIC_RATE',
    'label': 'ESIC Employee Contribution Rate',
    'value': 0.75,
    'unit': 'PERCENT',
    'effectiveFrom': '2000-01-01',
    'createdAt': '2000-01-01T00:00:00.000Z',
  },
  {
    'id': 'seed-esic-limit-2000',
    'sequenceNo': 6,
    'settingKey': 'ESIC_LIMIT',
    'label': 'ESIC Statutory Wage Ceiling',
    'value': 21000.0,
    'unit': 'INR',
    'effectiveFrom': '2000-01-01',
    'createdAt': '2000-01-01T00:00:00.000Z',
  },
];

class FormulaEngineException implements Exception {
  const FormulaEngineException(this.message, [this.code = 'FORMULA_ERROR']);
  final String message;
  final String code;

  @override
  String toString() => 'FormulaEngineException($code): $message';
}

class StatutoryWagesBreakdown {
  const StatutoryWagesBreakdown({
    required this.wages,
    required this.wagesScaled,
    required this.includedTotal,
    required this.excludedTotal,
    required this.totalRemuneration,
    required this.wagePercentUsed,
    required this.wageFloorAmount,
  });

  final double wages;
  final BigInt wagesScaled;
  final double includedTotal;
  final double excludedTotal;
  final double totalRemuneration;
  final double wagePercentUsed;
  final double wageFloorAmount;
}

class EvaluatedFormulaResult {
  const EvaluatedFormulaResult({
    required this.scaled,
    required this.rawFormatted,
    required this.isCeilResult,
    required this.roundedValue,
  });

  final BigInt scaled;
  final String rawFormatted;
  final bool isCeilResult;
  final double roundedValue;
}

class EsicContributionPeriodInfo {
  const EsicContributionPeriodInfo({
    required this.periodKey,
    required this.priorMonths,
  });

  final String periodKey;
  final List<({int month, int year})> priorMonths;
}

enum _TokType { num, ident, op, lparen, rparen, comma }

class _Token {
  const _Token(this.type, {this.text = '', this.value});
  final _TokType type;
  final String text;
  final BigInt? value;
}

class StatutoryFormulaEngine {
  const StatutoryFormulaEngine._();

  static BigInt _pow10(int exp) {
    var r = BigInt.one;
    final ten = BigInt.from(10);
    for (var i = 0; i < exp; i++) {
      r *= ten;
    }
    return r;
  }

  static BigInt toScaled(Object? input) {
    if (input is BigInt) return input;
    if (input is num) {
      final d = input.toDouble();
      if (d.isNaN || d.isInfinite) {
        throw const FormulaEngineException(
            'Non-finite numeric value encountered.', 'FORMULA_NON_FINITE');
      }
      if (d == 0) return BigInt.zero;
      final raw = d.toString();
      if (raw.contains('e') || raw.contains('E')) {
        return toScaled(d.toStringAsFixed(_decimalScaleDigits));
      }
      return toScaled(raw);
    }

    final s = (input ?? '').toString().trim();
    if (s.isEmpty) return BigInt.zero;
    final m = RegExp(r'^([+-])?(\d*)(?:\.(\d*))?$').firstMatch(s);
    if (m == null || ((m.group(2) ?? '').isEmpty && (m.group(3) ?? '').isEmpty)) {
      throw FormulaEngineException(
          'Invalid numeric literal "$s".', 'FORMULA_SYNTAX_ERROR');
    }
    final neg = m.group(1) == '-';
    final intPart = (m.group(2) ?? '').isEmpty ? '0' : m.group(2)!;
    final fracRaw = m.group(3) ?? '';

    BigInt scaled;
    if (fracRaw.length <= _decimalScaleDigits) {
      final padded = fracRaw.padRight(_decimalScaleDigits, '0');
      scaled = BigInt.parse(intPart) * _decimalScale + BigInt.parse(padded);
    } else {
      final kept = fracRaw.substring(0, _decimalScaleDigits);
      final nextDigit = int.tryParse(fracRaw[_decimalScaleDigits]) ?? 0;
      scaled = BigInt.parse(intPart) * _decimalScale +
          BigInt.parse(kept) +
          (nextDigit >= 5 ? BigInt.one : BigInt.zero);
    }
    return neg ? -scaled : scaled;
  }

  static BigInt divRoundHalfUp(BigInt numerator, BigInt denominator) {
    if (denominator == BigInt.zero) {
      throw const FormulaEngineException(
          'Division by zero in formula.', 'FORMULA_DIVISION_BY_ZERO');
    }
    final negative = (numerator < BigInt.zero) != (denominator < BigInt.zero);
    final absNum = numerator < BigInt.zero ? -numerator : numerator;
    final absDen = denominator < BigInt.zero ? -denominator : denominator;
    final quotient = absNum ~/ absDen;
    final remainder = absNum % absDen;
    final rounded =
        (remainder * BigInt.two >= absDen) ? quotient + BigInt.one : quotient;
    return negative ? -rounded : rounded;
  }

  static BigInt addScaled(BigInt a, BigInt b) => a + b;
  static BigInt subScaled(BigInt a, BigInt b) => a - b;
  static BigInt mulScaled(BigInt a, BigInt b) =>
      divRoundHalfUp(a * b, _decimalScale);
  static BigInt divScaled(BigInt a, BigInt b) {
    if (b == BigInt.zero) {
      throw const FormulaEngineException(
          'Division by zero in formula.', 'FORMULA_DIVISION_BY_ZERO');
    }
    return divRoundHalfUp(a * _decimalScale, b);
  }

  static BigInt roundScaled(BigInt val, int decimalPlaces) {
    final dp = decimalPlaces.clamp(0, _decimalScaleDigits);
    if (dp == _decimalScaleDigits) return val;
    final factor = _pow10(_decimalScaleDigits - dp);
    return divRoundHalfUp(val, factor) * factor;
  }

  /// Rounds to 6 decimal places BEFORE applying CEIL so repeating fractions
  /// like 75.000000000001 never bump an exact integer up by 1.
  static BigInt ceilScaledAfter6Decimals(BigInt val) {
    final rounded6 = roundScaled(val, 6);
    final remainder = rounded6.remainder(_decimalScale);
    if (remainder == BigInt.zero) return rounded6;
    return remainder > BigInt.zero
        ? rounded6 - remainder + _decimalScale
        : rounded6 - remainder;
  }

  static String formatScaled(BigInt val, [int decimalPlaces = 2]) {
    final dp = decimalPlaces.clamp(0, _decimalScaleDigits);
    final rounded = roundScaled(val, dp);
    final neg = rounded < BigInt.zero;
    final abs = neg ? -rounded : rounded;
    final intPart = abs ~/ _decimalScale;
    if (dp == 0) return '${neg ? '-' : ''}$intPart';
    final factor = _pow10(_decimalScaleDigits - dp);
    final fracPart = (abs % _decimalScale) ~/ factor;
    return '${neg ? '-' : ''}$intPart.${fracPart.toString().padLeft(dp, '0')}';
  }

  static double fromScaled(BigInt val, [int decimalPlaces = 2]) {
    final parsed = double.tryParse(formatScaled(val, decimalPlaces)) ?? 0.0;
    return parsed == 0.0 ? 0.0 : parsed;
  }

  static String getPayrollMonthEndDateIso(int month, int year) {
    final safeYear = year.clamp(1970, 2200);
    final safeMonth = month.clamp(1, 12);
    final lastDay = DateTime.utc(safeYear, safeMonth + 1, 0).day;
    return '$safeYear-${safeMonth.toString().padLeft(2, '0')}-${lastDay.toString().padLeft(2, '0')}';
  }

  static Map<String, double> resolveStatutorySettingsAsOf(
    List<Map<String, dynamic>>? historyRows,
    String asOfDateIso,
  ) {
    final cleanAsOf = asOfDateIso.trim().length >= 10
        ? asOfDateIso.trim().substring(0, 10)
        : DateTime.now().toUtc().toIso8601String().substring(0, 10);
    final source = (historyRows != null && historyRows.isNotEmpty)
        ? historyRows
        : kDefaultStatutorySettingHistory;

    final eligibleByKey = <String, List<Map<String, dynamic>>>{};
    for (final raw in source) {
      final key = (raw['settingKey'] ?? raw['setting_key'] ?? '')
          .toString()
          .trim()
          .toUpperCase();
      final effRaw =
          (raw['effectiveFrom'] ?? raw['effective_from'] ?? '').toString().trim();
      final eff = effRaw.length >= 10 ? effRaw.substring(0, 10) : effRaw;
      if (key.isEmpty || eff.isEmpty || eff.compareTo(cleanAsOf) > 0) continue;
      final val = double.tryParse('${raw['value'] ?? ''}');
      if (val == null || val.isNaN || val.isInfinite) continue;
      eligibleByKey.putIfAbsent(key, () => <Map<String, dynamic>>[]).add({
        'key': key,
        'effectiveFrom': eff,
        'createdAt':
            (raw['createdAt'] ?? raw['created_at'] ?? '').toString().trim(),
        'sequenceNo':
            int.tryParse('${raw['sequenceNo'] ?? raw['sequence_no'] ?? 0}') ?? 0,
        'id': (raw['id'] ?? '').toString(),
        'value': val,
      });
    }

    final resolved = <String, double>{};
    for (final entry in eligibleByKey.entries) {
      final list = entry.value;
      list.sort((a, b) {
        final effCmp = (b['effectiveFrom'] as String)
            .compareTo(a['effectiveFrom'] as String);
        if (effCmp != 0) return effCmp;
        final createdCmp =
            (b['createdAt'] as String).compareTo(a['createdAt'] as String);
        if (createdCmp != 0) return createdCmp;
        final seqDiff = (b['sequenceNo'] as int) - (a['sequenceNo'] as int);
        if (seqDiff != 0) return seqDiff;
        return (b['id'] as String).compareTo(a['id'] as String);
      });
      if (list.isNotEmpty) {
        resolved[entry.key] = list.first['value'] as double;
      }
    }
    return resolved;
  }

  static String? resolveEffectiveStatutoryWageType(Map<String, dynamic> comp) {
    final type = (comp['type'] ?? '').toString().trim().toUpperCase();
    if (type.isNotEmpty && type != 'EARNING') return null;
    final explicit =
        (comp['statutoryWageType'] ?? comp['statutory_wage_type'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
    if (explicit == 'INCLUDED' ||
        explicit == 'EXCLUDED' ||
        explicit == 'NOT_COUNTED') {
      return explicit;
    }
    final code = (comp['code'] ?? '').toString().trim().toUpperCase();
    if (kStandardIncludedEarningCodes.contains(code)) return 'INCLUDED';
    if (kStandardExcludedEarningCodes.contains(code)) return 'EXCLUDED';
    return null;
  }

  static StatutoryWagesBreakdown computeStatutoryWages({
    required Map<String, double> earningAmounts,
    List<Map<String, dynamic>>? components,
    required double wagePercent,
  }) {
    final wagePctScaled = toScaled(wagePercent.isFinite ? wagePercent : 0.0);
    final amountByCode = <String, double>{};
    earningAmounts.forEach((k, v) {
      final up = k.trim().toUpperCase();
      if (up.isNotEmpty && v.isFinite) amountByCode[up] = v;
    });

    final activeEarnings = <Map<String, dynamic>>[];
    final seenCodes = <String>{};

    for (final comp in components ?? const <Map<String, dynamic>>[]) {
      if (comp['active'] == false) continue;
      if ((comp['type'] ?? '').toString().trim().toUpperCase() != 'EARNING') {
        continue;
      }
      final code = (comp['code'] ?? '').toString().trim().toUpperCase();
      if (code.isEmpty || !seenCodes.add(code)) continue;
      activeEarnings.add({...comp, 'code': code});
    }

    void ensureStandard(String code, String name, [String? alias]) {
      if (seenCodes.contains(code) ||
          (alias != null && seenCodes.contains(alias))) {
        return;
      }
      if (amountByCode.containsKey(code) ||
          (alias != null && amountByCode.containsKey(alias))) {
        seenCodes.add(code);
        activeEarnings.add({
          'code': code,
          'name': name,
          'type': 'EARNING',
          'active': true,
        });
      }
    }

    if (activeEarnings.isEmpty) {
      ensureStandard('BASIC', 'Basic Salary');
      ensureStandard('DA', 'Dearness Allowance');
      ensureStandard('HRA', 'House Rent Allowance');
      ensureStandard('CONV', 'Conveyance Allowance', 'CONVEYANCE');
    }
    ensureStandard('OT', 'Overtime', 'OVERTIME');

    var includedScaled = BigInt.zero;
    var excludedScaled = BigInt.zero;

    for (final comp in activeEarnings) {
      final code = (comp['code'] ?? '').toString().toUpperCase();
      var amt = amountByCode[code];
      if (amt == null) {
        if (code == 'CONV') {
          amt = amountByCode['CONVEYANCE'];
        } else if (code == 'CONVEYANCE') {
          amt = amountByCode['CONV'];
        } else if (code == 'OT') {
          amt = amountByCode['OVERTIME'];
        } else if (code == 'OVERTIME') {
          amt = amountByCode['OT'];
        }
      }
      final safeAmt = (amt ?? 0.0) > 0 ? amt! : 0.0;
      final wageType = resolveEffectiveStatutoryWageType(comp);
      if (wageType == null) continue;
      final amtScaled = toScaled(safeAmt);
      if (wageType == 'INCLUDED') {
        includedScaled = addScaled(includedScaled, amtScaled);
      } else if (wageType == 'EXCLUDED') {
        excludedScaled = addScaled(excludedScaled, amtScaled);
      }
    }

    final totalRemScaled = addScaled(includedScaled, excludedScaled);
    final wageFloorScaled =
        divScaled(mulScaled(totalRemScaled, wagePctScaled), toScaled(100));
    final wagesScaled =
        includedScaled >= wageFloorScaled ? includedScaled : wageFloorScaled;

    return StatutoryWagesBreakdown(
      wages: fromScaled(wagesScaled, 2),
      wagesScaled: wagesScaled,
      includedTotal: fromScaled(includedScaled, 2),
      excludedTotal: fromScaled(excludedScaled, 2),
      totalRemuneration: fromScaled(totalRemScaled, 2),
      wagePercentUsed: fromScaled(wagePctScaled, 4),
      wageFloorAmount: fromScaled(wageFloorScaled, 2),
    );
  }

  static List<_Token> _tokenize(String formula) {
    final trimmed = formula.trim();
    if (trimmed.isEmpty) {
      throw const FormulaEngineException(
          'Formula cannot be empty.', 'FORMULA_EMPTY');
    }
    if (!RegExp(r'^[A-Za-z0-9_.+\-*/,() \t\r\n]+$').hasMatch(trimmed)) {
      throw FormulaEngineException(
          'Formula "$trimmed" contains unsupported characters.',
          'FORMULA_SYNTAX_ERROR');
    }

    final tokens = <_Token>[];
    var i = 0;
    while (i < trimmed.length) {
      final ch = trimmed[i];
      if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
        i++;
        continue;
      }
      if (ch == '(') {
        tokens.add(const _Token(_TokType.lparen));
        i++;
        continue;
      }
      if (ch == ')') {
        tokens.add(const _Token(_TokType.rparen));
        i++;
        continue;
      }
      if (ch == ',') {
        tokens.add(const _Token(_TokType.comma));
        i++;
        continue;
      }
      if (ch == '+' || ch == '-' || ch == '*' || ch == '/') {
        tokens.add(_Token(_TokType.op, text: ch));
        i++;
        continue;
      }
      if (RegExp(r'[0-9.]').hasMatch(ch)) {
        final buf = StringBuffer();
        var dots = 0;
        while (i < trimmed.length && RegExp(r'[0-9.]').hasMatch(trimmed[i])) {
          if (trimmed[i] == '.') dots++;
          buf.write(trimmed[i]);
          i++;
        }
        final numStr = buf.toString();
        if (dots > 1 || numStr == '.') {
          throw FormulaEngineException(
              'Invalid numeric literal "$numStr".', 'FORMULA_SYNTAX_ERROR');
        }
        tokens.add(_Token(_TokType.num, text: numStr, value: toScaled(numStr)));
        continue;
      }
      if (RegExp(r'[A-Za-z_]').hasMatch(ch)) {
        final buf = StringBuffer();
        while (i < trimmed.length && RegExp(r'[A-Za-z0-9_]').hasMatch(trimmed[i])) {
          buf.write(trimmed[i]);
          i++;
        }
        tokens.add(_Token(_TokType.ident, text: buf.toString().toUpperCase()));
        continue;
      }
      throw FormulaEngineException(
          'Unexpected character "$ch" in formula.', 'FORMULA_SYNTAX_ERROR');
    }
    if (tokens.isEmpty) {
      throw const FormulaEngineException(
          'Formula cannot be empty.', 'FORMULA_EMPTY');
    }
    return tokens;
  }

  /// Safely evaluates formulas supporting MIN, MAX, CEIL, +, -, *, /, unary +/-, parentheses.
  static EvaluatedFormulaResult evaluateFormula(
    String formula,
    Map<String, Object?> context,
  ) {
    final tokens = _tokenize(formula);
    final upperCtx = <String, BigInt>{};
    context.forEach((k, v) {
      if (v == null) return;
      final key = k.trim().toUpperCase();
      if (key.isEmpty) return;
      upperCtx[key] = v is BigInt ? v : toScaled(v);
    });
    if (upperCtx.containsKey('ERF') && !upperCtx.containsKey('EPF')) {
      upperCtx['EPF'] = upperCtx['ERF']!;
    }
    if (upperCtx.containsKey('EPF') && !upperCtx.containsKey('ERF')) {
      upperCtx['ERF'] = upperCtx['EPF']!;
    }
    if (upperCtx.containsKey('CONV') && !upperCtx.containsKey('CONVEYANCE')) {
      upperCtx['CONVEYANCE'] = upperCtx['CONV']!;
    }
    if (upperCtx.containsKey('CONVEYANCE') && !upperCtx.containsKey('CONV')) {
      upperCtx['CONV'] = upperCtx['CONVEYANCE']!;
    }
    if (upperCtx.containsKey('OT') && !upperCtx.containsKey('OVERTIME')) {
      upperCtx['OVERTIME'] = upperCtx['OT']!;
    }
    if (upperCtx.containsKey('OVERTIME') && !upperCtx.containsKey('OT')) {
      upperCtx['OT'] = upperCtx['OVERTIME']!;
    }

    var pos = 0;
    _Token? peek() => pos < tokens.length ? tokens[pos] : null;
    _Token consume() => tokens[pos++];

    late ({BigInt value, bool isCeil}) Function() parseExpression;

    ({BigInt value, bool isCeil}) parseFactor() {
      final tok = peek();
      if (tok == null) {
        throw const FormulaEngineException(
            'Unexpected end of formula.', 'FORMULA_SYNTAX_ERROR');
      }
      if (tok.type == _TokType.lparen) {
        consume();
        if (peek()?.type == _TokType.rparen) {
          throw const FormulaEngineException(
              'Formula contains empty parentheses ().', 'FORMULA_SYNTAX_ERROR');
        }
        final inner = parseExpression();
        if (peek()?.type != _TokType.rparen) {
          throw const FormulaEngineException(
              'Unclosed parenthesis in formula.', 'FORMULA_SYNTAX_ERROR');
        }
        consume();
        return inner;
      }
      if (tok.type == _TokType.op && (tok.text == '+' || tok.text == '-')) {
        consume();
        final inner = parseFactor();
        return (
          value: tok.text == '-' ? -inner.value : inner.value,
          isCeil: false,
        );
      }
      if (tok.type == _TokType.num) {
        consume();
        return (value: tok.value!, isCeil: false);
      }
      if (tok.type == _TokType.ident) {
        consume();
        if (peek()?.type == _TokType.lparen) {
          final fn = tok.text;
          if (!kSupportedFormulaFunctions.contains(fn)) {
            throw FormulaEngineException(
                'Unknown function "$fn()".', 'FORMULA_UNKNOWN_FUNCTION');
          }
          consume(); // '('
          if (peek()?.type == _TokType.rparen) {
            throw FormulaEngineException(
                'Function $fn() requires arguments.', 'FORMULA_INVALID_ARGS');
          }
          final args = <BigInt>[];
          while (true) {
            args.add(parseExpression().value);
            final sep = peek();
            if (sep?.type == _TokType.comma) {
              consume();
              if (peek() == null ||
                  peek()?.type == _TokType.rparen ||
                  peek()?.type == _TokType.comma) {
                throw FormulaEngineException(
                    'Missing argument after comma in $fn().',
                    'FORMULA_INVALID_ARGS');
              }
              continue;
            }
            if (sep?.type == _TokType.rparen) {
              consume();
              break;
            }
            throw FormulaEngineException(
                'Missing closing parenthesis ")" in $fn().',
                'FORMULA_SYNTAX_ERROR');
          }

          if (fn == 'CEIL') {
            if (args.length != 1) {
              throw const FormulaEngineException(
                  'CEIL() requires exactly 1 argument.', 'FORMULA_INVALID_ARGS');
            }
            return (value: ceilScaledAfter6Decimals(args.first), isCeil: true);
          }
          if (fn == 'MIN') {
            if (args.length < 2) {
              throw const FormulaEngineException(
                  'MIN() requires at least 2 arguments.', 'FORMULA_INVALID_ARGS');
            }
            var m = args.first;
            for (var k = 1; k < args.length; k++) {
              if (args[k] < m) m = args[k];
            }
            return (value: m, isCeil: false);
          }
          if (fn == 'MAX') {
            if (args.length < 2) {
              throw const FormulaEngineException(
                  'MAX() requires at least 2 arguments.', 'FORMULA_INVALID_ARGS');
            }
            var m = args.first;
            for (var k = 1; k < args.length; k++) {
              if (args[k] > m) m = args[k];
            }
            return (value: m, isCeil: false);
          }
        }

        if (!upperCtx.containsKey(tok.text)) {
          throw FormulaEngineException(
              'Unknown variable "${tok.text}" in formula.',
              'FORMULA_UNKNOWN_VARIABLE');
        }
        return (value: upperCtx[tok.text]!, isCeil: false);
      }

      throw FormulaEngineException(
          'Unexpected token "${tok.text}" in formula.', 'FORMULA_SYNTAX_ERROR');
    }

    ({BigInt value, bool isCeil}) parseTerm() {
      var left = parseFactor();
      while (pos < tokens.length) {
        final tok = peek();
        if (tok != null &&
            tok.type == _TokType.op &&
            (tok.text == '*' || tok.text == '/')) {
          consume();
          final right = parseFactor();
          left = (
            value: tok.text == '*'
                ? mulScaled(left.value, right.value)
                : divScaled(left.value, right.value),
            isCeil: false,
          );
        } else {
          break;
        }
      }
      return left;
    }

    parseExpression = () {
      var left = parseTerm();
      while (pos < tokens.length) {
        final tok = peek();
        if (tok != null &&
            tok.type == _TokType.op &&
            (tok.text == '+' || tok.text == '-')) {
          consume();
          final right = parseTerm();
          left = (
            value: tok.text == '+'
                ? addScaled(left.value, right.value)
                : subScaled(left.value, right.value),
            isCeil: false,
          );
        } else {
          break;
        }
      }
      return left;
    };

    final res = parseExpression();
    if (pos < tokens.length) {
      throw const FormulaEngineException(
          'Unexpected trailing tokens in formula.', 'FORMULA_SYNTAX_ERROR');
    }
    final rounded =
        res.isCeil ? fromScaled(res.value, 0) : fromScaled(res.value, 2);
    return EvaluatedFormulaResult(
      scaled: res.value,
      rawFormatted: formatScaled(res.value, 6),
      isCeilResult: res.isCeil,
      roundedValue: rounded,
    );
  }

  /// Half-yearly ESIC contribution period: Apr–Sep or Oct–Mar.
  static EsicContributionPeriodInfo getEsicContributionPeriod(
    int month,
    int year,
  ) {
    final m = month.clamp(1, 12);
    if (m >= 4 && m <= 9) {
      return EsicContributionPeriodInfo(
        periodKey: '$year-APR-SEP',
        priorMonths: [for (var pm = 4; pm < m; pm++) (month: pm, year: year)],
      );
    }
    final startYear = m >= 10 ? year : year - 1;
    final endYear = startYear + 1;
    final seq = [
      (month: 10, year: startYear),
      (month: 11, year: startYear),
      (month: 12, year: startYear),
      (month: 1, year: endYear),
      (month: 2, year: endYear),
      (month: 3, year: endYear),
    ];
    final idx = seq.indexWhere((p) => p.month == m && p.year == year);
    return EsicContributionPeriodInfo(
      periodKey: '$startYear-$endYear-OCT-MAR',
      priorMonths: idx > 0 ? seq.sublist(0, idx) : const [],
    );
  }

  /// Evaluates a configured deduction component's eligibility matching Web
  /// `componentEligibilityEngine.ts` (`isComponentEligible`).
  static bool isComponentEligible({
    required Map<String, dynamic> component,
    required double monthlyCtc,
    required double fullBasic,
    required double grossSalary,
    required double fullMonthWages,
    required Map<String, double> statutoryValues,
    required String empCode,
    required String empUuid,
    bool isEsicContinuation = false,
  }) {
    if (component['active'] == false) return false;
    final eligType = (component['eligibilityType'] ?? 'ALL')
        .toString()
        .trim()
        .toUpperCase();
    if (eligType.isEmpty || eligType == 'ALL') return true;

    if (eligType == 'SELECTED_EMPLOYEES') {
      final rawIds = component['eligibleEmployeeIds'];
      if (rawIds is! List) return false;
      final normIds = rawIds
          .map((v) => '${v ?? ''}'.trim().toLowerCase())
          .where((v) => v.isNotEmpty)
          .toSet();
      return (empCode.isNotEmpty && normIds.contains(empCode.toLowerCase())) ||
          (empUuid.isNotEmpty && normIds.contains(empUuid.toLowerCase()));
    }

    if (eligType == 'SALARY_CONDITION') {
      if (isEsicContinuation) return true;
      final base = (component['eligibilityBase'] ?? 'CTC')
          .toString()
          .trim()
          .toUpperCase();
      final op = (component['eligibilityOperator'] ?? '<=').toString().trim();
      final limitMode = (component['eligibilityLimitMode'] ?? 'FIXED')
          .toString()
          .trim()
          .toUpperCase();
      double limitVal =
          double.tryParse('${component['eligibilityLimit'] ?? 0}') ?? 0.0;
      if (limitMode == 'SETTING') {
        final settingKey = (component['eligibilityLimitSettingKey'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
        if (settingKey.isNotEmpty && statutoryValues.containsKey(settingKey)) {
          limitVal = statutoryValues[settingKey]!;
        }
      }
      if (limitVal <= 0) return true;

      final salaryVal = switch (base) {
        'BASIC' => fullBasic,
        'GROSS' => grossSalary,
        'WAGES' => fullMonthWages,
        _ => monthlyCtc,
      };
      return switch (op) {
        '<' => salaryVal < limitVal,
        '>' => salaryVal > limitVal,
        '>=' => salaryVal >= limitVal,
        _ => salaryVal <= limitVal,
      };
    }

    return true;
  }
}
