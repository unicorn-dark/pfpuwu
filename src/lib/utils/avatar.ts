// src/lib/utils/avatar.ts
import { LAYER_ORDER, TRAITS, getCachedTraitImage } from './traits';

// Unified single bare-key (`${compactUrl}` @ 128px) LRU cache:
// 192 entries * ~14 KB PNG dataUrl = ~2.6 MB JS heap, 0 GPU VRAM (temp canvas zeroed post-toBlob),
// avoiding eviction thrash across 150-msg Chatbox + Leaderboard + 40-peer World!
const MAX_RENDERED_AVATAR_CACHE = 192;
const renderedAvatarCache = new Map<string, string>();
const pendingRenderPromises = new Map<string, Promise<{ dataUrl: string; blob: Blob | null }>>();

function avatarCacheGet(key: string): string | undefined {
    const val = renderedAvatarCache.get(key);
    if (val !== undefined) {
        renderedAvatarCache.delete(key);
        renderedAvatarCache.set(key, val);
    }
    return val;
}

function avatarCacheSet(key: string, dataUrl: string): void {
    if (renderedAvatarCache.has(key)) {
        renderedAvatarCache.delete(key);
    } else if (renderedAvatarCache.size >= MAX_RENDERED_AVATAR_CACHE) {
        const oldestKey = renderedAvatarCache.keys().next().value;
        if (oldestKey !== undefined) renderedAvatarCache.delete(oldestKey);
    }
    renderedAvatarCache.set(key, dataUrl);
}

/**
 * Encodes a trait index map into a compact ~28-byte URL (`/unicorn.png?t=0.1.2.1.0.1.1`)
 * so we NEVER store or broadcast 35 KB base64 PNG strings in Supabase DB or Realtime.
 */
export function encodeAvatarTraitsUrl(traits?: Record<string, number> | null): string {
    if (!traits || typeof traits !== 'object' || Object.keys(traits).length === 0) {
        return '/unicorn.png';
    }
    const indices = LAYER_ORDER.map((layer) => {
        const val = traits[layer];
        return typeof val === 'number' && val >= 0 ? Math.floor(val) : layer === 'body' ? 0 : 0;
    });
    return `/unicorn.png?t=${indices.join('.')}`;
}

/**
 * Decodes a compact `/unicorn.png?t=0.1.2.1.0.1.1` URL back into a traits record.
 */
export function decodeAvatarTraitsUrl(url?: string | null): Record<string, number> | null {
    if (!url || typeof url !== 'string') return null;
    const qIdx = url.indexOf('?t=');
    if (qIdx === -1) return null;
    const raw = url.slice(qIdx + 3).split('&')[0];
    const parts = raw.split('.').map((n) => parseInt(n, 10));
    if (parts.length !== LAYER_ORDER.length || parts.some((n) => isNaN(n) || n < 0)) {
        return null;
    }
    const traits: Record<string, number> = {};
    LAYER_ORDER.forEach((layer, idx) => {
        traits[layer] = parts[idx];
    });
    return traits;
}

/**
 * Converts any avatar URL + traits into a compact, database/network-safe URL (< 100 bytes).
 * Strictly strips `data:image/...` base64 strings and external `twimg.com` URLs.
 */
export function toCompactAvatarUrl(
    avatarUrl?: string | null,
    traits?: Record<string, number> | null
): string {
    if (traits && typeof traits === 'object' && Object.keys(traits).length > 0) {
        return encodeAvatarTraitsUrl(traits);
    }
    if (avatarUrl && decodeAvatarTraitsUrl(avatarUrl)) {
        return avatarUrl;
    }
    if (
        avatarUrl &&
        !avatarUrl.startsWith('data:image/') &&
        !avatarUrl.includes('twimg.com') &&
        avatarUrl.length < 240
    ) {
        return avatarUrl;
    }
    return '/unicorn.png';
}

/**
 * Returns the ordered `/traits/...` static image paths for a traits record.
 */
export function getTraitLayerPaths(traits: Record<string, number>): string[] {
    const paths: string[] = [];
    LAYER_ORDER.forEach((layerName) => {
        const selectedIndex = traits[layerName] ?? 0;
        const traitObj = TRAITS[layerName]?.[selectedIndex];
        if (traitObj && traitObj.src) {
            paths.push(traitObj.src);
        }
    });
    return paths;
}

/**
 * Renders the avatar character traits with a 100% transparent background
 * (NO background color and NO ring). Uses an in-memory cache to avoid redundant canvas renders.
 */
export async function renderTransparentAvatar(
    traits: Record<string, number>,
    size = 128,
    needBlob = false
): Promise<{ dataUrl: string; blob: Blob | null }> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return { dataUrl: '/unicorn.png', blob: null };
    }

    const bareKey = encodeAvatarTraitsUrl(traits);
    // Unify all UI/Chatbox/World displays on a single bare key @ 128px; render 256px uncached only for Blob uploads
    const renderSize = needBlob ? size : 128;
    if (!needBlob) {
        const cached = avatarCacheGet(bareKey);
        if (cached) {
            return { dataUrl: cached, blob: null };
        }
        const inflight = pendingRenderPromises.get(bareKey);
        if (inflight) {
            return inflight;
        }
    }

    const renderJob = (async () => {
        const canvas = document.createElement('canvas');
        canvas.width = renderSize;
        canvas.height = renderSize;
        try {
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                return { dataUrl: '/unicorn.png', blob: null };
            }

            ctx.clearRect(0, 0, renderSize, renderSize);
            const imagePathsToLoad = getTraitLayerPaths(traits);
            const images = await Promise.all(imagePathsToLoad.map((src) => getCachedTraitImage(src)));

            images.forEach((img) => {
                if (img) {
                    ctx.drawImage(img, 0, 0, renderSize, renderSize);
                }
            });

            const dataUrl = canvas.toDataURL('image/png');
            if (!needBlob) {
                avatarCacheSet(bareKey, dataUrl);
            }

            const blob = needBlob
                ? await new Promise<Blob | null>((resolve) =>
                      canvas.toBlob((b) => resolve(b), 'image/png')
                  )
                : null;

            return { dataUrl, blob };
        } finally {
            // Release backing store strictly AFTER async canvas.toBlob() finishes!
            canvas.width = 0;
            canvas.height = 0;
        }
    })();

    if (!needBlob) {
        pendingRenderPromises.set(bareKey, renderJob);
        const cleanup = () => {
            pendingRenderPromises.delete(bareKey);
        };
        renderJob.then(cleanup, cleanup);
    }

    return renderJob;
}

/**
 * Synchronously returns a cached rendered `data:image/png` URL for a compact `/unicorn.png?t=...` URL
 * (or kicks off a background render and invokes `onRendered` when ready).
 */
export function resolveClientAvatarSrc(
    avatarUrl?: string | null,
    traits?: Record<string, number> | null,
    onRendered?: (dataUrl: string) => void
): string {
    if (typeof window === 'undefined') return '/unicorn.png';

    const decoded =
        traits && Object.keys(traits).length > 0
            ? traits
            : decodeAvatarTraitsUrl(avatarUrl);

    if (decoded) {
        const key = encodeAvatarTraitsUrl(decoded);
        const cached = avatarCacheGet(key);
        if (cached) return cached;

        renderTransparentAvatar(decoded, 128, false).then(({ dataUrl }) => {
            if (dataUrl && onRendered) onRendered(dataUrl);
        });
        return '/unicorn.png';
    }

    if (!avatarUrl || avatarUrl.includes('twimg.com')) {
        return '/unicorn.png';
    }
    return avatarUrl;
}

/**
 * Action for `<img>` elements (`use:hydrateTraitAvatar={avatarUrl}`) that automatically
 * replaces `/unicorn.png?t=...` compact trait URLs with the rendered transparent PNG.
 */
export function hydrateTraitAvatar(node: HTMLImageElement, initialUrl?: string | null) {
    let currentUrl = initialUrl;

    function update(url?: string | null) {
        currentUrl = url;
        if (url && url.startsWith('data:image/')) {
            node.src = url;
            return;
        }
        const decoded = decodeAvatarTraitsUrl(url) || getDefaultAvatarTraits();
        const key = encodeAvatarTraitsUrl(decoded);
        const cached = avatarCacheGet(key);
        if (cached) {
            node.src = cached;
            return;
        }
        renderTransparentAvatar(decoded, 128, false).then(({ dataUrl }) => {
            if (currentUrl === url && dataUrl) {
                node.src = dataUrl;
            }
        });
    }

    update(initialUrl);

    return {
        update
    };
}

/**
 * Returns default initial traits for a brand new persona
 */
export function getDefaultAvatarTraits(): Record<string, number> {
    const traits: Record<string, number> = {};
    LAYER_ORDER.forEach((layer) => {
        traits[layer] = layer === 'body' ? 0 : 1;
    });
    return traits;
}
