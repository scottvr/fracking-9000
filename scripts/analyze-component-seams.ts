import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const DEFAULT_INPUTS = [path.join(repoRoot, 'src/components/FractalExplorer.tsx')];
const DEFAULT_OUTPUT_BASE = 'docs/refactors/component-seam-map.latest';
const DEFAULT_WINDOW_SIZE = 120;
const DEFAULT_WINDOW_STEP = 60;
const DEFAULT_TOP_N = 20;

const PREFIX_VERBS = new Set([
  'get',
  'set',
  'handle',
  'on',
  'use',
  'is',
  'has',
  'can',
  'should',
  'resolve',
  'create',
  'build',
  'read',
  'write',
  'update',
  'apply',
  'compute',
  'collect',
  'load',
  'save',
  'reset',
  'toggle',
  'select',
  'ensure',
  'sync',
  'find',
  'format',
  'parse',
  'clone',
  'merge',
  'download',
  'import',
  'export',
  'make',
  'render',
  'derive',
  'track',
  'mark',
  'reconcile',
  'normalize',
  'sanitize',
  'subscribe',
  'subscribeTo',
]);

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'any',
  'as',
  'at',
  'by',
  'case',
  'const',
  'default',
  'else',
  'false',
  'for',
  'from',
  'if',
  'in',
  'let',
  'null',
  'of',
  'or',
  'return',
  'switch',
  'test',
  'the',
  'this',
  'true',
  'type',
  'undefined',
  'var',
  'with',
  'await',
  'async',
  'break',
  'catch',
  'class',
  'delete',
  'do',
  'export',
  'extends',
  'finally',
  'function',
  'import',
  'new',
  'private',
  'protected',
  'public',
  'readonly',
  'super',
  'try',
  'typeof',
  'void',
  'yield',
  'children',
  'className',
  'component',
  'div',
  'button',
  'span',
  'fragment',
  'number',
  'string',
  'boolean',
  'unknown',
  'html',
  'jsx',
  'node',
  'nodes',
  'props',
  'state',
  'data',
  'value',
  'values',
  'item',
  'items',
  'array',
  'record',
  'object',
  'ref',
  'refs',
  'current',
  'next',
  'prev',
  'previous',
  'result',
  'results',
  'set',
  'get',
  'use',
  'handle',
  'on',
  'is',
  'has',
  'can',
  'should',
]);

const GENERIC_TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]*/g;
const BRANCH_TOKEN_RE = /\b(if|else if|else|switch|case|catch|for|while|try)\b|&&|\|\||\?/g;

type CountMap = Map<string, number>;

interface TokenOccurrence {
  raw: string;
  line: number;
  file: string;
  kind: 'identifier' | 'derived';
  sourceIdentifier?: string;
}

interface WindowHotspot {
  startLine: number;
  endLine: number;
  tokenCount: number;
  uniqueConceptCount: number;
  branchTokens: number;
  topStems: CountRow[];
  topPhrases: CountRow[];
}

interface FunctionHotspot {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  tokenCount: number;
  uniqueConceptCount: number;
  branchTokens: number;
  topStems: CountRow[];
  topPhrases: CountRow[];
  isTopLevelWrapper: boolean;
}

interface FunctionAnalysis {
  hotspots: FunctionHotspot[];
  phraseFunctions: Map<string, Set<string>>;
}

interface CountRow {
  key: string;
  count: number;
}

interface PhraseStats {
  count: number;
  files: Set<string>;
  functions: Set<string>;
  windows: Set<string>;
  examples: string[];
}

interface FamilyStats {
  count: number;
  roots: Map<string, number>;
  examples: string[];
}

interface FileSummary {
  file: string;
  lines: number;
  identifiers: number;
  rawTokens: number;
  uniqueIdentifiers: number;
  topIdentifiers: CountRow[];
}

interface AnalysisReport {
  generatedAt: string;
  inputs: string[];
  files: FileSummary[];
  shellWrapperMinLines: number;
  totals: {
    lines: number;
    identifiers: number;
    rawTokens: number;
    uniqueIdentifiers: number;
  };
  shellWrappers: FunctionHotspot[];
  topStems: CountRow[];
  topPhrases: CountRow[];
  topFamilies: Array<{
    prefix: string;
    count: number;
    topRoots: CountRow[];
    examples: string[];
  }>;
  windowHotspots: WindowHotspot[];
  functionHotspots: FunctionHotspot[];
  candidateSeams: Array<{
    phrase: string;
    count: number;
    files: number;
    functions: number;
    windows: number;
    score: number;
    examples: string[];
  }>;
  notes: string[];
}

const getFlagValues = (name: string): string[] => {
  const values: string[] = [];
  for (let i = 0; i < process.argv.length; i += 1) {
    if (process.argv[i] !== name) continue;
    const next = process.argv[i + 1];
    if (next && !next.startsWith('-')) values.push(next);
  }
  return values;
};

const getFlagValue = (name: string): string | null => {
  const values = getFlagValues(name);
  return values[0] ?? null;
};

const hasFlag = (name: string): boolean => process.argv.includes(name);

const toRelativePath = (absolutePath: string): string => path.relative(repoRoot, absolutePath);

const normalizeLineEndings = (text: string): string => text.replace(/\r\n/g, '\n');

const buildLineStarts = (text: string): number[] => {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
};

const getLineNumber = (lineStarts: number[], index: number): number => {
  let low = 0;
  let high = lineStarts.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const start = lineStarts[mid];
    const nextStart = mid + 1 < lineStarts.length ? lineStarts[mid + 1] : Number.POSITIVE_INFINITY;
    if (index >= start && index < nextStart) return mid + 1;
    if (index < start) {
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return lineStarts.length;
};

const splitIdentifier = (identifier: string): string[] => identifier
  .replace(/[_\-]+/g, ' ')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .split(/\s+/)
  .map((part) => part.trim())
  .filter(Boolean)
  .map((part) => part.toLowerCase());

const stripLeadingVerb = (parts: string[]): string[] => {
  if (parts.length < 2) return parts;
  if (!PREFIX_VERBS.has(parts[0])) return parts;
  return parts.slice(1);
};

const isMeaningfulToken = (token: string): boolean => (
  token.length > 1 || ['x', 'y', 'z', 'id', 'ui', 'css'].includes(token)
);

const normalizeParts = (parts: string[]): string[] => parts
  .filter((part) => isMeaningfulToken(part))
  .filter((part) => !STOPWORDS.has(part));

const buildPhraseKeys = (parts: string[], maxLength = 4): string[] => {
  const normalized = normalizeParts(stripLeadingVerb(parts));
  if (normalized.length < 2) return [];

  const phrases: string[] = [];

  for (let start = 0; start < normalized.length; start += 1) {
    for (let size = 2; size <= maxLength; size += 1) {
      const end = start + size;
      if (end > normalized.length) continue;
      phrases.push(normalized.slice(start, end).join(' '));
    }
  }

  phrases.push(normalized.join(' '));
  return phrases;
};

const addCount = (map: CountMap, key: string, delta = 1) => {
  map.set(key, (map.get(key) ?? 0) + delta);
};

const countToRows = (map: CountMap, topN: number): CountRow[] => [...map.entries()]
  .sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  })
  .slice(0, topN)
  .map(([key, count]) => ({ key, count }));

const getFunctionName = (node: ts.Node): { name: string; kind: string } => {
  if (ts.isFunctionDeclaration(node) && node.name) {
    return { name: node.name.text, kind: 'function' };
  }
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isPropertyDeclaration(node)) {
    const name = node.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
      return { name: name.text, kind: 'method' };
    }
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return { name: node.name.text, kind: 'const' };
  }
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent)) {
    const parentName = node.parent.name;
    if (ts.isIdentifier(parentName)) {
      return { name: parentName.text, kind: 'arrow' };
    }
  }
  if (ts.isArrowFunction(node)) return { name: '<arrow>', kind: 'arrow' };
  if (ts.isFunctionExpression(node)) return { name: '<function expression>', kind: 'function-expression' };
  return { name: '<anonymous>', kind: 'unknown' };
};

const collectFunctionLikeNodes = (sourceFile: ts.SourceFile): ts.Node[] => {
  const nodes: ts.Node[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isFunctionDeclaration(node)
      || ts.isFunctionExpression(node)
      || ts.isArrowFunction(node)
      || ts.isMethodDeclaration(node)
      || ts.isConstructorDeclaration(node)
    ) {
      nodes.push(node);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return nodes;
};

const isTopLevelFunctionLikeNode = (node: ts.Node): boolean => {
  let current: ts.Node | undefined = node;
  while (current && current.parent && !ts.isSourceFile(current.parent)) {
    current = current.parent;
  }
  return Boolean(current?.parent && ts.isSourceFile(current.parent));
};

const getNodeLineSpan = (sourceFile: ts.SourceFile, node: ts.Node): number => {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return Math.max(1, end.line - start.line + 1);
};

const listFilesRecursive = async (entryPath: string): Promise<string[]> => {
  const entryStat = await stat(entryPath);
  if (entryStat.isFile()) return [entryPath];

  const entries = await readdir(entryPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const child = path.join(entryPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFilesRecursive(child));
      continue;
    }
    if (entry.isFile()) files.push(child);
  }

  return files;
};

const shouldScanFile = (absolutePath: string): boolean => /\.(ts|tsx)$/.test(absolutePath);

const readSourceFiles = async (inputs: string[]): Promise<string[]> => {
  const files = new Set<string>();

  for (const input of inputs) {
    const absoluteInput = path.isAbsolute(input) ? input : path.join(repoRoot, input);
    const inputStat = await stat(absoluteInput);
    if (inputStat.isFile()) {
      if (shouldScanFile(absoluteInput)) files.add(absoluteInput);
      continue;
    }

    const descendants = await listFilesRecursive(absoluteInput);
    descendants.filter(shouldScanFile).forEach((file) => files.add(file));
  }

  return [...files].sort((a, b) => a.localeCompare(b));
};

const tokenizeSource = (sourceText: string, file: string) => {
  const lineStarts = buildLineStarts(sourceText);
  const occurrences: TokenOccurrence[] = [];
  const rawCounts: CountMap = new Map();
  const stemCounts: CountMap = new Map();
  const phraseStats = new Map<string, PhraseStats>();
  const familyStats = new Map<string, FamilyStats>();
  const lineTokens = new Map<number, string[]>();
  const identifierCounts = new Map<string, number>();

  for (const match of sourceText.matchAll(GENERIC_TOKEN_RE)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const line = getLineNumber(lineStarts, index);
    const parts = splitIdentifier(raw);
    const meaningfulParts = normalizeParts(stripLeadingVerb(parts));
    const phraseKeys = buildPhraseKeys(parts);
    const isIdentifierLike = parts.length > 1 || /[A-Z_]/.test(raw) || /[a-z][A-Z]/.test(raw);

    if (isIdentifierLike) {
      identifierCounts.set(raw, (identifierCounts.get(raw) ?? 0) + 1);
    }

    if (isIdentifierLike) {
      addCount(rawCounts, raw);
      occurrences.push({ raw, line, file, kind: 'identifier' });
      const bucket = lineTokens.get(line) ?? [];
      bucket.push(raw);
      lineTokens.set(line, bucket);
    }

    if (meaningfulParts.length > 0) {
      for (const part of meaningfulParts) addCount(stemCounts, part);
      for (const phrase of phraseKeys) {
        const stats = phraseStats.get(phrase) ?? {
          count: 0,
          files: new Set<string>(),
          functions: new Set<string>(),
          windows: new Set<string>(),
          examples: [],
        };
        stats.count += 1;
        stats.files.add(file);
        if (stats.examples.length < 4 && !stats.examples.includes(raw)) stats.examples.push(raw);
        phraseStats.set(phrase, stats);
      }
    }

    if (parts.length > 1 && PREFIX_VERBS.has(parts[0])) {
      const family = `${parts[0]}*`;
      const root = normalizeParts(parts.slice(1)).join(' ');
      if (root.length > 0) {
        const stats = familyStats.get(family) ?? {
          count: 0,
          roots: new Map<string, number>(),
          examples: [],
        };
        stats.count += 1;
        stats.roots.set(root, (stats.roots.get(root) ?? 0) + 1);
        if (stats.examples.length < 5 && !stats.examples.includes(raw)) stats.examples.push(raw);
        familyStats.set(family, stats);
      }
    }
  }

  return {
    occurrences,
    rawCounts,
    stemCounts,
    phraseStats,
    familyStats,
    lineTokens,
    identifierCounts,
    lineStarts,
    lineCount: lineStarts.length,
  };
};

const addPhraseWindow = (
  phraseStats: Map<string, PhraseStats>,
  phrase: string,
  file: string,
  functionName: string | null,
  windowKey: string | null,
  rawExample: string,
) => {
  const stats = phraseStats.get(phrase);
  if (!stats) return;
  stats.files.add(file);
  if (functionName) stats.functions.add(functionName);
  if (windowKey) stats.windows.add(windowKey);
  if (stats.examples.length < 4 && !stats.examples.includes(rawExample)) stats.examples.push(rawExample);
};

const analyzeFunctionHotspots = (
  sourceFile: ts.SourceFile,
  sourceText: string,
  file: string,
): FunctionAnalysis => {
  const functionNodes = collectFunctionLikeNodes(sourceFile);
  const topLevelNodes = functionNodes.filter(isTopLevelFunctionLikeNode);
  const topLevelWrapperNode = topLevelNodes.reduce<ts.Node | null>((winner, candidate) => {
    if (!winner) return candidate;
    return getNodeLineSpan(sourceFile, candidate) > getNodeLineSpan(sourceFile, winner)
      ? candidate
      : winner;
  }, null);
  const hotspots: FunctionHotspot[] = [];
  const phraseFunctions = new Map<string, Set<string>>();

  for (const node of functionNodes) {
    const body = node.getText(sourceFile);
    const { name, kind } = getFunctionName(node);
    const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
    const bodyTokens = [...body.matchAll(GENERIC_TOKEN_RE)].map((match) => match[0]);
    const stemCounts: CountMap = new Map();
    const phraseCounts: CountMap = new Map();
    const uniquePhrases = new Set<string>();
    let branchTokens = 0;

    for (const match of body.matchAll(GENERIC_TOKEN_RE)) {
      const raw = match[0];
      const parts = splitIdentifier(raw);
      const meaningfulParts = normalizeParts(stripLeadingVerb(parts));
      for (const part of meaningfulParts) addCount(stemCounts, part);
      for (const phrase of buildPhraseKeys(parts)) {
        addCount(phraseCounts, phrase);
        uniquePhrases.add(phrase);
      }
    }

    for (const match of body.matchAll(BRANCH_TOKEN_RE)) {
      if (match[0].trim().length > 0) branchTokens += 1;
    }

    hotspots.push({
      name: `${name}@${start.line + 1}`,
      kind,
      startLine: start.line + 1,
      endLine: end.line + 1,
      lineCount: Math.max(1, end.line - start.line + 1),
      tokenCount: bodyTokens.length,
      uniqueConceptCount: stemCounts.size,
      branchTokens,
      topStems: countToRows(stemCounts, 8),
      topPhrases: countToRows(phraseCounts, 8),
      isTopLevelWrapper: node === topLevelWrapperNode,
    });

    for (const phrase of uniquePhrases) {
      const functions = phraseFunctions.get(phrase) ?? new Set<string>();
      functions.add(`${name}@${start.line + 1}`);
      phraseFunctions.set(phrase, functions);
    }
  }

  return {
    hotspots: hotspots
      .sort((a, b) => {
        if (b.lineCount !== a.lineCount) return b.lineCount - a.lineCount;
        if (b.tokenCount !== a.tokenCount) return b.tokenCount - a.tokenCount;
        return a.name.localeCompare(b.name);
      }),
    phraseFunctions,
  };
};

const analyzeWindowHotspots = (
  sourceText: string,
  file: string,
  lineTokens: Map<number, string[]>,
  phraseStats: Map<string, PhraseStats>,
  windowSize: number,
  windowStep: number,
): WindowHotspot[] => {
  const sourceLines = sourceText.split('\n');
  const lineCount = sourceLines.length;
  const windows: WindowHotspot[] = [];

  for (let startLine = 1; startLine <= lineCount; startLine += windowStep) {
    const endLine = Math.min(lineCount, startLine + windowSize - 1);
    const stemCounts: CountMap = new Map();
    const phraseCounts: CountMap = new Map();
    let tokenCount = 0;
    let branchTokens = 0;
    const windowKey = `${path.basename(file)}:${startLine}-${endLine}`;

    for (let line = startLine; line <= endLine; line += 1) {
      const tokens = lineTokens.get(line) ?? [];
      tokenCount += tokens.length;
      branchTokens += (sourceLines[line - 1]?.match(BRANCH_TOKEN_RE) ?? []).length;

      for (const token of tokens) {
        const parts = splitIdentifier(token);
        const meaningfulParts = normalizeParts(stripLeadingVerb(parts));
        for (const part of meaningfulParts) addCount(stemCounts, part);
        for (const phrase of buildPhraseKeys(parts)) {
          addCount(phraseCounts, phrase);
          addPhraseWindow(phraseStats, phrase, file, null, windowKey, token);
        }
      }
    }

    windows.push({
      startLine,
      endLine,
      tokenCount,
      uniqueConceptCount: stemCounts.size,
      branchTokens,
      topStems: countToRows(stemCounts, 6),
      topPhrases: countToRows(phraseCounts, 6),
    });
  }

  return windows
    .filter((window) => window.tokenCount > 0)
    .sort((a, b) => {
      const aScore = (a.tokenCount * 1.5) + (a.uniqueConceptCount * 2) + (a.branchTokens * 3);
      const bScore = (b.tokenCount * 1.5) + (b.uniqueConceptCount * 2) + (b.branchTokens * 3);
      if (bScore !== aScore) return bScore - aScore;
      if (b.tokenCount !== a.tokenCount) return b.tokenCount - a.tokenCount;
      return a.startLine - b.startLine;
    });
};

const summarizeFile = (file: string, sourceText: string, rawCounts: CountMap, identifierCounts: CountMap): FileSummary => ({
  file: toRelativePath(file),
  lines: sourceText.split('\n').length,
  identifiers: [...identifierCounts.values()].reduce((sum, count) => sum + count, 0),
  rawTokens: [...rawCounts.values()].reduce((sum, count) => sum + count, 0),
  uniqueIdentifiers: identifierCounts.size,
  topIdentifiers: countToRows(identifierCounts, 12),
});

const analyzeFile = (absolutePath: string, windowSize: number, windowStep: number) => {
  const sourceText = normalizeLineEndings(ts.sys.readFile(absolutePath) ?? '');
  const sourceFile = ts.createSourceFile(absolutePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const tokenAnalysis = tokenizeSource(sourceText, absolutePath);
  const functionAnalysis = analyzeFunctionHotspots(sourceFile, sourceText, absolutePath);
  const windowHotspots = analyzeWindowHotspots(
    sourceText,
    absolutePath,
    tokenAnalysis.lineTokens,
    tokenAnalysis.phraseStats,
    windowSize,
    windowStep,
  );

  return {
    file: absolutePath,
    sourceText,
    tokenAnalysis,
    functionHotspots: functionAnalysis.hotspots,
    phraseFunctions: functionAnalysis.phraseFunctions,
    windowHotspots,
    summary: summarizeFile(absolutePath, sourceText, tokenAnalysis.rawCounts, tokenAnalysis.identifierCounts),
  };
};

const buildAnalysisReport = async (
  inputs: string[],
  windowSize: number,
  windowStep: number,
  shellWrapperMinLines: number,
): Promise<AnalysisReport> => {
  const files = await readSourceFiles(inputs);
  const fileAnalyses = files.map((file) => analyzeFile(file, windowSize, windowStep));
  const totalLines = fileAnalyses.reduce((sum, entry) => sum + entry.summary.lines, 0);
  const totalIdentifiers = fileAnalyses.reduce((sum, entry) => sum + entry.summary.identifiers, 0);
  const totalRawTokens = fileAnalyses.reduce((sum, entry) => sum + entry.summary.rawTokens, 0);
  const totalUniqueIdentifiers = new Set(
    fileAnalyses.flatMap((entry) => [...entry.tokenAnalysis.identifierCounts.keys()]),
  ).size;

  const stemCounts: CountMap = new Map();
  const phraseStats = new Map<string, PhraseStats>();
  const familyStats = new Map<string, FamilyStats>();
  const functionHotspots: FunctionHotspot[] = [];
  const windowHotspots: WindowHotspot[] = [];
  const fileSummaries: FileSummary[] = [];

  for (const entry of fileAnalyses) {
    fileSummaries.push(entry.summary);
    for (const [key, count] of entry.tokenAnalysis.stemCounts.entries()) addCount(stemCounts, key, count);

    for (const [phrase, stats] of entry.tokenAnalysis.phraseStats.entries()) {
      const merged = phraseStats.get(phrase) ?? {
        count: 0,
        files: new Set<string>(),
        functions: new Set<string>(),
        windows: new Set<string>(),
        examples: [],
      };
      merged.count += stats.count;
      stats.files.forEach((value) => merged.files.add(value));
      stats.functions.forEach((value) => merged.functions.add(value));
      stats.windows.forEach((value) => merged.windows.add(value));
      for (const example of stats.examples) {
        if (merged.examples.length >= 5) break;
        if (!merged.examples.includes(example)) merged.examples.push(example);
      }
      phraseStats.set(phrase, merged);
    }

    for (const [phrase, functions] of entry.phraseFunctions.entries()) {
      const merged = phraseStats.get(phrase) ?? {
        count: 0,
        files: new Set<string>(),
        functions: new Set<string>(),
        windows: new Set<string>(),
        examples: [],
      };
      functions.forEach((value) => merged.functions.add(value));
      phraseStats.set(phrase, merged);
    }

    for (const [prefix, stats] of entry.tokenAnalysis.familyStats.entries()) {
      const merged = familyStats.get(prefix) ?? {
        count: 0,
        roots: new Map<string, number>(),
        examples: [],
      };
      merged.count += stats.count;
      for (const [root, count] of stats.roots.entries()) {
        merged.roots.set(root, (merged.roots.get(root) ?? 0) + count);
      }
      for (const example of stats.examples) {
        if (merged.examples.length >= 5) break;
        if (!merged.examples.includes(example)) merged.examples.push(example);
      }
      familyStats.set(prefix, merged);
    }

    functionHotspots.push(...entry.functionHotspots.map((hotspot) => ({
      ...hotspot,
      name: `${path.basename(entry.file)}:${hotspot.name}`,
    })));
    windowHotspots.push(...entry.windowHotspots.map((hotspot) => ({
      ...hotspot,
    })));
  }

  const topPhrases = [...phraseStats.entries()]
    .map(([phrase, stats]) => ({
      phrase,
      count: stats.count,
      files: stats.files.size,
      functions: stats.functions.size,
      windows: stats.windows.size,
      score: (stats.count * 2) + (stats.functions.size * 4) + (stats.windows.size * 3) + (phrase.split(' ').length * 2),
      examples: stats.examples,
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.count !== a.count) return b.count - a.count;
      return a.phrase.localeCompare(b.phrase);
    });

  const topFamilies = [...familyStats.entries()]
    .map(([prefix, stats]) => ({
      prefix,
      count: stats.count,
      topRoots: countToRows(stats.roots, 8),
      examples: stats.examples,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.prefix.localeCompare(b.prefix);
    });

  const shellWrappers = functionHotspots
    .filter((hotspot) => hotspot.isTopLevelWrapper || hotspot.lineCount >= shellWrapperMinLines)
    .sort((a, b) => {
      if (b.lineCount !== a.lineCount) return b.lineCount - a.lineCount;
      if (b.tokenCount !== a.tokenCount) return b.tokenCount - a.tokenCount;
      return a.name.localeCompare(b.name);
    });

  const rankedFunctionHotspots = functionHotspots
    .filter((hotspot) => !shellWrappers.includes(hotspot))
    .sort((a, b) => {
      if (b.lineCount !== a.lineCount) return b.lineCount - a.lineCount;
      if (b.tokenCount !== a.tokenCount) return b.tokenCount - a.tokenCount;
      return a.name.localeCompare(b.name);
    });

  const candidateSeams = topPhrases
    .filter((entry) => entry.count >= 4 && (entry.functions >= 2 || entry.windows >= 2))
    .slice(0, 24)
    .map((entry) => ({
      phrase: entry.phrase,
      count: entry.count,
      files: entry.files,
      functions: entry.functions,
      windows: entry.windows,
      score: entry.score,
      examples: entry.examples,
    }));

  return {
    generatedAt: new Date().toISOString(),
    inputs: files.map(toRelativePath),
    files: fileSummaries,
    shellWrapperMinLines,
    totals: {
      lines: totalLines,
      identifiers: totalIdentifiers,
      rawTokens: totalRawTokens,
      uniqueIdentifiers: totalUniqueIdentifiers,
    },
    shellWrappers: shellWrappers.slice(0, 12),
    topStems: countToRows(stemCounts, 40),
    topPhrases: topPhrases.slice(0, 40).map(({ phrase, count }) => ({ key: phrase, count })),
    topFamilies: topFamilies.slice(0, 18),
    windowHotspots: windowHotspots.slice(0, 18),
    functionHotspots: rankedFunctionHotspots.slice(0, 18),
    candidateSeams,
    notes: shellWrappers.length > 0
      ? [
        `Shell wrapper functions with ${shellWrapperMinLines}+ lines are listed separately and omitted from the Hot Functions ranking.`,
      ]
      : [],
  };
};

const formatRows = (rows: CountRow[]): string => rows
  .map((row) => `- ${row.key}: ${row.count}`)
  .join('\n');

const formatReport = (report: AnalysisReport): string => {
  const lines: string[] = [];
  lines.push(`# Component Seam Map`);
  lines.push('');
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Inputs: ${report.inputs.join(', ')}`);
  lines.push(`Shell wrapper threshold: ${report.shellWrapperMinLines}+ lines`);
  if (report.notes.length > 0) {
    lines.push(...report.notes.map((note) => `Note: ${note}`));
  }
  lines.push('');
  lines.push(`## Overview`);
  lines.push(`- Lines: ${report.totals.lines}`);
  lines.push(`- Identifier hits: ${report.totals.identifiers}`);
  lines.push(`- Raw token hits: ${report.totals.rawTokens}`);
  lines.push(`- Unique identifier spellings: ${report.totals.uniqueIdentifiers}`);
  lines.push('');

  lines.push('## Top Stems');
  lines.push(formatRows(report.topStems.slice(0, 20)));
  lines.push('');

  lines.push('## Top Phrases');
  lines.push(formatRows(report.topPhrases.slice(0, 20)));
  lines.push('');

  lines.push('## Verb Families');
  for (const family of report.topFamilies.slice(0, 12)) {
    lines.push(`- ${family.prefix}: ${family.count}`);
    for (const root of family.topRoots.slice(0, 4)) {
      lines.push(`  - ${root.key}: ${root.count}`);
    }
  }
  lines.push('');

  lines.push('## Candidate Seams');
  for (const seam of report.candidateSeams) {
    lines.push(`- ${seam.phrase} | count=${seam.count} | files=${seam.files} | functions=${seam.functions} | windows=${seam.windows} | score=${seam.score}`);
    if (seam.examples.length > 0) lines.push(`  - examples: ${seam.examples.slice(0, 4).join(', ')}`);
  }
  lines.push('');

  lines.push('## Shell Wrappers');
  if (report.shellWrappers.length === 0) {
    lines.push('- none');
  } else {
    for (const fn of report.shellWrappers) {
      lines.push(`- ${fn.name} [${fn.kind}] ${fn.startLine}-${fn.endLine} | lines=${fn.lineCount} | tokens=${fn.tokenCount} | concepts=${fn.uniqueConceptCount} | branches=${fn.branchTokens}`);
      const topPhrases = fn.topPhrases.slice(0, 4).map((row) => `${row.key} (${row.count})`).join(', ');
      if (topPhrases.length > 0) lines.push(`  - phrases: ${topPhrases}`);
    }
  }
  lines.push('');

  lines.push('## Hot Windows');
  for (const window of report.windowHotspots.slice(0, 10)) {
    lines.push(`- ${window.startLine}-${window.endLine} | tokens=${window.tokenCount} | concepts=${window.uniqueConceptCount} | branches=${window.branchTokens}`);
    const topPhrases = window.topPhrases.slice(0, 4).map((row) => `${row.key} (${row.count})`).join(', ');
    if (topPhrases.length > 0) lines.push(`  - phrases: ${topPhrases}`);
  }
  lines.push('');

  lines.push('## Hot Functions');
  for (const fn of report.functionHotspots.slice(0, 10)) {
    lines.push(`- ${fn.name} [${fn.kind}] ${fn.startLine}-${fn.endLine} | lines=${fn.lineCount} | tokens=${fn.tokenCount} | concepts=${fn.uniqueConceptCount} | branches=${fn.branchTokens}`);
    const topPhrases = fn.topPhrases.slice(0, 4).map((row) => `${row.key} (${row.count})`).join(', ');
    if (topPhrases.length > 0) lines.push(`  - phrases: ${topPhrases}`);
  }

  return lines.join('\n');
};

const writeReport = async (outputBase: string, report: AnalysisReport) => {
  const mdPath = path.join(repoRoot, `${outputBase}.md`);
  const jsonPath = path.join(repoRoot, `${outputBase}.json`);
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(mdPath, `${formatReport(report)}\n`, 'utf8');
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { mdPath, jsonPath };
};

const main = async () => {
  const fileArgs = getFlagValues('--file');
  const dirArgs = getFlagValues('--dir');
  const includeAllSrc = hasFlag('--include-all-src');
  const writeMode = hasFlag('--write');
  const jsonMode = hasFlag('--json');
  const topN = Number(getFlagValue('--top') ?? `${DEFAULT_TOP_N}`);
  const windowSize = Number(getFlagValue('--window-size') ?? `${DEFAULT_WINDOW_SIZE}`);
  const windowStep = Number(getFlagValue('--window-step') ?? `${DEFAULT_WINDOW_STEP}`);
  const shellWrapperMinLines = Number(getFlagValue('--shell-wrapper-min-lines') ?? '200');
  const outputBase = getFlagValue('--out-base') ?? DEFAULT_OUTPUT_BASE;

  const inputs = includeAllSrc
    ? [path.join(repoRoot, 'src')]
    : [...fileArgs, ...dirArgs];
  const normalizedInputs = inputs.length > 0 ? inputs : DEFAULT_INPUTS;

  const report = await buildAnalysisReport(normalizedInputs, windowSize, windowStep, shellWrapperMinLines);
  report.topStems = report.topStems.slice(0, topN);
  report.topPhrases = report.topPhrases.slice(0, topN);
  report.topFamilies = report.topFamilies.slice(0, topN);
  report.windowHotspots = report.windowHotspots.slice(0, topN);
  report.functionHotspots = report.functionHotspots.slice(0, topN);
  report.candidateSeams = report.candidateSeams.slice(0, topN);

  if (writeMode) {
    const { mdPath, jsonPath } = await writeReport(outputBase, report);
    console.log(`Wrote ${toRelativePath(mdPath)}`);
    console.log(`Wrote ${toRelativePath(jsonPath)}`);
  }

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const formatted = formatReport(report);
  console.log(formatted);

  if (!writeMode) {
    console.log('');
    console.log(`Tip: run with --write to persist ${outputBase}.md and ${outputBase}.json`);
  }
};

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
