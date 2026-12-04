import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Play,
  Pause,
  RotateCcw,
  AlertTriangle,
  Maximize2,
  Minimize2,
  Crosshair,
  Locate,
  LocateFixed,
  Layers,
  MapPin,
  CheckCircle2,
  Info,
  ChevronDown,
  ChevronUp,
  Plus,
  Minus,
} from 'lucide-react';
import { LocationPoint, FieldVisitDistanceSegment, FieldVisitStop } from '../../types/tracking';
import {
  calculateHaversineMeters,
  matchTripSegmentsToRoads,
} from '../../services/trackingEngine';
import {
  escapeHtmlText,
  getBestKnownAddress,
  getCachedLocationAddress,
  isGenericTrackingAddress,
  isValidCoordinate,
  resolveLocationAddress,
} from '../../services/trackingGeocodeService';

export interface MapMarkerItem {
  id: string;
  lat: number;
  lng: number;
  title: string;
  subtitle?: string;
  address?: string;
  locationLabel?: string;
  punchInTime?: string;
  punchInAddress?: string;
  punchOutTime?: string;
  punchOutAddress?: string;
  details?: Array<{ label: string; value: string; color?: string }>;
  avatar?: string;
  badge?: string;
  badgeColor?: string;
  popupHtml?: string;
  iconType?: 'employee' | 'start' | 'end' | 'start_end' | 'site' | 'stale' | 'pin';
  heading?: number;
  speed?: number;
  accuracy?: number;
  recordedAt?: string;
  pulse?: boolean;
  isStale?: boolean;
}

export interface TrackingMapProps {
  center: [number, number];
  zoom?: number;
  height?: string | number;
  markers?: MapMarkerItem[];
  routePoints?: [number, number][];
  detailedPoints?: LocationPoint[];
  segments?: FieldVisitDistanceSegment[];
  stops?: FieldVisitStop[];
  circle?: {
    lat: number;
    lng: number;
    radiusMeters: number;
    color?: string;
    fillColor?: string;
  };
  clickable?: boolean;
  onMapClick?: (lat: number, lng: number) => void;
  onMarkerClick?: (marker: MapMarkerItem) => void;
  focusMarkerId?: string | null;
  focusRequestSeq?: number;
  interactive?: boolean;
  showPlaybackControls?: boolean;
  showControls?: boolean;
  essentialControlsOnly?: boolean;
  hideLegend?: boolean;
  className?: string;
  onPlaybackProgress?: (currentPoint: LocationPoint, index: number) => void;
  autoFitBounds?: boolean;
}

interface PlaybackFrame {
  lat: number;
  lng: number;
  timestampMs: number;
  recordedAt: string;
  speedKmh: number;
  accuracy: number;
  heading: number;
  pointIndex: number;
  cumulativeVerifiedMeters: number;
  segmentType: 'recorded' | 'road_matched' | 'estimated_road' | 'unverified_gap';
  gapNote?: string;
}

function computeBearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const dLon = (lng2 - lng1) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
  return (Math.atan2(y, x) * toDeg + 360) % 360;
}

function getMarkerBadgeConfig(iconType?: MapMarkerItem['iconType']): { label: string; bg: string; color: string; border: string } {
  switch (iconType) {
    case 'start':
      return { label: 'Punch In (A)', bg: '#DCFCE7', color: '#15803D', border: '#BBF7D0' };
    case 'end':
      return { label: 'Punch Out (B)', bg: '#FEE2E2', color: '#B91C1C', border: '#FECACA' };
    case 'start_end':
      return { label: 'Punch In & Out (A·B)', bg: '#ECFEFF', color: '#0E7490', border: '#A5F3FC' };
    case 'site':
      return { label: 'Site Visit', bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
    case 'stale':
      return { label: 'Last Known', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' };
    default:
      return { label: 'Live Location', bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' };
  }
}

function buildMarkerPopupHtml(
  m: MapMarkerItem,
  resolvedAddress: string | null,
  isResolving = false
): string {
  const badge = getMarkerBadgeConfig(m.iconType);
  const labelText = m.locationLabel || badge.label;
  const coordsStr = `${m.lat.toFixed(5)}, ${m.lng.toFixed(5)}`;
  const gmapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${m.lat},${m.lng}`)}`;

  const primaryAddress =
    resolvedAddress ||
    getBestKnownAddress(m.address, m.subtitle) ||
    getCachedLocationAddress(m.lat, m.lng);

  const addressHtml = isResolving
    ? `<span style="color:#64748B;font-style:italic;">Resolving street address...</span>`
    : primaryAddress
      ? `<span style="color:#0F172A;font-weight:600;line-height:1.4;">${escapeHtmlText(primaryAddress)}</span>`
      : `<span style="color:#475569;">GPS Location (${coordsStr})</span>`;

  const pinSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#0E7490" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:2px;"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;

  const punchSectionHtml =
    m.iconType === 'start_end'
      ? `
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
          <div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;padding:7px 9px;">
            <div style="font-size:10px;font-weight:800;color:#15803D;text-transform:uppercase;letter-spacing:0.03em;">
              Punch In (A)${m.punchInTime ? ` · ${escapeHtmlText(m.punchInTime)}` : ''}
            </div>
            <div style="font-size:11.5px;color:#0F172A;font-weight:600;margin-top:2px;line-height:1.35;">
              ${escapeHtmlText(getBestKnownAddress(m.punchInAddress) || primaryAddress || `GPS (${coordsStr})`)}
            </div>
          </div>
          <div style="background:#FEF2F2;border:1px solid #FECACA;border-radius:8px;padding:7px 9px;">
            <div style="font-size:10px;font-weight:800;color:#B91C1C;text-transform:uppercase;letter-spacing:0.03em;">
              Punch Out (B)${m.punchOutTime ? ` · ${escapeHtmlText(m.punchOutTime)}` : ''}
            </div>
            <div style="font-size:11.5px;color:#0F172A;font-weight:600;margin-top:2px;line-height:1.35;">
              ${escapeHtmlText(getBestKnownAddress(m.punchOutAddress) || primaryAddress || `GPS (${coordsStr})`)}
            </div>
          </div>
        </div>
      `
      : `
        <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:9px;padding:8px 10px;margin-top:8px;display:flex;align-items:flex-start;gap:7px;">
          ${pinSvg}
          <div style="font-size:11.5px;min-width:0;word-break:break-word;">
            <div style="font-size:10px;font-weight:700;color:#64748B;text-transform:uppercase;letter-spacing:0.03em;margin-bottom:2px;">
              Location Address
            </div>
            ${addressHtml}
          </div>
        </div>
      `;

  const extraPunchInHtml =
    m.iconType !== 'start_end' && (m.punchInTime || (!isGenericTrackingAddress(m.punchInAddress) && m.punchInAddress !== primaryAddress))
      ? `
        <div style="margin-top:6px;font-size:11px;color:#475569;">
          <strong style="color:#15803D;">Punch In:</strong>
          ${m.punchInTime ? escapeHtmlText(m.punchInTime) : ''}
          ${!isGenericTrackingAddress(m.punchInAddress) && m.punchInAddress !== primaryAddress ? ` — ${escapeHtmlText(m.punchInAddress)}` : ''}
        </div>
      `
      : '';

  const detailsHtml =
    Array.isArray(m.details) && m.details.length > 0
      ? `
        <div style="margin-top:8px;padding-top:7px;border-top:1px dashed #E2E8F0;display:flex;flex-direction:column;gap:3px;">
          ${m.details
            .map(
              (d) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;">
                <span style="color:#64748B;font-weight:600;">${escapeHtmlText(d.label)}</span>
                <strong style="color:${escapeHtmlText(d.color || '#0F172A')};text-align:right;">${escapeHtmlText(d.value)}</strong>
              </div>
            `
            )
            .join('')}
        </div>
      `
      : '';

  const recordedTimeHtml = m.recordedAt
    ? `<div style="font-size:10.5px;color:#64748B;margin-top:2px;">${escapeHtmlText(m.recordedAt)}</div>`
    : '';

  return `
    <div style="font-family:inherit;min-width:230px;max-width:295px;padding:2px 0;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span style="display:inline-flex;align-items:center;font-size:10px;font-weight:800;padding:2px 8px;border-radius:9999px;background:${badge.bg};color:${badge.color};border:1px solid ${badge.border};">
          ${escapeHtmlText(labelText)}
        </span>
        ${m.badge ? `<span style="font-size:10px;background:#ECFEFF;color:#0E7490;font-weight:700;padding:2px 7px;border-radius:9999px;">${escapeHtmlText(m.badge)}</span>` : ''}
      </div>
      <div style="margin-top:6px;">
        <div style="font-weight:800;font-size:13px;color:#0F172A;line-height:1.25;">${escapeHtmlText(m.title)}</div>
        ${recordedTimeHtml}
      </div>
      ${punchSectionHtml}
      ${extraPunchInHtml}
      ${detailsHtml}
      <div style="margin-top:8px;padding-top:6px;border-top:1px solid #F1F5F9;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;">
        <span style="color:#94A3B8;font-family:monospace;">${coordsStr}</span>
        <a href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" style="color:#0E7490;font-weight:700;text-decoration:none;">Google Maps ↗</a>
      </div>
    </div>
  `;
}

function buildBreadcrumbPopupHtml(
  pt: LocationPoint,
  idx: number,
  resolvedAddress: string | null,
  isResolving = false
): string {
  const timeStr = pt.recordedAt
    ? new Date(pt.recordedAt).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })
    : '—';
  const coordsStr = `${pt.latitude.toFixed(5)}, ${pt.longitude.toFixed(5)}`;
  const gmapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${pt.latitude},${pt.longitude}`)}`;
  const addressHtml = isResolving
    ? `<span style="color:#64748B;font-style:italic;">Resolving address...</span>`
    : resolvedAddress
      ? `<span style="color:#0F172A;font-weight:600;line-height:1.4;">${escapeHtmlText(resolvedAddress)}</span>`
      : `<span style="color:#475569;">GPS Point (${coordsStr})</span>`;

  return `
    <div style="font-family:inherit;min-width:210px;max-width:270px;padding:2px 0;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <strong style="font-size:12px;color:#0F172A;">GPS Fix #${idx + 1}</strong>
        <span style="font-size:10.5px;color:#64748B;font-weight:600;">${escapeHtmlText(timeStr)}</span>
      </div>
      <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:7px 9px;margin-top:6px;font-size:11.5px;">
        ${addressHtml}
      </div>
      <div style="margin-top:6px;display:flex;align-items:center;justify-content:space-between;font-size:10.5px;color:#64748B;">
        <span>±${Math.round(pt.accuracy || 10)}m${pt.speed ? ` · ${Math.round(pt.speed)} km/h` : ''}</span>
        <a href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" style="color:#0E7490;font-weight:700;text-decoration:none;">Maps ↗</a>
      </div>
    </div>
  `;
}

export const TrackingMap: React.FC<TrackingMapProps> = ({
  center,
  zoom = 13,
  height = '460px',
  markers = [],
  routePoints = [],
  detailedPoints = [],
  segments = [],
  stops = [],
  circle,
  clickable = false,
  onMapClick,
  onMarkerClick,
  focusMarkerId = null,
  focusRequestSeq = 0,
  showPlaybackControls = false,
  showControls = true,
  essentialControlsOnly = false,
  hideLegend = false,
  className = '',
  onPlaybackProgress,
  autoFitBounds = true,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [tileStyle, setTileStyle] = useState<'osm_standard' | 'esri_streets'>('osm_standard');
  const [matchedSegmentsState, setMatchedSegmentsState] = useState<FieldVisitDistanceSegment[] | null>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [frameIndex, setFrameIndex] = useState<number>(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1); // 1x, 2x, 5x, 10x

  // Interactive Map Controls State
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [followLive, setFollowLive] = useState<boolean>(false);
  const [showBreadcrumbs, setShowBreadcrumbs] = useState<boolean>(!essentialControlsOnly);
  const [showGaps, setShowGaps] = useState<boolean>(true);
  const [showStops, setShowStops] = useState<boolean>(true);
  const [showLegend, setShowLegend] = useState<boolean>(!hideLegend);

  // Leaflet refs
  const leafletMapRef = useRef<L.Map | null>(null);
  const leafletLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const leafletTileLayerRef = useRef<L.TileLayer | null>(null);
  const leafletPlaybackMarkerRef = useRef<L.Marker | null>(null);
  const markerInstancesRef = useRef<Map<string, L.Marker>>(new Map());
  const activePopupMarkerIdRef = useRef<string | null>(null);
  const isRebuildingLayersRef = useRef<boolean>(false);
  const lastBoundsSignatureRef = useRef<string>('');
  const onMarkerClickRef = useRef(onMarkerClick);
  onMarkerClickRef.current = onMarkerClick;
  const allBoundsRef = useRef<[number, number][]>([]);

  // Automatically road-match contiguous recorded segments via OSRM if not yet road-matched
  useEffect(() => {
    let cancelled = false;
    const hasRoadCoords =
      Array.isArray(segments) &&
      segments.some((s) => s.segmentType === 'road_matched' && Array.isArray(s.coordinates) && s.coordinates.length > 2);

    if (hasRoadCoords) {
      setMatchedSegmentsState(segments);
      return;
    }

    if (detailedPoints && detailedPoints.length >= 2) {
      matchTripSegmentsToRoads(detailedPoints)
        .then((res) => {
          if (!cancelled && res.segments.length > 0) {
            setMatchedSegmentsState(res.segments);
          }
        })
        .catch(() => { });
    } else {
      setMatchedSegmentsState(null);
    }

    return () => {
      cancelled = true;
    };
  }, [detailedPoints, segments]);

  const activeSegments = useMemo(() => {
    if (matchedSegmentsState && matchedSegmentsState.length > 0) {
      return matchedSegmentsState;
    }
    return segments;
  }, [matchedSegmentsState, segments]);

  // Build timestamp-aware road-following playback frames
  const playbackFrames: PlaybackFrame[] = useMemo(() => {
    const validPts = (detailedPoints || [])
      .filter((p) => p && !p.isRejected)
      .slice()
      .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

    if (validPts.length === 0) return [];
    if (validPts.length === 1 || activeSegments.length === 0) {
      let cum = 0;
      return validPts.map((pt, idx) => {
        if (idx > 0) {
          cum += calculateHaversineMeters(
            validPts[idx - 1].latitude,
            validPts[idx - 1].longitude,
            pt.latitude,
            pt.longitude
          );
        }
        return {
          lat: pt.latitude,
          lng: pt.longitude,
          timestampMs: new Date(pt.recordedAt).getTime(),
          recordedAt: pt.recordedAt,
          speedKmh: Math.round(pt.speed || 0),
          accuracy: Math.round(pt.accuracy || 10),
          heading: pt.heading || 0,
          pointIndex: idx,
          cumulativeVerifiedMeters: Math.round(cum),
          segmentType: 'recorded',
        };
      });
    }

    const frames: PlaybackFrame[] = [];
    let cumulativeVerified = 0;

    const firstPt = validPts[0];
    frames.push({
      lat: firstPt.latitude,
      lng: firstPt.longitude,
      timestampMs: new Date(firstPt.recordedAt).getTime(),
      recordedAt: firstPt.recordedAt,
      speedKmh: Math.round(firstPt.speed || 0),
      accuracy: Math.round(firstPt.accuracy || 10),
      heading: firstPt.heading || 0,
      pointIndex: 0,
      cumulativeVerifiedMeters: 0,
      segmentType: 'recorded',
    });

    activeSegments.forEach((seg, segIdx) => {
      const startMs = seg.startTime ? new Date(seg.startTime).getTime() : frames[frames.length - 1].timestampMs;
      const endMs = seg.endTime
        ? new Date(seg.endTime).getTime()
        : startMs + (seg.durationSeconds || 10) * 1000;

      if (seg.segmentType === 'unverified_gap') {
        const gapMins = Math.max(1, Math.round((seg.durationSeconds || 0) / 60));
        frames.push({
          lat: seg.endLat,
          lng: seg.endLng,
          timestampMs: endMs,
          recordedAt: new Date(endMs).toISOString(),
          speedKmh: 0,
          accuracy: 10,
          heading: 0,
          pointIndex: Math.min(validPts.length - 1, segIdx + 1),
          cumulativeVerifiedMeters: Math.round(cumulativeVerified),
          segmentType: 'unverified_gap',
          gapNote: `GPS Gap (${gapMins} min unrecorded)`,
        });
      } else {
        const coords =
          Array.isArray(seg.coordinates) && seg.coordinates.length >= 2
            ? seg.coordinates
            : ([
              [seg.startLat, seg.startLng],
              [seg.endLat, seg.endLng],
            ] as [number, number][]);

        const stepCount = Math.min(coords.length - 1, 24);
        const stride = Math.max(1, Math.floor((coords.length - 1) / stepCount));
        const sampledCoords: [number, number][] = [coords[0]];
        for (let k = stride; k < coords.length - 1; k += stride) {
          sampledCoords.push(coords[k]);
        }
        sampledCoords.push(coords[coords.length - 1]);

        const segDist = seg.distanceMeters || 0;
        const durSec = Math.max(1, seg.durationSeconds || (endMs - startMs) / 1000);
        const avgSpeedKmh = Math.min(95, Math.round((segDist / durSec) * 3.6));

        for (let j = 1; j < sampledCoords.length; j++) {
          const frac = j / (sampledCoords.length - 1);
          const interpMs = Math.round(startMs + (endMs - startMs) * frac);
          const prevC = sampledCoords[j - 1];
          const currC = sampledCoords[j];
          const bearing = computeBearingDegrees(prevC[0], prevC[1], currC[0], currC[1]);

          frames.push({
            lat: currC[0],
            lng: currC[1],
            timestampMs: interpMs,
            recordedAt: new Date(interpMs).toISOString(),
            speedKmh: avgSpeedKmh,
            accuracy: 10,
            heading: Math.round(bearing),
            pointIndex: Math.min(validPts.length - 1, segIdx + 1),
            cumulativeVerifiedMeters: Math.round(cumulativeVerified + segDist * frac),
            segmentType: seg.segmentType,
          });
        }
        cumulativeVerified += segDist;
      }
    });

    return frames;
  }, [detailedPoints, activeSegments]);

  const currentFrame = playbackFrames[Math.min(frameIndex, Math.max(0, playbackFrames.length - 1))];

  // Reset frame index when trip changes
  useEffect(() => {
    setIsPlaying(false);
    setFrameIndex(0);
  }, [detailedPoints.length]);

  // --------------------------------------------------------------------------
  // LEAFLET INITIALIZATION (100% Free OpenStreetMap & Esri)
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current) return;

    if (leafletMapRef.current) {
      leafletMapRef.current.remove();
      leafletMapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center,
      zoom,
      zoomControl: false, // We render clean unified controls
      attributionControl: true,
    });

    const isEsri = tileStyle === 'esri_streets';
    const tileUrl = isEsri
      ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}'
      : 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
    const tileAttr = isEsri
      ? 'Tiles &copy; Esri &mdash; Source: OpenStreetMap, Esri'
      : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

    const tileLayer = L.tileLayer(tileUrl, {
      maxZoom: 19,
      subdomains: isEsri ? ['server', 'services'] : 'abc',
      attribution: tileAttr,
    }).addTo(map);

    leafletTileLayerRef.current = tileLayer;

    const layerGroup = L.layerGroup().addTo(map);
    leafletLayerGroupRef.current = layerGroup;
    leafletMapRef.current = map;

    if (clickable && onMapClick) {
      map.on('click', (e: L.LeafletMouseEvent) => {
        onMapClick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });
    }

    return () => {
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
        leafletLayerGroupRef.current = null;
        leafletPlaybackMarkerRef.current = null;
      }
    };
  }, [tileStyle]);

  // Fullscreen change listener
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
      setTimeout(() => {
        leafletMapRef.current?.invalidateSize();
      }, 150);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Follow live location when enabled
  useEffect(() => {
    if (followLive && leafletMapRef.current) {
      const liveMarker = markers.find((m) => m.iconType === 'employee');
      if (liveMarker) {
        leafletMapRef.current.panTo([liveMarker.lat, liveMarker.lng], { animate: true, duration: 0.5 });
      } else if (center) {
        leafletMapRef.current.panTo(center, { animate: true, duration: 0.5 });
      }
    }
  }, [followLive, center, markers]);

  // Fit Bounds Action
  const handleFitBounds = useCallback(() => {
    if (!leafletMapRef.current || allBoundsRef.current.length < 2) {
      if (leafletMapRef.current && center) {
        leafletMapRef.current.setView(center, 14);
      }
      return;
    }
    leafletMapRef.current.fitBounds(L.latLngBounds(allBoundsRef.current), {
      padding: [42, 42],
      maxZoom: 16,
    });
  }, [center]);

  // Recenter Action
  const handleRecenter = useCallback(() => {
    if (!leafletMapRef.current) return;
    const liveMarker = markers.find((m) => m.iconType === 'employee');
    const target = liveMarker ? [liveMarker.lat, liveMarker.lng] : center;
    leafletMapRef.current.setView(target as [number, number], 15, { animate: true });
  }, [center, markers]);

  // Toggle Fullscreen
  const handleToggleFullscreen = useCallback(() => {
    if (!containerRef.current?.parentElement) return;
    if (!document.fullscreenElement) {
      containerRef.current.parentElement.requestFullscreen().catch(() => { });
    } else {
      document.exitFullscreen().catch(() => { });
    }
  }, []);

  // --------------------------------------------------------------------------
  // RENDER ROAD SEGMENTS, GAPS, GPS DOTS, ACCURACY CIRCLES & MARKERS
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (!leafletMapRef.current || !leafletLayerGroupRef.current) return;

    isRebuildingLayersRef.current = true;
    leafletLayerGroupRef.current.clearLayers();
    isRebuildingLayersRef.current = false;
    const allBoundsCoords: [number, number][] = [];

    // 1. Draw Road-Matched Segments & Gap Indicators
    if (activeSegments && activeSegments.length > 0) {
      activeSegments.forEach((seg) => {
        const isGap = seg.segmentType === 'unverified_gap';
        const isEstimated = seg.segmentType === 'estimated_road';
        const coords: [number, number][] =
          !isGap && Array.isArray(seg.coordinates) && seg.coordinates.length >= 2
            ? seg.coordinates
            : [
              [seg.startLat, seg.startLng],
              [seg.endLat, seg.endLng],
            ];

        coords.forEach((c) => allBoundsCoords.push(c));

        if (isGap) {
          if (!showGaps) return;
          // Unrecorded GPS Gap (dashed amber line)
          const gapLine = L.polyline(coords, {
            color: '#D97706',
            weight: 2.5,
            dashArray: '4, 10',
            opacity: 0.7,
            lineJoin: 'round',
            lineCap: 'round',
          });
          const gapMins = Math.max(1, Math.round((seg.durationSeconds || 0) / 60));
          const gapKm = ((seg.distanceMeters || 0) / 1000).toFixed(2);
          gapLine.bindTooltip(
            `⚠ Unrecorded GPS Gap: ${gapMins} min (${gapKm} KM straight-line — excluded from Verified KM)`,
            { sticky: true }
          );
          leafletLayerGroupRef.current?.addLayer(gapLine);

          // Midpoint Gap Duration Badge
          const midLat = (seg.startLat + seg.endLat) / 2;
          const midLng = (seg.startLng + seg.endLng) / 2;
          const gapBadgeIcon = L.divIcon({
            className: 'vrm-gap-badge-marker',
            html: `
              <div style="background: #FFFBEB; color: #B45309; border: 1.5px solid #FCD34D; padding: 2px 7px; border-radius: 9999px; font-size: 10px; font-weight: 700; white-space: nowrap; box-shadow: 0 2px 4px rgba(0,0,0,0.08); text-align: center;">
                ⚠ Gap ${gapMins}m
              </div>
            `,
            iconSize: [86, 22],
            iconAnchor: [43, 11],
          });
          const gapMarker = L.marker([midLat, midLng], { icon: gapBadgeIcon, interactive: true });
          gapMarker.bindPopup(`
            <div style="font-family: inherit; font-size: 12px; padding: 4px; max-width: 220px;">
              <strong style="color: #B45309;">⚠ Unrecorded GPS Gap</strong><br/>
              <span style="color: #475569;">No GPS coordinates recorded for <strong>${gapMins} minutes</strong>.</span><br/>
              <span style="color: #64748B; font-size: 11px;">Straight-line gap (${gapKm} KM) is excluded from Verified KM.</span>
            </div>
          `);
          leafletLayerGroupRef.current?.addLayer(gapMarker);
        } else {
          // Verified Tracked Road Segment (Halo + Solid Blue Line)
          const halo = L.polyline(coords, {
            color: '#93C5FD',
            weight: 8,
            opacity: 0.35,
            lineJoin: 'round',
            lineCap: 'round',
          });
          leafletLayerGroupRef.current?.addLayer(halo);

          const roadLine = L.polyline(coords, {
            color: '#1D4ED8',
            weight: 4.5,
            dashArray: isEstimated ? '8, 6' : undefined,
            opacity: 0.95,
            lineJoin: 'round',
            lineCap: 'round',
          });
          const distLabel =
            seg.distanceMeters >= 1000
              ? `${(seg.distanceMeters / 1000).toFixed(2)} KM`
              : `${Math.round(seg.distanceMeters)} m`;
          roadLine.bindTooltip(
            `✓ Verified Road Segment (${seg.segmentType === 'road_matched' ? 'Road-Matched' : 'GPS Tracked'}): ${distLabel}`,
            { sticky: true }
          );
          leafletLayerGroupRef.current?.addLayer(roadLine);
        }
      });
    } else if (routePoints && routePoints.length > 1) {
      routePoints.forEach((c) => allBoundsCoords.push(c));
      const polylineGlow = L.polyline(routePoints, {
        color: '#93C5FD',
        weight: 8,
        opacity: 0.3,
      });
      leafletLayerGroupRef.current?.addLayer(polylineGlow);

      const polyline = L.polyline(routePoints, {
        color: '#1D4ED8',
        weight: 4.5,
        opacity: 0.92,
        lineJoin: 'round',
        lineCap: 'round',
      });
      leafletLayerGroupRef.current?.addLayer(polyline);
    }

    // 2. Recorded GPS Breadcrumb Dots (Clickable to show reverse-geocoded street address)
    if (showBreadcrumbs && detailedPoints && detailedPoints.length > 0) {
      detailedPoints.forEach((pt, idx) => {
        if (pt.isRejected || !isValidCoordinate(pt.latitude, pt.longitude)) return;
        allBoundsCoords.push([pt.latitude, pt.longitude]);
        const dot = L.circleMarker([pt.latitude, pt.longitude], {
          radius: idx === 0 || idx === detailedPoints.length - 1 ? 5 : 4,
          color: '#FFFFFF',
          weight: 1.5,
          fillColor: '#1D4ED8',
          fillOpacity: 0.95,
        });
        const timeStr = pt.recordedAt
          ? new Date(pt.recordedAt).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true,
          })
          : '—';
        dot.bindTooltip(
          `GPS Fix #${idx + 1} • ${timeStr} • Click for address`,
          { direction: 'top', offset: [0, -4] }
        );
        const cachedPtAddr = getCachedLocationAddress(pt.latitude, pt.longitude);
        dot.bindPopup(
          buildBreadcrumbPopupHtml(pt, idx, cachedPtAddr, !cachedPtAddr),
          { closeButton: true, maxWidth: 290, offset: [0, -4] }
        );
        dot.on('popupopen', () => {
          const existing = getCachedLocationAddress(pt.latitude, pt.longitude);
          if (existing) {
            dot.setPopupContent(buildBreadcrumbPopupHtml(pt, idx, existing, false));
            return;
          }
          resolveLocationAddress(pt.latitude, pt.longitude).then((addr) => {
            dot.setPopupContent(buildBreadcrumbPopupHtml(pt, idx, addr, false));
          });
        });
        leafletLayerGroupRef.current?.addLayer(dot);
      });
    }

    // 3. Geofence Circle
    if (circle && circle.lat && circle.lng && circle.radiusMeters > 0) {
      const circleLayer = L.circle([circle.lat, circle.lng], {
        radius: circle.radiusMeters,
        color: circle.color || '#0E7490',
        fillColor: circle.fillColor || '#CFFAFE',
        fillOpacity: 0.18,
        weight: 1.5,
        dashArray: '4, 4',
      });
      leafletLayerGroupRef.current?.addLayer(circleLayer);
    }

    // 4. Deduplicate overlapping pins at the exact same location (< 20m) so 2 pins never stack at 1 point
    const normalizedMarkers: MapMarkerItem[] = [];
    for (const rawMarker of markers) {
      if (!isValidCoordinate(rawMarker.lat, rawMarker.lng)) continue;
      const existingIdx = normalizedMarkers.findIndex(
        (existing) =>
          calculateHaversineMeters(existing.lat, existing.lng, rawMarker.lat, rawMarker.lng) < 20
      );
      if (existingIdx === -1) {
        normalizedMarkers.push({ ...rawMarker });
        continue;
      }

      const prev = normalizedMarkers[existingIdx];
      // Merge Punch In (start) + Punch Out (end) at same point into one combined A·B marker
      if (
        (prev.iconType === 'start' && rawMarker.iconType === 'end') ||
        (prev.iconType === 'end' && rawMarker.iconType === 'start')
      ) {
        const startM = prev.iconType === 'start' ? prev : rawMarker;
        const endM = prev.iconType === 'end' ? prev : rawMarker;
        normalizedMarkers[existingIdx] = {
          ...startM,
          id: `combined-start-end-${startM.id}`,
          iconType: 'start_end',
          title: 'Punch In & Punch Out',
          locationLabel: 'Punch In & Out (A·B)',
          address: getBestKnownAddress(startM.address, endM.address, startM.subtitle, endM.subtitle) || undefined,
          punchInTime: startM.punchInTime || startM.recordedAt,
          punchInAddress: getBestKnownAddress(startM.punchInAddress, startM.address, startM.subtitle) || undefined,
          punchOutTime: endM.punchOutTime || endM.recordedAt,
          punchOutAddress: getBestKnownAddress(endM.punchOutAddress, endM.address, endM.subtitle) || undefined,
        };
      } else if (prev.iconType === 'start' && rawMarker.iconType === 'employee') {
        // Employee is still at Punch In point: keep single blue live pin with Punch In context merged in
        normalizedMarkers[existingIdx] = {
          ...rawMarker,
          locationLabel: rawMarker.locationLabel || 'Punch In & Live Location',
          address: getBestKnownAddress(rawMarker.address, prev.address, prev.subtitle, rawMarker.subtitle) || undefined,
          punchInTime: rawMarker.punchInTime || prev.punchInTime || prev.recordedAt,
          punchInAddress: getBestKnownAddress(rawMarker.punchInAddress, prev.punchInAddress, prev.address, prev.subtitle) || undefined,
        };
      } else if (prev.iconType === 'employee' && rawMarker.iconType === 'start') {
        normalizedMarkers[existingIdx] = {
          ...prev,
          locationLabel: prev.locationLabel || 'Punch In & Live Location',
          address: getBestKnownAddress(prev.address, rawMarker.address, rawMarker.subtitle, prev.subtitle) || undefined,
          punchInTime: prev.punchInTime || rawMarker.punchInTime || rawMarker.recordedAt,
          punchInAddress: getBestKnownAddress(prev.punchInAddress, rawMarker.punchInAddress, rawMarker.address, rawMarker.subtitle) || undefined,
        };
      }
      // For any other exact-coordinate collision (e.g. duplicate start/site), keep the primary marker without stacking a 2nd pin
    }

    // 5. Render Markers (Exact Leaflet iconAnchor positioning — zero double CSS translate!)
    markerInstancesRef.current.clear();

    normalizedMarkers.forEach((m) => {
      allBoundsCoords.push([m.lat, m.lng]);
      let iconHtml = '';
      let iconSize: [number, number] = [36, 46];
      let iconAnchor: [number, number] = [18, 46];
      let popupOffsetY = -42;

      if (m.iconType === 'start') {
        // Green Marker: Punch In (A)
        iconHtml = `
          <div style="position: relative; width: 32px; height: 42px; cursor: pointer; pointer-events: auto;">
            <div style="background: #16A34A; color: #FFFFFF; font-weight: 800; font-size: 12px; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 10px rgba(22, 163, 74, 0.42); border: 2.5px solid #FFFFFF; box-sizing: border-box;">
              A
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-top: 11px solid #16A34A; pointer-events: auto;"></div>
          </div>
        `;
        iconSize = [32, 42];
        iconAnchor = [16, 42];
        popupOffsetY = -38;
      } else if (m.iconType === 'end') {
        // Red Marker: Punch Out (B)
        iconHtml = `
          <div style="position: relative; width: 32px; height: 42px; cursor: pointer; pointer-events: auto;">
            <div style="background: #DC2626; color: #FFFFFF; font-weight: 800; font-size: 12px; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 10px rgba(220, 38, 38, 0.42); border: 2.5px solid #FFFFFF; box-sizing: border-box;">
              B
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-top: 11px solid #DC2626; pointer-events: auto;"></div>
          </div>
        `;
        iconSize = [32, 42];
        iconAnchor = [16, 42];
        popupOffsetY = -38;
      } else if (m.iconType === 'start_end') {
        // Combined Green/Red Pin: Punch In & Punch Out at the same location
        iconHtml = `
          <div style="position: relative; width: 40px; height: 48px; cursor: pointer; pointer-events: auto;">
            <div style="background: linear-gradient(135deg, #16A34A 0%, #16A34A 48%, #DC2626 52%, #DC2626 100%); color: #FFFFFF; font-weight: 800; font-size: 10.5px; letter-spacing: 0.02em; width: 38px; height: 38px; margin: 0 auto; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(14, 116, 144, 0.38); border: 2.5px solid #FFFFFF; box-sizing: border-box;">
              A·B
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-top: 11px solid #0E7490; pointer-events: auto;"></div>
          </div>
        `;
        iconSize = [40, 48];
        iconAnchor = [20, 48];
        popupOffsetY = -44;
      } else if (m.iconType === 'site') {
        // Orange Marker: Customer / Site / Vendor Visit
        iconHtml = `
          <div style="position: relative; width: 32px; height: 40px; cursor: pointer; pointer-events: auto;">
            <svg viewBox="0 0 384 512" width="32" height="40" style="display: block; filter: drop-shadow(0 3px 6px rgba(0,0,0,0.25));">
              <path fill="#D97706" d="M172.268 501.67C26.97 291.031 0 269.413 0 192 0 85.961 85.961 0 192 0s192 85.961 192 192c0 77.413-26.97 99.031-172.268 309.67-9.535 13.774-29.93 13.773-39.464 0z"/>
              <circle cx="192" cy="192" r="74" fill="#FFFFFF" />
              <circle cx="192" cy="192" r="42" fill="#B45309" />
            </svg>
          </div>
        `;
        iconSize = [32, 40];
        iconAnchor = [16, 40];
        popupOffsetY = -36;
      } else if (m.iconType === 'stale' || m.isStale) {
        // Grey Marker: Stale Location / Offline / Last Known
        iconHtml = `
          <div style="position: relative; width: 36px; height: 46px; cursor: pointer; pointer-events: auto;">
            <div style="width: 34px; height: 34px; margin: 0 auto; border-radius: 50%; background: #64748B; color: #FFFFFF; font-weight: 800; font-size: 10px; display: flex; align-items: center; justify-content: center; border: 2.5px solid #FFFFFF; box-shadow: 0 3px 8px rgba(100, 116, 139, 0.35); box-sizing: border-box;">
              OFF
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-top: 11px solid #64748B; pointer-events: auto;"></div>
          </div>
        `;
        iconSize = [36, 46];
        iconAnchor = [18, 46];
        popupOffsetY = -42;
      } else {
        // Blue Live Navigation Marker: Single clean pin pointer (only show heading arrow when actually moving)
        const pulseEffect =
          m.pulse !== false
            ? `<div style="position: absolute; top: 0; left: 1px; width: 38px; height: 38px; border-radius: 50%; background: rgba(29, 78, 216, 0.24); animation: ping 1.8s cubic-bezier(0, 0, 0.2, 1) infinite; pointer-events: none;"></div>`
            : '';

        const isActivelyMoving =
          typeof m.speed === 'number' &&
          m.speed >= 3 &&
          typeof m.heading === 'number' &&
          Number.isFinite(m.heading) &&
          m.heading > 0;
        const headingArrow = isActivelyMoving
          ? `<div style="position: absolute; top: -9px; left: 50%; transform: translateX(-50%) rotate(${m.heading}deg); transform-origin: 50% 28px; width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 8px solid #0E7490; pointer-events: none;"></div>`
          : '';

        const initial = escapeHtmlText((m.title || 'U').trim().charAt(0).toUpperCase() || 'U');
        const avatarImg = m.avatar
          ? `<img src="${escapeHtmlText(m.avatar)}" style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover; display: block;" />`
          : `<div style="width: 32px; height: 32px; border-radius: 50%; background: #1D4ED8; color: #FFFFFF; font-weight: 800; font-size: 13px; display: flex; align-items: center; justify-content: center;">${initial}</div>`;

        iconHtml = `
          <div style="position: relative; width: 40px; height: 48px; cursor: pointer; pointer-events: auto;">
            ${pulseEffect}
            ${headingArrow}
            <div style="position: relative; width: 38px; height: 38px; margin: 0 auto; border-radius: 50%; background: #FFFFFF; box-shadow: 0 4px 12px rgba(29, 78, 216, 0.35); border: 2.5px solid #1D4ED8; display: flex; align-items: center; justify-content: center; z-index: 2; box-sizing: border-box;">
              ${avatarImg}
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-top: 11px solid #1D4ED8; z-index: 1; pointer-events: auto;"></div>
          </div>
        `;
        iconSize = [40, 48];
        iconAnchor = [20, 48];
        popupOffsetY = -44;

        // Draw GPS Accuracy Circle centered accurately on the pin tip
        const accuracyRadius = Math.max(10, Math.min(100, Math.round(m.accuracy || 15)));
        const accCircle = L.circle([m.lat, m.lng], {
          radius: accuracyRadius,
          color: '#1D4ED8',
          fillColor: '#93C5FD',
          fillOpacity: 0.14,
          weight: 1,
          dashArray: '3, 4',
          interactive: false,
        });
        leafletLayerGroupRef.current?.addLayer(accCircle);
      }

      const customIcon = L.divIcon({
        className: 'vrm-tracking-map-marker',
        html: iconHtml,
        iconSize,
        iconAnchor,
      });

      const marker = L.marker([m.lat, m.lng], {
        icon: customIcon,
        zIndexOffset: m.iconType === 'employee' ? 300 : m.iconType === 'end' || m.iconType === 'start_end' ? 200 : 100,
      });

      const knownInitialAddr =
        getBestKnownAddress(m.address, m.punchInAddress, m.punchOutAddress, m.subtitle) ||
        getCachedLocationAddress(m.lat, m.lng);

      const initialPopupContent = m.popupHtml
        ? m.popupHtml
        : buildMarkerPopupHtml(m, knownInitialAddr, !knownInitialAddr);

      marker.bindPopup(initialPopupContent, {
        closeButton: true,
        maxWidth: 320,
        minWidth: 230,
        offset: [0, popupOffsetY],
        autoPan: true,
        autoPanPaddingTopLeft: L.point(24, 56),
        autoPanPaddingBottomRight: L.point(24, showPlaybackControls ? 115 : 32),
      });

      // Subtle hover hint so users immediately see pins/arrows are clickable for address
      if (m.title) {
        marker.bindTooltip(`${m.title} · Click pin for address`, {
          direction: 'top',
          offset: [0, popupOffsetY],
          opacity: 0.92,
        });
      }

      marker.on('click', () => {
        activePopupMarkerIdRef.current = m.id;
        marker.closeTooltip();
        onMarkerClickRef.current?.(m);
        marker.openPopup();
      });

      marker.on('popupopen', () => {
        activePopupMarkerIdRef.current = m.id;
        marker.closeTooltip();
        if (m.popupHtml) return;
        const alreadyKnown =
          getBestKnownAddress(m.address, m.subtitle) || getCachedLocationAddress(m.lat, m.lng);
        if (alreadyKnown) {
          marker.setPopupContent(buildMarkerPopupHtml(m, alreadyKnown, false));
          return;
        }
        resolveLocationAddress(m.lat, m.lng).then((resolved) => {
          marker.setPopupContent(buildMarkerPopupHtml(m, resolved, false));
        });
      });

      marker.on('popupclose', () => {
        if (!isRebuildingLayersRef.current && activePopupMarkerIdRef.current === m.id) {
          activePopupMarkerIdRef.current = null;
        }
      });

      markerInstancesRef.current.set(m.id, marker);
      leafletLayerGroupRef.current?.addLayer(marker);

      if (activePopupMarkerIdRef.current === m.id) {
        setTimeout(() => {
          if (markerInstancesRef.current.get(m.id) === marker) {
            marker.openPopup();
          }
        }, 0);
      }
    });

    // 6. Customer & Site Visit Stops
    if (showStops && stops && stops.length > 0) {
      stops.forEach((st, idx) => {
        if (!isValidCoordinate(st.latitude, st.longitude)) return;
        const stopHtml = `
          <div style="position: relative; width: 28px; height: 38px; cursor: pointer; pointer-events: auto;">
            <div style="background: #D97706; color: #FFFFFF; font-weight: 800; font-size: 11px; width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid #FFFFFF; box-shadow: 0 3px 8px rgba(217, 119, 6, 0.45); box-sizing: border-box;">
              ${idx + 1}
            </div>
            <div style="position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 10px solid #D97706; pointer-events: auto;"></div>
          </div>
        `;
        const stopIcon = L.divIcon({
          className: 'vrm-stop-marker',
          html: stopHtml,
          iconSize: [28, 38],
          iconAnchor: [14, 38],
        });
        const stopMarker = L.marker([st.latitude, st.longitude], { icon: stopIcon });
        const durationMins = Math.max(1, Math.round((st.durationSeconds || 0) / 60));
        const renderStopPopup = (addrText: string) => `
          <div style="font-family: inherit; font-size: 12px; padding: 2px 0; min-width: 210px; max-width: 280px;">
            <strong style="color: #D97706;">Stop #${idx + 1}: ${escapeHtmlText(st.stopType || 'Site Visit')}</strong>
            <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:7px 9px;margin:6px 0;color:#0F172A;font-size:11.5px;font-weight:600;line-height:1.35;">
              ${escapeHtmlText(addrText)}
            </div>
            <span style="color: #64748B; font-size: 11px;">Dwell Duration: <strong>${durationMins} mins</strong></span>
          </div>
        `;
        const initialStopAddr =
          getBestKnownAddress(st.address) ||
          getCachedLocationAddress(st.latitude, st.longitude) ||
          'Resolving location address...';
        stopMarker.bindPopup(renderStopPopup(initialStopAddr), { closeButton: true, offset: [0, -34] });
        stopMarker.on('popupopen', () => {
          const known = getBestKnownAddress(st.address) || getCachedLocationAddress(st.latitude, st.longitude);
          if (known) {
            stopMarker.setPopupContent(renderStopPopup(known));
            return;
          }
          resolveLocationAddress(st.latitude, st.longitude).then((addr) => {
            stopMarker.setPopupContent(
              renderStopPopup(addr || `GPS (${st.latitude.toFixed(5)}, ${st.longitude.toFixed(5)})`)
            );
          });
        });
        leafletLayerGroupRef.current?.addLayer(stopMarker);
      });
    }

    allBoundsRef.current = allBoundsCoords;

    // Auto-fit bounds only when the coordinate set actually changes so clicking pins doesn't fight user zoom
    const boundsSignature = allBoundsCoords
      .map(([la, ln]) => `${la.toFixed(4)},${ln.toFixed(4)}`)
      .join('|');
    if (autoFitBounds && leafletMapRef.current && !followLive && boundsSignature && boundsSignature !== lastBoundsSignatureRef.current) {
      lastBoundsSignatureRef.current = boundsSignature;
      if (allBoundsCoords.length > 1) {
        leafletMapRef.current.fitBounds(L.latLngBounds(allBoundsCoords), {
          padding: [46, 46],
          maxZoom: 16,
          animate: false,
        });
      } else if (allBoundsCoords.length === 1) {
        leafletMapRef.current.setView(allBoundsCoords[0], Math.max(leafletMapRef.current.getZoom(), 14), {
          animate: false,
        });
      }
    }
  }, [markers, routePoints, detailedPoints, activeSegments, stops, circle, showBreadcrumbs, showGaps, showStops, showPlaybackControls, autoFitBounds, followLive]);

  // Allow parent cards (e.g. Punch In / Punch Out summary cards) to focus a pin and open its address popup
  useEffect(() => {
    if (!focusMarkerId || !leafletMapRef.current) return;
    let target = markerInstancesRef.current.get(focusMarkerId);
    if (!target) {
      // Fallback to combined start_end marker when Punch In & Punch Out share a single point
      for (const [id, mk] of markerInstancesRef.current.entries()) {
        if (id.includes(focusMarkerId) || id.startsWith('combined-start-end-')) {
          target = mk;
          break;
        }
      }
    }
    if (target) {
      const latlng = target.getLatLng();
      leafletMapRef.current.setView(latlng, Math.max(leafletMapRef.current.getZoom(), 15), { animate: true });
      target.openPopup();
    }
  }, [focusMarkerId, focusRequestSeq]);

  // Update Moving Playback Marker — only render during active playback so we never duplicate/clutter the Punch In marker
  useEffect(() => {
    if (!leafletMapRef.current) return;
    if (!showPlaybackControls || !isPlaying || !currentFrame) {
      if (leafletPlaybackMarkerRef.current) {
        leafletPlaybackMarkerRef.current.remove();
        leafletPlaybackMarkerRef.current = null;
      }
      return;
    }

    const latlng: [number, number] = [currentFrame.lat, currentFrame.lng];
    const heading = currentFrame.heading || 0;
    const isGap = currentFrame.segmentType === 'unverified_gap';

    const playbackIconHtml = `
      <div style="position: relative; width: 38px; height: 38px;">
        <div style="position: absolute; inset: -4px; border-radius: 50%; background: ${isGap ? 'rgba(217, 119, 6, 0.28)' : 'rgba(29, 78, 216, 0.28)'
      }; animation: ping 1.2s cubic-bezier(0, 0, 0.2, 1) infinite; pointer-events: none;"></div>
        <div style="position: absolute; top: -9px; left: 50%; transform: translateX(-50%) rotate(${heading}deg); transform-origin: 50% 28px; width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 9px solid ${isGap ? '#D97706' : '#1D4ED8'
      }; pointer-events: none;"></div>
        <div style="width: 34px; height: 34px; margin: 2px auto; border-radius: 50%; background: ${isGap ? '#D97706' : '#1D4ED8'
      }; color: #FFFFFF; border: 2.5px solid #FFFFFF; box-shadow: 0 3px 10px rgba(15, 23, 42, 0.35); display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 800; box-sizing: border-box;">
          ${isGap ? 'GAP' : (currentFrame.speedKmh > 0 ? `${currentFrame.speedKmh}k` : '•')}
        </div>
      </div>
    `;

    const customIcon = L.divIcon({
      className: 'vrm-leaflet-playback-pin',
      html: playbackIconHtml,
      iconSize: [38, 38],
      iconAnchor: [19, 19],
    });

    if (!leafletPlaybackMarkerRef.current) {
      leafletPlaybackMarkerRef.current = L.marker(latlng, {
        icon: customIcon,
        zIndexOffset: 1000,
      }).addTo(leafletMapRef.current);
    } else {
      leafletPlaybackMarkerRef.current.setLatLng(latlng);
      leafletPlaybackMarkerRef.current.setIcon(customIcon);
    }

    if (isPlaying) {
      leafletMapRef.current.panTo(latlng, { animate: true, duration: 0.25 });
    }
  }, [currentFrame, isPlaying, showPlaybackControls]);

  // Route Playback Timer
  useEffect(() => {
    if (!isPlaying || playbackFrames.length < 2) return;

    const timer = setInterval(() => {
      setFrameIndex((prev) => {
        const next = prev + 1;
        if (next >= playbackFrames.length) {
          setIsPlaying(false);
          return 0;
        }
        const f = playbackFrames[next];
        if (onPlaybackProgress && detailedPoints[f.pointIndex]) {
          onPlaybackProgress(detailedPoints[f.pointIndex], f.pointIndex);
        }
        return next;
      });
    }, Math.max(70, Math.round(300 / playbackSpeed)));

    return () => clearInterval(timer);
  }, [isPlaying, playbackSpeed, playbackFrames, detailedPoints]);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: typeof height === 'number' ? `${height}px` : height,
      }}
    >
      {/* Map Container */}
      <div
        ref={containerRef}
        className={`tracking-map-container ${className}`}
        style={{
          width: '100%',
          height: '100%',
          borderRadius: '16px',
          overflow: 'hidden',
          border: '1px solid #E2E8F0',
          position: 'relative',
          zIndex: 1,
        }}
      />

      {/* Unified Map Controls (Top Right Overlay) */}
      {showControls && (
        <div
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            alignItems: 'flex-end',
          }}
        >
          {/* Layer Selector (Only in full/advanced mode) */}
          {!essentialControlsOnly && (
            <div
              style={{
                display: 'flex',
                backgroundColor: 'rgba(255, 255, 255, 0.96)',
                backdropFilter: 'blur(8px)',
                borderRadius: '10px',
                padding: '3px',
                border: '1px solid #CBD5E1',
                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                gap: '2px',
              }}
            >
              <button
                type="button"
                onClick={() => setTileStyle('osm_standard')}
                style={{
                  padding: '4px 8px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  backgroundColor: tileStyle === 'osm_standard' ? '#0E7490' : 'transparent',
                  color: tileStyle === 'osm_standard' ? '#FFFFFF' : '#64748B',
                  transition: 'all 0.15s',
                }}
              >
                OSM Standard
              </button>
              <button
                type="button"
                onClick={() => setTileStyle('esri_streets')}
                style={{
                  padding: '4px 8px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  backgroundColor: tileStyle === 'esri_streets' ? '#0E7490' : 'transparent',
                  color: tileStyle === 'esri_streets' ? '#FFFFFF' : '#64748B',
                  transition: 'all 0.15s',
                }}
              >
                Esri Streets
              </button>
            </div>
          )}

          {/* Action Toolbar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              backgroundColor: 'rgba(255, 255, 255, 0.96)',
              backdropFilter: 'blur(8px)',
              borderRadius: '10px',
              padding: '3px 4px',
              border: '1px solid #CBD5E1',
              boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
              gap: '4px',
            }}
          >
            {/* Zoom In */}
            <button
              type="button"
              onClick={() => leafletMapRef.current?.zoomIn()}
              style={{
                padding: '6px',
                borderRadius: '7px',
                border: 'none',
                backgroundColor: 'transparent',
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Zoom In"
            >
              <Plus size={15} />
            </button>

            {/* Zoom Out */}
            <button
              type="button"
              onClick={() => leafletMapRef.current?.zoomOut()}
              style={{
                padding: '6px',
                borderRadius: '7px',
                border: 'none',
                backgroundColor: 'transparent',
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Zoom Out"
            >
              <Minus size={15} />
            </button>

            {/* Fit Entire Route */}
            <button
              type="button"
              onClick={handleFitBounds}
              style={{
                padding: '6px',
                borderRadius: '7px',
                border: 'none',
                backgroundColor: 'transparent',
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Fit Entire Route"
            >
              <Locate size={15} />
            </button>

            {!essentialControlsOnly && (
              <>
                {/* Recenter */}
                <button
                  type="button"
                  onClick={handleRecenter}
                  style={{
                    padding: '6px',
                    borderRadius: '7px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: '#334155',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  title="Recenter Live Location"
                >
                  <Crosshair size={15} />
                </button>

                {/* Follow Live Location Toggle */}
                <button
                  type="button"
                  onClick={() => setFollowLive(!followLive)}
                  style={{
                    padding: '5px 8px',
                    borderRadius: '7px',
                    border: 'none',
                    backgroundColor: followLive ? '#ECFEFF' : 'transparent',
                    color: followLive ? '#0E7490' : '#64748B',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                  }}
                  title={followLive ? 'Disable Auto-Follow' : 'Enable Auto-Follow Live Employee'}
                >
                  <LocateFixed size={14} color={followLive ? '#0E7490' : '#64748B'} />
                  <span>Follow</span>
                </button>

                {/* Toggle Breadcrumbs */}
                <button
                  type="button"
                  onClick={() => setShowBreadcrumbs(!showBreadcrumbs)}
                  style={{
                    padding: '4px 6px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: showBreadcrumbs ? '#F1F5F9' : 'transparent',
                    color: showBreadcrumbs ? '#0E7490' : '#94A3B8',
                    cursor: 'pointer',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                  }}
                  title="Show / Hide Recorded GPS Fix Dots"
                >
                  Fixes
                </button>

                {/* Toggle Gaps */}
                <button
                  type="button"
                  onClick={() => setShowGaps(!showGaps)}
                  style={{
                    padding: '4px 6px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: showGaps ? '#FEF3C7' : 'transparent',
                    color: showGaps ? '#B45309' : '#94A3B8',
                    cursor: 'pointer',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                  }}
                  title="Show / Hide Missing GPS Gaps"
                >
                  Gaps
                </button>
              </>
            )}

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              style={{
                padding: '6px',
                borderRadius: '7px',
                border: 'none',
                backgroundColor: 'transparent',
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title={isFullscreen ? 'Exit Full Screen' : 'Full Screen Map'}
            >
              {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          </div>
        </div>
      )}

      {/* Standardized Bottom-Left Map Legend */}
      {!hideLegend && (
        <div
          style={{
            position: 'absolute',
            bottom: showPlaybackControls && playbackFrames.length > 1 ? '70px' : '12px',
            left: '12px',
            zIndex: 1000,
            backgroundColor: 'rgba(255, 255, 255, 0.94)',
            backdropFilter: 'blur(8px)',
            borderRadius: '10px',
            padding: '6px 12px',
            border: '1px solid #CBD5E1',
            boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
            fontSize: '0.72rem',
            fontWeight: 700,
            color: '#334155',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: '#16A34A', display: 'inline-block' }} />
            Punch In (A)
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '14px', height: '3px', backgroundColor: '#1D4ED8', display: 'inline-block', borderRadius: '2px' }} />
            Travel Route
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: '#D97706', display: 'inline-block' }} />
            Site Visit
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: '#DC2626', display: 'inline-block' }} />
            Punch Out (B)
          </span>
        </div>
      )}


      {/* Advanced Route Playback Controller (Bottom Center) */}
      {showPlaybackControls && playbackFrames.length > 1 && (
        <div
          style={{
            position: 'absolute',
            bottom: '12px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            backgroundColor: 'rgba(255, 255, 255, 0.98)',
            backdropFilter: 'blur(10px)',
            borderRadius: '16px',
            padding: '10px 16px',
            border: '1px solid #CBD5E1',
            boxShadow: '0 10px 25px -4px rgba(15, 23, 42, 0.18)',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            width: 'min(94%, 680px)',
            flexWrap: 'wrap',
          }}
        >
          {/* Play / Pause Toggle */}
          <button
            type="button"
            onClick={() => setIsPlaying(!isPlaying)}
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '50%',
              backgroundColor: '#1D4ED8',
              color: '#FFFFFF',
              border: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
              boxShadow: '0 3px 8px rgba(29, 78, 216, 0.35)',
              transition: 'transform 0.1s',
            }}
            title={isPlaying ? 'Pause Playback' : 'Play Travelled Route'}
          >
            {isPlaying ? <Pause size={16} /> : <Play size={16} style={{ marginLeft: '2px' }} />}
          </button>

          {/* Restart Button */}
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setFrameIndex(0);
            }}
            style={{
              background: '#F1F5F9',
              border: 'none',
              borderRadius: '9px',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: '#475569',
              flexShrink: 0,
            }}
            title="Restart from Start"
          >
            <RotateCcw size={15} />
          </button>

          {/* Interactive Timeline Scrubber & Live Telemetry Readout */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', flex: 1, minWidth: '180px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '0.72rem',
                color: '#334155',
                fontWeight: 700,
              }}
            >
              <span>
                {currentFrame?.gapNote ? (
                  <span style={{ color: '#B45309', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <AlertTriangle size={12} /> {currentFrame.gapNote}
                  </span>
                ) : (
                  <span>
                    Point <strong>{(currentFrame?.pointIndex ?? 0) + 1}</strong> of {detailedPoints.length} ·{' '}
                    <strong style={{ color: '#0E7490' }}>
                      {((currentFrame?.cumulativeVerifiedMeters || 0) / 1000).toFixed(2)} KM
                    </strong>{' '}
                    {currentFrame && currentFrame.speedKmh > 0 ? `· ${currentFrame.speedKmh} km/h` : ''}
                  </span>
                )}
              </span>
              <span style={{ color: '#0F172A', fontVariantNumeric: 'tabular-nums' }}>
                {currentFrame?.recordedAt
                  ? new Date(currentFrame.recordedAt).toLocaleTimeString('en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: true,
                  })
                  : ''}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={playbackFrames.length - 1}
              value={frameIndex}
              onChange={(e) => {
                const idx = Number(e.target.value);
                setFrameIndex(idx);
                const f = playbackFrames[idx];
                if (onPlaybackProgress && f && detailedPoints[f.pointIndex]) {
                  onPlaybackProgress(detailedPoints[f.pointIndex], f.pointIndex);
                }
              }}
              style={{
                width: '100%',
                accentColor: '#1D4ED8',
                cursor: 'pointer',
                margin: 0,
                height: '6px',
              }}
            />
          </div>

          {/* Speeds: 1x, 2x, 5x, 10x */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '3px', flexShrink: 0 }}>
            {[1, 2, 5, 10].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setPlaybackSpeed(s)}
                style={{
                  padding: '4px 8px',
                  borderRadius: '6px',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  border: playbackSpeed === s ? '1.5px solid #1D4ED8' : '1px solid #E2E8F0',
                  backgroundColor: playbackSpeed === s ? '#EFF6FF' : '#FFFFFF',
                  color: playbackSpeed === s ? '#1D4ED8' : '#64748B',
                  cursor: 'pointer',
                }}
              >
                {s}x
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
