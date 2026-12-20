// src/lib/game/isometric/worldMap.ts
/**
 * Spacious Isometric Diorama Maps & Unified ZoneCollisionWorld Engine
 * - Casino Lounge & Club Neon: 24x24 (40-tile pillar-free LED dancefloor!)
 * - Sakura Park: 20x20 (unobstructed cobblestone cross-paths, open campfire ring!)
 * - Grand Art Museum (25 pedestals): 22x22 (Cloister + Open-East Rotunda Horseshoe!)
 *
 * All stations, seats, roulette mats, portals, Club Neon bounds, Forest pond/lilypads,
 * and Museum pedestals derive strictly from stationRegistry.ts.
 */

import { TILE_WIDTH, TILE_HEIGHT, clamp } from './isoMath';
import { drawIsoDetailSprite } from './isoAssetLoader';
import {
    ZONE_SIZES,
    CLUB_NEON_BOUNDS,
    ARCADE_CABINETS,
    CASINO_STATIONS,
    CASINO_DICE_SEATS,
    CASINO_ROULETTE_MATS,
    FOREST_STATIONS,
    FOREST_POND_BOUNDS,
    FOREST_LILYPADS,
    MUSEUM_PEDESTAL_LOCATIONS,
    getPortalsForZone,
    getZoneMapSize,
    isPortalWallGap,
    type PortalDef,
    type WorldZone
} from './stationRegistry';
import { bakeStaticZoneFloor } from './terrainBaker';

export type { WorldZone };

/** Backwards-compatible default constant matching Casino room size */
export const MAP_SIZE = ZONE_SIZES.casino;

export const PLAYER_COLLISION_RADIUS = 0.21;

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
    renderLayer?: 'floor_prop' | 'entity';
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

export type ColliderPrimitive =
    | { id: string; kind: 'circle'; x: number; y: number; r: number }
    | { id: string; kind: 'rrect'; minX: number; maxX: number; minY: number; maxY: number; cr: number };

export interface ZoneCollisionWorld {
    zone: WorldZone;
    size: number;
    colliders: ColliderPrimitive[];
    portals: PortalDef[];
}

// Helper constructors for K1 typed colliders with automatic wall-flush back-edge sealing
function makeWallFlushRRect(
    id: string,
    cx: number,
    cy: number,
    w: number,
    h: number,
    cr: number,
    size: number
): ColliderPrimitive {
    let minX = cx - w / 2;
    let maxX = cx + w / 2;
    let minY = cy - h / 2;
    let maxY = cy + h / 2;
    if (minX <= 1.35) minX = 1.0;
    if (minY <= 1.35) minY = 1.0;
    if (maxX >= size - 1.35) maxX = size - 1.0;
    if (maxY >= size - 1.35) maxY = size - 1.0;
    return { id, kind: 'rrect', minX, maxX, minY, maxY, cr };
}

function makeWallSealedCircle(
    id: string,
    cx: number,
    cy: number,
    r: number,
    size: number
): ColliderPrimitive {
    const nearW = cx - r <= 1.8;
    const nearN = cy - r <= 1.8;
    const nearE = cx + r >= size - 1.8;
    const nearS = cy + r >= size - 1.8;
    if (nearW || nearN || nearE || nearS) {
        return {
            id,
            kind: 'rrect',
            minX: nearW ? 1.0 : cx - r,
            maxX: nearE ? size - 1.0 : cx + r,
            minY: nearN ? 1.0 : cy - r,
            maxY: nearS ? size - 1.0 : cy + r,
            cr: Math.min(r, 0.28)
        };
    }
    return { id, kind: 'circle', x: cx, y: cy, r };
}

// ============================================================================
// ZONE 1: 🎲 HIGH ROLLER CASINO & CLUB NEON (24x24)
// ============================================================================
const CASINO_SIZE = ZONE_SIZES.casino;
export const WORLD_TILES: number[][] = [];
export const COLLISION_MAP: boolean[][] = [];
export const ANIMATED_TILE_COORDS: Array<{ x: number; y: number; type: TileType }> = [];

const diceSeatTileKeys = new Set(CASINO_DICE_SEATS.map((s) => `${s.tile.x},${s.tile.y}`));
const rouletteMatTileKeys = new Set(Object.values(CASINO_ROULETTE_MATS).map((t) => `${t.x},${t.y}`));
const cnDais = CLUB_NEON_BOUNDS.dais;
const cnFloor = CLUB_NEON_BOUNDS.dancefloor;
const cnApron = CLUB_NEON_BOUNDS.apron;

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

        // Raised DJ Dais (y: 1..2, x: 9..14)
        if (x >= cnDais.minX && x <= cnDais.maxX && y >= cnDais.minY && y <= cnDais.maxY) {
            WORLD_TILES[y][x] = TileType.CARPET_TEAL;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // Flush 8x5 (40-tile) Pillar-Free Club Neon LED Dance Floor (x: 8..15, y: 3..7)
        if (x >= cnFloor.minX && x <= cnFloor.maxX && y >= cnFloor.minY && y <= cnFloor.maxY) {
            WORLD_TILES[y][x] = (x + y) % 2 === 0 ? TileType.CHECKER_LIGHT : TileType.CHECKER_DARK;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // Open Club Neon Apron (x: 7..16, y: 3..8)
        if (x >= cnApron.minX && x <= cnApron.maxX && y >= cnApron.minY && y <= cnApron.maxY) {
            WORLD_TILES[y][x] = TileType.CARPET_TEAL;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // Dice seats & Roulette mats
        if (diceSeatTileKeys.has(`${x},${y}`)) {
            WORLD_TILES[y][x] = TileType.DICE_SEAT;
            COLLISION_MAP[y][x] = false;
            continue;
        }
        if (rouletteMatTileKeys.has(`${x},${y}`)) {
            WORLD_TILES[y][x] = TileType.ROULETTE_MAT;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // Grand Unobstructed E-W Portal Boulevard (y: 11..13) & N-S VIP Spine (x: 11..12, y: 9..18)
        if ((y >= 11 && y <= 13) || (x >= 11 && x <= 12 && y >= 9 && y <= 18)) {
            WORLD_TILES[y][x] = TileType.VIP_WALKWAY;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // NW Cocktail Bar & VIP Corner (x: 1..6, y: 1..8)
        if (x <= 6 && y <= 8 && !(x >= 4 && x <= 6 && y >= 7 && y <= 8)) {
            WORLD_TILES[y][x] = x <= 2 && y >= 3 && y <= 8 ? TileType.GOLD_BORDER : TileType.STEEL_GRID;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // NE Retro Arcade Corner (x: 17..22, y: 1..5)
        if (x >= 17 && y <= 5) {
            WORLD_TILES[y][x] = TileType.WOOD_PARQUET;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // West Graffiti Corner (x: 1..3, y: 16..20)
        if (x <= 3 && y >= 16 && y <= 20) {
            WORLD_TILES[y][x] = TileType.WOOD_PARQUET;
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // South Grand Atrium & Fountain Plaza (MARBLE_WHITE / GOLD_BORDER, NO WATER tiles under fountain!)
        if (y >= 19 && x >= 7 && x <= 16) {
            if (x >= 10 && x <= 13 && y >= 19 && y <= 21) {
                WORLD_TILES[y][x] = TileType.GOLD_BORDER;
            } else {
                WORLD_TILES[y][x] = TileType.MARBLE_WHITE;
            }
            COLLISION_MAP[y][x] = false;
            continue;
        }

        // Upper & Lower Casino Felt Pits
        if (
            (x >= 4 && x <= 6 && y >= 7 && y <= 10) ||
            (x >= 17 && x <= 19 && y >= 7 && y <= 10) ||
            (x >= 4 && x <= 6 && y >= 15 && y <= 17) ||
            (x >= 8 && x <= 10 && y >= 15 && y <= 17) ||
            (x >= 14 && x <= 17 && y >= 15 && y <= 17) ||
            (x >= 19 && x <= 21 && y >= 15 && y <= 17)
        ) {
            WORLD_TILES[y][x] = TileType.CASINO_FELT;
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
    // --- CLUB NEON DJ STAGE (flush on North cutaway wall, ZERO VIP pillars!) ---
    {
        id: 'dj-stage',
        type: 'dj_booth',
        x: CASINO_STATIONS.dj.x,
        y: CASINO_STATIONS.dj.y,
        width: 2.0,
        height: 1.0,
        depthOffset: -500,
        solidTiles: [
            { x: 11, y: 1 },
            { x: 12, y: 1 }
        ],
        data: { activeTrack: 1 }
    },
    { id: 'club-speaker-l', type: 'club_speaker', x: 9.5, y: 1.5, width: 0.64, height: 0.64, solidTiles: [{ x: 9, y: 1 }] },
    { id: 'club-speaker-r', type: 'club_speaker', x: 14.5, y: 1.5, width: 0.64, height: 0.64, solidTiles: [{ x: 14, y: 1 }] },

    // --- NW CLUB BAR & VIP SEATING (flush N & W walls, phantom stool removed!) ---
    { id: 'bar-1', type: 'bar_counter', x: 4.5, y: 1.5, width: 1.2, height: 0.84, solidTiles: [{ x: 4, y: 1 }] },
    { id: 'vip-sofa-1', type: 'sofa', x: 1.5, y: 4.5, width: 0.84, height: 0.84, solidTiles: [{ x: 1, y: 4 }] },
    { id: 'vip-sofa-2', type: 'sofa', x: 1.5, y: 7.5, width: 0.84, height: 0.84, solidTiles: [{ x: 1, y: 7 }] },

    // --- NE RETRO ARCADE (3-cabinet flush N-wall row, Δx = 2.7, compact 42px holos!) ---
    {
        id: 'arcade-cabinet-1',
        type: 'arcade_cabinet',
        x: ARCADE_CABINETS.snake.x,
        y: ARCADE_CABINETS.snake.y,
        width: 0.8,
        height: 0.8,
        solidTiles: [{ x: 17, y: 1 }]
    },
    {
        id: 'arcade-cabinet-2',
        type: 'arcade_cabinet',
        x: ARCADE_CABINETS.breaker.x,
        y: ARCADE_CABINETS.breaker.y,
        width: 0.8,
        height: 0.8,
        solidTiles: [
            { x: 19, y: 1 },
            { x: 20, y: 1 }
        ]
    },
    {
        id: 'arcade-cabinet-3',
        type: 'arcade_cabinet',
        x: ARCADE_CABINETS.coin.x,
        y: ARCADE_CABINETS.coin.y,
        width: 0.8,
        height: 0.8,
        solidTiles: [{ x: 22, y: 1 }]
    },

    // --- WEST CUTAWAY WALL GRAFFITI BILLBOARD (parallel to x=0, skew -0.5) ---
    {
        id: 'graffiti-billboard',
        type: 'graffiti_wall',
        x: CASINO_STATIONS.graffiti.x,
        y: CASINO_STATIONS.graffiti.y,
        width: 0.72,
        height: 1.9,
        depthOffset: -590,
        solidTiles: [
            { x: 1, y: 18 },
            { x: 1, y: 19 }
        ]
    },

    // --- UPPER CASINO PITS (100% north of y = 11..13 boulevard!) ---
    {
        id: 'dice-duel-table',
        type: 'dice_table',
        x: CASINO_STATIONS.dice.x,
        y: CASINO_STATIONS.dice.y,
        width: 0.84,
        height: 0.84,
        solidTiles: [{ x: 5, y: 8 }],
        data: { active: true }
    },
    {
        id: 'meme-roulette-wheel',
        type: 'roulette_wheel',
        x: CASINO_STATIONS.roulette.x,
        y: CASINO_STATIONS.roulette.y,
        width: 0.84,
        height: 0.84,
        solidTiles: [{ x: 18, y: 8 }]
    },

    // --- LOWER CASINO PITS (2 full rows south of y = 11..13 boulevard!) ---
    {
        id: 'crash-rocket-terminal',
        type: 'crash_rocket',
        x: CASINO_STATIONS.crash.x,
        y: CASINO_STATIONS.crash.y,
        width: 0.84,
        height: 0.84,
        solidTiles: [{ x: 5, y: 16 }]
    },
    {
        id: 'blackjack-table',
        type: 'blackjack_table',
        x: CASINO_STATIONS.blackjack.x,
        y: CASINO_STATIONS.blackjack.y,
        width: 0.84,
        height: 0.84,
        solidTiles: [{ x: 9, y: 16 }]
    },
    {
        id: 'slot-machine-1',
        type: 'slot_machine',
        x: 15.5,
        y: 16.5,
        width: 0.84,
        height: 0.8,
        solidTiles: [{ x: 15, y: 16 }]
    },
    {
        id: 'slot-machine-2',
        type: 'slot_machine',
        x: 16.5,
        y: 16.5,
        width: 0.84,
        height: 0.8,
        solidTiles: [{ x: 16, y: 16 }]
    },
    {
        id: 'cyber-mines-table',
        type: 'mines_table',
        x: CASINO_STATIONS.mines.x,
        y: CASINO_STATIONS.mines.y,
        width: 0.82,
        height: 0.82,
        solidTiles: [{ x: 20, y: 16 }]
    },

    // --- SOUTH GRAND ATRIUM FOUNTAIN & CORNER PALMS ---
    {
        id: 'central-fountain',
        type: 'fountain',
        x: 12.0,
        y: 20.2,
        width: 1.92,
        height: 1.92,
        solidTiles: [
            { x: 11, y: 19 },
            { x: 12, y: 19 },
            { x: 11, y: 20 },
            { x: 12, y: 20 }
        ]
    },
    { id: 'tree-nw', type: 'palm_tree', x: 1.5, y: 1.5, width: 0.6, height: 0.6, solidTiles: [{ x: 1, y: 1 }] },
    { id: 'tree-sw', type: 'palm_tree', x: 1.5, y: 22.0, width: 0.6, height: 0.6, solidTiles: [{ x: 1, y: 22 }] },
    { id: 'tree-se', type: 'palm_tree', x: 21.8, y: 21.8, width: 0.6, height: 0.6, solidTiles: [{ x: 21, y: 21 }] }
];

// ============================================================================
// ZONE 2: 🌸 SAKURA PARK (20x20)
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

        // Koi Pond (x: 3..7, y: 14..16 -> leaves 2 full south bank rows y: 17..18!)
        if (
            x >= FOREST_POND_BOUNDS.minX &&
            x <= FOREST_POND_BOUNDS.maxX &&
            y >= FOREST_POND_BOUNDS.minY &&
            y <= FOREST_POND_BOUNDS.maxY
        ) {
            FOREST_TILES[y][x] = TileType.WATER;
            FOREST_COLLISION_MAP[y][x] = true;
            continue;
        }

        // Unobstructed Cobblestone Cross-Paths
        if ((y >= 9 && y <= 10 && x >= 1 && x <= 18) || (x >= 9 && x <= 10 && y >= 2 && y <= 17)) {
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

        // NW Sakura Duel Dojo Courtyard
        if (x >= 4 && x <= 7 && y >= 3 && y <= 6) {
            FOREST_TILES[y][x] = TileType.FLOWER_PATCH;
            FOREST_COLLISION_MAP[y][x] = false;
            continue;
        }

        // SE Sky Wish Shrine Sanctuary
        if (x >= 14 && x <= 17 && y >= 14 && y <= 17) {
            FOREST_TILES[y][x] =
                x >= 14 && x <= 16 && y >= 14 && y <= 16 ? TileType.GOLD_BORDER : TileType.FLOWER_PATCH;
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
    // Central Bonfire & Spaced Solid Log Benches (0 road-blocking lamps!)
    {
        id: 'forest-campfire',
        type: 'campfire_pit',
        x: FOREST_STATIONS.campfire.x,
        y: FOREST_STATIONS.campfire.y,
        width: 0.72,
        height: 0.72,
        solidTiles: [{ x: 10, y: 10 }]
    },
    { id: 'forest-bench-nw', type: 'log_bench', x: 7.5, y: 7.5, width: 0.58, height: 0.44, solidTiles: [{ x: 7, y: 7 }] },
    { id: 'forest-bench-ne', type: 'log_bench', x: 12.5, y: 7.5, width: 0.58, height: 0.44, solidTiles: [{ x: 12, y: 7 }] },
    { id: 'forest-bench-sw', type: 'log_bench', x: 7.5, y: 12.5, width: 0.58, height: 0.44, solidTiles: [{ x: 7, y: 12 }] },
    { id: 'forest-bench-se', type: 'log_bench', x: 12.5, y: 12.5, width: 0.58, height: 0.44, solidTiles: [{ x: 12, y: 12 }] },

    // Single Iconic NW Sakura Duel Dojo Courtyard
    {
        id: 'forest-dojo-1',
        type: 'picnic_table',
        x: FOREST_STATIONS.picnic.x,
        y: FOREST_STATIONS.picnic.y,
        width: 0.84,
        height: 0.84,
        solidTiles: [{ x: 5, y: 4 }]
    },

    // NE Sakura Camp Glade
    { id: 'f-tent-1', type: 'camp_tent', x: 16.5, y: 4.5, width: 1.3, height: 0.9, solidTiles: [{ x: 16, y: 4 }] },

    // Koi Pond Pier (Layer 0 floor_prop deck!) & Boat
    {
        id: 'forest-koi-dock',
        type: 'koi_dock',
        x: 8.0,
        y: 15.5,
        width: 1.0,
        height: 1.0,
        renderLayer: 'floor_prop',
        solidTiles: []
    },
    {
        id: 'f-canoe-1',
        type: 'canoe_prop',
        x: 4.8,
        y: 15.4,
        width: 0.8,
        height: 0.8,
        renderLayer: 'floor_prop',
        solidTiles: []
    },

    // SE Sky Wish Shrine Torii Gate
    {
        id: 'forest-firefly-shrine',
        type: 'firefly_shrine',
        x: FOREST_STATIONS.fireflies.x,
        y: FOREST_STATIONS.fireflies.y,
        width: 1.1,
        height: 0.84,
        solidTiles: [{ x: 15, y: 15 }]
    },

    // Habbo Rule #1: Back-wall trees strictly on N/W walls flanking signs!
    { id: 'f-sakura-1', type: 'sakura_tree', x: 1.5, y: 1.5, width: 0.6, height: 0.6, solidTiles: [{ x: 1, y: 1 }] },
    { id: 'f-sakura-2', type: 'sakura_tree', x: 5.5, y: 1.5, width: 0.6, height: 0.6, solidTiles: [{ x: 5, y: 1 }] },
    { id: 'f-sakura-3', type: 'sakura_tree', x: 15.5, y: 1.5, width: 0.6, height: 0.6, solidTiles: [{ x: 15, y: 1 }] },
    { id: 'f-pine-1', type: 'pine_tree', x: 18.5, y: 1.5, width: 0.6, height: 0.6, solidTiles: [{ x: 18, y: 1 }] },
    { id: 'f-pine-2', type: 'pine_tree', x: 1.5, y: 5.5, width: 0.6, height: 0.6, solidTiles: [{ x: 1, y: 5 }] },
    { id: 'f-sakura-4', type: 'sakura_tree', x: 1.5, y: 18.5, width: 0.6, height: 0.6, solidTiles: [{ x: 1, y: 18 }] },

    // Non-blocking decorative rocks & bushes tucked cleanly along pond/edges
    { id: 'f-rock-1', type: 'rock', x: 3.2, y: 13.4, width: 0.5, height: 0.5, renderLayer: 'floor_prop', solidTiles: [] },
    { id: 'f-rock-2', type: 'rock', x: 13.2, y: 17.6, width: 0.5, height: 0.5, renderLayer: 'floor_prop', solidTiles: [] },
    { id: 'f-bush-1', type: 'bush', x: 17.8, y: 8.2, width: 0.4, height: 0.4, solidTiles: [] },
    { id: 'f-bush-2', type: 'bush', x: 9.5, y: 18.2, width: 0.4, height: 0.4, solidTiles: [] }
];

// ============================================================================
// ZONE 3: 🏛️ GRAND ART MUSEUM (22x22, CLOISTER + OPEN-EAST ROTUNDA, ALL 25 SPOTS)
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
        // Royal Velvet East Portal Approach Avenue (y: 9..12, x: 14..20)
        if (y >= 9 && y <= 12 && x >= 14 && x <= 20) {
            MUSEUM_TILES[y][x] = TileType.VIP_WALKWAY;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        // Central Grand Rotunda (x: 6..15, y: 6..15)
        if (x >= 6 && x <= 15 && y >= 6 && y <= 15) {
            MUSEUM_TILES[y][x] =
                x >= 8 && x <= 13 && y >= 8 && y <= 13 && (x + y) % 2 === 0
                    ? TileType.GOLD_BORDER
                    : TileType.MARBLE_WHITE;
            MUSEUM_COLLISION_MAP[y][x] = false;
            continue;
        }
        // Outer Cloister Gallery Promenade
        MUSEUM_TILES[y][x] = TileType.WOOD_PARQUET;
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

export const MUSEUM_OBJECTS: WorldObject[] = MUSEUM_PEDESTAL_LOCATIONS.map((loc) => ({
    id: `museum-spot-${loc.spotNumber}`,
    type: 'museum_pedestal' as const,
    x: loc.x,
    y: loc.y,
    width: 0.74,
    height: 0.74,
    solidTiles: [{ x: Math.floor(loc.x), y: Math.floor(loc.y) }],
    data: { spotNumber: loc.spotNumber, wingName: loc.wingName }
}));

// ============================================================================
// UNIFIED TYPED COLLISION WORLDS (K1)
// ============================================================================
const CASINO_COLLIDERS: ColliderPrimitive[] = [
    makeWallFlushRRect('dj-stage', 12.0, 1.5, 2.0, 0.9, 0.14, CASINO_SIZE),
    makeWallFlushRRect('club-speaker-l', 9.5, 1.5, 0.64, 0.64, 0.14, CASINO_SIZE),
    makeWallFlushRRect('club-speaker-r', 14.5, 1.5, 0.64, 0.64, 0.14, CASINO_SIZE),
    makeWallFlushRRect('bar-1', 4.5, 1.5, 1.2, 0.84, 0.14, CASINO_SIZE),
    makeWallFlushRRect('vip-sofa-1', 1.5, 4.5, 0.84, 0.84, 0.14, CASINO_SIZE),
    makeWallFlushRRect('vip-sofa-2', 1.5, 7.5, 0.84, 0.84, 0.14, CASINO_SIZE),
    makeWallFlushRRect('arcade-cabinet-1', ARCADE_CABINETS.snake.x, ARCADE_CABINETS.snake.y, 0.8, 0.8, 0.14, CASINO_SIZE),
    makeWallFlushRRect('arcade-cabinet-2', ARCADE_CABINETS.breaker.x, ARCADE_CABINETS.breaker.y, 0.8, 0.8, 0.14, CASINO_SIZE),
    makeWallFlushRRect('arcade-cabinet-3', ARCADE_CABINETS.coin.x, ARCADE_CABINETS.coin.y, 0.8, 0.8, 0.14, CASINO_SIZE),
    makeWallFlushRRect('graffiti-billboard', 1.5, 18.5, 0.72, 1.9, 0.14, CASINO_SIZE),
    makeWallFlushRRect('dice-duel-table', 5.5, 8.5, 0.84, 0.84, 0.16, CASINO_SIZE),
    makeWallFlushRRect('meme-roulette-wheel', 18.5, 8.5, 0.84, 0.84, 0.16, CASINO_SIZE),
    makeWallFlushRRect('crash-rocket-terminal', 5.5, 16.0, 0.84, 0.84, 0.16, CASINO_SIZE),
    makeWallFlushRRect('blackjack-table', 9.0, 16.5, 0.84, 0.84, 0.16, CASINO_SIZE),
    // Merged twin slot machines (zero internal seam crack!)
    makeWallFlushRRect('slots-merged', 16.0, 16.5, 1.76, 0.8, 0.16, CASINO_SIZE),
    makeWallFlushRRect('cyber-mines-table', 20.5, 16.5, 0.82, 0.82, 0.16, CASINO_SIZE),
    { id: 'central-fountain', kind: 'circle', x: 12.0, y: 20.2, r: 0.96 },
    makeWallSealedCircle('tree-nw', 1.5, 1.5, 0.3, CASINO_SIZE),
    makeWallSealedCircle('tree-sw', 1.5, 22.0, 0.3, CASINO_SIZE),
    makeWallSealedCircle('tree-se', 21.8, 21.8, 0.3, CASINO_SIZE)
];

const FOREST_COLLIDERS: ColliderPrimitive[] = [
    { id: 'forest-campfire', kind: 'circle', x: 10.0, y: 10.0, r: 0.36 },
    makeWallFlushRRect('forest-bench-nw', 7.5, 7.5, 0.58, 0.44, 0.14, FOREST_SIZE),
    makeWallFlushRRect('forest-bench-ne', 12.5, 7.5, 0.58, 0.44, 0.14, FOREST_SIZE),
    makeWallFlushRRect('forest-bench-sw', 7.5, 12.5, 0.58, 0.44, 0.14, FOREST_SIZE),
    makeWallFlushRRect('forest-bench-se', 12.5, 12.5, 0.58, 0.44, 0.14, FOREST_SIZE),
    makeWallFlushRRect('forest-dojo-1', 5.5, 4.5, 0.84, 0.84, 0.16, FOREST_SIZE),
    makeWallFlushRRect('f-tent-1', 16.5, 4.5, 1.3, 0.9, 0.16, FOREST_SIZE),
    makeWallFlushRRect('forest-firefly-shrine', 15.5, 15.5, 1.1, 0.84, 0.16, FOREST_SIZE),
    {
        id: 'forest-pond',
        kind: 'rrect',
        minX: FOREST_POND_BOUNDS.minX,
        maxX: FOREST_POND_BOUNDS.maxX + 1,
        minY: FOREST_POND_BOUNDS.minY,
        maxY: FOREST_POND_BOUNDS.maxY + 1,
        cr: 0.18
    },
    makeWallSealedCircle('f-sakura-1', 1.5, 1.5, 0.3, FOREST_SIZE),
    makeWallSealedCircle('f-sakura-2', 5.5, 1.5, 0.3, FOREST_SIZE),
    makeWallSealedCircle('f-sakura-3', 15.5, 1.5, 0.3, FOREST_SIZE),
    makeWallSealedCircle('f-pine-1', 18.5, 1.5, 0.3, FOREST_SIZE),
    makeWallSealedCircle('f-pine-2', 1.5, 5.5, 0.3, FOREST_SIZE),
    makeWallSealedCircle('f-sakura-4', 1.5, 18.5, 0.3, FOREST_SIZE)
];

const MUSEUM_COLLIDERS: ColliderPrimitive[] = MUSEUM_PEDESTAL_LOCATIONS.map((loc) =>
    makeWallFlushRRect(`museum-spot-${loc.spotNumber}`, loc.x, loc.y, 0.74, 0.74, 0.14, MUSEUM_SIZE)
);

export const ZONE_COLLISION_WORLDS: Record<WorldZone, ZoneCollisionWorld> = {
    casino: {
        zone: 'casino',
        size: CASINO_SIZE,
        colliders: CASINO_COLLIDERS,
        portals: getPortalsForZone('casino')
    },
    forest: {
        zone: 'forest',
        size: FOREST_SIZE,
        colliders: FOREST_COLLIDERS,
        portals: getPortalsForZone('forest')
    },
    museum: {
        zone: 'museum',
        size: MUSEUM_SIZE,
        colliders: MUSEUM_COLLIDERS,
        portals: getPortalsForZone('museum')
    }
};

export function getZoneCollisionWorld(zone: WorldZone = 'casino'): ZoneCollisionWorld {
    return ZONE_COLLISION_WORLDS[zone] ?? ZONE_COLLISION_WORLDS.casino;
}

function signedDistCircle(px: number, py: number, x: number, y: number, r: number): number {
    return Math.hypot(px - x, py - y) - r;
}

function signedDistRoundedRect(
    px: number,
    py: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    cr: number
): number {
    const r = Math.min(cr, (maxX - minX) / 2, (maxY - minY) / 2);
    const rx = clamp(px, minX + r, maxX - r);
    const ry = clamp(py, minY + r, maxY - r);
    if (px >= minX + r && px <= maxX - r && py >= minY + r && py <= maxY - r) {
        return -Math.min(px - minX, maxX - px, py - minY, maxY - py);
    }
    return Math.hypot(px - rx, py - ry) - r;
}

function isPointInPortalGapY(portals: PortalDef[], edge: 'west' | 'east', py: number): boolean {
    for (let i = 0; i < portals.length; i++) {
        const p = portals[i];
        if (p.wallEdge === edge && py >= p.wallMinY && py <= p.wallMaxY + 1) return true;
    }
    return false;
}

function isInsideWorldBounds(px: number, py: number, world: ZoneCollisionWorld, margin = 0): boolean {
    const inWest = isPointInPortalGapY(world.portals, 'west', py);
    const inEast = isPointInPortalGapY(world.portals, 'east', py);
    const minX = inWest ? 0.2 : 1.0 + margin;
    const maxX = inEast ? world.size - 0.2 : world.size - 1.0 - margin;
    return px >= minX && px <= maxX && py >= 1.0 + margin && py <= world.size - 1.0 - margin;
}

export function minColliderSignedDist(world: ZoneCollisionWorld, px: number, py: number): number {
    const inWest = isPointInPortalGapY(world.portals, 'west', py);
    const inEast = isPointInPortalGapY(world.portals, 'east', py);
    let d = Math.min(py - 1.0, world.size - 1.0 - py);
    if (!inWest) d = Math.min(d, px - 1.0);
    if (!inEast) d = Math.min(d, world.size - 1.0 - px);

    // Rounded portal doorway jambs (cornerR = 0.18) so entering/exiting never snags
    for (let i = 0; i < world.portals.length; i++) {
        const p = world.portals[i];
        const wallX = p.wallEdge === 'west' ? 1.0 : world.size - 1.0;
        const jTop = signedDistCircle(px, py, wallX, p.wallMinY, 0.02);
        const jBot = signedDistCircle(px, py, wallX, p.wallMaxY + 1, 0.02);
        if (jTop < d) d = jTop;
        if (jBot < d) d = jBot;
    }

    const cols = world.colliders;
    for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        const cd =
            c.kind === 'circle'
                ? signedDistCircle(px, py, c.x, c.y, c.r)
                : signedDistRoundedRect(px, py, c.minX, c.maxX, c.minY, c.maxY, c.cr);
        if (cd < d) d = cd;
    }
    return d;
}

export function sweptCircleClear(
    world: ZoneCollisionWorld,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    radius = PLAYER_COLLISION_RADIUS
): boolean {
    const dist = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.ceil(dist * 10));
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        if (minColliderSignedDist(world, ax + (bx - ax) * t, ay + (by - ay) * t) < radius) {
            return false;
        }
    }
    return true;
}

// Populate legacy boolean COLLISION_MAPs cleanly from ZoneCollisionWorld
function syncBooleanCollisionMap(world: ZoneCollisionWorld, map: boolean[][]) {
    for (let y = 1; y < world.size - 1; y++) {
        for (let x = 1; x < world.size - 1; x++) {
            map[y][x] = minColliderSignedDist(world, x + 0.5, y + 0.5) < 0.05;
        }
    }
    for (const p of world.portals) {
        const edgeX = p.wallEdge === 'west' ? 0 : world.size - 1;
        for (let y = p.wallMinY; y <= p.wallMaxY; y++) {
            map[y][edgeX] = false;
        }
    }
}

syncBooleanCollisionMap(ZONE_COLLISION_WORLDS.casino, COLLISION_MAP);
syncBooleanCollisionMap(ZONE_COLLISION_WORLDS.forest, FOREST_COLLISION_MAP);
syncBooleanCollisionMap(ZONE_COLLISION_WORLDS.museum, MUSEUM_COLLISION_MAP);

// ============================================================================
// DISTRICT SUB-ZONES (for 2s arrival ribbon & top-left label)
// ============================================================================
export const ZONES: ZoneTrigger[] = [
    { id: 'zone-nightclub', name: '🪩 Club Neon DJ Stage', minX: 7, maxX: 16, minY: 1, maxY: 8, type: 'nightclub' },
    { id: 'zone-vault', name: '🍸 West VIP Bar & Lounge', minX: 1, maxX: 6, minY: 1, maxY: 8, type: 'vault' },
    { id: 'zone-arcade', name: '🕹️ Retro Arcade', minX: 17, maxX: 22, minY: 1, maxY: 5, type: 'arcade' },
    { id: 'zone-plaza', name: '⛲ Grand Atrium Plaza', minX: 7, maxX: 16, minY: 19, maxY: 22, type: 'plaza' },
    { id: 'zone-casino', name: '🎲 High Roller Casino', minX: 1, maxX: 22, minY: 6, maxY: 22, type: 'casino' }
];

export const FOREST_ZONES: ZoneTrigger[] = [
    { id: 'forest-campfire', name: '🔥 Bonfire Hot-Take Arena', minX: 7, maxX: 13, minY: 7, maxY: 13, type: 'forest' },
    { id: 'forest-picnic-nw', name: '⚔️ Sakura Duel Dojo', minX: 2, maxX: 8, minY: 2, maxY: 7, type: 'forest' },
    { id: 'forest-pond', name: '🏁 Midnight Koi Derby Pond', minX: 2, maxX: 9, minY: 13, maxY: 18, type: 'forest' },
    { id: 'forest-shrine', name: '🏮 Sky Wish Lantern Shrine', minX: 13, maxX: 18, minY: 13, maxY: 18, type: 'forest' }
];

export const MUSEUM_ZONES: ZoneTrigger[] = [
    { id: 'museum-rotunda', name: '🏛️ Grand Rotunda (#18–#25)', minX: 5, maxX: 15, minY: 5, maxY: 16, type: 'museum' },
    { id: 'museum-north', name: '🖼️ North Cloister (#1–#5)', minX: 1, maxX: 20, minY: 1, maxY: 4, type: 'museum' },
    { id: 'museum-west', name: '🧱 West Cloister (#6–#9)', minX: 1, maxX: 4, minY: 4, maxY: 19, type: 'museum' },
    { id: 'museum-south', name: '🎨 South Cloister (#10–#15)', minX: 1, maxX: 20, minY: 17, maxY: 20, type: 'museum' },
    { id: 'museum-east', name: '✨ East Cloister (#16–#17)', minX: 16, maxX: 20, minY: 4, maxY: 18, type: 'museum' }
];

// ============================================================================
// COLLISION & SLIDING (K1+K2: ADAPTIVE SUB-STEPS, MTV & GEOMETRIC ESCAPER)
// ============================================================================
export function isWalkable(
    gx: number,
    gy: number,
    radius = PLAYER_COLLISION_RADIUS,
    zone: WorldZone = 'casino'
): boolean {
    const world = getZoneCollisionWorld(zone);
    if (!isInsideWorldBounds(gx, gy, world, 0)) return false;
    return minColliderSignedDist(world, gx, gy) >= radius - 0.001;
}

function resolveCircleVsPrimitive(
    px: number,
    py: number,
    c: ColliderPrimitive,
    radius: number
): { x: number; y: number } {
    if (c.kind === 'circle') {
        const dx = px - c.x;
        const dy = py - c.y;
        const dist = Math.hypot(dx, dy);
        const minDist = c.r + radius;
        if (dist < minDist) {
            if (dist > 0.0001) {
                const push = minDist - dist;
                return { x: px + (dx / dist) * push, y: py + (dy / dist) * push };
            }
            return { x: px + minDist, y: py };
        }
        return { x: px, y: py };
    }

    const r = Math.min(c.cr, (c.maxX - c.minX) / 2, (c.maxY - c.minY) / 2);
    const rx = clamp(px, c.minX + r, c.maxX - r);
    const ry = clamp(py, c.minY + r, c.maxY - r);
    const dx = px - rx;
    const dy = py - ry;
    const dist = Math.hypot(dx, dy);
    const minDist = r + radius;
    if (dist < minDist) {
        if (dist > 0.0001) {
            const push = minDist - dist;
            return { x: px + (dx / dist) * push, y: py + (dy / dist) * push };
        }
        // Deep inside flat core: push along nearest edge normal
        const dL = px - c.minX;
        const dR = c.maxX - px;
        const dT = py - c.minY;
        const dB = c.maxY - py;
        const m = Math.min(dL, dR, dT, dB);
        if (m === dL) return { x: c.minX - radius, y: py };
        if (m === dR) return { x: c.maxX + radius, y: py };
        if (m === dT) return { x: px, y: c.minY - radius };
        return { x: px, y: c.maxY + radius };
    }
    return { x: px, y: py };
}

export function resolveMoveWithSliding(
    curX: number,
    curY: number,
    deltaX: number,
    deltaY: number,
    radius = PLAYER_COLLISION_RADIUS,
    zone: WorldZone = 'casino'
): { x: number; y: number; moved: boolean; escaped?: boolean } {
    const world = getZoneCollisionWorld(zone);
    const size = world.size;
    let px = curX;
    let py = curY;
    let escaped = false;

    // Geometric-only stuck-escaper (NEVER queries colMap[curTy][curTx] -> zero rubberband!)
    const outOfBounds = !isInsideWorldBounds(px, py, world, 0);
    const deeplyEmbedded = minColliderSignedDist(world, px, py) < -0.02;
    if (outOfBounds || deeplyEmbedded) {
        outer: for (let r = 0.25; r <= 3.0; r += 0.25) {
            for (let k = 0; k < 16; k++) {
                const ang = (k / 16) * Math.PI * 2;
                const cx = clamp(px + Math.cos(ang) * r, 1 + radius, size - 1 - radius);
                const cy = clamp(py + Math.sin(ang) * r, 1 + radius, size - 1 - radius);
                if (isWalkable(cx, cy, radius, zone)) {
                    px = cx;
                    py = cy;
                    escaped = true;
                    break outer;
                }
            }
        }
    }

    const totalDist = Math.hypot(deltaX, deltaY);
    const subSteps = Math.max(1, Math.ceil(totalDist / Math.max(0.05, radius * 0.45)));
    const stepX = deltaX / subSteps;
    const stepY = deltaY / subSteps;

    for (let s = 0; s < subSteps; s++) {
        px += stepX;
        py += stepY;

        for (let pass = 0; pass < 4; pass++) {
            const inWest = isPointInPortalGapY(world.portals, 'west', py);
            const inEast = isPointInPortalGapY(world.portals, 'east', py);
            const minXBound = inWest ? 0.2 : 1.0 + radius;
            const maxXBound = inEast ? size - 0.2 : size - 1.0 - radius;
            px = clamp(px, minXBound, maxXBound);
            py = clamp(py, 1.0 + radius, size - 1.0 - radius);

            // Smooth rounded portal doorway jamb caps
            for (let i = 0; i < world.portals.length; i++) {
                const p = world.portals[i];
                const wallX = p.wallEdge === 'west' ? 1.0 : size - 1.0;
                const topRes = resolveCircleVsPrimitive(
                    px,
                    py,
                    { id: 'jamb-top', kind: 'circle', x: wallX, y: p.wallMinY, r: 0.02 },
                    radius
                );
                px = topRes.x;
                py = topRes.y;
                const botRes = resolveCircleVsPrimitive(
                    px,
                    py,
                    { id: 'jamb-bot', kind: 'circle', x: wallX, y: p.wallMaxY + 1, r: 0.02 },
                    radius
                );
                px = botRes.x;
                py = botRes.y;
            }

            const cols = world.colliders;
            for (let i = 0; i < cols.length; i++) {
                const res = resolveCircleVsPrimitive(px, py, cols[i], radius);
                px = res.x;
                py = res.y;
            }
        }
    }

    const actualMoved = Math.hypot(px - curX, py - curY) > 0.0005;
    return { x: px, y: py, moved: actualMoved, escaped };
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
    const cy = isWater ? sy + 6 : sy;

    // Exact 2:1 isometric expansion seals AA seams against baked static floor diamonds
    ctx.beginPath();
    ctx.moveTo(sx, cy - TILE_HEIGHT / 2 - 0.175);
    ctx.lineTo(sx + TILE_WIDTH / 2 + 0.35, cy);
    ctx.lineTo(sx, cy + TILE_HEIGHT / 2 + 0.175);
    ctx.lineTo(sx - TILE_WIDTH / 2 - 0.35, cy);
    ctx.closePath();

    const sp = CLUB_NEON_BOUNDS.spotlight;
    const isSpotlight = gx >= sp.minX && gx <= sp.maxX && gy >= sp.minY && gy <= sp.maxY;

    switch (type) {
        case TileType.CHECKER_LIGHT: {
            const energy = Math.max(0, Math.min(1, beatEnergy));
            const spotBoost = isSpotlight ? 24 : 0;
            if (neonDropActive) {
                const hue = (timeMs * 0.24 + (gx + gy) * 34) % 360;
                const lit = 48 + energy * 24 + (isSpotlight ? 8 : 0);
                ctx.fillStyle = `hsl(${hue.toFixed(0)}, 96%, ${lit.toFixed(0)}%)`;
                ctx.fill();
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            } else {
                const beat = Math.sin(timeMs / 210 + (gx + gy) * 0.55);
                const boost = energy * 38 + spotBoost;
                const r = Math.min(255, Math.floor(18 + boost * 0.9));
                const g = Math.min(255, Math.floor(190 + 48 * beat + boost));
                const b = Math.min(255, Math.floor(225 + 25 * beat + boost * 0.6));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fill();
                if (isSpotlight) {
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
            }
            break;
        }
        case TileType.CHECKER_DARK: {
            const energy = Math.max(0, Math.min(1, beatEnergy));
            const spotBoost = isSpotlight ? 24 : 0;
            if (neonDropActive) {
                const hue = (timeMs * 0.24 + (gx - gy) * 38 + 180) % 360;
                const lit = 42 + energy * 24 + (isSpotlight ? 8 : 0);
                ctx.fillStyle = `hsl(${hue.toFixed(0)}, 94%, ${lit.toFixed(0)}%)`;
                ctx.fill();
                ctx.strokeStyle = 'rgba(255, 240, 120, 0.4)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            } else {
                const beat = Math.cos(timeMs / 210 + (gx + gy) * 0.55);
                const boost = energy * 42 + spotBoost;
                const r = Math.min(255, Math.floor(198 + 42 * beat + boost));
                const g = Math.min(255, Math.floor(26 + boost * 0.7));
                const b = Math.min(255, Math.floor(165 + 65 * beat + boost * 0.8));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fill();
                if (isSpotlight) {
                    ctx.strokeStyle = 'rgba(255, 230, 255, 0.22)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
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
            const ripR = 7 + wave * 2.5;
            ctx.beginPath();
            ctx.ellipse(sx, cy, ripR, ripR * 0.5, 0, 0, Math.PI);
            ctx.stroke();

            const lily = FOREST_LILYPADS.find((l) => l.x === gx && l.y === gy);
            if (lily) {
                drawIsoDetailSprite(
                    ctx,
                    lily.kind,
                    sx,
                    cy,
                    lily.kind === 'lily_large' ? 1.0 : 0.95,
                    lily.kind === 'lily_large' ? wave * 1.1 : -wave,
                    lily.kind === 'lily_large' ? 0 : 1
                );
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
            ctx.ellipse(sx, cy, 12, 6, 0, 0, Math.PI * 2);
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
            ctx.save();
            ctx.transform(1, 0.5, -1, 0.5, sx, cy);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#a7ffeb';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(gx === 0 ? '← CASINO' : 'PARK →', 0, 0);
            ctx.restore();
            break;
        }
        case TileType.MUSEUM_PORTAL: {
            const pulse = 0.65 + 0.35 * Math.sin(timeMs / 220);
            ctx.fillStyle = '#24123b';
            ctx.fill();
            ctx.strokeStyle = `rgba(255, 215, 0, ${0.92 * pulse})`;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.save();
            ctx.transform(1, 0.5, -1, 0.5, sx, cy);
            ctx.font = 'bold 8px monospace';
            ctx.fillStyle = '#ffe57f';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(gx === 0 ? '← MUSEUM' : 'CASINO →', 0, 0);
            ctx.restore();
            break;
        }
        default:
            break;
    }

    ctx.restore();
}

export class StaticFloorCache {
    public canvas: HTMLCanvasElement | null = null;
    public zone: WorldZone | null = null;
    public originX = 0;
    public originY = 0;
    public width = 0;
    public height = 0;
    public scale = 1;

    public build(zone: WorldZone = 'casino', cacheDpr = 1) {
        this.dispose();
        const tiles = zone === 'forest' ? FOREST_TILES : zone === 'museum' ? MUSEUM_TILES : WORLD_TILES;
        const colliders = getZoneCollisionWorld(zone).colliders;
        const baked = bakeStaticZoneFloor(zone, tiles, colliders, cacheDpr);
        if (!baked) return;
        this.canvas = baked.canvas;
        this.zone = zone;
        this.originX = baked.originX;
        this.originY = baked.originY;
        this.width = baked.width;
        this.height = baked.height;
        this.scale = baked.scale;
    }

    public dispose() {
        if (this.canvas) {
            this.canvas.width = 0;
            this.canvas.height = 0;
            this.canvas = null;
        }
        this.zone = null;
        this.width = 0;
        this.height = 0;
        this.scale = 1;
    }
}
