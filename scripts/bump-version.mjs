#!/usr/bin/env node
/**
 * Version bookkeeping for TT SlideViewer.
 *
 * `tauri.conf.json` points its `version` at `package.json`, so this file is the
 * single source of truth; `src-tauri/Cargo.toml` is kept in sync for the crate
 * metadata.
 *
 * Modes
 *   (no arg)      build hook: bump patch if this version was already used for a
 *                 build, otherwise keep it (so a version you set by hand is not
 *                 silently incremented before it ever ships).
 *   patch|minor|major
 *   set <x.y.z>   exactly that version.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = join(root, "package.json");
const cargoPath = join(root, "src-tauri", "Cargo.toml");
const markerPath = join(root, ".build-version");

const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const current = String(pkg.version ?? "");
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!m) {
  console.error(`[version] package.json version is not x.y.z: "${current}"`);
  process.exit(1);
}

const marker = existsSync(markerPath) ? readFileSync(markerPath, "utf8").trim() : null;
const [mode, explicit] = [process.argv[2], process.argv[3]];

let major = Number(m[1]);
let minor = Number(m[2]);
let patch = Number(m[3]);
let next = current;
const fromBuild = mode === undefined;

if (mode === "set") {
  const v = /^(\d+)\.(\d+)\.(\d+)$/.exec(explicit ?? "");
  if (!v) {
    console.error("[version] usage: node scripts/bump-version.mjs set <x.y.z>");
    process.exit(1);
  }
  [major, minor, patch] = v.slice(1).map(Number);
  next = `${major}.${minor}.${patch}`;
} else if (mode === "major" || mode === "minor" || mode === "patch") {
  if (mode === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (mode === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  next = `${major}.${minor}.${patch}`;
} else if (mode === undefined) {
  // Build hook. A version that has never shipped is kept as-is; one that was
  // already built gets a fresh patch so two installers never share a number.
  if (marker === current) {
    patch += 1;
    next = `${major}.${minor}.${patch}`;
  }
} else {
  console.error(`[version] unknown mode "${mode}" (use patch|minor|major|set <x.y.z>)`);
  process.exit(1);
}

if (next !== current) {
  pkg.version = next;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  const cargo = readFileSync(cargoPath, "utf8");
  const updated = cargo.replace(/^version = "[^"]*"$/m, `version = "${next}"`);
  if (!updated.includes(`version = "${next}"`)) {
    console.error("[version] could not update src-tauri/Cargo.toml");
    process.exit(1);
  }
  writeFileSync(cargoPath, updated);
}

if (fromBuild) {
  // Only a real build records the version it shipped; manual bumps leave the
  // marker alone so the next build adopts the version that was set by hand.
  writeFileSync(markerPath, `${next}\n`);
}
console.log(`[version] ${current}${next === current ? " (unchanged)" : ` -> ${next}`}`);
