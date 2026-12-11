# The portal on a phone

Below 760px wide (and 900px for the page frame) the day-to-day screens change shape. A desktop is untouched: every rule is in `web/app/portal/portal-mobile.css` inside a width query, and the components below render their children as before on a wide screen.

## What changes on a phone
- The shop's own header, footer and floating WhatsApp/checkout buttons are hidden inside the portal (`EliteLayout` marks portal pages with `is-portal`). The top bar is one slim row: menu, page name, who is signed in. The Getting started panel is hidden.
- Buttons are 44px, not uppercase shouting; boxes are 16px so iOS does not zoom.
- **Long forms become steps** (`components/wizard.tsx`): a progress strip, one step on screen, Back/Next pinned to the bottom. Next checks that step's required fields first. Steps: Add product (Basics, Prices, Sizes & stock, Photos), New order (Customer, Items, Delivery & pay, Review), New pickup (Reseller, Items, Due back, Review), Report back (What sold, Payment, Review). On a desktop the same form is one page.
- **Long screens fold into sections** (`components/collapse-card.tsx`): edit product (Sizes, Details, Images), customer (Contact, Portal access, Orders, Documents), order (Customer, Order, Items, Payments).
- **Wide tables become a card per row** (`table.is-stack` + `data-label` on cells): product sizes (prices, SKU and status open per size), order items and payments, consignment analytics by reseller.
- **Lists** fold their filters behind one Filters button and a row's secondary actions behind More (`components/mobile-bits.tsx`).
- **Pinned actions**: Take payment on an order, Save on the customer form. Recording a payment opens as a sheet from the bottom.

## The whole admin, not screen by screen
`components/mobile-enhancer.tsx` runs on every portal page and sets classes only (never adds elements), so a screen gets a phone layout without being rebuilt:
- every table becomes a card per row, each cell labelled by its column heading (opt out with class `no-stack`);
- a list toolbar (search plus filters, dates, export) shows the search and a Filters button; a block of filter boxes that is not a toolbar (3+ fields, nothing to save) folds the same way;
- tab strips (buttons straight under the top bar, or `role="tablist"`) become one scrolling row;
- long text wraps instead of widening the page; a long form's save button stays in reach (sticky).
On top of that, screens that earned it were rebuilt: wizards (add product, new order, new pickup, report back, reseller, staff, watch), folds (product, customer, order, categories, stores, inventory movement, site content, settings channels, social channels, outreach, follow-up, blog, kits), sheets (payment, new offer), and a 2x2 dashboard.
Not rebuilt (shared kit only): the accounting forms, the payroll deduction-rule form, the kit template editor and the HR leave forms. They are usable, with stacked fields and a sticky save button, but they are long.

## Pickups
A pickup is recorded in steps, and ends as "Sold" (an order) or "Not sold" (back on the shelf). See `CONSIGNMENTS.md`.

## Also fixed
The pickups list and its CSV showed no reseller name (the screen read `customer.name`; the API never sent it). The API now sends it.

## CI
The deploy checks that every tour anchor named in `tours/catalogue.ts` exists in the UI. A `CollapseCard` renders its `dataTour` prop as `data-tour`, and the check reads both spellings.

## Tests
`npm run test:consignment-name` (no database). `npm run test:consignment-flow` needs `KITS_TEST_DATABASE_URL` pointing at a scratch database that has the default chart of accounts.
