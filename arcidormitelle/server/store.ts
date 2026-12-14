import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import type {
  AdminNotification,
  AdminTwoFactorStatus,
  Announcement,
  AnnouncementAudience,
  AnnouncementCategory,
  AuditLogEntry,
  ComputedPaymentStatus,
  DashboardKPIs,
  DataIntegrityReport,
  Dormitelle,
  DormitelleStatus,
  DormitorySettings,
  ElectricityPeriod,
  ElectricitySplitMode,
  ElectricitySplitShare,
  EmailOutboxEntry,
  Invoice,
  Lease,
  LeaseStatus,
  ListingType,
  MaintenanceTicket,
  MoveOutRequest,
  Occupancy,
  OcrScanResult,
  Payment,
  PaymentAllocation,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentOcrFlag,
  PaymentProof,
  Profile,
  PropertyCategory,
  PublicInquiryLookup,
  RateBasis,
  RentRunDetailItem,
  RentRunLog,
  ReportSummary,
  ReservationInquiry,
  Room,
  RoomApplication,
  RoomStatus,
  RoomType,
  RoomUtilityLink,
  Tenant,
  TenantCreditEntry,
  TenantCreditEntryType,
  TenantNotification,
  TenantWithDetails,
  TicketCategory,
  TicketPriority,
  TicketStatus,
  UserRole,
  Utility,
} from '../src/types';
import {
  generateTotpSecret,
  generateTotpUri,
  hashPassword,
  hashResetToken,
  safeCompareStrings,
  signProofAccessPath,
  validateAdminPasswordStrength,
  validatePasswordStrength,
  verifyPassword,
  verifyTotpCode,
} from './auth';
import { evaluatePaymentOcrFlags } from './ocr';
import {
  getAdminEmail,
  getAdminPasscode,
  getAppName,
  getDataSlug,
  getDefaultAddress,
  getDefaultContactPhone,
  getDefaultMapCoordinates,
  getPreRegCodePrefix,
  getSupportEmail,
  isAuthorizedAdminEmail,
} from './config';

export function getAuthorizedAdminEmail(): string {
  return getAdminEmail();
}

export interface PasswordResetTokenEntry {
  id: string;
  profileId: string;
  tokenHash: string;
  expiresAt: number;
  usedAt: string | null;
}

export interface DatabaseState {
  profiles: Profile[];
  userRoles?: Record<string, UserRole>; // profileId -> non-user-editable RBAC role
  passwordHashes: Record<string, string>; // profileId -> scrypt salt:hash
  tokenVersions?: Record<string, number>; // profileId -> monotonic session version
  passwordResetTokens?: PasswordResetTokenEntry[];
  adminBootstrapped: boolean;
  adminTwoFactor?: {
    enabled: boolean;
    secret: string;
    pendingSecret?: string | null;
  };
  seededAgapeV1?: boolean;
  seededSampleThreeV1?: boolean;
  cleanedTestRentDataV1?: boolean;
  settings?: DormitorySettings;
  dormitelles?: Dormitelle[];
  tenants: Tenant[];
  rooms: Room[];
  utilities: Utility[];
  roomUtilities: RoomUtilityLink[];
  applications?: RoomApplication[];
  leases: Lease[];
  occupancies?: Occupancy[];
  moveOutRequests?: MoveOutRequest[];
  invoices: Omit<Invoice, 'amountPaid' | 'balance' | 'paymentStatus' | 'tenantName' | 'roomNumber'>[];
  invoiceSeq: number;
  receiptSeq?: number;
  electricityPeriods?: ElectricityPeriod[];
  rentRunLogs?: RentRunLog[];
  payments: Payment[];
  paymentAllocations?: PaymentAllocation[];
  paymentProofs?: PaymentProof[];
  paymentMethods?: PaymentMethodConfig[];
  auditLogs?: AuditLogEntry[];
  tenantCredits?: Record<string, number>; // cached centavo balance derived from tenantCreditLedger
  tenantCreditLedger?: TenantCreditEntry[]; // append-only ledger (added / applied / refunded)
  announcements?: Announcement[];
  tickets: MaintenanceTicket[];
  inquiries: ReservationInquiry[];
  inquirySeq: number;
  notifications: AdminNotification[];
  tenantNotifications?: TenantNotification[];
  emailOutbox: EmailOutboxEntry[];
}

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), getDataSlug())
  : path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'residence-db.json');

type SseListener = (event: string, data: unknown) => void;
const sseListeners = new Set<SseListener>();
const publicSseListeners = new Set<SseListener>();

export function subscribeNotifications(listener: SseListener): () => void {
  sseListeners.add(listener);
  return () => {
    sseListeners.delete(listener);
  };
}

export function subscribePublicUpdates(listener: SseListener): () => void {
  publicSseListeners.add(listener);
  return () => {
    publicSseListeners.delete(listener);
  };
}

function broadcastNotification(event: string, data: unknown): void {
  for (const listener of sseListeners) {
    try {
      listener(event, data);
    } catch {
      // ignore disconnected listeners
    }
  }
}

export function broadcastPublicUpdate(event: string, data: unknown): void {
  for (const listener of publicSseListeners) {
    try {
      listener(event, data);
    } catch {
      // ignore disconnected listeners
    }
  }
}

export function getSupabaseStatus() {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    '';
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return {
    configured: Boolean(url && (anonKey || serviceKey)),
    urlConfigured: Boolean(url),
    hasServiceRole: Boolean(serviceKey),
  };
}

function getSupabaseAdminClient() {
  const url =
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export async function syncInquiryToSupabase(inquiry: ReservationInquiry): Promise<void> {
  const sb = getSupabaseAdminClient();
  if (!sb) return;
  try {
    await sb.from('reservations_inquiries').insert({
      id: inquiry.id,
      reference_code: inquiry.referenceCode,
      inquiry_type: inquiry.inquiryType,
      room_id: inquiry.roomId,
      full_name: inquiry.fullName,
      email: inquiry.email,
      phone: inquiry.phone,
      preferred_date: inquiry.preferredDate,
      preferred_time: inquiry.preferredTime,
      service_topic: inquiry.serviceTopic,
      message: inquiry.message,
      status: inquiry.status,
      email_status: inquiry.emailStatus,
    });
  } catch (err) {
    console.warn('Supabase optional mirror skipped:', err);
  }
}

function todayISODate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isoDateInPH(dateInput: string | Date): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return todayISODate();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function parseISODateUTC(isoDate: string): number {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
}

function diffDaysISO(fromISO: string, toISO: string): number {
  return Math.floor((parseISODateUTC(toISO) - parseISODateUTC(fromISO)) / 86400000);
}

function addDaysISO(isoDate: string, days: number): string {
  const ms = parseISODateUTC(isoDate) + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function toCents(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

function formatPhp(amount: number): string {
  const safe = fromCents(toCents(amount));
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

const FULL_NAME_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ\s.\-']+$/;
const PH_MOBILE_REGEX = /^09\d{9}$/;

function isUnder18PH(birthdate: string | null | undefined): boolean {
  if (!birthdate || !/^\d{4}-\d{2}-\d{2}$/.test(birthdate)) return false;
  const today = todayISODate();
  const [ty, tm, td] = today.split('-').map(Number);
  const [by, bm, bd] = birthdate.split('-').map(Number);
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age--;
  return age < 18;
}

function createDefaultSettings(now: string): DormitorySettings {
  return {
    businessName: getAppName(),
    address: getDefaultAddress(),
    contactNumber: getDefaultContactPhone(),
    email: getAdminEmail() || getSupportEmail(),
    paymentInstructions:
      'Pay via Cash at the front desk, GCash, Maya, or Bank Transfer. Upload a clear receipt screenshot in the Payment tab after transferring.',
    dueDay: 5,
    houseRules:
      '1. Quiet hours are observed from 10:00 PM to 6:00 AM.\n2. Visitors are allowed in the common lobby from 8:00 AM to 8:00 PM only.\n3. No illegal substances, smoking, or unauthorized high-wattage appliances inside rooms.\n4. Keep shared bathrooms, hallways, and laundry areas clean after use.\n5. Monthly rent is due on the assigned due date; settle balances promptly.',
    heroPhotoUrl: null,
    updatedAt: now,
  };
}

function createDefaultPaymentMethods(now: string): PaymentMethodConfig[] {
  const brand = getAppName();
  const phone = getDefaultContactPhone();
  return [
    {
      id: 'pm-gcash',
      code: 'gcash',
      name: 'GCash',
      accountName: brand,
      accountNumber: phone,
      qrImageUrl: null,
      instructions:
        '1. Open your GCash app and scan the QR code or enter the mobile number.\n2. Enter your payment amount and confirm the transfer.\n3. Take a clear screenshot showing the Reference No., amount, and date.\n4. Upload the screenshot and enter your Reference No. in the "I\'ve paid" form.',
      isActive: true,
      updatedAt: now,
    },
    {
      id: 'pm-maya',
      code: 'maya',
      name: 'Maya',
      accountName: brand,
      accountNumber: phone,
      qrImageUrl: null,
      instructions:
        '1. Open the Maya app and send payment to the account number or QR above.\n2. Take a screenshot showing the Reference ID, amount, and date.\n3. Fill out the "I\'ve paid" form and upload your screenshot.',
      isActive: true,
      updatedAt: now,
    },
    {
      id: 'pm-bank',
      code: 'bank_transfer',
      name: 'Bank Transfer',
      accountName: brand,
      accountNumber: '',
      qrImageUrl: null,
      instructions:
        '1. Transfer via InstaPay or PESONet to the bank account shown above.\n2. Save or screenshot the confirmation slip showing the reference number.\n3. Submit the payment report so the administrator can verify and update your bills.',
      isActive: true,
      updatedAt: now,
    },
  ];
}

export function createSeedState(): DatabaseState {
  const now = new Date().toISOString();
  const adminId = '11111111-1111-4111-8111-111111111101';
  const configuredAdminEmail = getAdminEmail();
  const seedProfiles: Profile[] = configuredAdminEmail
    ? [
        {
          id: adminId,
          fullName: `${getAppName()} Administrator`,
          email: configuredAdminEmail,
          phone: null,
          role: 'admin',
          isActive: true,
          createdAt: now,
        },
      ]
    : [];
  const seedUserRoles: Record<string, UserRole> = configuredAdminEmail ? { [adminId]: 'admin' } : {};

  const uWifi = '44444444-4444-4444-8444-444444444401';
  const uWater = '44444444-4444-4444-8444-444444444402';
  const uElec = '44444444-4444-4444-8444-444444444403';
  const uAircon = '44444444-4444-4444-8444-444444444404';
  const uLaundry = '44444444-4444-4444-8444-444444444405';

  return {
    profiles: seedProfiles,
    userRoles: seedUserRoles,
    passwordHashes: {},
    passwordResetTokens: [],
    adminBootstrapped: false,
    settings: createDefaultSettings(now),
    dormitelles: [],
    tenants: [],
    applications: [],
    utilities: [
      { id: uWifi, name: 'Wi-Fi Internet', description: 'Shared building fiber Wi-Fi connection', createdAt: now },
      { id: uWater, name: 'Water Supply', description: '24/7 clean water access', createdAt: now },
      { id: uElec, name: 'Electricity (Sub-metered)', description: 'Billed based on actual room meter reading', createdAt: now },
      { id: uAircon, name: 'Aircon Unit', description: 'Split-type or window air-conditioning', createdAt: now },
      { id: uLaundry, name: 'Laundry Area', description: 'Shared washing and drying space', createdAt: now },
    ],
    rooms: [],
    roomUtilities: [],
    leases: [],
    occupancies: [],
    moveOutRequests: [],
    invoices: [],
    invoiceSeq: 1,
    receiptSeq: 1,
    electricityPeriods: [],
    rentRunLogs: [],
    payments: [],
    paymentAllocations: [],
    paymentProofs: [],
    paymentMethods: createDefaultPaymentMethods(now),
    auditLogs: [],
    tenantCredits: {},
    tenantCreditLedger: [],
    adminTwoFactor: { enabled: false, secret: '', pendingSecret: null },
    announcements: [],
    tickets: [],
    inquiries: [],
    inquirySeq: 1,
    notifications: [],
    tenantNotifications: [],
    emailOutbox: [],
    tokenVersions: {},
    cleanedTestRentDataV1: true,
  };
}

export class DormitoryStore {
  private state: DatabaseState;
  private dbFile: string;

  constructor(dbFilePath = DB_FILE) {
    this.dbFile = dbFilePath;
    this.state = this.load();
    this.runScheduledMonthlyRentJobIfDue();
    this.runAuto30DayBillingSweep();
  }

  private load(): DatabaseState {
    try {
      if (fs.existsSync(this.dbFile)) {
        const raw = fs.readFileSync(this.dbFile, 'utf8');
        const parsed = JSON.parse(raw) as DatabaseState;
        if (!parsed.tokenVersions) parsed.tokenVersions = {};
        if (!parsed.userRoles) parsed.userRoles = {};
        if (!parsed.passwordResetTokens) parsed.passwordResetTokens = [];
        if (!parsed.applications) parsed.applications = [];
        if (!parsed.occupancies) parsed.occupancies = [];
        if (!parsed.electricityPeriods) parsed.electricityPeriods = [];
        if (!parsed.rentRunLogs) parsed.rentRunLogs = [];
        if (!parsed.paymentProofs) parsed.paymentProofs = [];
        if (!parsed.paymentAllocations) parsed.paymentAllocations = [];
        if (!parsed.paymentMethods || parsed.paymentMethods.length === 0) {
          parsed.paymentMethods = createDefaultPaymentMethods(new Date().toISOString());
        }
        if (!parsed.auditLogs) parsed.auditLogs = [];
        if (!parsed.tenantCredits) parsed.tenantCredits = {};
        if (!parsed.tenantNotifications) parsed.tenantNotifications = [];
        if (!parsed.receiptSeq || parsed.receiptSeq < 1) parsed.receiptSeq = 1;
        if (!parsed.announcements) parsed.announcements = [];
        if (!parsed.settings) {
          parsed.settings = createDefaultSettings(new Date().toISOString());
        } else {
          if (parsed.settings.heroPhotoUrl === undefined) {
            parsed.settings.heroPhotoUrl = null;
          }
          if (parsed.settings.address === 'Residence Address Not Configured') {
            parsed.settings.address = '';
          }
          const appName = getAppName();
          if (
            parsed.settings.businessName === "Arci's Rental Services" ||
            parsed.settings.businessName === 'Dormitory Residence'
          ) {
            parsed.settings.businessName = appName;
          }
          for (const pm of parsed.paymentMethods || []) {
            if (
              pm.accountName === "Arci's Rental Services" ||
              pm.accountName === 'Dormitory Residence'
            ) {
              pm.accountName = appName;
            }
          }
        }
        if (!parsed.adminTwoFactor) {
          parsed.adminTwoFactor = { enabled: false, secret: '', pendingSecret: null };
        }
        for (const p of parsed.profiles || []) {
          if (p.isActive === undefined) p.isActive = true;
        }
        const authorizedAdminEmail = getAdminEmail();
        let adminReconciled = false;
        let primaryAdminAssigned = false;
        if (authorizedAdminEmail) {
          for (const p of parsed.profiles || []) {
            if (p.role !== 'admin') continue;
            const pEmail = (p.email || '').trim().toLowerCase();
            if (pEmail === authorizedAdminEmail && !primaryAdminAssigned) {
              p.email = authorizedAdminEmail;
              primaryAdminAssigned = true;
            } else if (p.id === '11111111-1111-4111-8111-111111111101' && !primaryAdminAssigned) {
              p.email = authorizedAdminEmail;
              p.isActive = true;
              if (parsed.passwordHashes?.[p.id]) {
                delete parsed.passwordHashes[p.id];
              }
              parsed.adminBootstrapped = false;
              primaryAdminAssigned = true;
              adminReconciled = true;
            } else {
              p.role = 'user';
              p.isActive = false;
              if (parsed.passwordHashes?.[p.id]) {
                delete parsed.passwordHashes[p.id];
              }
              parsed.tokenVersions[p.id] = (parsed.tokenVersions[p.id] ?? 0) + 1;
              adminReconciled = true;
            }
          }
          if (!primaryAdminAssigned) {
            parsed.profiles.unshift({
              id: '11111111-1111-4111-8111-111111111101',
              fullName: `${getAppName()} Administrator`,
              email: authorizedAdminEmail,
              phone: null,
              role: 'admin',
              isActive: true,
              createdAt: new Date().toISOString(),
            });
            parsed.adminBootstrapped = false;
            adminReconciled = true;
          }
        }
        if (adminReconciled) {
          this.persist(parsed);
        }
        for (const a of parsed.announcements || []) {
          if (!a.audience) a.audience = 'public';
        }
        const invLeaseMap = new Map((parsed.invoices || []).map((i) => [i.id, i.leaseId]));
        const leaseTenantMap = new Map((parsed.leases || []).map((l) => [l.id, l.tenantId]));
        const allocPaymentIds = new Set((parsed.paymentAllocations || []).map((a) => a.paymentId));
        let migratedPayments = false;
        for (const pay of parsed.payments || []) {
          if (!pay.status) {
            pay.status = 'approved';
            migratedPayments = true;
          }
          if (!pay.paidDate) {
            pay.paidDate = isoDateInPH(pay.paidAt);
            migratedPayments = true;
          }
          if (pay.appliedAmount === undefined) {
            pay.appliedAmount = pay.amount;
            migratedPayments = true;
          }
          if (pay.creditAmount === undefined) {
            pay.creditAmount = 0;
            migratedPayments = true;
          }
          if (!pay.tenantId && pay.invoiceId) {
            const leaseId = invLeaseMap.get(pay.invoiceId);
            const tId = leaseId ? leaseTenantMap.get(leaseId) : undefined;
            if (tId) {
              pay.tenantId = tId;
              migratedPayments = true;
            }
          }
          if (pay.invoiceId && !allocPaymentIds.has(pay.id)) {
            parsed.paymentAllocations.push({
              id: crypto.randomUUID(),
              paymentId: pay.id,
              billId: pay.invoiceId,
              amount: pay.amount,
              createdAt: pay.paidAt || new Date().toISOString(),
            });
            allocPaymentIds.add(pay.id);
            migratedPayments = true;
          }
        }
        if (migratedPayments) {
          this.persist(parsed);
        }
        let schemaHydrated = false;
        if (this.syncDormitellesInState(parsed)) {
          schemaHydrated = true;
        }
        if (this.hydrateNewModelFieldsInState(parsed)) {
          schemaHydrated = true;
        }
        if (this.purgeStaleFutureTestDataInState(parsed)) {
          schemaHydrated = true;
        }
        if (schemaHydrated) {
          this.persist(parsed);
        }
        return parsed;
      }
    } catch (err) {
      console.error('Failed to read database file, re-seeding:', err);
    }
    const seed = createSeedState();
    this.persist(seed);
    return seed;
  }

  private syncDormitellesInState(target: DatabaseState): boolean {
    let changed = false;
    if (!target.dormitelles) {
      target.dormitelles = [];
      changed = true;
    }
    const now = new Date().toISOString();
    const byId = new Map(target.dormitelles.map((d) => [d.id, d]));
    const byName = new Map(target.dormitelles.map((d) => [d.name.trim().toLowerCase(), d]));

    for (const room of target.rooms || []) {
      if (room.dormitelleId && byId.has(room.dormitelleId)) {
        const linked = byId.get(room.dormitelleId)!;
        if (room.buildingName !== linked.name) {
          room.buildingName = linked.name;
          changed = true;
        }
        continue;
      }
      const bName = (room.buildingName || '').trim();
      if (!bName) continue;
      let dorm = byName.get(bName.toLowerCase());
      if (!dorm) {
        const defaultCoords = getDefaultMapCoordinates();
        dorm = {
          id: crypto.randomUUID(),
          name: bName,
          address: room.address || getDefaultAddress(),
          propertyCategory: room.propertyCategory || 'boarding_house',
          rateBasis: room.rateBasis || 'per_room',
          defaultMonthlyRate: room.monthlyRate || 1500,
          defaultCapacity: room.capacity || 4,
          defaultSecurityDeposit: room.securityDeposit ?? room.monthlyRate ?? 1500,
          description: room.description || `${bName} rooms and accommodations.`,
          latitude: room.latitude || defaultCoords.latitude,
          longitude: room.longitude || defaultCoords.longitude,
          status: 'active',
          createdAt: now,
        };
        target.dormitelles.push(dorm);
        byId.set(dorm.id, dorm);
        byName.set(dorm.name.trim().toLowerCase(), dorm);
        changed = true;
      }
      if (room.dormitelleId !== dorm.id || room.buildingName !== dorm.name) {
        room.dormitelleId = dorm.id;
        room.buildingName = dorm.name;
        changed = true;
      }
    }
    return changed;
  }

  private hydrateNewModelFieldsInState(target: DatabaseState): boolean {
    let changed = false;
    const authorizedAdminEmail = getAdminEmail();
    const preRegPrefix = getPreRegCodePrefix();

    if (!target.userRoles) {
      target.userRoles = {};
      changed = true;
    }
    for (const profile of target.profiles || []) {
      const normalizedProfileEmail = (profile.email || '').trim().toLowerCase();
      const expectedRole: UserRole =
        profile.role === 'admin' &&
        (!authorizedAdminEmail || normalizedProfileEmail === authorizedAdminEmail)
          ? 'admin'
          : 'user';
      if (target.userRoles[profile.id] !== expectedRole) {
        target.userRoles[profile.id] = expectedRole;
        changed = true;
      }
      if (profile.role === 'user' && profile.isManualPendingClaim === true && !profile.preRegCode) {
        const existingCodes = new Set(
          (target.profiles || []).map((p) => p.preRegCode).filter((c): c is string => Boolean(c))
        );
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let attempt = 0; attempt < 24; attempt++) {
          const bytes = crypto.randomBytes(8);
          let raw = '';
          for (let i = 0; i < 8; i++) raw += alphabet[bytes[i] % alphabet.length];
          const candidate = `${preRegPrefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
          if (!existingCodes.has(candidate)) {
            code = candidate;
            break;
          }
        }
        if (code) {
          profile.preRegCode = code;
          changed = true;
        }
      }
    }

    for (const dorm of target.dormitelles || []) {
      if (!dorm.listingType) {
        dorm.listingType = 'dormitory';
        changed = true;
      }
      if (dorm.listingType === 'unit' && !dorm.unitRoomId) {
        const linked = (target.rooms || []).find((r) => r.dormitelleId === dorm.id);
        if (linked) {
          dorm.unitRoomId = linked.id;
          linked.isUnitRoom = true;
          linked.listingType = 'unit';
          changed = true;
        }
      }
    }

    const dormTypeMap = new Map((target.dormitelles || []).map((d) => [d.id, d.listingType || 'dormitory']));
    for (const room of target.rooms || []) {
      if (room.ratePerHead === undefined) {
        room.ratePerHead = room.monthlyRate;
        changed = true;
      }
      if (room.isActive === undefined) {
        room.isActive = room.status === 'operational';
        changed = true;
      }
      if (room.dormitelleId && !room.listingType) {
        room.listingType = dormTypeMap.get(room.dormitelleId) || 'dormitory';
        changed = true;
      }
    }

    if (!target.occupancies) {
      target.occupancies = [];
      changed = true;
    }
    const occByLeaseId = new Set(target.occupancies.map((o) => o.leaseId).filter(Boolean));
    for (const lease of target.leases || []) {
      if (lease.status !== 'active' && lease.status !== 'ended') continue;
      if (occByLeaseId.has(lease.id)) continue;
      const existingActive = target.occupancies.find(
        (o) => o.tenantId === lease.tenantId && o.endDate === null
      );
      if (lease.status === 'active' && existingActive) {
        existingActive.leaseId = lease.id;
        existingActive.roomId = lease.roomId;
        existingActive.startDate = lease.startDate;
        changed = true;
        continue;
      }
      target.occupancies.push({
        id: crypto.randomUUID(),
        tenantId: lease.tenantId,
        roomId: lease.roomId,
        leaseId: lease.id,
        startDate: lease.startDate,
        endDate: lease.status === 'active' ? null : lease.moveOutDate || lease.endDate,
        createdAt: lease.createdAt || new Date().toISOString(),
      });
      occByLeaseId.add(lease.id);
      changed = true;
    }

    const leaseById = new Map((target.leases || []).map((l) => [l.id, l]));
    for (const inv of target.invoices || []) {
      const lease = leaseById.get(inv.leaseId);
      if (!inv.tenantId && lease) {
        inv.tenantId = lease.tenantId;
        changed = true;
      }
      if (!inv.roomId && lease) {
        inv.roomId = lease.roomId;
        changed = true;
      }
      if (!inv.period) {
        inv.period = (inv.billingMonth || todayISODate()).slice(0, 7);
        changed = true;
      }
      if (!inv.type) {
        if ((inv.electricityAmount || 0) > 0 && (inv.rentAmount || 0) <= 0) {
          inv.type = 'electricity';
        } else if ((inv.otherAmount || 0) > 0 && (inv.rentAmount || 0) <= 0) {
          inv.type = 'other';
        } else {
          inv.type = 'rent';
        }
        changed = true;
      }
      if (inv.rateSnapshot === undefined) {
        inv.rateSnapshot = inv.rentAmount && inv.rentAmount > 0 ? inv.rentAmount : inv.amountDue;
        changed = true;
      }
    }

    // Hydrate append-only tenantCreditLedger from any legacy payment creditAmount rows & sync tenantCredits
    if (!target.tenantCreditLedger) {
      target.tenantCreditLedger = [];
      changed = true;
    }
    const existingAddedPayIds = new Set(
      target.tenantCreditLedger
        .filter((e) => e.type === 'added' && e.paymentId)
        .map((e) => e.paymentId as string)
    );
    for (const pay of target.payments || []) {
      if (pay.status === 'voided' || !pay.tenantId) continue;
      const cCents = toCents(pay.creditAmount || 0);
      if (cCents > 0 && !existingAddedPayIds.has(pay.id)) {
        target.tenantCreditLedger.push({
          id: crypto.randomUUID(),
          tenantId: pay.tenantId,
          paymentId: pay.id,
          amount: fromCents(cCents),
          type: 'added',
          billId: null,
          actorId: pay.recordedBy || null,
          notes: 'Advance payment saved as credit',
          reversed: false,
          reversedAt: null,
          createdAt: pay.paidAt || new Date().toISOString(),
        });
        existingAddedPayIds.add(pay.id);
        changed = true;
      }
    }

    const ledgerSumByTenant: Record<string, number> = {};
    for (const entry of target.tenantCreditLedger) {
      if (entry.reversed) continue;
      const cents = toCents(entry.amount);
      if (entry.type === 'added') {
        ledgerSumByTenant[entry.tenantId] = (ledgerSumByTenant[entry.tenantId] || 0) + cents;
      } else if (entry.type === 'applied' || entry.type === 'refunded') {
        ledgerSumByTenant[entry.tenantId] = (ledgerSumByTenant[entry.tenantId] || 0) - cents;
      }
    }
    if (!target.tenantCredits) target.tenantCredits = {};
    const allCreditTenantIds = new Set([
      ...Object.keys(target.tenantCredits),
      ...Object.keys(ledgerSumByTenant),
    ]);
    for (const tId of allCreditTenantIds) {
      const derived = Math.max(0, ledgerSumByTenant[tId] || 0);
      if ((target.tenantCredits[tId] || 0) !== derived) {
        target.tenantCredits[tId] = derived;
        changed = true;
      }
    }

    return changed;
  }

  private purgeStaleFutureTestDataInState(target: DatabaseState): boolean {
    let changed = false;
    const currentMonth = todayISODate().slice(0, 7);
    const activePaymentIds = new Set(
      (target.payments || []).filter((p) => p.status !== 'voided').map((p) => p.id)
    );
    const paidInvoiceIds = new Set<string>();
    for (const a of target.paymentAllocations || []) {
      if (activePaymentIds.has(a.paymentId) && toCents(a.amount) > 0) {
        paidInvoiceIds.add(a.billId);
      }
    }
    for (const p of target.payments || []) {
      if (p.status !== 'voided' && p.invoiceId && toCents(p.amount) > 0) {
        paidInvoiceIds.add(p.invoiceId);
      }
    }

    const beforeInvoices = (target.invoices || []).length;
    target.invoices = (target.invoices || []).filter((inv) => {
      const invType = inv.type || 'rent';
      const invPeriod = inv.period || (inv.billingMonth || '').slice(0, 7);
      const isFutureRent = invType === 'rent' && invPeriod > currentMonth;
      if (!isFutureRent) return true;
      if (paidInvoiceIds.has(inv.id)) return true;
      return false;
    });
    if ((target.invoices || []).length !== beforeInvoices) {
      changed = true;
    }

    if (!target.cleanedTestRentDataV1) {
      const beforeLogs = (target.rentRunLogs || []).length;
      target.rentRunLogs = (target.rentRunLogs || []).filter((log) => {
        if (log.triggeredBy === 'manual' && (log.period === '2026-12' || log.period === '2027-01' || log.period > currentMonth)) {
          return false;
        }
        return true;
      });
      if ((target.rentRunLogs || []).length !== beforeLogs) {
        changed = true;
      }
      target.cleanedTestRentDataV1 = true;
      changed = true;
    } else {
      const beforeFutureLogs = (target.rentRunLogs || []).length;
      target.rentRunLogs = (target.rentRunLogs || []).filter((log) => log.period <= currentMonth);
      if ((target.rentRunLogs || []).length !== beforeFutureLogs) {
        changed = true;
      }
    }

    return changed;
  }

  private syncOccupancyForLease(lease: Lease): void {
    if (!this.state.occupancies) this.state.occupancies = [];
    const matching = this.state.occupancies.find((o) => o.leaseId === lease.id);

    if (lease.status === 'active') {
      for (const o of this.state.occupancies) {
        if (o.tenantId === lease.tenantId && o.endDate === null && o.id !== matching?.id) {
          o.endDate = lease.startDate;
        }
      }
      if (matching) {
        matching.roomId = lease.roomId;
        matching.startDate = lease.startDate;
        matching.endDate = null;
      } else {
        this.state.occupancies.unshift({
          id: crypto.randomUUID(),
          tenantId: lease.tenantId,
          roomId: lease.roomId,
          leaseId: lease.id,
          startDate: lease.startDate,
          endDate: null,
          createdAt: new Date().toISOString(),
        });
      }
    } else if (lease.status === 'ended') {
      const endDate = lease.moveOutDate || lease.endDate || todayISODate();
      if (matching) {
        matching.endDate = endDate;
      } else {
        this.state.occupancies.unshift({
          id: crypto.randomUUID(),
          tenantId: lease.tenantId,
          roomId: lease.roomId,
          leaseId: lease.id,
          startDate: lease.startDate,
          endDate,
          createdAt: lease.createdAt || new Date().toISOString(),
        });
      }
    } else if (lease.status === 'cancelled' && matching && matching.endDate === null) {
      matching.endDate = lease.startDate;
    }
  }

  private persist(nextState: DatabaseState = this.state): void {
    fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
    const tmp = `${this.dbFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nextState, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbFile);
  }

  // ---- Auth helpers ----
  getAuthorizedAdminEmail(): string {
    const envEmail = getAdminEmail();
    if (envEmail) return envEmail;
    const activeAdmin = this.state.profiles.find(
      (p) => p.role === 'admin' && p.isActive !== false && Boolean((p.email || '').trim())
    );
    return (activeAdmin?.email || '').trim().toLowerCase();
  }

  isEmailReservedForAdmin(email: string | null | undefined): boolean {
    const normalized = (email || '').trim().toLowerCase();
    if (!normalized) return false;
    if (isAuthorizedAdminEmail(normalized)) return true;
    const envEmail = getAdminEmail();
    if (envEmail) return false;
    const existing = this.getProfileByEmail(normalized);
    return existing?.role === 'admin' && existing.isActive !== false;
  }

  getAdminStatus() {
    const envPassSet = Boolean(getAdminPasscode());
    const envEmail = getAdminEmail();
    const adminProfile = envEmail
      ? this.state.profiles.find(
          (p) => p.role === 'admin' && (p.email || '').trim().toLowerCase() === envEmail
        )
      : this.state.profiles.find((p) => p.role === 'admin' && p.isActive !== false);
    const hasHash = adminProfile ? Boolean(this.state.passwordHashes[adminProfile.id]) : false;
    const needsBootstrap = !envPassSet && !this.state.adminBootstrapped && !hasHash;
    return {
      needsBootstrap,
      envManaged: envPassSet,
      adminEmailConfigured: Boolean(envEmail),
      passcodeRequired: envPassSet,
    };
  }

  bootstrapAdmin(email: string, fullName: string, password: string): Profile {
    const status = this.getAdminStatus();
    if (!status.needsBootstrap) {
      throw new Error('Admin account is already configured.');
    }
    const configuredEmail = getAdminEmail();
    const normalizedEmail = email.trim().toLowerCase();
    if (configuredEmail && !safeCompareStrings(normalizedEmail, configuredEmail)) {
      throw new Error('Only the configured administrator email can claim admin access.');
    }
    const existingUser = this.getProfileByEmail(normalizedEmail);
    if (existingUser && existingUser.role !== 'admin') {
      throw new Error('This email is already registered as a regular user account.');
    }
    const pwErr = validateAdminPasswordStrength(password);
    if (pwErr) throw new Error(pwErr);

    const targetEmail = configuredEmail || normalizedEmail;
    let admin = this.state.profiles.find(
      (p) => p.role === 'admin' && ((p.email || '').trim().toLowerCase() === targetEmail || p.id === '11111111-1111-4111-8111-111111111101')
    );
    if (!admin) {
      admin = {
        id: '11111111-1111-4111-8111-111111111101',
        fullName: fullName.trim(),
        email: targetEmail,
        phone: null,
        role: 'admin',
        isActive: true,
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      };
      this.state.profiles.push(admin);
    } else {
      admin.email = targetEmail;
      admin.fullName = fullName.trim();
      admin.isActive = true;
      admin.lastLoginAt = new Date().toISOString();
    }
    if (!this.state.userRoles) this.state.userRoles = {};
    this.state.userRoles[admin.id] = 'admin';
    this.state.passwordHashes[admin.id] = hashPassword(password);
    this.state.adminBootstrapped = true;
    this.persist();
    return admin;
  }

  upsertAdminFromVerifiedOAuth(input: {
    supabaseUserId?: string | null;
    email: string;
    fullName: string;
    avatarUrl?: string | null;
  }): Profile {
    const normalizedEmail = input.email.trim().toLowerCase();
    const configuredEmail = getAdminEmail();
    if (configuredEmail && !safeCompareStrings(normalizedEmail, configuredEmail)) {
      throw new Error('This account does not have administrator privileges.');
    }
    const supabaseUid = input.supabaseUserId?.trim() || null;
    const now = new Date().toISOString();
    const supabaseUidMatch = supabaseUid ? this.getProfileBySupabaseUserId(supabaseUid) : undefined;
    let admin =
      (supabaseUidMatch?.role === 'admin' ? supabaseUidMatch : undefined) ||
      this.state.profiles.find(
        (p) =>
          p.role === 'admin' &&
          ((p.email || '').trim().toLowerCase() === normalizedEmail ||
            (configuredEmail && p.id === '11111111-1111-4111-8111-111111111101'))
      );

    if (admin && admin.isActive === false) {
      throw new Error('This administrator account is deactivated.');
    }

    if (!admin) {
      const hasPrimaryId = this.getProfileById('11111111-1111-4111-8111-111111111101');
      admin = {
        id: hasPrimaryId ? (supabaseUid || crypto.randomUUID()) : '11111111-1111-4111-8111-111111111101',
        supabaseUserId: supabaseUid,
        fullName: input.fullName.trim() || `${getAppName()} Administrator`,
        email: normalizedEmail,
        phone: null,
        avatarUrl: input.avatarUrl || null,
        role: 'admin',
        isActive: true,
        createdAt: now,
        lastLoginAt: now,
      };
      this.state.profiles.push(admin);
    } else {
      admin.role = 'admin';
      admin.email = normalizedEmail;
      admin.isActive = true;
      if (supabaseUid && !admin.supabaseUserId) {
        admin.supabaseUserId = supabaseUid;
      }
      if (input.avatarUrl && !admin.avatarUrl) {
        admin.avatarUrl = input.avatarUrl;
      }
      if (!admin.fullName || admin.fullName === `${getAppName()} Administrator`) {
        if (input.fullName.trim()) {
          admin.fullName = input.fullName.trim();
        }
      }
      admin.lastLoginAt = now;
    }

    if (!this.state.userRoles) this.state.userRoles = {};
    this.state.userRoles[admin.id] = 'admin';
    this.persist();
    return admin;
  }

  private normalizeNamePart(val: string | null | undefined): string {
    return (val || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  private splitFullName(fullName: string): { firstName: string; lastName: string } {
    const parts = fullName.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
    if (parts.length <= 1) {
      return { firstName: parts[0] || '', lastName: '' };
    }
    return {
      firstName: parts.slice(0, -1).join(' '),
      lastName: parts[parts.length - 1],
    };
  }

  private findUnclaimedManualProfileByName(firstName: string, lastName: string): Profile | undefined {
    const normFirst = this.normalizeNamePart(firstName);
    const normLast = this.normalizeNamePart(lastName);
    const normCombined = this.normalizeNamePart(`${firstName} ${lastName}`);
    if (!normFirst) return undefined;
    return this.state.profiles.find((p) => {
      if (p.role !== 'user' || p.isActive === false || p.isManualPendingClaim !== true) {
        return false;
      }
      const pFirst = this.normalizeNamePart(p.firstName);
      const pLast = this.normalizeNamePart(p.lastName);
      if (pFirst && pLast && normFirst === pFirst && normLast === pLast) {
        return true;
      }
      return normCombined.length > 0 && this.normalizeNamePart(p.fullName) === normCombined;
    });
  }

  private normalizePreRegCode(raw: string | null | undefined): string {
    const trimmed = (raw || '').trim().toUpperCase();
    if (/^[A-Z0-9]{2,8}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(trimmed)) {
      return trimmed;
    }
    const cleaned = trimmed.replace(/[^A-Z0-9]/g, '');
    const prefix = getPreRegCodePrefix();
    if (cleaned.startsWith(prefix) && cleaned.length === prefix.length + 8) {
      return `${prefix}-${cleaned.slice(prefix.length, prefix.length + 4)}-${cleaned.slice(prefix.length + 4)}`;
    }
    return trimmed;
  }

  private generateUniquePreRegCode(): string {
    const prefix = getPreRegCodePrefix();
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const existing = new Set(
      this.state.profiles.map((p) => p.preRegCode).filter((c): c is string => Boolean(c))
    );
    for (let attempt = 0; attempt < 32; attempt++) {
      const bytes = crypto.randomBytes(8);
      let body = '';
      for (let i = 0; i < 8; i++) body += alphabet[bytes[i] % alphabet.length];
      const code = `${prefix}-${body.slice(0, 4)}-${body.slice(4, 8)}`;
      if (!existing.has(code)) return code;
    }
    return `${prefix}-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  }

  findUnclaimedProfileByPreRegCode(code: string): Profile | undefined {
    const normalized = this.normalizePreRegCode(code);
    if (!/^[A-Z0-9]{2,8}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized)) return undefined;
    return this.state.profiles.find(
      (p) =>
        p.role === 'user' &&
        p.isActive !== false &&
        p.isManualPendingClaim === true &&
        typeof p.preRegCode === 'string' &&
        safeCompareStrings(p.preRegCode.toUpperCase(), normalized)
    );
  }

  getProfileByEmail(email: string, role?: 'admin' | 'user'): Profile | undefined {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return undefined;
    return this.state.profiles.find(
      (p) => (p.email || '').toLowerCase() === normalized && (!role || p.role === role)
    );
  }

  getProfileById(id: string): Profile | undefined {
    return this.state.profiles.find((p) => p.id === id);
  }

  isProfileActive(id: string): boolean {
    const profile = this.getProfileById(id);
    if (!profile) {
      // Allow env-managed admin fallback ID when bootstrap profile isn't persisted
      return id === '11111111-1111-4111-8111-111111111101';
    }
    return profile.isActive !== false;
  }

  getPasswordHash(profileId: string): string | undefined {
    return this.state.passwordHashes[profileId];
  }

  getTokenVersion(profileId: string): number {
    return this.state.tokenVersions?.[profileId] ?? 0;
  }

  bumpTokenVersion(profileId: string): number {
    if (!this.state.tokenVersions) this.state.tokenVersions = {};
    const next = (this.state.tokenVersions[profileId] ?? 0) + 1;
    this.state.tokenVersions[profileId] = next;
    this.persist();
    return next;
  }

  recordLoginSuccess(profileId: string): void {
    const profile = this.getProfileById(profileId);
    if (profile) {
      profile.lastLoginAt = new Date().toISOString();
      this.persist();
    }
  }

  changePassword(profileId: string, currentPassword: string, newPassword: string): number {
    const profile = this.getProfileById(profileId);
    if (!profile) throw new Error('Account not found.');
    if (profile.role === 'admin') {
      if (!this.isEmailReservedForAdmin(profile.email)) {
        throw new Error('Unauthorized administrator account.');
      }
      if (getAdminPasscode()) {
        throw new Error('Admin password is managed by server environment secrets.');
      }
      const adminPwErr = validateAdminPasswordStrength(newPassword);
      if (adminPwErr) throw new Error(adminPwErr);
    } else {
      const pwErr = validatePasswordStrength(newPassword);
      if (pwErr) throw new Error(pwErr);
    }

    const existingHash = this.state.passwordHashes[profileId];
    if (existingHash) {
      if (!currentPassword || !verifyPassword(currentPassword, existingHash)) {
        throw new Error('Current password is incorrect.');
      }
    }
    this.state.passwordHashes[profileId] = hashPassword(newPassword);
    if (!this.state.tokenVersions) this.state.tokenVersions = {};
    const nextVersion = (this.state.tokenVersions[profileId] ?? 0) + 1;
    this.state.tokenVersions[profileId] = nextVersion;
    this.persist();
    return nextVersion;
  }

  updateAdminProfile(profileId: string, input: { fullName?: string; email?: string }): Profile {
    const profile = this.getProfileById(profileId);
    if (!profile || profile.role !== 'admin') {
      throw new Error('Administrator profile not found.');
    }
    if (getAdminPasscode()) {
      throw new Error('Admin account email and password are managed by server environment secrets.');
    }
    if (input.email) {
      const normalized = input.email.trim().toLowerCase();
      const configuredAdmin = getAdminEmail();
      if (configuredAdmin && normalized !== configuredAdmin) {
        throw new Error('Administrator email is locked to the authorized owner account.');
      }
      if (!configuredAdmin) {
        profile.email = normalized;
      }
    }
    if (input.fullName) {
      profile.fullName = input.fullName.trim();
    }
    this.persist();
    return profile;
  }

  // ---- Settings & Password Reset ----
  getSettings(): DormitorySettings {
    if (!this.state.settings) {
      this.state.settings = createDefaultSettings(new Date().toISOString());
      this.persist();
    }
    return { ...this.state.settings };
  }

  updateSettings(
    patch: Partial<Omit<DormitorySettings, 'updatedAt'>>
  ): DormitorySettings {
    const current = this.getSettings();
    const next: DormitorySettings = {
      businessName: patch.businessName !== undefined ? patch.businessName.trim() : current.businessName,
      address: patch.address !== undefined ? patch.address.trim() : current.address,
      contactNumber: patch.contactNumber !== undefined ? patch.contactNumber.trim() : current.contactNumber,
      email: patch.email !== undefined ? patch.email.trim().toLowerCase() : current.email,
      paymentInstructions:
        patch.paymentInstructions !== undefined ? patch.paymentInstructions.trim() : current.paymentInstructions,
      dueDay: patch.dueDay !== undefined ? Math.max(1, Math.min(28, Math.round(patch.dueDay))) : current.dueDay,
      houseRules: patch.houseRules !== undefined ? patch.houseRules.trim() : current.houseRules,
      heroPhotoUrl:
        patch.heroPhotoUrl !== undefined
          ? patch.heroPhotoUrl && patch.heroPhotoUrl.trim()
            ? patch.heroPhotoUrl.trim()
            : null
          : current.heroPhotoUrl ?? null,
      updatedAt: new Date().toISOString(),
    };
    this.state.settings = next;
    this.persist();
    broadcastPublicUpdate('settings_updated', { ts: Date.now() });
    return { ...next };
  }

  requestPasswordReset(email: string, originBase: string): { resetUrl: string; email: string; businessName: string } | null {
    const profile = this.getProfileByEmail(email);
    if (!profile || profile.isActive === false || profile.role === 'admin') {
      return null;
    }
    if (!this.state.passwordResetTokens) this.state.passwordResetTokens = [];
    const now = Date.now();
    // Invalidate previous active tokens for this user
    this.state.passwordResetTokens = this.state.passwordResetTokens.filter(
      (t) => t.profileId !== profile.id && t.expiresAt > now && !t.usedAt
    );
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(rawToken);
    this.state.passwordResetTokens.unshift({
      id: crypto.randomUUID(),
      profileId: profile.id,
      tokenHash,
      expiresAt: now + 30 * 60 * 1000,
      usedAt: null,
    });
    this.persist();
    const cleanBase = originBase.replace(/\/$/, '');
    const resetUrl = `${cleanBase}/?resetToken=${encodeURIComponent(rawToken)}`;
    return {
      resetUrl,
      email: profile.email,
      businessName: this.getSettings().businessName,
    };
  }

  logOutboxEntry(entry: Omit<EmailOutboxEntry, 'id' | 'createdAt'>): void {
    this.state.emailOutbox.unshift({
      id: crypto.randomUUID(),
      ...entry,
      createdAt: new Date().toISOString(),
    });
    this.persist();
  }

  resetPasswordWithToken(rawToken: string, newPassword: string): void {
    if (!rawToken || rawToken.length < 16) {
      throw new Error('This password reset link is invalid or has expired.');
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new Error(pwErr);

    const tokenHash = hashResetToken(rawToken);
    const now = Date.now();
    const entry = (this.state.passwordResetTokens || []).find(
      (t) => t.tokenHash === tokenHash && !t.usedAt && t.expiresAt > now
    );
    if (!entry) {
      throw new Error('This password reset link is invalid or has expired.');
    }
    const profile = this.getProfileById(entry.profileId);
    if (!profile || profile.isActive === false || profile.role === 'admin') {
      throw new Error('Account is unavailable.');
    }
    this.state.passwordHashes[profile.id] = hashPassword(newPassword);
    entry.usedAt = new Date().toISOString();
    if (!this.state.tokenVersions) this.state.tokenVersions = {};
    this.state.tokenVersions[profile.id] = (this.state.tokenVersions[profile.id] ?? 0) + 1;
    this.persist();
  }

  registerTenantAccount(input: {
    firstName?: string;
    lastName?: string;
    fullName: string;
    email: string;
    phone?: string;
    password: string;
    acceptedAgreement?: boolean;
    registrationType?: 'new' | 'pre_registered';
    preRegCode?: string;
  }): Profile {
    if (!input.acceptedAgreement) {
      throw new Error('Please accept the Terms and Conditions.');
    }
    const cleanFirst = (input.firstName || '').trim();
    const cleanLast = (input.lastName || '').trim();
    const cleanName = (cleanFirst && cleanLast ? `${cleanFirst} ${cleanLast}` : input.fullName).trim();
    if (!cleanName || !FULL_NAME_REGEX.test(cleanName)) {
      throw new Error('Enter your full name.');
    }
    if (input.phone && input.phone.trim() && !PH_MOBILE_REGEX.test(input.phone.trim())) {
      throw new Error('Enter a number like 09XXXXXXXXX.');
    }
    const normalizedEmail = input.email.trim().toLowerCase();
    if (this.isEmailReservedForAdmin(normalizedEmail)) {
      throw new Error('This email belongs to the dormitory owner/admin and cannot be registered as a renter account.');
    }
    const pwErr = validatePasswordStrength(input.password);
    if (pwErr) throw new Error(pwErr);

    const split = this.splitFullName(cleanName);
    const finalFirst = cleanFirst || split.firstName;
    const finalLast = cleanLast || split.lastName;
    const now = new Date().toISOString();

    if (input.registrationType === 'pre_registered' || (input.preRegCode && input.preRegCode.trim())) {
      const codeInput = (input.preRegCode || '').trim();
      const matched = this.findUnclaimedProfileByPreRegCode(codeInput);
      if (!matched) {
        throw new Error(
          `Invalid or already claimed pre-registration code. Check the ${getPreRegCodePrefix()}-XXXX-XXXX code from your dormitory admin.`
        );
      }
      const collision = this.getProfileByEmail(normalizedEmail);
      if (collision && collision.id !== matched.id) {
        throw new Error('An account with this email already exists.');
      }
      matched.firstName = finalFirst;
      matched.lastName = finalLast;
      matched.fullName = cleanName;
      matched.email = normalizedEmail;
      if (input.phone?.trim()) matched.phone = input.phone.trim();
      matched.isManualPendingClaim = false;
      matched.preRegCode = null;
      matched.acceptedTermsAt = matched.acceptedTermsAt || now;
      matched.lastLoginAt = now;
      this.state.passwordHashes[matched.id] = hashPassword(input.password);
      this.persist();
      return matched;
    }

    const existingByEmail = this.getProfileByEmail(normalizedEmail);
    if (existingByEmail) {
      if (
        input.registrationType !== 'new' &&
        existingByEmail.role === 'user' &&
        existingByEmail.isActive !== false &&
        existingByEmail.isManualPendingClaim === true &&
        !this.state.passwordHashes[existingByEmail.id]
      ) {
        existingByEmail.firstName = finalFirst;
        existingByEmail.lastName = finalLast;
        existingByEmail.fullName = cleanName;
        if (input.phone?.trim()) existingByEmail.phone = input.phone.trim();
        existingByEmail.isManualPendingClaim = false;
        existingByEmail.preRegCode = null;
        existingByEmail.acceptedTermsAt = existingByEmail.acceptedTermsAt || now;
        existingByEmail.lastLoginAt = now;
        this.state.passwordHashes[existingByEmail.id] = hashPassword(input.password);
        this.persist();
        return existingByEmail;
      }
      throw new Error('An account with this email already exists.');
    }

    if (input.registrationType !== 'new') {
      const matchedManual =
        finalFirst && finalLast
          ? this.findUnclaimedManualProfileByName(finalFirst, finalLast)
          : undefined;
      if (matchedManual) {
        matchedManual.firstName = finalFirst;
        matchedManual.lastName = finalLast;
        matchedManual.fullName = cleanName;
        matchedManual.email = normalizedEmail;
        if (input.phone?.trim()) matchedManual.phone = input.phone.trim();
        matchedManual.isManualPendingClaim = false;
        matchedManual.preRegCode = null;
        matchedManual.acceptedTermsAt = matchedManual.acceptedTermsAt || now;
        matchedManual.lastLoginAt = now;
        this.state.passwordHashes[matchedManual.id] = hashPassword(input.password);
        this.persist();
        return matchedManual;
      }
    }

    const profile: Profile = {
      id: crypto.randomUUID(),
      firstName: finalFirst,
      lastName: finalLast,
      fullName: cleanName,
      email: normalizedEmail,
      phone: input.phone?.trim() || null,
      birthdate: null,
      address: null,
      role: 'user',
      isActive: true,
      isManualPendingClaim: false,
      preRegCode: null,
      acceptedTermsAt: now,
      createdAt: now,
      lastLoginAt: now,
    };
    this.state.profiles.push(profile);
    this.state.passwordHashes[profile.id] = hashPassword(input.password);
    this.persist();
    return profile;
  }

  claimManualTenantByName(input: {
    firstName: string;
    lastName: string;
    email: string;
    phone?: string;
    password: string;
    acceptedAgreement?: boolean;
  }): Profile {
    if (!input.acceptedAgreement) {
      throw new Error('Please accept the Terms and Conditions.');
    }
    const cleanFirst = input.firstName.trim();
    const cleanLast = input.lastName.trim();
    const fullName = `${cleanFirst} ${cleanLast}`.trim();
    if (!cleanFirst || !cleanLast || !FULL_NAME_REGEX.test(fullName)) {
      throw new Error('Enter your first name and last name.');
    }
    if (input.phone && input.phone.trim() && !PH_MOBILE_REGEX.test(input.phone.trim())) {
      throw new Error('Enter a number like 09XXXXXXXXX.');
    }
    const pwErr = validatePasswordStrength(input.password);
    if (pwErr) throw new Error(pwErr);

    const matched = this.findUnclaimedManualProfileByName(cleanFirst, cleanLast);
    if (!matched) {
      throw new Error(
        'No pending resident record matched that name. Check with the dormitory admin or log in with email.'
      );
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    if (this.isEmailReservedForAdmin(normalizedEmail)) {
      throw new Error('This email belongs to the dormitory owner/admin and cannot be used for a renter account.');
    }
    const emailOwner = this.getProfileByEmail(normalizedEmail);
    if (emailOwner && emailOwner.id !== matched.id) {
      throw new Error('An account with this email already exists.');
    }

    const now = new Date().toISOString();
    matched.firstName = cleanFirst;
    matched.lastName = cleanLast;
    matched.fullName = fullName;
    matched.email = normalizedEmail;
    if (input.phone?.trim()) matched.phone = input.phone.trim();
    matched.isManualPendingClaim = false;
    matched.preRegCode = null;
    matched.acceptedTermsAt = matched.acceptedTermsAt || now;
    matched.lastLoginAt = now;
    this.state.passwordHashes[matched.id] = hashPassword(input.password);
    this.persist();
    return matched;
  }

  getProfileBySupabaseUserId(supabaseUserId: string): Profile | undefined {
    const trimmed = supabaseUserId.trim();
    if (!trimmed) return undefined;
    return this.state.profiles.find(
      (p) => p.id === trimmed || p.supabaseUserId === trimmed
    );
  }

  upsertTenantFromVerifiedOAuth(input: {
    supabaseUserId?: string | null;
    email: string;
    fullName: string;
    avatarUrl?: string | null;
    preRegCode?: string;
    registrationType?: 'new' | 'pre_registered';
  }): Profile {
    const normalized = input.email.trim().toLowerCase();
    const supabaseUid = input.supabaseUserId?.trim() || null;
    if (this.isEmailReservedForAdmin(normalized)) {
      throw new Error('Owner/admin accounts must sign in through the Admin Login page.');
    }
    const now = new Date().toISOString();

    if (input.registrationType === 'pre_registered' || (input.preRegCode && input.preRegCode.trim())) {
      const matched = this.findUnclaimedProfileByPreRegCode(input.preRegCode || '');
      if (!matched) {
        throw new Error(
          `Invalid or already claimed pre-registration code. Check the ${getPreRegCodePrefix()}-XXXX-XXXX code from your dormitory admin.`
        );
      }
      const collisionByEmail = this.getProfileByEmail(normalized);
      const collisionByUid = supabaseUid ? this.getProfileBySupabaseUserId(supabaseUid) : undefined;
      if (
        (collisionByEmail && collisionByEmail.id !== matched.id) ||
        (collisionByUid && collisionByUid.id !== matched.id)
      ) {
        throw new Error('This Google account is already linked to another profile.');
      }
      matched.email = normalized;
      if (supabaseUid && !matched.supabaseUserId) {
        matched.supabaseUserId = supabaseUid;
      }
      if (input.avatarUrl && !matched.avatarUrl) {
        matched.avatarUrl = input.avatarUrl;
      }
      matched.isManualPendingClaim = false;
      matched.preRegCode = null;
      matched.acceptedTermsAt = matched.acceptedTermsAt || now;
      matched.lastLoginAt = now;
      this.persist();
      return matched;
    }

    const existing =
      (supabaseUid ? this.getProfileBySupabaseUserId(supabaseUid) : undefined) ||
      this.getProfileByEmail(normalized);
    if (existing) {
      if (existing.role === 'admin') {
        throw new Error('Owner/admin accounts must sign in through the Admin Login page.');
      }
      if (existing.isActive === false) {
        throw new Error('This renter account has been deactivated. Please contact the dormitory owner.');
      }
      if (supabaseUid && !existing.supabaseUserId) {
        existing.supabaseUserId = supabaseUid;
      }
      if (!existing.email && normalized) {
        existing.email = normalized;
      }
      if (existing.isManualPendingClaim) {
        existing.isManualPendingClaim = false;
        existing.preRegCode = null;
      }
      if (!existing.acceptedTermsAt) {
        existing.acceptedTermsAt = now;
      }
      if (input.avatarUrl && !existing.avatarUrl) {
        existing.avatarUrl = input.avatarUrl;
      }
      existing.lastLoginAt = now;
      this.persist();
      return existing;
    }

    const cleanName = input.fullName.trim() || normalized.split('@')[0];
    const split = this.splitFullName(cleanName);
    if (input.registrationType !== 'new') {
      const matchedManual =
        split.firstName && split.lastName
          ? this.findUnclaimedManualProfileByName(split.firstName, split.lastName)
          : undefined;
      if (matchedManual) {
        matchedManual.email = normalized;
        if (supabaseUid && !matchedManual.supabaseUserId) {
          matchedManual.supabaseUserId = supabaseUid;
        }
        if (input.avatarUrl && !matchedManual.avatarUrl) {
          matchedManual.avatarUrl = input.avatarUrl;
        }
        matchedManual.isManualPendingClaim = false;
        matchedManual.preRegCode = null;
        matchedManual.acceptedTermsAt = matchedManual.acceptedTermsAt || now;
        matchedManual.lastLoginAt = now;
        this.persist();
        return matchedManual;
      }
    }

    const profileId =
      supabaseUid && !this.getProfileById(supabaseUid) ? supabaseUid : crypto.randomUUID();

    const profile: Profile = {
      id: profileId,
      supabaseUserId: supabaseUid,
      firstName: split.firstName,
      lastName: split.lastName,
      fullName: cleanName,
      email: normalized,
      phone: null,
      avatarUrl: input.avatarUrl || null,
      birthdate: null,
      address: null,
      role: 'user',
      isActive: true,
      isManualPendingClaim: false,
      preRegCode: null,
      acceptedTermsAt: now,
      createdAt: now,
      lastLoginAt: now,
    };
    this.state.profiles.push(profile);
    this.persist();
    return profile;
  }

  ensureTestUserAccount(input: {
    email: string;
    password: string;
    fullName?: string;
  }): Profile | null {
    const normalized = input.email.trim().toLowerCase();
    if (!normalized) return null;
    const now = new Date().toISOString();
    const existing = this.getProfileByEmail(normalized, 'user');
    if (existing) {
      let changed = false;
      if (existing.isActive === false) {
        existing.isActive = true;
        changed = true;
      }
      if (!existing.acceptedTermsAt) {
        existing.acceptedTermsAt = now;
        changed = true;
      }
      const currentHash = this.state.passwordHashes[existing.id];
      if (!currentHash || !verifyPassword(input.password, currentHash)) {
        this.state.passwordHashes[existing.id] = hashPassword(input.password);
        changed = true;
      }
      if (changed) this.persist();
      return existing;
    }

    const cleanName = (input.fullName || 'Test User').trim();
    const split = this.splitFullName(cleanName);
    const defaultTestId = '22222222-2222-4222-8222-222222222202';
    const profile: Profile = {
      id: this.getProfileById(defaultTestId) ? crypto.randomUUID() : defaultTestId,
      firstName: split.firstName || cleanName,
      lastName: split.lastName || '',
      fullName: cleanName,
      email: normalized,
      phone: null,
      avatarUrl: null,
      birthdate: null,
      address: null,
      role: 'user',
      isActive: true,
      isManualPendingClaim: false,
      preRegCode: null,
      acceptedTermsAt: now,
      createdAt: now,
    };
    this.state.profiles.push(profile);
    if (!this.state.userRoles) this.state.userRoles = {};
    this.state.userRoles[profile.id] = 'user';
    this.state.passwordHashes[profile.id] = hashPassword(input.password);
    this.persist();
    return profile;
  }

  updateTenantAvatar(profileId: string, avatarUrl: string | null): Profile {
    const profile = this.getProfileById(profileId);
    if (!profile) throw new Error('Profile not found.');
    profile.avatarUrl = avatarUrl;
    this.persist();
    return profile;
  }

  updateTenantEmail(profileId: string, newEmail: string, currentPassword?: string): Profile {
    const profile = this.getProfileById(profileId);
    if (!profile || profile.role !== 'user') throw new Error('Account not found.');
    const existingHash = this.state.passwordHashes[profileId];
    if (existingHash) {
      if (!currentPassword || !verifyPassword(currentPassword, existingHash)) {
        throw new Error('Current password is incorrect.');
      }
    }
    const normalized = newEmail.trim().toLowerCase();
    if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new Error('Enter a valid, unused email address.');
    }
    if (this.isEmailReservedForAdmin(normalized)) {
      throw new Error('This email address is reserved for dormitory administration.');
    }
    const collision = this.state.profiles.find(
      (p) => p.id !== profileId && p.email.toLowerCase() === normalized
    );
    if (collision) {
      throw new Error('Enter a valid, unused email address.');
    }
    profile.email = normalized;
    this.persist();
    return profile;
  }

  getTenantByProfileId(profileId: string): Tenant | undefined {
    return this.state.tenants.find((t) => t.profileId === profileId);
  }

  upsertTenantOnboarding(
    profileId: string,
    input: {
      fullName?: string;
      phone?: string;
      avatarUrl?: string | null;
      birthdate?: string | null;
      address?: string | null;
      schoolOrWorkplace?: string;
      emergencyContactName: string;
      emergencyRelationship?: string;
      emergencyContactPhone: string;
      guardianName?: string | null;
      guardianMobile?: string | null;
    }
  ): { profile: Profile; tenant: Tenant } {
    const profile = this.getProfileById(profileId);
    if (!profile) throw new Error('Profile not found.');

    const nextFullName = (input.fullName ?? profile.fullName ?? '').trim();
    if (!nextFullName || !FULL_NAME_REGEX.test(nextFullName)) {
      throw new Error('Enter your full name.');
    }

    const nextPhone = (input.phone !== undefined ? input.phone : profile.phone || '').trim();
    if (!PH_MOBILE_REGEX.test(nextPhone)) {
      throw new Error('Enter a number like 09XXXXXXXXX.');
    }

    const nextBirthdate = (input.birthdate !== undefined ? input.birthdate : profile.birthdate || '')?.trim() || null;
    if (!nextBirthdate || !/^\d{4}-\d{2}-\d{2}$/.test(nextBirthdate) || nextBirthdate >= todayISODate()) {
      throw new Error('Enter a valid birthdate in the past.');
    }

    const nextAddress = (input.address !== undefined ? input.address : profile.address || '')?.trim() || null;
    if (!nextAddress || nextAddress.length < 5) {
      throw new Error('Enter your home address (barangay, city or municipality, province).');
    }

    const emergencyName = input.emergencyContactName.trim();
    if (emergencyName.length < 2) {
      throw new Error('Emergency contact name is required.');
    }
    if (emergencyName.toLowerCase() === nextFullName.toLowerCase()) {
      throw new Error('Emergency contact name cannot be your own name.');
    }

    const emergencyRelationship = (input.emergencyRelationship ?? '').trim();
    if (emergencyRelationship.length < 2) {
      throw new Error('Emergency contact relationship is required.');
    }

    const emergencyPhone = input.emergencyContactPhone.trim();
    if (!PH_MOBILE_REGEX.test(emergencyPhone)) {
      throw new Error('Emergency contact number must be 11 digits starting with 09.');
    }
    if (emergencyPhone === nextPhone) {
      throw new Error('Emergency contact number must be different from your own mobile number.');
    }

    const minor = isUnder18PH(nextBirthdate);
    const guardianName = input.guardianName?.trim() || null;
    const guardianMobile = input.guardianMobile?.trim() || null;
    if (minor) {
      if (!guardianName || guardianName.length < 2) {
        throw new Error('Parent or guardian name is required for applicants under 18.');
      }
      if (!guardianMobile || !PH_MOBILE_REGEX.test(guardianMobile)) {
        throw new Error('Parent or guardian mobile number (09XXXXXXXXX) is required for applicants under 18.');
      }
    } else if (guardianMobile && !PH_MOBILE_REGEX.test(guardianMobile)) {
      throw new Error('Parent or guardian mobile number must be 11 digits starting with 09.');
    }

    const nextSplit = this.splitFullName(nextFullName);
    profile.firstName = nextSplit.firstName;
    profile.lastName = nextSplit.lastName;
    profile.fullName = nextFullName;
    profile.phone = nextPhone;
    profile.birthdate = nextBirthdate;
    profile.address = nextAddress;
    if (input.avatarUrl !== undefined) profile.avatarUrl = input.avatarUrl;

    let tenant = this.getTenantByProfileId(profileId);
    if (!tenant) {
      tenant = {
        id: crypto.randomUUID(),
        profileId,
        schoolOrWorkplace: input.schoolOrWorkplace?.trim() || null,
        emergencyContactName: emergencyName,
        emergencyRelationship,
        emergencyContactPhone: emergencyPhone,
        guardianName,
        guardianMobile,
        createdAt: new Date().toISOString(),
      };
      this.state.tenants.push(tenant);
    } else {
      tenant.schoolOrWorkplace = input.schoolOrWorkplace?.trim() || null;
      tenant.emergencyContactName = emergencyName;
      tenant.emergencyRelationship = emergencyRelationship;
      tenant.emergencyContactPhone = emergencyPhone;
      tenant.guardianName = guardianName;
      tenant.guardianMobile = guardianMobile;
    }
    this.persist();
    return { profile, tenant };
  }

  // ---- Room Applications ----
  listApplications(userIdFilter?: string): RoomApplication[] {
    const items = this.state.applications || [];
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p]));
    const rooms = this.listRooms(true);
    const roomMap = new Map(rooms.map((r) => [r.id, r]));
    const dormMap = new Map((this.state.dormitelles || []).map((d) => [d.id, d]));

    return items
      .filter((a) => !userIdFilter || a.userId === userIdFilter)
      .map((a) => {
        const profile = profileMap.get(a.userId);
        const room = roomMap.get(a.roomId);
        const dorm =
          (a.propertyId ? dormMap.get(a.propertyId) : undefined) ||
          (room?.dormitelleId ? dormMap.get(room.dormitelleId) : undefined);
        return {
          ...a,
          propertyId: a.propertyId || room?.dormitelleId || null,
          propertyName: dorm?.name || room?.buildingName || null,
          listingType: dorm?.listingType || room?.listingType || 'dormitory',
          applicantName: profile?.fullName || a.applicantName || 'Applicant',
          applicantEmail: profile?.email || a.applicantEmail || '',
          applicantPhone: profile?.phone ?? a.applicantPhone ?? null,
          roomNumber: room?.roomNumber || a.roomNumber || 'Room',
          roomTitle: room?.title || a.roomTitle || 'Dormitory Room',
          monthlyRate: room?.monthlyRate ?? a.monthlyRate,
          bedsFree: room?.bedsFree ?? 0,
        };
      });
  }

  private validateUserProfileCompleteForApplication(profile: Profile): Tenant {
    if (!profile.fullName || !FULL_NAME_REGEX.test(profile.fullName.trim())) {
      throw new Error('Complete your full name in Profile before applying.');
    }
    if (!profile.phone || !PH_MOBILE_REGEX.test(profile.phone.trim())) {
      throw new Error('Complete your 11-digit mobile number in Profile before applying.');
    }
    if (!profile.birthdate || profile.birthdate >= todayISODate()) {
      throw new Error('Complete your birthdate in Profile before applying.');
    }
    if (!profile.address || profile.address.trim().length < 5) {
      throw new Error('Complete your home address in Profile before applying.');
    }
    const tenant = this.getTenantByProfileId(profile.id);
    if (
      !tenant ||
      !tenant.emergencyContactName ||
      !tenant.emergencyRelationship ||
      !PH_MOBILE_REGEX.test(tenant.emergencyContactPhone || '')
    ) {
      throw new Error('Complete your emergency contact details in Profile before applying.');
    }
    if (isUnder18PH(profile.birthdate)) {
      if (!tenant.guardianName || !PH_MOBILE_REGEX.test(tenant.guardianMobile || '')) {
        throw new Error('Parent or guardian name and number are required in Profile for applicants under 18.');
      }
    }
    return tenant;
  }

  createApplication(
    userId: string,
    roomId?: string | null,
    input?: { propertyId?: string | null; preferredMoveInDate?: string | null; notes?: string | null }
  ): RoomApplication {
    const profile = this.getProfileById(userId);
    if (!profile || profile.role !== 'user' || profile.isActive === false) {
      throw new Error('Account unavailable.');
    }
    const tenant = this.validateUserProfileCompleteForApplication(profile);

    const hasActiveStay = this.state.leases.some(
      (l) => l.tenantId === tenant.id && l.status === 'active'
    );
    if (hasActiveStay) {
      throw new Error('You already have an active room stay.');
    }

    if (!this.state.applications) this.state.applications = [];
    const existingPending = this.state.applications.find(
      (a) => a.userId === userId && a.status === 'pending'
    );
    if (existingPending) {
      throw new Error('Cancel your pending application before submitting another.');
    }

    const cleanPropertyId = input?.propertyId?.trim() || null;
    const cleanRoomId = roomId?.trim() || null;
    let resolvedRoomId = cleanRoomId;
    let resolvedPropertyId = cleanPropertyId;

    if (cleanPropertyId) {
      const listing = (this.state.dormitelles || []).find((d) => d.id === cleanPropertyId);
      if (!listing || listing.status === 'archived') {
        throw new Error('Selected listing was not found.');
      }
      const listingType: ListingType = listing.listingType === 'unit' ? 'unit' : 'dormitory';
      if (listingType === 'dormitory') {
        if (!cleanRoomId) {
          throw new Error('Choose a room inside this dormitory first. You cannot apply to a dormitory directly.');
        }
        const roomInDorm = this.getRoomById(cleanRoomId);
        if (!roomInDorm || roomInDorm.dormitelleId !== listing.id) {
          throw new Error('Selected room does not belong to this dormitory.');
        }
      } else {
        const unitRoom =
          (listing.unitRoomId ? this.getRoomById(listing.unitRoomId) : undefined) ||
          this.listRooms(true).find((r) => r.dormitelleId === listing.id);
        if (!unitRoom) {
          throw new Error('Selected unit is not ready for applications.');
        }
        if (cleanRoomId && cleanRoomId !== unitRoom.id) {
          throw new Error('Standalone units do not have separate sub-rooms.');
        }
        resolvedRoomId = unitRoom.id;
      }
    }

    if (!resolvedRoomId) {
      throw new Error('Choose a room before submitting your application.');
    }

    const room = this.getRoomById(resolvedRoomId);
    if (!room || room.status === 'closed' || room.isActive === false) {
      throw new Error('Selected room was not found.');
    }
    if (room.dormitelleId) {
      const parentDorm = (this.state.dormitelles || []).find((d) => d.id === room.dormitelleId);
      if (parentDorm?.status === 'archived') {
        throw new Error('Selected listing is archived and cannot accept applications.');
      }
      resolvedPropertyId = resolvedPropertyId || room.dormitelleId;
    }
    if (room.status === 'maintenance') {
      throw new Error(`Room ${room.roomNumber} is currently under maintenance. Choose another room.`);
    }
    if ((room.bedsFree ?? 0) <= 0) {
      throw new Error('This room is full. Choose another room.');
    }

    const application: RoomApplication = {
      id: crypto.randomUUID(),
      userId,
      propertyId: resolvedPropertyId,
      roomId: room.id,
      status: 'pending',
      preferredMoveInDate: input?.preferredMoveInDate?.trim() || null,
      notes: input?.notes?.trim() || null,
      reason: null,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.state.applications.unshift(application);

    const notif: AdminNotification = {
      id: crypto.randomUUID(),
      type: 'application',
      title: `New Application · ${room.isUnitRoom ? room.title : room.roomNumber}`,
      body: `${profile.fullName} applied for ${room.isUnitRoom ? room.title : `${room.roomNumber} (${room.title})`}.`,
      referenceId: application.id,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.state.notifications.unshift(notif);
    this.persist();
    broadcastNotification('notification', notif);
    broadcastPublicUpdate('rooms_updated', { action: 'application_created', roomId: room.id, ts: Date.now() });
    return this.listApplications().find((a) => a.id === application.id)!;
  }

  cancelApplication(applicationId: string, userId: string): RoomApplication {
    if (!this.state.applications) this.state.applications = [];
    const appItem = this.state.applications.find((a) => a.id === applicationId);
    if (!appItem) throw new Error('Application not found.');
    if (appItem.userId !== userId) throw new Error('Not authorized to cancel this application.');
    if (appItem.status !== 'pending') {
      throw new Error('Only pending applications can be cancelled.');
    }
    appItem.status = 'cancelled';
    appItem.reviewedAt = new Date().toISOString();
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'application_cancelled', roomId: appItem.roomId, ts: Date.now() });
    return this.listApplications().find((a) => a.id === applicationId)!;
  }

  approveApplication(
    applicationId: string,
    adminId: string,
    input: { moveInDate: string; endDate?: string }
  ): { application: RoomApplication; lease: Lease } {
    if (!this.state.applications) this.state.applications = [];
    const appItem = this.state.applications.find((a) => a.id === applicationId);
    if (!appItem) throw new Error('Application not found.');
    if (appItem.status !== 'pending') {
      throw new Error(`This application was already ${appItem.status}.`);
    }

    const profile = this.getProfileById(appItem.userId);
    if (!profile || profile.isActive === false) {
      throw new Error('Applicant account is unavailable.');
    }
    const tenant = this.validateUserProfileCompleteForApplication(profile);

    const existingActiveLease = this.state.leases.find(
      (l) => l.tenantId === tenant.id && l.status === 'active'
    );
    if (existingActiveLease) {
      throw new Error('This applicant already has an active room stay.');
    }

    const room = this.getRoomById(appItem.roomId);
    if (!room || room.status !== 'operational') {
      throw new Error('Room is not available for move-in.');
    }
    if ((room.bedsFree ?? 0) <= 0) {
      throw new Error(`Room ${room.roomNumber} has no free beds left.`);
    }

    const moveInDate = input.moveInDate;
    const endDate = input.endDate && input.endDate > moveInDate ? input.endDate : addDaysISO(moveInDate, 365);

    const lease = this.createLease({
      tenantId: tenant.id,
      roomId: room.id,
      startDate: moveInDate,
      endDate,
      monthlyRent: room.monthlyRate,
      securityDeposit: room.securityDeposit,
      status: 'active',
      updatedBy: adminId,
    });

    appItem.status = 'approved';
    appItem.reviewedBy = adminId;
    appItem.reviewedAt = new Date().toISOString();
    this.persist();

    return {
      application: this.listApplications().find((a) => a.id === applicationId)!,
      lease,
    };
  }

  rejectApplication(applicationId: string, adminId: string, reason: string): RoomApplication {
    if (!this.state.applications) this.state.applications = [];
    const appItem = this.state.applications.find((a) => a.id === applicationId);
    if (!appItem) throw new Error('Application not found.');
    if (appItem.status !== 'pending') {
      throw new Error(`This application was already ${appItem.status}.`);
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw new Error('Please enter a reason before rejecting.');
    }
    appItem.status = 'rejected';
    appItem.reason = cleanReason;
    appItem.reviewedBy = adminId;
    appItem.reviewedAt = new Date().toISOString();
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'application_rejected', roomId: appItem.roomId, ts: Date.now() });
    return this.listApplications().find((a) => a.id === applicationId)!;
  }

  // ---- Dormitelles, Rooms & Utilities (v_room_occupancy equivalent) ----
  isRoomImageReferenced(url: string): boolean {
    const normalized = url.trim().split('?')[0];
    if (!normalized) return false;
    if ((this.state.dormitelles || []).some((d) => (d.photoUrl || '').trim().split('?')[0] === normalized)) {
      return true;
    }
    if (this.state.rooms.some((r) => (r.photoUrl || '').trim().split('?')[0] === normalized)) {
      return true;
    }
    if ((this.state.announcements || []).some((a) => (a.photoUrl || '').trim().split('?')[0] === normalized)) {
      return true;
    }
    if ((this.state.settings?.heroPhotoUrl || '').trim().split('?')[0] === normalized) {
      return true;
    }
    return false;
  }

  private generateUniqueUnitRoomNumber(): string {
    const existing = new Set(this.state.rooms.map((r) => r.roomNumber.trim().toLowerCase()));
    let n = 1;
    while (existing.has(`unit-${String(n).padStart(2, '0')}`)) {
      n++;
    }
    return `UNIT-${String(n).padStart(2, '0')}`;
  }

  private inferRoomTypeFromCapacity(capacity: number): RoomType {
    if (capacity <= 1) return 'single';
    if (capacity === 2) return 'double';
    if (capacity <= 4) return 'quad';
    return 'bedspace';
  }

  listDormitelles(includeArchived = false): Dormitelle[] {
    const dorms = this.state.dormitelles || [];
    const allRooms = this.listRooms(true);
    return dorms
      .filter((d) => includeArchived || d.status !== 'archived')
      .map((d) => {
        const listingType: ListingType = d.listingType === 'unit' ? 'unit' : 'dormitory';
        const openRooms = allRooms.filter((r) => r.dormitelleId === d.id && r.status !== 'closed');
        const totalRooms = listingType === 'unit' ? (openRooms.length > 0 ? 1 : 0) : openRooms.length;
        const availableRooms = openRooms.filter(
          (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
        ).length;
        const fullRooms = openRooms.filter(
          (r) => r.status === 'operational' && (r.bedsFree ?? 0) <= 0
        ).length;
        const maintenanceRooms = openRooms.filter((r) => r.status === 'maintenance').length;
        const totalBeds = openRooms.reduce((sum, r) => sum + r.capacity, 0);
        const occupiedBeds = openRooms.reduce((sum, r) => sum + (r.occupants || 0), 0);
        const bedsFree = openRooms
          .filter((r) => r.status === 'operational')
          .reduce((sum, r) => sum + (r.bedsFree ?? 0), 0);
        const waitingCount = openRooms.reduce((sum, r) => sum + (r.waitingCount || 0), 0);
        return {
          ...d,
          listingType,
          totalRooms,
          availableRooms,
          fullRooms,
          maintenanceRooms,
          totalBeds,
          occupiedBeds,
          bedsFree,
          waitingCount,
        };
      });
  }

  getDormitelleById(id: string): Dormitelle | undefined {
    return this.listDormitelles(true).find((d) => d.id === id);
  }

  createDormitelle(input: {
    name: string;
    address: string;
    listingType?: ListingType;
    propertyCategory?: PropertyCategory;
    rateBasis?: RateBasis;
    defaultMonthlyRate?: number | null;
    defaultCapacity?: number | null;
    defaultSecurityDeposit?: number | null;
    description?: string;
    latitude: number;
    longitude: number;
    photoUrl?: string | null;
    status?: DormitelleStatus;
  }): Dormitelle {
    if (!this.state.dormitelles) this.state.dormitelles = [];
    const cleanName = input.name.trim();
    const cleanAddress = input.address.trim();
    const cleanPhoto = input.photoUrl?.trim() || '';
    if (cleanName.length < 2) {
      throw new Error('Listing name is required.');
    }
    if (cleanAddress.length < 3) {
      throw new Error('Listing address is required.');
    }
    if (!cleanPhoto) {
      throw new Error('Upload a cover photo before saving.');
    }
    const exists = this.state.dormitelles.some(
      (d) => d.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (exists) {
      throw new Error(`Listing "${cleanName}" already exists.`);
    }

    const listingType: ListingType = input.listingType === 'unit' ? 'unit' : 'dormitory';
    const monthlyRate = Number(input.defaultMonthlyRate ?? 0);
    const capacity = Number(input.defaultCapacity ?? 0);
    const securityDeposit = Math.max(0, Number(input.defaultSecurityDeposit ?? 0));

    if (listingType === 'unit') {
      if (!Number.isFinite(monthlyRate) || monthlyRate <= 0) {
        throw new Error('Enter a monthly rent greater than ₱0 for a standalone unit.');
      }
      if (!Number.isInteger(capacity) || capacity < 1) {
        throw new Error('Enter a bed capacity of 1 or more for a standalone unit.');
      }
    }

    const now = new Date().toISOString();
    const dormId = crypto.randomUUID();
    let unitRoomId: string | null = null;

    if (listingType === 'unit') {
      const unitRoom: Room = {
        id: crypto.randomUUID(),
        roomNumber: this.generateUniqueUnitRoomNumber(),
        title: cleanName,
        dormitelleId: dormId,
        listingType: 'unit',
        isUnitRoom: true,
        buildingName: cleanName,
        propertyCategory: input.propertyCategory || 'studio_type',
        floor: 1,
        roomType: this.inferRoomTypeFromCapacity(capacity),
        capacity,
        monthlyRate,
        ratePerHead: monthlyRate,
        rateBasis: input.rateBasis || 'per_head',
        securityDeposit,
        status: input.status === 'archived' ? 'closed' : 'operational',
        isActive: input.status !== 'archived',
        address: cleanAddress,
        latitude: input.latitude,
        longitude: input.longitude,
        photoUrl: cleanPhoto,
        description: (input.description || '').trim(),
        manualOccupants: 0,
        createdAt: now,
      };
      this.state.rooms.unshift(unitRoom);
      unitRoomId = unitRoom.id;
    }

    const dorm: Dormitelle = {
      id: dormId,
      name: cleanName,
      address: cleanAddress,
      listingType,
      unitRoomId,
      propertyCategory: input.propertyCategory || (listingType === 'unit' ? 'studio_type' : 'boarding_house'),
      rateBasis: input.rateBasis || 'per_head',
      defaultMonthlyRate: listingType === 'unit' ? monthlyRate : Math.max(0, monthlyRate),
      defaultCapacity: listingType === 'unit' ? capacity : Math.max(0, capacity),
      defaultSecurityDeposit: securityDeposit,
      description: (input.description || '').trim(),
      latitude: input.latitude,
      longitude: input.longitude,
      photoUrl: cleanPhoto,
      status: input.status || 'active',
      createdAt: now,
    };
    this.state.dormitelles.unshift(dorm);
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'dormitelle_created', dormitelleId: dorm.id, ts: Date.now() });
    return this.getDormitelleById(dorm.id)!;
  }

  updateDormitelle(
    id: string,
    patch: Partial<{
      name: string;
      address: string;
      listingType: ListingType;
      propertyCategory: PropertyCategory;
      rateBasis: RateBasis;
      defaultMonthlyRate: number | null;
      defaultCapacity: number | null;
      defaultSecurityDeposit: number | null;
      description: string;
      latitude: number;
      longitude: number;
      photoUrl: string | null;
      status: DormitelleStatus;
    }>
  ): Dormitelle {
    if (!this.state.dormitelles) this.state.dormitelles = [];
    const dorm = this.state.dormitelles.find((d) => d.id === id);
    if (!dorm) throw new Error('Listing not found.');

    const currentType: ListingType = dorm.listingType === 'unit' ? 'unit' : 'dormitory';
    const nextType: ListingType =
      patch.listingType !== undefined
        ? patch.listingType === 'unit'
          ? 'unit'
          : 'dormitory'
        : currentType;

    const linkedRooms = this.state.rooms.filter((r) => r.dormitelleId === id);
    if (currentType === 'dormitory' && nextType === 'unit' && linkedRooms.some((r) => !r.isUnitRoom)) {
      throw new Error('Remove all rooms from this dormitory before changing it to a standalone unit.');
    }

    if (patch.name !== undefined) {
      const nextName = patch.name.trim();
      if (nextName.length < 2) throw new Error('Listing name is required.');
      const dup = this.state.dormitelles.some(
        (d) => d.id !== id && d.name.trim().toLowerCase() === nextName.toLowerCase()
      );
      if (dup) throw new Error(`Listing "${nextName}" already exists.`);
      dorm.name = nextName;
    }

    if (patch.photoUrl !== undefined && !patch.photoUrl?.trim()) {
      throw new Error('Cover photo cannot be empty.');
    }

    if (patch.status === 'archived') {
      const hasOccupied = linkedRooms.some((room) => {
        const activeLeases = this.state.leases.filter(
          (l) => l.roomId === room.id && l.status === 'active'
        ).length;
        return activeLeases + (room.manualOccupants || 0) > 0;
      });
      if (hasOccupied) {
        throw new Error('Move boarders out before archiving this listing.');
      }
    }

    if (patch.address !== undefined) {
      const cleanAddress = patch.address.trim();
      if (cleanAddress.length < 3) throw new Error('Listing address is required.');
      dorm.address = cleanAddress;
    }
    dorm.listingType = nextType;
    if (patch.propertyCategory !== undefined) dorm.propertyCategory = patch.propertyCategory;
    if (patch.rateBasis !== undefined) dorm.rateBasis = patch.rateBasis;
    if (patch.defaultMonthlyRate !== undefined) {
      dorm.defaultMonthlyRate = Number(patch.defaultMonthlyRate ?? 0);
    }
    if (patch.defaultCapacity !== undefined) {
      dorm.defaultCapacity = Number(patch.defaultCapacity ?? 0);
    }
    if (patch.defaultSecurityDeposit !== undefined) {
      dorm.defaultSecurityDeposit = Math.max(0, Number(patch.defaultSecurityDeposit ?? 0));
    }
    if (patch.description !== undefined) dorm.description = patch.description.trim();
    if (patch.latitude !== undefined) dorm.latitude = patch.latitude;
    if (patch.longitude !== undefined) dorm.longitude = patch.longitude;
    if (patch.photoUrl !== undefined) dorm.photoUrl = patch.photoUrl?.trim() || null;
    if (patch.status !== undefined) dorm.status = patch.status;

    if (nextType === 'unit') {
      if (!Number.isFinite(dorm.defaultMonthlyRate) || dorm.defaultMonthlyRate <= 0) {
        throw new Error('Enter a monthly rent greater than ₱0 for a standalone unit.');
      }
      if (!Number.isInteger(dorm.defaultCapacity) || dorm.defaultCapacity < 1) {
        throw new Error('Enter a bed capacity of 1 or more for a standalone unit.');
      }
      let unitRoom =
        (dorm.unitRoomId ? this.state.rooms.find((r) => r.id === dorm.unitRoomId) : undefined) ||
        linkedRooms[0];
      if (!unitRoom) {
        unitRoom = {
          id: crypto.randomUUID(),
          roomNumber: this.generateUniqueUnitRoomNumber(),
          title: dorm.name,
          dormitelleId: dorm.id,
          listingType: 'unit',
          isUnitRoom: true,
          buildingName: dorm.name,
          propertyCategory: dorm.propertyCategory,
          floor: 1,
          roomType: this.inferRoomTypeFromCapacity(dorm.defaultCapacity),
          capacity: dorm.defaultCapacity,
          monthlyRate: dorm.defaultMonthlyRate,
          ratePerHead: dorm.defaultMonthlyRate,
          rateBasis: dorm.rateBasis,
          securityDeposit: dorm.defaultSecurityDeposit,
          status: dorm.status === 'archived' ? 'closed' : 'operational',
          isActive: dorm.status !== 'archived',
          address: dorm.address,
          latitude: dorm.latitude,
          longitude: dorm.longitude,
          photoUrl: dorm.photoUrl || '',
          description: dorm.description,
          manualOccupants: 0,
          createdAt: new Date().toISOString(),
        };
        this.state.rooms.unshift(unitRoom);
      } else {
        const activeCount = this.state.leases.filter(
          (l) => l.roomId === unitRoom!.id && l.status === 'active'
        ).length;
        if (dorm.defaultCapacity < activeCount) {
          throw new Error(`Capacity cannot be lower than current active boarders (${activeCount}).`);
        }
        unitRoom.title = dorm.name;
        unitRoom.buildingName = dorm.name;
        unitRoom.listingType = 'unit';
        unitRoom.isUnitRoom = true;
        unitRoom.propertyCategory = dorm.propertyCategory;
        unitRoom.roomType = this.inferRoomTypeFromCapacity(dorm.defaultCapacity);
        unitRoom.capacity = dorm.defaultCapacity;
        unitRoom.monthlyRate = dorm.defaultMonthlyRate;
        unitRoom.ratePerHead = dorm.defaultMonthlyRate;
        unitRoom.rateBasis = dorm.rateBasis;
        unitRoom.securityDeposit = dorm.defaultSecurityDeposit;
        unitRoom.address = dorm.address;
        unitRoom.latitude = dorm.latitude;
        unitRoom.longitude = dorm.longitude;
        unitRoom.photoUrl = dorm.photoUrl || unitRoom.photoUrl;
        unitRoom.description = dorm.description;
        unitRoom.status =
          dorm.status === 'archived'
            ? 'closed'
            : unitRoom.status === 'maintenance'
            ? 'maintenance'
            : 'operational';
        unitRoom.isActive = dorm.status !== 'archived';
      }
      dorm.unitRoomId = unitRoom.id;
    } else {
      for (const room of this.state.rooms) {
        if (room.dormitelleId === id) {
          room.buildingName = dorm.name;
          room.listingType = 'dormitory';
        }
      }
    }

    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'dormitelle_updated', dormitelleId: id, ts: Date.now() });
    return this.getDormitelleById(id)!;
  }

  deleteDormitelle(id: string): void {
    const dorm = (this.state.dormitelles || []).find((d) => d.id === id);
    if (!dorm) {
      throw new Error('Listing not found.');
    }
    const listingType: ListingType = dorm.listingType === 'unit' ? 'unit' : 'dormitory';
    const linkedRooms = this.state.rooms.filter((r) => r.dormitelleId === id);

    if (listingType === 'dormitory') {
      if (linkedRooms.length > 0) {
        throw new Error('Remove all rooms from this dormitory before deleting it.');
      }
    } else {
      const linkedRoomIds = new Set(linkedRooms.map((r) => r.id));
      if (dorm.unitRoomId) linkedRoomIds.add(dorm.unitRoomId);
      const hasHistory =
        this.state.leases.some((l) => linkedRoomIds.has(l.roomId)) ||
        this.state.tickets.some((t) => linkedRoomIds.has(t.roomId)) ||
        (this.state.applications || []).some(
          (a) => linkedRoomIds.has(a.roomId) || a.propertyId === id
        );
      if (hasHistory) {
        throw new Error('This standalone unit has boarder, ticket, or application records and cannot be deleted. Archive it instead.');
      }
      this.state.rooms = this.state.rooms.filter((r) => !linkedRoomIds.has(r.id));
      this.state.roomUtilities = this.state.roomUtilities.filter((ru) => !linkedRoomIds.has(ru.roomId));
    }

    this.state.dormitelles = (this.state.dormitelles || []).filter((d) => d.id !== id);
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'dormitelle_deleted', dormitelleId: id, ts: Date.now() });
  }

  listRooms(includeHidden: boolean): Room[] {
    const utilitiesMap = new Map(this.state.utilities.map((u) => [u.id, u.name]));
    const dormsMap = new Map((this.state.dormitelles || []).map((d) => [d.id, d]));
    const waitingMap = new Map<string, number>();
    for (const app of this.state.applications || []) {
      if (app.status === 'pending') {
        waitingMap.set(app.roomId, (waitingMap.get(app.roomId) || 0) + 1);
      }
    }
    return this.state.rooms
      .filter((r) => {
        if (!includeHidden) {
          if (r.status === 'closed' || r.isActive === false) return false;
          if (r.dormitelleId && dormsMap.get(r.dormitelleId)?.status === 'archived') return false;
        }
        return true;
      })
      .map((r) => {
        const activeOccCount = (this.state.occupancies || []).filter(
          (o) => o.roomId === r.id && o.endDate === null
        ).length;
        const activeLeaseCount = this.state.leases.filter(
          (l) => l.roomId === r.id && l.status === 'active'
        ).length;
        const activeHeadcount = Math.max(activeOccCount, activeLeaseCount);
        const occupants = Math.min(r.capacity, activeHeadcount + (r.manualOccupants || 0));
        const utilities = this.state.roomUtilities
          .filter((ru) => ru.roomId === r.id)
          .map((ru) => ({
            ...ru,
            utilityName: utilitiesMap.get(ru.utilityId) || 'Utility',
          }));
        const dorm = r.dormitelleId ? dormsMap.get(r.dormitelleId) : undefined;
        const listingType: ListingType =
          dorm?.listingType === 'unit' || r.isUnitRoom ? 'unit' : 'dormitory';
        return {
          ...r,
          listingType,
          isUnitRoom: Boolean(r.isUnitRoom || dorm?.listingType === 'unit'),
          ratePerHead: r.ratePerHead ?? r.monthlyRate,
          isActive: r.isActive ?? r.status === 'operational',
          buildingName: dorm ? dorm.name : r.buildingName || null,
          occupants,
          bedsFree: Math.max(0, r.capacity - occupants),
          waitingCount: waitingMap.get(r.id) || 0,
          utilities,
        };
      });
  }

  getRoomById(id: string): Room | undefined {
    return this.listRooms(true).find((r) => r.id === id);
  }

  createRoom(input: {
    roomNumber: string;
    title: string;
    dormitelleId?: string | null;
    buildingName?: string | null;
    propertyCategory: PropertyCategory;
    floor: number;
    roomType: RoomType;
    capacity: number;
    monthlyRate: number;
    ratePerHead?: number;
    rateBasis?: RateBasis;
    securityDeposit: number;
    status: RoomStatus;
    isActive?: boolean;
    address: string;
    latitude: number;
    longitude: number;
    photoUrl?: string | null;
    description: string;
    manualOccupants?: number;
    utilityAssignments?: { utilityId: string; isIncluded: boolean; extraFee: number }[];
  }): Room {
    const exists = this.state.rooms.some(
      (r) => r.roomNumber.toLowerCase() === input.roomNumber.trim().toLowerCase()
    );
    if (exists) {
      throw new Error(`Room number "${input.roomNumber}" already exists.`);
    }
    let resolvedDormitelleId: string | null = input.dormitelleId || null;
    let resolvedBuildingName: string | null = input.buildingName?.trim() || null;
    let linkedDorm: Dormitelle | undefined;
    if (resolvedDormitelleId) {
      const dorm = (this.state.dormitelles || []).find((d) => d.id === resolvedDormitelleId);
      if (!dorm) {
        throw new Error('Selected dormitory was not found.');
      }
      if (dorm.listingType === 'unit') {
        throw new Error('Rooms can only be added to a dormitory. Choose a Dormitory or edit the Standalone unit directly.');
      }
      linkedDorm = dorm;
      resolvedBuildingName = dorm.name;
    } else if (resolvedBuildingName) {
      const matchedDorm = (this.state.dormitelles || []).find(
        (d) => d.name.trim().toLowerCase() === resolvedBuildingName!.toLowerCase()
      );
      if (matchedDorm) {
        if (matchedDorm.listingType === 'unit') {
          throw new Error('Rooms can only be added to a dormitory.');
        }
        linkedDorm = matchedDorm;
        resolvedDormitelleId = matchedDorm.id;
        resolvedBuildingName = matchedDorm.name;
      }
    }

    const ratePerHead = input.ratePerHead && input.ratePerHead > 0 ? input.ratePerHead : input.monthlyRate;
    const room: Room = {
      id: crypto.randomUUID(),
      roomNumber: input.roomNumber.trim(),
      title: input.title.trim(),
      dormitelleId: resolvedDormitelleId,
      listingType: 'dormitory',
      isUnitRoom: false,
      buildingName: resolvedBuildingName,
      propertyCategory: input.propertyCategory,
      floor: input.floor,
      roomType: input.roomType,
      capacity: input.capacity,
      monthlyRate: input.monthlyRate,
      ratePerHead,
      rateBasis: input.rateBasis || 'per_room',
      securityDeposit: input.securityDeposit,
      status: input.status,
      isActive: input.isActive ?? input.status === 'operational',
      address: input.address.trim() || linkedDorm?.address || '',
      latitude: input.latitude ?? linkedDorm?.latitude ?? getDefaultMapCoordinates().latitude,
      longitude: input.longitude ?? linkedDorm?.longitude ?? getDefaultMapCoordinates().longitude,
      photoUrl: input.photoUrl?.trim() || linkedDorm?.photoUrl?.trim() || '',
      description: input.description.trim(),
      manualOccupants: Math.max(0, Math.min(input.capacity, input.manualOccupants || 0)),
      createdAt: new Date().toISOString(),
    };
    this.state.rooms.unshift(room);

    if (input.utilityAssignments?.length) {
      for (const ua of input.utilityAssignments) {
        if (!ua.isIncluded && ua.extraFee <= 0) {
          throw new Error('Non-included utilities require an extra monthly fee greater than ₱0.');
        }
        this.state.roomUtilities.push({
          roomId: room.id,
          utilityId: ua.utilityId,
          isIncluded: ua.isIncluded,
          extraFee: ua.isIncluded ? 0 : ua.extraFee,
        });
      }
    }
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'created', roomId: room.id, ts: Date.now() });
    return this.getRoomById(room.id)!;
  }

  updateRoom(
    id: string,
    patch: Partial<{
      roomNumber: string;
      title: string;
      dormitelleId: string | null;
      buildingName: string | null;
      propertyCategory: PropertyCategory;
      floor: number;
      roomType: RoomType;
      capacity: number;
      monthlyRate: number;
      ratePerHead: number;
      rateBasis: RateBasis;
      securityDeposit: number;
      status: RoomStatus;
      isActive: boolean;
      address: string;
      latitude: number;
      longitude: number;
      photoUrl: string | null;
      description: string;
      manualOccupants: number;
      utilityAssignments: { utilityId: string; isIncluded: boolean; extraFee: number }[];
    }>,
    actorId?: string
  ): Room {
    const room = this.state.rooms.find((r) => r.id === id);
    if (!room) throw new Error('Room not found.');

    if (patch.roomNumber && patch.roomNumber.trim().toLowerCase() !== room.roomNumber.toLowerCase()) {
      const dup = this.state.rooms.some(
        (r) => r.id !== id && r.roomNumber.toLowerCase() === patch.roomNumber!.trim().toLowerCase()
      );
      if (dup) throw new Error(`Room number "${patch.roomNumber}" is already taken.`);
    }

    const activeCount = this.state.leases.filter(
      (l) => l.roomId === id && l.status === 'active'
    ).length;
    const totalOccupied = activeCount + (patch.manualOccupants ?? (room.manualOccupants || 0));
    if ((patch.status === 'closed' || patch.isActive === false) && totalOccupied > 0) {
      throw new Error('Move boarders out before closing or archiving this room.');
    }

    const nextCapacity = patch.capacity ?? room.capacity;
    const nextManual = patch.manualOccupants ?? (room.manualOccupants || 0);

    if (nextCapacity < activeCount) {
      throw new Error(`Capacity cannot be lower than current active boarders (${activeCount}).`);
    }
    if (nextManual < 0 || activeCount + nextManual > nextCapacity) {
      throw new Error(`Occupied beds (${activeCount + nextManual}) cannot exceed room capacity (${nextCapacity}).`);
    }

    const prevRate = room.ratePerHead ?? room.monthlyRate;
    const { utilityAssignments, ...roomFields } = patch;
    let nextDormitelleId = room.dormitelleId ?? null;
    let nextBuildingName = room.buildingName ?? null;
    if (roomFields.dormitelleId !== undefined) {
      if (roomFields.dormitelleId) {
        const dorm = (this.state.dormitelles || []).find((d) => d.id === roomFields.dormitelleId);
        if (!dorm) throw new Error('Selected dormitory was not found.');
        if (dorm.listingType === 'unit' && !room.isUnitRoom) {
          throw new Error('Rooms can only be placed inside a dormitory.');
        }
        nextDormitelleId = dorm.id;
        nextBuildingName = dorm.name;
      } else {
        nextDormitelleId = null;
        nextBuildingName =
          roomFields.buildingName !== undefined ? roomFields.buildingName?.trim() || null : null;
      }
    } else if (roomFields.buildingName !== undefined) {
      nextBuildingName = roomFields.buildingName?.trim() || null;
    }

    const nextMonthlyRate = roomFields.monthlyRate ?? roomFields.ratePerHead ?? room.monthlyRate;
    const nextRatePerHead = roomFields.ratePerHead ?? roomFields.monthlyRate ?? room.ratePerHead ?? nextMonthlyRate;
    const nextStatus = roomFields.status ?? room.status;
    const nextIsActive = roomFields.isActive ?? (nextStatus === 'operational');

    Object.assign(room, {
      ...roomFields,
      monthlyRate: nextMonthlyRate,
      ratePerHead: nextRatePerHead,
      isActive: nextIsActive,
      roomNumber: roomFields.roomNumber !== undefined ? roomFields.roomNumber.trim() : room.roomNumber,
      title: roomFields.title !== undefined ? roomFields.title.trim() : room.title,
      dormitelleId: nextDormitelleId,
      buildingName: nextBuildingName,
      address: roomFields.address !== undefined ? roomFields.address.trim() : room.address,
      description: roomFields.description !== undefined ? roomFields.description.trim() : room.description,
      photoUrl: roomFields.photoUrl !== undefined ? (roomFields.photoUrl?.trim() || '') : room.photoUrl,
    });

    if (room.isUnitRoom && room.dormitelleId) {
      const parentUnit = (this.state.dormitelles || []).find((d) => d.id === room.dormitelleId);
      if (parentUnit) {
        parentUnit.name = room.title;
        parentUnit.defaultMonthlyRate = nextMonthlyRate;
        parentUnit.defaultCapacity = nextCapacity;
        parentUnit.defaultSecurityDeposit = room.securityDeposit;
        parentUnit.address = room.address;
        if (room.photoUrl) parentUnit.photoUrl = room.photoUrl;
        parentUnit.description = room.description;
      }
    }

    if (toCents(nextRatePerHead) !== toCents(prevRate)) {
      this.addAuditLog({
        actorId: actorId || 'system',
        action: 'room_rate_updated',
        entityType: 'room',
        entityId: room.id,
        summary: `Updated Room ${room.roomNumber} rate from ${formatPhp(prevRate)} to ${formatPhp(nextRatePerHead)} (existing past bills preserved via rate_snapshot).`,
      });
    }

    if (utilityAssignments !== undefined) {
      this.state.roomUtilities = this.state.roomUtilities.filter((ru) => ru.roomId !== id);
      for (const ua of utilityAssignments) {
        if (!ua.isIncluded && ua.extraFee <= 0) {
          throw new Error('Non-included utilities require an extra monthly fee greater than ₱0.');
        }
        this.state.roomUtilities.push({
          roomId: id,
          utilityId: ua.utilityId,
          isIncluded: ua.isIncluded,
          extraFee: ua.isIncluded ? 0 : ua.extraFee,
        });
      }
    }

    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'updated', roomId: id, ts: Date.now() });
    return this.getRoomById(id)!;
  }

  deleteRoom(id: string): void {
    const hasLeases = this.state.leases.some((l) => l.roomId === id);
    if (hasLeases) {
      throw new Error('This room has existing stay records and cannot be deleted. Set its status to closed instead.');
    }
    const hasTickets = this.state.tickets.some((t) => t.roomId === id);
    if (hasTickets) {
      throw new Error('This room has maintenance history and cannot be deleted.');
    }
    this.state.rooms = this.state.rooms.filter((r) => r.id !== id);
    this.state.roomUtilities = this.state.roomUtilities.filter((ru) => ru.roomId !== id);
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'deleted', roomId: id, ts: Date.now() });
  }

  // ---- Utilities & Junction ----
  listUtilities(): Utility[] {
    return [...this.state.utilities];
  }

  createUtility(name: string, description?: string): Utility {
    if (this.state.utilities.some((u) => u.name.toLowerCase() === name.trim().toLowerCase())) {
      throw new Error(`Utility "${name}" already exists.`);
    }
    const utility: Utility = {
      id: crypto.randomUUID(),
      name: name.trim(),
      description: description?.trim() || null,
      createdAt: new Date().toISOString(),
    };
    this.state.utilities.push(utility);
    this.persist();
    return utility;
  }

  updateUtility(id: string, patch: { name?: string; description?: string | null }): Utility {
    const utility = this.state.utilities.find((u) => u.id === id);
    if (!utility) throw new Error('Utility not found.');
    if (patch.name !== undefined) {
      const nextName = patch.name.trim();
      const dup = this.state.utilities.some(
        (u) => u.id !== id && u.name.toLowerCase() === nextName.toLowerCase()
      );
      if (dup) throw new Error(`Utility "${nextName}" already exists.`);
      utility.name = nextName;
    }
    if (patch.description !== undefined) {
      utility.description = patch.description?.trim() || null;
    }
    this.persist();
    return utility;
  }

  deleteUtility(id: string): void {
    const inUse = this.state.roomUtilities.some((ru) => ru.utilityId === id);
    if (inUse) {
      throw new Error('This utility is assigned to one or more rooms. Remove room assignments first.');
    }
    this.state.utilities = this.state.utilities.filter((u) => u.id !== id);
    this.persist();
  }

  setRoomUtility(roomId: string, utilityId: string, isIncluded: boolean, extraFee: number): RoomUtilityLink {
    if (!isIncluded && extraFee <= 0) {
      throw new Error('Extra fee must be greater than 0 when utility is not included in rent.');
    }
    const existing = this.state.roomUtilities.find(
      (ru) => ru.roomId === roomId && ru.utilityId === utilityId
    );
    if (existing) {
      existing.isIncluded = isIncluded;
      existing.extraFee = isIncluded ? 0 : extraFee;
      this.persist();
      broadcastPublicUpdate('rooms_updated', { action: 'utility_updated', roomId, ts: Date.now() });
      return existing;
    }
    const link: RoomUtilityLink = {
      roomId,
      utilityId,
      isIncluded,
      extraFee: isIncluded ? 0 : extraFee,
    };
    this.state.roomUtilities.push(link);
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'utility_updated', roomId, ts: Date.now() });
    return link;
  }

  setRoomUtilityByName(
    roomId: string,
    utilityName: string,
    isIncluded: boolean,
    extraFee: number
  ): { utility: Utility; link: RoomUtilityLink } {
    const room = this.state.rooms.find((r) => r.id === roomId);
    if (!room) throw new Error('Room not found.');
    const cleaned = utilityName.trim();
    if (cleaned.length < 2) {
      throw new Error('Please type what is included (at least 2 characters).');
    }
    if (!isIncluded && extraFee <= 0) {
      throw new Error('Extra fee must be greater than 0 when not included in rent.');
    }

    let utility = this.state.utilities.find(
      (u) => u.name.trim().toLowerCase() === cleaned.toLowerCase()
    );
    if (!utility) {
      utility = {
        id: crypto.randomUUID(),
        name: cleaned,
        description: null,
        createdAt: new Date().toISOString(),
      };
      this.state.utilities.push(utility);
    }

    const link = this.setRoomUtility(roomId, utility.id, isIncluded, extraFee);
    return {
      utility,
      link: { ...link, utilityName: utility.name },
    };
  }

  removeRoomUtility(roomId: string, utilityId: string): void {
    this.state.roomUtilities = this.state.roomUtilities.filter(
      (ru) => !(ru.roomId === roomId && ru.utilityId === utilityId)
    );
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'utility_updated', roomId, ts: Date.now() });
  }

  // ---- Tenants & Leases ----
  listTenants(): TenantWithDetails[] {
    const today = todayISODate();
    const allLeases = this.listLeases();
    const activePaymentIds = this.getActivePaymentIdSet();
    return this.state.tenants.flatMap((tenant) => {
      const profile = this.state.profiles.find((p) => p.id === tenant.profileId);
      if (!profile) return [];
      const leases = allLeases.filter((l) => l.tenantId === tenant.id);
      const leaseIds = new Set(leases.map((l) => l.id));
      const activeLease = leases.find((l) => l.status === 'active') || null;
      const outstandingBalance = fromCents(
        leases.reduce((sum, l) => sum + toCents(l.outstandingBalance || 0), 0)
      );
      const creditBalance = fromCents(this.getTenantCreditBalanceCents(tenant.id));
      const tenantCreditLedger = this.listTenantCreditLedger(tenant.id);
      let unpaidBillsCount = 0;
      let overdueBillsCount = 0;
      for (const inv of this.state.invoices) {
        if (inv.status !== 'issued' || !leaseIds.has(inv.leaseId)) continue;
        const paidCents = this.getInvoicePaidCents(inv.id, activePaymentIds);
        const balCents = toCents(inv.amountDue) - paidCents;
        if (balCents > 0) {
          unpaidBillsCount++;
          if (today > inv.dueDate) overdueBillsCount++;
        }
      }
      const accountStatus: TenantWithDetails['accountStatus'] = activeLease
        ? 'Active'
        : leases.some((l) => l.status === 'ended')
        ? 'Moved out'
        : 'Registered';
      return {
        tenant,
        profile,
        activeLease,
        leases,
        outstandingBalance,
        creditBalance,
        tenantCreditLedger,
        unpaidBillsCount,
        overdueBillsCount,
        accountStatus,
      };
    });
  }

  moveOutTenantAsAdmin(tenantId: string, adminId: string, moveOutDateInput?: string): { lease: Lease } {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Tenant record not found.');
    const activeLease = this.state.leases.find(
      (l) => l.tenantId === tenantId && l.status === 'active'
    );
    if (!activeLease) {
      throw new Error('This tenant does not have an active room stay.');
    }
    const moveOutDate = moveOutDateInput && /^\d{4}-\d{2}-\d{2}$/.test(moveOutDateInput)
      ? moveOutDateInput
      : todayISODate();
    const safeEndDate = moveOutDate > activeLease.startDate ? moveOutDate : addDaysISO(activeLease.startDate, 1);

    activeLease.status = 'ended';
    activeLease.moveOutDate = moveOutDate;
    activeLease.endDate = safeEndDate;
    activeLease.updatedAt = new Date().toISOString();
    activeLease.updatedBy = adminId;
    this.syncOccupancyForLease(activeLease);

    // Close any pending move-out request for this lease
    for (const reqItem of this.state.moveOutRequests || []) {
      if (reqItem.leaseId === activeLease.id && reqItem.status === 'pending') {
        reqItem.status = 'confirmed';
        reqItem.reviewedAt = new Date().toISOString();
        reqItem.adminNotes = reqItem.adminNotes || 'Confirmed move-out';
      }
    }

    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'tenant_moved_out', roomId: activeLease.roomId, ts: Date.now() });
    return { lease: this.listLeases().find((l) => l.id === activeLease.id)! };
  }

  createTenantAsAdmin(input: {
    firstName?: string;
    lastName?: string;
    fullName?: string;
    email?: string;
    phone?: string;
    schoolOrWorkplace?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    password?: string;
    roomId?: string;
    moveInDate?: string;
    monthlyRent?: number;
  }): TenantWithDetails {
    const cleanFirst = (input.firstName || '').trim();
    const cleanLast = (input.lastName || '').trim();
    const combinedName = (
      cleanFirst && cleanLast ? `${cleanFirst} ${cleanLast}` : input.fullName || `${cleanFirst} ${cleanLast}`
    ).trim();
    if (!combinedName || !FULL_NAME_REGEX.test(combinedName)) {
      throw new Error('First name and last name must use letters only.');
    }
    const split = this.splitFullName(combinedName);
    const finalFirst = cleanFirst || split.firstName;
    const finalLast = cleanLast || split.lastName;
    if (!finalFirst || !finalLast) {
      throw new Error('Both first name and last name are required.');
    }
    if (input.phone && input.phone.trim() && !PH_MOBILE_REGEX.test(input.phone.trim())) {
      throw new Error('Mobile number must be 11 digits starting with 09.');
    }

    const normalized = (input.email || '').trim().toLowerCase();
    if (normalized && this.isEmailReservedForAdmin(normalized)) {
      throw new Error('Cannot use the owner/admin email for a tenant record.');
    }
    const hasInitialPassword = Boolean(input.password && input.password.length >= 8);
    if (input.password && input.password.length > 0) {
      const pwErr = validatePasswordStrength(input.password);
      if (pwErr) throw new Error(pwErr);
    }

    let profile = normalized ? this.getProfileByEmail(normalized) : undefined;
    if (profile) {
      if (profile.role === 'admin') {
        throw new Error('Cannot use the owner/admin email for a tenant record.');
      }
      if (this.getTenantByProfileId(profile.id)) {
        throw new Error('A tenant with this email already exists.');
      }
      profile.firstName = finalFirst;
      profile.lastName = finalLast;
      profile.fullName = combinedName;
      if (input.phone !== undefined) profile.phone = input.phone.trim() || null;
      profile.isManualPendingClaim = false;
      profile.preRegCode = null;
    } else {
      const pendingClaim = !(normalized && hasInitialPassword);
      profile = {
        id: crypto.randomUUID(),
        firstName: finalFirst,
        lastName: finalLast,
        fullName: combinedName,
        email: normalized,
        phone: input.phone?.trim() || null,
        role: 'user',
        isActive: true,
        isManualPendingClaim: pendingClaim,
        preRegCode: pendingClaim ? this.generateUniquePreRegCode() : null,
        createdAt: new Date().toISOString(),
      };
      this.state.profiles.push(profile);
      if (normalized && hasInitialPassword && input.password) {
        this.state.passwordHashes[profile.id] = hashPassword(input.password);
      }
    }

    const tenant: Tenant = {
      id: crypto.randomUUID(),
      profileId: profile.id,
      schoolOrWorkplace: input.schoolOrWorkplace?.trim() || null,
      emergencyContactName: (input.emergencyContactName || '').trim(),
      emergencyContactPhone: (input.emergencyContactPhone || '').trim(),
      createdAt: new Date().toISOString(),
    };
    this.state.tenants.unshift(tenant);

    if (input.roomId) {
      const room = this.state.rooms.find((r) => r.id === input.roomId);
      if (!room) {
        this.state.tenants = this.state.tenants.filter((t) => t.id !== tenant.id);
        this.state.profiles = this.state.profiles.filter((p) => p.id !== profile!.id);
        throw new Error('Selected room was not found.');
      }
      const moveIn =
        input.moveInDate && /^\d{4}-\d{2}-\d{2}$/.test(input.moveInDate)
          ? input.moveInDate
          : todayISODate();
      const endDate = addDaysISO(moveIn, 180);
      const rent =
        input.monthlyRent && input.monthlyRent > 0 ? input.monthlyRent : room.monthlyRate;
      try {
        this.createLease({
          tenantId: tenant.id,
          roomId: room.id,
          startDate: moveIn,
          endDate,
          monthlyRent: rent,
          securityDeposit: room.securityDeposit,
          status: 'active',
        });
      } catch (err) {
        this.state.tenants = this.state.tenants.filter((t) => t.id !== tenant.id);
        this.state.profiles = this.state.profiles.filter((p) => p.id !== profile!.id);
        throw err;
      }
    }

    this.persist();
    return this.listTenants().find((t) => t.tenant.id === tenant.id)!;
  }

  updateTenantAsAdmin(
    tenantId: string,
    patch: {
      firstName?: string;
      lastName?: string;
      fullName?: string;
      email?: string;
      phone?: string | null;
      schoolOrWorkplace?: string | null;
      emergencyContactName?: string;
      emergencyContactPhone?: string;
    }
  ): TenantWithDetails {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Tenant record not found.');
    const profile = this.state.profiles.find((p) => p.id === tenant.profileId);
    if (!profile) throw new Error('Tenant profile not found.');

    if (patch.email !== undefined) {
      const normalized = patch.email.trim().toLowerCase();
      if (normalized) {
        if (this.isEmailReservedForAdmin(normalized)) {
          throw new Error('Cannot use the owner/admin email for a tenant record.');
        }
        const collision = this.state.profiles.find(
          (p) => p.id !== profile.id && (p.email || '').toLowerCase() === normalized
        );
        if (collision) throw new Error('Another account is already using this email.');
      }
      profile.email = normalized;
    }
    if (patch.firstName !== undefined || patch.lastName !== undefined || patch.fullName !== undefined) {
      const nextFirst = (patch.firstName ?? profile.firstName ?? '').trim();
      const nextLast = (patch.lastName ?? profile.lastName ?? '').trim();
      const nextFull = (
        nextFirst && nextLast ? `${nextFirst} ${nextLast}` : patch.fullName || profile.fullName
      ).trim();
      const split = this.splitFullName(nextFull);
      profile.firstName = nextFirst || split.firstName;
      profile.lastName = nextLast || split.lastName;
      profile.fullName = nextFull;
    }
    if (patch.phone !== undefined) profile.phone = patch.phone?.trim() || null;

    if (patch.schoolOrWorkplace !== undefined) {
      tenant.schoolOrWorkplace = patch.schoolOrWorkplace?.trim() || null;
    }
    if (patch.emergencyContactName !== undefined) {
      tenant.emergencyContactName = patch.emergencyContactName.trim();
    }
    if (patch.emergencyContactPhone !== undefined) {
      tenant.emergencyContactPhone = patch.emergencyContactPhone.trim();
    }
    this.persist();
    return this.listTenants().find((t) => t.tenant.id === tenantId)!;
  }

  setTenantAccountActive(tenantId: string, isActive: boolean): TenantWithDetails {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    const profile = this.state.profiles.find((p) => p.id === tenant.profileId);
    if (!profile || profile.role !== 'user') throw new Error('Boarder profile not found.');
    profile.isActive = isActive;
    if (!isActive) {
      if (!this.state.tokenVersions) this.state.tokenVersions = {};
      this.state.tokenVersions[profile.id] = (this.state.tokenVersions[profile.id] ?? 0) + 1;
    }
    this.persist();
    return this.listTenants().find((t) => t.tenant.id === tenantId)!;
  }

  resetTenantPasswordAsAdmin(tenantId: string, newPassword: string): void {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    const profile = this.state.profiles.find((p) => p.id === tenant.profileId);
    if (!profile || profile.role !== 'user') throw new Error('Boarder profile not found.');
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new Error(pwErr);
    this.state.passwordHashes[profile.id] = hashPassword(newPassword);
    if (!this.state.tokenVersions) this.state.tokenVersions = {};
    this.state.tokenVersions[profile.id] = (this.state.tokenVersions[profile.id] ?? 0) + 1;
    this.persist();
  }

  regenerateTenantPreRegCode(tenantId: string): TenantWithDetails {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    const profile = this.state.profiles.find((p) => p.id === tenant.profileId);
    if (!profile || profile.role !== 'user') throw new Error('Boarder profile not found.');
    if (!profile.isManualPendingClaim) {
      throw new Error('This boarder has already claimed and activated their account.');
    }
    profile.preRegCode = this.generateUniquePreRegCode();
    this.persist();
    return this.listTenants().find((t) => t.tenant.id === tenantId)!;
  }

  deleteTenantAsAdmin(tenantId: string): void {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    if (this.state.leases.some((l) => l.tenantId === tenantId)) {
      throw new Error('Boarder has existing lease history and cannot be removed. Deactivate their account instead.');
    }
    if (this.state.tickets.some((t) => t.tenantId === tenantId)) {
      throw new Error('Boarder has repair ticket history and cannot be removed. Deactivate their account instead.');
    }
    this.state.tenants = this.state.tenants.filter((t) => t.id !== tenantId);
    this.state.profiles = this.state.profiles.filter(
      (p) => !(p.id === tenant.profileId && p.role === 'user')
    );
    delete this.state.passwordHashes[tenant.profileId];
    this.persist();
  }

  private getRoomExtraFees(roomId: string): number {
    return this.state.roomUtilities
      .filter((ru) => ru.roomId === roomId && !ru.isIncluded)
      .reduce((sum, ru) => sum + ru.extraFee, 0);
  }

  runAuto30DayBillingSweep(): { createdCount: number; notifications: AdminNotification[] } {
    const today = todayISODate();
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p]));
    const tenantMap = new Map(this.state.tenants.map((t) => [t.id, t]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));

    let createdCount = 0;
    const createdNotifications: AdminNotification[] = [];

    for (const lease of this.state.leases) {
      if (lease.status !== 'active') continue;
      const daysLived = diffDaysISO(lease.startDate, today);
      if (daysLived < 30) continue;

      const completedCycles = Math.floor(daysLived / 30);
      const extraFees = this.getRoomExtraFees(lease.roomId);
      const cycleAmount = lease.monthlyRent + extraFees;
      const tenant = tenantMap.get(lease.tenantId);
      const profile = tenant ? profileMap.get(tenant.profileId) : undefined;
      const room = roomMap.get(lease.roomId);
      const tenantName = profile?.fullName || 'Boarder';
      const roomNumber = room?.roomNumber || 'Room';

      for (let cycle = 1; cycle <= completedCycles; cycle++) {
        const cycleDate = addDaysISO(lease.startDate, cycle * 30);
        if (cycleDate > today || cycleDate > lease.endDate) break;
        if (lease.autoBilledSkipBefore && cycleDate < lease.autoBilledSkipBefore) {
          continue;
        }

        const alreadyBilled = this.state.invoices.some(
          (inv) => inv.leaseId === lease.id && inv.cycleNumber === cycle
        );
        if (alreadyBilled) continue;

        const ym = cycleDate.slice(0, 7);
        const seqStr = String(this.state.invoiceSeq++).padStart(5, '0');
        const invoiceNumber = `BILL-${ym.replace('-', '')}-${seqStr}`;
        const invoiceId = crypto.randomUUID();

        this.state.invoices.unshift({
          id: invoiceId,
          invoiceNumber,
          leaseId: lease.id,
          billingMonth: `${ym}-01`,
          dueDate: cycleDate,
          amountDue: cycleAmount,
          rentAmount: lease.monthlyRent,
          waterAmount: 0,
          electricityAmount: extraFees,
          otherAmount: 0,
          status: 'issued',
          notes: `Auto 30-day stay billing · Cycle #${cycle} (${cycle * 30} days)${
            extraFees > 0 ? ` · Base ${formatPhp(lease.monthlyRent)} + Extras ${formatPhp(extraFees)}` : ''
          }`,
          cycleNumber: cycle,
          createdAt: new Date().toISOString(),
        });
        createdCount++;

        const activePaymentIds = this.getActivePaymentIdSet();
        const totalLeaseDue = fromCents(
          this.state.invoices
            .filter((i) => i.leaseId === lease.id && i.status === 'issued')
            .reduce((sum, i) => {
              const paidCents = this.getInvoicePaidCents(i.id, activePaymentIds);
              return sum + Math.max(0, toCents(i.amountDue) - paidCents);
            }, 0)
        );

        const notif: AdminNotification = {
          id: crypto.randomUUID(),
          type: 'payment',
          title: `30-Day Stay Complete · ${tenantName} (${roomNumber})`,
          body: `Reached Day ${cycle * 30} of living in ${roomNumber}. Auto-added ${formatPhp(
            cycleAmount
          )} bill (${invoiceNumber}); total payment balance is now ${formatPhp(totalLeaseDue)}.`,
          referenceId: invoiceId,
          isRead: false,
          createdAt: new Date().toISOString(),
        };
        this.state.notifications.unshift(notif);
        createdNotifications.push(notif);
      }
    }

    if (createdCount > 0) {
      this.persist();
      for (const notif of createdNotifications) {
        broadcastNotification('notification', notif);
      }
    }

    return { createdCount, notifications: createdNotifications };
  }

  listLeases(tenantIdFilter?: string): Lease[] {
    const today = todayISODate();
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p]));
    const tenantMap = new Map(this.state.tenants.map((t) => [t.id, t]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    const dormMap = new Map((this.state.dormitelles || []).map((d) => [d.id, d]));

    return this.state.leases
      .filter((l) => !tenantIdFilter || l.tenantId === tenantIdFilter)
      .map((l) => {
        const tenant = tenantMap.get(l.tenantId);
        const profile = tenant ? profileMap.get(tenant.profileId) : undefined;
        const room = roomMap.get(l.roomId);
        const dorm = room?.dormitelleId ? dormMap.get(room.dormitelleId) : undefined;
        const extraFees = this.getRoomExtraFees(l.roomId);
        const cycleAmount = l.monthlyRent + extraFees;

        const rawDiff = diffDaysISO(l.startDate, today);
        const daysLived = rawDiff > 0 ? rawDiff : 0;
        const completedCycles = today >= l.startDate ? Math.floor(daysLived / 30) : 0;
        const cycleDay =
          today < l.startDate
            ? 0
            : daysLived === 0
            ? 0
            : daysLived % 30 || 30;
        const nextDueDate = addDaysISO(l.startDate, (completedCycles + 1) * 30);
        const daysUntilNextCycle = Math.max(0, diffDaysISO(today, nextDueDate));

        const activePaymentIds = this.getActivePaymentIdSet();
        const leaseInvoices = this.state.invoices.filter(
          (inv) => inv.leaseId === l.id && inv.status === 'issued'
        );
        const totalBilledCents = leaseInvoices.reduce((s, inv) => s + toCents(inv.amountDue), 0);
        const totalPaidCents = leaseInvoices.reduce(
          (s, inv) => s + this.getInvoicePaidCents(inv.id, activePaymentIds),
          0
        );
        const outstandingBalanceCents = leaseInvoices.reduce((s, inv) => {
          const paidCents = this.getInvoicePaidCents(inv.id, activePaymentIds);
          return s + Math.max(0, toCents(inv.amountDue) - paidCents);
        }, 0);
        const totalBilled = fromCents(totalBilledCents);
        const totalPaid = fromCents(totalPaidCents);
        const outstandingBalance = fromCents(outstandingBalanceCents);

        return {
          ...l,
          tenantName: profile?.fullName || 'Tenant',
          tenantEmail: profile?.email || '',
          roomNumber: room?.roomNumber || 'Room',
          roomTitle: room?.title || '',
          propertyCategory: room?.propertyCategory,
          roomType: room?.roomType,
          buildingName: dorm ? dorm.name : room?.buildingName || null,
          roomAddress: room?.address || dorm?.address || null,
          rateBasis: room?.rateBasis,
          daysLived,
          cycleDay,
          completedCycles,
          nextDueDate,
          daysUntilNextCycle,
          cycleAmount,
          totalBilled,
          totalPaid,
          outstandingBalance,
        };
      });
  }

  createLease(input: {
    tenantId: string;
    roomId: string;
    startDate: string;
    endDate: string;
    monthlyRent: number;
    securityDeposit: number;
    status: LeaseStatus;
    updatedBy?: string;
  }): Lease {
    if (input.endDate <= input.startDate) {
      throw new Error('Lease end date must be after the start date.');
    }
    const tenant = this.state.tenants.find((t) => t.id === input.tenantId);
    if (!tenant) throw new Error('Tenant record not found.');
    const room = this.state.rooms.find((r) => r.id === input.roomId);
    if (!room) throw new Error('Room record not found.');

    if (input.status === 'pending' || input.status === 'active') {
      const openLease = this.state.leases.find(
        (l) => l.tenantId === input.tenantId && (l.status === 'pending' || l.status === 'active')
      );
      if (openLease) {
        throw new Error('This tenant already holds an open (pending or active) stay.');
      }
    }

    if (input.status === 'active') {
      if (room.status !== 'operational') {
        throw new Error(`Room ${room.roomNumber} is not available (status: ${room.status}).`);
      }
      const activeCount =
        this.state.leases.filter((l) => l.roomId === room.id && l.status === 'active').length +
        (room.manualOccupants || 0);
      if (activeCount >= room.capacity) {
        throw new Error(`Room ${room.roomNumber} is already at full capacity (${activeCount} of ${room.capacity}).`);
      }
    }

    const now = new Date().toISOString();
    const { updatedBy, ...rest } = input;
    const lease: Lease = {
      id: crypto.randomUUID(),
      ...rest,
      moveOutDate: null,
      createdAt: now,
      updatedAt: now,
      updatedBy: updatedBy || undefined,
    };
    this.state.leases.unshift(lease);
    this.syncOccupancyForLease(lease);
    this.persist();
    this.runAuto30DayBillingSweep();
    broadcastPublicUpdate('rooms_updated', { action: 'lease_created', roomId: input.roomId, ts: Date.now() });
    return this.listLeases().find((l) => l.id === lease.id)!;
  }

  updateLeaseStatus(id: string, status: LeaseStatus): Lease {
    return this.updateLeaseAsAdmin(id, { status });
  }

  updateLeaseAsAdmin(
    id: string,
    patch: Partial<{
      roomId: string;
      startDate: string;
      endDate: string;
      monthlyRent: number;
      securityDeposit: number;
      status: LeaseStatus;
    }>
  ): Lease {
    const lease = this.state.leases.find((l) => l.id === id);
    if (!lease) throw new Error('Lease not found.');

    const nextRoomId = patch.roomId ?? lease.roomId;
    const nextStart = patch.startDate ?? lease.startDate;
    const nextEnd = patch.endDate ?? lease.endDate;
    const nextStatus = patch.status ?? lease.status;

    if (nextEnd <= nextStart) {
      throw new Error('Lease end date must be after the start date.');
    }

    if (nextStatus === 'pending' || nextStatus === 'active') {
      const otherOpen = this.state.leases.find(
        (l) => l.id !== id && l.tenantId === lease.tenantId && (l.status === 'pending' || l.status === 'active')
      );
      if (otherOpen) {
        throw new Error('This boarder already holds another pending or active lease.');
      }
    }

    if (nextStatus === 'active') {
      const room = this.state.rooms.find((r) => r.id === nextRoomId);
      if (!room || room.status !== 'operational') {
        throw new Error(`Room is not operational (status: ${room?.status || 'unknown'}).`);
      }
      const activeCount =
        this.state.leases.filter((l) => l.roomId === nextRoomId && l.status === 'active' && l.id !== id)
          .length + (room.manualOccupants || 0);
      if (activeCount >= room.capacity) {
        throw new Error(`Room ${room.roomNumber} is already at full capacity (${activeCount} of ${room.capacity}).`);
      }
    }

    if (patch.startDate !== undefined && patch.startDate !== lease.startDate) {
      delete lease.autoBilledSkipBefore;
    }

    lease.roomId = nextRoomId;
    lease.startDate = nextStart;
    lease.endDate = nextEnd;
    lease.status = nextStatus;
    if (nextStatus === 'ended' && !lease.moveOutDate) {
      lease.moveOutDate = nextEnd;
    }
    if (patch.monthlyRent !== undefined) lease.monthlyRent = patch.monthlyRent;
    if (patch.securityDeposit !== undefined) lease.securityDeposit = patch.securityDeposit;
    this.syncOccupancyForLease(lease);
    this.persist();
    this.runAuto30DayBillingSweep();
    broadcastPublicUpdate('rooms_updated', { action: 'lease_updated', roomId: nextRoomId, ts: Date.now() });
    return this.listLeases().find((l) => l.id === id)!;
  }

  deleteLease(id: string): void {
    const lease = this.state.leases.find((l) => l.id === id);
    if (!lease) throw new Error('Lease not found.');
    if (lease.status === 'active' || lease.status === 'ended') {
      throw new Error('Active or historical ended leases cannot be deleted.');
    }
    if (this.state.invoices.some((i) => i.leaseId === id)) {
      throw new Error('This lease already has invoices and cannot be deleted.');
    }
    this.state.leases = this.state.leases.filter((l) => l.id !== id);
    this.persist();
    broadcastPublicUpdate('rooms_updated', { action: 'lease_deleted', roomId: lease.roomId, ts: Date.now() });
  }

  // ---- Move-Out Requests (Tenant requests to end dormitory stay -> Admin confirms) ----
  listMoveOutRequests(tenantIdFilter?: string): MoveOutRequest[] {
    const items = this.state.moveOutRequests || [];
    const tenants = this.listTenants();
    const tenantMap = new Map(tenants.map((t) => [t.tenant.id, t]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));

    return items
      .filter((m) => !tenantIdFilter || m.tenantId === tenantIdFilter)
      .map((m) => {
        const ten = tenantMap.get(m.tenantId);
        const room = roomMap.get(m.roomId);
        return {
          ...m,
          tenantName: ten?.profile.fullName || m.tenantName || 'Boarder',
          tenantEmail: ten?.profile.email || m.tenantEmail || '',
          roomNumber: room?.roomNumber || m.roomNumber || 'Room',
          roomTitle: room?.title || m.roomTitle || 'Dormitory Room',
        };
      });
  }

  createMoveOutRequest(input: {
    tenantId: string;
    leaseId: string;
    plannedMoveOutDate: string;
    reason: string;
  }): MoveOutRequest {
    const lease = this.state.leases.find((l) => l.id === input.leaseId);
    if (!lease || lease.tenantId !== input.tenantId) {
      throw new Error('Active room stay not found for your account.');
    }
    if (lease.status !== 'active') {
      throw new Error('Only active room stays can submit a move-out request.');
    }

    if (!this.state.moveOutRequests) this.state.moveOutRequests = [];
    const existingPending = this.state.moveOutRequests.find(
      (m) => m.leaseId === lease.id && m.status === 'pending'
    );
    if (existingPending) {
      throw new Error('You already have a pending move-out request awaiting owner confirmation.');
    }

    const tenant = this.listTenants().find((t) => t.tenant.id === input.tenantId);
    const room = this.state.rooms.find((r) => r.id === lease.roomId);

    const request: MoveOutRequest = {
      id: crypto.randomUUID(),
      leaseId: lease.id,
      tenantId: input.tenantId,
      roomId: lease.roomId,
      tenantName: tenant?.profile.fullName || 'Boarder',
      tenantEmail: tenant?.profile.email || '',
      roomNumber: room?.roomNumber || 'Room',
      roomTitle: room?.title || 'Dormitory Room',
      plannedMoveOutDate: input.plannedMoveOutDate,
      reason: input.reason.trim(),
      status: 'pending',
      adminNotes: null,
      requestedAt: new Date().toISOString(),
      reviewedAt: null,
    };

    this.state.moveOutRequests.unshift(request);

    const notif: AdminNotification = {
      id: crypto.randomUUID(),
      type: 'move_out',
      title: `Move-Out Request · ${request.roomNumber}`,
      body: `${request.tenantName} requested to end stay on ${request.plannedMoveOutDate}. Confirm to free bed slot.`,
      referenceId: request.id,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.state.notifications.unshift(notif);
    this.persist();
    broadcastNotification('notification', notif);

    return this.listMoveOutRequests().find((m) => m.id === request.id)!;
  }

  cancelMoveOutRequestAsTenant(id: string, tenantId: string): void {
    if (!this.state.moveOutRequests) this.state.moveOutRequests = [];
    const reqItem = this.state.moveOutRequests.find((m) => m.id === id);
    if (!reqItem) throw new Error('Move-out request not found.');
    if (reqItem.tenantId !== tenantId) throw new Error('Not authorized to cancel this move-out request.');
    if (reqItem.status !== 'pending') {
      throw new Error('Only pending move-out requests can be cancelled.');
    }
    reqItem.status = 'cancelled';
    reqItem.reviewedAt = new Date().toISOString();
    this.persist();
  }

  reviewMoveOutRequestAsAdmin(
    id: string,
    decision: 'confirmed' | 'declined',
    options?: { adminNotes?: string | null }
  ): { request: MoveOutRequest; lease?: Lease } {
    if (!this.state.moveOutRequests) this.state.moveOutRequests = [];
    const reqItem = this.state.moveOutRequests.find((m) => m.id === id);
    if (!reqItem) throw new Error('Move-out request not found.');
    if (reqItem.status !== 'pending') {
      throw new Error(`This move-out request was already ${reqItem.status}.`);
    }

    reqItem.status = decision;
    reqItem.adminNotes = options?.adminNotes?.trim() || null;
    reqItem.reviewedAt = new Date().toISOString();

    let updatedLease: Lease | undefined;
    if (decision === 'confirmed') {
      const lease = this.state.leases.find((l) => l.id === reqItem.leaseId);
      if (lease && lease.status !== 'ended') {
        const safeEndDate =
          reqItem.plannedMoveOutDate > lease.startDate
            ? reqItem.plannedMoveOutDate
            : addDaysISO(lease.startDate, 1);
        updatedLease = this.updateLeaseAsAdmin(lease.id, {
          status: 'ended',
          endDate: safeEndDate,
        });
      } else {
        this.persist();
      }
    } else {
      this.persist();
    }

    return {
      request: this.listMoveOutRequests().find((m) => m.id === id)!,
      lease: updatedLease,
    };
  }

  // ---- Derived Payment Helpers, Payment Settings & Audit Log ----
  private getActivePaymentIdSet(): Set<string> {
    return new Set(
      this.state.payments
        .filter((p) => p.status !== 'voided')
        .map((p) => p.id)
    );
  }

  private getInvoicePaidCents(
    invoiceId: string,
    activePaymentIds: Set<string> = this.getActivePaymentIdSet()
  ): number {
    const allocs = this.state.paymentAllocations || [];
    if (allocs.length > 0) {
      return allocs
        .filter((a) => a.billId === invoiceId && activePaymentIds.has(a.paymentId))
        .reduce((sum, a) => sum + toCents(a.amount), 0);
    }
    return this.state.payments
      .filter((p) => p.invoiceId === invoiceId && p.status !== 'voided')
      .reduce((sum, p) => sum + toCents(p.amount), 0);
  }

  private isReferenceNoInUse(referenceNo: string): boolean {
    const normalized = referenceNo.trim().toLowerCase();
    if (!normalized) return false;
    const inPayments = this.state.payments.some(
      (p) =>
        p.status !== 'voided' &&
        (p.referenceNo || '').trim().toLowerCase() === normalized
    );
    if (inPayments) return true;
    const inProofs = (this.state.paymentProofs || []).some(
      (pr) =>
        pr.status !== 'rejected' &&
        (pr.referenceNo || '').trim().toLowerCase() === normalized
    );
    return inProofs;
  }

  private addAuditLog(input: {
    actorId: string;
    action: AuditLogEntry['action'];
    entityType: AuditLogEntry['entityType'];
    entityId: string;
    summary: string;
  }): void {
    if (!this.state.auditLogs) this.state.auditLogs = [];
    const actor = this.getProfileById(input.actorId);
    this.state.auditLogs.unshift({
      id: crypto.randomUUID(),
      actorId: input.actorId,
      actorName: actor?.fullName || (input.actorId === 'system' ? 'System' : 'Admin'),
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      summary: input.summary,
      createdAt: new Date().toISOString(),
    });
    if (this.state.auditLogs.length > 500) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 500);
    }
  }

  listAuditLogs(): AuditLogEntry[] {
    return [...(this.state.auditLogs || [])];
  }

  private getTenantCreditBalanceCents(tenantId: string): number {
    const ledger = this.state.tenantCreditLedger || [];
    let sumCents = 0;
    for (const entry of ledger) {
      if (entry.tenantId !== tenantId || entry.reversed) continue;
      const cents = toCents(entry.amount);
      if (entry.type === 'added') sumCents += cents;
      else if (entry.type === 'applied' || entry.type === 'refunded') sumCents -= cents;
    }
    return Math.max(0, sumCents);
  }

  private getTenantCreditSignedCents(tenantId: string): number {
    const ledger = this.state.tenantCreditLedger || [];
    let sumCents = 0;
    for (const entry of ledger) {
      if (entry.tenantId !== tenantId || entry.reversed) continue;
      const cents = toCents(entry.amount);
      if (entry.type === 'added') sumCents += cents;
      else if (entry.type === 'applied' || entry.type === 'refunded') sumCents -= cents;
    }
    return sumCents;
  }

  private syncTenantCreditsMap(tenantId?: string): void {
    if (!this.state.tenantCredits) this.state.tenantCredits = {};
    if (tenantId) {
      this.state.tenantCredits[tenantId] = this.getTenantCreditBalanceCents(tenantId);
      return;
    }
    const ids = new Set<string>([
      ...Object.keys(this.state.tenantCredits),
      ...(this.state.tenantCreditLedger || []).map((e) => e.tenantId),
    ]);
    for (const id of ids) {
      this.state.tenantCredits[id] = this.getTenantCreditBalanceCents(id);
    }
  }

  private appendCreditEntry(input: {
    tenantId: string;
    paymentId?: string | null;
    amount: number;
    type: TenantCreditEntryType;
    billId?: string | null;
    invoiceNumber?: string | null;
    actorId?: string | null;
    notes?: string | null;
    createdAt?: string;
  }): TenantCreditEntry {
    if (!this.state.tenantCreditLedger) this.state.tenantCreditLedger = [];
    const entry: TenantCreditEntry = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      paymentId: input.paymentId ?? null,
      amount: fromCents(toCents(input.amount)),
      type: input.type,
      billId: input.billId ?? null,
      invoiceNumber: input.invoiceNumber ?? null,
      actorId: input.actorId ?? null,
      notes: input.notes ?? null,
      reversed: false,
      reversedAt: null,
      createdAt: input.createdAt || new Date().toISOString(),
    };
    this.state.tenantCreditLedger.unshift(entry);
    this.syncTenantCreditsMap(input.tenantId);
    return entry;
  }

  listTenantCreditLedger(tenantIdFilter?: string): TenantCreditEntry[] {
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p.fullName]));
    const invoiceMap = new Map(this.state.invoices.map((i) => [i.id, i.invoiceNumber]));
    return (this.state.tenantCreditLedger || [])
      .filter((e) => !tenantIdFilter || e.tenantId === tenantIdFilter)
      .map((e) => ({
        ...e,
        invoiceNumber: e.invoiceNumber || (e.billId ? invoiceMap.get(e.billId) || null : null),
        actorName: e.actorId
          ? profileMap.get(e.actorId) || (e.actorId === 'system' ? 'System' : 'Admin')
          : null,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getTenantCreditBalance(tenantId: string): number {
    return fromCents(this.getTenantCreditBalanceCents(tenantId));
  }

  // ---- Occupancies, RBAC Roles, & Admin 2FA ----
  getUserRole(profileId: string): UserRole {
    if (this.state.userRoles?.[profileId]) {
      return this.state.userRoles[profileId];
    }
    const profile = this.getProfileById(profileId);
    const configuredAdmin = getAdminEmail();
    if (
      profile?.role === 'admin' &&
      profile.isActive !== false &&
      (!configuredAdmin || (profile.email || '').trim().toLowerCase() === configuredAdmin)
    ) {
      return 'admin';
    }
    return 'user';
  }

  listOccupancies(activeOnly = false): Occupancy[] {
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p]));
    const tenantMap = new Map(this.state.tenants.map((t) => [t.id, t]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    return (this.state.occupancies || [])
      .filter((o) => !activeOnly || o.endDate === null)
      .map((o) => {
        const tenant = tenantMap.get(o.tenantId);
        const profile = tenant ? profileMap.get(tenant.profileId) : undefined;
        const room = roomMap.get(o.roomId);
        return {
          ...o,
          tenantName: profile?.fullName || 'Boarder',
          roomNumber: room?.roomNumber || 'Room',
          roomTitle: room?.title || '',
        };
      });
  }

  getAdminTwoFactorStatus(): AdminTwoFactorStatus {
    return {
      enabled: Boolean(this.state.adminTwoFactor?.enabled && this.state.adminTwoFactor?.secret),
      issuer: this.getSettings().businessName || getAppName(),
      accountEmail: this.getAuthorizedAdminEmail(),
    };
  }

  beginAdminTwoFactorSetup(): {
    secret: string;
    otpauthUri: string;
    issuer: string;
    accountEmail: string;
  } {
    if (!this.state.adminTwoFactor) {
      this.state.adminTwoFactor = { enabled: false, secret: '', pendingSecret: null };
    }
    const secret = generateTotpSecret();
    this.state.adminTwoFactor.pendingSecret = secret;
    this.persist();
    const accountEmail = this.getAuthorizedAdminEmail() || 'admin';
    const issuer = this.getSettings().businessName || getAppName();
    return {
      secret,
      otpauthUri: generateTotpUri(secret, accountEmail, issuer),
      issuer,
      accountEmail,
    };
  }

  enableAdminTwoFactor(code: string, actorId: string): AdminTwoFactorStatus {
    const pending = this.state.adminTwoFactor?.pendingSecret;
    if (!pending) {
      throw new Error('Start 2FA setup first before verifying a code.');
    }
    if (!verifyTotpCode(pending, code)) {
      throw new Error('Invalid 6-digit authenticator code. Please try again.');
    }
    this.state.adminTwoFactor = {
      enabled: true,
      secret: pending,
      pendingSecret: null,
    };
    this.addAuditLog({
      actorId,
      action: 'admin_2fa_updated',
      entityType: 'security',
      entityId: 'admin-2fa',
      summary: 'Enabled 2FA (TOTP authenticator verification) on administrator account.',
    });
    this.persist();
    return this.getAdminTwoFactorStatus();
  }

  disableAdminTwoFactor(code: string, actorId: string): AdminTwoFactorStatus {
    const cfg = this.state.adminTwoFactor;
    if (!cfg?.enabled || !cfg.secret) {
      return this.getAdminTwoFactorStatus();
    }
    if (!verifyTotpCode(cfg.secret, code)) {
      throw new Error('Enter your current 6-digit 2FA code to disable two-factor authentication.');
    }
    this.state.adminTwoFactor = { enabled: false, secret: '', pendingSecret: null };
    this.addAuditLog({
      actorId,
      action: 'admin_2fa_updated',
      entityType: 'security',
      entityId: 'admin-2fa',
      summary: 'Disabled 2FA on administrator account.',
    });
    this.persist();
    return this.getAdminTwoFactorStatus();
  }

  isAdminTwoFactorEnabled(): boolean {
    return Boolean(this.state.adminTwoFactor?.enabled && this.state.adminTwoFactor?.secret);
  }

  verifyAdminLoginTotp(code: string | undefined): boolean {
    const cfg = this.state.adminTwoFactor;
    if (!cfg?.enabled || !cfg.secret) return true;
    return Boolean(code && verifyTotpCode(cfg.secret, code));
  }

  listPaymentMethods(activeOnly = false): PaymentMethodConfig[] {
    if (!this.state.paymentMethods || this.state.paymentMethods.length === 0) {
      this.state.paymentMethods = createDefaultPaymentMethods(new Date().toISOString());
      this.persist();
    }
    return this.state.paymentMethods
      .filter((pm) => !activeOnly || pm.isActive)
      .map((pm) => ({ ...pm }));
  }

  updatePaymentMethod(
    idOrCode: string,
    patch: Partial<{
      name: string;
      accountName: string;
      accountNumber: string;
      qrImageUrl: string | null;
      instructions: string;
      isActive: boolean;
    }>,
    actorId: string
  ): PaymentMethodConfig {
    if (!this.state.paymentMethods || this.state.paymentMethods.length === 0) {
      this.state.paymentMethods = createDefaultPaymentMethods(new Date().toISOString());
    }
    const pm = this.state.paymentMethods.find((m) => m.id === idOrCode || m.code === idOrCode);
    if (!pm) throw new Error('Payment method not found.');
    if (patch.name !== undefined) pm.name = patch.name.trim();
    if (patch.accountName !== undefined) pm.accountName = patch.accountName.trim();
    if (patch.accountNumber !== undefined) pm.accountNumber = patch.accountNumber.trim();
    if (patch.qrImageUrl !== undefined) pm.qrImageUrl = patch.qrImageUrl?.trim() || null;
    if (patch.instructions !== undefined) pm.instructions = patch.instructions.trim();
    if (patch.isActive !== undefined) pm.isActive = patch.isActive;
    pm.updatedAt = new Date().toISOString();

    this.addAuditLog({
      actorId,
      action: 'payment_method_updated',
      entityType: 'payment_method',
      entityId: pm.id,
      summary: `Updated ${pm.name} payment details (${pm.isActive ? 'Active' : 'Inactive'}).`,
    });
    this.persist();
    broadcastPublicUpdate('settings_updated', { ts: Date.now() });
    return { ...pm };
  }

  private applyPaymentAllocations(
    tenantId: string,
    totalCents: number,
    paymentId: string,
    now: string,
    preferredBillId?: string | null,
    actorId?: string | null
  ): {
    allocations: PaymentAllocation[];
    appliedCents: number;
    creditCents: number;
    primaryBillId: string;
  } {
    if (!this.state.paymentAllocations) this.state.paymentAllocations = [];
    if (!this.state.tenantCredits) this.state.tenantCredits = {};
    if (!this.state.tenantCreditLedger) this.state.tenantCreditLedger = [];

    const activePaymentIds = this.getActivePaymentIdSet();
    const tenantLeaseIds = new Set(
      this.state.leases.filter((l) => l.tenantId === tenantId).map((l) => l.id)
    );

    const openBills = this.state.invoices
      .filter((inv) => inv.status === 'issued' && (inv.tenantId === tenantId || tenantLeaseIds.has(inv.leaseId)))
      .map((inv) => {
        const paidCents = this.getInvoicePaidCents(inv.id, activePaymentIds);
        const balanceCents = Math.max(0, toCents(inv.amountDue) - paidCents);
        return { inv, balanceCents };
      })
      .filter((row) => row.balanceCents > 0)
      .sort((a, b) => {
        if (preferredBillId) {
          if (a.inv.id === preferredBillId && b.inv.id !== preferredBillId) return -1;
          if (b.inv.id === preferredBillId && a.inv.id !== preferredBillId) return 1;
        }
        const dueCmp = a.inv.dueDate.localeCompare(b.inv.dueDate);
        if (dueCmp !== 0) return dueCmp;
        return a.inv.createdAt.localeCompare(b.inv.createdAt);
      });

    let remainingCents = totalCents;
    let appliedCents = 0;
    const createdAllocations: PaymentAllocation[] = [];

    for (const row of openBills) {
      if (remainingCents <= 0) break;
      const takeCents = Math.min(remainingCents, row.balanceCents);
      if (takeCents <= 0) continue;
      const alloc: PaymentAllocation = {
        id: crypto.randomUUID(),
        paymentId,
        billId: row.inv.id,
        invoiceNumber: row.inv.invoiceNumber,
        amount: fromCents(takeCents),
        fromCredit: false,
        createdAt: now,
      };
      this.state.paymentAllocations.push(alloc);
      createdAllocations.push(alloc);
      remainingCents -= takeCents;
      appliedCents += takeCents;
    }

    const creditCents = Math.max(0, remainingCents);
    if (creditCents > 0) {
      this.appendCreditEntry({
        tenantId,
        paymentId,
        amount: fromCents(creditCents),
        type: 'added',
        billId: null,
        actorId: actorId || null,
        notes:
          appliedCents > 0
            ? 'Excess payment saved as advance credit'
            : 'Advance payment (no open bills)',
        createdAt: now,
      });
    }

    const primaryBillId =
      createdAllocations[0]?.billId || preferredBillId || openBills[0]?.inv.id || '';

    return {
      allocations: createdAllocations,
      appliedCents,
      creditCents,
      primaryBillId,
    };
  }

  /**
   * Auto-applies a boarder's existing advance credit onto a newly created bill,
   * tracing every applied centavo back to approved credit-bearing payments and
   * recording append-only 'applied' rows in tenantCreditLedger so
   * sum(allocations) + payment.creditAmount + payment.refundedAmount === payment.amount holds strictly.
   */
  private applyAvailableCreditsToBill(tenantId: string, billId: string, now: string): number {
    if (!this.state.tenantCredits) this.state.tenantCredits = {};
    if (!this.state.tenantCreditLedger) this.state.tenantCreditLedger = [];
    if (!this.state.paymentAllocations) this.state.paymentAllocations = [];
    const availableCents = this.getTenantCreditBalanceCents(tenantId);
    if (availableCents <= 0) return 0;

    const inv = this.state.invoices.find((i) => i.id === billId && i.status === 'issued');
    if (!inv) return 0;

    const activePaymentIds = this.getActivePaymentIdSet();
    const alreadyPaidCents = this.getInvoicePaidCents(inv.id, activePaymentIds);
    let neededCents = Math.max(0, toCents(inv.amountDue) - alreadyPaidCents);
    if (neededCents <= 0) return 0;

    const creditPayments = this.state.payments
      .filter(
        (p) =>
          p.status !== 'voided' &&
          p.tenantId === tenantId &&
          toCents(p.creditAmount || 0) > 0
      )
      .sort((a, b) => a.paidAt.localeCompare(b.paidAt));

    let appliedTotalCents = 0;
    for (const p of creditPayments) {
      if (neededCents <= 0) break;
      const pCreditCents = toCents(p.creditAmount || 0);
      const takeCents = Math.min(neededCents, pCreditCents);
      if (takeCents <= 0) continue;

      this.state.paymentAllocations.push({
        id: crypto.randomUUID(),
        paymentId: p.id,
        billId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        amount: fromCents(takeCents),
        fromCredit: true,
        createdAt: now,
      });
      p.creditAmount = fromCents(pCreditCents - takeCents);
      p.appliedAmount = fromCents(toCents(p.appliedAmount || 0) + takeCents);
      this.appendCreditEntry({
        tenantId,
        paymentId: p.id,
        amount: fromCents(takeCents),
        type: 'applied',
        billId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        actorId: inv.createdBy || 'system',
        notes: `Paid from credit toward ${inv.invoiceNumber}`,
        createdAt: now,
      });
      neededCents -= takeCents;
      appliedTotalCents += takeCents;
    }

    if (appliedTotalCents > 0) {
      this.syncTenantCreditsMap(tenantId);
    }
    return appliedTotalCents;
  }

  refundTenantCredit(
    tenantId: string,
    amount: number,
    adminId: string,
    notes?: string | null
  ): { refundedAmount: number; newCreditBalance: number; entries: TenantCreditEntry[] } {
    const tenant = this.state.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    const profile = this.getProfileById(tenant.profileId);

    const cleanReason = (notes || '').trim();
    if (cleanReason.length < 2) {
      throw new Error('Please enter a brief refund reason or reference.');
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Refund amount must be greater than zero.');
    }
    const refundCents = toCents(amount);
    const availableCents = this.getTenantCreditBalanceCents(tenantId);
    if (availableCents <= 0) {
      throw new Error('This boarder has no available advance credit to refund.');
    }
    if (refundCents > availableCents) {
      throw new Error(
        `Refund amount (${formatPhp(fromCents(refundCents))}) exceeds available advance credit (${formatPhp(
          fromCents(availableCents)
        )}).`
      );
    }

    const creditPayments = this.state.payments
      .filter(
        (p) =>
          p.status !== 'voided' &&
          p.tenantId === tenantId &&
          toCents(p.creditAmount || 0) > 0
      )
      .sort((a, b) => a.paidAt.localeCompare(b.paidAt));

    let remainingCents = refundCents;
    const now = new Date().toISOString();
    const createdEntries: TenantCreditEntry[] = [];

    for (const p of creditPayments) {
      if (remainingCents <= 0) break;
      const pCreditCents = toCents(p.creditAmount || 0);
      const takeCents = Math.min(remainingCents, pCreditCents);
      if (takeCents <= 0) continue;

      p.creditAmount = fromCents(pCreditCents - takeCents);
      p.refundedAmount = fromCents(toCents(p.refundedAmount || 0) + takeCents);
      const entry = this.appendCreditEntry({
        tenantId,
        paymentId: p.id,
        amount: fromCents(takeCents),
        type: 'refunded',
        billId: null,
        actorId: adminId,
        notes: cleanReason,
        createdAt: now,
      });
      createdEntries.push(entry);
      remainingCents -= takeCents;
    }

    this.syncTenantCreditsMap(tenantId);
    const newCreditBalance = this.getTenantCreditBalance(tenantId);

    this.addAuditLog({
      actorId: adminId,
      action: 'credit_refunded',
      entityType: 'credit',
      entityId: tenantId,
      summary: `Refunded ${formatPhp(fromCents(refundCents))} advance credit to ${
        profile?.fullName || 'boarder'
      }. Reason: ${cleanReason} (Remaining credit: ${formatPhp(newCreditBalance)}).`,
    });
    this.persist();

    return {
      refundedAmount: fromCents(refundCents),
      newCreditBalance,
      entries: createdEntries,
    };
  }

  // ---- Bills & Payments ----
  listInvoices(tenantIdFilter?: string): Invoice[] {
    const today = todayISODate();
    const leases = this.listLeases();
    const leaseMap = new Map(leases.map((l) => [l.id, l]));
    const tenants = this.listTenants();
    const tenantMap = new Map(tenants.map((t) => [t.tenant.id, t]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    const activePaymentIds = this.getActivePaymentIdSet();
    const paymentMap = new Map(this.state.payments.map((p) => [p.id, p]));
    const pendingProofSet = new Set(
      (this.state.paymentProofs || [])
        .filter((p) => p.status === 'pending' && p.invoiceId)
        .map((p) => p.invoiceId as string)
    );

    return this.state.invoices
      .filter((inv) => {
        if (!tenantIdFilter) return true;
        const resolvedTenantId = inv.tenantId || leaseMap.get(inv.leaseId)?.tenantId;
        return resolvedTenantId === tenantIdFilter;
      })
      .map((inv) => {
        const lease = leaseMap.get(inv.leaseId);
        const resolvedTenantId = inv.tenantId || lease?.tenantId;
        const ten = resolvedTenantId ? tenantMap.get(resolvedTenantId) : undefined;
        const room = inv.roomId ? roomMap.get(inv.roomId) : undefined;
        const billAllocations = (this.state.paymentAllocations || [])
          .filter((a) => a.billId === inv.id)
          .map((a) => {
            const p = paymentMap.get(a.paymentId);
            return {
              ...a,
              invoiceNumber: inv.invoiceNumber,
              method: p?.method,
              referenceNo: p?.referenceNo ?? null,
              receiptNumber: p?.receiptNumber ?? null,
              paidAt: p?.paidAt,
              paymentStatus: (p?.status || 'approved') as 'approved' | 'voided',
            };
          });

        const amountPaidCents = this.getInvoicePaidCents(inv.id, activePaymentIds);
        const amountDueCents = toCents(inv.amountDue);
        const balanceCents = amountDueCents - amountPaidCents;

        let paymentStatus: ComputedPaymentStatus = 'unpaid';
        if (inv.status === 'void') {
          paymentStatus = 'void';
        } else if (balanceCents <= 0) {
          paymentStatus = 'paid';
        } else if (pendingProofSet.has(inv.id)) {
          paymentStatus = 'for_verification';
        } else if (today > inv.dueDate) {
          paymentStatus = 'overdue';
        } else if (amountPaidCents > 0) {
          paymentStatus = 'partial';
        }

        const activeAllocations = billAllocations.filter((a) => a.paymentStatus !== 'voided');
        const verifiedAt =
          paymentStatus === 'paid' && activeAllocations.length > 0
            ? activeAllocations[activeAllocations.length - 1].paidAt || null
            : null;

        return {
          ...inv,
          type: inv.type || 'rent',
          period: inv.period || inv.billingMonth.slice(0, 7),
          roomId: inv.roomId || lease?.roomId,
          rateSnapshot: inv.rateSnapshot ?? (inv.rentAmount || inv.amountDue),
          breakdown: inv.breakdown || null,
          amountPaid: fromCents(amountPaidCents),
          balance: fromCents(Math.max(0, balanceCents)),
          paymentStatus,
          verifiedAt,
          tenantId: resolvedTenantId,
          tenantName: lease?.tenantName || ten?.profile.fullName || 'Boarder',
          roomNumber: room?.roomNumber || lease?.roomNumber || 'Room',
          allocations: billAllocations,
        };
      });
  }

  getInvoiceByIdForTenant(invoiceId: string, tenantId: string): Invoice | null {
    const inv = this.listInvoices().find((i) => i.id === invoiceId);
    if (!inv || inv.tenantId !== tenantId) return null;
    return inv;
  }

  private getMonthBounds(period: string): {
    period: string;
    monthStart: string;
    monthEnd: string;
    daysInMonth: number;
  } {
    const ym = period.trim().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) {
      throw new Error('Invalid billing period format. Expected YYYY-MM.');
    }
    const year = Number(ym.slice(0, 4));
    const month = Number(ym.slice(5, 7));
    if (month < 1 || month > 12) {
      throw new Error('Invalid calendar month in period.');
    }
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      period: ym,
      monthStart: `${ym}-01`,
      monthEnd: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
      daysInMonth,
    };
  }

  /**
   * Generates monthly rent bills for all active occupancies in `periodInput` (default current PH month).
   * - Idempotent: ON CONFLICT (tenantId, type='rent', period) DO NOTHING
   * - Copies room rate into `rateSnapshot`
   * - Mid-month move-ins prorate by days stayed: round(rate * days_stayed / days_in_month)
   * - Automatically skips moved-out tenants (endDate < monthStart)
   * - Immediately auto-applies advance credit balance
   */
  generateMonthlyRentBills(
    periodInput?: string,
    options?: { triggeredBy?: 'cron' | 'manual'; actorId?: string; tenantId?: string }
  ): {
    period: string;
    billingMonth: string;
    scopeLabel: string;
    createdCount: number;
    skippedCount: number;
    creditAppliedTotal: number;
    createdDetails: RentRunDetailItem[];
    skippedDetails: RentRunDetailItem[];
    failures: string[];
    log: RentRunLog;
  } {
    const currentPeriod = todayISODate().slice(0, 7);
    const targetPeriod = (periodInput || currentPeriod).slice(0, 7);
    const { period, monthStart, monthEnd, daysInMonth } = this.getMonthBounds(targetPeriod);
    if (period > currentPeriod) {
      throw new Error('Future billing periods are locked. Choose the current month or earlier.');
    }

    const triggeredBy = options?.triggeredBy || 'manual';
    const actorId = options?.actorId || 'system';
    const actor = actorId === 'system' ? null : this.getProfileById(actorId);
    const actorName = actor?.fullName || (triggeredBy === 'cron' ? 'Scheduled Monthly Cron' : 'Admin');

    const scopedTenantId =
      options?.tenantId && options.tenantId !== 'all' ? options.tenantId.trim() : undefined;
    const tenantNameMap = new Map<string, string>();
    for (const t of this.state.tenants) {
      const prof = this.getProfileById(t.profileId);
      tenantNameMap.set(t.id, prof?.fullName || 'Boarder');
    }
    if (scopedTenantId && !tenantNameMap.has(scopedTenantId)) {
      throw new Error('Selected boarder was not found.');
    }
    const scopeLabel = scopedTenantId ? tenantNameMap.get(scopedTenantId) || 'Boarder' : 'All boarders';

    const settings = this.getSettings();
    const dueDayStr = String(Math.max(1, Math.min(28, settings.dueDay || 5))).padStart(2, '0');
    const dueDate = `${period}-${dueDayStr}`;

    const activeOccupancies = (this.state.occupancies || []).filter(
      (occ) =>
        (!scopedTenantId || occ.tenantId === scopedTenantId) &&
        occ.startDate <= monthEnd &&
        (occ.endDate === null || occ.endDate >= monthStart)
    );

    const seenTenantsThisRun = new Set<string>();
    const createdDetails: RentRunDetailItem[] = [];
    const skippedDetails: RentRunDetailItem[] = [];
    const failures: string[] = [];
    let createdCount = 0;
    let skippedCount = 0;
    let creditAppliedTotalCents = 0;
    const now = new Date().toISOString();

    for (const occ of activeOccupancies) {
      const tenantName = tenantNameMap.get(occ.tenantId) || 'Boarder';
      if (seenTenantsThisRun.has(occ.tenantId)) {
        skippedCount++;
        skippedDetails.push({ tenantId: occ.tenantId, tenantName, reason: 'Already billed' });
        continue;
      }

      const duplicate = this.state.invoices.some((inv) => {
        if (inv.status !== 'issued') return false;
        const invTenantId =
          inv.tenantId || this.state.leases.find((l) => l.id === inv.leaseId)?.tenantId;
        const invPeriod = inv.period || inv.billingMonth.slice(0, 7);
        const invType = inv.type || 'rent';
        return invTenantId === occ.tenantId && invType === 'rent' && invPeriod === period;
      });
      if (duplicate) {
        skippedCount++;
        skippedDetails.push({ tenantId: occ.tenantId, tenantName, reason: 'Already billed' });
        seenTenantsThisRun.add(occ.tenantId);
        continue;
      }

      const room = this.state.rooms.find((r) => r.id === occ.roomId);
      if (!room) {
        failures.push(`Occupancy ${occ.id}: room ${occ.roomId} not found.`);
        continue;
      }
      const lease =
        (occ.leaseId && this.state.leases.find((l) => l.id === occ.leaseId)) ||
        this.state.leases.find(
          (l) => l.tenantId === occ.tenantId && l.roomId === occ.roomId && l.status === 'active'
        );

      const effStart = occ.startDate > monthStart ? occ.startDate : monthStart;
      const effEnd = occ.endDate && occ.endDate < monthEnd ? occ.endDate : monthEnd;
      const daysStayed = diffDaysISO(effStart, effEnd) + 1;
      if (daysStayed <= 0) {
        skippedCount++;
        skippedDetails.push({ tenantId: occ.tenantId, tenantName, reason: 'Moved out' });
        continue;
      }

      const baseRate = room.ratePerHead ?? room.monthlyRate ?? lease?.monthlyRent ?? 1500;
      const rateCents = toCents(baseRate);
      const dueCents =
        daysStayed < daysInMonth
          ? Math.round((rateCents * daysStayed) / daysInMonth)
          : rateCents;

      const seqStr = String(this.state.invoiceSeq++).padStart(5, '0');
      const invoiceNumber = `BILL-${period.replace('-', '')}-${seqStr}`;
      const invoiceId = crypto.randomUUID();
      const amountDue = fromCents(dueCents);
      const breakdown =
        daysStayed < daysInMonth
          ? `Room ${room.roomNumber} prorated rent (${period}): ${formatPhp(baseRate)} × ${daysStayed}/${daysInMonth} days = ${formatPhp(amountDue)}`
          : `Room ${room.roomNumber} monthly rent (${period}): ${formatPhp(amountDue)}`;

      this.state.invoices.unshift({
        id: invoiceId,
        invoiceNumber,
        leaseId: lease?.id || occ.leaseId || '',
        tenantId: occ.tenantId,
        roomId: room.id,
        type: 'rent',
        period,
        rateSnapshot: baseRate,
        breakdown,
        billingMonth: monthStart,
        dueDate,
        amountDue,
        rentAmount: amountDue,
        waterAmount: 0,
        electricityAmount: 0,
        otherAmount: 0,
        status: 'issued',
        notes: breakdown,
        createdAt: now,
        createdBy: actorId,
        updatedAt: now,
        updatedBy: actorId,
      });

      const creditAppliedCents = this.applyAvailableCreditsToBill(occ.tenantId, invoiceId, now);
      creditAppliedTotalCents += creditAppliedCents;
      seenTenantsThisRun.add(occ.tenantId);
      createdCount++;
      createdDetails.push({ tenantId: occ.tenantId, tenantName, amount: amountDue });
    }

    if (scopedTenantId && !seenTenantsThisRun.has(scopedTenantId) && skippedDetails.length === 0) {
      const tenantName = tenantNameMap.get(scopedTenantId) || 'Boarder';
      const hadEndedOcc = (this.state.occupancies || []).some(
        (o) => o.tenantId === scopedTenantId && o.endDate !== null && o.endDate < monthStart
      );
      skippedCount++;
      skippedDetails.push({
        tenantId: scopedTenantId,
        tenantName,
        reason: hadEndedOcc ? 'Moved out' : 'No room assigned',
      });
    } else if (!scopedTenantId) {
      for (const [tId, tName] of tenantNameMap.entries()) {
        if (seenTenantsThisRun.has(tId)) continue;
        const tenantOccs = (this.state.occupancies || []).filter((o) => o.tenantId === tId);
        if (tenantOccs.some((o) => o.endDate !== null && o.endDate < monthStart)) {
          skippedCount++;
          skippedDetails.push({ tenantId: tId, tenantName: tName, reason: 'Moved out' });
        } else if (tenantOccs.length === 0) {
          skippedCount++;
          skippedDetails.push({ tenantId: tId, tenantName: tName, reason: 'No room assigned' });
        }
      }
    }

    const log: RentRunLog = {
      id: crypto.randomUUID(),
      period,
      triggeredBy,
      actorId,
      actorName,
      scopeLabel,
      createdCount,
      skippedCount,
      creditAppliedTotal: fromCents(creditAppliedTotalCents),
      createdDetails,
      skippedDetails,
      failures,
      createdAt: now,
    };

    if (!this.state.rentRunLogs) this.state.rentRunLogs = [];
    if (triggeredBy === 'manual' || createdCount > 0 || failures.length > 0) {
      this.state.rentRunLogs.unshift(log);
      if (this.state.rentRunLogs.length > 60) {
        this.state.rentRunLogs = this.state.rentRunLogs.slice(0, 60);
      }
      this.addAuditLog({
        actorId,
        action: 'rent_generated',
        entityType: 'rent_run',
        entityId: period,
        summary: `Rent run (${triggeredBy}, ${scopeLabel}) for ${period}: ${createdCount} created, ${skippedCount} skipped, ${formatPhp(log.creditAppliedTotal)} credit applied.`,
      });
      this.persist();
    }

    return {
      period,
      billingMonth: monthStart,
      scopeLabel,
      createdCount,
      skippedCount,
      creditAppliedTotal: log.creditAppliedTotal,
      createdDetails,
      skippedDetails,
      failures,
      log,
    };
  }

  runScheduledMonthlyRentJobIfDue(): void {
    const today = todayISODate();
    if (today.slice(8, 10) !== '01') return;
    this.generateMonthlyRentBills(today.slice(0, 7), {
      triggeredBy: 'cron',
      actorId: 'system',
    });
  }

  listRentRunLogs(): RentRunLog[] {
    return [...(this.state.rentRunLogs || [])];
  }

  generateMonthlyInvoices(
    monthInput: string,
    actorId?: string,
    tenantId?: string
  ): {
    createdCount: number;
    skippedCount: number;
    creditAppliedTotal: number;
    billingMonth: string;
    scopeLabel: string;
    createdDetails: RentRunDetailItem[];
    skippedDetails: RentRunDetailItem[];
    log: RentRunLog;
  } {
    return this.generateMonthlyRentBills(monthInput, {
      triggeredBy: 'manual',
      actorId: actorId || 'system',
      tenantId,
    });
  }

  // ---- Electricity Split per Room (centavo-exact, locked once published) ----
  listElectricityPeriods(roomIdFilter?: string): ElectricityPeriod[] {
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p.fullName]));
    return (this.state.electricityPeriods || [])
      .filter((ep) => !roomIdFilter || ep.roomId === roomIdFilter)
      .map((ep) => {
        const room = roomMap.get(ep.roomId);
        return {
          ...ep,
          roomNumber: room?.roomNumber || ep.roomNumber || 'Room',
          roomTitle: room?.title || ep.roomTitle || '',
          publishedByName: ep.publishedBy ? profileMap.get(ep.publishedBy) || 'Admin' : null,
        };
      })
      .sort((a, b) => b.period.localeCompare(a.period) || b.createdAt.localeCompare(a.createdAt));
  }

  private computeElectricitySplitShares(input: {
    roomId: string;
    period: string;
    inputMode: 'total' | 'meter';
    splitMode?: ElectricitySplitMode;
    totalAmount?: number;
    prevReading?: number | null;
    currReading?: number | null;
    ratePerKwh?: number | null;
  }): {
    room: Room;
    period: string;
    monthStart: string;
    monthEnd: string;
    daysInMonth: number;
    splitMode: ElectricitySplitMode;
    totalCents: number;
    totalAmount: number;
    prevReading: number | null;
    currReading: number | null;
    ratePerKwh: number | null;
    shares: ElectricitySplitShare[];
  } {
    const room = this.state.rooms.find((r) => r.id === input.roomId);
    if (!room) throw new Error('Selected room not found.');

    const { period, monthStart, monthEnd, daysInMonth } = this.getMonthBounds(input.period);
    const splitMode: ElectricitySplitMode = input.splitMode === 'prorated' ? 'prorated' : 'equal';

    let totalCents = 0;
    let prevReading: number | null = null;
    let currReading: number | null = null;
    let ratePerKwh: number | null = null;

    if (input.inputMode === 'meter') {
      prevReading = Number(input.prevReading ?? 0);
      currReading = Number(input.currReading ?? 0);
      ratePerKwh = Number(input.ratePerKwh ?? 0);
      if (!Number.isFinite(prevReading) || prevReading < 0) {
        throw new Error('Previous meter reading must be zero or greater.');
      }
      if (!Number.isFinite(currReading) || currReading <= prevReading) {
        throw new Error('Current meter reading must be greater than the previous reading.');
      }
      if (!Number.isFinite(ratePerKwh) || ratePerKwh <= 0) {
        throw new Error('Rate per kWh must be greater than zero.');
      }
      totalCents = Math.round((currReading - prevReading) * ratePerKwh * 100);
    } else {
      totalCents = toCents(Number(input.totalAmount ?? 0));
    }

    if (totalCents <= 0) {
      throw new Error('Total electricity bill amount must be greater than zero.');
    }

    const tenantMap = new Map(this.state.tenants.map((t) => [t.id, t]));
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p]));

    const activeInRoom = (this.state.occupancies || [])
      .filter(
        (occ) =>
          occ.roomId === room.id &&
          occ.startDate <= monthEnd &&
          (occ.endDate === null || occ.endDate >= monthStart)
      )
      .map((occ) => {
        const tenant = tenantMap.get(occ.tenantId);
        const profile = tenant ? profileMap.get(tenant.profileId) : undefined;
        const effStart = occ.startDate > monthStart ? occ.startDate : monthStart;
        const effEnd = occ.endDate && occ.endDate < monthEnd ? occ.endDate : monthEnd;
        const daysStayed = Math.max(0, diffDaysISO(effStart, effEnd) + 1);
        return {
          occ,
          tenantName: profile?.fullName || 'Boarder',
          daysStayed,
        };
      })
      .filter((row) => row.daysStayed > 0)
      .sort(
        (a, b) =>
          a.occ.startDate.localeCompare(b.occ.startDate) ||
          a.tenantName.localeCompare(b.tenantName) ||
          a.occ.tenantId.localeCompare(b.occ.tenantId)
      );

    // Deduplicate if multiple occupancy rows belong to the same tenant in the same period
    const uniqueBoarders: typeof activeInRoom = [];
    const seen = new Set<string>();
    for (const row of activeInRoom) {
      if (seen.has(row.occ.tenantId)) continue;
      seen.add(row.occ.tenantId);
      uniqueBoarders.push(row);
    }

    if (uniqueBoarders.length === 0) {
      throw new Error(
        `Room ${room.roomNumber} had no active boarders during ${period}. Assign boarders before splitting electricity.`
      );
    }

    const n = uniqueBoarders.length;
    const shareCentsList: number[] = [];

    if (splitMode === 'prorated') {
      const totalDays = uniqueBoarders.reduce((sum, r) => sum + r.daysStayed, 0);
      let allocated = 0;
      for (const row of uniqueBoarders) {
        const cents = Math.floor((totalCents * row.daysStayed) / totalDays);
        shareCentsList.push(cents);
        allocated += cents;
      }
      const leftover = totalCents - allocated;
      for (let i = 0; i < leftover; i++) {
        shareCentsList[i % n] += 1;
      }
    } else {
      const base = Math.floor(totalCents / n);
      const remainder = totalCents % n;
      for (let i = 0; i < n; i++) {
        shareCentsList.push(base + (i < remainder ? 1 : 0));
      }
    }

    const shares: ElectricitySplitShare[] = uniqueBoarders.map((row, idx) => ({
      tenantId: row.occ.tenantId,
      tenantName: row.tenantName,
      roomId: room.id,
      occupancyId: row.occ.id,
      daysStayed: row.daysStayed,
      daysInMonth,
      shareAmount: fromCents(shareCentsList[idx]),
    }));

    return {
      room,
      period,
      monthStart,
      monthEnd,
      daysInMonth,
      splitMode,
      totalCents,
      totalAmount: fromCents(totalCents),
      prevReading,
      currReading,
      ratePerKwh,
      shares,
    };
  }

  previewElectricitySplit(input: {
    roomId: string;
    period: string;
    inputMode: 'total' | 'meter';
    splitMode?: ElectricitySplitMode;
    totalAmount?: number;
    prevReading?: number | null;
    currReading?: number | null;
    ratePerKwh?: number | null;
  }) {
    const existing = (this.state.electricityPeriods || []).find(
      (ep) => ep.roomId === input.roomId && ep.period === input.period.slice(0, 7)
    );
    const computed = this.computeElectricitySplitShares(input);
    return {
      roomId: computed.room.id,
      roomNumber: computed.room.roomNumber,
      roomTitle: computed.room.title,
      period: computed.period,
      inputMode: input.inputMode,
      splitMode: computed.splitMode,
      totalAmount: computed.totalAmount,
      prevReading: computed.prevReading,
      currReading: computed.currReading,
      ratePerKwh: computed.ratePerKwh,
      alreadyPublished: existing?.status === 'published',
      shares: computed.shares,
    };
  }

  publishElectricitySplit(
    input: {
      roomId: string;
      period: string;
      inputMode: 'total' | 'meter';
      splitMode?: ElectricitySplitMode;
      totalAmount?: number;
      prevReading?: number | null;
      currReading?: number | null;
      ratePerKwh?: number | null;
    },
    adminId: string
  ): { periodRecord: ElectricityPeriod; createdBillsCount: number; creditAppliedTotal: number } {
    if (!this.state.electricityPeriods) this.state.electricityPeriods = [];
    const ym = input.period.trim().slice(0, 7);
    const existing = this.state.electricityPeriods.find(
      (ep) => ep.roomId === input.roomId && ep.period === ym
    );
    if (existing && existing.status === 'published') {
      throw new Error(
        `Electricity for this room and period (${ym}) is already published and locked. Issue an adjustment bill or credit note instead.`
      );
    }

    const computed = this.computeElectricitySplitShares(input);

    // Ensure uniqueness: no boarder already has an active electricity bill for this period
    for (const share of computed.shares) {
      const dup = this.state.invoices.some((inv) => {
        if (inv.status !== 'issued') return false;
        const invTenantId =
          inv.tenantId || this.state.leases.find((l) => l.id === inv.leaseId)?.tenantId;
        const invPeriod = inv.period || inv.billingMonth.slice(0, 7);
        const invType = inv.type || 'rent';
        return invTenantId === share.tenantId && invType === 'electricity' && invPeriod === ym;
      });
      if (dup) {
        throw new Error(
          `${share.tenantName} already has an electricity bill for ${ym}. Void the conflicting bill first.`
        );
      }
    }

    const settings = this.getSettings();
    const dueDayStr = String(Math.max(1, Math.min(28, settings.dueDay || 5))).padStart(2, '0');
    const candidateDue = `${ym}-${dueDayStr}`;
    const today = todayISODate();
    const dueDate = candidateDue >= today ? candidateDue : addDaysISO(today, 5);
    const now = new Date().toISOString();
    const totalDays = computed.shares.reduce((s, sh) => s + sh.daysStayed, 0);
    let creditAppliedTotalCents = 0;

    for (const share of computed.shares) {
      const lease =
        this.state.leases.find(
          (l) => l.tenantId === share.tenantId && l.roomId === computed.room.id && l.status === 'active'
        ) || this.state.leases.find((l) => l.tenantId === share.tenantId);

      const breakdown =
        computed.splitMode === 'prorated'
          ? `Room ${computed.room.roomNumber} electricity (${ym}): ${formatPhp(
              computed.totalAmount
            )} × ${share.daysStayed}/${totalDays} days = ${formatPhp(share.shareAmount)}`
          : `Room ${computed.room.roomNumber} electricity (${ym}): ${formatPhp(
              computed.totalAmount
            )} ÷ ${computed.shares.length} = ${formatPhp(share.shareAmount)}`;

      const seqStr = String(this.state.invoiceSeq++).padStart(5, '0');
      const invoiceNumber = `ELEC-${ym.replace('-', '')}-${seqStr}`;
      const invoiceId = crypto.randomUUID();

      this.state.invoices.unshift({
        id: invoiceId,
        invoiceNumber,
        leaseId: lease?.id || '',
        tenantId: share.tenantId,
        roomId: computed.room.id,
        type: 'electricity',
        period: ym,
        rateSnapshot: computed.totalAmount,
        breakdown,
        billingMonth: computed.monthStart,
        dueDate,
        amountDue: share.shareAmount,
        rentAmount: 0,
        waterAmount: 0,
        electricityAmount: share.shareAmount,
        otherAmount: 0,
        status: 'issued',
        notes: breakdown,
        createdAt: now,
        createdBy: adminId,
        updatedAt: now,
        updatedBy: adminId,
      });

      creditAppliedTotalCents += this.applyAvailableCreditsToBill(share.tenantId, invoiceId, now);
    }

    const periodRecord: ElectricityPeriod = {
      id: existing?.id || crypto.randomUUID(),
      roomId: computed.room.id,
      roomNumber: computed.room.roomNumber,
      roomTitle: computed.room.title,
      period: ym,
      inputMode: input.inputMode,
      splitMode: computed.splitMode,
      totalAmount: computed.totalAmount,
      prevReading: computed.prevReading,
      currReading: computed.currReading,
      ratePerKwh: computed.ratePerKwh,
      status: 'published',
      publishedBy: adminId,
      publishedAt: now,
      shares: computed.shares,
      createdAt: existing?.createdAt || now,
    };

    if (existing) {
      const idx = this.state.electricityPeriods.findIndex((ep) => ep.id === existing.id);
      this.state.electricityPeriods[idx] = periodRecord;
    } else {
      this.state.electricityPeriods.unshift(periodRecord);
    }

    this.addAuditLog({
      actorId: adminId,
      action: 'electricity_published',
      entityType: 'electricity_period',
      entityId: periodRecord.id,
      summary: `Published & locked Room ${computed.room.roomNumber} electricity for ${ym}: ${formatPhp(
        computed.totalAmount
      )} split across ${computed.shares.length} boarder(s).`,
    });
    this.persist();

    return {
      periodRecord: this.listElectricityPeriods().find((ep) => ep.id === periodRecord.id)!,
      createdBillsCount: computed.shares.length,
      creditAppliedTotal: fromCents(creditAppliedTotalCents),
    };
  }

  runDataIntegrityCheck(): DataIntegrityReport {
    const activePaymentIds = this.getActivePaymentIdSet();
    const allInvoices = this.listInvoices();

    // Check 1: No bill has total paid > amount due
    const overpaidDetails: string[] = [];
    for (const inv of allInvoices) {
      if (inv.status === 'void') continue;
      if (toCents(inv.amountPaid) > toCents(inv.amountDue)) {
        overpaidDetails.push(
          `${inv.invoiceNumber} (${inv.tenantName}): paid ${formatPhp(inv.amountPaid)} > due ${formatPhp(inv.amountDue)}`
        );
      }
    }

    // Check 2: For every approved payment, sum(allocations) + unallocated credit + refunded credit = payment.amount
    const paymentMismatchDetails: string[] = [];
    for (const pay of this.state.payments) {
      if (pay.status === 'voided') continue;
      const allocSumCents = (this.state.paymentAllocations || [])
        .filter((a) => a.paymentId === pay.id)
        .reduce((sum, a) => sum + toCents(a.amount), 0);
      const creditCents = toCents(pay.creditAmount || 0);
      const refundedCents = toCents(pay.refundedAmount || 0);
      const payCents = toCents(pay.amount);
      if (allocSumCents + creditCents + refundedCents !== payCents) {
        paymentMismatchDetails.push(
          `Payment ${pay.id.slice(0, 8)}: allocations (${formatPhp(fromCents(allocSumCents))}) + credit (${formatPhp(fromCents(creditCents))}) + refunded (${formatPhp(fromCents(refundedCents))}) != amount (${formatPhp(pay.amount)})`
        );
      }
    }

    // Check 3: At most one active bill per boarder, per type, per period
    const dupMap = new Map<string, number>();
    for (const inv of this.state.invoices) {
      if (inv.status !== 'issued') continue;
      const lease = this.state.leases.find((l) => l.id === inv.leaseId);
      const tenantId = inv.tenantId || lease?.tenantId || 'unknown';
      const type = inv.type || 'rent';
      const period = inv.period || inv.billingMonth.slice(0, 7);
      const key = `${tenantId}:${type}:${period}`;
      dupMap.set(key, (dupMap.get(key) || 0) + 1);
    }
    const duplicateDetails: string[] = [];
    for (const [key, count] of dupMap.entries()) {
      if (count > 1) {
        duplicateDetails.push(`Duplicate active bills (${count}x) for ${key}`);
      }
    }

    // Check 4: Advance credit ledger balance matches cached balance and active payment credits (never negative)
    const creditLedgerDetails: string[] = [];
    const creditTenantIds = new Set<string>([
      ...this.state.tenants.map((t) => t.id),
      ...Object.keys(this.state.tenantCredits || {}),
      ...(this.state.tenantCreditLedger || []).map((e) => e.tenantId),
    ]);
    for (const tId of creditTenantIds) {
      const signedCents = this.getTenantCreditSignedCents(tId);
      if (signedCents < 0) {
        creditLedgerDetails.push(`Tenant ${tId.slice(0, 8)} has negative credit ledger sum (${formatPhp(fromCents(signedCents))}).`);
      }
      const cachedCents = this.state.tenantCredits?.[tId] || 0;
      if (cachedCents !== Math.max(0, signedCents)) {
        creditLedgerDetails.push(
          `Tenant ${tId.slice(0, 8)} cached credit (${formatPhp(fromCents(cachedCents))}) != ledger (${formatPhp(fromCents(signedCents))}).`
        );
      }
      const payCreditCents = this.state.payments
        .filter((p) => p.status !== 'voided' && p.tenantId === tId)
        .reduce((sum, p) => sum + toCents(p.creditAmount || 0), 0);
      if (payCreditCents !== Math.max(0, signedCents)) {
        creditLedgerDetails.push(
          `Tenant ${tId.slice(0, 8)} payment unallocated credits (${formatPhp(fromCents(payCreditCents))}) != ledger (${formatPhp(fromCents(signedCents))}).`
        );
      }
    }

    void activePaymentIds;

    const checks = [
      {
        id: 'no_overpaid_bills',
        label: 'No bill has amount paid greater than amount due',
        passed: overpaidDetails.length === 0,
        violationCount: overpaidDetails.length,
        details: overpaidDetails,
      },
      {
        id: 'payments_match_allocations_plus_credit',
        label: 'Every approved payment equals allocations + remaining credit + refunded',
        passed: paymentMismatchDetails.length === 0,
        violationCount: paymentMismatchDetails.length,
        details: paymentMismatchDetails,
      },
      {
        id: 'unique_bill_per_boarder_type_period',
        label: 'At most one active bill per boarder, type, and period',
        passed: duplicateDetails.length === 0,
        violationCount: duplicateDetails.length,
        details: duplicateDetails,
      },
      {
        id: 'credit_ledger_consistent',
        label: 'Advance credit ledger is non-negative and matches payment credits',
        passed: creditLedgerDetails.length === 0,
        violationCount: creditLedgerDetails.length,
        details: creditLedgerDetails,
      },
    ];

    return {
      checkedAt: new Date().toISOString(),
      passed: checks.every((c) => c.passed),
      checks,
    };
  }

  voidInvoice(id: string, actorId?: string): Invoice {
    const inv = this.state.invoices.find((i) => i.id === id);
    if (!inv) throw new Error('Bill not found.');
    const activePaidCents = this.getInvoicePaidCents(id);
    if (activePaidCents > 0) {
      throw new Error('Cannot void a bill that already has approved payments. Void the payment first.');
    }
    inv.status = 'void';
    inv.updatedAt = new Date().toISOString();
    if (actorId) {
      inv.updatedBy = actorId;
      this.addAuditLog({
        actorId,
        action: 'bill_voided',
        entityType: 'bill',
        entityId: id,
        summary: `Voided bill ${inv.invoiceNumber} (${formatPhp(inv.amountDue)}).`,
      });
    }
    this.persist();
    return this.listInvoices().find((i) => i.id === id)!;
  }

  createCustomInvoice(
    input: {
      leaseId: string;
      billingMonth: string;
      dueDate: string;
      amountDue: number;
      type?: 'rent' | 'electricity' | 'other';
      rentAmount?: number;
      waterAmount?: number;
      electricityAmount?: number;
      otherAmount?: number;
      notes?: string | null;
    },
    actorId?: string
  ): Invoice {
    const lease = this.state.leases.find((l) => l.id === input.leaseId);
    if (!lease) throw new Error('Tenancy not found.');
    const ym = input.billingMonth.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) {
      throw new Error('Invalid billing month format. Expected YYYY-MM.');
    }
    const billingMonth = `${ym}-01`;
    const rent = input.rentAmount ?? input.amountDue;
    const water = input.waterAmount ?? 0;
    const electricity = input.electricityAmount ?? 0;
    const other = input.otherAmount ?? 0;
    const inferredType =
      input.type ||
      (electricity > 0 && rent <= 0 ? 'electricity' : other > 0 && rent <= 0 ? 'other' : 'rent');

    const dupTypedBill = this.state.invoices.some((i) => {
      if (i.status !== 'issued') return false;
      const tId = i.tenantId || this.state.leases.find((l) => l.id === i.leaseId)?.tenantId;
      const iPeriod = i.period || i.billingMonth.slice(0, 7);
      const iType = i.type || 'rent';
      return tId === lease.tenantId && iType === inferredType && iPeriod === ym;
    });
    if (dupTypedBill) {
      throw new Error(`An active ${inferredType} bill for this boarder in ${ym} already exists.`);
    }

    const seqStr = String(this.state.invoiceSeq++).padStart(5, '0');
    const invoiceNumber = `BILL-${ym.replace('-', '')}-${seqStr}`;
    const now = new Date().toISOString();
    const room = this.state.rooms.find((r) => r.id === lease.roomId);
    const inv = {
      id: crypto.randomUUID(),
      invoiceNumber,
      leaseId: input.leaseId,
      tenantId: lease.tenantId,
      roomId: lease.roomId,
      type: inferredType,
      period: ym,
      rateSnapshot: room?.ratePerHead ?? lease.monthlyRent,
      breakdown: input.notes?.trim() || null,
      billingMonth,
      dueDate: input.dueDate,
      amountDue: fromCents(toCents(input.amountDue)),
      rentAmount: rent,
      waterAmount: water,
      electricityAmount: electricity,
      otherAmount: other,
      status: 'issued' as const,
      notes: input.notes?.trim() || null,
      createdAt: now,
      createdBy: actorId,
      updatedAt: now,
      updatedBy: actorId,
    };
    this.state.invoices.unshift(inv);
    this.applyAvailableCreditsToBill(lease.tenantId, inv.id, now);
    if (actorId) {
      this.addAuditLog({
        actorId,
        action: 'bill_created',
        entityType: 'bill',
        entityId: inv.id,
        summary: `Created ${inferredType} bill ${inv.invoiceNumber} for ${formatPhp(inv.amountDue)} (due ${inv.dueDate}).`,
      });
    }
    this.persist();
    return this.listInvoices().find((i) => i.id === inv.id)!;
  }

  updateInvoiceAsAdmin(
    id: string,
    patch: Partial<{
      dueDate: string;
      amountDue: number;
      rentAmount: number;
      waterAmount: number;
      electricityAmount: number;
      otherAmount: number;
      notes: string | null;
      status: 'issued' | 'void';
    }>,
    actorId?: string
  ): Invoice {
    const inv = this.state.invoices.find((i) => i.id === id);
    if (!inv) throw new Error('Bill not found.');
    const activePaidCents = this.getInvoicePaidCents(id);
    if (patch.amountDue !== undefined && toCents(patch.amountDue) < activePaidCents) {
      throw new Error(
        `Amount due cannot be lower than already approved payments (${formatPhp(fromCents(activePaidCents))}).`
      );
    }
    if (patch.status === 'void' && activePaidCents > 0) {
      throw new Error('Cannot void a bill that already has approved payments.');
    }
    if (patch.dueDate !== undefined) inv.dueDate = patch.dueDate;
    if (patch.rentAmount !== undefined) inv.rentAmount = patch.rentAmount;
    if (patch.waterAmount !== undefined) inv.waterAmount = patch.waterAmount;
    if (patch.electricityAmount !== undefined) inv.electricityAmount = patch.electricityAmount;
    if (patch.otherAmount !== undefined) inv.otherAmount = patch.otherAmount;
    if (patch.amountDue !== undefined) inv.amountDue = fromCents(toCents(patch.amountDue));
    if (patch.notes !== undefined) inv.notes = patch.notes?.trim() || null;
    if (patch.status !== undefined) inv.status = patch.status;
    inv.updatedAt = new Date().toISOString();
    if (actorId) {
      inv.updatedBy = actorId;
      this.addAuditLog({
        actorId,
        action: patch.status === 'void' ? 'bill_voided' : 'bill_edited',
        entityType: 'bill',
        entityId: inv.id,
        summary: `Updated bill ${inv.invoiceNumber} (${formatPhp(inv.amountDue)}, due ${inv.dueDate}).`,
      });
    }
    this.persist();
    return this.listInvoices().find((i) => i.id === id)!;
  }

  deleteInvoiceAsAdmin(_id: string): void {
    throw new Error('Bills cannot be deleted. Void an unpaid bill instead.');
  }

  listPayments(tenantIdFilter?: string): Payment[] {
    const allInvoices = this.listInvoices();
    const invMap = new Map(allInvoices.map((i) => [i.id, i]));
    const tenants = this.listTenants();
    const tenantMap = new Map(tenants.map((t) => [t.tenant.id, t]));
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p.fullName]));
    const allocsByPayment = new Map<string, PaymentAllocation[]>();

    for (const a of this.state.paymentAllocations || []) {
      const inv = invMap.get(a.billId);
      const list = allocsByPayment.get(a.paymentId) || [];
      list.push({
        ...a,
        invoiceNumber: inv?.invoiceNumber || a.invoiceNumber || 'Bill',
      });
      allocsByPayment.set(a.paymentId, list);
    }

    return this.state.payments
      .map((p) => {
        const inv = p.invoiceId ? invMap.get(p.invoiceId) : undefined;
        const resolvedTenantId = p.tenantId || inv?.tenantId;
        const ten = resolvedTenantId ? tenantMap.get(resolvedTenantId) : undefined;
        const allocs = allocsByPayment.get(p.id) || [];
        return {
          ...p,
          tenantId: resolvedTenantId,
          invoiceNumber:
            allocs.length > 1
              ? allocs.map((a) => a.invoiceNumber).join(', ')
              : inv?.invoiceNumber || allocs[0]?.invoiceNumber || 'Advance Credit',
          tenantName: inv?.tenantName || ten?.profile.fullName || 'Boarder',
          roomNumber: inv?.roomNumber || ten?.activeLease?.roomNumber || 'Room',
          recordedByName: profileMap.get(p.recordedBy) || 'Admin',
          voidedByName: p.voidedBy ? profileMap.get(p.voidedBy) || 'Admin' : null,
          status: p.status || ('approved' as const),
          allocations: allocs,
        };
      })
      .filter((p) => !tenantIdFilter || p.tenantId === tenantIdFilter);
  }

  recordPayment(input: {
    invoiceId: string;
    amount: number;
    method: PaymentMethod;
    referenceNo?: string;
    paidDate?: string | null;
    notes?: string | null;
    recordedBy: string;
  }): Payment {
    const computed = this.listInvoices().find((i) => i.id === input.invoiceId);
    if (!computed) throw new Error('Bill not found.');
    if (computed.status === 'void') throw new Error('Cannot record a payment on a voided bill.');
    if (computed.balance <= 0) throw new Error('This bill is already fully paid.');
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }

    const cleanRef = input.referenceNo?.trim() || null;
    if (cleanRef && this.isReferenceNoInUse(cleanRef)) {
      throw new Error(`Reference number "${cleanRef}" has already been used.`);
    }

    const tenantId = computed.tenantId;
    if (!tenantId) throw new Error('Boarder record not found for this bill.');

    const now = new Date().toISOString();
    const totalCents = toCents(input.amount);
    const paymentId = crypto.randomUUID();
    const { allocations, appliedCents, creditCents } = this.applyPaymentAllocations(
      tenantId,
      totalCents,
      paymentId,
      now,
      input.invoiceId,
      input.recordedBy
    );

    const payment: Payment = {
      id: paymentId,
      tenantId,
      invoiceId: allocations[0]?.billId || input.invoiceId,
      amount: fromCents(totalCents),
      submittedAmount: fromCents(totalCents),
      approvedAmount: fromCents(totalCents),
      isCorrected: false,
      appliedAmount: fromCents(appliedCents),
      creditAmount: fromCents(creditCents),
      refundedAmount: 0,
      method: input.method,
      referenceNo: cleanRef,
      paidDate: input.paidDate || todayISODate(),
      paidAt: now,
      recordedBy: input.recordedBy,
      status: 'approved',
      notes: input.notes?.trim() || null,
    };
    this.state.payments.unshift(payment);
    this.addAuditLog({
      actorId: input.recordedBy,
      action: input.method === 'cash' ? 'payment_cash_recorded' : 'payment_approved',
      entityType: 'payment',
      entityId: payment.id,
      summary: `Recorded ${formatPhp(payment.amount)} (${input.method.replace('_', ' ')}) for ${computed.tenantName || 'boarder'}${
        creditCents > 0 ? ` · ${formatPhp(fromCents(creditCents))} saved as advance credit` : ''
      }.`,
    });
    this.persist();
    return this.listPayments().find((p) => p.id === payment.id) || payment;
  }

  private nextReceiptNumber(): string {
    const year = todayISODate().slice(0, 4);
    const seq = this.state.receiptSeq && this.state.receiptSeq >= 1 ? this.state.receiptSeq : 1;
    this.state.receiptSeq = seq + 1;
    return `RCT-${year}-${String(seq).padStart(4, '0')}`;
  }

  recordTenantCashPayment(input: {
    tenantId: string;
    invoiceId?: string | null;
    amount: number;
    paidDate?: string | null;
    referenceNo?: string | null;
    notes?: string | null;
    recordedBy: string;
  }): {
    payment: Payment;
    receiptNumber: string;
    creditAmount: number;
    newCreditBalance: number;
    notification: TenantNotification;
  } {
    const tenant = this.listTenants().find((t) => t.tenant.id === input.tenantId);
    if (!tenant) throw new Error('Boarder not found.');
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error('Payment amount must be greater than ₱0.');
    }

    const today = todayISODate();
    const paidDate =
      input.paidDate && /^\d{4}-\d{2}-\d{2}$/.test(input.paidDate)
        ? input.paidDate
        : today;
    if (paidDate > today) {
      throw new Error('Payment date cannot be in the future. Choose today or an earlier date.');
    }

    const monthlyRent = tenant.activeLease?.monthlyRent || 1500;
    const maxAllowed = Math.max(50000, monthlyRent * 3);
    const totalCents = toCents(input.amount);
    if (totalCents > toCents(maxAllowed)) {
      throw new Error(
        `Maximum single cash payment allowed is ${formatPhp(maxAllowed)}. Split or lower the amount.`
      );
    }

    const openInvoices = this.listInvoices(input.tenantId).filter(
      (i) => i.status === 'issued' && i.balance > 0
    );

    const now = new Date().toISOString();
    const paymentId = crypto.randomUUID();
    const receiptNumber = this.nextReceiptNumber();
    const { allocations, appliedCents, creditCents, primaryBillId } = this.applyPaymentAllocations(
      input.tenantId,
      totalCents,
      paymentId,
      now,
      input.invoiceId || null,
      input.recordedBy
    );

    const payment: Payment = {
      id: paymentId,
      tenantId: input.tenantId,
      invoiceId: primaryBillId || openInvoices[0]?.id || '',
      amount: fromCents(totalCents),
      submittedAmount: fromCents(totalCents),
      approvedAmount: fromCents(totalCents),
      isCorrected: false,
      appliedAmount: fromCents(appliedCents),
      creditAmount: fromCents(creditCents),
      refundedAmount: 0,
      method: 'cash',
      referenceNo: null,
      receiptNumber,
      paidDate,
      paidAt: now,
      recordedBy: input.recordedBy,
      status: 'approved',
      notes: input.notes?.trim() || null,
    };

    this.state.payments.unshift(payment);
    const newCreditBalance = this.getTenantCreditBalance(input.tenantId);

    if (!this.state.tenantNotifications) this.state.tenantNotifications = [];
    const notification: TenantNotification = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      title: 'Cash payment received',
      body:
        appliedCents > 0 && creditCents > 0
          ? `${formatPhp(payment.amount)} cash received (${receiptNumber}). ${formatPhp(fromCents(appliedCents))} applied to balance; credit balance: ${formatPhp(newCreditBalance)}.`
          : creditCents > 0
          ? `${formatPhp(payment.amount)} cash received (${receiptNumber}). Credit balance: ${formatPhp(newCreditBalance)}.`
          : `${formatPhp(payment.amount)} cash received (${receiptNumber}) and applied to your balance.`,
      receiptNumber,
      paymentId: payment.id,
      isRead: false,
      createdAt: now,
    };
    this.state.tenantNotifications.unshift(notification);

    this.addAuditLog({
      actorId: input.recordedBy,
      action: 'payment_cash_recorded',
      entityType: 'payment',
      entityId: payment.id,
      summary: `Recorded cash payment ${receiptNumber} of ${formatPhp(payment.amount)} for ${tenant.profile.fullName}${
        allocations.length > 0 ? ` across ${allocations.length} bill(s)` : ''
      }${creditCents > 0 ? ` (${formatPhp(fromCents(creditCents))} saved as advance credit)` : ''}.`,
    });
    this.persist();
    const enrichedPayment = this.listPayments().find((p) => p.id === payment.id) || payment;
    return {
      payment: enrichedPayment,
      receiptNumber,
      creditAmount: enrichedPayment.creditAmount ?? 0,
      newCreditBalance,
      notification,
    };
  }

  voidPaymentAsAdmin(paymentId: string, adminId: string, reason: string): Payment {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw new Error('Enter a reason before voiding this payment.');
    }
    const payment = this.state.payments.find((p) => p.id === paymentId);
    if (!payment) throw new Error('Payment record not found.');
    if (payment.status === 'voided') {
      throw new Error('This payment has already been voided.');
    }
    if (toCents(payment.refundedAmount || 0) > 0) {
      throw new Error(
        `Cannot void this payment because ${formatPhp(
          payment.refundedAmount || 0
        )} of its credit was already refunded.`
      );
    }

    const now = new Date().toISOString();
    // Identify credit-funded allocations newest-first for ordered audit reversal
    const creditAllocationsReversedNewestFirst = (this.state.paymentAllocations || [])
      .filter((a) => a.paymentId === payment.id && a.fromCredit)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    for (const entry of this.state.tenantCreditLedger || []) {
      if (entry.paymentId === payment.id && !entry.reversed) {
        entry.reversed = true;
        entry.reversedAt = now;
      }
    }

    payment.status = 'voided';
    payment.voidedAt = now;
    payment.voidedBy = adminId;
    payment.voidReason = cleanReason;

    if (payment.tenantId) {
      this.syncTenantCreditsMap(payment.tenantId);
    }

    const reversedBillsNote =
      creditAllocationsReversedNewestFirst.length > 0
        ? ` Reversed credit allocations newest-first on ${creditAllocationsReversedNewestFirst
            .map((a) => `${a.invoiceNumber || a.billId.slice(0, 8)} (${formatPhp(a.amount)})`)
            .join(', ')}.`
        : '';

    this.addAuditLog({
      actorId: adminId,
      action: 'payment_voided',
      entityType: 'payment',
      entityId: payment.id,
      summary: `Voided payment ${formatPhp(payment.amount)}${
        payment.receiptNumber
          ? ` (${payment.receiptNumber})`
          : payment.referenceNo
          ? ` (Ref: ${payment.referenceNo})`
          : ''
      }. Reason: ${cleanReason}.${reversedBillsNote}`,
    });
    this.persist();
    return this.listPayments().find((p) => p.id === payment.id)!;
  }

  updatePaymentAsAdmin(
    _id: string,
    _patch: Partial<{ amount: number; method: PaymentMethod; referenceNo: string | null }>
  ): Payment {
    throw new Error('Recorded payments cannot be edited. Void with a reason instead.');
  }

  deletePayment(_id: string): void {
    throw new Error('Payment records cannot be deleted. Use Void payment instead.');
  }

  // ---- Payment Proofs (User uploads proof -> OCR pre-check -> Admin verifies & allocates FIFO or credits) ----
  listPaymentProofs(tenantIdFilter?: string, viewerSub?: string): PaymentProof[] {
    const proofs = this.state.paymentProofs || [];
    const invoices = this.listInvoices();
    const invMap = new Map(invoices.map((i) => [i.id, i]));
    const tenants = this.listTenants();
    const tenantMap = new Map(tenants.map((t) => [t.tenant.id, t]));
    const profileMap = new Map(this.state.profiles.map((p) => [p.id, p.fullName]));
    const paymentMap = new Map(this.state.payments.map((p) => [p.id, p]));
    const allocsByPayment = new Map<string, PaymentAllocation[]>();
    for (const a of this.state.paymentAllocations || []) {
      const inv = invMap.get(a.billId);
      const arr = allocsByPayment.get(a.paymentId) || [];
      arr.push({ ...a, invoiceNumber: inv?.invoiceNumber || a.invoiceNumber || 'Bill' });
      allocsByPayment.set(a.paymentId, arr);
    }

    return proofs
      .filter((pr) => !tenantIdFilter || pr.tenantId === tenantIdFilter)
      .map((pr) => {
        const inv = pr.invoiceId ? invMap.get(pr.invoiceId) : undefined;
        const ten = tenantMap.get(pr.tenantId);
        const linkedPayment = pr.paymentId ? paymentMap.get(pr.paymentId) : undefined;
        const allocs = pr.paymentId ? allocsByPayment.get(pr.paymentId) || [] : [];
        const signedUrl =
          viewerSub && pr.proofImageUrl
            ? signProofAccessPath(pr.proofImageUrl, viewerSub, 300)
            : pr.proofImageUrl;
        return {
          ...pr,
          submittedAmount: pr.submittedAmount ?? pr.amount,
          approvedAmount: pr.approvedAmount ?? linkedPayment?.amount ?? null,
          isCorrected: pr.isCorrected ?? linkedPayment?.isCorrected ?? false,
          creditSaved:
            pr.creditSaved ??
            (linkedPayment ? linkedPayment.creditAmount ?? 0 : 0),
          proofImageUrl: signedUrl,
          invoiceNumber:
            allocs.length > 0
              ? allocs.map((a) => a.invoiceNumber).join(', ')
              : inv?.invoiceNumber || pr.invoiceNumber || 'Advance payment (no bill yet)',
          tenantName: inv?.tenantName || ten?.profile.fullName || 'Boarder',
          roomNumber: inv?.roomNumber || ten?.activeLease?.roomNumber || 'Room',
          reviewedByName: pr.reviewedBy ? profileMap.get(pr.reviewedBy) || 'Admin' : null,
          rejectReason: pr.rejectReason ?? (pr.status === 'rejected' ? pr.adminNotes : null),
          allocations: allocs,
          flags: pr.flags || [],
        };
      });
  }

  canAccessProofFile(filePathUrl: string, authSub: string, authRole: string): boolean {
    if (authRole === 'admin' || this.getUserRole(authSub) === 'admin') return true;
    const tenant = this.getTenantByProfileId(authSub);
    if (!tenant) return false;
    const normalized = filePathUrl.trim().split('?')[0];
    return (this.state.paymentProofs || []).some(
      (pr) =>
        pr.tenantId === tenant.id &&
        (pr.proofImageUrl || '').split('?')[0] === normalized
    );
  }

  submitPaymentProof(input: {
    tenantId: string;
    invoiceId?: string | null;
    amount: number;
    method: PaymentMethod;
    referenceNo?: string | null;
    paidDate?: string | null;
    proofImageUrl?: string | null;
    notes?: string | null;
    ocr?: OcrScanResult | null;
  }): PaymentProof {
    const tenant = this.listTenants().find((t) => t.tenant.id === input.tenantId);
    if (!tenant) throw new Error('Boarder record not found.');

    const openBills = this.listInvoices(input.tenantId).filter(
      (i) => i.status === 'issued' && i.balance > 0
    );

    let selectedBill: Invoice | undefined;
    const cleanInvoiceId =
      input.invoiceId && input.invoiceId !== 'advance' && input.invoiceId !== 'auto'
        ? input.invoiceId
        : null;

    if (cleanInvoiceId) {
      selectedBill = openBills.find((i) => i.id === cleanInvoiceId);
      if (!selectedBill) {
        const anyBill = this.listInvoices(input.tenantId).find((i) => i.id === cleanInvoiceId);
        if (!anyBill) throw new Error('Selected bill was not found for your account.');
        if (anyBill.status === 'void') throw new Error('Cannot submit payment for a voided bill.');
        throw new Error('Selected bill is already fully paid.');
      }
    }

    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }

    const monthlyRent = tenant.activeLease?.monthlyRent || 1500;
    const maxAdvance = Math.max(50000, monthlyRent * 3);
    const amountCents = toCents(input.amount);
    if (amountCents > toCents(maxAdvance)) {
      throw new Error(
        `Maximum single advance/payment amount is ${formatPhp(maxAdvance)} to prevent accidental typos.`
      );
    }

    const isOnlineMethod = input.method === 'gcash' || input.method === 'maya' || input.method === 'bank_transfer';
    const cleanRef = input.referenceNo?.trim() || null;
    if (isOnlineMethod && !cleanRef) {
      throw new Error('Reference number is required for online payments.');
    }
    if (cleanRef && this.isReferenceNoInUse(cleanRef)) {
      throw new Error(
        `Reference number "${cleanRef}" has already been submitted. Duplicate receipts cannot be used.`
      );
    }

    const cleanImageUrl = input.proofImageUrl?.trim().split('?')[0] || null;
    if (isOnlineMethod && !cleanImageUrl) {
      throw new Error('Please upload a payment receipt image (PNG or JPG under 5 MB).');
    }

    const paidDate =
      input.paidDate && /^\d{4}-\d{2}-\d{2}$/.test(input.paidDate)
        ? input.paidDate
        : todayISODate();
    if (paidDate > todayISODate()) {
      throw new Error('Payment date cannot be in the future.');
    }

    const submittedAmount = fromCents(amountCents);
    const ocr = input.ocr || null;
    const flags: PaymentOcrFlag[] = isOnlineMethod
      ? evaluatePaymentOcrFlags({
          ocr,
          submittedAmount,
          submittedPaidDate: paidDate,
          todayPH: todayISODate(),
          method: input.method,
          methodConfigs: this.listPaymentMethods(false),
        })
      : [];

    const invoiceLabel = selectedBill
      ? selectedBill.invoiceNumber
      : input.invoiceId === 'advance' || openBills.length === 0
      ? 'Advance payment (no bill yet)'
      : 'Open Bills (Oldest First)';

    const proof: PaymentProof = {
      id: crypto.randomUUID(),
      invoiceId: selectedBill?.id || null,
      invoiceNumber: invoiceLabel,
      tenantId: input.tenantId,
      tenantName: tenant.profile.fullName,
      roomNumber: selectedBill?.roomNumber || tenant.activeLease?.roomNumber || 'Room',
      amount: submittedAmount,
      submittedAmount,
      approvedAmount: null,
      isCorrected: false,
      creditSaved: 0,
      method: input.method,
      referenceNo: cleanRef,
      paidDate,
      proofImageUrl: cleanImageUrl,
      notes: input.notes?.trim() || null,
      status: 'pending',
      adminNotes: null,
      rejectReason: null,
      submittedAt: new Date().toISOString(),
      reviewedBy: null,
      reviewedAt: null,
      paymentId: null,
      ocrText: ocr?.ocrText || null,
      ocrAmount: ocr?.ocrAmount ?? null,
      ocrReference: ocr?.ocrReference ?? null,
      ocrDate: ocr?.ocrDate ?? null,
      ocrTime: ocr?.ocrTime ?? null,
      ocrSender: ocr?.ocrSender ?? null,
      ocrReceiver: ocr?.ocrReceiver ?? null,
      ocrConfidence: ocr?.ocrConfidence ?? null,
      flags,
    };

    if (!this.state.paymentProofs) this.state.paymentProofs = [];
    this.state.paymentProofs.unshift(proof);

    this.addAuditLog({
      actorId: tenant.profile.id,
      action: 'payment_submitted',
      entityType: 'payment_proof',
      entityId: proof.id,
      summary: `${tenant.profile.fullName} submitted ${formatPhp(proof.amount)} via ${proof.method.replace('_', ' ')}${
        cleanRef ? ` (Ref: ${cleanRef})` : ''
      }${!selectedBill && openBills.length === 0 ? ' [Advance payment]' : ''}${
        flags.length > 0 ? ` · Flags: ${flags.map((f) => f.label).join(', ')}` : ''
      }.`,
    });

    const notif: AdminNotification = {
      id: crypto.randomUUID(),
      type: 'payment',
      title: `Pending Payment Review · ${proof.tenantName}`,
      body: `${proof.tenantName} (${proof.roomNumber}) reported ${formatPhp(proof.amount)} via ${proof.method.replace(
        '_',
        ' '
      )}${cleanRef ? ` · Ref ${cleanRef}` : ''}${
        flags.length > 0 ? ` · Check: ${flags.map((f) => f.label).join(', ')}` : ''
      }.`,
      referenceId: proof.id,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.state.notifications.unshift(notif);
    this.persist();
    broadcastNotification('notification', notif);

    return this.listPaymentProofs().find((p) => p.id === proof.id)!;
  }

  reviewPaymentProof(
    proofId: string,
    decision: 'approved' | 'rejected',
    adminUserId: string,
    options?: { amount?: number; adminNotes?: string | null }
  ): { proof: PaymentProof; payment?: Payment; creditMessage?: string | null } {
    if (!this.state.paymentProofs) this.state.paymentProofs = [];
    const proof = this.state.paymentProofs.find((p) => p.id === proofId);
    if (!proof) throw new Error('Payment submission not found.');
    // Lock check: only pending payments can be approved or rejected (prevents double-approval)
    if (proof.status !== 'pending') {
      throw new Error(`This payment was already ${proof.status}.`);
    }

    const noteText = options?.adminNotes?.trim() || null;
    if (decision === 'rejected' && !noteText) {
      throw new Error('Please enter a rejection reason.');
    }

    const now = new Date().toISOString();

    if (decision === 'rejected') {
      proof.status = 'rejected';
      proof.adminNotes = noteText;
      proof.rejectReason = noteText;
      proof.reviewedBy = adminUserId;
      proof.reviewedAt = now;

      this.addAuditLog({
        actorId: adminUserId,
        action: 'payment_rejected',
        entityType: 'payment_proof',
        entityId: proof.id,
        summary: `Rejected ${formatPhp(proof.amount)} submission from ${proof.tenantName || 'boarder'}. Reason: ${noteText}`,
      });
      this.persist();
      return {
        proof: this.listPaymentProofs().find((p) => p.id === proofId)!,
      };
    }

    // Approve & allocate across tenant open bills inside one atomic state update
    const submittedAmount = proof.submittedAmount ?? proof.amount;
    const confirmedAmount =
      options?.amount !== undefined && Number.isFinite(options.amount) && options.amount > 0
        ? options.amount
        : submittedAmount;
    const totalCents = toCents(confirmedAmount);
    if (totalCents <= 0) {
      throw new Error('Approved payment amount must be greater than zero.');
    }

    const tenant = this.listTenants().find((t) => t.tenant.id === proof.tenantId);
    const maxAllowed = Math.max(50000, (tenant?.activeLease?.monthlyRent || 1500) * 3);
    if (totalCents > toCents(maxAllowed)) {
      throw new Error(
        `Approved amount exceeds maximum allowed single payment (${formatPhp(maxAllowed)}).`
      );
    }

    const submittedCents = toCents(submittedAmount);
    const isCorrected = totalCents !== submittedCents;
    const approvedAmount = fromCents(totalCents);

    const paymentId = crypto.randomUUID();
    const { allocations, appliedCents, creditCents, primaryBillId } = this.applyPaymentAllocations(
      proof.tenantId,
      totalCents,
      paymentId,
      now,
      proof.invoiceId,
      adminUserId
    );

    const payment: Payment = {
      id: paymentId,
      tenantId: proof.tenantId,
      invoiceId: primaryBillId,
      amount: approvedAmount,
      submittedAmount,
      approvedAmount,
      isCorrected,
      appliedAmount: fromCents(appliedCents),
      creditAmount: fromCents(creditCents),
      refundedAmount: 0,
      method: proof.method,
      referenceNo: proof.referenceNo || null,
      paidDate: proof.paidDate || isoDateInPH(proof.submittedAt),
      paidAt: now,
      recordedBy: adminUserId,
      status: 'approved',
      proofId: proof.id,
      notes: noteText || proof.notes || null,
    };

    proof.status = 'approved';
    proof.submittedAmount = submittedAmount;
    proof.approvedAmount = approvedAmount;
    proof.amount = approvedAmount;
    proof.isCorrected = isCorrected;
    proof.creditSaved = fromCents(creditCents);
    proof.adminNotes = noteText;
    proof.rejectReason = null;
    proof.reviewedBy = adminUserId;
    proof.reviewedAt = now;
    proof.paymentId = payment.id;

    this.state.payments.unshift(payment);
    const correctionNote = isCorrected
      ? ` [Amount corrected: submitted ${formatPhp(submittedAmount)} → confirmed ${formatPhp(approvedAmount)}]`
      : '';
    const creditMessage =
      creditCents > 0 ? `${formatPhp(fromCents(creditCents))} saved as advance credit.` : null;

    this.addAuditLog({
      actorId: adminUserId,
      action: 'payment_approved',
      entityType: 'payment',
      entityId: payment.id,
      summary: `Approved ${formatPhp(payment.amount)}${correctionNote} (${proof.method.replace('_', ' ')}${
        proof.referenceNo ? `, Ref: ${proof.referenceNo}` : ''
      }) for ${proof.tenantName || 'boarder'}${
        allocations.length > 0 ? ` across ${allocations.length} bill(s)` : ''
      }${creditCents > 0 ? ` · ${formatPhp(fromCents(creditCents))} saved as advance credit` : ''}.`,
    });
    this.persist();

    return {
      proof: this.listPaymentProofs().find((p) => p.id === proofId)!,
      payment: this.listPayments().find((p) => p.id === payment.id)!,
      creditMessage,
    };
  }

  // ---- Announcements ----
  listAnnouncements(includeTenantsOnly = true): Announcement[] {
    const items = (this.state.announcements || [])
      .filter((a) => includeTenantsOnly || (a.audience || 'public') === 'public')
      .map((a) => ({ ...a, audience: a.audience || ('public' as const) }));
    return items.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }

  createAnnouncement(input: {
    title: string;
    body: string;
    category: AnnouncementCategory;
    audience?: AnnouncementAudience;
    isPinned?: boolean;
    photoUrl?: string | null;
  }): Announcement {
    if (!this.state.announcements) this.state.announcements = [];
    const item: Announcement = {
      id: crypto.randomUUID(),
      title: input.title.trim(),
      body: input.body.trim(),
      category: input.category,
      audience: input.audience || 'public',
      isPinned: Boolean(input.isPinned),
      photoUrl: input.photoUrl?.trim() || null,
      createdAt: new Date().toISOString(),
    };
    this.state.announcements.unshift(item);
    this.persist();
    broadcastPublicUpdate('announcements_updated', { action: 'created', id: item.id, ts: Date.now() });
    return item;
  }

  updateAnnouncement(
    id: string,
    patch: Partial<{
      title: string;
      body: string;
      category: AnnouncementCategory;
      audience: AnnouncementAudience;
      isPinned: boolean;
      photoUrl: string | null;
    }>
  ): Announcement {
    const item = (this.state.announcements || []).find((a) => a.id === id);
    if (!item) throw new Error('Announcement not found.');
    if (patch.title !== undefined) item.title = patch.title.trim();
    if (patch.body !== undefined) item.body = patch.body.trim();
    if (patch.category !== undefined) item.category = patch.category;
    if (patch.audience !== undefined) item.audience = patch.audience;
    if (patch.isPinned !== undefined) item.isPinned = patch.isPinned;
    if (patch.photoUrl !== undefined) item.photoUrl = patch.photoUrl?.trim() || null;
    this.persist();
    broadcastPublicUpdate('announcements_updated', { action: 'updated', id, ts: Date.now() });
    return item;
  }

  deleteAnnouncement(id: string): void {
    this.state.announcements = (this.state.announcements || []).filter((a) => a.id !== id);
    this.persist();
    broadcastPublicUpdate('announcements_updated', { action: 'deleted', id, ts: Date.now() });
  }

  // ---- Maintenance Tickets ----
  listTickets(tenantIdFilter?: string): MaintenanceTicket[] {
    const leases = this.listLeases();
    const tenants = this.listTenants();
    const tenantNameMap = new Map(tenants.map((t) => [t.tenant.id, t.profile.fullName]));
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    void leases;

    return this.state.tickets
      .filter((t) => !tenantIdFilter || t.tenantId === tenantIdFilter)
      .map((t) => ({
        ...t,
        tenantName: tenantNameMap.get(t.tenantId) || 'Boarder',
        roomNumber: roomMap.get(t.roomId)?.roomNumber || 'Room',
      }));
  }

  createTicket(input: {
    tenantId: string;
    roomId: string;
    title: string;
    description: string;
    category: TicketCategory;
    priority: TicketPriority;
    photoUrl?: string | null;
  }): MaintenanceTicket {
    // Enforce BR-11: tenant must actively rent the room
    const hasActiveLease = this.state.leases.some(
      (l) => l.tenantId === input.tenantId && l.roomId === input.roomId && l.status === 'active'
    );
    if (!hasActiveLease) {
      throw new Error('Maintenance tickets can only be submitted for a room you actively rent.');
    }

    const ticket: MaintenanceTicket = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      roomId: input.roomId,
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category,
      priority: input.priority,
      status: 'open',
      photoUrl: input.photoUrl?.trim() || null,
      adminNotes: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    this.state.tickets.unshift(ticket);

    // Push instant admin notification
    const room = this.state.rooms.find((r) => r.id === input.roomId);
    const notif: AdminNotification = {
      id: crypto.randomUUID(),
      type: 'ticket',
      title: `New Maintenance Ticket · ${room?.roomNumber || 'Room'}`,
      body: `${ticket.title} (${ticket.priority} priority)`,
      referenceId: ticket.id,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
    this.state.notifications.unshift(notif);
    this.persist();
    broadcastNotification('notification', notif);

    return this.listTickets().find((t) => t.id === ticket.id)!;
  }

  updateTicketAsTenant(
    id: string,
    tenantId: string,
    patch: Partial<{
      title: string;
      description: string;
      category: TicketCategory;
      priority: TicketPriority;
      photoUrl: string | null;
    }>
  ): MaintenanceTicket {
    const ticket = this.state.tickets.find((t) => t.id === id);
    if (!ticket || ticket.tenantId !== tenantId) {
      throw new Error('Ticket not found.');
    }
    if (ticket.status !== 'open') {
      throw new Error('Only open maintenance tickets can be edited.');
    }
    if (patch.title !== undefined) ticket.title = patch.title.trim();
    if (patch.description !== undefined) ticket.description = patch.description.trim();
    if (patch.category !== undefined) ticket.category = patch.category;
    if (patch.priority !== undefined) ticket.priority = patch.priority;
    if (patch.photoUrl !== undefined) ticket.photoUrl = patch.photoUrl?.trim() || null;
    this.persist();
    return this.listTickets().find((t) => t.id === id)!;
  }

  createTicketAsAdmin(input: {
    tenantId: string;
    roomId: string;
    title: string;
    description: string;
    category: TicketCategory;
    priority: TicketPriority;
    status?: TicketStatus;
    photoUrl?: string | null;
    adminNotes?: string | null;
  }): MaintenanceTicket {
    const tenant = this.state.tenants.find((t) => t.id === input.tenantId);
    if (!tenant) throw new Error('Boarder record not found.');
    const room = this.state.rooms.find((r) => r.id === input.roomId);
    if (!room) throw new Error('Room not found.');

    const status = input.status || 'open';
    const ticket: MaintenanceTicket = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      roomId: input.roomId,
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category,
      priority: input.priority,
      status,
      photoUrl: input.photoUrl?.trim() || null,
      adminNotes: input.adminNotes?.trim() || null,
      createdAt: new Date().toISOString(),
      resolvedAt: status === 'resolved' || status === 'closed' ? new Date().toISOString() : null,
    };
    this.state.tickets.unshift(ticket);
    this.persist();
    return this.listTickets().find((t) => t.id === ticket.id)!;
  }

  updateTicketAsAdmin(
    id: string,
    patch: Partial<{
      roomId: string;
      title: string;
      description: string;
      category: TicketCategory;
      status: TicketStatus;
      photoUrl: string | null;
      adminNotes: string | null;
      priority: TicketPriority;
    }>
  ): MaintenanceTicket {
    const ticket = this.state.tickets.find((t) => t.id === id);
    if (!ticket) throw new Error('Ticket not found.');
    if (patch.roomId !== undefined) ticket.roomId = patch.roomId;
    if (patch.title !== undefined) ticket.title = patch.title.trim();
    if (patch.description !== undefined) ticket.description = patch.description.trim();
    if (patch.category !== undefined) ticket.category = patch.category;
    if (patch.photoUrl !== undefined) ticket.photoUrl = patch.photoUrl?.trim() || null;
    if (patch.status !== undefined) {
      ticket.status = patch.status;
      if (patch.status === 'resolved' || patch.status === 'closed') {
        ticket.resolvedAt = ticket.resolvedAt || new Date().toISOString();
      } else {
        ticket.resolvedAt = null;
      }
    }
    if (patch.adminNotes !== undefined) ticket.adminNotes = patch.adminNotes?.trim() || null;
    if (patch.priority !== undefined) ticket.priority = patch.priority;
    this.persist();
    return this.listTickets().find((t) => t.id === id)!;
  }

  deleteTicket(id: string, actorRole: 'admin' | 'user', tenantId?: string): void {
    const ticket = this.state.tickets.find((t) => t.id === id);
    if (!ticket) throw new Error('Maintenance request not found.');
    if (actorRole !== 'admin') {
      if (ticket.tenantId !== tenantId) throw new Error('Not authorized.');
      if (ticket.status !== 'open') throw new Error('Only open maintenance requests can be cancelled.');
      ticket.status = 'cancelled';
      ticket.resolvedAt = new Date().toISOString();
      this.persist();
      return;
    }
    this.state.tickets = this.state.tickets.filter((t) => t.id !== id);
    this.persist();
  }

  // ---- Inquiries, Viewing Appointments, & Reservations + Instant Notifications ----
  listInquiries(): ReservationInquiry[] {
    const roomMap = new Map(this.state.rooms.map((r) => [r.id, r]));
    return this.state.inquiries.map((inq) => {
      const room = inq.roomId ? roomMap.get(inq.roomId) : undefined;
      return {
        ...inq,
        roomNumber: room?.roomNumber || null,
        roomTitle: room?.title || null,
        propertyCategory: room?.propertyCategory || null,
      };
    });
  }

  listInquiriesByEmail(email: string): ReservationInquiry[] {
    const normalized = email.trim().toLowerCase();
    return this.listInquiries().filter((i) => i.email.toLowerCase() === normalized);
  }

  lookupPublicInquiry(referenceCode: string, email: string): PublicInquiryLookup | null {
    const normRef = referenceCode.trim().toUpperCase();
    const normEmail = email.trim().toLowerCase();
    const match = this.listInquiries().find(
      (i) => i.referenceCode.toUpperCase() === normRef && i.email.toLowerCase() === normEmail
    );
    if (!match) return null;
    return {
      referenceCode: match.referenceCode,
      inquiryType: match.inquiryType,
      roomNumber: match.roomNumber || null,
      roomTitle: match.roomTitle || null,
      preferredDate: match.preferredDate,
      preferredTime: match.preferredTime,
      serviceTopic: match.serviceTopic,
      status: match.status,
      adminNotes: match.adminNotes,
      createdAt: match.createdAt,
    };
  }

  createInquiry(
    input: {
      inquiryType: ReservationInquiry['inquiryType'];
      roomId: string | null;
      fullName: string;
      email: string;
      phone: string;
      preferredDate: string | null;
      preferredTime: string | null;
      serviceTopic: string | null;
      message: string;
    },
    emailRecipient: string
  ): ReservationInquiry {
    const room = input.roomId ? this.getRoomById(input.roomId) : undefined;
    if (input.roomId && !room) {
      throw new Error('Selected room was not found.');
    }
    if (room) {
      if (room.status === 'closed') {
        throw new Error(`Room ${room.roomNumber} is currently hidden/closed.`);
      }
      if (room.status === 'maintenance' && input.inquiryType !== 'service_inquiry') {
        throw new Error(`Room ${room.roomNumber} is currently under maintenance and not open for booking.`);
      }
      if (input.inquiryType === 'reservation' && (room.bedsFree ?? 0) <= 0) {
        throw new Error(`Room ${room.roomNumber} is currently full and cannot accept a bed reservation.`);
      }
    }
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const seq = String(this.state.inquirySeq++).padStart(4, '0');
    const referenceCode = `ARC-${ym}-${seq}`;

    const inquiry: ReservationInquiry = {
      id: crypto.randomUUID(),
      referenceCode,
      inquiryType: input.inquiryType,
      roomId: input.roomId,
      fullName: input.fullName.trim(),
      email: input.email.trim(),
      phone: input.phone.trim(),
      preferredDate: input.preferredDate || null,
      preferredTime: input.preferredTime || null,
      serviceTopic: input.serviceTopic?.trim() || null,
      message: input.message.trim(),
      status: 'pending',
      adminNotes: null,
      emailStatus: 'logged_preview',
      emailRecipient,
      createdAt: new Date().toISOString(),
    };

    this.state.inquiries.unshift(inquiry);

    const typeTitle =
      inquiry.inquiryType === 'appointment'
        ? 'New Viewing Appointment'
        : inquiry.inquiryType === 'reservation'
        ? 'New Unit Reservation Request'
        : 'New Service Inquiry';

    const roomSnippet = room ? ` for ${room.roomNumber} (${room.title})` : '';
    const scheduleSnippet = inquiry.preferredDate
      ? ` on ${inquiry.preferredDate}${inquiry.preferredTime ? ' at ' + inquiry.preferredTime : ''}`
      : '';

    const notif: AdminNotification = {
      id: crypto.randomUUID(),
      type: inquiry.inquiryType === 'service_inquiry' ? 'inquiry' : inquiry.inquiryType,
      title: `${typeTitle} · ${referenceCode}`,
      body: `${inquiry.fullName} submitted a ${inquiry.inquiryType.replace('_', ' ')}${roomSnippet}${scheduleSnippet}.`,
      referenceId: inquiry.id,
      isRead: false,
      createdAt: new Date().toISOString(),
    };

    this.state.notifications.unshift(notif);
    this.persist();
    broadcastNotification('notification', notif);
    broadcastNotification('inquiry', this.listInquiries().find((i) => i.id === inquiry.id)!);

    return this.listInquiries().find((i) => i.id === inquiry.id)!;
  }

  updateInquiryEmailResult(
    id: string,
    emailStatus: ReservationInquiry['emailStatus'],
    outboxEntry: Omit<EmailOutboxEntry, 'id' | 'createdAt'>
  ): void {
    const inq = this.state.inquiries.find((i) => i.id === id);
    if (inq) {
      inq.emailStatus = emailStatus;
    }
    this.state.emailOutbox.unshift({
      id: crypto.randomUUID(),
      ...outboxEntry,
      createdAt: new Date().toISOString(),
    });
    this.persist();
  }

  updateInquiryStatus(
    id: string,
    status: ReservationInquiry['status'],
    adminNotes?: string | null
  ): ReservationInquiry {
    return this.updateInquiryAsAdmin(id, { status, adminNotes });
  }

  updateInquiryAsAdmin(
    id: string,
    patch: Partial<{
      inquiryType: ReservationInquiry['inquiryType'];
      roomId: string | null;
      fullName: string;
      email: string;
      phone: string;
      preferredDate: string | null;
      preferredTime: string | null;
      serviceTopic: string | null;
      message: string;
      status: ReservationInquiry['status'];
      adminNotes: string | null;
    }>
  ): ReservationInquiry {
    const inq = this.state.inquiries.find((i) => i.id === id);
    if (!inq) throw new Error('Inquiry not found.');
    if (patch.inquiryType !== undefined) inq.inquiryType = patch.inquiryType;
    if (patch.roomId !== undefined) inq.roomId = patch.roomId;
    if (patch.fullName !== undefined) inq.fullName = patch.fullName.trim();
    if (patch.email !== undefined) inq.email = patch.email.trim();
    if (patch.phone !== undefined) inq.phone = patch.phone.trim();
    if (patch.preferredDate !== undefined) inq.preferredDate = patch.preferredDate || null;
    if (patch.preferredTime !== undefined) inq.preferredTime = patch.preferredTime || null;
    if (patch.serviceTopic !== undefined) inq.serviceTopic = patch.serviceTopic?.trim() || null;
    if (patch.message !== undefined) inq.message = patch.message.trim();
    if (patch.status !== undefined) inq.status = patch.status;
    if (patch.adminNotes !== undefined) inq.adminNotes = patch.adminNotes?.trim() || null;
    this.persist();
    return this.listInquiries().find((i) => i.id === id)!;
  }

  deleteInquiry(id: string): void {
    this.state.inquiries = this.state.inquiries.filter((i) => i.id !== id);
    this.persist();
  }

  cancelInquiryAsTenant(id: string, email: string): void {
    const normEmail = email.trim().toLowerCase();
    const inq = this.state.inquiries.find((i) => i.id === id);
    if (!inq) throw new Error('Inquiry or booking not found.');
    if (inq.email.trim().toLowerCase() !== normEmail) {
      throw new Error('Not authorized to cancel this request.');
    }
    if (inq.status !== 'pending') {
      throw new Error('Only pending inquiries or bookings can be cancelled.');
    }
    this.state.inquiries = this.state.inquiries.filter((i) => i.id !== id);
    this.persist();
  }

  // ---- Notifications & Email Outbox ----
  listNotifications(): AdminNotification[] {
    return [...this.state.notifications];
  }

  markNotificationRead(id: string): void {
    const notif = this.state.notifications.find((n) => n.id === id);
    if (notif) {
      notif.isRead = true;
      this.persist();
    }
  }

  markAllNotificationsRead(): void {
    for (const n of this.state.notifications) {
      n.isRead = true;
    }
    this.persist();
  }

  listTenantNotifications(tenantId: string): TenantNotification[] {
    return (this.state.tenantNotifications || [])
      .filter((n) => n.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markAllTenantNotificationsRead(tenantId: string): void {
    for (const n of this.state.tenantNotifications || []) {
      if (n.tenantId === tenantId) n.isRead = true;
    }
    this.persist();
  }

  listEmailOutbox(): EmailOutboxEntry[] {
    return [...this.state.emailOutbox];
  }

  // ---- Dashboard KPIs & Reports ----
  getDashboardKpis(): DashboardKPIs {
    const todayStr = todayISODate();
    const in30Days = addDaysISO(todayStr, 30);
    const monthPrefix = todayStr.slice(0, 7);

    const activeRooms = this.listRooms(false); // Excludes archived ('closed') rooms
    const totalRooms = activeRooms.length;
    const totalBeds = activeRooms.reduce((sum, r) => sum + r.capacity, 0);
    const activeLeases = this.state.leases.filter((l) => l.status === 'active').length;
    const occupiedBeds = activeRooms.reduce((sum, r) => sum + (r.occupants || 0), 0);
    const vacantBeds = Math.max(0, totalBeds - occupiedBeds);
    const occupancyRate = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;
    const leasesExpiring30d = this.state.leases.filter(
      (l) => l.status === 'active' && l.endDate <= in30Days
    ).length;

    const computedInvoices = this.listInvoices();
    const unpaidList = computedInvoices.filter((i) =>
      ['unpaid', 'partial', 'for_verification', 'overdue'].includes(i.paymentStatus)
    );
    const outstandingBalance = fromCents(
      unpaidList.reduce((sum, i) => sum + toCents(i.balance), 0)
    );
    const unpaidInvoicesCount = unpaidList.length;
    const overdueInvoices = computedInvoices.filter((i) => i.paymentStatus === 'overdue').length;

    const activePayments = this.state.payments.filter((p) => p.status !== 'voided');

    const collectedThisMonth = fromCents(
      activePayments
        .filter((p) => isoDateInPH(p.paidAt).startsWith(monthPrefix))
        .reduce((sum, p) => sum + toCents(p.amount), 0)
    );

    const openTickets = this.state.tickets.filter(
      (t) => t.status === 'open' || t.status === 'in_progress'
    ).length;
    const pendingInquiries = this.state.inquiries.filter((i) => i.status === 'pending').length;
    const pendingApplications = (this.state.applications || []).filter(
      (a) => a.status === 'pending'
    ).length;
    const pendingProofs = (this.state.paymentProofs || []).filter((p) => p.status === 'pending').length;

    const [ty, tm] = todayStr.split('-').map(Number);
    const monthlyRevenue: { month: string; amount: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ty, tm - 1 - i, 1));
      const ym = d.toISOString().slice(0, 7);
      const label = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
      const amount = fromCents(
        activePayments
          .filter((p) => isoDateInPH(p.paidAt).startsWith(ym))
          .reduce((sum, p) => sum + toCents(p.amount), 0)
      );
      monthlyRevenue.push({ month: label, amount });
    }

    return {
      totalRooms,
      totalBeds,
      occupiedBeds,
      vacantBeds,
      occupancyRate,
      activeLeases,
      leasesExpiring30d,
      outstandingBalance,
      unpaidInvoicesCount,
      overdueInvoices,
      collectedThisMonth,
      openTickets,
      pendingInquiries,
      pendingApplications,
      pendingProofs,
      monthlyRevenue,
    };
  }

  getReports(fromDate?: string | null, toDate?: string | null): ReportSummary {
    const activeRooms = this.listRooms(false); // Exclude archived rooms
    const totalBeds = activeRooms.reduce((sum, r) => sum + r.capacity, 0);
    const occupiedBeds = activeRooms.reduce((sum, r) => sum + (r.occupants || 0), 0);
    const vacantBeds = Math.max(0, totalBeds - occupiedBeds);
    const occupancyRate = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;

    const allPayments = this.listPayments().filter((p) => p.status !== 'voided');
    const filteredPayments = allPayments.filter((p) => {
      const paidDate = isoDateInPH(p.paidAt);
      if (fromDate && paidDate < fromDate) return false;
      if (toDate && paidDate > toDate) return false;
      return true;
    });
    const totalCollected = fromCents(
      filteredPayments.reduce((sum, p) => sum + toCents(p.amount), 0)
    );

    const unpaidBillsList = this.listInvoices().filter((inv) =>
      ['unpaid', 'partial', 'for_verification', 'overdue'].includes(inv.paymentStatus)
    );
    const totalUnpaid = fromCents(
      unpaidBillsList.reduce((sum, b) => sum + toCents(b.balance), 0)
    );

    return {
      occupancy: {
        totalRooms: activeRooms.length,
        totalBeds,
        occupiedBeds,
        vacantBeds,
        occupancyRate,
        rooms: activeRooms.map((r) => ({
          id: r.id,
          roomNumber: r.roomNumber,
          title: r.title,
          status: r.status,
          capacity: r.capacity,
          occupants: r.occupants || 0,
          bedsFree: r.bedsFree || 0,
          monthlyRate: r.monthlyRate,
        })),
      },
      collections: {
        fromDate: fromDate || null,
        toDate: toDate || null,
        totalCollected,
        payments: filteredPayments,
      },
      unpaidBills: {
        totalUnpaid,
        bills: unpaidBillsList,
      },
    };
  }

  exportBackupSnapshot() {
    const sanitizedProfiles = this.state.profiles.map((p) => ({
      id: p.id,
      fullName: p.fullName,
      email: p.email,
      phone: p.phone,
      avatarUrl: p.avatarUrl || null,
      birthdate: p.birthdate || null,
      address: p.address || null,
      role: p.role,
      isActive: p.isActive !== false,
      acceptedTermsAt: p.acceptedTermsAt || null,
      createdAt: p.createdAt,
      lastLoginAt: p.lastLoginAt || null,
    }));
    return {
      exportedAt: new Date().toISOString(),
      application: this.getSettings().businessName,
      location: this.getSettings().address,
      settings: this.getSettings(),
      profiles: sanitizedProfiles,
      dormitelles: this.state.dormitelles || [],
      tenants: this.state.tenants,
      rooms: this.state.rooms,
      utilities: this.state.utilities,
      roomUtilities: this.state.roomUtilities,
      applications: this.state.applications || [],
      leases: this.state.leases,
      occupancies: this.state.occupancies || [],
      moveOutRequests: this.state.moveOutRequests || [],
      invoices: this.state.invoices,
      electricityPeriods: this.state.electricityPeriods || [],
      rentRunLogs: this.state.rentRunLogs || [],
      payments: this.state.payments,
      paymentAllocations: this.state.paymentAllocations || [],
      paymentProofs: this.state.paymentProofs || [],
      paymentMethods: this.state.paymentMethods || [],
      auditLogs: this.state.auditLogs || [],
      tenantCredits: this.state.tenantCredits || {},
      tickets: this.state.tickets,
      inquiries: this.state.inquiries,
      announcements: this.state.announcements || [],
    };
  }
}

export const store = new DormitoryStore();
