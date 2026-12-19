// src/lib/game/isometric/worldMap.ts
/**
 * Compact Sculpted Isometric Diorama Maps & Corner-Free Collision Engine
 * - Casino Lounge & Club Neon: 22x22
 * - Sakura Park: 20x20
 * - Grand Art Museum (25 pedestals): 22x22
 *
 * Logical navigation, A* pathfinding, and picking stay strictly at z = 0.
 * All stations, seats, roulette mats, portals, and pedestals derive from stationRegistry.ts.
 */

import { TILE_WIDTH, TILE_HEIGHT, clamp } from './isoMath';
import { drawIsoDetailSprite } from './isoAssetLoader';
import {
    ZONE_SIZES,
    CASINO_STATIONS,
    CASINO_DICE_SEATS,
    CASINO_ROULETTE_MATS,
    FOREST_STATIONS,
    FOREST_DOJO_ALT_CENTER,
    MUSEUM_PEDESTAL_LOCATIONS,
    getZoneMapSize,
    isPortalWallGap,
    type WorldZone
} from './stationRegistry';
import { bakeStaticZoneFloor } from './terrainBaker';

export type { WorldZone };

/** Backwards-compatible default constant matching Casino room size */
export const MAP_SIZE = ZONE_SIZES.casino;

export enum TileType {
    EMPTY = 0,
    CARPET_TEAL = 1,
    CARPET_PURPLE = 2,
    CHECKER_LIGHT = 3,
    CHECKER_DARK = 4,
    MARBLE_WHITE = 5,
    WOOD_PARQUET = 6,
    CASINO_FELT = 7,
    STEEL_GRID = 8,
    WATER = 9,
    DOCK_WOOD = 10,
    WALL_BRICK = 11,
    GOLD_BORDER = 12,
    ROULETTE_MAT = 13,
    DICE_SEAT = 14,
    VIP_WALKWAY = 15,
    GRASS_LUSH = 16,
    GRASS_MEADOW = 17,
    FLOWER_PATCH = 18,
    STONE_PATH = 19,
    FOREST_PORTAL = 20,
    MUSEUM_PORTAL = 21
}

export interface WorldObject {
    id: string;
    type:
        | 'dice_table'
        | 'roulette_wheel'
        | 'blackjack_table'
        | 'slot_machine'
        | 'crash_rocket'
        | 'dj_booth'
        | 'sofa'
        | 'palm_tree'
        | 'bar_counter'
        | 'graffiti_wall'
        | 'fountain'
        | 'street_lamp'
        | 'vip_pillar'
        | 'pine_tree'
        | 'sakura_tree'
        | 'campfire_pit'
        | 'log_bench'
        | 'picnic_table'
        | 'koi_dock'
        | 'firefly_shrine'
        | 'bush'
        | 'rock'
        | 'camp_tent'
        | 'canoe_prop'
        | 'club_speaker'
        | 'arcade_cabinet'
        | 'mines_table'
        | 'museum_pedestal'
        | 'museum_column';
    x: number;
    y: number;
    z?: number;
    width: number;
    height: number;
    depthOffset?: number;
    title?: string;
    subtitle?: string;
    badgeColor?: string;
    solidTiles?: Array<{ x: number; y: number }>;
    data?: any;
}

export interface ZoneTrigger {
    id: string;
    name: string;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    type: 'casino' | 'nightclub' | 'plaza' | 'vault' | 'arcade' | 'forest' | 'museum';
}

// ============================================================================
// ZONE 1: 🎲 COMPACT CASINO LOUNGE, CLUB NEON, VIP & ARCADE (22x22)
// ============================================================================
const CASINO_SIZE = ZONE_SIZES.casino;
export const WORLD_TILES: number[][] = [];
export const COLLISION_MAP: boolean[][] = [];
export const ANIMATED_TILE_COORDS: Array<{ x: number; y: number; type: TileType }> = [];

const diceSeatTileKeys = new Set(CASINO_DICE_SEATS.map((s) => `${s.tile.x},${s.tile.y}`));
const rouletteMatTileKeys = new Set(Object.values(CASINO_ROULETTE_MATS).map((t) => `${t.x},${t.y}`));

for (let y = 0; y < CASINO_SIZE; y++) {
    WORLD_TILES[y] = [];
    COLLISION_MAP[y] = [];
    for (let x = 0; x < CASINO_SIZE; x++) {
        const portal = isPortalWallGap('casino', x, y);
        if (portal) {
            WORLD_TILES[y][x] = portal.toZone === 'museum' ? TileType.MUSEUM_PORTAL : TileType.FOREST_PORTAL;
            COLLISION_MAP[y][x] = false;
            continue;
        }
        if (x === 0 || x === CASINO_SIZE - 1 || y === 0 || y === CASINO_SIZE - 1) {
            WORLD_TILES[y][x] = TileType.WALL_BRICK;
            COLLISION_MAP[y][x] = true;
            continue;
        }

        // Club Neon & DJ Stage (North: y: 1..5, x: 6..15)
        if (y <= 5 && x >= 6 && x <= 15) {
            if (x >= 8 && x <= 13 && y >= 3 && y <= 5) {
                WORLD_TILES[y][x] = (x + y) % 2 === 0 ? TileType.CHECKER_LIGHT : TileType.CHECKER_DARK;
            } else if ((x === 10 || x === 11) && y === 5) {
                WORLD_TILES[y][x] = TileType.VIP_WALKWAY;
            } else {
                WORLD_TILES[y][x] = TileType.CARPET_TEAL;
            }
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // West VIP Lounge (x: 1..4, y: 6..15)
        if (x <= 4 && y >= 6 && y <= 15) {
            if (x >= 2 && x <= 3 && y >= 8 && y <= 13) {
                WORLD_TILES[y][x] = TileType.GOLD_BORDER;
            } else {
                WORLD_TILES[y][x] = TileType.STEEL_GRID;
            }
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // East Retro Arcade, Graffiti Alley & Cyber Mines (x: 16..20, y: 6..15)
        if (x >= 16 && y >= 6 && y <= 15) {
            if (x >= 17 && x <= 19 && y >= 13 && y <= 15) {
                WORLD_TILES[y][x] = TileType.GOLD_BORDER;
            } else {
                WORLD_TILES[y][x] = TileType.WOOD_PARQUET;
            }
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // South Grand Atrium & Fountain Plaza (y: 16..20, x: 5..16)
        if (y >= 16 && x >= 5 && x <= 16) {
            if (x >= 10 && x <= 11 && y >= 17 && y <= 18) {
                WORLD_TILES[y][x] = TileType.WATER;
                COLLISION_MAP[y][x] = true;
            } else if (x >= 9 && x <= 12 && y >= 16 && y <= 19) {
                WORLD_TILES[y][x] = TileType.GOLD_BORDER;
                COLLISION_MAP[y][x] = false;
            } else {
                WORLD_TILES[y][x] = TileType.MARBLE_WHITE;
                COLLISION_MAP[y][x] = false;
            }
            continue;
        }

        // Central High Roller Casino Lounge (x: 5..15, y: 6..15)
        if (x >= 5 && x <= 15 && y >= 6 && y <= 15) {
            if (diceSeatTileKeys.has(`${x},${y}`)) {
                WORLD_TILES[y][x] = TileType.DICE_SEAT;
            } else if (rouletteMatTileKeys.has(`${x},${y}`)) {
                WORLD_TILES[y][x] = TileType.ROULETTE_MAT;
            } else if (
                ((x === 10 || x === 11) && y >= 6 && y <= 15) ||
                ((y === 10 || y === 11) && x >= 5 && x <= 15)
            ) {
                WORLD_TILES[y][x] = TileType.VIP_WALKWAY;
            } else if (
                (x >= 6 && x <= 8 && y >= 7 && y <= 9) ||
                (x >= 12 && x <= 14 && y >= 6 && y <= 9) ||
                (x >= 6 && x <= 8 && y >= 12 && y <= 14) ||
                (x >= 12 && x <= 14 && y >= 12 && y <= 14)
            ) {
                WORLD_TILES[y][x] = TileType.GOLD_BORDER;
            } else {
                WORLD_TILES[y][x] = TileType.CASINO_FELT;
            }
            COLLISION_MAP[y][x] = false;
            continue;
        }

        WORLD_TILES[y][x] = TileType.CARPET_PURPLE;
        COLLISION_MAP[y][x] = false;
    }
}

for (let y = 0; y < CASINO_SIZE; y++) {
    for (let x = 0; x < CASINO_SIZE; x++) {
        const t = WORLD_TILES[y][x];
        if (
            t === TileType.CHECKER_LIGHT ||
            t === TileType.CHECKER_DARK ||
            t === TileType.WATER ||
            t === TileType.DICE_SEAT ||
            t === TileType.ROULETTE_MAT ||
            t === TileType.FOREST_PORTAL ||
            t === TileType.MUSEUM_PORTAL
        ) {
            ANIMATED_TILE_COORDS.push({ x, y, type: t });
        }
    }
}

export const WORLD_OBJECTS: WorldObject[] = [
    // --- CASINO PITS (zero floating banners!) ---
    {
        id: 'dice-duel-table',
        type: 'dice_table',
        x: CASINO_STATIONS.dice.x,
        y: CASINO_STATIONS.dice.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 7, y: 8 }],
        data: { active: true }
    },
    {
        id: 'meme-roulette-wheel',
        type: 'roulette_wheel',
        x: CASINO_STATIONS.roulette.x,
        y: CASINO_STATIONS.roulette.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 13, y: 7 }]
    },
    {
        id: 'blackjack-table',
        type: 'blackjack_table',
        x: CASINO_STATIONS.blackjack.x,
        y: CASINO_STATIONS.blackjack.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 7, y: 13 }]
    },
    {
        id: 'slot-machine-1',
        type: 'slot_machine',
        x: 13.5,
        y: 13.5,
        width: 0.9,
        height: 0.9,
        solidTiles: [{ x: 13, y: 13 }]
    },
    {
        id: 'slot-machine-2',
        type: 'slot_machine',
        x: 14.5,
        y: 13.5,
        width: 0.9,
        height: 0.9,
        solidTiles: [{ x: 14, y: 13 }]
    },
    {
        id: 'crash-rocket-terminal',
        type: 'crash_rocket',
        x: CASINO_STATIONS.crash.x,
        y: CASINO_STATIONS.crash.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 10, y: 7 }]
    },
    // Casino VIP Pillars framing Club Neon entrance
    { id: 'vip-pillar-1', type: 'vip_pillar', x: 9.5, y: 5.5, width: 0.6, height: 0.6, solidTiles: [{ x: 9, y: 5 }] },
    { id: 'vip-pillar-2', type: 'vip_pillar', x: 12.5, y: 5.5, width: 0.6, height: 0.6, solidTiles: [{ x: 12, y: 5 }] },

    // --- CLUB NEON DJ STAGE ---
    {
        id: 'dj-stage',
        type: 'dj_booth',
        x: CASINO_STATIONS.dj.x,
        y: CASINO_STATIONS.dj.y,
        width: 2.0,
        height: 1.0,
        solidTiles: [
            { x: 10, y: 2 },
            { x: 11, y: 2 }
        ],
        data: { activeTrack: 1 }
    },
    { id: 'club-speaker-l', type: 'club_speaker', x: 8.5, y: 2.5, width: 0.6, height: 0.6, solidTiles: [{ x: 8, y: 2 }] },
    { id: 'club-speaker-r', type: 'club_speaker', x: 13.5, y: 2.5, width: 0.6, height: 0.6, solidTiles: [{ x: 13, y: 2 }] },
    { id: 'bar-1', type: 'bar_counter', x: 6.5, y: 3.5, width: 1.0, height: 1.0, solidTiles: [{ x: 6, y: 3 }] },

    // --- SOUTH PLAZA FOUNTAIN ---
    {
        id: 'central-fountain',
        type: 'fountain',
        x: 11.0,
        y: 18.0,
        width: 2.0,
        height: 2.0,
        solidTiles: [
            { x: 10, y: 17 },
            { x: 11, y: 17 },
            { x: 10, y: 18 },
            { x: 11, y: 18 }
        ]
    },
    { id: 'lamp-1', type: 'street_lamp', x: 8.5, y: 16.5, width: 0.5, height: 0.5, solidTiles: [{ x: 8, y: 16 }] },
    { id: 'lamp-2', type: 'street_lamp', x: 13.5, y: 16.5, width: 0.5, height: 0.5, solidTiles: [{ x: 13, y: 16 }] },
    { id: 'tree-1', type: 'palm_tree', x: 6.5, y: 18.5, width: 0.7, height: 0.7, solidTiles: [{ x: 6, y: 18 }] },
    { id: 'tree-2', type: 'palm_tree', x: 15.5, y: 18.5, width: 0.7, height: 0.7, solidTiles: [{ x: 15, y: 18 }] },

    // --- WEST VIP LOUNGE ---
    { id: 'vip-sofa-1', type: 'sofa', x: 2.5, y: 7.5, width: 1.0, height: 1.0, solidTiles: [{ x: 2, y: 7 }] },
    { id: 'vip-sofa-2', type: 'sofa', x: 3.5, y: 13.5, width: 1.0, height: 1.0, solidTiles: [{ x: 3, y: 13 }] },
    { id: 'vip-lamp-west', type: 'street_lamp', x: 2.5, y: 14.5, width: 0.5, height: 0.5, solidTiles: [{ x: 2, y: 14 }] },

    // --- EAST ARCADE, GRAFFITI WALL & CYBER MINES ---
    { id: 'arcade-cabinet-1', type: 'arcade_cabinet', x: 17.5, y: 7.5, width: 0.9, height: 0.9, solidTiles: [{ x: 17, y: 7 }] },
    { id: 'arcade-cabinet-2', type: 'arcade_cabinet', x: 19.5, y: 7.5, width: 0.9, height: 0.9, solidTiles: [{ x: 19, y: 7 }] },
    {
        id: 'graffiti-billboard',
        type: 'graffiti_wall',
        x: CASINO_STATIONS.graffiti.x,
        y: CASINO_STATIONS.graffiti.y,
        width: 2.0,
        height: 1.0,
        solidTiles: [
            { x: 17, y: 12 },
            { x: 18, y: 12 }
        ]
    },
    {
        id: 'cyber-mines-table',
        type: 'mines_table',
        x: CASINO_STATIONS.mines.x,
        y: CASINO_STATIONS.mines.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 18, y: 14 }]
    }
];

WORLD_OBJECTS.forEach((obj) => {
    obj.solidTiles?.forEach((t) => {
        if (t.y >= 0 && t.y < CASINO_SIZE && t.x >= 0 && t.x < CASINO_SIZE) {
            COLLISION_MAP[t.y][t.x] = true;
        }
    });
});

// Keep seats, roulette mats, spawn, and portal corridors guaranteed walkable
for (const s of CASINO_DICE_SEATS) COLLISION_MAP[s.tile.y][s.tile.x] = false;
for (const m of Object.values(CASINO_ROULETTE_MATS)) COLLISION_MAP[m.y][m.x] = false;
COLLISION_MAP[10][10] = false;
COLLISION_MAP[11][10] = false;
COLLISION_MAP[10][11] = false;
COLLISION_MAP[11][11] = false;
for (let y = 9; y <= 12; y++) {
    COLLISION_MAP[y][0] = false;
    COLLISION_MAP[y][1] = false;
    COLLISION_MAP[y][CASINO_SIZE - 2] = false;
    COLLISION_MAP[y][CASINO_SIZE - 1] = false;
}

// ============================================================================
// ZONE 2: 🌸 COMPACT SAKURA PARK (20x20)
// ============================================================================
const FOREST_SIZE = ZONE_SIZES.forest;
export const FOREST_TILES: number[][] = [];
export const FOREST_COLLISION_MAP: boolean[][] = [];
export const FOREST_ANIMATED_TILE_COORDS: Array<{ x: number; y: number; type: TileType }> = [];

for (let y = 0; y < FOREST_SIZE; y++) {
    FOREST_TILES[y] = [];
    FOREST_COLLISION_MAP[y] = [];
    for (let x = 0; x < FOREST_SIZE; x++) {
        if (isPortalWallGap('forest', x, y)) {
            FOREST_TILES[y][x] = TileType.FOREST_PORTAL;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }
        if (x === 0 || x === FOREST_SIZE - 1 || y === 0 || y === FOREST_SIZE - 1) {
            FOREST_TILES[y][x] = TileType.GRASS_LUSH;
            FOREST_COLLISION_MAP[y][x] = true;
            continue;
        }

        // Cobblestone Cross-Paths
        if ((y >= 9 && y <= 10 && x >= 1 && x <= 18) || (x >= 9 && x <= 10 && y >= 3 && y <= 17)) {
            FOREST_TILES[y][x] = TileType.STONE_PATH;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }

        // Central Bonfire Clearing (x: 8..11, y: 8..11)
        if (x >= 8 && x <= 11 && y >= 8 && y <= 11) {
            FOREST_TILES[y][x] =
                x >= 9 && x <= 10 && y >= 9 && y <= 10 ? TileType.WOOD_PARQUET : TileType.GOLD_BORDER;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }

        // SW Crystal Koi Pond & Pier (x: 4..7, y: 13..17)
        if (x >= 4 && x <= 7 && y >= 13 && y <= 17) {
            if (x >= 5 && x <= 6 && y === 13) {
                FOREST_TILES[y][x] = TileType.WOOD_PARQUET;
                FOREST_COLLISION_MAP[y][x] = false;
            } else if (x >= 5 && x <= 7 && y >= 14 && y <= 16) {
                FOREST_TILES[y][x] = TileType.WATER;
                FOREST_COLLISION_MAP[y][x] = true;
            } else {
                FOREST_TILES[y][x] = TileType.FLOWER_PATCH;
                FOREST_COLLISION_MAP[y][x] = false;
            }
            continue;
        }

        // NW & NE Sakura Duel Dojo Clearings
        if (
            (x >= 5 && x <= 7 && y >= 4 && y <= 6) ||
            (x >= 13 && x <= 15 && y >= 4 && y <= 6)
        ) {
            FOREST_TILES[y][x] = TileType.FLOWER_PATCH;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }

        // SE Sky Wish Shrine Sanctuary (x: 13..16, y: 13..16)
        if (x >= 13 && x <= 16 && y >= 13 && y <= 16) {
            FOREST_TILES[y][x] =
                x >= 13 && x <= 15 && y >= 13 && y <= 15 ? TileType.GOLD_BORDER : TileType.FLOWER_PATCH;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }

        const hash = (x * 19 + y * 37) % 11;
        if (hash === 0 || hash === 5) {
            FOREST_TILES[y][x] = TileType.FLOWER_PATCH;
        } else {
            FOREST_TILES[y][x] = (x + y) % 2 === 0 ? TileType.GRASS_LUSH : TileType.GRASS_MEADOW;
        }
        FOREST_COLLISION_MAP[y][x] = false;
    }
}

for (let y = 0; y < FOREST_SIZE; y++) {
    for (let x = 0; x < FOREST_SIZE; x++) {
        const t = FOREST_TILES[y][x];
        if (t === TileType.WATER || t === TileType.FOREST_PORTAL) {
            FOREST_ANIMATED_TILE_COORDS.push({ x, y, type: t });
        }
    }
}

export const FOREST_OBJECTS: WorldObject[] = [
    // Central Bonfire & Log Benches
    {
        id: 'forest-campfire',
        type: 'campfire_pit',
        x: FOREST_STATIONS.campfire.x,
        y: FOREST_STATIONS.campfire.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 10, y: 10 }]
    },
    { id: 'forest-bench-nw', type: 'log_bench', x: 8.5, y: 8.5, width: 0.8, height: 0.8, solidTiles: [{ x: 8, y: 8 }] },
    { id: 'forest-bench-ne', type: 'log_bench', x: 11.5, y: 8.5, width: 0.8, height: 0.8, solidTiles: [{ x: 11, y: 8 }] },
    { id: 'forest-bench-sw', type: 'log_bench', x: 8.5, y: 11.5, width: 0.8, height: 0.8, solidTiles: [{ x: 8, y: 11 }] },
    { id: 'forest-bench-se', type: 'log_bench', x: 11.5, y: 11.5, width: 0.8, height: 0.8, solidTiles: [{ x: 11, y: 11 }] },

    // Sakura Duel Dojo Tables
    {
        id: 'forest-dojo-1',
        type: 'picnic_table',
        x: FOREST_STATIONS.picnic.x,
        y: FOREST_STATIONS.picnic.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 6, y: 5 }]
    },
    {
        id: 'forest-dojo-2',
        type: 'picnic_table',
        x: FOREST_DOJO_ALT_CENTER.x,
        y: FOREST_DOJO_ALT_CENTER.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 14, y: 5 }]
    },

    // Koi Pond Pier & Boat
    {
        id: 'forest-koi-dock',
        type: 'koi_dock',
        x: 6.0,
        y: 13.5,
        width: 1.0,
        height: 1.0,
        solidTiles: []
    },
    { id: 'f-canoe-1', type: 'canoe_prop', x: 6.5, y: 15.8, width: 0.8, height: 0.8, solidTiles: [] },

    // Sky Wish Shrine Torii Gate
    {
        id: 'forest-firefly-shrine',
        type: 'firefly_shrine',
        x: FOREST_STATIONS.fireflies.x,
        y: FOREST_STATIONS.fireflies.y,
        width: 1.0,
        height: 1.0,
        solidTiles: [{ x: 14, y: 14 }]
    },

    // Harmonized Pixel-Voxel Sakura & Pine Canopy Perimeter
    { id: 'f-sakura-1', type: 'sakura_tree', x: 3.5, y: 4.5, width: 0.8, height: 0.8, solidTiles: [{ x: 3, y: 4 }] },
    { id: 'f-sakura-2', type: 'sakura_tree', x: 16.5, y: 3.5, width: 0.8, height: 0.8, solidTiles: [{ x: 16, y: 3 }] },
    { id: 'f-sakura-3', type: 'sakura_tree', x: 3.5, y: 15.5, width: 0.8, height: 0.8, solidTiles: [{ x: 3, y: 15 }] },
    { id: 'f-sakura-4', type: 'sakura_tree', x: 17.5, y: 12.5, width: 0.8, height: 0.8, solidTiles: [{ x: 17, y: 12 }] },
    { id: 'f-sakura-5', type: 'sakura_tree', x: 9.5, y: 2.5, width: 0.8, height: 0.8, solidTiles: [{ x: 9, y: 2 }] },
    { id: 'f-pine-1', type: 'pine_tree', x: 2.5, y: 2.5, width: 0.8, height: 0.8, solidTiles: [{ x: 2, y: 2 }] },
    { id: 'f-pine-2', type: 'pine_tree', x: 17.5, y: 6.5, width: 0.8, height: 0.8, solidTiles: [{ x: 17, y: 6 }] },
    { id: 'f-pine-3', type: 'pine_tree', x: 2.5, y: 17.5, width: 0.8, height: 0.8, solidTiles: [{ x: 2, y: 17 }] },
    { id: 'f-pine-4', type: 'pine_tree', x: 17.5, y: 17.5, width: 0.8, height: 0.8, solidTiles: [{ x: 17, y: 17 }] },
    { id: 'f-pine-5', type: 'pine_tree', x: 12.5, y: 2.5, width: 0.8, height: 0.8, solidTiles: [{ x: 12, y: 2 }] },
    { id: 'f-tent-1', type: 'camp_tent', x: 13.5, y: 7.5, width: 1.0, height: 1.0, solidTiles: [{ x: 13, y: 7 }] },
    { id: 'f-rock-1', type: 'rock', x: 4.4, y: 14.2, width: 0.6, height: 0.6, solidTiles: [] },
    { id: 'f-rock-2', type: 'rock', x: 12.4, y: 15.6, width: 0.6, height: 0.6, solidTiles: [] },
    { id: 'f-bush-1', type: 'bush', x: 5.5, y: 2.5, width: 0.5, height: 0.5, solidTiles: [] },
    { id: 'f-bush-2', type: 'bush', x: 16.5, y: 8.5, width: 0.5, height: 0.5, solidTiles: [] },
    { id: 'f-bush-3', type: 'bush', x: 9.5, y: 17.5, width: 0.5, height: 0.5, solidTiles: [] },
    { id: 'f-lamp-1', type: 'street_lamp', x: 7.5, y: 9.5, width: 0.5, height: 0.5, solidTiles: [{ x: 7, y: 9 }] },
    { id: 'f-lamp-2', type: 'street_lamp', x: 12.5, y: 9.5, width: 0.5, height: 0.5, solidTiles: [{ x: 12, y: 9 }] },
    { id: 'f-lamp-3', type: 'street_lamp', x: 12.5, y: 13.5, width: 0.5, height: 0.5, solidTiles: [{ x: 12, y: 13 }] }
];

FOREST_OBJECTS.forEach((obj) => {
    obj.solidTiles?.forEach((t) => {
        if (t.y >= 0 && t.y < FOREST_SIZE && t.x >= 0 && t.x < FOREST_SIZE) {
            FOREST_COLLISION_MAP[t.y][t.x] = true;
        }
    });
});
for (let y = 8; y <= 11; y++) {
    FOREST_COLLISION_MAP[y][0] = false;
    FOREST_COLLISION_MAP[y][1] = false;
}

// ============================================================================
// ZONE 3: 🏛️ COMPACT GRAND ART MUSEUM (22x22, ALL 25 PEDESTALS!)
// ============================================================================
const MUSEUM_SIZE = ZONE_SIZES.museum;
export const MUSEUM_TILES: number[][] = [];
export const MUSEUM_COLLISION_MAP: boolean[][] = [];
export const MUSEUM_ANIMATED_TILE_COORDS: Array<{ x: number; y: number; type: TileType }> = [];

const museumPedestalTileSet = new Set(
    MUSEUM_PEDESTAL_LOCATIONS.map((p) => `${Math.floor(p.x)},${Math.floor(p.y)}`)
);

for (let y = 0; y < MUSEUM_SIZE; y++) {
    MUSEUM_TILES[y] = [];
    MUSEUM_COLLISION_MAP[y] = [];
    for (let x = 0; x < MUSEUM_SIZE; x++) {
        if (isPortalWallGap('museum', x, y)) {
            MUSEUM_TILES[y][x] = TileType.MUSEUM_PORTAL;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        if (x === 0 || x === MUSEUM_SIZE - 1 || y === 0 || y === MUSEUM_SIZE - 1) {
            MUSEUM_TILES[y][x] = TileType.WALL_BRICK;
            MUSEUM_COLLISION_MAP[y][x] = true;
            continue;
        }
        if (museumPedestalTileSet.has(`${x},${y}`)) {
            MUSEUM_TILES[y][x] = TileType.GOLD_BORDER;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        // Royal Velvet Gallery Cross-Walkways
        if (((x === 10 || x === 11) && y >= 2 && y <= 19) || ((y === 10 || y === 11) && x >= 2 && x <= 20)) {
            MUSEUM_TILES[y][x] = TileType.VIP_WALKWAY;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        // Central Grand Rotunda (x: 8..13, y: 8..13)
        if (x >= 8 && x <= 13 && y >= 8 && y <= 13) {
            MUSEUM_TILES[y][x] = (x + y) % 2 === 0 ? TileType.GOLD_BORDER : TileType.MARBLE_WHITE;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        // Four Warm Parquet Corner Gallery Wings
        if (
            (x >= 2 && x <= 8 && y >= 2 && y <= 7) ||
            (x >= 13 && x <= 19 && y >= 2 && y <= 7) ||
            (x >= 2 && x <= 8 && y >= 14 && y <= 19) ||
            (x >= 13 && x <= 19 && y >= 14 && y <= 19)
        ) {
            MUSEUM_TILES[y][x] = TileType.WOOD_PARQUET;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }

        MUSEUM_TILES[y][x] = TileType.MARBLE_WHITE;
        MUSEUM_COLLISION_MAP[y][x] = false;
    }
}

for (let y = 0; y < MUSEUM_SIZE; y++) {
    for (let x = 0; x < MUSEUM_SIZE; x++) {
        if (MUSEUM_TILES[y][x] === TileType.MUSEUM_PORTAL) {
            MUSEUM_ANIMATED_TILE_COORDS.push({ x, y, type: TileType.MUSEUM_PORTAL });
        }
    }
}

export const MUSEUM_OBJECTS: WorldObject[] = [
    ...MUSEUM_PEDESTAL_LOCATIONS.map((loc) => ({
        id: `museum-spot-${loc.spotNumber}`,
        type: 'museum_pedestal' as const,
        x: loc.x,
        y: loc.y,
        width: 0.9,
        height: 0.9,
        solidTiles: [{ x: Math.floor(loc.x), y: Math.floor(loc.y) }],
        data: { spotNumber: loc.spotNumber, wingName: loc.wingName }
    })),
    // Classical Columns framing the Rotunda corners
    { id: 'museum-col-1', type: 'museum_column', x: 7.5, y: 7.5, width: 0.5, height: 0.5, solidTiles: [{ x: 7, y: 7 }] },
    { id: 'museum-col-2', type: 'museum_column', x: 14.5, y: 7.5, width: 0.5, height: 0.5, solidTiles: [{ x: 14, y: 7 }] },
    { id: 'museum-col-3', type: 'museum_column', x: 7.5, y: 14.5, width: 0.5, height: 0.5, solidTiles: [{ x: 7, y: 14 }] },
    { id: 'museum-col-4', type: 'museum_column', x: 14.5, y: 14.5, width: 0.5, height: 0.5, solidTiles: [{ x: 14, y: 14 }] }
];

MUSEUM_OBJECTS.forEach((obj) => {
    obj.solidTiles?.forEach((t) => {
        if (t.y >= 0 && t.y < MUSEUM_SIZE && t.x >= 0 && t.x < MUSEUM_SIZE) {
            MUSEUM_COLLISION_MAP[t.y][t.x] = true;
        }
    });
});
for (let y = 9; y <= 12; y++) {
    MUSEUM_COLLISION_MAP[y][MUSEUM_SIZE - 2] = false;
    MUSEUM_COLLISION_MAP[y][MUSEUM_SIZE - 1] = false;
}

// ============================================================================
// DISTRICT SUB-ZONES (for 2s arrival ribbon & top-left label)
// ============================================================================
export const ZONES: ZoneTrigger[] = [
    { id: 'zone-nightclub', name: '🪩 Club Neon DJ Stage', minX: 6, maxX: 15, minY: 1, maxY: 5, type: 'nightclub' },
    { id: 'zone-casino', name: '🎲 High Roller Casino', minX: 5, maxX: 15, minY: 6, maxY: 15, type: 'casino' },
    { id: 'zone-plaza', name: '⛲ Grand Atrium Plaza', minX: 5, maxX: 16, minY: 16, maxY: 20, type: 'plaza' },
    { id: 'zone-vault', name: '🍸 West VIP Lounge', minX: 1, maxX: 4, minY: 6, maxY: 15, type: 'vault' },
    { id: 'zone-arcade', name: '🕹️ Retro Arcade & Alley', minX: 16, maxX: 21, minY: 6, maxY: 15, type: 'arcade' }
];

export const FOREST_ZONES: ZoneTrigger[] = [
    { id: 'forest-campfire', name: '🔥 Bonfire Hot-Take Arena', minX: 8, maxX: 11, minY: 8, maxY: 11, type: 'forest' },
    { id: 'forest-picnic-nw', name: '⚔️ Sakura Duel Dojo', minX: 4, maxX: 16, minY: 3, maxY: 7, type: 'forest' },
    { id: 'forest-pond', name: '🏁 Midnight Koi Derby Pond', minX: 3, maxX: 8, minY: 12, maxY: 17, type: 'forest' },
    { id: 'forest-shrine', name: '🏮 Sky Wish Lantern Shrine', minX: 12, maxX: 17, minY: 12, maxY: 17, type: 'forest' }
];

export const MUSEUM_ZONES: ZoneTrigger[] = [
    { id: 'museum-rotunda', name: '🏛️ Grand Rotunda (#11–#15)', minX: 8, maxX: 13, minY: 8, maxY: 13, type: 'museum' },
    { id: 'museum-nw', name: '🖼️ NW Renaissance (#1–#5)', minX: 1, maxX: 9, minY: 1, maxY: 7, type: 'museum' },
    { id: 'museum-ne', name: '🧱 NE Voxel Pavilion (#6–#10)', minX: 12, maxX: 20, minY: 1, maxY: 7, type: 'museum' },
    { id: 'museum-sw', name: '🎨 SW Modern Wing (#16–#20)', minX: 1, maxX: 9, minY: 14, maxY: 20, type: 'museum' },
    { id: 'museum-se', name: '✨ SE Holo Wing (#21–#25)', minX: 12, maxX: 20, minY: 14, maxY: 20, type: 'museum' }
];

// ============================================================================
// COLLISION & SLIDING (ZONE-SIZE AWARE, STRICTLY z = 0)
// ============================================================================
export function isWalkable(gx: number, gy: number, radius = 0.2, zone: WorldZone = 'casino'): boolean {
    const size = getZoneMapSize(zone);
    const colMap =
        zone === 'forest' ? FOREST_COLLISION_MAP : zone === 'museum' ? MUSEUM_COLLISION_MAP : COLLISION_MAP;

    const pMinY = zone === 'forest' ? 8 : 9;
    const pMaxY = zone === 'forest' ? 12 : 13;
    if (zone === 'casino' && (gx >= size - 2 || gx <= 2) && gy >= pMinY && gy <= pMaxY) return true;
    if (zone === 'forest' && gx <= 2 && gy >= pMinY && gy <= pMaxY) return true;
    if (zone === 'museum' && gx >= size - 2 && gy >= pMinY && gy <= pMaxY) return true;

    if (gx < 1 + radius || gx >= size - 1 - radius || gy < 1 + radius || gy >= size - 1 - radius) {
        return false;
    }

    const minTx = Math.floor(gx - radius);
    const maxTx = Math.floor(gx + radius);
    const minTy = Math.floor(gy - radius);
    const maxTy = Math.floor(gy + radius);

    for (let ty = minTy; ty <= maxTy; ty++) {
        for (let tx = minTx; tx <= maxTx; tx++) {
            if (tx < 0 || tx >= size || ty < 0 || ty >= size) return false;
            if (colMap[ty][tx]) {
                const closestX = clamp(gx, tx, tx + 1);
                const closestY = clamp(gy, ty, ty + 1);
                if (Math.hypot(gx - closestX, gy - closestY) < radius) return false;
            }
        }
    }
    return true;
}

export function resolveMoveWithSliding(
    curX: number,
    curY: number,
    deltaX: number,
    deltaY: number,
    radius = 0.22,
    zone: WorldZone = 'casino'
): { x: number; y: number; moved: boolean } {
    const size = getZoneMapSize(zone);
    const colMap =
        zone === 'forest' ? FOREST_COLLISION_MAP : zone === 'museum' ? MUSEUM_COLLISION_MAP : COLLISION_MAP;
    let px = curX;
    let py = curY;

    const pMinY = zone === 'forest' ? 8 : 9;
    const pMaxY = zone === 'forest' ? 11 : 12;

    const curTx = Math.floor(px);
    const curTy = Math.floor(py);
    const inPortalCorridor =
        (zone === 'casino' && (curTx >= size - 2 || curTx <= 1) && curTy >= pMinY && curTy <= pMaxY) ||
        (zone === 'forest' && curTx <= 1 && curTy >= pMinY && curTy <= pMaxY) ||
        (zone === 'museum' && curTx >= size - 2 && curTy >= pMinY && curTy <= pMaxY);

    if (
        !inPortalCorridor &&
        (curTx <= 0 || curTx >= size - 1 || curTy <= 0 || curTy >= size - 1 || colMap[curTy]?.[curTx])
    ) {
        for (let r = 1; r <= 5; r++) {
            let escaped = false;
            for (let dy = -r; dy <= r && !escaped; dy++) {
                for (let dx = -r; dx <= r && !escaped; dx++) {
                    const nx = clamp(curTx + dx, 1, size - 2);
                    const ny = clamp(curTy + dy, 1, size - 2);
                    if (!colMap[ny]?.[nx]) {
                        px = nx + 0.5;
                        py = ny + 0.5;
                        escaped = true;
                    }
                }
            }
            if (escaped) break;
        }
    }

    const subSteps = 2;
    const stepX = deltaX / subSteps;
    const stepY = deltaY / subSteps;

    for (let s = 0; s < subSteps; s++) {
        const minXBound = (zone === 'forest' || zone === 'casino') && py >= pMinY && py <= pMaxY + 1 ? 0.2 : 1 + radius;
        const maxXBound =
            (zone === 'casino' || zone === 'museum') && py >= pMinY && py <= pMaxY + 1
                ? size - 0.2
                : size - 1 - radius;
        px = clamp(px + stepX, minXBound, maxXBound);
        py = clamp(py + stepY, 1 + radius, size - 1 - radius);

        const baseTx = Math.floor(px);
        const baseTy = Math.floor(py);

        for (let pass = 0; pass < 2; pass++) {
            for (let ty = baseTy - 1; ty <= baseTy + 1; ty++) {
                for (let tx = baseTx - 1; tx <= baseTx + 1; tx++) {
                    if (tx < 0 || tx >= size || ty < 0 || ty >= size) continue;
                    if (!colMap[ty][tx]) continue;

                    const closestX = clamp(px, tx, tx + 1);
                    const closestY = clamp(py, ty, ty + 1);
                    const diffX = px - closestX;
                    const diffY = py - closestY;
                    const dist = Math.hypot(diffX, diffY);

                    if (dist < radius) {
                        if (dist > 0.0001) {
                            const overlap = radius - dist;
                            px += (diffX / dist) * overlap;
                            py += (diffY / dist) * overlap;
                        } else {
                            const cx = tx + 0.5;
                            const cy = ty + 0.5;
                            const odx = px - cx;
                            const ody = py - cy;
                            if (Math.abs(odx) >= Math.abs(ody)) {
                                px = odx >= 0 ? tx + 1 + radius : tx - radius;
                            } else {
                                py = ody >= 0 ? ty + 1 + radius : ty - radius;
                            }
                        }
                    }
                }
            }
        }
    }

    const actualMoved = Math.hypot(px - curX, py - curY) > 0.0005;
    return { x: px, y: py, moved: actualMoved };
}

export function getCurrentZone(gx: number, gy: number, zone: WorldZone = 'casino'): ZoneTrigger | null {
    const list = zone === 'forest' ? FOREST_ZONES : zone === 'museum' ? MUSEUM_ZONES : ZONES;
    for (const z of list) {
        if (gx >= z.minX && gx <= z.maxX && gy >= z.minY && gy <= z.maxY) return z;
    }
    return null;
}

// ============================================================================
// PER-FRAME ANIMATED TILE OVERLAY (no global black diamond borders!)
// ============================================================================
const ROULETTE_MAT_META: Record<string, { bg: string; icon: string; label: string }> = {
    [`${CASINO_ROULETTE_MATS.pepe.x},${CASINO_ROULETTE_MATS.pepe.y}`]: { bg: '#0a5c36', icon: '🐸', label: '3x' },
    [`${CASINO_ROULETTE_MATS.doge.x},${CASINO_ROULETTE_MATS.doge.y}`]: { bg: '#7a6000', icon: '🐕', label: '4x' },
    [`${CASINO_ROULETTE_MATS.moon.x},${CASINO_ROULETTE_MATS.moon.y}`]: { bg: '#8b1c1c', icon: '🚀', label: '6x' },
    [`${CASINO_ROULETTE_MATS.diamond.x},${CASINO_ROULETTE_MATS.diamond.y}`]: { bg: '#1c4d8b', icon: '💎', label: '8x' },
    [`${CASINO_ROULETTE_MATS.chad.x},${CASINO_ROULETTE_MATS.chad.y}`]: { bg: '#541c8b', icon: '🗿', label: '12x' },
    [`${CASINO_ROULETTE_MATS.uwu.x},${CASINO_ROULETTE_MATS.uwu.y}`]: { bg: '#8b1c6d', icon: '🦄', label: '25x' }
};

export function drawRichIsometricTile(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    type: TileType,
    gx: number,
    gy: number,
    timeMs: number,
    beatEnergy = 0,
    neonDropActive = false
) {
    ctx.save();
    const isWater = type === TileType.WATER;
    const isDjRaise =
        (type === TileType.CHECKER_LIGHT || type === TileType.CHECKER_DARK) && gy <= 3;
    const cy = isWater ? sy + 6 : isDjRaise ? sy - 4 : sy;

    ctx.beginPath();
    ctx.moveTo(sx, cy - TILE_HEIGHT / 2);
    ctx.lineTo(sx + TILE_WIDTH / 2, cy);
    ctx.lineTo(sx, cy + TILE_HEIGHT / 2);
    ctx.lineTo(sx - TILE_WIDTH / 2, cy);
    ctx.closePath();

    switch (type) {
        case TileType.CHECKER_LIGHT: {
            const energy = Math.max(0, Math.min(1, beatEnergy));
            if (neonDropActive) {
                const hue = (timeMs * 0.24 + (gx + gy) * 34) % 360;
                const lit = 48 + energy * 24;
                ctx.fillStyle = `hsl(${hue.toFixed(0)}, 96%, ${lit.toFixed(0)}%)`;
                ctx.fill();
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            } else {
                const beat = Math.sin(timeMs / 210 + (gx + gy) * 0.55);
                const boost = energy * 38;
                const r = Math.min(255, Math.floor(18 + boost * 0.9));
                const g = Math.min(255, Math.floor(190 + 48 * beat + boost));
                const b = Math.min(255, Math.floor(225 + 25 * beat + boost * 0.6));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fill();
            }
            break;
        }
        case TileType.CHECKER_DARK: {
            const energy = Math.max(0, Math.min(1, beatEnergy));
            if (neonDropActive) {
                const hue = (timeMs * 0.24 + (gx - gy) * 38 + 180) % 360;
                const lit = 42 + energy * 24;
                ctx.fillStyle = `hsl(${hue.toFixed(0)}, 94%, ${lit.toFixed(0)}%)`;
                ctx.fill();
                ctx.strokeStyle = 'rgba(255, 240, 120, 0.4)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            } else {
                const beat = Math.cos(timeMs / 210 + (gx + gy) * 0.55);
                const boost = energy * 42;
                const r = Math.min(255, Math.floor(198 + 42 * beat + boost));
                const g = Math.min(255, Math.floor(26 + boost * 0.7));
                const b = Math.min(255, Math.floor(165 + 65 * beat + boost * 0.8));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fill();
            }
            break;
        }
        case TileType.WATER: {
            const wave = Math.sin(timeMs / 280 + gx * 0.8 + gy * 0.8);
            const g = Math.floor(165 + 30 * wave);
            const b = Math.floor(225 + 30 * wave);
            ctx.fillStyle = `rgb(0, ${g}, ${b})`;
            ctx.fill();
            ctx.strokeStyle = 'rgba(225, 252, 255, 0.55)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(sx, cy, 6 + wave * 2.5, 0, Math.PI);
            ctx.stroke();

            if ((gx === 5 && gy === 15) || (gx === 7 && gy === 16)) {
                drawIsoDetailSprite(ctx, 'lily_large', sx, cy, 1.0, wave * 1.1, 0);
            } else if (gx === 6 && gy === 14) {
                drawIsoDetailSprite(ctx, 'lily_small', sx, cy, 0.95, -wave, 1);
            }
            break;
        }
        case TileType.DICE_SEAT: {
            const pulse = 0.72 + 0.28 * Math.sin(timeMs / 240);
            ctx.fillStyle = '#092b24';
            ctx.fill();
            ctx.strokeStyle = `rgba(0, 255, 255, ${0.88 * pulse})`;
            ctx.lineWidth = 1.6;
            ctx.stroke();

            const seatDef = CASINO_DICE_SEATS.find((s) => s.tile.x === gx && s.tile.y === gy);
            const seatLabel = seatDef ? `P${seatDef.seatIndex + 1}` : 'P';
            ctx.fillStyle = '#00ffff';
            ctx.beginPath();
            ctx.ellipse(sx, cy, 11, 6.5, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#002233';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#000000';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(seatLabel, sx, cy + 0.5);
            break;
        }
        case TileType.ROULETTE_MAT: {
            const meta = ROULETTE_MAT_META[`${gx},${gy}`] || { bg: '#0a5c36', icon: '🐸', label: '3x' };
            ctx.fillStyle = meta.bg;
            ctx.fill();
            ctx.strokeStyle = '#ffd700';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(meta.icon, sx - 8, cy);
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#ffd700';
            ctx.fillText(meta.label, sx + 9, cy + 0.5);
            break;
        }
        case TileType.FOREST_PORTAL: {
            const pulse = 0.65 + 0.35 * Math.sin(timeMs / 220);
            ctx.fillStyle = '#0d3d28';
            ctx.fill();
            ctx.strokeStyle = `rgba(0, 255, 136, ${0.9 * pulse})`;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#a7ffeb';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(gx === 0 ? '← CASINO' : 'PARK →', sx, cy);
            break;
        }
        case TileType.MUSEUM_PORTAL: {
            const pulse = 0.65 + 0.35 * Math.sin(timeMs / 220);
            ctx.fillStyle = '#24123b';
            ctx.fill();
            ctx.strokeStyle = `rgba(255, 215, 0, ${0.92 * pulse})`;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.font = 'bold 9px monospace';
            ctx.fillStyle = '#ffe57f';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(gx === 0 ? '← MUSEUM' : 'CASINO →', sx, cy);
            break;
        }
        default:
            break;
    }

    ctx.restore();
}

export class StaticFloorCache {
    public canvas: HTMLCanvasElement | null = null;
    public originX = 0;
    public originY = 0;
    public width = 0;
    public height = 0;

    public build(zone: WorldZone = 'casino') {
        const tiles = zone === 'forest' ? FOREST_TILES : zone === 'museum' ? MUSEUM_TILES : WORLD_TILES;
        const baked = bakeStaticZoneFloor(zone, tiles);
        if (!baked) return;
        this.canvas = baked.canvas;
        this.originX = baked.originX;
        this.originY = baked.originY;
        this.width = baked.width;
        this.height = baked.height;
    }
}
