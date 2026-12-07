import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { OcrService, ocrService } from '../src/services/ocrService.js';
import { validateExtractedCardData } from '../src/utils/cardValidator.js';

const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function makeToken(id: string, employeeId: string, email: string) {
  return jwt.sign(
    {
      id,
      employeeId,
      name: `User ${employeeId}`,
      email,
      role: 'Super Admin',
      company_id: 'company-a',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function makeGeminiSuccessResponse(personName: string, phone: string) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  person_name: personName,
                  designation: 'Director',
                  company_name: 'Inani Solar Solutions LLP',
                  phone_numbers: [phone],
                  emails: ['contact@inanisolar.com'],
                  website: 'www.inanisolar.com',
                  address: 'Guindy, Chennai 600032',
                  raw_text: `${personName}\nDirector\nInani Solar Solutions LLP\n${phone}\ncontact@inanisolar.com`,
                }),
              },
            ],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('Contact Scanner OCR — High-Capacity Rate Limit & Multi-User Concurrency', () => {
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
    vi.restoreAllMocks();
  });

  it('defaults to high-capacity rolling OCR rate limit (>= 100/min) instead of 10/15min', () => {
    expect(env.OCR_RATE_LIMIT_MAX).toBeGreaterThanOrEqual(100);
    expect(env.OCR_RATE_LIMIT_WINDOW_MS).toBeLessThanOrEqual(60_000);
    expect(env.OCR_MAX_CONCURRENT_REQUESTS).toBeGreaterThanOrEqual(8);
  });

  it('allows repeated scanning (> 10 consecutive scans) by a single user without 429 lockout', async () => {
    const sample = validateExtractedCardData(
      {
        person_name: 'Keshav Inani',
        company_name: 'Inani Solar Solutions LLP',
        phone_numbers: ['+91 98400 12345'],
        emails: ['info@inanisolar.com'],
      },
      'gemini'
    );
    vi.spyOn(ocrService, 'extractCardDetails').mockResolvedValue(sample);

    const token = makeToken('ocr-repeat-user-1', 'EMP-OCR-R1', 'repeat1@businz.com');

    for (let i = 1; i <= 30; i++) {
      const res = await fetch(`${baseUrl}/api/v1/customers/ocr-scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'x-enforce-rate-limit-test': 'true',
        },
        body: JSON.stringify({ imageBase64: VALID_PNG_BASE64, mimeType: 'image/png' }),
      });
      expect(res.status).toBe(200);
      const body: any = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.customerName).toBe('Keshav Inani');
      expect(body.data.sidesProcessed).toEqual(['front']);
    }
  });

  it('supports simultaneous multi-user scanning without cross-user rate-limit interference', async () => {
    const sample = validateExtractedCardData(
      {
        person_name: 'S. Sangeetha',
        company_name: 'VRM Structures India Pvt Ltd',
        phone_numbers: ['+91 98846 30789'],
      },
      'gemini'
    );
    vi.spyOn(ocrService, 'extractCardDetails').mockResolvedValue(sample);

    const userTokens = Array.from({ length: 10 }, (_, idx) =>
      makeToken(`ocr-concurrent-u-${idx}`, `EMP-CONC-${idx}`, `conc${idx}@businz.com`)
    );

    // 10 distinct users x 5 simultaneous scans each = 50 concurrent requests at once
    const requests = userTokens.flatMap((token) =>
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/api/v1/customers/ocr-scan`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-enforce-rate-limit-test': 'true',
          },
          body: JSON.stringify({ imageBase64: VALID_PNG_BASE64, mimeType: 'image/png' }),
        })
      )
    );

    const responses = await Promise.all(requests);
    expect(responses.every((r) => r.status === 200)).toBe(true);
  });

  it('still enforces per-user ceiling cleanly after OCR_RATE_LIMIT_MAX while keeping other users unblocked', async () => {
    const sample = validateExtractedCardData(
      {
        person_name: 'Rajesh Kumar',
        company_name: 'Apex Solar Pvt Ltd',
        phone_numbers: ['+91 98765 43210'],
      },
      'gemini'
    );
    vi.spyOn(ocrService, 'extractCardDetails').mockResolvedValue(sample);

    const heavyUserToken = makeToken('ocr-heavy-user', 'EMP-HEAVY-1', 'heavy@businz.com');
    const otherUserToken = makeToken('ocr-other-user', 'EMP-OTHER-1', 'other@businz.com');

    // Exhaust exactly OCR_RATE_LIMIT_MAX in parallel batches
    const max = env.OCR_RATE_LIMIT_MAX;
    const batchSize = 20;
    let remaining = max;
    while (remaining > 0) {
      const count = Math.min(batchSize, remaining);
      const batch = await Promise.all(
        Array.from({ length: count }, () =>
          fetch(`${baseUrl}/api/v1/customers/ocr-scan`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${heavyUserToken}`,
              'x-enforce-rate-limit-test': 'true',
            },
            body: JSON.stringify({ imageBase64: VALID_PNG_BASE64, mimeType: 'image/png' }),
          })
        )
      );
      expect(batch.every((r) => r.status === 200)).toBe(true);
      remaining -= count;
    }

    // Request #(max + 1) from the heavy user must be 429 TOO_MANY_REQUESTS
    const blockedRes = await fetch(`${baseUrl}/api/v1/customers/ocr-scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${heavyUserToken}`,
        'x-enforce-rate-limit-test': 'true',
      },
      body: JSON.stringify({ imageBase64: VALID_PNG_BASE64, mimeType: 'image/png' }),
    });
    expect(blockedRes.status).toBe(429);
    const blockedBody: any = await blockedRes.json();
    expect(blockedBody.success).toBe(false);
    expect(blockedBody.error.code).toBe('TOO_MANY_REQUESTS');

    // Another user scanning at the exact same moment must NOT be blocked
    const otherRes = await fetch(`${baseUrl}/api/v1/customers/ocr-scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherUserToken}`,
        'x-enforce-rate-limit-test': 'true',
      },
      body: JSON.stringify({ imageBase64: VALID_PNG_BASE64, mimeType: 'image/png' }),
    });
    expect(otherRes.status).toBe(200);
  });

  it('queues concurrent Gemini calls smoothly via FIFO concurrency gate without dropping requests', async () => {
    const svc = new OcrService({ maxConcurrent: 4, retryBaseDelayMs: 15 });
    let inFlight = 0;
    let peakInFlight = 0;
    let callCounter = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      const id = ++callCounter;
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return makeGeminiSuccessResponse(`Card Holder ${id}`, `+91 98400 ${String(10000 + id).slice(-5)}`);
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        svc.extractCardDetails(VALID_PNG_BASE64, 'image/png', 'test-gemini-key')
      )
    );

    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(results).toHaveLength(20);
    expect(results.every((r) => r.extractionEngine === 'gemini' && Boolean(r.customerName))).toBe(true);
  });

  it('automatically retries transient upstream Gemini 429/503 burst errors and succeeds', async () => {
    const svc = new OcrService({ maxConcurrent: 4, retryBaseDelayMs: 15 });
    let attempts = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      attempts++;
      // Fail first hedged pass (2 candidate models) with upstream 429 quota burst
      if (attempts <= 2) {
        return new Response(
          JSON.stringify({ error: { message: 'Resource exhausted: burst quota' } }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return makeGeminiSuccessResponse('Arun Prakash', '+91 99401 55667');
    });

    const extracted = await svc.extractCardDetails(VALID_PNG_BASE64, 'image/png', 'test-gemini-key');
    expect(extracted.extractionEngine).toBe('gemini');
    expect(extracted.customerName).toBe('Arun Prakash');
    expect(extracted.contactNumber).toBe('+91 99401 55667');
    expect(attempts).toBe(3);
  });

  it('does not retry permanent Gemini auth failures (401)', async () => {
    const svc = new OcrService({ maxConcurrent: 4, retryBaseDelayMs: 15 });
    let attempts = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      attempts++;
      return new Response(
        JSON.stringify({ error: { message: 'API key not valid' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const extracted = await svc.extractCardDetails(VALID_PNG_BASE64, 'image/png', 'bad-key');
    expect(extracted.extractionEngine).toBe('rule_based');
    expect(extracted.notes).toContain('AUTH_FAILURE');
    // Only 1 hedged pass (2 candidate models), zero extra transient retry rounds
    expect(attempts).toBe(2);
  });
});
