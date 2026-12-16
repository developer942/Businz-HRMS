import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement, requireTenantContext } from '../middleware/tenantContext.js';
import { workspaceController } from '../controllers/workspaceController.js';
export const workspaceRouter = Router();
workspaceRouter.use(authenticateToken);
workspaceRouter.use(requireTenantContext);
workspaceRouter.use(requireActiveSubscription());
// Employees
workspaceRouter.use('/employees', requireModuleEntitlement('employees'));
workspaceRouter.get('/employees', (req, res, next) => workspaceController.getEmployees(req, res, next));
workspaceRouter.post('/employees', (req, res, next) => workspaceController.insertEmployee(req, res, next));
workspaceRouter.patch('/employees/:id', (req, res, next) => workspaceController.updateEmployee(req, res, next));
workspaceRouter.delete('/employees/:id', (req, res, next) => workspaceController.deleteEmployee(req, res, next));
// Company Settings
workspaceRouter.get('/settings/metadata', (req, res, next) => workspaceController.getSettingsMetadata(req, res, next));
workspaceRouter.get('/settings/core', (req, res, next) => workspaceController.getCoreSettings(req, res, next));
workspaceRouter.post('/settings/batch', (req, res, next) => workspaceController.getSettingsBatch(req, res, next));
workspaceRouter.get('/settings', (req, res, next) => workspaceController.getAllSettings(req, res, next));
workspaceRouter.get('/settings/:key', (req, res, next) => workspaceController.getSettingByKey(req, res, next));
workspaceRouter.put('/settings/:key', (req, res, next) => workspaceController.saveSettingByKey(req, res, next));
// Departments
workspaceRouter.get('/departments', (req, res, next) => workspaceController.getDepartments(req, res, next));
workspaceRouter.post('/departments', (req, res, next) => workspaceController.insertDepartment(req, res, next));
workspaceRouter.patch('/departments/:idOrName', (req, res, next) => workspaceController.updateDepartment(req, res, next));
workspaceRouter.delete('/departments/:idOrName', (req, res, next) => workspaceController.deleteDepartment(req, res, next));
// Enterprise Tasks
workspaceRouter.use('/tasks', requireModuleEntitlement('tasks'));
workspaceRouter.get('/tasks', (req, res, next) => workspaceController.getTasks(req, res, next));
workspaceRouter.put('/tasks', (req, res, next) => workspaceController.saveTask(req, res, next));
workspaceRouter.delete('/tasks/:id', (req, res, next) => workspaceController.deleteTask(req, res, next));
// Shifts
workspaceRouter.use('/shifts', requireModuleEntitlement('shift'));
workspaceRouter.get('/shifts', (req, res, next) => workspaceController.getShifts(req, res, next));
workspaceRouter.post('/shifts', (req, res, next) => workspaceController.insertShift(req, res, next));
workspaceRouter.post('/shifts/assign', (req, res, next) => workspaceController.assignShift(req, res, next));
workspaceRouter.patch('/shifts/:id', (req, res, next) => workspaceController.updateShift(req, res, next));
workspaceRouter.delete('/shifts/:id', (req, res, next) => workspaceController.deleteShift(req, res, next));
// Leave Requests
workspaceRouter.use('/leaves', requireModuleEntitlement('leave'));
workspaceRouter.get('/leaves', (req, res, next) => workspaceController.getLeaves(req, res, next));
workspaceRouter.post('/leaves', (req, res, next) => workspaceController.insertLeave(req, res, next));
workspaceRouter.patch('/leaves/:id', (req, res, next) => workspaceController.updateLeave(req, res, next));
workspaceRouter.delete('/leaves/:id', (req, res, next) => workspaceController.deleteLeave(req, res, next));
// Attendance & Face Logs
workspaceRouter.use('/attendance', requireModuleEntitlement(['attendance', 'face_attendance', 'attendance_log']));
workspaceRouter.use('/face-logs', requireModuleEntitlement(['face_attendance', 'attendance', 'attendance_log']));
workspaceRouter.get('/attendance', (req, res, next) => workspaceController.getAttendance(req, res, next));
workspaceRouter.post('/attendance', (req, res, next) => workspaceController.insertAttendance(req, res, next));
workspaceRouter.put('/attendance', (req, res, next) => workspaceController.upsertAttendance(req, res, next));
workspaceRouter.patch('/attendance/:id', (req, res, next) => workspaceController.updateAttendance(req, res, next));
workspaceRouter.post('/attendance/photos/by-ids', (req, res, next) => workspaceController.getAttendancePhotosByIds(req, res, next));
workspaceRouter.get('/attendance/photos', (req, res, next) => workspaceController.getAttendancePhotosByMonth(req, res, next));
workspaceRouter.post('/face-logs', (req, res, next) => workspaceController.insertFaceLog(req, res, next));
// Assets
workspaceRouter.use('/assets', requireModuleEntitlement('assets'));
workspaceRouter.get('/assets', (req, res, next) => workspaceController.getAssets(req, res, next));
workspaceRouter.post('/assets', (req, res, next) => workspaceController.insertAsset(req, res, next));
workspaceRouter.patch('/assets/:id', (req, res, next) => workspaceController.updateAsset(req, res, next));
workspaceRouter.delete('/assets/:id', (req, res, next) => workspaceController.deleteAsset(req, res, next));
// Expenses
workspaceRouter.use('/expenses', requireModuleEntitlement(['finance_claims', 'expenses']));
workspaceRouter.get('/expenses', (req, res, next) => workspaceController.getExpenses(req, res, next));
workspaceRouter.post('/expenses', (req, res, next) => workspaceController.insertExpense(req, res, next));
workspaceRouter.patch('/expenses/:id/status', (req, res, next) => workspaceController.updateExpenseStatus(req, res, next));
workspaceRouter.delete('/expenses/:id', (req, res, next) => workspaceController.deleteExpense(req, res, next));
// Recruitment & Designations
workspaceRouter.use('/recruitment', requireModuleEntitlement('recruitment'));
workspaceRouter.get('/recruitment/jobs', (req, res, next) => workspaceController.getJobs(req, res, next));
workspaceRouter.post('/recruitment/jobs', (req, res, next) => workspaceController.insertJob(req, res, next));
workspaceRouter.patch('/recruitment/jobs/:id', (req, res, next) => workspaceController.updateJob(req, res, next));
workspaceRouter.delete('/recruitment/jobs/:id', (req, res, next) => workspaceController.deleteJob(req, res, next));
workspaceRouter.get('/recruitment/candidates', (req, res, next) => workspaceController.getCandidates(req, res, next));
workspaceRouter.post('/recruitment/candidates', (req, res, next) => workspaceController.insertCandidate(req, res, next));
workspaceRouter.patch('/recruitment/candidates/:id/stage', (req, res, next) => workspaceController.updateCandidateStage(req, res, next));
workspaceRouter.delete('/recruitment/candidates/:id', (req, res, next) => workspaceController.deleteCandidate(req, res, next));
workspaceRouter.get('/designations', (req, res, next) => workspaceController.getDesignations(req, res, next));
workspaceRouter.post('/designations', (req, res, next) => workspaceController.insertDesignation(req, res, next));
workspaceRouter.patch('/designations/:idOrTitle', (req, res, next) => workspaceController.updateDesignation(req, res, next));
workspaceRouter.delete('/designations/:id', (req, res, next) => workspaceController.deleteDesignation(req, res, next));
// Payroll Records
workspaceRouter.use('/payroll-records', requireModuleEntitlement('payroll'));
workspaceRouter.get('/payroll-records', (req, res, next) => workspaceController.getPayrollRecords(req, res, next));
workspaceRouter.put('/payroll-records', (req, res, next) => workspaceController.upsertPayrollRecord(req, res, next));
//# sourceMappingURL=workspaceRoutes.js.map