// The Video editor page: for now, it joins two videos, the user's own or files (js/join.js does it).
// Everything happens in the browser: nothing is uploaded, stored or charged.
(() => {
  const $ = (id) => document.getElementById(id);
  const clips = [null, null];      // { file, url, width, height, seconds, sound }
  const reading = [0, 0];          // the latest file chosen in each slot: an earlier one, read later, is dropped
  let joining = false;
  let result = null;               // { url }
  const slots = [...document.querySelectorAll(".slot")];
  const secs = (s) => `${Math.round(s * 10) / 10} s`;

  function clearResult() {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
    $("result").hidden = true;
    $("result-video").removeAttribute("src");
  }

  function showError(message) {
    $("join-error").textContent = message || "";
    $("join-error").hidden = !message;
  }

  function render() {
    slots.forEach((el, n) => {
      const c = clips[n];
      el.querySelector(".dropzone").hidden = !!c;
      el.querySelector(".clip").hidden = !c;
      el.querySelectorAll("button, input").forEach((x) => (x.disabled = joining));
      const video = el.querySelector("video");
      if (!c) return video.removeAttribute("src");
      if (video.getAttribute("src") !== c.url) video.src = c.url;
      el.querySelector(".dz-name").textContent = c.file.name;
      el.querySelector(".clip-info").textContent = `${c.width}×${c.height} · ${secs(c.seconds)}` +
        ({ no: " · no sound", unreadable: " · its sound can't be read, so it will be silent" }[c.sound] || "");
    });

    const [a, b] = clips;
    const both = !!a && !!b;
    const total = (a?.seconds || 0) + (b?.seconds || 0);
    const tooLong = both && total > VideoJoin.MAX_SECONDS;
    const out = a && VideoJoin.outputSize(a);
    $("sum-length").textContent = both ? secs(total) : "–";
    $("sum-size").textContent = out ? `${out.width}×${out.height}` : "–";
    $("shape-note").hidden = !both || VideoJoin.sameShape(a, b);
    $("swap").disabled = joining || !(a || b);
    $("join").disabled = joining || !both || tooLong;
    $("join").textContent = joining ? "Joining…" : "Join videos";
    $("join-progress").hidden = !joining;
    if (tooLong) showError(`The videos can last up to ${VideoJoin.MAX_SECONDS / 60} minutes altogether.`);
  }

  async function take(n, file) {
    if (!file || joining) return;
    const id = ++reading[n];
    const label = slots[n].querySelector(".dz-status");
    const error = slots[n].querySelector(".field-error");
    error.hidden = true;
    label.textContent = "Reading the video…";
    try {
      const info = await VideoJoin.probe(file);
      if (id !== reading[n]) return;
      remove(n);
      clips[n] = { file, url: URL.createObjectURL(file), ...info };
    } catch (e) {
      if (id !== reading[n]) return;
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      if (id === reading[n]) label.textContent = "";
    }
    render();
  }

  function remove(n) {
    if (clips[n]) URL.revokeObjectURL(clips[n].url);
    clips[n] = null;
    clearResult();
    showError("");
  }

  slots.forEach((el, n) => {
    const input = el.querySelector("input[type=file]");
    input.addEventListener("change", () => { take(n, input.files[0]); input.value = ""; });
    const zone = el.querySelector(".dropzone");
    el.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag"); });
    el.addEventListener("dragleave", () => zone.classList.remove("drag"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("drag");
      take(n, e.dataTransfer.files[0]);
    });
    el.querySelector(".clip-remove").addEventListener("click", () => { remove(n); render(); });
    const mine = el.querySelector(".slot-mine");
    mine.hidden = !API.currentUser();
    mine.addEventListener("click", () => Refs.myVideos((file) => take(n, file)));
  });

  $("swap").addEventListener("click", () => {
    reading[0]++; // a file still being read would land in the wrong slot
    reading[1]++;
    document.querySelectorAll(".dz-status").forEach((x) => (x.textContent = ""));
    clips.reverse();
    clearResult();
    showError("");
    render();
  });

  $("join").addEventListener("click", async () => {
    if (joining || !clips[0] || !clips[1]) return;
    reading[0]++;
    reading[1]++;
    joining = true;
    clearResult();
    showError("");
    slots.forEach((el) => el.querySelector("video").pause());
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

  render();
})();
