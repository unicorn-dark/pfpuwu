// src/lib/utils/traits.ts

export const LAYER_ORDER = [
    "body",
    "face",
    "eyes",
    "head",
    "costume",
    "accessory",
    "horn",
];

export const BACKGROUND_OPTIONS = [
    { name: "Pitch Black", hex: "#000000" },
    { name: "Midnight Blue", hex: "#000033" },
    { name: "Deep Navy", hex: "#000080" },
    { name: "Dark Crimson", hex: "#4A0404" },
    { name: "Bordeaux", hex: "#660033" },
    { name: "Deep Eggplant", hex: "#301934" },
    { name: "Indigo", hex: "#4B0082" },
    { name: "Plum", hex: "#483248" },
    { name: "Void Purple", hex: "#2E0854" },
];

export interface TraitItem {
    name: string;
    src: string | null;
}

export interface RingOption {
    name: string;
    id: string | null;
}

import traitFiles from './traitFiles.json';

export const ALL_TRAIT_SRC_PATHS: string[] = traitFiles;
export const TRAITS: Record<string, TraitItem[]> = {};
export const RING_OPTIONS: RingOption[] = [{ name: "None", id: null }];

LAYER_ORDER.forEach((layer) => {
    TRAITS[layer] = layer === "body" ? [] : [{ name: "None", src: null }];
});

traitFiles.forEach((publicUrl) => {
    const parts = publicUrl.split("/");
    const fileName = parts.pop() as string;
    const folderName = parts.pop() as string;

    if (folderName === "background") return;

    let cleanName = fileName.replace(".png", "").replace(/[-_]/g, " ");
    cleanName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);

    if (folderName === "ring") {
        if (fileName.startsWith("top-ring")) {
            const colorId = fileName
                .replace("top-ring-", "")
                .replace(".png", "");
            RING_OPTIONS.push({ name: `Color ${colorId}`, id: colorId });
        }
    } else if (TRAITS[folderName]) {
        TRAITS[folderName].push({ name: cleanName, src: publicUrl });
    }
});

RING_OPTIONS.sort((a, b) => {
    if (!a.id) return -1;
    if (!b.id) return 1;
    return parseInt(a.id) - parseInt(b.id);
});

// Global in-memory image cache shared between BIOS loader, PFP Maker, and UwU World.
// Bounded by BOTH entry count AND decoded RGBA byte budget to prevent mobile Safari Jetsam OOM.
const MAX_TRAIT_CACHE = 96;
export const MAX_TRAIT_CACHE_BYTES = 32 * 1024 * 1024; // 32 MiB decoded RGBA ceiling
export const MAX_CACHED_TRAIT_DIM = 512; // Refuse to pin 2048x2048 (16 MiB) HD PNGs into shared LRU

export const traitImageCache = new Map<string, HTMLImageElement>();
const traitImageBytes = new Map<string, number>();
let totalTraitCacheBytes = 0;
const traitInflightPromises = new Map<string, Promise<HTMLImageElement | null>>();

export function estimateImageRgbaBytes(img: { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }): number {
    const w = img.naturalWidth || img.width || 256;
    const h = img.naturalHeight || img.height || 256;
    return w * h * 4;
}

export function getTraitCacheRgbaBytes(): number {
    return totalTraitCacheBytes;
}

/**
 * Maps a full-res `/traits/.../*.png` URL to the compact `256x256` WebP runtime sprite
 * under `/traits-256/.../*.webp`. Non-trait URLs pass through unchanged.
 */
export function toRuntimeTraitUrl(src: string): string {
    if (!src) return src;
    if (src.startsWith('/traits/') && /\.png$/i.test(src)) {
        return src.replace(/^\/traits\//, '/traits-256/').replace(/\.png$/i, '.webp');
    }
    return src;
}

export function isTraitImageCached(src: string, options?: { hd?: boolean }): boolean {
    if (!src) return false;
    const targetUrl = options?.hd ? src : toRuntimeTraitUrl(src);
    return traitImageCache.has(targetUrl);
}

function lruDelete(key: string): void {
    const prevBytes = traitImageBytes.get(key) || 0;
    if (traitImageCache.delete(key)) {
        traitImageBytes.delete(key);
        totalTraitCacheBytes = Math.max(0, totalTraitCacheBytes - prevBytes);
    }
}

function lruGet(key: string): HTMLImageElement | undefined {
    const val = traitImageCache.get(key);
    if (val) {
        traitImageCache.delete(key);
        traitImageCache.set(key, val);
    }
    return val;
}

export function lruSetTraitImage(key: string, img: HTMLImageElement): boolean {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    // Refuse to pin HD (>512px, e.g. 2048x2048 = 16 MiB) PNGs so a missing-WebP 404 fallback
    // never evicts all 96 cached 256x256 runtime WebPs.
    if (w > MAX_CACHED_TRAIT_DIM || h > MAX_CACHED_TRAIT_DIM) {
        return false;
    }

    const bytes = estimateImageRgbaBytes(img);
    if (bytes > MAX_TRAIT_CACHE_BYTES) return false;

    if (traitImageCache.has(key)) {
        lruDelete(key);
    }
    while (
        traitImageCache.size >= MAX_TRAIT_CACHE ||
        (traitImageCache.size > 0 && totalTraitCacheBytes + bytes > MAX_TRAIT_CACHE_BYTES)
    ) {
        const oldestKey = traitImageCache.keys().next().value;
        if (oldestKey === undefined) break;
        lruDelete(oldestKey);
    }
    traitImageCache.set(key, img);
    traitImageBytes.set(key, bytes);
    totalTraitCacheBytes += bytes;
    return true;
}

export function clearTraitImageCache(): void {
    traitImageCache.clear();
    traitImageBytes.clear();
    totalTraitCacheBytes = 0;
}

function loadSingleTraitUrl(url: string): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

export function getCachedTraitImage(
    src: string,
    options?: { hd?: boolean; cache?: boolean }
): Promise<HTMLImageElement | null> {
    if (!src) return Promise.resolve(null);
    const useHd = Boolean(options?.hd);
    const allowCache = options?.cache !== false && !useHd;
    const targetUrl = useHd ? src : toRuntimeTraitUrl(src);

    if (allowCache) {
        const cached = lruGet(targetUrl);
        if (cached) return Promise.resolve(cached);
    }

    if (typeof window === "undefined") return Promise.resolve(null);

    if (!allowCache) {
        return loadSingleTraitUrl(targetUrl);
    }

    const inflight = traitInflightPromises.get(targetUrl);
    if (inflight) return inflight;

    const promise = (async () => {
        try {
            let img = await loadSingleTraitUrl(targetUrl);
            if (!img && targetUrl !== src) {
                img = await loadSingleTraitUrl(src);
            }
            if (img) {
                lruSetTraitImage(targetUrl, img);
            } else {
                console.warn(`Failed to load: ${src}`);
            }
            return img;
        } finally {
            traitInflightPromises.delete(targetUrl);
        }
    })();

    traitInflightPromises.set(targetUrl, promise);
    return promise;
}
