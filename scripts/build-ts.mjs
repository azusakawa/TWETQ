#!/usr/bin/env node
/**
 * TypeScript -> JavaScript artifact builder.
 *
 * TypeScript is the maintained source. The browser, the Cloudflare Worker and
 * the local scripts still execute plain JavaScript, so every .ts file under
 * public/, src/ and scripts/ has a generated sibling:
 *
 *   public/foo.ts   -> public/foo.js
 *   src/foo.ts      -> src/foo.js
 *   scripts/foo.ts  -> scripts/foo.mjs   (scripts are ES modules)
 *
 * Types are erased with Node's own stripTypeScriptTypes(), which keeps the
 * author's formatting byte-for-byte identical apart from the erased type
 * annotations, so the generated files diff cleanly against the sources.
 *
 * Usage:
 *   node scripts/build-ts.mjs           write artifacts
 *   node scripts/build-ts.mjs --check   fail if artifacts are stale
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIRS = ["public", "src", "scripts"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".tsbuild", "vendor", "data"]);
const SHEBANG = /^#![^\n]*\n/;
const NOCHECK = /^\s*\/\/\s*@ts-nocheck\s*\n/;

const checkOnly = process.argv.includes("--check");

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function targetFor(source) {
  if (source.startsWith(resolve(ROOT, "scripts"))) {
    return source.replace(/\.ts$/, ".mjs");
  }
  return source.replace(/\.ts$/, ".js");
}

function eolOf(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function normalize(text) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

/**
 * Drop the `// @ts-nocheck` marker the sources carry, keeping any hashbang the
 * artifact needs as its first line.
 */
function stripHeader(code) {
  let text = code.replace(/^\uFEFF/, "");
  let shebang = "";
  const hashbang = text.match(SHEBANG);
  if (hashbang) {
    shebang = hashbang[0];
    text = text.slice(shebang.length);
  }
  return shebang + text.replace(NOCHECK, "");
}

const sources = SOURCE_DIRS.flatMap((dir) => walk(join(ROOT, dir), [])).sort();
const stale = [];
const problems = [];
let written = 0;
let unchanged = 0;

for (const source of sources) {
  const target = targetFor(source);
  const relativeSource = relative(ROOT, source).replace(/\\/g, "/");
  const relativeTarget = relative(ROOT, target).replace(/\\/g, "/");
  const input = readFileSync(source, "utf8");

  let code;
  try {
    code = stripTypeScriptTypes(input, { mode: "strip" });
  } catch (error) {
    problems.push(`${relativeSource}: ${String(error.message).split("\n")[0]}`);
    continue;
  }

  code = stripHeader(code);
  if (!code.endsWith("\n")) code += "\n";

  let existing = "";
  try {
    existing = readFileSync(target, "utf8");
  } catch {
    existing = "";
  }

  // Keep the artifact's existing line endings when it already exists.
  const eol = existing ? eolOf(existing) : eolOf(input);
  const output = eol === "\r\n" ? code.replace(/\n/g, "\r\n") : code;

  if (normalize(existing) === normalize(output)) {
    unchanged += 1;
    continue;
  }

  if (checkOnly) {
    stale.push(`${relativeTarget} is stale (regenerate from ${relativeSource})`);
    continue;
  }

  writeFileSync(target, output);
  written += 1;
  console.log(`wrote ${relativeTarget}`);
}

if (problems.length) {
  console.error("\nTypeScript sources could not be stripped:");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

if (checkOnly) {
  if (stale.length) {
    console.error("Generated JavaScript is out of date. Run `npm run build:ts`.");
    for (const entry of stale) console.error(`  ${entry}`);
    process.exit(1);
  }
  console.log(`build:ts check passed (${unchanged} artifacts match their .ts sources)`);
} else {
  console.log(`build:ts complete (${written} written, ${unchanged} unchanged)`);
}
