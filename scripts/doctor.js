"use strict";

const fs = require("fs");
const path = require("path");
const config = require("../src/config");
const { ffmpegPath, ffprobePath, resolveYtDlp, ytDlpExists } = require("../src/lib/binaries");
const { run } = require("../src/lib/proc");

const ok = (m) => console.log("  [OK]   " + m);
const warn = (m) => console.log("  [AVISO] " + m);
const bad = (m) => console.log("  [FALTA] " + m);

(async () => {
  console.log("\n=== Klip Studio · diagnostico ===\n");

  ok(`Node ${process.version}`);

  if (fs.existsSync(ffmpegPath)) ok("FFmpeg incluido");
  else bad("FFmpeg no encontrado. Ejecuta: npm install-scripts approve ffmpeg-static");

  if (ffmpegPath && fs.existsSync(ffmpegPath)) {
    try {
      const { stdout } = await run(ffmpegPath, ["-hide_banner", "-filters"]);
      if (/subtitles/.test(stdout) && /\bass\b/.test(stdout)) ok("FFmpeg con libass (subtitulos)");
      else warn("FFmpeg sin filtro subtitles; los clips saldran sin texto.");
    } catch {}
  }

  if (fs.existsSync(ffprobePath)) ok("FFprobe incluido");
  else bad("FFprobe no encontrado (ffprobe-static).");

  if (ytDlpExists()) ok("yt-dlp descargado (" + resolveYtDlp() + ")");
  else warn("yt-dlp aun no descargado; se bajara solo en el primer trabajo.");

  const modelDir = path.join(path.dirname(require.resolve("@vladmandic/face-api/package.json")), "model");
  if (fs.existsSync(path.join(modelDir, "tiny_face_detector_model.bin"))) ok("Modelo de deteccion de rostros");
  else warn("Modelo de rostros ausente; se usara recorte centrado.");

  console.log("");
  if (config.asr.apiKey) ok(`Transcripcion: ${config.asr.model} @ ${config.asr.baseUrl}`);
  else bad("ASR_API_KEY sin configurar en .env (obligatorio para transcribir).");
  if (config.llm.apiKey) ok(`IA de clips: ${config.llm.model} @ ${config.llm.baseUrl}`);
  else warn("LLM_API_KEY sin configurar: los clips se elegiran por reglas locales.");

  console.log(`\n  Carpeta de datos: ${config.dataDir}`);
  console.log("\nSi todo esta en OK, ejecuta: npm start\n");
})();
