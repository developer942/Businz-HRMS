import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { RefreshCw, AlertCircle, FileSpreadsheet, FileText } from 'lucide-react';
import {
  callTrackingService,
  type CallAccessMeta,
  type CallReportTableResponse,
  type CallReportType,
} from '../../services/callTrackingService';

interface CallTrackingReportTableProps {
  reportType: CallReportType;
  dateFrom: string;
  dateTo: string;
  searchQuery?: string;
}

export const CallTrackingReportTable: React.FC<CallTrackingReportTableProps> = ({
  reportType,
  dateFrom,
  dateTo,
  searchQuery = '',
}) => {
  const [report, setReport] = useState<CallReportTableResponse | null>(null);
  const [meta, setMeta] = useState<CallAccessMeta | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getReport(reportType, {
        dateFrom,
        dateTo,
      });
      setReport(res.data);
      setMeta(res.meta || null);
    } catch (err: any) {
      setError(err?.message || 'Unable to load call report.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [reportType, dateFrom, dateTo]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const filteredRows = useMemo(() => {
    const rows = report?.rows || [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      Object.values(row).some((val) => String(val ?? '').toLowerCase().includes(q))
    );
  }, [report, searchQuery]);

  const handleDownload = async (format: 'xlsx' | 'pdf') => {
    setExporting(format);
    setExportError(null);
    try {
      await callTrackingService.exportReport(reportType, format, {
        dateFrom,
        dateTo,
      });
    } catch (err: any) {
      setExportError(err?.message || `Unable to export ${format.toUpperCase()} report.`);
    } finally {
      setExporting(null);
    }
  };

  const scopeBadge =
    meta?.scope === 'all'
      ? 'Company-wide'
      : meta?.scope === 'team'
        ? 'My Team Only'
        : meta?.scope === 'own'
          ? 'My Calls Only'
          : null;

  return (
    <div data-testid={`call-report-view-${reportType}`}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px',
          marginBottom: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {scopeBadge && (
            <span
              style={{
                backgroundColor: '#ECFEFF',
                color: '#0E7490',
                border: '1px solid #A5F3FC',
                fontSize: '0.73rem',
                fontWeight: 700,
                padding: '3px 10px',
                borderRadius: '999px',
              }}
            >
              Scope: {scopeBadge}
            </span>
          )}
          <span style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>
            {filteredRows.length} {filteredRows.length === 1 ? 'row' : 'rows'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={loadReport}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
              color: '#334155',
              fontSize: '0.78rem',
              fontWeight: 700,
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>

          {meta?.canExport !== false && (
            <>
              <button
                type="button"
                data-testid={`call-report-export-xlsx-${reportType}`}
                disabled={Boolean(exporting) || loading}
                onClick={() => handleDownload('xlsx')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: '1px solid #0E7490',
                  backgroundColor: '#0E7490',
                  color: '#FFFFFF',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: exporting ? 'wait' : 'pointer',
                }}
              >
                <FileSpreadsheet size={14} />
                <span>{exporting === 'xlsx' ? 'Exporting…' : 'Excel'}</span>
              </button>
              <button
                type="button"
                data-testid={`call-report-export-pdf-${reportType}`}
                disabled={Boolean(exporting) || loading}
                onClick={() => handleDownload('pdf')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#0E7490',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: exporting ? 'wait' : 'pointer',
                }}
              >
                <FileText size={14} />
                <span>{exporting === 'pdf' ? 'Exporting…' : 'PDF'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {exportError && (
        <div
          style={{
            marginBottom: '12px',
            padding: '10px 12px',
            borderRadius: '10px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#B91C1C',
            fontSize: '0.8rem',
            fontWeight: 600,
          }}
        >
          {exportError}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '36px', textAlign: 'center', color: '#64748B', fontSize: '0.86rem' }}>
          Loading {report?.title || 'call report'}…
        </div>
      ) : error ? (
        <div
          style={{
            padding: '24px',
            textAlign: 'center',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            borderRadius: '12px',
            color: '#B91C1C',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 700 }}>
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
          <div style={{ marginTop: '10px' }}>
            <button
              type="button"
              onClick={loadReport}
              style={{
                padding: '6px 14px',
                borderRadius: '8px',
                border: '1px solid #DC2626',
                backgroundColor: '#FFFFFF',
                color: '#DC2626',
                fontWeight: 700,
                fontSize: '0.78rem',
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          </div>
        </div>
      ) : (
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '10px' }}>
          <table
            data-testid={`call-report-table-${reportType}`}
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}
          >
            <thead>
              <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                <th style={{ padding: '10px 14px', fontWeight: 700, width: '48px' }}>#</th>
                {(report?.columns || []).map((col) => (
                  <th key={col.key} style={{ padding: '10px 14px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={(report?.columns?.length || 1) + 1}
                    style={{ padding: '36px', textAlign: 'center', color: '#64748B', fontWeight: 600 }}
                  >
                    No call tracking records found for this period.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row, idx) => (
                  <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748B' }}>
                      {idx + 1}
                    </td>
                    {(report?.columns || []).map((col) => (
                      <td
                        key={col.key}
                        style={{
                          padding: '10px 14px',
                          color: '#0F172A',
                          whiteSpace: col.key === 'latestNote' ? 'normal' : 'nowrap',
                        }}
                      >
                        {String(row[col.key] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
