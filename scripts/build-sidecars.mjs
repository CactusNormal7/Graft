// Build the graft-mcp server shipped inside the app (Tauri `externalBin`, see
// src-tauri/tauri.bundle.conf.json). Tauri expects
// `src-tauri/binaries/graft-mcp-<target triple>[.exe]` and installs it next to
// the app executable, where "Install in Claude Desktop" looks for it.
//
// Usage: node scripts/build-sidecars.mjs [target triple]
// Without a triple it builds for this machine.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SIDECAR = "graft-mcp";
const tauriDir = fileURLToPath(new URL("../src-tauri", import.meta.url));
const requestedTarget = process.argv[2];

function hostTriple() {
  const rustInfo = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const triple = /^host: (\S+)$/m.exec(rustInfo)?.[1];
  if (!triple) throw new Error("Could not read the host target triple from `rustc -vV`.");
  return triple;
}

const triple = requestedTarget ?? hostTriple();
const extension = triple.includes("windows") ? ".exe" : "";
const targetArgs = requestedTarget ? ["--target", requestedTarget] : [];
execFileSync("cargo", ["build", "--release", "--bin", SIDECAR, ...targetArgs], { cwd: tauriDir, stdio: "inherit" });

const builtDir = requestedTarget
  ? join(tauriDir, "target", requestedTarget, "release")
  : join(tauriDir, "target", "release");
const destination = join(tauriDir, "binaries", `${SIDECAR}-${triple}${extension}`);
mkdirSync(join(tauriDir, "binaries"), { recursive: true });
copyFileSync(join(builtDir, `${SIDECAR}${extension}`), destination);
process.stdout.write(`Sidecar ready: ${destination}\n`);
