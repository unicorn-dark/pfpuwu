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
// Bounded LRU cache prevents unbounded RGBA memory growth on mobile Safari.
const MAX_TRAIT_CACHE = 96;
export const traitImageCache = new Map<string, HTMLImageElement>();
const traitInflightPromises = new Map<string, Promise<HTMLImageElement | null>>();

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

function lruGet(key: string): HTMLImageElement | undefined {
    const val = traitImageCache.get(key);
    if (val) {
        traitImageCache.delete(key);
        traitImageCache.set(key, val);
    }
    return val;
}

function lruSet(key: string, img: HTMLImageElement): void {
    if (traitImageCache.has(key)) {
        traitImageCache.delete(key);
    } else if (traitImageCache.size >= MAX_TRAIT_CACHE) {
        const oldestKey = traitImageCache.keys().next().value;
        if (oldestKey !== undefined) {
            traitImageCache.delete(oldestKey);
        }
    }
    traitImageCache.set(key, img);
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
    options?: { hd?: boolean }
): Promise<HTMLImageElement | null> {
    if (!src) return Promise.resolve(null);
    const useHd = Boolean(options?.hd);
    const targetUrl = useHd ? src : toRuntimeTraitUrl(src);

    const cached = lruGet(targetUrl);
    if (cached) return Promise.resolve(cached);

    if (typeof window === "undefined") return Promise.resolve(null);

    const inflight = traitInflightPromises.get(targetUrl);
    if (inflight) return inflight;

    const promise = (async () => {
        try {
            let img = await loadSingleTraitUrl(targetUrl);
            if (!img && targetUrl !== src) {
                img = await loadSingleTraitUrl(src);
            }
            if (img) {
                lruSet(targetUrl, img);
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
