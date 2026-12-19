// src/lib/game/isometric/pathfinding.ts
/**
 * Clearance-Weighted 1.0-Tile A* Pathfinding backed by ZoneCollisionWorld (K4/K5)
 * - Precomputed 8-bit swept-circle `navEdges` bitmask handles off-grid circles & rounded AABBs
 * - Static BFS obstacle-clearance penalty routes avatars naturally down open aisle centers
 * - Binary min-heap A* with bestReachableNode fallback (zero straight-line wall beelines!)
 * - Portal-edge whitelist so clicking any portal walks past the 0.95 trigger plane (to 0.65)
 * - Segment-0 verified string-pulling LOS using the exact same collision world as physics
 */

import {
    PLAYER_COLLISION_RADIUS,
    COLLISION_MAP,
    FOREST_COLLISION_MAP,
    MUSEUM_COLLISION_MAP,
    getZoneCollisionWorld,
    minColliderSignedDist,
    sweptCircleClear,
    type WorldZone,
    type ZoneCollisionWorld
} from './worldMap';

export interface Point {
    x: number;
    y: number;
}

const NAV_DIRS: ReadonlyArray<{ dx: number; dy: number; cost: number; bit: number }> = [
    { dx: 1, dy: 0, cost: 1.0, bit: 1 },
    { dx: -1, dy: 0, cost: 1.0, bit: 2 },
    { dx: 0, dy: 1, cost: 1.0, bit: 4 },
    { dx: 0, dy: -1, cost: 1.0, bit: 8 },
    { dx: 1, dy: 1, cost: 1.4142, bit: 16 },
    { dx: -1, dy: 1, cost: 1.4142, bit: 32 },
    { dx: 1, dy: -1, cost: 1.4142, bit: 64 },
    { dx: -1, dy: -1, cost: 1.4142, bit: 128 }
];

const NAV_CLEARANCE = PLAYER_COLLISION_RADIUS + 0.03; // 0.24
const LOS_CLEARANCE = PLAYER_COLLISION_RADIUS + 0.04; // 0.25

export interface ZoneNavCache {
    size: number;
    valid: Uint8Array;
    edges: Uint8Array;
    penalty: Float32Array;
    world: ZoneCollisionWorld;
}

const navCacheMap = new Map<WorldZone, ZoneNavCache>();

function isPortalTile(world: ZoneCollisionWorld, tx: number, ty: number): boolean {
    for (let i = 0; i < world.portals.length; i++) {
        const p = world.portals[i];
        const edgeX = p.wallEdge === 'west' ? 0 : world.size - 1;
        if (tx === edgeX && ty >= p.wallMinY && ty <= p.wallMaxY) return true;
    }
    return false;
}

function isPortalPoint(world: ZoneCollisionWorld, gx: number, gy: number): 'west' | 'east' | null {
    for (let i = 0; i < world.portals.length; i++) {
        const p = world.portals[i];
        if (gy >= p.wallMinY && gy <= p.wallMaxY + 1) {
            if (p.wallEdge === 'west' && gx <= 1.2) return 'west';
            if (p.wallEdge === 'east' && gx >= world.size - 1.2) return 'east';
        }
    }
    return null;
}

export function getZoneNavCache(zone: WorldZone): ZoneNavCache {
    const cached = navCacheMap.get(zone);
    if (cached) return cached;

    const world = getZoneCollisionWorld(zone);
    const size = world.size;
    const total = size * size;
    const valid = new Uint8Array(total);
    const edges = new Uint8Array(total);
    const distField = new Int16Array(total).fill(-1);
    const penalty = new Float32Array(total);

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const idx = y * size + x;
            if (isPortalTile(world, x, y)) {
                valid[idx] = 1;
                continue;
            }
            if (x < 1 || x >= size - 1 || y < 1 || y >= size - 1) {
                valid[idx] = 0;
                continue;
            }
            valid[idx] = minColliderSignedDist(world, x + 0.5, y + 0.5) >= NAV_CLEARANCE ? 1 : 0;
        }
    }

    // Precompute 8-bit swept-circle neighbor passability mask
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const idx = y * size + x;
            if (!valid[idx]) continue;
            let mask = 0;
            const cx = x + 0.5;
            const cy = y + 0.5;
            for (const dir of NAV_DIRS) {
                const nx = x + dir.dx;
                const ny = y + dir.dy;
                if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
                const nIdx = ny * size + nx;
                if (!valid[nIdx]) continue;
                if (sweptCircleClear(world, cx, cy, nx + 0.5, ny + 0.5, NAV_CLEARANCE)) {
                    mask |= dir.bit;
                }
            }
            edges[idx] = mask;
        }
    }

    // Static BFS obstacle-clearance distance field -> soft aisle-centering penalty
    const bfsQ: number[] = [];
    for (let i = 0; i < total; i++) {
        if (!valid[i]) {
            distField[i] = 0;
            bfsQ.push(i);
        }
    }
    let head = 0;
    while (head < bfsQ.length) {
        const idx = bfsQ[head++];
        const x = idx % size;
        const y = (idx - x) / size;
        const nextD = distField[idx] + 1;
        for (let k = 0; k < 4; k++) {
            const nx = x + NAV_DIRS[k].dx;
            const ny = y + NAV_DIRS[k].dy;
            if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
            const nIdx = ny * size + nx;
            if (distField[nIdx] === -1) {
                distField[nIdx] = nextD;
                bfsQ.push(nIdx);
            }
        }
    }
    for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
            const idx = y * size + x;
            if (!valid[idx]) continue;
            const d = distField[idx];
            if (d <= 1) {
                const hPinch = !valid[y * size + (x - 1)] && !valid[y * size + (x + 1)];
                const vPinch = !valid[(y - 1) * size + x] && !valid[(y + 1) * size + x];
                penalty[idx] = hPinch || vPinch ? 1.25 : 0.4;
            }
        }
    }

    const cache: ZoneNavCache = { size, valid, edges, penalty, world };
    navCacheMap.set(zone, cache);
    return cache;
}

function inferZoneFromArgs(collisionMap: boolean[][], mapSize: number, explicitZone?: WorldZone): WorldZone {
    if (explicitZone) return explicitZone;
    if (collisionMap === FOREST_COLLISION_MAP || mapSize === 20) return 'forest';
    if (collisionMap === MUSEUM_COLLISION_MAP || mapSize === 22) return 'museum';
    if (collisionMap === COLLISION_MAP) return 'casino';
    return 'casino';
}

function findNearestValidTile(
    cache: ZoneNavCache,
    gx: number,
    gy: number,
    refX: number,
    refY: number
): { x: number; y: number } | null {
    const size = cache.size;
    const baseTx = Math.max(0, Math.min(size - 1, Math.floor(gx)));
    const baseTy = Math.max(0, Math.min(size - 1, Math.floor(gy)));
    if (cache.valid[baseTy * size + baseTx]) {
        return { x: baseTx, y: baseTy };
    }

    let bestDist = Infinity;
    let bestTile: { x: number; y: number } | null = null;
    for (let r = 1; r <= 6; r++) {
        for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
                const nx = baseTx + dx;
                const ny = baseTy + dy;
                if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
                if (!cache.valid[ny * size + nx]) continue;
                const cx = nx + 0.5;
                const cy = ny + 0.5;
                const score = Math.hypot(cx - gx, cy - gy) + Math.hypot(cx - refX, cy - refY) * 0.15;
                if (score < bestDist) {
                    bestDist = score;
                    bestTile = { x: nx, y: ny };
                }
            }
        }
        if (bestTile) break;
    }
    return bestTile;
}

class MinHeap {
    private keys: number[] = [];
    private priorities: number[] = [];

    public get length(): number {
        return this.keys.length;
    }

    public push(key: number, priority: number) {
        this.keys.push(key);
        this.priorities.push(priority);
        this.siftUp(this.keys.length - 1);
    }

    public pop(): number {
        const top = this.keys[0];
        const lastKey = this.keys.pop()!;
        const lastPri = this.priorities.pop()!;
        if (this.keys.length > 0) {
            this.keys[0] = lastKey;
            this.priorities[0] = lastPri;
            this.siftDown(0);
        }
        return top;
    }

    private siftUp(i: number) {
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (this.priorities[i] >= this.priorities[p]) break;
            this.swap(i, p);
            i = p;
        }
    }

    private siftDown(i: number) {
        const n = this.keys.length;
        while (true) {
            let best = i;
            const l = (i << 1) + 1;
            const r = l + 1;
            if (l < n && this.priorities[l] < this.priorities[best]) best = l;
            if (r < n && this.priorities[r] < this.priorities[best]) best = r;
            if (best === i) break;
            this.swap(i, best);
            i = best;
        }
    }

    private swap(a: number, b: number) {
        const tk = this.keys[a];
        this.keys[a] = this.keys[b];
        this.keys[b] = tk;
        const tp = this.priorities[a];
        this.priorities[a] = this.priorities[b];
        this.priorities[b] = tp;
    }
}

/**
 * Finds the optimal clearance-weighted tile path from start to target using binary-heap A*
 * over the unified ZoneCollisionWorld.
 */
export function findPath(
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    collisionMap: boolean[][],
    mapSize: number,
    zone?: WorldZone
): Point[] {
    const resolvedZone = inferZoneFromArgs(collisionMap, mapSize, zone);
    const cache = getZoneNavCache(resolvedZone);
    const { size, valid, edges, penalty, world } = cache;

    const startTile = findNearestValidTile(cache, startX, startY, startX, startY);
    if (!startTile) return [];

    // Check if user clicked a portal gap -> target past the recessed 0.95 trigger plane!
    const portalSide = isPortalPoint(world, targetX, targetY);
    const targetTile = findNearestValidTile(cache, targetX, targetY, startX, startY);
    if (!targetTile) return [];

    const sIdx = startTile.y * size + startTile.x;
    const tIdx = targetTile.y * size + targetTile.x;

    let safeTargetX = targetTile.x + 0.5;
    let safeTargetY = targetTile.y + 0.5;

    if (portalSide === 'west') {
        safeTargetX = 0.65;
        safeTargetY = Math.max(targetTile.y + 0.2, Math.min(targetTile.y + 0.8, targetY));
    } else if (portalSide === 'east') {
        safeTargetX = size - 0.65;
        safeTargetY = Math.max(targetTile.y + 0.2, Math.min(targetTile.y + 0.8, targetY));
    } else if (
        targetX >= 1.0 &&
        targetX <= size - 1.0 &&
        targetY >= 1.0 &&
        targetY <= size - 1.0 &&
        minColliderSignedDist(world, targetX, targetY) >= NAV_CLEARANCE
    ) {
        // Leave exact open-floor click coordinates unclamped (kills [0.26, 0.74] dead bands!)
        safeTargetX = targetX;
        safeTargetY = targetY;
    }

    if (sIdx === tIdx) {
        return [{ x: safeTargetX, y: safeTargetY }];
    }

    const total = size * size;
    const gScore = new Float32Array(total).fill(Infinity);
    const parent = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap = new MinHeap();

    gScore[sIdx] = 0;
    const startH = Math.hypot(targetTile.x - startTile.x, targetTile.y - startTile.y);
    heap.push(sIdx, startH);

    let bestIdx = sIdx;
    let bestH = startH;
    let found = false;
    let iterations = 0;
    const maxIterations = total * 2;

    while (heap.length > 0 && iterations < maxIterations) {
        iterations++;
        const curIdx = heap.pop();
        if (closed[curIdx]) continue;
        closed[curIdx] = 1;

        const cx = curIdx % size;
        const cy = (curIdx - cx) / size;
        const curH = Math.hypot(targetTile.x - cx, targetTile.y - cy);
        if (curH < bestH) {
            bestH = curH;
            bestIdx = curIdx;
        }

        if (curIdx === tIdx) {
            found = true;
            break;
        }

        const mask = edges[curIdx];
        const baseG = gScore[curIdx];
        for (let k = 0; k < NAV_DIRS.length; k++) {
            const dir = NAV_DIRS[k];
            if ((mask & dir.bit) === 0) continue;
            const nx = cx + dir.dx;
            const ny = cy + dir.dy;
            const nIdx = ny * size + nx;
            if (closed[nIdx] || !valid[nIdx]) continue;

            const stepCost = baseG + dir.cost + penalty[nIdx];
            if (stepCost < gScore[nIdx]) {
                gScore[nIdx] = stepCost;
                parent[nIdx] = curIdx;
                const h = Math.hypot(targetTile.x - nx, targetTile.y - ny);
                heap.push(nIdx, stepCost + h);
            }
        }
    }

    // Reconstruct path to exact target OR bestReachableNode (zero straight-line wall beelines!)
    const endIdx = found ? tIdx : bestIdx;
    if (endIdx === sIdx) {
        if (found && sweptCircleClear(world, startX, startY, safeTargetX, safeTargetY, LOS_CLEARANCE)) {
            return [{ x: safeTargetX, y: safeTargetY }];
        }
        return [];
    }

    const rawPath: Point[] = [];
    let walk = endIdx;
    while (walk !== -1 && walk !== sIdx) {
        const wx = walk % size;
        const wy = (walk - wx) / size;
        rawPath.unshift({ x: wx + 0.5, y: wy + 0.5 });
        walk = parent[walk];
    }

    if (found && rawPath.length > 0) {
        rawPath[rawPath.length - 1] = { x: safeTargetX, y: safeTargetY };
    }

    // String-pulling LOS smoothing INCLUDING Segment-0 check from (startX, startY)
    const smoothed: Point[] = [];
    let anchor: Point = { x: startX, y: startY };
    let idx = 0;

    while (idx < rawPath.length) {
        let furthest = idx;
        for (let probe = rawPath.length - 1; probe >= idx; probe--) {
            if (sweptCircleClear(world, anchor.x, anchor.y, rawPath[probe].x, rawPath[probe].y, LOS_CLEARANCE)) {
                furthest = probe;
                break;
            }
        }
        smoothed.push(rawPath[furthest]);
        anchor = rawPath[furthest];
        idx = furthest + 1;
    }

    return smoothed;
}
