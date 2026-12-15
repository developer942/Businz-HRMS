import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import bcrypt from 'bcrypt';

const HASH_DROP_FILE = path.join(os.tmpdir(), 'businz-hrms-local-preview-admin.bcrypt');

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (chunk) => { buf += chunk; });
      stdin.on('end', () => resolve(buf.trim()));
      stdin.on('error', reject);
      return;
    }

    stdout.write(question);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const onData = (ch: string) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) {
          value = value.slice(0, -1);
          stdout.write('\b \b');
        }
      } else {
        value += ch;
        stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const pw = await promptHidden('Enter new local password for platform.admin@businz.local (hidden): ');
  if (!pw || pw.length < 8) {
    console.error('Password must be at least 8 characters.');
    process.exit(1);
  }
  const hash = await bcrypt.hash(pw, 12);
  fs.writeFileSync(HASH_DROP_FILE, hash, { mode: 0o600 });
  console.log('Password hash queued securely for isolated local preview server (no plaintext stored or logged).');
  console.log('You can sign in at http://localhost:5173/ as platform.admin@businz.local within 1 second.');
}

void readline;
main().catch((err) => {
  console.error('Failed to set local preview password:', err instanceof Error ? err.message : err);
  process.exit(1);
});
