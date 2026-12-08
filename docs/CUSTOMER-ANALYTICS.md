# A customer's page: what they have bought

Portal > Customers > a customer. Needs `customer.read` and `order.read`; the estimated profit also needs `journal-entry.read`.
Data: `GET /customers/:id/analytics?period=all|day|week|month|range&from=&to=` (`backend/src/customer/customer-analytics.*`).

## What counts as bought

- An order that is **paid, packed, shipped or delivered**, as on the Sales Report.
- A pickup **turned into an order** (even if not yet paid) and pairs a reseller **reported sold** from a pickup: the goods are with them.

Unpaid, cancelled and refunded orders are not counted. They are shown in the order list, faded, with their status.
Orders rung up with the customer's phone number but not linked to their record are included and marked "matched by phone" (the last nine
digits are compared; filler numbers such as 0700000000 match nobody).

## On the page

- **At a glance (all time):** spent, last purchase, how often they come back, what they owe, goods still out on pickup.
- **What they owe** is each purchase's total less the money recorded on it. Marking an order Paid records its balance as collected: **Paid by M-Pesa till** or **Paid by cash** on the order page.
- **What they like:** sizes, brands, categories, how they buy and pay, which shop.
- **All time / Day / Week / Month / Custom:** spent, purchases, items and money received, compared with the same stretch before; spend over
  time; every product bought with photo, sizes, quantity and amount (CSV download); and each order with its items.

Days are Nairobi days. The order list shows the latest 200 in the period.

## The order page

The items come first, each with its photo (tap to enlarge), product name, size, code, quantity, price and line total.

Tests: `npm run test:customer-analytics` (needs `KITS_TEST_DATABASE_URL`).
