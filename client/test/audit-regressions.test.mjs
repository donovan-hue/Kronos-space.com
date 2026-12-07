import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { recorteDeVideo } from "../src/lib/videoTrim.js";
import { renderPrompt } from "../src/features/image-ai/renderPrompt.js";

const MAX_PROMPT_LENGTH = 4000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_SRC = path.join(__dirname, "..", "src");

test("videoTrim: un edit.corte vacío en cero no oculta un media.trim activo", () => {
  const recorte = recorteDeVideo({
    type: "video",
    url: "/uploads/media/demo.mp4",
    trim: { start: 3, end: 9, muted: true },
    edit: { corte: { inicio: 0, fin: 0, silenciar: false } }
  });
  assert.deepEqual(recorte, { inicio: 3, fin: 9, silenciado: true });
});

test("videoTrim: devuelve null cuando hay secuencia multi-clip para no pelear con VideoSequence", () => {
  const recorte = recorteDeVideo({
    type: "video",
    url: "/uploads/media/demo.mp4",
    trim: { start: 1, end: 5, muted: false },
    edit: {
      corte: { inicio: 1, fin: 5, silenciar: false },
      clips: [
        { url: "/uploads/media/a.mp4", inicio: 0, fin: 3 },
        { url: "/uploads/media/b.mp4", inicio: 0, fin: 4 }
      ]
    }
  });
  assert.equal(recorte, null);
});

test("renderPrompt: trunca incluyendo la elipsis sin exceder MAX_PROMPT_LENGTH", () => {
  const texto = renderPrompt(
    "{{sujeto}}. {{escena}}.",
    ["sujeto", "escena"],
    { sujeto: "retrato ".repeat(600), escena: "cromo ".repeat(600) }
  );
  assert.ok(texto.length <= MAX_PROMPT_LENGTH, `longitud ${texto.length} > ${MAX_PROMPT_LENGTH}`);
  assert.equal(texto.endsWith("…"), true);
});

test("apiClient: elimina Content-Type fijo cuando el payload es FormData", () => {
  const src = fs.readFileSync(path.join(CLIENT_SRC, "services", "apiClient.js"), "utf8");
  assert.match(src, /config\.data instanceof FormData/);
  assert.match(src, /delete\(["']Content-Type["']\)/);
});

test("socket: expone subscribeSocket y reutiliza la instancia al rotar el token", () => {
  const src = fs.readFileSync(path.join(CLIENT_SRC, "services", "socket.js"), "utf8");
  assert.match(src, /export function subscribeSocket/);
  assert.match(src, /socket\.auth = \{ token \}/);
});

test("moderationService: createReport permite targetType 'live'", () => {
  const src = fs.readFileSync(path.join(CLIENT_SRC, "services", "moderationService.js"), "utf8");
  assert.match(src, /\["user",\s*"post",\s*"comment",\s*"live"\]/);
});

test("sw.js: excluye /uploads/ de la caché y valida origen en notificationclick", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8");
  assert.match(src, /startsWith\("\/uploads\/"\)/);
  assert.match(src, /!raw\.startsWith\("\/\/"\)/);
});
