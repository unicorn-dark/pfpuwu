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
// 24-HOUR PERSISTENT SKY WISH LANTERNS (Whispering Woods Sanctuary)
// ============================================================================

export type LanternColor = 'gold' | 'sakura' | 'cyan' | 'emerald' | 'violet';
export type LanternTier = 'paper' | 'gold' | 'aurora';

export interface WishLanternRecord {
    id: string;
    user_id: string;
    username: string;
    wish: string;
    color: LanternColor;
    tier?: LanternTier;
    tips_total?: number;
    created_at: string;
    expires_at: string; // created_at + 24 hours
    likes: string[]; // @usernames who sent glow
}

export const WISH_LANTERN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const LOCAL_LANTERNS_KEY = 'pfpuwu_world_wish_lanterns_v1';
const SUPABASE_LANTERNS_ROW_ID = 'wish_lanterns_v1';

const TIER_RANK: Record<LanternTier, number> = { aurora: 3, gold: 2, paper: 1 };

export function filterActiveLanterns(list: WishLanternRecord[]): WishLanternRecord[] {
    const now = Date.now();
    const byId = new Map<string, WishLanternRecord>();
    for (const item of list) {
        if (!item || !item.id || !item.wish || !item.username) continue;
        const exp = new Date(item.expires_at).getTime();
        if (isNaN(exp) || exp <= now) continue;
        const prev = byId.get(item.id);
        const likes = Array.from(
            new Set([...(prev?.likes || []), ...(Array.isArray(item.likes) ? item.likes : [])])
        );
        const rawTier = item.tier || prev?.tier || 'paper';
        const tier: LanternTier = ['paper', 'gold', 'aurora'].includes(rawTier) ? rawTier : 'paper';
        const tips_total = Math.max(Number(prev?.tips_total || 0), Number(item.tips_total || 0));
        byId.set(item.id, {
            id: String(item.id),
            user_id: String(item.user_id || item.username),
            username: String(item.username).replace(/^@/, '').toLowerCase(),
            wish: String(item.wish).slice(0, 140),
            color: (['gold', 'sakura', 'cyan', 'emerald', 'violet'].includes(item.color)
                ? item.color
                : 'gold') as LanternColor,
            tier,
            tips_total,
            created_at: item.created_at,
            expires_at: item.expires_at,
            likes
        });
    }
    return Array.from(byId.values())
        .sort((a, b) => {
            const trDiff = (TIER_RANK[b.tier || 'paper'] || 1) - (TIER_RANK[a.tier || 'paper'] || 1);
            if (trDiff !== 0) return trDiff;
            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        })
        .slice(0, 50);
}

export function formatLanternTimeRemaining(expiresAtIso: string): string {
    const exp = new Date(expiresAtIso).getTime();
    if (isNaN(exp)) return 'Expired';
    const remMs = Math.max(0, exp - Date.now());
    if (remMs <= 0) return 'Expired';
    const totalMins = Math.ceil(remMs / 60000);
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (hours > 0) {
        return `${hours}h ${mins}m left`;
    }
    return `${mins}m left`;
}

export async function loadActiveWishLanterns(): Promise<WishLanternRecord[]> {
    let localList: WishLanternRecord[] = [];
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_LANTERNS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    localList = filterActiveLanterns(parsed);
                }
            }
        } catch {}
    }

    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels, updated_at')
            .eq('id', SUPABASE_LANTERNS_ROW_ID)
            .maybeSingle();

        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const remoteArr = Array.isArray(p?.lanterns) ? p.lanterns : Array.isArray(p) ? p : [];
            const merged = filterActiveLanterns([...remoteArr, ...localList]);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(merged));
                } catch {}
            }
            return merged;
        }
    } catch {}

    return localList;
}

export async function saveNewWishLantern(
    lantern: WishLanternRecord
): Promise<WishLanternRecord[]> {
    // B6-sql: Prefer 1-RTT atomic FOR UPDATE RPC
    try {
        const { data, error } = await supabase.rpc('park_mutate_lantern', {
            p_op: 'add',
            p_payload: lantern
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).lanterns)) {
            const clean = filterActiveLanterns((data as any).lanterns);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
        if (error && !isMissingFunctionRpcError(error, 'park_mutate_lantern')) {
            // Fall through to local + legacy only on missing RPC
        }
    } catch {}

    const current = await loadActiveWishLanterns();
    const merged = filterActiveLanterns([lantern, ...current]);

    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(merged));
        } catch {}
    }

    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_LANTERNS_ROW_ID,
                pixels: { lanterns: merged },
                updated_by: lantern.username.replace(/^@/, '').toLowerCase(),
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}

    return merged;
}

export async function toggleWishLanternGlow(
    lanternId: string,
    username: string
): Promise<WishLanternRecord[]> {
    const cleanUser = username.trim().replace(/^@/, '').toLowerCase();
    if (!cleanUser) return await loadActiveWishLanterns();

    // B6-sql: Prefer 1-RTT atomic FOR UPDATE RPC
    try {
        const { data, error } = await supabase.rpc('park_mutate_lantern', {
            p_op: 'toggle_glow',
            p_payload: { lanternId }
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).lanterns)) {
            const clean = filterActiveLanterns((data as any).lanterns);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
    } catch {}

    const current = await loadActiveWishLanterns();
    const updated = current.map((l) => {
        if (l.id !== lanternId) return l;
        const hasLiked = l.likes.includes(cleanUser);
        const nextLikes = hasLiked
            ? l.likes.filter((u) => u !== cleanUser)
            : [...l.likes, cleanUser];
        return { ...l, likes: nextLikes };
    });

    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(updated));
        } catch {}
    }

    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_LANTERNS_ROW_ID,
                pixels: { lanterns: updated },
                updated_by: cleanUser,
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}

    return updated;
}

// ============================================================================
// PERSISTENT GLOBAL ARCADE HIGH SCORE BOARDS (Per-Game Top 10)
// ============================================================================

export type ArcadeScoreGameId = 'brick' | 'snake' | 'coin' | 'whack';

export interface ArcadeHighScoreEntry {
    user_id: string;
    username: string;
    score: number;
    updated_at: string;
}

export type ArcadeLeaderboardMap = Record<ArcadeScoreGameId, ArcadeHighScoreEntry[]>;

const LOCAL_ARCADE_LB_KEY = 'pfpuwu_world_arcade_leaderboards_v1';
const SUPABASE_ARCADE_LB_ROW_ID = 'arcade_leaderboards_v1';
const ARCADE_GAME_KEYS: ArcadeScoreGameId[] = ['brick', 'snake', 'coin', 'whack'];

function createEmptyArcadeLeaderboardMap(): ArcadeLeaderboardMap {
    return {
        brick: [],
        snake: [],
        coin: [],
        whack: []
    };
}

export function normalizeArcadeGameBoard(list: ArcadeHighScoreEntry[]): ArcadeHighScoreEntry[] {
    const byUser = new Map<string, ArcadeHighScoreEntry>();
    for (const item of list || []) {
        if (!item || !item.username || typeof item.score !== 'number' || item.score <= 0) continue;
        const cleanUser = String(item.username).replace(/^@/, '').toLowerCase();
        if (!cleanUser || /^anon\d*$/i.test(cleanUser)) continue;
        const existing = byUser.get(cleanUser);
        if (!existing || item.score > existing.score) {
            byUser.set(cleanUser, {
                user_id: String(item.user_id || cleanUser),
                username: cleanUser,
                score: Math.round(item.score),
                updated_at: item.updated_at || new Date().toISOString()
            });
        }
    }
    return Array.from(byUser.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);
}

export function mergeArcadeLeaderboardMaps(
    a: Partial<ArcadeLeaderboardMap> | null | undefined,
    b: Partial<ArcadeLeaderboardMap> | null | undefined
): ArcadeLeaderboardMap {
    const out = createEmptyArcadeLeaderboardMap();
    for (const key of ARCADE_GAME_KEYS) {
        const listA = Array.isArray(a?.[key]) ? a![key]! : [];
        const listB = Array.isArray(b?.[key]) ? b![key]! : [];
        out[key] = normalizeArcadeGameBoard([...listA, ...listB]);
    }
    return out;
}

export async function loadArcadeLeaderboards(): Promise<ArcadeLeaderboardMap> {
    let localMap: ArcadeLeaderboardMap = createEmptyArcadeLeaderboardMap();
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_ARCADE_LB_KEY);
            if (raw) {
                localMap = mergeArcadeLeaderboardMaps(localMap, JSON.parse(raw));
            }
        } catch {}
    }

    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels, updated_at')
            .eq('id', SUPABASE_ARCADE_LB_ROW_ID)
            .maybeSingle();

        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const remoteBoards = p?.boards || p;
            const merged = mergeArcadeLeaderboardMaps(remoteBoards, localMap);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_ARCADE_LB_KEY, JSON.stringify(merged));
                } catch {}
            }
            return merged;
        }
    } catch {}

    return localMap;
}

export async function submitArcadeHighScore(
    gameId: ArcadeScoreGameId,
    entry: ArcadeHighScoreEntry
): Promise<{
    leaderboards: ArcadeLeaderboardMap;
    isNewPersonalBest: boolean;
    isNewGlobalRecord: boolean;
    rank: number | null;
}> {
    const current = await loadArcadeLeaderboards();
    const cleanUser = entry.username.replace(/^@/, '').toLowerCase();
    if (!cleanUser || entry.score <= 0) {
        return {
            leaderboards: current,
            isNewPersonalBest: false,
            isNewGlobalRecord: false,
            rank: null
        };
    }

    const prevBoard = current[gameId] || [];
    const prevTopScore = prevBoard[0]?.score || 0;
    const prevUserEntry = prevBoard.find((e) => e.username.toLowerCase() === cleanUser);
    const isNewPersonalBest = !prevUserEntry || entry.score > prevUserEntry.score;
    const isNewGlobalRecord = entry.score > prevTopScore;

    const updatedBoard = normalizeArcadeGameBoard([
        ...prevBoard,
        {
            user_id: entry.user_id,
            username: cleanUser,
            score: Math.round(entry.score),
            updated_at: entry.updated_at || new Date().toISOString()
        }
    ]);

    const nextMap: ArcadeLeaderboardMap = {
        ...current,
        [gameId]: updatedBoard
    };

    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_ARCADE_LB_KEY, JSON.stringify(nextMap));
        } catch {}
    }

    if (isNewPersonalBest) {
        try {
            await supabase.from('uwu_graffiti_wall').upsert(
                {
                    id: SUPABASE_ARCADE_LB_ROW_ID,
                    pixels: { boards: nextMap },
                    updated_by: cleanUser,
                    updated_at: new Date().toISOString()
                },
                { onConflict: 'id' }
            );
        } catch {}
    }

    const rankIdx = updatedBoard.findIndex((e) => e.username.toLowerCase() === cleanUser);
    return {
        leaderboards: nextMap,
        isNewPersonalBest,
        isNewGlobalRecord,
        rank: rankIdx !== -1 ? rankIdx + 1 : null
    };
}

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
// SAKURA PARK OVERHAUL PERSISTENCE (Tips, 24h Bonfire Debates, Dojo Ranks, Koi Derby)
// Reuses `uwu_graffiti_wall` JSONB rows for zero-migration persistence
// ============================================================================

export async function recordWishLanternTip(
    lanternId: string,
    amount: number,
    tipperUsername: string
): Promise<WishLanternRecord[]> {
    const cleanTipper = tipperUsername.replace(/^@/, '').toLowerCase() || 'anon';
    const cleanAmount = Math.max(0, Math.round(amount));

    // B6-sql: Prefer 1-RTT atomic FOR UPDATE RPC
    try {
        const { data, error } = await supabase.rpc('park_mutate_lantern', {
            p_op: 'tip',
            p_payload: { lanternId, amount: cleanAmount }
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).lanterns)) {
            const clean = filterActiveLanterns((data as any).lanterns);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
    } catch {}

    const current = await loadActiveWishLanterns();
    const updated = current.map((l) =>
        l.id === lanternId ? { ...l, tips_total: (l.tips_total || 0) + cleanAmount } : l
    );

    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(updated));
        } catch {}
    }

    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_LANTERNS_ROW_ID,
                pixels: { lanterns: updated },
                updated_by: cleanTipper,
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}

    return updated;
}

// --- 1. BONFIRE 24H HOT-TAKE DEBATES ---
export interface DebateReply {
    id: string;
    username: string;
    side: 'A' | 'B';
    text: string;
    created_at: string;
    based: string[];
    ratio: string[];
}

export interface BonfireDebateRecord {
    id: string;
    author: string;
    prompt: string;
    sideA: string;
    sideB: string;
    votesA: string[];
    votesB: string[];
    stakeA: number;
    stakeB: number;
    replies: DebateReply[];
    created_at: string;
    expires_at: string;
}

const LOCAL_DEBATES_KEY = 'pfpuwu_sakura_debates_v1';
const SUPABASE_DEBATES_ROW_ID = 'sakura_debates_v1';

function buildStarterDebates(): BonfireDebateRecord[] {
    const now = Date.now();
    const exp = new Date(now + WISH_LANTERN_TTL_MS).toISOString();
    const ts = new Date(now).toISOString();
    return [
        {
            id: 'starter_btc_150k',
            author: 'shogun',
            prompt: 'BTC hits $150K before ETH makes a new ATH?',
            sideA: 'BTC FIRST',
            sideB: 'ETH FLIPS',
            votesA: ['shogun'],
            votesB: [],
            stakeA: 500,
            stakeB: 250,
            replies: [
                {
                    id: 'rep_1',
                    username: 'shogun',
                    side: 'A',
                    text: 'Institutional flows only know one ticker.',
                    created_at: ts,
                    based: ['shogun'],
                    ratio: []
                }
            ],
            created_at: ts,
            expires_at: exp
        },
        {
            id: 'starter_leverage_grass',
            author: 'ronin',
            prompt: 'Win at the Casino → retire to the park, or 2x on Samurai Revolver?',
            sideA: 'SPIN IT BACK',
            sideB: 'LOCK GAINS',
            votesA: ['ronin'],
            votesB: [],
            stakeA: 300,
            stakeB: 100,
            replies: [],
            created_at: new Date(now - 60000).toISOString(),
            expires_at: exp
        }
    ];
}

export function filterActiveDebates(list: BonfireDebateRecord[]): BonfireDebateRecord[] {
    const now = Date.now();
    const byId = new Map<string, BonfireDebateRecord>();
    for (const item of list || []) {
        if (!item || !item.id || !item.prompt || !item.sideA || !item.sideB) continue;
        const exp = new Date(item.expires_at).getTime();
        if (isNaN(exp) || exp <= now) continue;
        const prev = byId.get(item.id);
        const votesA = Array.from(new Set([...(prev?.votesA || []), ...(item.votesA || [])]));
        const votesB = Array.from(new Set([...(prev?.votesB || []), ...(item.votesB || [])]));

        const replyMap = new Map<string, DebateReply>();
        for (const r of [...(prev?.replies || []), ...(item.replies || [])]) {
            if (!r || !r.id || !r.text) continue;
            replyMap.set(r.id, {
                id: String(r.id),
                username: String(r.username || 'anon').replace(/^@/, '').toLowerCase(),
                side: r.side === 'B' ? 'B' : 'A',
                text: String(r.text).slice(0, 140),
                created_at: r.created_at || new Date().toISOString(),
                based: Array.isArray(r.based) ? Array.from(new Set(r.based)) : [],
                ratio: Array.isArray(r.ratio) ? Array.from(new Set(r.ratio)) : []
            });
        }

        byId.set(item.id, {
            id: String(item.id),
            author: String(item.author || 'anon').replace(/^@/, '').toLowerCase(),
            prompt: String(item.prompt).slice(0, 120),
            sideA: String(item.sideA).slice(0, 24),
            sideB: String(item.sideB).slice(0, 24),
            votesA,
            votesB,
            stakeA: Math.max(Number(prev?.stakeA || 0), Number(item.stakeA || 0)),
            stakeB: Math.max(Number(prev?.stakeB || 0), Number(item.stakeB || 0)),
            replies: Array.from(replyMap.values())
                .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
                .slice(0, 25),
            created_at: item.created_at,
            expires_at: item.expires_at
        });
    }
    return Array.from(byId.values())
        .sort((a, b) => b.stakeA + b.stakeB - (a.stakeA + a.stakeB))
        .slice(0, 20);
}

async function persistDebates(debates: BonfireDebateRecord[], actor: string): Promise<BonfireDebateRecord[]> {
    const clean = filterActiveDebates(debates);
    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(clean));
        } catch {}
    }
    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_DEBATES_ROW_ID,
                pixels: { debates: clean },
                updated_by: actor.replace(/^@/, '').toLowerCase() || 'shogun',
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}
    return clean;
}

export async function loadActiveBonfireDebates(): Promise<BonfireDebateRecord[]> {
    let localList: BonfireDebateRecord[] = [];
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_DEBATES_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) localList = filterActiveDebates(parsed);
            }
        } catch {}
    }

    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels')
            .eq('id', SUPABASE_DEBATES_ROW_ID)
            .maybeSingle();

        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const remoteArr = Array.isArray(p?.debates) ? p.debates : [];
            const merged = filterActiveDebates([...remoteArr, ...localList]);
            if (merged.length > 0) {
                if (typeof window !== 'undefined') {
                    try {
                        localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(merged));
                    } catch {}
                }
                return merged;
            }
        }
    } catch {}

    if (localList.length > 0) return localList;
    const starters = buildStarterDebates();
    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(starters));
        } catch {}
    }
    return starters;
}

async function mutateDebateViaRpc(
    op: 'create' | 'vote_stake' | 'reply' | 'react',
    payload: Record<string, unknown>
): Promise<BonfireDebateRecord[] | null> {
    try {
        const { data, error } = await supabase.rpc('park_mutate_debate', {
            p_op: op,
            p_payload: payload
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).debates)) {
            const clean = filterActiveDebates((data as any).debates);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
    } catch {}
    return null;
}

export async function saveNewBonfireDebate(debate: BonfireDebateRecord): Promise<BonfireDebateRecord[]> {
    const viaRpc = await mutateDebateViaRpc('create', debate as unknown as Record<string, unknown>);
    if (viaRpc) return viaRpc;
    const current = await loadActiveBonfireDebates();
    return persistDebates([debate, ...current], debate.author);
}

export async function voteOrStakeBonfireDebate(
    debateId: string,
    username: string,
    side: 'A' | 'B',
    stakeAmount = 0
): Promise<BonfireDebateRecord[]> {
    const cleanUser = username.replace(/^@/, '').toLowerCase();
    if (!cleanUser) return await loadActiveBonfireDebates();
    const viaRpc = await mutateDebateViaRpc('vote_stake', {
        debateId,
        side,
        stakeAmount: Math.max(0, Math.round(stakeAmount))
    });
    if (viaRpc) return viaRpc;

    const current = await loadActiveBonfireDebates();
    const updated = current.map((d) => {
        if (d.id !== debateId) return d;
        const votesA = side === 'A' ? Array.from(new Set([...d.votesA, cleanUser])) : d.votesA.filter((u) => u !== cleanUser);
        const votesB = side === 'B' ? Array.from(new Set([...d.votesB, cleanUser])) : d.votesB.filter((u) => u !== cleanUser);
        const extra = Math.max(0, Math.round(stakeAmount));
        return {
            ...d,
            votesA,
            votesB,
            stakeA: side === 'A' ? d.stakeA + extra : d.stakeA,
            stakeB: side === 'B' ? d.stakeB + extra : d.stakeB
        };
    });
    return persistDebates(updated, cleanUser);
}

export async function addBonfireDebateReply(
    debateId: string,
    reply: DebateReply
): Promise<BonfireDebateRecord[]> {
    const viaRpc = await mutateDebateViaRpc('reply', {
        debateId,
        id: reply.id,
        side: reply.side,
        text: reply.text,
        created_at: reply.created_at
    });
    if (viaRpc) return viaRpc;

    const current = await loadActiveBonfireDebates();
    const updated = current.map((d) =>
        d.id === debateId ? { ...d, replies: [reply, ...d.replies].slice(0, 25) } : d
    );
    return persistDebates(updated, reply.username);
}

export async function toggleDebateReplyReaction(
    debateId: string,
    replyId: string,
    username: string,
    kind: 'based' | 'ratio'
): Promise<BonfireDebateRecord[]> {
    const cleanUser = username.replace(/^@/, '').toLowerCase();
    if (!cleanUser) return await loadActiveBonfireDebates();
    const viaRpc = await mutateDebateViaRpc('react', { debateId, replyId, kind });
    if (viaRpc) return viaRpc;

    const current = await loadActiveBonfireDebates();
    const updated = current.map((d) => {
        if (d.id !== debateId) return d;
        return {
            ...d,
            replies: d.replies.map((r) => {
                if (r.id !== replyId) return r;
                const list = r[kind];
                const nextList = list.includes(cleanUser)
                    ? list.filter((u) => u !== cleanUser)
                    : [...list, cleanUser];
                return { ...r, [kind]: nextList };
            })
        };
    });
    return persistDebates(updated, cleanUser);
}

// --- 2. SAKURA DOJO WIN-STREAK LEADERBOARD ---
export interface DojoLeaderboardEntry {
    username: string;
    wins: number;
    best_streak: number;
    total_won_uwu: number;
    favorite_game: 'revolver' | 'gomoku';
    updated_at: string;
}

const LOCAL_DOJO_LB_KEY = 'pfpuwu_sakura_dojo_board_v1';
const SUPABASE_DOJO_LB_ROW_ID = 'sakura_dojo_board_v1';

function normalizeDojoBoard(list: DojoLeaderboardEntry[]): DojoLeaderboardEntry[] {
    const byUser = new Map<string, DojoLeaderboardEntry>();
    for (const item of list || []) {
        if (!item || !item.username) continue;
        const cleanUser = String(item.username).replace(/^@/, '').toLowerCase();
        if (!cleanUser || /^anon\d*$/i.test(cleanUser)) continue;
        const prev = byUser.get(cleanUser);
        const wins = Math.max(prev?.wins || 0, Number(item.wins || 0));
        const best_streak = Math.max(prev?.best_streak || 0, Number(item.best_streak || 0));
        const total_won_uwu = Math.max(prev?.total_won_uwu || 0, Number(item.total_won_uwu || 0));
        byUser.set(cleanUser, {
            username: cleanUser,
            wins,
            best_streak,
            total_won_uwu,
            favorite_game: item.favorite_game === 'gomoku' ? 'gomoku' : 'revolver',
            updated_at: item.updated_at || new Date().toISOString()
        });
    }
    return Array.from(byUser.values())
        .sort((a, b) => b.wins - a.wins || b.best_streak - a.best_streak || b.total_won_uwu - a.total_won_uwu)
        .slice(0, 15);
}

export async function loadDojoLeaderboard(): Promise<DojoLeaderboardEntry[]> {
    let localBoard: DojoLeaderboardEntry[] = [];
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_DOJO_LB_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) localBoard = normalizeDojoBoard(parsed);
            }
        } catch {}
    }
    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels')
            .eq('id', SUPABASE_DOJO_LB_ROW_ID)
            .maybeSingle();
        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const merged = normalizeDojoBoard([...(Array.isArray(p?.entries) ? p.entries : []), ...localBoard]);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_DOJO_LB_KEY, JSON.stringify(merged));
                } catch {}
            }
            return merged;
        }
    } catch {}
    return localBoard;
}

export async function recordDojoVictory(
    username: string,
    game: 'revolver' | 'gomoku',
    currentStreak: number,
    netWon: number
): Promise<DojoLeaderboardEntry[]> {
    const cleanUser = username.replace(/^@/, '').toLowerCase();
    if (!cleanUser) return await loadDojoLeaderboard();

    // B6-sql: Prefer 1-RTT atomic FOR UPDATE RPC
    try {
        const { data, error } = await supabase.rpc('park_record_dojo_victory', {
            p_game: game,
            p_streak: Math.max(1, Math.round(currentStreak)),
            p_net_won: Math.max(0, Math.round(netWon))
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).entries)) {
            const clean = normalizeDojoBoard((data as any).entries);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_DOJO_LB_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
    } catch {}

    const current = await loadDojoLeaderboard();
    const existing = current.find((e) => e.username === cleanUser);
    const updatedEntry: DojoLeaderboardEntry = {
        username: cleanUser,
        wins: (existing?.wins || 0) + 1,
        best_streak: Math.max(existing?.best_streak || 0, currentStreak),
        total_won_uwu: (existing?.total_won_uwu || 0) + Math.max(0, Math.round(netWon)),
        favorite_game: game,
        updated_at: new Date().toISOString()
    };

    const nextBoard = normalizeDojoBoard([...current.filter((e) => e.username !== cleanUser), updatedEntry]);
    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_DOJO_LB_KEY, JSON.stringify(nextBoard));
        } catch {}
    }
    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_DOJO_LB_ROW_ID,
                pixels: { entries: nextBoard },
                updated_by: cleanUser,
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}
    return nextBoard;
}

// --- 3. MIDNIGHT KOI DERBY RECORDS ---
export interface KoiDerbyRecord {
    id: string;
    username: string;
    koi_name: string;
    multiplier: number;
    payout: number;
    created_at: string;
}

const LOCAL_DERBY_REC_KEY = 'pfpuwu_sakura_derby_records_v1';
const SUPABASE_DERBY_REC_ROW_ID = 'sakura_derby_records_v1';

function normalizeDerbyRecords(list: KoiDerbyRecord[]): KoiDerbyRecord[] {
    const byId = new Map<string, KoiDerbyRecord>();
    for (const item of list || []) {
        if (!item || !item.id || !item.username) continue;
        byId.set(item.id, {
            id: String(item.id),
            username: String(item.username).replace(/^@/, '').toLowerCase(),
            koi_name: String(item.koi_name || 'Koi'),
            multiplier: Number(item.multiplier || 1),
            payout: Math.round(Number(item.payout || 0)),
            created_at: item.created_at || new Date().toISOString()
        });
    }
    return Array.from(byId.values())
        .sort((a, b) => b.payout - a.payout || b.multiplier - a.multiplier)
        .slice(0, 10);
}

export async function loadKoiDerbyRecords(): Promise<KoiDerbyRecord[]> {
    let localRecs: KoiDerbyRecord[] = [];
    if (typeof window !== 'undefined') {
        try {
            const raw = localStorage.getItem(LOCAL_DERBY_REC_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) localRecs = normalizeDerbyRecords(parsed);
            }
        } catch {}
    }
    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels')
            .eq('id', SUPABASE_DERBY_REC_ROW_ID)
            .maybeSingle();
        if (!error && data?.pixels) {
            const p = data.pixels as any;
            const merged = normalizeDerbyRecords([...(Array.isArray(p?.records) ? p.records : []), ...localRecs]);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_DERBY_REC_KEY, JSON.stringify(merged));
                } catch {}
            }
            return merged;
        }
    } catch {}
    return localRecs;
}

export async function saveKoiDerbyRecord(rec: KoiDerbyRecord): Promise<KoiDerbyRecord[]> {
    // B6-sql: Prefer 1-RTT atomic FOR UPDATE RPC
    try {
        const { data, error } = await supabase.rpc('park_record_derby_win', {
            p_record: rec
        });
        if (!error && data && (data as any).ok && Array.isArray((data as any).records)) {
            const clean = normalizeDerbyRecords((data as any).records);
            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(LOCAL_DERBY_REC_KEY, JSON.stringify(clean));
                } catch {}
            }
            return clean;
        }
    } catch {}

    const current = await loadKoiDerbyRecords();
    const next = normalizeDerbyRecords([rec, ...current]);
    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_DERBY_REC_KEY, JSON.stringify(next));
        } catch {}
    }
    try {
        await supabase.from('uwu_graffiti_wall').upsert(
            {
                id: SUPABASE_DERBY_REC_ROW_ID,
                pixels: { records: next },
                updated_by: rec.username.replace(/^@/, '').toLowerCase() || 'koi',
                updated_at: new Date().toISOString()
            },
            { onConflict: 'id' }
        );
    } catch {}
    return next;
}

export interface BatchedParkData {
    wishLanterns: WishLanternRecord[];
    sakuraDebates: BonfireDebateRecord[];
    dojoLeaderboard: DojoLeaderboardEntry[];
    derbyRecords: KoiDerbyRecord[];
}

/**
 * Fetches all 4 Sakura Park state blobs in a single PostgREST `.in('id', ...)` round trip
 * instead of 4 separate HTTP queries on boot or zone entry.
 */
export async function loadAllParkDataBatched(): Promise<BatchedParkData> {
    let localLanterns: WishLanternRecord[] = [];
    let localDebates: BonfireDebateRecord[] = [];
    let localDojo: DojoLeaderboardEntry[] = [];
    let localDerby: KoiDerbyRecord[] = [];

    if (typeof window !== 'undefined') {
        try {
            const rawL = localStorage.getItem(LOCAL_LANTERNS_KEY);
            if (rawL) {
                const p = JSON.parse(rawL);
                if (Array.isArray(p)) localLanterns = filterActiveLanterns(p);
            }
        } catch {}
        try {
            const rawD = localStorage.getItem(LOCAL_DEBATES_KEY);
            if (rawD) {
                const p = JSON.parse(rawD);
                if (Array.isArray(p)) localDebates = filterActiveDebates(p);
            }
        } catch {}
        try {
            const rawJ = localStorage.getItem(LOCAL_DOJO_LB_KEY);
            if (rawJ) {
                const p = JSON.parse(rawJ);
                if (Array.isArray(p)) localDojo = normalizeDojoBoard(p);
            }
        } catch {}
        try {
            const rawR = localStorage.getItem(LOCAL_DERBY_REC_KEY);
            if (rawR) {
                const p = JSON.parse(rawR);
                if (Array.isArray(p)) localDerby = normalizeDerbyRecords(p);
            }
        } catch {}
    }

    let wishLanterns = localLanterns;
    let sakuraDebates = localDebates;
    let dojoLeaderboard = localDojo;
    let derbyRecords = localDerby;

    try {
        const { data, error } = await supabase
            .from('uwu_graffiti_wall')
            .select('id, pixels')
            .in('id', [
                SUPABASE_LANTERNS_ROW_ID,
                SUPABASE_DEBATES_ROW_ID,
                SUPABASE_DOJO_LB_ROW_ID,
                SUPABASE_DERBY_REC_ROW_ID
            ]);

        if (!error && Array.isArray(data)) {
            for (const row of data as Array<{ id: string; pixels: any }>) {
                const p = row?.pixels;
                if (!p) continue;
                if (row.id === SUPABASE_LANTERNS_ROW_ID) {
                    const remoteArr = Array.isArray(p?.lanterns) ? p.lanterns : Array.isArray(p) ? p : [];
                    wishLanterns = filterActiveLanterns([...remoteArr, ...localLanterns]);
                    if (typeof window !== 'undefined') {
                        try {
                            localStorage.setItem(LOCAL_LANTERNS_KEY, JSON.stringify(wishLanterns));
                        } catch {}
                    }
                } else if (row.id === SUPABASE_DEBATES_ROW_ID) {
                    const remoteArr = Array.isArray(p?.debates) ? p.debates : [];
                    const merged = filterActiveDebates([...remoteArr, ...localDebates]);
                    if (merged.length > 0) {
                        sakuraDebates = merged;
                        if (typeof window !== 'undefined') {
                            try {
                                localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(sakuraDebates));
                            } catch {}
                        }
                    }
                } else if (row.id === SUPABASE_DOJO_LB_ROW_ID) {
                    const remoteArr = Array.isArray(p?.entries) ? p.entries : [];
                    dojoLeaderboard = normalizeDojoBoard([...remoteArr, ...localDojo]);
                    if (typeof window !== 'undefined') {
                        try {
                            localStorage.setItem(LOCAL_DOJO_LB_KEY, JSON.stringify(dojoLeaderboard));
                        } catch {}
                    }
                } else if (row.id === SUPABASE_DERBY_REC_ROW_ID) {
                    const remoteArr = Array.isArray(p?.records) ? p.records : [];
                    derbyRecords = normalizeDerbyRecords([...remoteArr, ...localDerby]);
                    if (typeof window !== 'undefined') {
                        try {
                            localStorage.setItem(LOCAL_DERBY_REC_KEY, JSON.stringify(derbyRecords));
                        } catch {}
                    }
                }
            }
        }
    } catch {}

    if (sakuraDebates.length === 0) {
        sakuraDebates = buildStarterDebates();
        if (typeof window !== 'undefined') {
            try {
                localStorage.setItem(LOCAL_DEBATES_KEY, JSON.stringify(sakuraDebates));
            } catch {}
        }
    }

    return {
        wishLanterns,
        sakuraDebates,
        dojoLeaderboard,
        derbyRecords
    };
}
