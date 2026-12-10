"use strict";

const $ = (id) => document.getElementById(id);

const els = {
  form: $("jobForm"),
  url: $("url"),
  context: $("context"),
  clips: $("clips"),
  ratio: $("ratio"),
  subtitles: $("subtitles"),
  emojis: $("emojis"),
  hooks: $("hooks"),
  humanize: $("humanize"),
  captionStyle: $("captionStyle"),
  layout: $("layout"),
  durationPreset: $("durationPreset"),
  durationCustom: $("durationCustom"),
  durationFixed: $("durationFixed"),
  fixedSeconds: $("fixedSeconds"),
  minSeconds: $("minSeconds"),
  maxSeconds: $("maxSeconds"),
  musicSelect: $("musicSelect"),
  musicUpload: $("musicUpload"),
  submitBtn: $("submitBtn"),
  statusPills: $("statusPills"),
  emptyState: $("emptyState"),
  progressView: $("progressView"),
  progressStage: $("progressStage"),
  progressPct: $("progressPct"),
  barFill: $("barFill"),
  steps: $("steps"),
  logBox: $("logBox"),
  resultsView: $("resultsView"),
  resultsTitle: $("resultsTitle"),
  resultsMeta: $("resultsMeta"),
  channelWarning: $("channelWarning"),
  clipsGrid: $("clipsGrid"),
  zipBtn: $("zipBtn"),
  historyList: $("historyList"),
};

const STEPS = [
  { key: "Descargando", label: "Descarga" },
  { key: "Transcribiendo", label: "Transcripción" },
  { key: "Seleccionando", label: "Análisis IA" },
  { key: "Renderizando", label: "Render 9:16" },
  { key: "Completado", label: "Listo" },
];

const DURATION_PRESETS = {
  short: { min: 15, max: 30 },
  medium: { min: 25, max: 60 },
  long: { min: 45, max: 90 },
};

function getDurationOptions() {
  const v = els.durationPreset.value;
  if (v === "fixed") {
    const f = Math.min(180, Math.max(5, Number(els.fixedSeconds.value) || 30));
    return { minSeconds: f, maxSeconds: f, fixedSeconds: f };
  }
  if (v === "custom") {
    let min = Number(els.minSeconds.value) || 12;
    let max = Number(els.maxSeconds.value) || 75;
    if (max < min + 2) max = min + 2;
    return { minSeconds: min, maxSeconds: max, fixedSeconds: 0 };
  }
  const p = DURATION_PRESETS[v] || DURATION_PRESETS.medium;
  return { minSeconds: p.min, maxSeconds: p.max, fixedSeconds: 0 };
}

function toggleDurationCustom() {
  const v = els.durationPreset.value;
  els.durationCustom.classList.toggle("hidden", v !== "custom");
  if (els.durationFixed) els.durationFixed.classList.toggle("hidden", v !== "fixed");
}

els.durationPreset.addEventListener("change", toggleDurationCustom);
toggleDurationCustom();

let config = null;
let pollTimer = null;
let currentJobId = null;

/* ---------------- utils ---------------- */

function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 2200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copiado al portapapeles");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast("Copiado");
  }
}

function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ---------------- config ---------------- */

async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    config = await res.json();
  } catch {
    els.statusPills.innerHTML = '<span class="pill off">Servidor no disponible</span>';
    return;
  }

  const pills = [];
  pills.push(config.hasASR
    ? `<span class="pill ok">🎙 Transcripción: ${escapeHtml(config.asr.model)}</span>`
    : `<span class="pill off">🎙 Falta clave ASR</span>`);
  pills.push(config.hasLLM
    ? `<span class="pill ok">🧠 IA: ${escapeHtml(config.llm.model)}</span>`
    : `<span class="pill off">🧠 Modo local (sin IA)</span>`);
  els.statusPills.innerHTML = pills.join("");

  els.musicSelect.innerHTML = '<option value="">Sin música</option>' +
    (config.musicFiles || []).map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");

  if (config.defaults?.clips) els.clips.value = config.defaults.clips;
  if (config.defaults?.minClipSeconds) els.minSeconds.value = config.defaults.minClipSeconds;
  if (config.defaults?.maxClipSeconds) els.maxSeconds.value = config.defaults.maxClipSeconds;
}

/* ---------------- submit ---------------- */

els.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.submitBtn.disabled = true;
  els.submitBtn.textContent = "Iniciando…";

  try {
    const res = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: els.url.value.trim(),
        options: {
          clips: Number(els.clips.value) || 5,
          ratio: els.ratio.value,
          subtitles: els.subtitles.checked,
          emojis: els.emojis.checked,
          hooks: els.hooks.checked,
          captionStyle: els.captionStyle.value,
          layout: els.layout.value,
          context: els.context.value.trim(),
          music: els.musicSelect.value || null,
          ...getDurationOptions(),
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "No se pudo iniciar el trabajo");
    startTracking(data.id);
  } catch (err) {
    toast(err.message);
  } finally {
    els.submitBtn.disabled = false;
    els.submitBtn.textContent = "Generar clips";
  }
});

els.musicUpload.addEventListener("change", async () => {
  const file = els.musicUpload.files?.[0];
  if (!file) return;
  const fd = new FormData();
  fd.append("file", file);
  toast("Subiendo música…");
  try {
    const res = await fetch("/api/music", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error al subir");
    await loadConfig();
    els.musicSelect.value = data.name;
    toast("Música añadida");
  } catch (err) {
    toast(err.message);
  }
});

/* ---------------- tracking ---------------- */

function startTracking(id) {
  currentJobId = id;
  els.emptyState.classList.add("hidden");
  els.resultsView.classList.add("hidden");
  els.progressView.classList.remove("hidden");
  renderSteps(null);
  poll();
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, 2000);
}

async function poll() {
  if (!currentJobId) return;
  let job;
  try {
    const res = await fetch(`/api/jobs/${currentJobId}`);
    if (!res.ok) throw new Error("Trabajo no encontrado");
    job = await res.json();
  } catch (err) {
    clearInterval(pollTimer);
    return;
  }

  els.progressStage.textContent = job.stage || "Procesando…";
  els.progressPct.textContent = `${job.progress || 0}%`;
  els.barFill.style.width = `${job.progress || 0}%`;
  renderSteps(job);

  if (job.logs?.length) {
    els.logBox.textContent = job.logs.join("\n");
    els.logBox.scrollTop = els.logBox.scrollHeight;
  }

  if (job.status === "done") {
    clearInterval(pollTimer);
    els.progressView.classList.add("hidden");
    renderResults(job);
    loadHistory();
  } else if (job.status === "error") {
    clearInterval(pollTimer);
    els.progressStage.textContent = "Ocurrió un error";
    els.progressPct.textContent = "✕";
    els.barFill.style.width = "100%";
    els.barFill.style.background = "var(--bad)";
    els.logBox.textContent = (job.logs || []).join("\n") + "\n\n" + (job.error || "");
    loadHistory();
  }
}

function renderSteps(job) {
  const stage = job?.stage || "";
  const status = job?.status;
  let activeIdx = STEPS.findIndex((s) => stage.toLowerCase().includes(s.key.toLowerCase()));
  if (status === "done") activeIdx = STEPS.length - 1;
  if (stage.toLowerCase().includes("transcrip")) activeIdx = Math.max(activeIdx, 1);
  if (stage.toLowerCase().includes("seleccion") || stage.toLowerCase().includes("anali")) activeIdx = Math.max(activeIdx, 2);

  els.steps.innerHTML = STEPS.map((s, i) => {
    let cls = "step";
    if (status === "done" || i < activeIdx) cls += " done";
    else if (i === activeIdx) cls += " active";
    return `<span class="${cls}"><span class="dot"></span>${s.label}</span>`;
  }).join("");
}

/* ---------------- results ---------------- */

function renderResults(job) {
  els.resultsView.classList.remove("hidden");
  els.emptyState.classList.add("hidden");

  const title = job.meta?.title || "Clips generados";
  els.resultsTitle.textContent = job.clips.length ? `${job.clips.length} clips listos` : "Sin clips";
  els.resultsMeta.textContent = [title, job.niche && `Nicho: ${job.niche}`, job.tone && `Tono: ${job.tone}`,
    job.provider === "local" ? "Selección local" : "Selección con IA"].filter(Boolean).join("  ·  ");

  if (job.channelWarning) {
    els.channelWarning.classList.remove("hidden");
    els.channelWarning.textContent = "⚠ " + job.channelWarning;
  } else {
    els.channelWarning.classList.add("hidden");
  }

  els.zipBtn.href = `/api/jobs/${job.id}/zip`;
  els.clipsGrid.innerHTML = job.clips.map((clip) => clipCard(clip)).join("");

  els.clipsGrid.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const card = tab.closest(".clip-card");
      card.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      card.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== tab.dataset.tab));
    });
  });

  els.clipsGrid.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => copyText(btn.dataset.copy || ""));
  });
}

function clipCard(clip) {
  const score = clip.score || 0;
  const scoreCls = score >= 80 ? "high" : score >= 60 ? "mid" : "";
  const video = clip.video;

  const titles = clip.titles?.length ? clip.titles : [clip.title].filter(Boolean);
  const tagPack = clip.tagPack || { blocks: [], joined: "" };

  const titlesHtml = titles.map((t, i) =>
    `<div class="opt"><span>${escapeHtml(t)}</span><button class="copy" data-copy="${escapeHtml(t)}">Copiar</button></div>`
  ).join("");

  const tagsHtml = tagPack.blocks.map((b) =>
    `<div class="tag-block"><b>${escapeHtml(b.name)}</b><div class="chips">${
      b.tags.map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join("")
    }</div></div>`
  ).join("") +
    `<button class="btn ghost tiny" style="width:100%;margin-top:6px" data-copy="${escapeHtml(tagPack.joined)}">Copiar todas las etiquetas</button>`;

  const hashtagsHtml = `<div class="chips">${
    (clip.hashtags || []).map((h) => `<span class="chip hash">${escapeHtml(h)}</span>`).join("")
  }</div><button class="btn ghost tiny" style="width:100%;margin-top:6px" data-copy="${escapeHtml((clip.hashtags || []).join(" "))}">Copiar hashtags</button>`;

  const retention = clip.retention;
  const mono = clip.monetization;

  // Paquete listo para publicar (titulo + descripcion + hashtags + etiquetas + link)
  const publishText =
    `TITULO: ${titles[0] || ""}\n` +
    `DESCRIPCION:\n${clip.description || ""}\n` +
    `HASHTAGS: ${(clip.hashtags || []).join(" ")}\n` +
    `ETIQUETAS: ${tagPack.joined || ""}\n` +
    `LINK: ${clip.link || ""}`;
  const linkHtml = clip.link
    ? `<div class="clip-link"><a href="${escapeHtml(clip.link)}" target="_blank" rel="noopener">🔗 Ver el minuto exacto en el original</a><button class="copy" data-copy="${escapeHtml(clip.link)}">Copiar</button></div>`
    : "";  const badgesHtml = (retention != null || mono)
    ? `<div class="badges">
        ${retention != null ? `<span class="badge ${retention >= 75 ? "good" : retention >= 50 ? "mid" : "low"}">⚡ Retención ${retention}/100</span>` : ""}
        ${mono ? `<span class="badge ${mono.safe ? "good" : "warn"}" title="${escapeHtml((mono.tips || []).join(" · "))}">${mono.safe ? "✅ Apto para anuncios" : "⚠ Revisar audio"}</span>` : ""}
      </div>`
    : "";

  const thumbs = video?.thumbs || [];
  const thumbsHtml = thumbs.length
    ? `<div class="thumb-label">Miniaturas (clic para abrir / descargar)</div>
       <div class="thumbs">${thumbs.map((t, i) =>
         `<a href="${t.url}" target="_blank" download="miniatura-${clip.index}-${i + 1}.jpg" title="${escapeHtml(t.style || "")}"><img src="${t.url}" alt="miniatura ${i + 1}" loading="lazy" /></a>`
       ).join("")}</div>`
    : "";

  return `
  <article class="clip-card">
    <div class="clip-video">
      <span class="score-badge ${scoreCls}">★ ${score}</span>
      ${video
        ? `<video src="${video.url}" poster="${video.thumb || ""}" controls playsinline preload="metadata"></video>`
        : `<div class="muted" style="padding:20px;text-align:center">Clip no renderizado<br><small>${escapeHtml(clip.reason || "")}</small></div>`}
    </div>
    <div class="clip-body">
      <div class="clip-time">
        <span>⏱ ${fmtTime(clip.start)} – ${fmtTime(clip.end)}</span>
        ${video?.tracked ? "<span>· rostro detectado</span>" : ""}
        ${video?.humanized ? `<span>· ✂️ humanizado${video.cutSeconds ? ` (−${video.cutSeconds}s)` : ""}</span>` : ""}
        ${video?.width ? `<span>· ${video.width}×${video.height}</span>` : ""}
      </div>
      <div class="clip-hook">“${escapeHtml(clip.hook || clip.title)}”</div>
      ${clip.theme ? `<div class="clip-theme">Tema: <b>${escapeHtml(clip.theme)}</b></div>` : ""}
      ${linkHtml}
      ${badgesHtml}
      ${thumbsHtml}
      <div class="tabs">
        <div class="tab active" data-tab="titles">Títulos</div>
        <div class="tab" data-tab="desc">Descripción</div>
        <div class="tab" data-tab="tags">Etiquetas</div>
        <div class="tab" data-tab="hash">Hashtags</div>
      </div>
      <div class="tab-pane tab-body" data-pane="titles">${titlesHtml}</div>
      <div class="tab-pane tab-body hidden" data-pane="desc">
        <div style="white-space:pre-wrap;margin-bottom:8px">${escapeHtml(clip.description || "")}</div>
        <button class="btn ghost tiny" style="width:100%" data-copy="${escapeHtml(clip.description || "")}">Copiar descripción</button>
      </div>
      <div class="tab-pane tab-body hidden" data-pane="tags">${tagsHtml}</div>
      <div class="tab-pane tab-body hidden" data-pane="hash">${hashtagsHtml}</div>
      <div class="clip-actions">
        ${video ? `<a class="btn primary" href="${video.url}" download="clip-${clip.index}.mp4">⬇ Descargar</a>` : ""}
        <button class="btn ghost" data-copy="${escapeHtml(publishText)}">📋 Copiar pack</button>
      </div>
    </div>
  </article>`;
}

/* ---------------- history ---------------- */

async function loadHistory() {
  try {
    const res = await fetch("/api/jobs");
    const jobs = await res.json();
    if (!jobs.length) {
      els.historyList.innerHTML = '<li class="muted">Sin trabajos todavía</li>';
      return;
    }
    els.historyList.innerHTML = jobs.map((j) => `
      <li data-id="${j.id}">
        <span class="h-title">${escapeHtml(j.title || "Video")}</span>
        <span class="h-status ${j.status}">${
          j.status === "done" ? `${j.clips} clips` : j.status === "error" ? "error" : `${j.progress}%`
        }</span>
      </li>`).join("");

    els.historyList.querySelectorAll("li[data-id]").forEach((li) => {
      li.addEventListener("click", () => openJob(li.dataset.id));
    });
  } catch {}
}

async function openJob(id) {
  try {
    const res = await fetch(`/api/jobs/${id}`);
    const job = await res.json();
    if (!res.ok) throw new Error(job.error);
    if (job.status === "done") {
      currentJobId = id;
      els.progressView.classList.add("hidden");
      renderResults(job);
    } else if (job.status === "error") {
      currentJobId = id;
      els.resultsView.classList.add("hidden");
      els.progressView.classList.remove("hidden");
      els.progressStage.textContent = "Error";
      els.progressPct.textContent = "✕";
      els.logBox.textContent = (job.logs || []).join("\n") + "\n\n" + (job.error || "");
    } else {
      startTracking(id);
    }
  } catch (err) {
    toast(err.message);
  }
}

/* ---------------- init ---------------- */

els.rerenderBtn?.addEventListener("click", async () => {
  if (!currentJobId) return;
  els.rerenderBtn.disabled = true;
  try {
    const res = await fetch(`/api/jobs/${currentJobId}/rerender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        options: {
          ratio: els.ratio.value,
          subtitles: els.subtitles.checked,
          emojis: els.emojis.checked,
          hooks: els.hooks.checked,
          humanize: els.humanize ? els.humanize.checked : true,
          captionStyle: els.captionStyle.value,
          layout: els.layout.value,
          ...getDurationOptions(),
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "No se pudo re-renderizar");
    startTracking(currentJobId);
  } catch (err) {
    toast(err.message);
  } finally {
    els.rerenderBtn.disabled = false;
  }
});

/* ---------------- settings (APIs) ---------------- */

const settingsEls = {
  modal: $("settingsModal"),
  open: $("openSettings"),
  close: $("closeSettings"),
  llmProvider: $("llmProvider"),
  llmKey: $("llmKey"),
  llmModel: $("llmModel"),
  llmBaseUrl: $("llmBaseUrl"),
  llmKeyStatus: $("llmKeyStatus"),
  asrProvider: $("asrProvider"),
  asrKey: $("asrKey"),
  asrModel: $("asrModel"),
  asrBaseUrl: $("asrBaseUrl"),
  asrKeyStatus: $("asrKeyStatus"),
  test: $("testSettings"),
  save: $("saveSettings"),
  msg: $("settingsMsg"),
};

let settingsPresets = {};

async function openSettings() {
  if (!settingsEls.modal) return;
  settingsEls.modal.classList.remove("hidden");
  settingsEls.msg.textContent = "";
  try {
    const res = await fetch("/api/settings");
    if (!res.ok) throw new Error("No se pudo leer la configuración");
    const s = await res.json();
    settingsPresets = s.presets || {};
    settingsEls.llmModel.value = s.llm.model || "";
    settingsEls.llmBaseUrl.value = s.llm.baseUrl || "";
    settingsEls.llmKey.value = "";
    settingsEls.llmKeyStatus.textContent = s.llm.hasKey ? `(guardada: ${s.llm.keyMasked})` : "(sin clave)";
    settingsEls.asrProvider.value = s.asr.provider || "auto";
    settingsEls.asrModel.value = s.asr.model || "";
    settingsEls.asrBaseUrl.value = s.asr.baseUrl || "";
    settingsEls.asrKey.value = "";
    settingsEls.asrKeyStatus.textContent = s.asr.hasKey ? `(guardada: ${s.asr.keyMasked})` : "(sin clave)";
  } catch (err) {
    settingsEls.msg.textContent = err.message;
  }
}

function applyPreset() {
  const p = settingsPresets[settingsEls.llmProvider.value];
  if (!p) return;
  if (p.llmBaseUrl) settingsEls.llmBaseUrl.value = p.llmBaseUrl;
  if (p.llmModel) settingsEls.llmModel.value = p.llmModel;
  if (p.asrBaseUrl && !settingsEls.asrBaseUrl.value) settingsEls.asrBaseUrl.value = p.asrBaseUrl;
  if (p.asrModel && !settingsEls.asrModel.value) settingsEls.asrModel.value = p.asrModel;
}

async function saveSettings() {
  settingsEls.save.disabled = true;
  settingsEls.msg.textContent = "Guardando…";
  try {
    const body = {
      llmBaseUrl: settingsEls.llmBaseUrl.value.trim(),
      llmModel: settingsEls.llmModel.value.trim(),
      llmApiKey: settingsEls.llmKey.value.trim(),
      asrProvider: settingsEls.asrProvider.value,
      asrBaseUrl: settingsEls.asrBaseUrl.value.trim(),
      asrModel: settingsEls.asrModel.value.trim(),
      asrApiKey: settingsEls.asrKey.value.trim(),
    };
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "No se pudo guardar");
    settingsEls.msg.textContent = "✅ Guardado y aplicado. Puedes cerrar el panel.";
    toast("Configuración de APIs guardada");
    await loadConfig();
  } catch (err) {
    settingsEls.msg.textContent = "❌ " + err.message;
  } finally {
    settingsEls.save.disabled = false;
  }
}

async function testSettings() {
  settingsEls.test.disabled = true;
  settingsEls.msg.textContent = "Probando conexión…";
  try {
    const res = await fetch("/api/settings/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ which: "all" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error al probar");
    const lines = [];
    if (data.llm) lines.push(data.llm.ok ? `✅ IA (${data.llm.model || "modelo"}): OK` : `❌ IA: ${data.llm.error}`);
    if (data.asr) lines.push(data.asr.ok ? `✅ Transcripción: OK${data.asr.note ? " (" + data.asr.note + ")" : ""}` : `❌ Transcripción: ${data.asr.error}`);
    settingsEls.msg.textContent = lines.join("  ·  ");
  } catch (err) {
    settingsEls.msg.textContent = "❌ " + err.message;
  } finally {
    settingsEls.test.disabled = false;
  }
}

settingsEls.open?.addEventListener("click", openSettings);
settingsEls.close?.addEventListener("click", () => settingsEls.modal.classList.add("hidden"));
settingsEls.modal?.addEventListener("click", (e) => {
  if (e.target === settingsEls.modal) settingsEls.modal.classList.add("hidden");
});
settingsEls.llmProvider?.addEventListener("change", applyPreset);
settingsEls.save?.addEventListener("click", saveSettings);
settingsEls.test?.addEventListener("click", testSettings);

loadConfig();
loadHistory();
