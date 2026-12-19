import { describe, expect, it } from 'vitest';
import { gridToScreen, screenToGrid } from '$lib/game/isometric/isoMath';
import { findPath } from '$lib/game/isometric/pathfinding';
import {
    COLLISION_MAP,
    FOREST_COLLISION_MAP,
    FOREST_OBJECTS,
    MUSEUM_COLLISION_MAP,
    WORLD_OBJECTS,
    isWalkable
} from '$lib/game/isometric/worldMap';
import {
    CASINO_STATIONS,
    FOREST_STATIONS,
    MUSEUM_PEDESTAL_LOCATIONS,
    ZONE_SIZES,
    ZONE_SPAWNS,
    getZoneMapSize
} from '$lib/game/isometric/stationRegistry';

describe('isoMath, compact rooms, station registry & pathfinding', () => {
    it('round-trips gridToScreen <-> screenToGrid within 0.01 tiles', () => {
        const samples = [
            { x: 0, y: 0 },
            { x: 11.0, y: 11.0 },
            { x: 7.25, y: 16.75 },
            { x: 18.5, y: 7.5 }
        ];
        for (const s of samples) {
            const pt = gridToScreen(s.x, s.y, 0, 120, -40, 960, 680);
            const back = screenToGrid(pt.x, pt.y, 120, -40, 960, 680);
            expect(Math.abs(back.x - s.x)).toBeLessThan(0.01);
            expect(Math.abs(back.y - s.y)).toBeLessThan(0.01);
        }
    });

    it('uses compact diorama room sizes and removes all banner_sign objects', () => {
        expect(ZONE_SIZES.casino).toBe(22);
        expect(ZONE_SIZES.forest).toBe(20);
        expect(ZONE_SIZES.museum).toBe(22);
        expect(getZoneMapSize('casino')).toBe(22);
        expect(getZoneMapSize('forest')).toBe(20);
        expect(getZoneMapSize('museum')).toBe(22);

        const casinoBanners = WORLD_OBJECTS.filter((o) => (o.type as string) === 'banner_sign');
        const forestBanners = FOREST_OBJECTS.filter((o) => (o.type as string) === 'banner_sign');
        expect(casinoBanners).toHaveLength(0);
        expect(forestBanners).toHaveLength(0);
    });

    it('keeps every zone spawn and station teleport tile walkable', () => {
        expect(isWalkable(ZONE_SPAWNS.casino.x, ZONE_SPAWNS.casino.y, 0.2, 'casino')).toBe(true);
        expect(isWalkable(ZONE_SPAWNS.forest.x, ZONE_SPAWNS.forest.y, 0.2, 'forest')).toBe(true);
        expect(isWalkable(ZONE_SPAWNS.museum.x, ZONE_SPAWNS.museum.y, 0.2, 'museum')).toBe(true);

        for (const st of Object.values(CASINO_STATIONS)) {
            expect(isWalkable(st.teleport.x, st.teleport.y, 0.2, 'casino'), `casino:${st.id}`).toBe(true);
        }
        for (const st of Object.values(FOREST_STATIONS)) {
            expect(isWalkable(st.teleport.x, st.teleport.y, 0.2, 'forest'), `forest:${st.id}`).toBe(true);
        }
    });

    it('places all 25 unique museum pedestals in [2..19] and reachable from spawn (11,11)', () => {
        expect(MUSEUM_PEDESTAL_LOCATIONS).toHaveLength(25);
        const tileKeys = new Set<string>();
        for (const ped of MUSEUM_PEDESTAL_LOCATIONS) {
            const tx = Math.floor(ped.x);
            const ty = Math.floor(ped.y);
            expect(tx).toBeGreaterThanOrEqual(2);
            expect(tx).toBeLessThanOrEqual(19);
            expect(ty).toBeGreaterThanOrEqual(2);
            expect(ty).toBeLessThanOrEqual(19);
            const key = `${tx},${ty}`;
            expect(tileKeys.has(key), `duplicate pedestal tile ${key}`).toBe(false);
            tileKeys.add(key);

            const path = findPath(11, 11, ped.x, ped.y, MUSEUM_COLLISION_MAP, 22);
            expect(path.length, `pedestal #${ped.spotNumber} unreachable`).toBeGreaterThan(0);
        }
    });

    it('finds valid A* paths from each zone spawn to its portals', () => {
        // Casino -> West Museum portal & East Forest portal
        expect(findPath(11, 11, 0.5, 10.5, COLLISION_MAP, 22).length).toBeGreaterThan(0);
        expect(findPath(11, 11, 21.5, 10.5, COLLISION_MAP, 22).length).toBeGreaterThan(0);
        // Forest -> West Casino portal
        expect(findPath(10, 11.5, 0.5, 9.5, FOREST_COLLISION_MAP, 20).length).toBeGreaterThan(0);
        // Museum -> East Casino portal
        expect(findPath(11, 11, 21.5, 10.5, MUSEUM_COLLISION_MAP, 22).length).toBeGreaterThan(0);
    });
});
