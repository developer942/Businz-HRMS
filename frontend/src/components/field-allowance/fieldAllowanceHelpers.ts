import type {
  FieldAllowanceCategory,
  FieldAllowanceDetail,
  FieldAllowanceRequest,
  FieldAllowanceStatus,
  FieldAllowanceTransactionType,
} from '../../types/fieldAllowance';

export const STATUS_LABELS: Record<FieldAllowanceStatus, string> = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Pending Advance Approval',
  PENDING_ADVANCE_APPROVAL: 'Pending Advance Approval',
  CORRECTION_REQUESTED: 'Correction Requested',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  APPROVED: 'Pending Distribution',
  PENDING_DISTRIBUTION: 'Pending Distribution',
  AMOUNT_DISTRIBUTED: 'Advance Distributed',
  ACTIVE_VISIT: 'Active Visit',
  IN_PROGRESS: 'Active Visit',
  CLAIM_SUBMITTED: 'Claim Submitted',
  PENDING_SETTLEMENT_VERIFICATION: 'Settlement Verification',
  PENDING_REIMBURSEMENT: 'Pending Reimbursement',
  PENDING_RETURN: 'Pending Return to Accounts',
  COMPLETED: 'Completed',
  COMPLETED_NO_CLAIM: 'Completed — No Claim',
  SETTLED: 'Settled',
};

export const CATEGORY_OPTIONS: Array<{ value: FieldAllowanceCategory; label: string }> = [
  { value: 'TRAVEL', label: 'Travel' },
  { value: 'FOOD', label: 'Food' },
  { value: 'ROOM', label: 'Room / Accommodation' },
  { value: 'BUS', label: 'Bus' },
  { value: 'TRAIN', label: 'Train' },
  { value: 'TAXI_AUTO', label: 'Taxi / Auto' },
  { value: 'FUEL', label: 'Fuel' },
  { value: 'PARKING', label: 'Parking' },
  { value: 'TOLL', label: 'Toll' },
  { value: 'OTHER', label: 'Other' },
];

export const getCategoryLabel = (category: string): string => {
  if (category === 'TAXI_AUTO' || category === 'TAXI') return 'Taxi / Auto';
  if (category === 'ROOM') return 'Room / Accommodation';
  const found = CATEGORY_OPTIONS.find((c) => c.value === category);
  return found ? found.label : category;
};

export const getTransactionTypeLabel = (type?: FieldAllowanceTransactionType | string): string => {
  switch (type) {
    case 'REIMBURSEMENT_PAYMENT':
      return 'Reimbursement Paid';
    case 'BALANCE_RETURN_RECEIPT':
      return 'Balance Return Received';
    default:
      return 'Advance Distributed';
  }
};

export const getStatusPillClass = (status: FieldAllowanceStatus): string => {
  switch (status) {
    case 'PENDING_APPROVAL':
    case 'PENDING_ADVANCE_APPROVAL':
    case 'CLAIM_SUBMITTED':
    case 'PENDING_SETTLEMENT_VERIFICATION':
    case 'PENDING_RETURN':
    case 'CORRECTION_REQUESTED':
      return 'warning';
    case 'APPROVED':
    case 'PENDING_DISTRIBUTION':
    case 'AMOUNT_DISTRIBUTED':
    case 'PENDING_REIMBURSEMENT':
      return 'info';
    case 'ACTIVE_VISIT':
    case 'IN_PROGRESS':
      return 'purple';
    case 'SETTLED':
      return 'success';
    case 'COMPLETED':
    case 'COMPLETED_NO_CLAIM':
      return 'neutral';
    case 'REJECTED':
    case 'CANCELLED':
      return 'danger';
    default:
      return 'neutral';
  }
};

export const formatInr = (value: number | string | undefined | null): string => {
  const num = Number(value || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return num < 0 ? `-₹${abs}` : `₹${abs}`;
};

export const formatSignedInr = (value: number | string | undefined | null): string => {
  const num = Number(value || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (num < 0) return `-₹${abs}`;
  if (num > 0) return `+₹${abs}`;
  return `₹0.00`;
};

export const todayIso = (): string => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

export const generateIdempotencyKey = (prefix: string, requestId: string): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${requestId.slice(0, 8)}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${requestId.slice(0, 8)}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

export const isPendingReviewStatus = (status: FieldAllowanceStatus): boolean =>
  ['PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL', 'CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION'].includes(
    status
  );

export const isActiveVisitStatus = (status: FieldAllowanceStatus): boolean =>
  ['ACTIVE_VISIT', 'AMOUNT_DISTRIBUTED', 'IN_PROGRESS'].includes(status);

export const isPendingSettlementStatus = (status: FieldAllowanceStatus): boolean =>
  ['PENDING_DISTRIBUTION', 'APPROVED', 'PENDING_REIMBURSEMENT', 'PENDING_RETURN'].includes(status);

export const isClosedStatus = (status: FieldAllowanceStatus): boolean =>
  ['SETTLED', 'COMPLETED_NO_CLAIM', 'COMPLETED', 'REJECTED', 'CANCELLED'].includes(status);

export const isOwnerOfRequest = (
  request: Pick<FieldAllowanceRequest, 'employee_id'>,
  user: { id?: string; employeeId?: string }
): boolean => {
  const target = (request.employee_id || '').trim().toLowerCase();
  if (!target) return false;
  return [user.id, user.employeeId]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => v.trim().toLowerCase())
    .includes(target);
};

export const isRequestFromHrStaff = (request: Pick<FieldAllowanceRequest, 'requester_role' | 'department_name' | 'employee_name'>): boolean => {
  const role = (request.requester_role || '').trim().toLowerCase();
  const dept = (request.department_name || '').trim().toLowerCase();
  const name = (request.employee_name || '').trim().toLowerCase();
  return (
    role.includes('hr') ||
    role.includes('human') ||
    dept.includes('hr') ||
    dept.includes('human') ||
    name.includes('(hr)')
  );
};

export const canUserReviewRequest = (
  request: FieldAllowanceRequest,
  user: { id?: string; employeeId?: string; role?: string; designation?: string },
  isManagement: boolean,
  isCeo: boolean
): { allowed: boolean; reason?: string } => {
  if (!isManagement) return { allowed: false };
  if (!isPendingReviewStatus(request.status)) return { allowed: false };
  if (isOwnerOfRequest(request, user)) {
    return { allowed: false, reason: 'Self-approval is not permitted. Must be reviewed by CEO.' };
  }
  if (isRequestFromHrStaff(request) && !isCeo) {
    return { allowed: false, reason: 'HR staff claims must be approved by the CEO only.' };
  }
  return { allowed: true };
};

export interface WorkflowStepView {
  key: string;
  label: string;
  state: 'done' | 'active' | 'pending';
}

/**
 * Produces distinct progress indicators for Workflow A (No Advance) vs Workflow B (Advance Required).
 */
export const getWorkflowSteps = (detail: FieldAllowanceDetail): WorkflowStepView[] => {
  const s = detail.status;
  const reportCount = detail.daily_reports?.length || 0;

  if (!detail.advance_required) {
    // Workflow A: Active Visit -> Daily Expenses -> Claim Submitted -> Approved -> Pending Reimbursement -> Settled
    if (s === 'COMPLETED_NO_CLAIM') {
      return [
        { key: 'active', label: '1. Active Visit', state: 'done' },
        { key: 'noclaim', label: '2. Completed — No Claim', state: 'done' },
      ];
    }
    const submitted = ['CLAIM_SUBMITTED', 'PENDING_REIMBURSEMENT', 'SETTLED'].includes(s);
    const approved = ['PENDING_REIMBURSEMENT', 'SETTLED'].includes(s) || detail.expense_claim_status === 'APPROVED';
    const settled = s === 'SETTLED';

    return [
      {
        key: 'active',
        label: '1. Active Visit',
        state: s === 'ACTIVE_VISIT' ? 'active' : 'done',
      },
      {
        key: 'expenses',
        label: `2. Expenses (${reportCount})`,
        state: submitted ? 'done' : reportCount > 0 || s === 'IN_PROGRESS' ? 'active' : 'pending',
      },
      {
        key: 'submitted',
        label: '3. Claim Submitted',
        state: approved ? 'done' : s === 'CLAIM_SUBMITTED' ? 'active' : 'pending',
      },
      {
        key: 'approved',
        label: '4. Approved',
        state: settled ? 'done' : s === 'PENDING_REIMBURSEMENT' ? 'done' : 'pending',
      },
      {
        key: 'reimb',
        label: '5. Reimbursement',
        state: settled ? 'done' : s === 'PENDING_REIMBURSEMENT' ? 'active' : 'pending',
      },
      {
        key: 'settled',
        label: '6. Settled',
        state: settled ? 'done' : 'pending',
      },
    ];
  }

  // Workflow B: Advance Request -> Advance Approved -> Distributed -> Active Visit -> Verification -> Settlement -> Settled
  const advApproved =
    detail.advance_approval_status === 'APPROVED' ||
    [
      'APPROVED',
      'PENDING_DISTRIBUTION',
      'AMOUNT_DISTRIBUTED',
      'IN_PROGRESS',
      'PENDING_SETTLEMENT_VERIFICATION',
      'PENDING_REIMBURSEMENT',
      'PENDING_RETURN',
      'COMPLETED',
      'SETTLED',
    ].includes(s);
  const distributed = detail.allocated_amount > 0;
  const submittedFinal = [
    'PENDING_SETTLEMENT_VERIFICATION',
    'PENDING_REIMBURSEMENT',
    'PENDING_RETURN',
    'SETTLED',
  ].includes(s);
  const verified = ['PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'SETTLED'].includes(s);
  const settled = s === 'SETTLED';

  return [
    {
      key: 'adv_req',
      label: '1. Advance Request',
      state: ['PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL', 'DRAFT'].includes(s) ? 'active' : 'done',
    },
    {
      key: 'adv_dist',
      label: '2. Advance Distributed',
      state: distributed ? 'done' : advApproved ? 'active' : 'pending',
    },
    {
      key: 'expenses',
      label: `3. Expenses (${reportCount})`,
      state: submittedFinal ? 'done' : distributed ? 'active' : 'pending',
    },
    {
      key: 'verify',
      label: '4. Verification',
      state: verified ? 'done' : s === 'PENDING_SETTLEMENT_VERIFICATION' ? 'active' : 'pending',
    },
    {
      key: 'settlement',
      label:
        s === 'PENDING_RETURN'
          ? '5. Return Balance'
          : s === 'PENDING_REIMBURSEMENT'
          ? '5. Reimbursement'
          : '5. Settlement',
      state: settled ? 'done' : ['PENDING_RETURN', 'PENDING_REIMBURSEMENT'].includes(s) ? 'active' : 'pending',
    },
    {
      key: 'settled',
      label: '6. Settled',
      state: settled ? 'done' : 'pending',
    },
  ];
};

export async function compressImageFile(file: File, maxDimension = 1600, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image'));
      img.onload = () => {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(e.target?.result || ''));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(e.target?.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export async function readReceiptFile(file: File): Promise<{ dataUrl: string; name: string }> {
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Receipt file must be 10 MB or smaller.');
  }
  const type = (file.type || '').toLowerCase();
  if (type.startsWith('image/')) {
    const dataUrl = await compressImageFile(file, 1600, 0.82);
    return { dataUrl, name: file.name };
  }
  if (type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    if (file.size > 6 * 1024 * 1024) {
      throw new Error('PDF receipt must be 6 MB or smaller.');
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read PDF file.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
    return { dataUrl, name: file.name };
  }
  throw new Error('Unsupported format. Upload an image (JPG/PNG) or PDF.');
}
