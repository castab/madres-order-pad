-- Order numbers continue from the highest number in order_events after this event.
-- `npm run access -- reset-numbers` moves it to the newest event, so numbering starts over.
-- Expand-only: an earlier release ignores it and keeps counting from the overall highest.
ALTER TABLE station ADD COLUMN numbers_after_event BIGINT NOT NULL DEFAULT 0;
