// src/lib/game/isometric/worldRenderer.ts
/**
 * Dedicated Isometric World Prop & Dynamic Overlay Renderer
 * Extracted from UwUWorldApp.svelte (~750 LOC shaved!).
 * Features:
 * - Zero `banner_sign` floating billboards (replaced by architectural wall fascia).
 * - Crisp nearest-neighbor sprites from the packed pixel-voxel atlas (`atlas.webp`).
 * - Pre-baked 2-layer ground shadow stamps (`drawIsoShadow`).
 * - Derived `glowAnchorY` / `labelAnchorY` anchors directly from `atlas.json`
 *   (fixes mid-pole lamp glow bug!).
 * - Canopy-fade occlusion: tall trees fade to alpha 0.42 when local player walks behind.
 */

import { gridToScreen, calculateDepth, gridDistance, snapPx } from './isoMath';
import { drawIsoObjectSprite, drawIsoShadow, getAtlasFrame } from './isoAssetLoader';
import { drawCachedGlow } from './atmosphere';
import { CLUB_NEON_BOUNDS, FOREST_STATIONS, getVisualElevationPx } from './stationRegistry';
import type { WorldObject, WorldZone } from './worldMap';
import { ROULETTE_SECTORS } from '../activities/rouletteGame';
import type { ArtworkItem } from '../activities/museumArt';
import type { WishLanternRecord } from '../economy/worldEconomy';

export interface ArcadeChampionBadge {
    username: string;
    avatarUrl: string;
    score: number;
}

export interface ScreenRect {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface WorldRenderContext {
    zone: WorldZone;
    cameraX: number;
    cameraY: number;
    canvasWidth: number;
    canvasHeight: number;
    dpr?: number;
    deltaSec?: number;
    localX: number;
    localY: number;
    localDepth: number;
    localScreenX?: number;
    localScreenY?: number;
    hoveredObjectId?: string | null;
    dicePhase: string;
    diceLastRollTs: number;
    diceTableDice: [number, number];
    rouletteAngle: number;
    isSlotSpinning: boolean;
    crashPhase: string;
    crashMultiplier: number;
    minesPhase: string;
    persistentGraffitiCanvas: HTMLCanvasElement | null;
    wishLanterns: WishLanternRecord[];
    openDojoPvpCount?: number;
    musicBeatEnergy?: number;
    musicBins?: Uint8Array | null;
    neonDropActive?: boolean;
    activeDjUser?: string;
    clubHype?: number;
    clubShockwaveAgeMs?: number;
    arcadeChampions?: {
        snake?: ArcadeChampionBadge | null;
        breaker?: ArcadeChampionBadge | null;
        coin?: ArcadeChampionBadge | null;
    };
    museumSpots: Record<number, ArtworkItem | undefined>;
    isValidArtworkItem: (art: any) => boolean;
    getCachedPedestalArtworkCanvas: (art: ArtworkItem) => HTMLCanvasElement | null;
    getCachedAvatarImage: (url: string) => HTMLImageElement | HTMLCanvasElement | null;
}

export function drawIsoPrism(
    ctx: CanvasRenderingContext2D,
    rx: number,
    ry: number,
    h: number,
    topColor: string,
    leftColor: string,
    rightColor: string,
    strokeColor = 'rgba(255,215,0,0.5)'
) {
    ctx.fillStyle = leftColor;
    ctx.beginPath();
    ctx.moveTo(-rx, -h);
    ctx.lineTo(0, ry - h);
    ctx.lineTo(0, ry);
    ctx.lineTo(-rx, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = rightColor;
    ctx.beginPath();
    ctx.moveTo(rx, -h);
    ctx.lineTo(0, ry - h);
    ctx.lineTo(0, ry);
    ctx.lineTo(rx, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo(0, -ry - h);
    ctx.lineTo(rx, -h);
    ctx.lineTo(0, ry - h);
    ctx.lineTo(-rx, -h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
}

const propFadeAlphas = new Map<string, number>();

export function clearPropFadeCache() {
    propFadeAlphas.clear();
}

export function getPropFadeAlpha(objId: string): number {
    return propFadeAlphas.get(objId) ?? 1;
}

function getAtlasKeyForObject(obj: WorldObject, zone: WorldZone): string | null {
    switch (obj.type) {
        case 'dice_table': return 'dice_table';
        case 'roulette_wheel': return 'roulette_table';
        case 'blackjack_table': return 'blackjack_table';
        case 'slot_machine': return 'slot_machine';
        case 'crash_rocket': return 'crash_launchpad';
        case 'fountain': return 'fountain_round';
        case 'dj_booth': return 'dj_booth';
        case 'club_speaker': return 'club_speaker';
        case 'street_lamp': return zone === 'forest' ? 'lantern_sakura' : 'street_lamp_casino';
        case 'palm_tree': return Math.floor(obj.x + obj.y) % 2 === 0 ? 'tree_palm_1' : 'tree_palm_2';
        case 'pine_tree': return Math.abs(Math.floor(obj.x * 3 + obj.y * 5)) % 2 === 0 ? 'tree_pine_tall' : 'tree_pine_round';
        case 'sakura_tree': return Math.abs(Math.floor(obj.x * 7 + obj.y * 3)) % 2 === 0 ? 'tree_sakura_1' : 'tree_sakura_2';
        case 'campfire_pit': return 'campfire_stones';
        case 'log_bench': {
            const cx = FOREST_STATIONS.campfire.x;
            const cy = FOREST_STATIONS.campfire.y;
            const isNE = (obj.x < cx && obj.y < cy) || (obj.x > cx && obj.y > cy);
            return isNE ? 'log_seat_nw' : 'log_seat_ne';
        }
        case 'picnic_table': return 'sakura_duel_table';
        case 'koi_dock': return 'bridge_wood';
        case 'firefly_shrine': return 'shrine_torii';
        case 'sofa': return obj.x <= 2.5 ? 'sofa_vip_ne' : obj.id.endsWith('2') ? 'sofa_vip_se' : 'sofa_vip_ne';
        case 'bar_counter': return 'bar_counter';
        case 'vip_pillar': return 'vip_pillar';
        case 'museum_column': return 'museum_column';
        case 'camp_tent': return 'tent_open';
        case 'canoe_prop': return 'canoe';
        case 'arcade_cabinet':
            return obj.id.endsWith('3')
                ? 'arcade_cabinet_3'
                : obj.id.endsWith('2')
                  ? 'arcade_cabinet_2'
                  : 'arcade_cabinet_1';
        case 'mines_table': return 'mines_table';
        case 'museum_pedestal': return 'museum_pedestal';
        default: return null;
    }
}

/**
 * Single source of truth for screen-space prop visual bounds used identically by
 * G3 occlusion fading and K7 interactive screen-space picking.
 */
export function getPropVisualRect(
    obj: WorldObject,
    sx: number,
    sy: number,
    zone: WorldZone,
    hasArtwork = false
): ScreenRect {
    if (obj.type === 'graffiti_wall') {
        return { left: sx - 54, right: sx + 54, top: sy - 102, bottom: sy + 4 };
    }
    if (obj.type === 'koi_dock') {
        return { left: sx - 36, right: sx + 36, top: sy - 38, bottom: sy + 20 };
    }
    if (obj.type === 'museum_pedestal') {
        const f = getAtlasFrame('museum_pedestal');
        const drawW = f?.drawW ?? 64;
        const gOff = f?.groundOffsetY ?? 14;
        const drawH = f?.drawH ?? 60;
        return {
            left: sx - Math.max(drawW / 2, hasArtwork ? 30 : 0),
            right: sx + Math.max(drawW / 2, hasArtwork ? 30 : 0),
            top: hasArtwork ? sy - 86 : sy + gOff - drawH,
            bottom: sy + gOff
        };
    }
    if (obj.type === 'campfire_pit') {
        return { left: sx - 24, right: sx + 24, top: sy - 32, bottom: sy + 10 };
    }
    if (obj.type === 'canoe_prop') {
        return { left: sx - 25, right: sx + 25, top: sy - 28, bottom: sy + 10 };
    }
    const key = getAtlasKeyForObject(obj, zone);
    const f = key ? getAtlasFrame(key) : undefined;
    if (f) {
        return {
            left: sx - f.drawW / 2,
            right: sx + f.drawW / 2,
            top: sy + f.groundOffsetY - f.drawH,
            bottom: sy + f.groundOffsetY
        };
    }
    return { left: sx - 32, right: sx + 32, top: sy - 56, bottom: sy + 16 };
}

function getPropOcclusionAlpha(
    obj: WorldObject,
    sx: number,
    sy: number,
    rctx: WorldRenderContext,
    hasArtwork = false
): number {
    if (obj.renderLayer === 'floor_prop') return 1;
    const rect = getPropVisualRect(obj, sx, sy, rctx.zone, hasArtwork);
    const heightAboveAnchor = sy - rect.top;
    if (heightAboveAnchor < 52) return 1;

    const objDepth = calculateDepth(obj.x, obj.y, obj.z || 0, obj.depthOffset || 0);
    let target = 1;
    if (objDepth > rctx.localDepth && rctx.localScreenX !== undefined && rctx.localScreenY !== undefined) {
        const pL = rctx.localScreenX - 20;
        const pR = rctx.localScreenX + 20;
        const pT = rctx.localScreenY - 60;
        const pB = rctx.localScreenY + 4;
        if (rect.right > pL && rect.left < pR && rect.bottom - 6 > pT && rect.top < pB) {
            target = 0.36;
        }
    }

    const prev = propFadeAlphas.get(obj.id) ?? 1;
    const dt = Math.max(0.001, rctx.deltaSec ?? 1 / 60);
    const k = 1 - Math.exp(-dt * 14);
    let next = prev + (target - prev) * k;
    if (target === 1 && next > 0.99) next = 1;
    if (next === 1) propFadeAlphas.delete(obj.id);
    else propFadeAlphas.set(obj.id, next);
    return next;
}

/**
 * Post-entity additive laser light sweep fanning SW straight down across all 40 Club Neon dancefloor tiles.
 */
export function drawClubNeonDropLasers(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    rctx: WorldRenderContext
) {
    if (rctx.zone !== 'casino' || !rctx.neonDropActive) return;
    const dj = CLUB_NEON_BOUNDS.djCenter;
    const elev = getVisualElevationPx('casino', dj.x, dj.y, false);
    const sc = gridToScreen(dj.x, dj.y, 0, rctx.cameraX, rctx.cameraY, rctx.canvasWidth, rctx.canvasHeight);
    const ox = snapPx(sc.x, rctx.dpr ?? 1);
    const oy = snapPx(sc.y + elev - 58, rctx.dpr ?? 1);

    const beamColors = [
        'rgba(0, 255, 255, 0.16)',
        'rgba(255, 0, 170, 0.16)',
        'rgba(253, 224, 71, 0.14)',
        'rgba(168, 85, 247, 0.16)'
    ];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
        // +Math.PI * 0.72 (~2.26 rad) sweeps SW directly across the dancefloor center (12.0, 5.5)
        const ang = Math.PI * 0.72 + (i - 1.5) * 0.24 + Math.sin(timeMs / 240 + i * 1.1) * 0.16;
        const len = 210;
        const xEnd = ox + Math.cos(ang) * len;
        const yEnd = oy + Math.sin(ang) * len;
        ctx.fillStyle = beamColors[i];
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(xEnd - 22, yEnd - 12);
        ctx.lineTo(xEnd + 22, yEnd + 12);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();
}

/**
 * Layer-1 vertical lantern post for `forest-koi-dock` (deck draws in Layer 0 floor_prop pass).
 */
export function drawKoiDockLanternPost(
    ctx: CanvasRenderingContext2D,
    obj: WorldObject,
    rctx: WorldRenderContext
) {
    const sc = gridToScreen(obj.x, obj.y, 0, rctx.cameraX, rctx.cameraY, rctx.canvasWidth, rctx.canvasHeight);
    const sx = snapPx(sc.x, rctx.dpr ?? 1);
    const sy = snapPx(sc.y, rctx.dpr ?? 1);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = '#5c3818';
    ctx.fillRect(-18, -30, 3, 22);
    drawCachedGlow(ctx, 'gold', -16.5, -31, 14, 14, 0.6);
    ctx.fillStyle = '#ffe082';
    ctx.fillRect(-19, -34, 5, 6);
    ctx.restore();
}

export function drawWorldObject(
    ctx: CanvasRenderingContext2D,
    obj: WorldObject,
    timeMs: number,
    rctx: WorldRenderContext
) {
    const screen = gridToScreen(obj.x, obj.y, 0, rctx.cameraX, rctx.cameraY, rctx.canvasWidth, rctx.canvasHeight);
    const elevPx = getVisualElevationPx(rctx.zone, obj.x, obj.y, false);
    const sx = snapPx(screen.x, rctx.dpr ?? 1);
    const sy = snapPx(screen.y + elevPx, rctx.dpr ?? 1);

    const hasArtwork =
        obj.type === 'museum_pedestal' &&
        Boolean(rctx.museumSpots[obj.data?.spotNumber || 1] && rctx.isValidArtworkItem(rctx.museumSpots[obj.data?.spotNumber || 1]));
    const fadeAlpha = getPropOcclusionAlpha(obj, sx, sy, rctx, hasArtwork);

    ctx.save();
    ctx.translate(sx, sy);
    if (fadeAlpha < 1) ctx.globalAlpha = fadeAlpha;

    switch (obj.type) {
        case 'dice_table': {
            const f = getAtlasFrame('dice_table');
            const s = f ? f.drawW / 85 : 1;
            drawIsoShadow(ctx, 'shadow_md', 0, 5, 0.72);
            if (!drawIsoObjectSprite(ctx, 'dice_table', 0, 0)) {
                drawIsoPrism(ctx, 26, 13, 17, '#0c7b45', '#4e2612', '#32170a', '#ffd700');
            }
            const isRolling =
                rctx.dicePhase.startsWith('round') && performance.now() - rctx.diceLastRollTs < 900;
            const bounce = isRolling ? Math.abs(Math.sin(timeMs / 45)) * 10 : 0;
            const d1 = isRolling ? (Math.floor(timeMs / 60) % 6) + 1 : rctx.diceTableDice[0];
            const d2 = isRolling ? ((Math.floor(timeMs / 60) + 3) % 6) + 1 : rctx.diceTableDice[1];
            const dy = Math.round(-34 * s);
            const sz = Math.round(9 * s);
            const x1 = Math.round(-10 * s);
            const x2 = Math.round(2 * s);

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x1, dy - bounce, sz, sz);
            ctx.strokeStyle = '#aa0000';
            ctx.strokeRect(x1, dy - bounce, sz, sz);
            ctx.fillStyle = '#cc0000';
            ctx.font = 'bold 7px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(String(d1), x1 + sz / 2, dy + sz - 2.5 - bounce);

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x2, dy - bounce * 0.8, sz, sz);
            ctx.strokeRect(x2, dy - bounce * 0.8, sz, sz);
            ctx.fillStyle = '#cc0000';
            ctx.fillText(String(d2), x2 + sz / 2, dy + sz - 2.5 - bounce * 0.8);
            break;
        }

        case 'roulette_wheel': {
            const f = getAtlasFrame('roulette_table');
            const s = f ? f.drawW / 81 : 1;
            const wy = Math.round(-30 * s);
            const wr = Math.round(24 * s);
            drawIsoShadow(ctx, 'shadow_md', 0, 5, 0.72);
            if (!drawIsoObjectSprite(ctx, 'roulette_table', 0, 0)) {
                drawIsoPrism(ctx, 25, 12.5, 16, '#2b1309', '#6e3315', '#401b0a', '#ffd700');
            }

            ctx.save();
            ctx.translate(0, wy);
            ctx.scale(1, 0.5);
            ctx.rotate(rctx.rouletteAngle);
            const sectors = ROULETTE_SECTORS.length;
            for (let i = 0; i < sectors; i++) {
                ctx.fillStyle = ROULETTE_SECTORS[i].color;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.arc(0, 0, wr, (i * Math.PI * 2) / sectors, ((i + 1) * Math.PI * 2) / sectors);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = '#111111';
                ctx.lineWidth = 1;
                ctx.stroke();
            }
            ctx.restore();

            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(0, wy, wr, wr * 0.5, 0, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#ffff00';
            ctx.beginPath();
            ctx.moveTo(0, wy - Math.round(10 * s));
            ctx.lineTo(-4, wy - Math.round(16 * s));
            ctx.lineTo(4, wy - Math.round(16 * s));
            ctx.closePath();
            ctx.fill();

            ctx.fillStyle = '#ffd700';
            ctx.beginPath();
            ctx.ellipse(0, wy - 1, Math.round(5 * s), Math.round(3 * s), 0, 0, Math.PI * 2);
            ctx.fill();
            break;
        }

        case 'blackjack_table': {
            const f = getAtlasFrame('blackjack_table');
            const s = f ? f.drawW / 85 : 1;
            drawIsoShadow(ctx, 'shadow_md', 0, 5, 0.72);
            if (!drawIsoObjectSprite(ctx, 'blackjack_table', 0, 0)) {
                drawIsoPrism(ctx, 25, 12.5, 16, '#0c547e', '#3b1e11', '#241209', '#00e5ff');
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(Math.round(-10 * s), Math.round(-33 * s), Math.round(7 * s), Math.round(9 * s));
            ctx.fillRect(Math.round(2 * s), Math.round(-33 * s), Math.round(7 * s), Math.round(9 * s));
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#ffd700';
            ctx.textAlign = 'center';
            ctx.fillText('21', 0, Math.round(-40 * s));
            break;
        }

        case 'slot_machine': {
            const f = getAtlasFrame('slot_machine');
            const s = f ? f.drawW / 54 : 1;
            drawIsoShadow(ctx, 'shadow_sm', 0, 4, 0.72);
            if (!drawIsoObjectSprite(ctx, 'slot_machine', 0, 0)) {
                drawIsoPrism(ctx, 14, 7, 36, '#ffd700', '#2a1442', '#1a0b2e', '#ffd700');
            }
            // Live animated 3-reel glass overlay inside the cabinet bezel
            ctx.fillStyle = '#090616';
            ctx.fillRect(Math.round(-10 * s), Math.round(-49 * s), Math.round(20 * s), Math.round(12 * s));
            const reelColors = ['#ff2a6d', '#00e5ff', '#ffd700', '#00ff88'];
            const reelShift = rctx.isSlotSpinning ? Math.floor(timeMs / 80) : 0;
            for (let r = 0; r < 3; r++) {
                ctx.fillStyle = reelColors[(r + reelShift) % reelColors.length];
                ctx.fillRect((-7.5 + r * 6) * s, -46 * s, 4.5 * s, 6 * s);
            }
            const flash = Math.floor(timeMs / 200) % 2 === 0;
            const glowY = f?.glowAnchorY ?? -56;
            drawCachedGlow(ctx, flash ? 'magenta' : 'gold', 0, glowY, 12, 12, 0.55);
            ctx.fillStyle = flash ? '#ff0055' : '#ffff00';
            ctx.beginPath();
            ctx.arc(0, glowY, 3.5, 0, Math.PI * 2);
            ctx.fill();
            break;
        }

        case 'crash_rocket': {
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'crash_launchpad', 0, 0)) {
                drawIsoPrism(ctx, 26, 13, 22, '#231b3d', '#19122e', '#0f0a1d', '#00e5ff');
            }
            const lift = rctx.crashPhase === 'flying' ? Math.min(34, (rctx.crashMultiplier - 1) * 10) : 0;
            const ry = -34 - lift;
            drawCachedGlow(ctx, rctx.crashPhase === 'crashed' ? 'warmOrange' : 'cyan', 0, ry, 20, 20, 0.6);

            const flicker = Math.sin(timeMs / 55) * 3;
            ctx.fillStyle = rctx.crashPhase === 'crashed' ? '#ff5722' : '#00e5ff';
            ctx.beginPath();
            ctx.moveTo(-4, ry + 6);
            ctx.lineTo(4, ry + 6);
            ctx.lineTo(0, ry + 15 + flicker);
            ctx.closePath();
            ctx.fill();

            ctx.fillStyle = '#e2e8f0';
            ctx.beginPath();
            ctx.moveTo(0, ry - 14);
            ctx.lineTo(6, ry + 5);
            ctx.lineTo(-6, ry + 5);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#ff1744';
            ctx.fillRect(-2, ry - 5, 4, 4);

            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#00ff88';
            ctx.textAlign = 'center';
            ctx.fillText('CRASH', 0, -14);
            break;
        }

        case 'graffiti_wall': {
            // Mounted flush on West cutaway wall (parallel to x=0, skew -0.5, exact 2× integer 48x32 -> 96x64!)
            ctx.save();
            ctx.transform(1, -0.5, 0, 1, 0, -56);
            // Sleek neon wall-mount brackets flush above wall base (-20 > -16 bottom rim)
            ctx.fillStyle = '#1c222b';
            ctx.fillRect(-44, -40, 6, 4);
            ctx.fillRect(38, -40, 6, 4);
            ctx.fillRect(-44, 36, 6, 4);
            ctx.fillRect(38, 36, 6, 4);
            ctx.fillStyle = '#181c26';
            ctx.fillRect(-52, -36, 104, 72);
            ctx.fillStyle = '#090418';
            ctx.fillRect(-50, -34, 100, 68);
            ctx.strokeStyle = '#ff00aa';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(-50, -34, 100, 68);
            if (rctx.persistentGraffitiCanvas) {
                ctx.save();
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(rctx.persistentGraffitiCanvas, -48, -32, 96, 64);
                ctx.restore();
            }
            ctx.fillStyle = '#00ffff';
            ctx.fillRect(-48, -37, 96, 2);
            ctx.restore();

            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#00ffff';
            ctx.textAlign = 'center';
            ctx.fillText('🎨 GRAFFITI [E]', 0, -98);
            break;
        }

        case 'fountain': {
            const f = getAtlasFrame('fountain_round');
            const s = f ? f.drawW / 139 : 1;
            const sy0 = f?.glowAnchorY ?? -49;
            drawIsoShadow(ctx, 'shadow_xl', 0, 8, 0.68);
            if (!drawIsoObjectSprite(ctx, 'fountain_round', 0, 0)) {
                ctx.fillStyle = '#5c6470';
                ctx.beginPath();
                ctx.ellipse(0, 0, 42, 21, 0, 0, Math.PI * 2);
                ctx.fill();
            }
            const spray = Math.sin(timeMs / 150) * 5;
            ctx.strokeStyle = 'rgba(200, 248, 255, 0.88)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(0, sy0);
            ctx.quadraticCurveTo(-24 * s, sy0 - 22 * s + spray, -36 * s, sy0 + 32 * s);
            ctx.moveTo(0, sy0);
            ctx.quadraticCurveTo(24 * s, sy0 - 22 * s + spray, 36 * s, sy0 + 32 * s);
            ctx.moveTo(0, sy0);
            ctx.quadraticCurveTo(0, sy0 - 28 * s - spray, 0, sy0 + 28 * s);
            ctx.stroke();
            break;
        }

        case 'dj_booth': {
            const beat = Math.max(0, Math.min(1, rctx.musicBeatEnergy ?? 0));
            const neonDrop = Boolean(rctx.neonDropActive);
            const bins = rctx.musicBins;
            const shockAge = rctx.clubShockwaveAgeMs ?? -1;

            if (shockAge >= 0 && shockAge < 750) {
                const p = shockAge / 750;
                ctx.save();
                ctx.globalAlpha = (1 - p) * 0.85;
                ctx.strokeStyle = neonDrop ? '#fde047' : '#00ffff';
                ctx.lineWidth = Math.max(1.2, 4 * (1 - p));
                ctx.beginPath();
                ctx.ellipse(0, 0, 34 + p * 120, 17 + p * 60, 0, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
            }

            drawIsoShadow(ctx, 'shadow_xl', 0, 6, 0.68);
            if (!drawIsoObjectSprite(ctx, 'dj_booth', 0, 0)) {
                drawIsoPrism(ctx, 44, 20, 26, '#18182c', '#101020', '#0a0a16', '#00ffff');
            }

            // Live equalizer bars driven by real AudioHub FFT bins (kick centered on bin 0!)
            const eqBinMap = [0, 1, 2, 4, 8, 16, 32];
            for (let b = -6; b <= 6; b++) {
                const idx = Math.min((bins?.length ?? 1) - 1, eqBinMap[Math.abs(b)] ?? 0);
                const binVal = bins && bins.length > 0 ? bins[idx] / 255 : 0;
                const bh =
                    binVal > 0.02
                        ? 3 + binVal * 19
                        : 3 + Math.abs(Math.sin(timeMs / 260 + b * 0.9)) * 7;
                ctx.fillStyle = neonDrop
                    ? b % 2 === 0
                        ? '#fde047'
                        : '#ff00aa'
                    : b % 2 === 0
                      ? '#00ffff'
                      : '#ff00aa';
                ctx.fillRect(b * 6 - 2, -16 - bh, 4, bh);
            }

            const glowY = getAtlasFrame('dj_booth')?.glowAnchorY ?? -64;
            const haloAlpha = neonDrop ? 0.85 : 0.36 + beat * 0.38;
            drawCachedGlow(ctx, 'cyan', -26, glowY, 22 + beat * 8, 16 + beat * 5, haloAlpha);
            drawCachedGlow(ctx, 'magenta', 26, glowY, 22 + beat * 8, 16 + beat * 5, haloAlpha);

            ctx.font = 'bold 8px monospace';
            ctx.textAlign = 'center';
            const labelY = getAtlasFrame('dj_booth')?.labelAnchorY ?? -74;
            if (neonDrop) {
                ctx.fillStyle = '#fde047';
                ctx.fillText('⚡ NEON DROP LIVE! [E]', 0, labelY);
            } else if (rctx.activeDjUser) {
                ctx.fillStyle = '#00ffff';
                ctx.fillText(
                    `🎧 DJ @${rctx.activeDjUser} • 🔥${Math.round(rctx.clubHype ?? 0)}% [E]`,
                    0,
                    labelY
                );
            } else {
                ctx.fillStyle = '#00ffff';
                ctx.fillText('🪩 CLUB NEON DJ [E]', 0, labelY);
            }
            break;
        }

        case 'club_speaker': {
            const beat = Math.max(0, Math.min(1, rctx.musicBeatEnergy ?? 0));
            const neonDrop = Boolean(rctx.neonDropActive);
            drawIsoShadow(ctx, 'shadow_sm', 0, 4);
            if (beat > 0.25 || neonDrop) {
                drawCachedGlow(
                    ctx,
                    neonDrop ? 'magenta' : 'cyan',
                    0,
                    -22,
                    22 + beat * 12,
                    16 + beat * 8,
                    neonDrop ? 0.65 : beat * 0.55
                );
            }
            ctx.save();
            const hop = -beat * 2.5;
            const sc = 1 + beat * 0.055;
            ctx.translate(0, hop);
            ctx.scale(sc, sc);
            drawIsoObjectSprite(ctx, 'club_speaker', 0, 0);
            ctx.restore();
            break;
        }

        case 'street_lamp': {
            const lampKey = rctx.zone === 'forest' ? 'lantern_sakura' : 'street_lamp_casino';
            const glowY = getAtlasFrame(lampKey)?.glowAnchorY ?? (rctx.zone === 'forest' ? -56 : -82);
            drawCachedGlow(ctx, 'gold', 0, 0, 40, 20, 0.36);
            if (!drawIsoObjectSprite(ctx, lampKey, 0, 0)) {
                ctx.fillStyle = '#222222';
                ctx.fillRect(-2, -48, 4, 48);
            }
            if (lampKey === 'street_lamp_casino') {
                // Twin globes aligned directly on the baked double crossbar
                drawCachedGlow(ctx, 'gold', -14, glowY, 15, 15, 0.65);
                drawCachedGlow(ctx, 'gold', 14, glowY, 15, 15, 0.65);
            } else {
                drawCachedGlow(ctx, 'gold', 0, glowY, 18, 18, 0.72);
            }
            break;
        }

        case 'palm_tree': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4, 0.65);
            const key = Math.floor(obj.x + obj.y) % 2 === 0 ? 'tree_palm_1' : 'tree_palm_2';
            drawIsoObjectSprite(ctx, key, 0, 0);
            break;
        }

        case 'pine_tree': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4, 0.65);
            const key = Math.abs(Math.floor(obj.x * 3 + obj.y * 5)) % 2 === 0 ? 'tree_pine_tall' : 'tree_pine_round';
            drawIsoObjectSprite(ctx, key, 0, 0);
            break;
        }

        case 'sakura_tree': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4, 0.65);
            const key = Math.abs(Math.floor(obj.x * 7 + obj.y * 3)) % 2 === 0 ? 'tree_sakura_1' : 'tree_sakura_2';
            drawIsoObjectSprite(ctx, key, 0, 0);
            // Drifting blossom petals scaled to rescaled Sakura canopy
            const sf = (getAtlasFrame(key)?.drawW ?? 75) / 88;
            const pPhase = timeMs / 650 + obj.x * 2.1;
            ctx.fillStyle = 'rgba(255, 182, 210, 0.88)';
            ctx.beginPath();
            ctx.arc(Math.sin(pPhase) * 20 * sf, -34 * sf + ((timeMs / 45 + obj.y * 10) % (28 * sf)), 2, 0, Math.PI * 2);
            ctx.arc(Math.cos(pPhase * 0.8) * 18 * sf, -46 * sf + ((timeMs / 55 + obj.x * 12) % (30 * sf)), 1.8, 0, Math.PI * 2);
            ctx.fill();
            break;
        }

        case 'campfire_pit': {
            drawCachedGlow(ctx, 'warmOrange', 0, 0, 68, 34, 0.54);
            drawIsoObjectSprite(ctx, 'campfire_stones', 0, 0);
            drawIsoObjectSprite(ctx, 'campfire_logs', 0, -2);
            const flicker = Math.sin(timeMs / 90) * 4;
            ctx.fillStyle = 'rgba(255, 85, 0, 0.9)';
            ctx.beginPath();
            ctx.moveTo(0, -32 + flicker);
            ctx.lineTo(12, -5);
            ctx.lineTo(-12, -5);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = 'rgba(255, 215, 40, 0.95)';
            ctx.beginPath();
            ctx.moveTo(0, -22 - flicker * 0.6);
            ctx.lineTo(6.5, -6);
            ctx.lineTo(-6.5, -6);
            ctx.closePath();
            ctx.fill();
            break;
        }

        case 'log_bench': {
            drawIsoShadow(ctx, 'shadow_sm', 0, 4, 0.65);
            const cx = FOREST_STATIONS.campfire.x;
            const cy = FOREST_STATIONS.campfire.y;
            const isNE = (obj.x < cx && obj.y < cy) || (obj.x > cx && obj.y > cy);
            if (!drawIsoObjectSprite(ctx, isNE ? 'log_seat_nw' : 'log_seat_ne', 0, 0)) {
                drawIsoPrism(ctx, 20, 9, 10, '#754724', '#593418', '#3d220e', '#a66c38');
            }
            break;
        }

        case 'picnic_table': {
            // Sakura Duel Dojo lacquered table (replaces out-of-place cloth table!)
            const hasLivePvp = (rctx.openDojoPvpCount ?? 0) > 0;
            const f = getAtlasFrame('sakura_duel_table');
            const s = f ? f.drawW / 85 : 1;
            drawIsoShadow(ctx, 'shadow_md', 0, 5, 0.72);
            if (!drawIsoObjectSprite(ctx, 'sakura_duel_table', 0, 0)) {
                drawIsoPrism(ctx, 25, 12.5, 14, '#a81f2d', '#5c1018', '#3a090e', '#ffd700');
            }
            const glowY = f?.glowAnchorY ?? -38;
            if (hasLivePvp) {
                const beaconPulse = 0.55 + 0.3 * Math.sin(timeMs / 180);
                drawCachedGlow(ctx, 'magenta', 0, glowY - 6, 30, 18, beaconPulse);
            }
            drawCachedGlow(ctx, 'warmOrange', -Math.round(24 * s), glowY, 12, 12, hasLivePvp ? 0.72 : 0.45);
            drawCachedGlow(ctx, 'magenta', Math.round(24 * s), glowY, 12, 12, hasLivePvp ? 0.72 : 0.45);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = hasLivePvp ? '#fde047' : '#ff9ecb';
            ctx.textAlign = 'center';
            ctx.fillText(
                hasLivePvp ? '⚔️ LIVE PVP DUEL! [E]' : '⚔️ DUEL DOJO [E]',
                0,
                f?.labelAnchorY ?? -56
            );
            break;
        }

        case 'koi_dock': {
            // Layer-0 deck planks only; vertical lantern post draws in Layer-1 via drawKoiDockLanternPost()
            if (!drawIsoObjectSprite(ctx, 'bridge_wood', 0, 4)) {
                drawIsoPrism(ctx, 28, 14, 10, '#8c5828', '#69401a', '#4d2d10', '#b87a40');
            }
            break;
        }

        case 'firefly_shrine': {
            const pulse = 0.55 + Math.sin(timeMs / 220) * 0.35;
            drawCachedGlow(ctx, 'emerald', 0, 0, 54, 26, 0.52 * pulse);
            if (!drawIsoObjectSprite(ctx, 'shrine_torii', 0, 0)) {
                drawIsoPrism(ctx, 22, 11, 32, '#dc2626', '#991b1b', '#7f1d1d', '#ffd700');
            }
            for (let f = 0; f < 4; f++) {
                const ang = timeMs / 420 + (f * Math.PI) / 2;
                ctx.fillStyle = '#ccff66';
                ctx.beginPath();
                ctx.arc(Math.cos(ang) * 24, -36 + Math.sin(ang * 1.5) * 10, 2.5, 0, Math.PI * 2);
                ctx.fill();
            }
            const visibleLanterns = rctx.wishLanterns.slice(0, 7);
            const palette: Record<string, string> = {
                gold: '#ffd54f',
                sakura: '#ff80ab',
                cyan: '#4dd0e1',
                emerald: '#69f0ae',
                violet: '#b388ff'
            };
            for (let i = 0; i < visibleLanterns.length; i++) {
                const l = visibleLanterns[i];
                const ang = (i / Math.max(1, visibleLanterns.length)) * Math.PI * 2 + timeMs / 2800;
                const lx = Math.cos(ang) * (30 + (i % 2) * 14);
                const ly = -64 - (i % 3) * 13 + Math.sin(timeMs / 480 + i) * 4;
                const col = palette[l.color] || '#ffd54f';
                const glowKey =
                    l.color === 'cyan'
                        ? 'cyan'
                        : l.color === 'emerald'
                          ? 'emerald'
                          : l.color === 'sakura'
                            ? 'magenta'
                            : l.color === 'violet'
                              ? 'violet'
                              : 'gold';
                drawCachedGlow(ctx, glowKey, lx, ly, 12, 12, 0.72);
                ctx.fillStyle = col;
                ctx.fillRect(lx - 4, ly - 5, 8, 10);
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 0.8;
                ctx.strokeRect(lx - 4, ly - 5, 8, 10);
            }
            ctx.font = 'bold 9px monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = '#ffe082';
            ctx.fillText(`🏮 ${rctx.wishLanterns.length} WISHES [E]`, 0, getAtlasFrame('shrine_torii')?.labelAnchorY ?? -102);
            break;
        }

        case 'sofa': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4, 0.68);
            // West-wall VIP sofas both face SE into the club
            const key = obj.x <= 2.5 ? 'sofa_vip_ne' : obj.id.endsWith('2') ? 'sofa_vip_se' : 'sofa_vip_ne';
            if (!drawIsoObjectSprite(ctx, key, 0, 0)) {
                drawIsoPrism(ctx, 22, 11, 16, '#a81a4b', '#7d1238', '#520b24', '#ffd700');
            }
            break;
        }

        case 'bar_counter': {
            const f = getAtlasFrame('bar_counter');
            const isHov = rctx.hoveredObjectId === obj.id;
            const pulse = 0.55 + 0.35 * Math.sin(timeMs / 260);
            drawIsoShadow(ctx, 'shadow_md', 0, 5, 0.72);
            drawCachedGlow(ctx, isHov ? 'cyan' : 'magenta', 0, f?.glowAnchorY ?? -24, 34, 18, isHov ? 0.68 : 0.42 * pulse);
            drawIsoObjectSprite(ctx, 'bar_counter', 0, 0);
            // Bottle twinkle glints on top of the neon bar counter
            for (let b = -1; b <= 1; b++) {
                const tw = 0.45 + 0.55 * Math.sin(timeMs / 190 + b * 2.1);
                ctx.fillStyle = b === 0 ? `rgba(0, 240, 255, ${tw.toFixed(2)})` : `rgba(255, 80, 180, ${tw.toFixed(2)})`;
                ctx.beginPath();
                ctx.arc(b * 12, -32, 1.8, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.font = 'bold 8.5px monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = isHov ? '#00f0ff' : '#ff70c8';
            ctx.fillText('🍸 NEON BAR [E]', 0, f?.labelAnchorY ?? -56);
            break;
        }

        case 'vip_pillar':
            drawIsoShadow(ctx, 'shadow_sm', 0, 4);
            drawIsoObjectSprite(ctx, 'vip_pillar', 0, 0);
            break;

        case 'museum_column':
            drawIsoShadow(ctx, 'shadow_sm', 0, 4);
            drawIsoObjectSprite(ctx, 'museum_column', 0, 0);
            break;

        case 'bush': {
            const key = Math.floor(obj.x + obj.y) % 2 === 0 ? 'bush_detailed' : 'bush_large';
            drawIsoObjectSprite(ctx, key, 0, 0);
            break;
        }

        case 'rock': {
            const key = Math.floor(obj.x * 2 + obj.y) % 2 === 0 ? 'rock_large' : 'stone_moss';
            drawIsoObjectSprite(ctx, key, 0, 0);
            break;
        }

        case 'camp_tent':
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            drawIsoObjectSprite(ctx, 'tent_open', 0, 0);
            break;

        case 'canoe_prop': {
            const bob = Math.sin(timeMs / 360) * 1.5;
            drawIsoObjectSprite(ctx, 'canoe', 0, bob);
            break;
        }

        case 'arcade_cabinet': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            const cabId = obj.id.endsWith('3') ? 'coin' : obj.id.endsWith('2') ? 'breaker' : 'snake';
            const cabMeta =
                cabId === 'coin'
                    ? {
                          key: 'arcade_cabinet_3',
                          glow: 'gold' as const,
                          icon: '🪙',
                          accent: '#ffd700',
                          beam: 'rgba(255, 215, 0, 0.16)',
                          scan: 'rgba(255, 215, 0, 0.18)',
                          label: '🪙 COIN RUSH [E]',
                          phase: 3.4
                      }
                    : cabId === 'breaker'
                      ? {
                            key: 'arcade_cabinet_2',
                            glow: 'emerald' as const,
                            icon: '🧱',
                            accent: '#00ff88',
                            beam: 'rgba(0, 255, 136, 0.14)',
                            scan: 'rgba(0, 255, 136, 0.18)',
                            label: '🧱 NEON BREAKER [E]',
                            phase: 1.7
                        }
                      : {
                            key: 'arcade_cabinet_1',
                            glow: 'cyan' as const,
                            icon: '🐍',
                            accent: '#00ffff',
                            beam: 'rgba(0, 255, 255, 0.14)',
                            scan: 'rgba(0, 255, 255, 0.18)',
                            label: '🐍 HYPER SNAKE [E]',
                            phase: 0
                        };
            if (!drawIsoObjectSprite(ctx, cabMeta.key, 0, 0)) {
                drawIsoPrism(ctx, 20, 10, 44, '#240b4c', '#160732', '#0d0420', cabMeta.accent);
            }
            const glowY = getAtlasFrame(cabMeta.key)?.glowAnchorY ?? -50;
            const labelY = getAtlasFrame(cabMeta.key)?.labelAnchorY ?? -78;
            const pulse = Math.floor(timeMs / 240) % 2 === 0;
            drawCachedGlow(ctx, cabMeta.glow, 0, glowY, 16, 12, pulse ? 0.52 : 0.3);
            ctx.font = '9px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(cabMeta.icon, 0, -40);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = cabMeta.accent;
            ctx.fillText(cabMeta.label, 0, labelY);

            // Compact 42px #1 Arcade Champion Hologram (0px overlap across [17.1, 19.8, 22.5] row!)
            const champ = rctx.arcadeChampions?.[cabId];
            if (champ && champ.username) {
                const bob = Math.sin(timeMs / 360 + cabMeta.phase) * 2;
                const holoY = labelY - 19 + bob;
                ctx.save();
                ctx.fillStyle = cabMeta.beam;
                ctx.beginPath();
                ctx.moveTo(-7, labelY - 5);
                ctx.lineTo(7, labelY - 5);
                ctx.lineTo(13, holoY + 9);
                ctx.lineTo(-13, holoY + 9);
                ctx.closePath();
                ctx.fill();

                ctx.beginPath();
                ctx.arc(0, holoY, 10, 0, Math.PI * 2);
                ctx.save();
                ctx.clip();
                const ava = rctx.getCachedAvatarImage(champ.avatarUrl || '/unicorn.png');
                if (ava) {
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(ava, -10, holoY - 10, 20, 20);
                } else {
                    ctx.fillStyle = '#1e293b';
                    ctx.fillRect(-10, holoY - 10, 20, 20);
                }
                ctx.fillStyle = cabMeta.scan;
                for (let sy = holoY - 9; sy <= holoY + 9; sy += 3) {
                    ctx.fillRect(-10, sy, 20, 1);
                }
                ctx.restore();

                ctx.strokeStyle = '#fde047';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(0, holoY, 10, 0, Math.PI * 2);
                ctx.stroke();

                ctx.font = 'bold 7.5px monospace';
                ctx.fillStyle = '#fde047';
                ctx.fillText(`👑 @${champ.username} · ${champ.score}`, 0, holoY - 13);
                ctx.restore();
            }
            break;
        }

        case 'mines_table': {
            const f = getAtlasFrame('mines_table');
            const s = f ? f.drawW / 72 : 1;
            drawIsoShadow(ctx, 'shadow_sm', 0, 5, 0.72);
            if (!drawIsoObjectSprite(ctx, 'mines_table', 0, 0)) {
                drawIsoPrism(ctx, 24, 12, 17, '#0d2233', '#18364d', '#0f2436', '#00ff88');
            }
            ctx.font = '12px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(rctx.minesPhase === 'exploded' ? '💥' : '💣💎', 0, Math.round(-34 * s));
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#00ff88';
            ctx.fillText('MINES 5x5', 0, Math.round(-52 * s));
            break;
        }

        case 'museum_pedestal': {
            const spotNum = obj.data?.spotNumber || 1;
            const rawArt = rctx.museumSpots[spotNum] || null;
            const art = rawArt && rctx.isValidArtworkItem(rawArt) ? rawArt : null;
            const isNear = gridDistance(rctx.localX, rctx.localY, obj.x, obj.y) <= 2.9;
            const isHovered = rctx.hoveredObjectId === obj.id;

            drawIsoShadow(ctx, 'shadow_sm', 0, 5, 0.68);
            drawCachedGlow(ctx, art ? 'gold' : isNear || isHovered ? 'cyan' : 'violet', 0, 0, 34, 17, art ? 0.34 : isNear || isHovered ? 0.34 : 0.18);

            if (!drawIsoObjectSprite(ctx, 'museum_pedestal', 0, 0)) {
                drawIsoPrism(ctx, 20, 10, 24, '#f7f5f0', '#ddd8cc', '#b8b1a3', '#d4af37');
            }

            // Front Brass Number Plaque
            ctx.fillStyle = '#2b1d03';
            ctx.fillRect(-13, -18, 26, 10);
            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 1;
            ctx.strokeRect(-13, -18, 26, 10);
            ctx.fillStyle = '#ffd700';
            ctx.font = 'bold 8px "MS Sans Serif", Tahoma, monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`#${spotNum}`, 0, -10.5);

            if (art) {
                const cachedArtCanvas = rctx.getCachedPedestalArtworkCanvas(art);
                const hoverBob = Math.sin(timeMs / 420 + spotNum) * 2;
                if (cachedArtCanvas) {
                    ctx.drawImage(cachedArtCanvas, -30, -86 + hoverBob, 60, 60);
                }
                // Proximity / hover-only artist badge keeps gallery clean & zero-overlap!
                if (isNear || isHovered) {
                    const artistAvatarImg = rctx.getCachedAvatarImage(art.artistAvatarUrl || '/unicorn.png');
                    const badgeText = `${art.artType === '3d' ? '🧱' : '🎨'} @${art.artistUsername}${art.likes.length > 0 ? ` ❤️${art.likes.length}` : ''}`;
                    ctx.font = 'bold 9px "MS Sans Serif", Tahoma, sans-serif';
                    const textW = ctx.measureText(badgeText).width;
                    const iconPad = artistAvatarImg ? 15 : 0;
                    const bw = Math.max(60, textW + 12 + iconPad);
                    const by = -104 + hoverBob;
                    ctx.fillStyle = isNear || isHovered ? 'rgba(26, 15, 54, 0.95)' : 'rgba(12, 10, 24, 0.86)';
                    ctx.fillRect(-bw / 2, by, bw, 16);
                    ctx.strokeStyle = isNear || isHovered ? '#00e5ff' : '#ffd700';
                    ctx.lineWidth = isNear || isHovered ? 1.5 : 1;
                    ctx.strokeRect(-bw / 2, by, bw, 16);
                    if (artistAvatarImg) {
                        ctx.drawImage(artistAvatarImg, -bw / 2 + 3, by + 1, 14, 14);
                    }
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(badgeText, iconPad / 2, by + 11);
                }
            } else {
                const bob = Math.sin(timeMs / 280 + spotNum) * 3.5;
                ctx.save();
                ctx.translate(0, -46 + bob);
                ctx.fillStyle = isNear || isHovered ? 'rgba(0, 229, 255, 0.88)' : 'rgba(255, 215, 0, 0.68)';
                ctx.beginPath();
                ctx.moveTo(0, -10);
                ctx.lineTo(8, 0);
                ctx.lineTo(0, 10);
                ctx.lineTo(-8, 0);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.restore();

                ctx.font = 'bold 8px monospace';
                ctx.fillStyle = isNear || isHovered ? '#00ffff' : '#ffe082';
                ctx.textAlign = 'center';
                ctx.fillText(isNear || isHovered ? `✨ #${spotNum} [E]` : `#${spotNum}`, 0, -64 + bob);
            }
            break;
        }
    }

    ctx.restore();
}
