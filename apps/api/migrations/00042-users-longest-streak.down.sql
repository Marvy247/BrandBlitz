-- Revert: drop longest_streak column (#742).
ALTER TABLE users DROP COLUMN IF EXISTS longest_streak;
