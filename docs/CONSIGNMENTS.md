# Consignments (pickups)

A reseller or wholesaler takes pairs to show a customer. That is a **pickup**, not an order. Orders hold only real sales.

## The flow
1. **New pickup** (`/portal/consignments/new`): Reseller, Items, Due back, Review. Only customers tagged Reseller or Wholesale. The pairs leave
   the shelf but stay the shop's. The price is fixed now, from their price list (it can be changed by hand). The credit limit applies.
2. **Sold** (`/portal/consignments/<id>/sell`): What sold, Payment, Review. The sold pairs become an order (channel `CONSIGNMENT`, linked to the
   pickup). Paid in full, it is saved as delivered; otherwise it stays pending with the balance owing. Pairs can also come back, or stay out.
3. **Not sold**: asks why, puts everything still out back on the shelf. If nothing ever sold the pickup is **Not sold** (`CANCELLED`). No order.
4. **Write off**: pairs that are neither coming back nor being paid for. Stock leaves and the loss is recorded.

A pickup is **overdue** the day after its due date (default three days) while pairs are still out.

If an order made from a pickup is cancelled or refunded, those pairs count as returned, and a pickup with nothing else sold reads Not sold.

## Where the figures show
- Resellers page: across every trade account, by reseller and by product.
- A reseller's page, and a trade customer's page: their own figures and pickups.
- Dashboard to-do: pickups past their due date.

Figures are for pickups **taken** in the period chosen. "Sold rate" is sold out of the pairs already decided (sold, returned or written off);
pairs still out are not counted either way.

## API
| Call | Permission |
|---|---|
| `GET /consignments`, `/:id`, `/stats`, `/activity`, `/analytics` | `consignment.read` |
| `POST /consignments` | `consignment.create` |
| `POST /consignments/:id/sell` | `consignment.update`, `order.create`; with a payment, `order-payment.create` too |
| `POST /consignments/:id/return` | `consignment.update` |
| `PATCH /consignments/:id/write-off` | `consignment.update` |

## Records from before
Pickups settled the old way keep their figures on the pickup itself; the reports add those to what is on linked orders. The migration
`20261211120000_consignment_to_order` links orders made with the old "Turn into order" button to their pickup. Orders that were placed and then
cancelled to stand in for a pickup are left as they are.

## Tests
`npm run test:consignment-flow` (needs `KITS_TEST_DATABASE_URL` pointing at a scratch database that has the default chart of accounts).
