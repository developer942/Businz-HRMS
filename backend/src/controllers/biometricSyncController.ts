import type { Request, Response, NextFunction } from 'express';
import {
  biometricAutoMatchApplySchema,
  biometricBatchIngestSchema,
  biometricEmployeeMappingSchema,
  biometricKeyGenerateSchema,
  biometricSyncSettingsUpdateSchema,
  resolveAttendanceSourceReviewSchema,
} from '../validators/biometricSyncValidators.js';
import {
  BiometricSyncError,
  biometricSyncRepository,
} from '../repositories/biometricSyncRepository.js';
import {
  isCompanyModuleEnabled,
  MODULE_NOT_ENABLED_MESSAGE,
} from '../middleware/tenantContext.js';

const HR_ADMIN_ROLES = new Set([
  'ceo',
  'hr',
  'hr manager',
  'hr admin',
  'admin',
  'super admin',
]);

function extractSyncSecretKey(req: Request): string {
  const headerKey = req.headers['x-biometric-sync-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function resolveCompanyId(req: Request): string {
  return (
    req.tenant?.companyId ||
    req.user?.company_id ||
    req.user?.companyId ||
    'company-a'
  );
}

function resolveActor(req: Request): string {
  return (
    req.user?.employeeId ||
    req.user?.email ||
    req.user?.id ||
    'HR Admin'
  );
}

function assertHrOrCeoRole(req: Request, res: Response): boolean {
  const role = String(req.user?.role || '').trim().toLowerCase();
  if (!req.user || !HR_ADMIN_ROLES.has(role)) {
    res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Only CEO, HR, or Admin users can manage biometric sync settings and mappings.',
        details: [],
      },
    });
    return false;
  }
  return true;
}

// ============================================================================
// OFFICE PC SYNC CLIENT ENDPOINTS (Authenticated strictly by per-company key)
// ============================================================================

export const pingBiometricSync = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const rawKey = extractSyncSecretKey(req);
    if (!rawKey) {
      res.status(401).json({
        success: false,
        error: {
          code: 'BIOMETRIC_KEY_MISSING',
          message: 'Biometric sync key is required in X-Biometric-Sync-Key header.',
          details: [],
        },
      });
      return;
    }

    const auth = await biometricSyncRepository.authenticateSyncKey(rawKey);
    if (!auth) {
      res.status(401).json({
        success: false,
        error: {
          code: 'BIOMETRIC_KEY_INVALID',
          message: 'Invalid or revoked biometric sync key.',
          details: [],
        },
      });
      return;
    }

    if (!(await isCompanyModuleEnabled(auth.companyId, 'biometric_adms'))) {
      res.status(403).json({
        success: false,
        error: {
          code: 'MODULE_NOT_ENABLED',
          message: MODULE_NOT_ENABLED_MESSAGE,
          details: ['biometric_adms'],
        },
      });
      return;
    }

    const data = await biometricSyncRepository.pingWithSyncKey(auth.companyId, auth.keyId);
    res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    next(err);
  }
};

export const ingestBiometricPunchesBatch = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  let authenticatedCompanyId: string | null = null;
  try {
    const rawKey = extractSyncSecretKey(req);
    if (!rawKey) {
      res.status(401).json({
        success: false,
        error: {
          code: 'BIOMETRIC_KEY_MISSING',
          message: 'Biometric sync key is required in X-Biometric-Sync-Key header.',
          details: [],
        },
      });
      return;
    }

    const auth = await biometricSyncRepository.authenticateSyncKey(rawKey);
    if (!auth) {
      res.status(401).json({
        success: false,
        error: {
          code: 'BIOMETRIC_KEY_INVALID',
          message: 'Invalid or revoked biometric sync key.',
          details: [],
        },
      });
      return;
    }

    authenticatedCompanyId = auth.companyId;

    if (!(await isCompanyModuleEnabled(auth.companyId, 'biometric_adms'))) {
      res.status(403).json({
        success: false,
        error: {
          code: 'MODULE_NOT_ENABLED',
          message: MODULE_NOT_ENABLED_MESSAGE,
          details: ['biometric_adms'],
        },
      });
      return;
    }

    // Never trust any company_id / companyId supplied in request body (strict schema rejects extra keys)
    const parsed = biometricBatchIngestSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.errors[0]?.message || 'Invalid biometric batch payload.';
      await biometricSyncRepository.recordSyncError(auth.companyId, `Validation error: ${msg}`);
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: msg,
          details: parsed.error.errors.slice(0, 10).map((e) => `${e.path.join('.')}: ${e.message}`),
        },
      });
      return;
    }

    const result = await biometricSyncRepository.ingestBatch({
      companyId: auth.companyId,
      keyId: auth.keyId,
      payload: parsed.data,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    if (authenticatedCompanyId) {
      await biometricSyncRepository.recordSyncError(
        authenticatedCompanyId,
        err?.message || 'Batch ingestion failed'
      );
    }
    if (err instanceof BiometricSyncError) {
      res.status(err.statusCode).json({
        success: false,
        error: {
          code: err.code,
          message: err.message,
          details: [],
        },
      });
      return;
    }
    next(err);
  }
};

// ============================================================================
// HR / CEO MANAGEMENT ENDPOINTS (JWT + Tenant Context)
// ============================================================================

export const getBiometricSyncOverview = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.getOverview(companyId);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updateBiometricSyncSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const parsed = biometricSyncSettingsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid settings payload.',
          details: [],
        },
      });
      return;
    }
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.updateSettings(
      companyId,
      parsed.data,
      resolveActor(req)
    );
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const generateBiometricSyncKey = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const parsed = biometricKeyGenerateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid key label.',
          details: [],
        },
      });
      return;
    }
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.generateOrRotateKey(
      companyId,
      resolveActor(req),
      parsed.data.label
    );
    res.status(201).json({
      success: true,
      message: 'Biometric sync key generated. Copy it now — it will not be shown again.',
      data,
    });
  } catch (err) {
    next(err);
  }
};

export const revokeBiometricSyncKey = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.revokeActiveKey(companyId, resolveActor(req));
    res.status(200).json({
      success: true,
      message: data.revokedCount > 0 ? 'Biometric sync key revoked.' : 'No active sync key to revoke.',
      data,
    });
  } catch (err) {
    next(err);
  }
};

export const listBiometricMappings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.listEmployeeMappings(companyId);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const upsertBiometricMapping = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const parsed = biometricEmployeeMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid mapping input.',
          details: [],
        },
      });
      return;
    }
    const companyId = resolveCompanyId(req);
    const employeeIdOrCode = String(req.params.employeeId || '').trim();
    const data = await biometricSyncRepository.upsertEmployeeMapping({
      companyId,
      employeeIdOrCode,
      input: parsed.data,
      actor: resolveActor(req),
    });
    res.status(200).json({ success: true, data });
  } catch (err) {
    if (err instanceof BiometricSyncError) {
      res.status(err.statusCode).json({
        success: false,
        error: { code: err.code, message: err.message, details: [] },
      });
      return;
    }
    next(err);
  }
};

export const reprocessUnmatchedBiometricPunches = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.reprocessAllUnmatched(companyId);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const previewAutoMatchBiometricMappings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.previewAutoMatchMappings(companyId);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const applyAutoMatchBiometricMappings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const parsed = biometricAutoMatchApplySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid auto-match confirmation payload.',
          details: [],
        },
      });
      return;
    }
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.applyAutoMatchMappings({
      companyId,
      mappings: parsed.data.mappings,
      actor: resolveActor(req),
    });
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listBiometricRawPunches = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const data = await biometricSyncRepository.listRawPunches(companyId, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      offset: req.query.offset ? Number(req.query.offset) : undefined,
    });
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listBiometricSourceReviews = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const companyId = resolveCompanyId(req);
    const status = typeof req.query.status === 'string' ? req.query.status : 'PENDING';
    const items = await biometricSyncRepository.listSourceReviews(companyId, status);
    res.status(200).json({ success: true, data: { items } });
  } catch (err) {
    next(err);
  }
};

export const resolveBiometricSourceReview = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeoRole(req, res)) return;
    const parsed = resolveAttendanceSourceReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid review resolution.',
          details: [],
        },
      });
      return;
    }
    const companyId = resolveCompanyId(req);
    const reviewId = String(req.params.reviewId || '').trim();
    const data = await biometricSyncRepository.resolveSourceReview({
      companyId,
      reviewId,
      action: parsed.data.action,
      note: parsed.data.note,
      actor: resolveActor(req),
    });
    res.status(200).json({ success: true, data });
  } catch (err) {
    if (err instanceof BiometricSyncError) {
      res.status(err.statusCode).json({
        success: false,
        error: { code: err.code, message: err.message, details: [] },
      });
      return;
    }
    next(err);
  }
};
