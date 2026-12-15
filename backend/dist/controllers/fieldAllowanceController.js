import { fieldAllowanceService } from '../services/fieldAllowanceService.js';
import { fieldAllowanceCancelSchema, fieldAllowanceCompleteWithoutClaimSchema, fieldAllowanceConfirmBalanceSchema, fieldAllowanceDailyReportSchema, fieldAllowanceDecisionSchema, fieldAllowanceDistributionSchema, fieldAllowanceRequestSchema, fieldAllowanceSubmitBalanceSchema, } from '../validators/fieldAllowanceValidators.js';
const notFound = (res, message) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message, details: [] } });
const extractIdempotencyKey = (req, bodyKey) => {
    const headerKey = req.header('idempotency-key') || req.header('x-idempotency-key');
    const raw = (bodyKey || headerKey || '').trim();
    return raw.length >= 4 ? raw.slice(0, 128) : null;
};
export class FieldAllowanceController {
    async create(req, res, next) {
        try {
            const payload = fieldAllowanceRequestSchema.parse(req.body);
            const idempotencyKey = extractIdempotencyKey(req, payload.idempotencyKey);
            const data = await fieldAllowanceService.create(req.user, {
                ...payload,
                idempotencyKey,
            });
            const message = !payload.submit
                ? 'Draft saved'
                : payload.advanceRequired
                    ? 'Advance request submitted for approval'
                    : payload.initialExpense
                        ? 'Finance and Claims visit and initial expense submitted for CEO/HR approval'
                        : 'Field visit created and active immediately';
            res.status(201).json({ success: true, data, message });
        }
        catch (error) {
            next(error);
        }
    }
    async update(req, res, next) {
        try {
            const payload = fieldAllowanceRequestSchema.parse(req.body);
            const data = await fieldAllowanceService.update(req.user, String(req.params.id), payload);
            if (!data) {
                notFound(res, 'Editable Finance and Claims request not found');
                return;
            }
            res.json({ success: true, data, message: payload.submit ? 'Request updated and submitted' : 'Draft saved' });
        }
        catch (error) {
            next(error);
        }
    }
    async cancel(req, res, next) {
        try {
            const payload = fieldAllowanceCancelSchema.parse(req.body || {});
            const data = await fieldAllowanceService.cancel(req.user, String(req.params.id), payload.reason);
            if (!data) {
                notFound(res, 'Finance and Claims visit not found');
                return;
            }
            res.json({ success: true, data, message: 'Field visit cancelled' });
        }
        catch (error) {
            next(error);
        }
    }
    async list(req, res, next) {
        try {
            const data = await fieldAllowanceService.list(req.user, {
                status: req.query.status,
                department: req.query.department,
                search: req.query.search,
                scope: req.query.scope === 'mine' ? 'mine' : undefined,
            });
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    async detail(req, res, next) {
        try {
            const data = await fieldAllowanceService.detail(req.user, String(req.params.id));
            if (!data) {
                notFound(res, 'Finance and Claims visit not found');
                return;
            }
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    async decide(req, res, next) {
        try {
            const payload = fieldAllowanceDecisionSchema.parse(req.body);
            const data = await fieldAllowanceService.decide(req.user, String(req.params.id), payload);
            if (!data) {
                notFound(res, 'Pending Finance and Claims request not found');
                return;
            }
            res.json({ success: true, data, message: `Request ${payload.decision.toLowerCase().replace('_', ' ')}` });
        }
        catch (error) {
            next(error);
        }
    }
    async distribute(req, res, next) {
        try {
            const payload = fieldAllowanceDistributionSchema.parse(req.body);
            const idempotencyKey = extractIdempotencyKey(req, payload.idempotencyKey);
            const result = await fieldAllowanceService.distribute(req.user, String(req.params.id), {
                ...payload,
                idempotencyKey,
            });
            if (!result) {
                notFound(res, 'Approved Finance and Claims request not found');
                return;
            }
            res.status(result.duplicate ? 200 : 201).json({
                success: true,
                data: result.distribution,
                duplicate: result.duplicate,
                message: result.duplicate
                    ? 'Payment confirmation already recorded'
                    : result.distribution.transaction_type === 'REIMBURSEMENT_PAYMENT'
                        ? 'Reimbursement payment confirmed'
                        : 'Advance distribution recorded',
            });
        }
        catch (error) {
            next(error);
        }
    }
    async reimburse(req, res, next) {
        try {
            const payload = fieldAllowanceDistributionSchema.parse({
                ...req.body,
                transactionType: 'REIMBURSEMENT_PAYMENT',
            });
            const idempotencyKey = extractIdempotencyKey(req, payload.idempotencyKey);
            const result = await fieldAllowanceService.distribute(req.user, String(req.params.id), {
                ...payload,
                transactionType: 'REIMBURSEMENT_PAYMENT',
                idempotencyKey,
            });
            if (!result) {
                notFound(res, 'Approved reimbursement claim not found');
                return;
            }
            res.status(result.duplicate ? 200 : 201).json({
                success: true,
                data: result.distribution,
                duplicate: result.duplicate,
                message: result.duplicate ? 'Reimbursement confirmation already recorded' : 'Reimbursement payment confirmed',
            });
        }
        catch (error) {
            next(error);
        }
    }
    async addDailyReport(req, res, next) {
        try {
            const payload = fieldAllowanceDailyReportSchema.parse(req.body);
            const data = await fieldAllowanceService.addDailyReport(req.user, String(req.params.id), payload);
            res.status(201).json({ success: true, data, message: 'Daily expense added' });
        }
        catch (error) {
            next(error);
        }
    }
    async updateDailyReport(req, res, next) {
        try {
            const payload = fieldAllowanceDailyReportSchema.parse(req.body);
            const data = await fieldAllowanceService.updateDailyReport(req.user, String(req.params.id), String(req.params.reportId), payload);
            if (!data) {
                notFound(res, 'Daily expense entry not found');
                return;
            }
            res.json({ success: true, data, message: 'Daily expense updated' });
        }
        catch (error) {
            next(error);
        }
    }
    async deleteDailyReport(req, res, next) {
        try {
            const deleted = await fieldAllowanceService.deleteDailyReport(req.user, String(req.params.id), String(req.params.reportId));
            if (!deleted) {
                notFound(res, 'Daily expense entry not found');
                return;
            }
            res.json({ success: true, data: { deleted: true }, message: 'Daily expense deleted' });
        }
        catch (error) {
            next(error);
        }
    }
    async complete(req, res, next) {
        try {
            const data = await fieldAllowanceService.complete(req.user, String(req.params.id));
            if (!data) {
                notFound(res, 'Active Finance and Claims visit not found');
                return;
            }
            res.json({ success: true, data, message: 'Field visit completed and submitted for review' });
        }
        catch (error) {
            next(error);
        }
    }
    async completeWithoutClaim(req, res, next) {
        try {
            const payload = fieldAllowanceCompleteWithoutClaimSchema.parse(req.body || {});
            const data = await fieldAllowanceService.completeWithoutClaim(req.user, String(req.params.id), payload);
            if (!data) {
                notFound(res, 'Active Finance and Claims visit not found');
                return;
            }
            res.json({ success: true, data, message: 'Field visit closed as Completed — No Claim' });
        }
        catch (error) {
            next(error);
        }
    }
    async submitBalance(req, res, next) {
        try {
            const payload = fieldAllowanceSubmitBalanceSchema.parse(req.body || {});
            const data = await fieldAllowanceService.submitBalance(req.user, String(req.params.id), payload);
            if (!data) {
                notFound(res, 'Finance and Claims visit not found');
                return;
            }
            res.json({ success: true, data, message: 'Balance return initiated to Accounts' });
        }
        catch (error) {
            next(error);
        }
    }
    async confirmBalance(req, res, next) {
        try {
            const payload = fieldAllowanceConfirmBalanceSchema.parse(req.body || {});
            const idempotencyKey = extractIdempotencyKey(req, payload.idempotencyKey);
            const result = await fieldAllowanceService.confirmBalance(req.user, String(req.params.id), {
                ...payload,
                idempotencyKey,
            });
            if (!result) {
                notFound(res, 'Finance and Claims balance return not found');
                return;
            }
            res.json({
                success: true,
                data: result.request,
                duplicate: result.duplicate,
                message: result.duplicate ? 'Balance return confirmation already recorded' : 'Balance receipt confirmed by Accounts',
            });
        }
        catch (error) {
            next(error);
        }
    }
    async history(req, res, next) {
        try {
            const data = await fieldAllowanceService.history(req.user, {
                search: req.query.search,
                startDate: req.query.startDate,
                endDate: req.query.endDate,
                transactionType: req.query.transactionType,
            });
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    async summary(req, res, next) {
        try {
            res.json({ success: true, data: await fieldAllowanceService.summary(req.user) });
        }
        catch (error) {
            next(error);
        }
    }
}
export const fieldAllowanceController = new FieldAllowanceController();
//# sourceMappingURL=fieldAllowanceController.js.map