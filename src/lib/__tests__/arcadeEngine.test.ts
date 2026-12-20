import { describe, it, expect } from 'vitest';
import {
    BREAKER_BREACH_Y,
    BREAKER_DAILY_TARGET,
    BREAKER_PADDLE_MIN_W,
    BREAKER_PADDLE_START_W,
    COIN_DAILY_TARGET,
    MAX_GHOST_JSON_BYTES,
    SNAKE_GRID_H,
    SNAKE_GRID_W,
    applyBreakerWallCrush,
    applyCoinRushCatch,
    buildSnakeGhostPayload,
    computeBreakerBallSpeed,
    computeBreakerComboPoints,
    computeBreakerGauntletClearBonus,
    computeBreakerPaddleWidth,
    computeGhostSnakeAtTick,
    computeProgressiveDailyPot,
    computeSnakeFeverMultiplier,
    computeSnakeTickMs,
    createMulberry32,
    decodeGhostSteps,
    encodeGhostSteps,
    generateBreakerWave,
    generateDailySnakeHazards,
    getBreakerStageConfig,
    getDailyPeriodKey,
    getDailySeedString,
    normalizeBreakerBallVelocity,
    parseSnakeGhostPayload,
    retractBreakerBricks,
    rollCoinRushItem,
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

    it('calibrates daily targets and Neon Breaker B5b stage ramp + Overdrive', () => {
        expect(BREAKER_DAILY_TARGET).toBe(2000);
        expect(COIN_DAILY_TARGET).toBe(650);

        const speeds = [1, 2, 3, 4, 5, 6, 7, 8].map((s) => computeBreakerBallSpeed(s, 0));
        for (let i = 1; i < speeds.length; i++) {
            expect(speeds[i]).toBeGreaterThan(speeds[i - 1]);
        }
        expect(speeds[0]).toBe(260);
        expect(speeds[5]).toBe(445);
        expect(speeds[7]).toBe(535);
        // Rally cap rises uncapped in Overdrive
        expect(getBreakerStageConfig(7).maxRallySpeed).toBeGreaterThan(getBreakerStageConfig(6).maxRallySpeed);
        expect(computeBreakerBallSpeed(1, 999)).toBe(330);
        expect(computeBreakerBallSpeed(8, 999)).toBe(675);

        // Paddle shrink curve: 76 -> 48 (S1-S5), 41 (S6), 38 floor (S7+)
        expect(computeBreakerPaddleWidth(1, false)).toBe(BREAKER_PADDLE_START_W);
        expect(computeBreakerPaddleWidth(5, false)).toBe(48);
        expect(computeBreakerPaddleWidth(6, false)).toBe(41);
        expect(computeBreakerPaddleWidth(7, false)).toBe(BREAKER_PADDLE_MIN_W);
        expect(computeBreakerPaddleWidth(20, false)).toBe(BREAKER_PADDLE_MIN_W);
        expect(getBreakerStageConfig(6).wideAllowed).toBe(false);
        expect(computeBreakerPaddleWidth(6, true)).toBe(41);

        // Keyboard speed scales cleanly with stage
        expect(getBreakerStageConfig(5).keyboardPaddleSpeed).toBeGreaterThan(
            getBreakerStageConfig(1).keyboardPaddleSpeed
        );
        expect(computeBreakerGauntletClearBonus(3)).toBe(1750);
        expect(computeBreakerGauntletClearBonus(1)).toBe(1250);
    });

    it('normalizeBreakerBallVelocity preserves magnitude and prevents stall angles', () => {
        const horiz = normalizeBreakerBallVelocity(500, 0.01, 400);
        expect(Math.hypot(horiz.vx, horiz.vy)).toBeCloseTo(400, 4);
        expect(Math.abs(horiz.vy)).toBeGreaterThanOrEqual(400 * 0.32 - 0.01);

        const vert = normalizeBreakerBallVelocity(0.001, -400, 400);
        expect(Math.hypot(vert.vx, vert.vy)).toBeCloseTo(400, 4);
        expect(Math.abs(vert.vx)).toBeGreaterThanOrEqual(400 * 0.14 - 0.01);
    });

    it('applyBreakerWallCrush ejects trapped balls and detects breach; retractBreakerBricks clamps to minTopY', () => {
        const bricks = [
            { id: 1, x: 100, y: 120, w: 48, h: 15, hp: 2, maxHp: 2, pts: 40, color: '#fff', kind: 'armored' as const },
            { id: 2, x: 100, y: 256, w: 48, h: 15, hp: 1, maxHp: 1, pts: 20, color: '#fff', kind: 'normal' as const }
        ];
        const balls = [{ x: 124, y: 132, vx: 120, vy: -200, r: 5 }];
        const res = applyBreakerWallCrush(bricks, 16, balls, BREAKER_BREACH_Y);
        expect(res.breached).toBe(true);
        // Ball must not overlap brick 1 after drop
        const b1 = bricks[0];
        const overlaps =
            balls[0].x + 5 > b1.x &&
            balls[0].x - 5 < b1.x + b1.w &&
            balls[0].y + 5 > b1.y &&
            balls[0].y - 5 < b1.y + b1.h;
        expect(overlaps).toBe(false);

        retractBreakerBricks(bricks, 200, 34);
        expect(bricks[0].y).toBe(34);
    });

    it('rollCoinRushItem is deterministic, matches ebbe980 point values, and floors score at 0', () => {
        const r1 = createMulberry32(999);
        const r2 = createMulberry32(999);
        const seq1 = Array.from({ length: 20 }, () => rollCoinRushItem(r1));
        const seq2 = Array.from({ length: 20 }, () => rollCoinRushItem(r2));
        expect(seq1).toEqual(seq2);

        const expectedPts: Record<string, number> = {
            coin: 25,
            gem: 50,
            unicorn: 85,
            bomb: -65,
            skull: -95
        };
        const r3 = createMulberry32(42);
        const seen = new Set<string>();
        for (let i = 0; i < 200; i++) {
            const item = rollCoinRushItem(r3);
            seen.add(item.kind);
            expect(item.pts).toBe(expectedPts[item.kind]);
            expect(item.isHazard).toBe(item.pts < 0);
        }
        expect(seen.size).toBe(5);

        expect(applyCoinRushCatch(20, -95)).toBe(0);
        expect(applyCoinRushCatch(100, 85)).toBe(185);
    });
});
