// The "New video" form.
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("form");
  const prompt = $("prompt");
  const audioPrompt = $("audio-prompt"); // music and sounds: the backend adds it after the prompt
  // The camera angle and technical texts, filled in (new.html) and editable. The angle and the framing
  // chosen are sent as one camera text (Guides.camera). The backend adds them to the prompt, or to a
  // guided prompt's description of the shot (js/guides.js, build).
  const cameraAngle = $("camera-angle");
  const technicalPrompt = $("technical-prompt");
  // Advanced settings' manual prompt: if not empty, the model gets it as it is, instead of the one made
  // from the form's other texts, which aren't checked nor sent.
  const manualPrompt = $("manual-prompt");
  const manual = () => manualPrompt.value.trim();
  manualPrompt.addEventListener("input", () => { $("err-manual").hidden = true; render(); });

  // A reference video, besides the images: { name, width, height, seconds, dataUrl, thumb, url }, made
  // small in the browser (js/video.js). Not used with a first or last frame.
  let video = null;
  let preparing = null; // the file being made small
  const videoSlot = $("video-slot");

  // Up to two images, in two slots, used as references or as the video's first and last frame. The
  // backend picks the model: references -> Ref2VA; frames, or nothing at all -> FL2VA.
  const images = [null, null]; // each { name, width, height, dataUrl, thumb, url, source, description } (js/refs.js)
  const slots = [...form.querySelectorAll(".slot[data-slot]")];

  const TEXT = {
    reference: {
      use: "The people, objects or places the video should feature. The model places them freely in a new scene.",
      slots: ["Image 1", "Image 2 (optional)"],
      prompt: "Describe the subject as it looks in the image, then what happens. Refer to your images as “image 1” and “image 2”.",
      placeholder: 'The woman in image 1 walks along a beach at sunset, smiles at the camera and says "What a beautiful evening."',
      example: 'The person in image 1 walks slowly toward the camera along a city street at dusk, keeping their look and clothes from image 1, then stops, smiles and says "Good evening."',
    },
    // References, but only a video.
    video: {
      prompt: "Describe the new video, and what to take from the reference one: the movement, the subject, the camera or the style. Call it “video 1”.",
      placeholder: 'A silver robot dances on a neon-lit stage with the same movements as the person in video 1. The camera stays still.',
      example: 'A clay puppet makes the same movements as the subject in video 1, in a miniature town made of cardboard. The camera follows as in video 1.',
    },
    // A video and an image: typically, the video's movement with the image's subject.
    swap: {
      prompt: "Say what to take from the video and what from the image, and describe who is in each. Call them “video 1” and “image 1”.",
      placeholder: "[video editing] The target video is an edited version of video 1. The young woman with short black hair in video 1 is replaced by the woman from image 1, who has long dark hair and a dark dress. She performs the same movements. The background, light and camera of video 1 are kept.",
      example: "[video editing] The target video is an edited version of video 1. The young woman with short black hair in video 1 is replaced by the woman from image 1, who has long dark hair and a dark dress. She performs the same movements. The background, light and camera of video 1 are kept.",
    },
    swap2: {
      prompt: "Say what to take from the video and what from each image, and describe what is in each. Call them “video 1”, “image 1” and “image 2”.",
      placeholder: "[reference generation] The woman from image 1, with long dark hair and a dark dress, stands in the place of image 2, a sunny meadow with flowers. She makes the movements of the person in video 1, with the same timing: she raises both arms high, opens them wide to the sides, then squats down.",
      example: "[reference generation] The woman from image 1, with long dark hair and a dark dress, stands in the place of image 2, a sunny meadow with flowers. She makes the movements of the person in video 1, with the same timing: she raises both arms high, opens them wide to the sides, then squats down.",
    },
    frames: {
      use: "The video starts from the first image exactly as it is and, if you add a second one, ends at it.",
      slots: ["First frame", "Last frame (optional)"],
      prompt: "Describe what happens from the first frame on: movement, camera and speech.",
      placeholder: 'She turns toward the sea, then looks back at the camera and smiles. The camera moves slowly closer.',
      example: 'The scene comes to life: a light breeze moves the hair and the clothes, the camera slowly moves closer, and the light gets warmer.',
    },
    none: {
      use: "No images: the video is made from your prompt alone, so describe everything in it.",
      prompt: "Describe the whole scene: who or what is in it, the place, what happens and the camera.",
      placeholder: 'A red fox walks through a snowy forest at dawn, stops and looks at the camera. The camera follows it at ground level.',
      example: 'A small wooden boat drifts on a misty lake at sunrise, seen from the shore. The camera slowly moves toward it as the fog clears.',
    },
  };

  // The kind of video (js/guides.js), or "own" for the user's own prompt. Chosen for each combination of
  // files, as each has its own guides; what is typed in a field is kept for the others that have it.
  // auto: what the form itself wrote in a field (Guides.autofill).
  const guides = { chosen: {}, fields: {}, auto: {} };
  const filesOf = (s) => ({ use: s.imageUse, images: images.filter(Boolean).length, video: s.withVideo });
  const filesKey = (files) => `${files.use}-${files.images}-${files.video}`;
  /** The guide in use, or null with the user's own prompt. Until one is chosen: the first one, or their
   * own if they already wrote it, or if there are no files to explain. */
  function guideFor(s) {
    const files = filesOf(s);
    const chosen = guides.chosen[filesKey(files)] || (prompt.value.trim() || !files.use ? "own" : null);
    return chosen === "own" ? null : Guides.available(files).find((g) => g.id === chosen) || Guides.available(files)[0];
  }

  // The images stay in the slot they were put in. A lone reference in the second one is "image 2" in the
  // form, and "image 1" in what is sent (js/guides.js, loneSent).
  const lone = () => val("use") === "reference" && !images[0] && !!images[1];
  const shown = (text) => (lone() ? Guides.loneShown(text) : text);
  const sent = (text) => (lone() ? Guides.loneSent(text) : text);
  const sentFields = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, sent(v)]));
  /** The image that gives the shape: the first one. A last frame alone doesn't. */
  const lead = () => images[0] || (lone() ? images[1] : null);

  const val = (name) => form.querySelector(`input[name="${name}"]:checked`).value;

  const sameRatio = (a, b) => Math.abs(Math.log(a.width / a.height) - Math.log(b.width / b.height)) < 0.06;

  function state() {
    const use = val("use");
    const given = images.filter(Boolean);
    const withVideo = use === "reference" && !!video;
    const imageUse = given.length ? use : withVideo ? "reference" : null;
    // The shape is the first image's when starting from it. With references it can be matched too: to
    // the video if there is one (users put an image's look on a video, not the reverse), or to the first image.
    const refImages = imageUse === "reference" && given.length > 0;
    $("match-choice").hidden = imageUse !== "reference";
    const match = imageUse === "frames" || (imageUse === "reference" && val("match") === "yes");
    const shapeFile = withVideo ? video : given[0];
    // "Image's own size" keeps the image's shape too, so it needs "Match the image".
    const refOpt = form.querySelector('input[name="size"][value="reference"]');
    refOpt.disabled = !match || !lead() || withVideo;
    if (refOpt.disabled && refOpt.checked) form.querySelector('input[name="size"][value="small"]').checked = true;
    const aspect = match ? (withVideo ? "video" : "image") : val("aspect");
    const fits = (shape) => given.every((i) => Shapes.matches(i.width, i.height, shape));
    const sameShape = !match && fits(aspect);
    const s = {
      prompt: prompt.value.trim(),
      audio_prompt: audioPrompt.value.trim(),
      // With two references the angle and the framing are the scene's, and part of its description. A first
      // frame has its own already, and its look.
      camera_prompt: use === "frames" || imageUse === "reference" && given.length + withVideo > 1 ? "" : Guides.camera(cameraAngle.value, val("framing")),
      technical_prompt: use === "frames" ? "" : technicalPrompt.value.trim(),
      quality: val("quality"),
      size: val("size"),
      aspect_ratio: aspect,
      // Reference images only. When they have the video's shape padding changes nothing: send the default.
      // With a file's shape and images of another one, no padding: they would get borders.
      match_composition: !refImages ? undefined
        : match ? given.every((i) => sameRatio(i, shapeFile)) : sameShape || val("compo") === "keep",
      frames: Number(val("length")),
      sameShape,
      imageUse,
      refImages,
      withVideo,
    };
    // Long videos at Full quality or the Large size would run past the endpoint's time or memory:
    // those lengths are disabled, and a disabled choice falls back to the longest allowed.
    s.maxFrames = UI.maxFrames(s.quality, Pricing.tier(toInput(s)), withVideo);
    for (const l of UI.LENGTHS) {
      form.querySelector(`input[name="length"][value="${l.frames}"]`).disabled = l.frames > s.maxFrames;
    }
    if (s.frames > s.maxFrames) {
      form.querySelector(`input[name="length"][value="${s.maxFrames}"]`).checked = true;
      s.frames = s.maxFrames;
      // The length is above the choices that limit it, maybe out of sight: say that it changed.
      UI.toast(`Length changed to ${UI.LENGTHS.find((l) => l.frames === s.frames).seconds} s, the longest for this quality and size${withVideo ? " with a reference video" : ""}.`);
    }
    return s;
  }

  // The endpoint's "input". "Image's own size" is sent as explicit height/width.
  function toInput(s) {
    const { sameShape, maxFrames, imageUse, refImages, withVideo, ...input } = s;
    if (input.size === "reference") {
      const d = lead() && Shapes.fromImageNative(lead().width, lead().height);
      delete input.size;
      if (d) Object.assign(input, { height: d.height, width: d.width });
    }
    return input;
  }

  // ---------------------------------------------------------------- images
  function loadFile(n, file, source, description) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return UI.toast("Please use a JPG, PNG or WebP image.", "error");
    if (file.size > 20 * 1024 * 1024) return UI.toast("That image is over 20 MB.", "error");
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const first = !images.some(Boolean);
      images[n] = {
        name: file.name,
        width: img.naturalWidth,
        height: img.naturalHeight,
        // What is sent: the endpoint resizes references to a 1024-px short edge (GPU_TYPE big),
        // so more is wasted upload. Smaller images are sent at their own size.
        dataUrl: scaled(img, 1024, 0.9, "short"),
        thumb: scaled(img, 240, 0.8),
        url,
        source,
        description,
      };
      $("err-image").hidden = true;
      // Preselect the closest standard shape for "Choose a shape".
      if (first && !video) {
        const c = Shapes.closest(images[n].width, images[n].height);
        form.querySelector(`input[name="aspect"][value="${c}"]`).checked = true;
      }
      render();
      describeOwn();
    };
    img.onerror = () => UI.toast("Couldn't read that image.", "error");
    img.src = url;
  }

  // A JPEG copy whose long edge (or short edge, with edge "short") is at most `max` px.
  function scaled(img, max, q, edge = "long") {
    const pick = edge === "short" ? Math.min : Math.max;
    const k = Math.min(1, max / pick(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", q);
  }

  /** The user's own files are described, to fill in the prompt. Of the images used as references, one is
   * usually a person: the second, to put in the first one; with a video, the first. */
  function describeOwn() {
    const person = val("use") !== "reference" ? -1 : video || preparing ? 0 : 1;
    images.forEach((i, n) => Refs.describe(i, n === person ? "character" : "scene", render));
    Refs.describe(video, "scene", render);
  }
  /** The files in use, with their descriptions, for Guides.autofill. */
  const described = (s) => [
    ...images.filter(Boolean).map((i, n) => ({ file: n, name: s.imageUse === "frames" ? ["First frame", "Last frame"][n] : `Image ${n + 1}`, text: i.description, own: !i.source?.library })),
    ...(s.withVideo ? [{ file: "video", name: "Video 1", text: video.description, own: true }] : []),
  ];
  Refs.showUploads(form);
  slots.forEach((slot, n) => {
    const input = slot.querySelector("input[type=file]");
    const dz = slot.querySelector(".dropzone");
    slot.querySelector('[data-act="remove"]').addEventListener("click", (e) => { e.preventDefault(); images[n] = null; $("err-image").hidden = true; render(); });
    if (!UserUploads.ENABLED) return;
    input.addEventListener("change", () => {
      loadFile(n, input.files[0]);
      input.value = ""; // so the same file can be chosen again after removing it
    });
    slot.querySelector('[data-act="change"]').addEventListener("click", (e) => { e.preventDefault(); input.click(); });
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
    dz.addEventListener("drop", (e) => loadFile(n, e.dataTransfer.files[0]));
  });

  // ---------------------------------------------------------------- the library and the user's images
  // js/refs.js: the picked image comes back as a file, taken as if the user had chosen it.
  slots.forEach((slot, n) => {
    slot.querySelector('[data-act="library"]').addEventListener("click", () => Refs.library((f, source, item) => loadFile(n, f, source, item.description),
      n === 1 && val("use") === "reference" ? "character" : "scene")); // image 2 is usually the person; a last frame isn't
    slot.querySelector('[data-act="mine"]').addEventListener("click", () => Refs.mine((f, source, r) => loadFile(n, f, source, Refs.madeFrom(r))));
  });

  // "Prompt only": the files are set aside, not deleted, and come back with the other tabs. Meanwhile
  // the form is as with no files at all, so nothing else needs to know about this tab.
  let setAside = null;
  $("use").addEventListener("change", () => {
    if (val("use") === "none") {
      if (images.some(Boolean) || video || preparing) {
        setAside = { images: [...images], video };
        images.fill(null);
        video = null;
        preparing = null; // a video being made small is dropped
      }
    } else if (setAside) {
      if (!images.some(Boolean) && !video) {
        setAside.images.forEach((i, n) => (images[n] = i));
        video = setAside.video;
      }
      setAside = null;
    }
  });

  // ---------------------------------------------------------------- video
  async function loadVideo(file) {
    if (!file || !UserUploads.ENABLED) return;
    if (!file.type.startsWith("video/") && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name)) return UI.toast("Please use a video file.", "error");
    preparing = file;
    showProgress(0);
    render();
    let made = null, error = null;
    try {
      made = await RefVideo.prepare(file, (p) => preparing === file && showProgress(p));
    } catch (e) {
      error = e;
    }
    if (preparing !== file) return; // removed, or another one chosen meanwhile
    preparing = null;
    if (error) UI.toast(error.message, "error");
    else {
      video = made;
      // Preselect its closest standard shape for "Choose a shape".
      form.querySelector(`input[name="aspect"][value="${Shapes.closest(video.width, video.height)}"]`).checked = true;
    }
    render();
    describeOwn();
  }

  function showProgress(p) {
    videoSlot.querySelector("[data-percent]").textContent = `${Math.round(p * 100)}%`;
    videoSlot.querySelector(".progress span").style.width = `${p * 100}%`;
  }

  if (UserUploads.ENABLED) {
    const input = videoSlot.querySelector("input[type=file]");
    const dz = videoSlot.querySelector(".dropzone");
    input.addEventListener("change", () => { const f = input.files[0]; input.value = ""; loadVideo(f); });
    // The preview plays only the part that will be used.
    const preview = videoSlot.querySelector("video");
    preview.addEventListener("timeupdate", () => { if (preview.currentTime >= Number(val("length")) / 24) preview.currentTime = 0; });
    videoSlot.querySelector('[data-act="change"]').addEventListener("click", (e) => { e.preventDefault(); input.click(); });
    videoSlot.querySelector('[data-act="remove"]').addEventListener("click", (e) => { e.preventDefault(); video = null; render(); });
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
    dz.addEventListener("drop", (e) => loadVideo(e.dataTransfer.files[0]));
  }

  // ---------------------------------------------------------------- prompt
  function insertAtCursor(text) {
    const { selectionStart: a, selectionEnd: b, value } = prompt;
    if (a > 0 && !/\s/.test(value[a - 1])) text = " " + text;
    prompt.value = value.slice(0, a) + text + value.slice(b);
    prompt.focus();
    prompt.selectionStart = prompt.selectionEnd = a + text.length;
    render();
  }
  form.querySelectorAll("[data-insert]").forEach((el) =>
    el.querySelector("button").addEventListener("click", () => insertAtCursor(el.dataset.insert === "video" ? "video 1" : `image ${Number(el.dataset.insert) + 1}`)));
  const textFor = (s) => TEXT[!s.withVideo ? s.imageUse || "none" : !s.refImages ? "video" : images[0] && images[1] ? "swap2" : "swap"];
  $("example").addEventListener("click", () => { prompt.value = shown(textFor(state()).example); render(); });
  [audioPrompt, cameraAngle, technicalPrompt].forEach((t) => t.addEventListener("input", () => render()));

  $("guides").addEventListener("change", (e) => {
    guides.chosen[filesKey(filesOf(state()))] = e.target.value; // then the form's "change" renders
    $("err-guide").hidden = $("err-prompt").hidden = true;
  });
  $("guide-fields").addEventListener("input", (e) => {
    guides.fields[e.target.dataset.field] = e.target.value;
    $("err-guide").hidden = true;
    render();
  });
  $("switch-full").addEventListener("click", () => {
    form.querySelector('input[name="quality"][value="full"]').checked = true;
    render();
  });

  /** The choice of guide and its fields. Rebuilt only when they change, to keep the cursor in place. */
  function renderGuides(s) {
    const files = filesOf(s);
    const guide = guideFor(s);
    const box = $("guides");
    const filesShown = `${filesKey(files)}-${lone()}`;
    if (box.dataset.files !== filesShown) {
      box.dataset.files = filesShown;
      box.innerHTML = [...Guides.available(files), { id: "own", title: "Write my own prompt", desc: "Free text, for anything else." }].map((g) =>
        `<label class="option"><input type="radio" name="guide" value="${g.id}"><span class="option-body"><span class="option-title">${UI.esc(shown(g.title))}</span>` +
        `<span class="muted small">${UI.esc(shown(g.desc))}</span></span></label>`).join("");
      $("err-guide").hidden = $("err-prompt").hidden = true;
    }
    box.querySelector(`input[value="${guide?.id || "own"}"]`).checked = true;
    if (guide) Guides.autofill(guides, guide, files, described(s));
    const fields = $("guide-fields");
    const key = `${guide?.id}-${files.images}-${lone()}`;
    if (fields.dataset.key !== key) {
      fields.dataset.key = key;
      fields.innerHTML = (guide?.fields || []).map((x) =>
        `<label class="field-label" for="g-${x.id}">${UI.esc(shown(Guides.label(x, files.images)))}${x.optional ? ' <span class="muted small">Optional</span>' : ""}</label>` +
        (x.hint ? `<p class="muted small">${UI.esc(x.hint)}</p>` : "") +
        (Guides.warning(x, files) ? `<div class="hint warn small" id="w-${x.id}">${UI.esc(Guides.warning(x, files))}</div>` : "") +
        `<textarea id="g-${x.id}"${Guides.warning(x, files) ? ` aria-describedby="w-${x.id}"` : ""} data-field="${x.id}" rows="${x.long ? 3 : 2}" maxlength="${Guides.MAX_FIELD}" placeholder="${UI.esc(`For example: ${x.placeholder}`)}"></textarea>`).join("");
    }
    fields.querySelectorAll("textarea").forEach((t) => { // only if it changed, to keep the cursor in place
      const text = guides.fields[t.dataset.field] || "";
      if (t.value !== text) t.value = text;
    });
    $("own-prompt").hidden = !!guide;
    $("guide-full").hidden = !(guide?.full && s.quality !== "full");
  }

  /** Advanced settings: the prompt as the model gets it, once there is one. */
  function renderSentPrompt(s) {
    const files = filesOf(s);
    const guide = guideFor(s);
    const ready = guide && !Guides.problem(guide.id, guides.fields, files);
    const text = !noFrame() && (ready || (!guide && s.prompt)) ? Guides.modelPrompt({ prompt: sent(s.prompt), guide: guide && { task: guide.id, fields: sentFields(guides.fields) },
      camera: sent(s.camera_prompt), technical: sent(s.technical_prompt), audio: sent(s.audio_prompt), images: files.images, video: s.withVideo, frames: s.frames }) : "";
    $("sent-prompt").hidden = !text;
    $("sent-prompt").textContent = text;
    $("sent-prompt-empty").hidden = !!text;
    $("sent-prompt-unused").hidden = !manual();
  }
  prompt.addEventListener("input", () => { $("err-prompt").hidden = true; render(); });

  $("switch-fast").addEventListener("click", () => {
    form.querySelector('input[name="quality"][value="turbo4"]').checked = true;
    render();
  });

  form.addEventListener("change", render);

  // ---------------------------------------------------------------- saved videos
  // For some first frames there is a saved video (backend/src/saved-videos.js): given at once, free, if
  // everything else is as the form had it: no last frame, and its own settings, texts and random seed.
  let freeVideos = [];
  const loadFreeVideos = () => API.freeVideos().then((x) => { freeVideos = x; render(); }, (e) => console.warn("Free videos:", e));
  const isDefault = (name) => form.querySelector(`input[name="${name}"]:checked`).defaultChecked;
  function savedFor(s) {
    const source = images[0]?.source;
    if (s.imageUse !== "frames" || !source || images[1]) return null;
    const guide = guideFor(s);
    if (manual() || guide?.id !== "animate" || SeedField.own || !["quality", "size", "length"].every(isDefault)
      || audioPrompt.value !== audioPrompt.defaultValue
      || guide.fields.some((x) => guides.fields[x.id] && guides.fields[x.id] !== guides.auto[x.id])) return null; // emptied: nothing asked
    return freeVideos.find((x) => (source.library ? x.library === source.library : source.swap && x.swap === source.swap)) || null;
  }

  // ---------------------------------------------------------------- render
  /** A tip when the prompt and the images don't go together, or null. */
  function promptHint(s) {
    if (!s.prompt) return null;
    // Also as the model's own tags, <Picture 1> (the backend turns "image 1" into them).
    const both = /(image|picture)s\s+1\s*(,|and|&|or)\s*2/i.test(s.prompt);
    const names = (n) => both || new RegExp(`(image|picture)\\s*${n}`, "i").test(s.prompt);
    const namesVideo = /video\s*1/i.test(s.prompt);
    if (s.imageUse === "reference") {
      const absent = s.refImages && [1, 2].find((n) => !images[n - 1] && names(n));
      if (absent) return `The prompt mentions “image ${absent}”, but there is no image ${absent}.`;
      const missing = [1, 2].filter((n) => images[n - 1] && !names(n)).map((n) => `“image ${n}”`);
      if (s.withVideo && !namesVideo) missing.push("“video 1”");
      if (namesVideo && !s.withVideo) return "The prompt mentions “video 1”, but no reference video is added.";
      return missing.length ? `Tip: the prompt doesn't mention ${missing.join(" or ")}. Naming it tells the model what to take from it.` : null;
    }
    if (names(1) || names(2) || namesVideo)
      return s.imageUse ? "“Image 1”, “image 2” and “video 1” are for references. Here, just describe what happens from the first frame on."
        : "The prompt mentions an image or a video, but none is added. Add it above, or describe the subject in words.";
    return null;
  }

  /** In First and last frame there is nothing to write nor to generate until there is a frame. */
  const noFrame = () => val("use") === "frames" && !images.some(Boolean);
  let sending = false; // the request is on its way: Generate stays disabled

  function render() {
    const s = state();

    const wait = noFrame();
    $("prompt-body").hidden = wait;
    $("prompt-wait").hidden = $("submit-wait").hidden = !wait;
    manualPrompt.disabled = wait;
    $("submit").disabled = wait || sending;
    $("images-optional").hidden = val("use") === "frames";

    const image = lead();
    const two = !!(images[0] && images[1]);
    const shaper = s.withVideo ? video : image; // the file that gives the video's shape, when matched
    const matched = ["image", "video"].includes(s.aspect_ratio);
    const text = textFor(s);

    $("camera-block").hidden = !s.camera_prompt; // the framing always has a text, so: two references, or first / last frame
    $("technical-block").hidden = val("use") === "frames"; // not by the text, which can be empty
    $("framing-desc").textContent = Guides.FRAMING[val("framing")].desc;

    // images
    const use = val("use");
    $("use-desc").textContent = TEXT[use].use;
    $("slots").hidden = use === "none";
    slots.forEach((slot, n) => {
      if (use === "none") return;
      const i = images[n];
      slot.querySelector(".slot-title").textContent = TEXT[use].slots[n];
      slot.querySelector(".dz-empty").hidden = !!i;
      slot.querySelector(".dz-filled").hidden = !i;
      slot.querySelector('[data-act="mine"]').hidden = !API.currentUser();
      if (!i) return;
      const img = slot.querySelector("img");
      if (img.src !== i.url) img.src = i.url;
      slot.querySelector(".dz-name").textContent = i.name;
      slot.querySelector(".dz-meta").textContent = `${i.width}×${i.height} · ${Shapes.describe(i.width, i.height)} · ${Shapes.ratioLabel(i.width, i.height)}${Refs.isDescribing(i) ? " · writing its description…" : ""}`;
    });
    videoSlot.hidden = use !== "reference" || !UserUploads.ENABLED;
    const [empty, busy] = videoSlot.querySelectorAll(".dz-empty");
    empty.hidden = !!(video || preparing);
    busy.hidden = !preparing;
    const newSeconds = UI.LENGTHS.find((l) => l.frames === s.frames).seconds;
    videoSlot.querySelector("[data-length]").textContent = `${newSeconds} s`;
    videoSlot.querySelector(".dz-filled").hidden = !video || !!preparing;
    if (video) {
      const el = videoSlot.querySelector("video");
      if (el.src !== video.url) el.src = video.url;
      videoSlot.querySelector(".dz-name").textContent = video.name;
      const length = video.original ?? video.seconds;
      const cut = !matched && !Shapes.matches(video.width, video.height, s.aspect_ratio);
      videoSlot.querySelector(".dz-meta").textContent = `“video 1” · ${length} s · ${Shapes.describe(video.width, video.height)}${cut ? " · its edges are cropped to the new video's shape" : ""}${Refs.isDescribing(video) ? " · writing its description…" : ""}`;
      const note = videoSlot.querySelector(".dz-trim");
      note.hidden = length <= s.frames / 24;
      note.textContent = `Trimmed to its first ${newSeconds} s, the length of the new video.`;
    }
    $("frames-shape-hint").hidden = !(use === "frames" && images[0] && images[1] && !sameRatio(images[0], images[1]));
    $("match-title").textContent = s.withVideo ? "Match the video" : "Match the image";
    $("choose-desc").textContent = `Landscape, portrait or square, whatever the ${s.withVideo ? "reference video" : "image"}'s shape.`;
    $("match-desc").textContent = s.withVideo
      ? `The new video will be ${Shapes.describe(video.width, video.height)}, like the reference video, so its framing is kept.${s.refImages ? ` The shape of the image${two ? "s" : ""} doesn't matter.` : ""}`
      : image
      ? `The video will be ${Shapes.describe(image.width, image.height)}, like ${two ? "image 1" : "the image"} (${Shapes.ratioLabel(image.width, image.height)}), so its composition is kept as it is.`
      : "The video takes the image's shape, so its composition is kept as it is.";

    // prompt
    renderGuides(s);
    renderSentPrompt(s);
    const n = prompt.value.length;
    $("prompt-count").textContent = `${n} character${n === 1 ? "" : "s"}`;
    $("prompt-desc").textContent = shown(text.prompt);
    prompt.placeholder = shown(text.placeholder);
    form.querySelectorAll("[data-insert]").forEach((el) =>
      (el.hidden = el.dataset.insert === "video" ? !s.withVideo : s.imageUse !== "reference" || !images[Number(el.dataset.insert)]));
    const hint = promptHint(s);
    $("prompt-hint").hidden = !hint;
    $("prompt-hint").textContent = hint || "";

    // shape
    $("frames-shape").hidden = s.imageUse !== "frames";
    $("custom-shape").hidden = matched;
    $("composition-block").hidden = !s.refImages || s.sameShape;
    $("composition-same").hidden = !s.refImages || !s.sameShape;
    $("compo-title").textContent = two
      ? "Not all the images have the video's shape. What should happen to their composition?"
      : "The image's shape differs from the video's. What should happen to its composition?";
    $("composition-same").textContent = two
      ? "The images already have this shape, so their composition is kept with no borders."
      : "The image already has this shape, so its composition is kept with no borders.";
    if (!matched) {
      const [h, w] = Shapes.SIZES.medium[s.aspect_ratio];
      form.querySelectorAll(".compo-frame").forEach((f) => {
        f.style.aspectRatio = `${w} / ${h}`;
        const img = f.querySelector("img");
        img.hidden = !image;
        if (image) img.src = image.url;
        f.classList.toggle("empty", !image);
      });
    }

    // size dims
    form.querySelectorAll(".option-dims").forEach((el) => {
      const d = Shapes.outputDims({ size: el.dataset.size, aspect_ratio: s.aspect_ratio }, shaper);
      el.textContent = d ? `${d.width}×${d.height}` : "depends on the image";
    });
    $("size-ref-option").hidden = s.withVideo; // the video's shape leads, and it's 320p
    const native = image && Shapes.fromImageNative(image.width, image.height);
    $("size-ref-desc").textContent = s.aspect_ratio !== "image"
      ? image ? "Only with “Match the image” (Shape, above)." : "Needs an image."
      : native && native.capped
        ? `Your image (${image.width}×${image.height}) is above 768p, so it is scaled down to that, keeping its shape.`
        : "The image's own resolution, rounded to multiples of 32 and limited to 768p.";
    const note = $("size-ref-note");
    note.hidden = !(s.size === "reference" && native && (native.tooSmall || native.width * native.height > 832 * 480));
    if (!note.hidden)
      note.textContent = native.tooSmall
        ? "This image is smaller than the Small size: the video may come out blurry or blocky. Small or Medium usually give a better result."
        : "Above the Medium size this is much slower, like Large.";

    // length
    const balanced = !form.querySelector('input[name="quality"][value="turbo8"]').closest(".option").hidden;
    const fast = `Fast${balanced ? " or Balanced" : ""}`;
    const limited = s.maxFrames < UI.LENGTHS[UI.LENGTHS.length - 1].frames;
    const maxSeconds = UI.LENGTHS.find((l) => l.frames === s.maxFrames).seconds;
    $("length-desc").textContent = limited
      ? `${UI.QUALITY[s.quality].label} quality at the ${UI.SIZE[Pricing.tier(toInput(s))]} size${s.withVideo ? ", with a reference video," : ""} can be at most ${maxSeconds} s long. ` +
        (s.withVideo ? `10 s needs ${fast} quality and the Small size.` : `10 s needs the Small size, or Medium with ${fast} quality.`)
      : "Longer videos take longer to generate.";


    // quality
    $("quality-note").hidden = s.quality !== "full";

    // summary
    const given = images.filter(Boolean);
    const thumbs = s.withVideo ? [...given, video] : given;
    $("sum-thumb").innerHTML = thumbs.map((i) => `<img src="${i.thumb}" alt="">`).join("") || `<span class="muted small">${wait ? "No frame yet" : "From the prompt alone"}</span>`;
    $("sum-thumb").dataset.n = thumbs.length;
    $("sum-images").textContent = wait ? "No frame yet" : UI.imagesLabel(s.imageUse, given.length, s.withVideo);
    let shape = UI.SHAPE[s.aspect_ratio];
    if (s.aspect_ratio === "image" && image) shape = `As the image (${Shapes.describe(image.width, image.height)})`;
    else if (s.aspect_ratio === "video") shape = `As the video (${Shapes.describe(video.width, video.height)})`;
    else if (s.refImages && !matched && !s.sameShape) shape += s.match_composition ? " · borders" : " · reframed";
    $("sum-shape").textContent = shape;
    SeedField.render();
    $("advanced-now").textContent = [shape, UI.SIZE[s.size], `Seed ${$("sum-seed").textContent}`, ...(manual() ? ["Manual prompt"] : [])].join(" · ");
    const d = Shapes.outputDims(s, shaper);
    $("sum-dims").textContent = `${UI.SIZE[s.size]}${d ? ` · ${d.width}×${d.height}` : ""}`;
    $("sum-length").textContent = UI.lengthLabel(s.frames);
    $("sum-quality").textContent = UI.QUALITY[s.quality].label;
    $("sum-time").textContent = UI.QUALITY[s.quality].wait;

    const input = toInput(s);
    const user = API.currentUser();
    const saved = savedFor(s);
    if (saved) $("sum-time").textContent = "Ready at once";
    const price = Pricing.fmt(Pricing.price(input));
    // Credit: shown at the top for signed-in users; the price comes out of it.
    $("credit").hidden = !user;
    if (user) $("credit-amount").textContent = UI.money(user.credit_cents);
    // "=== false": a user cached before this existed doesn't say.
    $("verify").hidden = user?.verified !== false;
    if (user?.verified === false) {
      $("verify-email").textContent = user.email;
      $("verify-credit").textContent = user.welcome_cents ? ` to get your ${UI.money(user.welcome_cents)} of free credit` : "";
    }
    const short = !!user && !hasCredit(input, user);
    $("sum-price").innerHTML = saved ? "<b>Free</b>" : `<b>${price}</b> <span class="${short ? "warn-text" : "muted"} small">${
      short ? '· not enough credit · <button type="button" class="link-btn" id="price-add">Add credit</button>' : "from your credit"}</span>`;
    $("sum-pay-note").hidden = !!user || !!saved; // a saved one needs no account
  }

  const priceCents = (input) => Math.round(Pricing.price(input) * 100);
  const hasCredit = (input, user) => (user.credit_cents || 0) >= priceCents(input);

  // The credit can change elsewhere (a refund, another tab): api.js tells when it read a new one.
  window.addEventListener("naturalai:user", () => {
    const u = API.currentUser();
    if (waiting && u?.verified) UI.toast(`Email confirmed. You have ${UI.money(u.credit_cents)} of credit.`, "ok");
    waiting = !!u && !u.verified;
    render();
  });

  // ---------------------------------------------------------------- confirming the email
  // The link opens in another tab (or device): look again when the user comes back to this one.
  let waiting = !!API.currentUser() && !API.currentUser().verified;
  document.addEventListener("visibilitychange", () => {
    if (waiting && document.visibilityState === "visible") API.refreshUser();
  });
  $("verify-resend").addEventListener("click", async () => {
    const btn = $("verify-resend");
    btn.disabled = true;
    try {
      await API.resendConfirmation();
      UI.toast("Sent. It can take a minute to arrive.", "ok");
    } catch (e) {
      UI.toast(e.message, "error");
      API.refreshUser(); // maybe confirmed meanwhile
    }
    btn.disabled = false;
  });

  // ---------------------------------------------------------------- buying credit
  const creditDialog = $("credit-dialog");
  async function openCredit() {
    creditDialog.showModal();
    const box = $("credit-packs");
    try {
      const info = await API.creditPacks();
      if (!info.enabled) {
        box.innerHTML = '<span class="muted small">Buying credit isn\'t available yet.</span>';
        return;
      }
      box.innerHTML = info.packs.map((p) =>
        `<button type="button" class="pack" data-pack="${p.id}"><b>${UI.money(p.credit_cents)}</b>` +
        `<span class="muted small">credit</span></button>`).join("");
    } catch (err) {
      box.innerHTML = `<span class="field-error">${UI.esc(err.message)}</span>`;
    }
  }
  $("credit-add").addEventListener("click", openCredit);
  $("credit-close").addEventListener("click", () => creditDialog.close());
  $("credit-packs").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-pack]");
    if (!btn) return;
    $("credit-packs").querySelectorAll("button").forEach((b) => (b.disabled = true));
    btn.querySelector(".muted").textContent = "Opening Stripe…";
    // Keep the form as it is, to find it again when back from Stripe.
    keepForm();
    try {
      await API.buyCredit(btn.dataset.pack); // leaves the page
    } catch (err) {
      UI.toast(err.message || "Couldn't start the payment.", "error");
      creditDialog.close();
    }
  });
  // "not enough credit" in the summary opens it too
  $("sum-price").addEventListener("click", (e) => { if (e.target.closest("#price-add")) openCredit(); });

  // Back from Stripe: the webhook adds the credit within a few seconds, so read it again a few times.
  const creditParam = new URLSearchParams(location.search).get("credit");
  if (creditParam) {
    history.replaceState(null, "", location.pathname + location.search.replace(/[?&]credit=\w+/, "").replace(/^&/, "?"));
    if (creditParam === "paid") {
      UI.toast("Payment received. Your credit will update in a moment.", "ok");
      const start = API.currentUser()?.credit_cents;
      let tries = 0;
      const poll = setInterval(async () => {
        await API.refreshUser();
        const changed = API.currentUser()?.credit_cents !== start;
        if (++tries >= 8 || changed) clearInterval(poll);
        // Stripe's webhook should have come by now: maybe it isn't set up right (the admin page shows it).
        if (tries >= 8 && !changed) API.reportError("Back from Stripe as paid, but the credit hadn't changed 16 s later", "payment");
      }, 2000);
    } else if (creditParam === "cancelled") {
      UI.toast("Payment cancelled. Nothing was charged.");
    }
  }

  // ---------------------------------------------------------------- submit
  /** The user's texts are against the rules (js/rules.js): says so by the prompt. The backend checks it too. */
  function againstRules(s, guide) {
    const broken = PromptRules.check(manual() || [...(guide ? Object.values(Guides.pick(guide.id, guides.fields, filesOf(s))) : [s.prompt]),
      s.camera_prompt, s.technical_prompt, s.audio_prompt].join("\n"));
    if (!broken) return false;
    const box = $(manual() ? "err-manual" : guide ? "err-guide" : "err-prompt");
    box.textContent = broken.message;
    box.hidden = false;
    if (manual()) $("advanced").open = true;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    API.reportError(broken.log, "prompt");
    return true;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (noFrame() || sending) return;
    const s = state();
    if (preparing && s.imageUse !== "frames") return UI.toast("Your video is still being prepared. Please wait a moment.");
    const imagesOk = s.imageUse !== "frames" || !!images[0]; // a last frame needs a first one
    $("err-image").hidden = imagesOk;
    const guide = manual() ? null : guideFor(s);
    const written = !!(manual() || guide || s.prompt);
    const saved = savedFor(s);
    const problem = guide && !saved && Guides.problem(guide.id, guides.fields, filesOf(s));
    $("err-prompt").textContent = "Please write a prompt.";
    $("err-prompt").hidden = written;
    $("err-guide").hidden = !problem;
    $("err-guide").textContent = shown(problem || "");
    if (!imagesOk || problem || !written) {
      (!imagesOk ? $("images") : guide ? $("err-guide") : prompt).scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (againstRules(s, guide)) return;
    const input = toInput(s);
    const request = {
      ...input,
      ...Object.fromEntries(["prompt", "audio_prompt", "camera_prompt", "technical_prompt"].map((k) => [k, sent(input[k])])),
      seed: SeedField.value(),
      // With a guide the backend writes the prompt.
      ...(guide ? { prompt: undefined, guide: { task: guide.id, fields: sentFields(Guides.pick(guide.id, guides.fields, filesOf(s))) } } : {}),
      ...(manual() ? { prompt: manual(), manual_prompt: true, audio_prompt: undefined, camera_prompt: undefined, technical_prompt: undefined } : {}),
      image_use: s.imageUse,
      images: images.filter(Boolean).map(({ url, ...i }) => i),
      video: s.withVideo ? video : null,
      free: !!saved,
    };

    // Signed out: a free account first (where the video's progress and download will be), but not for a
    // saved video. Then back here with the form filled in, to press Generate.
    const user = API.currentUser();
    if (!user && !saved) {
      keepForm();
      location.href = `signup.html?next=${encodeURIComponent("new.html?edit")}`;
      return;
    }
    // Not enough credit: buy some first. The form is kept, so the user comes back from Stripe to it.
    // With the free credit still to come, that's what to do first.
    if (!saved && !hasCredit(toInput(s), user) && user.welcome_cents >= priceCents(toInput(s))) {
      UI.toast(`Confirm your email first to get your ${UI.money(user.welcome_cents)} of free credit. We sent you a link.`, "error");
      $("verify").scrollIntoView({ behavior: "smooth", block: "center" });
      API.refreshUser(); // maybe confirmed on another device
      return;
    }
    if (!saved && !hasCredit(toInput(s), user)) {
      UI.toast(`This video costs ${Pricing.fmt(Pricing.price(toInput(s)))} and you have ${UI.money(user.credit_cents)}. Add credit to generate it.`, "error");
      openCredit();
      return;
    }
    const btn = $("submit");
    btn.disabled = sending = true;
    btn.textContent = "Sending…";
    try {
      if (request.video) request.video = await RefVideo.trim(request.video, s.frames);
      const [{ name, width, height, source } = {}] = request.images;
      const r = user ? await API.createRequest(request)
        : await API.guestVideo(saved.id, { name, width, height, thumb: source.library ? API.libraryUrl(source.library, "thumb") : API.swapUrl(source.swap, "thumb") });
      keepForm(true); // the next video starts from this one: users try variations
      location.href = `requests.html?new=${encodeURIComponent(r.id)}`;
    } catch (err) {
      UI.toast(err.message || "Couldn't add the request.", "error");
      if (saved) loadFreeVideos(); // maybe it isn't any more
      sending = false;
      btn.textContent = "Generate";
      render();
    }
  });

  // ---------------------------------------------------------------- back to the form
  // The form's choices, to restore them after signing up or buying credit.
  function snapshot(sent) {
    const radios = {};
    form.querySelectorAll("input[type=radio]:checked").forEach((r) => (radios[r.name] = r.value));
    return { prompt: prompt.value, manual: manualPrompt.value, guides, seed: SeedField.save(sent), audio: audioPrompt.value, angle: cameraAngle.value, technical: technicalPrompt.value, radios, images: images.map((i) => i && { ...i, url: undefined }), video: video && { ...video, url: undefined } };
  }

  /** sent: the request was sent, so the next one gets another random seed. */
  function keepForm(sent = false) {
    const ui = snapshot(sent);
    // The browser keeps ~5 MB: if it's too much, all but the video, then nothing (the form starts empty).
    const user = API.currentUser()?.email || null;
    try { Pending.save({ ui, user }); } catch {
      try { Pending.save({ ui: { ...ui, video: null }, user, videoLost: true }); } catch { Pending.clear(); }
    }
  }

  function restore(ui) {
    prompt.value = ui.prompt;
    manualPrompt.value = ui.manual || "";
    Object.assign(guides, ui.guides);
    SeedField.restore(ui.seed);
    if (ui.audio != null) audioPrompt.value = ui.audio;
    if (ui.angle != null) cameraAngle.value = ui.angle;
    if (ui.technical != null) technicalPrompt.value = ui.technical;
    for (const [name, value] of Object.entries(ui.radios)) {
      const r = form.querySelector(`input[name="${name}"][value="${value}"]`);
      if (r) r.checked = true;
    }
    (ui.images || []).forEach((i, n) => (images[n] = Refs.allowed(i) ? { ...i, url: i.dataUrl } : null));
    video = ui.video && UserUploads.ENABLED ? { ...ui.video, url: ui.video.dataUrl } : null;
  }

  SeedField.init(() => render());
  const pending = Pending.load();
  const editing = new URLSearchParams(location.search).has("edit");
  // Someone else's form (another account was signed in here): never shown.
  if (pending?.user && pending.user !== API.currentUser()?.email) Pending.clear();
  else if (pending) {
    restore(pending.ui);
    $("last-form").hidden = editing || !!creditParam;
    if (pending.videoLost) UI.toast("Your reference video was too big to keep here. Please add it again.");
    if (editing && API.currentUser()) UI.toast(API.currentUser().verified === false
      ? "Your video is saved here. Confirm your email, then press Generate." : "You're signed in. Press Generate to send your video.", "ok");
  }

  // "Use" on the library page: that image as a reference, in the first free slot.
  const libraryParam = new URLSearchParams(location.search).get("library");
  if (libraryParam) {
    history.replaceState(null, "", location.pathname);
    API.listLibrary().then(({ images: items }) => {
      const item = items.find((i) => i.id === libraryParam);
      if (!item) return UI.toast("That image isn't in the library any more.", "error");
      form.querySelector('input[name="use"][value="reference"]').checked = true;
      const n = images[0] && !images[1] ? 1 : 0;
      return Refs.libraryFile(item).then((f) => loadFile(n, f, { library: item.id }, item.description));
    }).catch((err) => UI.toast(err.message, "error"));
  }

  // From the requests page's "Make a video" on an image: that image, as the first frame.
  const fromImage = new URLSearchParams(location.search).get("image");
  if (fromImage && API.currentUser()) {
    API.listRequests().then((rs) => {
      const r = rs.find((x) => x.id === fromImage && Refs.isImage(x));
      if (!r) return UI.toast("That image is no longer available.", "error");
      form.querySelector('input[name="use"][value="frames"]').checked = true;
      images[1] = null; // a second image kept from the last form isn't this video's last frame
      return Refs.mineFile(r).then((f) => loadFile(0, f, Refs.mineSource(r), Refs.madeFrom(r)));
    }).catch((err) => UI.toast(err.message || "Couldn't load your image.", "error"));
  }

  // The same on a free image got without an account (js/requests.js), after signing in.
  const fromSwap = new URLSearchParams(location.search).get("swap");
  if (fromSwap) {
    history.replaceState(null, "", location.pathname);
    Refs.swapFile(fromSwap).then((f) => {
      form.querySelector('input[name="use"][value="frames"]').checked = true;
      images[1] = null;
      loadFile(0, f, { swap: fromSwap });
    }).catch((err) => UI.toast(err.message || "Couldn't load your image.", "error"));
  }

  $("start-over").addEventListener("click", () => {
    Pending.clear();
    location.href = "new.html";
  });

  render();
  loadFreeVideos();
  describeOwn(); // those added before signing in
})();
