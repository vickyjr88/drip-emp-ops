# Expenses

Portal, **Expenses** (under *Reports & money*). A quick place to key in the shop's everyday costs.

**Every entry is in the accounts as soon as it is saved.** The expense account for its category is debited, and whatever paid is credited:
a bank or M-Pesa account, or a petty cash box. So do not key the same cost in again as a petty cash voucher, supplier invoice, payroll run or
expense import: it would count twice.

| Category | What goes in it | Account |
|---|---|---|
| `WAGES` | Weekly wages for shop attendants | 5410 Salaries & Staff Costs |
| `RIDER` | Riders: order deliveries and moving stock | 5440 Delivery & Transport |
| `INTERNET` | Internet charge | 5450 Internet |
| `AIRTIME` | Airtime and bundles | 5460 Airtime & Bundles |
| `WELFARE_WEEKLY` | The weekly welfare group contribution | 5470 Welfare Contributions |
| `WELFARE_IRREGULAR` | Welfare contributions that come up now and then | 5470 Welfare Contributions |
| `OTHER` | Anything else | 5430 Other Operating Costs |

The mapping is `backend/src/expense/expense.accounts.ts`. 5450, 5460 and 5470 are created when the backend starts if those codes are free. If
one is already in use it is left as it is, and expenses post to it.

An entry has a date (a Nairobi day, never in the future), a category, an amount in KES and an optional note of up to 200 characters. Who
entered it comes from their login and cannot be typed. Editing an entry keeps that name; the audit log records who changed or deleted it.

*Paid from* is the main cash and bank account (1000) unless changed. *Shop* is optional; a cost with no shop shows as unallocated in Store
Performance and is left out of any report for one shop.

## In the books
- **Dates.** The ledger entry carries the day the money was spent, not the day it was keyed in. Back-dating changes past reports.
- **Petty cash.** Paying from a box also makes a petty cash voucher, which is what the box's balance and reconciliations are worked out from.
- **Editing** the date, category, amount, shop or what paid voids the old ledger entry (and voucher) and posts a new one. Changing only the note
  rewords the entry.
- **Deleting** voids the entry (and voucher) and hides the expense. Nothing is erased: the row keeps who deleted it and when.
- **A voided entry** stays in the ledger beside its mirror, both on the original date, so together they come to nothing in any period. This
  is `LedgerService.voidJournal`. `reverseJournal`, used elsewhere, dates the mirror on the day of the reversal instead.
- The Ledger and Petty Cash pages refuse to reverse, recategorise or void an entry that came from here. Change it on this page.

It reaches Profit & Loss, Balance Sheet, Cash Flow, Store Performance, Trial Balance, General Ledger and Journal Listing. It does not touch
payables, receivables or tax: these are costs already paid, and no VAT is split out.

Totals are by category and by week (Monday to Sunday, like the sales report) for the period chosen, eight weeks unless changed. A week with
nothing keyed in is still listed.

## API
| Call | Permission |
|---|---|
| `GET /expenses`, `/expenses/summary`, `/expenses/options` | `expense.read` |
| `POST /expenses` | `expense.create` |
| `PATCH /expenses/:id` | `expense.update` |
| `DELETE /expenses/:id` | `expense.delete` |

The permissions are created when the backend starts. ADMIN gets them all; any other role needs them ticked in *Roles & permissions*. Someone
who keys in expenses needs `expense.read` as well as `expense.create`.

## Tests
`npm run test:expenses`. The database part needs `KITS_TEST_DATABASE_URL` pointing at a scratch database.
