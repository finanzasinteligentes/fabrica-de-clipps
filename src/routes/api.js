"use strict";

const fs = require("fs");
const path = require("path");
const express = require("express");
const multer = require("multer");
const archiver = require("archiver");
const RateLimit = require("express-rate-limit");
const config = require("../config");
const jobsService = require("../services/jobs");
const settingsService = require("../services/settings");
const { isUrl } = require("../services/downloader");

// Rate limiting por IP global
const globalLimiter = RateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100, // límite de 100 requests por IP por ventana
  message: { error: "Demasiadas peticiones desde esta IP. Inténtalo de nuevo en 15 minutos." },
  standardHeaders: true, // retornar headers `RateLimit-*` en la respuesta
  legacyHeaders: false, // desactivar headers `X-RateLimit-*`
});

// Rate limiting más estricto para creación de trabajos
const jobCreateLimiter = RateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  max: 10, // máximo 10 trabajos por hora por IP
  message: { error: "Límite de trabajos alcanzado. Máximo 10 trabajos por hora." },
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate límite para re-renders
const rerenderLimiter = RateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 5, // máximo 5 re-renders por minuto
  message: { error: "Demasiados re-renders. Máximo 5 por minuto." },
  standardHeaders: true,
  legacyHeaders: false,
});

// CORS configurado solo para dominios confiables
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "").split(",").filter(Boolean);

function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (allowedOrigins.length === 0) {
    // Sin restricciones en desarrollo (lista vacía)
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    return next();
  }
  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else if (process.env.NODE_ENV !== "production") {
    // En desarrollo permitir todos
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  next();
}

// Validación de tamaño de cuerpo JSON
const bodySizeLimit = 2 * 1024 * 1024; // 2MB máximo

function validateBodySize(req, res, next) {
  let size = req.headers["content-length"] || 0;
  // Si no hay header, intentar estimar
  if (!size && req.socket) {
    size = req.socket.remoteAddress ? 0 : 0;
  }
  if (size > bodySizeLimit) {
    return res.status(413).json({ error: "Cuerpo de petición demasiado grande (máx 2MB)." });
  }
  next();
}

// Header de seguridad
const securityHeaders = (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
}

const router = express.Router();

// Track active jobs per IP for DoS protection
const activeJobsByIP = new Map();

// Middleware para contar trabajos activos por IP
function countActiveJobIP(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress;
  let count = activeJobsByIP.get(ip) || 0;
  // Máximo 3 trabajos activos simultáneos por IP
  if (count >= 3) {
    return res.status(429).json({ error: "Demasiados trabajos simultáneos desde esta IP (máx 3)." });
  }
  activeJobsByIP.set(ip, count + 1);
  // Limpiar después de un tiempo
  setTimeout(() => {
    const c = activeJobsByIP.get(ip) || 0;
    if (c > 0) activeJobsByIP.set(ip, c - 1);
  }, 5 * 60 * 1000); // 5 minutos
  next();
}

// Middleware de logging de seguridad
function securityLogger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    const ip = req.ip || req.socket.remoteAddress;
    const method = req.method;
    const url = req.originalUrl;
    const status = res.statusCode;
    // Log solo de errores o cosas sospechosas
    if (status >= 400) {
      console.log(`[SECURITY] ${ip} ${method} ${url} -> ${status} ${duration}ms`);
    }
  });
  next();
}

router.use(securityLogger);

// ... routes de abajo siguen igual ...

// Protección de los endpoints de configuración: si hay REMOTE_API_TOKEN
// configurado, exige el token. Así nadie puede cambiar tus claves desde fuera.
function requireTokenIfSet(req, res, next) {
  const expectedToken = process.env.REMOTE_API_TOKEN;
  if (!expectedToken) return next(); // sin token configurado = uso local/personal
  const remoteToken = req.headers["x-remote-token"];
  if (remoteToken !== expectedToken) {
    return res.status(401).json({ error: "Token de acceso remoto requerido o inválido." });
  }
  next();
}

// Lee la configuración actual de APIs (claves enmascaradas)
router.get("/settings", requireTokenIfSet, (req, res) => {
  res.json(settingsService.getSettings());
});

// Guarda claves y proveedores en .env y aplica en caliente
router.post("/settings", requireTokenIfSet, (req, res) => {
  try {
    const result = settingsService.saveSettings(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "No se pudo guardar la configuración: " + err.message });
  }
});

// Prueba la conexión con las APIs configuradas
router.post("/settings/test", requireTokenIfSet, async (req, res) => {
  try {
    const which = req.body?.which || "all";
    const results = await settingsService.testConnection(which);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/config", (req, res) => {
  let musicFiles = [];
  try {
    musicFiles = fs.readdirSync(config.musicDir).filter((f) => /\.(mp3|wav|m4a|ogg|aac)$/i.test(f));
  } catch {}

  res.json({
    hasLLM: Boolean(config.llm.apiKey),
    hasASR: Boolean(config.asr.apiKey) || config.asr.provider !== "cloud",
    llm: { baseUrl: config.llm.baseUrl, model: config.llm.model },
    asr: {
      baseUrl: config.asr.baseUrl,
      model: config.asr.model,
      provider: config.asr.provider,
      localModel: config.asr.localModel,
      localFallback: config.asr.localFallback,
    },
    defaults: config.defaults,
    musicFiles,
  });
});

router.post("/jobs", globalLimiter, (req, res) => {
  // Autenticación opcional con token remoto
  const remoteToken = req.headers["x-remote-token"];
  const expectedToken = process.env.REMOTE_API_TOKEN;
  if (remoteToken && expectedToken && remoteToken !== expectedToken) {
    return res.status(401).json({ error: "Token de acceso remoto inválido." });
  }

  const { url, options } = req.body || {};
  if (!url || !isUrl(String(url).trim())) {
    return res.status(400).json({ error: "Ingresa un enlace valido (http o https)." });
  }

  // Validar opciones límites
  if (options) {
    if (options.clips && (Number(options.clips) < 1 || Number(options.clips) > 20)) {
      return res.status(400).json({ error: "El número de clips debe estar entre 1 y 20." });
    }
    if (options.ratio && !["9:16", "4:5", "1:1", "16:9", "3:4"].includes(String(options.ratio))) {
      return res.status(400).json({ error: "Formato de ratio inválido." });
    }
    if (options.context && String(options.context).length > 500) {
      return res.status(400).json({ error: "El contexto no puede exceder 500 caracteres." });
    }
    if (options.minSeconds != null && (Number(options.minSeconds) < 5 || Number(options.minSeconds) > 180)) {
      return res.status(400).json({ error: "La duración mínima debe estar entre 5 y 180 segundos." });
    }
    if (options.maxSeconds != null && (Number(options.maxSeconds) < 8 || Number(options.maxSeconds) > 180)) {
      return res.status(400).json({ error: "La duración máxima debe estar entre 8 y 180 segundos." });
    }
    const fixed = Number(options.fixedSeconds) || 0;
    if (fixed > 0 && (fixed < 5 || fixed > 180)) {
      return res.status(400).json({ error: "La duración fija debe estar entre 5 y 180 segundos." });
    }
    if (!fixed && options.minSeconds != null && options.maxSeconds != null && Number(options.maxSeconds) <= Number(options.minSeconds)) {
      return res.status(400).json({ error: "La duración máxima debe ser mayor que la mínima." });
    }
  }

  if (!config.asr.apiKey && config.asr.provider === "cloud") {
    return res.status(400).json({
      error: "Falta la clave de transcripcion. Abre el archivo .env y configura ASR_API_KEY (OpenAI o Groq). Reinicia el servidor.",
    });
  }
  const job = jobsService.createJob({ url: String(url).trim(), options: options || {} });
  res.status(201).json({ id: job.id });
});

router.post("/jobs/:id/rerender", rerenderLimiter, (req, res) => {
  // Autenticación opcional con token remoto
  const remoteToken = req.headers["x-remote-token"];
  const expectedToken = process.env.REMOTE_API_TOKEN;
  if (remoteToken && expectedToken && remoteToken !== expectedToken) {
    return res.status(401).json({ error: "Token de acceso remoto inválido." });
  }

  try {
    const job = jobsService.rerenderJob(req.params.id, req.body?.options || req.body || {});
    if (!job) return res.status(404).json({ error: "Trabajo no encontrado." });
    res.status(202).json({ id: job.id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get("/jobs", (req, res) => {
  res.json(jobsService.listJobs());
});

router.get("/jobs/:id", (req, res) => {
  const job = jobsService.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: "Trabajo no encontrado." });
  res.json(job);
});

router.delete("/jobs/:id", (req, res) => {
  const ok = jobsService.deleteJob(req.params.id);
  res.json({ ok });
});

router.get("/jobs/:id/zip", (req, res) => {
  const job = jobsService.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: "Trabajo no encontrado." });

  const dir = path.join(config.jobsDir, job.id);
  if (!fs.existsSync(dir)) return res.status(404).json({ error: "Archivos no encontrados." });

  const safeTitle = (job.meta?.title || "clips").replace(/[^\p{L}\p{N}\-_ ]/gu, "").slice(0, 50).trim() || "clips";
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(safeTitle)}-clips.zip"`);

  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    console.error("[zip]", err);
    try { res.status(500).end(); } catch {}
  });
  archive.pipe(res);

  const clipsDir = path.join(dir, "clips");
  if (fs.existsSync(clipsDir)) archive.directory(clipsDir, "clips");
  const seo = path.join(dir, "pack-seo.txt");
  if (fs.existsSync(seo)) archive.file(seo, { name: "pack-seo.txt" });

  archive.finalize();
});

const upload = multer({
  dest: path.join(config.dataDir, "uploads"),
  limits: { fileSize: 40 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /audio\//.test(file.mimetype) || /\.(mp3|wav|m4a|ogg|aac)$/i.test(file.originalname);
    cb(ok ? null : new Error("El archivo debe ser audio (mp3, wav, m4a, ogg)."), ok);
  },
});

router.post("/music", upload.single("file"), validateBodySize, (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No se recibio ningun archivo." });
  const ext = path.extname(req.file.originalname) || ".mp3";
  const name = `musica-${Date.now()}${ext}`;
  const dest = path.join(config.musicDir, name);
  try {
    fs.renameSync(req.file.path, dest);
  } catch (err) {
    return res.status(500).json({ error: "No se pudo guardar el audio: " + err.message });
  }
  res.json({ name });
});

module.exports = router;
