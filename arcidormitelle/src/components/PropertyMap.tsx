import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Compass, Layers, Loader2, LocateFixed, MapPin, Maximize2, Search, X } from 'lucide-react';
import type { Room } from '../types';
import { categoryLabel, formatPeso, roomRateSuffix } from '../lib/api';
import { DEFAULT_MAP_COORDS } from '../lib/config';

interface MapSearchResult {
  label: string;
  shortName: string;
  lat: number;
  lng: number;
}

interface PropertyMapBrowseProps {
  mode: 'browse';
  rooms: Room[];
  selectedRoomId?: string | null;
  onSelectRoom?: (room: Room) => void;
  onBookRoom?: (room: Room) => void;
  heightClass?: string;
  singlePin?: boolean;
}

interface PropertyMapPickerProps {
  mode: 'picker';
  latitude: number;
  longitude: number;
  onChangeLocation: (lat: number, lng: number) => void;
  onSelectAddress?: (address: string) => void;
  heightClass?: string;
}

type PropertyMapProps = PropertyMapBrowseProps | PropertyMapPickerProps;
type MapStyle = 'street' | 'satellite';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m away`;
  return `${(meters / 1000).toFixed(1)} km away`;
}

export function PropertyMap(props: PropertyMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);
  const searchLayerRef = useRef<L.LayerGroup | null>(null);
  const streetTileRef = useRef<L.TileLayer | null>(null);
  const satelliteTileRef = useRef<L.TileLayer | null>(null);
  const markerMapRef = useRef<Map<string, L.Marker>>(new Map());

  const [mapStyle, setMapStyle] = useState<MapStyle>('street');
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  // Auto-searching place/street bar state
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MapSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchedSpot, setSearchedSpot] = useState<MapSearchResult | null>(null);
  const skipNextAutoSearchRef = useRef(false);

  const heightClass = props.heightClass || 'h-[420px]';

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialCenter: [number, number] =
      props.mode === 'picker'
        ? [props.latitude || DEFAULT_MAP_COORDS.latitude, props.longitude || DEFAULT_MAP_COORDS.longitude]
        : props.rooms[0]
        ? [props.rooms[0].latitude, props.rooms[0].longitude]
        : [DEFAULT_MAP_COORDS.latitude, DEFAULT_MAP_COORDS.longitude];

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: 16,
      scrollWheelZoom: false,
    });

    const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    });

    const satelliteLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19,
      }
    );

    streetLayer.addTo(map);
    streetTileRef.current = streetLayer;
    satelliteTileRef.current = satelliteLayer;

    const group = L.layerGroup().addTo(map);
    const userGroup = L.layerGroup().addTo(map);
    const searchGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;
    userLayerRef.current = userGroup;
    searchLayerRef.current = searchGroup;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
      userLayerRef.current = null;
      searchLayerRef.current = null;
      streetTileRef.current = null;
      satelliteTileRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync street/satellite tile layer
  useEffect(() => {
    const map = mapRef.current;
    const street = streetTileRef.current;
    const sat = satelliteTileRef.current;
    if (!map || !street || !sat) return;

    if (mapStyle === 'satellite') {
      if (map.hasLayer(street)) map.removeLayer(street);
      if (!map.hasLayer(sat)) sat.addTo(map);
    } else {
      if (map.hasLayer(sat)) map.removeLayer(sat);
      if (!map.hasLayer(street)) street.addTo(map);
    }
  }, [mapStyle]);

  const prevSelectedIdRef = useRef<string | null>(null);
  const hasFittedBoundsRef = useRef(false);

  const browseRooms = props.mode === 'browse' ? props.rooms : null;
  const browseSelectedId = props.mode === 'browse' ? props.selectedRoomId ?? null : null;
  const isSinglePin = props.mode === 'browse' ? Boolean(props.singlePin) : false;
  const onSelectRoom = props.mode === 'browse' ? props.onSelectRoom : undefined;
  const onBookRoom = props.mode === 'browse' ? props.onBookRoom : undefined;
  const pickerLat = props.mode === 'picker' ? props.latitude : null;
  const pickerLng = props.mode === 'picker' ? props.longitude : null;
  const onChangeLocation = props.mode === 'picker' ? props.onChangeLocation : undefined;
  const onSelectAddress = props.mode === 'picker' ? props.onSelectAddress : undefined;

  const onSelectRoomRef = useRef(onSelectRoom);
  const onBookRoomRef = useRef(onBookRoom);
  const onChangeLocationRef = useRef(onChangeLocation);
  const onSelectAddressRef = useRef(onSelectAddress);
  onSelectRoomRef.current = onSelectRoom;
  onBookRoomRef.current = onBookRoom;
  onChangeLocationRef.current = onChangeLocation;
  onSelectAddressRef.current = onSelectAddress;

  const applySearchResult = useCallback(
    (item: MapSearchResult) => {
      skipNextAutoSearchRef.current = true;
      setSearchQuery(item.shortName);
      setSearchOpen(false);
      setSearchedSpot(item);

      const lat = Number(item.lat.toFixed(6));
      const lng = Number(item.lng.toFixed(6));
      if (mapRef.current) {
        mapRef.current.flyTo([lat, lng], 17, { duration: 0.65 });
      }
      if (props.mode === 'picker') {
        onChangeLocationRef.current?.(lat, lng);
        onSelectAddressRef.current?.(item.label);
      }
    },
    [props.mode]
  );

  // Automatic debounced search as the user types
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (skipNextAutoSearchRef.current) {
      skipNextAutoSearchRef.current = false;
      return;
    }
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearching(false);
      setSearchOpen(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/map/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        const data = (await res.json()) as { results?: MapSearchResult[] };
        const items = Array.isArray(data.results) ? data.results : [];
        setSearchResults(items);
        setSearchOpen(true);
      } catch {
        // aborted or network unavailable
      } finally {
        setSearching(false);
      }
    }, 380);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery]);

  // Browse search pin layer
  useEffect(() => {
    if (!searchLayerRef.current) return;
    const sGroup = searchLayerRef.current;
    sGroup.clearLayers();
    if (props.mode !== 'browse' || !searchedSpot) return;

    const sIcon = L.divIcon({
      className: 'res-search-pin',
      html: `<div style="background:#D49A5A;color:#3B2A22;padding:4px 8px;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;border:2px solid #fff;box-shadow:0 3px 10px rgba(59,42,34,0.28);transform:translate(-50%,-100%);">${escapeHtml(
        searchedSpot.shortName
      )}</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
    const marker = L.marker([searchedSpot.lat, searchedSpot.lng], { icon: sIcon }).addTo(sGroup);
    marker.bindPopup(
      `<div style="font-family:'DM Sans',sans-serif;font-size:13px;color:#3B2A22;"><strong>Searched Location</strong><div style="color:#8A6249;margin-top:2px;">${escapeHtml(
        searchedSpot.label
      )}</div></div>`
    );
  }, [props.mode, searchedSpot]);

  const handleFitAll = useCallback(() => {
    if (props.mode !== 'browse' || !mapRef.current || props.rooms.length === 0) return;
    const bounds = L.latLngBounds(props.rooms.map((r) => [r.latitude, r.longitude] as [number, number]));
    if (userPos) {
      bounds.extend([userPos.lat, userPos.lng]);
    }
    if (searchedSpot) {
      bounds.extend([searchedSpot.lat, searchedSpot.lng]);
    }
    mapRef.current.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
  }, [props, userPos, searchedSpot]);

  const handleLocateMe = useCallback(() => {
    if (!navigator.geolocation) {
      setGeoError('Browser geolocation is unavailable.');
      return;
    }
    setGeoError(null);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        };
        setUserPos(coords);
        setLocating(false);
        if (mapRef.current) {
          mapRef.current.flyTo([coords.lat, coords.lng], 16, { duration: 0.7 });
        }
      },
      () => {
        setLocating(false);
        setGeoError('Location permission denied or unavailable.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, []);

  // User location pin
  useEffect(() => {
    if (!userLayerRef.current) return;
    const uGroup = userLayerRef.current;
    uGroup.clearLayers();
    if (!userPos) return;

    const uIcon = L.divIcon({
      className: 'res-user-pin',
      html: `<div style="background:#8A6249;color:#fff;padding:4px 8px;border-radius:99px;font-family:'DM Sans',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;border:2px solid #fff;box-shadow:0 3px 10px rgba(59,42,34,0.3);transform:translate(-50%,-100%);">You</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
    L.marker([userPos.lat, userPos.lng], { icon: uIcon }).addTo(uGroup);
  }, [userPos]);

  // Browse markers sync
  useEffect(() => {
    if (!browseRooms || !mapRef.current || !layerGroupRef.current) return;

    const map = mapRef.current;
    const group = layerGroupRef.current;
    group.clearLayers();
    markerMapRef.current.clear();

    const bounds: L.LatLngExpression[] = [];
    const selectionChanged = prevSelectedIdRef.current !== browseSelectedId;

    // Group rooms that share buildingName + coordinates when showing multi-pin map
    const groups = new Map<string, Room[]>();
    for (const room of browseRooms) {
      const key =
        !isSinglePin && room.buildingName
          ? `${room.buildingName}::${room.latitude.toFixed(4)}:${room.longitude.toFixed(4)}`
          : room.id;
      const list = groups.get(key) || [];
      list.push(room);
      groups.set(key, list);
    }

    for (const groupRooms of groups.values()) {
      const room = groupRooms[0];
      const isCluster = groupRooms.length > 1;
      const isSelected = groupRooms.some((r) => browseSelectedId === r.id);
      const totalOpen = groupRooms.reduce(
        (sum, r) => sum + (r.bedsFree ?? Math.max(0, r.capacity - (r.occupants || 0))),
        0
      );
      const isStudio = room.propertyCategory === 'studio_type';
      const bg = isSelected ? '#D49A5A' : totalOpen === 0 ? '#8A6249' : isStudio ? '#3B2A22' : '#3B2A22';
      const fg = isSelected ? '#3B2A22' : '#FFFFFF';
      const bedTag = totalOpen > 0 ? `${totalOpen} open` : 'Full';
      const pinTitle = isCluster
        ? `${room.buildingName || room.title} (${groupRooms.length} rooms)`
        : room.roomNumber;
      const rateSuffix = roomRateSuffix(room);

      const icon = L.divIcon({
        className: 'res-map-pin',
        html: `<div style="background:${bg};color:${fg};padding:4px 8px;border-radius:10px;font-family:'DM Mono',monospace;font-size:11px;font-weight:500;white-space:nowrap;border:2px solid #ffffff;box-shadow:0 4px 12px rgba(59,42,34,0.22);transform:translate(-50%,-100%);display:flex;align-items:center;gap:5px;"><span>${escapeHtml(
          pinTitle
        )} · ${escapeHtml(formatPeso(room.monthlyRate))}${escapeHtml(rateSuffix)}</span><span style="opacity:0.85;font-size:10px;">· ${escapeHtml(
          bedTag
        )}</span></div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([room.latitude, room.longitude], { icon });
      bounds.push([room.latitude, room.longitude]);
      for (const r of groupRooms) {
        markerMapRef.current.set(r.id, marker);
      }

      const mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
        `${room.latitude},${room.longitude}`
      )}`;

      const showBookBtn = Boolean(onBookRoomRef.current);
      const popupEl = document.createElement('div');
      popupEl.style.minWidth = '230px';
      popupEl.innerHTML = `
        <div style="font-family:'DM Sans',sans-serif;color:#3B2A22;">
          <div style="font-size:11px;color:#8A6249;margin-bottom:2px;">${escapeHtml(
            categoryLabel(room.propertyCategory)
          )} · ${escapeHtml(isCluster ? `${groupRooms.length} Rooms` : room.roomNumber)} · ${escapeHtml(bedTag)}</div>
          <div style="font-family:'Lora',Georgia,serif;font-weight:700;font-size:15px;color:#3B2A22;margin-bottom:4px;">${escapeHtml(
            isCluster ? room.buildingName || room.title : room.title
          )}</div>
          <div style="font-size:12px;color:#3B2A22;margin-bottom:8px;">${escapeHtml(room.address)}</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid #EBE1D4;">
            <strong style="font-family:'DM Mono',monospace;font-size:13px;color:#3B2A22;">${escapeHtml(
              formatPeso(room.monthlyRate)
            )} ${escapeHtml(rateSuffix)}</strong>
            <div style="display:flex;align-items:center;gap:6px;">
              <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:#3B2A22;border:1px solid #EBE1D4;border-radius:10px;padding:4px 8px;font-size:11px;font-weight:600;text-decoration:none;">Directions</a>
              ${
                showBookBtn
                  ? '<button data-book-room="true" style="background:#3B2A22;color:#fff;border:none;border-radius:10px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;">Book Visit</button>'
                  : ''
              }
            </div>
          </div>
        </div>
      `;

      const bookBtn = popupEl.querySelector('[data-book-room]');
      if (bookBtn) {
        bookBtn.addEventListener('click', () => {
          onBookRoomRef.current?.(groupRooms.find((r) => (r.bedsFree ?? 0) > 0) || room);
        });
      }

      marker.bindPopup(popupEl);
      marker.on('click', () => {
        onSelectRoomRef.current?.(room);
      });
      marker.addTo(group);

      if (isSelected && selectionChanged && !isSinglePin) {
        map.flyTo([room.latitude, room.longitude], Math.max(map.getZoom(), 16), { duration: 0.45 });
        marker.openPopup();
      }
    }

    prevSelectedIdRef.current = browseSelectedId;

    if (isSinglePin && browseRooms[0]) {
      map.setView([browseRooms[0].latitude, browseRooms[0].longitude], 16);
    } else if (bounds.length > 1 && !hasFittedBoundsRef.current) {
      hasFittedBoundsRef.current = true;
      map.fitBounds(L.latLngBounds(bounds), { padding: [45, 45], maxZoom: 16 });
    }
  }, [browseRooms, browseSelectedId, isSinglePin]);

  // Picker click-to-pin mode
  useEffect(() => {
    if (pickerLat === null || pickerLng === null || !mapRef.current || !layerGroupRef.current) return;

    const map = mapRef.current;
    const group = layerGroupRef.current;
    group.clearLayers();

    const pinIcon = L.divIcon({
      className: 'res-picker-pin',
      html: `<div style="background:#D49A5A;color:#3B2A22;padding:5px 10px;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;border:2px solid #fff;box-shadow:0 4px 12px rgba(59,42,34,0.28);transform:translate(-50%,-100%);">Selected Pin</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });

    const marker = L.marker([pickerLat, pickerLng], {
      icon: pinIcon,
      draggable: true,
    }).addTo(group);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      onChangeLocationRef.current?.(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
    });

    const handleClick = (e: L.LeafletMouseEvent) => {
      onChangeLocationRef.current?.(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
    };

    map.on('click', handleClick);
    map.panTo([pickerLat, pickerLng]);

    return () => {
      map.off('click', handleClick);
    };
  }, [pickerLat, pickerLng]);

  const selectedRoomDistance = useMemo(() => {
    if (!browseRooms || !userPos || !browseSelectedId) return null;
    const target = browseRooms.find((r) => r.id === browseSelectedId);
    if (!target) return null;
    return formatDistance(haversineMeters(userPos.lat, userPos.lng, target.latitude, target.longitude));
  }, [browseRooms, browseSelectedId, userPos]);

  return (
    <div className="relative space-y-2.5">
      {/* Automatic Map Place / Street Search Bar (Admin & Multi-pin browse) */}
      {!isSinglePin && (
      <div className="relative z-20">
        <div className="relative">
          <Search className="w-4 h-4 text-[#8A6249] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchResults[0]) {
                e.preventDefault();
                applySearchResult(searchResults[0]);
              }
            }}
            placeholder={
              props.mode === 'picker'
                ? 'Type a street, school, or barangay to auto-search and move pin...'
                : 'Search street, school, or landmark on live map...'
            }
            className="w-full pl-9 pr-16 py-2 text-[14px] text-[#3B2A22] bg-white border border-[#EBE1D4] rounded-[10px] focus:outline-none focus:border-[#3B2A22]"
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {searching && <Loader2 className="w-3.5 h-3.5 text-[#3B2A22] animate-spin" />}
            {(searchQuery || searchedSpot) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults([]);
                  setSearchOpen(false);
                  setSearchedSpot(null);
                }}
                aria-label="Clear map search"
                className="p-1 text-[#8A6249] hover:text-[#3B2A22] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {searchOpen && (
          <div className="absolute left-0 right-0 mt-1 bg-white border border-[#EBE1D4] rounded-[16px] overflow-hidden z-[1000]">
            {searchResults.length === 0 ? (
              <div className="px-3.5 py-2.5 text-[13px] text-[#3B2A22]">
                No matching places found yet. Try adding a city or district name.
              </div>
            ) : (
              <div className="divide-y divide-[#EBE1D4] max-h-56 overflow-y-auto">
                {searchResults.map((item, idx) => (
                  <button
                    key={`${item.lat}-${item.lng}-${idx}`}
                    type="button"
                    onClick={() => applySearchResult(item)}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-[#FBF8F3] flex items-start gap-2.5 cursor-pointer"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#D49A5A] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#3B2A22] truncate">
                        {item.shortName}
                      </div>
                      <div className="text-[12px] text-[#8A6249] truncate">{item.label}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      <div
        ref={containerRef}
        className={`w-full ${heightClass} rounded-[16px] border border-[#EBE1D4] overflow-hidden bg-[#F3EADF]`}
      />

      {props.mode === 'browse' && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMapStyle((s) => (s === 'street' ? 'satellite' : 'street'))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] font-medium hover:bg-[#F3EADF] whitespace-nowrap cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-[#8A6249]" />
              {mapStyle === 'street' ? 'Satellite View' : 'Street Map'}
            </button>

            {!isSinglePin && (
              <button
                type="button"
                onClick={handleFitAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] font-medium hover:bg-[#F3EADF] whitespace-nowrap cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5 text-[#8A6249]" />
                Fit All Pins
              </button>
            )}

            <button
              type="button"
              onClick={handleLocateMe}
              disabled={locating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] font-medium hover:bg-[#F3EADF] disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              <LocateFixed className="w-3.5 h-3.5 text-[#D49A5A]" />
              {locating ? 'Locating...' : 'My Location'}
            </button>

            {isSinglePin && props.rooms[0] && (
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
                  `${props.rooms[0].latitude},${props.rooms[0].longitude}`
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] border border-[#EBE1D4] bg-white text-[#3B2A22] font-semibold hover:bg-[#F3EADF] whitespace-nowrap"
              >
                <MapPin className="w-3.5 h-3.5 text-[#D49A5A]" />
                Open in Google Maps
              </a>
            )}
          </div>

          <div className="flex items-center gap-3 text-[#3B2A22]">
            {selectedRoomDistance && (
              <span className="inline-flex items-center gap-1 font-mono font-medium text-[#3B2A22]">
                <Compass className="w-3.5 h-3.5 text-[#D49A5A]" />
                {selectedRoomDistance}
              </span>
            )}
            {geoError && <span className="text-[#3B2A22] bg-[#F3D6CC] px-2 py-0.5 rounded-[99px]">{geoError}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
