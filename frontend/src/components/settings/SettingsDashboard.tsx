import React from 'react';
import { useHRMS } from '../../context/HRMSContext';
import {
  Building2,
  Clock,
  CalendarDays,
  CreditCard,
  Trophy,
  ChevronRight,
  User,
  Banknote,
  Layers,
  type LucideIcon
} from 'lucide-react';
import { NewSettingsSection } from '../../types/settings';
import './SettingsDashboard.css';

interface SettingsDashboardProps {
  onSelectSection: (section: NewSettingsSection) => void;
  searchQuery?: string;
}

interface SettingsRowItem {
  id: NewSettingsSection;
  title: string;
  description: string;
  icon: LucideIcon;
  color: string;
  bgColor: string;
  statusBadge: string | null;
}

interface SettingsGroup {
  key: string;
  items: SettingsRowItem[];
}

export const SettingsDashboard: React.FC<SettingsDashboardProps> = ({
  onSelectSection,
  searchQuery = ''
}) => {
  const {
    companyInfo,
    masterAttendancePolicies,
    masterLeavePolicies,
    payrollSettingsConfig,
    rewardPolicies,
    currentUser
  } = useHRMS();

  const isEmployee = currentUser.role === 'Employee';

  const activeAttCount = masterAttendancePolicies.filter(p => p.status === 'Active').length;
  const activeLeaveCount = masterLeavePolicies.filter(p => p.status === 'Active').length;
  const activeSalaryComps = (payrollSettingsConfig.components || []).filter(c => c.active).length;
  const activeRewardsCount = rewardPolicies.filter(p => p.status === 'Active').length;

  const groups: SettingsGroup[] = [
    {
      key: 'account_org',
      items: [
        {
          id: 'my_profile',
          title: 'Personal Profile & Credentials',
          description: 'Contact details, password and notification preferences.',
          icon: User,
          color: '#0E7490',
          bgColor: '#ECFEFF',
          statusBadge: `${currentUser.name} (${currentUser.role})`
        },
        {
          id: 'company_details',
          title: 'Company Details',
          description: 'Company registration, branches and departments.',
          icon: Building2,
          color: '#0E7490',
          bgColor: '#ECFEFF',
          statusBadge: companyInfo.companyName || 'Configure Details'
        },
        {
          id: 'integrations',
          title: 'Third-Party Integrations & APIs',
          description: 'WhatsApp, Gmail, Tally and other connected services.',
          icon: Layers,
          color: '#0E7490',
          bgColor: '#ECFEFF',
          statusBadge: null
        }
      ]
    },
    {
      key: 'time_attendance',
      items: [
        {
          id: 'attendance_time',
          title: 'Attendance & Time',
          description: 'Shifts, overtime and GPS geofences.',
          icon: Clock,
          color: '#1D4ED8',
          bgColor: '#EFF6FF',
          statusBadge: `${activeAttCount} active ${activeAttCount === 1 ? 'policy' : 'policies'}`
        },
        {
          id: 'leave_management',
          title: 'Leave Management',
          description: 'Leave balances, unpaid leave and approvals.',
          icon: CalendarDays,
          color: '#7C3AED',
          bgColor: '#F3E8FF',
          statusBadge: `${activeLeaveCount} active ${activeLeaveCount === 1 ? 'policy' : 'policies'}`
        }
      ]
    },
    {
      key: 'payroll_incentives',
      items: [
        {
          id: 'payroll_settings',
          title: 'Payroll Settings',
          description: 'Salary components, deductions and contributions.',
          icon: CreditCard,
          color: '#15803D',
          bgColor: '#ECFDF5',
          statusBadge: `${activeSalaryComps} active ${activeSalaryComps === 1 ? 'component' : 'components'}`
        },
        {
          id: 'rewards_recognition',
          title: 'Rewards & Recognition',
          description: 'Attendance rewards and eligibility.',
          icon: Trophy,
          color: '#EA580C',
          bgColor: '#FFF7ED',
          statusBadge: `${activeRewardsCount} active ${activeRewardsCount === 1 ? 'program' : 'programs'}`
        },
        {
          id: 'advance_loan_policy',
          title: 'Advance Salary Policy',
          description: 'Advance limits and repayment terms.',
          icon: Banknote,
          color: '#15803D',
          bgColor: '#ECFDF5',
          statusBadge: null
        }
      ]
    }
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const visibleGroups = groups
    .map(group => ({
      ...group,
      items: group.items.filter(item => {
        if (isEmployee && item.id !== 'my_profile') return false;
        if (!normalizedQuery) return true;
        return (
          item.title.toLowerCase().includes(normalizedQuery) ||
          item.description.toLowerCase().includes(normalizedQuery) ||
          (item.statusBadge ? item.statusBadge.toLowerCase().includes(normalizedQuery) : false)
        );
      })
    }))
    .filter(group => group.items.length > 0);

  if (visibleGroups.length === 0) {
    return (
      <div className="settings-list-empty">
        No settings match your search for "{searchQuery}".
      </div>
    );
  }

  return (
    <div className="settings-list-card" role="region" aria-label="Settings Categories">
      {visibleGroups.map(group => (
        <div key={group.key} className="settings-list-group" data-group={group.key}>
          {group.items.map(item => {
            const Icon = item.icon;
            return (
              <div key={item.id} className="settings-list-row-wrap">
                <button
                  type="button"
                  className="settings-list-row"
                  data-section-id={item.id}
                  onClick={() => onSelectSection(item.id)}
                >
                  <span
                    className="settings-list-icon"
                    style={{ backgroundColor: item.bgColor, color: item.color }}
                    aria-hidden="true"
                  >
                    <Icon size={20} />
                  </span>

                  <span className="settings-list-copy">
                    <span className="settings-list-title">{item.title}</span>
                    <span className="settings-list-desc">{item.description}</span>
                  </span>

                  <span className="settings-list-badge-slot">
                    {item.statusBadge ? (
                      <span className="settings-list-badge" title={item.statusBadge}>
                        {item.statusBadge}
                      </span>
                    ) : null}
                  </span>

                  <span className="settings-list-chevron" aria-hidden="true">
                    <ChevronRight size={18} />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
};
