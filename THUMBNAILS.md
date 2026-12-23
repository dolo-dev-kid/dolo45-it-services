# Thumbnails — Wesley Rule (all Legendary Legacy apps)

**Every app link MUST have its thumbnail attached so sharing shows the picture, never a grey box.**

## Dolo45 IT Services
- Canonical share link: https://dolo45-it-services-f6lr.onrender.com
- Thumbnail (og:image): https://legendary-legacy-merch.onrender.com/images/og-it-services.jpg

## Required on every page that can be shared (home, admin, tester, landing)
- `og:type`, `og:site_name`, `og:title`, `og:description`, `og:url` (canonical domain)
- `og:image` + `og:image:secure_url`: absolute HTTPS URL, **1200x630 JPEG**
- `og:image:type=image/jpeg`, `og:image:width=1200`, `og:image:height=630`, `og:image:alt`
- `twitter:card=summary_large_image`, `twitter:title/description/image` (same image)
- Canonical domain in og:url/og:image must match the live domain Wesley shares — no old/suspended/wrong-slug domains.
- Each character/app wears its OWN name/art (Amber never wears Destiny's; Gbaby white/light skin).

## Verify before calling done / before Wesley shares
1. Fetch live page, confirm og:image + twitter:image tags present.
2. Fetch thumbnail URL: HTTP 200, image/jpeg, 1200x630.
3. If Facebook/iMessage shows old grey preview, that is cache: delete old message, re-paste fresh; bump `?v=N` on og:image when art changes.
4. Never share a link whose thumbnail 404s. Fix domain/image first.
