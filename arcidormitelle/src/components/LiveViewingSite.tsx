import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  Building2,
  CheckCircle2,
  Layers,
  Mail,
  MapPin,
  Megaphone,
  Menu,
  Phone,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  Announcement,
  AnnouncementCategory,
  AuthSession,
  Dormitelle,
  DormitorySettings,
  Lease,
  Profile,
  PropertyCategory,
  Room,
  RoomApplication,
  Tenant,
} from '../types';
import {
  apiRequest,
  categoryLabel,
  formatDatePH,
  formatPeso,
  getProfileMissingFields,
  roomRateSuffix,
  roomTypeLabel,
  todayPH,
} from '../lib/api';
import { getAppName } from '../lib/config';
import studioFallbackImg from '../assets/images/room_studio_type_1796894653173.jpg';
import { BrandMark } from './BrandMark';
import { HouseRulesModal } from './HouseRulesModal';
import { RenterAuthModal } from './RenterAuthModal';
import { StatusBadge, getRoomStatusBadge } from './StatusBadge';

const LOADING_SCREEN_PHOTO =
  '/assets/aistudio/469661145_122149291616326149_8165149234762801256_n__1__5bf53f8b.jpg';
const SAVED_ROOMS_KEY = 'res_saved_room_ids';

function readSavedRoomIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

interface LiveViewingSiteProps {
  renterSession: AuthSession | null;
  initialResetToken?: string | null;
  onClearResetToken?: () => void;
  onRenterSessionChange: (next: AuthSession | null) => void;
  onNavigate: (to: string) => void;
  onSignOutRenter: () => void;
}

export function LiveViewingSite({
  renterSession,
  initialResetToken = null,
  onClearResetToken,
  onRenterSessionChange,
  onNavigate,
}: LiveViewingSiteProps) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [dormitelles, setDormitelles] = useState<Dormitelle[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [settings, setSettings] = useState<DormitorySettings | null>(null);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [savedRoomIds, setSavedRoomIds] = useState<string[]>(readSavedRoomIds);

  // Filters
  const [categoryFilter, setCategoryFilter] = useState<'all' | PropertyCategory>('all');
  const [layoutFilter, setLayoutFilter] = useState<'all' | 'single' | 'double' | 'bedspace'>('all');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Modals
  const [detailModalRoom, setDetailModalRoom] = useState<Room | null>(null);
  const [directoryDormitelleId, setDirectoryDormitelleId] = useState<string | null>(null);
  const [directoryStatusFilter, setDirectoryStatusFilter] = useState<'all' | 'waiting' | 'occupied'>('all');
  const [houseRulesOpen, setHouseRulesOpen] = useState(false);
  const [houseRulesSection, setHouseRulesSection] = useState<'rules' | 'privacy'>('rules');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Auth modal
  const [authModalOpen, setAuthModalOpen] = useState(Boolean(initialResetToken));
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(
    initialResetToken ? 'reset' : 'login'
  );
  const [authModalRoom, setAuthModalRoom] = useState<Room | null>(null);
  const [authModalNext, setAuthModalNext] = useState<'apply' | 'portal' | 'stay'>('stay');

  // Room application flow
  const [applyTargetRoom, setApplyTargetRoom] = useState<Room | null>(null);
  const [applyMoveInDate, setApplyMoveInDate] = useState<string>(todayPH());
  const [applyNotes, setApplyNotes] = useState('');
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyCheckBusy, setApplyCheckBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyProfileMissing, setApplyProfileMissing] = useState<string[] | null>(null);
  const [applySuccessMsg, setApplySuccessMsg] = useState<string | null>(null);

  // Entry loading & welcome screen before entering the main page
  const [showIntroOverlay, setShowIntroOverlay] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const alreadySeen = window.sessionStorage.getItem('res_intro_seen') === '1';
    return !alreadySeen && !initialResetToken;
  });
  const [introClosing, setIntroClosing] = useState(false);

  const dismissIntroOverlay = useCallback(() => {
    if (introClosing || !showIntroOverlay) return;
    setIntroClosing(true);
    try {
      window.sessionStorage.setItem('res_intro_seen', '1');
    } catch {
      // ignore storage errors
    }
    window.setTimeout(() => {
      setShowIntroOverlay(false);
      setIntroClosing(false);
    }, 360);
  }, [introClosing, showIntroOverlay]);

  function toggleSavedRoom(roomId: string) {
    setSavedRoomIds((prev) => {
      const next = prev.includes(roomId)
        ? prev.filter((id) => id !== roomId)
        : [roomId, ...prev];
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(SAVED_ROOMS_KEY, JSON.stringify(next));
      }
      return next;
    });
  }

  const fetchSettings = useCallback(async () => {
    try {
      const res = await apiRequest<{ settings: DormitorySettings }>('/api/public/settings');
      setSettings(res.settings);
    } catch {
      // ignore transient settings error
    }
  }, []);

  const fetchRooms = useCallback(async (isInitial = false) => {
    try {
      const res = await apiRequest<{ rooms: Room[] }>('/api/public/rooms');
      setRooms(res.rooms);
      setRoomsError(null);
    } catch (err) {
      setRoomsError((err as Error).message);
    } finally {
      if (isInitial) setLoadingRooms(false);
    }
  }, []);

  const fetchDormitelles = useCallback(async () => {
    try {
      const res = await apiRequest<{ dormitelles: Dormitelle[] }>('/api/public/dormitelles');
      setDormitelles(res.dormitelles || []);
    } catch {
      // ignore transient dormitelles error
    }
  }, []);

  const fetchAnnouncements = useCallback(async () => {
    try {
      const res = await apiRequest<{ announcements: Announcement[] }>('/api/public/announcements');
      setAnnouncements(res.announcements);
    } catch {
      // keep existing notices if transient error
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
    void fetchRooms(true);
    void fetchDormitelles();
    void fetchAnnouncements();
  }, [fetchSettings, fetchRooms, fetchDormitelles, fetchAnnouncements]);

  useEffect(() => {
    if (initialResetToken) {
      setAuthModalMode('reset');
      setAuthModalOpen(true);
    }
  }, [initialResetToken]);

  useEffect(() => {
    const es = new EventSource('/api/public/live');
    const handleRoomsUpdated = () => {
      void fetchRooms(false);
      void fetchDormitelles();
    };
    const handleAnnouncementsUpdated = () => void fetchAnnouncements();
    const handleSettingsUpdated = () => void fetchSettings();

    es.addEventListener('rooms_updated', handleRoomsUpdated);
    es.addEventListener('announcements_updated', handleAnnouncementsUpdated);
    es.addEventListener('settings_updated', handleSettingsUpdated);

    return () => {
      es.removeEventListener('rooms_updated', handleRoomsUpdated);
      es.removeEventListener('announcements_updated', handleAnnouncementsUpdated);
      es.removeEventListener('settings_updated', handleSettingsUpdated);
      es.close();
    };
  }, [fetchRooms, fetchDormitelles, fetchAnnouncements, fetchSettings]);

  const filteredRooms = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rooms.filter((r) => {
      if (r.status === 'closed') return false;
      if (categoryFilter !== 'all' && r.propertyCategory !== categoryFilter) return false;
      if (layoutFilter === 'bedspace') {
        if (r.roomType !== 'bedspace' && r.roomType !== 'quad') return false;
      } else if (layoutFilter !== 'all' && r.roomType !== layoutFilter) {
        return false;
      }
      if (onlyAvailable && (r.status !== 'operational' || (r.bedsFree ?? 0) <= 0)) return false;
      if (q) {
        const hay = `${r.roomNumber} ${r.title} ${r.buildingName || ''} ${r.address} ${r.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rooms, categoryFilter, layoutFilter, onlyAvailable, searchTerm]);

  const dormitelleEntries = useMemo(() => {
    return dormitelles
      .filter((d) => d.status === 'active' && d.listingType !== 'unit')
      .map((dorm) => {
        const belongsToDorm = (r: Room) =>
          r.dormitelleId === dorm.id || (!r.dormitelleId && r.buildingName === dorm.name);

        const allRooms = rooms
          .filter((r) => r.status !== 'closed' && belongsToDorm(r))
          .sort((a, b) => a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));

        const matchingRooms = filteredRooms
          .filter(belongsToDorm)
          .sort((a, b) => a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));

        const totalRooms = allRooms.length;
        const totalBedsFree = allRooms
          .filter((r) => r.status === 'operational')
          .reduce((sum, r) => sum + (r.bedsFree ?? 0), 0);
        const availableRooms = allRooms.filter(
          (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
        ).length;
        const fullRooms = allRooms.filter(
          (r) => r.status === 'operational' && (r.bedsFree ?? 0) <= 0
        ).length;
        const waitingApplicants = allRooms.reduce((sum, r) => sum + (r.waitingCount ?? 0), 0);
        const minRate =
          allRooms.length > 0 ? Math.min(...allRooms.map((r) => r.monthlyRate)) : 0;
        const allPerHead =
          allRooms.length > 0
            ? allRooms.every((r) => r.rateBasis === 'per_head')
            : true;
        const roomWithPhoto = allRooms.find((r) => Boolean(r.photoUrl));
        const coverPhoto =
          dorm.photoUrl ||
          roomWithPhoto?.photoUrl ||
          (dorm.propertyCategory === 'studio_type'
            ? '/src/assets/images/room_studio_type_1796894653173.jpg'
            : '/src/assets/images/room_quad_bunk_1796894655910.jpg');

        return {
          dorm,
          allRooms,
          matchingRooms,
          totalRooms,
          totalBedsFree,
          availableRooms,
          fullRooms,
          waitingApplicants,
          minRate,
          allPerHead,
          coverPhoto,
        };
      });
  }, [dormitelles, rooms, filteredRooms]);

  const visibleDormitelles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return dormitelleEntries.filter((entry) => {
      if (entry.allRooms.length > 0) {
        return entry.matchingRooms.length > 0;
      }
      if (onlyAvailable) return false;
      if (categoryFilter !== 'all' && entry.dorm.propertyCategory !== categoryFilter) return false;
      if (layoutFilter !== 'all') return false;
      if (q) {
        const hay = `${entry.dorm.name} ${entry.dorm.address} ${entry.dorm.description} ${categoryLabel(
          entry.dorm.propertyCategory
        )}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dormitelleEntries, categoryFilter, layoutFilter, onlyAvailable, searchTerm]);

  const standaloneFilteredRooms = useMemo(() => {
    const groupedIds = new Set<string>();
    for (const entry of dormitelleEntries) {
      for (const r of entry.allRooms) groupedIds.add(r.id);
    }
    return filteredRooms.filter((r) => !groupedIds.has(r.id));
  }, [filteredRooms, dormitelleEntries]);

  const hasActiveFilters =
    categoryFilter !== 'all' || layoutFilter !== 'all' || onlyAvailable || searchTerm.trim().length > 0;

  const activeDirectoryEntry = useMemo(() => {
    if (!directoryDormitelleId) return null;
    return dormitelleEntries.find((entry) => entry.dorm.id === directoryDormitelleId) ?? null;
  }, [dormitelleEntries, directoryDormitelleId]);

  const directoryRoomList = useMemo(() => {
    if (!activeDirectoryEntry) return [];
    const baseRooms = hasActiveFilters ? activeDirectoryEntry.matchingRooms : activeDirectoryEntry.allRooms;
    return baseRooms.filter((r) => {
      const isOpen = r.status === 'operational' && (r.bedsFree ?? 0) > 0;
      if (directoryStatusFilter === 'waiting') return isOpen;
      if (directoryStatusFilter === 'occupied') return !isOpen;
      return true;
    });
  }, [activeDirectoryEntry, directoryStatusFilter, hasActiveFilters]);

  const stats = useMemo(() => {
    const openRooms = rooms.filter((r) => r.status !== 'closed');
    const availableRoomsCount = openRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
    ).length;
    const totalBedsFree = openRooms
      .filter((r) => r.status === 'operational')
      .reduce((sum, r) => sum + (r.bedsFree || 0), 0);
    const studioRooms = openRooms.filter((r) => r.propertyCategory === 'studio_type');
    const studioTotalCount = studioRooms.length;
    const studioAvailableCount = studioRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
    ).length;
    const dormitoryRooms = openRooms.filter((r) => r.propertyCategory === 'boarding_house');
    const dormitoryTotalCount = dormitoryRooms.length;
    const dormitoryAvailableCount = dormitoryRooms.filter(
      (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
    ).length;
    const minRate = openRooms.length > 0 ? Math.min(...openRooms.map((r) => r.monthlyRate)) : 0;
    return {
      totalOpenRooms: openRooms.length,
      availableRoomsCount,
      totalBedsFree,
      studioTotalCount,
      studioAvailableCount,
      dormitoryTotalCount,
      dormitoryAvailableCount,
      minRate,
    };
  }, [rooms]);

  function openHouseRules(section: 'rules' | 'privacy' = 'rules') {
    setHouseRulesSection(section);
    setHouseRulesOpen(true);
  }

  function openRenterAuth(
    mode: 'login' | 'register' | 'forgot' | 'reset',
    room: Room | null = null,
    next: 'apply' | 'portal' | 'stay' = 'stay'
  ) {
    setAuthModalMode(mode);
    setAuthModalRoom(room);
    setAuthModalNext(next);
    setAuthModalOpen(true);
  }

  const checkAndStartApply = useCallback(async (room: Room, activeSession: AuthSession) => {
    setApplyError(null);
    setApplyProfileMissing(null);
    setApplySuccessMsg(null);
    setApplyCheckBusy(true);
    try {
      const [overview, appsRes] = await Promise.all([
        apiRequest<{
          profile?: Profile | null;
          tenant: Tenant | null;
          leases?: Lease[];
        }>('/api/tenant/overview', { token: activeSession.token }),
        apiRequest<{ applications: RoomApplication[] }>('/api/applications', {
          token: activeSession.token,
        }),
      ]);

      const hasActiveLease = (overview.leases || []).some((l) => l.status === 'active');
      if (hasActiveLease) {
        setApplyError('You already have an active room stay.');
        return;
      }

      const pendingApp = (appsRes.applications || []).find((a) => a.status === 'pending');
      if (pendingApp) {
        setApplyError(
          `You already have a pending application for Room ${pendingApp.roomNumber || 'selected'}. Cancel it in My application before applying again.`
        );
        return;
      }

      const missing = getProfileMissingFields(overview.profile || activeSession.user, overview.tenant);
      if (missing.length > 0) {
        setApplyProfileMissing(missing);
        return;
      }

      setApplyTargetRoom(room);
      setApplyMoveInDate(todayPH());
      setApplyNotes('');
      setApplyConfirmOpen(true);
    } catch (err) {
      setApplyError((err as Error).message);
    } finally {
      setApplyCheckBusy(false);
    }
  }, []);

  function handleApplyClick(room: Room) {
    if (room.status !== 'operational' || (room.bedsFree ?? 0) <= 0) return;
    setApplyError(null);
    setApplyProfileMissing(null);
    setApplySuccessMsg(null);
    if (!renterSession) {
      openRenterAuth('login', room, 'apply');
      return;
    }
    void checkAndStartApply(room, renterSession);
  }

  async function submitApplicationConfirmed() {
    if (!renterSession || !applyTargetRoom) return;
    setApplyBusy(true);
    setApplyError(null);
    try {
      await apiRequest('/api/applications', {
        method: 'POST',
        token: renterSession.token,
        body: {
          propertyId: applyTargetRoom.dormitelleId || undefined,
          roomId: applyTargetRoom.id,
          preferredMoveInDate: applyMoveInDate || todayPH(),
          notes: applyNotes.trim() || null,
        },
      });
      setApplyConfirmOpen(false);
      setDetailModalRoom(null);
      setApplySuccessMsg(`Application submitted for Room ${applyTargetRoom.roomNumber}.`);
      setApplyTargetRoom(null);
      void fetchRooms(false);
    } catch (err) {
      setApplyError((err as Error).message);
    } finally {
      setApplyBusy(false);
    }
  }

  const businessName = settings?.businessName || getAppName();
  const rawAddress = (settings?.address || '').trim();
  const businessAddress =
    rawAddress === 'Residence Address Not Configured' ? '' : rawAddress;
  const businessEmail = (settings?.email || '').trim();
  const businessPhone = (settings?.contactNumber || '').trim();

  return (
    <div className="bg-ui-canvas flex min-h-screen flex-col pb-16 text-[#3B2A22] md:pb-0">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#EBE1D4] bg-[#FBF8F3]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-[72px] max-w-7xl items-center justify-between gap-4 px-4 sm:h-20 sm:px-6 lg:px-8">
          <a href="#top" className="shrink-0">
            <BrandMark variant="horizontal" />
          </a>

          <nav className="hidden items-center gap-7 text-[15px] font-medium text-[#3B2A22] md:flex">
            <a href="#top" className="whitespace-nowrap hover:text-[#8A6249]">
              Home
            </a>
            <a href="#rooms" className="whitespace-nowrap hover:text-[#8A6249]">
              Rooms
            </a>
            <a href="#announcements" className="whitespace-nowrap hover:text-[#8A6249]">
              Announcements
            </a>
            <a href="#contact" className="whitespace-nowrap hover:text-[#8A6249]">
              Contact
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            {renterSession ? (
              <button
                type="button"
                onClick={() => onNavigate('/portal')}
                className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
              >
                {renterSession.user.avatarUrl ? (
                  <img
                    src={renterSession.user.avatarUrl}
                    alt="Profile"
                    referrerPolicy="no-referrer"
                    className="h-5 w-5 rounded-full object-cover"
                  />
                ) : (
                  <UserCheck className="h-4 w-4" />
                )}
                Dashboard
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openRenterAuth('login', null, 'portal')}
                className="inline-flex min-h-[42px] items-center justify-center whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-5 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
              >
                Log in
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle menu"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] md:hidden"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="flex flex-col gap-1 border-t border-[#EBE1D4] bg-white px-4 py-3 md:hidden">
            <a
              href="#top"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center text-[15px] font-medium text-[#3B2A22]"
            >
              Home
            </a>
            <a
              href="#rooms"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center text-[15px] font-medium text-[#3B2A22]"
            >
              Rooms
            </a>
            <a
              href="#announcements"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center text-[15px] font-medium text-[#3B2A22]"
            >
              Announcements
            </a>
            <a
              href="#contact"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center text-[15px] font-medium text-[#3B2A22]"
            >
              Contact
            </a>
          </div>
        )}
      </header>

      <main id="top" className="flex-1">
        {/* Global Application Success Banner */}
        {applySuccessMsg && (
          <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6 lg:px-8">
            <div className="flex flex-col justify-between gap-3 rounded-[16px] border border-[#D2DEC0] bg-[#E3EAD3] p-4 text-[15px] text-[#3B2A22] sm:flex-row sm:items-center">
              <div className="flex items-center gap-2.5 font-medium">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-[#3B2A22]" />
                <span>{applySuccessMsg}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('/portal?tab=applications')}
                  className="rounded-[10px] bg-[#3B2A22] px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-[#2D201A]"
                >
                  View my application
                </button>
                <button
                  type="button"
                  onClick={() => setApplySuccessMsg(null)}
                  aria-label="Dismiss notification"
                  className="rounded-[10px] p-1.5 text-[#3B2A22] hover:bg-white/60"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Entry Loading Screen */}
        {showIntroOverlay && (
          <div
            role="button"
            tabIndex={0}
            aria-label={`Enter ${businessName}`}
            onClick={dismissIntroOverlay}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                dismissIntroOverlay();
              }
            }}
            className={`res-intro-overlay fixed inset-0 z-50 flex cursor-pointer items-center justify-center overflow-hidden bg-[#3B2A22] p-5 sm:p-8 ${
              introClosing ? 'res-intro-overlay-closing' : ''
            }`}
          >
            <img
              src={settings?.heroPhotoUrl || LOADING_SCREEN_PHOTO}
              alt={businessName}
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = LOADING_SCREEN_PHOTO;
              }}
              className="absolute inset-0 h-full w-full object-cover object-center"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#3B2A22]/55 via-[#3B2A22]/45 to-[#3B2A22]/75" />

            <div className="res-intro-rise relative z-10 flex w-full max-w-sm flex-col items-center gap-6 rounded-[20px] border border-[#EBE1D4] bg-white/95 px-8 py-9 text-center shadow-xl backdrop-blur-md">
              <BrandMark variant="horizontal" className="justify-center [&_img]:h-14 sm:[&_img]:h-16" />

              <span className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#D49A5A] px-6 py-2.5 text-[15px] font-semibold text-[#3B2A22] transition-colors hover:bg-[#C78A49]">
                {loadingRooms ? 'Loading...' : 'Enter'}
                <ArrowRight className="h-4 w-4" />
              </span>
            </div>
          </div>
        )}

        {/* Hero Section on Light Milk Background */}
        <section className="bg-[#FBF8F3] pb-10 pt-8 sm:pb-14 sm:pt-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            {(() => {
              const heroPhotoUrl = (settings?.heroPhotoUrl || '').trim();
              return (
                <div
                  className={
                    heroPhotoUrl
                      ? 'grid grid-cols-1 items-center gap-8 lg:grid-cols-12'
                      : 'mx-auto max-w-4xl text-center'
                  }
                >
                  <div
                    className={`flex flex-col justify-center space-y-5 ${
                      heroPhotoUrl ? 'lg:col-span-7' : 'items-center'
                    }`}
                  >
                    {businessAddress && (
                      <div className="inline-flex w-fit items-center gap-2 rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-3 py-1 text-[13px] font-medium text-[#3B2A22]">
                        <MapPin className="h-3.5 w-3.5 text-[#8A6249]" />
                        {businessAddress}
                      </div>
                    )}
                    <h1 className="font-display text-[42px] font-semibold leading-[1.06] tracking-tight text-balance text-[#3B2A22] sm:text-[54px] lg:text-[64px]">
                      Rooms &amp; Studios
                    </h1>
                    <p className="max-w-xl text-[16px] leading-relaxed text-[#3B2A22]">
                      Transparent monthly rates and live room availability.
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <a
                        href="#rooms"
                        className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-[10px] bg-[#D49A5A] px-6 py-2.5 text-[15px] font-semibold text-[#3B2A22] hover:bg-[#C78A49]"
                      >
                        View rooms
                        <ArrowRight className="h-4 w-4" />
                      </a>
                      <a
                        href="#contact"
                        className="inline-flex min-h-[46px] items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white px-5 py-2.5 text-[15px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                      >
                        Contact &amp; rules
                      </a>
                    </div>
                  </div>

                  {heroPhotoUrl && (
                    <div className="lg:col-span-5">
                      <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white p-2">
                        <img
                          src={heroPhotoUrl}
                          alt={`${businessName} property view`}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = studioFallbackImg;
                          }}
                          className="h-64 w-full rounded-[12px] object-cover sm:h-80 lg:h-[340px]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Search Bar Integrated Over the Hero */}
            <div className="relative z-10 mt-8 rounded-[16px] border border-[#EBE1D4] bg-white p-3 sm:p-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="relative md:col-span-6">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8A6249]" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search room number, dormitory, or street..."
                    aria-label="Search rooms"
                    className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] py-2 pl-10 pr-3 text-[15px] text-[#3B2A22] placeholder:text-[#8A6249]/80 focus:border-[#3B2A22] focus:bg-white focus:outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <select
                    aria-label="Filter by property category"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value as 'all' | PropertyCategory)}
                    className="min-h-[44px] w-full rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-3 py-2 text-[15px] font-medium text-[#3B2A22] focus:border-[#3B2A22] focus:bg-white focus:outline-none"
                  >
                    <option value="all">All categories</option>
                    <option value="studio_type">Studio Type</option>
                    <option value="boarding_house">Dormitory</option>
                  </select>
                </div>
                <div className="md:col-span-3">
                  <a
                    href="#rooms"
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                  >
                    Find rooms
                  </a>
                </div>
              </div>
            </div>

            {/* Unified Latte Stats Strip */}
            <div className="mt-4 grid grid-cols-2 divide-y divide-[#EBE1D4] overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="px-5 py-4">
                <div className="text-[13px] font-medium text-[#3B2A22]">Available rooms</div>
                <div className="mt-1 whitespace-nowrap font-mono text-[24px] font-medium tabular-nums text-[#3B2A22]">
                  {stats.availableRoomsCount}
                </div>
                <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#8A6249]">
                  {stats.totalBedsFree} beds free
                </div>
              </div>
              <div className="border-l border-[#EBE1D4] px-5 py-4 sm:border-l-0">
                <div className="text-[13px] font-medium text-[#3B2A22]">Dormitory</div>
                <div className="mt-1 whitespace-nowrap font-mono text-[24px] font-medium tabular-nums text-[#3B2A22]">
                  {stats.dormitoryTotalCount === 0 ? '0' : stats.dormitoryAvailableCount}
                </div>
                <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#8A6249]">
                  {stats.dormitoryTotalCount === 0
                    ? 'No rooms'
                    : `of ${stats.dormitoryTotalCount} ${
                        stats.dormitoryTotalCount === 1 ? 'room' : 'rooms'
                      }`}
                </div>
              </div>
              <div className="px-5 py-4">
                <div className="text-[13px] font-medium text-[#3B2A22]">Studio Type</div>
                <div className="mt-1 whitespace-nowrap font-mono text-[24px] font-medium tabular-nums text-[#3B2A22]">
                  {stats.studioTotalCount === 0 ? '0' : stats.studioAvailableCount}
                </div>
                <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#8A6249]">
                  {stats.studioTotalCount === 0
                    ? 'No studios'
                    : `of ${stats.studioTotalCount} ${
                        stats.studioTotalCount === 1 ? 'studio' : 'studios'
                      }`}
                </div>
              </div>
              <div className="border-l border-[#EBE1D4] px-5 py-4 sm:border-l-0">
                <div className="text-[13px] font-medium text-[#3B2A22]">Rates start at</div>
                <div className="mt-1 whitespace-nowrap font-mono text-[24px] font-medium tabular-nums text-[#3B2A22]">
                  {stats.minRate > 0 ? formatPeso(stats.minRate) : '—'}
                </div>
                <div className="mt-0.5 text-[13px] text-[#8A6249]">Monthly</div>
              </div>
            </div>
          </div>
        </section>

        {/* Rooms Catalogue */}
        <section id="rooms" className="border-t border-[#EBE1D4] bg-[#FBF8F3] py-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-6 flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div>
                <h2 className="font-display text-[32px] font-semibold leading-tight text-[#3B2A22]">
                  Rooms &amp; Listings
                </h2>
                <p className="mt-1 text-[15px] text-[#3B2A22]">
                  Choose a property category or room type to view exact monthly rates, inclusions, and apply.
                </p>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter('all');
                    setLayoutFilter('all');
                    setOnlyAvailable(false);
                    setSearchTerm('');
                  }}
                  className="self-start rounded-[10px] border border-[#EBE1D4] bg-white px-3.5 py-2 text-[13px] font-semibold text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22] md:self-auto"
                >
                  Reset all filters
                </button>
              )}
            </div>

            {/* Filters Panel */}
            <div className="mb-8 space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-4 sm:p-5">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div>
                  <div className="mb-1.5 text-[13px] font-semibold text-[#3B2A22]">Property category</div>
                  <div className="grid grid-cols-3 gap-1 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'studio_type', label: 'Studio Type' },
                        { id: 'boarding_house', label: 'Dormitory' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setCategoryFilter(item.id)}
                        className={`min-h-[38px] rounded-[99px] px-3 py-1.5 text-[13px] font-semibold whitespace-nowrap transition-colors ${
                          categoryFilter === item.id
                            ? 'bg-white text-[#3B2A22]'
                            : 'text-[#3B2A22] hover:bg-white/50'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 text-[13px] font-semibold text-[#3B2A22]">Room type</div>
                  <div className="grid grid-cols-2 gap-1 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1 sm:grid-cols-4">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'single', label: 'Single room' },
                        { id: 'double', label: 'Double suite' },
                        { id: 'bedspace', label: 'Bedspacer' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setLayoutFilter(item.id)}
                        className={`min-h-[38px] rounded-[99px] px-3 py-1.5 text-[13px] font-semibold whitespace-nowrap transition-colors ${
                          layoutFilter === item.id
                            ? 'bg-white text-[#3B2A22]'
                            : 'text-[#3B2A22] hover:bg-white/50'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EBE1D4] pt-4">
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] px-3.5 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]">
                  <input
                    type="checkbox"
                    checked={onlyAvailable}
                    onChange={(e) => setOnlyAvailable(e.target.checked)}
                    className="h-4 w-4 accent-[#3B2A22]"
                  />
                  <span>Available beds only</span>
                </label>

                {savedRoomIds.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-3 py-1 text-[13px] font-medium text-[#3B2A22]">
                    <Bookmark className="h-3.5 w-3.5 fill-current text-[#8A6249]" />
                    <span className="font-mono">{savedRoomIds.length}</span> saved room
                    {savedRoomIds.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>
            </div>

            {roomsError && (
              <div className="mb-6 rounded-[16px] border border-[#E6BFB1] bg-[#F3D6CC] p-4 text-[15px] text-[#3B2A22]">
                {roomsError}
              </div>
            )}

            {/* Dormitelle Directory Cards */}
            {!loadingRooms &&
              visibleDormitelles.map((entry) => {
                const shownRooms = hasActiveFilters ? entry.matchingRooms : entry.allRooms;
                const shownCount = shownRooms.length;
                const shownBedsFree = shownRooms
                  .filter((r) => r.status === 'operational')
                  .reduce((sum, r) => sum + (r.bedsFree ?? 0), 0);
                const shownAvailableRooms = shownRooms.filter(
                  (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
                ).length;
                const shownFullRooms = shownRooms.filter(
                  (r) => r.status === 'operational' && (r.bedsFree ?? 0) <= 0
                ).length;
                const hasRooms = entry.totalRooms > 0;
                return (
                  <div
                    key={entry.dorm.id}
                    className="mb-8 overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white"
                  >
                    <div className="grid grid-cols-1 items-stretch lg:grid-cols-12">
                      <div className="relative min-h-[200px] overflow-hidden bg-[#F3EADF] lg:col-span-5 lg:min-h-[240px] lg:max-h-[320px]">
                        <img
                          src={entry.coverPhoto}
                          alt={`${entry.dorm.name} rooms in ${entry.dorm.address}`}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = studioFallbackImg;
                          }}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="flex flex-col justify-between gap-4 p-6 lg:col-span-7">
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-[#3B2A22]">
                              <span className="rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold">
                                {categoryLabel(entry.dorm.propertyCategory)}
                              </span>
                              <span>{entry.dorm.address}</span>
                            </div>
                            {hasRooms ? (
                              <StatusBadge
                                label={`${shownBedsFree} beds free`}
                                tone={shownBedsFree > 0 ? 'success' : 'neutral'}
                              />
                            ) : (
                              <StatusBadge label="No rooms" tone="neutral" />
                            )}
                          </div>
                          <h3 className="mt-2 font-display text-[22px] font-semibold text-[#3B2A22]">
                            {entry.dorm.name}
                          </h3>
                          <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                            {entry.dorm.description ||
                              (hasRooms
                                ? 'Open the room directory to check live bed availability and apply.'
                                : 'Rooms for this dormitory will appear here once added by management.')}
                          </p>
                        </div>

                        <div className="flex flex-col justify-between gap-4 border-t border-[#EBE1D4] pt-4 sm:flex-row sm:items-center">
                          <div className="grid grid-cols-3 gap-5">
                            <div>
                              <div className="text-[13px] text-[#8A6249]">
                                {entry.allPerHead ? 'From / head' : 'From / mo'}
                              </div>
                              <div className="font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                                {hasRooms ? formatPeso(entry.minRate) : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[13px] text-[#8A6249]">Available</div>
                              <div className="font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                                {shownAvailableRooms}
                              </div>
                            </div>
                            <div>
                              <div className="text-[13px] text-[#8A6249]">Full</div>
                              <div className="font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                                {shownFullRooms}
                              </div>
                            </div>
                          </div>

                          {hasRooms ? (
                            <button
                              type="button"
                              onClick={() => {
                                setDirectoryStatusFilter('all');
                                setDirectoryDormitelleId(entry.dorm.id);
                              }}
                              className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
                            >
                              <Layers className="h-4 w-4" />
                              View {shownCount} {shownCount === 1 ? 'room' : 'rooms'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled
                              className="inline-flex min-h-[42px] shrink-0 cursor-not-allowed items-center justify-center whitespace-nowrap rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-4 py-2 text-[13px] font-semibold text-[#8A6249]"
                            >
                              No rooms yet
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

            {loadingRooms ? (
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-80 animate-pulse rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF]" />
                ))}
              </div>
            ) : visibleDormitelles.length === 0 && standaloneFilteredRooms.length === 0 ? (
              <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-10 text-center">
                <p className="text-[15px] font-medium text-[#3B2A22]">
                  {rooms.length === 0 && dormitelles.filter((d) => d.status === 'active').length === 0 && !hasActiveFilters
                    ? 'No rooms listed yet.'
                    : categoryFilter === 'studio_type' &&
                      !searchTerm.trim() &&
                      layoutFilter === 'all' &&
                      !onlyAvailable
                    ? 'No Studio Type rooms available yet.'
                    : categoryFilter === 'boarding_house' &&
                      !searchTerm.trim() &&
                      layoutFilter === 'all' &&
                      !onlyAvailable
                    ? 'No Dormitory rooms available yet.'
                    : 'No rooms match your selected filters.'}
                </p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter('all');
                      setLayoutFilter('all');
                      setOnlyAvailable(false);
                      setSearchTerm('');
                    }}
                    className="mt-3 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            ) : standaloneFilteredRooms.length > 0 ? (
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
                {standaloneFilteredRooms.map((room) => {
                  const badge = getRoomStatusBadge(room.status, room.bedsFree ?? 0);
                  const includedUtils = (room.utilities || []).filter((u) => u.isIncluded);
                  const isSaved = savedRoomIds.includes(room.id);
                  return (
                    <article
                      key={room.id}
                      className="flex flex-col justify-between overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white"
                    >
                      <div>
                        <div className="relative aspect-[4/3] bg-[#F3EADF]">
                          <img
                            src={room.photoUrl || studioFallbackImg}
                            alt={`${room.title} (${room.roomNumber})`}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = studioFallbackImg;
                            }}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => toggleSavedRoom(room.id)}
                            aria-label={isSaved ? 'Remove from saved rooms' : 'Save room'}
                            className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-[99px] border border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]"
                          >
                            <Bookmark className={`h-4 w-4 ${isSaved ? 'fill-[#D49A5A] text-[#3B2A22]' : 'text-[#8A6249]'}`} />
                          </button>
                        </div>

                        <div className="p-5">
                          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold text-[#3B2A22]">
                                {roomTypeLabel(room.roomType)}
                              </span>
                              <span className="rounded-[99px] border border-[#EBE1D4] bg-[#FBF8F3] px-2.5 py-0.5 font-mono text-[12px] font-medium text-[#3B2A22]">
                                {room.roomNumber}
                              </span>
                            </div>
                            <StatusBadge label={badge.label} tone={badge.tone} />
                          </div>

                          <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                            {room.title}
                          </h3>
                          <p className="mt-1.5 line-clamp-2 text-[15px] leading-relaxed text-[#3B2A22]">
                            {room.description}
                          </p>

                          <div className="mt-3 flex items-center gap-1.5 text-[13px] text-[#3B2A22]">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#8A6249]" />
                            <span className="truncate">{room.address}</span>
                          </div>

                          {includedUtils.length > 0 && (
                            <div className="mt-3 truncate border-t border-[#EBE1D4] pt-3 text-[13px] text-[#3B2A22]">
                              <span className="font-semibold">Included:</span>{' '}
                              {includedUtils.map((u) => u.utilityName).join(', ')}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 border-t border-[#EBE1D4] bg-[#FBF8F3] px-5 py-4">
                        <div>
                          <div className="font-mono text-[18px] font-medium tabular-nums text-[#3B2A22]">
                            {formatPeso(room.monthlyRate)}
                            <span className="font-sans text-[13px] font-normal text-[#8A6249]">
                              {' '}
                              {roomRateSuffix(room)}
                            </span>
                          </div>
                          <div className="font-mono text-[13px] tabular-nums text-[#3B2A22]">
                            {room.bedsFree ?? 0} of {room.capacity} free
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setApplyError(null);
                            setApplyProfileMissing(null);
                            setDetailModalRoom(room);
                          }}
                          className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#2D201A]"
                        >
                          View details
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}
          </div>
        </section>

        {/* Contact, House Rules & Announcements */}
        <section id="announcements" className="border-t border-[#EBE1D4] bg-[#FBF8F3] py-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-6">
              <h2 className="font-display text-[32px] font-semibold leading-tight text-[#3B2A22]">
                Announcements &amp; Contact
              </h2>
              <p className="mt-1 text-[15px] text-[#3B2A22]">
                Property notices, visiting hours, and direct resident desk contact information.
              </p>
            </div>

            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              {/* Contact & House Rules */}
              <div
                id="contact"
                className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white lg:col-span-5"
              >
                <div className="border-b border-[#EBE1D4] px-6 py-4">
                  <h3 className="font-display text-[22px] font-semibold text-[#3B2A22]">
                    Contact &amp; house rules
                  </h3>
                </div>

                {(businessAddress || businessPhone || businessEmail) && (
                  <dl className="divide-y divide-[#EBE1D4] border-b border-[#EBE1D4] px-6 text-[15px]">
                    {businessAddress && (
                      <div className="flex items-start gap-3 py-3.5">
                        <MapPin className="mt-1 h-4 w-4 shrink-0 text-[#8A6249]" />
                        <div className="min-w-0">
                          <dt className="text-[13px] font-medium text-[#8A6249]">Address</dt>
                          <dd className="mt-0.5 text-[#3B2A22]">{businessAddress}</dd>
                        </div>
                      </div>
                    )}
                    {businessPhone && (
                      <div className="flex items-start gap-3 py-3.5">
                        <Phone className="mt-1 h-4 w-4 shrink-0 text-[#8A6249]" />
                        <div className="min-w-0">
                          <dt className="text-[13px] font-medium text-[#8A6249]">Mobile</dt>
                          <dd className="mt-0.5">
                            <a
                              href={`tel:${businessPhone.replace(/\s+/g, '')}`}
                              className="font-mono tabular-nums text-[#3B2A22] hover:text-[#8A6249] hover:underline"
                            >
                              {businessPhone}
                            </a>
                          </dd>
                        </div>
                      </div>
                    )}
                    {businessEmail && (
                      <div className="flex items-start gap-3 py-3.5">
                        <Mail className="mt-1 h-4 w-4 shrink-0 text-[#8A6249]" />
                        <div className="min-w-0">
                          <dt className="text-[13px] font-medium text-[#8A6249]">Email</dt>
                          <dd className="mt-0.5">
                            <a
                              href={`mailto:${businessEmail}`}
                              className="text-[#3B2A22] hover:text-[#8A6249] hover:underline"
                            >
                              {businessEmail}
                            </a>
                          </dd>
                        </div>
                      </div>
                    )}
                  </dl>
                )}

                <div className="px-6 py-4">
                  <div className="mb-2.5 text-[13px] font-semibold text-[#8A6249]">House rules</div>
                  <ol className="space-y-2 text-[15px] leading-relaxed text-[#3B2A22]">
                    {(
                      settings?.houseRules ||
                      '1. Quiet hours run 10:00 PM to 6:00 AM.\n2. Visitors are welcome in common areas from 8:00 AM to 8:00 PM.\n3. Guest records follow the Data Privacy Act of 2012 (RA 10173).'
                    )
                      .split(/\r?\n/)
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((line, index) => {
                        const cleanLine = line.replace(/^\d+[.)]\s*/, '');
                        return (
                          <li key={index} className="flex items-baseline gap-2.5">
                            <span className="font-mono text-[13px] font-medium tabular-nums text-[#8A6249]">
                              {String(index + 1).padStart(2, '0')}
                            </span>
                            <span>{cleanLine}</span>
                          </li>
                        );
                      })}
                  </ol>
                </div>

                <div className="border-t border-[#EBE1D4] bg-[#FBF8F3] px-6 py-4">
                  <button
                    type="button"
                    onClick={() => openHouseRules('rules')}
                    className="inline-flex min-h-[42px] w-full items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-semibold text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    Read Occupancy Agreement &amp; Rules
                  </button>
                </div>
              </div>

              {/* Public Announcements */}
              <div className="overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white lg:col-span-7">
                <div className="flex items-center justify-between border-b border-[#EBE1D4] px-6 py-4">
                  <div className="flex items-center gap-2.5">
                    <Megaphone className="h-4 w-4 text-[#8A6249]" />
                    <h3 className="font-display text-[22px] font-semibold text-[#3B2A22]">
                      Announcements
                    </h3>
                  </div>
                </div>
                <div className="divide-y divide-[#EBE1D4]">
                  {announcements.length === 0 ? (
                    <div className="p-8 text-center text-[15px] text-[#3B2A22]">
                      No public announcements right now.
                    </div>
                  ) : (
                    announcements.slice(0, 5).map((notice) => {
                      const catLabels: Record<AnnouncementCategory, string> = {
                        general: 'General',
                        billing: 'Billing',
                        maintenance: 'Maintenance',
                        rules: 'House rules',
                      };
                      return (
                        <div key={notice.id} className="space-y-1.5 p-6">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                            <span className="rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold text-[#3B2A22]">
                              {catLabels[notice.category]}
                              {notice.isPinned ? ' · Pinned' : ''}
                            </span>
                            <span className="font-mono tabular-nums text-[#8A6249]">
                              {formatDatePH(notice.createdAt)}
                            </span>
                          </div>
                          <h4 className="font-display text-[20px] font-semibold text-[#3B2A22]">
                            {notice.title}
                          </h4>
                          <p className="text-[15px] leading-relaxed text-[#3B2A22]">{notice.body}</p>
                          {notice.photoUrl && (
                            <div className="mt-3 overflow-hidden rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3]">
                              <img
                                src={notice.photoUrl}
                                alt={notice.title}
                                referrerPolicy="no-referrer"
                                className="max-h-56 w-full object-cover"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Latte Footer (Strictly zero admin links) */}
      <footer className="border-t border-[#EBE1D4] bg-[#F3EADF] py-8 text-[#3B2A22]">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 px-4 text-[13px] sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex flex-col items-start gap-2">
            <BrandMark variant="horizontal" />
            {(businessAddress || businessEmail) && (
              <p className="text-[#3B2A22]">
                {[businessAddress, businessEmail].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => openHouseRules('rules')}
              className="font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
            >
              House rules
            </button>
            <button
              type="button"
              onClick={() => openHouseRules('privacy')}
              className="font-semibold text-[#8A6249] hover:text-[#3B2A22] hover:underline"
            >
              Terms &amp; Privacy Notice
            </button>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[#EBE1D4] bg-white md:hidden"
      >
        <div className="grid h-14 grid-cols-3">
          <a
            href="#top"
            className="flex flex-col items-center justify-center gap-0.5 text-[#3B2A22] hover:text-[#8A6249]"
          >
            <Building2 className="h-5 w-5" />
            <span className="text-[12px] font-semibold">Home</span>
          </a>
          <a
            href="#rooms"
            className="flex flex-col items-center justify-center gap-0.5 text-[#3B2A22] hover:text-[#8A6249]"
          >
            <Layers className="h-5 w-5" />
            <span className="text-[12px] font-semibold">Rooms</span>
          </a>
          <a
            href="#announcements"
            className="flex flex-col items-center justify-center gap-0.5 text-[#3B2A22] hover:text-[#8A6249]"
          >
            <Megaphone className="h-5 w-5" />
            <span className="text-[12px] font-semibold">Notices</span>
          </a>
        </div>
      </nav>

      {/* Dormitelle Room Directory Modal */}
      {activeDirectoryEntry && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/55 p-0 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDirectoryDormitelleId(null);
          }}
        >
          <div className="pb-safe flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-[16px] border border-[#EBE1D4] bg-white sm:rounded-[16px]">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[#EBE1D4] bg-white px-6 py-4">
              <div>
                <div className="text-[13px] font-medium text-[#8A6249]">
                  {activeDirectoryEntry.dorm.address}
                </div>
                <h3 className="mt-0.5 font-display text-[22px] font-semibold text-[#3B2A22]">
                  {activeDirectoryEntry.dorm.name} (
                  <span className="font-mono">{activeDirectoryEntry.totalRooms}</span>{' '}
                  {activeDirectoryEntry.totalRooms === 1 ? 'room' : 'rooms'})
                </h3>
                <p className="mt-0.5 font-mono text-[13px] tabular-nums text-[#3B2A22]">
                  {activeDirectoryEntry.totalBedsFree}{' '}
                  {activeDirectoryEntry.totalBedsFree === 1 ? 'bed' : 'beds'} free ·{' '}
                  {activeDirectoryEntry.minRate > 0
                    ? `${formatPeso(activeDirectoryEntry.minRate)} ${
                        activeDirectoryEntry.allPerHead ? '/ head' : '/ mo'
                      } · `
                    : ''}
                  {activeDirectoryEntry.availableRooms} available ·{' '}
                  {activeDirectoryEntry.fullRooms} full
                  {activeDirectoryEntry.waitingApplicants > 0
                    ? ` · ${activeDirectoryEntry.waitingApplicants} waiting`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDirectoryDormitelleId(null)}
                aria-label="Close dormitory rooms"
                className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-[10px] text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EBE1D4] bg-[#FBF8F3] px-6 py-3">
              <div className="grid w-full grid-cols-3 gap-1 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1 sm:w-auto">
                {(() => {
                  const baseRooms = hasActiveFilters
                    ? activeDirectoryEntry.matchingRooms
                    : activeDirectoryEntry.allRooms;
                  const availCount = baseRooms.filter(
                    (r) => r.status === 'operational' && (r.bedsFree ?? 0) > 0
                  ).length;
                  const fullCount = baseRooms.filter(
                    (r) => !(r.status === 'operational' && (r.bedsFree ?? 0) > 0)
                  ).length;
                  return (
                    [
                      { id: 'all', label: `All (${baseRooms.length})` },
                      { id: 'waiting', label: `Available (${availCount})` },
                      { id: 'occupied', label: `Full (${fullCount})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDirectoryStatusFilter(item.id)}
                      className={`min-h-[36px] rounded-[99px] px-3 py-1 text-[13px] font-semibold whitespace-nowrap ${
                        directoryStatusFilter === item.id
                          ? 'bg-white text-[#3B2A22]'
                          : 'text-[#3B2A22] hover:bg-white/50'
                      }`}
                    >
                      {item.label}
                    </button>
                  ));
                })()}
              </div>
              <span className="text-[13px] text-[#3B2A22]">Select any room to view details and apply</span>
            </div>

            <div className="grid grid-cols-1 gap-4 overflow-y-auto p-6 sm:grid-cols-2 lg:grid-cols-3">
              {directoryRoomList.length === 0 ? (
                <div className="col-span-full py-10 text-center text-[15px] text-[#3B2A22]">
                  No rooms match this status.
                </div>
              ) : (
                directoryRoomList.map((room) => {
                  const occ = room.occupants ?? 0;
                  const free = room.bedsFree ?? Math.max(0, room.capacity - occ);
                  const waiting = room.waitingCount ?? 0;
                  const badge = getRoomStatusBadge(room.status, free);

                  return (
                    <button
                      key={room.id}
                      type="button"
                      onClick={() => {
                        setDirectoryDormitelleId(null);
                        setApplyError(null);
                        setApplyProfileMissing(null);
                        setDetailModalRoom(room);
                      }}
                      className="flex flex-col justify-between gap-3 rounded-[16px] border border-[#EBE1D4] bg-white p-4 text-left hover:border-[#3B2A22]"
                    >
                      <div>
                        {room.photoUrl && (
                          <div className="mb-3 aspect-[16/10] w-full overflow-hidden rounded-[10px] bg-[#F3EADF]">
                            <img
                              src={room.photoUrl}
                              alt={`${room.title} (${room.roomNumber})`}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = studioFallbackImg;
                              }}
                              className="h-full w-full object-cover"
                            />
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[13px] font-medium text-[#3B2A22]">
                            {room.roomNumber}
                          </span>
                          <StatusBadge label={badge.label} tone={badge.tone} />
                        </div>
                        <div className="mt-1 font-display text-[18px] font-semibold text-[#3B2A22]">
                          {room.title}
                        </div>

                        <div
                          className="mt-3 flex items-center gap-1.5"
                          aria-label={`${occ} of ${room.capacity} beds occupied`}
                        >
                          {Array.from({ length: room.capacity }).map((_, idx) => {
                            const filled = idx < occ;
                            return (
                              <span
                                key={idx}
                                className={`h-2 flex-1 rounded-[99px] ${
                                  filled ? 'bg-[#3B2A22]' : 'border border-[#D2DEC0] bg-[#E3EAD3]'
                                }`}
                              />
                            );
                          })}
                        </div>

                        <div className="mt-2 flex items-center justify-between text-[13px] tabular-nums text-[#3B2A22]">
                          <span>
                            {free > 0 ? `${free} beds free` : 'No beds free'}
                            {waiting > 0 ? ` · ${waiting} waiting` : ''}
                          </span>
                          <span className="flex items-center gap-1 font-mono">
                            <Users className="h-3.5 w-3.5 text-[#8A6249]" />
                            {occ}/{room.capacity}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-[#EBE1D4] pt-2.5 text-[13px]">
                        <span className="font-mono font-medium tabular-nums text-[#3B2A22]">
                          {formatPeso(room.monthlyRate)} {roomRateSuffix(room)}
                        </span>
                        <span className="font-semibold text-[#8A6249]">View details</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Room Details Modal */}
      {detailModalRoom && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/55 p-0 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailModalRoom(null);
          }}
        >
          <div className="pb-safe max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-[16px] border border-[#EBE1D4] bg-white sm:rounded-[16px]">
            <div className="relative aspect-[16/9] bg-[#F3EADF]">
              <img
                src={detailModalRoom.photoUrl || studioFallbackImg}
                alt={detailModalRoom.title}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = studioFallbackImg;
                }}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => setDetailModalRoom(null)}
                aria-label="Close room details"
                className="absolute right-3 top-3 flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-5 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-[#3B2A22]">
                    <span className="rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold">
                      {categoryLabel(detailModalRoom.propertyCategory)}
                    </span>
                    <span className="rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold">
                      {roomTypeLabel(detailModalRoom.roomType)}
                    </span>
                    <span className="font-mono">
                      Floor {detailModalRoom.floor} · {detailModalRoom.roomNumber}
                    </span>
                  </div>
                  <StatusBadge
                    {...getRoomStatusBadge(detailModalRoom.status, detailModalRoom.bedsFree ?? 0)}
                  />
                </div>
                <h3 className="mt-2 font-display text-[24px] font-semibold text-[#3B2A22]">
                  {detailModalRoom.title}
                </h3>
                <p className="mt-2 text-[15px] leading-relaxed text-[#3B2A22]">
                  {detailModalRoom.description}
                </p>
                <div className="mt-3 flex items-center gap-2 text-[13px] text-[#3B2A22]">
                  <MapPin className="h-4 w-4 shrink-0 text-[#8A6249]" />
                  <span>{detailModalRoom.address}</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 rounded-[16px] border border-[#EBE1D4] bg-[#F3EADF] p-4">
                <div>
                  <div className="text-[13px] text-[#8A6249]">
                    {detailModalRoom.rateBasis === 'per_head' ? 'Rate / head' : 'Monthly rent'}
                  </div>
                  <div className="mt-0.5 font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                    {formatPeso(detailModalRoom.monthlyRate)}
                  </div>
                </div>
                <div>
                  <div className="text-[13px] text-[#8A6249]">Deposit</div>
                  <div className="mt-0.5 font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                    {formatPeso(detailModalRoom.securityDeposit)}
                  </div>
                </div>
                <div>
                  <div className="text-[13px] text-[#8A6249]">Available beds</div>
                  <div className="mt-0.5 font-mono text-[17px] font-medium tabular-nums text-[#3B2A22]">
                    {detailModalRoom.bedsFree ?? 0} / {detailModalRoom.capacity}
                  </div>
                </div>
              </div>

              {detailModalRoom.utilities && detailModalRoom.utilities.length > 0 && (
                <div>
                  <div className="mb-2 text-[13px] font-semibold text-[#3B2A22]">Inclusions</div>
                  <div className="divide-y divide-[#EBE1D4] rounded-[16px] border border-[#EBE1D4]">
                    {detailModalRoom.utilities.map((u) => (
                      <div key={u.utilityId} className="flex items-center justify-between px-4 py-2.5 text-[14px]">
                        <span className="font-medium text-[#3B2A22]">{u.utilityName}</span>
                        <span className="font-mono text-[#3B2A22]">
                          {u.isIncluded ? 'Included' : `+${formatPeso(u.extraFee)} / mo`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-2 text-[13px] font-semibold text-[#3B2A22]">House rules</div>
                <div className="whitespace-pre-line rounded-[16px] border border-[#EBE1D4] bg-[#FBF8F3] p-4 text-[14px] leading-relaxed text-[#3B2A22]">
                  {settings?.houseRules ||
                    'Quiet hours run 10:00 PM to 6:00 AM. Visitors are allowed in common areas from 8:00 AM to 8:00 PM.'}
                </div>
              </div>

              {applyError && (
                <div className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC] p-3 text-[14px] font-medium text-[#3B2A22]">
                  {applyError}
                </div>
              )}

              {applyProfileMissing && (
                <div className="space-y-2 rounded-[16px] border border-[#E8CE9F] bg-[#F6E3C2] p-4 text-[13px] text-[#3B2A22]">
                  <div className="font-semibold">
                    Complete your profile before applying for a room:
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {applyProfileMissing.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    onClick={() => {
                      setDetailModalRoom(null);
                      onNavigate('/portal?tab=profile');
                    }}
                    className="mt-1 inline-flex min-h-[36px] items-center rounded-[10px] bg-[#3B2A22] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[#2D201A]"
                  >
                    Go to profile
                  </button>
                </div>
              )}

              <div className="flex flex-col-reverse items-stretch justify-between gap-2.5 border-t border-[#EBE1D4] pt-4 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={() => toggleSavedRoom(detailModalRoom.id)}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                >
                  <Bookmark
                    className={`h-4 w-4 ${
                      savedRoomIds.includes(detailModalRoom.id)
                        ? 'fill-[#D49A5A] text-[#3B2A22]'
                        : 'text-[#8A6249]'
                    }`}
                  />
                  {savedRoomIds.includes(detailModalRoom.id) ? 'Saved' : 'Save room'}
                </button>
                <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    onClick={() => setDetailModalRoom(null)}
                    className="min-h-[42px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={
                      applyCheckBusy ||
                      detailModalRoom.status !== 'operational' ||
                      (detailModalRoom.bedsFree ?? 0) <= 0
                    }
                    onClick={() => handleApplyClick(detailModalRoom)}
                    className="min-h-[42px] rounded-[10px] bg-[#3B2A22] px-5 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:cursor-not-allowed disabled:bg-[#EADCCB] disabled:text-[#8A6249]"
                  >
                    {applyCheckBusy
                      ? 'Checking...'
                      : detailModalRoom.status === 'maintenance'
                      ? 'Under maintenance'
                      : (detailModalRoom.bedsFree ?? 0) <= 0
                      ? 'Full'
                      : 'Apply for this room'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Room Application Confirmation Modal */}
      {applyConfirmOpen && applyTargetRoom && (
        <div
          className="fixed inset-0 z-[55] flex items-center justify-center bg-[#3B2A22]/55 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md space-y-4 rounded-[16px] border border-[#EBE1D4] bg-white p-6">
            <h3 className="font-display text-[22px] font-semibold text-[#3B2A22]">
              Apply for Room {applyTargetRoom.roomNumber}
            </h3>
            <p className="text-[15px] text-[#3B2A22]">
              {applyTargetRoom.title} ·{' '}
              <span className="font-mono font-medium">{formatPeso(applyTargetRoom.monthlyRate)}</span>{' '}
              {roomRateSuffix(applyTargetRoom)}
            </p>

            <div className="space-y-3">
              <div>
                <label htmlFor="apply-movein" className="mb-1 block text-[13px] font-semibold text-[#3B2A22]">
                  Preferred move-in date
                </label>
                <input
                  id="apply-movein"
                  type="date"
                  min={todayPH()}
                  value={applyMoveInDate}
                  onChange={(e) => setApplyMoveInDate(e.target.value)}
                  className="min-h-[42px] w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="apply-notes" className="mb-1 block text-[13px] font-semibold text-[#3B2A22]">
                  Notes (optional)
                </label>
                <textarea
                  id="apply-notes"
                  rows={3}
                  value={applyNotes}
                  onChange={(e) => setApplyNotes(e.target.value)}
                  placeholder="Share preferred move-in schedule or questions"
                  className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                />
              </div>
            </div>

            {applyError && (
              <div className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC] px-3 py-2 text-[14px] font-medium text-[#3B2A22]">
                {applyError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={applyBusy}
                onClick={() => {
                  setApplyConfirmOpen(false);
                  setApplyTargetRoom(null);
                }}
                className="min-h-[40px] rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applyBusy}
                onClick={submitApplicationConfirmed}
                className="min-h-[40px] rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A] disabled:opacity-60"
              >
                {applyBusy ? 'Saving...' : 'Submit application'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* House Rules Modal */}
      <HouseRulesModal
        open={houseRulesOpen}
        initialSection={houseRulesSection}
        settings={settings}
        onClose={() => setHouseRulesOpen(false)}
      />

      {/* Auth Modal (Zero admin references) */}
      <RenterAuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        resetToken={initialResetToken}
        requestedRoom={authModalRoom}
        settings={settings}
        pendingSummary={
          authModalRoom
            ? `Room ${authModalRoom.roomNumber} · ${authModalRoom.title} (${formatPeso(
                authModalRoom.monthlyRate
              )} ${roomRateSuffix(authModalRoom)})`
            : null
        }
        onClose={() => {
          setAuthModalOpen(false);
          setAuthModalRoom(null);
          if (initialResetToken) onClearResetToken?.();
        }}
        onResetComplete={() => {
          onClearResetToken?.();
        }}
        onAuthenticated={(nextSession) => {
          onRenterSessionChange(nextSession);
          setAuthModalOpen(false);
          if (authModalNext === 'apply' && authModalRoom) {
            const target = authModalRoom;
            setAuthModalRoom(null);
            setDetailModalRoom(target);
            void checkAndStartApply(target, nextSession);
          } else if (authModalNext === 'portal') {
            onNavigate('/portal');
          }
        }}
      />
    </div>
  );
}
