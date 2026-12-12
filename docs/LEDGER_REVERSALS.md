# Ledger reversals

Reversing an entry (cancelling an invoice, receipt or payroll run, voiding a petty cash voucher, or *Reverse* on the Ledger page) marks it
`REVERSED` and posts a mirrored entry dated the day of the reversal. Reports count **both**, whatever their status: the original month keeps
what it reported, and the correction shows in the month it was made.

Until December 2026 the reports skipped the original and counted only the mirror, so each reversal came off twice. No records needed changing
to correct that, but past figures move. This read-only query lists by how much, per month and account (positive: more debit):

```sql
SELECT to_char(e."entryDate", 'YYYY-MM') AS month, a.code, a.name, a.type,
       count(DISTINCT e.id) AS entries,
       sum(l."baseDebit" - l."baseCredit") AS change,
       count(DISTINCT e.id) FILTER (WHERE e."reversalOfId" IS NULL) AS without_mirror
FROM "JournalEntry" e
JOIN "JournalLine" l ON l."entryId" = e.id
JOIN "ChartOfAccount" a ON a.id = l."accountId"
WHERE e.status = 'REVERSED'
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2;
```

Run it before any expense has been edited or deleted: a voided expense marks both its entries `REVERSED`. `without_mirror` should be 0. Anything
else is an entry marked reversed with nothing cancelling it, to be looked at before the fix goes live.

Tests: `npm run test:ledger-reversal`, with `KITS_TEST_DATABASE_URL` pointing at a scratch database.
