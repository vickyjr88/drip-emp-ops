# WhatsApp outreach

Portal > **WhatsApp Outreach** sends a customer one of six WhatsApp messages from the Drip Emporium business number:
**download the app**, **join the WhatsApp group**, **rate us on Google** (these three use the customer's name and a link),
and three fixed messages: **rate us on Google (full message)**, **our range of shoes**, **where to find us**. Staff choose the message, tick the customers
(or "select everyone who has not received it"), and confirm. Nothing is sent automatically.

## Templates (create these in WhatsApp Manager)

WhatsApp only lets a business start a conversation with an approved template. Create three, **Category: Marketing,
Language: English**, each with two variables: `{{1}}` the customer's first name and `{{2}}` the link. The link is a variable so
the group or review address can change without another Meta review.

| Template name | Body |
|---|---|
| `drip_app_download` | `Hi {{1}}, thanks for joining Drip Emporium. Order faster and track your pairs in our app: {{2}} See you in the app!` |
| `drip_join_group` | `Hi {{1}}, join the Drip Emporium WhatsApp group for new arrivals and offers before anyone else: {{2}} See you there!` |
| `drip_rate_us` | `Hi {{1}}, enjoying your Drip Emporium shoes? A quick rating on Google helps other shoppers find us: {{2}} Thank you!` |

Sample values for the review form: `Wanjiku`, and a real link. A variable cannot be the first or last thing in the body, hence the
closing sentences. Other names can be set with `WHATSAPP_TEMPLATE_APP`, `WHATSAPP_TEMPLATE_GROUP`, `WHATSAPP_TEMPLATE_REVIEW`.

### Fixed-text templates

Three more templates are complete as approved: the link or number is inside the text, so they take **no variables**, use no
name, and need nothing from Site content. They are sent with no parameters.

| Template name | Screen label | Setting to rename it |
|---|---|---|
| `google_review` | Rate us on Google (full message) | `WHATSAPP_TEMPLATE_GOOGLE_REVIEW` |
| `shoe_variety` | Our range of shoes | `WHATSAPP_TEMPLATE_SHOE_RANGE` |
| `shop_location` | Where to find us | `WHATSAPP_TEMPLATE_LOCATION` |

Like the others, each is recorded per customer and is not sent twice to the same person unless forced. These messages do not
join the Mautic onboarding sequence below, which sends the first three only.

### Offer templates

An offer message takes **one variable**, `{{1}}` the first name, and names a voucher code. It can be sent only while that voucher
is live (active, started, not ended); after the end date the screen shows it as not live and the server refuses it.

| Template name | Screen label | Voucher | Setting to rename it |
|---|---|---|---|
| `drip_jamhuri_offer` | Jamhuri Day offer: KES 500 off with JAMHURI500 | `JAMHURI500` | `WHATSAPP_TEMPLATE_JAMHURI` |
| `drip_christmas_offer` | Christmas offer: KES 300 off every order with XMAS300 | `XMAS300` | `WHATSAPP_TEMPLATE_CHRISTMAS` |

`drip_jamhuri_offer` (Marketing, English), submitted to Meta on 11 Dec 2026:

> Hi {{1}}, happy Jamhuri Day from Drip Emporium! 🇰🇪 Get KES 500 off your order with code JAMHURI500 until midnight on Monday 14 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.

`drip_christmas_offer` (Marketing, English), submitted to Meta on 15 Dec 2026 (template id 1717794173129103). A new template
rather than an edit, because an approved template cannot be reworded without going back to review and losing its history:

> Hi {{1}}, merry Christmas from Drip Emporium! 🎄 Get KES 300 off every order with code XMAS300 until the end of 31 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.

### Seasonal greetings

A greeting takes the first name only and names no voucher, so it can be sent any day, but it follows the same marketing rules
as an offer (window, daily cap, retail customers only, subscribed contacts only).

| Template name | Screen label | Setting to rename it |
|---|---|---|
| `drip_new_year_2027` | Happy New Year 2027 greeting | `WHATSAPP_TEMPLATE_NEW_YEAR` |

`drip_new_year_2027` (Marketing, English), submitted to Meta on 31 Dec 2026 (template id 1413205780745709):

> Hi {{1}}, Happy New Year from all of us at Drip Emporium! 🎉
> Thank you for shopping with us in 2026. You made our year. We're stocking up on fresh sneakers and streetwear for 2027, and you'll be the first to know when they land.
> Shop anytime at dripemporium.store or just reply here and we'll help you pick your next pair.

Until Meta approves it, a send fails with 132001 ("template name does not exist"), as the first Jamhuri batch did on 12 Dec:
check its status in WhatsApp Manager before sending a batch.

Offers follow the marketing rules wherever they are sent from: 08:00 to 20:00 Nairobi only, Meta's messaging limit (see
"The messaging limit" below), and only retail customers.

## Who gets it: customers or people who messaged us

Step 2 of the screen has two lists:

- **Customers**: customer records with a phone number (as before).
- **People who messaged us**: the subscribed `WhatsappContact` rows, so people who wrote to the shop but never signed up can
  be reached too. Only subscribed contacts are listed, which leaves out anyone who replied STOP and every trade contact. A send
  re-checks each person: still subscribed, not a reseller, wholesaler or supplier (matched on the last 9 digits), not STOP,
  and not already sent this message (by phone number, whoever sent it). Any message to this list follows the 08:00 to 20:00
  window and the messaging limit; once it is reached the rest are reported as skipped, to send later.

## Where the links come from

| Message | Link |
|---|---|
| App | `APP_DOWNLOAD_URL`, default the Play Store listing `com.dripemporium.app` |
| Group | Site content > Footer > Google reviews and WhatsApp group > *WhatsApp group invite link* (until edited there, the built-in default in `page-content.defaults.ts`, which is what the live footer shows) |
| Rating | the same section > *Google profile / review link* |

These are read the way the website reads them, with the defaults filling anything not yet edited, so the messages carry the same links the footer shows. A message whose link is blank in both places cannot be sent; the screen says so.

## Behaviour

- A customer who already **received** a message is skipped unless "Send again" is ticked. A failed attempt does not count, so it can be retried. Neither does a message Meta accepted and later **reported as failed** (a number not on WhatsApp, an account payment problem): they stay on the list for the next send once the cause is fixed. One with no report yet counts as received.
- Except two delivery failures that a resend does not fix: **131026** (the number cannot receive it) and **131049** (Meta held back a
  marketing message to that person). For that message, those numbers are left out of "select everyone who has not received it",
  skipped in a batch with the reason, shown with a "Can't deliver (code)" chip, and counted under "not sent again" in Who has it.
  Ticking "Send again" still sends. Other failures (131042 payment, 130472 experiment and so on) stay on the list. Added in Dec 2026
  after the Christmas offer was resent up to eight times to such numbers, every send accepted and none delivered.
- Inactive customers and customers with an unusable phone number are skipped.
- Every attempt is recorded in `WhatsappOutreach` (who, which message, who sent it, the result) and listed under "Recent messages".
- "Sent" means Meta accepted the message, not that the phone received it. A rejection (template not approved, number not on
  WhatsApp, token problem) is shown with Meta's reason.
- The screen sends in batches of 25 with a short pause between messages.
- Permissions: reading uses `customer.read`, sending uses `customer.update`; no new permission to seed.

## Setup on the server

Uses the same `WHATSAPP_PHONE_NUMBER_ID` / `WHATSAPP_ACCESS_TOKEN` as the daily report. Apply the migration
`20261104120000_add_whatsapp_outreach` when deploying.

## Automatic sequence for new signups (Mautic)

Mautic campaign **8, "Drip Emporium Store - WhatsApp onboarding"** sends the same three messages to new signups on a timeline:

| Step | When | Message |
|---|---|---|
| 1 | straight away | Download the app (`APP`) |
| 2 | 2 days after step 1 | Join the WhatsApp group (`GROUP`) |
| 3 | 3 days after step 2 | Rate us on Google (`REVIEW`) |

Each step is a Mautic "Send a webhook" action that posts `{kind, email}` to `https://api.dripemporium.store/whatsapp-outreach/hook`
with the shared secret in the `X-Outreach-Secret` header. The backend finds the customer by email and sends through the same code
as the portal screen, so the once-per-person rule and the log apply here too.

- **Only new signups.** The campaign's source segment is an empty one ("enrolled by the app"). `MauticService.syncSignup` adds a
  new customer to the campaign when `MAUTIC_WHATSAPP_CAMPAIGN_ID` is set. Orders, cart leads and inquiries never enrol anyone, and
  the 128 customers from before go through the portal screen instead.
- **Only customers.** A contact with no customer record is skipped ("Not a customer").
- **Responses.** Sent or deliberately skipped: `200`. A failed send: `502`, so Mautic marks the step failed and retries it later;
  that also covers a template still in review. A wrong or missing secret: `401`. With `OUTREACH_HOOK_SECRET` unset the endpoint is off (`503`).
- **Shared secret.** `OUTREACH_HOOK_SECRET` in the server `.env` must equal the `X-Outreach-Secret` header value stored in the three
  campaign steps. To rotate it, change it in both places (edit each step in the campaign builder).

### Going live

1. The three templates are **Approved** and the group and review links are set in Site content > Footer.
2. The backend with the hook is deployed (it reads `OUTREACH_HOOK_SECRET`, already in the server `.env`).
3. Set `MAUTIC_WHATSAPP_CAMPAIGN_ID=8` in the server `.env` and restart the backend. New signups are then enrolled.

To stop it, blank `MAUTIC_WHATSAPP_CAMPAIGN_ID` (no new enrolments) or unpublish the campaign in Mautic (pauses everyone in it).

### Mautic API caveats found while building it

- The campaigns API does not save the source segment (`lists`) on this Mautic version. It was linked with one row in
  `campaign_leadlist_xref` (campaign 8, segment 7). Campaign 6 is linked the same way.
- A campaign's canvas must connect the `lists` node to the first step, or every later API edit is refused as "orphaned events".
- The Mautic API sits behind a firewall that refuses Python's default user agent; send a normal `User-Agent`.

## People who message the shop (automatic)

Advertising brings many people to the shop's WhatsApp number. The first time someone writes, the app replies (a normal message, allowed
within 24 hours of theirs): *"Thanks for messaging Drip Emporium! You'll now receive updates on new arrivals and offers on this number.
Reply STOP at any time to opt out."* They are then put through the same three messages as the Mautic campaign, one day after the
notice and then 2 and 3 days apart (`WHATSAPP_SEQUENCE_DELAYS_HOURS=24,48,72`): the app, the group, the Google rating.

- **STOP** (the whole message: "stop", "STOP.", "unsubscribe", "opt out", "end") unsubscribes them at once and sends a confirmation.
  A sentence that merely contains the word is not an opt-out, and "cancel" is left out on purpose because people use it for orders.
  From then on **nothing** reaches that number: not the sequence, not a batch picked on the Outreach screen. **START** brings them back.
- **Not subscribed, only recorded:** a number that belongs to a reseller, a wholesaler or a supplier.
- **Guards:** messages go out 08:00 to 20:00 Nairobi time only; within Meta's messaging limit over the last 24 hours (read from
  Meta, 250 for an unverified business; see "The messaging limit"), less the cart follow-up reserve; nobody is put through the sequence until the notice has actually been
  sent; a number that keeps failing is given up on after 5 tries. `WHATSAPP_AUTO_SUBSCRIBE=false` switches it off (STOP still works).
- **Whose fault a failure is:** only a failure Meta pins on the number (for example 131026, not on WhatsApp) counts towards the 5
  tries, retried a day later. The shop's own problems never count and are retried in 6 hours: billing and account errors
  (131042, 131031, 131048), throughput limits, a template that is missing, in review, paused or sent with the wrong variables
  (132xxx), and a message with no link set. A request Meta never answered (a timeout) is retried in an hour. Before Dec 2026 every
  failure counted and was retried every 30 minutes, so a two-hour billing or template problem dropped everyone due a message.
- **A notice that failed** is retried every hour, at any time of day (it is a reply, not marketing), while the person's last message
  is under 23 hours old: after 24 hours WhatsApp refuses a free-form text, and the notice can only go when they write again. Once
  it goes, their first onboarding message is a full day later (`noticeTriedAt`, migration `20261213120000_whatsapp_notice_retry`).
- **Stopped people are shown and can be put back:** "People who messaged us" counts people the sequence stopped for (owed a
  message with none due) and people never told, instead of counting them as still getting messages, and marks each row
  ("Stopped before the group", "Waits for the notice"). "Put N back in line" (`POST /whatsapp-contacts/requeue`) and a row's
  "Try again" (`POST /whatsapp-contacts/:id/requeue`) reset their failures and make the next message due at the next check.
- **Which ad:** a click-to-WhatsApp ad's details arrive with the first message and are stored (ad id, headline, click id).
- **Delivery reports:** Meta's reports (delivered, read, failed with the reason) are stored and shown on Daily Report and in
  "Recent messages". Until now a message Meta *accepted* was shown as sent whether or not it arrived.
- **See and stop it:** Portal > WhatsApp Outreach > "People who messaged us", with a button to unsubscribe someone who asked another way.

### Mautic

Everyone in "People who messaged us" is also pushed into Mautic (`WhatsappMauticSyncService`, every ten minutes), so the same people can be
reached by email or segmented there:

| Tag | Meaning |
|---|---|
| `whatsapp-contact` | Wrote to the shop's WhatsApp number (everyone synced) |
| `whatsapp-subscriber` | Subscribed (removed on STOP, back on START) |
| `whatsapp-unsubscribed` | Replied STOP, or was unsubscribed in the portal |
| `whatsapp-ad` | Their first message came from a click-to-WhatsApp ad |

- **Which Mautic contact.** A customer with that number (matched on the last nine digits) is tagged on their own contact, found by email, and keeps
  their name and details. Otherwise a contact with the same mobile number is reused, else a new one is made with the mobile number (`+254...`) and
  the name WhatsApp gave. Nobody is enrolled in a campaign: the app sends the onboarding messages itself, and a campaign would send them twice.
- **Resellers, wholesalers and suppliers** are not sent to Mautic.
- **STOP is a tag, not a Mautic "do not contact".** Email marketing is a separate consent, so a WhatsApp STOP does not stop emails. Build WhatsApp
  segments from `whatsapp-subscriber`; a segment of `whatsapp-unsubscribed` is the suppression list.
- **How it stays current.** A contact is pushed when it is new or has changed since (`mauticSyncedAt` older than `updatedAt`), and only calls Mautic
  when its tags changed. A Mautic outage only delays it; a failure is shown on the Outreach screen ("In Mautic") and retried after 15 minutes.
  `MAUTIC_WHATSAPP_SYNC=false` switches it off. It needs the same `MAUTIC_BASE_URL` / `MAUTIC_CLIENT_ID` / `MAUTIC_CLIENT_SECRET` as the signup sync.
- **Deploying it** adds five columns to `WhatsappContact` (migration `20261113090000_add_whatsapp_contact_mautic_sync`); the people who have already
  messaged are pushed within about twelve minutes of the new backend starting.

### Setting it up

1. Set `WHATSAPP_WEBHOOK_SECRET` in the server `.env` to a long random string and deploy. Optionally set `WHATSAPP_APP_SECRET`.
2. Subscribe the app to the WhatsApp account's messages, pointing at this server. With the same token, one call:

   ```
   POST https://graph.facebook.com/v21.0/<WABA id>/subscribed_apps
   { "override_callback_uri": "https://api.dripemporium.store/whatsapp/webhook/<WHATSAPP_WEBHOOK_SECRET>", "verify_token": "<WHATSAPP_WEBHOOK_SECRET>" }
   ```

   Meta immediately calls the address to check it, so the app must already be deployed.
3. Message the number from a phone: you should get the notice, and a row appears under "People who messaged us".

The address contains the secret so that nobody else can post events here: a forged "message from 0712..." would otherwise make the shop
message that number. Without the secret set the endpoint does not exist (404).

## "Get the app" link on the website

The storefront links to the Google Play listing in four places, all from one component (`web/app/components/app-download.tsx`) and one
address (`APP_STORE_URL` in `web/app/lib/site.tsx`): a green **Get the app** pill in the header (at every width, "App" on small phones),
a **Google Play** button at the top of the mobile menu, a full-width band directly under the home page hero, and the first item in the
footer strip (heading, one line of text and a button, like the Google and WhatsApp items beside it; its wording is editable under
Site content > Footer > App, Google reviews and WhatsApp group). Each link carries a Play install referrer (`utm_campaign=header|menu|home|footer`), so Play Console shows which spot
brought each install. To change the address, edit `APP_STORE_URL`; it is not in the CMS.

## The screen: Results, Send a message, Activity

Portal > WhatsApp Outreach has three tabs under a status strip (WhatsApp connected, marketing hours open or closed, messages sent
in the last 24 hours against Meta's messaging limit, and a countdown for any live offer). `?tab=results|send|activity` opens a tab directly.

- **Results** (the default) answers "did it work?" for one message or every WhatsApp message the shop sends, over today, 7 days,
  30 days or all time. A live offer is shown first. Figures come from `GET /whatsapp-outreach/analytics?kind=&days=`
  (Customer read permission); the arithmetic is in `whatsapp-outreach.analytics.ts`, tested in `test/whatsapp-outreach-analytics.test.ts`.
- **Send a message**: choose a message card (with a preview of what the customer sees), choose customers or people who messaged
  us, select, and send from the bar at the bottom, which says how many more can go today. After a send the outcome is grouped by
  reason (already had it, STOP, trade, daily limit, Meta's error).
- **Activity**: every message sent with its latest delivery report, the people who messaged us, and Facebook comment replies.

### What each result means

| Figure | Read from |
|---|---|
| Sent / people reached | `WhatsappOutreach` rows Meta accepted; people are distinct numbers, matched on the last 9 digits |
| Delivered, read | Meta's delivery reports on each row (`delivery`). People with read receipts off show as delivered, so the read rate is a floor |
| Usually read within | the median time from send to the `read` report in `WhatsappMessageStatus` |
| Failed | refused by the API, or accepted and later reported failed; grouped by Meta's reason, with what the common codes mean |
| Wrote back | the number wrote to the shop after its first message in the period (`WhatsappContact.lastMessageAt`) |
| Replied STOP | the number's STOP is dated after its first message |
| Ordered | orders (not cancelled or refunded) by a messaged number, placed within 7 days after its first message |
| Offer code use | every order in the period with the offer's voucher code, split into "sent the offer" (the buyer's number had been sent it before ordering) and "found it another way" (site banner, the till, a forwarded message) |
| Who has it | for messages on this screen: customers and subscribed contacts who have received it, and how many are left, with a button that opens Send with those people selected |

Attribution is by phone number, so an order placed under a different number from the one messaged is not counted, and a till
order with no phone number can only appear under "found it another way".

## The messaging limit (since Jan 2027)

Meta limits how many **different people** a business may start a WhatsApp conversation with (send a template to) in any
**rolling 24 hours**: 250 for an unverified business, 2,000 after business verification, then 10,000, 100,000 and unlimited.
Until Jan 2027 the shop used a fixed 200 per Nairobi calendar day (`WHATSAPP_DAILY_SEND_CAP`), which was below the real 250 and
counted a different window from Meta's.

Now (`backend/src/daily-report/whatsapp-limit.ts` and `whatsapp-limit.service.ts`):

- **The limit is read from Meta**: the phone number's `whatsapp_business_manager_messaging_limit` (or the older
  `messaging_limit_tier`), e.g. `TIER_250`, asked at most hourly. When Meta cannot be asked it falls back to
  `WHATSAPP_MESSAGING_LIMIT` (default 250). `WHATSAPP_DAILY_SEND_CAP`, if set, is only a lower ceiling; production does not set it.
  Once the business is verified and Meta raises the tier, the shop follows within the hour with no change.
- **Used** is every different person sent a template Meta accepted in the last 24 hours: outreach, onboarding, review requests and
  cart follow-ups (`WhatsappOutreach`), the owner's daily report and staff alerts sent as a template. A message Meta later reports
  as failed still counts, so the count is a little above WhatsApp Manager's and a send never goes over the real limit.
- **Shared by every sender.** Cart follow-ups may use the whole limit; marketing (outreach batches, onboarding, review requests)
  leaves `LEAD_FOLLOWUP_RESERVE` (default 40) of it for them while follow-ups are on.
- The Outreach screen's status strip shows people messaged in the last 24 hours of the limit and how many more can go now.
