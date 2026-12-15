-- Christmas 2026: KES 300 off every order (one code per order, no limit on orders), to the end of Thursday 31 December in
-- Nairobi (20:59:59 UTC), shown in the website banner. Sent on WhatsApp as drip_christmas_offer.
INSERT INTO "Voucher" ("id", "code", "name", "amountKes", "endsAt", "isActive", "showOnSite")
VALUES ('voucher-christmas-2026', 'XMAS300', 'Christmas offer', 300, '2026-12-31 20:59:59.999', true, true)
ON CONFLICT ("code") DO NOTHING;

-- The banner shows the live code that ends first, which would be JAMHURI500 until it ends tonight. Take it off the banner so
-- Christmas shows at once; JAMHURI500 still works at checkout until its end date.
UPDATE "Voucher" SET "showOnSite" = false WHERE "code" = 'JAMHURI500';
