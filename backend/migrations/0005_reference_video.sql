-- A reference video, besides the 0 to 2 reference images (src/requests.js, checkVideo).
ALTER TABLE requests ADD COLUMN reference_video TEXT;   -- JSON {name, width, height, seconds, thumb}; null: none
ALTER TABLE requests ADD COLUMN upload_key_video TEXT;  -- its mp4 in R2
