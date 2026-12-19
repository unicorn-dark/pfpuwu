import { describe, it, expect } from 'vitest';
import {
    MAX_GHOST_JSON_BYTES,
    SNAKE_GRID_H,
    SNAKE_GRID_W,
    buildSnakeGhostPayload,
    computeBreakerComboPoints,
    computeGhostSnakeAtTick,
    computeProgressiveDailyPot,
    computeSnakeFeverMultiplier,
    computeSnakeTickMs,
    createMulberry32,
    decodeGhostSteps,
    encodeGhostSteps,
    generateBreakerWave,
    generateDailySnakeHazards,
    getDailyPeriodKey,
    getDailySeedString,
    parseSnakeGhostPayload,
    type GhostDir
} from '$lib/game/activities/arcadeEngine';

describe('arcadeEngine pure logic', () => {
    it('formats UTC daily seed and period key consistently', () => {
        const ts = Date.parse('2026-12-19T08:00:00Z');
        expect(getDailySeedString(ts)).toBe('2026-12-19');
        expect(getDailyPeriodKey(ts)).toBe('daily:2026-12-19');
        expect(getDailyPeriodKey(ts).length).toBeLessThanOrEqual(24);
    });

    it('createMulberry32 produces identical sequences for the same seed', () => {
        const a = createMulberry32(12345);
        const b = createMulberry32(12345);
        expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    });

    it('generateDailySnakeHazards is deterministic and protects the spawn corridor', () => {
        const h1 = generateDailySnakeHazards('2026-12-19');
        const h2 = generateDailySnakeHazards('2026-12-19');
        expect(h1).toEqual(h2);
        expect(h1.length).toBeGreaterThanOrEqual(6);
        for (const h of h1) {
            expect(h.x).toBeGreaterThanOrEqual(0);
            expect(h.x).toBeLessThan(SNAKE_GRID_W);
            expect(h.y).toBeGreaterThanOrEqual(0);
            expect(h.y).toBeLessThan(SNAKE_GRID_H);
            const inCorridor = h.x >= 3 && h.x <= 12 && h.y >= 5 && h.y <= 9;
            expect(inCorridor).toBe(false);
        }
    });

    it('encodes/decodes RLE ghost steps cleanly and caps huge malformed strings', () => {
        const steps: GhostDir[] = ['R', 'R', 'R', 'U', 'U', 'L', 'D', 'D', 'D', 'D'];
        const rle = encodeGhostSteps(steps);
        expect(rle).toBe('R3U2L1D4');
        expect(decodeGhostSteps(rle)).toEqual(steps);

        const huge = decodeGhostSteps('R9999U9999D9999', 2400);
        expect(huge.length).toBe(2400);
    });

    it('buildSnakeGhostPayload stays strictly under 600 bytes and strips data URLs', () => {
        const longDirs: GhostDir[] = [];
        for (let i = 0; i < 1000; i++) {
            longDirs.push((['R', 'U', 'L', 'D'] as const)[i % 4]);
        }
        const payload = buildSnakeGhostPayload(
            '2026-12-19',
            '@champion_user_with_a_really_long_handle',
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
            longDirs
        );
        expect(payload.a).toBeUndefined();
        expect(JSON.stringify(payload).length).toBeLessThanOrEqual(MAX_GHOST_JSON_BYTES);
        expect(parseSnakeGhostPayload(payload, '2026-12-19')).toEqual(payload);
        expect(parseSnakeGhostPayload(payload, '2026-12-20')).toBeNull();
    });

    it('computeGhostSnakeAtTick advances head and tracks trailing segments', () => {
        const dirs: GhostDir[] = ['R', 'R', 'U', 'U'];
        const segs = computeGhostSnakeAtTick(dirs, 3, 7, 7, 4);
        expect(segs[0]).toEqual({ x: 9, y: 6 });
        expect(segs.length).toBe(4);
    });

    it('computes fever multiplier, snake speed ramp, breaker combos, and progressive pot', () => {
        expect(computeSnakeFeverMultiplier(1)).toBe(1);
        expect(computeSnakeFeverMultiplier(2)).toBe(1.5);
        expect(computeSnakeFeverMultiplier(4)).toBe(3);
        expect(computeSnakeFeverMultiplier(5)).toBe(4);

        expect(computeSnakeTickMs(0, false)).toBe(115);
        expect(computeSnakeTickMs(9999, false)).toBe(68);
        expect(computeSnakeTickMs(0, true)).toBe(141);

        expect(computeBreakerComboPoints(20, 1)).toBe(20);
        expect(computeBreakerComboPoints(20, 5)).toBe(40);
        expect(computeProgressiveDailyPot(0)).toBe(500);
        expect(computeProgressiveDailyPot(7)).toBe(1200);
    });

    it('generateBreakerWave creates armored stage 1 and boss core on stage 3+', () => {
        const s1 = generateBreakerWave(1, '2026-12-19');
        expect(s1.length).toBe(40);
        expect(s1.some((b) => b.kind === 'armored')).toBe(true);
        expect(s1.some((b) => b.kind === 'boss')).toBe(false);

        const s3 = generateBreakerWave(3, '2026-12-19');
        const bosses = s3.filter((b) => b.kind === 'boss');
        expect(bosses.length).toBe(4);
        expect(bosses.every((b) => b.hp === 4)).toBe(true);
    });
});
