"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const config = require("../config");
const { downloadVideo } = require("./downloader");
const { transcribe } = require("./transcriber");
const { analyze, consolidateTags, timestampLink } = require("./analyzer");
const { renderClip, writeSeoPack } = require("./renderer");

const jobs = new Map();
const queue = [];
let running = false;

function loadPersisted() {
  try {
    for (const name of fs.readdirSync(config.jobsDir)) {
      const file = path.join(config.jobsDir, name, "job.json");
      if (!fs.existsSync(file)) continue;
      const job = JSON.parse(fs.readFileSync(file, "utf8"));
      if (job.status === "running" || job.status === "queued") {
        job.status = "error";
        job.error = "El servidor se reinicio durante el procesamiento. Vuelve a intentarlo.";
      }
      jobs.set(job.id, job);
    }
  } catch (err) {
    console.warn("[jobs] No se pudo cargar el historial:", err.message);
  }
}
loadPersisted();

function save(job) {
  try {
    job.updatedAt = Date.now();
    fs.writeFileSync(path.join(config.jobsDir, job.id, "job.json"), JSON.stringify(job, null, 2), "utf8");
  } catch (err) {
    console.warn("[jobs] No se pudo guardar el trabajo:", err.message);
  }
}

function createJob({ url, options = {} }) {
  const id = crypto.randomUUID();
  const dir = path.join(config.jobsDir, id);
  fs.mkdirSync(dir, { recursive: true });

  const job = {
    id,
    url,
    dir,
    options: {
      clips: Math.min(12, Math.max(1, Number(options.clips) || config.defaults.clips)),
      ratio: options.ratio || config.defaults.ratio,
      subtitles: options.subtitles !== false,
      emojis: options.emojis !== false,
      hooks: options.hooks !== false,
      hookSeconds: Number(options.hookSeconds) || 4,
      captionStyle: options.captionStyle || "classic",
      layout: options.layout || "auto",
      context: String(options.context || "").slice(0, 1000),
      music: options.music || null,
      humanize: options.humanize !== false,
      minSeconds: Number(options.minSeconds) || config.defaults.minClipSeconds,
      maxSeconds: Number(options.maxSeconds) || config.defaults.maxClipSeconds,
      fixedSeconds: Math.max(0, Number(options.fixedSeconds) || 0),
    },
    status: "queued",
    stage: "En cola",
    progress: 2,
    logs: [],
    meta: null,
    media: null,
    analysis: null,
    clips: [],
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  jobs.set(id, job);
  save(job);
  queue.push(id);
  processQueue();
  return job;
}

function log(job, message) {
  const line = `${new Date().toLocaleTimeString("es-CO", { hour12: false })}  ${message}`;
  job.logs.push(line);
  if (job.logs.length > 400) job.logs.shift();
  job.updatedAt = Date.now();
  save(job);
}

function setStage(job, stage, progress) {
  job.stage = stage;
  if (typeof progress === "number") job.progress = Math.round(progress);
  job.updatedAt = Date.now();
  save(job);
}

async function processQueue() {
  if (running) return;
  const id = queue.shift();
  if (!id) return;
  const job = jobs.get(id);
  if (!job) return processQueue();

  running = true;
  try {
    await runJob(job);
  } catch (err) {
    job.status = "error";
    job.error = err.message || String(err);
    job.stage = "Error";
    log(job, `ERROR: ${job.error}`);
  } finally {
    save(job);
    running = false;
    processQueue();
  }
}

async function runJob(job) {
  job.status = "running";
  const musicFile = job.options.music ? path.join(config.musicDir, job.options.music) : null;

  // 1) Descarga
  setStage(job, "Descargando video", 5);
  const { sourceFile, meta, media } = await downloadVideo(job.url, job.dir, {
    log: (m) => log(job, m),
    onProgress: (pct) => setStage(job, "Descargando video", 5 + pct * 0.2),
  });
  job.meta = meta;
  job.media = media;
  save(job);

  // 2) Transcripcion
  setStage(job, "Transcribiendo audio", 27);
  const transcript = await transcribe(
    sourceFile,
    job.dir,
    (m) => log(job, m),
    (done, total) => setStage(job, `Transcribiendo audio ${done}/${total}`, 27 + (done / total) * 21),
    { cacheKey: `${meta.webpageUrl || job.url}|${(media.duration || 0).toFixed(1)}` }
  );
  setStage(job, "Transcripcion lista", 48);

  // 3) Analisis IA (se reutiliza si es un re-render)
  let analysis;
  if (job.reuseAnalysis && job.analysis?.clips?.length) {
    analysis = job.analysis;
    log(job, "Reutilizando seleccion y SEO del analisis anterior.");
    setStage(job, "Analisis reutilizado", 59);
  } else {
    setStage(job, "Seleccionando mejores momentos", 52);
    analysis = await analyze({
      segments: transcript.segments,
      words: transcript.words,
      meta,
      options: job.options,
      duration: media.duration,
      log: (m) => log(job, m),
    });
    job.reuseAnalysis = true;
  }

  if (!analysis.clips.length) {
    throw new Error("No se encontraron momentos validos en el video. Prueba con un video con voz clara.");
  }

  analysis.clips = analysis.clips.map((clip) => ({
    ...clip,
    tagPack: consolidateTags(clip.tags),
  }));
  job.analysis = analysis;
  save(job);
  setStage(job, "Clips seleccionados", 60);

  // 4) Render de cada clip
  const total = analysis.clips.length;
  for (let i = 0; i < total; i++) {
    const clip = analysis.clips[i];
    const base = 60 + (i / total) * 38;
    setStage(job, `Renderizando clip ${i + 1} de ${total}`, base);
    try {
      const video = await renderClip({
        sourceFile,
        jobDir: job.dir,
        clip,
        index: i + 1,
        media,
        words: transcript.words,
        options: { ...job.options, theme: analysis.theme },
        musicFile,
        log: (m) => log(job, m),
      });
      job.clips.push({ index: i + 1, start: clip.start, end: clip.end, ...video });
      save(job);
    } catch (err) {
      log(job, `No se pudo renderizar el clip ${i + 1}: ${err.message}`);
    }
  }

  if (!job.clips.length) throw new Error("Ningun clip pudo renderizarse correctamente.");

  writeSeoPack(job.dir, { meta, analysis });
  job.transcript = {
    words: transcript.words.length,
    segments: transcript.segments.length,
  };
  job.status = "done";
  setStage(job, "Completado", 100);
  log(job, `Listo: ${job.clips.length} clips generados.`);
}

function rerenderJob(id, overrides = {}) {
  const job = jobs.get(id);
  if (!job) return null;
  if (job.status === "running" || job.status === "queued") {
    throw new Error("El trabajo sigue en proceso. Espera a que termine.");
  }
  const o = overrides || {};
  const prevMin = Number(job.options.minSeconds) || config.defaults.minClipSeconds;
  const prevMax = Number(job.options.maxSeconds) || config.defaults.maxClipSeconds;
  const prevFixed = Number(job.options.fixedSeconds) || 0;
  const nextMin = Number(o.minSeconds) || prevMin;
  const nextMax = Number(o.maxSeconds) || prevMax;
  const nextFixed =
    o.fixedSeconds !== undefined ? Math.max(0, Number(o.fixedSeconds) || 0) : prevFixed;
  const durationChanged = nextMin !== prevMin || nextMax !== prevMax || nextFixed !== prevFixed;
  job.options = {
    ...job.options,
    clips: Math.min(12, Math.max(1, Number(o.clips) || job.options.clips)),
    ratio: o.ratio || job.options.ratio,
    subtitles: o.subtitles !== undefined ? o.subtitles !== false : job.options.subtitles,
    emojis: o.emojis !== undefined ? o.emojis !== false : job.options.emojis,
    hooks: o.hooks !== undefined ? o.hooks !== false : job.options.hooks,
    captionStyle: o.captionStyle || job.options.captionStyle || "classic",
    layout: o.layout || job.options.layout || "auto",
    music: o.music !== undefined ? o.music : job.options.music,
    humanize: o.humanize !== undefined ? o.humanize !== false : job.options.humanize,
    minSeconds: nextMin,
    maxSeconds: nextMax,
    fixedSeconds:
      o.fixedSeconds !== undefined
        ? Math.max(0, Number(o.fixedSeconds) || 0)
        : Number(job.options.fixedSeconds) || 0,
  };
  job.clips = [];
  job.error = null;
  // Si cambió la duración de los cortes, hay que volver a analizar para
  // reseleccionar los momentos (la transcripción se reutiliza de la caché).
  job.reuseAnalysis = Boolean(job.analysis?.clips?.length) && !durationChanged;
  job.status = "queued";
  job.stage = "En cola";
  job.progress = 2;
  try { fs.rmSync(path.join(job.dir, "clips"), { recursive: true, force: true }); } catch {}
  save(job);
  queue.push(id);
  processQueue();
  return job;
}

function getJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return publicJob(job);
}

function publicJob(job) {
  return {
    id: job.id,
    url: job.url,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    error: job.error,
    logs: job.logs.slice(-40),
    meta: job.meta,
    media: job.media,
    niche: job.analysis?.niche || "",
    tone: job.analysis?.tone || "",
    theme: job.analysis?.theme || "",
    provider: job.analysis?.provider || "",
    channelWarning: job.analysis?.channelWarning || null,
    clips: job.analysis?.clips?.map((clip, i) => {
      const video = job.clips.find((c) => c.index === i + 1);
      return {
        index: i + 1,
        start: clip.start,
        end: clip.end,
        score: clip.score,
        hook: clip.hook,
        reason: clip.reason,
        title: clip.title,
        titles: clip.titles,
        description: clip.description,
        hashtags: clip.hashtags,
        tags: clip.tags,
        tagPack: clip.tagPack,
        retention: clip.retention,
        monetization: clip.monetization,
        link: clip.link || timestampLink(job.meta?.webpageUrl || job.url, clip.start),
        theme: analysis.theme || "",
        video: video
          ? { url: video.file, thumb: video.thumb, thumbs: video.thumbs || [], width: video.width, height: video.height, duration: video.duration, tracked: video.tracked, layout: video.layout, humanized: video.humanized, cutSeconds: video.cutSeconds }
          : null,
      };
    }) || [],
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((j) => ({
      id: j.id,
      url: j.url,
      title: j.meta?.title || j.url,
      status: j.status,
      progress: j.progress,
      clips: j.analysis?.clips?.length || 0,
      createdAt: j.createdAt,
    }));
}

function deleteJob(id) {
  const job = jobs.get(id);
  if (!job) return false;
  jobs.delete(id);
  try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {}
  return true;
}

module.exports = { createJob, getJob, listJobs, deleteJob, rerenderJob, publicJob, jobs };
