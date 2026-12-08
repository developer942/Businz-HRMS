import React, { useState, useMemo, useEffect } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { AttendancePolicy } from '../../types/settings';
import { GPSGeofenceSettings } from './GPSGeofenceSettings';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  DEFAULT_ATTENDANCE_TIMEZONE,
  formatTime24To12,
  normalizeAttendanceDayStartTime,
} from '../../services/attendanceDayEngine';
import {
  fetchAttendanceSettings,
  updateAttendanceSettingsApi,
} from '../../services/attendanceApi';
import {
  Clock,
  CalendarCheck,
  Calendar,
  Plus,
  Edit3,
  Trash2,
  AlertTriangle,
  ShieldCheck,
  MapPin,
  Sliders,
  X,
  Users,
  Building,
  Briefcase,
  Bell
} from 'lucide-react';
import { OvertimePolicySettings } from './OvertimePolicySettings';
import { WeekOffCalendarSettings } from './WeekOffCalendarSettings';

// Clean Accessible Pill Switch (matches Leave Management & Design System)
const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (val: boolean) => void;
  tone?: 'teal' | 'amber' | 'red';
  ariaLabel?: string;
  disabled?: boolean;
}> = ({ checked, onChange, tone = 'teal', ariaLabel, disabled = false }) => {
  const toneClass = tone === 'amber' ? ' is-amber' : tone === 'red' ? ' is-red' : '';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`lm-switch-track${toneClass}${checked ? ' is-on' : ''}`}
      style={{
        border: 'none',
        padding: 0,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <span className="lm-switch-thumb" />
    </button>
  );
};

export const AttendanceTimeSettings: React.FC = () => {
  const {
    masterAttendancePolicies,
    addMasterAttendancePolicy,
    updateMasterAttendancePolicy,
    toggleMasterAttendancePolicyStatus,
    deleteMasterAttendancePolicy,
    shifts,
    departments,
    employees,
    currentUser,
    attendanceConfig,
    updateAttendanceConfig
  } = useHRMS();

  const [dayStartTimeInput, setDayStartTimeInput] = useState<string>(() =>
    normalizeAttendanceDayStartTime(attendanceConfig?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME)
  );
  const [isSavingDayCycle, setIsSavingDayCycle] = useState<boolean>(false);
  const [dayCycleFeedback, setDayCycleFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setDayStartTimeInput(
      normalizeAttendanceDayStartTime(attendanceConfig?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME)
    );
  }, [attendanceConfig?.attendanceDayStartTime]);

  useEffect(() => {
    let mounted = true;
    fetchAttendanceSettings().then(srv => {
      if (!mounted || !srv?.attendanceDayStartTime) return;
      const norm = normalizeAttendanceDayStartTime(srv.attendanceDayStartTime);
      setDayStartTimeInput(norm);
      if (norm !== attendanceConfig?.attendanceDayStartTime) {
        updateAttendanceConfig({
          attendanceDayStartTime: norm,
          attendanceTimezone: srv.attendanceTimezone || DEFAULT_ATTENDANCE_TIMEZONE,
        });
      }
    }).catch(() => { });
    return () => { mounted = false; };
  }, []);

  const handleSaveDayCycle = async () => {
    if (!isPrivileged || isSavingDayCycle) return;
    const normalized = normalizeAttendanceDayStartTime(dayStartTimeInput);
    setIsSavingDayCycle(true);
    setDayCycleFeedback(null);
    try {
      await updateAttendanceSettingsApi({
        attendanceDayStartTime: normalized,
        attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
      }).catch(() => null);
      updateAttendanceConfig({
        attendanceDayStartTime: normalized,
        attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
      });
      setDayStartTimeInput(normalized);
      setDayCycleFeedback({
        type: 'success',
        text: `Attendance day cycle updated: ${formatTime24To12(normalized)} to Next Day ${formatTime24To12(normalized)} (Asia/Kolkata).`,
      });
    } catch (err: any) {
      setDayCycleFeedback({
        type: 'error',
        text: err?.message || 'Failed to save attendance day start time.',
      });
    } finally {
      setIsSavingDayCycle(false);
    }
  };

  const userRole = (currentUser?.role as string) || '';
  const isCEO = userRole === 'CEO' ||
    userRole === 'Super Admin' ||
    currentUser?.designation === 'CEO' ||
    currentUser?.employeeId === 'EMP-000' ||
    userRole.toLowerCase().includes('ceo');

  const isHR = userRole === 'HR Admin' ||
    userRole === 'HR Manager' ||
    userRole === 'HR' ||
    userRole.toLowerCase().includes('hr') ||
    currentUser?.department?.toLowerCase().includes('hr');

  const isPrivileged = isCEO || isHR || userRole === 'Management' || userRole === 'Super Admin' || userRole !== 'Employee';
  const [activeSubTab, setActiveSubTab] = useState<'policies' | 'week_off' | 'ot_policies' | 'gps'>('policies');

  // Policy Modal State
  const [isPolicyModalOpen, setIsPolicyModalOpen] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<AttendancePolicy | null>(null);

  // Derivations for multi-select options
  const allShifts = useMemo(() => shifts || [], [shifts]);
  const allDepartmentNames = useMemo(() => {
    return Array.from(new Set(
      (departments || []).map(d => d.name).concat(employees.map(e => e.department)).filter(Boolean)
    ));
  }, [departments, employees]);

  const allDesignationNames = useMemo(() => {
    return Array.from(new Set(
      employees.map(e => e.designation).filter(Boolean)
    ));
  }, [employees]);

  // Exactly 7 Clean Late Policy Fields Form State
  const [formState, setFormState] = useState<{
    policyName: string;
    applicableScope: 'ALL' | 'SHIFT' | 'DEPARTMENT' | 'DESIGNATION' | 'SPECIFIC';
    applicableDepartments: string[];
    applicableDesignations: string[];
    applicableShifts: string[];
    applicableEmployees: string[];
    gracePeriodMinutes: number;
    allowedLateCount: number;
    warningSystemEnabled: boolean;
    halfDayRuleEnabled: boolean;
    halfDayThresholdCount: number;
    lopRuleEnabled: boolean;
    lopThresholdCount: number;
  }>({
    policyName: '',
    applicableScope: 'ALL',
    applicableDepartments: [],
    applicableDesignations: [],
    applicableShifts: [],
    applicableEmployees: [],
    gracePeriodMinutes: 10,
    allowedLateCount: 3,
    warningSystemEnabled: true,
    halfDayRuleEnabled: true,
    halfDayThresholdCount: 4,
    lopRuleEnabled: true,
    lopThresholdCount: 6
  });

  // Conflict Detection across active policies (Precedence: Specific Staff > Shift > Designation > Dept > All)
  const conflictingPolicyIds = useMemo(() => {
    const active = masterAttendancePolicies.filter(p => p.status === 'Active');
    const conflicts = new Set<string>();

    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const p1 = active[i];
        const p2 = active[j];

        const p1All = (!p1.applicableEmployees || p1.applicableEmployees === 'ALL') &&
          (!p1.applicableDepartments || p1.applicableDepartments === 'ALL') &&
          (!p1.applicableDesignations || p1.applicableDesignations === 'ALL') &&
          (!p1.applicableShifts || p1.applicableShifts === 'ALL');
        const p2All = (!p2.applicableEmployees || p2.applicableEmployees === 'ALL') &&
          (!p2.applicableDepartments || p2.applicableDepartments === 'ALL') &&
          (!p2.applicableDesignations || p2.applicableDesignations === 'ALL') &&
          (!p2.applicableShifts || p2.applicableShifts === 'ALL');

        if (p1All && p2All) {
          conflicts.add(p1.id);
          conflicts.add(p2.id);
          continue;
        }

        if (Array.isArray(p1.applicableShifts) && Array.isArray(p2.applicableShifts)) {
          if (p1.applicableShifts.some(s => p2.applicableShifts!.includes(s))) {
            conflicts.add(p1.id);
            conflicts.add(p2.id);
          }
        }

        if (Array.isArray(p1.applicableEmployees) && Array.isArray(p2.applicableEmployees)) {
          if (p1.applicableEmployees.some(e => p2.applicableEmployees!.includes(e))) {
            conflicts.add(p1.id);
            conflicts.add(p2.id);
          }
        }
      }
    }
    return conflicts;
  }, [masterAttendancePolicies]);

  const openAddPolicyModal = () => {
    setEditingPolicy(null);
    setFormState({
      policyName: '',
      applicableScope: 'ALL',
      applicableDepartments: [],
      applicableDesignations: [],
      applicableShifts: [],
      applicableEmployees: [],
      gracePeriodMinutes: 10,
      allowedLateCount: 3,
      warningSystemEnabled: true,
      halfDayRuleEnabled: true,
      halfDayThresholdCount: 4,
      lopRuleEnabled: true,
      lopThresholdCount: 6
    });
    setIsPolicyModalOpen(true);
  };

  const openEditPolicyModal = (p: AttendancePolicy) => {
    setEditingPolicy(p);

    const isRestrictedList = (list: unknown): list is string[] =>
      Array.isArray(list) && list.length > 0 && !list.some(item => String(item || '').toUpperCase() === 'ALL');

    let scope: 'ALL' | 'SHIFT' | 'DEPARTMENT' | 'DESIGNATION' | 'SPECIFIC' = 'ALL';
    if (isRestrictedList(p.applicableEmployees)) scope = 'SPECIFIC';
    else if (isRestrictedList(p.applicableShifts)) scope = 'SHIFT';
    else if (isRestrictedList(p.applicableDesignations)) scope = 'DESIGNATION';
    else if (isRestrictedList(p.applicableDepartments)) scope = 'DEPARTMENT';

    setFormState({
      policyName: p.policyName,
      applicableScope: scope,
      applicableDepartments: isRestrictedList(p.applicableDepartments) ? p.applicableDepartments : [],
      applicableDesignations: isRestrictedList(p.applicableDesignations) ? p.applicableDesignations : [],
      applicableShifts: isRestrictedList(p.applicableShifts) ? p.applicableShifts : [],
      applicableEmployees: isRestrictedList(p.applicableEmployees) ? p.applicableEmployees : [],
      gracePeriodMinutes: p.graceTimeMinutes ?? 40,
      allowedLateCount: p.allowedLateCount ?? 3,
      warningSystemEnabled: p.warningSystemEnabled ?? true,
      halfDayRuleEnabled: p.halfDayRuleEnabled ?? (p as any).halfDayTriggerEnabled ?? true,
      halfDayThresholdCount: p.halfDayThresholdCount ?? 4,
      lopRuleEnabled: p.lopRuleEnabled ?? (p as any).lopTriggerEnabled ?? true,
      lopThresholdCount: p.lopThresholdCount ?? 6
    });
    setIsPolicyModalOpen(true);
  };

  const handleSavePolicy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formState.policyName.trim()) {
      alert('Please enter a policy name.');
      return;
    }

    const payload = {
      policyName: formState.policyName.trim(),
      applicableEmployees: (formState.applicableScope === 'SPECIFIC' ? formState.applicableEmployees : 'ALL') as 'ALL' | string[],
      applicableDepartments: (formState.applicableScope === 'DEPARTMENT' ? formState.applicableDepartments : 'ALL') as 'ALL' | string[],
      applicableDesignations: (formState.applicableScope === 'DESIGNATION' ? formState.applicableDesignations : 'ALL') as 'ALL' | string[],
      applicableShifts: (formState.applicableScope === 'SHIFT' ? formState.applicableShifts : 'ALL') as 'ALL' | string[],
      graceTimeMinutes: Number(formState.gracePeriodMinutes) >= 0 ? Number(formState.gracePeriodMinutes) : 40,
      allowedLateCount: Number(formState.allowedLateCount) >= 0 ? Number(formState.allowedLateCount) : 3,
      warningSystemEnabled: Boolean(formState.warningSystemEnabled),
      halfDayRuleEnabled: Boolean(formState.halfDayRuleEnabled),
      halfDayTriggerEnabled: Boolean(formState.halfDayRuleEnabled),
      halfDayThresholdCount: Number(formState.halfDayThresholdCount) || 4,
      lopRuleEnabled: Boolean(formState.lopRuleEnabled),
      lopTriggerEnabled: Boolean(formState.lopRuleEnabled),
      lopThresholdCount: Number(formState.lopThresholdCount) || 6,
      status: (editingPolicy ? editingPolicy.status : 'Active') as 'Active' | 'Inactive'
    };

    if (editingPolicy) {
      updateMasterAttendancePolicy(editingPolicy.id, payload);
    } else {
      addMasterAttendancePolicy(payload);
    }
    setIsPolicyModalOpen(false);
  };

  const handleDeletePolicy = (p: AttendancePolicy) => {
    if (window.confirm(`Delete late policy "${p.policyName}"? Historical attendance punches and finalized payroll records will be safely preserved.`)) {
      deleteMasterAttendancePolicy(p.id);
    }
  };

  const activePolicyCount = masterAttendancePolicies.filter(p => p.status !== 'Archived').length;

  const modalRuleSummary = useMemo(() => {
    const parts: string[] = [
      `+${formState.gracePeriodMinutes || 0}m grace`,
      `${formState.allowedLateCount || 0} free/mo`,
    ];
    if (formState.halfDayRuleEnabled) {
      parts.push(`${formState.halfDayThresholdCount || 4}th Half-Day`);
    }
    if (formState.lopRuleEnabled) {
      parts.push(`${formState.lopThresholdCount || 6}th LOP (1d)`);
    }
    return parts.join(' · ');
  }, [formState]);

  return (
    <div className="lm-root">
      {/* Unified Sub-tab Toolbar */}
      <div className="lm-toolbar">
        <div className="lm-segmented" aria-label="Attendance and time sections">
          <button
            type="button"
            aria-pressed={activeSubTab === 'policies'}
            className={`lm-seg-btn${activeSubTab === 'policies' ? ' is-active' : ''}`}
            onClick={() => setActiveSubTab('policies')}
          >
            <CalendarCheck size={15} />
            <span>Late Policy</span>
            <span className="lm-seg-count">{activePolicyCount}</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubTab === 'week_off'}
            className={`lm-seg-btn${activeSubTab === 'week_off' ? ' is-active' : ''}`}
            onClick={() => setActiveSubTab('week_off')}
          >
            <Calendar size={15} />
            <span>Week Off Calendar</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubTab === 'ot_policies'}
            className={`lm-seg-btn${activeSubTab === 'ot_policies' ? ' is-active' : ''}`}
            onClick={() => setActiveSubTab('ot_policies')}
          >
            <Sliders size={15} />
            <span>Overtime (OT) Rules</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubTab === 'gps'}
            className={`lm-seg-btn${activeSubTab === 'gps' ? ' is-active' : ''}`}
            onClick={() => setActiveSubTab('gps')}
          >
            <MapPin size={15} />
            <span>GPS Geofence Perimeter</span>
          </button>
        </div>

        {/* Primary Action Button */}
        {isPrivileged && activeSubTab === 'policies' && (
          <div className="lm-toolbar-actions">
            <button
              type="button"
              className="lm-btn-primary"
              onClick={openAddPolicyModal}
            >
              <Plus size={15} strokeWidth={2.2} />
              <span>Create Policy</span>
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: LATE ATTENDANCE POLICIES LIST */}
      {activeSubTab === 'policies' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Compact Attendance Day Cycle Strip */}
          <div className="at-cycle-bar">
            <div className="at-cycle-info">
              <div className="at-cycle-icon">
                <Clock size={17} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="at-cycle-title-row">
                  <h4 className="at-cycle-title">Attendance Day Cycle</h4>
                  <span className="at-cycle-window-pill">
                    {formatTime24To12(dayStartTimeInput)} → Next Day {formatTime24To12(dayStartTimeInput)}
                  </span>
                  <span className="lm-version-pill">IST</span>
                </div>
                <p className="at-cycle-sub">
                  Keeps overnight shifts and late-night punch-outs inside the same work day without midnight resets.
                </p>
              </div>
            </div>

            <div className="at-cycle-controls">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '0.78rem', fontWeight: 600, color: '#475569', margin: 0 }}>
                <span>Day Start</span>
                <input
                  type="time"
                  aria-label="Attendance Day Start Time"
                  className="at-time-input"
                  value={dayStartTimeInput}
                  disabled={!isPrivileged || isSavingDayCycle}
                  onChange={(e) => setDayStartTimeInput(e.target.value)}
                />
              </label>
              {isPrivileged && (
                <button
                  type="button"
                  className="lm-btn-primary"
                  style={{ height: '34px', padding: '0 13px', fontSize: '0.78rem', opacity: isSavingDayCycle ? 0.65 : 1 }}
                  disabled={isSavingDayCycle}
                  onClick={handleSaveDayCycle}
                >
                  {isSavingDayCycle ? 'Saving...' : 'Save Cycle'}
                </button>
              )}
            </div>

            {dayCycleFeedback && (
              <div style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: '10px',
                fontSize: '0.78rem',
                fontWeight: 600,
                backgroundColor: dayCycleFeedback.type === 'success' ? '#F0FDF4' : '#FEF2F2',
                border: `1px solid ${dayCycleFeedback.type === 'success' ? '#BBF7D0' : '#FECACA'}`,
                color: dayCycleFeedback.type === 'success' ? '#15803D' : '#B91C1C',
              }}>
                {dayCycleFeedback.text}
              </div>
            )}
          </div>

          {/* Policy Conflict Alert Banner */}
          {conflictingPolicyIds.size > 0 && (
            <div style={{
              backgroundColor: '#FFFBEB',
              border: '1px solid #FDE68A',
              borderRadius: '12px',
              padding: '11px 14px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              fontSize: '0.8rem',
              color: '#92400E'
            }}>
              <AlertTriangle size={18} color="#D97706" style={{ flexShrink: 0 }} />
              <div>
                <strong>Overlapping active policies detected.</strong> Priority is applied automatically:{' '}
                <code>Specific Staff &gt; Shift &gt; Designation &gt; Department &gt; All Staff</code>.
              </div>
            </div>
          )}

          {/* Late Policy Cards */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {masterAttendancePolicies.length === 0 ? (
              <div style={{
                backgroundColor: '#FFFFFF',
                borderRadius: '16px',
                border: '1.5px dashed #CBD5E1',
                padding: '44px 24px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px'
              }}>
                <div className="lm-icon-box" style={{ width: '44px', height: '44px', borderRadius: '12px' }}>
                  <Clock size={22} />
                </div>
                <div style={{ fontWeight: 700, fontSize: '1rem', color: '#1E293B' }}>No Late Policies Yet</div>
                <div style={{ color: '#64748B', fontSize: '0.83rem', maxWidth: '420px', lineHeight: 1.5 }}>
                  Create a late policy to configure grace period, monthly free lates, warnings, Half-Day conversion, and LOP rules.
                </div>
                {isPrivileged && (
                  <button
                    type="button"
                    className="lm-btn-primary"
                    style={{ marginTop: '4px' }}
                    onClick={openAddPolicyModal}
                  >
                    <Plus size={15} /> Create Policy
                  </button>
                )}
              </div>
            ) : (
              masterAttendancePolicies.map(policy => {
                const isActive = policy.status === 'Active';
                const isArchived = policy.status === 'Archived';
                const hasConflict = conflictingPolicyIds.has(policy.id);

                let scopeLabel = 'All Employees & Shifts';
                if (Array.isArray(policy.applicableEmployees) && policy.applicableEmployees.length > 0) {
                  scopeLabel = `${policy.applicableEmployees.length} Specific Staff`;
                } else if (Array.isArray(policy.applicableShifts) && policy.applicableShifts.length > 0) {
                  scopeLabel = `Shifts: ${policy.applicableShifts.join(', ')}`;
                } else if (Array.isArray(policy.applicableDepartments) && policy.applicableDepartments.length > 0) {
                  scopeLabel = `Dept: ${policy.applicableDepartments.join(', ')}`;
                } else if (Array.isArray(policy.applicableDesignations) && policy.applicableDesignations.length > 0) {
                  scopeLabel = `Desig: ${policy.applicableDesignations.join(', ')}`;
                }

                return (
                  <div
                    key={policy.id}
                    className={`lm-card${isArchived ? ' is-archived' : ''}`}
                    style={hasConflict ? { borderColor: '#F59E0B' } : undefined}
                  >
                    {/* Card Header */}
                    <div className="lm-card-header">
                      <div className="lm-card-identity">
                        <div className="lm-icon-box">
                          <Clock size={18} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="lm-card-title-row">
                            <h4 className="lm-card-title">{policy.policyName}</h4>
                            <span className="lm-version-pill">v{policy.version}</span>
                            <span className="lm-rule-chip is-scope" style={{ padding: '2px 9px', fontSize: '0.71rem' }}>
                              <Users size={11} />
                              {scopeLabel}
                            </span>
                            {hasConflict && (
                              <span className="at-pill-badge is-amber">
                                <AlertTriangle size={11} /> Overlap
                              </span>
                            )}
                          </div>
                          <p className="lm-card-desc">
                            Calculated dynamically from each employee&apos;s assigned shift start time.
                          </p>
                        </div>
                      </div>

                      <span className={`lm-status-pill ${isActive ? 'is-active' : 'is-inactive'}`}>
                        <span className="lm-status-dot" />
                        {policy.status}
                      </span>
                    </div>

                    {/* Balanced 5-Column Escalation Strip */}
                    <div className="at-metrics-5">
                      <div>
                        <span className="lm-metric-label">Grace Period</span>
                        <div className="lm-metric-value is-accent">
                          +{policy.graceTimeMinutes ?? 10} mins
                        </div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Free Lates</span>
                        <div className="lm-metric-value" style={{ color: '#15803D' }}>
                          {policy.allowedLateCount ?? 3}
                          <span className="lm-metric-sub">/ month</span>
                        </div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Warning</span>
                        <div style={{ marginTop: '4px' }}>
                          <span className={`at-pill-badge${policy.warningSystemEnabled ? ' is-info' : ''}`}>
                            {policy.warningSystemEnabled ? 'Enabled' : 'Off'}
                          </span>
                        </div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Half-Day Rule</span>
                        <div style={{ marginTop: '4px' }}>
                          <span className={`at-pill-badge${policy.halfDayRuleEnabled ? ' is-amber' : ''}`}>
                            {policy.halfDayRuleEnabled ? `At ${policy.halfDayThresholdCount ?? 4}th late` : 'Off'}
                          </span>
                        </div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Loss of Pay (LOP)</span>
                        <div style={{ marginTop: '4px' }}>
                          <span className={`at-pill-badge${policy.lopRuleEnabled ? ' is-red' : ''}`}>
                            {policy.lopRuleEnabled ? `At ${policy.lopThresholdCount ?? 6}th late (1d)` : 'Off'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Clean Card Footer */}
                    <div className="lm-card-footer">
                      <div className="lm-footer-left">
                        {isPrivileged ? (
                          <>
                            <button
                              type="button"
                              className="lm-btn-edit"
                              onClick={() => openEditPolicyModal(policy)}
                              title="Edit this Late Attendance Policy"
                            >
                              <Edit3 size={13} /> Edit Policy
                            </button>
                            <label className={`lm-switch-wrap${isArchived ? ' is-disabled' : ''}`}>
                              <ToggleSwitch
                                checked={isActive}
                                disabled={isArchived}
                                ariaLabel={`Toggle ${policy.policyName} active status`}
                                onChange={() => toggleMasterAttendancePolicyStatus(policy.id)}
                              />
                              <span className="lm-switch-label">{isActive ? 'Active' : 'Paused'}</span>
                            </label>
                          </>
                        ) : (
                          <span style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 600 }}>
                            Managed by CEO &amp; HR
                          </span>
                        )}
                      </div>

                      <div className="lm-footer-right">
                        {isPrivileged && (
                          <button
                            type="button"
                            className="lm-btn-subtle-action is-danger"
                            onClick={() => handleDeletePolicy(policy)}
                            title="Delete Policy safely (Historical attendance records preserved)"
                          >
                            <Trash2 size={13} /> Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: WEEK OFF CALENDAR */}
      {activeSubTab === 'week_off' && (
        <WeekOffCalendarSettings />
      )}

      {/* TAB 3: OVERTIME (OT) RULES */}
      {activeSubTab === 'ot_policies' && (
        <OvertimePolicySettings />
      )}

      {/* TAB 4: GPS & GEOFENCE PERIMETER */}
      {activeSubTab === 'gps' && (
        <GPSGeofenceSettings />
      )}

      {/* CLEAN CREATE / EDIT LATE POLICY MODAL */}
      {isPolicyModalOpen && (
        <div className="modal-overlay" onClick={() => setIsPolicyModalOpen(false)}>
          <div className="lm-modal" onClick={e => e.stopPropagation()}>
            <div className="lm-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div className="lm-icon-box" style={{ width: '36px', height: '36px', borderRadius: '10px' }}>
                  <Clock size={17} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#1E293B' }}>
                    {editingPolicy ? `Edit Late Policy` : 'Create Late Policy'}
                  </h3>
                  <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: '#64748B' }}>
                    Grace window, monthly free allowance, and automatic penalty thresholds
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="close-btn"
                title="Close"
                onClick={() => setIsPolicyModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: '4px', display: 'flex' }}
              >
                <X size={19} />
              </button>
            </div>

            <form
              onSubmit={handleSavePolicy}
              style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', flex: 1, minHeight: 0 }}
            >
              <div className="lm-modal-body" style={{ gap: '15px' }}>
                {/* Row 1: Policy Name */}
                <div>
                  <label className="lm-field-label" htmlFor="late-policy-name-input">
                    <span>Policy Name <span style={{ color: '#EF4444' }}>*</span></span>
                  </label>
                  <input
                    id="late-policy-name-input"
                    type="text"
                    className="lm-input"
                    placeholder="e.g. Standard Late Policy, Operations Shift Rule"
                    value={formState.policyName}
                    onChange={e => setFormState({ ...formState, policyName: e.target.value })}
                    required
                  />
                </div>

                {/* Row 2: Grace Period | Allowed Late Count */}
                <div className="lm-form-grid-2">
                  <div>
                    <label className="lm-field-label" htmlFor="late-grace-input">
                      <span>Grace Period <span style={{ color: '#EF4444' }}>*</span></span>
                      <span className="lm-field-hint-badge">Per shift start</span>
                    </label>
                    <div className="at-unit-field">
                      <input
                        id="late-grace-input"
                        type="number"
                        min={0}
                        max={120}
                        value={formState.gracePeriodMinutes}
                        onChange={e => setFormState({ ...formState, gracePeriodMinutes: parseInt(e.target.value) || 0 })}
                        required
                      />
                      <span className="at-unit-suffix">mins</span>
                    </div>
                  </div>

                  <div>
                    <label className="lm-field-label" htmlFor="late-allowance-input">
                      <span>Free Lates Allowed <span style={{ color: '#EF4444' }}>*</span></span>
                      <span className="lm-field-hint-badge">Before penalty</span>
                    </label>
                    <div className="at-unit-field">
                      <input
                        id="late-allowance-input"
                        type="number"
                        min={0}
                        max={31}
                        value={formState.allowedLateCount}
                        onChange={e => setFormState({ ...formState, allowedLateCount: parseInt(e.target.value) || 0 })}
                        required
                      />
                      <span className="at-unit-suffix">days / mo</span>
                    </div>
                  </div>
                </div>

                {/* Row 3: Applies To Scope Chips */}
                <div>
                  <div className="lm-field-label">
                    <span>Applies To <span style={{ color: '#EF4444' }}>*</span></span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 500, color: '#64748B' }}>
                      Uses each shift&apos;s own start time
                    </span>
                  </div>

                  <div className="lm-scope-chips">
                    {[
                      { key: 'ALL', label: 'All Staff & Shifts', icon: Users },
                      { key: 'SHIFT', label: 'Specific Shifts', icon: Clock },
                      { key: 'DEPARTMENT', label: 'Departments', icon: Building },
                      { key: 'DESIGNATION', label: 'Designations', icon: Briefcase },
                      { key: 'SPECIFIC', label: 'Specific Staff', icon: ShieldCheck }
                    ].map(tab => {
                      const Icon = tab.icon;
                      const isSelected = formState.applicableScope === tab.key;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          className={`lm-scope-chip${isSelected ? ' is-active' : ''}`}
                          onClick={() => setFormState({ ...formState, applicableScope: tab.key as any })}
                        >
                          <Icon size={13} />
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Shift Selection Multi-select */}
                  {formState.applicableScope === 'SHIFT' && (
                    <div className="lm-subpanel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155' }}>
                          Select Shifts ({formState.applicableShifts.length} selected)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (formState.applicableShifts.length === allShifts.length) {
                              setFormState({ ...formState, applicableShifts: [] });
                            } else {
                              setFormState({ ...formState, applicableShifts: allShifts.map(s => s.shiftName) });
                            }
                          }}
                          style={{
                            fontSize: '0.73rem',
                            color: '#0E7490',
                            fontWeight: 700,
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer'
                          }}
                        >
                          {formState.applicableShifts.length === allShifts.length ? 'Clear all' : 'Select all'}
                        </button>
                      </div>

                      {allShifts.length === 0 ? (
                        <div style={{ fontSize: '0.76rem', color: '#64748B' }}>No shifts configured yet.</div>
                      ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))', gap: '7px' }}>
                          {allShifts.map(s => {
                            const isChecked = formState.applicableShifts.includes(s.shiftName) || formState.applicableShifts.includes(s.id);
                            return (
                              <label
                                key={s.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '8px',
                                  fontSize: '0.77rem',
                                  padding: '7px 10px',
                                  backgroundColor: isChecked ? '#ECFEFF' : '#FFFFFF',
                                  border: `1px solid ${isChecked ? '#A5F3FC' : '#E2E8F0'}`,
                                  borderRadius: '8px',
                                  cursor: 'pointer'
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={e => {
                                    if (e.target.checked) {
                                      setFormState({ ...formState, applicableShifts: [...formState.applicableShifts, s.shiftName] });
                                    } else {
                                      setFormState({ ...formState, applicableShifts: formState.applicableShifts.filter(n => n !== s.shiftName && n !== s.id) });
                                    }
                                  }}
                                  style={{ accentColor: '#0E7490' }}
                                />
                                <div>
                                  <div style={{ fontWeight: 600, color: '#1E293B' }}>{s.shiftName}</div>
                                  <div style={{ fontSize: '0.7rem', color: '#64748B' }}>{s.startTime} – {s.endTime}</div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Department Selection Multi-select */}
                  {formState.applicableScope === 'DEPARTMENT' && (
                    <div className="lm-subpanel">
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '8px' }}>
                        Select Departments ({formState.applicableDepartments.length} selected)
                      </span>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '7px' }}>
                        {allDepartmentNames.map(dept => {
                          const isChecked = formState.applicableDepartments.includes(dept);
                          return (
                            <label
                              key={dept}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '7px',
                                fontSize: '0.77rem',
                                padding: '6px 9px',
                                backgroundColor: isChecked ? '#ECFEFF' : '#FFFFFF',
                                border: `1px solid ${isChecked ? '#A5F3FC' : '#E2E8F0'}`,
                                borderRadius: '8px',
                                cursor: 'pointer'
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={e => {
                                  if (e.target.checked) {
                                    setFormState({ ...formState, applicableDepartments: [...formState.applicableDepartments, dept] });
                                  } else {
                                    setFormState({ ...formState, applicableDepartments: formState.applicableDepartments.filter(d => d !== dept) });
                                  }
                                }}
                                style={{ accentColor: '#0E7490' }}
                              />
                              <span style={{ fontWeight: 600, color: '#1E293B' }}>{dept}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Designation Selection Multi-select */}
                  {formState.applicableScope === 'DESIGNATION' && (
                    <div className="lm-subpanel">
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '8px' }}>
                        Select Designations ({formState.applicableDesignations.length} selected)
                      </span>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: '7px' }}>
                        {allDesignationNames.map(desig => {
                          const isChecked = formState.applicableDesignations.includes(desig);
                          return (
                            <label
                              key={desig}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '7px',
                                fontSize: '0.77rem',
                                padding: '6px 9px',
                                backgroundColor: isChecked ? '#ECFEFF' : '#FFFFFF',
                                border: `1px solid ${isChecked ? '#A5F3FC' : '#E2E8F0'}`,
                                borderRadius: '8px',
                                cursor: 'pointer'
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={e => {
                                  if (e.target.checked) {
                                    setFormState({ ...formState, applicableDesignations: [...formState.applicableDesignations, desig] });
                                  } else {
                                    setFormState({ ...formState, applicableDesignations: formState.applicableDesignations.filter(d => d !== desig) });
                                  }
                                }}
                                style={{ accentColor: '#0E7490' }}
                              />
                              <span style={{ fontWeight: 600, color: '#1E293B' }}>{desig}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Specific Staff Selection */}
                  {formState.applicableScope === 'SPECIFIC' && (
                    <div className="lm-subpanel" style={{ maxHeight: '165px', overflowY: 'auto' }}>
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '8px' }}>
                        Select Staff ({formState.applicableEmployees.length} selected)
                      </span>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '7px' }}>
                        {employees.map(emp => {
                          const isChecked = formState.applicableEmployees.includes(emp.employeeId);
                          return (
                            <label
                              key={emp.employeeId}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '7px',
                                fontSize: '0.76rem',
                                padding: '6px 9px',
                                backgroundColor: isChecked ? '#ECFEFF' : '#FFFFFF',
                                border: `1px solid ${isChecked ? '#A5F3FC' : '#E2E8F0'}`,
                                borderRadius: '8px',
                                cursor: 'pointer'
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={e => {
                                  if (e.target.checked) {
                                    setFormState({ ...formState, applicableEmployees: [...formState.applicableEmployees, emp.employeeId] });
                                  } else {
                                    setFormState({ ...formState, applicableEmployees: formState.applicableEmployees.filter(id => id !== emp.employeeId) });
                                  }
                                }}
                                style={{ accentColor: '#0E7490' }}
                              />
                              <div>
                                <span style={{ fontWeight: 600, color: '#1E293B' }}>{emp.firstName} {emp.lastName}</span>
                                <span style={{ fontSize: '0.69rem', color: '#64748B', display: 'block' }}>{emp.employeeId} · {emp.department}</span>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Row 4: 3-Column Penalty Escalation Ladder */}
                <div>
                  <div className="lm-field-label">
                    <span>Penalty Escalation</span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 500, color: '#64748B' }}>
                      Monthly late triggers
                    </span>
                  </div>

                  <div className="at-ladder-grid">
                    {/* Warning Card */}
                    <div className={`at-ladder-card${formState.warningSystemEnabled ? ' is-teal-on' : ''}`}>
                      <div>
                        <div className="at-ladder-head">
                          <span className="at-ladder-title">
                            <Bell size={14} color={formState.warningSystemEnabled ? '#0E7490' : '#94A3B8'} />
                            Warning
                          </span>
                          <ToggleSwitch
                            checked={formState.warningSystemEnabled}
                            ariaLabel="Enable Warning System"
                            onChange={val => setFormState({ ...formState, warningSystemEnabled: val })}
                          />
                        </div>
                        <div className="at-ladder-desc" style={{ marginTop: '6px' }}>
                          Show late counters on dashboard and notify manager.
                        </div>
                      </div>
                      <div className="at-ladder-trigger" style={{ color: formState.warningSystemEnabled ? '#0E7490' : '#94A3B8' }}>
                        {formState.warningSystemEnabled ? 'Active on late punches' : 'Notifications muted'}
                      </div>
                    </div>

                    {/* Half-Day Card */}
                    <div className={`at-ladder-card${formState.halfDayRuleEnabled ? ' is-amber-on' : ''}`}>
                      <div>
                        <div className="at-ladder-head">
                          <span className="at-ladder-title">Half-Day</span>
                          <ToggleSwitch
                            checked={formState.halfDayRuleEnabled}
                            tone="amber"
                            ariaLabel="Enable Half-Day Rule"
                            onChange={val => setFormState({ ...formState, halfDayRuleEnabled: val })}
                          />
                        </div>
                        <div className="at-ladder-desc" style={{ marginTop: '6px' }}>
                          Mark half-day attendance penalty at threshold.
                        </div>
                      </div>

                      {formState.halfDayRuleEnabled ? (
                        <div className="at-ladder-trigger">
                          <span>At</span>
                          <input
                            type="number"
                            aria-label="Half-Day trigger late count"
                            className="at-ladder-input"
                            min={1}
                            max={31}
                            value={formState.halfDayThresholdCount}
                            onChange={e => setFormState({ ...formState, halfDayThresholdCount: parseInt(e.target.value) || 4 })}
                          />
                          <span>th late</span>
                        </div>
                      ) : (
                        <div className="at-ladder-trigger" style={{ color: '#94A3B8' }}>Disabled</div>
                      )}
                    </div>

                    {/* Loss of Pay Card */}
                    <div className={`at-ladder-card${formState.lopRuleEnabled ? ' is-red-on' : ''}`}>
                      <div>
                        <div className="at-ladder-head">
                          <span className="at-ladder-title">Loss of Pay</span>
                          <ToggleSwitch
                            checked={formState.lopRuleEnabled}
                            tone="red"
                            ariaLabel="Enable Loss of Pay Rule"
                            onChange={val => setFormState({ ...formState, lopRuleEnabled: val })}
                          />
                        </div>
                        <div className="at-ladder-desc" style={{ marginTop: '6px' }}>
                          Deduct 1 full day salary via Payroll (no duplicate half-day).
                        </div>
                      </div>

                      {formState.lopRuleEnabled ? (
                        <div className="at-ladder-trigger">
                          <span>At</span>
                          <input
                            type="number"
                            aria-label="Loss of Pay trigger late count"
                            className="at-ladder-input"
                            min={1}
                            max={31}
                            value={formState.lopThresholdCount}
                            onChange={e => setFormState({ ...formState, lopThresholdCount: parseInt(e.target.value) || 6 })}
                          />
                          <span>th late</span>
                        </div>
                      ) : (
                        <div className="at-ladder-trigger" style={{ color: '#94A3B8' }}>Disabled</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="lm-modal-footer">
                <span className="lm-modal-summary">{modalRuleSummary}</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="lm-btn-ghost"
                    onClick={() => setIsPolicyModalOpen(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="lm-btn-primary">
                    {editingPolicy ? 'Update Policy' : 'Create Policy'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
