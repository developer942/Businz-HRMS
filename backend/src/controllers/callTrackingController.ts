import { NextFunction, Request, Response } from 'express';
import { callTrackingRepository } from '../repositories/callTrackingRepository.js';
import { callDailyReportService } from '../services/callDailyReportService.js';
import { callRankingService } from '../services/callRankingService.js';
import { previewCallTrackingRetention } from '../services/callTrackingRetentionService.js';
import {
  buildCallReportCsvBuffer,
  buildCallReportExcelBuffer,
  buildCallReportPdfBuffer,
} from '../services/callTrackingExportService.js';
import {
  acceptConsentSchema,
  addAsLeadSchema,
  addCallNoteSchema,
  batchUploadCallsSchema,
  dailyReportPreviewQuerySchema,
  listCallsQuerySchema,
  rankingQuerySchema,
  registerDeviceSchema,
  reportQuerySchema,
  summaryQuerySchema,
  updateDailyReportSettingsSchema,
  updateRankingSettingsSchema,
  updateSettingsSchema,
  withdrawConsentSchema,
} from '../validators/callTrackingValidators.js';
import type { CallExportFormat, CallReportType } from '../types/callTracking.js';

const VALID_REPORT_TYPES = new Set<CallReportType>([
  'daily_call',
  'employee_wise',
  'missed_calls',
  'lead_wise',
]);

function extractIp(req: Request): string | null {
  const fwd = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  return fwd || null;
}

function sendZodError(res: Response, error: any): void {
  res.status(400).json({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message: error?.issues?.[0]?.message || 'Invalid request input.',
      details: Array.isArray(error?.issues)
        ? error.issues.map((i: any) => `${(i.path || []).join('.')}: ${i.message}`)
        : [],
    },
  });
}

export class CallTrackingController {
  private async getScope(req: Request) {
    if (!req.user) {
      throw Object.assign(new Error('Authentication required.'), {
        statusCode: 401,
        code: 'HRMS_UNAUTHENTICATED',
      });
    }
    const companyId = req.tenant?.companyId || req.user.company_id || req.user.companyId || '';
    if (!companyId || companyId === 'platform') {
      throw Object.assign(
        new Error('Platform Super Administrators can view Call Tracking usage counts only, never phone numbers or call details.'),
        { statusCode: 403, code: 'SUPER_ADMIN_CALL_DETAILS_FORBIDDEN' }
      );
    }
    return callTrackingRepository.resolveAccessScope(req.user, companyId);
  }

  // POST /api/v1/call-tracking/devices/register
  async registerDevice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = registerDeviceSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const device = await callTrackingRepository.registerDevice(scope, parsed.data);
      res.status(200).json({ success: true, data: device });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/devices/me
  async getMyDevices(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const devices = await callTrackingRepository.getMyDevices(scope);
      res.json({ success: true, data: devices });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/consent
  async getConsentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const status = await callTrackingRepository.getConsentStatus(scope);
      res.json({ success: true, data: status });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/v1/call-tracking/consent/accept
  async acceptConsent(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = acceptConsentSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const consent = await callTrackingRepository.acceptConsent(scope, {
        ...parsed.data,
        ipAddress: extractIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 250) || null,
      });
      res.status(201).json({ success: true, data: consent });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/v1/call-tracking/consent/withdraw
  async withdrawConsent(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = withdrawConsentSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const result = await callTrackingRepository.withdrawConsent(scope);
      res.json({
        success: true,
        message: result.withdrawn
          ? 'Call tracking consent withdrawn. Tracking has been stopped.'
          : 'No active call tracking consent was found.',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/v1/call-tracking/calls/batch
  async uploadCallBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = batchUploadCallsSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const result = await callTrackingRepository.uploadCallBatch(scope, parsed.data);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/calls
  async listCalls(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = listCallsQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const data = await callTrackingRepository.listCalls(scope, {
        ...parsed.data,
        missedNotCalledBack: parsed.data.missedNotCalledBack === 'true',
      });
      res.json({
        success: true,
        data: data.items,
        meta: {
          total: data.total,
          page: data.page,
          pageSize: data.pageSize,
          scope: scope.level,
          canManageSettings: scope.canManageSettings,
          canExport: scope.canExport,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/calls/:id
  async getCallById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const detail = await callTrackingRepository.getCallById(scope, String(req.params.id || ''));
      if (!detail) {
        res.status(404).json({
          success: false,
          error: { code: 'CALL_NOT_FOUND', message: 'Call record not found.', details: [] },
        });
        return;
      }
      res.json({ success: true, data: detail });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/v1/call-tracking/calls/:id/notes
  async addCallNote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = addCallNoteSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const result = await callTrackingRepository.addCallNote(scope, String(req.params.id || ''), parsed.data);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/v1/call-tracking/calls/:id/add-as-lead
  async addCallAsLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = addAsLeadSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const result = await callTrackingRepository.addCallAsLead(scope, String(req.params.id || ''), parsed.data);
      res.status(result.created ? 201 : 200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/leads/:leadId/calls
  async getLeadCallHistory(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const result = await callTrackingRepository.getLeadCallHistory(scope, String(req.params.leadId || ''));
      if (!result.lead) {
        res.status(404).json({
          success: false,
          error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found in your company.', details: [] },
        });
        return;
      }
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/summary
  async getSummary(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = summaryQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const summary = await callTrackingRepository.getSummary(scope, parsed.data);
      res.json({
        success: true,
        data: summary,
        meta: {
          scope: scope.level,
          canManageSettings: scope.canManageSettings,
          canExport: scope.canExport,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/settings
  async getSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const settings = await callTrackingRepository.getSettings(scope.companyId);
      res.json({
        success: true,
        data: settings,
        meta: { canManageSettings: scope.canManageSettings },
      });
    } catch (err) {
      next(err);
    }
  }

  // PUT /api/v1/call-tracking/settings
  async updateSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = updateSettingsSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const updated = await callTrackingRepository.updateSettings(
        scope,
        parsed.data,
        req.user?.platformUserId || req.user?.id || null
      );
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/retention-preview (Dry-run count preview only — deletes 0 rows!)
  async getRetentionPreview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      if (scope.level !== 'all') {
        res.status(403).json({
          success: false,
          error: {
            code: 'RETENTION_PREVIEW_FORBIDDEN',
            message: 'Only CEO or HR can view company Call Tracking retention preview.',
            details: [],
          },
        });
        return;
      }
      const preview = await previewCallTrackingRetention({ companyId: scope.companyId });
      res.json({ success: true, data: preview });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/reports/:type
  async getReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const reportType = String(req.params.type || '').trim() as CallReportType;
      if (!VALID_REPORT_TYPES.has(reportType)) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_TYPE',
            message: 'Report type must be one of: daily_call, employee_wise, missed_calls, lead_wise.',
            details: [],
          },
        });
        return;
      }

      const parsed = reportQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const report = await callTrackingRepository.getReportRows(scope, reportType, parsed.data);
      res.json({
        success: true,
        data: report,
        meta: {
          scope: scope.level,
          canExport: scope.canExport,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/reports/:type/export
  async exportReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const reportType = String(req.params.type || '').trim() as CallReportType;
      if (!VALID_REPORT_TYPES.has(reportType)) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_REPORT_TYPE',
            message: 'Report type must be one of: daily_call, employee_wise, missed_calls, lead_wise.',
            details: [],
          },
        });
        return;
      }

      const parsed = reportQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      if (!scope.canExport) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CALL_EXPORT_FORBIDDEN',
            message: 'Your role is not authorized to export Call Tracking reports.',
            details: [],
          },
        });
        return;
      }

      const format = (parsed.data.format || 'xlsx') as CallExportFormat;
      const report = await callTrackingRepository.getReportRows(scope, reportType, parsed.data);
      const companyName = req.tenant?.companyName || scope.companyId;
      const exportPayload = {
        companyName,
        title: report.title,
        period: report.period,
        generatedBy: scope.employeeName,
        columns: report.columns,
        rows: report.rows,
      };

      const fileStamp = `${report.period.dateFrom}_to_${report.period.dateTo}`;
      const baseFilename = `CallTracking_${reportType}_${fileStamp}`;

      let buffer: Buffer;
      let contentType: string;
      let extension: string;

      if (format === 'pdf') {
        buffer = await buildCallReportPdfBuffer(exportPayload);
        contentType = 'application/pdf';
        extension = 'pdf';
      } else if (format === 'csv') {
        buffer = buildCallReportCsvBuffer(exportPayload);
        contentType = 'text/csv; charset=utf-8';
        extension = 'csv';
      } else {
        buffer = await buildCallReportExcelBuffer(exportPayload);
        contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        extension = 'xlsx';
      }

      // Privacy requirement: record who exported call data and when
      await callTrackingRepository.recordExportLog({
        companyId: scope.companyId,
        userId: req.user?.platformUserId || req.user?.id || null,
        employeeId: scope.employeeUuid,
        name: scope.employeeName,
        email: req.user?.email || null,
        role: scope.role,
        reportType,
        format,
        filters: {
          dateFrom: report.period.dateFrom,
          dateTo: report.period.dateTo,
          employeeId: parsed.data.employeeId || null,
          scope: scope.level,
        },
        rowCount: report.rows.length,
        ipAddress: extractIp(req),
      });

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${baseFilename}.${extension}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/export-logs
  async listExportLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const limit = Number(req.query.limit || 50);
      const logs = await callTrackingRepository.listExportLogs(scope, limit);
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }

  // ==========================================================================
  // PART B: DAILY SUMMARY REPORT (CEO CONFIGURES & PREVIEWS; RESTART-SAFE)
  // ==========================================================================

  // GET /api/v1/call-tracking/daily-report/settings
  async getDailyReportSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const settings = await callDailyReportService.getSettings(scope.companyId);
      res.json({
        success: true,
        data: settings,
        meta: { canManageSettings: scope.canManageSettings },
      });
    } catch (err) {
      next(err);
    }
  }

  // PUT /api/v1/call-tracking/daily-report/settings
  async updateDailyReportSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = updateDailyReportSettingsSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const updated = await callDailyReportService.updateSettings(
        scope,
        parsed.data,
        req.user?.platformUserId || req.user?.id || null
      );
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/daily-report/preview?date=YYYY-MM-DD
  async previewDailyReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = dailyReportPreviewQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const preview = await callDailyReportService.previewDailyReport(scope, parsed.data.date);
      res.json({ success: true, data: preview });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/daily-report/runs
  async listDailyReportRuns(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const limit = Number(req.query.limit || 50);
      const runs = await callDailyReportService.listRuns(scope, limit);
      res.json({ success: true, data: runs });
    } catch (err) {
      next(err);
    }
  }

  // ==========================================================================
  // PART C: TOP CALLER RANKING (ANTI-GAMING FILTERED + ROLE/VISIBILITY SCOPED)
  // ==========================================================================

  // GET /api/v1/call-tracking/ranking/settings
  async getRankingSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await this.getScope(req);
      const settings = await callRankingService.getSettings(scope.companyId);
      res.json({
        success: true,
        data: settings,
        meta: { canManageSettings: scope.canManageSettings },
      });
    } catch (err) {
      next(err);
    }
  }

  // PUT /api/v1/call-tracking/ranking/settings
  async updateRankingSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = updateRankingSettingsSchema.safeParse(req.body || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const updated = await callRankingService.updateSettings(
        scope,
        parsed.data,
        req.user?.platformUserId || req.user?.id || null
      );
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/v1/call-tracking/ranking?period=today|week|month&sortBy=connected_calls|talk_time|target_pct
  async getTopCallerRanking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = rankingQuerySchema.safeParse(req.query || {});
      if (!parsed.success) return sendZodError(res, parsed.error);

      const scope = await this.getScope(req);
      const ranking = await callRankingService.getRankings(scope, parsed.data);
      res.json({
        success: true,
        data: ranking,
        meta: {
          scope: scope.level,
          canManageSettings: scope.canManageSettings,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const callTrackingController = new CallTrackingController();
