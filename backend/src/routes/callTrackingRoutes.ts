import express, { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import {
  requireActiveSubscription,
  requireModuleEntitlement,
  requireTenantContext,
} from '../middleware/tenantContext.js';
import {
  callTrackingBatchRateLimiter,
  callTrackingExportRateLimiter,
  callTrackingRecordingUploadRateLimiter,
} from '../middleware/rateLimiter.js';
import { callTrackingController } from '../controllers/callTrackingController.js';

export const callTrackingRouter = Router();

// Short-lived (120s) HMAC-signed private audio stream for HTML5 <audio> and Android MediaPlayer.
// Strictly verifies HMAC signature, expiry, company module entitlement, and tenant RLS inside handler.
callTrackingRouter.get('/recordings/stream/:token', (req, res, next) =>
  callTrackingController.streamRecordingByToken(req, res, next)
);

// Every Call Tracking API strictly requires:
// 1) Valid HRMS JWT login (never accepts company_id/employee_id from body)
// 2) Valid company tenant context
// 3) Active company subscription
// 4) Explicit 'call_tracking' module entitlement enabled for the company (OFF by default)
callTrackingRouter.use(authenticateToken);
callTrackingRouter.use(requireTenantContext);
callTrackingRouter.use(requireActiveSubscription());
callTrackingRouter.use(requireModuleEntitlement('call_tracking'));

// Device registration & status
callTrackingRouter.post('/devices/register', (req, res, next) =>
  callTrackingController.registerDevice(req, res, next)
);
callTrackingRouter.get('/devices/me', (req, res, next) =>
  callTrackingController.getMyDevices(req, res, next)
);

// Explicit consent lifecycle (accept / withdraw / history)
callTrackingRouter.get('/consent', (req, res, next) =>
  callTrackingController.getConsentStatus(req, res, next)
);
callTrackingRouter.post('/consent/accept', (req, res, next) =>
  callTrackingController.acceptConsent(req, res, next)
);
callTrackingRouter.post('/consent/withdraw', (req, res, next) =>
  callTrackingController.withdrawConsent(req, res, next)
);

// Batch call upload (rate-limited, consent + gap + SIM + reset-safe deduplication enforced)
callTrackingRouter.post('/calls/batch', callTrackingBatchRateLimiter, (req, res, next) =>
  callTrackingController.uploadCallBatch(req, res, next)
);

// Call list, detail, notes/follow-up, Add as Lead, Lead call history
callTrackingRouter.get('/calls', (req, res, next) =>
  callTrackingController.listCalls(req, res, next)
);
callTrackingRouter.get('/calls/:id', (req, res, next) =>
  callTrackingController.getCallById(req, res, next)
);
callTrackingRouter.post('/calls/:id/notes', (req, res, next) =>
  callTrackingController.addCallNote(req, res, next)
);
callTrackingRouter.post('/calls/:id/add-as-lead', (req, res, next) =>
  callTrackingController.addCallAsLead(req, res, next)
);
callTrackingRouter.get('/leads/:leadId/calls', (req, res, next) =>
  callTrackingController.getLeadCallHistory(req, res, next)
);

// Summary dashboard analytics
callTrackingRouter.get('/summary', (req, res, next) =>
  callTrackingController.getSummary(req, res, next)
);

// Settings (CEO/Admin only for PUT) & dry-run retention preview (never deletes!)
callTrackingRouter.get('/settings', (req, res, next) =>
  callTrackingController.getSettings(req, res, next)
);
callTrackingRouter.put('/settings', (req, res, next) =>
  callTrackingController.updateSettings(req, res, next)
);
callTrackingRouter.get('/retention-preview', (req, res, next) =>
  callTrackingController.getRetentionPreview(req, res, next)
);

// Reports (Daily Call, Employee-wise, Missed Calls, Lead-wise) & audited Excel/PDF/CSV exports
callTrackingRouter.get('/reports/:type', (req, res, next) =>
  callTrackingController.getReport(req, res, next)
);
callTrackingRouter.get('/reports/:type/export', callTrackingExportRateLimiter, (req, res, next) =>
  callTrackingController.exportReport(req, res, next)
);
callTrackingRouter.get('/export-logs', (req, res, next) =>
  callTrackingController.listExportLogs(req, res, next)
);

// PART B: Daily Summary Report (Settings, CEO Preview, Delivery Log)
callTrackingRouter.get('/daily-report/settings', (req, res, next) =>
  callTrackingController.getDailyReportSettings(req, res, next)
);
callTrackingRouter.put('/daily-report/settings', (req, res, next) =>
  callTrackingController.updateDailyReportSettings(req, res, next)
);
callTrackingRouter.get('/daily-report/preview', (req, res, next) =>
  callTrackingController.previewDailyReport(req, res, next)
);
callTrackingRouter.get('/daily-report/runs', (req, res, next) =>
  callTrackingController.listDailyReportRuns(req, res, next)
);

// PART C: Top Caller Ranking (Leaderboard & CEO Settings)
callTrackingRouter.get('/ranking/settings', (req, res, next) =>
  callTrackingController.getRankingSettings(req, res, next)
);
callTrackingRouter.put('/ranking/settings', (req, res, next) =>
  callTrackingController.updateRankingSettings(req, res, next)
);
callTrackingRouter.get('/ranking', (req, res, next) =>
  callTrackingController.getTopCallerRanking(req, res, next)
);

// PART D: Call Recording Sync (Company Settings, Employee Consent, Upload, Short-Lived Play Links, Audit)
callTrackingRouter.get('/recordings/settings', (req, res, next) =>
  callTrackingController.getRecordingSettings(req, res, next)
);
callTrackingRouter.put('/recordings/settings', (req, res, next) =>
  callTrackingController.updateRecordingSettings(req, res, next)
);
callTrackingRouter.get('/recordings/consent', (req, res, next) =>
  callTrackingController.getRecordingConsent(req, res, next)
);
callTrackingRouter.post('/recordings/consent/accept', (req, res, next) =>
  callTrackingController.acceptRecordingConsent(req, res, next)
);
callTrackingRouter.post('/recordings/consent/withdraw', (req, res, next) =>
  callTrackingController.withdrawRecordingConsent(req, res, next)
);
callTrackingRouter.get('/recordings/eligible-calls', (req, res, next) =>
  callTrackingController.listEligibleCallsForRecording(req, res, next)
);
callTrackingRouter.post(
  '/recordings/upload',
  callTrackingRecordingUploadRateLimiter,
  express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '26mb' }),
  (req, res, next) => callTrackingController.uploadRecording(req, res, next)
);
callTrackingRouter.post('/recordings/:callLogId/play-link', (req, res, next) =>
  callTrackingController.createRecordingPlayLink(req, res, next)
);
callTrackingRouter.get('/recordings/:callLogId/access-logs', (req, res, next) =>
  callTrackingController.listRecordingAccessLogs(req, res, next)
);

// Excluded Numbers (Company Internal by CEO/HR + Personal by Employee; Managers see counts only)
callTrackingRouter.get('/excluded-numbers', (req, res, next) =>
  callTrackingController.listExcludedNumbers(req, res, next)
);
callTrackingRouter.get('/excluded-numbers/sync-list', (req, res, next) =>
  callTrackingController.getExcludedNumbersSyncList(req, res, next)
);
callTrackingRouter.post('/excluded-numbers', (req, res, next) =>
  callTrackingController.addExcludedNumber(req, res, next)
);
callTrackingRouter.delete('/excluded-numbers/:id', (req, res, next) =>
  callTrackingController.deleteExcludedNumber(req, res, next)
);
