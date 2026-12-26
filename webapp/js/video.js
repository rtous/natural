// Reference videos, made small in the browser before uploading: 320p on the short edge (as the
// Small size), 24 fps, silent, the first 10 s; on Generate, trimmed to the new video's length. The model uses at most as many frames as the new video has
// and the endpoint resizes them to 320p anyway, so nothing useful is lost and the upload is ~1-2 MB.
// The work is done by Mediabunny (js/vendor, MPL-2.0: https://mediabunny.dev) with the browser's own
// codecs (WebCodecs), loaded only when a video is chosen.
const RefVideo = (() => {
  const SHORT_EDGE = 320;
  const FPS = 24;
  // 243 frames are 10.1 s; a little more, so rounding never leaves the model short of frames.
  const MAX_SECONDS = 10.4;
  const MIN_SECONDS = 1; // the model needs 22 frames
  const BITRATE = 1_200_000;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);

  class RefVideoError extends Error {}
  const CANT_READ = "This browser can't read that video. Try an MP4 (H.264) file, or another browser such as Chrome.";

  const dataUrl = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });

  /** {name, width, height, seconds, original (the file's own length), dataUrl, thumb, url}: a small mp4 made from the file.
   * onProgress(0..1). Throws an Error with a message for the user. */
  async function prepare(file, onProgress) {
    try {
      return await convert(file, onProgress);
    } catch (e) {
      console.warn("Reference video:", e);
      throw e instanceof RefVideoError ? e : new Error(CANT_READ);
    }
  }

  async function convert(file, onProgress) {
    if (!("VideoEncoder" in window)) throw new RefVideoError("This browser can't prepare videos. Please use a recent Chrome, Edge, Safari or Firefox.");
    const M = await import(new URL("js/vendor/mediabunny.min.mjs", document.baseURI));
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new RefVideoError(CANT_READ);
      const start = Math.max(0, await track.getFirstTimestamp());
      const seconds = (await track.computeDuration()) - start;
      if (seconds < MIN_SECONDS) throw new RefVideoError("That video is too short: it must last at least 1 second.");

      const [w, h] = [await track.getDisplayWidth(), await track.getDisplayHeight()]; // as seen: rotation applied
      const k = Math.min(1, SHORT_EDGE / Math.min(w, h));
      const size = { width: even(w * k), height: even(h * k) };
      const codec = await M.getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { ...size, bitrate: BITRATE });
      if (!codec) throw new RefVideoError("This browser can't prepare videos. Please try another one, such as Chrome.");
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "in-memory" }), target: new M.BufferTarget() });
      const conversion = await M.Conversion.init({
        input, output,
        trim: { start, end: start + Math.min(seconds, MAX_SECONDS) },
        video: { ...size, fit: "fill", frameRate: FPS, codec, bitrate: BITRATE, forceTranscode: true, allowRotationMetadata: false },
        audio: { discard: true },
        tags: {}, // no location or device names from the original
      });
      if (!conversion.isValid) throw new RefVideoError(CANT_READ);
      if (onProgress) conversion.onProgress = onProgress;
      await conversion.execute();

      const blob = new Blob([output.target.buffer], { type: "video/mp4" });
      return {
        name: file.name, ...size, seconds: Math.round(Math.min(seconds, 10) * 10) / 10, original: Math.round(seconds * 10) / 10,
        dataUrl: await dataUrl(blob), thumb: await thumbnail(M, blob), url: URL.createObjectURL(blob),
      };
    } finally {
      input.dispose?.();
    }
  }

  /** A prepared video cut to its first `frames` frames, the new video's length: what is uploaded. The
   * form keeps the long one, so a longer length can be chosen later. Nothing is encoded again. */
  async function trim(video, frames) {
    const end = frames / FPS;
    const M = await import(new URL("js/vendor/mediabunny.min.mjs", document.baseURI));
    const source = await (await fetch(video.dataUrl)).blob();
    const input = new M.Input({ source: new M.BlobSource(source), formats: M.ALL_FORMATS });
    try {
      if ((await input.computeDuration()) <= end + 0.001) return video;
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "in-memory" }), target: new M.BufferTarget() });
      const conversion = await M.Conversion.init({ input, output, trim: { start: 0, end }, tags: {} });
      if (!conversion.isValid) throw new Error("can't trim");
      await conversion.execute();
      return { ...video, seconds: Math.round(end * 10) / 10, dataUrl: await dataUrl(new Blob([output.target.buffer], { type: "video/mp4" })) };
    } catch (e) {
      console.warn("Reference video, trimming:", e);
      throw new Error("Your reference video couldn't be trimmed. Please remove it and add it again.");
    } finally {
      input.dispose?.();
    }
  }

  /** A frame of a video track as a canvas, its size multiplied by scale(width, height), at most 1. */
  async function frameAt(M, track, timestamp, scale) {
    const [w, h] = [await track.getDisplayWidth(), await track.getDisplayHeight()];
    const k = Math.min(1, scale(w, h));
    const sink = new M.CanvasSink(track, { width: even(w * k), height: even(h * k), fit: "fill" });
    const { canvas } = await sink.getCanvas(timestamp);
    const c = document.createElement("canvas"); // the sink's can be an OffscreenCanvas, without toDataURL
    c.width = canvas.width;
    c.height = canvas.height;
    c.getContext("2d").drawImage(canvas, 0, 0);
    return c;
  }

  /** The converted video's first frame, as a small JPEG data URI. */
  async function thumbnail(M, blob) {
    const input = new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    const c = await frameAt(M, track, await track.getFirstTimestamp(), (w, h) => 240 / Math.max(w, h));
    input.dispose?.();
    return c.toDataURL("image/jpeg", 0.8);
  }

  /** The middle frame of a video file, as a JPEG Blob of the size the library's images have (js/library.js):
   * what stands for the video when an AI model describes it (API.describePicture). Throws an Error with
   * a message for the user. */
  async function middleFrame(file) {
    let input;
    try {
      const M = await import(new URL("js/vendor/mediabunny.min.mjs", document.baseURI));
      input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new RefVideoError(CANT_READ);
      const start = Math.max(0, await track.getFirstTimestamp());
      const c = await frameAt(M, track, (start + (await track.computeDuration())) / 2,
        (w, h) => Math.min(1024 / Math.min(w, h), 2048 / Math.max(w, h)));
      return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("no JPEG"))), "image/jpeg", 0.9));
    } catch (e) {
      console.warn("Middle frame:", e);
      throw e instanceof RefVideoError ? e : new Error(CANT_READ);
    } finally {
      input?.dispose?.();
    }
  }

  return { prepare, trim, middleFrame };
})();
