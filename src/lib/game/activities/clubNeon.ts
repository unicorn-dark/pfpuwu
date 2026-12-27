// src/lib/game/activities/clubNeon.ts
/**
 * Pure, zero-dependency rules, catalog, queue helpers, hype math, and
 * dancefloor bounds for Club Neon DJ.
 */

import { CLUB_NEON_BOUNDS } from '../isometric/stationRegistry';
import type { GrooveboxPunchFxId, GrooveboxWireSnap2, GrooveboxWireSnapshot } from './grooveboxModel';
import type { ClubStreamTrack } from './clubStreamTypes';

export const NEON_DROP_COST = 250;
export const NEON_DROP_DURATION_MS = 15_000;
export const DJ_TIP_AMOUNT = 50;
export const CLUB_PAD_COOLDOWN_MS = 350;
export const CLUB_HYPE_COOLDOWN_MS = 1_500;
export const CLUB_QUEUE_MAX = 3;
export const HYPE_MAX = 100;
export const HYPE_DECAY_PER_SEC = 2.2;

export type ClubPadId = 'airhorn' | 'drop' | 'laser' | 'rewind' | 'crowd' | 'clap';

export interface ClubPadDef {
    id: ClubPadId;
    key: string;
    icon: string;
    label: string;
    color: string;
    hypeBoost: number;
}

export const CLUB_SOUND_PADS: readonly ClubPadDef[] = [
    { id: 'airhorn', key: '1', icon: '📯', label: 'Airhorn', color: '#ff00aa', hypeBoost: 8 },
    { id: 'drop', key: '2', icon: '💥', label: 'Sub Drop', color: '#00ffff', hypeBoost: 12 },
    { id: 'laser', key: '3', icon: '⚡', label: 'Laser Zap', color: '#a855f7', hypeBoost: 7 },
    { id: 'rewind', key: '4', icon: '💿', label: 'Spinback', color: '#f59e0b', hypeBoost: 10 },
    { id: 'crowd', key: '5', icon: '🗣️', label: 'Crowd Hey!', color: '#22c55e', hypeBoost: 9 },
    { id: 'clap', key: '6', icon: '👏', label: '808 Clap', color: '#fb7185', hypeBoost: 5 }
] as const;

export const CLUB_HYPE_EMOJIS = ['🔥', '🪩', '⚡', '🙌', '💜', '✨'] as const;

export type ClubFxEvent =
    | { kind: 'pad'; padId: ClubPadId; user: string; ts: number }
    | { kind: 'neon_drop'; user: string; trackId: number; durationMs: number; ts: number }
    | { kind: 'hype'; user: string; emoji: string; ts: number }
    | { kind: 'filter'; filterNorm: number; tempoRatio: number; user: string; ts: number }
    | { kind: 'queue_sync'; queue: number[]; djUser: string; ts: number }
    | {
          kind: 'gb_snap';
          djId: string;
          djUser: string;
          ep: number;
          beat: number;
          snap: GrooveboxWireSnapshot;
          ts: number;
      }
    | {
          kind: 'gb_snap2';
          djId: string;
          djUser: string;
          ep: number;
          ts: number;
          s: GrooveboxWireSnap2;
      }
    | {
          kind: 'gb_beat';
          djId: string;
          ep: number;
          bar: number;
          step: number;
          rev: number;
          ts: number;
      }
    | { kind: 'gb_stop'; djId: string; ep: number; ts: number }
    | { kind: 'gb_fx'; djId: string; ep?: number; fx: GrooveboxPunchFxId | null; ts: number }
    | { kind: 'gb_sync_req'; requesterId: string; v?: 1 | 2; ts: number }
    | { kind: 'dj_lease_release'; djId: string; ep: number; ts: number }
    | {
          kind: 'stream_play';
          djId: string;
          djUser: string;
          ep: number;
          track: ClubStreamTrack;
          posSec: number;
          isPlaying: boolean;
          queue: ClubStreamTrack[];
          ts: number;
      }
    | {
          kind: 'stream_state';
          djId: string;
          ep: number;
          uid: string;
          posSec: number;
          isPlaying: boolean;
          ts: number;
      }
    | { kind: 'stream_queue'; user: string; queue: ClubStreamTrack[]; ts: number }
    | { kind: 'stream_stop'; djId: string; ep: number; ts: number };

export function getClubPadDef(padId: ClubPadId): ClubPadDef {
    return CLUB_SOUND_PADS.find((p) => p.id === padId) || CLUB_SOUND_PADS[0];
}

export function enqueueTrack(
    queue: number[],
    trackId: number,
    maxLen = CLUB_QUEUE_MAX
): number[] {
    if (!Number.isFinite(trackId) || maxLen <= 0) return queue;
    if (queue.length > 0 && queue[queue.length - 1] === trackId) {
        return queue;
    }
    return [...queue, trackId].slice(0, maxLen);
}

export function removeQueuedTrack(queue: number[], index: number): number[] {
    if (index < 0 || index >= queue.length) return queue;
    return queue.filter((_, i) => i !== index);
}

export function dequeueNextTrack(queue: number[]): {
    nextTrackId: number | null;
    remaining: number[];
} {
    if (queue.length === 0) return { nextTrackId: null, remaining: [] };
    return { nextTrackId: queue[0], remaining: queue.slice(1) };
}

export function applyHypeBoost(current: number, delta: number): number {
    if (!Number.isFinite(current)) current = 0;
    if (!Number.isFinite(delta)) delta = 0;
    return Math.max(0, Math.min(HYPE_MAX, current + delta));
}

export function decayHype(
    current: number,
    dtSec: number,
    activeDancers = 0,
    neonDropActive = false
): number {
    const dt = Math.max(0, Number.isFinite(dtSec) ? dtSec : 0);
    let next = Number.isFinite(current) ? current : 0;

    if (activeDancers > 0) {
        next += activeDancers * 1.4 * dt;
    } else {
        next -= HYPE_DECAY_PER_SEC * dt;
    }

    if (neonDropActive) {
        next = Math.max(85, next);
    }

    return Math.max(0, Math.min(HYPE_MAX, next));
}

export function isNeonDropActive(endsAtMs: number, nowMs = Date.now()): boolean {
    return Number.isFinite(endsAtMs) && endsAtMs > nowMs;
}

export function getNeonDropRemainingSec(endsAtMs: number, nowMs = Date.now()): number {
    if (!isNeonDropActive(endsAtMs, nowMs)) return 0;
    return Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
}

export function clampFilterNorm(norm: number): number {
    if (!Number.isFinite(norm)) return 0;
    return Math.max(-1, Math.min(1, norm));
}

export function clampTempoRatio(ratio: number): number {
    if (!Number.isFinite(ratio)) return 1;
    return Math.max(0.9, Math.min(1.15, ratio));
}

export function isPointOnDancefloor(x: number, y: number): boolean {
    const z = CLUB_NEON_BOUNDS.activeZone;
    return x >= z.minX && x <= z.maxX && y >= z.minY && y <= z.maxY;
}
