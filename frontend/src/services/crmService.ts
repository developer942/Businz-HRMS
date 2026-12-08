/**
 * WhatsApp CRM Frontend Service for BUSINZ HRMS
 * Interacts with /api/v1/crm endpoints
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */

import { API_BASE_URL } from '../config/api';
import { authService } from './authService';
import type {
  CrmContact,
  CrmTag,
  CrmConversation,
  CrmConversationCounts,
  CrmConversationStatus,
  CrmMessage,
  CrmBroadcast,
  CrmBroadcastRecipient,
  CrmAnalyticsKPIs,
  CrmTemplate,
  CrmConsentStatus
} from '../types/crm';

const getApiBase = () => {
  const base = `${API_BASE_URL}`;
  return base.endsWith('/api/v1') ? `${base}/crm` : `${base}/api/v1/crm`;
};

const getAuthToken = (): string | null => {
  return authService.getToken() || localStorage.getItem('token') || null;
};

const getHeaders = (extra: Record<string, string> = {}) => {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
};

const META_MEDIA_ID_REGEX = /^[A-Za-z0-9._-]{4,128}$/;
const MIME_EXT_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
};

export interface ResolvedCrmMedia {
  objectUrl: string;
  mimeType: string;
  filename: string;
  isObjectUrl: boolean;
}

const MAX_MEDIA_OBJ_CACHE = 80;
const mediaObjectUrlCache = new Map<string, ResolvedCrmMedia>();
const mediaInFlightPromises = new Map<string, Promise<ResolvedCrmMedia>>();

const parseFilenameFromDisposition = (headerValue: string | null): string | null => {
  if (!headerValue) return null;
  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const quotedMatch = headerValue.match(/filename="([^"]+)"/i);
  if (quotedMatch?.[1]) return quotedMatch[1].trim();
  const bareMatch = headerValue.match(/filename=([^;\n]+)/i);
  return bareMatch?.[1]?.trim().replace(/^["']|["']$/g, '') || null;
};

const deriveFallbackFilename = (mediaRef: string, mimeType: string, fallback?: string): string => {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const ext = MIME_EXT_MAP[cleanMime] || '';
  const cleanedFallback = (fallback || '').trim();
  if (cleanedFallback) {
    if (ext && !/\.[A-Za-z0-9]{2,5}$/.test(cleanedFallback)) {
      return `${cleanedFallback}.${ext}`;
    }
    return cleanedFallback;
  }
  const shortId = mediaRef.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'file';
  return `whatsapp-media-${shortId}${ext ? `.${ext}` : ''}`;
};

const triggerBrowserDownload = (href: string, filename: string) => {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

export const isRenderableHeaderMediaUrl = (url?: string | null): boolean => {
  const clean = String(url || '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (
    lower.includes('scontent.whatsapp.net') ||
    lower.includes('scontent.') ||
    lower.includes('fbcdn.net') ||
    lower.includes('lookaside.fbsbx.com')
  ) {
    return false;
  }
  return (
    /^https?:\/\//i.test(clean) ||
    clean.startsWith('/api/v1/crm/public-media/') ||
    clean.startsWith('/api/crm/public-media/') ||
    clean.startsWith('data:')
  );
};

export const resolveTemplateHeaderImageUrl = (
  tmpl?: { headerType?: string | null; headerContent?: string | null; headerExample?: string[] | null } | null,
  fallback: string | null = 'https://hrms.businz.com/vrm-banner.png'
): string | null => {
  if (!tmpl) return null;
  const type = String(tmpl.headerType || 'NONE').toUpperCase();
  if (!['IMAGE', 'VIDEO', 'DOCUMENT'].includes(type)) return null;
  if (isRenderableHeaderMediaUrl(tmpl.headerContent)) {
    return String(tmpl.headerContent).trim();
  }
  const ex0 = Array.isArray(tmpl.headerExample) ? tmpl.headerExample[0] : null;
  if (isRenderableHeaderMediaUrl(ex0)) {
    return String(ex0).trim();
  }
  return type === 'IMAGE' ? fallback : null;
};

export const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });

export const crmService = {
  // 1. Health
  async getHealth(): Promise<{ success: boolean; data?: { connected: boolean; displayPhoneNumber?: string; qualityRating?: string; verifiedName?: string; error?: string }; error?: string }> {
    try {
      const res = await fetch(`${getApiBase()}/health`, { credentials: 'omit', headers: getHeaders() });
      return await res.json();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Network failure' };
    }
  },

  // 2. Contacts
  async getContacts(params?: {
    category?: string;
    tag?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ contacts: CrmContact[]; total: number }> {
    const q = new URLSearchParams();
    if (params?.category) q.append('category', params.category);
    if (params?.tag) q.append('tag', params.tag);
    if (params?.search) q.append('search', params.search);
    if (params?.limit) q.append('limit', String(params.limit));
    if (params?.offset) q.append('offset', String(params.offset));

    const url = `${getApiBase()}/contacts?${q.toString()}`;
    const res = await fetch(url, { headers: getHeaders() });
    const data = await res.json();
    return { contacts: data.data || [], total: data.total || 0 };
  },

  async getContactById(id: string): Promise<CrmContact | null> {
    const res = await fetch(`${getApiBase()}/contacts/${id}`, { headers: getHeaders() });
    const data = await res.json();
    return data.data || null;
  },

  async upsertContact(contact: Partial<CrmContact>): Promise<CrmContact> {
    const res = await fetch(`${getApiBase()}/contacts`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(contact)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to save contact');
    return data.data;
  },

  async deleteContact(id: string): Promise<boolean> {
    const res = await fetch(`${getApiBase()}/contacts/${id}`, {
      method: 'DELETE',
      headers: getHeaders()
    });
    const data = await res.json();
    return !!data.success;
  },

  async recordConsent(contactId: string, payload: {
    consentStatus: CrmConsentStatus;
    consentDate?: string;
    source?: string;
    notes?: string;
  }): Promise<CrmContact> {
    const res = await fetch(`${getApiBase()}/contacts/${contactId}/consent`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to record consent');
    return data.data;
  },

  async updateContactAvatar(contactId: string, avatarUrl: string): Promise<CrmContact> {
    const res = await fetch(`${getApiBase()}/contacts/${contactId}/avatar`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ avatarUrl })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to update avatar');
    return data.data;
  },

  // 3. Tags
  async getTags(): Promise<CrmTag[]> {
    const res = await fetch(`${getApiBase()}/tags`, { headers: getHeaders() });
    const data = await res.json();
    return data.data || [];
  },

  async createTag(name: string, color?: string): Promise<CrmTag> {
    const res = await fetch(`${getApiBase()}/tags`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ name, color })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to create tag');
    return data.data;
  },

  async assignTag(contactId: string, tagId: string): Promise<void> {
    const res = await fetch(`${getApiBase()}/contacts/${contactId}/tags`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ tagId })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to assign tag');
  },

  async removeTag(contactId: string, tagId: string): Promise<void> {
    const res = await fetch(`${getApiBase()}/contacts/${contactId}/tags/${tagId}`, {
      method: 'DELETE',
      headers: getHeaders()
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to remove tag');
  },

  // 4. Conversations
  async getConversationsWithMeta(params?: {
    status?: string;
    assignedEmployeeId?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ conversations: CrmConversation[]; total: number; counts?: CrmConversationCounts }> {
    const q = new URLSearchParams();
    if (params?.status) q.append('status', params.status);
    if (params?.assignedEmployeeId) q.append('assignedEmployeeId', params.assignedEmployeeId);
    if (params?.search) q.append('search', params.search);
    q.append('limit', String(params?.limit ?? 500));
    if (params?.offset) q.append('offset', String(params.offset));

    const res = await fetch(`${getApiBase()}/conversations?${q.toString()}`, {
      headers: getHeaders(),
      cache: 'no-store'
    });
    const data = await res.json();
    const list: CrmConversation[] = data.data || [];
    return {
      conversations: list,
      total: typeof data.total === 'number' ? data.total : list.length,
      counts: data.counts
    };
  },

  async getConversations(params?: {
    status?: string;
    assignedEmployeeId?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<CrmConversation[]> {
    const { conversations } = await this.getConversationsWithMeta(params);
    return conversations;
  },

  async getConversationById(id: string): Promise<CrmConversation | null> {
    const res = await fetch(`${getApiBase()}/conversations/${id}`, { headers: getHeaders() });
    const data = await res.json();
    return data.data || null;
  },

  async startOrGetConversation(contactId: string): Promise<CrmConversation> {
    const res = await fetch(`${getApiBase()}/conversations`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ contactId })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to start conversation');
    return data.data;
  },

  async assignConversation(id: string, employeeId?: string | null, employeeName?: string | null): Promise<boolean> {
    const res = await fetch(`${getApiBase()}/conversations/${id}/assign`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify({ employeeId, employeeName })
    });
    const data = await res.json();
    return !!data.success;
  },

  async updateConversationStatus(
    id: string,
    status: CrmConversationStatus
  ): Promise<{ conversation: CrmConversation; counts?: CrmConversationCounts }> {
    const res = await fetch(`${getApiBase()}/conversations/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: getHeaders(),
      body: JSON.stringify({ status })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Failed to update conversation status');
    return { conversation: data.data, counts: data.counts };
  },

  async markAsRead(id: string): Promise<{ counts?: CrmConversationCounts }> {
    const res = await fetch(`${getApiBase()}/conversations/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: getHeaders()
    });
    const data = await res.json().catch(() => ({}));
    return { counts: data.counts };
  },

  async markAsUnread(id: string): Promise<{ conversation?: CrmConversation; counts?: CrmConversationCounts }> {
    const res = await fetch(`${getApiBase()}/conversations/${encodeURIComponent(id)}/unread`, {
      method: 'POST',
      headers: getHeaders()
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Failed to mark conversation as unread');
    return { conversation: data.data, counts: data.counts };
  },

  // 5. Messages
  async getMessages(conversationId: string, limit = 100, offset = 0): Promise<CrmMessage[]> {
    const res = await fetch(`${getApiBase()}/conversations/${conversationId}/messages?limit=${limit}&offset=${offset}`, {
      headers: getHeaders()
    });
    const data = await res.json();
    return data.data || [];
  },

  async sendMessage(conversationId: string, text: string): Promise<CrmMessage> {
    const res = await fetch(`${getApiBase()}/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ text })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to send message');
    return data.data;
  },

  async sendTemplateMessage(payload: {
    contactId?: string;
    recipientPhone?: string;
    recipientName?: string;
    templateName: string;
    language?: string;
    languageCode?: string;
    bodyParameters?: string[];
    headerParameters?: any[];
    headerUrl?: string;
    headerType?: string;
    components?: any[];
    category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
    broadcastId?: string;
    allowRestrictedOverride?: boolean;
  }): Promise<CrmMessage> {
    const res = await fetch(`${getApiBase()}/messages/template`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        ...payload,
        language: payload.language || payload.languageCode || 'en'
      })
    });
    const data = await res.json();
    if (!data.success) {
      const err: any = new Error(data.error || 'Failed to send template message');
      err.errorCode = data.errorCode;
      err.isMarketingRestricted = data.isMarketingRestricted;
      throw err;
    }
    return data.data;
  },

  async getContactMarketingRestriction(contactId: string): Promise<{
    isRestricted: boolean;
    restrictedUntil?: string;
    lastFailedAt?: string;
    remainingHours?: number;
  }> {
    try {
      const res = await fetch(`${getApiBase()}/contacts/${contactId}/marketing-restriction`, { headers: getHeaders() });
      const data = await res.json();
      return data.data || { isRestricted: false };
    } catch {
      return { isRestricted: false };
    }
  },

  // 6. Broadcasts
  async getBroadcasts(): Promise<CrmBroadcast[]> {
    const res = await fetch(`${getApiBase()}/broadcasts`, { headers: getHeaders() });
    const data = await res.json();
    return data.data || [];
  },

  async createBroadcast(payload: {
    name: string;
    templateName: string;
    templateLanguage?: string;
    templateVariables?: any;
    audienceFilter?: any;
    scheduledAt?: string;
    status?: string;
    totalRecipients?: number;
  }): Promise<CrmBroadcast> {
    const res = await fetch(`${getApiBase()}/broadcasts`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to create broadcast');
    return data.data;
  },

  async updateBroadcastStatus(id: string, status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'completed' | 'failed'): Promise<void> {
    try {
      await fetch(`${getApiBase()}/broadcasts/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify({ status })
      });
    } catch {
      // Non-fatal status sync
    }
  },

  async getBroadcastById(id: string): Promise<{ broadcast: CrmBroadcast; recipients: CrmBroadcastRecipient[] }> {
    const res = await fetch(`${getApiBase()}/broadcasts/${encodeURIComponent(id)}`, {
      headers: getHeaders(),
      cache: 'no-store'
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to load broadcast details');
    }
    return { broadcast: data.data, recipients: data.recipients || [] };
  },

  // 7. Templates
  async getTemplates(params?: {
    category?: string;
    status?: string;
    search?: string;
    skipAutoSync?: boolean;
  }): Promise<CrmTemplate[]> {
    const q = new URLSearchParams();
    if (params?.category) q.append('category', params.category);
    if (params?.status) q.append('status', params.status);
    if (params?.search) q.append('search', params.search);
    if (params?.skipAutoSync) q.append('skipAutoSync', 'true');

    const res = await fetch(`${getApiBase()}/templates?${q.toString()}`, {
      headers: getHeaders(),
      cache: 'no-store'
    });
    const data = await res.json();
    return data.data || [];
  },

  async getTemplateById(id: string): Promise<CrmTemplate | null> {
    const res = await fetch(`${getApiBase()}/templates/${id}`, { headers: getHeaders() });
    const data = await res.json();
    return data.data || null;
  },

  async saveTemplateDraft(payload: Partial<CrmTemplate>): Promise<CrmTemplate> {
    const res = await fetch(`${getApiBase()}/templates/draft`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to save template draft');
    return data.data;
  },

  async uploadHeaderMedia(file: File): Promise<{
    id: string;
    url: string;
    publicUrl: string;
    filename: string;
    mimeType: string;
    byteSize: number;
  }> {
    const dataUrl = await readFileAsDataUrl(file);
    const res = await fetch(`${getApiBase()}/media/upload`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        dataUrl,
        filename: file.name,
        mimeType: file.type,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      throw new Error(data.error || `Failed to upload media (HTTP ${res.status})`);
    }
    return data.data;
  },

  async updateTemplateHeaderMedia(
    templateId: string,
    payload: { headerUrl?: string; dataUrl?: string; filename?: string; mimeType?: string }
  ): Promise<CrmTemplate> {
    const res = await fetch(`${getApiBase()}/templates/${encodeURIComponent(templateId)}/header-media`, {
      method: 'PATCH',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      throw new Error(data.error || `Failed to update template header image (HTTP ${res.status})`);
    }
    return data.data;
  },

  async submitTemplateToMeta(id: string): Promise<CrmTemplate> {
    const res = await fetch(`${getApiBase()}/templates/${id}/submit`, {
      method: 'POST',
      headers: getHeaders()
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to submit template to Meta');
    return data.data;
  },

  async syncMetaTemplates(): Promise<CrmTemplate[]> {
    const res = await fetch(`${getApiBase()}/templates/sync`, {
      method: 'POST',
      headers: getHeaders()
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to sync templates with Meta');
    return data.data || [];
  },

  async duplicateTemplate(id: string): Promise<CrmTemplate> {
    const res = await fetch(`${getApiBase()}/templates/${id}/duplicate`, {
      method: 'POST',
      headers: getHeaders()
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to duplicate template');
    return data.data;
  },

  async deleteTemplate(
    id: string,
    options?: { localOnly?: boolean }
  ): Promise<{ success: boolean; message?: string; metaDeleted?: boolean; localOnly?: boolean; deletedByName?: boolean }> {
    const qs = options?.localOnly ? '?localOnly=true' : '';
    const res = await fetch(`${getApiBase()}/templates/${encodeURIComponent(id)}${qs}`, {
      method: 'DELETE',
      headers: getHeaders()
    });
    let data: any = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok || !data.success) {
      const rawErr = data?.error;
      const errMsg =
        typeof rawErr === 'string'
          ? rawErr
          : typeof rawErr?.message === 'string'
          ? rawErr.message
          : typeof data?.message === 'string'
          ? data.message
          : `Failed to delete template (HTTP ${res.status})`;
      const err: any = new Error(errMsg);
      err.status = res.status;
      err.metaError = Boolean(data?.metaError);
      err.canForceLocalDelete = Boolean(data?.canForceLocalDelete);
      throw err;
    }
    return {
      success: true,
      message: data.message,
      metaDeleted: Boolean(data.metaDeleted),
      localOnly: Boolean(data.localOnly),
      deletedByName: Boolean(data.deletedByName)
    };
  },

  // 8. Analytics
  async getAnalytics(): Promise<CrmAnalyticsKPIs> {
    const res = await fetch(`${getApiBase()}/analytics`, { headers: getHeaders() });
    const data = await res.json();
    return data.data;
  },

  // 9. WhatsApp Media Proxy, Preview & Download
  isMetaMediaId(mediaRef?: string | null): boolean {
    const clean = (mediaRef || '').trim();
    if (!clean) return false;
    if (
      clean.startsWith('http://') ||
      clean.startsWith('https://') ||
      clean.startsWith('data:') ||
      clean.startsWith('blob:') ||
      clean.startsWith('/')
    ) {
      return false;
    }
    return META_MEDIA_ID_REGEX.test(clean);
  },

  getMediaProxyUrl(
    mediaRef: string,
    options?: { download?: boolean; filename?: string; includeToken?: boolean }
  ): string {
    const clean = (mediaRef || '').trim();
    if (!this.isMetaMediaId(clean)) return clean;
    const params = new URLSearchParams();
    if (options?.download) params.set('download', '1');
    if (options?.filename) params.set('filename', options.filename);
    if (options?.includeToken) {
      const token = getAuthToken();
      if (token) params.set('token', token);
    }
    const qs = params.toString();
    return `${getApiBase()}/media/${encodeURIComponent(clean)}${qs ? `?${qs}` : ''}`;
  },

  async fetchMediaObjectUrl(
    mediaRef: string,
    options?: { filename?: string; forceRefresh?: boolean }
  ): Promise<ResolvedCrmMedia> {
    const clean = (mediaRef || '').trim();
    if (!clean) {
      throw new Error('Missing media reference.');
    }
    if (!this.isMetaMediaId(clean)) {
      return {
        objectUrl: clean,
        mimeType: '',
        filename: options?.filename || 'whatsapp-media',
        isObjectUrl: false,
      };
    }

    if (!options?.forceRefresh) {
      const cached = mediaObjectUrlCache.get(clean);
      if (cached) {
        // Refresh LRU position
        mediaObjectUrlCache.delete(clean);
        mediaObjectUrlCache.set(clean, cached);
        return cached;
      }
      const inFlight = mediaInFlightPromises.get(clean);
      if (inFlight) return inFlight;
    }

    const requestPromise = (async (): Promise<ResolvedCrmMedia> => {
      const token = getAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const url = this.getMediaProxyUrl(clean, { filename: options?.filename });
      const res = await fetch(url, { headers });
      if (!res.ok) {
        let errMsg = `Unable to load WhatsApp media (HTTP ${res.status})`;
        try {
          const errJson = await res.json();
          if (errJson?.error) {
            errMsg = typeof errJson.error === 'string' ? errJson.error : (errJson.error.message || errMsg);
          }
        } catch {
          // ignore non-JSON error bodies
        }
        throw new Error(errMsg);
      }

      const blob = await res.blob();
      const mimeType = (res.headers.get('content-type') || blob.type || 'application/octet-stream')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const filename =
        parseFilenameFromDisposition(res.headers.get('content-disposition')) ||
        deriveFallbackFilename(clean, mimeType, options?.filename);

      const objectUrl = URL.createObjectURL(blob);
      const resolved: ResolvedCrmMedia = {
        objectUrl,
        mimeType,
        filename,
        isObjectUrl: true,
      };

      const old = mediaObjectUrlCache.get(clean);
      if (old?.isObjectUrl && old.objectUrl !== objectUrl) {
        URL.revokeObjectURL(old.objectUrl);
      }
      mediaObjectUrlCache.delete(clean);
      while (mediaObjectUrlCache.size >= MAX_MEDIA_OBJ_CACHE) {
        const oldestKey = mediaObjectUrlCache.keys().next().value;
        if (!oldestKey) break;
        const oldestVal = mediaObjectUrlCache.get(oldestKey);
        mediaObjectUrlCache.delete(oldestKey);
        if (oldestVal?.isObjectUrl) URL.revokeObjectURL(oldestVal.objectUrl);
      }
      mediaObjectUrlCache.set(clean, resolved);
      return resolved;
    })().finally(() => {
      mediaInFlightPromises.delete(clean);
    });

    mediaInFlightPromises.set(clean, requestPromise);
    return requestPromise;
  },

  async downloadMedia(mediaRef: string, fallbackFilename?: string): Promise<void> {
    const clean = (mediaRef || '').trim();
    if (!clean) {
      throw new Error('No media file attached.');
    }

    if (this.isMetaMediaId(clean)) {
      const resolved = await this.fetchMediaObjectUrl(clean, { filename: fallbackFilename });
      triggerBrowserDownload(resolved.objectUrl, resolved.filename);
      return;
    }

    // Direct URL or data URL
    if (clean.startsWith('data:') || clean.startsWith('blob:')) {
      const filename = deriveFallbackFilename(clean, '', fallbackFilename || 'whatsapp-media');
      triggerBrowserDownload(clean, filename);
      return;
    }

    try {
      const res = await fetch(clean);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const mimeType = (res.headers.get('content-type') || blob.type || '').split(';')[0].trim();
      const filename =
        parseFilenameFromDisposition(res.headers.get('content-disposition')) ||
        deriveFallbackFilename(clean, mimeType, fallbackFilename || 'whatsapp-media');
      const tempUrl = URL.createObjectURL(blob);
      triggerBrowserDownload(tempUrl, filename);
      setTimeout(() => URL.revokeObjectURL(tempUrl), 10_000);
    } catch {
      // Cross-origin fallback when remote CDN blocks JS fetch CORS
      window.open(clean, '_blank', 'noopener,noreferrer');
    }
  }
};
