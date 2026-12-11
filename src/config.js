"use strict";

const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const root = path.resolve(__dirname, "..");
const dataDir = path.resolve(root, process.env.DATA_DIR || "data");

for (const dir of [dataDir, path.join(dataDir, "jobs"), path.join(dataDir, "bin"), path.join(dataDir, "music")]) {
  fs.mkdirSync(dir, { recursive: true });
}

const env = (name, def = "") => (process.env[name] || def).trim();
const trimSlash = (u) => (u || "").replace(/\/+$/, "");

module.exports = {
  root,
  dataDir,
  publicDir: path.join(root, "public"),
  jobsDir: path.join(dataDir, "jobs"),
  binDir: path.join(dataDir, "bin"),
  musicDir: path.join(dataDir, "music"),
  port: Number(env("PORT", "3000")),
  llm: {
    baseUrl: trimSlash(env("LLM_BASE_URL", "https://api.deepseek.com/v1")),
    model: env("LLM_MODEL", "deepseek-chat"),
    apiKey: env("LLM_API_KEY"),
    // Respaldo opcional: si el proveedor principal devuelve 429/error, se
    // reintenta contra este endpoint (p.ej. FreeLLMAPI en localhost:3001
    // o al reves: Groq de principal y FreeLLMAPI de respaldo). Solo por .env.
    fallback: {
      baseUrl: trimSlash(env("LLM_FALLBACK_BASE_URL", "")),
      model: env("LLM_FALLBACK_MODEL", ""),
      apiKey: env("LLM_FALLBACK_API_KEY", ""),
    },
    maxTokens: Number(env("LLM_MAX_TOKENS", "0")) || 0,
  },
  asr: {
    baseUrl: trimSlash(env("ASR_BASE_URL", "https://api.openai.com/v1")),
    model: env("ASR_MODEL", "whisper-1"),
    // La clave unificada de FreeLLMAPI (freellmapi-...) NO es valida para
    // Whisper: solo heredarla si el LLM es un proveedor directo (Groq/OpenAI).
    apiKey: env("ASR_API_KEY") || (env("LLM_API_KEY").startsWith("freellmapi-") ? "" : env("LLM_API_KEY")),
    language: env("ASR_LANGUAGE", "es"),
    fallbackModel: env("ASR_FALLBACK_MODEL", ""),
    // auto: nube si hay clave, local si no. cloud: solo nube. local: solo local.
    provider: (env("ASR_PROVIDER", "auto") || "auto").toLowerCase(),
    localModel: env("ASR_LOCAL_MODEL", "Xenova/whisper-base"),
    localFallback: env("ASR_LOCAL_FALLBACK", "true") !== "false",
  },
  defaults: {
    clips: Number(env("DEFAULT_CLIPS", "5")),
    ratio: "9:16",
    subtitles: true,
    emojis: true,
    maxClipSeconds: Number(env("MAX_CLIP_SECONDS", "75")),
    minClipSeconds: 12,
  },
};
