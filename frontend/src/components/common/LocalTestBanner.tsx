import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { API_BASE_URL } from '../../config/api';

/**
 * Displays a clear, persistent "LOCAL - TEST DATA" banner whenever the app is
 * running in a non-production environment (Vite dev mode, localhost, or when
 * backend /health reports isNonProduction: true). Hidden in live production.
 */
export const LocalTestBanner: React.FC = () => {
  const isLocalHost =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname.toLowerCase());
  const defaultShow = Boolean(import.meta.env.DEV || import.meta.env.MODE !== 'production' || isLocalHost);
  const [visible, setVisible] = useState<boolean>(defaultShow);
  const [outboundDisabled, setOutboundDisabled] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    const baseStr = String(API_BASE_URL || '/api/v1');
    const healthUrl = baseStr.replace(/\/api\/v1\/?$/, '') + '/health';
    fetch(healthUrl)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (typeof data.isNonProduction === 'boolean') {
          setVisible(data.isNonProduction || defaultShow);
        }
        if (typeof data.outboundDisabled === 'boolean') {
          setOutboundDisabled(data.outboundDisabled);
        }
      })
      .catch(() => {
        // Keep build/host-derived non-production state if health check is unreachable
      });
    return () => {
      active = false;
    };
  }, [defaultShow]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty('--local-banner-height', visible ? '31px' : '0px');
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty('--local-banner-height', '0px');
      }
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      data-testid="local-test-data-banner"
      role="status"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 9999,
        width: '100%',
        backgroundColor: '#FEF3C7',
        borderBottom: '1px solid #F59E0B',
        color: '#92400E',
        padding: '6px 16px',
        fontSize: '12px',
        fontWeight: 700,
        letterSpacing: '0.02em',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
      }}
    >
      <AlertTriangle size={14} style={{ flexShrink: 0, color: '#D97706' }} />
      <span>
        LOCAL - TEST DATA
        {outboundDisabled ? ' · Isolated database copy (PII masked · outgoing email, WhatsApp & push disabled)' : ''}
      </span>
    </div>
  );
};
