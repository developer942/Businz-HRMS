import React, { useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { saasService } from '../../services/saasService';
import { PORTAL_UI, formatActionLabel, formatDateTimeDDMMYYYY, summarizeJsonDiff } from './portalHelpers';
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Single Page Title & Refresh Button in One Line */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h2 style={PORTAL_UI.pageTitle}>Activity Log</h2>
          <p style={PORTAL_UI.pageSubtitle}>
            Audit trail of sign-ins, company changes, plan updates, modules, payments, and suspensions.
          </p>
        </div>
        <div className="sa-page-actions">
          <button
            type="button"
            className="sa-btn-secondary"
            onClick={() => void loadLogs()}
            style={PORTAL_UI.btnSecondary}
          >
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      </div>

      {/* Filters (All 40px height) */}
      <div style={{ ...PORTAL_UI.card, padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 200 }}>
          <Search size={16} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadLogs();
            }}
            placeholder="Search by admin, action, company, or reason…"
            style={{ ...PORTAL_UI.input, paddingLeft: 36, border: '1px solid #E2E8F0' }}
          />
        </div>

        <select
          className="sa-filter-select"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          style={{ ...PORTAL_UI.select, width: 'auto', minWidth: 170, border: '1px solid #E2E8F0', fontSize: 13.5 }}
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
          className="sa-filter-select"
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
          style={{ ...PORTAL_UI.select, width: 'auto', minWidth: 170, border: '1px solid #E2E8F0', fontSize: 13.5 }}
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
          className="sa-btn-primary"
          onClick={() => void loadLogs()}
          style={PORTAL_UI.btnPrimary}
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
        <div style={PORTAL_UI.tableCard}>
          <div style={{ overflowX: 'auto' }}>
            <table data-testid="sa-activity-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px 12px 14px' }}>Time</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px' }}>Who</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px' }}>What</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px' }}>Old Value</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px' }}>New Value</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px' }}>IP</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px 12px 10px' }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => (
                  <tr key={log.id} style={{ height: 54, borderBottom: '1px solid #F1F5F9', verticalAlign: 'middle' }}>
                    <td style={{ padding: '10px 10px 10px 14px', whiteSpace: 'nowrap', color: '#64748B', fontVariantNumeric: 'tabular-nums' }}>
                      {formatDateTimeDDMMYYYY(log.created_at)}
                    </td>
                    <td style={{ padding: '10px 10px', maxWidth: 155 }}>
                      <div
                        title={log.actor_email}
                        style={{ fontWeight: 600, color: '#1E293B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 145 }}
                      >
                        {log.actor_email}
                      </div>
                    </td>
                    <td style={{ padding: '10px 10px', whiteSpace: 'nowrap', maxWidth: 155 }}>
                      <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 9999, background: '#ECFEFF', color: '#0E7490', fontWeight: 600, fontSize: 11, whiteSpace: 'nowrap' }}>
                        {formatActionLabel(log.action)}
                      </span>
                      {(log.target_company_name || log.target_company_id) && (
                        <div
                          title={log.target_company_name || log.target_company_id}
                          style={{ fontSize: 11, color: '#64748B', marginTop: 3, maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        >
                          {log.target_company_name || log.target_company_id}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '10px 10px', color: '#64748B', maxWidth: 130 }}>
                      <div
                        title={summarizeJsonDiff(log.old_values)}
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}
                      >
                        {summarizeJsonDiff(log.old_values)}
                      </div>
                    </td>
                    <td style={{ padding: '10px 10px', color: '#1E293B', maxWidth: 155 }}>
                      <div
                        title={summarizeJsonDiff(log.new_values)}
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 145 }}
                      >
                        {summarizeJsonDiff(log.new_values)}
                      </div>
                    </td>
                    <td style={{ padding: '10px 10px', color: '#64748B', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 11.5 }}>
                      {log.ip_address || '—'}
                    </td>
                    <td style={{ padding: '10px 14px 10px 10px', color: '#475569', maxWidth: 165 }}>
                      <div
                        title={log.reason || '—'}
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 155 }}
                      >
                        {log.reason || '—'}
                      </div>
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
