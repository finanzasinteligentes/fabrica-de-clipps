"use strict";

const fs = require("fs");
const path = require("path");
const { run } = require("../lib/proc");
const { resolveYtDlp, ensureYtDlp, probeMedia, ffmpegPath } = require("../lib/binaries");

function isUrl(value) {
  return /^https?:\/\//i.test(value);
}

/**
 * Descarga un video desde cualquier enlace soportado por yt-dlp
 * (YouTube, TikTok, Instagram, Facebook, Twitch, X, Vimeo, etc.)
 * y devuelve la ruta local + metadatos del canal.
 */
async function downloadVideo(url, jobDir, { log = () => {}, onProgress = () => {} } = {}) {
  const cachedSource = path.join(jobDir, "source.mp4");
  if (fs.existsSync(cachedSource)) {
    log("Video ya descargado. Reutilizando archivo local...");
    return readResult(cachedSource, jobDir, url, true);
  }

  await ensureYtDlp(log);

  const outTemplate = path.join(jobDir, "source.%(ext)s");
  const args = [
    "--ffmpeg-location", path.dirname(ffmpegPath),
    "-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
    "--merge-output-format", "mp4",
    "--no-playlist",
    "--no-warnings",
    "--write-info-json",
    "--newline",
    "-o", outTemplate,
    url,
  ];

  log("Descargando video desde el enlace...");
  let lastPercent = 0;

  await run(resolveYtDlp(), args, {
    cwd: jobDir,
    timeoutMs: 45 * 60 * 1000,
    onLine: (line) => {
      const m = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (m) {
        const pct = Number(m[1]);
        if (pct - lastPercent >= 2 || pct === 100) {
          lastPercent = pct;
          onProgress(pct);
          log(`Descargando... ${pct.toFixed(0)}%`);
        }
      } else if (/\[(Merger|ExtractAudio|Fixup)/i.test(line)) {
        log("Procesando y uniendo pistas de audio y video...");
      }
    },
  });

  return readResult(path.join(jobDir, "source.mp4"), jobDir, url, false, log);
}

async function readResult(sourceFile, jobDir, url, cached, log = () => {}) {
  if (!fs.existsSync(sourceFile)) {
    // Busca cualquier archivo de video por si yt-dlp uso otra extension
    const candidates = fs.readdirSync(jobDir).filter((f) => /^source\.(mp4|mkv|webm|mov)$/i.test(f));
    if (!candidates.length) throw new Error("La descarga termino pero no se encontro el archivo de video.");
    fs.renameSync(path.join(jobDir, candidates[0]), sourceFile);
  }

  let meta = {};
  const infoFile = fs.existsSync(path.join(jobDir, "source.info.json"))
    ? path.join(jobDir, "source.info.json")
    : fs.readdirSync(jobDir).find((f) => f.endsWith(".info.json"));

  if (infoFile) {
    try {
      const raw = JSON.parse(fs.readFileSync(infoFile, "utf8"));
      meta = {
        title: raw.title || "",
        uploader: raw.uploader || raw.channel || "",
        description: (raw.description || "").slice(0, 1500),
        duration: raw.duration || 0,
        webpageUrl: raw.webpage_url || url,
        tags: raw.tags || [],
      };
    } catch {}
  }

  const probed = await probeMedia(sourceFile);
  const media = {
    duration: probed.duration,
    width: probed.width,
    height: probed.height,
    hasAudio: probed.hasAudio,
  };
  log(`Video listo: ${Math.round(media.duration)}s, ${media.width}x${media.height}.`);
  return { sourceFile, meta, media, cached };
}


module.exports = { downloadVideo, isUrl };
