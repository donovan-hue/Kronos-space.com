const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const testDir = path.resolve(__dirname, "..");
const unitFiles = fs
  .readdirSync(testDir)
  .filter((name) => name.endsWith(".test.js") && !name.endsWith(".e2e.test.js"))
  .sort()
  .map((name) => path.join("test", name));

if (unitFiles.length === 0) {
  console.error("No se encontraron pruebas unitarias o de contrato en server/test.");
  process.exit(1);
}

const args = ["--test", ...process.argv.slice(2), ...unitFiles];
const result = spawnSync(process.execPath, args, {
  cwd: path.resolve(testDir, ".."),
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: process.env.NODE_ENV || "test" }
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
