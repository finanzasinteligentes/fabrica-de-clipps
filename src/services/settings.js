"use strict";

// ============================================================
// Servicio de configuración de APIs en caliente.
// Permite leer/guardar claves y proveedores desde la interfaz
// web (panel "Configurar APIs") sin editar .env a mano.
// Guarda en .env y aplica los cambios en memoria al instante.
// ============================================================

const fs = require("fs");
const path = require("path");
const config = require("../config");

const envPath = path.join(config.root, ".env");

// Presets de proveedores conocidos. La interfaz los usa para
// autocompletar base URL y modelo al elegir un proveedor.
const PRESETS = {
  groq: {
    label: "Groq (gratis)",
    kind: "both",
    llmBaseUrl: "https://api.groq.com/openai/v1",
    llmModel: "openai/gpt-oss-120b",
    asrBaseUrl: "https://api.groq.com/openai/v1",
    asrModel: "whisper-large-v3-turbo",
    keyHint: "gsk_...",
  },
  deepseek: {
    label: "DeepSeek (barato)",
    kind: "llm",
    llmBaseUrl: "https://api.deepseek.com/v1",
    llmModel: "deepseek-chat",
    keyHint: "sk-...",
  },
  openai: {
    label: "OpenAI",
    kind: "both",
    llmBaseUrl: "https://api.openai.com/v1",
    llmModel: "gpt-4o-mini",
    asrBaseUrl: "https://api.openai.com/v1",
    asrModel: "whisper-1",
    keyHint: "sk-...",
  },
  gemini: {
    label: "Gemini (gratis)",
    kind: "llm",
    llmBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    llmModel: "gemini-2.0-flash",
    keyHint: "AIza...",
  },
  custom: {
    label: "Personalizado (compatible OpenAI)",
    kind: "both",
    llmBaseUrl: "",
    llmModel: "",
    asrBaseUrl: "",
    asrModel: "",
    keyHint: "",
  },
};

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

// Actualiza claves en .env preservando comentarios y orden.
// `updates` = { KEY: "value" | null }. null = no tocar.
function updateEnvFile(updates) {
  let content = "";
  try {
    content = fs.readFileSync(envPath, "utf8");
  } catch {
    content = "";
  }

  const lines = content.split(/\r?\n/);
  const keys = Object.keys(updates).filter((k) => updates[k] !== undefined && updates[k] !== null);
  const found = new Set();

  const out = lines.map((line) => {
    const m = line.match(/^([A-Za-z0-9_]+)=/);
    if (m && keys.includes(m[1])) {
      found.add(m[1]);
      return `${m[1]}=${updates[m[1]]}`;
    }
    return line;
  });

  for (const k of keys) {
    if (!found.has(k)) out.push(`${k}=${updates[k]}`);
  }

  fs.writeFileSync(envPath, out.join("\n"), "utf8");

  // Reflejar en process.env para esta sesión
  for (const k of keys) process.env[k] = updates[k];
}

const trimSlash = (u) => (u || "").replace(/\/+$/, "");

// Recalcula el objeto config en memoria a partir de process.env
function applyRuntime() {
  const env = (n, d = "") => (process.env[n] || d).trim();

  config.llm.baseUrl = trimSlash(env("LLM_BASE_URL", config.llm.baseUrl));
  config.llm.model = env("LLM_MODEL", config.llm.model);
  config.llm.apiKey = env("LLM_API_KEY", config.llm.apiKey);

  config.asr.baseUrl = trimSlash(env("ASR_BASE_URL", config.asr.baseUrl));
  config.asr.model = env("ASR_MODEL", config.asr.model);
  config.asr.apiKey = env("ASR_API_KEY") || env("LLM_API_KEY") || config.asr.apiKey;
  config.asr.provider = (env("ASR_PROVIDER", config.asr.provider) || "auto").toLowerCase();
  config.asr.localModel = env("ASR_LOCAL_MODEL", config.asr.localModel);
  config.asr.localFallback = env("ASR_LOCAL_FALLBACK", config.asr.localFallback ? "true" : "false") !== "false";
  config.asr.language = env("ASR_LANGUAGE", config.asr.language);
}

function getSettings() {
  return {
    llm: {
      baseUrl: config.llm.baseUrl,
      model: config.llm.model,
      hasKey: Boolean(config.llm.apiKey),
      keyMasked: maskKey(config.llm.apiKey),
    },
    asr: {
      baseUrl: config.asr.baseUrl,
      model: config.asr.model,
      provider: config.asr.provider,
      hasKey: Boolean(config.asr.apiKey),
      keyMasked: maskKey(config.asr.apiKey),
      localModel: config.asr.localModel,
      localFallback: config.asr.localFallback,
      language: config.asr.language,
    },
    presets: PRESETS,
  };
}

// Guarda la configuración enviada desde la interfaz.
function saveSettings(body = {}) {
  const updates = {};

  // ---------- LLM ----------
  if (body.llmBaseUrl) updates.LLM_BASE_URL = trimSlash(String(body.llmBaseUrl).trim());
  if (body.llmModel) updates.LLM_MODEL = String(body.llmModel).trim();
  if (body.llmApiKey && !String(body.llmApiKey).includes("•")) {
    // Si la clavede IA cambia y la de ASR estaba vacía/compartida, reutilizarla
    updates.LLM_API_KEY = String(body.llmApiKey).trim();
  }

  // ---------- ASR ----------
  if (body.asrBaseUrl) updates.ASR_BASE_URL = trimSlash(String(body.asrBaseUrl).trim());
  if (body.asrModel) updates.ASR_MODEL = String(body.asrModel).trim();
  if (body.asrProvider) updates.ASR_PROVIDER = String(body.asrProvider).trim().toLowerCase();
  if (body.asrApiKey && !String(body.asrApiKey).includes("•")) {
    updates.ASR_API_KEY = String(body.asrApiKey).trim();
  }
  // Una sola clave Groq sirve para todo: si ponen LLM key y no hay ASR key, reusar
  if (updates.LLM_API_KEY && !process.env.ASR_API_KEY && !updates.ASR_API_KEY) {
    updates.ASR_API_KEY = updates.LLM_API_KEY;
  }

  if (Object.keys(updates).length === 0) {
    return { ok: true, changed: false, settings: getSettings() };
  }

  updateEnvFile(updates);
  applyRuntime();

  return { ok: true, changed: true, settings: getSettings() };
}

async function testAuth(baseUrl, apiKey, model) {
  if (!baseUrl) throw new Error("Falta la Base URL.");
  if (!apiKey) throw new Error("Falta la API Key.");
  const res = await fetch(`${trimSlash(baseUrl)}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Credencial rechazada (${res.status}). ${text.slice(0, 180)}`);
  }
  return { ok: true, model: model || "" };
}

// Prueba la conexión con el proveedor indicado (o el actual).
async function testConnection(which = "all") {
  const results = {};
  const wantLLM = which === "all" || which === "llm";
  const wantASR = which === "all" || which === "asr";

  if (wantLLM) {
    try {
      results.llm = await testAuth(config.llm.baseUrl, config.llm.apiKey, config.llm.model);
    } catch (e) {
      results.llm = { ok: false, error: e.message };
    }
  }
  if (wantASR) {
    if (config.asr.provider === "local") {
      results.asr = { ok: true, note: "Modo local (no requiere clave en la nube)." };
    } else if (!config.asr.apiKey) {
      results.asr = { ok: false, error: "Sin clave de transcripción (se usará local si el respaldo está activo)." };
    } else {
      try {
        results.asr = await testAuth(config.asr.baseUrl, config.asr.apiKey, config.asr.model);
      } catch (e) {
        results.asr = { ok: false, error: e.message };
      }
    }
  }
  return results;
}

module.exports = { getSettings, saveSettings, testConnection, PRESETS };
