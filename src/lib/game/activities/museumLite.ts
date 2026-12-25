// src/lib/game/activities/museumLite.ts
/**
 * Lightweight (~1 KB) Museum metadata, types, and pure guards used by UwUWorldApp
 * so the 96 KB 3D Voxel Renderer & Vault Engine (`museumArt.ts`) stays 100% lazy-loaded
 * until the player actually enters the Museum zone or opens the Museum Studio.
 */

export const MUSEUM_CURATOR_ADMIN = '0xsha3';
export const MUSEUM_SPOT_COUNT = 25;
export const MUSEUM_GALLERY_FEE = 250;
export const VOXEL_GRID_SIZE = 16;

export type BrickMaterial = 'lego' | 'smooth' | 'neon' | 'glass' | 'gold';
export type BrickShape = 'block' | 'slope_n' | 'slope_e' | 'slope_s' | 'slope_w' | 'cylinder';
export type LegoPieceType = '1x1' | '1x2' | '2x2' | '2x4' | 'slope' | 'cylinder';
export type FrameStyle = 'gold' | 'obsidian' | 'neon' | 'frameless';

export interface VoxelBrick {
    x: number; // 0..15
    y: number; // 0..15
    z: number; // 0..15
    color: string;
    material?: BrickMaterial;
    shape?: BrickShape;
}

export interface ArtworkItem {
    id: string;
    artType: '2d' | '3d';
    title: string;
    description?: string;
    artistId: string;
    artistUsername: string;
    artistDisplayName: string;
    artistAvatarUrl: string;
    signatureDataUrl?: string | null;
    frameStyle: FrameStyle;
    imageDataUrl: string;
    voxels?: VoxelBrick[];
    gridSize?: number;
    likes: string[];
    submissionStatus?: 'vault' | 'pending_review' | 'exhibited';
    createdAt: string;
    updatedAt: string;
}

export interface MuseumStateSnapshot {
    spots: Record<number, ArtworkItem>;
    pendingQueue: ArtworkItem[];
    artworksById: Record<string, ArtworkItem>;
}

export function cleanMuseumUsername(u?: string | null): string {
    return (u || '').trim().replace(/^@/, '').toLowerCase();
}

export function isMuseumCuratorAdmin(username?: string | null): boolean {
    return cleanMuseumUsername(username) === MUSEUM_CURATOR_ADMIN;
}

export function createEmptyMuseumState(): MuseumStateSnapshot {
    return {
        spots: {},
        pendingQueue: [],
        artworksById: {}
    };
}

export function isValidArtworkItem(item: any): boolean {
    if (!item || typeof item !== 'object' || !item.id) return false;
    const cleanUser = cleanMuseumUsername(item.artistUsername);
    if (!cleanUser || cleanUser === 'artist') return false;
    const has3DVoxels =
        item.artType === '3d' && Array.isArray(item.voxels) && item.voxels.length > 0;
    const url = typeof item.imageDataUrl === 'string' ? item.imageDataUrl.trim() : '';
    const has2DImage =
        (url.startsWith('data:image/') && url.length > 100) ||
        url.startsWith('https://') ||
        url.startsWith('/assets/');
    return has3DVoxels || has2DImage;
}
