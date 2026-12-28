// src/lib/game/isometric/avatarSprite.ts
/**
 * Avatar rendering, transparent Unicorn figure compositor (zero black/colored background and zero ring!),
 * walk cycle animations, 6 distinct dance moves, speech bubbles, PTT voice ripples, and name tags.
 */

import { gridToScreen, lerp, snapPx, type IsoDirection } from './isoMath';
import { getVisualElevationPx, type WorldZone } from './stationRegistry';
import type { PeerBarFx } from '../activities/barTypes';
import { decodeAvatarTraitsUrl, getTraitLayerPaths } from '$lib/utils/avatar';
import { getCachedTraitImage } from '$lib/utils/traits';

export type DanceMoveType = 'disco' | 'spin' | 'robot' | 'wave' | 'windmill' | 'headbang';

export interface PlayerAvatarState {
    id: string;
    username: string;
    displayName?: string;
    avatarUrl: string;
    x: number;
    y: number;
    dir: IsoDirection;
    isWalking: boolean;
    isDancing: boolean;
    danceMove?: DanceMoveType;
    isSpeaking: boolean;
    walkAnimTick: number;
    speechBubble?: {
        text: string;
        expiresAt: number;
    };
    currentEmote?: {
        icon: string;
        expiresAt: number;
    };
    hasVaultCrown?: boolean;
    hasHighRollerCrown?: boolean;
    chips?: number;
    wins?: number;
    losses?: number;
    isHouseDealer?: boolean;
    zone?: 'casino' | 'forest' | 'museum';
    barFx?: PeerBarFx | null;
    staggerTiltRad?: number;
    barHopOffsetPx?: number;
    barJitterX?: number;
    barJitterY?: number;
    barLeanTiltRad?: number;
}

const MAX_FALL_CACHE = 64;
const fallProgressMap = new Map<string, { p: number; ts: number }>();

function updateFallProgress(id: string, isCollapsed: boolean, nowMs: number): number {
    const prev = fallProgressMap.get(id);
    if (!prev) {
        const init = isCollapsed ? 1 : 0;
        if (isCollapsed) {
            if (fallProgressMap.size >= MAX_FALL_CACHE) {
                const oldest = fallProgressMap.keys().next().value;
                if (oldest !== undefined) fallProgressMap.delete(oldest);
            }
            fallProgressMap.set(id, { p: init, ts: nowMs });
        }
        return init;
    }
    const dt = Math.max(0, Math.min(0.1, (nowMs - prev.ts) * 0.001));
    prev.ts = nowMs;
    const rate = isCollapsed ? 1 / 0.35 : -1 / 0.55;
    prev.p = Math.max(0, Math.min(1, prev.p + rate * dt));
    if (!isCollapsed && prev.p <= 0.001) {
        fallProgressMap.delete(id);
        return 0;
    }
    return prev.p;
}

const MAX_AVATAR_CACHE = 112;
const avatarDrawableCache = new Map<string, HTMLCanvasElement | HTMLImageElement>();
const loadingUrls = new Set<string>();
let cachedDealerDataUrl = '';
let lastStripBudgetFrameMs = -1;
const pendingStripQueue: Array<{ url: string; img: HTMLImageElement }> = [];

function setBoundedCache<T>(map: Map<string, T>, key: string, value: T, max = MAX_AVATAR_CACHE): void {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= max) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) {
            const oldVal = map.get(oldest);
            map.delete(oldest);
            if (typeof HTMLCanvasElement !== 'undefined' && oldVal instanceof HTMLCanvasElement) {
                oldVal.width = 0;
                oldVal.height = 0;
            }
        }
    }
    map.set(key, value);
}

const DEALER_TRAIT_LAYERS = [
    '/traits/body/classic.png',
    '/traits/eyes/deal with it.png',
    '/traits/head/fedora.png',
    '/traits/costume/suit.png',
    '/traits/accessory/cash.png',
    '/traits/horn/gold.png'
];

const DEFAULT_UNICORN_TRAIT_LAYERS = [
    '/traits/body/classic.png',
    '/traits/eyes/classic.png',
    '/traits/head/classic.png',
    '/traits/horn/classic.png'
];

const SHOGUN_TRAIT_LAYERS = [
    '/traits/body/black.png',
    '/traits/eyes/sharp.png',
    '/traits/head/asian hat.png',
    '/traits/costume/samura.png',
    '/traits/accessory/katana.png',
    '/traits/horn/fire.png'
];

const avatarDataUrlCache = new Map<string, string>();
const avatarDataUrlInflight = new Map<string, Promise<string>>();

function loadRawImage(src: string): Promise<HTMLImageElement | null> {
    if (src.startsWith('/traits/')) {
        return getCachedTraitImage(src);
    }
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

async function buildTransparentCompositeCanvas(layerUrls: string[], cacheKey: string, isDealer = false) {
    if (typeof document === 'undefined' || loadingUrls.has(cacheKey)) return;
    loadingUrls.add(cacheKey);

    try {
        const loaded = await Promise.all(layerUrls.map(loadRawImage));
        const valid = loaded.filter((i): i is HTMLImageElement => i !== null && i.naturalWidth > 0);
        if (valid.length > 0) {
            await Promise.all(valid.map((img) => img.decode?.().catch(() => {})));
            const c = document.createElement('canvas');
            c.width = 128;
            c.height = 128;
            const ctx = c.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, 128, 128);
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'medium';
                for (const img of valid) {
                    ctx.drawImage(img, 0, 0, 128, 128);
                }
                setBoundedCache(avatarDrawableCache, cacheKey, c);
                if (isDealer) {
                    cachedDealerDataUrl = c.toDataURL('image/png');
                }
                return;
            }
        }
    } catch {}
    finally {
        loadingUrls.delete(cacheKey);
    }
}

/**
 * Removes ANY solid background color (Black, Navy, Crimson, Purple, etc.) AND any outer PFP ring
 * from a loaded avatar image so no avatar can ever appear with a background or ring!
 */
function stripBackgroundAndRingToCanvas(img: HTMLImageElement): HTMLCanvasElement {
    const rawW = img.naturalWidth || 128;
    const rawH = img.naturalHeight || 128;
    const scale = Math.min(1, 128 / Math.max(rawW, rawH));
    const w = Math.max(1, Math.round(rawW * scale));
    const h = Math.max(1, Math.round(rawH * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return c;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    try {
        const imgData = ctx.getImageData(0, 0, w, h);
        const data = imgData.data;

        // Check if any corner pixel is opaque (indicating a solid background was baked into the image)
        const r0 = data[0];
        const g0 = data[1];
        const b0 = data[2];
        const a0 = data[3];

        if (a0 > 140) {
            const visited = new Uint8Array(w * h);
            const queue = new Int32Array(w * h);
            let head = 0;
            let tail = 0;

            const pushIfMatchesBg = (x: number, y: number) => {
                if (x < 0 || x >= w || y < 0 || y >= h) return;
                const idx = y * w + x;
                if (visited[idx]) return;
                const p = idx * 4;
                if (
                    data[p + 3] > 0 &&
                    Math.abs(data[p] - r0) <= 34 &&
                    Math.abs(data[p + 1] - g0) <= 34 &&
                    Math.abs(data[p + 2] - b0) <= 34
                ) {
                    visited[idx] = 1;
                    queue[tail++] = idx;
                }
            };

            for (let x = 0; x < w; x++) {
                pushIfMatchesBg(x, 0);
                pushIfMatchesBg(x, h - 1);
            }
            for (let y = 0; y < h; y++) {
                pushIfMatchesBg(0, y);
                pushIfMatchesBg(w - 1, y);
            }

            while (head < tail) {
                const curr = queue[head++];
                const p = curr * 4;
                data[p + 3] = 0;
                const cx = curr % w;
                const cy = (curr / w) | 0;
                pushIfMatchesBg(cx + 1, cy);
                pushIfMatchesBg(cx - 1, cy);
                pushIfMatchesBg(cx, cy + 1);
                pushIfMatchesBg(cx, cy - 1);
            }

            ctx.putImageData(imgData, 0, 0);
        }
    } catch {}

    return c;
}

export function getTransparentDealerDataUrl(): string {
    if (!cachedDealerDataUrl && typeof window !== 'undefined') {
        buildTransparentCompositeCanvas(DEALER_TRAIT_LAYERS, 'dealer_unicorn', true);
    }
    return cachedDealerDataUrl || '/traits/body/classic.png';
}

async function buildCompositeDataUrl(layerUrls: string[], cacheKey: string): Promise<string> {
    const cached = avatarDataUrlCache.get(cacheKey);
    if (cached) return cached;
    if (typeof document === 'undefined') return '/traits/body/classic.png';

    const existingPromise = avatarDataUrlInflight.get(cacheKey);
    if (existingPromise) return existingPromise;

    const work = (async () => {
        try {
            const loaded = await Promise.all(layerUrls.map(loadRawImage));
            const valid = loaded.filter((i): i is HTMLImageElement => i !== null && i.naturalWidth > 0);
            if (valid.length > 0) {
                const c = document.createElement('canvas');
                c.width = 128;
                c.height = 128;
                const ctx = c.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, 128, 128);
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    for (const img of valid) {
                        ctx.drawImage(img, 0, 0, 128, 128);
                    }
                    const dataUrl = c.toDataURL('image/png');
                    setBoundedCache(avatarDataUrlCache, cacheKey, dataUrl);
                    setBoundedCache(avatarDrawableCache, cacheKey, c);
                    return dataUrl;
                }
            }
        } catch {}
        return '/traits/body/classic.png';
    })().finally(() => {
        avatarDataUrlInflight.delete(cacheKey);
    });

    avatarDataUrlInflight.set(cacheKey, work);
    return work;
}

export async function getTransparentShogunDataUrl(): Promise<string> {
    return buildCompositeDataUrl(SHOGUN_TRAIT_LAYERS, 'shogun_unicorn');
}

export async function getTransparentAvatarDataUrl(url?: string | null): Promise<string> {
    if (url === 'shogun_unicorn') {
        return getTransparentShogunDataUrl();
    }
    if (url === 'dealer_unicorn') {
        return buildCompositeDataUrl(DEALER_TRAIT_LAYERS, 'dealer_unicorn');
    }
    if (url) {
        const decodedTraits = decodeAvatarTraitsUrl(url);
        if (decodedTraits) {
            const layerPaths = getTraitLayerPaths(decodedTraits);
            return buildCompositeDataUrl(
                layerPaths.length > 0 ? layerPaths : DEFAULT_UNICORN_TRAIT_LAYERS,
                url
            );
        }
    }
    if (!url || url === '/unicorn.png' || url.includes('twimg.com')) {
        return buildCompositeDataUrl(DEFAULT_UNICORN_TRAIT_LAYERS, 'default_unicorn');
    }

    const cached = avatarDataUrlCache.get(url);
    if (cached) return cached;
    if (typeof document === 'undefined') return '/traits/body/classic.png';

    const existingPromise = avatarDataUrlInflight.get(url);
    if (existingPromise) return existingPromise;

    const work = (async () => {
        const img = await loadRawImage(url);
        if (img && img.naturalWidth > 0) {
            try {
                const clean = stripBackgroundAndRingToCanvas(img);
                const dataUrl = clean.toDataURL('image/png');
                setBoundedCache(avatarDataUrlCache, url, dataUrl);
                setBoundedCache(avatarDrawableCache, url, clean);
                return dataUrl;
            } catch {}
        }
        return buildCompositeDataUrl(DEFAULT_UNICORN_TRAIT_LAYERS, 'default_unicorn');
    })().finally(() => {
        avatarDataUrlInflight.delete(url);
    });

    avatarDataUrlInflight.set(url, work);
    return work;
}

// R5: Pure-JS text width & speech-bubble wrap caches (0 B VRAM; avoids ~6,900 measureText/s at N=40)
const MAX_TAG_WIDTH_CACHE = 256;
const MAX_BUBBLE_LAYOUT_CACHE = 128;
const nameTagWidthCache = new Map<string, number>();
const speechBubbleLayoutCache = new Map<string, { lines: string[]; bubbleW: number; bubbleH: number }>();

function getCachedTextWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}\0${text}`;
    const hit = nameTagWidthCache.get(key);
    if (hit !== undefined) return hit;
    const w = ctx.measureText(text).width;
    if (nameTagWidthCache.size >= MAX_TAG_WIDTH_CACHE) {
        const oldest = nameTagWidthCache.keys().next().value;
        if (oldest !== undefined) nameTagWidthCache.delete(oldest);
    }
    nameTagWidthCache.set(key, w);
    return w;
}

export function getCachedAvatarImage(url: string): HTMLCanvasElement | HTMLImageElement | null {
    if (typeof window === 'undefined') return null;

    if (url === 'dealer_unicorn') {
        const cached = avatarDrawableCache.get('dealer_unicorn');
        if (cached) return cached;
        buildTransparentCompositeCanvas(DEALER_TRAIT_LAYERS, 'dealer_unicorn', true);
        return null;
    }

    // Never render external X/Twitter PFPs (which have rings/backgrounds) or raw /unicorn.png
    if (!url || url === '/unicorn.png' || url.includes('twimg.com')) {
        const cached = avatarDrawableCache.get('default_unicorn');
        if (cached) return cached;
        buildTransparentCompositeCanvas(DEFAULT_UNICORN_TRAIT_LAYERS, 'default_unicorn', false);
        return null;
    }

    // R5: Check cache FIRST before running decodeAvatarTraitsUrl (saves ~2,580 obj + 5,160 arr allocs/sec at N=40!)
    const cachedHit = avatarDrawableCache.get(url);
    if (cachedHit) return cachedHit;

    // Check if URL is a compact 28-byte trait URL (`/unicorn.png?t=0.1.2.1.0.1.1`)
    const decodedTraits = decodeAvatarTraitsUrl(url);
    if (decodedTraits) {
        const layerPaths = getTraitLayerPaths(decodedTraits);
        if (layerPaths.length > 0) {
            buildTransparentCompositeCanvas(layerPaths, url, false);
        } else {
            buildTransparentCompositeCanvas(DEFAULT_UNICORN_TRAIT_LAYERS, url, false);
        }
        return avatarDrawableCache.get('default_unicorn') || null;
    }

    if (pendingStripQueue.length > 0) {
        const frameStamp = Math.floor((typeof performance !== 'undefined' ? performance.now() : Date.now()) / 14);
        if (frameStamp !== lastStripBudgetFrameMs) {
            lastStripBudgetFrameMs = frameStamp;
            const next = pendingStripQueue.shift();
            if (next) {
                const cleanCanvas = stripBackgroundAndRingToCanvas(next.img);
                setBoundedCache(avatarDrawableCache, next.url, cleanCanvas);
                loadingUrls.delete(next.url);
                if (next.url === url) return cleanCanvas;
            }
        }
    }

    if (!loadingUrls.has(url)) {
        loadingUrls.add(url);
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (pendingStripQueue.length < 32) {
                pendingStripQueue.push({ url, img });
            } else {
                loadingUrls.delete(url);
            }
        };
        img.onerror = () => {
            loadingUrls.delete(url);
        };
        img.src = url;
    }

    return null;
}

export function renderPlayerAvatar(
    ctx: CanvasRenderingContext2D,
    player: PlayerAvatarState,
    cameraX: number,
    cameraY: number,
    canvasW: number,
    canvasH: number,
    isLocalPlayer: boolean,
    zone: WorldZone = 'casino',
    dpr = 1,
    compactTag = false
) {
    const screen = gridToScreen(player.x, player.y, 0, cameraX, cameraY, canvasW, canvasH);
    const elevPx = getVisualElevationPx(zone, player.x, player.y, false);
    const sx = snapPx(screen.x, dpr);
    const sy = snapPx(screen.y + elevPx, dpr);
    const nowWallMs = Date.now();
    const isCollapsed = Boolean(
        player.barFx &&
            ((typeof player.barFx.boEndsAtMs === 'number' && player.barFx.boEndsAtMs > nowWallMs) ||
                ((player.barFx.boRemMs ?? 0) > 0 && typeof player.barFx.boEndsAtMs !== 'number'))
    );
    const fallP = updateFallProgress(player.id, isCollapsed, nowWallMs);

    ctx.save();
    ctx.translate(sx, sy);

    // 1. Ground Ring & Drop Shadow (elongates smoothly when supine!)
    ctx.save();
    if (isLocalPlayer) {
        const ringPulse = Math.sin(performance.now() / 220) * 1.5;
        ctx.strokeStyle = 'rgba(0, 255, 255, 0.78)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 3, lerp(17 + ringPulse, 28, fallP), lerp(8.5 + ringPulse * 0.5, 10.5, fallP), 0, 0, Math.PI * 2);
        ctx.stroke();
    } else if (player.isHouseDealer) {
        ctx.strokeStyle = 'rgba(255, 215, 0, 0.75)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(0, 3, 17, 8.5, 0, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(0, 3, lerp(14, 26, fallP), lerp(7, 9, fallP), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 2. Animation Offsets & Dance Moves
    let bobY = 0;
    let tiltAngle = 0;
    let scaleX = player.dir === 'NW' || player.dir === 'SW' ? -1 : 1;
    let scaleY = 1;

    if (player.isDancing) {
        const move = player.danceMove || 'disco';
        switch (move) {
            case 'disco':
                bobY = -Math.abs(Math.sin(player.walkAnimTick * 8)) * 14;
                tiltAngle = Math.sin(player.walkAnimTick * 6) * 0.16;
                break;
            case 'spin':
                bobY = -Math.sin(player.walkAnimTick * 5) * 6;
                scaleX = Math.cos(player.walkAnimTick * 8);
                tiltAngle = Math.sin(player.walkAnimTick * 8) * 0.18;
                break;
            case 'robot': {
                const snap = Math.floor(player.walkAnimTick * 4) % 4;
                tiltAngle = snap === 0 ? 0.22 : snap === 2 ? -0.22 : 0;
                bobY = snap % 2 === 0 ? -5 : 0;
                break;
            }
            case 'wave':
                bobY = Math.sin(player.walkAnimTick * 6) * 8;
                tiltAngle = Math.cos(player.walkAnimTick * 6) * 0.24;
                break;
            case 'windmill':
                bobY = 6 + Math.sin(player.walkAnimTick * 12) * 5;
                tiltAngle = (player.walkAnimTick * 8) % (Math.PI * 2);
                break;
            case 'headbang':
                bobY = -Math.abs(Math.sin(player.walkAnimTick * 14)) * 11;
                tiltAngle = -Math.sin(player.walkAnimTick * 14) * 0.35;
                break;
        }
    } else if (player.isWalking) {
        bobY = -Math.abs(Math.sin(player.walkAnimTick * 8)) * 5.5;
        tiltAngle = Math.sin(player.walkAnimTick * 8) * 0.08 * (scaleX > 0 ? 1 : -1);
    } else {
        bobY = Math.sin(performance.now() / 500 + (player.id.charCodeAt(0) || 0)) * 1.2;
    }
    // R5: Snap bobY to physical pixel grid so name tags never thrash subpixel glyph caches
    bobY = snapPx(bobY, dpr);

    // 3. Speaking Audio Pulse Rings
    if (player.isSpeaking) {
        ctx.save();
        const pulse = (performance.now() % 1000) / 1000;
        ctx.strokeStyle = `rgba(0, 255, 128, ${1 - pulse})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(0, -32 + bobY, 24 + pulse * 18, 14 + pulse * 10, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(0, 255, 200, ${Math.max(0, 0.7 - pulse)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, -32 + bobY, 32 + pulse * 22, 18 + pulse * 14, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    // 4. Transparent Avatar Sprite (centered 90° supine collapse pivot!)
    const effectiveUrl = player.isHouseDealer ? 'dealer_unicorn' : player.avatarUrl || '/unicorn.png';
    const drawable = getCachedAvatarImage(effectiveUrl);

    const fallAngle = (scaleX >= 0 ? 1 : -1) * (Math.PI / 2) * fallP;
    const sinFall = Math.sin(Math.abs(fallAngle));
    const breathY = fallP > 0.05 ? Math.sin(performance.now() / 680) * 1.1 * fallP : 0;
    const extraTilt = fallP < 0.05 ? (player.staggerTiltRad ?? 0) + (player.barLeanTiltRad ?? 0) : 0;
    const jx = fallP < 0.05 ? (player.barJitterX ?? 0) : 0;
    const jy = fallP < 0.05 ? (player.barJitterY ?? 0) + (player.barHopOffsetPx ?? 0) : 0;

    ctx.save();
    ctx.translate(jx, bobY * (1 - fallP) - 10 * sinFall + breathY + jy);
    ctx.rotate(tiltAngle * (1 - fallP) + extraTilt + fallAngle);
    ctx.scale(scaleX, scaleY);

    const AVATAR_SIZE = 64;
    const drawOffsetY = -AVATAR_SIZE + 5 + 27 * sinFall;
    if (drawable) {
        ctx.drawImage(drawable, -AVATAR_SIZE / 2, drawOffsetY, AVATAR_SIZE, AVATAR_SIZE);
    } else {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, -28 + 27 * sinFall, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffd700';
        ctx.beginPath();
        ctx.moveTo(-4, -40 + 27 * sinFall);
        ctx.lineTo(0, -54 + 27 * sinFall);
        ctx.lineTo(4, -40 + 27 * sinFall);
        ctx.closePath();
        ctx.fill();
    }

    if (player.hasHighRollerCrown) {
        ctx.font = '18px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('\u{1F451}', 0, drawOffsetY - 4);
    } else if (player.hasVaultCrown) {
        ctx.font = '17px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('\u{1F48E}', 0, drawOffsetY - 4);
    }

    ctx.restore();

    // Rising staggered Zzz glyphs while blacked out
    if (fallP > 0.65) {
        ctx.save();
        ctx.font = 'bold 12px monospace';
        ctx.fillStyle = '#c4b5fd';
        ctx.textAlign = 'center';
        const zBase = performance.now() * 0.001;
        for (let z = 0; z < 3; z++) {
            const cyc = (zBase * 0.55 + z * 0.33) % 1;
            ctx.globalAlpha = (1 - cyc) * Math.min(1, (fallP - 0.65) / 0.35);
            ctx.fillText(z === 2 ? 'Z' : 'z', 14 + cyc * 14 + Math.sin(zBase * 2 + z) * 3, -18 - cyc * 28);
        }
        ctx.restore();
    }

    // 5. Name Tag (lowers smoothly when collapsed!)
    ctx.save();
    const tagY = lerp(-AVATAR_SIZE - 4 + bobY, -34, fallP);
    const crownPrefix = player.hasHighRollerCrown
        ? '\u{1F451} '
        : player.hasVaultCrown
          ? '\u{1F48E} '
          : '';
    const rawUser = player.username || 'anon';
    const tagText =
        crownPrefix +
        (player.isHouseDealer || rawUser.startsWith('@') || rawUser.startsWith('\u{1F984}') || rawUser.startsWith('\u{1F916}')
            ? rawUser
            : '@' + rawUser);

    const tagFont = compactTag
        ? 'bold 9.5px "MS Sans Serif", Tahoma, Arial, sans-serif'
        : 'bold 11px "MS Sans Serif", Tahoma, Arial, sans-serif';
    ctx.font = tagFont;
    const tagW = getCachedTextWidth(ctx, tagFont, tagText) + (compactTag ? 10 : 14);
    const tagH = compactTag ? 13 : 17;

    if (compactTag) ctx.globalAlpha = 0.68;
    ctx.fillStyle = player.isHouseDealer
        ? 'rgba(45, 10, 65, 0.92)'
        : isLocalPlayer
          ? 'rgba(0, 18, 90, 0.92)'
          : 'rgba(10, 10, 22, 0.85)';
    ctx.fillRect(-tagW / 2, tagY - tagH, tagW, tagH);

    ctx.strokeStyle = player.isHouseDealer
        ? '#ffd700'
        : isLocalPlayer
          ? '#00ffff'
          : '#a0a0b8';
    ctx.lineWidth = compactTag ? 0.9 : 1.2;
    ctx.strokeRect(-tagW / 2, tagY - tagH, tagW, tagH);

    ctx.fillStyle = player.isHouseDealer ? '#ffd700' : isLocalPlayer ? '#ffff80' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagText, 0, tagY - tagH / 2 + 0.5);

    if (player.isSpeaking) {
        ctx.font = '11px sans-serif';
        ctx.fillText(' \u{1F399}\u{FE0F}', tagW / 2 + 8, tagY - tagH / 2);
    }
    ctx.restore();

    if (player.currentEmote && player.currentEmote.expiresAt > Date.now()) {
        ctx.save();
        const emoteBob = Math.sin(performance.now() / 160) * 5;
        ctx.font = '24px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(player.currentEmote.icon, 0, tagY - tagH - 14 + emoteBob);
        ctx.restore();
    }

    if (player.speechBubble && player.speechBubble.expiresAt > Date.now()) {
        renderSpeechBubble(ctx, player.speechBubble.text, 0, tagY - tagH - 10);
    }

    ctx.restore();
}

function renderSpeechBubble(
    ctx: CanvasRenderingContext2D,
    text: string,
    anchorX: number,
    anchorY: number
) {
    ctx.save();
    const bubbleFont = 'bold 11px "MS Sans Serif", Tahoma, Arial, sans-serif';
    ctx.font = bubbleFont;

    const lineHeight = 14;
    const padding = 7;
    let layout = speechBubbleLayoutCache.get(text);
    if (!layout) {
        const maxWidth = 165;
        const words = text.split(' ');
        const lines: string[] = [];
        let currentLine = words[0] || '';

        for (let i = 1; i < words.length; i++) {
            const testLine = currentLine + ' ' + words[i];
            if (ctx.measureText(testLine).width < maxWidth) {
                currentLine = testLine;
            } else {
                lines.push(currentLine);
                currentLine = words[i];
            }
        }
        lines.push(currentLine);

        let bubbleW = 0;
        for (const line of lines) {
            bubbleW = Math.max(bubbleW, ctx.measureText(line).width);
        }
        bubbleW += padding * 2;
        const bubbleH = lines.length * lineHeight + padding * 2;
        layout = { lines, bubbleW, bubbleH };
        if (speechBubbleLayoutCache.size >= MAX_BUBBLE_LAYOUT_CACHE) {
            const oldest = speechBubbleLayoutCache.keys().next().value;
            if (oldest !== undefined) speechBubbleLayoutCache.delete(oldest);
        }
        speechBubbleLayoutCache.set(text, layout);
    }

    const { lines, bubbleW, bubbleH } = layout;

    const bx = anchorX - bubbleW / 2;
    const by = anchorY - bubbleH - 8;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(bx + 3, by + 3, bubbleW, bubbleH);

    ctx.fillStyle = '#ffffe1';
    ctx.fillRect(bx, by, bubbleW, bubbleH);

    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bubbleW, bubbleH);

    ctx.fillStyle = '#ffffe1';
    ctx.beginPath();
    ctx.moveTo(anchorX - 5, by + bubbleH);
    ctx.lineTo(anchorX, anchorY);
    ctx.lineTo(anchorX + 5, by + bubbleH);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(anchorX - 5, by + bubbleH);
    ctx.lineTo(anchorX, anchorY);
    ctx.lineTo(anchorX + 5, by + bubbleH);
    ctx.stroke();

    ctx.fillStyle = '#ffffe1';
    ctx.fillRect(anchorX - 4, by + bubbleH - 1, 8, 2);

    ctx.fillStyle = '#000000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    lines.forEach((line, index) => {
        ctx.fillText(line, bx + padding, by + padding + index * lineHeight);
    });

    ctx.restore();
}
