#!/usr/bin/env node
/**
 * S5 Post-Build Bundle, CSS-Leak & Route-Prerender Budget Gate.
 *
 * Reads `.svelte-kit/output` directly (zero external deps, <100ms):
 *  - Boot JS & render-blocking CSS from `prerendered/pages/index.html`
 *  - Leaked lazy-app stylesheets hoisted into `index.html`
 *  - UwUWorldApp entry new-JS closure from `client/.vite/manifest.json`
 *  - Prerendered `/world` & `/namecard` presence + accidental `favicon.svg.html`
 *  - Static `@xenova/transformers` import in `/api/memes` server entry or client chunks
 *
 * Usage:
 *   node scripts/checkBundleBudget.mjs                # Baseline/reporting mode (exits 0)
 *   node scripts/checkBundleBudget.mjs --gate=slice1  # Enforce Slice 1 budgets (boot CSS/JS, ONNX, prerender)
 *   node scripts/checkBundleBudget.mjs --gate=slice4  # Enforce Slice 1 + Slice 4 (UwUWorldApp entry JS)
 *   node scripts/checkBundleBudget.mjs --strict       # Alias for --gate=slice4
 *   node scripts/checkBundleBudget.mjs --json         # Emit machine-readable JSON only
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const OUTPUT_DIR = path.join(ROOT, '.svelte-kit', 'output');
const CLIENT_DIR = path.join(OUTPUT_DIR, 'client');
const PRERENDER_DIR = path.join(OUTPUT_DIR, 'prerendered', 'pages');
const MANIFEST_PATH = path.join(CLIENT_DIR, '.vite', 'manifest.json');
const INDEX_HTML_PATH = path.join(PRERENDER_DIR, 'index.html');
const MEMES_SERVER_PATH = path.join(
    OUTPUT_DIR,
    'server',
    'entries',
    'endpoints',
    'api',
    'memes',
    '_server.ts.js'
);

const BUDGETS = {
    bootJsGzMaxBytes: 125 * 1024,
    bootCssGzMaxBytes: 12 * 1024,
    worldEntryNewJsGzMaxBytes: 115 * 1024
};

const LAZY_APP_CSS_RE = /(UwUWorldApp|Roadmap|DesktopNamecard|MinesweeperApp|PrivateersApp)/i;

const args = process.argv.slice(2);
const emitJson = args.includes('--json');
const strictFlag = args.includes('--strict');
const gateArg = args.find((a) => a.startsWith('--gate='))?.split('=')[1] || (strictFlag ? 'slice4' : 'report');

function measureFile(absPath) {
    if (!fs.existsSync(absPath)) {
        return { exists: false, raw: 0, gz: 0, br: 0 };
    }
    const buf = fs.readFileSync(absPath);
    return {
        exists: true,
        raw: buf.length,
        gz: zlib.gzipSync(buf, { level: 9 }).length,
        br: zlib.brotliCompressSync(buf).length
    };
}

function fmtKB(bytes) {
    return `${(bytes / 1024).toFixed(2)} KB`;
}

function extractHrefMatches(html, relValue) {
    const out = [];
    const linkRe = /<link\s+([^>]+)>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null) {
        const attrs = m[1];
        const relMatch = /rel=["']([^"']+)["']/i.exec(attrs);
        const hrefMatch = /href=["']([^"']+)["']/i.exec(attrs);
        if (relMatch && hrefMatch && relMatch[1].toLowerCase() === relValue) {
            out.push(hrefMatch[1].replace(/^\.\//, ''));
        }
    }
    return out;
}

function collectStaticImportClosure(manifest, entryKey, visited = new Set()) {
    if (visited.has(entryKey)) return visited;
    const node = manifest[entryKey];
    if (!node) return visited;
    visited.add(entryKey);
    if (Array.isArray(node.imports)) {
        for (const imp of node.imports) {
            collectStaticImportClosure(manifest, imp, visited);
        }
    }
    return visited;
}

if (!fs.existsSync(INDEX_HTML_PATH) || !fs.existsSync(MANIFEST_PATH)) {
    console.error('[S5] Missing .svelte-kit/output build artifacts. Run `npm run build` first.');
    process.exit(1);
}

const indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

// 1. Boot JS & CSS from prerendered index.html
const bootJsRelPaths = Array.from(new Set(extractHrefMatches(indexHtml, 'modulepreload')));
const bootCssRelPaths = Array.from(new Set(extractHrefMatches(indexHtml, 'stylesheet')));

const bootJsFiles = bootJsRelPaths.map((rel) => ({
    file: rel,
    ...measureFile(path.join(CLIENT_DIR, rel))
}));
const bootCssFiles = bootCssRelPaths.map((rel) => ({
    file: rel,
    leakedLazyApp: LAZY_APP_CSS_RE.test(rel),
    ...measureFile(path.join(CLIENT_DIR, rel))
}));

const bootJsRaw = bootJsFiles.reduce((s, f) => s + f.raw, 0);
const bootJsGz = bootJsFiles.reduce((s, f) => s + f.gz, 0);
const bootJsBr = bootJsFiles.reduce((s, f) => s + f.br, 0);

const bootCssRaw = bootCssFiles.reduce((s, f) => s + f.raw, 0);
const bootCssGz = bootCssFiles.reduce((s, f) => s + f.gz, 0);
const leakedCssFiles = bootCssFiles.filter((f) => f.leakedLazyApp);
const leakedCssRaw = leakedCssFiles.reduce((s, f) => s + f.raw, 0);
const leakedCssGz = leakedCssFiles.reduce((s, f) => s + f.gz, 0);

// 2. UwUWorldApp new JS closure (excluding chunks already preloaded by `/`)
const bootJsFileSet = new Set(bootJsRelPaths);
const worldKey = Object.keys(manifest).find((k) => k.endsWith('UwUWorldApp.svelte'));
const worldClosureKeys = worldKey ? Array.from(collectStaticImportClosure(manifest, worldKey)) : [];
const worldNewJsFiles = [];
const seenWorldFiles = new Set();
for (const key of worldClosureKeys) {
    const file = manifest[key]?.file;
    if (!file || seenWorldFiles.has(file) || bootJsFileSet.has(file)) continue;
    seenWorldFiles.add(file);
    worldNewJsFiles.push({
        key,
        file,
        ...measureFile(path.join(CLIENT_DIR, file))
    });
}
const worldNewJsRaw = worldNewJsFiles.reduce((s, f) => s + f.raw, 0);
const worldNewJsGz = worldNewJsFiles.reduce((s, f) => s + f.gz, 0);

// 3. Prerendered routes & artifacts
const prerenderedPages = fs.existsSync(PRERENDER_DIR)
    ? fs.readdirSync(PRERENDER_DIR).sort()
    : [];
const hasWorldPrerender = prerenderedPages.includes('world.html');
const hasNamecardPrerender = prerenderedPages.includes('namecard.html');
const hasAccidentalFaviconHtml = prerenderedPages.includes('favicon.svg.html');

// 4. @xenova/transformers checks (client leaks + static server top-level import in /api/memes)
const clientChunksWithXenova = [];
for (const entry of Object.values(manifest)) {
    if (!entry?.file || !entry.file.endsWith('.js')) continue;
    const abs = path.join(CLIENT_DIR, entry.file);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    if (src.includes('@xenova/transformers')) {
        clientChunksWithXenova.push(entry.file);
    }
}

let memesHasStaticXenovaImport = false;
if (fs.existsSync(MEMES_SERVER_PATH)) {
    const memesServerSrc = fs.readFileSync(MEMES_SERVER_PATH, 'utf8');
    memesHasStaticXenovaImport = /^\s*import\s+[^;]*from\s+["']@xenova\/transformers["']/m.test(
        memesServerSrc
    );
}

// 5. Evaluate checks by slice gate
const checks = [
    {
        id: 'client_no_xenova',
        gate: 'slice0',
        pass: clientChunksWithXenova.length === 0,
        detail: `${clientChunksWithXenova.length} client chunks reference @xenova/transformers`
    },
    {
        id: 'boot_js_budget',
        gate: 'slice1',
        pass: bootJsGz <= BUDGETS.bootJsGzMaxBytes,
        detail: `${fmtKB(bootJsGz)} gz (budget <= ${fmtKB(BUDGETS.bootJsGzMaxBytes)}) [raw ${fmtKB(bootJsRaw)}, br ${fmtKB(bootJsBr)}]`
    },
    {
        id: 'boot_css_no_lazy_leak',
        gate: 'slice1',
        pass: leakedCssFiles.length === 0,
        detail: `${leakedCssFiles.length} leaked lazy-app CSS in index.html (${fmtKB(leakedCssRaw)} raw / ${fmtKB(leakedCssGz)} gz)`
    },
    {
        id: 'boot_css_budget',
        gate: 'slice1',
        pass: bootCssGz <= BUDGETS.bootCssGzMaxBytes,
        detail: `${fmtKB(bootCssGz)} gz across ${bootCssFiles.length} stylesheets (budget <= ${fmtKB(BUDGETS.bootCssGzMaxBytes)}) [raw ${fmtKB(bootCssRaw)}]`
    },
    {
        id: 'memes_lazy_xenova',
        gate: 'slice1',
        pass: !memesHasStaticXenovaImport,
        detail: memesHasStaticXenovaImport
            ? 'STATIC top-level @xenova/transformers import in /api/memes (+399.8ms cold import)'
            : 'Lazy @xenova/transformers import in /api/memes'
    },
    {
        id: 'prerender_world_namecard',
        gate: 'slice1',
        pass: hasWorldPrerender && hasNamecardPrerender && !hasAccidentalFaviconHtml,
        detail: `world.html=${hasWorldPrerender}, namecard.html=${hasNamecardPrerender}, favicon.svg.html=${hasAccidentalFaviconHtml}`
    },
    {
        id: 'world_entry_js_budget',
        gate: 'slice4',
        pass: worldNewJsGz <= BUDGETS.worldEntryNewJsGzMaxBytes,
        detail: `${fmtKB(worldNewJsGz)} gz across ${worldNewJsFiles.length} new chunks (budget <= ${fmtKB(BUDGETS.worldEntryNewJsGzMaxBytes)}) [raw ${fmtKB(worldNewJsRaw)}]`
    }
];

const report = {
    mode: gateArg,
    boot: {
        jsCount: bootJsFiles.length,
        jsRawBytes: bootJsRaw,
        jsGzBytes: bootJsGz,
        jsBrBytes: bootJsBr,
        cssCount: bootCssFiles.length,
        cssRawBytes: bootCssRaw,
        cssGzBytes: bootCssGz,
        leakedLazyCss: leakedCssFiles.map((f) => ({ file: f.file, raw: f.raw, gz: f.gz }))
    },
    worldEntry: {
        newChunkCount: worldNewJsFiles.length,
        newJsRawBytes: worldNewJsRaw,
        newJsGzBytes: worldNewJsGz,
        chunks: worldNewJsFiles.map((f) => ({ file: f.file, raw: f.raw, gz: f.gz }))
    },
    prerenderedPages,
    memesHasStaticXenovaImport,
    clientChunksWithXenova,
    checks
};

if (emitJson) {
    console.log(JSON.stringify(report, null, 2));
} else {
    console.log(`\n=== S5 Bundle, CSS-Leak & Prerender Budget Report (mode=${gateArg}) ===`);
    for (const c of checks) {
        const tag = c.pass ? 'PASS' : gateArg === 'report' ? `BASELINE(${c.gate})` : 'FAIL';
        console.log(`  [${tag.padEnd(16)}] ${c.id.padEnd(26)} ${c.detail}`);
    }
    if (leakedCssFiles.length > 0) {
        console.log('\n  Leaked lazy-app stylesheets in index.html:');
        for (const f of leakedCssFiles) {
            console.log(`    - ${f.file} (${fmtKB(f.raw)} raw / ${fmtKB(f.gz)} gz)`);
        }
    }
    console.log('');
}

const activeGates =
    gateArg === 'slice1'
        ? new Set(['slice0', 'slice1'])
        : gateArg === 'slice4'
          ? new Set(['slice0', 'slice1', 'slice4'])
          : new Set(['slice0']);

const failures = checks.filter((c) => activeGates.has(c.gate) && !c.pass);
if (failures.length > 0) {
    console.error(`[S5] Gate "${gateArg}" failed (${failures.length} budget violation(s)).`);
    process.exit(1);
}
