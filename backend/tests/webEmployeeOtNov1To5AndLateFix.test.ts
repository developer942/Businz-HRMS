import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import {
  DEFAULT_CORPORATE_LATE_POLICY,
  countEmployeeMonthlyLateOccurrences,
  evaluateCheckInPunctualityAndPenalty,
  evaluateMonthlyLatePolicyForPayroll,
  reconcileAttendanceAfterShiftReassignment,
} from '../src/services/latePolicyService.js';
import { evaluateBackendShiftAttendance } from '../src/services/shiftAttendanceEngine.js';
import {
  isNonLateAttendanceStatus,
  isEffectiveLateAttendanceRecord,
  buildEmployeeMonthlyAttendanceCalendar,
  buildEmployeeMonthlyAttendanceOtReport,
  calculateEnterpriseOvertimeRateAndAmount,
  deduplicateAttendanceRecordsByEmpDate,
  aggregateEmployeeOvertimeSummary,
} from '../../frontend/src/services/attendanceCalculationEngine.js';
import { evaluateAttendanceLateDeduction } from '../../frontend/src/services/policyEngine.js';

describe('Web Employee OT Parity, November 1-5 Visibility & On-Time/Late Accuracy Fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Whole-Minute Grace Cutoff Accuracy (No False Late at Exact Grace Minute)', () => {
    const shift0930 = {
      id: 'shift-0930',
      shiftName: '9:30 TO 6:30 Shift',
      startTime: '09:30',
      endTime: '18:30',
      gracePeriodMins: 40,
      workingHours: 9,
    };

    const shift1000 = {
      id: 'shift-1000',
      shiftName: "10'o Clock Shift",
      startTime: '10:00',
      endTime: '19:00',
      gracePeriodMins: 40,
      workingHours: 9,
    };

    const shift0900 = {
      id: 'shift-0900',
      shiftName: "9'o Clock Shift",
      startTime: '09:00',
      endTime: '18:00',
      gracePeriodMins: 40,
      workingHours: 9,
    };

    it('marks check-in at exact grace minute with seconds (10:10:42 for 09:30 + 40m grace) as Present / On Time', () => {
      const shiftStart = new Date('2026-12-03T09:30:00+05:30');
      const checkInExactGraceWithSecs = new Date('2026-12-03T10:10:42+05:30');
      const checkInOneMinPastGrace = new Date('2026-12-03T10:11:00+05:30');

      const withinRes = evaluateCheckInPunctualityAndPenalty({
        checkInTime: checkInExactGraceWithSecs,
        shiftStartDateTime: shiftStart,
        policy: DEFAULT_CORPORATE_LATE_POLICY,
        previousMonthlyLateCount: 0,
      });
      expect(withinRes.isLate).toBe(false);
      expect(withinRes.status).toBe('Present');
      expect(withinRes.lateStatus).toBe('On Time');
      expect(withinRes.lateDurationMinutes).toBe(0);

      const pastRes = evaluateCheckInPunctualityAndPenalty({
        checkInTime: checkInOneMinPastGrace,
        shiftStartDateTime: shiftStart,
        policy: DEFAULT_CORPORATE_LATE_POLICY,
        previousMonthlyLateCount: 0,
      });
      expect(pastRes.isLate).toBe(true);
      expect(pastRes.status).toBe('Late');
      expect(pastRes.lateDurationMinutes).toBe(41);
    });

    it('matches pre-check UI evaluation (evaluateBackendShiftAttendance) at 09:40:24 and 10:40:50', () => {
      const eval0940 = evaluateBackendShiftAttendance({
        employeeId: 'VRM-003',
        assignedShift: shift0900 as any,
        attendanceLogs: [],
        now: new Date(2026, 11, 2, 9, 40, 24),
        gracePeriodMinutes: 40,
      });
      expect(eval0940.isLateCheckIn).toBe(false);
      expect(eval0940.expectedStatus).toBe('Present');

      const eval1040 = evaluateBackendShiftAttendance({
        employeeId: 'VRM-032',
        assignedShift: shift1000 as any,
        attendanceLogs: [],
        now: new Date(2026, 11, 16, 10, 40, 50),
        gracePeriodMinutes: 40,
      });
      expect(eval1040.isLateCheckIn).toBe(false);
      expect(eval1040.expectedStatus).toBe('Present');

      const eval1041 = evaluateBackendShiftAttendance({
        employeeId: 'VRM-032',
        assignedShift: shift1000 as any,
        attendanceLogs: [],
        now: new Date(2026, 11, 16, 10, 41, 0),
        gracePeriodMinutes: 40,
      });
      expect(eval1041.isLateCheckIn).toBe(true);
      expect(eval1041.expectedStatus).toBe('Late');
    });

    it('treats 10:10:42 as non-late in monthly payroll late policy evaluation', () => {
      const result = evaluateMonthlyLatePolicyForPayroll({
        employee: { id: 'emp-1', employeeId: 'VRM-030' },
        attendanceRecords: [
          {
            id: 'r1',
            employeeId: 'VRM-030',
            date: '2026-12-03',
            shiftDate: '2026-12-03',
            shiftId: shift0930.id,
            status: 'Present',
            checkIn: '2026-12-03T10:10:42+05:30',
            checkOut: '2026-12-03T18:35:00+05:30',
            workingHours: 8.4,
          },
          {
            id: 'r2',
            employeeId: 'VRM-030',
            date: '2026-12-04',
            shiftDate: '2026-12-04',
            shiftId: shift0930.id,
            status: 'Late',
            checkIn: '2026-12-04T10:15:10+05:30',
            checkOut: '2026-12-04T18:45:00+05:30',
            workingHours: 8.5,
          },
        ],
        policy: DEFAULT_CORPORATE_LATE_POLICY,
        shifts: [shift0930 as any],
        assignedShift: shift0930 as any,
        fullMonthlyBasic: 15000,
        calendarDays: 31,
        payrollMonth: 12,
        payrollYear: 2026,
      });

      expect(result.lateCount).toBe(1);
      expect(result.qualifyingLateDates).toEqual(['2026-12-04']);
    });
  });

  describe('2. Frontend Non-Late Classification (On-Time / Within Grace / Stale Present)', () => {
    it('classifies hyphenated On-Time, Within Grace, Early, N/A, and empty strings as non-late', () => {
      expect(isNonLateAttendanceStatus('On Time')).toBe(true);
      expect(isNonLateAttendanceStatus('On-Time')).toBe(true);
      expect(isNonLateAttendanceStatus('OnTime')).toBe(true);
      expect(isNonLateAttendanceStatus('Within Grace')).toBe(true);
      expect(isNonLateAttendanceStatus('Early')).toBe(true);
      expect(isNonLateAttendanceStatus('N/A')).toBe(true);
      expect(isNonLateAttendanceStatus('')).toBe(true);
      expect(isNonLateAttendanceStatus(undefined)).toBe(true);

      expect(isNonLateAttendanceStatus('Late')).toBe(false);
      expect(isNonLateAttendanceStatus('Late (Warning 1/3)')).toBe(false);
      expect(isNonLateAttendanceStatus('Late (<30m)')).toBe(false);
    });

    it('never marks Flexible On-Time, Within Grace, or Present-with-0-late-mins records as Late', () => {
      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Present',
          lateStatus: 'On-Time',
          checkIn: '09:24',
          checkOut: '18:30',
        })
      ).toBe(false);

      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Present',
          lateStatus: 'Within Grace',
          checkIn: '09:49',
          checkOut: '18:30',
        })
      ).toBe(false);

      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Present',
          lateStatus: 'Late (Warning 2/3)',
          lateDurationMinutes: 0,
          checkIn: '09:30',
          checkOut: '18:30',
        })
      ).toBe(false);

      // Present + On Time with stale non-zero late_duration_minutes (105 live Nov/Dec rows pattern!) MUST stay Present
      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Present',
          lateStatus: 'On Time',
          lateDurationMinutes: 225,
          method: 'Manual Punch',
          checkIn: '09:14',
          checkOut: '18:30',
        })
      ).toBe(false);

      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Present',
          lateStatus: 'On Time',
          lateDurationMinutes: 54,
          method: 'Face Scan',
          checkIn: '10:06',
          checkOut: '18:30',
        })
      ).toBe(false);

      expect(
        isEffectiveLateAttendanceRecord({
          status: 'Late',
          lateStatus: 'Late (Warning 1/3)',
          lateDurationMinutes: 45,
          checkIn: '10:15',
          checkOut: '18:30',
        })
      ).toBe(true);
    });

    it('builds full 30-day November 2026 calendar including Nov 1 to Nov 5 with accurate Present vs Late counts', () => {
      const novRecords: any[] = [
        { id: 'n1', employeeId: 'VRM-016', date: '2026-11-01', shiftDate: '2026-11-01', checkIn: '09:24', checkOut: '18:30', workingHours: 9.1, status: 'Present', lateStatus: 'On-Time' },
        { id: 'n2', employeeId: 'VRM-016', date: '2026-11-02', shiftDate: '2026-11-02', checkIn: '09:20', checkOut: '18:35', workingHours: 9.25, status: 'Present', lateStatus: 'On-Time' },
        { id: 'n3', employeeId: 'VRM-016', date: '2026-11-03', shiftDate: '2026-11-03', checkIn: '09:49', checkOut: '18:40', workingHours: 8.85, status: 'Present', lateStatus: 'Within Grace' },
        { id: 'n4', employeeId: 'VRM-016', date: '2026-11-04', shiftDate: '2026-11-04', checkIn: '09:30', checkOut: '18:30', workingHours: 9.0, status: 'Present', lateStatus: 'Late (Warning 1/3)', lateDurationMinutes: 0 },
        { id: 'n5', employeeId: 'VRM-016', date: '2026-11-05', shiftDate: '2026-11-05', checkIn: '10:25', checkOut: '18:45', workingHours: 8.33, status: 'Late', lateStatus: 'Late (Warning 1/3)', lateDurationMinutes: 55 },
      ];

      const cal = buildEmployeeMonthlyAttendanceCalendar({
        month: '2026-11',
        todayStr: '2026-12-19',
        employee: { id: 'u16', employeeId: 'VRM-016', firstName: 'Field', lastName: 'Worker', department: 'Sales', joiningDate: '2025-01-01' },
        employeeId: 'VRM-016',
        employeeUuid: 'u16',
        employeeName: 'Field Worker',
        department: 'Sales',
        joiningDate: '2025-01-01',
        attendanceRecords: novRecords,
        leaveRequests: [],
        holidays: [],
      });

      expect(cal.rows.length).toBe(30);
      const dates = cal.rows.map((r: any) => r.date);
      expect(dates).toContain('2026-11-01');
      expect(dates).toContain('2026-11-02');
      expect(dates).toContain('2026-11-03');
      expect(dates).toContain('2026-11-04');
      expect(dates).toContain('2026-11-05');

      const byDate = new Map(cal.rows.map((r: any) => [r.date, r]));
      expect(byDate.get('2026-11-02')?.effectiveStatus).toBe('Present');
      expect(byDate.get('2026-11-03')?.effectiveStatus).toBe('Present');
      expect(byDate.get('2026-11-04')?.effectiveStatus).toBe('Present');
      expect(byDate.get('2026-11-05')?.effectiveStatus).toBe('Late');
      expect(cal.lateDays).toBe(1);
    });
  });

  describe('3. Employee Page vs CEO Page OT Calculation Parity', () => {
    it('matches CEO OT amount exactly when Employee profile includes real salary (never falls back to ₹100/hr)', () => {
      const productionEmp: any = {
        id: 'emp-prod-uuid',
        employeeId: 'VRM-003',
        firstName: 'Prod',
        lastName: 'Employee',
        department: 'Production',
        designation: 'Operator',
        role: 'Employee',
        basicSalary: 15000,
        monthlyCtc: 19680,
        salaryDetails: {
          grossSalary: 19680,
          basicSalary: 15000,
        },
        joiningDate: '2025-01-01',
      };

      const deptPolicies: any[] = [
        {
          id: 'dept-prod',
          department: 'Production',
          otAllowed: true,
          effectiveFrom: '2025-01-01',
          standardShiftHours: 9,
          otEligibleAfterMinutes: 570,
          roundOtToNearest30Mins: true,
          defaultMultiplier: '1x Salary',
          wageBase: 'GROSS',
          divisorMode: 'CALENDAR_DAYS',
          maxOtHoursDaily: 8,
          minOtDurationMinutes: 30,
          approvalRequired: false,
        },
      ];

      const att: any[] = [
        {
          id: 'ot-nov-02',
          employeeId: 'VRM-003',
          date: '2026-11-02',
          shiftDate: '2026-11-02',
          checkIn: '09:00',
          checkOut: '20:00',
          workingHours: 11,
          status: 'Present',
          lateStatus: 'On Time',
        },
      ];

      const ceoViewReport = buildEmployeeMonthlyAttendanceOtReport({
        employee: productionEmp,
        attendanceRecords: att,
        overtimeRequests: [],
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: [],
        month: 11,
        year: 2026,
      });

      const employeeOwnViewReport = buildEmployeeMonthlyAttendanceOtReport({
        employee: productionEmp,
        attendanceRecords: att,
        overtimeRequests: [],
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: [],
        month: 11,
        year: 2026,
      });

      const directCalc = calculateEnterpriseOvertimeRateAndAmount({
        employee: productionEmp,
        approvedOtHours: 2,
        approvedOtMinutes: 120,
        month: 11,
        year: 2026,
        dateStr: '2026-11-02',
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: [],
      });

      // Exact salary-based rate: 19680 / 30 / 9 = 72.89/hr * 2h (11h - 9h once > 9h 30m) = 145.78 (NOT fallback 200!)
      expect(ceoViewReport.showOtFields).toBe(true);
      expect(ceoViewReport.totalApprovedOtHours).toBe(2);
      expect(employeeOwnViewReport.totalApprovedOtHours).toBe(ceoViewReport.totalApprovedOtHours);
      expect(employeeOwnViewReport.totalApprovedOtAmount).toBe(ceoViewReport.totalApprovedOtAmount);
      expect(employeeOwnViewReport.totalApprovedOtAmount).toBe(directCalc.overtimeAmount);
      expect(employeeOwnViewReport.totalApprovedOtAmount).not.toBe(200);
    });
  });

  describe('4. Backend Self-Read Access on GET /api/v1/employees (Strict Own-Only Scope)', () => {
    it('allows Employee role to read ONLY their own full employee record and returns 403 for any colleague', async () => {
      const { employeeRepository } = await import('../src/repositories/employeeRepository.js');
      const { employeeRouter } = await import('../src/routes/employeeRoutes.js');
      const { rbacRepository } = await import('../src/repositories/rbacRepository.js');

      const mockEmployees: any[] = [
        {
          id: '11111111-1111-4111-8111-000000000003',
          employeeId: 'VRM-003',
          firstName: 'Prod',
          lastName: 'Employee',
          email: 'prod3@vrm.local',
          department: 'Production',
          designation: 'Operator',
          role: 'Employee',
          basicSalary: 15000,
          monthlyCtc: 19680,
          salaryDetails: { grossSalary: 19680, basicSalary: 15000 },
          companyId: 'company-a',
          status: 'Active',
        },
        {
          id: '11111111-1111-4111-8111-000000000004',
          employeeId: 'VRM-004',
          firstName: 'Other',
          lastName: 'Colleague',
          email: 'prod4@vrm.local',
          department: 'Production',
          designation: 'Operator',
          role: 'Employee',
          basicSalary: 18000,
          monthlyCtc: 24000,
          salaryDetails: { grossSalary: 24000, basicSalary: 18000 },
          companyId: 'company-a',
          status: 'Active',
        },
      ];

      vi.spyOn(employeeRepository, 'getEmployees').mockResolvedValue(mockEmployees);
      vi.spyOn(employeeRepository, 'getEmployeeById').mockImplementation(async (id: string) => {
        return mockEmployees.find(e => e.id === id || e.employeeId === id) || null;
      });
      vi.spyOn(rbacRepository, 'getRolePermissions').mockReturnValue({
        roleId: 'role-employee',
        roleName: 'Employee',
        dataAccess: 'own',
        modulePermissions: { dashboard: ['view'], attendance: ['view', 'create'], overtime: ['view', 'create'] },
        specialPermissions: [],
        updatedAt: new Date().toISOString(),
        updatedBy: 'System',
      });

      const { scopeDataAccess } = await import('../src/middleware/rbacMiddleware.js');
      const { getEmployees, getEmployeeById } = await import('../src/controllers/employeeController.js');

      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.user = {
          id: 'saas-user-uuid-different-from-emp-id',
          email: 'prod3@vrm.local',
          role: 'Employee',
          employeeId: 'VRM-003',
          company_id: 'company-a',
          companyId: 'company-a',
          department: 'Production',
        } as any;
        req.tenant = { companyId: 'company-a' } as any;
        next();
      });

      // Extract the exact allowSelfEmployeeReadOrDirectoryView middleware behavior via employeeRouter stack
      const getListLayer = (employeeRouter.stack as any[]).find(
        l => l.route?.path === '/' && l.route?.methods?.get
      );
      const getByIdLayer = (employeeRouter.stack as any[]).find(
        l => l.route?.path === '/:id' && l.route?.methods?.get
      );
      expect(getListLayer).toBeTruthy();
      expect(getByIdLayer).toBeTruthy();

      const listHandlers = getListLayer.route.stack.map((s: any) => s.handle);
      const byIdHandlers = getByIdLayer.route.stack.map((s: any) => s.handle);
      app.get('/api/v1/employees', ...listHandlers);
      app.get('/api/v1/employees/:id', ...byIdHandlers);

      const server = app.listen(0);
      const port = (server.address() as any).port;
      try {
        const listRes = await fetch(`http://127.0.0.1:${port}/api/v1/employees`);
        expect(listRes.status).toBe(200);
        const listJson: any = await listRes.json();
        expect(listJson.success).toBe(true);
        expect(listJson.data).toHaveLength(1);
        expect(listJson.data[0].employeeId).toBe('VRM-003');
        expect(listJson.data[0].salaryDetails.grossSalary).toBe(19680);

        // Self-read by ID succeeds with full salary details
        const selfRes = await fetch(`http://127.0.0.1:${port}/api/v1/employees/VRM-003`);
        expect(selfRes.status).toBe(200);
        const selfJson: any = await selfRes.json();
        expect(selfJson.data.employeeId).toBe('VRM-003');
        expect(selfJson.data.salaryDetails.grossSalary).toBe(19680);

        // Colleague read by ID MUST be blocked with 403 Forbidden
        const colleagueRes = await fetch(`http://127.0.0.1:${port}/api/v1/employees/VRM-004`);
        expect(colleagueRes.status).toBe(403);
      } finally {
        server.close();
      }
      expect(scopeDataAccess).toBeDefined();
      expect(getEmployees).toBeDefined();
      expect(getEmployeeById).toBeDefined();
    });
  });

  describe('5. Same-Day Shift Reassignment Clears Premature Late Status (PGlite DB Proof)', () => {
    let pg: PGlite;

    beforeEach(async () => {
      pg = new PGlite();
      await pg.exec(`
        CREATE TABLE public.employees (
          id UUID PRIMARY KEY,
          company_id TEXT NOT NULL,
          employee_id TEXT NOT NULL,
          department_id UUID,
          designation TEXT,
          work_shift TEXT,
          attendance_method TEXT,
          profile_data JSONB DEFAULT '{}'::jsonb
        );
        CREATE TABLE public.company_settings (
          company_id TEXT NOT NULL,
          setting_key TEXT NOT NULL,
          setting_val JSONB
        );
        CREATE TABLE public.attendance_records (
          id UUID PRIMARY KEY,
          company_id TEXT NOT NULL,
          employee_id UUID NOT NULL,
          shift_id UUID,
          date DATE NOT NULL,
          shift_date DATE,
          check_in TIMESTAMPTZ,
          status TEXT NOT NULL,
          late_status TEXT,
          late_duration_minutes INTEGER DEFAULT 0,
          method TEXT,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
    });

    afterEach(async () => {
      await pg.close();
    });

    it('re-evaluates an already-punched 09:51 IST Late record to Present / On Time when reassigned to 10:00 shift same day', async () => {
      const empUuid = '11111111-1111-4111-8111-000000000005';
      const oldShiftId = '22222222-2222-4222-8222-000000000009';
      const newShiftId = '22222222-2222-4222-8222-000000000010';
      const attId = '33333333-3333-4333-8333-000000000018';

      await pg.query(
        `INSERT INTO public.employees (id, company_id, employee_id, designation, work_shift)
         VALUES ($1, 'company-a', 'VRM-005', 'Operator', '10''o Clock Shift')`,
        [empUuid]
      );
      await pg.query(
        `INSERT INTO public.attendance_records
           (id, company_id, employee_id, shift_id, date, shift_date, check_in, status, late_status, late_duration_minutes, method)
         VALUES
           ($1, 'company-a', $2, $3, '2026-12-18', '2026-12-18', '2026-12-18T09:51:52+05:30', 'Late', 'Late (Warning 1/3)', 52, 'Face Scan')`,
        [attId, empUuid, oldShiftId]
      );

      const clientAdapter: any = {
        query: (sql: string, params?: any[]) => pg.query(sql, params),
      };

      const res = await reconcileAttendanceAfterShiftReassignment({
        companyId: 'company-a',
        employeeUuid: empUuid,
        shift: {
          id: newShiftId,
          shiftName: "10'o Clock Shift",
          startTime: '10:00',
          endTime: '19:00',
          gracePeriodMins: 40,
        },
        effectiveFrom: '2026-12-18',
        client: clientAdapter,
      });

      expect(res.updatedCount).toBe(1);
      const check = await pg.query<any>(`SELECT shift_id, status, late_status, late_duration_minutes FROM public.attendance_records WHERE id = $1`, [attId]);
      expect(check.rows[0].shift_id).toBe(newShiftId);
      expect(check.rows[0].status).toBe('Present');
      expect(check.rows[0].late_status).toBe('On Time');
      expect(check.rows[0].late_duration_minutes).toBe(0);
    });

    it('countEmployeeMonthlyLateOccurrences excludes Present+OnTime stale late_mins, Half Day, <70% Half Day, Missing Punch, and duplicate dates', async () => {
      await pg.exec(`
        CREATE TABLE public.shifts (
          id UUID PRIMARY KEY,
          working_hours NUMERIC(4,2) DEFAULT 9
        );
        ALTER TABLE public.attendance_records ADD COLUMN IF NOT EXISTS check_out TIMESTAMPTZ;
        ALTER TABLE public.attendance_records ADD COLUMN IF NOT EXISTS working_hours NUMERIC(6,2) DEFAULT 9;
      `);

      const empUuid = '11111111-1111-4111-8111-000000000018';
      const shiftId = '22222222-2222-4222-8222-000000000093';
      await pg.query(`INSERT INTO public.shifts (id, working_hours) VALUES ($1, 9)`, [shiftId]);

      // 1. Present + On Time + stale late_duration_minutes = 596 -> MUST NOT count
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000001', 'company-a', $1, $2, '2026-12-01', '2026-12-01', '2026-12-01T09:14:00+05:30', '2026-12-01T18:30:00+05:30', 9.26, 'Present', 'On Time', 596, 'Manual Punch')`,
        [empUuid, shiftId]
      );
      // 2. Explicit Half Day + stale late_duration_minutes = 283 -> MUST NOT count
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000002', 'company-a', $1, $2, '2026-12-02', '2026-12-02', '2026-12-02T14:42:00+05:30', '2026-12-02T20:11:00+05:30', 5.48, 'Half Day', 'N/A', 283, 'Manual Punch')`,
        [empUuid, shiftId]
      );
      // 3. Implicit Half Day (< 70% hours = 4.81h) marked Late -> MUST NOT count
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000003', 'company-a', $1, $2, '2026-12-03', '2026-12-03', '2026-12-03T14:35:00+05:30', '2026-12-03T19:24:00+05:30', 4.81, 'Late', 'Late (Warning 1/3)', 305, 'Face Scan')`,
        [empUuid, shiftId]
      );
      // 4. Missing Punch with Late label -> MUST NOT count
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000004', 'company-a', $1, $2, '2026-12-04', '2026-12-04', '2026-12-04T18:46:00+05:30', NULL, 0, 'Missing Punch', 'Late (Warning 2/3)', 556, 'Face Scan')`,
        [empUuid, shiftId]
      );
      // 5. Genuine full-day Late #1 (duplicated twice on same date -> must count ONCE)
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000005', 'company-a', $1, $2, '2026-12-05', '2026-12-05', '2026-12-05T10:18:00+05:30', '2026-12-05T19:15:00+05:30', 8.95, 'Late', 'Late (Warning 1/3)', 48, 'Face Scan'),
                ('44444444-4444-4444-8444-000000000006', 'company-a', $1, $2, '2026-12-05', '2026-12-05', '2026-12-05T10:18:00+05:30', '2026-12-05T19:15:00+05:30', 8.95, 'Late', 'Late (Warning 1/3)', 48, 'Face Scan')`,
        [empUuid, shiftId]
      );
      // 6. Genuine full-day Late #2
      await pg.query(
        `INSERT INTO public.attendance_records (id, company_id, employee_id, shift_id, date, shift_date, check_in, check_out, working_hours, status, late_status, late_duration_minutes, method)
         VALUES ('44444444-4444-4444-8444-000000000007', 'company-a', $1, $2, '2026-12-07', '2026-12-07', '2026-12-07T10:25:00+05:30', '2026-12-07T19:20:00+05:30', 8.92, 'Late', 'Late (Warning 2/3)', 55, 'Face Scan')`,
        [empUuid, shiftId]
      );

      const clientAdapter: any = {
        query: (sql: string, params?: any[]) => pg.query(sql, params),
      };
      const count = await countEmployeeMonthlyLateOccurrences(empUuid, '2026-12-19', clientAdapter);
      expect(count).toBe(2);
    });
  });

  describe('6. Backend vs Web Payroll Late + Half Day + Missing Punch Exact Parity', () => {
    it('produces identical late counts and whole-rupee deductions across Backend and Web with 3 Free / 4-5 Half-Day / 6+ LOP', () => {
      const shift930: any = {
        id: 'shift-930',
        shiftName: '9:30 TO 6:30 Shift',
        startTime: '09:30',
        endTime: '18:30',
        workingHours: 9,
        gracePeriodMins: 40,
      };
      const policy40: any = {
        ...DEFAULT_CORPORATE_LATE_POLICY,
        graceTimeMinutes: 40,
        allowedLateCount: 3,
        halfDayRuleEnabled: true,
        halfDayThresholdCount: 4,
        lopRuleEnabled: true,
        lopThresholdCount: 6,
      };
      const emp: any = {
        id: 'emp-vrm-009',
        employeeId: 'VRM-009',
        department: 'Design',
        workShift: '9:30 TO 6:30 Shift',
        attendanceMethod: 'Face Scan',
      };

      const decRecords: any[] = [
        // Exact grace minute with seconds -> NOT late
        { id: 'd1', employeeId: 'VRM-009', date: '2026-12-01', shiftDate: '2026-12-01', shiftId: 'shift-930', status: 'Present', checkIn: '2026-12-01T10:10:42+05:30', checkOut: '2026-12-01T19:15:00+05:30', workingHours: 9.07 },
        // Implicit Half-Day (<70% shift hours) -> excluded from late penalty (never double-charged!)
        { id: 'd2', employeeId: 'VRM-009', date: '2026-12-02', shiftDate: '2026-12-02', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-02T14:35:00+05:30', checkOut: '2026-12-02T19:24:00+05:30', workingHours: 4.81 },
        // Missing Punch -> excluded from late penalty on BOTH Backend and Web
        { id: 'd3', employeeId: 'VRM-009', date: '2026-12-03', shiftDate: '2026-12-03', shiftId: 'shift-930', status: 'Missing Punch', checkIn: '2026-12-03T10:25:00+05:30', checkOut: '', workingHours: 0 },
        // 6 genuine full-day late arrivals: 3 Free + 2 Half-Day (#4,#5) + 1 LOP (#6) = 2.0 days basic deduction
        { id: 'd4', employeeId: 'VRM-009', date: '2026-12-04', shiftDate: '2026-12-04', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-04T10:15:00+05:30', checkOut: '2026-12-04T19:15:00+05:30', workingHours: 9.0 },
        { id: 'd5', employeeId: 'VRM-009', date: '2026-12-05', shiftDate: '2026-12-05', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-05T10:20:00+05:30', checkOut: '2026-12-05T19:20:00+05:30', workingHours: 9.0 },
        { id: 'd6', employeeId: 'VRM-009', date: '2026-12-07', shiftDate: '2026-12-07', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-07T10:22:00+05:30', checkOut: '2026-12-07T19:22:00+05:30', workingHours: 9.0 },
        { id: 'd7', employeeId: 'VRM-009', date: '2026-12-08', shiftDate: '2026-12-08', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-08T10:28:00+05:30', checkOut: '2026-12-08T19:28:00+05:30', workingHours: 9.0 },
        { id: 'd8', employeeId: 'VRM-009', date: '2026-12-09', shiftDate: '2026-12-09', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-09T10:27:00+05:30', checkOut: '2026-12-09T19:27:00+05:30', workingHours: 9.0 },
        { id: 'd9', employeeId: 'VRM-009', date: '2026-12-10', shiftDate: '2026-12-10', shiftId: 'shift-930', status: 'Late', checkIn: '2026-12-10T10:24:00+05:30', checkOut: '2026-12-10T19:24:00+05:30', workingHours: 9.0 },
      ];

      const fullBasic = 12000;
      const calendarDays = 31;
      const expectedDeduction = Math.round((fullBasic / calendarDays) * 2.0); // 774

      const be = evaluateMonthlyLatePolicyForPayroll({
        employee: emp,
        attendanceRecords: decRecords,
        policy: policy40,
        shifts: [shift930],
        assignedShift: shift930,
        fullMonthlyBasic: fullBasic,
        calendarDays,
        payrollMonth: 12,
        payrollYear: 2026,
      });

      const fe = evaluateAttendanceLateDeduction(
        emp,
        decRecords as any,
        policy40,
        fullBasic / calendarDays,
        fullBasic,
        [shift930],
        { month: 12, year: 2026 }
      );

      expect(be.lateCount).toBe(6);
      expect(fe.lateCount).toBe(6);
      expect(be.halfDaysLateCount).toBe(2);
      expect(fe.halfDaysLateCount).toBe(2);
      expect(be.lopDaysLateCount).toBe(1);
      expect(fe.lopDaysLateCount).toBe(1);
      expect(be.deductionAmount).toBe(expectedDeduction);
      expect(fe.deductionAmount).toBe(expectedDeduction);
    });
  });

  describe('7. Overtime Report Deduplication & Employee Monthly Total Summary', () => {
    it('deduplicates duplicate date rows (e.g. 12/11/2026) and consolidates monthly OT hours & amount per employee', () => {
      const rawAtt: any[] = [
        { id: 'r1', employeeId: 'VRM-043', employeeName: 'Vijay E', department: 'Production', date: '2026-11-02', checkIn: '07:09', checkOut: '18:04', workingHours: 10.92, status: 'Present' },
        { id: 'r2a', employeeId: 'VRM-043', employeeName: 'Vijay E', department: 'Production', date: '2026-11-12', checkIn: '09:28', checkOut: '19:00', workingHours: 9.53, status: 'Present', updatedAt: '2026-11-12T13:30:00Z' },
        // Duplicate identical row for 2026-11-12 -> MUST be deduplicated so OT is not double-counted
        { id: 'r2b', employeeId: 'VRM-043', employeeName: 'Vijay E', department: 'Production', date: '2026-11-12', checkIn: '09:28', checkOut: '19:00', workingHours: 9.53, status: 'Present', updatedAt: '2026-11-12T13:35:00Z' },
        { id: 'r3', employeeId: 'VRM-003', employeeName: 'Prod Two', department: 'Production', date: '2026-11-03', checkIn: '09:00', checkOut: '20:00', workingHours: 11.0, status: 'Present' },
      ];

      const deduped = deduplicateAttendanceRecordsByEmpDate(rawAtt);
      expect(deduped).toHaveLength(3);
      expect(deduped.filter(r => r.employeeId === 'VRM-043' && r.date === '2026-11-12')).toHaveLength(1);

      const evaluatedRows = [
        { record: deduped[0], paidWorkingMinutes: 540, workedMinutes: 655, otMinutes: 115, otHours: 1.92, otAmount: 113.58, multLabel: '1x Salary (Standard Rate)' },
        { record: deduped[1], paidWorkingMinutes: 540, workedMinutes: 572, otMinutes: 32, otHours: 0.53, otAmount: 31.6, multLabel: '1x Salary (Standard Rate)' },
        { record: deduped[2], paidWorkingMinutes: 540, workedMinutes: 660, otMinutes: 120, otHours: 2.0, otAmount: 145.78, multLabel: '1x Salary (Standard Rate)' },
      ];

      const summary = aggregateEmployeeOvertimeSummary(evaluatedRows);
      expect(summary).toHaveLength(2);

      const vijay = summary.find(s => s.empCode === 'VRM-043');
      expect(vijay).toBeDefined();
      expect(vijay!.otDays).toBe(2);
      expect(vijay!.totalStandardMinutes).toBe(1080);
      expect(vijay!.totalWorkedMinutes).toBe(1227);
      expect(vijay!.totalOtMinutes).toBe(147); // 115 + 32 = 2h 27m (not 179!)
      expect(vijay!.totalOtHours).toBe(2.45);
      expect(vijay!.totalOtAmount).toBe(145.18); // 113.58 + 31.60
      expect(vijay!.rows).toHaveLength(2);

      const prodTwo = summary.find(s => s.empCode === 'VRM-003');
      expect(prodTwo).toBeDefined();
      expect(prodTwo!.otDays).toBe(1);
      expect(prodTwo!.totalOtMinutes).toBe(120);
      expect(prodTwo!.totalOtAmount).toBe(145.78);
    });
  });
});
