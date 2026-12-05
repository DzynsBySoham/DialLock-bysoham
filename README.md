# DIALOCK

**A premium mechanical vault password manager.** Turn a machined combination dial, feel the pins
retract, and open a vault that never leaves your device.

Vanilla **HTML5 + CSS3 + JavaScript**. No framework, no build step, no backend, no telemetry.
AES-256-GCM encryption via Web Crypto, Argon2id key derivation, IndexedDB storage.

<img src="docs/media/dial.png" width="300" alt="The combination dial: brushed steel bezel, engraved numerals, brass indicator">

---

## Deploy on Vercel

This repository is a **static site**. Nothing is compiled.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/DzynsBySoham/DialLock-bysoham)

### Option A — Dashboard (recommended)

1. Push this repo to GitHub.
2. Vercel → **Add New → Project → Import** the repository.
3. Settings:
   - **Framework Preset:** `Other`
   - **Build Command:** *(leave empty)*
   - **Output Directory:** *(leave empty — the repo root is the output)*
   - **Install Command:** *(leave empty)*
4. **Deploy.**

`vercel.json` is committed and supplies the security headers, so no extra configuration is needed:

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'` | Blocks third-party and **all inline scripts**; `wasm-unsafe-eval` is required for the Argon2id WebAssembly build; inline *styles* are permitted for the critical first-paint block and per-element metering |
| `X-Frame-Options` | `DENY` | A vault must never be framed (clickjacking) |
| `X-Content-Type-Options` | `nosniff` | No MIME sniffing |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | No vault URLs leak in referrers |
| `Permissions-Policy` | camera/mic/geolocation off | DIALOCK needs none of them |
| `Cache-Control` | `no-store` on HTML, immutable on `/js`, `/css`, `/vendor` | Never cache the shell; hashed-free assets are fine to cache |

### Option B — CLI

```bash
npm i -g vercel
vercel          # preview deployment
vercel --prod   # production
```

### Option C — any static host

Upload the repository root as-is (Netlify, Cloudflare Pages, GitHub Pages, S3, nginx). The only
requirement is HTTPS: Web Crypto (`crypto.subtle`) is unavailable on insecure origins, so
`http://` deployments other than `localhost` will not work.

### Local development

```bash
npm install     # dev dependencies for the test suite only
npm run dev     # http://localhost:8000
```

The app itself has **zero runtime dependencies** — `npm install` is only for tests.

---

## Using DIALOCK

1. **Forge the vault.** Turn the dial to a number, press **SET**. Repeat for four stops. Confirm.
   Argon2id then derives your key (deliberately slow).
2. **Store the Recovery Key.** It is shown **once**. Write it down, keep it offline.
3. **Use the vault.** Add credentials, generate passwords, copy with a 30-second clipboard clear.
4. **Lock.** Press **Lock**, wait for auto-lock (5 min default), or close the tab. Refresh always
   returns locked.

| Control | Action |
| --- | --- |
| Drag the dial | Rotate; it snaps to detents with inertia |
| Dial a 6-digit code | If you enabled the authenticator step, after the 4th combination stop |
| Wheel | One stop per notch |
| `←` `→` `↑` `↓` | ∓1 stop (keyboard alternative — no dragging required) |
| `Home` / `End` | Jump to 00 / 99 |
| **SET** | Commit the current number |

---

## Your data never leaves the device

This is enforced, not promised:

- **No `fetch`, no `XMLHttpRequest`, no WebSocket, no beacon** anywhere in `js/` (a source scan fails the build if one appears).
- **A test traps every egress channel** and runs a full lifecycle — unlock, save, load, encrypted backup — then asserts that *zero* connections were attempted.
- Storage is IndexedDB on your origin, encrypted before write. Another test asserts no credential-shaped string appears in IndexedDB or `localStorage`.
- The only network request the app ever makes is loading its own files from its own origin.

Clearing site data deletes the vault. Nothing on any server can restore it — that is the trade for having no server to breach.

## Optional: authenticator step (second lock)

Settings → **Second lock (authenticator app)** adds a gate between you and the dial: after you turn
your combination, DIALOCK asks for the 6-digit code from Google Authenticator, Aegis, Raivo,
1Password or any TOTP app. You dial the code on the same dial — no PIN box.

**How enrolment works without a backend.** Add the account in your app manually (*Enter a setup
key*, 16 characters you choose, time-based). DIALOCK then asks you to dial the first code to confirm
the app is working. A QR code is deliberately not used: it would put the secret on screen where any
extension or camera can read it.

**Be honest about what this is.** There is no server, so nothing can verify a code against a stored
secret — and DIALOCK never stores your secret key or any code. The gate therefore:

- **does** slow down someone who knows your combination but cannot reach your phone;
- **does not** add strength to the offline encryption (that is Argon2id + your combination);
- is **recoverable**: your Recovery Key still opens the vault, then remove the second lock in Settings;
- only becomes a *server-verified* second factor with a backend. That is deliberately out of scope.

You can also turn on **"Relock when I return to a tab I left open"** — the honest local version of
"ask me again after a while", since a purely client-side app cannot trust its own clock to enforce
"after a week" without also locking you out whenever you clear your browser.

## Sound and motion

Both are built from nothing — no audio files, no animation library, no webfont.

**Sound** is synthesised as a physical model: every cue is a 1–4 ms noise transient (two surfaces
meeting) plus a set of inharmonic partials that decay at different rates (the metal). Detent
strength follows how fast you turn the dial, pitch drifts a little per strike, a fast spin is
throttled so it never machine-guns, and the whole graph runs through a limiter and a small
generated room. Toggle it in Settings; nothing in the app depends on it.

**Motion** uses one token set (`--ease-settle`, `--ease-mech`, `--ease-hit`, `--dur-1…5`) so no
element animates with an improvised timing. The door is real geometry: a leaf hinged on its left
edge over a dark cavity, pressurising toward you, then swinging — bolts sink and rotate on their
own, a shadow falls into the cavity, and the vault rises out of the darkness it reveals. Under
`prefers-reduced-motion` the same states occur on a collapsed timeline and sound detail drops,
without changing your sound on/off choice.

## Security model — read this

**What DIALOCK protects.** Vault data at rest is AES-256-GCM ciphertext. The key is derived from
your combination with Argon2id (64 MiB, 3 iterations) and only ever exists in memory while the
vault is open. Nothing is transmitted anywhere. The app refuses to run inside a frame, and its CSP
blocks inline and third-party scripts.

**What it does not protect.** These are deliberate, documented limits, not bugs:

- A **four-number combination is about 26.6 bits**. Argon2id makes each guess expensive and the
  attempt ladder slows interactive guessing, but neither makes a weak combination strong. Choose
  four unrelated stops.
- A compromised OS, keylogger, or **malicious browser extension** can read what is on screen and in
  the clipboard. No web page can defend against that.
- **Clipboard clearing is best-effort** and requires clipboard read permission.
- **No plaintext export exists.** If you lose both the combination and the Recovery Key, the data
  is unrecoverable. That is the design.
- **Clearing browser storage erases the vault.** Keep the encrypted backup file.
- DIALOCK **has not been independently audited**.

Full threat model: [`docs/SPEC.md` §15](docs/SPEC.md).

### Cryptographic primitives

| Purpose | Primitive | Source |
| --- | --- | --- |
| Authenticated encryption | AES-256-GCM, 128-bit tag, fresh 96-bit nonce per write, AAD-bound contexts | Native Web Crypto |
| Key derivation | Argon2id (m=64 MiB, t=3, p=1) | `hash-wasm` 4.13.0, MIT, vendored in `vendor/hash-wasm/` |
| KDF fallback | PBKDF2-HMAC-SHA-256, 600 000 iterations (recorded per vault) | Native Web Crypto |
| Randomness | `crypto.getRandomValues` only | Native |
| Recovery Key | 128-bit, Crockford base32, 8×4 characters | Generated locally |

No custom cryptography. No `Math.random()` in any security path (enforced by `tools/secret-scan.mjs`).

---

## Project structure

```
index.html          App shell (no inline script — CSP-compliant)
vercel.json         Static deployment + security headers
js/
  main.js           Boot, router registration, lock subscriptions
  core/             state, router, non-secret prefs
  dial/             dial.js (pointer/rAF/keyboard), face.js (geometry/material), physics.js
  auth/             combination, enrol, session, lockout, recovery
  crypto/           kdf.js (Argon2id/PBKDF2), keys.js (VEK envelope, seal/open)
  db/               idb.js — IndexedDB wrapper (meta + encrypted records)
  vault/            store, generator, backup (encrypted export/restore)
  screens/          entrance, vault, entryForm, generatorScreen, settings
  ui/               modal (focus trap), lock guards
  anim/             door sequence, reduced motion
  audio/            synthesised mechanical sounds (Web Audio, no assets)
  utils/            dom, bytes, bus, clipboard, guard
css/                reset, theme, dial, vault, dashboard, forms, responsive
vendor/hash-wasm/   Argon2id WASM + licence
tools/              test suites + secret scanner
docs/SPEC.md        Full product specification and architecture
```

---

## Tests

```bash
npm test
```

| Suite | What it proves |
| --- | --- |
| `tools/secret-scan.mjs` | No `eval`, no dynamic `innerHTML`, no secrets in `localStorage`, no `Math.random` in security paths |
| `tools/smoke-test.mjs` | 31 checks: real Argon2id known-answer vector, deterministic + salt-sensitive derivation, PBKDF2 fallback, AES-GCM wrap/unwrap, wrong-key rejection, tamper rejection, nonce uniqueness, AAD separation, dial physics, generator, typed-password estimator |
| `tools/module-check.mjs` | Every ES module imports cleanly (catches syntax errors, missing exports, cycles). Import-graph only — it does not claim to verify boot; that is the DOM suite's job |
| `tools/dom-test.mjs` | 38 integration checks in a real DOM: enrolment → encryption → lock/zeroize → wrong/correct/recovery unlock → combination change → backup/restore after a wipe → form validation → settings, plus a full `main.js` boot. Also asserts the sound engine builds a layered graph with a limiter and voice cap, the door runs its phases in order and is cancellable, the dial renders real machined geometry, a wrong combination throws nothing, and **any uncaught error inside the page fails the run** |

---

## Browser support

Chrome / Edge 111+, Firefox 113+, Safari 16.4+ (Web Crypto + IndexedDB + ES modules). Requires a
secure context (HTTPS or `localhost`). Private-browsing modes that block IndexedDB show an
explanatory screen instead of pretending to save.

## Licence

MIT. `hash-wasm` is MIT — see `vendor/hash-wasm/LICENSE`.
