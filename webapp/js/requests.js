// The "My requests" page: the user's requests, their status, download and cancel. For visitors who aren't
// signed in, the free images and videos this browser keeps (js/api.js, guestImage and guestVideo); they stay in the list if they sign up.
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let newId = params.get("new"); // the last one made: highlighted while the page is open
  let filter = "all";
  let items = [];
  const open = new Set(); // expanded rows

  const STATUS = {
    queued: { label: "Queued", cls: "s-queued" },
    running: { label: "Generating", cls: "s-running" },
    completed: { label: "Ready", cls: "s-completed" },
    failed: { label: "Failed", cls: "s-failed" },
    cancelled: { label: "Cancelled", cls: "s-cancelled" },
  };
  const GROUP = { queued: "active", running: "active", completed: "completed", failed: "ended", cancelled: "ended" };

  if (newId) {
    UI.toast(newId.startsWith("g_") ? "It's ready." : "Request added to the queue.", "ok");
    history.replaceState(null, "", "requests.html");
  }
  // What the worker is doing, from the endpoint's progress updates (runpod/README.md#progress).
  function stageLabel(r) {
    switch (r.stage) {
      case "loading": return "Starting in a few minutes";
      case "preparing": return "Preparing";
      case "sampling": return r.steps ? `Step ${r.step} of ${r.steps}` : null; // the status already says "Generating"
      case "decoding": return r.media === "image" ? "Finishing" : "Finishing the video";
      case "uploading": return "Saving";
      default: return null;
    }
  }

  function detail(r) {
    switch (r.status) {
      case "queued":
        if (r.server_starting) return "Starting in a few minutes";
        return r.queue_position === 1 ? "Next in the queue" : `Position ${r.queue_position} in the queue`;
      case "running":
        return [stageLabel(r), `${Math.round(r.progress * 100)}%`, `started ${UI.ago(r.started_at)}`]
          .filter(Boolean).join(" · ");
      case "completed":
        return `Finished ${UI.ago(r.finished_at)} · took ${UI.duration(r.finished_at - r.started_at)}${expiry(r)}`;
      case "failed":
        return `Failed ${UI.ago(r.finished_at)}${expiry(r)}`;
      case "cancelled":
        return `Cancelled ${UI.ago(r.finished_at)}${expiry(r)}`;
    }
  }

  /** Queued while a GPU server starts: measured, 4 to 9 minutes. The text doesn't say that servers
   * are started on demand (the owner's choice). */
  function startingNote(r) {
    const what = r.media === "image" ? "image" : "video";
    // An image's server takes longer to start (~13 min measured, image_generation/runpod/DEPLOY.md).
    return Date.now() - r.created_at < (r.media === "image" ? 15 : 10) * 60e3
      ? `Our servers are busy right now. Your ${what} will start processing in a few minutes. You can close this page.`
      : `Our servers are still busy, and this is taking longer than usual. Your ${what} keeps its place, and you can cancel it${r.payment?.cents ? " for a full refund" : ""}.`;
  }

  /** Finished requests: when they will be deleted (UI.KEEP_HOURS). */
  function expiry(r) {
    return r.expires_at ? ` · deleted ${UI.until(r.expires_at)}` : "";
  }

  function chips(r) {
    const i = r.input;
    if (r.media === "image") {
      const [w, h] = r.output ? [r.output.width, r.output.height] : UI.imageDims(i.quality, i.size, i.aspect_ratio) || [];
      return [
        `<span class="chip">Image</span>`,
        `<span class="chip ${i.quality !== "turbo4" ? "chip-strong" : ""}">${UI.IMAGE_QUALITY[i.quality]?.label || i.quality}</span>`,
        `<span class="chip">${UI.SIZE[i.size]}${w ? ` · ${w}×${h}` : ""}</span>`,
        `<span class="chip">${UI.SHAPE[i.aspect_ratio]}</span>`,
        ...(r.references?.length ? [`<span class="chip">${r.references.length} reference${r.references.length > 1 ? "s" : ""}</span>`] : []),
      ].join("");
    }
    const d = r.output || Shapes.outputDims(i, i.aspect_ratio === "video" ? r.reference_video : r.references[0]);
    let shape = UI.SHAPE[i.aspect_ratio];
    if (!["image", "video"].includes(i.aspect_ratio) && r.references.some((x) => !Shapes.matches(x.width, x.height, i.aspect_ratio)))
      shape += i.match_composition ? " · borders" : " · reframed";
    return [
      `<span class="chip">Video</span>`,
      `<span class="chip">${UI.imagesLabel(r.image_use, r.references.length, !!r.reference_video)}</span>`,
      `<span class="chip ${i.quality === "full" ? "chip-strong" : ""}">${UI.QUALITY[i.quality].label}</span>`,
      `<span class="chip">${UI.SIZE[i.size || "reference"]}${d ? ` · ${d.width}×${d.height}` : ""}</span>`,
      `<span class="chip">${shape}</span>`,
      `<span class="chip">${Math.round(((i.frames || 22) / 24) * 10) / 10} s</span>`,
    ].join("");
  }

  function actions(r) {
    const a = [];
    if (r.status === "completed") a.push(`<button class="btn btn-primary btn-sm" data-act="download">⬇ Download</button>`);
    if (r.status === "completed" && r.media === "image" && !r.guest)
      a.push(`<a class="btn btn-ghost btn-sm" href="new.html?image=${encodeURIComponent(r.id)}" title="A new video that starts from this image">🎬 Make a video</a>`);
    // A free image got without an account: its saved video, given at once, or else New video, after signing in.
    if (r.guest && r.media === "image") a.push(`<button class="btn btn-ghost btn-sm" data-act="video">🎬 Make a video</button>`);
    if (r.status === "queued" || r.status === "running") a.push(`<button class="btn btn-ghost btn-sm danger" data-act="cancel">Cancel</button>`);
    if (["completed", "failed", "cancelled"].includes(r.status)) a.push(`<button class="btn btn-ghost btn-sm" data-act="delete" title="Remove from the list">Remove</button>`);
    return a.join("");
  }

  /** The thumbnail: a finished image itself; else the files the request was made from. */
  function thumb(r) {
    if (r.media === "image") {
      return r.status === "completed"
        ? `<a class="req-image" href="${API.imageUrl(r, true)}" target="_blank" rel="noopener" title="Open the image"><img src="${API.imageUrl(r, true)}" alt="" loading="lazy"></a>`
        : '<span class="no-image">Aa</span>';
    }
    return [...r.references, ...(r.reference_video ? [r.reference_video] : [])].map((x) => `<img src="${UI.esc(x.thumb)}" alt="">`).join("") +
      (r.status === "completed" ? '<span class="play">▶</span>' : "") || '<span class="no-image">Aa</span>';
  }

  function row(r) {
    const st = STATUS[r.status];
    const isOpen = open.has(r.id);
    const created = new Date(r.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    return `
      <article class="req ${r.id === newId ? "req-new" : ""} ${isOpen ? "open" : ""}" data-id="${r.id}">
        <div class="req-thumb ${r.status === "completed" && r.media !== "image" ? "playable" : ""}">
          ${thumb(r)}
        </div>
        <div class="req-body">
          <div class="req-top">
            ${r.id === newId ? `<span class="new-tag">New ${r.media === "image" ? "image" : "video"}</span>` : ""}
            <span class="status ${st.cls}">${st.label}</span>
            <span class="muted small">${detail(r)}</span>
          </div>
          <p class="req-prompt">${UI.esc(r.input.prompt)}</p>
          ${r.status === "running" ? `<div class="progress"><span style="width:${(r.progress * 100).toFixed(1)}%"></span></div>` : ""}
          ${r.status === "failed" ? `<div class="req-error small">${UI.esc(r.error || "Unknown error")}</div>` : ""}
          ${r.server_starting ? `<div class="req-note small">${startingNote(r)}</div>` : ""}
          <div class="chips">${chips(r)}</div>
          <div class="req-more" ${isOpen ? "" : "hidden"}>
            <dl class="kv small">
              <dt>Requested</dt><dd>${created}</dd>
              ${r.payment ? `<dt>Paid</dt><dd>${!r.payment.cents ? "Free" : `${Pricing.fmt(r.payment.amount)}${r.payment.method === "credit" ? " from your credit" : ""}${r.payment.refunded ? " · refunded" : ""}`}</dd>` : ""}
              ${r.description && r.description !== r.input.prompt ? `<dt>Scene</dt><dd>${UI.esc(r.description)}</dd>` : ""}
              ${r.references.map((x, n) => `<dt>${r.image_use === "frames" ? ["First frame", "Last frame"][n] : `Image ${n + 1}`}</dt><dd>${UI.esc(x.name)} · ${x.width}×${x.height}</dd>`).join("")}
              ${r.input.camera_prompt ? `<dt>Camera</dt><dd>${UI.esc(r.input.camera_prompt)}</dd>` : ""}
              ${r.input.technical_prompt ? `<dt>Technical</dt><dd>${UI.esc(r.input.technical_prompt)}</dd>` : ""}
              ${r.input.audio_prompt ? `<dt>Audio</dt><dd>${UI.esc(r.input.audio_prompt)}</dd>` : ""}
              ${r.reference_video ? `<dt>Video 1</dt><dd>${UI.esc(r.reference_video.name)} · ${r.reference_video.seconds} s</dd>` : ""}
              ${r.output ? `<dt>Result</dt><dd>${r.output.width}×${r.output.height}${r.media === "image" ? " · PNG" : ` · ${r.output.frames} frames · ${r.output.seconds} s`}</dd>` : ""}
              ${r.input.seed != null ? `<dt>Seed</dt><dd>${r.input.seed}</dd>` : ""}
              <dt>ID</dt><dd><code>${r.id}</code></dd>
            </dl>
          </div>
        </div>
        <div class="req-actions">
          ${actions(r)}
          <button class="btn btn-ghost btn-sm" data-act="toggle">${isOpen ? "Less" : "Details"}</button>
        </div>
      </article>`;
  }

  function render() {
    const counts = { all: items.length, active: 0, completed: 0, ended: 0 };
    items.forEach((r) => counts[GROUP[r.status]]++);
    document.querySelectorAll("[data-count]").forEach((el) => (el.textContent = counts[el.dataset.count] || ""));

    const shown = filter === "all" ? items : items.filter((r) => GROUP[r.status] === filter);
    $("list").innerHTML = shown.map(row).join("");
    $("empty").hidden = shown.length > 0;

    const running = items.find((r) => r.status === "running");
    const queued = items.filter((r) => r.status === "queued").length;
    const parts = [];
    if (running) parts.push("1 generating");
    if (queued) parts.push(`${queued} queued`);
    if (counts.completed) parts.push(`${counts.completed} ready to download`);
    $("subtitle").textContent = parts.length ? parts.join(" · ") : "Nothing in progress.";
  }

  async function refresh() {
    const user = API.currentUser();
    try {
      const [own, guest] = await Promise.all([user ? API.listRequests() : [], API.guestRequests().catch(() => [])]);
      items = [...own, ...guest].sort((a, b) => b.created_at - a.created_at);
    } catch (e) {
      if (user && !API.currentUser()) return location.reload(); // the session expired
      throw e;
    }
    $("guest-note").hidden = !!user;
    render();
    UI.setNavBadge(items.filter((r) => ["queued", "running"].includes(r.status)).length);
  }

  /** Says whether the price comes back, by the backend's rule (backend/src/runpod.js, save): only
   * if it hasn't started. */
  function confirmCancel(r) {
    const price = r.payment ? Pricing.fmt(r.payment.amount) : null;
    const dlg = $("confirm");
    $("confirm-text").textContent = r.payment && !r.payment.cents
      ? `This ${r.media === "image" ? "image" : "video"} was free, so there's nothing to refund.`
      : r.status === "running"
        ? `It is already being generated, so ${price ? `the ${price} you paid won't be refunded` : "it won't be refunded"} and you won't get the ${r.media === "image" ? "image" : "video"}.`
        : `It hasn't started yet, so ${price ? `its full price (${price})` : "its full price"} goes back to your credit.`;
    dlg.returnValue = "";
    dlg.showModal();
    return new Promise((res) => dlg.addEventListener("close", () => res(dlg.returnValue === "yes"), { once: true }));
  }

  $("list").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    const thumb = e.target.closest(".req-thumb.playable");
    const card = e.target.closest(".req");
    if (!card || (!btn && !thumb)) return;
    const r = items.find((x) => x.id === card.dataset.id);
    const act = btn ? btn.dataset.act : "download";

    if (act === "toggle") {
      open.has(r.id) ? open.delete(r.id) : open.add(r.id);
      return render();
    }
    if (act === "download") {
      const image = r.media === "image";
      const url = image ? API.imageUrl(r) : API.videoUrl(r);
      const a = Object.assign(document.createElement("a"), { href: url, download: `natural_${r.id}.${image ? "png" : "mp4"}` });
      return a.click();
    }
    if (act === "cancel") {
      if (!(await confirmCancel(r))) return;
      try {
        // It may have started while the dialog was open: then it's no longer refunded, so ask again.
        await refresh();
        const current = items.find((x) => x.id === r.id);
        if (r.status === "queued" && current?.status === "running" && !(await confirmCancel(current))) return;
        const done = await API.cancelRequest(r.id);
        UI.toast(done.payment?.refunded ? `Request cancelled. ${Pricing.fmt(done.payment.amount)} is back in your credit.` : "Request cancelled.");
      } catch (err) {
        UI.toast(err.message, "error");
      }
      return refresh().then(UI.refreshNavBadge);
    }
    if (act === "video") {
      if (!r.video) {
        const next = `new.html?swap=${encodeURIComponent(r.swap)}`;
        location.href = API.currentUser() ? next : `signin.html?next=${encodeURIComponent(next)}`;
        return;
      }
      btn.disabled = true;
      try {
        newId = (await API.guestVideo(r.video, { name: "Your image", ...r.output, thumb: API.swapUrl(r.swap, "thumb") })).id;
        UI.toast("Your video is ready.", "ok");
      } catch (err) {
        UI.toast(err.message, "error");
      }
      await refresh();
      return scrollTo({ top: 0, behavior: "smooth" }); // it's the first one
    }
    if (act === "delete") {
      if (r.guest) API.deleteGuestRequest(r.id);
      else await API.deleteRequest(r.id);
      UI.toast("Removed.");
      return refresh();
    }
  });

  $("tabs").addEventListener("click", (e) => {
    const t = e.target.closest(".tab");
    if (!t) return;
    filter = t.dataset.filter;
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    render();
  });


  // Every 3 s while something is queued or running, else every 30 s; not while the tab is hidden.
  let last = 0;
  setInterval(() => {
    const active = items.some((r) => ["queued", "running"].includes(r.status));
    if (document.hidden || Date.now() - last < (active ? 3000 : 30000)) return;
    last = Date.now();
    refresh().catch(() => {});
  }, 1000);
  refresh().then(() => (last = Date.now()));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh().then(() => (last = Date.now())).catch(() => {});
  });
})();
