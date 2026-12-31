# App push notifications and Android App Links

Push messages to the Drip Emporium Android app (`com.dripemporium.app`), from the portal and on order updates, and store links that open in the app.

Code: `backend/src/push` (devices, sending, order updates), `web/app/portal/push` (Marketing, **Push notifications**), the switch on System, **Notifications**,
`web/app/.well-known/assetlinks.json` (App Links). The app side is in `vickyjr88/drip-emporium-mobile-app` (`lib/services/push_service.dart`, `link_router.dart`, `deep_links.dart`).

## How it fits together
- The app gets a Firebase Cloud Messaging token (Firebase project `drip-emporium-store`), joins the `all` topic, and calls `POST /push/devices` on start, on sign-in and sign-out, and when the token changes.
- `POST /push/devices` is public and limited to 30 calls per 10 minutes per address. If the app sends the customer's session (`Authorization: Bearer <customer token>`, the one the app already uses for orders), the device is linked to that customer and their email. **An email in the body is ignored**: the link comes only from the session, so nobody can attach their phone to someone else's order updates. A call without a session unlinks the device.
- Sending uses firebase-admin with the service account at `FIREBASE_SERVICE_ACCOUNT_PATH` (the same key as the Firestore migration, in `backend/secrets/`, never in git). `FIREBASE_SERVICE_ACCOUNT_JSON` (the JSON, or its base64) works too. Without either, the page says push is not connected and nothing is sent.
- Tokens FCM reports as gone (`registration-token-not-registered`, `invalid-registration-token`) are switched off; the next registration from that phone turns them back on.

## Group messages (Marketing, Push notifications)
1. Write a title (65 characters), a message (240), an optional https image and an optional link to a page on https://dripemporium.store.
2. **Send test**: goes to every phone signed in to the app with the test email (`OWNER_EMAIL` unless changed at the bottom of the page). Sign in to the app with that email first.
3. When it shows up on the phone, press **It arrived on my phone**.
4. Only then can the same message (title, body, image and link exactly) go to a group, for 24 hours. Any change needs a new test. The server enforces this, not just the page.
5. Pick the group and press send twice (the second press confirms the number of phones).

Groups: everyone with the app (the `all` topic, so FCM does not report how many it reached; the page shows the active device count), signed-in customers, customers with a paid order, signed in but never bought, a cart lead in the last 30 days, not signed in. Every test and group send is kept in `PushCampaign` with how many phones were sent to and the first error.

## Order updates
When an order becomes paid, packed, shipped, delivered, cancelled or refunded, every active phone linked to the order's customer gets a push that opens My Orders. Paid comes from Paystack checkout or a recorded payment; the rest from the status buttons. A sale settled at the till that goes straight to Delivered is not pushed. Switch: System, Notifications, **App push: order updates** (`PushSetting.orderUpdates`, on by default). Order pushes are kept in `PushCampaign` (kind `ORDER`) and counted on the push page, but not listed in its history.

Only orders on the store backend are covered: website checkout, the app's checkout (it uses the same API) and staff-entered orders.

## Links in the app
| Link | In the app |
|---|---|
| `/shop/<slug>` | That product (the store and the app read the same products, so slugs match) |
| `/shop/category/<slug>` | Home, filtered to the category |
| `/shop/brand/<slug>` | Home, filtered to the brand whose name slugifies to the slug |
| `/shop` | Home |
| `/shop/collection/<slug>` | The store page in an in-app browser tab (collections are matched by product name on the website; the app has no such filter) |
| `/account`, `/account/orders` (push only) | My Orders, or Account to sign in |
| anything else on the store | The store page in an in-app browser tab |

The app claims only `/shop` and `/shop/...` on `dripemporium.store` and `www.dripemporium.store` as App Links (`android:autoVerify`). The `dripemporium://` scheme stays registered.

## assetlinks.json
`https://dripemporium.store/.well-known/assetlinks.json` and the same on www (middleware.ts lets this one path through instead of redirecting www, because Android does not follow redirects when verifying). It lists:
- the upload key's SHA-256, built in (`web/app/lib/android-app-links.ts`), for builds installed directly;
- anything in `ANDROID_APP_SHA256` (comma-separated). **Put Google Play's app signing certificate here** (Play Console, Setup, App signing, SHA-256), or installs from Play will ask which app to open instead of opening it. No code change or rebuild of the app is needed; restart the web containers.

Check: `adb shell pm get-app-links com.dripemporium.app` shows `verified` for both hosts once the file is live and the app is installed; `adb shell pm verify-app-links --re-verify com.dripemporium.app` re-runs it.

## Tests
`npm run test:push` (the rules and the FCM payload need nothing; the service tests need `KITS_TEST_DATABASE_URL`).
