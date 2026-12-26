// src/lib/game/isometric/stationRegistry.ts
/**
 * Single Source of Truth for spacious isometric diorama room sizes, spawns,
 * portals, Club Neon bounds, wall fascia signage, baked floor light pools,
 * stations, seats, roulette betting mats, house dealers, Forest pond/fireflies,
 * and all 25 Museum pedestal locations (Cloister + Open-East Rotunda).
 */

import { clamp, gridDistance } from './isoMath';

export type WorldZone = 'casino' | 'forest' | 'museum';

export type StationId =
    | 'dice'
    | 'roulette'
    | 'blackjack'
    | 'slots'
    | 'crash'
    | 'mines'
    | 'dj'
    | 'bar'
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
    interactPoints?: GridPoint[];
    hitTiles: TileCoord[];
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
    /** Trigger plane along X (recessed inside doorway so wall-huggers never trigger) */
    triggerX: number;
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

export interface WallFasciaSignDef {
    wall: 'north' | 'west';
    tileCoord: number;
    text: string;
    accent: string;
    bg: string;
    /** Vertical offset UP from pos.sy (wall base center) */
    signYOffset: number;
}

export interface FloorLightPoolDef {
    x: number;
    y: number;
    rx: number;
    ry: number;
    color: string;
}

export const LAYOUT_VERSION = 2;

export const ZONE_SIZES: Record<WorldZone, number> = {
    casino: 24,
    forest: 20,
    museum: 22
};

export const ZONE_WALL_HEIGHTS: Record<WorldZone, number> = {
    casino: 112,
    forest: 28,
    museum: 58
};

export function getZoneMapSize(zone: WorldZone = 'casino'): number {
    return ZONE_SIZES[zone] ?? 24;
}

export const ZONE_SPAWNS: Record<WorldZone, GridPoint> = {
    casino: { x: 12.0, y: 10.5 },
    forest: { x: 10.0, y: 11.5 },
    museum: { x: 11.0, y: 11.0 }
};

export const CLUB_NEON_BOUNDS = {
    dais: { minX: 9, maxX: 14, minY: 1, maxY: 2 },
    dancefloor: { minX: 8, maxX: 15, minY: 3, maxY: 7 },
    spotlight: { minX: 10, maxX: 13, minY: 4, maxY: 6 },
    apron: { minX: 7, maxX: 16, minY: 3, maxY: 8 },
    activeZone: { minX: 7.0, maxX: 17.0, minY: 2.8, maxY: 8.5 },
    djCenter: { x: 12.0, y: 1.5 }
} as const;

export const ARCADE_CABINETS = {
    snake: { x: 17.1, y: 1.5, approach: { x: 17.1, y: 3.1 } },
    breaker: { x: 19.8, y: 1.5, approach: { x: 19.8, y: 3.1 } },
    coin: { x: 22.5, y: 1.5, approach: { x: 22.5, y: 3.1 } }
} as const;

export function findNearestArcadeCabinet(px: number, py: number): 'snake' | 'breaker' | 'coin' {
    const entries: Array<['snake' | 'breaker' | 'coin', { x: number; y: number }]> = [
        ['snake', ARCADE_CABINETS.snake],
        ['breaker', ARCADE_CABINETS.breaker],
        ['coin', ARCADE_CABINETS.coin]
    ];
    let best: 'snake' | 'breaker' | 'coin' = 'snake';
    let bestDist = Infinity;
    for (const [id, pt] of entries) {
        const d = gridDistance(px, py, pt.x, pt.y);
        if (d < bestDist) {
            bestDist = d;
            best = id;
        }
    }
    return best;
}

/**
 * Shared visual-only elevation (in CSS px, negative = raised up) used identically by
 * terrainBaker, drawRichIsometricTile, drawWorldObject, renderPlayerAvatar, and picking.
 */
export function getVisualElevationPx(
    zone: WorldZone,
    gx: number,
    gy: number,
    isTile = false
): number {
    if (zone !== 'casino') return 0;
    const d = CLUB_NEON_BOUNDS.dais;
    if (isTile) {
        return gx >= d.minX && gx <= d.maxX && gy >= d.minY && gy <= d.maxY ? -4 : 0;
    }
    const minX = d.minX;
    const maxX = d.maxX + 1; // 15.0
    const maxY = d.maxY + 1; // 3.0
    if (gx >= minX + 0.05 && gx <= maxX - 0.05 && gy >= d.minY && gy <= maxY - 0.15) {
        return -4;
    }
    const tY = clamp((maxY + 0.05 - gy) / 0.2, 0, 1);
    const tW = clamp((gx - (minX - 0.15)) / 0.2, 0, 1);
    const tE = clamp((maxX + 0.15 - gx) / 0.2, 0, 1);
    return -4 * Math.min(tY, tW, tE);
}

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

export const PORTAL_TRIGGER_RECESS = 0.95;

export const ZONE_PORTALS: PortalDef[] = [
    {
        id: 'casino-to-museum',
        fromZone: 'casino',
        toZone: 'museum',
        wallEdge: 'west',
        wallMinY: 11,
        wallMaxY: 13,
        triggerX: PORTAL_TRIGGER_RECESS,
        triggerCheck: (px, py) => px <= PORTAL_TRIGGER_RECESS && py >= 11 && py <= 14,
        arrival: { x: 19.8, y: 11.0 },
        hoverLabel: '🏛️ Grand Art Museum',
        minimapColor: '#e0b0ff'
    },
    {
        id: 'casino-to-forest',
        fromZone: 'casino',
        toZone: 'forest',
        wallEdge: 'east',
        wallMinY: 11,
        wallMaxY: 13,
        triggerX: ZONE_SIZES.casino - PORTAL_TRIGGER_RECESS,
        triggerCheck: (px, py) => px >= ZONE_SIZES.casino - PORTAL_TRIGGER_RECESS && py >= 11 && py <= 14,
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
        triggerX: PORTAL_TRIGGER_RECESS,
        triggerCheck: (px, py) => px <= PORTAL_TRIGGER_RECESS && py >= 8 && py <= 12,
        arrival: { x: 21.8, y: 12.5 },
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
        triggerX: ZONE_SIZES.museum - PORTAL_TRIGGER_RECESS,
        triggerCheck: (px, py) => px >= ZONE_SIZES.museum - PORTAL_TRIGGER_RECESS && py >= 9 && py <= 13,
        arrival: { x: 2.2, y: 12.5 },
        hoverLabel: '🎲 Casino Lounge',
        minimapColor: '#00e5ff'
    }
];

export function getPortalsForZone(zone: WorldZone): PortalDef[] {
    return ZONE_PORTALS.filter((p) => p.fromZone === zone);
}

export const CASINO_DICE_SEATS: DiceSeatDef[] = [
    { seatIndex: 0, label: 'Party 1 (NW)', coord: { x: 4.5, y: 8.5 }, tile: { x: 4, y: 8 } },
    { seatIndex: 1, label: 'Party 2 (SE)', coord: { x: 6.5, y: 8.5 }, tile: { x: 6, y: 8 } },
    { seatIndex: 2, label: 'Party 3 (NE)', coord: { x: 5.5, y: 7.5 }, tile: { x: 5, y: 7 } },
    { seatIndex: 3, label: 'Party 4 (SW)', coord: { x: 5.5, y: 9.5 }, tile: { x: 5, y: 9 } }
];

export const CASINO_ROULETTE_MATS: Record<string, TileCoord> = {
    pepe: { x: 17, y: 9 },
    doge: { x: 18, y: 9 },
    moon: { x: 19, y: 9 },
    diamond: { x: 17, y: 10 },
    chad: { x: 18, y: 10 },
    uwu: { x: 19, y: 10 }
};

export const HOUSE_DEALERS = {
    craps: { x: 4.6, y: 7.4 },
    blackjack: { x: 8.1, y: 15.6 }
};

export const CASINO_STATIONS: Record<
    'dj' | 'bar' | 'dice' | 'crash' | 'roulette' | 'blackjack' | 'slots' | 'arcade' | 'graffiti' | 'mines',
    StationDef
> = {
    dj: {
        id: 'dj',
        zone: 'casino',
        x: 12.0,
        y: 1.5,
        hitTiles: [
            { x: 11, y: 1 },
            { x: 12, y: 1 }
        ],
        interactRadius: 3.4,
        teleport: { x: 12.0, y: 4.5 },
        promptLabel: '🪩 Open DJ Turntable',
        hoverLabel: '🪩 Club Neon DJ Booth',
        mapLabel: 'DJ Stage',
        mapColor: '#00ffff',
        icon: '🪩',
        pendingTarget: 'dj',
        isProximityStation: false
    },
    bar: {
        id: 'bar',
        zone: 'casino',
        x: 4.5,
        y: 1.5,
        hitTiles: [
            { x: 4, y: 1 },
            { x: 5, y: 1 }
        ],
        interactRadius: 2.9,
        teleport: { x: 4.5, y: 2.95 },
        promptLabel: '🍸 Open Neon Bar & Stash',
        hoverLabel: '🍸 Neon Bar & Stash [E]',
        mapLabel: 'Neon Bar',
        mapColor: '#ff2a85',
        icon: '🍸',
        pendingTarget: 'bar',
        isProximityStation: false
    },
    dice: {
        id: 'dice',
        zone: 'casino',
        x: 5.5,
        y: 8.5,
        hitTiles: [{ x: 5, y: 8 }],
        interactRadius: 3.0,
        teleport: { x: 6.5, y: 10.2 },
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
        x: 5.5,
        y: 16.0,
        hitTiles: [{ x: 5, y: 16 }],
        interactRadius: 2.8,
        teleport: { x: 5.5, y: 17.6 },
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
        x: 18.5,
        y: 8.5,
        interactX: 18.5,
        interactY: 9.2,
        hitTiles: [{ x: 18, y: 8 }],
        interactRadius: 3.2,
        teleport: { x: 16.5, y: 9.5 },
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
        x: 9.0,
        y: 16.5,
        hitTiles: [{ x: 9, y: 16 }],
        interactRadius: 2.8,
        teleport: { x: 9.0, y: 18.1 },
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
        x: 16.0,
        y: 16.5,
        hitTiles: [
            { x: 15, y: 16 },
            { x: 16, y: 16 }
        ],
        interactRadius: 3.0,
        teleport: { x: 16.0, y: 18.1 },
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
        x: 19.8,
        y: 1.5,
        interactPoints: [
            ARCADE_CABINETS.snake,
            ARCADE_CABINETS.breaker,
            ARCADE_CABINETS.coin
        ],
        hitTiles: [
            { x: 17, y: 1 },
            { x: 19, y: 1 },
            { x: 20, y: 1 },
            { x: 22, y: 1 }
        ],
        interactRadius: 2.6,
        teleport: { x: 19.8, y: 3.1 },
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
        x: 1.5,
        y: 18.5,
        hitTiles: [
            { x: 1, y: 18 },
            { x: 1, y: 19 }
        ],
        interactRadius: 3.0,
        teleport: { x: 3.1, y: 18.5 },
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
        x: 20.5,
        y: 16.5,
        hitTiles: [{ x: 20, y: 16 }],
        interactRadius: 2.8,
        teleport: { x: 20.5, y: 18.1 },
        promptLabel: 'Sit at 💣 Cyber Mines',
        hoverLabel: '💣 Cyber Mines',
        mapLabel: 'Mines',
        mapColor: '#00ff88',
        icon: '💣',
        pendingTarget: 'mines',
        isProximityStation: true
    }
};

export const FOREST_POND_BOUNDS = {
    minX: 3,
    maxX: 7,
    minY: 14,
    maxY: 16
} as const;

export const FOREST_LILYPADS: ReadonlyArray<{ x: number; y: number; kind: 'lily_large' | 'lily_small' }> = [
    { x: 4, y: 15, kind: 'lily_large' },
    { x: 6, y: 16, kind: 'lily_large' },
    { x: 5, y: 14, kind: 'lily_small' }
];

export const FOREST_STATIONS: Record<'campfire' | 'picnic' | 'fishing' | 'fireflies', StationDef> = {
    campfire: {
        id: 'campfire',
        zone: 'forest',
        x: 10.0,
        y: 10.0,
        hitTiles: [{ x: 10, y: 10 }],
        interactRadius: 2.8,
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
        x: 5.5,
        y: 4.5,
        hitTiles: [{ x: 5, y: 4 }],
        interactRadius: 3.0,
        teleport: { x: 5.5, y: 6.2 },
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
        x: 8.2,
        y: 15.5,
        hitTiles: [{ x: 8, y: 15 }],
        interactRadius: 3.2,
        teleport: { x: 8.8, y: 15.5 },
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
        x: 15.5,
        y: 15.5,
        hitTiles: [{ x: 15, y: 15 }],
        interactRadius: 3.0,
        teleport: { x: 14.0, y: 16.5 },
        promptLabel: '🏮 Open Sky Wish Shrine',
        hoverLabel: '🏮 Sky Wish Shrine',
        mapLabel: 'Shrine',
        mapColor: '#ffe082',
        icon: '🏮',
        pendingTarget: 'park_wishes',
        isProximityStation: true
    }
};

export const WILD_FIREFLY_ANCHORS: Array<{
    id: number;
    anchorX: number;
    anchorY: number;
    speed: number;
    color: string;
    phase: number;
}> = [
    { id: 1, anchorX: 13.8, anchorY: 14.5, phase: 0.2, speed: 1.3, color: '#ccff66' },
    { id: 2, anchorX: 17.2, anchorY: 14.5, phase: 1.8, speed: 1.5, color: '#ffd700' },
    { id: 3, anchorX: 14.2, anchorY: 17.2, phase: 3.4, speed: 1.4, color: '#00ffcc' },
    { id: 4, anchorX: 17.0, anchorY: 17.2, phase: 4.9, speed: 1.6, color: '#ccff66' }
];

export const MUSEUM_PEDESTAL_LOCATIONS: MuseumPedestalLocation[] = [
    // North Cloister (Spots #1 - #5, flanking GRAND ART MUSEUM sign at north, 11.5)
    { spotNumber: 1, wingName: 'North Cloister', x: 2.5, y: 1.5 },
    { spotNumber: 2, wingName: 'North Cloister', x: 5.5, y: 1.5 },
    { spotNumber: 3, wingName: 'North Cloister', x: 8.5, y: 1.5 },
    { spotNumber: 4, wingName: 'North Cloister', x: 16.5, y: 1.5 },
    { spotNumber: 5, wingName: 'North Cloister', x: 19.5, y: 1.5 },

    // West Cloister (Spots #6 - #9, flanking GALLERY HALL sign at west, 10.5)
    { spotNumber: 6, wingName: 'West Cloister', x: 1.5, y: 4.5 },
    { spotNumber: 7, wingName: 'West Cloister', x: 1.5, y: 7.5 },
    { spotNumber: 8, wingName: 'West Cloister', x: 1.5, y: 15.5 },
    { spotNumber: 9, wingName: 'West Cloister', x: 1.5, y: 18.5 },

    // South Cloister (Spots #10 - #15)
    { spotNumber: 10, wingName: 'South Cloister', x: 5.5, y: 20.5 },
    { spotNumber: 11, wingName: 'South Cloister', x: 8.5, y: 20.5 },
    { spotNumber: 12, wingName: 'South Cloister', x: 11.5, y: 20.5 },
    { spotNumber: 13, wingName: 'South Cloister', x: 14.5, y: 20.5 },
    { spotNumber: 14, wingName: 'South Cloister', x: 17.5, y: 20.5 },
    { spotNumber: 15, wingName: 'South Cloister', x: 20.5, y: 20.5 },

    // East Cloister (Spots #16 - #17, flanking East Casino Portal y = 9..12)
    { spotNumber: 16, wingName: 'East Cloister', x: 20.5, y: 5.5 },
    { spotNumber: 17, wingName: 'East Cloister', x: 20.5, y: 16.5 },

    // Grand Rotunda Horseshoe (Spots #18 - #25, opening East to Portal)
    { spotNumber: 18, wingName: 'Grand Rotunda', x: 7.5, y: 6.5 },
    { spotNumber: 19, wingName: 'Grand Rotunda', x: 11.5, y: 5.5 },
    { spotNumber: 20, wingName: 'Grand Rotunda', x: 14.5, y: 6.5 },
    { spotNumber: 21, wingName: 'Grand Rotunda', x: 5.5, y: 9.5 },
    { spotNumber: 22, wingName: 'Grand Rotunda', x: 5.5, y: 12.5 },
    { spotNumber: 23, wingName: 'Grand Rotunda', x: 8.5, y: 16.5 },
    { spotNumber: 24, wingName: 'Grand Rotunda', x: 11.5, y: 16.5 },
    { spotNumber: 25, wingName: 'Grand Rotunda', x: 14.5, y: 15.5 }
];

export const WALL_FASCIA_SIGNS: Record<WorldZone, WallFasciaSignDef[]> = {
    casino: [
        { wall: 'north', tileCoord: 10.0, text: 'CLUB NEON', accent: '#00ffff', bg: '#0e0a21', signYOffset: 86 },
        { wall: 'west', tileCoord: 5.5, text: 'UWU ROYALE', accent: '#ffd700', bg: '#1d122e', signYOffset: 86 },
        { wall: 'west', tileCoord: 14.5, text: '← MUSEUM', accent: '#e0b0ff', bg: '#1e1033', signYOffset: 86 }
    ],
    forest: [
        { wall: 'north', tileCoord: 9.5, text: 'SAKURA PARK', accent: '#ff9ecb', bg: '#241428', signYOffset: 15.7 },
        { wall: 'west', tileCoord: 13.0, text: '← CASINO', accent: '#00e5ff', bg: '#10242c', signYOffset: 15.7 }
    ],
    museum: [
        { wall: 'north', tileCoord: 11.5, text: 'GRAND ART MUSEUM', accent: '#ffd700', bg: '#2b1e42', signYOffset: 32.5 },
        { wall: 'west', tileCoord: 10.5, text: 'GALLERY HALL', accent: '#ffe57f', bg: '#241938', signYOffset: 32.5 }
    ]
};

export const FLOOR_LIGHT_POOLS: Record<WorldZone, FloorLightPoolDef[]> = {
    casino: [
        { x: 12.0, y: 5.5, rx: 240, ry: 120, color: 'rgba(0, 229, 255, 0.16)' },
        { x: 4.5, y: 2.2, rx: 95, ry: 48, color: 'rgba(255, 42, 133, 0.14)' },
        { x: 12.0, y: 20.2, rx: 135, ry: 68, color: 'rgba(64, 212, 255, 0.15)' },
        { x: 16.0, y: 16.5, rx: 115, ry: 58, color: 'rgba(255, 215, 0, 0.14)' },
        { x: 19.8, y: 2.8, rx: 145, ry: 72, color: 'rgba(255, 0, 170, 0.14)' }
    ],
    forest: [
        { x: 10.0, y: 10.0, rx: 145, ry: 72, color: 'rgba(255, 145, 0, 0.20)' },
        { x: 15.5, y: 15.5, rx: 135, ry: 68, color: 'rgba(105, 240, 174, 0.16)' }
    ],
    museum: [
        { x: 11.0, y: 11.0, rx: 200, ry: 100, color: 'rgba(255, 232, 163, 0.22)' }
    ]
};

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
    if (st.interactPoints && st.interactPoints.length > 0) {
        let minDist = Infinity;
        for (let i = 0; i < st.interactPoints.length; i++) {
            const pt = st.interactPoints[i];
            const d = gridDistance(px, py, pt.x, pt.y);
            if (d < minDist) minDist = d;
        }
        return minDist;
    }
    const ic = getStationInteractionCoord(st);
    return gridDistance(px, py, ic.x, ic.y);
}

export function findStationAtTile(zone: WorldZone, gx: number, gy: number): StationDef | null {
    const list = getStationsForZone(zone);
    for (const st of list) {
        if (st.hitTiles.some((t) => t.x === gx && t.y === gy)) {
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
                label: 'Grand Rotunda (#18–25)',
                icon: '🏛️',
                x: 11.0,
                y: 11.0,
                teleportX: 11.0,
                teleportY: 11.0,
                color: '#ffd700',
                zone: 'museum'
            },
            {
                id: 'museum-north',
                label: 'North Cloister (#1–5)',
                icon: '🖼️',
                x: 11.0,
                y: 3.0,
                teleportX: 11.0,
                teleportY: 3.2,
                color: '#e0b0ff',
                zone: 'museum'
            },
            {
                id: 'museum-west',
                label: 'West Cloister (#6–9)',
                icon: '🧱',
                x: 3.0,
                y: 11.0,
                teleportX: 3.2,
                teleportY: 11.0,
                color: '#80d8ff',
                zone: 'museum'
            },
            {
                id: 'museum-south',
                label: 'South Cloister (#10–15)',
                icon: '🎨',
                x: 12.0,
                y: 18.8,
                teleportX: 12.0,
                teleportY: 18.8,
                color: '#ff80ab',
                zone: 'museum'
            },
            {
                id: 'museum-east',
                label: 'East Cloister (#16–17)',
                icon: '✨',
                x: 18.8,
                y: 11.0,
                teleportX: 18.8,
                teleportY: 11.0,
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
        const ped = MUSEUM_PEDESTAL_LOCATIONS.find(
            (p) => Math.floor(p.x) === hx && Math.floor(p.y) === hy
        );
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
