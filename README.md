# Dolo45 IT Services

Wesley Robinson — Pittsburgh, PA. Client-facing services site.

IT work / computer tech, web design & development, software & app
development, computer engineering, graphics & branding, point of sale
setup, business plans, proposals, contracts & agreements, managed IT.
Solo-shop rates, not agency rates.

Dependency-free Node server (`node server.js`), serves `public/` plus
`/health`. Deployed on Render (free plan).

## Payments / Remote Access / AI prices
Remote Access Services tab, Order Now buttons, /api/prices, /api/payments, /api/ai-chat (price catalog).
Env: MONGODB_URI, ADMIN_PIN, PAYPAL_LINK, VENMO_LINK, APPLE_PAY_LINK, CHIME_LINK. Payment links display only if set; otherwise Order Now routes to quote form. Never hardcode handles.
Render: Node, root blank, build npm install, start npm start, health /health.

## Sign-in + email verification (2026-12-21)
Implemented per AUTH-SPEC.md: register, verify link + 6-digit code, resend cooldown, login/logout, forgot/reset, /api/auth/me. Users in Mongo dolo45_it_services.users via existing MONGODB_URI. Verification mail from Legendary Legacy <robinsonwesley206@gmail.com> via Gmail SMTP (nodemailer), reply-to legendarylegacy465@gmail.com (forwarding robinsonwesley206 -> legendarylegacy465 is a Gmail account setting; see AUTH-SPEC.md §7). Set in Render env: GMAIL_APP_PASSWORD (Google app password on the robinsonwesley206 account), GMAIL_SMTP_USER=robinsonwesley206@gmail.com, MAIL_FROM, MAIL_REPLY_TO=legendarylegacy465@gmail.com, JWT_SECRET, APP_URL=https://dolo45-it-services-f6lr.onrender.com. Guest quote form stays.
