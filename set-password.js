import readline from 'node:readline';
import { hashPassword, saveAuthConfig } from './lib/auth.js';

const args = process.argv.slice(2);
let username = (process.env.ADMIN_USER || 'admin').trim().toLowerCase();

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--user' || a === '-u') {
    username = String(args[i + 1] || '').trim().toLowerCase();
    i++;
  } else if (a === '--password' || a === '-p' || a.startsWith('--password=')) {
    console.error('Error: Do not pass passwords as command-line arguments.');
    process.exit(1);
  } else if (a === '--help' || a === '-h') {
    console.log('Usage: node set-password.js [--user <username>]');
    console.log('Default username is "admin" (or ADMIN_USER env var).');
    process.exit(0);
  }
}

function askHidden(promptText) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (chunk) => {
      if (chunk.startsWith('\u001b')) return;
      for (const ch of chunk) {
        if (ch === '\u0003') {
          // Ctrl+C
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          stdout.write('\nAvbrutt.\n');
          process.exit(130);
        } else if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          stdout.write('\n');
          resolve(value);
          return;
        } else if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
        } else if (ch >= ' ') {
          value += ch;
        }
      }
    };
    stdin.on('data', onData);
    stdin.once('error', reject);
  });
}

async function readNonInteractive() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = [];
  for await (const line of rl) {
    lines.push(line);
    if (lines.length >= 2) break;
  }
  rl.close();
  return lines;
}

async function main() {
  if (!/^[a-z0-9._-]{2,32}$/.test(username)) {
    console.error('Feil: Brukernavn må være 2–32 tegn (a-z, 0-9, ., _, -).');
    process.exit(1);
  }

  let pass1 = '';
  let pass2 = '';

  if (process.stdin.isTTY) {
    console.log(`Setting admin password for "${username}" (input hidden):`);
    pass1 = await askHidden('New password (min 10 chars): ');
    pass2 = await askHidden('Repeat password: ');
  } else {
    const lines = await readNonInteractive();
    pass1 = lines[0] || '';
    pass2 = lines.length >= 2 ? lines[1] : pass1;
  }

  if (pass1.length < 10 || pass1.length > 128) {
    console.error('Feil: Passordet må være mellom 10 og 128 tegn.');
    process.exit(1);
  }
  if (pass1 !== pass2) {
    console.error('Feil: Passordene er ikke like.');
    process.exit(1);
  }

  const hash = await hashPassword(pass1);
  saveAuthConfig(username, hash);
  console.log(`OK: Password saved for "${username}". Previous sessions have been signed out.`);
}

main().catch((err) => {
  console.error('Feil:', err.message);
  process.exit(1);
});
