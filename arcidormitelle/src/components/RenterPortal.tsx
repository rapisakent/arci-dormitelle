import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Building2,
  Camera,
  Check,
  Copy,
  CreditCard,
  DoorOpen,
  Eye,
  EyeOff,
  FileText,
  History,
  Home,
  LayoutDashboard,
  Lock,
  LogOut,
  MapPin,
  Megaphone,
  Menu,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type {
  Announcement,
  AnnouncementCategory,
  AuthSession,
  DormitorySettings,
  Invoice,
  Lease,
  MaintenanceTicket,
  MoveOutRequest,
  OcrScanResult,
  Payment,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentOcrFlag,
  PaymentProof,
  Room,
  RoomApplication,
  TenantCreditEntry,
  TenantNotification,
  TicketCategory,
  TicketPriority,
} from '../types';
import {
  FULL_NAME_REGEX,
  PH_MOBILE_REGEX,
  apiRequest,
  categoryLabel,
  evaluatePasswordStrength,
  formatDatePH,
  formatPeso,
  getProfileMissingFields,
  isUnder18PH,
  paymentMethodLabel,
  roomRateSuffix,
  roomTypeLabel,
  todayPH,
} from '../lib/api';
import { getAppName } from '../lib/config';
import { BrandMark } from './BrandMark';
import { ConfirmDialog } from './ConfirmDialog';
import { HouseRulesModal } from './HouseRulesModal';
import { PaginationControls } from './PaginationControls';
import { ProtectedProofViewer } from './ProtectedProofViewer';
import { RenterAuthModal } from './RenterAuthModal';
import {
  StatusBadge,
  getApplicationStatusBadge,
  getBillStatusBadge,
  getProofStatusBadge,
  getRoomStatusBadge,
  getTicketStatusBadge,
} from './StatusBadge';

interface RenterPortalProps {
  session: AuthSession | null;
  initialResetToken?: string | null;
  onClearResetToken?: () => void;
  onSessionChange: (next: AuthSession | null) => void;
  onNavigate: (to: string) => void;
  onSignOut: () => void;
}

type UserNavTab =
  | 'dashboard'
  | 'applications'
  | 'room'
  | 'bills'
  | 'payment'
  | 'history'
  | 'maintenance'
  | 'announcements'
  | 'profile';

const SAVED_ROOMS_KEY = 'res_saved_room_ids';

const USER_MENU_ITEMS: { id: UserNavTab; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'applications', label: 'My application', icon: FileText },
  { id: 'room', label: 'My room', icon: Home },
  { id: 'bills', label: 'My Bills', icon: FileText },
  { id: 'payment', label: 'Payment', icon: CreditCard },
  { id: 'history', label: 'Payment History', icon: History },
  { id: 'maintenance', label: 'Maintenance', icon: Wrench },
  { id: 'announcements', label: 'Announcements', icon: Megaphone },
  { id: 'profile', label: 'Profile', icon: User },
];

export function RenterPortal({
  session,
  initialResetToken = null,
  onClearResetToken,
  onSessionChange,
  onNavigate,
  onSignOut,
}: RenterPortalProps) {
  const initialQuery = useMemo(() => {
    const pathname = window.location.pathname;
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get('tab');
    const tabAliasMap: Record<string, UserNavTab> = {
      dashboard: 'dashboard',
      applications: 'applications',
      application: 'applications',
      stay: 'room',
      room: 'room',
      rooms: 'applications',
      bills: 'bills',
      billing: 'bills',
      payment: 'payment',
      pay: 'payment',
      history: 'history',
      'payment-history': 'history',
      maintenance: 'maintenance',
      tickets: 'maintenance',
      repairs: 'maintenance',
      announcements: 'announcements',
      notices: 'announcements',
      profile: 'profile',
      security: 'profile',
      account: 'profile',
    };
    const resolvedTab = (rawTab && tabAliasMap[rawTab]) || 'dashboard';
    let mode: 'login' | 'register' | 'forgot' | 'reset' = 'login';
    if (initialResetToken || pathname.startsWith('/reset-password') || params.get('mode') === 'reset') {
      mode = 'reset';
    } else if (pathname.startsWith('/register') || params.get('mode') === 'register') {
      mode = 'register';
    } else if (pathname.startsWith('/forgot-password') || params.get('mode') === 'forgot') {
      mode = 'forgot';
    }
    return {
      mode,
      roomId: params.get('room') || '',
      tab: resolvedTab,
    };
  }, [initialResetToken]);

  const [tab, setTab] = useState<UserNavTab>(initialQuery.tab);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [rooms, setRooms] = useState<Room[]>([]);
  const [overview, setOverview] = useState<{
    onboarded: boolean;
    settings: DormitorySettings | null;
    applications: RoomApplication[];
    leases: Lease[];
    moveOutRequests: MoveOutRequest[];
    invoices: Invoice[];
    payments: Payment[];
    paymentProofs: PaymentProof[];
    paymentMethods: PaymentMethodConfig[];
    creditBalance: number;
    creditLedger: TenantCreditEntry[];
    tickets: MaintenanceTicket[];
    announcements: Announcement[];
    notifications: TenantNotification[];
  } | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [portalNotice, setPortalNotice] = useState<string | null>(null);
  const [portalError, setPortalError] = useState<string | null>(null);

  // Room Picker & Application Modal inside My application
  const [roomPickerOpen, setRoomPickerOpen] = useState(false);
  const [roomSearch, setRoomSearch] = useState('');
  const [applyModalRoom, setApplyModalRoom] = useState<Room | null>(null);
  const [applyMoveInDate, setApplyMoveInDate] = useState(todayPH());
  const [applyNotes, setApplyNotes] = useState('');
  const [applySaving, setApplySaving] = useState(false);

  // Generic Confirm Dialog state
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    tone: 'primary' | 'danger';
    action: (() => Promise<void>) | null;
  }>({
    open: false,
    title: '',
    message: '',
    confirmLabel: 'Confirm',
    tone: 'primary',
    action: null,
  });
  const [confirmSaving, setConfirmSaving] = useState(false);

  // Bills Pagination, Payment Form & Payment History State
  const [billsPage, setBillsPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyFilter, setHistoryFilter] = useState<
    'all' | 'pending' | 'approved' | 'rejected' | 'voided'
  >('all');
  const [proofBillId, setProofBillId] = useState<string>('auto');
  const [proofMethod, setProofMethod] = useState<'gcash' | 'maya' | 'bank_transfer'>('gcash');
  const [proofAmount, setProofAmount] = useState<string>('');
  const [proofRef, setProofRef] = useState('');
  const [proofPaidDate, setProofPaidDate] = useState(todayPH());
  const [proofNotes, setProofNotes] = useState('');
  const [proofFileUrl, setProofFileUrl] = useState<string | null>(null);
  const [proofFileName, setProofFileName] = useState<string>('');
  const [proofOcr, setProofOcr] = useState<OcrScanResult | null>(null);
  const [proofUploading, setProofUploading] = useState(false);
  const [proofSubmitting, setProofSubmitting] = useState(false);
  const [copiedAccountNo, setCopiedAccountNo] = useState(false);

  // Move-out request modal
  const [moveOutModalOpen, setMoveOutModalOpen] = useState(false);
  const [moveOutDate, setMoveOutDate] = useState(todayPH());
  const [moveOutReason, setMoveOutReason] = useState('');
  const [moveOutBusy, setMoveOutBusy] = useState(false);

  // Maintenance modal & editing
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [editingTicketId, setEditingTicketId] = useState<string | null>(null);
  const [ticketTitle, setTicketTitle] = useState('');
  const [ticketCategory, setTicketCategory] = useState<TicketCategory>('plumbing');
  const [ticketPriority, setTicketPriority] = useState<TicketPriority>('medium');
  const [ticketDescription, setTicketDescription] = useState('');
  const [ticketPhotoUrl, setTicketPhotoUrl] = useState<string | null>(null);
  const [ticketUploading, setTicketUploading] = useState(false);
  const [ticketSaving, setTicketSaving] = useState(false);
  const [previewTicketPhoto, setPreviewTicketPhoto] = useState<string | null>(null);

  // House rules modal
  const [houseRulesOpen, setHouseRulesOpen] = useState(false);

  // Saved rooms (synced with LiveViewingSite via localStorage)
  const [savedRoomIds, setSavedRoomIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(SAVED_ROOMS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    const syncSaved = () => {
      try {
        const raw = window.localStorage.getItem(SAVED_ROOMS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          setSavedRoomIds(parsed.filter((id): id is string => typeof id === 'string'));
        }
      } catch {
        // ignore storage parse failure
      }
    };
    window.addEventListener('storage', syncSaved);
    return () => window.removeEventListener('storage', syncSaved);
  }, []);

  const toggleSavedRoom = useCallback((roomId: string) => {
    setSavedRoomIds((prev) => {
      const next = prev.includes(roomId) ? prev.filter((id) => id !== roomId) : [...prev, roomId];
      try {
        window.localStorage.setItem(SAVED_ROOMS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  // Profile fields
  const [profileName, setProfileName] = useState(session?.user.fullName || '');
  const [profilePhone, setProfilePhone] = useState(session?.user.phone || '');
  const [birthdate, setBirthdate] = useState(session?.user.birthdate || '');
  const [homeAddress, setHomeAddress] = useState(session?.user.address || '');
  const [schoolOrWorkplace, setSchoolOrWorkplace] = useState('');
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyRelationship, setEmergencyRelationship] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianMobile, setGuardianMobile] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);

  // Email change form
  const [newEmail, setNewEmail] = useState(session?.user.email || '');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailSaving, setEmailSaving] = useState(false);

  // Change password form
  const [currPw, setCurrPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmNewPw, setConfirmNewPw] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);

  const changePwStrength = useMemo(() => evaluatePasswordStrength(newPw), [newPw]);
  const isMinorProfile = useMemo(() => isUnder18PH(birthdate), [birthdate]);

  const fetchRooms = useCallback(async () => {
    try {
      const res = await apiRequest<{ rooms: Room[] }>('/api/public/rooms');
      setRooms(res.rooms);
    } catch {
      // ignore transient error
    }
  }, []);

  const loadTenantOverview = useCallback(
    async (activeSession: AuthSession) => {
      setLoadingOverview(true);
      try {
        const data = await apiRequest<{
          onboarded: boolean;
          profile?: AuthSession['user'] | null;
          tenant?: AuthSession['tenant'] | null;
          settings?: DormitorySettings | null;
          applications?: RoomApplication[];
          leases: Lease[];
          moveOutRequests?: MoveOutRequest[];
          invoices: Invoice[];
          payments: Payment[];
          paymentProofs?: PaymentProof[];
          paymentMethods?: PaymentMethodConfig[];
          creditBalance?: number;
          creditLedger?: TenantCreditEntry[];
          tickets: MaintenanceTicket[];
          announcements?: Announcement[];
          notifications?: TenantNotification[];
        }>('/api/tenant/overview', { token: activeSession.token });

        const methodsList = data.paymentMethods || [];
        setOverview({
          onboarded: data.onboarded,
          settings: data.settings || null,
          applications: data.applications || [],
          leases: data.leases,
          moveOutRequests: data.moveOutRequests || [],
          invoices: data.invoices,
          payments: data.payments,
          paymentProofs: data.paymentProofs || [],
          paymentMethods: methodsList,
          creditBalance: data.creditBalance ?? 0,
          creditLedger: data.creditLedger || [],
          tickets: data.tickets,
          announcements: data.announcements || [],
          notifications: data.notifications || [],
        });

        const firstActiveMethod = methodsList.find((m) => m.isActive);
        if (firstActiveMethod) {
          setProofMethod((prev) =>
            methodsList.some((m) => m.isActive && m.code === prev) ? prev : firstActiveMethod.code
          );
        }

        const latestUser = data.profile || activeSession.user;
        const latestTenant = data.tenant ?? activeSession.tenant;
        setProfileName(latestUser.fullName || '');
        setProfilePhone(latestUser.phone || '');
        setBirthdate(latestUser.birthdate || '');
        setHomeAddress(latestUser.address || '');
        setNewEmail(latestUser.email || '');
        if (latestTenant) {
          setSchoolOrWorkplace(latestTenant.schoolOrWorkplace || '');
          setEmergencyName(latestTenant.emergencyContactName || '');
          setEmergencyRelationship(latestTenant.emergencyRelationship || '');
          setEmergencyPhone(latestTenant.emergencyContactPhone || '');
          setGuardianName(latestTenant.guardianName || '');
          setGuardianMobile(latestTenant.guardianMobile || '');
        }
      } catch (err) {
        const msg = (err as Error).message || '';
        if (msg.includes('expired') || msg.includes('Authentication required')) {
          onSessionChange(null);
          return;
        }
        setPortalError(msg);
      } finally {
        setLoadingOverview(false);
      }
    },
    [onSessionChange]
  );

  useEffect(() => {
    void fetchRooms();
  }, [fetchRooms]);

  useEffect(() => {
    if (session) {
      void loadTenantOverview(session);
    } else {
      setOverview(null);
    }
  }, [session, loadTenantOverview]);

  useEffect(() => {
    const es = new EventSource('/api/public/live');
    const refresh = () => {
      void fetchRooms();
      if (session) void loadTenantOverview(session);
    };
    es.addEventListener('rooms_updated', refresh);
    es.addEventListener('announcements_updated', refresh);
    es.addEventListener('settings_updated', refresh);
    return () => {
      es.removeEventListener('rooms_updated', refresh);
      es.removeEventListener('announcements_updated', refresh);
      es.removeEventListener('settings_updated', refresh);
      es.close();
    };
  }, [fetchRooms, loadTenantOverview, session]);

  const activeLease = useMemo(
    () => overview?.leases.find((l) => l.status === 'active') || null,
    [overview?.leases]
  );
  const latestLease = useMemo(
    () => activeLease || overview?.leases[0] || null,
    [activeLease, overview?.leases]
  );
  const activeRoom = useMemo(
    () => (activeLease ? rooms.find((r) => r.id === activeLease.roomId) || null : null),
    [activeLease, rooms]
  );
  const pendingApplication = useMemo(
    () => overview?.applications.find((a) => a.status === 'pending') || null,
    [overview?.applications]
  );

  const unpaidBills = useMemo(
    () =>
      (overview?.invoices || [])
        .filter((b) => b.status === 'issued' && b.balance > 0 && b.paymentStatus !== 'paid')
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    [overview?.invoices]
  );
  const openBalance = useMemo(
    () => unpaidBills.reduce((sum, b) => sum + b.balance, 0),
    [unpaidBills]
  );
  const creditBalance = overview?.creditBalance ?? 0;
  const nextDueBill = useMemo(() => unpaidBills[0] || null, [unpaidBills]);

  const activePaymentMethods = useMemo(
    () => (overview?.paymentMethods || []).filter((m) => m.isActive),
    [overview?.paymentMethods]
  );
  const activePaymentGuide = useMemo(
    () =>
      activePaymentMethods.find((m) => m.code === proofMethod) ||
      activePaymentMethods[0] ||
      (overview?.paymentMethods || [])[0] ||
      null,
    [activePaymentMethods, overview?.paymentMethods, proofMethod]
  );

  const selectedProofBill = useMemo(
    () =>
      proofBillId === 'auto' || proofBillId === 'advance'
        ? null
        : unpaidBills.find((b) => b.id === proofBillId) || null,
    [unpaidBills, proofBillId]
  );

  const approvedPayments = useMemo(
    () => (overview?.payments || []).filter((p) => p.status !== 'voided'),
    [overview?.payments]
  );
  const lastApprovedPayment = useMemo(() => approvedPayments[0] || null, [approvedPayments]);
  const totalPaidToDate = useMemo(
    () => approvedPayments.reduce((sum, p) => sum + p.amount, 0),
    [approvedPayments]
  );
  const pendingProofsCount = useMemo(
    () => (overview?.paymentProofs || []).filter((p) => p.status === 'pending').length,
    [overview?.paymentProofs]
  );

  type TenantHistoryEntry = {
    id: string;
    kind: 'proof' | 'direct_payment';
    status: 'pending' | 'approved' | 'rejected' | 'voided';
    amount: number;
    submittedAmount?: number;
    approvedAmount?: number | null;
    isCorrected?: boolean;
    method: PaymentMethod;
    referenceNo: string | null;
    receiptNumber?: string | null;
    dateLabel: string;
    sortKey: string;
    invoiceNumber: string;
    proofImageUrl?: string | null;
    notes?: string | null;
    rejectReason?: string | null;
    voidReason?: string | null;
    creditAmount?: number;
    flags?: PaymentOcrFlag[];
    allocations?: NonNullable<Payment['allocations']>;
  };

  const historyEntries = useMemo<TenantHistoryEntry[]>(() => {
    const paymentById = new Map((overview?.payments || []).map((p) => [p.id, p]));
    const proofIdsLinked = new Set<string>();
    const rows: TenantHistoryEntry[] = [];

    for (const proof of overview?.paymentProofs || []) {
      const linkedPayment = proof.paymentId ? paymentById.get(proof.paymentId) : undefined;
      if (linkedPayment) proofIdsLinked.add(linkedPayment.id);
      const effectiveStatus: TenantHistoryEntry['status'] =
        linkedPayment?.status === 'voided' ? 'voided' : proof.status;
      rows.push({
        id: `proof-${proof.id}`,
        kind: 'proof',
        status: effectiveStatus,
        amount: linkedPayment ? linkedPayment.amount : proof.amount,
        submittedAmount: proof.submittedAmount ?? proof.amount,
        approvedAmount: linkedPayment ? linkedPayment.amount : proof.approvedAmount ?? null,
        isCorrected: Boolean(proof.isCorrected || linkedPayment?.isCorrected),
        method: proof.method,
        referenceNo: proof.referenceNo,
        receiptNumber: linkedPayment?.receiptNumber || null,
        dateLabel: proof.paidDate || proof.submittedAt,
        sortKey: proof.submittedAt,
        invoiceNumber:
          proof.invoiceNumber ||
          (linkedPayment?.allocations?.length
            ? linkedPayment.allocations.map((a) => a.invoiceNumber).filter(Boolean).join(', ')
            : 'Advance payment'),
        proofImageUrl: proof.proofImageUrl,
        notes: proof.notes,
        rejectReason: proof.rejectReason || (proof.status === 'rejected' ? proof.adminNotes : null),
        voidReason: linkedPayment?.voidReason || null,
        creditAmount: linkedPayment?.creditAmount ?? proof.creditSaved ?? 0,
        flags: proof.flags || [],
        allocations: linkedPayment?.allocations || proof.allocations || [],
      });
    }

    for (const pay of overview?.payments || []) {
      if (pay.proofId && proofIdsLinked.has(pay.id)) continue;
      rows.push({
        id: `pay-${pay.id}`,
        kind: 'direct_payment',
        status: pay.status === 'voided' ? 'voided' : 'approved',
        amount: pay.amount,
        submittedAmount: pay.submittedAmount ?? pay.amount,
        approvedAmount: pay.approvedAmount ?? pay.amount,
        isCorrected: Boolean(pay.isCorrected),
        method: pay.method,
        referenceNo: pay.referenceNo,
        receiptNumber: pay.receiptNumber || null,
        dateLabel: pay.paidDate || pay.paidAt,
        sortKey: pay.paidAt,
        invoiceNumber:
          pay.allocations && pay.allocations.length > 0
            ? pay.allocations.map((a) => a.invoiceNumber).filter(Boolean).join(', ')
            : pay.invoiceNumber || 'Advance credit',
        notes: pay.notes || null,
        voidReason: pay.voidReason || null,
        creditAmount: pay.creditAmount || 0,
        allocations: pay.allocations || [],
      });
    }

    rows.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
    return rows;
  }, [overview?.paymentProofs, overview?.payments]);

  const filteredHistoryEntries = useMemo(
    () =>
      historyFilter === 'all'
        ? historyEntries
        : historyEntries.filter((entry) => entry.status === historyFilter),
    [historyEntries, historyFilter]
  );

  const profileMissingFields = useMemo(
    () => getProfileMissingFields(session?.user, session?.tenant),
    [session?.user, session?.tenant]
  );

  const accountStatusLabel = useMemo(() => {
    if (activeLease) return 'Active';
    if (overview?.leases.some((l) => l.status === 'ended')) return 'Moved out';
    return 'Registered';
  }, [activeLease, overview?.leases]);

  const userInitials = useMemo(() => {
    const parts = (session?.user.fullName || 'U').trim().split(/\s+/);
    return parts
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('');
  }, [session?.user.fullName]);

  const availableRoomsList = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    return rooms.filter((r) => {
      if (r.status !== 'operational' || (r.bedsFree ?? 0) <= 0) return false;
      if (!q) return true;
      return `${r.roomNumber} ${r.title} ${r.buildingName || ''} ${r.address}`.toLowerCase().includes(q);
    });
  }, [rooms, roomSearch]);

  const savedRoomsList = useMemo(
    () => rooms.filter((r) => savedRoomIds.includes(r.id)),
    [rooms, savedRoomIds]
  );

  const paginatedBills = useMemo(() => {
    const all = overview?.invoices || [];
    const start = (billsPage - 1) * 10;
    return all.slice(start, start + 10);
  }, [overview?.invoices, billsPage]);

  const paginatedHistory = useMemo(() => {
    const start = (historyPage - 1) * 10;
    return filteredHistoryEntries.slice(start, start + 10);
  }, [filteredHistoryEntries, historyPage]);

  function openConfirm(opts: {
    title: string;
    message: string;
    confirmLabel: string;
    tone?: 'primary' | 'danger';
    action: () => Promise<void>;
  }) {
    setConfirmState({
      open: true,
      title: opts.title,
      message: opts.message,
      confirmLabel: opts.confirmLabel,
      tone: opts.tone || 'primary',
      action: opts.action,
    });
  }

  async function runConfirmedAction() {
    if (!confirmState.action) return;
    setConfirmSaving(true);
    try {
      await confirmState.action();
      setConfirmState((prev) => ({ ...prev, open: false, action: null }));
    } catch (err) {
      setPortalError((err as Error).message);
      setConfirmState((prev) => ({ ...prev, open: false, action: null }));
    } finally {
      setConfirmSaving(false);
    }
  }

  function openPaymentPage(bill?: Invoice) {
    setPortalError(null);
    setPortalNotice(null);
    if (bill) {
      setProofBillId(bill.id);
      setProofAmount(String(bill.balance));
    } else if (nextDueBill) {
      setProofBillId(nextDueBill.id);
      setProofAmount(String(nextDueBill.balance));
    } else if (unpaidBills.length === 0) {
      setProofBillId('advance');
      setProofAmount(activeLease ? String(activeLease.monthlyRent) : '');
    } else {
      setProofBillId('auto');
      setProofAmount(openBalance > 0 ? String(openBalance) : '');
    }
    setProofPaidDate(todayPH());
    setTab('payment');
  }

  function handleSelectPaymentBill(nextBillId: string) {
    setProofBillId(nextBillId);
    if (nextBillId === 'advance') {
      setProofAmount((prev) => prev || (activeLease ? String(activeLease.monthlyRent) : ''));
      return;
    }
    if (nextBillId === 'auto') {
      setProofAmount(openBalance > 0 ? String(openBalance) : '');
      return;
    }
    const found = unpaidBills.find((b) => b.id === nextBillId);
    if (found) {
      setProofAmount(String(found.balance));
    }
  }

  async function handleCopyAccountNumber(value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedAccountNo(true);
      setTimeout(() => setCopiedAccountNo(false), 2000);
    } catch {
      setPortalError('Could not copy automatically. Please highlight and copy the account number.');
    }
  }

  async function handleProofFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    setPortalError(null);
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setPortalError('Upload a PNG or JPG screenshot under 5 MB.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPortalError('Screenshot image must be 5 MB or smaller.');
      return;
    }
    setProofUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected image.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ url: string; ocr?: OcrScanResult | null }>(
        '/api/tenant/uploads/payment-proof',
        {
          method: 'POST',
          token: session.token,
          body: { fileName: file.name, dataUrl },
        }
      );
      setProofFileUrl(res.url);
      setProofFileName(file.name);
      const scanned = res.ocr || null;
      setProofOcr(scanned);
      if (scanned) {
        if (scanned.ocrAmount !== null && scanned.ocrAmount > 0) {
          setProofAmount(String(scanned.ocrAmount));
        }
        if (scanned.ocrReference) {
          setProofRef(scanned.ocrReference);
        }
        if (scanned.ocrDate && scanned.ocrDate <= todayPH()) {
          setProofPaidDate(scanned.ocrDate);
        }
      }
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setProofUploading(false);
    }
  }

  async function handleSubmitPaymentProof(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    const numericAmount = Math.round(Number(proofAmount) * 100) / 100;
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setPortalError('Enter a payment amount greater than zero.');
      return;
    }
    if (!proofRef.trim()) {
      setPortalError('Enter the transaction reference number.');
      return;
    }
    if (!proofFileUrl) {
      setPortalError('Upload a screenshot of your payment receipt (PNG or JPG).');
      return;
    }
    setPortalError(null);
    setPortalNotice(null);
    setProofSubmitting(true);
    try {
      const resolvedInvoiceId =
        proofBillId === 'advance' || unpaidBills.length === 0
          ? 'advance'
          : selectedProofBill
          ? selectedProofBill.id
          : 'auto';
      await apiRequest('/api/tenant/payment-proofs', {
        method: 'POST',
        token: session.token,
        body: {
          invoiceId: resolvedInvoiceId,
          amount: numericAmount,
          method: activePaymentGuide?.code || proofMethod,
          referenceNo: proofRef.trim(),
          paidDate: proofPaidDate || todayPH(),
          proofImageUrl: proofFileUrl,
          notes: proofNotes.trim() || null,
        },
      });
      setProofRef('');
      setProofNotes('');
      setProofFileUrl(null);
      setProofFileName('');
      setProofOcr(null);
      setProofPaidDate(todayPH());
      setPortalNotice(
        'Payment report submitted. Your balance and advance credit will update as soon as management verifies it.'
      );
      setHistoryFilter('all');
      setHistoryPage(1);
      setTab('history');
      await loadTenantOverview(session);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setProofSubmitting(false);
    }
  }

  async function handleStartApplyForRoom(room: Room) {
    if (!session) return;
    setPortalError(null);
    if (activeLease) {
      setPortalError('You already have an active room stay.');
      return;
    }
    if (pendingApplication) {
      setPortalError('Cancel your pending application before submitting another one.');
      return;
    }
    if (profileMissingFields.length > 0) {
      setRoomPickerOpen(false);
      setTab('profile');
      setPortalError(
        `Complete your profile before applying: ${profileMissingFields.join(', ')}.`
      );
      return;
    }
    setRoomPickerOpen(false);
    setApplyModalRoom(room);
    setApplyMoveInDate(todayPH());
    setApplyNotes('');
  }

  async function handleConfirmApply(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !applyModalRoom) return;
    setPortalError(null);
    setPortalNotice(null);
    setApplySaving(true);
    try {
      await apiRequest('/api/applications', {
        method: 'POST',
        token: session.token,
        body: {
          propertyId: applyModalRoom.dormitelleId || undefined,
          roomId: applyModalRoom.id,
          preferredMoveInDate: applyMoveInDate || todayPH(),
          notes: applyNotes.trim() || null,
        },
      });
      setApplyModalRoom(null);
      setPortalNotice('Application submitted.');
      await loadTenantOverview(session);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setApplySaving(false);
    }
  }

  async function handleAvatarFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    setPortalError(null);
    setPortalNotice(null);
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setPortalError('Upload a JPG or PNG photo under 2 MB.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setPortalError('Upload a JPG or PNG photo under 2 MB.');
      return;
    }
    setAvatarUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected image.'));
        reader.readAsDataURL(file);
      });
      const uploaded = await apiRequest<{ url: string }>('/api/tenant/uploads/avatar', {
        method: 'POST',
        token: session.token,
        body: { fileName: file.name, dataUrl },
      });
      const saved = await apiRequest<{ profile: AuthSession['user'] }>('/api/tenant/avatar', {
        method: 'PATCH',
        token: session.token,
        body: { avatarUrl: uploaded.url },
      });
      onSessionChange({ ...session, user: saved.profile });
      setPortalNotice('Photo updated.');
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setAvatarUploading(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setPortalError(null);
    setPortalNotice(null);

    if (!FULL_NAME_REGEX.test(profileName.trim())) {
      setPortalError('Full name may only contain letters, spaces, periods, hyphens, and apostrophes.');
      return;
    }
    if (!PH_MOBILE_REGEX.test(profilePhone.trim())) {
      setPortalError('Mobile number must be 11 digits starting with 09.');
      return;
    }
    if (!birthdate || birthdate >= todayPH()) {
      setPortalError('Birthdate must be a past date.');
      return;
    }
    if (homeAddress.trim().length < 5) {
      setPortalError('Enter your barangay, city or municipality, and province.');
      return;
    }
    if (
      emergencyName.trim().toLowerCase() === profileName.trim().toLowerCase() ||
      emergencyName.trim().length < 2
    ) {
      setPortalError('Emergency contact name cannot be your own name.');
      return;
    }
    if (emergencyRelationship.trim().length < 2) {
      setPortalError('Enter your emergency contact relationship.');
      return;
    }
    if (!PH_MOBILE_REGEX.test(emergencyPhone.trim())) {
      setPortalError('Emergency contact number must be 11 digits starting with 09.');
      return;
    }
    if (emergencyPhone.trim() === profilePhone.trim()) {
      setPortalError('Emergency contact number must be different from your own mobile number.');
      return;
    }
    if (isMinorProfile) {
      if (guardianName.trim().length < 2) {
        setPortalError('Parent or guardian name is required for applicants under 18.');
        return;
      }
      if (!PH_MOBILE_REGEX.test(guardianMobile.trim())) {
        setPortalError('Parent or guardian mobile number must be 11 digits starting with 09.');
        return;
      }
    }

    setProfileSaving(true);
    try {
      const res = await apiRequest<{ profile: AuthSession['user']; tenant: AuthSession['tenant'] }>(
        '/api/tenant/profile',
        {
          method: 'PUT',
          token: session.token,
          body: {
            fullName: profileName.trim(),
            phone: profilePhone.trim(),
            birthdate,
            address: homeAddress.trim(),
            schoolOrWorkplace: schoolOrWorkplace.trim(),
            emergencyContactName: emergencyName.trim(),
            emergencyRelationship: emergencyRelationship.trim(),
            emergencyContactPhone: emergencyPhone.trim(),
            guardianName: isMinorProfile ? guardianName.trim() : guardianName.trim() || null,
            guardianMobile: isMinorProfile ? guardianMobile.trim() : guardianMobile.trim() || null,
          },
        }
      );
      const updatedSession: AuthSession = { ...session, user: res.profile, tenant: res.tenant };
      onSessionChange(updatedSession);
      setPortalNotice('Profile saved.');
      await loadTenantOverview(updatedSession);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleSaveEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setPortalError(null);
    setPortalNotice(null);
    setEmailSaving(true);
    try {
      const res = await apiRequest<{ profile: AuthSession['user']; token: string }>(
        '/api/tenant/email',
        {
          method: 'PATCH',
          token: session.token,
          body: {
            email: newEmail.trim(),
            currentPassword: emailPassword,
          },
        }
      );
      onSessionChange({
        ...session,
        user: res.profile,
        token: res.token || session.token,
      });
      setEmailPassword('');
      setPortalNotice('Email address updated.');
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setEmailSaving(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setPortalError(null);
    setPortalNotice(null);
    if (!changePwStrength.valid) {
      setPortalError('Password must be 8+ characters with uppercase, lowercase, number, and symbol.');
      return;
    }
    if (newPw !== confirmNewPw) {
      setPortalError('New passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean; token?: string }>('/api/auth/change-password', {
        method: 'POST',
        token: session.token,
        body: { currentPassword: currPw, newPassword: newPw },
      });
      onSessionChange({
        ...session,
        hasPassword: true,
        token: res.token || session.token,
      });
      setCurrPw('');
      setNewPw('');
      setConfirmNewPw('');
      setPortalNotice('Password changed.');
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setPwBusy(false);
    }
  }

  async function handleTicketFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    setPortalError(null);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setPortalError('Upload a PNG, JPG, or WebP photo.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPortalError('Repair photo must be 5 MB or smaller.');
      return;
    }
    setTicketUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected photo.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ url: string }>('/api/tenant/uploads/repair-image', {
        method: 'POST',
        token: session.token,
        body: { fileName: file.name, dataUrl },
      });
      setTicketPhotoUrl(res.url);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setTicketUploading(false);
    }
  }

  async function handleSaveTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !activeLease) {
      setPortalError('You need an active room stay before adding a maintenance request.');
      return;
    }
    setPortalError(null);
    setPortalNotice(null);
    setTicketSaving(true);
    try {
      if (editingTicketId) {
        await apiRequest(`/api/tenant/tickets/${editingTicketId}`, {
          method: 'PATCH',
          token: session.token,
          body: {
            title: ticketTitle.trim(),
            description: ticketDescription.trim(),
            category: ticketCategory,
            priority: ticketPriority,
            photoUrl: ticketPhotoUrl,
          },
        });
        setPortalNotice('Maintenance request updated.');
      } else {
        await apiRequest('/api/tenant/tickets', {
          method: 'POST',
          token: session.token,
          body: {
            roomId: activeLease.roomId,
            title: ticketTitle.trim(),
            description: ticketDescription.trim(),
            category: ticketCategory,
            priority: ticketPriority,
            photoUrl: ticketPhotoUrl,
          },
        });
        setPortalNotice('Maintenance request added.');
      }
      setTicketModalOpen(false);
      setEditingTicketId(null);
      setTicketTitle('');
      setTicketDescription('');
      setTicketPhotoUrl(null);
      await loadTenantOverview(session);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setTicketSaving(false);
    }
  }

  async function handleSubmitMoveOutRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !activeLease) return;
    setPortalError(null);
    setPortalNotice(null);
    setMoveOutBusy(true);
    try {
      await apiRequest('/api/tenant/move-out-requests', {
        method: 'POST',
        token: session.token,
        body: {
          leaseId: activeLease.id,
          plannedMoveOutDate: moveOutDate,
          reason: moveOutReason.trim(),
        },
      });
      setMoveOutModalOpen(false);
      setMoveOutReason('');
      setPortalNotice('Move-out request sent.');
      await loadTenantOverview(session);
    } catch (err) {
      setPortalError((err as Error).message);
    } finally {
      setMoveOutBusy(false);
    }
  }

  async function markNotificationsRead() {
    if (!session) return;
    try {
      await apiRequest('/api/tenant/notifications/read-all', {
        method: 'POST',
        token: session.token,
      });
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              notifications: (prev.notifications || []).map((n) => ({ ...n, isRead: true })),
            }
          : prev
      );
    } catch {
      // ignore transient read sync error
    }
  }

  if (!session) {
    const requestedRoom = rooms.find((r) => r.id === initialQuery.roomId) || null;
    return (
      <div className="flex min-h-screen flex-col bg-[#FBF8F3] text-[#3B2A22]">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 pt-6 sm:px-6">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#8A6249]" />
            Back to listings
          </button>
        </div>

        <main className="flex flex-1 items-center justify-center px-4 py-8">
          <RenterAuthModal
            open={true}
            variant="page"
            initialMode={initialQuery.mode}
            resetToken={initialResetToken}
            requestedRoom={requestedRoom}
            onResetComplete={onClearResetToken}
            onAuthenticated={(nextSession) => {
              onSessionChange(nextSession);
              if (!window.location.pathname.startsWith('/portal')) {
                onNavigate('/portal');
              }
            }}
          />
        </main>
      </div>
    );
  }

  const pendingMoveOut = overview?.moveOutRequests.find(
    (m) => activeLease && m.leaseId === activeLease.id && m.status === 'pending'
  );
  const openTicketsCount = (overview?.tickets || []).filter(
    (t) => t.status === 'open' || t.status === 'in_progress'
  ).length;
  const catLabels: Record<AnnouncementCategory, string> = {
    general: 'General',
    billing: 'Billing',
    maintenance: 'Maintenance',
    rules: 'House rules',
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#FBF8F3] pb-16 text-[#3B2A22] md:flex-row md:pb-0">
      {/* Mobile Header */}
      <header className="sticky top-0 z-30 border-b border-[#EBE1D4] bg-[#FBF8F3]/95 backdrop-blur-md md:hidden">
        <div className="flex h-[68px] items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen((v) => !v)}
              aria-label="Open menu"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22]"
            >
              {mobileDrawerOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="shrink-0"
            >
              <BrandMark variant="horizontal" />
            </a>
          </div>
          <button
            type="button"
            onClick={() => openPaymentPage()}
            className="min-h-[36px] rounded-[10px] bg-[#D49A5A] px-3 py-1.5 text-[13px] font-semibold text-[#3B2A22]"
          >
            {unpaidBills.length > 0 ? 'Pay now' : 'Advance'}
          </button>
        </div>

        {/* Mobile Dropdown Drawer */}
        {mobileDrawerOpen && (
          <div className="border-t border-[#EBE1D4] bg-[#F3EADF] px-4 py-3">
            <div className="space-y-1">
              {USER_MENU_ITEMS.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'payment') {
                        openPaymentPage();
                      } else {
                        setTab(item.id);
                      }
                      setMobileDrawerOpen(false);
                    }}
                    className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-[99px] px-4 text-[14px] transition-colors ${
                      active
                        ? 'border border-[#EBE1D4] bg-white font-semibold text-[#3B2A22]'
                        : 'font-medium text-[#3B2A22]/85 hover:bg-white/60'
                    }`}
                  >
                    <item.icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#3B2A22]' : 'text-[#8A6249]'}`} />
                    {item.label}
                  </button>
                );
              })}
              <div className="my-2 border-t border-[#EBE1D4] pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    onNavigate('/#rooms');
                  }}
                  className="flex min-h-[42px] w-full items-center gap-2.5 rounded-[99px] px-4 text-[14px] font-medium text-[#3B2A22]/85 hover:bg-white/60"
                >
                  <Building2 className="h-4 w-4 shrink-0 text-[#8A6249]" />
                  Browse rooms
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Desktop Sidebar (Latte #F3EADF, active item as White pill) */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col justify-between border-r border-[#EBE1D4] bg-[#F3EADF] p-5 md:flex">
        <div className="space-y-6">
          <div className="space-y-2 border-b border-[#EBE1D4] pb-4">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="inline-block"
            >
              <BrandMark variant="horizontal" />
            </a>
            <div className="px-1">
              <div className="truncate text-[14px] font-semibold text-[#3B2A22]">
                {session.user.fullName}
              </div>
              <div className="text-[12px] text-[#8A6249]">
                {activeLease ? `Room ${activeLease.roomNumber}` : accountStatusLabel}
              </div>
            </div>
          </div>

          <nav aria-label="User navigation" className="space-y-1">
            {USER_MENU_ITEMS.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'payment') {
                      openPaymentPage();
                    } else {
                      setTab(item.id);
                    }
                  }}
                  className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-[99px] px-4 py-2 text-[14px] transition-colors ${
                    active
                      ? 'border border-[#EBE1D4] bg-white font-semibold text-[#3B2A22]'
                      : 'font-medium text-[#3B2A22]/85 hover:bg-white/60 hover:text-[#3B2A22]'
                  }`}
                >
                  <item.icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#3B2A22]' : 'text-[#8A6249]'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 border-t border-[#EBE1D4] pt-4">
          <button
            type="button"
            onClick={() => onNavigate('/#rooms')}
            className="flex min-h-[40px] w-full items-center gap-2.5 rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-3.5 py-2 text-[13px] font-medium text-[#3B2A22] hover:bg-white"
          >
            <Building2 className="h-4 w-4 shrink-0 text-[#8A6249]" />
            <span>Browse rooms</span>
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="flex min-h-[40px] w-full items-center gap-2.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[13px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
          >
            <LogOut className="h-4 w-4 text-[#8A6249]" />
            <span>Log out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-6">
          {portalNotice && (
            <div className="flex items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-[#E3EAD3] px-4 py-3 text-[14px] font-medium text-[#3B2A22]">
              <span>{portalNotice}</span>
              <button
                type="button"
                onClick={() => setPortalNotice(null)}
                className="text-[13px] font-semibold underline hover:no-underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {portalError && (
            <div className="flex items-center justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-[#F3D6CC] px-4 py-3 text-[14px] font-medium text-[#3B2A22]">
              <span>{portalError}</span>
              <button
                type="button"
                onClick={() => setPortalError(null)}
                className="text-[13px] font-semibold underline hover:no-underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* 1. DASHBOARD */}
          {tab === 'dashboard' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    Dashboard
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Your rent schedule, lease summary, notices, and saved rooms.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('history')}
                  className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  <History className="h-4 w-4 text-[#8A6249]" />
                  Payment history
                </button>
              </div>

              {(() => {
                const unreadNotifs = (overview?.notifications || []).filter((n) => !n.isRead);
                if (unreadNotifs.length === 0) return null;
                return (
                  <div className="space-y-2 rounded-[16px] border border-[#EBE1D4] bg-[#E3EAD3]/70 p-4 text-[14px] text-[#3B2A22]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Payment update{unreadNotifs.length > 1 ? `s (${unreadNotifs.length})` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => void markNotificationsRead()}
                        className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1 text-[13px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
                      >
                        Mark as read
                      </button>
                    </div>
                    <div className="space-y-1">
                      {unreadNotifs.slice(0, 3).map((n) => (
                        <div key={n.id} className="text-[13px] leading-relaxed text-[#3B2A22]">
                          <span className="font-semibold">{n.title}:</span> {n.body}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {profileMissingFields.length > 0 && (
                <div className="flex flex-col justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-[#F6E3C2]/80 p-4 text-[14px] text-[#3B2A22] sm:flex-row sm:items-center">
                  <div>
                    <div className="font-semibold">Complete your profile to apply for a room</div>
                    <p className="mt-0.5 text-[13px] text-[#3B2A22]/85">
                      Missing: {profileMissingFields.join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('profile')}
                    className="shrink-0 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#2C1F19]"
                  >
                    Edit profile
                  </button>
                </div>
              )}

              {/* RENT BANNER AT THE TOP */}
              <section className="rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF] p-6 sm:p-7">
                <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-[#8A6249]">Rent &amp; balance banner</span>
                      <StatusBadge
                        label={unpaidBills.length > 0 ? `${unpaidBills.length} unpaid` : 'All settled'}
                        tone={unpaidBills.length > 0 ? 'waiting' : 'success'}
                      />
                    </div>
                    <div className="flex flex-wrap items-baseline gap-3">
                      <span className="font-mono text-[32px] font-medium tabular-nums leading-none text-[#3B2A22] sm:text-[36px]">
                        {formatPeso(openBalance)}
                      </span>
                      <span className="text-[14px] text-[#3B2A22]/80">
                        {nextDueBill
                          ? `Next due ${formatDatePH(nextDueBill.dueDate)} (${nextDueBill.invoiceNumber})`
                          : `Monthly due day: Day ${overview?.settings?.dueDay ?? 5}`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 pt-1 text-[13px] text-[#3B2A22]">
                      <span>
                        Advance credit:{' '}
                        <span className="font-mono font-medium tabular-nums">{formatPeso(creditBalance)}</span>
                      </span>
                      <span>
                        Last payment:{' '}
                        <span className="font-mono font-medium tabular-nums">
                          {lastApprovedPayment
                            ? `${formatPeso(lastApprovedPayment.amount)} (${formatDatePH(
                                lastApprovedPayment.paidDate || lastApprovedPayment.paidAt
                              )})`
                            : pendingProofsCount > 0
                            ? `${pendingProofsCount} pending review`
                            : 'None yet'}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => openPaymentPage()}
                      className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-[10px] bg-[#D49A5A] px-5 py-2.5 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B]"
                    >
                      <CreditCard className="h-4 w-4" />
                      {unpaidBills.length > 0 ? 'Pay now' : 'Pay in advance'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('bills')}
                      className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2.5 text-[14px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
                    >
                      View bills
                    </button>
                  </div>
                </div>
              </section>

              {/* LEASE, ANNOUNCEMENTS, AND SAVED ROOMS CARDS */}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                {/* Lease Card */}
                <section className="flex flex-col justify-between rounded-[16px] border border-[#EBE1D4] bg-white p-6">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-display text-[22px] font-semibold text-[#3B2A22]">Lease</h2>
                      <StatusBadge
                        label={activeLease ? 'Active' : pendingApplication ? 'Pending' : accountStatusLabel}
                        tone={activeLease ? 'success' : pendingApplication ? 'waiting' : 'neutral'}
                      />
                    </div>

                    {activeLease ? (
                      <div className="mt-4 space-y-3">
                        <div>
                          <div className="font-mono text-[13px] font-medium text-[#8A6249]">
                            Room {activeLease.roomNumber}
                          </div>
                          <div className="mt-0.5 font-display text-[18px] font-semibold text-[#3B2A22]">
                            {activeLease.roomTitle}
                          </div>
                        </div>
                        <dl className="divide-y divide-[#EBE1D4] border-y border-[#EBE1D4] text-[14px]">
                          <div className="flex items-center justify-between py-2">
                            <dt className="text-[#3B2A22]/75">Monthly rate</dt>
                            <dd className="font-mono font-medium tabular-nums text-[#3B2A22]">
                              {formatPeso(activeLease.monthlyRent)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between py-2">
                            <dt className="text-[#3B2A22]/75">Move-in date</dt>
                            <dd className="font-mono tabular-nums text-[#3B2A22]">
                              {formatDatePH(activeLease.startDate)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between py-2">
                            <dt className="text-[#3B2A22]/75">Open repairs</dt>
                            <dd className="font-mono tabular-nums text-[#3B2A22]">{openTicketsCount}</dd>
                          </div>
                        </dl>
                      </div>
                    ) : pendingApplication ? (
                      <div className="mt-4 space-y-2 text-[14px] text-[#3B2A22]">
                        <p>
                          Pending application for{' '}
                          <span className="font-semibold">
                            Room {pendingApplication.roomNumber} · {pendingApplication.roomTitle}
                          </span>
                          .
                        </p>
                        <p className="text-[13px] text-[#3B2A22]/75">
                          Submitted {formatDatePH(pendingApplication.createdAt)}. Management will confirm your move-in date shortly.
                        </p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2 text-[14px] text-[#3B2A22]/80">
                        <p>No active room lease assigned yet.</p>
                        <p className="text-[13px]">
                          Browse available rooms or submit an application to start your stay.
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-5 border-t border-[#EBE1D4] pt-4">
                    <button
                      type="button"
                      onClick={() => setTab(activeLease ? 'room' : 'applications')}
                      className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                    >
                      {activeLease ? 'Open room details' : 'Go to my application'}
                      <ArrowRight className="h-3.5 w-3.5 text-[#8A6249]" />
                    </button>
                  </div>
                </section>

                {/* Announcements Card */}
                <section className="flex flex-col justify-between rounded-[16px] border border-[#EBE1D4] bg-white p-6">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-[22px] font-semibold text-[#3B2A22]">Announcements</h2>
                      <button
                        type="button"
                        onClick={() => setTab('announcements')}
                        className="text-[13px] font-medium text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                      >
                        View all
                      </button>
                    </div>

                    {!overview || overview.announcements.length === 0 ? (
                      <p className="mt-4 text-[14px] text-[#3B2A22]/75">
                        No announcements posted yet.
                      </p>
                    ) : (
                      <div className="mt-4 divide-y divide-[#EBE1D4]">
                        {overview.announcements.slice(0, 3).map((notice) => (
                          <div key={notice.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex rounded-[99px] bg-[#EADCCB] px-2.5 py-0.5 text-[11px] font-medium text-[#3B2A22]">
                                {catLabels[notice.category]}
                              </span>
                              <span className="font-mono text-[12px] tabular-nums text-[#3B2A22]/70">
                                {formatDatePH(notice.createdAt)}
                              </span>
                            </div>
                            <div className="text-[14px] font-semibold text-[#3B2A22]">{notice.title}</div>
                            <p className="line-clamp-2 text-[13px] text-[#3B2A22]/75">{notice.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 border-t border-[#EBE1D4] pt-4">
                    <button
                      type="button"
                      onClick={() => setTab('announcements')}
                      className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                    >
                      All announcements
                      <ArrowRight className="h-3.5 w-3.5 text-[#8A6249]" />
                    </button>
                  </div>
                </section>

                {/* Saved Rooms Card */}
                <section className="flex flex-col justify-between rounded-[16px] border border-[#EBE1D4] bg-white p-6">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-[22px] font-semibold text-[#3B2A22]">Saved Rooms</h2>
                      <span className="inline-flex rounded-[99px] bg-[#EADCCB] px-2.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#3B2A22]">
                        {savedRoomsList.length}
                      </span>
                    </div>

                    {savedRoomsList.length === 0 ? (
                      <div className="mt-4 space-y-2 text-[14px] text-[#3B2A22]/80">
                        <p>You have not saved any rooms yet.</p>
                        <p className="text-[13px]">
                          Save rooms while browsing listings to compare rates and apply anytime.
                        </p>
                      </div>
                    ) : (
                      <div className="mt-4 divide-y divide-[#EBE1D4]">
                        {savedRoomsList.slice(0, 3).map((room) => {
                          const badge = getRoomStatusBadge(room.status, room.bedsFree ?? 0);
                          return (
                            <div key={room.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="truncate text-[14px] font-semibold text-[#3B2A22]">
                                    Room {room.roomNumber} · {room.title}
                                  </span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-[13px] font-medium text-[#3B2A22]">
                                    {formatPeso(room.monthlyRate)}
                                  </span>
                                  <StatusBadge label={badge.label} tone={badge.tone} />
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {!activeLease && !pendingApplication && room.status === 'operational' && (room.bedsFree ?? 0) > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => void handleStartApplyForRoom(room)}
                                    className="rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                  >
                                    Apply
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => toggleSavedRoom(room.id)}
                                  aria-label={`Remove Room ${room.roomNumber} from saved rooms`}
                                  className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 border-t border-[#EBE1D4] pt-4">
                    <button
                      type="button"
                      onClick={() => setRoomPickerOpen(true)}
                      className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#2C1F19]"
                    >
                      <Building2 className="h-3.5 w-3.5" />
                      Browse available rooms
                    </button>
                  </div>
                </section>
              </div>

              {/* Recent Bills Table Card (no row tinting, thin dividers, 99px status tags) */}
              <section className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex items-center justify-between border-b border-[#EBE1D4] px-6 py-4">
                  <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">Recent bills</h2>
                  <button
                    type="button"
                    onClick={() => setTab('bills')}
                    className="text-[13px] font-medium text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                  >
                    Open all bills
                  </button>
                </div>
                {loadingOverview && !overview ? (
                  <div className="p-6 text-[14px] text-[#3B2A22]/75">Loading...</div>
                ) : !overview || overview.invoices.length === 0 ? (
                  <div className="p-6 text-[14px] text-[#3B2A22]/75">No bills issued yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[14px]">
                      <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-medium text-[#8A6249]">
                        <tr>
                          <th className="px-6 py-3">Bill</th>
                          <th className="px-6 py-3">Due date</th>
                          <th className="px-6 py-3 text-right">Amount</th>
                          <th className="px-6 py-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EBE1D4] bg-white">
                        {overview.invoices.slice(0, 4).map((bill) => {
                          const badge = getBillStatusBadge(bill.paymentStatus);
                          return (
                            <tr key={bill.id}>
                              <td className="px-6 py-3.5 font-mono font-medium text-[#3B2A22]">
                                {bill.invoiceNumber}
                              </td>
                              <td className="px-6 py-3.5 font-mono text-[13px] tabular-nums text-[#3B2A22]/80">
                                {formatDatePH(bill.dueDate)}
                              </td>
                              <td className="px-6 py-3.5 text-right font-mono font-medium tabular-nums text-[#3B2A22]">
                                {formatPeso(bill.balance > 0 ? bill.balance : bill.amountDue)}
                              </td>
                              <td className="px-6 py-3.5">
                                <StatusBadge label={badge.label} tone={badge.tone} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 2. MY APPLICATION */}
          {tab === 'applications' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    My application
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Track your room application status or apply for an available room.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRoomPickerOpen(true)}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] bg-[#D49A5A] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B]"
                >
                  <Building2 className="h-4 w-4" />
                  View rooms
                </button>
              </div>

              {profileMissingFields.length > 0 && !activeLease && (
                <div className="flex flex-col justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-[#F6E3C2]/80 p-4 text-[14px] text-[#3B2A22] sm:flex-row sm:items-center">
                  <div>
                    <div className="font-semibold">Complete your profile before applying</div>
                    <p className="mt-0.5 text-[13px] text-[#3B2A22]/85">
                      Missing: {profileMissingFields.join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('profile')}
                    className="shrink-0 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#2C1F19]"
                  >
                    Complete profile
                  </button>
                </div>
              )}

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="border-b border-[#EBE1D4] px-6 py-4">
                  <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">Submitted applications</h2>
                </div>
                {!overview || overview.applications.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[#3B2A22]/75">
                    No room applications submitted yet. Click &quot;View rooms&quot; to apply.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EBE1D4]">
                    {overview.applications.map((app) => {
                      const badge = getApplicationStatusBadge(app.status);
                      return (
                        <div key={app.id} className="flex flex-col justify-between gap-4 p-6 sm:flex-row sm:items-center">
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="font-display text-[18px] font-semibold text-[#3B2A22]">
                                Room {app.roomNumber} · {app.roomTitle}
                              </span>
                              <StatusBadge label={badge.label} tone={badge.tone} />
                            </div>
                            <div className="font-mono text-[13px] text-[#3B2A22]/80 tabular-nums">
                              Submitted {formatDatePH(app.createdAt)}
                              {app.preferredMoveInDate
                                ? ` · Move-in ${formatDatePH(app.preferredMoveInDate)}`
                                : ''}
                              {app.monthlyRate ? ` · ${formatPeso(app.monthlyRate)}` : ''}
                            </div>
                            {app.notes && (
                              <p className="text-[13px] text-[#3B2A22]/80">Notes: {app.notes}</p>
                            )}
                            {app.reason && (
                              <p className="rounded-[10px] border border-[#EBE1D4] bg-[#F3D6CC] px-3 py-1.5 text-[13px] text-[#3B2A22]">
                                Reason: {app.reason}
                              </p>
                            )}
                          </div>

                          {app.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() =>
                                openConfirm({
                                  title: 'Cancel application',
                                  message: `Cancel your pending application for Room ${app.roomNumber || ''}?`,
                                  confirmLabel: 'Cancel application',
                                  tone: 'danger',
                                  action: async () => {
                                    await apiRequest(`/api/applications/${app.id}/cancel`, {
                                      method: 'POST',
                                      token: session.token,
                                    });
                                    setPortalNotice('Application cancelled.');
                                    await loadTenantOverview(session);
                                  },
                                })
                              }
                              className="min-h-[40px] shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3D6CC]"
                            >
                              Cancel application
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 3. MY ROOM */}
          {tab === 'room' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    My room
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Your assigned room, monthly rate, and house rules.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!activeLease) {
                      setPortalError('You need an active room stay before reporting a problem.');
                      return;
                    }
                    setEditingTicketId(null);
                    setTicketTitle('');
                    setTicketDescription('');
                    setTicketPhotoUrl(null);
                    setTicketModalOpen(true);
                  }}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19]"
                >
                  <Wrench className="h-4 w-4" />
                  Report a problem
                </button>
              </div>

              {!latestLease ? (
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-8 text-center">
                  <p className="text-[15px] text-[#3B2A22]/80">
                    You do not have an assigned room stay yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('applications')}
                    className="mt-4 inline-flex min-h-[40px] items-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19]"
                  >
                    Go to my application
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <div className="space-y-6 lg:col-span-7">
                    <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-6">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-mono text-[13px] font-medium text-[#8A6249]">
                            Room {latestLease.roomNumber}
                          </div>
                          <h2 className="mt-1 font-display text-[22px] font-semibold text-[#3B2A22]">
                            {latestLease.roomTitle}
                          </h2>
                        </div>
                        <StatusBadge
                          label={latestLease.status === 'active' ? 'Active' : 'Moved out'}
                          tone={latestLease.status === 'active' ? 'success' : 'neutral'}
                        />
                      </div>

                      <div className="mt-5 grid grid-cols-2 gap-4 rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF] p-4 sm:grid-cols-3">
                        <div>
                          <div className="text-[12px] text-[#8A6249]">Move-in date</div>
                          <div className="mt-0.5 font-mono text-[15px] font-medium tabular-nums text-[#3B2A22]">
                            {formatDatePH(latestLease.startDate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[12px] text-[#8A6249]">Monthly rate</div>
                          <div className="mt-0.5 font-mono text-[15px] font-medium tabular-nums text-[#3B2A22]">
                            {formatPeso(latestLease.monthlyRent)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[12px] text-[#8A6249]">Deposit</div>
                          <div className="mt-0.5 font-mono text-[15px] font-medium tabular-nums text-[#3B2A22]">
                            {formatPeso(latestLease.securityDeposit)}
                          </div>
                        </div>
                      </div>

                      {activeRoom?.utilities && activeRoom.utilities.length > 0 && (
                        <div className="mt-5">
                          <div className="mb-2 text-[13px] font-semibold text-[#3B2A22]">Room inclusions</div>
                          <div className="divide-y divide-[#EBE1D4] rounded-[12px] border border-[#EBE1D4]">
                            {activeRoom.utilities.map((u) => (
                              <div
                                key={u.utilityId}
                                className="flex items-center justify-between px-4 py-2.5 text-[13px]"
                              >
                                <span className="font-medium text-[#3B2A22]">{u.utilityName}</span>
                                <span className="font-mono text-[#3B2A22]/80">
                                  {u.isIncluded ? 'Included' : `+${formatPeso(u.extraFee)} / mo`}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeLease && (
                        <div className="mt-5 border-t border-[#EBE1D4] pt-5">
                          {pendingMoveOut ? (
                            <div className="flex flex-col justify-between gap-3 rounded-[12px] border border-[#EBE1D4] bg-[#F6E3C2]/80 p-4 text-[13px] text-[#3B2A22] sm:flex-row sm:items-center">
                              <div>
                                <div className="font-semibold">
                                  Move-out requested for {formatDatePH(pendingMoveOut.plannedMoveOutDate)}
                                </div>
                                <div className="mt-0.5">{pendingMoveOut.reason}</div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'Cancel move-out request',
                                    message: 'Keep your active room stay and cancel your move-out notice?',
                                    confirmLabel: 'Cancel request',
                                    tone: 'danger',
                                    action: async () => {
                                      await apiRequest(`/api/tenant/move-out-requests/${pendingMoveOut.id}`, {
                                        method: 'DELETE',
                                        token: session.token,
                                      });
                                      setPortalNotice('Move-out request cancelled.');
                                      await loadTenantOverview(session);
                                    },
                                  })
                                }
                                className="shrink-0 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 font-semibold text-[#3B2A22] hover:bg-[#FBF8F3]"
                              >
                                Cancel notice
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <span className="text-[13px] text-[#3B2A22]/80">
                                Planning to leave? Send a move-out notice to the dormitory admin.
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setMoveOutDate(todayPH());
                                  setMoveOutReason('');
                                  setMoveOutModalOpen(true);
                                }}
                                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-1.5 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                              >
                                <DoorOpen className="h-3.5 w-3.5 text-[#8A6249]" />
                                Request move-out
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* House Rules */}
                  <div className="space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-6 lg:col-span-5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">House rules</h2>
                      <button
                        type="button"
                        onClick={() => setHouseRulesOpen(true)}
                        className="text-[13px] font-medium text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                      >
                        Agreement &amp; Privacy
                      </button>
                    </div>
                    <div className="whitespace-pre-line rounded-[12px] border border-[#EBE1D4] bg-[#FBF8F3] p-4 text-[14px] leading-relaxed text-[#3B2A22]">
                      {overview?.settings?.houseRules ||
                        'Quiet hours run from 10:00 PM to 6:00 AM. Keep shared areas clean and report repairs promptly.'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. MY BILLS */}
          {tab === 'bills' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    My Bills
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Balances update automatically from approved payments and advance credit.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openPaymentPage()}
                  className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-[10px] bg-[#D49A5A] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B]"
                >
                  <CreditCard className="h-4 w-4" />
                  {unpaidBills.length > 0 ? 'Pay now' : 'Pay in advance'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Total unpaid balance</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(openBalance)}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Next due date</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {nextDueBill ? formatDatePH(nextDueBill.dueDate) : 'None'}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF] p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Advance credit</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(creditBalance)}
                  </div>
                </div>
              </div>

              {/* Bills Table */}
              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EBE1D4] px-6 py-4">
                  <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">Bill statement</h2>
                  <span className="font-mono text-[13px] text-[#8A6249] tabular-nums">
                    Monthly due day: Day {overview?.settings?.dueDay ?? 5}
                  </span>
                </div>
                {!overview || overview.invoices.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[#3B2A22]/75">No bills issued yet.</div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[14px]">
                        <thead className="border-b border-[#EBE1D4] bg-white text-[13px] font-medium text-[#8A6249]">
                          <tr>
                            <th className="px-5 py-3.5">Bill</th>
                            <th className="px-5 py-3.5">Due date</th>
                            <th className="px-5 py-3.5 text-right">Amount</th>
                            <th className="px-5 py-3.5 text-right">Paid</th>
                            <th className="px-5 py-3.5 text-right">Balance</th>
                            <th className="px-5 py-3.5">Status</th>
                            <th className="px-5 py-3.5 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EBE1D4] bg-white">
                          {paginatedBills.map((bill) => {
                            const badge = getBillStatusBadge(bill.paymentStatus);
                            const creditAllocs = (bill.allocations || []).filter((a) => a.fromCredit);
                            const regularAllocs = (bill.allocations || []).filter((a) => !a.fromCredit);
                            return (
                              <tr key={bill.id}>
                                <td className="px-5 py-4">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-medium text-[#3B2A22]">
                                      {bill.invoiceNumber}
                                    </span>
                                    <span className="rounded-[99px] bg-[#EADCCB] px-2.5 py-0.5 text-[11px] font-medium text-[#3B2A22]">
                                      {bill.type === 'electricity'
                                        ? 'Electricity'
                                        : bill.type === 'other'
                                        ? 'Other'
                                        : 'Rent'}
                                      {bill.period ? ` · ${bill.period}` : ''}
                                    </span>
                                  </div>
                                  <div className="mt-1 max-w-[340px] text-[13px] leading-relaxed text-[#3B2A22]/80">
                                    {bill.breakdown || bill.notes || `${bill.billingMonth} Rent & utilities`}
                                  </div>
                                  {(creditAllocs.length > 0 || regularAllocs.length > 0) && (
                                    <div className="mt-1 space-y-0.5 text-[12px] tabular-nums">
                                      {creditAllocs.map((alloc) => (
                                        <div key={alloc.id} className="font-medium text-[#3B2A22]">
                                          Paid from credit: {formatPeso(alloc.amount)} · {formatDatePH(alloc.paidAt)}
                                        </div>
                                      ))}
                                      {regularAllocs.map((alloc) => (
                                        <div key={alloc.id} className="text-[#3B2A22]/75">
                                          {alloc.method === 'cash'
                                            ? 'Cash · Received by Admin'
                                            : paymentMethodLabel(alloc.method || 'other')}
                                          : {formatPeso(alloc.amount)}
                                          {alloc.receiptNumber
                                            ? ` · Receipt ${alloc.receiptNumber}`
                                            : alloc.referenceNo
                                            ? ` · Ref ${alloc.referenceNo}`
                                            : ''}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                                <td className="px-5 py-4 font-mono text-[13px] tabular-nums whitespace-nowrap text-[#3B2A22]/85">
                                  {formatDatePH(bill.dueDate)}
                                </td>
                                <td className="px-5 py-4 text-right font-mono tabular-nums whitespace-nowrap text-[#3B2A22]">
                                  {formatPeso(bill.amountDue)}
                                </td>
                                <td className="px-5 py-4 text-right font-mono tabular-nums whitespace-nowrap text-[#3B2A22]">
                                  {formatPeso(bill.amountPaid)}
                                </td>
                                <td className="px-5 py-4 text-right font-mono font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                                  {formatPeso(bill.balance)}
                                </td>
                                <td className="px-5 py-4">
                                  <StatusBadge label={badge.label} tone={badge.tone} />
                                </td>
                                <td className="px-5 py-4 text-right">
                                  {bill.status === 'issued' && bill.balance > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => openPaymentPage(bill)}
                                      className="whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                                    >
                                      Pay
                                    </button>
                                  ) : (
                                    <span className="text-[12px] text-[#8A6249]">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={billsPage}
                      pageSize={10}
                      totalItems={overview.invoices.length}
                      onPageChange={setBillsPage}
                    />
                  </>
                )}
              </div>
            </div>
          )}

          {/* 4B. PAYMENT (How to pay + I've paid / Advance payment + Receipt OCR) */}
          {tab === 'payment' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    Payment
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Send your payment via GCash, Maya, or Bank Transfer, then upload your receipt screenshot below. Advance payments are saved as credit.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('bills')}
                    className="min-h-[38px] rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    View My Bills
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('history')}
                    className="min-h-[38px] rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    Payment History
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Left: How to pay */}
                <section className="space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-6 lg:col-span-5">
                  <div>
                    <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">How to pay</h2>
                    <p className="mt-0.5 text-[13px] text-[#3B2A22]/80">
                      Choose a payment channel below and scan the QR code or copy the account number.
                    </p>
                  </div>

                  {activePaymentMethods.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {activePaymentMethods.map((method) => {
                        const active = activePaymentGuide?.code === method.code;
                        return (
                          <button
                            key={method.id}
                            type="button"
                            onClick={() => {
                              setProofMethod(method.code);
                              setCopiedAccountNo(false);
                            }}
                            className={`min-h-[36px] rounded-[10px] border px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                              active
                                ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                                : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                            }`}
                          >
                            {method.name}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {activePaymentGuide ? (
                    <div className="space-y-4 rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF]/65 p-4">
                      {activePaymentGuide.qrImageUrl ? (
                        <div className="flex justify-center rounded-[12px] border border-[#EBE1D4] bg-white p-3">
                          <img
                            src={activePaymentGuide.qrImageUrl}
                            alt={`${activePaymentGuide.name} QR code`}
                            className="h-52 w-52 object-contain"
                          />
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[#EBE1D4] bg-white px-4 py-6 text-center text-[13px] text-[#3B2A22]/75">
                          <QrCode className="mb-2 h-8 w-8 text-[#8A6249]" />
                          Use the account details below to send your {activePaymentGuide.name} payment.
                        </div>
                      )}

                      <dl className="space-y-2.5 text-[14px]">
                        <div className="flex items-center justify-between gap-2 border-b border-[#EBE1D4] pb-2">
                          <dt className="text-[13px] text-[#8A6249]">Account name</dt>
                          <dd className="font-semibold text-[#3B2A22]">
                            {activePaymentGuide.accountName || getAppName()}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-b border-[#EBE1D4] pb-2">
                          <dt className="text-[13px] text-[#8A6249]">Account number</dt>
                          <dd className="flex items-center gap-2">
                            <span className="font-mono font-medium text-[#3B2A22]">
                              {activePaymentGuide.accountNumber || 'Ask desk'}
                            </span>
                            {activePaymentGuide.accountNumber && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyAccountNumber(activePaymentGuide.accountNumber)
                                }
                                className="inline-flex items-center gap-1 rounded-[10px] border border-[#EBE1D4] bg-white px-2.5 py-1 text-[12px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
                              >
                                {copiedAccountNo ? (
                                  <>
                                    <Check className="h-3 w-3 text-[#3B2A22]" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3 text-[#8A6249]" />
                                    Copy
                                  </>
                                )}
                              </button>
                            )}
                          </dd>
                        </div>
                      </dl>

                      <div className="space-y-1.5 text-[13px] leading-relaxed text-[#3B2A22]">
                        <div className="font-semibold">Steps</div>
                        <p className="whitespace-pre-line">{activePaymentGuide.instructions}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF]/65 p-4 text-[13px] leading-relaxed text-[#3B2A22]">
                      {overview?.settings?.paymentInstructions ||
                        'Pay at the dormitory desk or send via GCash, Maya, or bank transfer, then upload your receipt screenshot on the right.'}
                    </p>
                  )}
                </section>

                {/* Right: I've paid form */}
                <section className="rounded-[16px] border border-[#EBE1D4] bg-white p-6 lg:col-span-7">
                  <div className="border-b border-[#EBE1D4] pb-3">
                    <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">I&apos;ve paid</h2>
                    <p className="mt-0.5 text-[13px] text-[#3B2A22]/80">
                      Upload your receipt screenshot first to auto-fill details, or enter them manually. Excess or advance payments become account credit once approved.
                    </p>
                  </div>

                  {unpaidBills.length === 0 && (
                    <div className="mt-4 rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF] px-4 py-3 text-[13px] font-medium text-[#3B2A22]">
                      You have no unpaid bills right now. Any verified payment will be saved to your Advance credit ({formatPeso(creditBalance)} current) and applied automatically to your next bill.
                    </div>
                  )}

                  <form onSubmit={handleSubmitPaymentProof} className="mt-4 space-y-4">
                    <div>
                      <label className="mb-1.5 block text-[13px] font-medium text-[#3B2A22]">
                        Screenshot upload (PNG or JPG up to 5 MB)
                      </label>
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-4 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#EADCCB]">
                          <Upload className="h-4 w-4 text-[#8A6249]" />
                          {proofUploading
                            ? 'Scanning receipt...'
                            : proofFileUrl
                            ? 'Replace screenshot'
                            : 'Upload receipt screenshot'}
                          <input
                            type="file"
                            accept="image/png,image/jpeg"
                            disabled={proofUploading}
                            onChange={handleProofFileSelect}
                            className="sr-only"
                          />
                        </label>
                        {proofFileUrl && (
                          <span className="text-[13px] font-medium text-[#3B2A22]">
                            Attached: {proofFileName || 'Receipt uploaded'}
                          </span>
                        )}
                      </div>

                      {proofFileUrl && (
                        <div className="mt-3 space-y-2.5">
                          <ProtectedProofViewer
                            proofUrl={proofFileUrl}
                            token={session.token}
                            alt="Uploaded receipt preview"
                          />
                          {proofOcr && (
                            <div
                              className={`rounded-[12px] border border-[#EBE1D4] px-3.5 py-2.5 text-[13px] text-[#3B2A22] ${
                                proofOcr.scanFailed ||
                                (proofOcr.ocrAmount === null && !proofOcr.ocrReference)
                                  ? 'bg-[#F6E3C2]'
                                  : 'bg-[#E3EAD3]'
                              }`}
                            >
                              <div className="font-semibold">
                                {proofOcr.scanFailed ||
                                (proofOcr.ocrAmount === null && !proofOcr.ocrReference)
                                  ? 'Could not read receipt text clearly — please enter the details below.'
                                  : 'Please check these details.'}
                              </div>
                              {!proofOcr.scanFailed && (
                                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[12px] tabular-nums">
                                  {proofOcr.ocrAmount !== null && (
                                    <span>Scanned amount: {formatPeso(proofOcr.ocrAmount)}</span>
                                  )}
                                  {proofOcr.ocrReference && (
                                    <span>Scanned ref: {proofOcr.ocrReference}</span>
                                  )}
                                  {proofOcr.ocrDate && (
                                    <span>Scanned date: {formatDatePH(proofOcr.ocrDate)}</span>
                                  )}
                                  {proofOcr.ocrReceiver && (
                                    <span>Receiver: {proofOcr.ocrReceiver}</span>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Bill
                      </label>
                      <select
                        value={proofBillId}
                        onChange={(e) => handleSelectPaymentBill(e.target.value)}
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      >
                        <option value="advance">Advance payment (no bill yet)</option>
                        {unpaidBills.length > 0 && (
                          <option value="auto">
                            All open bills (oldest due date first) · Total {formatPeso(openBalance)}
                          </option>
                        )}
                        {unpaidBills.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.invoiceNumber} ·{' '}
                            {b.type === 'electricity'
                              ? 'Electricity'
                              : b.type === 'other'
                              ? 'Other'
                              : 'Rent'}
                            {b.period ? ` (${b.period})` : ''} · Due {formatDatePH(b.dueDate)} ·
                            Balance {formatPeso(b.balance)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Amount sent (₱)
                        </label>
                        <input
                          type="number"
                          required
                          min="1"
                          step="0.01"
                          value={proofAmount}
                          onChange={(e) => setProofAmount(e.target.value)}
                          placeholder="0.00"
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] font-medium tabular-nums text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                        <p className="mt-1 text-[12px] text-[#3B2A22]/75 tabular-nums">
                          {proofBillId === 'advance' || openBalance === 0
                            ? `Saved as advance credit after admin verification (Current credit: ${formatPeso(creditBalance)})`
                            : Number(proofAmount) > openBalance
                            ? `Includes ${formatPeso(Number(proofAmount) - openBalance)} advance credit after paying ${formatPeso(openBalance)}`
                            : `Total unpaid balance: ${formatPeso(openBalance)}`}
                        </p>
                      </div>
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Date paid
                        </label>
                        <input
                          type="date"
                          required
                          max={todayPH()}
                          value={proofPaidDate}
                          onChange={(e) => setProofPaidDate(e.target.value)}
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Payment method
                        </label>
                        <input
                          type="text"
                          readOnly
                          value={activePaymentGuide?.name || paymentMethodLabel(proofMethod)}
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-3 py-2 text-[14px] font-medium text-[#3B2A22]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Reference no.
                        </label>
                        <input
                          type="text"
                          required
                          value={proofRef}
                          onChange={(e) => setProofRef(e.target.value)}
                          placeholder="Enter receipt reference number"
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Note (optional)
                      </label>
                      <input
                        type="text"
                        value={proofNotes}
                        onChange={(e) => setProofNotes(e.target.value)}
                        placeholder="Optional note for management"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>

                    <div className="flex justify-end border-t border-[#EBE1D4] pt-4">
                      <button
                        type="submit"
                        disabled={proofSubmitting || proofUploading || !proofFileUrl}
                        className="min-h-[44px] rounded-[10px] bg-[#D49A5A] px-5 py-2.5 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B] disabled:opacity-60"
                      >
                        {proofSubmitting ? 'Submitting...' : 'Submit payment'}
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            </div>
          )}

          {/* 4C. PAYMENT HISTORY */}
          {tab === 'history' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    Payment History
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Track submitted receipts, approved payments, advance credits, and verification notes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openPaymentPage()}
                  className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-[10px] bg-[#D49A5A] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B]"
                >
                  <CreditCard className="h-4 w-4" />
                  {unpaidBills.length > 0 ? 'Pay now' : 'Pay in advance'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Total paid</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(totalPaidToDate)}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Pending verification</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {pendingProofsCount}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF] p-5">
                  <div className="text-[13px] font-medium text-[#8A6249]">Advance credit</div>
                  <div className="mt-1 font-mono text-[22px] font-medium tabular-nums whitespace-nowrap text-[#3B2A22]">
                    {formatPeso(creditBalance)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(['all', 'pending', 'approved', 'rejected', 'voided'] as const).map((statusKey) => (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() => {
                      setHistoryFilter(statusKey);
                      setHistoryPage(1);
                    }}
                    className={`min-h-[36px] rounded-[99px] border px-3.5 py-1.5 text-[13px] font-semibold capitalize transition-colors ${
                      historyFilter === statusKey
                        ? 'border-[#3B2A22] bg-[#3B2A22] text-white'
                        : 'border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]'
                    }`}
                  >
                    {statusKey.charAt(0).toUpperCase() + statusKey.slice(1)}
                  </button>
                ))}
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                {paginatedHistory.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[#3B2A22]/75">
                    No payment records match this filter.
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-[#EBE1D4]">
                      {paginatedHistory.map((entry) => {
                        const badge = getProofStatusBadge(entry.status);
                        return (
                          <div key={entry.id} className="space-y-3 p-6 text-[14px]">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                                    {formatPeso(entry.amount)}
                                  </span>
                                  <span className="text-[13px] text-[#8A6249]">
                                    ·{' '}
                                    {entry.method === 'cash'
                                      ? 'Cash · Received by Admin'
                                      : paymentMethodLabel(entry.method)}
                                  </span>
                                  <StatusBadge label={badge.label} tone={badge.tone} />
                                  {entry.isCorrected && (
                                    <StatusBadge label="Corrected" tone="waiting" />
                                  )}
                                </div>
                                <div className="mt-1 font-mono text-[13px] text-[#3B2A22]/80 tabular-nums">
                                  Paid {formatDatePH(entry.dateLabel)}
                                  {entry.receiptNumber
                                    ? ` · Receipt ${entry.receiptNumber}`
                                    : entry.referenceNo
                                    ? ` · Ref ${entry.referenceNo}`
                                    : ''}
                                  {entry.invoiceNumber ? ` · ${entry.invoiceNumber}` : ''}
                                </div>
                                {entry.isCorrected && entry.submittedAmount !== undefined && (
                                  <div className="mt-1 text-[13px] font-medium text-[#8A6249] tabular-nums">
                                    Submitted {formatPeso(entry.submittedAmount)} → Confirmed {formatPeso(entry.approvedAmount ?? entry.amount)} by admin
                                  </div>
                                )}
                              </div>
                            </div>

                            {((entry.allocations && entry.allocations.length > 0) ||
                              (entry.creditAmount !== undefined && entry.creditAmount > 0)) && (
                              <div className="rounded-[12px] border border-[#EBE1D4] bg-[#FBF8F3] px-3.5 py-2.5 text-[13px] text-[#3B2A22] tabular-nums">
                                {entry.allocations && entry.allocations.length > 0 && (
                                  <>
                                    <span className="font-semibold">Applied to: </span>
                                    {entry.allocations
                                      .map(
                                        (alloc) =>
                                          `${alloc.invoiceNumber || alloc.billId} (${formatPeso(
                                            alloc.amount
                                          )})`
                                      )
                                      .join(', ')}
                                  </>
                                )}
                                {entry.creditAmount && entry.creditAmount > 0 ? (
                                  <span className="font-semibold">
                                    {entry.allocations && entry.allocations.length > 0 ? ' · ' : ''}
                                    Saved as advance credit: {formatPeso(entry.creditAmount)}
                                  </span>
                                ) : null}
                              </div>
                            )}

                            {entry.status === 'rejected' && entry.rejectReason && (
                              <div className="rounded-[12px] border border-[#EBE1D4] bg-[#F3D6CC] px-3.5 py-2 text-[13px] text-[#3B2A22]">
                                <span className="font-semibold">Rejected reason:</span>{' '}
                                {entry.rejectReason}
                              </div>
                            )}

                            {entry.status === 'voided' && entry.voidReason && (
                              <div className="rounded-[12px] border border-[#EBE1D4] bg-[#EADCCB] px-3.5 py-2 text-[13px] text-[#3B2A22]">
                                <span className="font-semibold">Voided reason:</span>{' '}
                                {entry.voidReason}
                              </div>
                            )}

                            {entry.notes && (
                              <p className="text-[13px] text-[#3B2A22]/80">Note: {entry.notes}</p>
                            )}

                            {entry.proofImageUrl && (
                              <ProtectedProofViewer
                                proofUrl={entry.proofImageUrl}
                                token={session.token}
                                alt={`Payment receipt ${entry.referenceNo || entry.invoiceNumber}`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <PaginationControls
                      page={historyPage}
                      pageSize={10}
                      totalItems={filteredHistoryEntries.length}
                      onPageChange={setHistoryPage}
                    />
                  </>
                )}
              </div>

              {overview && overview.creditLedger.length > 0 && (
                <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                  <div className="border-b border-[#EBE1D4] px-6 py-4">
                    <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                      Advance credit history
                    </h2>
                  </div>
                  <div className="divide-y divide-[#EBE1D4]">
                    {overview.creditLedger.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-6 py-3.5 text-[13px]"
                      >
                        <div>
                          <div className="font-semibold text-[#3B2A22]">
                            {item.type === 'added'
                              ? 'Advance credit added'
                              : item.type === 'applied'
                              ? 'Paid from credit'
                              : 'Credit refunded'}
                            {item.reversed ? ' (Reversed)' : ''}
                          </div>
                          <div className="text-[#8A6249]">
                            {formatDatePH(item.createdAt)}
                            {item.notes ? ` · ${item.notes}` : ''}
                          </div>
                        </div>
                        <span
                          className={`font-mono font-medium tabular-nums ${
                            item.reversed ? 'text-[#8A6249] line-through' : 'text-[#3B2A22]'
                          }`}
                        >
                          {item.type === 'added' ? '+' : '-'}
                          {formatPeso(item.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5. MAINTENANCE */}
          {tab === 'maintenance' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                    Maintenance
                  </h1>
                  <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                    Submit repair requests and track progress.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!activeLease) {
                      setPortalError('You need an active room stay before adding a maintenance request.');
                      return;
                    }
                    setEditingTicketId(null);
                    setTicketTitle('');
                    setTicketDescription('');
                    setTicketPhotoUrl(null);
                    setTicketModalOpen(true);
                  }}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19]"
                >
                  <Plus className="h-4 w-4" />
                  Add request
                </button>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="border-b border-[#EBE1D4] px-6 py-4">
                  <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                    My maintenance requests
                  </h2>
                </div>
                {!overview || overview.tickets.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[#3B2A22]/75">
                    No maintenance requests submitted yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EBE1D4]">
                    {overview.tickets.map((t) => {
                      const badge = getTicketStatusBadge(t.status);
                      return (
                        <div key={t.id} className="space-y-2.5 p-6 text-[14px]">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <h3 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                                {t.title}
                              </h3>
                              <div className="mt-0.5 text-[13px] capitalize text-[#8A6249]">
                                {t.category} · {t.priority} priority · {formatDatePH(t.createdAt)}
                              </div>
                            </div>
                            <StatusBadge label={badge.label} tone={badge.tone} />
                          </div>

                          <div className="flex items-start gap-3">
                            {t.photoUrl && (
                              <button
                                type="button"
                                onClick={() => setPreviewTicketPhoto(t.photoUrl || null)}
                                className="h-16 w-16 shrink-0 overflow-hidden rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF]"
                              >
                                <img
                                  src={t.photoUrl}
                                  alt={t.title}
                                  className="h-full w-full object-cover"
                                />
                              </button>
                            )}
                            <p className="text-[14px] leading-relaxed text-[#3B2A22]/90">{t.description}</p>
                          </div>

                          {t.adminNotes && (
                            <div className="rounded-[12px] border border-[#EBE1D4] bg-[#FBF8F3] px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                              <span className="font-semibold">Admin note:</span> {t.adminNotes}
                            </div>
                          )}

                          {t.status === 'open' && (
                            <div className="flex items-center gap-4 pt-1 text-[13px]">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTicketId(t.id);
                                  setTicketTitle(t.title);
                                  setTicketCategory(t.category);
                                  setTicketPriority(t.priority);
                                  setTicketDescription(t.description);
                                  setTicketPhotoUrl(t.photoUrl || null);
                                  setTicketModalOpen(true);
                                }}
                                className="font-semibold text-[#3B2A22] hover:underline"
                              >
                                Edit request
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'Cancel maintenance request',
                                    message: `Cancel your request "${t.title}"?`,
                                    confirmLabel: 'Cancel request',
                                    tone: 'danger',
                                    action: async () => {
                                      await apiRequest(`/api/tenant/tickets/${t.id}`, {
                                        method: 'DELETE',
                                        token: session.token,
                                      });
                                      setPortalNotice('Maintenance request cancelled.');
                                      await loadTenantOverview(session);
                                    },
                                  })
                                }
                                className="font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                              >
                                Cancel request
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 6. ANNOUNCEMENTS */}
          {tab === 'announcements' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                  Announcements
                </h1>
                <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                  Notices and reminders from dormitory management.
                </p>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white">
                {!overview || overview.announcements.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[#3B2A22]/75">
                    No announcements right now.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EBE1D4]">
                    {overview.announcements.map((notice) => (
                      <div key={notice.id} className="space-y-2 p-6">
                        <div className="flex items-center justify-between gap-2 text-[13px]">
                          <span className="inline-flex rounded-[99px] bg-[#EADCCB] px-3 py-0.5 text-[12px] font-medium text-[#3B2A22]">
                            {catLabels[notice.category]}
                            {notice.isPinned ? ' · Pinned' : ''}
                          </span>
                          <span className="font-mono tabular-nums text-[#8A6249]">
                            {formatDatePH(notice.createdAt)}
                          </span>
                        </div>
                        <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                          {notice.title}
                        </h2>
                        <p className="text-[15px] leading-relaxed text-[#3B2A22]/90">{notice.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 7. PROFILE */}
          {tab === 'profile' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-[28px] font-semibold leading-tight text-[#3B2A22] sm:text-[32px]">
                  Profile
                </h1>
                <p className="mt-1 text-[15px] text-[#3B2A22]/80">
                  Keep your contact details and emergency contact up to date before applying for a room.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Left Column: Photo + Main Profile Form */}
                <form
                  onSubmit={handleSaveProfile}
                  className="space-y-5 rounded-[16px] border border-[#EBE1D4] bg-white p-6 lg:col-span-7"
                >
                  {/* Profile Photo */}
                  <div className="flex flex-col gap-4 rounded-[12px] border border-[#EBE1D4] bg-[#F3EADF] p-4 sm:flex-row sm:items-center">
                    {session.user.avatarUrl ? (
                      <img
                        src={session.user.avatarUrl}
                        alt={session.user.fullName}
                        referrerPolicy="no-referrer"
                        className="h-16 w-16 shrink-0 rounded-full border border-[#EBE1D4] object-cover"
                      />
                    ) : (
                      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[#3B2A22] font-display text-[20px] font-semibold text-white">
                        {userInitials || 'U'}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <div className="text-[14px] font-semibold text-[#3B2A22]">Profile photo</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[#2C1F19]">
                          <Camera className="h-3.5 w-3.5" />
                          {avatarUploading ? 'Saving...' : 'Upload photo'}
                          <input
                            type="file"
                            accept="image/png,image/jpeg"
                            disabled={avatarUploading}
                            onChange={handleAvatarFileSelect}
                            className="sr-only"
                          />
                        </label>
                        {session.user.avatarUrl && (
                          <button
                            type="button"
                            disabled={avatarUploading}
                            onClick={() =>
                              openConfirm({
                                title: 'Remove profile photo',
                                message: 'Remove your current profile photo?',
                                confirmLabel: 'Remove photo',
                                tone: 'danger',
                                action: async () => {
                                  const saved = await apiRequest<{ profile: AuthSession['user'] }>(
                                    '/api/tenant/avatar',
                                    {
                                      method: 'PATCH',
                                      token: session.token,
                                      body: { avatarUrl: null },
                                    }
                                  );
                                  onSessionChange({ ...session, user: saved.profile });
                                  setPortalNotice('Photo updated.');
                                },
                              })
                            }
                            className="min-h-[38px] rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#FBF8F3]"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <p className="text-[12px] text-[#8A6249]">JPG or PNG, up to 2 MB.</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Full name
                      </label>
                      <input
                        type="text"
                        required
                        value={profileName}
                        onChange={(e) => setProfileName(e.target.value)}
                        placeholder="Enter full name"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Mobile number (09XXXXXXXXX)
                      </label>
                      <input
                        type="tel"
                        required
                        maxLength={11}
                        value={profilePhone}
                        onChange={(e) => setProfilePhone(e.target.value)}
                        placeholder="09XXXXXXXXX"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Birthdate
                      </label>
                      <input
                        type="date"
                        required
                        max={todayPH()}
                        value={birthdate}
                        onChange={(e) => setBirthdate(e.target.value)}
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        School or workplace (optional)
                      </label>
                      <input
                        type="text"
                        value={schoolOrWorkplace}
                        onChange={(e) => setSchoolOrWorkplace(e.target.value)}
                        placeholder="Enter school or workplace"
                        className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                      Home address (barangay, city or municipality, province)
                    </label>
                    <input
                      type="text"
                      required
                      value={homeAddress}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="Barangay, city or municipality, province"
                      className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                    />
                  </div>

                  <div className="border-t border-[#EBE1D4] pt-4">
                    <h2 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Emergency contact
                    </h2>
                    <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Contact name
                        </label>
                        <input
                          type="text"
                          required
                          value={emergencyName}
                          onChange={(e) => setEmergencyName(e.target.value)}
                          placeholder="Full name"
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Relationship
                        </label>
                        <input
                          type="text"
                          required
                          value={emergencyRelationship}
                          onChange={(e) => setEmergencyRelationship(e.target.value)}
                          placeholder="Parent, sibling, spouse"
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Contact number
                        </label>
                        <input
                          type="tel"
                          required
                          maxLength={11}
                          value={emergencyPhone}
                          onChange={(e) => setEmergencyPhone(e.target.value)}
                          placeholder="09XXXXXXXXX"
                          className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  {isMinorProfile && (
                    <div className="rounded-[12px] border border-[#EBE1D4] bg-[#F6E3C2]/75 p-4">
                      <h3 className="font-display text-[16px] font-semibold text-[#3B2A22]">
                        Parent or guardian details (required for minors under 18)
                      </h3>
                      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                            Parent or guardian name
                          </label>
                          <input
                            type="text"
                            required
                            value={guardianName}
                            onChange={(e) => setGuardianName(e.target.value)}
                            placeholder="Guardian full name"
                            className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                            Parent or guardian mobile
                          </label>
                          <input
                            type="tel"
                            required
                            maxLength={11}
                            value={guardianMobile}
                            onChange={(e) => setGuardianMobile(e.target.value)}
                            placeholder="09XXXXXXXXX"
                            className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={profileSaving}
                      className="min-h-[42px] rounded-[10px] bg-[#3B2A22] px-5 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19] disabled:opacity-60"
                    >
                      {profileSaving ? 'Saving...' : 'Save changes'}
                    </button>
                  </div>
                </form>

                {/* Right Column: Automatic Summary + Email + Password */}
                <div className="space-y-6 lg:col-span-5">
                  {/* Read-Only Stay Summary */}
                  <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-6">
                    <h2 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                      Stay and balance summary
                    </h2>
                    <dl className="mt-3 divide-y divide-[#EBE1D4] text-[14px]">
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Account status</dt>
                        <dd className="font-semibold text-[#3B2A22]">{accountStatusLabel}</dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Room</dt>
                        <dd className="font-semibold text-[#3B2A22]">
                          {activeLease ? `Room ${activeLease.roomNumber}` : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Move-in date</dt>
                        <dd className="font-mono tabular-nums text-[#3B2A22]">
                          {activeLease ? formatDatePH(activeLease.startDate) : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Monthly rate</dt>
                        <dd className="font-mono tabular-nums text-[#3B2A22]">
                          {activeLease ? formatPeso(activeLease.monthlyRent) : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Current balance</dt>
                        <dd className="font-mono font-medium tabular-nums text-[#3B2A22]">
                          {formatPeso(openBalance)}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-[#3B2A22]/75">Advance credit</dt>
                        <dd className="font-mono font-medium tabular-nums text-[#3B2A22]">
                          {formatPeso(creditBalance)}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Email Update */}
                  <form
                    onSubmit={handleSaveEmail}
                    className="space-y-3 rounded-[16px] border border-[#EBE1D4] bg-white p-6"
                  >
                    <h2 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Login email address
                    </h2>
                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Email address
                      </label>
                      <input
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>
                    {session.hasPassword !== false && (
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Current password (required to change email)
                        </label>
                        <input
                          type="password"
                          required={newEmail.trim().toLowerCase() !== session.user.email.toLowerCase()}
                          value={emailPassword}
                          onChange={(e) => setEmailPassword(e.target.value)}
                          placeholder="Enter current password"
                          className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={emailSaving}
                      className="min-h-[40px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-60"
                    >
                      {emailSaving ? 'Saving...' : 'Update email'}
                    </button>
                  </form>

                  {/* Change Password */}
                  <form
                    onSubmit={handleChangePassword}
                    className="space-y-3 rounded-[16px] border border-[#EBE1D4] bg-white p-6"
                  >
                    <div className="flex items-center gap-2">
                      <Lock className="h-4 w-4 text-[#8A6249]" />
                      <h2 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                        Change password
                      </h2>
                    </div>

                    {session.hasPassword !== false && (
                      <div>
                        <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                          Current password
                        </label>
                        <input
                          type="password"
                          required
                          value={currPw}
                          onChange={(e) => setCurrPw(e.target.value)}
                          placeholder="Enter current password"
                          className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        New password
                      </label>
                      <div className="relative">
                        <input
                          type={showNewPw ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={newPw}
                          onChange={(e) => setNewPw(e.target.value)}
                          placeholder="Enter new password"
                          className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white py-2 pl-3 pr-10 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPw((v) => !v)}
                          aria-label={showNewPw ? 'Hide password' : 'Show password'}
                          className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center text-[#8A6249]"
                        >
                          {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                        Confirm new password
                      </label>
                      <input
                        type={showNewPw ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={confirmNewPw}
                        onChange={(e) => setConfirmNewPw(e.target.value)}
                        placeholder="Re-enter new password"
                        className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={pwBusy}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#2C1F19] disabled:opacity-60"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {pwBusy ? 'Saving...' : 'Change password'}
                    </button>
                  </form>

                  {/* Bottom Mobile Log out */}
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2.5 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3D6CC] md:hidden"
                  >
                    <LogOut className="h-4 w-4 text-[#8A6249]" />
                    Log out
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Mobile Sticky Quick Nav */}
      <nav
        aria-label="User mobile quick navigation"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[#EBE1D4] bg-[#F3EADF] md:hidden"
      >
        <div className="grid h-14 grid-cols-5">
          {(
            [
              { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
              { id: 'bills', label: 'My Bills', icon: FileText },
              { id: 'payment', label: 'Payment', icon: CreditCard },
              { id: 'history', label: 'History', icon: History },
              { id: 'profile', label: 'Profile', icon: User },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'payment') {
                    openPaymentPage();
                  } else {
                    setTab(item.id);
                  }
                }}
                className={`flex flex-col items-center justify-center gap-0.5 ${
                  active ? 'font-semibold text-[#3B2A22]' : 'text-[#8A6249]'
                }`}
              >
                <item.icon className="h-5 w-5" />
                <span className="text-[11px]">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Embedded Room Picker Modal inside My Application */}
      {roomPickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/45 p-0 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRoomPickerOpen(false);
          }}
        >
          <div className="pb-safe flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-[16px] border border-[#EBE1D4] bg-white sm:rounded-[16px]">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#EBE1D4] px-6 py-4">
              <div>
                <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">Available rooms</h3>
                <p className="text-[13px] text-[#3B2A22]/80">Select an available room to apply or save it for later.</p>
              </div>
              <button
                type="button"
                onClick={() => setRoomPickerOpen(false)}
                aria-label="Close room picker"
                className="rounded-[10px] p-2 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="border-b border-[#EBE1D4] bg-[#F3EADF] px-6 py-3">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A6249]" />
                <input
                  type="text"
                  value={roomSearch}
                  onChange={(e) => setRoomSearch(e.target.value)}
                  placeholder="Search room number or branch"
                  className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white py-1.5 pl-9 pr-3 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 overflow-y-auto bg-[#FBF8F3] p-6 sm:grid-cols-2">
              {availableRoomsList.length === 0 ? (
                <div className="col-span-full p-6 text-center text-[14px] text-[#3B2A22]/75">
                  No rooms with free beds match your search.
                </div>
              ) : (
                availableRoomsList.map((room) => {
                  const badge = getRoomStatusBadge(room.status, room.bedsFree ?? 0);
                  const isSaved = savedRoomIds.includes(room.id);
                  return (
                    <div
                      key={room.id}
                      className="flex flex-col justify-between gap-3 overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white p-4"
                    >
                      <div>
                        {room.photoUrl && (
                          <div className="relative mb-3 aspect-[16/10] overflow-hidden rounded-[12px] bg-[#F3EADF]">
                            <img
                              src={room.photoUrl}
                              alt={`${room.title} (${room.roomNumber})`}
                              className="h-full w-full object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => toggleSavedRoom(room.id)}
                              aria-label={isSaved ? 'Remove from saved rooms' : 'Save room'}
                              className={`absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-[99px] border border-[#EBE1D4] ${
                                isSaved ? 'bg-[#3B2A22] text-white' : 'bg-white/95 text-[#3B2A22]'
                              }`}
                            >
                              <Bookmark className={`h-3.5 w-3.5 ${isSaved ? 'fill-current' : ''}`} />
                            </button>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[13px] font-medium text-[#8A6249]">
                            {room.roomNumber} · {categoryLabel(room.propertyCategory)}
                          </span>
                          <StatusBadge label={badge.label} tone={badge.tone} />
                        </div>
                        <div className="mt-1 font-display text-[18px] font-semibold text-[#3B2A22]">
                          {room.title}
                        </div>
                        <div className="mt-1 flex items-center gap-1 text-[13px] text-[#3B2A22]/75">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#8A6249]" />
                          <span className="truncate">{room.address}</span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between border-t border-[#EBE1D4] pt-3">
                        <div className="text-[13px]">
                          <span className="font-mono font-medium text-[#3B2A22]">
                            {formatPeso(room.monthlyRate)}
                          </span>{' '}
                          <span className="text-[#8A6249]">{roomRateSuffix(room)}</span>
                          <div className="text-[12px] text-[#3B2A22]/75">
                            {roomTypeLabel(room.roomType)} · <span className="font-mono">{room.bedsFree}</span> free
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!room.photoUrl && (
                            <button
                              type="button"
                              onClick={() => toggleSavedRoom(room.id)}
                              aria-label={isSaved ? 'Remove from saved rooms' : 'Save room'}
                              className={`flex h-9 w-9 items-center justify-center rounded-[10px] border border-[#EBE1D4] ${
                                isSaved ? 'bg-[#3B2A22] text-white' : 'bg-white text-[#3B2A22]'
                              }`}
                            >
                              <Bookmark className={`h-3.5 w-3.5 ${isSaved ? 'fill-current' : ''}`} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleStartApplyForRoom(room)}
                            className="rounded-[10px] bg-[#D49A5A] px-3.5 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B]"
                          >
                            Apply
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Room Application Submit Modal */}
      {applyModalRoom && (
        <div
          className="fixed inset-0 z-[55] flex items-center justify-center bg-[#3B2A22]/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleConfirmApply}
            className="w-full max-w-md space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-6"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                  Apply for Room {applyModalRoom.roomNumber}
                </h3>
                <p className="text-[13px] text-[#3B2A22]/80">
                  {applyModalRoom.title} · <span className="font-mono">{formatPeso(applyModalRoom.monthlyRate)}</span>{' '}
                  {roomRateSuffix(applyModalRoom)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setApplyModalRoom(null)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                Preferred move-in date
              </label>
              <input
                type="date"
                required
                min={todayPH()}
                value={applyMoveInDate}
                onChange={(e) => setApplyMoveInDate(e.target.value)}
                className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                Notes (optional)
              </label>
              <textarea
                rows={3}
                value={applyNotes}
                onChange={(e) => setApplyNotes(e.target.value)}
                placeholder="Share move-in notes or questions"
                className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={applySaving}
                onClick={() => setApplyModalRoom(null)}
                className="min-h-[40px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={applySaving}
                className="min-h-[40px] rounded-[10px] bg-[#D49A5A] px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#C68B4B] disabled:opacity-60"
              >
                {applySaving ? 'Saving...' : 'Submit application'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move-Out Modal */}
      {moveOutModalOpen && activeLease && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/45 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !moveOutBusy) setMoveOutModalOpen(false);
          }}
        >
          <form
            onSubmit={handleSubmitMoveOutRequest}
            className="w-full max-w-md space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-6"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">Request move-out</h3>
                <p className="text-[13px] text-[#3B2A22]/80">
                  Room {activeLease.roomNumber} · {activeLease.roomTitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoveOutModalOpen(false)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                Planned move-out date
              </label>
              <input
                type="date"
                required
                min={todayPH()}
                value={moveOutDate}
                onChange={(e) => setMoveOutDate(e.target.value)}
                className="min-h-[40px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 font-mono text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">Reason</label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={moveOutReason}
                onChange={(e) => setMoveOutReason(e.target.value)}
                placeholder="Share your move-out reason and preferred inspection schedule"
                className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={moveOutBusy}
                onClick={() => setMoveOutModalOpen(false)}
                className="min-h-[40px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={moveOutBusy}
                className="min-h-[40px] rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19] disabled:opacity-60"
              >
                {moveOutBusy ? 'Saving...' : 'Send move-out notice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Maintenance Request Modal */}
      {ticketModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/45 p-0 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !ticketSaving) setTicketModalOpen(false);
          }}
        >
          <form
            onSubmit={handleSaveTicket}
            className="pb-safe max-h-[92dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-[16px] border border-[#EBE1D4] bg-white p-6 sm:rounded-[16px]"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                {editingTicketId ? 'Edit maintenance request' : 'Add maintenance request'}
              </h3>
              <button
                type="button"
                onClick={() => setTicketModalOpen(false)}
                className="rounded-[10px] p-1 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">Title</label>
              <input
                type="text"
                required
                minLength={3}
                value={ticketTitle}
                onChange={(e) => setTicketTitle(e.target.value)}
                placeholder="Short summary of the repair problem"
                className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">Category</label>
                <select
                  value={ticketCategory}
                  onChange={(e) => setTicketCategory(e.target.value as TicketCategory)}
                  className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                >
                  <option value="plumbing">Plumbing</option>
                  <option value="electrical">Electrical</option>
                  <option value="furniture">Furniture</option>
                  <option value="internet">Internet</option>
                  <option value="cleaning">Cleaning</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">Priority</label>
                <select
                  value={ticketPriority}
                  onChange={(e) => setTicketPriority(e.target.value as TicketPriority)}
                  className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                Description
              </label>
              <textarea
                rows={3}
                required
                minLength={5}
                value={ticketDescription}
                onChange={(e) => setTicketDescription(e.target.value)}
                placeholder="Describe the issue and best time for inspection"
                className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[14px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[13px] font-medium text-[#3B2A22]">
                Photo (optional)
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[13px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]">
                  <Upload className="h-4 w-4 text-[#8A6249]" />
                  {ticketUploading ? 'Uploading...' : ticketPhotoUrl ? 'Replace photo' : 'Upload photo'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={ticketUploading}
                    onChange={handleTicketFileSelect}
                    className="sr-only"
                  />
                </label>
                {ticketPhotoUrl && (
                  <div className="flex items-center gap-2 text-[13px]">
                    <img
                      src={ticketPhotoUrl}
                      alt="Repair preview"
                      className="h-10 w-10 rounded-[10px] border border-[#EBE1D4] object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setTicketPhotoUrl(null)}
                      className="font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#EBE1D4] pt-4">
              <button
                type="button"
                disabled={ticketSaving}
                onClick={() => setTicketModalOpen(false)}
                className="min-h-[40px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={ticketSaving || ticketUploading}
                className="min-h-[40px] rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2C1F19] disabled:opacity-60"
              >
                {ticketSaving ? 'Saving...' : editingTicketId ? 'Save changes' : 'Add request'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Repair Photo Lightbox */}
      {previewTicketPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/70 p-4"
          onClick={() => setPreviewTicketPhoto(null)}
        >
          <div className="relative w-full max-w-xl rounded-[16px] border border-[#EBE1D4] bg-white p-2">
            <button
              type="button"
              onClick={() => setPreviewTicketPhoto(null)}
              aria-label="Close preview"
              className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22]"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={previewTicketPhoto}
              alt="Maintenance photo"
              className="max-h-[80dvh] w-full rounded-[12px] object-contain"
            />
          </div>
        </div>
      )}

      {/* House Rules Modal */}
      <HouseRulesModal
        open={houseRulesOpen}
        initialSection="privacy"
        settings={overview?.settings}
        onClose={() => setHouseRulesOpen(false)}
      />

      {/* Shared Confirmation Dialog */}
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel={confirmState.confirmLabel}
        tone={confirmState.tone}
        saving={confirmSaving}
        onConfirm={() => runConfirmedAction()}
        onCancel={() => {
          if (!confirmSaving) {
            setConfirmState((prev) => ({ ...prev, open: false, action: null }));
          }
        }}
      />
    </div>
  );
}
