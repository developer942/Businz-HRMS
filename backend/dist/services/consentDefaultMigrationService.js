import { query } from '../config/database.js';
/**
 * Idempotent startup migration:
 * 1. Sets PostgreSQL column defaults for customer_contacts.consent_status and crm_contacts.consent_status to 'Opted In'.
 * 2. Upgrades all existing Unknown / Pending / NULL contact rows to 'Opted In' so WhatsApp messages & broadcasts work immediately.
 *    Explicit 'Not Opted In' / 'Opted Out' rows are strictly preserved.
 */
export async function migrateUnknownContactsToOptedIn() {
    let customerUpdated = 0;
    let crmUpdated = 0;
    try {
        await query(`ALTER TABLE public.customer_contacts ALTER COLUMN consent_status SET DEFAULT 'Opted In'::public.hr_whatsapp_consent_status`);
    }
    catch (err) {
        // Fallback if column is plain TEXT on an environment without enum type
        try {
            await query(`ALTER TABLE public.customer_contacts ALTER COLUMN consent_status SET DEFAULT 'Opted In'`);
        }
        catch {
            console.warn('[ConsentMigration] Skipped customer_contacts default alter:', err instanceof Error ? err.message : err);
        }
    }
    try {
        await query(`ALTER TABLE public.crm_contacts ALTER COLUMN consent_status SET DEFAULT 'Opted In'`);
    }
    catch (err) {
        console.warn('[ConsentMigration] Skipped crm_contacts default alter:', err instanceof Error ? err.message : err);
    }
    try {
        const custRes = await query(`
      UPDATE public.customer_contacts
      SET consent_status = 'Opted In',
          consent_timestamp = COALESCE(consent_timestamp, NOW()),
          consent_source = COALESCE(NULLIF(consent_source, ''), 'Visiting Card Submission'),
          consent_purpose = COALESCE(NULLIF(consent_purpose, ''), 'Business Communications'),
          updated_at = NOW()
      WHERE consent_status IS NULL
         OR consent_status::text IN ('Unknown', 'Pending', '')
    `);
        customerUpdated = custRes.rowCount || 0;
    }
    catch (err) {
        console.warn('[ConsentMigration] customer_contacts backfill skipped:', err instanceof Error ? err.message : err);
    }
    try {
        const crmRes = await query(`
      UPDATE public.crm_contacts
      SET consent_status = 'Opted In',
          consent_timestamp = COALESCE(consent_timestamp, NOW()),
          consent_source = COALESCE(NULLIF(consent_source, ''), 'Visiting Card Submission'),
          updated_at = NOW()
      WHERE consent_status IS NULL
         OR consent_status::text IN ('Unknown', 'Pending', '')
    `);
        crmUpdated = crmRes.rowCount || 0;
    }
    catch (err) {
        console.warn('[ConsentMigration] crm_contacts backfill skipped:', err instanceof Error ? err.message : err);
    }
    if (customerUpdated > 0 || crmUpdated > 0) {
        console.log(`[ConsentMigration] Upgraded Unknown/Pending contacts to 'Opted In' (customer_contacts: ${customerUpdated}, crm_contacts: ${crmUpdated}).`);
    }
    return { customerUpdated, crmUpdated };
}
//# sourceMappingURL=consentDefaultMigrationService.js.map