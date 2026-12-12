#!/usr/bin/env node
// Secret scanner for Issue #33 (RC-12). No dependencies: run from the repo root.
//
//   node scripts/scan-secrets.js            every file in every commit on every branch (git history)
//   node scripts/scan-secrets.js client/dist  a folder, e.g. the production client build (adds client-only checks)
//
// Matches are printed redacted (first 4 characters and the length), never in full. Exits 1 if anything is found.
// A .env file in a folder is never opened; in git history it would be scanned like any file (it has never been committed).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const RULES = [
  ['MongoDB URI with a password', /mongodb(?:\+srv)?:\/\/[^:\s/"'`]+:([^@\s"'`]+)@/g], // skipped only if the password is a <placeholder>
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/g],
  ['JSON web token', /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['Secret-looking assignment', /\b[A-Za-z0-9_]*(?:SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|TOKEN|PRIVATE_KEY)\b\s*[:=]\s*["'`]([^\s"'`]{8,})["'`]/gi],
];

// Extra checks for the client build: nothing that only the server may know (SDD Figure 1, RC-12).
const CLIENT_RULES = [
  ['Database address in client', /mongodb(?:\+srv)?:\/\//gi],
  ['File storage in client', /GridFS/gi],
  ['AI service endpoint in client', /generativelanguage\.googleapis\.com/gi],
  ['AI key header in client', /x-goog-api-key/gi],
  ['Server env variable name in client', /\b(?:MONGODB_URI|JWT_SECRET|GEMINI_API_KEY|SEED_PASSWORD)\b/g],
];

// Values that look like secrets but are fake test fixtures (checked by hand for Issue #33). Each is allowed only
// in test files; the same value anywhere else is still reported.
const TEST_FILE = /(^|\/)(server\/tests\/[^/]+\.test\.js|client\/src\/[^/]+\.test\.jsx)( @[0-9a-f]+)?$/; // history labels end in " @<blob>"
const ALLOWED = {
  'test-only-jwt-secret': 'JWT secret of the in-memory test server',
  'Correct-Horse-42': 'password of fake test users',
  'secret-pass': 'sign-in form value in a client test',
  'New-Password-1': 'password typed by a fake joining user',
  'nope-nope': 'wrong password in a sign-in test',
  'wrong-password': 'wrong password in a join test',
  secret123: 'plaintext password a model test checks is never stored',
  'test-secret': 'JWT secret passed to the config loader test',
  'test-key': 'AI key passed to the config loader test',
  '${PASSWORD}-wrong': 'template for a wrong password in a sign-in test',
};
const PLACEHOLDER = /^(?:<[^>]*>|replace-with[\w-]*|process\.env\.\w+|\$\{[^}]*\}|\*+|x+)$/i;

const redact = (s) => `${s.slice(0, 4)}… (${s.length} chars)`;
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

function scan(text, file, rules) {
  const found = [];
  for (const [name, re] of rules) {
    for (const m of text.matchAll(re)) {
      const value = m[1] || m[0];
      if (m[1] && PLACEHOLDER.test(value)) continue;
      if (Object.hasOwn(ALLOWED, value) && TEST_FILE.test(file.replace(/\\/g, '/'))) continue;
      const line = text.slice(0, m.index).split('\n').length;
      found.push(`${file}:${line}  ${name}: ${redact(value)}`);
    }
  }
  return found;
}

// Every blob reachable from any ref, with one path it was committed under.
function scanHistory() {
  const objects = execFileSync('git', ['rev-list', '--all', '--objects'], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ sha: l.slice(0, 40), file: l.slice(41) }));
  const types = execFileSync('git', ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    input: objects.map((o) => o.sha).join('\n'),
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  }).split('\n');
  const blobs = objects.filter((o, i) => types[i] && types[i].endsWith(' blob'));
  const found = [];
  for (const b of blobs) {
    const buf = execFileSync('git', ['cat-file', 'blob', b.sha], { maxBuffer: 1 << 28 });
    if (!isBinary(buf)) found.push(...scan(buf.toString('utf8'), `${b.file} @${b.sha.slice(0, 8)}`, RULES));
  }
  const commits = execFileSync('git', ['rev-list', '--all', '--count'], { encoding: 'utf8' }).trim();
  return { found, summary: `${commits} commits, ${blobs.length} file versions` };
}

function scanFolder(dir) {
  const found = [];
  let files = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (!/^\.env(?!\.example$)/.test(entry.name)) {
        const buf = fs.readFileSync(p);
        files++;
        if (!isBinary(buf)) found.push(...scan(buf.toString('utf8'), p, [...RULES, ...CLIENT_RULES]));
      }
    }
  };
  walk(dir);
  return { found, summary: `${files} files in ${dir}` };
}

// .env.example must hold placeholders only (RC-12).
function checkEnvExample() {
  const found = [];
  const lines = fs.readFileSync('.env.example', 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) return;
    const value = m[2].trim();
    const scaffold = value.replace(/<[^>]+>/g, ''); // what is left once every <placeholder> is removed
    const ok = value === '' || /^\d+$/.test(value) || /^replace-with[\w-]*$/.test(value) || (/<[^>]+>/.test(value) && /^(?:mongodb(?:\+srv)?:\/\/)?[:@/.]*$/.test(scaffold));
    if (!ok) found.push(`.env.example:${i + 1}  ${m[1]} is not a placeholder: ${redact(value)}`);
  });
  return found;
}

const dir = process.argv[2];
const { found, summary } = dir ? scanFolder(dir) : scanHistory();
if (!dir) found.push(...checkEnvExample());
console.log(`Scanned ${summary}${dir ? '' : ' and .env.example'}.`);
if (found.length) {
  console.log(`${found.length} possible secret(s):`);
  for (const f of found) console.log(`  ${f}`);
  process.exit(1);
}
console.log('No secrets found.');
