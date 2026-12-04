import React, { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react';
import { Employee } from '../../types/hrms';
import { OfferLetterTemplate } from '../../types/offerLetter';
import { INITIAL_OFFER_LETTER_TEMPLATES, OFFICIAL_CORPORATE_OFFER_TEMPLATE } from '../../data/offerLetterTemplates';
import { useHRMS } from '../../context/HRMSContext';
import { API_BASE_URL } from '../../config/api';
import { generateOfferLetterPdfBase64, downloadOfferLetterPdf, printOfferLetterPdf } from '../../utils/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { formatCurrency, toNum } from '../../utils/numbers';
import { calculateSalaryBreakdown } from '../../services/policyEngine';
import {
  AuthorizedSignatory,
  CompanyFooter,
  CompanyHeader,
  EmployeeDetailsGrid,
  buildCompanyDocumentProfile
} from '../documents/CompanyDocumentParts';
import { 
  X, 
  Download, 
  Copy, 
  Check, 
  FileText, 
  Edit3, 
  Eye, 
  Building2, 
  CheckCircle2, 
  User, 
  Plus, 
  Save, 
  Send,
  Printer,
  Mail,
  Paperclip,
  ExternalLink,
  Search
} from 'lucide-react';

interface OfferLetterModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialEmployee?: Employee | null;
}

const DEFAULT_OFFER_TEMPLATE: OfferLetterTemplate = OFFICIAL_CORPORATE_OFFER_TEMPLATE;


const formatComponentLabel = (key: string) =>
  key
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, char => char.toUpperCase());

const trimImageWhitespace = async (src?: string, maxDim = 1000): Promise<string> => {
  if (!src || !src.trim()) return '';
  const cleanSrc = src.trim();
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;
        if (!naturalW || !naturalH) return resolve(cleanSrc);

        const canvas = document.createElement('canvas');
        canvas.width = naturalW;
        canvas.height = naturalH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(cleanSrc);

        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, naturalW, naturalH);
        const data = imgData.data;

        let minX = naturalW;
        let minY = naturalH;
        let maxX = -1;
        let maxY = -1;

        for (let y = 0; y < naturalH; y++) {
          for (let x = 0; x < naturalW; x++) {
            const idx = (y * naturalW + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const a = data[idx + 3];

            const isTransparent = a < 25;
            const isPureWhite = r > 248 && g > 248 && b > 248 && a > 230;

            if (!isTransparent && !isPureWhite) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxX < minX || maxY < minY) {
          return resolve(cleanSrc);
        }

        const pad = 4;
        const cropX = Math.max(0, minX - pad);
        const cropY = Math.max(0, minY - pad);
        const cropW = Math.min(naturalW - cropX, (maxX - minX + 1) + pad * 2);
        const cropH = Math.min(naturalH - cropY, (maxY - minY + 1) + pad * 2);

        let targetW = cropW;
        let targetH = cropH;
        if (targetW > maxDim || targetH > maxDim) {
          if (targetW > targetH) {
            targetH = Math.round((targetH * maxDim) / targetW);
            targetW = maxDim;
          } else {
            targetW = Math.round((targetW * maxDim) / targetH);
            targetH = maxDim;
          }
        }

        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = targetW;
        cropCanvas.height = targetH;
        const cropCtx = cropCanvas.getContext('2d');
        if (!cropCtx) return resolve(cleanSrc);

        cropCtx.drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, targetW, targetH);
        resolve(cropCanvas.toDataURL('image/png', 0.92));
      } catch {
        resolve(cleanSrc);
      }
    };
    img.onerror = () => resolve(cleanSrc);
    img.src = cleanSrc;
  });
};

export const OfferLetterModal: React.FC<OfferLetterModalProps> = ({
  isOpen,
  onClose,
  initialEmployee
}) => {
  const { employees, updateEmployee, currentUser, businessSettings, companyInfo, companyBranches, payrollSettingsConfig } = useHRMS();
  const documentProfile = useMemo(
    () => buildCompanyDocumentProfile(companyInfo, businessSettings, companyBranches),
    [companyInfo, businessSettings, companyBranches]
  );
  const [trimmedLogo, setTrimmedLogo] = useState<string>(documentProfile.logoUrl || '');

  useEffect(() => {
    if (documentProfile.logoUrl) {
      trimImageWhitespace(documentProfile.logoUrl, 1000).then((res) => {
        setTrimmedLogo(res || documentProfile.logoUrl);
      });
    } else {
      setTrimmedLogo('');
    }
  }, [documentProfile.logoUrl]);

  const activeLogo = trimmedLogo || documentProfile.logoUrl;

  const initialTemplates = useMemo(
    () => INITIAL_OFFER_LETTER_TEMPLATES.length > 0 ? INITIAL_OFFER_LETTER_TEMPLATES : [DEFAULT_OFFER_TEMPLATE],
    []
  );

  // Selected Employee & Searchable Candidate Bar (replaces native dropdown)
  const [selectedEmpId, setSelectedEmpId] = useState<string>(
    initialEmployee?.id || (employees.length > 0 ? employees[0].id : '')
  );
  const [candidateSearch, setCandidateSearch] = useState<string>('');
  const deferredCandidateSearch = useDeferredValue(candidateSearch);
  const [isCandidateDropdownOpen, setIsCandidateDropdownOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const candidateSearchBoxRef = useRef<HTMLDivElement>(null);
  const candidateInputRef = useRef<HTMLInputElement>(null);
  const sendingOfferRef = useRef<boolean>(false);

  // Template List (in-memory only; authoritative templates belong to the backend)
  const [templates, setTemplates] = useState<OfferLetterTemplate[]>(initialTemplates);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(initialTemplates[0].id);
  const [activeMode, setActiveMode] = useState<'preview' | 'email' | 'edit' | 'create_template'>('preview');

  // Editable Letter Content
  const [customizedContent, setCustomizedContent] = useState<string>('');
  const [copiedToast, setCopiedToast] = useState(false);
  const [savedToProfileToast, setSavedToProfileToast] = useState(false);
  const [sendStatus, setSendStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isSendingOffer, setIsSendingOffer] = useState(false);

  // New Template Form state
  const [newTemplateForm, setNewTemplateForm] = useState({
    name: '',
    category: 'Full-Time' as OfferLetterTemplate['category'],
    badgeColor: '#0E7490',
    description: '',
    subject: '',
    content: ''
  });

  // Sync selected employee when prop changes
  useEffect(() => {
    if (initialEmployee) {
      setSelectedEmpId(initialEmployee.id);
    }
  }, [initialEmployee]);

  // Close candidate search popover on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (candidateSearchBoxRef.current && !candidateSearchBoxRef.current.contains(e.target as Node)) {
        setIsCandidateDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isCandidateDropdownOpen) {
          setIsCandidateDropdownOpen(false);
          candidateInputRef.current?.blur();
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isCandidateDropdownOpen, onClose]);

  const filteredCandidates = useMemo(() => {
    const q = deferredCandidateSearch.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(emp => {
      const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim().toLowerCase();
      return (
        fullName.includes(q) ||
        String(emp.employeeId || '').toLowerCase().includes(q) ||
        String(emp.designation || '').toLowerCase().includes(q) ||
        String(emp.department || '').toLowerCase().includes(q) ||
        String(emp.email || '').toLowerCase().includes(q)
      );
    });
  }, [employees, deferredCandidateSearch]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [deferredCandidateSearch, isCandidateDropdownOpen]);

  const handleSelectCandidate = (emp: Employee) => {
    setSelectedEmpId(emp.id);
    setCandidateSearch('');
    setIsCandidateDropdownOpen(false);
    setSendStatus(null);
  };

  const handleCandidateSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isCandidateDropdownOpen) {
        setIsCandidateDropdownOpen(true);
        return;
      }
      setHighlightedIndex(prev => Math.min(prev + 1, Math.max(0, filteredCandidates.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(prev => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && isCandidateDropdownOpen && filteredCandidates.length > 0) {
      e.preventDefault();
      const chosen = filteredCandidates[highlightedIndex] || filteredCandidates[0];
      if (chosen) handleSelectCandidate(chosen);
    }
  };

  const currentEmployee = employees.find(e => e.id === selectedEmpId) || initialEmployee || employees[0];
  const currentTemplate = templates.find(t => t.id === selectedTemplateId) || templates[0];

  const activeEarnings = useMemo(() => {
    return (payrollSettingsConfig?.components || []).filter(c => c.active && c.type === 'EARNING');
  }, [payrollSettingsConfig]);
  const savedBasicPay = toNum(currentEmployee?.salaryDetails?.basicSalary ?? currentEmployee?.basicSalary);
  const savedAllowanceRows = Object.entries(currentEmployee?.allowances || {})
    .map(([key, value]) => ({ label: formatComponentLabel(key), amount: toNum(value), code: key }))
    .filter(row => row.amount > 0);
  const savedMonthlyGross = savedBasicPay + savedAllowanceRows.reduce((sum, row) => sum + row.amount, 0);
  const inferredMonthlyCtc = useMemo(() => {
    const configuredBasic = activeEarnings.find(comp => comp.code.toUpperCase() === 'BASIC');
    if (
      configuredBasic?.calculationMethod === 'PERCENTAGE' &&
      configuredBasic.defaultValue > 0 &&
      savedBasicPay > 0
    ) {
      return Math.round((savedBasicPay * 100) / configuredBasic.defaultValue);
    }
    return savedMonthlyGross > 0 ? savedMonthlyGross : savedBasicPay;
  }, [activeEarnings, savedBasicPay, savedMonthlyGross]);
  const monthlyCtc = toNum(currentEmployee?.salaryDetails?.monthlyCtc) || inferredMonthlyCtc;
  const configuredBreakdown = useMemo(() => {
    return calculateSalaryBreakdown(monthlyCtc, activeEarnings);
  }, [monthlyCtc, activeEarnings]);
  const compensationRows = activeEarnings.length > 0
    ? activeEarnings
        .map(comp => ({
          label: comp.name,
          amount: configuredBreakdown.customComponents[comp.code] || 0
        }))
        .filter(row => row.amount > 0)
    : [
        { label: 'Basic Salary', amount: savedBasicPay },
        ...savedAllowanceRows.map(row => ({ label: row.label, amount: row.amount }))
      ].filter(row => row.amount > 0);
  const basicPay = activeEarnings.length > 0 ? configuredBreakdown.basicSalary : savedBasicPay;
  const monthlyGross = activeEarnings.length > 0 ? configuredBreakdown.grossSalary : savedMonthlyGross;
  const annualCtc = monthlyCtc * 12;

  const candidateFullName = `${currentEmployee?.firstName || ''} ${currentEmployee?.lastName || ''}`.trim();
  const todayStr = formatDateDDMMYYYY(new Date());
  const joiningDateStr = (currentEmployee?.joiningDate ? formatDateDDMMYYYY(currentEmployee.joiningDate) : '') || todayStr;
  const formattedDeadline = formatDateDDMMYYYY(new Date(Date.now() + 7 * 86400000));
  const companyLegal = documentProfile.legalName || documentProfile.companyName || 'Businz Technologies Private Limited';

  const coverEmailBodyText = useMemo(() => {
    return `Dear ${candidateFullName},

We are pleased to welcome you to ${companyLegal}.

Please find attached your Offer Letter for the position of ${currentEmployee?.designation || 'Specialist'}, with a proposed joining date of ${joiningDateStr}.

Kindly review the attached document and confirm your acceptance within ${formattedDeadline}.

For any clarification, please feel free to contact our HR department.

We look forward to welcoming you to our team.

Warm regards,
${documentProfile.authorizedSignatoryName || 'HR Department'}
${documentProfile.authorizedSignatoryDesignation || 'HR Management'}
${companyLegal}
${documentProfile.email || 'developer@businz.com'}
${documentProfile.phone || '+91 9876543210'}`;
  }, [candidateFullName, companyLegal, currentEmployee, joiningDateStr, formattedDeadline, documentProfile]);

  // Replace placeholders helper
  const replacePlaceholders = (text: string) => {
    if (!currentEmployee) return text;

    const values: { [key: string]: string } = {
      '{{candidate_name}}': candidateFullName,
      '{{employee_name}}': candidateFullName,
      '{{employee_full_name}}': candidateFullName,
      '{{employee_salutation}}': 'Mr./Ms.',
      '{{employee_id}}': currentEmployee.employeeId,
      '{{employee_address}}': currentEmployee.address || 'Candidate Residential Address',
      '{{employee_phone}}': currentEmployee.phone || '—',
      '{{employee_email}}': currentEmployee.email || '—',
      '{{designation}}': currentEmployee.designation || 'Specialist',
      '{{department}}': currentEmployee.department || 'Operations',
      '{{joining_date}}': joiningDateStr,
      '{{employment_type}}': currentEmployee.employmentType || 'Full-Time',
      '{{reporting_manager}}': currentEmployee.reportingManagerName || 'Executive Leadership',
      '{{basic_salary}}': formatCurrency(basicPay),
      '{{monthly_salary}}': formatCurrency(monthlyGross || monthlyCtc),
      '{{monthly_gross}}': formatCurrency(monthlyGross),
      '{{annual_ctc}}': formatCurrency(annualCtc),
      '{{total_ctc_monthly}}': formatCurrency(monthlyCtc),
      '{{total_ctc_annual}}': formatCurrency(annualCtc),
      '{{work_location}}': currentEmployee.workLocation || currentEmployee.bankDetails?.branch || 'Head Office',
      '{{company_name}}': documentProfile.companyName,
      '{{company_legal_name}}': companyLegal,
      '{{company_address}}': documentProfile.address,
      '{{company_email}}': documentProfile.email || 'developer@businz.com',
      '{{company_phone}}': documentProfile.phone || '+91 9876543210',
      '{{company_website}}': documentProfile.website || 'https://businz.com',
      '{{offer_letter_number}}': `OL-${new Date().getFullYear()}-${currentEmployee.employeeId || 'EMP'}`,
      '{{offer_date}}': todayStr,
      '{{issue_date}}': todayStr,
      '{{probation_period}}': '3 months',
      '{{working_days}}': '6',
      '{{shift_start_time}}': '09:30 AM',
      '{{shift_end_time}}': '06:30 PM',
      '{{break_duration}}': '1 hour',
      '{{incentive_policy}}': 'applicable company performance incentive policy',
      '{{review_period}}': 'the completion of probation',
      '{{expense_submission_email}}': documentProfile.email || 'expenses@businz.com',
      '{{role_responsibilities}}': 'Core technical, operational, and departmental responsibilities designated by department leadership and reporting manager.',
      '{{notice_period}}': '30 days',
      '{{service_commitment_terms}}': 'Standard service agreement as specified in onboarding guidelines',
      '{{acceptance_deadline}}': formattedDeadline,
      '{{authorized_signatory_name}}': documentProfile.authorizedSignatoryName || 'Authorized Signatory',
      '{{authorized_signatory_designation}}': documentProfile.authorizedSignatoryDesignation || 'HR Management',
      '{{hr_signatory_name}}': documentProfile.authorizedSignatoryName || 'HR Department',
      '{{hr_signatory_designation}}': documentProfile.authorizedSignatoryDesignation || 'HR Management',
      '{{employee_acceptance_date}}': formattedDeadline,
      '{{compensation_notes}}': 'All cash components are subject to statutory deductions (PF, ESI, Professional Tax, TDS) as applicable.',
      '{{statutory_benefits_notes}}': 'Statutory employee benefits are governed in accordance with Indian statutory labor compliances.',
      '{{variable_pay_notes}}': 'Annual performance bonus evaluated based on company and individual key performance indicators.'
    };

    let result = text;
    Object.entries(values).forEach(([k, v]) => {
      result = result.split(k).join(v);
    });
    return result;
  };

  // Update customized content whenever template or employee changes
  useEffect(() => {
    if (currentTemplate) {
      setCustomizedContent(replacePlaceholders(currentTemplate.content));
    }
  }, [selectedTemplateId, selectedEmpId]);

  const parsedClauses = useMemo(() => {
    const rawLines = customizedContent
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.length > 0 && !l.includes('EMPLOYMENT TERMS & CONDITIONS'));
    const clauses: string[] = [];
    let currentClause = '';
    for (const line of rawLines) {
      if (/^\d+\./.test(line)) {
        if (currentClause) clauses.push(currentClause);
        currentClause = line;
      } else if (currentClause) {
        currentClause += ' ' + line;
      } else {
        clauses.push(line);
      }
    }
    if (currentClause) clauses.push(currentClause);
    return clauses;
  }, [customizedContent]);

  const page1Clauses = useMemo(() => parsedClauses.slice(0, 17), [parsedClauses]);
  const page2Clauses = useMemo(() => parsedClauses.slice(17), [parsedClauses]);

  if (!isOpen) return null;

  // Copy to clipboard
  const handleCopy = () => {
    const textToCopy = activeMode === 'email' ? coverEmailBodyText : customizedContent;
    navigator.clipboard.writeText(textToCopy);
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 2000);
  };

  const handleCopyEmailCover = () => {
    navigator.clipboard.writeText(coverEmailBodyText);
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 2000);
  };

  // Save/Attach to Employee Profile Documents
  const handleAttachToProfile = () => {
    if (!currentEmployee) return;
    const docName = `Offer_Letter_${currentEmployee.firstName}_${currentEmployee.employeeId}.pdf`;
    const today = new Date().toISOString().split('T')[0];

    const currentDocs = currentEmployee.documents || [];
    const exists = currentDocs.some(d => d.name === docName);
    const updatedDocs = exists 
      ? currentDocs.map(d => d.name === docName ? { ...d, uploadDate: today } : d)
      : [...currentDocs, { name: docName, type: 'PDF', url: '#', uploadDate: today }];

    updateEmployee(currentEmployee.id, { documents: updatedDocs });
    setSavedToProfileToast(true);
    setTimeout(() => setSavedToProfileToast(false), 2500);
  };

  const buildPdfOptions = () => {
    const candidateFullName = `${currentEmployee?.firstName || ''} ${currentEmployee?.lastName || ''}`.trim();
    const joiningDateStr = (currentEmployee?.joiningDate ? formatDateDDMMYYYY(currentEmployee.joiningDate) : '') || formatDateDDMMYYYY(new Date());
    const formattedDeadline = formatDateDDMMYYYY(new Date(Date.now() + 7 * 86400000));

    return {
      companyName: documentProfile.legalName || documentProfile.companyName,
      companyAddress: documentProfile.address,
      companyEmail: documentProfile.email,
      companyPhone: documentProfile.phone,
      companyWebsite: documentProfile.website,
      logoUrl: activeLogo,
      signatureImageUrl: documentProfile.signatureImageUrl,
      stampImageUrl: documentProfile.stampImageUrl,
      candidateName: candidateFullName,
      employeeId: currentEmployee?.employeeId,
      designation: currentEmployee?.designation || 'Specialist',
      department: currentEmployee?.department || 'Operations',
      joiningDate: joiningDateStr,
      employmentType: currentEmployee?.employmentType,
      workLocation: currentEmployee?.workLocation || currentEmployee?.bankDetails?.branch || 'Head Office',
      candidateEmail: currentEmployee?.email,
      candidatePhone: currentEmployee?.phone,
      candidateAddress: currentEmployee?.address,
      acceptanceDeadline: formattedDeadline,
      signatoryName: documentProfile.authorizedSignatoryName,
      signatoryDesignation: documentProfile.authorizedSignatoryDesignation,
      compensationRows: compensationRows.filter(r => r.amount > 0),
      monthlyCtc,
      annualCtc,
      customizedClauses: customizedContent,
    };
  };

  // Download PDF Document
  const handleDownloadPDF = async () => {
    await downloadOfferLetterPdf(buildPdfOptions());
  };

  // Print PDF Document (Vector 2-page PDF without DOM slicing)
  const handlePrintPDF = async () => {
    await printOfferLetterPdf(buildPdfOptions());
  };

  // Download text file
  const handleDownloadTxt = () => {
    const element = document.createElement('a');
    const file = new Blob([customizedContent], { type: 'text/plain;charset=utf-8' });
    element.href = URL.createObjectURL(file);
    element.download = `Offer_Letter_${currentEmployee?.firstName || 'Employee'}_${currentEmployee?.employeeId || 'ID'}.txt`;
    document.body.appendChild(element);
    element.click();
    document.body.removeChild(element);
  };

  const handleSendOfferEmail = async () => {
    if (sendingOfferRef.current || isSendingOffer) return;
    if (!currentEmployee?.email) {
      setSendStatus({ type: 'error', message: 'Candidate email is missing.' });
      return;
    }

    sendingOfferRef.current = true;
    setIsSendingOffer(true);
    setSendStatus(null);

    const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token');
    const deadlineDate = new Date(Date.now() + 7 * 86400000);
    const formattedDeadline = formatDateDDMMYYYY(deadlineDate);
    const candidateFullName = `${currentEmployee.firstName || ''} ${currentEmployee.lastName || ''}`.trim();
    const joiningDateStr = (currentEmployee.joiningDate ? formatDateDDMMYYYY(currentEmployee.joiningDate) : '') || formatDateDDMMYYYY(new Date());

    try {
      // 1. Generate the official 3-page Offer Letter PDF in memory with Logo, Signature, and Stamp
      let pdfBase64 = '';
      try {
        pdfBase64 = await generateOfferLetterPdfBase64({
          companyName: documentProfile.legalName || documentProfile.companyName,
          companyAddress: documentProfile.address,
          companyEmail: documentProfile.email,
          companyPhone: documentProfile.phone,
          companyWebsite: documentProfile.website,
          logoUrl: activeLogo,
          signatureImageUrl: documentProfile.signatureImageUrl,
          stampImageUrl: documentProfile.stampImageUrl,
          candidateName: candidateFullName,
          employeeId: currentEmployee.employeeId,
          designation: currentEmployee.designation,
          department: currentEmployee.department,
          joiningDate: joiningDateStr,
          employmentType: currentEmployee.employmentType,
          workLocation: currentEmployee.workLocation || currentEmployee.bankDetails?.branch || 'Head Office',
          candidateEmail: currentEmployee.email,
          candidatePhone: currentEmployee.phone,
          candidateAddress: currentEmployee.address,
          acceptanceDeadline: formattedDeadline,
          signatoryName: documentProfile.authorizedSignatoryName,
          signatoryDesignation: documentProfile.authorizedSignatoryDesignation,
          compensationRows: compensationRows.filter(r => r.amount > 0),
          monthlyCtc,
          annualCtc,
          customizedClauses: customizedContent,
        });
      } catch (pdfErr) {
        console.warn('Could not compile PDF in memory:', pdfErr);
      }

      // 2. Format the official Cover Email Body matching the template
      const coverEmailBody = `Dear ${candidateFullName},

We are pleased to welcome you to ${companyLegal}.

Please find attached your Offer Letter for the position of ${currentEmployee.designation}, with a proposed joining date of ${joiningDateStr}.

Kindly review the attached document and confirm your acceptance by ${formattedDeadline}.

For any clarification, please feel free to contact our HR department.

We look forward to welcoming you to our team.

Warm regards,
${documentProfile.authorizedSignatoryName || 'HR Department'}
${documentProfile.authorizedSignatoryDesignation || 'HR Management'}
${companyLegal}
${documentProfile.email || 'developer@businz.com'}
${documentProfile.phone || ''}`;

      const resolveFullUrl = (url?: string) => {
        if (!url) return '';
        if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url;
        return `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`;
      };

      const optimizeBase64ForPayload = async (src?: string, maxDim = 500): Promise<string> => {
        if (!src || !src.startsWith('data:image/')) return src || '';
        return new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            try {
              let w = img.naturalWidth || img.width || 100;
              let h = img.naturalHeight || img.height || 100;
              if (w > maxDim || h > maxDim) {
                if (w > h) {
                  h = Math.round((h * maxDim) / w);
                  w = maxDim;
                } else {
                  w = Math.round((w * maxDim) / h);
                  h = maxDim;
                }
              }
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) return resolve(src);
              ctx.drawImage(img, 0, 0, w, h);
              resolve(canvas.toDataURL('image/png', 0.85));
            } catch {
              resolve(src);
            }
          };
          img.onerror = () => resolve(src);
          img.src = src;
        });
      };

      const [optimizedSig, optimizedStamp, optimizedLogo] = await Promise.all([
        optimizeBase64ForPayload(documentProfile.signatureImageUrl, 450),
        optimizeBase64ForPayload(documentProfile.stampImageUrl, 400),
        optimizeBase64ForPayload(activeLogo || documentProfile.logoUrl, 1000),
      ]);

      const response = await fetch(`${API_BASE_URL}/employees/send-offer-letter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          to: currentEmployee.email,
          candidateName: candidateFullName,
          employeeCode: currentEmployee.employeeId,
          subject: `Offer Letter – Confirmation of Employment - ${currentEmployee.designation || 'Employment'}`,
          letterBody: coverEmailBody,
          companyName: documentProfile.legalName || documentProfile.companyName,
          logoUrl: resolveFullUrl(optimizedLogo),
          signatureImageUrl: optimizedSig,
          stampImageUrl: optimizedStamp,
          signatoryName: documentProfile.authorizedSignatoryName,
          signatoryDesignation: documentProfile.authorizedSignatoryDesignation,
          pdfAttachment: pdfBase64 ? {
            filename: `Offer_Letter_${(currentEmployee.firstName || 'Candidate').replace(/\s+/g, '_')}_${currentEmployee.employeeId || 'EMP'}.pdf`,
            base64: pdfBase64,
          } : undefined,
        }),
      });

      let responseText = '';
      let body: any = {};
      try {
        responseText = await response.text();
        body = JSON.parse(responseText);
      } catch {
        // Not JSON
      }

      if (!response.ok || body?.success === false) {
        throw new Error(body?.error?.message || responseText || `Server responded with status ${response.status}`);
      }

      setSendStatus({ type: 'success', message: `Offer letter with PDF attachment sent to ${currentEmployee.email}` });
      setTimeout(() => setSendStatus(null), 4000);
    } catch (err: any) {
      setSendStatus({ type: 'error', message: err?.message || 'Offer letter email could not be sent.' });
    } finally {
      sendingOfferRef.current = false;
      setIsSendingOffer(false);
    }
  };

  // Create Custom Template
  const handleSaveNewTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTemplateForm.name || !newTemplateForm.content) return;

    const newTpl: OfferLetterTemplate = {
      id: `TPL-CUSTOM-${Date.now()}`,
      name: newTemplateForm.name,
      category: newTemplateForm.category,
      badgeColor: newTemplateForm.badgeColor,
      description: newTemplateForm.description || 'Custom corporate employment offer template.',
      subject: newTemplateForm.subject || `Offer of Employment — {{designation}}`,
      content: newTemplateForm.content
    };

    const updated = [...templates, newTpl];
    setTemplates(updated);
    setSelectedTemplateId(newTpl.id);
    setActiveMode('preview');
  };

  const candidateInitials = `${currentEmployee?.firstName?.[0] || ''}${currentEmployee?.lastName?.[0] || ''}`.toUpperCase() || 'CN';

  return (
    <div
      className="offer-letter-modal-overlay"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 20000,
        backgroundColor: 'rgba(15, 23, 42, 0.52)',
        padding: '16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box'
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Offer Letter Generator"
        className="offer-letter-modal-shell"
        data-testid="offer-letter-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: '1040px',
          width: '100%',
          height: 'min(92dvh, 920px)',
          maxHeight: 'calc(100dvh - 32px)',
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          overflow: 'hidden',
          border: '1px solid #E7ECF3',
          boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.22), 0 8px 16px -6px rgba(15, 23, 42, 0.08)',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif"
        }}
      >
        {/* 1. CLEAN UNIFIED MODAL HEADER WITH SEGMENTED MODE TABS */}
        <div
          style={{
            padding: '14px 22px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '14px',
            flexWrap: 'wrap',
            backgroundColor: '#FFFFFF',
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '11px',
                backgroundColor: '#ECFEFF',
                border: '1px solid #CFFAFE',
                color: '#0E7490',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}
            >
              <FileText size={19} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2
                style={{
                  fontSize: '1.08rem',
                  fontWeight: 800,
                  color: '#1E293B',
                  margin: 0,
                  letterSpacing: '-0.015em',
                  lineHeight: 1.2
                }}
              >
                Offer Letter Generator
              </h2>
              <p style={{ fontSize: '0.76rem', color: '#64748B', margin: '2px 0 0', lineHeight: 1.3 }}>
                Search candidate, customize clauses, and issue formal offer letters
              </p>
            </div>
          </div>

          {/* Right: Clean Segmented Tabs + Close */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', maxWidth: '100%' }}>
            <div
              role="tablist"
              aria-label="Offer Letter View Mode"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '3px',
                backgroundColor: '#F1F5F9',
                padding: '3px',
                borderRadius: '10px',
                border: '1px solid #E2E8F0',
                maxWidth: '100%'
              }}
            >
              {[
                { id: 'preview' as const, label: 'Preview', icon: Eye },
                { id: 'email' as const, label: 'Email Cover', icon: Mail },
                { id: 'edit' as const, label: 'Edit Clauses', icon: Edit3 },
                { id: 'create_template' as const, label: 'New Template', icon: Plus }
              ].map((tab) => {
                const Icon = tab.icon;
                const isActive = activeMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveMode(tab.id)}
                    style={{
                      border: 'none',
                      backgroundColor: isActive ? '#FFFFFF' : 'transparent',
                      color: isActive ? '#0E7490' : '#64748B',
                      padding: '6px 12px',
                      borderRadius: '8px',
                      fontWeight: isActive ? 700 : 600,
                      fontSize: '0.78rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      whiteSpace: 'nowrap',
                      boxShadow: isActive ? '0 1px 3px rgba(15, 23, 42, 0.08)' : 'none',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <Icon size={13.5} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Offer Letter Generator"
              title="Close (Esc)"
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '10px',
                border: '1px solid #E7ECF3',
                backgroundColor: '#F8FAFC',
                color: '#64748B',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'all 0.15s ease'
              }}
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* 2. COMPACT CANDIDATE SEARCH BAR + SELECTED CANDIDATE + TEMPLATE PILL STRIP */}
        <div
          style={{
            backgroundColor: '#F8FAFC',
            padding: '12px 22px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0
          }}
        >
          {/* Searchable Candidate Bar (No native dropdown!) */}
          <div
            ref={candidateSearchBoxRef}
            style={{
              position: 'relative',
              flex: '1 1 280px',
              minWidth: 'min(240px, 100%)',
              maxWidth: '380px'
            }}
          >
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search
                size={15}
                color={isCandidateDropdownOpen ? '#0E7490' : '#64748B'}
                style={{
                  position: 'absolute',
                  left: '12px',
                  pointerEvents: 'none',
                  zIndex: 1
                }}
              />
              <input
                ref={candidateInputRef}
                type="text"
                role="combobox"
                aria-expanded={isCandidateDropdownOpen}
                aria-autocomplete="list"
                aria-label="Search Candidate"
                data-testid="offer-candidate-search-input"
                value={candidateSearch}
                onFocus={() => setIsCandidateDropdownOpen(true)}
                onChange={(e) => {
                  setCandidateSearch(e.target.value);
                  if (!isCandidateDropdownOpen) setIsCandidateDropdownOpen(true);
                }}
                onKeyDown={handleCandidateSearchKeyDown}
                placeholder="Search candidate by name, ID, role, or dept..."
                style={{
                  width: '100%',
                  height: '38px',
                  paddingLeft: '36px',
                  paddingRight: candidateSearch ? '34px' : '12px',
                  borderRadius: '10px',
                  border: isCandidateDropdownOpen ? '1.5px solid #0E7490' : '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#1E293B',
                  fontSize: '0.83rem',
                  fontWeight: 500,
                  outline: 'none',
                  boxShadow: isCandidateDropdownOpen
                    ? '0 0 0 3px rgba(14, 116, 144, 0.12)'
                    : '0 1px 2px rgba(15, 23, 42, 0.03)',
                  transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                  boxSizing: 'border-box'
                }}
              />
              {candidateSearch && (
                <button
                  type="button"
                  aria-label="Clear candidate search"
                  onClick={() => {
                    setCandidateSearch('');
                    candidateInputRef.current?.focus();
                  }}
                  style={{
                    position: 'absolute',
                    right: '8px',
                    width: '22px',
                    height: '22px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: '#F1F5F9',
                    color: '#64748B',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer'
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* Clean Floating Search Results Popover */}
            {isCandidateDropdownOpen && (
              <div
                role="listbox"
                data-testid="offer-candidate-search-results"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  right: 0,
                  minWidth: 'min(360px, calc(100vw - 48px))',
                  backgroundColor: '#FFFFFF',
                  borderRadius: '14px',
                  border: '1px solid #E2E8F0',
                  boxShadow: '0 20px 28px -8px rgba(15, 23, 42, 0.14), 0 8px 12px -6px rgba(15, 23, 42, 0.05)',
                  zIndex: 50,
                  overflow: 'hidden'
                }}
              >
                <div
                  style={{
                    padding: '8px 12px',
                    backgroundColor: '#F8FAFC',
                    borderBottom: '1px solid #F1F5F9',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    color: '#64748B',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em'
                  }}
                >
                  <span>
                    {deferredCandidateSearch.trim()
                      ? `Matching Candidates (${filteredCandidates.length})`
                      : `All Candidates (${filteredCandidates.length})`}
                  </span>
                  <span style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0, color: '#94A3B8' }}>
                    ↑↓ Enter to select
                  </span>
                </div>

                <div style={{ maxHeight: '260px', overflowY: 'auto', padding: '4px' }}>
                  {filteredCandidates.length === 0 ? (
                    <div style={{ padding: '22px 14px', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600, color: '#475569' }}>
                        No candidates match &ldquo;{candidateSearch}&rdquo;
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCandidateSearch('');
                          candidateInputRef.current?.focus();
                        }}
                        style={{
                          marginTop: '8px',
                          padding: '4px 10px',
                          borderRadius: '8px',
                          border: '1px solid #CFFAFE',
                          backgroundColor: '#ECFEFF',
                          color: '#0E7490',
                          fontSize: '0.76rem',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        Clear search
                      </button>
                    </div>
                  ) : (
                    filteredCandidates.slice(0, 60).map((emp, idx) => {
                      const isSelected = emp.id === currentEmployee?.id;
                      const isHighlighted = idx === highlightedIndex;
                      const initials = `${emp.firstName?.[0] || ''}${emp.lastName?.[0] || ''}`.toUpperCase() || 'EM';
                      return (
                        <button
                          key={emp.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setHighlightedIndex(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectCandidate(emp);
                          }}
                          style={{
                            width: '100%',
                            border: 'none',
                            borderRadius: '9px',
                            padding: '8px 10px',
                            backgroundColor: isSelected
                              ? '#ECFEFF'
                              : isHighlighted
                              ? '#F8FAFC'
                              : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                            cursor: 'pointer',
                            textAlign: 'left',
                            transition: 'background-color 0.1s ease'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                            <div
                              style={{
                                width: '30px',
                                height: '30px',
                                borderRadius: '9999px',
                                backgroundColor: isSelected ? '#0E7490' : '#E0F2FE',
                                color: isSelected ? '#FFFFFF' : '#0E7490',
                                fontSize: '0.72rem',
                                fontWeight: 800,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}
                            >
                              {initials}
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  fontSize: '0.84rem',
                                  fontWeight: 700,
                                  color: '#1E293B'
                                }}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {emp.firstName} {emp.lastName}
                                </span>
                                <span
                                  style={{
                                    fontSize: '0.7rem',
                                    fontWeight: 700,
                                    fontFamily: 'monospace',
                                    color: '#0E7490',
                                    backgroundColor: '#ECFEFF',
                                    border: '1px solid #CFFAFE',
                                    padding: '1px 6px',
                                    borderRadius: '999px',
                                    flexShrink: 0
                                  }}
                                >
                                  {emp.employeeId}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: '0.74rem',
                                  color: '#64748B',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  marginTop: '1px'
                                }}
                              >
                                {emp.designation || 'Staff'} &bull; {emp.department || 'General'}
                              </div>
                            </div>
                          </div>
                          {isSelected && <Check size={15} color="#0E7490" style={{ flexShrink: 0 }} />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Inline Compact Template Picker Pills (Uses <nav> to avoid global div[style*="overflow-x: auto"] width:100% rule) */}
          {activeMode !== 'create_template' && activeMode !== 'email' && (
            <nav
              aria-label="Offer Templates"
              data-testid="offer-template-strip"
              className="hide-scrollbar"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                overflowX: 'auto',
                flex: '0 1 auto',
                minWidth: 0,
                maxWidth: '100%',
                scrollbarWidth: 'none',
                msOverflowStyle: 'none'
              }}
            >
              {templates.map(tpl => {
                const isSelected = tpl.id === selectedTemplateId;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setSelectedTemplateId(tpl.id)}
                    style={{
                      padding: '6px 11px',
                      borderRadius: '999px',
                      border: isSelected ? '1px solid #0E7490' : '1px solid #E2E8F0',
                      backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                      color: isSelected ? '#0E7490' : '#475569',
                      fontSize: '0.75rem',
                      fontWeight: isSelected ? 700 : 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      transition: 'all 0.15s ease',
                      flexShrink: 0
                    }}
                  >
                    <span
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '999px',
                        backgroundColor: isSelected ? '#0E7490' : tpl.badgeColor
                      }}
                    />
                    {tpl.name}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Selected Candidate Summary Pill (Right-aligned) */}
          {currentEmployee && (
            <div
              data-testid="offer-selected-candidate-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '9px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                borderRadius: '10px',
                padding: '5px 12px 5px 7px',
                marginLeft: 'auto',
                flex: '0 0 auto',
                maxWidth: '100%',
                minWidth: 0,
                boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)'
              }}
            >
              <div
                style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '9999px',
                  backgroundColor: '#ECFEFF',
                  border: '1px solid #CFFAFE',
                  color: '#0E7490',
                  fontSize: '0.68rem',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                {candidateInitials}
              </div>
              <div style={{ minWidth: 0, lineHeight: 1.2 }}>
                <div
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    color: '#1E293B',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {candidateFullName}{' '}
                  <span style={{ color: '#0E7490', fontWeight: 700, fontFamily: 'monospace', fontSize: '0.74rem' }}>
                    ({currentEmployee.employeeId})
                  </span>
                </div>
                <div
                  style={{
                    fontSize: '0.7rem',
                    color: '#64748B',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {currentEmployee.designation || 'Staff'} &bull; {currentEmployee.department || 'General'}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 3. SCROLLABLE DOCUMENT / EDITOR CANVAS */}
        <div
          style={{
            padding: 'clamp(12px, 2.5vw, 22px) clamp(12px, 3vw, 24px) 28px',
            overflowY: 'auto',
            overflowX: 'hidden',
            flex: 1,
            minHeight: 0,
            backgroundColor: '#F7F9FC'
          }}
        >
          
          {/* MODE 1: DOCUMENT PREVIEW (CLEAN 2-PAGE CORPORATE LAYOUT) */}
          {activeMode === 'preview' && (
            <div id="printable-offer-letter" style={{ maxWidth: '800px', width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
              
              {/* PAGE 1 SHEET */}
              <div 
                style={{ 
                  backgroundColor: '#ffffff', 
                  borderRadius: '10px', 
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.06)', 
                  padding: 'clamp(18px, 3.5vw, 32px) clamp(16px, 4.5vw, 42px)', 
                  fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
                  color: '#1e293b',
                  lineHeight: 1.5,
                  border: '1px solid #e2e8f0',
                  marginBottom: '20px',
                  boxSizing: 'border-box',
                  overflowWrap: 'anywhere'
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid #0E7490', paddingBottom: '12px', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', gap: '12px', alignItems: 'center', minWidth: 0, flex: 1, paddingRight: '18px' }}>
                    <div style={{ width: '4px', height: '46px', backgroundColor: '#0E7490', borderRadius: '2px', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a', letterSpacing: '-0.01em' }}>{companyLegal}</div>
                      <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px', lineHeight: 1.35 }}>{documentProfile.address || 'Corporate Headquarters & Registered Office'}</div>
                    </div>
                  </div>
                  {activeLogo && (
                    <img
                      src={activeLogo}
                      alt="Logo"
                      style={{ maxHeight: '56px', maxWidth: '200px', width: 'auto', height: 'auto', objectFit: 'contain', flexShrink: 0 }}
                      onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    />
                  )}
                </div>

                {/* Title & Reference Strip */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                  <h1 style={{ fontSize: '1.12rem', fontWeight: 800, color: '#0f172a', margin: 0, letterSpacing: '-0.01em' }}>OFFER OF EMPLOYMENT</h1>
                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>
                    Ref: OL-{new Date().getFullYear()}-{currentEmployee?.employeeId || 'EMP'} &nbsp;|&nbsp; Date: {todayStr}
                  </div>
                </div>

                {/* Candidate Recipient Box */}
                <div style={{ backgroundColor: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '14px', fontSize: '0.8rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '2px' }}>
                    <div style={{ fontWeight: 800, color: '#0f172a' }}>To: {candidateFullName}</div>
                    {currentEmployee?.employeeId && (
                      <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0E7490' }}>Employee ID: {currentEmployee.employeeId}</span>
                    )}
                  </div>
                  <div style={{ color: '#475569', fontSize: '0.78rem' }}>{currentEmployee?.address || 'Candidate Residential Address'}</div>
                  <div style={{ color: '#64748b', marginTop: '2px', fontSize: '0.76rem' }}>
                    Contact: {currentEmployee?.phone || '—'} &nbsp;&nbsp;|&nbsp;&nbsp; Email: {currentEmployee?.email || '—'}
                  </div>
                </div>

                <div style={{ fontWeight: 800, fontSize: '0.85rem', color: '#0f172a', marginBottom: '10px' }}>
                  Subject: Offer of Employment &mdash; {currentEmployee?.designation || 'Specialist'} ({currentEmployee?.department || 'Operations'})
                </div>

                <div style={{ fontSize: '0.81rem', color: '#334155', lineHeight: 1.5, marginBottom: '12px' }}>
                  <p style={{ margin: '0 0 6px' }}>Dear Mr./Ms. {candidateFullName},</p>
                  <p style={{ margin: 0 }}>
                    We are pleased to offer you the position of <strong>{currentEmployee?.designation}</strong> in the <strong>{currentEmployee?.department || 'Operations'}</strong> department at <strong>{companyLegal}</strong>, subject to the terms and conditions set forth below.
                  </p>
                </div>

                <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.03em', borderBottom: '1.5px solid #0E7490', paddingBottom: '4px', marginBottom: '10px' }}>
                  EMPLOYMENT TERMS &amp; CONDITIONS
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', color: '#334155', lineHeight: 1.48 }}>
                  {page1Clauses.map((clause, idx) => {
                    const m = clause.match(/^(\d+\.\s*[^:]+:)\s*(.*)$/);
                    return (
                      <div key={idx}>
                        {m ? (
                          <>
                            <strong style={{ color: '#0f172a' }}>{m[1]}</strong> {m[2]}
                          </>
                        ) : (
                          clause
                        )}
                      </div>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#94a3b8', borderTop: '1px solid #e2e8f0', paddingTop: '8px', marginTop: '18px' }}>
                  <span>{[documentProfile.email || 'developer@businz.com', documentProfile.phone || '+91 9876543210', documentProfile.website || 'https://businz.com'].filter(Boolean).join(' | ')}</span>
                  <span>Page 1 of 2</span>
                </div>
              </div>

              {/* PAGE BREAK INDICATOR */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '16px 0', gap: '12px', color: '#94a3b8', fontSize: '0.74rem', fontWeight: 600 }}>
                <div style={{ flex: 1, height: '1px', backgroundColor: '#cbd5e1' }} />
                <span>PAGE BREAK &bull; PAGE 2 OF 2</span>
                <div style={{ flex: 1, height: '1px', backgroundColor: '#cbd5e1' }} />
              </div>

              {/* PAGE 2 SHEET (CLAUSES 18-25 + ANNEXURE A + ACCEPTANCE & AUTHORIZATION) */}
              <div 
                style={{ 
                  backgroundColor: '#ffffff', 
                  borderRadius: '10px', 
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.06)', 
                  padding: 'clamp(18px, 3.5vw, 32px) clamp(16px, 4.5vw, 42px)', 
                  fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
                  color: '#1e293b',
                  lineHeight: 1.5,
                  border: '1px solid #e2e8f0',
                  marginBottom: '20px',
                  boxSizing: 'border-box',
                  overflowWrap: 'anywhere'
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid #0E7490', paddingBottom: '12px', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', gap: '12px', alignItems: 'center', minWidth: 0, flex: 1, paddingRight: '18px' }}>
                    <div style={{ width: '4px', height: '46px', backgroundColor: '#0E7490', borderRadius: '2px', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a', letterSpacing: '-0.01em' }}>{companyLegal}</div>
                      <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px', lineHeight: 1.35 }}>{documentProfile.address || 'Corporate Headquarters & Registered Office'}</div>
                    </div>
                  </div>
                  {activeLogo && (
                    <img
                      src={activeLogo}
                      alt="Logo"
                      style={{ maxHeight: '56px', maxWidth: '200px', width: 'auto', height: 'auto', objectFit: 'contain', flexShrink: 0 }}
                      onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    />
                  )}
                </div>

                {page2Clauses.length > 0 && (
                  <>
                    <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.03em', borderBottom: '1.5px solid #0E7490', paddingBottom: '4px', marginBottom: '10px' }}>
                      EMPLOYMENT TERMS &amp; CONDITIONS (CONTINUED)
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', color: '#334155', lineHeight: 1.48, marginBottom: '16px' }}>
                      {page2Clauses.map((clause, idx) => {
                        const m = clause.match(/^(\d+\.\s*[^:]+:)\s*(.*)$/);
                        return (
                          <div key={idx}>
                            {m ? (
                              <>
                                <strong style={{ color: '#0f172a' }}>{m[1]}</strong> {m[2]}
                              </>
                            ) : (
                              clause
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {/* ANNEXURE A: COMPENSATION & BENEFITS STRUCTURE */}
                <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.03em', borderBottom: '1.5px solid #0E7490', paddingBottom: '4px', marginBottom: '8px' }}>
                  ANNEXURE A &mdash; COMPENSATION &amp; BENEFITS STRUCTURE
                </div>

                <div style={{ fontSize: '0.77rem', color: '#475569', marginBottom: '8px' }}>
                  Employee: <strong>{candidateFullName}</strong> &nbsp;|&nbsp; Designation: <strong>{currentEmployee?.designation}</strong> &nbsp;|&nbsp; Effective From: <strong>{joiningDateStr}</strong>
                </div>

                <section style={{ width: '100%', overflowX: 'auto', marginBottom: '10px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', border: '1px solid #cbd5e1' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#0E7490', color: '#ffffff' }}>
                      <th style={{ padding: '7px 12px', textAlign: 'left', fontWeight: 700 }}>Salary Component</th>
                      <th style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 700 }}>Monthly (INR)</th>
                      <th style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 700 }}>Annual (INR)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compensationRows.filter(row => row.amount > 0).map((row, idx) => (
                      <tr key={row.label} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f8fafc', borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '6px 12px' }}>{row.label}</td>
                        <td style={{ padding: '6px 12px', textAlign: 'right' }}>{formatCurrency(row.amount)}</td>
                        <td style={{ padding: '6px 12px', textAlign: 'right' }}>{formatCurrency(row.amount * 12)}</td>
                      </tr>
                    ))}
                    <tr style={{ backgroundColor: '#f0fdf4', fontWeight: 800, color: '#15803d', borderTop: '2px solid #bbf7d0' }}>
                      <td style={{ padding: '8px 12px' }}>TOTAL COST TO COMPANY (CTC)</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right' }}>{formatCurrency(monthlyCtc)}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right' }}>{formatCurrency(annualCtc)}</td>
                    </tr>
                  </tbody>
                </table>
                </section>

                <div style={{ fontSize: '0.74rem', color: '#64748b', lineHeight: 1.45, display: 'flex', flexDirection: 'column', gap: '3px', marginBottom: '16px' }}>
                  <div>&bull; <strong>Compensation Notes:</strong> All salary components are subject to applicable statutory deductions (EPF, ESIC, PT, TDS).</div>
                  <div>&bull; <strong>Statutory Compliance:</strong> Benefits and deductions are governed by Indian labor laws. Issued on <strong>{todayStr}</strong>.</div>
                </div>

                {/* ACCEPTANCE & AUTHORIZATION */}
                <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.03em', borderBottom: '1.5px solid #0E7490', paddingBottom: '4px', marginBottom: '8px' }}>
                  ACCEPTANCE &amp; AUTHORIZATION
                </div>

                <div style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.45, marginBottom: '12px' }}>
                  Please confirm your acceptance of this Offer of Employment by <strong>{formattedDeadline}</strong>. We look forward to welcoming you to <strong>{companyLegal}</strong>.
                </div>

                {(() => {
                  const sigName = (documentProfile.authorizedSignatoryName || 'Authorized Signatory').trim();
                  const rawRole = (documentProfile.authorizedSignatoryDesignation || 'HR Management').trim();
                  const sigRole = rawRole.toLowerCase() === sigName.toLowerCase() ? 'HR Management & Administration' : rawRole;

                  return (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: '16px' }}>
                      {/* Left Card: Company Authorization */}
                      <div style={{ backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                        <div style={{ fontWeight: 800, fontSize: '0.8rem', color: '#0f172a', marginBottom: '6px' }}>
                          For {companyLegal}
                        </div>
                        <div style={{ minHeight: '64px', display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '12px', marginBottom: '4px' }}>
                          <div style={{ display: 'flex', alignItems: 'flex-end', minHeight: '32px' }}>
                            {documentProfile.signatureImageUrl ? (
                              <img
                                src={documentProfile.signatureImageUrl}
                                alt="Authorized signature"
                                style={{ width: 'auto', height: 'auto', maxHeight: '48px', maxWidth: '130px', objectFit: 'contain' }}
                                onError={event => { event.currentTarget.style.display = 'none'; }}
                              />
                            ) : (
                              <span style={{ color: '#94a3b8', fontSize: '0.74rem', fontStyle: 'italic', paddingBottom: '4px' }}>Authorized Signature</span>
                            )}
                          </div>
                          {documentProfile.stampImageUrl && (
                            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'flex-end', flexShrink: 0 }}>
                              <img
                                src={documentProfile.stampImageUrl}
                                alt="Company stamp"
                                style={{ width: 'auto', height: 'auto', maxHeight: '68px', maxWidth: '95px', objectFit: 'contain' }}
                                onError={event => { event.currentTarget.style.display = 'none'; }}
                              />
                            </div>
                          )}
                        </div>
                        <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '6px', fontSize: '0.76rem' }}>
                          <div style={{ fontWeight: 800, color: '#0f172a' }}>{sigName}</div>
                          <div style={{ color: '#64748b' }}>{sigRole}</div>
                          <div style={{ color: '#94a3b8', fontSize: '0.72rem', marginTop: '2px' }}>Official Seal / Digital Stamp</div>
                        </div>
                      </div>

                      {/* Right Card: Candidate Acceptance */}
                      <div style={{ backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '0.8rem', color: '#0f172a', marginBottom: '6px' }}>
                            Candidate Acceptance &amp; Acknowledgement
                          </div>
                          <div style={{ fontSize: '0.74rem', color: '#475569', lineHeight: 1.45, marginBottom: '20px' }}>
                            I have read, understood, and accept all terms and conditions of employment and Annexure A stated in this Offer Letter.
                          </div>
                        </div>
                        <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '6px', fontSize: '0.76rem' }}>
                          <div style={{ fontWeight: 800, color: '#0f172a' }}>Candidate: {candidateFullName}</div>
                          <div style={{ color: '#64748b' }}>Signature of Candidate</div>
                          <div style={{ color: '#94a3b8', fontSize: '0.72rem', marginTop: '2px' }}>Date: ________________________</div>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#94a3b8', borderTop: '1px solid #e2e8f0', paddingTop: '8px', marginTop: '18px' }}>
                  <span>{[documentProfile.email || 'developer@businz.com', documentProfile.phone || '+91 9876543210', documentProfile.website || 'https://businz.com'].filter(Boolean).join(' | ')}</span>
                  <span>Page 2 of 2</span>
                </div>
              </div>

            </div>
          )}

          {/* MODE 1.5: EMAIL COVER PREVIEW (CLEAN WHITE BACKGROUND FOR HIGH CONTRAST) */}
          {activeMode === 'email' && (
            <div style={{ maxWidth: '800px', margin: '0 auto' }}>
              <div 
                style={{ 
                  backgroundColor: '#ffffff', 
                  color: '#1e293b', 
                  borderRadius: '12px', 
                  padding: '32px 36px', 
                  boxShadow: '0 4px 20px rgba(0, 0, 0, 0.06)',
                  border: '1px solid #e2e8f0',
                  fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif"
                }}
              >
                {/* Header Strip */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '14px', marginBottom: '18px' }}>
                  <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#0f172a' }}>
                    Offer Letter &ndash; Confirmation of Employment
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={handleCopyEmailCover}
                      title="Copy email body"
                      style={{ background: '#f8fafc', border: '1px solid #cbd5e1', color: '#475569', borderRadius: '6px', padding: '5px 12px', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                      <Copy size={13} /> Copy
                    </button>
                    <span style={{ fontSize: '0.72rem', backgroundColor: '#ecfdf5', color: '#065f46', padding: '4px 10px', borderRadius: '999px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px', border: '1px solid #a7f3d0' }}>
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10b981' }} />
                      Google Workspace (Connected)
                    </span>
                  </div>
                </div>

                {/* Recipients */}
                <div style={{ marginBottom: '16px', fontSize: '0.84rem' }}>
                  <div style={{ color: '#64748b', fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px', fontWeight: 700 }}>Recipients</div>
                  <span style={{ backgroundColor: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd', padding: '5px 14px', borderRadius: '6px', fontSize: '0.82rem', fontWeight: 600, display: 'inline-block' }}>
                    {candidateFullName} &lt;{currentEmployee?.email}&gt;
                  </span>
                </div>

                <div style={{ marginBottom: '16px', fontSize: '0.92rem', fontWeight: 700, color: '#0f172a' }}>
                  Subject: Offer Letter &ndash; Confirmation of Employment - {currentEmployee?.designation || 'Specialist'}
                </div>

                {/* Brand Header with Company Logo */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '2px solid #0E7490', borderBottom: '1px solid #e2e8f0', padding: '16px 0', marginBottom: '18px' }}>
                  <div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>{companyLegal}</div>
                    <div style={{ fontSize: '0.76rem', color: '#0E7490', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', marginTop: '2px' }}>
                      Official Offer of Employment
                    </div>
                  </div>
                  {activeLogo && (
                    <img 
                      src={activeLogo} 
                      alt="Logo" 
                      style={{ maxHeight: '75px', maxWidth: '300px', height: '60px', width: 'auto', objectFit: 'contain' }}
                      onError={e => { e.currentTarget.style.display = 'none'; }}
                    />
                  )}
                </div>

                {/* Email Body */}
                <div style={{ fontSize: '0.88rem', lineHeight: 1.75, color: '#334155', whiteSpace: 'pre-line', marginBottom: '22px' }}>
                  {coverEmailBodyText}
                </div>

                {/* Authorized Signature & Official Seal Preview Strip */}
                <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '18px', marginBottom: '22px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: '20px', marginBottom: '10px' }}>
                    {documentProfile.signatureImageUrl ? (
                      <div style={{ display: 'inline-flex' }}>
                        <img 
                          src={documentProfile.signatureImageUrl} 
                          alt="Signature" 
                          style={{ maxHeight: '52px', maxWidth: '140px', objectFit: 'contain' }}
                          onError={e => { e.currentTarget.style.display = 'none'; }}
                        />
                      </div>
                    ) : (
                      <span style={{ fontSize: '0.76rem', color: '#94a3b8', fontStyle: 'italic' }}>Authorized Signatory</span>
                    )}

                    {documentProfile.stampImageUrl && (
                      <div style={{ display: 'inline-flex' }}>
                        <img 
                          src={documentProfile.stampImageUrl} 
                          alt="Company Seal" 
                          style={{ maxHeight: '68px', maxWidth: '96px', objectFit: 'contain' }}
                          onError={e => { e.currentTarget.style.display = 'none'; }}
                        />
                      </div>
                    )}
                  </div>
                  <div style={{ borderTop: '1px solid #cbd5e1', maxWidth: '280px', paddingTop: '6px' }}>
                    <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0f172a' }}>{documentProfile.authorizedSignatoryName || 'Authorized Signatory'}</div>
                    <div style={{ fontSize: '0.76rem', color: '#64748b' }}>{documentProfile.authorizedSignatoryDesignation || 'HR Management'}</div>
                    <div style={{ fontSize: '0.76rem', color: '#0E7490', fontWeight: 600, marginTop: '2px' }}>{companyLegal}</div>
                  </div>
                </div>

                {/* Attachment Card */}
                <div style={{ backgroundColor: '#f8fafc', borderRadius: '10px', padding: '14px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{ width: '38px', height: '38px', borderRadius: '8px', backgroundColor: '#dc2626', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.75rem' }}>
                      PDF
                    </div>
                    <div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0f172a' }}>
                        Offer_Letter_{(currentEmployee?.firstName || 'Candidate').replace(/\s+/g, '_')}_{currentEmployee?.employeeId || 'EMP'}.pdf
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                        3 Pages (A4) &bull; Verified Vector PDF &bull; 25 Terms &amp; Annexure A Included
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadPDF}
                    style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f172a', padding: '7px 14px', borderRadius: '6px', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}
                  >
                    <Download size={13} /> Download PDF
                  </button>
                </div>

                {/* Quick send trigger */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #e2e8f0', paddingTop: '16px' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                    Ready to send to <strong style={{ color: '#0f172a' }}>{currentEmployee?.email}</strong> via verified SMTP.
                  </div>
                  <button
                    type="button"
                    onClick={handleSendOfferEmail}
                    disabled={isSendingOffer || !currentEmployee?.email}
                    style={{ background: 'linear-gradient(135deg, #0E7490, #0891B2)', color: '#ffffff', fontWeight: 700, padding: '8px 18px', borderRadius: '8px', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', opacity: isSendingOffer ? 0.7 : 1 }}
                  >
                    <Send size={15} /> {isSendingOffer ? 'Sending...' : 'Send Email to Candidate'}
                  </button>
                </div>

              </div>
            </div>
          )}


          {/* MODE 2: EDIT CLAUSES / TEXT */}
          {activeMode === 'edit' && (
            <div style={{ backgroundColor: '#ffffff', borderRadius: '12px', padding: '20px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h3 style={{ fontSize: '1rem', fontWeight: 800, margin: 0 }}>
                  Customize Offer Letter Clauses
                </h3>
                <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Edit the text directly. Dynamic variables are already prefilled.
                </span>
              </div>

              <textarea
                rows={18}
                className="form-control"
                value={customizedContent}
                onChange={(e) => setCustomizedContent(e.target.value)}
                style={{
                  fontFamily: "'Courier New', Courier, monospace",
                  fontSize: '0.86rem',
                  lineHeight: 1.6,
                  padding: '16px',
                  borderRadius: '8px'
                }}
              />

              <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setCustomizedContent(replacePlaceholders(currentTemplate?.content || DEFAULT_OFFER_TEMPLATE.content))}
                >
                  Reset to Original Template
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setActiveMode('preview')}
                >
                  <Eye size={14} /> Preview Changes
                </button>
              </div>
            </div>
          )}

          {/* MODE 3: CREATE NEW TEMPLATE */}
          {activeMode === 'create_template' && (
            <div style={{ backgroundColor: '#ffffff', borderRadius: '12px', padding: '24px', border: '1px solid #e2e8f0' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: 800, marginBottom: '6px' }}>
                Create New Offer Letter Template
              </h3>
              <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '20px' }}>
                Build a reusable corporate offer template. You can use placeholders such as <code>{'{{candidate_name}}'}</code>, <code>{'{{designation}}'}</code>, <code>{'{{annual_ctc}}'}</code>, etc.
              </p>

              <form onSubmit={handleSaveNewTemplate} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                  <div>
                    <label className="form-label" style={{ fontWeight: 700, fontSize: '0.82rem', marginBottom: '6px', display: 'block' }}>
                      Template Name <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Senior Data Scientist Offer"
                      className="form-control"
                      value={newTemplateForm.name}
                      onChange={(e) => setNewTemplateForm(s => ({ ...s, name: e.target.value }))}
                    />
                  </div>

                  <div>
                    <label className="form-label" style={{ fontWeight: 700, fontSize: '0.82rem', marginBottom: '6px', display: 'block' }}>
                      Category / Department <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <select
                      className="form-control"
                      value={newTemplateForm.category}
                      onChange={(e) => setNewTemplateForm(s => ({ ...s, category: e.target.value as any }))}
                    >
                      <option value="Full-Time">Full-Time Corporate</option>
                      <option value="Engineering">Engineering & Technology</option>
                      <option value="Executive">Executive Leadership</option>
                      <option value="Internship">Internship & Graduate</option>
                      <option value="Remote">Remote & Hybrid</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: 700, fontSize: '0.82rem', marginBottom: '6px', display: 'block' }}>
                    Letter Subject Line <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Offer of Employment: {{designation}} at {{company_name}}"
                    className="form-control"
                    value={newTemplateForm.subject}
                    onChange={(e) => setNewTemplateForm(s => ({ ...s, subject: e.target.value }))}
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: 700, fontSize: '0.82rem', marginBottom: '6px', display: 'block' }}>
                    Template Body Content <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <textarea
                    rows={12}
                    required
                    placeholder="Dear {{candidate_name}},&#10;&#10;We are pleased to offer you the position of {{designation}}..."
                    className="form-control"
                    value={newTemplateForm.content}
                    onChange={(e) => setNewTemplateForm(s => ({ ...s, content: e.target.value }))}
                    style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: '0.84rem' }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setActiveMode('preview')}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm" style={{ background: 'linear-gradient(135deg, #0E7490, #0891B2)', color: '#ffffff', fontWeight: 700, border: 'none', boxShadow: '0 4px 12px rgba(14, 116, 144, 0.35)' }}>
                    <Save size={14} /> Save Template
                  </button>
                </div>
              </form>
            </div>
          )}

        </div>

        {/* 4. CLEAN BALANCED MODAL FOOTER */}
        <div
          style={{
            padding: '13px 22px',
            borderTop: '1px solid #E7ECF3',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            backgroundColor: '#FFFFFF',
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            {copiedToast ? (
              <span style={{ fontSize: '0.8rem', color: '#0E7490', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <Check size={15} /> Copied to clipboard!
              </span>
            ) : savedToProfileToast ? (
              <span style={{ fontSize: '0.8rem', color: '#0E7490', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <CheckCircle2 size={15} /> Attached to {currentEmployee?.firstName}&apos;s Profile!
              </span>
            ) : sendStatus ? (
              <span style={{ fontSize: '0.8rem', color: sendStatus.type === 'success' ? '#15803D' : '#DC2626', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                {sendStatus.type === 'success' ? <CheckCircle2 size={15} /> : <X size={15} />} {sendStatus.message}
              </span>
            ) : currentEmployee?.email ? (
              <span style={{ fontSize: '0.76rem', color: '#64748B', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Mail size={13} color="#94A3B8" />
                <span>{currentEmployee.email}</span>
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleCopy}
              title="Copy Letter Text"
              style={{
                height: '36px',
                padding: '0 13px',
                borderRadius: '10px',
                border: '1px solid #E2E8F0',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <Copy size={14} color="#64748B" /> Copy Text
            </button>

            <button
              type="button"
              onClick={handlePrintPDF}
              title="Print Offer Letter"
              style={{
                height: '36px',
                padding: '0 13px',
                borderRadius: '10px',
                border: '1px solid #E2E8F0',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <Printer size={14} color="#64748B" /> Print
            </button>

            <button
              type="button"
              onClick={handleSendOfferEmail}
              disabled={isSendingOffer || !currentEmployee?.email}
              title="Send official offer letter with PDF attachment via verified company email"
              style={{
                height: '36px',
                padding: '0 14px',
                borderRadius: '10px',
                border: '1px solid #0E7490',
                backgroundColor: '#ECFEFF',
                color: '#0E7490',
                fontSize: '0.8rem',
                fontWeight: 700,
                cursor: (isSendingOffer || !currentEmployee?.email) ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                opacity: (isSendingOffer || !currentEmployee?.email) ? 0.55 : 1
              }}
            >
              <Send size={14} /> {isSendingOffer ? 'Sending...' : 'Send Email'}
            </button>

            <button
              type="button"
              onClick={handleDownloadPDF}
              style={{
                height: '36px',
                padding: '0 16px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#0E7490',
                color: '#FFFFFF',
                fontSize: '0.8rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 6px rgba(14, 116, 144, 0.25)'
              }}
            >
              <Download size={14} /> Download PDF
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
