import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  BarChart3,
  Bell,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CreditCard,
  DoorOpen,
  Download,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Pin,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  Users,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type {
  AdminNotification,
  AdminTwoFactorStatus,
  Announcement,
  AnnouncementAudience,
  AnnouncementCategory,
  ApplicationStatus,
  AuditLogEntry,
  AuthSession,
  DashboardKPIs,
  DataIntegrityReport,
  Dormitelle,
  DormitelleStatus,
  DormitorySettings,
  ElectricityPeriod,
  ElectricitySplitMode,
  Invoice,
  Lease,
  ListingType,
  MaintenanceTicket,
  MoveOutRequest,
  Payment,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentProof,
  PropertyCategory,
  RateBasis,
  RentRunLog,
  ReportSummary,
  Room,
  RoomApplication,
  RoomStatus,
  RoomType,
  TenantWithDetails,
  TicketStatus,
  Utility,
} from '../types';
import {
  apiRequest,
  categoryLabel,
  evaluateAdminPasswordStrength,
  formatDatePH,
  formatPeso,
  isUnder18PH,
  paymentMethodLabel,
  roomRateSuffix,
  roomTypeLabel,
  todayPH,
} from '../lib/api';
import { DEFAULT_MAP_COORDS, getAppName, getPreRegCodePrefix } from '../lib/config';
import {
  formatSupabaseAuthError,
  signOutSupabase,
  startSupabaseGoogleOAuth,
} from '../lib/supabase';
import { BrandMark } from './BrandMark';
import { ConfirmDialog } from './ConfirmDialog';
import { PaginationControls } from './PaginationControls';
import { PropertyMap } from './PropertyMap';
import { ProtectedProofViewer } from './ProtectedProofViewer';
import {
  getApplicationStatusBadge,
  getBillStatusBadge,
  getProofStatusBadge,
  getRoomStatusBadge,
  getTicketStatusBadge,
  StatusBadge,
} from './StatusBadge';

type AdminSection =
  | 'dashboard'
  | 'tenants'
  | 'bills'
  | 'payments'
  | 'payment_settings'
  | 'applications'
  | 'rooms'
  | 'maintenance'
  | 'announcements'
  | 'reports'
  | 'settings';

const PAGE_SIZE = 10;

interface AdminConsoleProps {
  initialSession?: AuthSession | null;
  onNavigate?: (to: string) => void;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  onConfirm: (reason?: string) => Promise<void>;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value == null ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function AdminConsole({ initialSession = null, onNavigate }: AdminConsoleProps) {
  const [session, setSession] = useState<AuthSession | null>(initialSession);

  // Admin Login / Bootstrap State
  const [authStatus, setAuthStatus] = useState<{
    needsBootstrap: boolean;
    envManaged: boolean;
    adminEmailConfigured?: boolean;
  } | null>(null);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginFullName, setLoginFullName] = useState(`${getAppName()} Administrator`);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginConfirmPassword, setLoginConfirmPassword] = useState('');
  const [loginTotpCode, setLoginTotpCode] = useState('');
  const [loginRequires2FA, setLoginRequires2FA] = useState(false);
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [googleAuthBusy, setGoogleAuthBusy] = useState(false);
  const [externalGoogleUrl, setExternalGoogleUrl] = useState<string | null>(null);

  // Navigation & Global UI Feedback
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [liveToast, setLiveToast] = useState<AdminNotification | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  // Domain Data
  const [kpis, setKpis] = useState<DashboardKPIs | null>(null);
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [settings, setSettings] = useState<DormitorySettings | null>(null);
  const [applications, setApplications] = useState<RoomApplication[]>([]);
  const [dormitelles, setDormitelles] = useState<Dormitelle[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [utilities, setUtilities] = useState<Utility[]>([]);
  const [tenants, setTenants] = useState<TenantWithDetails[]>([]);
  const [leases, setLeases] = useState<Lease[]>([]);
  const [moveOutRequests, setMoveOutRequests] = useState<MoveOutRequest[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [paymentProofs, setPaymentProofs] = useState<PaymentProof[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [tickets, setTickets] = useState<MaintenanceTicket[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [reports, setReports] = useState<ReportSummary | null>(null);

  // 1. Applications State
  const [appStatusFilter, setAppStatusFilter] = useState<'all' | ApplicationStatus>('all');
  const [appSearch, setAppSearch] = useState('');
  const [appPage, setAppPage] = useState(1);
  const [reviewingApp, setReviewingApp] = useState<RoomApplication | null>(null);
  const [approveMoveInDate, setApproveMoveInDate] = useState(todayPH());

  // 2. Payments, Bills & Payment Settings State
  const [paymentTab, setPaymentTab] = useState<'pending' | 'approved' | 'rejected' | 'voided' | 'audit'>('pending');
  const [paymentSearch, setPaymentSearch] = useState('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<'all' | PaymentMethod>('all');
  const [viewingProof, setViewingProof] = useState<PaymentProof | null>(null);
  const [proofConfirmAmount, setProofConfirmAmount] = useState<string>('');
  const [cashModalOpen, setCashModalOpen] = useState(false);
  const [cashTenantId, setCashTenantId] = useState('');
  const [cashAmount, setCashAmount] = useState('');
  const [cashPaidDate, setCashPaidDate] = useState(todayPH());
  const [cashNotes, setCashNotes] = useState('');
  const [cashSaving, setCashSaving] = useState(false);
  const [ledgerBill, setLedgerBill] = useState<Invoice | null>(null);
  const [methodDrafts, setMethodDrafts] = useState<Record<string, PaymentMethodConfig>>({});
  const [qrUploadingId, setQrUploadingId] = useState<string | null>(null);
  const [methodSavingId, setMethodSavingId] = useState<string | null>(null);

  const [billSearch, setBillSearch] = useState('');
  const [billFilter, setBillFilter] = useState<'all' | 'unpaid' | 'for_verification' | 'overdue' | 'paid' | 'void'>('all');
  const [billPage, setBillPage] = useState(1);
  const [paymentPage, setPaymentPage] = useState(1);
  const [createBillOpen, setCreateBillOpen] = useState(false);
  const [createBillMode, setCreateBillMode] = useState<'single' | 'batch'>('single');
  const [billLeaseId, setBillLeaseId] = useState('');
  const [billMonth, setBillMonth] = useState(todayPH().slice(0, 7));
  const [billDueDate, setBillDueDate] = useState(todayPH());
  const [billRent, setBillRent] = useState(0);
  const [billWater, setBillWater] = useState(0);
  const [billElectricity, setBillElectricity] = useState(0);
  const [billOther, setBillOther] = useState(0);
  const [billNotes, setBillNotes] = useState('');
  const [billSaving, setBillSaving] = useState(false);
  const [editingBill, setEditingBill] = useState<Invoice | null>(null);
  const [editBillDueDate, setEditBillDueDate] = useState('');
  const [editBillRent, setEditBillRent] = useState(0);
  const [editBillWater, setEditBillWater] = useState(0);
  const [editBillElectricity, setEditBillElectricity] = useState(0);
  const [editBillOther, setEditBillOther] = useState(0);
  const [editBillNotes, setEditBillNotes] = useState('');
  const [editBillStatus, setEditBillStatus] = useState<'issued' | 'void'>('issued');
  const [editBillSaving, setEditBillSaving] = useState(false);

  // Automatic Monthly Rent & Electricity Split State
  const [rentRunLogs, setRentRunLogs] = useState<RentRunLog[]>([]);
  const [rentGenPeriod, setRentGenPeriod] = useState(todayPH().slice(0, 7));
  const [rentGenTenantId, setRentGenTenantId] = useState('all');
  const [expandedRentRunIds, setExpandedRentRunIds] = useState<string[]>([]);
  const [rentGenBusy, setRentGenBusy] = useState(false);
  const [rentGenSummary, setRentGenSummary] = useState<string | null>(null);
  const [electricityPeriods, setElectricityPeriods] = useState<ElectricityPeriod[]>([]);
  const [elecRoomId, setElecRoomId] = useState('');
  const [elecPeriod, setElecPeriod] = useState(todayPH().slice(0, 7));
  const [elecInputMode, setElecInputMode] = useState<'total' | 'meter'>('total');
  const [elecSplitMode, setElecSplitMode] = useState<ElectricitySplitMode>('equal');
  const [elecTotalAmount, setElecTotalAmount] = useState('');
  const [elecPrevReading, setElecPrevReading] = useState('');
  const [elecCurrReading, setElecCurrReading] = useState('');
  const [elecRatePerKwh, setElecRatePerKwh] = useState('');
  const [elecPreview, setElecPreview] = useState<ElectricityPeriod | null>(null);
  const [elecPreviewBusy, setElecPreviewBusy] = useState(false);
  const [elecPublishBusy, setElecPublishBusy] = useState(false);

  // 3. Boarders State
  const [tenantFilter, setTenantFilter] = useState<'all' | 'Active' | 'Moved out' | 'Registered'>('all');
  const [tenantCategoryFilter, setTenantCategoryFilter] = useState<'all' | PropertyCategory>('all');
  const [tenantUnpaidOnly, setTenantUnpaidOnly] = useState(false);
  const [tenantSearch, setTenantSearch] = useState('');
  const [tenantPage, setTenantPage] = useState(1);
  const [viewingTenant, setViewingTenant] = useState<TenantWithDetails | null>(null);
  const [addTenantOpen, setAddTenantOpen] = useState(false);
  const [newTenantFirstName, setNewTenantFirstName] = useState('');
  const [newTenantLastName, setNewTenantLastName] = useState('');
  const [newTenantEmail, setNewTenantEmail] = useState('');
  const [newTenantPhone, setNewTenantPhone] = useState('');
  const [newTenantSchool, setNewTenantSchool] = useState('');
  const [newTenantEmName, setNewTenantEmName] = useState('');
  const [newTenantEmPhone, setNewTenantEmPhone] = useState('');
  const [newTenantPassword, setNewTenantPassword] = useState('');
  const [newTenantRoomId, setNewTenantRoomId] = useState('');
  const [newTenantMoveInDate, setNewTenantMoveInDate] = useState(todayPH());
  const [newTenantMonthlyRent, setNewTenantMonthlyRent] = useState('');
  const [tenantSaving, setTenantSaving] = useState(false);
  const [assignLeaseRoomId, setAssignLeaseRoomId] = useState('');
  const [assignLeaseStart, setAssignLeaseStart] = useState(todayPH());
  const [assignLeaseEnd, setAssignLeaseEnd] = useState('');
  const [assignLeaseRent, setAssignLeaseRent] = useState(0);
  const [assignLeaseDeposit, setAssignLeaseDeposit] = useState(0);
  const [assignLeaseBusy, setAssignLeaseBusy] = useState(false);
  const [resetPwModalTenant, setResetPwModalTenant] = useState<TenantWithDetails | null>(null);
  const [resetPwValue, setResetPwValue] = useState('');
  const [resetPwBusy, setResetPwBusy] = useState(false);
  const [refundFormOpen, setRefundFormOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundNotes, setRefundNotes] = useState('');
  const [refundSaving, setRefundSaving] = useState(false);
  const [createdTenantCodeBanner, setCreatedTenantCodeBanner] = useState<{
    fullName: string;
    code: string;
  } | null>(null);
  const [copiedCodeValue, setCopiedCodeValue] = useState<string | null>(null);
  const [regeneratingCodeId, setRegeneratingCodeId] = useState<string | null>(null);

  // 4. Dormitelles & Rooms State
  const [selectedDormitelleId, setSelectedDormitelleId] = useState<string>('all');
  const [roomSearch, setRoomSearch] = useState('');
  const [roomCategoryFilter, setRoomCategoryFilter] = useState<'all' | PropertyCategory>('all');
  const [roomStatusFilter, setRoomStatusFilter] = useState<
    'all' | 'available' | 'full' | 'maintenance' | 'closed'
  >('all');
  const [roomPage, setRoomPage] = useState(1);
  const [dormitelleModalOpen, setDormitelleModalOpen] = useState(false);
  const [editingDormitelleId, setEditingDormitelleId] = useState<string | null>(null);
  const [dormListingType, setDormListingType] = useState<ListingType>('dormitory');
  const [dormName, setDormName] = useState('');
  const [dormCategory, setDormCategory] = useState<PropertyCategory>('boarding_house');
  const [dormRateBasis, setDormRateBasis] = useState<RateBasis>('per_head');
  const [dormDefaultRate, setDormDefaultRate] = useState(1500);
  const [dormDefaultCapacity, setDormDefaultCapacity] = useState(4);
  const [dormDefaultDeposit, setDormDefaultDeposit] = useState(1500);
  const [dormStatus, setDormStatus] = useState<DormitelleStatus>('active');
  const [dormAddress, setDormAddress] = useState('');
  const [dormLat, setDormLat] = useState(DEFAULT_MAP_COORDS.latitude);
  const [dormLng, setDormLng] = useState(DEFAULT_MAP_COORDS.longitude);
  const [dormDesc, setDormDesc] = useState('');
  const [dormPhotoUrl, setDormPhotoUrl] = useState('');
  const [dormPhotoUploading, setDormPhotoUploading] = useState(false);
  const [dormSaving, setDormSaving] = useState(false);
  const pendingRoomUploadsRef = useRef<Set<string>>(new Set());
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [roomDormitelleId, setRoomDormitelleId] = useState('');
  const [roomNumber, setRoomNumber] = useState('');
  const [roomTitle, setRoomTitle] = useState('');
  const [propertyCategory, setPropertyCategory] = useState<PropertyCategory>('boarding_house');
  const [roomType, setRoomType] = useState<RoomType>('bedspace');
  const [floor, setFloor] = useState(1);
  const [capacity, setCapacity] = useState(4);
  const [monthlyRate, setMonthlyRate] = useState(1500);
  const [rateBasis, setRateBasis] = useState<RateBasis>('per_head');
  const [securityDeposit, setSecurityDeposit] = useState(1500);
  const [manualOccupants, setManualOccupants] = useState(0);
  const [roomStatus, setRoomStatus] = useState<RoomStatus>('operational');
  const [roomAddress, setRoomAddress] = useState('');
  const [roomLat, setRoomLat] = useState(DEFAULT_MAP_COORDS.latitude);
  const [roomLng, setRoomLng] = useState(DEFAULT_MAP_COORDS.longitude);
  const [roomDesc, setRoomDesc] = useState('');
  const [roomPhotoUrl, setRoomPhotoUrl] = useState('');
  const [roomPhotoUploading, setRoomPhotoUploading] = useState(false);
  const [roomUtilityDraft, setRoomUtilityDraft] = useState<
    Record<string, { enabled: boolean; isIncluded: boolean; extraFee: number }>
  >({});
  const [newUtilityName, setNewUtilityName] = useState('');
  const [addingUtility, setAddingUtility] = useState(false);
  const [roomSaving, setRoomSaving] = useState(false);

  // 5. Maintenance State
  const [ticketFilter, setTicketFilter] = useState<'all' | 'open' | 'in_progress' | 'resolved' | 'cancelled'>('all');
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketPage, setTicketPage] = useState(1);
  const [editingTicket, setEditingTicket] = useState<MaintenanceTicket | null>(null);
  const [ticketStatusDraft, setTicketStatusDraft] = useState<TicketStatus | 'cancelled'>('open');
  const [ticketNotesDraft, setTicketNotesDraft] = useState('');
  const [ticketSaving, setTicketSaving] = useState(false);

  // 6. Announcements State
  const [annPage, setAnnPage] = useState(1);
  const [annModalOpen, setAnnModalOpen] = useState(false);
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annCategory, setAnnCategory] = useState<AnnouncementCategory>('general');
  const [annAudience, setAnnAudience] = useState<AnnouncementAudience>('public');
  const [annPinned, setAnnPinned] = useState(false);
  const [annPhotoUrl, setAnnPhotoUrl] = useState('');
  const [annPhotoUploading, setAnnPhotoUploading] = useState(false);
  const [annSaving, setAnnSaving] = useState(false);

  // 7. Reports State
  const [reportTab, setReportTab] = useState<'occupancy' | 'collections' | 'unpaid'>('occupancy');
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportOccupancyPage, setReportOccupancyPage] = useState(1);
  const [reportCollectionPage, setReportCollectionPage] = useState(1);
  const [reportUnpaidPage, setReportUnpaidPage] = useState(1);

  // 8. Settings State
  const [settingsBusinessName, setSettingsBusinessName] = useState('');
  const [settingsAddress, setSettingsAddress] = useState('');
  const [settingsContact, setSettingsContact] = useState('');
  const [settingsEmail, setSettingsEmail] = useState('');
  const [settingsPaymentInstr, setSettingsPaymentInstr] = useState('');
  const [settingsDueDay, setSettingsDueDay] = useState(5);
  const [settingsHouseRules, setSettingsHouseRules] = useState('');
  const [settingsHeroPhotoUrl, setSettingsHeroPhotoUrl] = useState('');
  const [settingsHeroUploading, setSettingsHeroUploading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [adminCurrPw, setAdminCurrPw] = useState('');
  const [adminNewPw, setAdminNewPw] = useState('');
  const [adminConfirmPw, setAdminConfirmPw] = useState('');
  const [showAdminNewPw, setShowAdminNewPw] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<DataIntegrityReport | null>(null);
  const [integrityBusy, setIntegrityBusy] = useState(false);
  const [twoFactorStatus, setTwoFactorStatus] = useState<AdminTwoFactorStatus | null>(null);
  const [twoFactorSetup, setTwoFactorSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [twoFactorCodeInput, setTwoFactorCodeInput] = useState('');
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);

  function showSuccess(msg: string) {
    setActionError(null);
    setActionToast(msg);
    setTimeout(() => setActionToast(null), 4000);
  }

  function showError(msg: string) {
    setActionToast(null);
    setActionError(msg);
  }

  useEffect(() => {
    let cancelled = false;

    apiRequest<{ needsBootstrap: boolean; envManaged: boolean; adminEmailConfigured?: boolean }>(
      '/api/auth/admin/status'
    )
      .then((res) => {
        if (!cancelled) {
          setAuthStatus(res);
        }
      })
      .catch(() => {
        if (!cancelled) setAuthStatus({ needsBootstrap: false, envManaged: false });
      });

    apiRequest<AuthSession>('/api/auth/me?scope=admin')
      .then((res) => {
        if (!cancelled && res.user?.role === 'admin') {
          setSession(res);
        }
      })
      .catch(() => {
        // Not signed in as admin yet
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const loadReports = useCallback(
    async (token: string, fromDate = reportFrom, toDate = reportTo) => {
      setReportBusy(true);
      try {
        const params = new URLSearchParams();
        if (fromDate) params.set('from', fromDate);
        if (toDate) params.set('to', toDate);
        const query = params.toString() ? `?${params.toString()}` : '';
        const res = await apiRequest<{ reports: ReportSummary }>(`/api/admin/reports${query}`, {
          token,
        });
        setReports(res.reports);
      } catch (err) {
        showError((err as Error).message);
      } finally {
        setReportBusy(false);
      }
    },
    [reportFrom, reportTo]
  );

  const loadAllAdminData = useCallback(
    async (token: string) => {
      try {
        const [
          dash,
          sett,
          apps,
          dorms,
          rms,
          utils,
          tens,
          lses,
          invs,
          tks,
          anns,
          reps,
          rentRunsRes,
          elecRes,
          twoFactorRes,
        ] = await Promise.all([
          apiRequest<{ kpis: DashboardKPIs; notifications: AdminNotification[] }>(
            '/api/admin/dashboard',
            { token }
          ),
          apiRequest<{ settings: DormitorySettings }>('/api/admin/settings', { token }),
          apiRequest<{ applications: RoomApplication[] }>('/api/admin/applications', { token }),
          apiRequest<{ dormitelles: Dormitelle[] }>('/api/admin/dormitelles', { token }),
          apiRequest<{ rooms: Room[] }>('/api/admin/rooms', { token }),
          apiRequest<{ utilities: Utility[] }>('/api/admin/utilities', { token }),
          apiRequest<{ tenants: TenantWithDetails[] }>('/api/admin/tenants', { token }),
          apiRequest<{ leases: Lease[]; moveOutRequests?: MoveOutRequest[] }>('/api/admin/leases', {
            token,
          }),
          apiRequest<{
            invoices: Invoice[];
            payments: Payment[];
            paymentProofs?: PaymentProof[];
            paymentMethods?: PaymentMethodConfig[];
            auditLogs?: AuditLogEntry[];
          }>('/api/admin/invoices', { token }),
          apiRequest<{ tickets: MaintenanceTicket[] }>('/api/admin/tickets', { token }),
          apiRequest<{ announcements: Announcement[] }>('/api/admin/announcements', { token }),
          apiRequest<{ reports: ReportSummary }>('/api/admin/reports', { token }),
          apiRequest<{ rentRunLogs: RentRunLog[] }>('/api/admin/rent-runs', { token }),
          apiRequest<{ electricityPeriods: ElectricityPeriod[] }>('/api/admin/electricity-periods', {
            token,
          }),
          apiRequest<{ twoFactor: AdminTwoFactorStatus }>('/api/admin/2fa/status', { token }),
        ]);

        setKpis(dash.kpis);
        setNotifications(dash.notifications);
        setSettings(sett.settings);
        setSettingsBusinessName(sett.settings.businessName);
        setSettingsAddress(sett.settings.address);
        setSettingsContact(sett.settings.contactNumber);
        setSettingsEmail(sett.settings.email);
        setSettingsPaymentInstr(sett.settings.paymentInstructions);
        setSettingsDueDay(sett.settings.dueDay);
        setSettingsHouseRules(sett.settings.houseRules);
        setSettingsHeroPhotoUrl(sett.settings.heroPhotoUrl || '');
        setApplications(apps.applications);
        setDormitelles(dorms.dormitelles);
        setRooms(rms.rooms);
        setElecRoomId((prev) => prev || rms.rooms.find((r) => r.status !== 'closed')?.id || '');
        setUtilities(utils.utilities);
        setTenants(tens.tenants);
        setLeases(lses.leases);
        setMoveOutRequests(lses.moveOutRequests || []);
        setInvoices(invs.invoices);
        setPayments(invs.payments);
        setPaymentProofs(invs.paymentProofs || []);
        const methods = invs.paymentMethods || [];
        setPaymentMethods(methods);
        setMethodDrafts((prev) => {
          const next: Record<string, PaymentMethodConfig> = {};
          for (const m of methods) {
            next[m.id] = prev[m.id] ? { ...m, ...prev[m.id] } : { ...m };
          }
          return next;
        });
        setAuditLogs(invs.auditLogs || []);
        setTickets(tks.tickets);
        setAnnouncements(anns.announcements);
        setReports(reps.reports);
        setRentRunLogs(rentRunsRes.rentRunLogs || []);
        setElectricityPeriods(elecRes.electricityPeriods || []);
        setTwoFactorStatus(twoFactorRes.twoFactor);
      } catch (err) {
        const msg = (err as Error).message || '';
        if (
          msg.includes('expired') ||
          msg.includes('Authentication required') ||
          msg.includes('Admin privileges')
        ) {
          setSession(null);
          setAuthError('Your admin session expired. Please log in again.');
          return;
        }
        setActionError(msg);
      }
    },
    [setSession]
  );

  useEffect(() => {
    if (!session) return;
    void loadAllAdminData(session.token);
  }, [session, loadAllAdminData]);

  // Real-time SSE notifications listener
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();

    async function connectStream() {
      try {
        const res = await fetch('/api/admin/notifications/stream', {
          headers: { Authorization: `Bearer ${session!.token}` },
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() || '';

          for (const chunk of chunks) {
            const lines = chunk.split('\n');
            let eventName = 'message';
            let dataRaw = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
            }
            if (!dataRaw) continue;
            if (eventName === 'notification') {
              const notif = JSON.parse(dataRaw) as AdminNotification;
              setNotifications((prev) => [notif, ...prev]);
              setLiveToast(notif);
              void loadAllAdminData(session!.token);
            }
          }
        }
      } catch {
        // stream closed on sign-out or unmount
      }
    }

    void connectStream();
    return () => controller.abort();
  }, [session, loadAllAdminData]);

  // Sync viewingTenant if tenants list refreshes
  useEffect(() => {
    if (!viewingTenant) return;
    const fresh = tenants.find((t) => t.tenant.id === viewingTenant.tenant.id);
    if (fresh) setViewingTenant(fresh);
  }, [tenants, viewingTenant]);

  const bootstrapPwStrength = useMemo(
    () => evaluateAdminPasswordStrength(loginPassword),
    [loginPassword]
  );
  const adminNewPwStrength = useMemo(
    () => evaluateAdminPasswordStrength(adminNewPw),
    [adminNewPw]
  );

  const unreadNotifCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const pendingApplicationsList = useMemo(
    () => applications.filter((a) => a.status === 'pending'),
    [applications]
  );
  const pendingProofsList = useMemo(
    () => paymentProofs.filter((p) => p.status === 'pending'),
    [paymentProofs]
  );
  const overdueBillsList = useMemo(
    () => invoices.filter((i) => i.paymentStatus === 'overdue'),
    [invoices]
  );
  const pendingMoveOuts = useMemo(
    () => moveOutRequests.filter((m) => m.status === 'pending'),
    [moveOutRequests]
  );

  const activeLeases = useMemo(
    () => leases.filter((l) => l.status === 'active'),
    [leases]
  );

  // Filtered & paginated lists
  const filteredApplications = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    return applications.filter((app) => {
      if (appStatusFilter !== 'all' && app.status !== appStatusFilter) return false;
      if (!q) return true;
      return (
        (app.applicantName || '').toLowerCase().includes(q) ||
        (app.applicantEmail || '').toLowerCase().includes(q) ||
        (app.roomNumber || '').toLowerCase().includes(q) ||
        (app.roomTitle || '').toLowerCase().includes(q)
      );
    });
  }, [applications, appStatusFilter, appSearch]);

  const pagedApplications = useMemo(() => {
    const start = (appPage - 1) * PAGE_SIZE;
    return filteredApplications.slice(start, start + PAGE_SIZE);
  }, [filteredApplications, appPage]);

  const approvedPaymentsList = useMemo(
    () => payments.filter((p) => p.status !== 'voided'),
    [payments]
  );
  const voidedPaymentsList = useMemo(
    () => payments.filter((p) => p.status === 'voided'),
    [payments]
  );
  const rejectedProofsList = useMemo(
    () => paymentProofs.filter((p) => p.status === 'rejected'),
    [paymentProofs]
  );

  const filteredPendingProofs = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return pendingProofsList.filter((p) => {
      if (paymentMethodFilter !== 'all' && p.method !== paymentMethodFilter) return false;
      if (!q) return true;
      return (
        (p.tenantName || '').toLowerCase().includes(q) ||
        (p.invoiceNumber || '').toLowerCase().includes(q) ||
        (p.referenceNo || '').toLowerCase().includes(q) ||
        (p.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [pendingProofsList, paymentSearch, paymentMethodFilter]);

  const filteredRejectedProofs = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return rejectedProofsList.filter((p) => {
      if (paymentMethodFilter !== 'all' && p.method !== paymentMethodFilter) return false;
      if (!q) return true;
      return (
        (p.tenantName || '').toLowerCase().includes(q) ||
        (p.invoiceNumber || '').toLowerCase().includes(q) ||
        (p.referenceNo || '').toLowerCase().includes(q)
      );
    });
  }, [rejectedProofsList, paymentSearch, paymentMethodFilter]);

  const filteredApprovedPayments = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return approvedPaymentsList.filter((p) => {
      if (paymentMethodFilter !== 'all' && p.method !== paymentMethodFilter) return false;
      if (!q) return true;
      return (
        (p.tenantName || '').toLowerCase().includes(q) ||
        (p.invoiceNumber || '').toLowerCase().includes(q) ||
        (p.referenceNo || '').toLowerCase().includes(q) ||
        (p.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [approvedPaymentsList, paymentSearch, paymentMethodFilter]);

  const filteredVoidedPayments = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return voidedPaymentsList.filter((p) => {
      if (paymentMethodFilter !== 'all' && p.method !== paymentMethodFilter) return false;
      if (!q) return true;
      return (
        (p.tenantName || '').toLowerCase().includes(q) ||
        (p.invoiceNumber || '').toLowerCase().includes(q) ||
        (p.referenceNo || '').toLowerCase().includes(q)
      );
    });
  }, [voidedPaymentsList, paymentSearch, paymentMethodFilter]);

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (billFilter === 'unpaid') {
        if (inv.paymentStatus !== 'unpaid' && inv.paymentStatus !== 'partial') return false;
      } else if (billFilter !== 'all' && inv.paymentStatus !== billFilter) {
        return false;
      }
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        (inv.tenantName || '').toLowerCase().includes(q) ||
        (inv.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [invoices, billFilter, billSearch]);

  const pagedBills = useMemo(() => {
    const start = (billPage - 1) * PAGE_SIZE;
    return filteredBills.slice(start, start + PAGE_SIZE);
  }, [filteredBills, billPage]);

  const pagedApprovedPayments = useMemo(() => {
    const start = (paymentPage - 1) * PAGE_SIZE;
    return filteredApprovedPayments.slice(start, start + PAGE_SIZE);
  }, [filteredApprovedPayments, paymentPage]);

  const roomById = useMemo(() => {
    const map = new Map<string, Room>();
    for (const r of rooms) map.set(r.id, r);
    return map;
  }, [rooms]);

  const tenantUnpaidBillsMap = useMemo(() => {
    const leaseToTenant = new Map<string, string>();
    for (const item of tenants) {
      for (const l of item.leases) {
        leaseToTenant.set(l.id, item.tenant.id);
      }
    }
    const map = new Map<string, Invoice[]>();
    for (const inv of invoices) {
      if (inv.status !== 'issued' || inv.balance <= 0) continue;
      const tid = leaseToTenant.get(inv.leaseId);
      if (!tid) continue;
      const existing = map.get(tid) || [];
      existing.push(inv);
      map.set(tid, existing);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    }
    return map;
  }, [tenants, invoices]);

  const boarderSummary = useMemo(() => {
    let activeCount = 0;
    let studioCount = 0;
    let dormitoryCount = 0;
    let unpaidBoardersCount = 0;
    let totalUnpaidBalance = 0;
    let totalUnpaidBills = 0;

    for (const item of tenants) {
      const status = item.accountStatus || (item.activeLease ? 'Active' : 'Registered');
      if (status === 'Active') activeCount++;
      const lease = item.activeLease || item.leases[0] || null;
      const rm = lease ? roomById.get(lease.roomId) : undefined;
      const cat = lease?.propertyCategory || rm?.propertyCategory;
      if (cat === 'studio_type') studioCount++;
      else if (cat === 'boarding_house') dormitoryCount++;

      const bal = item.outstandingBalance || 0;
      const unpaidList = tenantUnpaidBillsMap.get(item.tenant.id) || [];
      if (bal > 0 || unpaidList.length > 0) {
        unpaidBoardersCount++;
        totalUnpaidBalance += bal;
        totalUnpaidBills += unpaidList.length;
      }
    }

    return {
      totalBoarders: tenants.length,
      activeCount,
      studioCount,
      dormitoryCount,
      unpaidBoardersCount,
      totalUnpaidBalance,
      totalUnpaidBills,
    };
  }, [tenants, roomById, tenantUnpaidBillsMap]);

  const filteredTenants = useMemo(() => {
    const q = tenantSearch.trim().toLowerCase();
    return tenants.filter((item) => {
      const status = item.accountStatus || (item.activeLease ? 'Active' : 'Registered');
      if (tenantFilter !== 'all' && status !== tenantFilter) return false;

      const lease = item.activeLease || item.leases[0] || null;
      const rm = lease ? roomById.get(lease.roomId) : undefined;
      const cat = lease?.propertyCategory || rm?.propertyCategory;
      const rType = lease?.roomType || rm?.roomType;
      const placeName = lease?.buildingName || rm?.buildingName || '';
      const placeAddr = lease?.roomAddress || rm?.address || '';

      if (tenantCategoryFilter !== 'all' && cat !== tenantCategoryFilter) return false;

      const bal = item.outstandingBalance || 0;
      const unpaidList = tenantUnpaidBillsMap.get(item.tenant.id) || [];
      if (tenantUnpaidOnly && bal <= 0 && unpaidList.length === 0) return false;

      if (!q) return true;
      return (
        item.profile.fullName.toLowerCase().includes(q) ||
        (item.profile.email || '').toLowerCase().includes(q) ||
        (item.profile.phone || '').toLowerCase().includes(q) ||
        (item.tenant.emergencyContactName || '').toLowerCase().includes(q) ||
        (item.tenant.emergencyContactPhone || '').toLowerCase().includes(q) ||
        (lease?.roomNumber || '').toLowerCase().includes(q) ||
        (lease?.roomTitle || '').toLowerCase().includes(q) ||
        placeName.toLowerCase().includes(q) ||
        placeAddr.toLowerCase().includes(q) ||
        (cat ? categoryLabel(cat).toLowerCase().includes(q) : false) ||
        (rType ? roomTypeLabel(rType).toLowerCase().includes(q) : false)
      );
    });
  }, [
    tenants,
    tenantFilter,
    tenantCategoryFilter,
    tenantUnpaidOnly,
    tenantSearch,
    roomById,
    tenantUnpaidBillsMap,
  ]);

  const pagedTenants = useMemo(() => {
    const start = (tenantPage - 1) * PAGE_SIZE;
    return filteredTenants.slice(start, start + PAGE_SIZE);
  }, [filteredTenants, tenantPage]);

  const dormitelleOverview = useMemo(() => {
    const openRooms = rooms.filter((r) => r.status !== 'closed');
    const availableRoomsCount = openRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
    ).length;
    const fullRoomsCount = openRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) <= 0
    ).length;
    const maintenanceRoomsCount = openRooms.filter((r) => r.status === 'maintenance').length;
    const standaloneRoomsCount = openRooms.filter((r) => !r.dormitelleId || r.isUnitRoom).length;
    const studioRooms = openRooms.filter((r) => r.propertyCategory === 'studio_type');
    const studioTotalCount = studioRooms.length;
    const studioAvailableCount = studioRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
    ).length;
    const totalBeds = openRooms.reduce((sum, r) => sum + r.capacity, 0);
    const totalBedsFree = openRooms
      .filter((r) => r.status === 'operational')
      .reduce((sum, r) => sum + (r.bedsFree ?? 0), 0);
    const totalWaitingCount = openRooms.reduce((sum, r) => sum + (r.waitingCount ?? 0), 0);
    const activeDormitelles = dormitelles.filter(
      (d) => d.status === 'active' && d.listingType !== 'unit'
    );
    const activeUnitsCount = dormitelles.filter(
      (d) => d.status === 'active' && d.listingType === 'unit'
    ).length;
    const emptyDormitellesCount = activeDormitelles.filter((d) => (d.totalRooms ?? 0) === 0).length;
    return {
      activeDormitellesCount: activeDormitelles.length,
      activeUnitsCount,
      emptyDormitellesCount,
      totalOpenRooms: openRooms.length,
      availableRoomsCount,
      fullRoomsCount,
      maintenanceRoomsCount,
      standaloneRoomsCount,
      studioTotalCount,
      studioAvailableCount,
      totalBeds,
      totalBedsFree,
      totalWaitingCount,
    };
  }, [dormitelles, rooms]);

  const selectedDormitelle = useMemo(
    () => dormitelles.find((d) => d.id === selectedDormitelleId) || null,
    [dormitelles, selectedDormitelleId]
  );

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    return rooms
      .filter((r) => {
        if (selectedDormitelleId === 'standalone') {
          if (r.dormitelleId && !r.isUnitRoom) return false;
        } else if (selectedDormitelleId !== 'all' && r.dormitelleId !== selectedDormitelleId) {
          return false;
        }
        if (roomCategoryFilter !== 'all' && r.propertyCategory !== roomCategoryFilter) {
          return false;
        }
        const bedsFree = r.bedsFree ?? Math.max(0, r.capacity - (r.occupants || 0));
        if (roomStatusFilter === 'available') {
          if (r.status !== 'operational' || bedsFree <= 0) return false;
        } else if (roomStatusFilter === 'full') {
          if (r.status !== 'operational' || bedsFree > 0) return false;
        } else if (roomStatusFilter !== 'all' && r.status !== roomStatusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          r.roomNumber.toLowerCase().includes(q) ||
          r.title.toLowerCase().includes(q) ||
          (r.buildingName || '').toLowerCase().includes(q) ||
          r.address.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const bComp = (a.buildingName || 'zzz').localeCompare(b.buildingName || 'zzz');
        if (bComp !== 0) return bComp;
        return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
      });
  }, [rooms, selectedDormitelleId, roomCategoryFilter, roomSearch, roomStatusFilter]);

  const pagedRooms = useMemo(() => {
    const start = (roomPage - 1) * PAGE_SIZE;
    return filteredRooms.slice(start, start + PAGE_SIZE);
  }, [filteredRooms, roomPage]);

  const filteredTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    return tickets.filter((tk) => {
      if (ticketFilter !== 'all' && tk.status !== ticketFilter) return false;
      if (!q) return true;
      return (
        tk.title.toLowerCase().includes(q) ||
        (tk.tenantName || '').toLowerCase().includes(q) ||
        (tk.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [tickets, ticketFilter, ticketSearch]);

  const pagedTickets = useMemo(() => {
    const start = (ticketPage - 1) * PAGE_SIZE;
    return filteredTickets.slice(start, start + PAGE_SIZE);
  }, [filteredTickets, ticketPage]);

  const pagedAnnouncements = useMemo(() => {
    const start = (annPage - 1) * PAGE_SIZE;
    return announcements.slice(start, start + PAGE_SIZE);
  }, [announcements, annPage]);

  // Confirm helper
  function openConfirm(config: ConfirmState) {
    setConfirmError(null);
    setConfirmState(config);
  }

  async function executeConfirm(reason?: string) {
    if (!confirmState) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await confirmState.onConfirm(reason);
      setConfirmState(null);
    } catch (err) {
      setConfirmError((err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  }

  // Auth Handlers
  async function handleAdminAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    if (authStatus?.needsBootstrap) {
      if (!bootstrapPwStrength.valid) {
        setAuthError(
          'Admin password must be 12+ characters with letters & numbers, or 8+ characters with uppercase, lowercase, number, and symbol.'
        );
        return;
      }
      if (loginPassword !== loginConfirmPassword) {
        setAuthError('Passwords do not match.');
        return;
      }
    }
    setAuthBusy(true);
    try {
      const endpoint = authStatus?.needsBootstrap
        ? '/api/auth/admin/bootstrap'
        : '/api/auth/admin/login';
      const body = authStatus?.needsBootstrap
        ? { email: loginEmail, fullName: loginFullName, password: loginPassword }
        : {
            email: loginEmail,
            password: loginPassword,
            ...(loginTotpCode.trim() ? { totpCode: loginTotpCode.trim() } : {}),
          };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = (await resp.json().catch(() => ({}))) as AuthSession & {
        error?: string;
        requires2FA?: boolean;
      };
      if (!resp.ok) {
        if (data.requires2FA) {
          setLoginRequires2FA(true);
        }
        throw new Error(data.error || `Login failed (${resp.status})`);
      }
      setSession(data);
      setLoginPassword('');
      setLoginConfirmPassword('');
      setLoginTotpCode('');
      setLoginRequires2FA(false);
      setAuthStatus((prev) =>
        prev ? { ...prev, needsBootstrap: false, envManaged: Boolean(data.envManaged) } : prev
      );
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAdminGoogleSignIn() {
    setAuthError(null);
    setExternalGoogleUrl(null);
    setGoogleAuthBusy(true);
    try {
      const result = await startSupabaseGoogleOAuth({
        mode: 'login',
        intent: 'admin',
        returnTo: '/admin',
      });
      if (result.externalUrl) {
        setExternalGoogleUrl(result.externalUrl);
        setGoogleAuthBusy(false);
      }
    } catch (err) {
      setGoogleAuthBusy(false);
      setAuthError(formatSupabaseAuthError(err));
    }
  }

  async function handleAdminLogout() {
    const token = session?.token;
    setSession(null);
    setAuthError(null);
    try {
      await signOutSupabase();
    } catch {
      // ignore supabase logout error
    }
    try {
      await apiRequest('/api/auth/logout', {
        method: 'POST',
        token,
        body: { scope: 'admin' },
      });
    } catch {
      // ignore network errors during logout
    }
  }

  // Application Handlers
  function openReviewApplication(app: RoomApplication) {
    setReviewingApp(app);
    setApproveMoveInDate(app.preferredMoveInDate || todayPH());
  }

  function requestApproveApplication(app: RoomApplication) {
    if (!session) return;
    const targetName = app.applicantName || 'Applicant';
    const targetRoom = app.roomNumber || 'selected room';
    openConfirm({
      title: `Approve ${targetName} for Room ${targetRoom}?`,
      message: `Move-in date will be set to ${formatDatePH(approveMoveInDate)} and one bed in Room ${targetRoom} will be occupied.`,
      confirmLabel: 'Approve application',
      tone: 'primary',
      onConfirm: async () => {
        await apiRequest(`/api/admin/applications/${app.id}/approve`, {
          method: 'POST',
          token: session.token,
          body: { moveInDate: approveMoveInDate },
        });
        setReviewingApp(null);
        await loadAllAdminData(session.token);
        showSuccess('Application approved.');
      },
    });
  }

  function requestRejectApplication(app: RoomApplication) {
    if (!session) return;
    const targetName = app.applicantName || 'Applicant';
    openConfirm({
      title: `Reject application from ${targetName}?`,
      message: `Enter a clear reason for rejecting ${targetName}'s application for Room ${app.roomNumber || ''}.`,
      confirmLabel: 'Reject application',
      tone: 'danger',
      requireReason: true,
      reasonLabel: 'Reason for rejection',
      reasonPlaceholder: 'Write why the application was rejected',
      onConfirm: async (reason) => {
        await apiRequest(`/api/admin/applications/${app.id}/reject`, {
          method: 'POST',
          token: session.token,
          body: { reason: reason || '' },
        });
        setReviewingApp(null);
        await loadAllAdminData(session.token);
        showSuccess('Application rejected.');
      },
    });
  }

  // Payment Proofs, Cash Walk-In, Void & Payment Settings Handlers
  function openProofReviewModal(proof: PaymentProof) {
    setViewingProof(proof);
    setProofConfirmAmount(String(proof.amount));
  }

  function requestVerifyProof(proof: PaymentProof, customAmount?: number) {
    if (!session) return;
    const confirmedAmount = Math.round((customAmount ?? proof.amount) * 100) / 100;
    if (!Number.isFinite(confirmedAmount) || confirmedAmount <= 0) {
      showError('Confirmed payment amount must be greater than zero.');
      return;
    }
    const isCorrected = Math.round(confirmedAmount * 100) !== Math.round(proof.amount * 100);
    const tenantOpenBills = tenantUnpaidBillsMap.get(proof.tenantId) || [];
    const tenantOpenBal =
      tenants.find((t) => t.tenant.id === proof.tenantId)?.outstandingBalance ??
      tenantOpenBills.reduce((s, b) => s + b.balance, 0);
    const overCents = Math.max(0, Math.round(confirmedAmount * 100) - Math.round(tenantOpenBal * 100));
    const allocationSummary =
      tenantOpenBills.length === 0
        ? `No open bills exist — the full ${formatPeso(confirmedAmount)} will be saved as advance credit.`
        : `Automatically allocates across open bills (oldest due date first).${
            overCents > 0 ? ` Overpayment: ${formatPeso(overCents / 100)} will be saved as credit.` : ''
          }`;
    const correctionNote = isCorrected
      ? ` Original submitted amount: ${formatPeso(proof.amount)} → Confirmed: ${formatPeso(confirmedAmount)}.`
      : '';

    openConfirm({
      title: isCorrected
        ? `Approve corrected amount ${formatPeso(confirmedAmount)}?`
        : `Approve payment of ${formatPeso(confirmedAmount)}?`,
      message: `${paymentMethodLabel(proof.method)} payment from ${
        proof.tenantName || 'the boarder'
      }.${correctionNote} ${allocationSummary}`,
      confirmLabel: isCorrected ? 'Approve corrected amount' : 'Approve payment',
      tone: 'primary',
      onConfirm: async () => {
        const res = await apiRequest<{ creditMessage?: string | null; creditSaved?: number }>(
          `/api/admin/payment-proofs/${proof.id}/approve`,
          {
            method: 'POST',
            token: session.token,
            body: { amount: confirmedAmount },
          }
        );
        setViewingProof(null);
        await loadAllAdminData(session.token);
        showSuccess(res.creditMessage || 'Payment approved and bills updated.');
      },
    });
  }

  function requestRejectProof(proof: PaymentProof) {
    if (!session) return;
    openConfirm({
      title: `Reject payment proof from ${proof.tenantName || 'boarder'}?`,
      message: `Enter the rejection reason (wrong amount, unclear screenshot, or unverified reference). Bills remain unchanged.`,
      confirmLabel: 'Reject proof',
      tone: 'danger',
      requireReason: true,
      reasonLabel: 'Reason for rejection',
      reasonPlaceholder: 'Explain why this payment report was rejected',
      onConfirm: async (reason) => {
        await apiRequest(`/api/admin/payment-proofs/${proof.id}/reject`, {
          method: 'POST',
          token: session.token,
          body: { adminNotes: reason || '' },
        });
        setViewingProof(null);
        await loadAllAdminData(session.token);
        showSuccess('Payment proof rejected.');
      },
    });
  }

  function openCashPaymentModal(presetTenantId?: string, presetAmount?: number) {
    const fallbackTenant =
      tenants.find((t) => (t.outstandingBalance || 0) > 0) || tenants[0] || null;
    const chosenId = presetTenantId || fallbackTenant?.tenant.id || '';
    const chosenBalance =
      presetAmount ??
      (tenants.find((t) => t.tenant.id === chosenId)?.outstandingBalance || 0);
    setCashTenantId(chosenId);
    setCashAmount(chosenBalance > 0 ? String(chosenBalance) : '');
    setCashPaidDate(todayPH());
    setCashNotes('');
    setCashModalOpen(true);
  }

  async function handleSubmitCashPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !cashTenantId) return;
    const amountNum = Math.round(Number(cashAmount) * 100) / 100;
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      showError('Enter a payment amount greater than ₱0.');
      return;
    }
    const today = todayPH();
    if (cashPaidDate && cashPaidDate > today) {
      showError('Payment date cannot be in the future. Choose today or an earlier date.');
      return;
    }
    setCashSaving(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ creditAmount?: number; receiptNumber?: string }>(
        '/api/admin/payments/cash',
        {
          method: 'POST',
          token: session.token,
          body: {
            tenantId: cashTenantId,
            amount: amountNum,
            paidDate: cashPaidDate || today,
            notes: cashNotes.trim() || null,
          },
        }
      );
      setCashModalOpen(false);
      await loadAllAdminData(session.token);
      const rctSuffix = res.receiptNumber ? ` (Receipt ${res.receiptNumber})` : '';
      if (res.creditAmount && res.creditAmount > 0) {
        showSuccess(
          `Cash payment recorded${rctSuffix}. ${formatPeso(res.creditAmount)} saved as credit.`
        );
      } else {
        showSuccess(`Cash payment recorded${rctSuffix} and applied to balance.`);
      }
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setCashSaving(false);
    }
  }

  function requestVoidPayment(pay: Payment) {
    if (!session) return;
    openConfirm({
      title: `Void payment of ${formatPeso(pay.amount)}?`,
      message: `Voiding keeps this record in history and recalculates all bill balances for ${
        pay.tenantName || 'this boarder'
      }.`,
      confirmLabel: 'Void payment',
      tone: 'danger',
      requireReason: true,
      reasonLabel: 'Reason for voiding',
      reasonPlaceholder: 'Explain why this payment is being voided',
      onConfirm: async (reason) => {
        await apiRequest(`/api/admin/payments/${pay.id}/void`, {
          method: 'POST',
          token: session.token,
          body: { reason: reason || '' },
        });
        await loadAllAdminData(session.token);
        showSuccess('Payment voided and bill balances recalculated.');
      },
    });
  }

  async function handleQrUpload(method: PaymentMethodConfig, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      showError('Upload a PNG, JPG, or WebP QR image under 5 MB.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showError('QR image must be 5 MB or smaller.');
      return;
    }
    setQrUploadingId(method.id);
    setActionError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the QR image.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ url: string }>('/api/admin/uploads/payment-qr', {
        method: 'POST',
        token: session.token,
        body: { fileName: file.name, dataUrl },
      });
      setMethodDrafts((prev) => ({
        ...prev,
        [method.id]: {
          ...(prev[method.id] || method),
          qrImageUrl: res.url,
        },
      }));
      showSuccess(`${method.name} QR uploaded. Click Save to apply.`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setQrUploadingId(null);
    }
  }

  async function cleanupUnusedRoomImage(url?: string | null) {
    if (!session || !url || !url.startsWith('/uploads/rooms/')) return;
    pendingRoomUploadsRef.current.delete(url);
    try {
      await apiRequest('/api/admin/uploads/room-image', {
        method: 'DELETE',
        token: session.token,
        body: { url },
      });
    } catch {
      // ignore if already referenced or already deleted
    }
  }

  async function flushPendingRoomUploads(keepUrls: string[] = []) {
    const keep = new Set(keepUrls.filter(Boolean));
    const pending = Array.from(pendingRoomUploadsRef.current);
    for (const url of pending) {
      if (keep.has(url)) {
        pendingRoomUploadsRef.current.delete(url);
      } else {
        await cleanupUnusedRoomImage(url);
      }
    }
  }

  async function handlePublicPhotoUpload(
    e: React.ChangeEvent<HTMLInputElement>,
    setBusy: (loading: boolean) => void,
    onUploaded: (url: string) => void,
    trackPendingRoomUpload = false
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      showError('Unsupported image format. Upload a PNG, JPG, or WebP photo.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showError('Photo exceeds 5 MB. Choose a smaller image.');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected photo. Try another file.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ url: string }>('/api/admin/uploads/room-image', {
        method: 'POST',
        token: session.token,
        body: { fileName: file.name, dataUrl },
      });
      if (trackPendingRoomUpload && res.url.startsWith('/uploads/rooms/')) {
        pendingRoomUploadsRef.current.add(res.url);
      }
      onUploaded(res.url);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePaymentMethod(methodId: string) {
    if (!session) return;
    const draft = methodDrafts[methodId];
    if (!draft) return;
    setMethodSavingId(methodId);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/payment-methods/${methodId}`, {
        method: 'PATCH',
        token: session.token,
        body: {
          accountName: draft.accountName,
          accountNumber: draft.accountNumber,
          qrImageUrl: draft.qrImageUrl,
          instructions: draft.instructions,
          isActive: draft.isActive,
        },
      });
      await loadAllAdminData(session.token);
      showSuccess(`${draft.name} settings saved.`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setMethodSavingId(null);
    }
  }

  function openCreateBillModal() {
    const firstLease = activeLeases[0] || leases[0];
    const currentMonth = todayPH().slice(0, 7);
    const dueDay = String(settings?.dueDay || 5).padStart(2, '0');
    setCreateBillMode('single');
    setBillLeaseId(firstLease?.id || '');
    setBillMonth(currentMonth);
    setBillDueDate(`${currentMonth}-${dueDay}`);
    setBillRent(firstLease ? firstLease.monthlyRent : 0);
    setBillWater(0);
    setBillElectricity(0);
    setBillOther(0);
    setBillNotes('');
    setCreateBillOpen(true);
  }

  function handleSelectBillLease(leaseId: string) {
    setBillLeaseId(leaseId);
    const match = leases.find((l) => l.id === leaseId);
    if (match) {
      setBillRent(match.monthlyRent);
    }
  }

  function handleChangeBillMonth(ym: string) {
    setBillMonth(ym);
    if (/^\d{4}-\d{2}$/.test(ym)) {
      const dueDay = String(settings?.dueDay || 5).padStart(2, '0');
      setBillDueDate(`${ym}-${dueDay}`);
    }
  }

  async function handleSaveNewBill(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setBillSaving(true);
    setActionError(null);
    try {
      if (createBillMode === 'batch') {
        const res = await apiRequest<{ createdCount: number }>('/api/admin/invoices/generate', {
          method: 'POST',
          token: session.token,
          body: { month: billMonth },
        });
        setCreateBillOpen(false);
        await loadAllAdminData(session.token);
        showSuccess(`Generated ${res.createdCount} monthly bill(s) for ${billMonth}.`);
      } else {
        const total = Number(billRent || 0) + Number(billWater || 0) + Number(billElectricity || 0) + Number(billOther || 0);
        if (total <= 0) {
          throw new Error('Bill total must be greater than zero.');
        }
        await apiRequest('/api/admin/invoices', {
          method: 'POST',
          token: session.token,
          body: {
            leaseId: billLeaseId,
            billingMonth: billMonth,
            dueDate: billDueDate,
            amountDue: total,
            rentAmount: Number(billRent || 0),
            waterAmount: Number(billWater || 0),
            electricityAmount: Number(billElectricity || 0),
            otherAmount: Number(billOther || 0),
            notes: billNotes.trim() || null,
          },
        });
        setCreateBillOpen(false);
        await loadAllAdminData(session.token);
        showSuccess('Bill created.');
      }
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setBillSaving(false);
    }
  }

  function openEditBillModal(inv: Invoice) {
    setEditingBill(inv);
    setEditBillDueDate(inv.dueDate);
    setEditBillRent(inv.rentAmount ?? inv.amountDue);
    setEditBillWater(inv.waterAmount ?? 0);
    setEditBillElectricity(inv.electricityAmount ?? 0);
    setEditBillOther(inv.otherAmount ?? 0);
    setEditBillNotes(inv.notes || '');
    setEditBillStatus(inv.status);
  }

  async function handleSaveEditedBill(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !editingBill) return;
    setEditBillSaving(true);
    setActionError(null);
    try {
      const total =
        Number(editBillRent || 0) +
        Number(editBillWater || 0) +
        Number(editBillElectricity || 0) +
        Number(editBillOther || 0);
      await apiRequest(`/api/admin/invoices/${editingBill.id}`, {
        method: 'PATCH',
        token: session.token,
        body: {
          dueDate: editBillDueDate,
          amountDue: total,
          rentAmount: Number(editBillRent || 0),
          waterAmount: Number(editBillWater || 0),
          electricityAmount: Number(editBillElectricity || 0),
          otherAmount: Number(editBillOther || 0),
          notes: editBillNotes.trim() || null,
          status: editBillStatus,
        },
      });
      setEditingBill(null);
      await loadAllAdminData(session.token);
      showSuccess('Bill updated.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setEditBillSaving(false);
    }
  }

  function requestVoidBill(inv: Invoice) {
    if (!session) return;
    openConfirm({
      title: `Void bill ${inv.invoiceNumber}?`,
      message: `Voiding ${inv.invoiceNumber} for ${inv.tenantName || 'this boarder'} marks it void while keeping the record for audit history.`,
      confirmLabel: 'Void bill',
      tone: 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/invoices/${inv.id}/void`, {
          method: 'POST',
          token: session.token,
        });
        await loadAllAdminData(session.token);
        showSuccess(`Bill ${inv.invoiceNumber} voided.`);
      },
    });
  }

  async function handleGenerateRentNow() {
    if (!session) return;
    const currentMonth = todayPH().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(rentGenPeriod)) {
      showError('Invalid billing period. Choose a valid month and year.');
      return;
    }
    if (rentGenPeriod > currentMonth) {
      showError('Future billing periods are locked. Choose the current month or earlier.');
      return;
    }
    setRentGenBusy(true);
    setActionError(null);
    setRentGenSummary(null);
    try {
      const res = await apiRequest<{ log: RentRunLog }>('/api/admin/invoices/generate-rent', {
        method: 'POST',
        token: session.token,
        body: {
          period: rentGenPeriod,
          ...(rentGenTenantId !== 'all' ? { tenantId: rentGenTenantId } : {}),
        },
      });
      await loadAllAdminData(session.token);
      const scopeSuffix = res.log.scopeLabel ? ` (${res.log.scopeLabel})` : '';
      const summary = `Period ${res.log.period}${scopeSuffix}: ${res.log.createdCount} created, ${res.log.skippedCount} skipped, ${formatPeso(res.log.creditAppliedTotal)} credit applied.`;
      setRentGenSummary(summary);
      showSuccess(summary);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setRentGenBusy(false);
    }
  }

  function buildElectricityPayload() {
    return {
      roomId: elecRoomId,
      period: elecPeriod,
      inputMode: elecInputMode,
      splitMode: elecSplitMode,
      totalAmount: elecInputMode === 'total' ? Number(elecTotalAmount || 0) : undefined,
      prevReading: elecInputMode === 'meter' ? Number(elecPrevReading || 0) : null,
      currReading: elecInputMode === 'meter' ? Number(elecCurrReading || 0) : null,
      ratePerKwh: elecInputMode === 'meter' ? Number(elecRatePerKwh || 0) : null,
    };
  }

  async function handlePreviewElectricity(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setElecPreviewBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ preview: ElectricityPeriod }>(
        '/api/admin/electricity-periods/preview',
        {
          method: 'POST',
          token: session.token,
          body: buildElectricityPayload(),
        }
      );
      setElecPreview(res.preview);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setElecPreviewBusy(false);
    }
  }

  function requestPublishElectricity() {
    if (!session || !elecPreview) return;
    openConfirm({
      title: `Publish & lock Room ${elecPreview.roomNumber || ''} electricity (${elecPreview.period})?`,
      message: `This will create ${elecPreview.shares?.length || 0} electricity bill(s) totaling ${formatPeso(elecPreview.totalAmount)}. Published electricity periods cannot be edited later.`,
      confirmLabel: 'Publish & lock',
      tone: 'primary',
      onConfirm: async () => {
        setElecPublishBusy(true);
        try {
          await apiRequest('/api/admin/electricity-periods/publish', {
            method: 'POST',
            token: session.token,
            body: buildElectricityPayload(),
          });
          setElecPreview(null);
          await loadAllAdminData(session.token);
          showSuccess('Electricity bills published and period locked.');
        } finally {
          setElecPublishBusy(false);
        }
      },
    });
  }

  async function handleRunIntegrityCheck() {
    if (!session) return;
    setIntegrityBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ report: DataIntegrityReport }>('/api/admin/integrity-check', {
        token: session.token,
      });
      setIntegrityReport(res.report);
      showSuccess(
        res.report.passed
          ? 'Integrity check passed: all balances and room counts match.'
          : 'Integrity check found items to inspect.'
      );
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setIntegrityBusy(false);
    }
  }

  async function handleStartTwoFactorSetup() {
    if (!session) return;
    setTwoFactorBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ setup: { secret: string; otpauthUri: string } }>(
        '/api/admin/2fa/setup',
        { method: 'POST', token: session.token }
      );
      setTwoFactorSetup(res.setup);
      setTwoFactorCodeInput('');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setTwoFactorBusy(false);
    }
  }

  async function handleEnableTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setTwoFactorBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ twoFactor: AdminTwoFactorStatus }>('/api/admin/2fa/enable', {
        method: 'POST',
        token: session.token,
        body: { code: twoFactorCodeInput.trim() },
      });
      setTwoFactorStatus(res.twoFactor);
      setTwoFactorSetup(null);
      setTwoFactorCodeInput('');
      showSuccess('Admin 2FA enabled.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setTwoFactorBusy(false);
    }
  }

  async function handleDisableTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setTwoFactorBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ twoFactor: AdminTwoFactorStatus }>('/api/admin/2fa/disable', {
        method: 'POST',
        token: session.token,
        body: { code: twoFactorCodeInput.trim() },
      });
      setTwoFactorStatus(res.twoFactor);
      setTwoFactorCodeInput('');
      showSuccess('Admin 2FA disabled.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setTwoFactorBusy(false);
    }
  }

  // Tenant & Move-Out Handlers
  function requestMoveOutTenant(item: TenantWithDetails) {
    if (!session || !item.activeLease) return;
    const balance = item.outstandingBalance || 0;
    const balanceWarning =
      balance > 0
        ? ` Warning: This boarder still has an unpaid balance of ${formatPeso(balance)}.`
        : '';
    openConfirm({
      title: `Move out ${item.profile.fullName} from Room ${item.activeLease.roomNumber || ''}?`,
      message: `Confirming move-out ends the active stay and frees 1 bed in Room ${item.activeLease.roomNumber || ''}.${balanceWarning}`,
      confirmLabel: 'Confirm move-out',
      tone: 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/tenants/${item.tenant.id}/move-out`, {
          method: 'POST',
          token: session.token,
          body: { moveOutDate: todayPH() },
        });
        await loadAllAdminData(session.token);
        showSuccess('Boarder moved out.');
      },
    });
  }

  function requestReviewMoveOutRequest(reqItem: MoveOutRequest, decision: 'confirmed' | 'declined') {
    if (!session) return;
    const tenantMatch = tenants.find((t) => t.tenant.id === reqItem.tenantId);
    const balance = tenantMatch?.outstandingBalance || 0;
    if (decision === 'confirmed') {
      const warning =
        balance > 0
          ? ` Warning: Unpaid balance of ${formatPeso(balance)} remains on account.`
          : '';
      openConfirm({
        title: `Confirm move-out for ${reqItem.tenantName || 'boarder'}?`,
        message: `Planned move-out date: ${formatDatePH(reqItem.plannedMoveOutDate)}. Room: ${reqItem.roomNumber || ''}.${warning}`,
        confirmLabel: 'Confirm move-out',
        tone: 'primary',
        onConfirm: async () => {
          await apiRequest(`/api/admin/move-out-requests/${reqItem.id}/review`, {
            method: 'POST',
            token: session.token,
            body: { decision: 'confirmed' },
          });
          await loadAllAdminData(session.token);
          showSuccess('Move-out request confirmed.');
        },
      });
    } else {
      openConfirm({
        title: `Decline move-out request from ${reqItem.tenantName || 'boarder'}?`,
        message: 'Provide a note explaining why the move-out request is declined.',
        confirmLabel: 'Decline request',
        tone: 'danger',
        requireReason: true,
        reasonLabel: 'Note for boarder',
        reasonPlaceholder: 'Enter reason or reminder',
        onConfirm: async (reason) => {
          await apiRequest(`/api/admin/move-out-requests/${reqItem.id}/review`, {
            method: 'POST',
            token: session.token,
            body: { decision: 'declined', adminNotes: reason || '' },
          });
          await loadAllAdminData(session.token);
          showSuccess('Move-out request declined.');
        },
      });
    }
  }

  async function handleToggleTenantActive(item: TenantWithDetails) {
    if (!session) return;
    const nextActive = item.profile.isActive === false;
    openConfirm({
      title: `${nextActive ? 'Activate' : 'Deactivate'} account for ${item.profile.fullName}?`,
      message: nextActive
        ? 'This user will be able to log in again.'
        : 'Deactivating prevents this user from logging in while preserving stay and bill records.',
      confirmLabel: nextActive ? 'Activate account' : 'Deactivate account',
      tone: nextActive ? 'primary' : 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/tenants/${item.tenant.id}/status`, {
          method: 'PATCH',
          token: session.token,
          body: { isActive: nextActive },
        });
        await loadAllAdminData(session.token);
        showSuccess(nextActive ? 'Account activated.' : 'Account deactivated.');
      },
    });
  }

  function openAddTenantModal() {
    setNewTenantFirstName('');
    setNewTenantLastName('');
    setNewTenantEmail('');
    setNewTenantPhone('');
    setNewTenantSchool('');
    setNewTenantEmName('');
    setNewTenantEmPhone('');
    setNewTenantPassword('');
    setNewTenantRoomId('');
    setNewTenantMoveInDate(todayPH());
    setNewTenantMonthlyRent('');
    setAddTenantOpen(true);
  }

  async function handleAddTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setTenantSaving(true);
    setActionError(null);
    try {
      const assignedRoom = Boolean(newTenantRoomId);
      const res = await apiRequest<{ tenant: TenantWithDetails }>('/api/admin/tenants', {
        method: 'POST',
        token: session.token,
        body: {
          firstName: newTenantFirstName.trim(),
          lastName: newTenantLastName.trim(),
          email: newTenantEmail.trim() || undefined,
          phone: newTenantPhone.trim() || undefined,
          schoolOrWorkplace: newTenantSchool.trim() || undefined,
          emergencyContactName: newTenantEmName.trim() || undefined,
          emergencyContactPhone: newTenantEmPhone.trim() || undefined,
          password: newTenantEmail.trim() && newTenantPassword ? newTenantPassword : undefined,
          roomId: newTenantRoomId || undefined,
          moveInDate: assignedRoom ? newTenantMoveInDate || todayPH() : undefined,
          monthlyRent:
            assignedRoom && newTenantMonthlyRent ? Number(newTenantMonthlyRent) : undefined,
        },
      });
      setAddTenantOpen(false);
      setNewTenantFirstName('');
      setNewTenantLastName('');
      setNewTenantEmail('');
      setNewTenantPhone('');
      setNewTenantSchool('');
      setNewTenantEmName('');
      setNewTenantEmPhone('');
      setNewTenantPassword('');
      setNewTenantRoomId('');
      setNewTenantMoveInDate(todayPH());
      setNewTenantMonthlyRent('');
      if (res.tenant?.profile?.preRegCode) {
        setCreatedTenantCodeBanner({
          fullName: res.tenant.profile.fullName,
          code: res.tenant.profile.preRegCode,
        });
      }
      await loadAllAdminData(session.token);
      showSuccess(assignedRoom ? 'Boarder added and assigned to room.' : 'Boarder added.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setTenantSaving(false);
    }
  }

  function handleCopyPreRegCode(code: string) {
    if (!code) return;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCodeValue(code);
    window.setTimeout(() => {
      setCopiedCodeValue((prev) => (prev === code ? null : prev));
    }, 2200);
  }

  async function handleRegenerateTenantCode(tenantId: string) {
    if (!session) return;
    setRegeneratingCodeId(tenantId);
    setActionError(null);
    try {
      const res = await apiRequest<{ tenant: TenantWithDetails }>(
        `/api/admin/tenants/${tenantId}/regenerate-code`,
        {
          method: 'POST',
          token: session.token,
        }
      );
      if (res.tenant) {
        setViewingTenant((prev) => (prev && prev.tenant.id === tenantId ? res.tenant : prev));
        if (res.tenant.profile?.preRegCode) {
          setCreatedTenantCodeBanner({
            fullName: res.tenant.profile.fullName,
            code: res.tenant.profile.preRegCode,
          });
        }
      }
      await loadAllAdminData(session.token);
      showSuccess('Generated a fresh pre-registration code.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setRegeneratingCodeId(null);
    }
  }

  function openTenantDetailModal(item: TenantWithDetails) {
    setViewingTenant(item);
    setRefundFormOpen(false);
    setRefundAmount(item.creditBalance && item.creditBalance > 0 ? String(item.creditBalance) : '');
    setRefundNotes('');
    const availableRoom = rooms.find(
      (r) => r.status === 'operational' && (r.bedsFree ?? r.capacity - (r.occupants || 0)) > 0
    );
    const start = todayPH();
    const startDateObj = new Date(`${start}T12:00:00+08:00`);
    startDateObj.setMonth(startDateObj.getMonth() + 6);
    const end = startDateObj.toISOString().slice(0, 10);
    setAssignLeaseRoomId(availableRoom?.id || '');
    setAssignLeaseStart(start);
    setAssignLeaseEnd(end);
    setAssignLeaseRent(availableRoom?.monthlyRate || 2500);
    setAssignLeaseDeposit(availableRoom?.securityDeposit || 2500);
  }

  async function handleRefundTenantCredit(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !viewingTenant) return;
    const amountNum = Math.round(Number(refundAmount || 0) * 100) / 100;
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      showError('Refund amount must be greater than zero.');
      return;
    }
    setRefundSaving(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/tenants/${viewingTenant.tenant.id}/refund-credit`, {
        method: 'POST',
        token: session.token,
        body: {
          amount: amountNum,
          notes: refundNotes.trim(),
        },
      });
      setRefundFormOpen(false);
      setRefundAmount('');
      setRefundNotes('');
      await loadAllAdminData(session.token);
      showSuccess(`Refunded ${formatPeso(amountNum)} from advance credit.`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setRefundSaving(false);
    }
  }

  async function handleAssignTenantStay(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !viewingTenant) return;
    setAssignLeaseBusy(true);
    setActionError(null);
    try {
      await apiRequest('/api/admin/leases', {
        method: 'POST',
        token: session.token,
        body: {
          tenantId: viewingTenant.tenant.id,
          roomId: assignLeaseRoomId,
          startDate: assignLeaseStart,
          endDate: assignLeaseEnd,
          monthlyRent: Number(assignLeaseRent),
          securityDeposit: Number(assignLeaseDeposit),
          status: 'active',
        },
      });
      await loadAllAdminData(session.token);
      showSuccess(`Assigned room stay to ${viewingTenant.profile.fullName}.`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setAssignLeaseBusy(false);
    }
  }

  async function handleAdminResetTenantPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !resetPwModalTenant) return;
    setResetPwBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/tenants/${resetPwModalTenant.tenant.id}/reset-password`, {
        method: 'POST',
        token: session.token,
        body: { newPassword: resetPwValue },
      });
      setResetPwModalTenant(null);
      setResetPwValue('');
      showSuccess('Boarder password updated.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setResetPwBusy(false);
    }
  }

  // Dormitelle & Room Helpers
  function inferRoomTypeFromCapacity(cap: number): RoomType {
    if (cap <= 1) return 'single';
    if (cap === 2) return 'double';
    return 'bedspace';
  }

  function suggestNextRoomForDormitelle(dorm: Dormitelle): { roomNumber: string; title: string } {
    const existing = rooms.filter((r) => r.dormitelleId === dorm.id);
    const shortBase = dorm.name.replace(/\s+dormitelle$/i, '').trim() || dorm.name;
    let prefix = shortBase.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || 'RM';
    let padLen = 2;
    let maxNum = 0;

    for (const rm of existing) {
      const match = rm.roomNumber.match(/^([A-Za-z]+)-(\d+)$/);
      if (match) {
        prefix = match[1].toUpperCase();
        padLen = Math.max(padLen, match[2].length);
        maxNum = Math.max(maxNum, Number(match[2]));
      }
    }

    const nextNum = maxNum > 0 ? maxNum + 1 : existing.length + 1;
    let candidate = `${prefix}-${String(nextNum).padStart(padLen, '0')}`;
    let bump = nextNum;
    const allUpper = new Set(rooms.map((r) => r.roomNumber.toUpperCase()));
    while (allUpper.has(candidate.toUpperCase())) {
      bump++;
      candidate = `${prefix}-${String(bump).padStart(padLen, '0')}`;
    }
    return { roomNumber: candidate, title: `${shortBase} Room ${bump}` };
  }

  function openNewDormitelleModal() {
    setEditingDormitelleId(null);
    setDormListingType('dormitory');
    setDormName('');
    setDormCategory('boarding_house');
    setDormRateBasis('per_head');
    setDormDefaultRate(1500);
    setDormDefaultCapacity(4);
    setDormDefaultDeposit(1500);
    setDormStatus('active');
    setDormAddress(settings?.address || '');
    setDormLat(DEFAULT_MAP_COORDS.latitude);
    setDormLng(DEFAULT_MAP_COORDS.longitude);
    setDormDesc('');
    setDormPhotoUrl('');
    setDormitelleModalOpen(true);
  }

  function openEditDormitelleModal(dorm: Dormitelle) {
    setEditingDormitelleId(dorm.id);
    setDormListingType(dorm.listingType === 'unit' ? 'unit' : 'dormitory');
    setDormName(dorm.name);
    setDormCategory(dorm.propertyCategory);
    setDormRateBasis(dorm.rateBasis);
    setDormDefaultRate(dorm.defaultMonthlyRate || 7500);
    setDormDefaultCapacity(dorm.defaultCapacity || 1);
    setDormDefaultDeposit(dorm.defaultSecurityDeposit ?? 0);
    setDormStatus(dorm.status);
    setDormAddress(dorm.address);
    setDormLat(dorm.latitude);
    setDormLng(dorm.longitude);
    setDormDesc(dorm.description);
    setDormPhotoUrl(dorm.photoUrl || '');
    setDormitelleModalOpen(true);
  }

  function closeDormitelleModal() {
    setDormitelleModalOpen(false);
    void flushPendingRoomUploads();
  }

  async function handleSaveDormitelle(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    if (!dormPhotoUrl.trim()) {
      showError('Cover photo is required. Upload a photo before saving.');
      return;
    }
    if (dormListingType === 'unit') {
      if (!Number.isFinite(Number(dormDefaultRate)) || Number(dormDefaultRate) <= 0) {
        showError('Monthly rent is required for a standalone unit. Enter an amount greater than ₱0.');
        return;
      }
      if (!Number.isInteger(Number(dormDefaultCapacity)) || Number(dormDefaultCapacity) < 1) {
        showError('Capacity must be at least 1 bed. Update the capacity and try again.');
        return;
      }
    }
    setDormSaving(true);
    setActionError(null);
    try {
      const payload =
        dormListingType === 'unit'
          ? {
              name: dormName.trim(),
              listingType: 'unit' as ListingType,
              propertyCategory: dormCategory,
              rateBasis: dormRateBasis,
              defaultMonthlyRate: Number(dormDefaultRate),
              defaultCapacity: Number(dormDefaultCapacity),
              defaultSecurityDeposit: Number(dormDefaultDeposit || 0),
              status: dormStatus,
              address: dormAddress.trim(),
              latitude: Number(dormLat),
              longitude: Number(dormLng),
              description: dormDesc.trim(),
              photoUrl: dormPhotoUrl.trim(),
            }
          : {
              name: dormName.trim(),
              listingType: 'dormitory' as ListingType,
              propertyCategory: dormCategory,
              status: dormStatus,
              address: dormAddress.trim(),
              latitude: Number(dormLat),
              longitude: Number(dormLng),
              description: dormDesc.trim(),
              photoUrl: dormPhotoUrl.trim(),
            };
      if (editingDormitelleId) {
        await apiRequest(`/api/admin/dormitelles/${editingDormitelleId}`, {
          method: 'PATCH',
          token: session.token,
          body: payload,
        });
        showSuccess(dormListingType === 'unit' ? 'Standalone unit updated.' : 'Dormitory updated.');
      } else {
        const res = await apiRequest<{ dormitelle: Dormitelle }>('/api/admin/dormitelles', {
          method: 'POST',
          token: session.token,
          body: payload,
        });
        if (res.dormitelle.listingType !== 'unit') {
          setSelectedDormitelleId(res.dormitelle.id);
        }
        showSuccess(
          res.dormitelle.listingType === 'unit'
            ? 'Standalone unit created and ready for applications.'
            : 'Dormitory created. Add rooms one by one.'
        );
      }
      await flushPendingRoomUploads([dormPhotoUrl.trim()]);
      setDormitelleModalOpen(false);
      await loadAllAdminData(session.token);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setDormSaving(false);
    }
  }

  function requestDeleteDormitelle(dorm: Dormitelle) {
    if (!session) return;
    const isUnit = dorm.listingType === 'unit';
    openConfirm({
      title: `Delete ${dorm.name}?`,
      message: isUnit
        ? 'This standalone unit will be removed permanently.'
        : 'This dormitory has no rooms assigned and will be removed permanently.',
      confirmLabel: isUnit ? 'Delete unit' : 'Delete dormitory',
      tone: 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/dormitelles/${dorm.id}`, {
          method: 'DELETE',
          token: session.token,
        });
        if (selectedDormitelleId === dorm.id) setSelectedDormitelleId('all');
        setDormitelleModalOpen(false);
        await loadAllAdminData(session.token);
        showSuccess(`${dorm.name} deleted.`);
      },
    });
  }

  function applyDormitelleDefaultsToNewRoom(dorm: Dormitelle) {
    const suggested = suggestNextRoomForDormitelle(dorm);
    setRoomNumber(suggested.roomNumber);
    setRoomTitle(suggested.title);
    setPropertyCategory(dorm.propertyCategory);
    const defaultCap = dorm.defaultCapacity > 0 ? dorm.defaultCapacity : 4;
    const defaultRate = dorm.defaultMonthlyRate > 0 ? dorm.defaultMonthlyRate : 1500;
    const defaultDep = dorm.defaultSecurityDeposit > 0 ? dorm.defaultSecurityDeposit : defaultRate;
    setRoomType(inferRoomTypeFromCapacity(defaultCap));
    setCapacity(defaultCap);
    setMonthlyRate(defaultRate);
    setRateBasis(dorm.rateBasis || 'per_head');
    setSecurityDeposit(defaultDep);
    setRoomAddress(dorm.address);
    setRoomLat(dorm.latitude);
    setRoomLng(dorm.longitude);
    setRoomDesc(dorm.description);
    setRoomPhotoUrl(dorm.photoUrl || '');
  }

  // Room Handlers
  function openNewRoomModal(prefillDorm?: Dormitelle | null, presetCategory?: PropertyCategory) {
    const candidateDorm =
      prefillDorm !== undefined
        ? prefillDorm
        : selectedDormitelle && selectedDormitelle.status === 'active'
        ? selectedDormitelle
        : null;
    const targetDorm = candidateDorm && candidateDorm.listingType !== 'unit' ? candidateDorm : null;
    setEditingRoomId(null);
    setManualOccupants(0);
    setRoomStatus('operational');
    setFloor(1);
    if (targetDorm) {
      setRoomDormitelleId(targetDorm.id);
      applyDormitelleDefaultsToNewRoom(targetDorm);
    } else {
      const cat = presetCategory || (roomCategoryFilter === 'studio_type' ? 'studio_type' : 'boarding_house');
      const isStudio = cat === 'studio_type';
      setRoomDormitelleId('');
      setRoomNumber('');
      setRoomTitle('');
      setPropertyCategory(cat);
      setRoomType(isStudio ? 'single' : 'bedspace');
      setCapacity(isStudio ? 1 : 4);
      setMonthlyRate(isStudio ? 7500 : 1500);
      setRateBasis(isStudio ? 'per_room' : 'per_head');
      setSecurityDeposit(isStudio ? 7500 : 1500);
      setRoomAddress(settings?.address || '');
      setRoomLat(DEFAULT_MAP_COORDS.latitude);
      setRoomLng(DEFAULT_MAP_COORDS.longitude);
      setRoomDesc('');
      setRoomPhotoUrl('');
    }
    const draft: Record<string, { enabled: boolean; isIncluded: boolean; extraFee: number }> = {};
    for (const u of utilities) {
      draft[u.id] = { enabled: false, isIncluded: true, extraFee: 0 };
    }
    setRoomUtilityDraft(draft);
    setRoomModalOpen(true);
  }

  function handleRoomCategoryChange(nextCat: PropertyCategory) {
    setPropertyCategory(nextCat);
    if (!editingRoomId && !roomDormitelleId) {
      if (nextCat === 'studio_type') {
        setRoomType('single');
        setCapacity(1);
        setRateBasis('per_room');
        setMonthlyRate(7500);
        setSecurityDeposit(7500);
      } else {
        setRoomType('bedspace');
        setCapacity(4);
        setRateBasis('per_head');
        setMonthlyRate(1500);
        setSecurityDeposit(1500);
      }
    }
  }

  function handleDormCategoryChange(nextCat: PropertyCategory) {
    setDormCategory(nextCat);
    if (!editingDormitelleId) {
      if (nextCat === 'studio_type') {
        setDormRateBasis('per_room');
        setDormDefaultCapacity(1);
        setDormDefaultRate(7500);
        setDormDefaultDeposit(7500);
      } else {
        setDormRateBasis('per_head');
        setDormDefaultCapacity(4);
        setDormDefaultRate(1500);
        setDormDefaultDeposit(1500);
      }
    }
  }

  function handleRoomDormitelleChange(nextId: string) {
    setRoomDormitelleId(nextId);
    if (!editingRoomId && nextId) {
      const dorm = dormitelles.find((d) => d.id === nextId);
      if (dorm) {
        applyDormitelleDefaultsToNewRoom(dorm);
      }
    }
  }

  function openEditRoomModal(room: Room) {
    setEditingRoomId(room.id);
    setRoomDormitelleId(room.dormitelleId || '');
    setRoomNumber(room.roomNumber);
    setRoomTitle(room.title);
    setPropertyCategory(room.propertyCategory);
    setRoomType(room.roomType === 'quad' ? 'bedspace' : room.roomType);
    setFloor(room.floor);
    setCapacity(room.capacity);
    setMonthlyRate(room.monthlyRate);
    setRateBasis(room.rateBasis || 'per_room');
    setSecurityDeposit(room.securityDeposit);
    setManualOccupants(room.manualOccupants ?? 0);
    setRoomStatus(room.status);
    setRoomAddress(room.address);
    setRoomLat(room.latitude);
    setRoomLng(room.longitude);
    setRoomDesc(room.description);
    setRoomPhotoUrl(room.photoUrl || '');
    const draft: Record<string, { enabled: boolean; isIncluded: boolean; extraFee: number }> = {};
    for (const u of utilities) {
      const match = (room.utilities || []).find((link) => link.utilityId === u.id);
      draft[u.id] = match
        ? { enabled: true, isIncluded: match.isIncluded, extraFee: match.extraFee }
        : { enabled: false, isIncluded: true, extraFee: 0 };
    }
    setRoomUtilityDraft(draft);
    setRoomModalOpen(true);
  }

  async function handleQuickAddUtility() {
    if (!session || newUtilityName.trim().length < 2) return;
    setAddingUtility(true);
    try {
      const res = await apiRequest<{ utility: Utility }>('/api/admin/utilities', {
        method: 'POST',
        token: session.token,
        body: { name: newUtilityName.trim() },
      });
      setUtilities((prev) => [...prev, res.utility]);
      setRoomUtilityDraft((prev) => ({
        ...prev,
        [res.utility.id]: { enabled: true, isIncluded: true, extraFee: 0 },
      }));
      setNewUtilityName('');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setAddingUtility(false);
    }
  }

  function closeRoomModal() {
    setRoomModalOpen(false);
    void flushPendingRoomUploads();
  }

  async function handleSaveRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setRoomSaving(true);
    setActionError(null);
    try {
      const utilityAssignments = Object.entries(roomUtilityDraft)
        .filter(([, cfg]) => cfg.enabled)
        .map(([utilityId, cfg]) => ({
          utilityId,
          isIncluded: cfg.isIncluded,
          extraFee: cfg.isIncluded ? 0 : Number(cfg.extraFee || 0),
        }));
      const payload = {
        roomNumber,
        title: roomTitle,
        dormitelleId: roomDormitelleId || null,
        propertyCategory,
        floor: Number(floor),
        roomType,
        capacity: Number(capacity),
        monthlyRate: Number(monthlyRate),
        rateBasis,
        securityDeposit: Number(securityDeposit),
        manualOccupants: Math.max(0, Math.min(Number(capacity) || 20, Number(manualOccupants) || 0)),
        status: roomStatus,
        address: roomAddress,
        latitude: Number(roomLat),
        longitude: Number(roomLng),
        photoUrl: roomPhotoUrl.trim() || null,
        description: roomDesc,
        utilityAssignments,
      };
      if (editingRoomId) {
        await apiRequest(`/api/admin/rooms/${editingRoomId}`, {
          method: 'PATCH',
          token: session.token,
          body: payload,
        });
        showSuccess('Room saved.');
      } else {
        await apiRequest('/api/admin/rooms', {
          method: 'POST',
          token: session.token,
          body: payload,
        });
        showSuccess('Room added.');
      }
      await flushPendingRoomUploads([roomPhotoUrl.trim()]);
      setRoomModalOpen(false);
      await loadAllAdminData(session.token);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setRoomSaving(false);
    }
  }

  function requestArchiveRoom(room: Room) {
    if (!session) return;
    openConfirm({
      title: `Archive Room ${room.roomNumber}?`,
      message: `Archiving hides Room ${room.roomNumber} (${room.title}) from public viewing and new applications. Rooms with active boarders cannot be archived.`,
      confirmLabel: 'Archive room',
      tone: 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/rooms/${room.id}`, {
          method: 'PATCH',
          token: session.token,
          body: { status: 'closed' },
        });
        await loadAllAdminData(session.token);
        showSuccess(`Room ${room.roomNumber} archived.`);
      },
    });
  }

  // Maintenance Handlers
  function openTicketModal(ticket: MaintenanceTicket) {
    setEditingTicket(ticket);
    setTicketStatusDraft(ticket.status);
    setTicketNotesDraft(ticket.adminNotes || '');
  }

  async function handleSaveTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !editingTicket) return;
    setTicketSaving(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/tickets/${editingTicket.id}`, {
        method: 'PATCH',
        token: session.token,
        body: {
          status: ticketStatusDraft,
          adminNotes: ticketNotesDraft.trim() || null,
        },
      });
      setEditingTicket(null);
      await loadAllAdminData(session.token);
      showSuccess('Maintenance request updated.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setTicketSaving(false);
    }
  }

  // Announcement Handlers
  function openNewAnnouncementModal() {
    setEditingAnnId(null);
    setAnnTitle('');
    setAnnBody('');
    setAnnCategory('general');
    setAnnAudience('public');
    setAnnPinned(false);
    setAnnPhotoUrl('');
    setAnnModalOpen(true);
  }

  function openEditAnnouncementModal(ann: Announcement) {
    setEditingAnnId(ann.id);
    setAnnTitle(ann.title);
    setAnnBody(ann.body);
    setAnnCategory(ann.category);
    setAnnAudience(ann.audience || 'public');
    setAnnPinned(ann.isPinned);
    setAnnPhotoUrl(ann.photoUrl || '');
    setAnnModalOpen(true);
  }

  async function handleSaveAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    if (!editingAnnId) {
      openConfirm({
        title: `Publish announcement "${annTitle.trim()}"?`,
        message:
          annAudience === 'public'
            ? 'This notice will appear on the public website and in boarder accounts.'
            : 'This notice will appear to logged-in users and boarders.',
        confirmLabel: 'Publish announcement',
        tone: 'primary',
        onConfirm: async () => {
          await apiRequest('/api/admin/announcements', {
            method: 'POST',
            token: session.token,
            body: {
              title: annTitle.trim(),
              body: annBody.trim(),
              category: annCategory,
              audience: annAudience,
              isPinned: annPinned,
              photoUrl: annPhotoUrl.trim() || null,
            },
          });
          setAnnModalOpen(false);
          await loadAllAdminData(session.token);
          showSuccess('Announcement published.');
        },
      });
      return;
    }

    setAnnSaving(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/announcements/${editingAnnId}`, {
        method: 'PATCH',
        token: session.token,
        body: {
          title: annTitle.trim(),
          body: annBody.trim(),
          category: annCategory,
          audience: annAudience,
          isPinned: annPinned,
          photoUrl: annPhotoUrl.trim() || null,
        },
      });
      setAnnModalOpen(false);
      await loadAllAdminData(session.token);
      showSuccess('Announcement updated.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setAnnSaving(false);
    }
  }

  function requestDeleteAnnouncement(ann: Announcement) {
    if (!session) return;
    openConfirm({
      title: `Delete announcement "${ann.title}"?`,
      message: 'This notice will be permanently removed for all visitors and boarders.',
      confirmLabel: 'Delete announcement',
      tone: 'danger',
      onConfirm: async () => {
        await apiRequest(`/api/admin/announcements/${ann.id}`, {
          method: 'DELETE',
          token: session.token,
        });
        await loadAllAdminData(session.token);
        showSuccess('Announcement deleted.');
      },
    });
  }

  // Reports Export
  function handleExportCsv() {
    if (!reports) return;
    const stamp = todayPH();
    if (reportTab === 'occupancy') {
      downloadCsvFile(
        `res-occupancy-${stamp}.csv`,
        ['Room', 'Title', 'Status', 'Capacity', 'Occupied', 'Free Beds', 'Monthly Rate (PHP)'],
        reports.occupancy.rooms.map((r) => [
          r.roomNumber,
          r.title,
          r.status,
          r.capacity,
          r.occupants,
          r.bedsFree,
          r.monthlyRate.toFixed(2),
        ])
      );
      showSuccess('Occupancy CSV downloaded.');
      return;
    }
    if (reportTab === 'collections') {
      downloadCsvFile(
        `res-collections-${stamp}.csv`,
        ['Date', 'Bill Number', 'Tenant', 'Room', 'Method', 'Reference', 'Amount (PHP)'],
        reports.collections.payments.map((p) => [
          formatDatePH(p.paidAt),
          p.invoiceNumber || '',
          p.tenantName || '',
          p.roomNumber || '',
          paymentMethodLabel(p.method),
          p.referenceNo || '',
          p.amount.toFixed(2),
        ])
      );
      showSuccess('Collections CSV downloaded.');
      return;
    }
    downloadCsvFile(
      `res-unpaid-bills-${stamp}.csv`,
      ['Bill Number', 'Tenant', 'Room', 'Due Date', 'Status', 'Amount Due (PHP)', 'Balance (PHP)'],
      reports.unpaidBills.bills.map((b) => [
        b.invoiceNumber,
        b.tenantName || '',
        b.roomNumber || '',
        formatDatePH(b.dueDate),
        b.paymentStatus,
        b.amountDue.toFixed(2),
        b.balance.toFixed(2),
      ])
    );
    showSuccess('Unpaid bills CSV downloaded.');
  }

  // Settings Handlers
  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setSettingsSaving(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ settings: DormitorySettings }>('/api/admin/settings', {
        method: 'PUT',
        token: session.token,
        body: {
          businessName: settingsBusinessName,
          address: settingsAddress,
          contactNumber: settingsContact,
          email: settingsEmail,
          paymentInstructions: settingsPaymentInstr,
          dueDay: Number(settingsDueDay),
          houseRules: settingsHouseRules,
          heroPhotoUrl: settingsHeroPhotoUrl.trim() || null,
        },
      });
      setSettings(res.settings);
      setSettingsHeroPhotoUrl(res.settings.heroPhotoUrl || '');
      await flushPendingRoomUploads(res.settings.heroPhotoUrl ? [res.settings.heroPhotoUrl] : []);
      showSuccess('Settings saved.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setSettingsSaving(false);
    }
  }

  async function handleChangeAdminPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setActionError(null);
    if (!adminNewPwStrength.valid) {
      showError(
        'New password must be 12+ characters with letters & numbers, or 8+ characters with uppercase, lowercase, number, and symbol.'
      );
      return;
    }
    if (adminNewPw !== adminConfirmPw) {
      showError('New passwords do not match.');
      return;
    }
    setPwSaving(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        token: session.token,
        body: {
          currentPassword: adminCurrPw,
          newPassword: adminNewPw,
        },
      });
      setAdminCurrPw('');
      setAdminNewPw('');
      setAdminConfirmPw('');
      showSuccess('Password changed.');
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setPwSaving(false);
    }
  }

  async function handleMarkAllRead() {
    if (!session) return;
    await apiRequest('/api/admin/notifications/read-all', {
      method: 'POST',
      token: session.token,
    });
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  }

  async function handleNotificationClick(n: AdminNotification) {
    if (!session) return;
    if (!n.isRead) {
      await apiRequest(`/api/admin/notifications/${n.id}/read`, {
        method: 'POST',
        token: session.token,
      });
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
    }
    setNotifOpen(false);
    if (n.type === 'application' || n.type === 'appointment' || n.type === 'reservation' || n.type === 'inquiry') {
      setSection('applications');
    } else if (n.type === 'payment') {
      setSection('payments');
    } else if (n.type === 'move_out') {
      setSection('tenants');
    } else if (n.type === 'ticket') {
      setSection('maintenance');
    }
  }

  // Unauthenticated Admin Login Screen (Private standalone surface, zero user-portal links)
  if (!session) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#FBF8F3] px-4 py-12 text-[#3B2A22]">
        <div className="mb-6 flex flex-col items-center gap-1.5 text-center">
          <BrandMark variant="horizontal" />
          <span className="text-[13px] font-medium tracking-wide text-[#8A6249]">
            Private Admin Console
          </span>
        </div>

        <div className="w-full max-w-md rounded-[16px] border border-[#EBE1D4] bg-white p-6 sm:p-8">
          <h2 className="font-display text-[22px] font-bold text-[#3B2A22]">
            {authStatus?.needsBootstrap ? 'Set up admin account' : 'Admin log in'}
          </h2>
          <p className="mt-1 text-[15px] text-[#3B2A22]/80">
            {authStatus?.needsBootstrap
              ? 'Create the owner password for the authorized admin account.'
              : 'Sign in with your authorized administrator email or Google account.'}
          </p>

          {authError && (
            <div
              role="alert"
              className="mt-4 rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC] px-3.5 py-2.5 text-sm font-medium text-[#3B2A22]"
            >
              {authError}
            </div>
          )}

          <div className="mt-5">
              {externalGoogleUrl ? (
                <a
                  href={externalGoogleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setExternalGoogleUrl(null)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-[10px] border border-[#3B2A22] bg-[#FBF8F3] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Open Google Sign-In in new tab
                </a>
              ) : (
                <button
                  type="button"
                  disabled={googleAuthBusy || authBusy}
                  onClick={() => void handleAdminGoogleSignIn()}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                  {googleAuthBusy ? 'Preparing Google Sign-In...' : 'Continue with Google'}
                </button>
              )}

              <div className="relative my-4 flex items-center">
                <div className="flex-grow border-t border-[#EBE1D4]" />
                <span className="px-3 text-[13px] text-[#8A6249]">or</span>
                <div className="flex-grow border-t border-[#EBE1D4]" />
              </div>
            </div>

          <form onSubmit={handleAdminAuth} className="mt-4 space-y-4">
            {authStatus?.needsBootstrap && (
              <div>
                <label htmlFor="admin-fullname" className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]">
                  Owner name
                </label>
                <input
                  id="admin-fullname"
                  type="text"
                  required
                  autoComplete="name"
                  value={loginFullName}
                  onChange={(e) => {
                    if (authError) setAuthError(null);
                    setLoginFullName(e.target.value);
                  }}
                  placeholder="Enter owner name"
                  className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            )}

            <div>
              <label htmlFor="admin-email" className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]">
                Email
              </label>
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="email"
                value={loginEmail}
                onChange={(e) => {
                  if (authError) setAuthError(null);
                  setLoginEmail(e.target.value);
                }}
                placeholder="Enter authorized admin email"
                className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
              {authStatus?.needsBootstrap && authStatus?.adminEmailConfigured && (
                <p className="mt-1 text-[13px] text-[#8A6249]">
                  Must match the server&apos;s configured ADMIN_EMAIL environment variable.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="admin-password" className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]">
                Password
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  autoComplete={authStatus?.needsBootstrap ? 'new-password' : 'current-password'}
                  value={loginPassword}
                  onChange={(e) => {
                    if (authError) setAuthError(null);
                    setLoginPassword(e.target.value);
                  }}
                  placeholder="Enter password"
                  className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-white py-2 pl-3.5 pr-10 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((prev) => !prev)}
                  className="absolute right-1 top-1/2 flex min-h-[38px] min-w-[38px] -translate-y-1/2 items-center justify-center text-[#8A6249] hover:text-[#3B2A22]"
                  aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                >
                  {showLoginPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {!authStatus?.needsBootstrap && loginRequires2FA && (
              <div>
                <label htmlFor="admin-totp" className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]">
                  6-digit authenticator code (2FA)
                </label>
                <input
                  id="admin-totp"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  pattern="\d{6}"
                  autoComplete="one-time-code"
                  value={loginTotpCode}
                  onChange={(e) => {
                    if (authError) setAuthError(null);
                    setLoginTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  placeholder="000000"
                  className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 font-mono text-[15px] tracking-[0.25em] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            )}

            {authStatus?.needsBootstrap && (
              <div>
                <label htmlFor="admin-confirm" className="mb-1.5 block text-[13px] font-semibold text-[#3B2A22]">
                  Confirm password
                </label>
                <input
                  id="admin-confirm"
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={loginConfirmPassword}
                  onChange={(e) => {
                    if (authError) setAuthError(null);
                    setLoginConfirmPassword(e.target.value);
                  }}
                  placeholder="Confirm password"
                  className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
                <p className="mt-1 text-[13px] text-[#8A6249]">
                  Strength: {bootstrapPwStrength.label} (12+ chars with letters &amp; numbers, or 8+ chars with upper, lower, number &amp; symbol)
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={authBusy}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#3B2A22] px-4 py-2.5 text-[15px] font-semibold text-white transition-colors hover:bg-[#2D201A] disabled:opacity-60"
            >
              <Lock className="h-4 w-4" />
              {authBusy
                ? authStatus?.needsBootstrap
                  ? 'Creating account...'
                  : 'Logging in...'
                : authStatus?.needsBootstrap
                ? 'Create admin account'
                : 'Log in'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const navItems: {
    id: AdminSection;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    {
      id: 'tenants',
      label: 'Boarders',
      icon: Users,
      badge: pendingMoveOuts.length,
    },
    { id: 'bills', label: 'Bills', icon: FileText, badge: kpis?.overdueInvoices || 0 },
    {
      id: 'payments',
      label: 'Payments',
      icon: CreditCard,
      badge: pendingProofsList.length,
    },
    { id: 'payment_settings', label: 'Payment Settings', icon: SlidersHorizontal },
    {
      id: 'applications',
      label: 'Applications',
      icon: FileText,
      badge: pendingApplicationsList.length,
    },
    { id: 'rooms', label: 'Rooms', icon: DoorOpen },
    {
      id: 'maintenance',
      label: 'Maintenance',
      icon: Wrench,
      badge: kpis?.openTickets || 0,
    },
    { id: 'announcements', label: 'Announcements', icon: Megaphone },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const pageMeta: Record<AdminSection, { title: string; subtitle: string }> = {
    dashboard: {
      title: 'Dashboard',
      subtitle: 'Collectibles, monthly collections, overdue bills, and pending payment reviews.',
    },
    tenants: {
      title: 'Boarders',
      subtitle: 'Boarder stays, room assignments, contact details, and balances.',
    },
    bills: {
      title: 'Bills',
      subtitle: 'Create bills, generate monthly rent, and inspect payment ledgers.',
    },
    payments: {
      title: 'Payments',
      subtitle: 'Review payment reports, record cash payments, and track audit history.',
    },
    payment_settings: {
      title: 'Payment Settings',
      subtitle: 'Configure GCash, Maya, and Bank Transfer QR codes and account details.',
    },
    applications: {
      title: 'Applications',
      subtitle: 'Review room applications and approve or reject applicants.',
    },
    rooms: {
      title: 'Listings & rooms',
      subtitle: 'Manage dormitories, standalone units, rooms, and bed availability.',
    },
    maintenance: {
      title: 'Maintenance',
      subtitle: 'Track repair requests and update status for boarders.',
    },
    announcements: {
      title: 'Announcements',
      subtitle: 'Publish notices for visitors and boarders.',
    },
    reports: {
      title: 'Reports',
      subtitle: 'Review occupancy, collections, and unpaid bills or export CSV.',
    },
    settings: {
      title: 'Settings',
      subtitle: 'Manage dormitory details, due day, house rules, and admin password.',
    },
  };

  return (
    <div className="min-h-screen bg-[#FBF8F3] text-[#3B2A22] lg:flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#3B2A22]/35 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Latte Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-[#EBE1D4] bg-[#F3EADF] transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-[#EBE1D4] px-5 py-4">
          <div className="flex flex-col gap-0.5">
            <BrandMark variant="compact" />
            <div className="text-[13px] font-medium text-[#8A6249]">
              {settings?.businessName ? `${settings.businessName} · Admin` : 'Admin Console'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-[10px] p-1 text-[#3B2A22] hover:bg-white/60 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-[99px] px-3.5 py-2 text-left text-[15px] transition-colors ${
                  active
                    ? 'border border-[#EBE1D4] bg-white font-semibold text-[#3B2A22]'
                    : 'font-medium text-[#3B2A22] hover:bg-white/60'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#3B2A22]' : 'text-[#8A6249]'}`} />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="rounded-[99px] border border-[#EBE1D4] bg-white px-2 py-0.5 font-mono text-[12px] font-semibold tabular-nums text-[#3B2A22]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#EBE1D4] p-3">
          <button
            type="button"
            onClick={handleAdminLogout}
            className="flex w-full items-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[14px] font-semibold text-[#3B2A22] transition-colors hover:bg-[#F3D6CC]/45"
          >
            <LogOut className="h-4 w-4 text-[#8A6249]" />
            Log out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 border-b border-[#EBE1D4] bg-[#FBF8F3]/95 px-4 py-4 backdrop-blur-sm sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="rounded-[10px] border border-[#EBE1D4] bg-white p-2 text-[#3B2A22] hover:bg-[#F3EADF] lg:hidden"
                aria-label="Open menu"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div>
                <h1 className="font-display text-[26px] font-bold leading-tight text-[#3B2A22] sm:text-[32px]">
                  {pageMeta[section].title}
                </h1>
                <p className="hidden text-[15px] text-[#3B2A22]/80 sm:block">
                  {pageMeta[section].subtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {section === 'bills' && (
                <button
                  type="button"
                  onClick={openCreateBillModal}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                >
                  <Plus className="h-4 w-4" />
                  Create bill
                </button>
              )}
              {section === 'payments' && (
                <button
                  type="button"
                  onClick={() => openCashPaymentModal()}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                >
                  <Plus className="h-4 w-4" />
                  Record Payment
                </button>
              )}
              {section === 'rooms' && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={openNewDormitelleModal}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    <Plus className="h-4 w-4 text-[#8A6249]" />
                    Add listing
                  </button>
                  <button
                    type="button"
                    onClick={() => openNewRoomModal()}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                  >
                    <Plus className="h-4 w-4" />
                    Add room
                  </button>
                </div>
              )}
              {section === 'announcements' && (
                <button
                  type="button"
                  onClick={openNewAnnouncementModal}
                  className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                >
                  <Plus className="h-4 w-4" />
                  Add announcement
                </button>
              )}
              {section === 'reports' && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={!reports}
                  className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  <Download className="h-4 w-4" />
                  Export CSV
                </button>
              )}

              {/* Notifications Bell */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className="relative rounded-[10px] border border-[#EBE1D4] bg-white p-2.5 text-[#3B2A22] hover:bg-[#F3EADF]"
                  aria-label="Notifications"
                >
                  <Bell className="h-4 w-4 text-[#8A6249]" />
                  {unreadNotifCount > 0 && (
                    <span className="absolute -right-1 -top-1 rounded-[99px] border border-[#E6BFB1] bg-[#F3D6CC] px-1.5 font-mono text-[10px] font-bold text-[#3B2A22]">
                      {unreadNotifCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-80 rounded-[16px] border border-[#EBE1D4] bg-white">
                    <div className="flex items-center justify-between border-b border-[#EBE1D4] px-4 py-3">
                      <span className="font-display text-[16px] font-bold text-[#3B2A22]">Alerts</span>
                      {unreadNotifCount > 0 && (
                        <button
                          type="button"
                          onClick={handleMarkAllRead}
                          className="text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                        >
                          Mark all read
                        </button>
                      )}
                    </div>
                    <div className="max-h-80 divide-y divide-[#EBE1D4] overflow-y-auto">
                      {notifications.length === 0 ? (
                        <p className="px-4 py-6 text-center text-[13px] text-[#8A6249]">No alerts yet.</p>
                      ) : (
                        notifications.slice(0, 15).map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => void handleNotificationClick(n)}
                            className={`block w-full px-4 py-3 text-left transition-colors hover:bg-[#FBF8F3] ${
                              n.isRead ? 'bg-white' : 'bg-[#F3EADF]/60'
                            }`}
                          >
                            <div className="text-[13px] font-semibold text-[#3B2A22]">{n.title}</div>
                            <div className="mt-0.5 text-[13px] text-[#3B2A22]/85">{n.body}</div>
                            <div className="mt-1 font-mono text-[12px] text-[#8A6249]">
                              {formatDatePH(n.createdAt)}
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Feedback Banners */}
        <div className="space-y-2 px-4 pt-4 sm:px-6">
          {liveToast && (
            <div className="flex items-center justify-between gap-3 rounded-[16px] border border-[#E8CE9F] bg-[#F6E3C2] px-4 py-3 text-[14px] text-[#3B2A22]">
              <div>
                <span className="font-semibold">{liveToast.title}: </span>
                <span>{liveToast.body}</span>
              </div>
              <button
                type="button"
                onClick={() => setLiveToast(null)}
                className="text-[13px] font-semibold text-[#3B2A22] hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}
          {actionToast && (
            <div className="flex items-center justify-between gap-3 rounded-[16px] border border-[#D2DEC0] bg-[#E3EAD3] px-4 py-3 text-[14px] font-medium text-[#3B2A22]">
              <span>{actionToast}</span>
              <button
                type="button"
                onClick={() => setActionToast(null)}
                className="text-[13px] font-semibold text-[#3B2A22] hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}
          {actionError && (
            <div className="flex items-center justify-between gap-3 rounded-[16px] border border-[#E6BFB1] bg-[#F3D6CC] px-4 py-3 text-[14px] font-medium text-[#3B2A22]">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-[13px] font-semibold text-[#3B2A22] hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Page Body */}
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          {/* 1. DASHBOARD */}
          {section === 'dashboard' && (
            <div className="space-y-6">
              {/* 4 Summary Cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Total collectible</div>
                  <div className="mt-2 font-mono text-[26px] font-bold tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(kpis?.outstandingBalance ?? 0)}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setBillFilter('unpaid');
                      setSection('bills');
                    }}
                    className="mt-1.5 text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    <span className="font-mono">{kpis?.unpaidInvoicesCount ?? 0}</span> unpaid bill{(kpis?.unpaidInvoicesCount ?? 0) === 1 ? '' : 's'}
                  </button>
                </div>

                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Collected this month</div>
                  <div className="mt-2 font-mono text-[26px] font-bold tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(kpis?.collectedThisMonth ?? 0)}
                  </div>
                  <div className="mt-1.5 text-[13px] text-[#3B2A22]/80">
                    <span className="font-mono font-semibold">{kpis?.occupiedBeds ?? 0}</span> of{' '}
                    <span className="font-mono font-semibold">{kpis?.totalBeds ?? 0}</span> beds (
                    <span className="font-mono font-semibold">{kpis?.occupancyRate ?? 0}%</span>)
                  </div>
                </div>

                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Overdue bills</div>
                  <div className="mt-2 font-mono text-[26px] font-bold tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {kpis?.overdueInvoices ?? 0}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setBillFilter('overdue');
                      setSection('bills');
                    }}
                    className="mt-1.5 text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    View overdue bills
                  </button>
                </div>

                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Pending reviews</div>
                  <div className="mt-2 font-mono text-[26px] font-bold tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {pendingProofsList.length}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentTab('pending');
                      setSection('payments');
                    }}
                    className="mt-1.5 text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    Review payments (<span className="font-mono">{kpis?.pendingApplications ?? pendingApplicationsList.length}</span> apps)
                  </button>
                </div>
              </div>

              {/* Monthly Collections Bar Chart & Priority Action Queue */}
              {(() => {
                const revenueSeries = kpis?.monthlyRevenue || [];
                const maxRevenue = Math.max(1, ...revenueSeries.map((m) => m.amount));
                const sixMonthTotal = revenueSeries.reduce((sum, m) => sum + m.amount, 0);
                return (
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <section className="rounded-[16px] border border-[#EBE1D4] bg-white p-5 lg:col-span-7">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EBE1D4] pb-4">
                        <div>
                          <h2 className="font-display text-[20px] font-bold text-[#3B2A22]">
                            Monthly collections
                          </h2>
                          <p className="text-[13px] text-[#8A6249]">
                            Approved rent &amp; utility collections across recent months
                          </p>
                        </div>
                        <div className="text-right">
                          <div className="text-[13px] text-[#8A6249]">6-month total</div>
                          <div className="font-mono text-[18px] font-bold tabular-nums text-[#3B2A22]">
                            {formatPeso(sixMonthTotal)}
                          </div>
                        </div>
                      </div>

                      {revenueSeries.length === 0 ? (
                        <div className="flex h-48 items-center justify-center text-[15px] text-[#8A6249]">
                          No collection history recorded yet.
                        </div>
                      ) : (
                        <div className="mt-5 flex h-52 items-end gap-3 pt-4">
                          {revenueSeries.map((pt, idx) => {
                            const pct = Math.max(8, Math.round((pt.amount / maxRevenue) * 100));
                            const isLatest = idx === revenueSeries.length - 1;
                            return (
                              <div key={pt.month} className="flex flex-1 flex-col items-center gap-2">
                                <span className="font-mono text-[12px] font-medium tabular-nums text-[#3B2A22]">
                                  {pt.amount > 0 ? formatPeso(pt.amount) : '₱0'}
                                </span>
                                <div className="flex h-36 w-full items-end rounded-[10px] bg-[#FBF8F3] p-1">
                                  <div
                                    className={`w-full rounded-[8px] transition-all ${
                                      isLatest ? 'bg-[#3B2A22]' : 'bg-[#D49A5A]'
                                    }`}
                                    style={{ height: `${pt.amount > 0 ? pct : 6}%` }}
                                    title={`${pt.month}: ${formatPeso(pt.amount)}`}
                                  />
                                </div>
                                <span className="font-mono text-[12px] text-[#8A6249]">{pt.month}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    <section className="flex flex-col justify-between rounded-[16px] border border-[#EBE1D4] bg-white p-5 lg:col-span-5">
                      <div>
                        <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-4">
                          <div>
                            <h2 className="font-display text-[20px] font-bold text-[#3B2A22]">
                              Needs attention
                            </h2>
                            <p className="text-[13px] text-[#8A6249]">
                              Pending approvals, proofs, and open tasks
                            </p>
                          </div>
                        </div>

                        <div className="divide-y divide-[#EBE1D4]">
                          <div className="flex items-center justify-between gap-3 py-3">
                            <div>
                              <div className="text-[15px] font-semibold text-[#3B2A22]">
                                Room applications
                              </div>
                              <div className="font-mono text-[13px] text-[#8A6249]">
                                {pendingApplicationsList.length} pending
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSection('applications')}
                              className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                            >
                              Review
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-3 py-3">
                            <div>
                              <div className="text-[15px] font-semibold text-[#3B2A22]">
                                Payment proofs
                              </div>
                              <div className="font-mono text-[13px] text-[#8A6249]">
                                {pendingProofsList.length} awaiting check
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setPaymentTab('pending');
                                setSection('payments');
                              }}
                              className="rounded-[10px] bg-[#D49A5A] px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#C78A49]"
                            >
                              Verify now
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-3 py-3">
                            <div>
                              <div className="text-[15px] font-semibold text-[#3B2A22]">
                                Move-out notices
                              </div>
                              <div className="font-mono text-[13px] text-[#8A6249]">
                                {pendingMoveOuts.length} pending
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSection('tenants')}
                              className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                            >
                              Open
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-3 py-3">
                            <div>
                              <div className="text-[15px] font-semibold text-[#3B2A22]">
                                Open repairs
                              </div>
                              <div className="font-mono text-[13px] text-[#8A6249]">
                                {kpis?.openTickets ?? 0} active requests
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSection('maintenance')}
                              className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                            >
                              View
                            </button>
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>
                );
              })()}

              {/* Today's Action Queue */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Applications needing review */}
                <section className="rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="flex items-center justify-between border-b border-[#EBE1D4] px-5 py-4">
                    <h2 className="font-display text-[20px] font-bold text-[#3B2A22]">
                      Applications needing review (<span className="font-mono">{pendingApplicationsList.length}</span>)
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection('applications')}
                      className="text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                    >
                      View all
                    </button>
                  </div>
                  <div className="divide-y divide-[#EBE1D4]">
                    {pendingApplicationsList.length === 0 ? (
                      <p className="px-5 py-6 text-[15px] text-[#8A6249]">No pending applications right now.</p>
                    ) : (
                      pendingApplicationsList.slice(0, 5).map((app) => (
                        <div key={app.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                          <div className="min-w-0">
                            <div className="truncate text-[15px] font-semibold text-[#3B2A22]">
                              {app.applicantName || 'Applicant'}
                            </div>
                            <div className="text-[13px] text-[#3B2A22]/80">
                              Room <span className="font-mono">{app.roomNumber}</span> · Move-in{' '}
                              <span className="font-mono">{formatDatePH(app.preferredMoveInDate)}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => openReviewApplication(app)}
                            className="shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                          >
                            Review
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                {/* Payment proofs awaiting verification */}
                <section className="rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="flex items-center justify-between border-b border-[#EBE1D4] px-5 py-4">
                    <h2 className="font-display text-[20px] font-bold text-[#3B2A22]">
                      Payment proofs (<span className="font-mono">{pendingProofsList.length}</span>)
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection('payments')}
                      className="text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                    >
                      View payments
                    </button>
                  </div>
                  <div className="divide-y divide-[#EBE1D4]">
                    {pendingProofsList.length === 0 ? (
                      <p className="px-5 py-6 text-[15px] text-[#8A6249]">No payment proofs waiting for check.</p>
                    ) : (
                      pendingProofsList.slice(0, 5).map((proof) => (
                        <div key={proof.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                          <div className="min-w-0">
                            <div className="truncate text-[15px] font-semibold text-[#3B2A22]">
                              {proof.tenantName || 'Boarder'} ·{' '}
                              <span className="font-mono">{proof.invoiceNumber}</span>
                            </div>
                            <div className="text-[13px] text-[#3B2A22]/80">
                              <span className="font-mono font-semibold">{formatPeso(proof.amount)}</span> ·{' '}
                              {paymentMethodLabel(proof.method)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => openProofReviewModal(proof)}
                            className="shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                          >
                            View
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>

              {/* Boarders & Unpaid Balances Overview Table (Clean White, Thin Line Dividers, Pill Status Tags) */}
              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] px-5 py-4">
                  <div>
                    <h2 className="font-display text-[20px] font-bold text-[#3B2A22]">
                      Boarders &amp; unpaid balances (<span className="font-mono">{boarderSummary.totalBoarders}</span>)
                    </h2>
                    <p className="text-[13px] text-[#8A6249] tabular-nums">
                      <span className="font-mono">{boarderSummary.activeCount}</span> active ·{' '}
                      <span className="font-mono">{boarderSummary.unpaidBoardersCount}</span> with unpaid balance · Total unpaid{' '}
                      <span className="font-mono font-semibold text-[#3B2A22]">
                        {formatPeso(boarderSummary.totalUnpaidBalance)}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection('tenants')}
                    className="text-[13px] font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    View all boarders
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[15px]">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-5 py-3">Boarder</th>
                        <th className="px-4 py-3">Contact info</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Room &amp; place</th>
                        <th className="px-4 py-3 text-right">Unpaid balance</th>
                        <th className="px-5 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {tenants.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-8 text-center text-[15px] text-[#8A6249]">
                            No boarders recorded yet.
                          </td>
                        </tr>
                      ) : (
                        [...tenants]
                          .sort(
                            (a, b) =>
                              (b.outstandingBalance || 0) - (a.outstandingBalance || 0) ||
                              (b.activeLease ? 1 : 0) - (a.activeLease ? 1 : 0)
                          )
                          .slice(0, 6)
                          .map((item) => {
                            const lease = item.activeLease || item.leases[0] || null;
                            const rm = lease ? roomById.get(lease.roomId) : undefined;
                            const placeName = lease?.buildingName || rm?.buildingName || '';
                            const placeAddr = lease?.roomAddress || rm?.address || '';
                            const bal = item.outstandingBalance || 0;
                            const acctStatus =
                              item.accountStatus || (item.activeLease ? 'Active' : 'Registered');
                            const statusTone =
                              acctStatus === 'Active'
                                ? 'success'
                                : acctStatus === 'Moved out'
                                ? 'neutral'
                                : 'waiting';
                            return (
                              <tr key={item.tenant.id}>
                                <td className="px-5 py-3.5">
                                  <div className="font-semibold text-[#3B2A22]">
                                    {item.profile.fullName}
                                  </div>
                                  <div className="text-[13px] text-[#8A6249]">
                                    {item.profile.isManualPendingClaim && item.profile.preRegCode
                                      ? `Code: ${item.profile.preRegCode}`
                                      : lease
                                      ? categoryLabel(lease.propertyCategory || rm?.propertyCategory || 'boarding_house')
                                      : 'Unassigned'}
                                  </div>
                                </td>
                                <td className="px-4 py-3.5 text-[13px] text-[#3B2A22]">
                                  <div className="font-mono">{item.profile.phone || 'No mobile'}</div>
                                  <div className="text-[#8A6249]">{item.profile.email || 'No email'}</div>
                                </td>
                                <td className="px-4 py-3.5">
                                  <StatusBadge label={acctStatus} tone={statusTone} />
                                </td>
                                <td className="px-4 py-3.5 text-[13px] text-[#3B2A22]">
                                  {lease ? (
                                    <>
                                      <div className="font-medium">
                                        Room <span className="font-mono">{lease.roomNumber}</span> · {lease.roomTitle}
                                      </div>
                                      <div className="text-[#8A6249]">
                                        {placeName || placeAddr || 'Primary location'}
                                      </div>
                                    </>
                                  ) : (
                                    <span className="text-[#8A6249]">No room stay</span>
                                  )}
                                </td>
                                <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                                  <div className="font-semibold text-[#3B2A22]">{formatPeso(bal)}</div>
                                </td>
                                <td className="px-5 py-3.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => openTenantDetailModal(item)}
                                    className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    View
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* 2. APPLICATIONS */}
          {section === 'applications' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(['all', 'pending', 'approved', 'rejected', 'cancelled'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setAppStatusFilter(st);
                        setAppPage(1);
                      }}
                      className={`rounded-[10px] border px-3 py-1.5 text-xs font-semibold capitalize ${
                        appStatusFilter === st
                          ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                          : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A6249]" />
                  <input
                    type="text"
                    value={appSearch}
                    onChange={(e) => {
                      setAppSearch(e.target.value);
                      setAppPage(1);
                    }}
                    placeholder="Search applicant or room"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white py-1.5 pl-9 pr-3 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Applicant</th>
                        <th className="px-4 py-3">Room</th>
                        <th className="px-4 py-3">Preferred move-in</th>
                        <th className="px-4 py-3">Submitted</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {pagedApplications.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-[#8A6249]">
                            No room applications match your filter.
                          </td>
                        </tr>
                      ) : (
                        pagedApplications.map((app) => {
                          const badge = getApplicationStatusBadge(app.status);
                          return (
                            <tr key={app.id} >
                              <td className="px-4 py-3">
                                <div className="font-semibold text-[#3B2A22]">
                                  {app.applicantName || 'Applicant'}
                                </div>
                                <div className="text-xs text-[#8A6249]">{app.applicantEmail}</div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-[#3B2A22]">
                                  Room {app.roomNumber} · {app.roomTitle}
                                </div>
                                <div className="text-xs text-[#8A6249]">
                                  {app.bedsFree !== undefined ? `${app.bedsFree} free bed(s)` : ''}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-[#3B2A22]">
                                {formatDatePH(app.preferredMoveInDate)}
                              </td>
                              <td className="px-4 py-3 text-[#3B2A22]/80">
                                {formatDatePH(app.createdAt)}
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => openReviewApplication(app)}
                                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                >
                                  Review
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationControls
                  page={appPage}
                  pageSize={PAGE_SIZE}
                  totalItems={filteredApplications.length}
                  onPageChange={setAppPage}
                />
              </div>
            </div>
          )}

          {/* 3A. BILLS */}
          {section === 'bills' && (
            <div className="space-y-6">
              {/* Monthly Rent Generator & Room Electricity Split */}
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                {/* Monthly Rent Generator */}
                <section className="space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-5 xl:col-span-5">
                  <div>
                    <div className="flex items-center gap-2">
                      <RefreshCw className="h-4 w-4 text-[#3B2A22]" />
                      <h2 className="font-display text-base font-bold text-[#3B2A22]">
                        Monthly Rent
                      </h2>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#3B2A22]/80">
                      Generated automatically on the 1st of each month.
                    </p>
                  </div>

                  {(() => {
                    const currentPeriod = todayPH().slice(0, 7);
                    const isFuturePeriod =
                      /^\d{4}-\d{2}$/.test(rentGenPeriod) && rentGenPeriod > currentPeriod;
                    return (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="rent-gen-period"
                              className="mb-1 block text-xs font-semibold text-[#3B2A22]"
                            >
                              Billing period
                            </label>
                            <input
                              id="rent-gen-period"
                              type="month"
                              max={currentPeriod}
                              value={rentGenPeriod}
                              onChange={(e) => setRentGenPeriod(e.target.value)}
                              className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="rent-gen-boarder"
                              className="mb-1 block text-xs font-semibold text-[#3B2A22]"
                            >
                              Boarder
                            </label>
                            <select
                              id="rent-gen-boarder"
                              value={rentGenTenantId}
                              onChange={(e) => setRentGenTenantId(e.target.value)}
                              className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                            >
                              <option value="all">All boarders</option>
                              {tenants.map((t) => (
                                <option key={t.tenant.id} value={t.tenant.id}>
                                  {t.profile.fullName}
                                  {t.activeLease ? ` · Room ${t.activeLease.roomNumber}` : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {isFuturePeriod && (
                          <div className="rounded-[10px] border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#3B2A22]">
                            Future billing periods are locked. Choose the current month or earlier.
                          </div>
                        )}

                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={
                              rentGenBusy ||
                              !/^\d{4}-\d{2}$/.test(rentGenPeriod) ||
                              isFuturePeriod
                            }
                            onClick={() => void handleGenerateRentNow()}
                            className="min-h-[38px] rounded-[10px] bg-[#3B2A22] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                          >
                            {rentGenBusy ? 'Running...' : 'Generate rent'}
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {rentGenSummary && (
                    <div className="rounded-[10px] border border-[#D2DEC0] bg-[#E3EAD3] px-3 py-2 text-xs font-medium text-[#3B2A22]">
                      {rentGenSummary}
                    </div>
                  )}

                  <div>
                    <div className="mb-2 text-xs font-semibold text-[#3B2A22]">Recent rent runs</div>
                    {rentRunLogs.length === 0 ? (
                      <p className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3 py-3 text-xs text-[#8A6249]">
                        No automated or manual rent runs logged yet.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                        {rentRunLogs.slice(0, 6).map((log) => {
                          const isExpanded = expandedRentRunIds.includes(log.id);
                          const createdDetails = log.createdDetails || [];
                          const skippedDetails = log.skippedDetails || [];
                          return (
                            <div key={log.id} className="text-xs">
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedRentRunIds((prev) =>
                                    prev.includes(log.id)
                                      ? prev.filter((id) => id !== log.id)
                                      : [...prev, log.id]
                                  )
                                }
                                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-[#F3EADF]"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  {isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8A6249]" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8A6249]" />
                                  )}
                                  <span className="font-mono font-semibold text-[#3B2A22]">
                                    {log.period}
                                  </span>
                                  <span className="truncate text-[#8A6249]">
                                    {log.triggeredBy === 'cron' ? 'Auto' : 'Manual'} ·{' '}
                                    {log.scopeLabel || 'All boarders'}
                                  </span>
                                </div>
                                <div className="shrink-0 font-mono tabular-nums text-[#3B2A22]">
                                  {log.createdCount} created · {log.skippedCount} skipped
                                </div>
                              </button>
                              {isExpanded && (
                                <div className="space-y-2 border-t border-[#EBE1D4] bg-[#F3EADF] px-3 py-2.5 text-[11px]">
                                  <div className="flex flex-wrap justify-between gap-2 text-[#3B2A22]/80">
                                    <span>Run on {formatDatePH(log.createdAt)}</span>
                                    <span className="font-mono tabular-nums">
                                      Credit applied: {formatPeso(log.creditAppliedTotal)}
                                    </span>
                                  </div>
                                  {createdDetails.length > 0 && (
                                    <div>
                                      <div className="font-semibold text-[#3B2A22]">Created</div>
                                      <ul className="mt-0.5 space-y-0.5 text-[#3B2A22]">
                                        {createdDetails.map((d, i) => (
                                          <li key={`${d.tenantId}-${i}`} className="flex justify-between gap-2">
                                            <span>{d.tenantName}</span>
                                            <span className="font-mono tabular-nums">
                                              {d.amount !== undefined ? formatPeso(d.amount) : '—'}
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {skippedDetails.length > 0 && (
                                    <div>
                                      <div className="font-semibold text-[#3B2A22]">Skipped</div>
                                      <ul className="mt-0.5 space-y-0.5 text-[#3B2A22]/80">
                                        {skippedDetails.map((d, i) => (
                                          <li key={`${d.tenantId}-${i}`} className="flex justify-between gap-2">
                                            <span>{d.tenantName}</span>
                                            <span>{d.reason || 'Skipped'}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </section>

                {/* Room Electricity Split */}
                <section className="space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-5 xl:col-span-7">
                  <div>
                    <div className="flex items-center gap-2">
                      <Zap className="h-4 w-4 text-[#3B2A22]" />
                      <h2 className="font-display text-base font-bold text-[#3B2A22]">
                        Room electricity split
                      </h2>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#3B2A22]/80">
                      Split a room&apos;s electric bill across active occupants and lock the period once published.
                    </p>
                  </div>

                  <form onSubmit={handlePreviewElectricity} className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">Room</label>
                        <select
                          required
                          value={elecRoomId}
                          onChange={(e) => {
                            setElecRoomId(e.target.value);
                            setElecPreview(null);
                          }}
                          className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                        >
                          <option value="">Select room</option>
                          {rooms
                            .filter((r) => r.status !== 'closed')
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                Room {r.roomNumber} · {r.title} ({r.occupants || 0} active)
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                          Period
                        </label>
                        <input
                          type="month"
                          required
                          value={elecPeriod}
                          onChange={(e) => {
                            setElecPeriod(e.target.value);
                            setElecPreview(null);
                          }}
                          className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                          Split rule
                        </label>
                        <select
                          value={elecSplitMode}
                          onChange={(e) => {
                            setElecSplitMode(e.target.value as ElectricitySplitMode);
                            setElecPreview(null);
                          }}
                          className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                        >
                          <option value="equal">Equal split</option>
                          <option value="prorated">Prorate by days</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-end gap-3">
                      <div className="flex rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setElecInputMode('total');
                            setElecPreview(null);
                          }}
                          className={`rounded px-2.5 py-1 font-semibold ${
                            elecInputMode === 'total'
                              ? 'bg-white text-[#3B2A22]'
                              : 'text-[#3B2A22]/80'
                          }`}
                        >
                          Total bill (₱)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setElecInputMode('meter');
                            setElecPreview(null);
                          }}
                          className={`rounded px-2.5 py-1 font-semibold ${
                            elecInputMode === 'meter'
                              ? 'bg-white text-[#3B2A22]'
                              : 'text-[#3B2A22]/80'
                          }`}
                        >
                          Meter readings
                        </button>
                      </div>

                      {elecInputMode === 'total' ? (
                        <div className="min-w-[160px] flex-1">
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            Total bill amount (₱)
                          </label>
                          <input
                            type="number"
                            required
                            min="1"
                            step="0.01"
                            value={elecTotalAmount}
                            onChange={(e) => {
                              setElecTotalAmount(e.target.value);
                              setElecPreview(null);
                            }}
                            placeholder="2400.00"
                            className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                      ) : (
                        <div className="grid flex-1 grid-cols-3 gap-2">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#3B2A22]">
                              Prev (kWh)
                            </label>
                            <input
                              type="number"
                              required
                              min="0"
                              step="0.01"
                              value={elecPrevReading}
                              onChange={(e) => {
                                setElecPrevReading(e.target.value);
                                setElecPreview(null);
                              }}
                              className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] px-2.5 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#3B2A22]">
                              Curr (kWh)
                            </label>
                            <input
                              type="number"
                              required
                              min="0"
                              step="0.01"
                              value={elecCurrReading}
                              onChange={(e) => {
                                setElecCurrReading(e.target.value);
                                setElecPreview(null);
                              }}
                              className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] px-2.5 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#3B2A22]">
                              Rate (₱/kWh)
                            </label>
                            <input
                              type="number"
                              required
                              min="0.01"
                              step="0.01"
                              value={elecRatePerKwh}
                              onChange={(e) => {
                                setElecRatePerKwh(e.target.value);
                                setElecPreview(null);
                              }}
                              className="min-h-[38px] w-full rounded-[10px] border border-[#EBE1D4] px-2.5 py-1.5 font-mono text-xs focus:border-[#3B2A22] focus:outline-none"
                            />
                          </div>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={elecPreviewBusy || !elecRoomId}
                        className="min-h-[38px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                      >
                        {elecPreviewBusy ? 'Calculating...' : 'Preview split'}
                      </button>
                    </div>
                  </form>

                  {elecPreview && (
                    <div className="space-y-3 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-[#3B2A22]">
                          Preview · Room {elecPreview.roomNumber} ({elecPreview.period}) · Total{' '}
                          <span className="font-mono text-[#3B2A22]">
                            {formatPeso(elecPreview.totalAmount)}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={elecPublishBusy}
                          onClick={requestPublishElectricity}
                          className="rounded-[10px] bg-[#3B2A22] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                        >
                          {elecPublishBusy ? 'Publishing...' : 'Publish & lock'}
                        </button>
                      </div>
                      <div className="overflow-x-auto rounded border border-[#EBE1D4] bg-white">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-[#EBE1D4] bg-white font-semibold text-[#8A6249]">
                            <tr>
                              <th className="px-3 py-2">Boarder</th>
                              <th className="px-3 py-2">Days stayed</th>
                              <th className="px-3 py-2 text-right">Share</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#EBE1D4] bg-white">
                            {(elecPreview.shares || []).map((s) => (
                              <tr key={s.occupancyId}>
                                <td className="px-3 py-2 font-medium text-[#3B2A22]">
                                  {s.tenantName}
                                </td>
                                <td className="px-3 py-2 font-mono tabular-nums text-[#3B2A22]/80">
                                  {s.daysStayed} / {s.daysInMonth}
                                </td>
                                <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-[#3B2A22]">
                                  {formatPeso(s.shareAmount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {electricityPeriods.length > 0 && (
                    <div>
                      <div className="mb-2 text-xs font-semibold text-[#3B2A22]">
                        Published &amp; locked electricity splits
                      </div>
                      <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                        {electricityPeriods.slice(0, 4).map((ep) => (
                          <div
                            key={ep.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-[#3B2A22]">
                                Room {ep.roomNumber || ep.roomId}
                              </span>
                              <span className="ml-2 font-mono text-[#3B2A22]/80">{ep.period}</span>
                              <span className="ml-2 text-[#8A6249]">
                                · {ep.shares?.length || 0} boarders · Locked
                              </span>
                            </div>
                            <span className="font-mono font-semibold tabular-nums text-[#3B2A22]">
                              {formatPeso(ep.totalAmount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>

              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] px-5 py-3.5">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      Bills ({filteredBills.length})
                    </h2>
                    <p className="text-xs text-[#8A6249]">
                      Balances are derived from approved non-voided payments. Click Ledger to see applied payments.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={billFilter}
                      onChange={(e) => {
                        setBillFilter(e.target.value as typeof billFilter);
                        setBillPage(1);
                      }}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-medium text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    >
                      <option value="all">All statuses</option>
                      <option value="unpaid">Unpaid & partial</option>
                      <option value="for_verification">Pending report</option>
                      <option value="overdue">Overdue</option>
                      <option value="paid">Paid</option>
                      <option value="void">Void</option>
                    </select>
                    <input
                      type="text"
                      value={billSearch}
                      onChange={(e) => {
                        setBillSearch(e.target.value);
                        setBillPage(1);
                      }}
                      placeholder="Search bill or boarder"
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Bill #</th>
                        <th className="px-4 py-3">Boarder & room</th>
                        <th className="px-4 py-3">Due date</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                        <th className="px-4 py-3 text-right">Paid</th>
                        <th className="px-4 py-3 text-right">Balance</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {pagedBills.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-[#8A6249]">
                            No bills match your filter.
                          </td>
                        </tr>
                      ) : (
                        pagedBills.map((inv) => {
                          const badge = getBillStatusBadge(inv.paymentStatus);
                          const canPay = inv.status === 'issued' && inv.balance > 0;
                          return (
                            <tr key={inv.id} >
                              <td className="px-4 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs font-semibold text-[#3B2A22]">
                                    {inv.invoiceNumber}
                                  </span>
                                  <span className="text-[11px] font-semibold text-[#3B2A22]">
                                    {inv.type === 'electricity'
                                      ? 'Electricity'
                                      : inv.type === 'other'
                                      ? 'Other'
                                      : 'Rent'}
                                    {inv.period ? ` · ${inv.period}` : ''}
                                  </span>
                                </div>
                                {(inv.breakdown || inv.notes) && (
                                  <div className="mt-0.5 max-w-[260px] text-[11px] text-[#8A6249]">
                                    {inv.breakdown || inv.notes}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-[#3B2A22]">{inv.tenantName}</div>
                                <div className="text-xs text-[#8A6249]">Room {inv.roomNumber}</div>
                              </td>
                              <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap text-[#3B2A22]">
                                {formatDatePH(inv.dueDate)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap text-[#3B2A22]">
                                {formatPeso(inv.amountDue)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap text-[#3B2A22]">
                                {formatPeso(inv.amountPaid)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-[#3B2A22]">
                                {formatPeso(inv.balance)}
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setLedgerBill(inv)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    <BookOpen className="h-3 w-3" />
                                    Ledger
                                  </button>
                                  {canPay && (
                                    <button
                                      type="button"
                                      onClick={() => openCashPaymentModal(inv.tenantId, inv.balance)}
                                      className="whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2D201A]"
                                    >
                                      Cash
                                    </button>
                                  )}
                                  {inv.status === 'issued' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => openEditBillModal(inv)}
                                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                                      >
                                        Edit
                                      </button>
                                      {inv.amountPaid === 0 && (
                                        <button
                                          type="button"
                                          onClick={() => requestVoidBill(inv)}
                                          className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1 text-xs font-medium text-[#3B2A22] hover:bg-[#F3D6CC]"
                                        >
                                          Void
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationControls
                  page={billPage}
                  pageSize={PAGE_SIZE}
                  totalItems={filteredBills.length}
                  onPageChange={setBillPage}
                />
              </section>
            </div>
          )}

          {/* 3B. PAYMENTS */}
          {section === 'payments' && (
            <div className="space-y-6">
              {/* Tabs + Search + Method Filter */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'pending', label: `Pending (${pendingProofsList.length})` },
                      { id: 'approved', label: `Approved (${approvedPaymentsList.length})` },
                      { id: 'rejected', label: `Rejected (${rejectedProofsList.length})` },
                      { id: 'voided', label: `Voided (${voidedPaymentsList.length})` },
                      { id: 'audit', label: `Audit Log (${auditLogs.length})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPaymentTab(item.id);
                        setPaymentPage(1);
                      }}
                      className={`rounded-[10px] border px-3 py-1.5 text-xs font-semibold ${
                        paymentTab === item.id
                          ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                          : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {paymentTab !== 'audit' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={paymentMethodFilter}
                      onChange={(e) => {
                        setPaymentMethodFilter(e.target.value as 'all' | PaymentMethod);
                        setPaymentPage(1);
                      }}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-medium text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    >
                      <option value="all">All methods</option>
                      <option value="gcash">GCash</option>
                      <option value="maya">Maya</option>
                      <option value="bank_transfer">Bank transfer</option>
                      <option value="cash">Cash</option>
                    </select>
                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A6249]" />
                      <input
                        type="text"
                        value={paymentSearch}
                        onChange={(e) => {
                          setPaymentSearch(e.target.value);
                          setPaymentPage(1);
                        }}
                        placeholder="Search boarder, bill, or reference"
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white py-1.5 pl-9 pr-3 text-xs focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* PENDING TAB */}
              {paymentTab === 'pending' && (
                <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                        <tr>
                          <th className="px-4 py-3">Date paid</th>
                          <th className="px-4 py-3">Boarder & room</th>
                          <th className="px-4 py-3">Target bill</th>
                          <th className="px-4 py-3">Method & ref</th>
                          <th className="px-4 py-3 text-right">Amount</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EBE1D4] bg-white">
                        {filteredPendingProofs.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-4 py-8 text-center text-[#8A6249]">
                              No pending payment reports to review.
                            </td>
                          </tr>
                        ) : (
                          filteredPendingProofs.map((proof) => {
                            const badge = getProofStatusBadge(proof.status);
                            return (
                              <tr key={proof.id} >
                                <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap text-[#3B2A22]">
                                  {formatDatePH(proof.paidDate || proof.submittedAt)}
                                </td>
                                <td className="px-4 py-3">
                                  <div className="font-semibold text-[#3B2A22]">
                                    {proof.tenantName || 'Boarder'}
                                  </div>
                                  <div className="text-xs text-[#8A6249]">
                                    Room {proof.roomNumber || '—'}
                                  </div>
                                </td>
                                <td className="px-4 py-3 font-mono text-xs text-[#3B2A22]">
                                  {proof.invoiceNumber ||
                                    (proof.invoiceId === 'advance'
                                      ? 'Advance payment (credit)'
                                      : 'Oldest open bills')}
                                </td>
                                <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                  <div className="font-semibold">{paymentMethodLabel(proof.method)}</div>
                                  <div className="font-mono text-[#8A6249]">
                                    Ref: {proof.referenceNo || 'None'}
                                  </div>
                                  {proof.flags && proof.flags.length > 0 ? (
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {proof.flags.map((flag) => (
                                        <span
                                          key={flag.code}
                                          title={flag.detail}
                                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                            flag.severity === 'danger'
                                              ? 'border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22]'
                                              : flag.severity === 'warning'
                                              ? 'border-[#E8CE9F] bg-[#F6E3C2] text-[#8A6249]'
                                              : 'border-[#EBE1D4] bg-[#F3EADF] text-[#3B2A22]'
                                          }`}
                                        >
                                          {flag.label}
                                        </span>
                                      ))}
                                    </div>
                                  ) : proof.ocrText || proof.ocrAmount != null || proof.ocrReference ? (
                                    <div className="mt-1">
                                      <span className="inline-block rounded-[99px] border border-[#D2DEC0] bg-[#E3EAD3] px-2 py-0.5 text-[10px] font-semibold text-[#3B2A22]">
                                        OCR matched
                                      </span>
                                    </div>
                                  ) : null}
                                </td>
                                <td className="px-4 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap text-[#3B2A22]">
                                  {formatPeso(proof.amount)}
                                </td>
                                <td className="px-4 py-3">
                                  <StatusBadge label={badge.label} tone={badge.tone} />
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => openProofReviewModal(proof)}
                                    className="whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                                  >
                                    View
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* APPROVED TAB */}
              {paymentTab === 'approved' && (
                <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                        <tr>
                          <th className="px-4 py-3">Date paid</th>
                          <th className="px-4 py-3">Boarder & room</th>
                          <th className="px-4 py-3">Method & reference</th>
                          <th className="px-4 py-3">Bills covered</th>
                          <th className="px-4 py-3 text-right">Amount</th>
                          <th className="px-4 py-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EBE1D4] bg-white">
                        {pagedApprovedPayments.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-8 text-center text-[#8A6249]">
                              No approved payments match your filter.
                            </td>
                          </tr>
                        ) : (
                          pagedApprovedPayments.map((pay) => (
                            <tr key={pay.id} >
                              <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap text-[#3B2A22]">
                                {formatDatePH(pay.paidDate || pay.paidAt)}
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-[#3B2A22]">{pay.tenantName}</div>
                                <div className="text-xs text-[#8A6249]">Room {pay.roomNumber}</div>
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                <div className="font-semibold">
                                  {pay.method === 'cash'
                                    ? 'Cash · Received by Admin'
                                    : paymentMethodLabel(pay.method)}
                                </div>
                                <div className="font-mono text-[#8A6249]">
                                  {pay.receiptNumber || pay.referenceNo || 'Walk-in cash'}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                {pay.allocations && pay.allocations.length > 0 ? (
                                  <div className="space-y-0.5">
                                    {pay.allocations.map((a) => (
                                      <div key={a.id} className="font-mono">
                                        {a.invoiceNumber || a.billId}: {formatPeso(a.amount)}
                                      </div>
                                    ))}
                                  </div>
                                ) : pay.creditAmount && pay.creditAmount > 0 ? (
                                  <span className="font-semibold text-[#3B2A22]">Advance credit</span>
                                ) : (
                                  <span className="font-mono">{pay.invoiceNumber || '—'}</span>
                                )}
                                {pay.creditAmount && pay.creditAmount > 0 ? (
                                  <div className="text-[11px] font-semibold text-[#3B2A22]">
                                    Credit saved: {formatPeso(pay.creditAmount)}
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-[#3B2A22]">
                                <div>{formatPeso(pay.amount)}</div>
                                {pay.isCorrected && (
                                  <div className="mt-0.5 flex flex-col items-end gap-0.5 font-sans">
                                    <span className="inline-block rounded border border-[#E8CE9F] bg-[#F6E3C2] px-1.5 py-0.5 text-[10px] font-semibold text-[#8A6249]">
                                      Corrected
                                    </span>
                                    {pay.submittedAmount != null && (
                                      <span className="font-mono text-[10px] font-normal text-[#8A6249]">
                                        Submitted {formatPeso(pay.submittedAmount)}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => requestVoidPayment(pay)}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                                >
                                  <Ban className="h-3 w-3" />
                                  Void
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <PaginationControls
                    page={paymentPage}
                    pageSize={PAGE_SIZE}
                    totalItems={filteredApprovedPayments.length}
                    onPageChange={setPaymentPage}
                  />
                </section>
              )}

              {/* REJECTED TAB */}
              {paymentTab === 'rejected' && (
                <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  {filteredRejectedProofs.length === 0 ? (
                    <div className="p-8 text-center text-sm text-[#8A6249]">
                      No rejected payment proofs.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EBE1D4] bg-white">
                      {filteredRejectedProofs.map((proof) => {
                        const badge = getProofStatusBadge('rejected');
                        return (
                          <div
                            key={proof.id}
                            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                          >
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[#3B2A22]">
                                  {proof.tenantName}
                                </span>
                                <span className="font-mono text-sm font-bold text-[#3B2A22]">
                                  {formatPeso(proof.amount)}
                                </span>
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </div>
                              <div className="text-xs text-[#3B2A22]/80">
                                {paymentMethodLabel(proof.method)} · Ref {proof.referenceNo || '—'} ·{' '}
                                {formatDatePH(proof.paidDate || proof.submittedAt)}
                              </div>
                              {(proof.rejectReason || proof.adminNotes) && (
                                <p className="text-xs text-[#3B2A22]">
                                  Reason: {proof.rejectReason || proof.adminNotes}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => openProofReviewModal(proof)}
                              className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                            >
                              View
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* VOIDED TAB */}
              {paymentTab === 'voided' && (
                <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  {filteredVoidedPayments.length === 0 ? (
                    <div className="p-8 text-center text-sm text-[#8A6249]">
                      No voided payments.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EBE1D4] bg-white">
                      {filteredVoidedPayments.map((pay) => {
                        const badge = getProofStatusBadge('voided');
                        return (
                          <div
                            key={pay.id}
                            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                          >
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[#3B2A22]">
                                  {pay.tenantName}
                                </span>
                                <span className="font-mono text-sm font-bold text-[#3B2A22] line-through">
                                  {formatPeso(pay.amount)}
                                </span>
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </div>
                              <div className="text-xs text-[#3B2A22]/80">
                                {pay.method === 'cash'
                                  ? 'Cash · Received by Admin'
                                  : paymentMethodLabel(pay.method)}{' '}
                                · {pay.receiptNumber ? `Receipt ${pay.receiptNumber}` : `Ref ${pay.referenceNo || 'Walk-in'}`} · Paid{' '}
                                {formatDatePH(pay.paidDate || pay.paidAt)}
                              </div>
                              {pay.voidReason && (
                                <p className="text-xs text-[#3B2A22]">
                                  Voided{pay.voidedByName ? ` by ${pay.voidedByName}` : ''}:{' '}
                                  {pay.voidReason}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* AUDIT LOG TAB */}
              {paymentTab === 'audit' && (
                <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                        <tr>
                          <th className="px-4 py-3">When</th>
                          <th className="px-4 py-3">Actor</th>
                          <th className="px-4 py-3">Action</th>
                          <th className="px-4 py-3">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EBE1D4] bg-white">
                        {auditLogs.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-[#8A6249]">
                              No billing or payment actions logged yet.
                            </td>
                          </tr>
                        ) : (
                          auditLogs.slice(0, 50).map((entry) => (
                            <tr key={entry.id}>
                              <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap text-[#3B2A22]/80">
                                {formatDatePH(entry.createdAt)}
                              </td>
                              <td className="px-4 py-3 text-xs font-semibold text-[#3B2A22]">
                                {entry.actorName}
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-[#3B2A22]">
                                {entry.action.replace(/_/g, ' ')}
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">{entry.summary}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* 3C. PAYMENT SETTINGS */}
          {section === 'payment_settings' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                {paymentMethods.map((method) => {
                  const draft = methodDrafts[method.id] || method;
                  const saving = methodSavingId === method.id;
                  const uploading = qrUploadingId === method.id;
                  return (
                    <section
                      key={method.id}
                      className="flex flex-col justify-between space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-5"
                    >
                      <div className="space-y-4">
                        <div className="flex items-center justify-between gap-2 border-b border-[#EBE1D4] pb-3">
                          <h2 className="font-display text-base font-bold text-[#3B2A22]">
                            {draft.name}
                          </h2>
                          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#3B2A22]">
                            <input
                              type="checkbox"
                              checked={draft.isActive}
                              onChange={(e) =>
                                setMethodDrafts((prev) => ({
                                  ...prev,
                                  [method.id]: { ...draft, isActive: e.target.checked },
                                }))
                              }
                            />
                            Active
                          </label>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            Account name
                          </label>
                          <input
                            type="text"
                            value={draft.accountName}
                            onChange={(e) =>
                              setMethodDrafts((prev) => ({
                                ...prev,
                                [method.id]: { ...draft, accountName: e.target.value },
                              }))
                            }
                            placeholder="Owner or business account name"
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            Account number
                          </label>
                          <input
                            type="text"
                            value={draft.accountNumber}
                            onChange={(e) =>
                              setMethodDrafts((prev) => ({
                                ...prev,
                                [method.id]: { ...draft, accountNumber: e.target.value },
                              }))
                            }
                            placeholder="09XXXXXXXXX or bank account no."
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            QR code image
                          </label>
                          <div className="space-y-2.5">
                            {draft.qrImageUrl ? (
                              <div className="flex flex-col items-center rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                                <img
                                  src={draft.qrImageUrl}
                                  alt={`${draft.name} QR`}
                                  className="h-36 w-36 object-contain"
                                />
                              </div>
                            ) : (
                              <div className="flex items-center justify-center gap-2 rounded-[10px] border border-dashed border-[#EBE1D4] bg-[#F3EADF] py-4 text-xs text-[#8A6249]">
                                <QrCode className="h-4 w-4" />
                                No QR uploaded
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                                <Upload className="h-3.5 w-3.5 text-[#3B2A22]" />
                                {uploading ? 'Uploading...' : draft.qrImageUrl ? 'Replace QR' : 'Upload QR'}
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp"
                                  disabled={uploading}
                                  onChange={(e) => void handleQrUpload(draft, e)}
                                  className="sr-only"
                                />
                              </label>
                              {draft.qrImageUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMethodDrafts((prev) => ({
                                      ...prev,
                                      [method.id]: { ...draft, qrImageUrl: null },
                                    }))
                                  }
                                  className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#3B2A22] hover:bg-[#F3D6CC]"
                                >
                                  Remove QR
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            Instructions shown to boarders
                          </label>
                          <textarea
                            rows={4}
                            value={draft.instructions}
                            onChange={(e) =>
                              setMethodDrafts((prev) => ({
                                ...prev,
                                [method.id]: { ...draft, instructions: e.target.value },
                              }))
                            }
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 text-xs leading-relaxed focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={saving || uploading}
                        onClick={() => void handleSavePaymentMethod(method.id)}
                        className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {saving ? 'Saving...' : `Save ${draft.name}`}
                      </button>
                    </section>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. BOARDERS */}
          {section === 'tenants' && (
            <div className="space-y-6">
              {createdTenantCodeBanner && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[#E8CE9F] bg-[#F6E3C2] px-5 py-4 text-[#3B2A22]">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-[14px] font-semibold">
                      <KeyRound className="h-4 w-4 text-[#8A6249]" />
                      <span>Pre-registration code ready for {createdTenantCodeBanner.fullName}</span>
                    </div>
                    <p className="text-[13px] text-[#3B2A22]/85">
                      Share this code so the boarder can claim their record when creating an account:{' '}
                      <span className="ml-1 inline-block rounded-[8px] border border-[#EBE1D4] bg-white px-2.5 py-0.5 font-mono text-[14px] font-bold tracking-wider text-[#3B2A22]">
                        {createdTenantCodeBanner.code}
                      </span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyPreRegCode(createdTenantCodeBanner.code)}
                      className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-[#2D201A]"
                    >
                      {copiedCodeValue === createdTenantCodeBanner.code ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy code
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreatedTenantCodeBanner(null)}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[13px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {/* Boarders Summary Strip */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">All boarders</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {boarderSummary.totalBoarders}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    {boarderSummary.activeCount} active stay{boarderSummary.activeCount === 1 ? '' : 's'}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Studio Type</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {boarderSummary.studioCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80">Boarders in studio units</div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Dormitory</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {boarderSummary.dormitoryCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80">Boarders in dorm rooms</div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Unpaid balances</div>
                  <div
                    className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                      boarderSummary.totalUnpaidBalance > 0 ? 'text-[#3B2A22]' : 'text-[#3B2A22]'
                    }`}
                  >
                    {formatPeso(boarderSummary.totalUnpaidBalance)}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    {boarderSummary.unpaidBoardersCount} boarder{boarderSummary.unpaidBoardersCount === 1 ? '' : 's'} · {boarderSummary.totalUnpaidBills} unpaid bill{boarderSummary.totalUnpaidBills === 1 ? '' : 's'}
                  </div>
                </div>
              </div>

              {pendingMoveOuts.length > 0 && (
                <section className="rounded-[16px] border border-[#E8CE9F] bg-[#F6E3C2]/60 p-4">
                  <h2 className="font-display text-base font-bold text-[#3B2A22]">
                    Pending move-out notices ({pendingMoveOuts.length})
                  </h2>
                  <div className="mt-3 space-y-2.5">
                    {pendingMoveOuts.map((reqItem) => (
                      <div
                        key={reqItem.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-3"
                      >
                        <div>
                          <div className="text-sm font-semibold text-[#3B2A22]">
                            {reqItem.tenantName} · Room {reqItem.roomNumber}
                          </div>
                          <div className="text-xs text-[#3B2A22]/80">
                            Planned move-out: {formatDatePH(reqItem.plannedMoveOutDate)} · Reason:{' '}
                            {reqItem.reason}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => requestReviewMoveOutRequest(reqItem, 'confirmed')}
                            className="rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                          >
                            Confirm move-out
                          </button>
                          <button
                            type="button"
                            onClick={() => requestReviewMoveOutRequest(reqItem, 'declined')}
                            className="rounded-[10px] border border-[#E6BFB1] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(['all', 'Active', 'Moved out', 'Registered'] as const).map((statusKey) => (
                    <button
                      key={statusKey}
                      type="button"
                      onClick={() => {
                        setTenantFilter(statusKey);
                        setTenantPage(1);
                      }}
                      className={`whitespace-nowrap rounded-[10px] border px-3 py-1.5 text-xs font-semibold ${
                        tenantFilter === statusKey
                          ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                          : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                      }`}
                    >
                      {statusKey === 'all' ? 'All' : statusKey}
                    </button>
                  ))}
                  <div className="flex items-center gap-1 border-l border-[#EBE1D4] pl-2">
                    {(
                      [
                        { key: 'all', label: 'All types' },
                        { key: 'studio_type', label: 'Studio Type' },
                        { key: 'boarding_house', label: 'Dormitory' },
                      ] as const
                    ).map((catOpt) => (
                      <button
                        key={catOpt.key}
                        type="button"
                        onClick={() => {
                          setTenantCategoryFilter(catOpt.key);
                          setTenantPage(1);
                        }}
                        className={`whitespace-nowrap rounded-[10px] border px-2.5 py-1.5 text-xs font-semibold ${
                          tenantCategoryFilter === catOpt.key
                            ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                            : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                        }`}
                      >
                        {catOpt.label}
                      </button>
                    ))}
                  </div>
                  <label className="ml-1 flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs font-medium text-[#3B2A22]">
                    <input
                      type="checkbox"
                      checked={tenantUnpaidOnly}
                      onChange={(e) => {
                        setTenantUnpaidOnly(e.target.checked);
                        setTenantPage(1);
                      }}
                      className="h-3.5 w-3.5 rounded border-[#EBE1D4] text-[#3B2A22]"
                    />
                    Unpaid bills only
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={tenantSearch}
                    onChange={(e) => {
                      setTenantSearch(e.target.value);
                      setTenantPage(1);
                    }}
                    placeholder="Search name, contact, room, or place"
                    className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={openAddTenantModal}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add boarder
                  </button>
                </div>
              </div>

              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex items-center justify-between border-b border-[#EBE1D4] px-5 py-3.5">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      List of all boarders ({filteredTenants.length})
                    </h2>
                    <p className="text-xs text-[#8A6249]">
                      Boarder name, contact information, property & room type, assigned room & place, and unpaid balance bills.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Boarder</th>
                        <th className="px-4 py-3">Contact information</th>
                        <th className="px-4 py-3">Type</th>
                        <th className="px-4 py-3">Room & place</th>
                        <th className="px-4 py-3 text-right">Unpaid balance & bills</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {pagedTenants.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-[#8A6249]">
                            No boarders match your filters.
                          </td>
                        </tr>
                      ) : (
                        pagedTenants.map((item) => {
                          const acctStatus =
                            item.accountStatus || (item.activeLease ? 'Active' : 'Registered');
                          const statusTone =
                            acctStatus === 'Active'
                              ? 'success'
                              : acctStatus === 'Moved out'
                              ? 'neutral'
                              : 'primary';
                          const lease = item.activeLease || item.leases[0] || null;
                          const rm = lease ? roomById.get(lease.roomId) : undefined;
                          const cat = lease?.propertyCategory || rm?.propertyCategory;
                          const rType = lease?.roomType || rm?.roomType;
                          const placeName = lease?.buildingName || rm?.buildingName || '';
                          const placeAddr = lease?.roomAddress || rm?.address || '';
                          const balance = item.outstandingBalance || 0;
                          const unpaidList = tenantUnpaidBillsMap.get(item.tenant.id) || [];
                          const overdueCount =
                            item.overdueBillsCount ??
                            unpaidList.filter((b) => b.paymentStatus === 'overdue').length;

                          return (
                            <tr key={item.tenant.id} className="align-top">
                              <td className="px-4 py-3">
                                <div className="font-semibold text-[#3B2A22]">
                                  {item.profile.fullName}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <StatusBadge label={acctStatus} tone={statusTone} />
                                  {lease && (
                                    <span className="text-[11px] text-[#8A6249]">
                                      {item.activeLease
                                        ? `Since ${formatDatePH(lease.startDate)}`
                                        : `Last stay ${formatDatePH(lease.startDate)}`}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                <div className="font-medium text-[#3B2A22]">
                                  {item.profile.phone || 'No mobile number'}
                                </div>
                                <div className="text-[#3B2A22]/80">
                                  {item.profile.email || 'Pending login (name record)'}
                                </div>
                                {item.profile.isManualPendingClaim && item.profile.preRegCode && (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                    <span className="inline-flex items-center gap-1 rounded-[99px] border border-[#E8CE9F] bg-[#F6E3C2] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3B2A22]">
                                      <KeyRound className="h-3 w-3 text-[#8A6249]" />
                                      {item.profile.preRegCode}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyPreRegCode(item.profile.preRegCode || '')}
                                      className="rounded-[8px] border border-[#EBE1D4] bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                    >
                                      {copiedCodeValue === item.profile.preRegCode ? 'Copied' : 'Copy'}
                                    </button>
                                  </div>
                                )}
                                {(item.tenant.emergencyContactName ||
                                  item.tenant.emergencyContactPhone) && (
                                  <div className="mt-1 text-[11px] text-[#8A6249]">
                                    Emergency: {item.tenant.emergencyContactName || 'Contact'}
                                    {item.tenant.emergencyContactPhone
                                      ? ` · ${item.tenant.emergencyContactPhone}`
                                      : ''}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                {cat ? (
                                  <>
                                    <div className="font-semibold text-[#3B2A22]">
                                      {categoryLabel(cat)}
                                    </div>
                                    <div className="text-[#8A6249]">
                                      {rType ? roomTypeLabel(rType) : 'Room'}
                                      {!item.activeLease && lease ? ' (past stay)' : ''}
                                    </div>
                                  </>
                                ) : (
                                  <span className="text-[#8A6249]">Not assigned</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-xs text-[#3B2A22]">
                                {lease ? (
                                  <>
                                    <div className="font-semibold text-[#3B2A22]">
                                      Room {lease.roomNumber} · {lease.roomTitle}
                                    </div>
                                    <div className="text-[#3B2A22]/80">
                                      {placeName || 'Standalone unit'}
                                      {placeAddr ? ` · ${placeAddr}` : ''}
                                    </div>
                                    <div className="mt-0.5 font-mono text-[11px] text-[#8A6249]">
                                      {formatPeso(lease.monthlyRent)} / mo
                                    </div>
                                  </>
                                ) : (
                                  <span className="text-[#8A6249]">No active room</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right tabular-nums">
                                <div
                                  className={`font-mono font-semibold ${
                                    balance > 0 ? 'text-[#3B2A22]' : 'text-[#3B2A22]'
                                  }`}
                                >
                                  {formatPeso(balance)}
                                </div>
                                {unpaidList.length === 0 ? (
                                  <div className="mt-0.5 text-[11px] text-[#8A6249]">
                                    No unpaid bills
                                  </div>
                                ) : (
                                  <div className="mt-1 space-y-0.5 text-[11px]">
                                    <div className="font-medium text-[#3B2A22]">
                                      {unpaidList.length} unpaid bill
                                      {unpaidList.length > 1 ? 's' : ''}
                                      {overdueCount > 0 ? ` (${overdueCount} overdue)` : ''}
                                    </div>
                                    {unpaidList.slice(0, 2).map((bill) => (
                                      <div key={bill.id} className="font-mono text-[#3B2A22]/80">
                                        {bill.invoiceNumber}: {formatPeso(bill.balance)}
                                      </div>
                                    ))}
                                    {unpaidList.length > 2 && (
                                      <div className="text-[#8A6249]">
                                        +{unpaidList.length - 2} more
                                      </div>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openTenantDetailModal(item)}
                                    className="whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    View
                                  </button>
                                  {item.activeLease && (
                                    <button
                                      type="button"
                                      onClick={() => requestMoveOutTenant(item)}
                                      className="whitespace-nowrap rounded-[10px] border border-[#E6BFB1] bg-white px-3 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                                    >
                                      Move out
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationControls
                  page={tenantPage}
                  pageSize={PAGE_SIZE}
                  totalItems={filteredTenants.length}
                  onPageChange={setTenantPage}
                />
              </section>
            </div>
          )}

          {/* 5. DORMITelles & ROOMS */}
          {section === 'rooms' && (
            <div className="space-y-6">
              {/* Overview Strip */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Dormitories</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {dormitelleOverview.activeDormitellesCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    {dormitelleOverview.emptyDormitellesCount > 0
                      ? `${dormitelleOverview.emptyDormitellesCount} with no rooms · `
                      : ''}
                    {dormitelleOverview.activeUnitsCount} standalone{' '}
                    {dormitelleOverview.activeUnitsCount === 1 ? 'unit' : 'units'}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Available rooms</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {dormitelleOverview.availableRoomsCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    of {dormitelleOverview.totalOpenRooms} open · {dormitelleOverview.fullRoomsCount} full
                    {dormitelleOverview.maintenanceRoomsCount > 0
                      ? ` · ${dormitelleOverview.maintenanceRoomsCount} maintenance`
                      : ''}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Studio Type</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                    {dormitelleOverview.studioAvailableCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    {dormitelleOverview.studioTotalCount === 0
                      ? 'No studio rooms yet'
                      : `available of ${dormitelleOverview.studioTotalCount} studios`}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                  <div className="text-xs font-medium text-[#8A6249]">Waiting in rooms</div>
                  <div
                    className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                      dormitelleOverview.totalWaitingCount > 0 ? 'text-[#8A6249]' : 'text-[#3B2A22]'
                    }`}
                  >
                    {dormitelleOverview.totalWaitingCount}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80 tabular-nums">
                    Pending applications · {dormitelleOverview.totalBedsFree} beds free
                  </div>
                </div>
              </div>

              {/* Listings Directory */}
              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] px-5 py-3.5">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      Listings ({dormitelles.length})
                    </h2>
                    <p className="text-xs text-[#8A6249]">
                      Dormitories hold individual rooms, while standalone units are rented directly.
                    </p>
                  </div>
                  {selectedDormitelleId !== 'all' && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDormitelleId('all');
                        setRoomPage(1);
                      }}
                      className="text-xs font-semibold text-[#3B2A22] hover:underline"
                    >
                      Show all rooms
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Listing</th>
                        <th className="px-4 py-3">Rooms</th>
                        <th className="px-4 py-3">Beds free</th>
                        <th className="px-4 py-3">Waiting</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {dormitelles.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-[#8A6249]">
                            No listings yet. Click Add listing to create a dormitory or standalone unit.
                          </td>
                        </tr>
                      ) : (
                        dormitelles.map((dorm) => {
                          const isSelected = selectedDormitelleId === dorm.id;
                          const isUnit = dorm.listingType === 'unit';
                          const totalRooms = dorm.totalRooms ?? 0;
                          const availRooms = dorm.availableRooms ?? 0;
                          const fullRooms = dorm.fullRooms ?? 0;
                          const waiting = dorm.waitingCount ?? 0;
                          return (
                            <tr
                              key={dorm.id}
                              className={isSelected ? 'bg-[#F3EADF]' : 'hover:bg-[#F3EADF]'}
                            >
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                  {dorm.photoUrl ? (
                                    <img
                                      src={dorm.photoUrl}
                                      alt={dorm.name}
                                      className="h-10 w-14 shrink-0 rounded border border-[#EBE1D4] object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded border border-[#EBE1D4] bg-[#F3EADF] text-[#8A6249]">
                                      <ImageIcon className="h-4 w-4" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-semibold text-[#3B2A22]">{dorm.name}</span>
                                      <span className="text-[11px] font-semibold text-[#3B2A22]">
                                        · {isUnit ? 'Standalone unit' : 'Dormitory'}
                                      </span>
                                    </div>
                                    <div className="text-xs text-[#8A6249]">
                                      {categoryLabel(dorm.propertyCategory)} · {dorm.address}
                                      {isUnit && (
                                        <>
                                          {' · '}
                                          <span className="font-mono tabular-nums">
                                            {formatPeso(dorm.defaultMonthlyRate)}
                                          </span>{' '}
                                          {dorm.rateBasis === 'per_head' ? '/ head' : '/ mo'} ·{' '}
                                          {dorm.defaultCapacity}{' '}
                                          {dorm.defaultCapacity === 1 ? 'bed' : 'beds'}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3 tabular-nums">
                                {isUnit ? (
                                  <div className="text-xs font-medium text-[#3B2A22]">
                                    Direct unit
                                  </div>
                                ) : totalRooms === 0 ? (
                                  <div>
                                    <div className="font-semibold text-[#8A6249]">No rooms</div>
                                    <div className="text-xs text-[#8A6249]">Add rooms one by one</div>
                                  </div>
                                ) : (
                                  <>
                                    <div className="font-medium text-[#3B2A22]">
                                      {totalRooms} total
                                    </div>
                                    <div className="text-xs text-[#3B2A22]/80">
                                      {availRooms} available · {fullRooms} full
                                    </div>
                                  </>
                                )}
                              </td>
                              <td className="px-4 py-3 tabular-nums text-[#3B2A22]">
                                {!isUnit && totalRooms === 0
                                  ? '0'
                                  : `${dorm.bedsFree ?? 0} of ${dorm.totalBeds ?? 0} free`}
                              </td>
                              <td className="px-4 py-3 tabular-nums">
                                {waiting > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAppStatusFilter('pending');
                                      setAppSearch('');
                                      setAppPage(1);
                                      setSection('applications');
                                    }}
                                    className="font-semibold text-[#8A6249] hover:underline"
                                  >
                                    {waiting} waiting
                                  </button>
                                ) : (
                                  <span className="text-[#8A6249]">0</span>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge
                                  label={dorm.status === 'active' ? 'Active' : 'Archived'}
                                  tone={dorm.status === 'active' ? 'success' : 'neutral'}
                                />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="flex justify-end gap-1.5">
                                  {dorm.status === 'active' && !isUnit && (
                                    <button
                                      type="button"
                                      onClick={() => openNewRoomModal(dorm)}
                                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2D201A]"
                                    >
                                      <Plus className="h-3.5 w-3.5" />
                                      Add room
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedDormitelleId(isSelected ? 'all' : dorm.id);
                                      setRoomPage(1);
                                    }}
                                    className={`whitespace-nowrap rounded-[10px] border px-2.5 py-1 text-xs font-semibold ${
                                      isSelected
                                        ? 'border-[#3B2A22] bg-[#F3EADF] text-[#3B2A22]'
                                        : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                                    }`}
                                  >
                                    {isSelected ? 'Viewing' : 'Manage'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openEditDormitelleModal(dorm)}
                                    className="whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    Edit
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Rooms List & Filter Toolbar */}
              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] px-5 py-3.5">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      {selectedDormitelle
                        ? `${selectedDormitelle.name} (${filteredRooms.length})`
                        : selectedDormitelleId === 'standalone'
                        ? `Standalone units & rooms (${filteredRooms.length})`
                        : `All rooms (${filteredRooms.length})`}
                    </h2>
                    {selectedDormitelle && (
                      <p className="text-xs text-[#3B2A22]/80 tabular-nums">
                        {selectedDormitelle.listingType === 'unit'
                          ? `${selectedDormitelle.bedsFree ?? 0} of ${selectedDormitelle.totalBeds ?? selectedDormitelle.defaultCapacity} beds free`
                          : (selectedDormitelle.totalRooms ?? 0) === 0
                          ? 'No rooms added yet'
                          : `${selectedDormitelle.availableRooms ?? 0} available · ${
                              selectedDormitelle.fullRooms ?? 0
                            } full · ${selectedDormitelle.bedsFree ?? 0} beds free · ${
                              selectedDormitelle.waitingCount ?? 0
                            } waiting`}
                      </p>
                    )}
                  </div>
                  {selectedDormitelle &&
                    selectedDormitelle.status === 'active' &&
                    selectedDormitelle.listingType !== 'unit' && (
                      <button
                        type="button"
                        onClick={() => openNewRoomModal(selectedDormitelle)}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add room to {selectedDormitelle.name}
                      </button>
                    )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] bg-white px-5 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: 'all', label: 'All' },
                        { key: 'available', label: 'Available' },
                        { key: 'full', label: 'Full' },
                        { key: 'maintenance', label: 'Maintenance' },
                        { key: 'closed', label: 'Archived' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => {
                          setRoomStatusFilter(tab.key);
                          setRoomPage(1);
                        }}
                        className={`whitespace-nowrap rounded-[10px] border px-2.5 py-1.5 text-xs font-semibold ${
                          roomStatusFilter === tab.key
                            ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                            : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={roomCategoryFilter}
                      onChange={(e) => {
                        setRoomCategoryFilter(e.target.value as 'all' | PropertyCategory);
                        setRoomPage(1);
                      }}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1.5 text-xs font-medium text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    >
                      <option value="all">All categories</option>
                      <option value="studio_type">Studio Type ({dormitelleOverview.studioTotalCount})</option>
                      <option value="boarding_house">Dormitory</option>
                    </select>
                    <select
                      value={selectedDormitelleId}
                      onChange={(e) => {
                        setSelectedDormitelleId(e.target.value);
                        setRoomPage(1);
                      }}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1.5 text-xs font-medium text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    >
                      <option value="all">All listings & standalone</option>
                      {dormitelles.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.totalRooms ?? 0})
                        </option>
                      ))}
                      <option value="standalone">
                        Standalone rooms ({dormitelleOverview.standaloneRoomsCount})
                      </option>
                    </select>
                    <input
                      type="text"
                      value={roomSearch}
                      onChange={(e) => {
                        setRoomSearch(e.target.value);
                        setRoomPage(1);
                      }}
                      placeholder="Search room number or title"
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Room</th>
                        <th className="px-4 py-3">Type</th>
                        <th className="px-4 py-3">Occupancy & free</th>
                        <th className="px-4 py-3">Waiting</th>
                        <th className="px-4 py-3 text-right">Monthly rate</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {pagedRooms.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center">
                            <p className="text-sm font-medium text-[#3B2A22]/80">
                              {selectedDormitelle && (selectedDormitelle.totalRooms ?? 0) === 0
                                ? `No rooms in ${selectedDormitelle.name} yet.`
                                : roomCategoryFilter === 'studio_type' &&
                                  dormitelleOverview.studioTotalCount === 0
                                ? 'No studio rooms added yet.'
                                : 'No rooms found for this filter.'}
                            </p>
                            {selectedDormitelle && selectedDormitelle.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => openNewRoomModal(selectedDormitelle)}
                                className="mt-3 inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add first room
                              </button>
                            ) : roomCategoryFilter === 'studio_type' ? (
                              <button
                                type="button"
                                onClick={() => openNewRoomModal(null, 'studio_type')}
                                className="mt-3 inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add studio room
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ) : (
                        pagedRooms.map((room) => {
                          const occ = room.occupants ?? 0;
                          const bedsFree = room.bedsFree ?? Math.max(0, room.capacity - occ);
                          const fillPct =
                            room.capacity > 0 ? Math.min(100, Math.round((occ / room.capacity) * 100)) : 0;
                          const waiting = room.waitingCount ?? 0;
                          const badge = getRoomStatusBadge(room.status, bedsFree);
                          return (
                            <tr key={room.id} >
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                  {room.photoUrl ? (
                                    <img
                                      src={room.photoUrl}
                                      alt={`${room.roomNumber} ${room.title}`}
                                      className="h-10 w-14 shrink-0 rounded border border-[#EBE1D4] object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded border border-[#EBE1D4] bg-[#F3EADF] text-[#8A6249]">
                                      <ImageIcon className="h-4 w-4" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div className="font-semibold text-[#3B2A22]">
                                      <span className="font-mono">{room.roomNumber}</span> · {room.title}
                                    </div>
                                    <div className="text-xs text-[#8A6249]">
                                      {room.buildingName || 'Standalone room'} · Floor {room.floor}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-[#3B2A22]">
                                <div>{categoryLabel(room.propertyCategory)}</div>
                                <div className="text-xs text-[#8A6249]">{roomTypeLabel(room.roomType)}</div>
                              </td>
                              <td className="px-4 py-3 tabular-nums">
                                <div className="flex items-center gap-2">
                                  <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#EBE1D4]">
                                    <div
                                      className={`h-full rounded-full ${
                                        bedsFree === 0 ? 'bg-[#8A6249]' : 'bg-[#3B2A22]'
                                      }`}
                                      style={{ width: `${fillPct}%` }}
                                    />
                                  </div>
                                  <span className="text-xs font-medium text-[#3B2A22]">
                                    {bedsFree} of {room.capacity} free
                                  </span>
                                </div>
                                <div className="mt-0.5 text-[11px] text-[#8A6249]">
                                  {occ}/{room.capacity} occupied
                                </div>
                              </td>
                              <td className="px-4 py-3 tabular-nums">
                                {waiting > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAppStatusFilter('pending');
                                      setAppSearch(room.roomNumber);
                                      setAppPage(1);
                                      setSection('applications');
                                    }}
                                    className="font-semibold text-[#8A6249] hover:underline"
                                  >
                                    {waiting} waiting
                                  </button>
                                ) : (
                                  <span className="text-[#8A6249]">0</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#3B2A22]">
                                {formatPeso(room.monthlyRate)}{' '}
                                <span className="font-sans text-xs font-normal text-[#8A6249]">
                                  {roomRateSuffix(room)}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditRoomModal(room)}
                                    className="whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    Edit
                                  </button>
                                  {room.status !== 'closed' && (
                                    <button
                                      type="button"
                                      onClick={() => requestArchiveRoom(room)}
                                      className="whitespace-nowrap rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                                    >
                                      Archive
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationControls
                  page={roomPage}
                  pageSize={PAGE_SIZE}
                  totalItems={filteredRooms.length}
                  onPageChange={setRoomPage}
                />
              </section>
            </div>
          )}

          {/* 6. MAINTENANCE */}
          {section === 'maintenance' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { key: 'all', label: 'All' },
                      { key: 'open', label: 'Open' },
                      { key: 'in_progress', label: 'In progress' },
                      { key: 'resolved', label: 'Resolved' },
                      { key: 'cancelled', label: 'Cancelled' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setTicketFilter(tab.key);
                        setTicketPage(1);
                      }}
                      className={`rounded-[10px] border px-3 py-1.5 text-xs font-semibold ${
                        ticketFilter === tab.key
                          ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                          : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={ticketSearch}
                  onChange={(e) => {
                    setTicketSearch(e.target.value);
                    setTicketPage(1);
                  }}
                  placeholder="Search issue, boarder, or room"
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                      <tr>
                        <th className="px-4 py-3">Request</th>
                        <th className="px-4 py-3">Boarder & room</th>
                        <th className="px-4 py-3">Submitted</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EBE1D4] bg-white">
                      {pagedTickets.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-[#8A6249]">
                            No maintenance requests found.
                          </td>
                        </tr>
                      ) : (
                        pagedTickets.map((tk) => {
                          const badge = getTicketStatusBadge(tk.status);
                          return (
                            <tr key={tk.id} >
                              <td className="px-4 py-3">
                                <div className="font-semibold text-[#3B2A22]">{tk.title}</div>
                                <div className="line-clamp-1 text-xs text-[#8A6249]">
                                  {tk.description}
                                </div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-[#3B2A22]">{tk.tenantName}</div>
                                <div className="text-xs text-[#8A6249]">Room {tk.roomNumber}</div>
                              </td>
                              <td className="px-4 py-3 text-[#3B2A22]/80">
                                {formatDatePH(tk.createdAt)}
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => openTicketModal(tk)}
                                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                >
                                  Update status
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationControls
                  page={ticketPage}
                  pageSize={PAGE_SIZE}
                  totalItems={filteredTickets.length}
                  onPageChange={setTicketPage}
                />
              </div>
            </div>
          )}

          {/* 7. ANNOUNCEMENTS */}
          {section === 'announcements' && (
            <div className="space-y-4">
              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                {pagedAnnouncements.length === 0 ? (
                  <p className="px-5 py-8 text-center text-sm text-[#8A6249]">
                    No announcements published yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#EBE1D4] bg-white">
                    {pagedAnnouncements.map((ann) => (
                      <div
                        key={ann.id}
                        className="flex flex-col justify-between gap-4 px-5 py-4 sm:flex-row sm:items-start"
                      >
                        <div className="flex items-start gap-4">
                          {ann.photoUrl && (
                            <img
                              src={ann.photoUrl}
                              alt={ann.title}
                              className="h-16 w-24 shrink-0 rounded-[10px] border border-[#EBE1D4] object-cover"
                            />
                          )}
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display text-base font-bold text-[#3B2A22]">
                                {ann.title}
                              </h3>
                              <StatusBadge
                                label={ann.audience === 'tenants' ? 'Boarders only' : 'Public'}
                                tone={ann.audience === 'tenants' ? 'primary' : 'neutral'}
                              />
                              {ann.isPinned && (
                                <span className="inline-flex items-center gap-1 rounded border border-[#E8CE9F] bg-[#F6E3C2] px-2 py-0.5 text-xs font-semibold text-[#8A6249]">
                                  <Pin className="h-3 w-3" />
                                  Pinned
                                </span>
                              )}
                            </div>
                            <p className="whitespace-pre-line text-sm text-[#3B2A22]">{ann.body}</p>
                            <div className="text-xs text-[#8A6249]">
                              Posted {formatDatePH(ann.createdAt)} · {ann.category}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEditAnnouncementModal(ann)}
                            className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeleteAnnouncement(ann)}
                            className="rounded-[10px] border border-[#E6BFB1] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <PaginationControls
                  page={annPage}
                  pageSize={PAGE_SIZE}
                  totalItems={announcements.length}
                  onPageChange={setAnnPage}
                />
              </div>
            </div>
          )}

          {/* 8. REPORTS */}
          {section === 'reports' && (
            <div className="space-y-6">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-end justify-between gap-4 rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { key: 'occupancy', label: 'Occupancy' },
                      { key: 'collections', label: 'Collections' },
                      { key: 'unpaid', label: 'Unpaid bills' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setReportTab(tab.key)}
                      className={`rounded-[10px] border px-3 py-1.5 text-xs font-semibold ${
                        reportTab === tab.key
                          ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                          : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {reportTab === 'collections' && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#3B2A22]/80">From</label>
                      <input
                        type="date"
                        value={reportFrom}
                        onChange={(e) => setReportFrom(e.target.value)}
                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#3B2A22]/80">To</label>
                      <input
                        type="date"
                        value={reportTo}
                        onChange={(e) => setReportTo(e.target.value)}
                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={reportBusy}
                      onClick={() => {
                        setReportCollectionPage(1);
                        void loadReports(session.token, reportFrom, reportTo);
                      }}
                      className="rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                    >
                      {reportBusy ? 'Loading...' : 'Apply filter'}
                    </button>
                    {(reportFrom || reportTo) && (
                      <button
                        type="button"
                        onClick={() => {
                          setReportFrom('');
                          setReportTo('');
                          setReportCollectionPage(1);
                          void loadReports(session.token, '', '');
                        }}
                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              {reports && reportTab === 'occupancy' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                      <div className="text-xs text-[#8A6249]">Active rooms</div>
                      <div className="mt-1 font-display text-xl font-bold tabular-nums text-[#3B2A22]">
                        {reports.occupancy.totalRooms}
                      </div>
                    </div>
                    <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                      <div className="text-xs text-[#8A6249]">Beds occupied / total</div>
                      <div className="mt-1 font-display text-xl font-bold tabular-nums text-[#3B2A22]">
                        {reports.occupancy.occupiedBeds} / {reports.occupancy.totalBeds}
                      </div>
                    </div>
                    <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                      <div className="text-xs text-[#8A6249]">Occupancy rate</div>
                      <div className="mt-1 font-display text-xl font-bold tabular-nums text-[#3B2A22]">
                        {reports.occupancy.occupancyRate}%
                      </div>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                          <tr>
                            <th className="px-4 py-3">Room</th>
                            <th className="px-4 py-3">Status</th>
                            <th className="px-4 py-3">Capacity</th>
                            <th className="px-4 py-3">Occupied</th>
                            <th className="px-4 py-3">Free beds</th>
                            <th className="px-4 py-3 text-right">Monthly rate</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EBE1D4] bg-white">
                          {reports.occupancy.rooms
                            .slice((reportOccupancyPage - 1) * PAGE_SIZE, reportOccupancyPage * PAGE_SIZE)
                            .map((r) => {
                              const badge = getRoomStatusBadge(r.status, r.bedsFree);
                              return (
                                <tr key={r.id}>
                                  <td className="px-4 py-3 font-medium text-[#3B2A22]">
                                    {r.roomNumber} · {r.title}
                                  </td>
                                  <td className="px-4 py-3">
                                    <StatusBadge label={badge.label} tone={badge.tone} />
                                  </td>
                                  <td className="px-4 py-3 tabular-nums text-[#3B2A22]">{r.capacity}</td>
                                  <td className="px-4 py-3 tabular-nums text-[#3B2A22]">{r.occupants}</td>
                                  <td className="px-4 py-3 tabular-nums text-[#3B2A22]">{r.bedsFree}</td>
                                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#3B2A22]">
                                    {formatPeso(r.monthlyRate)}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={reportOccupancyPage}
                      pageSize={PAGE_SIZE}
                      totalItems={reports.occupancy.rooms.length}
                      onPageChange={setReportOccupancyPage}
                    />
                  </div>
                </div>
              )}

              {reports && reportTab === 'collections' && (
                <div className="space-y-4">
                  <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                    <div className="text-xs text-[#8A6249]">Total collected in selected period</div>
                    <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                      {formatPeso(reports.collections.totalCollected)}
                    </div>
                  </div>
                  <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                          <tr>
                            <th className="px-4 py-3">Date</th>
                            <th className="px-4 py-3">Bill #</th>
                            <th className="px-4 py-3">Tenant</th>
                            <th className="px-4 py-3">Method</th>
                            <th className="px-4 py-3">Reference</th>
                            <th className="px-4 py-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EBE1D4] bg-white">
                          {reports.collections.payments.length === 0 ? (
                            <tr>
                              <td colSpan={6} className="px-4 py-8 text-center text-[#8A6249]">
                                No payments found for this date range.
                              </td>
                            </tr>
                          ) : (
                            reports.collections.payments
                              .slice(
                                (reportCollectionPage - 1) * PAGE_SIZE,
                                reportCollectionPage * PAGE_SIZE
                              )
                              .map((p) => (
                                <tr key={p.id}>
                                  <td className="px-4 py-3 text-[#3B2A22]">{formatDatePH(p.paidAt)}</td>
                                  <td className="px-4 py-3 font-mono text-xs font-semibold text-[#3B2A22]">
                                    {p.invoiceNumber}
                                  </td>
                                  <td className="px-4 py-3 text-[#3B2A22]">{p.tenantName}</td>
                                  <td className="px-4 py-3 text-[#3B2A22]">
                                    {paymentMethodLabel(p.method)}
                                  </td>
                                  <td className="px-4 py-3 text-[#3B2A22]/80">{p.referenceNo || '—'}</td>
                                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#3B2A22]">
                                    {formatPeso(p.amount)}
                                  </td>
                                </tr>
                              ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={reportCollectionPage}
                      pageSize={PAGE_SIZE}
                      totalItems={reports.collections.payments.length}
                      onPageChange={setReportCollectionPage}
                    />
                  </div>
                </div>
              )}

              {reports && reportTab === 'unpaid' && (
                <div className="space-y-4">
                  <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-4">
                    <div className="text-xs text-[#8A6249]">Total unpaid balance</div>
                    <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#3B2A22]">
                      {formatPeso(reports.unpaidBills.totalUnpaid)}
                    </div>
                  </div>
                  <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-semibold text-[#8A6249]">
                          <tr>
                            <th className="px-4 py-3">Bill #</th>
                            <th className="px-4 py-3">Tenant & room</th>
                            <th className="px-4 py-3">Due date</th>
                            <th className="px-4 py-3">Status</th>
                            <th className="px-4 py-3 text-right">Balance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EBE1D4] bg-white">
                          {reports.unpaidBills.bills.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-4 py-8 text-center text-[#8A6249]">
                                All bills are settled.
                              </td>
                            </tr>
                          ) : (
                            reports.unpaidBills.bills
                              .slice((reportUnpaidPage - 1) * PAGE_SIZE, reportUnpaidPage * PAGE_SIZE)
                              .map((b) => {
                                const badge = getBillStatusBadge(b.paymentStatus);
                                return (
                                  <tr key={b.id}>
                                    <td className="px-4 py-3 font-mono text-xs font-semibold text-[#3B2A22]">
                                      {b.invoiceNumber}
                                    </td>
                                    <td className="px-4 py-3">
                                      <div className="font-medium text-[#3B2A22]">{b.tenantName}</div>
                                      <div className="text-xs text-[#8A6249]">Room {b.roomNumber}</div>
                                    </td>
                                    <td className="px-4 py-3 text-[#3B2A22]">{formatDatePH(b.dueDate)}</td>
                                    <td className="px-4 py-3">
                                      <StatusBadge label={badge.label} tone={badge.tone} />
                                    </td>
                                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#3B2A22]">
                                      {formatPeso(b.balance)}
                                    </td>
                                  </tr>
                                );
                              })
                          )}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={reportUnpaidPage}
                      pageSize={PAGE_SIZE}
                      totalItems={reports.unpaidBills.bills.length}
                      onPageChange={setReportUnpaidPage}
                    />
                  </div>
                </div>
              )}

              {/* Monthly Data Integrity Audit */}
              <section className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      Monthly data integrity audit
                    </h2>
                    <p className="mt-0.5 text-xs text-[#3B2A22]/80">
                      Verifies bill allocations, zero negative balances, and room occupancy consistency.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={integrityBusy}
                    onClick={() => void handleRunIntegrityCheck()}
                    className="inline-flex min-h-[38px] items-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4 text-[#3B2A22]" />
                    {integrityBusy ? 'Checking...' : 'Run integrity check'}
                  </button>
                </div>

                {integrityReport && (
                  <div className="mt-4 space-y-2.5">
                    <div
                      className={`rounded-[10px] border px-3.5 py-2 text-xs font-semibold ${
                        integrityReport.passed
                          ? 'border-[#D2DEC0] bg-[#E3EAD3] text-[#3B2A22]'
                          : 'border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22]'
                      }`}
                    >
                      {integrityReport.passed
                        ? `All ${integrityReport.checks.length} integrity checks passed (${formatDatePH(integrityReport.checkedAt)}).`
                        : 'One or more data consistency checks flagged mismatches below.'}
                    </div>
                    <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                      {integrityReport.checks.map((item) => (
                        <div key={item.id} className="px-3.5 py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#3B2A22]">{item.label}</span>
                            <span
                              className={`font-mono font-semibold ${
                                item.passed ? 'text-[#3B2A22]' : 'text-[#3B2A22]'
                              }`}
                            >
                              {item.passed ? 'PASS' : `${item.violationCount} issue(s)`}
                            </span>
                          </div>
                          {item.details.length > 0 && (
                            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#3B2A22]/80">
                              {item.details.map((d, idx) => (
                                <li key={idx}>{d}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 9. SETTINGS */}
          {section === 'settings' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <form
                onSubmit={handleSaveSettings}
                className="space-y-6 rounded-[16px] border border-[#EBE1D4] bg-white p-5 lg:col-span-2"
              >
                <div>
                  <h2 className="font-display text-base font-bold text-[#3B2A22]">
                    Business, payment & house rules settings
                  </h2>
                  <p className="mt-1 text-xs text-[#8A6249]">
                    Shown on the public Home, Room details, My room, and Bills pages.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Dormitory name
                    </label>
                    <input
                      type="text"
                      required
                      value={settingsBusinessName}
                      onChange={(e) => setSettingsBusinessName(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Contact number
                    </label>
                    <input
                      type="text"
                      required
                      value={settingsContact}
                      onChange={(e) => setSettingsContact(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Email</label>
                    <input
                      type="email"
                      required
                      value={settingsEmail}
                      onChange={(e) => setSettingsEmail(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Monthly due day (1–28)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={28}
                      required
                      value={settingsDueDay}
                      onChange={(e) => setSettingsDueDay(Number(e.target.value))}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Address</label>
                    <input
                      type="text"
                      required
                      value={settingsAddress}
                      onChange={(e) => setSettingsAddress(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Payment instructions
                    </label>
                    <textarea
                      rows={3}
                      required
                      value={settingsPaymentInstr}
                      onChange={(e) => setSettingsPaymentInstr(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      House rules
                    </label>
                    <textarea
                      rows={5}
                      required
                      value={settingsHouseRules}
                      onChange={(e) => setSettingsHouseRules(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1.5 block text-sm font-medium text-[#3B2A22]">
                      Home page banner photo (optional)
                    </label>
                    <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                      {settingsHeroPhotoUrl ? (
                        <img
                          src={settingsHeroPhotoUrl}
                          alt="Home banner preview"
                          className="h-20 w-32 shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white object-cover"
                        />
                      ) : (
                        <div className="flex h-20 w-32 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-[#EBE1D4] bg-white text-[#8A6249]">
                          <ImageIcon className="h-6 w-6" />
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                            <Upload className="h-3.5 w-3.5" />
                            {settingsHeroUploading
                              ? 'Uploading...'
                              : settingsHeroPhotoUrl
                              ? 'Replace photo'
                              : 'Upload photo'}
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              disabled={settingsHeroUploading}
                              onChange={(e) => {
                                const prevUrl = settingsHeroPhotoUrl;
                                void handlePublicPhotoUpload(
                                  e,
                                  setSettingsHeroUploading,
                                  (nextUrl) => {
                                    if (
                                      prevUrl &&
                                      prevUrl !== nextUrl &&
                                      pendingRoomUploadsRef.current.has(prevUrl)
                                    ) {
                                      void cleanupUnusedRoomImage(prevUrl);
                                    }
                                    setSettingsHeroPhotoUrl(nextUrl);
                                  },
                                  true
                                );
                              }}
                              className="sr-only"
                            />
                          </label>
                          {settingsHeroPhotoUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                const oldUrl = settingsHeroPhotoUrl;
                                setSettingsHeroPhotoUrl('');
                                if (pendingRoomUploadsRef.current.has(oldUrl)) {
                                  void cleanupUnusedRoomImage(oldUrl);
                                }
                              }}
                              className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                        <p className="text-xs text-[#8A6249]">
                          PNG, JPG, or WebP up to 5 MB. Leave empty to hide the banner photo, then click Save changes.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={settingsSaving || settingsHeroUploading}
                    className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                  >
                    {settingsSaving ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>

              {/* Right Column: Password & 2FA */}
              <div className="space-y-6">
                {/* Change Admin Password */}
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 text-[#3B2A22]" />
                    <h2 className="font-display text-base font-bold text-[#3B2A22]">
                      Change admin password
                    </h2>
                  </div>
                  {session.envManaged ? (
                    <p className="mt-3 text-sm text-[#3B2A22]/80">
                      The admin passcode is currently managed by your server environment settings.
                    </p>
                  ) : (
                    <form onSubmit={handleChangeAdminPassword} className="mt-4 space-y-3">
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Current password
                        </label>
                        <input
                          type="password"
                          required
                          value={adminCurrPw}
                          onChange={(e) => setAdminCurrPw(e.target.value)}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          New password
                        </label>
                        <div className="relative">
                          <input
                            type={showAdminNewPw ? 'text' : 'password'}
                            required
                            value={adminNewPw}
                            onChange={(e) => setAdminNewPw(e.target.value)}
                            className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 pr-9 text-sm focus:border-[#3B2A22] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAdminNewPw((prev) => !prev)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A6249]"
                            aria-label="Toggle new password visibility"
                          >
                            {showAdminNewPw ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                        <p className="mt-1 text-xs text-[#8A6249]">
                          Strength: {adminNewPwStrength.label}
                        </p>
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Confirm new password
                        </label>
                        <input
                          type="password"
                          required
                          value={adminConfirmPw}
                          onChange={(e) => setAdminConfirmPw(e.target.value)}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={pwSaving}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                      >
                        {pwSaving ? 'Saving...' : 'Change password'}
                      </button>
                    </form>
                  )}
                </div>

                {/* Admin Two-Factor Authentication (2FA) */}
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-[#3B2A22]" />
                      <h2 className="font-display text-base font-bold text-[#3B2A22]">
                        Admin two-factor auth (2FA)
                      </h2>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        twoFactorStatus?.enabled ? 'text-[#3B2A22]' : 'text-[#8A6249]'
                      }`}
                    >
                      {twoFactorStatus?.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#3B2A22]/80">
                    Require a 6-digit authenticator app code whenever signing in to the Admin Console.
                  </p>

                  {twoFactorStatus?.enabled ? (
                    <form onSubmit={handleDisableTwoFactor} className="mt-4 space-y-3">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                          Enter current 6-digit code to disable 2FA
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          maxLength={6}
                          pattern="\d{6}"
                          value={twoFactorCodeInput}
                          onChange={(e) =>
                            setTwoFactorCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="000000"
                          className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm tracking-[0.2em] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={twoFactorBusy}
                        className="w-full rounded-[10px] border border-[#E6BFB1] bg-white px-4 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC] disabled:opacity-60"
                      >
                        {twoFactorBusy ? 'Disabling...' : 'Disable 2FA'}
                      </button>
                    </form>
                  ) : twoFactorSetup ? (
                    <form onSubmit={handleEnableTwoFactor} className="mt-4 space-y-3">
                      <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3 text-xs">
                        <div className="font-semibold text-[#3B2A22]">Authenticator secret key</div>
                        <div className="mt-1 break-all font-mono font-bold text-[#3B2A22]">
                          {twoFactorSetup.secret}
                        </div>
                        <p className="mt-1.5 text-[11px] text-[#3B2A22]/80">
                          Add this setup key to Google Authenticator or Authy, then enter the 6-digit code below.
                        </p>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                          6-digit verification code
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          maxLength={6}
                          pattern="\d{6}"
                          value={twoFactorCodeInput}
                          onChange={(e) =>
                            setTwoFactorCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="000000"
                          className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm tracking-[0.2em] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={twoFactorBusy}
                          onClick={() => {
                            setTwoFactorSetup(null);
                            setTwoFactorCodeInput('');
                          }}
                          className="flex-1 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={twoFactorBusy || twoFactorCodeInput.length !== 6}
                          className="flex-1 rounded-[10px] bg-[#3B2A22] px-3 py-2 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                        >
                          {twoFactorBusy ? 'Verifying...' : 'Verify & enable'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      disabled={twoFactorBusy}
                      onClick={() => void handleStartTwoFactorSetup()}
                      className="mt-4 w-full rounded-[10px] bg-[#3B2A22] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                    >
                      {twoFactorBusy ? 'Preparing...' : 'Set up 2FA'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Review Application Modal */}
      {reviewingApp && (() => {
        const applicantDetails = tenants.find((t) => t.profile.id === reviewingApp.userId);
        const targetRoom = rooms.find((r) => r.id === reviewingApp.roomId);
        const appBadge = getApplicationStatusBadge(reviewingApp.status);
        const isMinor = isUnder18PH(applicantDetails?.profile.birthdate);
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
              <div className="flex items-start justify-between gap-3 border-b border-[#EBE1D4] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                      Review application
                    </h3>
                    <StatusBadge label={appBadge.label} tone={appBadge.tone} />
                  </div>
                  <p className="mt-0.5 text-xs text-[#8A6249]">
                    Submitted {formatDatePH(reviewingApp.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewingApp(null)}
                  className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-4 text-sm">
                <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3.5">
                  <div className="font-semibold text-[#3B2A22]">
                    Room {reviewingApp.roomNumber} · {reviewingApp.roomTitle}
                  </div>
                  <div className="mt-1 text-xs text-[#3B2A22]/80">
                    Rate: {formatPeso(reviewingApp.monthlyRate ?? targetRoom?.monthlyRate ?? 0)} ·{' '}
                    Free beds: {targetRoom?.bedsFree ?? reviewingApp.bedsFree ?? 0}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="text-xs text-[#8A6249]">Full name</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.profile.fullName || reviewingApp.applicantName}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Email</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.profile.email || reviewingApp.applicantEmail}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Mobile number</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.profile.phone || reviewingApp.applicantPhone || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Birthdate</div>
                    <div className="font-medium text-[#3B2A22]">
                      {formatDatePH(applicantDetails?.profile.birthdate)}
                      {isMinor ? ' (Minor)' : ''}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-[#8A6249]">Home address</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.profile.address || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">School or workplace</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.tenant.schoolOrWorkplace || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Emergency contact</div>
                    <div className="font-medium text-[#3B2A22]">
                      {applicantDetails?.tenant.emergencyContactName || '—'} (
                      {applicantDetails?.tenant.emergencyRelationship || 'Contact'}) ·{' '}
                      {applicantDetails?.tenant.emergencyContactPhone || '—'}
                    </div>
                  </div>
                  {(applicantDetails?.tenant.guardianName || isMinor) && (
                    <div className="sm:col-span-2">
                      <div className="text-xs text-[#8A6249]">Parent or guardian</div>
                      <div className="font-medium text-[#3B2A22]">
                        {applicantDetails?.tenant.guardianName || '—'} ·{' '}
                        {applicantDetails?.tenant.guardianMobile || '—'}
                      </div>
                    </div>
                  )}
                </div>

                {reviewingApp.notes && (
                  <div className="rounded-[10px] border border-[#EBE1D4] p-3">
                    <div className="text-xs font-medium text-[#8A6249]">Applicant notes</div>
                    <p className="mt-1 text-sm text-[#3B2A22]">{reviewingApp.notes}</p>
                  </div>
                )}

                {reviewingApp.reason && (
                  <div className="rounded-[10px] border border-red-200 bg-red-50 p-3 text-sm text-[#3B2A22]">
                    Reason: {reviewingApp.reason}
                  </div>
                )}

                {reviewingApp.status === 'pending' && (
                  <div className="space-y-4 border-t border-[#EBE1D4] pt-4">
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                        Confirmed move-in date
                      </label>
                      <input
                        type="date"
                        value={approveMoveInDate}
                        onChange={(e) => setApproveMoveInDate(e.target.value)}
                        className="w-full max-w-xs rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => requestRejectApplication(reviewingApp)}
                        className="rounded-[10px] border border-[#E6BFB1] bg-white px-4 py-2 text-sm font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => requestApproveApplication(reviewingApp)}
                        className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A]"
                      >
                        Approve
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Create Bill Modal */}
      {createBillOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">Create bill</h3>
              <button
                type="button"
                onClick={() => setCreateBillOpen(false)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCreateBillMode('single')}
                className={`rounded-[10px] border px-3 py-2 text-xs font-semibold ${
                  createBillMode === 'single'
                    ? 'border-[#3B2A22] bg-[#F3EADF] text-[#3B2A22]'
                    : 'border-[#EBE1D4] bg-white text-[#3B2A22]'
                }`}
              >
                Single boarder bill
              </button>
              <button
                type="button"
                onClick={() => setCreateBillMode('batch')}
                className={`rounded-[10px] border px-3 py-2 text-xs font-semibold ${
                  createBillMode === 'batch'
                    ? 'border-[#3B2A22] bg-[#F3EADF] text-[#3B2A22]'
                    : 'border-[#EBE1D4] bg-white text-[#3B2A22]'
                }`}
              >
                Monthly rent batch
              </button>
            </div>

            <form onSubmit={handleSaveNewBill} className="mt-4 space-y-4">
              {createBillMode === 'single' ? (
                <>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Active boarder stay
                    </label>
                    <select
                      required
                      value={billLeaseId}
                      onChange={(e) => handleSelectBillLease(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    >
                      {activeLeases.length === 0 ? (
                        <option value="">No active stays available</option>
                      ) : (
                        activeLeases.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.tenantName} · Room {l.roomNumber} ({formatPeso(l.monthlyRent)})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                        Billing month
                      </label>
                      <input
                        type="month"
                        required
                        value={billMonth}
                        onChange={(e) => handleChangeBillMonth(e.target.value)}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                        Due date
                      </label>
                      <input
                        type="date"
                        required
                        value={billDueDate}
                        onChange={(e) => setBillDueDate(e.target.value)}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Rent</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={billRent}
                        onChange={(e) => setBillRent(Number(e.target.value))}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Water</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={billWater}
                        onChange={(e) => setBillWater(Number(e.target.value))}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                        Electricity
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={billElectricity}
                        onChange={(e) => setBillElectricity(Number(e.target.value))}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Other</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={billOther}
                        onChange={(e) => setBillOther(Number(e.target.value))}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3 py-2 text-sm">
                    <span className="font-medium text-[#3B2A22]">Total bill amount</span>
                    <span className="font-mono font-bold text-[#3B2A22]">
                      {formatPeso(
                        Number(billRent || 0) +
                          Number(billWater || 0) +
                          Number(billElectricity || 0) +
                          Number(billOther || 0)
                      )}
                    </span>
                  </div>

                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Notes</label>
                    <input
                      type="text"
                      value={billNotes}
                      onChange={(e) => setBillNotes(e.target.value)}
                      placeholder="Optional billing details"
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-[#3B2A22]/80">
                    Creates one monthly rent bill for every active stay that does not already have a rent bill for the selected month.
                  </p>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Billing month
                    </label>
                    <input
                      type="month"
                      required
                      value={billMonth}
                      onChange={(e) => setBillMonth(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateBillOpen(false)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={billSaving || (createBillMode === 'single' && !billLeaseId)}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {billSaving
                    ? 'Saving...'
                    : createBillMode === 'batch'
                    ? 'Generate monthly bills'
                    : 'Create bill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Bill Modal */}
      {editingBill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                Edit bill · {editingBill.invoiceNumber}
              </h3>
              <button
                type="button"
                onClick={() => setEditingBill(null)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditedBill} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Due date</label>
                  <input
                    type="date"
                    required
                    value={editBillDueDate}
                    onChange={(e) => setEditBillDueDate(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Status</label>
                  <select
                    value={editBillStatus}
                    onChange={(e) => setEditBillStatus(e.target.value as 'issued' | 'void')}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="issued">Issued</option>
                    <option value="void">Void</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Rent</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editBillRent}
                    onChange={(e) => setEditBillRent(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Water</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editBillWater}
                    onChange={(e) => setEditBillWater(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Electricity</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editBillElectricity}
                    onChange={(e) => setEditBillElectricity(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Other</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editBillOther}
                    onChange={(e) => setEditBillOther(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Notes</label>
                <input
                  type="text"
                  value={editBillNotes}
                  onChange={(e) => setEditBillNotes(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingBill(null)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editBillSaving}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {editBillSaving ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Boarder Modal (No password exposed) */}
      {viewingTenant && (() => {
        const tenantLeaseIds = new Set(viewingTenant.leases.map((l) => l.id));
        const tenantBills = invoices
          .filter((i) => tenantLeaseIds.has(i.leaseId))
          .sort((a, b) => {
            const aUnpaid = a.status === 'issued' && a.balance > 0 ? 1 : 0;
            const bUnpaid = b.status === 'issued' && b.balance > 0 ? 1 : 0;
            if (aUnpaid !== bUnpaid) return bUnpaid - aUnpaid;
            return b.dueDate.localeCompare(a.dueDate);
          });
        const isMinor = isUnder18PH(viewingTenant.profile.birthdate);
        const currentStay = viewingTenant.activeLease || viewingTenant.leases[0] || null;
        const currentRoom = currentStay ? roomById.get(currentStay.roomId) : undefined;
        const currentCat = currentStay?.propertyCategory || currentRoom?.propertyCategory;
        const currentRoomType = currentStay?.roomType || currentRoom?.roomType;
        const currentPlace =
          currentStay?.buildingName || currentRoom?.buildingName || 'Standalone room';
        const currentAddress =
          currentStay?.roomAddress || currentRoom?.address || settings?.address || '';
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
              <div className="flex items-start justify-between gap-3 border-b border-[#EBE1D4] pb-4">
                <div className="flex items-center gap-3">
                  {viewingTenant.profile.avatarUrl ? (
                    <img
                      src={viewingTenant.profile.avatarUrl}
                      alt={viewingTenant.profile.fullName}
                      className="h-12 w-12 rounded-full border border-[#EBE1D4] object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#EBE1D4] bg-[#F3EADF] font-display text-base font-bold text-[#3B2A22]">
                      {viewingTenant.profile.fullName.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                      {viewingTenant.profile.fullName}
                    </h3>
                    <p className="text-xs text-[#8A6249]">
                      {viewingTenant.profile.email || 'Pending login (identified by name)'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingTenant(null)}
                  aria-label="Close boarder profile"
                  className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-5 text-sm">
                {/* Pre-registration Code (for unclaimed manual boarders) */}
                {viewingTenant.profile.isManualPendingClaim && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#E8CE9F] bg-[#F6E3C2]/70 p-3.5 text-[#3B2A22]">
                    <div>
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                        <KeyRound className="h-4 w-4 text-[#8A6249]" />
                        <span>Pre-registration claim code</span>
                      </div>
                      <p className="mt-0.5 text-[12px] text-[#3B2A22]/80">
                        Share this code with the boarder to link their record during account sign-up.
                      </p>
                      <div className="mt-1.5 font-mono text-[15px] font-bold tracking-wider text-[#3B2A22]">
                        {viewingTenant.profile.preRegCode || 'Not generated'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {viewingTenant.profile.preRegCode && (
                        <button
                          type="button"
                          onClick={() => handleCopyPreRegCode(viewingTenant.profile.preRegCode || '')}
                          className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                        >
                          {copiedCodeValue === viewingTenant.profile.preRegCode ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              Copy
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={regeneratingCodeId === viewingTenant.tenant.id}
                        onClick={() => void handleRegenerateTenantCode(viewingTenant.tenant.id)}
                        className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {regeneratingCodeId === viewingTenant.tenant.id
                          ? 'Generating...'
                          : 'Regenerate code'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Room, Type & Place */}
                <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3.5">
                  <div className="text-xs font-semibold text-[#8A6249]">
                    {viewingTenant.activeLease
                      ? 'Current room, type & place'
                      : currentStay
                      ? 'Last recorded room, type & place'
                      : 'Room assignment'}
                  </div>
                  {currentStay ? (
                    <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <div className="font-semibold text-[#3B2A22]">
                          Room {currentStay.roomNumber} · {currentStay.roomTitle}
                        </div>
                        <div className="text-xs text-[#3B2A22]/80">
                          {currentCat ? categoryLabel(currentCat) : 'Unit'}
                          {currentRoomType ? ` · ${roomTypeLabel(currentRoomType)}` : ''} ·{' '}
                          <span className="font-mono font-medium">
                            {formatPeso(currentStay.monthlyRent)} / mo
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="font-medium text-[#3B2A22]">{currentPlace}</div>
                        <div className="text-xs text-[#3B2A22]/80">
                          {currentAddress} · Move-in {formatDatePH(currentStay.startDate)}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-1 text-xs text-[#3B2A22]/80">
                      No room stay assigned yet. Assign an available room below.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="text-xs text-[#8A6249]">Mobile number</div>
                    <div className="font-medium text-[#3B2A22]">
                      {viewingTenant.profile.phone || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Email address</div>
                    <div className="font-medium text-[#3B2A22]">
                      {viewingTenant.profile.email || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">Birthdate</div>
                    <div className="font-medium text-[#3B2A22]">
                      {formatDatePH(viewingTenant.profile.birthdate)}
                      {isMinor ? ' (Minor)' : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#8A6249]">School or workplace</div>
                    <div className="font-medium text-[#3B2A22]">
                      {viewingTenant.tenant.schoolOrWorkplace || '—'}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-[#8A6249]">Home address</div>
                    <div className="font-medium text-[#3B2A22]">
                      {viewingTenant.profile.address || '—'}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-xs text-[#8A6249]">Emergency contact</div>
                    <div className="font-medium text-[#3B2A22]">
                      {viewingTenant.tenant.emergencyContactName ? (
                        <>
                          {viewingTenant.tenant.emergencyContactName} (
                          {viewingTenant.tenant.emergencyRelationship || 'Contact'}) ·{' '}
                          {viewingTenant.tenant.emergencyContactPhone || '—'}
                        </>
                      ) : (
                        '—'
                      )}
                    </div>
                  </div>
                  {(viewingTenant.tenant.guardianName || isMinor) && (
                    <div className="sm:col-span-2">
                      <div className="text-xs text-[#8A6249]">Parent or guardian</div>
                      <div className="font-medium text-[#3B2A22]">
                        {viewingTenant.tenant.guardianName || '—'} ·{' '}
                        {viewingTenant.tenant.guardianMobile || '—'}
                      </div>
                    </div>
                  )}
                </div>

                {/* Account actions */}
                <div className="space-y-3 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-4 text-xs text-[#3B2A22]/80">
                      <div>
                        Unpaid balance:{' '}
                        <span
                          className={`font-mono font-bold ${
                            (viewingTenant.outstandingBalance || 0) > 0
                              ? 'text-[#3B2A22]'
                              : 'text-[#3B2A22]'
                          }`}
                        >
                          {formatPeso(viewingTenant.outstandingBalance || 0)}
                        </span>
                      </div>
                      <div>
                        Advance credit:{' '}
                        <span className="font-mono font-bold text-[#3B2A22]">
                          {formatPeso(viewingTenant.creditBalance || 0)}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openCashPaymentModal(viewingTenant.tenant.id)}
                        className="rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                      >
                        Record Payment
                      </button>
                      {(viewingTenant.creditBalance || 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setRefundFormOpen((prev) => !prev);
                            setRefundAmount(String(viewingTenant.creditBalance || 0));
                          }}
                          className="rounded-[10px] border border-[#D49A5A] bg-[#F6E3C2] px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#E8CE9F]"
                        >
                          {refundFormOpen ? 'Close refund' : 'Refund credit'}
                        </button>
                      )}
                      {viewingTenant.profile.email && (
                        <button
                          type="button"
                          onClick={() => {
                            setResetPwModalTenant(viewingTenant);
                            setResetPwValue('');
                          }}
                          className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                        >
                          Reset password
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleTenantActive(viewingTenant)}
                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                      >
                        {viewingTenant.profile.isActive === false ? 'Activate account' : 'Deactivate account'}
                      </button>
                      {viewingTenant.activeLease && (
                        <button
                          type="button"
                          onClick={() => requestMoveOutTenant(viewingTenant)}
                          className="rounded-[10px] bg-[#3B2A22] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2D201A]"
                        >
                          Move out
                        </button>
                      )}
                    </div>
                  </div>

                  {refundFormOpen && (viewingTenant.creditBalance || 0) > 0 && (
                    <form
                      onSubmit={handleRefundTenantCredit}
                      className="space-y-3 rounded-[10px] border border-[#EBE1D4] bg-white p-3"
                    >
                      <div className="text-xs font-semibold text-[#3B2A22]">
                        Refund advance credit (available: {formatPeso(viewingTenant.creditBalance || 0)})
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#3B2A22]">
                            Amount (₱)
                          </label>
                          <input
                            type="number"
                            required
                            min="0.01"
                            max={viewingTenant.creditBalance || 0}
                            step="0.01"
                            value={refundAmount}
                            onChange={(e) => setRefundAmount(e.target.value)}
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-2.5 py-1.5 font-mono text-xs font-semibold focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-medium text-[#3B2A22]">
                            Reason / release reference
                          </label>
                          <input
                            type="text"
                            required
                            minLength={2}
                            value={refundNotes}
                            onChange={(e) => setRefundNotes(e.target.value)}
                            placeholder="e.g. Move-out GCash refund ref #..."
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-2.5 py-1.5 text-xs focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setRefundFormOpen(false)}
                          className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={refundSaving}
                          className="rounded-[10px] bg-[#3B2A22] px-3 py-1 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                        >
                          {refundSaving ? 'Refunding...' : 'Confirm refund'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Assign room stay if none active */}
                {!viewingTenant.activeLease && (
                  <form
                    onSubmit={handleAssignTenantStay}
                    className="space-y-3 rounded-[10px] border border-[#EBE1D4] p-4"
                  >
                    <h4 className="font-display text-sm font-bold text-[#3B2A22]">
                      Assign room stay
                    </h4>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-medium text-[#3B2A22]">Room</label>
                        <select
                          required
                          value={assignLeaseRoomId}
                          onChange={(e) => {
                            setAssignLeaseRoomId(e.target.value);
                            const rm = rooms.find((r) => r.id === e.target.value);
                            if (rm) {
                              setAssignLeaseRent(rm.monthlyRate);
                              setAssignLeaseDeposit(rm.securityDeposit);
                            }
                          }}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        >
                          {rooms
                            .filter(
                              (r) =>
                                r.status === 'operational' &&
                                (r.bedsFree ?? r.capacity - (r.occupants || 0)) > 0
                            )
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.buildingName ? `${r.buildingName} · ` : ''}
                                Room {r.roomNumber} · {r.title} ({r.bedsFree} free ·{' '}
                                {formatPeso(r.monthlyRate)})
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[#3B2A22]">
                          Move-in date
                        </label>
                        <input
                          type="date"
                          required
                          value={assignLeaseStart}
                          onChange={(e) => setAssignLeaseStart(e.target.value)}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[#3B2A22]">
                          Planned end date
                        </label>
                        <input
                          type="date"
                          required
                          value={assignLeaseEnd}
                          onChange={(e) => setAssignLeaseEnd(e.target.value)}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={assignLeaseBusy || !assignLeaseRoomId}
                        className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                      >
                        {assignLeaseBusy ? 'Saving...' : 'Assign stay'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Stay history */}
                <div>
                  <h4 className="mb-2 font-display text-sm font-bold text-[#3B2A22]">
                    Stay history ({viewingTenant.leases.length})
                  </h4>
                  {viewingTenant.leases.length === 0 ? (
                    <p className="text-xs text-[#8A6249]">No room stays recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                      {viewingTenant.leases.map((l) => {
                        const lRoom = roomById.get(l.roomId);
                        const lCat = l.propertyCategory || lRoom?.propertyCategory;
                        const lType = l.roomType || lRoom?.roomType;
                        const lPlace = l.buildingName || lRoom?.buildingName;
                        return (
                          <div key={l.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                            <div>
                              <div className="font-semibold text-[#3B2A22]">
                                Room {l.roomNumber} · {l.roomTitle}
                              </div>
                              <div className="text-[#8A6249]">
                                {lCat ? categoryLabel(lCat) : 'Unit'}
                                {lType ? ` · ${roomTypeLabel(lType)}` : ''}
                                {lPlace ? ` · ${lPlace}` : ''} · Move-in {formatDatePH(l.startDate)}
                                {l.moveOutDate ? ` · Moved out ${formatDatePH(l.moveOutDate)}` : ''}
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <div className="font-mono font-semibold text-[#3B2A22]">
                                {formatPeso(l.monthlyRent)}
                              </div>
                              <div className="capitalize text-[#8A6249]">{l.status}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Boarder Bills */}
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-display text-sm font-bold text-[#3B2A22]">
                      Bills & unpaid balance ({tenantBills.length})
                    </h4>
                    {(viewingTenant.creditBalance || 0) > 0 && (
                      <span className="font-mono text-xs font-semibold text-[#3B2A22]">
                        Saved credit: {formatPeso(viewingTenant.creditBalance || 0)}
                      </span>
                    )}
                  </div>
                  {tenantBills.length === 0 ? (
                    <p className="text-xs text-[#8A6249]">No bills issued yet.</p>
                  ) : (
                    <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                      {tenantBills.slice(0, 10).map((b) => {
                        const badge = getBillStatusBadge(b.paymentStatus);
                        const canRecordCash = b.status === 'issued' && b.balance > 0;
                        return (
                          <div
                            key={b.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                          >
                            <div>
                              <div className="font-mono font-semibold text-[#3B2A22]">
                                {b.invoiceNumber}
                              </div>
                              <div className="text-[#8A6249]">
                                Due {formatDatePH(b.dueDate)} · Total {formatPeso(b.amountDue)}
                                {b.amountPaid > 0 ? ` · Paid ${formatPeso(b.amountPaid)}` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <StatusBadge label={badge.label} tone={badge.tone} />
                              <span
                                className={`font-mono font-semibold tabular-nums ${
                                  b.balance > 0 ? 'text-[#3B2A22]' : 'text-[#3B2A22]'
                                }`}
                              >
                                {b.balance > 0
                                  ? `Bal: ${formatPeso(b.balance)}`
                                  : formatPeso(b.amountDue)}
                              </span>
                              {canRecordCash && (
                                <button
                                  type="button"
                                  onClick={() => openCashPaymentModal(viewingTenant.tenant.id, b.balance)}
                                  className="whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                >
                                  Record Payment
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                {/* Unified Account Ledger Timeline */}
                {(() => {
                  const tenantPayments = payments.filter(
                    (p) =>
                      p.tenantId === viewingTenant.tenant.id ||
                      tenantLeaseIds.has(p.invoiceId)
                  );
                  const creditEntries = viewingTenant.tenantCreditLedger || [];
                  const timeline: {
                    id: string;
                    at: string;
                    kind: string;
                    title: string;
                    subtitle: string;
                    amount: number;
                    tone: 'bill' | 'payment' | 'credit_add' | 'credit_use' | 'muted';
                  }[] = [
                    ...tenantBills.map((b) => ({
                      id: `bill-${b.id}`,
                      at: b.createdAt,
                      kind: 'Bill',
                      title: `${b.invoiceNumber} (${b.type === 'electricity' ? 'Electricity' : b.type === 'other' ? 'Other' : 'Rent'})`,
                      subtitle: `Due ${formatDatePH(b.dueDate)} · Status ${b.paymentStatus}`,
                      amount: b.amountDue,
                      tone: (b.status === 'void' ? 'muted' : 'bill') as 'bill' | 'muted',
                    })),
                    ...tenantPayments.map((p) => ({
                      id: `pay-${p.id}`,
                      at: p.paidAt || p.paidDate || '',
                      kind: p.status === 'voided' ? 'Voided' : 'Payment',
                      title: `${
                        p.method === 'cash' ? 'Cash · Received by Admin' : paymentMethodLabel(p.method)
                      }${p.receiptNumber ? ` · ${p.receiptNumber}` : p.referenceNo ? ` · ${p.referenceNo}` : ''}`,
                      subtitle: p.isCorrected && p.submittedAmount != null
                        ? `Corrected from ${formatPeso(p.submittedAmount)}${p.creditAmount ? ` · Credit saved ${formatPeso(p.creditAmount)}` : ''}`
                        : p.creditAmount
                        ? `Credit saved ${formatPeso(p.creditAmount)}`
                        : 'Applied to bills',
                      amount: p.amount,
                      tone: (p.status === 'voided' ? 'muted' : 'payment') as 'payment' | 'muted',
                    })),
                    ...creditEntries.map((c) => ({
                      id: `cred-${c.id}`,
                      at: c.createdAt,
                      kind:
                        c.reversed
                          ? 'Reversed'
                          : c.type === 'added'
                          ? 'Credit added'
                          : c.type === 'applied'
                          ? 'Credit applied'
                          : 'Credit refunded',
                      title: c.invoiceNumber ? `Bill ${c.invoiceNumber}` : 'Advance credit',
                      subtitle: c.notes || (c.actorName ? `By ${c.actorName}` : 'Ledger entry'),
                      amount: c.amount,
                      tone: (c.reversed
                        ? 'muted'
                        : c.type === 'added'
                        ? 'credit_add'
                        : 'credit_use') as 'credit_add' | 'credit_use' | 'muted',
                    })),
                  ].sort((a, b) => (b.at || '').localeCompare(a.at || ''));

                  return (
                    <div>
                      <h4 className="mb-2 font-display text-sm font-bold text-[#3B2A22]">
                        Account ledger timeline ({timeline.length})
                      </h4>
                      {timeline.length === 0 ? (
                        <p className="text-xs text-[#8A6249]">No ledger movements recorded yet.</p>
                      ) : (
                        <div className="max-h-64 divide-y divide-[#EBE1D4] bg-white overflow-y-auto rounded-[10px] border border-[#EBE1D4]">
                          {timeline.map((ev) => (
                            <div
                              key={ev.id}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`inline-block rounded-[99px] border px-2 py-0.5 text-[10px] font-semibold ${
                                      ev.tone === 'payment'
                                        ? 'border-[#D2DEC0] bg-[#E3EAD3] text-[#3B2A22]'
                                        : ev.tone === 'credit_add'
                                        ? 'border-[#E8CE9F] bg-[#F6E3C2] text-[#3B2A22]'
                                        : ev.tone === 'credit_use'
                                        ? 'border-[#EBE1D4] bg-[#F3EADF] text-[#3B2A22]'
                                        : ev.tone === 'muted'
                                        ? 'border-[#EBE1D4] bg-[#F3EADF] text-[#8A6249]'
                                        : 'border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22]'
                                    }`}
                                  >
                                    {ev.kind}
                                  </span>
                                  <span className="truncate font-semibold text-[#3B2A22]">
                                    {ev.title}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-[#8A6249]">
                                  {ev.at ? formatDatePH(ev.at) : '—'} · {ev.subtitle}
                                </div>
                              </div>
                              <span
                                className={`shrink-0 font-mono font-semibold tabular-nums ${
                                  ev.tone === 'muted'
                                    ? 'text-[#8A6249] line-through'
                                    : ev.tone === 'payment' || ev.tone === 'credit_add'
                                    ? 'text-[#3B2A22]'
                                    : 'text-[#3B2A22]'
                                }`}
                              >
                                {formatPeso(ev.amount)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Add Boarder Modal */}
      {addTenantOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">Add boarder</h3>
              <button
                type="button"
                onClick={() => setAddTenantOpen(false)}
                aria-label="Close add boarder modal"
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAddTenant} className="mt-4 space-y-3">
              <p className="rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF] px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                Add a boarder by first and last name. Leaving password blank automatically generates a{' '}
                <span className="font-mono font-semibold">{getPreRegCodePrefix()}-XXXX-XXXX</span> pre-registration code so they can claim their record when signing up.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">First name</label>
                  <input
                    type="text"
                    required
                    value={newTenantFirstName}
                    onChange={(e) => setNewTenantFirstName(e.target.value)}
                    placeholder="Juan"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Last name</label>
                  <input
                    type="text"
                    required
                    value={newTenantLastName}
                    onChange={(e) => setNewTenantLastName(e.target.value)}
                    placeholder="Dela Cruz"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                  Assign room (optional)
                </label>
                <select
                  value={newTenantRoomId}
                  onChange={(e) => {
                    const selectedId = e.target.value;
                    setNewTenantRoomId(selectedId);
                    const rm = rooms.find((r) => r.id === selectedId);
                    setNewTenantMonthlyRent(rm ? String(rm.monthlyRate) : '');
                  }}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                >
                  <option value="">No room assigned yet</option>
                  {rooms
                    .filter(
                      (r) =>
                        r.status === 'operational' &&
                        (r.bedsFree ?? r.capacity - (r.occupants || 0)) > 0
                    )
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.buildingName ? `${r.buildingName} · ` : ''}
                        Room {r.roomNumber} · {r.title} ({r.bedsFree} free ·{' '}
                        {formatPeso(r.monthlyRate)})
                      </option>
                    ))}
                </select>
              </div>

              {newTenantRoomId && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Move-in date
                    </label>
                    <input
                      type="date"
                      value={newTenantMoveInDate}
                      onChange={(e) => setNewTenantMoveInDate(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Monthly rate
                    </label>
                    <input
                      type="number"
                      min={1}
                      step="0.01"
                      value={newTenantMonthlyRent}
                      onChange={(e) => setNewTenantMonthlyRent(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Email (optional)
                  </label>
                  <input
                    type="email"
                    value={newTenantEmail}
                    onChange={(e) => setNewTenantEmail(e.target.value)}
                    placeholder="Optional until boarder logs in"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Mobile number (optional)
                  </label>
                  <input
                    type="text"
                    value={newTenantPhone}
                    onChange={(e) => setNewTenantPhone(e.target.value)}
                    placeholder="09XXXXXXXXX"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                  School or workplace (optional)
                </label>
                <input
                  type="text"
                  value={newTenantSchool}
                  onChange={(e) => setNewTenantSchool(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Emergency contact name (optional)
                  </label>
                  <input
                    type="text"
                    value={newTenantEmName}
                    onChange={(e) => setNewTenantEmName(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Emergency contact number (optional)
                  </label>
                  <input
                    type="text"
                    value={newTenantEmPhone}
                    onChange={(e) => setNewTenantEmPhone(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              </div>
              {newTenantEmail.trim().length > 0 && (
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Initial password (optional)
                  </label>
                  <input
                    type="password"
                    value={newTenantPassword}
                    onChange={(e) => setNewTenantPassword(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddTenantOpen(false)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={tenantSaving}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {tenantSaving ? 'Saving...' : 'Add boarder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Tenant Password Modal */}
      {resetPwModalTenant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                Reset password for {resetPwModalTenant.profile.fullName}
              </h3>
              <button
                type="button"
                onClick={() => setResetPwModalTenant(null)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAdminResetTenantPassword} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                  New password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={resetPwValue}
                  onChange={(e) => setResetPwValue(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetPwModalTenant(null)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetPwBusy}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {resetPwBusy ? 'Saving...' : 'Update password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Room Modal */}
      {roomModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                {editingRoomId ? `Edit Room ${roomNumber}` : 'Add room'}
              </h3>
              <button
                type="button"
                onClick={closeRoomModal}
                aria-label="Close room modal"
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveRoom} className="mt-4 space-y-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Room number
                  </label>
                  <input
                    type="text"
                    required
                    value={roomNumber}
                    onChange={(e) => setRoomNumber(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Title</label>
                  <input
                    type="text"
                    required
                    value={roomTitle}
                    onChange={(e) => setRoomTitle(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Dormitory
                  </label>
                  {(() => {
                    const editingRoomObj = editingRoomId
                      ? rooms.find((r) => r.id === editingRoomId)
                      : null;
                    const isLockedUnit = Boolean(editingRoomObj?.isUnitRoom);
                    return isLockedUnit ? (
                      <input
                        type="text"
                        readOnly
                        value={`${editingRoomObj?.buildingName || 'Standalone unit'} (Direct unit)`}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3 py-2 text-sm text-[#3B2A22]/80"
                      />
                    ) : (
                      <select
                        value={roomDormitelleId}
                        onChange={(e) => handleRoomDormitelleChange(e.target.value)}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                      >
                        <option value="">Standalone room (no Dormitory)</option>
                        {dormitelles
                          .filter(
                            (d) =>
                              d.listingType !== 'unit' &&
                              (d.status === 'active' || d.id === roomDormitelleId)
                          )
                          .map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                              {d.status === 'archived' ? ' (Archived)' : ''}
                            </option>
                          ))}
                      </select>
                    );
                  })()}
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Category</label>
                  <select
                    value={propertyCategory}
                    onChange={(e) => handleRoomCategoryChange(e.target.value as PropertyCategory)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="studio_type">Studio Type</option>
                    <option value="boarding_house">Dormitory</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Room type</label>
                  <select
                    value={roomType}
                    onChange={(e) => setRoomType(e.target.value as RoomType)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="single">Single room</option>
                    <option value="double">Double suite</option>
                    <option value="bedspace">Bedspacer</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Status</label>
                  <select
                    value={roomStatus}
                    onChange={(e) => setRoomStatus(e.target.value as RoomStatus)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="operational">Available</option>
                    <option value="maintenance">Under maintenance</option>
                    <option value="closed">Archived</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Floor</label>
                  <input
                    type="number"
                    min={0}
                    max={99}
                    required
                    value={floor}
                    onChange={(e) => setFloor(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Capacity</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    required
                    value={capacity}
                    onChange={(e) => setCapacity(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Monthly rate (PHP)
                  </label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={monthlyRate}
                    onChange={(e) => setMonthlyRate(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Rate basis</label>
                  <select
                    value={rateBasis}
                    onChange={(e) => setRateBasis(e.target.value as RateBasis)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="per_room">Per room</option>
                    <option value="per_head">Per head</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Security deposit (PHP)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={securityDeposit}
                    onChange={(e) => setSecurityDeposit(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm font-mono focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Walk-in occupied beds
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={capacity}
                    value={manualOccupants}
                    onChange={(e) => setManualOccupants(Number(e.target.value))}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                    Description (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={roomDesc}
                    onChange={(e) => setRoomDesc(e.target.value)}
                    placeholder="Inclusions, room features, or floor notes"
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-sm font-medium text-[#3B2A22]">
                    Room photo (shown on public room listings)
                  </label>
                  <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                    {roomPhotoUrl ? (
                      <img
                        src={roomPhotoUrl}
                        alt="Room preview"
                        className="h-20 w-28 shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white object-cover"
                      />
                    ) : (
                      <div className="flex h-20 w-28 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-[#EBE1D4] bg-white text-[#8A6249]">
                        <ImageIcon className="h-6 w-6" />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                        <Upload className="h-3.5 w-3.5" />
                        {roomPhotoUploading ? 'Uploading...' : roomPhotoUrl ? 'Replace photo' : 'Upload photo'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={roomPhotoUploading}
                          onChange={(e) => {
                            const prevUrl = roomPhotoUrl;
                            void handlePublicPhotoUpload(
                              e,
                              setRoomPhotoUploading,
                              (nextUrl) => {
                                if (prevUrl && prevUrl !== nextUrl && pendingRoomUploadsRef.current.has(prevUrl)) {
                                  void cleanupUnusedRoomImage(prevUrl);
                                }
                                setRoomPhotoUrl(nextUrl);
                              },
                              true
                            );
                          }}
                          className="sr-only"
                        />
                      </label>
                      {roomPhotoUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            const oldUrl = roomPhotoUrl;
                            setRoomPhotoUrl('');
                            if (pendingRoomUploadsRef.current.has(oldUrl)) {
                              void cleanupUnusedRoomImage(oldUrl);
                            }
                          }}
                          className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                        >
                          Remove
                        </button>
                      )}
                      <span className="text-xs text-[#8A6249]">PNG, JPG, or WebP up to 5 MB.</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Utilities */}
              <div className="space-y-2 rounded-[10px] border border-[#EBE1D4] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#3B2A22]">
                    Utilities & inclusions
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newUtilityName}
                      onChange={(e) => setNewUtilityName(e.target.value)}
                      placeholder="New utility name"
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs focus:border-[#3B2A22] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={addingUtility || newUtilityName.trim().length < 2}
                      onClick={() => void handleQuickAddUtility()}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-xs font-medium text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-50"
                    >
                      Add
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {utilities.map((u) => {
                    const cfg = roomUtilityDraft[u.id] || {
                      enabled: false,
                      isIncluded: true,
                      extraFee: 0,
                    };
                    return (
                      <div
                        key={u.id}
                        className="flex items-center justify-between gap-2 rounded border border-[#EBE1D4] px-2.5 py-2 text-xs"
                      >
                        <label className="flex items-center gap-2 font-medium text-[#3B2A22]">
                          <input
                            type="checkbox"
                            checked={cfg.enabled}
                            onChange={(e) =>
                              setRoomUtilityDraft((prev) => ({
                                ...prev,
                                [u.id]: { ...cfg, enabled: e.target.checked },
                              }))
                            }
                          />
                          {u.name}
                        </label>
                        {cfg.enabled && (
                          <div className="flex items-center gap-1.5">
                            <select
                              value={cfg.isIncluded ? 'included' : 'extra'}
                              onChange={(e) =>
                                setRoomUtilityDraft((prev) => ({
                                  ...prev,
                                  [u.id]: { ...cfg, isIncluded: e.target.value === 'included' },
                                }))
                              }
                              className="rounded border border-[#EBE1D4] bg-white px-1.5 py-0.5 text-xs"
                            >
                              <option value="included">Included</option>
                              <option value="extra">Extra fee</option>
                            </select>
                            {!cfg.isIncluded && (
                              <input
                                type="number"
                                min={0}
                                value={cfg.extraFee}
                                onChange={(e) =>
                                  setRoomUtilityDraft((prev) => ({
                                    ...prev,
                                    [u.id]: { ...cfg, extraFee: Number(e.target.value) },
                                  }))
                                }
                                className="w-16 rounded border border-[#EBE1D4] px-1.5 py-0.5 text-xs font-mono"
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Address & Map Pin */}
              <div className="space-y-2">
                <label className="block text-sm font-medium text-[#3B2A22]">Address</label>
                <input
                  type="text"
                  required
                  value={roomAddress}
                  onChange={(e) => setRoomAddress(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
                <PropertyMap
                  mode="picker"
                  latitude={roomLat}
                  longitude={roomLng}
                  onChangeLocation={(lat, lng) => {
                    setRoomLat(lat);
                    setRoomLng(lng);
                  }}
                  onSelectAddress={(addr) => setRoomAddress(addr)}
                  heightClass="h-[220px]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeRoomModal}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={roomSaving}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {roomSaving ? 'Saving...' : editingRoomId ? 'Save changes' : 'Add room'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Listing Modal */}
      {dormitelleModalOpen && (() => {
        const hasChildRooms = editingDormitelleId
          ? rooms.some((r) => r.dormitelleId === editingDormitelleId && !r.isUnitRoom)
          : false;
        const isUnit = dormListingType === 'unit';
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
              <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
                <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                  {editingDormitelleId
                    ? `Edit ${dormName || (isUnit ? 'Standalone unit' : 'Dormitory')}`
                    : 'Add listing'}
                </h3>
                <button
                  type="button"
                  onClick={closeDormitelleModal}
                  aria-label="Close listing modal"
                  className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSaveDormitelle} className="mt-4 space-y-4">
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-[#3B2A22]">
                    Listing type
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDormListingType('dormitory');
                        if (!editingDormitelleId) setDormCategory('boarding_house');
                      }}
                      className={`rounded-[10px] border p-3 text-left transition-colors ${
                        dormListingType === 'dormitory'
                          ? 'border-[#3B2A22] bg-[#F3EADF]'
                          : 'border-[#EBE1D4] bg-white hover:bg-[#F3EADF]'
                      }`}
                    >
                      <div className="text-xs font-bold text-[#3B2A22]">Dormitory</div>
                      <div className="mt-0.5 text-[11px] text-[#3B2A22]/80">
                        Building that holds rooms; boarders apply to individual rooms.
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={hasChildRooms}
                      onClick={() => {
                        setDormListingType('unit');
                        if (!editingDormitelleId) {
                          setDormCategory('studio_type');
                          setDormRateBasis('per_room');
                          setDormDefaultRate(6500);
                          setDormDefaultCapacity(1);
                          setDormDefaultDeposit(6500);
                        }
                      }}
                      className={`rounded-[10px] border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        dormListingType === 'unit'
                          ? 'border-[#3B2A22] bg-[#F3EADF]'
                          : 'border-[#EBE1D4] bg-white hover:bg-[#F3EADF]'
                      }`}
                    >
                      <div className="text-xs font-bold text-[#3B2A22]">Standalone unit</div>
                      <div className="mt-0.5 text-[11px] text-[#3B2A22]/80">
                        Single rentable place with no sub-rooms; boarders apply directly.
                      </div>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      {isUnit ? 'Unit name' : 'Dormitory name'}
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={dormName}
                      onChange={(e) => setDormName(e.target.value)}
                      placeholder={isUnit ? 'e.g. Studio Unit 1' : 'e.g. Central Dormitory'}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Category</label>
                    <select
                      value={dormCategory}
                      onChange={(e) => handleDormCategoryChange(e.target.value as PropertyCategory)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    >
                      <option value="boarding_house">Dormitory</option>
                      <option value="studio_type">Studio Type</option>
                    </select>
                  </div>

                  {isUnit && (
                    <>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Rate basis
                        </label>
                        <select
                          value={dormRateBasis}
                          onChange={(e) => setDormRateBasis(e.target.value as RateBasis)}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        >
                          <option value="per_room">Per room</option>
                          <option value="per_head">Per head</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Monthly rent (PHP)
                        </label>
                        <input
                          type="number"
                          min={1}
                          step="0.01"
                          required
                          value={dormDefaultRate}
                          onChange={(e) => setDormDefaultRate(Number(e.target.value))}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Capacity (beds)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          required
                          value={dormDefaultCapacity}
                          onChange={(e) => setDormDefaultCapacity(Number(e.target.value))}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                          Security deposit (PHP)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          required
                          value={dormDefaultDeposit}
                          onChange={(e) => setDormDefaultDeposit(Number(e.target.value))}
                          className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-sm focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    </>
                  )}

                  {editingDormitelleId && (
                    <div>
                      <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Status</label>
                      <select
                        value={dormStatus}
                        onChange={(e) => setDormStatus(e.target.value as DormitelleStatus)}
                        className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                      >
                        <option value="active">Active</option>
                        <option value="archived">Archived</option>
                      </select>
                    </div>
                  )}

                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                      Description (optional)
                    </label>
                    <textarea
                      rows={3}
                      value={dormDesc}
                      onChange={(e) => setDormDesc(e.target.value)}
                      placeholder="Short note about location, inclusions, or house standards."
                      className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1.5 block text-sm font-medium text-[#3B2A22]">
                      Cover photo (required · shown publicly in Find room)
                    </label>
                    <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                      {dormPhotoUrl ? (
                        <img
                          src={dormPhotoUrl}
                          alt="Listing cover preview"
                          className="h-20 w-28 shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white object-cover"
                        />
                      ) : (
                        <div className="flex h-20 w-28 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-[#EBE1D4] bg-white text-[#8A6249]">
                          <ImageIcon className="h-6 w-6" />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                          <Upload className="h-3.5 w-3.5" />
                          {dormPhotoUploading
                            ? 'Uploading...'
                            : dormPhotoUrl
                            ? 'Replace photo'
                            : 'Upload photo'}
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            disabled={dormPhotoUploading}
                            onChange={(e) => {
                              const prevUrl = dormPhotoUrl;
                              void handlePublicPhotoUpload(
                                e,
                                setDormPhotoUploading,
                                (nextUrl) => {
                                  if (
                                    prevUrl &&
                                    prevUrl !== nextUrl &&
                                    pendingRoomUploadsRef.current.has(prevUrl)
                                  ) {
                                    void cleanupUnusedRoomImage(prevUrl);
                                  }
                                  setDormPhotoUrl(nextUrl);
                                },
                                true
                              );
                            }}
                            className="sr-only"
                          />
                        </label>
                        {dormPhotoUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              const oldUrl = dormPhotoUrl;
                              setDormPhotoUrl('');
                              if (pendingRoomUploadsRef.current.has(oldUrl)) {
                                void cleanupUnusedRoomImage(oldUrl);
                              }
                            }}
                            className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                          >
                            Remove
                          </button>
                        )}
                        <span className="text-xs text-[#8A6249]">PNG, JPG, or WebP up to 5 MB.</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-[#3B2A22]">Address</label>
                  <input
                    type="text"
                    required
                    value={dormAddress}
                    onChange={(e) => setDormAddress(e.target.value)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                  <PropertyMap
                    mode="picker"
                    latitude={dormLat}
                    longitude={dormLng}
                    onChangeLocation={(lat, lng) => {
                      setDormLat(lat);
                      setDormLng(lng);
                    }}
                    onSelectAddress={(addr) => setDormAddress(addr)}
                    heightClass="h-[200px]"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div>
                    {editingDormitelleId && (() => {
                      const current = dormitelles.find((d) => d.id === editingDormitelleId);
                      if (!current || hasChildRooms) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => requestDeleteDormitelle(current)}
                          className="rounded-[10px] border border-[#E6BFB1] bg-white px-3.5 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3D6CC]"
                        >
                          {isUnit ? 'Delete unit' : 'Delete dormitory'}
                        </button>
                      );
                    })()}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={closeDormitelleModal}
                      className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={dormSaving || dormPhotoUploading}
                      className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                    >
                      {dormSaving
                        ? 'Saving...'
                        : editingDormitelleId
                        ? 'Save changes'
                        : isUnit
                        ? 'Create unit'
                        : 'Create dormitory'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Maintenance Status Modal */}
      {editingTicket && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                Update maintenance request
              </h3>
              <button
                type="button"
                onClick={() => setEditingTicket(null)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveTicket} className="mt-4 space-y-4">
              <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3 text-sm">
                <div className="font-semibold text-[#3B2A22]">{editingTicket.title}</div>
                <div className="mt-0.5 text-xs text-[#3B2A22]/80">
                  {editingTicket.tenantName} · Room {editingTicket.roomNumber}
                </div>
                <p className="mt-2 text-xs text-[#3B2A22]">{editingTicket.description}</p>
                {editingTicket.photoUrl && (
                  <img
                    src={editingTicket.photoUrl}
                    alt="Maintenance issue"
                    className="mt-2 max-h-48 rounded border border-[#EBE1D4] object-cover"
                  />
                )}
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Status</label>
                <select
                  value={ticketStatusDraft}
                  onChange={(e) => setTicketStatusDraft(e.target.value as TicketStatus)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                >
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="resolved">Resolved</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">
                  Admin note for boarder
                </label>
                <textarea
                  rows={3}
                  value={ticketNotesDraft}
                  onChange={(e) => setTicketNotesDraft(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTicket(null)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={ticketSaving}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {ticketSaving ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Announcement Modal */}
      {annModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
              <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                {editingAnnId ? 'Edit announcement' : 'Add announcement'}
              </h3>
              <button
                type="button"
                onClick={() => setAnnModalOpen(false)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveAnnouncement} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Title</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Audience</label>
                  <select
                    value={annAudience}
                    onChange={(e) => setAnnAudience(e.target.value as AnnouncementAudience)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="public">Public and boarders</option>
                    <option value="tenants">Boarders only</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Category</label>
                  <select
                    value={annCategory}
                    onChange={(e) => setAnnCategory(e.target.value as AnnouncementCategory)}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    <option value="general">General</option>
                    <option value="billing">Billing</option>
                    <option value="maintenance">Maintenance</option>
                    <option value="rules">House rules</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm font-medium text-[#3B2A22]">
                <input
                  type="checkbox"
                  checked={annPinned}
                  onChange={(e) => setAnnPinned(e.target.checked)}
                />
                Pin announcement to top
              </label>

              <div>
                <label className="mb-1 block text-sm font-medium text-[#3B2A22]">Message</label>
                <textarea
                  rows={4}
                  required
                  minLength={5}
                  value={annBody}
                  onChange={(e) => setAnnBody(e.target.value)}
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-medium text-[#3B2A22]">
                  Photo (optional, shown on public notice)
                </label>
                <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3">
                  {annPhotoUrl ? (
                    <img
                      src={annPhotoUrl}
                      alt="Announcement preview"
                      className="h-16 w-24 shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white object-cover"
                    />
                  ) : (
                    <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-[#EBE1D4] bg-white text-[#8A6249]">
                      <ImageIcon className="h-5 w-5" />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                      <Upload className="h-3.5 w-3.5" />
                      {annPhotoUploading
                        ? 'Uploading...'
                        : annPhotoUrl
                        ? 'Replace photo'
                        : 'Upload photo'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={annPhotoUploading}
                        onChange={(e) =>
                          void handlePublicPhotoUpload(e, setAnnPhotoUploading, setAnnPhotoUrl)
                        }
                        className="sr-only"
                      />
                    </label>
                    {annPhotoUrl && (
                      <button
                        type="button"
                        onClick={() => setAnnPhotoUrl('')}
                        className="rounded-[10px] border border-[#E6BFB1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAnnModalOpen(false)}
                  className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={annSaving || annPhotoUploading}
                  className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                >
                  {annSaving ? 'Saving...' : editingAnnId ? 'Save changes' : 'Publish'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View / Review Payment Proof Modal */}
      {viewingProof && (() => {
        const tenantOpenBills = tenantUnpaidBillsMap.get(viewingProof.tenantId) || [];
        const tenantOpenBalance =
          tenants.find((t) => t.tenant.id === viewingProof.tenantId)?.outstandingBalance ??
          tenantOpenBills.reduce((s, b) => s + b.balance, 0);
        const confirmedNum = Math.round(Number(proofConfirmAmount || 0) * 100) / 100;
        const overpaymentCents = Math.max(
          0,
          Math.round(confirmedNum * 100) - Math.round(tenantOpenBalance * 100)
        );
        const proofBadge = getProofStatusBadge(viewingProof.status);
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setViewingProof(null);
            }}
          >
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
              <div className="flex items-start justify-between gap-3 border-b border-[#EBE1D4] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                      Payment report · {viewingProof.tenantName || 'Boarder'}
                    </h3>
                    <StatusBadge label={proofBadge.label} tone={proofBadge.tone} />
                  </div>
                  <p className="mt-0.5 text-xs text-[#8A6249]">
                    Room {viewingProof.roomNumber || '—'} · Submitted {formatDatePH(viewingProof.submittedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingProof(null)}
                  className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-12">
                <div className="md:col-span-5">
                  <div className="text-xs font-semibold text-[#3B2A22] mb-2">Receipt screenshot</div>
                  <ProtectedProofViewer
                    proofUrl={viewingProof.proofImageUrl}
                    token={session.token}
                    alt={`Receipt for ${viewingProof.referenceNo || viewingProof.invoiceNumber || 'payment'}`}
                  />
                </div>

                <div className="space-y-4 md:col-span-7">
                  {viewingProof.flags && viewingProof.flags.length > 0 && (
                    <div className="space-y-1.5 rounded-[10px] border border-[#E8CE9F] bg-[#F6E3C2] p-3 text-xs">
                      <div className="font-semibold text-[#8A6249]">Verification alerts</div>
                      <ul className="space-y-1">
                        {viewingProof.flags.map((flag) => (
                          <li key={flag.code} className="text-[#3B2A22]">
                            <span
                              className={`mr-1.5 inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                flag.severity === 'danger'
                                  ? 'border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22]'
                                  : flag.severity === 'warning'
                                  ? 'border-[#E8CE9F] bg-[#F6E3C2] text-[#8A6249]'
                                  : 'border-[#EBE1D4] bg-white text-[#3B2A22]'
                              }`}
                            >
                              {flag.label}
                            </span>
                            {flag.detail}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <dl className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3.5 text-xs">
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Target bill</dt>
                      <dd className="font-mono font-semibold text-[#3B2A22]">
                        {viewingProof.invoiceNumber ||
                          (viewingProof.invoiceId === 'advance'
                            ? 'Advance payment (no bill yet)'
                            : 'Oldest open bills')}
                      </dd>
                    </div>
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Method</dt>
                      <dd className="font-semibold text-[#3B2A22]">
                        {paymentMethodLabel(viewingProof.method)}
                      </dd>
                    </div>
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Reference no.</dt>
                      <dd className="font-mono font-semibold text-[#3B2A22]">
                        {viewingProof.referenceNo || 'Not provided'}
                      </dd>
                    </div>
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Date paid</dt>
                      <dd className="font-mono text-[#3B2A22]">
                        {formatDatePH(viewingProof.paidDate || viewingProof.submittedAt)}
                      </dd>
                    </div>
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Submitted amount</dt>
                      <dd className="font-mono font-bold text-[#3B2A22]">
                        {formatPeso(viewingProof.submittedAmount ?? viewingProof.amount)}
                      </dd>
                    </div>
                    {viewingProof.isCorrected && viewingProof.approvedAmount != null && (
                      <div className="flex justify-between py-2">
                        <dt className="text-[#8A6249]">Approved amount (corrected)</dt>
                        <dd className="font-mono font-bold text-[#3B2A22]">
                          {formatPeso(viewingProof.approvedAmount)}
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between py-2">
                      <dt className="text-[#8A6249]">Boarder unpaid balance</dt>
                      <dd className="font-mono font-semibold text-[#3B2A22]">
                        {formatPeso(tenantOpenBalance)}
                      </dd>
                    </div>
                  </dl>

                  {(viewingProof.ocrAmount != null ||
                    viewingProof.ocrReference ||
                    viewingProof.ocrDate ||
                    viewingProof.ocrReceiver ||
                    viewingProof.ocrSender ||
                    viewingProof.ocrConfidence != null) && (
                    <div className="rounded-[10px] border border-[#EBE1D4] bg-white p-3 text-xs">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#3B2A22]">
                          Scanned vs. submitted receipt data
                        </span>
                        {viewingProof.ocrConfidence != null && (
                          <span className="font-mono text-[11px] text-[#8A6249]">
                            {Math.round(viewingProof.ocrConfidence)}% OCR confidence
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                        <div>
                          <span className="text-[#8A6249]">Scanned amount: </span>
                          <span className="font-mono font-semibold text-[#3B2A22]">
                            {viewingProof.ocrAmount != null
                              ? formatPeso(viewingProof.ocrAmount)
                              : 'Not detected'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8A6249]">Scanned ref: </span>
                          <span className="font-mono font-semibold text-[#3B2A22]">
                            {viewingProof.ocrReference || 'Not detected'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8A6249]">Scanned date: </span>
                          <span className="font-mono text-[#3B2A22]">
                            {viewingProof.ocrDate || 'Not detected'}
                            {viewingProof.ocrTime ? ` ${viewingProof.ocrTime}` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8A6249]">Receiver: </span>
                          <span className="font-mono text-[#3B2A22]">
                            {viewingProof.ocrReceiver || 'Not detected'}
                          </span>
                        </div>
                        {viewingProof.ocrSender && (
                          <div className="col-span-2">
                            <span className="text-[#8A6249]">Sender: </span>
                            <span className="text-[#3B2A22]">{viewingProof.ocrSender}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {viewingProof.notes && (
                    <div className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-xs text-[#3B2A22]">
                      <span className="font-semibold">Boarder note:</span> {viewingProof.notes}
                    </div>
                  )}

                  {viewingProof.status === 'rejected' &&
                    (viewingProof.rejectReason || viewingProof.adminNotes) && (
                      <div className="rounded-[10px] border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#3B2A22]">
                        <span className="font-semibold">Rejected reason:</span>{' '}
                        {viewingProof.rejectReason || viewingProof.adminNotes}
                      </div>
                    )}

                  {viewingProof.status === 'pending' && (() => {
                    const isEdited =
                      Number.isFinite(confirmedNum) &&
                      Math.round(confirmedNum * 100) !== Math.round(viewingProof.amount * 100);
                    return (
                      <div className="space-y-3 rounded-[10px] border border-[#EBE1D4] p-3.5">
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                            Confirmed amount received (₱)
                          </label>
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            value={proofConfirmAmount}
                            onChange={(e) => setProofConfirmAmount(e.target.value)}
                            className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm font-semibold focus:border-[#3B2A22] focus:outline-none"
                          />
                          {isEdited && (
                            <p className="mt-1.5 rounded border border-[#E8CE9F] bg-[#F6E3C2] px-2.5 py-1.5 text-xs font-semibold text-[#8A6249]">
                              Original submitted: {formatPeso(viewingProof.amount)} → Will confirm{' '}
                              {formatPeso(confirmedNum)} (logged as corrected)
                            </p>
                          )}
                          {tenantOpenBills.length === 0 && confirmedNum > 0 ? (
                            <p className="mt-1.5 rounded border border-[#E8CE9F] bg-[#F6E3C2] px-2.5 py-1.5 text-xs font-semibold text-[#3B2A22]">
                              No open bills — full {formatPeso(confirmedNum)} will be saved as advance credit.
                            </p>
                          ) : overpaymentCents > 0 ? (
                            <p className="mt-1.5 rounded border border-[#E8CE9F] bg-[#F6E3C2] px-2.5 py-1.5 text-xs font-semibold text-[#8A6249]">
                              Overpayment: {formatPeso(overpaymentCents / 100)} will be saved as credit.
                            </p>
                          ) : null}
                        </div>

                        {tenantOpenBills.length > 0 && (
                          <div className="text-xs text-[#3B2A22]/80">
                            <div className="font-semibold text-[#3B2A22]">Open bills covered first:</div>
                            <ul className="mt-1 space-y-0.5 font-mono">
                              {tenantOpenBills.slice(0, 4).map((b) => (
                                <li key={b.id}>
                                  {b.invoiceNumber} · Due {formatDatePH(b.dueDate)} ·{' '}
                                  {formatPeso(b.balance)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="flex flex-wrap justify-end gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => requestRejectProof(viewingProof)}
                            className="rounded-[10px] border border-[#E6BFB1] bg-white px-4 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            onClick={() => requestVerifyProof(viewingProof, confirmedNum)}
                            className="rounded-[10px] bg-[#D49A5A] px-4 py-2 text-xs font-semibold text-[#3B2A22] hover:bg-[#C78A49]"
                          >
                            {isEdited ? 'Approve corrected amount' : 'Approve payment'}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Record Walk-In Cash Payment Modal */}
      {cashModalOpen && (() => {
        const selectedTenant = tenants.find((t) => t.tenant.id === cashTenantId) || null;
        const selectedBills = selectedTenant ? tenantUnpaidBillsMap.get(selectedTenant.tenant.id) || [] : [];
        const openBal = selectedTenant?.outstandingBalance ?? 0;
        const enteredNum = Math.round(Number(cashAmount || 0) * 100) / 100;
        const overCents = Math.max(0, Math.round(enteredNum * 100) - Math.round(openBal * 100));
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !cashSaving) setCashModalOpen(false);
            }}
          >
            <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
              <div className="flex items-center justify-between border-b border-[#EBE1D4] pb-3">
                <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                  Record Payment
                </h3>
                <button
                  type="button"
                  onClick={() => setCashModalOpen(false)}
                  aria-label="Close record payment modal"
                  className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSubmitCashPayment} className="mt-4 space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">Boarder</label>
                  <select
                    required
                    value={cashTenantId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setCashTenantId(nextId);
                      const bal = tenants.find((t) => t.tenant.id === nextId)?.outstandingBalance || 0;
                      setCashAmount(bal > 0 ? String(bal) : '');
                    }}
                    className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  >
                    {tenants.map((t) => (
                      <option key={t.tenant.id} value={t.tenant.id}>
                        {t.profile.fullName}
                        {t.activeLease ? ` · Room ${t.activeLease.roomNumber}` : ''} (Balance{' '}
                        {formatPeso(t.outstandingBalance || 0)})
                      </option>
                    ))}
                  </select>
                </div>

                {selectedBills.length > 0 ? (
                  <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-3 text-xs text-[#3B2A22]">
                    <div className="font-semibold text-[#3B2A22]">
                      Open bills (applied oldest due date first):
                    </div>
                    <ul className="mt-1 space-y-0.5 font-mono">
                      {selectedBills.map((b) => (
                        <li key={b.id}>
                          {b.invoiceNumber} · Due {formatDatePH(b.dueDate)} · {formatPeso(b.balance)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="rounded-[10px] border border-[#E8CE9F] bg-[#F6E3C2] px-3 py-2 text-xs font-medium text-[#3B2A22]">
                    No unpaid balance — full cash payment is saved as advance credit.
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                      Cash amount (₱)
                    </label>
                    <input
                      type="number"
                      required
                      min="0.01"
                      step="0.01"
                      value={cashAmount}
                      onChange={(e) => setCashAmount(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm font-semibold focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                      Date paid
                    </label>
                    <input
                      type="date"
                      required
                      max={todayPH()}
                      value={cashPaidDate}
                      onChange={(e) => setCashPaidDate(e.target.value)}
                      className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 font-mono text-sm focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>
                </div>

                {overCents > 0 && (
                  <div className="rounded-[10px] border border-[#E8CE9F] bg-[#F6E3C2] px-3 py-2 text-xs font-semibold text-[#8A6249]">
                    Overpayment: {formatPeso(overCents / 100)} will be saved as credit.
                  </div>
                )}

                <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-3 py-2 text-xs text-[#3B2A22]/80">
                  Reference number is not needed for cash. Receipt number is generated automatically.
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#3B2A22]">
                    Note (optional)
                  </label>
                  <input
                    type="text"
                    value={cashNotes}
                    onChange={(e) => setCashNotes(e.target.value)}
                    placeholder="Cash payment note"
                    className="w-full rounded-[10px] border border-[#EBE1D4] px-3 py-2 text-sm focus:border-[#3B2A22] focus:outline-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={cashSaving}
                    onClick={() => setCashModalOpen(false)}
                    className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-sm font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={cashSaving || !cashTenantId}
                    className="rounded-[10px] bg-[#3B2A22] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
                  >
                    {cashSaving ? 'Recording...' : 'Record Payment'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Bill Ledger Modal */}
      {ledgerBill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/40 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLedgerBill(null);
          }}
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <div className="flex items-start justify-between gap-2 border-b border-[#EBE1D4] pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#3B2A22]">
                  Bill ledger · {ledgerBill.invoiceNumber}
                </h3>
                <p className="text-xs text-[#8A6249]">
                  {ledgerBill.tenantName} · Room {ledgerBill.roomNumber} ·{' '}
                  {ledgerBill.type === 'electricity'
                    ? 'Electricity'
                    : ledgerBill.type === 'other'
                    ? 'Other'
                    : 'Rent'}
                  {ledgerBill.period ? ` (${ledgerBill.period})` : ''} · Due{' '}
                  {formatDatePH(ledgerBill.dueDate)}
                </p>
                {ledgerBill.breakdown && (
                  <p className="mt-1 text-xs text-[#3B2A22]">{ledgerBill.breakdown}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLedgerBill(null)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <dl className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-4 text-sm">
                <div className="flex justify-between py-2">
                  <dt className="text-[#3B2A22]/80">Total billed</dt>
                  <dd className="font-mono font-semibold text-[#3B2A22]">
                    {formatPeso(ledgerBill.amountDue)}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="text-[#3B2A22]/80">Approved payments applied</dt>
                  <dd className="font-mono font-semibold text-[#3B2A22]">
                    {formatPeso(ledgerBill.amountPaid)}
                  </dd>
                </div>
                <div className="flex justify-between py-2">
                  <dt className="font-semibold text-[#3B2A22]">Derived balance</dt>
                  <dd className="font-mono font-bold text-[#3B2A22]">
                    {formatPeso(ledgerBill.balance)}
                  </dd>
                </div>
              </dl>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#8A6249]">
                  Payments applied
                </h4>
                {!ledgerBill.allocations || ledgerBill.allocations.length === 0 ? (
                  <p className="rounded-[10px] border border-[#EBE1D4] p-4 text-center text-xs text-[#8A6249]">
                    No approved payments allocated to this bill yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#EBE1D4] bg-white rounded-[10px] border border-[#EBE1D4]">
                    {ledgerBill.allocations.map((alloc) => (
                      <div key={alloc.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[#3B2A22]">
                            <span>
                              {alloc.fromCredit
                                ? 'Advance credit'
                                : alloc.method === 'cash'
                                ? 'Cash · Received by Admin'
                                : alloc.method
                                ? paymentMethodLabel(alloc.method)
                                : 'Payment'}{' '}
                              ·{' '}
                              <span className="font-mono">
                                {alloc.receiptNumber || alloc.referenceNo || 'Walk-in'}
                              </span>
                            </span>
                            {alloc.fromCredit && (
                              <span className="inline-block rounded-[99px] border border-[#E8CE9F] bg-[#F6E3C2] px-2 py-0.5 text-[10px] font-semibold text-[#3B2A22]">
                                Paid from credit
                              </span>
                            )}
                          </div>
                          <div className="text-[#8A6249]">
                            {alloc.paidAt ? formatDatePH(alloc.paidAt) : formatDatePH(alloc.createdAt)}
                            {alloc.paymentStatus === 'voided' ? ' · Voided' : ''}
                          </div>
                        </div>
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            alloc.paymentStatus === 'voided'
                              ? 'text-[#8A6249] line-through'
                              : 'text-[#3B2A22]'
                          }`}
                        >
                          {formatPeso(alloc.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Global Named Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel || 'Confirm'}
        tone={confirmState?.tone || 'primary'}
        requireReason={confirmState?.requireReason}
        reasonLabel={confirmState?.reasonLabel}
        reasonPlaceholder={confirmState?.reasonPlaceholder}
        saving={confirmBusy}
        error={confirmError}
        onConfirm={executeConfirm}
        onCancel={() => {
          if (!confirmBusy) {
            setConfirmState(null);
            setConfirmError(null);
          }
        }}
      />
    </div>
  );
}
