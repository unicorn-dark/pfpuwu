import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { gridToScreen, calculateDepth } from '$lib/game/isometric/isoMath';
import { findPath, getZoneNavCache } from '$lib/game/isometric/pathfinding';
import {
    ARCADE_CABINETS,
    CASINO_DICE_SEATS,
    CASINO_ROULETTE_MATS,
    CASINO_STATIONS,
    CLUB_NEON_BOUNDS,
    MUSEUM_PEDESTAL_LOCATIONS,
    WALL_FASCIA_SIGNS,
    ZONE_SIZES,
    ZONE_SPAWNS,
    ZONE_WALL_HEIGHTS,
    findNearestArcadeCabinet,
    getDistanceToStation,
    getPortalTransition,
    getVisualElevationPx,
    type WorldZone
} from '$lib/game/isometric/stationRegistry';
import {
    computeStaticFloorDimensions,
    getWallFootAoQuad,
    isoTilePoint
} from '$lib/game/isometric/terrainBaker';
import {
    COLLISION_MAP,
    FOREST_COLLISION_MAP,
    MUSEUM_COLLISION_MAP,
    MUSEUM_OBJECTS,
    PLAYER_COLLISION_RADIUS,
    TileType,
    WORLD_OBJECTS,
    WORLD_TILES,
    getZoneCollisionWorld,
    isWalkable,
    minColliderSignedDist,
    resolveMoveWithSliding
} from '$lib/game/isometric/worldMap';
import { isPointOnDancefloor } from '$lib/game/activities/clubNeon';
import { DiceDuelManager } from '$lib/game/activities/diceDuel';

const atlasManifest = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'static/assets/iso/atlas.json'), 'utf8')
) as {
    version: number;
    pixelRatio?: number;
    pad?: number;
    width: number;
    height: number;
    frames: Record<
        string,
        {
            x: number;
            y: number;
            w: number;
            h: number;
            drawW: number;
            drawH: number;
            groundOffsetY: number;
            glowAnchorY?: number;
            labelAnchorY?: number;
        }
    >;
};
const atlasRaw = atlasManifest.frames;

const TYPE_TO_ATLAS: Record<string, string> = {
    dice_table: 'dice_table',
    roulette_wheel: 'roulette_table',
    blackjack_table: 'blackjack_table',
    slot_machine: 'slot_machine',
    crash_rocket: 'crash_launchpad',
    fountain: 'fountain_round',
    dj_booth: 'dj_booth',
    club_speaker: 'club_speaker',
    palm_tree: 'tree_palm_1',
    pine_tree: 'tree_pine_tall',
    sakura_tree: 'tree_sakura_1',
    campfire_pit: 'campfire_stones',
    log_bench: 'log_seat_nw',
    picnic_table: 'sakura_duel_table',
    firefly_shrine: 'shrine_torii',
    sofa: 'sofa_vip_ne',
    bar_counter: 'bar_counter',
    arcade_cabinet: 'arcade_cabinet_1',
    mines_table: 'mines_table',
    museum_pedestal: 'museum_pedestal'
};

describe('world spatial, physics, visual-sign, depth & wire invariants', () => {
    it('maintains a single 4/8-connected walkable component across all 3 zones (0 unreachable pockets)', () => {
        const zones: WorldZone[] = ['casino', 'forest', 'museum'];
        const dirs = [
            { dx: 1, dy: 0, bit: 1 },
            { dx: -1, dy: 0, bit: 2 },
            { dx: 0, dy: 1, bit: 4 },
            { dx: 0, dy: -1, bit: 8 },
            { dx: 1, dy: 1, bit: 16 },
            { dx: -1, dy: 1, bit: 32 },
            { dx: 1, dy: -1, bit: 64 },
            { dx: -1, dy: -1, bit: 128 }
        ];

        for (const zone of zones) {
            const cache = getZoneNavCache(zone);
            const sp = ZONE_SPAWNS[zone];
            const sIdx = Math.floor(sp.y) * cache.size + Math.floor(sp.x);
            expect(cache.valid[sIdx], `${zone} spawn invalid`).toBe(1);

            const visited = new Uint8Array(cache.size * cache.size);
            const q = [sIdx];
            visited[sIdx] = 1;
            let head = 0;
            while (head < q.length) {
                const cur = q[head++];
                const cx = cur % cache.size;
                const cy = (cur - cx) / cache.size;
                const mask = cache.edges[cur];
                for (const d of dirs) {
                    if ((mask & d.bit) === 0) continue;
                    const nx = cx + d.dx;
                    const ny = cy + d.dy;
                    const nIdx = ny * cache.size + nx;
                    if (!visited[nIdx] && cache.valid[nIdx]) {
                        visited[nIdx] = 1;
                        q.push(nIdx);
                    }
                }
            }

            let validCount = 0;
            let reachedCount = 0;
            for (let i = 0; i < cache.valid.length; i++) {
                if (cache.valid[i]) {
                    validCount++;
                    if (visited[i]) reachedCount++;
                }
            }
            expect(reachedCount, `${zone}: unreachable walkable tiles`).toBe(validCount);
        }
    });

    it('keeps all 40 Club Neon dancefloor tiles unobstructed, checkered, flat, and inside isPointOnDancefloor', () => {
        const df = CLUB_NEON_BOUNDS.dancefloor;
        let count = 0;
        for (let y = df.minY; y <= df.maxY; y++) {
            for (let x = df.minX; x <= df.maxX; x++) {
                count++;
                const t = WORLD_TILES[y][x];
                expect(t === TileType.CHECKER_LIGHT || t === TileType.CHECKER_DARK, `(${x},${y}) not checker`).toBe(true);
                expect(isWalkable(x + 0.5, y + 0.5, PLAYER_COLLISION_RADIUS, 'casino'), `(${x},${y}) blocked`).toBe(true);
                expect(isPointOnDancefloor(x + 0.5, y + 0.5), `(${x},${y}) outside activeZone`).toBe(true);
                expect(getVisualElevationPx('casino', x, y, true), `(${x},${y}) should be flat`).toBe(0);
            }
        }
        expect(count).toBe(40);
        expect(WORLD_OBJECTS.filter((o) => o.type === 'vip_pillar')).toHaveLength(0);
    });

    it('keeps Casino E-W Portal Boulevard (y=11..13) 100% clear of blockers, auto-seats, and roulette mats', () => {
        for (let y = 11; y <= 13; y++) {
            for (let x = 1; x <= 22; x++) {
                expect(isWalkable(x + 0.5, y + 0.5, PLAYER_COLLISION_RADIUS, 'casino'), `(${x},${y}) blocked`).toBe(true);
            }
        }
        const southDice = CASINO_DICE_SEATS[3];
        expect(11.0 - (southDice.coord.y + 0.72)).toBeGreaterThan(0.5);
        for (const [id, tile] of Object.entries(CASINO_ROULETTE_MATS)) {
            expect(tile.y + 1, `roulette mat ${id} encroaches y=11 highway`).toBeLessThanOrEqual(11);
        }
    });

    it('keeps all skewed wall fascia signs inside wall caps and clear of Casino sprites, labels, and holograms', () => {
        const casinoWallH = ZONE_WALL_HEIGHTS.casino;
        for (const sign of WALL_FASCIA_SIGNS.casino) {
            const pos =
                sign.wall === 'north'
                    ? gridToScreen(sign.tileCoord + 0.5, 0.5, 0, 0, 0, 0, 0)
                    : gridToScreen(0.5, sign.tileCoord + 0.5, 0, 0, 0, 0, 0);
            const cx = sign.wall === 'north' ? pos.x - 12 : pos.x + 12;
            const cy = pos.y - sign.signYOffset;
            const halfW = Math.max(74, sign.text.length * 8.4 + 22) / 2;
            const halfH = 11;
            const wallTopAtCenter = pos.y + 10 - casinoWallH;
            expect(cy - halfH, `${sign.text} overflows sky`).toBeGreaterThanOrEqual(wallTopAtCenter + 3);

            const slope = sign.wall === 'north' ? 0.5 : -0.5;
            const checkBoxes: Array<[string, number, number, number, number]> = [
                (() => {
                    const s = gridToScreen(12.0, 1.5, 0, 0, 0, 0, 0);
                    return ['dj-booth', s.x - 65.5, s.x + 65.5, s.y - 4 + 22 - 93, s.y - 4 + 22];
                })(),
                (() => {
                    const s = gridToScreen(12.0, 1.5, 0, 0, 0, 0, 0);
                    const ly = atlasRaw.dj_booth.labelAnchorY ?? -74;
                    return ['dj-label', s.x - 78, s.x + 78, s.y - 4 + ly - 8, s.y - 4 + ly];
                })(),
                ...(['snake', 'breaker', 'coin'] as const).map((id): [string, number, number, number, number] => {
                    const cab = ARCADE_CABINETS[id];
                    const s = gridToScreen(cab.x, cab.y, 0, 0, 0, 0, 0);
                    return [`arcade-${id}-holo`, s.x - 58, s.x + 58, s.y - 120, s.y - 78];
                })
            ];
            for (const [id, x1, x2, y1, y2] of checkBoxes) {
                const ox1 = Math.max(x1, cx - halfW);
                const ox2 = Math.min(x2, cx + halfW);
                if (ox2 <= ox1 + 0.5) continue;
                for (let x = ox1; x <= ox2; x += 2) {
                    const sy1 = cy + slope * (x - cx) - halfH;
                    const sy2 = cy + slope * (x - cx) + halfH;
                    const ov = Math.min(y2, sy2) - Math.max(y1, sy1);
                    expect(ov, `${id} overlaps skewed sign ${sign.text} at x=${x}`).toBeLessThanOrEqual(0);
                }
            }
        }
    });

    it('keeps zero screen-space overlap across all 300 pairs of Museum pedestals (with 60x60 artwork)', () => {
        const f = atlasRaw.museum_pedestal;
        expect(MUSEUM_OBJECTS).toHaveLength(25);
        for (let i = 0; i < MUSEUM_OBJECTS.length; i++) {
            for (let j = i + 1; j < MUSEUM_OBJECTS.length; j++) {
                const a = MUSEUM_OBJECTS[i];
                const b = MUSEUM_OBJECTS[j];
                const sa = gridToScreen(a.x, a.y, 0, 0, 0, 0, 0);
                const sb = gridToScreen(b.x, b.y, 0, 0, 0, 0, 0);
                const ox = Math.max(
                    0,
                    Math.min(sa.x + f.drawW / 2, sb.x + f.drawW / 2) - Math.max(sa.x - f.drawW / 2, sb.x - f.drawW / 2)
                );
                const oy = Math.max(
                    0,
                    Math.min(sa.y + f.groundOffsetY, sb.y + f.groundOffsetY) - Math.max(sa.y - 86, sb.y - 86)
                );
                expect(ox * oy, `${a.id} overlaps ${b.id}`).toBe(0);
            }
        }
    });

    it('keeps DJ Booth and Graffiti Wall free of perimeter depth-sort inversions', () => {
        const world = getZoneCollisionWorld('casino');
        for (const id of ['dj-stage', 'graffiti-billboard']) {
            const obj = WORLD_OBJECTS.find((o) => o.id === id)!;
            const col = world.colliders.find((c) => c.id === id)!;
            if (col.kind !== 'rrect') continue;
            const oDepth = calculateDepth(obj.x, obj.y, 0, obj.depthOffset || 0);
            for (let x = col.minX - 0.3; x <= col.maxX + 0.3; x += 0.25) {
                for (let y = col.minY - 0.3; y <= col.maxY + 0.3; y += 0.25) {
                    if (minColliderSignedDist(world, x, y) < PLAYER_COLLISION_RADIUS) continue;
                    const pDepth = calculateDepth(x, y, 0, 1);
                    if (
                        (y > col.maxY && x >= col.minX && x <= col.maxX) ||
                        (x > col.maxX && y >= col.minY && y <= col.maxY)
                    ) {
                        expect(pDepth, `${id} draws over front player (${x.toFixed(2)},${y.toFixed(2)})`).toBeGreaterThanOrEqual(oDepth);
                    }
                }
            }
        }
    });

    it('prevents lag-spike tunneling at deltaSec=0.1s and never triggers rubberband loops around circles', () => {
        // Aim straight through Craps table with huge 0.48-tile lag step
        const step = 4.8 * 0.1;
        let x = 5.5;
        let y = 10.5;
        for (let i = 0; i < 20; i++) {
            const res = resolveMoveWithSliding(x, y, 0, -step, PLAYER_COLLISION_RADIUS, 'casino');
            expect(res.escaped, 'unexpected escape teleport while walking into table').toBe(false);
            expect(
                minColliderSignedDist(getZoneCollisionWorld('casino'), res.x, res.y),
                'tunneled into collider'
            ).toBeGreaterThanOrEqual(PLAYER_COLLISION_RADIUS - 0.01);
            x = res.x;
            y = res.y;
        }
    });

    it('ensures click-to-walk on all 4 portals crosses the recessed 0.95 trigger plane', () => {
        const tests: Array<{ zone: WorldZone; col: boolean[][]; size: number; tx: number; ty: number; expectTo: WorldZone }> = [
            { zone: 'casino', col: COLLISION_MAP, size: ZONE_SIZES.casino, tx: 0.4, ty: 12.5, expectTo: 'museum' },
            { zone: 'casino', col: COLLISION_MAP, size: ZONE_SIZES.casino, tx: 23.6, ty: 12.5, expectTo: 'forest' },
            { zone: 'forest', col: FOREST_COLLISION_MAP, size: ZONE_SIZES.forest, tx: 0.4, ty: 10.0, expectTo: 'casino' },
            { zone: 'museum', col: MUSEUM_COLLISION_MAP, size: ZONE_SIZES.museum, tx: 21.6, ty: 11.0, expectTo: 'casino' }
        ];
        for (const t of tests) {
            const sp = ZONE_SPAWNS[t.zone];
            const path = findPath(sp.x, sp.y, t.tx, t.ty, t.col, t.size, t.zone);
            expect(path.length).toBeGreaterThan(0);
            const last = path[path.length - 1];
            const portal = getPortalTransition(t.zone, last.x, last.y);
            expect(portal?.toZone, `${t.zone} -> ${t.expectTo} stopped short at (${last.x},${last.y})`).toBe(t.expectTo);
        }
    });

    it('keeps DiceDuelManager local seat coordinates immutable when remote snapshots arrive', () => {
        const mgr = new DiceDuelManager();
        const origCoords = mgr.seats.map((s) => ({ ...s.coord, tx: s.tile.x, ty: s.tile.y }));
        const snap = mgr.getSnapshot();
        snap.seats = snap.seats.map((s) => ({
            ...s,
            coord: { x: 99, y: 99 },
            tile: { x: 99, y: 99 },
            isReady: true
        }));
        mgr.applySnapshot(snap);
        mgr.seats.forEach((s, i) => {
            expect(s.coord).toEqual({ x: origCoords[i].x, y: origCoords[i].y });
            expect(s.tile).toEqual({ x: origCoords[i].tx, y: origCoords[i].ty });
            expect(s.isReady).toBe(true);
        });
        mgr.destroy();
    });

    it('keeps atlas glow/label anchors within sprite bounds', () => {
        for (const [objType, key] of Object.entries(TYPE_TO_ATLAS)) {
            const f = atlasRaw[key];
            expect(f, `missing atlas key ${key} for ${objType}`).toBeTruthy();
            if (f.glowAnchorY !== undefined) {
                expect(Math.abs(f.glowAnchorY), `${key}.glowAnchorY out of bounds`).toBeLessThanOrEqual(f.drawH);
            }
            if (f.labelAnchorY !== undefined) {
                // museum_pedestal mounts a 60x60 floating artwork extending up to y=-86 above ground
                const effectiveTop = key === 'museum_pedestal' ? 86 : f.drawH;
                expect(Math.abs(f.labelAnchorY), `${key}.labelAnchorY out of bounds`).toBeLessThanOrEqual(effectiveTop + 24);
            }
        }
    });

    it('keeps 3-cabinet North-wall Arcade row overlap-free, outside dancefloor, and cleanly interactive', () => {
        const cabs = (['snake', 'breaker', 'coin'] as const).map((id) => ({
            id,
            ...ARCADE_CABINETS[id],
            s: gridToScreen(ARCADE_CABINETS[id].x, ARCADE_CABINETS[id].y, 0, 0, 0, 0, 0),
            app: gridToScreen(ARCADE_CABINETS[id].approach.x, ARCADE_CABINETS[id].approach.y, 0, 0, 0, 0, 0)
        }));
        const spR = gridToScreen(14.5, 1.5, 0, 0, 0, 0, 0);
        const spRBox = { x1: spR.x - 20, x2: spR.x + 20, y1: spR.y + 10 - 78, y2: spR.y + 10 };

        for (const c of cabs) {
            expect(isPointOnDancefloor(c.approach.x, c.approach.y), `${c.id} approach inside dancefloor`).toBe(false);
            expect(findNearestArcadeCabinet(c.approach.x, c.approach.y)).toBe(c.id);
            expect(
                getDistanceToStation(CASINO_STATIONS.arcade, c.approach.x, c.approach.y),
                `${c.id} approach outside [E] prompt radius`
            ).toBeLessThanOrEqual(CASINO_STATIONS.arcade.interactRadius);

            // Compact 42px holo band [-120..-78] clear of club-speaker-r
            const holo = { x1: c.s.x - 58, x2: c.s.x + 58, y1: c.s.y - 120, y2: c.s.y - 78 };
            const ovX = Math.max(0, Math.min(holo.x2, spRBox.x2) - Math.max(holo.x1, spRBox.x1));
            const ovY = Math.max(0, Math.min(holo.y2, spRBox.y2) - Math.max(holo.y1, spRBox.y1));
            expect(ovX * ovY, `${c.id} holo overlaps club-speaker-r`).toBe(0);
        }

        // Pairwise zero overlap on sprites & holograms at max ±2px bob
        for (let i = 0; i < cabs.length; i++) {
            for (let j = i + 1; j < cabs.length; j++) {
                const a = cabs[i];
                const b = cabs[j];
                const aSp = { x1: a.s.x - 24, x2: a.s.x + 24, y1: a.s.y - 70, y2: a.s.y + 12 };
                const bSp = { x1: b.s.x - 24, x2: b.s.x + 24, y1: b.s.y - 70, y2: b.s.y + 12 };
                const spOv =
                    Math.max(0, Math.min(aSp.x2, bSp.x2) - Math.max(aSp.x1, bSp.x1)) *
                    Math.max(0, Math.min(aSp.y2, bSp.y2) - Math.max(aSp.y1, bSp.y1));
                expect(spOv, `${a.id} sprite overlaps ${b.id}`).toBe(0);

                const aH = { x1: a.s.x - 58, x2: a.s.x + 58, y1: a.s.y - 120, y2: a.s.y - 78 };
                const bH = { x1: b.s.x - 58, x2: b.s.x + 58, y1: b.s.y - 120, y2: b.s.y - 78 };
                const hOv =
                    Math.max(0, Math.min(aH.x2, bH.x2) - Math.max(aH.x1, bH.x1)) *
                    Math.max(0, Math.min(aH.y2, bH.y2) - Math.max(aH.y1, bH.y1));
                expect(hOv, `${a.id} holo overlaps ${b.id}`).toBe(0);
            }
        }
    });

    it('enforces Atlas v2 exact 2x Retina packing, even CSS dims, >=4px gutters, and arcade_cabinet_3', () => {
        expect(atlasManifest.version).toBe(2);
        expect(atlasManifest.pixelRatio).toBe(2);
        expect(atlasManifest.width).toBe(1024);
        expect(atlasManifest.height).toBeLessThanOrEqual(1024);
        expect(atlasManifest.pad).toBeGreaterThanOrEqual(4);
        expect(atlasRaw.arcade_cabinet_3).toBeTruthy();

        const entries = Object.entries(atlasRaw);
        expect(entries.length).toBe(51);
        for (const [k, f] of entries) {
            expect(f.w, `${k}.w !== drawW*2`).toBe(f.drawW * 2);
            expect(f.h, `${k}.h !== drawH*2`).toBe(f.drawH * 2);
            expect(f.drawW % 2, `${k}.drawW not even`).toBe(0);
            expect(f.drawH % 2, `${k}.drawH not even`).toBe(0);
        }

        const pad = atlasManifest.pad ?? 4;
        for (let i = 0; i < entries.length; i++) {
            for (let j = i + 1; j < entries.length; j++) {
                const [ka, a] = entries[i];
                const [kb, b] = entries[j];
                const sepX = a.x + a.w + pad <= b.x || b.x + b.w + pad <= a.x;
                const sepY = a.y + a.h + pad <= b.y || b.y + b.h + pad <= a.y;
                expect(sepX || sepY, `atlas gutter violation between ${ka} and ${kb}`).toBe(true);
            }
        }
    });

    it('projects F1 isometric floor points, Wall-Foot AO edges, and caps HiDPI StaticFloorCache <= 4096px', () => {
        expect(isoTilePoint(0, 0, 0, 0)).toEqual({ x: 0, y: -16 });
        expect(isoTilePoint(0, 0, 1, 0)).toEqual({ x: 32, y: 0 });
        expect(isoTilePoint(0, 0, 0, 1)).toEqual({ x: -32, y: 0 });
        expect(isoTilePoint(0, 0, 1, 1)).toEqual({ x: 0, y: 16 });

        const nAo = getWallFootAoQuad('north', 100, 100, 0);
        expect(nAo[0]).toEqual({ x: 100, y: 84 });
        expect(nAo[1]).toEqual({ x: 132, y: 100 });

        const wAo = getWallFootAoQuad('west', 100, 100, 0);
        expect(wAo[0]).toEqual({ x: 68, y: 100 });
        expect(wAo[1]).toEqual({ x: 100, y: 84 });

        for (const zone of ['casino', 'forest', 'museum'] as WorldZone[]) {
            const dims = computeStaticFloorDimensions(zone, 2);
            expect(dims.pixelWidth).toBeLessThanOrEqual(4096);
            expect(dims.pixelHeight).toBeLessThanOrEqual(4096);
        }
    });

    it('keeps CASINO_STATIONS.bar teleport walkable and clear of bar-1 collider', () => {
        const bar = CASINO_STATIONS.bar;
        expect(bar).toBeDefined();
        expect(isWalkable(bar.teleport.x, bar.teleport.y, PLAYER_COLLISION_RADIUS, 'casino')).toBe(true);
        const world = getZoneCollisionWorld('casino');
        expect(minColliderSignedDist(world, bar.teleport.x, bar.teleport.y)).toBeGreaterThanOrEqual(0.5);
        expect(atlasRaw.bar_counter?.glowAnchorY).toBe(-24);
        expect(atlasRaw.bar_counter?.labelAnchorY).toBe(-56);
    });
});
