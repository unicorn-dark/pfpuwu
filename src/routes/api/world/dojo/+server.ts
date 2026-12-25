// src/routes/api/world/dojo/+server.ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { PUBLIC_SUPABASE_URL } from '$env/static/public';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
    DOJO_VALID_WAGERS,
    applyDuelAction,
    applyForfeitOrTimeout,
    createInitialMatchState,
    otherDuelRole,
    toPublicView,
    type DuelActionKind,
    type DuelParticipant,
    type DuelRole,
    type ShotgunMatchState
} from '$lib/game/activities/shotgunDuel';
import {
    ServerTimingCollector,
    isServerTimingAuthorized
} from '$lib/server/serverTiming';
import { verifySupabaseJwtLocally } from '$lib/server/supabaseJwt';

function timedJson(timing: ServerTimingCollector, body: unknown, status?: number) {
    const headers = timing.applyHeaders();
    const hasHeaders = Object.keys(headers).length > 0;
    if (status !== undefined || hasHeaders) {
        return json(body, {
            ...(status !== undefined ? { status } : {}),
            ...(hasHeaders ? { headers } : {})
        });
    }
    return json(body);
}

const LOBBY_TTL_MS = 90_000;
const VALID_WAGER_SET = new Set<number>(DOJO_VALID_WAGERS);
const VALID_MOVES = new Set<DuelActionKind>(['fire', 'peek', 'sake', 'saw', 'cuffs']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function csprng(): number {
    return randomBytes(4).readUInt32BE(0) / 0x100000000;
}

function getSupabaseAdmin(): { admin: SupabaseClient | null; error?: string } {
    const supabaseUrl = env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL || PUBLIC_SUPABASE_URL;
    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
        return { admin: null, error: 'Dojo server is not configured.' };
    }
    return {
        admin: createClient(supabaseUrl, serviceRoleKey, {
            auth: { autoRefreshToken: false, persistSession: false }
        })
    };
}

function isMissingDojoRpcError(
    error: { code?: string; message?: string } | null | undefined,
    fnName: string
): boolean {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '').toLowerCase();
    return (
        code === '42883' ||
        code === 'PGRST202' ||
        msg.includes('unknown rpc') ||
        msg.includes('could not find the function') ||
        msg.includes(fnName.toLowerCase())
    );
}

async function authenticateRequest(
    request: Request,
    admin: SupabaseClient,
    allowLocalJwt = false
): Promise<{ userId: string } | { response: Response }> {
    const authHeader = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const accessToken = match?.[1]?.trim() || '';
    if (!accessToken) {
        return { response: json({ ok: false, error: 'Authentication required' }, { status: 401 }) };
    }
    if (allowLocalJwt) {
        const supabaseUrl = env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL || PUBLIC_SUPABASE_URL;
        const verified = await verifySupabaseJwtLocally(accessToken, {
            supabaseUrl,
            jwksUrl: env.SUPABASE_JWKS_URL
        });
        if (verified?.userId) {
            return { userId: verified.userId };
        }
    }
    const { data, error } = await admin.auth.getUser(accessToken);
    if (error || !data?.user?.id) {
        return {
            response: json({ ok: false, error: 'Invalid or expired session token' }, { status: 401 })
        };
    }
    return { userId: data.user.id };
}

async function escrowTransfer(
    admin: SupabaseClient,
    userId: string,
    delta: number
): Promise<{ ok: boolean; newBalance?: number; error?: string }> {
    const { data, error } = await admin.rpc('dojo_escrow_transfer', {
        p_user_id: userId,
        p_delta: Math.round(delta)
    });
    if (error) {
        return { ok: false, error: error.message || 'Escrow transfer failed.' };
    }
    const res = data as { ok?: boolean; new_balance?: number; error?: string } | null;
    if (!res?.ok) {
        return {
            ok: false,
            newBalance: typeof res?.new_balance === 'number' ? Number(res.new_balance) : undefined,
            error: res?.error || 'Insufficient $UWU for wager.'
        };
    }
    return {
        ok: true,
        newBalance: typeof res.new_balance === 'number' ? Number(res.new_balance) : undefined
    };
}

async function loadUserChipBalance(admin: SupabaseClient, userId: string): Promise<number | undefined> {
    try {
        const { data } = await admin
            .from('uwu_world_players')
            .select('chips')
            .eq('user_id', userId)
            .maybeSingle();
        if (data && typeof data.chips === 'number') {
            return Math.max(0, Math.round(data.chips));
        }
        if (data && data.chips != null) {
            const parsed = Number(data.chips);
            if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
        }
    } catch {}
    return undefined;
}

async function loadParticipant(
    admin: SupabaseClient,
    userId: string,
    fallbackAvatarUrl?: string
): Promise<DuelParticipant> {
    let username = 'duelist';
    let avatarUrl = '/unicorn.png';

    if (
        typeof fallbackAvatarUrl === 'string' &&
        fallbackAvatarUrl.length > 0 &&
        fallbackAvatarUrl.length < 512 &&
        (fallbackAvatarUrl.startsWith('/') || fallbackAvatarUrl.startsWith('https://'))
    ) {
        avatarUrl = fallbackAvatarUrl;
    }

    try {
        const { data: playerRow } = await admin
            .from('uwu_world_players')
            .select('x_username, avatar_url')
            .eq('user_id', userId)
            .maybeSingle();
        if (playerRow?.x_username) {
            username = String(playerRow.x_username).replace(/^@/, '').toLowerCase();
        }
        if (
            playerRow?.avatar_url &&
            typeof playerRow.avatar_url === 'string' &&
            !playerRow.avatar_url.startsWith('data:image/')
        ) {
            avatarUrl = playerRow.avatar_url;
        }
    } catch {}

    if (username === 'duelist') {
        try {
            const { data: prof } = await admin
                .from('profiles')
                .select('x_username, avatar_url')
                .eq('id', userId)
                .maybeSingle();
            if (prof?.x_username) {
                username = String(prof.x_username).replace(/^@/, '').toLowerCase();
            }
            if (
                prof?.avatar_url &&
                typeof prof.avatar_url === 'string' &&
                !prof.avatar_url.startsWith('data:image/')
            ) {
                avatarUrl = prof.avatar_url;
            }
        } catch {}
    }

    return { id: userId, username, avatarUrl };
}

function sanitizeStateForStorage(state: ShotgunMatchState): Record<string, unknown> {
    const { shells: _shells, ...rest } = state;
    return rest as Record<string, unknown>;
}

function stateFromRow(row: any): ShotgunMatchState {
    const stored = (row.state_json || {}) as Partial<ShotgunMatchState>;
    const shells = Array.isArray(row.shells) ? row.shells.map(Boolean) : [];
    const status: 'active' | 'finished' = row.status === 'finished' ? 'finished' : 'active';
    return {
        matchId: String(row.id),
        host: stored.host || { id: String(row.host_id), username: 'host', avatarUrl: '/unicorn.png' },
        guest:
            stored.guest ||
            { id: String(row.guest_id || ''), username: 'challenger', avatarUrl: '/unicorn.png' },
        wager: Number(row.wager || 0),
        pot: Number(stored.pot ?? Number(row.wager || 0) * 2),
        status,
        winnerRole: (stored.winnerRole ?? null) as DuelRole | null,
        endReason: (stored.endReason ?? null) as 'ko' | 'forfeit' | 'timeout' | null,
        shells,
        shellIdx: Number(stored.shellIdx ?? 0),
        spentHistory: Array.isArray(stored.spentHistory) ? stored.spentHistory : [],
        hostHp: Number(stored.hostHp ?? 4),
        guestHp: Number(stored.guestHp ?? 4),
        maxHp: Number(stored.maxHp ?? 4),
        turn: stored.turn === 'guest' ? 'guest' : 'host',
        sawActive: Boolean(stored.sawActive),
        cuffedRole:
            stored.cuffedRole === 'host' || stored.cuffedRole === 'guest'
                ? stored.cuffedRole
                : null,
        roundNumber: Number(stored.roundNumber ?? 1),
        suddenDeath: Boolean(stored.suddenDeath),
        hostItems: Array.isArray(stored.hostItems) ? stored.hostItems : [],
        guestItems: Array.isArray(stored.guestItems) ? stored.guestItems : [],
        version: Number(row.version ?? 0),
        eventSeq: Number(stored.eventSeq ?? 0),
        turnExpiresAt: row.turn_expires_at || stored.turnExpiresAt || null,
        lastEvent: stored.lastEvent ?? null
    };
}

function lobbyFromRow(row: any) {
    const stored = row.state_json || {};
    const host = stored.host || { id: String(row.host_id), username: 'duelist', avatarUrl: '/unicorn.png' };
    return {
        matchId: String(row.id),
        hostId: String(row.host_id),
        hostUsername: String(host.username || 'duelist'),
        hostAvatarUrl: String(host.avatarUrl || '/unicorn.png'),
        wager: Number(row.wager || 0),
        targetUserId: stored.targetUserId ? String(stored.targetUserId) : null,
        ts: Date.parse(row.created_at || '') || Date.now()
    };
}

async function recordPvpStatsBestEffort(
    admin: SupabaseClient,
    winnerId: string,
    loserId: string,
    wager: number
) {
    try {
        const [{ data: wRow }, { data: lRow }] = await Promise.all([
            admin
                .from('uwu_world_players')
                .select('wins, net_profit')
                .eq('user_id', winnerId)
                .maybeSingle(),
            admin
                .from('uwu_world_players')
                .select('losses, net_profit')
                .eq('user_id', loserId)
                .maybeSingle()
        ]);
        const tasks: PromiseLike<unknown>[] = [];
        if (wRow) {
            tasks.push(
                admin
                    .from('uwu_world_players')
                    .update({
                        wins: Number(wRow.wins || 0) + 1,
                        net_profit: Number(wRow.net_profit || 0) + Math.round(wager),
                        updated_at: new Date().toISOString()
                    })
                    .eq('user_id', winnerId)
            );
        }
        if (lRow) {
            tasks.push(
                admin
                    .from('uwu_world_players')
                    .update({
                        losses: Number(lRow.losses || 0) + 1,
                        net_profit: Number(lRow.net_profit || 0) - Math.round(wager),
                        updated_at: new Date().toISOString()
                    })
                    .eq('user_id', loserId)
            );
        }
        await Promise.all(tasks);
    } catch {}
}

async function cancelStaleOpenLobbiesForHost(admin: SupabaseClient, hostId: string) {
    const cutoffIso = new Date(Date.now() - LOBBY_TTL_MS).toISOString();
    // B8-sql: Single-RTT atomic SKIP LOCKED stale lobby sweep + refund
    const { error: rpcErr } = await admin.rpc('dojo_cancel_stale_lobbies', {
        p_host_id: hostId,
        p_cutoff: cutoffIso,
        p_cancel_all: false
    });
    if (!rpcErr) return;
    if (!isMissingDojoRpcError(rpcErr, 'dojo_cancel_stale_lobbies')) return;

    // Pre-migration fallback
    const { data: staleRows } = await admin
        .from('dojo_matches')
        .select('id, wager, version')
        .eq('host_id', hostId)
        .eq('status', 'open')
        .lt('created_at', cutoffIso);

    if (!Array.isArray(staleRows) || staleRows.length === 0) return;

    for (const row of staleRows) {
        const { data: updated } = await admin
            .from('dojo_matches')
            .update({
                status: 'cancelled',
                version: Number(row.version || 0) + 1,
                updated_at: new Date().toISOString()
            })
            .eq('id', row.id)
            .eq('status', 'open')
            .eq('version', row.version)
            .select('id')
            .maybeSingle();

        if (updated?.id) {
            await escrowTransfer(admin, hostId, Number(row.wager || 0));
        }
    }
}

export const GET: RequestHandler = async ({ request, url, cookies }) => {
    const timing = new ServerTimingCollector(
        isServerTimingAuthorized(cookies, env.ADMIN_PASSWORD)
    );
    try {
        const { admin, error: cfgErr } = getSupabaseAdmin();
        if (!admin) return timedJson(timing, { ok: false, error: cfgErr }, 500);

        const auth = await timing.timeAsync('auth', () => authenticateRequest(request, admin, true));
        if ('response' in auth) return auth.response;
        const { userId } = auth;

        const matchId = (url.searchParams.get('matchId') || '').trim();
        if (matchId) {
            if (!UUID_RE.test(matchId)) {
                return timedJson(timing, { ok: false, error: 'Invalid matchId.' }, 400);
            }
            const { data: row, error } = await timing.timeAsync(
                'match',
                async () =>
                    await admin
                        .from('dojo_matches')
                        .select('*')
                        .eq('id', matchId)
                        .maybeSingle()
            );

            if (error || !row) {
                return timedJson(timing, { ok: false, error: 'Match not found.' }, 404);
            }
            if (row.status !== 'open' && row.host_id !== userId && row.guest_id !== userId) {
                return timedJson(timing, { ok: false, error: 'Forbidden.' }, 403);
            }

            // B8-client conditional poll: skip loadUserChipBalance when match version is unchanged
            // AND status !== 'finished' (terminal finished polls ALWAYS return authoritative myChips!).
            const sinceVersionRaw = url.searchParams.get('sinceVersion');
            const sinceVersion =
                sinceVersionRaw !== null && sinceVersionRaw !== ''
                    ? parseInt(sinceVersionRaw, 10)
                    : Number.NaN;
            if (
                Number.isFinite(sinceVersion) &&
                Number(row.version ?? -1) === sinceVersion &&
                row.status !== 'finished'
            ) {
                return timedJson(timing, {
                    ok: true,
                    unchanged: true,
                    status: row.status,
                    version: Number(row.version ?? 0)
                });
            }

            const myChips = await timing.timeAsync('chips', () => loadUserChipBalance(admin, userId));
            return timedJson(timing, {
                ok: true,
                status: row.status,
                view: row.status === 'open' || row.status === 'cancelled' ? null : toPublicView(stateFromRow(row)),
                myChips
            });
        }

        // List open lobbies (after lazily expiring caller's own stale open lobbies)
        await timing.timeAsync('stale', () => cancelStaleOpenLobbiesForHost(admin, userId));
        const cutoffIso = new Date(Date.now() - LOBBY_TTL_MS).toISOString();
        const { data: openRows } = await timing.timeAsync(
            'match',
            async () =>
                await admin
                    .from('dojo_matches')
                    .select('id, host_id, wager, status, state_json, created_at')
                    .eq('status', 'open')
                    .gte('created_at', cutoffIso)
                    .order('created_at', { ascending: false })
                    .limit(20)
        );

        const lobbies = Array.isArray(openRows) ? openRows.map(lobbyFromRow) : [];
        const myOpenLobby = lobbies.find((l) => l.hostId === userId) || null;
        const myChips = await timing.timeAsync('chips', () => loadUserChipBalance(admin, userId));

        return timedJson(timing, {
            ok: true,
            lobbies,
            myOpenMatchId: myOpenLobby?.matchId || null,
            myChips
        });
    } catch (err: any) {
        return timedJson(timing, { ok: false, error: err?.message || 'Internal dojo error' }, 500);
    }
};

export const POST: RequestHandler = async ({ request, cookies }) => {
    const timing = new ServerTimingCollector(
        isServerTimingAuthorized(cookies, env.ADMIN_PASSWORD)
    );
    try {
        const { admin, error: cfgErr } = getSupabaseAdmin();
        if (!admin) return timedJson(timing, { ok: false, error: cfgErr }, 500);

        const auth = await timing.timeAsync('auth', () => authenticateRequest(request, admin));
        if ('response' in auth) return auth.response;
        const { userId } = auth;

        let body: Record<string, any>;
        try {
            body = (await request.json()) || {};
        } catch {
            return json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
        }

        const action = String(body.action || '');

        if (action === 'create') {
            const wager = Number(body.wager);
            if (!VALID_WAGER_SET.has(wager)) {
                return json(
                    { ok: false, error: `Invalid wager. Allowed: ${DOJO_VALID_WAGERS.join(', ')}.` },
                    { status: 400 }
                );
            }

            const rawTarget = typeof body.targetUserId === 'string' ? body.targetUserId.trim() : '';
            const targetUserId = rawTarget && UUID_RE.test(rawTarget) && rawTarget !== userId ? rawTarget : null;
            const host = await loadParticipant(admin, userId, body.avatarUrl);

            // B8-sql: Single-transaction cancel prior lobbies + debit escrow + insert open match
            const { data: atomicCreate, error: createRpcErr } = await timing.timeAsync(
                'escrow',
                async () =>
                    await admin.rpc('dojo_create_match_escrow', {
                        p_host_id: userId,
                        p_wager: wager,
                        p_state_json: { host, targetUserId }
                    })
            );

            if (!createRpcErr && atomicCreate) {
                const res = atomicCreate as {
                    ok?: boolean;
                    error?: string;
                    new_balance?: number;
                    match?: any;
                };
                if (!res.ok || !res.match) {
                    return timedJson(
                        timing,
                        {
                            ok: false,
                            error: res.error || 'Insufficient $UWU.',
                            myChips:
                                typeof res.new_balance === 'number'
                                    ? Number(res.new_balance)
                                    : undefined
                        },
                        400
                    );
                }
                return timedJson(timing, {
                    ok: true,
                    lobby: lobbyFromRow(res.match),
                    myChips:
                        typeof res.new_balance === 'number' ? Number(res.new_balance) : undefined
                });
            }

            if (createRpcErr && !isMissingDojoRpcError(createRpcErr, 'dojo_create_match_escrow')) {
                return timedJson(timing, { ok: false, error: createRpcErr.message || 'Could not open table.' }, 500);
            }

            // Pre-migration fallback: cancel & refund any existing open lobbies owned by this host
            const { data: existingOpen } = await admin
                .from('dojo_matches')
                .select('id, wager, version')
                .eq('host_id', userId)
                .eq('status', 'open');

            if (Array.isArray(existingOpen)) {
                for (const prev of existingOpen) {
                    const { data: cancelled } = await admin
                        .from('dojo_matches')
                        .update({
                            status: 'cancelled',
                            version: Number(prev.version || 0) + 1,
                            updated_at: new Date().toISOString()
                        })
                        .eq('id', prev.id)
                        .eq('status', 'open')
                        .eq('version', prev.version)
                        .select('id')
                        .maybeSingle();
                    if (cancelled?.id) {
                        await escrowTransfer(admin, userId, Number(prev.wager || 0));
                    }
                }
            }

            const debit = await escrowTransfer(admin, userId, -wager);
            if (!debit.ok) {
                return json(
                    { ok: false, error: debit.error || 'Insufficient $UWU.', myChips: debit.newBalance },
                    { status: 400 }
                );
            }

            const nowIso = new Date().toISOString();
            const { data: inserted, error: insertErr } = await admin
                .from('dojo_matches')
                .insert({
                    host_id: userId,
                    wager,
                    status: 'open',
                    shells: [],
                    state_json: { host, targetUserId },
                    version: 0,
                    created_at: nowIso,
                    updated_at: nowIso
                })
                .select('id, host_id, wager, state_json, created_at')
                .single();

            if (insertErr || !inserted) {
                const refund = await escrowTransfer(admin, userId, +wager);
                return json(
                    {
                        ok: false,
                        error: insertErr?.message || 'Could not open table.',
                        myChips: refund.newBalance
                    },
                    { status: 500 }
                );
            }

            return json({
                ok: true,
                lobby: lobbyFromRow(inserted),
                myChips: debit.newBalance
            });
        }

        if (action === 'cancel') {
            const matchId = String(body.matchId || '').trim();
            if (!UUID_RE.test(matchId)) {
                return json({ ok: false, error: 'Invalid matchId.' }, { status: 400 });
            }

            // B8-sql: Single-transaction cancel + refund
            const { data: atomicCancel, error: cancelRpcErr } = await timing.timeAsync(
                'escrow',
                async () =>
                    await admin.rpc('dojo_cancel_lobby_escrow', {
                        p_match_id: matchId,
                        p_host_id: userId
                    })
            );
            if (!cancelRpcErr && atomicCancel) {
                const res = atomicCancel as {
                    ok?: boolean;
                    status_code?: number;
                    error?: string;
                    new_balance?: number;
                };
                if (!res.ok) {
                    return timedJson(
                        timing,
                        {
                            ok: false,
                            error: res.error || 'Could not cancel table.',
                            myChips:
                                typeof res.new_balance === 'number'
                                    ? Number(res.new_balance)
                                    : undefined
                        },
                        res.status_code || 409
                    );
                }
                return timedJson(timing, {
                    ok: true,
                    myChips:
                        typeof res.new_balance === 'number' ? Number(res.new_balance) : undefined
                });
            }

            const { data: row } = await admin
                .from('dojo_matches')
                .select('id, host_id, wager, status, version')
                .eq('id', matchId)
                .maybeSingle();

            if (!row) {
                return json({ ok: false, error: 'Match not found.' }, { status: 404 });
            }
            if (row.host_id !== userId) {
                return json({ ok: false, error: 'Only host can cancel.' }, { status: 403 });
            }
            if (row.status !== 'open') {
                const myChips = await loadUserChipBalance(admin, userId);
                return json({ ok: false, error: 'Table is no longer open.', myChips }, { status: 409 });
            }

            const { data: updated } = await admin
                .from('dojo_matches')
                .update({
                    status: 'cancelled',
                    version: Number(row.version || 0) + 1,
                    updated_at: new Date().toISOString()
                })
                .eq('id', matchId)
                .eq('status', 'open')
                .eq('version', row.version)
                .select('id')
                .maybeSingle();

            let myChips: number | undefined;
            if (updated?.id) {
                const refund = await escrowTransfer(admin, userId, Number(row.wager || 0));
                myChips = refund.newBalance;
            } else {
                myChips = await loadUserChipBalance(admin, userId);
                return json({ ok: false, error: 'Table already changed.', myChips }, { status: 409 });
            }

            return json({ ok: true, myChips });
        }

        if (action === 'join') {
            const matchId = String(body.matchId || '').trim();
            if (!UUID_RE.test(matchId)) {
                return json({ ok: false, error: 'Invalid matchId.' }, { status: 400 });
            }
            const { data: row } = await admin
                .from('dojo_matches')
                .select('*')
                .eq('id', matchId)
                .maybeSingle();

            if (!row || row.status !== 'open') {
                return json({ ok: false, error: 'Table is no longer open.' }, { status: 409 });
            }
            if (row.host_id === userId) {
                return json({ ok: false, error: 'Cannot join your own table.' }, { status: 400 });
            }
            const storedMeta = row.state_json || {};
            if (storedMeta.targetUserId && storedMeta.targetUserId !== userId) {
                return json({ ok: false, error: 'This duel is reserved for another challenger.' }, { status: 403 });
            }

            const wager = Number(row.wager || 0);
            const host: DuelParticipant =
                storedMeta.host || (await loadParticipant(admin, String(row.host_id)));
            const guest = await loadParticipant(admin, userId, body.avatarUrl);
            const init = createInitialMatchState(
                {
                    matchId,
                    host,
                    guest,
                    wager,
                    pot: wager * 2
                },
                csprng
            );
            const nextVersion = Number(row.version || 0) + 1;
            const matchState: ShotgunMatchState = { ...init, version: nextVersion };

            // B8-sql: Single-transaction join + guest debit + active match transition
            const { data: atomicJoin, error: joinRpcErr } = await timing.timeAsync(
                'escrow',
                async () =>
                    await admin.rpc('dojo_join_match_escrow', {
                        p_match_id: matchId,
                        p_guest_id: userId,
                        p_expected_version: Number(row.version || 0),
                        p_shells: matchState.shells,
                        p_state_json: sanitizeStateForStorage(matchState),
                        p_turn_expires_at: matchState.turnExpiresAt
                    })
            );

            if (!joinRpcErr && atomicJoin) {
                const res = atomicJoin as {
                    ok?: boolean;
                    status_code?: number;
                    error?: string;
                    new_balance?: number;
                };
                if (!res.ok) {
                    return timedJson(
                        timing,
                        {
                            ok: false,
                            error: res.error || 'Table was already taken or cancelled.',
                            myChips:
                                typeof res.new_balance === 'number'
                                    ? Number(res.new_balance)
                                    : undefined
                        },
                        res.status_code || 409
                    );
                }
                return timedJson(timing, {
                    ok: true,
                    view: toPublicView(matchState),
                    event: matchState.lastEvent,
                    myChips:
                        typeof res.new_balance === 'number' ? Number(res.new_balance) : undefined
                });
            }

            if (joinRpcErr && !isMissingDojoRpcError(joinRpcErr, 'dojo_join_match_escrow')) {
                return timedJson(timing, { ok: false, error: joinRpcErr.message || 'Could not join table.' }, 500);
            }

            // Pre-migration fallback
            const debit = await escrowTransfer(admin, userId, -wager);
            if (!debit.ok) {
                return json(
                    { ok: false, error: debit.error || 'Insufficient $UWU.', myChips: debit.newBalance },
                    { status: 400 }
                );
            }

            const { data: updated } = await admin
                .from('dojo_matches')
                .update({
                    guest_id: userId,
                    status: 'active',
                    shells: matchState.shells,
                    state_json: sanitizeStateForStorage(matchState),
                    version: nextVersion,
                    turn_expires_at: matchState.turnExpiresAt,
                    updated_at: new Date().toISOString()
                })
                .eq('id', matchId)
                .eq('status', 'open')
                .eq('version', row.version)
                .select('id')
                .maybeSingle();

            if (!updated?.id) {
                const refund = await escrowTransfer(admin, userId, +wager);
                return json(
                    { ok: false, error: 'Table was already taken or cancelled.', myChips: refund.newBalance },
                    { status: 409 }
                );
            }

            return json({
                ok: true,
                view: toPublicView(matchState),
                event: matchState.lastEvent,
                myChips: debit.newBalance
            });
        }

        if (action === 'act') {
            const matchId = String(body.matchId || '').trim();
            const move = String(body.move || '') as DuelActionKind;
            const rawTarget = body.targetRole;
            const targetRole: DuelRole | undefined =
                rawTarget === 'host' || rawTarget === 'guest' ? rawTarget : undefined;

            if (!UUID_RE.test(matchId)) {
                return json({ ok: false, error: 'Invalid matchId.' }, { status: 400 });
            }
            if (!VALID_MOVES.has(move)) {
                return json({ ok: false, error: 'Invalid duel move.' }, { status: 400 });
            }

            const { data: row } = await admin
                .from('dojo_matches')
                .select('*')
                .eq('id', matchId)
                .maybeSingle();

            if (!row) {
                return json({ ok: false, error: 'Match not found.' }, { status: 404 });
            }
            if (row.host_id !== userId && row.guest_id !== userId) {
                return json({ ok: false, error: 'Forbidden.' }, { status: 403 });
            }

            const state = stateFromRow(row);
            if (row.status !== 'active' || state.status !== 'active') {
                const myChips = await loadUserChipBalance(admin, userId);
                return json(
                    { ok: false, error: 'Match is no longer active.', view: toPublicView(state), myChips },
                    { status: 409 }
                );
            }

            const actorRole: DuelRole = row.host_id === userId ? 'host' : 'guest';
            const res = applyDuelAction(state, actorRole, move, targetRole, csprng);
            if (!res.ok) {
                return json(
                    { ok: false, error: res.error, view: toPublicView(state) },
                    { status: 400 }
                );
            }

            if (res.nextState.status === 'finished' && res.nextState.winnerRole) {
                const wager = Number(row.wager || 0);
                const winnerId =
                    res.nextState.winnerRole === 'host' ? String(row.host_id) : String(row.guest_id);
                const loserId =
                    res.nextState.winnerRole === 'host' ? String(row.guest_id) : String(row.host_id);

                // B8-sql: Single-transaction finish + 2x pot payout + wins/losses/net_profit (0 pot-burn window!)
                const { data: atomicFin, error: finRpcErr } = await timing.timeAsync(
                    'escrow',
                    async () =>
                        await admin.rpc('dojo_finish_match_and_payout', {
                            p_match_id: matchId,
                            p_expected_version: Number(row.version || 0),
                            p_shells: res.nextState.shells,
                            p_state_json: sanitizeStateForStorage(res.nextState),
                            p_winner_id: winnerId,
                            p_loser_id: loserId,
                            p_wager: wager
                        })
                );

                if (!finRpcErr && atomicFin) {
                    const finRes = atomicFin as {
                        ok?: boolean;
                        conflict?: boolean;
                        winner_balance?: number;
                        loser_balance?: number;
                    };
                    if (!finRes.ok) {
                        const { data: freshRow } = await admin
                            .from('dojo_matches')
                            .select('*')
                            .eq('id', matchId)
                            .maybeSingle();
                        const myChips = await loadUserChipBalance(admin, userId);
                        return timedJson(
                            timing,
                            {
                                ok: false,
                                error: 'State conflict — please sync.',
                                view: freshRow ? toPublicView(stateFromRow(freshRow)) : undefined,
                                myChips
                            },
                            409
                        );
                    }
                    const myChips =
                        userId === winnerId
                            ? typeof finRes.winner_balance === 'number'
                                ? Number(finRes.winner_balance)
                                : undefined
                            : typeof finRes.loser_balance === 'number'
                              ? Number(finRes.loser_balance)
                              : undefined;
                    return timedJson(timing, {
                        ok: true,
                        view: toPublicView(res.nextState),
                        event: res.event,
                        myChips
                    });
                }

                if (finRpcErr && !isMissingDojoRpcError(finRpcErr, 'dojo_finish_match_and_payout')) {
                    return timedJson(timing, { ok: false, error: finRpcErr.message || 'Payout failed.' }, 500);
                }
            }

            const { data: updated } = await admin
                .from('dojo_matches')
                .update({
                    status: res.nextState.status,
                    shells: res.nextState.shells,
                    state_json: sanitizeStateForStorage(res.nextState),
                    version: res.nextState.version,
                    turn_expires_at: res.nextState.turnExpiresAt,
                    updated_at: new Date().toISOString()
                })
                .eq('id', matchId)
                .eq('status', 'active')
                .eq('version', row.version)
                .select('id')
                .maybeSingle();

            if (!updated?.id) {
                const { data: freshRow } = await admin
                    .from('dojo_matches')
                    .select('*')
                    .eq('id', matchId)
                    .maybeSingle();
                const myChips = await loadUserChipBalance(admin, userId);
                return json(
                    {
                        ok: false,
                        error: 'State conflict — please sync.',
                        view: freshRow ? toPublicView(stateFromRow(freshRow)) : undefined,
                        myChips
                    },
                    { status: 409 }
                );
            }

            let myChips: number | undefined;
            if (res.nextState.status === 'finished' && res.nextState.winnerRole) {
                const wager = Number(row.wager || 0);
                const winnerId =
                    res.nextState.winnerRole === 'host' ? String(row.host_id) : String(row.guest_id);
                const loserId =
                    res.nextState.winnerRole === 'host' ? String(row.guest_id) : String(row.host_id);
                await timing.timeAsync('escrow', () => escrowTransfer(admin, winnerId, wager * 2));
                await timing.timeAsync('stats', () =>
                    recordPvpStatsBestEffort(admin, winnerId, loserId, wager)
                );
                myChips = await timing.timeAsync('chips', () => loadUserChipBalance(admin, userId));
            }

            const payload: Record<string, unknown> = {
                ok: true,
                view: toPublicView(res.nextState),
                event: res.event,
                ...(myChips !== undefined ? { myChips } : {})
            };
            // Private peek result is ONLY returned in this direct HTTP response to the peeking actor!
            if (move === 'peek' && typeof res.privatePeek === 'boolean') {
                payload.privatePeek = res.privatePeek;
            }
            return timedJson(timing, payload);
        }

        if (action === 'forfeit' || action === 'timeout') {
            const matchId = String(body.matchId || '').trim();
            if (!UUID_RE.test(matchId)) {
                return json({ ok: false, error: 'Invalid matchId.' }, { status: 400 });
            }
            const { data: row } = await admin
                .from('dojo_matches')
                .select('*')
                .eq('id', matchId)
                .maybeSingle();

            if (!row) {
                return json({ ok: false, error: 'Match not found.' }, { status: 404 });
            }
            if (row.host_id !== userId && row.guest_id !== userId) {
                return json({ ok: false, error: 'Forbidden.' }, { status: 403 });
            }

            const state = stateFromRow(row);
            if (row.status !== 'active' || state.status !== 'active') {
                const myChips = await loadUserChipBalance(admin, userId);
                return json({ ok: true, view: toPublicView(state), myChips });
            }

            const callerRole: DuelRole = row.host_id === userId ? 'host' : 'guest';
            let loserRole: DuelRole;

            if (action === 'forfeit') {
                loserRole = callerRole;
            } else {
                const expiresMs = row.turn_expires_at ? Date.parse(row.turn_expires_at) : 0;
                if (!expiresMs || Date.now() < expiresMs) {
                    return json(
                        { ok: false, error: 'Turn timer has not expired yet.', view: toPublicView(state) },
                        { status: 400 }
                    );
                }
                loserRole = state.turn;
            }

            const nextState = applyForfeitOrTimeout(state, loserRole, action);
            const wager = Number(row.wager || 0);
            const winnerRole = otherDuelRole(loserRole);
            const winnerId = winnerRole === 'host' ? String(row.host_id) : String(row.guest_id);
            const loserId = loserRole === 'host' ? String(row.host_id) : String(row.guest_id);

            // B8-sql: Single-transaction forfeit/timeout settlement + 2x pot payout
            const { data: atomicFin, error: finRpcErr } = await timing.timeAsync(
                'escrow',
                async () =>
                    await admin.rpc('dojo_finish_match_and_payout', {
                        p_match_id: matchId,
                        p_expected_version: Number(row.version || 0),
                        p_shells: nextState.shells,
                        p_state_json: sanitizeStateForStorage(nextState),
                        p_winner_id: winnerId,
                        p_loser_id: loserId,
                        p_wager: wager
                    })
            );

            if (!finRpcErr && atomicFin) {
                const finRes = atomicFin as {
                    ok?: boolean;
                    winner_balance?: number;
                    loser_balance?: number;
                };
                if (finRes.ok) {
                    const myChips =
                        userId === winnerId
                            ? typeof finRes.winner_balance === 'number'
                                ? Number(finRes.winner_balance)
                                : undefined
                            : typeof finRes.loser_balance === 'number'
                              ? Number(finRes.loser_balance)
                              : undefined;
                    return timedJson(timing, {
                        ok: true,
                        view: toPublicView(nextState),
                        event: nextState.lastEvent,
                        myChips
                    });
                }
                const myChips = await loadUserChipBalance(admin, userId);
                return timedJson(timing, {
                    ok: true,
                    view: toPublicView(nextState),
                    event: nextState.lastEvent,
                    myChips
                });
            }

            // Pre-migration fallback
            const { data: updated } = await admin
                .from('dojo_matches')
                .update({
                    status: 'finished',
                    state_json: sanitizeStateForStorage(nextState),
                    version: nextState.version,
                    turn_expires_at: null,
                    updated_at: new Date().toISOString()
                })
                .eq('id', matchId)
                .eq('status', 'active')
                .eq('version', row.version)
                .select('id')
                .maybeSingle();

            if (updated?.id) {
                await escrowTransfer(admin, winnerId, wager * 2);
                await recordPvpStatsBestEffort(admin, winnerId, loserId, wager);
            }

            const myChips = await loadUserChipBalance(admin, userId);
            return json({
                ok: true,
                view: toPublicView(nextState),
                event: nextState.lastEvent,
                myChips
            });
        }

        return json({ ok: false, error: `Unknown dojo action: ${action}` }, { status: 400 });
    } catch (err: any) {
        return json({ ok: false, error: err?.message || 'Internal dojo error' }, { status: 500 });
    }
};
