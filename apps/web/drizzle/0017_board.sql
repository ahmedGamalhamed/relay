ALTER TABLE work_items ADD COLUMN place REAL;
ALTER TABLE work_items ADD COLUMN blocked_reason TEXT;
-- Smaller is higher, so tickets start in the order the board showed before: last updated first.
UPDATE work_items SET place = -updated_at;
CREATE INDEX IF NOT EXISTS idx_work_place ON work_items(column_id, place);
