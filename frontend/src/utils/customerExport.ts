import { CustomerContact } from '../types/customer';
import { customerService } from '../services/customerService';
import { downloadCSV, downloadExcel, ExportColumn } from './exportUtils';
import { formatDateDDMMYYYY } from './dateUtils';

export const CUSTOMER_EXPORT_COLUMNS: ExportColumn[] = [
  { key: 's_no', label: 'S.No' },
  { key: 'customer_id', label: 'Customer ID' },
  { key: 'customer_name', label: 'Customer Name' },
  { key: 'company_name', label: 'Company Name' },
  { key: 'designation', label: 'Designation' },
  { key: 'contact_number', label: 'Contact Number' },
  { key: 'alternate_contact_number', label: 'Alternate Contact Number' },
  { key: 'email_address', label: 'Email Address' },
  { key: 'full_address', label: 'Full Address' },
  { key: 'website', label: 'Website' },
  { key: 'collected_by', label: 'Collected By' },
  { key: 'collected_date', label: 'Collected Date' },
  { key: 'whatsapp_consent_status', label: 'WhatsApp Consent Status' },
  { key: 'last_whatsapp_status', label: 'Last WhatsApp Message Status' }
];

export function buildCustomerExportRows(customers: CustomerContact[]): Record<string, string | number>[] {
  return customers.map((c, idx) => ({
    s_no: idx + 1,
    customer_id: c.customerId || '',
    customer_name: c.customerName || '',
    company_name: c.companyName || '-',
    designation: c.designation || '-',
    contact_number: c.contactNumber || '',
    alternate_contact_number: c.alternateContactNumber || '-',
    email_address: c.email || '-',
    full_address: c.address || '-',
    website: c.website || '-',
    collected_by: c.collectedByName || '-',
    collected_date: formatDateDDMMYYYY(c.collectedDate) || c.collectedDate || '',
    whatsapp_consent_status: c.consentStatus && c.consentStatus !== 'Unknown' ? c.consentStatus : 'Opted In',
    last_whatsapp_status: c.lastMessageStatus || 'No Message'
  }));
}

function buildSafeFilename(prefix: string, ext: 'xlsx' | 'csv', dateSuffix?: string): string {
  const stamp = (dateSuffix || new Date().toISOString().split('T')[0])
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'BUSINZ_Contacts';
  return `${safePrefix}_${stamp}.${ext}`;
}

export async function exportCustomersToExcel(
  customers: CustomerContact[],
  filenamePrefix = 'BUSINZ_Contact_Data',
  dateSuffix?: string
): Promise<void> {
  if (!customers || customers.length === 0) {
    alert('No contact records available to download.');
    return;
  }
  const rows = buildCustomerExportRows(customers);
  await downloadExcel(rows, buildSafeFilename(filenamePrefix, 'xlsx', dateSuffix), CUSTOMER_EXPORT_COLUMNS);
}

export function exportCustomersToCsv(
  customers: CustomerContact[],
  filenamePrefix = 'BUSINZ_Contact_Data',
  dateSuffix?: string
): void {
  if (!customers || customers.length === 0) {
    alert('No contact records available to download.');
    return;
  }
  const rows = buildCustomerExportRows(customers);
  downloadCSV(rows, buildSafeFilename(filenamePrefix, 'csv', dateSuffix), CUSTOMER_EXPORT_COLUMNS);
}

/**
 * Fetches every matching contact across all pages (chunked at 500 rows/request)
 * so CSV & Excel downloads include all added contacts rather than only the current page.
 */
export async function fetchAllMatchingCustomers(params: {
  search?: string;
  employeeName?: string;
  collectedFrom?: string;
  collectedTo?: string;
  consentStatus?: string;
  companyId?: string;
}): Promise<CustomerContact[]> {
  const chunkSize = 500;
  const collected: CustomerContact[] = [];
  const seenIds = new Set<string>();
  let currentPage = 1;

  while (currentPage <= 25) {
    const res = await customerService.getCustomers({
      ...params,
      page: currentPage,
      pageSize: chunkSize
    });

    const batch = res.customers || [];
    for (const contact of batch) {
      if (!seenIds.has(contact.id)) {
        seenIds.add(contact.id);
        collected.push(contact);
      }
    }

    const total = res.total ?? collected.length;
    if (batch.length < chunkSize || collected.length >= total) {
      break;
    }
    currentPage += 1;
  }

  return collected;
}
