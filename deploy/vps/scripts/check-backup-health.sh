#!/usr/bin/env bash
# BUSINZ HRMS — PostgreSQL Backup Freshness & Integrity Monitor
# Checks that the latest compressed PostgreSQL backup exists, is non-empty,
# is fresher than MAX_AGE_HOURS (default 26h), and passes SHA-256 verification.
# Writes machine-readable status JSON (zero secrets) and exits non-zero on failure.

set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/opt/businz-hrms/backups}"
POSTGRES_DB="${POSTGRES_DB:-businz_hrms}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
STATUS_FILE="${STATUS_FILE:-/var/log/businz-hrms-backup-health.json}"

LATEST_DUMP="$(find "${BACKUP_DIR}" -maxdepth 1 -type f -name "${POSTGRES_DB}_*.dump" -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)"

if [ -z "${LATEST_DUMP}" ] || [ ! -s "${LATEST_DUMP}" ]; then
  printf '{"status":"CRITICAL","reason":"No non-empty backup dump found","checked_at_utc":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${STATUS_FILE}"
  echo "[BackupMonitor] CRITICAL: No backup dump found in ${BACKUP_DIR}" >&2
  exit 2
fi

NOW_EPOCH="$(date -u +%s)"
FILE_EPOCH="$(stat -c %Y "${LATEST_DUMP}")"
AGE_HOURS="$(( (NOW_EPOCH - FILE_EPOCH) / 3600 ))"
SIZE_BYTES="$(stat -c %s "${LATEST_DUMP}")"
CHECKSUM_FILE="${LATEST_DUMP}.sha256"

if [ ! -f "${CHECKSUM_FILE}" ] || ! sha256sum -c "${CHECKSUM_FILE}" >/dev/null 2>&1; then
  printf '{"status":"CRITICAL","reason":"SHA-256 checksum verification failed","backup_file":"%s","checked_at_utc":"%s"}\n' "${LATEST_DUMP}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${STATUS_FILE}"
  echo "[BackupMonitor] CRITICAL: Checksum verification failed for ${LATEST_DUMP}" >&2
  exit 2
fi

if [ "${AGE_HOURS}" -gt "${MAX_AGE_HOURS}" ]; then
  printf '{"status":"WARNING","reason":"Backup older than threshold","backup_file":"%s","age_hours":%d,"max_age_hours":%d,"size_bytes":%d,"checked_at_utc":"%s"}\n' "${LATEST_DUMP}" "${AGE_HOURS}" "${MAX_AGE_HOURS}" "${SIZE_BYTES}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${STATUS_FILE}"
  echo "[BackupMonitor] WARNING: Latest backup is ${AGE_HOURS}h old (threshold ${MAX_AGE_HOURS}h)" >&2
  exit 1
fi

printf '{"status":"OK","backup_file":"%s","age_hours":%d,"size_bytes":%d,"sha256_verified":true,"checked_at_utc":"%s"}\n' "${LATEST_DUMP}" "${AGE_HOURS}" "${SIZE_BYTES}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${STATUS_FILE}"
echo "[BackupMonitor] OK — ${LATEST_DUMP} (${SIZE_BYTES} bytes, ${AGE_HOURS}h old, SHA-256 verified)"
