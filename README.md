# Peña Plaza — two-location commercial leasing site

This site covers two separate buildings, both in Weslaco, TX. Building 1 is at 1629 Cypress Drive, and Building 2 is at 1609 North West Gate, Mile 6 North. ZIP codes stay off both until the owner confirms them, so that the two addresses follow the same pattern.

## Build and preview

Requires Node.js 22 or later; the build uses Node's built-in modules and needs no npm dependencies.

```bash
npm run check
python3 -m http.server 8080 --directory dist
```

Open `http://localhost:8080`. Preview and deploy **dist/**: the build adds property details, shared navigation/footer, and structured data to the source pages. Netlify uses the included `netlify.toml` to run the build and publish `dist`.

The live site is hosted on the owner’s own server, not Netlify. A job on that server rebuilds and publishes the site shortly after a change is merged to `main`.

## Pages

- `index.html`: overview of both buildings
- `location.html`: both locations (existing URL retained)
- `building-1.html`, `building-2.html`: separate property pages.
- `available-spaces.html`: inquiries and any verified suite details
- `leasing.html`: process and practical leasing questions
- `contact.html`: English inquiry form with building and request selections
- `espanol.html`: Spanish overview and separate Spanish inquiry form
- `about.html`, `privacy-policy.html`, `website-disclaimer.html`
- `thank-you.html`, `gracias.html`, `inquiry-error.html`, `404.html`: excluded from the sitemap and marked noindex

## Add the confirmed addresses

Edit **data/site.json**. Match each building to its picture before assigning an address. A confirmed `streetAddress` is required; add the other fields only when confirmed:

```json
{
  "streetAddress": "CONFIRMED STREET ADDRESS",
  "addressLocality": "CONFIRMED CITY",
  "addressRegion": "TX",
  "postalCode": "CONFIRMED ZIP"
}
```

The uppercase values above are instructions, not publishable property information. Use the real values, then run `npm run build`. The visible address and matching Place structured data update together. Directions links appear only when all four fields are present. Leave an address null if the street address is not confirmed, and omit unconfirmed optional fields. No map points to an assumed location.

## Add leasing contact information

In the same file, populate `contact.phone`, `contact.email`, and, only if approved, `contact.responseTime`. Null fields stay hidden. Phone and email links appear on the inquiry pages. Do not promise a response time until management has confirmed it.

## Add verified availability

Each building has a `suites` array. It remains empty until specific vacancies, rates, and occupancy dates are confirmed. Building 2’s featured interior space is 50 ft × 20 ft (1,000 sq ft); these dimensions are stored separately in `interiorSpace` and do not describe the entire multi-suite building or imply availability. Each confirmed listing can use:

```json
{
  "name": "VERIFIED SUITE NAME",
  "sizeText": "VERIFIED SQUARE FOOTAGE",
  "rentText": "APPROVED RENT OR CONTACT FOR PRICING",
  "availabilityText": "CONFIRMED STATUS OR DATE"
}
```

Only insert approved values. When you publish suite listings, also keep the introductory availability text and the English/Spanish FAQs aligned with the published details. This prevents outdated claims.

## Images

- Building 1 uses `images/pena-plaza-building-1.webp`, an edit of the original six-storefront building. Its low roofline, metal awning, stone piers, storefront layout, landscaping, and monument sign are preserved; the edit adds a daytime blue sky, updates Peña Plaza branding, and removes invented tenant signage and the old sign number (1715), which did not match the address. Social previews use the same image. Building 2 is a separate property with a different design.
- Building 2 uses `images/pena-plaza-building-2.webp`, the enhanced exterior photo with proposed signage and landscaping. Its interior gallery uses `images/pena-plaza-building-2-interior-concept-1.webp` and `images/pena-plaza-building-2-interior-concept-2.webp`, labeled as concept renderings with proposed finishes. Gallery entries and bilingual captions are stored in `interiorGallery` in `data/site.json`.
- Property-image captions and alt text are defined beside each building in `data/site.json`. Keep them accurate when current property photography becomes available.

## Form delivery after deployment

The forms use native HTML POST submission and browser validation; JavaScript only preselects supported building/request values. Both post to `/api/inquiry`. English and Spanish form names are `leasing-inquiry` and `leasing-inquiry-es`.

nginx passes that path to the `penaplaza-forms` container (`server/forms/`), using the location block in `server/nginx-inquiry.conf`. The handler checks the fields, drops honeypot spam, limits repeats, saves the inquiry, and then emails it through Resend with the visitor as the reply-to address. Visitors see the thank-you page only once the inquiry is saved, and `inquiry-error.html` otherwise. Unsent inquiries stay in `pending/` and are retried every minute; delivered ones move to `sent/`.

Settings: `MAIL_TO`, `MAIL_FROM` (on a domain verified in Resend), a volume at `/data`, and the API key in the file `/secrets/resend_api_key`. The key is read on each attempt, so changing it needs no restart. Never commit it.

The handler also sends each saved inquiry to PlazaPortal, where the owners see it, if `PORTAL_URL` is set (for example `http://plazaportal:8080/api/inquiries`). `/secrets/portal_token` must match `INQUIRY_TOKEN` in PlazaPortal. Email and PlazaPortal are delivered separately and both are retried. An empty file in `in-portal/` marks each inquiry PlazaPortal has accepted, and earlier inquiries without one are sent too.

The “Log in” button in the header opens `portalLoginUrl` from `data/site.json`.

Merging to main republishes the pages but not the handler or the nginx configuration. After changing anything in `server/`, update those on the server first. Run `node --test server/forms/server.test.mjs` to test the handler.

Do not add an analytics identifier until the real account ID is supplied. No analytics or advertising scripts are included.

## SEO and accessibility

All canonical URLs, social URLs, and schema identities use `https://penaplaza.com`. The build generates `sitemap.xml`; `robots.txt` references it. Each building has its own Place identity without an invented address. The Spanish landing page and English homepage have reciprocal language alternate links.

Deployed HTML includes all navigation and property content without JavaScript. There are visible keyboard focus styles, skip links, correctly labeled fields, reduced-motion support, and an Escape-to-close mobile menu that restores focus only when open.

## What remains for the owner

1. Confirm the ZIP code for each building.
2. Supply any approved leasing phone, email, and response expectation.
3. Supply real suite availability, sizes, rates, terms, and amenities.
4. Verify live form delivery and notifications after deployment.
5. Add current photography when available; do not describe proposed signs or landscaping as installed.

No public deployment was performed as part of the ZIP update.

## Validation performed for this update

- Production build and static checks passed for all 14 pages: internal links and anchors, canonical URLs, valid structured data, Netlify form markup, and sitemap inclusion.
- Browser checks passed for all pages at desktop (1440px) and mobile (390px) widths, with extra 320px checks on the homepage and both inquiry pages. No horizontal overflow, missing images, or JavaScript errors were found.
- Verified building/tour preselection, invalid query-value handling, required form fields, keyboard skip navigation, mobile-menu Escape/focus behavior, and navigation/property content with JavaScript disabled.
- English and Spanish form POST payloads were intercepted locally and checked. No live inquiry was sent; Netlify processing and notification delivery remain to be verified after deployment.
