// src/lib/game/economy/parkEconomy.ts
/**
 * Lazy-loaded Sakura Park persistence module (Wish Lanterns, 24h Bonfire Debates,
 * Sakura Dojo Leaderboard, Midnight Koi Derby Records, batched Park load).
 * Extracted from `worldEconomy.ts` so Park logic stays out of `world_entry_js`.
 */

import { supabase } from '$lib/supabaseClient';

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

export async function recordWishLanternTip(
    lanternId: string,
    amount: number,
    tipperUsername: string
): Promise<WishLanternRecord[]> {
    const cleanTipper = tipperUsername.replace(/^@/, '').toLowerCase() || 'anon';
    const cleanAmount = Math.max(0, Math.round(amount));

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
