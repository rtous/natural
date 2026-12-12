-- Requests with 0, 1 or 2 images, on one of two RunPod endpoints (src/requests.js, create).
-- requests.reference is now a JSON list, one {name, width, height, thumb} per image; rows from
-- before this migration have a single object.
ALTER TABLE requests ADD COLUMN image_use TEXT;        -- 'reference' | 'frames' (first and last); null: no images
ALTER TABLE requests ADD COLUMN upload_key_2 TEXT;     -- the second image in R2
ALTER TABLE requests ADD COLUMN runpod_endpoint TEXT;  -- the endpoint its job was sent to; null: RUNPOD_ENDPOINT_ID
