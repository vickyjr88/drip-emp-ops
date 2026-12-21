# Search, answer-engine and AI visibility (SEO / AEO / GEO)

What dripemporium.store publishes for search engines and AI assistants, where it comes from, and the
one-off server settings it depends on.

## What the site publishes

| Surface | Where | Notes |
|---|---|---|
| `robots.txt`, `sitemap.xml` | `web/app/robots.ts`, `web/app/sitemap.ts` | Sitemap lists every active product, category, guide and page. `lastmod` is only set where a real change date exists (products carry `updatedAt`); static pages carry none, because a date that is "now" on every request is ignored by search engines. |
| Page titles, descriptions, share cards | `web/app/lib/page-metadata.ts` | CMS-editable under the `seo` document, with the compiled-in copy as fallback. |
| Structured data | `web/app/lib/site.tsx`, each page | `ShoeStore` + `WebSite` on every page (one `@id`, linked by every other block), `BreadcrumbList`, `Product` (SKU, new condition, seller), per-product `FAQPage`, `FAQPage` on `/faq`, `BlogPosting`, `LocalBusiness` on `/contact`. |
| Filtered catalogue views | `web/app/shop/page.tsx` | `/shop?size=…`, `?search=…`, `?brand=…`, `?sort=…` are `noindex, follow`; the canonical is `/shop`. Categories have real URLs (`/shop/category/<slug>`) and are indexed. |
| `/llms.txt`, `/llms-full.txt` | `web/app/lib/llms.ts` | See below. |

## /llms.txt and /llms-full.txt

A plain-text briefing for AI assistants (the llmstxt.org convention). `/llms.txt` states who the shop is, where, opening
hours, contact details, prices and main brands, then links the categories, every blog guide and the information pages.
`/llms-full.txt` adds every FAQ answer in full. Both are generated per request from the same sources as the pages
(CMS `contact`/`header`/`footer`/`faq` documents, the live catalogue, the blog), so they cannot go stale, and are cached for an hour.

- The phone number is the Contact page's; WhatsApp is the number the WhatsApp buttons use (`header` document, `enquiries.whatsapp`). When they are the same number it is printed once as "Phone and WhatsApp".
- "Main brands" lists only brands with at least three products, so a stray value in the product `brand` field is not
  quoted as a brand the shop stocks.
- The shop address and hours are constants in `web/app/lib/site.tsx` (`STORE_ADDRESS`, `STORE_HOURS`); change them there.
- Treat it as a cheap extra, not a ranking lever: no major AI provider has said it reads `llms.txt` when choosing what to cite.

## Brand and model landing pages

`/shop/brand/<brand>` ("Nike Sneakers in Nairobi, Kenya") and `/shop/collection/<model>` ("Nike Air Force 1 Price in Kenya") target
the searches people actually type: a brand or model plus "price in Kenya" / "Nairobi". They are built from the live catalogue
(`web/app/lib/collections.ts`), so the price range, sizes and "n of m on the shelf" in the opening paragraph and FAQ are always current.
Each page has a direct answer first, the product grid, a visible FAQ marked up as `FAQPage` (the markup repeats exactly what is shown),
`CollectionPage` + `BreadcrumbList`, and links to related brands, models and categories. They are in the sitemap and `/llms.txt`, linked
from the footer (their own **Popular Brands** column, editable under Site content > Footer > Popular brands links, where more brands or models can be added) and from each product's brand name.

- A brand page is indexed from 3 products, a model page from 2; smaller ones exist but are `noindex, follow`.
- **Adding a model page:** add an entry to `SERIES` in `lib/collections.ts` (a slug, a display name, a regex matched against product names,
  and one factual sentence: only a safe fact such as the year it first appeared).
- **Luxury names are excluded** (`NO_BRAND_PAGE`: Rolex, Hublot, Patek Philippe, Seiko, Versace, Dior, ...). Some catalogue items are described as
  "styled after" such a brand; a page titled "Rolex watches in Nairobi" with a price of a few thousand shillings would mislead searchers.
  The list now lives in `lib/brand-policy.ts` and covers the watch pages and feeds too: see "Luxury names" below.
- **Model pages added 2026-12-21** from the live catalogue: Air Max 90 (13 styles, 12 on the shelf), Air Max 97 (5, none on the shelf),
  New Balance 530 (3), New Balance 327 (2) and New Balance 9060 (3, none on the shelf). A model with nothing on the shelf still gets a page:
  its copy says so ("None are on the shelf right now; message us on WhatsApp ..."), and the page fills as stock arrives. Considered and left
  out: Air Max 95 and Air Max DN (2-3 styles, none in stock, thin), Jordan 1 (one style), and a "Converse Chuck Taylor" page (no product is
  named Chuck Taylor; the Converse brand page already covers it). Tests: `npm run test:seo-pages` in `backend/`.

## Titles written for the searches people actually make

Added 2026-11-04 from Search Console queries ("smart casual shoes", "bagolee watch", "how much is a adidas samba", "dunks shoes", "drip shop").

- **Model pages** (`/shop/collection/...`) are titled "Adidas Samba Price in Kenya: From KSh 3,500", with the live starting price (`collectionTitle` in `lib/collections.ts`).
  Their FAQ opens with "How much is the Adidas Samba in Kenya?" and a second question lists the styles and prices actually stocked. `alias` on a `SERIES`
  entry sets the plural shoppers use ("Nike Dunks", "Adidas Sambas") for that second question.
- **Category pages** use search wording instead of stockroom names (`lib/category-seo.ts`): "Smart Casual Shoes in Nairobi, Kenya", "Official Shoes...", "Casual Shoes...".
  The description is built from the category's own products (count, starting price, brands with 3+ products), so watches no longer say "Nike, Adidas, Jordan and Puma".
  Related categories are linked under the copy (`RELATED_CATEGORIES`).
- **Product pages** are titled "<name> Price in Kenya: KSh X" and say whether the pair is on the shelf.
- **Home** is titled "Drip Emporium | Official Sneaker & Streetwear Shop in Nairobi" and the description opens "The official Drip Emporium shop". The `ShoeStore` schema carries `alternateName`.
- **Single-product brands** (e.g. Bagolee, one watch) have no indexable brand page by design (`MIN_BRAND_PRODUCTS`); the product page carries the search.
- Blog: `smart-casual-shoes-guide` was retitled "Smart Casual Shoes in Kenya: What to Wear and When" and expanded (original kept in `docs/blog-drafts/`).
  `are-premium-casual-shoes-worth-buying` has since been published (live and in `/llms.txt` on 2026-12-21).
- Still unpublished drafts (all 404 on 2026-12-21), see `docs/blog-drafts/README.md`: `sneaker-shops-ronald-ngala-street-nairobi`,
  `how-to-buy-sneakers-online-in-kenya-safely`, `how-much-do-sneakers-cost-in-kenya` (prices from 2026-10-31, re-check first) and
  `protect-sneakers-nairobi-rainy-season` (short rains end in December; hold it for the March to May long rains).

## Luxury names (brand pages, schema, shopping feeds)

Added 2026-12-21. Some items are named after a luxury brand at a few thousand shillings: watches listed as "ROLEX", "HUBLOT GENEVE",
"PATEKPHILIPPE", "SEIKO", "Rolex Couple Watches", and shoes such as "Versace Glitters", "Berluti Smart Casuals", "SB Dunk LV", "YSL Heels".
They stay on the site under their own names. `web/app/lib/brand-policy.ts` holds the one list of restricted names and decides:

- **No brand page.** The shoe side already had this (`NO_BRAND_PAGE`); the watch side did not, and `/watches/brand/rolex` ("Rolex Watches in
  Kenya: From KSh 3,500") was indexed and in the sitemap. Restricted watch brands are now dropped from `fetchWatchBrands()`, so their page
  answers 404, they leave the sitemap, `/llms.txt`, the brand directory and the filter, and a watch's page no longer links or breadcrumbs to one.
- **No `brand` in structured data** and no "by Rolex" in the description (`schemaBrand()`), on shoe and watch product pages.
- **Not in the shopping feeds** (`feedSafe()` in `lib/product-feed.ts` and `lib/watch-feed.ts`, so Google Merchant Center, Meta, X and TikTok
  feeds alike). Changing only the brand field would not help: the title itself says "ROLEX". Merchant Center's counterfeit policy can suspend
  the whole account over such items. This also removes them from Meta catalogue ads.
- **No "Is it original/authentic? Yes, genuine branded footwear"** in the product FAQ markup for these items (`productFaqSchema` in `lib/site.tsx`).

Matching is on the brand field (any spelling or spacing: "PATEKPHILIPPE", "Off-White") or a whole word of the product name, so "LV" inside a word
does not match. "Lora Piano" (a near-spelling of Loro Piana) was added on 2026-12-21, so "Lora Piano Ladies Loafers" is treated the same way. To add a name, add it to
`RESTRICTED_BRANDS` and to `backend/test/brand-policy.test.ts`.

## Google Analytics 4 events

Property 489648592, tag `G-0K7239BRD6` (`NEXT_PUBLIC_GA_MEASUREMENT_ID`), storefront only. Helpers in `web/app/lib/ga.ts`; tests in
`backend/test/ga4-purchase.test.ts` (`npm run test:ga4`).

| Event | Sent from | Since |
|---|---|---|
| `page_view` | the GA tag itself, every page | always |
| `view_item` | shoe and watch product pages, once per landing | 2026-12-22 |
| `add_to_cart` | shoe, watch and kit/design pages | 2026-12-22 |
| `begin_checkout` | the cart (which is the checkout form), once per visit, value before voucher | 2026-12-22 |
| `purchase` | `/checkout/complete`, once the order shows as paid, once per order | 2026-12-17 |

**Events wait for the GA `config` command** (`gaConfigured` in `lib/ga.ts`, using the pixels' wait queue). gtag sends an event only to tags
configured before it in `window.dataLayer`; a product page reports `view_item` as it hydrates, a moment before the GA script runs, and on
2026-12-22 the live queue read `set, event view_item, js, config`: every product view was dropped. The confirmation page's `purchase`
fires just as early, so it was very likely dropped the same way. `add_to_cart` (a tap, later) was not affected.

Why GA showed no shop events from 23 November to 20 December (found 2026-12-22): only `purchase` was ever coded, and it went live on
17 December at about 19:30 Nairobi time. No storefront checkout was paid between then and 20 December (the next was DE-2026-00262 on the
21st). The "TEST-GA4-CHECK-..." orders of 17 December were not real: a local browser test that faked the order API and blocked every
request to Google, so nothing could reach GA. Paid "website" orders keyed in by staff in the portal never pass the browser confirmation
page and so never send `purchase`; the same is true of a customer who pays and closes the tab. Since 22 December the backend sends those too
(GA4 Measurement Protocol, `backend/src/ga4-conversion/`): when Paystack settles a website order into PAID, it posts the same `purchase`
(same transaction_id, same items and value) to GA. Checkout saves the shopper's GA client id from the `_ga` cookie on the order
(`Order.gaClientId`) and the server sends under it, so when the browser's purchase also arrives GA counts one visitor and one transaction
and keeps one. With no cookie (GA blocked), the client id is made from the order number. It is off until Portal > Settings > Google
Analytics has a Measurement Protocol API secret (GA Admin > Data streams > the website stream > Measurement Protocol API secrets >
Create). The Measurement ID defaults to the website tag's (`NEXT_PUBLIC_GA_MEASUREMENT_ID`, G-0K7239BRD6); set it there only to override. Saved values reach the running app within 30 seconds; no restart. Not
covered: paid orders keyed in by staff in the portal (they never go through Paystack's settle).

## IndexNow (Bing and AI search)

`scripts/indexnow.sh` posts every sitemap URL to IndexNow (Bing, Yandex, Seznam, Naver). Bing's index also feeds ChatGPT search and Copilot,
so fresh pages there help AI visibility. The key file lives in `web/public/<key>.txt`. Run it after a deploy that adds pages, or weekly from cron
(see the script header). Google does not use IndexNow: submit the sitemap in Search Console.

## Link previews (WhatsApp, Facebook, X, LinkedIn)

`og:image` never points at the raw upload any more. Every page's share image is `/og/share.jpg?src=<picture>`
(`web/app/lib/og-image.ts`), the same picture recomposed to exactly 1200x630 as a small JPEG (the 2 MB home hero is about
110 KB). WhatsApp drops images over ~300 KB and ignores one whose real size differs from the declared size, which is what
made previews fail intermittently.

- Pages without a picture of their own (categories, blog posts with no cover, the FAQ, ...) use the home hero as the card.
- The route only fetches pictures from the site's own media host (the API origin, plus `OG_IMAGE_EXTRA_HOSTS`, comma-separated, if ever
  needed); any other address is refused. A same-site address under `/images/` is read from `public/images` on disk instead of
  fetched, so a preview shipped with the storefront (the kits card, a blog cover) still becomes the 1200×630 JPEG. It fetches
  media over `INTERNAL_API_BASE_URL`, not the public hostname, and falls back to redirecting to the original if a remote fetch
  goes wrong, so a preview is never worse than before.
- Platforms **cache previews**, failures included. After a fix, ask them to re-fetch: Facebook/Instagram/WhatsApp (Meta) use the
  Sharing Debugger (developers.facebook.com/tools/debug/ -> Scrape Again); for a single WhatsApp chat, share the link with
  `?v=2` on the end.
- A preview also needs the page itself to answer within a few seconds, with its meta tags in the first part of the HTML. If
  previews fail again, first time `curl -s -o /dev/null -w "%{time_starttransfer}\n" https://dripemporium.store/` and check it is
  well under 2 seconds; a slow page was once caused by the web slot b pointing at a backend that was not running.

## Server settings this depends on (aaPanel / nginx)

**Status: both applied on 2026-10-31** (backup of the extension folders in `/root/nginx-backup-drip-20261031-000832`). Verified: missing pages
(`/no-such-page`, `/shop/not-a-real-shoe`, `/blog/not-a-post`) now answer **404**, not 502; `www.dripemporium.store` answers **301** to the same path on
`dripemporium.store` (path and query kept, http and https); real pages, `/llms.txt`, the brand/model pages and the IndexNow key file still answer 200; a real
certificate challenge file on `www` is still served (200), so certificate renewal is unaffected. Two details: `www` is proxied by Cloudflare while the apex is not;
and when the app answers 404 for a path on `www`, nginx's `error_page` internal redirect makes the redirect rule fire, so the visitor is sent to the apex, which
returns the real 404. That is harmless and needs no action.


Both are per-site extension files, included at server level, so they only affect the site they sit in. Back up the folder first
(`cp -a /www/server/panel/vhost/nginx/extension/dripemporium.store /root/nginx-backup-drip-$(date +%F)`).

### 1. A missing page must answer 404, not 502

aaPanel's global `/www/server/nginx/conf/proxy.conf` sets
`proxy_next_upstream error timeout invalid_header http_500 http_503 http_404;`. A 404 from the app is then treated as a
failed upstream, nginx retries, runs out of servers and returns **502** for every missing URL (a retired product, a typo,
`/favicon.ico`). Search engines read that as a server fault and slow down or drop crawling.

`/www/server/panel/vhost/nginx/extension/dripemporium.store/next-upstream.conf`:

```nginx
proxy_next_upstream error timeout invalid_header http_500 http_502 http_503 http_504;
```

### 2. One address: redirect www to the apex

`www.dripemporium.store` is a separate vhost that proxies to the same app, so the whole site was served twice. Redirect it
(the ACME challenge path is left alone so the www certificate can still renew).

`/www/server/panel/vhost/nginx/extension/www.dripemporium.store/redirect-to-apex.conf`:

```nginx
if ($uri !~ "^/\.well-known/") { return 301 https://dripemporium.store$request_uri; }
```

Then test and reload:

```bash
/www/server/nginx/sbin/nginx -t && /www/server/nginx/sbin/nginx -s reload
curl -s -o /dev/null -w "%{http_code}\n" https://dripemporium.store/no-such-page      # expect 404
curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" https://www.dripemporium.store/shop   # expect 301 https://dripemporium.store/shop
curl -s -o /dev/null -w "%{http_code}\n" https://dripemporium.store/llms.txt          # expect 200
```

To undo either, delete its file and reload nginx.

## Shoes, and the shop's hours

Shoppers searching "affordable shoes" or "quality shoes" say *shoes*, where the site used to say *sneakers and streetwear*. The home title is
now "Affordable Quality Shoes & Sneakers in Kenya | Drip Emporium", `/shop` is "Shop Affordable Shoes & Sneakers in Kenya", the sneakers
category is "Affordable Sneakers & Shoes in Nairobi, Kenya", and the home description, hero heading, footer line and `llms.txt` say "shoes,
sneakers and streetwear". Model pages keep "Price in Kenya", which is how a model is searched.

The store's address, phone, email and opening hours are in the site-wide `ShoeStore` schema (`organizationSchema` in `lib/site.tsx`), not only
on the contact page. `geo` coordinates are left out until the exact pin is confirmed; an approximate one misleads map results. `priceRange` is
left out because a fixed value would go stale as prices change.

**Hours are Monday to Saturday, 08:00 to 20:00; closed on Sundays.** They live in `STORE_HOURS` and `STORE_OPEN_DAYS` in `lib/site.tsx`, which
the schema, `llms.txt`, collection pages and contact page read. Wording is in a few places beyond that (product, cart, checkout-complete, FAQ,
footer, watch and kit pages, and the CMS defaults in `page-content.defaults.ts`); change them together. Hours typed into the CMS (`contact`,
`about`) are stored copy, so editing the defaults alone does not change the live site: the `seo` document is not stored, so its defaults apply,
but `home.hero.heading`, `contact` and `about` are.

The Google Business Profile hours must say the same.

There is **one shop**: Dubai Merchants Mall, Shop F53. The Palms Mall shop (BF75) is closed. Its `Store` row is deactivated, not deleted, because
orders, stock history and accounts point at it; only active stores appear in `/shop/stores`.

## Off-site, to do by hand

- **Google Search Console and Bing Webmaster Tools:** verify the domain and submit `https://dripemporium.store/sitemap.xml`.
- **Google Business Profile:** claim "Drip Emporium, Dubai Merchants Mall, Shop F53, Ronald Ngala Street". Its name, address,
  phone and hours must match the site exactly.
- **Google Merchant Center:** upload `https://dripemporium.store/product-feed.xml` for free product listings.
- **One set of contact details.** Phone and WhatsApp are +254 113 206 481 and the public email is `hello@dripemporium.store`
  everywhere (CMS `contact`, `header`, `footer`, `terms`, `privacy`, and the compiled-in defaults). Use the same details in Google
  Business Profile and on the social profiles. The mail-sending and admin addresses (`no-reply@`, `noreply@`, `admin@`) are
  operational and unrelated to what customers see; leave them as configured.

## Google reviews and the WhatsApp group

A strip at the top of every page footer asks customers to rate the shop on Google (with the rating as it stands) and to join the WhatsApp
group. Both addresses, the rating and the review count are editable in the portal under **Site content > Footer > Google reviews and
WhatsApp group** (`footer` document, `community.*`); each button is hidden while its address is blank, and the rating line while the rating or
the count is blank.

- The rating is typed in by hand: Google has no free feed of it without a Places API key. Update it when the profile's rating changes.
- No `AggregateRating` markup is added on purpose: Google does not show review stars for a business's reviews of itself.
- For the link, a direct "write a review" link works best (Google Business Profile > Get more reviews). The `share.google` profile link opens the
  business panel, where "Write a review" is one tap away.

## One host, one hop

`https://dripemporium.store` is the only host. Every other address reaches its final page in a single 301, decided in one place:
`web/middleware.ts` with the map in `web/app/lib/legacy-redirects.ts` (tested against every URL in the old OpenCart sitemap by
`backend/test/legacy-redirects.test.ts`).

- **www.dripemporium.store** (GariMe, aaPanel) and **old.dripemporium.store** (idw-vps, the retired OpenCart store) are proxied to the
  storefront with an `X-Legacy-Host` header rather than redirected by nginx, because only the app knows the final address: an old
  OpenCart URL's new page, or a watch's move from `/shop/<slug>` to `/watches/<slug>`. The nginx configs are in `deploy/nginx/`.
- On the main host, old `/en-gb/...` and `?route=` paths, and `/shop?category=x` (to `/shop/category/x`, query dropped), are 301s.
- The sitemap lists only final URLs (all 290 answered 200 on 2026-12-17).
- msa.dripemporium.store (the Mombasa shop) and spacelink.dripemporium.store (a different shop) are separate sites and are not redirected.
## Mobile speed (Largest Contentful Paint)

Measured 2026-12-17 on a throttled phone (Pixel 7, slow 4G, 4x CPU): home 19 s, /shop 7.3 s, a product 3.6 s. After the changes below,
on the same profile: 3.1 s, 2.4 s, 3.1 s.

- **Home is server-rendered** (`app/page.tsx` fetches the CMS copy, featured rail and categories, cached a minute) and the hero photo is a
  `next/image` with `priority`: it used to be a CSS background chosen after the scripts ran, and the CMS upload is a 2.1 MB PNG. It now
  arrives preloaded, sized to the screen, as a ~40 KB AVIF.
- **Images:** `next.config.js` serves AVIF, then WebP, and keeps resized copies 30 days (uploads get a new name each time). Shop, category,
  brand and model grids load their first four cards with priority; the rest stay lazy.
- **Listing pages** reuse a guest's product list for 60 s (`LISTING_CACHE` in `lib/shop.ts`); a product's own page is always live.
- **Third-party scripts:** GA and the Meta Pixel load after hydration (sessions and paid-social landings are counted by them); the X and
  TikTok pixels after the load event; PostHog when the browser is idle, as its own chunk. Events wait up to 30 s for a late pixel.
- **nginx:** `deploy/nginx/dripemporium.store.static-assets.conf` stops the proxy config overriding Next's caching of `/_next/static`
  (now a year, was 4 hours) and `/_next/image` (was no-cache).
