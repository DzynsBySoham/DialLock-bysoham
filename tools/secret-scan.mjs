// Guard: no plaintext credential storage, no forbidden APIs in shipped code.
// Run: node tools/secret-scan.mjs
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SHIPPED = ['js', 'css', 'index.html', 'vercel.json', 'manifest.webmanifest'];

// Non-security randomness (sound synthesis, machining jitter) is fine and is
// declared here explicitly so the compiler of this rule cannot drift.
const ALLOW_RANDOM = new Set(['js/audio/sound.js', 'js/dial/physics.js']);

const RULES = [
  { name: 'localStorage holding anything but UI prefs',
    re: /localStorage\.setItem\(\s*[`'"](?!dialock\.)/,
    hint: 'only non-secret UI prefs may use localStorage (prefix dialock.)' },
  { name: 'eval / new Function', re: /\beval\s*\(|new Function\s*\(/,
    hint: 'CSP forbids it and it is an XSS amplifier' },
  { name: 'innerHTML from a dynamic expression',
    re: /\.innerHTML\s*=\s*(?!`|\s*['"])[A-Za-z_$]/,
    hint: 'user data must never be parsed as HTML' },
  { name: 'persisting the combination secret',
    re: /(metaSet|localStorage\.setItem|recordsPut)[^\n]*dialock\.v1\|comb/,
    hint: 'the combination secret string must never be persisted' },
  { name: 'hardcoded remote script', re: /src\s*=\s*['"]https?:\/\//,
    hint: 'CSP blocks third-party scripts; vendor them' },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = [];
for (const target of SHIPPED) {
  const full = join(root, target);
  try {
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  } catch { /* not present */ }
}

let findings = 0;
for (const file of files) {
  if (!/\.(js|css|html|json|webmanifest)$/.test(file)) continue;
  const rel = relative(root, file).split('\\').join('/');
  if (rel.startsWith('vendor/')) continue;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments may discuss the rules
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        findings++;
        console.log(`✗ ${rel}:${i + 1} — ${rule.name}\n    ${line.trim().slice(0, 120)}\n    ${rule.hint}`);
      }
    }
  });
  // Security randomness: any Math.random() outside the allow-list is a finding.
  if (!ALLOW_RANDOM.has(rel)) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/Math\.random\(\)/.test(line) && !/allow-random/.test(line)) {
        findings++;
        console.log(`✗ ${rel}:${i + 1} — Math.random() outside an allow-listed module\n    ${line.trim().slice(0, 120)}\n    security randomness must use crypto.getRandomValues`);
      }
    });
  }
}

if (findings) { console.log(`\n${findings} finding(s)`); process.exit(1); }
console.log(`✓ ${files.length} shipped files scanned, no violations`);
