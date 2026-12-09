import { Employee, AttendanceRecord, TaskItemEnhanced } from '../../types/hrms';
import { getMonthInfo } from '../../utils/monthUtils';

// ========================================================
// 1. CONFIGURABLE PERFORMANCE SCORING WEIGHTS
// ========================================================
export interface PerformanceScoringConfig {
  nonSales: {
    attendanceWeight: number;      // 0.30 (30%)
    taskCompletionWeight: number;  // 0.40 (40%)
    onTimeCompletionWeight: number;// 0.30 (30%)
  };
  sales: {
    attendanceWeight: number;      // 0.20 (20%)
    taskCompletionWeight: number;  // 0.20 (20%)
    onTimeCompletionWeight: number;// 0.10 (10%)
    salesTargetWeight: number;     // 0.50 (50%)
  };
}

export const DEFAULT_PERFORMANCE_WEIGHTS: PerformanceScoringConfig = {
  nonSales: {
    attendanceWeight: 0.30,
    taskCompletionWeight: 0.40,
    onTimeCompletionWeight: 0.30
  },
  sales: {
    attendanceWeight: 0.20,
    taskCompletionWeight: 0.20,
    onTimeCompletionWeight: 0.10,
    salesTargetWeight: 0.50
  }
};

// ========================================================
// 2. STATUS TIERS PER SPECIFICATION
// ========================================================
export type PerformanceStatusTier = 'Excellent' | 'Good' | 'Average' | 'Needs Attention' | 'Pending Data';

export interface PerformanceStatusInfo {
  tier: PerformanceStatusTier;
  color: string;
  bg: string;
  borderColor: string;
}

export const getPerformanceStatus = (score: number, hasRecords: boolean = true): PerformanceStatusInfo => {
  if (!hasRecords || score === 0) {
    return { tier: 'Pending Data', color: '#64748B', bg: '#F1F5F9', borderColor: '#E2E8F0' };
  }
  if (score >= 90) {
    return { tier: 'Excellent', color: '#15803D', bg: '#DCFCE7', borderColor: '#86EFAC' };
  }
  if (score >= 80) {
    return { tier: 'Good', color: '#0E7490', bg: '#ECFEFF', borderColor: '#A5F3FC' };
  }
  if (score >= 70) {
    return { tier: 'Average', color: '#D97706', bg: '#FEF3C7', borderColor: '#FDE68A' };
  }
  return { tier: 'Needs Attention', color: '#B91C1C', bg: '#FEE2E2', borderColor: '#FECACA' };
};

// ========================================================
// 3. SOLAR SALES DATA MODEL (Dynamic / Extensible)
// ========================================================
export interface EmployeeSalesMetric {
  employeeId: string;
  employeeName: string;
  designation: string;
  monthlyTarget: number;    // in ₹
  monthlyAchieved: number;  // in ₹
  achievementRate: number;  // in %
}

export const SALES_TEAM_METRICS: EmployeeSalesMetric[] = [];

export const COMPANY_SALES_SUMMARY = {
  totalTarget: 0,
  totalAchieved: 0,
  achievementRate: 0
};

// ========================================================
// 4. COMPUTED EMPLOYEE PERFORMANCE PROFILE
// ========================================================
export interface ComputedEmployeePerformance {
  employeeId: string;
  name: string;
  department: string;
  designation: string;
  avatar?: string;
  isSales: boolean;
  
  // Base KPIs
  attendanceRate: number;        // in %
  taskCompletionRate: number;    // in %
  onTimeCompletionRate: number;  // in %
  salesTargetRate: number | null;// in % or null for non-sales
  salesTargetAmount?: number;
  salesAchievedAmount?: number;

  // Task count breakdown
  tasksTotal: number;
  tasksCompleted: number;
  tasksPending: number;
  tasksOverdue: number;

  // Attendance breakdown
  presentDays: number;
  absentDays: number;
  leaveDays: number;
  lateDays: number;
  onTimeAttendanceRate: number; // in %

  // Overall Performance Score (0 - 100)
  overallScore: number;
  status: PerformanceStatusInfo;

  // Dynamic monthly trend for bar chart
  monthlyTrend: {
    month: string;
    fullName: string;
    score: number;
    kpiRate: number;
    attendanceRate: number;
    kriScore: number;
  }[];
}

export interface DepartmentPerformanceSummary {
  department: string;
  employeeCount: number;
  averageScore: number;
  attendanceRate: number;
  onTimeRate: number;
  taskCompletionRate: number;
  status: PerformanceStatusInfo;
}

export interface CompanyPerformanceSummary {
  overallScore: number;
  averageAttendance: number;
  taskCompletionRate: number;
  salesTargetAchievement: number;
  activeEmployeeCount: number;

  // Attendance breakdown
  attendanceBreakdown: {
    presentPercent: number;
    absentPercent: number;
    leavePercent: number;
    latePercent: number;
    totalLogs: number;
  };

  // Task breakdown
  taskBreakdown: {
    totalTasks: number;
    completed: number;
    pending: number;
    overdue: number;
    completionPercent: number;
  };

  // Department scores
  departmentPerformances: DepartmentPerformanceSummary[];

  // Dynamic monthly trend for bar chart
  monthlyTrend: {
    month: string;
    fullName: string;
    score: number;
    kpiRate: number;
    attendanceRate: number;
    kriScore: number;
  }[];

  // Quick insights
  topPerformer: ComputedEmployeePerformance | null;
  bestDepartment: DepartmentPerformanceSummary | null;
  needsAttentionCount: number;
  overdueTasksCount: number;
  departmentOptions?: string[];
}

// ========================================================
// 5. PERIOD / DATE FILTERING HELPERS
// ========================================================
const MONTH_NAMES_MAP: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

export const extractYearMonth = (rawDate?: string | null): string | null => {
  if (!rawDate) return null;
  const trimmed = String(rawDate).trim();
  if (!trimmed) return null;

  // ISO / YYYY-MM-DD...
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})/);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthNum = Number(isoMatch[2]);
    if (monthNum >= 1 && monthNum <= 12) {
      return `${year}-${String(monthNum).padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const monthNum = Number(dmyMatch[2]);
    const year = dmyMatch[3];
    if (monthNum >= 1 && monthNum <= 12) {
      return `${year}-${String(monthNum).padStart(2, '0')}`;
    }
  }

  return null;
};

export const resolvePeriodMonthKeys = (selectedPeriod?: string): string[] | null => {
  if (!selectedPeriod) return null;
  const normalized = String(selectedPeriod).trim().toLowerCase();
  if (!normalized || normalized === 'all') return null;

  // Quarter format: "Q4 2026"
  const quarterMatch = normalized.match(/^q([1-4])\s+(\d{4})$/);
  if (quarterMatch) {
    const q = Number(quarterMatch[1]);
    const year = quarterMatch[2];
    const startMonth = (q - 1) * 3 + 1;
    return [
      `${year}-${String(startMonth).padStart(2, '0')}`,
      `${year}-${String(startMonth + 1).padStart(2, '0')}`,
      `${year}-${String(startMonth + 2).padStart(2, '0')}`,
    ];
  }

  // Month Year format: "December 2026" or "Dec 2026"
  const monthYearMatch = normalized.match(/^([a-z]+)\s+(\d{4})$/);
  if (monthYearMatch) {
    const monthNum = MONTH_NAMES_MAP[monthYearMatch[1]];
    const year = monthYearMatch[2];
    if (monthNum) return [`${year}-${monthNum}`];
  }

  // Direct YYYY-MM
  const directKey = extractYearMonth(normalized);
  return directKey ? [directKey] : null;
};

export const getRollingMonthWindow = (count = 8): { month: string; fullName: string; key: string }[] => {
  const cur = getMonthInfo();
  const windowList: { month: string; fullName: string; key: string }[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(cur.year, cur.monthIndex - i, 15, 12, 0, 0);
    const info = getMonthInfo(d);
    windowList.push({
      month: info.monthShort,
      fullName: info.fullLabel,
      key: info.monthKey,
    });
  }
  return windowList;
};

const filterAttendanceByMonthKeys = (
  records: AttendanceRecord[],
  monthKeys: string[] | null
): AttendanceRecord[] => {
  if (!monthKeys || monthKeys.length === 0) return records || [];
  const allowed = new Set(monthKeys);
  return (records || []).filter((r) => {
    const ym = extractYearMonth(r.shiftDate || r.date);
    return ym ? allowed.has(ym) : false;
  });
};

const filterTasksByMonthKeys = (
  tasks: TaskItemEnhanced[],
  monthKeys: string[] | null
): TaskItemEnhanced[] => {
  if (!monthKeys || monthKeys.length === 0) return tasks || [];
  const allowed = new Set(monthKeys);
  return (tasks || []).filter((t) => {
    const ym = extractYearMonth(t.dueDate || t.startDate || t.createdAt);
    return ym ? allowed.has(ym) : false;
  });
};

// ========================================================
// 6. CALCULATION ENGINE LOGIC
// ========================================================

const computeEmployeePeriodMetrics = (
  emp: Employee,
  attendanceRecords: AttendanceRecord[],
  enhancedTasks: TaskItemEnhanced[],
  weights: PerformanceScoringConfig = DEFAULT_PERFORMANCE_WEIGHTS
) => {
  const targetEmpCode = (emp.employeeId || '').trim().toLowerCase();
  const targetEmpUuid = (emp.id || '').trim().toLowerCase();

  // 1. Attendance calculation strictly from real working-day attendance records
  const empAttLogs = (attendanceRecords || []).filter((a) => {
    const recEmpId = (a.employeeId || '').trim().toLowerCase();
    return Boolean(recEmpId && (recEmpId === targetEmpCode || (targetEmpUuid && recEmpId === targetEmpUuid)));
  });

  let presentDays = 0;
  let absentDays = 0;
  let leaveDays = 0;
  let lateDays = 0;

  empAttLogs.forEach(log => {
    if (log.status === 'Present' || log.status === 'Late' || log.status === 'Work From Home') {
      presentDays++;
    } else if (log.status === 'Absent') {
      absentDays++;
    } else if (log.status === 'On Leave' || log.status === 'Half Day') {
      leaveDays++;
    }

    if (log.status === 'Late' || (log.lateStatus && log.lateStatus.includes('Late'))) {
      lateDays++;
    }
  });

  const countableLogs = presentDays + absentDays + leaveDays;
  let attendanceRate = countableLogs > 0
    ? Math.round(((presentDays + (leaveDays * 0.5)) / countableLogs) * 100)
    : 0;
  if (attendanceRate > 100) attendanceRate = 100;

  const onTimeAttendanceRate = countableLogs > 0
    ? Math.round((Math.max(0, presentDays - lateDays) / countableLogs) * 100)
    : 0;

  // 2. Task metrics strictly from assigned tasks
  const assignedTasks = (enhancedTasks || []).filter((t) => {
    const respId = (t.responsiblePersonId || '').trim().toLowerCase();
    if (respId && (respId === targetEmpCode || (targetEmpUuid && respId === targetEmpUuid))) {
      return true;
    }
    return Boolean(
      t.assignees?.some((a) => {
        const aId = (a.employeeId || '').trim().toLowerCase();
        return Boolean(aId && (aId === targetEmpCode || (targetEmpUuid && aId === targetEmpUuid)));
      })
    );
  });

  const tasksTotal = assignedTasks.length;
  let tasksCompleted = 0;
  let tasksPending = 0;
  let tasksOverdue = 0;
  let onTimeTasks = 0;

  const todayStr = getMonthInfo().todayStr;

  assignedTasks.forEach(task => {
    const assignee = task.assignees?.find((a) => {
      const aId = (a.employeeId || '').trim().toLowerCase();
      return Boolean(aId && (aId === targetEmpCode || (targetEmpUuid && aId === targetEmpUuid)));
    });
    const isDone = assignee?.individualStatus === 'Completed' || task.overallStatus === 'COMPLETED' || task.overallStatus === 'CLOSED';
    const isTaskOverdue = task.dueDate ? (task.dueDate < todayStr && task.overallStatus !== 'COMPLETED' && task.overallStatus !== 'CLOSED') : false;

    if (isDone) {
      tasksCompleted++;
      if (!isTaskOverdue) onTimeTasks++;
    } else {
      tasksPending++;
      if (isTaskOverdue) tasksOverdue++;
    }
  });

  const taskCompletionRate = tasksTotal > 0 ? Math.round((tasksCompleted / tasksTotal) * 100) : 0;
  const onTimeCompletionRate = tasksCompleted > 0
    ? Math.round((onTimeTasks / tasksCompleted) * 100)
    : 0;

  // 3. Score formula strictly from actual records
  let overallScore = 0;
  const hasAttendance = countableLogs > 0;
  const hasTasks = tasksTotal > 0;

  if (hasAttendance && hasTasks) {
    overallScore = Math.round(
      (attendanceRate * weights.nonSales.attendanceWeight) +
      (taskCompletionRate * weights.nonSales.taskCompletionWeight) +
      (onTimeCompletionRate * weights.nonSales.onTimeCompletionWeight)
    );
  } else if (hasAttendance && !hasTasks) {
    overallScore = attendanceRate;
  } else if (!hasAttendance && hasTasks) {
    overallScore = Math.round((taskCompletionRate * 0.6) + (onTimeCompletionRate * 0.4));
  }

  overallScore = Math.max(0, Math.min(100, overallScore));
  const status = getPerformanceStatus(overallScore, hasAttendance || hasTasks);

  return {
    attendanceRate,
    onTimeAttendanceRate,
    taskCompletionRate,
    onTimeCompletionRate,
    tasksTotal,
    tasksCompleted,
    tasksPending,
    tasksOverdue,
    presentDays,
    absentDays,
    leaveDays,
    lateDays,
    overallScore,
    status,
  };
};

/**
 * Calculates a single employee's performance based on real attendance & tasks for a period
 */
export const calculateSingleEmployeePerformance = (
  emp: Employee,
  attendanceRecords: AttendanceRecord[],
  enhancedTasks: TaskItemEnhanced[],
  weights: PerformanceScoringConfig = DEFAULT_PERFORMANCE_WEIGHTS,
  selectedPeriod?: string
): ComputedEmployeePerformance => {
  if (!emp) {
    return {
      employeeId: '',
      name: '',
      department: '',
      designation: '',
      isSales: false,
      attendanceRate: 0,
      taskCompletionRate: 0,
      onTimeCompletionRate: 0,
      salesTargetRate: null,
      tasksTotal: 0,
      tasksCompleted: 0,
      tasksPending: 0,
      tasksOverdue: 0,
      presentDays: 0,
      absentDays: 0,
      leaveDays: 0,
      lateDays: 0,
      onTimeAttendanceRate: 0,
      overallScore: 0,
      status: getPerformanceStatus(0, false),
      monthlyTrend: []
    };
  }

  const isSales = emp.department?.toLowerCase() === 'sales';
  const periodKeys = resolvePeriodMonthKeys(selectedPeriod);
  const periodAtt = filterAttendanceByMonthKeys(attendanceRecords, periodKeys);
  const periodTasks = filterTasksByMonthKeys(enhancedTasks, periodKeys);
  const metrics = computeEmployeePeriodMetrics(emp, periodAtt, periodTasks, weights);

  const monthWindow = getRollingMonthWindow(8);
  const monthlyTrend = monthWindow.map((m) => {
    const mAtt = filterAttendanceByMonthKeys(attendanceRecords, [m.key]);
    const mTasks = filterTasksByMonthKeys(enhancedTasks, [m.key]);
    const mMetrics = computeEmployeePeriodMetrics(emp, mAtt, mTasks, weights);
    return {
      month: m.month,
      fullName: m.fullName,
      score: mMetrics.overallScore,
      kpiRate: mMetrics.taskCompletionRate,
      attendanceRate: mMetrics.attendanceRate,
      kriScore: mMetrics.overallScore,
    };
  });

  return {
    employeeId: emp.employeeId,
    name: `${emp.firstName} ${emp.lastName}`.trim(),
    department: emp.department || 'General',
    designation: emp.designation || 'Staff',
    avatar: emp.avatar,
    isSales,
    attendanceRate: metrics.attendanceRate,
    taskCompletionRate: metrics.taskCompletionRate,
    onTimeCompletionRate: metrics.onTimeCompletionRate,
    salesTargetRate: null,
    tasksTotal: metrics.tasksTotal,
    tasksCompleted: metrics.tasksCompleted,
    tasksPending: metrics.tasksPending,
    tasksOverdue: metrics.tasksOverdue,
    presentDays: metrics.presentDays,
    absentDays: metrics.absentDays,
    leaveDays: metrics.leaveDays,
    lateDays: metrics.lateDays,
    onTimeAttendanceRate: metrics.onTimeAttendanceRate,
    overallScore: metrics.overallScore,
    status: metrics.status,
    monthlyTrend
  };
};

const aggregateCompanySummaryForEmployees = (
  scopedEmps: Employee[],
  periodAtt: AttendanceRecord[],
  periodTasks: TaskItemEnhanced[],
  distinctDepts: string[],
  weights: PerformanceScoringConfig,
  allAttendance: AttendanceRecord[],
  allTasks: TaskItemEnhanced[],
  allDepartmentNames: string[]
): {
  employeeProfiles: ComputedEmployeePerformance[];
  companySummary: CompanyPerformanceSummary;
} => {
  const employeeProfiles = scopedEmps.map(emp => {
    const metrics = computeEmployeePeriodMetrics(emp, periodAtt, periodTasks, weights);
    return {
      employeeId: emp.employeeId,
      name: `${emp.firstName} ${emp.lastName}`.trim(),
      department: emp.department || 'General',
      designation: emp.designation || 'Staff',
      avatar: emp.avatar,
      isSales: emp.department?.toLowerCase() === 'sales',
      attendanceRate: metrics.attendanceRate,
      taskCompletionRate: metrics.taskCompletionRate,
      onTimeCompletionRate: metrics.onTimeCompletionRate,
      salesTargetRate: null as number | null,
      tasksTotal: metrics.tasksTotal,
      tasksCompleted: metrics.tasksCompleted,
      tasksPending: metrics.tasksPending,
      tasksOverdue: metrics.tasksOverdue,
      presentDays: metrics.presentDays,
      absentDays: metrics.absentDays,
      leaveDays: metrics.leaveDays,
      lateDays: metrics.lateDays,
      onTimeAttendanceRate: metrics.onTimeAttendanceRate,
      overallScore: metrics.overallScore,
      status: metrics.status,
      monthlyTrend: [] as ComputedEmployeePerformance['monthlyTrend'],
    };
  });

  const empsWithScore = employeeProfiles.filter(e => e.overallScore > 0);
  const overallScore = empsWithScore.length > 0
    ? Math.round(empsWithScore.reduce((sum, e) => sum + e.overallScore, 0) / empsWithScore.length)
    : 0;

  const empsWithAtt = employeeProfiles.filter(e => (e.presentDays + e.absentDays + e.leaveDays) > 0);
  const averageAttendance = empsWithAtt.length > 0
    ? Math.round(empsWithAtt.reduce((sum, e) => sum + e.attendanceRate, 0) / empsWithAtt.length)
    : 0;

  const empsWithTasks = employeeProfiles.filter(e => e.tasksTotal > 0);
  const taskCompletionRate = empsWithTasks.length > 0
    ? Math.round(empsWithTasks.reduce((sum, e) => sum + e.taskCompletionRate, 0) / empsWithTasks.length)
    : 0;

  const totalPresent = employeeProfiles.reduce((sum, e) => sum + e.presentDays, 0);
  const totalAbsent = employeeProfiles.reduce((sum, e) => sum + e.absentDays, 0);
  const totalLeave = employeeProfiles.reduce((sum, e) => sum + e.leaveDays, 0);
  const totalLate = employeeProfiles.reduce((sum, e) => sum + e.lateDays, 0);
  const totalLogs = totalPresent + totalAbsent + totalLeave;

  const attendanceBreakdown = {
    presentPercent: totalLogs > 0 ? Math.round((totalPresent / totalLogs) * 100) : 0,
    absentPercent: totalLogs > 0 ? Math.round((totalAbsent / totalLogs) * 100) : 0,
    leavePercent: totalLogs > 0 ? Math.round((totalLeave / totalLogs) * 100) : 0,
    latePercent: totalLogs > 0 ? Math.round((totalLate / totalLogs) * 100) : 0,
    totalLogs
  };

  const totalTasks = employeeProfiles.reduce((sum, e) => sum + e.tasksTotal, 0);
  const completedTasks = employeeProfiles.reduce((sum, e) => sum + e.tasksCompleted, 0);
  const pendingTasks = employeeProfiles.reduce((sum, e) => sum + e.tasksPending, 0);
  const overdueTasks = employeeProfiles.reduce((sum, e) => sum + e.tasksOverdue, 0);

  const taskBreakdown = {
    totalTasks,
    completed: completedTasks,
    pending: pendingTasks,
    overdue: overdueTasks,
    completionPercent: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0
  };

  const departmentPerformances: DepartmentPerformanceSummary[] = distinctDepts.map(deptName => {
    const deptEmployees = employeeProfiles.filter(
      e => e.department.toLowerCase() === deptName.toLowerCase()
    );

    if (deptEmployees.length > 0) {
      const avgScore = Math.round(deptEmployees.reduce((s, e) => s + e.overallScore, 0) / deptEmployees.length);
      const avgAtt = Math.round(deptEmployees.reduce((s, e) => s + e.attendanceRate, 0) / deptEmployees.length);
      const avgOnTime = Math.round(deptEmployees.reduce((s, e) => s + e.onTimeAttendanceRate, 0) / deptEmployees.length);
      const avgTask = Math.round(deptEmployees.reduce((s, e) => s + e.taskCompletionRate, 0) / deptEmployees.length);

      return {
        department: deptName,
        employeeCount: deptEmployees.length,
        averageScore: avgScore,
        attendanceRate: avgAtt,
        onTimeRate: avgOnTime,
        taskCompletionRate: avgTask,
        status: getPerformanceStatus(avgScore, avgScore > 0 || avgAtt > 0 || avgTask > 0)
      };
    }

    return {
      department: deptName,
      employeeCount: 0,
      averageScore: 0,
      attendanceRate: 0,
      onTimeRate: 0,
      taskCompletionRate: 0,
      status: getPerformanceStatus(0, false)
    };
  });

  // Real dynamic monthly progression across the rolling 8-month window for the active scope
  const monthWindow = getRollingMonthWindow(8);
  const monthlyTrend = monthWindow.map(m => {
    const mAtt = filterAttendanceByMonthKeys(allAttendance, [m.key]);
    const mTasks = filterTasksByMonthKeys(allTasks, [m.key]);
    const mMetrics = scopedEmps.map(emp => computeEmployeePeriodMetrics(emp, mAtt, mTasks, weights));

    const mWithScore = mMetrics.filter(x => x.overallScore > 0);
    const mScore = mWithScore.length > 0
      ? Math.round(mWithScore.reduce((s, x) => s + x.overallScore, 0) / mWithScore.length)
      : 0;

    const mWithAtt = mMetrics.filter(x => (x.presentDays + x.absentDays + x.leaveDays) > 0);
    const mAttRate = mWithAtt.length > 0
      ? Math.round(mWithAtt.reduce((s, x) => s + x.attendanceRate, 0) / mWithAtt.length)
      : 0;

    const mTasksTotal = mMetrics.reduce((s, x) => s + x.tasksTotal, 0);
    const mTasksDone = mMetrics.reduce((s, x) => s + x.tasksCompleted, 0);
    const mKpiRate = mTasksTotal > 0 ? Math.round((mTasksDone / mTasksTotal) * 100) : 0;

    return {
      month: m.month,
      fullName: m.fullName,
      score: mScore,
      kpiRate: mKpiRate,
      attendanceRate: mAttRate,
      kriScore: mScore,
    };
  });

  // Attach shared trend shape for completeness on employeeProfiles
  const sharedMonthTrend = monthlyTrend;
  employeeProfiles.forEach(p => {
    const empRecord = scopedEmps.find(e => e.employeeId === p.employeeId);
    if (empRecord) {
      p.monthlyTrend = monthWindow.map(m => {
        const mAtt = filterAttendanceByMonthKeys(allAttendance, [m.key]);
        const mTasks = filterTasksByMonthKeys(allTasks, [m.key]);
        const mm = computeEmployeePeriodMetrics(empRecord, mAtt, mTasks, weights);
        return {
          month: m.month,
          fullName: m.fullName,
          score: mm.overallScore,
          kpiRate: mm.taskCompletionRate,
          attendanceRate: mm.attendanceRate,
          kriScore: mm.overallScore,
        };
      });
    } else {
      p.monthlyTrend = sharedMonthTrend;
    }
  });

  const sortedProfiles = [...employeeProfiles].filter(e => e.overallScore > 0).sort((a, b) => b.overallScore - a.overallScore);
  const topPerformer = sortedProfiles[0] || (employeeProfiles[0] || null);
  const sortedDepts = [...departmentPerformances].filter(d => d.employeeCount > 0).sort((a, b) => b.averageScore - a.averageScore);
  const bestDepartment = sortedDepts[0] || null;
  const needsAttentionCount = employeeProfiles.filter(e => e.overallScore > 0 && e.overallScore < 70).length;

  return {
    employeeProfiles,
    companySummary: {
      overallScore,
      averageAttendance,
      taskCompletionRate,
      salesTargetAchievement: 0,
      activeEmployeeCount: scopedEmps.length,
      attendanceBreakdown,
      taskBreakdown,
      departmentPerformances,
      monthlyTrend,
      topPerformer,
      bestDepartment,
      needsAttentionCount,
      overdueTasksCount: taskBreakdown.overdue,
      departmentOptions: allDepartmentNames,
    }
  };
};

/**
 * Computes scoped employee and company-wide performance summaries for CEO / HR
 */
export const calculateCompanyPerformance = (
  employees: Employee[],
  attendanceRecords: AttendanceRecord[],
  enhancedTasks: TaskItemEnhanced[],
  configuredDepartments: string[] = [],
  weights: PerformanceScoringConfig = DEFAULT_PERFORMANCE_WEIGHTS,
  selectedPeriod?: string,
  selectedDepartment: string = 'ALL'
): {
  employeeProfiles: ComputedEmployeePerformance[];
  companySummary: CompanyPerformanceSummary;
} => {
  const activeEmps = (employees || []).filter(e => e.status === 'Active');

  const allEmployeeDepts = Array.from(new Set(
    activeEmps
      .filter(e => e.employeeId !== 'EMP-000')
      .map(e => (e.department || '').trim())
      .filter(Boolean)
  ));
  const allDepartmentNames = (configuredDepartments && configuredDepartments.length > 0)
    ? Array.from(new Set([
        ...configuredDepartments.map(d => (d || '').trim()).filter(Boolean),
        ...allEmployeeDepts
      ]))
    : allEmployeeDepts;

  const deptFilterNorm = String(selectedDepartment || 'ALL').trim().toLowerCase();
  const isAllDepts = !deptFilterNorm || deptFilterNorm === 'all';

  const scopedEmps = isAllDepts
    ? activeEmps
    : activeEmps.filter(e => (e.department || '').trim().toLowerCase() === deptFilterNorm);

  const distinctDepts = isAllDepts
    ? allDepartmentNames
    : allDepartmentNames.filter(d => d.toLowerCase() === deptFilterNorm);

  const periodKeys = resolvePeriodMonthKeys(selectedPeriod);
  const periodAtt = filterAttendanceByMonthKeys(attendanceRecords, periodKeys);
  const periodTasks = filterTasksByMonthKeys(enhancedTasks, periodKeys);

  return aggregateCompanySummaryForEmployees(
    scopedEmps,
    periodAtt,
    periodTasks,
    distinctDepts.length > 0 ? distinctDepts : (isAllDepts ? [] : [selectedDepartment]),
    weights,
    attendanceRecords,
    enhancedTasks,
    allDepartmentNames
  );
};
