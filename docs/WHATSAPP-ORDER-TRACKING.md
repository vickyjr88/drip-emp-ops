# WhatsApp orders in Google Analytics

Most Drip sales close in a WhatsApp chat, where Google Analytics cannot see them. Two things connect the two.

## 1. The tap: `whatsapp_order_click`

Tapping "Order on WhatsApp" sends a GA4 event called `whatsapp_order_click`. It fires from the product page's button, from the buy bar's
WhatsApp icon and from the cart's "send as a WhatsApp order".

- Parameters: `currency` (KES), `value`, `items` (`item_id`, `item_name`, `price`, `quantity`, and `item_variant` for the size when
  one was chosen), and `order_code`.
- The event goes into the same queue as the other GA events (`web/app/lib/ga.ts`). It never holds up the WhatsApp link, which opens in a
  new tab either way.
- To count the event as a conversion, mark it as a **key event** in GA4: Admin > Events, once the event has been seen. To report on
  `order_code`, register it as a custom dimension. Neither is needed for the event to be sent.

## 2. The sale: the order code

- **On the website.** The prefilled message ends with `Order code: WA-7K3QX`. The code is five characters from an alphabet without 0, O,
  1 or I. The tap reports the code to `POST /cart-leads/whatsapp-click`, together with the visitor's GA client id (the `_ga` cookie), the
  GA session id (the `_ga_<stream>` cookie) and the items. These are stored in `WhatsAppOrderCode`. If the same code is reported twice,
  the first report is kept.
- **In the admin.** Portal > Orders > New order. With **WhatsApp** chosen under "How did it come in?", step 4 has an optional
  **WhatsApp order code** field.
  - Staff type the code from the chat, in any case, with or without "WA-".
  - On leaving the field it shows what the shopper tapped on ("✓ Air Max 90 Black, EUR 42 · tapped 2 h ago"), or why the code can't be
    used.
  - When the order starts from a WhatsApp cart lead, the code is filled in from the lead's message.
  - A code can be used on one order only. A wrong or already-used code stops the order with a message. An empty field changes nothing.
- **When it's paid.** The order takes the visitor's GA client and session id. When a payment moves the order to Paid, the server sends the
  GA4 purchase (Measurement Protocol, the same sender as website checkouts) under that visitor and visit. GA then credits the ad or
  search that brought them.
- **Not sent to GA:** sales with no code, such as walk-ins, phone calls and WhatsApp chats that didn't start on the site. They would show
  up as website sales from nowhere.
- **Needs** `GA4_API_SECRET` set (Portal > Settings > Google Analytics), like the website's server-side purchase.

Code: `web/app/lib/whatsapp-order.ts` (storefront) and `backend/src/whatsapp-order/whatsapp-order-code.ts` (rules).
Tests: `backend/test/whatsapp-order-code.test.ts` (`npm run test:whatsapp-order-code`). The database part runs with
`KITS_TEST_DATABASE_URL`.
