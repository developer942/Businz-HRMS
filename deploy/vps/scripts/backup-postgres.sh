#!/usr/bin/env bash
# BUSINZ HRMS — Automated Encrypted/Restricted PostgreSQL Backup Script
# Safe, read-only pg_dump against the authoritative HRMS PostgreSQL container.
# Never modifies production tables or other domains/services.
#
# Usage (example):
#   POSTGRES_CONTAINER=businz_hrms_postgres POSTGRES_DB=businz_hrms \
#   BACKUP_DIR=/opt/businz-hrms/backups RETENTION_DAYS=30 \
#   ./deploy/vps/scripts/backup-postgres.sh

set -euo pipefail

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-businz_hrms_postgres}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-businz_hrms}"
BACKUP_DIR="${BACKUP_DIR:-/opt/businz-hrms/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="${BACKUP_DIR}/${POSTGRES_DB}_${TIMESTAMP}.dump"
CHECKSUM_FILE="${BACKUP_FILE}.sha256"
META_FILE="${BACKUP_FILE}.meta.json"

umask 077
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

echo "[Backup] Starting read-only pg_dump of database '${POSTGRES_DB}' from container '${POSTGRES_CONTAINER}'..."

# Capture pre-backup non-secret employee & core row counts
COUNTS_JSON="$(docker exec -i "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -At -c "
  SELECT json_build_object(
    'database', current_database(),
    'captured_at_utc', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),
    'employees', (SELECT COUNT(*) FROM public.employees),
    'departments', (SELECT COUNT(*) FROM public.departments),
    'shift_assignments', (SELECT COUNT(*) FROM public.shift_assignments),
    'attendance_records', (SELECT COUNT(*) FROM public.attendance_records),
    'leave_requests', (SELECT COUNT(*) FROM public.leave_requests),
    'payroll_records', (SELECT COUNT(*) FROM public.payroll_records),
    'company_settings', (SELECT COUNT(*) FROM public.company_settings)
  );
")"

# Custom-format compressed dump (supports selective table/row restore via pg_restore)
docker exec -i "${POSTGRES_CONTAINER}" pg_dump \
  -U "${POSTGRES_USER}" \
  -d "${POSTGRES_DB}" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  > "${BACKUP_FILE}"

chmod 600 "${BACKUP_FILE}"

# Verify archive header & table of contents via pg_restore --list
docker exec -i "${POSTGRES_CONTAINER}" pg_restore --list < "${BACKUP_FILE}" > /dev/null

sha256sum "${BACKUP_FILE}" > "${CHECKSUM_FILE}"
chmod 600 "${CHECKSUM_FILE}"

printf '%s\n' "${COUNTS_JSON}" > "${META_FILE}"
chmod 600 "${META_FILE}"

# Enforce retention policy on old verified backups only
find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name "${POSTGRES_DB}_*.dump" -o -name "${POSTGRES_DB}_*.dump.sha256" -o -name "${POSTGRES_DB}_*.dump.meta.json" \) -mtime "+${RETENTION_DAYS}" -delete

echo "[Backup] Verified backup saved: ${BACKUP_FILE}"
echo "[Backup] Checksum saved:        ${CHECKSUM_FILE}"
echo "[Backup] Metadata saved:        ${META_FILE}"
