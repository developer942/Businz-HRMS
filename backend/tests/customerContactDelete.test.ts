import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';

const BASE_URL = 'http://localhost:8000';

function signToken(payload: Record<string, any>): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });
}

async function apiJson(
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('Contact Card Scanner — Delete API (Single, Bulk, RBAC & Tenant Isolation)', () => {
  const ceoTokenCompanyA = signToken({
    id: 'user-ceo-a',
    employeeId: 'VRM-001',
    name: 'Velmurugan M',
    email: 'ceo@businz.com',
    role: 'CEO',
    company_id: 'company-a',
  });

  const employeeAliceToken = signToken({
    id: 'user-emp-alice',
    employeeId: 'VRM-015',
    name: 'Chagam Prashanth Reddy',
    email: 'prashanth@businz.com',
    role: 'Employee',
    company_id: 'company-a',
  });

  const employeeBobToken = signToken({
    id: 'user-emp-bob',
    employeeId: 'VRM-016',
    name: 'Dhanasekar J',
    email: 'dhanasekar@businz.com',
    role: 'Employee',
    company_id: 'company-a',
  });

  const ceoTokenCompanyB = signToken({
    id: 'user-ceo-b',
    employeeId: 'CMPB-001',
    name: 'Other Tenant CEO',
    email: 'ceo@othercompany.com',
    role: 'CEO',
    company_id: 'company-b',
  });

  async function createContact(token: string, label: string, phoneSuffix: string) {
    const res = await apiJson('POST', '/api/v1/customers', token, {
      customerName: `Delete Test ${label}`,
      companyName: `Solar Test Co ${label}`,
      designation: 'Director',
      contactNumber: `+9198401${phoneSuffix.padStart(5, '0')}`,
      email: `contact.${phoneSuffix}@solartest.in`,
      consentStatus: 'Unknown',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.success).toBe(true);
    return res.body.data as { id: string; customerId: string; customerName: string };
  }

  it('rejects unauthenticated delete requests with 401', async () => {
    const single = await apiJson('DELETE', '/api/v1/customers/non-existent');
    expect(single.status).toBe(401);

    const bulk = await apiJson('POST', '/api/v1/customers/bulk-delete', undefined, {
      ids: ['non-existent'],
    });
    expect(bulk.status).toBe(401);
  });

  it('allows CEO to delete a single contact by id and returns 404 afterwards', async () => {
    const created = await createContact(employeeAliceToken, 'Alpha', '20001');

    const delRes = await apiJson('DELETE', `/api/v1/customers/${created.id}`, ceoTokenCompanyA);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
    expect(delRes.body.data.deleted).toBe(true);
    expect(delRes.body.data.id).toBe(created.id);

    const getRes = await apiJson('GET', `/api/v1/customers/${created.id}`, ceoTokenCompanyA);
    expect(getRes.status).toBe(404);
  });

  it('allows deleting a contact by human-readable customerId (CUST-...)', async () => {
    const created = await createContact(ceoTokenCompanyA, 'Beta', '20002');

    const delRes = await apiJson(
      'DELETE',
      `/api/v1/customers/${encodeURIComponent(created.customerId)}`,
      ceoTokenCompanyA
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
    expect(delRes.body.data.customerId).toBe(created.customerId);
  });

  it('enforces tenant isolation so another company cannot delete Company A contacts', async () => {
    const created = await createContact(ceoTokenCompanyA, 'Gamma', '20003');

    const crossTenantDel = await apiJson('DELETE', `/api/v1/customers/${created.id}`, ceoTokenCompanyB);
    expect(crossTenantDel.status).toBe(404);

    // Confirm record still exists for Company A
    const stillThere = await apiJson('GET', `/api/v1/customers/${created.id}`, ceoTokenCompanyA);
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.data.id).toBe(created.id);

    // Cleanup
    await apiJson('DELETE', `/api/v1/customers/${created.id}`, ceoTokenCompanyA);
  });

  it('allows Employee to delete their own collected contact but blocks deleting another employee contact with 403', async () => {
    const aliceContact = await createContact(employeeAliceToken, 'Delta', '20004');
    const bobContact = await createContact(employeeBobToken, 'Epsilon', '20005');

    // Alice tries to delete Bob's contact -> 403 Forbidden
    const forbidden = await apiJson('DELETE', `/api/v1/customers/${bobContact.id}`, employeeAliceToken);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('HRMS_FORBIDDEN');

    // Alice deletes her own contact -> 200 OK
    const ownDel = await apiJson('DELETE', `/api/v1/customers/${aliceContact.id}`, employeeAliceToken);
    expect(ownDel.status).toBe(200);
    expect(ownDel.body.data.deleted).toBe(true);

    // CEO cleans up Bob's contact
    const cleanup = await apiJson('DELETE', `/api/v1/customers/${bobContact.id}`, ceoTokenCompanyA);
    expect(cleanup.status).toBe(200);
  });

  it('supports bulk delete for CEO and blocks Employee bulk-deleting others contacts', async () => {
    const c1 = await createContact(employeeAliceToken, 'Zeta', '20006');
    const c2 = await createContact(employeeBobToken, 'Eta', '20007');

    // Validation check: empty array rejected with 400
    const badReq = await apiJson('POST', '/api/v1/customers/bulk-delete', ceoTokenCompanyA, {
      ids: [],
    });
    expect(badReq.status).toBe(400);

    // Employee Alice trying to bulk-delete both hers and Bob's -> 403 Forbidden
    const empForbidden = await apiJson('POST', '/api/v1/customers/bulk-delete', employeeAliceToken, {
      ids: [c1.id, c2.id],
    });
    expect(empForbidden.status).toBe(403);

    // CEO bulk-deletes both -> 200 OK
    const bulkRes = await apiJson('POST', '/api/v1/customers/bulk-delete', ceoTokenCompanyA, {
      ids: [c1.id, c2.id],
    });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.success).toBe(true);
    expect(bulkRes.body.data.deletedCount).toBe(2);
    expect(bulkRes.body.data.deletedIds).toEqual(expect.arrayContaining([c1.id, c2.id]));

    // Both records are now gone
    const check1 = await apiJson('GET', `/api/v1/customers/${c1.id}`, ceoTokenCompanyA);
    const check2 = await apiJson('GET', `/api/v1/customers/${c2.id}`, ceoTokenCompanyA);
    expect(check1.status).toBe(404);
    expect(check2.status).toBe(404);
  });
});
