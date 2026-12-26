// src/lib/game/activities/barState.ts
/**
 * Lazy-loaded state machine, 6-substance catalog, 2-slot named combos,
 * injectable-RNG Tier 2+ Alcohol Wildcard FSM (10% 10s Blackout / 10% Puke),
 * and clearance-guarded dual-layer movement physics for the Interactive Neon Bar.
 */

import { getIsoDirection, type IsoDirection } from '../isometric/isoMath';
import { getPortalsForZone, type WorldZone } from '../isometric/stationRegistry';
import { getPointClearance } from '../isometric/worldMap';
import type {
    BarActiveSlot,
    BarFxSnapshot,
    BarMenuActionId,
    BarMoveStepInput,
    BarMoveStepResult,
    BarPuddle,
    BarSubstanceId,
    BarSubstanceSpec,
    BarTickContext,
    BarWildcardEvent,
    BarWireCode,
    PeerBarFx
} from './barTypes';

export const BAR_MAX_SLOTS = 2;
export const BAR_MAX_DURATION_MS = 45_000;
export const BAR_RAMP_IN_MS = 1_500;
export const BAR_COMEDOWN_MS = 3_000;
export const BAR_BLACKOUT_DURATION_MS = 10_000;
export const BAR_BLACKOUT_IMMUNE_MS = 25_000;
export const BAR_PUKE_ANIM_MS = 1_600;
export const BAR_PUKE_IMMUNE_MS = 10_000;
export const BAR_PUDDLE_TTL_MS = 22_000;
export const BAR_PUDDLE_MAX = 12;
export const BAR_WILDCARD_INTERVAL_MS = 15_000;
export const BAR_PORTAL_SUPPRESS_DIST = 1.6;
export const BAR_WATER_FADE_MS = 350;
export const BAR_MAX_STEP_TILES = 0.9;
export const BAR_SOFT_FX_KEY = 'pfpuwu_bar_soft_fx';

export const BAR_SUBSTANCE_ORDER: readonly BarSubstanceId[] = [
    'alcohol',
    'cocaine',
    'lsd',
    'lean',
    'nitrous',
    'absinthe'
] as const;

export const BAR_SUBSTANCE_CATALOG: Record<BarSubstanceId, BarSubstanceSpec> = {
    alcohol: {
        id: 'alcohol',
        code: 'a',
        name: 'Neon Shots',
        icon: '🥃',
        tagline: 'Stagger weave, double-vision & wildcards',
        accent: '#ff9100',
        durationMs: 25_000,
        tierLabels: ['Tipsy', 'Hammered ⚠️', 'Wasted ☠️'],
        riskNote: 'T2+: 10% Blackout / 10% Boot & Rally'
    },
    cocaine: {
        id: 'cocaine',
        code: 'c',
        name: 'Neon Snow',
        icon: '❄️',
        tagline: '1.55× sprint, Sandevistan ghosts & hyper focus',
        accent: '#00f0ff',
        durationMs: 22_000,
        tierLabels: ['Wired', 'Overclocked', 'Hyperdrive']
    },
    lsd: {
        id: 'lsd',
        code: 'l',
        name: 'Cosmic Blotter',
        icon: '🌈',
        tagline: '6-fold prism, intergalactic nebula & Lydian echo',
        accent: '#d500f9',
        durationMs: 30_000,
        tierLabels: ['Shimmering', 'Kaleidoscope', 'Transcendent']
    },
    lean: {
        id: 'lean',
        code: 'p',
        name: 'Purple Syrup',
        icon: '🍇',
        tagline: 'Slow-mo drip, screwed tempo & chill lean',
        accent: '#9c27b0',
        durationMs: 26_000,
        tierLabels: ['Syrupy', 'Chopped', 'Screwed']
    },
    nitrous: {
        id: 'nitrous',
        code: 'n',
        name: 'Galaxy Balloon',
        icon: '🎈',
        tagline: '2.4 Hz shockwave rings, zero-G hops & wah-wah',
        accent: '#76ff03',
        durationMs: 15_000,
        tierLabels: ['Floaty', 'Zero-G', 'Orbiting']
    },
    absinthe: {
        id: 'absinthe',
        code: 'g',
        name: 'Green Fairy',
        icon: '🧚',
        tagline: 'Emerald mist, astral silhouette & celesta shimmer',
        accent: '#00e676',
        durationMs: 25_000,
        tierLabels: ['Lucid', 'Mirage', 'Astral']
    }
};

export const BAR_WIRE_TO_ID: Record<BarWireCode, BarSubstanceId> = {
    a: 'alcohol',
    c: 'cocaine',
    l: 'lsd',
    p: 'lean',
    n: 'nitrous',
    g: 'absinthe'
};

export const BAR_VALID_WIRE_CODES = new Set<string>(['a', 'c', 'l', 'p', 'n', 'g']);

export const BAR_COMBOS: Record<string, { id: string; name: string; icon: string }> = {
    'a+c': { id: 'crossfaded', name: 'Crossfaded', icon: '⚡' },
    'l+n': { id: 'hyperdimensional', name: 'Hyperdimensional', icon: '🌌' },
    'c+p': { id: 'speedball', name: 'Speedball Paradox', icon: '☯️' },
    'a+g': { id: 'bohemian', name: 'Bohemian Blackout', icon: '💚' },
    'g+l': { id: 'astral_oracle', name: 'Astral Oracle', icon: '🔮' }
};

export const BAR_WIRE_COLORS: Record<BarWireCode, string> = {
    a: '#ff9100',
    c: '#00f0ff',
    l: '#d500f9',
    p: '#b388ff',
    n: '#76ff03',
    g: '#00e676'
};

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
    return t * t * (3 - 2 * t);
}

export function resolveCombo(slots: readonly BarActiveSlot[]): {
    comboId: string | null;
    comboName: string | null;
    comboIcon: string | null;
} {
    if (slots.length < 2) {
        return { comboId: null, comboName: null, comboIcon: null };
    }
    const pair = [slots[0].code, slots[1].code].sort().join('+');
    const known = BAR_COMBOS[pair];
    if (known) {
        return { comboId: known.id, comboName: known.name, comboIcon: known.icon };
    }
    return { comboId: 'mystery', comboName: 'Mystery Cocktail', comboIcon: '🧪' };
}

export function readStoredSoftFx(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const raw = window.localStorage.getItem(BAR_SOFT_FX_KEY);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        if (typeof window.matchMedia === 'function') {
            return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        }
    } catch {}
    return false;
}

export function writeStoredSoftFx(enabled: boolean): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(BAR_SOFT_FX_KEY, enabled ? '1' : '0');
    } catch {}
}

export function isNearZonePortal(zone: WorldZone, x: number, y: number, distTiles = BAR_PORTAL_SUPPRESS_DIST): boolean {
    const portals = getPortalsForZone(zone);
    for (let i = 0; i < portals.length; i++) {
        const p = portals[i];
        const clampedY = Math.max(p.wallMinY, Math.min(p.wallMaxY + 1, y));
        const d = Math.hypot(x - p.triggerX, y - clampedY);
        if (d < distTiles) return true;
    }
    return false;
}

export function encodeWireBarFx(snap: BarFxSnapshot, nowMs = Date.now()): PeerBarFx | null {
    if (snap.slots.length === 0 && !snap.blackoutActive) return null;
    const s: BarWireCode[] = [];
    let maxTier: 1 | 2 | 3 = 1;
    for (let i = 0; i < snap.slots.length; i++) {
        const sl = snap.slots[i];
        if (!s.includes(sl.code)) s.push(sl.code);
        if (sl.tier > maxTier) maxTier = sl.tier;
    }
    if (snap.blackoutActive && !s.includes('a')) {
        s.push('a');
    }
    const wire: PeerBarFx = { s, t: maxTier };
    if (snap.blackoutActive) {
        const rem = Math.max(0, Math.min(BAR_BLACKOUT_DURATION_MS, Math.round(snap.blackoutEndsAtMs - nowMs)));
        if (rem > 0) wire.boRemMs = rem;
    }
    return wire;
}

export function decodeWireBarFx(raw: unknown, nowMs = Date.now()): PeerBarFx | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.s)) return null;
    const s: BarWireCode[] = [];
    for (let i = 0; i < obj.s.length && s.length < BAR_MAX_SLOTS; i++) {
        const code = obj.s[i];
        if (typeof code === 'string' && BAR_VALID_WIRE_CODES.has(code) && !s.includes(code as BarWireCode)) {
            s.push(code as BarWireCode);
        }
    }
    const rawTier = typeof obj.t === 'number' && Number.isFinite(obj.t) ? Math.round(obj.t) : 1;
    const t: 1 | 2 | 3 = rawTier >= 3 ? 3 : rawTier === 2 ? 2 : 1;
    const boRemMs =
        typeof obj.boRemMs === 'number' && Number.isFinite(obj.boRemMs) && obj.boRemMs > 0
            ? Math.min(BAR_BLACKOUT_DURATION_MS, Math.round(obj.boRemMs))
            : 0;
    if (s.length === 0 && boRemMs <= 0) return null;
    const out: PeerBarFx = { s, t };
    if (boRemMs > 0) {
        out.boRemMs = boRemMs;
        out.boEndsAtMs = nowMs + boRemMs;
    }
    return out;
}

export function getBarFxSignature(fx: PeerBarFx | null): string {
    if (!fx) return '';
    return `${fx.s.join('')}:${fx.t}:${fx.boRemMs ? 1 : 0}`;
}

export function createEmptyWeights(): Record<BarSubstanceId, number> {
    return {
        alcohol: 0,
        cocaine: 0,
        lsd: 0,
        lean: 0,
        nitrous: 0,
        absinthe: 0
    };
}

export interface BarStateOptions {
    rng?: () => number;
    initialSoftFx?: boolean;
}

export class BarStateManager {
    private slots: BarActiveSlot[] = [];
    private puddles: BarPuddle[] = [];
    private puddleSeq = 0;
    private rng: () => number;
    private softFx: boolean;

    private blackoutStartedAtMs = 0;
    private blackoutEndsAtMs = 0;
    private blackoutImmuneUntilMs = 0;

    private pukeStartedAtMs = 0;
    private pukeEndsAtMs = 0;
    private pukeImmuneUntilMs = 0;

    private nextWildcardRollAtMs = 0;
    private lastHiccupAtMs = 0;

    private waterFadeStartedAtMs = 0;
    private waterFadeEndsAtMs = 0;

    // Inertia & camera sway state (zeroed on sober / blackout / zone switch)
    private inertiaVx = 0;
    private inertiaVy = 0;
    private lastCamSwayX = 0;
    private lastCamSwayY = 0;
    private lastStaggerTilt = 0;
    private lastVelUvX = 0;
    private lastVelUvY = 0;
    private lastJitterX = 0;
    private lastJitterY = 0;
    private lastHopOffsetPx = 0;
    private lastLeanTiltRad = 0;

    constructor(opts: BarStateOptions = {}) {
        this.rng = opts.rng ?? Math.random;
        this.softFx = opts.initialSoftFx ?? readStoredSoftFx();
    }

    public setSoftFx(enabled: boolean): void {
        this.softFx = Boolean(enabled);
        writeStoredSoftFx(this.softFx);
    }

    public getSoftFx(): boolean {
        return this.softFx;
    }

    public resetInertia(): void {
        this.inertiaVx = 0;
        this.inertiaVy = 0;
        this.lastCamSwayX = 0;
        this.lastCamSwayY = 0;
        this.lastStaggerTilt = 0;
        this.lastVelUvX = 0;
        this.lastVelUvY = 0;
        this.lastJitterX = 0;
        this.lastJitterY = 0;
        this.lastHopOffsetPx = 0;
        this.lastLeanTiltRad = 0;
    }

    public getPuddlesForZone(zone: WorldZone, nowMs = Date.now()): BarPuddle[] {
        this.prunePuddles(nowMs);
        return this.puddles.filter((p) => p.zone === zone);
    }

    public getAllPuddles(nowMs = Date.now()): BarPuddle[] {
        this.prunePuddles(nowMs);
        return [...this.puddles];
    }

    private prunePuddles(nowMs: number): void {
        if (this.puddles.length === 0) return;
        this.puddles = this.puddles.filter((p) => p.expiresAtMs > nowMs);
    }

    private pushPuddle(zone: WorldZone, x: number, y: number, nowMs: number): BarPuddle {
        this.prunePuddles(nowMs);
        const puddle: BarPuddle = {
            id: `p_${++this.puddleSeq}_${Math.floor(nowMs)}`,
            zone,
            x,
            y,
            bornAtMs: nowMs,
            expiresAtMs: nowMs + BAR_PUDDLE_TTL_MS,
            seed: (this.puddleSeq * 1.6180339) % 100
        };
        this.puddles.push(puddle);
        while (this.puddles.length > BAR_PUDDLE_MAX) {
            this.puddles.shift();
        }
        return puddle;
    }

    public addRemotePuddle(zone: WorldZone, x: number, y: number, nowMs = Date.now()): BarPuddle {
        return this.pushPuddle(zone, x, y, nowMs);
    }

    public getAlcoholTier(): 0 | 1 | 2 | 3 {
        const alc = this.slots.find((s) => s.id === 'alcohol');
        return alc ? alc.tier : 0;
    }

    private dropAlcoholOneTier(): 0 | 1 | 2 | 3 {
        const idx = this.slots.findIndex((s) => s.id === 'alcohol');
        if (idx === -1) return 0;
        const alc = this.slots[idx];
        if (alc.tier <= 1) {
            this.slots.splice(idx, 1);
            return 0;
        }
        alc.tier = (alc.tier - 1) as 1 | 2;
        return alc.tier;
    }

    public soberUp(nowMs = Date.now()): void {
        const wasActive = this.slots.length > 0 || this.blackoutEndsAtMs > nowMs;
        this.slots = [];
        this.blackoutStartedAtMs = 0;
        this.blackoutEndsAtMs = 0;
        this.pukeStartedAtMs = 0;
        this.pukeEndsAtMs = 0;
        this.nextWildcardRollAtMs = 0;
        this.resetInertia();
        if (wasActive) {
            this.waterFadeStartedAtMs = nowMs;
            this.waterFadeEndsAtMs = nowMs + BAR_WATER_FADE_MS;
        }
    }

    public consume(
        action: BarMenuActionId,
        nowMs = Date.now(),
        ctx: BarTickContext = { zone: 'casino', x: 4.5, y: 2.95 }
    ): { snapshot: BarFxSnapshot; events: BarWildcardEvent[] } {
        const events: BarWildcardEvent[] = [];

        if (action === 'water') {
            const wasBlackedOut = this.blackoutEndsAtMs > nowMs;
            this.soberUp(nowMs);
            if (wasBlackedOut) events.push({ kind: 'blackout_wake' });
            return { snapshot: this.getSnapshot(nowMs), events };
        }

        // Cannot consume new substances while passed out
        if (this.blackoutEndsAtMs > nowMs) {
            return { snapshot: this.getSnapshot(nowMs), events };
        }

        const spec = BAR_SUBSTANCE_CATALOG[action];
        const prevCombo = resolveCombo(this.slots).comboId;
        const existing = this.slots.find((s) => s.id === action);

        if (existing) {
            existing.tier = existing.tier >= 3 ? 3 : ((existing.tier + 1) as 2 | 3);
            const extended = Math.max(existing.expiresAtMs, nowMs) + spec.durationMs * 0.75;
            existing.expiresAtMs = Math.min(nowMs + BAR_MAX_DURATION_MS, extended);
            existing.durationMs = Math.max(spec.durationMs, existing.expiresAtMs - existing.startedAtMs);
        } else {
            while (this.slots.length >= BAR_MAX_SLOTS) {
                this.slots.shift();
            }
            this.slots.push({
                id: action,
                code: spec.code,
                tier: 1,
                startedAtMs: nowMs,
                expiresAtMs: nowMs + spec.durationMs,
                durationMs: spec.durationMs,
                intensity: 0
            });
        }

        // Clear any pending water fade since user consumed again
        this.waterFadeEndsAtMs = 0;

        const nextCombo = resolveCombo(this.slots);
        if (nextCombo.comboId && nextCombo.comboId !== prevCombo) {
            events.push({
                kind: 'combo',
                comboId: nextCombo.comboId,
                comboName: nextCombo.comboName || 'Mystery Cocktail',
                comboIcon: nextCombo.comboIcon || '🧪'
            });
        }

        // Schedule periodic alcohol wildcard roll at T2+
        if (action === 'alcohol' && this.getAlcoholTier() >= 2) {
            this.nextWildcardRollAtMs = nowMs + BAR_WILDCARD_INTERVAL_MS;
            const wildcard = this.rollAlcoholWildcard(nowMs, ctx);
            if (wildcard) events.push(wildcard);
        }

        return { snapshot: this.getSnapshot(nowMs), events };
    }

    private isWildcardSuppressed(ctx: BarTickContext): boolean {
        if (ctx.isSuppressed) return true;
        return isNearZonePortal(ctx.zone, ctx.x, ctx.y, BAR_PORTAL_SUPPRESS_DIST);
    }

    private rollAlcoholWildcard(nowMs: number, ctx: BarTickContext): BarWildcardEvent | null {
        if (this.blackoutEndsAtMs > nowMs) return null;
        if (this.getAlcoholTier() < 2) return null;
        if (this.isWildcardSuppressed(ctx)) return null;

        // Single mutually-exclusive roll u = rng()
        const u = this.rng();

        if (u < 0.1) {
            if (nowMs >= this.blackoutImmuneUntilMs) {
                const newTier = this.dropAlcoholOneTier();
                this.blackoutStartedAtMs = nowMs;
                this.blackoutEndsAtMs = nowMs + BAR_BLACKOUT_DURATION_MS;
                this.blackoutImmuneUntilMs = this.blackoutEndsAtMs + BAR_BLACKOUT_IMMUNE_MS;
                this.pukeEndsAtMs = 0;
                this.resetInertia();
                return {
                    kind: 'blackout_start',
                    endsAtMs: this.blackoutEndsAtMs,
                    newAlcoholTier: newTier
                };
            }
            return null;
        }

        if (u < 0.2) {
            if (nowMs >= this.pukeImmuneUntilMs) {
                const newTier = this.dropAlcoholOneTier();
                this.pukeStartedAtMs = nowMs;
                this.pukeEndsAtMs = nowMs + BAR_PUKE_ANIM_MS;
                this.pukeImmuneUntilMs = nowMs + BAR_PUKE_IMMUNE_MS;
                const puddle = this.pushPuddle(ctx.zone, ctx.x + 0.15, ctx.y + 0.15, nowMs);
                return {
                    kind: 'puke',
                    puddle,
                    newAlcoholTier: newTier
                };
            }
            return null;
        }

        return null;
    }

    public tick(nowMs: number, ctx: BarTickContext): { snapshot: BarFxSnapshot; events: BarWildcardEvent[] } {
        const events: BarWildcardEvent[] = [];
        this.prunePuddles(nowMs);

        // 1. Wall-clock Blackout expiry -> full sober revival
        if (this.blackoutEndsAtMs > 0 && nowMs >= this.blackoutEndsAtMs) {
            this.blackoutStartedAtMs = 0;
            this.blackoutEndsAtMs = 0;
            // Remove alcohol slot cleanly on revival; preserve other substances if any
            this.slots = this.slots.filter((s) => s.id !== 'alcohol');
            this.resetInertia();
            events.push({ kind: 'blackout_wake' });
        }

        // 2. Expire finished substance slots
        const prevLen = this.slots.length;
        this.slots = this.slots.filter((s) => s.expiresAtMs > nowMs);
        if (prevLen > 0 && this.slots.length === 0 && this.blackoutEndsAtMs === 0) {
            this.resetInertia();
            this.nextWildcardRollAtMs = 0;
        }

        // 3. Clear puke anim when done
        if (this.pukeEndsAtMs > 0 && nowMs >= this.pukeEndsAtMs) {
            this.pukeStartedAtMs = 0;
            this.pukeEndsAtMs = 0;
        }

        // 4. Periodic T2+ alcohol wildcard roll across ALL 3 zones (every 15s)
        const alcTier = this.getAlcoholTier();
        if (alcTier >= 2 && this.blackoutEndsAtMs === 0) {
            if (this.nextWildcardRollAtMs <= 0) {
                this.nextWildcardRollAtMs = nowMs + BAR_WILDCARD_INTERVAL_MS;
            } else if (nowMs >= this.nextWildcardRollAtMs) {
                this.nextWildcardRollAtMs = nowMs + BAR_WILDCARD_INTERVAL_MS;
                const ev = this.rollAlcoholWildcard(nowMs, ctx);
                if (ev) events.push(ev);
            }
            if (!ctx.isSuppressed && nowMs - this.lastHiccupAtMs >= 7_000 && this.rng() < 0.008) {
                this.lastHiccupAtMs = nowMs;
                events.push({ kind: 'hiccup' });
            }
        } else {
            this.nextWildcardRollAtMs = 0;
        }

        // 5. Update ambient idle visual offsets (camera sway, micro-jitter, nitrous hop, lean tilt)
        const weights = this.computeWeights(nowMs);
        const softScale = this.softFx ? 0.2 : 1.0;
        const tSec = nowMs * 0.001;

        if (this.blackoutEndsAtMs > nowMs) {
            this.lastCamSwayX = 0;
            this.lastCamSwayY = 0;
            this.lastStaggerTilt = 0;
            this.lastJitterX = 0;
            this.lastJitterY = 0;
            this.lastHopOffsetPx = 0;
            this.lastLeanTiltRad = 0;
        } else {
            const alcW = weights.alcohol;
            const lsdW = weights.lsd;
            const cokeW = weights.cocaine;
            const nitW = weights.nitrous;
            const leanW = weights.lean;
            const absW = weights.absinthe;

            this.lastCamSwayX =
                (Math.sin(tSec * 1.15) * 14 * alcW + Math.sin(tSec * 0.72) * 8 * lsdW) * softScale;
            this.lastCamSwayY =
                (Math.cos(tSec * 0.87) * 9 * alcW + Math.cos(tSec * 0.58) * 6 * lsdW) * softScale;

            this.lastJitterX = cokeW > 0.1 ? Math.sin(tSec * 47.3) * 1.4 * cokeW * softScale : 0;
            this.lastJitterY = cokeW > 0.1 ? Math.cos(tSec * 53.7) * 1.1 * cokeW * softScale : 0;

            // Nitrous 1.55 Hz parabolic spring-hop + Absinthe Lissajous figure-8 hover
            const nitHop = nitW > 0.05 ? -Math.abs(Math.sin(tSec * Math.PI * 1.55)) * 10 * nitW : 0;
            const absHover = absW > 0.05 ? Math.sin(tSec * 1.8) * 6 * absW : 0;
            const lsdHover = lsdW > 0.05 ? Math.sin(tSec * 1.1) * 4 * lsdW : 0;
            this.lastHopOffsetPx = (nitHop + absHover + lsdHover) * (this.softFx ? 0.35 : 1.0);

            this.lastLeanTiltRad = -0.15 * leanW;
        }

        return { snapshot: this.getSnapshot(nowMs), events };
    }

    private computeWeights(nowMs: number): Record<BarSubstanceId, number> {
        const weights = createEmptyWeights();
        for (let i = 0; i < this.slots.length; i++) {
            const slot = this.slots[i];
            const elapsed = Math.max(0, nowMs - slot.startedAtMs);
            const remaining = Math.max(0, slot.expiresAtMs - nowMs);
            if (remaining <= 0) {
                slot.intensity = 0;
                continue;
            }
            const rampIn = smoothstep(0, BAR_RAMP_IN_MS, elapsed);
            const comedown = smoothstep(0, BAR_COMEDOWN_MS, remaining);
            const tierBoost = slot.tier === 3 ? 1.0 : slot.tier === 2 ? 0.88 : 0.72;
            const intensity = clamp01(rampIn * comedown * tierBoost);
            slot.intensity = intensity;
            weights[slot.id] = Math.max(weights[slot.id], intensity);
        }
        return weights;
    }

    public stepMovement(input: BarMoveStepInput): BarMoveStepResult {
        const {
            nowMs,
            deltaSec,
            baseSpeed,
            zone,
            x,
            y,
            rawDirX,
            rawDirY,
            inputMode,
            joystickMag = 1,
            waypointDist = 0,
            baseArriveRadius = 0.25
        } = input;

        const dt = Math.max(0.001, Math.min(0.1, deltaSec));
        const weights = this.computeWeights(nowMs);
        const alcTier = this.getAlcoholTier();
        const softScale = this.softFx ? 0.2 : 1.0;

        // Hard lock during Blackout
        if (this.blackoutEndsAtMs > nowMs) {
            this.inertiaVx = 0;
            this.inertiaVy = 0;
            this.lastVelUvX = 0;
            this.lastVelUvY = 0;
            return {
                dx: 0,
                dy: 0,
                speedMult: 0,
                intendedDir: null,
                arriveRadius: baseArriveRadius,
                stuckThresholdSec: 0.35,
                staggerTiltRad: 0,
                camSwayX: 0,
                camSwayY: 0,
                velUvX: 0,
                velUvY: 0,
                isHovering: false,
                hopOffsetPx: 0,
                jitterX: 0,
                jitterY: 0,
                leanTiltRad: 0
            };
        }

        const alcW = weights.alcohol;
        const cokeW = weights.cocaine;
        const lsdW = weights.lsd;
        const leanW = weights.lean;
        const nitW = weights.nitrous;
        const absW = weights.absinthe;

        const overall = Math.max(alcW, cokeW, lsdW, leanW, nitW, absW);
        const tSec = nowMs * 0.001;

        // Compute substance speed multiplier
        let speedMult = 1.0;
        if (alcW > 0) {
            const alcMult = alcTier >= 3 ? 0.74 : alcTier === 2 ? 0.8 : 0.88;
            speedMult *= 1 + (alcMult - 1) * alcW;
        }
        if (cokeW > 0) {
            const cokeSlot = this.slots.find((s) => s.id === 'cocaine');
            const cokeMult = (cokeSlot?.tier ?? 1) >= 2 ? 1.65 : 1.55;
            speedMult *= 1 + (cokeMult - 1) * cokeW;
        }
        if (lsdW > 0) {
            speedMult *= 1 + (0.94 - 1) * lsdW;
        }
        if (leanW > 0) {
            const leanSlot = this.slots.find((s) => s.id === 'lean');
            const leanMult = (leanSlot?.tier ?? 1) >= 3 ? 0.58 : 0.66;
            speedMult *= 1 + (leanMult - 1) * leanW;
        }
        if (nitW > 0) {
            const nitPulse = 0.88 + Math.sin(tSec * Math.PI * 1.55) * 0.14;
            speedMult *= 1 + (nitPulse - 1) * nitW;
        }
        if (absW > 0) {
            const absSurge = 0.92 + Math.sin(tSec * 2.4) * 0.12;
            speedMult *= 1 + (absSurge - 1) * absW;
        }

        const rawLen = Math.hypot(rawDirX, rawDirY);
        const hasInput = inputMode !== 'idle' && rawLen > 0.001;
        const unitX = hasInput ? rawDirX / rawLen : 0;
        const unitY = hasInput ? rawDirY / rawLen : 0;
        const intendedDir = hasInput ? getIsoDirection(unitX, unitY) : null;

        // Analog soft throttle for mobile joystick
        const throttle =
            inputMode === 'joystick' ? Math.max(0.35, Math.min(1.0, joystickMag)) : 1.0;

        // Compute heading weave angle (in radians)
        let weaveRad = 0;
        if (hasInput && overall > 0.01) {
            if (alcW > 0.01) {
                const maxDeg = alcTier >= 3 ? 34 : alcTier === 2 ? 26 : 18;
                const dualSine = Math.sin(tSec * 2.17) * 0.65 + Math.sin(tSec * 3.71) * 0.35;
                // Micro-stumble lateral lurch at T2+
                const stumble =
                    alcTier >= 2 && Math.sin(tSec * 5.13) > 0.88 ? Math.sign(Math.cos(tSec * 7.3)) * 0.22 : 0;
                weaveRad += ((maxDeg * Math.PI) / 180) * (dualSine + stumble) * alcW;
            }
            if (lsdW > 0.01) {
                // Gentle controllable ±12° sinusoidal arc drift
                weaveRad += ((12 * Math.PI) / 180) * Math.sin(tSec * 1.43) * lsdW;
            }

            if (inputMode === 'waypoint') {
                // Distance attenuation + spatial clearance clamp (wide in halls, laser-straight in doorways!)
                const distAtten = smoothstep(0.15, 0.9, waypointDist);
                const clearance = getPointClearance(x, y, zone);
                const clearClamp = smoothstep(0.28, 0.73, clearance);
                weaveRad *= distAtten * clearClamp;
            }

            weaveRad *= softScale;
        }

        const cosW = Math.cos(weaveRad);
        const sinW = Math.sin(weaveRad);
        const dirX = unitX * cosW - unitY * sinW;
        const dirY = unitX * sinW + unitY * cosW;

        const effSpeed = baseSpeed * speedMult * throttle;
        const targetVx = hasInput ? dirX * effSpeed : 0;
        const targetVy = hasInput ? dirY * effSpeed : 0;

        // Low-pass heavy-headed inertia when alcohol or lean active (0 delay when sober)
        if (alcW > 0.05 || leanW > 0.05) {
            const blendRate = leanW > alcW ? 4.2 : 5.4;
            const alpha = 1 - Math.exp(-blendRate * dt);
            this.inertiaVx += (targetVx - this.inertiaVx) * alpha;
            this.inertiaVy += (targetVy - this.inertiaVy) * alpha;
            if (!hasInput && Math.hypot(this.inertiaVx, this.inertiaVy) < 0.05) {
                this.inertiaVx = 0;
                this.inertiaVy = 0;
            }
        } else {
            this.inertiaVx = targetVx;
            this.inertiaVy = targetVy;
        }

        let dx = this.inertiaVx * dt;
        let dy = this.inertiaVy * dt;

        // Cocaine 30 FPS overshoot fix: dynamic arriveRadius & waypoint distance clamp
        const arriveRadius = Math.max(baseArriveRadius, effSpeed * dt * 0.9);
        if (inputMode === 'waypoint' && waypointDist > 0) {
            const stepMag = Math.hypot(dx, dy);
            if (stepMag > waypointDist) {
                const clampScale = waypointDist / stepMag;
                dx *= clampScale;
                dy *= clampScale;
            }
        }

        // Hard <= 0.90-tile step clamp (proves 0 wall-tunneling)
        const finalMag = Math.hypot(dx, dy);
        if (finalMag > BAR_MAX_STEP_TILES) {
            const s = BAR_MAX_STEP_TILES / finalMag;
            dx *= s;
            dy *= s;
        }

        // Stagger visual body tilt (decoupled from facing so sprite never flickers!)
        this.lastStaggerTilt = hasInput
            ? Math.sin(tSec * 3.1) * 0.22 * alcW * softScale
            : Math.sin(tSec * 1.9) * 0.09 * alcW * softScale;

        // Screen-space normalized velocity UV for Cocaine directional motion blur
        const isoVx = (this.inertiaVx - this.inertiaVy) * 0.707;
        const isoVy = (this.inertiaVx + this.inertiaVy) * 0.354;
        const targetUvX = Math.max(-1, Math.min(1, isoVx / Math.max(1, baseSpeed * 1.6)));
        const targetUvY = Math.max(-1, Math.min(1, isoVy / Math.max(1, baseSpeed * 1.6)));
        this.lastVelUvX += (targetUvX - this.lastVelUvX) * Math.min(1, dt * 10);
        this.lastVelUvY += (targetUvY - this.lastVelUvY) * Math.min(1, dt * 10);

        return {
            dx,
            dy,
            speedMult,
            intendedDir,
            arriveRadius,
            stuckThresholdSec: alcW > 0.2 ? 0.65 : 0.35,
            staggerTiltRad: this.lastStaggerTilt,
            camSwayX: this.lastCamSwayX,
            camSwayY: this.lastCamSwayY,
            velUvX: this.lastVelUvX,
            velUvY: this.lastVelUvY,
            isHovering: nitW > 0.1 || absW > 0.1 || lsdW > 0.1,
            hopOffsetPx: this.lastHopOffsetPx,
            jitterX: this.lastJitterX,
            jitterY: this.lastJitterY,
            leanTiltRad: this.lastLeanTiltRad
        };
    }

    public getSnapshot(nowMs = Date.now()): BarFxSnapshot {
        const weights = this.computeWeights(nowMs);
        const overallIntensity = Math.max(
            weights.alcohol,
            weights.cocaine,
            weights.lsd,
            weights.lean,
            weights.nitrous,
            weights.absinthe
        );
        const combo = resolveCombo(this.slots);
        const blackoutActive = this.blackoutEndsAtMs > nowMs;
        const blackoutElapsedMs = blackoutActive ? Math.max(0, nowMs - this.blackoutStartedAtMs) : 0;
        const blackoutRemainingMs = blackoutActive ? Math.max(0, this.blackoutEndsAtMs - nowMs) : 0;
        const pukeActive = this.pukeEndsAtMs > nowMs;
        const pukeProgress = pukeActive
            ? clamp01((nowMs - this.pukeStartedAtMs) / BAR_PUKE_ANIM_MS)
            : 0;
        const waterFadeProgress =
            this.waterFadeEndsAtMs > nowMs
                ? clamp01(1 - (this.waterFadeEndsAtMs - nowMs) / BAR_WATER_FADE_MS)
                : 0;

        const snap: BarFxSnapshot = {
            slots: this.slots.map((s) => ({ ...s })),
            weights,
            overallIntensity,
            comboId: combo.comboId,
            comboName: combo.comboName,
            comboIcon: combo.comboIcon,
            alcoholTier: this.getAlcoholTier(),
            blackoutActive,
            blackoutElapsedMs,
            blackoutRemainingMs,
            blackoutEndsAtMs: blackoutActive ? this.blackoutEndsAtMs : 0,
            pukeActive,
            pukeProgress,
            waterFadeProgress,
            softFx: this.softFx,
            camSwayX: this.lastCamSwayX,
            camSwayY: this.lastCamSwayY,
            staggerTiltRad: this.lastStaggerTilt,
            jitterX: this.lastJitterX,
            jitterY: this.lastJitterY,
            hopOffsetPx: this.lastHopOffsetPx,
            leanTiltRad: this.lastLeanTiltRad,
            velUvX: this.lastVelUvX,
            velUvY: this.lastVelUvY,
            wireFx: null
        };
        snap.wireFx = encodeWireBarFx(snap, nowMs);
        return snap;
    }
}
