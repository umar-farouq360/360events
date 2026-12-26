import React, { useEffect, useState } from 'react';
import { X, MailCheck, ShieldCheck } from 'lucide-react';
import { useCurrentUser, useLogin, useRegister, useRequestOtp, useResetPassword, useVerifyOtp } from '../api/auth';
import { errorText } from '../api/client';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register' | 'verify' | 'recover';
  onClose: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ open, initialMode = 'login', onClose }) => {
  const currentUser = useCurrentUser().data ?? null;
  const loginMutation = useLogin();
  const registerMutation = useRegister();
  const requestOtpMutation = useRequestOtp();
  const verifyOtpMutation = useVerifyOtp();
  const resetMutation = useResetPassword();

  const [mode, setMode] = useState<'login' | 'register' | 'verify' | 'recover'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setFeedback(null);
    }
  }, [open, initialMode]);

  if (!open) return null;

  const targetVerifyEmail = email || currentUser?.email || '';
  const fail = (error: unknown): void => setFeedback({ ok: false, text: errorText(error) });

  const handleLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      const { user } = await loginMutation.mutateAsync({ email, password });
      setFeedback(null);
      if (user.emailVerifiedAt === null) setMode('verify');
      else onClose();
    } catch (error: unknown) {
      fail(error);
    }
  };

  const handleRegister = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      await registerMutation.mutateAsync({ name, email, password, ...(phone.trim() === '' ? {} : { phone: phone.trim() }) });
      setFeedback({ ok: true, text: 'Account created. We emailed you a 6-digit code.' });
      setMode('verify');
    } catch (error: unknown) {
      fail(error);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      await verifyOtpMutation.mutateAsync({ email: targetVerifyEmail, purpose: 'verify_email', code: otpCode });
      onClose();
    } catch (error: unknown) {
      fail(error);
    }
  };

  const handleSendOtp = async (purpose: 'verify_email' | 'reset_password'): Promise<void> => {
    if (targetVerifyEmail.trim() === '') {
      setFeedback({ ok: false, text: 'Enter your email address first.' });
      return;
    }
    try {
      await requestOtpMutation.mutateAsync({ email: targetVerifyEmail, purpose });
      setFeedback({ ok: true, text: 'If that email has an account, a 6-digit code is on its way.' });
    } catch (error: unknown) {
      fail(error);
    }
  };

  const handleResetPassword = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      await resetMutation.mutateAsync({ email: targetVerifyEmail, code: otpCode, newPassword });
      setFeedback({ ok: true, text: 'Password changed. Sign in with the new password.' });
      setMode('login');
    } catch (error: unknown) {
      fail(error);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Account Authentication"
    >
      <div className="bg-white border border-[#E6E2DC] rounded-lg w-full max-w-md p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E6E2DC]">
          <div>
            <h2 className="font-display text-xl font-bold text-[#161513]">
              {mode === 'login' && 'Sign in to 360Events'}
              {mode === 'register' && 'Create Customer Account'}
              {mode === 'verify' && 'Verify Email Address'}
              {mode === 'recover' && 'Recover Password'}
            </h2>
            <p className="text-xs text-[#5C5852] mt-1">
              {mode === 'register' && 'Name, email, and password required. Phone is optional (NDPA data minimisation).'}
              {mode === 'verify' && 'Verified email is mandatory before completing ticket checkout (DEC-023).'}
              {mode === 'login' && 'Access tickets, orders, or your verified organizer workspace.'}
              {mode === 'recover' && 'Verify ownership via 6-digit email OTP before resetting password.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication modal"
            className="p-1.5 text-[#5C5852] hover:text-[#161513] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode switch */}
        <div className="flex items-center gap-1 p-1 bg-[#F7F5F2] rounded-md mt-4">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setFeedback(null);
            }}
            className={`flex-1 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
              mode === 'login' ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setFeedback(null);
            }}
            className={`flex-1 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
              mode === 'register' ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
            }`}
          >
            Create Account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('verify');
              setFeedback(null);
            }}
            className={`flex-1 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
              mode === 'verify' ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
            }`}
          >
            Verify OTP
          </button>
        </div>

        {feedback && (
          <div
            className={`mt-4 px-3 py-2.5 text-xs rounded border ${
              feedback.ok
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {mode === 'login' && (
          <form onSubmit={handleLogin} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="adaeze@example.ng"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                onClick={() => {
                  setMode('recover');
                  setFeedback(null);
                }}
                className="text-[#B45309] hover:underline cursor-pointer"
              >
                Forgot password?
              </button>
              <span className="text-[#5C5852]">Demo pass: password123</span>
            </div>
            <button
              type="submit"
              className="w-full py-2.5 text-sm font-semibold text-white bg-[#121210] hover:bg-[#2A2824] rounded-md transition-colors cursor-pointer"
            >
              Sign In
            </button>
          </form>
        )}

        {mode === 'register' && (
          <form onSubmit={handleRegister} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Folake Adeyemi"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Email Address *</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="folake@example.ng"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Password * (min 6 chars)</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Create a strong password"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#5C5852] mb-1">
                Phone Number (Optional)
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+23480..."
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md transition-colors cursor-pointer"
            >
              Register &amp; Send Verification OTP
            </button>
          </form>
        )}

        {mode === 'verify' && (
          <form onSubmit={handleVerifyOtp} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Account Email</label>
              <input
                type="email"
                required
                value={targetVerifyEmail}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.ng"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleSendOtp('verify_email')}
                className="px-3 py-1.5 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#F7F5F2] cursor-pointer flex items-center gap-1.5"
              >
                <MailCheck className="w-3.5 h-3.5" />
                Send OTP Code
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">6-Digit OTP Code</label>
              <input
                type="text"
                required
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                placeholder="123456"
                className="w-full px-3 py-2 text-sm font-mono tracking-widest border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 text-sm font-semibold text-white bg-[#121210] hover:bg-[#2A2824] rounded-md transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              Confirm Email Verification
            </button>
          </form>
        )}

        {mode === 'recover' && (
          <form onSubmit={handleResetPassword} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="adaeze@example.ng"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => handleSendOtp('reset_password')}
                className="px-3 py-1.5 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#F7F5F2] cursor-pointer"
              >
                Request Reset OTP
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">6-Digit OTP</label>
              <input
                type="text"
                required
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                placeholder="123456"
                className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#161513] mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 text-sm font-semibold text-white bg-[#121210] hover:bg-[#2A2824] rounded-md transition-colors cursor-pointer"
            >
              Reset Password
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
