// Secret scan run before every commit (see .githooks/pre-commit).
// It blocks API keys, tokens, cookies, private files and any value copied from .env.
// It reports only the file, line and kind of secret. It NEVER prints the secret itself.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Text shapes that are almost always real secrets.
const PATTERNS = [
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ['Meta or Instagram access token', /\b(?:IGQ[A-Za-z0-9_-]{40,}|EAA[A-Za-z0-9]{60,})/],
  ['private key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['database address with a password', /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?):\/\/[^\s:/@"'`]+:[^\s/@"'`]{3,}@/i],
  ['signed login token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/],
  // A long value typed straight into a setting named like a secret. Code that only reads
  // a setting (for example process.env.X) has no long quoted value, so it is allowed.
  ['typed-in secret', /(?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*["'](?=[^"']*\d)[A-Za-z0-9_\-./+=]{20,}["']/i],
  ['typed-in secret', /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*(?=\S*\d)[A-Za-z0-9_\-./+=]{20,}\s*$/],
  ['cookie', /\b(?:sessionid|csrftoken)=(?=[^;\s"'`]*\d)[A-Za-z0-9%:_.-]{12,}/i],
  ['cookie', /\bds_user_id=\d{5,}/i],
  ['cookie', /"name"\s*:\s*"(?:sessionid|csrftoken|ds_user_id|rur|datr|ig_did)"\s*,[^}]*"value"\s*:\s*"[^"]{8,}"/i],
  ['cookie', /# (?:Netscape )?HTTP Cookie File/],
  ['cookie', /\b(?:set-)?cookie:\s*[A-Za-z0-9_.-]+=[A-Za-z0-9%:_./+-]{16,}/i],
];

// .env lines that are plain switches, not secrets.
const PLAIN_SETTINGS = new Set(['RESEARCH_PROVIDER', 'RESEARCH_DEEPSEEK_APPROVED', 'RESEARCH_LOCAL_AI']);

// Reads .env text and returns the values that must never be committed.
export function envSecrets(text) {
  const found = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match) continue;
    const name = match[1];
    let value = match[2].trim();
    const quoted = /^(["'`])(.*)\1/.exec(value);
    value = quoted ? quoted[2] : value.replace(/\s+#.*$/, '').trim();
    // Very short values, numbers, switches and local addresses would match ordinary text.
    if (PLAIN_SETTINGS.has(name) || value.length < 8 || /^(?:\d+|true|false)$/i.test(value)) continue;
    if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(value)) continue;
    found.push({ name, value });
  }
  return found;
}

// Checks text line by line. "secret-scan: allow" excuses a made-up example, but never a real .env value.
export function scanText(text, { secrets = [] } = {}) {
  const findings = [];
  String(text).split('\n').forEach((line, index) => {
    for (const secret of secrets) if (line.includes(secret.value)) findings.push({ line: index + 1, rule: `.env value (${secret.name})` });
    if (line.includes('secret-scan: allow')) return;
    const rules = new Set(PATTERNS.filter(([, pattern]) => pattern.test(line)).map(([rule]) => rule));
    for (const rule of rules) findings.push({ line: index + 1, rule });
  });
  return findings;
}

// Some files must never be committed, whatever is inside them.
export function blockedFile(path) {
  const name = path.split(/[\\/]/).pop().toLowerCase();
  if (/^\.env(\..+)?$/.test(name) && name !== '.env.example') return 'environment file';
  if (/(^|[\\/])(?:\.research-data|local-private|browser-profiles)[\\/]/i.test(path)) return 'private local folder';
  if (/(?:cookie|session|storagestate|auth-?state)[^/]*\.(?:json|txt|sqlite|db|bin)$/i.test(name) || /^(?:cookies|login data)$/i.test(name)) return 'cookie or session file';
  if (/\.(?:sqlite3?|db|har|pem|key|p12|pfx|cookies)$/i.test(name) || /^id_(?:rsa|ed25519)$/.test(name)) return 'database, key or recording file';
  return null;
}

// Scans exactly what is about to be committed (the staged copy, not the file on disk).
function scanStaged() {
  const git = (args, encoding = 'utf8') => execFileSync('git', args, { encoding, maxBuffer: 1 << 28 });
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const secrets = readdirSync(root).filter(name => /^\.env(\..+)?$/.test(name) && name !== '.env.example')
    .flatMap(name => envSecrets(readFileSync(join(root, name), 'utf8')));
  const staged = git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=AMT', '-z']).split('\0').filter(Boolean);
  const problems = [];
  for (const path of staged) {
    const reason = blockedFile(path);
    if (reason) { problems.push(`${path}: ${reason}`); continue; }
    for (const found of scanText(git(['cat-file', 'blob', `:${path}`]), { secrets })) problems.push(`${path}:${found.line}: ${found.rule}`);
  }
  return { problems, checked: staged.length };
}

// Run only when called directly by the hook, not when a test imports the functions.
const direct = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (direct && process.argv.includes('--staged')) {
  try {
    const { problems } = scanStaged();
    if (problems.length) {
      console.error('Commit stopped by the secret scan. Nothing was committed.');
      for (const problem of problems) console.error('  ' + problem);
      console.error('Remove the secret and try again. For a made-up example only, add "secret-scan: allow" to that line.');
      process.exitCode = 1;
    }
  } catch (error) {
    // If the scan itself breaks, stop the commit rather than let something through.
    console.error('Commit stopped: the secret scan could not run (' + String(error.code || error.name) + ').');
    process.exitCode = 1;
  }
}
