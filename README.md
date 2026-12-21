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
