import { writable, get } from 'svelte/store';

export interface WindowGeometry {
    left: number;
    top: number;
    width: number;
    height: number;
    isMaximized: boolean;
}

export interface PersistedWindowEntry extends WindowGeometry {
    id: string;
    isOpen: boolean;
    isMinimized: boolean;
    zOrder: number;
}

export interface PersistedDesktopLayout {
    v: 1;
    hasDesktopSession: boolean;
    windows: Record<string, PersistedWindowEntry>;
}

export interface WindowState {
    id: string;
    appId: string;
    title: string;
    icon?: string;
    isOpen: boolean;
    isMinimized: boolean;
    zIndex: number;
    width: number;
    height: number;
    left?: number;
    top?: number;
    isMaximized?: boolean;
    props?: Record<string, any>;
}

export interface AppDefinition {
    id: string;
    title: string;
    icon: string;
    defaultWidth: number;
    defaultHeight: number;
    minWidth: number;
    minHeight: number;
    route: string;
    badge?: string;
    initialMaximized?: boolean;
}

export const APP_REGISTRY: AppDefinition[] = [
    {
        id: 'pfp-app',
        title: 'PFP Maker',
        icon: '🎨',
        defaultWidth: 920,
        defaultHeight: 650,
        minWidth: 580,
        minHeight: 420,
        route: '/pfp'
    },
    {
        id: 'namecard',
        title: 'My Namecard',
        icon: '🪪',
        defaultWidth: 880,
        defaultHeight: 620,
        minWidth: 340,
        minHeight: 420,
        route: '/namecard'
    },
    {
        id: 'chatbox',
        title: 'Global Chat (24h)',
        icon: '💬',
        defaultWidth: 440,
        defaultHeight: 620,
        minWidth: 320,
        minHeight: 400,
        route: '/chat',
        badge: 'LIVE'
    },
    {
        id: 'meme-explorer',
        title: 'Meme Explorer',
        icon: '🦄',
        defaultWidth: 920,
        defaultHeight: 620,
        minWidth: 420,
        minHeight: 360,
        route: '/explorer'
    },
    {
        id: 'jspaint',
        title: 'JS Paint',
        icon: '🖌️',
        defaultWidth: 820,
        defaultHeight: 600,
        minWidth: 320,
        minHeight: 300,
        route: '/paint'
    },
    {
        id: 'minesweeper',
        title: 'Minesweeper',
        icon: '💣',
        defaultWidth: 300,
        defaultHeight: 370,
        minWidth: 260,
        minHeight: 320,
        route: '/minesweeper'
    },
    {
        id: 'privateers-blog',
        title: 'Privateer Blog',
        icon: '🌐',
        defaultWidth: 840,
        defaultHeight: 680,
        minWidth: 320,
        minHeight: 300,
        route: '/blog'
    },
    {
        id: 'roadmap',
        title: 'UwU Roadmap',
        icon: '🗺️',
        defaultWidth: 850,
        defaultHeight: 680,
        minWidth: 340,
        minHeight: 320,
        route: '/roadmap'
    },
    {
        id: 'uwu-world',
        title: 'UwU World (MMO)',
        icon: '🕹️',
        defaultWidth: 1280,
        defaultHeight: 820,
        minWidth: 360,
        minHeight: 400,
        route: '/world',
        badge: 'MMO',
        initialMaximized: true
    }
];

export const isBooting = writable(true);
export const activeWindows = writable<WindowState[]>([]);
export const highestZIndex = writable(20);
export const isDraggingAnyWindow = writable(false);
export const layoutResetTick = writable(0);

// Bottom-Right Docked Chat Drawer State (always starts collapsed on load)
export const isChatDrawerOpen = writable<boolean>(false);
export function openChatDrawer() {
    isChatDrawerOpen.set(true);
}
export function closeChatDrawer() {
    isChatDrawerOpen.set(false);
}
export function toggleChatDrawer() {
    isChatDrawerOpen.update((v) => !v);
}

// ============================================================================
// PERSISTENT DESKTOP WINDOW LAYOUT (`localStorage`)
// ============================================================================
export const DESKTOP_LAYOUT_STORAGE_KEY = 'pfpuwu_window_layout_v1';
const TASKBAR_HEIGHT = 35;
const MIN_VISIBLE_TITLEBAR_X = 160;
const MIN_VISIBLE_TITLEBAR_Y = 44;
const PERSIST_DEBOUNCE_MS = 150;

const VALID_APP_IDS = new Set(APP_REGISTRY.map((a) => a.id));
const savedWindowGeometries = new Map<string, WindowGeometry>();
let persistedSessionSnapshot: PersistedDesktopLayout | null = null;
let persistOpenSet = false;
let persistenceArmed = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function clampNum(v: number, min: number, max: number): number {
    return Math.min(Math.max(v, min), max);
}

function getViewportBounds(vw?: number, vh?: number): { vw: number; vh: number } {
    const isBrowser = typeof window !== 'undefined';
    return {
        vw: vw ?? (isBrowser ? window.innerWidth : 1024),
        vh: vh ?? (isBrowser ? window.innerHeight : 768)
    };
}

/**
 * Clamps saved or live window bounds into the current viewport so titlebars remain reachable
 * across monitor/window-size changes without corrupting stored dimensions unnecessarily.
 */
export function clampWindowGeometry(
    geom: WindowGeometry,
    appDef: Pick<AppDefinition, 'minWidth' | 'minHeight' | 'defaultWidth' | 'defaultHeight'> | undefined,
    vw: number,
    vh: number
): WindowGeometry {
    const safeVw = Math.max(320, Math.floor(vw));
    const availH = Math.max(200, Math.floor(vh) - TASKBAR_HEIGHT);
    const minW = Math.min(appDef?.minWidth ?? 250, safeVw);
    const minH = Math.min(appDef?.minHeight ?? 150, availH);
    const rawW = Number.isFinite(geom.width) ? geom.width : appDef?.defaultWidth ?? 600;
    const rawH = Number.isFinite(geom.height) ? geom.height : appDef?.defaultHeight ?? 450;
    const width = Math.round(clampNum(rawW, minW, safeVw));
    const height = Math.round(clampNum(rawH, minH, availH));

    const minVisibleX = Math.min(width, MIN_VISIBLE_TITLEBAR_X);
    const rawLeft = Number.isFinite(geom.left) ? geom.left : Math.floor((safeVw - width) / 2);
    const rawTop = Number.isFinite(geom.top) ? geom.top : Math.floor((availH - height) / 2);
    const left = Math.round(clampNum(rawLeft, -(width - minVisibleX), Math.max(0, safeVw - minVisibleX)));
    const top = Math.round(clampNum(rawTop, 0, Math.max(0, availH - MIN_VISIBLE_TITLEBAR_Y)));

    return {
        left,
        top,
        width,
        height,
        isMaximized: Boolean(geom.isMaximized)
    };
}

export function loadPersistedDesktopLayout(
    storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null
): PersistedDesktopLayout | null {
    if (!storage) return null;
    try {
        const raw = storage.getItem(DESKTOP_LAYOUT_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== 1 || !parsed.windows || typeof parsed.windows !== 'object') {
            return null;
        }
        const cleanWindows: Record<string, PersistedWindowEntry> = {};
        for (const [id, entry] of Object.entries(parsed.windows as Record<string, any>)) {
            if (!VALID_APP_IDS.has(id) || id === 'chatbox' || !entry || typeof entry !== 'object') {
                continue;
            }
            const appDef = APP_REGISTRY.find((a) => a.id === id);
            if (!appDef) continue;
            cleanWindows[id] = {
                id,
                isOpen: Boolean(entry.isOpen),
                isMinimized: Boolean(entry.isMinimized),
                zOrder: Number.isFinite(entry.zOrder) ? Math.floor(entry.zOrder) : 0,
                left: Number.isFinite(entry.left) ? entry.left : 0,
                top: Number.isFinite(entry.top) ? entry.top : 0,
                width: Number.isFinite(entry.width) ? entry.width : appDef.defaultWidth,
                height: Number.isFinite(entry.height) ? entry.height : appDef.defaultHeight,
                isMaximized: Boolean(entry.isMaximized)
            };
        }
        return {
            v: 1,
            hasDesktopSession: parsed.hasDesktopSession !== false,
            windows: cleanWindows
        };
    } catch {
        return null;
    }
}

export function serializeDesktopLayout(
    windows: WindowState[],
    geometryMap: Map<string, WindowGeometry>,
    baseSnapshot: PersistedDesktopLayout | null,
    includeOpenState: boolean
): PersistedDesktopLayout {
    const out: Record<string, PersistedWindowEntry> = {};

    // Preserve previously stored entries (especially on deep-link routes where only geometry updates)
    if (baseSnapshot?.windows) {
        for (const [id, entry] of Object.entries(baseSnapshot.windows)) {
            if (!VALID_APP_IDS.has(id) || id === 'chatbox') continue;
            const g = geometryMap.get(id);
            out[id] = {
                ...entry,
                ...(g ? g : {})
            };
        }
    }

    if (includeOpenState) {
        // Mark any previously open window not currently in `windows` as closed while keeping geometry
        for (const entry of Object.values(out)) {
            entry.isOpen = false;
            entry.isMinimized = false;
        }

        const sorted = [...windows]
            .filter((w) => VALID_APP_IDS.has(w.id) && w.id !== 'chatbox')
            .sort((a, b) => a.zIndex - b.zIndex);

        sorted.forEach((w, idx) => {
            const g = geometryMap.get(w.id);
            const appDef = APP_REGISTRY.find((a) => a.id === w.id);
            out[w.id] = {
                id: w.id,
                isOpen: Boolean(w.isOpen),
                isMinimized: Boolean(w.isMinimized),
                zOrder: idx,
                left: g?.left ?? w.left ?? 0,
                top: g?.top ?? w.top ?? 0,
                width: g?.width ?? w.width ?? appDef?.defaultWidth ?? 600,
                height: g?.height ?? w.height ?? appDef?.defaultHeight ?? 450,
                isMaximized: g?.isMaximized ?? Boolean(w.isMaximized ?? appDef?.initialMaximized)
            };
        });
    } else {
        // Deep-link route: only update geometries for interacted windows without clobbering `/` open set
        for (const [id, g] of geometryMap.entries()) {
            if (!VALID_APP_IDS.has(id) || id === 'chatbox') continue;
            const prev = out[id];
            out[id] = prev
                ? { ...prev, ...g }
                : { id, isOpen: false, isMinimized: false, zOrder: 0, ...g };
        }
    }

    return {
        v: 1,
        hasDesktopSession: includeOpenState ? true : Boolean(baseSnapshot?.hasDesktopSession),
        windows: out
    };
}

export function flushDesktopLayoutPersistence(
    storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null
): void {
    if (persistTimer !== null) {
        clearTimeout(persistTimer);
        persistTimer = null;
    }
    if (!persistenceArmed || !storage) return;
    const payload = serializeDesktopLayout(
        get(activeWindows),
        savedWindowGeometries,
        persistedSessionSnapshot,
        persistOpenSet
    );
    persistedSessionSnapshot = payload;
    try {
        storage.setItem(DESKTOP_LAYOUT_STORAGE_KEY, JSON.stringify(payload));
    } catch {}
}

function scheduleDesktopLayoutPersist(): void {
    if (!persistenceArmed || typeof window === 'undefined') return;
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
        persistTimer = null;
        flushDesktopLayoutPersistence();
    }, PERSIST_DEBOUNCE_MS);
}

/**
 * Hydrates persisted geometries (always) and open windows (when `restoreOpenWindows` is true on `/`).
 * Returns `true` if a saved `/` desktop session was restored (including an intentionally empty desktop).
 */
export function hydrateDesktopLayout(options: {
    restoreOpenWindows: boolean;
    vw?: number;
    vh?: number;
    storage?: Pick<Storage, 'getItem'> | null;
}): boolean {
    const { vw, vh } = getViewportBounds(options.vw, options.vh);
    const saved = loadPersistedDesktopLayout(options.storage);
    persistedSessionSnapshot = saved;
    persistOpenSet = options.restoreOpenWindows;
    savedWindowGeometries.clear();

    if (saved) {
        for (const entry of Object.values(saved.windows)) {
            savedWindowGeometries.set(entry.id, {
                left: entry.left,
                top: entry.top,
                width: entry.width,
                height: entry.height,
                isMaximized: entry.isMaximized
            });
        }
    }

    if (!options.restoreOpenWindows || !saved || !saved.hasDesktopSession) {
        return false;
    }

    const openEntries = Object.values(saved.windows)
        .filter((e) => e.isOpen)
        .sort((a, b) => a.zOrder - b.zOrder);

    let nextZ = 20;
    const restoredWindows: WindowState[] = [];
    for (const entry of openEntries) {
        const appDef = APP_REGISTRY.find((a) => a.id === entry.id);
        if (!appDef) continue;
        nextZ += 1;
        const clamped = clampWindowGeometry(entry, appDef, vw, vh);
        restoredWindows.push({
            id: appDef.id,
            appId: appDef.id,
            title: appDef.title,
            icon: appDef.icon,
            isOpen: true,
            isMinimized: entry.isMinimized,
            zIndex: nextZ,
            width: clamped.width,
            height: clamped.height,
            left: clamped.left,
            top: clamped.top,
            isMaximized: clamped.isMaximized,
            props: {}
        });
    }

    highestZIndex.set(nextZ);
    activeWindows.set(restoredWindows);
    persistenceArmed = true;
    return true;
}

export function armDesktopLayoutPersistence(includeOpenState: boolean): void {
    persistOpenSet = includeOpenState;
    persistenceArmed = true;
}

export function updateWindowGeometry(
    id: string,
    geom: WindowGeometry,
    vw?: number,
    vh?: number
): void {
    if (!VALID_APP_IDS.has(id) || id === 'chatbox') return;
    const bounds = getViewportBounds(vw, vh);
    // Mobile CSS forces fullscreen windows; never overwrite saved desktop geometry on <= 768px
    if (bounds.vw <= 768) return;

    const appDef = APP_REGISTRY.find((a) => a.id === id);
    const clamped = clampWindowGeometry(geom, appDef, bounds.vw, bounds.vh);
    savedWindowGeometries.set(id, clamped);

    activeWindows.update((windows) => {
        const win = windows.find((w) => w.id === id);
        if (!win) return windows;
        win.left = clamped.left;
        win.top = clamped.top;
        win.width = clamped.width;
        win.height = clamped.height;
        win.isMaximized = clamped.isMaximized;
        return [...windows];
    });
    scheduleDesktopLayoutPersist();
}

export function resetDesktopLayout(
    storage: Pick<Storage, 'removeItem'> | null = typeof window !== 'undefined' ? window.localStorage : null
): void {
    if (persistTimer !== null) {
        clearTimeout(persistTimer);
        persistTimer = null;
    }
    try {
        storage?.removeItem(DESKTOP_LAYOUT_STORAGE_KEY);
    } catch {}
    savedWindowGeometries.clear();
    persistedSessionSnapshot = null;
    persistenceArmed = false;
    isChatDrawerOpen.set(false);
    highestZIndex.set(20);
    activeWindows.set([]);
    layoutResetTick.update((n) => n + 1);

    // Restore default `/` layout (`pfp-app` underneath `meme-explorer`)
    openWindow('pfp-app');
    openWindow('meme-explorer');
    armDesktopLayoutPersistence(true);
}

export function resetOsStoreForTest(): void {
    if (persistTimer !== null) {
        clearTimeout(persistTimer);
        persistTimer = null;
    }
    savedWindowGeometries.clear();
    persistedSessionSnapshot = null;
    persistOpenSet = false;
    persistenceArmed = false;
    isChatDrawerOpen.set(false);
    highestZIndex.set(20);
    activeWindows.set([]);
    layoutResetTick.set(0);
}

export const openWindow = (
    id: string,
    title?: string,
    width?: number,
    height?: number,
    props: Record<string, any> = {}
) => {
    highestZIndex.update((n) => n + 1);
    const newZ = get(highestZIndex);

    const appDef = APP_REGISTRY.find((a) => a.id === id);
    const resolvedTitle = title || appDef?.title || id;
    const resolvedIcon = appDef?.icon || '🗔';
    const { vw, vh } = getViewportBounds();
    const savedGeom = savedWindowGeometries.get(id);
    const clampedSaved = savedGeom ? clampWindowGeometry(savedGeom, appDef, vw, vh) : null;
    const minW = appDef?.minWidth ?? 250;
    const minH = appDef?.minHeight ?? 150;
    const defaultW = Math.min(width ?? appDef?.defaultWidth ?? 600, Math.max(minW, vw - 24));
    const defaultH = Math.min(height ?? appDef?.defaultHeight ?? 450, Math.max(minH, vh - 48));
    const stagger = ((newZ % 5) - 2) * 16;
    const defaultLeft = Math.max(0, Math.floor(vw / 2 - defaultW / 2 + stagger));
    const defaultTop = Math.max(0, Math.floor((vh - TASKBAR_HEIGHT) / 2 - defaultH / 2 + stagger));
    const resolvedWidth = clampedSaved?.width ?? defaultW;
    const resolvedHeight = clampedSaved?.height ?? defaultH;
    const resolvedLeft = clampedSaved?.left ?? defaultLeft;
    const resolvedTop = clampedSaved?.top ?? defaultTop;

    activeWindows.update((windows) => {
        const existing = windows.find((w) => w.id === id);
        if (existing) {
            existing.isOpen = true;
            existing.isMinimized = false;
            existing.zIndex = newZ;
            if (clampedSaved) {
                existing.left = clampedSaved.left;
                existing.top = clampedSaved.top;
                existing.width = clampedSaved.width;
                existing.height = clampedSaved.height;
                existing.isMaximized = clampedSaved.isMaximized;
            } else if (existing.left === undefined || existing.top === undefined) {
                existing.left = resolvedLeft;
                existing.top = resolvedTop;
            }
            if (title) existing.title = title;
            if (Object.keys(props).length > 0) {
                existing.props = { ...(existing.props || {}), ...props };
            }
            return [...windows];
        }

        return [
            ...windows,
            {
                id,
                appId: appDef?.id || id,
                title: resolvedTitle,
                icon: resolvedIcon,
                isOpen: true,
                isMinimized: false,
                zIndex: newZ,
                width: resolvedWidth,
                height: resolvedHeight,
                left: resolvedLeft,
                top: resolvedTop,
                isMaximized: clampedSaved?.isMaximized ?? appDef?.initialMaximized ?? false,
                props
            }
        ];
    });
    scheduleDesktopLayoutPersist();
};

/**
 * Convenience helper to open a user's MySpace page from anywhere (Chatbox, Sticky Note, Taskbar)
 */
export const openUserSpace = (_username?: string) => {
    // MySpace is disabled for now per user request
};

export const closeWindow = (id: string) => {
    activeWindows.update((windows) => {
        const win = windows.find((w) => w.id === id);
        if (win) win.isOpen = false;
        return [...windows];
    });
    scheduleDesktopLayoutPersist();
};

export const focusWindow = (id: string) => {
    const currentHighest = get(highestZIndex);
    const target = get(activeWindows).find((w) => w.id === id);
    if (target && target.zIndex === currentHighest) return;
    highestZIndex.update((n) => n + 1);
    const newZ = get(highestZIndex);
    activeWindows.update((windows) => {
        const win = windows.find((w) => w.id === id);
        if (win) {
            win.zIndex = newZ;
        }
        return [...windows];
    });
    scheduleDesktopLayoutPersist();
};

export const minimizeWindow = (id: string) => {
    activeWindows.update((windows) => {
        const win = windows.find((w) => w.id === id);
        if (win) win.isMinimized = true;
        return [...windows];
    });
    scheduleDesktopLayoutPersist();
};

export const restoreWindow = (id: string) => {
    highestZIndex.update((n) => n + 1);
    const newZ = get(highestZIndex);
    activeWindows.update((windows) => {
        const win = windows.find((w) => w.id === id);
        if (win) {
            win.isMinimized = false;
            win.zIndex = newZ;
        }
        return [...windows];
    });
    scheduleDesktopLayoutPersist();
};
