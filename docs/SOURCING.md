# Sourcing: items sold from other shops

A SUPPLIER_ORDER line is an item sold but not held: it is bought in from another shop or a supplier. The Sourcing
screen (Products > Sourcing, `/portal/sourcing`) records, per line:

- **from where**: a shop or supplier (`Supplier`, `kind` SHOP or SUPPLIER), picked from recent ones or added by name
- **cost**: per pair (multiplied by the quantity) or for the line
- **delivered**: it has reached the shop
- **paid**: in full, in part (total paid so far) or not; **owed** is cost less paid
- **handed over**: the customer has it

Tick several lines and "Update" to set them all at once (the backlog tool): only the fields filled in change, all or
nothing, at most 200 lines. A new shop typed in a bulk update is created once.

The line's status follows: a source named is ORDERED_FROM_SUPPLIER, delivered is RECEIVED, handed over is
HANDED_TO_CUSTOMER. The order screen's own buttons still work and accept a sourcing record in place of a supplier bill.

**Movement log.** Arrival and handover are logged as SOURCED_IN and SOURCED_OUT in the SOURCED bucket, with who,
when, the order, the source and the cost. The shop's own count and the stock value are not touched, so a sourced pair
is never offered to another customer.

**Money.** No journal entry is written. What is owed to each shop is shown from these records (`GET /sourcing/summary`).

API: `GET /sourcing?status=needs-source|not-delivered|unpaid|open|with-customer|all&search=`, `GET /sourcing/summary`,
`GET /sourcing/suppliers?q=`, `PUT /sourcing/lines/:lineId`, `POST /sourcing/bulk`. Permissions: `line-sourcing.read`,
`line-sourcing.update` (generated from the model; ADMIN has them, other roles need them granted).

Tests: `npm run test:sourcing`.
