// src/lib/game/isometric/isoAssetLoader.ts
/**
 * Single-Fetch Packed Isometric Prop Atlas Loader (Atlas v2, 2× HiDPI Lossless)
 * Replaces individual PNG requests with ONE `/assets/iso/atlas.webp` decode +
 * `/assets/iso/atlas.json` frame manifest where every sprite is baked at exact 2×
 * target CSS dimensions (`w === drawW * 2, h === drawH * 2`).
 * Uses high-quality smoothing so diagonals and rotated sprites stay crisp across
 * DPR 1 / 1.5 / 2 and all zoom presets.
 */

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
    pixelRatio?: number;
    pad?: number;
    width: number;
    height: number;
    frames: Record<string, AtlasFrame>;
}

export type ShadowSizeKey = 'shadow_sm' | 'shadow_md' | 'shadow_lg' | 'shadow_xl';

let atlasImage: HTMLImageElement | null = null;
let atlasFrames: Record<string, AtlasFrame> = {};
let atlasPixelRatio = 1;
let loadingPromise: Promise<void> | null = null;
let assetsReady = false;
const readyListeners: Array<() => void> = [];

export function getAtlasPixelRatio(): number {
    return atlasPixelRatio;
}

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
                atlasPixelRatio = manifest.pixelRatio ?? 1;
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
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (alpha < 1) {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(atlasImage, f.x, f.y, f.w, f.h, x - f.drawW / 2, y - f.drawH / 2, f.drawW, f.drawH);
        ctx.restore();
    } else {
        ctx.drawImage(atlasImage, f.x, f.y, f.w, f.h, x - f.drawW / 2, y - f.drawH / 2, f.drawW, f.drawH);
    }
    return true;
}

/**
 * Draws a sub-tile detail sprite (flowers, mushrooms, lily pads) using its exact
 * pre-scaled v2 atlas CSS dimensions (`f.drawW` x `f.drawH`).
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

    const drawW = f.drawW * scaleMultiplier;
    const drawH = f.drawH * scaleMultiplier;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (alpha < 1) {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(
            atlasImage,
            f.x,
            f.y,
            f.w,
            f.h,
            sx + offsetX - drawW / 2,
            sy + offsetY - drawH / 2,
            drawW,
            drawH
        );
        ctx.restore();
    } else {
        ctx.drawImage(
            atlasImage,
            f.x,
            f.y,
            f.w,
            f.h,
            sx + offsetX - drawW / 2,
            sy + offsetY - drawH / 2,
            drawW,
            drawH
        );
    }
    return true;
}

/**
 * Draws a packed isometric world object sprite anchored by horizontal center & ground base.
 * If `targetWidthPx` is omitted, uses the atlas's native 2×-supersampled `drawW`/`drawH`.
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
    const drawH = targetWidthPx !== undefined ? (f.h / f.w) * targetWidthPx : f.drawH;
    const gOff = groundOffsetY !== undefined ? groundOffsetY : f.groundOffsetY;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (!flipX && alpha >= 1) {
        ctx.drawImage(
            atlasImage,
            f.x,
            f.y,
            f.w,
            f.h,
            x - drawW / 2,
            y + gOff - drawH,
            drawW,
            drawH
        );
        return true;
    }

    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    if (flipX) {
        ctx.translate(x, y + gOff);
        ctx.scale(-1, 1);
        ctx.drawImage(atlasImage, f.x, f.y, f.w, f.h, -drawW / 2, -drawH, drawW, drawH);
    } else {
        ctx.drawImage(
            atlasImage,
            f.x,
            f.y,
            f.w,
            f.h,
            x - drawW / 2,
            y + gOff - drawH,
            drawW,
            drawH
        );
    }
    ctx.restore();
    return true;
}
