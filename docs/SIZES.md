# Every size on the product page

A shoe shows every size in its range, in size order. A size with no stock stays buyable and shows as
**Available to Order** (it is sourced from the supplier), exactly as before. Sizes come from the product's active
variants, so a missing size is a missing variant, and a switched-off size is hidden.

## Size ranges (src/catalogue/size-range.ts)
Adult ranges: 40-45 and 39-45 (most shoes), 36-45, 36-42 (mostly ladies'). Kids' shoes: 25-35.
A product's range is the smallest of these that holds every size it already has, active or not. Ladies' shoes take
36-42 when their sizes allow. Left for a person, never guessed: nothing below 41 (39 or 40?), two ranges fitting
equally, 36-40/41 (36-42 or 36-45?), and sizes beyond 45 or outside every range.

## The script (scripts/add-missing-sizes.ts)
Adds each clear product's missing sizes at zero stock, priced like its siblings (the most common retail, reseller,
wholesale and cost), and switches back on switched-off sizes inside the range. Nothing is removed, no stock is created,
no existing price changes, unclear products are skipped, inactive products are left alone.

    # dry run: prints the plan, changes nothing
    DATABASE_URL=... npx ts-node --transpile-only scripts/add-missing-sizes.ts --csv plan.csv
    # apply, after a database backup; the count must equal "to add + to switch on" from the dry run
    DATABASE_URL=... npx ts-node --transpile-only scripts/add-missing-sizes.ts --apply --confirm <n>

It can also plan from a CSV export (`--from-csv`), one row per variant with columns id, slug, name, category,
product_active, variant_id, sku, vname, size, variant_active, isDropShip, qty, priceKes, resellerPriceKes,
wholesalePriceKes, costKes, attrs. Not yet run on live data.

Tests: `npm run test:sizes`.
