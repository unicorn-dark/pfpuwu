import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
    DESKTOP_LAYOUT_STORAGE_KEY,
    activeWindows,
    armDesktopLayoutPersistence,
    clampWindowGeometry,
    closeWindow,
    flushDesktopLayoutPersistence,
    focusWindow,
    highestZIndex,
    hydrateDesktopLayout,
    isChatDrawerOpen,
    loadPersistedDesktopLayout,
    minimizeWindow,
    openChatDrawer,
    openWindow,
    resetDesktopLayout,
    resetOsStoreForTest,
    restoreWindow,
    updateWindowGeometry
} from '$lib/stores/os';

function makeMockStorage() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
            map.set(k, v);
        },
        removeItem: (k: string) => {
            map.delete(k);
        }
    };
}

describe('persistent desktop window layout (localStorage)', () => {
    const origWindow = (globalThis as any).window;
    const origLocalStorage = (globalThis as any).localStorage;
    let storage: ReturnType<typeof makeMockStorage>;

    beforeEach(() => {
        storage = makeMockStorage();
        (globalThis as any).localStorage = storage;
        (globalThis as any).window = {
            innerWidth: 1440,
            innerHeight: 900,
            localStorage: storage
        };
        resetOsStoreForTest();
    });

    afterEach(() => {
        resetOsStoreForTest();
        if (origWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = origWindow;
        }
        if (origLocalStorage === undefined) {
            delete (globalThis as any).localStorage;
        } else {
            (globalThis as any).localStorage = origLocalStorage;
        }
    });

    it('round-trips open windows, minimized state, z-order, maximized state, and closed window geometry', () => {
        // First visit on `/`
        expect(hydrateDesktopLayout({ restoreOpenWindows: true, vw: 1440, vh: 900, storage })).toBe(false);
        openWindow('pfp-app');
        openWindow('meme-explorer');
        openWindow('minesweeper');
        armDesktopLayoutPersistence(true);

        // Move/resize PFP Maker, then close it (geometry must survive close!)
        updateWindowGeometry('pfp-app', { left: 48, top: 64, width: 720, height: 560, isMaximized: false }, 1440, 900);
        closeWindow('pfp-app');

        // Maximize Meme Explorer while keeping its un-maximized bounds
        updateWindowGeometry('meme-explorer', { left: 120, top: 80, width: 960, height: 640, isMaximized: true }, 1440, 900);

        // Move & minimize Minesweeper
        updateWindowGeometry('minesweeper', { left: 980, top: 140, width: 320, height: 390, isMaximized: false }, 1440, 900);
        minimizeWindow('minesweeper');

        // Expand Global Chat during session (must NOT persist open across reloads)
        openChatDrawer();
        expect(get(isChatDrawerOpen)).toBe(true);

        flushDesktopLayoutPersistence(storage);

        // Simulate fresh page reload
        resetOsStoreForTest();
        expect(get(isChatDrawerOpen)).toBe(false);

        const restored = hydrateDesktopLayout({ restoreOpenWindows: true, vw: 1440, vh: 900, storage });
        expect(restored).toBe(true);
        // Global Chat always stays collapsed on load
        expect(get(isChatDrawerOpen)).toBe(false);

        const wins = get(activeWindows);
        expect(wins.map((w) => w.id).sort()).toEqual(['meme-explorer', 'minesweeper']);

        const meme = wins.find((w) => w.id === 'meme-explorer')!;
        expect(meme.isOpen).toBe(true);
        expect(meme.isMinimized).toBe(false);
        expect(meme.isMaximized).toBe(true);
        expect(meme.left).toBe(120);
        expect(meme.top).toBe(80);
        expect(meme.width).toBe(960);
        expect(meme.height).toBe(640);

        const mine = wins.find((w) => w.id === 'minesweeper')!;
        expect(mine.isOpen).toBe(true);
        expect(mine.isMinimized).toBe(true);
        expect(mine.left).toBe(980);
        expect(mine.top).toBe(140);

        // Reopening previously closed PFP Maker restores its remembered size & position!
        openWindow('pfp-app');
        const pfp = get(activeWindows).find((w) => w.id === 'pfp-app')!;
        expect(pfp.left).toBe(48);
        expect(pfp.top).toBe(64);
        expect(pfp.width).toBe(720);
        expect(pfp.height).toBe(560);
        expect(pfp.zIndex).toBe(get(highestZIndex));
    });

    it('respects an intentionally empty desktop when all windows were closed', () => {
        openWindow('pfp-app');
        openWindow('meme-explorer');
        armDesktopLayoutPersistence(true);

        closeWindow('pfp-app');
        closeWindow('meme-explorer');
        flushDesktopLayoutPersistence(storage);

        resetOsStoreForTest();
        const restored = hydrateDesktopLayout({ restoreOpenWindows: true, vw: 1440, vh: 900, storage });
        expect(restored).toBe(true);
        expect(get(activeWindows)).toEqual([]);
    });

    it('clamps off-screen large-monitor coordinates safely when restoring on a smaller laptop viewport', () => {
        const clamped = clampWindowGeometry(
            { left: 2200, top: 1200, width: 1200, height: 950, isMaximized: false },
            { minWidth: 420, minHeight: 360, defaultWidth: 920, defaultHeight: 620 },
            1024,
            640
        );
        expect(clamped.width).toBe(1024);
        expect(clamped.height).toBe(640 - 35);
        expect(clamped.top).toBeGreaterThanOrEqual(0);
        expect(clamped.top).toBeLessThanOrEqual(640 - 35 - 44);
        expect(clamped.left).toBeLessThanOrEqual(1024 - 160);
    });

    it('preserves `/` open-window set while restoring & updating geometry on deep-link routes', () => {
        // User has Meme Explorer open and PFP Maker closed on `/`
        openWindow('pfp-app');
        openWindow('meme-explorer');
        armDesktopLayoutPersistence(true);
        closeWindow('pfp-app');
        updateWindowGeometry('meme-explorer', { left: 90, top: 70, width: 900, height: 610, isMaximized: false }, 1440, 900);
        flushDesktopLayoutPersistence(storage);

        // User visits `/world` directly: only `uwu-world` opens, user resizes it
        resetOsStoreForTest();
        const restoredOpen = hydrateDesktopLayout({ restoreOpenWindows: false, vw: 1440, vh: 900, storage });
        expect(restoredOpen).toBe(false);
        armDesktopLayoutPersistence(false);
        openWindow('uwu-world');
        updateWindowGeometry('uwu-world', { left: 40, top: 20, width: 1200, height: 780, isMaximized: false }, 1440, 900);
        flushDesktopLayoutPersistence(storage);

        // Next visit to `/`: Meme Explorer is STILL open, PFP Maker is STILL closed, AND uwu-world geometry is remembered!
        resetOsStoreForTest();
        const restoredRoot = hydrateDesktopLayout({ restoreOpenWindows: true, vw: 1440, vh: 900, storage });
        expect(restoredRoot).toBe(true);
        const wins = get(activeWindows);
        expect(wins.map((w) => w.id)).toEqual(['meme-explorer']);
        expect(wins[0].left).toBe(90);

        openWindow('uwu-world');
        const world = get(activeWindows).find((w) => w.id === 'uwu-world')!;
        expect(world.left).toBe(40);
        expect(world.top).toBe(20);
        expect(world.width).toBe(1200);
        expect(world.height).toBe(780);
        expect(world.isMaximized).toBe(false);
    });

    it('never overwrites saved desktop geometry when interacting on mobile viewports (<=768px)', () => {
        openWindow('meme-explorer');
        armDesktopLayoutPersistence(true);
        updateWindowGeometry('meme-explorer', { left: 150, top: 90, width: 880, height: 600, isMaximized: false }, 1440, 900);
        flushDesktopLayoutPersistence(storage);

        // Simulate mobile viewport attempt to commit fullscreen dimensions
        updateWindowGeometry('meme-explorer', { left: 0, top: 0, width: 390, height: 809, isMaximized: true }, 390, 844);
        flushDesktopLayoutPersistence(storage);

        const persisted = loadPersistedDesktopLayout(storage)!;
        expect(persisted.windows['meme-explorer'].left).toBe(150);
        expect(persisted.windows['meme-explorer'].width).toBe(880);
        expect(persisted.windows['meme-explorer'].isMaximized).toBe(false);
    });

    it('ignores removed/unknown app IDs, corrupt JSON, and QuotaExceededError safely', () => {
        storage.setItem(DESKTOP_LAYOUT_STORAGE_KEY, '{corrupt json');
        expect(loadPersistedDesktopLayout(storage)).toBeNull();

        storage.setItem(
            DESKTOP_LAYOUT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                hasDesktopSession: true,
                windows: {
                    myspace: { id: 'myspace', isOpen: true, isMinimized: false, zOrder: 1, left: 10, top: 10, width: 500, height: 400, isMaximized: false },
                    'pfp-app': { id: 'pfp-app', isOpen: true, isMinimized: false, zOrder: 2, left: NaN, top: 50, width: 800, height: 600, isMaximized: false }
                }
            })
        );
        const parsed = loadPersistedDesktopLayout(storage)!;
        expect(parsed.windows['myspace']).toBeUndefined();
        expect(parsed.windows['pfp-app']).toBeDefined();

        // QuotaExceededError must never throw
        const throwingStorage = {
            setItem() {
                throw new Error('QuotaExceededError');
            }
        };
        armDesktopLayoutPersistence(true);
        expect(() => flushDesktopLayoutPersistence(throwingStorage)).not.toThrow();
    });

    it('resets desktop layout cleanly to default pfp-app + meme-explorer and tracks focus/restore z-order', () => {
        openWindow('minesweeper');
        armDesktopLayoutPersistence(true);
        focusWindow('minesweeper');
        minimizeWindow('minesweeper');
        restoreWindow('minesweeper');
        flushDesktopLayoutPersistence(storage);

        resetDesktopLayout(storage);
        expect(storage.getItem(DESKTOP_LAYOUT_STORAGE_KEY)).toBeNull();
        expect(get(activeWindows).map((w) => w.id)).toEqual(['pfp-app', 'meme-explorer']);
    });
});
