-- Add longest_streak column to users table.
-- Tracks the user's all-time maximum streak so getStreakDetail can return
-- a true historical best rather than the current streak value (#742).
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS longest_streak INTEGER NOT NULL DEFAULT 0;

-- Back-fill: seed longest_streak from the current streak for existing rows so
-- we do not regress users who already have an active streak.
UPDATE users SET longest_streak = streak WHERE longest_streak < streak;
