import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle,
  XCircle,
  AlertCircle,
  Lock,
  Landmark,
  LogOut,
  UserCheck,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  Phone,
  Mail,
} from 'lucide-react';
import {
  ActionResult,
  Member,
  Contribution,
  AdminAccount,
  SuperAdminProfile,
  SystemLog,
  SystemSettings,
} from './types';
import { SAVINGS_PLANS } from './data';
import { api, ApiError, setAuthToken, setUnauthorizedHandler } from './lib/api';

// Modular Sub-components
import CustomerAccountManagement from './components/CustomerAccountManagement';
import ActiveInactiveMembersRegistry from './components/ActiveInactiveMembersRegistry';
import PassbookLedger from './components/PassbookLedger';
import SuperAdminDashboard from './components/SuperAdminDashboard';
import NbhlLogo from './components/NbhlLogo';

const DEFAULT_SETTINGS: SystemSettings = {
  companyName: 'Nijo Bhumi Housing Ltd (NBHL)',
  supportEmail: 'contact@nbhl.com',
  supportPhone: '+91 90050 12345',
  maintenanceMode: false,
  allowMemberRegistration: false,
};

export default function App() {
  // --- Core Database-Backed State (Zero localStorage / Zero Mock Fallbacks) ---
  const [members, setMembers] = useState<Member[]>([]);
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [adminAccounts, setAdminAccounts] = useState<AdminAccount[]>([]);
  const [systemLogs, setSystemLogs] = useState<SystemLog[]>([]);
  const [systemSettings, setSystemSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);

  // Authenticated Session State
  const [sessionRole, setSessionRole] = useState<'none' | 'admin' | 'member' | 'superadmin'>('none');
  const [currentMember, setCurrentMember] = useState<Member | null>(null);
  const [currentAdmin, setCurrentAdmin] = useState<AdminAccount | null>(null);
  const [superAdminProfile, setSuperAdminProfile] = useState<SuperAdminProfile>({
    username: 'SuperAdmin',
    isDefaultPassword: false,
  });

  // First-Run Bootstrap State (only shown when no Super Admin exists in DB and no env password is set)
  const [needsSuperAdminSetup, setNeedsSuperAdminSetup] = useState(false);
  const [setupUsername, setSetupUsername] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [isSubmittingSetup, setIsSubmittingSetup] = useState(false);

  // Navigation State inside Dashboards
  const [activeAdminTab, setActiveAdminTab] = useState<'members' | 'passbook' | 'accounts'>('members');
  const [activeMemberTab, setActiveMemberTab] = useState<'passbook'>('passbook');

  // Login Form States
  const [loginRole, setLoginRole] = useState<'admin' | 'member' | 'superadmin'>('member');
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [isSubmittingLogin, setIsSubmittingLogin] = useState(false);

  // Forgot PIN Support Panel
  const [isForgotMode, setIsForgotMode] = useState(false);

  // Editing Member Modal State
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [isSavingMemberModal, setIsSavingMemberModal] = useState(false);

  // Global Toast & Refresh Loading State
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'danger' | 'info' } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const isFetchingRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const triggerToast = useCallback((message: string, type: 'success' | 'danger' | 'info') => {
    setToast({ message, type });
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4500);
  }, []);

  const resetSessionToLoggedOut = useCallback(() => {
    setAuthToken(null);
    setSessionRole('none');
    setCurrentMember(null);
    setCurrentAdmin(null);
    setMembers([]);
    setContributions([]);
    setAdminAccounts([]);
    setSystemLogs([]);
    setLoadError(null);
  }, []);

  // Register global 401 handler so revoked/expired sessions immediately sign out
  useEffect(() => {
    setUnauthorizedHandler(() => {
      resetSessionToLoggedOut();
      triggerToast('Your session expired or was revoked. Please sign in again.', 'info');
    });
    return () => setUnauthorizedHandler(null);
  }, [resetSessionToLoggedOut, triggerToast]);

  // --- Fresh Data Fetchers (No Cache) ---
  const loadPublicSettings = useCallback(async () => {
    try {
      const data = await api.getPublicSettings();
      if (data.settings) {
        setSystemSettings(data.settings);
      }
      setNeedsSuperAdminSetup(Boolean(data.needsSuperAdminSetup));
    } catch {
      // Keep default branding if server is temporarily unreachable
    }
  }, []);

  const refreshRoleData = useCallback(
    async (roleOverride?: 'none' | 'admin' | 'member' | 'superadmin', showSpinner = false) => {
      const targetRole = roleOverride ?? sessionRole;
      if (targetRole === 'none') {
        await loadPublicSettings();
        return;
      }

      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      if (showSpinner) setIsRefreshing(true);

      try {
        setLoadError(null);

        if (targetRole === 'member') {
          const [memberRows, contribRows, publicRes] = await Promise.all([
            api.getMembers(),
            api.getContributions(),
            api.getPublicSettings().catch(() => null),
          ]);
          setMembers(memberRows);
          if (memberRows[0]) {
            setCurrentMember(memberRows[0]);
          }
          setContributions(contribRows);
          if (publicRes?.settings) {
            setSystemSettings(publicRes.settings);
          }
        } else if (targetRole === 'admin') {
          const [memberRows, contribRows, publicRes] = await Promise.all([
            api.getMembers(),
            api.getContributions(),
            api.getPublicSettings().catch(() => null),
          ]);
          setMembers(memberRows);
          setContributions(contribRows);
          if (publicRes?.settings) {
            setSystemSettings(publicRes.settings);
          }
        } else if (targetRole === 'superadmin') {
          const [adminsRows, memberRows, contribRows, profileRes, logsRows, publicRes] = await Promise.all([
            api.getAdmins(),
            api.getMembers(),
            api.getContributions(),
            api.getSuperAdminProfile(),
            api.getLogs(),
            api.getPublicSettings().catch(() => null),
          ]);
          setAdminAccounts(adminsRows);
          setMembers(memberRows);
          setContributions(contribRows);
          setSuperAdminProfile(profileRes);
          setSystemLogs(logsRows);
          if (publicRes?.settings) {
            setSystemSettings(publicRes.settings);
          }
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return;
        }
        const message = err instanceof Error ? err.message : 'Unable to refresh data from the server.';
        setLoadError(message);
      } finally {
        isFetchingRef.current = false;
        if (showSpinner) setIsRefreshing(false);
      }
    },
    [sessionRole, loadPublicSettings]
  );

  // Initial public config fetch on app mount
  useEffect(() => {
    loadPublicSettings();
  }, [loadPublicSettings]);

  // Automatic real-time sync on mobile resume, tab visibility, window focus, network reconnect, and polling
  useEffect(() => {
    if (sessionRole === 'none') return;

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        refreshRoleData(sessionRole, false);
      }
    };

    const handleOnline = () => {
      refreshRoleData(sessionRole, false);
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshRoleData(sessionRole, false);
      }
    }, 10000);

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleOnline);
    };
  }, [sessionRole, refreshRoleData]);

  // --- Authentication Handlers ---
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingLogin) return;

    setLoginErr('');
    setIsSubmittingLogin(true);

    try {
      const authData = await api.login(loginRole, loginUsername.trim(), loginPassword.trim());
      setAuthToken(authData.token);
      setLoginUsername('');
      setLoginPassword('');

      if (authData.role === 'superadmin') {
        setSuperAdminProfile(authData.user);
        setSessionRole('superadmin');
        await refreshRoleData('superadmin', true);
        triggerToast('Super Admin session authorized.', 'success');
      } else if (authData.role === 'admin') {
        setCurrentAdmin(authData.user);
        setActiveAdminTab('members');
        setSessionRole('admin');
        await refreshRoleData('admin', true);
        triggerToast(`Administrative session authorized for ${authData.user?.username || 'Admin'}.`, 'success');
      } else {
        setCurrentMember(authData.user);
        setActiveMemberTab('passbook');
        setSessionRole('member');
        await refreshRoleData('member', true);
        triggerToast(`Welcome back, ${authData.user?.name}! Your passbook is up to date.`, 'success');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to sign in. Please try again.';
      setLoginErr(message);
    } finally {
      setIsSubmittingLogin(false);
    }
  };

  const handleBootstrapSuperAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingSetup) return;

    setLoginErr('');
    if (setupUsername.trim().length < 2) {
      setLoginErr('Username must be at least 2 characters.');
      return;
    }
    if (setupPassword.trim().length < 6) {
      setLoginErr('Password must be at least 6 characters.');
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setLoginErr('Password confirmation does not match.');
      return;
    }

    setIsSubmittingSetup(true);
    try {
      const authData = await api.bootstrapSuperAdmin(setupUsername.trim(), setupPassword.trim());
      setAuthToken(authData.token);
      setNeedsSuperAdminSetup(false);
      setSuperAdminProfile(authData.user);
      setSetupUsername('');
      setSetupPassword('');
      setSetupConfirmPassword('');
      setSessionRole('superadmin');
      await refreshRoleData('superadmin', true);
      triggerToast('Super Admin account created and signed in.', 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to initialize Super Admin account.';
      setLoginErr(message);
    } finally {
      setIsSubmittingSetup(false);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session regardless of network response
    }
    resetSessionToLoggedOut();
    await loadPublicSettings();
    triggerToast('Signed out safely.', 'info');
  };

  // --- Authoritative Database Write Handlers ---

  const handleAddMember = async (payload: {
    name: string;
    phone: string;
    email?: string;
    address?: string;
    password: string;
  }): Promise<ActionResult<Member>> => {
    try {
      const created = await api.createMember(payload);
      setMembers(prev => [created, ...prev]);
      return { ok: true, data: created };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to enroll member.' };
    }
  };

  const handleUpdateMember = async (
    id: string,
    payload: Partial<
      Pick<Member, 'member_code' | 'name' | 'phone' | 'email' | 'address' | 'status' | 'deleted_at' | 'password'>
    >
  ): Promise<ActionResult<Member>> => {
    try {
      const updated = await api.updateMember(id, payload);
      setMembers(prev => prev.map(m => (m.id === updated.id ? updated : m)));
      // Keep contribution labels fresh if name or code changed
      if (payload.name || payload.member_code) {
        refreshRoleData(sessionRole, false);
      }
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update member.' };
    }
  };

  const handleResetMemberPassword = async (id: string, newPassword: string): Promise<ActionResult> => {
    try {
      await api.resetMemberPassword(id, newPassword);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to reset member PIN.' };
    }
  };

  const handlePurgeMember = async (id: string): Promise<ActionResult> => {
    try {
      await api.deleteMember(id, true);
      setMembers(prev => prev.filter(m => m.id !== id));
      setContributions(prev => prev.filter(c => c.member_id !== id));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to permanently delete member.' };
    }
  };

  const handleAddContribution = async (payload: {
    member_id: string;
    amount: number;
    payment_date: string;
    payment_method: string;
    reference_number: string;
    notes: string;
  }): Promise<ActionResult<Contribution>> => {
    try {
      const created = await api.createContribution({
        ...payload,
        status: 'Approved',
      });
      setContributions(prev => [created, ...prev]);
      return { ok: true, data: created };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to save deposit.' };
    }
  };

  const handleEditContribution = async (
    id: string,
    payload: Partial<
      Pick<Contribution, 'amount' | 'payment_date' | 'payment_method' | 'reference_number' | 'status' | 'notes'>
    >
  ): Promise<ActionResult<Contribution>> => {
    try {
      const updated = await api.updateContribution(id, payload);
      setContributions(prev => prev.map(c => (c.id === updated.id ? updated : c)));
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update transaction.' };
    }
  };

  const handleDeleteContribution = async (id: string): Promise<ActionResult> => {
    try {
      await api.deleteContribution(id);
      setContributions(prev => prev.filter(c => c.id !== id));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete transaction.' };
    }
  };

  const handleCreateAdmin = async (payload: {
    username: string;
    password: string;
    email?: string;
    phone?: string;
    address?: string;
  }): Promise<ActionResult<AdminAccount>> => {
    try {
      const created = await api.createAdmin(payload);
      setAdminAccounts(prev => [...prev, created]);
      refreshRoleData('superadmin', false);
      return { ok: true, data: created };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to create admin account.' };
    }
  };

  const handleUpdateAdmin = async (
    id: string,
    payload: Partial<Pick<AdminAccount, 'username' | 'email' | 'phone' | 'address' | 'status'>>
  ): Promise<ActionResult<AdminAccount>> => {
    try {
      const updated = await api.updateAdmin(id, payload);
      setAdminAccounts(prev => prev.map(a => (a.id === updated.id ? updated : a)));
      refreshRoleData('superadmin', false);
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update admin account.' };
    }
  };

  const handleResetAdminPassword = async (id: string, newPassword: string): Promise<ActionResult> => {
    try {
      await api.resetAdminPassword(id, newPassword);
      refreshRoleData('superadmin', false);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to reset admin password.' };
    }
  };

  const handleDeleteAdmin = async (id: string): Promise<ActionResult> => {
    try {
      await api.deleteAdmin(id);
      setAdminAccounts(prev => prev.filter(a => a.id !== id));
      refreshRoleData('superadmin', false);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete admin account.' };
    }
  };

  const handleUpdateSuperAdminProfile = async (payload: {
    username?: string;
    currentPassword: string;
    newPassword?: string;
  }): Promise<ActionResult<SuperAdminProfile>> => {
    try {
      const updated = await api.updateSuperAdminProfile(payload);
      setSuperAdminProfile(updated);
      refreshRoleData('superadmin', false);
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update Super Admin credentials.' };
    }
  };

  const handleUpdateSystemSettings = async (settings: SystemSettings): Promise<ActionResult<SystemSettings>> => {
    try {
      const updated = await api.updateSettings(settings);
      setSystemSettings(updated);
      refreshRoleData('superadmin', false);
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to save global settings.' };
    }
  };

  const handleFactoryReset = async (confirmationCode: string, currentPassword: string): Promise<ActionResult> => {
    try {
      await api.factoryResetDatabase(confirmationCode, currentPassword);
      await refreshRoleData('superadmin', true);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to reset database.' };
    }
  };

  const handleAddSystemLog = async (
    action: string,
    details: string,
    severity: 'info' | 'warning' | 'danger' = 'info'
  ): Promise<ActionResult> => {
    try {
      const created = await api.createLog(action, details, severity);
      setSystemLogs(prev => [created, ...prev]);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to record audit checkpoint.' };
    }
  };

  const activeMembersList = members.filter(m => m.status === 'Active');

  return (
    <div className="min-h-screen bg-[#111827] text-white flex flex-col font-sans selection:bg-amber-500 selection:text-slate-950">
      {/* GLOBAL TOAST NOTIFICATION */}
      {toast && (
        <div className="fixed top-4 right-4 z-50">
          <div
            className={`flex items-center gap-2 px-4 py-2.5 rounded-lg shadow-2xl border text-xs font-bold ${
              toast.type === 'success'
                ? 'bg-emerald-950 text-emerald-300 border-emerald-500'
                : toast.type === 'danger'
                ? 'bg-rose-950 text-rose-300 border-rose-500'
                : 'bg-amber-950 text-amber-300 border-amber-500'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            ) : toast.type === 'danger' ? (
              <XCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* TOP HEADER */}
      <header className="bg-[#1F2937] border-b border-amber-500/30 sticky top-0 z-40 shadow-lg">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <NbhlLogo className="w-9 h-9 flex-shrink-0" />
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-extrabold text-amber-400 tracking-wider font-['Cinzel'] truncate">
                {systemSettings.companyName}
              </h1>
              <p className="text-[10px] text-gray-300">Official Savings &amp; Passbook Portal</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {sessionRole !== 'none' && (
              <>
                <button
                  onClick={() => refreshRoleData(sessionRole, true)}
                  disabled={isRefreshing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111827] hover:bg-gray-800 disabled:opacity-50 text-gray-200 border border-gray-700 text-xs font-bold transition shadow-sm"
                  title="Refresh latest records"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>

                <button
                  onClick={handleLogout}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111827] hover:bg-gray-800 text-amber-400 border border-amber-500/40 text-xs font-bold transition shadow-sm"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* MAIN CONTAINER */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-6">
        {loadError && sessionRole !== 'none' && (
          <div className="p-3 bg-rose-950/60 border border-rose-800 rounded-xl text-rose-200 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
              <span>{loadError}</span>
            </div>
            <button
              onClick={() => refreshRoleData(sessionRole, true)}
              className="px-3 py-1 bg-rose-900 hover:bg-rose-800 text-white rounded-lg text-[11px] font-bold flex-shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* ========================================================= */}
        {/* VIEW 1: AUTHENTICATION / LOGIN SCREEN */}
        {/* ========================================================= */}
        {sessionRole === 'none' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start pt-2">
            {/* LEFT COLUMN: SAVINGS SCHEMES & SOCIETY TRUST */}
            <div className="lg:col-span-7 space-y-6 bg-[#1F2937] p-6 rounded-xl border border-amber-500/20 shadow-xl">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <Landmark className="w-5 h-5 text-amber-400" />
                  <h2 className="text-base font-bold text-amber-400 uppercase tracking-widest font-['Cinzel']">
                    NBHL Savings Plan &amp; Interest Rate Table
                  </h2>
                </div>
                <p className="text-xs text-gray-300">
                  Fixed 365-day recurring daily deposit schedules with guaranteed maturity returns.
                </p>
              </div>

              <div className="overflow-x-auto border border-gray-700 rounded-lg bg-[#111827]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#1F2937] uppercase text-[9px] tracking-wider text-amber-300 border-b border-gray-700">
                      <th className="p-2.5 font-bold">Daily Deposit</th>
                      <th className="p-2.5 font-bold">Period</th>
                      <th className="p-2.5 font-bold">Total Savings Pool</th>
                      <th className="p-2.5 font-bold text-emerald-400 font-mono">Maturity Return</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800 font-mono text-[11px]">
                    {SAVINGS_PLANS.map((plan, idx) => (
                      <tr key={idx} className="hover:bg-gray-800/50 transition">
                        <td className="p-2.5 text-amber-400 font-bold">₹{plan.dailyDeposit} / day</td>
                        <td className="p-2.5 text-gray-300 font-sans text-xs">{plan.periodDays} Days (1 Year)</td>
                        <td className="p-2.5 text-gray-300">₹{plan.totalDeposit.toLocaleString()}</td>
                        <td className="p-2.5 text-emerald-400 font-bold text-xs">
                          ₹{plan.maturityAmount.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* RIGHT COLUMN: LOGIN WITH OFFICIAL NBHL LOGO */}
            <div className="lg:col-span-5">
              {isForgotMode ? (
                /* PIN RECOVERY SUPPORT GUIDANCE */
                <div className="bg-[#1F2937] p-6 rounded-xl border border-amber-500/30 shadow-xl space-y-5">
                  <div className="text-center">
                    <div className="w-11 h-11 bg-amber-500/15 border border-amber-500/30 text-amber-400 rounded-full flex items-center justify-center font-bold mx-auto mb-2.5">
                      <Lock className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-bold text-amber-400 uppercase tracking-widest font-['Cinzel']">
                      Security PIN Assistance
                    </h3>
                    <p className="text-[11px] text-gray-300 mt-2 leading-relaxed">
                      To protect your passbook savings, PIN and password resets are verified and issued directly by
                      NBHL Board Administrators.
                    </p>
                  </div>

                  <div className="bg-[#111827] border border-gray-700 rounded-lg p-4 space-y-2.5 text-xs">
                    <div className="flex items-center gap-2 text-gray-200">
                      <Phone className="w-4 h-4 text-amber-400 flex-shrink-0" />
                      <span className="font-mono">{systemSettings.supportPhone}</span>
                    </div>
                    <div className="flex items-center gap-2 text-gray-200">
                      <Mail className="w-4 h-4 text-amber-400 flex-shrink-0" />
                      <span className="font-mono">{systemSettings.supportEmail}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setIsForgotMode(false);
                      setLoginErr('');
                    }}
                    className="w-full py-2.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-extrabold text-xs rounded-lg transition uppercase tracking-wider shadow"
                  >
                    Back to Sign In
                  </button>
                </div>
              ) : (
                /* REGULAR LOGIN FORM */
                <div className="bg-[#1F2937] p-6 rounded-xl border border-amber-500/30 shadow-xl space-y-5">
                  <div className="text-center space-y-2">
                    <div className="flex justify-center">
                      <NbhlLogo className="w-14 h-14" />
                    </div>
                    <h3 className="text-base font-bold text-amber-400 uppercase tracking-widest font-['Cinzel']">
                      Access Passbook Portal
                    </h3>
                    <p className="text-[11px] text-gray-300">
                      Sign in with your Member Code or Administrative Credentials.
                    </p>
                  </div>

                  {/* Role Selector Tabs */}
                  <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#111827] rounded-lg border border-gray-700 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setLoginRole('member');
                        setLoginErr('');
                      }}
                      className={`py-2 rounded-md transition ${
                        loginRole === 'member'
                          ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      Member
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginRole('admin');
                        setLoginErr('');
                      }}
                      className={`py-2 rounded-md transition ${
                        loginRole === 'admin'
                          ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      Board Admin
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginRole('superadmin');
                        setLoginErr('');
                      }}
                      className={`py-2 rounded-md transition ${
                        loginRole === 'superadmin'
                          ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      Super Admin
                    </button>
                  </div>

                  {loginErr && (
                    <div className="p-3 bg-rose-950/40 border border-rose-900 text-rose-300 text-[11px] rounded flex gap-2">
                      <AlertCircle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0 mt-0.5" />
                      <span>{loginErr}</span>
                    </div>
                  )}

                  {loginRole === 'superadmin' && needsSuperAdminSetup ? (
                    <form onSubmit={handleBootstrapSuperAdmin} className="space-y-4 text-xs">
                      <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-[11px] text-amber-200">
                        First-time setup: Create your root Super Admin account. This setup locks permanently once
                        completed.
                      </div>

                      <div>
                        <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">
                          Create Super Admin Username *
                        </label>
                        <input
                          type="text"
                          required
                          minLength={2}
                          value={setupUsername}
                          onChange={e => setSetupUsername(e.target.value)}
                          placeholder="Enter Super Admin Username"
                          className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2.5 text-white font-mono placeholder-gray-500 focus:outline-none focus:border-amber-500"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">
                          Create Password (Min 6 Characters) *
                        </label>
                        <input
                          type="password"
                          required
                          minLength={6}
                          value={setupPassword}
                          onChange={e => setSetupPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2.5 text-white font-mono placeholder-gray-500 focus:outline-none focus:border-amber-500"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">
                          Confirm Password *
                        </label>
                        <input
                          type="password"
                          required
                          minLength={6}
                          value={setupConfirmPassword}
                          onChange={e => setSetupConfirmPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2.5 text-white font-mono placeholder-gray-500 focus:outline-none focus:border-amber-500"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmittingSetup}
                        className="w-full py-3 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:opacity-50 text-slate-950 font-extrabold text-xs rounded-lg transition uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg"
                      >
                        {isSubmittingSetup ? (
                          <RefreshCw className="w-4 h-4 animate-spin" />
                        ) : (
                          <ArrowRight className="w-4 h-4" />
                        )}
                        <span>{isSubmittingSetup ? 'Initializing...' : 'Complete Super Admin Setup'}</span>
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleLogin} className="space-y-4 text-xs">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">
                          {loginRole === 'member'
                            ? 'Member Code (Username) *'
                            : loginRole === 'admin'
                            ? 'Admin Username *'
                            : 'Root Super Admin Username *'}
                        </label>
                        <input
                          type="text"
                          required
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          value={loginUsername}
                          onChange={e => setLoginUsername(e.target.value)}
                          placeholder={
                            loginRole === 'member'
                              ? 'Enter Member Code'
                              : loginRole === 'admin'
                              ? 'Enter Admin Username'
                              : 'Enter Super Admin Username'
                          }
                          className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2.5 text-white font-mono placeholder-gray-500 focus:outline-none focus:border-amber-500"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] font-bold uppercase text-gray-300">
                            {loginRole === 'member' ? 'Security PIN / Password *' : 'Account Password *'}
                          </label>
                          {loginRole !== 'superadmin' && (
                            <button
                              type="button"
                              onClick={() => {
                                setIsForgotMode(true);
                                setLoginErr('');
                              }}
                              className="text-[10px] text-amber-400 hover:underline"
                            >
                              Forgot PIN?
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          required
                          value={loginPassword}
                          onChange={e => setLoginPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2.5 text-white font-mono placeholder-gray-500 focus:outline-none focus:border-amber-500"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmittingLogin}
                        className="w-full py-3 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:opacity-50 text-slate-950 font-extrabold text-xs rounded-lg transition uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg"
                      >
                        {isSubmittingLogin ? (
                          <RefreshCw className="w-4 h-4 animate-spin" />
                        ) : (
                          <ArrowRight className="w-4 h-4" />
                        )}
                        <span>
                          {loginRole === 'member'
                            ? 'Sign In to Passbook'
                            : loginRole === 'admin'
                            ? 'Open Board Admin Workspace'
                            : 'Open Super Admin Master Control'}
                        </span>
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* VIEW 2: SUPER ADMIN MASTER CONTROL CENTER */}
        {/* ========================================================= */}
        {sessionRole === 'superadmin' && (
          <SuperAdminDashboard
            adminAccounts={adminAccounts}
            members={members}
            contributions={contributions}
            systemLogs={systemLogs}
            systemSettings={systemSettings}
            superAdminProfile={superAdminProfile}
            onCreateAdmin={handleCreateAdmin}
            onUpdateAdmin={handleUpdateAdmin}
            onResetAdminPassword={handleResetAdminPassword}
            onDeleteAdmin={handleDeleteAdmin}
            onUpdateMember={handleUpdateMember}
            onResetMemberPassword={handleResetMemberPassword}
            onUpdateSystemSettings={handleUpdateSystemSettings}
            onUpdateSuperAdminProfile={handleUpdateSuperAdminProfile}
            onFactoryReset={handleFactoryReset}
            onAddSystemLog={handleAddSystemLog}
            onTabChange={() => refreshRoleData('superadmin', false)}
            triggerToast={triggerToast}
          />
        )}

        {/* ========================================================= */}
        {/* VIEW 3: BOARD ADMIN WORKSPACE */}
        {/* ========================================================= */}
        {sessionRole === 'admin' && (
          <div className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#1F2937] p-4 rounded-xl border border-amber-500/20 shadow-md">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 font-bold">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white font-['Cinzel'] tracking-wide">
                    Board Administrative Workspace
                  </h2>
                  <p className="text-xs text-gray-300">
                    Signed in as{' '}
                    <span className="text-amber-400 font-mono font-bold">
                      {currentAdmin?.username || 'Board Admin'}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 text-xs font-bold">
                <button
                  onClick={() => {
                    setActiveAdminTab('members');
                    refreshRoleData('admin', false);
                  }}
                  className={`px-3 py-2 rounded-lg transition ${
                    activeAdminTab === 'members'
                      ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                      : 'bg-[#111827] text-gray-300 hover:text-white border border-gray-700'
                  }`}
                >
                  Member Registry
                </button>
                <button
                  onClick={() => {
                    setActiveAdminTab('accounts');
                    refreshRoleData('admin', false);
                  }}
                  className={`px-3 py-2 rounded-lg transition ${
                    activeAdminTab === 'accounts'
                      ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                      : 'bg-[#111827] text-gray-300 hover:text-white border border-gray-700'
                  }`}
                >
                  Password &amp; Account Management
                </button>
                <button
                  onClick={() => {
                    setActiveAdminTab('passbook');
                    refreshRoleData('admin', false);
                  }}
                  className={`px-3 py-2 rounded-lg transition ${
                    activeAdminTab === 'passbook'
                      ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                      : 'bg-[#111827] text-gray-300 hover:text-white border border-gray-700'
                  }`}
                >
                  Passbooks &amp; Deposits Ledger
                </button>
              </div>
            </div>

            {activeAdminTab === 'members' && (
              <ActiveInactiveMembersRegistry
                members={members}
                onAddMember={handleAddMember}
                onModifyMember={handleUpdateMember}
                onResetMemberPassword={handleResetMemberPassword}
                onPurgeMember={handlePurgeMember}
                onEditTrigger={m => setEditingMember(m)}
                triggerToast={triggerToast}
              />
            )}

            {activeAdminTab === 'accounts' && (
              <CustomerAccountManagement
                members={members}
                onUpdateMember={handleUpdateMember}
                triggerToast={triggerToast}
              />
            )}

            {activeAdminTab === 'passbook' && (
              <PassbookLedger
                members={activeMembersList}
                contributions={contributions}
                isAdmin={true}
                onAddContribution={handleAddContribution}
                onEditContribution={handleEditContribution}
                onDeleteContribution={handleDeleteContribution}
                triggerToast={triggerToast}
              />
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* VIEW 4: MEMBER PASSBOOK & SAVINGS DASHBOARD (READ-ONLY) */}
        {/* ========================================================= */}
        {sessionRole === 'member' && currentMember && (
          <div className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#1F2937] p-4 rounded-xl border border-amber-500/20 shadow-md">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-bold">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white font-['Cinzel'] tracking-wide">
                    {currentMember.name} (Passbook: {currentMember.member_code})
                  </h2>
                  <p className="text-xs text-gray-300">
                    Contact: {currentMember.phone} | Status:{' '}
                    <span className="text-emerald-400 font-bold">{currentMember.status}</span>
                  </p>
                </div>
              </div>

              <div className="flex gap-2 text-xs font-bold">
                <button
                  onClick={() => {
                    setActiveMemberTab('passbook');
                    refreshRoleData('member', true);
                  }}
                  className={`px-3 py-2 rounded-lg transition ${
                    activeMemberTab === 'passbook'
                      ? 'bg-amber-500 text-slate-950 font-extrabold shadow'
                      : 'bg-[#111827] text-gray-300 hover:text-white border border-gray-700'
                  }`}
                >
                  My Passbook &amp; Ledger
                </button>
              </div>
            </div>

            {activeMemberTab === 'passbook' && (
              <PassbookLedger
                members={members}
                contributions={contributions}
                currentMember={currentMember}
                isAdmin={false}
                onAddContribution={handleAddContribution}
                onEditContribution={handleEditContribution}
                onDeleteContribution={handleDeleteContribution}
                triggerToast={triggerToast}
              />
            )}
          </div>
        )}
      </main>

      {/* EDIT MEMBER DETAILS MODAL */}
      {editingMember && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#1F2937] max-w-md w-full p-6 rounded-xl border border-amber-500/40 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-gray-700 pb-2 text-amber-400">
              <h3 className="text-sm font-bold uppercase tracking-wider font-['Cinzel']">
                Modify Member Information
              </h3>
              <button onClick={() => setEditingMember(null)} className="text-gray-400 hover:text-white">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={async e => {
                e.preventDefault();
                if (isSavingMemberModal) return;
                setIsSavingMemberModal(true);
                const res = await handleUpdateMember(editingMember.id, {
                  name: editingMember.name,
                  phone: editingMember.phone,
                  email: editingMember.email,
                  address: editingMember.address,
                });
                setIsSavingMemberModal(false);
                if (res.ok) {
                  setEditingMember(null);
                  triggerToast(`Details for ${editingMember.name} updated successfully.`, 'success');
                } else {
                  triggerToast(res.error || 'Failed to update member details.', 'danger');
                }
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">Member Full Name</label>
                <input
                  type="text"
                  required
                  value={editingMember.name}
                  onChange={e => setEditingMember({ ...editingMember, name: e.target.value })}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">Mobile Phone</label>
                <input
                  type="text"
                  required
                  value={editingMember.phone}
                  onChange={e => setEditingMember({ ...editingMember, phone: e.target.value })}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">Email Address</label>
                <input
                  type="email"
                  value={editingMember.email}
                  onChange={e => setEditingMember({ ...editingMember, email: e.target.value })}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-gray-300 block mb-1">Residential Address</label>
                <input
                  type="text"
                  value={editingMember.address}
                  onChange={e => setEditingMember({ ...editingMember, address: e.target.value })}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSavingMemberModal}
                  onClick={() => setEditingMember(null)}
                  className="flex-1 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg font-bold transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingMemberModal}
                  className="flex-1 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-lg font-extrabold transition uppercase tracking-wide flex items-center justify-center gap-1.5"
                >
                  {isSavingMemberModal && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isSavingMemberModal ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* FOOTER */}
      <footer className="bg-[#1F2937] border-t border-gray-800 text-[10px] text-gray-300 py-4 px-4 text-center">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            © {new Date().getFullYear()} {systemSettings.companyName}. All Rights Reserved.
          </span>
          <span className="text-gray-400">
            Support: {systemSettings.supportPhone} • {systemSettings.supportEmail}
          </span>
        </div>
      </footer>
    </div>
  );
}
