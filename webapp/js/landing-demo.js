// The landing's animation, over the background: a scene and a character become an image, and the image
// a video. The example is a character swap's saved result that has a saved video, chosen on the admin
// page, which also turns this on (settings landing_demo and landing_demo_swap, backend/src/settings.js).
// Shown only once its pictures are loaded; without an example, or if anything fails, not at all.
// The steps are the box's data-phase: refs, merge, image, video; the movement is in css/style.css.
(async () => {
  const box = document.getElementById("demo");
  const part = (name) => box.querySelector(`[data-part="${name}"]`);
  const video = part("video");
  const settings = await siteSettings; // index.html
  if (!settings?.landing_demo || !settings.landing_demo_swap) return;

  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const visible = () => (document.hidden ? new Promise((done) => {
    const check = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", check); done(); } };
    document.addEventListener("visibilitychange", check);
  }) : null);
  const load = (img, src) => { img.src = src; return img.decode(); };

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let hasVideo = false;
  try {
    const [swaps, videos] = await Promise.all([API.freeSwaps(), API.freeVideos()]);
    const swap = swaps.find((x) => x.id === settings.landing_demo_swap);
    const saved = swap && videos.find((x) => x.swap === swap.id);
    if (!saved) return;
    box.style.setProperty("--ratio", swap.width / swap.height);
    await Promise.all([load(part("scene"), API.libraryUrl(swap.scene, "thumb")), load(part("character"), API.libraryUrl(swap.character, "thumb")),
      load(part("image"), API.swapUrl(swap.id))]);
    // Whole, from memory, as the background's (index.html): Safari needs byte ranges otherwise.
    if (!still) {
      fetch(API.savedVideoUrl(saved.id)).then(async (res) => {
        if (!res.ok) return;
        video.src = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: "video/mp4" }));
        hasVideo = true;
      }).catch(() => {});
    }
  } catch (e) {
    return console.warn("The landing's animation:", e);
  }

  const phase = (name) => { box.dataset.phase = name; };
  phase(still ? "image" : "refs");
  box.hidden = false;
  if (still) return; // the image, with the two it's made from in its corner

  /** Plays the video once, 12 s at most; at once if the browser doesn't let it play. */
  async function play() {
    try {
      video.currentTime = 0;
      await video.play();
    } catch { return; }
    phase("video");
    await Promise.race([new Promise((done) => video.addEventListener("ended", done, { once: true })), wait(12000)]);
    video.pause();
    await wait(500);
  }
  for (;;) {
    phase("refs");
    await wait(2600);
    phase("merge");
    await wait(900);
    phase("image");
    await wait(2600);
    if (hasVideo) await play();
    await visible();
  }
})();
