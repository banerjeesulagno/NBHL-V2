import {
  AdminAccount,
  Contribution,
  Member,
  SuperAdminProfile,
  SystemLog,
  SystemSettings,
} from '../types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const API_BASE = ((import.meta as any).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

// Session bearer token held strictly in memory (never in localStorage or sessionStorage)
let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function buildUrl(path: string, bustCache: boolean): string {
  const full = `${API_BASE}${path}`;
  if (!bustCache) return full;
  const sep = full.includes('?') ? '&' : '?';
  return `${full}${sep}_t=${Date.now()}`;
}

async function request<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    skipAuthRedirect?: boolean;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
  };

  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, method === 'GET'), {
      method,
      headers,
      cache: 'no-store',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError('Unable to reach the server. Please check your internet connection and try again.', 0);
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    if (response.status === 401 && !options.skipAuthRedirect && unauthorizedHandler) {
      unauthorizedHandler();
    }
    const message =
      (payload && typeof payload.error === 'string' && payload.error) ||
      `Request failed (${response.status}). Please try again.`;
    throw new ApiError(message, response.status);
  }

  return payload as T;
}

export interface PublicSettingsResponse {
  settings: SystemSettings;
  databaseConfigured: boolean;
  needsSuperAdminSetup: boolean;
}

export interface LoginResponse {
  token: string;
  role: 'member' | 'admin' | 'superadmin';
  user: any;
}

export const api = {
  getPublicSettings: () =>
    request<PublicSettingsResponse>('/api/public/settings', { skipAuthRedirect: true }),

  bootstrapSuperAdmin: (username: string, password: string) =>
    request<LoginResponse>('/api/auth/bootstrap-superadmin', {
      method: 'POST',
      body: { username, password },
      skipAuthRedirect: true,
    }),

  login: (role: 'member' | 'admin' | 'superadmin', username: string, password: string) =>
    request<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: { role, username, password },
      skipAuthRedirect: true,
    }),

  logout: () =>
    request<{ success: boolean }>('/api/auth/logout', {
      method: 'POST',
      skipAuthRedirect: true,
    }),

  getSession: () => request<{ role: 'member' | 'admin' | 'superadmin'; user: any }>('/api/auth/session'),

  // Members
  getMembers: () => request<Member[]>('/api/members'),

  createMember: (payload: {
    name: string;
    phone: string;
    email?: string;
    address?: string;
    password: string;
    joining_date?: string;
    custom_code?: string;
  }) =>
    request<Member>('/api/members', {
      method: 'POST',
      body: payload,
    }),

  updateMember: (
    id: string,
    payload: Partial<Pick<Member, 'member_code' | 'name' | 'phone' | 'email' | 'address' | 'status' | 'deleted_at' | 'password'>>
  ) =>
    request<Member>(`/api/members/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    }),

  resetMemberPassword: (id: string, newPassword: string) =>
    request<{ success: boolean; message: string }>(`/api/members/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: { newPassword },
    }),

  deleteMember: (id: string, permanent = false) =>
    request<{ success: boolean; id: string }>(
      `/api/members/${encodeURIComponent(id)}${permanent ? '?permanent=true' : ''}`,
      { method: 'DELETE' }
    ),

  // Contributions / Deposits
  getContributions: (memberId?: string) =>
    request<Contribution[]>(
      memberId ? `/api/contributions?member_id=${encodeURIComponent(memberId)}` : '/api/contributions'
    ),

  createContribution: (payload: {
    member_id: string;
    amount: number;
    payment_date: string;
    payment_method: string;
    reference_number: string;
    status?: 'Approved' | 'Pending' | 'Rejected';
    notes?: string;
  }) =>
    request<Contribution>('/api/contributions', {
      method: 'POST',
      body: payload,
    }),

  updateContribution: (
    id: string,
    payload: Partial<Pick<Contribution, 'amount' | 'payment_date' | 'payment_method' | 'reference_number' | 'status' | 'notes'>>
  ) =>
    request<Contribution>(`/api/contributions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    }),

  deleteContribution: (id: string) =>
    request<{ success: boolean; id: string }>(`/api/contributions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Admin Accounts (Super Admin)
  getAdmins: () => request<AdminAccount[]>('/api/admins'),

  createAdmin: (payload: {
    username: string;
    password: string;
    email?: string;
    phone?: string;
    address?: string;
  }) =>
    request<AdminAccount>('/api/admins', {
      method: 'POST',
      body: payload,
    }),

  updateAdmin: (
    id: string,
    payload: Partial<Pick<AdminAccount, 'username' | 'email' | 'phone' | 'address' | 'status' | 'password'>>
  ) =>
    request<AdminAccount>(`/api/admins/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    }),

  resetAdminPassword: (id: string, newPassword: string) =>
    request<{ success: boolean; message: string }>(`/api/admins/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: { newPassword },
    }),

  deleteAdmin: (id: string) =>
    request<{ success: boolean; id: string }>(`/api/admins/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Super Admin Profile, Logs, Settings, Reset
  getSuperAdminProfile: () => request<SuperAdminProfile>('/api/superadmin/profile'),

  updateSuperAdminProfile: (payload: {
    username?: string;
    currentPassword: string;
    newPassword?: string;
  }) =>
    request<SuperAdminProfile>('/api/superadmin/profile', {
      method: 'PUT',
      body: payload,
    }),

  getLogs: () => request<SystemLog[]>('/api/logs'),

  createLog: (action: string, details: string, severity: 'info' | 'warning' | 'danger' = 'info') =>
    request<SystemLog>('/api/logs', {
      method: 'POST',
      body: { action, details, severity },
    }),

  updateSettings: (settings: SystemSettings) =>
    request<SystemSettings>('/api/settings', {
      method: 'PUT',
      body: settings,
    }),

  factoryResetDatabase: (confirmationCode: string, currentPassword: string) =>
    request<{ success: boolean; message: string }>('/api/database/factory-reset', {
      method: 'POST',
      body: { confirmationCode, currentPassword },
    }),
};
