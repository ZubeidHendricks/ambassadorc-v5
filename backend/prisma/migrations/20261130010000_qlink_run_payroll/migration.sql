-- Additive only. Apply to development; production schema changes go through Publish.
ALTER TABLE qlink_maintenance_runs ADD COLUMN IF NOT EXISTS payroll TEXT NOT NULL DEFAULT '1';
