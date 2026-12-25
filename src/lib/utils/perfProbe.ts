// src/lib/utils/perfProbe.ts
// S2 Query-Gated Performance Telemetry Probe (?perf=1, ?perfPeers=N)
// Zero steady-state overhead when ?perf=1 is absent.

import type { WorldZone } from '$lib/game/isometric/worldMap';

export interface PerfQueryConfig {
    readonly enabled: boolean;
    readonly peerCount: number;
}

export interface PhaseStats {
    count: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
    mean: number;
}

export interface CanvasMemoryEntry {
    label: string;
    width: number;
    height: number;
    rgbaBytes: number;
}

export interface CanvasMemorySnapshot {
    count: number;
    totalRgbaBytes: number;
    totalRgbaMiB: number;
    items: CanvasMemoryEntry[];
}

export interface PerfSnapshot {
    enabled: boolean;
    syntheticPeers: number;
    uptimeMs: number;
    phases: Record<string, PhaseStats>;
    ws: Record<string, { count: number; bytes: number }>;
    storage: {
        getCount: number;
        setCount: number;
        totalMs: number;
        maxMs: number;
        totalSetBytes: number;
    };
    canvas: CanvasMemorySnapshot;
}

export interface SyntheticPerfPeer {
    id: string;
    username: string;
    avatarUrl: string;
    x: number;
    y: number;
    dir: 'NW' | 'NE' | 'SW' | 'SE';
    isWalking: boolean;
    isDancing: boolean;
    danceMove: 'disco' | 'wave' | 'spin' | 'bounce';
    isSpeaking: boolean;
    walkAnimTick: number;
    speechBubble?: { text: string; expiresAt: number };
    hasVaultCrown?: boolean;
    hasHighRollerCrown?: boolean;
}

const MAX_SAMPLES = 240;
const MAX_SYNTHETIC_PEERS = 50;

const SYNTHETIC_SPEECH_LINES = [
    'LFG!! spinning meme roulette right now',
    'who wants a 500 $UWU sakura dojo duel?',
    'drop the bass on PO-98 pattern B!',
    'museum 3D gold trophy looks insane',
    'gm uwu casino — testing 30 peer crowd render'
];

const SYNTHETIC_DANCES: Array<'disco' | 'wave' | 'spin' | 'bounce'> = [
    'disco',
    'wave',
    'spin',
    'bounce'
];
const SYNTHETIC_DIRS: Array<'NW' | 'NE' | 'SW' | 'SE'> = ['SE', 'SW', 'NE', 'NW'];

export function parsePerfQueryConfig(search: string): PerfQueryConfig {
    if (!search) return Object.freeze({ enabled: false, peerCount: 0 });
    const params = new URLSearchParams(search);
    const enabled = params.get('perf') === '1' || params.get('perf') === 'true';
    const rawPeers = parseInt(params.get('perfPeers') || '0', 10);
    const peerCount =
        Number.isFinite(rawPeers) && rawPeers > 0
            ? Math.min(MAX_SYNTHETIC_PEERS, rawPeers)
            : 0;
    return Object.freeze({ enabled: enabled || peerCount > 0, peerCount });
}

export function computePercentiles(values: number[]): PhaseStats {
    const n = values.length;
    if (n === 0) {
        return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
    }
    const sorted = [...values].sort((a, b) => a - b);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += sorted[i];
    const pick = (q: number) => sorted[Math.min(n - 1, Math.floor((n - 1) * q))];
    const round3 = (v: number) => Math.round(v * 1000) / 1000;
    return {
        count: n,
        p50: round3(pick(0.5)),
        p95: round3(pick(0.95)),
        p99: round3(pick(0.99)),
        max: round3(sorted[n - 1]),
        mean: round3(sum / n)
    };
}

class RingBuffer {
    private buf = new Float64Array(MAX_SAMPLES);
    private cursor = 0;
    private filled = 0;

    push(value: number) {
        this.buf[this.cursor] = value;
        this.cursor = (this.cursor + 1) % MAX_SAMPLES;
        if (this.filled < MAX_SAMPLES) this.filled++;
    }

    values(): number[] {
        const out = new Array<number>(this.filled);
        for (let i = 0; i < this.filled; i++) {
            out[i] = this.buf[i];
        }
        return out;
    }

    clear() {
        this.cursor = 0;
        this.filled = 0;
    }
}

export class UwuPerfProbe {
    readonly config: PerfQueryConfig;
    private startedAt = typeof performance !== 'undefined' ? performance.now() : 0;
    private phases = new Map<string, RingBuffer>();
    private wsCounts = new Map<string, { count: number; bytes: number }>();
    private offscreenCanvases = new Map<string, () => { width: number; height: number } | null>();
    private storageStats = {
        getCount: 0,
        setCount: 0,
        totalMs: 0,
        maxMs: 0,
        totalSetBytes: 0
    };
    private cachedSyntheticPeers: { zone: WorldZone; count: number; list: SyntheticPerfPeer[] } | null = null;

    constructor(config: PerfQueryConfig) {
        this.config = config;
    }

    get enabled(): boolean {
        return this.config.enabled;
    }

    recordPhase(name: string, durationMs: number) {
        if (!this.config.enabled) return;
        let ring = this.phases.get(name);
        if (!ring) {
            ring = new RingBuffer();
            this.phases.set(name, ring);
        }
        ring.push(durationMs);
    }

    recordWsEvent(kind: string, bytes = 0) {
        if (!this.config.enabled) return;
        const entry = this.wsCounts.get(kind) || { count: 0, bytes: 0 };
        entry.count++;
        entry.bytes += bytes;
        this.wsCounts.set(kind, entry);
    }

    recordStorageOp(op: 'get' | 'set', durationMs: number, bytes = 0) {
        if (!this.config.enabled) return;
        if (op === 'get') this.storageStats.getCount++;
        else {
            this.storageStats.setCount++;
            this.storageStats.totalSetBytes += bytes;
        }
        this.storageStats.totalMs += durationMs;
        if (durationMs > this.storageStats.maxMs) this.storageStats.maxMs = durationMs;
    }

    registerOffscreenCanvas(label: string, getter: () => { width: number; height: number } | null) {
        if (!this.config.enabled) return;
        this.offscreenCanvases.set(label, getter);
    }

    unregisterOffscreenCanvas(label: string) {
        this.offscreenCanvases.delete(label);
    }

    /**
     * Generates deterministic local-only synthetic peers for Capture B (?perfPeers=30).
     * Strictly render-only — never touches WorldNetworkManager or ProximityVoiceManager.
     */
    getSyntheticPeers(zone: WorldZone, timeMs: number): SyntheticPerfPeer[] {
        const count = this.config.peerCount;
        if (!this.config.enabled || count <= 0) return [];

        if (
            !this.cachedSyntheticPeers ||
            this.cachedSyntheticPeers.zone !== zone ||
            this.cachedSyntheticPeers.count !== count
        ) {
            const centerX = zone === 'forest' ? 10 : zone === 'museum' ? 11 : 12;
            const centerY = zone === 'forest' ? 10 : zone === 'museum' ? 11 : 12;
            const list: SyntheticPerfPeer[] = [];
            for (let i = 0; i < count; i++) {
                const ring = Math.floor(i / 8);
                const angle = ((i % 8) / 8) * Math.PI * 2 + ring * 0.45;
                const radius = 1.6 + ring * 1.45;
                list.push({
                    id: `perf_peer_${i}`,
                    username: `crowd_${String(i + 1).padStart(2, '0')}`,
                    avatarUrl: '/unicorn.png',
                    x: Math.max(3, Math.min(18, centerX + Math.cos(angle) * radius)),
                    y: Math.max(3, Math.min(18, centerY + Math.sin(angle) * radius)),
                    dir: SYNTHETIC_DIRS[i % SYNTHETIC_DIRS.length],
                    isWalking: false,
                    isDancing: i % 2 === 0,
                    danceMove: SYNTHETIC_DANCES[i % SYNTHETIC_DANCES.length],
                    isSpeaking: i < 2,
                    walkAnimTick: 0,
                    speechBubble:
                        i < 5
                            ? {
                                  text: SYNTHETIC_SPEECH_LINES[i % SYNTHETIC_SPEECH_LINES.length],
                                  expiresAt: Number.MAX_SAFE_INTEGER
                              }
                            : undefined,
                    hasVaultCrown: i === 0,
                    hasHighRollerCrown: i === 1
                });
            }
            this.cachedSyntheticPeers = { zone, count, list };
        }

        const tick = timeMs / 180;
        const peers = this.cachedSyntheticPeers.list;
        for (let i = 0; i < peers.length; i++) {
            peers[i].walkAnimTick = tick + i * 0.35;
        }
        return peers;
    }

    getCanvasMemorySnapshot(): CanvasMemorySnapshot {
        const items: CanvasMemoryEntry[] = [];
        if (typeof document !== 'undefined') {
            const domCanvases = document.querySelectorAll('canvas');
            domCanvases.forEach((el, idx) => {
                const w = el.width || 0;
                const h = el.height || 0;
                const label =
                    el.getAttribute('aria-label') ||
                    el.id ||
                    el.className ||
                    `dom_canvas_${idx}`;
                items.push({ label: `dom:${label}`, width: w, height: h, rgbaBytes: w * h * 4 });
            });
        }
        for (const [label, getter] of this.offscreenCanvases.entries()) {
            const c = getter();
            if (!c) continue;
            const w = c.width || 0;
            const h = c.height || 0;
            items.push({ label: `offscreen:${label}`, width: w, height: h, rgbaBytes: w * h * 4 });
        }
        const totalRgbaBytes = items.reduce((sum, item) => sum + item.rgbaBytes, 0);
        return {
            count: items.length,
            totalRgbaBytes,
            totalRgbaMiB: Math.round((totalRgbaBytes / (1024 * 1024)) * 100) / 100,
            items
        };
    }

    getSnapshot(): PerfSnapshot {
        const phases: Record<string, PhaseStats> = {};
        for (const [name, ring] of this.phases.entries()) {
            phases[name] = computePercentiles(ring.values());
        }
        const ws: Record<string, { count: number; bytes: number }> = {};
        for (const [kind, entry] of this.wsCounts.entries()) {
            ws[kind] = { ...entry };
        }
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        return {
            enabled: this.config.enabled,
            syntheticPeers: this.config.peerCount,
            uptimeMs: Math.round(now - this.startedAt),
            phases,
            ws,
            storage: {
                ...this.storageStats,
                totalMs: Math.round(this.storageStats.totalMs * 1000) / 1000,
                maxMs: Math.round(this.storageStats.maxMs * 1000) / 1000
            },
            canvas: this.getCanvasMemorySnapshot()
        };
    }

    reset() {
        this.startedAt = typeof performance !== 'undefined' ? performance.now() : 0;
        for (const ring of this.phases.values()) ring.clear();
        this.wsCounts.clear();
        this.storageStats = {
            getCount: 0,
            setCount: 0,
            totalMs: 0,
            maxMs: 0,
            totalSetBytes: 0
        };
    }
}

let cachedProbe: UwuPerfProbe | null = null;

export function getPerfProbe(): UwuPerfProbe {
    if (cachedProbe) return cachedProbe;
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const config = parsePerfQueryConfig(search);
    cachedProbe = new UwuPerfProbe(config);
    if (config.enabled && typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__uwuPerf = {
            getSnapshot: () => cachedProbe!.getSnapshot(),
            getCanvasMemory: () => cachedProbe!.getCanvasMemorySnapshot(),
            reset: () => cachedProbe!.reset(),
            config
        };
    }
    return cachedProbe;
}
