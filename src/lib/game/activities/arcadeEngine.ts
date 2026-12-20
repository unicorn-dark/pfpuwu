// src/lib/game/activities/arcadeEngine.ts
/**
 * Pure, zero-dependency engine for the 3-Cabinet Anti-Saturation Arcade:
 * 1. Hyper Snake '98 (Daily Seed, <600B RLE PFP Ghost, Fever Multiplier & Shield)
 * 2. Neon Breaker Overdrive (B5b: 5-Stage Gauntlet -> 1-Life Sudden-Death Overdrive)
 * 3. Coin Rush '98 (C1: Faithful 25s Daily-Seeded Falling Catcher)
 */

export type ArcadeCabinetId = 'snake' | 'breaker' | 'coin';
export type GhostDir = 'U' | 'D' | 'L' | 'R';

export const ARCADE_TOKEN_COST = 100;
export const ARCADE_TARGET_PAYOUT = 200;
export const ARCADE_CHAMPION_BONUS = 150;

export const SNAKE_GRID_W = 20;
export const SNAKE_GRID_H = 14;
export const SNAKE_DAILY_TARGET = 500;
export const BREAKER_DAILY_TARGET = 2000;
export const SNAKE_FEVER_WINDOW_MS = 3_800;
export const MAX_GHOST_JSON_BYTES = 580;

export const BREAKER_START_LIVES = 3;
export const BREAKER_GAUNTLET_STAGES = 5;
export const BREAKER_PADDLE_START_W = 76;
export const BREAKER_PADDLE_MIN_W = 38;
export const BREAKER_BREACH_Y = 282;
export const BREAKER_CRUSH_RETRACT_PX = 48;

export const COIN_DAILY_TARGET = 650;
export const COIN_RUSH_DURATION_SEC = 25;
export const COIN_RUSH_STAGE_W = 440;
export const COIN_RUSH_STAGE_H = 308;
export const COIN_RUSH_BASKET_W = 64;
export const COIN_RUSH_BASKET_SPEED = 480;
export const COIN_RUSH_SPAWN_RATE_PER_SEC = 12.5;
export const COIN_RUSH_VY_MIN = 295;
export const COIN_RUSH_VY_MAX = 495;

export interface BreakerStageConfig {
    stage: number;
    isOverdrive: boolean;
    launchSpeed: number;
    maxRallySpeed: number;
    rallyStep: number;
    paddleWidth: number;
    widePaddleWidth: number;
    wideAllowed: boolean;
    keyboardPaddleSpeed: number;
    initialOffsetY: number;
    crushIntervalSec: number | null;
    crushDropPx: number;
    capsuleDropScale: number;
}

export type CoinRushItemKind = 'coin' | 'gem' | 'unicorn' | 'bomb' | 'skull';

export interface CoinRushSpawnDef {
    kind: CoinRushItemKind;
    emoji: string;
    pts: number;
    isHazard: boolean;
    x: number;
    y: number;
    vy: number;
}

export interface SnakeGhostPayload {
    v: 1;
    seed: string;
    u: string;
    a?: string;
    r: string;
}

export interface BreakerBrickDef {
    id: number;
    x: number;
    y: number;
    w: number;
    h: number;
    hp: number;
    maxHp: number;
    pts: number;
    color: string;
    kind: 'normal' | 'armored' | 'gold' | 'boss';
}

export function getDailySeedString(nowMs = Date.now()): string {
    return new Date(nowMs).toISOString().slice(0, 10);
}

export function getDailyPeriodKey(nowMs = Date.now()): string {
    return `daily:${getDailySeedString(nowMs)}`;
}

export function hashSeed(input: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

export function createMulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
    };
}

/**
 * Generates deterministic, fair symmetrical firewall hazards for today's Snake map.
 * Strictly keeps the spawn corridor (x: 3..12, y: 5..9) and outer ring clear.
 */
export function generateDailySnakeHazards(
    seedStr: string,
    gridW = SNAKE_GRID_W,
    gridH = SNAKE_GRID_H
): Array<{ x: number; y: number }> {
    const rng = createMulberry32(hashSeed(`snake:${seedStr}`));
    const targetPairs = 4 + Math.floor(rng() * 2); // 8 or 10 hazards
    const seen = new Set<string>();
    const out: Array<{ x: number; y: number }> = [];

    const isSafeCorridor = (x: number, y: number) =>
        x >= 3 && x <= 12 && y >= 5 && y <= 9;

    const addCell = (x: number, y: number) => {
        if (x <= 1 || x >= gridW - 2 || y <= 1 || y >= gridH - 2) return false;
        if (isSafeCorridor(x, y)) return false;
        const key = `${x},${y}`;
        if (seen.has(key)) return false;
        seen.add(key);
        out.push({ x, y });
        return true;
    };

    for (let attempt = 0; attempt < 80 && out.length < targetPairs * 2; attempt++) {
        const x = 2 + Math.floor(rng() * (Math.floor(gridW / 2) - 2));
        const y = 2 + Math.floor(rng() * (gridH - 4));
        const mx = gridW - 1 - x;
        const my = rng() < 0.5 ? y : gridH - 1 - y;
        if (!isSafeCorridor(x, y) && !isSafeCorridor(mx, my)) {
            addCell(x, y);
            if (out.length < targetPairs * 2) addCell(mx, my);
        }
    }

    return out;
}

export function computeSnakeFeverMultiplier(comboChain: number): number {
    if (comboChain <= 1) return 1;
    if (comboChain === 2) return 1.5;
    if (comboChain === 3) return 2;
    if (comboChain === 4) return 3;
    return 4;
}

export function computeSnakeTickMs(score: number, slowActive: boolean): number {
    const base = Math.max(68, 115 - Math.floor(Math.max(0, score) / 45) * 3);
    return slowActive ? base + 26 : base;
}

export function encodeGhostSteps(dirs: GhostDir[], maxTapeChars = 320): string {
    if (!dirs.length || maxTapeChars <= 0) return '';
    let out = '';
    let cur = dirs[0];
    let count = 1;

    const flush = (d: GhostDir, n: number): boolean => {
        const tok = `${d}${n}`;
        if (out.length + tok.length > maxTapeChars) return false;
        out += tok;
        return true;
    };

    for (let i = 1; i < dirs.length; i++) {
        const d = dirs[i];
        if (d === cur && count < 999) {
            count++;
        } else {
            if (!flush(cur, count)) return out;
            cur = d;
            count = 1;
        }
    }
    flush(cur, count);
    return out;
}

export function decodeGhostSteps(rle: string, maxSteps = 2400): GhostDir[] {
    if (typeof rle !== 'string' || !rle || maxSteps <= 0) return [];
    const out: GhostDir[] = [];
    const re = /([UDLR])(\d{1,4})/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rle)) !== null && out.length < maxSteps) {
        const dir = m[1] as GhostDir;
        const count = Math.min(maxSteps - out.length, parseInt(m[2], 10) || 0);
        for (let i = 0; i < count; i++) out.push(dir);
    }
    return out;
}

export function buildSnakeGhostPayload(
    seed: string,
    username: string,
    avatarUrl: string | undefined,
    dirs: GhostDir[]
): SnakeGhostPayload {
    const cleanUser = (username || 'anon').replace(/^@/, '').toLowerCase().slice(0, 24);
    const cleanAvatar =
        typeof avatarUrl === 'string' &&
        avatarUrl.length > 0 &&
        avatarUrl.length <= 140 &&
        !avatarUrl.startsWith('data:image/')
            ? avatarUrl
            : undefined;

    const basePayload: SnakeGhostPayload = {
        v: 1,
        seed: seed.slice(0, 16),
        u: cleanUser,
        ...(cleanAvatar ? { a: cleanAvatar } : {}),
        r: ''
    };

    const overhead = JSON.stringify(basePayload).length;
    const budget = Math.max(0, MAX_GHOST_JSON_BYTES - overhead);
    let tape = encodeGhostSteps(dirs, Math.min(340, budget));

    const payload: SnakeGhostPayload = { ...basePayload, r: tape };
    while (JSON.stringify(payload).length > MAX_GHOST_JSON_BYTES && tape.length > 0) {
        tape = tape.replace(/[UDLR]\d+$/, '');
        payload.r = tape;
    }
    return payload;
}

export function parseSnakeGhostPayload(
    raw: unknown,
    expectedSeed?: string
): SnakeGhostPayload | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (obj.v !== 1 || typeof obj.r !== 'string' || typeof obj.seed !== 'string') return null;
    if (expectedSeed && obj.seed !== expectedSeed) return null;
    const u = typeof obj.u === 'string' ? obj.u.slice(0, 24) : 'champ';
    const a =
        typeof obj.a === 'string' && obj.a.length <= 140 && !obj.a.startsWith('data:image/')
            ? obj.a
            : undefined;
    return { v: 1, seed: obj.seed, u, ...(a ? { a } : {}), r: obj.r };
}

export function computeGhostSnakeAtTick(
    dirs: GhostDir[],
    tick: number,
    startX = 7,
    startY = 7,
    length = 5,
    gridW = SNAKE_GRID_W,
    gridH = SNAKE_GRID_H
): Array<{ x: number; y: number }> {
    const steps = Math.max(0, Math.min(tick, dirs.length));
    const history: Array<{ x: number; y: number }> = [{ x: startX, y: startY }];
    let cx = startX;
    let cy = startY;
    for (let i = 0; i < steps; i++) {
        const d = dirs[i];
        if (d === 'U') cy = Math.max(0, cy - 1);
        else if (d === 'D') cy = Math.min(gridH - 1, cy + 1);
        else if (d === 'L') cx = Math.max(0, cx - 1);
        else if (d === 'R') cx = Math.min(gridW - 1, cx + 1);
        history.push({ x: cx, y: cy });
    }
    const segs: Array<{ x: number; y: number }> = [];
    for (let i = history.length - 1; i >= 0 && segs.length < length; i--) {
        segs.push(history[i]);
    }
    return segs;
}

export function getBreakerStageConfig(stage: number): BreakerStageConfig {
    const s = Math.max(1, Math.floor(stage));
    const isOverdrive = s > BREAKER_GAUNTLET_STAGES;
    const keyboardPaddleSpeed = Math.min(680, 390 + (s - 1) * 38);

    if (!isOverdrive) {
        const launchSpeed = 260 + (s - 1) * 35;
        const maxRallySpeed = 330 + (s - 1) * 45;
        const paddleWidth = Math.max(48, BREAKER_PADDLE_START_W - (s - 1) * 7);
        const widePaddleWidth = Math.min(104, Math.round(paddleWidth * 1.4));
        const initialOffsetY = 34 + (s - 1) * 10;
        const crushIntervalSec = s < 3 ? null : s === 3 ? 18 : s === 4 ? 14 : 11;
        const crushDropPx = s < 3 ? 0 : 10;
        const capsuleDropScale = Math.max(0.6, 1 - (s - 1) * 0.1);
        return {
            stage: s,
            isOverdrive: false,
            launchSpeed,
            maxRallySpeed,
            rallyStep: 6,
            paddleWidth,
            widePaddleWidth,
            wideAllowed: true,
            keyboardPaddleSpeed,
            initialOffsetY,
            crushIntervalSec,
            crushDropPx,
            capsuleDropScale
        };
    }

    const od = s - BREAKER_GAUNTLET_STAGES;
    const launchSpeed = 400 + od * 45;
    const maxRallySpeed = 510 + od * 55;
    const paddleWidth = Math.max(BREAKER_PADDLE_MIN_W, 48 - (od === 1 ? 7 : 10));
    const initialOffsetY = Math.min(124, 74 + od * 22);
    const crushIntervalSec = Math.max(4.5, 10 - od * 1.5);
    return {
        stage: s,
        isOverdrive: true,
        launchSpeed,
        maxRallySpeed,
        rallyStep: 8,
        paddleWidth,
        widePaddleWidth: paddleWidth,
        wideAllowed: false,
        keyboardPaddleSpeed,
        initialOffsetY,
        crushIntervalSec,
        crushDropPx: 16,
        capsuleDropScale: 0.5
    };
}

export function computeBreakerBallSpeed(stage: number, rallyHits: number): number {
    const cfg = getBreakerStageConfig(stage);
    return Math.min(cfg.maxRallySpeed, cfg.launchSpeed + Math.max(0, Math.floor(rallyHits)) * cfg.rallyStep);
}

export function computeBreakerPaddleWidth(stage: number, wideActive = false): number {
    const cfg = getBreakerStageConfig(stage);
    return wideActive && cfg.wideAllowed ? cfg.widePaddleWidth : cfg.paddleWidth;
}

export function computeBreakerGauntletClearBonus(remainingLives: number): number {
    return 1000 + Math.max(0, Math.floor(remainingLives)) * 250;
}

export function normalizeBreakerBallVelocity(
    vx: number,
    vy: number,
    targetSpeed: number
): { vx: number; vy: number } {
    const spd = Math.max(1, targetSpeed);
    let nx = Number.isFinite(vx) ? vx : 0;
    let ny = Number.isFinite(vy) ? vy : -1;
    const len = Math.hypot(nx, ny);
    if (len < 1e-6) {
        nx = 0.35;
        ny = -Math.sqrt(1 - 0.35 * 0.35);
    } else {
        nx /= len;
        ny /= len;
    }

    const sx = nx < 0 ? -1 : 1;
    const sy = ny < 0 ? -1 : 1;
    const minVy = 0.32;
    const minVx = 0.14;

    if (Math.abs(ny) < minVy) {
        ny = sy * minVy;
        nx = sx * Math.sqrt(Math.max(0, 1 - minVy * minVy));
    }
    if (Math.abs(nx) < minVx) {
        nx = sx * minVx;
        ny = sy * Math.sqrt(Math.max(0, 1 - minVx * minVx));
    }

    const finalLen = Math.hypot(nx, ny) || 1;
    return {
        vx: (nx / finalLen) * spd,
        vy: (ny / finalLen) * spd
    };
}

export function applyBreakerWallCrush(
    bricks: BreakerBrickDef[],
    dropPx: number,
    balls: Array<{ x: number; y: number; vx: number; vy: number; r?: number }>,
    breachY = BREAKER_BREACH_Y,
    ceilingY = 8
): { breached: boolean; maxBottom: number } {
    const safeDrop = Math.max(0, dropPx);
    let maxBottom = 0;

    for (let i = 0; i < bricks.length; i++) {
        const b = bricks[i];
        if (b.hp <= 0) continue;
        b.y += safeDrop;
        if (b.y + b.h > maxBottom) maxBottom = b.y + b.h;
    }

    // 2-pass AABB anti-trap ball push-out
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < balls.length; i++) {
            const ball = balls[i];
            const r = ball.r ?? 5;
            for (let j = 0; j < bricks.length; j++) {
                const b = bricks[j];
                if (b.hp <= 0) continue;
                const overlapX = ball.x + r > b.x && ball.x - r < b.x + b.w;
                const overlapY = ball.y + r > b.y && ball.y - r < b.y + b.h;
                if (!overlapX || !overlapY) continue;

                const midY = b.y + b.h / 2;
                const canEjectUp = b.y - 2 * r - 2 >= ceilingY;
                if (ball.y < midY && canEjectUp) {
                    ball.y = b.y - r - 0.5;
                } else {
                    ball.y = b.y + b.h + r + 0.5;
                    ball.vy = Math.abs(ball.vy);
                }
            }
        }
    }

    return { breached: maxBottom >= breachY, maxBottom };
}

export function retractBreakerBricks(
    bricks: BreakerBrickDef[],
    retractPx = BREAKER_CRUSH_RETRACT_PX,
    minTopY = 34
): void {
    let currentMinY = Infinity;
    for (let i = 0; i < bricks.length; i++) {
        const b = bricks[i];
        if (b.hp <= 0) continue;
        if (b.y < currentMinY) currentMinY = b.y;
    }
    if (!Number.isFinite(currentMinY)) return;
    const actualRetract = Math.max(0, Math.min(Math.max(0, retractPx), currentMinY - minTopY));
    if (actualRetract <= 0) return;
    for (let i = 0; i < bricks.length; i++) {
        const b = bricks[i];
        if (b.hp <= 0) continue;
        b.y -= actualRetract;
    }
}

/**
 * Generates deterministic Neon Breaker Overdrive brick waves (logical canvas 440x308).
 */
export function generateBreakerWave(stage: number, seedStr: string): BreakerBrickDef[] {
    const safeStage = Math.max(1, Math.floor(stage));
    const cfg = getBreakerStageConfig(safeStage);
    const rng = createMulberry32(hashSeed(`breaker:${seedStr}:s${safeStage}`));
    const cols = 8;
    const rows = 5;
    const bw = 48;
    const bh = 15;
    const gap = 4;
    const offsetX = 14;
    const offsetY = cfg.initialOffsetY;
    const palette = ['#ff007f', '#a855f7', '#00e5ff', '#00ff88', '#38bdf8'];
    const bossHp = Math.min(7, 4 + Math.floor((safeStage - 3) / 2));

    const bricks: BreakerBrickDef[] = [];
    let id = 1;

    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const x = offsetX + c * (bw + gap);
            const y = offsetY + r * (bh + gap);

            // Stage 3+: Center 2x2 glowing Boss Core!
            if (safeStage >= 3 && (r === 1 || r === 2) && (c === 3 || c === 4)) {
                bricks.push({
                    id: id++,
                    x,
                    y,
                    w: bw,
                    h: bh,
                    hp: bossHp,
                    maxHp: bossHp,
                    pts: 140,
                    color: '#fde047',
                    kind: 'boss'
                });
                continue;
            }

            if (safeStage >= 4 && r === 0) {
                const armHp = safeStage >= 6 ? 3 : 2;
                bricks.push({
                    id: id++,
                    x,
                    y,
                    w: bw,
                    h: bh,
                    hp: armHp,
                    maxHp: armHp,
                    pts: safeStage >= 6 ? 70 : 50,
                    color: safeStage >= 6 ? '#f43f5e' : '#ff2e63',
                    kind: 'armored'
                });
                continue;
            }

            if (safeStage === 2 && (r === 0 || (Math.abs(c - 3.5) <= 1.5 && r === 2))) {
                bricks.push({
                    id: id++,
                    x,
                    y,
                    w: bw,
                    h: bh,
                    hp: 2,
                    maxHp: 2,
                    pts: 45,
                    color: '#c084fc',
                    kind: 'armored'
                });
                continue;
            }

            if (safeStage >= 3 && r === 3 && c >= 2 && c <= 5) {
                bricks.push({
                    id: id++,
                    x,
                    y,
                    w: bw,
                    h: bh,
                    hp: 2,
                    maxHp: 2,
                    pts: 55,
                    color: '#f97316',
                    kind: 'armored'
                });
                continue;
            }

            if (safeStage === 1 && r === 0) {
                bricks.push({
                    id: id++,
                    x,
                    y,
                    w: bw,
                    h: bh,
                    hp: 2,
                    maxHp: 2,
                    pts: 40,
                    color: '#ff2e63',
                    kind: 'armored'
                });
                continue;
            }

            const isGold = rng() < 0.14;
            bricks.push({
                id: id++,
                x,
                y,
                w: bw,
                h: bh,
                hp: 1,
                maxHp: 1,
                pts: isGold ? 60 : 20 + (rows - r) * 5,
                color: isGold ? '#facc15' : palette[r % palette.length],
                kind: isGold ? 'gold' : 'normal'
            });
        }
    }

    return bricks;
}

export function rollCoinRushItem(
    rng: () => number,
    stageW = COIN_RUSH_STAGE_W
): CoinRushSpawnDef {
    const r = rng();
    const x = 22 + rng() * Math.max(1, stageW - 44);
    const vy = COIN_RUSH_VY_MIN + rng() * (COIN_RUSH_VY_MAX - COIN_RUSH_VY_MIN);

    if (r < 0.3) {
        return { kind: 'bomb', emoji: '💣', pts: -65, isHazard: true, x, y: -16, vy };
    }
    if (r < 0.42) {
        return { kind: 'skull', emoji: '💀', pts: -95, isHazard: true, x, y: -16, vy };
    }
    if (r < 0.68) {
        return { kind: 'coin', emoji: '🪙', pts: 25, isHazard: false, x, y: -16, vy };
    }
    if (r < 0.9) {
        return { kind: 'gem', emoji: '💎', pts: 50, isHazard: false, x, y: -16, vy };
    }
    return { kind: 'unicorn', emoji: '🦄', pts: 85, isHazard: false, x, y: -16, vy };
}

export function applyCoinRushCatch(currentScore: number, pts: number): number {
    return Math.max(0, Math.round(currentScore + pts));
}

export function computeBreakerComboPoints(basePts: number, comboCount: number): number {
    const mult = Math.min(4, 1 + Math.floor(Math.max(0, comboCount - 1) / 2) * 0.5);
    return Math.round(Math.max(0, basePts) * mult);
}

export function computeProgressiveDailyPot(dailyEntryCount: number): number {
    return 500 + Math.max(0, Math.floor(dailyEntryCount)) * 100;
}
