-- When the "you will receive updates, reply STOP" notice was last attempted, so a failed one can be retried on a schedule.
ALTER TABLE "WhatsappContact" ADD COLUMN "noticeTriedAt" TIMESTAMP(3);
