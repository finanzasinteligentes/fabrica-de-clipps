"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ffmpegPath } = require("../lib/binaries");
const config = require("../config");

const WINDOW_SECONDS = Number(process.env.ASR_LOCAL_WINDOW_SECONDS) || 600;
const SAMPLE_RATE = 16000;

let asrPromise = null;

/** Carga (una sola vez) el modelo Whisper local en formato ONNX. */
async function getPipeline(log = () => {}) {
  if (asrPromise) return asrPromise;
  asrPromise = (async () => {
    const { pipeline, env } = require("@huggingface/transformers");
    env.cacheDir = path.join(config.dataDir, "models");
    const model = process.env.ASR_LOCAL_MODEL || "Xenova/whisper-base";
    log(`Cargando modelo local ${model} (la primera vez se descarga)...`);
    const asr = await pipeline("automatic-speech-recognition", model, { dtype: "q8" });
    log("Modelo local listo.");
    return asr;
  })().catch((err) => {
    asrPromise = null;
    throw err;
  });
  return asrPromise;
}

/** Extrae una ventana de audio como Float32Array mono a 16 kHz. */
function extractWindow(sourceFile, start, duration) {
  return new Promise((resolve, reject) => {
    const args = [
      "-v", "error",
      "-ss", String(start),
      "-t", String(duration),
      "-i", sourceFile,
      "-vn", "-ac", "1", "-ar", String(SAMPLE_RATE),
      "-f", "f32le", "-acodec", "pcm_f32le",
      "-",
    ];
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    const buffers = [];
    let err = "";
    child.stdout.on("data", (b) => buffers.push(b));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`No se pudo extraer audio: ${err.slice(-300)}`));
      const buf = Buffer.concat(buffers);
      const n = Math.floor(buf.length / 4);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

/**
 * Transcribe en local con Whisper (ONNX, sin claves ni limites de API).
 * Devuelve el mismo contrato que la nube: { words, segments, text }.
 */
async function transcribeLocal(sourceFile, { duration, log = () => {}, onProgress = () => {} } = {}) {
  const asr = await getPipeline(log);
  const total = Math.max(1, Math.ceil(duration / WINDOW_SECONDS));
  const language = config.asr.language || undefined;

  const words = [];
  const texts = [];

  for (let i = 0; i < total; i++) {
    const start = i * WINDOW_SECONDS;
    const winDuration = Math.min(WINDOW_SECONDS, duration - start);
    if (winDuration <= 0.2) break;

    log(`Transcribiendo en local ${i + 1}/${total} (${Math.round(winDuration / 60)} min)...`);
    onProgress(i, total);

    let audio;
    try {
      audio = await extractWindow(sourceFile, start, winDuration + 0.2);
    } catch (err) {
      log(`No se pudo extraer la ventana ${i + 1}: ${err.message}`);
      onProgress(i + 1, total);
      continue;
    }

    let out;
    try {
      out = await asr(audio, {
        language,
        task: "transcribe",
        return_timestamps: "word",
        chunk_length_s: 30,
        stride_length_s: 5,
      });
    } catch (err) {
      log(`Ventana ${i + 1} fallo (${err.message}). Continuando...`);
      onProgress(i + 1, total);
      continue;
    }

    if (out.text) texts.push(out.text.trim());

    for (const chunk of out.chunks || []) {
      const text = String(chunk.text || "").trim();
      if (!text) continue;
      const ts = chunk.timestamp;
      if (!Array.isArray(ts) || ts[0] == null) continue;
      const wStart = start + Number(ts[0]);
      const wEnd = start + Number(ts[1] != null ? ts[1] : Number(ts[0]) + 0.3);
      words.push({ start: wStart, end: Math.max(wStart + 0.05, wEnd), word: text });
    }

    onProgress(i + 1, total);
  }

  log(`Transcripcion local lista: ${words.length} palabras.`);
  return { words, segments: [], text: texts.join(" ").trim(), language: language || "" };
}

module.exports = { transcribeLocal };
