-- Toggle for the On the Grill queue screen (off by default) and an independent
-- event mark for resetting today's taco tally separately from order numbers.
-- Expand-only: earlier releases ignore both columns.
ALTER TABLE station ADD COLUMN tracking_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE station ADD COLUMN tally_after_event BIGINT NOT NULL DEFAULT 0;
UPDATE station SET tally_after_event = numbers_after_event WHERE tally_after_event = 0 AND numbers_after_event > 0;
