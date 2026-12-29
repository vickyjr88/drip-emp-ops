# Stock: movement log, adjustments and value

## Movement log
Every change to a count is a `StockMovement` row, written in the same transaction as the count itself:

- **who**: `createdBy` (the signed-in email, `storefront`, or `system`)
- **when**: `createdAt`
- **why**: `type`, and for an adjustment `reason`, plus `notes` and `reference`
- **before and after**: `quantityBefore` and `quantityAfter` of the count it changed (`bucket`: FLOOR is the shop floor,
  CONSIGNMENT is stock out with resellers). Null on rows from before Dec 2026.
- **cost**: `unitCostKes`, what was paid when given, otherwise the variant cost at the time
- **order**: `orderId` on sales and returns

Sales, returns, deliveries, damage, transfers, consignment movements and adjustments all go through it. The floor
count is moved with an atomic increment and before/after are read from the result, so they are exact under concurrency.

## Adjustments (`POST /inventory/adjustments`, screen: Inventory > Adjust)
| Reason | Effect |
|---|---|
| Sold, not recorded | out |
| New arrival, Restock, Found | in |
| Lost or missing | out |
| Count correction | sets the count to what was counted |
| Other | in or out, note required |

An adjustment is never a sale: no order, no revenue, and for now no journal entry. A plain `ADJUSTMENT` through
`POST /inventory/movements` is refused, so every adjustment has a reason. Permission: `stock-movement.create`.

## Stock value (`GET /inventory/value?asOf=YYYY-MM-DD&storeId=`, screen: Inventory > Value)
Floor stock at cost and at retail, consignment stock at cost, per shop and per category. `asOf` values the stock at the
end of that day (Nairobi time) by undoing every movement since, starting from today's counts.

**Cost basis: current cost per variant.** A variant has one `costKes`, overwritten when edited, and deliveries before
Dec 2026 carry no cost, so older stock cannot be valued at weighted average or first-in-first-out. Stock whose variant
has no cost is counted apart and listed, never valued at zero. Permission: `stock-level.read`.

Tests: `npm run test:stock` (pure rules, plus a database flow when `KITS_TEST_DATABASE_URL` is set).
