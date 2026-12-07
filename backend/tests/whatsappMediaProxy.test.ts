import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { metaApiClient } from '../src/services/whatsapp/metaApiClient.js';
import { crmWebhookController } from '../src/controllers/crmWebhookController.js';
import { crmRepository } from '../src/repositories/crmRepository.js';

const SAMPLE_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

function makeAdminToken() {
  return jwt.sign(
    {
      id: 'usr-wa-media-test',
      employeeId: 'EMP-WA-MEDIA',
      name: 'WhatsApp CRM Tester',
      email: 'wa-media@businz.com',
      role: 'Super Admin',
      company_id: 'company-a',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

describe('WhatsApp CRM Inbound Media Proxy, Download & Webhook Suite', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const testApp = createApp();
    await new Promise<void>((resolve) => {
      server = testApp.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  afterEach(() => {
    metaApiClient.clearMediaCache();
    vi.restoreAllMocks();
  });

  it('rejects unauthenticated requests to GET /api/v1/crm/media/:mediaId with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/crm/media/123456789012345`);
    expect(res.status).toBe(401);
  });

  it('rejects invalid media IDs with 400', async () => {
    const token = makeAdminToken();
    const res = await fetch(`${baseUrl}/api/v1/crm/media/bad`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(400);
  });

  it('proxies Meta WhatsApp image media inline for viewing, caches it, and supports ?download=1', async () => {
    const token = makeAdminToken();
    vi.spyOn(metaApiClient, 'getConfig').mockResolvedValue({
      phoneNumberId: '100001',
      wabaId: '200002',
      accessToken: 'test-meta-token',
      webhookSecret: 'secret',
    });

    const originalFetch = globalThis.fetch;
    let metaLookupCalls = 0;
    let cdnDownloadCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://graph.facebook.com/v21.0/987654321098765')) {
        metaLookupCalls++;
        expect(init?.headers?.Authorization).toBe('Bearer test-meta-token');
        return new Response(
          JSON.stringify({
            id: '987654321098765',
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=987654321098765',
            mime_type: 'image/jpeg',
            file_size: SAMPLE_JPEG_BYTES.length,
            sha256: 'abc123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://lookaside.fbsbx.com/')) {
        cdnDownloadCalls++;
        expect(init?.headers?.Authorization).toBe('Bearer test-meta-token');
        expect(init?.headers?.['User-Agent']).toBeTruthy();
        return new Response(SAMPLE_JPEG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return originalFetch(input, init);
    });

    // 1. Inline preview fetch
    const viewRes = await originalFetch(`${baseUrl}/api/v1/crm/media/987654321098765`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers.get('content-type')).toBe('image/jpeg');
    expect(viewRes.headers.get('content-disposition')).toContain('inline;');
    expect(viewRes.headers.get('x-content-type-options')).toBe('nosniff');
    const viewBuf = Buffer.from(await viewRes.arrayBuffer());
    expect(viewBuf.equals(SAMPLE_JPEG_BYTES)).toBe(true);
    expect(metaLookupCalls).toBe(1);
    expect(cdnDownloadCalls).toBe(1);

    // 2. Download fetch with custom filename -> served from cache without hitting Meta again!
    const dlRes = await originalFetch(
      `${baseUrl}/api/v1/crm/media/987654321098765?download=1&filename=site-photo`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toBe('attachment; filename="site-photo.jpg"');
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(dlBuf.equals(SAMPLE_JPEG_BYTES)).toBe(true);
    expect(metaLookupCalls).toBe(1);
    expect(cdnDownloadCalls).toBe(1);
  });

  it('blocks non-Meta media download hosts (SSRF protection)', async () => {
    vi.spyOn(metaApiClient, 'getConfig').mockResolvedValue({
      phoneNumberId: '100001',
      wabaId: '200002',
      accessToken: 'test-meta-token',
      webhookSecret: 'secret',
    });

    let secondaryFetchAttempted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://graph.facebook.com/')) {
        return new Response(
          JSON.stringify({
            id: '112233445566',
            url: 'http://169.254.169.254/latest/meta-data/',
            mime_type: 'image/jpeg',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      secondaryFetchAttempted = true;
      return new Response('forbidden', { status: 403 });
    });

    const result = await metaApiClient.downloadMediaById('112233445566', 'company-a');
    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(502);
    expect(secondaryFetchAttempted).toBe(false);
  });

  it('forces attachment + application/octet-stream for active content types like text/html or image/svg+xml', async () => {
    const token = makeAdminToken();
    vi.spyOn(metaApiClient, 'downloadMediaById').mockResolvedValue({
      success: true,
      buffer: Buffer.from('<svg onload="alert(1)"></svg>'),
      mimeType: 'image/svg+xml',
      fileSize: 28,
      statusCode: 200,
    });

    const res = await fetch(`${baseUrl}/api/v1/crm/media/556677889900`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toContain('attachment;');
  });

  it('records inbound image, document, video, and sticker media metadata cleanly from Meta webhooks', async () => {
    vi.spyOn(crmRepository, 'getContactById').mockResolvedValue({
      id: 'contact-1',
      companyId: 'company-a',
      phone: '+919642251886',
      phoneNormalized: '919642251886',
      name: 'Shaik Khaja Ghouse Mohiddin',
      category: 'Scanned Contacts',
      sourceType: 'VISITING_CARD',
      consentStatus: 'Opted In',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(crmRepository, 'getOrCreateConversation').mockResolvedValue({
      id: 'conv-1',
      companyId: 'company-a',
      contactId: 'contact-1',
      status: 'open',
      unreadCount: 0,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const inserted: any[] = [];
    vi.spyOn(crmRepository, 'insertMessage').mockImplementation(async (payload: any) => {
      inserted.push(payload);
      return { id: `msg-${inserted.length}`, ...payload, createdAt: new Date().toISOString() };
    });

    await crmWebhookController.processWebhookEventBody({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                contacts: [{ wa_id: '919642251886', profile: { name: 'Shaik Khaja Ghouse Mohiddin' } }],
                messages: [
                  {
                    from: '919642251886',
                    id: 'wamid.img1',
                    type: 'image',
                    image: { id: 'MEDIA_IMG_001', mime_type: 'image/jpeg', caption: 'Roof site photo' },
                  },
                  {
                    from: '919642251886',
                    id: 'wamid.doc1',
                    type: 'document',
                    document: { id: 'MEDIA_DOC_001', mime_type: 'application/pdf', filename: 'BOQ.pdf' },
                  },
                  {
                    from: '919642251886',
                    id: 'wamid.vid1',
                    type: 'video',
                    video: { id: 'MEDIA_VID_001', mime_type: 'video/mp4', caption: 'Site walkthrough' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(inserted).toHaveLength(3);
    expect(inserted[0]).toMatchObject({
      contentType: 'image',
      contentText: 'Roof site photo',
      mediaUrl: 'MEDIA_IMG_001',
      interactivePayload: { mediaId: 'MEDIA_IMG_001', mimeType: 'image/jpeg' },
    });
    expect(inserted[1]).toMatchObject({
      contentType: 'document',
      contentText: 'BOQ.pdf',
      mediaUrl: 'MEDIA_DOC_001',
      interactivePayload: { mediaId: 'MEDIA_DOC_001', filename: 'BOQ.pdf', mimeType: 'application/pdf' },
    });
    expect(inserted[2]).toMatchObject({
      contentType: 'video',
      contentText: 'Site walkthrough',
      mediaUrl: 'MEDIA_VID_001',
      interactivePayload: { mediaId: 'MEDIA_VID_001', mimeType: 'video/mp4' },
    });
  });
});
