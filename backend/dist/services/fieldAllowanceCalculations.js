export const roundMoney = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
/**
 * Pure financial state calculator implementing Section 4 of BUSINZ Finance & Claims spec:
 * - Allocated Amount = Sum of Confirmed Advance Disbursements ONLY (never altered by spending/reimbursements)
 * - Spent Amount = Sum of Recorded Expenses
 * - Current Balance = Allocated Amount - Spent Amount (signed; negative balances preserved with minus sign)
 * - Approved Settlement Balance = Confirmed Advance Disbursements - Approved Expense Total
 * - Outstanding Reimbursement & Balance Return obligations tracked independently of spending balance
 */
export function computeTripFinancials(input) {
    const allocated = roundMoney(Math.max(0, input.confirmedAdvanceDisbursed));
    const spent = roundMoney(Math.max(0, input.totalSpent));
    const approvedAdvance = input.advanceRequired
        ? roundMoney(Math.max(0, input.approvedAdvanceAmount))
        : 0;
    const approvedExpense = roundMoney(Math.max(0, input.approvedExpenseAmount));
    const reimbursed = roundMoney(Math.max(0, input.confirmedReimbursed));
    const confirmedReturned = roundMoney(Math.max(0, input.confirmedReturned));
    // Signed spending balance: Allocated - Spent (never clamped to 0!)
    const balance = roundMoney(allocated - spent);
    // Settlement calculations use Verified Approved Expense Total once approved
    const isVerified = input.expenseClaimStatus === 'APPROVED';
    const effectiveExpenseForSettlement = isVerified ? approvedExpense : spent;
    const approvedSettlementBalance = roundMoney(allocated - effectiveExpenseForSettlement);
    const reimbursementDue = isVerified && approvedSettlementBalance < 0
        ? roundMoney(Math.abs(approvedSettlementBalance))
        : 0;
    const returnDue = isVerified && approvedSettlementBalance > 0
        ? roundMoney(approvedSettlementBalance)
        : 0;
    const outstandingReimbursement = roundMoney(Math.max(0, reimbursementDue - reimbursed));
    const outstandingReturn = roundMoney(Math.max(0, returnDue - confirmedReturned));
    const advanceRemainingToDistribute = input.advanceRequired
        ? roundMoney(Math.max(0, approvedAdvance - allocated))
        : 0;
    return {
        allocated_amount: allocated,
        total_spent: spent,
        approved_expense_amount: approvedExpense,
        reimbursed_amount: reimbursed,
        confirmed_returned_amount: confirmedReturned,
        balance,
        approved_settlement_balance: approvedSettlementBalance,
        reimbursement_due: reimbursementDue,
        outstanding_reimbursement: outstandingReimbursement,
        return_due: returnDue,
        outstanding_return: outstandingReturn,
        advance_remaining_to_distribute: advanceRemainingToDistribute,
    };
}
/**
 * Determines the exact next workflow status after CEO/HR verifies final expenses.
 */
export function resolvePostVerificationTransition(input) {
    const allocated = roundMoney(Math.max(0, input.allocatedAmount));
    const approvedExpense = roundMoney(Math.max(0, input.approvedExpenseTotal));
    const settlementBalance = roundMoney(allocated - approvedExpense);
    if (settlementBalance < 0) {
        const due = roundMoney(Math.abs(settlementBalance));
        const remaining = roundMoney(Math.max(0, due - roundMoney(input.confirmedReimbursed)));
        if (remaining <= 0) {
            return {
                status: 'SETTLED',
                settlementStatus: 'SETTLED',
                settlementBalance,
                reimbursementDue: due,
                returnDue: 0,
            };
        }
        return {
            status: 'PENDING_REIMBURSEMENT',
            settlementStatus: input.confirmedReimbursed > 0 ? 'PARTIALLY_SETTLED' : 'PENDING_REIMBURSEMENT',
            settlementBalance,
            reimbursementDue: due,
            returnDue: 0,
        };
    }
    if (settlementBalance > 0) {
        const due = roundMoney(settlementBalance);
        const remaining = roundMoney(Math.max(0, due - roundMoney(input.confirmedReturned)));
        if (remaining <= 0) {
            return {
                status: 'SETTLED',
                settlementStatus: 'SETTLED',
                settlementBalance,
                reimbursementDue: 0,
                returnDue: due,
            };
        }
        return {
            status: 'PENDING_RETURN',
            settlementStatus: input.confirmedReturned > 0 ? 'PARTIALLY_SETTLED' : 'PENDING_RETURN',
            settlementBalance,
            reimbursementDue: 0,
            returnDue: due,
        };
    }
    // Exact match: Confirmed Advance === Verified Approved Expenses (₹0 transfer needed after verification)
    return {
        status: 'SETTLED',
        settlementStatus: 'SETTLED',
        settlementBalance: 0,
        reimbursementDue: 0,
        returnDue: 0,
    };
}
/**
 * Derives consistent 5-dimension workflow status fields from persisted columns + legacy fallback.
 */
export function deriveWorkflowDimensions(row) {
    const status = row.status;
    const adv = Boolean(row.advance_required);
    const trip_status = row.trip_status || (status === 'CANCELLED'
        ? 'CANCELLED'
        : status === 'COMPLETED_NO_CLAIM'
            ? 'COMPLETED_NO_CLAIM'
            : ['CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION', 'PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'COMPLETED', 'SETTLED'].includes(status)
                ? 'COMPLETED'
                : ['ACTIVE_VISIT', 'AMOUNT_DISTRIBUTED', 'IN_PROGRESS'].includes(status)
                    ? 'ACTIVE'
                    : 'DRAFT');
    const advance_approval_status = row.advance_approval_status || (!adv
        ? 'NOT_REQUIRED'
        : status === 'REJECTED' && row.allocated_amount <= 0
            ? 'REJECTED'
            : status === 'CORRECTION_REQUESTED' && row.allocated_amount <= 0
                ? 'CORRECTION_REQUESTED'
                : ['DRAFT', 'PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL'].includes(status)
                    ? 'PENDING'
                    : 'APPROVED');
    const advance_distribution_status = row.advance_distribution_status || (!adv
        ? 'NOT_REQUIRED'
        : row.allocated_amount >= row.approved_amount && row.approved_amount > 0
            ? 'DISTRIBUTED'
            : row.allocated_amount > 0
                ? 'PARTIALLY_DISTRIBUTED'
                : 'PENDING');
    const expense_claim_status = row.expense_claim_status || (status === 'COMPLETED_NO_CLAIM'
        ? 'NO_CLAIM'
        : ['CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION'].includes(status)
            ? 'SUBMITTED'
            : ['PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'SETTLED'].includes(status)
                ? 'APPROVED'
                : status === 'CORRECTION_REQUESTED' && (row.total_spent > 0 || !adv)
                    ? 'CORRECTION_REQUESTED'
                    : status === 'REJECTED' && (row.total_spent > 0 || !adv)
                        ? 'REJECTED'
                        : 'NOT_SUBMITTED');
    const settlement_status = row.settlement_status || (status === 'COMPLETED_NO_CLAIM'
        ? 'CLOSED_NO_CLAIM'
        : status === 'SETTLED'
            ? 'SETTLED'
            : status === 'PENDING_REIMBURSEMENT'
                ? 'PENDING_REIMBURSEMENT'
                : status === 'PENDING_RETURN'
                    ? 'PENDING_RETURN'
                    : ['CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION'].includes(status)
                        ? 'PENDING_VERIFICATION'
                        : ['REJECTED', 'CANCELLED'].includes(status)
                            ? 'NOT_APPLICABLE'
                            : 'NOT_STARTED');
    return {
        trip_status,
        advance_approval_status,
        advance_distribution_status,
        expense_claim_status,
        settlement_status,
    };
}
//# sourceMappingURL=fieldAllowanceCalculations.js.map