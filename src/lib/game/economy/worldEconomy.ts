// src/lib/game/economy/worldEconomy.ts
/**
 * UwU World Economy, 24h Daily Reward, Win/Loss Stats, Leaderboard, Persistent Graffiti Wall & P2P $UWU Transfer Manager
 * Synchronizes with Supabase (`public.uwu_world_players`, `public.uwu_transfers`, `public.uwu_graffiti_wall`)
 * with automatic localStorage + Realtime broadcast fallback.
 */

import { supabase } from '$lib/supabaseClient';
import { toCompactAvatarUrl } from '$lib/utils/avatar';

export const DAILY_REWARD_AMOUNT = 1000;
export const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface PlayerEconomyStats {
    user_id: string;
    x_username: string;
    display_name?: string;
    avatar_url: string;
    chips: number;
    wins: number;
    losses: number;
    net_profit: number;
    high_score: number;
    last_daily_claim: string | null;
    updated_at: string;
    isOnline?: boolean;
}

export interface UwuTransferRecord {
    id?: number;
    sender_id: string;
    sender_username: string;
    recipient_username: string;
    amount: number;
    note: string;
    created_at: string;
}

const LOCAL_STATS_KEY = 'pfpuwu_world_economy_v2';
const LOCAL_LEADERBOARD_CACHE_KEY = 'pfpuwu_world_leaderboard_cache_v2';
const LOCAL_TRANSFERS_KEY = 'pfpuwu_world_transfers_v2';
const LOCAL_GRAFFITI_KEY = 'pfpuwu_world_graffiti_dataurl_v2';

/**
 * Validates that a player identity belongs to an authenticated X user (never an anon/random guest)
 */
export function isAuthenticatedWorldUser(userId?: string | null, username?: string | null): boolean {
    if (!userId || !username) return false;
    const cleanId = userId.trim();
    const cleanUser = username.trim().replace(/^@/, '').toLowerCase();
    if (!cleanId || !cleanUser) return false;
    if (
        cleanId.startsWith('user_') ||
        cleanId.startsWith('visitor-') ||
        cleanId.startsWith('anon') ||
        cleanId.startsWith('dev-')
    ) {
        return false;
    }
    if (/^anon\d*$/i.test(cleanUser) || /^guest\d*$/i.test(cleanUser)) {
        return false;
    }
    return true;
}

/**
 * Synchronously reads any cached localStorage Graffiti Wall PNG data URL for instant frame-1 paint.
 */
export function readCachedLocalGraffitiWall(): string | null {
    if (typeof window === 'undefined') return null;
    try {
        const cached = localStorage.getItem(LOCAL_GRAFFITI_KEY);
        return cached && cached.startsWith('data:image/') ? cached : null;
    } catch {
        return null;
    }
}

/**
 * Loads saved 48x32 Graffiti Wall PNG data URL from Supabase (source of truth) or localStorage fallback
 */
export async function loadSavedGraffitiWall(): Promise<string | null> {
    const localUrl = readCachedLocalGraffitiWall();

    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels, updated_at')
            .eq('id', 'main')
            .maybeSingle();

        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const remoteDataUrl =
                typeof p === 'string'
                    ? p
                    : typeof p?.data_url === 'string'
                      ? p.data_url
                      : typeof p?.dataUrl === 'string'
                        ? p.dataUrl
                        : null;
            if (remoteDataUrl && remoteDataUrl.startsWith('data:image/')) {
                if (typeof window !== 'undefined') {
                    try {
                        localStorage.setItem(LOCAL_GRAFFITI_KEY, remoteDataUrl);
                    } catch {}
                }
                return remoteDataUrl;
            }
        }
    } catch {}

    return localUrl;
}

/**
 * Saves 48x32 Graffiti Wall PNG data URL to localStorage and Supabase (`pixels` JSONB column).
 * Strictly blocks unauthenticated/anon saves so anon sessions can never overwrite the global wall.
 */
export async function saveGraffitiWallState(dataUrl: string, username = ''): Promise<void> {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) return;
    const cleanUser = username.trim().replace(/^@/, '').toLowerCase();
    if (!cleanUser || /^anon\d*$/i.test(cleanUser)) return;

    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_GRAFFITI_KEY, dataUrl);
        } catch {}
    }

    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: 'main',
                pixels: { data_url: dataUrl },
                updated_by: cleanUser,
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}
}

export function formatCooldownRemaining(ms: number): string {
    if (ms <= 0) return 'Ready!';
    const totalSec = Math.ceil(ms / 1000);
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hours > 0) {
        return `${hours}h ${mins}m`;
    }
    if (mins > 0) {
        return `${mins}m ${secs}s`;
    }
    return `${secs}s`;
}

export function getDailyRewardStatus(lastClaimIso: string | null): {
    canClaim: boolean;
    remainingMs: number;
    formattedRemaining: string;
} {
    if (!lastClaimIso) {
        return { canClaim: true, remainingMs: 0, formattedRemaining: 'Ready!' };
    }
    const lastTs = new Date(lastClaimIso).getTime();
    if (isNaN(lastTs)) {
        return { canClaim: true, remainingMs: 0, formattedRemaining: 'Ready!' };
    }
    const elapsed = Date.now() - lastTs;
    const remainingMs = Math.max(0, DAILY_COOLDOWN_MS - elapsed);
    return {
        canClaim: remainingMs === 0,
        remainingMs,
        formattedRemaining: formatCooldownRemaining(remainingMs)
    };
}

export async function loadOrInitPlayerStats(
    userId: string,
    username: string,
    avatarUrl: string,
    displayName?: string
): Promise<PlayerEconomyStats> {
    const cleanUser = username.replace(/^@/, '').toLowerCase() || 'anon';
    const nowIso = new Date().toISOString();

    let stats: PlayerEconomyStats = {
        user_id: userId,
        x_username: cleanUser,
        display_name: displayName || cleanUser,
        avatar_url: avatarUrl || '/unicorn.png',
        chips: 2500,
        wins: 0,
        losses: 0,
        net_profit: 0,
        high_score: 0,
        last_daily_claim: null,
        updated_at: nowIso
    };

    // Strictly block unauthenticated / anon identities from touching localStorage or Supabase DB
    if (!isAuthenticatedWorldUser(userId, cleanUser)) {
        return stats;
    }

    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_STATS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.user_id === userId && typeof parsed.chips === 'number') {
                    stats = {
                        ...stats,
                        chips: Math.max(0, parsed.chips),
                        wins: parsed.wins || 0,
                        losses: parsed.losses || 0,
                        net_profit: parsed.net_profit || 0,
                        high_score: parsed.high_score || 0,
                        last_daily_claim: parsed.last_daily_claim || null
                    };
                }
            }
        } catch {}
    }

    try {
        const { data: existing, error } = await supabase
            .from('uwu_world_players')
            .select('user_id, x_username, display_name, avatar_url, chips, wins, losses, net_profit, high_score, last_daily_claim, updated_at')
            .eq('user_id', userId)
            .maybeSingle();

        const compactAvatar = toCompactAvatarUrl(avatarUrl || existing?.avatar_url);

        if (!error && existing) {
            stats = {
                user_id: userId,
                x_username: cleanUser,
                display_name: displayName || existing.display_name || cleanUser,
                avatar_url: avatarUrl && !avatarUrl.startsWith('data:image/') ? avatarUrl : compactAvatar,
                chips: Number(existing.chips ?? stats.chips),
                wins: Number(existing.wins ?? stats.wins),
                losses: Number(existing.losses ?? stats.losses),
                net_profit: Number(existing.net_profit ?? stats.net_profit),
                high_score: Math.max(Number(existing.high_score ?? 0), stats.high_score),
                last_daily_claim: existing.last_daily_claim || stats.last_daily_claim,
                updated_at: nowIso
            };
            // Scrub legacy base64 avatar_url in DB if present
            if (existing.avatar_url && existing.avatar_url.startsWith('data:image/')) {
                await supabase
                    .from('uwu_world_players')
                    .update({ avatar_url: compactAvatar, updated_at: nowIso })
                    .eq('user_id', userId);
            }
        } else if (!error && !existing) {
            await supabase.from('uwu_world_players').upsert(
                {
                    user_id: stats.user_id,
                    x_username: stats.x_username,
                    display_name: stats.display_name,
                    avatar_url: compactAvatar,
                    chips: stats.chips,
                    wins: stats.wins,
                    losses: stats.losses,
                    net_profit: stats.net_profit,
                    high_score: stats.high_score,
                    last_daily_claim: stats.last_daily_claim,
                    updated_at: nowIso
                },
                { onConflict: 'user_id', ignoreDuplicates: true }
            );
        }
    } catch {}

    saveLocalPlayerStats(stats);
    return stats;
}

export function saveLocalPlayerStats(stats: PlayerEconomyStats) {
    if (typeof window === 'undefined') return;
    if (!isAuthenticatedWorldUser(stats.user_id, stats.x_username)) return;
    try {
        localStorage.setItem(LOCAL_STATS_KEY, JSON.stringify(stats));
        localStorage.setItem('pfpuwu_world_chips_v1', String(stats.chips));
        upsertPlayerInLocalLeaderboardCache(stats);
        window.dispatchEvent(new CustomEvent('uwu-stats-updated', { detail: stats }));
    } catch {}
}

function isMissingFunctionRpcError(
    error: { code?: string; message?: string } | null | undefined,
    fnName: string
): boolean {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '').toLowerCase();
    return (
        code === '42883' ||
        code === 'PGRST202' ||
        msg.includes('could not find the function') ||
        msg.includes(fnName.toLowerCase())
    );
}

/**
 * B6-sql: Atomic solo outcome delta via `record_solo_delta` RPC (clamped [-50000, 1250000] with `p_outcome`).
 * Never clobbers concurrent P2P transfers or Dojo escrow payouts; falls back to legacy upsert ONLY if RPC is not yet migrated.
 */
export async function recordSoloOutcomeRpc(
    localSnap: PlayerEconomyStats,
    chipDelta: number,
    outcome: 'win' | 'loss' | 'neutral',
    highScore = 0
): Promise<{ ok: boolean; stats: PlayerEconomyStats; usedFallback?: boolean }> {
    if (!isAuthenticatedWorldUser(localSnap.user_id, localSnap.x_username)) {
        return { ok: false, stats: localSnap };
    }
    saveLocalPlayerStats(localSnap);

    try {
        const { data, error } = await supabase.rpc('record_solo_delta', {
            p_delta: Math.round(chipDelta),
            p_is_win: outcome === 'win' ? true : outcome === 'loss' ? false : null,
            p_high_score: Math.max(0, Math.round(highScore)),
            p_outcome: outcome
        });

        if (!error && data && (data as any).ok === true) {
            const res = data as {
                new_balance?: number;
                wins?: number;
                losses?: number;
                net_profit?: number;
                high_score?: number;
            };
            const synced: PlayerEconomyStats = {
                ...localSnap,
                chips:
                    typeof res.new_balance === 'number'
                        ? Math.max(0, Math.round(res.new_balance))
                        : localSnap.chips,
                wins: typeof res.wins === 'number' ? res.wins : localSnap.wins,
                losses: typeof res.losses === 'number' ? res.losses : localSnap.losses,
                net_profit:
                    typeof res.net_profit === 'number' ? res.net_profit : localSnap.net_profit,
                high_score:
                    typeof res.high_score === 'number' ? res.high_score : localSnap.high_score,
                updated_at: new Date().toISOString()
            };
            saveLocalPlayerStats(synced);
            return { ok: true, stats: synced, usedFallback: false };
        }

        if (isMissingFunctionRpcError(error, 'record_solo_delta')) {
            await syncPlayerStatsToSupabase(localSnap);
            return { ok: true, stats: localSnap, usedFallback: true };
        }
    } catch {}

    return { ok: false, stats: localSnap };
}

export async function syncPlayerStatsToSupabase(stats: PlayerEconomyStats): Promise<void> {
    if (!isAuthenticatedWorldUser(stats.user_id, stats.x_username)) return;
    saveLocalPlayerStats(stats);
    try {
        await supabase.from('uwu_world_players').upsert(
            {
                user_id: stats.user_id,
                x_username: stats.x_username,
                display_name: stats.display_name || stats.x_username,
                avatar_url: toCompactAvatarUrl(stats.avatar_url),
                chips: Math.round(stats.chips),
                wins: stats.wins,
                losses: stats.losses,
                net_profit: Math.round(stats.net_profit),
                high_score: Math.round(stats.high_score),
                last_daily_claim: stats.last_daily_claim,
                updated_at: new Date().toISOString()
            },
            { onConflict: 'user_id' }
        );
    } catch {}
}

const MAX_LEADERBOARD_CACHE_ENTRIES = 100;
const LEADERBOARD_FLUSH_MS = 3_000;
const pendingLeaderboardDeltas = new Map<string, PlayerEconomyStats>();
let leaderboardFlushTimer: ReturnType<typeof setTimeout> | null = null;
let leaderboardPagehideBound = false;

function pruneLeaderboardMap(
    map: Record<string, PlayerEconomyStats>,
    onlineUsernames?: Set<string>
): Record<string, PlayerEconomyStats> {
    const entries = Object.entries(map).filter(([, p]) =>
        Boolean(p && isAuthenticatedWorldUser(p.user_id, p.x_username))
    );
    if (entries.length <= MAX_LEADERBOARD_CACHE_ENTRIES) {
        return Object.fromEntries(entries);
    }
    // Keep online peers + top entries by chips DESC so offline top-60 leaders are never evicted by casual visitors
    entries.sort(([ka, a], [kb, b]) => {
        const aOnline = onlineUsernames?.has(ka) ? 1 : 0;
        const bOnline = onlineUsernames?.has(kb) ? 1 : 0;
        if (aOnline !== bOnline) return bOnline - aOnline;
        return Number(b.chips ?? 0) - Number(a.chips ?? 0);
    });
    return Object.fromEntries(entries.slice(0, MAX_LEADERBOARD_CACHE_ENTRIES));
}

export function flushPendingLeaderboardCacheNow(onlineUsernames?: Set<string>): void {
    if (leaderboardFlushTimer !== null) {
        clearTimeout(leaderboardFlushTimer);
        leaderboardFlushTimer = null;
    }
    if (typeof window === 'undefined' || pendingLeaderboardDeltas.size === 0) return;
    try {
        const raw = localStorage.getItem(LOCAL_LEADERBOARD_CACHE_KEY);
        const map: Record<string, PlayerEconomyStats> = raw ? JSON.parse(raw) : {};
        for (const [key, entry] of pendingLeaderboardDeltas.entries()) {
            map[key] = {
                ...map[key],
                ...entry,
                x_username: key,
                updated_at: entry.updated_at || new Date().toISOString()
            };
        }
        pendingLeaderboardDeltas.clear();
        const pruned = pruneLeaderboardMap(map, onlineUsernames);
        localStorage.setItem(LOCAL_LEADERBOARD_CACHE_KEY, JSON.stringify(pruned));
    } catch {
        pendingLeaderboardDeltas.clear();
    }
}

export function upsertPlayerInLocalLeaderboardCache(entry: PlayerEconomyStats) {
    if (typeof window === 'undefined') return;
    if (!isAuthenticatedWorldUser(entry.user_id, entry.x_username)) return;
    const key = entry.x_username.replace(/^@/, '').toLowerCase();
    pendingLeaderboardDeltas.set(key, {
        ...entry,
        x_username: key,
        updated_at: new Date().toISOString()
    });
    if (!leaderboardPagehideBound) {
        leaderboardPagehideBound = true;
        window.addEventListener('pagehide', () => flushPendingLeaderboardCacheNow());
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) flushPendingLeaderboardCacheNow();
        });
    }
    if (leaderboardFlushTimer === null) {
        leaderboardFlushTimer = setTimeout(() => {
            leaderboardFlushTimer = null;
            flushPendingLeaderboardCacheNow();
        }, LEADERBOARD_FLUSH_MS);
    }
}

export async function fetchLeaderboard(
    localStats: PlayerEconomyStats,
    onlinePeers: PlayerEconomyStats[]
): Promise<PlayerEconomyStats[]> {
    const onlineSet = new Set(
        onlinePeers
            .map((p) => (p.x_username || '').replace(/^@/, '').toLowerCase())
            .filter(Boolean)
    );
    // Flush any buffered deltas BEFORE reading so fetchLeaderboard never sees 3s stale data!
    flushPendingLeaderboardCacheNow(onlineSet);

    const merged = new Map<string, PlayerEconomyStats>();

    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_LEADERBOARD_CACHE_KEY);
            if (raw) {
                const map: Record<string, PlayerEconomyStats> = JSON.parse(raw);
                Object.values(map).forEach((p) => {
                    if (p && isAuthenticatedWorldUser(p.user_id, p.x_username)) {
                        merged.set(p.x_username.toLowerCase(), { ...p, isOnline: false });
                    }
                });
            }
        } catch {}
    }

    // B6-sql: Prefer single-RTT LEFT JOIN RPC (`get_world_leaderboard`) over 2 sequential queries
    let loadedViaRpc = false;
    try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc('get_world_leaderboard', {
            p_limit: 60
        });
        if (!rpcErr && Array.isArray(rpcRows)) {
            loadedViaRpc = true;
            for (const row of rpcRows as Array<Record<string, unknown>>) {
                const key = String(row.x_username || '').replace(/^@/, '').toLowerCase();
                const uid = String(row.user_id || '');
                if (!isAuthenticatedWorldUser(uid, key)) continue;
                const profAvatar = toCompactAvatarUrl(
                    row.profile_avatar_url as string | null | undefined,
                    row.profile_avatar_traits as Record<string, number> | null | undefined
                );
                const fallbackAvatar = toCompactAvatarUrl(row.avatar_url as string | null | undefined);
                merged.set(key, {
                    user_id: uid,
                    x_username: key,
                    display_name: String(row.display_name || key),
                    avatar_url: profAvatar !== '/unicorn.png' ? profAvatar : fallbackAvatar,
                    chips: Number(row.chips ?? 0),
                    wins: Number(row.wins ?? 0),
                    losses: Number(row.losses ?? 0),
                    net_profit: Number(row.net_profit ?? 0),
                    high_score: Number(row.high_score ?? 0),
                    last_daily_claim: (row.last_daily_claim as string | null) || null,
                    updated_at: String(row.updated_at || new Date().toISOString()),
                    isOnline: false
                });
            }
        }
    } catch {}

    if (!loadedViaRpc) {
        try {
            const { data, error } = await supabase
                .from('uwu_world_players')
                .select('user_id, x_username, display_name, avatar_url, chips, wins, losses, net_profit, high_score, last_daily_claim, updated_at')
                .order('chips', { ascending: false })
                .limit(60);

            if (!error && Array.isArray(data)) {
                for (const row of data) {
                    const key = (row.x_username || '').replace(/^@/, '').toLowerCase();
                    if (!isAuthenticatedWorldUser(row.user_id, key)) continue;
                    merged.set(key, {
                        user_id: row.user_id,
                        x_username: key,
                        display_name: row.display_name || key,
                        avatar_url: toCompactAvatarUrl(row.avatar_url),
                        chips: Number(row.chips ?? 0),
                        wins: Number(row.wins ?? 0),
                        losses: Number(row.losses ?? 0),
                        net_profit: Number(row.net_profit ?? 0),
                        high_score: Number(row.high_score ?? 0),
                        last_daily_claim: row.last_daily_claim || null,
                        updated_at: row.updated_at || new Date().toISOString(),
                        isOnline: false
                    });
                }
            }
        } catch {}

        try {
            const { data: profiles } = await supabase
                .from('profiles')
                .select('id, x_username, x_display_name, avatar_url, avatar_traits')
                .limit(30);

            if (Array.isArray(profiles)) {
                for (const prof of profiles) {
                    const key = (prof.x_username || '').replace(/^@/, '').toLowerCase();
                    if (!isAuthenticatedWorldUser(prof.id, key)) continue;
                    const compactProfAvatar = toCompactAvatarUrl(prof.avatar_url, prof.avatar_traits);
                    const existing = merged.get(key);
                    if (!existing) {
                        merged.set(key, {
                            user_id: prof.id,
                            x_username: key,
                            display_name: prof.x_display_name || key,
                            avatar_url: compactProfAvatar,
                            chips: 2500,
                            wins: 0,
                            losses: 0,
                            net_profit: 0,
                            high_score: 0,
                            last_daily_claim: null,
                            updated_at: new Date().toISOString(),
                            isOnline: false
                        });
                    } else if (compactProfAvatar !== '/unicorn.png') {
                        existing.avatar_url = compactProfAvatar;
                    }
                }
            }
        } catch {}
    }

    for (const peer of onlinePeers) {
        const key = (peer.x_username || '').replace(/^@/, '').toLowerCase();
        if (!isAuthenticatedWorldUser(peer.user_id, key)) continue;
        const prev = merged.get(key);
        merged.set(key, {
            ...(prev || peer),
            ...peer,
            x_username: key,
            isOnline: true
        });
    }

    const myKey = localStats.x_username.replace(/^@/, '').toLowerCase();
    if (isAuthenticatedWorldUser(localStats.user_id, myKey)) {
        merged.set(myKey, {
            ...localStats,
            x_username: myKey,
            isOnline: true
        });
    }

    return Array.from(merged.values());
}

export async function executeUwuTransfer(
    senderStats: PlayerEconomyStats,
    recipientUsername: string,
    amount: number,
    note = ''
): Promise<{ ok: boolean; error?: string; newBalance: number; record?: UwuTransferRecord }> {
    const cleanRecipient = recipientUsername.trim().replace(/^@/, '').toLowerCase();
    const cleanSender = senderStats.x_username.replace(/^@/, '').toLowerCase();

    if (!cleanRecipient) {
        return { ok: false, error: 'Please enter a valid @username.', newBalance: senderStats.chips };
    }
    if (cleanRecipient === cleanSender) {
        return { ok: false, error: 'You cannot send $UWU to yourself.', newBalance: senderStats.chips };
    }
    const cleanAmount = Math.floor(Number(amount));
    if (isNaN(cleanAmount) || cleanAmount <= 0) {
        return { ok: false, error: 'Enter a positive $UWU amount.', newBalance: senderStats.chips };
    }
    if (cleanAmount > senderStats.chips) {
        return { ok: false, error: `Insufficient balance (You have ${senderStats.chips.toLocaleString()} $UWU).`, newBalance: senderStats.chips };
    }

    const newBalance = senderStats.chips - cleanAmount;
    const record: UwuTransferRecord = {
        sender_id: senderStats.user_id,
        sender_username: cleanSender,
        recipient_username: cleanRecipient,
        amount: cleanAmount,
        note: note.trim().slice(0, 100),
        created_at: new Date().toISOString()
    };

    try {
        // Use atomic SECURITY DEFINER RPC (never UPDATE another user's row from client JS)
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('transfer_uwu_chips', {
            p_recipient_username: cleanRecipient,
            p_amount: cleanAmount,
            p_note: record.note
        });

        if (rpcErr) {
            // Transitional fallback only if migration RPC has not yet been applied
            const isMissingRpc =
                rpcErr.code === '42883' ||
                rpcErr.code === 'PGRST202' ||
                /transfer_uwu_chips/i.test(rpcErr.message || '');
            if (!isMissingRpc) {
                return { ok: false, error: rpcErr.message || 'Transfer failed.', newBalance: senderStats.chips };
            }
            return {
                ok: false,
                error: 'Atomic transfer RPC not yet migrated on Supabase. Please run the Slice 0 migration.',
                newBalance: senderStats.chips
            };
        }

        if (!rpcRes || rpcRes.ok === false) {
            return {
                ok: false,
                error: rpcRes?.error || 'Transfer rejected.',
                newBalance: typeof rpcRes?.new_balance === 'number' ? Number(rpcRes.new_balance) : senderStats.chips
            };
        }

        const authoritativeBalance =
            typeof rpcRes.new_balance === 'number' ? Number(rpcRes.new_balance) : newBalance;
        const authoritativeRecord: UwuTransferRecord = rpcRes.transfer
            ? {
                  id: rpcRes.transfer.id,
                  sender_id: String(rpcRes.transfer.sender_id || record.sender_id),
                  sender_username: String(rpcRes.transfer.sender_username || record.sender_username),
                  recipient_username: String(rpcRes.transfer.recipient_username || record.recipient_username),
                  amount: Number(rpcRes.transfer.amount || record.amount),
                  note: String(rpcRes.transfer.note || record.note),
                  created_at: String(rpcRes.transfer.created_at || record.created_at)
              }
            : record;

        if (typeof window !== 'undefined') {
            try {
                const rawTx = localStorage.getItem(LOCAL_TRANSFERS_KEY);
                const txList: UwuTransferRecord[] = rawTx ? JSON.parse(rawTx) : [];
                localStorage.setItem(LOCAL_TRANSFERS_KEY, JSON.stringify([authoritativeRecord, ...txList.slice(0, 29)]));
            } catch {}
        }

        return { ok: true, newBalance: authoritativeBalance, record: authoritativeRecord };
    } catch (err: any) {
        return {
            ok: false,
            error: err?.message || 'Transfer failed.',
            newBalance: senderStats.chips
        };
    }
}

/**
 * Claims the 24-hour daily reward via the atomic `claim_daily_reward` Postgres RPC.
 * Falls back gracefully only if the RPC has not yet been deployed (`42883` / `PGRST202`).
 */
export async function claimDailyRewardRpc(
    fallbackChips: number
): Promise<{
    ok: boolean;
    newBalance: number;
    lastDailyClaim: string | null;
    error?: string;
    usedFallback?: boolean;
}> {
    try {
        const { data, error } = await supabase.rpc('claim_daily_reward');
        if (error) {
            const isMissingRpc =
                error.code === '42883' ||
                error.code === 'PGRST202' ||
                /claim_daily_reward/i.test(error.message || '');
            if (isMissingRpc) {
                return {
                    ok: true,
                    newBalance: fallbackChips + DAILY_REWARD_AMOUNT,
                    lastDailyClaim: new Date().toISOString(),
                    usedFallback: true
                };
            }
            return { ok: false, newBalance: fallbackChips, lastDailyClaim: null, error: error.message };
        }
        if (!data || data.ok === false) {
            return {
                ok: false,
                newBalance: typeof data?.new_balance === 'number' ? Number(data.new_balance) : fallbackChips,
                lastDailyClaim: data?.last_daily_claim || null,
                error: data?.error || 'Daily reward not ready yet.'
            };
        }
        return {
            ok: true,
            newBalance: Number(data.new_balance),
            lastDailyClaim: String(data.last_daily_claim || new Date().toISOString())
        };
    } catch (err: any) {
        return { ok: false, newBalance: fallbackChips, lastDailyClaim: null, error: err?.message || 'Claim failed.' };
    }
}

// ============================================================================
// SAKURA PARK PERSISTENCE (Lazy-split to `./parkEconomy.ts` — 0 B in world_entry_js)
// ============================================================================
export type {
    LanternColor,
    LanternTier,
    WishLanternRecord,
    DebateReply,
    BonfireDebateRecord,
    DojoLeaderboardEntry,
    KoiDerbyRecord,
    BatchedParkData
} from './parkEconomy';

export type ArcadeScoreGameId = 'brick' | 'snake' | 'coin' | 'whack';
export interface ArcadeHighScoreEntry {
    user_id: string;
    username: string;
    score: number;
    updated_at: string;
}
export type ArcadeLeaderboardMap = Record<ArcadeScoreGameId, ArcadeHighScoreEntry[]>;

// ============================================================================
// NORMALIZED 3-CABINET ARCADE SCORES (`public.arcade_scores` + RPC + 6-query fallback)
// ============================================================================

export type ArcadeCabinetGameId = 'snake' | 'breaker' | 'coin';

export const ARCADE_CABINET_GAME_IDS: ArcadeCabinetGameId[] = ['snake', 'breaker', 'coin'];

export interface ArcadeCabinetScoreEntry {
    user_id: string;
    username: string;
    avatar_url: string;
    score: number;
    ghost_json?: Record<string, unknown> | null;
    updated_at: string;
}

export interface ArcadeCabinetBoards {
    dailyPeriod: string;
    daily: Record<ArcadeCabinetGameId, ArcadeCabinetScoreEntry[]>;
    alltime: Record<ArcadeCabinetGameId, ArcadeCabinetScoreEntry[]>;
}

const LOCAL_CABINET_BOARDS_KEY = 'pfpuwu_arcade_cabinet_boards_v3';

export function createEmptyCabinetBoards(dailyPeriod: string): ArcadeCabinetBoards {
    return {
        dailyPeriod,
        daily: { snake: [], breaker: [], coin: [] },
        alltime: { snake: [], breaker: [], coin: [] }
    };
}

export function isDefaultAvatarUrl(url: unknown): boolean {
    return (
        !url ||
        typeof url !== 'string' ||
        url === '/unicorn.png' ||
        url.startsWith('data:image/') ||
        url.includes('twimg.com')
    );
}

function extractSafeAvatarFromGhost(ghost: unknown): string {
    if (ghost && typeof ghost === 'object') {
        const a = (ghost as Record<string, unknown>).a;
        if (typeof a === 'string' && a.length > 0 && a.length <= 200 && !a.startsWith('data:image/')) {
            return a;
        }
    }
    return '/unicorn.png';
}

export function resolveCabinetAvatarUrl(
    primary?: unknown,
    ghost?: unknown,
    profileAvatarUrl?: unknown,
    profileAvatarTraits?: unknown
): string {
    if (profileAvatarUrl !== undefined || profileAvatarTraits !== undefined) {
        const traits =
            profileAvatarTraits && typeof profileAvatarTraits === 'object'
                ? (profileAvatarTraits as Record<string, number>)
                : null;
        const hydrated = toCompactAvatarUrl(
            typeof profileAvatarUrl === 'string' ? profileAvatarUrl : undefined,
            traits
        );
        if (!isDefaultAvatarUrl(hydrated)) {
            return hydrated;
        }
    }
    if (!isDefaultAvatarUrl(primary) && String(primary).length <= 200) {
        return String(primary);
    }
    const fromGhost = extractSafeAvatarFromGhost(ghost);
    if (!isDefaultAvatarUrl(fromGhost)) {
        return fromGhost;
    }
    return '/unicorn.png';
}

export function normalizeCabinetList(list: ArcadeCabinetScoreEntry[]): ArcadeCabinetScoreEntry[] {
    const byUser = new Map<string, ArcadeCabinetScoreEntry>();
    for (const item of list || []) {
        if (!item || !item.username || !Number.isFinite(item.score) || item.score <= 0) continue;
        const cleanUser = String(item.username).replace(/^@/, '').toLowerCase();
        if (!cleanUser || /^anon\d*$/i.test(cleanUser)) continue;
        const resolvedAvatar = resolveCabinetAvatarUrl(item.avatar_url, item.ghost_json);
        const prev = byUser.get(cleanUser);
        if (!prev || item.score > prev.score) {
            const bestAvatar =
                !isDefaultAvatarUrl(resolvedAvatar)
                    ? resolvedAvatar
                    : prev && !isDefaultAvatarUrl(prev.avatar_url)
                      ? prev.avatar_url
                      : '/unicorn.png';
            byUser.set(cleanUser, {
                user_id: String(item.user_id || cleanUser),
                username: cleanUser,
                avatar_url: bestAvatar,
                score: Math.round(item.score),
                ghost_json: item.ghost_json ?? prev?.ghost_json ?? null,
                updated_at: item.updated_at || new Date().toISOString()
            });
        } else if (item.score === prev.score) {
            const upgradedAvatar =
                isDefaultAvatarUrl(prev.avatar_url) && !isDefaultAvatarUrl(resolvedAvatar)
                    ? resolvedAvatar
                    : prev.avatar_url;
            const upgradedGhost = prev.ghost_json ?? item.ghost_json ?? null;
            if (upgradedAvatar !== prev.avatar_url || upgradedGhost !== prev.ghost_json) {
                byUser.set(cleanUser, {
                    ...prev,
                    avatar_url: upgradedAvatar,
                    ghost_json: upgradedGhost
                });
            }
        }
    }
    return Array.from(byUser.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);
}

export function mergeCabinetBoards(a: ArcadeCabinetBoards, b: ArcadeCabinetBoards): ArcadeCabinetBoards {
    return {
        dailyPeriod: a.dailyPeriod,
        daily: {
            snake: normalizeCabinetList([...(a.daily?.snake || []), ...(b.daily?.snake || [])]),
            breaker: normalizeCabinetList([...(a.daily?.breaker || []), ...(b.daily?.breaker || [])]),
            coin: normalizeCabinetList([...(a.daily?.coin || []), ...(b.daily?.coin || [])])
        },
        alltime: {
            snake: normalizeCabinetList([...(a.alltime?.snake || []), ...(b.alltime?.snake || [])]),
            breaker: normalizeCabinetList([...(a.alltime?.breaker || []), ...(b.alltime?.breaker || [])]),
            coin: normalizeCabinetList([...(a.alltime?.coin || []), ...(b.alltime?.coin || [])])
        }
    };
}

export function patchCabinetBoardAvatar(
    boards: ArcadeCabinetBoards,
    username: string,
    newAvatarUrl: string
): ArcadeCabinetBoards {
    const cleanUser = String(username || '').replace(/^@/, '').toLowerCase();
    if (!cleanUser || isDefaultAvatarUrl(newAvatarUrl)) return boards;
    const patchList = (list: ArcadeCabinetScoreEntry[]) =>
        (list || []).map((entry) =>
            entry.username === cleanUser ? { ...entry, avatar_url: newAvatarUrl } : entry
        );
    return {
        dailyPeriod: boards.dailyPeriod,
        daily: {
            snake: patchList(boards.daily?.snake || []),
            breaker: patchList(boards.daily?.breaker || []),
            coin: patchList(boards.daily?.coin || [])
        },
        alltime: {
            snake: patchList(boards.alltime?.snake || []),
            breaker: patchList(boards.alltime?.breaker || []),
            coin: patchList(boards.alltime?.coin || [])
        }
    };
}

function parseCabinetGameId(raw: unknown): ArcadeCabinetGameId | null {
    if (raw === 'snake' || raw === 'breaker' || raw === 'coin') return raw;
    return null;
}

function saveLocalCabinetBoards(boards: ArcadeCabinetBoards): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(LOCAL_CABINET_BOARDS_KEY, JSON.stringify(boards));
    } catch {}
}

function normalizeRemoteBoards(remote: ArcadeCabinetBoards): ArcadeCabinetBoards {
    return {
        dailyPeriod: remote.dailyPeriod,
        daily: {
            snake: normalizeCabinetList(remote.daily.snake),
            breaker: normalizeCabinetList(remote.daily.breaker),
            coin: normalizeCabinetList(remote.daily.coin)
        },
        alltime: {
            snake: normalizeCabinetList(remote.alltime.snake),
            breaker: normalizeCabinetList(remote.alltime.breaker),
            coin: normalizeCabinetList(remote.alltime.coin)
        }
    };
}

function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '').toLowerCase();
    return (
        code === '42883' ||
        code === 'PGRST202' ||
        msg.includes('get_arcade_leaderboards') ||
        msg.includes('could not find the function')
    );
}

function parseCabinetBoardRows(
    dailyPeriod: string,
    rows: Array<Record<string, unknown>>
): ArcadeCabinetBoards {
    const remote = createEmptyCabinetBoards(dailyPeriod);
    for (const row of rows) {
        const gid = parseCabinetGameId(row.game_id);
        if (!gid) continue;
        const entry: ArcadeCabinetScoreEntry = {
            user_id: String(row.user_id || row.x_username || ''),
            username: String(row.x_username || '').replace(/^@/, '').toLowerCase(),
            avatar_url: resolveCabinetAvatarUrl(
                undefined,
                row.ghost_json,
                row.profile_avatar_url,
                row.profile_avatar_traits
            ),
            score: Math.round(Number(row.score || 0)),
            ghost_json: (row.ghost_json as Record<string, unknown> | null) ?? null,
            updated_at: String(row.updated_at || new Date().toISOString())
        };
        if (row.period === dailyPeriod) remote.daily[gid].push(entry);
        else if (row.period === 'alltime') remote.alltime[gid].push(entry);
    }
    return normalizeRemoteBoards(remote);
}

export async function loadCabinetBoards(
    dailyPeriod: string,
    limit = 10,
    includeGhosts = true
): Promise<ArcadeCabinetBoards> {
    const safeLimit = Math.max(1, Math.min(20, Math.round(limit)));
    let local = createEmptyCabinetBoards(dailyPeriod);
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_CABINET_BOARDS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as Partial<ArcadeCabinetBoards>;
                if (parsed && parsed.dailyPeriod === dailyPeriod) {
                    local = mergeCabinetBoards(local, {
                        dailyPeriod,
                        daily: {
                            snake: parsed.daily?.snake || [],
                            breaker: parsed.daily?.breaker || [],
                            coin: parsed.daily?.coin || []
                        },
                        alltime: {
                            snake: parsed.alltime?.snake || [],
                            breaker: parsed.alltime?.breaker || [],
                            coin: parsed.alltime?.coin || []
                        }
                    });
                } else if (parsed?.alltime) {
                    local.alltime = {
                        snake: normalizeCabinetList(parsed.alltime.snake || []),
                        breaker: normalizeCabinetList(parsed.alltime.breaker || []),
                        coin: normalizeCabinetList(parsed.alltime.coin || [])
                    };
                }
            }
        } catch {}
    }

    // 1. Primary path: single round-trip LATERAL RPC with live UUID-joined profile avatars
    try {
        let { data: rpcData, error: rpcError } = await supabase.rpc('get_arcade_leaderboards', {
            p_daily_period: dailyPeriod,
            p_game_ids: ARCADE_CABINET_GAME_IDS,
            p_limit: safeLimit,
            p_include_ghosts: includeGhosts
        });

        // Pre-Slice-3 backward compatibility if DB still has the 3-arg signature
        if (rpcError && isMissingRpcError(rpcError)) {
            const retry = await supabase.rpc('get_arcade_leaderboards', {
                p_daily_period: dailyPeriod,
                p_game_ids: ARCADE_CABINET_GAME_IDS,
                p_limit: safeLimit
            });
            rpcData = retry.data;
            rpcError = retry.error;
        }

        if (!rpcError && Array.isArray(rpcData)) {
            const normalized = parseCabinetBoardRows(
                dailyPeriod,
                rpcData as Array<Record<string, unknown>>
            );
            if (safeLimit >= 10 && includeGhosts) {
                saveLocalCabinetBoards(normalized);
            }
            return normalized;
        }

        // 2. Fallback path when RPC is not yet deployed: 6 parallel scoped PostgREST queries
        if (isMissingRpcError(rpcError)) {
            const periods: Array<{ key: 'daily' | 'alltime'; value: string }> = [
                { key: 'daily', value: dailyPeriod },
                { key: 'alltime', value: 'alltime' }
            ];
            const queries = ARCADE_CABINET_GAME_IDS.flatMap((gid) =>
                periods.map((per) =>
                    supabase
                        .from('arcade_scores')
                        .select(
                            'user_id, x_username, game_id, period, score, ghost_json, updated_at, profiles(avatar_url, avatar_traits)'
                        )
                        .eq('game_id', gid)
                        .eq('period', per.value)
                        .order('score', { ascending: false })
                        .limit(safeLimit)
                        .then((res) => ({ gid, periodKey: per.key, res }))
                )
            );
            const results = await Promise.all(queries);
            if (results.every((r) => !r.res.error && Array.isArray(r.res.data))) {
                const remote = createEmptyCabinetBoards(dailyPeriod);
                for (const item of results) {
                    for (const row of item.res.data as Array<Record<string, unknown>>) {
                        const rawProf = row.profiles;
                        const prof = (
                            Array.isArray(rawProf) ? rawProf[0] : rawProf
                        ) as Record<string, unknown> | null | undefined;
                        const entry: ArcadeCabinetScoreEntry = {
                            user_id: String(row.user_id || row.x_username || ''),
                            username: String(row.x_username || '').replace(/^@/, '').toLowerCase(),
                            avatar_url: resolveCabinetAvatarUrl(
                                undefined,
                                row.ghost_json,
                                prof?.avatar_url,
                                prof?.avatar_traits
                            ),
                            score: Math.round(Number(row.score || 0)),
                            ghost_json: (row.ghost_json as Record<string, unknown> | null) ?? null,
                            updated_at: String(row.updated_at || new Date().toISOString())
                        };
                        remote[item.periodKey][item.gid].push(entry);
                    }
                }
                const normalized = normalizeRemoteBoards(remote);
                if (safeLimit >= 10) {
                    saveLocalCabinetBoards(normalized);
                }
                return normalized;
            }
        }
    } catch {}

    // Offline / DB error fallback only
    return local;
}

export async function submitCabinetScore(params: {
    gameId: ArcadeCabinetGameId;
    dailyPeriod: string;
    userId: string;
    username: string;
    avatarUrl: string;
    avatarTraits?: unknown;
    score: number;
    ghostJson?: Record<string, unknown> | null;
}): Promise<{
    boards: ArcadeCabinetBoards;
    isNewPersonalBest: boolean;
    isNewDailyRecord: boolean;
    beatDailyChampion: boolean;
    previousDailyChampScore: number;
}> {
    const cleanUser = params.username.replace(/^@/, '').toLowerCase();
    const roundedScore = Math.max(0, Math.round(params.score));
    const current = await loadCabinetBoards(params.dailyPeriod);
    const prevDailyList = current.daily[params.gameId] || [];
    const prevDailyChampScore = prevDailyList[0]?.score || 0;
    const prevAlltimeMine = (current.alltime[params.gameId] || []).find(
        (e) => e.username === cleanUser
    );
    const isNewPersonalBest = roundedScore > (prevAlltimeMine?.score || 0);
    const isNewDailyRecord = roundedScore > prevDailyChampScore;
    const beatDailyChampion = prevDailyChampScore > 0 && roundedScore > prevDailyChampScore;

    if (!cleanUser || roundedScore <= 0) {
        return {
            boards: current,
            isNewPersonalBest: false,
            isNewDailyRecord: false,
            beatDailyChampion: false,
            previousDailyChampScore: prevDailyChampScore
        };
    }

    const traits =
        params.avatarTraits && typeof params.avatarTraits === 'object'
            ? (params.avatarTraits as Record<string, number>)
            : null;
    const compactAvatar = toCompactAvatarUrl(params.avatarUrl, traits);
    const hasSafeCompact = !isDefaultAvatarUrl(compactAvatar) && compactAvatar.length <= 140;

    let safeGhost: Record<string, unknown>;
    if (params.ghostJson) {
        safeGhost = { ...params.ghostJson };
        if (isDefaultAvatarUrl(safeGhost.a) && hasSafeCompact) {
            safeGhost.a = compactAvatar;
        }
    } else {
        safeGhost = {
            v: 1,
            u: cleanUser.slice(0, 24),
            ...(hasSafeCompact ? { a: compactAvatar } : {})
        };
    }

    const newEntry: ArcadeCabinetScoreEntry = {
        user_id: params.userId,
        username: cleanUser,
        avatar_url: resolveCabinetAvatarUrl(compactAvatar, safeGhost),
        score: roundedScore,
        ghost_json: safeGhost,
        updated_at: new Date().toISOString()
    };

    const localMerged = mergeCabinetBoards(current, {
        dailyPeriod: params.dailyPeriod,
        daily: {
            snake: params.gameId === 'snake' ? [newEntry] : [],
            breaker: params.gameId === 'breaker' ? [newEntry] : [],
            coin: params.gameId === 'coin' ? [newEntry] : []
        },
        alltime: {
            snake: params.gameId === 'snake' ? [newEntry] : [],
            breaker: params.gameId === 'breaker' ? [newEntry] : [],
            coin: params.gameId === 'coin' ? [newEntry] : []
        }
    });

    saveLocalCabinetBoards(localMerged);

    if (isAuthenticatedWorldUser(params.userId, cleanUser)) {
        try {
            // B6-sql: 1-RTT atomic submit_arcade_score (daily + alltime + fresh top-10 boards)
            const { data: singleRes, error: singleErr } = await supabase.rpc('submit_arcade_score', {
                p_game_id: params.gameId,
                p_daily_period: params.dailyPeriod,
                p_score: roundedScore,
                p_ghost_json: safeGhost,
                p_limit: 10
            });
            if (!singleErr && singleRes && (singleRes as any).ok === true && Array.isArray((singleRes as any).boards)) {
                const fresh = parseCabinetBoardRows(
                    params.dailyPeriod,
                    (singleRes as any).boards as Array<Record<string, unknown>>
                );
                saveLocalCabinetBoards(fresh);
                return {
                    boards: fresh,
                    isNewPersonalBest,
                    isNewDailyRecord,
                    beatDailyChampion,
                    previousDailyChampScore: prevDailyChampScore
                };
            }

            if (singleErr && isMissingFunctionRpcError(singleErr, 'submit_arcade_score')) {
                const [r1, r2] = await Promise.all([
                    supabase.rpc('upsert_arcade_score', {
                        p_game_id: params.gameId,
                        p_period: params.dailyPeriod,
                        p_score: roundedScore,
                        p_ghost_json: safeGhost
                    }),
                    supabase.rpc('upsert_arcade_score', {
                        p_game_id: params.gameId,
                        p_period: 'alltime',
                        p_score: roundedScore,
                        p_ghost_json: safeGhost
                    })
                ]);
                const rpcOk =
                    !r1.error &&
                    !r2.error &&
                    (r1.data as { ok?: boolean } | null)?.ok !== false &&
                    (r2.data as { ok?: boolean } | null)?.ok !== false;
                if (rpcOk) {
                    const fresh = await loadCabinetBoards(params.dailyPeriod);
                    return {
                        boards: fresh,
                        isNewPersonalBest,
                        isNewDailyRecord,
                        beatDailyChampion,
                        previousDailyChampScore: prevDailyChampScore
                    };
                }
            }
        } catch {}
    }

    return {
        boards: localMerged,
        isNewPersonalBest,
        isNewDailyRecord,
        beatDailyChampion,
        previousDailyChampScore: prevDailyChampScore
    };
}

// ============================================================================
// (Sakura Park persistence moved to lazy `./parkEconomy.ts`)
// ============================================================================
