#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const projectRoot = process.cwd();
const lockPath = path.join(projectRoot, "package-lock.json");
const packageJsonPath = path.join(projectRoot, "package.json");
const outDir = path.join(projectRoot, "reports", "deps");

const SOURCE_SCAN_ROOTS = ["src", "assets"];
const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"]);

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");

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

function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

function parsePkgNameFromLockPath(lockPkgPath) {
  if (!lockPkgPath) return "(root)";
  const segments = lockPkgPath.split("/");
  let i = segments.length - 1;
  if (segments[i]?.startsWith("@") && i + 1 < segments.length) {
    return `${segments[i]}/${segments[i + 1] ?? ""}`.replace(/\/$/, "");
  }
  return segments[i];
}

function parentPackagePath(lockPkgPath) {
  if (!lockPkgPath) return null;
  const segments = lockPkgPath.split("/");
  let marker = -1;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (segments[i] === "node_modules") {
      marker = i;
      break;
    }
  }
  if (marker < 0) return null;
  const parent = segments.slice(0, marker).join("/");
  return parent;
}

function resolveDependencyPath(fromPath, depName, packagePathSet) {
  let cursor = fromPath;
  while (cursor !== null) {
    const candidate = cursor
      ? `${cursor}/node_modules/${depName}`
      : `node_modules/${depName}`;
    if (packagePathSet.has(candidate)) return candidate;
    cursor = parentPackagePath(cursor);
  }
  return null;
}

function escapeDot(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildLockGraph(lockJson) {
  const packageEntries = Object.entries(lockJson.packages ?? {});
  const packagePathSet = new Set(packageEntries.map(([pkgPath]) => pkgPath));
  const nodes = new Map();
  const edges = [];

  for (const [pkgPath, meta] of packageEntries) {
    const nodeId = pkgPath || "(root)";
    const name = pkgPath ? parsePkgNameFromLockPath(pkgPath) : (lockJson.name || "(root)");
    const version = meta?.version ?? "0.0.0";
    nodes.set(nodeId, {
      id: nodeId,
      lockPath: pkgPath,
      name,
      version,
      dev: meta?.dev === true,
      optional: meta?.optional === true,
    });
  }

  for (const [pkgPath, meta] of packageEntries) {
    const fromId = pkgPath || "(root)";
    const deps = meta?.dependencies ?? {};
    for (const depName of Object.keys(deps)) {
      const resolved = resolveDependencyPath(pkgPath, depName, packagePathSet);
      if (!resolved) continue;
      edges.push([fromId, resolved]);
    }
  }

  return { nodes, edges };
}

function writeDotGraph(filePath, graphName, nodes, edges, nodeLabelFn) {
  const lines = [];
  lines.push(`digraph ${graphName} {`);
  lines.push('  graph [rankdir=LR, bgcolor="black"];');
  lines.push('  node [shape=box, style="rounded,filled", fillcolor="#111827", color="#60a5fa", fontcolor="#e5e7eb", fontname="Menlo"];');
  lines.push('  edge [color="#6b7280"];');

  for (const node of nodes.values()) {
    const label = nodeLabelFn(node);
    const attrs = [];
    attrs.push(`label="${escapeDot(label)}"`);
    if (node.dev) attrs.push('color="#9ca3af"');
    if (node.optional) attrs.push('fillcolor="#0f172a"');
    lines.push(`  "${escapeDot(node.id)}" [${attrs.join(", ")}];`);
  }

  for (const [from, to] of edges) {
    lines.push(`  "${escapeDot(from)}" -> "${escapeDot(to)}";`);
  }

  lines.push("}");
  lines.push("");
  writeFileSync(filePath, lines.join("\n"), "utf8");
}

function buildCollapsedGraph(lockGraph) {
  const nodes = new Map();
  const edgesSet = new Set();

  for (const [, node] of lockGraph.nodes) {
    if (!nodes.has(node.name)) {
      nodes.set(node.name, {
        id: node.name,
        name: node.name,
        version: node.version,
        dev: false,
        optional: false,
      });
    }
    const agg = nodes.get(node.name);
    agg.dev = agg.dev || node.dev;
    agg.optional = agg.optional || node.optional;
  }

  for (const [fromId, toId] of lockGraph.edges) {
    const fromName = lockGraph.nodes.get(fromId)?.name;
    const toName = lockGraph.nodes.get(toId)?.name;
    if (!fromName || !toName) continue;
    if (fromName === toName) continue;
    edgesSet.add(`${fromName}\u0000${toName}`);
  }

  const edges = [...edgesSet].map((pair) => {
    const [from, to] = pair.split("\u0000");
    return [from, to];
  });
  return { nodes, edges };
}

function walkFiles(startPath, out) {
  if (!exists(startPath)) return;
  const st = statSync(startPath);
  if (st.isFile()) {
    if (SOURCE_EXTENSIONS.has(path.extname(startPath))) out.push(startPath);
    return;
  }
  if (!st.isDirectory()) return;
  const entries = readdirSync(startPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    walkFiles(path.join(startPath, entry.name), out);
  }
}

function packageRoot(specifier) {
  if (
    specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("@/")
    || specifier.startsWith("node:")
  ) return null;
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0];
}

function collectRuntimeImportRoots() {
  const files = [];
  for (const rel of SOURCE_SCAN_ROOTS) {
    walkFiles(path.join(projectRoot, rel), files);
  }

  const roots = new Set();
  const importRegex = /^\s*import\s+(?:type\s+)?(?:[\w*\s{},]*?\s+from\s+)?['"]([^'"]+)['"];?/gm;
  const dynImportRegex = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  const requireRegex = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

  for (const filePath of files) {
    const text = readFileSync(filePath, "utf8");
    for (const m of text.matchAll(importRegex)) {
      const root = packageRoot(m[1]);
      if (root) roots.add(root);
    }
    for (const m of text.matchAll(dynImportRegex)) {
      const root = packageRoot(m[1]);
      if (root) roots.add(root);
    }
    for (const m of text.matchAll(requireRegex)) {
      const root = packageRoot(m[1]);
      if (root) roots.add(root);
    }
  }

  return roots;
}

function buildRuntimeReachableGraph(lockGraph, runtimeRoots) {
  const rootNodeId = "(root)";
  const seedPaths = [];
  for (const root of runtimeRoots) {
    const candidate = `node_modules/${root}`;
    if (lockGraph.nodes.has(candidate)) seedPaths.push(candidate);
  }

  const adjacency = new Map();
  for (const [from, to] of lockGraph.edges) {
    if (!adjacency.has(from)) adjacency.set(from, []);
    adjacency.get(from).push(to);
  }

  const reachable = new Set([rootNodeId, ...seedPaths]);
  const queue = [...seedPaths];
  while (queue.length > 0) {
    const current = queue.shift();
    const next = adjacency.get(current) ?? [];
    for (const to of next) {
      if (reachable.has(to)) continue;
      reachable.add(to);
      queue.push(to);
    }
  }

  const nodes = new Map();
  for (const nodeId of reachable) {
    const node = lockGraph.nodes.get(nodeId);
    if (node) nodes.set(nodeId, node);
  }

  const edges = lockGraph.edges.filter(([from, to]) => reachable.has(from) && reachable.has(to));
  return { nodes, edges, seedPaths };
}

function main() {
  const lockJson = readJson(lockPath);
  const pkg = readJson(packageJsonPath);
  const lockGraph = buildLockGraph(lockJson);
  const collapsed = buildCollapsedGraph(lockGraph);
  const runtimeRoots = collectRuntimeImportRoots();
  const runtimeGraph = buildRuntimeReachableGraph(lockGraph, runtimeRoots);
  const runtimeCollapsed = buildCollapsedGraph(runtimeGraph);

  ensureDir(outDir);

  const fullDot = path.join(outDir, "npm-lock-full.dot");
  const collapsedDot = path.join(outDir, "npm-lock-collapsed.dot");
  const runtimeDot = path.join(outDir, "runtime-reachable.dot");
  const runtimeCollapsedDot = path.join(outDir, "runtime-reachable-collapsed.dot");
  const summaryJson = path.join(outDir, "summary.json");

  writeDotGraph(
    fullDot,
    "NpmLockFull",
    lockGraph.nodes,
    lockGraph.edges,
    (node) => `${node.name}@${node.version}\n${node.id}`
  );
  writeDotGraph(
    collapsedDot,
    "NpmLockCollapsed",
    collapsed.nodes,
    collapsed.edges,
    (node) => node.name
  );
  writeDotGraph(
    runtimeDot,
    "RuntimeReachable",
    runtimeGraph.nodes,
    runtimeGraph.edges,
    (node) => `${node.name}@${node.version}\n${node.id}`
  );
  writeDotGraph(
    runtimeCollapsedDot,
    "RuntimeReachableCollapsed",
    runtimeCollapsed.nodes,
    runtimeCollapsed.edges,
    (node) => node.name
  );

  const summary = {
    project: pkg.name ?? "(unknown)",
    generatedAt: new Date().toISOString(),
    outputs: {
      fullDot: path.relative(projectRoot, fullDot),
      collapsedDot: path.relative(projectRoot, collapsedDot),
      runtimeDot: path.relative(projectRoot, runtimeDot),
      runtimeCollapsedDot: path.relative(projectRoot, runtimeCollapsedDot),
    },
    counts: {
      lock: {
        nodes: lockGraph.nodes.size,
        edges: lockGraph.edges.length,
      },
      collapsed: {
        nodes: collapsed.nodes.size,
        edges: collapsed.edges.length,
      },
      runtimeReachable: {
        nodes: runtimeGraph.nodes.size,
        edges: runtimeGraph.edges.length,
      },
      runtimeReachableCollapsed: {
        nodes: runtimeCollapsed.nodes.size,
        edges: runtimeCollapsed.edges.length,
      },
    },
    runtimeImportRoots: [...runtimeRoots].sort(),
    runtimeSeedsInLock: runtimeGraph.seedPaths,
  };

  writeFileSync(summaryJson, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log("Dependency graph export complete.");
  console.log(`- Full lock graph: ${path.relative(projectRoot, fullDot)}`);
  console.log(`- Collapsed lock graph: ${path.relative(projectRoot, collapsedDot)}`);
  console.log(`- Runtime reachable graph: ${path.relative(projectRoot, runtimeDot)}`);
  console.log(`- Runtime reachable collapsed: ${path.relative(projectRoot, runtimeCollapsedDot)}`);
  console.log(`- Summary: ${path.relative(projectRoot, summaryJson)}`);
}

main();
