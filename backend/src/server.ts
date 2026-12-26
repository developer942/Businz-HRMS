import { app } from './app.js';
import { env } from './config/env.js';
import { expireOverdueAttendanceSessions } from './services/attendanceSessionExpiryService.js';
import { purgePreviousMonthAttendancePhotos } from './services/attendancePhotoRetentionService.js';
import { migrateUnknownContactsToOptedIn } from './services/consentDefaultMigrationService.js';
import { ensureGpsAlertSchemaAndConsolidate } from './services/gpsAlertEngine.js';
import { saasSystemJobsService } from './services/saasSystemJobsService.js';
import { settingsRepository } from './repositories/settingsRepository.js';
import { callDailyReportService } from './services/callDailyReportService.js';

const server = app.listen(env.PORT, () => {
  console.log(`=======================================================`);
  console.log(`🚀 Businz Enterprise HRMS Production Backend`);
  console.log(`📡 Listening on: http://localhost:${env.PORT}`);
  console.log(`🏥 Health Check: http://localhost:${env.PORT}/health`);
  console.log(`📊 API Base URL: http://localhost:${env.PORT}/api/v1`);
  console.log(`🌍 Environment:  ${env.NODE_ENV}`);
  if (env.DISABLE_OUTBOUND_MESSAGES) {
    console.log(`🛡️  Outbound Email/WhatsApp/Push: DISABLED (non-production safety)`);
  }
  console.log(`=======================================================`);

  // One-time idempotent backfill: upgrade Unknown/Pending contacts to Opted In and set DB defaults
  migrateUnknownContactsToOptedIn().catch(() => {});
  // Idempotent migration 048: deduplicate GPS alerts, enforce unique open alert index & preserve event history
  ensureGpsAlertSchemaAndConsolidate().catch(() => {});
  // Hydrate and log persisted company SMTP status on boot (non-secret) so restarts never rely on manual re-testing
  settingsRepository
    .getCompanySmtpConfig('company-a')
    .then((cfg) => {
      if (cfg && cfg.senderEmail) {
        console.log(
          `[SMTP CONFIG] Loaded persistent company SMTP for company-a: ${cfg.smtpHost}:${cfg.smtpPort} (${cfg.senderEmail}) [connected=${cfg.connected}]`
        );
      }
    })
    .catch(() => {});
});

// Background Attendance Day Cycle Expiry Sweep (every 5 minutes):
// Marks overdue unclosed previous-day sessions as Miss Punch Out (Missing Punch, check_out = NULL)
// and auto-closes hanging GPS tracking sessions while respecting valid overnight shifts.
const EXPIRY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const expirySweepTimer = setInterval(() => {
  expireOverdueAttendanceSessions({ forceGlobal: true }).catch(() => {});
}, EXPIRY_SWEEP_INTERVAL_MS);
expirySweepTimer.unref?.();

// Automated SaaS System Jobs (no manual sweep buttons needed on Overview):
// 1) Subscription & Trial Lifecycle check every 15 minutes
// 2) Renewal & Trial Expiry Alerts check every 60 minutes
const SAAS_LIFECYCLE_INTERVAL_MS = 15 * 60 * 1000;
const SAAS_ALERTS_INTERVAL_MS = 60 * 60 * 1000;
const saasStartupTimer = setTimeout(() => {
  saasSystemJobsService.runJob('subscription_lifecycle_sweep', 'SCHEDULER').catch(() => {});
  saasSystemJobsService.runJob('renewal_alerts_sweep', 'SCHEDULER').catch(() => {});
}, 15_000);
saasStartupTimer.unref?.();

const saasLifecycleTimer = setInterval(() => {
  saasSystemJobsService.runJob('subscription_lifecycle_sweep', 'SCHEDULER').catch(() => {});
}, SAAS_LIFECYCLE_INTERVAL_MS);
saasLifecycleTimer.unref?.();

const saasAlertsTimer = setInterval(() => {
  saasSystemJobsService.runJob('renewal_alerts_sweep', 'SCHEDULER').catch(() => {});
}, SAAS_ALERTS_INTERVAL_MS);
saasAlertsTimer.unref?.();

// Automated Monthly Face Attendance Photo Retention Cleanup:
// Clears ONLY previous-month face attendance photo blobs (< 1st of current IST month)
// while strictly preserving all attendance rows, punch times, hours, OT, status, GPS,
// employee profile photos, enrolled face templates, receipts, and documents.
const PHOTO_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours
const photoRetentionStartupTimer = setTimeout(() => {
  purgePreviousMonthAttendancePhotos({ triggeredBy: 'STARTUP' }).catch((err) => {
    console.warn('[AttendancePhotoRetention] Startup sweep notice:', err?.message || err);
  });
}, 25_000);
photoRetentionStartupTimer.unref?.();

const photoRetentionTimer = setInterval(() => {
  purgePreviousMonthAttendancePhotos({ triggeredBy: 'SCHEDULER' }).catch((err) => {
    console.warn('[AttendancePhotoRetention] Scheduled sweep notice:', err?.message || err);
  });
}, PHOTO_RETENTION_INTERVAL_MS);
photoRetentionTimer.unref?.();

// Automated Call Tracking Daily Summary Report Check (every 5 minutes):
// Sends only for companies with Call Tracking ON and Notification/Email switch ON,
// at/after configured IST time (default 19:00), respecting working days & holidays,
// with hard DB unique lock so a report is NEVER sent twice even after a server restart.
const CALL_DAILY_REPORT_INTERVAL_MS = 5 * 60 * 1000;
const callDailyReportTimer = setInterval(() => {
  callDailyReportService.processDueDailyReports(new Date(), { triggeredBy: 'scheduler' }).catch((err) => {
    console.warn('[CallDailyReport] Scheduled check notice:', err?.message || err);
  });
}, CALL_DAILY_REPORT_INTERVAL_MS);
callDailyReportTimer.unref?.();

// Graceful shutdown handling
const shutdown = () => {
  console.log('Shutting down server gracefully...');
  clearInterval(expirySweepTimer);
  clearTimeout(saasStartupTimer);
  clearInterval(saasLifecycleTimer);
  clearInterval(saasAlertsTimer);
  clearTimeout(photoRetentionStartupTimer);
  clearInterval(photoRetentionTimer);
  clearInterval(callDailyReportTimer);
  server.close(() => {
    console.log('HTTP server closed.');
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
