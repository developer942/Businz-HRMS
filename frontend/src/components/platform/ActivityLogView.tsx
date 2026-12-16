import React, { useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { saasService } from '../../services/saasService';
import { formatActionLabel, formatDateTimeDDMMYYYY, summarizeJsonDiff } from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface ActivityLogViewProps {
  companies: Array<{ id: string; name: string }>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export const ActivityLogView: React.FC<ActivityLogViewProps> = ({ companies, onNotify }) => {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const loadLogs = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await saasService.listAuditLogs({
        companyId: companyFilter || undefined,
        search: search.trim() || undefined,
        limit: 200,
      });
      setLogs(data || []);
    } catch (err: any) {
      const msg = err?.message || 'Cannot connect to the database. Please try again.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs();
  }, [companyFilter]);

  const filtered = logs.filter((log) => {
    if (categoryFilter === 'ALL') return true;
    const act = String(log.action || '').toUpperCase();
    if (categoryFilter === 'LOGIN') return act.includes('LOGIN') || act.includes('2FA') || act.includes('TIMEOUT');
    if (categoryFilter === 'COMPANY') return act.includes('COMPANY') && !act.includes('MODULE') && !act.includes('PLAN');
    if (categoryFilter === 'PLAN') return act.includes('PLAN') || act.includes('TRIAL') || act.includes('LIMIT');
    if (categoryFilter === 'MODULE') return act.includes('MODULE');
    if (categoryFilter === 'PAYMENT') return act.includes('PAYMENT');
    if (categoryFilter === 'SUSPENSION') return act.includes('SUSPEND') || act.includes('REACTIVATE');
    return true;
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Activity Log</h2>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
            Complete record of Super Admin sign-ins, company changes, plan updates, module toggles, payments, and suspensions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLogs()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '9px 14px',
            borderRadius: 12,
            border: '1px solid #E7ECF3',
            background: '#FFFFFF',
            color: '#1E293B',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* Filters */}
      <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ position: 'relative', flex: '1 1 240px' }}>
          <Search size={16} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadLogs();
            }}
            placeholder="Search by admin, action, company, or reason…"
            style={{ width: '100%', padding: '9px 12px 9px 36px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 14 }}
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', background: '#FFFFFF', fontSize: 14 }}
        >
          <option value="ALL">All Activity</option>
          <option value="LOGIN">Logins & Security</option>
          <option value="COMPANY">Company Changes</option>
          <option value="PLAN">Plans, Trials & Limits</option>
          <option value="MODULE">Module Changes</option>
          <option value="PAYMENT">Payments</option>
          <option value="SUSPENSION">Suspensions & Reactivations</option>
        </select>

        <select
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', background: '#FFFFFF', fontSize: 14 }}
        >
          <option value="">All Companies</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => void loadLogs()}
          style={{ padding: '9px 16px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
        >
          Apply
        </button>
      </div>

      {/* Table / Loading / Error / Empty */}
      {loading && logs.length === 0 ? (
        <PortalStateCard variant="loading" message="Loading activity log…" />
      ) : error ? (
        <PortalStateCard variant="error" title="Unable to Load Activity Log" message={error} onRetry={() => void loadLogs()} />
      ) : filtered.length === 0 ? (
        <PortalStateCard variant="empty" title="No Activity Entries" message="No activity entries match your filters." />
      ) : (
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 16px' }}>Time</th>
                  <th style={{ padding: '12px 14px' }}>Who</th>
                  <th style={{ padding: '12px 14px' }}>What</th>
                  <th style={{ padding: '12px 14px' }}>Old Value</th>
                  <th style={{ padding: '12px 14px' }}>New Value</th>
                  <th style={{ padding: '12px 14px' }}>IP</th>
                  <th style={{ padding: '12px 16px' }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => (
                  <tr key={log.id} style={{ borderBottom: '1px solid #F1F5F9', verticalAlign: 'top' }}>
                    <td style={{ padding: '12px 16px', whiteSpace: 'nowrap', color: '#64748B' }}>
                      {formatDateTimeDDMMYYYY(log.created_at)}
                    </td>
                    <td style={{ padding: '12px 14px', fontWeight: 600, color: '#1E293B' }}>{log.actor_email}</td>
                    <td style={{ padding: '12px 14px' }}>
                      <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 9999, background: '#ECFEFF', color: '#0E7490', fontWeight: 600, fontSize: 12 }}>
                        {formatActionLabel(log.action)}
                      </span>
                      {(log.target_company_name || log.target_company_id) && (
                        <div style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
                          {log.target_company_name || log.target_company_id}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#64748B', maxWidth: 200 }}>
                      {summarizeJsonDiff(log.old_values)}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#1E293B', maxWidth: 220 }}>
                      {summarizeJsonDiff(log.new_values)}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#64748B', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 12 }}>
                      {log.ip_address || '—'}
                    </td>
                    <td style={{ padding: '12px 16px', color: '#475569', maxWidth: 240 }}>
                      {log.reason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
