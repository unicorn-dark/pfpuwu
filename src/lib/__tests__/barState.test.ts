import { describe, expect, it } from 'vitest';
import {
    BAR_BLACKOUT_DURATION_MS,
    BAR_BLACKOUT_IMMUNE_MS,
    BAR_MAX_DURATION_MS,
    BAR_MAX_STEP_TILES,
    BAR_PUDDLE_MAX,
    BAR_PUDDLE_TTL_MS,
    BAR_PUKE_IMMUNE_MS,
    BarStateManager,
    decodeWireBarFx,
    encodeWireBarFx
} from '$lib/game/activities/barState';

describe('BarStateManager & Movement Physics', () => {
    it('supports Tier 1->3 stacking, 45s cap, 2-slot FIFO eviction, and all 6 named combos', () => {
        const mgr = new BarStateManager({ rng: () => 0.99, initialSoftFx: false });
        const t0 = 10_000;

        // Tier 1 -> 2 -> 3 stacking + 45s duration cap
        mgr.consume('alcohol', t0);
        expect(mgr.getAlcoholTier()).toBe(1);
        mgr.consume('alcohol', t0);
        expect(mgr.getAlcoholTier()).toBe(2);
        const r3 = mgr.consume('alcohol', t0);
        expect(mgr.getAlcoholTier()).toBe(3);
        expect(r3.snapshot.slots[0].expiresAtMs - t0).toBeLessThanOrEqual(BAR_MAX_DURATION_MS);

        // Named combo: a+c -> Crossfaded
        const rc = mgr.consume('cocaine', t0 + 100);
        expect(rc.snapshot.comboName).toBe('Crossfaded');
        expect(rc.snapshot.comboIcon).toBe('⚡');

        // 3rd distinct substance FIFO-evicts oldest ('alcohol') -> c+p -> Speedball Paradox
        const rp = mgr.consume('lean', t0 + 200);
        expect(rp.snapshot.slots.length).toBe(2);
        expect(rp.snapshot.slots.map((s) => s.id)).toEqual(['cocaine', 'lean']);
        expect(rp.snapshot.comboName).toBe('Speedball Paradox');

        // Verify remaining named combos
        const checkCombo = (a: any, b: any, expected: string) => {
            const m = new BarStateManager({ rng: () => 0.99 });
            m.consume(a, t0);
            expect(m.consume(b, t0).snapshot.comboName).toBe(expected);
        };
        checkCombo('lsd', 'nitrous', 'Hyperdimensional');
        checkCombo('alcohol', 'absinthe', 'Bohemian Blackout');
        checkCombo('lsd', 'absinthe', 'Astral Oracle');
        checkCombo('cocaine', 'nitrous', 'Mystery Cocktail');
    });

    it('runs mutually-exclusive single-roll T2+ alcohol wildcards with immunity & portal suppression', () => {
        const t0 = 100_000;

        // u = 0.05 -> 10s Blackout + tier drop + 25s immunity
        const mBo = new BarStateManager({ rng: () => 0.05 });
        mBo.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        const boRes = mBo.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        expect(boRes.events.some((e) => e.kind === 'blackout_start')).toBe(true);
        expect(boRes.snapshot.blackoutActive).toBe(true);
        expect(boRes.snapshot.alcoholTier).toBe(1);
        expect(boRes.snapshot.blackoutRemainingMs).toBe(BAR_BLACKOUT_DURATION_MS);

        // Wall-clock expiry -> full sober revival from alcohol
        const woke = mBo.tick(t0 + BAR_BLACKOUT_DURATION_MS, { zone: 'casino', x: 12, y: 12 });
        expect(woke.events.some((e) => e.kind === 'blackout_wake')).toBe(true);
        expect(woke.snapshot.blackoutActive).toBe(false);
        expect(woke.snapshot.alcoholTier).toBe(0);

        // Within 25s immunity window, u=0.05 does NOT re-trigger blackout
        const immT = t0 + BAR_BLACKOUT_DURATION_MS + 5_000;
        expect(immT).toBeLessThan(t0 + BAR_BLACKOUT_DURATION_MS + BAR_BLACKOUT_IMMUNE_MS);
        mBo.consume('alcohol', immT, { zone: 'casino', x: 12, y: 12 });
        const noBo = mBo.consume('alcohol', immT, { zone: 'casino', x: 12, y: 12 });
        expect(noBo.snapshot.blackoutActive).toBe(false);

        // u = 0.15 -> Puke + zone-scoped puddle (cap 12, TTL 22s) + tier drop + 10s immunity
        const mPk = new BarStateManager({ rng: () => 0.15 });
        mPk.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        const pkRes = mPk.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        expect(pkRes.events.some((e) => e.kind === 'puke')).toBe(true);
        expect(pkRes.snapshot.pukeActive).toBe(true);
        expect(pkRes.snapshot.alcoholTier).toBe(1);
        expect(mPk.getPuddlesForZone('casino', t0).length).toBe(1);
        expect(mPk.getPuddlesForZone('museum', t0).length).toBe(0);
        expect(mPk.getPuddlesForZone('casino', t0 + BAR_PUDDLE_TTL_MS + 1).length).toBe(0);

        // 10s puke immunity check
        mPk.consume('alcohol', t0 + BAR_PUKE_IMMUNE_MS - 500, { zone: 'casino', x: 12, y: 12 });
        const noPk = mPk.consume('alcohol', t0 + BAR_PUKE_IMMUNE_MS - 500, { zone: 'casino', x: 12, y: 12 });
        expect(noPk.events.some((e) => e.kind === 'puke')).toBe(false);

        // Cap of 12 puddles enforced across zones
        for (let i = 0; i < 16; i++) {
            mPk.addRemotePuddle('forest', 10 + i * 0.1, 10, t0);
        }
        expect(mPk.getAllPuddles(t0).length).toBe(BAR_PUDDLE_MAX);

        // u = 0.25 -> neither blackout nor puke
        const mOk = new BarStateManager({ rng: () => 0.25 });
        mOk.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        const okRes = mOk.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        expect(okRes.events.length).toBe(0);

        // Suppression near portal (< 1.6 tiles) or opaque stage
        const mSup = new BarStateManager({ rng: () => 0.01 });
        mSup.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12, isSuppressed: true });
        expect(mSup.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12, isSuppressed: true }).snapshot.blackoutActive).toBe(false);
        expect(mSup.consume('alcohol', t0, { zone: 'casino', x: 0.9, y: 12.0 }).snapshot.blackoutActive).toBe(false);
    });

    it('guards movement physics: blackout lock, cocaine speed/clamp, softFx <= 20%, and <= 0.90-tile step cap', () => {
        const t0 = 50_000;
        const mgr = new BarStateManager({ rng: () => 0.05, initialSoftFx: false });
        mgr.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });
        mgr.consume('alcohol', t0, { zone: 'casino', x: 12, y: 12 });

        // Blackout locks movement completely
        const locked = mgr.stepMovement({
            nowMs: t0 + 100,
            deltaSec: 1 / 60,
            baseSpeed: 4.8,
            zone: 'casino',
            x: 12,
            y: 12,
            rawDirX: 1,
            rawDirY: 0,
            inputMode: 'wasd'
        });
        expect(locked.dx).toBe(0);
        expect(locked.dy).toBe(0);

        // Water immediately wakes & clears
        const sober = mgr.consume('water', t0 + 200);
        expect(sober.snapshot.blackoutActive).toBe(false);
        expect(sober.snapshot.slots.length).toBe(0);
        expect(sober.events.some((e) => e.kind === 'blackout_wake')).toBe(true);

        // Cocaine 1.55x speed & waypoint overshoot clamp
        const coke = new BarStateManager({ rng: () => 0.99 });
        coke.consume('cocaine', t0);
        const stepC = coke.stepMovement({
            nowMs: t0 + 2000,
            deltaSec: 1 / 30,
            baseSpeed: 4.8,
            zone: 'casino',
            x: 12,
            y: 12,
            rawDirX: 1,
            rawDirY: 0,
            inputMode: 'waypoint',
            waypointDist: 0.08,
            baseArriveRadius: 0.16
        });
        expect(stepC.speedMult).toBeGreaterThan(1.35);
        expect(Math.hypot(stepC.dx, stepC.dy)).toBeLessThanOrEqual(0.081);

        // Extreme delta step strictly <= 0.90 tiles
        const stepBig = coke.stepMovement({
            nowMs: t0 + 2000,
            deltaSec: 0.5,
            baseSpeed: 20,
            zone: 'casino',
            x: 12,
            y: 12,
            rawDirX: 1,
            rawDirY: 1,
            inputMode: 'wasd'
        });
        expect(Math.hypot(stepBig.dx, stepBig.dy)).toBeLessThanOrEqual(BAR_MAX_STEP_TILES + 1e-6);

        // Soft FX caps camera sway & stagger tilt <= 20%
        const mFull = new BarStateManager({ rng: () => 0.99, initialSoftFx: false });
        const mSoft = new BarStateManager({ rng: () => 0.99, initialSoftFx: true });
        mFull.consume('alcohol', t0);
        mSoft.consume('alcohol', t0);
        const fullTick = mFull.tick(t0 + 2000, { zone: 'casino', x: 12, y: 12 }).snapshot;
        const softTick = mSoft.tick(t0 + 2000, { zone: 'casino', x: 12, y: 12 }).snapshot;
        if (Math.abs(fullTick.camSwayX) > 0.01) {
            expect(Math.abs(softTick.camSwayX) / Math.abs(fullTick.camSwayX)).toBeCloseTo(0.2, 2);
        }

        // Wire encode/decode round-trip + clamp
        const encoded = encodeWireBarFx(fullTick, t0 + 2000);
        expect(encoded?.s).toEqual(['a']);
        const decoded = decodeWireBarFx({ s: ['a', 'zzz', 'c'], t: 99, boRemMs: 99999 }, t0);
        expect(decoded?.s).toEqual(['a', 'c']);
        expect(decoded?.t).toBe(3);
        expect(decoded?.boRemMs).toBe(BAR_BLACKOUT_DURATION_MS);
    });
});
