import { app } from './app.js';
import { env } from './config/env.js';
import { expireOverdueAttendanceSessions } from './services/attendanceSessionExpiryService.js';
import { migrateUnknownContactsToOptedIn } from './services/consentDefaultMigrationService.js';
import { ensureGpsAlertSchemaAndConsolidate } from './services/gpsAlertEngine.js';
const server = app.listen(env.PORT, () => {
    console.log(`=======================================================`);
    console.log(`🚀 Businz Enterprise HRMS Production Backend`);
    console.log(`📡 Listening on: http://localhost:${env.PORT}`);
    console.log(`🏥 Health Check: http://localhost:${env.PORT}/health`);
    console.log(`📊 API Base URL: http://localhost:${env.PORT}/api/v1`);
    console.log(`🌍 Environment:  ${env.NODE_ENV}`);
    console.log(`=======================================================`);
    // One-time idempotent backfill: upgrade Unknown/Pending contacts to Opted In and set DB defaults
    migrateUnknownContactsToOptedIn().catch(() => { });
    // Idempotent migration 048: deduplicate GPS alerts, enforce unique open alert index & preserve event history
    ensureGpsAlertSchemaAndConsolidate().catch(() => { });
});
// Background Attendance Day Cycle Expiry Sweep (every 5 minutes):
// Marks overdue unclosed previous-day sessions as Miss Punch Out (Missing Punch, check_out = NULL)
// and auto-closes hanging GPS tracking sessions while respecting valid overnight shifts.
const EXPIRY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const expirySweepTimer = setInterval(() => {
    expireOverdueAttendanceSessions({ forceGlobal: true }).catch(() => { });
}, EXPIRY_SWEEP_INTERVAL_MS);
expirySweepTimer.unref?.();
// Graceful shutdown handling
const shutdown = () => {
    console.log('Shutting down server gracefully...');
    clearInterval(expirySweepTimer);
    server.close(() => {
        console.log('HTTP server closed.');
        process.exit(0);
    });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
//# sourceMappingURL=server.js.map