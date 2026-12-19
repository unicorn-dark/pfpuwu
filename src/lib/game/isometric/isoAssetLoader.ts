// src/lib/game/isometric/isoAssetLoader.ts
/**
 * Single-Fetch Packed Isometric Prop Atlas Loader (P2)
 * Replaces 59 individual PNG requests + runtime getImageData cropping with
 * ONE `/assets/iso/atlas.webp` decode + `/assets/iso/atlas.json` frame manifest.
 * Draws with nearest-neighbor (`imageSmoothingEnabled = false`) so props match
 * the crisp chunky pixel aesthetic of the unicorns.
 */

import { TILE_WIDTH } from './isoMath';

export interface AtlasFrame {
    x: number;
    y: number;
    w: number;
    h: number;
    drawW: number;
    drawH: number;
    groundOffsetY: number;
    glowAnchorY?: number;
    labelAnchorY?: number;
}

interface AtlasManifest {
    version: number;
    width: number;
    height: number;
    frames: Record<string, AtlasFrame>;
}

export type ShadowSizeKey = 'shadow_sm' | 'shadow_md' | 'shadow_lg' | 'shadow_xl';

let atlasImage: HTMLImageElement | null = null;
let atlasFrames: Record<string, AtlasFrame> = {};
let loadingPromise: Promise<void> | null = null;
let assetsReady = false;
const readyListeners: Array<() => void> = [];

export function areIsoAssetsReady(): boolean {
    return assetsReady;
}

export function getAtlasFrame(key: string): AtlasFrame | undefined {
    return atlasFrames[key];
}

export function preloadIsoAssets(onReady?: () => void): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    if (assetsReady) {
        onReady?.();
        return Promise.resolve();
    }
    if (onReady) {
        readyListeners.push(onReady);
    }
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async () => {
        try {
            const [manifestRes, img] = await Promise.all([
                fetch('/assets/iso/atlas.json'),
                new Promise<HTMLImageElement | null>((resolve) => {
                    const el = new Image();
                    el.decoding = 'async';
                    el.onload = () => resolve(el);
                    el.onerror = () => resolve(null);
                    el.src = '/assets/iso/atlas.webp';
                })
            ]);

            if (manifestRes.ok) {
                const manifest = (await manifestRes.json()) as AtlasManifest;
                atlasFrames = manifest.frames || {};
            }
            if (img) {
                atlasImage = img;
            }
        } catch (err) {
            console.warn('[isoAssetLoader] Failed to load atlas:', err);
        } finally {
            assetsReady = true;
            while (readyListeners.length > 0) {
                const cb = readyListeners.shift();
                cb?.();
            }
        }
    })();

    return loadingPromise;
}

/**
 * Draws a pre-baked 2-layer ground shadow stamp (contact core + soft SE cast shadow).
 */
export function drawIsoShadow(
    ctx: CanvasRenderingContext2D,
    sizeKey: ShadowSizeKey,
    x: number,
    y: number,
    alpha = 1
): boolean {
    const f = atlasFrames[sizeKey];
    if (!f || !atlasImage) return false;
    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.drawImage(atlasImage, f.x, f.y, f.w, f.h, Math.round(x - f.w / 2), Math.round(y - f.h / 2), f.w, f.h);
    ctx.restore();
    return true;
}

/**
 * Draws a sub-tile detail sprite (flowers, mushrooms, lily pads) scaled proportionally
 * to the 64px tile diamond using nearest-neighbor sampling.
 */
export function drawIsoDetailSprite(
    ctx: CanvasRenderingContext2D,
    key: string,
    sx: number,
    sy: number,
    scaleMultiplier = 1,
    offsetX = 0,
    offsetY = 0,
    alpha = 1
): boolean {
    const f = atlasFrames[key];
    if (!f || !atlasImage) return false;

    const baseScale = (TILE_WIDTH / 130) * scaleMultiplier;
    const drawW = f.w * baseScale;
    const drawH = f.h * baseScale;

    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
        atlasImage,
        f.x,
        f.y,
        f.w,
        f.h,
        Math.round(sx + offsetX - drawW / 2),
        Math.round(sy + offsetY - drawH / 2),
        Math.round(drawW),
        Math.round(drawH)
    );
    ctx.restore();
    return true;
}

/**
 * Draws a packed isometric world object sprite anchored by horizontal center & ground base.
 * If `targetWidthPx` is omitted, uses the atlas's native crisp pixel-locked `drawW`/`drawH`.
 */
export function drawIsoObjectSprite(
    ctx: CanvasRenderingContext2D,
    key: string,
    x: number,
    y: number,
    targetWidthPx?: number,
    groundOffsetY?: number,
    alpha = 1,
    flipX = false
): boolean {
    const f = atlasFrames[key];
    if (!f || !atlasImage) return false;

    const drawW = targetWidthPx !== undefined ? targetWidthPx : f.drawW;
    const drawH = targetWidthPx !== undefined ? Math.round((f.h / f.w) * targetWidthPx) : f.drawH;
    const gOff = groundOffsetY !== undefined ? groundOffsetY : f.groundOffsetY;

    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    if (flipX) {
        ctx.translate(Math.round(x), Math.round(y + gOff));
        ctx.scale(-1, 1);
        ctx.drawImage(atlasImage, f.x, f.y, f.w, f.h, Math.round(-drawW / 2), -drawH, drawW, drawH);
    } else {
        ctx.drawImage(
            atlasImage,
            f.x,
            f.y,
            f.w,
            f.h,
            Math.round(x - drawW / 2),
            Math.round(y + gOff - drawH),
            drawW,
            drawH
        );
    }
    ctx.restore();
    return true;
}
