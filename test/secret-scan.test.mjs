// Tests for the pre-commit secret scan.
// Every fake secret is glued together while the test runs, so this file never contains
// something that looks like a real secret (which would block its own commit).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanText, blockedFile, envSecrets } from '../scripts/secret-scan.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const rules = (text, options) => scanText(text, options).map(found => found.rule);
const A = count => 'a1B2c3D4'.repeat(Math.ceil(count / 8)).slice(0, count);

test('common API key and token formats are blocked', () => {
  const samples = [
    'sk-' + A(32), 'ghp_' + A(36), 'github_pat_' + A(60), 'AIza' + A(35), 'AKIA' + 'ABCD1234EFGH5678',
    '-----BEGIN ' + 'RSA PRIVATE KEY-----', 'postgres://admin:' + A(14) + '@db.internal:5432/app',
    'eyJ' + A(20) + '.eyJ' + A(30) + '.' + A(30), 'Authorization: Bearer ' + A(40),
  ];
  for (const sample of samples) assert.ok(rules('value ' + sample + ' end').length, 'missed a sample starting ' + sample.slice(0, 4));
});

test('a secret typed straight into code is blocked', () => {
  assert.ok(rules('const apiKey = "' + A(30) + '";').length);
  assert.ok(rules('{"access_token": "' + A(40) + '"}').length);
  assert.ok(rules('CLIENT_SECRET=' + A(32)).length);
});

test('Instagram and browser cookies are blocked', () => {
  for (const sample of [
    'sessionid=' + '1234567890%3A' + A(20),
    'csrftoken=' + A(32),
    'ds_user_id=' + '12345678901',
    JSON.stringify({ name: 'sessionid', value: A(30) }),
    '# Netscape HTTP ' + 'Cookie File',
    'Cookie: mid=' + A(24) + '; ig_did=' + A(24),
  ]) assert.ok(rules(sample).includes('cookie'), 'missed ' + sample.slice(0, 12));
});

test('ordinary code and settings are not blocked', () => {
  const ordinary = [
    'const token = process.env.COACHLAB_IMPORT_TOKEN;',
    'if (!cookies.some(c => c.name === "sessionid")) return false;',
    'RESEARCH_PROVIDER=deepseek',
    'DEEPSEEK_API_KEY=',
    'const password = form.password.value;',
    'https://example.com/path?token=abc',
  ].join('\n');
  assert.deepEqual(scanText(ordinary), []);
});

test('an exact .env value is blocked by name, and the value is never reported', () => {
  const value = 'plain-looking-' + A(20);
  const found = scanText('first line\nconst x = "' + value + '";', { secrets: [{ name: 'BRAVE_API_KEY', value }] });
  assert.deepEqual(found.map(f => [f.line, f.rule]), [[2, '.env value (BRAVE_API_KEY)']]);
  assert.ok(!JSON.stringify(found).includes(value));
});

test('.env reading keeps secrets and skips plain settings', () => {
  const key = 'k-' + A(24), token = 't-' + A(24), mail = 'someone' + '@' + 'example.org';
  const parsed = envSecrets([
    '# comment', 'DEEPSEEK_API_KEY="' + key + '"', "export COACHLAB_IMPORT_TOKEN='" + token + "'",
    'COACHLAB_IMPORT_OWNER_EMAIL=' + mail + '   # the owner', 'RESEARCH_PROVIDER=deepseek',
    'RESEARCH_DEEPSEEK_APPROVED=true', 'RESEARCH_LOCAL_AI=disabled-local', 'COACHLAB_URL=http://127.0.0.1:3000/', 'SHORT_KEY=abc', 'EMPTY_TOKEN=',
  ].join('\r\n'));
  assert.deepEqual(parsed, [
    { name: 'DEEPSEEK_API_KEY', value: key }, { name: 'COACHLAB_IMPORT_TOKEN', value: token }, { name: 'COACHLAB_IMPORT_OWNER_EMAIL', value: mail },
  ]);
});

test('the allow note excuses a made-up pattern but never a real .env value', () => {
  const fake = 'sk-' + A(32);
  assert.deepEqual(scanText(fake + ' // secret-scan: allow'), []);
  assert.equal(scanText(fake + ' // secret-scan: allow', { secrets: [{ name: 'DEEPSEEK_API_KEY', value: fake }] }).length, 1);
});

test('secret, cookie, session and database files are blocked by name', () => {
  for (const path of ['.env', 'web/.env.local', 'cookies.txt', 'data/instagram-cookies.json', 'instagram-session.json', 'storageState.json',
    'capture.har', 'keys/server.pem', 'library.sqlite', '.research-data/anything.txt', 'local-private/notes.md', 'profile/Default/Network/Cookies', 'Login Data'])
    assert.ok(blockedFile(path), 'allowed ' + path);
  for (const path of ['.env.example', 'src/session.mjs', 'src/cookies.mjs', 'test/cookie-session.test.mjs', 'docs/PROMPT_LOG.md', 'package.json'])
    assert.equal(blockedFile(path), null, 'blocked ' + path);
});

test('the real Git hook stops a commit with a secret and lets a clean one through', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'secret-scan-'));
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  try {
    await mkdir(join(repo, 'scripts')); await mkdir(join(repo, '.githooks'));
    await copyFile(join(ROOT, 'scripts/secret-scan.mjs'), join(repo, 'scripts/secret-scan.mjs'));
    await copyFile(join(ROOT, '.githooks/pre-commit'), join(repo, '.githooks/pre-commit'));
    git('init', '-q'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test'); git('config', 'core.hooksPath', '.githooks');
    git('update-index', '--add', '--chmod=+x', '.githooks/pre-commit');
    const envValue = 'private-value-' + A(20);
    await writeFile(join(repo, '.env'), 'BRAVE_API_KEY=' + envValue + '\n');

    await writeFile(join(repo, 'clean.txt'), 'nothing secret here\n');
    git('add', 'clean.txt', 'scripts', '.githooks');
    const clean = git('commit', '-q', '-m', 'clean');
    assert.equal(clean.status, 0, clean.stderr);

    for (const [name, content] of [['key.txt', 'sk-' + A(32)], ['copied.txt', 'x=' + envValue]]) {
      await writeFile(join(repo, name), content + '\n'); git('add', name);
      const blocked = git('commit', '-q', '-m', 'leak');
      assert.notEqual(blocked.status, 0, name + ' was committed');
      assert.match(blocked.stderr, new RegExp(name.replace('.', '\\.') + ':1'));
      assert.ok(!(blocked.stdout + blocked.stderr).includes(content.replace(/^x=/, '')), 'the secret was printed');
      git('reset', '-q', name); await rm(join(repo, name));
    }

    git('add', '-f', '.env');
    const forced = git('commit', '-q', '-m', 'env');
    assert.notEqual(forced.status, 0, '.env was committed');
  } finally { await rm(repo, { recursive: true, force: true }); }
});

// A made-up computer-wide hook stands in for the real one, so this test works on any computer.
test('the computer-wide commit check runs after a clean secret scan and can stop the commit', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'commit-check-'));
  // Point Git at a temporary computer-wide settings file instead of the real one.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(repo, 'global.config') };
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
  try {
    for (const folder of ['scripts', '.githooks', 'global-hooks']) await mkdir(join(repo, folder));
    await copyFile(join(ROOT, 'scripts/secret-scan.mjs'), join(repo, 'scripts/secret-scan.mjs'));
    await copyFile(join(ROOT, '.githooks/pre-commit'), join(repo, '.githooks/pre-commit'));
    git('init', '-q'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test'); git('config', 'core.hooksPath', '.githooks');
    git('config', '--global', 'core.hooksPath', join(repo, 'global-hooks').replaceAll('\\', '/'));
    // Git only runs hooks that are marked as runnable on Mac and Linux.
    await chmod(join(repo, '.githooks/pre-commit'), 0o755);
    const commitWithCheck = async (exitCode) => {
      await writeFile(join(repo, 'global-hooks/pre-commit'), `console.error('check ran'); process.exit(${exitCode});\n`);
      return git('commit', '-q', '--allow-empty', '-m', 'check exits ' + exitCode);
    };
    const failing = await commitWithCheck(1);
    assert.notEqual(failing.status, 0, 'a failing check did not stop the commit');
    assert.match(failing.stderr, /check ran/);
    const passing = await commitWithCheck(0);
    assert.equal(passing.status, 0, passing.stderr);
    assert.match(passing.stderr, /check ran/);
  } finally { await rm(repo, { recursive: true, force: true }); }
});
