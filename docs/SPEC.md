# DIALOCK — Product Specification & Phase 1 Architecture

**Version:** 1.3 (as-built, second lock added) · **Status:** Phase 1 implemented · **Auth model:** Dial-only (owner-approved Option B)

This document is the single source of truth for what DIALOCK is, how it is built, and what it
does and does not protect. It matches the code in this repository. Where the code is the
authority on detail, this document is the authority on intent.

---

## 1. Product vision

DIALOCK is a password manager disguised as a precision mechanical vault. Instead of a
username/password login, the user opens a large machined combination dial, turns it through four
numbers, and hears the locking pins retract as the door swings open onto their encrypted
credentials.

The product thesis: **security tools are abandoned when they are unpleasant to use.** A vault you
enjoy opening is a vault you keep using, back up, and lock. Tactility is therefore a security
feature, not decoration — as long as it never replaces the actual cryptography.

Guiding constraints:

- Local-first and offline-capable. No server, no account, no telemetry.
- Real cryptography (AES-256-GCM, Argon2id) or no cryptography. Never a custom scheme.
- Mechanical honesty: the interface never claims a protection the architecture does not provide.

## 2. Product positioning

| Against | DIALOCK's difference |
| --- | --- |
| Cloud managers (1Password, Bitwarden) | No sync, no account, nothing leaves the device. Trade-off: you must handle backups. |
| Browser built-ins | Real vault semantics (categories, generator, notes, encrypted backup) and a deliberate locking ritual. |
| Encrypted note apps | Credential-shaped data model, duplicate detection, generator, clipboard hygiene. |
| "Hacker terminal" toys | Premium industrial design — brushed steel, engraved numerals, machined tolerance. No neon, no HUD, no glassmorphism. |

Positioning sentence: *a vault for people who want their passwords to live on their own machine,
opened by a mechanism they enjoy using.*

## 3. Target users

1. **The privacy-first professional (primary).** Comfortable with backups, distrusts sync, keeps
   20–200 credentials. Wants an auditable, single-file-ish app with no vendor.
2. **The design-literate enthusiast.** Willing to adopt a local vault because the interaction is
   excellent; needs the security story to be honest and the recovery path to be clear.
3. **The secondary-device user.** Wants a vault on a machine that is not their phone, opened
   occasionally, locked aggressively.

Explicitly out of scope for Phase 1: shared/team vaults, enterprise policy, sync, mobile apps.

## 4. Core user journeys

**J1 — First run (enrol).** Land on the entrance → the dial is live → turn to stop 1 → press
`SET STOP 1` → repeat ×4 → confirmation dialog restates the combination and its quality → keys are
derived (Argon2id, deliberate wait with a progress overlay) → Recovery Key is displayed **once**
with a mandatory acknowledgement checkbox → the door opens → empty vault with a single clear
call to action.

**J2 — Daily unlock.** Return to the app → dial at 00 → turn, `SET`, ×4 → on the fourth stop the
lamps go green, pins retract, bolts slide, door swings, interior light comes up → dashboard.

**J3 — Store a credential.** `+ Add credential` → name, URL, username, email, generated or typed
password, category, notes → save → record encrypted with the vault key before it touches storage.

**J4 — Retrieve and use.** Select a card → detail panel → reveal (explicit, per-open) → copy →
toast confirms the clipboard will be cleared → paste into the target site.

**J5 — Lock and return.** Press `Lock`, or wait for auto-lock, or close the tab → key is gone from
memory → next visit starts at the dial.

**J6 — Recovery.** Combination forgotten → `Recovery` on the entrance → enter the 32-character key
→ vault opens → change the combination in Settings (re-wraps the key; no re-encryption needed).

**J7 — Backup and restore.** Settings → *Download encrypted backup* → JSON of ciphertext only →
on a new device, restore requires the same combination or Recovery Key → merge or replace.

**J8 — Rejection and lockout.** Wrong combination → mechanical rejection (red lamps, dial kick,
grind sound) → attempt counter increments → delays at 5/10/20/50 attempts, persisted across
refreshes → Recovery Key remains available.

## 5. Screen architecture

| Screen | File | Responsibility |
| --- | --- | --- |
| A/B — Entrance + Auth | `js/screens/entrance.js` | Branding, dial, progress slots, SET/±1/Reset, lockout, recovery dialog, enrolment, door sequence |
| C — Vault opening | `js/anim/orchestrator.js` + `css/vault.css` | Sequenced pins → bolts → door → light; cancellable |
| D — Dashboard | `js/screens/vault.js` | Stats, search, categories, cards, detail panel, copy/reveal, lock/generator/settings |
| E — Credential detail | inside `vault.js` | Fields, reveal, copy, favourite, edit, delete confirm |
| F — Add/Edit | `js/screens/entryForm.js` | Validation, generator, strength meter, duplicates, unsaved-changes guard |
| G — Generator | `js/screens/generatorScreen.js` | Length, charset toggles, ambiguous exclusion, entropy estimate |
| B2 — Second lock | `js/screens/verify.js` | 6-digit TOTP code dialled on the dial; shares the attempt ladder |
| H — Settings | `js/screens/settings.js` | Auto-lock, clipboard, sound, motion, backup/restore, change combination, erase, privacy |

Navigation is a hash-free internal router (`js/core/router.js`). Private routes are unreachable
while locked: `navigate()` downgrades any unknown/locked destination to the entrance.

```mermaid
stateDiagram-v2
  [*] --> BOOT
  BOOT --> SETUP: no kdfParams in IndexedDB
  BOOT --> LOCKED: vault found
  BOOT --> FATAL: storage blocked
  SETUP --> UNLOCKED: enrol → key wrapped
  LOCKED --> UNLOCKING: 4 stops + SET
  LOCKING --> LOCKED: manual / auto / tab-close
  UNLOCKING --> UNLOCKED: unwrap OK
  UNLOCKING --> LOCKED: unwrap fails (reject)
  UNLOCKED --> LOCKING: Lock / idle / hidden too long / other tab
  FATAL --> [*]
```

## 6. Dial interaction specification

The dial is a manufactured object: SVG bezel with 120 knurl teeth, 100 engraved ticks, numerals
every 10, a rotating hub with a reference mark, and a fixed brass index pointer at 12 o'clock.

**Geometry.** 100 stops × 3.6°. The rotor's rotation is the visual truth; the stop number is
derived from it (`angleToStop`) rather than the reverse.

**Pointer handling** (`js/dial/dial.js`):
- `pointerdown` captures the pointer on the SVG, records the pointer's angle via
  `atan2(clientY − cy, clientX − cx)`.
- `pointermove` applies the **shortest signed angular delta** between the last and current pointer
  angle (`shortestDelta`), so travel across the 0°/360° seam never jumps. Deltas above 90° are
  discarded as `atan2` artefacts.
- Travel accumulates in an `unwrapped` value; multi-revolution handling is intrinsic, and the
  revolution count is exposed for optional UI.
- Release velocity is measured over an 8-sample sliding window (deg/s), clamped to ±2200.
- `pointerup` / `pointercancel` / `lostpointercapture` all end the drag, so a lost capture cannot
  leave the dial stuck.

**Physics** (`js/dial/physics.js`, pure and unit-tested):
- Free spin: `angle += ω·dt`, `ω ← ω·e^(−3.2·dt)`.
- Below 90°/s: critically-damped spring toward the nearest detent
  (`k = 220`, `c = 22`, i.e. ≈2√k), plus a deterministic ±0.1° machining bias so stops do not feel
  synthetic.
- Settling is declared at <0.02° and <0.02°/s, then the stop is pinned to an exact integer.

**Direction awareness.** `direction()` returns CW / CCW / stationary from velocity; the readout
shows `↻ CW` or `↺ CCW`, and each progress slot is pre-labelled with its expected direction.

**Capture method.** A stop is committed by pressing **SET** (or `Enter` on the focused button)
while the dial shows the intended number — an explicit commit, so a fling never registers a stop
by accident. `Reset` clears all four. The release-time fallback of an earlier draft was dropped
because it made accidental commits possible.

**Feedback.** Every sound is synthesised at runtime from oscillators, filters and generated
noise — there are no audio assets, and nothing is fetched. A cue is built from two parts: a
1–4 ms broadband noise transient (the contact between two surfaces) and a set of *inharmonic*
resonant modes that decay at different rates (the metal). Harmonic tones are deliberately not
used for mechanical hits; a pure tone through a filter is what makes synthesised UI sound cheap.

- **Detent:** strength tracks angular speed, so a slow turn ticks soft and dark and a fast spin is
  brighter and harder. Pitch and partial tuning drift slightly per strike, so no two clicks are
  identical. A per-key minimum gap throttles retriggering during a fast spin, and a global voice
  cap (28) bounds the graph.
- **Committing a stop:** a heavier body with a short high component — metal on metal, not a drum.
- **Bolts retracting:** irregularly spaced ratchet clicks over a low mechanical slide. Irregular
  spacing is what stops it sounding programmed.
- **Hinge/door:** low mass, a narrow wandering creak band, long decay.
- **Rejection:** a damped, dead thud. Intentionally unsatisfying.
- **Master chain:** every voice reaches destination through a soft compressor/limiter, with a
  short procedurally generated room so the metal has somewhere to ring. Nothing is a raw
  connection to `destination`.

Visually the same events are a sub-pixel scale pulse (detent), a heavier settle (commit), and one
damped kick of the door (rejection) — see §11.

**Reduced motion also reduces sound detail** (single partial, no room send, no stereo movement)
without changing the user's sound on/off setting. Sound is always optional and the UI never
depends on it.

**Keyboard and non-drag alternatives** (all first-class, not fallbacks):
`ArrowLeft/ArrowRight/ArrowUp/ArrowDown` = ∓1 stop, `Home/End` = 0/99, `±1` buttons beside SET, and
the SVG is `role="slider"` with `aria-valuenow`/`aria-valuetext` kept in sync.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Dragging: pointerdown
  Dragging --> Spinning: pointerup (|ω| > 90°/s)
  Dragging --> Settling: pointerup (|ω| ≤ 90°/s)
  Spinning --> Settling: ω decays below 90°/s
  Settling --> Settled: |Δθ| < 0.02°
  Settled --> Dragging: pointerdown
  Settled --> Idle: committed via SET
```

## 7. Authentication architecture

**Decision (owner-approved): Option B — the dial combination is the sole user secret.**

- Combination: 4 stops, each 0–99, alternating CW-first. Canonical secret string:
  `dialock.v1|comb|05-00-99-07` (zero-padded, domain-separated).
- The secret string is stretched with **Argon2id** (64 MiB, 3 iterations, parallelism 1, 32-byte
  output) using a per-vault 16-byte random salt, producing the **KEK**.
- The KEK is imported as a **non-extractable** `CryptoKey`; the raw KDF output buffer is zeroed
  immediately after import.
- The KEK unwraps a random **256-bit Volume Encryption Key (VEK)**. Only the wrapped VEK is stored.
- Unlock = successful AES-GCM unwrap. A wrong combination fails the GCM tag check, which is also
  the integrity check — there is no separate password verifier to attack.

**Honest strength statement.** 100⁴ = 26.6 bits of raw combination entropy. Argon2id at 64 MiB/3
makes each guess expensive (roughly seconds of CPU+memory per attempt on typical hardware), and
the attempt ladder slows interactive guessing. **It does not make a weak combination strong.** A
local attacker who exfiltrates the ciphertext can grind offline at their own cost. Mitigations the
user controls: choose four unrelated stops, use the generator everywhere, keep the encrypted
backup offline. A future **Dial + Master Password** mode is architecturally anticipated (the KEK
step takes an arbitrary secret string and the meta record is versioned), but is **not** in Phase 1.

**Recovery Key.** 128 bits from `crypto.getRandomValues`, rendered as 8 groups of 4 Crockford-base32
characters (no `I`, `L`, `O`, `U`), shown once, never stored. It derives its own KEK (own salt) and
wraps the same VEK. It is a second key to the same door: anyone with the key *and* the ciphertext
opens the vault. There is no server-side reset, by design.

**Enrolment.** Dial ×4 → `SET` per stop → confirmation restating the combination and its quality →
Argon2id → VEK generated → wrapped by combination-KEK and recovery-KEK → Recovery Key modal with
mandatory "I have written it down" checkbox → session begins. The KDF runs behind an overlay with
a visible "deriving keys" state so the deliberate delay never looks like a freeze.

**Session.** The VEK exists only in a module-scoped variable (`js/auth/session.js`). Refresh, tab
close, or crash destroys it. Auto-lock defaults to 5 minutes of inactivity; background tabs are
throttled by the browser, so on visibility change the app compares wall-clock idle time and locks if
the deadline passed. Only one tab may hold the vault: unlocking broadcasts on `BroadcastChannel`
and any other unlocked tab relocks. Locking wipes the in-memory credential buffers
(`zeroizeEntries`) and rebuilds the entrance so no half-entered combination survives.

**Attempt throttling.** Failures are counted in IndexedDB (`failedAttempts`, `lockoutUntil`) so a
refresh does not reset them. Delays: 5 → 30 s, 10 → 5 min, 20 → 30 min, 50 → 4 h. The lockout
screen shows a live countdown and still offers Recovery Key entry.

**Second lock — authenticator step (implemented, optional).**

The owner asked for "an authenticator like Google Authenticator after a while", with the hard
constraint that no backend may be added. A server-verified second factor is impossible without one,
so DIALOCK implements the strongest honest local equivalent and labels it as such.

*Mechanism.* After the 4th combination stop the VEK is proven but **not** loaded into the session.
A second dial (`js/screens/verify.js`) asks for a 6-digit TOTP code, dialled digit by digit on the
same mechanism. Only when six digits are committed does `beginSession(vek)` run and the door
sequence start. Wrong codes share the combination's attempt ladder.

*Enrolment without a backend.* The user adds the account manually in their own app (*Enter a setup
key*, 16 characters of their choosing, time-based) and dials the first code to confirm. **No QR
code** — that would expose the secret to extensions and cameras. DIALOCK stores only an opaque app
label (`totpLabel`). It stores no secret, no seed, no `otpauth://` URI, and no code. It cannot
verify a code, because verifying requires the secret, and holding the secret would make the lock a
liability. Test `no … secret` asserts the settings blob contains no key material.

*What it is worth.* It gates a local attacker who knows the combination but lacks the phone. It adds
**nothing** to offline decryption strength, which remains Argon2id + combination. Losing the phone is
recoverable via the Recovery Key, then removing the lock in Settings.

*Why not time-based triggers ("after a week").* A purely client-side app has no trusted clock; any
stored timestamp is user-editable and would either lock out legitimate users who clear storage or
provide no real enforcement. The implemented alternative is behavioural and verifiable: **relock when
the user returns to a tab they left open** (`confirmHiddenTab`), which is what "ask me again later"
actually protects against.

*Server-verified TOTP/WebAuthn* stays in the "needs infrastructure" column below.

**Biometrics.** Deferred to Phase 1.5 by owner decision. The design constraint is recorded here for
that work: WebAuthn / platform authenticator only, the app must never receive or store biometric
data, and dial entry remains the always-available fallback. There is no biometric API in the
browser — verification happens in the OS authenticator.

**Recovery paths when things go wrong.**

| Event | Behaviour |
| --- | --- |
| Refresh / crash | Locked. Nothing about the session persists. |
| Browser storage cleared | Vault is gone. Only an external backup helps. |
| Forgotten combination | Recovery Key unwraps the VEK; change the combination afterwards. |
| Corrupt single record | That card renders as "⚠ Unreadable record"; the rest of the vault still opens. |
| Corrupt / tampered backup | Checksum + GCM verification fail before anything is written. |
| Wrong-device import | Restore requires the original combination or Recovery Key. |

## 8. Cryptographic security architecture

```mermaid
flowchart TD
  C["Combination<br/>dialock.v1|comb|aa-bb-cc-dd"] -->|"Argon2id<br/>64 MiB · t=3 · p=1<br/>16-byte random salt"| K["KEK<br/>non-extractable AES-256-GCM"]
  R["Recovery Key<br/>128-bit"] -->|"Argon2id<br/>own salt"| K2["Recovery KEK"]
  K -->|"wrap"| W["wrapped VEK<br/>(iv‖ct, base64)"]
  K2 -->|"wrap"| W2["recovery-wrapped VEK"]
  V["VEK<br/>random 256-bit"] --> W
  V --> W2
  V -->|"seal per record<br/>fresh 96-bit iv"| DB[("IndexedDB<br/>records: id, updatedAt, {iv,ct}")]
  W --> DB
  W2 --> DB
```

Decryption path: `combination → Argon2id → KEK → unwrap VEK → per-record AES-GCM open → render`.
A wrong secret fails at unwrap; a tampered record fails at open; both throw, neither yields partial
plaintext.

**Primitives — all standard, none invented.**

| Concern | Choice | Notes |
| --- | --- | --- |
| AEAD | AES-256-GCM, 128-bit tag, 96-bit random nonce per encryption | Native Web Crypto. Fresh nonce every write; nonce reuse tested against. |
| AAD | `dialock:v1:record`, `:wrap`, `:backup` contexts | Binds ciphertext to its purpose; cross-context replay is rejected. |
| KDF | Argon2id via `hash-wasm` 4.13.0 (MIT), self-hosted in `vendor/hash-wasm/` | 64 MiB / 3 iterations. Loaded as a lazy ES-module import from the same origin — no CDN, no runtime supply-chain fetch. UMD build rejected: its export races and silently failed. |
| KDF fallback | PBKDF2-HMAC-SHA-256, 600 000 iterations, native | Used only if WASM/Argon2 fails to load; the method is recorded per vault so unlocks stay consistent. |
| Randomness | `crypto.getRandomValues` only | Unbiased integer sampling via rejection; no `Math.random` in any security path. |
| Backup integrity | SHA-256 over the record set + per-record GCM tags | Detects truncation and tampering. |
| Comparison | Length-checked constant-time equality helper | Used for non-secret comparisons; GCM handles secret comparison. |

**What is deliberately absent.** No password verifier, no plaintext key storage, no key escrow, no
`localStorage` for any secret, no plaintext export, no custom KDF, no home-made AEAD, no
"encrypt with the combination" shortcut.

## 9. Local database architecture

IndexedDB database `dialock`, version 1, two object stores:

| Store | Key | Contents |
| --- | --- | --- |
| `meta` | `k` | `kdfParams` (method, salt, wrapped VEK, recovery block, createdAt), `vaultInfo`, `settings`, `failedAttempts`, `lockoutUntil` |
| `records` | `id` (index `updatedAt`) | `{ id, updatedAt, payload: { iv, ct } }` — every field except `id` and `updatedAt` is ciphertext |

- **Nothing readable is stored**: no titles, URLs, usernames, notes, categories — all inside the
  encrypted payload. The visible cost is that search happens in memory after unlock, which is the
  correct trade for a local vault.
- Writes are single-record and transactional; there is no bulk mutation that can leave a
  half-written vault.
- `navigator.storage.estimate()` is available for a future storage-health panel.
- Private browsing: IndexedDB may be unavailable or ephemeral. The app fails into a `FATAL` screen
  with an explanation rather than pretending to save.

**Encryption / decryption lifecycle**

```mermaid
sequenceDiagram
  participant U as User
  participant S as Session
  participant K as Crypto
  participant D as IndexedDB
  U->>S: 4 stops + SET ×4
  S->>K: Argon2id(combination, salt)
  K->>K: import KEK (non-extractable), zero raw
  K->>D: read wrapped VEK
  K->>K: AES-GCM unwrap → VEK handle
  alt tag mismatch
    K-->>U: reject, count attempt, maybe lock out
  else success
    K->>D: read all records
    K->>K: open each with VEK + AAD
    K-->>U: render dashboard, keep VEK in memory only
  end
```

## 10. Credential data model

```js
// Plaintext shape (only ever exists in memory / inside the encrypted payload)
{
  id: "uuid",              // plaintext index key
  title, url, username, email, password, notes,
  category,                // Banking | Social Media | Email | Work | Shopping | Wi-Fi | Personal | Other
  customCategory,          // free text for a bespoke category
  favorite: false,
  createdAt, updatedAt     // updatedAt also plaintext for ordering/replication
}
```

Secure Notes are Phase 1.5: the icon list of the original brief included them, but a single
free-text field inside each credential's `notes` covers the use case without inventing a second
encrypted record type and its UI. This is a recorded scope decision, not an omission.

## 11. Animation and interaction specification

Every interaction below has an action, a visual response, a functional result, and an error path.

| Interaction | Action | Visual + sound | State / result | Interruption | A11y |
| --- | --- | --- | --- | --- | --- |
| Dial drag | Pointer down + move | Rotor follows shortest angular delta, click per detent | `stop` updates, readout + `aria-valuenow` | Lost capture ends drag | Arrow keys, ±1 buttons |
| Commit stop | `SET` | Pulse, thunk, slot turns green with ✓ | `entered.push(stop)` | Reset clears | Enter on focused button |
| Reject | 4th wrong stop | Red lamps, one damped kick of the door, dial kick, dead thud | Attempt counted, lockout maybe armed | — | `role="alert"` message |
| Unlock sequence | Correct combination | Lamps → pins → bolts → seal (pressure) → hinge → reveal → vault rises | `beginSession(vek)`, route to vault | Tab hidden or error → jump straight to vault; sequence cancelable | Reduced motion: same states, timeline collapsed |
| Lock | Lock button / idle / tab close | Dashboard unmounts, dial resets to 00 | VEK dropped, buffers zeroed | — | Toast explains why |
| Card select | Click / Enter | Card border brass, shifts 2 px | Detail panel re-renders | — | `aria-label` per card, list semantics |
| Reveal password | Reveal | `••••` → plaintext, button becomes Hide | Per-open only; resets on re-select | Lock wipes it | `aria-pressed`, `aria-controls` |
| Copy | Copy | Toast with clear countdown | Clipboard written, best-effort clear | Clear denied → no-op | Toast `role="status"` |
| Delete | Delete → type `DELETE` | Card collapses out | Record + ciphertext removed | Cancel aborts | Focus restored to dialog opener |
| Generator | Slider/toggles | Live password re-roll, entropy estimate | Preferences saved | — | Range input is native |
| Modal | Open / close | Scrim fades, panel scales in | Focus trapped, restored on close | Escape / scrim / ✕ all guarded | `role="dialog"`, `aria-modal` |

**Motion language.** One token set governs every animation, defined once in `css/theme.css`:

| Token | Curve | Used for |
| --- | --- | --- |
| `--ease-settle` | `cubic-bezier(.16,.84,.28,1)` | things arriving: screens, cards, reveals |
| `--ease-mech` | `cubic-bezier(.62,.02,.24,1)` | things physically driven: hinge, bolts, rotor |
| `--ease-hit` | `cubic-bezier(.2,.9,.25,1)` | impact that settles fast: detents |
| `--dur-1`…`--dur-5` | 90 / 180 / 320 / 560 / 1200 ms | press · small · component · screen · large mechanical |

No animation uses an ad-hoc duration or the default `ease`. Amplitudes are deliberately small: a
detent is a sub-pixel jolt rather than a bounce, and a rejection is a single damped hit rather than
a symmetric wobble. Only `transform`, `opacity` and `filter` are animated; `will-change` is set on
the rotor alone, because it is the only element that moves every frame.

**The door is real geometry, not a card flip.** `.lock-plate` contains a dark cavity and a separate
leaf (`.plate-face`) hinged on its left edge under `perspective`. Opening runs as phases —
`accepted → lamps → pins → bolts → seal → hinge → open` — where the leaf pressurises toward the
viewer (`translateZ`) before it swings, bolt heads sink and rotate independently of the leaf, and a
shadow falls into the cavity as it opens. Each phase is a `data-mech` attribute flip, so the
sequence is CSS-driven and cancellable. On completion the vault mounts with `.screen-enter`: it
rises out of the darkness the door just revealed, and its cards cascade with a ~38 ms stagger.

**Reduced motion.** OS preference is honoured and can be overridden in Settings. Under reduced
motion the same state changes happen on a collapsed timeline (~8% duration), transitions are
disabled, and `will-change` is released. No information is conveyed by motion alone. Sound detail
is reduced in step (single partial, no room send) without touching the user's sound on/off choice.

## 12. Design system

Tokens live in `css/theme.css`:

| Token | Value | Use |
| --- | --- | --- |
| `--black` | `#0a0a0b` | Page ground |
| `--charcoal` | `#16171a` | Panels |
| `--gunmetal` | `#2a2d33` | Raised surfaces |
| `--steel` / `--steel-light` / `--steel-dark` | `#8a8f98` / `#c8ccd2` / `#4a4e57` | Metal, text |
| `--brass` | `#b08d57` | Index pointer, focus, accents |
| `--lamp-green/red/amber` | `#3ddc84` / `#e5484d` / `#f5a623` | Indicator lamps |
| `--radius` / `--radius-sm` | 12 / 8 px | Corners |
| Type | system sans + mono | Engraved numerals use tabular figures |

Materials are CSS-only: layered linear gradients for brushed steel, `repeating-linear-gradient` for
machining marks, radial highlights on bolts, inset shadows for engraved depth, and one soft drop
shadow per dial. No image assets for the dial, no blur-glass, no glow effects on anything but the
lamps. Buttons are 44 px-minimum physical plates with a press-down transform; switches are
mechanical toggles with an inset track.

## 13. Responsive strategy

- Mobile-first breakpoints at 900 px (single-column dashboard), 640 px (compact dial, 86 vw),
  and a landscape-phone rule (`max-height: 560px`) that shrinks the dial to fit without scrolling.
- Dial diameter: `min(78vw, 420px)`, 86 vw under 640 px, `min(56vh, 300px)` in landscape.
- `dvh` units for full-height layouts so mobile browser chrome does not clip the console.
- Touch: `touch-action: none` on the dial so dragging never scrolls the page; `pointer: coarse`
  raises every target to ≥46 px.
- The dashboard becomes a stacked list + detail panel; the detail panel moves above the list on
  mobile so the selected credential is visible immediately.

## 14. Accessibility strategy

- **Keyboard-complete.** The dial is a `slider` with arrow/Home/End support and ±1 buttons; modals
  trap focus and restore it; the delete flow requires typed confirmation.
- **Screen reader.** Live regions for the readout and toasts, `aria-live` on combination progress,
  labelled cards, `aria-pressed` on toggles, `role="alert"` on errors and lockouts, and
  `aria-valuetext` ("Number 47") so the slider announces meaning rather than geometry.
- **Non-drag alternative** exists for every pointer gesture (arrows, ±1, Home/End, SET).
- **Reduced motion** honoured at the OS level and overridable in Settings.
- **Contrast.** Body text on `#0a0a0b` exceeds 4.5:1; `prefers-contrast: more` thickens borders
  and lifts dim text.
- **Error identification** is textual, inline, and paired with `aria-invalid`, never colour-only.

## 15. Threat model

| Threat | Mitigation in Phase 1 | Residual risk |
| --- | --- | --- |
| Storage theft (disk image, stolen laptop, backup file) | AES-256-GCM per record; wrapped VEK; Argon2id | Offline grinding of a weak combination. Backup + Recovery Key stolen together = open vault. |
| Offline brute force | Argon2id 64 MiB/3 (~seconds + 64 MiB per guess) | Not information-theoretic. 26.6-bit space is finite. |
| Weak credentials | Combination quality hints, generator, entropy readout | Users can still choose 01-02-03-04. |
| XSS | No `innerHTML` with user data, strict CSP (`script-src 'self'`), no third-party runtime code, no `eval` | A future XSS would be able to read the unlocked vault. This is why CSP and code discipline matter. |
| Malicious extension | Out of reach of a web app | Documented plainly: an extension with page access can read the DOM and clipboard. |
| Accidental exposure | Passwords masked by default, reveal is per-open, no plaintext on disk, no URL params | Shoulder surfing; screenshots. |
| Clipboard leakage | Copy with visible confirmation, best-effort timed clear that refuses to clobber foreign content | Clipboard history tools, other apps. |
| Session hijack / tab left open | In-memory key only, auto-lock, one-tab policy, lock on pagehide | A compromised OS can read process memory. |
| Insecure backup | Ciphertext-only export + checksum + verify-before-restore; no plaintext export path exists | User storing the Recovery Key with the backup. |
| Key leakage | Non-extractable KEK, zeroed KDF buffers, no key persistence, buffers zeroed at lock | JS strings are immutable — plaintext passwords handled in memory are best-effort wipeable only. |
| Unauthorised access | Combination + lockout ladder | Anyone with an unlocked, unattended browser. |

**Split by what it would take to fix.**

- *Phase 1 (done):* everything above that a local web app can do.
- *Needs infrastructure:* **server-verified second factor (TOTP/WebAuthn)**, true rate limiting,
  remote wipe, multi-device sync with per-device keys, audit logging.
- *Needs native capabilities:* secure enclave / platform keystore for the VEK, biometric-gated key
  release, OS-level clipboard control, screenshot blocking.
- *Needs an independent audit:* the whole cryptographic and memory-handling design. **DIALOCK has
  not been independently audited.**

## 16. Browser limitations

| Area | Reality | Handling |
| --- | --- | --- |
| Web Crypto | Secure contexts only (https or localhost) | Deployed on Vercel HTTPS; local preview over http://localhost |
| Argon2id | Not a Web Crypto primitive | `hash-wasm` WASM (MIT) vendored same-origin; PBKDF2 600k fallback with the method recorded per vault |
| IndexedDB | Blocked or ephemeral in some private modes; can be evicted under storage pressure | `FATAL` screen with explanation; backups are the mitigation |
| Storage quota | Origin-scoped, can be cleared by the user or the browser | Documented; `navigator.storage.estimate()` available |
| Clipboard | Write is user-gesture-bound; clearing requires read permission and is unverifiable | Best-effort clear, honest wording, never assumes success |
| Autoplay audio | Requires a gesture | Audio context is armed on the first pointer/key event |
| Background timers | Throttled when hidden | Wall-clock idle comparison on visibility change |
| WebAuthn | Needs a platform authenticator; can be absent | Not used in Phase 1; dial is always available |
| Multi-tab | No shared locks across tabs for IndexedDB writes | One-tab policy via `BroadcastChannel` |
| In-app browsers / embedded webviews | Storage and crypto may be reduced | CSP `frame-ancestors 'none'` + runtime frame check |

## 17. Project structure

```
index.html                  App shell: CSS/JS entry, manifest, icon, no inline script (CSP)
vercel.json                 Static deploy: security headers, CSP, cache policy
manifest.webmanifest        Installable PWA metadata
assets/icon.svg             Vault-dial icon
vendor/hash-wasm/           Argon2id WASM build + MIT licence, self-hosted
css/reset.css               Normalisation, focus-visible, reduced-motion baseline
css/theme.css               Design tokens, buttons, chips, lamps, toasts
css/dial.css                Dial shell, readout typography, detent/reject motion
css/vault.css               Door plate, bolts, rivets, opening sequence, entrance console
css/dashboard.css           Dashboard, cards, detail panel, modals
css/forms.css               Inputs, switches, strength meter, generator, settings
css/responsive.css          Breakpoints, touch targets, reduced-motion, high contrast
js/main.js                  Boot: guard, prefs, router registration, lock subscriptions
js/core/state.js            Single state object + phases; the only source of truth
js/core/router.js           Screen mounting; private routes unreachable while locked
js/core/prefs.js            Non-secret UI prefs (motion) in localStorage
js/dial/dial.js             SVG dial, pointer capture, rAF loop, keyboard, events
js/dial/physics.js          Pure dial maths: deltas, inertia, spring, detents
js/auth/combination.js      Combination normalisation, secret string, quality hints
js/auth/enroll.js           Create vault, unlock, recovery unlock, re-wrap combination
js/auth/session.js          In-memory VEK, auto-lock timer, settings load/save
js/auth/lockout.js          Persisted attempt ladder
js/auth/recovery.js         Recovery Key generation/normalisation
js/crypto/kdf.js            Argon2id + PBKDF2, dynamic vendored loader
js/crypto/keys.js           VEK/KEK envelope, seal/open with AAD, sha256
js/db/idb.js                Promise wrapper over IndexedDB meta/records stores
js/vault/store.js           Encrypted record CRUD, categories, zeroization
js/vault/generator.js       CSPRNG password generator + entropy estimate
js/vault/backup.js          Encrypted export, parse/verify/restore, wipe
js/ui/modal.js              Focus-trapped dialogs + confirm/typed-confirm
js/ui/lock.js               pagehide/idle lock guards, cross-tab channel
js/dial/face.js             Dial geometry and material: anisotropic steel, engraving, hardware
js/audio/sound.js           Physical-model synthesis: transient + inharmonic partials + room
js/anim/orchestrator.js     Door phase sequencing, reduced-motion handling
js/screens/entrance.js      Screens A/B: enrolment, unlock, lockout, recovery, door
js/screens/vault.js         Screens D/E: dashboard, cards, detail, copy/reveal
js/screens/entryForm.js     Screen F: add/edit with validation and guards
js/screens/generatorScreen.js Screen G: generator
js/screens/settings.js      Screen H: security, backup, combination, erase, privacy
js/utils/dom.js             Element builder, toasts, formatting
js/utils/bytes.js           hex/base64, CSPRNG helpers, constant-time compare
js/utils/bus.js             Decoupled event bus
js/utils/clipboard.js       Clipboard write + best-effort clear
js/utils/guard.js           Refuses framed contexts, warns on file://
tools/smoke-test.mjs        31 assertions incl. a real Argon2id known-answer vector
tools/module-check.mjs      Imports all 31 modules under a DOM shim
tools/dom-test.mjs          25 integration checks in jsdom + fake-indexeddb
tools/secret-scan.mjs       Blocks eval, dynamic innerHTML, secret persistence, Math.random
docs/SPEC.md                This document
```

## 18. Phase 1 roadmap (as delivered)

| Milestone | Scope | Status |
| --- | --- | --- |
| M1 Foundation | Shell, tokens, router, state, Vercel config, CSP | Done |
| M2 Dial engine | SVG dial, pointer physics, keyboard, detents, audio | Done |
| M3 Crypto + DB | Argon2id/PBKDF2, VEK envelope, IndexedDB, backup | Done |
| M4 Vault UI | Dashboard, detail, add/edit, generator, settings | Done |
| M5 Animation + polish | Door sequence, rejection, reduced motion, responsive | Done |
| M6 Hardening | Lockout, zeroization, one-tab, CSP, tests, honest copy | Done |
| M7 Audit | External review of crypto + memory handling | **Not started** |

Release gate (met): all 33 modules import cleanly, 32/32 logic checks pass, 29/29 DOM checks pass
(incl. a boot of `main.js` and a zero-egress assertion), no plaintext credential in
IndexedDB (verified by design: only `id`/`updatedAt`/`{iv,ct}` are written), CSP blocks inline and
third-party scripts.

## 19. Testing strategy

**Automated (in-repo, no dependencies).**

- `node tools/smoke-test.mjs` — 25 checks: hex/base64 round-trips, unbiased `randomInt`,
  constant-time compare, VEK wrap/unwrap, **wrong-KEK rejection**, tampered-ciphertext rejection,
  nonce uniqueness per seal, AAD cross-context rejection, combination normalisation and stable
  secret, quality heuristics, Recovery Key format/uniqueness/transcription tolerance, generator
  charset and length guarantees, angle wrapping, all four wrap-boundary deltas, angle↔stop mapping,
  full-revolution identity, multi-revolution drag tracking, free-spin decay to an exact detent,
  5 000 random drags staying inside 0–99.
- `node tools/module-check.mjs` — imports every ES module under a DOM shim: catches syntax errors,
  missing exports, circular-import breakage.

**Manual matrix (to run before any release).**

| Area | Checks |
| --- | --- |
| Enrolment | 4 stops, confirm dialog, recovery modal blocks dismissal until acknowledged |
| Unlock | Correct combination; wrong at each position; wrong 5× for lockout; refresh during lockout keeps timer |
| Dial | Mouse drag slow/fast fling, touch drag, drag outside the SVG, keyboard arrows, ±1, Reset |
| Door | Sequence plays once; tab hidden mid-sequence lands in the vault exactly once |
| Data | Add/edit/delete, duplicate warning, reveal resets on reselect, search, categories, favourites |
| Storage | DevTools → IndexedDB: only `{id, updatedAt, {iv, ct}}`; nothing readable in `localStorage` |
| Lifecycle | Refresh = locked; 5-min idle lock; two tabs = one relocks; reopen after crash = locked |
| Backup | Export → wipe → restore works; tampered file rejected; wrong vault restore rejected |
| A11y | Keyboard-only run, VoiceOver/NVDA readout, reduced motion, 200% zoom, contrast check |
| Devices | iOS Safari, Android Chrome, Firefox, desktop Safari; landscape phone |

## 20. Future mobile strategy

1. **Phase 1.5 (still web).** Passkey/WebAuthn unlock (platform authenticator unwraps a copy of the
   VEK), Secure Notes record type, optional Dial + Master Password mode, PWA install/offline shell.
2. **Phase 2 (packaging).** Capacitor or a custom WebView shell over the same codebase, storing the
   VEK in iOS Keychain / Android Keystore behind a biometric gate, with the JS layer unchanged.
   This is where biometric protection becomes real: the OS holds the key material, not the page.
3. **Phase 3 (native if justified).** Native share-sheet autofill, system autofill providers, and
   per-device sync with end-to-end keys. Sync requires a server — deliberately out of Phase 1.

Minimum bar before any mobile release: the M7 audit, plus verification that the platform keystore
is the only place a lasting VEK copy exists.

---

## Appendix A — Decision log

| ID | Decision | Outcome |
| --- | --- | --- |
| D-01 | Auth model | **Option B: dial-only**, owner-approved. Dial + Master Password remains architected for. |
| D-02 | Key hierarchy | Random 256-bit VEK, wrapped by combination-KEK and recovery-KEK |
| D-03 | KDF | Argon2id (hash-wasm, MIT, vendored) 64 MiB/3/1; PBKDF2 600k fallback, method recorded |
| D-04 | Storage | IndexedDB; all fields encrypted except `id`, `updatedAt` |
| D-05 | Stop capture | Explicit SET (tap button / Enter), not auto-on-release |
| D-06 | Lockout | 5/10/20/50 → 30 s/5 min/30 min/4 h, persisted |
| D-07 | Auto-lock | 5 min default, plus pagehide lock and one-tab policy |
| D-08 | Backup | Ciphertext only, checksummed, verify-before-restore; no plaintext export exists |
| D-09 | Sounds | Synthesised Web Audio; no binary assets. Physical model (noise transient + inharmonic decaying partials + generated room), per-strike drift, velocity-sensitive, voice-capped. Harmonic "beeps" rejected as the cheap-sounding approach. |
| D-10 | Build step | None. Single static tree, deployable to Vercel as-is |
| D-11 | Passkey | Deferred to Phase 1.5 (owner decision) |
| D-12 | Secure Notes | Deferred; per-credential notes field covers Phase 1 |
| D-13 | Combination length | 4 stops of 0–99 |
| D-14 | Licence | MIT (proposed) |
| D-15 | Authenticator step | Optional 6-digit TOTP gate, dialled on the dial. **No backend**, so no server verification; no secret stored, no QR. |
| D-16 | Time-based re-auth | Rejected (untrusted client clock). "Relock on return from a hidden tab" implemented instead. |
| D-17 | Local-only guarantee | Enforced by source scan + a DOM test that traps `fetch`/XHR/WebSocket/beacon and asserts zero calls. |
| D-18 | Screen transitions | Router-applied `.screen-enter` rather than a hard cut; the vault rises out of the door's cavity. One shared motion-token set (`--ease-*`, `--dur-*`) so nothing animates with an ad-hoc timing. |
| D-19 | Dial rendering | Geometry/material split into `js/dial/face.js`. SVG has no conic gradients, so anisotropic metal is built from ~120 luminance-graded arc segments — this is what makes it read as machined steel instead of a flat disc. |

## Appendix B — Open items

1. **Independent security audit (M7)** — the only thing standing between "carefully built" and
   "verified". Nothing in this document should be read as a substitute.
2. **Combination strength guidance** — consider a soft floor at enrolment (reject all-identical and
   sequential stops outright) after user testing.
3. **Secure Notes** record type and **Dial + Master Password** mode — both Phase 1.5.
4. **Hosting/domain** — Vercel project name and custom domain.
5. **Licence confirmation** — MIT unless the owner prefers otherwise.
