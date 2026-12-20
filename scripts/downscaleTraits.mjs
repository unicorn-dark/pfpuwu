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

        await sharp(srcPath)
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
