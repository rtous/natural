// The Video editor page: for now, it joins videos the user made here (js/join.js does it), and
// files too if the admins allow them (js/uploads.js).
// Everything happens in the browser: nothing is uploaded, stored or charged.
(() => {
  const $ = (id) => document.getElementById(id);
  const MIN_SLOTS = 2;
  const MAX_SLOTS = 10;
  // In the order they're joined. clip: { file, url, width, height, seconds, sound } or null (an empty
  // placeholder, skipped when joining). reading: the latest file chosen; an earlier one, read later, is dropped.
  const slots = [];                // { el, clip, reading }
  let joining = false;
  let result = null;               // { url }
  const secs = (s) => `${Math.round(s * 10) / 10} s`;
  const chosen = () => slots.map((s) => s.clip).filter(Boolean);

  function clearResult() {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
    $("result").hidden = true;
    $("result-video").removeAttribute("src");
    showError("");
  }

  function showError(message) {
    $("join-error").textContent = message || "";
    $("join-error").hidden = !message;
  }

  function render() {
    slots.forEach(({ el, clip: c }, n) => {
      const find = (x) => el.querySelector(x);
      find(".slot-name").textContent = `Video ${n + 1}`;
      find("input")?.setAttribute("aria-label", `Video ${n + 1}`);
      el.querySelectorAll("button, input").forEach((x) => (x.disabled = joining));
      find(".slot-earlier").disabled = joining || n === 0;
      find(".slot-later").disabled = joining || n === slots.length - 1;
      // With only two placeholders, removing empties one: there must be something to empty.
      find(".slot-remove").disabled = joining || (slots.length <= MIN_SLOTS && !c);
      find(".dropzone").hidden = !!c;
      find(".clip").hidden = !c;
      const video = find("video");
      if (!c) return video.removeAttribute("src");
      if (video.getAttribute("src") !== c.url) video.src = c.url;
      find(".dz-name").textContent = c.file.name;
      find(".clip-info").textContent = `${c.width}×${c.height} · ${secs(c.seconds)}` +
        ({ no: " · no sound", unreadable: " · its sound can't be read, so it will be silent" }[c.sound] || "");
    });

    const clips = chosen();
    const ready = clips.length >= 2;
    const total = clips.reduce((s, c) => s + c.seconds, 0);
    const tooLong = total > VideoJoin.MAX_SECONDS;
    const out = clips.length ? VideoJoin.outputSize(clips[0]) : null;
    $("sum-count").textContent = clips.length || "–";
    $("sum-length").textContent = clips.length ? secs(total) : "–";
    $("sum-size").textContent = out ? `${out.width}×${out.height}` : "–";
    $("shape-note").hidden = clips.every((c) => VideoJoin.sameShape(clips[0], c));
    $("add").hidden = slots.length >= MAX_SLOTS;
    $("add").disabled = joining;
    $("max-note").hidden = slots.length < MAX_SLOTS;
    $("join").disabled = joining || !ready || tooLong;
    $("join").textContent = joining ? "Joining…" : "Join videos";
    $("join-progress").hidden = !joining;
    if (tooLong) showError(`The videos can last up to ${VideoJoin.MAX_SECONDS / 60} minutes altogether.`);
  }

  async function take(slot, file) {
    if (!file || joining) return;
    const id = ++slot.reading;
    const status = slot.el.querySelector(".dz-status");
    const error = slot.el.querySelector(".field-error");
    error.hidden = true;
    status.textContent = "Reading the video…";
    try {
      const info = await VideoJoin.probe(file);
      if (id !== slot.reading) return;
      empty(slot);
      slot.clip = { file, url: URL.createObjectURL(file), ...info };
    } catch (e) {
      if (id !== slot.reading) return;
      error.textContent = e.message;
      error.hidden = false;
    }
    status.textContent = "";
    render();
  }

  function empty(slot) {
    if (slot.clip) URL.revokeObjectURL(slot.clip.url);
    slot.clip = null;
    clearResult();
  }

  /** Forgets a file still being read. */
  function stopReading(slot) {
    slot.reading++;
    slot.el.querySelector(".dz-status").textContent = "";
  }

  /** Takes the placeholder away too, unless only two are left. */
  function remove(slot) {
    stopReading(slot);
    empty(slot);
    slot.el.querySelector(".field-error").hidden = true;
    if (slots.length > MIN_SLOTS) {
      slots.splice(slots.indexOf(slot), 1);
      slot.el.remove();
    }
    render();
  }

  function move(slot, by) {
    const from = slots.indexOf(slot);
    const other = slots[from + by];
    if (!other) return;
    slots[from + by] = slot;
    slots[from] = other;
    // The other one moves in the page, so the button just pressed keeps the focus.
    if (by < 0) slot.el.after(other.el);
    else slot.el.before(other.el);
    clearResult();
    render();
  }

  function addSlot() {
    if (slots.length >= MAX_SLOTS) return;
    const el = $("slot-template").content.firstElementChild.cloneNode(true);
    const slot = { el, clip: null, reading: 0 };
    const input = el.querySelector("input");
    input.addEventListener("change", () => { take(slot, input.files[0]); input.value = ""; });
    Refs.showUploads(el); // takes the input away when uploads are off
    const zone = el.querySelector(".dropzone");
    el.addEventListener("dragover", (e) => { e.preventDefault(); if (UserUploads.ENABLED) zone.classList.add("drag"); });
    el.addEventListener("dragleave", () => zone.classList.remove("drag"));
    el.addEventListener("drop", (e) => {
      e.preventDefault(); // also when uploads are off: the browser would open the file
      zone.classList.remove("drag");
      if (!UserUploads.ENABLED) return;
      take(slot, e.dataTransfer.files[0]);
    });
    el.querySelector(".slot-earlier").addEventListener("click", () => move(slot, -1));
    el.querySelector(".slot-later").addEventListener("click", () => move(slot, 1));
    el.querySelector(".slot-remove").addEventListener("click", () => remove(slot));
    const mine = el.querySelector(".slot-mine");
    mine.hidden = !API.currentUser();
    el.querySelector(".slot-signin").hidden = !!API.currentUser() || UserUploads.ENABLED;
    mine.addEventListener("click", () => Refs.myVideos((file) => take(slot, file)));
    slots.push(slot);
    $("slots").append(el);
  }

  $("add").addEventListener("click", () => { addSlot(); render(); });

  $("join").addEventListener("click", async () => {
    const clips = chosen();
    if (joining || clips.length < 2) return;
    slots.forEach(stopReading);
    joining = true;
    clearResult();
    slots.forEach(({ el }) => el.querySelector("video").pause());
    const bar = $("join-progress").querySelector("span");
    bar.style.width = "0";
    render();
    try {
      const r = await VideoJoin.join(clips.map((c) => c.file), (p) => (bar.style.width = `${(p * 100).toFixed(1)}%`));
      result = { url: URL.createObjectURL(r.blob) };
      $("result-video").src = result.url;
      $("download").href = result.url;
      $("result-info").textContent = `${r.width}×${r.height} · ${secs(r.seconds)} · ${(r.blob.size / 1e6).toFixed(1)} MB`;
      $("result").hidden = false;
      $("result").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (e) {
      showError(e.message);
    }
    joining = false;
    render();
  });

  // The result is only in this tab: a warning before losing a join halfway.
  window.addEventListener("beforeunload", (e) => { if (joining) e.preventDefault(); });

  for (let n = 0; n < MIN_SLOTS; n++) addSlot();
  render();
})();
