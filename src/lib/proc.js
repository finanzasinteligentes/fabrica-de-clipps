"use strict";

const { spawn } = require("child_process");

/**
 * Ejecuta un proceso y devuelve { code, stdout, stderr }.
 * onLine(stderr|stdout line) permite reportar progreso.
 */
function run(command, args, options = {}) {
  const { cwd, timeoutMs = 0, onLine, maxBuffer = 64 * 1024 * 1024 } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill("SIGKILL"); } catch {}
        }, timeoutMs)
      : null;

    const consume = (stream, isErr) => {
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        if (isErr) {
          if (stderr.length < maxBuffer) stderr += chunk;
        } else if (stdout.length < maxBuffer) {
          stdout += chunk;
        }
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        if (onLine) for (const line of lines) if (line.trim()) onLine(line.trim(), isErr);
      });
      stream.on("end", () => {
        const tail = buffer.trim();
        if (tail && onLine) onLine(tail, isErr);
      });
    };

    consume(child.stdout, false);
    consume(child.stderr, true);

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(new Error(`No se pudo ejecutar "${command}": ${err.message}`));
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        return reject(new Error(`Tiempo de espera agotado ejecutando ${command}`));
      }
      if (code === 0) return resolve({ code, stdout, stderr });
      const detail = (stderr || stdout || "").split(/\r?\n/).filter(Boolean).slice(-12).join("\n");
      return reject(new Error(`${command.split(/[\\/]/).pop()} termino con codigo ${code}.\n${detail}`));
    });
  });
}

module.exports = { run };
