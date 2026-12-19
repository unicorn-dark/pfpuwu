import { describe, it, expect } from 'vitest';
import {
    CLUB_QUEUE_MAX,
    CLUB_SOUND_PADS,
    HYPE_MAX,
    applyHypeBoost,
    clampFilterNorm,
    clampTempoRatio,
    decayHype,
    dequeueNextTrack,
    enqueueTrack,
    getNeonDropRemainingSec,
    isNeonDropActive,
    isPointOnDancefloor,
    removeQueuedTrack
} from '$lib/game/activities/clubNeon';
import { AudioHub } from '$lib/game/audio/audioHub';

describe('clubNeon pure helpers', () => {
    it('defines 6 soundboard pads with unique ids and keys 1-6', () => {
        expect(CLUB_SOUND_PADS.length).toBe(6);
        expect(new Set(CLUB_SOUND_PADS.map((p) => p.id)).size).toBe(6);
        expect(CLUB_SOUND_PADS.map((p) => p.key)).toEqual(['1', '2', '3', '4', '5', '6']);
    });

    it('manages track queue with max length and no back-to-back duplicate tail', () => {
        let q: number[] = [];
        q = enqueueTrack(q, 5);
        expect(q).toEqual([5]);
        // Duplicate at tail ignored
        q = enqueueTrack(q, 5);
        expect(q).toEqual([5]);
        q = enqueueTrack(q, 3);
        q = enqueueTrack(q, 7);
        expect(q).toEqual([5, 3, 7]);
        // Capped at CLUB_QUEUE_MAX (3)
        q = enqueueTrack(q, 9);
        expect(q.length).toBe(CLUB_QUEUE_MAX);
        expect(q).toEqual([5, 3, 7]);

        q = removeQueuedTrack(q, 1);
        expect(q).toEqual([5, 7]);

        const popped = dequeueNextTrack(q);
        expect(popped.nextTrackId).toBe(5);
        expect(popped.remaining).toEqual([7]);
    });

    it('clamps hype boosts, decays when idle, boosts with dancers, and floors at 85 during Neon Drop', () => {
        expect(applyHypeBoost(95, 20)).toBe(HYPE_MAX);
        expect(applyHypeBoost(10, -50)).toBe(0);

        const decayed = decayHype(50, 2, 0, false);
        expect(decayed).toBeLessThan(50);

        const boosted = decayHype(50, 2, 3, false);
        expect(boosted).toBeGreaterThan(50);

        const floored = decayHype(20, 1, 0, true);
        expect(floored).toBeGreaterThanOrEqual(85);
    });

    it('tracks Neon Drop active state and remaining seconds accurately', () => {
        const now = 1_000_000;
        expect(isNeonDropActive(now + 4200, now)).toBe(true);
        expect(getNeonDropRemainingSec(now + 4200, now)).toBe(5);
        expect(isNeonDropActive(now - 10, now)).toBe(false);
        expect(getNeonDropRemainingSec(now - 10, now)).toBe(0);
    });

    it('clamps filter norm, tempo ratio, and checks dancefloor geometry', () => {
        expect(clampFilterNorm(-2)).toBe(-1);
        expect(clampFilterNorm(2)).toBe(1);
        expect(clampFilterNorm(0.25)).toBe(0.25);

        expect(clampTempoRatio(0.5)).toBe(0.9);
        expect(clampTempoRatio(1.8)).toBe(1.15);
        expect(clampTempoRatio(1.05)).toBe(1.05);

        expect(isPointOnDancefloor(12.0, 5.0)).toBe(true);
        expect(isPointOnDancefloor(8.5, 3.5)).toBe(true);
        expect(isPointOnDancefloor(15.5, 7.5)).toBe(true);
        expect(isPointOnDancefloor(2, 18)).toBe(false);
    });

    it('AudioHub supports DJ filter, zero-allocation FFT bins reuse, and muted beat energy 0', () => {
        const hub = new AudioHub();
        hub.setDjFilter(-0.6);
        expect(hub.getDjFilter()).toBeCloseTo(-0.6, 5);
        hub.setDjFilter(4);
        expect(hub.getDjFilter()).toBe(1);

        const b1 = hub.getMusicBins();
        const b2 = hub.getMusicBins();
        expect(b1).toBe(b2);
        expect(hub.getBeatEnergy()).toBe(0);

        hub.setMusicMuted(true);
        expect(hub.getBeatEnergy()).toBe(0);
    });
});
