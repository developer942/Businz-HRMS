import { ZodError } from 'zod';
import { PayrollConfigurationError } from '../services/calculationEngine.js';
const DB_UNAVAILABLE_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EPIPE',
    'EHOSTUNREACH',
    '57P01',
    '57P02',
    '57P03',
    '08000',
    '08001',
    '08003',
    '08004',
    '08006',
    '08P01',
]);
export function isDatabaseConnectionError(err) {
    if (!err || typeof err !== 'object')
        return false;
    const anyErr = err;
    if (typeof anyErr.code === 'string' && DB_UNAVAILABLE_CODES.has(anyErr.code.toUpperCase())) {
        return true;
    }
    const msg = typeof anyErr.message === 'string' ? anyErr.message : '';
    if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|Connection terminated unexpectedly|Connection terminated due to connection timeout|timeout exceeded when trying to connect|timeout expired|the database system is shutting down|the database system is starting up|Cannot connect to the database/i.test(msg)) {
        return true;
    }
    if (Array.isArray(anyErr.errors) && anyErr.errors.some((sub) => isDatabaseConnectionError(sub))) {
        return true;
    }
    if (anyErr.cause && isDatabaseConnectionError(anyErr.cause)) {
        return true;
    }
    return false;
}
export const errorHandler = (err, req, res, _next) => {
    if (isDatabaseConnectionError(err)) {
        const requestPath = typeof req?.originalUrl === 'string' ? req.originalUrl : '';
        console.error('[DatabaseUnavailable]', {
            path: requestPath,
            code: err?.code,
            message: err instanceof Error ? err.message : String(err),
        });
        res.status(503).json({
            success: false,
            error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'Cannot connect to the database. Please try again.',
                details: [],
            },
        });
        return;
    }
    if (err instanceof PayrollConfigurationError) {
        res.status(422).json({
            success: false,
            error: {
                code: err.code,
                message: err.message,
                details: err.details,
            },
        });
        return;
    }
    if (err instanceof ZodError) {
        res.status(422).json({
            success: false,
            error: {
                code: 'VALIDATION_ERROR',
                message: 'Request payload validation failed',
                details: err.issues.map(i => ({
                    field: i.path.join('.'),
                    message: i.message,
                })),
            },
        });
        return;
    }
    if (err instanceof Error) {
        const typed = err;
        const rawMessage = err.message || 'An unexpected error occurred';
        const isPostgresError = (typeof typed.code === 'string' && /^[0-9A-Z]{5}$/.test(typed.code)) ||
            /could not create unique index|unique constraint|idx_|uq_|violates|relation .* does not exist|column .* does not exist|syntax error at or near/i.test(rawMessage);
        if (isPostgresError) {
            const requestPath = typeof req?.originalUrl === 'string' ? req.originalUrl : '';
            console.error('[DatabaseError]', {
                code: typed.code,
                constraint: typed.constraint,
                table: typed.table,
                detail: typed.detail,
                path: requestPath,
                message: rawMessage,
            });
            const isUniqueViolation = typed.code === '23505' || /unique constraint|unique index/i.test(rawMessage);
            if (isUniqueViolation) {
                const constraintText = `${typed.constraint || ''} ${typed.table || ''} ${rawMessage}`.toLowerCase();
                let conflictCode = 'DUPLICATE_RECORD_CONFLICT';
                let conflictMessage = 'A record with these details already exists. Please refresh and check for duplicate values.';
                if (/employees_email|email_unique|email_key|\(email\)/i.test(constraintText)) {
                    conflictCode = 'DUPLICATE_EMAIL';
                    conflictMessage = 'Email ID is already assigned to another employee.';
                }
                else if (/employees_employee_id|employee_id_key|\(employee_id\)/i.test(constraintText) && !/shift|attendance|weekly_off|payroll/i.test(constraintText)) {
                    conflictCode = 'DUPLICATE_EMPLOYEE_CODE';
                    conflictMessage = 'Employee ID is already assigned to another employee.';
                }
                else if (/attendance|punch|idempotency_key|unique_employee_shift_date/i.test(constraintText) || /\/attendance\b/i.test(requestPath)) {
                    conflictMessage =
                        'This attendance or record update has already been saved. Please refresh and check your status.';
                }
                else if (/shift_assignment|unique_shift_employee/i.test(constraintText)) {
                    conflictMessage =
                        'A shift assignment conflict occurred for this effective date. Please refresh and try saving again.';
                }
                else if (/crm_contacts|phone_normalized/i.test(constraintText)) {
                    conflictMessage =
                        'This phone number conflicts with an existing contact record. Please verify the phone number and try again.';
                }
                else if (/departments/i.test(constraintText)) {
                    conflictMessage =
                        'This department name or code already exists. Please select the existing department and try again.';
                }
                else if (/assets_serial|assets_asset_tag/i.test(constraintText)) {
                    conflictMessage = 'An asset with this tag or serial number already exists.';
                }
                res.status(409).json({
                    success: false,
                    error: {
                        code: conflictCode,
                        message: conflictMessage,
                        details: [],
                    },
                });
                return;
            }
            res.status(500).json({
                success: false,
                error: {
                    code: 'DATABASE_OPERATION_FAILED',
                    message: 'Unable to complete the database operation right now. Please try again.',
                    details: [],
                },
            });
            return;
        }
        const isNotFound = rawMessage.toLowerCase().includes('not found');
        const isConflict = rawMessage.toLowerCase().includes('already exists');
        const statusCode = typed.statusCode || (isNotFound ? 404 : isConflict ? 409 : 400);
        res.status(statusCode).json({
            success: false,
            error: {
                code: typed.code || (isNotFound ? 'NOT_FOUND' : isConflict ? 'CONFLICT' : 'BAD_REQUEST'),
                message: err.message,
                ...(typed.currentVersion !== undefined ? { currentVersion: typed.currentVersion } : {}),
                ...(typed.conflictingFields !== undefined ? { conflictingFields: typed.conflictingFields } : {}),
                ...(typed.latestEmployee !== undefined ? { latestEmployee: typed.latestEmployee } : {}),
                details: typed.currentVersion === undefined && typed.conflictingFields === undefined
                    ? []
                    : [
                        {
                            ...(typed.currentVersion !== undefined ? { currentVersion: typed.currentVersion } : {}),
                            ...(typed.conflictingFields !== undefined ? { conflictingFields: typed.conflictingFields } : {}),
                        },
                    ],
            },
        });
        return;
    }
    res.status(500).json({
        success: false,
        error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: 'An unexpected server error occurred',
            details: [],
        },
    });
};
//# sourceMappingURL=errorHandler.js.map