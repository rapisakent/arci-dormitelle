import type { Profile, PropertyCategory, Room, RoomType, Tenant } from '../types';

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    token?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function formatPeso(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function todayPH(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function formatDatePH(dateInput: string | null | undefined): string {
  if (!dateInput) return '—';
  const isoOnly = /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim());
  const dateObj = isoOnly
    ? new Date(`${dateInput.trim()}T12:00:00+08:00`)
    : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) return dateInput;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dateObj);
}

export function calculateAgePH(birthdate: string | null | undefined): number | null {
  if (!birthdate || !/^\d{4}-\d{2}-\d{2}$/.test(birthdate)) return null;
  const today = todayPH();
  const [ty, tm, td] = today.split('-').map(Number);
  const [by, bm, bd] = birthdate.split('-').map(Number);
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) {
    age--;
  }
  return age;
}

export function isUnder18PH(birthdate: string | null | undefined): boolean {
  const age = calculateAgePH(birthdate);
  return age !== null && age < 18;
}

export const FULL_NAME_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ\s.\-']+$/;
export const PH_MOBILE_REGEX = /^09\d{9}$/;

export function getProfileMissingFields(
  user: Profile | null | undefined,
  tenant: Tenant | null | undefined
): string[] {
  const missing: string[] = [];
  if (!user?.fullName || !FULL_NAME_REGEX.test(user.fullName.trim())) {
    missing.push('Full name');
  }
  if (!user?.email) {
    missing.push('Email address');
  }
  if (!user?.phone || !PH_MOBILE_REGEX.test(user.phone.trim())) {
    missing.push('Mobile number (11 digits starting with 09)');
  }
  if (!user?.birthdate || user.birthdate >= todayPH()) {
    missing.push('Birthdate (past date)');
  }
  if (!user?.address || user.address.trim().length < 5) {
    missing.push('Home address');
  }
  if (!tenant?.emergencyContactName || tenant.emergencyContactName.trim().length < 2) {
    missing.push('Emergency contact name');
  }
  if (!tenant?.emergencyRelationship || tenant.emergencyRelationship.trim().length < 2) {
    missing.push('Emergency contact relationship');
  }
  if (!tenant?.emergencyContactPhone || !PH_MOBILE_REGEX.test(tenant.emergencyContactPhone.trim())) {
    missing.push('Emergency contact number (09XXXXXXXXX)');
  }
  if (isUnder18PH(user?.birthdate)) {
    if (!tenant?.guardianName || tenant.guardianName.trim().length < 2) {
      missing.push('Parent or guardian name (required for applicants under 18)');
    }
    if (!tenant?.guardianMobile || !PH_MOBILE_REGEX.test(tenant.guardianMobile.trim())) {
      missing.push('Parent or guardian mobile number (required for applicants under 18)');
    }
  }
  return missing;
}

export function roomRateSuffix(room: Pick<Room, 'rateBasis'>): string {
  return room.rateBasis === 'per_head' ? '/ head' : '/ mo';
}

export function categoryLabel(category: PropertyCategory): string {
  return category === 'studio_type' ? 'Studio Type' : 'Dormitory';
}

export function roomTypeLabel(roomType: RoomType): string {
  const labels: Record<RoomType, string> = {
    single: 'Single room',
    double: 'Double suite',
    quad: 'Bedspacer',
    bedspace: 'Bedspacer',
  };
  return labels[roomType] || roomType;
}

export function paymentMethodLabel(method: string): string {
  const labels: Record<string, string> = {
    gcash: 'GCash',
    maya: 'Maya',
    bank_transfer: 'Bank Transfer',
    cash: 'Cash',
    other: 'Other',
  };
  return labels[method] || method.replace(/_/g, ' ');
}

export const ROOM_PHOTO_PRESETS = [
  {
    label: 'Studio apartment interior',
    url: '/src/assets/images/room_studio_type_1796894653173.jpg',
  },
  {
    label: 'Private single room',
    url: '/src/assets/images/room_boarding_single_1796894654017.jpg',
  },
  {
    label: 'Double shared suite',
    url: '/src/assets/images/room_double_suite_1796894654527.jpg',
  },
  {
    label: 'Dormitory bedspacer pods',
    url: '/src/assets/images/room_quad_bunk_1796894655910.jpg',
  },
];

export interface PasswordStrengthResult {
  score: number;
  valid: boolean;
  label: 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: {
    length: boolean;
    lower: boolean;
    upper: boolean;
    number: boolean;
    symbol: boolean;
  };
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    length: password.length >= 8,
    lower: /[a-z]/.test(password),
    upper: /[A-Z]/.test(password),
    number: /[0-9]/.test(password),
    symbol: /[^A-Za-z0-9\s]/.test(password),
  };
  const score = Object.values(checks).filter(Boolean).length;
  const valid = score === 5 && password.length <= 128;
  const label: PasswordStrengthResult['label'] =
    score <= 2 ? 'Weak' : score === 3 ? 'Fair' : score === 4 ? 'Good' : 'Strong';
  return { score, valid, label, checks };
}

export function evaluateAdminPasswordStrength(password: string): PasswordStrengthResult {
  const base = evaluatePasswordStrength(password);
  const hasStrongPassphrase =
    password.length >= 12 &&
    password.length <= 128 &&
    (base.checks.lower || base.checks.upper) &&
    (base.checks.number || base.checks.symbol);
  const valid = base.valid || hasStrongPassphrase;
  const label: PasswordStrengthResult['label'] = valid
    ? password.length >= 14 || base.valid
      ? 'Strong'
      : 'Good'
    : base.label;
  return { ...base, valid, label };
}
