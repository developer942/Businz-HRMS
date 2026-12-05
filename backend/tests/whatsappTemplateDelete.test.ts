import { describe, it, expect, vi, afterEach } from 'vitest';
import { crmController } from '../src/controllers/crmController.js';
import { crmRepository } from '../src/repositories/crmRepository.js';
import { metaApiClient } from '../src/services/whatsapp/metaApiClient.js';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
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

describe('WhatsApp CRM Template Deletion & Sync Pruning', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('metaApiClient.deleteTemplate sends hsm_id and name, and falls back to name-only if hsm_id is rejected', async () => {
    vi.spyOn(metaApiClient, 'getConfig').mockResolvedValue({
      phoneNumberId: '1487438917778556',
      wabaId: '1705797794246527',
      accessToken: 'MOCK_TOKEN',
      webhookSecret: 'MOCK_SECRET',
    });

    const calledUrls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      const strUrl = String(url);
      calledUrls.push(strUrl);
      if (strUrl.includes('hsm_id=')) {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            error: { code: 100, message: 'Invalid parameter hsm_id' },
          }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      } as any;
    }) as any;

    const result = await metaApiClient.deleteTemplate('expo_thanks', 'company-a', '999888777');
    expect(result.success).toBe(true);
    expect(calledUrls.length).toBe(2);
    expect(calledUrls[0]).toContain('hsm_id=999888777');
    expect(calledUrls[0]).toContain('name=expo_thanks');
    expect(calledUrls[1]).not.toContain('hsm_id=');
    expect(calledUrls[1]).toContain('name=expo_thanks');
  });

  it('metaApiClient.deleteTemplate flags notFoundOnMeta when Meta reports template already removed', async () => {
    vi.spyOn(metaApiClient, 'getConfig').mockResolvedValue({
      phoneNumberId: '1487438917778556',
      wabaId: '1705797794246527',
      accessToken: 'MOCK_TOKEN',
      webhookSecret: 'MOCK_SECRET',
    });

    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          code: 100,
          error_subcode: 2593002,
          message: 'Template does not exist',
        },
      }),
    })) as any;

    const result = await metaApiClient.deleteTemplate('expo_old', 'company-a', '12345');
    expect(result.success).toBe(false);
    expect(result.notFoundOnMeta).toBe(true);
  });

  it('crmController.deleteTemplate surfaces Meta error with canForceLocalDelete instead of silently succeeding', async () => {
    vi.spyOn(crmRepository, 'getTemplateById').mockResolvedValue({
      id: 'tmpl-uuid-1',
      companyId: 'company-a',
      metaTemplateId: '11223344',
      name: 'expo_thanks',
      category: 'MARKETING',
      language: 'en',
      status: 'APPROVED',
      bodyText: 'Hi {{1}}',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(metaApiClient, 'deleteTemplate').mockResolvedValue({
      success: false,
      error: 'Need whatsapp_business_management permission (Meta Error #100)',
    });
    const dbDeleteSpy = vi.spyOn(crmRepository, 'deleteTemplate');

    const req: any = {
      params: { id: 'tmpl-uuid-1' },
      query: {},
      user: { company_id: 'company-a', role: 'CEO' },
    };
    const res = createMockRes();

    await crmController.deleteTemplate(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.metaError).toBe(true);
    expect(res.body.canForceLocalDelete).toBe(true);
    expect(dbDeleteSpy).not.toHaveBeenCalled();
  });

  it('crmController.deleteTemplate supports localOnly=true fallback without calling Meta', async () => {
    const sampleTemplate: any = {
      id: 'tmpl-uuid-2',
      companyId: 'company-a',
      metaTemplateId: '55667788',
      name: 'expo_vrm',
      category: 'MARKETING',
      language: 'en',
      status: 'APPROVED',
      bodyText: 'Hello {{1}}',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    vi.spyOn(crmRepository, 'getTemplateById').mockResolvedValue(sampleTemplate);
    const metaDeleteSpy = vi.spyOn(metaApiClient, 'deleteTemplate');
    vi.spyOn(crmRepository, 'deleteTemplate').mockResolvedValue(sampleTemplate);

    const req: any = {
      params: { id: 'tmpl-uuid-2' },
      query: { localOnly: 'true' },
      user: { company_id: 'company-a', role: 'CEO' },
    };
    const res = createMockRes();

    await crmController.deleteTemplate(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.localOnly).toBe(true);
    expect(metaDeleteSpy).not.toHaveBeenCalled();
  });

  it('crmController.deleteTemplate returns 500 if DB delete removes 0 rows instead of false 200 OK', async () => {
    vi.spyOn(crmRepository, 'getTemplateById').mockResolvedValue({
      id: 'tmpl-uuid-3',
      companyId: 'company-a',
      metaTemplateId: null,
      name: 'draft_sample',
      category: 'MARKETING',
      language: 'en',
      status: 'DRAFT',
      bodyText: 'Draft body',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(crmRepository, 'deleteTemplate').mockResolvedValue(null);

    const req: any = {
      params: { id: 'tmpl-uuid-3' },
      query: {},
      user: { company_id: 'company-a', role: 'CEO' },
    };
    const res = createMockRes();

    await crmController.deleteTemplate(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('crmController.deleteTemplate deletes both on Meta and local DB when Meta succeeds', async () => {
    const sampleTemplate: any = {
      id: 'tmpl-uuid-4',
      companyId: 'company-a',
      metaTemplateId: '987654321',
      name: 'vrm_expo_followup_v1',
      category: 'MARKETING',
      language: 'en',
      status: 'APPROVED',
      bodyText: 'Hello {{1}}',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    vi.spyOn(crmRepository, 'getTemplateById').mockResolvedValue(sampleTemplate);
    const metaDeleteSpy = vi.spyOn(metaApiClient, 'deleteTemplate').mockResolvedValue({ success: true });
    vi.spyOn(crmRepository, 'deleteTemplate').mockResolvedValue(sampleTemplate);

    const req: any = {
      params: { id: 'tmpl-uuid-4' },
      query: {},
      user: { company_id: 'company-a', role: 'CEO' },
    };
    const res = createMockRes();

    await crmController.deleteTemplate(req, res);

    expect(metaDeleteSpy).toHaveBeenCalledWith('vrm_expo_followup_v1', 'company-a', '987654321');
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.metaDeleted).toBe(true);
  });
});
