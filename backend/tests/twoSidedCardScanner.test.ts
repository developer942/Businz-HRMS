import { describe, it, expect, vi, afterEach } from 'vitest';
import { ocrScanSchema, saveCustomerSchema } from '../src/validators/customerValidators.js';
import { mergeTwoSidedCardResults } from '../src/utils/cardMergeEngine.js';
import { validateExtractedCardData } from '../src/utils/cardValidator.js';
import { customerController } from '../src/controllers/customerController.js';
import { customerRepository } from '../src/repositories/customerRepository.js';
import { ocrService } from '../src/services/ocrService.js';
import {
  augmentConflictsWithManualEdits,
  mergeTwoSidedCardResults as mergeFrontendCardResults
} from '../../frontend/src/utils/cardMergeEngine.js';

// Minimal valid 1x1 PNG (passes verifyImageMagicBytes for image/png)
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
// Invalid bytes (fails PNG magic byte check)
const INVALID_IMAGE_BASE64 = Buffer.from('not-a-valid-image-header-123456').toString('base64');

const mockRes = () => {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  };
  return res;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Two-Sided Business Card Scanner (Front + Back) — Merge, API & Persistence Suite', () => {
  it('1. Merges details split across Front (name/designation/company) and Back (phones/email/website/address) into ONE contact', () => {
    const front = validateExtractedCardData({
      person_name: 'Rajesh Kumar',
      designation: 'Managing Director',
      company_name: 'Apex Solar Structures Pvt Ltd',
      raw_text: 'Rajesh Kumar\nManaging Director\nApex Solar Structures Pvt Ltd'
    }, 'gemini');

    const back = validateExtractedCardData({
      phone_numbers: ['+91 98765 43210', '044-24567890'],
      emails: ['rajesh@apexsolar.in'],
      website: 'www.apexsolar.in',
      address: 'Plot 42, Guindy Industrial Estate, Chennai 600032',
      raw_text: '+91 98765 43210\n044-24567890\nrajesh@apexsolar.in\nwww.apexsolar.in\nPlot 42, Guindy Industrial Estate, Chennai 600032'
    }, 'gemini');

    const merged = mergeTwoSidedCardResults(front, back);
    expect(merged.customerName).toBe('Rajesh Kumar');
    expect(merged.designation).toBe('Managing Director');
    expect(merged.companyName).toBe('Apex Solar Structures Pvt Ltd');
    expect(merged.contactNumber).toBe('+91 98765 43210');
    expect(merged.alternateContactNumber).toBe('044-24567890');
    expect(merged.email).toBe('rajesh@apexsolar.in');
    expect(merged.website).toBe('www.apexsolar.in');
    expect(merged.address).toBe('Plot 42, Guindy Industrial Estate, Chennai 600032');
    expect(merged.sidesProcessed).toEqual(['front', 'back']);
    expect(merged.conflicts).toEqual([]);
    expect(merged.partialFailure).toBe(false);
    expect(merged.raw_text).toContain('[Front]');
    expect(merged.raw_text).toContain('[Back]');
  });

  it('2. Deduplicates repeated phones & emails across sides while preserving distinct mobile, office, and extra emails', () => {
    const front = validateExtractedCardData({
      person_name: 'S. Sangeetha',
      company_name: 'VRM Structures Private Limited',
      phone_numbers: ['9884630789', '+91 98400 11223'],
      emails: ['SCM@vrmstructures.in'],
      website: 'https://www.vrmstructures.in/'
    }, 'gemini');

    const back = validateExtractedCardData({
      company_name: 'VRM Structures Pvt Ltd',
      phone_numbers: ['+91 98846 30789', '09884630789', '044-26591234'],
      emails: ['scm@vrmstructures.in', 'sales@vrmstructures.in'],
      website: 'vrmstructures.in'
    }, 'gemini');

    const merged = mergeTwoSidedCardResults(front, back);
    // Equivalent phone numbers (+91 98846 30789, 9884630789, 09884630789) appear ONCE
    expect(merged.phone_numbers).toEqual([
      '+91 98846 30789',
      '+91 98400 11223',
      '044-26591234'
    ]);
    expect(merged.contactNumber).toBe('+91 98846 30789');
    expect(merged.alternateContactNumber).toBe('+91 98400 11223');
    // Emails deduplicated case-insensitively and second valid email preserved
    expect(merged.emails).toEqual(['scm@vrmstructures.in', 'sales@vrmstructures.in']);
    // Equivalent company suffix (Private Limited vs Pvt Ltd) & website (https://www. vs bare domain) do NOT create false conflicts
    expect(merged.conflicts).toEqual([]);
    expect(merged.companyName).toBe('VRM Structures Private Limited');
  });

  it('3. Flags conflicting person names, company names, and distinct addresses explicitly without silently fusing identities', () => {
    const front = validateExtractedCardData({
      person_name: 'Rajesh Kumar',
      company_name: 'Apex Solar Pvt Ltd',
      address: 'No 12, Anna Salai, Chennai 600002'
    }, 'gemini');

    const back = validateExtractedCardData({
      person_name: 'Suresh Nair',
      company_name: 'Zenith Power Systems LLP',
      address: 'Plot 88, Peenya Industrial Area, Bengaluru 560058'
    }, 'gemini');

    const merged = mergeTwoSidedCardResults(front, back);
    // Must NEVER silently combine two people ("Rajesh Kumar / Suresh Nair")
    expect(merged.customerName).toBe('Rajesh Kumar');
    expect(merged.customerName).not.toContain('Suresh');
    expect(merged.overallStatus).toBe('needs_review');

    const conflictFields = (merged.conflicts || []).map(c => c.field);
    expect(conflictFields).toContain('customerName');
    expect(conflictFields).toContain('companyName');
    expect(conflictFields).toContain('address');

    const nameConflict = merged.conflicts!.find(c => c.field === 'customerName')!;
    expect(nameConflict.frontValue).toBe('Rajesh Kumar');
    expect(nameConflict.backValue).toBe('Suresh Nair');

    const addrConflict = merged.conflicts!.find(c => c.field === 'address')!;
    expect(addrConflict.combinedValue).toContain('Chennai 600002');
    expect(addrConflict.combinedValue).toContain('Bengaluru 560058');
    expect(merged.additionalAddresses).toEqual(['Plot 88, Peenya Industrial Area, Bengaluru 560058']);
  });

  it('4. Preserves manual edits and presents newly differing values as conflicts when an image is added/replaced after editing', () => {
    const front = validateExtractedCardData({
      person_name: 'Rajesh Kumar',
      company_name: 'Apex Solar'
    }, 'gemini');
    const back = validateExtractedCardData({
      person_name: 'R. K. Sharma',
      phone_numbers: ['+91 98765 43210']
    }, 'gemini');

    const merged = mergeFrontendCardResults(front as any, back as any);
    const conflicts = augmentConflictsWithManualEdits(
      {
        customerName: 'Rajesh K. (Manual)',
        companyName: 'Apex Solar',
        designation: '',
        website: '',
        address: ''
      },
      new Set(['customerName']),
      merged
    );

    const nameConflict = conflicts.find(c => c.field === 'customerName');
    expect(nameConflict).toBeDefined();
    expect(nameConflict?.manualValue).toBe('Rajesh K. (Manual)');
    expect(nameConflict?.frontValue).toBe('Rajesh Kumar');
    expect(nameConflict?.backValue).toBe('R. K. Sharma');
    expect(nameConflict?.recommendedSource).toBe('manual');
  });

  it('5. Backward-compatible OCR API: single-image front-only request works unchanged', async () => {
    const frontValidated = validateExtractedCardData({
      person_name: 'Ananya Sharma',
      company_name: 'Businz Tech Pvt Ltd',
      phone_numbers: ['+91 98765 43210']
    }, 'gemini');
    const spy = vi.spyOn(ocrService, 'extractCardDetails').mockResolvedValueOnce(frontValidated);

    const req: any = {
      body: {
        imageBase64: VALID_PNG_BASE64,
        mimeType: 'image/png'
      }
    };
    const res = mockRes();
    await customerController.scanCardOcr(req, res);

    expect(res.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.body.success).toBe(true);
    expect(res.body.data.customerName).toBe('Ananya Sharma');
    expect(res.body.data.sidesProcessed).toEqual(['front']);
    expect(res.body.data.partialFailure).toBe(false);
  });

  it('6. Two-sided OCR API: combines Front + Back in one request and handles recoverable one-side validation failure', async () => {
    const frontValidated = validateExtractedCardData({
      person_name: 'Karthik M',
      company_name: 'GreenGrid Energy'
    }, 'gemini');
    const backValidated = validateExtractedCardData({
      phone_numbers: ['+91 99400 22334'],
      emails: ['karthik@greengrid.in'],
      address: 'Guindy, Chennai 600032'
    }, 'gemini');

    vi.spyOn(ocrService, 'extractCardDetails')
      .mockResolvedValueOnce(frontValidated)
      .mockResolvedValueOnce(backValidated);

    const bothReq: any = {
      body: {
        imageBase64: VALID_PNG_BASE64,
        mimeType: 'image/png',
        backImageBase64: VALID_PNG_BASE64,
        backMimeType: 'image/png'
      }
    };
    const bothRes = mockRes();
    await customerController.scanCardOcr(bothReq, bothRes);

    expect(bothRes.statusCode).toBe(200);
    expect(bothRes.body.data.customerName).toBe('Karthik M');
    expect(bothRes.body.data.contactNumber).toBe('+91 99400 22334');
    expect(bothRes.body.data.email).toBe('karthik@greengrid.in');
    expect(bothRes.body.data.sidesProcessed).toEqual(['front', 'back']);

    // Now test one-side validation failure: Front valid, Back corrupt signature -> preserves Front with partialFailure=true
    vi.spyOn(ocrService, 'extractCardDetails').mockResolvedValueOnce(frontValidated);
    const partialReq: any = {
      body: {
        imageBase64: VALID_PNG_BASE64,
        mimeType: 'image/png',
        backImageBase64: INVALID_IMAGE_BASE64,
        backMimeType: 'image/png'
      }
    };
    const partialRes = mockRes();
    await customerController.scanCardOcr(partialReq, partialRes);

    expect(partialRes.statusCode).toBe(200);
    expect(partialRes.body.data.partialFailure).toBe(true);
    expect(partialRes.body.data.customerName).toBe('Karthik M');
    expect(partialRes.body.data.sidesProcessed).toEqual(['front']);
    expect(partialRes.body.data.sideResults.front.status).toBe('success');
    expect(partialRes.body.data.sideResults.back.status).toBe('failed');
    expect(partialRes.body.data.sideResults.back.errorCode).toBe('INVALID_IMAGE_SIGNATURE');
  });

  it('7. Rejects invalid single-image uploads and enforces 5MB schema limit on both front and back', () => {
    expect(ocrScanSchema.safeParse({}).success).toBe(false);
    expect(ocrScanSchema.safeParse({
      imageBase64: VALID_PNG_BASE64,
      mimeType: 'image/png',
      backImageBase64: 'x'.repeat(7_000_001),
      backMimeType: 'image/png'
    }).success).toBe(false);
  });

  it('8. Repeated Save with same scanIdempotencyKey produces ONE contact and persists front+back URLs & additional details', async () => {
    const key = `scan-test-${Date.now()}`;
    const payload = {
      customerName: 'Deepak Natarajan',
      companyName: 'Helios Engineering Pvt Ltd',
      designation: 'Director',
      contactNumber: '+91 98401 77889',
      alternateContactNumber: '044-24567890',
      email: 'deepak@helios.in',
      website: 'www.helios.in',
      address: 'Guindy, Chennai 600032',
      visitingCardUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
      visitingCardBackUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
      additionalContactDetails: {
        extraPhones: ['+91 98401 99000'],
        extraEmails: ['info@helios.in'],
        additionalAddresses: ['Branch: Coimbatore 641001'],
        cardSidesCaptured: ['front', 'back']
      },
      scanIdempotencyKey: key,
      consentStatus: 'Unknown' as const
    };

    expect(saveCustomerSchema.safeParse(payload).success).toBe(true);

    const user = {
      id: '00000000-0000-4000-8000-000000000077',
      name: 'Field Officer',
      company_id: 'company-two-side-test'
    };

    const res1 = mockRes();
    await customerController.saveCustomer({ body: payload, user } as any, res1);
    expect(res1.statusCode).toBe(201);
    expect(res1.body.data.visitingCardUrl).toBe(payload.visitingCardUrl);
    expect(res1.body.data.visitingCardBackUrl).toBe(payload.visitingCardBackUrl);
    expect(res1.body.data.additionalContactDetails.extraEmails).toEqual(['info@helios.in']);

    // Second save tap with same scanIdempotencyKey -> returns exact same contact (200 alreadySaved: true), no duplicate!
    const res2 = mockRes();
    await customerController.saveCustomer({ body: payload, user } as any, res2);
    expect(res2.statusCode).toBe(200);
    expect(res2.body.alreadySaved).toBe(true);
    expect(res2.body.data.id).toBe(res1.body.data.id);
    expect(res2.body.data.customerId).toBe(res1.body.data.customerId);

    // Reopen saved contact -> shows combined details and both front & back card images
    const reopened = await customerRepository.getCustomerById(res1.body.data.id, 'company-two-side-test');
    expect(reopened).not.toBeNull();
    expect(reopened?.visitingCardUrl).toBe(payload.visitingCardUrl);
    expect(reopened?.visitingCardBackUrl).toBe(payload.visitingCardBackUrl);
    expect(reopened?.additionalContactDetails?.extraPhones).toEqual(['+91 98401 99000']);
  });
});
