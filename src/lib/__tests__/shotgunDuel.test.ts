import { describe, it, expect } from 'vitest';
import {
    DUEL_MAX_HP,
    DUEL_MAX_ITEMS,
    applyDuelAction,
    applyForfeitOrTimeout,
    chooseSoloBotAction,
    computeSuddenDeath,
    createInitialMatchState,
    generateMagazine,
    refillItems,
    toPublicView,
    type ShotgunMatchState
} from '$lib/game/activities/shotgunDuel';

function makeSeededRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0x100000000;
    };
}

function makeFixture(overrides: Partial<ShotgunMatchState> = {}): ShotgunMatchState {
    const base = createInitialMatchState(
        {
            matchId: '00000000-0000-4000-8000-000000000001',
            host: { id: 'host-1', username: 'alice', avatarUrl: '/unicorn.png' },
            guest: { id: 'guest-1', username: 'bob', avatarUrl: '/unicorn.png' },
            wager: 250,
            firstTurn: 'host'
        },
        makeSeededRng(42)
    );
    return {
        ...base,
        shells: [true, false, true, false],
        shellIdx: 0,
        spentHistory: [],
        hostHp: 4,
        guestHp: 4,
        hostItems: ['peek', 'sake', 'saw', 'cuffs'],
        guestItems: ['peek', 'sake', 'saw', 'cuffs'],
        sawActive: false,
        cuffedRole: null,
        roundNumber: 1,
        suddenDeath: false,
        ...overrides
    };
}

describe('shotgunDuel pure engine', () => {
    it('generateMagazine guarantees >=1 live and >=1 blank and is deterministic', () => {
        for (let round = 1; round <= 4; round++) {
            const a = generateMagazine(round, makeSeededRng(round * 17));
            const b = generateMagazine(round, makeSeededRng(round * 17));
            expect(a).toEqual(b);
            expect(a.some((s) => s === true)).toBe(true);
            expect(a.some((s) => s === false)).toBe(true);
            expect(a.length).toBeGreaterThanOrEqual(4);
            expect(a.length).toBeLessThanOrEqual(6);
        }
    });

    it('refillItems caps inventory at DUEL_MAX_ITEMS', () => {
        const filled = refillItems(['peek', 'sake', 'saw'], 4, makeSeededRng(7));
        expect(filled.length).toBe(DUEL_MAX_ITEMS);
    });

    it('toPublicView strips shells and shellIdx and computes exact odds', () => {
        const state = makeFixture({ shells: [true, true, false], shellIdx: 0, spentHistory: ['live'] });
        const view = toPublicView(state) as unknown as Record<string, unknown>;
        expect('shells' in view).toBe(false);
        expect('shellIdx' in view).toBe(false);
        expect(view.liveLeft).toBe(2);
        expect(view.blankLeft).toBe(1);
        expect(view.shellsRemaining).toBe(3);
        expect(view.liveOddsPct).toBe(67);
        expect(view.spentHistory).toEqual(['live']);
    });

    it('peek consumes item, returns privatePeek, keeps turn, and does not leak shell into public view', () => {
        const state = makeFixture({ shells: [true, false], shellIdx: 0 });
        const res = applyDuelAction(state, 'host', 'peek');
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.privatePeek).toBe(true);
        expect(res.nextState.turn).toBe('host');
        expect(res.nextState.hostItems.filter((i) => i === 'peek').length).toBe(0);
        expect(JSON.stringify(res.event)).not.toMatch(/isLive|LIVE|BLANK/);
        expect('shells' in (toPublicView(res.nextState) as unknown as Record<string, unknown>)).toBe(false);
    });

    it('sake heals +1 capped at maxHp and rejects when already full', () => {
        const full = makeFixture({ hostHp: DUEL_MAX_HP });
        const bad = applyDuelAction(full, 'host', 'sake');
        expect(bad.ok).toBe(false);

        const hurt = makeFixture({ hostHp: 2 });
        const ok = applyDuelAction(hurt, 'host', 'sake');
        expect(ok.ok).toBe(true);
        if (!ok.ok) return;
        expect(ok.nextState.hostHp).toBe(3);
        expect(ok.nextState.turn).toBe('host');
    });

    it('saw doubles LIVE damage (2 DMG), rejects stacking, and resets after shot', () => {
        const state = makeFixture({ shells: [true, false], hostHp: 4, guestHp: 4 });
        const s1 = applyDuelAction(state, 'host', 'saw');
        expect(s1.ok).toBe(true);
        if (!s1.ok) return;
        expect(s1.nextState.sawActive).toBe(true);

        const dup = applyDuelAction(s1.nextState, 'host', 'saw');
        expect(dup.ok).toBe(false);

        const shot = applyDuelAction(s1.nextState, 'host', 'fire', 'guest');
        expect(shot.ok).toBe(true);
        if (!shot.ok) return;
        expect(shot.event.damage).toBe(2);
        expect(shot.event.sawedOff).toBe(true);
        expect(shot.nextState.guestHp).toBe(2);
        expect(shot.nextState.sawActive).toBe(false);
        expect(shot.nextState.turn).toBe('guest');
    });

    it('saw resets to false even when next shell is blank', () => {
        const state = makeFixture({ shells: [false, true], sawActive: true });
        const res = applyDuelAction(state, 'host', 'fire', 'guest');
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.event.damage).toBe(0);
        expect(res.nextState.sawActive).toBe(false);
    });

    it('cuffs skips opponent next turn, clears after skip, and rejects stacking', () => {
        const state = makeFixture({ shells: [true, true, false] });
        const c1 = applyDuelAction(state, 'host', 'cuffs');
        expect(c1.ok).toBe(true);
        if (!c1.ok) return;
        expect(c1.nextState.cuffedRole).toBe('guest');

        const dup = applyDuelAction(c1.nextState, 'host', 'cuffs');
        expect(dup.ok).toBe(false);

        const shot = applyDuelAction(c1.nextState, 'host', 'fire', 'guest');
        expect(shot.ok).toBe(true);
        if (!shot.ok) return;
        expect(shot.event.keepTurn).toBe(true);
        expect(shot.event.skippedCuffedRole).toBe('guest');
        expect(shot.nextState.turn).toBe('host');
        expect(shot.nextState.cuffedRole).toBe(null);
    });

    it('self-blank grants extra turn and empty chamber auto-reloads with item refill', () => {
        const state = makeFixture({
            shells: [false],
            shellIdx: 0,
            hostItems: [],
            guestItems: []
        });
        const res = applyDuelAction(state, 'host', 'fire', 'host', makeSeededRng(9));
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.event.isLive).toBe(false);
        expect(res.event.keepTurn).toBe(true);
        expect(res.reloaded).toBe(true);
        expect(res.nextState.turn).toBe('host');
        expect(res.nextState.roundNumber).toBe(2);
        expect(res.nextState.shellIdx).toBe(0);
        expect(res.nextState.spentHistory).toEqual([]);
        expect(res.nextState.hostItems.length).toBe(2);
        expect(res.nextState.guestItems.length).toBe(2);
    });

    it('fatal shot sets finished + winnerRole and triggers suddenDeath correctly', () => {
        expect(computeSuddenDeath(1, 1, 1)).toBe(true);
        expect(computeSuddenDeath(4, 4, 3)).toBe(true);
        expect(computeSuddenDeath(2, 2, 2)).toBe(false);

        const state = makeFixture({ shells: [true], guestHp: 1 });
        const res = applyDuelAction(state, 'host', 'fire', 'guest');
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.nextState.status).toBe('finished');
        expect(res.nextState.winnerRole).toBe('host');
        expect(res.nextState.endReason).toBe('ko');
        expect(res.nextState.turnExpiresAt).toBeNull();

        const forfeited = applyForfeitOrTimeout(makeFixture(), 'host', 'forfeit');
        expect(forfeited.status).toBe('finished');
        expect(forfeited.winnerRole).toBe('guest');
        expect(forfeited.endReason).toBe('forfeit');
    });

    it('chooseSoloBotAction plays rationally with intel and items', () => {
        const hurt = makeFixture({ turn: 'guest', guestHp: 2, guestItems: ['sake'] });
        expect(chooseSoloBotAction(hurt, null)).toEqual({ action: 'sake' });

        const knownLive = makeFixture({ turn: 'guest', guestHp: 4, guestItems: ['saw'], sawActive: false });
        expect(chooseSoloBotAction(knownLive, true)).toEqual({ action: 'saw' });

        const fireLive = makeFixture({ turn: 'guest', guestHp: 4, guestItems: [] });
        expect(chooseSoloBotAction(fireLive, true)).toEqual({ action: 'fire', targetRole: 'host' });
        expect(chooseSoloBotAction(fireLive, false)).toEqual({ action: 'fire', targetRole: 'guest' });
    });
});
