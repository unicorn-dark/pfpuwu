// src/lib/game/activities/clubStreamTypes.ts
/**
 * Types-only module for Club Neon Live Link DJ (YouTube / SoundCloud / Spotify).
 * Compiles to 0 B runtime JS. Zero database tables required.
 */

export type StreamProvider = 'youtube' | 'soundcloud' | 'spotify';

export interface ClubStreamTrack {
    uid: string;
    provider: StreamProvider;
    mediaId: string;
    canonicalUrl: string;
    title: string;
    author: string;
    thumbnailUrl?: string;
    addedBy: string;
    addedById: string;
    durationSec?: number;
}

export interface ClubStreamState {
    active: ClubStreamTrack | null;
    isPlaying: boolean;
    posSec: number;
    updatedAtMs: number;
    queue: ClubStreamTrack[];
}

export function createEmptyStreamState(): ClubStreamState {
    return {
        active: null,
        isPlaying: false,
        posSec: 0,
        updatedAtMs: 0,
        queue: []
    };
}
