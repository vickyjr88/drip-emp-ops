# Voucher codes

A fixed amount off the goods on one order, between two dates. The first is `JAMHURI500`: KES 500 off, to midnight (Nairobi) on Monday 14 December 2026.

## Using one
- **Website:** the shopper types the code in the cart (or taps the offer there) and pays the lower total. A WhatsApp order from the cart carries the code, and the new-order screen applies it when staff turn the lead into an order.
- **In store, phone, DM:** staff use the **Voucher code** box on the new-order screen (in the summary; on a phone, the last step).

## Rules (`backend/src/voucher/voucher.rules.ts`)
- One code per order. There is no limit on how many orders a customer places with it.
- Retail orders only, like offers.
- Comes off the goods, never delivery, and never more than they come to.
- Stacks with offer prices and with a discount staff give by hand.
- A code that cannot be used stops the order with the reason; it is never silently ignored.

## Managing
**Offers > Voucher codes** shows what each code has been used on, and switches it off or hides the website banner. It uses the offer permissions.
There is no screen for creating a code yet: add a row to `Voucher` (code in capitals, no spaces), or in a migration as the first one was.

An order stores `voucherCode` and `voucherDiscount`; the amount is also part of `discount`, so reports and receipts already include it.
