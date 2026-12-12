#!/usr/bin/env node
/**
 * Zero-dependency architectural boundary guard (Decoupling Batch 1 skeleton).
 *
 * Enforced rules:
 *   R1 (zero exceptions): packages/shared/src/core/** must NOT import ../ops/** or ../pet/**
 *   R2 (zero exceptions): apps/ui/src/** (except entry main.tsx) must NOT import App / components/App
 *   R3 (zero exceptions): apps/ui/src/lib/** must NOT import apps/ui/src/components/**
 *   R4 (allowlist-enforced): apps/brain/src/** forbidden cross-layer direct imports:
 *       - runtime/**  -> persona/** | gateway/**
 *       - persona/**  -> memory/** | approval/** | adapters/** | gateway/** | runtime/** | media/**
 *       - approval/** -> adapters/** | gateway/** | memory/** | persona/** | runtime/** | media/**
 *       - adapters/** -> gateway/** | memory/** | runtime/** | persona/** | approval/** | media/**
 *       - memory/**   -> adapters/** | gateway/** | runtime/** | persona/** | approval/** | media/**
 *     Legacy violations are registered in scripts/boundaries.allowlist.json; any new cross-layer
 *     import outside the allowlist fails CI immediately.
 *   R5 (zero exceptions): ONLY apps/brain/src/boundary/pet-boundary.ts may import
 *     apps/brain/src/memory/sanitizer.ts (frozen unit tests *.test.ts excluded).
 *   R6 (zero exceptions): UI source may import @capacitor packages only inside src/platform/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_PATH = path.join(__dirname, 'boundaries.allowlist.json');

const SCAN_ROOTS = [
  'packages/shared/src',
  'apps/ui/src',
  'apps/brain/src',
];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkTsFiles(absDir) {
  if (!fs.existsSync(absDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  results.sort();
  return results;
}

/**
 * Strips single-line and multi-line comments while preserving exact line breaks
 * so reported line numbers always match the original source file.
 */
function stripCommentsPreserveLines(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  let quote = null;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Extracts static `import ... from '...'`, side-effect `import '...'`,
 * `export ... from '...'`, and dynamic `import('...')` with exact 1-based line numbers.
 */
function extractImports(source) {
  const cleaned = stripCommentsPreserveLines(source);
  const imports = [];
  const patterns = [
    /\b(?:import|export)\s*(?:(?:type\s+)?(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)?\s*from\s*)?['"]([^'"]+)['"]/g,
    /\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]/g,
  ];

  // Track line offsets once for O(log n) / fast line lookup
  const lineStarts = [0];
  for (let i = 0; i < cleaned.length; i += 1) {
    if (cleaned[i] === '\n') lineStarts.push(i + 1);
  }
  const indexToLine = (idx) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= idx) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi + 1;
  };

  const seen = new Set();
  for (const re of patterns) {
    for (const match of cleaned.matchAll(re)) {
      const specifier = match[1];
      const line = indexToLine(match.index);
      const dedupeKey = `${line}:${specifier}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      imports.push({ specifier, line });
    }
  }
  return imports;
}

/**
 * Resolves a relative import specifier to a normalized repo-relative TS path.
 */
function resolveRelativeTarget(fromAbsFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.dirname(fromAbsFile);
  const stripped = specifier.replace(/\.(js|mjs|cjs|ts|tsx|mts|cts)$/, '');
  const candidateBase = path.resolve(baseDir, stripped);

  const probes = [
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    `${candidateBase}.mts`,
    path.join(candidateBase, 'index.ts'),
    path.join(candidateBase, 'index.tsx'),
  ];
  for (const p of probes) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return toPosix(path.relative(REPO_ROOT, p));
    }
  }

  // Fallback for unresolved/virtual relative paths (still matches directory prefix rules)
  return toPosix(path.relative(REPO_ROOT, candidateBase));
}

function getBrainLayer(repoRelPath) {
  const prefix = 'apps/brain/src/';
  if (!repoRelPath.startsWith(prefix)) return null;
  const rest = repoRelPath.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash === -1) return null; // top-level entry/config/test files
  return rest.slice(0, slash);
}

const R4_FORBIDDEN_TARGETS = {
  runtime: new Set(['persona', 'gateway']),
  persona: new Set(['memory', 'approval', 'adapters', 'gateway', 'runtime', 'media']),
  approval: new Set(['adapters', 'gateway', 'memory', 'persona', 'runtime', 'media']),
  adapters: new Set(['gateway', 'memory', 'runtime', 'persona', 'approval', 'media']),
  memory: new Set(['adapters', 'gateway', 'runtime', 'persona', 'approval', 'media']),
};

function evaluateRules(fromRel, specifier, targetRel) {
  if (fromRel.startsWith('apps/ui/src/') && !fromRel.startsWith('apps/ui/src/platform/') && specifier.startsWith('@capacitor/')) {
    return { rule: 'R6', allowlistEligible: false, message: 'Import native plugins through apps/ui/src/platform/' };
  }

  // R1: packages/shared/src/core/** must NOT import ../ops/** or ../pet/**
  if (fromRel.startsWith('packages/shared/src/core/') && targetRel) {
    if (
      targetRel === 'packages/shared/src/ops' ||
      targetRel.startsWith('packages/shared/src/ops/') ||
      targetRel === 'packages/shared/src/pet' ||
      targetRel.startsWith('packages/shared/src/pet/')
    ) {
      return {
        rule: 'R1',
        allowlistEligible: false,
        message: 'packages/shared/src/core/** must not depend on ops/ or pet/',
      };
    }
  }

  // R2: apps/ui/src/** (except main.tsx mount entry) must NOT import App / components/App
  if (fromRel.startsWith('apps/ui/src/') && fromRel !== 'apps/ui/src/main.tsx') {
    const importsAppByPath =
      targetRel === 'apps/ui/src/App.tsx' ||
      targetRel === 'apps/ui/src/App.ts' ||
      targetRel === 'apps/ui/src/App' ||
      targetRel === 'apps/ui/src/components/App.tsx' ||
      targetRel === 'apps/ui/src/components/App.ts' ||
      targetRel === 'apps/ui/src/components/App';
    const importsAppBySpecifier =
      /(?:^|\/)\.\.\/App(?:\.[jt]sx?)?$/.test(specifier) ||
      /(?:^|\/)components\/App(?:\.[jt]sx?)?$/.test(specifier);

    if (importsAppByPath || importsAppBySpecifier) {
      return {
        rule: 'R2',
        allowlistEligible: false,
        message: 'apps/ui/src/** must not import App (cyclic dependency back to root shell)',
      };
    }
  }

  // R3: apps/ui/src/lib/** must NOT import apps/ui/src/components/**
  if (fromRel.startsWith('apps/ui/src/lib/') && targetRel) {
    if (
      targetRel === 'apps/ui/src/components' ||
      targetRel.startsWith('apps/ui/src/components/')
    ) {
      return {
        rule: 'R3',
        allowlistEligible: false,
        message: 'apps/ui/src/lib/** must not import apps/ui/src/components/** (inverted dependency)',
      };
    }
  }

  // R5 (zero exceptions): ONLY apps/brain/src/boundary/pet-boundary.ts may import
  // apps/brain/src/memory/sanitizer.ts (frozen unit tests *.test.ts excluded).
  if (
    targetRel === 'apps/brain/src/memory/sanitizer.ts' &&
    fromRel !== 'apps/brain/src/boundary/pet-boundary.ts' &&
    fromRel !== 'apps/brain/src/memory/sanitizer.ts' &&
    !fromRel.endsWith('.test.ts')
  ) {
    return {
      rule: 'R5',
      allowlistEligible: false,
      message:
        'Only apps/brain/src/boundary/pet-boundary.ts may import apps/brain/src/memory/sanitizer.ts (unified sanitization gate)',
    };
  }

  // R4: apps/brain/src/** cross-layer direct coupling (allowlist-enforced)
  if (fromRel.startsWith('apps/brain/src/') && targetRel && targetRel.startsWith('apps/brain/src/')) {
    const srcLayer = getBrainLayer(fromRel);
    const dstLayer = getBrainLayer(targetRel);
    if (srcLayer && dstLayer && srcLayer !== dstLayer) {
      const forbidden = R4_FORBIDDEN_TARGETS[srcLayer];
      if (forbidden && forbidden.has(dstLayer)) {
        return {
          rule: 'R4',
          allowlistEligible: true,
          message: `forbidden brain cross-layer import (${srcLayer} -> ${dstLayer})`,
        };
      }
    }
  }

  return null;
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) {
    throw new Error(`Missing boundary allowlist: ${ALLOWLIST_PATH}`);
  }
  const raw = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const exceptions = Array.isArray(raw.exceptions) ? raw.exceptions : [];
  const map = new Map();
  for (const item of exceptions) {
    if (item.rule !== 'R4') {
      throw new Error(
        `Allowlist entry for ${item.rule} (${item.file} -> ${item.target}) is forbidden: only R4 supports allowlist exceptions.`
      );
    }
    const key = `${item.rule}|${item.file}|${item.target}`;
    map.set(key, { ...item, used: false });
  }
  return map;
}

function main() {
  const allowlist = loadAllowlist();
  const violations = [];
  let filesScanned = 0;
  let importsScanned = 0;

  for (const relRoot of SCAN_ROOTS) {
    const absRoot = path.join(REPO_ROOT, relRoot);
    for (const absFile of walkTsFiles(absRoot)) {
      filesScanned += 1;
      const fromRel = toPosix(path.relative(REPO_ROOT, absFile));
      const content = fs.readFileSync(absFile, 'utf8');
      const imports = extractImports(content);

      for (const imp of imports) {
        importsScanned += 1;
        const targetRel = resolveRelativeTarget(absFile, imp.specifier);
        const finding = evaluateRules(fromRel, imp.specifier, targetRel);
        if (!finding) continue;

        if (finding.allowlistEligible && targetRel) {
          const key = `${finding.rule}|${fromRel}|${targetRel}`;
          const allowed = allowlist.get(key);
          if (allowed) {
            allowed.used = true;
            continue;
          }
        }

        violations.push({
          rule: finding.rule,
          file: fromRel,
          line: imp.line,
          specifier: imp.specifier,
          target: targetRel ?? imp.specifier,
          message: finding.message,
        });
      }
    }
  }

  const staleAllowlist = [...allowlist.values()].filter((e) => !e.used);

  if (violations.length > 0) {
    console.error(`\n[check:boundaries] FAILED with ${violations.length} boundary violation(s):\n`);
    for (const v of violations) {
      console.error(
        `  [${v.rule}] ${v.file}:${v.line} -> '${v.specifier}' (resolved: ${v.target})\n         ${v.message}`
      );
    }
    console.error('');
    process.exit(1);
  }

  console.log(
    `[check:boundaries] PASS — scanned ${filesScanned} files (${importsScanned} imports), ` +
      `0 violations (R1/R2/R3/R5/R6: 0; R4 allowlisted legacy exceptions matched: ${allowlist.size - staleAllowlist.length}/${allowlist.size}).`
  );

  if (staleAllowlist.length > 0) {
    console.warn(`[check:boundaries] Note: ${staleAllowlist.length} stale allowlist entry(ies) can be removed:`);
    for (const s of staleAllowlist) {
      console.warn(`  - [${s.auditRef}] ${s.file} -> ${s.target}`);
    }
  }
}

main();
