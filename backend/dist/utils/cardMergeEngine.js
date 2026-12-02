import { validateContactNumber, validateEmail, validateExtractedCardData } from './cardValidator.js';
import { normalizeCustomerPhone, normalizeCustomerWebsite } from './customerContactValidation.js';
const normalizeAlphaNum = (value) => value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const normalizeCompanyCanonical = (value) => normalizeAlphaNum(value)
    .replace(/\bprivate\s+limited\b/g, 'pvt ltd')
    .replace(/\bpvt\s+limited\b/g, 'pvt ltd')
    .replace(/\bprivate\s+ltd\b/g, 'pvt ltd')
    .replace(/\blimited\b/g, 'ltd')
    .replace(/\bincorporated\b/g, 'inc')
    .replace(/\bcorporation\b/g, 'corp')
    .replace(/\bcompany\b/g, 'co')
    .replace(/\s+/g, ' ')
    .trim();
const normalizeWebsiteCanonical = (value) => {
    const normalized = normalizeCustomerWebsite(value);
    const target = normalized || value.trim().toLowerCase();
    try {
        const parsed = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`);
        const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
        const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
        return `${host}${pathname}`;
    }
    catch {
        return target.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();
    }
};
const canonicalPhoneKey = (phone) => {
    const e164 = normalizeCustomerPhone(phone);
    if (e164)
        return e164.replace(/\D/g, '');
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 10 && /^[6-9]/.test(digits))
        return `91${digits}`;
    if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
        return `91${digits.slice(1)}`;
    }
    return digits;
};
const isLikelyMobile = (phone) => {
    const key = canonicalPhoneKey(phone);
    if (key.length === 12 && key.startsWith('91') && /^[6-9]/.test(key.slice(2)))
        return true;
    if (key.length === 10 && /^[6-9]/.test(key))
        return true;
    return false;
};
const collectUniquePhones = (front, back) => {
    const rawList = [];
    const pushSide = (side) => {
        if (!side)
            return;
        if (Array.isArray(side.phone_numbers))
            rawList.push(...side.phone_numbers);
        if (side.contactNumber)
            rawList.push(side.contactNumber);
        if (side.alternateContactNumber)
            rawList.push(side.alternateContactNumber);
    };
    pushSide(front);
    pushSide(back);
    const seenKeys = new Set();
    const mobiles = [];
    const others = [];
    for (const raw of rawList) {
        const trimmed = String(raw || '').trim();
        if (!trimmed)
            continue;
        const validated = validateContactNumber(trimmed);
        const formatted = validated.value || trimmed;
        const key = canonicalPhoneKey(formatted);
        if (!key || key.length < 7 || seenKeys.has(key))
            continue;
        seenKeys.add(key);
        if (isLikelyMobile(formatted)) {
            mobiles.push(formatted);
        }
        else {
            others.push(formatted);
        }
    }
    return [...mobiles, ...others];
};
const collectUniqueEmails = (front, back) => {
    const rawList = [];
    const pushSide = (side) => {
        if (!side)
            return;
        if (Array.isArray(side.emails))
            rawList.push(...side.emails);
        if (side.email)
            rawList.push(side.email);
    };
    pushSide(front);
    pushSide(back);
    const seen = new Set();
    const result = [];
    for (const raw of rawList) {
        const trimmed = String(raw || '').trim();
        if (!trimmed)
            continue;
        const validated = validateEmail(trimmed);
        const value = (validated.value || trimmed).toLowerCase();
        if (!value || seen.has(value))
            continue;
        seen.add(value);
        result.push(value);
    }
    return result;
};
const mergeSingleValueField = (params) => {
    const f = params.frontVal.trim();
    const b = params.backVal.trim();
    if (!f && !b)
        return { value: '' };
    if (f && !b)
        return { value: f };
    if (!f && b)
        return { value: b };
    const nf = params.normalizer(f);
    const nb = params.normalizer(b);
    if (nf === nb) {
        // Equivalent values — prefer the richer/better-formatted version (front on tie)
        return { value: b.length > f.length ? b : f };
    }
    if (params.allowSubstringExpansion && nf.length >= 3 && nb.length >= 3) {
        if (nb.includes(nf))
            return { value: b };
        if (nf.includes(nb))
            return { value: f };
    }
    // Genuine disagreement between Front and Back — do NOT silently concatenate two different identities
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
const mergeAddressField = (frontAddr, backAddr) => {
    const f = frontAddr.trim();
    const b = backAddr.trim();
    if (!f && !b)
        return { primary: '', additionalAddresses: [] };
    if (f && !b)
        return { primary: f, additionalAddresses: [] };
    if (!f && b)
        return { primary: b, additionalAddresses: [] };
    const nf = normalizeAlphaNum(f);
    const nb = normalizeAlphaNum(b);
    if (nf === nb) {
        return { primary: b.length > f.length ? b : f, additionalAddresses: [] };
    }
    if (nf.length >= 6 && nb.includes(nf)) {
        return { primary: b, additionalAddresses: [] };
    }
    if (nb.length >= 6 && nf.includes(nb)) {
        return { primary: f, additionalAddresses: [] };
    }
    // Distinct addresses (e.g. Head Office on Front & Branch / Works on Back)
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
const hasAnyExtractedContactData = (card) => {
    if (!card)
        return false;
    return Boolean((card.customerName || card.person_name || '').trim() ||
        (card.companyName || card.company_name || '').trim() ||
        (card.designation || '').trim() ||
        (card.contactNumber || '').trim() ||
        (card.alternateContactNumber || '').trim() ||
        (Array.isArray(card.phone_numbers) && card.phone_numbers.length > 0) ||
        (card.email || '').trim() ||
        (Array.isArray(card.emails) && card.emails.length > 0) ||
        (card.website || '').trim() ||
        (card.address || '').trim() ||
        (card.raw_text || '').trim());
};
/**
 * Deterministic two-sided visiting card merger.
 * Combines front + back extraction results into ONE contact, deduplicates repeated phones/emails,
 * preserves additional valid values, surfaces conflicts explicitly without silently fusing distinct identities,
 * and handles partial single-side failures cleanly.
 */
export function mergeTwoSidedCardResults(front, back, options = {}) {
    const frontAttempted = options.frontAttempted ?? Boolean(front || options.frontError);
    const backAttempted = options.backAttempted ?? Boolean(back || options.backError);
    const frontOk = Boolean(front && !options.frontError);
    const backOk = Boolean(back && !options.backError);
    const sideResults = {};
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
    const sidesProcessed = [];
    if (frontOk)
        sidesProcessed.push('front');
    if (backOk)
        sidesProcessed.push('back');
    const partialFailure = (frontAttempted && backAttempted) && ((frontOk && !backOk) || (!frontOk && backOk));
    // If only one side succeeded (either single-sided scan OR partial failure)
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
    // Neither side succeeded
    if (!frontOk && !backOk) {
        const errParts = [];
        if (options.frontError)
            errParts.push(`Front: ${options.frontError}`);
        if (options.backError)
            errParts.push(`Back: ${options.backError}`);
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
    // Both Front and Back succeeded -> Deterministic merge with conflict detection!
    const safeFront = front;
    const safeBack = back;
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
    const addressMerged = mergeAddressField(String(safeFront.address || ''), String(safeBack.address || ''));
    const mergedPhones = collectUniquePhones(safeFront, safeBack);
    const mergedEmails = collectUniqueEmails(safeFront, safeBack);
    const conflicts = [];
    if (nameMerged.conflict)
        conflicts.push(nameMerged.conflict);
    if (companyMerged.conflict)
        conflicts.push(companyMerged.conflict);
    if (designationMerged.conflict)
        conflicts.push(designationMerged.conflict);
    if (websiteMerged.conflict)
        conflicts.push(websiteMerged.conflict);
    if (addressMerged.conflict)
        conflicts.push(addressMerged.conflict);
    const rawTextBlocks = [];
    if (safeFront.raw_text?.trim())
        rawTextBlocks.push(`[Front]\n${safeFront.raw_text.trim()}`);
    if (safeBack.raw_text?.trim())
        rawTextBlocks.push(`[Back]\n${safeBack.raw_text.trim()}`);
    const combinedRawText = rawTextBlocks.join('\n\n');
    const combinedVisibleBlocks = Array.from(new Set([
        ...(safeFront.visibleTextBlocks || []),
        ...(safeBack.visibleTextBlocks || [])
    ]));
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
        evidence: {
            customerName: safeFront.fields?.customerName?.evidence || safeBack.fields?.customerName?.evidence || nameMerged.value,
            companyName: safeFront.fields?.companyName?.evidence || safeBack.fields?.companyName?.evidence || companyMerged.value,
            designation: safeFront.fields?.designation?.evidence || safeBack.fields?.designation?.evidence || designationMerged.value,
            contactNumber: mergedPhones[0] || '',
            alternateContactNumber: mergedPhones[1] || '',
            email: mergedEmails[0] || '',
            website: websiteMerged.value || '',
            address: addressMerged.primary || ''
        },
        visibleTextBlocks: combinedVisibleBlocks,
        modelUsed: safeFront.modelUsed || safeBack.modelUsed
    }, engine);
    // Mark conflicted fields explicitly as needs_review
    const conflictFieldMap = {
        customerName: 'person_name',
        companyName: 'company_name',
        designation: 'designation',
        website: 'website',
        address: 'address'
    };
    for (const conflict of conflicts) {
        const fieldEvidence = validated.fields[conflict.field];
        if (fieldEvidence) {
            fieldEvidence.status = 'needs_review';
            fieldEvidence.reviewReason = conflict.reason;
        }
        const reviewKey = conflictFieldMap[conflict.field];
        if (!validated.review_required_fields.includes(reviewKey)) {
            validated.review_required_fields.push(reviewKey);
        }
        validated.reviewSummary.push(`${conflict.label} conflict: Front ("${conflict.frontValue}") vs Back ("${conflict.backValue}")`);
    }
    const finalOverallStatus = conflicts.length > 0
        ? 'needs_review'
        : (!hasAnyExtractedContactData(safeFront) && !hasAnyExtractedContactData(safeBack))
            ? 'unclear_image'
            : validated.overallStatus;
    const extraNotes = [];
    if (safeFront.notes?.trim())
        extraNotes.push(safeFront.notes.trim());
    if (safeBack.notes?.trim() && safeBack.notes.trim() !== safeFront.notes?.trim()) {
        extraNotes.push(safeBack.notes.trim());
    }
    return {
        ...validated,
        additionalAddresses: addressMerged.additionalAddresses,
        overallStatus: finalOverallStatus,
        notes: extraNotes.join(' | '),
        sidesProcessed,
        partialFailure: false,
        conflicts,
        sideResults
    };
}
//# sourceMappingURL=cardMergeEngine.js.map