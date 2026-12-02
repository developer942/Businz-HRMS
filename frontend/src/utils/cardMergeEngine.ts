import type {
  CardFieldConflict,
  CardSide,
  CardSideExtractionResult,
  ExtractedCardDetails
} from '../types/customer';
import {
  validateContactNumber,
  validateEmail,
  validateExtractedCardData
} from './cardValidator';
import {
  normalizePhoneNumber,
  normalizeWebsite
} from './customerContactValidation';

const normalizeAlphaNum = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeCompanyCanonical = (value: string): string =>
  normalizeAlphaNum(value)
    .replace(/\bprivate\s+limited\b/g, 'pvt ltd')
    .replace(/\bpvt\s+limited\b/g, 'pvt ltd')
    .replace(/\bprivate\s+ltd\b/g, 'pvt ltd')
    .replace(/\blimited\b/g, 'ltd')
    .replace(/\bincorporated\b/g, 'inc')
    .replace(/\bcorporation\b/g, 'corp')
    .replace(/\bcompany\b/g, 'co')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeWebsiteCanonical = (value: string): string => {
  const normalized = normalizeWebsite(value);
  const target = normalized || value.trim().toLowerCase();
  try {
    const parsed = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`);
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}`;
  } catch {
    return target.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();
  }
};

export const canonicalPhoneKey = (phone: string): string => {
  const e164 = normalizePhoneNumber(phone);
  if (e164) return e164.replace(/\D/g, '');
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    return `91${digits.slice(1)}`;
  }
  return digits;
};

const isLikelyMobile = (phone: string): boolean => {
  const key = canonicalPhoneKey(phone);
  if (key.length === 12 && key.startsWith('91') && /^[6-9]/.test(key.slice(2))) return true;
  if (key.length === 10 && /^[6-9]/.test(key)) return true;
  return false;
};

const collectUniquePhones = (front: ExtractedCardDetails | null, back: ExtractedCardDetails | null): string[] => {
  const rawList: string[] = [];
  const pushSide = (side: ExtractedCardDetails | null) => {
    if (!side) return;
    if (Array.isArray(side.phone_numbers)) rawList.push(...side.phone_numbers);
    if (side.contactNumber) rawList.push(side.contactNumber);
    if (side.alternateContactNumber) rawList.push(side.alternateContactNumber);
  };
  pushSide(front);
  pushSide(back);

  const seenKeys = new Set<string>();
  const mobiles: string[] = [];
  const others: string[] = [];

  for (const raw of rawList) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const validated = validateContactNumber(trimmed);
    const formatted = validated.value || trimmed;
    const key = canonicalPhoneKey(formatted);
    if (!key || key.length < 7 || seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (isLikelyMobile(formatted)) {
      mobiles.push(formatted);
    } else {
      others.push(formatted);
    }
  }

  return [...mobiles, ...others];
};

const collectUniqueEmails = (front: ExtractedCardDetails | null, back: ExtractedCardDetails | null): string[] => {
  const rawList: string[] = [];
  const pushSide = (side: ExtractedCardDetails | null) => {
    if (!side) return;
    if (Array.isArray(side.emails)) rawList.push(...side.emails);
    if (side.email) rawList.push(side.email);
  };
  pushSide(front);
  pushSide(back);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawList) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const validated = validateEmail(trimmed);
    const value = (validated.value || trimmed).toLowerCase();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
};

const mergeSingleValueField = (params: {
  field: 'customerName' | 'companyName' | 'designation' | 'website';
  label: string;
  frontVal: string;
  backVal: string;
  normalizer: (val: string) => string;
  allowSubstringExpansion: boolean;
}): { value: string; conflict?: CardFieldConflict } => {
  const f = params.frontVal.trim();
  const b = params.backVal.trim();

  if (!f && !b) return { value: '' };
  if (f && !b) return { value: f };
  if (!f && b) return { value: b };

  const nf = params.normalizer(f);
  const nb = params.normalizer(b);

  if (nf === nb) {
    return { value: b.length > f.length ? b : f };
  }

  if (params.allowSubstringExpansion && nf.length >= 3 && nb.length >= 3) {
    if (nb.includes(nf)) return { value: b };
    if (nf.includes(nb)) return { value: f };
  }

  return {
    value: f,
    conflict: {
      field: params.field,
      label: params.label,
      frontValue: f,
      backValue: b,
      recommendedValue: f,
      recommendedSource: 'front',
      reason: `Card Front shows "${f}" while Card Back shows "${b}". Please select the correct value.`
    }
  };
};

const mergeAddressField = (
  frontAddr: string,
  backAddr: string
): { primary: string; additionalAddresses: string[]; conflict?: CardFieldConflict } => {
  const f = frontAddr.trim();
  const b = backAddr.trim();

  if (!f && !b) return { primary: '', additionalAddresses: [] };
  if (f && !b) return { primary: f, additionalAddresses: [] };
  if (!f && b) return { primary: b, additionalAddresses: [] };

  const nf = normalizeAlphaNum(f);
  const nb = normalizeAlphaNum(b);

  if (nf === nb) return { primary: b.length > f.length ? b : f, additionalAddresses: [] };
  if (nf.length >= 6 && nb.includes(nf)) return { primary: b, additionalAddresses: [] };
  if (nb.length >= 6 && nf.includes(nb)) return { primary: f, additionalAddresses: [] };

  const combined = `${f} | ${b}`;
  return {
    primary: f,
    additionalAddresses: [b],
    conflict: {
      field: 'address',
      label: 'Address',
      frontValue: f,
      backValue: b,
      combinedValue: combined,
      recommendedValue: combined,
      recommendedSource: 'front',
      reason: 'Different addresses were detected on the front and back of the card. Keep one or combine both.'
    }
  };
};

export interface MergeTwoSidedOptions {
  frontError?: string;
  frontErrorCode?: string;
  backError?: string;
  backErrorCode?: string;
  frontAttempted?: boolean;
  backAttempted?: boolean;
}

export function mergeTwoSidedCardResults(
  front: ExtractedCardDetails | null,
  back: ExtractedCardDetails | null,
  options: MergeTwoSidedOptions = {}
): ExtractedCardDetails {
  const frontAttempted = options.frontAttempted ?? Boolean(front || options.frontError);
  const backAttempted = options.backAttempted ?? Boolean(back || options.backError);
  const frontOk = Boolean(front && !options.frontError);
  const backOk = Boolean(back && !options.backError);

  const sideResults: { front?: CardSideExtractionResult; back?: CardSideExtractionResult } = {};
  if (frontAttempted) {
    sideResults.front = frontOk && front
      ? { side: 'front', status: 'success', extracted: front }
      : { side: 'front', status: 'failed', error: options.frontError || 'Front side extraction failed', errorCode: options.frontErrorCode };
  }
  if (backAttempted) {
    sideResults.back = backOk && back
      ? { side: 'back', status: 'success', extracted: back }
      : { side: 'back', status: 'failed', error: options.backError || 'Back side extraction failed', errorCode: options.backErrorCode };
  }

  const sidesProcessed: CardSide[] = [];
  if (frontOk) sidesProcessed.push('front');
  if (backOk) sidesProcessed.push('back');

  const partialFailure =
    (frontAttempted && backAttempted) && ((frontOk && !backOk) || (!frontOk && backOk));

  if (frontOk && !backOk && front) {
    const reviewSummary = [...(front.reviewSummary || [])];
    const notesParts = [front.notes].filter(Boolean);
    if (partialFailure) {
      const msg = `Card Back failed to extract (${options.backError || 'unreadable image'}). Showing Card Front details only — retry Back Side or continue with Front.`;
      reviewSummary.push(msg);
      notesParts.push(msg);
    }
    return {
      ...front,
      sidesProcessed,
      partialFailure,
      conflicts: [],
      additionalAddresses: front.additionalAddresses || [],
      sideResults,
      reviewSummary,
      overallStatus: partialFailure ? 'needs_review' : front.overallStatus,
      notes: notesParts.join(' | ')
    };
  }

  if (backOk && !frontOk && back) {
    const reviewSummary = [...(back.reviewSummary || [])];
    const notesParts = [back.notes].filter(Boolean);
    if (partialFailure) {
      const msg = `Card Front failed to extract (${options.frontError || 'unreadable image'}). Showing Card Back details only — retry Front Side or continue with Back.`;
      reviewSummary.push(msg);
      notesParts.push(msg);
    }
    return {
      ...back,
      sidesProcessed,
      partialFailure,
      conflicts: [],
      additionalAddresses: back.additionalAddresses || [],
      sideResults,
      reviewSummary,
      overallStatus: partialFailure ? 'needs_review' : back.overallStatus,
      notes: notesParts.join(' | ')
    };
  }

  if (!frontOk && !backOk) {
    const errParts: string[] = [];
    if (options.frontError) errParts.push(`Front: ${options.frontError}`);
    if (options.backError) errParts.push(`Back: ${options.backError}`);
    const empty = validateExtractedCardData({
      customerName: null,
      companyName: null,
      designation: null,
      contactNumber: null,
      alternateContactNumber: null,
      email: null,
      website: null,
      address: null,
      notes: errParts.length > 0
        ? `Card extraction failed (${errParts.join('; ')}). Please retry or enter details manually.`
        : 'Unable to extract card details. Please enter fields manually.'
    }, 'rule_based');
    return {
      ...empty,
      overallStatus: 'unclear_image',
      sidesProcessed: [],
      partialFailure: false,
      conflicts: [],
      additionalAddresses: [],
      sideResults
    };
  }

  const safeFront = front!;
  const safeBack = back!;

  const nameMerged = mergeSingleValueField({
    field: 'customerName',
    label: 'Customer Name',
    frontVal: String(safeFront.person_name || safeFront.customerName || ''),
    backVal: String(safeBack.person_name || safeBack.customerName || ''),
    normalizer: normalizeAlphaNum,
    allowSubstringExpansion: false
  });
  const companyMerged = mergeSingleValueField({
    field: 'companyName',
    label: 'Company Name',
    frontVal: String(safeFront.company_name || safeFront.companyName || ''),
    backVal: String(safeBack.company_name || safeBack.companyName || ''),
    normalizer: normalizeCompanyCanonical,
    allowSubstringExpansion: true
  });
  const designationMerged = mergeSingleValueField({
    field: 'designation',
    label: 'Designation',
    frontVal: String(safeFront.designation || ''),
    backVal: String(safeBack.designation || ''),
    normalizer: normalizeAlphaNum,
    allowSubstringExpansion: true
  });
  const websiteMerged = mergeSingleValueField({
    field: 'website',
    label: 'Website',
    frontVal: String(safeFront.website || ''),
    backVal: String(safeBack.website || ''),
    normalizer: normalizeWebsiteCanonical,
    allowSubstringExpansion: false
  });
  const addressMerged = mergeAddressField(
    String(safeFront.address || ''),
    String(safeBack.address || '')
  );

  const mergedPhones = collectUniquePhones(safeFront, safeBack);
  const mergedEmails = collectUniqueEmails(safeFront, safeBack);

  const conflicts: CardFieldConflict[] = [];
  if (nameMerged.conflict) conflicts.push(nameMerged.conflict);
  if (companyMerged.conflict) conflicts.push(companyMerged.conflict);
  if (designationMerged.conflict) conflicts.push(designationMerged.conflict);
  if (websiteMerged.conflict) conflicts.push(websiteMerged.conflict);
  if (addressMerged.conflict) conflicts.push(addressMerged.conflict);

  const rawTextBlocks: string[] = [];
  const frontRaw = safeFront.raw_text || safeFront.rawText || '';
  const backRaw = safeBack.raw_text || safeBack.rawText || '';
  if (frontRaw.trim()) rawTextBlocks.push(`[Front]\n${frontRaw.trim()}`);
  if (backRaw.trim()) rawTextBlocks.push(`[Back]\n${backRaw.trim()}`);
  const combinedRawText = rawTextBlocks.join('\n\n');

  const engine = safeFront.extractionEngine === 'gemini' || safeBack.extractionEngine === 'gemini'
    ? 'gemini'
    : (safeFront.extractionEngine || safeBack.extractionEngine || 'rule_based');

  const validated = validateExtractedCardData({
    person_name: nameMerged.value || null,
    customerName: nameMerged.value || null,
    company_name: companyMerged.value || null,
    companyName: companyMerged.value || null,
    designation: designationMerged.value || null,
    phone_numbers: mergedPhones,
    contactNumber: mergedPhones[0] || null,
    alternateContactNumber: mergedPhones[1] || null,
    emails: mergedEmails,
    email: mergedEmails[0] || null,
    website: websiteMerged.value || null,
    address: addressMerged.primary || null,
    raw_text: combinedRawText,
    review_required_fields: [],
    visibleTextBlocks: Array.from(new Set([
      ...(safeFront.visibleTextBlocks || []),
      ...(safeBack.visibleTextBlocks || [])
    ])),
    modelUsed: safeFront.modelUsed || safeBack.modelUsed
  }, engine);

  for (const conflict of conflicts) {
    const fieldEvidence = validated.fields[conflict.field];
    if (fieldEvidence) {
      fieldEvidence.status = 'needs_review';
      fieldEvidence.reviewReason = conflict.reason;
    }
    validated.reviewSummary.push(`${conflict.label} conflict: Front ("${conflict.frontValue}") vs Back ("${conflict.backValue}")`);
  }

  return {
    ...validated,
    additionalAddresses: addressMerged.additionalAddresses,
    overallStatus: conflicts.length > 0 ? 'needs_review' : validated.overallStatus,
    sidesProcessed,
    partialFailure: false,
    conflicts,
    sideResults
  };
}

/**
 * Preserves manual edits when a user adds/replaces a card image after editing extracted details,
 * surfacing any newly extracted differing values as explicit conflicts to review rather than
 * silently overwriting manual corrections.
 */
export function augmentConflictsWithManualEdits(
  currentValues: {
    customerName: string;
    companyName: string;
    designation: string;
    website: string;
    address: string;
  },
  userEditedFields: Set<string>,
  merged: ExtractedCardDetails
): CardFieldConflict[] {
  const byField = new Map<CardFieldConflict['field'], CardFieldConflict>();
  for (const c of merged.conflicts || []) {
    byField.set(c.field, { ...c });
  }

  const specs: Array<{
    field: CardFieldConflict['field'];
    label: string;
    extracted: string;
    normalizer: (s: string) => string;
  }> = [
    { field: 'customerName', label: 'Customer Name', extracted: String(merged.person_name || merged.customerName || ''), normalizer: normalizeAlphaNum },
    { field: 'companyName', label: 'Company Name', extracted: String(merged.company_name || merged.companyName || ''), normalizer: normalizeCompanyCanonical },
    { field: 'designation', label: 'Designation', extracted: String(merged.designation || ''), normalizer: normalizeAlphaNum },
    { field: 'website', label: 'Website', extracted: String(merged.website || ''), normalizer: normalizeWebsiteCanonical },
    { field: 'address', label: 'Address', extracted: String(merged.address || ''), normalizer: normalizeAlphaNum }
  ];

  const frontExtracted = merged.sideResults?.front?.extracted;
  const backExtracted = merged.sideResults?.back?.extracted;

  for (const spec of specs) {
    if (!userEditedFields.has(spec.field)) continue;
    const manualVal = (currentValues[spec.field] || '').trim();
    if (!manualVal) continue;

    const existing = byField.get(spec.field);
    if (existing) {
      existing.manualValue = manualVal;
      existing.recommendedValue = manualVal;
      existing.recommendedSource = 'manual';
      existing.reason = `Your edited value ("${manualVal}") was preserved. Compare with Card Front and Card Back values below.`;
      byField.set(spec.field, existing);
      continue;
    }

    const extractedVal = spec.extracted.trim();
    if (extractedVal && spec.normalizer(manualVal) !== spec.normalizer(extractedVal)) {
      const fVal = String(
        spec.field === 'customerName'
          ? (frontExtracted?.person_name || frontExtracted?.customerName || '')
          : spec.field === 'companyName'
            ? (frontExtracted?.company_name || frontExtracted?.companyName || '')
            : (frontExtracted?.[spec.field] || '')
      ).trim();
      const bVal = String(
        spec.field === 'customerName'
          ? (backExtracted?.person_name || backExtracted?.customerName || '')
          : spec.field === 'companyName'
            ? (backExtracted?.company_name || backExtracted?.companyName || '')
            : (backExtracted?.[spec.field] || '')
      ).trim();

      byField.set(spec.field, {
        field: spec.field,
        label: spec.label,
        frontValue: fVal || (merged.sidesProcessed?.includes('front') ? extractedVal : ''),
        backValue: bVal || (!fVal && merged.sidesProcessed?.includes('back') ? extractedVal : ''),
        manualValue: manualVal,
        recommendedValue: manualVal,
        recommendedSource: 'manual',
        reason: `Your manual edit ("${manualVal}") was kept. Newly scanned card text suggests "${extractedVal}".`
      });
    }
  }

  return Array.from(byField.values());
}
