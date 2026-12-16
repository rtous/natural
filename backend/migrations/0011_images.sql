-- Images (image_generation/, their own RunPod endpoint) are requests too: same queue, credit,
-- webhook and clean-up as videos. `media` says which; the result's key stays in video_key.
ALTER TABLE requests ADD COLUMN media TEXT NOT NULL DEFAULT 'video';
