#!/usr/bin/env node

import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const projectRoot = process.cwd();
const packageJsonPath = path.join(projectRoot, "package.json");

const args = new Set(process.argv.slice(2));
const strictMode = args.has("--strict");
const jsonMode = args.has("--json");

const SCAN_EXTENSIONS = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".cts",
  ".mts",
  ".tsx",
]);

const SCAN_ROOTS = [
  "src",
  "assets",
  "scripts",
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "vite-env.d.ts",
  ".githooks",
];

const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".next",
  ".cache",
  "tmp",
  "temp",
]);

const BUILTIN_MODULES = new Set([
  "node",
  "fs",
  "path",
  "url",
  "os",
  "util",
  "module",
  "stream",
  "events",
  "crypto",
  "http",
  "https",
  "zlib",
  "buffer",
  "process",
  "child_process",
  "worker_threads",
  "timers",
  "assert",
  "readline",
  "net",
  "tls",
  "dns",
  "tty",
  "vm",
  "perf_hooks",
  "querystring",
  "string_decoder",
  "punycode",
  "dgram",
  "inspector",
  "cluster",
  "v8",
  "diagnostics_channel",
  "async_hooks",
  "constants",
  "domain",
  "repl",
]);

const IMPORT_PATTERNS = [
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

const COMMAND_SPLIT_PATTERN = /\s*(?:&&|\|\||\||;|\n)\s*/g;
const COMMAND_HEAD_PATTERN = /^([A-Za-z0-9_@./:-]+)/;

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function exists(filePath) {
  try {
    statSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function walkFiles(startPath, out) {
  if (!exists(startPath)) return;
  const st = statSync(startPath);
  if (st.isFile()) {
    const ext = path.extname(startPath);
    if (SCAN_EXTENSIONS.has(ext) || path.basename(startPath).startsWith(".")) {
      out.push(startPath);
    }
    return;
  }
  if (!st.isDirectory()) return;

  const entries = readdirSync(startPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORE_DIRS.has(entry.name)) continue;
    const child = path.join(startPath, entry.name);
    walkFiles(child, out);
  }
}

function getPackageRoot(specifier) {
  if (
    specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("@/")
    || specifier.startsWith("~/")
    || specifier.startsWith("#")
  ) {
    return null;
  }
  if (specifier.startsWith("node:")) {
    return null;
  }

  const first = specifier.split("/")[0];
  if (BUILTIN_MODULES.has(first)) return null;

  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    if (parts.length < 2) return specifier;
    return `${parts[0]}/${parts[1]}`;
  }
  return first;
}

function collectImportsFromText(text, intoSet) {
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      const root = getPackageRoot(raw);
      if (root) intoSet.add(root);
    }
  }
}

function collectScriptCommandHeads(pkg) {
  const heads = new Set();
  const scripts = pkg.scripts ?? {};
  for (const command of Object.values(scripts)) {
    if (typeof command !== "string") continue;
    const segments = command.split(COMMAND_SPLIT_PATTERN).map((s) => s.trim()).filter(Boolean);
    for (const segment of segments) {
      const match = segment.match(COMMAND_HEAD_PATTERN);
      if (match?.[1]) heads.add(match[1]);
    }
  }
  return heads;
}

function resolveDependencyBins(dependencyName) {
  try {
    const depPackagePath = require.resolve(`${dependencyName}/package.json`, { paths: [projectRoot] });
    const depPkg = readJson(depPackagePath);
    const bins = new Set();
    bins.add(dependencyName);
    bins.add(dependencyName.startsWith("@") ? dependencyName.split("/")[1] : dependencyName);
    if (typeof depPkg.bin === "string") {
      bins.add(dependencyName.startsWith("@") ? dependencyName.split("/")[1] : dependencyName);
    } else if (depPkg.bin && typeof depPkg.bin === "object") {
      for (const binName of Object.keys(depPkg.bin)) bins.add(binName);
    }
    return bins;
  } catch {
    return new Set();
  }
}

function markUsedByCommands(commandHeads, dependencies) {
  const used = new Set();
  const binCache = new Map();

  for (const depName of dependencies) {
    if (!binCache.has(depName)) {
      binCache.set(depName, resolveDependencyBins(depName));
    }
    const bins = binCache.get(depName);
    for (const head of commandHeads) {
      if (bins.has(head)) {
        used.add(depName);
        break;
      }
    }
  }

  return used;
}

function collectTsTypesFromTsconfig() {
  const tsconfigPath = path.join(projectRoot, "tsconfig.json");
  if (!exists(tsconfigPath)) return new Set();
  try {
    const tsconfig = readJson(tsconfigPath);
    const types = tsconfig?.compilerOptions?.types;
    if (!Array.isArray(types)) return new Set();
    return new Set(types.filter((v) => typeof v === "string"));
  } catch {
    return new Set();
  }
}

function main() {
  const pkg = readJson(packageJsonPath);
  const dependencies = Object.keys(pkg.dependencies ?? {});
  const devDependencies = Object.keys(pkg.devDependencies ?? {});
  const allDependencies = [...new Set([...dependencies, ...devDependencies])];

  const files = [];
  for (const rel of SCAN_ROOTS) {
    const abs = path.join(projectRoot, rel);
    walkFiles(abs, files);
  }

  const importedPackageRoots = new Set();
  for (const filePath of files) {
    try {
      const text = readFileSync(filePath, "utf8");
      collectImportsFromText(text, importedPackageRoots);
    } catch {
      // ignore unreadable files
    }
  }

  const commandHeads = collectScriptCommandHeads(pkg);
  const usedByCommands = markUsedByCommands(commandHeads, allDependencies);

  const tsTypes = collectTsTypesFromTsconfig();
  const usedByTypes = new Set();
  const nodeBuiltinsImported = files.some((filePath) => {
    try {
      const text = readFileSync(filePath, "utf8");
      return /\bfrom\s+["']node:|require\(\s*["']node:/.test(text);
    } catch {
      return false;
    }
  });

  for (const dep of allDependencies) {
    if (!dep.startsWith("@types/")) continue;
    const base = dep.slice("@types/".length);
    const correspondingRuntime = base === "node" ? "node" : base;
    if (correspondingRuntime === "node" && nodeBuiltinsImported) {
      usedByTypes.add(dep);
      continue;
    }
    if (tsTypes.has(correspondingRuntime)) {
      usedByTypes.add(dep);
      continue;
    }
    if (importedPackageRoots.has(correspondingRuntime)) {
      usedByTypes.add(dep);
      continue;
    }
    if (dependencies.includes(correspondingRuntime) || devDependencies.includes(correspondingRuntime)) {
      usedByTypes.add(dep);
    }
  }

  // If package.json has lint-staged config, lint-staged is considered in-use.
  const packageConfigUsed = new Set();
  if (pkg["lint-staged"]) {
    packageConfigUsed.add("lint-staged");
  }

  const used = new Set([
    ...importedPackageRoots,
    ...usedByCommands,
    ...usedByTypes,
    ...packageConfigUsed,
  ]);

  const usedDeps = dependencies.filter((dep) => used.has(dep)).sort();
  const maybeUnusedDeps = dependencies.filter((dep) => !used.has(dep)).sort();
  const usedDevDeps = devDependencies.filter((dep) => used.has(dep)).sort();
  const maybeUnusedDevDeps = devDependencies.filter((dep) => !used.has(dep)).sort();

  const result = {
    scannedFiles: files.length,
    importedPackageRoots: [...importedPackageRoots].sort(),
    usedByCommands: [...usedByCommands].sort(),
    usedByTypes: [...usedByTypes].sort(),
    maybeUnused: {
      dependencies: maybeUnusedDeps,
      devDependencies: maybeUnusedDevDeps,
    },
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Dependency audit scanned ${files.length} files.`);
    console.log("");
    console.log("Potentially unused `dependencies`:");
    if (maybeUnusedDeps.length === 0) console.log("  (none)");
    for (const dep of maybeUnusedDeps) console.log(`  - ${dep}`);
    console.log("");
    console.log("Potentially unused `devDependencies`:");
    if (maybeUnusedDevDeps.length === 0) console.log("  (none)");
    for (const dep of maybeUnusedDevDeps) console.log(`  - ${dep}`);
    console.log("");
    console.log("Used via import/command/type references:");
    const usedAll = [...new Set([...usedDeps, ...usedDevDeps])].sort();
    for (const dep of usedAll) console.log(`  - ${dep}`);
    console.log("");
    console.log("Note: this is a report-only audit. It does not uninstall anything.");
  }

  if (strictMode && (maybeUnusedDeps.length > 0 || maybeUnusedDevDeps.length > 0)) {
    process.exit(1);
  }
}

main();
