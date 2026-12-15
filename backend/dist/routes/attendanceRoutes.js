import { Router } from 'express';
import { getAttendanceLogs, recordPunch, verifyFace, getTodaySummary, getShiftStatus, reportGpsDiagnostic, getGpsDiagnostics, correctAttendance, } from '../controllers/attendanceController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
export const attendanceRouter = Router();
attendanceRouter.use(authenticateToken);
attendanceRouter.use(requireActiveSubscription());
attendanceRouter.use(requireModuleEntitlement('attendance'));
attendanceRouter.get('/', getAttendanceLogs);
attendanceRouter.get('/shift-status', getShiftStatus);
attendanceRouter.post('/punch', recordPunch);
attendanceRouter.post('/verify-face', verifyFace);
attendanceRouter.get('/summary', getTodaySummary);
attendanceRouter.post('/gps-diagnostics', reportGpsDiagnostic);
attendanceRouter.get('/gps-diagnostics', getGpsDiagnostics);
attendanceRouter.post('/correct', correctAttendance);
//# sourceMappingURL=attendanceRoutes.js.map