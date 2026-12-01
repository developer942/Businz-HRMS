/**
 * Canonical Indian Rupee Amount-in-Words formatter with exact Paise preservation.
 *
 * Examples:
 * - 28820.88 -> "INR Twenty Eight Thousand Eight Hundred Twenty and Eighty Eight Paise only"
 * - 15912.30 -> "INR Fifteen Thousand Nine Hundred Twelve and Thirty Paise only"
 * - 15000.00 -> "INR Fifteen Thousand only"
 * - 0        -> "INR Zero only"
 */
const ONES = [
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
const TEENS = [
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
const TENS = [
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
const twoDigitWords = (val) => {
    const n = Math.floor(val);
    if (n <= 0)
        return '';
    if (n < 10)
        return ONES[n];
    if (n < 20)
        return TEENS[n - 10];
    const t = Math.floor(n / 10);
    const o = n % 10;
    return [TENS[t], ONES[o]].filter(Boolean).join(' ');
};
const integerToIndianWords = (num) => {
    const n = Math.max(0, Math.floor(num));
    if (n === 0)
        return 'Zero';
    const parts = [];
    const crore = Math.floor(n / 10000000);
    const lakh = Math.floor((n % 10000000) / 100000);
    const thousand = Math.floor((n % 100000) / 1000);
    const hundred = Math.floor((n % 1000) / 100);
    const rest = n % 100;
    if (crore > 0)
        parts.push(`${integerToIndianWords(crore)} Crore`);
    if (lakh > 0)
        parts.push(`${twoDigitWords(lakh)} Lakh`);
    if (thousand > 0)
        parts.push(`${twoDigitWords(thousand)} Thousand`);
    if (hundred > 0)
        parts.push(`${ONES[hundred]} Hundred`);
    if (rest > 0)
        parts.push(twoDigitWords(rest));
    return parts.join(' ');
};
export const amountToIndianWords = (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) {
        return 'INR Zero only';
    }
    const totalPaise = Math.round(numeric * 100);
    const rupees = Math.floor(totalPaise / 100);
    const paise = totalPaise % 100;
    if (rupees === 0 && paise === 0) {
        return 'INR Zero only';
    }
    if (rupees === 0 && paise > 0) {
        return `INR ${twoDigitWords(paise)} ${paise === 1 ? 'Paisa' : 'Paise'} only`;
    }
    if (paise === 0) {
        return `INR ${integerToIndianWords(rupees)} only`;
    }
    return `INR ${integerToIndianWords(rupees)} and ${twoDigitWords(paise)} ${paise === 1 ? 'Paisa' : 'Paise'} only`;
};
//# sourceMappingURL=amountInWords.js.map