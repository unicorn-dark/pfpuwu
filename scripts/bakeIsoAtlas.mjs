// scripts/bakeIsoAtlas.mjs
/**
 * Deterministic Build-Time 2x Pixel/Micro-Voxel Isometric Prop Atlas Baker (P2)
 *
 * Outputs:
 *   - static/assets/iso/atlas.webp  (single packed sprite atlas, 1 HTTP fetch, 0ms runtime getImageData)
 *   - static/assets/iso/atlas.json  (exact tight frame rects + derived ground/glow/label anchors)
 *
 * Override hook:
 *   Place any hand-painted PNG at `static/assets/iso/overrides/<key>.png` to replace that sprite
 *   with zero code changes, then re-run `npm run bake:atlas`.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'static/assets/iso');
const OVERRIDES_DIR = path.join(OUT_DIR, 'overrides');
const NATURE_DIR = path.join(OUT_DIR, 'nature');
const INK = [26, 13, 38, 255]; // #1a0d26 dark-plum outline matching chunky aliased unicorns

// ---------------------------------------------------------------------------
// Pixel Buffer Helpers
// ---------------------------------------------------------------------------
class PixelCanvas {
    constructor(w, h) {
        this.w = w;
        this.h = h;
        this.data = new Uint8ClampedArray(w * h * 4);
    }

    set(x, y, rgba) {
        const ix = Math.round(x);
        const iy = Math.round(y);
        if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return;
        const idx = (iy * this.w + ix) * 4;
        const sa = rgba[3] / 255;
        if (sa <= 0) return;
        if (sa >= 1 || this.data[idx + 3] === 0) {
            this.data[idx] = rgba[0];
            this.data[idx + 1] = rgba[1];
            this.data[idx + 2] = rgba[2];
            this.data[idx + 3] = rgba[3];
            return;
        }
        const da = this.data[idx + 3] / 255;
        const oa = sa + da * (1 - sa);
        this.data[idx] = Math.round((rgba[0] * sa + this.data[idx] * da * (1 - sa)) / oa);
        this.data[idx + 1] = Math.round((rgba[1] * sa + this.data[idx + 1] * da * (1 - sa)) / oa);
        this.data[idx + 2] = Math.round((rgba[2] * sa + this.data[idx + 2] * da * (1 - sa)) / oa);
        this.data[idx + 3] = Math.round(oa * 255);
    }

    rect(x, y, w, h, rgba) {
        for (let py = y; py < y + h; py++) {
            for (let px = x; px < x + w; px++) {
                this.set(px, py, rgba);
            }
        }
    }

    ellipse(cx, cy, rx, ry, rgba) {
        const x0 = Math.floor(cx - rx);
        const x1 = Math.ceil(cx + rx);
        const y0 = Math.floor(cy - ry);
        const y1 = Math.ceil(cy + ry);
        for (let py = y0; py <= y1; py++) {
            for (let px = x0; px <= x1; px++) {
                const dx = (px - cx) / rx;
                const dy = (py - cy) / ry;
                if (dx * dx + dy * dy <= 1) this.set(px, py, rgba);
            }
        }
    }

    /** 2:1 Isometric extruded diamond box centered at bottom-base (cx, cy). */
    isoBox(cx, cy, rx, ry, h, topCol, leftCol, rightCol, trimCol = null) {
        // Vertical faces first (left = SW lit, right = SE shadowed from NW key light)
        for (let x = -rx; x <= rx; x++) {
            const t = 1 - Math.abs(x) / Math.max(1, rx);
            const bottomOff = Math.round(t * ry);
            const col = x < 0 ? leftCol : rightCol;
            for (let z = 0; z < h; z++) {
                const py = cy + bottomOff - z;
                this.set(cx + x, py, col);
            }
            if (trimCol && (x === -rx || x === 0 || x === rx)) {
                for (let z = 0; z < h; z++) {
                    this.set(cx + x, cy + bottomOff - z, trimCol);
                }
            }
        }
        // Top diamond face
        for (let dy = -ry; dy <= ry; dy++) {
            const span = Math.round((1 - Math.abs(dy) / Math.max(1, ry)) * rx);
            for (let dx = -span; dx <= span; dx++) {
                const isEdge = Math.abs(dx) === span || Math.abs(dy) === ry;
                const dither = (dx + dy) & 1;
                const col =
                    trimCol && isEdge
                        ? trimCol
                        : dither && topCol.length === 4
                          ? shade(topCol, -6)
                          : topCol;
                this.set(cx + dx, cy - h + dy, col);
            }
        }
    }

    /** 2:1 Isometric cylinder centered at bottom-base (cx, cy). */
    isoCylinder(cx, cy, rx, ry, h, topCol, sideLitCol, sideDarkCol, rimCol = null) {
        for (let z = 0; z < h; z++) {
            for (let dx = -rx; dx <= rx; dx++) {
                const u = dx / Math.max(1, rx);
                if (Math.abs(u) > 1) continue;
                const dy = Math.round(Math.sqrt(1 - u * u) * ry);
                const col = u < -0.2 ? sideLitCol : u > 0.35 ? sideDarkCol : mix(sideLitCol, sideDarkCol, (u + 0.2) / 0.55);
                this.set(cx + dx, cy + dy - z, col);
            }
        }
        this.ellipse(cx, cy - h, rx, ry, rimCol || topCol);
        if (rimCol) {
            this.ellipse(cx, cy - h, Math.max(1, rx - 2), Math.max(1, ry - 1), topCol);
        }
    }

    line(x0, y0, x1, y1, rgba) {
        let dx = Math.abs(x1 - x0);
        let dy = Math.abs(y1 - y0);
        let sx = x0 < x1 ? 1 : -1;
        let sy = y0 < y1 ? 1 : -1;
        let err = dx - dy;
        let cx = Math.round(x0);
        let cy = Math.round(y0);
        const tx = Math.round(x1);
        const ty = Math.round(y1);
        while (true) {
            this.set(cx, cy, rgba);
            if (cx === tx && cy === ty) break;
            const e2 = 2 * err;
            if (e2 > -dy) {
                err -= dy;
                cx += sx;
            }
            if (e2 < dx) {
                err += dx;
                cy += sy;
            }
        }
    }

    /** Crisp 1px dark-plum ink outline around opaque pixels */
    applyInkOutline(ink = INK) {
        const src = new Uint8ClampedArray(this.data);
        for (let y = 1; y < this.h - 1; y++) {
            for (let x = 1; x < this.w - 1; x++) {
                const idx = (y * this.w + x) * 4;
                if (src[idx + 3] > 20) continue;
                const n =
                    src[((y - 1) * this.w + x) * 4 + 3] > 80 ||
                    src[((y + 1) * this.w + x) * 4 + 3] > 80 ||
                    src[(y * this.w + x - 1) * 4 + 3] > 80 ||
                    src[(y * this.w + x + 1) * 4 + 3] > 80;
                if (n) {
                    this.data[idx] = ink[0];
                    this.data[idx + 1] = ink[1];
                    this.data[idx + 2] = ink[2];
                    this.data[idx + 3] = ink[3];
                }
            }
        }
    }

    /** Tightly crop transparent padding while preserving ground anchor relative to bottom */
    crop(origBaseY = null) {
        let minX = this.w,
            minY = this.h,
            maxX = -1,
            maxY = -1;
        for (let y = 0; y < this.h; y++) {
            for (let x = 0; x < this.w; x++) {
                if (this.data[(y * this.w + x) * 4 + 3] > 10) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }
        if (maxX < minX) {
            return { w: 1, h: 1, data: new Uint8ClampedArray(4), minX: 0, minY: 0, baseOffsetY: 0 };
        }
        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;
        const out = new Uint8ClampedArray(cw * ch * 4);
        for (let y = 0; y < ch; y++) {
            const srcStart = ((minY + y) * this.w + minX) * 4;
            out.set(this.data.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
        }
        const baseOffsetY = origBaseY === null ? 0 : maxY + 1 - origBaseY;
        return { w: cw, h: ch, data: out, minX, minY, maxY, baseOffsetY };
    }
}

function hex(str, a = 255) {
    const c = str.replace('#', '');
    return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16), a];
}

function shade(col, delta) {
    return [
        Math.max(0, Math.min(255, col[0] + delta)),
        Math.max(0, Math.min(255, col[1] + delta)),
        Math.max(0, Math.min(255, col[2] + delta)),
        col[3]
    ];
}

function mix(a, b, t) {
    const k = Math.max(0, Math.min(1, t));
    return [
        Math.round(a[0] + (b[0] - a[0]) * k),
        Math.round(a[1] + (b[1] - a[1]) * k),
        Math.round(a[2] + (b[2] - a[2]) * k),
        Math.round(a[3] + (b[3] - a[3]) * k)
    ];
}

// ---------------------------------------------------------------------------
// Deterministic Pixel-Voxel Prop Synthesizers (authored at 1x, crisp 2x draw)
// ---------------------------------------------------------------------------
const SYNTH_PROPS = {
    dice_table: () => {
        const p = new PixelCanvas(56, 48);
        const cx = 28, cy = 36;
        // Pedestal base & wooden cabinet
        p.isoBox(cx, cy, 18, 9, 4, hex('#6a371c'), hex('#4e2612'), hex('#32170a'), hex('#d4af37'));
        p.isoCylinder(cx, cy - 3, 12, 6, 7, hex('#5c2d16'), hex('#4c2411'), hex('#2e1509'));
        // Wide brass-rimmed craps table top
        p.isoBox(cx, cy - 9, 22, 11, 6, hex('#0c7b45'), hex('#6b3117'), hex('#451e0d'), hex('#ffd700'));
        // Inner felt inset
        p.isoBox(cx, cy - 15, 17, 8, 1, hex('#129c59'), hex('#0a6a3a'), hex('#074d2a'));
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.8, groundOffsetY: 16, labelAnchorY: -62 };
    },

    roulette_table: () => {
        const p = new PixelCanvas(56, 48);
        const cx = 28, cy = 36;
        p.isoBox(cx, cy, 17, 8, 4, hex('#5e2914'), hex('#431c0d'), hex('#2b1107'), hex('#ffd700'));
        p.isoCylinder(cx, cy - 4, 11, 5, 7, hex('#4a2010'), hex('#3a180b'), hex('#240e06'));
        p.isoCylinder(cx, cy - 10, 21, 10, 6, hex('#2b1309'), hex('#6e3315'), hex('#401b0a'), hex('#ffd700'));
        p.ellipse(cx, cy - 16, 17, 8, hex('#171226'));
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.8, groundOffsetY: 16, labelAnchorY: -68 };
    },

    blackjack_table: () => {
        const p = new PixelCanvas(56, 48);
        const cx = 28, cy = 36;
        p.isoBox(cx, cy, 17, 8, 4, hex('#2a1d3d'), hex('#1d142c'), hex('#120c1d'), hex('#00e5ff'));
        p.isoCylinder(cx, cy - 4, 10, 5, 7, hex('#261938'), hex('#20162f'), hex('#140d1e'));
        p.isoCylinder(cx, cy - 10, 22, 11, 6, hex('#0c547e'), hex('#3b1e11'), hex('#241209'), hex('#ffd700'));
        p.ellipse(cx, cy - 16, 18, 8, hex('#0f6a9e'));
        // Brass chip tray
        p.rect(cx - 8, cy - 21, 16, 3, hex('#d4af37'));
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.8, groundOffsetY: 16, labelAnchorY: -62 };
    },

    slot_machine: () => {
        const p = new PixelCanvas(38, 56);
        const cx = 19, cy = 44;
        // Cabinet body
        p.isoBox(cx, cy, 12, 6, 12, hex('#3a1b5c'), hex('#2d1348'), hex('#1b0b2d'), hex('#ffd700'));
        p.isoBox(cx, cy - 12, 11, 5, 19, hex('#ff2a85'), hex('#461a70'), hex('#290e44'), hex('#ffd700'));
        // Topper dome & marquee
        p.isoBox(cx, cy - 31, 10, 5, 6, hex('#ffd700'), hex('#d9a700'), hex('#9e7400'), hex('#fff3a1'));
        // Dark screen bezel
        p.rect(cx - 7, cy - 29, 14, 9, hex('#0b0718'));
        p.rect(cx - 6, cy - 28, 12, 7, hex('#1a1236'));
        // Coin tray lip
        p.rect(cx - 6, cy - 11, 12, 3, hex('#ffd700'));
        // Pull lever
        p.line(cx + 12, cy - 18, cx + 15, cy - 29, hex('#d4af37'));
        p.ellipse(cx + 15, cy - 30, 2.2, 2.2, hex('#ff2255'));
        p.applyInkOutline();
        return { p, baseY: cy + 6, drawScale: 1.75, groundOffsetY: 12, glowAnchorY: -64, labelAnchorY: -76 };
    },

    crash_launchpad: () => {
        const p = new PixelCanvas(48, 48);
        const cx = 24, cy = 36;
        p.isoBox(cx, cy, 18, 9, 6, hex('#231b3d'), hex('#19122e'), hex('#0f0a1d'), hex('#00e5ff'));
        p.isoCylinder(cx, cy - 6, 13, 6, 5, hex('#2d254a'), hex('#201938'), hex('#140f24'), hex('#ff2a6d'));
        // Hazard stripes on pad rim
        for (let i = -8; i <= 8; i += 4) {
            p.rect(cx + i, cy - 12, 2, 2, i % 8 === 0 ? hex('#ffd700') : hex('#111122'));
        }
        // Small console podium
        p.isoBox(cx - 10, cy - 4, 4, 2, 10, hex('#00e5ff'), hex('#1c2541'), hex('#11172a'));
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.75, groundOffsetY: 15, labelAnchorY: -70 };
    },

    mines_table: () => {
        const p = new PixelCanvas(52, 46);
        const cx = 26, cy = 34;
        p.isoBox(cx, cy, 16, 8, 5, hex('#1a2a40'), hex('#121d2d'), hex('#0a121c'), hex('#00ff88'));
        p.isoCylinder(cx, cy - 5, 11, 5, 6, hex('#1e324a'), hex('#152436'), hex('#0d1622'));
        p.isoBox(cx, cy - 10, 19, 9, 5, hex('#0d2233'), hex('#18364d'), hex('#0f2436'), hex('#00ff88'));
        // Glowing 3x3 pixel grid hints on top
        for (let gy = -1; gy <= 1; gy++) {
            for (let gx = -1; gx <= 1; gx++) {
                const col = gx === 0 && gy === 0 ? hex('#ff3366') : hex('#00ffaa');
                p.rect(cx + gx * 5 - 1, cy - 16 + gy * 2, 2, 2, col);
            }
        }
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.75, groundOffsetY: 14, labelAnchorY: -62 };
    },

    arcade_cabinet_1: () => buildArcadeCab('#00e5ff', '#ff00aa', '#2b1055'),
    arcade_cabinet_2: () => buildArcadeCab('#00ff88', '#ffd700', '#163832'),

    dj_booth: () => {
        const p = new PixelCanvas(82, 54);
        const cx = 41, cy = 42;
        // Raised wide neon console desk
        p.isoBox(cx, cy, 34, 15, 13, hex('#1b1636'), hex('#16112d'), hex('#0d091d'), hex('#00ffff'));
        // Glowing front equalizer panel strip
        for (let i = -20; i <= 20; i += 5) {
            p.rect(cx + i - 1, cy - 8, 3, 6, i % 10 === 0 ? hex('#00ffff') : hex('#ff00aa'));
        }
        // Dual turntables on top
        p.ellipse(cx - 12, cy - 15, 7, 3.5, hex('#11111e'));
        p.ellipse(cx - 12, cy - 15, 3, 1.5, hex('#00e5ff'));
        p.ellipse(cx + 12, cy - 15, 7, 3.5, hex('#11111e'));
        p.ellipse(cx + 12, cy - 15, 3, 1.5, hex('#ff2a85'));
        // Center mixer
        p.rect(cx - 4, cy - 18, 8, 5, hex('#334155'));
        p.rect(cx - 2, cy - 17, 4, 2, hex('#ffd700'));
        // Overhead neon truss arch posts
        p.rect(cx - 28, cy - 36, 3, 24, hex('#334155'));
        p.rect(cx + 25, cy - 36, 3, 24, hex('#334155'));
        p.rect(cx - 28, cy - 37, 56, 3, hex('#00e5ff'));
        p.rect(cx - 22, cy - 34, 44, 2, hex('#ff00aa'));
        p.applyInkOutline();
        return { p, baseY: cy + 12, drawScale: 1.85, groundOffsetY: 22, glowAnchorY: -64, labelAnchorY: -86 };
    },

    club_speaker: () => {
        const p = new PixelCanvas(32, 54);
        const cx = 16, cy = 44;
        p.isoBox(cx, cy, 10, 5, 32, hex('#242038'), hex('#1a162b'), hex('#0f0c1c'), hex('#00ffff'));
        // Twin subwoofer cones on left-front face
        p.ellipse(cx - 4, cy - 11, 4, 4, hex('#0d0a16'));
        p.ellipse(cx - 4, cy - 11, 2, 2, hex('#ff2a85'));
        p.ellipse(cx - 4, cy - 22, 4, 4, hex('#0d0a16'));
        p.ellipse(cx - 4, cy - 22, 2, 2, hex('#00e5ff'));
        p.applyInkOutline();
        return { p, baseY: cy + 5, drawScale: 1.75, groundOffsetY: 10 };
    },

    bar_counter: () => {
        const p = new PixelCanvas(56, 46);
        const cx = 28, cy = 35;
        p.isoBox(cx, cy, 22, 11, 14, hex('#2d1230'), hex('#5c1638'), hex('#3a0c23'), hex('#00e5ff'));
        // Glossy counter top edge
        p.isoBox(cx, cy - 14, 23, 11, 3, hex('#18b8d6'), hex('#108ea6'), hex('#0a6273'), hex('#a6f4ff'));
        // Colorful neon bottles on counter
        p.rect(cx - 10, cy - 23, 3, 7, hex('#ff2a85'));
        p.rect(cx - 5, cy - 25, 3, 9, hex('#00ff88'));
        p.rect(cx + 1, cy - 22, 3, 6, hex('#ffd700'));
        p.rect(cx + 6, cy - 24, 3, 8, hex('#b388ff'));
        p.applyInkOutline();
        return { p, baseY: cy + 10, drawScale: 1.75, groundOffsetY: 16 };
    },

    stool_bar: () => {
        const p = new PixelCanvas(22, 30);
        const cx = 11, cy = 24;
        p.rect(cx - 1, cy - 10, 2, 10, hex('#94a3b8'));
        p.ellipse(cx, cy, 5, 2.5, hex('#64748b'));
        p.isoCylinder(cx, cy - 10, 5, 2.5, 3, hex('#ff2a85'), hex('#b01256'), hex('#7a0b3b'), hex('#ffd700'));
        p.applyInkOutline();
        return { p, baseY: cy + 2, drawScale: 1.6, groundOffsetY: 5 };
    },

    sofa_vip_ne: () => buildVipSofa(false),
    sofa_vip_se: () => buildVipSofa(true),
    sofa_long_ne: () => buildVipSofa(false, true),

    vip_pillar: () => {
        const p = new PixelCanvas(28, 60);
        const cx = 14, cy = 50;
        p.isoBox(cx, cy, 9, 4.5, 5, hex('#ffd700'), hex('#c99a00'), hex('#8a6800'));
        p.isoCylinder(cx, cy - 5, 6, 3, 36, hex('#362c52'), hex('#4e4273'), hex('#292040'), hex('#ffd700'));
        p.isoBox(cx, cy - 41, 9, 4.5, 5, hex('#ffe57f'), hex('#d4af37'), hex('#997300'));
        p.applyInkOutline();
        return { p, baseY: cy + 4, drawScale: 1.75, groundOffsetY: 8 };
    },

    fountain_round: () => {
        const p = new PixelCanvas(88, 62);
        const cx = 44, cy = 46;
        // Outer carved marble basin
        p.isoCylinder(cx, cy, 36, 17, 10, hex('#18b8e6'), hex('#d8d3c8'), hex('#9f988c'), hex('#f5f2eb'));
        // Inner water pool highlight
        p.ellipse(cx, cy - 10, 30, 14, hex('#0aa8db'));
        p.ellipse(cx - 4, cy - 11, 22, 10, hex('#40d4ff'));
        // Center tiered pedestal
        p.isoCylinder(cx, cy - 10, 8, 4, 15, hex('#f5f2eb'), hex('#e2dfd7'), hex('#a8a296'), hex('#ffd700'));
        p.isoCylinder(cx, cy - 25, 13, 6, 4, hex('#40d4ff'), hex('#d8d3c8'), hex('#9f988c'), hex('#f5f2eb'));
        p.isoCylinder(cx, cy - 29, 4, 2, 7, hex('#ffd700'), hex('#f5f2eb'), hex('#b5afa2'));
        p.applyInkOutline();
        return { p, baseY: cy + 16, drawScale: 1.85, groundOffsetY: 28, glowAnchorY: -56 };
    },

    street_lamp_casino: () => {
        const p = new PixelCanvas(32, 68);
        const cx = 16, cy = 58;
        p.isoBox(cx, cy, 6, 3, 5, hex('#334155'), hex('#222a38'), hex('#151a24'), hex('#ffd700'));
        p.rect(cx - 2, cy - 42, 4, 38, hex('#283142'));
        p.rect(cx - 1, cy - 42, 1, 38, hex('#475569'));
        // Double crossbar & warm twin globes
        p.rect(cx - 10, cy - 44, 20, 2, hex('#d4af37'));
        p.ellipse(cx - 9, cy - 48, 4, 4, hex('#fff5b8'));
        p.ellipse(cx + 9, cy - 48, 4, 4, hex('#fff5b8'));
        p.ellipse(cx - 9, cy - 49, 2, 2, hex('#ffffff'));
        p.ellipse(cx + 9, cy - 49, 2, 2, hex('#ffffff'));
        p.applyInkOutline();
        // Exact bulb glow anchor measured from bottom base!
        return { p, baseY: cy + 3, drawScale: 1.65, groundOffsetY: 6, glowAnchorY: -82 };
    },

    lantern_sakura: () => {
        const p = new PixelCanvas(28, 60);
        const cx = 14, cy = 50;
        p.isoBox(cx, cy, 6, 3, 4, hex('#78716c'), hex('#57534e'), hex('#44403c'));
        p.rect(cx - 2, cy - 30, 4, 27, hex('#78716c'));
        p.rect(cx - 1, cy - 30, 1, 27, hex('#a8a29e'));
        // Warm paper stone lantern firebox
        p.isoBox(cx, cy - 30, 6, 3, 9, hex('#ffe082'), hex('#ffca28'), hex('#f59e0b'), hex('#fff8dc'));
        // Swept pagoda cap
        p.isoBox(cx, cy - 39, 9, 4.5, 4, hex('#57534e'), hex('#44403c'), hex('#292524'));
        p.isoBox(cx, cy - 43, 5, 2.5, 3, hex('#78716c'), hex('#57534e'), hex('#44403c'));
        p.applyInkOutline();
        return { p, baseY: cy + 3, drawScale: 1.65, groundOffsetY: 6, glowAnchorY: -56 };
    },

    sakura_duel_table: () => {
        const p = new PixelCanvas(60, 50);
        const cx = 30, cy = 38;
        // Crimson lacquered dojo low duel table
        p.isoBox(cx, cy, 20, 10, 4, hex('#4a1218'), hex('#2b090d'), hex('#1c0609'), hex('#d4af37'));
        p.isoBox(cx, cy - 4, 15, 7, 7, hex('#6e1922'), hex('#4f1017'), hex('#33090e'));
        p.isoBox(cx, cy - 11, 22, 11, 4, hex('#a81f2d'), hex('#7d141e'), hex('#540c13'), hex('#ffd700'));
        // White duel cloth strip & crossed katana sheen
        p.line(cx - 10, cy - 15, cx + 10, cy - 11, hex('#e2e8f0'));
        p.line(cx + 10, cy - 15, cx - 10, cy - 11, hex('#cbd5e1'));
        p.rect(cx - 2, cy - 14, 4, 2, hex('#ffd700'));
        // Mini warm lantern on corner
        p.rect(cx - 15, cy - 22, 4, 5, hex('#ffe082'));
        p.rect(cx + 11, cy - 22, 4, 5, hex('#ff80ab'));
        p.applyInkOutline();
        return { p, baseY: cy + 10, drawScale: 1.8, groundOffsetY: 16, glowAnchorY: -46, labelAnchorY: -66 };
    },

    shrine_torii: () => {
        const p = new PixelCanvas(70, 74);
        const cx = 35, cy = 62;
        // Stone plinth bases
        p.isoBox(cx - 18, cy, 5, 2.5, 6, hex('#57534e'), hex('#44403c'), hex('#292524'));
        p.isoBox(cx + 18, cy, 5, 2.5, 6, hex('#57534e'), hex('#44403c'), hex('#292524'));
        // Vermilion pillars
        p.rect(cx - 20, cy - 42, 5, 38, hex('#dc2626'));
        p.rect(cx - 19, cy - 42, 2, 38, hex('#ef4444'));
        p.rect(cx + 15, cy - 42, 5, 38, hex('#b91c1c'));
        p.rect(cx + 16, cy - 42, 2, 38, hex('#dc2626'));
        // Lower tie beam (nuki)
        p.rect(cx - 26, cy - 34, 52, 4, hex('#dc2626'));
        // Upper lintel (kasagi) with dark slate roof cap
        p.rect(cx - 31, cy - 46, 62, 5, hex('#b91c1c'));
        p.rect(cx - 33, cy - 50, 66, 4, hex('#1e293b'));
        p.rect(cx - 30, cy - 52, 60, 2, hex('#334155'));
        // Center gold shrine plaque
        p.rect(cx - 5, cy - 42, 10, 9, hex('#1e1b2e'));
        p.rect(cx - 4, cy - 41, 8, 7, hex('#ffd700'));
        p.applyInkOutline();
        return { p, baseY: cy + 4, drawScale: 1.75, groundOffsetY: 12, glowAnchorY: -78, labelAnchorY: -102 };
    },

    museum_pedestal: () => {
        const p = new PixelCanvas(48, 42);
        const cx = 24, cy = 32;
        p.isoBox(cx, cy, 17, 8.5, 6, hex('#e8e4da'), hex('#cbc5b8'), hex('#9e978a'), hex('#d4af37'));
        p.isoBox(cx, cy - 6, 13, 6.5, 13, hex('#f7f5f0'), hex('#ddd8cc'), hex('#b8b1a3'), hex('#ffd700'));
        // Small velvet-rope brass posts flanking the plinth
        p.rect(cx - 18, cy - 10, 2, 10, hex('#ffd700'));
        p.rect(cx + 16, cy - 10, 2, 10, hex('#ffd700'));
        p.line(cx - 16, cy - 7, cx + 16, cy - 7, hex('#b71c1c'));
        p.applyInkOutline();
        return { p, baseY: cy + 8, drawScale: 1.65, groundOffsetY: 14, labelAnchorY: -96 };
    },

    museum_column: () => {
        const p = new PixelCanvas(28, 62);
        const cx = 14, cy = 52;
        p.isoBox(cx, cy, 9, 4.5, 5, hex('#e8e4da'), hex('#cbc5b8'), hex('#9e978a'));
        p.isoCylinder(cx, cy - 5, 6, 3, 38, hex('#f7f5f0'), hex('#ebe6db'), hex('#bab3a6'), hex('#d4af37'));
        p.isoBox(cx, cy - 43, 9, 4.5, 5, hex('#f7f5f0'), hex('#ddd8cc'), hex('#b5afa2'), hex('#d4af37'));
        p.applyInkOutline();
        return { p, baseY: cy + 4, drawScale: 1.7, groundOffsetY: 8 };
    },

    // Harmonized stylized pixel-voxel trees proportioned to 62px avatars (max ~118-128px drawn)
    tree_sakura_1: () => buildVoxelTree('sakura', 0),
    tree_sakura_2: () => buildVoxelTree('sakura', 1),
    tree_pine_tall: () => buildVoxelTree('pine', 0),
    tree_pine_round: () => buildVoxelTree('pine', 1),
    tree_palm_1: () => buildVoxelTree('palm', 0),
    tree_palm_2: () => buildVoxelTree('palm', 1),

    // Pre-baked 2-layer shadow stamps (contact core + soft SE directional cast shadow)
    shadow_sm: () => buildShadowStamp(36, 18, 12, 6),
    shadow_md: () => buildShadowStamp(54, 26, 20, 10),
    shadow_lg: () => buildShadowStamp(74, 34, 30, 14),
    shadow_xl: () => buildShadowStamp(112, 50, 46, 22)
};

function buildArcadeCab(accentHex, secHex, bodyHex) {
    const p = new PixelCanvas(38, 56);
    const cx = 19, cy = 44;
    const accent = hex(accentHex);
    const sec = hex(secHex);
    const body = hex(bodyHex);
    p.isoBox(cx, cy, 12, 6, 17, body, shade(body, 14), shade(body, -16), accent);
    p.isoBox(cx, cy - 17, 11, 5.5, 16, body, shade(body, 10), shade(body, -20), sec);
    // Marquee header
    p.rect(cx - 8, cy - 33, 16, 5, sec);
    p.rect(cx - 6, cy - 32, 12, 3, hex('#ffffff', 180));
    // Glowing recessed CRT screen
    p.rect(cx - 7, cy - 26, 14, 10, hex('#060814'));
    p.rect(cx - 6, cy - 25, 12, 8, hex('#0c1f3d'));
    // Control deck lip with joystick & buttons
    p.rect(cx - 8, cy - 15, 16, 4, hex('#1e293b'));
    p.rect(cx - 5, cy - 16, 2, 2, hex('#ff3366'));
    p.rect(cx + 1, cy - 14, 2, 2, hex('#ffd700'));
    p.rect(cx + 4, cy - 14, 2, 2, hex('#00ff88'));
    p.applyInkOutline();
    return { p, baseY: cy + 6, drawScale: 1.75, groundOffsetY: 12, glowAnchorY: -50, labelAnchorY: -78 };
}

function buildVipSofa(flip = false, long = false) {
    const w = long ? 64 : 50;
    const p = new PixelCanvas(w, 40);
    const cx = Math.floor(w / 2), cy = 30;
    const rx = long ? 24 : 18;
    const ry = long ? 11 : 8;
    p.isoBox(cx, cy, rx, ry, 7, hex('#a81a4b'), hex('#7d1238'), hex('#520b24'), hex('#ffd700'));
    // High velvet backrest
    const bx = flip ? cx + 4 : cx - 4;
    p.isoBox(bx, cy - 7, rx - 4, Math.max(3, ry - 4), 10, hex('#c42158'), hex('#8a153e'), hex('#5a0c27'), hex('#ffd700'));
    p.applyInkOutline();
    return { p, baseY: cy + ry, drawScale: 1.65, groundOffsetY: 14 };
}

function buildVoxelTree(kind, variant) {
    const p = new PixelCanvas(64, 80);
    const cx = 32, cy = 70;
    if (kind === 'sakura') {
        // Curved warm wooden trunk
        p.isoBox(cx, cy, 4, 2.5, 22, hex('#7c4a2e'), hex('#6b3e26'), hex('#452516'));
        p.isoBox(cx + (variant ? 3 : -3), cy - 18, 3, 2, 10, hex('#7c4a2e'), hex('#6b3e26'), hex('#452516'));
        // Multi-tiered chunky blossom canopy
        const c1 = variant ? hex('#ff8cc0') : hex('#ffa3cb');
        const c2 = variant ? hex('#e05698') : hex('#ed6ca8');
        const c3 = variant ? hex('#ffd1e6') : hex('#ffe0ee');
        p.ellipse(cx - 11, cy - 34, 13, 10, c2);
        p.ellipse(cx + 10, cy - 33, 13, 10, c2);
        p.ellipse(cx, cy - 42, 18, 13, c1);
        p.ellipse(cx - 6, cy - 46, 12, 8, c3);
        p.ellipse(cx + 5, cy - 38, 10, 7, c1);
        // Scattered blossom highlight pixels
        for (let i = 0; i < 14; i++) {
            const px = cx - 16 + ((i * 17) % 32);
            const py = cy - 50 + ((i * 11) % 18);
            p.set(px, py, hex('#fff0f6'));
        }
        p.applyInkOutline();
        return { p, baseY: cy + 3, drawScale: 1.75, groundOffsetY: 8 };
    }

    if (kind === 'pine') {
        p.isoBox(cx, cy, 4, 2, 14, hex('#6d4128'), hex('#5c341e'), hex('#3d2213'));
        const tiers = variant ? 3 : 4;
        const dark = variant ? hex('#194f3b') : hex('#174534');
        const mid = variant ? hex('#246e52') : hex('#22634b');
        const hi = variant ? hex('#369470') : hex('#338767');
        for (let t = 0; t < tiers; t++) {
            const baseR = 20 - t * 4;
            const ty = cy - 12 - t * 11;
            for (let y = 0; y < 14; y++) {
                const span = Math.round(baseR * (1 - y / 15));
                for (let x = -span; x <= span; x++) {
                    const col = x < -span * 0.35 && y > 4 ? hi : x > span * 0.35 ? dark : mid;
                    p.set(cx + x, ty - y, col);
                }
            }
        }
        p.applyInkOutline();
        return { p, baseY: cy + 2, drawScale: 1.72, groundOffsetY: 7 };
    }

    // Palm tree
    const lean = variant ? 1 : -1;
    for (let i = 0; i < 42; i++) {
        const ox = Math.round(Math.sin((i / 42) * 1.4) * 6 * lean);
        const segCol = i % 6 < 3 ? hex('#8d5b34') : hex('#6e4425');
        p.rect(cx + ox - 2, cy - i, 5, 2, segCol);
    }
    const tx = cx + Math.round(Math.sin(1.4) * 6 * lean);
    const ty = cy - 42;
    const fronds = [
        [-18, -2, -26, 6],
        [-14, -10, -22, -6],
        [18, -2, 26, 6],
        [14, -10, 22, -6],
        [0, -12, -2, -18]
    ];
    for (const [mx, my, ex, ey] of fronds) {
        p.ellipse(tx + mx * 0.55, ty + my * 0.55, 9, 4, hex('#34a853'));
        p.ellipse(tx + ex * 0.7, ty + ey * 0.7, 7, 3.5, hex('#22803c'));
    }
    p.ellipse(tx - 2, ty + 2, 2.5, 2.5, hex('#5c381e'));
    p.ellipse(tx + 2, ty + 2, 2.5, 2.5, hex('#5c381e'));
    p.applyInkOutline();
    return { p, baseY: cy + 2, drawScale: 1.7, groundOffsetY: 6 };
}

function buildShadowStamp(w, h, coreRx, coreRy) {
    const p = new PixelCanvas(w, h);
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    // Outer soft SE cast shadow
    p.ellipse(cx + Math.round(coreRx * 0.25), cy + Math.round(coreRy * 0.15), coreRx * 1.15, coreRy * 1.05, [10, 6, 20, 62]);
    // Inner crisp contact shadow core
    p.ellipse(cx, cy, coreRx * 0.78, coreRy * 0.72, [6, 3, 14, 108]);
    return { p, baseY: cy, drawScale: 1, groundOffsetY: 0, noCrop: true };
}

// Retained small Kenney nature sprites harmonized into the single atlas
const RETAINED_NATURE_SPRITES = [
    'flower_red',
    'flower_purple',
    'flower_yellow',
    'mushroom_red',
    'lily_large',
    'lily_small',
    'campfire_stones',
    'campfire_logs',
    'log_seat_ne',
    'log_seat_nw',
    'tent_open',
    'bridge_wood',
    'canoe',
    'rock_large',
    'stone_moss',
    'bush_detailed',
    'bush_large'
];

async function loadImageRgba(filePath) {
    const { data, info } = await sharp(filePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { w: info.width, h: info.height, data: new Uint8ClampedArray(data) };
}

function rgbaToPixelCanvas(img, applyOutline = false) {
    const p = new PixelCanvas(img.w, img.h);
    p.data.set(img.data);
    if (applyOutline) {
        p.applyInkOutline([30, 18, 42, 190]);
    }
    return p;
}

async function fileExists(p) {
    try {
        await fs.access(p);
        return true;
    } catch {
        return false;
    }
}

async function main() {
    await fs.mkdir(OVERRIDES_DIR, { recursive: true });
    const entries = [];

    // 1. Synthesized Hero Pixel-Voxel Props (with optional overrides/<key>.png hook!)
    for (const [key, builder] of Object.entries(SYNTH_PROPS)) {
        const overridePath = path.join(OVERRIDES_DIR, `${key}.png`);
        if (await fileExists(overridePath)) {
            const raw = await loadImageRgba(overridePath);
            const p = rgbaToPixelCanvas(raw, false);
            const c = p.crop();
            entries.push({ key, ...c, drawScale: 1, groundOffsetY: 8 });
            continue;
        }
        const built = builder();
        const cropped = built.noCrop
            ? { w: built.p.w, h: built.p.h, data: built.p.data, minX: 0, minY: 0, maxY: built.p.h - 1, baseOffsetY: 0 }
            : built.p.crop(built.baseY);
        entries.push({
            key,
            w: cropped.w,
            h: cropped.h,
            data: cropped.data,
            drawScale: built.drawScale ?? 1,
            groundOffsetY: built.groundOffsetY ?? 8,
            glowAnchorY: built.glowAnchorY,
            labelAnchorY: built.labelAnchorY
        });
    }

    // 2. Harmonized Retained Kenney Small Nature Sprites
    for (const key of RETAINED_NATURE_SPRITES) {
        const overridePath = path.join(OVERRIDES_DIR, `${key}.png`);
        const srcPath = (await fileExists(overridePath))
            ? overridePath
            : path.join(NATURE_DIR, `${key}.png`);
        if (!(await fileExists(srcPath))) continue;
        const raw = await loadImageRgba(srcPath);
        const p = rgbaToPixelCanvas(raw, true);
        const cropped = p.crop();
        entries.push({
            key,
            w: cropped.w,
            h: cropped.h,
            data: cropped.data,
            drawScale: 1,
            groundOffsetY: 8
        });
    }

    // 3. Shelf bin-pack with 2px padding (power-of-two width 512)
    entries.sort((a, b) => b.h - a.h);
    const pad = 2;
    const atlasW = 512;
    let curX = pad;
    let curY = pad;
    let shelfH = 0;

    const placed = [];
    for (const e of entries) {
        if (curX + e.w + pad > atlasW) {
            curX = pad;
            curY += shelfH + pad;
            shelfH = 0;
        }
        placed.push({ ...e, ax: curX, ay: curY });
        curX += e.w + pad;
        if (e.h > shelfH) shelfH = e.h;
    }
    const atlasH = Math.ceil((curY + shelfH + pad) / 16) * 16;

    const atlasBuf = Buffer.alloc(atlasW * atlasH * 4, 0);
    const frames = {};

    for (const e of placed) {
        for (let row = 0; row < e.h; row++) {
            const srcOff = row * e.w * 4;
            const dstOff = ((e.ay + row) * atlasW + e.ax) * 4;
            atlasBuf.set(e.data.subarray(srcOff, srcOff + e.w * 4), dstOff);
        }
        frames[e.key] = {
            x: e.ax,
            y: e.ay,
            w: e.w,
            h: e.h,
            drawW: Math.round(e.w * e.drawScale),
            drawH: Math.round(e.h * e.drawScale),
            groundOffsetY: e.groundOffsetY,
            ...(e.glowAnchorY !== undefined ? { glowAnchorY: e.glowAnchorY } : {}),
            ...(e.labelAnchorY !== undefined ? { labelAnchorY: e.labelAnchorY } : {})
        };
    }

    const webpPath = path.join(OUT_DIR, 'atlas.webp');
    const jsonPath = path.join(OUT_DIR, 'atlas.json');

    await sharp(atlasBuf, { raw: { width: atlasW, height: atlasH, channels: 4 } })
        .webp({ lossless: false, nearLossless: true, quality: 92 })
        .toFile(webpPath);

    await fs.writeFile(
        jsonPath,
        JSON.stringify({ version: 1, width: atlasW, height: atlasH, frames }, null, 2) + '\n',
        'utf8'
    );

    const stat = await fs.stat(webpPath);
    console.log(
        `[bake:atlas] Packed ${placed.length} sprites into ${atlasW}x${atlasH} atlas.webp (${(stat.size / 1024).toFixed(1)} KB)`
    );
}

main().catch((err) => {
    console.error('[bake:atlas] Failed:', err);
    process.exit(1);
});
