// src/lib/game/isometric/stationRegistry.ts
/**
 * Single Source of Truth for compact diorama room sizes, spawns, portals,
 * stations, hit tiles, seats, roulette betting mats, house dealers, and
 * all 25 Museum pedestal locations.
 */

import { gridDistance } from './isoMath';

export type WorldZone = 'casino' | 'forest' | 'museum';

export type StationId =
    | 'dice'
    | 'roulette'
    | 'blackjack'
    | 'slots'
    | 'crash'
    | 'mines'
    | 'dj'
    | 'arcade'
    | 'graffiti'
    | 'campfire'
    | 'picnic'
    | 'fishing'
    | 'fireflies';

export interface TileCoord {
    x: number;
    y: number;
}

export interface GridPoint {
    x: number;
    y: number;
}

export interface StationDef {
    id: StationId;
    zone: WorldZone;
    x: number;
    y: number;
    interactX?: number;
    interactY?: number;
    hitTiles: TileCoord[];
    hitRects?: Array<{ minX: number; maxX: number; minY: number; maxY: number }>;
    interactRadius: number;
    teleport: GridPoint;
    promptLabel: string;
    hoverLabel: string;
    mapLabel: string;
    mapColor: string;
    icon: string;
    /** Optional action key when arriving via click-to-walk */
    pendingTarget: string;
    /** If true, sets activeStation proximity HUD value */
    isProximityStation?: boolean;
}

export interface PortalDef {
    id: string;
    fromZone: WorldZone;
    toZone: WorldZone;
    wallEdge: 'west' | 'east';
    wallMinY: number;
    wallMaxY: number;
    triggerCheck: (px: number, py: number) => boolean;
    arrival: GridPoint;
    hoverLabel: string;
    minimapColor: string;
}

export interface MuseumPedestalLocation {
    spotNumber: number;
    wingName: string;
    x: number;
    y: number;
}

export interface DiceSeatDef {
    seatIndex: number;
    label: string;
    coord: GridPoint;
    tile: TileCoord;
}

export const ZONE_SIZES: Record<WorldZone, number> = {
    casino: 22,
    forest: 20,
    museum: 22
};

export function getZoneMapSize(zone: WorldZone = 'casino'): number {
    return ZONE_SIZES[zone] ?? 22;
}

export const ZONE_SPAWNS: Record<WorldZone, GridPoint> = {
    casino: { x: 11.0, y: 11.0 },
    forest: { x: 10.0, y: 11.5 },
    museum: { x: 11.0, y: 11.0 }
};

export const ZONE_META: Record<WorldZone, { name: string; shortName: string; icon: string; accent: string }> = {
    casino: {
        name: '🎲 Casino Lounge',
        shortName: 'Casino',
        icon: '🎲',
        accent: '#00e5ff'
    },
    forest: {
        name: '🌸 Sakura Park',
        shortName: 'Park',
        icon: '🌸',
        accent: '#ff80ab'
    },
    museum: {
        name: '🏛️ Grand Art Museum',
        shortName: 'Museum',
        icon: '🏛️',
        accent: '#ffd700'
    }
};

export const ZONE_PORTALS: PortalDef[] = [
    {
        id: 'casino-to-museum',
        fromZone: 'casino',
        toZone: 'museum',
        wallEdge: 'west',
        wallMinY: 9,
        wallMaxY: 12,
        triggerCheck: (px, py) => px <= 1.35 && py >= 8.8 && py <= 13.0,
        arrival: { x: 19.4, y: 11.0 },
        hoverLabel: '🏛️ Grand Art Museum',
        minimapColor: '#e0b0ff'
    },
    {
        id: 'casino-to-forest',
        fromZone: 'casino',
        toZone: 'forest',
        wallEdge: 'east',
        wallMinY: 9,
        wallMaxY: 12,
        triggerCheck: (px, py) => px >= 20.65 && py >= 8.8 && py <= 13.0,
        arrival: { x: 2.2, y: 10.0 },
        hoverLabel: '🌸 Sakura Park',
        minimapColor: '#00ff88'
    },
    {
        id: 'forest-to-casino',
        fromZone: 'forest',
        toZone: 'casino',
        wallEdge: 'west',
        wallMinY: 8,
        wallMaxY: 11,
        triggerCheck: (px, py) => px <= 1.35 && py >= 7.8 && py <= 12.0,
        arrival: { x: 19.4, y: 11.0 },
        hoverLabel: '🎲 Casino Lounge',
        minimapColor: '#00e5ff'
    },
    {
        id: 'museum-to-casino',
        fromZone: 'museum',
        toZone: 'casino',
        wallEdge: 'east',
        wallMinY: 9,
        wallMaxY: 12,
        triggerCheck: (px, py) => px >= 20.65 && py >= 8.8 && py <= 13.0,
        arrival: { x: 2.4, y: 11.0 },
        hoverLabel: '🎲 Casino Lounge',
        minimapColor: '#00e5ff'
    }
];

export const CASINO_DICE_SEATS: DiceSeatDef[] = [
    { seatIndex: 0, label: 'Party 1 (NW)', coord: { x: 6.5, y: 8.5 }, tile: { x: 6, y: 8 } },
    { seatIndex: 1, label: 'Party 2 (SE)', coord: { x: 8.5, y: 8.5 }, tile: { x: 8, y: 8 } },
    { seatIndex: 2, label: 'Party 3 (NE)', coord: { x: 7.5, y: 7.5 }, tile: { x: 7, y: 7 } },
    { seatIndex: 3, label: 'Party 4 (SW)', coord: { x: 7.5, y: 9.5 }, tile: { x: 7, y: 9 } }
];

export const CASINO_ROULETTE_MATS: Record<string, TileCoord> = {
    pepe: { x: 12, y: 8 },
    doge: { x: 13, y: 8 },
    moon: { x: 14, y: 8 },
    diamond: { x: 12, y: 9 },
    chad: { x: 13, y: 9 },
    uwu: { x: 14, y: 9 }
};

export const HOUSE_DEALERS = {
    craps: { x: 6.6, y: 7.4 },
    blackjack: { x: 6.6, y: 12.6 }
};

export const CASINO_STATIONS: Record<
    'dj' | 'dice' | 'crash' | 'roulette' | 'blackjack' | 'slots' | 'arcade' | 'graffiti' | 'mines',
    StationDef
> = {
    dj: {
        id: 'dj',
        zone: 'casino',
        x: 11.0,
        y: 2.5,
        hitTiles: [
            { x: 10, y: 2 },
            { x: 11, y: 2 }
        ],
        interactRadius: 3.1,
        teleport: { x: 11.0, y: 4.5 },
        promptLabel: '🪩 Open DJ Turntable',
        hoverLabel: '🪩 Club Neon DJ Booth',
        mapLabel: 'DJ Stage',
        mapColor: '#00ffff',
        icon: '🪩',
        pendingTarget: 'dj',
        isProximityStation: false
    },
    dice: {
        id: 'dice',
        zone: 'casino',
        x: 7.5,
        y: 8.5,
        hitTiles: [{ x: 7, y: 8 }],
        interactRadius: 2.35,
        teleport: { x: 8.5, y: 9.5 },
        promptLabel: 'Sit at 🎲 Craps Duel',
        hoverLabel: '🎲 Craps Table',
        mapLabel: 'Craps',
        mapColor: '#00ff88',
        icon: '🎲',
        pendingTarget: 'dice',
        isProximityStation: true
    },
    crash: {
        id: 'crash',
        zone: 'casino',
        x: 10.5,
        y: 7.5,
        hitTiles: [{ x: 10, y: 7 }],
        interactRadius: 2.2,
        teleport: { x: 10.5, y: 8.8 },
        promptLabel: 'Sit at 🚀 Rocket Crash',
        hoverLabel: '🚀 Rocket Crash',
        mapLabel: 'Crash',
        mapColor: '#ff5252',
        icon: '🚀',
        pendingTarget: 'crash',
        isProximityStation: true
    },
    roulette: {
        id: 'roulette',
        zone: 'casino',
        x: 13.5,
        y: 7.5,
        interactX: 13.5,
        interactY: 8.5,
        hitTiles: [{ x: 13, y: 7 }],
        interactRadius: 2.5,
        teleport: { x: 13.5, y: 9.5 },
        promptLabel: 'Sit at 🎡 Meme Roulette',
        hoverLabel: '🎡 Meme Roulette',
        mapLabel: 'Roulette',
        mapColor: '#ffd700',
        icon: '🎡',
        pendingTarget: 'roulette',
        isProximityStation: true
    },
    blackjack: {
        id: 'blackjack',
        zone: 'casino',
        x: 7.5,
        y: 13.5,
        hitTiles: [{ x: 7, y: 13 }],
        interactRadius: 2.35,
        teleport: { x: 8.5, y: 13.5 },
        promptLabel: 'Sit at 🃏 Blackjack 21',
        hoverLabel: '🃏 Blackjack 21',
        mapLabel: 'Blackjack',
        mapColor: '#60a5fa',
        icon: '🃏',
        pendingTarget: 'blackjack',
        isProximityStation: true
    },
    slots: {
        id: 'slots',
        zone: 'casino',
        x: 14.0,
        y: 13.5,
        hitTiles: [
            { x: 13, y: 13 },
            { x: 14, y: 13 }
        ],
        interactRadius: 2.35,
        teleport: { x: 13.5, y: 14.8 },
        promptLabel: 'Sit at 🎰 Golden Slots',
        hoverLabel: '🎰 Golden Slots',
        mapLabel: 'Slots',
        mapColor: '#facc15',
        icon: '🎰',
        pendingTarget: 'slots',
        isProximityStation: true
    },
    arcade: {
        id: 'arcade',
        zone: 'casino',
        x: 18.5,
        y: 7.5,
        hitTiles: [
            { x: 17, y: 7 },
            { x: 18, y: 7 },
            { x: 19, y: 7 }
        ],
        interactRadius: 3.1,
        teleport: { x: 18.5, y: 9.0 },
        promptLabel: '🕹️ Open Retro Arcade',
        hoverLabel: '🕹️ Retro Arcade',
        mapLabel: 'Arcade',
        mapColor: '#22d3ee',
        icon: '🕹️',
        pendingTarget: 'arcade',
        isProximityStation: false
    },
    graffiti: {
        id: 'graffiti',
        zone: 'casino',
        x: 18.0,
        y: 12.5,
        hitTiles: [
            { x: 17, y: 12 },
            { x: 18, y: 12 }
        ],
        interactRadius: 3.0,
        teleport: { x: 18.0, y: 11.2 },
        promptLabel: '🎨 Paint Graffiti Wall',
        hoverLabel: '🎨 Graffiti Wall',
        mapLabel: 'Graffiti',
        mapColor: '#ff00aa',
        icon: '🎨',
        pendingTarget: 'graffiti',
        isProximityStation: false
    },
    mines: {
        id: 'mines',
        zone: 'casino',
        x: 18.5,
        y: 14.5,
        hitTiles: [{ x: 18, y: 14 }],
        interactRadius: 2.35,
        teleport: { x: 17.2, y: 14.5 },
        promptLabel: 'Sit at 💣 Cyber Mines',
        hoverLabel: '💣 Cyber Mines',
        mapLabel: 'Mines',
        mapColor: '#00ff88',
        icon: '💣',
        pendingTarget: 'mines',
        isProximityStation: true
    }
};

export const FOREST_STATIONS: Record<'campfire' | 'picnic' | 'fishing' | 'fireflies', StationDef> = {
    campfire: {
        id: 'campfire',
        zone: 'forest',
        x: 10.0,
        y: 10.0,
        hitTiles: [{ x: 10, y: 10 }],
        hitRects: [{ minX: 8, maxX: 11, minY: 8, maxY: 11 }],
        interactRadius: 3.1,
        teleport: { x: 10.0, y: 11.5 },
        promptLabel: '🔥 Enter Bonfire Hot Takes',
        hoverLabel: '🔥 Bonfire Hot-Take Arena',
        mapLabel: 'Bonfire',
        mapColor: '#ff9100',
        icon: '🔥',
        pendingTarget: 'park_debates',
        isProximityStation: true
    },
    picnic: {
        id: 'picnic',
        zone: 'forest',
        x: 6.5,
        y: 5.5,
        hitTiles: [
            { x: 6, y: 5 },
            { x: 14, y: 5 }
        ],
        hitRects: [
            { minX: 5, maxX: 7, minY: 4, maxY: 6 },
            { minX: 13, maxX: 15, minY: 4, maxY: 6 }
        ],
        interactRadius: 2.8,
        teleport: { x: 6.5, y: 7.0 },
        promptLabel: '⚔️ Enter Sakura Duel Dojo',
        hoverLabel: '⚔️ Sakura Duel Dojo',
        mapLabel: 'Dojo',
        mapColor: '#ff66b2',
        icon: '⚔️',
        pendingTarget: 'park_dojo',
        isProximityStation: true
    },
    fishing: {
        id: 'fishing',
        zone: 'forest',
        x: 6.5,
        y: 14.5,
        hitTiles: [{ x: 6, y: 14 }],
        hitRects: [{ minX: 5, maxX: 7, minY: 13, maxY: 16 }],
        interactRadius: 3.0,
        teleport: { x: 6.5, y: 13.5 },
        promptLabel: '🏁 Bet Midnight Koi Derby',
        hoverLabel: '🏁 Midnight Koi Derby',
        mapLabel: 'Koi Derby',
        mapColor: '#00e5ff',
        icon: '🏁',
        pendingTarget: 'park_derby',
        isProximityStation: true
    },
    fireflies: {
        id: 'fireflies',
        zone: 'forest',
        x: 14.5,
        y: 14.5,
        hitTiles: [{ x: 14, y: 14 }],
        hitRects: [{ minX: 13, maxX: 15, minY: 13, maxY: 15 }],
        interactRadius: 3.0,
        teleport: { x: 14.5, y: 13.2 },
        promptLabel: '🏮 Open Sky Wish Shrine',
        hoverLabel: '🏮 Sky Wish Shrine',
        mapLabel: 'Shrine',
        mapColor: '#ffe082',
        icon: '🏮',
        pendingTarget: 'park_wishes',
        isProximityStation: true
    }
};

export const FOREST_DOJO_ALT_CENTER: GridPoint = { x: 14.5, y: 5.5 };

export const WILD_FIREFLY_ANCHORS: Array<{ id: number; anchorX: number; anchorY: number; speed: number; color: string; phase: number }> = [
    { id: 1, anchorX: 13.4, anchorY: 13.6, phase: 0.2, speed: 1.3, color: '#ccff66' },
    { id: 2, anchorX: 15.6, anchorY: 13.6, phase: 1.8, speed: 1.5, color: '#ffd700' },
    { id: 3, anchorX: 13.5, anchorY: 15.5, phase: 3.4, speed: 1.4, color: '#00ffcc' },
    { id: 4, anchorX: 15.5, anchorY: 15.5, phase: 4.9, speed: 1.6, color: '#ccff66' }
];

export const MUSEUM_PEDESTAL_LOCATIONS: MuseumPedestalLocation[] = [
    // Wing 1: NW Renaissance Hall (Spots #1 - #5)
    { spotNumber: 1, wingName: 'NW Renaissance Hall', x: 3.5, y: 3.5 },
    { spotNumber: 2, wingName: 'NW Renaissance Hall', x: 6.5, y: 3.5 },
    { spotNumber: 3, wingName: 'NW Renaissance Hall', x: 3.5, y: 6.5 },
    { spotNumber: 4, wingName: 'NW Renaissance Hall', x: 6.5, y: 6.5 },
    { spotNumber: 5, wingName: 'NW Renaissance Hall', x: 8.5, y: 6.5 },

    // Wing 2: NE Voxel Pavilion (Spots #6 - #10)
    { spotNumber: 6, wingName: 'NE Voxel Pavilion', x: 13.5, y: 3.5 },
    { spotNumber: 7, wingName: 'NE Voxel Pavilion', x: 15.5, y: 3.5 },
    { spotNumber: 8, wingName: 'NE Voxel Pavilion', x: 18.5, y: 3.5 },
    { spotNumber: 9, wingName: 'NE Voxel Pavilion', x: 15.5, y: 6.5 },
    { spotNumber: 10, wingName: 'NE Voxel Pavilion', x: 18.5, y: 6.5 },

    // Wing 3: Central Grand Rotunda (Spots #11 - #15)
    { spotNumber: 11, wingName: 'Central Grand Rotunda', x: 10.5, y: 8.5 },
    { spotNumber: 12, wingName: 'Central Grand Rotunda', x: 8.5, y: 9.5 },
    { spotNumber: 13, wingName: 'Central Grand Rotunda', x: 13.5, y: 9.5 },
    { spotNumber: 14, wingName: 'Central Grand Rotunda', x: 8.5, y: 12.5 },
    { spotNumber: 15, wingName: 'Central Grand Rotunda', x: 13.5, y: 12.5 },

    // Wing 4: SW Contemporary Wing (Spots #16 - #20)
    { spotNumber: 16, wingName: 'SW Contemporary Wing', x: 3.5, y: 15.5 },
    { spotNumber: 17, wingName: 'SW Contemporary Wing', x: 6.5, y: 15.5 },
    { spotNumber: 18, wingName: 'SW Contemporary Wing', x: 3.5, y: 18.5 },
    { spotNumber: 19, wingName: 'SW Contemporary Wing', x: 6.5, y: 18.5 },
    { spotNumber: 20, wingName: 'SW Contemporary Wing', x: 8.5, y: 18.5 },

    // Wing 5: SE Digital & Holo Wing (Spots #21 - #25)
    { spotNumber: 21, wingName: 'SE Digital & Holo Wing', x: 15.5, y: 15.5 },
    { spotNumber: 22, wingName: 'SE Digital & Holo Wing', x: 18.5, y: 15.5 },
    { spotNumber: 23, wingName: 'SE Digital & Holo Wing', x: 13.5, y: 18.5 },
    { spotNumber: 24, wingName: 'SE Digital & Holo Wing', x: 15.5, y: 18.5 },
    { spotNumber: 25, wingName: 'SE Digital & Holo Wing', x: 18.5, y: 18.5 }
];

export const ALL_STATIONS: StationDef[] = [
    ...Object.values(CASINO_STATIONS),
    ...Object.values(FOREST_STATIONS)
];

export function getStationsForZone(zone: WorldZone): StationDef[] {
    if (zone === 'casino') return Object.values(CASINO_STATIONS);
    if (zone === 'forest') return Object.values(FOREST_STATIONS);
    return [];
}

export function getStationInteractionCoord(st: StationDef): GridPoint {
    return {
        x: st.interactX ?? st.x,
        y: st.interactY ?? st.y
    };
}

export function getDistanceToStation(st: StationDef, px: number, py: number): number {
    const ic = getStationInteractionCoord(st);
    const primary = gridDistance(px, py, ic.x, ic.y);
    if (st.id === 'picnic') {
        return Math.min(primary, gridDistance(px, py, FOREST_DOJO_ALT_CENTER.x, FOREST_DOJO_ALT_CENTER.y));
    }
    return primary;
}

export function findStationAtTile(zone: WorldZone, gx: number, gy: number): StationDef | null {
    const list = getStationsForZone(zone);
    for (const st of list) {
        if (st.hitTiles.some((t) => t.x === gx && t.y === gy)) {
            return st;
        }
        if (st.hitRects?.some((r) => gx >= r.minX && gx <= r.maxX && gy >= r.minY && gy <= r.maxY)) {
            return st;
        }
    }
    return null;
}

export function findNearestStation(
    zone: WorldZone,
    px: number,
    py: number,
    proximityOnly = false
): StationDef | null {
    const list = getStationsForZone(zone);
    let best: StationDef | null = null;
    let bestDist = Infinity;
    for (const st of list) {
        if (proximityOnly && !st.isProximityStation) continue;
        const d = getDistanceToStation(st, px, py);
        if (d <= st.interactRadius && d < bestDist) {
            bestDist = d;
            best = st;
        }
    }
    return best;
}

export function getNearestMuseumPedestal(px: number, py: number, maxDist = 2.8): MuseumPedestalLocation | null {
    let best: MuseumPedestalLocation | null = null;
    let bestDist = Infinity;
    for (const ped of MUSEUM_PEDESTAL_LOCATIONS) {
        const d = gridDistance(px, py, ped.x, ped.y);
        if (d <= maxDist && d < bestDist) {
            bestDist = d;
            best = ped;
        }
    }
    return best;
}

export function getPortalTransition(zone: WorldZone, px: number, py: number): PortalDef | null {
    for (const portal of ZONE_PORTALS) {
        if (portal.fromZone === zone && portal.triggerCheck(px, py)) {
            return portal;
        }
    }
    return null;
}

export function isPortalWallGap(zone: WorldZone, x: number, y: number): PortalDef | null {
    const maxIdx = getZoneMapSize(zone) - 1;
    for (const portal of ZONE_PORTALS) {
        if (portal.fromZone !== zone) continue;
        const matchEdge = portal.wallEdge === 'west' ? x === 0 : x === maxIdx;
        if (matchEdge && y >= portal.wallMinY && y <= portal.wallMaxY) {
            return portal;
        }
    }
    return null;
}

export interface MapPin {
    id: string;
    label: string;
    icon: string;
    x: number;
    y: number;
    teleportX: number;
    teleportY: number;
    color: string;
    zone: WorldZone;
}

export function getStationMapPins(zone: WorldZone): MapPin[] {
    if (zone === 'museum') {
        return [
            {
                id: 'museum-rotunda',
                label: 'Grand Rotunda',
                icon: '🏛️',
                x: 11.0,
                y: 11.0,
                teleportX: 11.0,
                teleportY: 11.0,
                color: '#ffd700',
                zone: 'museum'
            },
            {
                id: 'museum-nw',
                label: 'NW Renaissance (#1–5)',
                icon: '🖼️',
                x: 5.5,
                y: 5.0,
                teleportX: 5.0,
                teleportY: 5.0,
                color: '#e0b0ff',
                zone: 'museum'
            },
            {
                id: 'museum-ne',
                label: 'NE Voxel (#6–10)',
                icon: '🧱',
                x: 16.0,
                y: 5.0,
                teleportX: 16.0,
                teleportY: 5.0,
                color: '#80d8ff',
                zone: 'museum'
            },
            {
                id: 'museum-sw',
                label: 'SW Modern (#16–20)',
                icon: '🎨',
                x: 5.5,
                y: 17.0,
                teleportX: 5.0,
                teleportY: 17.0,
                color: '#ff80ab',
                zone: 'museum'
            },
            {
                id: 'museum-se',
                label: 'SE Holo (#21–25)',
                icon: '✨',
                x: 16.0,
                y: 17.0,
                teleportX: 16.0,
                teleportY: 17.0,
                color: '#69f0ae',
                zone: 'museum'
            }
        ];
    }

    return getStationsForZone(zone).map((st) => ({
        id: st.id,
        label: st.mapLabel,
        icon: st.icon,
        x: st.x,
        y: st.y,
        teleportX: st.teleport.x,
        teleportY: st.teleport.y,
        color: st.mapColor,
        zone: st.zone
    }));
}

export function getHoverLabelForTile(
    zone: WorldZone,
    hx: number,
    hy: number,
    options?: {
        museumSpots?: Record<number, { title: string; artistUsername: string } | undefined>;
        rouletteSectors?: Array<{ tile: TileCoord; icon: string; name: string; multiplier: number }>;
    }
): string {
    const portal = ZONE_PORTALS.find((p) => {
        if (p.fromZone !== zone) return false;
        const size = getZoneMapSize(zone);
        const nearEdge = p.wallEdge === 'west' ? hx <= 1 : hx >= size - 2;
        return nearEdge && hy >= p.wallMinY && hy <= p.wallMaxY;
    });
    if (portal) return portal.hoverLabel;

    if (zone === 'casino') {
        const seat = CASINO_DICE_SEATS.find((s) => s.tile.x === hx && s.tile.y === hy);
        if (seat) return `🎲 Seat P${seat.seatIndex + 1}`;
        const mat = options?.rouletteSectors?.find((s) => s.tile.x === hx && s.tile.y === hy);
        if (mat) return `${mat.icon} ${mat.name} (${mat.multiplier}x)`;
        const st = findStationAtTile('casino', hx, hy);
        return st ? st.hoverLabel : '';
    }

    if (zone === 'museum') {
        const ped = getNearestMuseumPedestal(hx + 0.5, hy + 0.5, 1.25);
        if (ped) {
            const art = options?.museumSpots?.[ped.spotNumber];
            return art
                ? `🏛️ Spot #${ped.spotNumber}: "${art.title}" (@${art.artistUsername})`
                : `✨ Spot #${ped.spotNumber} — Open Pedestal (Click to Exhibit)`;
        }
        return '';
    }

    const st = findStationAtTile('forest', hx, hy);
    return st ? st.hoverLabel : '';
}
