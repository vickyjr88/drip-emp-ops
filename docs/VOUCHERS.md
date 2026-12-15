# Voucher codes

A fixed amount off the goods on one order, between two dates. The first was `JAMHURI500`: KES 500 off, to midnight (Nairobi) on Monday 14 December 2026, later extended in production to the end of Tuesday 15 December.
`XMAS300` (migration `20261215120000_christmas_voucher`) is KES 300 off every order to the end of Thursday 31 December 2026 in Nairobi,
and is the one on the website banner; the same migration took `JAMHURI500` off the banner.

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
