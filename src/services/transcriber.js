"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { run } = require("../lib/proc");
const { ffmpegPath } = require("../lib/binaries");
const { probeMedia } = require("../lib/binaries");
const config = require("../config");

const MAX_UPLOAD_BYTES = 23 * 1024 * 1024;
const CHUNK_SECONDS = Number(process.env.ASR_CHUNK_SECONDS) || 300;
// Espera MAXIMA por reintento de transcripcion. Antes podia esperar 20 min
// por bloque: el trabajo parecia colgado y ningun video terminaba. Ahora,
// tras pocos reintentos cortos, se cae al modelo alternativo y luego a la
// transcripcion LOCAL (sin limites). Ajustable con ASR_RETRY_MAX_MS.
const RETRY_MAX_MS = Number(process.env.ASR_RETRY_MAX_MS) || 65000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch con reintentos cortos para 429 / 408 / 5xx.
 * Respeta Retry-After pero con tope RETRY_MAX_MS: mas vale caer pronto a
 * local que dejar el video esperando media hora por la cuota de la nube.
 */
async function fetchWithRetry(url, options, { attempts = 3, log = () => {} } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
    let res;
    try {
      res = await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      lastError = err;
      clearTimeout(timer);
      if (attempt === attempts - 1) throw err;
      await sleep(2000 * (attempt + 1));
      continue;
    }
    clearTimeout(timer);

    if (res.ok) return res;

    const status = res.status;
    const retryable = status === 429 || status === 408 || status >= 500;
    const body = await res.text().catch(() => "");
    lastError = new Error(`Transcripcion fallida (${status}): ${body.slice(0, 300)}`);
    if (!retryable || attempt === attempts - 1) throw lastError;

    const retryAfter = Number(res.headers.get("retry-after"));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(RETRY_MAX_MS, retryAfter * 1000)
      : Math.min(RETRY_MAX_MS, 5000 * Math.pow(2, attempt));
    log(`Limite de transcripcion alcanzado (${status}). Esperando ${Math.round(waitMs / 1000)}s antes de reintentar...`);
    await sleep(waitMs);
  }
  throw lastError;
}

async function extractAudio(sourceFile, jobDir, log) {
  const audioFile = path.join(jobDir, "audio.mp3");
  log("Extrayendo audio para transcripcion...");
  await run(ffmpegPath, [
    "-y", "-i", sourceFile,
    "-vn", "-ac", "1", "-ar", "16000",
    "-c:a", "libmp3lame", "-b:a", "48k",
    audioFile,
  ]);
  return audioFile;
}

/** Divide el audio en bloques de CHUNK_SECONDS para respetar los limites de la API. */
async function splitAudio(audioFile, jobDir, duration, log) {
  if (duration <= CHUNK_SECONDS) return [{ file: audioFile, offset: 0, index: 0 }];

  const pattern = path.join(jobDir, "chunk-%03d.mp3");
  const chunks = Math.ceil(duration / CHUNK_SECONDS);
  log(`Audio de ${Math.round(duration / 60)} min. Dividiendo en ${chunks} bloques de ${Math.round(CHUNK_SECONDS / 60)} min...`);

  await run(ffmpegPath, [
    "-y", "-i", audioFile,
    "-f", "segment", "-segment_time", String(CHUNK_SECONDS),
    "-c", "copy", pattern,
  ]);

  const files = fs
    .readdirSync(jobDir)
    .filter((f) => /^chunk-\d{3}\.mp3$/.test(f))
    .sort();

  return files.map((f, i) => ({ file: path.join(jobDir, f), offset: i * CHUNK_SECONDS, index: i }));
}

async function transcribeChunk(file, offset, log, model = config.asr.model) {
  if (!config.asr.apiKey) {
    throw new Error(
      "Falta la clave de transcripcion (ASR_API_KEY). Configurala en el archivo .env."
    );
  }

  const buffer = fs.readFileSync(file);
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`El bloque de audio pesa ${(buffer.length / 1048576).toFixed(1)} MB (maximo 23 MB).`);
  }

  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "audio/mpeg" }), path.basename(file));
  form.append("model", model);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  if (config.asr.language) form.append("language", config.asr.language);

  const res = await fetchWithRetry(`${config.asr.baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.asr.apiKey}` },
    body: form,
  }, { log });

  const data = await res.json();
  const words = (data.words || []).map((w) => ({
    start: Number(w.start) + offset,
    end: Number(w.end) + offset,
    word: String(w.word || "").trim(),
  })).filter((w) => w.word);

  const segments = (data.segments || []).map((s) => ({
    start: Number(s.start) + offset,
    end: Number(s.end) + offset,
    text: String(s.text || "").trim(),
  }));

  return { text: data.text || "", words, segments, model };
}

/**
 * Respaldo local POR BLOQUE: si la nube agota su cuota (429) en un bloque,
 * solo ese bloque se transcribe en local (sin limites) y el resto sigue en
 * nube/cache. Antes habia que esperar reintentos de 20 min por bloque o
 * rehacer el video entero en local.
 */
async function localChunkFallback(chunk, log, i, total, cause) {
  if (!config.asr.localFallback) throw cause;
  log(`Bloque ${i + 1}/${total} sin cuota en la nube (${String(cause.message || cause).slice(0, 120)}). Transcribiendo SOLO este bloque en local...`);
  try {
    const { transcribeLocal } = require("./localAsr");
    const { duration } = await probeMedia(chunk.file);
    const res = await transcribeLocal(chunk.file, { duration, log, onProgress: () => {} });
    const words = (res.words || []).map((w) => ({
      start: Number(w.start) + chunk.offset,
      end: Number(w.end) + chunk.offset,
      word: w.word,
    }));
    return { text: res.text || "", words, segments: [], model: `local:${config.asr.localModel}` };
  } catch (localErr) {
    throw new Error(`Bloque ${i + 1}: nube fallo (${String(cause.message || cause).slice(0, 120)}) y local tambien (${localErr.message}).`);
  }
}

/**
 * Transcribe con la nube (Whisper API), bloque por bloque y con cache local.
 */
async function transcribeCloud(sourceFile, jobDir, log, onProgress) {
  const audioFile = await extractAudio(sourceFile, jobDir, log);
  const { duration } = await probeMedia(audioFile);
  const chunks = await splitAudio(audioFile, jobDir, duration, log);

  const allWords = [];
  const allSegments = [];
  const texts = [];

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const cacheFile = path.join(jobDir, `transcript-${String(chunk.index).padStart(3, "0")}.json`);

    if (fs.existsSync(cacheFile)) {
      try {
        const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
        // La cache guarda su offset: si el tamano de bloque cambio, la
        // cache vieja no coincide y se ignora (evita tiempos corridos).
        // Cache legado (sin offset) solo es valida con bloques de 600 s.
        const offsetOk = cached.offset !== undefined
          ? cached.offset === chunk.offset
          : CHUNK_SECONDS === 600;
        if (offsetOk) {
          allWords.push(...cached.words);
          allSegments.push(...cached.segments);
          texts.push(cached.text || "");
          log(`Transcripcion del bloque ${i + 1}/${chunks.length} recuperada de cache.`);
          onProgress(i + 1, chunks.length);
          continue;
        }
        log(`Cache del bloque ${i + 1} ignorada (offset no coincide con el tamano de bloque actual).`);
      } catch {}
    }

    log(`Transcribiendo bloque ${i + 1}/${chunks.length} (${Math.round(Math.min(CHUNK_SECONDS, duration - i * CHUNK_SECONDS) / 60)} min)...`);
    onProgress(i, chunks.length);

    let part;
    try {
      part = await transcribeChunk(chunk.file, chunk.offset, log);
    } catch (err) {
      const fallback = config.asr.fallbackModel;
      if (fallback && fallback !== config.asr.model) {
        log(`Bloque ${i + 1} fallo con ${config.asr.model}. Probando modelo alternativo ${fallback}...`);
        try {
          part = await transcribeChunk(chunk.file, chunk.offset, log, fallback);
        } catch (err2) {
          part = await localChunkFallback(chunk, log, i, chunks.length, err2);
        }
      } else {
        part = await localChunkFallback(chunk, log, i, chunks.length, err);
      }
    }

    part = { ...part, offset: chunk.offset, chunkSeconds: CHUNK_SECONDS };
    fs.writeFileSync(cacheFile, JSON.stringify(part), "utf8");
    allWords.push(...part.words);
    allSegments.push(...part.segments);
    texts.push(part.text);
    onProgress(i + 1, chunks.length);
  }

  return normalizeTranscript(allWords, allSegments, texts, log);
}

/** Ordena, reconstruye segmentos si faltan y valida el resultado. */
function normalizeTranscript(allWords, allSegments, texts, log) {
  allWords.sort((a, b) => a.start - b.start);
  allSegments.sort((a, b) => a.start - b.start);

  // Algunos proveedores (p. ej. Groq) devuelven solo palabras: reconstruimos segmentos.
  const segments = allSegments.length ? allSegments : wordsToSegments(allWords);

  if (!allWords.length && !segments.length) {
    throw new Error("La transcripcion no devolvio texto. Verifica que el video tenga voz.");
  }

  const words = allWords.length ? allWords : segmentsToWords(segments);
  log(`Transcripcion lista: ${words.length} palabras, ${segments.length} segmentos.`);

  return { words, segments, text: texts.join(" ").trim(), language: config.asr.language || "" };
}

/**
 * Punto de entrada: elige nube o local, guarda/reutiliza cache global por video
 * y cae a local automaticamente si la nube se bloquea.
 */
async function transcribe(sourceFile, jobDir, log = () => {}, onProgress = () => {}, opts = {}) {
  const cacheFile = opts.cacheKey ? globalCacheFile(opts.cacheKey) : null;

  if (cacheFile && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      if (cached && Array.isArray(cached.words) && cached.words.length) {
        log(`Transcripcion recuperada de cache (${cached.words.length} palabras).`);
        return cached;
      }
    } catch {}
  }

  const provider = config.asr.provider;
  const useLocalFirst = provider === "local" || (provider === "auto" && !config.asr.apiKey);
  let result;

  if (useLocalFirst) {
    log(config.asr.apiKey
      ? "Transcripcion local (sin limites de API)..."
      : "Sin clave de nube: transcribiendo en local (sin limites)...");
    result = await localTranscribe(sourceFile, log, onProgress);
  } else {
    try {
      result = await transcribeCloud(sourceFile, jobDir, log, onProgress);
    } catch (err) {
      if (!config.asr.localFallback) throw err;
      log(`La nube fallo (${err.message.slice(0, 140)}).`);
      log("Cambiando a transcripcion LOCAL sin limites. Puede tardar mas...");
      result = await localTranscribe(sourceFile, log, onProgress);
    }
  }

  if (cacheFile) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(result), "utf8");
    } catch {}
  }
  return result;
}

async function localTranscribe(sourceFile, log, onProgress) {
  const { transcribeLocal } = require("./localAsr");
  const { duration } = await probeMedia(sourceFile);
  const res = await transcribeLocal(sourceFile, { duration, log, onProgress });
  return normalizeTranscript(res.words, res.segments, [res.text], log);
}

function globalCacheFile(key) {
  const hash = crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 24);
  return path.join(config.dataDir, "transcripts", `${hash}.json`);
}

/** Agrupa palabras en frases usando pausas y puntuacion. */
function wordsToSegments(words, maxWords = 14, maxGap = 0.9, maxSeconds = 10) {
  const segments = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    segments.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      text: current.map((w) => w.word).join(" "),
    });
    current = [];
  };

  for (const w of words) {
    if (current.length) {
      const prev = current[current.length - 1];
      const gap = w.start - prev.end;
      const tooLong = w.end - current[0].start > maxSeconds;
      const endsSentence = /[.!?]$/.test(prev.word);
      if (gap > maxGap || current.length >= maxWords || tooLong || endsSentence) flush();
    }
    current.push(w);
  }
  flush();
  return segments;
}

function segmentsToWords(segments) {
  const out = [];
  for (const seg of segments) {
    const tokens = seg.text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const step = (seg.end - seg.start) / tokens.length;
    tokens.forEach((tok, i) => {
      out.push({ start: seg.start + i * step, end: seg.start + (i + 1) * step, word: tok });
    });
  }
  return out;
}

module.exports = { transcribe };
