"use strict";

const path = require("path");
const express = require("express");
const config = require("./config");
const api = require("./routes/api");

const app = express();
app.use(express.json({ limit: "2mb" }));

app.use("/api", api);

// Archivos generados (clips, miniaturas, zip)
app.use(
  "/files",
  express.static(config.jobsDir, {
    fallthrough: false,
    setHeaders: (res) => res.setHeader("Cache-Control", "no-store"),
  })
);

// Interfaz web
app.use(express.static(config.publicDir));

app.get("/health", (req, res) => res.json({ ok: true }));

// Manejo de errores centralizado
app.use((err, req, res, next) => {
  console.error("[error]", err.message);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || "Error interno" });
});

const server = app.listen(config.port, () => {
  const url = `http://localhost:${config.port}`;
  console.log("");
  console.log("  ===============================================");
  console.log("   KLIP STUDIO  -  clips virales con IA + SEO");
  console.log("  ===============================================");
  console.log(`   Interfaz:      ${url}`);
  console.log(`   IA (clips):    ${config.llm.apiKey ? `${config.llm.model} listo` : "SIN clave (modo local)"}`);
  const asrLabel = config.asr.provider === "local"
    ? `local ${config.asr.localModel}`
    : config.asr.apiKey
      ? `${config.asr.model} listo${config.asr.localFallback ? " (+ local de respaldo)" : ""}`
      : `local ${config.asr.localModel} (sin clave de nube)`;
  console.log(`   Transcripcion: ${asrLabel}`);
  console.log("  ===============================================");
  console.log("");
});

process.on("SIGINT", () => {
  server.close(() => process.exit(0));
});
