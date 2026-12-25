// src/lib/game/activities/studioTools.ts
/**
 * First-principles Museum Art Studio engine:
 * - ART-1: 32x32 Pixel Canvas with pencil, eraser, flood-fill, line, eyedropper, mirror-X & 8 Trait Stamps
 * - ART-7: 5-Slice Front-Relief 3D Sculptor compiling cleanly to VoxelBrick[]
 * - WebP upload helper targeting the `museum-art` Storage bucket via JWT-verified /api/storage/upload
 */

import { supabase } from '$lib/supabaseClient';
import type { BrickMaterial, VoxelBrick } from './museumArt';

export const PIXEL_GRID_SIZE = 32;
export const RELIEF_SIZE = 12;
export const RELIEF_SLICES = 5; // 0 = Back .. 4 = Front

export const STUDIO_PALETTE_16: readonly string[] = [
    '#0f172a',
    '#ffffff',
    '#cbd5e1',
    '#ef4444',
    '#f97316',
    '#facc15',
    '#22c55e',
    '#06b6d4',
    '#3b82f6',
    '#6366f1',
    '#a855f7',
    '#ec4899',
    '#fda4af',
    '#a16207',
    '#78350f',
    '#fde68a'
] as const;

export type PixelTool = 'pencil' | 'eraser' | 'fill' | 'line' | 'eyedropper' | 'stamp';
export type PixelStampId =
    | 'crown'
    | 'unicorn'
    | 'heart'
    | 'sakura'
    | 'star'
    | 'diamond'
    | 'sword'
    | 'smiley';

export interface PixelStampDef {
    id: PixelStampId;
    icon: string;
    label: string;
    rows: string[];
    colorMap: Record<string, string>;
}

export const PIXEL_STAMPS: readonly PixelStampDef[] = [
    {
        id: 'crown',
        icon: '👑',
        label: 'Crown',
        rows: [
            'G..G..G',
            'G.GGG.G',
            'GGGGGGG',
            'GRGBGRG',
            'GGGGGGG'
        ],
        colorMap: { G: '#facc15', R: '#ef4444', B: '#06b6d4' }
    },
    {
        id: 'unicorn',
        icon: '🦄',
        label: 'Unicorn',
        rows: [
            '..Y....',
            '..YWW..',
            '.PWWBW.',
            'PPWWWW.',
            '.PWWW..',
            '..W.W..'
        ],
        colorMap: { Y: '#facc15', W: '#ffffff', P: '#ec4899', B: '#0f172a' }
    },
    {
        id: 'heart',
        icon: '💖',
        label: 'Heart',
        rows: [
            '.RR.RR.',
            'RPRRPRR',
            'RRRRRRR',
            '.RRRRR.',
            '..RRR..',
            '...R...'
        ],
        colorMap: { R: '#ef4444', P: '#fda4af' }
    },
    {
        id: 'sakura',
        icon: '🌸',
        label: 'Sakura',
        rows: [
            '.PP.PP.',
            'PPP.PPP',
            '.PPYPP.',
            'PPP.PPP',
            '.PP.PP.'
        ],
        colorMap: { P: '#fda4af', Y: '#facc15' }
    },
    {
        id: 'star',
        icon: '⭐',
        label: 'Star',
        rows: [
            '...Y...',
            '..YYY..',
            'YYYYYYY',
            '.YYYYY.',
            '.YY.YY.',
            'Y.....Y'
        ],
        colorMap: { Y: '#facc15' }
    },
    {
        id: 'diamond',
        icon: '💎',
        label: 'Diamond',
        rows: [
            '.CCCCC.',
            'CLCCCWC',
            'CCCCCCC',
            '.CCCCC.',
            '..CCC..',
            '...C...'
        ],
        colorMap: { C: '#06b6d4', L: '#67e8f9', W: '#ffffff' }
    },
    {
        id: 'sword',
        icon: '⚔️',
        label: 'Sword',
        rows: [
            '.....WW',
            '....WSW',
            '...WS..',
            '.GWS...',
            '.BG....',
            'B.G....'
        ],
        colorMap: { W: '#f8fafc', S: '#94a3b8', G: '#facc15', B: '#78350f' }
    },
    {
        id: 'smiley',
        icon: '😊',
        label: 'Smile',
        rows: [
            '.YYYYY.',
            'YBY.YBY',
            'YYYYYYY',
            'YPYYYP.',
            '.YBBBY.',
            '..YYY..'
        ],
        colorMap: { Y: '#facc15', B: '#0f172a', P: '#fb7185' }
    }
] as const;

// ============================================================================
// 2D 32×32 PIXEL CANVAS PURE OPS
// ============================================================================

export function createEmptyPixelGrid(size = PIXEL_GRID_SIZE): Array<string | null> {
    return Array.from({ length: size * size }, () => null);
}

export function clonePixelGrid(grid: Array<string | null>): Array<string | null> {
    return [...grid];
}

export function paintPixelCell(
    grid: Array<string | null>,
    x: number,
    y: number,
    color: string | null,
    brushSize: 1 | 2 = 1,
    mirrorX = false,
    size = PIXEL_GRID_SIZE
): Array<string | null> {
    const next = [...grid];
    const plot = (px: number, py: number) => {
        if (px < 0 || px >= size || py < 0 || py >= size) return;
        next[py * size + px] = color;
    };
    const stampAt = (bx: number, by: number) => {
        plot(bx, by);
        if (brushSize === 2) {
            plot(bx + 1, by);
            plot(bx, by + 1);
            plot(bx + 1, by + 1);
        }
    };
    stampAt(x, y);
    if (mirrorX) {
        stampAt(size - 1 - x - (brushSize === 2 ? 1 : 0), y);
    }
    return next;
}

export function tracePixelLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number
): Array<{ x: number; y: number }> {
    const pts: Array<{ x: number; y: number }> = [];
    let cx = Math.round(x0);
    let cy = Math.round(y0);
    const tx = Math.round(x1);
    const ty = Math.round(y1);
    const dx = Math.abs(tx - cx);
    const dy = Math.abs(ty - cy);
    const sx = cx < tx ? 1 : -1;
    const sy = cy < ty ? 1 : -1;
    let err = dx - dy;

    while (true) {
        pts.push({ x: cx, y: cy });
        if (cx === tx && cy === ty) break;
        const e2 = err * 2;
        if (e2 > -dy) {
            err -= dy;
            cx += sx;
        }
        if (e2 < dx) {
            err += dx;
            cy += sy;
        }
    }
    return pts;
}

export function floodFillPixels(
    grid: Array<string | null>,
    startX: number,
    startY: number,
    fillColor: string | null,
    size = PIXEL_GRID_SIZE
): Array<string | null> {
    if (startX < 0 || startX >= size || startY < 0 || startY >= size) return grid;
    const target = grid[startY * size + startX];
    if (target === fillColor) return grid;

    const next = [...grid];
    const queue: number[] = [startY * size + startX];
    const visited = new Uint8Array(size * size);
    visited[startY * size + startX] = 1;

    while (queue.length > 0) {
        const idx = queue.pop()!;
        if (next[idx] !== target) continue;
        next[idx] = fillColor;
        const x = idx % size;
        const y = (idx - x) / size;

        const neighbors = [
            x > 0 ? idx - 1 : -1,
            x < size - 1 ? idx + 1 : -1,
            y > 0 ? idx - size : -1,
            y < size - 1 ? idx + size : -1
        ];
        for (const n of neighbors) {
            if (n >= 0 && !visited[n] && next[n] === target) {
                visited[n] = 1;
                queue.push(n);
            }
        }
    }
    return next;
}

export function applyPixelStamp(
    grid: Array<string | null>,
    stampId: PixelStampId,
    cx: number,
    cy: number,
    mirrorX = false,
    size = PIXEL_GRID_SIZE
): Array<string | null> {
    const def = PIXEL_STAMPS.find((s) => s.id === stampId);
    if (!def) return grid;
    const h = def.rows.length;
    const w = def.rows[0]?.length || 0;
    const startX = Math.floor(cx - w / 2);
    const startY = Math.floor(cy - h / 2);
    const next = [...grid];

    for (let r = 0; r < h; r++) {
        const row = def.rows[r];
        for (let c = 0; c < row.length; c++) {
            const ch = row[c];
            if (ch === '.' || ch === ' ') continue;
            const col = def.colorMap[ch];
            if (!col) continue;
            const px = startX + c;
            const py = startY + r;
            if (px >= 0 && px < size && py >= 0 && py < size) {
                next[py * size + px] = col;
            }
            if (mirrorX) {
                const mx = size - 1 - px;
                if (mx >= 0 && mx < size && py >= 0 && py < size) {
                    next[py * size + mx] = col;
                }
            }
        }
    }
    return next;
}

export function renderPixelGridToCanvas(
    ctx: CanvasRenderingContext2D,
    grid: Array<string | null>,
    width: number,
    height: number,
    size = PIXEL_GRID_SIZE,
    bgColor = '#111827'
): void {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
    const cw = width / size;
    const ch = height / size;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const c = grid[y * size + x];
            if (!c) continue;
            ctx.fillStyle = c;
            ctx.fillRect(Math.floor(x * cw), Math.floor(y * ch), Math.ceil(cw), Math.ceil(ch));
        }
    }
}

// ============================================================================
// 3D 5-SLICE FRONT-RELIEF SCULPTOR ENGINE (ART-7 -> VoxelBrick[])
// ============================================================================

export type ReliefSlices = Array<Array<string | null>>;
export type ReliefTemplateId = 'trophy' | 'crown' | 'heart' | 'bonsai' | 'cyber_cat';

export interface ReliefTemplateDef {
    id: ReliefTemplateId;
    icon: string;
    label: string;
    material: BrickMaterial;
    build: () => ReliefSlices;
}

export function createEmptyReliefSlices(): ReliefSlices {
    return Array.from({ length: RELIEF_SLICES }, () =>
        Array.from({ length: RELIEF_SIZE * RELIEF_SIZE }, () => null)
    );
}

export function cloneReliefSlices(slices: ReliefSlices): ReliefSlices {
    return slices.map((sl) => [...sl]);
}

export function setReliefCell(
    slices: ReliefSlices,
    sliceIdx: number,
    col: number,
    row: number,
    color: string | null,
    mirrorX = false
): ReliefSlices {
    if (sliceIdx < 0 || sliceIdx >= RELIEF_SLICES) return slices;
    if (col < 0 || col >= RELIEF_SIZE || row < 0 || row >= RELIEF_SIZE) return slices;
    const next = cloneReliefSlices(slices);
    next[sliceIdx][row * RELIEF_SIZE + col] = color;
    if (mirrorX) {
        const mc = RELIEF_SIZE - 1 - col;
        next[sliceIdx][row * RELIEF_SIZE + mc] = color;
    }
    return next;
}

export function copyReliefSlice(
    slices: ReliefSlices,
    fromIdx: number,
    toIdx: number
): ReliefSlices {
    if (
        fromIdx < 0 ||
        fromIdx >= RELIEF_SLICES ||
        toIdx < 0 ||
        toIdx >= RELIEF_SLICES
    ) {
        return slices;
    }
    const next = cloneReliefSlices(slices);
    next[toIdx] = [...next[fromIdx]];
    return next;
}

export function extrudeReliefSlice(
    slices: ReliefSlices,
    sourceIdx: number,
    depth = 3
): ReliefSlices {
    if (sourceIdx < 0 || sourceIdx >= RELIEF_SLICES) return slices;
    const next = cloneReliefSlices(slices);
    const src = [...slices[sourceIdx]];
    const clampedDepth = Math.max(1, Math.min(RELIEF_SLICES, Math.floor(depth)));
    const start = Math.floor((RELIEF_SLICES - clampedDepth) / 2);
    for (let i = 0; i < clampedDepth; i++) {
        next[start + i] = [...src];
    }
    return next;
}

export function countSliceBricks(slice: Array<string | null>): number {
    let n = 0;
    for (let i = 0; i < slice.length; i++) if (slice[i]) n++;
    return n;
}

export function compileReliefToVoxels(
    slices: ReliefSlices,
    material: BrickMaterial = 'lego'
): VoxelBrick[] {
    const out: VoxelBrick[] = [];
    for (let s = 0; s < Math.min(RELIEF_SLICES, slices.length); s++) {
        const grid = slices[s];
        for (let row = 0; row < RELIEF_SIZE; row++) {
            for (let col = 0; col < RELIEF_SIZE; col++) {
                const color = grid[row * RELIEF_SIZE + col];
                if (!color) continue;
                out.push({
                    x: col + 2,
                    y: 5 + s,
                    z: RELIEF_SIZE - 1 - row,
                    color,
                    material,
                    shape: 'block'
                });
            }
        }
    }
    return out;
}

export function decompileVoxelsToRelief(voxels: VoxelBrick[] | undefined): ReliefSlices {
    const slices = createEmptyReliefSlices();
    if (!Array.isArray(voxels)) return slices;
    for (const v of voxels) {
        const col = Math.round(v.x) - 2;
        const s = Math.round(v.y) - 5;
        const row = RELIEF_SIZE - 1 - Math.round(v.z);
        if (
            s >= 0 &&
            s < RELIEF_SLICES &&
            col >= 0 &&
            col < RELIEF_SIZE &&
            row >= 0 &&
            row < RELIEF_SIZE
        ) {
            slices[s][row * RELIEF_SIZE + col] = v.color;
        }
    }
    return slices;
}

function buildReliefFromPattern(
    rows: string[],
    colorMap: Record<string, string>,
    depth = 3
): ReliefSlices {
    const base = createEmptyReliefSlices();
    const mid = 2;
    const h = Math.min(RELIEF_SIZE, rows.length);
    for (let r = 0; r < h; r++) {
        const line = rows[r];
        for (let c = 0; c < Math.min(RELIEF_SIZE, line.length); c++) {
            const col = colorMap[line[c]];
            if (col) base[mid][r * RELIEF_SIZE + c] = col;
        }
    }
    return extrudeReliefSlice(base, mid, depth);
}

export const RELIEF_TEMPLATES: readonly ReliefTemplateDef[] = [
    {
        id: 'trophy',
        icon: '🏆',
        label: 'Trophy',
        material: 'gold',
        build: () =>
            buildReliefFromPattern(
                [
                    '............',
                    '..GGGGGGGG..',
                    '.GGYYYYYYGG.',
                    '.G.GGGGGG.G.',
                    '...GGGGGG...',
                    '....GGGG....',
                    '.....GG.....',
                    '.....GG.....',
                    '....GGGG....',
                    '...BBBBBB...',
                    '..BBBBBBBB..',
                    '............'
                ],
                { G: '#facc15', Y: '#fef08a', B: '#78350f' },
                3
            )
    },
    {
        id: 'crown',
        icon: '👑',
        label: 'Crown',
        material: 'gold',
        build: () =>
            buildReliefFromPattern(
                [
                    '............',
                    '............',
                    '.G...GG...G.',
                    '.G..GGGG..G.',
                    '.GG.GGGG.GG.',
                    '.GGGGGGGGGG.',
                    '.GRGBGGCGGR.',
                    '.GGGGGGGGGG.',
                    '.YYYYYYYYYY.',
                    '............',
                    '............',
                    '............'
                ],
                { G: '#facc15', Y: '#a16207', R: '#ef4444', B: '#3b82f6', C: '#06b6d4' },
                3
            )
    },
    {
        id: 'heart',
        icon: '💖',
        label: 'Heart',
        material: 'neon',
        build: () =>
            buildReliefFromPattern(
                [
                    '............',
                    '..RRR..RRR..',
                    '.RPRRRRRPRR.',
                    '.RRRRRRRRRR.',
                    '.RRRRRRRRRR.',
                    '..RRRRRRRR..',
                    '...RRRRRR...',
                    '....RRRR....',
                    '.....RR.....',
                    '............',
                    '............',
                    '............'
                ],
                { R: '#ec4899', P: '#fda4af' },
                3
            )
    },
    {
        id: 'bonsai',
        icon: '🌸',
        label: 'Bonsai',
        material: 'lego',
        build: () =>
            buildReliefFromPattern(
                [
                    '....PPPP....',
                    '..PPPKKPPP..',
                    '.PPPKPPKPPP.',
                    '..PPPBBPPP..',
                    '.....BB.....',
                    '....BB......',
                    '.....BB.....',
                    '....BBBB....',
                    '..TTTTTTTT..',
                    '...TTTTTT...',
                    '............',
                    '............'
                ],
                { P: '#fda4af', K: '#ec4899', B: '#78350f', T: '#334155' },
                3
            )
    },
    {
        id: 'cyber_cat',
        icon: '🐱',
        label: 'Cyber Cat',
        material: 'neon',
        build: () =>
            buildReliefFromPattern(
                [
                    '..P......P..',
                    '..PP....PP..',
                    '..PPPPPPPP..',
                    '..PCCPPCCP..',
                    '..PPPPPPPP..',
                    '..PPPRRPPP..',
                    '...PPPPPP...',
                    '...PPPPPP...',
                    '....P..P....',
                    '............',
                    '............',
                    '............'
                ],
                { P: '#6366f1', C: '#06b6d4', R: '#ec4899' },
                3
            )
    }
] as const;

// ============================================================================
// WEBP STORAGE UPLOAD (`museum-art` bucket via /api/storage/upload)
// ============================================================================

export async function uploadMuseumWebp(
    canvas: HTMLCanvasElement,
    nameHint = 'artwork'
): Promise<string> {
    const fallbackDataUrl = canvas.toDataURL('image/webp', 0.86);

    if (typeof window === 'undefined' || typeof canvas.toBlob !== 'function') {
        return fallbackDataUrl;
    }

    try {
        const { data: sessionRes } = await supabase.auth.getSession();
        const token = sessionRes?.session?.access_token;
        if (!token) return fallbackDataUrl;

        const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/webp', 0.9)
        );
        if (!blob || blob.size === 0 || blob.size > 480 * 1024) {
            return fallbackDataUrl;
        }

        const safeName = nameHint.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'art';
        const formData = new FormData();
        formData.append('bucket', 'museum-art');
        formData.append('file', blob, `${safeName}_${Date.now()}.webp`);

        const res = await fetch('/api/storage/upload', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: formData
        });
        if (!res.ok) return fallbackDataUrl;
        const json = await res.json();
        const uploadedUrl = typeof json?.publicUrl === 'string' ? json.publicUrl : json?.url;
        if (json?.ok && typeof uploadedUrl === 'string' && uploadedUrl.startsWith('https://')) {
            return uploadedUrl;
        }
    } catch {}

    return fallbackDataUrl;
}
