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

import { gridToScreen, calculateDepth, gridDistance } from './isoMath';
import { drawIsoObjectSprite, drawIsoShadow, getAtlasFrame } from './isoAssetLoader';
import { drawCachedGlow } from './atmosphere';
import type { WorldObject, WorldZone } from './worldMap';
import { ROULETTE_SECTORS } from '../activities/rouletteGame';
import type { ArtworkItem } from '../activities/museumArt';
import type { WishLanternRecord } from '../economy/worldEconomy';

export interface ArcadeChampionBadge {
    username: string;
    avatarUrl: string;
    score: number;
}

export interface WorldRenderContext {
    zone: WorldZone;
    cameraX: number;
    cameraY: number;
    canvasWidth: number;
    canvasHeight: number;
    localX: number;
    localY: number;
    localDepth: number;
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

function getTreeOcclusionAlpha(obj: WorldObject, rctx: WorldRenderContext): number {
    const objDepth = calculateDepth(obj.x, obj.y, obj.z || 0, obj.depthOffset || 0);
    if (objDepth <= rctx.localDepth) return 1;
    const dx = rctx.localX - obj.x;
    const dy = rctx.localY - obj.y;
    if (dx >= -2.1 && dx <= 0.6 && dy >= -2.1 && dy <= 0.6) {
        return 0.42;
    }
    return 1;
}

export function drawWorldObject(
    ctx: CanvasRenderingContext2D,
    obj: WorldObject,
    timeMs: number,
    rctx: WorldRenderContext
) {
    const screen = gridToScreen(obj.x, obj.y, 0, rctx.cameraX, rctx.cameraY, rctx.canvasWidth, rctx.canvasHeight);
    const sx = Math.round(screen.x);
    const sy = Math.round(screen.y);

    if (sx < -220 || sx > rctx.canvasWidth + 220 || sy < -220 || sy > rctx.canvasHeight + 220) {
        return;
    }

    ctx.save();
    ctx.translate(sx, sy);

    switch (obj.type) {
        case 'dice_table': {
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'dice_table', 0, 0)) {
                drawIsoPrism(ctx, 31, 15.5, 20, '#0c7b45', '#4e2612', '#32170a', '#ffd700');
            }
            const isRolling =
                rctx.dicePhase.startsWith('round') && performance.now() - rctx.diceLastRollTs < 900;
            const bounce = isRolling ? Math.abs(Math.sin(timeMs / 45)) * 10 : 0;
            const d1 = isRolling ? (Math.floor(timeMs / 60) % 6) + 1 : rctx.diceTableDice[0];
            const d2 = isRolling ? ((Math.floor(timeMs / 60) + 3) % 6) + 1 : rctx.diceTableDice[1];

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(-10, -34 - bounce, 9, 9);
            ctx.strokeStyle = '#aa0000';
            ctx.strokeRect(-10, -34 - bounce, 9, 9);
            ctx.fillStyle = '#cc0000';
            ctx.font = 'bold 7px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(String(d1), -5.5, -27.5 - bounce);

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(2, -34 - bounce * 0.8, 9, 9);
            ctx.strokeRect(2, -34 - bounce * 0.8, 9, 9);
            ctx.fillStyle = '#cc0000';
            ctx.fillText(String(d2), 6.5, -27.5 - bounce * 0.8);
            break;
        }

        case 'roulette_wheel': {
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'roulette_table', 0, 0)) {
                drawIsoPrism(ctx, 30, 15, 19, '#2b1309', '#6e3315', '#401b0a', '#ffd700');
            }

            ctx.save();
            ctx.translate(0, -30);
            ctx.scale(1, 0.5);
            ctx.rotate(rctx.rouletteAngle);
            const sectors = ROULETTE_SECTORS.length;
            for (let i = 0; i < sectors; i++) {
                ctx.fillStyle = ROULETTE_SECTORS[i].color;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.arc(0, 0, 24, (i * Math.PI * 2) / sectors, ((i + 1) * Math.PI * 2) / sectors);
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
            ctx.ellipse(0, -30, 24, 12, 0, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#ffff00';
            ctx.beginPath();
            ctx.moveTo(0, -40);
            ctx.lineTo(-4, -46);
            ctx.lineTo(4, -46);
            ctx.closePath();
            ctx.fill();

            ctx.fillStyle = '#ffd700';
            ctx.beginPath();
            ctx.ellipse(0, -31, 5, 3, 0, 0, Math.PI * 2);
            ctx.fill();
            break;
        }

        case 'blackjack_table': {
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'blackjack_table', 0, 0)) {
                drawIsoPrism(ctx, 30, 15, 19, '#0c547e', '#3b1e11', '#241209', '#00e5ff');
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(-10, -33, 7, 9);
            ctx.fillRect(2, -33, 7, 9);
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#ffd700';
            ctx.textAlign = 'center';
            ctx.fillText('21', 0, -40);
            break;
        }

        case 'slot_machine': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            if (!drawIsoObjectSprite(ctx, 'slot_machine', 0, 0)) {
                drawIsoPrism(ctx, 16, 8, 42, '#ffd700', '#2a1442', '#1a0b2e', '#ffd700');
            }
            // Live animated 3-reel glass overlay inside the cabinet bezel
            ctx.fillStyle = '#090616';
            ctx.fillRect(-10, -49, 20, 12);
            const reelColors = ['#ff2a6d', '#00e5ff', '#ffd700', '#00ff88'];
            const reelShift = rctx.isSlotSpinning ? Math.floor(timeMs / 80) : 0;
            for (let r = 0; r < 3; r++) {
                ctx.fillStyle = reelColors[(r + reelShift) % reelColors.length];
                ctx.fillRect(-7.5 + r * 6, -46, 4.5, 6);
            }
            const flash = Math.floor(timeMs / 200) % 2 === 0;
            const glowY = getAtlasFrame('slot_machine')?.glowAnchorY ?? -64;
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
            drawIsoShadow(ctx, 'shadow_lg', 0, 6);
            [-28, 28].forEach((px) => {
                ctx.fillStyle = '#1c222b';
                ctx.fillRect(px - 3, -54, 6, 58);
            });
            ctx.save();
            ctx.transform(1, 0.42, 0, 1, 0, -38);
            ctx.fillStyle = '#181c26';
            ctx.fillRect(-48 + 5, -30 - 4, 96, 60);
            ctx.fillStyle = '#090418';
            ctx.fillRect(-48, -30, 96, 60);
            ctx.strokeStyle = '#ff00aa';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(-48, -30, 96, 60);
            if (rctx.persistentGraffitiCanvas) {
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(rctx.persistentGraffitiCanvas, -45, -27, 90, 54);
            }
            ctx.fillStyle = '#00ffff';
            ctx.fillRect(-44, -33, 88, 2);
            ctx.restore();

            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#00ffff';
            ctx.textAlign = 'center';
            ctx.fillText('🎨 GRAFFITI [E]', 0, -82);
            break;
        }

        case 'fountain': {
            drawIsoShadow(ctx, 'shadow_xl', 0, 8);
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
            ctx.moveTo(0, -56);
            ctx.quadraticCurveTo(-24, -78 + spray, -36, -24);
            ctx.moveTo(0, -56);
            ctx.quadraticCurveTo(24, -78 + spray, 36, -24);
            ctx.moveTo(0, -56);
            ctx.quadraticCurveTo(0, -84 - spray, 0, -28);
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

            if (neonDrop) {
                // 4 sweeping additive laser beams fanning out from the DJ booth
                const beamColors = [
                    'rgba(0, 255, 255, 0.22)',
                    'rgba(255, 0, 170, 0.22)',
                    'rgba(253, 224, 71, 0.2)',
                    'rgba(168, 85, 247, 0.22)'
                ];
                ctx.save();
                for (let i = 0; i < 4; i++) {
                    const ang = -Math.PI * 0.5 + (i - 1.5) * 0.36 + Math.sin(timeMs / 240 + i * 1.1) * 0.22;
                    const len = 165;
                    const xEnd = Math.cos(ang) * len;
                    const yEnd = -52 + Math.sin(ang) * len;
                    ctx.fillStyle = beamColors[i];
                    ctx.beginPath();
                    ctx.moveTo(0, -52);
                    ctx.lineTo(xEnd - 18, yEnd);
                    ctx.lineTo(xEnd + 18, yEnd);
                    ctx.closePath();
                    ctx.fill();
                }
                ctx.restore();
            }

            drawIsoShadow(ctx, 'shadow_xl', 0, 6);
            if (!drawIsoObjectSprite(ctx, 'dj_booth', 0, 0)) {
                drawIsoPrism(ctx, 44, 20, 26, '#18182c', '#101020', '#0a0a16', '#00ffff');
            }

            // Live equalizer bars driven by real AudioHub FFT bins when playing
            for (let b = -6; b <= 6; b++) {
                const idx = Math.min((bins?.length ?? 1) - 1, Math.abs(b) + 1);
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
            const labelY = getAtlasFrame('dj_booth')?.labelAnchorY ?? -86;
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
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            const alpha = getTreeOcclusionAlpha(obj, rctx);
            const key = Math.floor(obj.x + obj.y) % 2 === 0 ? 'tree_palm_1' : 'tree_palm_2';
            drawIsoObjectSprite(ctx, key, 0, 0, undefined, undefined, alpha);
            break;
        }

        case 'pine_tree': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            const alpha = getTreeOcclusionAlpha(obj, rctx);
            const key = Math.abs(Math.floor(obj.x * 3 + obj.y * 5)) % 2 === 0 ? 'tree_pine_tall' : 'tree_pine_round';
            drawIsoObjectSprite(ctx, key, 0, 0, undefined, undefined, alpha);
            break;
        }

        case 'sakura_tree': {
            drawIsoShadow(ctx, 'shadow_lg', 0, 4);
            const alpha = getTreeOcclusionAlpha(obj, rctx);
            const key = Math.abs(Math.floor(obj.x * 7 + obj.y * 3)) % 2 === 0 ? 'tree_sakura_1' : 'tree_sakura_2';
            drawIsoObjectSprite(ctx, key, 0, 0, undefined, undefined, alpha);
            // Drifting blossom petals around Sakura canopy
            const pPhase = timeMs / 650 + obj.x * 2.1;
            ctx.fillStyle = `rgba(255, 182, 210, ${0.88 * alpha})`;
            ctx.beginPath();
            ctx.arc(Math.sin(pPhase) * 20, -34 + ((timeMs / 45 + obj.y * 10) % 28), 2, 0, Math.PI * 2);
            ctx.arc(Math.cos(pPhase * 0.8) * 18, -46 + ((timeMs / 55 + obj.x * 12) % 30), 1.8, 0, Math.PI * 2);
            ctx.fill();
            break;
        }

        case 'campfire_pit': {
            drawCachedGlow(ctx, 'warmOrange', 0, 0, 68, 34, 0.54);
            drawIsoObjectSprite(ctx, 'campfire_stones', 0, 0, 46, 9);
            drawIsoObjectSprite(ctx, 'campfire_logs', 0, -2, 30, 7);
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
            drawIsoShadow(ctx, 'shadow_sm', 0, 4);
            const isNE = (obj.x < 10 && obj.y < 10) || (obj.x > 10 && obj.y > 10);
            if (!drawIsoObjectSprite(ctx, isNE ? 'log_seat_nw' : 'log_seat_ne', 0, 0, 44, 8)) {
                drawIsoPrism(ctx, 20, 9, 10, '#754724', '#593418', '#3d220e', '#a66c38');
            }
            break;
        }

        case 'picnic_table': {
            // Sakura Duel Dojo lacquered table (replaces out-of-place cloth table!)
            const hasLivePvp = (rctx.openDojoPvpCount ?? 0) > 0;
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'sakura_duel_table', 0, 0)) {
                drawIsoPrism(ctx, 30, 15, 16, '#a81f2d', '#5c1018', '#3a090e', '#ffd700');
            }
            const glowY = getAtlasFrame('sakura_duel_table')?.glowAnchorY ?? -46;
            if (hasLivePvp) {
                const beaconPulse = 0.55 + 0.3 * Math.sin(timeMs / 180);
                drawCachedGlow(ctx, 'magenta', 0, glowY - 6, 34, 20, beaconPulse);
            }
            drawCachedGlow(ctx, 'warmOrange', -24, glowY, 12, 12, hasLivePvp ? 0.72 : 0.45);
            drawCachedGlow(ctx, 'magenta', 24, glowY, 12, 12, hasLivePvp ? 0.72 : 0.45);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = hasLivePvp ? '#fde047' : '#ff9ecb';
            ctx.textAlign = 'center';
            ctx.fillText(
                hasLivePvp ? '⚔️ LIVE PVP DUEL! [E]' : '⚔️ DUEL DOJO [E]',
                0,
                getAtlasFrame('sakura_duel_table')?.labelAnchorY ?? -66
            );
            break;
        }

        case 'koi_dock': {
            if (!drawIsoObjectSprite(ctx, 'bridge_wood', 0, 4, 72, 16)) {
                drawIsoPrism(ctx, 28, 14, 10, '#8c5828', '#69401a', '#4d2d10', '#b87a40');
            }
            ctx.fillStyle = '#5c3818';
            ctx.fillRect(-18, -30, 3, 22);
            drawCachedGlow(ctx, 'gold', -16.5, -31, 14, 14, 0.6);
            ctx.fillStyle = '#ffe082';
            ctx.fillRect(-19, -34, 5, 6);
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
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            const key = obj.id.endsWith('2') ? 'sofa_vip_se' : 'sofa_vip_ne';
            if (!drawIsoObjectSprite(ctx, key, 0, 0)) {
                drawIsoPrism(ctx, 22, 11, 16, '#a81a4b', '#7d1238', '#520b24', '#ffd700');
            }
            break;
        }

        case 'bar_counter':
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            drawIsoObjectSprite(ctx, 'bar_counter', 0, 0);
            drawIsoObjectSprite(ctx, 'stool_bar', 24, 12);
            break;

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
            drawIsoObjectSprite(ctx, key, 0, 0, 32, 6);
            break;
        }

        case 'rock': {
            const key = Math.floor(obj.x * 2 + obj.y) % 2 === 0 ? 'rock_large' : 'stone_moss';
            drawIsoObjectSprite(ctx, key, 0, 0, 38, 6);
            break;
        }

        case 'camp_tent':
            drawIsoShadow(ctx, 'shadow_lg', 0, 5);
            drawIsoObjectSprite(ctx, 'tent_open', 0, 0, 68, 12);
            break;

        case 'canoe_prop': {
            const bob = Math.sin(timeMs / 360) * 1.5;
            drawIsoObjectSprite(ctx, 'canoe', 0, bob, 50, 8);
            break;
        }

        case 'arcade_cabinet': {
            drawIsoShadow(ctx, 'shadow_md', 0, 4);
            const isCab1 = obj.id.endsWith('1');
            const key = isCab1 ? 'arcade_cabinet_1' : 'arcade_cabinet_2';
            if (!drawIsoObjectSprite(ctx, key, 0, 0)) {
                drawIsoPrism(ctx, 20, 10, 44, '#240b4c', '#160732', '#0d0420', '#00ffff');
            }
            const glowY = getAtlasFrame(key)?.glowAnchorY ?? -50;
            const labelY = getAtlasFrame(key)?.labelAnchorY ?? -78;
            const pulse = Math.floor(timeMs / 240) % 2 === 0;
            drawCachedGlow(ctx, isCab1 ? 'cyan' : 'emerald', 0, glowY, 16, 12, pulse ? 0.52 : 0.3);
            ctx.font = '9px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(isCab1 ? '🐍' : '🧱', 0, -40);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = isCab1 ? '#00ffff' : '#00ff88';
            ctx.fillText(isCab1 ? '🐍 HYPER SNAKE [E]' : '🧱 NEON BREAKER [E]', 0, labelY);

            // #1 Arcade Champion Hologram projection above cabinet marquee!
            const champ = isCab1
                ? rctx.arcadeChampions?.snake
                : rctx.arcadeChampions?.breaker;
            if (champ && champ.username) {
                const bob = Math.sin(timeMs / 360 + (isCab1 ? 0 : 1.7)) * 3;
                const holoY = labelY - 22 + bob;
                ctx.save();
                ctx.fillStyle = isCab1 ? 'rgba(0, 255, 255, 0.14)' : 'rgba(0, 255, 136, 0.14)';
                ctx.beginPath();
                ctx.moveTo(-8, labelY - 6);
                ctx.lineTo(8, labelY - 6);
                ctx.lineTo(15, holoY + 10);
                ctx.lineTo(-15, holoY + 10);
                ctx.closePath();
                ctx.fill();

                ctx.beginPath();
                ctx.arc(0, holoY, 11, 0, Math.PI * 2);
                ctx.save();
                ctx.clip();
                const ava = rctx.getCachedAvatarImage(champ.avatarUrl || '/unicorn.png');
                if (ava) {
                    ctx.drawImage(ava, -11, holoY - 11, 22, 22);
                } else {
                    ctx.fillStyle = '#1e293b';
                    ctx.fillRect(-11, holoY - 11, 22, 22);
                }
                ctx.fillStyle = isCab1 ? 'rgba(0, 255, 255, 0.18)' : 'rgba(0, 255, 136, 0.18)';
                for (let sy = holoY - 10; sy <= holoY + 10; sy += 3) {
                    ctx.fillRect(-11, sy, 22, 1);
                }
                ctx.restore();

                ctx.strokeStyle = '#fde047';
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.arc(0, holoY, 11, 0, Math.PI * 2);
                ctx.stroke();

                ctx.font = 'bold 7.5px monospace';
                ctx.fillStyle = '#fde047';
                ctx.fillText(`👑 @${champ.username} · ${champ.score}`, 0, holoY - 15);
                ctx.restore();
            }
            break;
        }

        case 'mines_table': {
            drawIsoShadow(ctx, 'shadow_md', 0, 5);
            if (!drawIsoObjectSprite(ctx, 'mines_table', 0, 0)) {
                drawIsoPrism(ctx, 28, 14, 20, '#0d2233', '#18364d', '#0f2436', '#00ff88');
            }
            ctx.font = '13px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(rctx.minesPhase === 'exploded' ? '💥' : '💣💎', 0, -34);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#00ff88';
            ctx.fillText('MINES 5x5', 0, -52);
            break;
        }

        case 'museum_pedestal': {
            const spotNum = obj.data?.spotNumber || 1;
            const rawArt = rctx.museumSpots[spotNum] || null;
            const art = rawArt && rctx.isValidArtworkItem(rawArt) ? rawArt : null;
            const isNear = gridDistance(rctx.localX, rctx.localY, obj.x, obj.y) <= 2.9;

            drawIsoShadow(ctx, 'shadow_md', 0, 5);
            drawCachedGlow(ctx, art ? 'gold' : isNear ? 'cyan' : 'violet', 0, 0, 38, 19, art ? 0.34 : isNear ? 0.34 : 0.18);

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
                    ctx.drawImage(cachedArtCanvas, -38, -102 + hoverBob, 76, 76);
                }
                const artistAvatarImg = rctx.getCachedAvatarImage(art.artistAvatarUrl || '/unicorn.png');
                const badgeText = `${art.artType === '3d' ? '🧱' : '🎨'} @${art.artistUsername}${art.likes.length > 0 ? ` ❤️${art.likes.length}` : ''}`;
                ctx.font = 'bold 9px "MS Sans Serif", Tahoma, sans-serif';
                const textW = ctx.measureText(badgeText).width;
                const iconPad = artistAvatarImg ? 15 : 0;
                const bw = Math.max(60, textW + 12 + iconPad);
                const by = -112 + hoverBob;
                ctx.fillStyle = isNear ? 'rgba(26, 15, 54, 0.95)' : 'rgba(12, 10, 24, 0.86)';
                ctx.fillRect(-bw / 2, by, bw, 16);
                ctx.strokeStyle = isNear ? '#00e5ff' : '#ffd700';
                ctx.lineWidth = isNear ? 1.5 : 1;
                ctx.strokeRect(-bw / 2, by, bw, 16);
                if (artistAvatarImg) {
                    ctx.drawImage(artistAvatarImg, -bw / 2 + 3, by + 1, 14, 14);
                }
                ctx.fillStyle = '#ffffff';
                ctx.fillText(badgeText, iconPad / 2, by + 11);
            } else {
                const bob = Math.sin(timeMs / 280 + spotNum) * 3.5;
                ctx.save();
                ctx.translate(0, -46 + bob);
                ctx.fillStyle = isNear ? 'rgba(0, 229, 255, 0.88)' : 'rgba(255, 215, 0, 0.68)';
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
                ctx.fillStyle = isNear ? '#00ffff' : '#ffe082';
                ctx.textAlign = 'center';
                ctx.fillText(isNear ? `✨ #${spotNum} [E]` : `#${spotNum}`, 0, -64 + bob);
            }
            break;
        }
    }

    ctx.restore();
}
