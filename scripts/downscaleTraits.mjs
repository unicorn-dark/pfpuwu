// scripts/downscaleTraits.mjs
// Downscales 2048x2048 PNG trait sprites in static/traits/ into crisp 256x256 WebP
// runtime sprites in static/traits-256/ (preserving static/traits/ untouched for HD PFP export).
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'static', 'traits');
const OUT_DIR = path.join(ROOT, 'static', 'traits-256');
const TARGET_SIZE = 256;
// Overlap seam bridge for top-ring-1..8 (hard-cut at y=1428/1429 in 2048px space) so downscaling
// never creates a subpixel alpha crack under Porter-Duff source-over compositing.
const RING_SEAM_START_Y = 1429;
const RING_SEAM_END_Y = 1452;

function collectPngFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectPngFiles(full));
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
            out.push(full);
        }
    }
    return out;
}

async function createSourceSharp(srcPath, rel) {
    const normRel = rel.replace(/\\/g, '/');
    const ringMatch = normRel.match(/^ring\/top-ring-(\d+)\.png$/i);
    if (!ringMatch) {
        return sharp(srcPath);
    }

    const bottomPath = path.join(SRC_DIR, 'ring', `bottom-ring-${ringMatch[1]}.png`);
    if (!fs.existsSync(bottomPath)) {
        return sharp(srcPath);
    }

    const [topRaw, botRaw] = await Promise.all([
        sharp(srcPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
        sharp(bottomPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    ]);
    if (
        topRaw.info.width !== botRaw.info.width ||
        topRaw.info.height !== botRaw.info.height
    ) {
        return sharp(srcPath);
    }

    const { width, height } = topRaw.info;
    const patched = Buffer.from(topRaw.data);
    const maxY = Math.min(height - 1, RING_SEAM_END_Y);
    for (let y = RING_SEAM_START_Y; y <= maxY; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            if (botRaw.data[idx + 3] > patched[idx + 3]) {
                patched[idx] = botRaw.data[idx];
                patched[idx + 1] = botRaw.data[idx + 1];
                patched[idx + 2] = botRaw.data[idx + 2];
                patched[idx + 3] = botRaw.data[idx + 3];
            }
        }
    }

    return sharp(patched, { raw: { width, height, channels: 4 } });
}

async function main() {
    if (!fs.existsSync(SRC_DIR)) {
        throw new Error(`Source directory not found: ${SRC_DIR}`);
    }

    const files = collectPngFiles(SRC_DIR);
    let srcBytes = 0;
    let outBytes = 0;
    let processed = 0;

    for (const srcPath of files) {
        const rel = path.relative(SRC_DIR, srcPath);
        const relWebp = rel.replace(/\.png$/i, '.webp');
        const dstPath = path.join(OUT_DIR, relWebp);
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });

        srcBytes += fs.statSync(srcPath).size;

        const pipeline = await createSourceSharp(srcPath, rel);
        await pipeline
            .resize(TARGET_SIZE, TARGET_SIZE, {
                fit: 'contain',
                kernel: sharp.kernel.mitchell,
                background: { r: 0, g: 0, b: 0, alpha: 0 }
            })
            .webp({ lossless: false, quality: 92, alphaQuality: 100, nearLossless: false })
            .toFile(dstPath);

        outBytes += fs.statSync(dstPath).size;
        processed++;
    }

    const srcMb = (srcBytes / (1024 * 1024)).toFixed(2);
    const outMb = (outBytes / (1024 * 1024)).toFixed(2);
    const decodedBeforeMb = ((processed * 2048 * 2048 * 4) / (1024 * 1024)).toFixed(0);
    const decodedAfterMb = ((processed * TARGET_SIZE * TARGET_SIZE * 4) / (1024 * 1024)).toFixed(1);
    console.log(
        `Downscaled ${processed} trait sprites: ${srcMb} MB PNG (${decodedBeforeMb} MB RGBA) -> ${outMb} MB WebP (${decodedAfterMb} MB RGBA)`
    );
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
