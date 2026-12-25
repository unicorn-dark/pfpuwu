// src/lib/game/isometric/terrainBaker.ts
/**
 * Sculpted Diorama Terrain Baker — F1 Direct 2:1 Isometric Polygons + HiDPI Cache
 *
 * Upgrades:
 * - Zero orthogonal 16x16 wallpaper patterns! Every floor material (wood planks,
 *   running-bond flagstones, veined marble slabs, diamond-plate steel, woven casino
 *   damask, organic turf + upright tufts) is projected directly onto the 2:1 isometric
 *   ground plane via `isoTilePoint(sx, sy, u, v)`.
 * - Contiguous interior base fill + exact 2:1 dilated tiles (`hw=32.35, hh=16.175`)
 *   seal all AA seams with zero background bleed.
 * - Fixed all 4 audited geometry bugs:
 *     1. Swapped North (y=1) & West (x=1) Wall-Foot AO loops (+ skip portal gaps).
 *     2. Corner (0,0) crossed-antler walls replaced with exact apex miter cap.
 *     3. Floor light pools baked BEFORE vertical cutaway walls.
 *     4. True 2:1 isometric baked floor `ARCADE` mat at (19.9, 3.55).
 * - HiDPI `cacheDpr` backing store clamped to <= 4096px GPU safe ceiling.
 */

import { TILE_WIDTH, TILE_HEIGHT } from './isoMath';
import {
    CASINO_DICE_SEATS,
    CASINO_ROULETTE_MATS,
    CLUB_NEON_BOUNDS,
    FLOOR_LIGHT_POOLS,
    WALL_FASCIA_SIGNS,
    ZONE_WALL_HEIGHTS,
    getVisualElevationPx,
    getZoneMapSize,
    isPortalWallGap,
    type WorldZone
} from './stationRegistry';
import { TileType, type ColliderPrimitive } from './worldMap';

export const STATIC_FLOOR_PAD_X = TILE_WIDTH; // 64px each side
export const STATIC_FLOOR_PAD_BOTTOM = 64; // 28px island skirt + 16px tile + 20px margin
export const CUTAWAY_WALL_HEIGHT = 58;
export const ISLAND_SKIRT_HEIGHT = 28;
const MAX_FLOOR_EDGE_PX = 4096;

export function getStaticFloorPadTop(zone: WorldZone): number {
    return zone === 'casino' ? 156 : 112;
}

/**
 * Projects tile-local `(u, v) ∈ [0, 1]²` onto the 2:1 isometric diamond centered at `(sx, sy)`.
 * `(0, 0)` = North/top, `(1, 0)` = East/right, `(0, 1)` = West/left, `(1, 1)` = South/bottom.
 */
export function isoTilePoint(
    sx: number,
    sy: number,
    u: number,
    v: number
): { x: number; y: number } {
    return {
        x: sx + (u - v) * (TILE_WIDTH / 2),
        y: sy - TILE_HEIGHT / 2 + (u + v) * (TILE_HEIGHT / 2)
    };
}

/**
 * Returns the exact 4-vertex Wall-Foot Ambient Occlusion quad hugging the interior
 * cutaway wall edge along tile `(x, 1)` (north) or `(1, y)` (west).
 */
export function getWallFootAoQuad(
    edge: 'north' | 'west',
    sx: number,
    sy: number,
    elev = 0
): Array<{ x: number; y: number }> {
    const hw = TILE_WIDTH / 2;
    const hh = TILE_HEIGHT / 2;
    if (edge === 'north') {
        // Tile (x, 1) borders North wall (y=0) along Top->Right (NE) edge, extruded SW (-10, +5)
        return [
            { x: sx, y: sy + elev - hh },
            { x: sx + hw, y: sy + elev },
            { x: sx + hw - 10, y: sy + elev + 5 },
            { x: sx - 10, y: sy + elev - hh + 5 }
        ];
    }
    // Tile (1, y) borders West wall (x=0) along Left->Top (NW) edge, extruded SE (+10, +5)
    return [
        { x: sx - hw, y: sy },
        { x: sx, y: sy - hh },
        { x: sx + 10, y: sy - hh + 5 },
        { x: sx - hw + 10, y: sy + 5 }
    ];
}

export function computeStaticFloorDimensions(
    zone: WorldZone,
    cacheDpr = 1
): { width: number; height: number; pixelWidth: number; pixelHeight: number; scale: number } {
    const size = getZoneMapSize(zone);
    const padTop = getStaticFloorPadTop(zone);
    const width = size * TILE_WIDTH + STATIC_FLOOR_PAD_X * 2;
    const height = size * TILE_HEIGHT + padTop + STATIC_FLOOR_PAD_BOTTOM;
    const clampedDpr = Math.min(Math.max(1, cacheDpr), MAX_FLOOR_EDGE_PX / Math.max(width, height));
    return {
        width,
        height,
        pixelWidth: Math.round(width * clampedDpr),
        pixelHeight: Math.round(height * clampedDpr),
        scale: clampedDpr
    };
}

function tileHash(x: number, y: number, salt = 0): number {
    let h = Math.imul(x + 17, 374761393) ^ Math.imul(y + 31, 668265263) ^ Math.imul(salt + 1, 2147483647);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function traceDiamond(ctx: CanvasRenderingContext2D, sx: number, sy: number, expand = 0) {
    const hw = TILE_WIDTH / 2 + expand;
    const hh = TILE_HEIGHT / 2 + expand * 0.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy - hh);
    ctx.lineTo(sx + hw, sy);
    ctx.lineTo(sx, sy + hh);
    ctx.lineTo(sx - hw, sy);
    ctx.closePath();
}

function traceIsoQuad(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number
) {
    const p0 = isoTilePoint(sx, sy, u0, v0);
    const p1 = isoTilePoint(sx, sy, u1, v0);
    const p2 = isoTilePoint(sx, sy, u1, v1);
    const p3 = isoTilePoint(sx, sy, u0, v1);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
}

function strokeIsoSegment(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number
) {
    const p0 = isoTilePoint(sx, sy, u0, v0);
    const p1 = isoTilePoint(sx, sy, u1, v1);
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
}

function tileCenter(x: number, y: number, originX: number, originY: number) {
    const gx = x + 0.5;
    const gy = y + 0.5;
    return {
        sx: (gx - gy) * (TILE_WIDTH / 2) + originX,
        sy: (gx + gy) * (TILE_HEIGHT / 2) + originY
    };
}

function getTile(tiles: number[][], x: number, y: number, size: number): number {
    if (x < 0 || y < 0 || x >= size || y >= size) return TileType.EMPTY;
    return tiles[y][x];
}

const BAKED_ROULETTE_MAT_META: Record<string, { bg: string; icon: string; label: string }> = {
    [`${CASINO_ROULETTE_MATS.pepe.x},${CASINO_ROULETTE_MATS.pepe.y}`]: { bg: '#0a5c36', icon: '🐸', label: '3x' },
    [`${CASINO_ROULETTE_MATS.doge.x},${CASINO_ROULETTE_MATS.doge.y}`]: { bg: '#7a6000', icon: '🐕', label: '4x' },
    [`${CASINO_ROULETTE_MATS.moon.x},${CASINO_ROULETTE_MATS.moon.y}`]: { bg: '#8b1c1c', icon: '🚀', label: '6x' },
    [`${CASINO_ROULETTE_MATS.diamond.x},${CASINO_ROULETTE_MATS.diamond.y}`]: { bg: '#1c4d8b', icon: '💎', label: '8x' },
    [`${CASINO_ROULETTE_MATS.chad.x},${CASINO_ROULETTE_MATS.chad.y}`]: { bg: '#541c8b', icon: '🗿', label: '12x' },
    [`${CASINO_ROULETTE_MATS.uwu.x},${CASINO_ROULETTE_MATS.uwu.y}`]: { bg: '#8b1c6d', icon: '🦄', label: '25x' }
};

function drawStaticFloorTile(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    type: TileType,
    x: number,
    y: number,
    tiles: number[][],
    size: number,
    zone: WorldZone
) {
    const isAlt = (x + y) % 2 === 0;
    const nTile = getTile(tiles, x, y - 1, size);
    const wTile = getTile(tiles, x - 1, y, size);
    const sTile = getTile(tiles, x, y + 1, size);
    const eTile = getTile(tiles, x + 1, y, size);
    const h0 = tileHash(x, y, 0);
    const h1 = tileHash(x, y, 1);

    // Visual-only elevation for raised DJ Dais in Casino (y: 1..2, x: 9..14 ONLY!)
    const dais = CLUB_NEON_BOUNDS.dais;
    const isDjDais =
        zone === 'casino' && y >= dais.minY && y <= dais.maxY && x >= dais.minX && x <= dais.maxX;
    const raiseY = isDjDais ? -4 : 0;
    const dy = sy + raiseY;

    if (type === TileType.WATER) {
        const sink = 6;
        if (nTile !== TileType.WATER && nTile !== TileType.EMPTY) {
            ctx.fillStyle = zone === 'forest' ? '#1e3528' : '#18142b';
            ctx.beginPath();
            ctx.moveTo(sx, sy - TILE_HEIGHT / 2);
            ctx.lineTo(sx + TILE_WIDTH / 2, sy);
            ctx.lineTo(sx + TILE_WIDTH / 2, sy + sink);
            ctx.lineTo(sx, sy - TILE_HEIGHT / 2 + sink);
            ctx.closePath();
            ctx.fill();
        }
        if (wTile !== TileType.WATER && wTile !== TileType.EMPTY) {
            ctx.fillStyle = zone === 'forest' ? '#274534' : '#231d3d';
            ctx.beginPath();
            ctx.moveTo(sx - TILE_WIDTH / 2, sy);
            ctx.lineTo(sx, sy - TILE_HEIGHT / 2);
            ctx.lineTo(sx, sy - TILE_HEIGHT / 2 + sink);
            ctx.lineTo(sx - TILE_WIDTH / 2, sy + sink);
            ctx.closePath();
            ctx.fill();
        }
        traceDiamond(ctx, sx, sy + sink, 0.35);
        ctx.fillStyle = '#0698c9';
        ctx.fill();
        return;
    }

    // Crisp glowing riser lips along BOTH SW (y === dais.maxY) AND SE (x === dais.maxX) edges
    if (isDjDais) {
        if (y === dais.maxY) {
            ctx.fillStyle = '#141129';
            ctx.beginPath();
            ctx.moveTo(sx - TILE_WIDTH / 2, dy);
            ctx.lineTo(sx, dy + TILE_HEIGHT / 2);
            ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
            ctx.lineTo(sx - TILE_WIDTH / 2, sy);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = 'rgba(0, 229, 255, 0.78)';
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
        if (x === dais.maxX) {
            ctx.fillStyle = '#0d0b1e';
            ctx.beginPath();
            ctx.moveTo(sx + TILE_WIDTH / 2, dy);
            ctx.lineTo(sx, dy + TILE_HEIGHT / 2);
            ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
            ctx.lineTo(sx + TILE_WIDTH / 2, sy);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 0, 170, 0.72)';
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
    }

    // Exact 2:1 dilated base fill seals AA seams cleanly
    traceDiamond(ctx, sx, dy, 0.35);

    switch (type) {
        case TileType.CASINO_FELT: {
            ctx.fillStyle = isAlt ? '#6b1227' : '#5b0e20';
            ctx.fill();
            // Isometric woven damask lozenge inset
            traceIsoQuad(ctx, sx, dy, 0.24, 0.24, 0.76, 0.76);
            ctx.strokeStyle = isAlt ? 'rgba(255, 215, 0, 0.16)' : 'rgba(255, 190, 120, 0.08)';
            ctx.lineWidth = 0.85;
            ctx.stroke();
            break;
        }
        case TileType.VIP_WALKWAY: {
            ctx.fillStyle = isAlt ? '#9f122d' : '#931029';
            ctx.fill();
            // Subtle woven center runner motif
            traceIsoQuad(ctx, sx, dy, 0.22, 0.22, 0.78, 0.78);
            ctx.fillStyle = 'rgba(255, 215, 0, 0.06)';
            ctx.fill();
            // Auto-tiled brass carpet trim along exterior edges
            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            if (nTile !== TileType.VIP_WALKWAY && nTile !== TileType.WALL_BRICK) {
                strokeIsoSegment(ctx, sx, dy, 0.04, 0.07, 0.96, 0.07);
            }
            if (wTile !== TileType.VIP_WALKWAY && wTile !== TileType.WALL_BRICK) {
                strokeIsoSegment(ctx, sx, dy, 0.07, 0.04, 0.07, 0.96);
            }
            if (sTile !== TileType.VIP_WALKWAY && sTile !== TileType.WALL_BRICK) {
                strokeIsoSegment(ctx, sx, dy, 0.04, 0.93, 0.96, 0.93);
            }
            if (eTile !== TileType.VIP_WALKWAY && eTile !== TileType.WALL_BRICK) {
                strokeIsoSegment(ctx, sx, dy, 0.93, 0.04, 0.93, 0.96);
            }
            ctx.stroke();
            break;
        }
        case TileType.GOLD_BORDER: {
            ctx.fillStyle = '#201933';
            ctx.fill();
            traceIsoQuad(ctx, sx, dy, 0.14, 0.14, 0.86, 0.86);
            ctx.strokeStyle = 'rgba(255, 215, 0, 0.52)';
            ctx.lineWidth = 1.15;
            ctx.stroke();
            break;
        }
        case TileType.WOOD_PARQUET: {
            // 3 staggered isometric timber planks aligned to tile u-axis (alternating by checker!)
            const tones = ['#a96d34', '#9c622c', '#b5783d', '#935b27'];
            ctx.fillStyle = tones[(x * 3 + y * 5) % tones.length];
            ctx.fill();

            const alongU = (x + y) % 2 === 0;
            for (let p = 0; p < 3; p++) {
                const a0 = p / 3 + 0.02;
                const a1 = (p + 1) / 3 - 0.02;
                const tIdx = Math.floor(tileHash(x, y, 10 + p) * tones.length);
                ctx.fillStyle = tones[tIdx];
                if (alongU) traceIsoQuad(ctx, sx, dy, 0.02, a0, 0.98, a1);
                else traceIsoQuad(ctx, sx, dy, a0, 0.02, a1, 0.98);
                ctx.fill();
            }
            // Isometric plank seams + staggered butt joints
            ctx.strokeStyle = 'rgba(42, 22, 10, 0.42)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            if (alongU) {
                strokeIsoSegment(ctx, sx, dy, 0.02, 1 / 3, 0.98, 1 / 3);
                strokeIsoSegment(ctx, sx, dy, 0.02, 2 / 3, 0.98, 2 / 3);
                strokeIsoSegment(ctx, sx, dy, 0.38, 0.02, 0.38, 1 / 3);
                strokeIsoSegment(ctx, sx, dy, 0.72, 1 / 3, 0.72, 2 / 3);
                strokeIsoSegment(ctx, sx, dy, 0.28, 2 / 3, 0.28, 0.98);
            } else {
                strokeIsoSegment(ctx, sx, dy, 1 / 3, 0.02, 1 / 3, 0.98);
                strokeIsoSegment(ctx, sx, dy, 2 / 3, 0.02, 2 / 3, 0.98);
                strokeIsoSegment(ctx, sx, dy, 0.02, 0.34, 1 / 3, 0.34);
                strokeIsoSegment(ctx, sx, dy, 1 / 3, 0.68, 2 / 3, 0.68);
                strokeIsoSegment(ctx, sx, dy, 2 / 3, 0.26, 0.98, 0.26);
            }
            ctx.stroke();
            break;
        }
        case TileType.MARBLE_WHITE: {
            ctx.fillStyle = isAlt ? '#f2ede4' : '#e6dfd3';
            ctx.fill();
            // True diagonal isometric marble veining lines
            ctx.strokeStyle = isAlt ? 'rgba(166, 154, 136, 0.28)' : 'rgba(150, 138, 120, 0.32)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            const vStart = 0.14 + h0 * 0.22;
            strokeIsoSegment(ctx, sx, dy, 0.08, vStart, 0.55, vStart + 0.18);
            strokeIsoSegment(ctx, sx, dy, 0.55, vStart + 0.18, 0.92, Math.min(0.92, vStart + 0.08));
            if (h1 > 0.45) {
                strokeIsoSegment(ctx, sx, dy, 0.28, 0.72, 0.74, 0.54);
            }
            ctx.stroke();
            // Subtle architectural bevel border
            ctx.strokeStyle = isAlt ? 'rgba(255, 255, 255, 0.42)' : 'rgba(175, 165, 148, 0.24)';
            ctx.lineWidth = 0.75;
            traceIsoQuad(ctx, sx, dy, 0.03, 0.03, 0.97, 0.97);
            ctx.stroke();
            break;
        }
        case TileType.CARPET_TEAL: {
            ctx.fillStyle = isAlt ? '#0e424a' : '#0b383f';
            ctx.fill();
            traceIsoQuad(ctx, sx, dy, 0.25, 0.25, 0.75, 0.75);
            ctx.strokeStyle = 'rgba(105, 240, 220, 0.10)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
            break;
        }
        case TileType.CARPET_PURPLE: {
            ctx.fillStyle = isAlt ? '#33164d' : '#2b1242';
            ctx.fill();
            traceIsoQuad(ctx, sx, dy, 0.25, 0.25, 0.75, 0.75);
            ctx.strokeStyle = 'rgba(220, 150, 255, 0.10)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
            break;
        }
        case TileType.STEEL_GRID: {
            ctx.fillStyle = isAlt ? '#2c3442' : '#252c38';
            ctx.fill();
            // Isometric industrial diamond-plate cross-ribs
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
            ctx.lineWidth = 0.75;
            ctx.beginPath();
            strokeIsoSegment(ctx, sx, dy, 0.08, 0.5, 0.92, 0.5);
            strokeIsoSegment(ctx, sx, dy, 0.5, 0.08, 0.5, 0.92);
            strokeIsoSegment(ctx, sx, dy, 0.08, 0.2, 0.92, 0.2);
            strokeIsoSegment(ctx, sx, dy, 0.08, 0.8, 0.92, 0.8);
            ctx.stroke();
            // Corner rivets
            ctx.fillStyle = 'rgba(203, 213, 225, 0.34)';
            for (const [ru, rv] of [
                [0.14, 0.14],
                [0.86, 0.14],
                [0.14, 0.86],
                [0.86, 0.86]
            ]) {
                const rp = isoTilePoint(sx, dy, ru, rv);
                ctx.fillRect(rp.x - 1, rp.y - 0.5, 2, 1);
            }
            break;
        }
        case TileType.GRASS_LUSH:
        case TileType.GRASS_MEADOW:
        case TileType.FLOWER_PATCH: {
            // Seeded organic turf variation (zero 16px wallpaper stripes!)
            const lushColors = ['#246d3a', '#216736', '#28763f', '#226b38'];
            const meadowColors = ['#2f8246', '#2a7940', '#338b4b', '#2c7d43'];
            const palette = type === TileType.GRASS_LUSH ? lushColors : meadowColors;
            ctx.fillStyle = palette[Math.floor(h0 * palette.length)];
            ctx.fill();

            // Subtle isometric sunlit patch highlight on some tiles
            if (h1 > 0.55) {
                traceIsoQuad(ctx, sx, dy, 0.2, 0.22, 0.72, 0.74);
                ctx.fillStyle = 'rgba(130, 235, 130, 0.07)';
                ctx.fill();
            }

            // Upright vertical grass tufts (growing upward in -Y, natural in isometric!)
            ctx.strokeStyle = type === TileType.GRASS_LUSH ? 'rgba(92, 200, 118, 0.34)' : 'rgba(120, 220, 132, 0.38)';
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            const tuftCount = type === TileType.FLOWER_PATCH ? 2 : h0 > 0.4 ? 2 : 1;
            for (let t = 0; t < tuftCount; t++) {
                const tu = 0.22 + tileHash(x, y, 20 + t) * 0.56;
                const tv = 0.22 + tileHash(x, y, 30 + t) * 0.56;
                const tp = isoTilePoint(sx, dy, tu, tv);
                ctx.moveTo(tp.x, tp.y);
                ctx.lineTo(tp.x - 1.5, tp.y - 3.2);
                ctx.moveTo(tp.x, tp.y);
                ctx.lineTo(tp.x + 1.4, tp.y - 2.6);
            }
            ctx.stroke();

            if (type === TileType.FLOWER_PATCH) {
                const fc = ['#ff9ecb', '#ffe082', '#ffffff', '#b3e5fc'];
                for (let f = 0; f < 3; f++) {
                    const fu = 0.18 + tileHash(x, y, 40 + f) * 0.64;
                    const fv = 0.18 + tileHash(x, y, 50 + f) * 0.64;
                    const fp = isoTilePoint(sx, dy, fu, fv);
                    ctx.fillStyle = fc[Math.floor(tileHash(x, y, 60 + f) * fc.length)];
                    ctx.beginPath();
                    ctx.ellipse(fp.x, fp.y - 1.2, 2.0, 1.4, 0, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            break;
        }
        case TileType.STONE_PATH: {
            // Mortar base
            ctx.fillStyle = '#534d44';
            ctx.fill();
            // Staggered isometric running-bond flagstones
            const stoneCols = ['#857e71', '#787166', '#91897b', '#6f695e'];
            const stones: Array<[number, number, number, number]> = [
                [0.05, 0.06, 0.54, 0.46],
                [0.58, 0.06, 0.95, 0.46],
                [0.05, 0.52, 0.36, 0.94],
                [0.41, 0.52, 0.95, 0.94]
            ];
            for (let i = 0; i < stones.length; i++) {
                const [u0, v0, u1, v1] = stones[i];
                traceIsoQuad(ctx, sx, dy, u0, v0, u1, v1);
                ctx.fillStyle = stoneCols[Math.floor(tileHash(x, y, 70 + i) * stoneCols.length)];
                ctx.fill();
                // Subtle NW stone highlight
                ctx.strokeStyle = 'rgba(255, 248, 232, 0.18)';
                ctx.lineWidth = 0.7;
                ctx.beginPath();
                strokeIsoSegment(ctx, sx, dy, u0, v0, u1, v0);
                strokeIsoSegment(ctx, sx, dy, u0, v0, u0, v1);
                ctx.stroke();
            }
            // Outer cobblestone curb where path meets grass
            ctx.strokeStyle = 'rgba(38, 33, 27, 0.55)';
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            if (nTile !== TileType.STONE_PATH && nTile !== TileType.WOOD_PARQUET && nTile !== TileType.GOLD_BORDER) {
                strokeIsoSegment(ctx, sx, dy, 0.02, 0.03, 0.98, 0.03);
            }
            if (wTile !== TileType.STONE_PATH && wTile !== TileType.WOOD_PARQUET && wTile !== TileType.GOLD_BORDER) {
                strokeIsoSegment(ctx, sx, dy, 0.03, 0.02, 0.03, 0.98);
            }
            ctx.stroke();
            break;
        }
        case TileType.CHECKER_LIGHT:
            ctx.fillStyle = '#14a7c4';
            ctx.fill();
            break;
        case TileType.CHECKER_DARK:
            ctx.fillStyle = '#991a70';
            ctx.fill();
            break;
        case TileType.DICE_SEAT: {
            // R3: Bake static interior & seat badge into StaticFloorCache (60Hz loop only pulses outer stroke)
            ctx.fillStyle = '#092b24';
            ctx.fill();
            const seatDef = CASINO_DICE_SEATS.find((s) => s.tile.x === x && s.tile.y === y);
            const seatLabel = seatDef ? `P${seatDef.seatIndex + 1}` : 'P';
            ctx.fillStyle = '#00ffff';
            ctx.beginPath();
            ctx.ellipse(sx, sy, 12, 6, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#002233';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#000000';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(seatLabel, sx, sy + 0.5);
            break;
        }
        case TileType.ROULETTE_MAT: {
            // R3: 100% baked static mat (removed from 60Hz ANIMATED_TILE_COORDS completely!)
            const meta = BAKED_ROULETTE_MAT_META[`${x},${y}`] || { bg: '#0a5c36', icon: '🐸', label: '3x' };
            ctx.fillStyle = meta.bg;
            ctx.fill();
            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(meta.icon, sx - 8, sy);
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#ffd700';
            ctx.fillText(meta.label, sx + 9, sy + 0.5);
            break;
        }
        case TileType.FOREST_PORTAL: {
            // R3: Bake static interior & skewed portal label (60Hz loop only pulses outer stroke)
            ctx.fillStyle = '#0d3d28';
            ctx.fill();
            ctx.save();
            ctx.transform(1, 0.5, -1, 0.5, sx, sy);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#a7ffeb';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(x === 0 ? '← CASINO' : 'PARK →', 0, 0);
            ctx.restore();
            break;
        }
        case TileType.MUSEUM_PORTAL: {
            // R3: Bake static interior & skewed portal label (60Hz loop only pulses outer stroke)
            ctx.fillStyle = '#24123b';
            ctx.fill();
            ctx.save();
            ctx.transform(1, 0.5, -1, 0.5, sx, sy);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#ffe57f';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(x === 0 ? '← MUSEUM' : 'CASINO →', 0, 0);
            ctx.restore();
            break;
        }
        case TileType.WALL_BRICK:
        default:
            ctx.fillStyle = zone === 'museum' ? '#d4cdbf' : zone === 'forest' ? '#1c4d2b' : '#1b142e';
            ctx.fill();
            break;
    }
}

function drawBakedArcadeFloorMat(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number
) {
    // True 2:1 isometric illuminated floor mat centered at (19.9, 3.55), flush along +x North-wall axis
    const sx = (19.9 - 3.55) * (TILE_WIDTH / 2) + originX;
    const sy = (19.9 + 3.55) * (TILE_HEIGHT / 2) + originY;

    ctx.save();
    ctx.transform(1, 0.5, -1, 0.5, sx, sy); // det = +1.0, exact 2:1 floor plane
    const mw = 92;
    const mh = 22;
    ctx.fillStyle = 'rgba(8, 12, 26, 0.88)';
    ctx.fillRect(-mw / 2, -mh / 2, mw, mh);
    ctx.strokeStyle = '#00ff88';
    ctx.lineWidth = 2;
    ctx.strokeRect(-mw / 2 + 1, -mh / 2 + 1, mw - 2, mh - 2);
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(-mw / 2 + 3.5, -mh / 2 + 3.5, mw - 7, mh - 7);
    ctx.font = 'bold 12px "MS Sans Serif", Tahoma, monospace';
    ctx.fillStyle = '#00ff88';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ARCADE', 0, 0.5);
    ctx.restore();
}

function drawCutawayWallSegment(
    ctx: CanvasRenderingContext2D,
    edge: 'north' | 'west',
    sx: number,
    sy: number,
    zone: WorldZone,
    idx: number,
    isPortalGap: boolean
) {
    const h = isPortalGap ? 14 : ZONE_WALL_HEIGHTS[zone];
    const capH = 6;
    const topCol = zone === 'museum' ? '#e8e2d5' : zone === 'forest' ? '#5c3c24' : '#322654';
    const faceCol =
        edge === 'west'
            ? zone === 'museum'
                ? '#d4ccbc'
                : zone === 'forest'
                  ? '#3f5c35'
                  : '#271e42'
            : zone === 'museum'
              ? '#bfb6a5'
              : zone === 'forest'
                ? '#2d4526'
                : '#1c1533';
    const wainscotCol = zone === 'museum' ? '#a69c8a' : zone === 'forest' ? '#4a311e' : '#3d1d4d';
    const trimCol =
        zone === 'museum' ? '#d4af37' : zone === 'forest' ? '#69f0ae' : idx % 2 === 0 ? '#00e5ff' : '#ff2a85';

    ctx.save();
    if (isPortalGap) {
        ctx.fillStyle = zone === 'museum' ? '#ffd700' : '#00ff88';
        ctx.globalAlpha = 0.25;
        traceDiamond(ctx, sx, sy, -4);
        ctx.fill();
        ctx.restore();
        return;
    }

    if (edge === 'north') {
        const x1 = sx - TILE_WIDTH / 2;
        const y1 = sy;
        const x2 = sx;
        const y2 = sy + TILE_HEIGHT / 2;
        ctx.fillStyle = faceCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x2, y2 - h);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = wainscotCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - 14);
        ctx.lineTo(x2, y2 - 14);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = trimCol;
        ctx.lineWidth = zone === 'museum' ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h + 8);
        ctx.lineTo(x2, y2 - h + 8);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x1 + capH, y1 - h - capH / 2);
        ctx.lineTo(x2 + capH, y2 - h - capH / 2);
        ctx.lineTo(x2, y2 - h);
        ctx.closePath();
        ctx.fill();
    } else {
        const x1 = sx;
        const y1 = sy + TILE_HEIGHT / 2;
        const x2 = sx + TILE_WIDTH / 2;
        const y2 = sy;
        ctx.fillStyle = faceCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x2, y2 - h);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = wainscotCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - 14);
        ctx.lineTo(x2, y2 - 14);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = trimCol;
        ctx.lineWidth = zone === 'museum' ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h + 8);
        ctx.lineTo(x2, y2 - h + 8);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x2, y2 - h);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x1 - capH, y1 - h - capH / 2);
        ctx.lineTo(x2 - capH, y2 - h - capH / 2);
        ctx.lineTo(x2, y2 - h);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();
}

function drawWallCornerMiterCap(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number,
    zone: WorldZone
) {
    const h = ZONE_WALL_HEIGHTS[zone];
    const capH = 6;
    const ax = originX;
    const ay = originY + TILE_HEIGHT - h;
    ctx.save();
    ctx.fillStyle = zone === 'museum' ? '#f0ebe0' : zone === 'forest' ? '#6b472b' : '#3d2f66';
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + capH, ay - capH / 2);
    ctx.lineTo(ax, ay - capH);
    ctx.lineTo(ax - capH, ay - capH / 2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawWallFasciaSign(
    ctx: CanvasRenderingContext2D,
    edge: 'north' | 'west',
    tileCoord: number,
    originX: number,
    originY: number,
    text: string,
    accent: string,
    bg: string,
    signYOffset: number
) {
    const pos =
        edge === 'north'
            ? tileCenter(tileCoord, 0, originX, originY)
            : tileCenter(0, tileCoord, originX, originY);
    const sx = edge === 'north' ? pos.sx - 12 : pos.sx + 12;
    const sy = pos.sy - signYOffset;

    ctx.save();
    ctx.translate(sx, sy);
    if (edge === 'north') {
        ctx.transform(1, 0.5, 0, 1, 0, 0);
    } else {
        ctx.transform(1, -0.5, 0, 1, 0, 0);
    }
    ctx.font = 'bold 12px "MS Sans Serif", Tahoma, sans-serif';
    const tw = ctx.measureText(text).width + 20;
    const th = 22;
    ctx.fillStyle = bg;
    ctx.fillRect(-tw / 2, -th / 2, tw, th);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(-tw / 2, -th / 2, tw, th);
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 1);
    ctx.restore();
}

function bakeFloorLightPool(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    rx: number,
    ry: number,
    innerColor: string
) {
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, rx);
    g.addColorStop(0, innerColor);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

function bakeColliderPlinth(
    ctx: CanvasRenderingContext2D,
    c: ColliderPrimitive,
    originX: number,
    originY: number,
    zone: WorldZone
) {
    if (
        c.kind === 'circle' ||
        c.id.includes('pond') ||
        c.id.includes('tree-') ||
        c.id.includes('sakura') ||
        c.id.includes('pine')
    ) {
        return;
    }
    const cx = (c.minX + c.maxX) / 2;
    const cy = (c.minY + c.maxY) / 2;
    const elev = getVisualElevationPx(zone, cx, cy, true);
    const proj = (gx: number, gy: number) => ({
        sx: (gx - gy) * (TILE_WIDTH / 2) + originX,
        sy: (gx + gy) * (TILE_HEIGHT / 2) + originY + elev
    });
    const p0 = proj(c.minX, c.minY);
    const p1 = proj(c.maxX, c.minY);
    const p2 = proj(c.maxX, c.maxY);
    const p3 = proj(c.minX, c.maxY);

    ctx.beginPath();
    ctx.moveTo(p0.sx, p0.sy);
    ctx.lineTo(p1.sx, p1.sy);
    ctx.lineTo(p2.sx, p2.sy);
    ctx.lineTo(p3.sx, p3.sy);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.fill();
    ctx.strokeStyle = zone === 'museum' ? 'rgba(90, 72, 42, 0.28)' : 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
}

export function bakeStaticZoneFloor(
    zone: WorldZone,
    tiles: number[][],
    colliders: ColliderPrimitive[] = [],
    cacheDpr = 1
): {
    canvas: HTMLCanvasElement;
    originX: number;
    originY: number;
    width: number;
    height: number;
    scale: number;
} | null {
    if (typeof document === 'undefined') return null;

    const size = getZoneMapSize(zone);
    const padTop = getStaticFloorPadTop(zone);
    const dims = computeStaticFloorDimensions(zone, cacheDpr);
    const originX = dims.width / 2;
    const originY = padTop;

    const canvas = document.createElement('canvas');
    canvas.width = dims.pixelWidth;
    canvas.height = dims.pixelHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.setTransform(dims.scale, 0, 0, dims.scale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 1. Sculpted 28px Floating-Island Foundation Skirt along SW (y = size-1) & SE (x = size-1)
    const skirtH = ISLAND_SKIRT_HEIGHT;
    const leftTop = zone === 'forest' ? '#365232' : zone === 'museum' ? '#524869' : '#2a2047';
    const leftBot = zone === 'forest' ? '#20331e' : zone === 'museum' ? '#332c45' : '#18112b';
    const rightTop = zone === 'forest' ? '#253b23' : zone === 'museum' ? '#3b334f' : '#1c1533';
    const rightBot = zone === 'forest' ? '#142414' : zone === 'museum' ? '#241e33' : '#0f0a1d';
    const trimStroke =
        zone === 'forest'
            ? 'rgba(105, 240, 174, 0.45)'
            : zone === 'museum'
              ? 'rgba(255, 215, 0, 0.5)'
              : 'rgba(0, 229, 255, 0.42)';

    for (let x = 0; x < size; x++) {
        const { sx, sy } = tileCenter(x, size - 1, originX, originY);
        ctx.fillStyle = leftTop;
        ctx.beginPath();
        ctx.moveTo(sx - TILE_WIDTH / 2, sy);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + 12);
        ctx.lineTo(sx - TILE_WIDTH / 2, sy + 12);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = leftBot;
        ctx.beginPath();
        ctx.moveTo(sx - TILE_WIDTH / 2, sy + 12);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + 12);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + skirtH);
        ctx.lineTo(sx - TILE_WIDTH / 2, sy + skirtH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = trimStroke;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx - TILE_WIDTH / 2, sy);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
        ctx.stroke();
    }

    for (let y = 0; y < size; y++) {
        const { sx, sy } = tileCenter(size - 1, y, originX, originY);
        ctx.fillStyle = rightTop;
        ctx.beginPath();
        ctx.moveTo(sx + TILE_WIDTH / 2, sy);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + 12);
        ctx.lineTo(sx + TILE_WIDTH / 2, sy + 12);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = rightBot;
        ctx.beginPath();
        ctx.moveTo(sx + TILE_WIDTH / 2, sy + 12);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + 12);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2 + skirtH);
        ctx.lineTo(sx + TILE_WIDTH / 2, sy + skirtH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = trimStroke;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx + TILE_WIDTH / 2, sy);
        ctx.lineTo(sx, sy + TILE_HEIGHT / 2);
        ctx.stroke();
    }

    // 1.5 Contiguous zone-interior base diamond prevents any AA sky bleed
    const projCorner = (gx: number, gy: number) => ({
        x: (gx - gy) * (TILE_WIDTH / 2) + originX,
        y: (gx + gy) * (TILE_HEIGHT / 2) + originY
    });
    const cN = projCorner(1, 1);
    const cE = projCorner(size, 1);
    const cS = projCorner(size, size);
    const cW = projCorner(1, size);
    ctx.fillStyle = zone === 'museum' ? '#d4cdbf' : zone === 'forest' ? '#1f5932' : '#1b142e';
    ctx.beginPath();
    ctx.moveTo(cN.x, cN.y);
    ctx.lineTo(cE.x, cE.y);
    ctx.lineTo(cS.x, cS.y);
    ctx.lineTo(cW.x, cW.y);
    ctx.closePath();
    ctx.fill();

    // 2. F1 Direct 2:1 Isometric Floor Diamonds (skip hidden WALL_BRICK under N/W cutaway walls)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const tileType = tiles[y][x];
            if (!tileType) continue;
            if (
                (x === 0 || y === 0) &&
                tileType === TileType.WALL_BRICK &&
                !isPortalWallGap(zone, x, y)
            ) {
                continue;
            }
            const { sx, sy } = tileCenter(x, y, originX, originY);
            drawStaticFloorTile(ctx, sx, sy, tileType, x, y, tiles, size, zone);
        }
    }

    // 2.5 Baked True 2:1 Isometric Floor `ARCADE` Mat in Casino (replaces North wall sign)
    if (zone === 'casino') {
        drawBakedArcadeFloorMat(ctx, originX, originY);
    }

    // 3. Fixed Wall-Foot Ambient Occlusion Strips hugging N (y=1) and W (x=1) Edges (skip portals!)
    for (let x = 1; x < size - 1; x++) {
        if (isPortalWallGap(zone, x, 0)) continue;
        const elev = getVisualElevationPx(zone, x, 1, true);
        const { sx, sy } = tileCenter(x, 1, originX, originY);
        const quad = getWallFootAoQuad('north', sx, sy, elev);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.20)';
        ctx.beginPath();
        ctx.moveTo(quad[0].x, quad[0].y);
        ctx.lineTo(quad[1].x, quad[1].y);
        ctx.lineTo(quad[2].x, quad[2].y);
        ctx.lineTo(quad[3].x, quad[3].y);
        ctx.closePath();
        ctx.fill();
    }
    for (let y = 1; y < size - 1; y++) {
        if (isPortalWallGap(zone, 0, y)) continue;
        const { sx, sy } = tileCenter(1, y, originX, originY);
        const quad = getWallFootAoQuad('west', sx, sy, 0);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
        ctx.beginPath();
        ctx.moveTo(quad[0].x, quad[0].y);
        ctx.lineTo(quad[1].x, quad[1].y);
        ctx.lineTo(quad[2].x, quad[2].y);
        ctx.lineTo(quad[3].x, quad[3].y);
        ctx.closePath();
        ctx.fill();
    }

    // 3.5 Subtle baked solid-footprint plinth outlines
    for (let i = 0; i < colliders.length; i++) {
        bakeColliderPlinth(ctx, colliders[i], originX, originY, zone);
    }

    // 3.75 Baked Warm/Neon Floor Light Pools BEFORE vertical cutaway walls!
    for (const pool of FLOOR_LIGHT_POOLS[zone]) {
        const pt = tileCenter(pool.x - 0.5, pool.y - 0.5, originX, originY);
        bakeFloorLightPool(ctx, pt.sx, pt.sy, pool.rx, pool.ry, pool.color);
    }

    // 4. Cutaway Perimeter Walls along N (x=1..size-1, y=0) & W (x=0, y=1..size-1) + exact apex miter
    for (let x = 1; x < size; x++) {
        const { sx, sy } = tileCenter(x, 0, originX, originY);
        const gap = Boolean(isPortalWallGap(zone, x, 0));
        drawCutawayWallSegment(ctx, 'north', sx, sy, zone, x, gap);
    }
    for (let y = 1; y < size; y++) {
        const { sx, sy } = tileCenter(0, y, originX, originY);
        const gap = Boolean(isPortalWallGap(zone, 0, y));
        drawCutawayWallSegment(ctx, 'west', sx, sy, zone, y, gap);
    }
    drawWallCornerMiterCap(ctx, originX, originY, zone);

    // 5. Recessed Architectural District Signage flush on wall planes (single source: WALL_FASCIA_SIGNS)
    for (const sign of WALL_FASCIA_SIGNS[zone]) {
        drawWallFasciaSign(
            ctx,
            sign.wall,
            sign.tileCoord,
            originX,
            originY,
            sign.text,
            sign.accent,
            sign.bg,
            sign.signYOffset
        );
    }

    return {
        canvas,
        originX,
        originY,
        width: dims.width,
        height: dims.height,
        scale: dims.scale
    };
}
