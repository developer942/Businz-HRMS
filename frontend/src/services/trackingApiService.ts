// ==============================================================================
// VRM Enterprise HRMS — Tracking API Client Service
// ==============================================================================

import { API_BASE_URL } from '../config/api';
import { authService } from './authService';
import {
  FieldAssignment,
  FieldTripSession,
  LocationPoint,
  TrackingAlert,
  TrackingOverviewMetrics,
} from '../types/tracking';

const getApiBase = () => `${API_BASE_URL}`;

const getAuthToken = (): string | null => {
  return (
    authService.getToken() ||
    localStorage.getItem('vrm_hrms_auth_token') ||
    sessionStorage.getItem('vrm_hrms_auth_token') ||
    localStorage.getItem('token') ||
    null
  );
};

const getHeaders = (extra: Record<string, string> = {}) => {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
};

const trackingFetch = (url: string, init?: RequestInit) => authService.authFetch(url, init);

export const trackingApiService = {
  // Assignments
  async getAssignments(filters?: { date?: string; status?: string; employeeId?: string }): Promise<FieldAssignment[]> {
    try {
      const params = new URLSearchParams();
      if (filters?.date) params.append('date', filters.date);
      if (filters?.status) params.append('status', filters.status);
      if (filters?.employeeId) params.append('employeeId', filters.employeeId);

      const res = await trackingFetch(`${getApiBase()}/tracking/assignments?${params.toString()}`, {
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success && Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.warn('[trackingApiService] getAssignments failed:', err);
      return [];
    }
  },

  async createAssignment(assignment: Partial<FieldAssignment>): Promise<FieldAssignment | null> {
    try {
      const res = await authService.authFetch(`${getApiBase()}/tracking/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assignment),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.error('[trackingApiService] createAssignment error:', err);
      return null;
    }
  },

  async updateAssignment(id: string, updates: Partial<FieldAssignment>): Promise<FieldAssignment | null> {
    try {
      const res = await authService.authFetch(`${getApiBase()}/tracking/assignments/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.error('[trackingApiService] updateAssignment error:', err);
      return null;
    }
  },

  // Trips & Sessions
  async startTrip(params: {
    tripId?: string;
    assignmentId: string;
    employeeId: string;
    startLat: number;
    startLng: number;
    startAddress?: string;
  }): Promise<FieldTripSession | null> {
    try {
      const res = await authService.authFetch(`${getApiBase()}/tracking/trips/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.error('[trackingApiService] startTrip error:', err);
      return null;
    }
  },

  async recordLocationPoints(points: LocationPoint | LocationPoint[]): Promise<{
    added: number;
    accepted: number;
    totalKm: number;
    recordedKm: number;
    roadMatchedKm: number;
  } | null> {
    try {
      const res = await authService.authFetch(`${getApiBase()}/tracking/points`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(points),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.warn('[trackingApiService] recordLocationPoints error:', err);
      return null;
    }
  },

  async endTrip(
    tripId: string,
    endLat: number,
    endLng: number,
    endAddress?: string,
    totalKm?: number
  ): Promise<FieldTripSession | null> {
    try {
      const res = await trackingFetch(`${getApiBase()}/tracking/trips/${tripId}/end`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ endLat, endLng, endAddress, totalKm }),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.error('[trackingApiService] endTrip error:', err);
      return null;
    }
  },

  async reportTrackingGap(
    tripId: string,
    reason: string,
    occurredAt?: string,
    options?: {
      trackingSource?: string;
      cause?: string;
      eventId?: string;
      latitude?: number;
      longitude?: number;
      accuracyMeters?: number;
    }
  ): Promise<FieldTripSession | null> {
    try {
      const res = await trackingFetch(`${getApiBase()}/tracking/trips/${tripId}/gap`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          reason,
          occurredAt: occurredAt || new Date().toISOString(),
          trackingSource: options?.trackingSource || 'browser_watch',
          ...(options?.cause ? { cause: options.cause } : {}),
          ...(options?.eventId ? { eventId: options.eventId } : {}),
          ...(options?.latitude !== undefined ? { latitude: options.latitude } : {}),
          ...(options?.longitude !== undefined ? { longitude: options.longitude } : {}),
          ...(options?.accuracyMeters !== undefined ? { accuracyMeters: options.accuracyMeters } : {}),
        }),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.warn('[trackingApiService] reportTrackingGap error:', err);
      return null;
    }
  },

  async reportTrackingRecovery(
    tripId: string,
    options?: {
      trackingSource?: string;
      cause?: string;
      reason?: string;
      occurredAt?: string;
      latitude?: number;
      longitude?: number;
      accuracyMeters?: number;
    }
  ): Promise<{ resolvedAlertIds: string[]; resolvedCount: number } | null> {
    try {
      const res = await trackingFetch(`${getApiBase()}/tracking/trips/${tripId}/recover`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          trackingSource: options?.trackingSource || 'browser_watch',
          ...(options?.cause ? { cause: options.cause } : {}),
          ...(options?.reason ? { reason: options.reason } : {}),
          occurredAt: options?.occurredAt || new Date().toISOString(),
          ...(options?.latitude !== undefined ? { latitude: options.latitude } : {}),
          ...(options?.longitude !== undefined ? { longitude: options.longitude } : {}),
          ...(options?.accuracyMeters !== undefined ? { accuracyMeters: options.accuracyMeters } : {}),
        }),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.warn('[trackingApiService] reportTrackingRecovery error:', err);
      return null;
    }
  },

  async getTrips(filters?: { employeeId?: string; status?: string }): Promise<FieldTripSession[]> {
    try {
      const params = new URLSearchParams();
      if (filters?.employeeId) params.append('employeeId', filters.employeeId);
      if (filters?.status) params.append('status', filters.status);

      const res = await trackingFetch(`${getApiBase()}/tracking/trips?${params.toString()}`, {
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success && Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.warn('[trackingApiService] getTrips error:', err);
      return [];
    }
  },

  async getTripLocationPoints(tripId: string): Promise<LocationPoint[]> {
    try {
      const res = await fetch(`${getApiBase()}/tracking/points/${tripId}`, {
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success && Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.warn('[trackingApiService] getTripLocationPoints error:', err);
      return [];
    }
  },

  async getOverview(): Promise<TrackingOverviewMetrics | null> {
    try {
      const res = await fetch(`${getApiBase()}/tracking/overview`, {
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.warn('[trackingApiService] getOverview error:', err);
      return null;
    }
  },

  async getAlerts(status?: string): Promise<TrackingAlert[]> {
    try {
      const params = new URLSearchParams();
      if (status) params.append('status', status);

      const res = await trackingFetch(`${getApiBase()}/tracking/alerts?${params.toString()}`, {
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success && Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.warn('[trackingApiService] getAlerts error:', err);
      return [];
    }
  },

  async resolveAlert(alertId: string): Promise<TrackingAlert | null> {
    try {
      const res = await trackingFetch(`${getApiBase()}/tracking/alerts/${alertId}/resolve`, {
        method: 'PUT',
        headers: getHeaders(),
      });
      const data = await res.json();
      return data?.success ? data.data : null;
    } catch (err) {
      console.error('[trackingApiService] resolveAlert error:', err);
      return null;
    }
  },

  /**
   * Subscribes to real-time Server-Sent Events (SSE) live telemetry stream using
   * an authenticated fetch stream with the Authorization Bearer header.
   * Never places login tokens in URL query parameters so tokens never appear in server/proxy logs.
   * Returns a cleanup function to abort the stream and stop reconnection.
   */
  subscribeToLiveStream(
    onEvent: (event: any) => void,
    onError?: (err: any) => void
  ): () => void {
    const sseUrl = `${getApiBase()}/tracking/live-stream`;
    let closed = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 2000;

    const scheduleReconnect = () => {
      if (closed) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 15000);
    };

    const connect = async () => {
      if (closed) return;
      const controller = new AbortController();
      activeController = controller;
      try {
        const res = await trackingFetch(sseUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const err = new Error(`Live tracking stream unavailable (HTTP ${res.status})`);
          if (onError) onError(err);
          if (res.status !== 401 && res.status !== 403) {
            scheduleReconnect();
          }
          return;
        }

        retryDelayMs = 2000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          // SSE frames are separated by blank lines (\n\n or \r\n\r\n)
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const rawData = dataLines.join('\n').trim();
            if (!rawData) continue;
            try {
              const parsed = JSON.parse(rawData);
              onEvent(parsed);
            } catch (parseErr) {
              console.warn('[trackingApiService] SSE parse error:', parseErr);
            }
          }
        }

        if (!closed) {
          scheduleReconnect();
        }
      } catch (err: any) {
        if (closed || err?.name === 'AbortError') return;
        if (onError) onError(err);
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    };
  },
};
