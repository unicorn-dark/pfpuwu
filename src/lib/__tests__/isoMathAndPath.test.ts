import { describe, expect, it } from 'vitest';
import { getIsoDirection, gridToScreen, screenToGrid } from '$lib/game/isometric/isoMath';
import { findPath } from '$lib/game/isometric/pathfinding';
import {
    COLLISION_MAP,
    FOREST_COLLISION_MAP,
    FOREST_OBJECTS,
    MUSEUM_COLLISION_MAP,
    PLAYER_COLLISION_RADIUS,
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

describe('isoMath, spacious rooms, station registry & pathfinding', () => {
    it('round-trips gridToScreen <-> screenToGrid within 0.01 tiles', () => {
        const samples = [
            { x: 0, y: 0 },
            { x: 12.0, y: 10.5 },
            { x: 7.25, y: 16.75 },
            { x: 19.5, y: 7.5 }
        ];
        for (const s of samples) {
            const pt = gridToScreen(s.x, s.y, 0, 120, -40, 960, 680);
            const back = screenToGrid(pt.x, pt.y, 120, -40, 960, 680);
            expect(Math.abs(back.x - s.x)).toBeLessThan(0.01);
            expect(Math.abs(back.y - s.y)).toBeLessThan(0.01);
        }
    });

    it('computes symmetric 90-degree isometric facing sectors', () => {
        expect(getIsoDirection(1, -0.01)).toBe('SE');
        expect(getIsoDirection(-0.01, 1)).toBe('SW');
        expect(getIsoDirection(-1, 0.01)).toBe('NW');
        expect(getIsoDirection(0.01, -1)).toBe('NE');
    });

    it('uses converged diorama room sizes (24/20/22) and removes all banners and VIP pillars', () => {
        expect(ZONE_SIZES.casino).toBe(24);
        expect(ZONE_SIZES.forest).toBe(20);
        expect(ZONE_SIZES.museum).toBe(22);
        expect(getZoneMapSize('casino')).toBe(24);
        expect(getZoneMapSize('forest')).toBe(20);
        expect(getZoneMapSize('museum')).toBe(22);

        expect(WORLD_OBJECTS.filter((o) => (o.type as string) === 'banner_sign')).toHaveLength(0);
        expect(FOREST_OBJECTS.filter((o) => (o.type as string) === 'banner_sign')).toHaveLength(0);
        expect(WORLD_OBJECTS.filter((o) => o.type === 'vip_pillar')).toHaveLength(0);
    });

    it('keeps every zone spawn and station teleport tile walkable', () => {
        expect(isWalkable(ZONE_SPAWNS.casino.x, ZONE_SPAWNS.casino.y, PLAYER_COLLISION_RADIUS, 'casino')).toBe(true);
        expect(isWalkable(ZONE_SPAWNS.forest.x, ZONE_SPAWNS.forest.y, PLAYER_COLLISION_RADIUS, 'forest')).toBe(true);
        expect(isWalkable(ZONE_SPAWNS.museum.x, ZONE_SPAWNS.museum.y, PLAYER_COLLISION_RADIUS, 'museum')).toBe(true);

        for (const st of Object.values(CASINO_STATIONS)) {
            expect(isWalkable(st.teleport.x, st.teleport.y, PLAYER_COLLISION_RADIUS, 'casino'), `casino:${st.id}`).toBe(true);
        }
        for (const st of Object.values(FOREST_STATIONS)) {
            expect(isWalkable(st.teleport.x, st.teleport.y, PLAYER_COLLISION_RADIUS, 'forest'), `forest:${st.id}`).toBe(true);
        }
    });

    it('places all 25 unique museum pedestals in [1..20] and reachable from spawn', () => {
        expect(MUSEUM_PEDESTAL_LOCATIONS).toHaveLength(25);
        const tileKeys = new Set<string>();
        for (const ped of MUSEUM_PEDESTAL_LOCATIONS) {
            const tx = Math.floor(ped.x);
            const ty = Math.floor(ped.y);
            expect(tx).toBeGreaterThanOrEqual(1);
            expect(tx).toBeLessThanOrEqual(20);
            expect(ty).toBeGreaterThanOrEqual(1);
            expect(ty).toBeLessThanOrEqual(20);
            const key = `${tx},${ty}`;
            expect(tileKeys.has(key), `duplicate pedestal tile ${key}`).toBe(false);
            tileKeys.add(key);

            const path = findPath(
                ZONE_SPAWNS.museum.x,
                ZONE_SPAWNS.museum.y,
                ped.x,
                ped.y,
                MUSEUM_COLLISION_MAP,
                ZONE_SIZES.museum,
                'museum'
            );
            expect(path.length, `pedestal #${ped.spotNumber} unreachable`).toBeGreaterThan(0);
        }
    });

    it('finds valid A* paths from each zone spawn to its portals', () => {
        expect(findPath(ZONE_SPAWNS.casino.x, ZONE_SPAWNS.casino.y, 0.5, 12.5, COLLISION_MAP, ZONE_SIZES.casino, 'casino').length).toBeGreaterThan(0);
        expect(findPath(ZONE_SPAWNS.casino.x, ZONE_SPAWNS.casino.y, 23.5, 12.5, COLLISION_MAP, ZONE_SIZES.casino, 'casino').length).toBeGreaterThan(0);
        expect(findPath(ZONE_SPAWNS.forest.x, ZONE_SPAWNS.forest.y, 0.5, 10.0, FOREST_COLLISION_MAP, ZONE_SIZES.forest, 'forest').length).toBeGreaterThan(0);
        expect(findPath(ZONE_SPAWNS.museum.x, ZONE_SPAWNS.museum.y, 21.5, 11.0, MUSEUM_COLLISION_MAP, ZONE_SIZES.museum, 'museum').length).toBeGreaterThan(0);
    });
});
