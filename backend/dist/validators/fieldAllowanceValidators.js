import { z } from 'zod';
import { FIELD_ALLOWANCE_CATEGORIES } from '../types/fieldAllowance.js';
const cleanOptional = z.string().trim().max(500).optional().nullable();
const nonNegativeMoney = z.coerce.number().finite().min(0).max(100_000_000);
const positiveMoney = z.coerce.number().finite().positive('Amount must be greater than 0').max(100_000_000);
const optionalIdempotencyKey = z.string().trim().min(4).max(128).optional().nullable();
const isValidProofPayload = (value) => {
    const trimmed = value.trim();
    if (trimmed.length < 5)
        return false;
    if (trimmed.startsWith('data:image/') || trimmed.startsWith('data:application/pdf')) {
        const commaIdx = trimmed.indexOf(',');
        return commaIdx > 10 && trimmed.slice(commaIdx + 1).trim().length >= 8;
    }
    if (/^https?:\/\/\S+/i.test(trimmed) || trimmed.startsWith('/')) {
        return true;
    }
    return false;
};
export const fieldAllowanceInitialExpenseSchema = z.object({
    expenseDate: z.string().date().optional(),
    category: z.enum(FIELD_ALLOWANCE_CATEGORIES, {
        errorMap: () => ({ message: 'Select a valid expense category' }),
    }),
    amount: positiveMoney,
    description: z.string().trim().min(2, 'Expense description must be at least 2 characters').max(500),
    attachmentPath: z
        .string({ required_error: 'Bill / receipt proof is mandatory for the initial expense claim' })
        .trim()
        .min(5, 'Bill / receipt proof is mandatory for the initial expense claim')
        .max(15_000_000, 'Proof payload exceeds maximum size limit')
        .refine(isValidProofPayload, 'Invalid bill / receipt proof. Upload an image (JPG/PNG) or PDF.'),
});
export const fieldAllowanceRequestSchema = z.object({
    purpose: z.string().trim().min(3, 'Purpose must be at least 3 characters').max(200),
    customerSiteName: z.string().trim().max(200).optional().nullable(),
    destination: z.string().trim().min(2, 'Destination must be at least 2 characters').max(200),
    startDate: z.string().date(),
    endDate: z.string().date(),
    travelMode: z.string().trim().max(100).optional().nullable(),
    description: cleanOptional,
    advanceRequired: z.boolean(),
    requestedAmount: nonNegativeMoney.default(0),
    submit: z.boolean().default(true),
    idempotencyKey: optionalIdempotencyKey,
    initialExpense: fieldAllowanceInitialExpenseSchema.optional().nullable(),
}).superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endDate'], message: 'End date cannot be before start date' });
    }
    if (!data.advanceRequired && data.requestedAmount !== 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['requestedAmount'], message: 'Requested amount must be 0 when no advance is required' });
    }
    if (data.advanceRequired && data.requestedAmount <= 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['requestedAmount'], message: 'Enter a requested amount when advance is required' });
    }
    if (data.advanceRequired && data.initialExpense) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['initialExpense'],
            message: 'Initial expense claim is only allowed when Advance Required is No',
        });
    }
    if (!data.advanceRequired && data.initialExpense?.expenseDate) {
        if (data.initialExpense.expenseDate < data.startDate ||
            data.initialExpense.expenseDate > data.endDate) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['initialExpense', 'expenseDate'],
                message: 'Initial expense date must fall within the visit start and end dates',
            });
        }
    }
});
export const fieldAllowanceItemDecisionSchema = z.object({
    reportId: z.string().uuid('Invalid daily expense ID'),
    decision: z.enum(['APPROVED', 'REJECTED', 'CORRECTION_REQUESTED']),
    approvedAmount: nonNegativeMoney.optional(),
    remarks: cleanOptional,
}).superRefine((data, ctx) => {
    if (data.decision !== 'APPROVED' && !data.remarks?.trim()) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['remarks'],
            message: 'Reason is required when rejecting or requesting correction on an expense item',
        });
    }
});
export const fieldAllowanceDecisionSchema = z.object({
    decision: z.enum(['APPROVED', 'REJECTED', 'CORRECTION_REQUESTED']),
    approvedAmount: nonNegativeMoney.optional(),
    remarks: cleanOptional,
    itemDecisions: z.array(fieldAllowanceItemDecisionSchema).optional(),
}).superRefine((data, ctx) => {
    if (data.decision !== 'APPROVED' && !data.remarks?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['remarks'], message: 'Remarks are required for rejection or correction' });
    }
});
export const fieldAllowanceDistributionSchema = z.object({
    distributedAmount: positiveMoney,
    distributionDate: z.string().date(),
    paymentMethod: z.string().trim().min(2).max(100),
    referenceNumber: z.string().trim().max(150).optional().nullable(),
    paymentProofPath: z.string().trim().max(15_000_000).optional().nullable(),
    remarks: cleanOptional,
    idempotencyKey: optionalIdempotencyKey,
    transactionType: z.enum(['ADVANCE_DISTRIBUTION', 'REIMBURSEMENT_PAYMENT']).optional(),
}).superRefine((data, ctx) => {
    if (data.paymentMethod.trim().toLowerCase() !== 'cash') {
        if (!data.paymentProofPath?.trim()) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paymentProofPath'], message: 'Payment proof is required for non-cash distribution' });
        }
        else if (!isValidProofPayload(data.paymentProofPath)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paymentProofPath'], message: 'Invalid payment proof file. Please upload a valid image or PDF.' });
        }
    }
});
export const fieldAllowanceDailyReportSchema = z.object({
    expenseDate: z.string().date(),
    category: z.enum(FIELD_ALLOWANCE_CATEGORIES),
    amount: positiveMoney,
    description: z.string().trim().min(2, 'Description must be at least 2 characters').max(500),
    attachmentPath: z
        .string({ required_error: 'Proof / receipt attachment is mandatory for every daily expense' })
        .trim()
        .min(5, 'Proof / receipt attachment is mandatory for every daily expense')
        .max(15_000_000, 'Proof payload exceeds maximum size limit')
        .refine(isValidProofPayload, 'Invalid bill / receipt proof. Upload an image (JPG/PNG) or PDF.'),
});
export const fieldAllowanceCompleteWithoutClaimSchema = z.object({
    confirmNoClaim: z.literal(true, {
        errorMap: () => ({ message: 'Explicit confirmation is required to complete a visit without claim' }),
    }),
    reason: cleanOptional,
});
export const fieldAllowanceCancelSchema = z.object({
    reason: z.string().trim().min(3, 'Please provide a reason for cancelling this visit').max(500),
});
export const fieldAllowanceSubmitBalanceSchema = z.object({
    amount: positiveMoney.optional(),
    paymentMethod: z.string().trim().min(2).max(100).optional().default('Cash'),
    referenceNumber: z.string().trim().max(150).optional().nullable(),
    paymentProofPath: z.string().trim().max(15_000_000).optional().nullable(),
    remarks: cleanOptional,
});
export const fieldAllowanceConfirmBalanceSchema = z.object({
    amountReceived: positiveMoney.optional(),
    receiptDate: z.string().date().optional(),
    paymentMethod: z.string().trim().min(2).max(100).optional().nullable(),
    referenceNumber: z.string().trim().max(150).optional().nullable(),
    paymentProofPath: z.string().trim().max(15_000_000).optional().nullable(),
    remarks: cleanOptional,
    idempotencyKey: optionalIdempotencyKey,
});
//# sourceMappingURL=fieldAllowanceValidators.js.map