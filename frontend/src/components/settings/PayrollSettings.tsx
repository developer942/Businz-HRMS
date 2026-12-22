import React, { useState, useMemo, useRef } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import {
  SalaryComponentConfig,
  ComponentEligibilityType,
  ComponentEligibilityBase,
  ComponentEligibilityOperator,
  CalculationMethod,
  EligibilityLimitMode,
  StatutoryWageType,
} from '../../types/settings';
import { payrollApi } from '../../services/payrollApi';
import { formatCurrency } from '../../utils/numbers';
import {
  getEligibilityBadgeLabel,
  validateComponentEligibility,
  validateFormula,
  evaluateStatutoryFormula,
  computeStatutoryWages,
  findEarningsMissingStatutoryWageType,
  resolveEffectiveStatutoryWageType,
  resolveStatutorySettingsAsOf,
  getPayrollMonthEndDateIso,
  isComponentEligible,
  calculateSalaryBreakdown,
  DEFAULT_STATUTORY_SETTING_HISTORY,
} from '../../services/policyEngine';
import {
  Plus,
  Edit3,
  Sliders,
  Layers,
  AlertCircle,
  AlertTriangle,
  Trash2,
  Info,
  X,
  Search,
  Scale,
  ChevronDown,
  ChevronUp,
  Lock,
} from 'lucide-react';

const WAGE_TYPE_LABELS: Record<StatutoryWageType, { label: string; bg: string; color: string; border: string }> = {
  INCLUDED: { label: 'Included', bg: '#DCFCE7', color: '#15803D', border: '#BBF7D0' },
  EXCLUDED: { label: 'Excluded', bg: '#ECFEFF', color: '#0E7490', border: '#A5F3FC' },
  NOT_COUNTED: { label: 'Not counted', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' },
};

const formatStatutoryDisplayVal = (val: number, unit: string) => {
  if (unit === 'PERCENT') return `${val}%`;
  if (unit === 'INR') return `₹${Number(val).toLocaleString('en-IN')}`;
  return String(val);
};

const formatIsoToDDMMYYYY = (iso?: string) => {
  if (!iso || iso.length < 10) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
};

export const PayrollSettings: React.FC = () => {
  const {
    payrollSettingsConfig,
    updatePayrollSettingsConfig,
    toggleSalaryComponent,
    currentUser,
    employees,
    statutorySettingsHistory,
  } = useHRMS();

  const isPrivileged = currentUser.role !== 'Employee';

  // Effective statutory settings (read-only for companies; managed by Platform Super Admin)
  const effectiveHistory = useMemo(
    () => (Array.isArray(statutorySettingsHistory) && statutorySettingsHistory.length > 0
      ? statutorySettingsHistory
      : DEFAULT_STATUTORY_SETTING_HISTORY),
    [statutorySettingsHistory]
  );

  const [showStatutoryPanel, setShowStatutoryPanel] = useState(false);
  const [showStatutoryHistory, setShowStatutoryHistory] = useState(false);

  const nowDate = new Date();
  const [previewMonth, setPreviewMonth] = useState<number>(nowDate.getMonth() + 1);
  const [previewYear, setPreviewYear] = useState<number>(nowDate.getFullYear());
  const [previewCtc, setPreviewCtc] = useState<number>(15000);
  const [previewOt, setPreviewOt] = useState<number>(0);

  const currentStatutoryResolved = useMemo(
    () => resolveStatutorySettingsAsOf(effectiveHistory, getPayrollMonthEndDateIso(nowDate.getMonth() + 1, nowDate.getFullYear())),
    [effectiveHistory]
  );

  const previewStatutoryResolved = useMemo(
    () => resolveStatutorySettingsAsOf(effectiveHistory, getPayrollMonthEndDateIso(previewMonth, previewYear)),
    [effectiveHistory, previewMonth, previewYear]
  );

  const statutorySettingKeys = useMemo(
    () => Object.keys(currentStatutoryResolved.values),
    [currentStatutoryResolved]
  );

  // Detect existing custom earning components missing statutoryWageType (Addition 2)
  const missingWageTypeComponents = useMemo(
    () => findEarningsMissingStatutoryWageType(payrollSettingsConfig.components),
    [payrollSettingsConfig.components]
  );

  // Component Edit Modal
  const [isCompModalOpen, setIsCompModalOpen] = useState(false);
  const [editingComp, setEditingComp] = useState<SalaryComponentConfig | null>(null);
  const [defaultValueDraft, setDefaultValueDraft] = useState<string | null>(null);
  const [limitDraft, setLimitDraft] = useState<string | null>(null);
  const [limitMaxDraft, setLimitMaxDraft] = useState<string | null>(null);
  const [empSearchQuery, setEmpSearchQuery] = useState('');
  const [compValidationError, setCompValidationError] = useState<string | null>(null);

  const formulaInputRef = useRef<HTMLInputElement | null>(null);

  const [compForm, setCompForm] = useState<{
    name: string;
    code: string;
    type: 'EARNING' | 'DEDUCTION';
    calculationMethod: CalculationMethod;
    defaultValue: number;
    percentageBase: 'BASIC' | 'GROSS' | 'CTC';
    formula: string;
    isStatutory: boolean;
    isConfidential: boolean;
    description: string;
    statutoryWageType: StatutoryWageType | '';
    eligibilityType: ComponentEligibilityType;
    eligibilityBase: ComponentEligibilityBase;
    eligibilityOperator: ComponentEligibilityOperator;
    eligibilityLimit: number;
    eligibilityLimitMode: EligibilityLimitMode;
    eligibilityLimitSettingKey: string;
    eligibilityLimitMax: number;
    eligibilityLimitMaxMode: EligibilityLimitMode;
    eligibilityLimitMaxSettingKey: string;
    eligibleEmployeeIds: string[];
  }>({
    name: '',
    code: '',
    type: 'EARNING',
    calculationMethod: 'FIXED_AMOUNT',
    defaultValue: 0,
    percentageBase: 'BASIC',
    formula: '',
    isStatutory: false,
    isConfidential: false,
    description: '',
    statutoryWageType: '',
    eligibilityType: 'ALL',
    eligibilityBase: 'CTC',
    eligibilityOperator: '>=',
    eligibilityLimit: 0,
    eligibilityLimitMode: 'FIXED',
    eligibilityLimitSettingKey: 'ESIC_LIMIT',
    eligibilityLimitMax: 0,
    eligibilityLimitMaxMode: 'FIXED',
    eligibilityLimitMaxSettingKey: 'EPF_LIMIT',
    eligibleEmployeeIds: [],
  });

  // Available variables for the Custom Formula editor
  const availableFormulaVariables = useMemo(() => {
    const core = ['BASIC', 'HRA', 'DA', 'CONV', 'OT', 'GROSS', 'CTC'];
    const customCodes = payrollSettingsConfig.components
      .filter(c => c.active && c.code && !core.includes(c.code.toUpperCase()) && c.code.toUpperCase() !== compForm.code.toUpperCase())
      .map(c => c.code.toUpperCase());
    return Array.from(new Set([...core, ...customCodes]));
  }, [payrollSettingsConfig.components, compForm.code]);

  // Live formula validation using canonical BigInt engine
  const formulaValidation = useMemo(() => {
    if (compForm.calculationMethod !== 'FORMULA') {
      return { isValid: true, referencedVariables: [] as string[], referencedFunctions: [] as string[] };
    }
    const upperCode = (compForm.code || '').toUpperCase().trim();
    const statutoryKind = ['EPF', 'ERF', 'PF'].includes(upperCode)
      ? 'PF'
      : ['ESI', 'ESIC'].includes(upperCode)
        ? 'ESIC'
        : undefined;
    return validateFormula(compForm.formula, {
      currentComponentCode: upperCode,
      statutorySettingValues: previewStatutoryResolved.values,
      allComponents: payrollSettingsConfig.components.map(c => ({
        code: c.code,
        calculationMethod: c.calculationMethod,
        formula: c.formula,
      })),
      allowedVariables: [...availableFormulaVariables, 'WAGES', ...statutorySettingKeys],
      statutoryKind,
    });
  }, [
    compForm.calculationMethod,
    compForm.formula,
    compForm.code,
    payrollSettingsConfig.components,
    availableFormulaVariables,
    previewStatutoryResolved.values,
    statutorySettingKeys,
  ]);

  // Live Preview calculation using canonical BigInt engine (shows WAGES, rates/limits used, eligibility, and result!)
  const liveFormulaPreview = useMemo(() => {
    if (compForm.calculationMethod !== 'FORMULA' || !formulaValidation.isValid || !compForm.formula.trim()) {
      return null;
    }
    const activeEarnings = payrollSettingsConfig.components.filter(c => c.active && c.type === 'EARNING');
    const breakdown = calculateSalaryBreakdown(previewCtc, activeEarnings);
    const fullMonthAmounts: Record<string, number> = {
      BASIC: breakdown.basicSalary,
      DA: breakdown.da,
      HRA: breakdown.hra,
      CONV: breakdown.conveyance,
      CONVEYANCE: breakdown.conveyance,
      ...breakdown.customComponents,
    };
    const earnedAmounts: Record<string, number> = {
      ...fullMonthAmounts,
      OT: previewOt,
      OVERTIME: previewOt,
    };

    const usesWages = (formulaValidation.referencedVariables || []).includes('WAGES')
      || (compForm.eligibilityType === 'SALARY_CONDITION' && compForm.eligibilityBase === 'WAGES');

    let wagesRes;
    let fullMonthWagesRes;
    try {
      fullMonthWagesRes = computeStatutoryWages({
        earningAmounts: fullMonthAmounts,
        components: payrollSettingsConfig.components,
        wagePercent: previewStatutoryResolved.values.WAGE_PERCENT ?? 50,
        requireCompleteWageTypes: usesWages,
      });
      wagesRes = computeStatutoryWages({
        earningAmounts: earnedAmounts,
        components: payrollSettingsConfig.components,
        wagePercent: previewStatutoryResolved.values.WAGE_PERCENT ?? 50,
        requireCompleteWageTypes: usesWages,
      });
    } catch (err: any) {
      return {
        error: err?.message || 'Unable to compute WAGES.',
        wages: 0,
        fullMonthWages: 0,
        result: 0,
        rawFormatted: '0.000000',
        isCeilResult: false,
        eligible: false,
        usedSettings: [] as { key: string; value: number; unit: string; effectiveFrom: string }[],
      };
    }

    const sampleCtx: Record<string, number | bigint> = {
      ...previewStatutoryResolved.values,
      ...earnedAmounts,
      GROSS: breakdown.grossSalary + previewOt,
      CTC: previewCtc,
      WAGES: wagesRes.wagesScaled,
      ATTENDANCE_BONUS: 0,
    };

    try {
      const evalMeta = evaluateStatutoryFormula(compForm.formula, sampleCtx);
      const previewCompObj: SalaryComponentConfig = {
        id: editingComp?.id || 'preview',
        name: compForm.name || 'Preview',
        code: (compForm.code || 'PREVIEW').toUpperCase(),
        type: compForm.type,
        calculationMethod: 'FORMULA',
        defaultValue: 0,
        formula: compForm.formula,
        isStatutory: compForm.isStatutory,
        active: true,
        isConfidential: compForm.isConfidential,
        description: compForm.description,
        eligibilityType: compForm.eligibilityType,
        eligibilityBase: compForm.eligibilityBase,
        eligibilityOperator: compForm.eligibilityOperator,
        eligibilityLimit: compForm.eligibilityLimit,
        eligibilityLimitMode: compForm.eligibilityLimitMode,
        eligibilityLimitSettingKey: compForm.eligibilityLimitSettingKey,
        eligibilityLimitMax: compForm.eligibilityLimitMax,
        eligibilityLimitMaxMode: compForm.eligibilityLimitMaxMode,
        eligibilityLimitMaxSettingKey: compForm.eligibilityLimitMaxSettingKey,
        eligibleEmployeeIds: compForm.eligibleEmployeeIds,
      };
      const eligible = isComponentEligible(previewCompObj, {
        monthlyCtc: previewCtc,
        basicSalary: breakdown.basicSalary,
        grossSalary: breakdown.grossSalary + previewOt,
        fullMonthWages: fullMonthWagesRes.wages,
        wages: wagesRes.wages,
        statutorySettings: previewStatutoryResolved.values,
        payrollMonth: previewMonth,
        payrollYear: previewYear,
        withPf: true,
      });

      const usedSettingKeys = new Set<string>();
      (evalMeta.referencedVariables || []).forEach(v => {
        if (previewStatutoryResolved.records[v]) usedSettingKeys.add(v);
      });
      if (usesWages && previewStatutoryResolved.records.WAGE_PERCENT) {
        usedSettingKeys.add('WAGE_PERCENT');
      }
      if (compForm.eligibilityType === 'SALARY_CONDITION' && compForm.eligibilityLimitMode === 'SETTING' && compForm.eligibilityLimitSettingKey) {
        usedSettingKeys.add(compForm.eligibilityLimitSettingKey);
      }
      if (compForm.eligibilityType === 'SALARY_CONDITION' && compForm.eligibilityOperator === 'BETWEEN' && compForm.eligibilityLimitMaxMode === 'SETTING' && compForm.eligibilityLimitMaxSettingKey) {
        usedSettingKeys.add(compForm.eligibilityLimitMaxSettingKey);
      }

      const usedSettings = Array.from(usedSettingKeys)
        .map(k => previewStatutoryResolved.records[k])
        .filter(Boolean)
        .map(r => ({
          key: r.settingKey,
          value: r.value,
          unit: r.unit,
          effectiveFrom: r.effectiveFrom,
        }));

      return {
        error: null,
        wages: wagesRes.wages,
        fullMonthWages: fullMonthWagesRes.wages,
        includedTotal: wagesRes.includedTotal,
        excludedTotal: wagesRes.excludedTotal,
        result: eligible ? Math.max(0, evalMeta.roundedValue) : 0,
        rawFormatted: evalMeta.rawFormatted,
        isCeilResult: evalMeta.isCeilResult,
        eligible,
        usedSettings,
      };
    } catch (err: any) {
      return {
        error: err?.message || 'Formula evaluation error',
        wages: wagesRes.wages,
        fullMonthWages: fullMonthWagesRes.wages,
        result: 0,
        rawFormatted: '0.000000',
        isCeilResult: false,
        eligible: false,
        usedSettings: [] as { key: string; value: number; unit: string; effectiveFrom: string }[],
      };
    }
  }, [
    compForm,
    editingComp,
    formulaValidation,
    payrollSettingsConfig.components,
    previewCtc,
    previewOt,
    previewMonth,
    previewYear,
    previewStatutoryResolved,
  ]);

  const insertTokenIntoFormula = (token: string, cursorBackOffset = 0) => {
    const input = formulaInputRef.current;
    const currentFormula = compForm.formula || '';
    if (!input) {
      setCompForm(prev => ({
        ...prev,
        formula: currentFormula ? `${currentFormula}${token}` : token,
      }));
      return;
    }
    const start = input.selectionStart ?? currentFormula.length;
    const end = input.selectionEnd ?? currentFormula.length;
    const nextFormula = currentFormula.slice(0, start) + token + currentFormula.slice(end);
    setCompForm(prev => ({ ...prev, formula: nextFormula }));
    requestAnimationFrame(() => {
      input.focus();
      const nextCursorPos = Math.max(0, start + token.length - cursorBackOffset);
      input.setSelectionRange(nextCursorPos, nextCursorPos);
    });
  };

  const filteredPickerEmployees = useMemo(() => {
    const q = empSearchQuery.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(e =>
      e.employeeId?.toLowerCase().includes(q) ||
      e.firstName?.toLowerCase().includes(q) ||
      e.lastName?.toLowerCase().includes(q) ||
      e.department?.toLowerCase().includes(q) ||
      e.designation?.toLowerCase().includes(q)
    );
  }, [employees, empSearchQuery]);

  const openAddCompModal = () => {
    openAddCompModalWithType('EARNING');
  };

  const openAddCompModalWithType = (type: 'EARNING' | 'DEDUCTION') => {
    setEditingComp(null);
    setCompValidationError(null);
    setEmpSearchQuery('');
    setCompForm({
      name: '',
      code: '',
      type,
      calculationMethod: type === 'EARNING' ? 'PERCENTAGE' : 'FIXED_AMOUNT',
      defaultValue: type === 'EARNING' ? 10 : 0,
      percentageBase: type === 'EARNING' ? 'CTC' : 'GROSS',
      formula: '',
      isStatutory: false,
      isConfidential: false,
      description: '',
      statutoryWageType: '',
      eligibilityType: 'ALL',
      eligibilityBase: 'CTC',
      eligibilityOperator: '>=',
      eligibilityLimit: 0,
      eligibilityLimitMode: 'FIXED',
      eligibilityLimitSettingKey: 'ESIC_LIMIT',
      eligibilityLimitMax: 0,
      eligibilityLimitMaxMode: 'FIXED',
      eligibilityLimitMaxSettingKey: 'EPF_LIMIT',
      eligibleEmployeeIds: [],
    });
    setDefaultValueDraft(type === 'EARNING' ? '10' : '');
    setLimitDraft('');
    setLimitMaxDraft('');
    setIsCompModalOpen(true);
  };

  const openEditCompModal = (c: SalaryComponentConfig) => {
    setEditingComp(c);
    setCompValidationError(null);
    setEmpSearchQuery('');
    const resolvedWageType = c.type === 'EARNING' ? resolveEffectiveStatutoryWageType(c) : null;
    setCompForm({
      name: c.name,
      code: c.code,
      type: c.type,
      calculationMethod: c.calculationMethod,
      defaultValue: c.defaultValue,
      percentageBase: c.percentageBase || 'BASIC',
      formula: c.formula || '',
      isStatutory: c.isStatutory,
      isConfidential: c.isConfidential,
      description: c.description,
      statutoryWageType: resolvedWageType || '',
      eligibilityType: c.eligibilityType || 'ALL',
      eligibilityBase: c.eligibilityBase || 'CTC',
      eligibilityOperator: c.eligibilityOperator || '>=',
      eligibilityLimit: c.eligibilityLimit ?? 0,
      eligibilityLimitMode: c.eligibilityLimitMode || 'FIXED',
      eligibilityLimitSettingKey: c.eligibilityLimitSettingKey || 'ESIC_LIMIT',
      eligibilityLimitMax: c.eligibilityLimitMax ?? 0,
      eligibilityLimitMaxMode: c.eligibilityLimitMaxMode || 'FIXED',
      eligibilityLimitMaxSettingKey: c.eligibilityLimitMaxSettingKey || 'EPF_LIMIT',
      eligibleEmployeeIds: c.eligibleEmployeeIds || [],
    });
    setDefaultValueDraft(c.defaultValue !== undefined && c.defaultValue !== null ? String(c.defaultValue) : '');
    setLimitDraft(c.eligibilityLimit !== undefined && c.eligibilityLimit !== null ? String(c.eligibilityLimit) : '');
    setLimitMaxDraft(c.eligibilityLimitMax !== undefined && c.eligibilityLimitMax !== null ? String(c.eligibilityLimitMax) : '');
    setIsCompModalOpen(true);
  };

  const handleCodeChange = (rawCode: string) => {
    const upper = rawCode.toUpperCase().replace(/\s+/g, '_');
    setCompForm(prev => {
      const next = { ...prev, code: rawCode };
      // Auto-default ONLY for standard codes (BASIC/DA -> INCLUDED; HRA/CONV/OT -> EXCLUDED). Do NOT guess for custom codes!
      if (prev.type === 'EARNING' && !prev.statutoryWageType) {
        const auto = resolveEffectiveStatutoryWageType({ code: upper, type: 'EARNING', statutoryWageType: null });
        if (auto) {
          next.statutoryWageType = auto;
        }
      }
      return next;
    });
  };

  const handleDefaultValueChange = (rawValue: string) => {
    setDefaultValueDraft(rawValue);
    setCompForm(prev => ({ ...prev, defaultValue: rawValue === '' ? 0 : Number(rawValue) }));
  };

  const handleLimitChange = (rawValue: string) => {
    setLimitDraft(rawValue);
    setCompForm(prev => ({ ...prev, eligibilityLimit: rawValue === '' ? 0 : Number(rawValue) }));
  };

  const handleLimitMaxChange = (rawValue: string) => {
    setLimitMaxDraft(rawValue);
    setCompForm(prev => ({ ...prev, eligibilityLimitMax: rawValue === '' ? 0 : Number(rawValue) }));
  };

  const handleSaveComp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!compForm.name.trim() || !compForm.code.trim()) {
      setCompValidationError('Component Name and Code are required.');
      return;
    }

    const cleanCode = compForm.code.toUpperCase().replace(/\s+/g, '_');

    // Requirement 2: For any earning component without a standard default, ask the admin to choose — do not guess.
    let finalWageType: StatutoryWageType | null | undefined = undefined;
    if (compForm.type === 'EARNING') {
      const effectiveWt = compForm.statutoryWageType
        || resolveEffectiveStatutoryWageType({ code: cleanCode, type: 'EARNING', statutoryWageType: null });
      if (!effectiveWt) {
        setCompValidationError(
          `Please select a "Statutory wage type" (Included, Excluded, or Not counted) for "${compForm.name}".`
        );
        return;
      }
      finalWageType = effectiveWt;
    }

    if (compForm.calculationMethod === 'FORMULA') {
      if (!formulaValidation.isValid) {
        setCompValidationError(formulaValidation.error || 'Please fix the mathematical formula before saving.');
        return;
      }
    }

    const validation = validateComponentEligibility(
      { ...compForm, statutoryWageType: compForm.statutoryWageType || null },
      statutorySettingKeys
    );
    if (!validation.isValid) {
      setCompValidationError(validation.error || 'Please correct component eligibility configuration.');
      return;
    }
    setCompValidationError(null);

    const compData: Partial<SalaryComponentConfig> = {
      name: compForm.name,
      code: cleanCode,
      type: compForm.type,
      calculationMethod: compForm.calculationMethod,
      defaultValue: Number(compForm.defaultValue) || 0,
      percentageBase: compForm.percentageBase,
      formula: compForm.formula,
      isStatutory: compForm.isStatutory,
      isConfidential: compForm.isConfidential,
      description: compForm.description,
      ...(compForm.type === 'EARNING' ? { statutoryWageType: finalWageType } : {}),
      eligibilityType: compForm.eligibilityType,
      eligibilityBase: compForm.eligibilityBase,
      eligibilityOperator: compForm.eligibilityOperator,
      eligibilityLimit: compForm.eligibilityLimitMode === 'FIXED' ? (Number(compForm.eligibilityLimit) || 0) : 0,
      eligibilityLimitMode: compForm.eligibilityLimitMode,
      eligibilityLimitSettingKey: compForm.eligibilityLimitMode === 'SETTING' ? compForm.eligibilityLimitSettingKey : undefined,
      eligibilityLimitMax: compForm.eligibilityLimitMaxMode === 'FIXED' && compForm.eligibilityLimitMax
        ? Number(compForm.eligibilityLimitMax)
        : undefined,
      eligibilityLimitMaxMode: compForm.eligibilityOperator === 'BETWEEN' ? compForm.eligibilityLimitMaxMode : undefined,
      eligibilityLimitMaxSettingKey: compForm.eligibilityOperator === 'BETWEEN' && compForm.eligibilityLimitMaxMode === 'SETTING'
        ? compForm.eligibilityLimitMaxSettingKey
        : undefined,
      eligibleEmployeeIds: compForm.eligibleEmployeeIds || [],
      version: editingComp?.version ? editingComp.version + 1 : 1,
      effectiveFrom: new Date().toISOString(),
    };

    if (editingComp) {
      const updated = payrollSettingsConfig.components.map(c =>
        c.id === editingComp.id ? ({ ...c, ...compData } as SalaryComponentConfig) : c
      );
      updatePayrollSettingsConfig({ components: updated });
      payrollApi.updatePayrollSettingsConfig({ components: updated }).catch(() => { });
    } else {
      const newComp: SalaryComponentConfig = {
        id: `c-${Date.now()}`,
        active: true,
        ...compData,
      } as SalaryComponentConfig;
      const updated = [...payrollSettingsConfig.components, newComp];
      updatePayrollSettingsConfig({ components: updated });
      payrollApi.updatePayrollSettingsConfig({ components: updated }).catch(() => { });
    }
    setIsCompModalOpen(false);
  };

  const handleDeleteComp = (id: string, name: string) => {
    if (window.confirm(`Are you sure you want to permanently delete the salary component "${name}"?`)) {
      const updated = payrollSettingsConfig.components.filter(c => c.id !== id);
      updatePayrollSettingsConfig({ components: updated });
    }
  };

  const earnings = payrollSettingsConfig.components.filter(c => c.type === 'EARNING');
  const deductions = payrollSettingsConfig.components.filter(c => c.type === 'DEDUCTION');

  const getCalculationDetails = (comp: SalaryComponentConfig) => {
    if (comp.calculationMethod === 'FIXED_AMOUNT') {
      return formatCurrency(comp.defaultValue);
    }
    if (comp.calculationMethod === 'PERCENTAGE') {
      return `${comp.defaultValue}% of ${comp.percentageBase || (comp.type === 'EARNING' ? 'CTC' : 'Gross')}`;
    }
    if (comp.calculationMethod === 'ATTENDANCE_OT') {
      return 'Attendance-Based Overtime (OT)';
    }
    return `Formula: ${comp.formula || '-'}`;
  };

  const activeEpfRate = currentStatutoryResolved.values.EPF_RATE ?? 12;
  const activeEsicRate = currentStatutoryResolved.values.ESIC_RATE ?? 0.75;
  const activeEsicLimit = currentStatutoryResolved.values.ESIC_LIMIT ?? 21000;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Integrated Navigation & Actions Bar */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        backgroundColor: '#FFFFFF',
        padding: '12px 18px',
        borderRadius: '14px',
        border: '1px solid #E2E8F0',
        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.02)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            borderRadius: '8px',
            backgroundColor: '#ECFEFF',
            color: '#0E7490',
            fontWeight: 750,
            fontSize: '0.84rem',
          }}>
            <Layers size={16} />
            <span>Salary Components</span>
            <span style={{
              fontSize: '0.7rem',
              padding: '1px 6px',
              borderRadius: '999px',
              backgroundColor: '#FFFFFF',
              color: '#0E7490',
              fontWeight: 700,
            }}>
              {earnings.length + deductions.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowStatutoryPanel(v => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 12px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: showStatutoryPanel ? '#F0FDFA' : '#FFFFFF',
              color: '#0E7490',
              fontWeight: 700,
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            <Scale size={15} />
            <span>Platform Statutory Rates & Limits</span>
            <Lock size={12} color="#64748B" />
            {showStatutoryPanel ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => openAddCompModal()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: '10px',
            fontWeight: 750,
            backgroundColor: '#0E7490',
            color: '#FFFFFF',
            border: 'none',
            padding: '8px 16px',
            fontSize: '0.84rem',
            cursor: 'pointer',
            boxShadow: '0 2px 5px rgba(14, 116, 144, 0.25)',
          }}
        >
          <Plus size={16} /> Add Salary Component
        </button>
      </div>

      {/* Read-Only Platform Statutory Settings Card (Companies View Only) */}
      {showStatutoryPanel && (
        <div style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid #A5F3FC',
          padding: '18px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: '#0E7490', display: 'flex', alignItems: 'center', gap: '7px' }}>
                <Scale size={16} /> Statutory Rates & Limits (Read-Only)
              </h3>
              <p style={{ margin: '3px 0 0', fontSize: '0.76rem', color: '#64748B' }}>
                Managed centrally by Platform Super Admin. Payroll automatically applies the values effective on the last day of each payroll month (currently showing values effective as of {formatIsoToDDMMYYYY(currentStatutoryResolved.asOfDate)}).
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowStatutoryHistory(v => !v)}
              style={{ fontSize: '0.76rem' }}
            >
              {showStatutoryHistory ? 'Hide History' : `View Full History (${effectiveHistory.length})`}
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: '10px' }}>
            {Object.values(currentStatutoryResolved.records).map(rec => (
              <div
                key={rec.settingKey}
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                }}
              >
                <code style={{ fontSize: '0.72rem', fontWeight: 700, color: '#0E7490' }}>{rec.settingKey}</code>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#1E293B', marginTop: '3px' }}>
                  {formatStatutoryDisplayVal(rec.value, rec.unit)}
                </div>
                <div style={{ fontSize: '0.68rem', color: '#64748B', marginTop: '2px' }}>
                  From {formatIsoToDDMMYYYY(rec.effectiveFrom)}
                </div>
              </div>
            ))}
          </div>

          {showStatutoryHistory && (
            <div style={{ overflowX: 'auto', borderTop: '1px solid #E2E8F0', paddingTop: '12px' }}>
              <table className="hrms-table" style={{ fontSize: '0.78rem' }}>
                <thead>
                  <tr>
                    <th>Setting Key</th>
                    <th>Value</th>
                    <th>Effective From</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {effectiveHistory.map(row => (
                    <tr key={row.id}>
                      <td><code>{row.settingKey}</code></td>
                      <td style={{ fontWeight: 700 }}>{formatStatutoryDisplayVal(row.value, row.unit)}</td>
                      <td>{formatIsoToDDMMYYYY(row.effectiveFrom)}</td>
                      <td style={{ color: '#64748B' }}>{row.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Addition 2: Warning banner for existing custom earning components missing statutoryWageType */}
      {missingWageTypeComponents.length > 0 && (
        <div style={{
          backgroundColor: '#FFFBEB',
          border: '1px solid #FDE68A',
          borderRadius: '12px',
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
          color: '#92400E',
          fontSize: '0.82rem',
          lineHeight: 1.45,
        }}>
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px', color: '#D97706' }} />
          <div>
            <strong>Wage type needed:</strong> The following earning component(s) do not have a Statutory Wage Type set:{' '}
            <strong>{missingWageTypeComponents.map(c => `${c.name} (${c.code})`).join(', ')}</strong>.
            Existing payroll formulas that do not use <code>WAGES</code> continue to work normally, but any payroll run using <code>WAGES</code> will be blocked until you choose <em>Included</em>, <em>Excluded</em>, or <em>Not counted</em> on each component.
          </div>
        </div>
      )}

      {/* SALARY COMPONENTS TABLES */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {/* Earnings Table */}
        <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E7ECF3', padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '14px' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#166534', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#22C55E' }} />
              Earnings & Allowances ({earnings.length})
            </h3>
          </div>

          <table className="hrms-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Code</th>
                <th>Method</th>
                <th>Calculation Details</th>
                <th>Statutory Wage Type</th>
                <th>Eligibility</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {earnings.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '32px 16px', color: '#64748B', fontSize: '13px' }}>
                    No earnings & allowances configured. Click <strong>+ Add Salary Component</strong> to create one.
                  </td>
                </tr>
              ) : (
                earnings.map(comp => {
                  const effWageType = resolveEffectiveStatutoryWageType(comp);
                  const wtStyle = effWageType ? WAGE_TYPE_LABELS[effWageType] : null;
                  return (
                    <tr key={comp.id} style={{ opacity: comp.active ? 1 : 0.55 }}>
                      <td>
                        <strong>{comp.name}</strong>
                        <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{comp.description}</div>
                      </td>
                      <td><code>{comp.code}</code></td>
                      <td><span className="status-pill eta">{comp.calculationMethod.replace(/_/g, ' ')}</span></td>
                      <td>{getCalculationDetails(comp)}</td>
                      <td>
                        {wtStyle ? (
                          <span style={{
                            display: 'inline-block',
                            padding: '2px 9px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            backgroundColor: wtStyle.bg,
                            color: wtStyle.color,
                            border: `1px solid ${wtStyle.border}`,
                            whiteSpace: 'nowrap',
                          }}>
                            {wtStyle.label}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openEditCompModal(comp)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '2px 9px',
                              borderRadius: '999px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              backgroundColor: '#FEF3C7',
                              color: '#B45309',
                              border: '1px solid #FDE68A',
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <AlertTriangle size={11} /> Wage type needed
                          </button>
                        )}
                      </td>
                      <td>
                        <span className="status-pill eta" style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}>
                          {getEligibilityBadgeLabel(comp, currentStatutoryResolved.values)}
                        </span>
                      </td>
                      <td>
                        <span className={`status-pill ${comp.active ? 'approved' : 'overdue'}`}>
                          {comp.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '4px 8px' }}
                            onClick={() => openEditCompModal(comp)}
                          >
                            <Edit3 size={13} /> Edit
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '4px 8px' }}
                            onClick={() => toggleSalaryComponent(comp.code)}
                          >
                            {comp.active ? 'Disable' : 'Enable'}
                          </button>
                          {isPrivileged && (
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ padding: '4px 8px', color: '#DC2626', borderColor: '#FECACA' }}
                              onClick={() => handleDeleteComp(comp.id, comp.name)}
                              title="Delete Component"
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Deductions Table */}
        <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E7ECF3', padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '14px' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#991B1B', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#EF4444' }} />
              Deductions & Statutory Contributions ({deductions.length})
            </h3>
          </div>

          <table className="hrms-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Code</th>
                <th>Method</th>
                <th>Calculation Details</th>
                <th>Eligibility</th>
                <th>Employee Visibility</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {deductions.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '32px 16px', color: '#64748B', fontSize: '13px' }}>
                    No deductions configured. Click <strong>+ Add Salary Component</strong> to create one.
                  </td>
                </tr>
              ) : (
                deductions.map(comp => (
                  <tr key={comp.id} style={{ opacity: comp.active ? 1 : 0.55 }}>
                    <td>
                      <strong>{comp.name}</strong>
                      <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{comp.description}</div>
                    </td>
                    <td><code>{comp.code}</code></td>
                    <td><span className="status-pill eta">{comp.calculationMethod.replace(/_/g, ' ')}</span></td>
                    <td>
                      {comp.code === 'EPF' && comp.calculationMethod !== 'FORMULA' ? (
                        <span style={{ fontWeight: 600, color: '#0F172A' }}>{activeEpfRate}% of Base (Basic + DA + Conveyance)</span>
                      ) : comp.code === 'ESIC' && comp.calculationMethod !== 'FORMULA' ? (
                        <span style={{ fontWeight: 600, color: '#0F172A' }}>{activeEsicRate}% of Gross (wage ceiling {formatCurrency(activeEsicLimit)})</span>
                      ) : (
                        <>
                          {comp.calculationMethod === 'FIXED_AMOUNT' && formatCurrency(comp.defaultValue)}
                          {comp.calculationMethod === 'PERCENTAGE' && `${comp.defaultValue}% of ${comp.percentageBase || 'Gross'}`}
                          {comp.calculationMethod === 'FORMULA' && <code style={{ fontSize: '0.78rem' }}>{comp.formula}</code>}
                        </>
                      )}
                    </td>
                    <td>
                      <span className="status-pill eta" style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}>
                        {getEligibilityBadgeLabel(comp, currentStatutoryResolved.values)}
                      </span>
                    </td>
                    <td>
                      {comp.isConfidential ? (
                        <span style={{ fontSize: '0.76rem', color: '#DC2626', fontWeight: 600 }}>
                          Confidential (OTHERS)
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.76rem', color: '#16A34A', fontWeight: 600 }}>
                          Visible
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`status-pill ${comp.active ? 'approved' : 'overdue'}`}>
                        {comp.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '4px 8px' }}
                          onClick={() => openEditCompModal(comp)}
                        >
                          <Edit3 size={13} /> Edit
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '4px 8px' }}
                          onClick={() => toggleSalaryComponent(comp.code)}
                        >
                          {comp.active ? 'Disable' : 'Enable'}
                        </button>
                        {isPrivileged && (
                          <button
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '4px 8px', color: '#DC2626', borderColor: '#FECACA' }}
                            onClick={() => handleDeleteComp(comp.id, comp.name)}
                            title="Delete Component"
                          >
                            <Trash2 size={13} /> Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* COMPONENT CREATE / EDIT MODAL */}
      {isCompModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" style={{ maxWidth: '740px', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-header">
              <h3>{editingComp ? `Edit Component: ${editingComp.name}` : 'Create Salary Component'}</h3>
              <button className="close-btn" title="Close" onClick={() => setIsCompModalOpen(false)}>
                <X size={22} />
              </button>
            </div>

            <form onSubmit={handleSaveComp} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
              <div className="modal-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', overflowY: 'auto', padding: '16px' }}>
                {compValidationError && (
                  <div style={{
                    gridColumn: '1 / -1',
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FECACA',
                    color: '#991B1B',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    fontSize: '0.84rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}>
                    <AlertCircle size={16} />
                    <span>{compValidationError}</span>
                  </div>
                )}

                <div>
                  <label className="form-label">Component Name</label>
                  <input
                    type="text"
                    className="form-control"
                    value={compForm.name}
                    onChange={e => setCompForm({ ...compForm, name: e.target.value })}
                    required
                  />
                </div>

                <div>
                  <label className="form-label">Component Code</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. HRA"
                    value={compForm.code}
                    onChange={e => handleCodeChange(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: 750 }}>Component Classification</label>
                  <select
                    className="form-control"
                    value={compForm.type}
                    onChange={e => {
                      const newType = e.target.value as 'EARNING' | 'DEDUCTION';
                      setCompForm(prev => ({
                        ...prev,
                        type: newType,
                        calculationMethod: newType === 'EARNING' ? 'PERCENTAGE' : 'FIXED_AMOUNT',
                        defaultValue: newType === 'EARNING' ? 10 : 0,
                        percentageBase: newType === 'EARNING' ? 'BASIC' : 'GROSS',
                        statutoryWageType: newType === 'EARNING'
                          ? (resolveEffectiveStatutoryWageType({ code: prev.code, type: 'EARNING', statutoryWageType: null }) || '')
                          : '',
                      }));
                    }}
                    style={{ fontWeight: 700 }}
                  >
                    <option value="EARNING">Earning & Allowance (+)</option>
                    <option value="DEDUCTION">Deduction & Statutory (-)</option>
                  </select>
                </div>

                <div>
                  <label className="form-label">Calculation Method</label>
                  <select
                    className="form-control"
                    value={compForm.calculationMethod}
                    onChange={e => setCompForm({ ...compForm, calculationMethod: e.target.value as CalculationMethod })}
                  >
                    <option value="FIXED_AMOUNT">Fixed Monthly Amount (₹)</option>
                    <option value="PERCENTAGE">Percentage (%)</option>
                    <option value="FORMULA">Custom Formula</option>
                    <option value="ATTENDANCE_OT">Attendance-Based Overtime (OT)</option>
                  </select>
                </div>

                {/* Requirement 2: Statutory Wage Type setting on every Earning component */}
                {compForm.type === 'EARNING' && (
                  <div style={{
                    gridColumn: '1 / -1',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    backgroundColor: !compForm.statutoryWageType ? '#FFFBEB' : '#F8FAFC',
                    border: `1px solid ${!compForm.statutoryWageType ? '#FCD34D' : '#E2E8F0'}`,
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                      <label className="form-label" style={{ margin: 0, fontWeight: 700 }}>
                        Statutory Wage Type *
                      </label>
                      <span style={{ fontSize: '0.72rem', color: '#64748B' }}>
                        Used to calculate auto variable <code>WAGES</code>
                      </span>
                    </div>
                    <select
                      className="form-control"
                      value={compForm.statutoryWageType}
                      onChange={e => setCompForm({ ...compForm, statutoryWageType: e.target.value as StatutoryWageType | '' })}
                      required
                    >
                      <option value="">-- Choose Statutory Wage Type (Required) --</option>
                      <option value="INCLUDED">Included (counts in core wages — default for BASIC, DA)</option>
                      <option value="EXCLUDED">Excluded (counts in 50% wage floor test — default for HRA, CONV, OT)</option>
                      <option value="NOT_COUNTED">Not counted (ignored by statutory WAGES calculation)</option>
                    </select>
                  </div>
                )}

                {compForm.calculationMethod === 'PERCENTAGE' ? (
                  <>
                    <div>
                      <label className="form-label">Percentage Value (%)</label>
                      <input
                        type="number"
                        placeholder="0"
                        className="form-control"
                        value={defaultValueDraft !== null ? defaultValueDraft : (compForm.defaultValue ? String(compForm.defaultValue) : '')}
                        onChange={e => handleDefaultValueChange(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="form-label">Base Salary</label>
                      <select
                        className="form-control"
                        value={compForm.percentageBase}
                        onChange={e => setCompForm({ ...compForm, percentageBase: e.target.value as any })}
                      >
                        <option value="BASIC">Basic Salary</option>
                        <option value="GROSS">Gross Salary</option>
                        <option value="CTC">Total CTC</option>
                      </select>
                    </div>
                  </>
                ) : compForm.calculationMethod === 'FIXED_AMOUNT' ? (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label className="form-label">Fixed Amount (₹)</label>
                    <input
                      type="number"
                      placeholder="0.00"
                      className="form-control"
                      value={defaultValueDraft !== null ? defaultValueDraft : (compForm.defaultValue ? String(compForm.defaultValue) : '')}
                      onChange={e => handleDefaultValueChange(e.target.value)}
                    />
                  </div>
                ) : compForm.calculationMethod === 'ATTENDANCE_OT' ? (
                  <div
                    style={{
                      gridColumn: '1 / -1',
                      padding: '12px 14px',
                      borderRadius: '10px',
                      backgroundColor: '#ECFEFF',
                      border: '1px solid #A5F3FC',
                      color: '#0E7490',
                      fontSize: '0.8rem',
                      lineHeight: 1.5,
                    }}
                  >
                    <strong>Attendance-Based Overtime (<code>OT</code>):</strong> Automatically resolves to the employee&apos;s
                    Approved Payable Overtime Amount for the selected payroll month (
                    <code>Hourly Rate × Approved OT Hours × Multiplier</code>). Defaults to <code>₹0</code> when the employee has no
                    approved overtime.
                  </div>
                ) : (
                  <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                      <label className="form-label" style={{ margin: 0 }}>Mathematical Formula</label>
                      <span style={{ fontSize: '0.73rem', color: '#64748B' }}>
                        Supports <code>MIN()</code>, <code>MAX()</code>, <code>CEIL()</code>, nesting, <code>+ - * /</code>, and brackets
                      </span>
                    </div>

                    {/* Functions, Auto WAGES & Platform Statutory Settings Toolbar (Requirement 4) */}
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      padding: '10px',
                      backgroundColor: '#F8FAFC',
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                    }}>
                      {/* Row 1: Functions + Auto Variable WAGES */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', marginRight: '2px' }}>
                          Functions & Auto:
                        </span>
                        <button
                          type="button"
                          onClick={() => insertTokenIntoFormula('MIN(,)', 2)}
                          style={{ padding: '3px 9px', borderRadius: '6px', border: '1px solid #7C3AED', backgroundColor: '#F5F3FF', color: '#6D28D9', fontSize: '0.74rem', fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' }}
                        >
                          MIN(a,b)
                        </button>
                        <button
                          type="button"
                          onClick={() => insertTokenIntoFormula('MAX(,)', 2)}
                          style={{ padding: '3px 9px', borderRadius: '6px', border: '1px solid #7C3AED', backgroundColor: '#F5F3FF', color: '#6D28D9', fontSize: '0.74rem', fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' }}
                        >
                          MAX(a,b)
                        </button>
                        <button
                          type="button"
                          onClick={() => insertTokenIntoFormula('CEIL()', 1)}
                          style={{ padding: '3px 9px', borderRadius: '6px', border: '1px solid #7C3AED', backgroundColor: '#F5F3FF', color: '#6D28D9', fontSize: '0.74rem', fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' }}
                        >
                          CEIL(a)
                        </button>
                        <button
                          type="button"
                          onClick={() => insertTokenIntoFormula('WAGES')}
                          title="Auto variable: MAX(Included, (Included + Excluded) * WAGE_PERCENT / 100)"
                          style={{ padding: '3px 10px', borderRadius: '6px', border: '1px solid #0E7490', backgroundColor: '#0E7490', color: '#FFFFFF', fontSize: '0.74rem', fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' }}
                        >
                          +WAGES
                        </button>
                      </div>

                      {/* Row 2: Effective Statutory Settings */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', marginRight: '2px' }}>
                          Statutory Settings:
                        </span>
                        {statutorySettingKeys.map(key => {
                          const rec = previewStatutoryResolved.records[key];
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => insertTokenIntoFormula(key)}
                              title={rec ? `${rec.label}: ${formatStatutoryDisplayVal(rec.value, rec.unit)} (effective ${formatIsoToDDMMYYYY(rec.effectiveFrom)})` : key}
                              style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #0E7490', backgroundColor: '#ECFEFF', color: '#0E7490', fontSize: '0.73rem', fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' }}
                            >
                              +{key}
                            </button>
                          );
                        })}
                      </div>

                      {/* Row 3: Salary Component Variables */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', marginRight: '2px' }}>
                          Components:
                        </span>
                        {availableFormulaVariables.map(varCode => {
                          const isOtVar = varCode === 'OT';
                          return (
                            <button
                              key={varCode}
                              type="button"
                              onClick={() => insertTokenIntoFormula(varCode)}
                              title={isOtVar ? 'Insert Approved Payable Overtime Amount (OT)' : `Insert ${varCode}`}
                              style={{
                                padding: '3px 8px',
                                borderRadius: '6px',
                                border: `1px solid ${isOtVar ? '#0E7490' : '#CBD5E1'}`,
                                backgroundColor: '#FFFFFF',
                                color: isOtVar ? '#0E7490' : '#334155',
                                fontSize: '0.73rem',
                                fontWeight: 700,
                                fontFamily: 'monospace',
                                cursor: 'pointer',
                              }}
                            >
                              +{varCode}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <input
                      ref={formulaInputRef}
                      type="text"
                      className="form-control"
                      placeholder="e.g. MIN(WAGES,EPF_LIMIT)*EPF_RATE/100 or CEIL(WAGES*ESIC_RATE/100)"
                      value={compForm.formula}
                      onChange={e => setCompForm({ ...compForm, formula: e.target.value })}
                      style={{
                        fontFamily: 'monospace',
                        borderColor: !formulaValidation.isValid && compForm.formula.trim() ? '#EF4444' : undefined,
                      }}
                    />

                    {/* Validation Errors / Warnings */}
                    {!formulaValidation.isValid && compForm.formula.trim() && (
                      <div style={{ fontSize: '0.76rem', color: '#DC2626', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', padding: '7px 10px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <AlertCircle size={14} />
                        <span>{formulaValidation.error}</span>
                      </div>
                    )}

                    {formulaValidation.isValid && formulaValidation.warning && (
                      <div style={{ fontSize: '0.76rem', color: '#B45309', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', padding: '7px 10px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Info size={14} />
                        <span>{formulaValidation.warning}</span>
                      </div>
                    )}

                    {/* Interactive Live Preview showing WAGES and Rates/Limits Used (Requirement 4) */}
                    {formulaValidation.isValid && compForm.formula.trim() && (
                      <div style={{
                        fontSize: '0.76rem',
                        color: '#155E75',
                        backgroundColor: '#ECFEFF',
                        border: '1px solid #A5F3FC',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                          <strong style={{ color: '#0E7490' }}>Live Preview (Same Shared Engine)</strong>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.72rem' }}>
                              CTC ₹
                              <input
                                type="number"
                                min="0"
                                step="1000"
                                value={previewCtc}
                                onChange={e => setPreviewCtc(Math.max(0, Number(e.target.value) || 0))}
                                style={{ width: '76px', padding: '2px 6px', borderRadius: '6px', border: '1px solid #A5F3FC', backgroundColor: '#FFFFFF', fontSize: '0.74rem', fontWeight: 700 }}
                              />
                            </label>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.72rem' }}>
                              OT ₹
                              <input
                                type="number"
                                min="0"
                                step="500"
                                value={previewOt}
                                onChange={e => setPreviewOt(Math.max(0, Number(e.target.value) || 0))}
                                style={{ width: '68px', padding: '2px 6px', borderRadius: '6px', border: '1px solid #A5F3FC', backgroundColor: '#FFFFFF', fontSize: '0.74rem', fontWeight: 700 }}
                              />
                            </label>
                            <select
                              value={previewMonth}
                              onChange={e => setPreviewMonth(Number(e.target.value))}
                              style={{ padding: '2px 5px', borderRadius: '6px', border: '1px solid #A5F3FC', backgroundColor: '#FFFFFF', fontSize: '0.72rem', fontWeight: 600 }}
                            >
                              {['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, idx) => (
                                <option key={m} value={idx + 1}>{m}</option>
                              ))}
                            </select>
                            <input
                              type="number"
                              min="2020"
                              max="2040"
                              value={previewYear}
                              onChange={e => setPreviewYear(Number(e.target.value) || nowDate.getFullYear())}
                              style={{ width: '58px', padding: '2px 5px', borderRadius: '6px', border: '1px solid #A5F3FC', backgroundColor: '#FFFFFF', fontSize: '0.72rem', fontWeight: 600 }}
                            />
                          </div>
                        </div>

                        {liveFormulaPreview?.error ? (
                          <div style={{ color: '#B91C1C', fontWeight: 600 }}>{liveFormulaPreview.error}</div>
                        ) : liveFormulaPreview && (
                          <>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                              <div>
                                Computed <strong>WAGES = ₹{liveFormulaPreview.wages.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</strong>
                                {liveFormulaPreview.usedSettings.length > 0 && (
                                  <span style={{ marginLeft: '8px', color: '#0E7490' }}>
                                    | Settings ({formatIsoToDDMMYYYY(previewStatutoryResolved.asOfDate)}):{' '}
                                    {liveFormulaPreview.usedSettings.map(s => `${s.key}=${formatStatutoryDisplayVal(s.value, s.unit)}`).join(', ')}
                                  </span>
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {!liveFormulaPreview.eligible ? (
                                  <span style={{ padding: '2px 8px', borderRadius: '999px', backgroundColor: '#FEF3C7', color: '#B45309', fontWeight: 700 }}>
                                    Not applicable (Eligibility rule)
                                  </span>
                                ) : (
                                  <strong style={{ fontSize: '0.88rem', color: '#0E7490' }}>
                                    Result: ₹{liveFormulaPreview.isCeilResult ? liveFormulaPreview.result : liveFormulaPreview.result.toFixed(2)}
                                    {liveFormulaPreview.isCeilResult && <span style={{ fontSize: '0.68rem', fontWeight: 600, marginLeft: '4px' }}>(CEIL)</span>}
                                  </strong>
                                )}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="form-label">Description / Purpose</label>
                  <textarea
                    className="form-control"
                    rows={2}
                    value={compForm.description}
                    onChange={e => setCompForm({ ...compForm, description: e.target.value })}
                  />
                </div>

                {compForm.type === 'DEDUCTION' && (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem' }}>
                      <input
                        type="checkbox"
                        checked={compForm.isConfidential}
                        onChange={e => setCompForm({ ...compForm, isConfidential: e.target.checked })}
                      />
                      Mark as Confidential (Displays under generic OTHERS on employee payslips)
                    </label>
                  </div>
                )}

                {/* Eligibility & Applicability Section */}
                <div style={{
                  gridColumn: '1 / -1',
                  border: '1px solid #E2E8F0',
                  borderRadius: '12px',
                  padding: '14px',
                  backgroundColor: '#F8FAFC',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#0F172A', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Sliders size={15} color="#0E7490" />
                      Component Eligibility Rules
                    </div>
                    <span style={{ fontSize: '0.74rem', color: '#64748B' }}>
                      Shared calculation engine
                    </span>
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#64748B', marginBottom: '10px' }}>
                    Control which employees qualify for this component across salary structures, onboarding, previews, payroll runs, and payslips.
                  </div>

                  {/* 3 Eligibility Modes */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', marginBottom: '12px' }}>
                    <button
                      type="button"
                      onClick={() => setCompForm({ ...compForm, eligibilityType: 'ALL' })}
                      style={{
                        padding: '10px 8px',
                        borderRadius: '8px',
                        border: `1.5px solid ${compForm.eligibilityType === 'ALL' ? '#0E7490' : '#E2E8F0'}`,
                        backgroundColor: compForm.eligibilityType === 'ALL' ? '#ECFEFF' : '#FFFFFF',
                        color: compForm.eligibilityType === 'ALL' ? '#0E7490' : '#334155',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>All Employees</div>
                      <div style={{ fontSize: '0.70rem', color: '#64748B', marginTop: '2px' }}>Every payroll employee</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCompForm({ ...compForm, eligibilityType: 'SALARY_CONDITION' })}
                      style={{
                        padding: '10px 8px',
                        borderRadius: '8px',
                        border: `1.5px solid ${compForm.eligibilityType === 'SALARY_CONDITION' ? '#0E7490' : '#E2E8F0'}`,
                        backgroundColor: compForm.eligibilityType === 'SALARY_CONDITION' ? '#ECFEFF' : '#FFFFFF',
                        color: compForm.eligibilityType === 'SALARY_CONDITION' ? '#0E7490' : '#334155',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>Salary Condition</div>
                      <div style={{ fontSize: '0.70rem', color: '#64748B', marginTop: '2px' }}>WAGES / CTC / Basic / Gross</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCompForm({ ...compForm, eligibilityType: 'SELECTED_EMPLOYEES' })}
                      style={{
                        padding: '10px 8px',
                        borderRadius: '8px',
                        border: `1.5px solid ${compForm.eligibilityType === 'SELECTED_EMPLOYEES' ? '#0E7490' : '#E2E8F0'}`,
                        backgroundColor: compForm.eligibilityType === 'SELECTED_EMPLOYEES' ? '#ECFEFF' : '#FFFFFF',
                        color: compForm.eligibilityType === 'SELECTED_EMPLOYEES' ? '#0E7490' : '#334155',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>Selected Employees</div>
                      <div style={{ fontSize: '0.70rem', color: '#64748B', marginTop: '2px' }}>
                        {compForm.eligibleEmployeeIds?.length || 0} selected
                      </div>
                    </button>
                  </div>

                  {/* Mode-specific panels */}
                  {compForm.eligibilityType === 'SALARY_CONDITION' && (
                    <div style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.78rem' }}>Eligibility Based On</label>
                          <select
                            className="form-control"
                            style={{ fontSize: '0.82rem' }}
                            value={compForm.eligibilityBase}
                            onChange={e => setCompForm({ ...compForm, eligibilityBase: e.target.value as ComponentEligibilityBase })}
                          >
                            <option value="WAGES">Statutory Wages (WAGES — Full Month)</option>
                            <option value="CTC">Monthly CTC</option>
                            <option value="BASIC">Basic Salary</option>
                            <option value="GROSS">Gross Salary</option>
                          </select>
                        </div>

                        <div>
                          <label className="form-label" style={{ fontSize: '0.78rem' }}>Operator</label>
                          <select
                            className="form-control"
                            style={{ fontSize: '0.82rem' }}
                            value={compForm.eligibilityOperator}
                            onChange={e => setCompForm({ ...compForm, eligibilityOperator: e.target.value as ComponentEligibilityOperator })}
                          >
                            <option value=">">&gt; Greater Than</option>
                            <option value=">=">&gt;= Greater Than or Equal To</option>
                            <option value="<">&lt; Less Than</option>
                            <option value="<=">&lt;= Less Than or Equal To</option>
                            <option value="=">= Equal To</option>
                            <option value="BETWEEN">BETWEEN (Range)</option>
                          </select>
                        </div>
                      </div>

                      {/* Limit Value: Fixed Amount OR Platform Statutory Setting (Requirement 5) */}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr', gap: '8px', alignItems: 'end' }}>
                        <div>
                          <label className="form-label" style={{ fontSize: '0.78rem' }}>
                            {compForm.eligibilityOperator === 'BETWEEN' ? 'Min Limit Type' : 'Salary Limit Type'}
                          </label>
                          <select
                            className="form-control"
                            style={{ fontSize: '0.82rem' }}
                            value={compForm.eligibilityLimitMode}
                            onChange={e => setCompForm({ ...compForm, eligibilityLimitMode: e.target.value as EligibilityLimitMode })}
                          >
                            <option value="FIXED">Fixed Number (₹)</option>
                            <option value="SETTING">Statutory Setting (Dynamic)</option>
                          </select>
                        </div>

                        <div>
                          <label className="form-label" style={{ fontSize: '0.78rem' }}>
                            {compForm.eligibilityLimitMode === 'SETTING'
                              ? 'Statutory Setting Key'
                              : (compForm.eligibilityOperator === 'BETWEEN' ? 'Min Salary (₹)' : 'Salary Limit (₹)')}
                          </label>
                          {compForm.eligibilityLimitMode === 'SETTING' ? (
                            <select
                              className="form-control"
                              style={{ fontSize: '0.82rem' }}
                              value={compForm.eligibilityLimitSettingKey}
                              onChange={e => setCompForm({ ...compForm, eligibilityLimitSettingKey: e.target.value })}
                            >
                              {statutorySettingKeys.map(key => {
                                const rec = currentStatutoryResolved.records[key];
                                return (
                                  <option key={key} value={key}>
                                    {key} ({rec ? formatStatutoryDisplayVal(rec.value, rec.unit) : ''})
                                  </option>
                                );
                              })}
                            </select>
                          ) : (
                            <input
                              type="number"
                              min="0"
                              step="1"
                              placeholder="e.g. 21000"
                              className="form-control"
                              style={{ fontSize: '0.82rem' }}
                              value={limitDraft !== null ? limitDraft : (compForm.eligibilityLimit ? String(compForm.eligibilityLimit) : '')}
                              onChange={e => handleLimitChange(e.target.value)}
                              required
                            />
                          )}
                        </div>
                      </div>

                      {compForm.eligibilityOperator === 'BETWEEN' && (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr', gap: '8px', alignItems: 'end' }}>
                          <div>
                            <label className="form-label" style={{ fontSize: '0.78rem' }}>Max Limit Type</label>
                            <select
                              className="form-control"
                              style={{ fontSize: '0.82rem' }}
                              value={compForm.eligibilityLimitMaxMode}
                              onChange={e => setCompForm({ ...compForm, eligibilityLimitMaxMode: e.target.value as EligibilityLimitMode })}
                            >
                              <option value="FIXED">Fixed Number (₹)</option>
                              <option value="SETTING">Statutory Setting (Dynamic)</option>
                            </select>
                          </div>
                          <div>
                            <label className="form-label" style={{ fontSize: '0.78rem' }}>
                              {compForm.eligibilityLimitMaxMode === 'SETTING' ? 'Upper Statutory Setting' : 'Max Salary (₹)'}
                            </label>
                            {compForm.eligibilityLimitMaxMode === 'SETTING' ? (
                              <select
                                className="form-control"
                                style={{ fontSize: '0.82rem' }}
                                value={compForm.eligibilityLimitMaxSettingKey}
                                onChange={e => setCompForm({ ...compForm, eligibilityLimitMaxSettingKey: e.target.value })}
                              >
                                {statutorySettingKeys.map(key => {
                                  const rec = currentStatutoryResolved.records[key];
                                  return (
                                    <option key={key} value={key}>
                                      {key} ({rec ? formatStatutoryDisplayVal(rec.value, rec.unit) : ''})
                                    </option>
                                  );
                                })}
                              </select>
                            ) : (
                              <input
                                type="number"
                                min="0"
                                step="1"
                                placeholder="e.g. 50000"
                                className="form-control"
                                style={{ fontSize: '0.82rem' }}
                                value={limitMaxDraft !== null ? limitMaxDraft : (compForm.eligibilityLimitMax ? String(compForm.eligibilityLimitMax) : '')}
                                onChange={e => handleLimitMaxChange(e.target.value)}
                                required
                              />
                            )}
                          </div>
                        </div>
                      )}

                      <div style={{ fontSize: '0.74rem', color: '#0E7490', backgroundColor: '#ECFEFF', padding: '7px 10px', borderRadius: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Info size={14} />
                        <span>
                          Rule: Applies when <strong>{compForm.eligibilityBase}</strong>{' '}
                          {compForm.eligibilityBase === 'WAGES' ? '(full-month, before unpaid leave) ' : ''}
                          {compForm.eligibilityOperator}{' '}
                          <strong>
                            {compForm.eligibilityLimitMode === 'SETTING'
                              ? `${compForm.eligibilityLimitSettingKey} (${formatCurrency(currentStatutoryResolved.values[compForm.eligibilityLimitSettingKey] ?? 0)})`
                              : formatCurrency(Number(limitDraft !== null ? (limitDraft || 0) : compForm.eligibilityLimit) || 0)}
                          </strong>
                          {compForm.eligibilityOperator === 'BETWEEN' && (
                            <>
                              {' '}and{' '}
                              <strong>
                                {compForm.eligibilityLimitMaxMode === 'SETTING'
                                  ? `${compForm.eligibilityLimitMaxSettingKey} (${formatCurrency(currentStatutoryResolved.values[compForm.eligibilityLimitMaxSettingKey] ?? 0)})`
                                  : formatCurrency(Number(limitMaxDraft !== null ? (limitMaxDraft || 0) : compForm.eligibilityLimitMax) || 0)}
                              </strong>
                            </>
                          )}
                        </span>
                      </div>
                    </div>
                  )}

                  {compForm.eligibilityType === 'SELECTED_EMPLOYEES' && (
                    <div style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                        <div style={{ position: 'relative', flex: 1 }}>
                          <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
                          <input
                            type="text"
                            placeholder="Search by name, ID, or department..."
                            value={empSearchQuery}
                            onChange={e => setEmpSearchQuery(e.target.value)}
                            className="form-control"
                            style={{ paddingLeft: '30px', fontSize: '0.8rem', height: '34px' }}
                          />
                        </div>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.74rem', padding: '4px 8px' }}
                            onClick={() => {
                              const allIds = employees.map(e => e.employeeId || e.id);
                              setCompForm({ ...compForm, eligibleEmployeeIds: allIds });
                            }}
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.74rem', padding: '4px 8px' }}
                            onClick={() => setCompForm({ ...compForm, eligibleEmployeeIds: [] })}
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid #F1F5F9', borderRadius: '6px' }}>
                        {filteredPickerEmployees.length === 0 ? (
                          <div style={{ padding: '16px', textAlign: 'center', color: '#94A3B8', fontSize: '0.78rem' }}>
                            No employees match your search query.
                          </div>
                        ) : (
                          filteredPickerEmployees.map(emp => {
                            const empId = emp.employeeId || emp.id;
                            const isChecked = compForm.eligibleEmployeeIds?.includes(empId);
                            return (
                              <label
                                key={emp.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '10px',
                                  padding: '6px 10px',
                                  borderBottom: '1px solid #F8FAFC',
                                  cursor: 'pointer',
                                  backgroundColor: isChecked ? '#F0FDFA' : 'transparent',
                                  fontSize: '0.8rem',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  style={{ accentColor: '#0E7490' }}
                                  checked={isChecked}
                                  onChange={e => {
                                    if (e.target.checked) {
                                      setCompForm({
                                        ...compForm,
                                        eligibleEmployeeIds: [...(compForm.eligibleEmployeeIds || []), empId],
                                      });
                                    } else {
                                      setCompForm({
                                        ...compForm,
                                        eligibleEmployeeIds: (compForm.eligibleEmployeeIds || []).filter(id => id !== empId),
                                      });
                                    }
                                  }}
                                />
                                <div style={{ flex: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <div>
                                    <span style={{ fontWeight: 600, color: '#1E293B' }}>{emp.firstName} {emp.lastName}</span>
                                    <span style={{ marginLeft: '6px', fontSize: '0.72rem', color: '#64748B' }}>({emp.employeeId})</span>
                                  </div>
                                  <span style={{ fontSize: '0.72rem', color: '#64748B', backgroundColor: '#F1F5F9', padding: '2px 6px', borderRadius: '4px' }}>
                                    {emp.department || 'General'}
                                  </span>
                                </div>
                              </label>
                            );
                          })
                        )}
                      </div>
                      <div style={{ marginTop: '6px', fontSize: '0.74rem', color: '#64748B', textAlign: 'right' }}>
                        <strong>{compForm.eligibleEmployeeIds?.length || 0}</strong> of {employees.length} employees selected
                      </div>
                    </div>
                  )}

                  {compForm.eligibilityType === 'ALL' && (
                    <div style={{ fontSize: '0.76rem', color: '#475569', fontStyle: 'italic', padding: '6px 2px' }}>
                      ✓ This component will be applied to all employees covered by the payroll policy.
                    </div>
                  )}
                </div>
              </div>

              <div className="modal-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '12px 16px', borderTop: '1px solid #E2E8F0' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setIsCompModalOpen(false)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={compForm.calculationMethod === 'FORMULA' && !formulaValidation.isValid}
                >
                  {editingComp ? 'Update Component' : 'Create Component'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
