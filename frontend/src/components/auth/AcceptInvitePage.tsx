import React, { useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { authService } from '../../services/authService';

interface AcceptInvitePageProps {
  onComplete: () => void;
}

export const AcceptInvitePage: React.FC<AcceptInvitePageProps> = ({ onComplete }) => {
  const token =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('token') || ''
      : '';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ email: string; companyName: string; roleLabel?: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) {
      setError('Invite token is missing from this link.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await authService.acceptCompanyAdminInvite(token, password);
      setDone({ email: res.email, companyName: res.companyName, roleLabel: res.roleLabel });
    } catch (err: any) {
      setError(err?.message || 'This invite link could not be completed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#F7F9FC',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
        fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 440,
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 20,
          padding: 28,
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.06)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <img src="/logo.png" alt="BUSINZ Logo" style={{ width: 34, height: 34, borderRadius: 9 }} />
          <div style={{ fontSize: 18, fontWeight: 800, color: '#1E293B' }}>
            BUSINZ <span style={{ color: '#0E7490' }}>HRMS</span>
          </div>
        </div>

        {done ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#15803D', fontWeight: 700, fontSize: 17 }}>
              <CheckCircle2 size={22} /> Password Set Successfully
            </div>
            <p style={{ margin: 0, fontSize: 14, color: '#475569' }}>
              Your {done.roleLabel ? <strong>{done.roleLabel}</strong> : 'HRMS'} account <strong>{done.email}</strong> for <strong>{done.companyName}</strong> is ready.
            </p>
            <button
              type="button"
              onClick={onComplete}
              style={{
                marginTop: 8,
                width: '100%',
                padding: '11px 16px',
                borderRadius: 12,
                border: 'none',
                background: '#0E7490',
                color: '#FFFFFF',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Continue to Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#0E7490', fontSize: 13, fontWeight: 700 }}>
              <ShieldCheck size={16} /> Secure One-Time Account Setup
            </div>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#1E293B' }}>Set Your Password</h1>
            <p style={{ margin: 0, fontSize: 13, color: '#64748B' }}>
              Choose a strong password for your company HRMS workspace. This invite link can only be used once.
            </p>

            {error && (
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FEE2E2', color: '#B91C1C', fontSize: 13 }}>
                {error}
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                New Password
              </label>
              <div style={{ position: 'relative' }}>
                <Lock size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                  style={{ width: '100%', padding: '10px 38px 10px 36px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((s) => !s)}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                Confirm Password
              </label>
              <input
                type={showPw ? 'text' : 'password'}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter your password"
                required
                style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              style={{
                marginTop: 4,
                width: '100%',
                padding: '11px 16px',
                borderRadius: 12,
                border: 'none',
                background: '#0E7490',
                color: '#FFFFFF',
                fontSize: 14,
                fontWeight: 600,
                cursor: loading ? 'wait' : 'pointer',
              }}
            >
              {loading ? 'Setting Password…' : 'Activate Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
