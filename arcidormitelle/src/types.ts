export type UserRole = 'admin' | 'user';

export type PropertyCategory = 'studio_type' | 'boarding_house';
export type ListingType = 'dormitory' | 'unit';
export type RoomType = 'single' | 'double' | 'quad' | 'bedspace';
export type RoomStatus = 'operational' | 'maintenance' | 'closed';

export type LeaseStatus = 'pending' | 'active' | 'ended' | 'cancelled';
export type MoveOutStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled';
export type ApplicationStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type PaymentMethod = 'cash' | 'gcash' | 'maya' | 'bank_transfer' | 'other';
export type ComputedPaymentStatus = 'unpaid' | 'for_verification' | 'partial' | 'paid' | 'overdue' | 'void';
export type BillType = 'rent' | 'electricity' | 'other';
export type ElectricityPeriodStatus = 'draft' | 'published';
export type ElectricitySplitMode = 'equal' | 'prorated';

export type TicketCategory = 'plumbing' | 'electrical' | 'furniture' | 'internet' | 'cleaning' | 'other';
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent';
export type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'cancelled' | 'closed';

export type InquiryType = 'appointment' | 'reservation' | 'service_inquiry';
export type InquiryStatus = 'pending' | 'confirmed' | 'completed' | 'declined';

export interface DormitorySettings {
  businessName: string;
  address: string;
  contactNumber: string;
  email: string;
  paymentInstructions: string;
  dueDay: number;
  houseRules: string;
  heroPhotoUrl?: string | null;
  updatedAt: string;
}

export interface Profile {
  id: string;
  supabaseUserId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName: string;
  email: string;
  phone: string | null;
  avatarUrl?: string | null;
  birthdate?: string | null;
  address?: string | null;
  role: UserRole;
  isActive?: boolean;
  isManualPendingClaim?: boolean;
  preRegCode?: string | null;
  acceptedTermsAt?: string | null;
  createdAt: string;
  lastLoginAt?: string | null;
}

export interface Tenant {
  id: string;
  profileId: string;
  schoolOrWorkplace: string | null;
  emergencyContactName: string;
  emergencyRelationship?: string | null;
  emergencyContactPhone: string;
  guardianName?: string | null;
  guardianMobile?: string | null;
  createdAt: string;
}

export interface Utility {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

export interface RoomUtilityLink {
  roomId: string;
  utilityId: string;
  utilityName?: string;
  isIncluded: boolean;
  extraFee: number;
}

export type RateBasis = 'per_room' | 'per_head';
export type DormitelleStatus = 'active' | 'archived';

export interface Dormitelle {
  id: string;
  name: string;
  address: string;
  listingType?: ListingType;
  unitRoomId?: string | null;
  propertyCategory: PropertyCategory;
  rateBasis: RateBasis;
  defaultMonthlyRate: number;
  defaultCapacity: number;
  defaultSecurityDeposit: number;
  description: string;
  latitude: number;
  longitude: number;
  photoUrl?: string | null;
  status: DormitelleStatus;
  createdAt: string;
  totalRooms?: number;
  availableRooms?: number;
  fullRooms?: number;
  maintenanceRooms?: number;
  totalBeds?: number;
  occupiedBeds?: number;
  bedsFree?: number;
  waitingCount?: number;
}

export interface Room {
  id: string;
  roomNumber: string;
  title: string;
  dormitelleId?: string | null;
  listingType?: ListingType;
  isUnitRoom?: boolean;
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
  photoUrl: string;
  description: string;
  manualOccupants?: number;
  createdAt: string;
  occupants?: number;
  bedsFree?: number;
  waitingCount?: number;
  utilities?: RoomUtilityLink[];
}

export interface RoomApplication {
  id: string;
  userId: string;
  propertyId?: string | null;
  roomId: string;
  status: ApplicationStatus;
  preferredMoveInDate?: string | null;
  notes?: string | null;
  reason: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  // Joined display fields
  applicantName?: string;
  applicantEmail?: string;
  applicantPhone?: string | null;
  propertyName?: string | null;
  listingType?: ListingType;
  roomNumber?: string;
  roomTitle?: string;
  monthlyRate?: number;
  bedsFree?: number;
}

export interface Lease {
  id: string;
  tenantId: string;
  roomId: string;
  startDate: string;
  endDate: string;
  monthlyRent: number;
  securityDeposit: number;
  status: LeaseStatus;
  moveOutDate?: string | null;
  createdAt: string;
  updatedAt?: string;
  updatedBy?: string;
  // Enriched view fields
  tenantName?: string;
  tenantEmail?: string;
  roomNumber?: string;
  roomTitle?: string;
  propertyCategory?: PropertyCategory;
  roomType?: RoomType;
  buildingName?: string | null;
  roomAddress?: string | null;
  rateBasis?: RateBasis;
  // Cycle & balance fields
  autoBilledSkipBefore?: string;
  daysLived?: number;
  cycleDay?: number;
  completedCycles?: number;
  nextDueDate?: string;
  daysUntilNextCycle?: number;
  cycleAmount?: number;
  totalBilled?: number;
  totalPaid?: number;
  outstandingBalance?: number;
}

export interface MoveOutRequest {
  id: string;
  leaseId: string;
  tenantId: string;
  roomId: string;
  tenantName?: string;
  tenantEmail?: string;
  roomNumber?: string;
  roomTitle?: string;
  plannedMoveOutDate: string;
  reason: string;
  status: MoveOutStatus;
  adminNotes: string | null;
  requestedAt: string;
  reviewedAt: string | null;
}

export interface Occupancy {
  id: string;
  tenantId: string;
  roomId: string;
  leaseId?: string | null;
  startDate: string;
  endDate: string | null;
  createdAt: string;
  tenantName?: string;
  roomNumber?: string;
  roomTitle?: string;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  leaseId: string;
  roomId?: string;
  type?: BillType;
  period?: string;
  rateSnapshot?: number;
  breakdown?: string | null;
  billingMonth: string;
  dueDate: string;
  amountDue: number;
  rentAmount?: number;
  waterAmount?: number;
  electricityAmount?: number;
  otherAmount?: number;
  status: 'issued' | 'void';
  notes: string | null;
  cycleNumber?: number;
  createdAt: string;
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  // Computed fields
  amountPaid: number;
  balance: number;
  paymentStatus: ComputedPaymentStatus;
  verifiedAt?: string | null;
  tenantName?: string;
  tenantId?: string;
  roomNumber?: string;
  allocations?: PaymentAllocation[];
}

export interface ElectricitySplitShare {
  tenantId: string;
  tenantName: string;
  roomId: string;
  occupancyId: string;
  daysStayed: number;
  daysInMonth: number;
  shareAmount: number;
}

export interface ElectricityPeriod {
  id: string;
  roomId: string;
  roomNumber?: string;
  roomTitle?: string;
  period: string;
  inputMode: 'total' | 'meter';
  splitMode: ElectricitySplitMode;
  totalAmount: number;
  prevReading: number | null;
  currReading: number | null;
  ratePerKwh: number | null;
  status: ElectricityPeriodStatus;
  publishedBy: string | null;
  publishedByName?: string | null;
  publishedAt: string | null;
  shares?: ElectricitySplitShare[];
  createdAt: string;
}

export interface RentRunDetailItem {
  tenantId: string;
  tenantName: string;
  amount?: number;
  reason?: string;
}

export interface RentRunLog {
  id: string;
  period: string;
  triggeredBy: 'cron' | 'manual';
  actorId: string;
  actorName: string;
  scopeLabel?: string;
  createdCount: number;
  skippedCount: number;
  creditAppliedTotal: number;
  createdDetails?: RentRunDetailItem[];
  skippedDetails?: RentRunDetailItem[];
  failures: string[];
  createdAt: string;
}

export interface DataIntegrityCheckItem {
  id: string;
  label: string;
  passed: boolean;
  violationCount: number;
  details: string[];
}

export interface DataIntegrityReport {
  checkedAt: string;
  passed: boolean;
  checks: DataIntegrityCheckItem[];
}

export interface AdminTwoFactorStatus {
  enabled: boolean;
  issuer: string;
  accountEmail: string;
}

export interface PaymentAllocation {
  id: string;
  paymentId: string;
  billId: string;
  invoiceNumber?: string;
  amount: number;
  fromCredit?: boolean;
  method?: PaymentMethod;
  referenceNo?: string | null;
  receiptNumber?: string | null;
  paidAt?: string;
  paymentStatus?: 'approved' | 'voided';
  createdAt: string;
}

export type TenantCreditEntryType = 'added' | 'applied' | 'refunded';

export interface TenantCreditEntry {
  id: string;
  tenantId: string;
  paymentId?: string | null;
  amount: number;
  type: TenantCreditEntryType;
  billId?: string | null;
  invoiceNumber?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  notes?: string | null;
  reversed?: boolean;
  reversedAt?: string | null;
  createdAt: string;
}

export interface OcrScanResult {
  ocrText: string;
  ocrAmount: number | null;
  ocrReference: string | null;
  ocrDate: string | null;
  ocrTime: string | null;
  ocrSender: string | null;
  ocrReceiver: string | null;
  ocrConfidence: number;
  scanFailed: boolean;
  source?: 'live_upload' | 'cached_proof' | 'unavailable';
}

export type PaymentOcrFlagCode =
  | 'amount_mismatch'
  | 'wrong_receiver'
  | 'old_receipt'
  | 'could_not_read';

export interface PaymentOcrFlag {
  code: PaymentOcrFlagCode;
  label: string;
  severity: 'warning' | 'danger' | 'info';
  detail: string;
}

export interface Payment {
  id: string;
  tenantId?: string;
  invoiceId: string;
  invoiceNumber?: string;
  tenantName?: string;
  roomNumber?: string;
  amount: number;
  submittedAmount?: number;
  approvedAmount?: number;
  isCorrected?: boolean;
  appliedAmount?: number;
  creditAmount?: number;
  refundedAmount?: number;
  method: PaymentMethod;
  referenceNo: string | null;
  receiptNumber?: string | null;
  paidDate?: string | null;
  paidAt: string;
  recordedBy: string;
  recordedByName?: string;
  status?: 'approved' | 'voided';
  proofId?: string | null;
  notes?: string | null;
  voidedAt?: string | null;
  voidedBy?: string | null;
  voidedByName?: string | null;
  voidReason?: string | null;
  allocations?: PaymentAllocation[];
}

export type PaymentProofStatus = 'pending' | 'approved' | 'rejected';

export interface PaymentProof {
  id: string;
  invoiceId: string | null;
  invoiceNumber?: string;
  tenantId: string;
  tenantName?: string;
  roomNumber?: string;
  amount: number;
  submittedAmount?: number;
  approvedAmount?: number | null;
  isCorrected?: boolean;
  creditSaved?: number;
  method: PaymentMethod;
  referenceNo: string | null;
  paidDate?: string | null;
  proofImageUrl: string | null;
  notes: string | null;
  status: PaymentProofStatus;
  adminNotes: string | null;
  rejectReason?: string | null;
  submittedAt: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt: string | null;
  paymentId?: string | null;
  allocations?: PaymentAllocation[];
  ocrText?: string | null;
  ocrAmount?: number | null;
  ocrReference?: string | null;
  ocrDate?: string | null;
  ocrTime?: string | null;
  ocrSender?: string | null;
  ocrReceiver?: string | null;
  ocrConfidence?: number | null;
  flags?: PaymentOcrFlag[];
}

export interface PaymentMethodConfig {
  id: string;
  code: 'gcash' | 'maya' | 'bank_transfer';
  name: string;
  accountName: string;
  accountNumber: string;
  qrImageUrl: string | null;
  instructions: string;
  isActive: boolean;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actorName: string;
  action:
    | 'payment_submitted'
    | 'payment_approved'
    | 'payment_rejected'
    | 'payment_cash_recorded'
    | 'payment_voided'
    | 'credit_refunded'
    | 'bill_created'
    | 'bill_edited'
    | 'bill_voided'
    | 'payment_method_updated'
    | 'rent_generated'
    | 'electricity_published'
    | 'room_rate_updated'
    | 'admin_2fa_updated';
  entityType:
    | 'payment'
    | 'payment_proof'
    | 'credit'
    | 'bill'
    | 'payment_method'
    | 'electricity_period'
    | 'room'
    | 'rent_run'
    | 'security';
  entityId: string;
  summary: string;
  createdAt: string;
}

export type AnnouncementCategory = 'general' | 'billing' | 'maintenance' | 'rules';
export type AnnouncementAudience = 'public' | 'tenants';

export interface Announcement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  audience?: AnnouncementAudience;
  photoUrl?: string | null;
  isPinned: boolean;
  createdAt: string;
}

export interface MaintenanceTicket {
  id: string;
  tenantId: string;
  roomId: string;
  title: string;
  description: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  photoUrl?: string | null;
  adminNotes: string | null;
  createdAt: string;
  resolvedAt: string | null;
  tenantName?: string;
  roomNumber?: string;
}

export interface ReservationInquiry {
  id: string;
  referenceCode: string;
  inquiryType: InquiryType;
  roomId: string | null;
  roomNumber?: string | null;
  roomTitle?: string | null;
  propertyCategory?: PropertyCategory | null;
  fullName: string;
  email: string;
  phone: string;
  preferredDate: string | null;
  preferredTime: string | null;
  serviceTopic: string | null;
  message: string;
  status: InquiryStatus;
  adminNotes: string | null;
  emailStatus: 'sent_smtp' | 'logged_preview' | 'failed';
  emailRecipient: string;
  createdAt: string;
}

export interface AdminNotification {
  id: string;
  type: 'inquiry' | 'appointment' | 'reservation' | 'application' | 'ticket' | 'payment' | 'move_out';
  title: string;
  body: string;
  referenceId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface TenantNotification {
  id: string;
  tenantId: string;
  title: string;
  body: string;
  receiptNumber?: string | null;
  paymentId?: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface EmailOutboxEntry {
  id: string;
  to: string;
  replyTo: string | null;
  subject: string;
  bodyText: string;
  deliveryMode: 'smtp' | 'preview_log';
  status: 'sent' | 'logged';
  createdAt: string;
}

export interface DashboardKPIs {
  totalRooms: number;
  totalBeds: number;
  occupiedBeds: number;
  vacantBeds: number;
  occupancyRate: number;
  activeLeases: number;
  leasesExpiring30d: number;
  outstandingBalance: number;
  unpaidInvoicesCount: number;
  overdueInvoices: number;
  collectedThisMonth: number;
  openTickets: number;
  pendingInquiries: number;
  pendingApplications: number;
  pendingProofs: number;
  monthlyRevenue: { month: string; amount: number }[];
}

export interface TenantWithDetails {
  tenant: Tenant;
  profile: Profile;
  activeLease: Lease | null;
  leases: Lease[];
  outstandingBalance?: number;
  creditBalance?: number;
  tenantCreditLedger?: TenantCreditEntry[];
  unpaidBillsCount?: number;
  overdueBillsCount?: number;
  accountStatus?: 'Active' | 'Moved out' | 'Registered';
}

export interface PublicInquiryLookup {
  referenceCode: string;
  inquiryType: InquiryType;
  roomNumber: string | null;
  roomTitle: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
  serviceTopic: string | null;
  status: InquiryStatus;
  adminNotes: string | null;
  createdAt: string;
}

export interface AuthSession {
  token: string;
  user: Profile;
  tenant: Tenant | null;
  hasPassword?: boolean;
  envManaged?: boolean;
}

export interface ReportSummary {
  occupancy: {
    totalRooms: number;
    totalBeds: number;
    occupiedBeds: number;
    vacantBeds: number;
    occupancyRate: number;
    rooms: {
      id: string;
      roomNumber: string;
      title: string;
      status: RoomStatus;
      capacity: number;
      occupants: number;
      bedsFree: number;
      monthlyRate: number;
    }[];
  };
  collections: {
    fromDate: string | null;
    toDate: string | null;
    totalCollected: number;
    payments: Payment[];
  };
  unpaidBills: {
    totalUnpaid: number;
    bills: Invoice[];
  };
}
