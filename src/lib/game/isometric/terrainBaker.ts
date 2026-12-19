// src/lib/game/isometric/terrainBaker.ts
/**
 * Sculpted Diorama Terrain Baker (S6: visual-only elevation at logical z = 0)
 *
 * Key upgrades:
 * - Zero global hard black diamond tile borders between identical tiles.
 * - Crisp nearest-neighbor 16x16 pixel-dithered CanvasPattern textures matching the unicorns.
 * - 4-way neighbor auto-tiling: sunken water rims (-6px inner bank), raised DJ dais & VIP curbs,
 *   and crisp contrasting material trims only where floors meet.
 * - Habbo-style 58px cutaway N/W perimeter walls with framed portal doorways & skewed
 *   architectural district signage (replacing all 8 giant floating billboards).
 * - Sculpted 28px floating-island foundation skirt along SW/SE edges.
 * - Baked static wall AO & warm/neon floor light pools.
 */

import { TILE_WIDTH, TILE_HEIGHT } from './isoMath';
import {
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

export function getStaticFloorPadTop(zone: WorldZone): number {
    return zone === 'casino' ? 156 : 112;
}

interface PatternPalette {
    felt: CanvasPattern | null;
    feltDark: CanvasPattern | null;
    vip: CanvasPattern | null;
    marbleLight: CanvasPattern | null;
    marbleDark: CanvasPattern | null;
    parquetLight: CanvasPattern | null;
    parquetDark: CanvasPattern | null;
    carpetTeal: CanvasPattern | null;
    carpetPurple: CanvasPattern | null;
    grassLush: CanvasPattern | null;
    grassMeadow: CanvasPattern | null;
    stonePath: CanvasPattern | null;
    steelGrid: CanvasPattern | null;
}

function makeDitherPattern(
    hostCtx: CanvasRenderingContext2D,
    base: string,
    dotA: string,
    dotB: string,
    mode: 'checker' | 'grain' | 'plank' | 'brick' | 'grass' = 'checker'
): CanvasPattern | null {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 16;
    const g = c.getContext('2d');
    if (!g) return null;
    g.imageSmoothingEnabled = false;
    g.fillStyle = base;
    g.fillRect(0, 0, 16, 16);

    if (mode === 'checker') {
        g.fillStyle = dotA;
        for (let y = 0; y < 16; y += 2) {
            for (let x = (y / 2) % 2 === 0 ? 0 : 1; x < 16; x += 2) {
                if ((x * 7 + y * 3) % 5 === 0) g.fillRect(x, y, 1, 1);
            }
        }
        g.fillStyle = dotB;
        for (let y = 1; y < 16; y += 4) {
            g.fillRect((y * 5) % 15, y, 1, 1);
        }
    } else if (mode === 'grain') {
        g.fillStyle = dotA;
        g.fillRect(0, 4, 16, 1);
        g.fillRect(2, 11, 12, 1);
        g.fillStyle = dotB;
        g.fillRect(5, 2, 7, 1);
        g.fillRect(1, 14, 10, 1);
    } else if (mode === 'plank') {
        g.fillStyle = dotA;
        g.fillRect(0, 0, 16, 1);
        g.fillRect(0, 8, 16, 1);
        g.fillRect(7, 0, 1, 8);
        g.fillRect(15, 8, 1, 8);
        g.fillStyle = dotB;
        g.fillRect(2, 3, 4, 1);
        g.fillRect(9, 12, 5, 1);
    } else if (mode === 'grass') {
        g.fillStyle = dotA;
        for (let i = 0; i < 18; i++) {
            const x = (i * 5 + 3) % 16;
            const y = (i * 7 + 1) % 16;
            g.fillRect(x, y, 1, 2);
        }
        g.fillStyle = dotB;
        for (let i = 0; i < 8; i++) {
            const x = (i * 9 + 2) % 16;
            const y = (i * 11 + 4) % 16;
            g.fillRect(x, y, 1, 1);
        }
    } else if (mode === 'brick') {
        g.fillStyle = dotA;
        g.fillRect(0, 7, 16, 1);
        g.fillRect(0, 15, 16, 1);
        g.fillRect(7, 0, 1, 7);
        g.fillRect(15, 8, 1, 7);
        g.fillStyle = dotB;
        g.fillRect(1, 1, 2, 2);
        g.fillRect(10, 10, 2, 2);
    }
    return hostCtx.createPattern(c, 'repeat');
}

function buildPatternPalette(ctx: CanvasRenderingContext2D): PatternPalette {
    return {
        felt: makeDitherPattern(ctx, '#681024', '#7a162d', '#540a1b', 'checker'),
        feltDark: makeDitherPattern(ctx, '#5c0d1f', '#6e1428', '#480816', 'checker'),
        vip: makeDitherPattern(ctx, '#9f122d', '#b51837', '#830d24', 'checker'),
        marbleLight: makeDitherPattern(ctx, '#f2ede4', '#ffffff', '#dfd7c8', 'grain'),
        marbleDark: makeDitherPattern(ctx, '#e6dfd3', '#f4efe7', '#d2c9ba', 'grain'),
        parquetLight: makeDitherPattern(ctx, '#b37539', '#8f5926', '#ca8d4e', 'plank'),
        parquetDark: makeDitherPattern(ctx, '#a1662e', '#7e4d1e', '#b97b3e', 'plank'),
        carpetTeal: makeDitherPattern(ctx, '#0c3b42', '#124e57', '#08292e', 'checker'),
        carpetPurple: makeDitherPattern(ctx, '#2f1447', '#3c1b5a', '#230d36', 'checker'),
        grassLush: makeDitherPattern(ctx, '#236e38', '#2e8b48', '#19542a', 'grass'),
        grassMeadow: makeDitherPattern(ctx, '#2d7f44', '#3d9d57', '#216333', 'grass'),
        stonePath: makeDitherPattern(ctx, '#7a7367', '#5e584f', '#9b9384', 'brick'),
        steelGrid: makeDitherPattern(ctx, '#29303b', '#384252', '#1c2129', 'brick')
    };
}

function traceDiamond(ctx: CanvasRenderingContext2D, sx: number, sy: number, inset = 0) {
    const hw = TILE_WIDTH / 2 - inset;
    const hh = TILE_HEIGHT / 2 - inset * 0.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy - hh);
    ctx.lineTo(sx + hw, sy);
    ctx.lineTo(sx, sy + hh);
    ctx.lineTo(sx - hw, sy);
    ctx.closePath();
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

function drawStaticFloorTile(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    type: TileType,
    x: number,
    y: number,
    tiles: number[][],
    size: number,
    pal: PatternPalette,
    zone: WorldZone
) {
    const isAlt = (x + y) % 2 === 0;
    const nTile = getTile(tiles, x, y - 1, size);
    const wTile = getTile(tiles, x - 1, y, size);
    const sTile = getTile(tiles, x, y + 1, size);
    const eTile = getTile(tiles, x + 1, y, size);

    // Visual-only elevation for raised DJ Dais in Casino (y: 1..2, x: 9..14 ONLY!)
    const dais = CLUB_NEON_BOUNDS.dais;
    const isDjDais =
        zone === 'casino' && y >= dais.minY && y <= dais.maxY && x >= dais.minX && x <= dais.maxX;
    const raiseY = isDjDais ? -4 : 0;
    const dy = sy + raiseY;

    // Slight overlap expansion hides sub-pixel seams without drawing black grid lines!
    ctx.save();
    if (type === TileType.WATER) {
        // Sunken water basin (+6px visual depression with recessed N/W inner banks)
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
        traceDiamond(ctx, sx, sy + sink, -0.5);
        ctx.fillStyle = '#0698c9';
        ctx.fill();
        ctx.restore();
        return;
    }

    // Paint crisp glowing riser lips along BOTH SW (y === dais.maxY) AND SE (x === dais.maxX) edges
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

    traceDiamond(ctx, sx, dy, -0.5);
    switch (type) {
        case TileType.CASINO_FELT:
            ctx.fillStyle = (isAlt ? pal.felt : pal.feltDark) || (isAlt ? '#681024' : '#5c0d1f');
            ctx.fill();
            if (isAlt) {
                ctx.strokeStyle = 'rgba(255, 215, 0, 0.16)';
                ctx.lineWidth = 1;
                traceDiamond(ctx, sx, dy, 14);
                ctx.stroke();
            }
            break;
        case TileType.VIP_WALKWAY:
            ctx.fillStyle = pal.vip || '#9f122d';
            ctx.fill();
            // Auto-tiled brass border only on edges where VIP carpet meets a different floor
            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 1.6;
            if (nTile !== TileType.VIP_WALKWAY && nTile !== TileType.WALL_BRICK) {
                ctx.beginPath();
                ctx.moveTo(sx, dy - TILE_HEIGHT / 2 + 2);
                ctx.lineTo(sx + TILE_WIDTH / 2 - 4, dy);
                ctx.stroke();
            }
            if (wTile !== TileType.VIP_WALKWAY && wTile !== TileType.WALL_BRICK) {
                ctx.beginPath();
                ctx.moveTo(sx - TILE_WIDTH / 2 + 4, dy);
                ctx.lineTo(sx, dy - TILE_HEIGHT / 2 + 2);
                ctx.stroke();
            }
            if (sTile !== TileType.VIP_WALKWAY && sTile !== TileType.WALL_BRICK) {
                ctx.beginPath();
                ctx.moveTo(sx - TILE_WIDTH / 2 + 4, dy);
                ctx.lineTo(sx, dy + TILE_HEIGHT / 2 - 2);
                ctx.stroke();
            }
            if (eTile !== TileType.VIP_WALKWAY && eTile !== TileType.WALL_BRICK) {
                ctx.beginPath();
                ctx.moveTo(sx, dy + TILE_HEIGHT / 2 - 2);
                ctx.lineTo(sx + TILE_WIDTH / 2 - 4, dy);
                ctx.stroke();
            }
            break;
        case TileType.GOLD_BORDER:
            ctx.fillStyle = '#201933';
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 215, 0, 0.55)';
            ctx.lineWidth = 1.2;
            traceDiamond(ctx, sx, dy, 4);
            ctx.stroke();
            break;
        case TileType.WOOD_PARQUET:
            ctx.fillStyle = (isAlt ? pal.parquetLight : pal.parquetDark) || '#a66a30';
            ctx.fill();
            break;
        case TileType.MARBLE_WHITE:
            ctx.fillStyle = (isAlt ? pal.marbleLight : pal.marbleDark) || '#ede7dc';
            ctx.fill();
            // Subtle architectural veining border only between alternating marble slabs
            ctx.strokeStyle = isAlt ? 'rgba(255,255,255,0.4)' : 'rgba(180,170,154,0.22)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
            break;
        case TileType.CARPET_TEAL:
            ctx.fillStyle = pal.carpetTeal || '#0c3b42';
            ctx.fill();
            break;
        case TileType.CARPET_PURPLE:
            ctx.fillStyle = pal.carpetPurple || '#2f1447';
            ctx.fill();
            break;
        case TileType.STEEL_GRID:
            ctx.fillStyle = pal.steelGrid || '#29303b';
            ctx.fill();
            break;
        case TileType.GRASS_LUSH:
            ctx.fillStyle = pal.grassLush || '#236e38';
            ctx.fill();
            break;
        case TileType.GRASS_MEADOW:
            ctx.fillStyle = pal.grassMeadow || '#2d7f44';
            ctx.fill();
            break;
        case TileType.FLOWER_PATCH:
            ctx.fillStyle = pal.grassMeadow || '#2a7840';
            ctx.fill();
            // Subtle ground blossom dots directly in baked floor (crisp & zero per-frame cost)
            const fc = ['#ff9ecb', '#ffe082', '#ffffff', '#b3e5fc'];
            ctx.fillStyle = fc[(x * 3 + y * 5) % fc.length];
            ctx.fillRect(Math.round(sx - 9), Math.round(dy - 2), 2, 2);
            ctx.fillStyle = fc[(x + y * 7 + 1) % fc.length];
            ctx.fillRect(Math.round(sx + 6), Math.round(dy + 2), 2, 2);
            ctx.fillStyle = '#53c66c';
            ctx.fillRect(Math.round(sx - 2), Math.round(dy + 4), 2, 1);
            break;
        case TileType.STONE_PATH:
            ctx.fillStyle = pal.stonePath || '#7a7367';
            ctx.fill();
            // Soft outer cobblestone curb only where path touches grass
            ctx.strokeStyle = 'rgba(46, 40, 32, 0.55)';
            ctx.lineWidth = 1.4;
            if (nTile !== TileType.STONE_PATH && nTile !== TileType.WOOD_PARQUET && nTile !== TileType.GOLD_BORDER) {
                ctx.beginPath();
                ctx.moveTo(sx, dy - TILE_HEIGHT / 2 + 1);
                ctx.lineTo(sx + TILE_WIDTH / 2 - 2, dy);
                ctx.stroke();
            }
            if (wTile !== TileType.STONE_PATH && wTile !== TileType.WOOD_PARQUET && wTile !== TileType.GOLD_BORDER) {
                ctx.beginPath();
                ctx.moveTo(sx - TILE_WIDTH / 2 + 2, dy);
                ctx.lineTo(sx, dy - TILE_HEIGHT / 2 + 1);
                ctx.stroke();
            }
            break;
        case TileType.CHECKER_LIGHT:
            ctx.fillStyle = '#14a7c4';
            ctx.fill();
            break;
        case TileType.CHECKER_DARK:
            ctx.fillStyle = '#991a70';
            ctx.fill();
            break;
        case TileType.DICE_SEAT:
            ctx.fillStyle = '#0a2f26';
            ctx.fill();
            break;
        case TileType.ROULETTE_MAT: {
            ctx.fillStyle = '#0a5c36';
            ctx.fill();
            break;
        }
        case TileType.FOREST_PORTAL:
            ctx.fillStyle = '#0e422c';
            ctx.fill();
            break;
        case TileType.MUSEUM_PORTAL:
            ctx.fillStyle = '#2d1647';
            ctx.fill();
            break;
        case TileType.WALL_BRICK:
        default:
            // Perimeter floor seam under wall bases
            ctx.fillStyle = zone === 'museum' ? '#d4cdbf' : zone === 'forest' ? '#1c4d2b' : '#1b142e';
            ctx.fill();
            break;
    }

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
    const topCol =
        zone === 'museum' ? '#e8e2d5' : zone === 'forest' ? '#5c3c24' : '#322654';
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
    const wainscotCol =
        zone === 'museum' ? '#a69c8a' : zone === 'forest' ? '#4a311e' : '#3d1d4d';
    const trimCol =
        zone === 'museum' ? '#d4af37' : zone === 'forest' ? '#69f0ae' : idx % 2 === 0 ? '#00e5ff' : '#ff2a85';

    ctx.save();
    if (isPortalGap) {
        // Low glowing portal threshold lintel marker
        ctx.fillStyle = zone === 'museum' ? '#ffd700' : '#00ff88';
        ctx.globalAlpha = 0.25;
        traceDiamond(ctx, sx, sy, 4);
        ctx.fill();
        ctx.restore();
        return;
    }

    if (edge === 'north') {
        // Inner N wall (runs SW-to-NE along y === 0, facing SE)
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

        // Lower wainscoting band
        ctx.fillStyle = wainscotCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - 14);
        ctx.lineTo(x2, y2 - 14);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        // Glowing neon / brass cornice stripe
        ctx.strokeStyle = trimCol;
        ctx.lineWidth = zone === 'museum' ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h + 8);
        ctx.lineTo(x2, y2 - h + 8);
        ctx.stroke();

        // Subtle pilaster seam
        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        // Wall cap thickness
        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(x1, y1 - h);
        ctx.lineTo(x1 + capH, y1 - h - capH / 2);
        ctx.lineTo(x2 + capH, y2 - h - capH / 2);
        ctx.lineTo(x2, y2 - h);
        ctx.closePath();
        ctx.fill();
    } else {
        // Inner W wall (runs NW-to-SE along x === 0, facing NE)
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
    // True 2:1 isometric plane skew so signage sits flush ON the architecture!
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
    if (c.kind === 'circle' || c.id.includes('pond') || c.id.includes('tree-') || c.id.includes('sakura') || c.id.includes('pine')) {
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

    ctx.save();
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
    ctx.restore();
}

export function bakeStaticZoneFloor(
    zone: WorldZone,
    tiles: number[][],
    colliders: ColliderPrimitive[] = []
): { canvas: HTMLCanvasElement; originX: number; originY: number; width: number; height: number } | null {
    if (typeof document === 'undefined') return null;

    const size = getZoneMapSize(zone);
    const padTop = getStaticFloorPadTop(zone);
    const width = size * TILE_WIDTH + STATIC_FLOOR_PAD_X * 2;
    const height = size * TILE_HEIGHT + padTop + STATIC_FLOOR_PAD_BOTTOM;
    const originX = width / 2;
    const originY = padTop;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;

    const pal = buildPatternPalette(ctx);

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

    // 2. Crisp Pixel-Dithered Floor Diamonds (zero global black grid borders!)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const tileType = tiles[y][x];
            if (!tileType) continue;
            const { sx, sy } = tileCenter(x, y, originX, originY);
            drawStaticFloorTile(ctx, sx, sy, tileType, x, y, tiles, size, pal, zone);
        }
    }

    // 3. Soft Feathered Wall-Foot Ambient Occlusion Strip along Inner N (y=1) and W (x=1) Edges
    ctx.save();
    for (let x = 1; x < size - 1; x++) {
        const elev = getVisualElevationPx(zone, x, 1, true);
        const { sx, sy } = tileCenter(x, 1, originX, originY);
        const topY = sy + elev - TILE_HEIGHT / 2;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.20)';
        ctx.beginPath();
        ctx.moveTo(sx - TILE_WIDTH / 2, sy + elev);
        ctx.lineTo(sx, topY);
        ctx.lineTo(sx + 10, topY + 5);
        ctx.lineTo(sx - TILE_WIDTH / 2 + 10, sy + elev + 5);
        ctx.closePath();
        ctx.fill();
    }
    for (let y = 1; y < size - 1; y++) {
        const { sx, sy } = tileCenter(1, y, originX, originY);
        const topY = sy - TILE_HEIGHT / 2;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
        ctx.beginPath();
        ctx.moveTo(sx, topY);
        ctx.lineTo(sx + TILE_WIDTH / 2, sy);
        ctx.lineTo(sx + TILE_WIDTH / 2 - 10, sy + 5);
        ctx.lineTo(sx - 10, topY + 5);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();

    // 3.5 Subtle baked solid-footprint plinth outlines (communicates walkability clearly!)
    for (let i = 0; i < colliders.length; i++) {
        bakeColliderPlinth(ctx, colliders[i], originX, originY, zone);
    }

    // 4. Habbo-Style Cutaway Perimeter Walls along N (y === 0) & W (x === 0) Edges
    for (let x = 0; x < size; x++) {
        const { sx, sy } = tileCenter(x, 0, originX, originY);
        const gap = Boolean(isPortalWallGap(zone, x, 0));
        drawCutawayWallSegment(ctx, 'north', sx, sy, zone, x, gap);
    }
    for (let y = 0; y < size; y++) {
        const { sx, sy } = tileCenter(0, y, originX, originY);
        const gap = Boolean(isPortalWallGap(zone, 0, y));
        drawCutawayWallSegment(ctx, 'west', sx, sy, zone, y, gap);
    }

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

    // 6. Baked Warm/Neon Floor Light Pools under Hero Zones (single source: FLOOR_LIGHT_POOLS)
    for (const pool of FLOOR_LIGHT_POOLS[zone]) {
        const pt = tileCenter(pool.x - 0.5, pool.y - 0.5, originX, originY);
        bakeFloorLightPool(ctx, pt.sx, pt.sy, pool.rx, pool.ry, pool.color);
    }

    return { canvas, originX, originY, width, height };
}
