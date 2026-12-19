// src/lib/game/activities/arcadeEngine.ts
/**
 * Pure, zero-dependency engine for the 2-Cabinet Anti-Saturation Arcade:
 * 1. Hyper Snake '98 (Daily Seed, <600B RLE PFP Ghost, Fever Multiplier & Shield)
 * 2. Neon Breaker Overdrive (Daily Seed Waves, Boss Core, Powerups & Combos)
 */

export type ArcadeCabinetId = 'snake' | 'breaker';
export type GhostDir = 'U' | 'D' | 'L' | 'R';

export const ARCADE_TOKEN_COST = 100;
export const ARCADE_TARGET_PAYOUT = 200;
export const ARCADE_CHAMPION_BONUS = 150;

export const SNAKE_GRID_W = 20;
export const SNAKE_GRID_H = 14;
export const SNAKE_DAILY_TARGET = 500;
export const BREAKER_DAILY_TARGET = 750;
export const SNAKE_FEVER_WINDOW_MS = 3_800;
export const MAX_GHOST_JSON_BYTES = 580;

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

/**
 * Generates deterministic Neon Breaker Overdrive brick waves (logical canvas 440x308).
 */
export function generateBreakerWave(stage: number, seedStr: string): BreakerBrickDef[] {
    const safeStage = Math.max(1, Math.floor(stage));
    const rng = createMulberry32(hashSeed(`breaker:${seedStr}:s${safeStage}`));
    const cols = 8;
    const rows = 5;
    const bw = 48;
    const bh = 15;
    const gap = 4;
    const offsetX = 14;
    const offsetY = 34;
    const palette = ['#ff007f', '#a855f7', '#00e5ff', '#00ff88', '#38bdf8'];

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
                    hp: 4,
                    maxHp: 4,
                    pts: 140,
                    color: '#fde047',
                    kind: 'boss'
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

export function computeBreakerComboPoints(basePts: number, comboCount: number): number {
    const mult = Math.min(4, 1 + Math.floor(Math.max(0, comboCount - 1) / 2) * 0.5);
    return Math.round(Math.max(0, basePts) * mult);
}

export function computeProgressiveDailyPot(dailyEntryCount: number): number {
    return 500 + Math.max(0, Math.floor(dailyEntryCount)) * 100;
}
