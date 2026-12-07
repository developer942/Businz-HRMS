import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Performance & Payload Trimming Safeguards', () => {
  it('crmRepository omits heavy visiting_card_url from list & inbox projections', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/repositories/crmRepository.ts'),
      'utf-8'
    );
    expect(src).toContain('const CRM_CONTACT_LIST_COLUMNS =');
    const colLineMatch = src.match(/const CRM_CONTACT_LIST_COLUMNS\s*=\s*['"]([^'"]+)['"]/);
    expect(colLineMatch).toBeTruthy();
    expect(colLineMatch![1]).not.toContain('visiting_card_url');
    expect(src).toContain('.select(CRM_CONTACT_LIST_COLUMNS,');
    expect(src).toContain('.select(`*, crm_contacts(${CRM_CONTACT_LIST_COLUMNS})`)');
  });

  it('customerRepository strips multi-MB data: visiting card blobs from getCustomers list query while preserving them on partial update', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/repositories/customerRepository.ts'),
      'utf-8'
    );
    expect(src).toContain("CASE WHEN visiting_card_url LIKE 'data:%' THEN NULL ELSE visiting_card_url END");
    expect(src).toContain('(visiting_card_url IS NOT NULL AND visiting_card_url <> \'\') AS has_visiting_card');
    expect(src).toContain('data.visitingCardUrl !== undefined ? { visiting_card_url: data.visitingCardUrl } : {}');
  });
});
