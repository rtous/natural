// Joins videos one after the other into one mp4, in the browser: nothing is uploaded. Every frame is
// encoded again, so the videos can have any format, size and frame rate the browser can read.
// The work is done by Mediabunny (js/vendor) with the browser's own codecs (WebCodecs), as in js/video.js.
const VideoJoin = (() => {
  const MAX_SECONDS = 300;   // all the videos together: the result is kept in memory
  const MAX_EDGE = 1920;
  const RATE = 48000;        // the result's sound: 48 kHz stereo
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);

  class JoinError extends Error {}
  const CANT_READ = "This browser can't read that video. Try an MP4 (H.264) file, or another browser such as Chrome.";
  const CANT_JOIN = "This browser can't join videos. Please use a recent Chrome, Edge, Safari or Firefox.";

  const library = () => import(new URL("js/vendor/mediabunny.min.mjs", document.baseURI));

  /** Runs fn, and turns an unexpected error into one with a message for the user. */
  async function friendly(message, fn) {
    try {
      return await fn();
    } catch (e) {
      console.warn("Video editor:", e);
      throw e instanceof JoinError ? e : new Error(message);
    }
  }

  /** An open video: its tracks, and where its picture starts and how long it lasts. */
  async function open(M, file) {
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    try {
      const video = await input.getPrimaryVideoTrack();
      if (!video || !(await video.canDecode())) throw new JoinError(CANT_READ);
      const audio = await input.getPrimaryAudioTrack();
      const start = Math.max(0, await video.getFirstTimestamp());
      return {
        input, video, start,
        audio: audio && (await audio.canDecode()) ? audio : null,
        unreadableAudio: !!audio && !(await audio.canDecode()),
        seconds: (await video.computeDuration()) - start,
        width: await video.getDisplayWidth(), height: await video.getDisplayHeight(), // as seen: rotation applied
      };
    } catch (e) {
      input.dispose?.();
      throw e;
    }
  }

  /** {width, height, seconds, sound: "yes" | "no" | "unreadable"} of a chosen file. */
  const probe = (file) => friendly(CANT_READ, async () => {
    if (!("VideoEncoder" in window)) throw new JoinError(CANT_JOIN);
    const clip = await open(await library(), file);
    clip.input.dispose?.();
    if (!(clip.seconds > 0)) throw new JoinError(CANT_READ);
    return { width: clip.width, height: clip.height, seconds: clip.seconds,
             sound: clip.audio ? "yes" : clip.unreadableAudio ? "unreadable" : "no" };
  });

  /** The result's size: the first video's, up to 1920 px on the long edge. */
  function outputSize({ width, height }) {
    const k = Math.min(1, MAX_EDGE / Math.max(width, height));
    return { width: even(width * k), height: even(height * k) };
  }

  /** Nearly the same shape, as the site's own landscape sizes (544×320, 832×480, 1344×768): the video
   * then fills the result, losing a few % at the edges, instead of getting thin black borders. */
  const sameShape = (a, b) => Math.abs(Math.log((a.width / a.height) / (b.width / b.height))) < 0.08;

  /** A clip's sound as 48 kHz stereo, exactly as long as its picture; silence where it has none. */
  async function sound(M, clip, length) {
    const ctx = new OfflineAudioContext(2, length, RATE);
    if (clip.audio) {
      // All of it in one buffer at its own rate first: resampled piece by piece, the joints would click.
      let whole = null;
      for await (const { buffer, timestamp } of new M.AudioBufferSink(clip.audio).buffers(clip.start, clip.start + clip.seconds)) {
        whole ||= ctx.createBuffer(buffer.numberOfChannels, Math.ceil(clip.seconds * buffer.sampleRate), buffer.sampleRate);
        const at = Math.round((timestamp - clip.start) * whole.sampleRate);
        const skip = Math.max(0, -at);
        if (skip >= buffer.length || at >= whole.length) continue;
        for (let c = 0; c < whole.numberOfChannels; c++) {
          const data = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
          whole.copyToChannel(data.subarray(skip), c, Math.max(0, at));
        }
      }
      if (whole) {
        const node = new AudioBufferSourceNode(ctx, { buffer: whole });
        node.connect(ctx.destination); // mixes mono or surround to stereo
        node.start();
      }
    }
    return ctx.startRendering();
  }

  /** Joins the files in order. Returns {blob, width, height, seconds}. onProgress(0..1). */
  const join = (files, onProgress = () => {}) => friendly("Couldn't join these videos. Please try again, or try other files.", async () => {
    const M = await library();
    const clips = [];
    let output = null;
    try {
      for (const f of files) clips.push(await open(M, f));
      const total = clips.reduce((s, c) => s + c.seconds, 0);
      if (total > MAX_SECONDS) throw new JoinError(`The videos can last up to ${MAX_SECONDS / 60} minutes altogether.`);

      const size = outputSize(clips[0]);
      const bitrate = Math.round(Math.max(2_500_000, size.width * size.height * 4.5));
      const codec = await M.getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { ...size, bitrate });
      if (!codec) throw new JoinError(CANT_JOIN);
      const withSound = clips.some((c) => c.audio);
      const audioOptions = { numberOfChannels: 2, sampleRate: RATE, bitrate: 192_000 };
      const audioCodec = withSound ? await M.getFirstEncodableAudioCodec(["aac", "opus"], audioOptions) : null;
      if (withSound && !audioCodec) throw new JoinError(CANT_JOIN);

      const canvas = Object.assign(document.createElement("canvas"), size);
      const g = canvas.getContext("2d", { alpha: false });
      output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "in-memory" }), target: new M.BufferTarget() });
      const picture = new M.CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 });
      output.addVideoTrack(picture);
      const track = audioCodec ? new M.AudioBufferSource({ codec: audioCodec, bitrate: audioOptions.bitrate }) : null;
      if (track) output.addAudioTrack(track);
      await output.start();

      let offset = 0;      // where this clip starts in the result
      let samples = 0;     // sound written so far: from the total, so rounding never adds up
      for (const clip of clips) {
        const end = offset + clip.seconds;
        const addSound = async () => {
          if (!track) return;
          const length = Math.max(1, Math.round(end * RATE) - samples);
          samples += length;
          await track.add(await sound(M, clip, length));
        };
        const addPicture = async () => {
          // "contain": a video with quite another shape gets black borders, it isn't cut or stretched.
          const sink = new M.CanvasSink(clip.video, { ...size, fit: sameShape(clip, size) ? "cover" : "contain", poolSize: 2 });
          for await (const frame of sink.canvases(clip.start, clip.start + clip.seconds)) {
            const at = offset + Math.max(0, frame.timestamp - clip.start);
            const duration = Math.min(frame.duration, end - at);
            if (!(duration > 0)) continue;
            g.fillStyle = "#000";
            g.fillRect(0, 0, size.width, size.height);
            g.drawImage(frame.canvas, 0, 0);
            await picture.add(at, duration);
            onProgress(Math.min(1, (at + duration) / total));
          }
        };
        await Promise.all([addSound(), addPicture()]);
        offset = end;
      }
      await output.finalize();
      return { blob: new Blob([output.target.buffer], { type: "video/mp4" }), ...size, seconds: total };
    } catch (e) {
      if (output && output.state !== "finalized") await output.cancel().catch(() => {});
      throw e;
    } finally {
      clips.forEach((c) => c.input.dispose?.());
    }
  });

  return { probe, join, outputSize, sameShape, MAX_SECONDS };
})();
