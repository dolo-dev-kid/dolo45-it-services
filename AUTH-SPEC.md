# Legendary Legacy — Auth Spec (All Apps)

Shared sign-in + email verification design for every Wesley Robinson /
Legendary Legacy app. Same pattern everywhere so users get one familiar
flow and Christy/Destiny can support it the same way in every repo.

**Applies to:** Tap In (`tap-in`), Legendary Legacy Merch
(`dolo45-merch`), 412 Shape Ups (`412-shape-ups`), Dolo45 IT Services
(`dolo45-it-services`), Dolo45 Smoke Kit Store
(`dolo45-smoke-kit-store`), and future apps (City Chaos, Goin Global,
agent services) unless an app documents an exception here.

**Status:** spec / build target. Each app implements it in its own
codebase against its own MongoDB database (see §6). No secrets in any
repo — env var names only (§8).

---

## 1. Principles

1. **Email + password is the baseline** in every app. Social login
   (Google) is an optional add-on later, never a replacement that
   locks out email users.
2. **Email must be verified** before an account can do anything that
   spends money, books, posts, messages, or accesses member content.
   Unverified accounts can sign in only to a "verify your email"
   screen with a resend button.
3. **Verification mail is sent from `robinsonwesley206@gmail.com`**
   (display name "Legendary Legacy") via Gmail SMTP with an app
   password on that account, or Resend on a verified domain when
   volume outgrows Gmail (§7). It is NOT sent from
   `legendarylegacy465@gmail.com`: replies go to
   `legendarylegacy465@gmail.com` (reply-to), and mail arriving in
   the robinsonwesley206 inbox is forwarded to
   `legendarylegacy465@gmail.com` (§7). Never with credentials in
   code.
4. **One user record per app.** Apps do not share a users collection
   or a database; each app has its own Mongo database/cluster, so a
   leak or outage in one app does not take down the others. Same
   email can register in every app independently.
5. **Passwords are never stored or emailed in plain text.** bcrypt
   (cost ≥ 12) or argon2id hash only. Verification/reset tokens are
   stored hashed (§5).
6. **Manual-confirm money rule still applies.** Auth proves who a
   customer is; it does not authorize auto-charging or auto-ordering.
   Christy/Wesley confirm payment before any provider order, per
   `ORDERS.md` / `PAYMENTS.md`.

## 2. User flows

### 2.1 Sign up
1. Form: name, email, password (≥ 8 chars; show strength hint, no
   composition rules beyond length), confirm password.
   Smoke Kit Store additionally requires a 21+ attestation checkbox
   stored on the user record (`ageVerified21: true`, timestamp).
2. Server normalizes email (trim + lowercase), validates format,
   checks uniqueness in this app's `users` collection.
   - If email exists and is verified → "Account already exists,
     sign in" (do not create a duplicate).
   - If email exists and is unverified → re-send verification mail
     and say so (do not reveal password state).
3. Create user with `emailVerified: false`, generate verification
   token (§5), send verification email (§7).
4. Response is always generic: "Check your email to verify your
   account." (No account-enumeration leaks.)

### 2.2 Verify email
1. Email contains a link: `GET {APP_URL}/verify-email?token=<token>`
   and, for apps with a mobile/webview shell, a 6-digit code as a
   fallback the user can type in (`POST /api/auth/verify-code`).
2. Server hashes the presented token/code, looks it up, checks
   expiry and single-use (§5), sets `emailVerified: true`,
   `emailVerifiedAt`, clears token fields.
3. Success → redirect to sign-in (or auto sign-in + welcome screen).
   Expired/used/invalid → friendly error + "Resend verification
   email" button. Never a raw stack trace or 500 page.

### 2.3 Sign in
1. `POST /api/auth/login` { email, password }.
2. Wrong email or password → one generic error: "Email or password
   is incorrect." Rate-limited (§9).
3. Correct password but unverified → 403 with
   `code: "EMAIL_NOT_VERIFIED"`; UI shows verify screen + resend.
4. Success → session (§4). Record `lastLoginAt`.

### 2.4 Resend verification
- `POST /api/auth/resend-verification` { email }. Always returns
  the same generic success message whether or not the account
  exists / is already verified.
- Cooldown: max 1 send per 60 seconds per account, max 5 per day
  per account, max 10 per day per IP. New token invalidates the old
  one.

### 2.5 Forgot / reset password
- `POST /api/auth/forgot-password` { email } → generic response;
  if account exists, send reset email from Legendary Legacy with a
  reset token (same hashing rules, 1-hour expiry, single-use).
- `POST /api/auth/reset-password` { token, newPassword } → set new
  hash, clear token, invalidate all existing sessions for that user
  (bump `sessionVersion`, §4), send a "your password was changed"
  notice email (no link needed).
- Reset also marks email verified (clicking the link proves inbox
  ownership).

### 2.6 Sign out / account
- `POST /api/auth/logout` clears the session cookie / revokes the
  refresh token.
- Signed-in user can view name/email, change name, change password
  (requires current password). Changing email = new verification
  round-trip to the new address before it takes effect; old email
  gets a notice.

## 3. API surface (per app, same names everywhere)

| Method | Route | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | — | Create account, send verification |
| GET | `/api/auth/verify-email?token=` | — | Verify via link |
| POST | `/api/auth/verify-code` | — | Verify via 6-digit code |
| POST | `/api/auth/resend-verification` | — | Resend verification mail |
| POST | `/api/auth/login` | — | Sign in |
| POST | `/api/auth/logout` | session | Sign out |
| POST | `/api/auth/forgot-password` | — | Send reset mail |
| POST | `/api/auth/reset-password` | — | Set new password |
| GET | `/api/auth/me` | session | Current user (no hash/token fields) |
| PATCH | `/api/auth/me` | session | Update name |
| POST | `/api/auth/change-password` | session | Change password |

Responses: JSON, `{ ok: true, ... }` / `{ ok: false, error, code }`.
Never return `passwordHash`, token hashes, or internal IDs beyond
the user's own id.

## 4. Sessions

- **Web:** httpOnly, Secure, SameSite=Lax cookie carrying a JWT
  (HS256, `JWT_SECRET` env, per app — never shared between apps,
  never committed). Access token 7 days; sliding renewal on use.
- **API/mobile (Tap In, future AABs):** `Authorization: Bearer`
  JWT, same claims. Refresh token optional phase 2.
- Claims: `sub` (user id), `email`, `role`, `sv` (sessionVersion),
  `iat`, `exp`. Middleware rejects tokens whose `sv` ≠ user's
  current `sessionVersion` (password reset / "sign out everywhere"
  bumps it).
- Roles: `customer` (default), `admin` (Wesley / Dolo 45),
  `agent` (Christy/Destiny service access where needed). Admin is
  granted by Wesley directly in the database or an admin-only
  screen — never self-service at signup.

## 5. Tokens (verification + reset)

- Generate with `crypto.randomBytes(32)` → hex/base64url for links;
  6-digit numeric code (`crypto.randomInt`) as the typed fallback.
- **Store only the SHA-256 hash** of the token/code on the user
  record, plus `…ExpiresAt` and `…SentAt`. Plain token exists only
  in the email and the user's browser.
- **Expiry:** verification link/code **24 hours**; password reset
  **1 hour**. Expired = dead; user requests a new one.
- **Single-use:** cleared on success. Issuing a new token
  overwrites (invalidates) the previous one.
- Code attempts: max 5 wrong tries, then code is burned and must be
  re-sent. Link token comparison is constant-time on the hash.

## 6. MongoDB — `users` collection (per app, own database)

Each app keeps users in **its own database** on its own cluster
(Tap In: `tap-in`, Merch: merch db, 412 Shape Ups: `412-shape-ups`,
IT Services: `dolo45_it_services`, Smoke Kit: `dolo45_smoke_kit`,
agents: `destiny` / `gunzz` / `christy`). Connection string only in
Render env `MONGODB_URI`.

```js
// users collection — one document per account
{
  _id: ObjectId,
  name: String,                    // display name
  email: String,                   // normalized lowercase, unique index
  passwordHash: String,            // bcrypt/argon2id, never plain
  role: "customer" | "admin" | "agent",
  emailVerified: Boolean,
  emailVerifiedAt: Date | null,
  verifyTokenHash: String | null,  // SHA-256 of link token
  verifyCodeHash: String | null,   // SHA-256 of 6-digit code
  verifyExpiresAt: Date | null,    // sent + 24h
  verifySentAt: Date | null,
  verifyAttempts: Number,          // wrong-code counter, cap 5
  resetTokenHash: String | null,
  resetExpiresAt: Date | null,     // sent + 1h
  sessionVersion: Number,          // bump to revoke all sessions
  ageVerified21: Boolean,          // Smoke Kit Store only
  ageVerifiedAt: Date | null,      // Smoke Kit Store only
  lastLoginAt: Date | null,
  createdAt: Date,
  updatedAt: Date
}
```

Indexes: `email` unique; `verifyTokenHash` sparse;
`resetTokenHash` sparse. TTL index optional for cleaning stale
unverified accounts after 30 days (delete only if still unverified
and never ordered/booked — when in doubt, keep and flag for Christy).

Orders/bookings/quotes reference `userId` when signed in, but guest
checkout stays available where it exists today (merch, IT quotes) —
auth must not block a sale. Guest order email that later registers
with the same address can be linked by Christy/Wesley, not
auto-merged silently.

## 7. Sending verification mail — Legendary Legacy

**Sender:** `Legendary Legacy <robinsonwesley206@gmail.com>`.
**Reply-to / forwarding destination:** `legendarylegacy465@gmail.com`.
Replies land in the Legendary Legacy inbox, which Christy triages per
`EMAIL-WORKFLOW.md` (order/customer mail she handles; technical /
repo / can't-complete items forwarded to Destiny).

### Option A — Gmail SMTP + app password (start here, free)
- Google Account → Security → 2-Step Verification ON → App
  passwords → create one named e.g. "Legendary Legacy Apps".
  (App passwords require 2-Step Verification; the normal Gmail
  password will not work for SMTP and must never be used in code.)
- SMTP: `smtp.gmail.com`, port 587 STARTTLS (or 465 SSL),
  user `robinsonwesley206@gmail.com`, pass = app password created
  on the robinsonwesley206 account (2-Step Verification must be on
  for THAT account). Gmail requires the From address to match the
  authenticated account (or a verified send-as alias), so do not
  set MAIL_FROM to legendarylegacy465 while authenticating as
  robinsonwesley206 — use reply-to for the Legendary Legacy inbox.
- Forwarding (account setting, done by Wesley on his phone /
  Gmail settings — not code): in robinsonwesley206@gmail.com,
  Settings → See all settings → Forwarding and POP/IMAP → add
  forwarding address `legendarylegacy465@gmail.com`, confirm the
  verification message in the Legendary Legacy inbox, then enable
  "Forward a copy of incoming mail to legendarylegacy465@gmail.com".
  Until that is confirmed, forwarding is not active.
- Node: `nodemailer` with those settings from env (§8).
- Limits to respect: Gmail sending caps (~500 recipients/day on a
  standard account) and spam-folder risk without SPF/DKIM on a
  custom domain. Fine for launch volume; monitor bounces in the
  robinsonwesley206 inbox (forwarded to Legendary Legacy).

### Option B — Resend (scale-up, recommended once volume grows)
- Verify a sending domain (SPF/DKIM DNS records) so mail passes
  spam checks; sender becomes e.g.
  `Legendary Legacy <no-reply@legendarylegacy…>` with reply-to
  `legendarylegacy465@gmail.com` so Christy still gets replies.
- API key in env `RESEND_API_KEY`. Free tier covers early volume;
  any paid tier needs Wesley's approval first.
- Code should hide the provider behind one `sendMail()` helper per
  app so switching A → B is an env/config change, not a rewrite.

### Email content (same template every app)
- Subject: `Verify your email — {App Name} | Legendary Legacy`
  (reset: `Reset your password — {App Name} | Legendary Legacy`).
- Body: greeting with name, one clear button/link, the 6-digit
  code, expiry note ("link expires in 24 hours"), "if you didn't
  create this account, ignore this email", Legendary Legacy /
  RNO / FSO sign-off, Pittsburgh. Plain-text part always included
  alongside HTML.
- No marketing content in auth mail. No attachments. No asking for
  password/payment by email — ever (anti-phishing line included).

## 8. Environment variables (names only — values in Render env)

```bash
MONGODB_URI=            # per-app database, own cluster
JWT_SECRET=             # per app, long random, rotate if leaked
APP_URL=                # public base URL, for links in email
MAIL_PROVIDER=gmail     # gmail | resend
MAIL_FROM="Legendary Legacy <robinsonwesley206@gmail.com>"
MAIL_REPLY_TO=legendarylegacy465@gmail.com
GMAIL_SMTP_USER=robinsonwesley206@gmail.com
GMAIL_APP_PASSWORD=     # Google app password, secure entry only
RESEND_API_KEY=         # only if MAIL_PROVIDER=resend
OWNER_PHONE=            # existing order-notification number (merch)
```

Rules: secrets only in Render environment settings / secure entry —
never in chat, never in a repo (encrypted or not), never in
`.env.example` with real values (names/placeholders only). One app
password per purpose; revoke + reissue if a service is retired.

## 9. Security checklist (every implementation)

- [ ] bcrypt cost ≥ 12 / argon2id; password ≥ 8 chars
- [ ] Tokens hashed at rest, single-use, expiry enforced (§5)
- [ ] Generic responses on register/resend/forgot (no enumeration)
- [ ] Rate limits: login 10/15min/IP + per-account lockout backoff;
      register 5/hour/IP; resend/forgot per §2.4
- [ ] httpOnly + Secure + SameSite cookies; HTTPS only (Render)
- [ ] `JWT_SECRET` unique per app; rotate the known-exposed Tap In
      secret in `render.yaml` comment before auth ships there
- [ ] Input validation + email normalization on every auth route
- [ ] No password/token/hash in logs, API responses, or emails
      (except the one-time token inside its own verification mail)
- [ ] Admin role granted manually only; admin routes check role
      server-side on every request
- [ ] 21+ gate enforced server-side for Smoke Kit Store purchases

## 10. Rollout order

1. **Tap In** — has auth/Mongo/JWT already; add verification +
   reset + mail helper; scrub/rotate exposed JWT secret first.
2. **Merch store** — accounts for order history; guest checkout
   stays; custom-jewelry orders link to account when signed in.
3. **412 Shape Ups** — customer accounts for booking history;
   Karlos admin role; set `ADMIN_PIN` env or replace PIN with
   admin login.
4. **Dolo45 IT Services** — accounts for quotes/tickets; keep guest
   quote form.
5. **Smoke Kit Store** — accounts + server-side 21+ attestation.

Each app: implement §3 routes + §6 schema + §7 mail helper, add env
vars in Render, test the full loop (register → mail arrives from
Legendary Legacy → verify → sign in → forgot → reset) on the live
URL, then note completion in that repo's README.

## 11. What Wesley needs to do (one time)

1. Turn on 2-Step Verification for `robinsonwesley206@gmail.com`
   (the sending account — not legendarylegacy465), create a Google
   **app password** for the apps on that account.
2. Paste it only into Render env (`GMAIL_APP_PASSWORD`; Tap In:
   `SMTP_PASS` with `SMTP_USER=robinsonwesley206@gmail.com`) /
   secure entry when Destiny prompts — never in chat.
3. Set up forwarding from robinsonwesley206@gmail.com to
   legendarylegacy465@gmail.com in Gmail settings (§7) and confirm
   it from the Legendary Legacy inbox.
4. Later, when volume grows: approve a sending domain + Resend
   (Option B) so verification mail reliably avoids spam folders.

---
*Legendary Legacy • RNO • FSO — Fly Shit Only. Spec owner: Destiny.
Questions / changes: update this file in every repo that carries it.*
