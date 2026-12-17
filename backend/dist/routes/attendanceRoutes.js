import { Router } from 'express';
import { getAttendanceLogs, recordPunch, verifyFace, getTodaySummary, getShiftStatus, reportGpsDiagnostic, getGpsDiagnostics, correctAttendance, } from '../controllers/attendanceController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
export const attendanceRouter = Router();
attendanceRouter.use(authenticateToken);
attendanceRouter.use(requireActiveSubscription());
attendanceRouter.get('/', requireModuleEntitlement(['attendance_log', 'attendance', 'face_attendance']), getAttendanceLogs);
attendanceRouter.get('/shift-status', requireModuleEntitlement(['face_attendance', 'attendance_log', 'attendance']), getShiftStatus);
attendanceRouter.post('/punch', requireModuleEntitlement('face_attendance'), recordPunch);
attendanceRouter.post('/verify-face', requireModuleEntitlement('face_attendance'), verifyFace);
attendanceRouter.get('/summary', requireModuleEntitlement(['attendance_log', 'attendance', 'face_attendance']), getTodaySummary);
attendanceRouter.post('/gps-diagnostics', requireModuleEntitlement(['face_attendance', 'tracking']), reportGpsDiagnostic);
attendanceRouter.get('/gps-diagnostics', requireModuleEntitlement(['face_attendance', 'tracking', 'attendance_log', 'attendance']), getGpsDiagnostics);
attendanceRouter.post('/correct', requireModuleEntitlement(['attendance_log', 'attendance']), correctAttendance);
//# sourceMappingURL=attendanceRoutes.js.map