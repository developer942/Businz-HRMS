import { mapToCanonicalEmploymentType } from '../utils/employmentTypeUtils';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  getAttendanceDayDateStr,
  resolveAttendanceDayWindow,
} from '../services/attendanceDayEngine';
import { normalizeImageDataUri } from '../utils/imageUtils';
import { notificationToastManager } from '../utils/notificationToastManager';
import { notificationService } from '../services/notificationService';
import {
  AdvanceSalarySummary,
  disburseAdvanceSalaryApi,
  fetchAdvanceSalaryData,
  recordAdvanceRepaymentApi,
  reviewAdvanceSalaryApi,
  submitAdvanceSalaryApi,
} from '../services/advanceSalaryService';
import { resolveApproversForRequest } from '../utils/approvalRoutingUtils';
import { isTaskAssignedByUser, isTaskAssignedToUser } from '../utils/taskPermissions';
import { isAccountsRole, isCeoOrHrRole, isCeoRole, isHrRole } from '../utils/roleAccess';
import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback, ReactNode } from 'react';
import {
  Role,
  ModuleName,
  PermissionAction,
  PermissionMatrix,
  User,
  Employee,
  AttendanceRecord,
  AttendanceAuditLog,
  FaceLog,
  LeaveRequest,
  Shift,
  ShiftRequest,
  TaskItem,
  PerformanceScore,
  JobOpening,
  Candidate,
  Expense,
  NotificationItem,
  PayrollRecord,
  DepartmentItem,
  BranchItem,
  DesignationItem,
  ApprovalWorkflowFormat,
  WorkflowConfig,
  GeofenceConfig,
  AssetItem,
  TaskItemEnhanced,
  TaskAssignee,
  TaskAssigneeStatus,
  TaskDailyReport,
  TaskCompletionEvidence,
  TaskAttachment,
  TaskLinkItem,
  TaskMasterItem,
  MOMMeeting,
  TaskEscalationRule,
  TaskPerformanceWeights,
  TaskAuditLog,
  TaskTimelineEvent,
  computeTaskOverallStatusAndProgress,
  computeDueStatus,
  calculateEmployeeTaskMetrics,
  SettingsSubTab,
  LeavePolicyItem,
  HolidayItem,
  AttendancePolicyItem,
  WeeklyScheduleItem,
  PolicyDocumentItem,
  GlobalAttendanceConfig,
  BusinessProfileSettings,
  GradeItem,
  EmploymentTypeItem,
  EmployeeCategoryItem,
  CustomFieldItem,
  DocumentTypeItem,
  EmployeeConfigSettings,
  ApprovalWorkflowItem,
  NotificationTriggerConfig,
  GeneralSystemConfig,
  IntegrationsConfig,
  LoanRecord,
  LoanRepaymentInstallment,
  LoanManualRepayment,
  LoanAuditLogEntry,
  LoanRequestStatus,
  AdvanceSalaryRequest,
  SandwichLeavePolicy,
  SandwichAuditLog,
  SandwichCalculationResult,
  SandwichCondition,
  SandwichPayType,
  HROverrideDetails,
  SandwichCalculationDayDetail
} from '../types/hrms';
import { initialSandwichPolicies, initialSandwichAuditLogs } from '../data/sandwichPolicyInitialData';
import { calculateSandwichLeave, isLeaveTypePaid } from '../services/sandwichLeaveEngine';
import {
  FieldAssignment,
  FieldTripSession,
  LocationPoint,
  TrackingAlert,
  TodayFieldEmployeeItem,
  TrackingOverviewMetrics
} from '../types/tracking';

const INITIAL_FIELD_ASSIGNMENTS: FieldAssignment[] = [];
const INITIAL_TRIP_SESSIONS: FieldTripSession[] = [];
const INITIAL_TRACKING_ALERTS: TrackingAlert[] = [];
import {
  calculateHaversineMeters,
  calculateSequentialRouteKm,
  calculateSequentialRouteMetrics,
  normalizeTripSessionMetrics,
  matchTripSegmentsToRoads,
  metersToKm,
  isTrackingScheduleActive,
  isValidMovementPoint
} from '../services/trackingEngine';
import { trackingApiService } from '../services/trackingApiService';
import {
  defaultLocationProvider,
  OfflineTrackingStorage,
  generateTrackingUuid
} from '../services/trackingLocationProvider';
import {
  CompanyInfo,
  CompanyBranch,
  OrganizationStructure,
  AttendancePolicy,
  AttendanceCorrectionRequest,
  MasterLeavePolicy,
  PayrollSettingsConfig,
  RewardPolicy,
  EmployeeRewardRecord,
  PolicyAuditLog,
  LoanPolicy,
  StatutorySettingRecord,
} from '../types/settings';
import {
  INITIAL_COMPANY_INFO,
  COMPANY_A_PROFILE,
  COMPANY_B_PROFILE,
  INITIAL_COMPANY_BRANCHES,
  INITIAL_ORG_STRUCTURE,
  DEFAULT_MASTER_ATTENDANCE_POLICIES,
  INITIAL_ATTENDANCE_CORRECTIONS,
  DEFAULT_MASTER_LEAVE_POLICIES,
  INITIAL_PAYROLL_CONFIG,
  INITIAL_REWARD_POLICIES,
  INITIAL_EMPLOYEE_REWARDS,
  INITIAL_POLICY_AUDIT_LOGS
} from '../data/settingsInitialData';
import { DEFAULT_LOAN_POLICIES, INITIAL_LOAN_RECORDS } from '../data/loanInitialData';
import {
  calculateEmployeePayroll,
  resolveEmployeeWithPf,
  resolveEffectiveLatePolicy,
  DEFAULT_STATUTORY_SETTING_HISTORY,
} from '../services/policyEngine';
import {
  calibrateTrustedTime,
  commitTrustedAttendanceTime,
  getTrustedNow,
  validateAttendancePunchTime
} from '../services/trustedTimeService';
import { payrollApi } from '../services/payrollApi';
import { getMonthInfo } from '../utils/monthUtils';
import { API_BASE_URL } from '../config/api';
import { supabaseDirect } from '../services/supabaseDirectService';
import {
  fetchCanonicalGeofenceSettings,
  correctAttendanceRecord as correctAttendanceViaApi,
} from '../services/attendanceApi';
import {
  INITIAL_ENHANCED_TASKS,
  INITIAL_MOM_MEETINGS,
  INITIAL_TASK_MASTERS,
  INITIAL_ESCALATION_RULES,
  INITIAL_TASK_WEIGHTS
} from './taskInitialData';
import { toNum, formatCurrency } from '../utils/numbers';
import { generateNextEmployeeId } from '../utils/employeeIdUtils';
import {
  MissedPunchRequest,
  OvertimeRequest,
  DepartmentOtPolicy,
  EmployeeOtPolicy,
  AttendanceGlobalSettings,
  OvertimePolicy,
  AttendancePolicyConfig,
  ShiftModel
} from '../types/attendanceEnterprise';
import {
  INITIAL_MISSED_PUNCH_REQUESTS,
  INITIAL_OVERTIME_REQUESTS,
  INITIAL_DEPARTMENT_OT_POLICIES,
  INITIAL_EMPLOYEE_OT_POLICIES,
  INITIAL_ATTENDANCE_GLOBAL_SETTINGS,
  INITIAL_OVERTIME_POLICY,
  INITIAL_ATTENDANCE_POLICY_CONFIG
} from '../data/attendanceEnterpriseInitialData';
import {
  isSystemAdmin,
  INITIAL_EMPLOYEES,
  isOwnerOrCEO,
  INITIAL_ATTENDANCE,
  INITIAL_FACE_LOGS,
  INITIAL_ATTENDANCE_AUDIT_LOGS,
  INITIAL_LEAVES,
  INITIAL_SHIFTS,
  INITIAL_SHIFT_REQUESTS,
  INITIAL_DEPTS,
  INITIAL_PAYROLL,
  INITIAL_ASSETS,
  INITIAL_EXPENSES,
  INITIAL_JOBS,
  INITIAL_CANDIDATES,
  INITIAL_NOTIFICATIONS,
  INITIAL_TASKS,
  INITIAL_PERFORMANCE
} from '../data/hrmsInitialData';
export { INITIAL_ATTENDANCE_AUDIT_LOGS };
import {
  calculateAttendanceHoursAndStatus,
  resolveEmployeeOtEligibility,
  calculateOtSalaryAmount,
  calculateAttendanceSalaryImpact,
  aggregateMonthlyAttendanceSummary,
  parseTimeToMinutes,
  isDefaultOtEligibleDepartment,
  calculateEnterpriseOvertimeRateAndAmount,
  identifyEligibleOvertimeFromAttendance,
  resolveMonthNumber,
  getCalendarDaysInMonth,
  resolvePayrollSalaryDivisor,
  calculateCalendarDayPayrollAttendance,
  resolveOvernightAttendanceSession,
  calculateDailyOvertimeFromWorkedMinutes
} from '../services/attendanceCalculationEngine';
import {
  evaluateShiftAttendance,
  resolveEmployeeAssignedShift,
  ShiftWindowEvaluation
} from '../services/shiftAttendanceEngine';
import { formatTimeDisplay, formatDateDDMMYYYY, formatDateTimeDDMMYYYY, normalizeToYYYYMMDD } from '../utils/dateUtils';
import { createExpenseClaim, fetchExpenseClaims, approveExpenseApi, rejectExpenseApi } from '../services/expenseService';
import { authService, clearTenantLocalStorageCaches } from '../services/authService';
import {
  getTodayKolkata,
  validateRequestDate,
  validateDateRange,
  checkDuplicateLeaveRequest,
  checkDuplicateShiftRequest,
  checkDuplicateAdvanceRequest,
  checkDuplicateFieldAssignment,
  checkDuplicateMissedPunchRequest,
  checkDuplicateOtRequest,
  checkDuplicateExpense,
  PAST_DATE_ERROR_MESSAGE,
  DUPLICATE_REQUEST_ERROR_MESSAGE,
  REQUEST_REASON_ERROR_MESSAGE,
  validateRequestReason
} from '../utils/requestValidation';

export const calculateDistanceMeters = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371e3; // metres
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lng2 - lng1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
};

const INITIAL_GEOFENCE_CONFIG: GeofenceConfig = {
  enabled: false,
  officeName: '',
  centerLat: 0,
  centerLng: 0,
  radiusMeters: 250,
  enforceStrictly: true,
  googleMapsLink: '',
  address: ''
};

const DEPRECATED_DEFAULT_LOAN_POLICY_NAMES = new Set([
  'standard advance salary',
  'long term employee welfare loan'
]);
const EMPLOYEE_PROFILES_SETTING_KEY = 'employee_profiles_data';

// Default RBAC Permission Matrix for remaining 5 roles
const DEFAULT_PERMISSIONS: PermissionMatrix = {
  'Super Admin': {
    dashboard: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    recruitment: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    finance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    notifications: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    payroll: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    advance_salary: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    petty_cash: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    field_allowance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    organization: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'CEO': {
    dashboard: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    recruitment: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    finance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    notifications: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    payroll: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    advance_salary: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    petty_cash: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    field_allowance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    organization: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'HR Manager': {
    dashboard: ['view', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'export'],
    attendance: ['view', 'create', 'edit', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'export'],
    recruitment: ['view', 'create', 'edit', 'approve', 'export'],
    finance: ['view', 'create', 'export'], // NO approve - CEO sole approver
    notifications: ['view', 'create'],
    payroll: ['view', 'create', 'edit', 'export'], // Batches require CEO sign-off
    advance_salary: ['view', 'create', 'export'], // NO approve - CEO sole approver
    petty_cash: ['view'],
    field_allowance: ['view', 'create', 'edit', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'export'],
    organization: ['view', 'edit'],
    assets: ['view', 'create', 'edit', 'export'],
    settings: ['view'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'HR Admin': {
    dashboard: ['view', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'export'],
    attendance: ['view', 'create', 'edit', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'export'],
    tasks: ['view', 'create', 'edit'],
    recruitment: ['view', 'create', 'edit', 'approve'],
    finance: ['view', 'create', 'export'], // NO approve - CEO sole approver
    notifications: ['view', 'create'],
    payroll: ['view', 'create', 'edit', 'export'],
    advance_salary: ['view', 'create', 'export'], // NO approve - CEO sole approver
    petty_cash: ['view'],
    field_allowance: ['view', 'create', 'edit', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'export'],
    organization: ['view', 'create', 'edit', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'edit'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'HR': {
    dashboard: ['view', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'export'],
    attendance: ['view', 'create', 'edit', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'export'],
    recruitment: ['view', 'create', 'edit', 'approve', 'export'],
    finance: ['view', 'create', 'export'], // NO approve - CEO sole approver
    notifications: ['view', 'create'],
    payroll: ['view', 'create', 'edit', 'export'],
    advance_salary: ['view', 'create', 'export'], // NO approve - CEO sole approver
    petty_cash: ['view'],
    field_allowance: ['view', 'create', 'edit', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'export'],
    organization: ['view', 'create', 'edit', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'edit'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Admin': {
    dashboard: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    recruitment: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    finance: ['view', 'create', 'edit', 'export'], // NO approve
    notifications: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    payroll: ['view', 'create', 'edit', 'delete', 'export'],
    advance_salary: ['view', 'create', 'edit', 'export'], // NO approve
    petty_cash: ['view', 'create', 'export'],
    field_allowance: ['view', 'create', 'edit', 'approve', 'export'],
    accounts_payment: [],
    reports: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    organization: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Department Manager': {
    dashboard: ['view'],
    employees: ['view'],
    face_attendance: ['view'],
    attendance: ['view', 'approve'],
    gps_geofence: [],
    leaves: ['view', 'approve'],
    shifts: ['view', 'approve'],
    performance: ['view', 'edit'],
    tasks: ['view', 'create', 'edit', 'delete'],
    recruitment: ['view'],
    finance: ['view'], // NO financial approval
    notifications: ['view'],
    payroll: [],
    advance_salary: ['view', 'create'],
    petty_cash: ['view'],
    field_allowance: ['view', 'create', 'edit'],
    accounts_payment: [],
    reports: ['view'],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Employee': {
    dashboard: ['view'],
    employees: [],
    face_attendance: ['view', 'create'],
    attendance: [],
    gps_geofence: [],
    leaves: ['view', 'create'],
    shifts: ['view', 'create'],
    performance: ['view'],
    tasks: ['view', 'edit'],
    recruitment: ['view', 'create'], // Referral
    finance: ['view', 'create'],
    notifications: ['view'],
    payroll: ['view'], // Payslip only
    advance_salary: ['view', 'create'],
    petty_cash: ['view'],
    field_allowance: ['view', 'create', 'edit'],
    accounts_payment: [],
    reports: [],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Finance Manager': {
    dashboard: ['view'],
    employees: [], // ACCOUNTS: No unrestricted access to employee directory
    face_attendance: ['view', 'create'], // Self punching
    attendance: [], // ACCOUNTS: No company-wide attendance access
    gps_geofence: [],
    leaves: ['view', 'create'], // Self leaves
    shifts: ['view'],
    performance: ['view'], // Self performance
    tasks: ['view', 'edit'], // Assigned tasks
    recruitment: [],
    finance: ['view', 'create'], // Personal claims only
    notifications: ['view', 'create'],
    payroll: ['view'], // Self payslip only
    advance_salary: ['view', 'create'], // Self advance salary only
    petty_cash: ['view'], // Personal desk
    field_allowance: ['view', 'create', 'edit', 'export'],
    accounts_payment: ['view', 'create', 'export'], // Accounts financial payment processing
    reports: [],
    organization: ['view'],
    assets: [],
    settings: [],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Task Creator': {
    dashboard: ['view'],
    employees: ['view'],
    face_attendance: ['view'],
    attendance: ['view'],
    gps_geofence: [],
    leaves: ['view'],
    shifts: ['view'],
    performance: ['view'],
    tasks: ['view', 'create', 'edit', 'export'],
    recruitment: ['view'],
    finance: ['view'],
    notifications: ['view'],
    payroll: [],
    advance_salary: ['view'],
    reports: ['view'],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Assignee': {
    dashboard: ['view'],
    employees: [],
    face_attendance: ['view', 'create'],
    attendance: ['view'],
    gps_geofence: [],
    leaves: ['view', 'create'],
    shifts: ['view'],
    performance: ['view'],
    tasks: ['view', 'edit'],
    recruitment: ['view'],
    finance: ['view'],
    notifications: ['view'],
    payroll: ['view'],
    advance_salary: ['view', 'create'],
    reports: [],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
    customer_data: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    whatsapp_crm: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  },
  'Responsible Person': {
    dashboard: ['view'],
    employees: ['view'],
    face_attendance: ['view'],
    attendance: ['view'],
    gps_geofence: [],
    leaves: ['view'],
    shifts: ['view'],
    performance: ['view'],
    tasks: ['view', 'create', 'edit', 'approve', 'export'],
    recruitment: ['view'],
    finance: ['view'],
    notifications: ['view'],
    payroll: [],
    advance_salary: ['view'],
    reports: ['view'],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
  },
  'Department Head': {
    dashboard: ['view', 'export'],
    employees: ['view'],
    face_attendance: ['view'],
    attendance: ['view', 'approve'],
    gps_geofence: [],
    leaves: ['view', 'approve'],
    shifts: ['view', 'approve'],
    performance: ['view', 'edit', 'export'],
    tasks: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    recruitment: ['view'],
    finance: ['view', 'approve'],
    notifications: ['view', 'create'],
    payroll: ['view'],
    advance_salary: ['view', 'approve'],
    reports: ['view', 'export'],
    organization: ['view'],
    assets: ['view'],
    settings: ['view'],
  },
  'Manager': {
    dashboard: ['view'],
    employees: ['view'],
    face_attendance: ['view'],
    attendance: ['view', 'approve'],
    gps_geofence: [],
    leaves: ['view', 'approve'],
    shifts: ['view', 'approve'],
    performance: ['view', 'edit'],
    tasks: ['view', 'create', 'edit', 'approve', 'export'],
    recruitment: ['view'],
    finance: ['view', 'approve'],
    notifications: ['view'],
    payroll: [],
    advance_salary: ['view', 'approve'],
    reports: ['view'],
    organization: ['view'],
    assets: ['view'],
    settings: [],
  },
  'Management': {
    dashboard: ['view', 'export'],
    employees: ['view', 'export'],
    face_attendance: ['view'],
    attendance: ['view', 'export'],
    gps_geofence: ['view'],
    leaves: ['view', 'export'],
    shifts: ['view'],
    performance: ['view', 'export'],
    tasks: ['view', 'export'],
    recruitment: ['view', 'export'],
    finance: ['view', 'export'],
    notifications: ['view'],
    payroll: ['view', 'export'],
    advance_salary: ['view', 'approve', 'export'],
    reports: ['view', 'export'],
    organization: ['view', 'export'],
    assets: ['view', 'export'],
    settings: ['view'],
  },
  'ERP Administrator': {
    dashboard: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    employees: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    face_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    attendance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    gps_geofence: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    leaves: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    shifts: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    performance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    tasks: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    recruitment: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    finance: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    notifications: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    payroll: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    advance_salary: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    reports: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    organization: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    assets: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
    settings: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  }
};

// Initial Enterprise Configuration Datasets

const INITIAL_LEAVE_POLICIES: LeavePolicyItem[] = [];

const INITIAL_HOLIDAYS: HolidayItem[] = [];

const INITIAL_ATTENDANCE_POLICIES: AttendancePolicyItem[] = [];

const INITIAL_WEEKLY_SCHEDULES: WeeklyScheduleItem[] = [
  {
    id: 'ws-default',
    name: 'General Weekly Off',
    workingDays: 'Monday, Tuesday, Wednesday, Thursday, Friday, Saturday',
    offDays: 'Sunday',
    isDefault: true
  }
];

const INITIAL_GLOBAL_ATTENDANCE_CONFIG: GlobalAttendanceConfig = {
  attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
  attendanceTimezone: 'Asia/Kolkata',
  trackInOutTime: true,
  noAttendanceWithoutPunchOut: true,
  allowMultiplePunches: false,
  lateGraceMinutes: 15,
  maxLateEntriesPerMonth: 3,
  latePenaltyDeduction: '0.5 Day Leave after 3 Late Marks',
  trackEarlyOut: true,
  earlyOutGraceMinutes: 15,
  trackBreaks: true,
  maxBreakMinutes: 60,
  autoPunchOutAfterHours: 12,
  enableAutoApproval: true,
  autoApproveDays: 3,
  enableOvertime: true,
  normalOtMultiplier: 1.5,
  holidayOtMultiplier: 2.0,
  minOtTriggerMinutes: 30,
  maxOtHoursPerMonth: 50,
  requireOtPreApproval: true,
  autoCreditOtToPayroll: true,
  compOffMinHoursHalfDay: 4,
  compOffMinHoursFullDay: 8,
  compOffValidityDays: 60,
  compOffMaxAccrualPerMonth: 3,
  compOffRequireManagerApproval: true,
  compOffAllowEncashment: false
};

const INITIAL_POLICY_DOCUMENTS: PolicyDocumentItem[] = [];

const INITIAL_BUSINESS_SETTINGS: BusinessProfileSettings = {
  logoUrl: '',
  logoStatus: 'Not Added',
  businessName: '',
  businessCode: '',
  email: '',
  phone: '',
  type: '',
  address: '',
  gstin: '',
  pan: '',
  cin: '',
  employeeCodeGeneration: 'Manual',
  employeeCodePrefix: 'EMP',
  employeeCodeSample: 'EMP-001',
  administrator: '',
  currency: 'INR - ₹ (India)',
  currencySymbol: '₹',
  currencyCode: 'INR',
  timeZone: 'Indian Standard Time (IST) (UTC+05:30)',
  category: '',
  bankName: '',
  bankAccountNo: '',
  bankIfsc: '',
  bankBranch: '',
  emailConfig: 'Not Configured',
  smtpHost: '',
  smtpPort: '',
  smtpUser: '',
  activeEntity: ''
};



const INITIAL_BRANCHES: BranchItem[] = [];

const INITIAL_DESIGNATIONS: DesignationItem[] = [];

export const INITIAL_GRADES: GradeItem[] = [];

export const INITIAL_EMPLOYMENT_TYPES: EmploymentTypeItem[] = [];

export const INITIAL_EMPLOYEE_CATEGORIES: EmployeeCategoryItem[] = [];

export const INITIAL_EMPLOYEE_CONFIG: EmployeeConfigSettings = {
  idFormatPrefix: 'EMP',
  idFormatDigits: 3,
  idStartingNumber: 1,
  autoGenerateId: true,
  defaultProbationMonths: 6,
  defaultNoticeDays: 30,
  autoConfirmProbation: false,
  customFields: [],
  documentTypes: []
};

export const INITIAL_APPROVAL_WORKFLOWS: ApprovalWorkflowItem[] = [];

export const INITIAL_NOTIFICATION_TRIGGERS: NotificationTriggerConfig[] = [];

export const INITIAL_GENERAL_SYSTEM_CONFIG: GeneralSystemConfig = {
  language: 'English (US / IN)',
  theme: 'Notion Slate Clean Light',
  dateFormat: 'DD/MM/YYYY',
  timeFormat: '12 Hours (AM/PM)',
  currency: 'Indian Rupee (INR)',
  currencySymbol: '₹',
  tablePagination: 10,
  auditLogsEnabled: true
};

export const INITIAL_INTEGRATIONS_CONFIG: IntegrationsConfig = {
  biometricDevice: {
    enabled: false,
    provider: 'eSSL & ZKTeco Biometric SDK',
    ipAddress: '',
    port: 0,
    syncIntervalMins: 15,
    status: 'Disconnected'
  },
  mapsApi: {
    enabled: false,
    provider: 'Google Maps Telemetry API',
    apiKey: ''
  },
  emailSmtp: {
    enabled: false,
    host: '',
    port: 0,
    user: '',
    secure: true
  },
  smsGateway: {
    enabled: false,
    provider: 'Twilio SMS Cloud',
    senderId: '',
    apiKey: ''
  },
  whatsappApi: {
    enabled: false,
    provider: 'Meta WhatsApp Cloud Business API',
    phoneNumberId: '',
    apiKey: ''
  },
  accountingSoftware: {
    enabled: false,
    software: 'Tally Prime XML Sync & Zoho Books',
    syncFormat: 'Tally XML / Zoho JSON',
    autoExportMonthly: false
  },
  webhooks: {
    enabled: false,
    endpointUrl: '',
    secretKey: '',
    subscribedEvents: ['employee.created', 'attendance.punched', 'leave.approved', 'payroll.processed']
  }
};

interface HRMSContextType {
  currentUser: User;
  updateCurrentUser: (updates: Partial<User>) => void;
  switchRole: (role: Role) => void;
  hasPermission: (module: ModuleName, action: PermissionAction) => boolean;
  permissionMatrix: PermissionMatrix;
  updatePermission: (role: Role, module: ModuleName, action: PermissionAction, enabled: boolean) => void;

  employees: Employee[];
  employeesError: string | null;
  isEmployeesLoading: boolean;
  addEmployee: (emp: Omit<Employee, 'id'>, options?: { persistToCloud?: boolean }) => void;
  updateEmployee: (id: string, empData: Partial<Employee>, options?: {
    expectedVersion?: number;
    forceReapplyVersion?: number;
    changedFields?: string[];
    baseValues?: Record<string, any>;
    shiftEffectiveFrom?: string;
    salaryEffectiveFrom?: string;
    weeklyOffEffectiveFrom?: string;
    revisionReason?: string;
  }) => Promise<{
    success: boolean;
    code?: string;
    error?: any;
    data?: Employee;
    dependencies?: any;
    currentVersion?: number;
    conflictingFields?: Array<{ field: string; baseValue?: unknown; serverValue: unknown; incomingValue: unknown }>;
    latestEmployee?: any;
  }> | void;
  deleteEmployee: (id: string) => Promise<{ success: boolean; message?: string }> | any;
  deleteMultipleEmployees: (ids: string[]) => Promise<{ success: boolean; deletedCount: number; message?: string }>;
  refreshEmployees: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  syncAllWithCloud: () => Promise<void>;
  resetEmployeeLogin: (employeeId: string) => Promise<{ success: boolean; message: string; temporaryPassword?: string }>;
  updateEmployeeLoginStatus: (employeeId: string, status: 'ACTIVE' | 'DISABLED' | 'DEACTIVATED') => Promise<{ success: boolean; message: string }>;
  changeEmployeePassword: (identifier: string, newPassword: string) => { success: boolean; message: string };

  attendanceRecords: AttendanceRecord[];
  markAttendance: (empId: string, status: AttendanceRecord['status'], method: AttendanceRecord['method'], location?: AttendanceRecord['location'], photoUrl?: string) => { success: boolean; message: string };
  applyServerAttendanceRecord: (record: AttendanceRecord) => void;
  attendanceAuditLogs: AttendanceAuditLog[];
  correctAttendanceRecord: (params: {
    attendanceId: string;
    status: AttendanceRecord['status'];
    checkIn?: string | null;
    checkOut?: string | null;
    breakDurationMinutes?: number;
    halfDayType?: 'First Half' | 'Second Half';
    absentReason?: 'Unauthorized Absence' | 'No Show' | 'Attendance Not Recorded' | 'Other';
    leaveType?: string;
    leaveDuration?: 'Full Day' | 'First Half' | 'Second Half';
    wfhReason?: string;
    wfhSource?: 'Approved WFH Request' | 'HR Assigned' | 'Manual';
    otHours?: number;
    approvedOtHours?: number;
    otStatus?: 'Pending' | 'Approved' | 'Rejected' | 'Paid';
    otReason?: string;
    reason: string;
    changedBy: string;
  }) => { success: boolean; message: string };
  addManualAttendanceRecord: (entry: {
    employeeId: string;
    date: string;
    status: AttendanceRecord['status'];
    checkIn?: string | null;
    checkOut?: string | null;
    breakDurationMinutes?: number;
    workingHours?: number;
    halfDayType?: 'First Half' | 'Second Half';
    otHours?: number;
    reason: string;
    addedBy: string;
    skipRemoteSync?: boolean;
    persistedRecordId?: string;
  }) => { success: boolean; message: string };

  // Enterprise Attendance & Overtime Module
  missedPunchRequests: MissedPunchRequest[];
  submitMissedPunchRequest: (req: Omit<MissedPunchRequest, 'id' | 'status' | 'submittedAt'>) => { success: boolean; message: string };
  approveMissedPunchRequest: (id: string, reviewedBy: string, remarks?: string) => void;
  rejectMissedPunchRequest: (id: string, reviewedBy: string, remarks?: string) => void;
  editAndApproveMissedPunchRequest: (id: string, adjustedCheckIn: string, adjustedCheckOut: string, reviewedBy: string, remarks?: string) => void;

  overtimeRequests: OvertimeRequest[];
  submitOtRequest: (req: Omit<OvertimeRequest, 'id' | 'status' | 'approvedOtHours' | 'submittedAt'>) => { success: boolean; message: string };
  approveOtRequest: (id: string, approvedHours: number, reviewedBy: string, remarks?: string, multiplier?: OvertimeRequest['multiplier']) => void;
  rejectOtRequest: (id: string, reviewedBy: string, remarks?: string) => void;
  editAndApproveOtRequest: (id: string, approvedHours: number, reviewedBy: string, remarks?: string, multiplier?: OvertimeRequest['multiplier']) => void;
  deleteOtRequest: (id: string) => void;
  addManualOtEntry: (entry: { employeeId: string; date: string; hours: number; hourlyRate: number; multiplier: OvertimeRequest['multiplier']; reason: string; addedBy: string }) => { success: boolean; message: string };
  identifyAttendanceOvertime: () => { addedCount: number; restrictedCount: number; message: string };

  departmentOtPolicies: DepartmentOtPolicy[];
  updateDepartmentOtPolicy: (id: string, policy: Partial<DepartmentOtPolicy>) => void;
  employeeOtPolicies: EmployeeOtPolicy[];
  updateEmployeeOtPolicy: (id: string, policy: Partial<EmployeeOtPolicy>) => void;
  overtimePolicy: OvertimePolicy;
  updateOvertimePolicy: (policy: Partial<OvertimePolicy>) => void;
  attendancePolicyConfig: AttendancePolicyConfig;
  updateAttendancePolicyConfig: (config: Partial<AttendancePolicyConfig>) => void;
  attendanceGlobalSettings: AttendanceGlobalSettings;
  updateAttendanceGlobalSettings: (settings: Partial<AttendanceGlobalSettings>) => void;
  recordEmployeePunch: (type: 'Check-In' | 'Check-Out', method?: AttendanceRecord['method']) => { success: boolean; message: string };
  getEmployeeShiftAttendanceState: (empId?: string) => ShiftWindowEvaluation;

  faceLogs: FaceLog[];
  addFaceLog: (log: Omit<FaceLog, 'id'>) => void;

  leaveRequests: LeaveRequest[];
  applyLeave: (req: Omit<LeaveRequest, 'id' | 'status' | 'appliedDate'>) => void;
  approveLeave: (id: string, approvedBy: string, comment?: string) => void;
  rejectLeave: (id: string, approvedBy: string, comment?: string) => void;
  deleteLeaveRequest: (id: string, reason?: string) => Promise<boolean>;
  applyMusterRollPaidLeave: (params: {
    employee: Employee;
    dateStr: string;
    leaveType: string;
    reason: string;
    approvedBy: string;
  }) => Promise<{ success: boolean; leaveId?: string; error?: string }>;
  clearMusterRollLeaveForDate: (params: {
    employee: Employee;
    dateStr: string;
    reason?: string;
  }) => Promise<void>;

  shifts: Shift[];
  shiftRequests: ShiftRequest[];
  addShift: (shift: Omit<Shift, 'id' | 'assignedEmployeeCount'>) => void;
  updateShift: (id: string, updates: Partial<Shift>) => void;
  deleteShift: (id: string) => void;
  bulkAssignShift: (shiftId: string, employeeIds: string[], effectiveFrom?: string) => Promise<{ success: boolean; updatedCount: number }>;
  requestShiftChange: (req: Omit<ShiftRequest, 'id' | 'status'>) => void;
  approveShiftRequest: (id: string, approvedBy: string) => void;
  rejectShiftRequest: (id: string, rejectedBy: string, reason?: string) => void;

  tasks: TaskItem[];
  addTask: (tsk: Omit<TaskItem, 'id' | 'createdAt'>) => void;
  updateTaskStatus: (id: string, status: TaskItem['status']) => void;
  deleteTask: (id: string) => void;

  // Enhanced Enterprise Task Management
  enhancedTasks: TaskItemEnhanced[];
  refreshTasks: () => Promise<void>;
  createEnhancedTask: (task: Omit<TaskItemEnhanced, 'id' | 'taskNumber' | 'overallProgress' | 'overallStatus' | 'updates' | 'comments' | 'attachments' | 'timeline' | 'auditLogs' | 'createdAt' | 'updatedAt'> & Partial<Pick<TaskItemEnhanced, 'assignees' | 'attachments'>>) => TaskItemEnhanced;
  updateEnhancedTask: (taskId: string, updates: Partial<Pick<TaskItemEnhanced, 'title' | 'description' | 'expectedOutput' | 'priority' | 'dueDate' | 'taskCategory'>>) => void;
  markTaskViewed: (taskId: string) => void;
  markTaskDailyReportsSeen: (taskId: string) => void;
  refreshTasksFromServer: () => Promise<void>;
  updateAssigneeProgress: (taskId: string, assigneeId: string, progressPercentage: number, individualStatus: TaskAssigneeStatus, latestRemark?: string, completionEvidence?: TaskCompletionEvidence) => void;
  closeTask: (taskId: string, closedBy: string, closureRemarks?: string) => void;
  reopenTask: (taskId: string, reopenedBy: string, reopenReason: string) => void;
  addTaskDailyReport: (taskId: string, report: {
    reportDate: string;
    workDoneToday: string;
    planForTomorrow?: string;
    blockersOrIssues?: string;
    hoursSpent?: number;
    processStatus: TaskAssigneeStatus;
  }) => void;
  updateTaskProcessStatus: (taskId: string, newStatus: TaskAssigneeStatus, remarks?: string, targetAssigneeId?: string) => void;
  addTaskComment: (taskId: string, content: string, attachments?: string[]) => void;
  addTaskAttachment: (taskId: string, attachment: Omit<TaskAttachment, 'id' | 'taskId' | 'uploadedAt'>) => void;
  addTaskLink: (taskId: string, link: { title: string; url: string }) => void;
  deleteTaskLink: (taskId: string, linkId: string) => void;
  convertMOMActionToTask: (momId: string, actionItemId: string) => TaskItemEnhanced | null;
  syncMOMTask: (taskId: string) => void;
  deleteEnhancedTask: (taskId: string) => void;

  taskMasters: TaskMasterItem[];
  addTaskMaster: (item: Omit<TaskMasterItem, 'id'>) => void;
  updateTaskMaster: (id: string, updates: Partial<TaskMasterItem>) => void;
  deleteTaskMaster: (id: string) => void;

  momMeetings: MOMMeeting[];
  addMOMMeeting: (meeting: Omit<MOMMeeting, 'id' | 'meetingNumber'>) => void;

  escalationRules: TaskEscalationRule[];
  updateEscalationRule: (id: string, updates: Partial<TaskEscalationRule>) => void;

  taskWeights: TaskPerformanceWeights;
  updateTaskWeights: (weights: Partial<TaskPerformanceWeights>) => void;

  performanceScores: PerformanceScore[];

  jobOpenings: JobOpening[];
  candidates: Candidate[];
  addJobOpening: (job: Omit<JobOpening, 'id' | 'postedDate' | 'applicantsCount'>) => void;
  updateJobOpeningStatus: (jobId: string, status: JobOpening['status']) => void;
  deleteJobOpening: (jobId: string) => void;
  updateCandidateStage: (candidateId: string, newStage: Candidate['stage']) => void;
  referCandidate: (cand: Omit<Candidate, 'id' | 'stage' | 'appliedDate'>) => void;
  reviewReferral: (candidateId: string, status: 'Accepted' | 'Rejected', reviewerName: string, notes?: string, newStage?: Candidate['stage']) => void;

  expenses: Expense[];
  addExpense: (exp: Omit<Expense, 'id' | 'status'>) => Promise<{ success: boolean; message?: string }>;
  approveExpense: (
    id: string,
    approvedBy: string,
    nextStatus: Expense['status'],
    options?: {
      rejectionReason?: string;
      paymentDetails?: {
        amountPaid: number;
        paymentMode: 'Bank Transfer' | 'UPI' | 'Cash' | 'Cheque';
        transactionRef?: string;
        remarks?: string;
        paymentProofUrl?: string;
      };
    }
  ) => void;
  deleteExpense: (id: string) => void;

  notifications: NotificationItem[];
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  markModuleNotificationsRead: (moduleName: string) => void;
  addNotification: (note: Omit<NotificationItem, 'id' | 'timestamp' | 'read'>) => void;
  pushSharedNotification: (note: Omit<NotificationItem, 'id' | 'timestamp' | 'read' | 'createdAt' | 'readBy' | 'senderKey'>) => void;
  sendLeaveReminder: (leave: LeaveRequest) => void;

  payrollRecords: PayrollRecord[];
  processPayrollBatch: (targetMonth?: string, targetYear?: number) => void | Promise<void>;
  recalculatePayrollBatch: (targetMonth?: string, targetYear?: number, forceApproved?: boolean, silent?: boolean) => void | Promise<void>;
  updateEmployeeSalaryScheme: (employeeId: string, withPf: boolean) => void;
  updatePayrollRecordAdvanceDeduction: (recordId: string, amount: number) => void;
  sendPayrollRecordsToAccounts: (recordIds: string[]) => void;
  markPayrollRecordsPaid: (recordIds: string[], paymentDetails?: PayrollRecord['disbursementDetails']) => void;

  departments: DepartmentItem[];
  addDepartment: (dept: Omit<DepartmentItem, 'id' | 'employeeCount'>) => Promise<{ success: boolean; data?: DepartmentItem; message?: string }> | void;
  updateDepartment: (id: string, updates: Partial<DepartmentItem>) => Promise<{ success: boolean; message?: string }> | void;
  deleteDepartment: (id: string) => Promise<{ success: boolean; message?: string }> | { success: boolean; message?: string };

  designations: DesignationItem[];
  addDesignation: (desig: Omit<DesignationItem, 'id'>) => void;
  updateDesignation: (id: string, updates: Partial<DesignationItem>) => void;
  deleteDesignation: (id: string) => { success: boolean; message?: string };

  canDeleteEmployee: (idOrEmpId: string) => { canDelete: boolean; reason?: string };
  canDeleteDepartment: (idOrName: string) => { canDelete: boolean; reason?: string };
  canDeleteBranch: (idOrName: string) => { canDelete: boolean; reason?: string };
  canDeleteShift: (idOrName: string) => { canDelete: boolean; reason?: string };
  canDeleteDesignation: (idOrTitle: string) => { canDelete: boolean; reason?: string };

  branches: BranchItem[];
  addBranch: (branch: Omit<BranchItem, 'id'>) => void;
  updateBranch: (id: string, branch: Partial<BranchItem>) => void;
  deleteBranch: (id: string) => void;
  addDepartmentToBranch: (branchId: string, departmentName: string) => void;
  removeDepartmentFromBranch: (branchId: string, departmentName: string) => void;

  assets: AssetItem[];
  addAsset: (asset: Omit<AssetItem, 'id'>) => void;
  updateAsset: (assetId: string, updates: Partial<AssetItem>) => void;
  assignAsset: (assetId: string, employeeId: string, employeeName: string, department: string) => void;
  deleteAsset: (assetId: string) => void;

  searchQuery: string;
  setSearchQuery: (query: string) => void;
  activeModule: ModuleName;
  setActiveModule: (mod: ModuleName) => void;
  activeSettingsTab: SettingsSubTab;
  setActiveSettingsTab: (tab: SettingsSubTab) => void;
  resetToDashboard: () => void;
  isInitialDataLoading: boolean;
  ensureFullAttendanceHistory: () => Promise<void>;

  workflowFormat: ApprovalWorkflowFormat;
  setWorkflowFormat: (format: ApprovalWorkflowFormat) => void;

  geofenceConfig: GeofenceConfig;
  updateGeofenceConfig: (config: Partial<GeofenceConfig>) => void;
  isGeofenceAdmin: boolean;

  // Enterprise Policies & Configurations
  leavePolicies: LeavePolicyItem[];
  addLeavePolicy: (policy: Omit<LeavePolicyItem, 'id'>) => void;
  updateLeavePolicy: (id: string, updates: Partial<LeavePolicyItem>) => void;
  deleteLeavePolicy: (id: string) => void;

  holidayPolicies: HolidayItem[];
  addHolidayPolicy: (holiday: Omit<HolidayItem, 'id'>) => void;
  updateHolidayPolicy: (id: string, updates: Partial<HolidayItem>) => void;
  deleteHolidayPolicy: (id: string) => void;

  attendancePolicies: AttendancePolicyItem[];
  addAttendancePolicy: (policy: Omit<AttendancePolicyItem, 'id'>) => void;
  updateAttendancePolicy: (id: string, updates: Partial<AttendancePolicyItem>) => void;
  deleteAttendancePolicy: (id: string) => void;

  weeklySchedules: WeeklyScheduleItem[];
  addWeeklySchedule: (schedule: Omit<WeeklyScheduleItem, 'id'>) => void;
  updateWeeklySchedule: (id: string, updates: Partial<WeeklyScheduleItem>) => void;
  deleteWeeklySchedule: (id: string) => void;

  attendanceConfig: GlobalAttendanceConfig;
  updateAttendanceConfig: (config: Partial<GlobalAttendanceConfig>) => void;

  policyDocuments: PolicyDocumentItem[];
  addPolicyDocument: (doc: Omit<PolicyDocumentItem, 'id'>) => void;
  updatePolicyDocument: (id: string, updates: Partial<PolicyDocumentItem>) => void;
  deletePolicyDocument: (id: string) => void;

  businessSettings: BusinessProfileSettings;
  updateBusinessSettings: (settings: Partial<BusinessProfileSettings>) => void;

  // Organization Masters
  grades: GradeItem[];
  addGrade: (grade: Omit<GradeItem, 'id'>) => void;
  updateGrade: (id: string, updates: Partial<GradeItem>) => void;
  deleteGrade: (id: string) => { success: boolean; message?: string };

  employmentTypes: EmploymentTypeItem[];
  addEmploymentType: (type: Omit<EmploymentTypeItem, 'id'>) => void;
  updateEmploymentType: (id: string, updates: Partial<EmploymentTypeItem>) => void;
  deleteEmploymentType: (id: string) => void;

  employeeCategories: EmployeeCategoryItem[];
  addEmployeeCategory: (cat: Omit<EmployeeCategoryItem, 'id'>) => void;
  updateEmployeeCategory: (id: string, updates: Partial<EmployeeCategoryItem>) => void;
  deleteEmployeeCategory: (id: string) => void;

  // Employee Configuration
  employeeConfig: EmployeeConfigSettings;
  updateEmployeeConfig: (config: Partial<EmployeeConfigSettings>) => void;

  // Workflows
  approvalWorkflows: ApprovalWorkflowItem[];
  addApprovalWorkflow: (wf: Omit<ApprovalWorkflowItem, 'id'>) => void;
  updateApprovalWorkflow: (id: string, updates: Partial<ApprovalWorkflowItem>) => void;
  deleteApprovalWorkflow: (id: string) => void;

  // Notifications
  notificationTriggers: NotificationTriggerConfig[];
  updateNotificationTrigger: (id: string, updates: Partial<NotificationTriggerConfig>) => void;

  // General & System Settings
  generalSystemConfig: GeneralSystemConfig;
  updateGeneralSystemConfig: (config: Partial<GeneralSystemConfig>) => void;

  // Integrations
  integrationsConfig: IntegrationsConfig;
  updateIntegrationsConfig: (config: Partial<IntegrationsConfig>) => void;

  // 5 New Core Enterprise Settings & Dynamic Policy Engine
  activeCompanyId: string;
  switchCompany: (companyId: string) => void;
  allEmployees?: Employee[];
  allPayrollRecords?: PayrollRecord[];
  companyInfo: CompanyInfo;
  updateCompanyInfo: (info: Partial<CompanyInfo>) => Promise<CompanyInfo>;

  companyBranches: CompanyBranch[];
  addCompanyBranch: (branch: Omit<CompanyBranch, 'id' | 'createdAt' | 'updatedAt'>) => void;
  updateCompanyBranch: (id: string, updates: Partial<CompanyBranch>) => void;
  deleteCompanyBranch: (id: string) => void;

  orgStructure: OrganizationStructure;
  updateOrgStructure: (structure: Partial<OrganizationStructure>) => void;
  editDepartment: (oldName: string, newName: string) => void;
  removeOrgDepartment: (name: string) => void;
  editDesignation: (oldTitle: string, newTitle: string) => void;
  removeOrgDesignation: (title: string) => void;
  editEmploymentType: (oldType: string, newType: string) => void;
  removeOrgEmploymentType: (type: string) => void;
  editWorkLocation: (oldLoc: string, newLoc: string) => void;
  removeOrgWorkLocation: (loc: string) => void;
  loadCompanyPreset: (preset: 'VRM' | 'BLANK') => void;

  masterAttendancePolicies: AttendancePolicy[];
  addMasterAttendancePolicy: (policy: Omit<AttendancePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => void;
  updateMasterAttendancePolicy: (id: string, updates: Partial<AttendancePolicy>) => void;
  archiveMasterAttendancePolicy: (id: string) => void;
  toggleMasterAttendancePolicyStatus: (id: string) => void;
  deleteMasterAttendancePolicy: (id: string) => void;

  attendanceCorrections: AttendanceCorrectionRequest[];
  submitAttendanceCorrection: (req: Omit<AttendanceCorrectionRequest, 'id' | 'submittedAt' | 'status'>) => void;
  reviewAttendanceCorrection: (id: string, decision: 'Approved' | 'Rejected', comment?: string, adjustedTime?: { checkIn?: string; checkOut?: string }) => void;

  masterLeavePolicies: MasterLeavePolicy[];
  addMasterLeavePolicy: (policy: Omit<MasterLeavePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => void;
  updateMasterLeavePolicy: (id: string, updates: Partial<MasterLeavePolicy>) => void;
  archiveMasterLeavePolicy: (id: string) => void;
  toggleMasterLeavePolicyStatus: (id: string) => void;
  deleteMasterLeavePolicy: (id: string) => void;
  resetMasterLeavePoliciesToDefault: () => void;

  // Sandwich Leave Policy Engine
  sandwichPolicies: SandwichLeavePolicy[];
  sandwichAuditLogs: SandwichAuditLog[];
  createSandwichPolicy: (policy: Omit<SandwichLeavePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => void;
  updateSandwichPolicy: (id: string, updates: Partial<SandwichLeavePolicy>, reason?: string) => void;
  archiveSandwichPolicy: (id: string) => void;
  toggleSandwichPolicyStatus: (id: string) => void;
  deleteSandwichPolicy: (id: string) => void;
  overrideSandwichCalculation: (leaveRequestId: string, overrideData: {
    excludedDates?: string[];
    includedDates?: string[];
    adjustedPayType?: SandwichPayType;
    adjustedDaysCount?: number;
    internalReason: string;
  }) => void;
  computeSandwichCalculation: (params: {
    employeeId: string;
    leaveType: string;
    startDate: string;
    endDate: string;
  }) => SandwichCalculationResult;
  addSandwichAuditLog: (log: Omit<SandwichAuditLog, 'id' | 'timestamp' | 'user' | 'userRole'>) => void;

  payrollSettingsConfig: PayrollSettingsConfig;
  statutorySettingsHistory: StatutorySettingRecord[];
  refreshStatutorySettings: () => Promise<void>;
  updatePayrollSettingsConfig: (config: Partial<PayrollSettingsConfig>) => void;
  toggleSalaryComponent: (code: string) => void;

  rewardPolicies: RewardPolicy[];
  addRewardPolicy: (policy: Omit<RewardPolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => void;
  updateRewardPolicy: (id: string, updates: Partial<RewardPolicy>) => void;
  archiveRewardPolicy: (id: string) => void;
  deleteRewardPolicy: (id: string) => void;
  toggleRewardPolicyStatus: (id: string) => void;

  employeeRewardRecords: EmployeeRewardRecord[];
  grantRewardToEmployee: (grant: Omit<EmployeeRewardRecord, 'id' | 'grantedDate' | 'payrollStatus'>) => void;

  policyAuditLogs: PolicyAuditLog[];
  addPolicyAuditLog: (log: Omit<PolicyAuditLog, 'id' | 'timestamp'>) => void;

  // Advance Salary / Loan Policy & Management
  loanPolicies: LoanPolicy[];
  activeLoanPolicy: LoanPolicy | undefined;
  createLoanPolicy: (policy: Omit<LoanPolicy, 'id' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy'>) => void;
  updateLoanPolicy: (id: string, updates: Partial<LoanPolicy>) => void;
  deleteLoanPolicy: (id: string) => void;

  loanRecords: LoanRecord[];
  loanRecordsLoading: boolean;
  loanRecordsError: string | null;
  loanSummary: AdvanceSalarySummary | null;
  refreshLoanRecords: () => Promise<void>;
  submitLoanRequest: (request: Omit<LoanRecord, 'id' | 'requestedDate' | 'status' | 'outstandingBalance' | 'repaymentSchedule' | 'auditLogs'>) => Promise<{ success: boolean; message: string; loanId?: string }>;
  reviewLoanRequest: (id: string, options: {
    action: 'Approve' | 'Reject';
    approvedAmount?: number;
    approvedMonths?: number;
    monthlyDeduction?: number;
    deductionStartMonth?: string;
    internalHrNotes?: string;
    employeeVisibleNotes?: string;
    rejectionReason?: string;
  }) => Promise<{ success: boolean; message?: string }>;
  disburseLoan: (id: string, details: {
    disbursedDate: string;
    disbursedAmount: number;
    paymentMode: 'NEFT' | 'IMPS' | 'Cheque' | 'Cash' | 'Bank Transfer' | 'UPI';
    transactionRef?: string;
    notes?: string;
    paymentProofUrl?: string;
  }) => Promise<{ success: boolean; message?: string }>;
  recordManualRepayment: (id: string, repayment: {
    amount: number;
    repaymentDate: string;
    paymentMode: 'Cash' | 'Bank Transfer' | 'Cheque' | 'UPI' | 'NEFT' | 'Other';
    referenceNumber?: string;
    notes?: string;
  }) => Promise<{ success: boolean; message?: string }>;
  calculateEmployeeLoanEligibility: (employeeId: string, policyId?: string) => {
    isEligible: boolean;
    ineligibleReason?: string;
    employmentDurationMonths: number;
    monthlySalary: number;
    maxEligibleAmount: number;
    activeLoansCount: number;
    currentOutstanding: number;
    policy: LoanPolicy;
  };

  // Field Duty & Live GPS Tracking
  fieldAssignments: FieldAssignment[];
  tripSessions: FieldTripSession[];
  trackingAlerts: TrackingAlert[];
  liveTrackingRuntimeState: {
    status: 'inactive' | 'active' | 'paused_background' | 'gps_interrupted';
    tripId?: string;
    reason?: string;
    lastFixAt?: string;
    accuracyMeters?: number;
  };
  createFieldAssignment: (data: Omit<FieldAssignment, 'id' | 'createdAt' | 'updatedAt'>) => FieldAssignment;
  updateFieldAssignment: (id: string, updates: Partial<FieldAssignment>) => void;
  cancelFieldAssignment: (id: string) => void;
  startTrip: (assignmentId: string, startLat: number, startLng: number, startAddress?: string) => FieldTripSession;
  adoptServerTrackingSession: (session: {
    id: string;
    employeeId: string;
    employeeName?: string;
    department?: string;
    startLat?: number;
    startLng?: number;
    startAddress?: string;
    tripStartTime?: string;
    attendanceRecordId?: string;
    totalKm?: number;
    status?: string;
    trackingStatus?: string;
    gpsStatus?: string;
    gpsQuality?: string;
  }) => void;
  finalizeServerTrackingSession: (
    tripId: string,
    summary?: {
      endLat?: number;
      endLng?: number;
      endAddress?: string;
      totalKm?: number;
      gpsQuality?: string;
    }
  ) => void;
  recordLocationPoint: (tripId: string, point: Omit<LocationPoint, 'id' | 'tripId'>) => void;
  endTrip: (tripId: string, endLat: number, endLng: number, endAddress?: string) => void;
  fieldCheckIn: (assignmentId: string, lat: number, lng: number, address?: string) => { success: boolean; message: string };
  fieldCheckOut: (assignmentId: string) => void;
  resolveTrackingAlert: (alertId: string) => void;
  getTodayFieldAssignment: (employeeId: string) => FieldAssignment | undefined;
  refreshTrackingData: () => Promise<void>;
  applyLiveTrackingEvent: (event: any) => void;
}

const HRMSContext = createContext<HRMSContextType | undefined>(undefined);

/**
 * Attendance check_in / check_out are TIMESTAMPTZ columns. Supabase returns them in UTC
 * (e.g. "2026-10-06T12:48:30+00:00"). Convert strictly to Indian Standard Time (IST) 12-hour AM/PM format.
 */
const dbTimestampToLocalHHMM = (value?: string | null): string | null => {
  if (!value) return null;
  const formatted = formatTimeDisplay(value, '');
  return formatted && formatted !== '—' && formatted !== '--:--' ? formatted : null;
};

/** Convert a local date + wall-clock time ("HH:MM", "HH:MM:SS" or "hh:mm AM") into a UTC ISO instant for TIMESTAMPTZ storage in IST (+05:30). */
const localDateTimeToIso = (date: string, time?: string | null): string | null => {
  if (!date || !time) return null;
  const cleanTime = String(time).trim().replace('.', ':');
  const match = cleanTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const mins = parseInt(match[2], 10);
  const secs = match[3] ? parseInt(match[3], 10) : 0;
  const meridiem = match[4]?.toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;

  let y = 0, m = 0, d = 0;
  if (date.includes('/')) {
    const parts = date.split('/').map(n => parseInt(n, 10));
    if (parts[0] > 1000) {
      [y, m, d] = parts;
    } else {
      [d, m, y] = parts;
    }
  } else if (date.includes('-')) {
    const parts = date.split('-').map(n => parseInt(n, 10));
    if (parts[0] > 1000) {
      [y, m, d] = parts;
    } else {
      [d, m, y] = parts;
    }
  }
  if (!y || !m || !d) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const isoLocal = `${pad(y)}-${pad(m)}-${pad(d)}T${pad(hours)}:${pad(mins)}:${pad(secs)}+05:30`;
  const parsed = new Date(isoLocal);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

export const HRMSProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // VPS database architecture: purge any remaining business data from browser localStorage
  if (typeof window !== 'undefined') {
    try {
      const STORAGE_MODE = 'vrm_hrms_hostinger_vps_source_of_truth_v9';
      if (localStorage.getItem('vrm_hrms_storage_mode') !== STORAGE_MODE) {
        const keysToRemove = [
          'vrm_hrms_employees', 'vrm_hrms_enhanced_tasks', 'vrm_hrms_attendance_records',
          'vrm_hrms_attendance_records_persistent', 'vrm_hrms_face_logs',
          'vrm_hrms_leave_requests', 'hrms_loan_records', 'vrm_hrms_loan_records', 'vrm_hrms_loan_policies',
          'vrm_hrms_expenses', 'vrm_hrms_assets', 'vrm_hrms_mom_meetings',
          'vrm_hrms_payroll_records', 'vrm_hrms_field_assignments', 'vrm_hrms_trip_sessions',
          'vrm_hrms_tracking_alerts', 'vrm_hrms_shifts', 'vrm_hrms_holiday_policies',
          'vrm_hrms_shift_requests', 'vrm_hrms_shift_requests_persistent', 'vrm_hrms_leave_requests_persistent',
          'vrm_hrms_reward_policies', 'vrm_hrms_employee_rewards',
          'vrm_hrms_master_attendance_policies', 'vrm_hrms_master_leave_policies',
          'vrm_hrms_payroll_settings_config', 'vrm_hrms_geofence_config', 'vrm_hrms_company_info',
          'vrm_hrms_company_branches', 'vrm_hrms_org_structure', 'vrm_hrms_departments',
          'vrm_hrms_designations', 'vrm_hrms_department_ot_policies', 'vrm_hrms_overtime_records',
          'vrm_enterprise_integrations_v6', 'vrm_enterprise_integrations_v5', 'vrm_enterprise_integrations_v4',
          'vrm_enterprise_integrations_v3', 'vrm_enterprise_integrations_v2',
          'vrm_hrms_candidates', 'hrms_candidates', 'vrm_hrms_candidates_data', 'vrm_hrms_loan_records_data',
          'vrm_hrms_shared_notifications', 'shared_notifications_data', 'vrm_shared_notifications'
        ];
        for (const k of keysToRemove) {
          try { localStorage.removeItem(k); } catch { }
        }
        try { localStorage.setItem('vrm_hrms_storage_mode', STORAGE_MODE); } catch { }
      }
    } catch { }
  }

  const [currentUser, setCurrentUser] = useState<User>(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('vrm_hrms_current_user');
    } catch { }
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.id && parsed.email && parsed.name && parsed.role && parsed.employeeId) {
          if (parsed.designation === 'CEO' || (parsed.designation && parsed.designation.toLowerCase().includes('ceo')) || parsed.role === 'CEO') {
            parsed.role = 'CEO';
          }
          if (!parsed.company_id && !parsed.companyId) {
            parsed.company_id = 'company-a';
          } else if (!parsed.company_id) {
            parsed.company_id = parsed.companyId;
          }
          parsed.companyId = parsed.company_id;
          return parsed;
        }
      } catch (e) {
        console.error('Error reading current user from storage', e);
      }
    }
    return {
      id: 'USR-001',
      name: 'Businz Super Admin',
      email: 'developer@businz.com',
      role: 'Super Admin',
      avatar: '',
      department: 'Management',
      designation: 'Super Administrator',
      employeeId: 'EMP-000',
      company_id: 'company-a',
      companyId: 'company-a'
    };
  });

  const updateCurrentUser = (updates: Partial<User>) => {
    setCurrentUser(prev => {
      const updated = { ...prev, ...updates };
      if (updates.company_id && !updates.companyId) updated.companyId = updates.company_id;
      if (updates.companyId && !updates.company_id) updated.company_id = updates.companyId;
      try {
        localStorage.setItem('vrm_hrms_current_user', JSON.stringify(updated));
      } catch (e) {
        try {
          const compact = { ...updated, avatar: '' };
          localStorage.setItem('vrm_hrms_current_user', JSON.stringify(compact));
        } catch {
          console.error('Error saving current user to storage', e);
        }
      }
      return updated;
    });
  };


  const [permissionMatrix, setPermissionMatrix] = useState<PermissionMatrix>(DEFAULT_PERMISSIONS);
  const [activeModule, setActiveModuleState] = useState<ModuleName>(() => {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        const saved = window.sessionStorage.getItem('vrm_active_module');
        if (saved && saved.trim()) return saved.trim() as ModuleName;
      } catch { }
    }
    return 'dashboard';
  });
  const setActiveModule = useCallback((mod: ModuleName) => {
    setActiveModuleState(mod);
    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        window.sessionStorage.setItem('vrm_active_module', mod);
      } catch { }
    }
  }, []);
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsSubTab>('company_details');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isInitialDataLoading, setIsInitialDataLoading] = useState<boolean>(true);
  const [employeesError, setEmployeesError] = useState<string | null>(null);
  const [isEmployeesLoading, setIsEmployeesLoading] = useState<boolean>(false);

  // Primary Rule: Software starts from dashboard upon fresh login / explicit reset
  const resetToDashboard = () => {
    setActiveModule('dashboard');
    setActiveSettingsTab('company_details');
    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        window.sessionStorage.removeItem('vrm_task_active_tab');
        window.sessionStorage.setItem('vrm_active_module', 'dashboard');
      } catch { }
    }
  };
  const [workflowFormat, setWorkflowFormat] = useState<ApprovalWorkflowFormat>('HR_ONLY');
  const isCloudInitialized = useRef(false);
  const isSyncingFromCloud = useRef(false);
  const isTier2SyncingRef = useRef(false);
  const payrollBatchLockRef = useRef(false);
  const pendingCloudSyncRef = useRef(false);
  const fullAttendanceLoadedRef = useRef(false);
  const fullAttendanceLoadingRef = useRef(false);
  const employeesRef = useRef<Employee[]>([]);
  const leaveRequestsRef = useRef<LeaveRequest[]>([]);
  const secondarySyncInFlightRef = useRef(false);
  const heavySettingsUpdatedAtRef = useRef<Record<string, string>>({});
  const heavySettingsCacheRef = useRef<Record<string, any>>({});
  const lastSyncFingerprintRef = useRef<Record<string, string>>({});
  const recentServerPunchesRef = useRef<Map<string, { record: AttendanceRecord; committedAt: number }>>(new Map());
  const lastLocalLeavePolicyUpdate = useRef(0);

  const [geofenceConfig, setGeofenceConfig] = useState<GeofenceConfig>(INITIAL_GEOFENCE_CONFIG);
  // Fingerprint of the geofence most recently LOADED from the server. Used so that simply loading the
  // authoritative office location in an employee's browser never writes it back to company_settings.
  // Previously every client (including Face Attendance on mount) echoed the geofence back to the
  // database, so a stale browser state could overwrite the office centre/radius for all employees.
  const geofenceKey = (g: Partial<GeofenceConfig>) => JSON.stringify([
    Number(g.centerLat ?? 0), Number(g.centerLng ?? 0), Number(g.radiusMeters ?? 0),
    Boolean(g.enabled), g.enforceStrictly !== false,
  ]);
  const lastServerGeofenceKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!authService.getToken()) return;
    let active = true;
    fetchCanonicalGeofenceSettings().then(canonical => {
      if (!active || !canonical) return;
      const lat = Number(canonical.centerLat ?? canonical.latitude ?? 0);
      const lng = Number(canonical.centerLng ?? canonical.longitude ?? 0);
      if (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001) {
        lastServerGeofenceKeyRef.current = geofenceKey({
          centerLat: lat,
          centerLng: lng,
          radiusMeters: Number(canonical.radiusMeters) || 500,
          enabled: canonical.enabled ?? canonical.isEnabled ?? true,
          enforceStrictly: canonical.enforceStrictly ?? canonical.strictMode ?? true,
        });
        setGeofenceConfig(prev => ({
          ...prev,
          enabled: canonical.enabled ?? canonical.isEnabled ?? true,
          officeName: canonical.officeName || prev.officeName || 'VRM Structures India Pvt Ltd',
          address: canonical.address || canonical.officeName || prev.address || '',
          centerLat: lat,
          centerLng: lng,
          radiusMeters: Number(canonical.radiusMeters) || 500,
          enforceStrictly: canonical.enforceStrictly ?? canonical.strictMode ?? true,
          googleMapsLink: canonical.googleMapsLink || `https://www.google.com/maps?q=${lat},${lng}`,
        }));
      }
    }).catch(() => { });
    return () => {
      active = false;
    };
  }, [currentUser.email]);

  const updateGeofenceConfig = (config: Partial<GeofenceConfig>) => {
    setGeofenceConfig(prev => {
      const updated = { ...prev, ...config };
      if (updated.enabled && config.enforceStrictly === undefined && updated.enforceStrictly === undefined) {
        updated.enforceStrictly = true;
      }
      try {
        if (Math.abs(updated.centerLat) > 0.0001 || Math.abs(updated.centerLng) > 0.0001) {
          lastServerGeofenceKeyRef.current = geofenceKey(updated);
          supabaseDirect.saveCompanySetting('geofence_config', updated).catch(() => { });
        }
      } catch (e) {
        console.error('Error saving geofenceConfig to VPS database', e);
      }
      return updated;
    });
  };

  const isGeofenceAdmin = true; // Fully unlocked for all roles

  const sanitizeAvatar = (url?: string) => {
    if (!url) return '';
    if (url.includes('unsplash.com')) return '';
    return url;
  };

  const [employees, setEmployees] = useState<Employee[]>([]);

  // Keep Header / Sidebar / My Profile avatar synced with the employee's authoritative PostgreSQL record
  useEffect(() => {
    if (!employees.length || (!currentUser.id && !currentUser.employeeId && !currentUser.email)) return;
    const matched = employees.find(
      (e) =>
        (currentUser.id && e.id === currentUser.id) ||
        (currentUser.employeeId && e.employeeId && e.employeeId.toLowerCase() === currentUser.employeeId.toLowerCase()) ||
        (currentUser.email && e.email && e.email.toLowerCase() === currentUser.email.toLowerCase())
    );
    if (!matched) return;
    const nextAvatar = (matched.avatar || '').trim();
    const curAvatar = (currentUser.avatar || '').trim();
    if (nextAvatar && nextAvatar !== curAvatar) {
      updateCurrentUser({ avatar: nextAvatar });
    }
  }, [employees, currentUser.id, currentUser.employeeId, currentUser.email]);

  // Supabase Database Employee Entity Mapper
  const resolveEmployeeDepartmentName = (d: any, depts?: DepartmentItem[]): string => {
    const deptList = depts && depts.length > 0 ? depts : (typeof departments !== 'undefined' ? departments : []);
    const authoritativeName =
      d.department_name ||
      d.departments?.name ||
      d.department?.name ||
      d.profile_data?.department ||
      (typeof d.department === 'string' ? d.department : '') ||
      d.deptName;
    if (d.department_id && deptList.length > 0) {
      const idMatch = deptList.find((dep: any) => dep.id === d.department_id);
      if (idMatch && (!d.profile_data?.department || idMatch.name.toLowerCase() === String(d.profile_data.department).toLowerCase())) {
        return idMatch.name;
      }
    }
    const rawVal = authoritativeName || d.departmentId || d.department_id;
    if (!rawVal) return deptList[0]?.name || '';
    const match = deptList.find((dep: any) =>
      dep.id === rawVal ||
      dep.code?.toLowerCase() === String(rawVal).toLowerCase() ||
      dep.name?.toLowerCase() === String(rawVal).toLowerCase()
    );
    if (match) return match.name;
    if (String(rawVal).toLowerCase() === '2fa75c7b-6333-4535-b3a7-ea3f6dee1cec' || String(rawVal).toLowerCase().includes('hr')) return 'HR';
    if (String(rawVal).length >= 32 && String(rawVal).includes('-')) return deptList[0]?.name || '';
    return String(rawVal);
  };

  const mapEmployeeFromDb = (raw: any, depts?: DepartmentItem[]): Employee => {
    const d = { ...(raw?.profile_data || {}), ...(raw || {}) };
    const todayIso = getTodayKolkata();
    const rawUpcomingShift = d.upcomingShift ?? d.shiftDetails?.upcomingShift ?? null;
    const rawUpcomingEffectiveFrom = d.upcomingShiftEffectiveFrom ?? d.shiftDetails?.upcomingShiftEffectiveFrom ?? null;
    const isUpcomingDue = Boolean(
      rawUpcomingShift &&
      rawUpcomingEffectiveFrom &&
      String(rawUpcomingEffectiveFrom).slice(0, 10) <= todayIso
    );
    const resolvedWorkShift = isUpcomingDue
      ? String(rawUpcomingShift)
      : (raw?.work_shift || d.work_shift || d.workShift || d.shiftDetails?.assignedShift || 'SH-01');
    const resolvedUpcomingShift = isUpcomingDue ? null : (rawUpcomingShift || null);
    const resolvedUpcomingEffectiveFrom = isUpcomingDue ? null : (rawUpcomingEffectiveFrom || null);

    return ({
      id: d.id,
      company_id: d.company_id || d.companyId || currentUser?.company_id || 'company-a',
      companyId: d.company_id || d.companyId || currentUser?.companyId || 'company-a',
      employeeId: raw?.employee_id || d.employeeId || d.employee_id,
      rowVersion: Number(raw?.row_version ?? raw?.rowVersion ?? d.row_version ?? d.rowVersion ?? 1),
      firstName: raw?.first_name || d.firstName || d.first_name || '',
      lastName: raw?.last_name || d.lastName || d.last_name || '',
      email: raw?.email || d.email || '',
      phone: raw?.phone || d.phone || '',
      dob: (raw?.dob || d.dob) ? String(raw?.dob || d.dob).slice(0, 10) : '',
      gender: ((raw?.gender || d.gender) as any) || 'Male',
      personalEmail: d.personalEmail || d.personal_email || raw?.email || d.email || '',
      maritalStatus: d.maritalStatus || d.marital_status || 'Single',
      address: raw?.address || d.address || '',
      currentAddress: {
        line1: raw?.address_line1 || d.currentAddress?.line1 || d.address_line1 || '',
        line2: raw?.address_line2 || d.currentAddress?.line2 || d.address_line2 || '',
        city: raw?.city || d.currentAddress?.city || d.city || '',
        state: raw?.state || d.currentAddress?.state || d.state || '',
        country: raw?.country || d.currentAddress?.country || d.country || '',
        pincode: raw?.pincode || d.currentAddress?.pincode || d.pincode || '',
      },
      permanentAddress: (d.permanentAddress && (d.permanentAddress.line1 || d.permanentAddress.city)) ? d.permanentAddress : {
        sameAsCurrent: true,
        line1: raw?.address_line1 || d.currentAddress?.line1 || d.address_line1 || '',
        line2: raw?.address_line2 || d.currentAddress?.line2 || d.address_line2 || '',
        city: raw?.city || d.currentAddress?.city || d.city || '',
        state: raw?.state || d.currentAddress?.state || d.state || '',
        country: raw?.country || d.currentAddress?.country || d.country || 'India',
        pincode: raw?.pincode || d.currentAddress?.pincode || d.pincode || '',
      },
      emergencyContact: {
        name: d.emergencyContact?.name || d.emergency_contact_name || (raw?.profile_data?.emergencyContact?.name) || '',
        relationship: d.emergencyContact?.relationship || d.emergency_contact_relationship || (raw?.profile_data?.emergencyContact?.relationship) || 'Parent',
        mobile: d.emergencyContact?.mobile || d.emergency_contact_phone || (raw?.profile_data?.emergencyContact?.mobile) || '',
        alternateMobile: d.emergencyContact?.alternateMobile || (raw?.profile_data?.emergencyContact?.alternateMobile) || ''
      },
      educationalDetails: {
        highestQualification: raw?.highest_qualification || d.educationalDetails?.highestQualification || d.highest_qualification || '',
        degreeName: raw?.degree_name || d.educationalDetails?.degreeName || d.degree_name || '',
        specialization: raw?.specialization || d.educationalDetails?.specialization || d.specialization || '',
        university: raw?.university || d.educationalDetails?.university || d.university || '',
        yearOfPassing: (raw?.year_of_passing != null ? String(raw.year_of_passing) : '') || d.educationalDetails?.yearOfPassing || (d.year_of_passing != null ? String(d.year_of_passing) : ''),
        gradePercentage: (raw?.grade_percentage != null ? String(raw.grade_percentage) : '') || d.educationalDetails?.gradePercentage || (d.grade_percentage != null ? String(d.grade_percentage) : ''),
      },
      experienceDetails: (() => {
        const expType = raw?.experience_profile || d.experienceDetails?.experienceType || d.experience_profile || (d.previous_company ? 'Experienced' : 'Fresher');
        const isFresher = expType === 'Fresher';
        return {
          experienceType: expType,
          totalExperience: isFresher ? '0' : ((raw?.total_experience != null ? String(raw.total_experience) : '') || d.experienceDetails?.totalExperience || (d.total_experience != null ? String(d.total_experience) : '')),
          previousCompany: isFresher ? '' : (raw?.previous_company || d.experienceDetails?.previousCompany || d.previous_company || ''),
          previousDesignation: isFresher ? '' : (raw?.previous_designation || d.experienceDetails?.previousDesignation || d.previous_designation || ''),
          previousDepartment: isFresher ? '' : (raw?.previous_department || d.experienceDetails?.previousDepartment || d.previous_department || ''),
          startDate: isFresher ? '' : (raw?.employment_start_date || d.experienceDetails?.startDate || d.employment_start_date || ''),
          endDate: isFresher ? '' : (raw?.employment_end_date || d.experienceDetails?.endDate || d.employment_end_date || ''),
          lastDrawnSalary: isFresher ? '' : ((raw?.last_drawn_salary != null ? String(raw.last_drawn_salary) : '') || d.experienceDetails?.lastDrawnSalary || (d.last_drawn_salary != null ? String(d.last_drawn_salary) : '')),
          companyLocation: isFresher ? '' : (raw?.previous_company_location || d.experienceDetails?.companyLocation || d.previous_company_location || ''),
        };
      })(),
      department: resolveEmployeeDepartmentName(d, depts),
      designation: raw?.designation || d.designation || 'Staff',
      reportingManagerId: raw?.reporting_manager_id || d.reportingManagerId || d.reporting_manager_id || '',
      reportingManagerName: raw?.reporting_manager_name || d.reportingManagerName || d.reporting_manager_name || '',
      joiningDate: (
        normalizeToYYYYMMDD(raw?.joining_date) ||
        normalizeToYYYYMMDD(d.joiningDate) ||
        normalizeToYYYYMMDD(d.joining_date) ||
        normalizeToYYYYMMDD(d.profile_data?.joiningDate) ||
        normalizeToYYYYMMDD(d.created_at) ||
        '2026-01-01'
      ),
      employmentType: (d.profile_data?.employmentType || raw?.employment_type || d.employmentType || d.employment_type || 'Full-Time') as any,
      status: (d.profile_data?.status || raw?.status || d.status) === 'Inactive' ? 'Inactive' : ((d.status === 'Active' || d.status === 'Terminated' || d.status === 'On Leave' || d.status === 'Inactive') ? d.status : 'Active'),
      avatar: raw?.avatar_url || d.avatar || d.avatar_url || '',
      workLocation: raw?.branch || d.workLocation || d.work_location || d.branch || '',
      basicSalary: (() => {
        const b = Number(raw?.basic_salary ?? d.basicSalary ?? d.basic_salary) || 0;
        const c = Number(d.salaryDetails?.monthlyCtc ?? d.salary_details?.monthlyCtc ?? d.salary_details?.monthly_ctc ?? d.monthlyCtc ?? d.monthly_ctc ?? raw?.gross_salary ?? d.grossSalary) || 0;
        return b > 0 ? b : (c > 0 ? Math.round(c * 0.4) : 15000);
      })(),
      grossSalary: (() => {
        const b = Number(raw?.basic_salary ?? d.basicSalary ?? d.basic_salary) || 0;
        const c = Number(d.salaryDetails?.monthlyCtc ?? d.salary_details?.monthlyCtc ?? d.salary_details?.monthly_ctc ?? d.monthlyCtc ?? d.monthly_ctc ?? raw?.gross_salary ?? d.grossSalary) || 0;
        return c > 0 ? c : (b > 0 ? Math.round(b / 0.4) : 0);
      })(),
      monthlyCtc: (() => {
        const b = Number(raw?.basic_salary ?? d.basicSalary ?? d.basic_salary) || 0;
        const c = Number(d.salaryDetails?.monthlyCtc ?? d.salary_details?.monthlyCtc ?? d.salary_details?.monthly_ctc ?? d.monthlyCtc ?? d.monthly_ctc ?? raw?.gross_salary ?? d.grossSalary) || 0;
        return c > 0 ? c : (b > 0 ? Math.round(b / 0.4) : 0);
      })(),
      allowances: (() => {
        const b = Number(raw?.basic_salary ?? d.basicSalary ?? d.basic_salary) || 0;
        const c = Number(d.salaryDetails?.monthlyCtc ?? d.salary_details?.monthlyCtc ?? d.salary_details?.monthly_ctc ?? d.monthlyCtc ?? d.monthly_ctc ?? raw?.gross_salary ?? d.grossSalary) || 0;
        const resolvedCtc = c > 0 ? c : (b > 0 ? Math.round(b / 0.4) : 0);
        const hra = Number(raw?.allowances_hra ?? d.allowances?.hra ?? d.hra ?? d.allowances_hra ?? d.salaryDetails?.hra) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.35) : 0);
        const transport = Number(raw?.allowances_transport ?? d.allowances?.transport ?? d.conveyance ?? d.allowances_transport ?? d.salaryDetails?.conveyance) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.05) : 0);
        const da = Number(d.allowances?.da ?? d.da ?? d.salaryDetails?.da) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.20) : 0);
        const medical = Number(raw?.allowances_medical ?? d.allowances?.medical ?? d.allowances_medical) || 0;
        const special = Number(raw?.allowances_special ?? d.allowances?.special ?? d.allowances_special) || 0;
        return { hra, transport, medical, special, da, conveyance: transport };
      })(),
      salaryDetails: (() => {
        const b = Number(raw?.basic_salary ?? d.basicSalary ?? d.basic_salary) || 0;
        const c = Number(d.salaryDetails?.monthlyCtc ?? d.salary_details?.monthlyCtc ?? d.salary_details?.monthly_ctc ?? d.monthlyCtc ?? d.monthly_ctc ?? raw?.gross_salary ?? d.grossSalary) || 0;
        const resolvedCtc = c > 0 ? c : (b > 0 ? Math.round(b / 0.4) : 0);
        const resolvedBasic = b > 0 ? b : (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.4) : 15000);
        const hra = Number(raw?.allowances_hra ?? d.allowances?.hra ?? d.hra ?? d.allowances_hra ?? d.salaryDetails?.hra) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.35) : 0);
        const transport = Number(raw?.allowances_transport ?? d.allowances?.transport ?? d.conveyance ?? d.allowances_transport ?? d.salaryDetails?.conveyance) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.05) : 0);
        const da = Number(d.allowances?.da ?? d.da ?? d.salaryDetails?.da) || (resolvedCtc > 0 ? Math.round(resolvedCtc * 0.20) : 0);
        return {
          ...(d.salaryDetails || d.salary_details || {}),
          monthlyCtc: resolvedCtc,
          basicSalary: resolvedBasic,
          hra,
          da,
          conveyance: transport,
          withPf: d.salaryDetails?.withPf ?? d.salary_details?.withPf ?? d.withPf ?? true,
          salaryScheme: d.salaryDetails?.salaryScheme ?? d.salary_details?.salaryScheme ?? d.salary_scheme ?? 'WITH_PF',
          panNumber: raw?.pan_number || d.salaryDetails?.panNumber || d.panNumber || d.pan_number || '',
          uanNumber: raw?.uan_number || d.salaryDetails?.uanNumber || d.uanNumber || d.uan_number || '',
        };
      })(),
      withPf: resolveEmployeeWithPf({
        withPf: d.withPf,
        salaryDetails: {
          ...(d.salaryDetails || d.salary_details || {}),
          withPf: d.salaryDetails?.withPf ?? d.salary_details?.withPf ?? d.withPf,
          salaryScheme: d.salaryDetails?.salaryScheme ?? d.salary_details?.salaryScheme ?? d.salary_scheme
        }
      } as Employee),
      payrollEligible: raw?.payroll_eligible ?? d.payrollEligible ?? d.payroll_eligible ?? true,
      bankDetails: {
        bankName: raw?.bank_name || d.bankDetails?.bankName || d.bankName || d.bank_name || '',
        accountNumber: raw?.account_number || d.bankDetails?.accountNumber || d.accountNumber || d.account_number || '',
        ifscCode: raw?.ifsc_code || d.bankDetails?.ifscCode || d.ifscCode || d.ifsc_code || '',
        branch: raw?.branch || d.bankDetails?.branch || d.branch || '',
      },
      attendanceMethod: (raw?.attendance_method || d.attendanceMethod || d.attendance_method || (d.designation === 'CEO' || (d.designation && d.designation.toLowerCase().includes('ceo')) ? 'Exempt' : 'Face Scan')) as any,
      gpsAllowed: raw?.gps_allowed ?? d.gpsAllowed ?? d.gps_allowed ?? (d.designation === 'CEO' ? false : true),
      faceRegistered: d.faceRegistered ?? false,
      facePhotoUrl: d.facePhotoUrl || d.face_photo_url || '',
      workShift: resolvedWorkShift,
      upcomingShift: resolvedUpcomingShift,
      upcomingShiftEffectiveFrom: resolvedUpcomingEffectiveFrom,
      shiftEffectiveFrom: d.shiftEffectiveFrom || d.shiftDetails?.effectiveFrom || undefined,
      salaryEffectiveFrom: d.salaryEffectiveFrom || d.salaryDetails?.effectiveFrom || undefined,
      documents: Array.isArray(d.documents) ? d.documents : [],
      departmentId: raw?.department_id || d.departmentId || d.department_id,
      designationId: d.designationId || d.designation_id,
      branchId: d.branchId || d.branch_id,
      role: (d.role === 'CEO' || d.designation === 'CEO' || (d.designation && d.designation.toLowerCase().includes('ceo')) || d.role_id === '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6')
        ? 'CEO'
        : (d.role || (d.designation === 'HR Manager' ? 'HR Manager' : 'Employee')),
      mustChangePassword: d.mustChangePassword ?? d.must_change_password ?? false,
      accountStatus: raw?.account_status || d.accountStatus || d.account_status || 'ACTIVE',
      credentialEmailStatus: d.credentialEmailStatus || d.credential_email_status || 'SENT',
      credentialEmailSentAt: d.credentialEmailSentAt || d.credential_email_sent_at || '',
      authUserId: d.authUserId || d.auth_id || d.id,
      password: d.password,
      portalPassword: d.portalPassword || d.portal_password || (raw?.profile_data?.portalPassword) || (raw?.profile_data?.portal_password) || '',
      profile_data: raw?.profile_data || d.profile_data || {},
      skills: Array.isArray(d.skills) ? d.skills : (typeof d.skills === 'string' ? d.skills.split(',').map((s: string) => s.trim()) : []),
      professionalDetails: d.professionalDetails,
      shiftDetails: {
        ...(d.shiftDetails || {}),
        assignedShift: resolvedWorkShift,
        shiftType: resolvedWorkShift,
        upcomingShift: resolvedUpcomingShift,
        upcomingShiftEffectiveFrom: resolvedUpcomingEffectiveFrom,
      },
      systemAccess: d.systemAccess,
    });
  };

  const employeeToDbUpdates = (emp: Partial<Employee>, deptList?: DepartmentItem[], empList?: Employee[]): Record<string, any> => {
    const updates: Record<string, any> = {};
    if (emp.employeeId !== undefined) updates.employee_id = emp.employeeId;
    if (emp.firstName !== undefined) updates.first_name = (emp.firstName || '').trim();
    if (emp.lastName !== undefined) updates.last_name = (emp.lastName || '').trim();
    if (emp.email !== undefined) updates.email = (emp.email || '').toLowerCase().trim();

    // Phone: DB check constraint requires null OR 10 digits starting with 6-9
    if (emp.phone !== undefined) {
      const raw = String(emp.phone || '').trim();
      let digits = raw.replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
      if (digits && /^[6-9]\d{9}$/.test(digits)) {
        updates.phone = digits;
      } else {
        updates.phone = null;
      }
    }

    if (emp.designation !== undefined) updates.designation = emp.designation || 'Staff';
    if (emp.basicSalary !== undefined) updates.basic_salary = Math.max(0, Number(emp.basicSalary) || 0);

    // Status Enum: 'Active' | 'On Leave' | 'Terminated' | 'Inactive'
    if (emp.status !== undefined) {
      const s = String(emp.status).toLowerCase();
      if (s.includes('leave')) updates.status = 'On Leave';
      else if (s.includes('term')) updates.status = 'Terminated';
      else if (s.includes('inact')) updates.status = 'Inactive';
      else updates.status = 'Active';
    }

    // Gender Enum: 'Male' | 'Female' | 'Other'
    if (emp.gender !== undefined) {
      const g = String(emp.gender).toLowerCase();
      if (g === 'female') updates.gender = 'Female';
      else if (g === 'other') updates.gender = 'Other';
      else updates.gender = 'Male';
    }

    // Employment Type Enum: 'Full-Time' | 'Part-Time' | 'Contract' | 'Intern' | 'Permanent' | 'Probation' | 'Temporary'
    if (emp.employmentType !== undefined) {
      updates.employment_type = mapToCanonicalEmploymentType(emp.employmentType);
    }

    // Date helper: ensure 'YYYY-MM-DD' or null
    const normalizeDate = (raw: any): string | null => {
      if (!raw) return null;
      const str = String(raw).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
      if (/^\d{2}-\d{2}-\d{4}$/.test(str)) {
        const [d, m, y] = str.split('-');
        return `${y}-${m}-${d}`;
      }
      const parsed = Date.parse(str);
      if (!isNaN(parsed)) {
        return new Date(parsed).toISOString().split('T')[0];
      }
      return null;
    };

    if (emp.dob !== undefined) updates.dob = normalizeDate(emp.dob);
    if (emp.joiningDate !== undefined) updates.joining_date = normalizeDate(emp.joiningDate);

    // Department resolving: must be a valid UUID in active departments table or null
    const isUuid = (val: any) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
    const activeDepts = deptList || (typeof departments !== 'undefined' ? departments : []);

    let resolvedDeptId: string | null = null;
    if (emp.departmentId && isUuid(emp.departmentId)) {
      const match = activeDepts.find((d: any) => d.id === emp.departmentId);
      if (match) {
        resolvedDeptId = match.id;
      }
    }

    if (!resolvedDeptId && emp.department) {
      const cleanDept = String(emp.department).trim().toLowerCase();
      const matchedDept = activeDepts.find((d: any) =>
        d.id === emp.department ||
        (d.name && d.name.trim().toLowerCase() === cleanDept) ||
        (d.code && d.code.trim().toLowerCase() === cleanDept)
      );
      if (matchedDept && isUuid(matchedDept.id)) {
        resolvedDeptId = matchedDept.id;
      }
    }

    if (emp.departmentId !== undefined || emp.department !== undefined) {
      updates.department_id = resolvedDeptId;
      if (emp.department) updates.department = emp.department;
    }

    // Reporting Manager resolving: must be a valid UUID in employees table or null
    if (emp.reportingManagerId !== undefined) {
      const mgrId = String(emp.reportingManagerId).trim();
      if (!mgrId) {
        updates.reporting_manager_id = null;
        updates.reporting_manager_name = null;
      } else if (isUuid(mgrId)) {
        updates.reporting_manager_id = mgrId;
      } else {
        const activeEmps = empList || (typeof employees !== 'undefined' ? employees : []);
        const matchedMgr = activeEmps.find((e: any) => e.employeeId === mgrId || e.id === mgrId);
        if (matchedMgr && isUuid(matchedMgr.id)) {
          updates.reporting_manager_id = matchedMgr.id;
        }
      }
    }
    if (emp.reportingManagerName !== undefined) updates.reporting_manager_name = emp.reportingManagerName || null;

    // Work location / branch
    if (emp.workLocation !== undefined) {
      updates.branch = emp.workLocation || null;
    } else if (emp.branchId !== undefined) {
      updates.branch = emp.branchId || null;
    }

    // Address
    if (emp.currentAddress) {
      if (emp.currentAddress.line1 !== undefined) updates.address_line1 = emp.currentAddress.line1 || null;
      if (emp.currentAddress.line2 !== undefined) updates.address_line2 = emp.currentAddress.line2 || null;
      if (emp.currentAddress.city !== undefined) updates.city = emp.currentAddress.city || null;
      if (emp.currentAddress.state !== undefined) updates.state = emp.currentAddress.state || null;
      if (emp.currentAddress.country !== undefined) updates.country = emp.currentAddress.country || null;
      if (emp.currentAddress.pincode !== undefined) updates.pincode = emp.currentAddress.pincode || null;
    }
    if (emp.address !== undefined) updates.address = emp.address || null;

    // Bank Details
    if (emp.bankDetails) {
      if (emp.bankDetails.bankName !== undefined) updates.bank_name = emp.bankDetails.bankName || null;
      if (emp.bankDetails.accountNumber !== undefined) updates.account_number = emp.bankDetails.accountNumber || null;
      if (emp.bankDetails.ifscCode !== undefined) updates.ifsc_code = emp.bankDetails.ifscCode ? emp.bankDetails.ifscCode.toUpperCase().trim() : null;
      if (emp.bankDetails.branch !== undefined && !updates.branch) updates.branch = emp.bankDetails.branch || null;
    }

    // PAN & UAN
    const pan = emp.salaryDetails?.panNumber ?? (emp as any).panNumber;
    if (pan !== undefined) updates.pan_number = pan ? String(pan).toUpperCase().trim() : null;
    const uan = emp.salaryDetails?.uanNumber ?? (emp as any).uanNumber;
    if (uan !== undefined) updates.uan_number = uan ? String(uan).trim() : null;

    // Allowances
    if (emp.allowances) {
      if (emp.allowances.hra !== undefined) updates.allowances_hra = Number(emp.allowances.hra) || 0;
      if (emp.allowances.transport !== undefined) updates.allowances_transport = Number(emp.allowances.transport) || 0;
      if (emp.allowances.medical !== undefined) updates.allowances_medical = Number(emp.allowances.medical) || 0;
      if (emp.allowances.special !== undefined) updates.allowances_special = Number(emp.allowances.special) || 0;
    }

    // Educational Details
    if (emp.educationalDetails) {
      if (emp.educationalDetails.highestQualification !== undefined) updates.highest_qualification = emp.educationalDetails.highestQualification || null;
      if (emp.educationalDetails.degreeName !== undefined) updates.degree_name = emp.educationalDetails.degreeName || null;
      if (emp.educationalDetails.specialization !== undefined) updates.specialization = emp.educationalDetails.specialization || null;
      if (emp.educationalDetails.university !== undefined) updates.university = emp.educationalDetails.university || null;
      if (emp.educationalDetails.yearOfPassing !== undefined) {
        const y = parseInt(String(emp.educationalDetails.yearOfPassing), 10);
        updates.year_of_passing = isNaN(y) ? null : y;
      }
      if (emp.educationalDetails.gradePercentage !== undefined) {
        const g = parseFloat(String(emp.educationalDetails.gradePercentage));
        updates.grade_percentage = isNaN(g) ? null : g;
      }
    }

    // Experience Details
    if (emp.experienceDetails) {
      if (emp.experienceDetails.totalExperience !== undefined) {
        const exp = parseFloat(String(emp.experienceDetails.totalExperience));
        updates.total_experience = isNaN(exp) ? null : exp;
      }
      if (emp.experienceDetails.previousCompany !== undefined) updates.previous_company = emp.experienceDetails.previousCompany || null;
      if (emp.experienceDetails.previousDesignation !== undefined) updates.previous_designation = emp.experienceDetails.previousDesignation || null;
      if (emp.experienceDetails.previousDepartment !== undefined) updates.previous_department = emp.experienceDetails.previousDepartment || null;
      if (emp.experienceDetails.startDate !== undefined) updates.employment_start_date = normalizeDate(emp.experienceDetails.startDate);
      if (emp.experienceDetails.endDate !== undefined) updates.employment_end_date = normalizeDate(emp.experienceDetails.endDate);
      if (emp.experienceDetails.lastDrawnSalary !== undefined) {
        const sal = parseFloat(String(emp.experienceDetails.lastDrawnSalary));
        updates.last_drawn_salary = isNaN(sal) ? null : sal;
      }
      if (emp.experienceDetails.companyLocation !== undefined) updates.previous_company_location = emp.experienceDetails.companyLocation || null;
    }

    // Work shift & attendance
    if (emp.workShift !== undefined) updates.work_shift = emp.workShift || null;
    if (emp.attendanceMethod !== undefined) updates.attendance_method = emp.attendanceMethod;
    if (emp.gpsAllowed !== undefined) updates.gps_allowed = Boolean(emp.gpsAllowed);
    if (emp.password !== undefined) updates.password = emp.password;

    const existingProfileData =
      typeof (emp as any).profile_data === 'object' && (emp as any).profile_data !== null
        ? { ...(emp as any).profile_data }
        : {};
    if (emp.department !== undefined) existingProfileData.department = emp.department;
    if (emp.designation !== undefined) existingProfileData.designation = emp.designation;
    if (emp.phone !== undefined) existingProfileData.phone = emp.phone;
    if (emp.dob !== undefined) existingProfileData.dob = emp.dob;
    if (emp.gender !== undefined) existingProfileData.gender = emp.gender;
    if (emp.maritalStatus !== undefined) existingProfileData.maritalStatus = emp.maritalStatus;
    if (emp.joiningDate !== undefined) existingProfileData.joiningDate = emp.joiningDate;
    if (emp.employmentType !== undefined) existingProfileData.employmentType = emp.employmentType;
    if (emp.workLocation !== undefined) existingProfileData.workLocation = emp.workLocation;
    if (emp.reportingManagerId !== undefined) existingProfileData.reportingManagerId = emp.reportingManagerId;
    if (emp.reportingManagerName !== undefined) existingProfileData.reportingManagerName = emp.reportingManagerName;
    if (emp.currentAddress !== undefined) existingProfileData.currentAddress = emp.currentAddress;
    if (emp.permanentAddress !== undefined) existingProfileData.permanentAddress = emp.permanentAddress;
    if (emp.emergencyContact !== undefined) existingProfileData.emergencyContact = emp.emergencyContact;
    if (emp.educationalDetails !== undefined) existingProfileData.educationalDetails = emp.educationalDetails;
    if (emp.experienceDetails !== undefined) existingProfileData.experienceDetails = emp.experienceDetails;
    if (emp.professionalDetails !== undefined) existingProfileData.professionalDetails = emp.professionalDetails;
    if (emp.bankDetails !== undefined) existingProfileData.bankDetails = emp.bankDetails;
    if (emp.salaryDetails !== undefined) existingProfileData.salaryDetails = emp.salaryDetails;
    if (emp.allowances !== undefined) existingProfileData.allowances = emp.allowances;
    if (emp.shiftDetails !== undefined) existingProfileData.shiftDetails = emp.shiftDetails;
    if (emp.attendanceMethod !== undefined) existingProfileData.attendanceMethod = emp.attendanceMethod;
    if (emp.gpsAllowed !== undefined) existingProfileData.gpsAllowed = Boolean(emp.gpsAllowed);
    if (emp.systemAccess !== undefined) existingProfileData.systemAccess = emp.systemAccess;
    if (emp.portalPassword !== undefined && !String(emp.portalPassword).startsWith('$2')) {
      existingProfileData.portalPassword = emp.portalPassword;
    }
    if (Object.keys(existingProfileData).length > 0) {
      updates.profile_data = existingProfileData;
    }

    if (emp.mustChangePassword !== undefined) updates.must_change_password = emp.mustChangePassword;
    if (emp.accountStatus !== undefined) updates.account_status = emp.accountStatus;
    if (emp.avatar !== undefined) updates.avatar_url = emp.avatar || null;

    return updates;
  };

  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>(() => {
    try {
      const cid = authService.getActiveCompanyId();
      const saved =
        localStorage.getItem(`vrm_hrms_attendance_records_persistent_${cid}`) ||
        (cid === 'company-a' ? localStorage.getItem('vrm_hrms_attendance_records_persistent') : null);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch { }
    return [];
  });

  useEffect(() => {
    if (attendanceRecords.length === 0) return;
    const timer = window.setTimeout(() => {
      try {
        const cid = authService.getActiveCompanyId();
        // Persist a compact recent window (<= 600 rows) asynchronously so large histories never stall UI commits
        const recentSlice = attendanceRecords.length > 600 ? attendanceRecords.slice(0, 600) : attendanceRecords;
        const compactRecords = recentSlice.map(r => ({
          ...r,
          checkInPhoto: r.checkInPhoto?.startsWith('data:') ? undefined : r.checkInPhoto,
          checkOutPhoto: r.checkOutPhoto?.startsWith('data:') ? undefined : r.checkOutPhoto,
        }));
        localStorage.setItem(`vrm_hrms_attendance_records_persistent_${cid}`, JSON.stringify(compactRecords));
      } catch { }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [attendanceRecords]);

  const [attendanceAuditLogs, setAttendanceAuditLogs] = useState<AttendanceAuditLog[]>(INITIAL_ATTENDANCE_AUDIT_LOGS);

  useEffect(() => {
    if (authService.getToken()) {
      calibrateTrustedTime();
    }
  }, [currentUser.email]);

  // Helper to keep faceLogs and 1-hour punch epoch in sync whenever HR/CEO manually updates checkIn/checkOut
  const syncFaceLogsAndEpochWithAttendance = (
    employeeId: string,
    employeeName: string,
    rawDate: string,
    checkIn?: string | null,
    checkOut?: string | null
  ) => {
    const cleanDate = String(rawDate || '').trim().split('T')[0].split(' ')[0];
    if (!cleanDate) return;

    const toWallTimestamp = (datePart: string, timeStr?: string | null): string | null => {
      if (!timeStr || timeStr === '--:--' || timeStr === '—' || !timeStr.trim()) return null;
      const raw = String(timeStr).trim().replace('.', ':');
      if (raw.includes('-') && (raw.includes(' ') || raw.includes('T'))) {
        return raw.replace('T', ' ').slice(0, 19);
      }
      const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
      if (!match) return null;
      let h = parseInt(match[1], 10) || 0;
      const m = parseInt(match[2], 10) || 0;
      const s = match[3] ? parseInt(match[3], 10) : 0;
      const mer = match[4]?.toUpperCase();
      if (mer === 'PM' && h < 12) h += 12;
      if (mer === 'AM' && h === 12) h = 0;
      return `${datePart} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    };

    const inTs = toWallTimestamp(cleanDate, checkIn);
    const outTs = toWallTimestamp(cleanDate, checkOut);

    // 1. Update localStorage punch epoch for 1-hour delay calculation
    try {
      if (inTs) {
        const parsedMs = Date.parse(inTs.replace(' ', 'T'));
        if (!isNaN(parsedMs)) {
          localStorage.setItem(`vrm_punch_in_epoch_${employeeId}_${cleanDate}`, String(parsedMs));
        }
      } else {
        localStorage.removeItem(`vrm_punch_in_epoch_${employeeId}_${cleanDate}`);
      }
    } catch { }

    // 2. Sync faceLogs timestamps for this employee & date so Daily Attendance never shows stale punch times
    const normEmpId = String(employeeId || '').trim().toLowerCase();
    const normEmpName = String(employeeName || '').trim().toLowerCase();
    setFaceLogs(prev => {
      let changed = false;
      const updated = prev.map(log => {
        const logDate = String(log.timestamp || '').trim().split('T')[0].split(' ')[0];
        if (logDate !== cleanDate) return log;
        const lId = String(log.employeeId || '').trim().toLowerCase();
        const lName = String(log.employeeName || '').trim().toLowerCase();
        const isSameEmp = (normEmpId && lId === normEmpId) || (normEmpName && lName === normEmpName);
        if (!isSameEmp) return log;

        if (log.type === 'Check-In' && inTs && log.timestamp !== inTs) {
          changed = true;
          return { ...log, timestamp: inTs };
        }
        if (log.type === 'Check-Out' && outTs && log.timestamp !== outTs) {
          changed = true;
          return { ...log, timestamp: outTs };
        }
        return log;
      });

      if (changed) {
        try {
          if (typeof window !== 'undefined') {
            const cid = authService.getActiveCompanyId();
            const compactLogs = updated.slice(0, 40).map(l => ({
              ...l,
              photoUrl: l.photoUrl?.startsWith('data:') ? '' : l.photoUrl
            }));
            localStorage.setItem(`vrm_hrms_face_logs_${cid}`, JSON.stringify(compactLogs));
          }
        } catch { }
        supabaseDirect.saveCompanySetting('face_logs_data', updated).catch(() => { });
      }
      return changed ? updated : prev;
    });
  };

  const correctAttendanceRecord = (params: {
    attendanceId: string;
    status: AttendanceRecord['status'];
    checkIn?: string | null;
    checkOut?: string | null;
    breakDurationMinutes?: number;
    halfDayType?: 'First Half' | 'Second Half';
    absentReason?: 'Unauthorized Absence' | 'No Show' | 'Attendance Not Recorded' | 'Other';
    leaveType?: string;
    leaveDuration?: 'Full Day' | 'First Half' | 'Second Half';
    wfhReason?: string;
    wfhSource?: 'Approved WFH Request' | 'HR Assigned' | 'Manual';
    otHours?: number;
    approvedOtHours?: number;
    otStatus?: 'Pending' | 'Approved' | 'Rejected' | 'Paid';
    otReason?: string;
    reason: string;
    changedBy: string;
  }): { success: boolean; message: string } => {
    if (!params.reason || !params.reason.trim()) {
      return { success: false, message: 'Reason is required for manual attendance correction.' };
    }

    const existingRec = attendanceRecords.find(r => r.id === params.attendanceId);
    if (!existingRec) {
      return { success: false, message: 'Attendance record not found.' };
    }

    const effectiveCheckIn = params.status === 'Absent' ? null : (params.checkIn !== undefined ? params.checkIn : existingRec.checkIn);
    const effectiveCheckOut = params.status === 'Absent' ? null : (params.checkOut !== undefined ? params.checkOut : existingRec.checkOut);

    // Resolve employee & shift
    const emp = employees.find(e => e.id === existingRec.employeeId || e.employeeId === existingRec.employeeId);
    let matchedShift = shifts.find(s => s.id === existingRec.shiftId);
    if (!matchedShift && existingRec.shiftName) {
      matchedShift = shifts.find(s => s.shiftName.toLowerCase() === existingRec.shiftName?.toLowerCase());
    }
    if (!matchedShift && emp) {
      matchedShift = resolveEmployeeAssignedShift(emp, shifts);
    }
    if (!matchedShift && shifts.length > 0) {
      matchedShift = shifts[0];
    }

    const shiftRangeMatch = (emp?.workShift || '').match(/\(([^)]+)\)/)?.[1]?.trim();
    let shiftStartTime = matchedShift?.startTime;
    if (shiftRangeMatch) {
      const parts = shiftRangeMatch.split('-').map(p => p.trim());
      if (parts[0]) shiftStartTime = parts[0];
    }
    if (!shiftStartTime) {
      shiftStartTime = matchedShift?.startTime || '09:00 AM';
    }

    const effectiveLatePolicy = emp ? resolveEffectiveLatePolicy(emp, masterAttendancePolicies || [], matchedShift?.id, matchedShift?.shiftName).policy : null;
    const shiftGraceMins = (
      effectiveLatePolicy?.graceTimeMinutes ??
      effectiveLatePolicy?.gracePeriodMinutes ??
      (matchedShift as any)?.gracePeriodMinutes ??
      (matchedShift as any)?.gracePeriodMins ??
      (attendanceConfig?.lateGraceMinutes ?? 40)
    );

    // Calculate working hours & OT
    let computedWorkingHours = existingRec.workingHours;
    const breakMins = params.breakDurationMinutes ?? existingRec.breakDurationMinutes ?? 0;
    const shiftStandardHours = Number((matchedShift as any)?.workingHours) > 0 ? Number((matchedShift as any).workingHours) : 9.0;
    const targetEmpForCorrection = employees.find(
      e => e.employeeId === existingRec.employeeId || e.id === existingRec.employeeId
    );
    const correctionDateIso = String(existingRec.shiftDate || existingRec.date || '').split('T')[0];
    const otEligForCorrection = resolveEmployeeOtEligibility(
      targetEmpForCorrection || {
        id: existingRec.employeeId,
        employeeId: existingRec.employeeId,
        department: existingRec.department,
      },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      correctionDateIso
    );
    let resolvedSessionForCorrection: ReturnType<typeof resolveOvernightAttendanceSession> | null = null;

    if (params.status === 'Absent' || params.status === 'Holiday' || params.status === 'Week Off') {
      computedWorkingHours = 0;
    } else if (params.status === 'Half Day') {
      computedWorkingHours = 4.0;
    } else if (params.status === 'On Leave' || (params.status as string) === 'Leave') {
      computedWorkingHours = (params.leaveDuration === 'First Half' || params.leaveDuration === 'Second Half') ? 4.0 : 0;
    } else if (effectiveCheckIn && effectiveCheckOut) {
      resolvedSessionForCorrection = resolveOvernightAttendanceSession({
        attendanceDate: correctionDateIso,
        checkIn: effectiveCheckIn,
        checkOut: effectiveCheckOut,
        unpaidBreakMinutes: breakMins,
        deductBreakAlways: breakMins > 0,
        otThresholdHours: otEligForCorrection.paidWorkingMinutes / 60,
        otEligibleAfterMinutes: otEligForCorrection.otEligibleAfterMinutes,
        roundToNearest30Minutes: otEligForCorrection.roundOtToNearest30Mins,
        otEligible: otEligForCorrection.isEligible,
      });
      if (!resolvedSessionForCorrection.isValid) {
        return {
          success: false,
          message:
            resolvedSessionForCorrection.errorMessage ||
            'Check-out time cannot be earlier than check-in time (exceeds maximum overnight session limit).'
        };
      }
      computedWorkingHours = resolvedSessionForCorrection.workingHours;
    }

    // Dynamic punctuality & status resolution:
    // When HR manually changes check-in time, check against the employee's shift start time + grace period!
    let finalStatus = params.status;
    // If a Missing Punch record now has both valid Check-In and Check-Out times, auto-regularize to Present
    if (
      finalStatus === 'Missing Punch' &&
      effectiveCheckIn &&
      effectiveCheckIn !== '--:--' &&
      effectiveCheckOut &&
      effectiveCheckOut !== '--:--'
    ) {
      finalStatus = 'Present';
    }
    let finalLateStatus: AttendanceRecord['lateStatus'] = 'On Time';
    let finalLateMinutes = 0;

    const isNonWorking = finalStatus === 'Absent' || finalStatus === 'Holiday' || finalStatus === 'Week Off' || finalStatus === 'On Leave' || finalStatus === 'Half Day';

    if (isNonWorking) {
      finalLateStatus = 'N/A';
      finalLateMinutes = 0;
    } else if (effectiveCheckIn) {
      const inMins = parseTimeToMinutes(effectiveCheckIn);
      const startMins = parseTimeToMinutes(shiftStartTime) ?? 9 * 60;

      if (inMins !== null) {
        if (inMins > (startMins + shiftGraceMins)) {
          if (params.status === 'Present') {
            // HR/CEO explicitly regularized/marked Present
            finalStatus = 'Present';
            finalLateStatus = 'On Time';
            finalLateMinutes = 0;
          } else {
            finalLateMinutes = inMins - startMins;
            finalLateStatus = finalLateMinutes <= 30 ? 'Late (<30m)' : 'Severely Late';
            if (finalStatus === 'Present' || finalStatus === 'Late') {
              finalStatus = 'Late';
            }
          }
        } else {
          // On Time! No longer late!
          finalLateMinutes = 0;
          finalLateStatus = 'On Time';
          if (finalStatus === 'Late' || finalStatus === 'Present') {
            finalStatus = 'Present';
          }
        }
      }
    } else {
      finalLateStatus = 'On Time';
      finalLateMinutes = 0;
    }

    if ((finalStatus === 'Present' || finalStatus === 'Late') && effectiveCheckIn && effectiveCheckOut && effectiveCheckOut !== '--:--') {
      const grossHrs = resolvedSessionForCorrection
        ? resolvedSessionForCorrection.elapsedMinutes / 60
        : computedWorkingHours;
      if (grossHrs > 0 && grossHrs < shiftStandardHours * 0.7) {
        finalStatus = 'Half Day';
      }
    }
    const calculatedOtHours = resolvedSessionForCorrection
      ? resolvedSessionForCorrection.otHours
      : (otEligForCorrection.isEligible
        ? calculateDailyOvertimeFromWorkedMinutes({
          workedMinutes: Math.round(computedWorkingHours * 60),
          paidWorkingMinutes: otEligForCorrection.paidWorkingMinutes,
          eligibilityMinutes: otEligForCorrection.otEligibleAfterMinutes,
          roundToNearest30Minutes: otEligForCorrection.roundOtToNearest30Mins,
        }).otHours
        : 0);
    const finalOtStatus = params.otStatus ?? existingRec.otStatus ?? 'Pending';
    const approvedOt = params.approvedOtHours !== undefined
      ? params.approvedOtHours
      : (finalOtStatus === 'Approved' || finalOtStatus === 'Paid' ? (params.otHours ?? calculatedOtHours) : 0);

    const updatedRecord: AttendanceRecord = {
      ...existingRec,
      status: finalStatus,
      lateStatus: finalLateStatus,
      lateDurationMinutes: finalLateMinutes,
      checkIn: effectiveCheckIn,
      checkOut: effectiveCheckOut,
      workingHours: computedWorkingHours,
      breakDurationMinutes: breakMins,
      halfDayType: finalStatus === 'Half Day' ? params.halfDayType : undefined,
      absentReason: finalStatus === 'Absent' ? params.absentReason : undefined,
      leaveType: finalStatus === 'On Leave' || (finalStatus as string) === 'Leave' ? params.leaveType : undefined,
      leaveDuration: finalStatus === 'On Leave' || (finalStatus as string) === 'Leave' ? params.leaveDuration : undefined,
      wfhReason: finalStatus === 'Work From Home' ? params.wfhReason : undefined,
      wfhSource: finalStatus === 'Work From Home' ? params.wfhSource : undefined,
      otHours: params.otHours ?? calculatedOtHours,
      calculatedOtHours,
      approvedOtHours: approvedOt,
      otStatus: finalOtStatus,
      otReason: params.otReason,
      reason: params.reason,
      method: 'Manual Punch'
    };

    setAttendanceRecords(prev => prev.map(r => r.id === params.attendanceId ? updatedRecord : r));

    syncFaceLogsAndEpochWithAttendance(
      existingRec.employeeId,
      existingRec.employeeName,
      existingRec.date || existingRec.shiftDate || '',
      effectiveCheckIn,
      effectiveCheckOut
    );

    const checkInIso =
      resolvedSessionForCorrection?.checkInIso ||
      (effectiveCheckIn ? localDateTimeToIso(existingRec.date, effectiveCheckIn) : null);
    const checkOutIso =
      resolvedSessionForCorrection?.checkOutIso ||
      (effectiveCheckOut ? localDateTimeToIso(existingRec.date, effectiveCheckOut) : null);
    const targetEmp = employees.find(e => e.employeeId === existingRec.employeeId || e.id === existingRec.employeeId);
    const cleanDateOnly = String(existingRec.date || existingRec.shiftDate || '').split('T')[0];

    // Prefer authoritative backend POST /api/v1/attendance/correct so shift+grace punctuality,
    // late_duration_minutes, raw punch history, monthly late re-ranking & draft payroll propagation all run atomically.
    correctAttendanceViaApi({
      employeeId: existingRec.employeeId,
      date: cleanDateOnly,
      status: finalStatus,
      checkIn: effectiveCheckIn || null,
      checkOut: effectiveCheckOut || null,
      workingHours: computedWorkingHours,
      otHours: calculatedOtHours,
      reason: params.reason || 'Attendance correction',
    }).then((apiRes: any) => {
      const eff = apiRes?.effectiveLateness;
      if (eff) {
        setAttendanceRecords(prev => prev.map(r =>
          r.id === params.attendanceId
            ? {
              ...r,
              status: eff.status || r.status,
              lateStatus: eff.lateStatus || r.lateStatus,
              lateDurationMinutes: Number(eff.lateDurationMinutes ?? 0),
              isCorrected: true,
            } as any
            : r
        ));
      }
      const impact = apiRes?.payrollImpact;
      if (impact?.needsRevision) {
        addNotification({
          title: 'Payroll Revision Recommended',
          message: `${existingRec.employeeName}'s ${cleanDateOnly} correction affects ${impact.lifecycle} payroll (Net ${formatCurrency(impact.oldNetSalary)} → ${formatCurrency(impact.newNetSalary)}). Use Recalculate / Revise Payroll to update the snapshot.`,
          priority: 'Important',
          category: 'Payroll',
        });
      } else if (impact?.requiresAdjustment) {
        addNotification({
          title: 'Paid Payroll Adjustment Required',
          message: `${existingRec.employeeName}'s ${cleanDateOnly} correction creates an auditable adjustment of ${formatCurrency(impact.netDifference)} against Paid payroll (paid history preserved).`,
          priority: 'Important',
          category: 'Payroll',
        });
      }
    }).catch(() => {
      // Offline / unauthenticated fallback — always clear stale late_duration_minutes!
      const finalLateStr = String(finalLateStatus || '');
      const fallbackLateMins = finalLateStr === 'On Time' || finalLateStr === 'Within Grace' || finalLateStr === 'N/A'
        ? 0
        : Number((updatedRecord as any).lateDurationMinutes || 0);
      if (existingRec.id && existingRec.id.length === 36) {
        supabaseDirect.updateAttendanceRecord(existingRec.id, {
          check_in: checkInIso,
          check_out: checkOutIso,
          working_hours: computedWorkingHours,
          calculated_ot_hours: calculatedOtHours,
          status: finalStatus,
          late_status: finalLateStatus,
          late_duration_minutes: fallbackLateMins,
          method: 'Manual Override'
        } as any);
      } else {
        supabaseDirect.upsertAttendanceRecord({
          employee_id: targetEmp?.id || existingRec.employeeId,
          date: cleanDateOnly,
          check_in: checkInIso,
          check_out: checkOutIso,
          working_hours: computedWorkingHours,
          status: finalStatus,
          late_status: finalLateStatus,
          late_duration_minutes: fallbackLateMins,
          method: 'Manual Override',
          shift_date: String(existingRec.shiftDate || existingRec.date || '').split('T')[0]
        } as any).catch(() => { });
      }
    });

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    const oldSummary = `Status: ${existingRec.status}, CheckIn: ${existingRec.checkIn || 'None'}, CheckOut: ${existingRec.checkOut || 'None'}, Hours: ${existingRec.workingHours}`;
    const newSummary = `Status: ${updatedRecord.status}, CheckIn: ${updatedRecord.checkIn || 'None'}, CheckOut: ${updatedRecord.checkOut || 'None'}, Hours: ${updatedRecord.workingHours}`;

    const newAuditLog: AttendanceAuditLog = {
      id: `AUD-${Date.now()}`,
      attendanceId: params.attendanceId,
      employeeId: existingRec.employeeId,
      employeeName: existingRec.employeeName,
      date: existingRec.date,
      fieldChanged: `Attendance Status / Punch Adjustment (${existingRec.status} -> ${updatedRecord.status})`,
      oldValue: oldSummary,
      newValue: newSummary,
      reason: params.reason,
      changedBy: params.changedBy,
      timestamp: `${dateStr} ${timeStr}`
    };

    setAttendanceAuditLogs(prev => [newAuditLog, ...prev]);

    // Do NOT monotonically add LOP/OT across all months; only flag matching non-Paid payroll month for recalculation
    const [corrYearStr, corrMonthStr] = cleanDateOnly.split('-');
    const corrYear = Number(corrYearStr);
    const corrMonth = Number(corrMonthStr);
    setPayrollRecords(prev => prev.map(p => {
      if (
        p.employeeId === existingRec.employeeId &&
        Number(p.year) === corrYear &&
        resolveMonthNumber(p.month) === corrMonth &&
        p.status !== 'Paid' &&
        !p.isLocked
      ) {
        return {
          ...p,
          needsRecalculation: true,
        } as any;
      }
      return p;
    }));

    addNotification({
      title: 'Attendance Corrected',
      message: `Attendance for ${existingRec.employeeName} on ${formatDateDDMMYYYY(existingRec.date)} was updated by ${params.changedBy}. Reason: ${params.reason}`,
      priority: 'Normal',
      category: 'Attendance'
    });

    return { success: true, message: 'Attendance record updated and audit log created successfully.' };
  };

  // Enterprise Attendance, Shifts & Overtime Policy State
  const [missedPunchRequests, setMissedPunchRequests] = useState<MissedPunchRequest[]>(INITIAL_MISSED_PUNCH_REQUESTS);
  const [overtimeRequests, setOvertimeRequests] = useState<OvertimeRequest[]>(INITIAL_OVERTIME_REQUESTS);
  const [departmentOtPolicies, setDepartmentOtPolicies] = useState<DepartmentOtPolicy[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_department_ot_policies_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return INITIAL_DEPARTMENT_OT_POLICIES;
  });
  const [employeeOtPolicies, setEmployeeOtPolicies] = useState<EmployeeOtPolicy[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_employee_ot_policies_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch { }
    return INITIAL_EMPLOYEE_OT_POLICIES;
  });
  const [attendanceGlobalSettings, setAttendanceGlobalSettings] = useState<AttendanceGlobalSettings>(INITIAL_ATTENDANCE_GLOBAL_SETTINGS);
  const [overtimePolicy, setOvertimePolicy] = useState<OvertimePolicy>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_overtime_policy_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === "object") {
          const parsedPaidHrs = Number(parsed.defaultDailyPaidHours) || INITIAL_OVERTIME_POLICY.defaultDailyPaidHours || 9;
          const parsedRateCalcHrs =
            parsed.rateCalculationHoursPerDay !== undefined &&
            parsed.rateCalculationHoursPerDay !== null &&
            Number(parsed.rateCalculationHoursPerDay) > 0
              ? Number(parsed.rateCalculationHoursPerDay)
              : undefined;
          return {
            ...INITIAL_OVERTIME_POLICY,
            ...parsed,
            defaultDailyPaidHours: parsedPaidHrs,
            ...(parsedRateCalcHrs !== undefined ? { rateCalculationHoursPerDay: parsedRateCalcHrs } : {}),
            otEligibleAfterMinutes:
              parsed.otEligibleAfterMinutes !== undefined && parsed.otEligibleAfterMinutes !== null
                ? Number(parsed.otEligibleAfterMinutes)
                : Math.round(parsedPaidHrs * 60),
            roundOtToNearest30Mins: Boolean(parsed.roundOtToNearest30Mins),
          };
        }
      }
    } catch { }
    return { ...INITIAL_OVERTIME_POLICY, version: 2 };
  });
  const [attendancePolicyConfig, setAttendancePolicyConfig] = useState<AttendancePolicyConfig>(INITIAL_ATTENDANCE_POLICY_CONFIG);

  const updateOvertimePolicy = (policyUpdates: Partial<OvertimePolicy>) => {
    setOvertimePolicy(prev => {
      const next: OvertimePolicy = {
        ...prev,
        ...policyUpdates,
        version: Math.max(2, Number(policyUpdates.version ?? prev.version ?? 2)),
      };
      try {
        localStorage.setItem('vrm_hrms_overtime_policy_persistent', JSON.stringify(next));
      } catch { }
      supabaseDirect.saveCompanySetting('overtime_policy_data', next).catch(() => { });
      return next;
    });
    addNotification({
      title: 'Overtime Policy Updated',
      message: 'Overtime calculation method, multipliers, or limits updated.',
      priority: 'Normal',
      category: 'Attendance'
    });
  };

  const updateAttendancePolicyConfig = (configUpdates: Partial<AttendancePolicyConfig>) => {
    setAttendancePolicyConfig(prev => ({ ...prev, ...configUpdates }));
    addNotification({
      title: 'Attendance Policy Updated',
      message: 'Half-day, absent, and late coming rules updated successfully.',
      priority: 'Normal',
      category: 'Attendance'
    });
  };

  const getEmployeeShiftAttendanceState = (empId?: string): ShiftWindowEvaluation => {
    const targetEmpId = empId || currentUser.employeeId || currentUser.id || 'EMP-001';
    const targetLower = String(targetEmpId).trim().toLowerCase();
    const emp = employees.find(e =>
      String(e.id || '').trim().toLowerCase() === targetLower ||
      String(e.employeeId || '').trim().toLowerCase() === targetLower ||
      (!empId && currentUser.email && String(e.email || '').trim().toLowerCase() === String(currentUser.email).trim().toLowerCase())
    ) || ({
      id: targetEmpId,
      employeeId: targetEmpId,
      firstName: currentUser.name?.split(' ')[0] || 'Employee',
      lastName: currentUser.name?.split(' ')[1] || '',
      email: currentUser.email,
      workShift: (currentUser as any).workShift,
      department: currentUser.department,
      attendanceMethod: currentUser.attendanceMethod || (currentUser as any).attendance_method,
    } as Employee);

    const resolvedAttMethod = String(
      emp.attendanceMethod ||
      (emp as any).attendance_method ||
      ((!empId || targetLower === String(currentUser.employeeId || '').trim().toLowerCase() || targetLower === String(currentUser.id || '').trim().toLowerCase())
        ? (currentUser.attendanceMethod || (currentUser as any).attendance_method)
        : '') ||
      ''
    ).trim().toLowerCase();

    const configuredDayStartTime = attendanceConfig?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME;
    const configuredTimezone = attendanceConfig?.attendanceTimezone || (companyInfo as any)?.timezone || 'Asia/Kolkata';

    if (
      resolvedAttMethod === 'flexible' ||
      resolvedAttMethod === 'tracking field' ||
      resolvedAttMethod === 'tracking_field'
    ) {
      // Strictly use configured 05:00 AM Asia/Kolkata Attendance Day Cycle (NEVER UTC midnight!)
      const attDayStr = getAttendanceDayDateStr(getTrustedNow(), configuredDayStartTime, configuredTimezone);
      const empCodeLower = String(emp.employeeId || '').trim().toLowerCase();
      const empUuidLower = String(emp.id || '').trim().toLowerCase();
      const todayPunch = attendanceRecords.find(a => {
        const aEmpLower = String(a.employeeId || '').trim().toLowerCase();
        const matchesEmp = aEmpLower === empCodeLower || aEmpLower === empUuidLower || aEmpLower === targetLower;
        const recDate = normalizeToYYYYMMDD(a.date) || a.date;
        const recShiftDate = normalizeToYYYYMMDD(a.shiftDate) || a.shiftDate;
        const stLower = String(a.status || '').trim().toLowerCase();
        if (stLower === 'missing punch' || stLower === 'missed punch-out' || stLower === 'mu') {
          return false;
        }
        return matchesEmp && (recDate === attDayStr || recShiftDate === attDayStr);
      });
      const isCheckedIn = Boolean(todayPunch && todayPunch.checkIn && !todayPunch.checkOut);
      const isCheckedOut = Boolean(todayPunch && todayPunch.checkOut);

      return {
        state: isCheckedOut ? 'COMPLETED' : isCheckedIn ? 'CHECKED_IN' : 'CHECK_IN_AVAILABLE',
        canCheckIn: !isCheckedIn && !isCheckedOut,
        canCheckOut: isCheckedIn && !isCheckedOut,
        activeAttendance: todayPunch || null,
        message: isCheckedOut ? 'Daily Field Work Completed' : isCheckedIn ? 'Checked In (Daily Field Work)' : 'Flexible Field Check-In Available',
        statusBadge: isCheckedIn ? 'On Field Duty' : 'Flexible Check-In',
        shiftName: 'Flexible Field Duty',
        shiftTiming: 'Flexible Timing',
        isLateCheckIn: false,
        penaltyType: 'NONE',
        checkInOpenDisplay: 'Always Available',
        checkInCloseDisplay: 'Flexible',
        expectedCheckInTime: 'Flexible',
        effectiveGracePeriodMins: 0,
        shiftDate: attDayStr,
        todayShiftDate: attDayStr
      } as any;
    }

    const assignedShift = resolveEmployeeAssignedShift(emp, shifts);
    const activePolicies = masterAttendancePolicies && masterAttendancePolicies.length > 0 ? masterAttendancePolicies : DEFAULT_MASTER_ATTENDANCE_POLICIES;
    const effectiveLatePolicy = resolveEffectiveLatePolicy(emp, activePolicies, assignedShift?.id, assignedShift?.shiftName).policy;
    const gracePeriodMinutes = effectiveLatePolicy?.graceTimeMinutes ?? effectiveLatePolicy?.gracePeriodMinutes ?? assignedShift?.gracePeriodMins ?? 40;

    return evaluateShiftAttendance({
      employee: emp,
      shifts,
      attendanceRecords,
      now: getTrustedNow(),
      holidays: holidayPolicies,
      weeklySchedules,
      leaves: leaveRequests,
      gracePeriodMinutes,
      timeZone: configuredTimezone,
      attendanceDayStartTime: configuredDayStartTime
    });
  };

  const recordEmployeePunch = (
    type: 'Check-In' | 'Check-Out',
    method: AttendanceRecord['method'] = 'Manual Punch'
  ): { success: boolean; message: string } => {
    const empId = currentUser.employeeId || currentUser.id || 'EMP-001';
    if (isOwnerOrCEO(currentUser) || isOwnerOrCEO({ employeeId: empId })) {
      return {
        success: false,
        message: 'CEO is the company owner and is exempt from attendance tracking, punch-in/punch-out, and face attendance.'
      };
    }
    const clockValidation = validateAttendancePunchTime(attendanceRecords);
    if (!clockValidation.success) {
      return { success: false, message: clockValidation.message };
    }
    const evalResult = getEmployeeShiftAttendanceState(empId);

    if (type === 'Check-In') {
      if (!evalResult.canCheckIn) {
        return {
          success: false,
          message: evalResult.message,
        };
      }
    } else if (type === 'Check-Out') {
      if (!evalResult.canCheckOut) {
        return {
          success: false,
          message: evalResult.message,
        };
      }
    }

    const now = clockValidation.trustedNow;
    const nowHours = now.getHours();
    const nowMinutes = now.getMinutes();
    const ampm = nowHours >= 12 ? 'PM' : 'AM';
    const displayHours = nowHours % 12 || 12;
    const nowTimeStr = `${String(displayHours).padStart(2, '0')}:${String(nowMinutes).padStart(2, '0')} ${ampm}`;

    const targetShift = evalResult.assignedShift;
    const targetShiftDate = evalResult.shiftDate;

    const shiftModel: ShiftModel = {
      id: targetShift.id,
      shiftName: targetShift.shiftName,
      shiftCode: (targetShift as any).shiftCode || 'SH-01',
      startTime: targetShift.startTime || '09:00 AM',
      endTime: targetShift.endTime || '06:00 PM',
      requiredWorkingHours: ('requiredWorkingHours' in targetShift ? (targetShift as any).requiredWorkingHours : (targetShift as any).workingHours) || 9.0,
      breakDurationMinutes: ('breakDurationMinutes' in targetShift ? (targetShift as any).breakDurationMinutes : (targetShift as any).breakDurationMins) || 45,
      gracePeriodMinutes: ('gracePeriodMinutes' in targetShift ? (targetShift as any).gracePeriodMinutes : (targetShift as any).gracePeriodMins) || 15,
      lateThresholdMinutes: 15,
      earlyCheckoutThresholdMinutes: 10,
      otStartsAfter: 'After required working hours completed',
      maximumDailyOtHours: 4.0
    };

    const otElig = resolveEmployeeOtEligibility(
      { id: empId, employeeId: empId, department: currentUser.department || 'Engineering' },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      targetShiftDate
    );

    let rejectedMessage = '';
    setAttendanceRecords(prev => {
      const existingIdx = prev.findIndex(a =>
        (a.employeeId === empId || a.employeeId === currentUser.id) &&
        (a.shiftDate === targetShiftDate || a.date === targetShiftDate)
      );

      if (existingIdx !== -1) {
        const existing = prev[existingIdx];
        if (type === 'Check-In' && existing.checkIn) {
          rejectedMessage = 'Already checked in for this shift. Duplicate check-in is not allowed.';
          return prev;
        }
        if (type === 'Check-Out' && existing.checkOut && existing.checkOut.trim() !== '' && existing.checkOut !== '--:--') {
          rejectedMessage = 'Already checked out for this shift. Duplicate check-out is not allowed.';
          return prev;
        }
        if (type === 'Check-Out' && !existing.checkIn) {
          rejectedMessage = 'Check-out is not allowed before check-in.';
          return prev;
        }
        const newCheckIn = type === 'Check-In' ? nowTimeStr : (existing.checkIn || nowTimeStr);
        const newCheckOut = type === 'Check-Out' ? nowTimeStr : existing.checkOut;

        const calc = calculateAttendanceHoursAndStatus({
          checkIn: newCheckIn,
          checkOut: newCheckOut,
          shift: shiftModel,
          otPolicy: overtimePolicy,
          attendancePolicy: attendancePolicyConfig,
          isOtEligible: otElig.isEligible
        });

        const updated: AttendanceRecord = {
          ...existing,
          shiftId: targetShift.id,
          shiftDate: targetShiftDate,
          shiftName: targetShift.shiftName,
          checkIn: newCheckIn,
          checkOut: newCheckOut,
          workingHours: calc.workedHours,
          status: calc.status,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          otHours: calc.potentialOtHours,
          calculatedOtHours: calc.potentialOtHours,
          method
        };

        const copy = [...prev];
        copy[existingIdx] = updated;
        return copy;
      } else {
        if (type === 'Check-Out') {
          rejectedMessage = 'Check-out is not allowed before check-in.';
          return prev;
        }
        const newCheckIn = type === 'Check-In' ? nowTimeStr : null;
        const newCheckOut = null;

        const calc = calculateAttendanceHoursAndStatus({
          checkIn: newCheckIn,
          checkOut: newCheckOut,
          shift: shiftModel,
          otPolicy: overtimePolicy,
          attendancePolicy: attendancePolicyConfig,
          isOtEligible: otElig.isEligible
        });

        const newRec: AttendanceRecord = {
          id: `ATT-${Date.now()}`,
          employeeId: empId,
          employeeName: currentUser.name,
          department: currentUser.department || 'Engineering',
          shiftId: targetShift.id,
          shiftDate: targetShiftDate,
          date: targetShiftDate,
          checkIn: newCheckIn,
          checkOut: newCheckOut,
          workingHours: calc.workedHours,
          status: calc.status,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          calculatedOtHours: calc.potentialOtHours,
          shiftName: shiftModel.shiftName,
          method
        };

        return [newRec, ...prev];
      }
    });

    if (rejectedMessage) {
      return { success: false, message: rejectedMessage };
    }

    const nowIso = new Date().toISOString().replace('T', ' ').substring(0, 19);
    setAttendanceAuditLogs(prev => [
      {
        id: `AUD-${Date.now()}`,
        attendanceId: `ATT-${empId}-${targetShiftDate}`,
        employeeId: empId,
        employeeName: currentUser.name,
        date: targetShiftDate,
        fieldChanged: type === 'Check-In' ? 'Check-In Time' : 'Check-Out Time',
        oldValue: 'None',
        newValue: nowTimeStr,
        reason: `${type} punched via Employee Portal (${method}) for shift "${targetShift.shiftName}"`,
        changedBy: currentUser.name,
        timestamp: nowIso
      },
      ...prev
    ]);

    addNotification({
      title: `${type} Recorded`,
      message: `Successfully logged ${type.toLowerCase()} at ${nowTimeStr} for ${targetShift.shiftName}.`,
      priority: 'Normal',
      category: 'Attendance'
    });

    commitTrustedAttendanceTime(now);

    return {
      success: true,
      message: `${type} recorded successfully at ${nowTimeStr}`
    };
  };

  const submitMissedPunchRequest = (req: Omit<MissedPunchRequest, 'id' | 'status' | 'submittedAt'>): { success: boolean; message: string } => {
    if (!req.reason || !req.reason.trim()) {
      return { success: false, message: 'Reason is required for attendance correction request.' };
    }
    const dupCheck = checkDuplicateMissedPunchRequest(missedPunchRequests, req.employeeId, req.date, req.requestType);
    if (dupCheck.hasDuplicate) {
      return { success: false, message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE };
    }
    const newReq: MissedPunchRequest = {
      ...req,
      id: `MPR-${Date.now().toString().slice(-4)}`,
      status: 'Pending',
      submittedAt: formatDateTimeDDMMYYYY(new Date())
    };
    setMissedPunchRequests(prev => [newReq, ...prev]);

    // 1. Resolve designated approver(s) using reporting hierarchy & approval rules
    const applicantEmp = employees.find(e => e.employeeId === req.employeeId || e.id === req.employeeId);
    const approvers = resolveApproversForRequest({
      employee: applicantEmp,
      module: 'attendance',
      stage: 1,
      allEmployees: employees
    });

    pushSharedNotification({
      title: 'Missed Punch Request',
      message: `${req.employeeName} (${req.employeeId}) submitted a ${req.requestType} for ${formatDateDDMMYYYY(req.date)}.`,
      priority: 'Important',
      category: 'Attendance',
      link: 'attendance',
      module: 'attendance',
      recordId: newReq.id,
      eventType: 'SUBMITTED',
      actionRequired: true,
      actionStatus: 'Pending',
      targetEmployeeIds: approvers.targetEmployeeIds,
      targetRoles: approvers.targetRoles,
      metadata: { date: req.date, requestType: req.requestType }
    });

    // 2. Ephemeral toast feedback for applicant
    notificationToastManager.showToast({
      id: `toast-${Date.now()}`,
      title: 'Missed Punch Request Submitted',
      message: `Your ${req.requestType} for ${formatDateDDMMYYYY(req.date)} was submitted for review (${approvers.approverDescription}).`,
      priority: 'Normal',
      category: 'Attendance'
    });
    return { success: true, message: 'Attendance correction request submitted successfully.' };
  };

  const approveMissedPunchRequest = (id: string, reviewedBy: string, remarks?: string) => {
    const target = missedPunchRequests.find(r => r.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff requests can be approved only by CEO.',
        priority: 'Important',
        category: 'Attendance'
      });
      return;
    }

    const nowStr = formatDateTimeDDMMYYYY(new Date());
    const targetCheckIn = target.requestedCheckIn || '09:00 AM';
    const targetCheckOut = target.requestedCheckOut || '06:00 PM';

    setMissedPunchRequests(prev => prev.map(r => r.id === id ? {
      ...r,
      status: 'Approved',
      reviewedBy,
      reviewedAt: nowStr,
      hrRemarks: remarks || 'Approved by HR/CEO',
      adjustedCheckIn: targetCheckIn,
      adjustedCheckOut: targetCheckOut
    } : r));

    const assignedShift = shifts.find(s => s.assignments?.some(a => a.employeeId === target.employeeId)) || shifts[0];
    const shiftModel: ShiftModel = {
      id: assignedShift?.id || 'SH-01',
      shiftName: assignedShift?.shiftName || 'Shift 1 (09:00 AM - 06:00 PM)',
      shiftCode: (assignedShift as any)?.shiftCode || 'SH-01',
      startTime: assignedShift?.startTime || '09:00 AM',
      endTime: assignedShift?.endTime || '06:00 PM',
      requiredWorkingHours: assignedShift?.workingHours || 9.0,
      breakDurationMinutes: assignedShift?.breakDurationMins || 45,
      gracePeriodMinutes: assignedShift?.gracePeriodMins || 15,
      lateThresholdMinutes: 15,
      earlyCheckoutThresholdMinutes: 10,
      otStartsAfter: 'After required working hours completed',
      maximumDailyOtHours: 4.0
    };

    const otEligibility = resolveEmployeeOtEligibility(
      { id: target.employeeId, employeeId: target.employeeId, department: target.department },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      target.date
    );

    const calc = calculateAttendanceHoursAndStatus({
      checkIn: targetCheckIn,
      checkOut: targetCheckOut,
      shift: shiftModel,
      otPolicy: overtimePolicy,
      attendancePolicy: attendancePolicyConfig,
      isOtEligible: otEligibility.isEligible
    });

    setAttendanceRecords(prev => {
      const cleanTargetDate = String(target.date || '').split('T')[0];
      const idx = prev.findIndex(a =>
        a.employeeId === target.employeeId &&
        (String(a.date || '').split('T')[0] === cleanTargetDate || String(a.shiftDate || '').split('T')[0] === cleanTargetDate)
      );
      if (idx !== -1) {
        const existing = prev[idx];
        const updated: AttendanceRecord = {
          ...existing,
          checkIn: targetCheckIn,
          checkOut: targetCheckOut,
          status: calc.status,
          method: 'Manual Punch',
          workingHours: calc.workedHours,
          calculatedOtHours: calc.potentialOtHours,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          shiftName: shiftModel.shiftName,
          reason: `Missed Punch Approved: ${remarks || target.reason}`
        };
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      } else {
        const newRec: AttendanceRecord = {
          id: `ATT-${Date.now()}`,
          employeeId: target.employeeId,
          employeeName: target.employeeName,
          date: target.date,
          checkIn: targetCheckIn,
          checkOut: targetCheckOut,
          department: target.department,
          status: calc.status,
          method: 'Manual Punch',
          workingHours: calc.workedHours,
          calculatedOtHours: calc.potentialOtHours,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          shiftName: shiftModel.shiftName,
          otHours: 0,
          approvedOtHours: 0,
          otStatus: 'Pending',
          reason: `Missed Punch Approved: ${remarks || target.reason}`
        };
        return [newRec, ...prev];
      }
    });

    syncFaceLogsAndEpochWithAttendance(
      target.employeeId,
      target.employeeName,
      target.date,
      targetCheckIn,
      targetCheckOut
    );

    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    const missedPunchSession = resolveOvernightAttendanceSession({
      attendanceDate: String(target.date || '').split('T')[0],
      checkIn: targetCheckIn,
      checkOut: targetCheckOut,
      unpaidBreakMinutes: shiftModel.breakDurationMinutes || 0,
      otThresholdHours: otEligibility.paidWorkingMinutes / 60,
      otEligibleAfterMinutes: otEligibility.otEligibleAfterMinutes,
      roundToNearest30Minutes: otEligibility.roundOtToNearest30Mins,
      otEligible: otEligibility.isEligible,
    });
    supabaseDirect.upsertAttendanceRecord({
      employee_id: targetEmpObj?.id || target.employeeId,
      date: String(target.date || '').split('T')[0],
      check_in: missedPunchSession.checkInIso || (targetCheckIn ? localDateTimeToIso(target.date, targetCheckIn) : null),
      check_out: missedPunchSession.checkOutIso || (targetCheckOut ? localDateTimeToIso(target.date, targetCheckOut) : null),
      working_hours: calc.workedHours || 0,
      ot_hours: calc.potentialOtHours || 0,
      status: calc.status,
      late_status: calc.lateStatus,
      method: 'Manual Override',
      shift_date: String(target.date || '').split('T')[0]
    }).catch(() => { });

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    setAttendanceAuditLogs(prev => [{
      id: `AUD-${Date.now()}`,
      attendanceId: `ATT-${target.id}`,
      employeeId: target.employeeId,
      employeeName: target.employeeName,
      date: target.date,
      fieldChanged: `Missed Punch Approved (${target.requestType})`,
      oldValue: `Check-In: ${target.existingCheckIn || 'Missing'}, Check-Out: ${target.existingCheckOut || 'Missing'}`,
      newValue: `Check-In: ${targetCheckIn}, Check-Out: ${targetCheckOut} (${calc.workedHours}h worked, ${calc.potentialOtHours}h potential OT)`,
      reason: remarks || target.reason,
      changedBy: reviewedBy,
      timestamp: `${dateStr} ${timeStr}`
    }, ...prev]);

    // Mark pending action notification as handled
    notificationService.markActionHandled('attendance', id).catch(() => { });

    pushSharedNotification({
      title: 'Missed Punch Approved',
      message: `Your ${target.requestType} request for ${formatDateDDMMYYYY(target.date)} was approved by ${reviewedBy}. Check-In: ${targetCheckIn}, Check-Out: ${targetCheckOut}.`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance',
      module: 'attendance',
      recordId: target.id,
      eventType: 'APPROVED',
      actionRequired: false,
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });
  };

  const rejectMissedPunchRequest = (id: string, reviewedBy: string, remarks?: string) => {
    const target = missedPunchRequests.find(r => r.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      notificationToastManager.showToast({
        id: `toast-err-${Date.now()}`,
        title: 'CEO Approval Required',
        message: 'HR staff requests can be rejected only by CEO.',
        priority: 'Important',
        category: 'Attendance'
      });
      return;
    }
    const nowStr = formatDateTimeDDMMYYYY(new Date());
    setMissedPunchRequests(prev => prev.map(r => r.id === id ? {
      ...r,
      status: 'Rejected',
      reviewedBy,
      reviewedAt: nowStr,
      hrRemarks: remarks || 'Rejected by HR/CEO'
    } : r));

    // Mark pending action notification as handled
    notificationService.markActionHandled('attendance', id).catch(() => { });

    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    pushSharedNotification({
      title: 'Missed Punch Rejected',
      message: `Your ${target.requestType} request for ${formatDateDDMMYYYY(target.date)} was rejected by ${reviewedBy}.${remarks ? ` Reason: ${remarks}` : ''}`,
      priority: 'Urgent',
      category: 'Attendance',
      link: 'attendance',
      module: 'attendance',
      recordId: target.id,
      eventType: 'REJECTED',
      actionRequired: false,
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });
  };

  const editAndApproveMissedPunchRequest = (
    id: string,
    adjustedCheckIn: string,
    adjustedCheckOut: string,
    reviewedBy: string,
    remarks?: string
  ) => {
    const target = missedPunchRequests.find(r => r.id === id);
    if (!target) return;

    const nowStr = formatDateTimeDDMMYYYY(new Date());

    setMissedPunchRequests(prev => prev.map(r => r.id === id ? {
      ...r,
      status: 'Approved',
      adjustedCheckIn,
      adjustedCheckOut,
      reviewedBy,
      reviewedAt: nowStr,
      hrRemarks: remarks || 'Adjusted and approved by HR/CEO'
    } : r));

    const assignedShift = shifts.find(s => s.assignments?.some(a => a.employeeId === target.employeeId)) || shifts[0];
    const shiftModel: ShiftModel = {
      id: assignedShift?.id || 'SH-01',
      shiftName: assignedShift?.shiftName || 'Shift 1 (09:00 AM - 06:00 PM)',
      shiftCode: (assignedShift as any)?.shiftCode || 'SH-01',
      startTime: assignedShift?.startTime || '09:00 AM',
      endTime: assignedShift?.endTime || '06:00 PM',
      requiredWorkingHours: assignedShift?.workingHours || 9.0,
      breakDurationMinutes: assignedShift?.breakDurationMins || 45,
      gracePeriodMinutes: assignedShift?.gracePeriodMins || 15,
      lateThresholdMinutes: 15,
      earlyCheckoutThresholdMinutes: 10,
      otStartsAfter: 'After required working hours completed',
      maximumDailyOtHours: 4.0
    };

    const otEligibility = resolveEmployeeOtEligibility(
      { id: target.employeeId, employeeId: target.employeeId, department: target.department },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      target.date
    );

    const calc = calculateAttendanceHoursAndStatus({
      checkIn: adjustedCheckIn,
      checkOut: adjustedCheckOut,
      shift: shiftModel,
      otPolicy: overtimePolicy,
      attendancePolicy: attendancePolicyConfig,
      isOtEligible: otEligibility.isEligible
    });

    setAttendanceRecords(prev => {
      const cleanTargetDate = String(target.date || '').split('T')[0];
      const idx = prev.findIndex(a =>
        a.employeeId === target.employeeId &&
        (String(a.date || '').split('T')[0] === cleanTargetDate || String(a.shiftDate || '').split('T')[0] === cleanTargetDate)
      );
      if (idx !== -1) {
        const existing = prev[idx];
        const updated: AttendanceRecord = {
          ...existing,
          checkIn: adjustedCheckIn,
          checkOut: adjustedCheckOut,
          status: calc.status,
          method: 'Manual Punch',
          workingHours: calc.workedHours,
          calculatedOtHours: calc.potentialOtHours,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          shiftName: shiftModel.shiftName,
          reason: `Missed Punch Adjusted & Approved: ${remarks || target.reason}`
        };
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      } else {
        const newRec: AttendanceRecord = {
          id: `ATT-${Date.now()}`,
          employeeId: target.employeeId,
          employeeName: target.employeeName,
          date: target.date,
          checkIn: adjustedCheckIn,
          checkOut: adjustedCheckOut,
          department: target.department,
          status: calc.status,
          method: 'Manual Punch',
          workingHours: calc.workedHours,
          calculatedOtHours: calc.potentialOtHours,
          lateStatus: calc.lateStatus,
          lateDurationMinutes: calc.lateMinutes,
          earlyCheckoutMinutes: calc.earlyCheckoutMinutes,
          shiftName: shiftModel.shiftName,
          otHours: 0,
          approvedOtHours: 0,
          otStatus: 'Pending',
          reason: `Missed Punch Adjusted & Approved: ${remarks || target.reason}`
        };
        return [newRec, ...prev];
      }
    });

    syncFaceLogsAndEpochWithAttendance(
      target.employeeId,
      target.employeeName,
      target.date,
      adjustedCheckIn,
      adjustedCheckOut
    );

    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    const adjustedMissedPunchSession = resolveOvernightAttendanceSession({
      attendanceDate: String(target.date || '').split('T')[0],
      checkIn: adjustedCheckIn,
      checkOut: adjustedCheckOut,
      unpaidBreakMinutes: shiftModel.breakDurationMinutes || 0,
      otThresholdHours: otEligibility.paidWorkingMinutes / 60,
      otEligibleAfterMinutes: otEligibility.otEligibleAfterMinutes,
      roundToNearest30Minutes: otEligibility.roundOtToNearest30Mins,
      otEligible: otEligibility.isEligible,
    });
    supabaseDirect.upsertAttendanceRecord({
      employee_id: targetEmpObj?.id || target.employeeId,
      date: String(target.date || '').split('T')[0],
      check_in: adjustedMissedPunchSession.checkInIso || (adjustedCheckIn ? localDateTimeToIso(target.date, adjustedCheckIn) : null),
      check_out: adjustedMissedPunchSession.checkOutIso || (adjustedCheckOut ? localDateTimeToIso(target.date, adjustedCheckOut) : null),
      working_hours: calc.workedHours || 0,
      ot_hours: calc.potentialOtHours || 0,
      status: calc.status,
      late_status: calc.lateStatus,
      method: 'Manual Override',
      shift_date: String(target.date || '').split('T')[0]
    }).catch(() => { });

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    setAttendanceAuditLogs(prev => [{
      id: `AUD-${Date.now()}`,
      attendanceId: `ATT-${target.id}`,
      employeeId: target.employeeId,
      employeeName: target.employeeName,
      date: target.date,
      fieldChanged: `Missed Punch Adjusted & Approved (${target.requestType})`,
      oldValue: `Requested: ${target.requestedCheckIn || '-'} to ${target.requestedCheckOut || '-'}`,
      newValue: `Adjusted: ${adjustedCheckIn} to ${adjustedCheckOut} (${calc.workedHours}h worked, ${calc.potentialOtHours}h potential OT)`,
      reason: remarks || target.reason,
      changedBy: reviewedBy,
      timestamp: `${dateStr} ${timeStr}`
    }, ...prev]);

    // Mark pending action notification as handled
    notificationService.markActionHandled('attendance', id).catch(() => { });

    pushSharedNotification({
      title: 'Missed Punch Adjusted & Approved',
      message: `Your ${target.requestType} request for ${formatDateDDMMYYYY(target.date)} was adjusted and approved by ${reviewedBy}. Adjusted: ${adjustedCheckIn} - ${adjustedCheckOut}.`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance',
      module: 'attendance',
      recordId: target.id,
      eventType: 'APPROVED',
      actionRequired: false,
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });
  };

  const isDateInLockedPayrollMonth = (empId: string, dateStr: string): boolean => {
    if (!dateStr) return false;
    const clean = String(dateStr).split('T')[0];
    const parts = clean.split('-');
    if (parts.length < 2) return false;
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    return payrollRecords.some(
      p =>
        (p.employeeId === empId || !empId) &&
        resolveMonthNumber(p.month) === m &&
        Number(p.year) === y &&
        (p.status === 'Paid' || p.isLocked === true)
    );
  };

  const submitOtRequest = (req: Omit<OvertimeRequest, 'id' | 'status' | 'approvedOtHours' | 'submittedAt'>): { success: boolean; message: string } => {
    if (!req.reason || !req.reason.trim()) {
      return { success: false, message: 'Reason is required for overtime request.' };
    }

    const empObj = employees.find(e => e.employeeId === req.employeeId || e.id === req.employeeId);

    // Security check: Verify employee OT eligibility (Department Policy / Individual Exception / Statutory Entitlement)
    const otElig = resolveEmployeeOtEligibility(
      empObj || { id: req.employeeId, employeeId: req.employeeId, department: req.department },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      req.date
    );

    if (!otElig.isEligible) {
      return {
        success: false,
        message: `OT Submission Blocked: ${otElig.reason}`
      };
    }

    const dupCheck = checkDuplicateOtRequest(overtimeRequests, req.employeeId, req.date);
    if (dupCheck.hasDuplicate) {
      return { success: false, message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE };
    }

    const requestedHrs = toNum((req as any).requestedOtHours ?? req.otHours);
    const requestedOtMins =
      toNum((req as any).otMinutes) > 0
        ? Math.round(toNum((req as any).otMinutes))
        : Math.round(requestedHrs * 60);
    const isLockedMonth = isDateInLockedPayrollMonth(req.employeeId, req.date);
    const currentMonthInfo = getMonthInfo();
    const calc = empObj
      ? calculateEnterpriseOvertimeRateAndAmount({
        employee: empObj,
        approvedOtHours: requestedHrs,
        approvedOtMinutes: requestedOtMins,
        month: Number(String(req.date).split('-')[1]) || currentMonthInfo.monthIndex + 1,
        year: Number(String(req.date).split('-')[0]) || currentMonthInfo.year,
        payrollConfig: payrollSettingsConfig,
        overtimePolicy,
        departmentOtPolicies,
        employeeOtPolicies,
        rateType: req.rateType || (req as any).multiplier,
        fixedHourlyRate: req.hourlyRate > 0 ? req.hourlyRate : undefined,
        dateStr: req.date,
      })
      : null;

    const newReq: OvertimeRequest = {
      ...req,
      id: `OTR-${Date.now().toString().slice(-4)}`,
      otHours: requestedHrs,
      otMinutes: requestedOtMins,
      approvedOtHours: 0,
      approvedOtMinutes: 0,
      hourlyRate: calc?.hourlyRate || req.hourlyRate || otElig.otHourlyRate || 100,
      otAmount: calc?.overtimeAmount || req.otAmount || 0,
      rateType: req.rateType || (req as any).multiplier || '1x Salary',
      status: 'Pending',
      source: req.source || 'Manual Request',
      submittedAt: formatDateTimeDDMMYYYY(new Date()),
      eligibilitySource: otElig.eligibilitySource,
      wageBaseUsed: calc?.wageBaseMode,
      divisorUsed: calc?.divisorUsed,
      dailyPaidHoursUsed: calc?.dailyPaidHours,
      calendarDaysInMonth: calc?.calendarDaysInMonth,
      payrollStatus: 'Pending',
      isBackdatedArrear: isLockedMonth,
      targetPayrollMonth: isLockedMonth ? currentMonthInfo.monthLong : undefined,
      targetPayrollYear: isLockedMonth ? currentMonthInfo.year : undefined,
      ...({
        requestedOtHours: requestedHrs,
        multiplier: req.rateType || (req as any).multiplier || '1x Salary',
        calculatedAmount: calc?.overtimeAmount || req.otAmount || 0,
      } as any)
    };
    setOvertimeRequests(prev => [newReq, ...prev]);

    pushSharedNotification({
      title: 'New Overtime Request',
      message: `${req.employeeName} (${req.employeeId}) submitted an OT request for ${requestedHrs} hrs on ${formatDateDDMMYYYY(req.date)}.`,
      priority: 'Important',
      category: 'Attendance',
      link: 'attendance',
      targetRoles: ['CEO', 'HR']
    });

    addNotification({
      title: 'Overtime Request Submitted',
      message: `Your OT request for ${requestedHrs} hrs on ${formatDateDDMMYYYY(req.date)} has been submitted and is pending HR / CEO review.`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance'
    });
    return { success: true, message: 'Overtime request submitted successfully.' };
  };

  const approveOtRequest = (
    id: string,
    approvedHours: number,
    reviewedBy: string,
    remarks?: string,
    multiplier?: OvertimeRequest['multiplier']
  ) => {
    const target = overtimeRequests.find(r => r.id === id);
    if (!target) return;
    if (target.isLocked || target.status === 'Paid' || target.payrollStatus === 'Paid') {
      addNotification({
        title: 'Modification Blocked (Payroll Locked)',
        message: 'This overtime record has already been paid or locked in payroll and cannot be modified.',
        priority: 'Urgent',
        category: 'Payroll'
      });
      return;
    }
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff requests can be approved only by CEO.',
        priority: 'Important',
        category: 'Attendance'
      });
      return;
    }

    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    const otElig = resolveEmployeeOtEligibility(
      targetEmpObj || { id: target.employeeId, employeeId: target.employeeId, department: target.department },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      target.date
    );
    if (!otElig.allowed) {
      addNotification({
        title: 'Overtime Restricted by Department Policy',
        message: `${target.employeeName} (${otElig.resolvedDepartment || target.department}) is not eligible for automatic OT approval: ${otElig.reason}`,
        priority: 'Important',
        category: 'Attendance'
      });
      return;
    }

    const nowStr = formatDateTimeDDMMYYYY(new Date());
    const activeMultiplier = (multiplier || target.rateType || (target as any).multiplier || '1x Salary') as OvertimeRequest['rateType'];
    const currentMonthInfo = getMonthInfo();
    const dateMonthNum = Number(String(target.date).split('-')[1]) || (currentMonthInfo.monthIndex + 1);
    const dateYearNum = Number(String(target.date).split('-')[0]) || currentMonthInfo.year;
    const isLockedMonth = isDateInLockedPayrollMonth(target.employeeId, target.date);

    const exactApprovedOtMinutes =
      typeof target.otMinutes === 'number' &&
        target.otMinutes >= 0 &&
        Math.abs(approvedHours - toNum(target.otHours)) < 0.006
        ? Math.round(target.otMinutes)
        : Math.max(0, Math.round(approvedHours * 60));

    let rate = target.hourlyRate > 0 ? target.hourlyRate : (otElig.otHourlyRate || 100);
    let newCalculatedAmount = 0;
    let calcMeta: ReturnType<typeof calculateEnterpriseOvertimeRateAndAmount> | null = null;

    if (targetEmpObj) {
      calcMeta = calculateEnterpriseOvertimeRateAndAmount({
        employee: targetEmpObj,
        approvedOtHours: approvedHours,
        approvedOtMinutes: exactApprovedOtMinutes,
        month: dateMonthNum,
        year: dateYearNum,
        payrollConfig: payrollSettingsConfig,
        overtimePolicy,
        departmentOtPolicies,
        employeeOtPolicies,
        rateType: activeMultiplier,
        fixedHourlyRate: target.hourlyRate > 0 ? target.hourlyRate : undefined,
        dateStr: target.date,
      });
      rate = calcMeta.hourlyRate;
      newCalculatedAmount = calcMeta.overtimeAmount;
    } else {
      const factor = activeMultiplier === '2x Salary' ? 2 : activeMultiplier === '1.5x Salary' ? 1.5 : 1;
      newCalculatedAmount = Math.round((exactApprovedOtMinutes / 60) * rate * factor);
    }

    const prevApprovedHours = (target.status === 'Approved' || (target.status as string) === 'Partially Approved')
      ? toNum(target.approvedOtHours)
      : 0;
    const prevApprovedAmount = (target.status === 'Approved' || (target.status as string) === 'Partially Approved')
      ? toNum(target.otAmount || (target as any).calculatedAmount)
      : 0;
    const hoursDelta = approvedHours - prevApprovedHours;
    const amountDelta = newCalculatedAmount - prevApprovedAmount;

    setOvertimeRequests(prev => prev.map(r => r.id === id ? {
      ...r,
      otHours: toNum(r.otHours || (r as any).requestedOtHours || approvedHours),
      otMinutes: typeof r.otMinutes === 'number' ? r.otMinutes : Math.round(toNum(r.otHours || approvedHours) * 60),
      approvedOtHours: approvedHours,
      approvedOtMinutes: exactApprovedOtMinutes,
      rateType: activeMultiplier,
      hourlyRate: rate,
      otAmount: newCalculatedAmount,
      status: 'Approved',
      reviewedBy,
      reviewedAt: nowStr,
      remarks: remarks || r.remarks,
      eligibilitySource: otElig.eligibilitySource,
      wageBaseUsed: calcMeta?.wageBaseMode || r.wageBaseUsed,
      divisorUsed: calcMeta?.divisorUsed || r.divisorUsed,
      dailyPaidHoursUsed: calcMeta?.dailyPaidHours || r.dailyPaidHoursUsed,
      calendarDaysInMonth: calcMeta?.calendarDaysInMonth || r.calendarDaysInMonth,
      payrollStatus: r.payrollStatus === 'Paid' ? 'Paid' : 'Pending',
      isBackdatedArrear: isLockedMonth || r.isBackdatedArrear,
      targetPayrollMonth: isLockedMonth ? currentMonthInfo.monthLong : r.targetPayrollMonth,
      targetPayrollYear: isLockedMonth ? currentMonthInfo.year : r.targetPayrollYear,
      ...({
        multiplier: activeMultiplier,
        calculatedAmount: newCalculatedAmount,
        reviewRemarks: remarks || 'Approved'
      } as any)
    } : r));

    // Update AttendanceRecord
    setAttendanceRecords(prev => prev.map(a => {
      if (a.employeeId === target.employeeId && a.date === target.date) {
        return {
          ...a,
          overtimeHours: approvedHours,
          otApprovalStatus: 'Approved',
          otApprovedBy: reviewedBy,
          otHours: approvedHours,
          approvedOtHours: approvedHours,
          otStatus: 'Approved'
        } as any;
      }
      return a;
    }));

    // Update Open Payroll Record (do NOT mutate locked/paid records; backdated items flow as arrears)
    setPayrollRecords(prev => prev.map(p => {
      if (p.employeeId === target.employeeId && !p.isLocked && p.status !== 'Paid') {
        const targetMonthMatch = isLockedMonth
          ? (p.month === currentMonthInfo.monthLong && Number(p.year) === currentMonthInfo.year)
          : (resolveMonthNumber(p.month) === dateMonthNum && Number(p.year) === dateYearNum);
        if (targetMonthMatch) {
          const nextOtHours = Math.max(0, Math.round(((p.overtimeHours || 0) + hoursDelta) * 100) / 100);
          const nextOtAmount = Math.max(0, Math.round((p.overtimeAmount || 0) + amountDelta));
          const nextGross = Math.max(0, toNum(p.grossSalary) + amountDelta);
          const nextNet = Math.max(0, nextGross - toNum(p.totalDeductions));
          return {
            ...p,
            overtimeHours: nextOtHours,
            overtimeAmount: nextOtAmount,
            overtimeRate: rate,
            grossSalary: nextGross,
            netSalary: nextNet,
          };
        }
      }
      return p;
    }));

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    setAttendanceAuditLogs(prev => [{
      id: `AUD-${Date.now()}`,
      attendanceId: `ATT-${target.id}`,
      employeeId: target.employeeId,
      employeeName: target.employeeName,
      date: target.date,
      fieldChanged: isLockedMonth ? 'Overtime Approved (Backdated Arrear)' : 'Overtime Approved',
      oldValue: `Requested: ${(target as any).requestedOtHours ?? target.otHours} hrs`,
      newValue: `Approved: ${approvedHours} hrs (${activeMultiplier}, ${formatCurrency(newCalculatedAmount)})`,
      reason: remarks || 'HR/CEO Overtime Approval',
      changedBy: reviewedBy,
      timestamp: `${dateStr} ${timeStr}`
    }, ...prev]);

    pushSharedNotification({
      title: 'Overtime Approved',
      message: `Your OT request for ${formatDateDDMMYYYY(target.date)} was approved for ${approvedHours} hrs (${formatCurrency(newCalculatedAmount)}) by ${reviewedBy}.${remarks ? ` Remarks: ${remarks}` : ''}`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance',
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });

    addNotification({
      title: 'OT Request Approved',
      message: `Approved ${approvedHours} hrs OT (${formatCurrency(newCalculatedAmount)}) for ${target.employeeName} on ${formatDateDDMMYYYY(target.date)}.`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance'
    });
  };

  const rejectOtRequest = (id: string, reviewedBy: string, remarks?: string) => {
    const target = overtimeRequests.find(r => r.id === id);
    if (!target) return;
    if (target.isLocked || target.status === 'Paid' || target.payrollStatus === 'Paid') {
      addNotification({
        title: 'Modification Blocked (Payroll Locked)',
        message: 'This overtime record has already been paid or locked in payroll and cannot be rejected.',
        priority: 'Urgent',
        category: 'Payroll'
      });
      return;
    }
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff requests can be rejected only by CEO.',
        priority: 'Important',
        category: 'Attendance'
      });
      return;
    }
    const nowStr = formatDateTimeDDMMYYYY(new Date());

    setOvertimeRequests(prev => prev.map(r => r.id === id ? {
      ...r,
      status: 'Rejected',
      approvedOtHours: 0,
      otAmount: 0,
      reviewedBy,
      reviewedAt: nowStr,
      remarks: remarks || 'Rejected by HR/CEO',
      ...({ reviewRemarks: remarks || 'Rejected by HR/CEO', calculatedAmount: 0 } as any)
    } : r));

    setAttendanceRecords(prev => prev.map(a => {
      if (a.employeeId === target.employeeId && a.date === target.date) {
        return {
          ...a,
          otApprovalStatus: 'Rejected',
          otStatus: 'Rejected'
        } as any;
      }
      return a;
    }));

    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    pushSharedNotification({
      title: 'Overtime Request Rejected',
      message: `Your OT request for ${formatDateDDMMYYYY(target.date)} was rejected by ${reviewedBy}.${remarks ? ` Reason: ${remarks}` : ''}`,
      priority: 'Urgent',
      category: 'Attendance',
      link: 'attendance',
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });

    addNotification({
      title: 'OT Request Rejected',
      message: `OT request for ${target.employeeName} on ${formatDateDDMMYYYY(target.date)} was rejected by ${reviewedBy}.`,
      priority: 'Urgent',
      category: 'Attendance',
      link: 'attendance'
    });
  };

  const editAndApproveOtRequest = (
    id: string,
    approvedHours: number,
    reviewedBy: string,
    remarks?: string,
    multiplier?: OvertimeRequest['multiplier']
  ) => {
    approveOtRequest(id, approvedHours, reviewedBy, remarks, multiplier);
  };

  const deleteOtRequest = (id: string) => {
    const target = overtimeRequests.find(r => r.id === id);
    if (target && (target.isLocked || target.status === 'Paid' || target.payrollStatus === 'Paid')) {
      addNotification({
        title: 'Cannot Delete Paid Overtime',
        message: 'Overtime records that have already been paid or locked in payroll cannot be deleted.',
        priority: 'Urgent',
        category: 'Payroll'
      });
      return;
    }
    setOvertimeRequests(prev => prev.filter(r => r.id !== id));
    addNotification({
      title: 'OT Request Cancelled',
      message: target ? `Overtime request for ${formatDateDDMMYYYY(target.date)} was cancelled.` : 'Overtime request removed.',
      priority: 'Normal',
      category: 'Attendance'
    });
  };

  const addManualOtEntry = (entry: { employeeId: string; date: string; hours: number; hourlyRate: number; multiplier: OvertimeRequest['multiplier']; reason: string; addedBy: string }): { success: boolean; message: string } => {
    const isAuthorized =
      isSystemAdmin(currentUser) ||
      currentUser?.role === 'CEO' ||
      currentUser?.role === 'HR' ||
      (currentUser?.role as string) === 'HR Admin';
    if (!isAuthorized) {
      return { success: false, message: 'Unauthorized: Only HR or CEO can record manual overtime entries.' };
    }

    const emp = employees.find(e => e.id === entry.employeeId || e.employeeId === entry.employeeId);
    if (!emp) return { success: false, message: 'Employee not found.' };
    const canonicalEmpId = emp.employeeId || emp.id;

    const dupCheck = checkDuplicateOtRequest(overtimeRequests, canonicalEmpId, entry.date);
    if (dupCheck.hasDuplicate) {
      return { success: false, message: dupCheck.error || 'Duplicate overtime entry for this employee and date is not allowed.' };
    }

    const otElig = resolveEmployeeOtEligibility(
      emp,
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      entry.date
    );
    if (!otElig.allowed) {
      return {
        success: false,
        message: `Overtime Restricted: ${emp.firstName} ${emp.lastName} (${otElig.resolvedDepartment || emp.department}) is not eligible for overtime (${otElig.reason}). Configure an employee-specific exception or department eligibility first.`
      };
    }

    const fullName = `${emp.firstName} ${emp.lastName}`.trim();
    const currentMonthInfo = getMonthInfo();
    const dateMonthNum = Number(String(entry.date).split('-')[1]) || (currentMonthInfo.monthIndex + 1);
    const dateYearNum = Number(String(entry.date).split('-')[0]) || currentMonthInfo.year;
    const isLockedMonth = isDateInLockedPayrollMonth(canonicalEmpId, entry.date);

    const manualOtMins = Math.max(0, Math.round(entry.hours * 60));
    const calcMeta = calculateEnterpriseOvertimeRateAndAmount({
      employee: emp,
      approvedOtHours: entry.hours,
      approvedOtMinutes: manualOtMins,
      month: dateMonthNum,
      year: dateYearNum,
      payrollConfig: payrollSettingsConfig,
      overtimePolicy,
      departmentOtPolicies,
      employeeOtPolicies,
      rateType: (entry.multiplier || '1x Salary') as OvertimeRequest['rateType'],
      fixedHourlyRate: entry.hourlyRate > 0 ? entry.hourlyRate : undefined,
      dateStr: entry.date,
    });

    const calculatedAmount = calcMeta.overtimeAmount;
    const effectiveRate = calcMeta.hourlyRate;

    const newReq: OvertimeRequest = {
      id: `OTR-${Date.now().toString().slice(-4)}`,
      employeeId: canonicalEmpId,
      employeeName: fullName,
      department: otElig.resolvedDepartment || emp.department,
      date: entry.date,
      shiftName: 'Standard Shift',
      shiftEndTime: '06:00 PM',
      actualCheckOut: 'Manual Addition',
      otHours: entry.hours,
      otMinutes: manualOtMins,
      approvedOtHours: entry.hours,
      approvedOtMinutes: manualOtMins,
      rateType: (entry.multiplier || '1x Salary') as OvertimeRequest['rateType'],
      hourlyRate: effectiveRate,
      otAmount: calculatedAmount,
      reason: entry.reason,
      status: 'Approved',
      source: 'Manual Request',
      submittedAt: formatDateTimeDDMMYYYY(new Date()),
      reviewedBy: entry.addedBy,
      reviewedAt: formatDateTimeDDMMYYYY(new Date()),
      remarks: `Directly credited by ${entry.addedBy}`,
      eligibilitySource: otElig.eligibilitySource,
      wageBaseUsed: calcMeta.wageBaseMode,
      divisorUsed: calcMeta.divisorUsed,
      dailyPaidHoursUsed: calcMeta.dailyPaidHours,
      calendarDaysInMonth: calcMeta.calendarDaysInMonth,
      payrollStatus: 'Pending',
      isBackdatedArrear: isLockedMonth,
      targetPayrollMonth: isLockedMonth ? currentMonthInfo.monthLong : undefined,
      targetPayrollYear: isLockedMonth ? currentMonthInfo.year : undefined,
      ...({
        shiftEnd: '06:00 PM',
        potentialOtHours: entry.hours,
        requestedOtHours: entry.hours,
        workDescription: `Manual OT added by ${entry.addedBy}`,
        multiplier: entry.multiplier || '1x Salary',
        calculatedAmount,
        reviewRemarks: `Directly credited by ${entry.addedBy}`
      } as any)
    };

    setOvertimeRequests(prev => [newReq, ...prev]);

    // Sync to attendance
    setAttendanceRecords(prev => {
      const idx = prev.findIndex(a => a.employeeId === canonicalEmpId && a.date === entry.date);
      if (idx !== -1) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          overtimeHours: entry.hours,
          otApprovalStatus: 'Approved',
          otApprovedBy: entry.addedBy,
          otHours: entry.hours,
          approvedOtHours: entry.hours,
          otStatus: 'Approved'
        } as any;
        return copy;
      }
      return prev;
    });

    // Update open payroll record
    setPayrollRecords(prev => prev.map(p => {
      if (p.employeeId === canonicalEmpId && !p.isLocked && p.status !== 'Paid') {
        const targetMonthMatch = isLockedMonth
          ? (p.month === currentMonthInfo.monthLong && Number(p.year) === currentMonthInfo.year)
          : (resolveMonthNumber(p.month) === dateMonthNum && Number(p.year) === dateYearNum);
        if (targetMonthMatch) {
          const nextOtHours = Math.round(((p.overtimeHours || 0) + entry.hours) * 100) / 100;
          const nextOtAmount = Math.round((p.overtimeAmount || 0) + calculatedAmount);
          const nextGross = Math.round(toNum(p.grossSalary) + calculatedAmount);
          const nextNet = Math.max(0, nextGross - toNum(p.totalDeductions));
          return {
            ...p,
            overtimeHours: nextOtHours,
            overtimeAmount: nextOtAmount,
            overtimeRate: effectiveRate,
            grossSalary: nextGross,
            netSalary: nextNet,
          };
        }
      }
      return p;
    }));

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    setAttendanceAuditLogs(prev => [{
      id: `AUD-${Date.now()}`,
      attendanceId: `ATT-${canonicalEmpId}-${entry.date}`,
      employeeId: canonicalEmpId,
      employeeName: fullName,
      date: entry.date,
      fieldChanged: isLockedMonth ? 'Manual Overtime Added (Backdated Arrear)' : 'Manual Overtime Added',
      oldValue: '0 hrs',
      newValue: `${entry.hours} hrs @ ${formatCurrency(effectiveRate)}/hr (${entry.multiplier}) = ${formatCurrency(calculatedAmount)}`,
      reason: entry.reason,
      changedBy: entry.addedBy,
      timestamp: `${dateStr} ${timeStr}`
    }, ...prev]);

    addNotification({
      title: 'Manual Overtime Added',
      message: `Credited ${entry.hours} hrs OT (${formatCurrency(calculatedAmount)}) to ${fullName} on ${formatDateDDMMYYYY(entry.date)}.`,
      priority: 'Normal',
      category: 'Attendance'
    });

    return { success: true, message: 'Overtime hours successfully added and synced with payroll.' };
  };

  const identifyAttendanceOvertime = (): { addedCount: number; restrictedCount: number; message: string } => {
    const lockedMonthsMap = new Map<string, { month: string | number; year: number }>();
    payrollRecords.forEach(p => {
      if (p.status === 'Paid' || p.isLocked) {
        const key = `${resolveMonthNumber(p.month)}-${p.year}`;
        lockedMonthsMap.set(key, { month: p.month, year: Number(p.year) });
      }
    });

    const currentMonthInfo = getMonthInfo();
    const result = identifyEligibleOvertimeFromAttendance({
      attendanceRecords,
      employees,
      shifts,
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      payrollConfig: payrollSettingsConfig,
      existingOtRequests: overtimeRequests,
      lockedPayrollMonths: Array.from(lockedMonthsMap.values()),
      currentOpenPayrollMonth: { month: currentMonthInfo.monthLong, year: currentMonthInfo.year },
    });

    if (result.newRequests.length > 0) {
      const enriched = result.newRequests.map(r => ({
        ...r,
        ...({
          shiftEnd: r.shiftEndTime,
          potentialOtHours: r.otHours,
          requestedOtHours: r.otHours,
          workDescription: r.reason,
          multiplier: r.rateType,
          calculatedAmount: r.otAmount,
        } as any)
      }));
      setOvertimeRequests(prev => [...enriched, ...prev]);
    }

    const msg = result.newRequests.length > 0
      ? `Identified ${result.newRequests.length} eligible OT record(s) from attendance for approval (${result.restrictedItems.length} restricted by department policy).`
      : `No new eligible overtime records found (${result.restrictedItems.length} restricted by department policy, ${result.skippedDuplicates} already queued).`;

    addNotification({
      title: 'Attendance Overtime Scan Complete',
      message: msg,
      priority: 'Normal',
      category: 'Attendance'
    });

    return {
      addedCount: result.newRequests.length,
      restrictedCount: result.restrictedItems.length,
      message: msg,
    };
  };

  const addManualAttendanceRecord = (entry: {
    employeeId: string;
    date: string;
    status: AttendanceRecord['status'];
    checkIn?: string | null;
    checkOut?: string | null;
    breakDurationMinutes?: number;
    workingHours?: number;
    halfDayType?: 'First Half' | 'Second Half';
    otHours?: number;
    reason: string;
    addedBy: string;
    skipRemoteSync?: boolean;
    persistedRecordId?: string;
  }): { success: boolean; message: string } => {
    if (!entry.employeeId) {
      return { success: false, message: 'Please select an employee.' };
    }
    if (!entry.date) {
      return { success: false, message: 'Please specify the date.' };
    }
    if (!entry.reason || !entry.reason.trim()) {
      return { success: false, message: 'Reason / authorization is mandatory.' };
    }

    const emp = employees.find(e => e.id === entry.employeeId || e.employeeId === entry.employeeId);
    if (!emp) {
      return { success: false, message: 'Employee not found.' };
    }
    const fullName = `${emp.firstName} ${emp.lastName}`.trim();
    const canonicalEmployeeId = emp.employeeId || emp.id;
    const breakMins = entry.breakDurationMinutes ?? 0;
    const manualOtElig = resolveEmployeeOtEligibility(
      emp,
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      entry.date
    );
    let manualSession: ReturnType<typeof resolveOvernightAttendanceSession> | null = null;
    if (entry.checkIn && entry.checkOut) {
      manualSession = resolveOvernightAttendanceSession({
        attendanceDate: entry.date,
        checkIn: entry.checkIn,
        checkOut: entry.checkOut,
        unpaidBreakMinutes: breakMins,
        deductBreakAlways: breakMins > 0,
        otThresholdHours: manualOtElig.paidWorkingMinutes / 60,
        otEligibleAfterMinutes: manualOtElig.otEligibleAfterMinutes,
        roundToNearest30Minutes: manualOtElig.roundOtToNearest30Mins,
        otEligible: manualOtElig.isEligible,
      });
      if (!manualSession.isValid && manualSession.errorCode === 'INVALID_REVERSED_TIMESTAMPS') {
        return {
          success: false,
          message: manualSession.errorMessage || 'Check-out time cannot be earlier than check-in time.',
        };
      }
    }

    // Calculate working hours if not explicitly passed or if 0 due to missed check-out on a Present day
    let computedHours = entry.workingHours;
    if (computedHours === undefined || (computedHours === 0 && entry.status === 'Present' && (!entry.checkOut || !entry.checkIn))) {
      if (entry.status === 'Absent' || entry.status === 'Holiday' || entry.status === 'Week Off') {
        computedHours = 0;
      } else if (entry.status === 'Half Day') {
        computedHours = 4.0;
      } else if (entry.status === 'On Leave' || (entry.status as string) === 'Leave') {
        computedHours = 0;
      } else if (entry.checkIn && entry.checkOut) {
        computedHours = manualSession && manualSession.isValid ? manualSession.workingHours : 0;
      } else {
        computedHours = entry.status === 'Present' && !entry.checkIn && !entry.checkOut ? 8.0 : 0;
      }
    } else if (manualSession && manualSession.isValid && (!computedHours || computedHours < 0)) {
      computedHours = manualSession.workingHours;
    }

    const isNonWorking = entry.status === 'Absent' || entry.status === 'Holiday' || entry.status === 'Week Off';
    const cleanCheckIn = isNonWorking ? null : (entry.checkIn || null);
    const cleanCheckOut = isNonWorking ? null : (entry.checkOut || null);
    const otHrs = entry.otHours !== undefined && entry.otHours > 0
      ? entry.otHours
      : (manualSession && manualSession.isValid ? manualSession.otHours : 0);

    // Resolve employee shift & punctuality
    let matchedShift = resolveEmployeeAssignedShift(emp, shifts);
    if (!matchedShift && shifts.length > 0) {
      matchedShift = shifts[0];
    }

    const shiftRangeMatch = (emp?.workShift || '').match(/\(([^)]+)\)/)?.[1]?.trim();
    let shiftStartTime = matchedShift?.startTime;
    if (shiftRangeMatch) {
      const parts = shiftRangeMatch.split('-').map(p => p.trim());
      if (parts[0]) shiftStartTime = parts[0];
    }
    if (!shiftStartTime) {
      shiftStartTime = matchedShift?.startTime || '09:00 AM';
    }

    const effectiveLatePolicy = resolveEffectiveLatePolicy(emp, masterAttendancePolicies || [], matchedShift?.id, matchedShift?.shiftName).policy;
    const effectiveGraceMins = (
      effectiveLatePolicy?.graceTimeMinutes ??
      effectiveLatePolicy?.gracePeriodMinutes ??
      (matchedShift as any)?.gracePeriodMinutes ??
      (matchedShift as any)?.gracePeriodMins ??
      (attendanceConfig?.lateGraceMinutes ?? 40)
    );

    let finalStatus = entry.status;
    // If both Check-In and Check-Out are provided while status was Missing Punch, regularize to Present
    if (
      finalStatus === 'Missing Punch' &&
      cleanCheckIn &&
      cleanCheckIn !== '--:--' &&
      cleanCheckOut &&
      cleanCheckOut !== '--:--'
    ) {
      finalStatus = 'Present';
    }
    let finalLateStatus: AttendanceRecord['lateStatus'] = 'On Time';
    let finalLateMinutes = 0;

    if (isNonWorking || entry.status === 'Half Day' || (entry.status as string) === 'On Leave' || (entry.status as string) === 'Leave') {
      finalLateStatus = 'N/A';
      finalLateMinutes = 0;
    } else if (cleanCheckIn) {
      const inMins = parseTimeToMinutes(cleanCheckIn);
      const startMins = parseTimeToMinutes(shiftStartTime) ?? 9 * 60;
      if (inMins !== null) {
        if (inMins > (startMins + effectiveGraceMins)) {
          // Check-in is after shift start + grace period
          if (entry.status === 'Present') {
            // HR or CEO explicitly authorized / regularized as Present
            finalStatus = 'Present';
            finalLateStatus = 'On Time';
            finalLateMinutes = 0;
          } else {
            finalLateMinutes = inMins - startMins;
            finalLateStatus = finalLateMinutes <= 30 ? 'Late (<30m)' : 'Severely Late';
            finalStatus = 'Late';
          }
        } else {
          // On Time / within grace period!
          finalLateMinutes = 0;
          finalLateStatus = 'On Time';
          // Even if entry.status was passed as 'Late' (from an existing late punch),
          // changing check-in to an on-time or grace period time MUST update status to 'Present'!
          if (finalStatus === 'Late' || finalStatus === 'Present') {
            finalStatus = 'Present';
          }
        }
      }
    } else {
      // No check-in punch: a Present/Late entry with a missed check-in is NOT present.
      // Both punches missed → Absent; only check-in missed (check-out exists) → Missing Punch (needs regularization).
      if (entry.status === 'Present' || entry.status === 'Late') {
        finalStatus = cleanCheckOut ? 'Missing Punch' : 'Absent';
        computedHours = 0;
      }
      finalLateStatus = 'N/A';
      finalLateMinutes = 0;
    }

    // Explicit HR/CEO manual attendance selection is authoritative:
    // never silently revert a manually chosen 'Present' status back to 'Half Day' based on short worked hours.

    // Synchronously look up existing record before React state updater runs asynchronously
    const existingRecord = attendanceRecords.find(a =>
      (a.employeeId === emp.id || a.employeeId === emp.employeeId || a.employeeId === entry.employeeId) &&
      (a.date === entry.date || a.shiftDate === entry.date)
    );
    const persistedAttendanceId = entry.persistedRecordId || existingRecord?.id;
    const reasonLower = (entry.reason || '').toLowerCase();
    const resolvedMethod: AttendanceRecord['method'] =
      finalStatus === 'Holiday' || finalStatus === 'Week Off'
        ? ('Holiday' as any)
        : reasonLower.includes('field visit')
          ? 'Field Visit'
          : reasonLower.includes('unpaid leave')
            ? ('Unpaid Leave' as any)
            : 'Manual Punch';

    const committedRecord: AttendanceRecord = {
      id: persistedAttendanceId || `ATT-${Date.now()}`,
      employeeId: canonicalEmployeeId,
      employeeName: fullName,
      department: emp.department,
      date: entry.date,
      shiftDate: entry.date,
      status: finalStatus,
      lateStatus: finalLateStatus,
      lateDurationMinutes: finalLateMinutes,
      checkIn: cleanCheckIn,
      checkOut: cleanCheckOut,
      workingHours: computedHours || 0,
      breakDurationMinutes: breakMins,
      halfDayType: entry.halfDayType,
      shiftName: matchedShift?.shiftName || emp.workShift || shifts[0]?.shiftName || 'Shift 1 (09:00 AM - 06:00 PM)',
      method: resolvedMethod,
      otHours: otHrs,
      approvedOtHours: otHrs,
      otStatus: otHrs > 0 ? 'Approved' : 'Pending',
      reason: `Manual Attendance (HR/CEO): ${entry.reason}`
    };

    const compKey = `${String(canonicalEmployeeId || '').trim().toLowerCase()}_${entry.date}`;
    recentServerPunchesRef.current.set(compKey, { record: committedRecord, committedAt: Date.now() });
    if (committedRecord.id && committedRecord.id.length === 36) {
      recentServerPunchesRef.current.set(committedRecord.id, { record: committedRecord, committedAt: Date.now() });
    }

    setAttendanceRecords(prev => {
      const targetNormDate = normalizeToYYYYMMDD(entry.date) || entry.date;
      const empIdLower = String(emp.id || '').toLowerCase().trim();
      const empCodeLower = String(emp.employeeId || '').toLowerCase().trim();
      const entryEmpLower = String(entry.employeeId || '').toLowerCase().trim();

      const matchesSameEmpAndDate = (a: AttendanceRecord) => {
        const aEmp = String(a.employeeId || '').toLowerCase().trim();
        const aDate = normalizeToYYYYMMDD(a.date || a.shiftDate) || a.date || a.shiftDate;
        const sameEmp = Boolean(
          aEmp &&
          ((empIdLower && aEmp === empIdLower) ||
            (empCodeLower && aEmp === empCodeLower) ||
            (entryEmpLower && aEmp === entryEmpLower))
        );
        return sameEmp && aDate === targetNormDate;
      };

      const existingMatch = prev.find(matchesSameEmpAndDate);
      const withoutDuplicates = prev.filter(a => !matchesSameEmpAndDate(a));
      if (existingMatch) {
        const updated: AttendanceRecord = {
          ...existingMatch,
          ...committedRecord,
          id: entry.persistedRecordId || existingMatch.id,
          department: emp.department || existingMatch.department,
          approvedOtHours: otHrs > 0 ? otHrs : existingMatch.approvedOtHours,
          otStatus: otHrs > 0 ? 'Approved' : existingMatch.otStatus,
        };
        if (updated.id) {
          recentServerPunchesRef.current.set(updated.id, { record: updated, committedAt: Date.now() });
        }
        recentServerPunchesRef.current.set(compKey, { record: updated, committedAt: Date.now() });
        return [updated, ...withoutDuplicates];
      } else {
        return [committedRecord, ...withoutDuplicates];
      }
    });

    syncFaceLogsAndEpochWithAttendance(
      canonicalEmployeeId,
      fullName,
      entry.date,
      cleanCheckIn,
      cleanCheckOut
    );

    if (!entry.skipRemoteSync) {
      const employeeDbId = emp.id;
      const checkInIso =
        (cleanCheckIn && manualSession?.checkInIso) ||
        (cleanCheckIn ? localDateTimeToIso(entry.date, cleanCheckIn) : null);
      const checkOutIso =
        (cleanCheckOut && manualSession?.checkOutIso) ||
        (cleanCheckOut ? localDateTimeToIso(entry.date, cleanCheckOut) : null);

      if (persistedAttendanceId && persistedAttendanceId.length === 36) {
        supabaseDirect.updateAttendanceRecord(persistedAttendanceId, {
          check_in: checkInIso,
          check_out: checkOutIso,
          working_hours: computedHours || 0,
          calculated_ot_hours: otHrs || 0,
          status: finalStatus,
          late_status: finalLateStatus,
          method: resolvedMethod,
        });
      } else {
        supabaseDirect.upsertAttendanceRecord({
          employee_id: employeeDbId,
          date: entry.date,
          check_in: checkInIso,
          check_out: checkOutIso,
          working_hours: computedHours || 0,
          status: finalStatus,
          late_status: finalLateStatus,
          method: resolvedMethod,
          shift_date: entry.date,
        }).then(res => {
          if (res.data?.id) {
            const persistedRec = { ...committedRecord, id: res.data.id };
            recentServerPunchesRef.current.set(res.data.id, { record: persistedRec, committedAt: Date.now() });
            recentServerPunchesRef.current.set(compKey, { record: persistedRec, committedAt: Date.now() });
            setAttendanceRecords(curr => curr.map(r =>
              (r.employeeId === canonicalEmployeeId || r.employeeId === emp.id || r.employeeId === entry.employeeId) && (r.date === entry.date || r.shiftDate === entry.date)
                ? { ...r, id: res.data.id }
                : r
            ));
          }
        });
      }
    }

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    setAttendanceAuditLogs(prev => [{
      id: `AUD-${Date.now()}`,
      attendanceId: existingRecord ? existingRecord.id : `ATT-${entry.employeeId}-${entry.date}`,
      employeeId: entry.employeeId,
      employeeName: fullName,
      date: entry.date,
      fieldChanged: existingRecord ? `Manual Attendance Override (${existingRecord.status} -> ${entry.status})` : 'Manual Attendance Entry Created',
      oldValue: existingRecord ? `Status: ${existingRecord.status}, In: ${existingRecord.checkIn || 'None'}, Out: ${existingRecord.checkOut || 'None'}` : 'No Previous Record',
      newValue: `Status: ${entry.status}, In: ${cleanCheckIn || 'None'}, Out: ${cleanCheckOut || 'None'}, Hours: ${computedHours}`,
      reason: entry.reason,
      changedBy: entry.addedBy,
      timestamp: `${dateStr} ${timeStr}`
    }, ...prev]);

    // Automatically recalculate matching unpaid/unlocked payroll record for this employee & month immediately
    // whenever attendance is modified via Manual Attendance Entry or Muster Roll (no manual Recalculate button needed!)
    const [entryYearStr, entryMonthStr] = String(entry.date || '').split('-');
    const entryYear = Number(entryYearStr);
    const entryMonth = Number(entryMonthStr);
    const entryEmpCodes = new Set(
      [canonicalEmployeeId, emp.employeeId, emp.id, entry.employeeId]
        .map(v => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const targetNormDateForPayroll = normalizeToYYYYMMDD(entry.date) || entry.date;
    const nextAttendanceSnapshot: AttendanceRecord[] = [
      committedRecord,
      ...attendanceRecords.filter(a => {
        const aEmp = String(a.employeeId || '').trim().toLowerCase();
        const aDate = normalizeToYYYYMMDD(a.date || a.shiftDate) || a.date || a.shiftDate;
        return !(entryEmpCodes.has(aEmp) && aDate === targetNormDateForPayroll);
      }),
    ];

    setPayrollRecords(prev => {
      let didRecalculate = false;
      const updatedRecords = prev.map(p => {
        const pEmp = String(p.employeeId || '').trim().toLowerCase();
        if (
          entryEmpCodes.has(pEmp) &&
          Number(p.year) === entryYear &&
          resolveMonthNumber(p.month) === entryMonth &&
          p.status !== 'Paid' &&
          p.status !== 'Sent to Accounts' &&
          !p.isLocked
        ) {
          const activeAttPolicy = masterAttendancePolicies.find(ap => ap.status === 'Active');
          const isEmpProvisional =
            (emp.employmentType as string) === 'Provisional' ||
            (emp.employmentType as string) === 'Probation' ||
            (emp as any).status === 'Probation';
          const empLeavePolicy =
            masterLeavePolicies.find(lp => {
              if (lp.status !== 'Active') return false;
              if (isEmpProvisional) {
                return (
                  lp.applicableEmploymentType === 'Provisional' ||
                  lp.id === 'LP-MASTER-PROVISIONAL' ||
                  lp.policyName.toLowerCase().includes('provisional') ||
                  lp.policyName.toLowerCase().includes('probation')
                );
              }
              return (
                lp.applicableEmploymentType === 'Confirmed' ||
                lp.id === 'LP-MASTER-CONFIRMED' ||
                (!lp.policyName.toLowerCase().includes('provisional') &&
                  !lp.policyName.toLowerCase().includes('probation'))
              );
            }) || masterLeavePolicies.find(lp => lp.status === 'Active');
          const resolvedAttPolicy =
            resolveEffectiveLatePolicy(emp, masterAttendancePolicies).policy || activeAttPolicy;

          const calc = calculateEmployeePayroll(
            emp,
            nextAttendanceSnapshot,
            leaveRequests,
            loanRecords,
            employeeRewardRecords,
            resolvedAttPolicy,
            empLeavePolicy,
            payrollSettingsConfig,
            p.month,
            entryYear,
            shifts,
            {
              overtimeRequests,
              departmentOtPolicies,
              employeeOtPolicies,
              overtimePolicy,
              holidays: holidayPolicies,
              weeklySchedules,
              sandwichPolicies,
              statutorySettingsHistory,
              priorPayrollRecords: payrollRecords,
              includePaidRequests: true,
            }
          );

          didRecalculate = true;
          const refreshed: PayrollRecord = {
            ...p,
            basicSalary: calc.basicSalary,
            allowances: calc.allowances,
            da: calc.da,
            conveyance: calc.conveyance,
            hra: calc.hra,
            withPf: calc.withPf,
            wages: calc.wages,
            fullMonthWages: calc.fullMonthWages,
            statutorySnapshot: calc.statutorySnapshot,
            bonus: calc.bonus,
            attendanceBonus: calc.attendanceBonus || 0,
            rewardEarnings: calc.rewardEarnings,
            overtimeHours: calc.overtimeHours,
            overtimeAmount: calc.overtimeAmount,
            overtimeRate: calc.overtimeRate,
            calendarDays: calc.calendarDays,
            calendarDaysInMonth: calc.calendarDaysInMonth,
            eligibleDays: calc.eligibleDays,
            salaryDivisorUsed: calc.salaryDivisorUsed,
            salaryDivisorMode: calc.salaryDivisorMode,
            grossSalary: calc.grossSalary,
            taxDeduction: calc.statutoryDeductions,
            leaveDeduction: calc.unpaidLeaveDeduction,
            advanceDeduction: calc.advanceDeduction,
            lateAttendanceDeduction: calc.lateAttendanceDeduction,
            epfDeduction: calc.epfDeduction,
            esiDeduction: calc.esiDeduction,
            professionalTax: calc.professionalTax,
            workingDays: calc.workingDays,
            scheduledWorkingDays: calc.scheduledWorkingDays,
            presentDays: calc.presentDays,
            paidWeekOffDays: calc.paidWeekOffDays,
            paidHolidayDays: calc.paidHolidayDays,
            overlappingHolidayDays: calc.overlappingHolidayDays,
            paidLeaveDays: calc.paidLeaveDays,
            lopDays: calc.lopDays,
            paidDays: calc.paidDays,
            totalPaidDays: calc.totalPaidDays,
            pendingAttendanceDays: calc.pendingAttendanceDays,
            paidLeaves: calc.paidLeaves,
            unpaidLeaves: calc.unpaidLeaves,
            totalDeductions: calc.totalDeductions,
            earningsBreakdown: calc.earningsBreakdown,
            deductionsBreakdown: calc.deductionsBreakdown,
            netSalary: calc.netSalary,
            internalDetails: {
              lateDetails: calc.lateDetails,
              leaveDetails: calc.leaveDetails,
              statutoryDetails: calc.statutoryDetails,
              rewardDetails: calc.rewardDetails,
            },
            needsRecalculation: false,
          } as any;

          const monthPad = String(entryMonth).padStart(2, '0');
          supabaseDirect.insertPayrollRecord({
            employee_id: emp.id || emp.employeeId,
            payroll_month: `${entryYear}-${monthPad}-01`,
            basic_salary: refreshed.basicSalary,
            allowances: refreshed.allowances,
            bonus: refreshed.bonus,
            tax_deduction: refreshed.taxDeduction,
            leave_deduction: refreshed.leaveDeduction,
            working_days: refreshed.workingDays,
            present_days: refreshed.presentDays,
            paid_leaves: refreshed.paidLeaves,
            unpaid_leaves: refreshed.unpaidLeaves,
            late_count: Number((refreshed as any).lateDetails?.lateCount ?? (refreshed as any).lateCount ?? 0),
            late_attendance_deduction: Number((refreshed as any).lateAttendanceDeduction ?? (refreshed as any).lateDetails?.deductionAmount ?? 0),
            late_policy_details: (refreshed as any).latePolicyDetails ?? (refreshed as any).lateDetails?.ruleApplied ?? null,
            overtime_hours: Number((refreshed as any).overtimeHours ?? 0),
            overtime_rate: Number((refreshed as any).overtimeRate ?? 0),
            ot_variable_amount: Number((refreshed as any).overtimeAmount ?? (refreshed as any).otVariableAmount ?? 0),
            net_salary: refreshed.netSalary,
            status: refreshed.status,
          }).catch(() => { });

          return refreshed;
        }
        return p;
      });

      if (didRecalculate) {
        supabaseDirect.saveCompanySetting('payroll_records_data', updatedRecords).catch(() => { });
      }
      return updatedRecords;
    });

    addNotification({
      title: 'Manual Attendance Recorded',
      message: `Manual attendance for ${fullName} on ${formatDateDDMMYYYY(entry.date)} recorded by ${entry.addedBy}.`,
      priority: 'Normal',
      category: 'Attendance'
    });

    return { success: true, message: `Attendance for ${fullName} on ${formatDateDDMMYYYY(entry.date)} successfully recorded!` };
  };

  const normalizeOtAllowedValue = (value: unknown, fallback = true): boolean => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (['no', 'false', '0', 'off', 'disabled'].includes(normalized)) return false;
      if (['yes', 'true', '1', 'on', 'enabled'].includes(normalized)) return true;
    }
    return fallback;
  };

  const normalizeDepartmentOtPolicy = (policy: DepartmentOtPolicy): DepartmentOtPolicy => {
    const { otHourlyRate: _legacyRate, wageBase: _legacyWageBase, divisorMode: _legacyDivisor, ...rest } = policy as any;
    return {
      ...rest,
      otAllowed: normalizeOtAllowedValue((policy as any).otAllowed, isDefaultOtEligibleDepartment(policy.department)),
    };
  };

  const updateDepartmentOtPolicy = (idOrDeptName: string, policy: Partial<DepartmentOtPolicy>) => {
    setDepartmentOtPolicies(prev => {
      const nextDepartment = (policy.department || idOrDeptName).trim();
      const defaultAllowed = isDefaultOtEligibleDepartment(nextDepartment);
      const normalizedPolicy: Partial<DepartmentOtPolicy> = {
        ...policy,
        ...(Object.prototype.hasOwnProperty.call(policy, 'otAllowed')
          ? { otAllowed: normalizeOtAllowedValue((policy as any).otAllowed, defaultAllowed) }
          : {})
      };
      const normalizedKey = idOrDeptName.trim().toLowerCase();
      const normalizedDepartment = nextDepartment.toLowerCase();
      const stableId = idOrDeptName.startsWith('DOT-')
        ? idOrDeptName
        : `DOT-${nextDepartment.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now()}`;

      const idx = prev.findIndex(p => {
        const normalizedPolicyId = p.id.trim().toLowerCase();
        const normalizedPolicyDept = p.department.trim().toLowerCase();
        return (
          normalizedPolicyId === normalizedKey ||
          normalizedPolicyId === `dot-${normalizedKey}` ||
          normalizedPolicyDept === normalizedKey ||
          normalizedPolicyDept === normalizedDepartment
        );
      });
      let nextList: DepartmentOtPolicy[];
      if (idx >= 0) {
        nextList = prev.map((p, i) => i === idx ? normalizeDepartmentOtPolicy({ ...p, ...normalizedPolicy }) : p);
      } else {
        const newPolicy: DepartmentOtPolicy = normalizeDepartmentOtPolicy({
          id: stableId,
          department: nextDepartment,
          otAllowed: normalizeOtAllowedValue((normalizedPolicy as any).otAllowed, defaultAllowed),
          policyId: 'OTP-001',
          maxOtHoursDaily: normalizedPolicy.maxOtHoursDaily ?? 4.0,
          maxOtHoursMonthly: normalizedPolicy.maxOtHoursMonthly ?? 60,
          minOtDurationMinutes: normalizedPolicy.minOtDurationMinutes ?? 30,
          approvalRequired: normalizedPolicy.approvalRequired ?? true,
          calculationMethod: normalizedPolicy.calculationMethod ?? 'Shift End Based',
          standardShiftHours: normalizedPolicy.standardShiftHours ?? 9,
          ...normalizedPolicy
        });
        nextList = [...prev, newPolicy];
      }
      try {
        localStorage.setItem('vrm_hrms_department_ot_policies_persistent', JSON.stringify(nextList));
      } catch { }
      supabaseDirect.saveCompanySetting('department_ot_policies_data', nextList).catch(() => { });
      return nextList;
    });
  };

  const updateEmployeeOtPolicy = (id: string, policy: Partial<EmployeeOtPolicy>) => {
    setEmployeeOtPolicies(prev => {
      const cleanId = (id || policy.employeeId || '').trim();
      const idx = prev.findIndex(p => p.id === cleanId || p.employeeId === cleanId || (policy.employeeId && p.employeeId === policy.employeeId));
      let next: EmployeeOtPolicy[];
      if (idx >= 0) {
        next = prev.map((p, i) => i === idx ? { ...p, ...policy } : p);
      } else {
        const emp = employees.find(e => e.employeeId === cleanId || e.id === cleanId || e.employeeId === policy.employeeId);
        const empId = policy.employeeId || emp?.employeeId || cleanId;
        const exc = policy.individualOtException || policy.individualException || 'Default to Department';
        const deptDefault = policy.departmentDefaultOt ?? isDefaultOtEligibleDepartment(policy.department || emp?.department);
        const newEntry: EmployeeOtPolicy = {
          id: cleanId.startsWith('EOP-') ? cleanId : `EOP-${empId}`,
          employeeId: empId,
          employeeName: policy.employeeName || (emp ? `${emp.firstName} ${emp.lastName}`.trim() : empId),
          department: policy.department || emp?.department || 'General',
          otAllowed: policy.otAllowed ?? (exc === 'Allow OT' ? true : exc === 'Block OT' ? false : deptDefault),
          maxOtDaily: policy.maxOtDaily ?? policy.customDailyMaxOt ?? 4,
          maxOtMonthly: policy.maxOtMonthly ?? policy.customMonthlyMaxOt ?? 60,
          approvalRequired: policy.approvalRequired ?? true,
          individualException: exc,
          departmentDefaultOt: deptDefault,
          individualOtException: exc,
          statutoryEntitlement: policy.statutoryEntitlement ?? false,
          customDailyMaxOt: policy.customDailyMaxOt,
          customMonthlyMaxOt: policy.customMonthlyMaxOt,
          customHourlyRate: policy.customHourlyRate,
          customWageBase: policy.customWageBase,
          customMultiplier: policy.customMultiplier,
          effectiveFrom: policy.effectiveFrom,
          effectiveTo: policy.effectiveTo,
          notes: policy.notes,
        };
        next = [...prev, newEntry];
      }
      try {
        localStorage.setItem('vrm_hrms_employee_ot_policies_persistent', JSON.stringify(next));
      } catch { }
      supabaseDirect.saveCompanySetting('employee_ot_policies_data', next).catch(() => { });
      return next;
    });

    if (policy.statutoryEntitlement !== undefined) {
      const targetEmpId = policy.employeeId || id;
      setEmployees(prev => prev.map(e => (e.employeeId === targetEmpId || e.id === targetEmpId) ? { ...e, statutoryOtEntitled: policy.statutoryEntitlement } : e));
    }
  };

  const updateAttendanceGlobalSettings = (settings: Partial<AttendanceGlobalSettings>) => {
    setAttendanceGlobalSettings(prev => ({ ...prev, ...settings }));
  };

  const [faceLogs, setFaceLogs] = useState<FaceLog[]>(() => {
    try {
      if (typeof window !== 'undefined') {
        const cid = authService.getActiveCompanyId();
        const cached =
          localStorage.getItem(`vrm_hrms_face_logs_${cid}`) ||
          (cid === 'company-a' ? localStorage.getItem('vrm_hrms_face_logs') : null);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      }
    } catch { }
    return INITIAL_FACE_LOGS;
  });

  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>(() => {
    try {
      const cid = authService.getActiveCompanyId();
      const saved =
        localStorage.getItem(`vrm_hrms_leave_requests_persistent_${cid}`) ||
        (cid === 'company-a' ? localStorage.getItem('vrm_hrms_leave_requests_persistent') : null);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return [];
  });
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [leavePolicies, setLeavePolicies] = useState<LeavePolicyItem[]>(INITIAL_LEAVE_POLICIES);
  const [holidayPolicies, setHolidayPolicies] = useState<HolidayItem[]>([]);
  const [attendancePolicies, setAttendancePolicies] = useState<AttendancePolicyItem[]>(INITIAL_ATTENDANCE_POLICIES);
  const [weeklySchedules, setWeeklySchedules] = useState<WeeklyScheduleItem[]>(INITIAL_WEEKLY_SCHEDULES);
  const [attendanceConfig, setAttendanceConfig] = useState<GlobalAttendanceConfig>(INITIAL_GLOBAL_ATTENDANCE_CONFIG);
  const [policyDocuments, setPolicyDocuments] = useState<PolicyDocumentItem[]>(INITIAL_POLICY_DOCUMENTS);
  const [businessSettings, setBusinessSettings] = useState<BusinessProfileSettings>(INITIAL_BUSINESS_SETTINGS);
  const [shiftRequests, setShiftRequests] = useState<ShiftRequest[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_shift_requests_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return [];
  });
  const [tasks, setTasks] = useState<TaskItem[]>([]);

  // Ensure tasks always have normalized array fields (e.g. tasks created from mobile app or older rows).
  const sanitizeSelfAssignedTask = (task: TaskItemEnhanced): TaskItemEnhanced => {
    const safeAssignees = Array.isArray(task?.assignees) ? task.assignees : [];
    const safeUpdates = Array.isArray(task?.updates) ? task.updates : [];
    const safeDailyReports = Array.isArray(task?.dailyReports) ? task.dailyReports : [];
    const safeComments = Array.isArray(task?.comments) ? task.comments : [];
    const safeAttachments = Array.isArray(task?.attachments) ? task.attachments : [];
    const safeLinks = Array.isArray(task?.links) ? task.links : [];
    const safeTimeline = Array.isArray(task?.timeline) ? task.timeline : [];
    const safeAuditLogs = Array.isArray(task?.auditLogs) ? task.auditLogs : [];

    const { overallStatus, overallProgress } = computeTaskOverallStatusAndProgress(
      safeAssignees,
      task?.overallStatus,
      task?.dueDate
    );

    const normalizedBase: TaskItemEnhanced = {
      ...task,
      title: task?.title || 'Untitled Task',
      taskNumber: task?.taskNumber || '',
      department: task?.department || 'General',
      responsiblePersonName: task?.responsiblePersonName || '',
      assignees: safeAssignees,
      updates: safeUpdates,
      dailyReports: safeDailyReports,
      comments: safeComments,
      attachments: safeAttachments,
      links: safeLinks,
      timeline: safeTimeline,
      auditLogs: safeAuditLogs,
      overallStatus,
      overallProgress
    };

    const cleanName = (task?.assignedByName || task?.assignedBy || task?.createdBy || '').replace(/\s*\([^)]*\)/g, '').trim();
    return {
      ...normalizedBase,
      assignedByName: cleanName || task?.assignedByName
    };
  };

  // Enhanced Enterprise Tasks & Systems (VPS database + LocalStorage fallback)
  const [enhancedTasks, setEnhancedTasks] = useState<TaskItemEnhanced[]>(() => {
    try {
      const cid = authService.getActiveCompanyId();
      const cached =
        localStorage.getItem(`vrm_hrms_enhanced_tasks_${cid}`) ||
        (cid === 'company-a' ? localStorage.getItem('vrm_hrms_enhanced_tasks') : null);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(sanitizeSelfAssignedTask);
      }
    } catch (e) { }
    return [];
  });

  // Keep enhancedTasks backed up in localStorage asynchronously so syncs never block input
  useEffect(() => {
    if (!enhancedTasks || enhancedTasks.length === 0) return;
    const timer = window.setTimeout(() => {
      try {
        const cid = authService.getActiveCompanyId();
        localStorage.setItem(`vrm_hrms_enhanced_tasks_${cid}`, JSON.stringify(enhancedTasks));
      } catch (e) { }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [enhancedTasks]);
  const [taskMasters, setTaskMasters] = useState<TaskMasterItem[]>(INITIAL_TASK_MASTERS);
  const [momMeetings, setMOMMeetings] = useState<MOMMeeting[]>([]);
  const [escalationRules, setEscalationRules] = useState<TaskEscalationRule[]>(INITIAL_ESCALATION_RULES);
  const [taskWeights, setTaskWeights] = useState<TaskPerformanceWeights>(INITIAL_TASK_WEIGHTS);
  const [performanceScores, setPerformanceScores] = useState<PerformanceScore[]>([]);
  const [jobOpenings, setJobOpenings] = useState<JobOpening[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  // Cross-user notifications persisted in company_settings so recipients (CEO / HR / employee) see them on their own login
  const [sharedNotifications, setSharedNotifications] = useState<NotificationItem[]>([]);

  // ==========================================
  // SHARED (CROSS-USER) NOTIFICATIONS & REMINDERS
  // ==========================================
  const SHARED_NOTIFICATIONS_KEY = 'shared_notifications_data';
  const SHARED_NOTIFICATIONS_LIMIT = 300;
  const SHARED_NOTIFICATIONS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  /** Identity keys of the logged-in user used to match targeted notifications */
  const getUserNotificationKeys = (): string[] => {
    const u: any = currentUser || {};
    return Array.from(new Set(
      [u.employeeId, u.id, u.email, u.name]
        .filter(Boolean)
        .map((k: any) => String(k).trim().toLowerCase())
    ));
  };

  /** Audience groups the logged-in user belongs to */
  const getUserAudienceRoles = (): string[] => {
    const u: any = currentUser || {};
    const roles = ['ALL'];
    if (isCeoRole(u)) roles.push('CEO');
    if (isHrRole(u)) roles.push('HR');
    if (isAccountsRole(u)) roles.push('ACCOUNTS');
    return roles;
  };

  const formatNotificationTime = (iso?: string): string => {
    if (!iso) return 'Just now';
    const t = new Date(iso).getTime();
    if (isNaN(t)) return 'Just now';
    const diffMin = Math.floor((Date.now() - t) / 60000);
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin} min ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hr ago`;
    const diffDay = Math.floor(diffHr / 24);
    return diffDay === 1 ? 'Yesterday' : `${diffDay} days ago`;
  };

  const isSharedNotificationForMe = (n: NotificationItem): boolean => {
    const myKeys = getUserNotificationKeys();
    if (n.senderKey && myKeys.includes(n.senderKey.trim().toLowerCase())) return false;
    const targetIds = (n.targetEmployeeIds || []).map(id => String(id).trim().toLowerCase());
    if (targetIds.some(id => myKeys.includes(id))) return true;
    const myRoles = getUserAudienceRoles();
    return (n.targetRoles || []).some(r => myRoles.includes(r));
  };

  // Read-merge-write so notifications from different users are not overwritten
  const persistSharedNotifications = async (changed: NotificationItem[]) => {
    if (!changed.length) return;
    try {
      const remote = await supabaseDirect.getCompanySetting(SHARED_NOTIFICATIONS_KEY);
      const map = new Map<string, NotificationItem>((Array.isArray(remote) ? remote : []).map((n: NotificationItem) => [n.id, n]));
      changed.forEach(n => {
        const existing = map.get(n.id);
        const readBy = Array.from(new Set([...(existing?.readBy || []), ...(n.readBy || [])]));
        map.set(n.id, { ...(existing || {}), ...n, read: false, readBy });
      });
      const cutoff = Date.now() - SHARED_NOTIFICATIONS_TTL_MS;
      const merged = Array.from(map.values())
        .filter(n => !n.createdAt || new Date(n.createdAt).getTime() >= cutoff)
        .map(n => ({
          ...n,
          title: (n.title || '').replace(/⚠️\s*/g, '').trim(),
          message: (n.message || '').replace(/⚠️\s*/g, '').trim()
        }))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
        .slice(0, SHARED_NOTIFICATIONS_LIMIT);
      await supabaseDirect.saveCompanySetting(SHARED_NOTIFICATIONS_KEY, merged);
    } catch (err) {
      console.warn('[HRMSContext] shared notification cloud save notice:', err);
    }
  };

  /** Deliver an enterprise notification with deduplication, PostgreSQL persistence, and cross-tab coordination */
  const pushSharedNotification = (
    note: Omit<NotificationItem, 'id' | 'timestamp' | 'read' | 'createdAt' | 'readBy' | 'senderKey'> & { id?: string }
  ) => {
    const companyId = currentUser?.company_id || currentUser?.companyId || 'company-a';
    const cleanTitle = (note.title || '').replace(/⚠️\s*/g, '').trim();
    const cleanMessage = (note.message || '').replace(/⚠️\s*/g, '').trim();
    const myKeys = getUserNotificationKeys();
    const senderKey = myKeys[0] || '';

    // Generate stable deduplication key if none provided
    const dedupKey = note.dedupKey || [
      companyId,
      note.module || note.link || 'system',
      note.recordId || 'event',
      cleanTitle,
      (note.targetEmployeeIds || []).sort().join(',') || (note.targetRoles || []).sort().join(',')
    ].join(':');

    const noteId = note.id || `SN-${Math.abs(dedupKey.split('').reduce((a, b) => { a = ((a << 5) - a) + b.charCodeAt(0); return a & a; }, 0))}-${Date.now()}`;

    const newNote: NotificationItem = {
      ...note,
      id: noteId,
      title: cleanTitle,
      message: cleanMessage,
      timestamp: 'Just now',
      read: false,
      createdAt: new Date().toISOString(),
      senderKey,
      readBy: [],
      dedupKey,
      actionRequired: Boolean(note.actionRequired),
      actionStatus: note.actionStatus || (note.actionRequired ? 'Pending' : 'None'),
    };

    // 1. Optimistic local state update (avoid duplicate id or dedupKey)
    setSharedNotifications(prev => {
      if (prev.some(n => n.id === newNote.id || (n.dedupKey && n.dedupKey === newNote.dedupKey))) {
        return prev;
      }
      return [newNote, ...prev];
    });

    // 2. Persist to PostgreSQL backend via notificationService
    notificationService.createNotification({
      title: newNote.title,
      message: newNote.message,
      priority: newNote.priority,
      category: newNote.category,
      link: newNote.link,
      module: newNote.module,
      recordId: newNote.recordId,
      dedupKey: newNote.dedupKey,
      actionRequired: newNote.actionRequired,
      targetRoles: newNote.targetRoles,
      targetEmployeeIds: newNote.targetEmployeeIds,
      metadata: newNote.metadata,
    }).catch(() => { });

    // 3. Fallback save to company_settings for backward compatibility
    persistSharedNotifications([newNote]);

    // 4. Trigger deduplicated ephemeral toast only if intended for current user and not seen
    if (isSharedNotificationForMe(newNote)) {
      notificationToastManager.handleIncomingNotification(newNote, currentUser?.id, (link) => {
        if (link && typeof setActiveModule === 'function') {
          setActiveModule(link as any);
        }
      });
    }
  };

  const getReadNotifStorageKey = () => {
    const keys = getUserNotificationKeys();
    return 'vrm_hrms_read_notifs_' + (keys[0] || 'guest');
  };

  const getPersistedReadNotifIds = (): Set<string> => {
    try {
      const raw = localStorage.getItem(getReadNotifStorageKey());
      if (raw) return new Set(JSON.parse(raw));
    } catch { }
    return new Set();
  };

  const savePersistedReadNotifIds = (ids: string[]) => {
    if (!ids.length) return;
    try {
      const set = getPersistedReadNotifIds();
      ids.forEach(id => { if (id) set.add(id); });
      const arr = Array.from(set).slice(-600);
      localStorage.setItem(getReadNotifStorageKey(), JSON.stringify(arr));
    } catch { }
  };

  const doesNotificationMatchModule = (n: NotificationItem, mod: string): boolean => {
    const link = String(n.link || '').toLowerCase().trim();
    const cat = String(n.category || '').toLowerCase().trim();
    const title = String(n.title || '').toLowerCase();
    if (link === mod) return true;
    if (mod === 'leaves' && cat.includes('leave')) return true;
    if (mod === 'tasks' && (cat.includes('task') || link.startsWith('tsk'))) return true;
    if (mod === 'finance' && (cat.includes('finance') || cat.includes('expense'))) return true;
    if (mod === 'attendance' && cat.includes('attendance')) return true;
    if (mod === 'shifts' && cat.includes('shift')) return true;
    if (mod === 'payroll' && cat.includes('payroll') && !title.includes('advance') && !title.includes('loan')) return true;
    if ((mod === 'advance_salary' || mod === 'loans' || mod === 'accounts_payment') && (cat.includes('loan') || cat.includes('salary') || title.includes('advance') || title.includes('loan') || link === 'advance_salary' || link === 'loans')) return true;
    if (mod === 'assets' && (cat.includes('asset') || title.includes('asset'))) return true;
    return false;
  };

  const markNotificationRead = (id: string) => {
    savePersistedReadNotifIds([id]);
    notificationService.markAsRead(id).catch(() => { });
    const shared = sharedNotifications.find(n => n.id === id);
    if (shared) {
      const myKeys = getUserNotificationKeys();
      const myKey = myKeys[0];
      if (!myKey) return;
      const alreadyInReadBy = (shared.readBy || []).some(k => myKeys.includes(String(k).toLowerCase()));
      const updated = alreadyInReadBy ? shared : { ...shared, readBy: [...(shared.readBy || []), myKey] };
      setSharedNotifications(prev => prev.map(n => n.id === id ? { ...updated, read: true } : n));
      if (!alreadyInReadBy) {
        persistSharedNotifications([updated]);
      }
      return;
    }
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  };

  const markAllNotificationsRead = () => {
    notificationService.markAllAsRead().catch(() => { });
    const localIds = notifications.map(n => n.id);
    const sharedForMe = sharedNotifications.filter(isSharedNotificationForMe);
    savePersistedReadNotifIds([...localIds, ...sharedForMe.map(n => n.id)]);

    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    const myKeys = getUserNotificationKeys();
    const myKey = myKeys[0];
    if (!myKey) return;
    const toUpdate = sharedForMe
      .filter(n => !(n.readBy || []).some(k => myKeys.includes(String(k).toLowerCase())))
      .map(n => ({ ...n, readBy: [...(n.readBy || []), myKey] }));
    if (!toUpdate.length) {
      setSharedNotifications(prev => [...prev]);
      return;
    }
    const updatedMap = new Map(toUpdate.map(n => [n.id, n]));
    setSharedNotifications(prev => prev.map(n => updatedMap.get(n.id) || n));
    persistSharedNotifications(toUpdate);
  };

  const markModuleNotificationsRead = (moduleName: string) => {
    if (!moduleName) return;
    const mod = moduleName.toLowerCase().trim();
    const myKeys = getUserNotificationKeys();
    const myKey = myKeys[0];
    const matchedIds: string[] = [];

    // 1. Mark local notifications matching module (no-op if none are unread so tab switches never trigger extra renders)
    let hasLocalUnreadMatch = false;
    for (const n of notifications) {
      if (!n.read && doesNotificationMatchModule(n, mod)) {
        hasLocalUnreadMatch = true;
        matchedIds.push(n.id);
      }
    }
    if (hasLocalUnreadMatch) {
      setNotifications(prev => {
        let changed = false;
        const next = prev.map(n => {
          if (!n.read && doesNotificationMatchModule(n, mod)) {
            changed = true;
            return { ...n, read: true };
          }
          return n;
        });
        return changed ? next : prev;
      });
    }

    // 2. Mark shared notifications matching module
    if (!myKey) {
      if (matchedIds.length > 0) savePersistedReadNotifIds(matchedIds);
      return;
    }
    const toUpdate: NotificationItem[] = [];
    let hasSharedChange = false;
    const updatedShared = sharedNotifications.map(n => {
      const isForMe = isSharedNotificationForMe(n);
      const isRead = (n.readBy || []).some(k => myKeys.includes(String(k).toLowerCase()));
      const match = doesNotificationMatchModule(n, mod);

      if (isForMe && match && !isRead) {
        matchedIds.push(n.id);
        hasSharedChange = true;
        const updated = { ...n, readBy: [...(n.readBy || []), myKey] };
        toUpdate.push(updated);
        return updated;
      }
      return n;
    });

    if (matchedIds.length > 0) {
      savePersistedReadNotifIds(matchedIds);
    }

    if (hasSharedChange && toUpdate.length > 0) {
      setSharedNotifications(updatedShared);
      persistSharedNotifications(toUpdate);
    }
  };

  const addNotification = (note: Omit<NotificationItem, 'id' | 'timestamp' | 'read'>) => {
    const newNote: NotificationItem = {
      ...note,
      title: (note.title || '').replace(/⚠️\s*/g, '').trim(),
      message: (note.message || '').replace(/⚠️\s*/g, '').trim(),
      id: `NOT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: 'Just now',
      read: false,
      createdAt: (note as any).createdAt || new Date().toISOString()
    };
    setNotifications(prev => [newNote, ...prev]);
  };

  /** Send reminder notification to HR & CEO when a leave request is pending review */
  const sendLeaveReminder = (leave: LeaveRequest) => {
    pushSharedNotification({
      title: 'Leave Approval Reminder',
      message: `Reminder from ${leave.employeeName} (${leave.employeeId}): ${leave.leaveType} application (${formatDateDDMMYYYY(leave.startDate)} to ${formatDateDDMMYYYY(leave.endDate)}, ${leave.daysCount} days) is pending HR / CEO review.`,
      priority: 'Urgent',
      category: 'Leave',
      link: 'leaves',
      targetRoles: ['CEO', 'HR']
    });

    addNotification({
      title: 'Reminder Sent to HR & CEO',
      message: `Your reminder for ${leave.leaveType} (${formatDateDDMMYYYY(leave.startDate)} to ${formatDateDDMMYYYY(leave.endDate)}) was delivered to management.`,
      priority: 'Normal',
      category: 'Leave',
      link: 'leaves'
    });
  };

  // Automatically mark unread notifications for a module as read when user visits/opens that module
  useEffect(() => {
    if (activeModule) {
      if (activeModule === 'notifications') {
        markAllNotificationsRead();
      } else {
        markModuleNotificationsRead(activeModule);
      }
    }
  }, [activeModule]);
  const [payrollRecords, setPayrollRecords] = useState<PayrollRecord[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>(INITIAL_DEPTS);
  const [designations, setDesignations] = useState<DesignationItem[]>([]);
  const [branches, setBranches] = useState<BranchItem[]>([]);
  const [assets, setAssets] = useState<AssetItem[]>([]);

  // ========================================================
  // 5 CORE SETTINGS MODULES & POLICY ENGINE STATE
  // ========================================================
  const buildBlankTenantCompanyProfile = (cId: string, name?: string, code?: string): CompanyInfo => ({
    ...COMPANY_A_PROFILE,
    id: `comp-${cId}`,
    company_id: cId,
    companyName: name || 'Company Workspace',
    companyCode: code || cId.slice(0, 8).toUpperCase(),
    legalCompanyName: name || 'Company Workspace',
    logoUrl: '',
    registrationNumber: '',
    gstNumber: '',
    panNumber: '',
    cinNumber: '',
    website: '',
    officialEmail: '',
    officialPhone: '',
    registeredAddress: '',
    branchAddress: '',
    ownerName: '',
    authorizedSignatoryName: '',
    authorizedSignatoryDesignation: '',
    signatureImageUrl: '',
    stampImageUrl: '',
  });

  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>(() => {
    const savedUser = localStorage.getItem('vrm_hrms_current_user');
    let activeCid = 'company-a';
    let tenantName: string | undefined;
    if (savedUser) {
      try {
        const p = JSON.parse(savedUser);
        activeCid = String(p.company_id || p.companyId || 'company-a').trim() || 'company-a';
        tenantName = p.companyName || p.activeCompanyName || undefined;
      } catch { }
    }
    const defaultProfile =
      activeCid === 'company-a'
        ? { ...COMPANY_A_PROFILE }
        : activeCid === 'company-b'
          ? { ...COMPANY_B_PROFILE }
          : buildBlankTenantCompanyProfile(activeCid, tenantName);
    const savedKey = activeCid === 'company-a' ? 'vrm_hrms_company_info_company-a' : `vrm_hrms_company_info_${activeCid}`;
    try {
      const cached =
        localStorage.getItem(savedKey) ||
        (activeCid === 'company-a' ? localStorage.getItem('vrm_hrms_company_info') : null);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === 'object' && (parsed.companyName || parsed.companyCode)) {
          return { ...defaultProfile, ...parsed, company_id: activeCid };
        }
      }
    } catch { }
    return defaultProfile;
  });

  // Keep company branding strictly isolated per active tenant when user logs in or switches company context
  useEffect(() => {
    const cId = String(currentUser.company_id || currentUser.companyId || 'company-a').trim() || 'company-a';
    if (companyInfo.company_id === cId) return;
    const savedKey = cId === 'company-a' ? 'vrm_hrms_company_info_company-a' : `vrm_hrms_company_info_${cId}`;
    const fallbackProfile =
      cId === 'company-a'
        ? { ...COMPANY_A_PROFILE }
        : cId === 'company-b'
          ? { ...COMPANY_B_PROFILE }
          : buildBlankTenantCompanyProfile(cId, (currentUser as any).companyName);
    try {
      const cached =
        localStorage.getItem(savedKey) ||
        (cId === 'company-a' ? localStorage.getItem('vrm_hrms_company_info') : null);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === 'object' && (parsed.companyName || parsed.companyCode)) {
          setCompanyInfo({ ...fallbackProfile, ...parsed, company_id: cId });
          return;
        }
      }
    } catch { }
    setCompanyInfo(fallbackProfile);
  }, [currentUser.company_id, currentUser.companyId]);



  const [companyBranches, setCompanyBranches] = useState<CompanyBranch[]>([]);

  const [orgStructure, setOrgStructure] = useState<OrganizationStructure>(INITIAL_ORG_STRUCTURE);

  const triggerToast = (message: string) => {
    notificationToastManager.showToast({
      id: `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: 'HRMS Notification',
      message: (message || '').replace(/⚠️\s*/g, '').trim(),
      priority: 'Normal',
      category: 'System',
    });
  };

  const [masterAttendancePolicies, setMasterAttendancePolicies] = useState<AttendancePolicy[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_master_attendance_policies_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return DEFAULT_MASTER_ATTENDANCE_POLICIES;
  });

  const [attendanceCorrections, setAttendanceCorrections] = useState<AttendanceCorrectionRequest[]>(INITIAL_ATTENDANCE_CORRECTIONS);

  const [masterLeavePolicies, setMasterLeavePolicies] = useState<MasterLeavePolicy[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_master_leave_policies_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return [];
  });

  // Sandwich Leave Policy Engine States
  const [sandwichPolicies, setSandwichPolicies] = useState<SandwichLeavePolicy[]>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_sandwich_policies_persistent');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return initialSandwichPolicies;
  });

  const [sandwichAuditLogs, setSandwichAuditLogs] = useState<SandwichAuditLog[]>(initialSandwichAuditLogs);

  const addSandwichAuditLog = (log: Omit<SandwichAuditLog, 'id' | 'timestamp' | 'user' | 'userRole'>) => {
    const now = new Date();
    const formatted = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const userRole = currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role;
    const newEntry: SandwichAuditLog = {
      id: `SAL-${Date.now()}`,
      timestamp: formatted,
      user: currentUser.name,
      userRole,
      ...log
    };
    setSandwichAuditLogs(prev => [newEntry, ...prev]);
  };

  const [payrollSettingsConfig, setPayrollSettingsConfig] = useState<PayrollSettingsConfig>(INITIAL_PAYROLL_CONFIG);
  const [statutorySettingsHistory, setStatutorySettingsHistory] = useState<StatutorySettingRecord[]>(DEFAULT_STATUTORY_SETTING_HISTORY);

  const refreshStatutorySettings = useCallback(async () => {
    try {
      const res = await payrollApi.getStatutorySettings();
      if (Array.isArray(res?.history) && res.history.length > 0) {
        setStatutorySettingsHistory(res.history as StatutorySettingRecord[]);
      }
    } catch {
      // Keep canonical fallback history if offline or unauthenticated
    }
  }, []);

  useEffect(() => {
    if (!currentUser?.id && !currentUser?.email) return;
    void refreshStatutorySettings();
  }, [currentUser?.id, currentUser?.email, refreshStatutorySettings]);

  const [rewardPolicies, setRewardPolicies] = useState<RewardPolicy[]>(INITIAL_REWARD_POLICIES);

  const [employeeRewardRecords, setEmployeeRewardRecords] = useState<EmployeeRewardRecord[]>(INITIAL_EMPLOYEE_REWARDS);

  const [policyAuditLogs, setPolicyAuditLogs] = useState<PolicyAuditLog[]>(INITIAL_POLICY_AUDIT_LOGS);

  const addPolicyAuditLog = (log: Omit<PolicyAuditLog, 'id' | 'timestamp'>) => {
    const now = new Date();
    const formatted = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const newEntry: PolicyAuditLog = {
      id: `LOG-${Date.now()}`,
      timestamp: formatted,
      ...log
    };
    setPolicyAuditLogs(prev => [newEntry, ...prev]);
  };

  // ==========================================
  // 6. ADVANCE SALARY / LOAN POLICY & RECORDS
  // ==========================================
  const [loanPolicies, setLoanPolicies] = useState<LoanPolicy[]>([]);

  // VPS database persistence effects
  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('departments_data', departments);
      }
    } catch { }
  }, [departments]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('designations_data', designations);
      }
    } catch { }
  }, [designations]);


  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('company_branches', companyBranches);
      }
    } catch { }
  }, [companyBranches]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('org_structure', orgStructure);
      }
    } catch { }
  }, [orgStructure]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('master_attendance_policies_data', masterAttendancePolicies);
      }
    } catch { }
  }, [masterAttendancePolicies]);

  useEffect(() => {
    try {
      localStorage.setItem('vrm_hrms_master_leave_policies_persistent', JSON.stringify(masterLeavePolicies));
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('master_leave_policies_data', masterLeavePolicies);
      }
    } catch { }
  }, [masterLeavePolicies]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('leave_requests_data', leaveRequests);
      }
    } catch { }
  }, [leaveRequests]);

  // Expenses are persisted authoritatively in public.expenses via /api/v1/expenses.
  // Never mirror inline receipt blobs into company_settings.expenses_data (was 5.17 MB bloat).

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('holiday_policies_data', holidayPolicies);
      }
    } catch { }
  }, [holidayPolicies]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('weekly_schedules_data', weeklySchedules);
      }
    } catch { }
  }, [weeklySchedules]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('attendance_config_data', attendanceConfig);
      }
    } catch { }
  }, [attendanceConfig]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('department_ot_policies_data', departmentOtPolicies);
      }
    } catch { }
  }, [departmentOtPolicies]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('overtime_policy_data', overtimePolicy);
      }
    } catch { }
  }, [overtimePolicy]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('payroll_settings_config', payrollSettingsConfig);
      }
    } catch { }
  }, [payrollSettingsConfig]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('reward_policies_data', rewardPolicies);
      }
    } catch { }
  }, [rewardPolicies]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current) {
        supabaseDirect.saveCompanySetting('employee_rewards_data', employeeRewardRecords);
      }
    } catch { }
  }, [employeeRewardRecords]);

  const lastLoanPolicyMutationAtRef = React.useRef<number>(0);
  const activeLoanPolicy = loanPolicies.find(p => p.status === 'Active');

  const createLoanPolicy = async (policyData: Omit<LoanPolicy, 'id' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy'>) => {
    lastLoanPolicyMutationAtRef.current = Date.now();
    const now = new Date();
    const formatted = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const userLabel = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const newPolicy: LoanPolicy = {
      id: `POL-LOAN-${String(loanPolicies.length + 1).padStart(3, '0')}`,
      createdAt: formatted,
      updatedAt: formatted,
      createdBy: userLabel,
      updatedBy: userLabel,
      ...policyData
    };
    const next = [newPolicy, ...loanPolicies];
    setLoanPolicies(next);
    await supabaseDirect.saveCompanySetting('loan_policies_data', next).catch(() => { });
    addPolicyAuditLog({
      policyCategory: 'Advance Salary / Loan Policy',
      policyId: newPolicy.id,
      policyName: newPolicy.policyName,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role,
      changeSummary: `Created master loan policy "${newPolicy.policyName}" with min tenure ${newPolicy.minimumEmploymentMonths} months.`
    });
  };

  const updateLoanPolicy = async (id: string, updates: Partial<LoanPolicy>) => {
    lastLoanPolicyMutationAtRef.current = Date.now();
    const now = new Date();
    const formatted = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const userLabel = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const next = loanPolicies.map(p => {
      if (p.id === id) {
        const updated = { ...p, ...updates, updatedAt: formatted, updatedBy: userLabel };
        addPolicyAuditLog({
          policyCategory: 'Advance Salary / Loan Policy',
          policyId: p.id,
          policyName: updated.policyName,
          action: 'EDIT',
          performedBy: currentUser.name,
          performedByRole: currentUser.role,
          changeSummary: `Updated policy settings for "${updated.policyName}".`
        });
        return updated;
      }
      return p;
    });
    setLoanPolicies(next);
    await supabaseDirect.saveCompanySetting('loan_policies_data', next).catch(() => { });
  };

  const deleteLoanPolicy = async (id: string) => {
    lastLoanPolicyMutationAtRef.current = Date.now();
    const targetPolicy = loanPolicies.find(p => p.id === id);
    const next = loanPolicies.filter(p => p.id !== id);
    setLoanPolicies(next);
    await supabaseDirect.saveCompanySetting('loan_policies_data', next).catch(() => { });
    if (targetPolicy) {
      addPolicyAuditLog({
        policyCategory: 'Advance Salary / Loan Policy',
        policyId: id,
        policyName: targetPolicy.policyName,
        action: 'DELETE',
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        changeSummary: `Deleted loan policy "${targetPolicy.policyName}".`
      });
    }
    try {
      localStorage.removeItem('vrm_hrms_loan_policies');
    } catch { }
  };

  const [loanRecords, setLoanRecords] = useState<LoanRecord[]>([]);
  const [loanRecordsLoading, setLoanRecordsLoading] = useState<boolean>(false);
  const [loanRecordsError, setLoanRecordsError] = useState<string | null>(null);
  const [loanSummary, setLoanSummary] = useState<AdvanceSalarySummary | null>(null);
  const lastLoanRecordMutationAtRef = React.useRef<number>(0);

  const refreshLoanRecords = async (): Promise<void> => {
    if (!authService.getToken()) return;
    setLoanRecordsLoading(true);
    try {
      const result = await fetchAdvanceSalaryData({ companyId: activeCompanyId });
      setLoanRecords(result.records);
      setLoanSummary(result.summary);
      if (result.policy && typeof result.policy === 'object') {
        const p = result.policy;
        setLoanPolicies(prev => {
          const hasActive = prev.some(item => item.status === 'Active');
          if (hasActive) return prev;
          const allowPrevPending = Boolean(p.allowPreviousPending ?? (toNum(p.maxActiveLoans) > 1));
          return [{
            ...p,
            id: p.id || 'POL-LOAN-001',
            policyName: p.policyName || p.name || 'Advance Salary',
            policyType: p.policyType || 'Advance Salary',
            applicableEmployees: p.applicableEmployees || 'ALL',
            minRepaymentMonths: Math.max(1, toNum(p.minRepaymentMonths) || 1),
            maxRepaymentMonths: Math.max(1, toNum(p.maxRepaymentMonths) || 6),
            minLoanAmount: toNum(p.minLoanAmount) || 1000,
            maxLoanAmount: toNum(p.maxLoanAmount ?? p.maxEligibleFixedAmount) || 500000,
            maxSalaryPercent: toNum(p.maxSalaryPercent ?? (p.maxLoanLimitType === 'PERCENTAGE_SALARY' ? p.maxLoanLimitValue : 100)) || 100,
            minimumEmploymentMonths: toNum(p.minimumEmploymentMonths ?? p.minTenureMonthsRequired ?? 3),
            allowPreviousPending: allowPrevPending,
            maxActiveLoans: allowPrevPending ? Math.max(toNum(p.maxActiveLoans) || 10, 10) : 1,
            repaymentType: p.repaymentType || 'MONTHLY_EMI',
            deductionStart: p.deductionStart || (p.deductionStartRule === 'SPECIFIED_MONTH' ? 'CURRENT_MONTH' : 'NEXT_MONTH'),
            requestLimit: p.requestLimit || 'ONCE_A_MONTH',
            approvalBy: p.approvalBy || 'HR_OR_CEO',
            reasonRequired: p.reasonRequired ?? true,
            status: p.status || 'Active'
          } as LoanPolicy];
        });
      }
      setLoanRecordsError(null);
    } catch (err: any) {
      const msg = err?.message || 'Unable to load Advance Salary records from the server.';
      setLoanRecordsError(msg);
      console.error('[HRMSContext] Failed to load Advance Salary records:', msg);
    } finally {
      setLoanRecordsLoading(false);
    }
  };

  // Safe fetch-merge-save for company_settings.loan_records_data so concurrent
  // submissions from Web tabs or Mobile never overwrite each other.
  const persistMergedLoanRecords = async (
    upsertedRecords: LoanRecord[],
    fallbackList: LoanRecord[]
  ): Promise<boolean> => {
    lastLoanRecordMutationAtRef.current = Date.now();
    try {
      const latestRemote = await supabaseDirect
        .getCompanySetting('loan_records_data')
        .catch(() => null);
      const baseList: LoanRecord[] = Array.isArray(latestRemote)
        ? latestRemote
        : fallbackList;
      const byId = new Map<string, LoanRecord>();
      for (const rec of baseList) {
        if (rec && rec.id) byId.set(String(rec.id), rec);
      }
      for (const rec of upsertedRecords) {
        if (rec && rec.id) byId.set(String(rec.id), rec);
      }
      const merged = [
        ...upsertedRecords.filter(r => r && r.id),
        ...Array.from(byId.values()).filter(
          r => !upsertedRecords.some(u => u && u.id === r.id)
        ),
      ];
      setLoanRecords(merged);
      const ok = await supabaseDirect.saveCompanySetting('loan_records_data', merged);
      if (!ok) {
        console.error('[HRMSContext] Failed to persist loan_records_data to database.');
      }
      return ok;
    } catch (err) {
      console.error('[HRMSContext] Error persisting loan_records_data:', err);
      return false;
    }
  };

  // Discrete loan actions (submit, review, disburse, manual repayment) persist directly to VPS database


  // Dynamic Eligibility Calculator (NO HARDCODING)
  const calculateEmployeeLoanEligibility = (employeeId: string, policyId?: string) => {
    const normalizedLookup = String(employeeId || '').trim().toLowerCase();
    let emp = employees.find(
      e =>
        String(e.employeeId || '').trim().toLowerCase() === normalizedLookup ||
        String(e.id || '').trim().toLowerCase() === normalizedLookup ||
        String(e.email || '').trim().toLowerCase() === normalizedLookup
    );

    // Match against current user if relevant
    if (
      !emp &&
      currentUser &&
      (String(currentUser.employeeId || '').trim().toLowerCase() === normalizedLookup ||
        String(currentUser.id || '').trim().toLowerCase() === normalizedLookup ||
        String(currentUser.email || '').trim().toLowerCase() === normalizedLookup)
    ) {
      const userCodeLower = String(currentUser.employeeId || '').trim().toLowerCase();
      const userEmailLower = String(currentUser.email || '').trim().toLowerCase();
      emp = employees.find(
        e =>
          (userCodeLower && String(e.employeeId || '').trim().toLowerCase() === userCodeLower) ||
          (userEmailLower && String(e.email || '').trim().toLowerCase() === userEmailLower)
      );
    }

    const rawPolicy = (policyId ? loanPolicies.find(p => p.id === policyId) : activeLoanPolicy);

    if (!rawPolicy || rawPolicy.status === 'Inactive') {
      return {
        isEligible: false,
        ineligibleReason: 'No active Advance Salary policy is currently configured in Settings.',
        employmentDurationMonths: 0,
        monthlySalary: 0,
        maxEligibleAmount: 0,
        activeLoansCount: 0,
        currentOutstanding: 0,
        policy: null as any
      };
    }

    const allowPrevPending = Boolean(rawPolicy.allowPreviousPending ?? (toNum(rawPolicy.maxActiveLoans) > 1));
    const policy: LoanPolicy = {
      ...rawPolicy,
      policyName: rawPolicy.policyName || (rawPolicy as any).name || 'Advance Salary',
      policyType: rawPolicy.policyType || 'Advance Salary',
      applicableEmployees: rawPolicy.applicableEmployees || 'ALL',
      minRepaymentMonths: Math.max(1, toNum(rawPolicy.minRepaymentMonths) || 1),
      maxRepaymentMonths: Math.max(1, toNum(rawPolicy.maxRepaymentMonths) || 6),
      minLoanAmount: toNum(rawPolicy.minLoanAmount) || 1000,
      maxLoanAmount: toNum(rawPolicy.maxLoanAmount ?? (rawPolicy as any).maxEligibleFixedAmount) || 500000,
      maxSalaryPercent: toNum(rawPolicy.maxSalaryPercent ?? (rawPolicy.maxLoanLimitType === 'PERCENTAGE_SALARY' ? rawPolicy.maxLoanLimitValue : 100)) || 100,
      minimumEmploymentMonths: toNum(rawPolicy.minimumEmploymentMonths ?? (rawPolicy as any).minTenureMonthsRequired ?? 3),
      allowPreviousPending: allowPrevPending,
      maxActiveLoans: allowPrevPending ? Math.max(toNum(rawPolicy.maxActiveLoans) || 10, 10) : 1,
      repaymentType: rawPolicy.repaymentType || 'MONTHLY_EMI',
      deductionStart: rawPolicy.deductionStart || (rawPolicy.deductionStartRule === 'SPECIFIED_MONTH' ? 'CURRENT_MONTH' : 'NEXT_MONTH'),
      requestLimit: rawPolicy.requestLimit || 'ONCE_A_MONTH',
      approvalBy: rawPolicy.approvalBy || 'HR_OR_CEO',
      reasonRequired: rawPolicy.reasonRequired ?? true,
      status: rawPolicy.status || 'Active'
    };

    if (!emp) {
      return {
        isEligible: false,
        ineligibleReason: 'Employee record not found.',
        employmentDurationMonths: 0,
        monthlySalary: 0,
        maxEligibleAmount: 0,
        activeLoansCount: 0,
        currentOutstanding: 0,
        policy
      };
    }

    // 1. Calculate Employment Duration safely from Joining Date (supports YYYY-MM-DD and DD/MM/YYYY)
    let tenureMonths = 24;
    try {
      const rawJoin = String(emp.joiningDate || (emp as any).dateOfJoining || '').trim();
      if (rawJoin) {
        let parsedJoin: Date | null = null;
        const ddmmyyyy = rawJoin.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
        if (ddmmyyyy) {
          parsedJoin = new Date(Number(ddmmyyyy[3]), Number(ddmmyyyy[2]) - 1, Number(ddmmyyyy[1]));
        } else {
          const d = new Date(rawJoin);
          if (!isNaN(d.getTime())) parsedJoin = d;
        }
        if (parsedJoin && !isNaN(parsedJoin.getTime())) {
          const now = new Date();
          const diffMonths = ((now.getFullYear() - parsedJoin.getFullYear()) * 12) + (now.getMonth() - parsedJoin.getMonth()) + ((now.getDate() - parsedJoin.getDate()) / 30);
          tenureMonths = Math.max(0, Math.round(diffMonths * 10) / 10);
        }
      }
    } catch {
      tenureMonths = 24;
    }

    if (emp.role === 'CEO' || emp.role === 'Super Admin' || emp.employeeId === 'EMP-000') {
      tenureMonths = Math.max(tenureMonths, 24);
    }

    // 2. Calculate Total Monthly Salary (Monthly CTC) matching Employee Profile 06 Salary Structure
    const explicitCtc =
      toNum(emp.salaryDetails?.monthlyCtc) ||
      toNum((emp as any).monthlyCtc) ||
      toNum((emp as any).monthly_ctc) ||
      toNum(emp.grossSalary) ||
      toNum((emp as any).gross_salary);
    const rawBasic =
      toNum(emp.salaryDetails?.basicSalary) ||
      toNum(emp.basicSalary) ||
      toNum((emp as any).basic_salary);
    const hra = toNum(emp.salaryDetails?.hra ?? emp.allowances?.hra ?? (emp as any).allowances_hra);
    const da = toNum(emp.salaryDetails?.da ?? emp.allowances?.da);
    const conveyance = toNum(emp.salaryDetails?.conveyance ?? emp.allowances?.conveyance ?? emp.allowances?.transport ?? (emp as any).allowances_transport);
    const medical = toNum(emp.allowances?.medical ?? (emp as any).allowances_medical);
    const special = toNum(emp.allowances?.special ?? (emp as any).allowances_special);
    const componentsSum = rawBasic + hra + da + conveyance + medical + special;
    const derivedCtcFromBasic = rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0;
    const monthlySalary = explicitCtc > 0
      ? explicitCtc
      : (derivedCtcFromBasic > 0 ? Math.max(componentsSum, derivedCtcFromBasic) : (componentsSum || 32000));

    // 3. Calculate Maximum Eligible Amount based on Policy Maximum Salary % and Maximum Advance Amount
    let maxEligibleAmount = 0;
    const salaryPct = toNum(policy.maxSalaryPercent ?? (policy.maxLoanLimitType === 'PERCENTAGE_SALARY' ? policy.maxLoanLimitValue : 100));
    if (salaryPct > 0) {
      maxEligibleAmount = Math.round(monthlySalary * (salaryPct / 100));
    } else if (policy.maxLoanLimitType === 'SALARY_MULTIPLIER') {
      maxEligibleAmount = Math.round(monthlySalary * (policy.maxLoanLimitValue || 1));
    } else {
      maxEligibleAmount = monthlySalary;
    }
    if (policy.maxLoanAmount && policy.maxLoanAmount > 0) {
      maxEligibleAmount = Math.min(maxEligibleAmount, policy.maxLoanAmount);
    }
    if (maxEligibleAmount <= 0) {
      maxEligibleAmount = monthlySalary || 20000;
    }

    // 4. Check Active & Pending Loans & Outstanding Balance
    const empCodeKey = String(emp.employeeId || '').trim().toLowerCase();
    const empUuidKey = String(emp.id || '').trim().toLowerCase();
    const empAllLoans = loanRecords.filter(r => {
      const recCode = String(r.employeeId || '').trim().toLowerCase();
      const recUuid = String((r as any).employeeUuid || '').trim().toLowerCase();
      return (empCodeKey && recCode === empCodeKey) || (empUuidKey && (recUuid === empUuidKey || recCode === empUuidKey));
    });
    const activeLoans = empAllLoans.filter(
      r => (r.status === 'Active' || r.status === 'Disbursed') && toNum(r.outstandingBalance) > 0
    );
    const pendingOrApprovedLoans = empAllLoans.filter(
      r => r.status === 'Pending' || r.status === 'Under Review' || r.status === 'Approved'
    );
    const activeLoansCount = activeLoans.length;
    const currentOutstanding = activeLoans.reduce((sum, r) => sum + toNum(r.outstandingBalance), 0);

    // 5. Dynamic Policy Rule Validations
    // 5a. Applicable Employees check
    if (Array.isArray(policy.applicableEmployees) && policy.applicableEmployees.length > 0) {
      const isIncluded = policy.applicableEmployees.includes(emp.employeeId) || policy.applicableEmployees.includes(emp.id);
      if (!isIncluded) {
        return {
          isEligible: false,
          ineligibleReason: 'Your employee profile is not included in the applicable employees list for this Advance Salary policy.',
          employmentDurationMonths: tenureMonths,
          monthlySalary,
          maxEligibleAmount,
          activeLoansCount,
          currentOutstanding,
          policy
        };
      }
    }

    // 5b. Minimum Working Period check
    if (tenureMonths < policy.minimumEmploymentMonths) {
      return {
        isEligible: false,
        ineligibleReason: `Minimum ${policy.minimumEmploymentMonths} months of completed employment is required by policy (your completed tenure is ${tenureMonths} months).`,
        employmentDurationMonths: tenureMonths,
        monthlySalary,
        maxEligibleAmount,
        activeLoansCount,
        currentOutstanding,
        policy
      };
    }

    // 5c. Previous Advance Pending check
    const isPendingNotAllowed = policy.allowPreviousPending === false;
    if (isPendingNotAllowed && (activeLoansCount > 0 || pendingOrApprovedLoans.length > 0)) {
      return {
        isEligible: false,
        ineligibleReason: 'You already have a previous advance pending or under active repayment. Policy "Previous Advance Pending: Not Allow" requires settling existing advances first.',
        employmentDurationMonths: tenureMonths,
        monthlySalary,
        maxEligibleAmount,
        activeLoansCount,
        currentOutstanding,
        policy
      };
    }

    // 5d. Request Limit frequency check
    if (policy.requestLimit && policy.requestLimit !== 'NO_LIMIT') {
      const now = new Date();
      const nonRejected = empAllLoans.filter(r => r.status !== 'Rejected');
      const windowMonths =
        policy.requestLimit === 'ONCE_A_MONTH' ? 1 :
          policy.requestLimit === 'ONCE_IN_3_MONTHS' ? 3 :
            policy.requestLimit === 'ONCE_IN_6_MONTHS' ? 6 :
              policy.requestLimit === 'ONCE_A_YEAR' ? 12 : 0;

      if (windowMonths > 0 && nonRejected.length > 0) {
        const recentConflict = nonRejected.find(r => {
          if (!r.requestedDate) return false;
          const reqDate = new Date(r.requestedDate);
          if (isNaN(reqDate.getTime())) return false;
          if (windowMonths === 1) {
            return reqDate.getFullYear() === now.getFullYear() && reqDate.getMonth() === now.getMonth();
          }
          const monthsDiff = ((now.getFullYear() - reqDate.getFullYear()) * 12) + (now.getMonth() - reqDate.getMonth());
          return monthsDiff < windowMonths;
        });

        // Only block if Previous Advance Pending is Not Allow, or if they already requested within the frequency window
        if (recentConflict && !policy.allowPreviousPending) {
          const limitLabel =
            policy.requestLimit === 'ONCE_A_MONTH' ? 'Once in a Month' :
              policy.requestLimit === 'ONCE_IN_3_MONTHS' ? 'Once in 3 Months' :
                policy.requestLimit === 'ONCE_IN_6_MONTHS' ? 'Once in 6 Months' : 'Once a Year';
          return {
            isEligible: false,
            ineligibleReason: `Advance Salary policy restricts requests to "${limitLabel}". You already have a request (${recentConflict.id}) submitted on ${recentConflict.requestedDate}.`,
            employmentDurationMonths: tenureMonths,
            monthlySalary,
            maxEligibleAmount,
            activeLoansCount,
            currentOutstanding,
            policy
          };
        }
      }
    }

    return {
      isEligible: true,
      employmentDurationMonths: tenureMonths,
      monthlySalary,
      maxEligibleAmount,
      activeLoansCount,
      currentOutstanding,
      policy
    };
  };

  const submitLoanRequest = async (
    requestData: Omit<LoanRecord, 'id' | 'requestedDate' | 'status' | 'outstandingBalance' | 'repaymentSchedule' | 'auditLogs'>
  ): Promise<{ success: boolean; message: string; loanId?: string }> => {
    const eligibility = calculateEmployeeLoanEligibility(requestData.employeeId, requestData.policyId);
    if (!eligibility.isEligible) {
      return { success: false, message: eligibility.ineligibleReason || 'Not eligible to submit loan request.' };
    }

    const effectiveLimit = eligibility.maxEligibleAmount;

    if (requestData.requestedAmount > effectiveLimit) {
      return {
        success: false,
        message: `Requested amount cannot exceed your policy eligible limit of ${formatCurrency(effectiveLimit)}.`
      };
    }

    if (requestData.neededByDate) {
      const dateVal = validateRequestDate(requestData.neededByDate);
      if (!dateVal.valid) {
        return { success: false, message: dateVal.error || PAST_DATE_ERROR_MESSAGE };
      }
      if (!eligibility.policy?.allowPreviousPending) {
        const dupCheck = checkDuplicateAdvanceRequest(loanRecords, requestData.employeeId, requestData.neededByDate);
        if (dupCheck.hasDuplicate) {
          return { success: false, message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE };
        }
      }
    }

    const now = new Date();
    const policy = eligibility.policy;
    const isCurrentMonthStart = policy?.deductionStart === 'CURRENT_MONTH';
    const startOffset = isCurrentMonthStart ? 0 : 1;
    const firstDeductionDate = new Date(now.getFullYear(), now.getMonth() + startOffset, 1);
    const defaultDeductionMonth = firstDeductionDate.toLocaleString('en-US', { month: 'short', year: 'numeric' });
    const deductionStartMonth = requestData.deductionStartMonth || defaultDeductionMonth;

    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timestamp = `${dateStr} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const uniqueSuffix = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
    const loanId = `ADV-${now.getFullYear()}-${uniqueSuffix}`;
    const isFullOnly = policy?.repaymentType === 'FULL';
    const maxPolicyMonths = Math.max(1, toNum(policy?.maxRepaymentMonths) || 6);
    const months = isFullOnly ? 1 : Math.min(Math.max(1, toNum(requestData.installmentMonths) || 1), maxPolicyMonths);
    const monthlyEMI = Math.round(requestData.requestedAmount / months);

    const schedule: LoanRepaymentInstallment[] = Array.from({ length: months }).map((_, idx) => {
      const d = new Date(now.getFullYear(), now.getMonth() + startOffset + idx, 1);
      const periodMonth = d.toLocaleString('en-US', { month: 'short', year: 'numeric' });
      const scheduledAmount = idx === months - 1 ? requestData.requestedAmount - (monthlyEMI * (months - 1)) : monthlyEMI;
      return {
        installmentNumber: idx + 1,
        periodMonth,
        scheduledAmount,
        actualDeducted: 0,
        remainingBalance: Math.max(0, requestData.requestedAmount - (monthlyEMI * (idx + 1))),
        status: 'Pending'
      };
    });

    const newRecord: LoanRecord = {
      ...requestData,
      id: loanId,
      requestedDate: dateStr,
      status: 'Pending',
      installmentMonths: months,
      monthlyDeduction: monthlyEMI,
      deductionStartMonth,
      outstandingBalance: 0,
      repaymentSchedule: schedule,
      auditLogs: [
        {
          id: `LOG-${Date.now()}-1`,
          loanId,
          action: 'Loan Requested',
          performedBy: `${requestData.employeeName} (${requestData.employeeId})`,
          performedByRole: currentUser.role,
          timestamp,
          notes: `Requested ${formatCurrency(requestData.requestedAmount)} for ${months} ${months === 1 ? 'month' : 'months'} (EMI: ${formatCurrency(monthlyEMI)}/mo). Reason: ${requestData.purpose}`
        }
      ]
    };

    lastLoanRecordMutationAtRef.current = Date.now();
    let persistedRecord: LoanRecord = newRecord;
    try {
      const saved = await submitAdvanceSalaryApi(
        {
          ...newRecord,
          companyId: activeCompanyId,
        },
        { companyId: activeCompanyId, idempotencyKey: loanId }
      );
      if (saved && saved.id) {
        persistedRecord = saved;
      }
      setLoanRecords(prev => [persistedRecord, ...prev.filter(r => r.id !== persistedRecord.id && r.id !== loanId)]);
      setLoanRecordsError(null);
      await refreshLoanRecords();
    } catch (err: any) {
      const msg = err?.message || 'Unable to save Advance Salary request to the server.';
      if (err?.status === 404 || msg.includes('HTTP 404')) {
        const ok = await persistMergedLoanRecords(
          [newRecord],
          [newRecord, ...loanRecords.filter(r => r.id !== newRecord.id)]
        );
        if (!ok) {
          return { success: false, message: 'Unable to save Advance Salary request to the database. Please try again.' };
        }
      } else {
        return { success: false, message: msg };
      }
    }

    const reqCodeLower = String(requestData.employeeId || '').trim().toLowerCase();
    const applicantEmp = employees.find(
      e =>
        String(e.employeeId || '').trim().toLowerCase() === reqCodeLower ||
        String(e.id || '').trim().toLowerCase() === reqCodeLower
    );
    const approvers = resolveApproversForRequest({
      employee: applicantEmp,
      module: 'advance_salary',
      stage: 1,
      allEmployees: employees
    });

    pushSharedNotification({
      title: 'New Advance / Loan Request',
      message: `${persistedRecord.employeeName} (${persistedRecord.employeeId}) requested an advance salary of ${formatCurrency(persistedRecord.requestedAmount)} (${months} ${months === 1 ? 'month' : 'months'}). Reason: ${persistedRecord.purpose}`,
      priority: 'Important',
      category: 'Advance Salary',
      link: 'advance_salary',
      module: 'advance_salary',
      recordId: persistedRecord.id,
      eventType: 'SUBMITTED',
      actionRequired: true,
      actionStatus: 'Pending',
      targetEmployeeIds: approvers.targetEmployeeIds,
      targetRoles: approvers.targetRoles,
      metadata: { amount: persistedRecord.requestedAmount, months }
    });

    notificationToastManager.showToast({
      id: `toast-${Date.now()}`,
      title: 'Advance Salary Requested',
      message: `Your request for ${formatCurrency(persistedRecord.requestedAmount)} has been submitted for approval (${approvers.approverDescription}).`,
      priority: 'Normal',
      category: 'Advance Salary'
    });

    return {
      success: true,
      message: 'Advance Salary / Loan request submitted successfully.',
      loanId: persistedRecord.id
    };
  };

  const reviewLoanRequest = async (id: string, options: {
    action: 'Approve' | 'Reject';
    approvedAmount?: number;
    approvedMonths?: number;
    monthlyDeduction?: number;
    deductionStartMonth?: string;
    internalHrNotes?: string;
    employeeVisibleNotes?: string;
    rejectionReason?: string;
  }): Promise<{ success: boolean; message?: string }> => {
    const isCEOApprover = isCeoRole(currentUser);
    const isHRApprover = isHrRole(currentUser);

    const approvalRule = activeLoanPolicy?.approvalBy || 'HR_OR_CEO';
    const canApprove =
      approvalRule === 'CEO'
        ? isCEOApprover
        : (isCEOApprover || isHRApprover);

    if (!canApprove) {
      const msg = approvalRule === 'CEO'
        ? 'Advance salary requests can be approved or rejected strictly by the CEO only per active policy.'
        : 'Advance salary requests can be approved or rejected only by authorized HR or CEO.';
      addNotification({
        title: 'Approval Permission Required',
        message: msg,
        priority: 'Important',
        category: 'Payroll'
      });
      return { success: false, message: msg };
    }

    lastLoanRecordMutationAtRef.current = Date.now();
    try {
      const updatedRec = await reviewAdvanceSalaryApi(id, options, { companyId: activeCompanyId });
      setLoanRecords(prev => prev.map(r => (r.id === id ? updatedRec : r)));
      await refreshLoanRecords();
      const approverRoleLabel = isCEOApprover ? 'CEO' : 'HR';
      if (options.action === 'Approve') {
        addNotification({
          title: `${approverRoleLabel} Approved Advance Salary`,
          message: `${approverRoleLabel} approved advance salary request for ${updatedRec.employeeName} (${formatCurrency(updatedRec.approvedAmount || updatedRec.requestedAmount)}). Ready for payment distribution.`,
          priority: 'Important',
          category: 'Payroll',
          targetRoles: ['ACCOUNTS', 'Finance Manager']
        });
        addNotification({
          title: 'Advance Salary Approved',
          message: `Your advance salary request for ${formatCurrency(updatedRec.approvedAmount || updatedRec.requestedAmount)} has been approved by ${approverRoleLabel} and queued for payment distribution.`,
          priority: 'Normal',
          category: 'Payroll',
          targetEmployeeIds: [updatedRec.employeeId]
        });
      } else {
        addNotification({
          title: 'Advance Salary Rejected',
          message: `Your advance salary request was rejected by ${approverRoleLabel}. Reason: ${updatedRec.rejectionReason || options.rejectionReason || ''}`,
          priority: 'Important',
          category: 'Payroll',
          targetEmployeeIds: [updatedRec.employeeId]
        });
      }
      return { success: true };
    } catch (err: any) {
      const msg = err?.message || 'Unable to update advance salary review.';
      setLoanRecordsError(msg);
      return { success: false, message: msg };
    }
  };

  const disburseLoan = async (id: string, details: {
    disbursedDate: string;
    disbursedAmount: number;
    paymentMode: 'NEFT' | 'IMPS' | 'Cheque' | 'Cash' | 'Bank Transfer' | 'UPI';
    transactionRef?: string;
    notes?: string;
    paymentProofUrl?: string;
  }): Promise<{ success: boolean; message?: string }> => {
    lastLoanRecordMutationAtRef.current = Date.now();
    try {
      const updatedRec = await disburseAdvanceSalaryApi(id, details, {
        companyId: activeCompanyId,
        idempotencyKey: details.transactionRef || `DISB-${id}`,
      });
      setLoanRecords(prev => prev.map(r => (r.id === id ? updatedRec : r)));
      await refreshLoanRecords();
      if (updatedRec.employeeId) {
        addNotification({
          title: 'Advance Salary Disbursed',
          message: `Your advance salary payment of ${formatCurrency(details.disbursedAmount)} has been disbursed via ${details.paymentMode}.`,
          priority: 'Normal',
          category: 'Payroll',
          targetEmployeeIds: [updatedRec.employeeId]
        });
        addNotification({
          title: 'Payment Disbursed by Accounts',
          message: `Advance salary of ${formatCurrency(details.disbursedAmount)} disbursed by Accounts for ${updatedRec.employeeName}.`,
          priority: 'Normal',
          category: 'Payroll',
          targetRoles: ['CEO', 'Super Admin']
        });
      }
      return { success: true };
    } catch (err: any) {
      const msg = err?.message || 'Unable to disburse advance salary.';
      setLoanRecordsError(msg);
      return { success: false, message: msg };
    }
  };

  const recordManualRepayment = async (id: string, repayment: {
    amount: number;
    repaymentDate: string;
    paymentMode: 'Cash' | 'Bank Transfer' | 'Cheque' | 'UPI' | 'NEFT' | 'Other';
    referenceNumber?: string;
    notes?: string;
  }): Promise<{ success: boolean; message?: string }> => {
    lastLoanRecordMutationAtRef.current = Date.now();
    try {
      const updatedRec = await recordAdvanceRepaymentApi(id, repayment, {
        companyId: activeCompanyId,
        idempotencyKey: repayment.referenceNumber || `REP-${id}-${repayment.repaymentDate}-${repayment.amount}`,
      });
      setLoanRecords(prev => prev.map(r => (r.id === id ? updatedRec : r)));
      await refreshLoanRecords();
      return { success: true };
    } catch (err: any) {
      const msg = err?.message || 'Unable to record repayment.';
      setLoanRecordsError(msg);
      return { success: false, message: msg };
    }
  };

  const updateCompanyInfo = async (info: Partial<CompanyInfo>): Promise<CompanyInfo> => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const activeCid = String(currentUser.company_id || currentUser.companyId || 'company-a').trim() || 'company-a';
    const settingKey = activeCid === 'company-a' ? 'company_info' : `company_info_${activeCid}`;
    const localKey = `vrm_hrms_company_info_${activeCid}`;

    const currentBase =
      companyInfo ||
      (activeCid === 'company-a'
        ? COMPANY_A_PROFILE
        : activeCid === 'company-b'
          ? COMPANY_B_PROFILE
          : buildBlankTenantCompanyProfile(activeCid));
    const updated: CompanyInfo = {
      ...currentBase,
      ...info,
      company_id: activeCid,
      updatedAt: new Date().toISOString(),
      updatedBy: userDisplayName
    };

    setCompanyInfo(updated);

    try {
      localStorage.setItem(localKey, JSON.stringify(updated));
      if (activeCid === 'company-a') {
        localStorage.setItem('vrm_hrms_company_info', JSON.stringify(updated));
      }
    } catch (e) {
      console.warn('Failed to save company info to localStorage:', e);
    }

    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: 'COMP-ROOT',
      policyName: updated.companyName || 'Company Details',
      action: 'EDIT',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: 'Company general details and profile updated.',
      oldValues: currentBase,
      newValues: updated
    });

    try {
      await supabaseDirect.saveCompanySetting(settingKey, updated);
    } catch (err) {
      console.warn('Failed to save company setting to VPS database:', err);
    }

    if (updated.companyCode) {
      setBusinessSettings(bPrev => ({
        ...bPrev,
        employeeCodePrefix: updated.companyCode!,
        employeeCodeSample: `${updated.companyCode}-001`
      }));
    }

    return updated;
  };

  const switchCompany = (companyId: string) => {
    const targetCompanyId = String(companyId || '').trim();
    if (!targetCompanyId) return;
    const prevCompanyId = currentUser?.company_id || currentUser?.companyId || authService.getActiveCompanyId();

    const applyTenantStateReset = (resolvedUser?: Partial<User>) => {
      clearTenantLocalStorageCaches(prevCompanyId);
      isCloudInitialized.current = false;
      fullAttendanceLoadedRef.current = false;
      lastSyncFingerprintRef.current = {};
      heavySettingsCacheRef.current = {};
      heavySettingsUpdatedAtRef.current = {};
      recentServerPunchesRef.current.clear();

      setEmployees([]);
      setAttendanceRecords([]);
      setFaceLogs([]);
      setLeaveRequests([]);
      setShiftRequests([]);
      setTasks([]);
      setEnhancedTasks([]);
      setJobOpenings([]);
      setCandidates([]);
      setPerformanceScores([]);
      setExpenses([]);
      setPayrollRecords([]);
      setAssets([]);
      setNotifications([]);
      setSharedNotifications([]);
      setFieldAssignments([]);
      setTripSessions([]);
      setTrackingAlerts([]);

      if (resolvedUser) {
        updateCurrentUser(resolvedUser);
      }
      if (targetCompanyId === 'company-a') {
        setCompanyInfo({ ...COMPANY_A_PROFILE });
      } else {
        setCompanyInfo(prev => ({ ...prev, id: targetCompanyId, company_id: targetCompanyId } as any));
      }
    };

    if (authService.getToken()) {
      void authService
        .switchCompany(targetCompanyId)
        .then(({ user }) => {
          applyTenantStateReset({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role as any,
            employeeId: user.employeeId,
            department: user.department,
            designation: user.designation,
            company_id: user.company_id || targetCompanyId,
            companyId: user.companyId || user.company_id || targetCompanyId,
          });
        })
        .catch((err) => {
          console.error('[switchCompany] Backend tenant switch rejected:', err);
        });
      return;
    }

    applyTenantStateReset({ company_id: targetCompanyId, companyId: targetCompanyId });
  };


  const addCompanyBranch = (branch: Omit<CompanyBranch, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = new Date().toISOString();
    const newBranch: CompanyBranch = {
      ...branch,
      id: `BR-${Date.now()}`,
      createdAt: now,
      updatedAt: now
    };
    setCompanyBranches(prev => {
      const updated = [...prev, newBranch];
      supabaseDirect.saveCompanySetting('company_branches', updated);
      return updated;
    });
    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: newBranch.id,
      policyName: newBranch.branchName,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Created new branch: ${newBranch.branchName} (${newBranch.branchCode}).`
    });
  };

  const updateCompanyBranch = (id: string, updates: Partial<CompanyBranch>) => {
    setCompanyBranches(prev => {
      const updated = prev.map(b => {
        if (b.id === id) {
          const u = { ...b, ...updates, updatedAt: new Date().toISOString() };
          addPolicyAuditLog({
            policyCategory: 'Company Details',
            policyId: id,
            policyName: u.branchName,
            action: 'EDIT',
            performedBy: currentUser.name,
            performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
            changeSummary: `Updated branch details for ${u.branchName}.`
          });
          return u;
        }
        return b;
      });
      supabaseDirect.saveCompanySetting('company_branches', updated);
      return updated;
    });
  };

  const deleteCompanyBranch = (id: string) => {
    const target = companyBranches.find(b => b.id === id);
    setCompanyBranches(prev => {
      const updated = prev.filter(b => b.id !== id);
      supabaseDirect.saveCompanySetting('company_branches', updated);
      return updated;
    });
    if (target) {
      addPolicyAuditLog({
        policyCategory: 'Company Details',
        policyId: id,
        policyName: target.branchName,
        action: 'DEACTIVATE',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: `Removed branch: ${target.branchName}.`
      });
    }
  };

  const dedupeStringList = (list?: string[]): string[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const res: string[] = [];
    for (const item of list) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        res.push(clean);
      }
    }
    return res;
  };

  const updateOrgStructure = (structure: Partial<OrganizationStructure>) => {
    const cleanedDepartments = structure.departments ? dedupeStringList(structure.departments) : undefined;
    const cleanedDesignations = structure.designations ? dedupeStringList(structure.designations) : undefined;
    const cleanedEmpTypes = structure.employmentTypes ? dedupeStringList(structure.employmentTypes) : undefined;
    const cleanedLocations = structure.workLocations ? dedupeStringList(structure.workLocations) : undefined;

    setOrgStructure(prev => {
      const nextOrg: OrganizationStructure = {
        ...prev,
        ...structure,
        departments: dedupeStringList(cleanedDepartments ?? prev.departments),
        designations: dedupeStringList(cleanedDesignations ?? prev.designations),
        employmentTypes: dedupeStringList(cleanedEmpTypes ?? prev.employmentTypes),
        workLocations: dedupeStringList(cleanedLocations ?? prev.workLocations),
        reportingManagers: structure.reportingManagers ?? prev.reportingManagers,
        teams: structure.teams ?? prev.teams
      };
      supabaseDirect.saveCompanySetting('org_structure', nextOrg);
      return nextOrg;
    });

    // Cloud-persist newly added departments to Supabase departments table
    if (cleanedDepartments && Array.isArray(cleanedDepartments)) {
      cleanedDepartments.forEach(deptName => {
        if (deptName && deptName.trim()) {
          supabaseDirect.insertDepartment(deptName.trim());
        }
      });
    }

    // Synchronize departments (DepartmentItem[]) with orgStructure.departments
    if (cleanedDepartments) {
      setDepartments(prev => {
        const existingMap = new Map(prev.map(d => [d.name.trim().toLowerCase(), d]));
        const updated = cleanedDepartments.map(name => {
          const lower = name.trim().toLowerCase();
          if (existingMap.has(lower)) return existingMap.get(lower)!;
          return {
            id: `dept-${lower.replace(/[^a-z0-9]/g, '-')}`,
            name,
            code: name.substring(0, 4).toUpperCase(),
            headName: 'Unassigned',
            headId: '',
            employeeCount: 0,
            budget: 0
          };
        });
        supabaseDirect.saveCompanySetting('departments_data', updated);
        return updated;
      });
    }

    // Synchronize designations (DesignationItem[]) with orgStructure.designations
    if (cleanedDesignations) {
      setDesignations(prev => {
        const existingMap = new Map(prev.map(d => [d.title.trim().toLowerCase(), d]));
        return cleanedDesignations.map(title => {
          const lower = title.trim().toLowerCase();
          if (existingMap.has(lower)) return existingMap.get(lower)!;
          return {
            id: `desig-${lower.replace(/[^a-z0-9]/g, '-')}`,
            title,
            department: 'All Departments',
            level: 'Staff'
          };
        });
      });
    }
  };

  const editDepartment = (oldName: string, newName: string) => {
    if (!newName.trim() || oldName === newName) return;
    const cleanNew = newName.trim();
    const oldTarget = oldName.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        departments: dedupeStringList(prev.departments.map(d => d.trim().toLowerCase() === oldTarget ? cleanNew : d))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
    setDepartments(prev => {
      const updated = prev.map(d => d.name.trim().toLowerCase() === oldTarget ? { ...d, name: cleanNew, code: cleanNew.substring(0, 4).toUpperCase() } : d);
      supabaseDirect.saveCompanySetting('departments_data', updated);
      return updated;
    });
    // Cascade to existing employees
    setEmployees(prev => prev.map(emp => (emp.department || '').trim().toLowerCase() === oldTarget ? { ...emp, department: cleanNew } : emp));
    supabaseDirect.updateDepartment(oldName, cleanNew);
    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: `dept-${cleanNew.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      policyName: `Department: ${cleanNew}`,
      action: 'EDIT',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Renamed department from "${oldName}" to "${cleanNew}".`
    });
  };

  const removeOrgDepartment = (name: string) => {
    const targetClean = name.trim().toLowerCase();
    setOrgStructure(prev => {
      const filtered = prev.departments.filter(d => d.trim().toLowerCase() !== targetClean);
      const updated = {
        ...prev,
        departments: dedupeStringList(filtered)
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
    setDepartments(prev => {
      const filtered = prev.filter(d => d.name.trim().toLowerCase() !== targetClean);
      supabaseDirect.saveCompanySetting('departments_data', filtered);
      return filtered;
    });
    supabaseDirect.deleteDepartment(name);
    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: `dept-${targetClean.replace(/[^a-z0-9]/g, '-')}`,
      policyName: `Department: ${name}`,
      action: 'DEACTIVATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Removed department "${name}".`
    });
  };

  const editDesignation = (oldTitle: string, newTitle: string) => {
    if (!newTitle.trim() || oldTitle === newTitle) return;
    const cleanNew = newTitle.trim();
    const oldTarget = oldTitle.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        designations: dedupeStringList(prev.designations.map(d => d.trim().toLowerCase() === oldTarget ? cleanNew : d))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
    setDesignations(prev => prev.map(d => d.title.trim().toLowerCase() === oldTarget ? { ...d, title: cleanNew } : d));
    // Cascade to existing employees
    setEmployees(prev => prev.map(emp => (emp.designation || '').trim().toLowerCase() === oldTarget ? { ...emp, designation: cleanNew } : emp));
    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: `desig-${cleanNew.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      policyName: `Designation: ${cleanNew}`,
      action: 'EDIT',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Renamed designation from "${oldTitle}" to "${cleanNew}".`
    });
  };

  const removeOrgDesignation = (title: string) => {
    const cleanTitle = title.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        designations: dedupeStringList(prev.designations.filter(d => d.trim().toLowerCase() !== cleanTitle))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
    setDesignations(prev => prev.filter(d => d.title.trim().toLowerCase() !== cleanTitle));
    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: `desig-${cleanTitle.replace(/[^a-z0-9]/g, '-')}`,
      policyName: `Designation: ${title}`,
      action: 'DEACTIVATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Removed designation "${title}".`
    });
  };

  const editEmploymentType = (oldType: string, newType: string) => {
    if (!newType.trim() || oldType === newType) return;
    const cleanNew = newType.trim();
    const oldTarget = oldType.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        employmentTypes: dedupeStringList(prev.employmentTypes.map(t => t.trim().toLowerCase() === oldTarget ? cleanNew : t))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
    setEmployees(prev => prev.map(emp => (emp.employmentType || '').trim().toLowerCase() === oldTarget ? { ...emp, employmentType: cleanNew as any } : emp));
  };

  const removeOrgEmploymentType = (type: string) => {
    const cleanType = type.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        employmentTypes: dedupeStringList(prev.employmentTypes.filter(t => t.trim().toLowerCase() !== cleanType))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
  };

  const editWorkLocation = (oldLoc: string, newLoc: string) => {
    if (!newLoc.trim() || oldLoc === newLoc) return;
    const cleanNew = newLoc.trim();
    const oldTarget = oldLoc.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        workLocations: dedupeStringList(prev.workLocations.map(l => l.trim().toLowerCase() === oldTarget ? cleanNew : l))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
  };

  const removeOrgWorkLocation = (loc: string) => {
    const cleanLoc = loc.trim().toLowerCase();
    setOrgStructure(prev => {
      const updated = {
        ...prev,
        workLocations: dedupeStringList(prev.workLocations.filter(l => l.trim().toLowerCase() !== cleanLoc))
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
  };

  const loadCompanyPreset = (preset: 'VRM' | 'BLANK') => {
    if (preset === 'VRM') {
      setCompanyInfo(INITIAL_COMPANY_INFO);
      setCompanyBranches(INITIAL_COMPANY_BRANCHES);
      setOrgStructure(INITIAL_ORG_STRUCTURE);
      setDepartments(INITIAL_DEPTS);
      setDesignations(INITIAL_DESIGNATIONS);
      setMasterAttendancePolicies(DEFAULT_MASTER_ATTENDANCE_POLICIES);
      setMasterLeavePolicies(DEFAULT_MASTER_LEAVE_POLICIES);
      setPayrollSettingsConfig(INITIAL_PAYROLL_CONFIG);
      setLoanPolicies(DEFAULT_LOAN_POLICIES);
      setGeofenceConfig(INITIAL_GEOFENCE_CONFIG);
      try {
        localStorage.removeItem('vrm_hrms_company_info');
        localStorage.removeItem('vrm_hrms_company_branches');
        localStorage.removeItem('vrm_hrms_org_structure');
        localStorage.removeItem('vrm_hrms_departments');
        localStorage.removeItem('vrm_hrms_designations');
        localStorage.removeItem('vrm_hrms_master_attendance_policies');
        localStorage.removeItem('vrm_hrms_master_leave_policies');
        localStorage.removeItem('vrm_hrms_payroll_settings_config');
        localStorage.removeItem('vrm_hrms_loan_policies');
        localStorage.removeItem('vrm_hrms_geofence_config');
      } catch { }
    } else {
      const blankCompany: CompanyInfo = {
        logoUrl: '',
        companyName: '',
        legalCompanyName: '',
        companyType: 'Private Limited',
        industry: '',
        registrationNumber: '',
        gstNumber: '',
        panNumber: '',
        cinNumber: '',
        website: '',
        officialEmail: '',
        officialPhone: '',
        ownerName: '',
        authorizedSignatoryName: '',
        authorizedSignatoryDesignation: '',
        signatureImageUrl: '',
        stampImageUrl: '',
        createdAt: new Date().toISOString(),
        createdBy: currentUser.name,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser.name
      };
      const blankOrg: OrganizationStructure = {
        departments: [],
        designations: [],
        employmentTypes: [],
        workLocations: [],
        reportingManagers: [],
        teams: []
      };
      setCompanyInfo(blankCompany);
      setOrgStructure(blankOrg);
      updateOrgStructure(blankOrg);
    }
  };

  // Attendance Policies Direct Synchronizer
  const syncMasterAttendancePoliciesState = (updated: AttendancePolicy[]) => {
    setMasterAttendancePolicies(updated);
    try {
      localStorage.setItem('vrm_hrms_master_attendance_policies_persistent', JSON.stringify(updated));
    } catch { }
    supabaseDirect.saveCompanySetting('master_attendance_policies_data', updated).catch(err => {
      console.warn('[HRMSContext] Failed saving master_attendance_policies_data:', err);
    });
  };

  const addMasterAttendancePolicy = (policy: Omit<AttendancePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const newPolicy: AttendancePolicy = {
      ...policy,
      id: `AP-${Date.now()}`,
      version: 1,
      createdAt: now,
      createdBy: userDisplayName,
      updatedAt: now,
      updatedBy: userDisplayName
    };
    const updated = [newPolicy, ...masterAttendancePolicies.filter(p => p.id !== newPolicy.id)];
    syncMasterAttendancePoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Attendance & Time',
      policyId: newPolicy.id,
      policyName: newPolicy.policyName,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Created attendance policy "${newPolicy.policyName}" with ${newPolicy.lateRuleType} late rule.`
    });
  };

  const updateMasterAttendancePolicy = (id: string, updates: Partial<AttendancePolicy>) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let targetUpdated: AttendancePolicy | null = null;
    const updated = masterAttendancePolicies.map(p => {
      if (p.id === id) {
        const next = {
          ...p,
          ...updates,
          version: p.version + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: userDisplayName
        };
        targetUpdated = next;
        return next;
      }
      return p;
    });
    syncMasterAttendancePoliciesState(updated);
    if (targetUpdated) {
      addPolicyAuditLog({
        policyCategory: 'Attendance & Time',
        policyId: id,
        policyName: (targetUpdated as any).policyName,
        action: 'EDIT',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: `Updated attendance policy "${(targetUpdated as any).policyName}" (version ${(targetUpdated as any).version}).`
      });
    }
  };

  const archiveMasterAttendancePolicy = (id: string) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let policyName = '';
    const updated = masterAttendancePolicies.map(p => {
      if (p.id === id) {
        policyName = p.policyName;
        return { ...p, status: 'Archived' as const, updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
      }
      return p;
    });
    syncMasterAttendancePoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Attendance & Time',
      policyId: id,
      policyName,
      action: 'ARCHIVE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Archived attendance policy "${policyName}". Historical payroll records preserved.`
    });
  };

  const toggleMasterAttendancePolicyStatus = (id: string) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let policyName = '';
    let nextStatus: 'Active' | 'Inactive' = 'Active';
    const updated = masterAttendancePolicies.map(p => {
      if (p.id === id) {
        policyName = p.policyName;
        nextStatus = p.status === 'Active' ? 'Inactive' : 'Active';
        return { ...p, status: nextStatus, updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
      }
      return p;
    });
    syncMasterAttendancePoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Attendance & Time',
      policyId: id,
      policyName,
      action: nextStatus === 'Active' ? 'ACTIVATE' : 'DEACTIVATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `${nextStatus === 'Active' ? 'Activated' : 'Deactivated'} attendance policy "${policyName}".`
    });
  };

  const deleteMasterAttendancePolicy = (id: string) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const policyToDelete = masterAttendancePolicies.find(p => p.id === id);
    const updated = masterAttendancePolicies.filter(p => p.id !== id);
    syncMasterAttendancePoliciesState(updated);
    if (policyToDelete) {
      addPolicyAuditLog({
        policyCategory: 'Attendance & Time',
        policyId: id,
        policyName: policyToDelete.policyName,
        action: 'DELETE',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: `Deleted attendance policy "${policyToDelete.policyName}". Historical attendance and payroll data preserved.`
      });
    }
  };

  // Missed Attendance Correction Flow
  const submitAttendanceCorrection = (req: Omit<AttendanceCorrectionRequest, 'id' | 'submittedAt' | 'status'>) => {
    const newReq: AttendanceCorrectionRequest = {
      ...req,
      id: `ACR-${Date.now()}`,
      submittedAt: new Date().toISOString(),
      status: 'Pending'
    };
    setAttendanceCorrections(prev => [newReq, ...prev]);

    // 1. Notify approvers (CEO & HR) across accounts on their own login
    pushSharedNotification({
      title: 'Attendance Correction Submitted',
      message: `${req.employeeName} (${req.employeeId}) submitted an attendance correction request for ${formatDateDDMMYYYY(req.date)}.`,
      priority: 'Important',
      category: 'Attendance',
      link: 'attendance',
      targetRoles: ['CEO', 'HR']
    });

    // 2. Local feedback for applicant
    addNotification({
      title: 'Correction Request Submitted',
      message: `Your attendance correction request for ${formatDateDDMMYYYY(req.date)} has been submitted and is pending HR / CEO review.`,
      priority: 'Normal',
      category: 'Attendance',
      link: 'attendance'
    });

    triggerToast('Attendance correction request submitted to HR for review.');
  };

  const reviewAttendanceCorrection = (
    id: string,
    decision: 'Approved' | 'Rejected',
    comment?: string,
    adjustedTime?: { checkIn?: string; checkOut?: string }
  ) => {
    const target = attendanceCorrections.find(c => c.id === id);
    if (!target) return;

    const reviewerName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : 'HR'})`;
    const now = new Date().toISOString();

    setAttendanceCorrections(prev => prev.map(c => {
      if (c.id === id) {
        return {
          ...c,
          status: decision,
          reviewedBy: reviewerName,
          reviewedAt: now,
          hrComment: comment || (decision === 'Approved' ? 'Approved by HR' : 'Rejected by HR'),
          adjustedCheckIn: adjustedTime?.checkIn || c.requestedCheckIn,
          adjustedCheckOut: adjustedTime?.checkOut || c.requestedCheckOut
        };
      }
      return c;
    }));

    const checkInVal = adjustedTime?.checkIn || target.requestedCheckIn || '09:30';
    const checkOutVal = adjustedTime?.checkOut || target.requestedCheckOut || '18:30';
    const targetEmpObj = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);

    // 1. Notify strictly and ONLY the applicant employee
    pushSharedNotification({
      title: decision === 'Approved' ? 'Attendance Correction Approved' : 'Attendance Correction Rejected',
      message: decision === 'Approved'
        ? `Your attendance correction request for ${formatDateDDMMYYYY(target.date)} was approved by ${reviewerName}. Check-In: ${checkInVal}, Check-Out: ${checkOutVal}.`
        : `Your attendance correction request for ${formatDateDDMMYYYY(target.date)} was rejected by ${reviewerName}.${comment ? ` Reason: ${comment}` : ''}`,
      priority: decision === 'Approved' ? 'Normal' : 'Urgent',
      category: 'Attendance',
      link: 'attendance',
      targetEmployeeIds: [target.employeeId, target.employeeName, targetEmpObj?.id, targetEmpObj?.email].filter(Boolean) as string[]
    });

    // 2. Local notification for the reviewer
    addNotification({
      title: decision === 'Approved' ? 'Attendance Correction Approved' : 'Attendance Correction Rejected',
      message: decision === 'Approved'
        ? `Attendance correction for ${target.employeeName} on ${formatDateDDMMYYYY(target.date)} was approved.`
        : `Attendance correction for ${target.employeeName} on ${formatDateDDMMYYYY(target.date)} was rejected.`,
      priority: decision === 'Approved' ? 'Normal' : 'Urgent',
      category: 'Attendance',
      link: 'attendance'
    });

    // When Approved: The Attendance Record MUST Automatically Update!
    if (decision === 'Approved') {
      setAttendanceRecords(prev => {
        const cleanTargetDate = String(target.date || '').split('T')[0];
        const existingIdx = prev.findIndex(r =>
          r.employeeId === target.employeeId &&
          (String(r.date || '').split('T')[0] === cleanTargetDate || String(r.shiftDate || '').split('T')[0] === cleanTargetDate)
        );
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = {
            ...updated[existingIdx],
            checkIn: checkInVal,
            checkOut: checkOutVal,
            status: 'Present',
            lateStatus: 'On Time',
            method: 'Manual Punch'
          };
          return updated;
        } else {
          // Create new record for the date if not exists
          const newAtt: AttendanceRecord = {
            id: `ATT-${Date.now()}`,
            employeeId: target.employeeId,
            employeeName: target.employeeName,
            department: target.department,
            date: target.date,
            checkIn: checkInVal,
            checkOut: checkOutVal,
            workingHours: 8.5,
            status: 'Present',
            lateStatus: 'On Time',
            location: {
              lat: 13.0827,
              lng: 80.2707,
              address: 'Head Office - Corrected by HR',
              inGeofence: true
            },
            faceVerified: true,
            method: 'Manual Punch'
          };
          return [newAtt, ...prev];
        }
      });

      syncFaceLogsAndEpochWithAttendance(
        target.employeeId,
        target.employeeName,
        target.date,
        checkInVal,
        checkOutVal
      );

      supabaseDirect.upsertAttendanceRecord({
        employee_id: targetEmpObj?.id || target.employeeId,
        date: String(target.date || '').split('T')[0],
        check_in: checkInVal ? localDateTimeToIso(target.date, checkInVal) : null,
        check_out: checkOutVal ? localDateTimeToIso(target.date, checkOutVal) : null,
        working_hours: 8.5,
        status: 'Present',
        late_status: 'On Time',
        method: 'Manual Override',
        shift_date: String(target.date || '').split('T')[0]
      }).catch(() => { });

      triggerToast(`Correction Approved: Attendance for ${target.employeeName} updated to Check-in ${checkInVal}.`);
    } else {
      triggerToast(`Attendance correction request for ${target.employeeName} was rejected.`);
    }
  };

  // Master Leave Policies Direct Synchronizer
  const syncMasterLeavePoliciesState = (updated: MasterLeavePolicy[]) => {
    lastLocalLeavePolicyUpdate.current = Date.now();
    setMasterLeavePolicies(updated);
    try {
      localStorage.setItem('vrm_hrms_master_leave_policies_persistent', JSON.stringify(updated));
    } catch { }
    supabaseDirect.saveCompanySetting('master_leave_policies_data', updated).catch(err => {
      console.warn('[HRMSContext] Failed saving master_leave_policies_data:', err);
    });
  };

  const addMasterLeavePolicy = (policy: Omit<MasterLeavePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser?.name || 'Admin'} (${(currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin'})`;
    const newPolicy: MasterLeavePolicy = {
      ...policy,
      id: `LP-${Date.now()}`,
      version: 1,
      createdAt: now,
      createdBy: userDisplayName,
      updatedAt: now,
      updatedBy: userDisplayName
    };
    const updated = [newPolicy, ...masterLeavePolicies.filter(p => p.id !== newPolicy.id)];
    syncMasterLeavePoliciesState(updated);
    try {
      addPolicyAuditLog({
        policyCategory: 'Leave Management',
        policyId: newPolicy.id,
        policyName: newPolicy.policyName,
        action: 'CREATE',
        performedBy: currentUser?.name || 'Admin',
        performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
        changeSummary: `Created master leave policy "${newPolicy.policyName}" with ${newPolicy.monthlyFreeUnpaidLeaves} free unpaid day(s).`
      });
    } catch { }
    triggerToast(`Created leave policy "${newPolicy.policyName}".`);
  };

  const updateMasterLeavePolicy = (id: string, updates: Partial<MasterLeavePolicy>) => {
    const userDisplayName = `${currentUser?.name || 'Admin'} (${(currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin'})`;
    let updatedPolicyName = '';
    const updated = masterLeavePolicies.map(p => {
      if (p.id === id || String(p.id).trim() === String(id).trim()) {
        const next = {
          ...p,
          ...updates,
          version: (p.version || 1) + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: userDisplayName
        };
        updatedPolicyName = next.policyName;
        try {
          addPolicyAuditLog({
            policyCategory: 'Leave Management',
            policyId: id,
            policyName: next.policyName,
            action: 'EDIT',
            performedBy: currentUser?.name || 'Admin',
            performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
            changeSummary: `Updated leave policy "${next.policyName}" (version ${next.version}).`,
            oldValues: p,
            newValues: next
          });
        } catch { }
        return next;
      }
      return p;
    });
    syncMasterLeavePoliciesState(updated);
    if (updatedPolicyName) {
      triggerToast(`Updated leave policy "${updatedPolicyName}".`);
    }
  };

  const archiveMasterLeavePolicy = (id: string) => {
    const userDisplayName = `${currentUser?.name || 'Admin'} (${(currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin'})`;
    let archivedName = '';
    const updated = masterLeavePolicies.map(p => {
      if (p.id === id || String(p.id).trim() === String(id).trim()) {
        const next: MasterLeavePolicy = { ...p, status: 'Archived', updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
        archivedName = p.policyName;
        try {
          addPolicyAuditLog({
            policyCategory: 'Leave Management',
            policyId: id,
            policyName: p.policyName,
            action: 'ARCHIVE',
            performedBy: currentUser?.name || 'Admin',
            performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
            changeSummary: `Archived leave policy "${p.policyName}". Historical records preserved.`
          });
        } catch { }
        return next;
      }
      return p;
    });
    syncMasterLeavePoliciesState(updated);
    if (archivedName) {
      triggerToast(`Archived leave policy "${archivedName}".`);
    }
  };

  const toggleMasterLeavePolicyStatus = (id: string) => {
    const userDisplayName = `${currentUser?.name || 'Admin'} (${(currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin'})`;
    let toggledName = '';
    let nextStatus = 'Active';
    const updated = masterLeavePolicies.map(p => {
      if (p.id === id || String(p.id).trim() === String(id).trim()) {
        nextStatus = p.status === 'Active' ? 'Inactive' : 'Active';
        const next: MasterLeavePolicy = { ...p, status: nextStatus as any, updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
        toggledName = p.policyName;
        try {
          addPolicyAuditLog({
            policyCategory: 'Leave Management',
            policyId: id,
            policyName: p.policyName,
            action: nextStatus === 'Active' ? 'ACTIVATE' : 'DEACTIVATE',
            performedBy: currentUser?.name || 'Admin',
            performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
            changeSummary: `${nextStatus === 'Active' ? 'Activated' : 'Deactivated'} leave policy "${p.policyName}".`
          });
        } catch { }
        return next;
      }
      return p;
    });
    syncMasterLeavePoliciesState(updated);
    if (toggledName) {
      triggerToast(`${nextStatus === 'Active' ? 'Activated' : 'Deactivated'} policy "${toggledName}".`);
    }
  };

  const deleteMasterLeavePolicy = (id: string) => {
    const cleanId = String(id || '').trim();
    const policyToDelete = masterLeavePolicies.find(p => p.id === cleanId || String(p.id).trim() === cleanId || (cleanId && p.policyName.trim().toLowerCase() === cleanId.toLowerCase()));
    const targetName = policyToDelete?.policyName || cleanId;
    const updated = masterLeavePolicies.filter(p => p.id !== cleanId && String(p.id).trim() !== cleanId && (!cleanId || p.policyName.trim().toLowerCase() !== cleanId.toLowerCase()));

    syncMasterLeavePoliciesState(updated);

    if (policyToDelete) {
      try {
        addPolicyAuditLog({
          policyCategory: 'Leave Management',
          policyId: policyToDelete.id,
          policyName: policyToDelete.policyName,
          action: 'DELETE',
          performedBy: currentUser?.name || 'Admin',
          performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
          changeSummary: `Permanently deleted leave policy "${policyToDelete.policyName}".`
        });
      } catch (err) {
        console.warn('Audit log error on delete:', err);
      }
    }
    triggerToast(`Permanently deleted leave policy "${targetName}".`);
  };

  const resetMasterLeavePoliciesToDefault = () => {
    syncMasterLeavePoliciesState(DEFAULT_MASTER_LEAVE_POLICIES);
    try {
      addPolicyAuditLog({
        policyCategory: 'Leave Management',
        policyId: 'SYSTEM-RESET',
        policyName: 'Standard Company Leave Policies',
        action: 'EDIT',
        performedBy: currentUser?.name || 'Admin',
        performedByRole: (currentUser?.role === 'Super Admin' ? 'CEO' : currentUser?.role) || 'Admin',
        changeSummary: 'Reset leave policies to standard Confirmed (1 Day/Month Paid) and Provisional (1 Paid/3 Months) policies.'
      });
    } catch { }
    triggerToast('Reset leave policies to standard defaults.');
  };

  // ==========================================
  // SANDWICH LEAVE POLICY ENGINE HANDLERS
  // ==========================================
  const createSandwichPolicy = (policyData: Omit<SandwichLeavePolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const newPolicy: SandwichLeavePolicy = {
      ...policyData,
      id: `SLP-${Date.now()}`,
      version: 1,
      createdAt: now,
      createdBy: userDisplayName,
      updatedAt: now,
      updatedBy: userDisplayName
    };

    const updated = [newPolicy, ...sandwichPolicies.filter(p => p.id !== newPolicy.id)];
    syncSandwichPoliciesState(updated);

    addSandwichAuditLog({
      action: 'POLICY_CREATED',
      policyId: newPolicy.id,
      policyName: newPolicy.policyName,
      newValue: {
        sandwichRuleEnabled: newPolicy.sandwichRuleEnabled,
        weeklyOff: newPolicy.countWeeklyOffAsLeave,
        publicHoliday: newPolicy.countPublicHolidayAsLeave,
        condition: newPolicy.sandwichCondition,
        payType: newPolicy.payType,
        applicableLeaveTypes: newPolicy.applicableLeaveTypes
      },
      reason: `Created sandwich leave policy "${newPolicy.policyName}" (v1).`
    });

    addPolicyAuditLog({
      policyCategory: 'Leave Management',
      policyId: newPolicy.id,
      policyName: newPolicy.policyName,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Created sandwich leave policy "${newPolicy.policyName}" (Condition: ${newPolicy.sandwichCondition}).`
    });
  };

  const syncSandwichPoliciesState = (updated: SandwichLeavePolicy[]) => {
    setSandwichPolicies(updated);
    try {
      localStorage.setItem('vrm_hrms_sandwich_policies_persistent', JSON.stringify(updated));
    } catch { }
    supabaseDirect.saveCompanySetting('sandwich_policies_data', updated).catch(() => { });

    // Dynamically recalculate all pending leave requests to reflect the updated sandwich policy
    setLeaveRequests(prevLeaves => {
      let hasChanges = false;
      const recomputed = prevLeaves.map(l => {
        if (l.status !== 'Pending') return l;
        const isWfh = l.leaveType === 'Work From Home' || (l.leaveType && l.leaveType.toLowerCase().includes('wfh'));
        if (isWfh) return l;

        const emp = employees.find(e => e.employeeId === l.employeeId || e.id === l.employeeId) || employees[0] || ({
          id: l.employeeId,
          employeeId: l.employeeId,
          firstName: l.employeeName || 'Staff',
          lastName: '',
          department: l.department || 'General',
          designation: 'Staff',
          workLocation: 'Plant HQ',
          shiftDetails: { weeklyOff: 'Sunday' }
        } as any);

        const calc = calculateSandwichLeave({
          employee: emp,
          leaveType: l.leaveType,
          startDate: l.startDate,
          endDate: l.endDate,
          policies: updated,
          holidays: holidayPolicies,
          existingLeaves: prevLeaves.filter(r => r.id !== l.id),
          weeklyOffSchedule: emp?.shiftDetails?.weeklyOff,
          weeklySchedules: weeklySchedules
        });

        const newDaysCount = calc.totalDays;
        const newSandwichDays = calc.sandwichDays;
        const newIsApplied = calc.isSandwichApplied;
        const newUnpaid = calc.breakdown.filter(b => b.isSandwich && !b.isPaid).length;

        if (
          l.daysCount !== newDaysCount ||
          l.sandwichDays !== newSandwichDays ||
          l.isSandwichApplied !== newIsApplied ||
          !l.sandwichDetails
        ) {
          hasChanges = true;
          if (l.id && !l.id.startsWith('LR-')) {
            supabaseDirect.updateLeaveRequestDaysCount(l.id, newDaysCount).catch(() => { });
          }
          return {
            ...l,
            daysCount: newDaysCount,
            sandwichDetails: calc,
            isSandwichApplied: newIsApplied,
            sandwichDays: newSandwichDays,
            unpaidSandwichDays: newUnpaid,
            paidDaysCount: calc.paidDays,
            unpaidDaysCount: calc.unpaidDays
          };
        }
        return l;
      });

      if (hasChanges) {
        try {
          localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(recomputed));
        } catch { }
        supabaseDirect.saveCompanySetting('leave_requests_data', recomputed).catch(() => { });
        return recomputed;
      }
      return prevLeaves;
    });
  };

  const updateSandwichPolicy = (id: string, updates: Partial<SandwichLeavePolicy>, reason?: string) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;

    const updated = sandwichPolicies.map(p => {
      if (p.id === id) {
        const nextVersion = p.version + 1;
        const updatedPolicy: SandwichLeavePolicy = {
          ...p,
          ...updates,
          version: nextVersion,
          updatedAt: now,
          updatedBy: userDisplayName
        };

        addSandwichAuditLog({
          action: 'POLICY_UPDATED',
          policyId: id,
          policyName: updatedPolicy.policyName,
          oldValue: { version: p.version, ruleEnabled: p.sandwichRuleEnabled, condition: p.sandwichCondition, payType: p.payType },
          newValue: { version: nextVersion, ruleEnabled: updatedPolicy.sandwichRuleEnabled, condition: updatedPolicy.sandwichCondition, payType: updatedPolicy.payType },
          reason: reason || `Updated sandwich leave policy "${updatedPolicy.policyName}" to version ${nextVersion}. Historical records preserved.`
        });

        addPolicyAuditLog({
          policyCategory: 'Leave Management',
          policyId: id,
          policyName: updatedPolicy.policyName,
          action: 'EDIT',
          performedBy: currentUser.name,
          performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
          changeSummary: `Updated sandwich policy "${updatedPolicy.policyName}" to version ${nextVersion}.`,
          oldValues: p,
          newValues: updatedPolicy
        });

        return updatedPolicy;
      }
      return p;
    });

    syncSandwichPoliciesState(updated);
  };

  const archiveSandwichPolicy = (id: string) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;

    const updated = sandwichPolicies.map(p => {
      if (p.id === id) {
        const updatedPolicy: SandwichLeavePolicy = {
          ...p,
          status: 'Archived',
          updatedAt: now,
          updatedBy: userDisplayName
        };

        addSandwichAuditLog({
          action: 'POLICY_ARCHIVED',
          policyId: id,
          policyName: p.policyName,
          reason: `Archived sandwich policy "${p.policyName}". Historical approved records preserved.`
        });

        return updatedPolicy;
      }
      return p;
    });

    syncSandwichPoliciesState(updated);
  };

  const toggleSandwichPolicyStatus = (id: string) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;

    const updated = sandwichPolicies.map(p => {
      if (p.id === id) {
        const nextStatus = p.status === 'Active' ? 'Inactive' : 'Active';
        const updatedPolicy: SandwichLeavePolicy = {
          ...p,
          status: nextStatus,
          updatedAt: now,
          updatedBy: userDisplayName
        };

        addSandwichAuditLog({
          action: nextStatus === 'Active' ? 'POLICY_ACTIVATED' : 'POLICY_DEACTIVATED',
          policyId: id,
          policyName: p.policyName,
          reason: `${nextStatus === 'Active' ? 'Activated' : 'Deactivated'} sandwich leave policy.`
        });

        return updatedPolicy;
      }
      return p;
    });

    syncSandwichPoliciesState(updated);
  };

  const deleteSandwichPolicy = (id: string) => {
    const updated = sandwichPolicies.filter(p => p.id !== id);
    syncSandwichPoliciesState(updated);
  };

  const computeSandwichCalculation = (params: {
    employeeId: string;
    leaveType: string;
    startDate: string;
    endDate: string;
  }): SandwichCalculationResult => {
    const emp = employees.find(e => e.employeeId === params.employeeId || e.id === params.employeeId) || employees[0] || ({
      id: params.employeeId,
      employeeId: params.employeeId,
      firstName: 'Staff',
      lastName: '',
      department: 'General',
      designation: 'Staff',
      workLocation: 'Plant HQ',
      shiftDetails: { weeklyOff: 'Sunday' }
    } as any);

    return calculateSandwichLeave({
      employee: emp,
      leaveType: params.leaveType,
      startDate: params.startDate,
      endDate: params.endDate,
      policies: sandwichPolicies,
      holidays: holidayPolicies,
      existingLeaves: leaveRequests,
      weeklyOffSchedule: emp?.shiftDetails?.weeklyOff,
      weeklySchedules: weeklySchedules
    });
  };


  const overrideSandwichCalculation = (leaveRequestId: string, overrideData: {
    excludedDates?: string[];
    includedDates?: string[];
    adjustedPayType?: SandwichPayType;
    adjustedDaysCount?: number;
    internalReason: string;
  }) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;

    setLeaveRequests(prev => prev.map(l => {
      if (l.id === leaveRequestId) {
        const origSandwichDays = l.sandwichDays || 0;
        const origTotal = l.daysCount;

        let newBreakdown = l.sandwichDetails?.breakdown ? [...l.sandwichDetails.breakdown] : [];
        const excluded = overrideData.excludedDates || [];
        const included = overrideData.includedDates || [];

        newBreakdown = newBreakdown.map(b => {
          if (excluded.includes(b.date)) {
            return {
              ...b,
              isSandwich: false,
              dayType: b.dayType === 'SANDWICH_LEAVE' ? ('WEEKLY_OFF' as const) : b.dayType,
              reason: 'Manually excluded by HR override'
            };
          }
          if (included.includes(b.date)) {
            return {
              ...b,
              isSandwich: true,
              dayType: 'SANDWICH_LEAVE' as const,
              reason: 'Manually included by HR override'
            };
          }
          if (overrideData.adjustedPayType) {
            return {
              ...b,
              isPaid: overrideData.adjustedPayType === 'PAID_LEAVE' ? true : (overrideData.adjustedPayType === 'UNPAID_LEAVE' ? false : b.isPaid)
            };
          }
          return b;
        });

        const newSandwichCount = newBreakdown.filter(b => b.isSandwich).length;
        const appliedCount = newBreakdown.filter(b => b.dayType === 'APPLIED_LEAVE').length;
        const newTotalDays = overrideData.adjustedDaysCount !== undefined ? overrideData.adjustedDaysCount : (appliedCount + newSandwichCount);
        const newUnpaidSandwich = newBreakdown.filter(b => b.isSandwich && !b.isPaid).length;

        const hrOverride: HROverrideDetails = {
          isOverridden: true,
          overriddenBy: userDisplayName,
          overriddenAt: now,
          originalSandwichDays: origSandwichDays,
          originalTotalDays: origTotal,
          adjustedDaysCount: newTotalDays,
          excludedDates: excluded,
          includedDates: included,
          adjustedPayType: overrideData.adjustedPayType,
          internalReason: overrideData.internalReason
        };

        const updatedRequest: LeaveRequest = {
          ...l,
          daysCount: newTotalDays,
          sandwichDays: newSandwichCount,
          unpaidSandwichDays: newUnpaidSandwich,
          isSandwichApplied: newSandwichCount > 0,
          hrOverride,
          sandwichDetails: l.sandwichDetails ? {
            ...l.sandwichDetails,
            sandwichDays: newSandwichCount,
            totalDays: newTotalDays,
            breakdown: newBreakdown,
            payTypeApplied: overrideData.adjustedPayType || l.sandwichDetails.payTypeApplied
          } : undefined
        };

        addSandwichAuditLog({
          action: 'HR_OVERRIDE',
          leaveRequestId,
          employeeId: l.employeeId,
          oldValue: { originalDaysCount: origTotal, originalSandwichDays: origSandwichDays },
          newValue: { adjustedDaysCount: newTotalDays, adjustedSandwichDays: newSandwichCount, excluded, included, payType: overrideData.adjustedPayType },
          reason: overrideData.internalReason
        });

        return updatedRequest;
      }
      return l;
    }));

    triggerToast('HR Override successfully applied to leave calculation.');
  };

  // Payroll Settings Config
  const updatePayrollSettingsConfig = (config: Partial<PayrollSettingsConfig>) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    setPayrollSettingsConfig(prev => {
      const updated = {
        ...prev,
        ...config,
        updatedAt: new Date().toISOString(),
        updatedBy: userDisplayName
      };
      addPolicyAuditLog({
        policyCategory: 'Payroll Settings',
        policyId: 'PAYROLL-MASTER-CONFIG',
        policyName: 'Global Payroll Policy & Components',
        action: 'EDIT',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: 'Updated global payroll components and formula rules.',
        oldValues: prev,
        newValues: updated
      });
      // Direct immediate cloud save
      supabaseDirect.saveCompanySetting('payroll_settings_config', updated);
      return updated;
    });
  };

  const toggleSalaryComponent = (code: string) => {
    setPayrollSettingsConfig(prev => {
      const updated = {
        ...prev,
        components: prev.components.map(c => c.code === code ? { ...c, active: !c.active } : c),
        updatedAt: new Date().toISOString()
      };
      // Direct immediate cloud save
      supabaseDirect.saveCompanySetting('payroll_settings_config', updated);
      return updated;
    });
  };

  // Rewards & Recognition Direct Synchronizer
  const syncRewardPoliciesState = (updated: RewardPolicy[]) => {
    setRewardPolicies(updated);
    supabaseDirect.saveCompanySetting('reward_policies_data', updated).catch(() => { });
  };

  const addRewardPolicy = (policy: Omit<RewardPolicy, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'createdBy' | 'updatedBy'>) => {
    const now = new Date().toISOString();
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    const newPolicy: RewardPolicy = {
      ...policy,
      id: `RP-${Date.now()}`,
      version: 1,
      createdAt: now,
      createdBy: userDisplayName,
      updatedAt: now,
      updatedBy: userDisplayName
    };
    const updated = [newPolicy, ...rewardPolicies.filter(p => p.id !== newPolicy.id)];
    syncRewardPoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Rewards & Recognition',
      policyId: newPolicy.id,
      policyName: newPolicy.rewardName,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Created reward policy "${newPolicy.rewardName}" (${newPolicy.valueType === 'FIXED_AMOUNT' ? formatCurrency(newPolicy.amountValue || 0) : newPolicy.valueType}, Add to Payroll: ${newPolicy.addToPayroll ? 'Yes' : 'No'}).`
    });
  };

  const updateRewardPolicy = (id: string, updates: Partial<RewardPolicy>) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let targetUpdated: RewardPolicy | null = null;
    const updated = rewardPolicies.map(p => {
      if (p.id === id) {
        const next = {
          ...p,
          ...updates,
          version: p.version + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: userDisplayName
        };
        targetUpdated = next;
        return next;
      }
      return p;
    });
    syncRewardPoliciesState(updated);
    if (targetUpdated) {
      addPolicyAuditLog({
        policyCategory: 'Rewards & Recognition',
        policyId: id,
        policyName: (targetUpdated as any).rewardName,
        action: 'EDIT',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: `Updated reward policy "${(targetUpdated as any).rewardName}".`
      });
    }
  };

  const archiveRewardPolicy = (id: string) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let policyName = '';
    const updated = rewardPolicies.map(p => {
      if (p.id === id) {
        policyName = p.rewardName;
        return { ...p, status: 'Archived' as const, updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
      }
      return p;
    });
    syncRewardPoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Rewards & Recognition',
      policyId: id,
      policyName,
      action: 'ARCHIVE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Archived reward policy "${policyName}".`
    });
  };

  const deleteRewardPolicy = (id: string) => {
    const target = rewardPolicies.find(p => p.id === id);
    const updated = rewardPolicies.filter(p => p.id !== id);
    syncRewardPoliciesState(updated);
    if (target) {
      addPolicyAuditLog({
        policyCategory: 'Rewards & Recognition',
        policyId: id,
        policyName: target.rewardName,
        action: 'DELETE',
        performedBy: currentUser.name,
        performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
        changeSummary: `Permanently deleted reward policy "${target.rewardName}".`
      });
    }
  };

  const toggleRewardPolicyStatus = (id: string) => {
    const userDisplayName = `${currentUser.name} (${currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role})`;
    let policyName = '';
    let nextStatus: 'Active' | 'Inactive' = 'Active';
    const updated = rewardPolicies.map(p => {
      if (p.id === id) {
        policyName = p.rewardName;
        nextStatus = p.status === 'Active' ? 'Inactive' : 'Active';
        return { ...p, status: nextStatus, updatedAt: new Date().toISOString(), updatedBy: userDisplayName };
      }
      return p;
    });
    syncRewardPoliciesState(updated);
    addPolicyAuditLog({
      policyCategory: 'Rewards & Recognition',
      policyId: id,
      policyName,
      action: nextStatus === 'Active' ? 'ACTIVATE' : 'DEACTIVATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `${nextStatus === 'Active' ? 'Activated' : 'Deactivated'} reward policy "${policyName}".`
    });
  };

  const grantRewardToEmployee = (grant: Omit<EmployeeRewardRecord, 'id' | 'grantedDate' | 'payrollStatus'>) => {
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const newRecord: EmployeeRewardRecord = {
      ...grant,
      id: `ERR-${Date.now()}`,
      grantedDate: dateStr,
      payrollStatus: 'Pending'
    };
    setEmployeeRewardRecords(prev => {
      const next = [newRecord, ...prev];
      supabaseDirect.saveCompanySetting('employee_rewards_data', next).catch(() => { });
      return next;
    });
    triggerToast(`Award granted: "${grant.rewardName}" for ${grant.employeeName}${grant.addToPayroll ? ' (Queued for Next Payroll)' : ''}!`);
  };

  const [grades, setGrades] = useState<GradeItem[]>(INITIAL_GRADES);

  const [employmentTypes, setEmploymentTypes] = useState<EmploymentTypeItem[]>(INITIAL_EMPLOYMENT_TYPES);

  const [employeeCategories, setEmployeeCategories] = useState<EmployeeCategoryItem[]>(INITIAL_EMPLOYEE_CATEGORIES);

  const [employeeConfig, setEmployeeConfig] = useState<EmployeeConfigSettings>(INITIAL_EMPLOYEE_CONFIG);

  const [approvalWorkflows, setApprovalWorkflows] = useState<ApprovalWorkflowItem[]>(INITIAL_APPROVAL_WORKFLOWS);

  const [notificationTriggers, setNotificationTriggers] = useState<NotificationTriggerConfig[]>(INITIAL_NOTIFICATION_TRIGGERS);

  const [generalSystemConfig, setGeneralSystemConfig] = useState<GeneralSystemConfig>(INITIAL_GENERAL_SYSTEM_CONFIG);

  const [integrationsConfig, setIntegrationsConfig] = useState<IntegrationsConfig>(INITIAL_INTEGRATIONS_CONFIG);

  // Dynamic Performance Score Integration:
  // Dynamically recalculate task completion rates and overall scores from live enhanced tasks
  useEffect(() => {
    setPerformanceScores(prev => prev.map(p => {
      const metrics = calculateEmployeeTaskMetrics(p.employeeId, enhancedTasks);
      if (metrics.totalAssigned === 0) return p;

      const compScore = (metrics.completionRate * taskWeights.taskCompletionWeight) / 100;
      const onTimeScore = (metrics.onTimeCompletionRate * taskWeights.onTimeCompletionWeight) / 100;
      const attScore = (p.attendanceScore * taskWeights.attendanceWeight) / 100;
      const managerScore = ((p.managerRating / 5) * 100 * taskWeights.managerRatingWeight) / 100;
      const goalScore = (p.goalAchievement * taskWeights.goalAchievementWeight) / 100;

      const newOverallScore = Math.min(100, Math.max(0, Math.round(compScore + onTimeScore + attScore + managerScore + goalScore)));

      return {
        ...p,
        taskCompletionRate: metrics.completionRate,
        overallScore: newOverallScore
      };
    }));
  }, [enhancedTasks, taskWeights]);

  // Role Switching Engine supporting all HRMS and Task Management roles
  const switchRole = (newRole: Role) => {
    let name = 'Businz Super Admin';
    let email = 'developer@businz.com';
    let empId = 'EMP-000';
    let dept = 'Management';
    let desig = 'Super Administrator';
    let avatar = '';

    if (newRole === 'Super Admin') {
      name = 'Businz Super Admin';
      email = 'developer@businz.com';
      empId = 'EMP-000';
      dept = 'Management';
      desig = 'Super Administrator';
      avatar = '';
    } else if (newRole === 'CEO' || newRole === 'Management') {
      const ceoEmp = employees.find(e => e.designation?.toLowerCase().includes('ceo') || e.role === 'CEO');
      name = ceoEmp ? `${ceoEmp.firstName} ${ceoEmp.lastName}`.trim() : 'Executive CEO';
      email = ceoEmp?.email || 'ceo@businz.com';
      empId = ceoEmp?.employeeId || 'EMP-CEO';
      dept = ceoEmp?.department || 'Management';
      desig = ceoEmp?.designation || 'CEO';
      avatar = ceoEmp?.avatar || '';
    } else if (newRole === 'HR Admin' || newRole === 'HR Manager' || newRole === 'HR') {
      const hrEmp = employees.find(e => (e.department === 'HR' || e.designation.toLowerCase().includes('hr')) && !e.designation.toLowerCase().includes('ceo'));
      name = hrEmp ? `${hrEmp.firstName} ${hrEmp.lastName}`.trim() : 'HR Manager';
      email = hrEmp?.email || 'hr@businz.com';
      empId = hrEmp?.employeeId || 'EMP-HR';
      dept = 'HR';
      desig = hrEmp?.designation || 'HR Manager';
      avatar = hrEmp?.avatar || '';
    } else if (newRole === 'Department Manager' || newRole === 'Department Head') {
      const mgrEmp = employees.find(e => e.designation.toLowerCase().includes('head') || e.designation.toLowerCase().includes('manager'));
      name = mgrEmp ? `${mgrEmp.firstName} ${mgrEmp.lastName}`.trim() : 'Department Manager';
      email = mgrEmp?.email || 'manager@businz.com';
      empId = mgrEmp?.employeeId || 'EMP-MGR';
      dept = mgrEmp?.department || 'Operations';
      desig = mgrEmp?.designation || 'Department Head';
      avatar = mgrEmp?.avatar || '';
    } else if (newRole === 'Employee' || newRole === 'Assignee') {
      const staffEmp = employees.find(e => !e.designation.toLowerCase().includes('ceo') && !e.designation.toLowerCase().includes('super'));
      name = staffEmp ? `${staffEmp.firstName} ${staffEmp.lastName}`.trim() : 'Staff Employee';
      email = staffEmp?.email || 'employee@businz.com';
      empId = staffEmp?.employeeId || 'EMP-USER';
      dept = staffEmp?.department || 'General';
      desig = staffEmp?.designation || 'Employee';
      avatar = staffEmp?.avatar || '';
    } else if (newRole === 'Finance Manager' || (newRole as string) === 'Accounts' || newRole === 'Responsible Person' || newRole === 'Manager') {
      const finEmp = employees.find(e => e.department === 'Finance' || e.department === 'Accounts' || e.designation.toLowerCase().includes('account') || e.designation.toLowerCase().includes('finance'));
      name = finEmp ? `${finEmp.firstName} ${finEmp.lastName}`.trim() : 'Finance & Accounts Manager';
      email = finEmp?.email || 'accounts@businz.com';
      empId = finEmp?.employeeId || 'EMP-ACC';
      dept = finEmp?.department || 'Accounts';
      desig = finEmp?.designation || 'Finance Manager';
      avatar = finEmp?.avatar || '';
      if ((newRole as string) === 'Accounts') {
        newRole = 'Finance Manager';
      }
    } else if (newRole === 'Task Creator') {
      name = 'Task Creator';
      email = 'creator@businz.com';
      empId = 'EMP-CREATOR';
      dept = 'Operations';
      desig = 'Project Coordinator';
      avatar = '';
    } else if (newRole === 'ERP Administrator') {
      name = 'ERP Administrator';
      email = 'developer@businz.com';
      empId = 'EMP-SYS';
      dept = 'Technical Support';
      desig = 'ERP Administrator';
      avatar = '';
    }

    const switchedUser: User = {
      id: 'USR-' + Date.now(),
      name,
      email,
      role: newRole,
      avatar,
      department: dept,
      designation: desig,
      employeeId: empId
    };

    setCurrentUser(switchedUser);
    setActiveModule('dashboard');
    setActiveSettingsTab('company_details');
    try {
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(switchedUser));
    } catch (e) {
      console.warn('Error persisting switched role user:', e);
    }
  };

  // RBAC Permission Check (memoized so MemoizedModuleViewport in AppLayout does not bust React.memo)
  const hasPermission = useCallback((module: ModuleName, action: PermissionAction): boolean => {
    // Unrestricted Master Authority for Super Admin and CEO across all modules & actions
    const isCeoAuthority = isCeoRole(currentUser);
    if (isCeoAuthority) {
      return true;
    }

    // Strict role-based Finance / Accounts staff access
    const isFinanceStaff = isAccountsRole(currentUser);

    // Accounts employees must have normal employee access + Contact Card Scanner & WhatsApp CRM + scoped Reports Center:
    // Strictly NO unrestricted access to employee personal records, attendance report, settings, assets, or recruitment
    if (isFinanceStaff && !isCeoAuthority) {
      if (
        module === 'employees' ||
        module === 'attendance' ||
        module === 'settings' ||
        module === 'assets' ||
        module === 'recruitment'
      ) {
        return false;
      }
    }

    if (module === 'profile') return true;
    if (module === 'reports' && action === 'view') return true;
    if (module === 'customer_data' || module === 'whatsapp_crm') return true;
    if (module === 'call_tracking' && (action === 'view' || action === 'create' || action === 'edit')) return true;
    if (module === 'face_attendance' && (action === 'view' || action === 'create')) return true;
    if (module === 'attendance_log' && action === 'view') {
      return true;
    }
    if (module === 'dashboard' && action === 'view') return true;
    if (module === 'leaves' && (action === 'view' || action === 'create')) return true;
    if (module === 'tracking') return true;
    if (module === 'overtime' && (action === 'view' || action === 'create')) return true;
    if (module === 'overtime' && action === 'approve') {
      return (
        currentUser.role === 'CEO' ||
        currentUser.role === 'Super Admin' ||
        currentUser.role === 'HR Admin' ||
        currentUser.role === 'HR Manager' ||
        currentUser.role === 'Department Manager' ||
        currentUser.role === 'Department Head' ||
        currentUser.role === 'Management' ||
        currentUser.role === 'ERP Administrator'
      );
    }

    const isHrOrCeo = isCeoOrHrRole(currentUser);

    if (module === 'assets' || module === 'recruitment') {
      if (isHrOrCeo) return true;
    }

    // Financial Modules: CEO alone approves claims, salary advances, and petty cash funding
    if (module === 'payroll' || module === 'finance' || module === 'advance_salary' || module === 'petty_cash') {
      if (action === 'approve') {
        return isCeoAuthority;
      }
      if (isFinanceStaff && (action === 'view' || action === 'create')) {
        return true;
      }
    }

    // Accounts Financial Payment Dashboard: strictly Accounts staff only (removed from CEO)
    if (module === 'accounts_payment') {
      if (isFinanceStaff && !isCeoAuthority) {
        return action === 'view' || action === 'create' || action === 'export';
      }
      return false;
    }

    const rolePermissions = permissionMatrix[currentUser.role] || permissionMatrix['Employee'];
    if (!rolePermissions) return false;
    const actions = rolePermissions[module];
    return actions ? actions.includes(action) : false;
  }, [currentUser, permissionMatrix]);

  const updatePermission = (role: Role, module: ModuleName, action: PermissionAction, enabled: boolean) => {
    setPermissionMatrix(prev => {
      const copy = { ...prev };
      const roleMods = { ...copy[role] };
      const currentActions = roleMods[module] ? [...roleMods[module]] : [];

      if (enabled && !currentActions.includes(action)) {
        currentActions.push(action);
      } else if (!enabled && currentActions.includes(action)) {
        const idx = currentActions.indexOf(action);
        currentActions.splice(idx, 1);
      }

      roleMods[module] = currentActions;
      copy[role] = roleMods;
      return copy;
    });
  };

  // Validation & Safety Helpers
  const canDeleteEmployee = (idOrEmpId: string): { canDelete: boolean; reason?: string } => {
    const emp = employees.find(e => e.id === idOrEmpId || e.employeeId === idOrEmpId);
    if (!emp) return { canDelete: true };
    const empId = emp.employeeId || emp.id;

    // 1. Check corporate assets assigned
    const assignedAssets = assets.filter(a => a.assignedEmployeeId === empId || a.assignedEmployeeId === emp.id);
    if (assignedAssets.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete ${emp.firstName} ${emp.lastName}: Employee has ${assignedAssets.length} active corporate asset(s) assigned (${assignedAssets.map(a => a.name).join(', ')}). Please unassign assets first.`
      };
    }

    // 2. Check pending / open tasks
    const activeTasks = tasks.filter(t => t.assignedEmployeeId === empId && t.status !== 'Completed');
    if (activeTasks.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete ${emp.firstName} ${emp.lastName}: Employee has ${activeTasks.length} open task(s) assigned. Please reassign or complete tasks first.`
      };
    }

    // 3. Check active advance salary loans
    const activeAdv = loanRecords.find((a) =>
      (a.employeeId === empId || a.employeeId === emp.id) &&
      (a.status === 'Disbursed' || a.status === 'Approved' || a.status === 'Active')
    );
    if (activeAdv) {
      return {
        canDelete: false,
        reason: `Cannot delete ${emp.firstName} ${emp.lastName}: Employee has an active advance salary request (${activeAdv.id} - ${activeAdv.status}).`
      };
    }

    return { canDelete: true };
  };

  const canDeleteDepartment = (idOrName: string): { canDelete: boolean; reason?: string } => {
    const dept = departments.find(d => d.id === idOrName || d.name === idOrName);
    const deptName = dept ? dept.name : idOrName;
    const assignedEmps = employees.filter(e => (e.department || '').toLowerCase() === deptName.toLowerCase());
    if (assignedEmps.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete department "${deptName}": ${assignedEmps.length} employee(s) belong to this department (${assignedEmps.slice(0, 3).map(e => `${e.firstName} ${e.lastName}`).join(', ')}${assignedEmps.length > 3 ? '...' : ''}). Please reassign employees first.`
      };
    }
    return { canDelete: true };
  };

  const canDeleteBranch = (idOrName: string): { canDelete: boolean; reason?: string } => {
    const branch = branches.find(b => b.id === idOrName || b.name === idOrName);
    const branchName = branch ? branch.name : idOrName;
    const assignedEmps = employees.filter(e => (e.workLocation || '').toLowerCase().includes(branchName.toLowerCase()) || branchName.toLowerCase().includes((e.workLocation || '').toLowerCase()));
    if (assignedEmps.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete branch "${branchName}": ${assignedEmps.length} employee(s) are stationed at this location. Please reassign employees first.`
      };
    }
    return { canDelete: true };
  };

  const canDeleteShift = (idOrName: string): { canDelete: boolean; reason?: string } => {
    const shift = shifts.find(s => s.id === idOrName || s.shiftName === idOrName);
    const shiftName = shift ? shift.shiftName : idOrName;
    const assignedEmps = employees.filter(e => (e.workShift || '').toLowerCase().includes(shiftName.toLowerCase()) || shiftName.toLowerCase().includes((e.workShift || '').toLowerCase()));
    if (assignedEmps.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete shift "${shiftName}": ${assignedEmps.length} employee(s) are assigned to this shift roster. Please reassign employees first.`
      };
    }
    return { canDelete: true };
  };

  const canDeleteDesignation = (idOrTitle: string): { canDelete: boolean; reason?: string } => {
    const desig = designations.find(d => d.id === idOrTitle || d.title === idOrTitle);
    const title = desig ? desig.title : idOrTitle;
    const assignedEmps = employees.filter(e => (e.designation || '').toLowerCase() === title.toLowerCase());
    if (assignedEmps.length > 0) {
      return {
        canDelete: false,
        reason: `Cannot delete designation "${title}": ${assignedEmps.length} employee(s) currently hold this title. Please reassign designations first.`
      };
    }
    return { canDelete: true };
  };

  // Legacy client-side employee_profiles_data JSON overwrite helper permanently removed.
  // All Employee Directory writes execute atomically through authenticated backend PostgreSQL endpoints.

  // Actions
  const addEmployee = (empData: Omit<Employee, 'id'> & { id?: string }, options: { persistToCloud?: boolean } = {}) => {
    const rawPrefix = companyInfo?.companyCode || businessSettings?.employeeCodePrefix || employeeConfig?.idFormatPrefix || 'EMP';
    const digits = employeeConfig?.idFormatDigits || 3;
    const startNum = employeeConfig?.idStartingNumber || 1;
    const newId = empData.employeeId && empData.employeeId.trim().length > 0
      ? empData.employeeId.trim()
      : generateNextEmployeeId(employees, rawPrefix, digits, startNum);
    const dbUuid = empData.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(empData.id.trim())
      ? empData.id.trim()
      : newId;

    const cleanEmail = (empData.email || empData.personalEmail || '').trim().toLowerCase();
    const currentCompId = currentUser.company_id || currentUser.companyId || 'company-a';
    const sanitizedInput: Record<string, any> = { ...empData };
    delete sanitizedInput.password;
    delete sanitizedInput.portalPassword;
    delete sanitizedInput.plainPassword;
    delete sanitizedInput.passwordHash;

    const newEmp: Employee = {
      ...(sanitizedInput as Omit<Employee, 'id'>),
      company_id: empData.company_id || empData.companyId || currentCompId,
      companyId: empData.company_id || empData.companyId || currentCompId,
      email: cleanEmail,
      personalEmail: cleanEmail,
      id: dbUuid,
      employeeId: newId,
      authUserId: empData.authUserId || dbUuid,
      mustChangePassword: empData.mustChangePassword !== undefined ? empData.mustChangePassword : true,
      accountStatus: empData.accountStatus || 'ACTIVE',
      credentialEmailStatus: empData.credentialEmailStatus || 'SENT',
      credentialEmailSentAt: empData.credentialEmailSentAt || new Date().toISOString(),
    };

    if (options.persistToCloud === false) {
      // Authoritative backend POST /api/v1/employees has already committed
      setEmployees(prev => [newEmp, ...prev.filter(e => e.employeeId !== newId && e.id !== dbUuid)]);
      addNotification({
        title: 'New Employee Onboarded',
        message: `${newEmp.firstName} ${newEmp.lastName} (${newEmp.employeeId}) onboarded. Login account created and credentials dispatched to ${newEmp.email}.`,
        priority: 'Normal',
        category: 'Announcement'
      });
      return;
    }

    // Persist through authenticated transactional backend API (never direct unhashed PostgREST)
    const token = authService.getToken();
    if (!token) {
      addNotification({
        title: 'Authentication Required',
        message: 'Your session is unavailable. Please sign in again before adding an employee.',
        priority: 'Urgent',
        category: 'Announcement'
      });
      return;
    }

    fetch(`${API_BASE_URL}/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...empData,
        employeeId: newId,
        email: cleanEmail,
        companyId: currentCompId,
      }),
    }).then(async res => {
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success && body.data) {
        const mapped = mapEmployeeFromDb(body.data, departments);
        setEmployees(prev => [mapped, ...prev.filter(e => e.id !== mapped.id && e.employeeId !== mapped.employeeId)]);
        addNotification({
          title: 'New Employee Onboarded',
          message: `${mapped.firstName} ${mapped.lastName} (${mapped.employeeId}) onboarded and persisted to database.`,
          priority: 'Normal',
          category: 'Announcement'
        });
        return;
      }
      const errMsg = body?.error?.message || body?.message || `Server error (${res.status})`;
      addNotification({
        title: 'Employee Not Saved',
        message: `Could not save ${newEmp.firstName} ${newEmp.lastName}: ${errMsg}`,
        priority: 'Urgent',
        category: 'Announcement'
      });
    }).catch(err => {
      addNotification({
        title: 'Employee Not Saved',
        message: `Network error saving ${newEmp.firstName} ${newEmp.lastName}: ${err?.message || 'Unable to reach server'}`,
        priority: 'Urgent',
        category: 'Announcement'
      });
    });
  };

  const resetEmployeeLogin = async (employeeId: string): Promise<{ success: boolean; message: string; temporaryPassword?: string }> => {
    const token = authService.getToken();
    if (!token) {
      return { success: false, message: 'Your authenticated session is unavailable. Please sign in again.' };
    }

    try {
      const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(employeeId)}/reset-login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.success) {
        return {
          success: false,
          message: body?.error?.message || body?.message || `Failed to reset login credentials (${res.status}).`,
        };
      }

      const nowIso = new Date().toISOString();
      setEmployees(prev => prev.map(e => {
        if (e.id === employeeId || e.employeeId === employeeId) {
          return {
            ...e,
            mustChangePassword: true,
            credentialEmailStatus: body.data?.emailStatus || 'SENT',
            credentialEmailSentAt: nowIso,
          };
        }
        return e;
      }));

      addNotification({
        title: 'Credentials Reset',
        message: `New temporary login credentials generated for ${employeeId} and dispatched to registered email.`,
        priority: 'Urgent',
        category: 'Announcement'
      });

      return {
        success: true,
        message: body.message || 'New temporary credentials generated and dispatched to registered email.',
        temporaryPassword: body.data?.temporaryPassword,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'Network error while resetting employee credentials.',
      };
    }
  };

  const updateEmployeeLoginStatus = async (employeeId: string, status: 'ACTIVE' | 'DISABLED' | 'DEACTIVATED'): Promise<{ success: boolean; message: string }> => {
    const isAuthorized = isCeoOrHrRole(currentUser);

    if (!isAuthorized) {
      return {
        success: false,
        message: 'Access Denied: Only CEO and HR administrators are authorized to activate or deactivate employee accounts.'
      };
    }

    const token = authService.getToken();
    if (!token) {
      return { success: false, message: 'Your authenticated session is unavailable. Please sign in again.' };
    }

    const isActivating = status === 'ACTIVE';
    const normStatus: 'ACTIVE' | 'DEACTIVATED' = isActivating ? 'ACTIVE' : 'DEACTIVATED';
    const cleanId = String(employeeId || '').trim().toLowerCase();
    const matched = employees.find(e => String(e.id || '').toLowerCase() === cleanId || String(e.employeeId || '').toLowerCase() === cleanId);
    const nextStatus: Employee['status'] = isActivating
      ? (matched?.status === 'Inactive' || matched?.status === 'Terminated' ? 'Active' : (matched?.status || 'Active'))
      : 'Inactive';

    try {
      const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(matched?.id || employeeId)}/login-status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ status: normStatus }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.success) {
        return {
          success: false,
          message: body?.error?.message || body?.message || `Failed to update login status (${res.status}).`,
        };
      }
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'Network error while updating account status.',
      };
    }

    setEmployees(prev => prev.map(e => {
      const eId = String(e.id || '').toLowerCase();
      const eEmpId = String(e.employeeId || '').toLowerCase();
      if (eId === cleanId || eEmpId === cleanId) {
        return {
          ...e,
          accountStatus: normStatus,
          status: nextStatus,
          isArchived: !isActivating,
          payrollEligible: isActivating ? true : false,
        };
      }
      return e;
    }));

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
    }

    addNotification({
      title: isActivating ? 'Account Activated' : 'Account Deactivated',
      message: `Employee portal login access has been ${isActivating ? 'activated' : 'deactivated'} for ${employeeId}.`,
      priority: isActivating ? 'Normal' : 'Urgent',
      category: 'Announcement'
    });

    return {
      success: true,
      message: `Employee portal login account has been successfully ${isActivating ? 'activated' : 'deactivated'}.`
    };
  };

  const changeEmployeePassword = (identifier: string, _newPassword: string): { success: boolean; message: string } => {
    const clean = identifier.toLowerCase().trim();
    // Never store plaintext passwords in React state or company_settings; mark password changed flag only
    setEmployees(prev => prev.map(e => {
      if (e.email?.toLowerCase().trim() === clean || e.employeeId?.toLowerCase().trim() === clean || e.id?.toLowerCase().trim() === clean) {
        return {
          ...e,
          mustChangePassword: false,
        };
      }
      return e;
    }));

    addNotification({
      title: 'Password Changed',
      message: 'Your portal password has been updated securely.',
      priority: 'Normal',
      category: 'Announcement'
    });

    return { success: true, message: 'Password updated successfully' };
  };

  const updateEmployee = async (id: string, empData: Partial<Employee>, options: {
    expectedVersion?: number;
    forceReapplyVersion?: number;
    changedFields?: string[];
    baseValues?: Record<string, any>;
    shiftEffectiveFrom?: string;
    salaryEffectiveFrom?: string;
    weeklyOffEffectiveFrom?: string;
    revisionReason?: string;
  } = {}): Promise<{
    success: boolean;
    code?: string;
    error?: any;
    data?: Employee;
    dependencies?: any;
    currentVersion?: number;
    conflictingFields?: Array<{ field: string; baseValue?: unknown; serverValue: unknown; incomingValue: unknown }>;
    latestEmployee?: any;
  }> => {
    const normalizedEmpData = { ...empData };
    // Phase 6 & 7: Never send ANY password fields in profile update payloads
    delete (normalizedEmpData as any).password;
    delete (normalizedEmpData as any).portalPassword;
    delete (normalizedEmpData as any).portal_password;
    delete (normalizedEmpData as any).passwordHash;
    delete (normalizedEmpData as any).plainPassword;
    delete (normalizedEmpData as any).mustChangePassword;
    if (normalizedEmpData.systemAccess && typeof normalizedEmpData.systemAccess === 'object') {
      normalizedEmpData.systemAccess = { ...normalizedEmpData.systemAccess };
      delete (normalizedEmpData.systemAccess as any).password;
      delete (normalizedEmpData.systemAccess as any).portalPassword;
    }
    const existingEmployee = employees.find(e =>
      e.id === id ||
      e.employeeId === id ||
      (empData.employeeId && e.employeeId === empData.employeeId) ||
      (empData.id && e.id === empData.id)
    );
    if (
      existingEmployee &&
      normalizedEmpData.department &&
      existingEmployee.department &&
      normalizedEmpData.department.trim().toLowerCase() !== existingEmployee.department.trim().toLowerCase()
    ) {
      const todayStr = new Date().toISOString().split('T')[0];
      const prevHistory = Array.isArray(existingEmployee.departmentHistory)
        ? [...existingEmployee.departmentHistory]
        : [];
      if (prevHistory.length === 0) {
        prevHistory.push({
          department: existingEmployee.department,
          effectiveFrom: existingEmployee.joiningDate || '2020-01-01',
          effectiveTo: todayStr,
          changedBy: currentUser?.name || 'HR/CEO',
        });
      } else {
        const lastIdx = prevHistory.length - 1;
        if (!prevHistory[lastIdx].effectiveTo) {
          prevHistory[lastIdx] = { ...prevHistory[lastIdx], effectiveTo: todayStr };
        }
      }
      prevHistory.push({
        department: normalizedEmpData.department.trim(),
        effectiveFrom: todayStr,
        changedBy: currentUser?.name || 'HR/CEO',
      });
      normalizedEmpData.departmentHistory = prevHistory;
    }
    if (normalizedEmpData.email !== undefined) {
      normalizedEmpData.email = normalizedEmpData.email ? normalizedEmpData.email.trim().toLowerCase() : '';
    }
    if (normalizedEmpData.personalEmail !== undefined) {
      normalizedEmpData.personalEmail = normalizedEmpData.personalEmail ? normalizedEmpData.personalEmail.trim().toLowerCase() : '';
    }
    try {
      const token = authService.getToken();
      if (!token) return { success: false, error: 'Your authenticated session is unavailable. Please sign in again.' };
      const sendSyncRequest = async (expectedVersion?: number) => {
        const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(id)}/profile-sync`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({
            employee: normalizedEmpData,
            options: {
              ...options,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            },
          }),
        });
        const body = await res.json().catch(() => ({}));
        return { res, body };
      };

      const { res: response, body: result } = await sendSyncRequest(
        options.expectedVersion ?? existingEmployee?.rowVersion
      );

      // Phase 2: Genuine concurrent field conflict — do not blindly overwrite or retry with stale version.
      // Return conflict details and latest server snapshot so the user can safely review and reapply.
      if (response.status === 409 && result?.error?.code === 'STALE_EMPLOYEE_VERSION') {
        const latestDbVersion =
          result?.error?.currentVersion ??
          result?.error?.details?.[0]?.currentVersion;
        const conflictingFields =
          result?.error?.conflictingFields ??
          result?.error?.details?.[0]?.conflictingFields ??
          [];
        const latestEmployee = result?.error?.latestEmployee;
        if (typeof latestDbVersion === 'number' && existingEmployee) {
          setEmployees(prev => prev.map(e => (
            e.id === existingEmployee.id || e.employeeId === existingEmployee.employeeId || e.id === id || e.employeeId === id
          ) ? { ...e, rowVersion: latestDbVersion } : e));
        }
        return {
          success: false,
          code: 'STALE_EMPLOYEE_VERSION',
          error: result?.error?.message || 'This employee profile was changed by another user. Reload and apply your changes again.',
          currentVersion: typeof latestDbVersion === 'number' ? latestDbVersion : undefined,
          conflictingFields,
          latestEmployee,
        };
      }

      if (!response.ok || result.success !== true || !result.data) {
        return { success: false, error: result.error?.message || result.message || `Database update failed (${response.status}).` };
      }
      const rawServerEmp = result.data?.employee || result.data;
      const serverEmployee = mapEmployeeFromDb(rawServerEmp, departments);
      const mergedEmployee: Employee = {
        ...(existingEmployee || {} as Employee),
        ...normalizedEmpData,
        ...serverEmployee,
        id: serverEmployee.id || existingEmployee?.id || id,
        employeeId: serverEmployee.employeeId || existingEmployee?.employeeId || id,
        workShift: serverEmployee.workShift,
        upcomingShift: serverEmployee.upcomingShift,
        upcomingShiftEffectiveFrom: serverEmployee.upcomingShiftEffectiveFrom,
        shiftDetails: serverEmployee.shiftDetails,
        rowVersion: serverEmployee.rowVersion,
        mustChangePassword: existingEmployee?.mustChangePassword ?? serverEmployee.mustChangePassword,
      };
      delete (mergedEmployee as any).password;
      delete (mergedEmployee as any).portalPassword;
      setEmployees(prev => prev.map(e => (
        e.id === mergedEmployee.id || e.employeeId === mergedEmployee.employeeId || e.id === id || e.employeeId === id
      ) ? mergedEmployee : e));
      if ((currentUser.employeeId && currentUser.employeeId === mergedEmployee.employeeId) || (currentUser.id && currentUser.id === mergedEmployee.id)) {
        updateCurrentUser({
          name: `${mergedEmployee.firstName} ${mergedEmployee.lastName}`.trim(), email: mergedEmployee.email,
          department: mergedEmployee.department, designation: mergedEmployee.designation,
          attendanceMethod: mergedEmployee.attendanceMethod,
          avatar: mergedEmployee.avatar || ''
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
        window.dispatchEvent(new Event('hrms:attendance-method-changed'));
      }
      return { success: true, data: mergedEmployee, dependencies: result.dependencies };
    } catch (err: any) {
      console.warn('[HRMSContext] authenticated profile sync failed:', err);
      return { success: false, error: err?.message || err };
    }
  };

  const deleteEmployee = async (id: string): Promise<{ success: boolean; message?: string }> => {
    const check = canDeleteEmployee(id);
    if (!check.canDelete) {
      addNotification({
        title: 'Deactivation Blocked',
        message: check.reason || 'Employee cannot be deactivated.',
        priority: 'Urgent',
        category: 'Announcement'
      });
      return { success: false, message: check.reason };
    }

    const token = authService.getToken();
    if (!token) {
      return { success: false, message: 'Your authenticated session is unavailable. Please sign in again.' };
    }

    // Soft-deactivate atomically through authenticated backend API (preserves all historical HRMS records)
    try {
      const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.success) {
        const errMsg = body?.error?.message || body?.message || `Database error (${res.status})`;
        addNotification({
          title: 'Deactivation Failed',
          message: `Could not deactivate employee record: ${errMsg}`,
          priority: 'Urgent',
          category: 'Announcement'
        });
        return { success: false, message: errMsg };
      }

      const deactivatedEmp = body.data ? mapEmployeeFromDb(body.data, departments) : null;
      setEmployees(prev => prev.map(e => {
        if (e.id === id || e.employeeId === id) {
          return deactivatedEmp ? { ...e, ...deactivatedEmp } : { ...e, status: 'Inactive', accountStatus: 'DEACTIVATED' };
        }
        return e;
      }));

      addNotification({
        title: 'Employee Deactivated',
        message: `Employee (${deactivatedEmp?.employeeId || id}) deactivated and archived. All historical HRMS records are preserved.`,
        priority: 'Normal',
        category: 'Announcement'
      });

      return { success: true };
    } catch (err: any) {
      const errMsg = err?.message || 'Network error occurred';
      addNotification({
        title: 'Deactivation Failed',
        message: `Could not deactivate employee record: ${errMsg}`,
        priority: 'Urgent',
        category: 'Announcement'
      });
      return { success: false, message: errMsg };
    }
  };

  const deleteMultipleEmployees = async (ids: string[]): Promise<{ success: boolean; deletedCount: number; message?: string }> => {
    const idsToDeactivate = ids.filter(id => canDeleteEmployee(id).canDelete);

    if (idsToDeactivate.length === 0) {
      return { success: false, deletedCount: 0, message: 'None of the selected employees can be deactivated due to active dependencies.' };
    }

    const token = authService.getToken();
    if (!token) {
      return { success: false, deletedCount: 0, message: 'Your authenticated session is unavailable. Please sign in again.' };
    }

    const succeededIds = new Set<string>();
    const updatedMap = new Map<string, Employee>();

    for (const id of idsToDeactivate) {
      try {
        const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.success) {
          succeededIds.add(id);
          if (body.data) {
            const mapped = mapEmployeeFromDb(body.data, departments);
            updatedMap.set(id, mapped);
          }
        }
      } catch {
        // Track individual failures accurately rather than removing un-deactivated rows
      }
    }

    if (succeededIds.size === 0) {
      addNotification({
        title: 'Batch Deactivation Failed',
        message: 'Could not deactivate the selected employees in the database.',
        priority: 'Urgent',
        category: 'Announcement'
      });
      return { success: false, deletedCount: 0, message: 'Batch deactivation failed in database' };
    }

    setEmployees(prev => prev.map(e => {
      const matchedKey = succeededIds.has(e.id) ? e.id : (succeededIds.has(e.employeeId) ? e.employeeId : null);
      if (!matchedKey) return e;
      const mapped = updatedMap.get(matchedKey);
      return mapped ? { ...e, ...mapped } : { ...e, status: 'Inactive', accountStatus: 'DEACTIVATED' };
    }));

    addNotification({
      title: 'Employees Deactivated',
      message: `${succeededIds.size} of ${idsToDeactivate.length} employee record(s) deactivated and archived cleanly.`,
      priority: 'Normal',
      category: 'Announcement'
    });

    return { success: true, deletedCount: succeededIds.size };
  };


  // Helper for time calculation
  const parseTimeToMinutes = (timeStr: string | null | undefined): number => {
    if (!timeStr) return 0;
    const match = timeStr.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
    if (!match) return 0;
    let hours = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    const meridiem = match[3]?.toUpperCase();
    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
    return hours * 60 + mins;
  };

  const markAttendance = (
    empId: string,
    status: AttendanceRecord['status'],
    method: AttendanceRecord['method'],
    location?: AttendanceRecord['location'],
    photoUrl?: string
  ): { success: boolean; message: string } => {
    const clockValidation = validateAttendancePunchTime(attendanceRecords);
    if (!clockValidation.success) {
      addNotification({
        title: 'Attendance Time Blocked',
        message: clockValidation.message,
        priority: 'Urgent',
        category: 'Attendance'
      });
      return { success: false, message: clockValidation.message };
    }

    const evalResult = getEmployeeShiftAttendanceState(empId);
    const methodText = String(method || '').toLowerCase();
    const wantsCheckOut = methodText.includes('check-out') || methodText.includes('checkout') || methodText.includes('out');
    const wantsCheckIn = methodText.includes('check-in') || methodText.includes('checkin') || methodText.includes('in') || !wantsCheckOut;
    const punchType = wantsCheckOut ? 'Check-Out' : 'Check-In';

    const emp = employees.find(e => e.id === empId || e.employeeId === empId);
    const isCeo = isOwnerOrCEO(emp || { employeeId: empId });
    if (isCeo) {
      return {
        success: false,
        message: 'CEO is the company owner and is exempt from attendance tracking, punch-in/punch-out, and face attendance.'
      };
    }

    const activeFieldDuty = getTodayFieldAssignment(empId);
    const empMethodLower = String(
      emp?.attendanceMethod ||
      (emp as any)?.attendance_method ||
      ((empId === currentUser.employeeId || empId === currentUser.id) ? currentUser.attendanceMethod : '') ||
      ''
    ).trim().toLowerCase();
    const isFlexibleOrTrackingMethod =
      empMethodLower === 'flexible' ||
      empMethodLower === 'tracking field' ||
      empMethodLower === 'tracking_field';
    const isFieldDutyExempt = Boolean(
      isFlexibleOrTrackingMethod ||
      (activeFieldDuty &&
        activeFieldDuty.status !== 'Cancelled' &&
        (activeFieldDuty.attendanceType === 'Flexible Field Check-in' || activeFieldDuty.attendanceType === 'Site Geofence'))
    );

    const isGpsOrFacePunch =
      methodText.includes('gps') ||
      methodText.includes('face') ||
      methodText.includes('geofence') ||
      methodText.includes('location');
    if (isFlexibleOrTrackingMethod && isGpsOrFacePunch) {
      if (!location || typeof location.lat !== 'number' || typeof location.lng !== 'number' || (location.lat === 0 && location.lng === 0)) {
        const message = 'Valid GPS coordinates are required. Please enable Location Services and retry.';
        return { success: false, message };
      }
    }
    const shouldEnforceGeofence = Boolean(
      geofenceConfig.enabled &&
      (geofenceConfig.enforceStrictly !== false) &&
      isGpsOrFacePunch &&
      !isCeo &&
      !isFieldDutyExempt
    );

    if (shouldEnforceGeofence) {
      if (!location || typeof location.lat !== 'number' || typeof location.lng !== 'number' || (location.lat === 0 && location.lng === 0)) {
        const message = 'Unable to obtain your location. Please retry with location services enabled.';
        addNotification({
          title: `${punchType} Blocked`,
          message,
          priority: 'Urgent',
          category: 'Attendance'
        });
        return { success: false, message };
      }

      const actualDistance = calculateDistanceMeters(
        location.lat,
        location.lng,
        geofenceConfig.centerLat,
        geofenceConfig.centerLng
      );

      const D = actualDistance;
      const R = Number(geofenceConfig.radiusMeters) || 250;
      const A = Math.max(0, Number((location as any).accuracyMeters ?? (location as any).accuracy ?? 15));

      const isVerifiedFaceWithGps = methodText.includes('face') && Boolean(photoUrl) && location.inGeofence === true;

      // Phase 6 Conservative Uncertainty-Aware Classification:
      // Clearly inside: D + A <= R
      // Clearly outside: D - A > R
      // Uncertain: Neither condition satisfied
      if (!isVerifiedFaceWithGps && (location.inGeofence === false || D - A > R)) {
        const message = `Your verified location is outside the configured ${R}-metre office boundary.`;
        addNotification({
          title: `${punchType} Blocked`,
          message,
          priority: 'Urgent',
          category: 'Attendance'
        });
        return { success: false, message };
      } else if (!isVerifiedFaceWithGps && D + A > R) {
        const message =
          A >= 100
            ? `Your location accuracy is currently ${Math.round(A)} metres. Please retry.`
            : `We cannot confirm your position accurately enough yet. Please retry.`;
        addNotification({
          title: `${punchType} Uncertainty`,
          message,
          priority: 'Urgent',
          category: 'Attendance'
        });
        return { success: false, message };
      }
    }

    if ((wantsCheckIn && !evalResult.canCheckIn) || (wantsCheckOut && !evalResult.canCheckOut)) {
      console.warn(`[HRMS Attendance] Punch rejected for ${empId}: ${evalResult.message}`);
      addNotification({
        title: `${punchType} Unavailable`,
        message: evalResult.message,
        priority: 'Urgent',
        category: 'Attendance'
      });
      return { success: false, message: evalResult.message };
    }

    const now = clockValidation.trustedNow;
    const today = evalResult.shiftDate;
    const nowTime = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
    const empName = emp ? `${emp.firstName} ${emp.lastName}` : 'Employee';
    const dept = emp ? emp.department : 'General';

    // Calculate shift timing & late status
    const empShift = evalResult.assignedShift;
    const shiftRangeMatch = (emp?.workShift || '').match(/\(([^)]+)\)/)?.[1]?.trim();
    let effectiveShiftStartMins = empShift ? parseTimeToMinutes(empShift.startTime) : null;
    if (shiftRangeMatch) {
      const parts = shiftRangeMatch.split('-').map(p => p.trim());
      if (parts[0]) {
        const parsedM = parseTimeToMinutes(parts[0]);
        if (parsedM !== null) effectiveShiftStartMins = parsedM;
      }
    }
    const shiftStartMins = effectiveShiftStartMins ?? (9 * 60);
    const activePolicies = (masterAttendancePolicies && masterAttendancePolicies.length > 0) ? masterAttendancePolicies : DEFAULT_MASTER_ATTENDANCE_POLICIES;
    const effectiveLatePolicy = emp ? resolveEffectiveLatePolicy(emp, activePolicies, empShift?.id, empShift?.shiftName).policy : activePolicies[0] || null;
    const graceMins = (
      effectiveLatePolicy?.graceTimeMinutes ??
      effectiveLatePolicy?.gracePeriodMinutes ??
      (empShift as any)?.gracePeriodMinutes ??
      (empShift as any)?.gracePeriodMins ??
      (attendanceConfig?.lateGraceMinutes ?? 40)
    );
    const checkInMins = parseTimeToMinutes(nowTime);

    let calculatedLateStatus: AttendanceRecord['lateStatus'] = 'On Time';
    let calculatedStatus = status;

    if (checkInMins > shiftStartMins + graceMins) {
      if (checkInMins <= shiftStartMins + 30) {
        calculatedLateStatus = 'Late (<30m)';
      } else {
        calculatedLateStatus = 'Severely Late';
      }
      if (calculatedStatus === 'Present') {
        calculatedStatus = 'Late';
      }
    }

    const tempAttId = `ATT-${Date.now()}`;
    const targetEmpDbId = emp?.id || emp?.employeeId || empId;
    let rejectedMessage = '';

    setAttendanceRecords(prev => {
      const existingIdx = prev.findIndex(a =>
        (a.employeeId === empId || (emp && (a.employeeId === emp.id || a.employeeId === emp.employeeId))) &&
        (a.shiftDate === today || a.date === today)
      );

      if (existingIdx >= 0) {
        const copy = [...prev];
        const existingRecord = copy[existingIdx];
        if (wantsCheckIn && existingRecord.checkIn) {
          rejectedMessage = 'Already checked in for this shift. Duplicate check-in is not allowed.';
          return prev;
        }
        if (wantsCheckOut && existingRecord.checkOut && existingRecord.checkOut.trim() !== '' && existingRecord.checkOut !== '--:--') {
          rejectedMessage = 'Already checked out for this shift. Duplicate check-out is not allowed.';
          return prev;
        }
        if (wantsCheckOut && !existingRecord.checkIn) {
          rejectedMessage = 'Check-out is not allowed before check-in.';
          return prev;
        }
        const existingCheckIn = copy[existingIdx].checkIn || nowTime;
        const inMins = parseTimeToMinutes(existingCheckIn);
        const outMins = parseTimeToMinutes(nowTime);
        let diffMins = outMins - inMins;
        if (diffMins < 0) diffMins += 24 * 60;
        if (wantsCheckOut) {
          let elapsedMins = diffMins;
          try {
            const savedEpoch = localStorage.getItem(`vrm_punch_in_epoch_${empId}_${today}`);
            if (savedEpoch && !isNaN(Number(savedEpoch))) {
              elapsedMins = Math.floor((now.getTime() - Number(savedEpoch)) / 60000);
            }
          } catch { }
          if (elapsedMins >= 0 && elapsedMins < 60) {
            const waitMins = Math.max(1, 60 - elapsedMins);
            rejectedMessage = `Punch In and Punch Out cannot be done at the same time. Please wait ${waitMins} more minute(s) (1-hour minimum delay required).`;
            return prev;
          }
        } else if (wantsCheckIn) {
          try {
            localStorage.setItem(`vrm_punch_in_epoch_${empId}_${today}`, String(now.getTime()));
          } catch { }
        }
        const workedHours = existingCheckIn
          ? Math.round((diffMins / 60) * 100) / 100
          : (status === 'Present' ? 8 : 4);

        const existingStatus = copy[existingIdx].status;
        const existingLateStatus = copy[existingIdx].lateStatus;
        let finalStatus = wantsCheckOut ? (existingStatus || calculatedStatus) : calculatedStatus;
        const shiftStandardHours = Number((empShift as any)?.workingHours) > 0 ? Number((empShift as any).workingHours) : 9.0;
        if (wantsCheckOut && (finalStatus === 'Present' || finalStatus === 'Late') && workedHours > 0 && workedHours < shiftStandardHours * 0.7) {
          finalStatus = 'Half Day';
        }
        const finalLateStatus = wantsCheckOut ? (existingLateStatus || 'On Time') : (copy[existingIdx].lateStatus || calculatedLateStatus);

        const updatedRecord: AttendanceRecord = {
          ...copy[existingIdx],
          shiftId: empShift.id,
          shiftDate: today,
          shiftName: empShift.shiftName,
          checkIn: wantsCheckIn ? nowTime : existingCheckIn,
          checkOut: wantsCheckOut ? nowTime : copy[existingIdx].checkOut,
          status: finalStatus,
          lateStatus: finalLateStatus,
          method,
          location: location || copy[existingIdx].location,
          checkInLocation: wantsCheckIn
            ? (location?.address || copy[existingIdx].checkInLocation || copy[existingIdx].location?.address)
            : (copy[existingIdx].checkInLocation || copy[existingIdx].location?.address),
          checkOutLocation: wantsCheckOut
            ? (location?.address || copy[existingIdx].checkOutLocation || copy[existingIdx].location?.address)
            : copy[existingIdx].checkOutLocation,
          workingHours: wantsCheckOut ? workedHours : (copy[existingIdx].workingHours || 0),
          checkInPhoto: wantsCheckIn ? (normalizeImageDataUri(photoUrl) || copy[existingIdx].checkInPhoto) : copy[existingIdx].checkInPhoto,
          checkOutPhoto: wantsCheckOut ? (normalizeImageDataUri(photoUrl) || copy[existingIdx].checkOutPhoto) : copy[existingIdx].checkOutPhoto
        };
        copy[existingIdx] = updatedRecord;

        // Persist update to central database strictly separating check_in and check_out
        if (copy[existingIdx].id && copy[existingIdx].id.length === 36) {
          const updatePayload: Record<string, any> = {
            status: finalStatus,
            late_status: finalLateStatus,
            method,
          };
          const normalizedPhotoUrl = normalizeImageDataUri(photoUrl);
          if (wantsCheckOut) {
            updatePayload.check_out = now.toISOString();
            updatePayload.working_hours = workedHours;
            if (normalizedPhotoUrl) updatePayload.check_out_photo = normalizedPhotoUrl;
            if (location?.lat) {
              updatePayload.check_out_lat = location.lat;
              updatePayload.check_out_lng = location.lng;
            }
          } else if (wantsCheckIn) {
            updatePayload.check_in = now.toISOString();
            updatePayload.check_out = null;
            updatePayload.working_hours = 0;
            if (normalizedPhotoUrl) updatePayload.check_in_photo = normalizedPhotoUrl;
            if (location?.lat) {
              updatePayload.location_lat = location.lat;
              updatePayload.location_lng = location.lng;
              updatePayload.check_in_lat = location.lat;
              updatePayload.check_in_lng = location.lng;
            }
          }
          supabaseDirect.updateAttendanceRecord(copy[existingIdx].id, updatePayload);
        }
        return copy;
      } else {
        if (wantsCheckOut) {
          rejectedMessage = 'Check-out is not allowed before check-in.';
          return prev;
        }
        try {
          localStorage.setItem(`vrm_punch_in_epoch_${empId}_${today}`, String(now.getTime()));
        } catch { }
        const newRecord: AttendanceRecord = {
          id: tempAttId,
          employeeId: empId,
          employeeName: empName,
          department: dept,
          shiftId: empShift.id,
          shiftDate: today,
          shiftName: empShift.shiftName,
          date: today,
          checkIn: nowTime,
          checkOut: null,
          workingHours: 0,
          status: calculatedStatus,
          lateStatus: calculatedLateStatus,
          location: location || { lat: 13.151968, lng: 80.2086053, address: 'HQ Office', inGeofence: true },
          checkInLocation: location?.address || 'HQ Office',
          faceVerified: method === 'Face Recognition',
          method,
          checkInPhoto: normalizeImageDataUri(photoUrl)
        };

        // Persist new attendance record to central database
        if (targetEmpDbId) {
          supabaseDirect.insertAttendanceRecord({
            employee_id: targetEmpDbId,
            date: today,
            check_in: now.toISOString(),
            check_in_photo: normalizeImageDataUri(photoUrl) || undefined,
            working_hours: 0,
            status: calculatedStatus,
            late_status: calculatedLateStatus,
            method,
            in_geofence: location?.inGeofence ?? true,
            location_lat: location?.lat,
            location_lng: location?.lng,
            location_address: location?.address,
            shift_id: (empShift?.id && empShift.id.length === 36) ? empShift.id : undefined,
            shift_date: today,
          }).then(res => {
            if (res.data?.id) {
              setAttendanceRecords(curr => curr.map(r => r.id === tempAttId ? { ...r, id: res.data.id } : r));
            }
          });
        }

        return [newRecord, ...prev];
      }
    });

    if (rejectedMessage) {
      addNotification({
        title: `${punchType} Rejected`,
        message: rejectedMessage,
        priority: 'Urgent',
        category: 'Attendance'
      });
      return { success: false, message: rejectedMessage };
    }

    commitTrustedAttendanceTime(now);
    return { success: true, message: `${punchType} recorded at ${nowTime}` };
  };

  // Reflect an already-committed server punch in local UI state without writing it again.
  const applyServerAttendanceRecord = (record: AttendanceRecord) => {
    if (isOwnerOrCEO(record as any)) return;
    const normDate = normalizeToYYYYMMDD(record.shiftDate || record.date) || record.shiftDate || record.date;
    const empLower = String(record.employeeId || '').trim().toLowerCase();
    const compositeKey = `${empLower}_${normDate}`;
    const committedRecord: AttendanceRecord = {
      ...record,
      date: normalizeToYYYYMMDD(record.date) || record.date,
      shiftDate: normDate,
    };
    const committedEntry = { record: committedRecord, committedAt: Date.now() };
    if (record.id) {
      recentServerPunchesRef.current.set(record.id, committedEntry);
    }
    if (empLower && normDate) {
      recentServerPunchesRef.current.set(compositeKey, committedEntry);
    }
    // Also persist a lightweight photo-free copy in localStorage so browser refreshes / module reopens never lose today's punch
    try {
      if (empLower && normDate && typeof window !== 'undefined') {
        const cacheKey = `vrm_authoritative_today_punch_${empLower}_${normDate}`;
        const lightweight = {
          ...committedRecord,
          checkInPhoto: undefined,
          checkOutPhoto: undefined,
          savedAtMs: Date.now(),
        };
        localStorage.setItem(cacheKey, JSON.stringify(lightweight));
      }
    } catch { }

    setAttendanceRecords(prev => {
      const index = prev.findIndex(item => {
        if (record.id && item.id === record.id) return true;
        const itemEmp = String(item.employeeId || '').trim().toLowerCase();
        const itemDate = normalizeToYYYYMMDD(item.shiftDate || item.date) || item.shiftDate || item.date;
        return Boolean(empLower && itemEmp === empLower && itemDate === normDate);
      });
      if (index < 0) return [committedEntry.record, ...prev];
      const next = [...prev];
      next[index] = {
        ...next[index],
        ...committedEntry.record,
        checkIn: committedEntry.record.checkIn || next[index].checkIn,
        checkOut: committedEntry.record.checkOut || next[index].checkOut,
        checkInPhoto: committedEntry.record.checkInPhoto || next[index].checkInPhoto,
        checkOutPhoto: committedEntry.record.checkOutPhoto || next[index].checkOutPhoto,
        checkInLocation: committedEntry.record.checkInLocation || next[index].checkInLocation || next[index].location?.address,
        checkOutLocation: committedEntry.record.checkOutLocation || next[index].checkOutLocation,
      };
      return next;
    });
  };

  const addFaceLog = (log: Omit<FaceLog, 'id'>) => {
    const empMatch = employees.find(e => e.id === log.employeeId || e.employeeId === log.employeeId);
    if (isOwnerOrCEO(empMatch || { employeeId: log.employeeId, firstName: log.employeeName })) return;
    const newLog: FaceLog = { ...log, id: `FL-${Date.now()}` };
    setFaceLogs(prev => {
      const logDate = String(log.timestamp || '').slice(0, 10);
      const logEmployee = String(log.employeeId || '').trim().toLowerCase();
      const updated = [
        newLog,
        ...prev.filter(l => {
          const sameEmployee = String(l.employeeId || '').trim().toLowerCase() === logEmployee;
          const sameDate = String(l.timestamp || '').slice(0, 10) === logDate;
          return !(sameEmployee && sameDate && l.type === log.type);
        })
      ].slice(0, 200);
      try {
        if (typeof window !== 'undefined') {
          const compactLogs = updated.slice(0, 40).map(l => ({
            ...l,
            photoUrl: l.photoUrl?.startsWith('data:') ? '' : l.photoUrl
          }));
          localStorage.setItem('vrm_hrms_face_logs', JSON.stringify(compactLogs));
        }
      } catch { }
      supabaseDirect.saveCompanySetting('face_logs_data', updated).catch(() => { });
      supabaseDirect.insertFaceLog({
        employee_id: log.employeeId,
        timestamp: log.timestamp || new Date().toISOString(),
        type: log.type,
        status: log.status,
        photo_url: log.photoUrl,
        confidence_score: log.confidenceScore
      }).catch(() => { });
      return updated;
    });
  };

  const applyLeave = (req: Omit<LeaveRequest, 'id' | 'status' | 'appliedDate'>) => {
    const today = getTodayKolkata();
    const reasonValidation = validateRequestReason(req.reason);
    if (!reasonValidation.valid) {
      alert(reasonValidation.error || REQUEST_REASON_ERROR_MESSAGE);
      return;
    }

    const rangeVal = validateDateRange(req.startDate, req.endDate);
    if (!rangeVal.valid) {
      alert(rangeVal.error || PAST_DATE_ERROR_MESSAGE);
      addNotification({
        title: 'Invalid Leave Dates',
        message: rangeVal.error || PAST_DATE_ERROR_MESSAGE,
        priority: 'Important',
        category: 'Leave'
      });
      return;
    }

    const dupCheck = checkDuplicateLeaveRequest(leaveRequests, req.employeeId, req.startDate, req.endDate);
    if (dupCheck.hasDuplicate) {
      alert(dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE);
      addNotification({
        title: 'Duplicate Leave Request',
        message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE,
        priority: 'Important',
        category: 'Leave'
      });
      return;
    }

    let safeStartDate = req.startDate;
    let safeEndDate = req.endDate;

    const emp = employees.find(e => e.employeeId === req.employeeId || e.id === req.employeeId) || employees[0] || ({
      id: req.employeeId,
      employeeId: req.employeeId,
      firstName: req.employeeName || 'Staff',
      lastName: '',
      department: req.department || 'General',
      designation: 'Staff',
      workLocation: 'Plant HQ',
      shiftDetails: { weeklyOff: 'Sunday' }
    } as any);

    const isWfh = req.leaveType === 'Work From Home' ||
      (req.leaveType && req.leaveType.toLowerCase().includes('work from home')) ||
      (req.leaveType && req.leaveType.toLowerCase() === 'wfh');

    // Evaluate sandwich calculation dynamically (WFH is 100% working time, no sandwich penalties)
    const sandwichCalc: SandwichCalculationResult = isWfh ? {
      isSandwichApplied: false,
      sandwichDays: 0,
      totalDays: req.daysCount,
      appliedLeaveDays: req.daysCount,
      paidDays: req.daysCount,
      unpaidDays: 0,
      weeklyOffDays: 0,
      publicHolidayDays: 0,
      breakdown: []
    } : (req.sandwichDetails || calculateSandwichLeave({
      employee: emp,
      leaveType: req.leaveType,
      startDate: safeStartDate,
      endDate: safeEndDate,
      policies: sandwichPolicies,
      holidays: holidayPolicies,
      existingLeaves: leaveRequests,
      weeklyOffSchedule: emp?.shiftDetails?.weeklyOff || 'Sunday'
    }));

    const isSandwich = isWfh ? false : sandwichCalc.isSandwichApplied;
    const finalDaysCount = isWfh ? req.daysCount : (sandwichCalc.totalDays || req.daysCount);
    const sandwichDays = isWfh ? 0 : (sandwichCalc.sandwichDays || 0);
    const unpaidSandwich = isWfh ? 0 : sandwichCalc.breakdown.filter(b => b.isSandwich && !b.isPaid).length;

    const tempLeaveId = `LR-${Date.now()}`;
    const newReq: LeaveRequest = {
      ...req,
      reason: reasonValidation.value!,
      id: tempLeaveId,
      status: 'Pending',
      appliedDate: today,
      startDate: safeStartDate,
      endDate: safeEndDate,
      daysCount: finalDaysCount,
      sandwichDetails: sandwichCalc,
      isSandwichApplied: isSandwich,
      sandwichDays,
      unpaidSandwichDays: unpaidSandwich,
      paidDaysCount: isWfh ? finalDaysCount : (req.paidDaysCount !== undefined ? req.paidDaysCount : sandwichCalc.paidDays),
      unpaidDaysCount: isWfh ? 0 : (req.unpaidDaysCount !== undefined ? req.unpaidDaysCount : sandwichCalc.unpaidDays)
    };

    const newReqList = [newReq, ...leaveRequests];
    setLeaveRequests(newReqList);
    try {
      localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(newReqList));
    } catch { }
    supabaseDirect.saveCompanySetting('leave_requests_data', newReqList).catch(() => { });

    // Persist to central Supabase PostgreSQL leave_requests table
    supabaseDirect.insertLeaveRequest({
      employee_id: emp?.employeeId || req.employeeId || emp?.id,
      leave_type: req.leaveType,
      start_date: safeStartDate,
      end_date: safeEndDate,
      days_count: finalDaysCount,
      reason: reasonValidation.value!,
      status: 'Pending',
    }).then(res => {
      if (res.data?.id) {
        setLeaveRequests(curr => {
          const updated = curr.map(l => l.id === tempLeaveId ? { ...l, id: res.data.id } : l);
          try {
            localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(updated));
          } catch { }
          supabaseDirect.saveCompanySetting('leave_requests_data', updated).catch(() => { });
          return updated;
        });
      } else if (!res.success) {
        console.warn('[HRMSContext] leave request cloud insert notice:', res.error);
      }
    }).catch(err => {
      console.warn('[HRMSContext] leave request cloud insert notice:', err);
    });

    if (isSandwich) {
      addSandwichAuditLog({
        action: 'SANDWICH_RULE_APPLIED',
        leaveRequestId: newReq.id,
        employeeId: req.employeeId,
        policyId: sandwichCalc.appliedPolicyId,
        policyName: sandwichCalc.appliedPolicyName,
        newValue: {
          appliedLeaveDays: sandwichCalc.appliedLeaveDays,
          sandwichDays: sandwichCalc.sandwichDays,
          totalDays: finalDaysCount,
          payType: sandwichCalc.payTypeApplied
        },
        reason: `Sandwich policy applied for ${req.employeeName} (${formatDateDDMMYYYY(req.startDate)} to ${formatDateDDMMYYYY(req.endDate)}).`
      });
    }

    // 1. Resolve designated approver(s) using reporting hierarchy & approval rules
    const approvers = resolveApproversForRequest({
      employee: emp,
      module: 'leaves',
      stage: 1,
      allEmployees: employees
    });

    pushSharedNotification({
      title: isWfh ? 'New Work From Home Request' : 'New Leave Request',
      message: isWfh
        ? `${req.employeeName} (${req.employeeId}) applied for ${finalDaysCount} days Work From Home (${safeStartDate} to ${safeEndDate}). Please review.`
        : `${req.employeeName} (${req.employeeId}) applied for ${finalDaysCount} days ${req.leaveType} (${safeStartDate} to ${safeEndDate}). Please review.`,
      priority: 'Important',
      category: 'Leave',
      link: 'leaves',
      module: 'leaves',
      recordId: tempLeaveId,
      eventType: 'SUBMITTED',
      actionRequired: true,
      actionStatus: 'Pending',
      targetEmployeeIds: approvers.targetEmployeeIds,
      targetRoles: approvers.targetRoles,
      metadata: { startDate: safeStartDate, endDate: safeEndDate, daysCount: finalDaysCount, isWfh }
    });

    // 2. Ephemeral toast feedback for applicant
    notificationToastManager.showToast({
      id: `toast-${Date.now()}`,
      title: isWfh ? 'Work From Home Request Submitted' : 'Leave Request Submitted',
      message: `Your request (${safeStartDate} to ${safeEndDate}) has been submitted for approval (${approvers.approverDescription}).`,
      priority: 'Normal',
      category: 'Leave'
    });
  };

  const findEmployeeForApproval = (target?: { employeeId?: string; employeeName?: string; email?: string }) => {
    if (!target) return null;
    const targetName = String(target.employeeName || '').trim().toLowerCase();
    const targetEmail = String(target.email || '').trim().toLowerCase();
    return employees.find(emp => {
      const fullName = `${emp.firstName} ${emp.lastName}`.trim().toLowerCase();
      return (
        Boolean(target.employeeId && (emp.employeeId === target.employeeId || emp.id === target.employeeId)) ||
        Boolean(targetEmail && emp.email?.trim().toLowerCase() === targetEmail) ||
        Boolean(targetName && fullName === targetName)
      );
    }) || null;
  };

  const isApprovalTargetHR = (target?: { employeeId?: string; employeeName?: string; email?: string; role?: string; department?: string; designation?: string }) => {
    const emp = findEmployeeForApproval(target);
    const role = String(target?.role || (emp as any)?.role || '').toLowerCase();
    const dept = String(target?.department || emp?.department || '').toLowerCase();
    const designation = String(target?.designation || emp?.designation || '').toLowerCase();
    return role.includes('hr') || dept.includes('hr') || dept.includes('human resource') || designation.includes('hr');
  };

  const canCurrentUserApproveRequests = (target?: { employeeId?: string; employeeName?: string; email?: string; role?: string; department?: string; designation?: string }) => {
    const role = String(currentUser.role || '').toLowerCase();
    const designation = String((currentUser as any).designation || '').toLowerCase();
    const department = String((currentUser as any).department || '').toLowerCase();
    const isCeoUser = role === 'ceo' || role === 'super admin' || designation.includes('ceo') || currentUser.employeeId === 'EMP-000';
    if (isCeoUser) return true;
    const isHrUser = role.includes('hr') || department.includes('hr') || department.includes('human resource') || designation.includes('hr');
    if (!isHrUser) return false;
    return !isApprovalTargetHR(target);
  };

  const approveLeave = (id: string, approvedBy: string, comment?: string) => {
    const target = leaveRequests.find(l => l.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff requests can be approved only by CEO.',
        priority: 'Important',
        category: 'Leave'
      });
      return;
    }
    const approvedAt = new Date().toISOString();
    setLeaveRequests(prevLeaves => {
      const updatedLeaves = prevLeaves.map(l => {
        if (l.id === id) {
          const isWfh = l.leaveType === 'Work From Home' ||
            (l.leaveType && l.leaveType.toLowerCase().includes('work from home')) ||
            (l.leaveType && l.leaveType.toLowerCase() === 'wfh');

          // Automatically sync attendance for all dates in range without duplicates
          const datesToSync: { date: string; isSandwich: boolean }[] = [];

          if (!isWfh && l.sandwichDetails?.breakdown && l.sandwichDetails.breakdown.length > 0) {
            l.sandwichDetails.breakdown.forEach((b: SandwichCalculationDayDetail) => {
              datesToSync.push({ date: b.date, isSandwich: b.isSandwich });
            });
          } else {
            const start = new Date(l.startDate);
            const end = new Date(l.endDate);
            const cur = new Date(start);
            while (cur <= end) {
              datesToSync.push({ date: cur.toISOString().split('T')[0], isSandwich: false });
              cur.setDate(cur.getDate() + 1);
            }
          }

          setAttendanceRecords(attPrev => {
            const updated = [...attPrev];
            datesToSync.forEach(item => {
              const idx = updated.findIndex(a => a.employeeId === l.employeeId && a.date === item.date);
              const statusLabel: AttendanceRecord['status'] = isWfh ? 'Work From Home' : 'On Leave';
              const locationNote = isWfh
                ? 'Work From Home (Approved)'
                : item.isSandwich ? 'Sandwich Leave (Policy Enforced)' : 'Approved Leave';

              if (idx >= 0) {
                updated[idx] = {
                  ...updated[idx],
                  status: statusLabel,
                  workingHours: isWfh ? (updated[idx].workingHours > 0 ? updated[idx].workingHours : 8) : 0,
                  checkIn: isWfh ? (updated[idx].checkIn || '09:00 AM') : null,
                  checkOut: isWfh ? (updated[idx].checkOut || '06:00 PM') : null,
                  lateStatus: 'N/A',
                  wfhSource: isWfh ? 'Approved WFH Request' : undefined,
                  wfhReason: isWfh ? (l.reason || 'Work From Home Approved') : undefined,
                  location: {
                    lat: updated[idx].location?.lat ?? 13.151968,
                    lng: updated[idx].location?.lng ?? 80.2086053,
                    inGeofence: updated[idx].location?.inGeofence ?? true,
                    address: locationNote
                  }
                };
              } else {
                updated.push({
                  id: `ATT-${isWfh ? 'WFH' : 'LV'}-${Date.now()}-${item.date}`,
                  employeeId: l.employeeId,
                  employeeName: l.employeeName,
                  department: l.department,
                  date: item.date,
                  checkIn: isWfh ? '09:00 AM' : null,
                  checkOut: isWfh ? '06:00 PM' : null,
                  workingHours: isWfh ? 8 : 0,
                  status: statusLabel,
                  lateStatus: 'N/A',
                  wfhSource: isWfh ? 'Approved WFH Request' : undefined,
                  wfhReason: isWfh ? (l.reason || 'Work From Home Approved') : undefined,
                  location: { lat: 13.151968, lng: 80.2086053, address: locationNote, inGeofence: true },
                  faceVerified: false,
                  method: isWfh ? 'Manual Punch' : 'System Auto'
                });
              }

              if (isWfh) {
                supabaseDirect.upsertAttendanceRecord({
                  employee_id: l.employeeId,
                  date: item.date,
                  status: 'Work From Home',
                  late_status: 'N/A',
                  method: 'Manual Punch'
                }).catch(() => { });
              }
            });
            return updated;
          });

          addSandwichAuditLog({
            action: 'LEAVE_APPROVED',
            leaveRequestId: l.id,
            employeeId: l.employeeId,
            policyId: l.sandwichDetails?.appliedPolicyId,
            newValue: { approvedBy, approvedAt, daysCount: l.daysCount },
            reason: comment
              ? `Leave request approved by ${approvedBy}. Remarks: ${comment}`
              : isWfh
                ? `Work From Home request approved by ${approvedBy}. Attendance updated as [WFH] (Present).`
                : `Leave request approved by ${approvedBy}. Attendance calendar updated.`
          });

          return { ...l, status: 'Approved' as const, approvedBy, approvedAt, comment: comment !== undefined ? comment : l.comment };
        }
        return l;
      });

      try {
        localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(updatedLeaves));
      } catch { }
      supabaseDirect.saveCompanySetting('leave_requests_data', updatedLeaves).catch(() => { });
      return updatedLeaves;
    });

    if (id.length === 36) {
      supabaseDirect.updateLeaveRequestStatus(id, 'Approved', approvedBy, comment);
    }

    // Mark pending action notification as handled so it clears from approver's action required list
    notificationService.markActionHandled('leaves', id).catch(() => { });

    // Notify strictly and ONLY the employee who applied
    pushSharedNotification({
      title: target.leaveType === 'Work From Home' ? 'Work From Home Approved' : 'Leave Request Approved',
      message: `Your ${target.leaveType} request (${formatDateDDMMYYYY(target.startDate)} to ${formatDateDDMMYYYY(target.endDate)}) was approved by ${approvedBy}.${comment ? ` Remarks: ${comment}` : ''} Attendance updated.`,
      priority: 'Normal',
      category: 'Leave',
      link: 'leaves',
      module: 'leaves',
      recordId: target.id,
      eventType: 'APPROVED',
      actionRequired: false,
      targetEmployeeIds: [target.employeeId, target.employeeName].filter(Boolean) as string[]
    });
  };

  const rejectLeave = (id: string, approvedBy: string, comment?: string) => {
    const target = leaveRequests.find(l => l.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      notificationToastManager.showToast({
        id: `toast-err-${Date.now()}`,
        title: 'CEO Approval Required',
        message: 'HR staff requests can be rejected only by CEO.',
        priority: 'Important',
        category: 'Leave'
      });
      return;
    }
    const approvedAt = new Date().toISOString();
    setLeaveRequests(prevLeaves => {
      const updatedLeaves = prevLeaves.map(l => {
        if (l.id === id) {
          const isWfh = l.leaveType === 'Work From Home' ||
            (l.leaveType && l.leaveType.toLowerCase().includes('work from home')) ||
            (l.leaveType && l.leaveType.toLowerCase() === 'wfh');

          addSandwichAuditLog({
            action: 'LEAVE_REJECTED',
            leaveRequestId: l.id,
            employeeId: l.employeeId,
            reason: comment || `${isWfh ? 'Work From Home' : 'Leave'} request rejected by ${approvedBy}.`
          });
          return { ...l, status: 'Rejected' as const, approvedBy, approvedAt, comment };
        }
        return l;
      });

      try {
        localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(updatedLeaves));
      } catch { }
      supabaseDirect.saveCompanySetting('leave_requests_data', updatedLeaves).catch(() => { });
      return updatedLeaves;
    });

    if (id.length === 36) {
      supabaseDirect.updateLeaveRequestStatus(id, 'Rejected', approvedBy, comment);
    }

    // Mark pending action notification as handled
    notificationService.markActionHandled('leaves', id).catch(() => { });

    // Notify employee with rejection reason
    pushSharedNotification({
      title: target.leaveType === 'Work From Home' ? 'Work From Home Declined' : 'Leave Request Rejected',
      message: `Your ${target.leaveType} request (${formatDateDDMMYYYY(target.startDate)} to ${formatDateDDMMYYYY(target.endDate)}) was rejected by ${approvedBy}.${comment ? ` Reason: ${comment}` : ''}`,
      priority: 'Urgent',
      category: 'Leave',
      link: 'leaves',
      module: 'leaves',
      recordId: target.id,
      eventType: 'REJECTED',
      actionRequired: false,
      targetEmployeeIds: [target.employeeId, target.employeeName].filter(Boolean) as string[]
    });
  };

  const deleteLeaveRequest = async (id: string, reason?: string): Promise<boolean> => {
    const target = leaveRequests.find(l => l.id === id);
    if (!target) return false;

    // Clean up attendance if it was an approved leave
    if (target.status === 'Approved') {
      const start = new Date(target.startDate);
      const end = new Date(target.endDate);
      const cur = new Date(start);
      const dateStrings: string[] = [];
      while (cur <= end) {
        dateStrings.push(cur.toISOString().split('T')[0]);
        cur.setDate(cur.getDate() + 1);
      }
      setAttendanceRecords(prevAtt => prevAtt.filter(a => {
        const matchEmp = a.employeeId === target.employeeId;
        const matchDate = dateStrings.includes(a.date);
        const isAuto = a.id.startsWith('ATT-WFH-') || a.id.startsWith('ATT-LV-') || a.method === 'System Auto';
        return !(matchEmp && matchDate && isAuto);
      }));
    }

    const updatedLeaves = leaveRequests.filter(l => l.id !== id);
    setLeaveRequests(updatedLeaves);

    try {
      localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(updatedLeaves));
      localStorage.setItem('vrm_hrms_leave_requests', JSON.stringify(updatedLeaves));
    } catch { }

    supabaseDirect.saveCompanySetting('leave_requests_data', updatedLeaves).catch(() => { });

    if (id.length === 36) {
      await supabaseDirect.deleteLeaveRequest(id);
    }

    addSandwichAuditLog({
      action: 'LEAVE_CANCELLED',
      leaveRequestId: target.id,
      employeeId: target.employeeId,
      reason: reason || `Leave request removed/deleted by ${currentUser.name || currentUser.role}.`
    });

    // Mark pending action notification as handled
    notificationService.markActionHandled('leaves', id).catch(() => { });

    // Notify approver that request is withdrawn
    const applicantEmp = employees.find(e => e.employeeId === target.employeeId || e.id === target.employeeId);
    const approvers = resolveApproversForRequest({
      employee: applicantEmp,
      module: 'leaves',
      stage: 1,
      allEmployees: employees
    });

    pushSharedNotification({
      title: 'Leave Request Withdrawn',
      message: `${target.employeeName} (${target.employeeId}) cancelled their ${target.leaveType} application (${formatDateDDMMYYYY(target.startDate)} to ${formatDateDDMMYYYY(target.endDate)}). Action no longer required.`,
      priority: 'Normal',
      category: 'Leave',
      link: 'leaves',
      module: 'leaves',
      recordId: target.id,
      eventType: 'CANCELLED',
      actionRequired: false,
      targetEmployeeIds: approvers.targetEmployeeIds,
      targetRoles: approvers.targetRoles
    });

    return true;
  };

  const addDaysIsoHelper = (iso: string, delta: number): string => {
    const dt = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
    if (Number.isNaN(dt.getTime())) return iso;
    dt.setUTCDate(dt.getUTCDate() + delta);
    return dt.toISOString().slice(0, 10);
  };

  const daysBetweenInclusiveHelper = (startIso: string, endIso: string): number => {
    const s = new Date(`${startIso.slice(0, 10)}T12:00:00Z`).getTime();
    const e = new Date(`${endIso.slice(0, 10)}T12:00:00Z`).getTime();
    if (Number.isNaN(s) || Number.isNaN(e) || e < s) return 1;
    return Math.max(1, Math.round((e - s) / 86400000) + 1);
  };

  const matchesEmployeeLeaveHelper = (l: LeaveRequest, employee: Employee): boolean => {
    const empCode = String(employee.employeeId || '').toLowerCase().trim();
    const empUid = String(employee.id || '').toLowerCase().trim();
    const empName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim().toLowerCase();
    const lEmp = String(l.employeeId || '').toLowerCase().trim();
    const lName = String(l.employeeName || '').toLowerCase().trim();
    return Boolean(
      (empCode && lEmp === empCode) ||
      (empUid && lEmp === empUid) ||
      (empName && lName === empName)
    );
  };

  const isWfhOrRemoteTypeHelper = (leaveType?: string): boolean => {
    const lt = String(leaveType || '').toLowerCase().trim();
    return (
      lt.includes('work from home') ||
      lt === 'wfh' ||
      lt.includes('wfo') ||
      lt.includes('work from office') ||
      lt.includes('field visit') ||
      lt.includes('on duty')
    );
  };

  const applyMusterRollPaidLeave = async (params: {
    employee: Employee;
    dateStr: string;
    leaveType: string;
    reason: string;
    approvedBy: string;
  }): Promise<{ success: boolean; leaveId?: string; error?: string }> => {
    const { employee, dateStr, leaveType, reason, approvedBy } = params;
    const normDate = normalizeToYYYYMMDD(dateStr) || dateStr;
    const empCode = employee.employeeId || employee.id;
    const fullName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || 'Staff';
    const nowIso = new Date().toISOString();
    const safeReason = (reason && reason.trim().length >= 5)
      ? reason.trim()
      : `Manual ${leaveType} regularized via Muster Roll by ${approvedBy}`;

    const persistLeaves = (list: LeaveRequest[]) => {
      setLeaveRequests(list);
      try {
        localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(list));
      } catch { }
      supabaseDirect.saveCompanySetting('leave_requests_data', list).catch(() => { });
    };

    const existingApproved = leaveRequests.find(l => {
      if (l.status !== 'Approved' || isWfhOrRemoteTypeHelper(l.leaveType)) return false;
      if (!matchesEmployeeLeaveHelper(l, employee)) return false;
      const s = normalizeToYYYYMMDD(l.startDate) || l.startDate;
      const e = normalizeToYYYYMMDD(l.endDate) || l.endDate || s;
      return normDate >= s && normDate <= e;
    });

    if (existingApproved) {
      const s = normalizeToYYYYMMDD(existingApproved.startDate) || existingApproved.startDate;
      const e = normalizeToYYYYMMDD(existingApproved.endDate) || existingApproved.endDate || s;
      const sameType =
        String(existingApproved.leaveType || '').trim().toLowerCase() === leaveType.trim().toLowerCase() &&
        !existingApproved.hrOverride?.isOverridden &&
        Number(existingApproved.paidDaysCount ?? 1) > 0;

      if (sameType) {
        return { success: true, leaveId: existingApproved.id };
      }

      if (s === normDate && e === normDate) {
        // Single-day approved leave on this date -> switch its leaveType cleanly so old type restores +1 and new type deducts -1
        const updatedList = leaveRequests.map(l =>
          l.id === existingApproved.id
            ? {
              ...l,
              leaveType,
              daysCount: 1,
              paidDaysCount: 1,
              unpaidDaysCount: 0,
              reason: safeReason,
              approvedBy,
              approvedAt: nowIso,
              hrOverride: undefined,
            }
            : l
        );
        persistLeaves(updatedList);
        if (existingApproved.id.length === 36) {
          await supabaseDirect.updateLeaveRequest(existingApproved.id, {
            leave_type: leaveType,
            days_count: 1,
            reason: safeReason,
            status: 'Approved',
            approved_by: approvedBy,
            approved_at: nowIso,
          }).catch(() => false);
        }
        return { success: true, leaveId: existingApproved.id };
      }

      // Multi-day leave covering normDate with a different type -> carve out normDate and insert single-day leave
      await clearMusterRollLeaveForDate({
        employee,
        dateStr: normDate,
        reason: `Switched ${normDate} to ${leaveType} via Muster Roll`,
      });
    }

    const tempLeaveId = `LR-MR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newLeave: LeaveRequest = {
      id: tempLeaveId,
      employeeId: empCode,
      employeeName: fullName,
      department: employee.department || 'General',
      leaveType,
      startDate: normDate,
      endDate: normDate,
      daysCount: 1,
      paidDaysCount: 1,
      unpaidDaysCount: 0,
      reason: safeReason,
      status: 'Approved',
      appliedDate: getTodayKolkata(),
      approvedBy,
      approvedAt: nowIso,
      isSandwichApplied: false,
      sandwichDays: 0,
      unpaidSandwichDays: 0,
    };

    setLeaveRequests(prev => {
      const next = [newLeave, ...prev];
      try {
        localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(next));
      } catch { }
      supabaseDirect.saveCompanySetting('leave_requests_data', next).catch(() => { });
      return next;
    });

    if (supabaseDirect.isRestAvailable()) {
      try {
        const res = await supabaseDirect.insertLeaveRequest({
          employee_id: employee.id || empCode,
          leave_type: leaveType,
          start_date: normDate,
          end_date: normDate,
          days_count: 1,
          reason: safeReason,
          status: 'Approved',
          approved_by: approvedBy,
          approved_at: nowIso,
        });
        if (res.success && res.data?.id) {
          const dbId = String(res.data.id);
          setLeaveRequests(curr => {
            const updated = curr.map(l => (l.id === tempLeaveId ? { ...l, id: dbId } : l));
            try {
              localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(updated));
            } catch { }
            supabaseDirect.saveCompanySetting('leave_requests_data', updated).catch(() => { });
            return updated;
          });
          return { success: true, leaveId: dbId };
        }
      } catch (err) {
        console.warn('[HRMSContext] applyMusterRollPaidLeave cloud insert notice:', err);
      }
    }

    return { success: true, leaveId: tempLeaveId };
  };

  const clearMusterRollLeaveForDate = async (params: {
    employee: Employee;
    dateStr: string;
    reason?: string;
  }): Promise<void> => {
    const { employee, dateStr } = params;
    const normDate = normalizeToYYYYMMDD(dateStr) || dateStr;
    const nowIso = new Date().toISOString();

    const matchingLeaves = leaveRequests.filter(l => {
      if (l.status !== 'Approved') return false;
      if (!matchesEmployeeLeaveHelper(l, employee)) return false;
      const s = normalizeToYYYYMMDD(l.startDate) || l.startDate;
      const e = normalizeToYYYYMMDD(l.endDate) || l.endDate || s;
      return normDate >= s && normDate <= e;
    });

    if (matchingLeaves.length === 0) return;

    const idsToDelete: string[] = [];
    const patchesToApply: Array<{ id: string; startDate: string; endDate: string; daysCount: number }> = [];
    const splitRightInserts: LeaveRequest[] = [];

    const nextLeaves: LeaveRequest[] = [];
    for (const l of leaveRequests) {
      const isMatch = matchingLeaves.some(m => m.id === l.id);
      if (!isMatch) {
        nextLeaves.push(l);
        continue;
      }

      const s = normalizeToYYYYMMDD(l.startDate) || l.startDate;
      const e = normalizeToYYYYMMDD(l.endDate) || l.endDate || s;
      if (s === normDate && e === normDate) {
        if (l.id.length === 36) idsToDelete.push(l.id);
        continue;
      }

      if (s === normDate && e > normDate) {
        const newStart = addDaysIsoHelper(normDate, 1);
        const newDays = daysBetweenInclusiveHelper(newStart, e);
        const isUnpaid = Number(l.paidDaysCount ?? newDays) <= 0 && Number(l.unpaidDaysCount ?? 0) > 0;
        nextLeaves.push({
          ...l,
          startDate: newStart,
          daysCount: newDays,
          paidDaysCount: isUnpaid ? 0 : newDays,
          unpaidDaysCount: isUnpaid ? newDays : 0,
        });
        if (l.id.length === 36) {
          patchesToApply.push({ id: l.id, startDate: newStart, endDate: e, daysCount: newDays });
        }
      } else if (e === normDate && s < normDate) {
        const newEnd = addDaysIsoHelper(normDate, -1);
        const newDays = daysBetweenInclusiveHelper(s, newEnd);
        const isUnpaid = Number(l.paidDaysCount ?? newDays) <= 0 && Number(l.unpaidDaysCount ?? 0) > 0;
        nextLeaves.push({
          ...l,
          endDate: newEnd,
          daysCount: newDays,
          paidDaysCount: isUnpaid ? 0 : newDays,
          unpaidDaysCount: isUnpaid ? newDays : 0,
        });
        if (l.id.length === 36) {
          patchesToApply.push({ id: l.id, startDate: s, endDate: newEnd, daysCount: newDays });
        }
      } else {
        // normDate is strictly in the middle of [s, e]: split into [s, normDate-1] and [normDate+1, e]
        const leftEnd = addDaysIsoHelper(normDate, -1);
        const leftDays = daysBetweenInclusiveHelper(s, leftEnd);
        const rightStart = addDaysIsoHelper(normDate, 1);
        const rightDays = daysBetweenInclusiveHelper(rightStart, e);
        const isUnpaid = Number(l.paidDaysCount ?? leftDays) <= 0 && Number(l.unpaidDaysCount ?? 0) > 0;

        nextLeaves.push({
          ...l,
          endDate: leftEnd,
          daysCount: leftDays,
          paidDaysCount: isUnpaid ? 0 : leftDays,
          unpaidDaysCount: isUnpaid ? leftDays : 0,
        });
        if (l.id.length === 36) {
          patchesToApply.push({ id: l.id, startDate: s, endDate: leftEnd, daysCount: leftDays });
        }

        const rightSegment: LeaveRequest = {
          ...l,
          id: `LR-SPLIT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          startDate: rightStart,
          endDate: e,
          daysCount: rightDays,
          paidDaysCount: isUnpaid ? 0 : rightDays,
          unpaidDaysCount: isUnpaid ? rightDays : 0,
          approvedAt: l.approvedAt || nowIso,
        };
        nextLeaves.push(rightSegment);
        splitRightInserts.push(rightSegment);
      }
    }

    setLeaveRequests(nextLeaves);
    try {
      localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(nextLeaves));
    } catch { }
    supabaseDirect.saveCompanySetting('leave_requests_data', nextLeaves).catch(() => { });

    if (supabaseDirect.isRestAvailable()) {
      for (const id of idsToDelete) {
        await supabaseDirect.deleteLeaveRequest(id).catch(() => false);
      }
      for (const patch of patchesToApply) {
        await supabaseDirect.updateLeaveRequest(patch.id, {
          start_date: patch.startDate,
          end_date: patch.endDate,
          days_count: patch.daysCount,
        }).catch(() => false);
      }
      for (const seg of splitRightInserts) {
        await supabaseDirect.insertLeaveRequest({
          employee_id: employee.id || seg.employeeId,
          leave_type: seg.leaveType,
          start_date: seg.startDate,
          end_date: seg.endDate,
          days_count: seg.daysCount,
          reason: seg.reason || 'Approved leave (adjusted via Muster Roll)',
          status: 'Approved',
          approved_by: seg.approvedBy,
          approved_at: seg.approvedAt,
        }).catch(() => null);
      }
    }
  };

  const addShift = (shiftData: Omit<Shift, 'id' | 'assignedEmployeeCount'>) => {
    const assignmentsList = Array.isArray(shiftData.assignments) ? shiftData.assignments : [];
    const tempId = `SH-${Date.now()}`;
    const newShift: Shift = {
      ...shiftData,
      assignments: assignmentsList,
      id: tempId,
      assignedEmployeeCount: assignmentsList.length
    };
    setShifts(prev => [...prev, newShift]);
    supabaseDirect.insertShift({
      company_id: currentUser.company_id || currentUser.companyId || 'company-a',
      shift_name: shiftData.shiftName,
      start_time: shiftData.startTime,
      end_time: shiftData.endTime,
      break_duration_mins: shiftData.breakDurationMins,
      working_hours: shiftData.workingHours,
      grace_period_mins: shiftData.gracePeriodMins,
      color: shiftData.color,
    }).then(res => {
      if (res.data?.id) {
        setShifts(curr => curr.map(s => s.id === tempId ? { ...s, id: res.data.id } : s));
      }
    });
  };

  const updateShift = (id: string, updates: Partial<Shift>) => {
    setShifts(prev => {
      const target = prev.find(s => s.id === id);
      const oldName = target?.shiftName;
      const updatedList = prev.map(s => s.id === id ? { ...s, ...updates } : s);
      if (updates.shiftName && oldName && updates.shiftName !== oldName) {
        setEmployees(empList => empList.map(emp => {
          if (emp.workShift === oldName) {
            return { ...emp, workShift: updates.shiftName! };
          }
          return emp;
        }));
      }
      return updatedList;
    });
    if (id.length === 36) {
      supabaseDirect.updateShift(id, updates);
    }
  };

  const deleteShift = (id: string) => {
    setShifts(prev => prev.filter(s => s.id !== id));
    if (id.length === 36) {
      supabaseDirect.deleteShift(id);
    }
  };

  const bulkAssignShift = async (
    shiftId: string,
    employeeIds: string[],
    effectiveFrom: string = getTodayKolkata()
  ): Promise<{ success: boolean; updatedCount: number }> => {
    const targetShift = shifts.find(s => s.id === shiftId || s.shiftName === shiftId);
    if (!targetShift) return { success: false, updatedCount: 0 };

    const targetIdSet = new Set(employeeIds.map(id => String(id).trim().toLowerCase()).filter(Boolean));
    const matchedEmps = employees.filter(
      e =>
        targetIdSet.has(String(e.id || '').trim().toLowerCase()) ||
        targetIdSet.has(String(e.employeeId || '').trim().toLowerCase())
    );
    if (matchedEmps.length === 0) return { success: false, updatedCount: 0 };

    const allMatchedKeys = new Set<string>();
    matchedEmps.forEach(e => {
      if (e.id) allMatchedKeys.add(String(e.id).trim().toLowerCase());
      if (e.employeeId) allMatchedKeys.add(String(e.employeeId).trim().toLowerCase());
    });

    // 1. Update employees state immediately
    setEmployees(prev =>
      prev.map(emp => {
        const isTarget =
          allMatchedKeys.has(String(emp.id || '').trim().toLowerCase()) ||
          allMatchedKeys.has(String(emp.employeeId || '').trim().toLowerCase());
        if (!isTarget) return emp;
        return {
          ...emp,
          workShift: targetShift.shiftName,
        };
      })
    );

    // 2. Update shifts state immediately (remove from other shifts, add to targetShift)
    setShifts(prev =>
      prev.map(s => {
        const currentList = Array.isArray(s.assignments) ? s.assignments : [];
        const filteredOut = currentList.filter(a => {
          const aId = typeof a === 'string' ? a : a?.employeeId || '';
          return !allMatchedKeys.has(String(aId).trim().toLowerCase());
        });
        if (s.id === targetShift.id) {
          const newItems = matchedEmps.map(e => ({
            employeeId: e.employeeId || e.id,
            status: 'ACTIVE' as const,
          }));
          const combined = [...filteredOut, ...newItems];
          return {
            ...s,
            assignments: combined as any,
            assignedEmployeeCount: combined.length,
          };
        }
        return {
          ...s,
          assignments: filteredOut as any,
          assignedEmployeeCount: filteredOut.length,
        };
      })
    );

    // 3. Persist shift assignments through authenticated backend API (eliminating concurrent company_settings full-map races)
    const token = authService.getToken();
    if (token && targetShift.id && targetShift.id.length === 36) {
      try {
        await fetch(`${API_BASE_URL}/shifts/${encodeURIComponent(targetShift.id)}/assign`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify({
            employeeIds: matchedEmps.map(e => e.id || e.employeeId),
            effectiveFrom,
          }),
        });
      } catch {
        // Fallback to sequential profile-sync per employee
        for (const emp of matchedEmps) {
          await updateEmployee(emp.id || emp.employeeId, { workShift: targetShift.shiftName }, {
            changedFields: ['workShift'],
            shiftEffectiveFrom: effectiveFrom,
          }).catch(() => { });
        }
      }
    } else {
      for (const emp of matchedEmps) {
        await updateEmployee(emp.id || emp.employeeId, { workShift: targetShift.shiftName }, {
          changedFields: ['workShift'],
          shiftEffectiveFrom: effectiveFrom,
        }).catch(() => { });
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
    }

    return { success: true, updatedCount: matchedEmps.length };
  };

  // Policy Management Methods
  const addLeavePolicy = (policyData: Omit<LeavePolicyItem, 'id'>) => {
    const newPolicy: LeavePolicyItem = {
      ...policyData,
      id: `lp-${Date.now()}`
    };
    setLeavePolicies(prev => {
      const next = [...prev, newPolicy];
      supabaseDirect.saveCompanySetting('leave_policies_data', next).catch(() => { });
      return next;
    });
  };

  const updateLeavePolicy = (id: string, updates: Partial<LeavePolicyItem>) => {
    setLeavePolicies(prev => {
      const next = prev.map(p => p.id === id ? { ...p, ...updates } : p);
      supabaseDirect.saveCompanySetting('leave_policies_data', next).catch(() => { });
      return next;
    });
  };

  const deleteLeavePolicy = (id: string) => {
    setLeavePolicies(prev => {
      const next = prev.filter(p => p.id !== id);
      supabaseDirect.saveCompanySetting('leave_policies_data', next).catch(() => { });
      return next;
    });
  };

  const addHolidayPolicy = (holidayData: Omit<HolidayItem, 'id'>) => {
    const newHoliday: HolidayItem = {
      ...holidayData,
      id: `hp-${Date.now()}`
    };
    setHolidayPolicies(prev => {
      const next = [...prev, newHoliday];
      supabaseDirect.saveCompanySetting('holiday_policies_data', next).catch(() => { });
      return next;
    });
  };

  const updateHolidayPolicy = (id: string, updates: Partial<HolidayItem>) => {
    setHolidayPolicies(prev => {
      const next = prev.map(h => h.id === id ? { ...h, ...updates } : h);
      supabaseDirect.saveCompanySetting('holiday_policies_data', next).catch(() => { });
      return next;
    });
  };

  const deleteHolidayPolicy = (id: string) => {
    setHolidayPolicies(prev => {
      const next = prev.filter(h => h.id !== id);
      supabaseDirect.saveCompanySetting('holiday_policies_data', next).catch(() => { });
      return next;
    });
  };

  const addAttendancePolicy = (policyData: Omit<AttendancePolicyItem, 'id'>) => {
    const newPolicy: AttendancePolicyItem = {
      ...policyData,
      id: `ap-${Date.now()}`
    };
    setAttendancePolicies(prev => {
      const next = [...prev, newPolicy];
      supabaseDirect.saveCompanySetting('attendance_policies_data', next).catch(() => { });
      return next;
    });
  };

  const updateAttendancePolicy = (id: string, updates: Partial<AttendancePolicyItem>) => {
    setAttendancePolicies(prev => {
      const next = prev.map(p => p.id === id ? { ...p, ...updates } : p);
      supabaseDirect.saveCompanySetting('attendance_policies_data', next).catch(() => { });
      return next;
    });
  };

  const deleteAttendancePolicy = (id: string) => {
    setAttendancePolicies(prev => {
      const next = prev.filter(p => p.id !== id);
      supabaseDirect.saveCompanySetting('attendance_policies_data', next).catch(() => { });
      return next;
    });
  };

  const addWeeklySchedule = (scheduleData: Omit<WeeklyScheduleItem, 'id'>) => {
    const newSchedule: WeeklyScheduleItem = {
      ...scheduleData,
      id: `wp-${Date.now()}`
    };
    setWeeklySchedules(prev => {
      const next = [...prev, newSchedule];
      supabaseDirect.saveCompanySetting('weekly_schedules_data', next).catch(() => { });
      return next;
    });
  };

  const updateWeeklySchedule = (id: string, updates: Partial<WeeklyScheduleItem>) => {
    setWeeklySchedules(prev => {
      const next = prev.map(w => w.id === id ? { ...w, ...updates } : w);
      supabaseDirect.saveCompanySetting('weekly_schedules_data', next).catch(() => { });
      return next;
    });
  };

  const deleteWeeklySchedule = (id: string) => {
    setWeeklySchedules(prev => {
      const next = prev.filter(w => w.id !== id);
      supabaseDirect.saveCompanySetting('weekly_schedules_data', next).catch(() => { });
      return next;
    });
  };

  const updateAttendanceConfig = (updates: Partial<GlobalAttendanceConfig>) => {
    setAttendanceConfig(prev => {
      const next = { ...prev, ...updates };
      supabaseDirect.saveCompanySetting('attendance_config_data', next).catch(() => { });
      return next;
    });
  };

  const addPolicyDocument = (docData: Omit<PolicyDocumentItem, 'id'>) => {
    const newDoc: PolicyDocumentItem = {
      ...docData,
      id: `p-${Date.now()}`
    };
    setPolicyDocuments(prev => {
      const next = [...prev, newDoc];
      supabaseDirect.saveCompanySetting('policy_documents_data', next).catch(() => { });
      return next;
    });
  };

  const updatePolicyDocument = (id: string, updates: Partial<PolicyDocumentItem>) => {
    setPolicyDocuments(prev => {
      const next = prev.map(d => d.id === id ? { ...d, ...updates } : d);
      supabaseDirect.saveCompanySetting('policy_documents_data', next).catch(() => { });
      return next;
    });
  };

  const deletePolicyDocument = (id: string) => {
    setPolicyDocuments(prev => {
      const next = prev.filter(d => d.id !== id);
      supabaseDirect.saveCompanySetting('policy_documents_data', next).catch(() => { });
      return next;
    });
  };

  const updateBusinessSettings = (updates: Partial<BusinessProfileSettings>) => {
    setBusinessSettings(prev => {
      const next = { ...prev, ...updates };
      supabaseDirect.saveCompanySetting('business_settings_data', next).catch(() => { });
      return next;
    });
  };

  const SHIFT_REQUESTS_KEY = 'shift_requests_vps_data';

  // Read-merge-write so concurrent submissions/approvals from different users are not lost
  const persistShiftRequests = async (changed: ShiftRequest[]) => {
    if (!changed.length) return;
    try {
      // Immediate localStorage persistence so shift requests never vanish
      try {
        const currentSaved = localStorage.getItem('vrm_hrms_shift_requests_persistent');
        const list: ShiftRequest[] = currentSaved ? JSON.parse(currentSaved) : [];
        const map = new Map<string, ShiftRequest>(list.map(r => [r.id, r]));
        changed.forEach(r => map.set(r.id, r));
        const mergedLocal = Array.from(map.values()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        localStorage.setItem('vrm_hrms_shift_requests_persistent', JSON.stringify(mergedLocal));
      } catch { }

      const remote = await supabaseDirect.getCompanySetting(SHIFT_REQUESTS_KEY);
      const map = new Map<string, ShiftRequest>((Array.isArray(remote) ? remote : []).map((r: ShiftRequest) => [r.id, r]));
      changed.forEach(r => {
        const existing = map.get(r.id);
        if (!existing || (r.updatedAt || '') >= (existing.updatedAt || '')) {
          map.set(r.id, r);
        }
      });
      const merged = Array.from(map.values()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      await supabaseDirect.saveCompanySetting(SHIFT_REQUESTS_KEY, merged);
      try {
        localStorage.setItem('vrm_hrms_shift_requests_persistent', JSON.stringify(merged));
      } catch { }
    } catch (err) {
      console.warn('[HRMSContext] shift request cloud save notice:', err);
    }
  };

  const sameEmployeeKey = (a?: string, b?: string) =>
    !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

  const requestShiftChange = (req: Omit<ShiftRequest, 'id' | 'status'>) => {
    const reasonValidation = validateRequestReason(req.reason);
    if (!reasonValidation.valid) {
      alert(reasonValidation.error || REQUEST_REASON_ERROR_MESSAGE);
      return;
    }

    const dateVal = validateRequestDate(req.requestedDate);
    if (!dateVal.valid) {
      alert(dateVal.error || PAST_DATE_ERROR_MESSAGE);
      addNotification({
        title: 'Invalid Request Date',
        message: dateVal.error || PAST_DATE_ERROR_MESSAGE,
        priority: 'Important',
        category: 'Shift'
      });
      return;
    }

    const dupCheck = checkDuplicateShiftRequest(shiftRequests, req.employeeId, req.requestedDate);
    if (dupCheck.hasDuplicate) {
      alert(dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE);
      addNotification({
        title: 'Duplicate Shift Request',
        message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE,
        priority: 'Important',
        category: 'Shift'
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const newReq: ShiftRequest = {
      ...req,
      reason: reasonValidation.value!,
      id: `SR-${Date.now()}`,
      status: 'Pending',
      createdAt: nowIso,
      updatedAt: nowIso
    };
    setShiftRequests(prev => [newReq, ...prev]);
    persistShiftRequests([newReq]);

    // Notify approvers (CEO + HR) on their own login
    pushSharedNotification({
      title: 'New Shift Change Request',
      message: `${req.employeeName} requested a shift change from ${req.currentShift} to ${req.requestedShift} (effective ${req.requestedDate}). Reason: ${reasonValidation.value}`,
      priority: 'Important',
      category: 'Shift',
      link: 'shifts',
      targetRoles: ['CEO', 'HR']
    });

    addNotification({
      title: 'Shift Request Submitted',
      message: `Your request to switch to ${req.requestedShift} has been sent to HR / CEO for approval.`,
      priority: 'Normal',
      category: 'Shift'
    });
  };

  const approveShiftRequest = (id: string, approvedBy: string) => {
    const target = shiftRequests.find(r => r.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff shift requests can be approved only by CEO.',
        priority: 'Important',
        category: 'Shift'
      });
      return;
    }
    const updated: ShiftRequest = { ...target, status: 'Approved', approvedBy, updatedAt: new Date().toISOString() };
    const requestedShift = shifts.find(shift => shift.id === updated.requestedShiftId)
      || shifts.find(shift => shift.shiftName === updated.requestedShift);
    if (requestedShift?.id?.length === 36) {
      supabaseDirect.saveEmployeeShiftAssignment(updated.employeeId, requestedShift.id, updated.requestedDate).catch(() => false);
    }

    setShiftRequests(prev => prev.map(r => r.id === id ? updated : r));
    if (updated.requestedDate <= getTodayKolkata() && (updated.employeeId || updated.employeeName)) {
      setEmployees(empList => empList.map(emp => {
        const matchesId = sameEmployeeKey(updated.employeeId, emp.employeeId) || sameEmployeeKey(updated.employeeId, emp.id);
        const matchesName = sameEmployeeKey(updated.employeeName, `${emp.firstName} ${emp.lastName}`);
        return (matchesId || matchesName) ? { ...emp, workShift: updated.requestedShift } : emp;
      }));
    }
    persistShiftRequests([updated]);

    pushSharedNotification({
      title: 'Shift Request Approved',
      message: `Your shift change to ${updated.requestedShift} (effective ${updated.requestedDate}) was approved by ${approvedBy}.`,
      priority: 'Normal',
      category: 'Shift',
      link: 'shifts',
      targetEmployeeIds: [updated.employeeId, updated.employeeName].filter(Boolean) as string[]
    });
    pushSharedNotification({
      title: 'Shift Request Approved',
      message: `${updated.employeeName}'s shift change to ${updated.requestedShift} was approved by ${approvedBy}.`,
      priority: 'Normal',
      category: 'Shift',
      link: 'shifts',
      targetRoles: ['CEO', 'HR']
    });
    addNotification({
      title: 'Shift Request Approved',
      message: `You approved ${updated.employeeName}'s shift change to ${updated.requestedShift}.`,
      priority: 'Normal',
      category: 'Shift'
    });
  };

  const rejectShiftRequest = (id: string, rejectedBy: string, reason?: string) => {
    const target = shiftRequests.find(r => r.id === id);
    if (!target) return;
    if (!canCurrentUserApproveRequests({ employeeId: target.employeeId, employeeName: target.employeeName })) {
      addNotification({
        title: 'CEO Approval Required',
        message: 'HR staff shift requests can be rejected only by CEO.',
        priority: 'Important',
        category: 'Shift'
      });
      return;
    }
    const finalReason = reason || 'Shift swap request was declined by management.';
    const updated: ShiftRequest = { ...target, status: 'Rejected', rejectedBy, rejectionReason: finalReason, updatedAt: new Date().toISOString() };

    setShiftRequests(prev => prev.map(r => r.id === id ? updated : r));
    persistShiftRequests([updated]);

    pushSharedNotification({
      title: 'Shift Request Declined',
      message: `Your shift change to ${updated.requestedShift} was declined by ${rejectedBy}. Reason: ${finalReason}`,
      priority: 'Important',
      category: 'Shift',
      link: 'shifts',
      targetEmployeeIds: [updated.employeeId, updated.employeeName].filter(Boolean) as string[]
    });
    pushSharedNotification({
      title: 'Shift Request Declined',
      message: `${updated.employeeName}'s shift change to ${updated.requestedShift} was declined by ${rejectedBy}.`,
      priority: 'Normal',
      category: 'Shift',
      link: 'shifts',
      targetRoles: ['CEO', 'HR']
    });
    addNotification({
      title: 'Shift Request Declined',
      message: `You declined ${updated.employeeName}'s shift change request.`,
      priority: 'Important',
      category: 'Shift'
    });
  };

  /** Fallback for legacy shift swap requests only when employee has no authoritative workShift saved in PostgreSQL. */
  const applyApprovedShiftsToEmployees = (requests: ShiftRequest[]) => {
    const latestByKey = new Map<string, ShiftRequest>();
    requests
      .filter(r => r && r.status === 'Approved' && r.requestedShift && r.requestedDate <= getTodayKolkata())
      .forEach(r => {
        const ts = r.updatedAt || r.createdAt || '';
        [r.employeeId, r.employeeName].filter(Boolean).forEach(k => {
          const key = String(k).trim().toLowerCase();
          const prev = latestByKey.get(key);
          if (!prev || ts >= (prev.updatedAt || prev.createdAt || '')) latestByKey.set(key, r);
        });
      });
    if (latestByKey.size === 0) return;
    setEmployees(empList => {
      let changed = false;
      const next = empList.map(emp => {
        // Never overwrite an authoritative workShift saved in PostgreSQL
        if (emp.workShift && emp.workShift !== 'SH-01') {
          return emp;
        }
        const r = latestByKey.get((emp.employeeId || '').trim().toLowerCase())
          || latestByKey.get((emp.id || '').trim().toLowerCase())
          || latestByKey.get(`${emp.firstName} ${emp.lastName}`.trim().toLowerCase());
        if (r && emp.workShift !== r.requestedShift) {
          changed = true;
          return { ...emp, workShift: r.requestedShift };
        }
        return emp;
      });
      return changed ? next : empList;
    });
  };

  const addTask = (tsk: Omit<TaskItem, 'id' | 'createdAt'>) => {
    const newTask: TaskItem = {
      ...tsk,
      id: `TSK-${Date.now()}`,
      createdAt: new Date().toISOString().split('T')[0]
    };
    setTasks(prev => [newTask, ...prev]);

    addNotification({
      title: 'New Task Assigned',
      message: `Task "${tsk.title}" assigned to ${tsk.assignedEmployeeName}.`,
      priority: tsk.priority === 'Urgent' ? 'Urgent' : 'Normal',
      category: 'Task'
    });
  };

  const updateTaskStatus = (id: string, status: TaskItem['status']) => {
    setTasks(prev => prev.map(t => {
      if (t.id === id) {
        // Boost employee performance score on completion!
        if (status === 'Completed') {
          setPerformanceScores(perfPrev => perfPrev.map(p => {
            if (p.employeeId === t.assignedEmployeeId) {
              const newComp = Math.min(100, p.taskCompletionRate + 4);
              const newScore = Math.min(100, p.overallScore + 2);
              return { ...p, taskCompletionRate: newComp, overallScore: newScore };
            }
            return p;
          }));
        }
        return { ...t, status };
      }
      return t;
    }));
  };

  const deleteTask = (id: string) => {
    const targetEnhanced = enhancedTasks.find(t => t.id === id);
    const targetLegacy = tasks.find(t => t.id === id);
    const targetTask = targetEnhanced || targetLegacy;
    if (targetTask && !isTaskAssignedByUser(targetTask, currentUser, employees)) {
      window.alert('Only the person who assigned this task can delete it.');
      return;
    }

    setTasks(prev => prev.filter(t => t.id !== id));
    setEnhancedTasks(prev => prev.filter(t => t.id !== id));
    void supabaseDirect.deleteTask(id).then((ok) => {
      if (!ok) {
        if (targetLegacy) {
          setTasks(prev => (prev.some(t => t.id === id) ? prev : [...prev, targetLegacy]));
        }
        if (targetEnhanced) {
          setEnhancedTasks(prev => (prev.some(t => t.id === id) ? prev : [...prev, targetEnhanced]));
        }
        window.alert('Only the person who assigned this task can delete it.');
      }
    });
  };

  // ─────────────────────────────────────────────────────────────
  // Enterprise Enhanced Task Handlers
  // ─────────────────────────────────────────────────────────────

  const createEnhancedTask = (
    taskData: Omit<TaskItemEnhanced, 'id' | 'taskNumber' | 'overallProgress' | 'overallStatus' | 'updates' | 'comments' | 'attachments' | 'timeline' | 'auditLogs' | 'createdAt' | 'updatedAt'> & Partial<Pick<TaskItemEnhanced, 'assignees' | 'attachments'>>
  ): TaskItemEnhanced => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const taskId = `TSK-${Date.now()}`;
    const taskNumber = `TSK-2026-${(enhancedTasks.length + 1).toString().padStart(3, '0')}`;

    // Normalize and filter assignees to prevent self-assignment ("oru person own task assign pannakudathu")
    const creatorCleanName = (taskData.assignedBy || taskData.createdBy || currentUser.name || '').replace(/\s*\([^)]*\)/g, '').toLowerCase().trim();
    const rawAssignees: TaskAssignee[] = taskData.assignees || [];

    const finalResponsiblePersonId = taskData.responsiblePersonId || (rawAssignees[0]?.employeeId) || '';
    const finalResponsiblePersonName = taskData.responsiblePersonName || (rawAssignees[0]?.employeeName) || '';
    const finalAssignedBy = taskData.assignedBy || `${currentUser.name} (${currentUser.role})`;

    const preparedAssignees: TaskAssignee[] = rawAssignees.map((asn, idx) => {
      const emp = employees.find(e => e.employeeId === asn.employeeId || e.id === asn.employeeId);
      return {
        id: asn.id || `ASN-${Date.now()}-${idx}`,
        taskId,
        employeeId: asn.employeeId,
        employeeName: asn.employeeName || (emp ? `${emp.firstName} ${emp.lastName}` : 'Assignee'),
        employeeEmail: asn.employeeEmail || emp?.email || '',
        employeeDepartment: asn.employeeDepartment || emp?.department || taskData.department,
        employeeAvatar: asn.employeeAvatar || emp?.avatar || '',
        role: asn.role || (asn.employeeId === finalResponsiblePersonId ? 'RESPONSIBLE' : 'ASSIGNEE'),
        individualStatus: asn.individualStatus || 'Pending',
        progressPercentage: asn.progressPercentage || 0,
        actualStartDate: asn.actualStartDate,
        completedDate: asn.completedDate,
        latestRemark: asn.latestRemark,
        completionEvidence: asn.completionEvidence,
        assignedAt: asn.assignedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    });

    const { overallStatus, overallProgress } = computeTaskOverallStatusAndProgress(
      preparedAssignees,
      'OPEN',
      taskData.dueDate
    );

    const initialTimeline = [
      {
        id: `TL-${Date.now()}`,
        taskId,
        title: taskData.sourceType === 'MOM' ? 'Task Created from Meeting Action Item' : 'Task Created',
        description: `Created by ${taskData.createdBy || currentUser.name} and assigned to ${preparedAssignees.map(a => a.employeeName).join(', ')}.`,
        timestamp: `${today} ${nowTime}`,
        iconType: (taskData.sourceType === 'MOM' ? 'mom' : 'created') as any,
        actorName: taskData.createdBy || currentUser.name
      }
    ];

    const initialAudit: TaskAuditLog[] = [
      {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber,
        action: 'Task Created',
        module: 'Task Management',
        oldValue: 'N/A',
        newValue: `Status: ${overallStatus}, Priority: ${taskData.priority}, Assignees: ${preparedAssignees.length}`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      }
    ];

    const preparedAttachments: TaskAttachment[] = (taskData.attachments || []).map((att: any, idx) => ({
      id: att.id || `ATT-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
      taskId,
      fileName: att.fileName || `Attachment-${idx + 1}.pdf`,
      fileSize: att.fileSize || '1.2 MB',
      fileType: att.fileType || 'Document',
      fileUrl: att.fileUrl || '#',
      uploadedBy: att.uploadedBy || currentUser.name || 'Task Creator',
      uploadedAt: att.uploadedAt || new Date().toISOString()
    }));

    const currentEmpId = currentUser.employeeId || currentUser.id || 'EMP-001';
    const cleanAssignedByName = (taskData.assignedByName || finalAssignedBy || currentUser.name || '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();
    const newTask: TaskItemEnhanced = {
      ...taskData,
      id: taskId,
      taskNumber,
      responsiblePersonId: finalResponsiblePersonId,
      responsiblePersonName: finalResponsiblePersonName,
      assignedBy: finalAssignedBy,
      assignedByName: cleanAssignedByName,
      assignedById: (taskData as any).assignedById || currentEmpId,
      createdBy: taskData.createdBy || currentUser.name,
      createdById: (taskData as any).createdById || currentEmpId,
      taskDate: taskData.taskDate || today,
      overallProgress,
      overallStatus,
      assignees: preparedAssignees,
      updates: [],
      comments: [],
      attachments: preparedAttachments,
      timeline: initialTimeline,
      auditLogs: initialAudit,
      createdAt: today,
      updatedAt: today
    };

    setEnhancedTasks(prev => [newTask, ...prev]);
    supabaseDirect.saveTask(newTask);

    // Also mirror to legacy tasks
    const legacyTask: TaskItem = {
      id: taskId,
      title: newTask.title,
      description: newTask.description,
      assignedEmployeeId: preparedAssignees[0]?.employeeId || 'EMP-001',
      assignedEmployeeName: preparedAssignees[0]?.employeeName || 'Assigned Staff',
      assignedBy: newTask.assignedBy,
      department: newTask.department,
      priority: newTask.priority,
      dueDate: newTask.dueDate,
      status: overallStatus === 'COMPLETED' ? 'Completed' : overallStatus === 'IN PROGRESS' ? 'In Progress' : overallStatus === 'OVERDUE' ? 'Overdue' : 'To Do',
      createdAt: today
    };
    setTasks(prev => [legacyTask, ...prev]);

    // Send notifications strictly to the assigned employees
    preparedAssignees.forEach(asn => {
      pushSharedNotification({
        title: 'New Task Assigned',
        message: `You have been assigned to task: "${newTask.title}" (Due: ${formatDateDDMMYYYY(newTask.dueDate)}) by ${currentUser.name}.`,
        priority: newTask.priority === 'Urgent' ? 'Urgent' : 'Normal',
        category: 'Task',
        link: 'tasks',
        targetEmployeeIds: [asn.employeeId, asn.employeeName].filter(Boolean) as string[]
      });
    });

    return newTask;
  };

  const getCurrentUserReadKey = () => String(currentUser.employeeId || currentUser.id || currentUser.email || currentUser.name || '').trim().toLowerCase();

  const updateEnhancedTask = (
    taskId: string,
    updates: Partial<Pick<TaskItemEnhanced, 'title' | 'description' | 'expectedOutput' | 'priority' | 'dueDate' | 'taskCategory'>>
  ) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let didUpdate = false;
    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      // Strictly ONLY the person who assigned the task can edit its details (all roles including CEO/HR)
      if (!isTaskAssignedByUser(t, currentUser, employees)) return t;
      didUpdate = true;
      const audit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Task Edited',
        module: 'Task Management',
        oldValue: 'Previous task details',
        newValue: Object.keys(updates).join(', '),
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };
      const updated: TaskItemEnhanced = {
        ...t,
        ...updates,
        editedAt: new Date().toISOString(),
        editedBy: currentUser.name,
        updatedAt: today,
        auditLogs: [audit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])]
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));

    if (didUpdate) {
      addNotification({
        title: 'Task Edited',
        message: `Task details updated by ${currentUser.name}.`,
        priority: 'Normal',
        category: 'Task',
        link: taskId
      });
    }
  };

  const markTaskViewed = (taskId: string) => {
    const myKey = getCurrentUserReadKey();
    if (!myKey) return;
    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId || (t.viewedBy || []).includes(myKey)) return t;
      const nextViewedBy = [...(t.viewedBy || []), myKey];
      const nextViewedAt = { ...(t.viewedAt || {}), [myKey]: new Date().toISOString() };
      const updated: TaskItemEnhanced = {
        ...t,
        viewedBy: nextViewedBy,
        viewedAt: nextViewedAt
      };
      // Only persist back to server when caller is the assigner or assignee (others are read-only).
      // Send only read-receipt fields so a stale Web snapshot never reverts status/progress/reports saved from Mobile.
      if (isTaskAssignedByUser(t, currentUser, employees) || isTaskAssignedToUser(t, currentUser, employees)) {
        supabaseDirect.saveTask({ id: t.id, viewedBy: nextViewedBy, viewedAt: nextViewedAt });
      }
      return updated;
    }));
  };

  const markTaskDailyReportsSeen = (taskId: string) => {
    const myKey = getCurrentUserReadKey();
    if (!myKey) return;
    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId || !t.dailyReports?.length) return t;
      let changed = false;
      const dailyReports = t.dailyReports.map(r => {
        if ((r.seenBy || []).includes(myKey)) return r;
        changed = true;
        return { ...r, seenBy: [...(r.seenBy || []), myKey], seenAt: new Date().toISOString() };
      });
      if (!changed) return t;
      const updated: TaskItemEnhanced = { ...t, dailyReports };
      // Only persist back to server when caller is the assigner or assignee (others are read-only).
      // Send only dailyReports seen-state so a stale Web snapshot never reverts status/progress saved from Mobile.
      if (isTaskAssignedByUser(t, currentUser, employees) || isTaskAssignedToUser(t, currentUser, employees)) {
        supabaseDirect.saveTask({ id: t.id, dailyReports });
      }
      return updated;
    }));
  };

  const refreshTasksFromServer = async (): Promise<void> => {
    if (!authService.getToken() && !authService.getRefreshToken()) return;
    try {
      const rawTasks = await supabaseDirect.getTasks();
      if (!Array.isArray(rawTasks)) return;
      const sanitized = rawTasks.map(sanitizeSelfAssignedTask);
      const nextFp = computeLightweightFingerprint(sanitized);
      if (lastSyncFingerprintRef.current['enhancedTasks'] !== nextFp) {
        lastSyncFingerprintRef.current['enhancedTasks'] = nextFp;
        setEnhancedTasks(sanitized);
        try {
          const cid = authService.getActiveCompanyId();
          localStorage.setItem(`vrm_hrms_enhanced_tasks_${cid}`, JSON.stringify(sanitized));
        } catch { }
      }
    } catch { }
  };

  const updateAssigneeProgress = (
    taskId: string,
    assigneeId: string,
    progressPercentage: number,
    individualStatus: TaskAssigneeStatus,
    latestRemark?: string,
    completionEvidence?: TaskCompletionEvidence
  ) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const clampedProgress = Math.min(100, Math.max(0, Math.round(progressPercentage)));

    setEnhancedTasks(prev => prev.map(task => {
      if (task.id !== taskId) return task;

      const safeAssignees = Array.isArray(task.assignees) ? task.assignees : [];
      const myKeys = getUserNotificationKeys();
      const myAssignee = safeAssignees.find(a => {
        const aId = String(a.id || '').trim().toLowerCase();
        const empId = String(a.employeeId || '').trim().toLowerCase();
        const empName = String(a.employeeName || '').trim().toLowerCase();
        const empEmail = String(a.employeeEmail || '').trim().toLowerCase();
        return (aId && myKeys.includes(aId)) ||
          (empId && myKeys.includes(empId)) ||
          (empName && myKeys.includes(empName)) ||
          (empEmail && myKeys.includes(empEmail));
      });

      if (!myAssignee) {
        console.warn('[HRMS] Task status update blocked: Only the assigned employee can change their own status.');
        return task;
      }

      const taskStatusUpper = String(task.overallStatus || '').trim().toUpperCase();
      const assigneeStatusLower = String(myAssignee.individualStatus || '').trim().toLowerCase();
      if (taskStatusUpper === 'COMPLETED' || taskStatusUpper === 'CLOSED' || assigneeStatusLower === 'completed') {
        console.warn('[HRMS] Task status update blocked: Once a task is marked Completed, it cannot be changed.');
        return task;
      }

      const targetAssignee = myAssignee;
      const oldStatus = targetAssignee.individualStatus;
      const oldProgress = targetAssignee.progressPercentage;

      const isNowCompleted = clampedProgress === 100 || individualStatus === 'Completed';
      const actualStart = targetAssignee.actualStartDate || (clampedProgress > 0 ? today : undefined);
      const completedDate = isNowCompleted ? (targetAssignee.completedDate || today) : undefined;

      const updatedAssignees: TaskAssignee[] = safeAssignees.map(asn => {
        const isSameAssignee =
          (asn.id && targetAssignee.id && asn.id === targetAssignee.id) ||
          (asn.employeeId && targetAssignee.employeeId && asn.employeeId.toLowerCase() === targetAssignee.employeeId.toLowerCase()) ||
          (asn.employeeName && targetAssignee.employeeName && asn.employeeName.trim().toLowerCase() === targetAssignee.employeeName.trim().toLowerCase());
        if (isSameAssignee) {
          return {
            ...asn,
            individualStatus,
            progressPercentage: clampedProgress,
            actualStartDate: actualStart,
            completedDate,
            latestRemark: latestRemark ?? asn.latestRemark,
            completionEvidence: completionEvidence ?? asn.completionEvidence,
            updatedAt: new Date().toISOString()
          };
        }
        return asn;
      });

      // System derives overall task status & overall progress from all assignees!
      const { overallStatus: newOverallStatus, overallProgress: newOverallProgress } =
        computeTaskOverallStatusAndProgress(updatedAssignees, task.overallStatus, task.dueDate);

      // Create new progress update log
      const newUpdate = {
        id: `UPD-${Date.now()}`,
        taskId,
        assigneeId: targetAssignee.id,
        employeeId: targetAssignee.employeeId,
        employeeName: targetAssignee.employeeName,
        employeeAvatar: targetAssignee.employeeAvatar,
        status: individualStatus,
        progressPercentage: clampedProgress,
        remarks: latestRemark || (isNowCompleted ? 'Marked task as completed.' : `Updated progress to ${clampedProgress}%.`),
        updatedBy: currentUser.name,
        updatedAt: new Date().toISOString()
      };

      // Create timeline event
      const newTimeline = {
        id: `TL-${Date.now()}`,
        taskId,
        title: isNowCompleted ? `${targetAssignee.employeeName} completed assigned work` : `${targetAssignee.employeeName} updated progress`,
        description: latestRemark ? `${clampedProgress}% — "${latestRemark}"` : `Progress updated from ${oldProgress}% to ${clampedProgress}% (${individualStatus}).`,
        timestamp: `${today} ${nowTime}`,
        iconType: (isNowCompleted ? 'evidence' : 'progress') as any,
        actorName: currentUser.name
      };

      // Create immutable audit log
      const newAudit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: task.taskNumber,
        action: isNowCompleted ? 'Completion Submitted' : 'Progress Updated',
        module: 'Task Assignees',
        oldValue: `${targetAssignee.employeeName}: ${oldProgress}% (${oldStatus})`,
        newValue: `${targetAssignee.employeeName}: ${clampedProgress}% (${individualStatus})`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      // Also audit overall task status change if derived status changed
      const auditEntries: TaskAuditLog[] = [newAudit];
      if (newOverallStatus !== task.overallStatus) {
        auditEntries.push({
          id: `AUD-${Date.now() + 1}`,
          taskId,
          taskNumber: task.taskNumber,
          action: 'Overall Status Changed',
          module: 'System Engine',
          oldValue: task.overallStatus,
          newValue: newOverallStatus,
          performedBy: 'System Auto',
          performedByRole: 'System',
          timestamp: `${today} ${nowTime}`
        });
      }

      // Notifications: notify HR/CEO and team on work update
      addNotification({
        title: isNowCompleted ? 'Task Work Completed' : 'Task Progress Updated',
        message: `${targetAssignee.employeeName} updated "${task.title}" to ${clampedProgress}% (${individualStatus})${latestRemark ? `: "${latestRemark}"` : '.'}`,
        priority: isNowCompleted ? 'Important' : 'Normal',
        category: 'Task',
        link: task.id
      });

      if (newOverallStatus === 'COMPLETED' && task.overallStatus !== 'COMPLETED') {
        addNotification({
          title: 'All Assignees Completed Task',
          message: `All assignees have completed "${task.title}". Review and closure required by Responsible Person.`,
          priority: 'Important',
          category: 'Task',
          link: task.id
        });
      }

      const updatedTask = {
        ...task,
        overallStatus: newOverallStatus,
        overallProgress: newOverallProgress,
        assignees: updatedAssignees,
        updates: [newUpdate, ...(Array.isArray(task.updates) ? task.updates : [])],
        timeline: [newTimeline, ...(Array.isArray(task.timeline) ? task.timeline : [])],
        auditLogs: [...auditEntries, ...(Array.isArray(task.auditLogs) ? task.auditLogs : [])],
        updatedAt: today
      };
      supabaseDirect.saveTask(updatedTask);
      return updatedTask;
    }));

    // Also mirror to legacy tasks array (never downgrade a Completed task)
    setTasks(prev => prev.map(t => {
      if (t.id === taskId) {
        if (String(t.status || '').trim().toLowerCase() === 'completed') {
          return t;
        }
        return {
          ...t,
          status: clampedProgress === 100 ? 'Completed' : clampedProgress > 0 ? 'In Progress' : 'To Do'
        };
      }
      return t;
    }));
  };

  const closeTask = (taskId: string, closedBy: string, closureRemarks?: string) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let didClose = false;

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      // Only the person assigned to the task can change its status/progress
      if (!isTaskAssignedToUser(t, currentUser, employees)) return t;
      didClose = true;

      const newTimeline = {
        id: `TL-${Date.now()}`,
        taskId,
        title: 'Task Verified & Closed',
        description: closureRemarks ? `Closed by ${closedBy}. Note: ${closureRemarks}` : `Officially verified and closed by ${closedBy}.`,
        timestamp: `${today} ${nowTime}`,
        iconType: 'closed' as any,
        actorName: closedBy
      };

      const newAudit = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Task Closed',
        module: 'Task Management',
        oldValue: t.overallStatus,
        newValue: 'CLOSED',
        performedBy: closedBy,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated: TaskItemEnhanced = {
        ...t,
        overallStatus: 'CLOSED',
        closedAt: new Date().toISOString(),
        closedBy,
        closureRemarks: closureRemarks || 'Verified and completed successfully.',
        timeline: [newTimeline, ...(Array.isArray(t.timeline) ? t.timeline : [])],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])],
        updatedAt: today
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));

    if (didClose) {
      addNotification({
        title: 'Task Closed',
        message: `Task has been reviewed and closed by ${closedBy}.`,
        priority: 'Normal',
        category: 'Task',
        link: taskId
      });
    }
  };

  const reopenTask = (taskId: string, reopenedBy: string, reopenReason: string) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      // Only the person assigned to the task can change its status/progress
      if (!isTaskAssignedToUser(t, currentUser, employees)) return t;

      const reopenedAssignees = (Array.isArray(t.assignees) ? t.assignees : []).map(a => {
        if (a.individualStatus === 'Completed' || a.individualStatus === 'Under Review') {
          return {
            ...a,
            individualStatus: 'In Process' as TaskAssigneeStatus,
            progressPercentage: 50,
            completedDate: undefined,
            updatedAt: new Date().toISOString()
          };
        }
        return a;
      });

      const { overallStatus: derivedStatus, overallProgress } =
        computeTaskOverallStatusAndProgress(reopenedAssignees, 'REOPENED', t.dueDate);

      const newTimeline = {
        id: `TL-${Date.now()}`,
        taskId,
        title: 'Task Reopened',
        description: `Reopened by ${reopenedBy}. Reason: ${reopenReason}`,
        timestamp: `${today} ${nowTime}`,
        iconType: 'reopened' as any,
        actorName: reopenedBy
      };

      const newAudit = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Task Reopened',
        module: 'Task Management',
        oldValue: 'CLOSED',
        newValue: `Reopened (${derivedStatus}). Reason: ${reopenReason}`,
        performedBy: reopenedBy,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated: TaskItemEnhanced = {
        ...t,
        assignees: reopenedAssignees,
        overallStatus: 'REOPENED',
        overallProgress,
        isReopened: true,
        reopenReason,
        closedAt: undefined,
        closedBy: undefined,
        closureRemarks: undefined,
        timeline: [newTimeline, ...(Array.isArray(t.timeline) ? t.timeline : [])],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])],
        updatedAt: today
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));

    addNotification({
      title: 'Task Reopened',
      message: `Task has been reopened by ${reopenedBy}: "${reopenReason}"`,
      priority: 'Important',
      category: 'Task',
      link: taskId
    });
  };

  const addTaskDailyReport = (taskId: string, report: {
    reportDate: string;
    workDoneToday: string;
    planForTomorrow?: string;
    blockersOrIssues?: string;
    hoursSpent?: number;
    processStatus: TaskAssigneeStatus;
  }) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const progressMap: Record<TaskAssigneeStatus, number> = {
      'Open': 0,
      'Not Started': 0,
      'Pending': 0,
      'In Progress': 50,
      'In Process': 50,
      'Under Review': 90,
      'Completed': 100,
      'Blocked': 30
    };

    const newDailyReport: TaskDailyReport = {
      id: `DLR-${Date.now()}`,
      taskId,
      reportDate: report.reportDate || today,
      employeeId: currentUser.employeeId || currentUser.id || 'EMP-001',
      employeeName: currentUser.name || 'Employee',
      employeeAvatar: currentUser.avatar,
      employeeDepartment: currentUser.department || 'Operations',
      workDoneToday: report.workDoneToday,
      planForTomorrow: report.planForTomorrow,
      blockersOrIssues: report.blockersOrIssues,
      hoursSpent: report.hoursSpent || 8,
      progressPercentage: progressMap[report.processStatus] ?? 0,
      processStatus: report.processStatus,
      submittedAt: new Date().toISOString(),
      submittedTo: ['CEO', 'HR Manager', 'Assigner']
    };

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;

      const taskStatusUpper = String(t.overallStatus || '').trim().toUpperCase();
      if (taskStatusUpper === 'COMPLETED' || taskStatusUpper === 'CLOSED') {
        console.warn('[HRMS] Daily report status update blocked: Completed/Closed task cannot be changed.');
        return t;
      }

      const myKeys = getUserNotificationKeys();
      const updatedAssignees = (Array.isArray(t.assignees) ? t.assignees : []).map(a => {
        const empId = String(a.employeeId || '').trim().toLowerCase();
        const empName = String(a.employeeName || '').trim().toLowerCase();
        const empEmail = String(a.employeeEmail || '').trim().toLowerCase();
        const isTarget = (empId && myKeys.includes(empId)) ||
          (empName && myKeys.includes(empName)) ||
          (empEmail && myKeys.includes(empEmail));
        if (isTarget) {
          if (String(a.individualStatus || '').trim().toLowerCase() === 'completed') {
            return a;
          }
          return {
            ...a,
            individualStatus: report.processStatus,
            progressPercentage: progressMap[report.processStatus] ?? a.progressPercentage,
            latestRemark: report.workDoneToday,
            completedDate: report.processStatus === 'Completed' ? today : a.completedDate,
            updatedAt: new Date().toISOString()
          };
        }
        return a;
      });

      const { overallStatus, overallProgress } = computeTaskOverallStatusAndProgress(updatedAssignees, t.overallStatus, t.dueDate);

      const newTimeline: TaskTimelineEvent = {
        id: `TL-${Date.now()}`,
        taskId,
        title: `Daily Report: ${currentUser.name} (${report.processStatus})`,
        description: `Daily update for ${report.reportDate}: "${report.workDoneToday.slice(0, 80)}${report.workDoneToday.length > 80 ? '...' : ''}". Dispatched to CEO, HR & Assigner.`,
        timestamp: `${today} ${nowTime}`,
        iconType: 'progress',
        actorName: currentUser.name
      };

      const newAudit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Daily Report Submitted',
        module: 'Task Daily Reports',
        oldValue: 'N/A',
        newValue: `Daily report for ${report.reportDate} [${report.processStatus}]`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        overallStatus,
        overallProgress,
        assignees: updatedAssignees,
        dailyReports: [newDailyReport, ...(Array.isArray(t.dailyReports) ? t.dailyReports : [])],
        timeline: [newTimeline, ...(Array.isArray(t.timeline) ? t.timeline : [])],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])],
        updatedAt: today
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));

    addNotification({
      title: 'Daily Task Report Received',
      message: `${currentUser.name} submitted daily task report. Status: "${report.processStatus}". Dispatched to CEO, HR & Assigner.`,
      priority: 'Important',
      category: 'Task',
      link: taskId
    });
  };

  const updateTaskProcessStatus = (
    taskId: string,
    newStatus: TaskAssigneeStatus,
    remarks?: string,
    targetAssigneeId?: string
  ) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;

      const progressMap: Record<TaskAssigneeStatus, number> = {
        'Open': 0,
        'Not Started': 0,
        'Pending': 0,
        'In Progress': 50,
        'In Process': 50,
        'Under Review': 90,
        'Completed': 100,
        'Blocked': 30
      };

      const currentEmpId = (currentUser.employeeId || currentUser.id || '').toLowerCase().trim();
      const currentEmpName = (currentUser.name || '').toLowerCase().trim();

      const safeAssignees = Array.isArray(t.assignees) ? t.assignees : [];

      // STRICT REQUIREMENT 3: Only the assigned employee can change their own task status!
      // No other person (not even assigner, HR, or CEO) can change another employee's status!
      const myAssignee = safeAssignees.find(a =>
        (currentEmpId && (a.employeeId?.toLowerCase().trim() === currentEmpId || a.id?.toLowerCase().trim() === currentEmpId)) ||
        (currentUser.id && a.employeeId?.toLowerCase().trim() === currentUser.id.toLowerCase().trim()) ||
        (currentEmpName && a.employeeName && (
          a.employeeName.toLowerCase().trim() === currentEmpName ||
          a.employeeName.toLowerCase().trim().includes(currentEmpName) ||
          currentEmpName.includes(a.employeeName.toLowerCase().trim())
        ))
      );

      if (safeAssignees.length > 0) {
        if (!myAssignee) {
          console.warn('[HRMS] Task status change blocked: Only the assigned employee can change their status.');
          return t;
        }
        if (targetAssigneeId) {
          const isTargetMine = myAssignee.id === targetAssigneeId ||
            myAssignee.employeeId === targetAssigneeId ||
            myAssignee.employeeName.toLowerCase().trim() === targetAssigneeId.toLowerCase().trim();
          if (!isTargetMine) {
            console.warn('[HRMS] Task status change blocked: Cannot change another employee status.');
            return t;
          }
        }
      } else {
        const isResponsible = t.responsiblePersonId?.toLowerCase().trim() === currentEmpId ||
          (currentEmpName && t.responsiblePersonName && t.responsiblePersonName.toLowerCase().trim().includes(currentEmpName));
        if (!isResponsible) {
          return t;
        }
      }

      const taskStatusUpper = String(t.overallStatus || '').trim().toUpperCase();
      if (
        taskStatusUpper === 'COMPLETED' ||
        taskStatusUpper === 'CLOSED' ||
        String(myAssignee?.individualStatus || '').trim().toLowerCase() === 'completed'
      ) {
        console.warn('[HRMS] Task status change blocked: Once a task is marked Completed, it cannot be changed.');
        return t;
      }

      // Determine which assignee is targeted
      let targetId = targetAssigneeId || (myAssignee ? (myAssignee.id || myAssignee.employeeId) : undefined);
      if (!targetId && safeAssignees.length === 1) {
        targetId = safeAssignees[0].id || safeAssignees[0].employeeId;
      }

      const updatedAssignees = safeAssignees.map(a => {
        const isMatch = targetId
          ? (a.id === targetId || a.employeeId === targetId || a.employeeName.toLowerCase().trim() === targetId.toLowerCase().trim())
          : false;

        if (isMatch) {
          return {
            ...a,
            individualStatus: newStatus,
            progressPercentage: progressMap[newStatus] ?? (newStatus === 'Completed' ? 100 : a.progressPercentage),
            latestRemark: remarks || a.latestRemark,
            completedDate: newStatus === 'Completed' ? (a.completedDate || today) : undefined,
            updatedAt: new Date().toISOString()
          };
        }
        return a;
      });

      const { overallStatus, overallProgress } = computeTaskOverallStatusAndProgress(updatedAssignees, t.overallStatus, t.dueDate);

      const targetAssigneeObj = safeAssignees.find(a =>
        targetId && (a.id === targetId || a.employeeId === targetId || a.employeeName.toLowerCase().trim() === targetId.toLowerCase().trim())
      );
      const actorOrTargetName = targetAssigneeObj ? targetAssigneeObj.employeeName : currentUser.name;

      const newTimeline: TaskTimelineEvent = {
        id: `TL-${Date.now()}`,
        taskId,
        title: `${actorOrTargetName} Status: "${newStatus}"`,
        description: remarks
          ? `Status for ${actorOrTargetName} updated to ${newStatus} by ${currentUser.name}: "${remarks}". Overall progress: ${overallProgress}%.`
          : `Status for ${actorOrTargetName} updated to ${newStatus} by ${currentUser.name}. Overall progress: ${overallProgress}%.`,
        timestamp: `${today} ${nowTime}`,
        iconType: newStatus === 'Completed' ? 'closed' : 'status_change',
        actorName: currentUser.name
      };

      const newAudit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Member Status Update',
        module: 'Task Workflow',
        oldValue: `${actorOrTargetName}: ${targetAssigneeObj?.individualStatus || 'N/A'}`,
        newValue: `${actorOrTargetName}: ${newStatus} (${progressMap[newStatus] ?? 0}%) | Overall: ${overallProgress}% [${overallStatus}]`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        overallStatus,
        overallProgress,
        assignees: updatedAssignees,
        timeline: [newTimeline, ...(Array.isArray(t.timeline) ? t.timeline : [])],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])],
        updatedAt: today
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));

    // Notify task creator & responsible person when work is marked Completed
    if (newStatus === 'Completed') {
      const currentTask = enhancedTasks.find(t => t.id === taskId);
      if (currentTask) {
        const notifyRecipients = [
          currentTask.createdById,
          currentTask.responsiblePersonId,
          currentTask.createdBy,
          currentTask.responsiblePersonName
        ].filter(Boolean) as string[];

        pushSharedNotification({
          title: 'Task Work Completed',
          message: `${currentUser.name} marked their work as Completed on task: "${currentTask.title}".`,
          priority: 'Important',
          category: 'Task',
          link: 'tasks',
          targetEmployeeIds: notifyRecipients
        });
      }
    }
  };

  const addTaskComment = (taskId: string, content: string, attachments?: string[]) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const newComment = {
      id: `CMT-${Date.now()}`,
      taskId,
      userId: currentUser.employeeId || currentUser.id,
      userName: currentUser.name,
      userAvatar: currentUser.avatar,
      userRole: currentUser.role,
      content,
      attachments,
      createdAt: new Date().toISOString()
    };

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      if (!isTaskAssignedByUser(t, currentUser, employees) && !isTaskAssignedToUser(t, currentUser, employees)) return t;

      const newAudit = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Comment Added',
        module: 'Task Comments',
        oldValue: 'N/A',
        newValue: content.slice(0, 40) + '...',
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        comments: [...(Array.isArray(t.comments) ? t.comments : []), newComment],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])]
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));
  };

  const addTaskAttachment = (taskId: string, attachmentData: Omit<TaskAttachment, 'id' | 'taskId' | 'uploadedAt'>) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const newAttachment: TaskAttachment = {
      ...attachmentData,
      id: `ATT-${Date.now()}`,
      taskId,
      uploadedAt: new Date().toISOString()
    };

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      if (!isTaskAssignedToUser(t, currentUser, employees)) return t;

      const newAudit = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Attachment Uploaded',
        module: 'Task Attachments',
        oldValue: 'N/A',
        newValue: `${newAttachment.fileName} (${newAttachment.fileSize})`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        attachments: [...(Array.isArray(t.attachments) ? t.attachments : []), newAttachment],
        auditLogs: [newAudit, ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])]
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));
  };

  const addTaskLink = (taskId: string, linkData: { title: string; url: string }) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    let finalUrl = linkData.url.trim();
    if (finalUrl && !/^https?:\/\//i.test(finalUrl)) {
      finalUrl = 'https://' + finalUrl;
    }

    const newLink: TaskLinkItem = {
      id: `LNK-${Date.now()}`,
      taskId,
      title: linkData.title.trim() || finalUrl,
      url: finalUrl,
      addedBy: currentUser.name || 'User',
      addedAt: new Date().toISOString()
    };

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      if (!isTaskAssignedToUser(t, currentUser, employees)) return t;

      const newAudit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Link Added',
        module: 'Task Links',
        oldValue: 'N/A',
        newValue: `${newLink.title} (${newLink.url})`,
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        links: [...(t.links || []), newLink],
        auditLogs: [newAudit, ...(t.auditLogs || [])]
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));
  };

  const deleteTaskLink = (taskId: string, linkId: string) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      if (!isTaskAssignedToUser(t, currentUser, employees)) return t;

      const targetLink = (t.links || []).find(l => l.id === linkId);

      const newAudit: TaskAuditLog = {
        id: `AUD-${Date.now()}`,
        taskId,
        taskNumber: t.taskNumber,
        action: 'Link Removed',
        module: 'Task Links',
        oldValue: targetLink ? targetLink.title : linkId,
        newValue: 'Removed',
        performedBy: currentUser.name,
        performedByRole: currentUser.role,
        timestamp: `${today} ${nowTime}`
      };

      const updated = {
        ...t,
        links: (t.links || []).filter(l => l.id !== linkId),
        auditLogs: [newAudit, ...(t.auditLogs || [])]
      };
      supabaseDirect.saveTask(updated);
      return updated;
    }));
  };

  const convertMOMActionToTask = (momId: string, actionItemId: string): TaskItemEnhanced | null => {
    const meeting = momMeetings.find(m => m.id === momId || m.meetingNumber === momId);
    if (!meeting) return null;

    const item = meeting.actionItems.find(a => a.id === actionItemId || a.itemNumber === actionItemId);
    if (!item) return null;

    const responsibleEmpId = item.assignedEmployeeIds[0] || 'EMP-001';
    const responsibleEmp = employees.find(e => e.employeeId === responsibleEmpId || e.id === responsibleEmpId);

    const assigneesList: TaskAssignee[] = item.assignedEmployeeIds.map((empId, idx): TaskAssignee => {
      const emp = employees.find(e => e.employeeId === empId || e.id === empId);
      return {
        id: `ASN-${Date.now()}-${idx}`,
        taskId: '',
        employeeId: empId,
        employeeName: emp ? `${emp.firstName} ${emp.lastName}` : 'ASSIGNEE',
        employeeEmail: emp?.email || '',
        employeeDepartment: emp?.department || item.department,
        employeeAvatar: emp?.avatar || '',
        role: (empId === responsibleEmpId ? 'RESPONSIBLE' : 'ASSIGNEE'),
        individualStatus: 'Pending' as TaskAssigneeStatus,
        progressPercentage: 0,
        assignedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    });

    const created = createEnhancedTask({
      title: item.title,
      taskDate: new Date().toISOString().split('T')[0],
      sourceType: 'MOM',
      sourceReference: meeting.meetingTitle,
      momId: meeting.meetingNumber,
      momItemNumber: item.itemNumber,
      createdBy: currentUser.name,
      assignedBy: currentUser.name,
      responsiblePersonId: responsibleEmpId,
      responsiblePersonName: responsibleEmp ? `${responsibleEmp.firstName} ${responsibleEmp.lastName}` : 'Responsible Person',
      department: item.department || meeting.department,
      taskCategory: 'Compliance',
      priority: item.priority,
      startDate: new Date().toISOString().split('T')[0],
      dueDate: item.dueDate,
      description: item.description,
      expectedOutput: `Outcome mandated by MOM resolution: ${item.decision}`,
      assignees: assigneesList
    });

    // Mark MOM Action Item as Linked
    setMOMMeetings(prev => prev.map(m => {
      if (m.id !== meeting.id) return m;
      return {
        ...m,
        actionItems: m.actionItems.map(ai => {
          if (ai.id !== item.id) return ai;
          return {
            ...ai,
            status: 'Task Created',
            linkedTaskId: created.id,
            linkedTaskNumber: created.taskNumber
          };
        })
      };
    }));

    return created;
  };

  const syncMOMTask = (taskId: string) => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const task = enhancedTasks.find(t => t.id === taskId);
    if (!task || !task.momId) return;

    setMOMMeetings(prev => prev.map(m => {
      if (m.meetingNumber !== task.momId && m.id !== task.momId) return m;
      return {
        ...m,
        actionItems: m.actionItems.map(ai => {
          if (ai.itemNumber !== task.momItemNumber && ai.linkedTaskId !== task.id) return ai;
          return {
            ...ai,
            status: task.overallStatus === 'COMPLETED' || task.overallStatus === 'CLOSED' ? 'Completed' : 'In Progress'
          };
        })
      };
    }));

    // Record audit log in task
    setEnhancedTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      return {
        ...t,
        auditLogs: [
          {
            id: `AUD-${Date.now()}`,
            taskId,
            taskNumber: t.taskNumber,
            action: 'MOM Synchronization',
            module: 'MOM Integration',
            oldValue: 'Pending Sync',
            newValue: `Synced status "${t.overallStatus}" to ${task.momId}`,
            performedBy: currentUser.name,
            performedByRole: currentUser.role,
            timestamp: `${today} ${nowTime}`
          },
          ...(Array.isArray(t.auditLogs) ? t.auditLogs : [])
        ]
      };
    }));

    addNotification({
      title: 'MOM Status Synchronized',
      message: `Task ${task.taskNumber} status synchronized with ${task.momId}.`,
      priority: 'Normal',
      category: 'Task'
    });
  };

  const deleteEnhancedTask = (taskId: string) => {
    deleteTask(taskId);
  };

  const addTaskMaster = (itemData: Omit<TaskMasterItem, 'id'>) => {
    const newItem: TaskMasterItem = {
      ...itemData,
      id: `MST-${Date.now()}`
    };
    setTaskMasters(prev => [...prev, newItem]);
  };

  const updateTaskMaster = (id: string, updates: Partial<TaskMasterItem>) => {
    setTaskMasters(prev => prev.map(m => m.id === id ? { ...m, ...updates } : m));
  };

  const deleteTaskMaster = (id: string) => {
    setTaskMasters(prev => prev.filter(m => m.id !== id));
  };

  const addMOMMeeting = (meetingData: Omit<MOMMeeting, 'id' | 'meetingNumber'>) => {
    const seq = (momMeetings.length + 1).toString().padStart(2, '0');
    const meetingNumber = `MOM-2026-${seq}`;
    const newMeeting: MOMMeeting = {
      ...meetingData,
      id: `MOM-${Date.now()}`,
      meetingNumber
    };
    setMOMMeetings(prev => [newMeeting, ...prev]);
  };

  const updateEscalationRule = (id: string, updates: Partial<TaskEscalationRule>) => {
    setEscalationRules(prev => prev.map(r => r.id === id ? { ...r, ...updates } : r));
  };

  const updateTaskWeights = (weights: Partial<TaskPerformanceWeights>) => {
    setTaskWeights(prev => ({ ...prev, ...weights }));
  };

  const addJobOpening = (job: Omit<JobOpening, 'id' | 'postedDate' | 'applicantsCount'>) => {
    const tempId = `JOB-${Date.now()}`;
    const matchedDept = departments.find(
      (d) =>
        d.id === job.department ||
        d.name.trim().toLowerCase() === String(job.department || '').trim().toLowerCase()
    );
    const resolvedDeptName = matchedDept?.name || job.department || 'General';
    const newJob: JobOpening = {
      ...job,
      department: resolvedDeptName,
      id: tempId,
      postedDate: new Date().toISOString().split('T')[0],
      applicantsCount: 0
    };
    setJobOpenings(prev => [newJob, ...prev]);
    supabaseDirect.insertJobOpening({
      title: job.title,
      department_id: matchedDept && matchedDept.id.length === 36 ? matchedDept.id : undefined,
      location: job.location || 'Headquarters',
      type: job.type || 'Full-Time',
      positions: Number(job.positions) || 1,
      status: job.status || 'Active',
      posted_date: newJob.postedDate,
      salary_range: job.salaryRange || '',
      description: job.description || '',
    }).then(res => {
      if (res.data?.id) {
        setJobOpenings(curr => curr.map(j => j.id === tempId ? { ...j, id: res.data.id } : j));
      }
    });
  };

  const updateJobOpeningStatus = (jobId: string, status: JobOpening['status']) => {
    setJobOpenings(prev => prev.map(j => j.id === jobId ? { ...j, status } : j));
    if (jobId.length === 36) {
      supabaseDirect.updateJobOpening(jobId, { status }).catch(() => { });
    }
  };

  const deleteJobOpening = (jobId: string) => {
    setJobOpenings(prev => prev.filter(j => j.id !== jobId));
    if (jobId.length === 36) {
      supabaseDirect.deleteJobOpening(jobId).catch(() => { });
    }
  };

  const updateCandidateStage = (candidateId: string, newStage: Candidate['stage']) => {
    setCandidates(prev => {
      const updated = prev.map(c => {
        if (c.id === candidateId) {
          return { ...c, stage: newStage };
        }
        return c;
      });
      supabaseDirect.saveCompanySetting('candidates_data', updated).catch(() => { });
      return updated;
    });
    if (candidateId.length === 36) {
      supabaseDirect.updateCandidateStage(candidateId, newStage);
    }
  };

  const referCandidate = (cand: Omit<Candidate, 'id' | 'stage' | 'appliedDate'>) => {
    const tempId = `CND-${Date.now()}`;
    const newCand: Candidate = {
      ...cand,
      id: tempId,
      stage: 'Applied',
      referralStatus: 'Pending',
      appliedDate: new Date().toISOString().split('T')[0]
    };
    setCandidates(prev => {
      const updated = [newCand, ...prev];
      supabaseDirect.saveCompanySetting('candidates_data', updated).catch(() => { });
      return updated;
    });
    supabaseDirect.insertCandidate({
      name: cand.name,
      email: cand.email,
      phone: cand.phone,
      stage: 'Applied',
      referrer_name: cand.referrerName,
      applied_date: newCand.appliedDate,
      rating: cand.rating || 4.0,
      notes: cand.notes,
    }).then(res => {
      if (res.data?.id) {
        setCandidates(curr => {
          const updated = curr.map(c => c.id === tempId ? { ...c, id: res.data.id } : c);
          supabaseDirect.saveCompanySetting('candidates_data', updated).catch(() => { });
          return updated;
        });
      }
    });

    // Notify HR and CEO
    addNotification({
      title: 'New Candidate Referral Submitted',
      message: `${cand.referrerName || 'An Employee'} referred ${cand.name} for ${cand.jobTitle}. Pending HR/CEO review.`,
      priority: 'Normal',
      category: 'Announcement'
    });
  };

  const reviewReferral = (
    candidateId: string,
    status: 'Accepted' | 'Rejected',
    reviewerName: string,
    notes?: string,
    newStage?: Candidate['stage']
  ) => {
    let targetCand: Candidate | undefined;
    const finalStage = newStage || (status === 'Accepted' ? 'Interview' : 'Rejected');
    setCandidates(prev => {
      const updated = prev.map(c => {
        if (c.id === candidateId) {
          targetCand = c;
          return {
            ...c,
            referralStatus: status,
            referralReviewedBy: reviewerName,
            referralReviewedDate: new Date().toISOString().split('T')[0],
            referralReviewNotes: notes || c.referralReviewNotes,
            stage: finalStage
          };
        }
        return c;
      });
      supabaseDirect.saveCompanySetting('candidates_data', updated).catch(() => { });
      return updated;
    });

    if (candidateId.length === 36) {
      supabaseDirect.updateCandidateStage(candidateId, finalStage);
    }

    if (targetCand) {
      addNotification({
        title: status === 'Accepted' ? 'Candidate Referral Accepted! 🎉' : 'Candidate Referral Rejected',
        message: `Referral for ${targetCand.name} (${targetCand.jobTitle}) was ${status.toLowerCase()} by ${reviewerName}.`,
        priority: status === 'Accepted' ? 'Important' : 'Normal',
        category: 'Announcement'
      });
    }
  };

  const addExpense = async (exp: Omit<Expense, 'id' | 'status'>): Promise<{ success: boolean; message?: string }> => {
    const amountNum = toNum(exp.amount);
    if (amountNum <= 0) {
      return { success: false, message: 'Please enter a valid expense amount greater than zero.' };
    }
    if (amountNum > 100000) {
      return { success: false, message: 'Expense claim amount cannot exceed ₹1,00,000 (1 Lakh) per claim.' };
    }
    const dupCheck = checkDuplicateExpense(expenses, exp.employeeId, exp.date, exp.category, amountNum);
    if (dupCheck.hasDuplicate) {
      return { success: false, message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE };
    }

    const tempId = `EXP-${Date.now()}`;
    const newExp: Expense = {
      ...exp,
      amount: amountNum,
      id: tempId,
      status: 'Pending Manager'
    };
    let savedExpense: Expense;
    try {
      savedExpense = await createExpenseClaim(newExp);
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : 'Expense claim could not be saved. Please try again.' };
    }
    setExpenses(prev => [savedExpense, ...prev]);

    addNotification({
      title: 'Expense Claim Submitted',
      message: `${exp.employeeName} submitted an expense claim for ₹${amountNum.toLocaleString('en-IN')}.`,
      priority: 'Normal',
      category: 'Announcement'
    });
    return { success: true };
  };

  const approveExpense = (
    id: string,
    approvedBy: string,
    nextStatus: Expense['status'],
    options?: {
      rejectionReason?: string;
      paymentDetails?: {
        amountPaid: number;
        paymentMode: 'Bank Transfer' | 'UPI' | 'Cash' | 'Cheque';
        transactionRef?: string;
        remarks?: string;
        paymentProofUrl?: string;
      };
    }
  ) => {
    const roleTag = isCeoRole(currentUser)
      ? 'CEO'
      : isHrRole(currentUser)
        ? 'HR'
        : isAccountsRole(currentUser)
          ? 'Accounts'
          : currentUser.role || 'Employee';
    const rawApprover = (approvedBy || currentUser.name || roleTag).trim();
    const formattedApprover = rawApprover.includes('(') ? rawApprover : `${rawApprover} (${roleTag})`;

    const targetExp = expenses.find(e => e.id === id);
    setExpenses(prev => prev.map(e => {
      if (e.id !== id) return e;
      // Accounts hands over the amount after HR/CEO approval — keep the original approver
      if (nextStatus === 'Reimbursed') {
        return {
          ...e,
          status: nextStatus,
          approvedBy: e.approvedBy || formattedApprover,
          reimbursedBy: formattedApprover,
          reimbursedDate: new Date().toISOString().split('T')[0],
          disbursedAmount: options?.paymentDetails?.amountPaid ?? e.amount,
          paymentMode: options?.paymentDetails?.paymentMode ?? e.paymentMode,
          transactionRef: options?.paymentDetails?.transactionRef ?? e.transactionRef,
          paymentProofUrl: options?.paymentDetails?.paymentProofUrl ?? e.paymentProofUrl,
          paymentRemarks: options?.paymentDetails?.remarks ?? e.paymentRemarks,
        };
      }
      return {
        ...e,
        status: nextStatus,
        approvedBy: formattedApprover,
        approvedAt: new Date().toISOString().split('T')[0],
        ...(options?.rejectionReason ? { rejectionReason: options.rejectionReason } : {}),
      };
    }));
    if (id.length === 36) {
      supabaseDirect.updateExpenseStatus(id, nextStatus, formattedApprover).catch(() => { });
      if (nextStatus === 'Approved') {
        approveExpenseApi(id).catch(() => { });
      } else if (nextStatus === 'Rejected') {
        rejectExpenseApi(id, options?.rejectionReason || `Rejected by ${formattedApprover}`).catch(() => { });
      }
    }

    if (targetExp) {
      const isApproved = nextStatus === 'Approved';
      const isRejected = nextStatus === 'Rejected';
      const isReimbursed = nextStatus === 'Reimbursed';
      const claimantTargets = [targetExp.employeeId, targetExp.employeeName].filter(Boolean) as string[];

      if (isApproved || isRejected) {
        pushSharedNotification({
          title: isApproved ? 'Expense Claim Approved' : 'Expense Claim Rejected',
          message: isApproved
            ? `Your expense claim of ₹${targetExp.amount} for "${targetExp.description || targetExp.category}" was approved by ${approvedBy} and forwarded to Accounts.`
            : `Your expense claim of ₹${targetExp.amount} for "${targetExp.description || targetExp.category}" was rejected by ${approvedBy}.`,
          priority: isApproved ? 'Normal' : 'Important',
          category: 'Finance',
          link: 'finance',
          targetEmployeeIds: claimantTargets
        });
      } else if (isReimbursed) {
        pushSharedNotification({
          title: 'Expense Claim Paid',
          message: `Your approved expense claim of ₹${targetExp.amount} was paid by Accounts (${approvedBy}).`,
          priority: 'Normal',
          category: 'Finance',
          link: 'finance',
          targetEmployeeIds: claimantTargets
        });
      }
    }
  };

  const deleteExpense = (id: string) => {
    setExpenses(prev => prev.filter(e => e.id !== id));
    if (id.length === 36) {
      supabaseDirect.deleteExpense(id).catch(() => { });
    }
  };

  // Automated Pending Reviews Reminder (CEO, HR, and Employee):
  // 1. If HR/CEO has pending leave/shift requests: reminds them to review
  // 2. If Employee has pending leave/shift requests: reminds them their request is awaiting review
  useEffect(() => {
    if (!currentUser) return;
    const myKeys = getUserNotificationKeys();
    if (!myKeys.length) return;
    const today = new Date().toISOString().split('T')[0];
    const myKey = myKeys[0];
    const reminderKey = `vrm_leave_pending_alert_${myKey}_${today}`;
    if (localStorage.getItem(reminderKey)) return;

    const myRoles = getUserAudienceRoles();
    const isHrOrCeo = myRoles.includes('CEO') || myRoles.includes('HR');

    if (isHrOrCeo) {
      const pendingLeaves = leaveRequests.filter(l => l.status === 'Pending');
      const pendingShifts = shiftRequests.filter(s => s.status === 'Pending');
      const totalPending = pendingLeaves.length + pendingShifts.length;
      if (totalPending > 0) {
        addNotification({
          title: 'Pending Reviews Reminder',
          message: `You have ${totalPending} pending request(s) (${pendingLeaves.length} leave, ${pendingShifts.length} shift) waiting for review.`,
          priority: 'Urgent',
          category: 'Leave',
          link: 'leaves'
        });
        localStorage.setItem(reminderKey, 'true');
      }
    } else {
      // Employee pending requests
      const myPendingLeaves = leaveRequests.filter(l => {
        if (l.status !== 'Pending') return false;
        const eId = String(l.employeeId || '').trim().toLowerCase();
        const eName = String(l.employeeName || '').trim().toLowerCase();
        return myKeys.includes(eId) || myKeys.includes(eName);
      });
      if (myPendingLeaves.length > 0) {
        addNotification({
          title: 'Leave Request Pending Review',
          message: `Your ${myPendingLeaves.length} leave request(s) are waiting for HR / CEO review.`,
          priority: 'Important',
          category: 'Leave',
          link: 'leaves'
        });
        localStorage.setItem(reminderKey, 'true');
      }
    }
  }, [currentUser, leaveRequests, shiftRequests]);

  useEffect(() => {
    const myKey = getCurrentUserReadKey();
    if (!myKey || !enhancedTasks.length) return;
    const today = new Date().toISOString().split('T')[0];
    const storageKey = `vrm_task_unseen_reminders_${myKey}_${today}`;
    const alreadySent = new Set<string>(JSON.parse(localStorage.getItem(storageKey) || '[]'));
    const unseenTasks = enhancedTasks.filter(t => {
      if (t.overallStatus === 'COMPLETED' || t.overallStatus === 'CLOSED' || (t.viewedBy || []).includes(myKey) || alreadySent.has(t.id)) return false;
      return t.assignees.some(a => {
        const empId = String(a.employeeId || '').trim().toLowerCase();
        const empName = String(a.employeeName || '').trim().toLowerCase();
        const email = String(a.employeeEmail || '').trim().toLowerCase();
        return [empId, empName, email].filter(Boolean).includes(myKey);
      });
    });

    if (!unseenTasks.length) return;
    unseenTasks.slice(0, 5).forEach(t => {
      alreadySent.add(t.id);
      addNotification({
        title: 'Task Reminder',
        message: `You have not opened "${t.title}" yet. Due: ${formatDateDDMMYYYY(t.dueDate)}.`,
        priority: t.priority === 'Urgent' || computeDueStatus(t.dueDate, t.overallStatus) === 'Overdue' ? 'Important' : 'Normal',
        category: 'Task',
        link: t.id
      });
    });
    localStorage.setItem(storageKey, JSON.stringify(Array.from(alreadySent)));
  }, [currentUser, enhancedTasks]);

  const processPayrollBatch = async (targetMonth?: string, targetYear?: number) => {
    if (payrollBatchLockRef.current) return;
    payrollBatchLockRef.current = true;
    try {
      const activeAttPolicy = masterAttendancePolicies.find(p => p.status === 'Active');
      const currentMonthInfo = getMonthInfo();
      const batchMonthName = targetMonth || currentMonthInfo.monthLong;
      const batchMonthNum = resolveMonthNumber(batchMonthName) || (currentMonthInfo.monthIndex + 1);
      const batchYear = targetYear || currentMonthInfo.year;
      const batchMonthPad = String(batchMonthNum).padStart(2, '0');

      let backendRecords: any[] | null = null;
      try {
        // 1. Authoritative backend run execution
        let run = await payrollApi.createPayrollRun({ payroll_month: batchMonthNum, payroll_year: batchYear }).catch(() => null);
        if (!run) {
          const runs = await payrollApi.getPayrollRuns().catch(() => []);
          run = runs.find(r => r.payrollMonth === batchMonthNum && r.payrollYear === batchYear) || null;
        }
        if (run && run.status === 'DRAFT') {
          run = await payrollApi.processPayrollRun(run.id).catch(() => run);
        }
        const rawRecords = await payrollApi.getPayrollRecords({ month: batchMonthNum, year: batchYear }).catch(() => null) as any[] | null;
        if (rawRecords && rawRecords.length > 0) {
          backendRecords = rawRecords;
        }
      } catch (apiErr) {
        console.warn('[Payroll] Backend calculation offline, using local engine fallback:', apiErr);
      }

      const updatedRecords: PayrollRecord[] = employees.filter(emp => !isOwnerOrCEO(emp) && (!emp.status || String(emp.status).trim().toLowerCase() === 'active')).map(emp => {
        const isEmpProvisional = (emp.employmentType as string) === 'Provisional' || (emp.employmentType as string) === 'Probation' || (emp as any).status === 'Probation';
        const empLeavePolicy = masterLeavePolicies.find(p => {
          if (p.status !== 'Active') return false;
          if (isEmpProvisional) {
            return p.applicableEmploymentType === 'Provisional' || p.id === 'LP-MASTER-PROVISIONAL' || p.policyName.toLowerCase().includes('provisional') || p.policyName.toLowerCase().includes('probation');
          } else {
            return p.applicableEmploymentType === 'Confirmed' || p.id === 'LP-MASTER-CONFIRMED' || (!p.policyName.toLowerCase().includes('provisional') && !p.policyName.toLowerCase().includes('probation'));
          }
        }) || masterLeavePolicies.find(p => p.status === 'Active');

        const employeeWithPf = resolveEmployeeWithPf(emp);
        const resolvedAttPolicy = resolveEffectiveLatePolicy(emp, masterAttendancePolicies).policy || activeAttPolicy;
        const existingPayrollRec = payrollRecords.find(
          p => p.employeeId === emp.employeeId && p.month.toLowerCase() === batchMonthName.toLowerCase() && Number(p.year) === batchYear
        );
        if (existingPayrollRec && (existingPayrollRec.status === 'Paid' || existingPayrollRec.status === 'Sent to Accounts' || existingPayrollRec.isLocked)) {
          return existingPayrollRec;
        }

        const calc = calculateEmployeePayroll(
          emp,
          attendanceRecords,
          leaveRequests,
          loanRecords,
          employeeRewardRecords,
          resolvedAttPolicy,
          empLeavePolicy,
          payrollSettingsConfig,
          batchMonthName,
          batchYear,
          shifts,
          {
            overtimeRequests,
            departmentOtPolicies,
            employeeOtPolicies,
            overtimePolicy,
            holidays: holidayPolicies,
            weeklySchedules,
            sandwichPolicies,
            statutorySettingsHistory,
            priorPayrollRecords: payrollRecords,
          }
        );

        const resolvedEmpDept = resolveEmployeeDepartmentName(emp, departments);
        const backendRec = backendRecords?.find((b: any) => b.employeeId === emp.employeeId);
        if (backendRec) {
          // Use authoritative backend calculated values (Payroll Settings formulas, Department OT, Period-Wide Late Policy)
          const bBasic = toNum(backendRec.basicSalary ?? calc.basicSalary);
          const bDa = toNum(backendRec.da ?? calc.da);
          const bConv = toNum(backendRec.conveyance ?? calc.conveyance);
          const bHra = toNum(backendRec.hra ?? calc.hra);
          const bAllowances = Number((bDa + bConv + bHra).toFixed(2));
          const bOtHours = toNum(backendRec.overtimeHours ?? calc.overtimeHours);
          const bOtAmount = toNum(backendRec.overtimeAmount ?? calc.overtimeAmount);
          const bOtRate = toNum(backendRec.overtimeRate ?? calc.overtimeRate);
          const bGross = toNum(backendRec.grossSalary ?? calc.grossSalary);
          const resolvedPfAmount = toNum(backendRec.pfAmount ?? calc.epfDeduction);
          const resolvedEsiAmount = toNum(backendRec.esicAmount ?? calc.esiDeduction);
          const resolvedProfessionalTax = toNum(backendRec.professionalTax ?? calc.professionalTax);
          const resolvedLateDeduction = toNum(backendRec.lateAttendanceDeduction ?? calc.lateAttendanceDeduction);
          const resolvedTotalDeductions = toNum(backendRec.totalDeductions ?? calc.totalDeductions);
          const resolvedNetSalary = toNum(backendRec.netSalary ?? calc.netSalary);
          const resolvedEarningsBreakdown =
            Array.isArray(backendRec.earningsBreakdown) && backendRec.earningsBreakdown.length > 0
              ? backendRec.earningsBreakdown
              : (calc.earningsBreakdown || []);
          const resolvedDeductionsBreakdown =
            Array.isArray(backendRec.deductionsBreakdown) && backendRec.deductionsBreakdown.length > 0
              ? backendRec.deductionsBreakdown
              : (calc.deductionsBreakdown || []);
          return {
            id: backendRec.id || `PAY-${batchYear}-${batchMonthPad}-${emp.employeeId}`,
            employeeId: emp.employeeId,
            employeeName: `${emp.firstName} ${emp.lastName}`,
            department: resolvedEmpDept,
            designation: emp.designation,
            month: batchMonthName,
            year: batchYear,
            basicSalary: bBasic,
            allowances: bAllowances,
            da: bDa,
            conveyance: bConv,
            hra: bHra,
            withPf: backendRec.withPf ?? employeeWithPf,
            wages: backendRec.wages ?? calc.wages,
            fullMonthWages: backendRec.fullMonthWages ?? calc.fullMonthWages,
            statutorySnapshot: backendRec.statutorySnapshot ?? calc.statutorySnapshot,
            bonus: toNum(backendRec.bonus ?? calc.bonus),
            attendanceBonus: toNum(backendRec.attendanceBonus ?? calc.attendanceBonus),
            rewardEarnings: calc.rewardEarnings,
            overtimeHours: bOtHours,
            overtimeAmount: bOtAmount,
            overtimeRate: bOtRate,
            calendarDays: backendRec.calendarDays ?? calc.calendarDays,
            calendarDaysInMonth: backendRec.calendarDaysInMonth ?? calc.calendarDaysInMonth,
            eligibleDays: backendRec.eligibleDays ?? calc.eligibleDays,
            salaryDivisorUsed: backendRec.salaryDivisorUsed ?? calc.salaryDivisorUsed,
            salaryDivisorMode: backendRec.salaryDivisorMode ?? calc.salaryDivisorMode,
            grossSalary: bGross,
            taxDeduction: Number((resolvedPfAmount + resolvedEsiAmount + resolvedProfessionalTax).toFixed(2)),
            leaveDeduction: toNum(backendRec.lopAmount ?? calc.unpaidLeaveDeduction),
            advanceDeduction: toNum(backendRec.advanceRecovery ?? calc.advanceDeduction),
            lateAttendanceDeduction: resolvedLateDeduction,
            epfDeduction: resolvedPfAmount,
            esiDeduction: resolvedEsiAmount,
            professionalTax: resolvedProfessionalTax,
            workingDays: backendRec.workingDays ?? calc.workingDays,
            scheduledWorkingDays: backendRec.scheduledWorkingDays ?? calc.scheduledWorkingDays,
            presentDays: backendRec.presentDays ?? calc.presentDays,
            paidWeekOffDays: backendRec.paidWeekOffDays ?? calc.paidWeekOffDays,
            paidHolidayDays: backendRec.paidHolidayDays ?? calc.paidHolidayDays,
            overlappingHolidayDays: backendRec.overlappingHolidayDays ?? calc.overlappingHolidayDays,
            paidLeaveDays: backendRec.paidLeaveDays ?? calc.paidLeaveDays,
            lopDays: backendRec.lopDays ?? calc.lopDays,
            paidDays: backendRec.paidDays ?? calc.paidDays,
            totalPaidDays: backendRec.totalPaidDays ?? calc.totalPaidDays,
            pendingAttendanceDays: backendRec.pendingAttendanceDays ?? calc.pendingAttendanceDays,
            paidLeaves: backendRec.paidLeaveDays ?? calc.paidLeaves,
            unpaidLeaves: backendRec.lopDays ?? calc.unpaidLeaves,
            totalDeductions: resolvedTotalDeductions,
            earningsBreakdown: resolvedEarningsBreakdown.map((e: any) => ({
              name: e.name,
              category: e.category || 'EARNING',
              amount: Number(e.amount) || 0,
              description: e.description || ''
            })),
            deductionsBreakdown: resolvedDeductionsBreakdown.map((d: any) => ({
              name: d.name,
              category: d.category || 'DEDUCTION',
              amount: Number(d.amount) || 0,
              description: d.description || ''
            })),
            netSalary: resolvedNetSalary,
            internalDetails: {
              lateDetails: calc.lateDetails,
              leaveDetails: calc.leaveDetails,
              statutoryDetails: resolvedDeductionsBreakdown.map((d: any) => ({
                ruleName: d.name,
                category: 'Statutory',
                rate: d.amount,
                deductionAmount: d.amount,
                reason: d.description || ''
              })),
              rewardDetails: resolvedEarningsBreakdown.map((e: any) => ({
                ruleName: e.name,
                category: 'Allowance',
                rate: e.amount,
                bonusAmount: e.amount,
                reason: e.description || ''
              }))
            },
            status: 'Processed'
          };
        }

        return {
          id: `PAY-${batchYear}-${batchMonthPad}-${emp.employeeId}`,
          employeeId: emp.employeeId,
          employeeName: `${emp.firstName} ${emp.lastName}`,
          department: resolvedEmpDept,
          designation: emp.designation,
          month: batchMonthName,
          year: batchYear,
          basicSalary: calc.basicSalary,
          allowances: calc.allowances,
          da: calc.da,
          conveyance: calc.conveyance,
          hra: calc.hra,
          withPf: calc.withPf,
          wages: calc.wages,
          fullMonthWages: calc.fullMonthWages,
          statutorySnapshot: calc.statutorySnapshot,
          bonus: calc.bonus,
          attendanceBonus: calc.attendanceBonus || 0,
          rewardEarnings: calc.rewardEarnings,
          overtimeHours: calc.overtimeHours,
          overtimeAmount: calc.overtimeAmount,
          overtimeRate: calc.overtimeRate,
          calendarDays: calc.calendarDays,
          calendarDaysInMonth: calc.calendarDaysInMonth,
          eligibleDays: calc.eligibleDays,
          salaryDivisorUsed: calc.salaryDivisorUsed,
          salaryDivisorMode: calc.salaryDivisorMode,
          grossSalary: calc.grossSalary,
          taxDeduction: calc.statutoryDeductions,
          leaveDeduction: calc.unpaidLeaveDeduction,
          advanceDeduction: calc.advanceDeduction,
          lateAttendanceDeduction: calc.lateAttendanceDeduction,
          epfDeduction: calc.epfDeduction,
          esiDeduction: calc.esiDeduction,
          professionalTax: calc.professionalTax,
          workingDays: calc.workingDays,
          scheduledWorkingDays: calc.scheduledWorkingDays,
          presentDays: calc.presentDays,
          paidWeekOffDays: calc.paidWeekOffDays,
          paidHolidayDays: calc.paidHolidayDays,
          overlappingHolidayDays: calc.overlappingHolidayDays,
          paidLeaveDays: calc.paidLeaveDays,
          lopDays: calc.lopDays,
          paidDays: calc.paidDays,
          totalPaidDays: calc.totalPaidDays,
          pendingAttendanceDays: calc.pendingAttendanceDays,
          paidLeaves: calc.paidLeaves,
          unpaidLeaves: calc.unpaidLeaves,
          totalDeductions: calc.totalDeductions,
          earningsBreakdown: calc.earningsBreakdown,
          deductionsBreakdown: calc.deductionsBreakdown,
          netSalary: calc.netSalary,
          internalDetails: {
            lateDetails: calc.lateDetails,
            leaveDetails: calc.leaveDetails,
            statutoryDetails: calc.statutoryDetails,
            rewardDetails: calc.rewardDetails
          },
          status: 'Processed'
        };
      });

      // Mark processed employee rewards
      setEmployeeRewardRecords(prev => prev.map(r => r.payrollStatus === 'Pending' && r.addToPayroll ? { ...r, payrollStatus: 'ProcessedInPayroll' } : r));

      // Mark approved overtime requests included in this payroll batch
      const batchIdForOt = `PAY-${batchYear}-${batchMonthPad}`;
      setOvertimeRequests(prev => prev.map(req => {
        if (req.status !== 'Approved') return req;
        const reqMonth = Number(String(req.date).split('-')[1]);
        const reqYear = Number(String(req.date).split('-')[0]);
        const matchesMonth = req.isBackdatedArrear
          ? (resolveMonthNumber(req.targetPayrollMonth) === batchMonthNum && Number(req.targetPayrollYear) === batchYear)
          : (reqMonth === batchMonthNum && reqYear === batchYear);
        if (matchesMonth && req.payrollStatus !== 'Paid') {
          return {
            ...req,
            payrollBatchId: batchIdForOt,
            payrollStatus: 'Included',
          };
        }
        return req;
      }));

      // Update active loans with payroll EMI deductions
      if (backendRecords && backendRecords.length > 0) {
        // Backend payroll engine already applied idempotent payroll recoveries in PostgreSQL
        void refreshLoanRecords();
      } else {
        const batchPeriod = `${currentMonthInfo.monthShort} ${batchYear}`;
        const batchId = `PAY-${batchYear}-${batchMonthPad}`;
        const batchYm = batchYear * 12 + batchMonthNum;
        const parsePeriodYm = (label?: string): number | null => {
          if (!label) return null;
          const m = String(label).trim().match(/^([A-Za-z]{3,9})\s+(\d{4})$/);
          if (!m) return null;
          const mn = resolveMonthNumber(m[1]);
          const yr = Number(m[2]);
          if (!mn || !Number.isFinite(yr)) return null;
          return yr * 12 + mn;
        };
        const modifiedLoans: LoanRecord[] = [];
        setLoanRecords(prev => {
          const next = prev.map(loan => {
            if ((loan.status === 'Active' || loan.status === 'Disbursed') && toNum(loan.outstandingBalance) > 0) {
              const startYm = parsePeriodYm(loan.deductionStartMonth);
              if (startYm !== null && batchYm < startYm) {
                return loan;
              }
              const schedule = Array.isArray(loan.repaymentSchedule) ? loan.repaymentSchedule : [];
              const existingLogs = Array.isArray(loan.auditLogs) ? loan.auditLogs : [];
              // Unique Deduplication Check: Ensure not already deducted in this batch for this period
              const alreadyDeducted = schedule.some(s => s.payrollBatchId === batchId && s.status === 'Deducted');
              if (alreadyDeducted) return loan;

              // Find next pending installment
              const nextInstIdx = schedule.findIndex(s => s.status === 'Pending');
              if (nextInstIdx !== -1) {
                const inst = schedule[nextInstIdx];
                const scheduledEmi = toNum(inst.scheduledAmount || loan.monthlyDeduction);
                const currentBal = toNum(loan.outstandingBalance);
                const actualDeduct = Math.min(scheduledEmi, currentBal);
                const newBal = Math.max(0, currentBal - actualDeduct);
                const isClosed = newBal === 0;

                const updatedSchedule = [...schedule];
                updatedSchedule[nextInstIdx] = {
                  ...inst,
                  actualDeducted: actualDeduct,
                  remainingBalance: newBal,
                  status: 'Deducted',
                  deductedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
                  payrollBatchId: batchId
                };

                const updatedLoan: LoanRecord = {
                  ...loan,
                  outstandingBalance: newBal,
                  status: isClosed ? ('Closed' as LoanRequestStatus) : loan.status,
                  repaymentSchedule: updatedSchedule,
                  auditLogs: [
                    ...existingLogs,
                    {
                      id: `LOG-${Date.now()}-${loan.id}`,
                      loanId: loan.id,
                      action: isClosed ? 'Loan Closed (Payroll Repaid)' : 'Payroll Salary Deduction',
                      performedBy: currentUser?.name || 'Payroll System',
                      performedByRole: currentUser?.role || 'System',
                      timestamp: new Date().toISOString().slice(0, 16).replace('T', ' '),
                      previousValue: `Outstanding: ${formatCurrency(currentBal)}`,
                      newValue: `Outstanding: ${formatCurrency(newBal)} (Deducted ${formatCurrency(actualDeduct)} in ${batchPeriod} Batch)`
                    }
                  ]
                };
                modifiedLoans.push(updatedLoan);
                return updatedLoan;
              }
            }
            return loan;
          });
          if (modifiedLoans.length > 0) {
            void persistMergedLoanRecords(modifiedLoans, next);
          }
          return next;
        });
      }

      setPayrollRecords(prev => {
        const otherMonths = prev.filter(
          p => !(String(p.month || '').toLowerCase() === batchMonthName.toLowerCase() && Number(p.year) === batchYear)
        );
        const merged = [...updatedRecords, ...otherMonths];
        supabaseDirect.saveCompanySetting('payroll_records_data', merged);
        return merged;
      });

      // Persist payroll batch to central Supabase payroll_records table
      updatedRecords.forEach(rec => {
        const emp = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
        const targetEmpId = emp?.id || emp?.employeeId || rec.employeeId;
        if (targetEmpId) {
          supabaseDirect.insertPayrollRecord({
            employee_id: targetEmpId,
            payroll_month: `${batchYear}-${batchMonthPad}-01`,
            basic_salary: rec.basicSalary,
            allowances: rec.allowances,
            bonus: rec.bonus,
            tax_deduction: rec.taxDeduction,
            leave_deduction: rec.leaveDeduction,
            working_days: rec.workingDays,
            present_days: rec.presentDays,
            paid_leaves: rec.paidLeaves,
            unpaid_leaves: rec.unpaidLeaves,
            late_count: Number((rec as any).lateDetails?.lateCount ?? (rec as any).lateCount ?? 0),
            late_attendance_deduction: Number((rec as any).lateAttendanceDeduction ?? (rec as any).lateDetails?.deductionAmount ?? 0),
            late_policy_details: (rec as any).latePolicyDetails ?? (rec as any).lateDetails?.ruleApplied ?? null,
            overtime_hours: Number((rec as any).overtimeHours ?? 0),
            overtime_rate: Number((rec as any).overtimeRate ?? 0),
            ot_variable_amount: Number((rec as any).overtimeAmount ?? (rec as any).otVariableAmount ?? 0),
            net_salary: rec.netSalary,
            status: 'Processed',
          });
        }
      });

      addNotification({
        title: 'Payroll Batch Processed',
        message: `${batchMonthName} ${batchYear} payroll successfully processed for ${employees.length} employees with automated loan recoveries.`,
        priority: 'Important',
        category: 'Payroll'
      });
    } finally {
      payrollBatchLockRef.current = false;
    }
  };

  const recalculatePayrollBatch = async (
    targetMonth?: string,
    targetYear?: number,
    forceApproved = false,
    silent = false
  ) => {
    if (payrollBatchLockRef.current) return;
    payrollBatchLockRef.current = true;
    try {
      const activeAttPolicy = masterAttendancePolicies.find(p => p.status === 'Active');
      const currentMonthInfo = getMonthInfo();
      const batchMonthName = targetMonth || currentMonthInfo.monthLong;
      const batchMonthNum = resolveMonthNumber(batchMonthName);
      const batchYear = Number(targetYear || currentMonthInfo.year);
      const batchMonthPad = String(batchMonthNum).padStart(2, '0');

      try {
        const runs = await payrollApi.getPayrollRuns().catch(() => []);
        const run = runs.find(r => r.payrollMonth === batchMonthNum && r.payrollYear === batchYear);
        if (run && run.status !== 'PAID') {
          await payrollApi.recalculatePayrollRun(run.id, forceApproved).catch(() => null);
        }
      } catch { }

      const recalculatedForPeriod: PayrollRecord[] = employees
        .filter(emp => !isOwnerOrCEO(emp))
        .map(emp => {
          const existingPayrollRec = payrollRecords.find(
            p =>
              p.employeeId === emp.employeeId &&
              String(p.month || '').toLowerCase() === batchMonthName.toLowerCase() &&
              Number(p.year) === batchYear
          );
          if (
            existingPayrollRec &&
            (existingPayrollRec.status === 'Paid' ||
              existingPayrollRec.status === 'Sent to Accounts' ||
              (existingPayrollRec.isLocked && !forceApproved))
          ) {
            return existingPayrollRec;
          }

          const isEmpProvisional =
            (emp.employmentType as string) === 'Provisional' ||
            (emp.employmentType as string) === 'Probation' ||
            (emp as any).status === 'Probation';
          const empLeavePolicy =
            masterLeavePolicies.find(p => {
              if (p.status !== 'Active') return false;
              if (isEmpProvisional) {
                return (
                  p.applicableEmploymentType === 'Provisional' ||
                  p.id === 'LP-MASTER-PROVISIONAL' ||
                  p.policyName.toLowerCase().includes('provisional') ||
                  p.policyName.toLowerCase().includes('probation')
                );
              }
              return (
                p.applicableEmploymentType === 'Confirmed' ||
                p.id === 'LP-MASTER-CONFIRMED' ||
                (!p.policyName.toLowerCase().includes('provisional') &&
                  !p.policyName.toLowerCase().includes('probation'))
              );
            }) || masterLeavePolicies.find(p => p.status === 'Active');

          const resolvedAttPolicy =
            resolveEffectiveLatePolicy(emp, masterAttendancePolicies).policy || activeAttPolicy;

          const calc = calculateEmployeePayroll(
            emp,
            attendanceRecords,
            leaveRequests,
            loanRecords,
            employeeRewardRecords,
            resolvedAttPolicy,
            empLeavePolicy,
            payrollSettingsConfig,
            batchMonthName,
            batchYear,
            shifts,
            {
              overtimeRequests,
              departmentOtPolicies,
              employeeOtPolicies,
              overtimePolicy,
              holidays: holidayPolicies,
              weeklySchedules,
              sandwichPolicies,
              statutorySettingsHistory,
              priorPayrollRecords: payrollRecords,
              includePaidRequests: true,
            }
          );

          const resolvedEmpDept = resolveEmployeeDepartmentName(emp, departments);
          return {
            id: existingPayrollRec?.id || `PAY-${batchYear}-${batchMonthPad}-${emp.employeeId}`,
            company_id: existingPayrollRec?.company_id || emp.company_id || emp.companyId || activeCompanyId,
            companyId: existingPayrollRec?.companyId || emp.companyId || emp.company_id || activeCompanyId,
            employeeId: emp.employeeId,
            employeeName: `${emp.firstName} ${emp.lastName}`,
            department: resolvedEmpDept,
            designation: emp.designation,
            month: batchMonthName,
            year: batchYear,
            basicSalary: calc.basicSalary,
            allowances: calc.allowances,
            da: calc.da,
            conveyance: calc.conveyance,
            hra: calc.hra,
            withPf: calc.withPf,
            wages: calc.wages,
            fullMonthWages: calc.fullMonthWages,
            statutorySnapshot: calc.statutorySnapshot,
            bonus: calc.bonus,
            attendanceBonus: calc.attendanceBonus || 0,
            rewardEarnings: calc.rewardEarnings,
            overtimeHours: calc.overtimeHours,
            overtimeAmount: calc.overtimeAmount,
            overtimeRate: calc.overtimeRate,
            calendarDays: calc.calendarDays,
            calendarDaysInMonth: calc.calendarDaysInMonth,
            eligibleDays: calc.eligibleDays,
            salaryDivisorUsed: calc.salaryDivisorUsed,
            salaryDivisorMode: calc.salaryDivisorMode,
            grossSalary: calc.grossSalary,
            taxDeduction: calc.statutoryDeductions,
            leaveDeduction: calc.unpaidLeaveDeduction,
            advanceDeduction: calc.advanceDeduction,
            lateAttendanceDeduction: calc.lateAttendanceDeduction,
            epfDeduction: calc.epfDeduction,
            esiDeduction: calc.esiDeduction,
            professionalTax: calc.professionalTax,
            workingDays: calc.workingDays,
            scheduledWorkingDays: calc.scheduledWorkingDays,
            presentDays: calc.presentDays,
            paidWeekOffDays: calc.paidWeekOffDays,
            paidHolidayDays: calc.paidHolidayDays,
            overlappingHolidayDays: calc.overlappingHolidayDays,
            paidLeaveDays: calc.paidLeaveDays,
            lopDays: calc.lopDays,
            paidDays: calc.paidDays,
            totalPaidDays: calc.totalPaidDays,
            pendingAttendanceDays: calc.pendingAttendanceDays,
            paidLeaves: calc.paidLeaves,
            unpaidLeaves: calc.unpaidLeaves,
            totalDeductions: calc.totalDeductions,
            earningsBreakdown: calc.earningsBreakdown,
            deductionsBreakdown: calc.deductionsBreakdown,
            netSalary: calc.netSalary,
            internalDetails: {
              lateDetails: calc.lateDetails,
              leaveDetails: calc.leaveDetails,
              statutoryDetails: calc.statutoryDetails,
              rewardDetails: calc.rewardDetails,
            },
            status:
              existingPayrollRec?.status === 'Paid'
                ? 'Paid'
                : existingPayrollRec?.status === 'Sent to Accounts'
                  ? 'Sent to Accounts'
                  : 'Processed',
          };
        });

      setPayrollRecords(prev => {
        const otherPeriods = prev.filter(
          p =>
            !(
              String(p.month || '').toLowerCase() === batchMonthName.toLowerCase() &&
              Number(p.year) === batchYear
            )
        );
        const merged = [...otherPeriods, ...recalculatedForPeriod];
        supabaseDirect.saveCompanySetting('payroll_records_data', merged).catch(() => { });
        return merged;
      });

      recalculatedForPeriod.forEach(rec => {
        if (rec.status === 'Paid' || rec.status === 'Sent to Accounts') return;
        const emp = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
        const targetEmpId = emp?.id || emp?.employeeId || rec.employeeId;
        if (targetEmpId) {
          supabaseDirect.insertPayrollRecord({
            employee_id: targetEmpId,
            payroll_month: `${batchYear}-${batchMonthPad}-01`,
            basic_salary: rec.basicSalary,
            allowances: rec.allowances,
            bonus: rec.bonus,
            tax_deduction: rec.taxDeduction,
            leave_deduction: rec.leaveDeduction,
            working_days: rec.workingDays,
            present_days: rec.presentDays,
            paid_leaves: rec.paidLeaves,
            unpaid_leaves: rec.unpaidLeaves,
            late_count: Number((rec as any).lateDetails?.lateCount ?? (rec as any).lateCount ?? 0),
            late_attendance_deduction: Number((rec as any).lateAttendanceDeduction ?? (rec as any).lateDetails?.deductionAmount ?? 0),
            late_policy_details: (rec as any).latePolicyDetails ?? (rec as any).lateDetails?.ruleApplied ?? null,
            overtime_hours: Number((rec as any).overtimeHours ?? 0),
            overtime_rate: Number((rec as any).overtimeRate ?? 0),
            ot_variable_amount: Number((rec as any).overtimeAmount ?? (rec as any).otVariableAmount ?? 0),
            net_salary: rec.netSalary,
            status: rec.status,
          });
        }
      });

      if (!silent) {
        addNotification({
          title: 'Payroll Batch Recalculated',
          message: `${batchMonthName} ${batchYear} payroll recalculated using Calendar Day Based Payroll rules. Paid/Locked records were preserved.`,
          priority: 'Important',
          category: 'Payroll',
        });
      }
    } finally {
      payrollBatchLockRef.current = false;
    }
  };

  const updateEmployeeSalaryScheme = (employeeId: string, withPf: boolean) => {
    setEmployees(prev => prev.map(emp => {
      if (emp.id === employeeId || emp.employeeId === employeeId) {
        return {
          ...emp,
          withPf,
          salaryDetails: {
            ...emp.salaryDetails,
            withPf,
            salaryScheme: withPf ? 'WITH_PF' : 'WITHOUT_PF'
          }
        };
      }
      return emp;
    }));
  };

  const updatePayrollRecordAdvanceDeduction = (recordId: string, amount: number) => {
    setPayrollRecords(prev => prev.map(rec => {
      if (rec.id === recordId) {
        if (rec.status === 'Paid' || rec.isLocked) return rec;
        const adv = Math.max(0, amount);
        const gross = toNum(rec.grossSalary) > 0
          ? toNum(rec.grossSalary)
          : toNum(rec.basicSalary) + toNum(rec.allowances) + toNum(rec.bonus) + toNum(rec.attendanceBonus || 0) + toNum(rec.rewardEarnings || 0) + toNum(rec.overtimeAmount || 0);
        // LOP is already reflected in prorated grossSalary; do NOT double-deduct rec.leaveDeduction here!
        const otherDeductions = toNum(rec.taxDeduction) + toNum(rec.lateAttendanceDeduction || 0);
        const totalDed = Number((otherDeductions + adv).toFixed(2));
        const net = Number(Math.max(0, gross - totalDed).toFixed(2));
        return {
          ...rec,
          advanceDeduction: adv,
          totalDeductions: totalDed,
          netSalary: net
        };
      }
      return rec;
    }));
  };

  const sendPayrollRecordsToAccounts = (recordIds: string[]) => {
    if (!recordIds.length) return;
    const idSet = new Set(recordIds);
    const nowIso = new Date().toISOString();
    const sentBy = currentUser?.name || 'HR/CEO';

    setPayrollRecords(prev => {
      const next = prev.map(rec => {
        if (idSet.has(rec.id) && rec.status !== 'Paid') {
          return {
            ...rec,
            status: 'Sent to Accounts' as const,
            isLocked: true,
            sentToAccountsAt: nowIso,
            sentToAccountsBy: sentBy,
          };
        }
        return rec;
      });
      supabaseDirect.saveCompanySetting('payroll_records_data', next).catch(() => { });
      // Keep relational public.payroll_records synchronized for Mobile & Backend API parity
      next.filter(rec => idSet.has(rec.id)).forEach(rec => {
        const mNum = resolveMonthNumber(rec.month);
        const monthIso = `${rec.year}-${String(mNum).padStart(2, '0')}-01`;
        supabaseDirect.insertPayrollRecord({
          employee_id: rec.employeeId,
          payroll_month: monthIso,
          basic_salary: Number(rec.basicSalary) || 0,
          allowances: Number(rec.allowances) || 0,
          bonus: Number((rec as any).bonus) || 0,
          tax_deduction: Number((rec as any).tax ?? (rec as any).taxDeduction) || 0,
          leave_deduction: Number((rec as any).leaveDeduction ?? (rec as any).unpaidLeaveDeduction ?? (rec as any).lopDeduction) || 0,
          working_days: (rec as any).workingDays !== undefined ? Number((rec as any).workingDays) : 30,
          present_days: (rec as any).presentDays !== undefined ? Number((rec as any).presentDays) : 0,
          paid_leaves: Number((rec as any).paidLeaves ?? (rec as any).paidLeaveDays) || 0,
          unpaid_leaves: Number((rec as any).unpaidLeaves ?? (rec as any).lopDays) || 0,
          late_count: Number((rec as any).lateDetails?.lateCount ?? (rec as any).lateCount ?? 0),
          late_attendance_deduction: Number((rec as any).lateAttendanceDeduction ?? (rec as any).lateDetails?.deductionAmount ?? 0),
          late_policy_details: (rec as any).latePolicyDetails ?? (rec as any).lateDetails?.ruleApplied ?? null,
          overtime_hours: Number((rec as any).overtimeHours ?? 0),
          overtime_rate: Number((rec as any).overtimeRate ?? 0),
          ot_variable_amount: Number((rec as any).overtimeAmount ?? (rec as any).otVariableAmount ?? 0),
          net_salary: Number(rec.netSalary) || 0,
          status: 'Verified',
        }).catch(() => { });
      });
      return next;
    });

    pushSharedNotification({
      title: 'Payroll Forwarded to Accounts',
      message: `${recordIds.length} salary record(s) have been forwarded to the Accounts department for payment distribution.`,
      priority: 'Important',
      category: 'Payroll',
      module: 'payroll',
      targetRoles: ['ACCOUNTS', 'CEO']
    });
  };

  const markPayrollRecordsPaid = (recordIds: string[], paymentDetails?: PayrollRecord['disbursementDetails']) => {
    if (!recordIds.length) return;
    const idSet = new Set(recordIds);
    const nowIso = new Date().toISOString();
    const paidKeys = new Set<string>();
    const disbursedByName = paymentDetails?.disbursedBy || currentUser?.name || 'Accounts Dept';

    setPayrollRecords(prev => {
      const next = prev.map(rec => {
        if (idSet.has(rec.id)) {
          paidKeys.add(`${rec.employeeId}::${resolveMonthNumber(rec.month)}::${rec.year}`);
          return {
            ...rec,
            status: 'Paid' as const,
            isLocked: true,
            lockedAt: nowIso,
            lockedBy: disbursedByName,
            disbursementDetails: {
              paidAmount: paymentDetails?.paidAmount ?? rec.netSalary,
              paymentDate: paymentDetails?.paymentDate || nowIso.slice(0, 10),
              paymentMode: paymentDetails?.paymentMode || 'Bank Transfer',
              transactionRef: paymentDetails?.transactionRef,
              paymentProofPath: paymentDetails?.paymentProofPath,
              remarks: paymentDetails?.remarks,
              disbursedBy: disbursedByName,
            }
          };
        }
        return rec;
      });
      supabaseDirect.saveCompanySetting('payroll_records_data', next).catch(() => { });
      // Keep relational public.payroll_records synchronized as Paid for Mobile & Backend API parity
      next.filter(rec => idSet.has(rec.id)).forEach(rec => {
        const mNum = resolveMonthNumber(rec.month);
        const monthIso = `${rec.year}-${String(mNum).padStart(2, '0')}-01`;
        supabaseDirect.insertPayrollRecord({
          employee_id: rec.employeeId,
          payroll_month: monthIso,
          basic_salary: Number(rec.basicSalary) || 0,
          allowances: Number(rec.allowances) || 0,
          bonus: Number((rec as any).bonus) || 0,
          tax_deduction: Number((rec as any).tax ?? (rec as any).taxDeduction) || 0,
          leave_deduction: Number((rec as any).leaveDeduction ?? (rec as any).unpaidLeaveDeduction ?? (rec as any).lopDeduction) || 0,
          working_days: (rec as any).workingDays !== undefined ? Number((rec as any).workingDays) : 30,
          present_days: (rec as any).presentDays !== undefined ? Number((rec as any).presentDays) : 0,
          paid_leaves: Number((rec as any).paidLeaves ?? (rec as any).paidLeaveDays) || 0,
          unpaid_leaves: Number((rec as any).unpaidLeaves ?? (rec as any).lopDays) || 0,
          late_count: Number((rec as any).lateDetails?.lateCount ?? (rec as any).lateCount ?? 0),
          late_attendance_deduction: Number((rec as any).lateAttendanceDeduction ?? (rec as any).lateDetails?.deductionAmount ?? 0),
          late_policy_details: (rec as any).latePolicyDetails ?? (rec as any).lateDetails?.ruleApplied ?? null,
          overtime_hours: Number((rec as any).overtimeHours ?? 0),
          overtime_rate: Number((rec as any).overtimeRate ?? 0),
          ot_variable_amount: Number((rec as any).overtimeAmount ?? (rec as any).otVariableAmount ?? 0),
          net_salary: Number(rec.netSalary) || 0,
          status: 'Paid',
        }).catch(() => { });
      });
      return next;
    });

    // Lock & mark corresponding approved overtime records as Paid to prevent duplicate payment or modification
    setOvertimeRequests(prev => prev.map(req => {
      if (req.status !== 'Approved' && req.status !== 'Paid') return req;
      const reqMonth = req.isBackdatedArrear && req.targetPayrollMonth
        ? resolveMonthNumber(req.targetPayrollMonth)
        : Number(String(req.date).split('-')[1]);
      const reqYear = req.isBackdatedArrear && req.targetPayrollYear
        ? Number(req.targetPayrollYear)
        : Number(String(req.date).split('-')[0]);
      const key = `${req.employeeId}::${reqMonth}::${reqYear}`;
      if (paidKeys.has(key) || (req.payrollBatchId && idSet.has(`${req.payrollBatchId}-${req.employeeId}`))) {
        return {
          ...req,
          status: 'Paid',
          payrollStatus: 'Paid',
          isLocked: true,
        };
      }
      return req;
    }));
  };

  const addDepartment = async (dept: Omit<DepartmentItem, 'id' | 'employeeCount'>): Promise<{ success: boolean; data?: DepartmentItem; message?: string }> => {
    const cleanName = (dept.name || '').trim();
    if (!cleanName) return { success: false, message: 'Department name is required' };

    // 1. Check duplicate
    if (departments.some(d => d.name.toLowerCase() === cleanName.toLowerCase())) {
      return { success: false, message: `Department "${cleanName}" already exists` };
    }

    const cleanCode = (dept.code || cleanName.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DEPT';

    // 2. Persist to PostgreSQL departments table
    let createdRow: any = null;
    try {
      const res = await supabaseDirect.insertDepartment(cleanName, cleanCode, {
        budget: dept.budget,
        headId: dept.headId
      });
      if (res.success && res.data) {
        createdRow = res.data;
      }
    } catch (err) {
      console.warn('[HRMSContext] insertDepartment notice:', err);
    }

    const newDept: DepartmentItem = {
      id: createdRow?.id || `dept-${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      name: cleanName,
      code: createdRow?.code || cleanCode,
      headName: dept.headName || 'Unassigned',
      headId: dept.headId || createdRow?.head_id || '',
      employeeCount: 0,
      budget: Number(dept.budget) || 0
    };

    // 3. Update departments state & departments_data in company_settings
    setDepartments(prev => {
      const next = [...prev.filter(d => d.name.toLowerCase() !== cleanName.toLowerCase()), newDept];
      supabaseDirect.saveCompanySetting('departments_data', next).catch(() => { });
      return next;
    });

    // 4. Update orgStructure.departments & org_structure in company_settings
    setOrgStructure(prev => {
      const currentList = prev.departments || [];
      if (currentList.some(d => d.toLowerCase() === cleanName.toLowerCase())) return prev;
      const updated = {
        ...prev,
        departments: dedupeStringList([...currentList, cleanName])
      };
      supabaseDirect.saveCompanySetting('org_structure', updated).catch(() => { });
      return updated;
    });

    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: newDept.id,
      policyName: `Department: ${cleanName}`,
      action: 'CREATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Created department "${cleanName}" with code ${cleanCode}.`
    });

    return { success: true, data: newDept };
  };

  const updateDepartment = async (id: string, updates: Partial<DepartmentItem>): Promise<{ success: boolean; message?: string }> => {
    const existing = departments.find(d => d.id === id || d.name.toLowerCase() === (updates.name || '').toLowerCase());
    const oldName = existing?.name;
    const newName = updates.name ? updates.name.trim() : oldName;

    // 1. Persist update to PostgreSQL
    try {
      await supabaseDirect.updateDepartment(id, {
        name: newName,
        code: updates.code ? updates.code.toUpperCase() : undefined,
        budget: updates.budget !== undefined ? Number(updates.budget) : undefined,
        headId: updates.headId
      }, oldName);
    } catch (err) {
      console.warn('[HRMSContext] updateDepartment notice:', err);
    }

    // 2. Update departments state & departments_data
    setDepartments(prev => {
      const next = prev.map(d => (d.id === id || (oldName && d.name.toLowerCase() === oldName.toLowerCase())) ? { ...d, ...updates } : d);
      supabaseDirect.saveCompanySetting('departments_data', next).catch(() => { });
      return next;
    });

    // 3. If name changed, synchronize orgStructure and cascade to employees
    if (oldName && newName && oldName.toLowerCase() !== newName.toLowerCase()) {
      setOrgStructure(prev => {
        const updated = {
          ...prev,
          departments: dedupeStringList((prev.departments || []).map(d => d.toLowerCase() === oldName.toLowerCase() ? newName : d))
        };
        supabaseDirect.saveCompanySetting('org_structure', updated).catch(() => { });
        return updated;
      });

      // Cascade to employees in state
      setEmployees(prev => prev.map(emp => (emp.department || '').trim().toLowerCase() === oldName.toLowerCase() ? { ...emp, department: newName } : emp));
    }

    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: id,
      policyName: `Department: ${newName || id}`,
      action: 'EDIT',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Updated department "${oldName || id}".`
    });

    return { success: true };
  };

  const deleteDepartment = async (id: string): Promise<{ success: boolean; message?: string }> => {
    const check = canDeleteDepartment(id);
    if (!check.canDelete) {
      return { success: false, message: check.reason };
    }

    const existing = departments.find(d => d.id === id);
    const deptName = existing?.name;

    // 1. Delete from PostgreSQL departments table
    try {
      await supabaseDirect.deleteDepartment(id);
      if (deptName) {
        await supabaseDirect.deleteDepartment(deptName);
      }
    } catch (err) {
      console.warn('[HRMSContext] deleteDepartment notice:', err);
    }

    // 2. Remove from departments state & departments_data
    setDepartments(prev => {
      const next = prev.filter(d => d.id !== id && (!deptName || d.name.toLowerCase() !== deptName.toLowerCase()));
      supabaseDirect.saveCompanySetting('departments_data', next).catch(() => { });
      return next;
    });

    // 3. Remove from orgStructure & org_structure
    if (deptName) {
      setOrgStructure(prev => {
        const next = {
          ...prev,
          departments: dedupeStringList((prev.departments || []).filter(d => d.toLowerCase() !== deptName.toLowerCase()))
        };
        supabaseDirect.saveCompanySetting('org_structure', next).catch(() => { });
        return next;
      });
    }

    addPolicyAuditLog({
      policyCategory: 'Company Details',
      policyId: id,
      policyName: `Department: ${deptName || id}`,
      action: 'DEACTIVATE',
      performedBy: currentUser.name,
      performedByRole: currentUser.role === 'Super Admin' ? 'CEO' : currentUser.role,
      changeSummary: `Deleted department "${deptName || id}".`
    });

    return { success: true };
  };

  const addDesignation = (desig: Omit<DesignationItem, 'id'>) => {
    const cleanTitle = desig.title.replace(/[0-9]/g, '').trim();
    if (!cleanTitle) return;
    const deptMatch = departments.find(d => d.name.toLowerCase() === (desig.department || '').toLowerCase());
    const deptId = deptMatch?.id;
    let createdRow: any = null;
    supabaseDirect.insertDesignation(cleanTitle, deptId, desig.level)
      .then(res => { if (res.success && res.data) createdRow = res.data; })
      .catch(() => { });

    const newDesig: DesignationItem = {
      ...desig,
      title: cleanTitle,
      id: createdRow?.id || `DSG-${Date.now()}`
    };
    setDesignations(prev => {
      const next = [...prev.filter(d => d.title.toLowerCase() !== cleanTitle.toLowerCase()), newDesig];
      supabaseDirect.saveCompanySetting('designations_data', next);
      return next;
    });
    setOrgStructure(prev => {
      const currentList = prev.designations || [];
      if (currentList.some(t => t.toLowerCase() === cleanTitle.toLowerCase())) return prev;
      const updated = {
        ...prev,
        designations: [...currentList, cleanTitle]
      };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
  };

  const updateDesignation = (id: string, updates: Partial<DesignationItem>) => {
    const cleanTitle = updates.title ? updates.title.replace(/[0-9]/g, '').trim() : undefined;
    const oldItem = designations.find(d => d.id === id);
    const oldTitle = oldItem?.title;
    supabaseDirect.updateDesignation(id, { title: cleanTitle, level: updates.level }, oldTitle).catch(() => { });

    setDesignations(prev => {
      const next = prev.map(d => d.id === id ? { ...d, ...updates, ...(cleanTitle ? { title: cleanTitle } : {}) } : d);
      supabaseDirect.saveCompanySetting('designations_data', next);
      if (oldTitle && cleanTitle && oldTitle !== cleanTitle) {
        setOrgStructure(orgPrev => {
          const updated = {
            ...orgPrev,
            designations: (orgPrev.designations || []).map(t => t === oldTitle ? cleanTitle : t)
          };
          supabaseDirect.saveCompanySetting('org_structure', updated);
          return updated;
        });
        setEmployees(empPrev => empPrev.map(emp => emp.designation === oldTitle ? { ...emp, designation: cleanTitle } : emp));
      }
      return next;
    });
  };

  const deleteDesignation = (id: string): { success: boolean; message?: string } => {
    const check = canDeleteDesignation(id);
    if (!check.canDelete) {
      return { success: false, message: check.reason };
    }
    const target = designations.find(d => d.id === id);
    supabaseDirect.deleteDesignation(id).catch(() => { });

    setDesignations(prev => {
      const next = prev.filter(d => d.id !== id);
      supabaseDirect.saveCompanySetting('designations_data', next);
      return next;
    });
    if (target?.title) {
      setOrgStructure(prev => {
        const next = {
          ...prev,
          designations: (prev.designations || []).filter(t => t !== target.title)
        };
        supabaseDirect.saveCompanySetting('org_structure', next);
        return next;
      });
    }
    return { success: true };
  };

  const addBranch = (branchData: Omit<BranchItem, 'id'>) => {
    const newBranch: BranchItem = {
      ...branchData,
      id: `BR-${Date.now()}`
    };
    setBranches(prev => {
      const next = [...prev, newBranch];
      supabaseDirect.saveCompanySetting('company_branches', next).catch(() => { });
      supabaseDirect.saveCompanySetting('branches_data', next).catch(() => { });
      return next;
    });
  };

  const updateBranch = (id: string, branchData: Partial<BranchItem>) => {
    setBranches(prev => {
      const next = prev.map(b => b.id === id ? { ...b, ...branchData } : b);
      supabaseDirect.saveCompanySetting('company_branches', next).catch(() => { });
      supabaseDirect.saveCompanySetting('branches_data', next).catch(() => { });
      return next;
    });
  };

  const deleteBranch = (id: string) => {
    setBranches(prev => {
      const next = prev.filter(b => b.id !== id);
      supabaseDirect.saveCompanySetting('company_branches', next).catch(() => { });
      supabaseDirect.saveCompanySetting('branches_data', next).catch(() => { });
      return next;
    });
  };

  // Organization Masters
  const addGrade = (grade: Omit<GradeItem, 'id'>) => {
    const newGrade: GradeItem = {
      ...grade,
      id: `g-${Date.now()}`
    };
    setGrades(prev => {
      const next = [...prev, newGrade];
      supabaseDirect.saveCompanySetting('grades_data', next).catch(() => { });
      return next;
    });
  };

  const updateGrade = (id: string, updates: Partial<GradeItem>) => {
    setGrades(prev => {
      const next = prev.map(g => g.id === id ? { ...g, ...updates } : g);
      supabaseDirect.saveCompanySetting('grades_data', next).catch(() => { });
      return next;
    });
  };

  const deleteGrade = (id: string): { success: boolean; message?: string } => {
    setGrades(prev => {
      const next = prev.filter(g => g.id !== id);
      supabaseDirect.saveCompanySetting('grades_data', next).catch(() => { });
      return next;
    });
    return { success: true };
  };

  const addEmploymentType = (type: Omit<EmploymentTypeItem, 'id'>) => {
    const newType: EmploymentTypeItem = {
      ...type,
      id: `et-${Date.now()}`
    };
    setEmploymentTypes(prev => [...prev, newType]);
    setOrgStructure(prev => {
      if (prev.employmentTypes.some(t => t.toLowerCase() === newType.name.toLowerCase())) return prev;
      const updated = { ...prev, employmentTypes: [...prev.employmentTypes, newType.name] };
      supabaseDirect.saveCompanySetting('org_structure', updated);
      return updated;
    });
  };

  const updateEmploymentType = (id: string, updates: Partial<EmploymentTypeItem>) => {
    setEmploymentTypes(prev => {
      const existing = prev.find(t => t.id === id);
      const next = prev.map(t => t.id === id ? { ...t, ...updates } : t);
      if (existing && updates.name && updates.name !== existing.name) {
        setOrgStructure(orgPrev => {
          const updated = {
            ...orgPrev,
            employmentTypes: orgPrev.employmentTypes.map(t => t === existing.name ? updates.name! : t)
          };
          supabaseDirect.saveCompanySetting('org_structure', updated);
          return updated;
        });
        setEmployees(empPrev => empPrev.map(emp => emp.employmentType === existing.name ? { ...emp, employmentType: updates.name! } : emp));
      }
      return next;
    });
  };

  const deleteEmploymentType = (id: string) => {
    setEmploymentTypes(prev => {
      const existing = prev.find(t => t.id === id);
      if (existing) {
        setOrgStructure(orgPrev => {
          const updated = {
            ...orgPrev,
            employmentTypes: orgPrev.employmentTypes.filter(t => t !== existing.name)
          };
          supabaseDirect.saveCompanySetting('org_structure', updated);
          return updated;
        });
      }
      return prev.filter(t => t.id !== id);
    });
  };

  const addEmployeeCategory = (cat: Omit<EmployeeCategoryItem, 'id'>) => {
    const newCat: EmployeeCategoryItem = {
      ...cat,
      id: `ec-${Date.now()}`
    };
    setEmployeeCategories(prev => {
      const next = [...prev, newCat];
      supabaseDirect.saveCompanySetting('employee_categories_data', next).catch(() => { });
      return next;
    });
  };

  const updateEmployeeCategory = (id: string, updates: Partial<EmployeeCategoryItem>) => {
    setEmployeeCategories(prev => {
      const next = prev.map(c => c.id === id ? { ...c, ...updates } : c);
      supabaseDirect.saveCompanySetting('employee_categories_data', next).catch(() => { });
      return next;
    });
  };

  const deleteEmployeeCategory = (id: string) => {
    setEmployeeCategories(prev => {
      const next = prev.filter(c => c.id !== id);
      supabaseDirect.saveCompanySetting('employee_categories_data', next).catch(() => { });
      return next;
    });
  };

  // Employee Configuration
  const updateEmployeeConfig = (config: Partial<EmployeeConfigSettings>) => {
    setEmployeeConfig(prev => {
      const next = { ...prev, ...config };
      supabaseDirect.saveCompanySetting('employee_config_data', next).catch(() => { });
      return next;
    });
  };

  // Approval Workflows
  const addApprovalWorkflow = (wf: Omit<ApprovalWorkflowItem, 'id'>) => {
    const newWf: ApprovalWorkflowItem = {
      ...wf,
      id: `wf-${Date.now()}`
    };
    setApprovalWorkflows(prev => {
      const next = [...prev, newWf];
      supabaseDirect.saveCompanySetting('approval_workflows_data', next).catch(() => { });
      return next;
    });
  };

  const updateApprovalWorkflow = (id: string, updates: Partial<ApprovalWorkflowItem>) => {
    setApprovalWorkflows(prev => {
      const next = prev.map(w => w.id === id ? { ...w, ...updates } : w);
      supabaseDirect.saveCompanySetting('approval_workflows_data', next).catch(() => { });
      return next;
    });
  };

  const deleteApprovalWorkflow = (id: string) => {
    setApprovalWorkflows(prev => {
      const next = prev.filter(w => w.id !== id);
      supabaseDirect.saveCompanySetting('approval_workflows_data', next).catch(() => { });
      return next;
    });
  };

  // Notification Triggers
  const updateNotificationTrigger = (id: string, updates: Partial<NotificationTriggerConfig>) => {
    setNotificationTriggers(prev => {
      const next = prev.map(n => n.id === id ? { ...n, ...updates } : n);
      supabaseDirect.saveCompanySetting('notification_triggers_data', next).catch(() => { });
      return next;
    });
  };

  // General System Config
  const updateGeneralSystemConfig = (config: Partial<GeneralSystemConfig>) => {
    setGeneralSystemConfig(prev => {
      const next = { ...prev, ...config };
      supabaseDirect.saveCompanySetting('general_system_config_data', next).catch(() => { });
      return next;
    });
  };

  // Integrations Config
  const updateIntegrationsConfig = (config: Partial<IntegrationsConfig>) => {
    setIntegrationsConfig(prev => {
      const next = { ...prev, ...config };
      supabaseDirect.saveCompanySetting('integrations_config_data', next).catch(() => { });
      return next;
    });
  };

  const addDepartmentToBranch = (branchId: string, departmentName: string) => {
    setBranches(prev => {
      const next = prev.map(b => {
        if (b.id === branchId && !b.departments.includes(departmentName)) {
          return { ...b, departments: [...b.departments, departmentName] };
        }
        return b;
      });
      supabaseDirect.saveCompanySetting('company_branches', next).catch(() => { });
      supabaseDirect.saveCompanySetting('branches_data', next).catch(() => { });
      return next;
    });
  };

  const removeDepartmentFromBranch = (branchId: string, departmentName: string) => {
    setBranches(prev => {
      const next = prev.map(b => {
        if (b.id === branchId) {
          return { ...b, departments: b.departments.filter(d => d !== departmentName) };
        }
        return b;
      });
      supabaseDirect.saveCompanySetting('company_branches', next).catch(() => { });
      supabaseDirect.saveCompanySetting('branches_data', next).catch(() => { });
      return next;
    });
  };

  const addAsset = (assetData: Omit<AssetItem, 'id'>) => {
    const tempId = `AST-${Date.now()}`;
    const newAsset: AssetItem = {
      ...assetData,
      id: tempId
    };
    setAssets(prev => [newAsset, ...prev]);

    supabaseDirect.insertAsset({
      asset_tag: assetData.assetTag,
      name: assetData.name,
      category: assetData.category,
      serial_number: assetData.serialNumber,
      purchase_date: assetData.purchaseDate,
      purchase_cost: assetData.purchaseCost,
      warranty_expiry: assetData.warrantyExpiry,
      status: assetData.status,
      condition: assetData.condition,
      ownership: assetData.ownership || "Owned",
      assigned_employee_id: assetData.assignedEmployeeId || undefined,
      notes: assetData.notes,
    }).then(res => {
      if (res.success && res.data?.id) {
        const row = res.data;
        setAssets(curr => curr.map(a => a.id === tempId ? {
          ...a,
          id: row.id,
          assetTag: row.asset_tag || a.assetTag,
          name: row.name || a.name,
          category: row.category || a.category,
          serialNumber: row.serial_number || a.serialNumber || '',
          purchaseDate: row.purchase_date || a.purchaseDate,
          purchaseCost: row.purchase_cost !== undefined && row.purchase_cost !== null ? Number(row.purchase_cost) : a.purchaseCost,
          warrantyExpiry: row.warranty_expiry || a.warrantyExpiry,
          status: row.status || a.status,
          condition: row.condition || a.condition,
          notes: row.notes || a.notes,
          assignedEmployeeDbId: row.assigned_employee_id || a.assignedEmployeeDbId || '',
          assignedDate: row.assigned_date || a.assignedDate || '',
        } : a));

        addNotification({
          title: 'New Corporate Asset Added',
          message: `${assetData.name} (${assetData.assetTag}) registered into inventory with Serial Number: ${row.serial_number || assetData.serialNumber || 'None'}.`,
          priority: 'Normal',
          category: 'Announcement'
        });
      } else {
        // Roll back optimistic addition
        setAssets(curr => curr.filter(a => a.id !== tempId));
        addNotification({
          title: 'Asset Creation Failed',
          message: `Could not save asset ${assetData.name} (${assetData.assetTag}) to database. ${res?.error || 'Please retry.'}`,
          priority: 'Important',
          category: 'Announcement'
        });
      }
    }).catch(err => {
      setAssets(curr => curr.filter(a => a.id !== tempId));
      addNotification({
        title: 'Asset Creation Failed',
        message: `Network error saving asset ${assetData.name} (${assetData.assetTag}). Please retry.`,
        priority: 'Important',
        category: 'Announcement'
      });
    });
  };

  // Applies the row PostgreSQL actually stored (authoritative) onto local state, preserving the
  // employee display fields that are resolved client-side. On failure, restores the snapshot so
  // the UI never shows an assignment/edit that was not persisted.
  const persistAssetPatch = (
    assetId: string,
    dbPayload: Record<string, any>,
    snapshot: AssetItem | undefined,
    actionLabel: string
  ) => {
    supabaseDirect.updateAssetReturning(assetId, dbPayload).then(row => {
      if (row) {
        setAssets(curr => curr.map(a => a.id !== assetId ? a : {
          ...a,
          assetTag: row.asset_tag ?? a.assetTag,
          name: row.name ?? a.name,
          category: row.category ?? a.category,
          serialNumber: row.serial_number || '',
          purchaseCost: row.purchase_cost !== undefined && row.purchase_cost !== null ? Number(row.purchase_cost) : a.purchaseCost,
          purchaseDate: row.purchase_date || a.purchaseDate,
          warrantyExpiry: row.warranty_expiry || '',
          status: row.status || a.status,
          condition: row.condition || a.condition,
          notes: row.notes || '',
          assignedEmployeeDbId: row.assigned_employee_id || '',
          assignedDate: row.assigned_date || '',
          ...(row.assigned_employee_id ? {} : {
            assignedEmployeeId: '',
            assignedEmployeeName: '',
            assignedDepartment: '',
            assignedEmployeeAvatar: undefined,
          }),
        }));
        return;
      }
      if (snapshot) {
        setAssets(curr => curr.map(a => (a.id === assetId ? snapshot : a)));
      }
      addNotification({
        title: 'Asset change not saved',
        message: `${actionLabel} for ${snapshot?.name || 'asset'} (${snapshot?.assetTag || assetId}) could not be saved to the database. Please retry.`,
        priority: 'Important',
        category: 'Announcement'
      });
    });
  };

  const assignAsset = (assetId: string, employeeId: string, employeeName: string, department: string) => {
    if (!employeeId) {
      const unassignSnapshot = assets.find(a => a.id === assetId);
      setAssets(prev => prev.map(a => {
        if (a.id === assetId) {
          return {
            ...a,
            assignedEmployeeId: '',
            assignedEmployeeDbId: '',
            assignedEmployeeName: '',
            assignedDepartment: '',
            assignedEmployeeAvatar: undefined,
            assignedDate: '',
            status: 'Available'
          };
        }
        return a;
      }));
      if (assetId.length === 36) {
        // Only assignment columns are sent; serial number and all other asset details are untouched.
        persistAssetPatch(assetId, {
          assigned_employee_id: null,
          status: 'Available',
          assigned_date: null,
        }, unassignSnapshot, 'Asset return');
      }
      return;
    }

    const emp = employees.find(e => (e.id && e.id === employeeId) || (e.employeeId && e.employeeId === employeeId));
    const empDbId = emp?.id || (employeeId.length === 36 ? employeeId : '');
    const resolvedDisplayId = emp?.employeeId || (employeeId.length < 30 ? employeeId : '');
    const resolvedName = employeeName || (emp ? `${emp.firstName} ${emp.lastName}`.trim() : '');
    const resolvedDept = department || emp?.department || '';
    const resolvedAvatar = emp?.avatar;
    const assignSnapshot = assets.find(a => a.id === assetId);

    setAssets(prev => prev.map(a => {
      if (a.id === assetId) {
        return {
          ...a,
          assignedEmployeeId: resolvedDisplayId,
          assignedEmployeeDbId: empDbId,
          assignedEmployeeName: resolvedName,
          assignedDepartment: resolvedDept,
          assignedEmployeeAvatar: resolvedAvatar,
          assignedDate: new Date().toISOString().split('T')[0],
          status: 'Assigned'
        };
      }
      return a;
    }));

    if (assetId.length === 36) {
      // Only assignment columns are sent; serial number and all other asset details are untouched.
      persistAssetPatch(assetId, {
        assigned_employee_id: empDbId || null,
        status: 'Assigned',
        assigned_date: new Date().toISOString().split('T')[0],
      }, assignSnapshot, 'Asset assignment');
    }
  };

  const updateAsset = (assetId: string, updates: Partial<AssetItem>) => {
    const editSnapshot = assets.find(a => a.id === assetId);
    setAssets(prev => prev.map(a => {
      if (a.id === assetId) {
        return { ...a, ...updates };
      }
      return a;
    }));

    if (assetId.length === 36) {
      const dbPayload: Record<string, any> = {};
      if (updates.name !== undefined) dbPayload.name = updates.name;
      if (updates.assetTag !== undefined) dbPayload.asset_tag = updates.assetTag;
      if (updates.category !== undefined) dbPayload.category = updates.category;
      if (updates.serialNumber !== undefined) dbPayload.serial_number = updates.serialNumber ? updates.serialNumber.trim() : null;
      if (updates.purchaseDate !== undefined) dbPayload.purchase_date = updates.purchaseDate && updates.purchaseDate.trim() ? updates.purchaseDate.trim() : null;
      if (updates.purchaseCost !== undefined) dbPayload.purchase_cost = Number(updates.purchaseCost) || 0;
      if (updates.warrantyExpiry !== undefined) dbPayload.warranty_expiry = updates.warrantyExpiry && updates.warrantyExpiry.trim() ? updates.warrantyExpiry.trim() : null;
      if (updates.status !== undefined) dbPayload.status = updates.status;
      if (updates.condition !== undefined) dbPayload.condition = updates.condition;
      if (updates.ownership !== undefined) dbPayload.ownership = updates.ownership;
      if (updates.notes !== undefined) dbPayload.notes = updates.notes ? updates.notes.trim() : null;
      if (updates.assignedEmployeeDbId !== undefined) {
        dbPayload.assigned_employee_id = updates.assignedEmployeeDbId || null;
      }
      if (updates.assignedDate !== undefined) {
        dbPayload.assigned_date = updates.assignedDate && updates.assignedDate.trim() ? updates.assignedDate.trim() : null;
      }
      if (updates.status === 'Available') {
        dbPayload.assigned_employee_id = null;
        dbPayload.assigned_date = null;
      }

      persistAssetPatch(assetId, dbPayload, editSnapshot, 'Asset update');
    }
  };

  const deleteAsset = (assetId: string) => {
    setAssets(prev => prev.filter(a => a.id !== assetId));
    if (assetId.length === 36) {
      supabaseDirect.deleteAsset(assetId);
    }
  };

  // ============================================================================
  // Field Duty & GPS Live Tracking
  // ============================================================================
  const [fieldAssignments, setFieldAssignments] = useState<FieldAssignment[]>(INITIAL_FIELD_ASSIGNMENTS);
  const [tripSessions, setTripSessions] = useState<FieldTripSession[]>(INITIAL_TRIP_SESSIONS);
  const [trackingAlerts, setTrackingAlerts] = useState<TrackingAlert[]>(INITIAL_TRACKING_ALERTS);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current && !isTier2SyncingRef.current) {
        supabaseDirect.saveCompanySetting('field_assignments_data', fieldAssignments);
      }
    } catch (e) {
      console.warn('Failed to save field assignments', e);
    }
  }, [fieldAssignments]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current && !isTier2SyncingRef.current) {
        supabaseDirect.saveCompanySetting('trip_sessions_data', tripSessions);
      }
    } catch (e) {
      console.warn('Failed to save trip sessions', e);
    }
  }, [tripSessions]);

  useEffect(() => {
    try {
      if (isCloudInitialized.current && !isSyncingFromCloud.current && !isTier2SyncingRef.current) {
        supabaseDirect.saveCompanySetting('tracking_alerts_data', trackingAlerts);
      }
    } catch (e) {
      console.warn('Failed to save tracking alerts', e);
    }
  }, [trackingAlerts]);

  const createFieldAssignment = (data: Omit<FieldAssignment, 'id' | 'createdAt' | 'updatedAt'>): FieldAssignment => {
    const effectiveEndDate = data.scheduleType === 'One Day' ? data.startDate : (data.endDate || data.startDate);
    const rangeVal = validateDateRange(data.startDate, effectiveEndDate);
    if (!rangeVal.valid) {
      alert(rangeVal.error || PAST_DATE_ERROR_MESSAGE);
      throw new Error(rangeVal.error || PAST_DATE_ERROR_MESSAGE);
    }
    const dupCheck = checkDuplicateFieldAssignment(
      fieldAssignments,
      data.employeeId,
      data.startDate,
      effectiveEndDate
    );
    if (dupCheck.hasDuplicate) {
      alert(dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE);
      throw new Error(dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE);
    }

    const now = new Date().toISOString();
    const newAssignment: FieldAssignment = {
      ...data,
      id: `FA-${new Date().getFullYear()}-${String(fieldAssignments.length + 1).padStart(3, '0')}`,
      createdAt: now,
      updatedAt: now
    };
    setFieldAssignments(prev => [newAssignment, ...prev]);
    // Persist assignment to PostgreSQL
    trackingApiService.createAssignment(newAssignment).then(serverAssignment => {
      if (serverAssignment?.id) {
        setFieldAssignments(prev => prev.map(a => a.id === newAssignment.id ? serverAssignment : a));
      }
    }).catch(() => { });

    addNotification({
      title: 'New Field Duty Assigned',
      message: `Field duty assigned to ${data.employeeName}: ${data.dutyType} at ${data.customerSiteName}`,
      priority: 'Normal',
      category: 'Task'
    });
    return newAssignment;
  };

  const updateFieldAssignment = (id: string, updates: Partial<FieldAssignment>) => {
    setFieldAssignments(prev => prev.map(a => a.id === id ? { ...a, ...updates, updatedAt: new Date().toISOString() } : a));
    trackingApiService.updateAssignment(id, updates).catch(() => { });
  };

  const doesAssignmentBelongToEmployee = (assignment: FieldAssignment, employeeIdOrName: string): boolean => {
    const key = (employeeIdOrName || '').trim().toLowerCase();
    if (!key) return false;
    return (
      assignment.employeeId.trim().toLowerCase() === key ||
      assignment.employeeName.trim().toLowerCase() === key
    );
  };

  const cancelFieldAssignment = (id: string) => {
    const now = new Date().toISOString();
    setFieldAssignments(prev => prev.map(a => a.id === id ? { ...a, status: 'Cancelled', updatedAt: now } : a));
    setTripSessions(prev => prev.map(t => t.assignmentId === id && t.status === 'Active' ? {
      ...t,
      status: 'Cancelled',
      trackingStatus: 'Completed',
      tripEndTime: now,
      updatedAt: now
    } : t));
    trackingApiService.updateAssignment(id, { status: 'Cancelled' }).catch(() => { });
  };

  const startTrip = (assignmentId: string, startLat: number, startLng: number, startAddress: string = 'Starting Point'): FieldTripSession => {
    const now = new Date().toISOString();
    const assignment = fieldAssignments.find(a => a.id === assignmentId);
    if (assignment && (assignment.status === 'Cancelled' || assignment.status === 'Completed')) {
      throw new Error('Cannot start trip for cancelled or completed field assignment.');
    }

    const targetEmpId = assignment?.employeeId || currentUser.employeeId || currentUser.id;

    // Canonical Session Rule: Check if an active trip already exists for this employee
    const existingActiveTrip = tripSessions.find(t =>
      t.status === 'Active' &&
      (t.employeeId === targetEmpId || (assignment?.id && t.assignmentId === assignment.id))
    );
    if (existingActiveTrip) {
      return existingActiveTrip;
    }

    const tripId = `TRIP-${Date.now()}`;
    const initialPoint: LocationPoint = {
      id: generateTrackingUuid(),
      tripId,
      assignmentId,
      employeeId: assignment?.employeeId || currentUser.employeeId || currentUser.id,
      recordedAt: now,
      latitude: startLat,
      longitude: startLng,
      accuracy: 15,
      speed: 0,
      speedMps: 0,
      source: 'start_point',
      uploadStatus: 'pending',
      qualityFlag: 'high',
    };
    const newTrip: FieldTripSession = {
      id: tripId,
      assignmentId,
      employeeId: assignment?.employeeId || currentUser.employeeId || currentUser.id,
      employeeName: assignment?.employeeName || currentUser.name,
      department: assignment?.department || currentUser.department || 'Operations',
      dutyType: assignment?.dutyType || 'Travel',
      customerSiteName: assignment?.customerSiteName || 'Assigned Site',
      tripStartTime: now,
      startLat,
      startLng,
      startAddress,
      totalKm: 0,
      verifiedDistanceMeters: 0,
      estimatedDistanceMeters: 0,
      recordedDistanceMeters: 0,
      roadMatchedDistanceMeters: 0,
      unverifiedDistanceMeters: 0,
      gpsDataQuality: 'Insufficient GPS Data',
      missingIntervalsCount: 0,
      missingDurationSeconds: 0,
      status: 'Active',
      locationPoints: [initialPoint],
      segments: [],
      gpsStatus: 'GPS Active',
      trackingStatus: 'Travelling',
      lastGpsUpdate: now,
      createdAt: now,
      updatedAt: now
    };

    setTripSessions(prev => [newTrip, ...prev.filter(t => !(t.assignmentId === assignmentId && t.status === 'Active'))]);
    setFieldAssignments(prev => prev.map(a => a.id === assignmentId && a.status === 'Scheduled' ? { ...a, status: 'Active', updatedAt: now } : a));

    // Persist trip to PostgreSQL backend (backend deterministically maps tripId & assignmentId to UUID)
    trackingApiService.startTrip({
      tripId: newTrip.id,
      assignmentId,
      employeeId: newTrip.employeeId,
      startLat,
      startLng,
      startAddress
    }).catch(err => {
      console.warn('[HRMSContext] trackingApiService.startTrip async error:', err);
    });

    return newTrip;
  };

  const recordLocationPoint = (tripId: string, point: Omit<LocationPoint, 'id' | 'tripId'> & { id?: string }) => {
    const pointId = point.id || generateTrackingUuid();
    const recordedIso = point.recordedAt || new Date().toISOString();
    const candidatePoint: LocationPoint = {
      ...point,
      id: pointId,
      tripId,
      recordedAt: recordedIso,
      uploadStatus: typeof navigator !== 'undefined' && !navigator.onLine ? 'pending' : 'uploaded',
    };

    // Send point to PostgreSQL backend for persistence & validation, or queue offline on failure
    if (typeof navigator === 'undefined' || navigator.onLine) {
      trackingApiService.recordLocationPoints(candidatePoint).then((res: any) => {
        if (!res) {
          OfflineTrackingStorage.saveOfflinePoint({ ...candidatePoint, uploadStatus: 'pending' });
          return;
        }
        const confirmed = typeof res.confirmedKm === 'number' ? res.confirmedKm : res.totalKm;
        setTripSessions(prev => prev.map(t => {
          if (t.id !== tripId) return t;
          return {
            ...t,
            totalKm: typeof confirmed === 'number' ? confirmed : t.totalKm,
            confirmedKm: typeof confirmed === 'number' ? confirmed : t.confirmedKm,
            validFixCount: typeof res.validFixCount === 'number' ? res.validFixCount : t.validFixCount,
            acceptedPointsCount: typeof res.validFixCount === 'number' ? res.validFixCount : t.acceptedPointsCount,
            distancePending: typeof res.distancePending === 'boolean' ? res.distancePending : t.distancePending,
            lastGpsUpdate: res.latestFixAt || t.lastGpsUpdate,
            latestFixAt: res.latestFixAt || t.latestFixAt,
            latestLat: typeof res.latestLat === 'number' ? res.latestLat : t.latestLat,
            latestLng: typeof res.latestLng === 'number' ? res.latestLng : t.latestLng,
            latestAccuracyMeters: typeof res.latestAccuracyMeters === 'number' ? res.latestAccuracyMeters : t.latestAccuracyMeters,
            gpsStatus: res.gpsStatus || t.gpsStatus,
            trackingStatus: res.trackingStatus || t.trackingStatus,
          };
        }));
      }).catch(() => {
        OfflineTrackingStorage.saveOfflinePoint({ ...candidatePoint, uploadStatus: 'pending' });
      });
    } else {
      OfflineTrackingStorage.saveOfflinePoint({ ...candidatePoint, uploadStatus: 'pending' });
    }

    let acceptedPointsForRoadMatch: LocationPoint[] | null = null;

    setTripSessions(prev => prev.map(trip => {
      if (trip.id !== tripId || trip.status !== 'Active') return trip;

      // Deduplicate by point ID or identical coordinate+timestamp
      const alreadyExists = trip.locationPoints.some(
        p =>
          p.id === pointId ||
          (p.recordedAt === recordedIso &&
            Math.abs(p.latitude - point.latitude) < 0.000001 &&
            Math.abs(p.longitude - point.longitude) < 0.000001)
      );
      if (alreadyExists) return trip;

      const prevPoint = trip.locationPoints[trip.locationPoints.length - 1] || null;
      const recordedAtMs = new Date(recordedIso).getTime();
      const validation = isValidMovementPoint(
        prevPoint,
        point.latitude,
        point.longitude,
        point.accuracy,
        Number.isFinite(recordedAtMs) ? recordedAtMs : Date.now()
      );

      if (!validation.valid && prevPoint) {
        return {
          ...trip,
          gpsStatus: (point.accuracy || 15) > 100 ? 'Low Accuracy' : 'GPS Active',
          lastGpsUpdate: recordedIso,
          updatedAt: new Date().toISOString()
        };
      }

      const newPt: LocationPoint = {
        ...candidatePoint,
        speed: point.speed ?? validation.calculatedSpeedKmh,
        distanceFromPrevMeters: validation.distanceMeters,
        qualityFlag: validation.qualityFlag,
        isRejected: false
      };
      const updatedPoints = [...trip.locationPoints, newPt];
      acceptedPointsForRoadMatch = updatedPoints;
      const metrics = calculateSequentialRouteMetrics(updatedPoints, trip.segments, trip.tripEndTime);

      return {
        ...trip,
        locationPoints: updatedPoints,
        totalKm: metrics.totalKm,
        verifiedDistanceMeters: metrics.verifiedDistanceMeters,
        estimatedDistanceMeters: metrics.estimatedDistanceMeters,
        recordedDistanceMeters: metrics.recordedDistanceMeters,
        roadMatchedDistanceMeters: metrics.roadMatchedDistanceMeters,
        unverifiedDistanceMeters: metrics.unverifiedDistanceMeters,
        gpsDataQuality: metrics.gpsDataQuality,
        missingIntervalsCount: metrics.missingIntervalsCount,
        missingDurationSeconds: metrics.missingDurationSeconds,
        segments: metrics.segments,
        lastGpsUpdate: newPt.recordedAt,
        gpsStatus: (newPt.accuracy || 15) > 50 ? 'Low Accuracy' : 'GPS Active',
        trackingStatus: validation.calculatedSpeedKmh > 3 ? 'Travelling' : 'Stopped',
        updatedAt: new Date().toISOString()
      };
    }));

    // Asynchronously snap contiguous verified segments to OpenStreetMap roads via OSRM for map visualization
    // (never overwrite server-confirmed KM so Mobile, Overview, Live Tracking, and Travel History always match)
    if (acceptedPointsForRoadMatch && (acceptedPointsForRoadMatch as LocationPoint[]).length >= 2) {
      const ptsToMatch = acceptedPointsForRoadMatch as LocationPoint[];
      matchTripSegmentsToRoads(ptsToMatch).then(matchedMetrics => {
        setTripSessions(prev => prev.map(t => {
          if (t.id !== tripId) return t;
          if (t.locationPoints.length < ptsToMatch.length) return t;
          return {
            ...t,
            roadMatchedDistanceMeters: matchedMetrics.roadMatchedDistanceMeters,
            segments: matchedMetrics.segments,
          };
        }));
      }).catch(() => { });
    }
  };

  const endTrip = (tripId: string, endLat: number, endLng: number, endAddress: string = 'Destination'): void => {
    const now = new Date().toISOString();

    // Call backend API to finalize trip in PostgreSQL
    trackingApiService.endTrip(tripId, endLat, endLng, endAddress).catch(() => { });

    let finalPtsForRoadMatch: LocationPoint[] | null = null;

    setTripSessions(prev => prev.map(t => {
      if (t.id !== tripId) return t;
      const finalPoints = [...t.locationPoints];
      const lastPt = finalPoints[finalPoints.length - 1];
      if (endLat && endLng) {
        const distFromLast = lastPt
          ? calculateHaversineMeters(lastPt.latitude, lastPt.longitude, endLat, endLng)
          : 0;
        // Only append end point if it differs from the last recorded point by >= 3m
        if (!lastPt || distFromLast >= 3) {
          finalPoints.push({
            id: generateTrackingUuid(),
            tripId,
            assignmentId: t.assignmentId,
            employeeId: t.employeeId,
            recordedAt: now,
            latitude: endLat,
            longitude: endLng,
            accuracy: 10,
            speed: 0,
            source: 'destination_arrival',
            uploadStatus: 'uploaded',
            qualityFlag: 'high'
          });
        }
      }
      finalPtsForRoadMatch = finalPoints;
      const metrics = calculateSequentialRouteMetrics(finalPoints, t.segments, now);
      return {
        ...t,
        endLat,
        endLng,
        endAddress,
        tripEndTime: now,
        totalKm: metrics.totalKm,
        verifiedDistanceMeters: metrics.verifiedDistanceMeters,
        estimatedDistanceMeters: metrics.estimatedDistanceMeters,
        recordedDistanceMeters: metrics.recordedDistanceMeters,
        roadMatchedDistanceMeters: metrics.roadMatchedDistanceMeters,
        unverifiedDistanceMeters: metrics.unverifiedDistanceMeters,
        gpsDataQuality: metrics.gpsDataQuality,
        missingIntervalsCount: metrics.missingIntervalsCount,
        missingDurationSeconds: metrics.missingDurationSeconds,
        segments: metrics.segments,
        status: 'Completed',
        trackingStatus: 'Completed',
        locationPoints: finalPoints,
        lastGpsUpdate: now,
        updatedAt: now
      };
    }));

    if (finalPtsForRoadMatch && (finalPtsForRoadMatch as LocationPoint[]).length >= 2) {
      matchTripSegmentsToRoads(finalPtsForRoadMatch as LocationPoint[], now).then(matched => {
        setTripSessions(prev => prev.map(t => t.id === tripId ? {
          ...t,
          roadMatchedDistanceMeters: matched.roadMatchedDistanceMeters,
          segments: matched.segments,
        } : t));
      }).catch(() => { });
    }

    setFieldAssignments(prev => prev.map(a => {
      const trip = tripSessions.find(t => t.id === tripId);
      return a.id === trip?.assignmentId ? { ...a, status: 'Completed', updatedAt: now } : a;
    }));
  };

  const fieldCheckIn = (assignmentId: string, lat: number, lng: number, address?: string): { success: boolean; message: string } => {
    const assignment = fieldAssignments.find(a => a.id === assignmentId);
    if (!assignment) {
      return { success: false, message: 'Field assignment not found.' };
    }

    if (assignment.status === 'Cancelled') {
      return { success: false, message: 'This field duty assignment has been cancelled.' };
    }

    if (assignment.status === 'Completed') {
      return { success: false, message: 'This field duty assignment is already completed.' };
    }

    if (!isTrackingScheduleActive(assignment)) {
      return { success: false, message: 'Field check-in is allowed only during the approved duty schedule.' };
    }

    if (assignment.attendanceType === 'Site Geofence' && assignment.siteLat && assignment.siteLng) {
      const distMeters = calculateHaversineMeters(lat, lng, assignment.siteLat, assignment.siteLng);
      if (distMeters > assignment.allowedRadiusMeters) {
        return {
          success: false,
          message: `You are outside the assigned site location (${Math.round(distMeters)}m away, allowed radius is ${assignment.allowedRadiusMeters}m).`
        };
      }
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const empId = assignment.employeeId || currentUser.employeeId || currentUser.id;

    markAttendance(empId, 'Present', 'GPS Check-In', {
      lat,
      lng,
      address: address || assignment.siteAddress || assignment.customerSiteName,
      inGeofence: true
    });

    setFieldAssignments(prev => prev.map(a => a.id === assignmentId ? {
      ...a,
      status: 'Active',
      updatedAt: nowIso
    } : a));

    setTripSessions(prev => prev.map(t => t.assignmentId === assignmentId ? {
      ...t,
      checkInTime: nowIso,
      updatedAt: nowIso
    } : t));

    return { success: true, message: 'Field check-in verified successfully.' };
  };

  const fieldCheckOut = (assignmentId: string): void => {
    const nowIso = new Date().toISOString();
    const activeTrip = tripSessions.find(t => t.assignmentId === assignmentId && t.status === 'Active');

    setFieldAssignments(prev => prev.map(a => a.id === assignmentId ? {
      ...a,
      status: 'Completed',
      updatedAt: nowIso
    } : a));

    trackingApiService.updateAssignment(assignmentId, { status: 'Completed' }).catch(() => { });

    // Request a final live GPS fix on Field Check-Out so the trip completion coordinate is fresh
    defaultLocationProvider.getCurrentPosition().then(pos => {
      if (activeTrip) {
        endTrip(activeTrip.id, pos.lat, pos.lng, 'Field Duty Check-Out');
      }
      setTripSessions(prev => prev.map(t => t.assignmentId === assignmentId ? {
        ...t,
        checkOutTime: nowIso,
        tripEndTime: t.tripEndTime || nowIso,
        endLat: pos.lat,
        endLng: pos.lng,
        endAddress: t.endAddress || 'Field Duty Check-Out',
        status: 'Completed',
        trackingStatus: 'Completed',
        updatedAt: nowIso
      } : t));
    }).catch(() => {
      const lastPt = activeTrip?.locationPoints[activeTrip.locationPoints.length - 1];
      const hasLastCoords =
        typeof lastPt?.latitude === 'number' &&
        typeof lastPt?.longitude === 'number' &&
        !(lastPt.latitude === 0 && lastPt.longitude === 0);
      const hasStartCoords =
        typeof activeTrip?.startLat === 'number' &&
        typeof activeTrip?.startLng === 'number' &&
        !(activeTrip.startLat === 0 && activeTrip.startLng === 0);
      const fallbackLat = hasLastCoords ? lastPt!.latitude : hasStartCoords ? activeTrip!.startLat : undefined;
      const fallbackLng = hasLastCoords ? lastPt!.longitude : hasStartCoords ? activeTrip!.startLng : undefined;
      if (activeTrip && fallbackLat !== undefined && fallbackLng !== undefined) {
        endTrip(activeTrip.id, fallbackLat, fallbackLng, 'Field Duty Check-Out');
      }
      setTripSessions(prev => prev.map(t => t.assignmentId === assignmentId ? normalizeTripSessionMetrics({
        ...t,
        checkOutTime: nowIso,
        tripEndTime: t.tripEndTime || nowIso,
        endLat: t.endLat ?? fallbackLat,
        endLng: t.endLng ?? fallbackLng,
        endAddress: t.endAddress || 'Field Duty Check-Out',
        status: 'Completed',
        trackingStatus: 'Completed',
        gpsStatus: 'GPS Off',
        updatedAt: nowIso
      }) : t));
    });
  };

  const [liveTrackingRuntimeState, setLiveTrackingRuntimeState] = useState<{
    status: 'inactive' | 'active' | 'paused_background' | 'gps_interrupted';
    tripId?: string;
    reason?: string;
    lastFixAt?: string;
    accuracyMeters?: number;
  }>({ status: 'inactive' });

  const adoptServerTrackingSession = (session: {
    id: string;
    employeeId: string;
    employeeName?: string;
    department?: string;
    startLat?: number;
    startLng?: number;
    startAddress?: string;
    tripStartTime?: string;
    attendanceRecordId?: string;
    totalKm?: number;
    status?: string;
    trackingStatus?: string;
    gpsStatus?: string;
    gpsQuality?: string;
  }) => {
    if (!session?.id) return;
    const nowIso = session.tripStartTime || new Date().toISOString();
    const matchedEmp = employees.find(
      e => e.employeeId === session.employeeId || e.id === session.employeeId
    );
    setTripSessions(prev => {
      const existingIdx = prev.findIndex(t => t.id === session.id);
      const nextTrip: FieldTripSession = normalizeTripSessionMetrics({
        ...(existingIdx >= 0 ? prev[existingIdx] : {}),
        id: session.id,
        assignmentId: (existingIdx >= 0 ? prev[existingIdx].assignmentId : '') || '',
        employeeId: session.employeeId,
        employeeName:
          session.employeeName ||
          (matchedEmp ? `${matchedEmp.firstName} ${matchedEmp.lastName}`.trim() : currentUser.name || 'Employee'),
        department: session.department || matchedEmp?.department || currentUser.department || 'Operations',
        dutyType: 'Permanent Field',
        customerSiteName: 'Regular Field Duty',
        isPermanentField: true,
        attendanceRecordId: session.attendanceRecordId,
        tripStartTime: nowIso,
        startLat: typeof session.startLat === 'number' ? session.startLat : (existingIdx >= 0 ? prev[existingIdx].startLat : 0),
        startLng: typeof session.startLng === 'number' ? session.startLng : (existingIdx >= 0 ? prev[existingIdx].startLng : 0),
        startAddress: session.startAddress || (existingIdx >= 0 ? prev[existingIdx].startAddress : 'Punch In Location'),
        totalKm: typeof session.totalKm === 'number' ? session.totalKm : (existingIdx >= 0 ? prev[existingIdx].totalKm : 0),
        status: (session.status as any) || 'Active',
        trackingStatus: (session.trackingStatus as any) || 'Travelling',
        gpsStatus: (session.gpsStatus as any) || 'GPS Active',
        gpsQuality: (session.gpsQuality as any) || 'Partial GPS Data',
        lastGpsUpdate: nowIso,
        locationPoints: existingIdx >= 0 ? prev[existingIdx].locationPoints : [],
        createdAt: existingIdx >= 0 ? prev[existingIdx].createdAt : nowIso,
        updatedAt: nowIso,
      } as FieldTripSession);

      if (existingIdx >= 0) {
        return prev.map((t, i) => (i === existingIdx ? nextTrip : t));
      }
      return [nextTrip, ...prev];
    });
  };

  const finalizeServerTrackingSession = (
    tripId: string,
    summary?: {
      endLat?: number;
      endLng?: number;
      endAddress?: string;
      totalKm?: number;
      gpsQuality?: string;
    }
  ) => {
    const nowIso = new Date().toISOString();
    setTripSessions(prev =>
      prev.map(t => {
        if (t.id !== tripId) return t;
        return normalizeTripSessionMetrics({
          ...t,
          status: 'Completed',
          trackingStatus: 'Completed',
          gpsStatus: 'GPS Off',
          tripEndTime: nowIso,
          checkOutTime: nowIso,
          endLat: summary?.endLat ?? t.endLat,
          endLng: summary?.endLng ?? t.endLng,
          endAddress: summary?.endAddress || t.endAddress,
          totalKm: typeof summary?.totalKm === 'number' ? summary.totalKm : t.totalKm,
          gpsQuality: (summary?.gpsQuality as any) || t.gpsQuality,
          updatedAt: nowIso,
        });
      })
    );
    setLiveTrackingRuntimeState({ status: 'inactive' });
  };

  // Global Active-Trip Foreground GPS Watcher & Offline Queue Sync
  // Keeps active trip tracking alive across midnight (12 AM - 5 AM) under the configured 05:00 AM Attendance Day Cycle
  // and stops automatically once the attendance day rolls at 05:00 AM or the session expires.
  const [trackingDayClockTick, setTrackingDayClockTick] = useState<number>(0);
  const hasAnyActiveTripSession = useMemo(
    () => tripSessions.some(t => t.status === 'Active'),
    [tripSessions]
  );
  useEffect(() => {
    if (!hasAnyActiveTripSession) return;
    const t = window.setInterval(() => setTrackingDayClockTick(prev => prev + 1), 60_000);
    return () => window.clearInterval(t);
  }, [hasAnyActiveTripSession]);

  const activeEmployeeTrip = useMemo(() => {
    const dayStartTime = attendanceConfig?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME;
    const tz = attendanceConfig?.attendanceTimezone || (companyInfo as any)?.timezone || 'Asia/Kolkata';
    const currentAttDay = resolveAttendanceDayWindow(getTrustedNow(), dayStartTime, tz).attendanceDate;
    const keys = [currentUser.employeeId, currentUser.id, currentUser.name]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase());
    return tripSessions.find(t => {
      if (t.status !== 'Active') return false;
      if (!t.tripStartTime) return false;
      const tripAttDay = resolveAttendanceDayWindow(new Date(t.tripStartTime), dayStartTime, tz).attendanceDate;
      if (tripAttDay !== currentAttDay) return false;
      const tKeys = [t.employeeId, t.employeeName].map(v => String(v || '').trim().toLowerCase());
      return tKeys.some(k => keys.includes(k));
    });
  }, [tripSessions, currentUser.employeeId, currentUser.id, currentUser.name, attendanceConfig?.attendanceDayStartTime, attendanceConfig?.attendanceTimezone, companyInfo, trackingDayClockTick]);

  useEffect(() => {
    if (!activeEmployeeTrip || activeEmployeeTrip.status !== 'Active') {
      setLiveTrackingRuntimeState({ status: 'inactive' });
      return;
    }
    const tripId = activeEmployeeTrip.id;
    const assignmentId = activeEmployeeTrip.assignmentId;
    const employeeId = activeEmployeeTrip.employeeId;
    let lastGapReportedAt = 0;
    let hiddenSinceMs: number | null = null;

    setLiveTrackingRuntimeState({
      status: typeof document !== 'undefined' && document.hidden ? 'paused_background' : 'active',
      tripId,
      reason:
        typeof document !== 'undefined' && document.hidden
          ? 'Browser tab is in background — foreground GPS collection paused.'
          : undefined,
      lastFixAt: activeEmployeeTrip.lastGpsUpdate,
    });

    const reportGapDebounced = (reason: string, cause?: string) => {
      const now = Date.now();
      if (now - lastGapReportedAt < 10_000) return;
      lastGapReportedAt = now;
      const lower = reason.toLowerCase();
      const inferredCause =
        cause ||
        (lower.includes('permission') || lower.includes('denied') || lower.includes('revoked')
          ? 'permission_denied'
          : lower.includes('timeout') || lower.includes('timed out')
            ? 'fix_timeout'
            : lower.includes('background')
              ? 'background_paused'
              : lower.includes('unavailable') || lower.includes('disabled')
                ? 'gps_disabled'
                : 'signal_interrupted');
      const eventId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `browser-gap-${tripId}-${now}`;
      trackingApiService
        .reportTrackingGap(tripId, reason, new Date(now).toISOString(), {
          trackingSource: 'browser_watch',
          cause: inferredCause,
          eventId,
        })
        .catch(() => { });
    };

    const watchId = defaultLocationProvider.watchPosition(
      pos => {
        const fixIso = new Date(pos.timestamp).toISOString();
        setLiveTrackingRuntimeState({
          status: 'active',
          tripId,
          lastFixAt: fixIso,
          accuracyMeters: Math.round(pos.accuracy || 0),
        });
        recordLocationPoint(tripId, {
          assignmentId,
          employeeId,
          recordedAt: fixIso,
          latitude: pos.lat,
          longitude: pos.lng,
          accuracy: pos.accuracy,
          speed: pos.speed,
          speedMps: pos.speedMps,
          heading: pos.heading,
          altitude: pos.altitude,
          batteryLevel: pos.batteryLevel,
          source: 'browser_watch'
        });
      },
      err => {
        const errMsg = err?.message || 'GPS signal interrupted or location permission revoked.';
        console.warn('[HRMSContext] Active trip GPS watch warning:', errMsg);
        setLiveTrackingRuntimeState({
          status: 'gps_interrupted',
          tripId,
          reason: errMsg,
        });
        reportGapDebounced(errMsg);
      },
      { activePollIntervalMs: 10000, lowBatteryPollIntervalMs: 20000, minMovementMeters: 10 }
    );

    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenSinceMs = Date.now();
        setLiveTrackingRuntimeState(prev => ({
          ...prev,
          status: 'paused_background',
          tripId,
          reason: 'Browser tab moved to background — foreground GPS collection paused until tab is reopened.',
        }));
      } else {
        const pausedMs = hiddenSinceMs ? Date.now() - hiddenSinceMs : 0;
        hiddenSinceMs = null;
        if (pausedMs >= 60_000) {
          reportGapDebounced(`Browser tab was inactive in background for ${Math.round(pausedMs / 60_000)} min`);
        }
        setLiveTrackingRuntimeState(prev => ({
          ...prev,
          status: 'active',
          tripId,
          reason: undefined,
        }));
      }
    };

    const handleOnlineSync = () => {
      const offlinePts = OfflineTrackingStorage.getOfflinePoints();
      if (offlinePts.length > 0) {
        const forThisTrip = offlinePts.filter(p => p.tripId === tripId);
        if (forThisTrip.length > 0) {
          trackingApiService.recordLocationPoints(forThisTrip).then(res => {
            if (res) {
              OfflineTrackingStorage.clearOfflinePoints(forThisTrip.map(p => p.id));
            }
          }).catch(() => { });
          forThisTrip.forEach(pt => recordLocationPoint(tripId, pt));
        }
      }
    };

    window.addEventListener('online', handleOnlineSync);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      defaultLocationProvider.clearWatch(watchId);
      window.removeEventListener('online', handleOnlineSync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeEmployeeTrip?.id, activeEmployeeTrip?.status]);

  const resolveTrackingAlert = (alertId: string) => {
    const now = new Date();
    setTrackingAlerts(prev => prev.map(alt => {
      if (alt.id !== alertId) return alt;
      const startMs = new Date(alt.issueStartTime).getTime();
      const durationMin = Math.max(0, Math.round((now.getTime() - startMs) / 60000));
      return {
        ...alt,
        status: 'Resolved',
        issueEndTime: now.toISOString(),
        durationMinutes: durationMin,
        resolvedReason: 'Manually resolved',
        updatedAt: now.toISOString()
      };
    }));
    trackingApiService.resolveAlert(alertId).then((serverAlert) => {
      if (serverAlert?.id) {
        isTier2SyncingRef.current = true;
        setTrackingAlerts(prev => prev.map(alt => (alt.id === serverAlert.id ? serverAlert : alt)));
        setTimeout(() => { isTier2SyncingRef.current = false; }, 0);
      }
    }).catch(() => { });
  };

  const getTodayFieldAssignment = (employeeId: string): FieldAssignment | undefined => {
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];
    return fieldAssignments.find(a => {
      if (!doesAssignmentBelongToEmployee(a, employeeId)) return false;
      if (a.status === 'Cancelled') return false;
      if (a.scheduleType === 'One Day') {
        return a.startDate === todayStr;
      } else if (a.scheduleType === 'Date Range') {
        return todayStr >= a.startDate && todayStr <= a.endDate;
      } else if (a.scheduleType === 'Weekly') {
        const startDayOfWeek = new Date(a.startDate).getDay();
        return now.getDay() === startDayOfWeek && todayStr >= a.startDate && todayStr <= a.endDate;
      }
      return todayStr >= a.startDate && todayStr <= a.endDate;
    });
  };

  const trackingRefreshInFlightRef = useRef<boolean>(false);

  const refreshTrackingData = useCallback(async () => {
    if (trackingRefreshInFlightRef.current) return;
    trackingRefreshInFlightRef.current = true;
    try {
      const [dbTrips, dbAssignments, dbAlerts] = await Promise.all([
        trackingApiService.getTrips().catch(() => null),
        trackingApiService.getAssignments().catch(() => null),
        trackingApiService.getAlerts().catch(() => null),
      ]);

      isTier2SyncingRef.current = true;
      if (Array.isArray(dbTrips)) {
        setTripSessions(prev => {
          const prevById = new Map(prev.map(p => [p.id, p]));
          const normalized = dbTrips.map(inc => {
            const existing = prevById.get(inc.id);
            // Preserve snapped visual segments if point count didn't change, while always taking authoritative server telemetry
            const mergedInc = existing?.segments?.length && (inc.locationPoints?.length || 0) === (existing.locationPoints?.length || 0)
              ? { ...inc, segments: existing.segments }
              : inc;
            return normalizeTripSessionMetrics(mergedInc);
          });
          return normalized;
        });
      }
      if (Array.isArray(dbAssignments) && dbAssignments.length > 0) {
        setFieldAssignments(dbAssignments);
      }
      if (Array.isArray(dbAlerts)) {
        setTrackingAlerts(dbAlerts);
      }
    } catch (err) {
      console.warn('[HRMSContext] refreshTrackingData warning:', err);
    } finally {
      setTimeout(() => {
        isTier2SyncingRef.current = false;
      }, 0);
      trackingRefreshInFlightRef.current = false;
    }
  }, []);

  const applyLiveTrackingEvent = useCallback((event: any) => {
    if (!event || typeof event !== 'object') return;
    const type = String(event.type || '').trim();

    if (type === 'location_update' && event.tripId) {
      let matchedTrip = false;
      isTier2SyncingRef.current = true;
      const targetTripId = String(event.tripId).trim().toLowerCase();
      setTripSessions(prev => prev.map(trip => {
        if (String(trip.id).trim().toLowerCase() !== targetTripId) return trip;
        matchedTrip = true;

        const incomingPoints: LocationPoint[] = Array.isArray(event.points) ? event.points : [];
        const existingMap = new Map<string, LocationPoint>();
        (trip.locationPoints || []).forEach(p => {
          const k = p.id || `${p.recordedAt}:${p.latitude},${p.longitude}`;
          existingMap.set(k, p);
        });
        incomingPoints.forEach((raw: any) => {
          if (!raw) return;
          const pt: LocationPoint = {
            id: raw.id || `${raw.recordedAt || Date.now()}:${raw.latitude},${raw.longitude}`,
            tripId: raw.tripId || event.tripId,
            assignmentId: raw.assignmentId || trip.assignmentId,
            employeeId: raw.employeeId || trip.employeeId,
            recordedAt: raw.recordedAt || new Date().toISOString(),
            latitude: Number(raw.latitude),
            longitude: Number(raw.longitude),
            accuracy: raw.accuracy !== undefined ? Number(raw.accuracy) : undefined,
            speed: raw.speed !== undefined ? Number(raw.speed) : undefined,
            heading: raw.heading !== undefined ? Number(raw.heading) : undefined,
            altitude: raw.altitude !== undefined ? Number(raw.altitude) : undefined,
            source: raw.source,
            syncedOffline: Boolean(raw.syncedOffline),
            isRejected: Boolean(raw.isRejected),
          };
          existingMap.set(pt.id, pt);
        });

        const sortedPoints = Array.from(existingMap.values()).sort(
          (a, b) => new Date(a.recordedAt || 0).getTime() - new Date(b.recordedAt || 0).getTime()
        );

        const nextConfirmedKm =
          typeof event.confirmedKm === 'number'
            ? event.confirmedKm
            : typeof event.totalKm === 'number'
              ? event.totalKm
              : trip.confirmedKm ?? trip.totalKm;

        const nextValidFixCount =
          typeof event.validFixCount === 'number'
            ? event.validFixCount
            : sortedPoints.filter(p => !p.isRejected).length;

        const nextDistancePending =
          typeof event.distancePending === 'boolean'
            ? event.distancePending
            : nextValidFixCount < 2;

        const latestFixAt =
          event.latestFixAt ||
          sortedPoints.filter(p => !p.isRejected).slice(-1)[0]?.recordedAt ||
          trip.lastGpsUpdate;

        return normalizeTripSessionMetrics({
          ...trip,
          locationPoints: sortedPoints,
          totalKm: nextConfirmedKm,
          confirmedKm: nextConfirmedKm,
          validFixCount: nextValidFixCount,
          acceptedPointsCount: nextValidFixCount,
          distancePending: nextDistancePending,
          latestFixAt,
          lastGpsUpdate: latestFixAt,
          latestLat: typeof event.latestLat === 'number' ? event.latestLat : trip.latestLat,
          latestLng: typeof event.latestLng === 'number' ? event.latestLng : trip.latestLng,
          latestAccuracyMeters:
            typeof event.latestAccuracyMeters === 'number'
              ? event.latestAccuracyMeters
              : trip.latestAccuracyMeters,
          isPunchInOnly: nextValidFixCount <= 1,
          isStale: false,
          gpsStatus: event.gpsStatus || trip.gpsStatus,
          trackingStatus: event.trackingStatus || trip.trackingStatus,
          updatedAt: new Date().toISOString(),
        });
      }));
      setTimeout(() => {
        isTier2SyncingRef.current = false;
      }, 0);

      if (!matchedTrip || (typeof event.resolvedAlertsCount === 'number' && event.resolvedAlertsCount > 0)) {
        void refreshTrackingData();
      }
      return;
    }

    if (type === 'tracking_gap' && event.alert?.id) {
      isTier2SyncingRef.current = true;
      setTrackingAlerts(prev => {
        const exists = prev.some(a => a.id === event.alert.id);
        return exists
          ? prev.map(a => (a.id === event.alert.id ? event.alert : a))
          : [event.alert, ...prev];
      });
      setTimeout(() => { isTier2SyncingRef.current = false; }, 0);
      void refreshTrackingData();
      return;
    }

    if (type === 'trip_started' || type === 'trip_ended' || type === 'tracking_gap' || type === 'alert_resolved') {
      void refreshTrackingData();
    }
  }, [refreshTrackingData]);


  // ============================================================================
  // MASTER CLOUD SYNCHRONIZATION ENGINE (TIERED + DIFF-GUARDED)
  // Tier 1 loads essential Dashboard & Core data fast (<400 KB instead of 12.6 MB).
  // Tier 2 loads secondary modules & static heavy settings lazily without blocking UI.
  // ============================================================================
  const HEAVY_DEFERRED_SETTING_KEYS = [
    'company_info',
    'company_info_company-b',
    'payroll_records_data',
    'candidates_data',
    'field_assignments_data',
    'trip_sessions_data',
    'tracking_alerts_data',
  ] as const;

  const getRecentAttendanceSinceDate = (daysBack = 45): string => {
    const now = new Date();
    const byDays = new Date(now.getTime());
    byDays.setDate(byDays.getDate() - daysBack);
    // Always include the full previous calendar month (starting on day 1) so days 1–5 of the
    // previous month are never cut off on initial load after mid-month.
    const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const d = prevMonthStart.getTime() < byDays.getTime() ? prevMonthStart : byDays;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const computeLightweightFingerprint = (value: unknown): string => {
    try {
      if (Array.isArray(value) && value.length > 80) {
        // Fast O(N) structural digest for large arrays (avoids megabyte JSON.stringify pauses on main thread)
        let hash = value.length;
        const parts: string[] = [String(value.length)];
        for (let i = 0; i < value.length; i++) {
          const item = value[i] as any;
          if (!item || typeof item !== 'object') {
            parts.push(String(item));
            continue;
          }
          const sig = `${item.id ?? item.employeeId ?? i}|${item.status ?? item.overallStatus ?? ''}|${item.updated_at ?? item.updatedAt ?? item.rowVersion ?? ''}|${item.checkIn ?? item.check_in ?? ''}|${item.checkOut ?? item.check_out ?? ''}|${item.workingHours ?? item.working_hours ?? ''}|${item.netSalary ?? item.net_salary ?? ''}|${item.read ?? ''}|${Array.isArray(item.dailyReports) ? item.dailyReports.length : ''}|${Array.isArray(item.comments) ? item.comments.length : ''}`;
          for (let j = 0; j < sig.length; j++) {
            hash = ((hash << 5) - hash + sig.charCodeAt(j)) | 0;
          }
          if (i < 3 || i >= value.length - 3) {
            parts.push(sig);
          }
        }
        parts.push(String(hash));
        return parts.join('#');
      }
      return JSON.stringify(value);
    } catch {
      return String(Date.now());
    }
  };

  const isUserActivelyEditingForm = (): boolean => {
    if (typeof document === 'undefined') return false;
    if (document.hidden) return true;
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl) {
      const tag = activeEl.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl.isContentEditable) {
        return true;
      }
    }
    if (document.querySelector('[role="dialog"], .modal-overlay, .modal-backdrop, .employee-profile-overlay')) {
      return true;
    }
    return false;
  };

  const syncAllModulesFromDatabase = async (isInitial = false) => {
    // Never fire cloud sync requests when unauthenticated (eliminates wasted LoginPage fetches & double sync)
    if (!authService.getToken()) {
      setIsInitialDataLoading(false);
      return;
    }
    if (isSyncingFromCloud.current) {
      pendingCloudSyncRef.current = true;
      return;
    }
    const hasSliceChanged = (sliceKey: string, nextValue: unknown): boolean => {
      if (isInitial) {
        lastSyncFingerprintRef.current[sliceKey] = computeLightweightFingerprint(nextValue);
        return true;
      }
      const nextFp = computeLightweightFingerprint(nextValue);
      if (lastSyncFingerprintRef.current[sliceKey] === nextFp) {
        return false;
      }
      lastSyncFingerprintRef.current[sliceKey] = nextFp;
      return true;
    };

    try {
      isSyncingFromCloud.current = true;

      const attendanceOptions = fullAttendanceLoadedRef.current
        ? undefined
        : { sinceDate: getRecentAttendanceSinceDate(45) };

      // Strictly authoritative authenticated Employee Directory fetch (zero direct PostgREST fallback;
      // preserves last-known employees and surfaces retryable error banner if API is unreachable)
      const fetchAuthoritativeEmployees = async (): Promise<{ ok: boolean; rows: any[]; error?: string }> => {
        if (!authService.getToken() && !authService.getRefreshToken()) {
          return { ok: false, rows: [], error: 'Authentication required to load employees.' };
        }
        try {
          const res = await authService.authFetch(`${API_BASE_URL}/employees?includeInactive=true`);
          if (res.ok) {
            const body = await res.json().catch(() => null);
            if (body && body.success === true && Array.isArray(body.data)) {
              return { ok: true, rows: body.data };
            }
            return { ok: false, rows: [], error: 'Invalid response received from employee API.' };
          }
          if (res.status === 401 || res.status === 403) {
            return {
              ok: false,
              rows: [],
              error: res.status === 401 ? 'Session expired. Please sign in again.' : 'Access denied while loading employees.',
            };
          }
          const errBody = await res.json().catch(() => ({}));
          return {
            ok: false,
            rows: [],
            error: errBody?.error?.message || errBody?.message || `Unable to load employees (HTTP ${res.status}).`,
          };
        } catch (err: any) {
          return { ok: false, rows: [], error: err?.message || 'Unable to reach the employee API right now.' };
        }
      };

      const shouldToggleEmpLoading = isInitial || employees.length === 0;
      if (shouldToggleEmpLoading) {
        setIsEmployeesLoading(true);
      }
      const shouldFetchLoansInTier1 = Date.now() - lastLoanRecordMutationAtRef.current >= 12000;
      const loanFetchPromise: Promise<{ ok: true; data: any } | { ok: false; err: any } | null> = shouldFetchLoansInTier1
        ? fetchAdvanceSalaryData({ companyId: activeCompanyId })
            .then((data) => ({ ok: true as const, data }))
            .catch((err) => ({ ok: false as const, err }))
        : Promise.resolve(null);

      // TIER 1: Essential Dashboard & Core Modules fetched concurrently (fast, lightweight)
      const [
        employeeFetchResult,
        rawTasks,
        rawAttendance,
        rawLeaves,
        rawShifts,
        rawExpenses,
        coreSettings,
        cloudDepts,
        settingsMeta,
        loanFetchOutcome
      ] = await Promise.all([
        fetchAuthoritativeEmployees(),
        supabaseDirect.getTasks().catch(() => []),
        supabaseDirect.getAttendanceRecords(attendanceOptions).catch(() => []),
        supabaseDirect.getLeaveRequests().catch(() => []),
        supabaseDirect.getShifts(currentUser.company_id || currentUser.companyId || 'company-a').catch(() => []),
        fetchExpenseClaims().catch(() => supabaseDirect.getExpenses({ includeReceipts: false }).catch(() => [])),
        supabaseDirect.getCoreCompanySettings().catch(() => ({})),
        supabaseDirect.getDepartments().catch(() => []),
        supabaseDirect.getCompanySettingsMetadata().catch(() => ({})),
        loanFetchPromise
      ]);
      if (shouldToggleEmpLoading) {
        setIsEmployeesLoading(false);
      }
      const rawEmployees = employeeFetchResult.rows;

      // Merge previously cached heavy static settings (company_info, employee_profiles_data, etc.)
      // so Tier 1 stays <100 KB while preserving full profile/company details in memory.
      const settings: Record<string, any> = {
        ...heavySettingsCacheRef.current,
        ...(coreSettings || {}),
      };

      // Helper to build mapped employees strictly prioritizing authoritative public.employees columns & profile_data
      const mapEmployeesWithExtensions = (empRows: any[], deptRows: any[]): Employee[] => {
        const currentDepts = Array.isArray(deptRows) && deptRows.length > 0 ? deptRows : departments;
        const mapped = empRows.map(e => {
          const rawProfileData = typeof e.profile_data === 'object' && e.profile_data !== null ? { ...e.profile_data } : {};
          delete rawProfileData.password;
          delete rawProfileData.portalPassword;
          delete rawProfileData.portal_password;
          delete rawProfileData.plainPassword;
          delete rawProfileData.passwordHash;

          const mergedRaw = {
            ...rawProfileData,
            ...e,
            row_version: e.row_version ?? e.rowVersion ?? rawProfileData.rowVersion ?? 1,
            rowVersion: e.row_version ?? e.rowVersion ?? rawProfileData.rowVersion ?? 1,
            work_shift: e.work_shift || e.workShift || rawProfileData.workShift,
            workShift: e.work_shift || e.workShift || rawProfileData.workShift,
            profile_data: rawProfileData,
          };
          const base = mapEmployeeFromDb(mergedRaw, currentDepts);
          const resolvedAccountStatus: 'ACTIVE' | 'DEACTIVATED' | 'DISABLED' =
            (e.account_status as any) || (e.accountStatus as any) || base.accountStatus || 'ACTIVE';
          const resolvedStatus: Employee['status'] =
            resolvedAccountStatus === 'DEACTIVATED' || resolvedAccountStatus === 'DISABLED'
              ? (e.status === 'Terminated' || rawProfileData.status === 'Terminated' ? 'Terminated' : 'Inactive')
              : (e.status || base.status || rawProfileData.status || 'Active');
          const resolvedMustChange = Boolean(e.must_change_password ?? e.mustChangePassword ?? base.mustChangePassword ?? false);
          const cleanEmp: Employee = {
            ...base,
            id: base.id,
            employeeId: base.employeeId,
            accountStatus: resolvedAccountStatus,
            status: resolvedStatus,
            department: (base.department && base.department !== 'General') ? base.department : (rawProfileData.department || base.department || 'General'),
            mustChangePassword: resolvedMustChange,
          };
          delete (cleanEmp as any).password;
          delete (cleanEmp as any).portalPassword;
          return cleanEmp;
        });

        const empByIdOrCode = new Map<string, Employee>();
        for (const emp of mapped) {
          if (emp.id) empByIdOrCode.set(emp.id.toLowerCase(), emp);
          if (emp.employeeId) empByIdOrCode.set(emp.employeeId.toLowerCase(), emp);
        }
        for (const emp of mapped) {
          if (!emp.reportingManagerName && emp.reportingManagerId) {
            const mgr = empByIdOrCode.get(String(emp.reportingManagerId).trim().toLowerCase());
            if (mgr) {
              emp.reportingManagerName = `${mgr.firstName} ${mgr.lastName}`.trim();
            }
          }
        }
        return mapped;
      };

      // 1. Synchronize Employees from authoritative PostgreSQL backend API FIRST
      // (works even when legacy /rest/v1/ PostgREST is disabled; NEVER wipes existing employees on fetch failure)
      let mappedEmployees: Employee[] = [];
      if (!employeeFetchResult.ok) {
        setEmployeesError(employeeFetchResult.error || 'Failed to load employees from the database. Showing last known data.');
      } else {
        setEmployeesError(null);
        if (Array.isArray(rawEmployees) && rawEmployees.length > 0) {
          mappedEmployees = mapEmployeesWithExtensions(rawEmployees, cloudDepts);
          if (hasSliceChanged('employees', mappedEmployees)) {
            setEmployees(mappedEmployees);
          }
        } else if (Array.isArray(rawEmployees) && rawEmployees.length === 0 && employees.length === 0) {
          if (hasSliceChanged('employees', [])) {
            setEmployees([]);
          }
        }
      }

      // If PostgREST / legacy tables are offline (e.g. local Vite dev), still hydrate Express-backed
      // expenses, notifications, and tracking slices without discarding authoritative employees above.
      if (!supabaseDirect.isRestAvailable()) {
        if (Array.isArray(rawExpenses) && rawExpenses.length > 0 && hasSliceChanged('expenses', rawExpenses)) {
          setExpenses(rawExpenses as any);
        }
        notificationService.getNotifications({ limit: 50 }).then((notifRes) => {
          if (notifRes && Array.isArray(notifRes.data) && notifRes.data.length > 0) {
            setSharedNotifications(prev => {
              const byId = new Map(prev.map(n => [n.id, n]));
              notifRes.data.forEach(n => byId.set(n.id, n));
              return Array.from(byId.values()).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
            });
          }
        }).catch(() => { });
        Promise.all([
          trackingApiService.getAssignments().catch(() => []),
          trackingApiService.getTrips().catch(() => []),
        ]).then(([apiAssignments, apiTrips]) => {
          if (Array.isArray(apiAssignments) && apiAssignments.length > 0) {
            setFieldAssignments(apiAssignments);
          }
          if (Array.isArray(apiTrips) && apiTrips.length > 0) {
            setTripSessions(apiTrips);
          }
        }).catch(() => { });
        setIsInitialDataLoading(false);
        return;
      }

      // 2. Synchronize Enterprise Tasks (diff-guarded)
      if (Array.isArray(rawTasks) && rawTasks.length > 0) {
        const sanitized = rawTasks.map(sanitizeSelfAssignedTask);
        if (hasSliceChanged('enhancedTasks', sanitized)) {
          setEnhancedTasks(sanitized);
          try {
            localStorage.setItem('vrm_hrms_enhanced_tasks', JSON.stringify(sanitized));
          } catch (e) { }
        }
      } else if (hasSliceChanged('enhancedTasks', [])) {
        setEnhancedTasks([]);
        try { localStorage.removeItem('vrm_hrms_enhanced_tasks'); } catch (e) { }
      }

      // 3. Synchronize Shifts (diff-guarded)
      if (Array.isArray(rawShifts) && rawShifts.length > 0) {
        const todayIso = getTodayKolkata();
        const mappedShifts = rawShifts.map((s: any) => {
          const activeAssignments = (s.assignments || []).map((assignment: any) => ({
            id: assignment.id,
            shiftId: assignment.shift_id || assignment.shiftId || s.id,
            employeeId: assignment.employee?.employee_id || assignment.employee_id || assignment.employeeId,
            effectiveFrom: assignment.effective_from || assignment.effectiveFrom || '',
            effectiveTo: assignment.effective_to || assignment.effectiveTo || null,
            status: assignment.status || 'ACTIVE',
            assignedById: assignment.assigned_by_id || '',
            createdAt: assignment.created_at || '',
            updatedAt: assignment.updated_at || ''
          })).filter((assignment: any) => {
            if (!assignment.employeeId) return false;
            const effFrom = assignment.effectiveFrom ? String(assignment.effectiveFrom).slice(0, 10) : '';
            const effTo = assignment.effectiveTo ? String(assignment.effectiveTo).slice(0, 10) : '';
            if (effFrom && effFrom > todayIso) return false;
            if (effTo && effTo < todayIso) return false;
            return true;
          });
          return {
            id: s.id,
            shiftName: s.shift_name,
            startTime: (s.start_time || '').slice(0, 5) || '09:00',
            endTime: (s.end_time || '').slice(0, 5) || '18:00',
            breakDurationMins: s.break_duration_mins ?? 60,
            workingHours: s.working_hours ?? 8,
            gracePeriodMins: s.grace_period_mins ?? 15,
            color: s.color || '#0E7490',
            assignments: activeAssignments,
            assignedEmployeeCount: activeAssignments.length
          };
        });
        if (hasSliceChanged('shifts', mappedShifts)) {
          setShifts(mappedShifts);
        }
      } else if (Array.isArray(settings?.shifts_data)) {
        const filteredShifts = settings.shifts_data.filter((s: Shift) => s && s.id !== 'SH-01' && s.id !== 'SH-02' && s.id !== 'SH-03');
        if (hasSliceChanged('shifts', filteredShifts)) {
          setShifts(filteredShifts);
        }
      } else if (hasSliceChanged('shifts', [])) {
        setShifts([]);
      }

      // 4. Synchronize Leaves (diff-guarded)
      const empPool = mappedEmployees.length > 0 ? mappedEmployees : employees;
      let hydratedLeaves: LeaveRequest[] = [];
      if (Array.isArray(rawLeaves) && rawLeaves.length > 0) {
        const cachedLeavesMap = new Map<string, LeaveRequest>();
        try {
          const cachedSaved = localStorage.getItem('vrm_hrms_leave_requests_persistent');
          if (cachedSaved) {
            const parsed = JSON.parse(cachedSaved);
            if (Array.isArray(parsed)) {
              parsed.forEach((l: LeaveRequest) => { if (l?.id) cachedLeavesMap.set(l.id, l); });
            }
          }
          if (Array.isArray(settings.leave_requests_data)) {
            settings.leave_requests_data.forEach((l: LeaveRequest) => { if (l?.id) cachedLeavesMap.set(l.id, l); });
          }
        } catch { }

        const activeSandwichRules = (Array.isArray(settings.sandwich_policies_data) && settings.sandwich_policies_data.length > 0)
          ? settings.sandwich_policies_data
          : sandwichPolicies;

        const mappedLeaves = rawLeaves.map((l: any) => {
          const emp = empPool.find(e => e.id === l.employee_id || e.employeeId === l.employee?.employee_id || e.employeeId === l.employee_id) || empPool[0] || ({
            id: l.employee_id,
            employeeId: l.employee?.employee_id || l.employee_id,
            firstName: l.employee?.first_name || 'Staff',
            lastName: l.employee?.last_name || '',
            department: 'General',
            designation: 'Staff',
            workLocation: 'Plant HQ',
            shiftDetails: { weeklyOff: 'Sunday' }
          } as any);

          const fullName = l.employee ? `${l.employee.first_name || ''} ${l.employee.last_name || ''}`.trim() : (emp ? `${emp.firstName} ${emp.lastName}` : 'Staff');
          const cached = cachedLeavesMap.get(l.id);
          const normStart = normalizeToYYYYMMDD(l.start_date) || l.start_date;
          const normEnd = normalizeToYYYYMMDD(l.end_date) || l.end_date;
          const isWfh = l.leave_type === 'Work From Home' ||
            (l.leave_type && l.leave_type.toLowerCase().includes('work from home')) ||
            (l.leave_type && l.leave_type.toLowerCase() === 'wfh');

          const effectiveSandwichCalc: SandwichCalculationResult | undefined = isWfh ? undefined : (cached?.sandwichDetails || calculateSandwichLeave({
            employee: emp,
            leaveType: l.leave_type || 'Casual Leave',
            startDate: normStart,
            endDate: normEnd,
            policies: activeSandwichRules,
            holidays: holidayPolicies,
            existingLeaves: rawLeaves.filter((r: any) => r.id !== l.id).map(r => ({ ...r, employeeId: r.employee_id, startDate: normalizeToYYYYMMDD(r.start_date) || r.start_date, endDate: normalizeToYYYYMMDD(r.end_date) || r.end_date })),
            weeklyOffSchedule: emp?.shiftDetails?.weeklyOff,
            weeklySchedules: Array.isArray(settings.weekly_schedules_data) ? settings.weekly_schedules_data : weeklySchedules
          }));

          const sandwichDays = isWfh ? 0 : (cached?.sandwichDays ?? effectiveSandwichCalc?.sandwichDays ?? 0);
          const isSandwichApplied = isWfh ? false : (cached?.isSandwichApplied ?? effectiveSandwichCalc?.isSandwichApplied ?? false);
          const isExplicitUnpaid = !isLeaveTypePaid(l.leave_type || '');
          const finalDays = isWfh
            ? (Number(l.days_count) || 1)
            : (effectiveSandwichCalc?.totalDays ?? (Number(l.days_count) || 1));

          const mappedLeave: LeaveRequest = {
            id: l.id,
            employeeId: l.employee?.employee_id || emp?.employeeId || l.employee_id,
            employeeName: fullName || 'Staff',
            department: emp?.department || 'General',
            leaveType: (cached?.leaveType && cached.leaveType.trim()) ? cached.leaveType : (l.leave_type || 'Casual Leave'),
            startDate: normStart,
            endDate: normEnd,
            daysCount: finalDays,
            reason: l.reason || '',
            status: l.status || 'Pending',
            appliedDate: l.applied_date || l.created_at?.split('T')[0] || new Date().toISOString().split('T')[0],
            approvedBy: typeof l.approved_by === 'string' && l.approved_by.trim() ? l.approved_by.trim() : undefined,
            approvedAt: l.approved_at || (l.status !== 'Pending' ? (l.updated_at || l.created_at) : undefined),
            comment: l.comment,
            sandwichDetails: effectiveSandwichCalc,
            isSandwichApplied,
            sandwichDays,
            unpaidSandwichDays: effectiveSandwichCalc?.breakdown?.filter(b => b.isSandwich && !b.isPaid).length || 0,
            paidDaysCount: isWfh ? finalDays : (cached?.paidDaysCount !== undefined ? cached.paidDaysCount : (isExplicitUnpaid ? 0 : (effectiveSandwichCalc?.paidDays ?? finalDays))),
            unpaidDaysCount: isWfh ? 0 : (cached?.unpaidDaysCount !== undefined ? cached.unpaidDaysCount : (isExplicitUnpaid ? finalDays : (effectiveSandwichCalc?.unpaidDays ?? 0))),
            hrOverride: cached?.hrOverride
          };
          return mappedLeave;
        });
        const seenLeaveIds = new Set(mappedLeaves.map(l => String(l.id)));
        const extraCachedLeaves = (Array.isArray(settings.leave_requests_data) ? settings.leave_requests_data : []).filter(
          (cl: any) => cl && cl.id && !seenLeaveIds.has(String(cl.id))
        );
        hydratedLeaves = [...mappedLeaves, ...extraCachedLeaves];
        if (hasSliceChanged('leaveRequests', hydratedLeaves)) {
          setLeaveRequests(hydratedLeaves);
          try { localStorage.setItem('vrm_hrms_leave_requests_persistent', JSON.stringify(hydratedLeaves)); } catch { }
        }
      } else if (Array.isArray(settings.leave_requests_data) && settings.leave_requests_data.length > 0) {
        hydratedLeaves = settings.leave_requests_data;
        if (hasSliceChanged('leaveRequests', hydratedLeaves)) {
          setLeaveRequests(hydratedLeaves);
        }
      } else if (hasSliceChanged('leaveRequests', [])) {
        setLeaveRequests([]);
        try { localStorage.removeItem('vrm_hrms_leave_requests_persistent'); } catch { }
      }

      // 5. Synchronize Attendance (O(A) indexed mapping; preserves older loaded months if date-scoped)
      if (Array.isArray(rawAttendance) && rawAttendance.length > 0) {
        const mappedAttendance = mapRawAttendanceRows(rawAttendance, empPool, hydratedLeaves);
        if (hasSliceChanged('attendance', mappedAttendance)) {
          mergeMappedAttendanceIntoState(mappedAttendance, attendanceOptions?.sinceDate);
        }
      } else if (isInitial) {
        setAttendanceRecords(prev => {
          const nowMs = Date.now();
          const RECENT_TTL_MS = 10 * 60 * 1000;
          const preserved: AttendanceRecord[] = [];
          const seen = new Set<string>();
          recentServerPunchesRef.current.forEach(entry => {
            if ((nowMs - entry.committedAt) < RECENT_TTL_MS) {
              const k = entry.record.id || `${entry.record.employeeId}_${entry.record.shiftDate || entry.record.date}`;
              if (!seen.has(k)) {
                seen.add(k);
                preserved.push(entry.record);
              }
            }
          });
          return preserved.length > 0 ? preserved : (prev.length > 0 ? prev : []);
        });
      }

      // 6. Synchronize Lightweight Expenses (no 5MB base64 blobs — fetched lazily when viewing receipt)
      const expenseKey = (exp: Expense) => [
        exp.employeeId,
        exp.category,
        exp.amount,
        exp.date,
        exp.description || '',
        exp.status || 'Pending Manager'
      ].join('|').toLowerCase();

      if (Array.isArray(rawExpenses) && rawExpenses.length > 0) {
        const mappedExpenses: Expense[] = rawExpenses.map((exp: any) => ({
          id: exp.id,
          employeeId: exp.employeeId || exp.employee?.employee_id || exp.employee_id,
          employeeName: exp.employeeName || (exp.employee ? `${exp.employee.first_name || ''} ${exp.employee.last_name || ''}`.trim() : 'Staff'),
          department: exp.department || exp.employee?.department_id || 'General',
          category: exp.category || 'Travel',
          amount: Math.min(100000, Math.max(0, Number(exp.amount) || 0)),
          date: exp.date,
          description: exp.description || '',
          receiptUrl: exp.receiptUrl || exp.receipt_url || '',
          hasReceipt: Boolean(exp.hasReceipt ?? exp.has_receipt ?? exp.receiptUrl ?? exp.receipt_url),
          status: exp.status || 'Pending Manager',
          approvedBy: exp.approvedBy || exp.approved_by_name,
          approvedAt: exp.approvedAt || exp.approved_at,
          reimbursedBy: exp.reimbursedBy || exp.disbursed_by_name,
          reimbursedDate: exp.reimbursedDate || exp.disbursed_at?.slice?.(0, 10),
          paymentMode: exp.paymentMode || exp.payment_mode,
          transactionRef: exp.transactionRef || exp.transaction_ref,
          paymentProofUrl: exp.paymentProofPath || exp.payment_proof_path || exp.paymentProofUrl,
          hasPaymentProof: Boolean(exp.hasPaymentProof ?? exp.has_payment_proof ?? exp.paymentProofPath ?? exp.payment_proof_path ?? exp.paymentProofUrl),
          paymentRemarks: exp.disbursementRemarks || exp.disbursement_remarks || exp.paymentRemarks,
          disbursedAmount: exp.disbursedAmount || exp.disbursed_amount,
        }));
        if (hasSliceChanged('expenses', mappedExpenses)) {
          setExpenses(prev => {
            const cloudIds = new Set(mappedExpenses.map((exp: Expense) => exp.id));
            const cloudKeys = new Set(mappedExpenses.map((exp: Expense) => expenseKey(exp)));
            const localOnlyExpenses = prev.filter((exp: Expense) => (
              String(exp.id).startsWith('EXP-') &&
              !cloudIds.has(exp.id) &&
              !cloudKeys.has(expenseKey(exp))
            ));
            return [...localOnlyExpenses, ...mappedExpenses];
          });
        }
      } else if (isInitial && hasSliceChanged('expenses', [])) {
        setExpenses([]);
      }

      // 7. Synchronize Core Settings (fast, ~45 KB total)
      if (settings) {
        const hasSetting = (key: string) => Object.prototype.hasOwnProperty.call(settings, key);

        const cloudOrg = settings.org_structure;
        if (hasSetting('org_structure') && cloudOrg && typeof cloudOrg === 'object') {
          const deptNames = dedupeStringList(cloudOrg.departments).filter(n => n.trim().toLowerCase() !== 'general');
          const mergedOrg: OrganizationStructure = {
            departments: deptNames,
            designations: dedupeStringList(cloudOrg.designations),
            employmentTypes: dedupeStringList(cloudOrg.employmentTypes),
            workLocations: dedupeStringList(cloudOrg.workLocations),
            reportingManagers: Array.isArray(cloudOrg.reportingManagers) ? cloudOrg.reportingManagers : [],
            teams: Array.isArray(cloudOrg.teams) ? cloudOrg.teams : []
          };
          if (hasSliceChanged('org_structure', mergedOrg)) {
            setOrgStructure(mergedOrg);
            setDepartments(mergedOrg.departments.map(name => {
              const liveMatch = Array.isArray(cloudDepts) ? cloudDepts.find((cd: any) => cd.name?.toLowerCase() === name.toLowerCase()) : null;
              return {
                id: liveMatch?.id || `dept-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
                name,
                code: liveMatch?.code || name.substring(0, 4).toUpperCase(),
                headName: 'Unassigned',
                headId: liveMatch?.head_id || '',
                employeeCount: 0,
                budget: liveMatch?.budget || 0
              };
            }));
          }
        } else if (Array.isArray(cloudDepts) && cloudDepts.length > 0) {
          const loadedNames = dedupeStringList(cloudDepts.map(d => d.name)).filter(n => n.trim().toLowerCase() !== 'general');
          if (hasSliceChanged('cloudDepts', loadedNames)) {
            setOrgStructure(prev => ({ ...prev, departments: loadedNames }));
            setDepartments(loadedNames.map(name => {
              const match = cloudDepts.find((d: any) => d.name.toLowerCase() === name.toLowerCase());
              return {
                id: match?.id || `dept-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
                name,
                code: match?.code || name.substring(0, 4).toUpperCase(),
                headName: 'Unassigned',
                headId: match?.head_id || '',
                employeeCount: 0,
                budget: match?.budget || 0
              };
            }));
          }
        }

        if (hasSetting('company_branches') && Array.isArray(settings.company_branches) && hasSliceChanged('company_branches', settings.company_branches)) {
          setCompanyBranches(settings.company_branches);
        }

        const vpsShiftRequests = Array.isArray(settings[SHIFT_REQUESTS_KEY]) ? settings[SHIFT_REQUESTS_KEY] as ShiftRequest[] : [];
        if (hasSliceChanged('shift_requests', vpsShiftRequests)) {
          if (vpsShiftRequests.length > 0) {
            setShiftRequests(vpsShiftRequests);
            try { localStorage.setItem('vrm_hrms_shift_requests_persistent', JSON.stringify(vpsShiftRequests)); } catch { }
            applyApprovedShiftsToEmployees(vpsShiftRequests);
          } else {
            setShiftRequests([]);
            try { localStorage.removeItem('vrm_hrms_shift_requests_persistent'); } catch { }
          }
        }

        if (Array.isArray(settings.shared_notifications_data) && hasSliceChanged('shared_notifications', settings.shared_notifications_data)) {
          const cloudNotes = (settings.shared_notifications_data as NotificationItem[]).map(n => ({
            ...n,
            title: (n.title || '').replace(/⚠️\s*/g, '').trim(),
            message: (n.message || '').replace(/⚠️\s*/g, '').trim()
          }));
          // Prime backlog immediately so existing notifications never replay as toasts
          notificationToastManager.primeBacklog(cloudNotes);
          setSharedNotifications(prev => {
            const cloudIds = new Set(cloudNotes.map(n => n.id));
            const recentCutoff = Date.now() - 2 * 60 * 1000;
            const localOnly = prev.filter(n => !cloudIds.has(n.id) && n.createdAt && new Date(n.createdAt).getTime() >= recentCutoff);
            const localMap = new Map(prev.map(n => [n.id, n]));
            const merged = cloudNotes.map(n => {
              const local = localMap.get(n.id);
              return local
                ? { ...n, readBy: Array.from(new Set([...(n.readBy || []), ...(local.readBy || [])])) }
                : n;
            });
            return [...localOnly, ...merged];
          });
        }

        // Live PostgreSQL notifications background synchronization
        notificationService.getNotifications().then(backendRes => {
          if (backendRes?.data && backendRes.data.length > 0) {
            notificationToastManager.primeBacklog(backendRes.data);
            setSharedNotifications(prev => {
              const existingIds = new Set(prev.map(n => n.id));
              const newFromDb = backendRes.data.filter(n => !existingIds.has(n.id));
              if (newFromDb.length === 0) return prev;
              return [...newFromDb, ...prev];
            });
          }
        }).catch(() => { });

        if (Array.isArray(settings.holiday_policies_data) && hasSliceChanged('holiday_policies', settings.holiday_policies_data)) {
          setHolidayPolicies(settings.holiday_policies_data);
        }
        if (hasSetting('weekly_schedules_data') && Array.isArray(settings.weekly_schedules_data) && hasSliceChanged('weekly_schedules', settings.weekly_schedules_data)) {
          setWeeklySchedules(settings.weekly_schedules_data);
        }
        if (hasSetting('attendance_config_data') && settings.attendance_config_data && typeof settings.attendance_config_data === 'object' && hasSliceChanged('attendance_config', settings.attendance_config_data)) {
          setAttendanceConfig(prev => ({ ...prev, ...settings.attendance_config_data }));
        }

        if (hasSetting('overtime_policy_data') && settings.overtime_policy_data && typeof settings.overtime_policy_data === 'object') {
          const rawOtPol = settings.overtime_policy_data;
          const isLegacyV1 = Number(rawOtPol.version || 1) < 2;
          const resolvedPaidHrs = Number(rawOtPol.defaultDailyPaidHours) || 9;
          const resolvedRateCalcHrs =
            rawOtPol.rateCalculationHoursPerDay !== undefined &&
            rawOtPol.rateCalculationHoursPerDay !== null &&
            Number(rawOtPol.rateCalculationHoursPerDay) > 0
              ? Number(rawOtPol.rateCalculationHoursPerDay)
              : undefined;
          const preservedEligAfterMins =
            rawOtPol.otEligibleAfterMinutes !== undefined && rawOtPol.otEligibleAfterMinutes !== null
              ? Number(rawOtPol.otEligibleAfterMinutes)
              : Math.round(resolvedPaidHrs * 60);
          const preservedRound30 = Boolean(rawOtPol.roundOtToNearest30Mins);
          const upgradedOtPol: OvertimePolicy = isLegacyV1
            ? {
              ...INITIAL_OVERTIME_POLICY,
              ...rawOtPol,
              wageBase: rawOtPol.wageBase && rawOtPol.wageBase !== 'FIXED_HOURLY' ? rawOtPol.wageBase : 'GROSS',
              divisorMode: rawOtPol.divisorMode && rawOtPol.divisorMode !== 'COMPANY_DIVISOR' ? rawOtPol.divisorMode : 'CALENDAR_DAYS',
              rateMethod: 'Daily Salary Based',
              fixedRatePerHour: 0,
              defaultDailyPaidHours: resolvedPaidHrs,
              ...(resolvedRateCalcHrs !== undefined ? { rateCalculationHoursPerDay: resolvedRateCalcHrs } : {}),
              otEligibleAfterMinutes: preservedEligAfterMins,
              roundOtToNearest30Mins: preservedRound30,
              defaultMultiplier: rawOtPol.defaultMultiplier || '2x Salary',
              version: 2,
            }
            : {
              ...INITIAL_OVERTIME_POLICY,
              ...rawOtPol,
              defaultDailyPaidHours: resolvedPaidHrs,
              ...(resolvedRateCalcHrs !== undefined ? { rateCalculationHoursPerDay: resolvedRateCalcHrs } : {}),
              otEligibleAfterMinutes: preservedEligAfterMins,
              roundOtToNearest30Mins: preservedRound30,
            };
          if (hasSliceChanged('overtime_policy', upgradedOtPol)) {
            setOvertimePolicy(upgradedOtPol);
            try { localStorage.setItem('vrm_hrms_overtime_policy_persistent', JSON.stringify(upgradedOtPol)); } catch { }
            if (isLegacyV1) {
              supabaseDirect.saveCompanySetting('overtime_policy_data', upgradedOtPol).catch(() => { });
            }
          }
        }

        if (Date.now() - lastLoanPolicyMutationAtRef.current >= 12000) {
          if (Array.isArray(settings.loan_policies_data)) {
            const normalizedPolicies = settings.loan_policies_data
              .filter((p: any) => !DEPRECATED_DEFAULT_LOAN_POLICY_NAMES.has(String(p.policyName || p.name || '').trim().toLowerCase()) || p.updatedBy)
              .map((p: any) => {
                const allowPending = Boolean(p.allowPreviousPending ?? (toNum(p.maxActiveLoans) > 1));
                return {
                  ...p,
                  policyName: p.policyName || p.name || 'Advance Salary Policy',
                  applicableEmployees: p.applicableEmployees || 'ALL',
                  minRepaymentMonths: Math.max(1, toNum(p.minRepaymentMonths) || 1),
                  maxRepaymentMonths: Math.max(1, toNum(p.maxRepaymentMonths) || 6),
                  minLoanAmount: toNum(p.minLoanAmount) || 1000,
                  maxLoanAmount: toNum(p.maxLoanAmount ?? p.maxEligibleFixedAmount) || 500000,
                  maxSalaryPercent: toNum(p.maxSalaryPercent ?? (p.maxLoanLimitType === 'PERCENTAGE_SALARY' ? p.maxLoanLimitValue : 100)) || 100,
                  minimumEmploymentMonths: toNum(p.minimumEmploymentMonths ?? p.minTenureMonthsRequired ?? 3),
                  allowPreviousPending: allowPending,
                  maxActiveLoans: allowPending ? Math.max(toNum(p.maxActiveLoans) || 10, 10) : 1,
                  repaymentType: p.repaymentType || 'MONTHLY_EMI',
                  deductionStart: p.deductionStart || (p.deductionStartRule === 'SPECIFIED_MONTH' ? 'CURRENT_MONTH' : 'NEXT_MONTH'),
                  requestLimit: p.requestLimit || 'ONCE_A_MONTH',
                  approvalBy: p.approvalBy || 'HR_OR_CEO',
                  reasonRequired: p.reasonRequired ?? true,
                  status: p.status || (p.active === false ? 'Inactive' : 'Active')
                };
              });
            if (hasSliceChanged('loan_policies', normalizedPolicies)) {
              setLoanPolicies(normalizedPolicies);
            }
          } else if (hasSliceChanged('loan_policies', [])) {
            setLoanPolicies([]);
          }
        }

        if (loanFetchOutcome) {
          if (loanFetchOutcome.ok) {
            const authoritativeLoans = loanFetchOutcome.data;
            if (hasSliceChanged('loan_records', authoritativeLoans.records)) {
              setLoanRecords(authoritativeLoans.records);
            }
            setLoanSummary(authoritativeLoans.summary);
            setLoanRecordsError(null);
          } else {
            const err: any = loanFetchOutcome.err;
            const msg = err?.message || 'Unable to load Advance Salary records.';
            // Only fall back to legacy company_settings when the new endpoint returns 404 (not deployed yet)
            if ((err?.status === 404 || msg.includes('HTTP 404')) && hasSetting('loan_records_data') && Array.isArray(settings.loan_records_data)) {
              const empLookup = new Map<string, any>();
              if (Array.isArray(rawEmployees)) {
                rawEmployees.forEach((e: any) => {
                  if (e.id) empLookup.set(String(e.id).trim().toLowerCase(), e);
                  if (e.employee_id) empLookup.set(String(e.employee_id).trim().toLowerCase(), e);
                });
              }
              const normalizedLoans: LoanRecord[] = settings.loan_records_data
                .filter((r: any) => r && typeof r === 'object' && (r.id || r.employeeId || r.employee_id))
                .map((r: any) => {
                  const rawEmpId = String(r.employeeId || r.employee_id || '').trim();
                  const emp = empLookup.get(rawEmpId.toLowerCase());
                  const canonicalEmpId = emp?.employee_id || rawEmpId;
                  const canonicalEmpName =
                    r.employeeName ||
                    (emp ? `${emp.first_name || ''} ${emp.last_name || ''}`.trim() : '') ||
                    canonicalEmpId;
                  const status = r.status || 'Pending';
                  const isDisbursed = status === 'Active' || status === 'Disbursed' || status === 'Closed';
                  return {
                    ...r,
                    id: String(r.id || `ADV-${Date.now()}`),
                    employeeId: canonicalEmpId,
                    employeeName: canonicalEmpName,
                    department: r.department || emp?.departments?.name || 'General',
                    designation: r.designation || emp?.designation || 'Staff',
                    requestType: r.requestType || 'Advance Salary',
                    requestedAmount: toNum(r.requestedAmount),
                    installmentMonths: Math.max(1, toNum(r.installmentMonths) || 1),
                    monthlyDeduction: toNum(r.monthlyDeduction) || Math.round(toNum(r.requestedAmount) / Math.max(1, toNum(r.installmentMonths) || 1)),
                    outstandingBalance: isDisbursed
                      ? (r.outstandingBalance !== undefined ? toNum(r.outstandingBalance) : toNum(r.disbursedAmount ?? r.approvedAmount ?? r.requestedAmount))
                      : 0,
                    requestedDate: r.requestedDate || new Date().toISOString().slice(0, 10),
                    status,
                    repaymentSchedule: Array.isArray(r.repaymentSchedule) ? r.repaymentSchedule : [],
                    auditLogs: Array.isArray(r.auditLogs) ? r.auditLogs : [],
                  } as LoanRecord;
                });
              if (hasSliceChanged('loan_records', normalizedLoans)) {
                setLoanRecords(normalizedLoans);
              }
              setLoanRecordsError(null);
            } else {
              // Do NOT silently mask real API errors as empty 0-record results
              setLoanRecordsError(msg);
            }
          }
        }

        if (hasSetting('geofence_config') && settings.geofence_config && typeof settings.geofence_config === 'object') {
          const gf = settings.geofence_config;
          const lat = Number(gf.centerLat ?? gf.latitude ?? 0);
          const lng = Number(gf.centerLng ?? gf.longitude ?? 0);
          if (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001) {
            const normalizedGf = {
              ...gf,
              centerLat: lat,
              centerLng: lng,
              radiusMeters: Number(gf.radiusMeters) || 500,
            };
            lastServerGeofenceKeyRef.current = geofenceKey(normalizedGf);
            if (hasSliceChanged('geofence_config', normalizedGf)) {
              setGeofenceConfig(normalizedGf);
            }
          }
        }

        if (hasSetting('payroll_settings_config') && settings.payroll_settings_config && typeof settings.payroll_settings_config === 'object' && hasSliceChanged('payroll_settings_config', settings.payroll_settings_config)) {
          setPayrollSettingsConfig(settings.payroll_settings_config);
        }

        const dbLatePolicies = Array.isArray(settings.master_attendance_policies_data) && settings.master_attendance_policies_data.length > 0
          ? settings.master_attendance_policies_data
          : (Array.isArray(settings.master_attendance_policies) && settings.master_attendance_policies.length > 0 ? settings.master_attendance_policies : null);
        if (dbLatePolicies && hasSliceChanged('master_attendance_policies', dbLatePolicies)) {
          setMasterAttendancePolicies(dbLatePolicies);
          try { localStorage.setItem('vrm_hrms_master_attendance_policies_persistent', JSON.stringify(dbLatePolicies)); } catch { }
        }

        if (hasSetting('master_leave_policies_data') && Array.isArray(settings.master_leave_policies_data)) {
          const timeSinceLocalUpdate = Date.now() - lastLocalLeavePolicyUpdate.current;
          if (timeSinceLocalUpdate > 4000 && hasSliceChanged('master_leave_policies', settings.master_leave_policies_data)) {
            setMasterLeavePolicies(settings.master_leave_policies_data);
            try { localStorage.setItem('vrm_hrms_master_leave_policies_persistent', JSON.stringify(settings.master_leave_policies_data)); } catch { }
          }
        }

        if (hasSetting('sandwich_policies_data') && Array.isArray(settings.sandwich_policies_data) && settings.sandwich_policies_data.length > 0 && hasSliceChanged('sandwich_policies', settings.sandwich_policies_data)) {
          setSandwichPolicies(settings.sandwich_policies_data);
          try { localStorage.setItem('vrm_hrms_sandwich_policies_persistent', JSON.stringify(settings.sandwich_policies_data)); } catch { }
        }

        if (hasSetting('department_ot_policies_data') && Array.isArray(settings.department_ot_policies_data)) {
          const normalizedDepts = settings.department_ot_policies_data.map(normalizeDepartmentOtPolicy);
          if (hasSliceChanged('department_ot_policies', normalizedDepts)) {
            setDepartmentOtPolicies(normalizedDepts);
            try { localStorage.setItem('vrm_hrms_department_ot_policies_persistent', JSON.stringify(normalizedDepts)); } catch { }
          }
        }

        if (hasSetting('employee_ot_policies_data') && Array.isArray(settings.employee_ot_policies_data)) {
          const validEmpOt = settings.employee_ot_policies_data.filter((p: any) => !isOwnerOrCEO(p));
          if (hasSliceChanged('employee_ot_policies', validEmpOt)) {
            setEmployeeOtPolicies(validEmpOt);
            try { localStorage.setItem('vrm_hrms_employee_ot_policies_persistent', JSON.stringify(validEmpOt)); } catch { }
          }
        }

        if (hasSetting('overtime_records_data') && Array.isArray(settings.overtime_records_data)) {
          const validOtReqs = settings.overtime_records_data.filter((r: any) => r && typeof r === 'object' && !isOwnerOrCEO(r));
          if (hasSliceChanged('overtime_requests', validOtReqs)) {
            setOvertimeRequests(validOtReqs);
          }
        }

        if (hasSetting('designations_data') && Array.isArray(settings.designations_data)) {
          const seenDesig = new Set<string>();
          const dedupedDesigs: any[] = [];
          for (const d of settings.designations_data) {
            const key = (d?.title || '').trim().toLowerCase();
            if (key && !seenDesig.has(key)) {
              seenDesig.add(key);
              dedupedDesigs.push(d);
            }
          }
          if (hasSliceChanged('designations', dedupedDesigs)) {
            setDesignations(dedupedDesigs);
          }
        }

        if (hasSetting('departments_data') && Array.isArray(settings.departments_data)) {
          const seenDept = new Set<string>();
          const dedupedDepts: any[] = [];
          for (const d of settings.departments_data) {
            const key = (d?.name || '').trim().toLowerCase();
            if (key && key !== 'general' && !seenDept.has(key)) {
              seenDept.add(key);
              const liveMatch = Array.isArray(cloudDepts) ? cloudDepts.find((cd: any) => cd.name?.toLowerCase() === key) : null;
              dedupedDepts.push({
                ...d,
                id: liveMatch?.id || d.id
              });
            }
          }
          if (hasSliceChanged('departments', dedupedDepts)) {
            setDepartments(dedupedDepts);
          }
        }

        if (Array.isArray(settings.reward_policies_data) && hasSliceChanged('reward_policies', settings.reward_policies_data)) {
          setRewardPolicies(settings.reward_policies_data);
        }
        if (Array.isArray(settings.employee_rewards_data) && hasSliceChanged('employee_rewards', settings.employee_rewards_data)) {
          setEmployeeRewardRecords(settings.employee_rewards_data);
        }

        if (hasSetting('grades_data') && Array.isArray(settings.grades_data) && hasSliceChanged('grades', settings.grades_data)) setGrades(settings.grades_data);
        if (hasSetting('employment_types_data') && Array.isArray(settings.employment_types_data) && hasSliceChanged('employment_types', settings.employment_types_data)) setEmploymentTypes(settings.employment_types_data);
        if (hasSetting('employee_categories_data') && Array.isArray(settings.employee_categories_data) && hasSliceChanged('employee_categories', settings.employee_categories_data)) setEmployeeCategories(settings.employee_categories_data);
        if (hasSetting('employee_config_data') && settings.employee_config_data && hasSliceChanged('employee_config', settings.employee_config_data)) setEmployeeConfig(settings.employee_config_data);
        if (hasSetting('general_system_config_data') && settings.general_system_config_data && hasSliceChanged('general_system_config', settings.general_system_config_data)) setGeneralSystemConfig(settings.general_system_config_data);
        if (hasSetting('integrations_config_data') && settings.integrations_config_data && hasSliceChanged('integrations_config', settings.integrations_config_data)) setIntegrationsConfig(settings.integrations_config_data);
      }

      // TIER 1 COMPLETE: Reveal Dashboard immediately without waiting for secondary modules!
      setIsInitialDataLoading(false);

      // TIER 2: Non-blocking deferred sync of secondary modules & changed heavy settings
      if (!secondarySyncInFlightRef.current) {
        secondarySyncInFlightRef.current = true;
        const runDeferredTier2 = async () => {
          try {
            // Only fetch heavy static settings keys whose updated_at actually changed since last fetch
            const metaRecord = (settingsMeta || {}) as Record<string, string>;
            const changedHeavyKeys = HEAVY_DEFERRED_SETTING_KEYS.filter((key) => {
              const remoteTs = metaRecord[key];
              if (!remoteTs) return false;
              return heavySettingsUpdatedAtRef.current[key] !== remoteTs;
            });

            const [
              fetchedHeavySettings,
              rawAssets,
              rawJobs,
              rawCandidates,
              rawPayroll,
              dbAssignments,
              dbTrips,
              dbAlerts
            ] = await Promise.all([
              changedHeavyKeys.length > 0
                ? supabaseDirect.getCompanySettingsByKeys([...changedHeavyKeys]).catch(() => ({}))
                : Promise.resolve({} as Record<string, any>),
              supabaseDirect.getAssets().catch(() => []),
              supabaseDirect.getJobOpenings().catch(() => []),
              supabaseDirect.getCandidates().catch(() => []),
              supabaseDirect.getPayrollRecords().catch(() => []),
              trackingApiService.getAssignments().catch(() => []),
              trackingApiService.getTrips().catch(() => []),
              trackingApiService.getAlerts().catch(() => null),
            ]);

            // Update heavy settings cache & timestamps
            const heavySettingsObj = (fetchedHeavySettings || {}) as Record<string, any>;
            for (const key of changedHeavyKeys) {
              const keyName = String(key);
              if (Object.prototype.hasOwnProperty.call(heavySettingsObj, keyName)) {
                heavySettingsCacheRef.current[keyName] = heavySettingsObj[keyName];
                if (metaRecord[keyName]) {
                  heavySettingsUpdatedAtRef.current[keyName] = metaRecord[keyName];
                }
              }
            }
            const mergedHeavy = heavySettingsCacheRef.current;

            // Note: Authoritative employee data comes directly from GET /api/v1/employees (PostgreSQL public.employees).
            // Do NOT re-overwrite React employees state in Tier 2 with stale Tier 1 closures or legacy employee_profiles_data.

            // Company Details (strictly tenant-isolated across all companies)
            const activeCId = String(currentUser.company_id || currentUser.companyId || 'company-a').trim() || 'company-a';
            const dbInfo = activeCId === 'company-a'
              ? mergedHeavy.company_info
              : (mergedHeavy[`company_info_${activeCId}`] || mergedHeavy.company_info);
            if (dbInfo && typeof dbInfo === 'object' && (dbInfo.companyName || dbInfo.companyCode)) {
              const infoCid = String(dbInfo.company_id || '').trim();
              if (!infoCid || infoCid === activeCId) {
                const baseProfile =
                  activeCId === 'company-a'
                    ? COMPANY_A_PROFILE
                    : activeCId === 'company-b'
                      ? COMPANY_B_PROFILE
                      : buildBlankTenantCompanyProfile(activeCId);
                const mergedTenantInfo = { ...baseProfile, ...dbInfo, company_id: activeCId };
                if (hasSliceChanged('company_info', mergedTenantInfo)) {
                  setCompanyInfo(mergedTenantInfo);
                  try {
                    localStorage.setItem(`vrm_hrms_company_info_${activeCId}`, JSON.stringify(mergedTenantInfo));
                    if (activeCId === 'company-a') {
                      localStorage.setItem('vrm_hrms_company_info', JSON.stringify(mergedTenantInfo));
                    }
                  } catch { }
                }
              }
            }

            // Assets
            if (Array.isArray(rawAssets) && rawAssets.length > 0) {
              const pool = mappedEmployees.length > 0 ? mappedEmployees : employees;
              const mappedAssets = rawAssets.map((ast: any) => {
                const emp = pool.find((e: any) =>
                  (e.id && e.id === ast.assigned_employee_id) ||
                  (e.employeeId && e.employeeId === ast.assigned_employee_id)
                );
                return {
                  id: ast.id,
                  assetTag: ast.asset_tag,
                  name: ast.name,
                  category: ast.category,
                  serialNumber: ast.serial_number || '',
                  purchaseDate: ast.purchase_date || ast.created_at?.split('T')[0] || new Date().toISOString().split('T')[0],
                  purchaseCost: Number(ast.purchase_cost) || 0,
                  warrantyExpiry: ast.warranty_expiry || '',
                  status: ast.status || (ast.assigned_employee_id ? 'Assigned' : 'Available'),
                  condition: ast.condition || 'Good',
                  ownership: (ast.ownership === 'Rental' || String(ast.notes || '').toLowerCase().includes('rent') || String(ast.name || '').toLowerCase().includes('rent')) ? 'Rental' : (ast.ownership || 'Owned'),
                  assignedEmployeeId: (emp ? emp.employeeId : ast.assigned_employee_id) || '',
                  assignedEmployeeDbId: ast.assigned_employee_id || emp?.id || '',
                  assignedEmployeeName: emp ? `${emp.firstName} ${emp.lastName}`.trim() : (ast.assigned_employee_name || ''),
                  assignedDepartment: emp ? (emp.department || '') : (ast.assigned_department || ''),
                  assignedEmployeeAvatar: emp ? emp.avatar : undefined,
                  assignedDate: ast.assigned_date || '',
                  notes: ast.notes || '',
                };
              });
              if (hasSliceChanged('assets', mappedAssets)) {
                setAssets(mappedAssets);
              }
            } else if (isInitial && hasSliceChanged('assets', [])) {
              setAssets([]);
            }

            // Department UUID -> Name resolver for Job Openings
            const deptNameById = new Map<string, string>();
            if (Array.isArray(cloudDepts)) {
              for (const d of cloudDepts) {
                if (d?.id && d?.name) deptNameById.set(String(d.id).toLowerCase(), String(d.name));
              }
            }
            for (const d of departments) {
              if (d?.id && d?.name && !deptNameById.has(String(d.id).toLowerCase())) {
                deptNameById.set(String(d.id).toLowerCase(), String(d.name));
              }
            }
            const isUuidLike = (val: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());

            // Candidates (reconcile first so job applicant counts stay accurate)
            const isTestCandidate = (c: any) => {
              if (!c) return true;
              const email = String(c.email || '').toLowerCase().trim();
              const name = String(c.name || '').toLowerCase().trim();
              return email === 'mdbilaly029@gmail.com' || name.includes('noorisha');
            };
            const savedCandidates = (Array.isArray(mergedHeavy.candidates_data) ? mergedHeavy.candidates_data : []).filter((c: Candidate) => !isTestCandidate(c));
            const candidateKey = (c: Candidate) => [c.email || '', c.phone || '', c.name || '', c.appliedDate || ''].join('|').toLowerCase();
            const validRawCandidates = (Array.isArray(rawCandidates) ? rawCandidates : []).filter((c: any) => !isTestCandidate(c));
            const jobTitleById = new Map<string, string>();
            if (Array.isArray(rawJobs)) {
              for (const j of rawJobs) {
                if (j?.id && j?.title) jobTitleById.set(String(j.id), String(j.title));
              }
            }

            let reconciledCandidates: Candidate[] = savedCandidates;
            if (validRawCandidates.length > 0) {
              const mappedCandidates: Candidate[] = validRawCandidates.map((c: any) => {
                const mapped: Candidate = {
                  id: c.id,
                  jobId: c.job_id,
                  jobTitle: jobTitleById.get(String(c.job_id || '')) || 'Open Role',
                  name: c.name,
                  email: c.email,
                  phone: c.phone || '',
                  stage: c.stage || 'Applied',
                  appliedDate: c.applied_date || c.created_at?.split('T')[0],
                  referrerName: c.referrer_name || '',
                  resumeUrl: c.resume_url || '',
                  rating: Number(c.rating) || 4.0,
                  notes: c.notes || ''
                };
                const saved = savedCandidates.find((s: Candidate) => (
                  String(s.id) === String(mapped.id) || candidateKey(s) === candidateKey(mapped)
                ));
                return saved ? { ...mapped, ...saved, id: mapped.id || saved.id, stage: mapped.stage || saved.stage, jobTitle: saved.jobTitle && saved.jobTitle !== 'Applicant' ? saved.jobTitle : mapped.jobTitle } : mapped;
              });
              const mappedIds = new Set(mappedCandidates.map(c => String(c.id)));
              const mappedKeys = new Set(mappedCandidates.map(candidateKey));
              const savedOnlyCandidates = savedCandidates.filter((c: Candidate) => (
                c?.id && !mappedIds.has(String(c.id)) && !mappedKeys.has(candidateKey(c))
              ));
              reconciledCandidates = [...savedOnlyCandidates, ...mappedCandidates];
              if (hasSliceChanged('candidates', reconciledCandidates)) {
                setCandidates(reconciledCandidates);
              }
            } else if (savedCandidates.length > 0 && hasSliceChanged('candidates', savedCandidates)) {
              setCandidates(savedCandidates);
            } else if (isInitial && hasSliceChanged('candidates', [])) {
              reconciledCandidates = [];
              setCandidates([]);
            }

            // Jobs (with resolved Department names & live applicant counts)
            if (Array.isArray(rawJobs) && rawJobs.length > 0) {
              const mappedJobs = rawJobs.map((j: any) => {
                const rawDept = String(j.department_name || j.department || j.department_id || '').trim();
                const resolvedDept =
                  deptNameById.get(rawDept.toLowerCase()) ||
                  (rawDept && !isUuidLike(rawDept) ? rawDept : 'General');
                const jIdStr = String(j.id || '');
                const jTitleLow = String(j.title || '').trim().toLowerCase();
                const liveApplicantsCount = reconciledCandidates.filter((c) => (
                  (jIdStr && String(c.jobId || '') === jIdStr) ||
                  (jTitleLow && String(c.jobTitle || '').trim().toLowerCase() === jTitleLow)
                )).length;
                return {
                  id: j.id,
                  title: j.title,
                  department: resolvedDept,
                  location: j.location || 'Headquarters',
                  type: j.type || 'Full-Time',
                  experience: j.experience || '1-3 years',
                  positions: Number(j.positions) || 1,
                  status: j.status || 'Active',
                  postedDate: j.posted_date || j.created_at?.split('T')[0],
                  salaryRange: j.salary_range || '',
                  description: j.description || '',
                  applicantsCount: liveApplicantsCount
                };
              });
              if (hasSliceChanged('jobOpenings', mappedJobs)) {
                setJobOpenings(mappedJobs);
              }
            } else if (isInitial && hasSliceChanged('jobOpenings', [])) {
              setJobOpenings([]);
            }

            // Payroll Records
            if (Array.isArray(rawPayroll) && rawPayroll.length > 0) {
              const savedPayrollRows = Array.isArray(mergedHeavy.payroll_records_data) ? mergedHeavy.payroll_records_data : [];
              const MONTH_NAMES = [
                'January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December'
              ];
              const mappedRecords: PayrollRecord[] = rawPayroll.map((p: any) => {
                const employeeId = p.employee?.employee_id || p.employee_id;
                const rawMonthStr = String(p.payroll_month || '');
                let year = 2026;
                let monthName = 'October';
                if (rawMonthStr) {
                  const parts = rawMonthStr.split('-');
                  if (parts.length >= 2) {
                    year = Number(parts[0]) || 2026;
                    const mIdx = Number(parts[1]) - 1;
                    if (mIdx >= 0 && mIdx < 12) monthName = MONTH_NAMES[mIdx];
                  }
                }
                const saved = savedPayrollRows.find((row: PayrollRecord) => (
                  (row.employeeId === employeeId || row.id === p.id) &&
                  row.month?.toLowerCase() === monthName.toLowerCase() &&
                  Number(row.year) === year
                ));
                const employeeForScheme = (mappedEmployees.length > 0 ? mappedEmployees : employees).find(e => e.employeeId === employeeId || e.id === employeeId);
                const withPf = saved?.withPf ?? resolveEmployeeWithPf(employeeForScheme || {
                  withPf: p.withPf ?? p.with_pf,
                  salaryDetails: {
                    withPf: p.employee?.withPf ?? p.employee?.with_pf,
                    salaryScheme: p.employee?.salaryScheme ?? p.employee?.salary_scheme
                  }
                } as Employee);
                const compId = p.company_id || p.companyId || (p.employee?.email?.includes('nexus') || employeeId?.startsWith('EMP-B') ? 'company-b' : 'company-a');
                const rawDept = p.employee?.department_id || p.employee?.department || saved?.department || 'General';
                const currentDepts = Array.isArray(cloudDepts) && cloudDepts.length > 0 ? cloudDepts : departments;
                const matchedDept = currentDepts.find((d: any) =>
                  d.id === rawDept ||
                  d.name?.toLowerCase() === String(rawDept).toLowerCase() ||
                  d.code?.toLowerCase() === String(rawDept).toLowerCase()
                );
                const resolvedDept = matchedDept?.name || (rawDept === '2fa75c7b-6333-4535-b3a7-ea3f6dee1cec' || String(rawDept).toLowerCase().includes('hr') ? 'HR' : (rawDept.length >= 32 && rawDept.includes('-') ? 'General' : rawDept));

                return {
                  id: p.id,
                  company_id: compId,
                  companyId: compId,
                  employeeId,
                  employeeName: p.employee ? `${p.employee.first_name || ''} ${p.employee.last_name || ''}`.trim() : 'Staff',
                  department: resolvedDept,
                  designation: p.employee?.designation || saved?.designation || 'Staff',
                  month: monthName,
                  year,
                  basicSalary: Number(p.basic_salary) || saved?.basicSalary || 0,
                  allowances: Number(p.allowances) || saved?.allowances || 0,
                  da: saved?.da,
                  conveyance: saved?.conveyance,
                  hra: saved?.hra,
                  withPf,
                  bonus: Number(p.bonus) || saved?.bonus || 0,
                  attendanceBonus: saved?.attendanceBonus || 0,
                  rewardEarnings: saved?.rewardEarnings || 0,
                  grossSalary: saved?.grossSalary,
                  taxDeduction: Number(p.tax_deduction) || saved?.taxDeduction || 0,
                  leaveDeduction: Number(p.leave_deduction) || saved?.leaveDeduction || 0,
                  advanceDeduction: saved?.advanceDeduction || 0,
                  epfDeduction: saved?.epfDeduction || 0,
                  esiDeduction: saved?.esiDeduction || 0,
                  professionalTax: saved?.professionalTax || 0,
                  workingDays: saved?.workingDays ?? (p.working_days !== undefined && p.working_days !== null ? Number(p.working_days) : 30),
                  presentDays: saved?.presentDays ?? (p.present_days !== undefined && p.present_days !== null ? Number(p.present_days) : 0),
                  paidLeaves: saved?.paidLeaves ?? (p.paid_leaves !== undefined && p.paid_leaves !== null ? Number(p.paid_leaves) : 0),
                  unpaidLeaves: saved?.unpaidLeaves ?? (p.unpaid_leaves !== undefined && p.unpaid_leaves !== null ? Number(p.unpaid_leaves) : 0),
                  paidDays: saved?.paidDays,
                  totalPaidDays: saved?.totalPaidDays,
                  calendarDays: saved?.calendarDays,
                  calendarDaysInMonth: saved?.calendarDaysInMonth,
                  eligibleDays: saved?.eligibleDays,
                  scheduledWorkingDays: saved?.scheduledWorkingDays,
                  paidWeekOffDays: saved?.paidWeekOffDays,
                  paidHolidayDays: saved?.paidHolidayDays,
                  paidLeaveDays: saved?.paidLeaveDays,
                  lopDays: saved?.lopDays,
                  overtimeHours: saved?.overtimeHours ?? (p.overtime_hours !== undefined && p.overtime_hours !== null ? Number(p.overtime_hours) : 0),
                  overtimeAmount: saved?.overtimeAmount ?? (p.ot_variable_amount !== undefined && p.ot_variable_amount !== null ? Number(p.ot_variable_amount) : 0),
                  overtimeRate: saved?.overtimeRate ?? (p.overtime_rate !== undefined && p.overtime_rate !== null ? Number(p.overtime_rate) : 0),
                  lateAttendanceDeduction: saved?.lateAttendanceDeduction ?? (p.late_attendance_deduction !== undefined && p.late_attendance_deduction !== null ? Number(p.late_attendance_deduction) : 0),
                  totalDeductions: saved?.totalDeductions,
                  earningsBreakdown: saved?.earningsBreakdown || [],
                  deductionsBreakdown: saved?.deductionsBreakdown || [],
                  internalDetails: saved?.internalDetails,
                  netSalary: Number(p.net_salary) || saved?.netSalary || 0,
                  status: p.status || saved?.status || 'Processed',
                };
              });

              const dedupedMap = new Map<string, PayrollRecord>();
              for (const rec of mappedRecords) {
                const key = `${String(rec.employeeId || '').trim().toLowerCase()}_${String(rec.month || '').trim().toLowerCase()}_${Number(rec.year) || 2026}`;
                if (!dedupedMap.has(key)) {
                  dedupedMap.set(key, rec);
                } else {
                  const existing = dedupedMap.get(key)!;
                  if ((Number(rec.netSalary) > 0 && Number(existing.netSalary) === 0) || String(rec.id) > String(existing.id)) {
                    dedupedMap.set(key, rec);
                  }
                }
              }
              // Merge any saved payroll_records_data rows missing from relational payroll_records
              // (e.g. active employees such as VRM-045 whose SQL insert failed before decimal day migration)
              for (const savedRec of savedPayrollRows) {
                if (!savedRec || !savedRec.employeeId || !savedRec.month) continue;
                const key = `${String(savedRec.employeeId).trim().toLowerCase()}_${String(savedRec.month).trim().toLowerCase()}_${Number(savedRec.year) || 2026}`;
                if (!dedupedMap.has(key)) {
                  dedupedMap.set(key, savedRec);
                }
              }
              const dedupedPayroll = Array.from(dedupedMap.values());
              if (hasSliceChanged('payrollRecords', dedupedPayroll)) {
                setPayrollRecords(dedupedPayroll);
              }
            } else if (Array.isArray(mergedHeavy.payroll_records_data) && mergedHeavy.payroll_records_data.length > 0) {
              const dedupedMap = new Map<string, PayrollRecord>();
              for (const rec of mergedHeavy.payroll_records_data) {
                const key = `${rec.employeeId}_${rec.month}_${rec.year}`;
                if (!dedupedMap.has(key)) dedupedMap.set(key, rec);
              }
              const dedupedPayroll = Array.from(dedupedMap.values());
              if (hasSliceChanged('payrollRecords', dedupedPayroll)) {
                setPayrollRecords(dedupedPayroll);
              }
            } else if (isInitial && hasSliceChanged('payrollRecords', [])) {
              setPayrollRecords([]);
            }

            // Field Duty & Tracking (guard with isTier2SyncingRef so downloaded rows are never echoed back to company_settings)
            isTier2SyncingRef.current = true;
            const nextAssignments = (dbAssignments && dbAssignments.length > 0)
              ? dbAssignments
              : (Array.isArray(mergedHeavy.field_assignments_data) ? mergedHeavy.field_assignments_data : []);
            if (nextAssignments.length > 0 && hasSliceChanged('fieldAssignments', nextAssignments)) {
              setFieldAssignments(nextAssignments);
            }

            const settingsTrips = Array.isArray(mergedHeavy.trip_sessions_data) ? mergedHeavy.trip_sessions_data : [];
            // Use authoritative SQL tracking trips when available (matching Mobile);
            // fall back to legacy trip_sessions_data only when SQL returned empty.
            const combinedTrips: FieldTripSession[] = dbTrips && dbTrips.length > 0
              ? dbTrips
              : settingsTrips;
            if (combinedTrips.length > 0 && hasSliceChanged('tripSessions', combinedTrips)) {
              setTripSessions(prev => {
                const merged = combinedTrips.map(inc => {
                  const localMatch = prev.find(p => p.id === inc.id);
                  if (localMatch && localMatch.locationPoints?.length > (inc.locationPoints?.length || 0)) {
                    return normalizeTripSessionMetrics({
                      ...inc,
                      locationPoints: localMatch.locationPoints,
                      segments: localMatch.segments || inc.segments,
                      lastGpsUpdate: localMatch.lastGpsUpdate || inc.lastGpsUpdate,
                    });
                  }
                  return normalizeTripSessionMetrics(inc);
                });
                prev.forEach(localTrip => {
                  if (localTrip.status === 'Active' && !merged.some(m => m.id === localTrip.id)) {
                    merged.unshift(normalizeTripSessionMetrics(localTrip));
                  }
                });
                return merged;
              });
            }

            if (Array.isArray(dbAlerts) && hasSliceChanged('trackingAlerts', dbAlerts)) {
              setTrackingAlerts(dbAlerts);
            }
          } catch (tier2Err) {
            console.warn('[HRMSContext] Tier 2 deferred sync notice:', tier2Err);
          } finally {
            secondarySyncInFlightRef.current = false;
            setTimeout(() => {
              isTier2SyncingRef.current = false;
            }, 150);
          }
        };

        setTimeout(() => {
          void runDeferredTier2();
        }, 60);
      }
    } catch (err) {
      console.warn('[HRMSContext] syncAllModulesFromDatabase notice:', err);
    } finally {
      setIsInitialDataLoading(false);
      setTimeout(() => {
        isSyncingFromCloud.current = false;
        isCloudInitialized.current = true;
        if (pendingCloudSyncRef.current) {
          pendingCloudSyncRef.current = false;
          void syncAllModulesFromDatabase(false);
        }
      }, 150);
      isCloudInitialized.current = true;
    }
  };

  // Fast O(A) raw attendance row mapper & state merger (reused by both syncAllModulesFromDatabase and ensureFullAttendanceHistory)
  const mapRawAttendanceRows = (
    rawRows: any[],
    empPool: Employee[],
    leaveList: LeaveRequest[]
  ): AttendanceRecord[] => {
    const empByKey = new Map<string, Employee>();
    for (const e of empPool) {
      if (e.id) empByKey.set(e.id, e);
      if (e.employeeId) empByKey.set(e.employeeId, e);
    }
    const approvedWfhByKey = new Map<string, LeaveRequest[]>();
    const approvedWfhByName = new Map<string, LeaveRequest[]>();
    for (const l of leaveList) {
      if (l.status !== 'Approved') continue;
      const lt = (l.leaveType || '').toLowerCase();
      if (l.leaveType !== 'Work From Home' && !lt.includes('work from home') && lt !== 'wfh') continue;
      if (l.employeeId) {
        const arr = approvedWfhByKey.get(l.employeeId);
        if (arr) arr.push(l);
        else approvedWfhByKey.set(l.employeeId, [l]);
      }
      if (l.employeeName) {
        const nl = l.employeeName.toLowerCase();
        const arr = approvedWfhByName.get(nl);
        if (arr) arr.push(l);
        else approvedWfhByName.set(nl, [l]);
      }
    }

    return rawRows.map((a: any) => {
      const empRel = Array.isArray(a.employees) ? a.employees[0] : (a.employees || a.employee);
      const emp = empByKey.get(a.employee_id) || (empRel?.employee_id ? empByKey.get(empRel.employee_id) : undefined);
      const fullName = empRel ? `${empRel.first_name || ''} ${empRel.last_name || ''}`.trim() : (emp ? `${emp.firstName} ${emp.lastName}` : 'Staff');
      const empCode = empRel?.employee_id || emp?.employeeId || a.employee_id;
      const recDate = normalizeToYYYYMMDD(a.date) || a.date;
      const recShiftDate = normalizeToYYYYMMDD(a.shift_date || recDate) || recDate;

      let approvedWfh: LeaveRequest | undefined;
      const wfhCandidates =
        approvedWfhByKey.get(empCode) ||
        (emp?.id ? approvedWfhByKey.get(emp.id) : undefined) ||
        (fullName ? approvedWfhByName.get(fullName.toLowerCase()) : undefined);
      if (wfhCandidates) {
        approvedWfh = wfhCandidates.find(l => recDate >= l.startDate && recDate <= l.endDate);
      }

      let parsedNotes: any = null;
      if (a.notes && typeof a.notes === 'string' && a.notes.trim().startsWith('{')) {
        try {
          parsedNotes = JSON.parse(a.notes);
        } catch {
          parsedNotes = null;
        }
      }
      const resolvedBaseAddress = approvedWfh ? 'Work From Home (Approved)' : (a.location_address || 'Plant HQ');
      const checkInTimeVal = dbTimestampToLocalHHMM(a.check_in);
      const checkOutTimeVal = dbTimestampToLocalHHMM(a.check_out);
      let safeWorkingHours = Number(a.working_hours ?? 0);
      let safeCalculatedOtHours = Number(a.calculated_ot_hours ?? a.ot_hours ?? 0);
      if (safeWorkingHours <= 0 && a.check_in && a.check_out) {
        const resolvedDbSession = resolveOvernightAttendanceSession({
          attendanceDate: recShiftDate || recDate,
          checkIn: a.check_in,
          checkOut: a.check_out,
          allowAutoRollSameDateIsoCheckOut: true,
        });
        safeWorkingHours = resolvedDbSession.isValid ? resolvedDbSession.workingHours : 0;
        if (safeCalculatedOtHours <= 0 && resolvedDbSession.isValid) {
          safeCalculatedOtHours = resolvedDbSession.otHours;
        }
      } else if (safeWorkingHours < 0) {
        safeWorkingHours = 0;
      }

      return {
        id: a.id,
        employeeId: empCode,
        employeeName: fullName,
        department: emp?.department || 'General',
        date: recDate,
        shiftId: a.shift_id,
        shiftDate: recShiftDate,
        checkIn: checkInTimeVal,
        checkOut: checkOutTimeVal,
        workingHours: safeWorkingHours,
        otHours: a.ot_hours !== undefined && a.ot_hours !== null ? Number(a.ot_hours) : (safeCalculatedOtHours > 0 ? safeCalculatedOtHours : undefined),
        calculatedOtHours: safeCalculatedOtHours > 0 ? safeCalculatedOtHours : undefined,
        status: approvedWfh ? 'Work From Home' : (a.status || 'Present'),
        wfhSource: approvedWfh ? 'Approved WFH Request' : undefined,
        wfhReason: approvedWfh ? (approvedWfh.reason || 'Work From Home Approved') : undefined,
        lateStatus: (() => {
          const rawLate = String(a.late_status || '').trim();
          const low = rawLate.toLowerCase();
          if (!rawLate || low === 'on-time' || low === 'ontime' || low === 'within grace') {
            return 'On Time';
          }
          return rawLate as AttendanceRecord['lateStatus'];
        })(),
        lateDurationMinutes:
          a.late_duration_minutes !== undefined && a.late_duration_minutes !== null
            ? Number(a.late_duration_minutes)
            : (parsedNotes?.lateDurationMinutes !== undefined ? Number(parsedNotes.lateDurationMinutes) : undefined),
        isCorrected: Boolean(a.is_corrected ?? parsedNotes?.isCorrected),
        method: a.method || 'Face Scan',
        punchSource: a.punchSource || parsedNotes?.punchSource || (String(a.method || '').toLowerCase().includes('biometric') && String(a.method || '').toLowerCase().includes('mobile') ? 'Mobile + Biometric' : String(a.method || '').toLowerCase().includes('biometric') ? 'Biometric' : String(a.method || '').toLowerCase().includes('manual') ? 'Manual' : 'Mobile'),
        checkInSource: a.check_in_source || a.checkInSource || parsedNotes?.checkInSource || undefined,
        checkOutSource: a.check_out_source || a.checkOutSource || parsedNotes?.checkOutSource || undefined,
        checkOutProvisional: Boolean(a.check_out_provisional ?? a.checkOutProvisional ?? parsedNotes?.checkOutProvisional ?? false),
        attendanceMethod: a.attendance_method_used || a.attendanceMethod || parsedNotes?.attendanceMethod || emp?.attendanceMethod || 'Face Attendance',
        canonicalAttendanceMethod: a.canonicalAttendanceMethod || parsedNotes?.canonicalAttendanceMethod,
        location: {
          lat: typeof a.location_lat === 'number' ? a.location_lat : (typeof a.check_in_lat === 'number' ? a.check_in_lat : 0),
          lng: typeof a.location_lng === 'number' ? a.location_lng : (typeof a.check_in_lng === 'number' ? a.check_in_lng : 0),
          address: resolvedBaseAddress,
          inGeofence: a.in_geofence ?? true,
        },
        checkInLocation: a.check_in_address || a.check_in_location || a.checkInLocation || parsedNotes?.checkInLocation || (checkInTimeVal ? resolvedBaseAddress : undefined),
        checkOutLocation: a.check_out_address || a.check_out_location || a.checkOutLocation || parsedNotes?.checkOutLocation || (checkOutTimeVal ? resolvedBaseAddress : undefined),
        checkInLat: typeof a.check_in_lat === 'number' ? a.check_in_lat : parsedNotes?.checkInLat,
        checkInLng: typeof a.check_in_lng === 'number' ? a.check_in_lng : parsedNotes?.checkInLng,
        checkOutLat: typeof a.check_out_lat === 'number' ? a.check_out_lat : parsedNotes?.checkOutLat,
        checkOutLng: typeof a.check_out_lng === 'number' ? a.check_out_lng : parsedNotes?.checkOutLng,
        trackingSessionId: a.tracking_session_id || a.trackingSessionId || undefined,
        travelKm: typeof a.travelKm === 'number' ? a.travelKm : undefined,
        trackingSessionStatus: a.trackingSessionStatus || undefined,
        trackingStatus: a.trackingStatus || undefined,
        gpsQuality: a.gpsQuality || undefined,
        gpsStatus: a.gpsStatus || undefined,
        trackingGapsCount: typeof a.trackingGapsCount === 'number' ? a.trackingGapsCount : undefined,
        faceVerified: a.face_verified ?? false,
        checkInPhoto: normalizeImageDataUri(a.check_in_photo),
        checkOutPhoto: normalizeImageDataUri(a.check_out_photo),
      };
    });
  };

  const mergeMappedAttendanceIntoState = (mappedAttendance: AttendanceRecord[], sinceDate?: string) => {
    setAttendanceRecords(prev => {
      const prevById = new Map<string, AttendanceRecord>();
      const prevByKey = new Map<string, AttendanceRecord>();
      prev.forEach(p => {
        if (p.id) prevById.set(p.id, p);
        const k = `${String(p.employeeId || '').trim().toLowerCase()}_${normalizeToYYYYMMDD(p.shiftDate || p.date) || p.shiftDate || p.date}`;
        if (k) prevByKey.set(k, p);
      });

      const nowMs = Date.now();
      const RECENT_TTL_MS = 12 * 60 * 60 * 1000;
      const seenRecentKeys = new Set<string>();

      const isPlaceholderLoc = (val?: string | null) => {
        if (!val) return true;
        const low = String(val).trim().toLowerCase();
        return (
          !low ||
          low === 'hq office' ||
          low === 'plant hq' ||
          low === 'main plant hq' ||
          low === 'verified office geofence' ||
          low === 'daily field work (gps verified)' ||
          low === 'daily field work (flexible attendance)' ||
          low === 'field work (gps)' ||
          low === 'field work' ||
          low === 'location pending' ||
          low.startsWith('live gps (')
        );
      };
      const pickRealLoc = (...vals: Array<string | undefined | null>) => {
        const real = vals.find(v => v && !isPlaceholderLoc(v));
        return real || vals.find(Boolean) || undefined;
      };

      const merged = mappedAttendance.map(rec => {
        const empLower = String(rec.employeeId || '').trim().toLowerCase();
        const dKey = normalizeToYYYYMMDD(rec.shiftDate || rec.date) || rec.shiftDate || rec.date;
        const compKey = `${empLower}_${dKey}`;
        const prevRec = (rec.id && prevById.get(rec.id)) || prevByKey.get(compKey);
        const recentEntry = (rec.id && recentServerPunchesRef.current.get(rec.id)) || recentServerPunchesRef.current.get(compKey);
        const isRecentValid = Boolean(recentEntry && (nowMs - recentEntry.committedAt) < RECENT_TTL_MS);
        if (isRecentValid) {
          if (rec.id) seenRecentKeys.add(rec.id);
          seenRecentKeys.add(compKey);
        }
        const recentRec = isRecentValid ? recentEntry!.record : undefined;

        const resolvedStatus = recentRec?.status || rec.status;
        const isExplicitNonWorking =
          resolvedStatus === 'Absent' ||
          resolvedStatus === 'Holiday' ||
          resolvedStatus === 'Week Off' ||
          resolvedStatus === 'On Leave';
        const isExplicitMissingPunch = resolvedStatus === 'Missing Punch';

        const mergedCheckIn = isExplicitNonWorking
          ? null
          : isExplicitMissingPunch
            ? (recentRec ? (recentRec.checkIn ?? null) : (rec.checkIn ?? null))
            : (recentRec ? (recentRec.checkIn ?? null) : (rec.checkIn || prevRec?.checkIn || null));
        const mergedCheckOut = isExplicitNonWorking
          ? null
          : isExplicitMissingPunch
            ? (recentRec ? (recentRec.checkOut ?? null) : (rec.checkOut ?? null))
            : (recentRec ? (recentRec.checkOut ?? null) : (rec.checkOut || prevRec?.checkOut || null));
        const mergedWorkingHours = isExplicitNonWorking || isExplicitMissingPunch
          ? 0
          : Math.max(Number(rec.workingHours || 0), Number(recentRec?.workingHours || 0), Number(prevRec?.workingHours || 0));

        return {
          ...rec,
          status: resolvedStatus,
          method: recentRec?.method || rec.method,
          reason: recentRec?.reason || prevRec?.reason || rec.reason,
          checkIn: mergedCheckIn,
          checkOut: mergedCheckOut,
          checkInPhoto: rec.checkInPhoto || recentRec?.checkInPhoto || prevRec?.checkInPhoto,
          checkOutPhoto: rec.checkOutPhoto || recentRec?.checkOutPhoto || prevRec?.checkOutPhoto,
          checkInLocation: pickRealLoc(rec.checkInLocation, recentRec?.checkInLocation, prevRec?.checkInLocation),
          checkOutLocation: pickRealLoc(rec.checkOutLocation, recentRec?.checkOutLocation, prevRec?.checkOutLocation),
          workingHours: mergedWorkingHours,
        };
      });

      const extraRecent: AttendanceRecord[] = [];
      const addedIds = new Set(merged.map(m => m.id));
      const addedCompKeys = new Set(
        merged.map(m => `${String(m.employeeId || '').trim().toLowerCase()}_${normalizeToYYYYMMDD(m.shiftDate || m.date) || m.shiftDate || m.date}`)
      );
      recentServerPunchesRef.current.forEach((entry, key) => {
        if ((nowMs - entry.committedAt) >= RECENT_TTL_MS) {
          recentServerPunchesRef.current.delete(key);
          return;
        }
        const r = entry.record;
        const compKey = `${String(r.employeeId || '').trim().toLowerCase()}_${normalizeToYYYYMMDD(r.shiftDate || r.date) || r.shiftDate || r.date}`;
        if ((r.id && addedIds.has(r.id)) || addedCompKeys.has(compKey) || seenRecentKeys.has(compKey)) {
          return;
        }
        if (r.id) addedIds.add(r.id);
        addedCompKeys.add(compKey);
        extraRecent.push(r);
      });

      const olderPreserved: AttendanceRecord[] = [];
      if (sinceDate) {
        for (const p of prev) {
          const pDate = normalizeToYYYYMMDD(p.shiftDate || p.date) || p.date;
          if (pDate && pDate < sinceDate && (!p.id || !addedIds.has(p.id))) {
            olderPreserved.push(p);
          }
        }
      }

      return [...extraRecent, ...merged, ...olderPreserved];
    });
  };

  // Keep refs synchronized with latest React slices so async historical hydration never uses stale closures
  employeesRef.current = employees;
  leaveRequestsRef.current = leaveRequests;

  /**
   * Lazily hydrates full historical attendance records (beyond the fast initial window)
   * once when entering Attendance Log, Face Attendance, Attendance Reports, Payroll, or Overtime modules.
   * Directly hydrates the fetched attendance slice without firing a redundant full 18-endpoint sync.
   */
  const ensureFullAttendanceHistory = async () => {
    if (fullAttendanceLoadedRef.current || fullAttendanceLoadingRef.current || !authService.getToken()) {
      return;
    }
    fullAttendanceLoadingRef.current = true;
    try {
      const result = await supabaseDirect.getAttendanceRecordsWithStatus();
      if (!result.ok) {
        return;
      }
      fullAttendanceLoadedRef.current = true;
      const allRaw = result.rows;
      if (Array.isArray(allRaw) && allRaw.length > 0) {
        const mapped = mapRawAttendanceRows(allRaw, employeesRef.current, leaveRequestsRef.current);
        const nextFp = computeLightweightFingerprint(mapped);
        if (lastSyncFingerprintRef.current['attendance'] !== nextFp) {
          lastSyncFingerprintRef.current['attendance'] = nextFp;
          mergeMappedAttendanceIntoState(mapped);
        }
      }
    } catch (err) {
      console.warn('[HRMSContext] ensureFullAttendanceHistory notice:', err);
    } finally {
      fullAttendanceLoadingRef.current = false;
    }
  };

  // Automatically hydrate full historical attendance when visiting history/reporting/payroll modules
  useEffect(() => {
    if (
      activeModule === 'attendance' ||
      activeModule === 'attendance_log' ||
      activeModule === 'face_attendance' ||
      activeModule === 'payroll' ||
      activeModule === 'reports' ||
      activeModule === 'overtime'
    ) {
      void ensureFullAttendanceHistory();
    }
  }, [activeModule, currentUser.id]);

  useEffect(() => {
    let isCancelled = false;
    let hiddenAtMs = 0;

    // Non-disruptive background refresh every 2 minutes:
    // Paused whenever the tab is hidden, the user is typing in any form field, or a modal is open.
    const syncInterval = setInterval(() => {
      if (!isCancelled && authService.getToken() && !isUserActivelyEditingForm()) {
        void syncAllModulesFromDatabase(false);
      }
    }, 120_000);

    // Gentle sync when returning to a tab that was hidden for >90 seconds (never interrupts active typing/camera)
    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtMs = Date.now();
        return;
      }
      if (!isCancelled && authService.getToken() && hiddenAtMs > 0 && Date.now() - hiddenAtMs > 90_000) {
        hiddenAtMs = 0;
        if (!isUserActivelyEditingForm()) {
          void syncAllModulesFromDatabase(false);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      isCancelled = true;
      clearInterval(syncInterval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const refreshEmployees = async () => {
    await syncAllModulesFromDatabase(false);
  };

  const refreshSettings = async () => {
    await syncAllModulesFromDatabase(false);
  };

  const refreshTasks = async () => {
    await syncAllModulesFromDatabase(false);
  };

  const syncAllWithCloud = async () => {
    await syncAllModulesFromDatabase(false);
  };

  const activeCompanyId = currentUser.company_id || currentUser.companyId || 'company-a';

  const visibleEmployees = useMemo(() => {
    return employees.filter(emp => {
      const empCId = String(emp.company_id || emp.companyId || '').trim();
      if (activeCompanyId === 'company-a') {
        return !empCId || empCId === 'company-a';
      }
      return !empCId || empCId === activeCompanyId;
    });
  }, [employees, activeCompanyId]);

  const visiblePayrollRecords = useMemo(() => {
    // Pre-indexed O(P + A + L + O) payroll calculation:
    // Groups attendance, leaves, loans, rewards, and OT by employee ONCE before the loop
    // and does NOT depend on activeModule, so sidebar tab switches incur 0ms recalculation.
    const companyFiltered = payrollRecords.filter(rec => {
      const recCId = String(rec.company_id || rec.companyId || '').trim();
      if (activeCompanyId === 'company-a') {
        return !recCId || recCId === 'company-a';
      }
      return !recCId || recCId === activeCompanyId;
    });

    if (companyFiltered.length === 0) return companyFiltered;

    const empByKey = new Map<string, Employee>();
    for (const e of employees) {
      if (e.employeeId) empByKey.set(e.employeeId, e);
      if (e.id) empByKey.set(e.id, e);
    }

    const groupByEmpKeys = <T extends { employeeId?: string }>(items: T[]): Map<string, T[]> => {
      const map = new Map<string, T[]>();
      for (const item of items) {
        const k = String(item.employeeId || '').trim().toLowerCase();
        if (!k) continue;
        const arr = map.get(k);
        if (arr) arr.push(item);
        else map.set(k, [item]);
      }
      return map;
    };

    const getEmpSlice = <T,>(map: Map<string, T[]>, emp: Employee | undefined, fallbackEmpId: string): T[] => {
      const k1 = String(emp?.employeeId || fallbackEmpId || '').trim().toLowerCase();
      const k2 = String(emp?.id || '').trim().toLowerCase();
      const a1 = k1 ? map.get(k1) : undefined;
      const a2 = k2 && k2 !== k1 ? map.get(k2) : undefined;
      if (a1 && a2) return [...a1, ...a2];
      return a1 || a2 || [];
    };

    const attByEmp = groupByEmpKeys(attendanceRecords);
    const leavesByEmp = groupByEmpKeys(leaveRequests);
    const loansByEmp = groupByEmpKeys(loanRecords);
    const rewardsByEmp = groupByEmpKeys(employeeRewardRecords);
    const otByEmp = groupByEmpKeys(overtimeRequests);

    const activeAttPolicy = masterAttendancePolicies.find(p => p.status === 'Active');
    const activeDefaultLeavePolicy = masterLeavePolicies.find(p => p.status === 'Active');
    const provisionalLeavePolicy =
      masterLeavePolicies.find(p =>
        p.status === 'Active' && (
          p.applicableEmploymentType === 'Provisional' ||
          p.id === 'LP-MASTER-PROVISIONAL' ||
          p.policyName.toLowerCase().includes('provisional') ||
          p.policyName.toLowerCase().includes('probation')
        )
      ) || activeDefaultLeavePolicy;
    const confirmedLeavePolicy =
      masterLeavePolicies.find(p =>
        p.status === 'Active' && (
          p.applicableEmploymentType === 'Confirmed' ||
          p.id === 'LP-MASTER-CONFIRMED' ||
          (!p.policyName.toLowerCase().includes('provisional') &&
            !p.policyName.toLowerCase().includes('probation'))
        )
      ) || activeDefaultLeavePolicy;

    return companyFiltered
      .filter(rec => {
        const emp = empByKey.get(rec.employeeId);
        if (emp) {
          if (isOwnerOrCEO(emp)) return false;
          if (emp.status && String(emp.status).trim().toLowerCase() !== 'active') return false;
        }
        return true;
      })
      .map(rec => {
        const emp = empByKey.get(rec.employeeId);
        const recMonthNum = resolveMonthNumber(rec.month);
        const recYearNum = Number(rec.year) || 2026;
        const empAtt = getEmpSlice(attByEmp, emp, rec.employeeId);
        const empLeaves = getEmpSlice(leavesByEmp, emp, rec.employeeId);

        // Preserve Paid, Locked, and already-snapshotted Processed payroll records so old payslips NEVER change
        if (
          rec.status === 'Paid' ||
          rec.isLocked ||
          rec.status === 'Sent to Accounts' ||
          Boolean((rec as any).statutorySnapshot)
        ) {
          if (rec.calendarDays !== undefined && rec.paidWeekOffDays !== undefined) {
            return rec;
          }
          const calInfo = calculateCalendarDayPayrollAttendance({
            month: recMonthNum,
            year: recYearNum,
            joiningDate: emp?.joiningDate || emp?.dateOfJoining,
            exitDate: emp?.exitDate || emp?.relievingDate || emp?.lastWorkingDate || emp?.terminationDate,
            weeklyOff: emp?.shiftDetails?.weeklyOff,
            weeklySchedules,
            employeeId: rec.employeeId,
            department: emp?.department || rec.department,
            holidays: holidayPolicies,
            attendanceRecords: empAtt,
            leaveRequests: empLeaves,
            sandwichPolicies,
            explicitLopDays: rec.lopDays ?? rec.unpaidLeaves,
            explicitPaidLeaveDays: rec.paidLeaveDays ?? rec.paidLeaves,
          });
          return {
            ...rec,
            calendarDays: rec.calendarDays ?? calInfo.calendarDays,
            calendarDaysInMonth: rec.calendarDaysInMonth ?? calInfo.calendarDays,
            eligibleDays: rec.eligibleDays ?? calInfo.eligibleDays,
            scheduledWorkingDays: rec.scheduledWorkingDays ?? calInfo.scheduledWorkingDays,
            paidWeekOffDays: rec.paidWeekOffDays ?? calInfo.paidWeekOffDays,
            paidHolidayDays: rec.paidHolidayDays ?? calInfo.paidHolidayDays,
            overlappingHolidayDays: rec.overlappingHolidayDays ?? calInfo.overlappingHolidayDays,
            paidLeaveDays: rec.paidLeaveDays ?? calInfo.paidLeaveDays,
            lopDays: rec.lopDays ?? calInfo.lopDays,
            paidDays: rec.paidDays ?? calInfo.paidDays,
            totalPaidDays: rec.totalPaidDays ?? (rec.paidDays ?? calInfo.totalPaidDays),
          };
        }

        if (!emp) {
          return rec;
        }

        const isEmpProvisional =
          (emp.employmentType as string) === 'Provisional' ||
          (emp.employmentType as string) === 'Probation' ||
          (emp as any).status === 'Probation';
        const empLeavePolicy = isEmpProvisional ? provisionalLeavePolicy : confirmedLeavePolicy;

        const resolvedAttPolicy =
          resolveEffectiveLatePolicy(emp, masterAttendancePolicies).policy || activeAttPolicy;

        let calc: ReturnType<typeof calculateEmployeePayroll>;
        try {
          calc = calculateEmployeePayroll(
            emp,
            empAtt,
            empLeaves,
            getEmpSlice(loansByEmp, emp, rec.employeeId),
            getEmpSlice(rewardsByEmp, emp, rec.employeeId),
            resolvedAttPolicy,
            empLeavePolicy,
            payrollSettingsConfig,
            rec.month || 'November',
            recYearNum,
            shifts,
            {
              overtimeRequests: getEmpSlice(otByEmp, emp, rec.employeeId),
              departmentOtPolicies,
              employeeOtPolicies,
              overtimePolicy,
              holidays: holidayPolicies,
              weeklySchedules,
              sandwichPolicies,
              statutorySettingsHistory,
              priorPayrollRecords: payrollRecords,
              includePaidRequests: true,
            }
          );
        } catch {
          // If an active formula uses WAGES and a custom earning lacks a wage type, preserve the saved record instead of crashing UI
          return rec;
        }

        return {
          ...rec,
          basicSalary: calc.basicSalary,
          allowances: calc.allowances,
          da: calc.da,
          conveyance: calc.conveyance,
          hra: calc.hra,
          withPf: calc.withPf,
          wages: calc.wages,
          fullMonthWages: calc.fullMonthWages,
          statutorySnapshot: calc.statutorySnapshot,
          bonus: calc.bonus,
          attendanceBonus: calc.attendanceBonus || 0,
          rewardEarnings: calc.rewardEarnings,
          overtimeHours: calc.overtimeHours,
          overtimeAmount: calc.overtimeAmount,
          overtimeRate: calc.overtimeRate,
          calendarDays: calc.calendarDays,
          calendarDaysInMonth: calc.calendarDaysInMonth,
          eligibleDays: calc.eligibleDays,
          salaryDivisorUsed: calc.salaryDivisorUsed,
          salaryDivisorMode: calc.salaryDivisorMode,
          grossSalary: calc.grossSalary,
          taxDeduction: calc.statutoryDeductions,
          leaveDeduction: calc.unpaidLeaveDeduction,
          advanceDeduction: calc.advanceDeduction,
          lateAttendanceDeduction: calc.lateAttendanceDeduction,
          epfDeduction: calc.epfDeduction,
          esiDeduction: calc.esiDeduction,
          professionalTax: calc.professionalTax,
          workingDays: calc.workingDays,
          scheduledWorkingDays: calc.scheduledWorkingDays,
          presentDays: calc.presentDays,
          paidWeekOffDays: calc.paidWeekOffDays,
          paidHolidayDays: calc.paidHolidayDays,
          overlappingHolidayDays: calc.overlappingHolidayDays,
          paidLeaveDays: calc.paidLeaveDays,
          lopDays: calc.lopDays,
          paidDays: calc.paidDays,
          totalPaidDays: calc.totalPaidDays,
          pendingAttendanceDays: calc.pendingAttendanceDays,
          paidLeaves: calc.paidLeaves,
          unpaidLeaves: calc.unpaidLeaves,
          totalDeductions: calc.totalDeductions,
          earningsBreakdown: calc.earningsBreakdown,
          deductionsBreakdown: calc.deductionsBreakdown,
          netSalary: calc.netSalary,
        };
      });
  }, [
    payrollRecords,
    activeCompanyId,
    employees,
    attendanceRecords,
    leaveRequests,
    loanRecords,
    employeeRewardRecords,
    masterAttendancePolicies,
    masterLeavePolicies,
    payrollSettingsConfig,
    statutorySettingsHistory,
    shifts,
    overtimeRequests,
    departmentOtPolicies,
    employeeOtPolicies,
    overtimePolicy,
    holidayPolicies,
    weeklySchedules,
    sandwichPolicies,
  ]);

  // Bell feed: shared notifications addressed to this user + this session's local notifications
  const combinedNotifications = useMemo(() => {
    const myKeys = getUserNotificationKeys();
    const persistedRead = getPersistedReadNotifIds();
    const shared = sharedNotifications
      .filter(isSharedNotificationForMe)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .map(n => ({
        ...n,
        title: (n.title || '').replace(/⚠️\s*/g, '').trim(),
        message: (n.message || '').replace(/⚠️\s*/g, '').trim(),
        read: persistedRead.has(n.id) || (n.readBy || []).some(k => myKeys.includes(String(k).toLowerCase())),
        timestamp: formatNotificationTime(n.createdAt)
      }));
    const local = notifications.map(n => ({
      ...n,
      title: (n.title || '').replace(/⚠️\s*/g, '').trim(),
      message: (n.message || '').replace(/⚠️\s*/g, '').trim(),
      read: Boolean(n.read || persistedRead.has(n.id))
    }));
    return [...shared, ...local];
  }, [sharedNotifications, notifications, currentUser]);

  return (
    <HRMSContext.Provider value={{
      currentUser,
      updateCurrentUser,
      switchRole,
      hasPermission,
      permissionMatrix,
      updatePermission,
      activeCompanyId,
      switchCompany,
      employees: visibleEmployees,
      employeesError,
      isEmployeesLoading,
      allEmployees: employees,
      addEmployee,
      updateEmployee,
      deleteEmployee,
      deleteMultipleEmployees,
      refreshEmployees,
      refreshSettings,
      syncAllWithCloud,
      resetEmployeeLogin,
      updateEmployeeLoginStatus,
      changeEmployeePassword,
      attendanceRecords,
      markAttendance,
      applyServerAttendanceRecord,
      attendanceAuditLogs,
      correctAttendanceRecord,
      missedPunchRequests,
      submitMissedPunchRequest,
      approveMissedPunchRequest,
      rejectMissedPunchRequest,
      editAndApproveMissedPunchRequest,
      overtimeRequests,
      submitOtRequest,
      approveOtRequest,
      rejectOtRequest,
      editAndApproveOtRequest,
      deleteOtRequest,
      addManualOtEntry,
      identifyAttendanceOvertime,
      addManualAttendanceRecord,
      departmentOtPolicies,
      updateDepartmentOtPolicy,
      employeeOtPolicies,
      updateEmployeeOtPolicy,
      overtimePolicy,
      updateOvertimePolicy,
      attendancePolicyConfig,
      updateAttendancePolicyConfig,
      attendanceGlobalSettings,
      updateAttendanceGlobalSettings,
      recordEmployeePunch,
      getEmployeeShiftAttendanceState,
      faceLogs,
      addFaceLog,
      leaveRequests,
      applyLeave,
      approveLeave,
      rejectLeave,
      deleteLeaveRequest,
      applyMusterRollPaidLeave,
      clearMusterRollLeaveForDate,
      shifts,
      shiftRequests,
      addShift,
      updateShift,
      deleteShift,
      bulkAssignShift,
      requestShiftChange,
      approveShiftRequest,
      rejectShiftRequest,
      tasks,
      addTask,
      updateTaskStatus,
      deleteTask,
      enhancedTasks,
      refreshTasks,
      createEnhancedTask,
      updateEnhancedTask,
      markTaskViewed,
      markTaskDailyReportsSeen,
      refreshTasksFromServer,
      updateAssigneeProgress,
      closeTask,
      reopenTask,
      addTaskDailyReport,
      updateTaskProcessStatus,
      addTaskComment,
      addTaskAttachment,
      addTaskLink,
      deleteTaskLink,
      convertMOMActionToTask,
      syncMOMTask,
      deleteEnhancedTask,
      taskMasters,
      addTaskMaster,
      updateTaskMaster,
      deleteTaskMaster,
      momMeetings,
      addMOMMeeting,
      escalationRules,
      updateEscalationRule,
      taskWeights,
      updateTaskWeights,
      performanceScores,
      jobOpenings,
      candidates,
      addJobOpening,
      updateJobOpeningStatus,
      deleteJobOpening,
      updateCandidateStage,
      referCandidate,
      reviewReferral,
      expenses,
      addExpense,
      approveExpense,
      deleteExpense,
      notifications: combinedNotifications,
      markNotificationRead,
      markAllNotificationsRead,
      markModuleNotificationsRead,
      addNotification,
      pushSharedNotification,
      sendLeaveReminder,
      payrollRecords: visiblePayrollRecords,
      allPayrollRecords: payrollRecords,
      processPayrollBatch,
      recalculatePayrollBatch,
      updateEmployeeSalaryScheme,
      updatePayrollRecordAdvanceDeduction,
      sendPayrollRecordsToAccounts,
      markPayrollRecordsPaid,
      departments,
      addDepartment,
      updateDepartment,
      deleteDepartment,
      designations,
      addDesignation,
      updateDesignation,
      deleteDesignation,
      canDeleteEmployee,
      canDeleteDepartment,
      canDeleteBranch,
      canDeleteShift,
      canDeleteDesignation,
      branches,
      addBranch,
      updateBranch,
      deleteBranch,
      addDepartmentToBranch,
      removeDepartmentFromBranch,
      assets,
      addAsset,
      updateAsset,
      assignAsset,
      deleteAsset,
      searchQuery,
      setSearchQuery,
      activeModule,
      setActiveModule,
      activeSettingsTab,
      setActiveSettingsTab,
      resetToDashboard,
      isInitialDataLoading,
      ensureFullAttendanceHistory,
      workflowFormat,
      setWorkflowFormat,
      geofenceConfig,
      updateGeofenceConfig,
      isGeofenceAdmin,
      leavePolicies,
      addLeavePolicy,
      updateLeavePolicy,
      deleteLeavePolicy,
      holidayPolicies,
      addHolidayPolicy,
      updateHolidayPolicy,
      deleteHolidayPolicy,
      attendancePolicies,
      addAttendancePolicy,
      updateAttendancePolicy,
      deleteAttendancePolicy,
      weeklySchedules,
      addWeeklySchedule,
      updateWeeklySchedule,
      deleteWeeklySchedule,
      attendanceConfig,
      updateAttendanceConfig,
      policyDocuments,
      addPolicyDocument,
      updatePolicyDocument,
      deletePolicyDocument,
      businessSettings,
      updateBusinessSettings,
      grades,
      addGrade,
      updateGrade,
      deleteGrade,
      employmentTypes,
      addEmploymentType,
      updateEmploymentType,
      deleteEmploymentType,
      employeeCategories,
      addEmployeeCategory,
      updateEmployeeCategory,
      deleteEmployeeCategory,
      employeeConfig,
      updateEmployeeConfig,
      approvalWorkflows,
      addApprovalWorkflow,
      updateApprovalWorkflow,
      deleteApprovalWorkflow,
      notificationTriggers,
      updateNotificationTrigger,
      generalSystemConfig,
      updateGeneralSystemConfig,
      integrationsConfig,
      updateIntegrationsConfig,

      // 5 New Settings Modules & Dynamic Policy Engine
      companyInfo,
      updateCompanyInfo,
      companyBranches,
      addCompanyBranch,
      updateCompanyBranch,
      deleteCompanyBranch,
      orgStructure,
      updateOrgStructure,
      editDepartment,
      removeOrgDepartment,
      editDesignation,
      removeOrgDesignation,
      editEmploymentType,
      removeOrgEmploymentType,
      editWorkLocation,
      removeOrgWorkLocation,
      loadCompanyPreset,
      masterAttendancePolicies,
      addMasterAttendancePolicy,
      updateMasterAttendancePolicy,
      archiveMasterAttendancePolicy,
      toggleMasterAttendancePolicyStatus,
      deleteMasterAttendancePolicy,
      attendanceCorrections,
      submitAttendanceCorrection,
      reviewAttendanceCorrection,
      masterLeavePolicies,
      addMasterLeavePolicy,
      updateMasterLeavePolicy,
      archiveMasterLeavePolicy,
      toggleMasterLeavePolicyStatus,
      deleteMasterLeavePolicy,
      resetMasterLeavePoliciesToDefault,
      sandwichPolicies,
      sandwichAuditLogs,
      createSandwichPolicy,
      updateSandwichPolicy,
      archiveSandwichPolicy,
      toggleSandwichPolicyStatus,
      deleteSandwichPolicy,
      overrideSandwichCalculation,
      computeSandwichCalculation,
      addSandwichAuditLog,
      payrollSettingsConfig,
      statutorySettingsHistory,
      refreshStatutorySettings,
      updatePayrollSettingsConfig,
      toggleSalaryComponent,
      rewardPolicies,
      addRewardPolicy,
      updateRewardPolicy,
      archiveRewardPolicy,
      deleteRewardPolicy,
      toggleRewardPolicyStatus,
      employeeRewardRecords,
      grantRewardToEmployee,
      policyAuditLogs,
      addPolicyAuditLog,

      // Advance Salary / Loan Management
      loanPolicies,
      activeLoanPolicy,
      createLoanPolicy,
      updateLoanPolicy,
      deleteLoanPolicy,
      loanRecords,
      loanRecordsLoading,
      loanRecordsError,
      loanSummary,
      refreshLoanRecords,
      submitLoanRequest,
      reviewLoanRequest,
      disburseLoan,
      recordManualRepayment,
      calculateEmployeeLoanEligibility,

      // Field Duty & GPS Live Tracking
      fieldAssignments,
      tripSessions,
      trackingAlerts,
      liveTrackingRuntimeState,
      createFieldAssignment,
      updateFieldAssignment,
      cancelFieldAssignment,
      startTrip,
      adoptServerTrackingSession,
      finalizeServerTrackingSession,
      recordLocationPoint,
      endTrip,
      fieldCheckIn,
      fieldCheckOut,
      resolveTrackingAlert,
      getTodayFieldAssignment,
      refreshTrackingData,
      applyLiveTrackingEvent
    }}>
      {children}
    </HRMSContext.Provider>
  );
};

export const useHRMS = () => {
  const context = useContext(HRMSContext);
  if (!context) {
    throw new Error('useHRMS must be used within a HRMSProvider');
  }
  return context;
};
