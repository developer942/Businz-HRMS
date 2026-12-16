<#
.SYNOPSIS
  Single local start command for BUSINZ HRMS isolated staging environment.
  Starts the auto-reconnecting SSH tunnel (127.0.0.1:15439 -> isolated staging DB 127.0.0.1:5439),
  verifies the database is strictly businz_hrms_staging (refuses live DB),
  then starts the backend (127.0.0.1:8000) and frontend (127.0.0.1:5173) in order.

.USAGE
  powershell -ExecutionPolicy Bypass -File scripts\start-local-staging.ps1
  powershell -ExecutionPolicy Bypass -File scripts\start-local-staging.ps1 -Stop
#>
param(
  [string]$StagingEnvPath = '',
  [int]$LocalTunnelPort = 15439,
  [int]$RemoteStagingPort = 5439,
  [string]$VpsHost = '187.126.116.199',
  [string]$VpsUser = 'root',
  [string]$SshKeyPath = "$env:USERPROFILE\.ssh\businz_hrms_deploy",
  [int]$BackendPort = 8000,
  [int]$FrontendPort = 5173,
  [switch]$Stop,
  [switch]$KeepAlive
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $RepoRoot '.local-staging-runtime'
New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
$PidFile = Join-Path $RuntimeDir 'pids.json'
$WatchdogScript = Join-Path $RuntimeDir 'tunnel-watchdog.ps1'

function Stop-LocalStaging {
  Write-Host '[BUSINZ Local Staging] Stopping local staging services...' -ForegroundColor Yellow
  if (Test-Path $PidFile) {
    try {
      $pids = Get-Content $PidFile -Raw | ConvertFrom-Json
      foreach ($name in @('frontendPid', 'backendPid', 'watchdogPid')) {
        $procId = $pids.$name
        if ($procId) {
          Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        }
      }
    } catch {}
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }
  # Also clean up any lingering ssh tunnel bound strictly to our local staging port
  Get-CimInstance Win32_Process -Filter "Name = 'ssh.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*127.0.0.1:${LocalTunnelPort}:127.0.0.1:${RemoteStagingPort}*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Write-Host '[BUSINZ Local Staging] Stopped.' -ForegroundColor Green
}

if ($Stop) {
  Stop-LocalStaging
  exit 0
}

# 1. Locate staging env file (never committed to git)
$candidateEnvPaths = @()
if ($StagingEnvPath) { $candidateEnvPaths += $StagingEnvPath }
if ($env:BUSINZ_STAGING_ENV) { $candidateEnvPaths += $env:BUSINZ_STAGING_ENV }
$candidateEnvPaths += @(
  (Join-Path $RepoRoot '.staging.local.env'),
  (Join-Path $RepoRoot 'backend\.env.staging.local'),
  "$env:USERPROFILE\.gemini\antigravity\brain\8b594c35-310c-40a7-afb9-4b6954a388bf\scratch\.staging.env"
)

$resolvedEnvPath = $candidateEnvPaths | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $resolvedEnvPath) {
  Write-Error 'Staging environment file not found. Pass -StagingEnvPath or create .staging.local.env with STG_DB, STG_APP_USER, and STG_APP_PASS.'
  exit 1
}

$stgEnv = @{}
foreach ($line in Get-Content $resolvedEnvPath) {
  $trimmed = $line.Trim()
  if (-not $trimmed -or $trimmed.StartsWith('#') -or -not $trimmed.Contains('=')) { continue }
  $idx = $trimmed.IndexOf('=')
  $k = $trimmed.Substring(0, $idx).Trim()
  $v = $trimmed.Substring($idx + 1).Trim().Trim('"').Trim("'")
  $stgEnv[$k] = $v
}

$stgDb = if ($stgEnv['STG_DB']) { $stgEnv['STG_DB'] } else { '' }
$stgUser = if ($stgEnv['STG_APP_USER']) { $stgEnv['STG_APP_USER'] } else { '' }
$stgPass = if ($stgEnv['STG_APP_PASS']) { $stgEnv['STG_APP_PASS'] } else { '' }
$stgRemotePort = if ($stgEnv['STG_PORT']) { [int]$stgEnv['STG_PORT'] } else { $RemoteStagingPort }

# 2. HARD SAFETY GUARD: Refuse to connect to live production database under any circumstance!
$forbiddenDbNames = @('businz_hrms', 'hrms_prod', 'production', 'postgres')
if (-not $stgDb -or ($forbiddenDbNames -contains $stgDb.ToLower()) -or ($stgDb.ToLower() -notlike '*staging*')) {
  Write-Error "SAFETY BLOCK: Refusing to start because target database '$stgDb' is not an isolated staging database (must contain 'staging' and never 'businz_hrms')."
  exit 1
}
if ($LocalTunnelPort -eq 5432 -or $stgRemotePort -eq 5432) {
  Write-Error 'SAFETY BLOCK: Refusing to forward or connect to standard PostgreSQL port 5432 (reserved for production).'
  exit 1
}
if (-not $stgUser -or -not $stgPass) {
  Write-Error 'Missing STG_APP_USER or STG_APP_PASS in staging env file.'
  exit 1
}
if ($stgUser.ToLower() -eq 'postgres') {
  Write-Error 'SAFETY BLOCK: Refusing to run app with superuser postgres role. Use non-superuser NOBYPASSRLS staging role.'
  exit 1
}

$encodedUser = [System.Uri]::EscapeDataString($stgUser)
$encodedPass = [System.Uri]::EscapeDataString($stgPass)
$stagingDatabaseUrl = "postgresql://${encodedUser}:${encodedPass}@127.0.0.1:${LocalTunnelPort}/${stgDb}"

if ($stagingDatabaseUrl -match '/businz_hrms(\?|$)' -or $stagingDatabaseUrl -match ':5432/') {
  Write-Error 'SAFETY BLOCK: DATABASE_URL points to production database or port 5432. Aborting.'
  exit 1
}

Write-Host "[1/4] Verified staging safety guard: target DB is '$stgDb' on 127.0.0.1:${LocalTunnelPort} (live DB blocked)." -ForegroundColor Cyan

# 3. Start auto-reconnecting SSH tunnel watchdog
$watchdogCode = @"
param([int]`$LocalPort, [int]`$RemotePort, [string]`$KeyPath, [string]`$TargetHost)
while (`$true) {
  `$proc = Start-Process -FilePath 'ssh' -ArgumentList @(
    '-N',
    '-L', "127.0.0.1:`${LocalPort}:127.0.0.1:`${RemotePort}",
    '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'TCPKeepAlive=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-i', `$KeyPath,
    `$TargetHost
  ) -NoNewWindow -PassThru
  `$proc.WaitForExit()
  Start-Sleep -Seconds 3
}
"@
Set-Content -Path $WatchdogScript -Value $watchdogCode -Encoding UTF8

function Test-TcpPort([string]$HostName, [int]$Port) {
  try {
    $tcp = New-Object System.Net.Sockets.TcpClient
    $async = $tcp.BeginConnect($HostName, $Port, $null, $null)
    $ok = $async.AsyncWaitHandle.WaitOne(1000, $false)
    if ($ok -and $tcp.Connected) {
      $tcp.EndConnect($async)
      $tcp.Close()
      return $true
    }
    $tcp.Close()
    return $false
  } catch {
    return $false
  }
}

$watchdogPid = $null
if (-not (Test-TcpPort '127.0.0.1' $LocalTunnelPort)) {
  Write-Host "[2/4] Starting auto-reconnecting SSH tunnel on 127.0.0.1:${LocalTunnelPort} -> 127.0.0.1:${stgRemotePort}..." -ForegroundColor Cyan
  $watchdogProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $WatchdogScript,
    '-LocalPort', $LocalTunnelPort,
    '-RemotePort', $stgRemotePort,
    '-KeyPath', $SshKeyPath,
    '-TargetHost', "${VpsUser}@${VpsHost}"
  ) -WindowStyle Hidden -PassThru
  $watchdogPid = $watchdogProc.Id

  $ready = $false
  for ($i = 0; $i -lt 25; $i++) {
    if (Test-TcpPort '127.0.0.1' $LocalTunnelPort) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) {
    Write-Error "Failed to open SSH tunnel on 127.0.0.1:${LocalTunnelPort}. Check SSH key ($SshKeyPath) and network connectivity."
    exit 1
  }
} else {
  Write-Host "[2/4] SSH tunnel already listening on 127.0.0.1:${LocalTunnelPort}; verifying database identity..." -ForegroundColor Cyan
}

# 4. Verify live database identity via Node + pg (refuses anything other than businz_hrms_staging)
$verifyScript = Join-Path $RuntimeDir 'verify-staging-db.mjs'
$verifyCode = @"
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Client } = require('$($RepoRoot.Replace('\', '/'))/backend/node_modules/pg');
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
await client.connect();
const r = await client.query('SELECT current_database() AS db, current_user AS usr, rolbypassrls FROM pg_roles WHERE rolname = current_user');
const row = r.rows[0];
if (!row || row.db !== '$stgDb' || row.db === 'businz_hrms') {
  console.error('SAFETY BLOCK: Connected to unexpected DB:', row?.db);
  await client.end();
  process.exit(1);
}
if (row.rolbypassrls) {
  console.error('SAFETY BLOCK: Connected role has BYPASSRLS:', row.usr);
  await client.end();
  process.exit(1);
}
await client.query('BEGIN');
await client.query("SET LOCAL app.is_platform_super_admin = 'true'");
const counts = await client.query('SELECT (SELECT COUNT(*)::int FROM public.subscription_plans) AS plans, (SELECT COUNT(*)::int FROM public.companies) AS companies, (SELECT COUNT(*)::int FROM public.subscription_payments) AS payments').catch(() => ({ rows: [{ plans: null, companies: null, payments: null }] }));
await client.query('COMMIT');
const ct = counts.rows[0] || {};
console.log('DB_VERIFIED:', row.db, 'USER:', row.usr, 'BYPASSRLS:', row.rolbypassrls, 'PLANS:', ct.plans, 'COMPANIES:', ct.companies, 'PAYMENTS:', ct.payments);
await client.end();
"@
Set-Content -Path $verifyScript -Value $verifyCode -Encoding UTF8

$prevDbUrl = $env:DATABASE_URL
$env:DATABASE_URL = $stagingDatabaseUrl
try {
  $verifyOutput = & node $verifyScript 2>&1
  if ($LASTEXITCODE -ne 0) {
    Write-Error "Staging database verification failed: $verifyOutput"
    exit 1
  }
  Write-Host "      $verifyOutput" -ForegroundColor Green
} finally {
  $env:DATABASE_URL = $prevDbUrl
}

# 5. Start Backend on 127.0.0.1:$BackendPort
Write-Host "[3/4] Starting backend on http://127.0.0.1:${BackendPort} (NODE_ENV=development, DISABLE_OUTBOUND_MESSAGES=true)..." -ForegroundColor Cyan
$backendLogOut = Join-Path $RuntimeDir 'backend.out.log'
$backendLogErr = Join-Path $RuntimeDir 'backend.err.log'
$backendWrapper = Join-Path $RuntimeDir 'run-backend.ps1'
$backendWrapperCode = @"
`$env:NODE_ENV = 'development'
`$env:PORT = '$BackendPort'
`$env:DATABASE_URL = '$stagingDatabaseUrl'
`$env:DATABASE_SSL = 'false'
`$env:PG_POOL_MAX = '8'
`$env:PG_CONNECTION_TIMEOUT_MS = '15000'
`$env:PG_IDLE_TIMEOUT_MS = '120000'
`$env:AUTH_RATE_LIMIT_MAX = '300'
`$env:DISABLE_OUTBOUND_MESSAGES = 'true'
`$env:CAPTURE_LOCAL_EMAILS = 'true'
`$env:CORS_ORIGINS = 'http://localhost:${FrontendPort},http://127.0.0.1:${FrontendPort},http://localhost:3000'
Set-Location '$RepoRoot\backend'
& npx tsx src/server.ts
"@
Set-Content -Path $backendWrapper -Value $backendWrapperCode -Encoding UTF8

$backendPid = $null
if (-not (Test-TcpPort '127.0.0.1' $BackendPort)) {
  $backendProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $backendWrapper
  ) -WindowStyle Hidden -RedirectStandardOutput $backendLogOut -RedirectStandardError $backendLogErr -PassThru
  $backendPid = $backendProc.Id

  $backendReady = $false
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $resp = Invoke-WebRequest -Uri "http://127.0.0.1:${BackendPort}/api/v1/health/ready" -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) { $backendReady = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 500
  }
  if (-not $backendReady) {
    Write-Error "Backend failed to become ready on port ${BackendPort}. Inspect $backendLogErr"
    exit 1
  }
}
Write-Host "      Backend ready at http://127.0.0.1:${BackendPort}" -ForegroundColor Green

# 6. Start Frontend on 127.0.0.1:$FrontendPort
Write-Host "[4/4] Starting frontend on http://127.0.0.1:${FrontendPort}..." -ForegroundColor Cyan
$frontendLogOut = Join-Path $RuntimeDir 'frontend.out.log'
$frontendLogErr = Join-Path $RuntimeDir 'frontend.err.log'
$frontendWrapper = Join-Path $RuntimeDir 'run-frontend.ps1'
$frontendWrapperCode = @"
`$env:VITE_API_BASE_URL = 'http://127.0.0.1:${BackendPort}/api/v1'
`$env:VITE_LOCAL_TEST_BANNER = 'true'
Set-Location '$RepoRoot\frontend'
& npx vite --host 127.0.0.1 --port $FrontendPort --strictPort
"@
Set-Content -Path $frontendWrapper -Value $frontendWrapperCode -Encoding UTF8

$frontendPid = $null
if (-not (Test-TcpPort '127.0.0.1' $FrontendPort)) {
  $frontendProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $frontendWrapper
  ) -WindowStyle Hidden -RedirectStandardOutput $frontendLogOut -RedirectStandardError $frontendLogErr -PassThru
  $frontendPid = $frontendProc.Id

  $frontendReady = $false
  for ($i = 0; $i -lt 40; $i++) {
    if (Test-TcpPort '127.0.0.1' $FrontendPort) { $frontendReady = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $frontendReady) {
    Write-Error "Frontend failed to start on port ${FrontendPort}. Inspect $frontendLogErr"
    exit 1
  }
}

@{
  watchdogPid = $watchdogPid
  backendPid  = $backendPid
  frontendPid = $frontendPid
  startedAt   = (Get-Date).ToString('o')
  database    = $stgDb
} | ConvertTo-Json | Set-Content -Path $PidFile -Encoding UTF8

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host ' BUSINZ HRMS Local Staging Stack Ready' -ForegroundColor Green
Write-Host "  Frontend : http://127.0.0.1:${FrontendPort}"
Write-Host "  Backend  : http://127.0.0.1:${BackendPort}/api/v1/health/ready"
Write-Host "  Database : ${stgDb} via 127.0.0.1:${LocalTunnelPort} (auto-reconnect enabled)"
Write-Host '  Outbound : DISABLED (email, WhatsApp, push suppressed)'
Write-Host '  Stop all : powershell -ExecutionPolicy Bypass -File scripts\start-local-staging.ps1 -Stop'
Write-Host '============================================================' -ForegroundColor Green

if ($KeepAlive) {
  Write-Host '[BUSINZ Local Staging] Running in keep-alive mode (Ctrl+C to stop)...' -ForegroundColor DarkGray
  try {
    while ($true) {
      Start-Sleep -Seconds 5
    }
  } finally {
    Stop-LocalStaging
  }
}
