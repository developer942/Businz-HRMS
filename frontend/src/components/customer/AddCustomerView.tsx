import React, { useState, useRef } from 'react';
import {
  CardFieldConflict,
  CardSide,
  CustomerContact,
  ExtractedCardDetails,
  WhatsAppConsentStatus,
  FieldVerificationStatus
} from '../../types/customer';
import { customerService } from '../../services/customerService';
import { exportCustomersToCsv, exportCustomersToExcel } from '../../utils/customerExport';
import { prepareImageForOcr, analyzeImageQuality, ImageQualityReport } from '../../utils/cardImageProcessor';
import {
  augmentConflictsWithManualEdits,
  canonicalPhoneKey,
  mergeTwoSidedCardResults
} from '../../utils/cardMergeEngine';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { useHRMS } from '../../context/HRMSContext';
import { VisitingCardScannerModal, ScanResult } from './VisitingCardScannerModal';
import {
  CustomerContactErrors,
  CustomerContactValues,
  CustomerField,
  normalizePhoneNumber,
  normalizeWebsite,
  validateCustomerContact,
  validateCustomerField
} from '../../utils/customerContactValidation';
import {
  Camera,
  Upload,
  FileText,
  Check,
  RotateCcw,
  RotateCw,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  User,
  Building,
  Briefcase,
  Phone,
  Mail,
  MapPin,
  Globe,
  ZoomIn,
  Crop,
  FileSpreadsheet,
  X,
  Plus,
  Trash2,
  Sparkles
} from 'lucide-react';

const generateScanSessionKey = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `scan-${crypto.randomUUID()}`;
  }
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const FieldBadge: React.FC<{
  status?: FieldVerificationStatus;
  evidence?: string;
  reviewReason?: string;
}> = ({ status, evidence, reviewReason }) => {
  if (!status) return null;
  if (status === 'not_found') {
    return (
      <span
        title="Not detected on visiting card"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '3px',
          fontSize: '0.68rem',
          fontWeight: 600,
          color: '#64748B',
          backgroundColor: '#F1F5F9',
          padding: '2px 8px',
          borderRadius: '9999px',
          marginLeft: '8px'
        }}
      >
        Not Found
      </span>
    );
  }

  if (status === 'valid') {
    return (
      <span
        title={evidence ? `Verified against card text: "${evidence}"` : 'Verified valid format'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '3px',
          fontSize: '0.68rem',
          fontWeight: 600,
          color: '#15803D',
          backgroundColor: '#DCFCE7',
          padding: '2px 8px',
          borderRadius: '9999px',
          marginLeft: '8px'
        }}
      >
        <Check size={10} strokeWidth={3} /> Valid
      </span>
    );
  }

  return (
    <span
      title={reviewReason || (evidence ? `Card evidence: "${evidence}"` : 'Requires manual review')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '3px',
        fontSize: '0.68rem',
        fontWeight: 600,
        color: '#B45309',
        backgroundColor: '#FEF3C7',
        padding: '2px 8px',
        borderRadius: '9999px',
        marginLeft: '8px'
      }}
    >
      <AlertTriangle size={10} strokeWidth={2.5} /> Needs Review
    </span>
  );
};

interface AddCustomerViewProps {
  onCustomerSaved?: (customer: CustomerContact) => void;
  onNavigateToRecords?: () => void;
}

export const AddCustomerView: React.FC<AddCustomerViewProps> = ({
  onCustomerSaved,
  onNavigateToRecords
}) => {
  const { currentUser } = useHRMS();

  // Mode Selection: 'camera' | 'upload' | 'manual'
  const [, setCaptureMode] = useState<'camera' | 'upload' | 'manual'>('camera');

  // Visiting Card Front & Back Image state
  const [originalImageBase64, setOriginalImageBase64] = useState<string | null>(null);
  const [cardImageBase64, setCardImageBase64] = useState<string | null>(null);
  const [cardMimeType, setCardMimeType] = useState<string>('image/jpeg');

  const [backOriginalImageBase64, setBackOriginalImageBase64] = useState<string | null>(null);
  const [backCardImageBase64, setBackCardImageBase64] = useState<string | null>(null);
  const [backCardMimeType, setBackCardMimeType] = useState<string>('image/jpeg');

  const [previewTab, setPreviewTab] = useState<'cropped' | 'original'>('cropped');
  const [isScannerModalOpen, setIsScannerModalOpen] = useState<boolean>(false);
  const [scannerTargetSide, setScannerTargetSide] = useState<CardSide>('front');
  const [scannerInitialTab, setScannerInitialTab] = useState<'camera' | 'upload'>('camera');
  const [scannerInitialStep, setScannerInitialStep] = useState<'capture' | 'crop'>('capture');
  const [, setQualityReport] = useState<ImageQualityReport | null>(null);
  const [zoomedSide, setZoomedSide] = useState<CardSide | null>(null);

  const [ocrLoading, setOcrLoading] = useState<boolean>(false);
  const [retryingSide, setRetryingSide] = useState<CardSide | null>(null);
  const [ocrSuccess, setOcrSuccess] = useState<boolean>(false);
  const [ocrDetails, setOcrDetails] = useState<ExtractedCardDetails | null>(null);
  const [needsExtraction, setNeedsExtraction] = useState<boolean>(false);
  const [sideErrors, setSideErrors] = useState<{ front?: string; back?: string }>({});
  const [continuedSideOnly, setContinuedSideOnly] = useState<CardSide | null>(null);
  const [activeConflicts, setActiveConflicts] = useState<CardFieldConflict[]>([]);
  const [additionalAddresses, setAdditionalAddresses] = useState<string[]>([]);

  const pageFileInputRef = useRef<HTMLInputElement>(null);
  const backFileInputRef = useRef<HTMLInputElement>(null);
  const frontExtractedRef = useRef<ExtractedCardDetails | null>(null);
  const backExtractedRef = useRef<ExtractedCardDetails | null>(null);
  const ocrAbortControllerRef = useRef<AbortController | null>(null);
  const scanSessionKeyRef = useRef<string>(generateScanSessionKey());
  const savingRef = useRef<boolean>(false);

  // Form Fields
  const customerId = 'Assigned when saved';
  const [customerName, setCustomerName] = useState<string>('');
  const [companyName, setCompanyName] = useState<string>('');
  const [designation, setDesignation] = useState<string>('');
  const [contactNumber, setContactNumber] = useState<string>('');
  const [alternateContactNumber, setAlternateContactNumber] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [website, setWebsite] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  // WhatsApp Consent (Defaults to 'Opted In' so scanned contacts can receive WhatsApp messages)
  const [consentStatus, setConsentStatus] = useState<WhatsAppConsentStatus>('Opted In');
  const [consentSource] = useState<string>('Visiting Card Submission');
  const [consentPurpose] = useState<string>('Business Communications & Product Updates');

  // Duplicate Warning Modal state
  const [duplicateWarning, setDuplicateWarning] = useState<CustomerContact | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<CustomerContact | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<CustomerContactErrors>({});
  const [touchedFields, setTouchedFields] = useState<Partial<Record<CustomerField, boolean>>>({});
  const customerNameRef = useRef<HTMLInputElement>(null);
  const companyNameRef = useRef<HTMLInputElement>(null);
  const designationRef = useRef<HTMLInputElement>(null);
  const contactNumberRef = useRef<HTMLInputElement>(null);
  const alternateContactNumberRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const websiteRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLTextAreaElement>(null);
  const ocrRequestIdRef = useRef(0);
  const userEditedFieldsRef = useRef<Set<CustomerField>>(new Set());
  const editVersionsRef = useRef<Record<CustomerField, number>>({
    customerName: 0,
    companyName: 0,
    designation: 0,
    contactNumber: 0,
    alternateContactNumber: 0,
    email: 0,
    website: 0,
    address: 0,
    notes: 0
  });

  const currentValues = (): CustomerContactValues => ({
    customerName,
    companyName,
    designation,
    contactNumber,
    alternateContactNumber,
    email,
    website,
    address,
    notes
  });

  const updateField = (field: CustomerField, value: string, setter: React.Dispatch<React.SetStateAction<string>>) => {
    userEditedFieldsRef.current.add(field);
    editVersionsRef.current[field] += 1;
    setter(value);
    if (touchedFields[field]) {
      setFieldErrors(previous => ({ ...previous, [field]: validateCustomerField(field, value) }));
    }
  };

  const validateOnBlur = (field: CustomerField, value: string) => {
    setTouchedFields(previous => ({ ...previous, [field]: true }));
    setFieldErrors(previous => ({ ...previous, [field]: validateCustomerField(field, value) }));
  };

  const getConflictForField = (field: CardFieldConflict['field']): CardFieldConflict | undefined =>
    activeConflicts.find(c => c.field === field);

  const badgeStatus = (field: CustomerField, value: string, ocrStatus?: FieldVerificationStatus): FieldVerificationStatus | undefined => {
    if (activeConflicts.some(c => c.field === field)) return 'needs_review';
    if (!ocrDetails) return undefined;
    if (editVersionsRef.current[field] > 0) {
      if (!value.trim()) return 'not_found';
      return validateCustomerField(field, value) ? 'needs_review' : 'valid';
    }
    return ocrStatus;
  };

  const cancelInFlightOcr = () => {
    ocrRequestIdRef.current += 1;
    if (ocrAbortControllerRef.current) {
      ocrAbortControllerRef.current.abort();
      ocrAbortControllerRef.current = null;
    }
    setOcrLoading(false);
    setRetryingSide(null);
  };

  const applyMergedExtraction = (
    extracted: ExtractedCardDetails,
    startingVersions: Record<CustomerField, number>,
    options: { clearUneditedMissing?: boolean } = {}
  ) => {
    setOcrDetails(extracted);
    setAdditionalAddresses(extracted.additionalAddresses || []);

    const nextSideErrors: { front?: string; back?: string } = {};
    if (extracted.sideResults?.front?.status === 'failed') {
      nextSideErrors.front = extracted.sideResults.front.error || 'Card Front extraction failed.';
    } else if (extracted.sideResults?.front?.status === 'success' && extracted.sideResults.front.extracted) {
      frontExtractedRef.current = extracted.sideResults.front.extracted;
    }
    if (extracted.sideResults?.back?.status === 'failed') {
      nextSideErrors.back = extracted.sideResults.back.error || 'Card Back extraction failed.';
    } else if (extracted.sideResults?.back?.status === 'success' && extracted.sideResults.back.extracted) {
      backExtractedRef.current = extracted.sideResults.back.extracted;
    }
    setSideErrors(nextSideErrors);
    setContinuedSideOnly(null);

    const anySucceeded = Boolean(
      (extracted.sidesProcessed && extracted.sidesProcessed.length > 0) ||
      extracted.customerName ||
      extracted.companyName ||
      extracted.contactNumber ||
      extracted.email
    );
    setOcrSuccess(anySucceeded);
    setNeedsExtraction(false);

    const conflicts = augmentConflictsWithManualEdits(
      {
        customerName,
        companyName,
        designation,
        website,
        address
      },
      userEditedFieldsRef.current,
      extracted
    );
    setActiveConflicts(conflicts);

    const applyOcrValue = (
      field: CustomerField,
      value: string | null | undefined,
      setter: React.Dispatch<React.SetStateAction<string>>
    ) => {
      const canOverwrite =
        !userEditedFieldsRef.current.has(field) &&
        editVersionsRef.current[field] === startingVersions[field];
      if (!canOverwrite) return;
      if (value && value.trim()) {
        setter(value);
      } else if (options.clearUneditedMissing) {
        setter('');
      }
    };

    const person = extracted.person_name || extracted.customerName;
    applyOcrValue('customerName', person, setCustomerName);

    const comp = extracted.company_name || extracted.companyName;
    applyOcrValue('companyName', comp, setCompanyName);

    applyOcrValue('designation', extracted.designation, setDesignation);

    const primaryPhone =
      (extracted.phone_numbers && extracted.phone_numbers[0]) || extracted.contactNumber || '';
    const altPhone =
      (extracted.phone_numbers && extracted.phone_numbers[1]) || extracted.alternateContactNumber || '';
    applyOcrValue('contactNumber', primaryPhone, setContactNumber);
    applyOcrValue('alternateContactNumber', altPhone, setAlternateContactNumber);

    const primaryEmail = (extracted.emails && extracted.emails[0]) || extracted.email || '';
    applyOcrValue('email', primaryEmail, setEmail);

    applyOcrValue('address', extracted.address, setAddress);
    applyOcrValue('website', extracted.website, setWebsite);
    if (!extracted.partialFailure) {
      applyOcrValue('notes', extracted.notes, setNotes);
    }
  };

  // Interactive image rotation in high resolution (side-isolated; preserves the other side)
  const handleRotateImage = async (side: CardSide, degrees: number) => {
    const targetSrc = side === 'front' ? cardImageBase64 : backCardImageBase64;
    if (!targetSrc) return;
    cancelInFlightOcr();
    try {
      const img = new Image();
      img.src = targetSrc;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
      });

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const isRotated90or270 = Math.abs(degrees) === 90 || Math.abs(degrees) === 270;
      canvas.width = isRotated90or270 ? img.naturalHeight : img.naturalWidth;
      canvas.height = isRotated90or270 ? img.naturalWidth : img.naturalHeight;

      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((degrees * Math.PI) / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);

      const rotatedDataUrl = canvas.toDataURL('image/jpeg', 0.95);
      if (side === 'front') {
        setCardImageBase64(rotatedDataUrl);
        setCardMimeType('image/jpeg');
        frontExtractedRef.current = null;
      } else {
        setBackCardImageBase64(rotatedDataUrl);
        setBackCardMimeType('image/jpeg');
        backExtractedRef.current = null;
      }
      setSideErrors(prev => ({ ...prev, [side]: undefined }));
      setNeedsExtraction(true);
    } catch (err) {
      console.warn('Image rotation error:', err);
    }
  };

  // Direct File Upload Handler (Front or Back, preserving the opposite side)
  const handleSideFileUpload = (side: CardSide, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.match(/^image\/(jpeg|jpg|png|webp)$/i)) {
      const msg = `Card ${side === 'front' ? 'Front' : 'Back'}: Please upload a valid image file (JPG, PNG, or WEBP).`;
      setSideErrors(prev => ({ ...prev, [side]: msg }));
      setErrorMessage(msg);
      e.target.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      const msg = `Card ${side === 'front' ? 'Front' : 'Back'} exceeds the 5 MB limit. Please choose a smaller image.`;
      setSideErrors(prev => ({ ...prev, [side]: msg }));
      setErrorMessage(msg);
      e.target.value = '';
      return;
    }

    cancelInFlightOcr();
    setErrorMessage(null);

    const reader = new FileReader();
    reader.onload = async () => {
      const raw = reader.result as string;
      let finalDataUrl = raw;
      let finalMime = file.type || 'image/jpeg';
      try {
        const prepared = await prepareImageForOcr(raw);
        const report = analyzeImageQuality(prepared.canvas);
        finalDataUrl = prepared.dataUrl;
        finalMime = 'image/jpeg';
        setQualityReport(report);
      } catch {
        // Fallback to original file if canvas decode fails
      }

      if (side === 'front') {
        setCardImageBase64(finalDataUrl);
        setOriginalImageBase64(finalDataUrl);
        setCardMimeType(finalMime);
        frontExtractedRef.current = null;
      } else {
        setBackCardImageBase64(finalDataUrl);
        setBackOriginalImageBase64(finalDataUrl);
        setBackCardMimeType(finalMime);
        backExtractedRef.current = null;
      }
      setPreviewTab('cropped');
      setSideErrors(prev => ({ ...prev, [side]: undefined }));
      setContinuedSideOnly(null);
      setNeedsExtraction(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleOpenScanner = (
    side: CardSide = 'front',
    tab: 'camera' | 'upload' = 'camera',
    step: 'capture' | 'crop' = 'capture'
  ) => {
    setScannerTargetSide(side);
    setScannerInitialTab(tab);
    setScannerInitialStep(step);
    setIsScannerModalOpen(true);
  };

  const handleScanComplete = (result: ScanResult) => {
    cancelInFlightOcr();
    setErrorMessage(null);
    if (scannerTargetSide === 'front') {
      setOriginalImageBase64(result.originalImageBase64);
      setCardImageBase64(result.croppedImageBase64);
      setCardMimeType(result.mimeType);
      frontExtractedRef.current = null;
    } else {
      setBackOriginalImageBase64(result.originalImageBase64);
      setBackCardImageBase64(result.croppedImageBase64);
      setBackCardMimeType(result.mimeType);
      backExtractedRef.current = null;
    }
    setQualityReport(result.qualityReport);
    setPreviewTab('cropped');
    setSideErrors(prev => ({ ...prev, [scannerTargetSide]: undefined }));
    setContinuedSideOnly(null);
    setNeedsExtraction(true);
  };

  // Main Action: Extract Contact Details from Front (and optional Back together)
  const handleExtractDetails = async () => {
    if (!cardImageBase64 && !backCardImageBase64) return;
    cancelInFlightOcr();
    const requestId = ++ocrRequestIdRef.current;
    const controller = new AbortController();
    ocrAbortControllerRef.current = controller;
    const startingVersions = { ...editVersionsRef.current };

    setOcrLoading(true);
    setRetryingSide(null);
    setOcrSuccess(false);
    setErrorMessage(null);
    setSideErrors({});
    setContinuedSideOnly(null);

    try {
      const extracted = await customerService.scanCardOcr(
        cardImageBase64 || '',
        cardMimeType,
        {
          backImageBase64: backCardImageBase64 || undefined,
          backMimeType: backCardMimeType,
          side: cardImageBase64 && backCardImageBase64 ? 'both' : (cardImageBase64 ? 'front' : 'back'),
          signal: controller.signal
        }
      );
      if (requestId !== ocrRequestIdRef.current) return;
      applyMergedExtraction(extracted, startingVersions, { clearUneditedMissing: false });
    } catch (err: any) {
      if (requestId !== ocrRequestIdRef.current || err?.name === 'AbortError') return;
      const msg = err?.message || 'Auto-extraction failed';
      setErrorMessage(`OCR Notice: ${msg}. You can retry or enter fields manually.`);
      setSideErrors({
        ...(cardImageBase64 ? { front: msg } : {}),
        ...(backCardImageBase64 ? { back: msg } : {})
      });
    } finally {
      if (requestId === ocrRequestIdRef.current) {
        setOcrLoading(false);
        ocrAbortControllerRef.current = null;
      }
    }
  };

  // Recoverable Failure Action: Retry ONLY the failed side while preserving the successful side
  const handleRetryFailedSide = async (side: CardSide) => {
    const img = side === 'front' ? cardImageBase64 : backCardImageBase64;
    const mime = side === 'front' ? cardMimeType : backCardMimeType;
    if (!img) return;

    cancelInFlightOcr();
    const requestId = ++ocrRequestIdRef.current;
    const controller = new AbortController();
    ocrAbortControllerRef.current = controller;
    const startingVersions = { ...editVersionsRef.current };

    setOcrLoading(true);
    setRetryingSide(side);
    setErrorMessage(null);

    try {
      const singleSideRes = await customerService.scanCardOcr(
        side === 'front' ? img : '',
        side === 'front' ? mime : 'image/jpeg',
        {
          backImageBase64: side === 'back' ? img : undefined,
          backMimeType: side === 'back' ? mime : 'image/jpeg',
          side,
          signal: controller.signal
        }
      );
      if (requestId !== ocrRequestIdRef.current) return;

      const sideOutcome = singleSideRes.sideResults?.[side];
      const sideSucceeded = sideOutcome ? sideOutcome.status === 'success' : Boolean(
        singleSideRes.customerName || singleSideRes.companyName || singleSideRes.contactNumber || singleSideRes.email || singleSideRes.address || singleSideRes.raw_text
      );
      const sideExtracted = sideOutcome?.extracted || (sideSucceeded ? singleSideRes : null);
      const sideErr = sideSucceeded ? undefined : (sideOutcome?.error || `Card ${side === 'front' ? 'Front' : 'Back'} retry failed.`);

      if (side === 'front') {
        frontExtractedRef.current = sideExtracted;
      } else {
        backExtractedRef.current = sideExtracted;
      }

      const merged = mergeTwoSidedCardResults(
        frontExtractedRef.current,
        backExtractedRef.current,
        {
          frontAttempted: Boolean(cardImageBase64),
          backAttempted: Boolean(backCardImageBase64),
          frontError: side === 'front' ? sideErr : sideErrors.front,
          backError: side === 'back' ? sideErr : sideErrors.back
        }
      );

      applyMergedExtraction(merged, startingVersions, { clearUneditedMissing: false });
    } catch (err: any) {
      if (requestId !== ocrRequestIdRef.current || err?.name === 'AbortError') return;
      const errMsg = err?.message || `Card ${side === 'front' ? 'Front' : 'Back'} extraction failed.`;
      setSideErrors(prev => ({ ...prev, [side]: errMsg }));
    } finally {
      if (requestId === ocrRequestIdRef.current) {
        setOcrLoading(false);
        setRetryingSide(null);
        ocrAbortControllerRef.current = null;
      }
    }
  };

  // Remove optional Back side while preserving Front image & manual edits
  const handleRemoveBack = () => {
    cancelInFlightOcr();
    setBackCardImageBase64(null);
    setBackOriginalImageBase64(null);
    setBackCardMimeType('image/jpeg');
    backExtractedRef.current = null;
    setSideErrors(prev => ({ ...prev, back: undefined }));
    setContinuedSideOnly(null);
    if (zoomedSide === 'back') setZoomedSide(null);

    if (frontExtractedRef.current) {
      const frontOnly = mergeTwoSidedCardResults(frontExtractedRef.current, null, {
        frontAttempted: true,
        backAttempted: false
      });
      applyMergedExtraction(frontOnly, { ...editVersionsRef.current }, { clearUneditedMissing: true });
    } else if (cardImageBase64) {
      setOcrDetails(null);
      setOcrSuccess(false);
      setActiveConflicts([]);
      setAdditionalAddresses([]);
      setNeedsExtraction(true);
    }
  };

  // Resolve a Front vs Back (or Manual vs Card) field conflict cleanly
  const handleResolveConflict = (
    conflict: CardFieldConflict,
    chosenValue: string,
    choiceKind: 'front' | 'back' | 'manual' | 'combined'
  ) => {
    const setters: Record<CardFieldConflict['field'], React.Dispatch<React.SetStateAction<string>>> = {
      customerName: setCustomerName,
      companyName: setCompanyName,
      designation: setDesignation,
      website: setWebsite,
      address: setAddress
    };
    updateField(conflict.field, chosenValue, setters[conflict.field]);

    if (conflict.field === 'address') {
      if (choiceKind === 'combined') {
        setAdditionalAddresses([]);
      } else if (choiceKind === 'front' && conflict.backValue) {
        setAdditionalAddresses([conflict.backValue]);
      } else if (choiceKind === 'back' && conflict.frontValue) {
        setAdditionalAddresses([conflict.frontValue]);
      }
    }

    setActiveConflicts(prev => prev.filter(c => c.field !== conflict.field));
  };

  const handleRetake = () => {
    cancelInFlightOcr();
    handleOpenScanner('front', 'camera', 'capture');
  };

  // Save Customer Flow (Single Contact, Idempotent against repeated taps/retries)
  const handleSubmit = async (bypassDuplicate = false) => {
    if (saving || savingRef.current) return;
    setErrorMessage(null);
    const values = currentValues();
    const errors = validateCustomerContact(values);
    const allTouched = Object.keys(values).reduce<Partial<Record<CustomerField, boolean>>>((result, field) => {
      result[field as CustomerField] = true;
      return result;
    }, {});
    setTouchedFields(allTouched);
    setFieldErrors(errors);
    const firstInvalid = (Object.keys(values) as CustomerField[]).find(field => errors[field]);
    if (firstInvalid) {
      const refs: Partial<Record<CustomerField, React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>>> = {
        customerName: customerNameRef,
        companyName: companyNameRef,
        designation: designationRef,
        contactNumber: contactNumberRef,
        alternateContactNumber: alternateContactNumberRef,
        email: emailRef,
        website: websiteRef,
        address: addressRef
      };
      refs[firstInvalid]?.current?.focus();
      setErrorMessage('Please correct the highlighted customer details before saving.');
      return;
    }

    try {
      savingRef.current = true;
      setSaving(true);
      if (!bypassDuplicate) {
        const check = await customerService.checkDuplicate(contactNumber, currentUser?.company_id || 'company-a');
        if (check.isDuplicate && check.existingCustomer) {
          setDuplicateWarning(check.existingCustomer);
          return;
        }
      }
      const normalizedPrimary = normalizePhoneNumber(contactNumber)!;
      const normalizedAlternate = alternateContactNumber.trim() ? normalizePhoneNumber(alternateContactNumber)! : undefined;
      const normalizedWebsite = website.trim() ? normalizeWebsite(website)! : undefined;

      // Preserve any additional valid phones, emails & secondary addresses from two-sided scan
      const usedPhoneKeys = new Set<string>(
        [normalizedPrimary, normalizedAlternate].filter(Boolean).map(p => canonicalPhoneKey(p!))
      );
      const extraPhones = (ocrDetails?.phone_numbers || []).filter(p => {
        const k = canonicalPhoneKey(p);
        return Boolean(k) && !usedPhoneKeys.has(k);
      });
      const primaryEmailLower = email.trim().toLowerCase();
      const extraEmails = (ocrDetails?.emails || []).filter(
        em => em.trim().toLowerCase() && em.trim().toLowerCase() !== primaryEmailLower
      );
      const cardSidesCaptured: CardSide[] = [];
      if (cardImageBase64) cardSidesCaptured.push('front');
      if (backCardImageBase64) cardSidesCaptured.push('back');

      const hasAdditionalDetails =
        extraPhones.length > 0 ||
        extraEmails.length > 0 ||
        additionalAddresses.length > 0 ||
        cardSidesCaptured.length > 0;

      const payload: Partial<CustomerContact> = {
        customerName: customerName.trim(),
        companyName: companyName.trim() || undefined,
        designation: designation.trim() || undefined,
        contactNumber: normalizedPrimary,
        alternateContactNumber: normalizedAlternate,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
        website: normalizedWebsite,
        notes: notes.trim() || undefined,
        visitingCardUrl: cardImageBase64 || undefined,
        visitingCardBackUrl: backCardImageBase64 || undefined,
        additionalContactDetails: hasAdditionalDetails
          ? {
            ...(extraPhones.length > 0 ? { extraPhones } : {}),
            ...(extraEmails.length > 0 ? { extraEmails } : {}),
            ...(additionalAddresses.length > 0 ? { additionalAddresses } : {}),
            ...(cardSidesCaptured.length > 0 ? { cardSidesCaptured } : {})
          }
          : undefined,
        scanIdempotencyKey: scanSessionKeyRef.current,
        consentStatus,
        consentTimestamp: consentStatus === 'Opted In' ? new Date().toISOString() : undefined,
        consentSource: consentStatus === 'Opted In' ? consentSource : undefined,
        consentPurpose: consentStatus === 'Opted In' ? consentPurpose : undefined
      };

      const saved = await customerService.saveCustomer(payload);
      setSavedSuccess(saved);
      onCustomerSaved?.(saved);
      setDuplicateWarning(null);
    } catch (err: any) {
      if (err.existingCustomer) {
        setDuplicateWarning(err.existingCustomer);
      } else {
        setErrorMessage(err.message || 'Failed to save customer record');
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleResetForm = () => {
    cancelInFlightOcr();
    setCustomerName('');
    setCompanyName('');
    setDesignation('');
    setContactNumber('');
    setAlternateContactNumber('');
    setEmail('');
    setAddress('');
    setWebsite('');
    setNotes('');
    setConsentStatus('Opted In');
    setCardImageBase64(null);
    setOriginalImageBase64(null);
    setCardMimeType('image/jpeg');
    setBackCardImageBase64(null);
    setBackOriginalImageBase64(null);
    setBackCardMimeType('image/jpeg');
    frontExtractedRef.current = null;
    backExtractedRef.current = null;
    setOcrDetails(null);
    setOcrSuccess(false);
    setNeedsExtraction(false);
    setSideErrors({});
    setContinuedSideOnly(null);
    setActiveConflicts([]);
    setAdditionalAddresses([]);
    setZoomedSide(null);
    setSavedSuccess(null);
    setDuplicateWarning(null);
    setCaptureMode('camera');
    setFieldErrors({});
    setTouchedFields({});
    scanSessionKeyRef.current = generateScanSessionKey();
    userEditedFieldsRef.current.clear();
    (Object.keys(editVersionsRef.current) as CustomerField[]).forEach(field => {
      editVersionsRef.current[field] = 0;
    });
  };

  const renderConflictChoiceBar = (field: CardFieldConflict['field']) => {
    const conflict = getConflictForField(field);
    if (!conflict) return null;
    const currentVal = currentValues()[field];
    return (
      <div className="customer-conflict-box" data-testid={`conflict-box-${field}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
          <AlertTriangle size={13} />
          <span>{conflict.reason}</span>
        </div>
        <div className="customer-conflict-choices">
          {conflict.manualValue && (
            <button
              type="button"
              className={`customer-conflict-pill ${currentVal === conflict.manualValue ? 'is-selected' : ''}`}
              onClick={() => handleResolveConflict(conflict, conflict.manualValue!, 'manual')}
            >
              Keep My Edit: &ldquo;{conflict.manualValue}&rdquo;
            </button>
          )}
          {conflict.frontValue && (
            <button
              type="button"
              className={`customer-conflict-pill ${currentVal === conflict.frontValue ? 'is-selected' : ''}`}
              onClick={() => handleResolveConflict(conflict, conflict.frontValue, 'front')}
            >
              Front: &ldquo;{conflict.frontValue}&rdquo;
            </button>
          )}
          {conflict.backValue && (
            <button
              type="button"
              className={`customer-conflict-pill ${currentVal === conflict.backValue ? 'is-selected' : ''}`}
              onClick={() => handleResolveConflict(conflict, conflict.backValue, 'back')}
            >
              Back: &ldquo;{conflict.backValue}&rdquo;
            </button>
          )}
          {conflict.combinedValue && (
            <button
              type="button"
              className={`customer-conflict-pill ${currentVal === conflict.combinedValue ? 'is-selected' : ''}`}
              onClick={() => handleResolveConflict(conflict, conflict.combinedValue!, 'combined')}
            >
              Combine Both
            </button>
          )}
        </div>
      </div>
    );
  };

  const hasAnyCardImage = Boolean(cardImageBase64 || backCardImageBase64);

  return (
    <div className="customer-add-view-wrapper">
      {/* Hidden Direct File Inputs for Card Front and Card Back */}
      <input
        ref={pageFileInputRef}
        data-testid="card-front-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={e => handleSideFileUpload('front', e)}
      />
      <input
        ref={backFileInputRef}
        data-testid="card-back-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={e => handleSideFileUpload('back', e)}
      />

      {/* Success Notification Banner */}
      {savedSuccess && (
        <div
          style={{
            backgroundColor: '#ECFDF5',
            border: '1px solid #A7F3D0',
            borderRadius: '14px',
            padding: '16px 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '14px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '9999px',
                backgroundColor: '#10B981',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}
            >
              <CheckCircle2 size={22} />
            </div>
            <div>
              <div style={{ fontWeight: 700, color: '#065F46', fontSize: '0.96rem' }}>
                Customer Record Saved Successfully
              </div>
              <div style={{ fontSize: '0.82rem', color: '#047857', marginTop: '2px' }}>
                <strong>{savedSuccess.customerName}</strong> ({savedSuccess.customerId}) has been added to the directory.
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => exportCustomersToCsv([savedSuccess], `BUSINZ_Contact_${savedSuccess.customerId || savedSuccess.customerName}`)}
              style={{
                minHeight: '40px',
                padding: '0 13px',
                borderRadius: '10px',
                backgroundColor: '#FFFFFF',
                color: '#0E7490',
                border: '1px solid #BAE6FD',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <FileText size={14} /> Download CSV
            </button>
            <button
              type="button"
              onClick={() => void exportCustomersToExcel([savedSuccess], `BUSINZ_Contact_${savedSuccess.customerId || savedSuccess.customerName}`)}
              style={{
                minHeight: '40px',
                padding: '0 13px',
                borderRadius: '10px',
                backgroundColor: '#FFFFFF',
                color: '#15803D',
                border: '1px solid #BBF7D0',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <FileSpreadsheet size={14} /> Download Excel
            </button>
            <button
              type="button"
              onClick={handleResetForm}
              style={{
                minHeight: '40px',
                padding: '0 14px',
                borderRadius: '10px',
                backgroundColor: '#FFFFFF',
                color: '#065F46',
                border: '1px solid #A7F3D0',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Add Another
            </button>
            <button
              type="button"
              onClick={onNavigateToRecords}
              style={{
                minHeight: '40px',
                padding: '0 16px',
                borderRadius: '10px',
                backgroundColor: '#0E7490',
                color: '#FFFFFF',
                border: 'none',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              View Directory
            </button>
          </div>
        </div>
      )}

      {/* Main Content Layout: Split on Desktop when card is present, Single clean stack on Mobile */}
      <div className={`customer-add-layout ${hasAnyCardImage ? 'has-card' : ''}`}>
        {/* Visiting Card Dual-Side Preview Column (Card Front + Card Back — Optional) */}
        {hasAnyCardImage && (
          <div className="customer-card-preview-panel" data-testid="card-dual-preview-panel">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', gap: '8px' }}>
              <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#1E293B', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <FileText size={15} color="#0E7490" />
                <span>Business Card Images</span>
              </span>
              <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748B' }}>
                {cardImageBase64 && backCardImageBase64 ? 'Front & Back Ready' : 'Front Ready'}
              </span>
            </div>

            <div className="customer-card-sides-grid">
              {/* SLOT 1: CARD FRONT (Required) */}
              <div
                className={`customer-card-side-box ${sideErrors.front ? 'is-failed' : ''}`}
                data-testid="card-front-slot"
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px', gap: '4px' }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#0F172A' }}>
                    Card Front <span style={{ color: '#DC2626' }}>*</span>
                  </span>
                  {cardImageBase64 && (
                    <div style={{ display: 'inline-flex', gap: '4px' }}>
                      <button
                        type="button"
                        onClick={() => handleRotateImage('front', 90)}
                        title="Rotate Front 90°"
                        aria-label="Rotate Card Front"
                        style={{
                          background: '#FFFFFF',
                          border: '1px solid #E2E8F0',
                          borderRadius: '6px',
                          color: '#475569',
                          cursor: 'pointer',
                          padding: '3px 6px',
                          display: 'inline-flex',
                          alignItems: 'center'
                        }}
                      >
                        <RotateCw size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoomedSide('front')}
                        title="Enlarge Card Front"
                        aria-label="Enlarge Card Front"
                        style={{
                          background: '#ECFEFF',
                          border: '1px solid #BAE6FD',
                          borderRadius: '6px',
                          color: '#0E7490',
                          cursor: 'pointer',
                          padding: '3px 6px',
                          display: 'inline-flex',
                          alignItems: 'center'
                        }}
                      >
                        <ZoomIn size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {cardImageBase64 ? (
                  <>
                    <div
                      style={{
                        position: 'relative',
                        borderRadius: '10px',
                        overflow: 'hidden',
                        border: '1px solid #E2E8F0',
                        backgroundColor: '#FFFFFF',
                        minHeight: '112px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      <img
                        src={cardImageBase64}
                        alt="Card Front Preview"
                        data-testid="card-front-preview-img"
                        style={{
                          width: '100%',
                          maxHeight: '150px',
                          objectFit: 'contain',
                          display: 'block',
                          cursor: 'zoom-in'
                        }}
                        onClick={() => setZoomedSide('front')}
                      />
                      <button
                        type="button"
                        onClick={() => handleOpenScanner('front', 'camera', 'crop')}
                        title="Adjust Front Crop"
                        aria-label="Adjust Front Crop"
                        style={{
                          position: 'absolute',
                          right: '6px',
                          bottom: '6px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '9999px',
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #E2E8F0',
                          color: '#0F172A',
                          boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer'
                        }}
                      >
                        <Crop size={12} />
                      </button>
                    </div>

                    <div style={{ marginTop: '8px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                      <button
                        type="button"
                        onClick={() => handleOpenScanner('front', 'camera', 'capture')}
                        data-testid="retake-front-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #CBD5E1',
                          backgroundColor: '#FFFFFF',
                          color: '#334155',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <RefreshCw size={11} /> Retake
                      </button>
                      <button
                        type="button"
                        onClick={() => pageFileInputRef.current?.click()}
                        data-testid="replace-front-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #A5F3FC',
                          backgroundColor: '#ECFEFF',
                          color: '#0E7490',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <Upload size={11} /> Replace
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '12px 4px', textAlign: 'center' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748B' }}>Front side required</span>
                    <button
                      type="button"
                      onClick={() => handleOpenScanner('front', 'camera', 'capture')}
                      style={{
                        minHeight: '32px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#0E7490',
                        color: '#FFFFFF',
                        fontSize: '0.73rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Scan Front
                    </button>
                    <button
                      type="button"
                      onClick={() => pageFileInputRef.current?.click()}
                      style={{
                        minHeight: '32px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        backgroundColor: '#FFFFFF',
                        color: '#334155',
                        fontSize: '0.73rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Upload Front
                    </button>
                  </div>
                )}
              </div>

              {/* SLOT 2: CARD BACK — OPTIONAL */}
              <div
                className={`customer-card-side-box ${!backCardImageBase64 ? 'is-empty-optional' : ''} ${sideErrors.back ? 'is-failed' : ''}`}
                data-testid="card-back-slot"
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px', gap: '4px' }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#334155' }}>
                    Card Back — <span style={{ fontWeight: 500, color: '#64748B' }}>Optional</span>
                  </span>
                  {backCardImageBase64 && (
                    <div style={{ display: 'inline-flex', gap: '4px' }}>
                      <button
                        type="button"
                        onClick={() => handleRotateImage('back', 90)}
                        title="Rotate Back 90°"
                        aria-label="Rotate Card Back"
                        style={{
                          background: '#FFFFFF',
                          border: '1px solid #E2E8F0',
                          borderRadius: '6px',
                          color: '#475569',
                          cursor: 'pointer',
                          padding: '3px 6px',
                          display: 'inline-flex',
                          alignItems: 'center'
                        }}
                      >
                        <RotateCw size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoomedSide('back')}
                        title="Enlarge Card Back"
                        aria-label="Enlarge Card Back"
                        style={{
                          background: '#ECFEFF',
                          border: '1px solid #BAE6FD',
                          borderRadius: '6px',
                          color: '#0E7490',
                          cursor: 'pointer',
                          padding: '3px 6px',
                          display: 'inline-flex',
                          alignItems: 'center'
                        }}
                      >
                        <ZoomIn size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {backCardImageBase64 ? (
                  <>
                    <div
                      style={{
                        position: 'relative',
                        borderRadius: '10px',
                        overflow: 'hidden',
                        border: '1px solid #E2E8F0',
                        backgroundColor: '#FFFFFF',
                        minHeight: '112px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      <img
                        src={backCardImageBase64}
                        alt="Card Back Preview"
                        data-testid="card-back-preview-img"
                        style={{
                          width: '100%',
                          maxHeight: '150px',
                          objectFit: 'contain',
                          display: 'block',
                          cursor: 'zoom-in'
                        }}
                        onClick={() => setZoomedSide('back')}
                      />
                      <button
                        type="button"
                        onClick={() => handleOpenScanner('back', 'camera', 'crop')}
                        title="Adjust Back Crop"
                        aria-label="Adjust Back Crop"
                        style={{
                          position: 'absolute',
                          right: '6px',
                          bottom: '6px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '9999px',
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #E2E8F0',
                          color: '#0F172A',
                          boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer'
                        }}
                      >
                        <Crop size={12} />
                      </button>
                    </div>

                    <div style={{ marginTop: '8px', display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '5px' }}>
                      <button
                        type="button"
                        onClick={() => handleOpenScanner('back', 'camera', 'capture')}
                        data-testid="retake-back-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #CBD5E1',
                          backgroundColor: '#FFFFFF',
                          color: '#334155',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <RefreshCw size={11} /> Retake
                      </button>
                      <button
                        type="button"
                        onClick={() => backFileInputRef.current?.click()}
                        data-testid="replace-back-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #A5F3FC',
                          backgroundColor: '#ECFEFF',
                          color: '#0E7490',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <Upload size={11} /> Replace
                      </button>
                      <button
                        type="button"
                        onClick={handleRemoveBack}
                        data-testid="remove-back-btn"
                        title="Remove Back Side"
                        aria-label="Remove Back Side"
                        style={{
                          minHeight: '32px',
                          width: '32px',
                          borderRadius: '8px',
                          border: '1px solid #FECACA',
                          backgroundColor: '#FEF2F2',
                          color: '#DC2626',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </>
                ) : (
                  <div
                    style={{
                      flex: 1,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      padding: '12px 6px',
                      textAlign: 'center',
                      minHeight: '140px'
                    }}
                  >
                    <div
                      style={{
                        width: '34px',
                        height: '34px',
                        borderRadius: '10px',
                        backgroundColor: '#ECFEFF',
                        color: '#0E7490',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      <Plus size={18} />
                    </div>
                    <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#0F172A' }}>
                      Add Back Side
                    </div>
                    <div style={{ fontSize: '0.68rem', color: '#64748B', lineHeight: 1.35 }}>
                      Skip for single-sided cards, or capture back details.
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', width: '100%', marginTop: '2px' }}>
                      <button
                        type="button"
                        onClick={() => handleOpenScanner('back', 'camera', 'capture')}
                        data-testid="add-back-camera-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #0E7490',
                          backgroundColor: '#FFFFFF',
                          color: '#0E7490',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <Camera size={12} /> Camera
                      </button>
                      <button
                        type="button"
                        onClick={() => backFileInputRef.current?.click()}
                        data-testid="add-back-upload-btn"
                        style={{
                          minHeight: '32px',
                          padding: '0 6px',
                          borderRadius: '8px',
                          border: '1px solid #A5F3FC',
                          backgroundColor: '#ECFEFF',
                          color: '#0E7490',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        <Upload size={12} /> Upload
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Single Primary Action: Extract Contact Details (processes both images when both exist) */}
            <button
              type="button"
              onClick={handleExtractDetails}
              disabled={ocrLoading || !hasAnyCardImage}
              data-testid="extract-contact-details-btn"
              style={{
                marginTop: '12px',
                width: '100%',
                minHeight: '42px',
                padding: '0 14px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: ocrLoading ? '#64748B' : '#0E7490',
                color: '#FFFFFF',
                fontSize: '0.84rem',
                fontWeight: 700,
                cursor: ocrLoading ? 'wait' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px'
              }}
            >
              {ocrLoading ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>
                    {retryingSide
                      ? `Retrying Card ${retryingSide === 'front' ? 'Front' : 'Back'}...`
                      : backCardImageBase64
                        ? 'Extracting Front & Back Details...'
                        : 'Extracting Contact Details...'}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles size={16} />
                  <span>
                    {backCardImageBase64 ? 'Extract Contact Details (Front & Back)' : 'Extract Contact Details'}
                  </span>
                </>
              )}
            </button>

            {needsExtraction && !ocrLoading && (
              <div
                style={{
                  marginTop: '8px',
                  fontSize: '0.74rem',
                  color: '#0E7490',
                  backgroundColor: '#ECFEFF',
                  border: '1px solid #CFFAFE',
                  borderRadius: '8px',
                  padding: '7px 10px',
                  fontWeight: 600
                }}
              >
                {backCardImageBase64
                  ? 'Front & Back images ready. Click "Extract Contact Details" to combine both sides.'
                  : 'Front image ready. Add the Back Side if needed, or click "Extract Contact Details".'}
              </div>
            )}

            {/* Recoverable Partial-Failure Banner (clearly identifies which side failed) */}
            {!ocrLoading && (sideErrors.front || sideErrors.back) && !continuedSideOnly && (
              <div
                data-testid="partial-failure-banner"
                style={{
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#991B1B',
                  fontSize: '0.78rem'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontWeight: 700 }}>
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <div>
                    {sideErrors.back && (
                      <div>Card Back failed: {sideErrors.back}</div>
                    )}
                    {sideErrors.front && (
                      <div>Card Front failed: {sideErrors.front}</div>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                  {sideErrors.back && backCardImageBase64 && (
                    <button
                      type="button"
                      data-testid="retry-back-side-btn"
                      onClick={() => handleRetryFailedSide('back')}
                      style={{
                        minHeight: '32px',
                        padding: '0 10px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#0E7490',
                        color: '#FFFFFF',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Retry Back Side
                    </button>
                  )}
                  {sideErrors.front && cardImageBase64 && (
                    <button
                      type="button"
                      data-testid="retry-front-side-btn"
                      onClick={() => handleRetryFailedSide('front')}
                      style={{
                        minHeight: '32px',
                        padding: '0 10px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#0E7490',
                        color: '#FFFFFF',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Retry Front Side
                    </button>
                  )}
                  {sideErrors.back && !sideErrors.front && ocrSuccess && (
                    <button
                      type="button"
                      data-testid="continue-front-only-btn"
                      onClick={() => setContinuedSideOnly('front')}
                      style={{
                        minHeight: '32px',
                        padding: '0 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        backgroundColor: '#FFFFFF',
                        color: '#334155',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Continue with Front Only
                    </button>
                  )}
                  {sideErrors.front && !sideErrors.back && ocrSuccess && (
                    <button
                      type="button"
                      data-testid="continue-back-only-btn"
                      onClick={() => setContinuedSideOnly('back')}
                      style={{
                        minHeight: '32px',
                        padding: '0 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        backgroundColor: '#FFFFFF',
                        color: '#334155',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Continue with Back Only
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* OCR Extraction Status Banner (Truthful about which side(s) succeeded) */}
            {ocrSuccess && !ocrLoading && (!sideErrors.front && !sideErrors.back || continuedSideOnly) && (
              <div
                data-testid="ocr-status-banner"
                style={{
                  marginTop: '10px',
                  padding: '9px 12px',
                  borderRadius: '10px',
                  backgroundColor: continuedSideOnly ? '#FFFBEB' : '#DCFCE7',
                  border: continuedSideOnly ? '1px solid #FDE68A' : '1px solid #BBF7D0',
                  color: continuedSideOnly ? '#92400E' : '#15803D',
                  fontSize: '0.79rem',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
                <span>
                  {continuedSideOnly === 'front'
                    ? 'Continuing with Card Front details only (Back side unreadable)'
                    : continuedSideOnly === 'back'
                      ? 'Continuing with Card Back details only (Front side unreadable)'
                      : ocrDetails?.sidesProcessed?.includes('front') && ocrDetails?.sidesProcessed?.includes('back')
                        ? 'Combined details extracted from Card Front & Back'
                        : 'Details extracted successfully from Card Front'}
                </span>
              </div>
            )}

            {/* Transcribed Card Text Drawer */}
            {(ocrDetails?.raw_text || (ocrDetails?.visibleTextBlocks && ocrDetails.visibleTextBlocks.length > 0)) && (
              <div style={{ marginTop: '14px', borderTop: '1px solid #E2E8F0', paddingTop: '12px' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748B', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Transcribed Card Text
                </div>
                <div
                  style={{
                    fontSize: '0.74rem',
                    backgroundColor: '#F8FAFC',
                    color: '#334155',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    lineHeight: 1.45,
                    maxHeight: '110px',
                    overflowY: 'auto',
                    whiteSpace: 'pre-line'
                  }}
                >
                  {ocrDetails.raw_text || ocrDetails.visibleTextBlocks?.join(' • ')}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Main Customer Form Surface */}
        <div className="customer-form-surface">
          {/* Top Action Bar: Scan Card & Upload Photo (Matches Screen 2 Reference) */}
          <div className="customer-form-top-bar">
            <div className="customer-form-heading">
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#0F172A', margin: 0 }}>
                {cardImageBase64 ? 'Review & Save Contact' : 'Scan / Add Card'}
              </h3>
              <p style={{ fontSize: '0.8rem', color: '#64748B', margin: '2px 0 0 0' }}>
                {cardImageBase64
                  ? 'Verify extracted details before saving to the directory'
                  : 'Capture a visiting card with AI OCR or enter contact details below'}
              </p>
            </div>

            <div className="customer-scan-upload-actions">
              <button
                type="button"
                onClick={() => handleOpenScanner('front', 'camera', 'capture')}
                className="customer-action-scan-btn"
              >
                <Camera size={16} />
                <span>Scan Card</span>
              </button>

              <button
                type="button"
                onClick={() => pageFileInputRef.current?.click()}
                className="customer-action-upload-btn"
              >
                <Upload size={16} />
                <span>Upload Photo</span>
              </button>
            </div>
          </div>

          {activeConflicts.length > 0 && (
            <div
              data-testid="card-conflicts-summary-banner"
              style={{
                padding: '12px 14px',
                backgroundColor: '#FFFBEB',
                border: '1px solid #FCD34D',
                borderRadius: '10px',
                color: '#92400E',
                fontSize: '0.82rem',
                marginBottom: '16px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontWeight: 600
              }}
            >
              <AlertTriangle size={17} style={{ flexShrink: 0 }} />
              <span>
                {activeConflicts.length} field {activeConflicts.length === 1 ? 'conflict' : 'conflicts'} detected between Card Front and Card Back ({activeConflicts.map(c => c.label).join(', ')}). Review the highlighted options below before saving.
              </span>
            </div>
          )}

          {errorMessage && (
            <div
              style={{
                padding: '12px 14px',
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '10px',
                color: '#DC2626',
                fontSize: '0.84rem',
                marginBottom: '16px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <AlertTriangle size={17} style={{ flexShrink: 0 }} />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Balanced Form Grid: 2 Columns on Desktop, 1 Column on Mobile */}
          <div className="customer-form-grid">
            {/* Customer ID (Auto-generated) */}
            <div className="customer-field-group">
              <label className="customer-field-label" style={{ color: '#64748B' }}>
                Customer ID (Auto-Generated)
              </label>
              <input
                type="text"
                value={customerId}
                disabled
                className="customer-form-input disabled"
              />
            </div>

            {/* Customer Name * */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">
                  Customer Name <span style={{ color: '#DC2626' }}>*</span>
                </label>
                <FieldBadge
                  status={badgeStatus('customerName', customerName, ocrDetails?.fields?.customerName?.status)}
                  evidence={ocrDetails?.fields?.customerName?.evidence}
                  reviewReason={ocrDetails?.fields?.customerName?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <User
                  size={16}
                  color={ocrDetails?.fields?.customerName?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={customerNameRef}
                  type="text"
                  value={customerName}
                  onChange={e => updateField('customerName', e.target.value, setCustomerName)}
                  onBlur={() => validateOnBlur('customerName', customerName)}
                  maxLength={120}
                  aria-invalid={Boolean(fieldErrors.customerName)}
                  placeholder="e.g. Rajesh Kumar"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.customerName
                      ? 'error'
                      : badgeStatus('customerName', customerName, ocrDetails?.fields?.customerName?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.customerName && <div className="customer-field-error">{fieldErrors.customerName}</div>}
              {renderConflictChoiceBar('customerName')}
              {badgeStatus('customerName', customerName, ocrDetails?.fields?.customerName?.status) === 'needs_review' &&
                !getConflictForField('customerName') &&
                ocrDetails?.fields?.customerName?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.customerName?.reviewReason}</span>
                    {ocrDetails?.fields?.customerName?.evidence && !customerName && (
                      <button
                        type="button"
                        onClick={() => updateField('customerName', ocrDetails?.fields?.customerName?.evidence || '', setCustomerName)}
                        style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#0E7490', textDecoration: 'underline', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600 }}
                      >
                        Use &ldquo;{ocrDetails?.fields?.customerName?.evidence}&rdquo;
                      </button>
                    )}
                  </div>
                )}
            </div>

            {/* Company Name */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Company Name</label>
                <FieldBadge
                  status={badgeStatus('companyName', companyName, ocrDetails?.fields?.companyName?.status)}
                  evidence={ocrDetails?.fields?.companyName?.evidence}
                  reviewReason={ocrDetails?.fields?.companyName?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Building
                  size={16}
                  color={ocrDetails?.fields?.companyName?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={companyNameRef}
                  type="text"
                  value={companyName}
                  onChange={e => updateField('companyName', e.target.value, setCompanyName)}
                  onBlur={() => validateOnBlur('companyName', companyName)}
                  maxLength={160}
                  aria-invalid={Boolean(fieldErrors.companyName)}
                  placeholder="e.g. Apex Technologies Ltd"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.companyName
                      ? 'error'
                      : badgeStatus('companyName', companyName, ocrDetails?.fields?.companyName?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.companyName && <div className="customer-field-error">{fieldErrors.companyName}</div>}
              {renderConflictChoiceBar('companyName')}
              {badgeStatus('companyName', companyName, ocrDetails?.fields?.companyName?.status) === 'needs_review' &&
                !getConflictForField('companyName') &&
                ocrDetails?.fields?.companyName?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.companyName?.reviewReason}</span>
                    {ocrDetails?.fields?.companyName?.evidence && !companyName && (
                      <button
                        type="button"
                        onClick={() => updateField('companyName', ocrDetails?.fields?.companyName?.evidence || '', setCompanyName)}
                        style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#0E7490', textDecoration: 'underline', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600 }}
                      >
                        Use &ldquo;{ocrDetails?.fields?.companyName?.evidence}&rdquo;
                      </button>
                    )}
                  </div>
                )}
            </div>

            {/* Designation */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Designation</label>
                <FieldBadge
                  status={badgeStatus('designation', designation, ocrDetails?.fields?.designation?.status)}
                  evidence={ocrDetails?.fields?.designation?.evidence}
                  reviewReason={ocrDetails?.fields?.designation?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Briefcase
                  size={16}
                  color={ocrDetails?.fields?.designation?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={designationRef}
                  type="text"
                  value={designation}
                  onChange={e => updateField('designation', e.target.value, setDesignation)}
                  onBlur={() => validateOnBlur('designation', designation)}
                  maxLength={120}
                  aria-invalid={Boolean(fieldErrors.designation)}
                  placeholder="e.g. Managing Director"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.designation
                      ? 'error'
                      : badgeStatus('designation', designation, ocrDetails?.fields?.designation?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.designation && <div className="customer-field-error">{fieldErrors.designation}</div>}
              {renderConflictChoiceBar('designation')}
            </div>

            {/* Multiple Phone Numbers Detected - Pill Selector */}
            {ocrDetails?.phone_numbers && ocrDetails.phone_numbers.length > 1 && (
              <div
                style={{
                  gridColumn: '1 / -1',
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '12px',
                  padding: '12px 14px'
                }}
              >
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                  Multiple Phone Numbers Detected ({ocrDetails.phone_numbers.length}) — Select Primary WhatsApp Number:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {ocrDetails.phone_numbers.map((ph, idx) => {
                    const isSelected = contactNumber === ph;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          updateField('contactNumber', ph, setContactNumber);
                          const alt = ocrDetails.phone_numbers?.find(p => p !== ph);
                          if (alt) updateField('alternateContactNumber', alt, setAlternateContactNumber);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '6px 12px',
                          borderRadius: '9999px',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          border: isSelected ? '1.5px solid #0E7490' : '1px solid #CBD5E1',
                          backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                          color: isSelected ? '#0E7490' : '#475569'
                        }}
                      >
                        <Phone size={12} />
                        <span>{ph}</span>
                        {isSelected ? (
                          <span style={{ fontSize: '0.65rem', backgroundColor: '#0E7490', color: '#FFFFFF', padding: '1px 6px', borderRadius: '9999px' }}>
                            Primary
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.65rem', color: '#94A3B8' }}>Set Primary</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Contact Number * */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">
                  Contact Number (WhatsApp) <span style={{ color: '#DC2626' }}>*</span>
                </label>
                <FieldBadge
                  status={badgeStatus('contactNumber', contactNumber, ocrDetails?.fields?.contactNumber?.status)}
                  evidence={ocrDetails?.fields?.contactNumber?.evidence}
                  reviewReason={ocrDetails?.fields?.contactNumber?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Phone
                  size={16}
                  color={ocrDetails?.fields?.contactNumber?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={contactNumberRef}
                  type="tel"
                  inputMode="tel"
                  value={contactNumber}
                  onChange={e => updateField('contactNumber', e.target.value, setContactNumber)}
                  onBlur={() => validateOnBlur('contactNumber', contactNumber)}
                  maxLength={40}
                  aria-invalid={Boolean(fieldErrors.contactNumber)}
                  placeholder="e.g. +91 98765 43210"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.contactNumber
                      ? 'error'
                      : badgeStatus('contactNumber', contactNumber, ocrDetails?.fields?.contactNumber?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.contactNumber && <div className="customer-field-error">{fieldErrors.contactNumber}</div>}
              {badgeStatus('contactNumber', contactNumber, ocrDetails?.fields?.contactNumber?.status) === 'needs_review' &&
                ocrDetails?.fields?.contactNumber?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.contactNumber?.reviewReason}</span>
                  </div>
                )}
            </div>

            {/* Alternate Contact Number */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Alternate Contact Number</label>
                <FieldBadge
                  status={badgeStatus('alternateContactNumber', alternateContactNumber, ocrDetails?.fields?.alternateContactNumber?.status)}
                  evidence={ocrDetails?.fields?.alternateContactNumber?.evidence}
                  reviewReason={ocrDetails?.fields?.alternateContactNumber?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Phone size={16} color="#94A3B8" className="customer-input-leading-icon" />
                <input
                  ref={alternateContactNumberRef}
                  type="tel"
                  inputMode="tel"
                  value={alternateContactNumber}
                  onChange={e => updateField('alternateContactNumber', e.target.value, setAlternateContactNumber)}
                  onBlur={() => validateOnBlur('alternateContactNumber', alternateContactNumber)}
                  maxLength={40}
                  aria-invalid={Boolean(fieldErrors.alternateContactNumber)}
                  placeholder="e.g. 044-24567890"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.alternateContactNumber
                      ? 'error'
                      : badgeStatus('alternateContactNumber', alternateContactNumber, ocrDetails?.fields?.alternateContactNumber?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.alternateContactNumber && <div className="customer-field-error">{fieldErrors.alternateContactNumber}</div>}
            </div>

            {/* Multiple Email Addresses Detected - Pill Selector */}
            {ocrDetails?.emails && ocrDetails.emails.length > 1 && (
              <div
                style={{
                  gridColumn: '1 / -1',
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '12px',
                  padding: '12px 14px'
                }}
              >
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                  Multiple Email Addresses Detected ({ocrDetails.emails.length}) — Choose Primary Email:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {ocrDetails.emails.map((em, idx) => {
                    const isSelected = email === em;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => updateField('email', em, setEmail)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '6px 12px',
                          borderRadius: '9999px',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          border: isSelected ? '1.5px solid #0E7490' : '1px solid #CBD5E1',
                          backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                          color: isSelected ? '#0E7490' : '#475569'
                        }}
                      >
                        <Mail size={12} />
                        <span>{em}</span>
                        {isSelected && (
                          <span style={{ fontSize: '0.65rem', backgroundColor: '#0E7490', color: '#FFFFFF', padding: '1px 6px', borderRadius: '9999px' }}>
                            Selected
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Email Address */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Email Address</label>
                <FieldBadge
                  status={badgeStatus('email', email, ocrDetails?.fields?.email?.status)}
                  evidence={ocrDetails?.fields?.email?.evidence}
                  reviewReason={ocrDetails?.fields?.email?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Mail
                  size={16}
                  color={ocrDetails?.fields?.email?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={emailRef}
                  type="email"
                  value={email}
                  onChange={e => updateField('email', e.target.value, setEmail)}
                  onBlur={() => validateOnBlur('email', email)}
                  maxLength={254}
                  aria-invalid={Boolean(fieldErrors.email)}
                  placeholder="e.g. rajesh@apex.com"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.email
                      ? 'error'
                      : badgeStatus('email', email, ocrDetails?.fields?.email?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.email && <div className="customer-field-error">{fieldErrors.email}</div>}
              {badgeStatus('email', email, ocrDetails?.fields?.email?.status) === 'needs_review' &&
                ocrDetails?.fields?.email?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.email?.reviewReason}</span>
                  </div>
                )}
            </div>

            {/* Website */}
            <div className="customer-field-group">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Website</label>
                <FieldBadge
                  status={badgeStatus('website', website, ocrDetails?.fields?.website?.status)}
                  evidence={ocrDetails?.fields?.website?.evidence}
                  reviewReason={ocrDetails?.fields?.website?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap">
                <Globe
                  size={16}
                  color={ocrDetails?.fields?.website?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon"
                />
                <input
                  ref={websiteRef}
                  type="url"
                  inputMode="url"
                  value={website}
                  onChange={e => updateField('website', e.target.value, setWebsite)}
                  onBlur={() => validateOnBlur('website', website)}
                  maxLength={2048}
                  aria-invalid={Boolean(fieldErrors.website)}
                  placeholder="e.g. www.apextechnologies.in"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-input with-icon ${fieldErrors.website
                      ? 'error'
                      : badgeStatus('website', website, ocrDetails?.fields?.website?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.website && <div className="customer-field-error">{fieldErrors.website}</div>}
              {renderConflictChoiceBar('website')}
              {badgeStatus('website', website, ocrDetails?.fields?.website?.status) === 'needs_review' &&
                !getConflictForField('website') &&
                ocrDetails?.fields?.website?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.website?.reviewReason}</span>
                  </div>
                )}
            </div>

            {/* Full Address / Location */}
            <div className="customer-field-group full-span">
              <div className="customer-field-label-row">
                <label className="customer-field-label">Full Address / Location</label>
                <FieldBadge
                  status={badgeStatus('address', address, ocrDetails?.fields?.address?.status)}
                  evidence={ocrDetails?.fields?.address?.evidence}
                  reviewReason={ocrDetails?.fields?.address?.reviewReason}
                />
              </div>
              <div className="customer-input-icon-wrap textarea-wrap">
                <MapPin
                  size={16}
                  color={ocrDetails?.fields?.address?.status === 'needs_review' ? '#F59E0B' : '#94A3B8'}
                  className="customer-input-leading-icon textarea-icon"
                />
                <textarea
                  ref={addressRef}
                  value={address}
                  onChange={e => updateField('address', e.target.value, setAddress)}
                  onBlur={() => validateOnBlur('address', address)}
                  maxLength={1000}
                  aria-invalid={Boolean(fieldErrors.address)}
                  rows={2}
                  placeholder="e.g. Plot No 42, Guindy Industrial Estate, Chennai 600032"
                  style={{ paddingLeft: '46px' }}
                  className={`customer-form-textarea with-icon ${fieldErrors.address
                      ? 'error'
                      : badgeStatus('address', address, ocrDetails?.fields?.address?.status) === 'needs_review'
                        ? 'warning'
                        : ''
                    }`}
                />
              </div>
              {fieldErrors.address && <div className="customer-field-error">{fieldErrors.address}</div>}
              {renderConflictChoiceBar('address')}
              {additionalAddresses.length > 0 && !getConflictForField('address') && (
                <div style={{ marginTop: '6px', fontSize: '0.75rem', color: '#475569', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '6px 10px' }}>
                  <strong>Additional address (saved with contact):</strong> {additionalAddresses.join(' | ')}
                </div>
              )}
              {badgeStatus('address', address, ocrDetails?.fields?.address?.status) === 'needs_review' &&
                !getConflictForField('address') &&
                ocrDetails?.fields?.address?.reviewReason && (
                  <div className="customer-field-review-hint">
                    <AlertTriangle size={12} />
                    <span>{ocrDetails?.fields?.address?.reviewReason}</span>
                  </div>
                )}
            </div>

            {/* Attribution Meta Fields */}
            <div className="customer-field-group">
              <label className="customer-field-label" style={{ color: '#64748B' }}>
                Collected By (Logged-in Employee)
              </label>
              <input
                type="text"
                value={currentUser?.name || 'Field Officer'}
                disabled
                className="customer-form-input disabled"
              />
            </div>

            <div className="customer-field-group">
              <label className="customer-field-label" style={{ color: '#64748B' }}>
                Collection Date
              </label>
              <input
                type="text"
                value={formatDateDDMMYYYY(new Date())}
                disabled
                className="customer-form-input disabled"
              />
            </div>
          </div>

          {/* Bottom Form Actions */}
          <div className="customer-form-actions">
            {cardImageBase64 && (
              <button
                type="button"
                onClick={handleRetake}
                className="customer-form-secondary-btn"
              >
                <RotateCcw size={15} />
                <span>Rescan</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleResetForm}
              className="customer-form-secondary-btn"
            >
              <span>Clear Form</span>
            </button>

            <button
              type="button"
              onClick={() => handleSubmit(false)}
              disabled={saving}
              className="customer-form-save-btn"
            >
              <Check size={17} />
              <span>{saving ? 'Saving...' : 'Save Customer'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Duplicate Customer Warning Dialog Modal */}
      {duplicateWarning && (
        <div
          className="modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 20000,
            padding: '16px'
          }}
        >
          <div
            className="modal-content"
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              width: '100%',
              maxWidth: '500px',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
              border: '1px solid #E7ECF3'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <div
                style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '12px',
                  backgroundColor: '#FEF3C7',
                  color: '#D97706',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <AlertTriangle size={22} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#1E293B' }}>
                  Duplicate Contact Warning
                </h3>
                <p style={{ margin: '2px 0 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                  A customer with this phone number already exists
                </p>
              </div>
            </div>

            <div
              style={{
                padding: '14px 16px',
                backgroundColor: '#F8FAFC',
                borderRadius: '12px',
                border: '1px solid #E2E8F0',
                marginBottom: '20px'
              }}
            >
              <div style={{ fontSize: '0.78rem', color: '#64748B', marginBottom: '4px' }}>Existing Record:</div>
              <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#0F172A' }}>
                {duplicateWarning.customerName}
              </div>
              <div style={{ fontSize: '0.82rem', color: '#0E7490', marginTop: '2px', fontWeight: 600 }}>
                ID: {duplicateWarning.customerId} • Phone: {duplicateWarning.contactNumber}
              </div>
              {duplicateWarning.companyName && (
                <div style={{ fontSize: '0.82rem', color: '#475569', marginTop: '2px' }}>
                  Company: {duplicateWarning.companyName}
                </div>
              )}
              <div style={{ fontSize: '0.74rem', color: '#94A3B8', marginTop: '6px' }}>
                Collected by {duplicateWarning.collectedByName} on{' '}
                {formatDateDDMMYYYY(duplicateWarning.collectedDate) || duplicateWarning.collectedDate}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setDuplicateWarning(null)}
                style={{
                  minHeight: '44px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  flex: '1 1 auto'
                }}
              >
                Cancel &amp; Review
              </button>

              <button
                type="button"
                onClick={() => handleSubmit(true)}
                style={{
                  minHeight: '44px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#0E7490',
                  color: '#FFFFFF',
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  flex: '1 1 auto'
                }}
              >
                Save Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zoom Modal for Visiting Card Preview (Front + Back Switcher) */}
      {zoomedSide && (cardImageBase64 || backCardImageBase64) && (
        <div
          className="modal-overlay"
          onClick={() => setZoomedSide(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 20001,
            padding: '16px'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              position: 'relative',
              maxWidth: '92vw',
              maxHeight: '90vh',
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', marginBottom: '12px', gap: '12px', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, fontSize: '0.92rem', color: '#1E293B' }}>
                {zoomedSide === 'back' ? 'Card Back' : 'Card Front'} — High-Resolution View
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                {cardImageBase64 && backCardImageBase64 && (
                  <div style={{ display: 'inline-flex', borderRadius: '8px', backgroundColor: '#F1F5F9', padding: '3px' }}>
                    <button
                      type="button"
                      onClick={() => setZoomedSide('front')}
                      style={{
                        border: 'none',
                        borderRadius: '6px',
                        padding: '4px 10px',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        backgroundColor: zoomedSide === 'front' ? '#0E7490' : 'transparent',
                        color: zoomedSide === 'front' ? '#FFFFFF' : '#475569'
                      }}
                    >
                      Card Front
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoomedSide('back')}
                      style={{
                        border: 'none',
                        borderRadius: '6px',
                        padding: '4px 10px',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        backgroundColor: zoomedSide === 'back' ? '#0E7490' : 'transparent',
                        color: zoomedSide === 'back' ? '#FFFFFF' : '#475569'
                      }}
                    >
                      Card Back
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setZoomedSide(null)}
                  aria-label="Close zoom preview"
                  style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '8px',
                    background: '#F8FAFC',
                    border: '1px solid #E2E8F0',
                    cursor: 'pointer',
                    color: '#64748B',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <img
              src={
                zoomedSide === 'back'
                  ? (previewTab === 'cropped' ? (backCardImageBase64 || cardImageBase64!) : (backOriginalImageBase64 || backCardImageBase64 || cardImageBase64!))
                  : (previewTab === 'cropped' ? (cardImageBase64 || backCardImageBase64!) : (originalImageBase64 || cardImageBase64 || backCardImageBase64!))
              }
              alt={zoomedSide === 'back' ? 'Card Back Zoomed' : 'Card Front Zoomed'}
              style={{
                maxWidth: '86vw',
                maxHeight: '76vh',
                objectFit: 'contain',
                borderRadius: '8px'
              }}
            />
          </div>
        </div>
      )}

      {/* Full-Screen Apple-Style Visiting Card Scanner Modal */}
      <VisitingCardScannerModal
        isOpen={isScannerModalOpen}
        onClose={() => {
          setIsScannerModalOpen(false);
        }}
        onScanComplete={handleScanComplete}
        initialMode={scannerInitialTab}
        existingImage={
          scannerTargetSide === 'back'
            ? (backOriginalImageBase64 || backCardImageBase64 || undefined)
            : (originalImageBase64 || cardImageBase64 || undefined)
        }
        initialStep={scannerInitialStep}
        sideLabel={scannerTargetSide === 'back' ? 'Card Back' : 'Card Front'}
      />
    </div>
  );
};
