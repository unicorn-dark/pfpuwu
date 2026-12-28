// src/lib/game/audio/clubStreamPersistence.ts
/**
 * 100% lazy-loaded persistence layer for Club Neon Live Link DJ (0 B in world_entry_js).
 * - Day-1 zero-migration baseline: `localStorage` mirror with explicit stopped tombstone
 *   so same-browser zone hops & reloads resume seamlessly without resurrecting stopped tracks.
 * - Optional server durability: calls SECURITY DEFINER RPCs (`club_stream_mutate` /
 *   `club_stream_read`) backed by dedicated 1-row `public.club_stream_state` (16 KB forever).
 *   One-shot circuit breaker disables RPC calls silently on 42883 / PGRST202 / 404.
 *   Never touches `uwu_graffiti_wall`.
 */

import { supabase } from '$lib/supabaseClient';
import type { ClubStreamState, ClubStreamTrack } from '../activities/clubStreamTypes';

export const LOCAL_STREAM_MIRROR_KEY = 'pfpuwu_club_stream_v1';
const DEFAULT_UNKNOWN_DURATION_SEC = 420; // 7 min fallback cap when iframe hasn't reported duration yet
const PAUSED_EXPIRE_MS = 20 * 60 * 1000; // 20 min max paused resume TTL

export interface PersistedStreamPayload {
    active: ClubStreamTrack | null;
    queue: ClubStreamTrack[];
    isPlaying: boolean;
    posSec: number;
    stopped?: boolean;
}

export interface PersistedStreamRecord {
    ep: number;
    djId: string;
    djUser: string;
    savedAtMs: number;
    state: PersistedStreamPayload;
}

export interface RestoredStreamResult {
    ep: number;
    djId: string;
    djUser: string;
    state: ClubStreamState;
}

let rpcAvailable = true;
let writeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

export function resetStreamRpcCircuitBreakerForTest(): void {
    rpcAvailable = true;
}

function isMissingRpcError(error: { code?: string; message?: string; status?: number } | null | undefined): boolean {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '').toLowerCase();
    return (
        code === '42883' ||
        code === 'PGRST202' ||
        error.status === 404 ||
        msg.includes('could not find the function') ||
        msg.includes('club_stream_')
    );
}

/**
 * Mathematically fast-forwards `posSec + elapsedSec` across active + queued tracks.
 * Returns null if playback was stopped, paused too long, or all tracks finished.
 */
export function fastForwardStreamPayload(
    payload: PersistedStreamPayload | null | undefined,
    elapsedSec: number,
    nowMs: number
): ClubStreamState | null {
    if (!payload || payload.stopped || !payload.active) return null;
    const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);

    if (!payload.isPlaying) {
        if (safeElapsed * 1000 > PAUSED_EXPIRE_MS) return null;
        return {
            active: { ...payload.active },
            isPlaying: false,
            posSec: Math.max(0, Number.isFinite(payload.posSec) ? payload.posSec : 0),
            updatedAtMs: nowMs,
            queue: Array.isArray(payload.queue) ? payload.queue.map((t) => ({ ...t })) : []
        };
    }

    let remaining = Math.max(0, Number.isFinite(payload.posSec) ? payload.posSec : 0) + safeElapsed;
    const chain: ClubStreamTrack[] = [
        payload.active,
        ...(Array.isArray(payload.queue) ? payload.queue : [])
    ];

    for (let i = 0; i < chain.length; i++) {
        const tr = chain[i];
        const dur =
            typeof tr.durationSec === 'number' && Number.isFinite(tr.durationSec) && tr.durationSec > 0
                ? tr.durationSec
                : DEFAULT_UNKNOWN_DURATION_SEC;
        if (remaining < dur - 2) {
            return {
                active: { ...tr },
                isPlaying: true,
                posSec: remaining,
                updatedAtMs: nowMs,
                queue: chain.slice(i + 1).map((t) => ({ ...t }))
            };
        }
        remaining -= dur;
    }

    return null;
}

export function saveLocalStreamMirror(
    state: ClubStreamState,
    ep: number,
    djId: string,
    djUser: string,
    stopped = false,
    nowMs = Date.now()
): void {
    if (typeof window === 'undefined') return;
    try {
        const record: PersistedStreamRecord = {
            ep,
            djId,
            djUser,
            savedAtMs: nowMs,
            state: stopped || !state.active
                ? {
                      active: null,
                      queue: [],
                      isPlaying: false,
                      posSec: 0,
                      stopped: true
                  }
                : {
                      active: { ...state.active },
                      queue: state.queue.slice(0, 8).map((t) => ({ ...t })),
                      isPlaying: state.isPlaying,
                      posSec: Math.max(0, Number.isFinite(state.posSec) ? state.posSec : 0),
                      stopped: false
                  }
        };
        window.localStorage.setItem(LOCAL_STREAM_MIRROR_KEY, JSON.stringify(record));
    } catch {}
}

export function loadLocalStreamMirror(nowMs = Date.now()): {
    result: RestoredStreamResult | null;
    stoppedEp: number;
} {
    if (typeof window === 'undefined') return { result: null, stoppedEp: 0 };
    try {
        const raw = window.localStorage.getItem(LOCAL_STREAM_MIRROR_KEY);
        if (!raw) return { result: null, stoppedEp: 0 };
        const rec = JSON.parse(raw) as PersistedStreamRecord;
        if (!rec || typeof rec !== 'object' || !rec.state) return { result: null, stoppedEp: 0 };
        if (rec.state.stopped || !rec.state.active) {
            return { result: null, stoppedEp: Number(rec.ep) || 0 };
        }
        const elapsedSec = Math.max(0, (nowMs - (Number(rec.savedAtMs) || nowMs)) / 1000);
        const restored = fastForwardStreamPayload(rec.state, elapsedSec, nowMs);
        if (!restored) return { result: null, stoppedEp: Number(rec.ep) || 0 };
        return {
            result: {
                ep: Number(rec.ep) || 1,
                djId: String(rec.djId || ''),
                djUser: String(rec.djUser || 'Club Neon'),
                state: restored
            },
            stoppedEp: 0
        };
    } catch {
        return { result: null, stoppedEp: 0 };
    }
}

async function sendRemoteMutate(
    op: 'play' | 'state' | 'queue' | 'stop' | 'duration',
    ep: number,
    djUser: string,
    payload: PersistedStreamPayload
): Promise<void> {
    if (!rpcAvailable) return;
    try {
        const { error } = await supabase.rpc('club_stream_mutate', {
            p_op: op,
            p_ep: Math.max(0, Math.round(ep)),
            p_dj_user: djUser || 'Club Neon',
            p_state: payload
        });
        if (error && isMissingRpcError(error)) {
            rpcAvailable = false;
        }
    } catch {
        // Silent best-effort persistence
    }
}

export function saveClubStreamRemote(
    op: 'play' | 'state' | 'queue' | 'stop' | 'duration',
    ep: number,
    djUser: string,
    state: ClubStreamState,
    stopped = false
): void {
    const payload: PersistedStreamPayload =
        stopped || !state.active
            ? { active: null, queue: [], isPlaying: false, posSec: 0, stopped: true }
            : {
                  active: { ...state.active },
                  queue: state.queue.slice(0, 8).map((t) => ({ ...t })),
                  isPlaying: state.isPlaying,
                  posSec: Math.max(0, Number.isFinite(state.posSec) ? state.posSec : 0),
                  stopped: false
              };

    if (op === 'queue' || op === 'duration') {
        if (writeDebounceTimer !== null) clearTimeout(writeDebounceTimer);
        writeDebounceTimer = setTimeout(() => {
            writeDebounceTimer = null;
            void sendRemoteMutate(op, ep, djUser, payload);
        }, 300);
        return;
    }
    if (writeDebounceTimer !== null) {
        clearTimeout(writeDebounceTimer);
        writeDebounceTimer = null;
    }
    void sendRemoteMutate(op, ep, djUser, payload);
}

export async function loadClubStreamRemote(nowMs = Date.now()): Promise<RestoredStreamResult | null> {
    if (rpcAvailable) {
        try {
            const { data, error } = await supabase.rpc('club_stream_read');
            if (error) {
                if (isMissingRpcError(error)) {
                    rpcAvailable = false;
                }
            } else if (data && typeof data === 'object') {
                const d = data as Record<string, unknown>;
                const st = d.state as PersistedStreamPayload | undefined;
                if (!st || st.stopped || !st.active) {
                    // Server says stopped/empty — honor tombstone over local mirror!
                    return null;
                }
                const elapsedSec = Math.max(0, Number(d.elapsedSec ?? d.elapsed_sec ?? 0));
                const restored = fastForwardStreamPayload(st, elapsedSec, nowMs);
                if (!restored) return null;
                return {
                    ep: Math.max(1, Number(d.ep) || 1),
                    djId: String(d.djId ?? d.dj_id ?? ''),
                    djUser: String(d.djUser ?? d.dj_user ?? 'Club Neon'),
                    state: restored
                };
            }
        } catch {}
    }

    // Zero-migration fallback: localStorage mirror with stopped tombstone
    return loadLocalStreamMirror(nowMs).result;
}
