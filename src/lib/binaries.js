"use strict";

const fs = require("fs");
const path = require("path");
const config = require("../config");

const ffmpegPath = require("ffmpeg-static");
const ffprobePath = require("ffprobe-static").path;

function resolveYtDlp() {
  const exe = path.join(config.binDir, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  return exe;
}

function ytDlpExists() {
  return fs.existsSync(resolveYtDlp());
}

/** Descarga el binario de yt-dlp si no existe (solo la primera vez). */
async function ensureYtDlp(log = () => {}) {
  const dest = resolveYtDlp();
  if (fs.existsSync(dest)) return dest;

  log("Descargando yt-dlp por primera vez (solo ocurre una vez)...");
  const mod = require("yt-dlp-wrap");
  const YTDlpWrap = mod.default || mod;

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await YTDlpWrap.downloadFromGithub(dest);
  if (process.platform !== "win32") {
    try { fs.chmodSync(dest, 0o755); } catch {}
  }
  if (!fs.existsSync(dest)) throw new Error("No se pudo descargar yt-dlp.");
  log("yt-dlp listo.");
  return dest;
}

async function probeMedia(file) {
  const { run } = require("./proc");
  const { stdout } = await run(ffprobePath, [
    "-v", "error",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    file,
  ]);
  const info = JSON.parse(stdout || "{}");
  const streams = info.streams || [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  const duration = Number(info.format?.duration || video?.duration || 0);
  return {
    duration,
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    hasAudio: Boolean(audio),
    video,
    audio,
  };
}

module.exports = { ffmpegPath, ffprobePath, resolveYtDlp, ytDlpExists, ensureYtDlp, probeMedia };
