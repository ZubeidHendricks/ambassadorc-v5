-- Additive only. Apply to development; production schema changes go through Publish.
-- Each line records where it was approved to go. Only live instructions must be unique per
-- deduction, change type and salary month; the same list may be tried on the test server first.
ALTER TABLE qlink_maintenance_items ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT 'QA';
DROP INDEX IF EXISTS qlink_maintenance_items_one_per_month;
CREATE UNIQUE INDEX IF NOT EXISTS qlink_maintenance_items_one_live_per_month
 ON qlink_maintenance_items("emplNo",reference,"tranType","salaryMonth") WHERE target = 'LIVE' AND status NOT IN ('invalid','rejected');
