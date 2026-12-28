/**
 * eSSL / ZKTeco ADMS Device Simulator (for staging testing before hardware arrives)
 *
 * Reusable both as an importable class in integration tests and as a CLI tool:
 *   cd backend
 *   npx tsx scripts/adms-simulator.ts --url http://127.0.0.1:8001 --sn TESTURANUS01 --code 101
 */

export interface AdmsSimulatedResponse {
  status: number;
  body: string;
}

export class AdmsDeviceSimulator {
  private readonly baseUrl: string;
  private readonly serialNumber: string;
  private readonly extraHeaders: Record<string, string>;
  private offlineBuffer: string[] = [];

  constructor(params: {
    baseUrl: string;
    serialNumber: string;
    extraHeaders?: Record<string, string>;
  }) {
    this.baseUrl = params.baseUrl.replace(/\/+$/, '');
    this.serialNumber = params.serialNumber;
    this.extraHeaders = params.extraHeaders || {};
  }

  async handshake(): Promise<AdmsSimulatedResponse> {
    const url = `${this.baseUrl}/iclock/cdata?SN=${encodeURIComponent(this.serialNumber)}&options=all&pushver=2.4.1`;
    const res = await fetch(url, { method: 'GET', headers: this.extraHeaders });
    return { status: res.status, body: await res.text() };
  }

  async heartbeat(): Promise<AdmsSimulatedResponse> {
    const url = `${this.baseUrl}/iclock/getrequest?SN=${encodeURIComponent(this.serialNumber)}`;
    const res = await fetch(url, { method: 'GET', headers: this.extraHeaders });
    return { status: res.status, body: await res.text() };
  }

  async ackDeviceCmd(payload = 'ID=0&Return=0'): Promise<AdmsSimulatedResponse> {
    const url = `${this.baseUrl}/iclock/devicecmd?SN=${encodeURIComponent(this.serialNumber)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', ...this.extraHeaders },
      body: payload,
    });
    return { status: res.status, body: await res.text() };
  }

  /**
   * Formats a standard eSSL/ZKTeco ATTLOG punch line:
   * `<PIN>\t<YYYY-MM-DD HH:MM:SS>\t<Status>\t<Verify>\t0\t0`
   */
  static formatAttlogLine(params: {
    biometricCode: string;
    punchTime: string;
    status?: string;
    verifyMode?: string;
  }): string {
    return `${params.biometricCode}\t${params.punchTime}\t${params.status ?? '0'}\t${params.verifyMode ?? '15'}\t0\t0`;
  }

  queueOfflinePunch(line: string): void {
    this.offlineBuffer.push(line);
  }

  get pendingOfflineCount(): number {
    return this.offlineBuffer.length;
  }

  async pushAttlogLines(
    lines: string[],
    options?: { stamp?: string; useAspxPath?: boolean; headers?: Record<string, string> }
  ): Promise<AdmsSimulatedResponse> {
    const path = options?.useAspxPath ? '/iclock/cdata.aspx' : '/iclock/cdata';
    const stamp = options?.stamp ?? String(Math.floor(Date.now() / 1000));
    const url = `${this.baseUrl}${path}?SN=${encodeURIComponent(this.serialNumber)}&table=ATTLOG&Stamp=${encodeURIComponent(stamp)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...this.extraHeaders,
        ...(options?.headers || {}),
      },
      body: lines.join('\n') + '\n',
    });
    return { status: res.status, body: await res.text() };
  }

  /**
   * Simulates real ADMS offline queue flushing: clears local offline buffer ONLY
   * when server returns HTTP 200 and body starting with `OK`.
   */
  async flushOfflineBuffer(options?: { stamp?: string }): Promise<AdmsSimulatedResponse> {
    if (this.offlineBuffer.length === 0) {
      return { status: 200, body: 'OK:0' };
    }
    const res = await this.pushAttlogLines(this.offlineBuffer, options);
    if (res.status === 200 && res.body.trim().toUpperCase().startsWith('OK')) {
      this.offlineBuffer = [];
    }
    return res;
  }

  /**
   * Simulates non-attendance uploads (BIODATA, BIOPHOTO, ATTPHOTO, OPERLOG, FACE, FP).
   */
  async pushNonAttendancePayload(
    table: 'ATTPHOTO' | 'BIODATA' | 'BIOPHOTO' | 'OPERLOG' | 'USERPIC',
    body: string | Buffer
  ): Promise<AdmsSimulatedResponse> {
    const url = `${this.baseUrl}/iclock/cdata?SN=${encodeURIComponent(this.serialNumber)}&table=${encodeURIComponent(table)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...this.extraHeaders,
      },
      body: body as any,
    });
    return { status: res.status, body: await res.text() };
  }
}

// Standalone CLI entry point
async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback = '') => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const url = getArg('--url', 'http://127.0.0.1:8001');
  const sn = getArg('--sn', '');
  const code = getArg('--code', '101');
  const count = Math.max(1, Number(getArg('--count', '2')) || 2);

  if (!sn) {
    console.log('Usage: npx tsx scripts/adms-simulator.ts --url http://127.0.0.1:8001 --sn <DEVICE_SERIAL> [--code 101] [--count 2]');
    process.exit(1);
  }

  const sim = new AdmsDeviceSimulator({ baseUrl: url, serialNumber: sn });
  console.log(`[ADMS Simulator] Connecting to ${url} as SN=${sn}...`);

  const hs = await sim.handshake();
  console.log(`[1/4] Handshake -> HTTP ${hs.status}\n${hs.body.trim()}`);
  if (hs.status !== 200) process.exit(1);

  const hb = await sim.heartbeat();
  console.log(`[2/4] Heartbeat (/iclock/getrequest) -> HTTP ${hb.status} "${hb.body.trim()}"`);

  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;

  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const hour = Math.min(22, 9 + i);
    lines.push(
      AdmsDeviceSimulator.formatAttlogLine({
        biometricCode: code,
        punchTime: `${ymd} ${pad(hour)}:05:00`,
        status: i === 0 ? '0' : '1',
      })
    );
  }

  const push = await sim.pushAttlogLines(lines);
  console.log(`[3/4] Push ${lines.length} ATTLOG punch(es) -> HTTP ${push.status} "${push.body.trim()}"`);

  const photo = await sim.pushNonAttendancePayload('ATTPHOTO', Buffer.alloc(128 * 1024, 65));
  console.log(`[4/4] Push 128 KB ATTPHOTO (must discard & reply OK) -> HTTP ${photo.status} "${photo.body.trim()}"`);
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('adms-simulator.ts')) {
  runCli().catch((err) => {
    console.error('[ADMS Simulator] Error:', err?.message || err);
    process.exit(1);
  });
}
