import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isDeletedMetaStatus,
  isSuppressedMetaTemplate,
  makeDeletedTemplateKey,
  crmRepository,
  type DeletedTemplateRecord,
} from '../src/repositories/crmRepository.js';
import { crmController } from '../src/controllers/crmController.js';
import { metaApiClient } from '../src/services/whatsapp/metaApiClient.js';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('WhatsApp CRM Fixes — Inbox, Broadcasts & Template Deletion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('suppresses DELETED and PENDING_DELETION statuses from Meta unconditionally', () => {
    const emptyMap = new Map<string, DeletedTemplateRecord>();
    expect(isDeletedMetaStatus('DELETED')).toBe(true);
    expect(isDeletedMetaStatus('PENDING_DELETION')).toBe(true);
    expect(isDeletedMetaStatus('APPROVED')).toBe(false);

    expect(isSuppressedMetaTemplate({ id: '1', name: 'old_promo', language: 'en', status: 'DELETED' }, emptyMap)).toBe(true);
    expect(isSuppressedMetaTemplate({ id: '2', name: 'old_promo', language: 'en', status: 'PENDING_DELETION' }, emptyMap)).toBe(true);
    expect(isSuppressedMetaTemplate({ id: '3', name: 'active_promo', language: 'en', status: 'APPROVED' }, emptyMap)).toBe(false);
  });

  it('prevents deleted templates from reappearing on Sync Meta (localOnly, matching ID, and wildcard name)', () => {
    const now = Date.now();
    const map = new Map<string, DeletedTemplateRecord>([
      [
        makeDeletedTemplateKey('local_hidden', 'en'),
        {
          companyId: 'company-a',
          templateName: 'local_hidden',
          language: 'en',
          metaTemplateId: 'meta-100',
          localOnly: true,
          deletedAt: new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      [
        makeDeletedTemplateKey('meta_deleted_lag', 'en'),
        {
          companyId: 'company-a',
          templateName: 'meta_deleted_lag',
          language: 'en',
          metaTemplateId: 'meta-200',
          localOnly: false,
          deletedAt: new Date(now - 60_000).toISOString(),
        },
      ],
      [
        'deleted_all_langs::*',
        {
          companyId: 'company-a',
          templateName: 'deleted_all_langs',
          language: '*',
          metaTemplateId: 'meta-300',
          localOnly: false,
          deletedAt: new Date(now - 30_000).toISOString(),
        },
      ],
    ]);

    // Local-only delete stays permanently hidden even if Meta returns it
    expect(isSuppressedMetaTemplate({ id: 'meta-100', name: 'local_hidden', language: 'en', status: 'APPROVED' }, map, now)).toBe(true);
    // Meta delete with identical metaTemplateId stays suppressed during Meta eventual consistency
    expect(isSuppressedMetaTemplate({ id: 'meta-200', name: 'meta_deleted_lag', language: 'en', status: 'APPROVED' }, map, now)).toBe(true);
    // Brand-new template recreated on Meta later with a NEW ID is allowed through
    expect(isSuppressedMetaTemplate({ id: 'meta-201', name: 'meta_deleted_lag', language: 'en', status: 'APPROVED' }, map, now)).toBe(false);
    // Wildcard name delete covers any language variant with the deleted ID
    expect(isSuppressedMetaTemplate({ id: 'meta-300', name: 'deleted_all_langs', language: 'en_US', status: 'APPROVED' }, map, now)).toBe(true);
  });

  it('defaults getConversations limit to 500 (not 50) and returns total + counts', async () => {
    const spy = vi.spyOn(crmRepository, 'getConversationsPage').mockResolvedValue({
      conversations: [{ id: 'c1', status: 'open', unreadCount: 2 } as any],
      total: 137,
      counts: { all: 137, unread: 12, unreadMessages: 19, open: 130, closed: 7 },
    });

    const req: any = { user: { company_id: 'company-a' }, query: { status: 'unread' } };
    const res = createMockRes();

    await crmController.getConversations(req, res);

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 'company-a',
        status: 'unread',
        limit: 500,
        offset: 0,
      })
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(137);
    expect(res.body.counts.unread).toBe(12);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('validates and updates conversation status between open and closed', async () => {
    const badReq: any = { user: { company_id: 'company-a' }, params: { id: 'conv-1' }, body: { status: 'invalid' } };
    const badRes = createMockRes();
    await crmController.updateConversationStatus(badReq, badRes);
    expect(badRes.statusCode).toBe(400);

    vi.spyOn(crmRepository, 'updateConversationStatus').mockResolvedValue({ id: 'conv-1', status: 'closed' } as any);
    vi.spyOn(crmRepository, 'getConversationCounts').mockResolvedValue({
      all: 10,
      unread: 1,
      unreadMessages: 1,
      open: 8,
      closed: 2,
    });

    const okReq: any = { user: { company_id: 'company-a' }, params: { id: 'conv-1' }, body: { status: 'closed' } };
    const okRes = createMockRes();
    await crmController.updateConversationStatus(okReq, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.status).toBe('closed');
    expect(okRes.body.counts.closed).toBe(2);
  });

  it('records a deleted template tombstone on deleteTemplate and skips it on syncMetaTemplates', async () => {
    vi.spyOn(crmRepository, 'getTemplateById').mockResolvedValue({
      id: 'tmpl-1',
      companyId: 'company-a',
      name: 'expo_vrm_copy_4965',
      language: 'en',
      status: 'APPROVED',
      metaTemplateId: 'meta-999',
    } as any);
    vi.spyOn(metaApiClient, 'deleteTemplate').mockResolvedValue({ success: true, deletedByName: false });
    vi.spyOn(crmRepository, 'deleteTemplate').mockResolvedValue({ id: 'tmpl-1', name: 'expo_vrm_copy_4965' } as any);
    const recordSpy = vi.spyOn(crmRepository, 'recordDeletedTemplate').mockResolvedValue();

    const delReq: any = { user: { company_id: 'company-a' }, params: { id: 'tmpl-1' }, query: {} };
    const delRes = createMockRes();
    await crmController.deleteTemplate(delReq, delRes);

    expect(delRes.statusCode).toBe(200);
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 'company-a',
        name: 'expo_vrm_copy_4965',
        language: 'en',
        metaTemplateId: 'meta-999',
        localOnly: false,
      })
    );

    // Subsequent Sync Meta where Meta still returns the deleted ID should skip upserting it
    vi.spyOn(metaApiClient, 'getTemplates').mockResolvedValue({
      success: true,
      data: [
        { id: 'meta-999', name: 'expo_vrm_copy_4965', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [] },
        { id: 'meta-111', name: 'expo_thanks', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [] },
      ],
    });
    vi.spyOn(crmRepository, 'getDeletedTemplatesMap').mockResolvedValue(
      new Map([
        [
          makeDeletedTemplateKey('expo_vrm_copy_4965', 'en'),
          {
            companyId: 'company-a',
            templateName: 'expo_vrm_copy_4965',
            language: 'en',
            metaTemplateId: 'meta-999',
            localOnly: false,
            deletedAt: new Date().toISOString(),
          },
        ],
      ])
    );
    const upsertSpy = vi.spyOn(crmRepository, 'upsertMetaTemplate').mockResolvedValue({ id: 'tmpl-2', name: 'expo_thanks' } as any);
    vi.spyOn(crmRepository, 'pruneObsoleteDeletedTemplates').mockResolvedValue();
    vi.spyOn(crmRepository, 'pruneMissingMetaTemplates').mockResolvedValue(0);
    vi.spyOn(crmRepository, 'getTemplates').mockResolvedValue([{ id: 'tmpl-2', name: 'expo_thanks' } as any]);

    const syncReq: any = { user: { company_id: 'company-a' } };
    const syncRes = createMockRes();
    await crmController.syncMetaTemplates(syncReq, syncRes);

    expect(syncRes.statusCode).toBe(200);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy).toHaveBeenCalledWith(expect.objectContaining({ name: 'expo_thanks' }), 'company-a');
  });
});
