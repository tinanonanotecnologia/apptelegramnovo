-- Add comment moderation without deleting existing comments or other tables.
-- Existing visible comments stay approved. Future inserts default to pending.
-- Run this migration before deploying code that reads reviews.status.
BEGIN;

ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved';

ALTER TABLE reviews ALTER COLUMN status SET DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'reviews'::regclass AND conname = 'reviews_status_check'
  ) THEN
    ALTER TABLE reviews ADD CONSTRAINT reviews_status_check
      CHECK (status IN ('pending', 'approved', 'rejected'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS reviews_status_created_at_idx ON reviews (status, created_at);
CREATE INDEX IF NOT EXISTS reviews_link_status_idx ON reviews (link_id, status);

COMMIT;
