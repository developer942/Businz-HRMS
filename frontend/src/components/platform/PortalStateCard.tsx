import React from 'react';
import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';

interface PortalStateCardProps {
  variant: 'loading' | 'error' | 'empty';
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  action?: React.ReactNode;
  compact?: boolean;
}

export const PortalStateCard: React.FC<PortalStateCardProps> = ({
  variant,
  title,
  message,
  onRetry,
  retryLabel = 'Retry',
  action,
  compact = false,
}) => {
  if (variant === 'loading') {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 16,
          padding: compact ? 24 : 44,
          textAlign: 'center',
          color: '#64748B',
          fontSize: 14,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div
          style={{
            width: 28,
            height: 28,
            borderRadius: '50%',
            border: '3px solid #E2E8F0',
            borderTopColor: '#0E7490',
            animation: 'businzSpin 0.8s linear infinite',
          }}
        />
        <style>{`@keyframes businzSpin { to { transform: rotate(360deg); } }`}</style>
        <div>{message}</div>
      </div>
    );
  }

  if (variant === 'error') {
    return (
      <div
        role="alert"
        style={{
          background: '#FFFFFF',
          border: '1px solid #FECACA',
          borderRadius: 16,
          padding: compact ? 20 : 36,
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        }}
      >
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            background: '#FEF2F2',
            color: '#B91C1C',
            display: 'grid',
            placeItems: 'center',
          }}
        >
          <AlertTriangle size={22} />
        </div>
        <div style={{ fontSize: 16, fontWeight: 700, color: '#1E293B' }}>
          {title || 'Connection Problem'}
        </div>
        <div style={{ fontSize: 14, color: '#64748B', maxWidth: 460 }}>{message}</div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            style={{
              marginTop: 6,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
              height: 40,
              padding: '0 18px',
              borderRadius: 12,
              border: 'none',
              background: '#0E7490',
              color: '#FFFFFF',
              fontSize: 13.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={15} />
            {retryLabel}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        background: '#FFFFFF',
        border: '1px solid #E7ECF3',
        borderRadius: 16,
        padding: compact ? 24 : 40,
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <div
        style={{
          width: 42,
          height: 42,
          borderRadius: 12,
          background: '#F1F5F9',
          color: '#64748B',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        <Inbox size={20} />
      </div>
      {title && <div style={{ fontSize: 15, fontWeight: 700, color: '#1E293B' }}>{title}</div>}
      <div style={{ fontSize: 14, color: '#64748B', maxWidth: 420 }}>{message}</div>
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  );
};
