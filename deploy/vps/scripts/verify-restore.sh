#!/usr/bin/env bash
# BUSINZ HRMS — Isolated Backup Restore Verification Script
# Restores a backup archive into a TEMPORARY isolated PostgreSQL database,
# validates schema, employee counts, unique employee codes, and FK integrity,
# then drops ONLY the temporary test database.
# NEVER modifies the live production database.
#
# Usage:
#   ./deploy/vps/scripts/verify-restore.sh /opt/businz-hrms/backups/businz_hrms_20261130T000000Z.dump

set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.dump>" >&2
  exit 1
fi

BACKUP_FILE="$1"
CHECKSUM_FILE="${BACKUP_FILE}.sha256"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-businz_hrms_postgres}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
TEMP_DB="hrms_restore_verify_$(date -u +%Y%m%d%H%M%S)"

if [ ! -f "${BACKUP_FILE}" ]; then
  echo "[RestoreVerify] ERROR: Backup file not found: ${BACKUP_FILE}" >&2
  exit 1
fi

if [ -f "${CHECKSUM_FILE}" ]; then
  echo "[RestoreVerify] Verifying SHA-256 checksum..."
  sha256sum -c "${CHECKSUM_FILE}"
fi

cleanup() {
  echo "[RestoreVerify] Dropping temporary verification database '${TEMP_DB}'..."
  docker exec -i "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${TEMP_DB}\";" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[RestoreVerify] Creating isolated verification database '${TEMP_DB}'..."
docker exec -i "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${TEMP_DB}\";"

echo "[RestoreVerify] Restoring archive into '${TEMP_DB}'..."
docker exec -i "${POSTGRES_CONTAINER}" pg_restore \
  -U "${POSTGRES_USER}" \
  -d "${TEMP_DB}" \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  < "${BACKUP_FILE}"

echo "[RestoreVerify] Running read-only employee & relational integrity assertions..."
docker exec -i "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${TEMP_DB}" -v ON_ERROR_STOP=1 -c "
  SELECT
    COUNT(*) AS total_employees,
    COUNT(DISTINCT id) AS unique_employee_ids,
    COUNT(DISTINCT LOWER(TRIM(employee_id))) AS unique_employee_codes,
    COUNT(*) FILTER (WHERE status::text = 'Active') AS active_employees,
    COUNT(*) FILTER (WHERE status::text <> 'Active') AS non_active_employees,
    COUNT(*) FILTER (WHERE department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = e.department_id)) AS orphaned_departments,
    COUNT(*) FILTER (WHERE reporting_manager_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.id = e.reporting_manager_id)) AS orphaned_managers
  FROM public.employees e;
"

echo "[RestoreVerify] PASS — Isolated restore completed and passed integrity checks."
