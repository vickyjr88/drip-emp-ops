-- The shopper's Google Analytics client id (from the _ga cookie) at checkout, so the server's purchase event for a paid order
-- counts as the same visitor as the browser's, and GA drops whichever copy arrives second.
ALTER TABLE "Order" ADD COLUMN "gaClientId" TEXT;
