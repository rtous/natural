-- How many files of their own each user had described today (src/describe.js, describePicture), for its
-- daily limit. Only the count: neither the files nor the descriptions are stored.
ALTER TABLE users ADD COLUMN describe_day TEXT;                         -- UTC, YYYY-MM-DD
ALTER TABLE users ADD COLUMN describe_count INTEGER NOT NULL DEFAULT 0; -- that day
