import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { clearJwksCacheForTest, primeJwksCacheForTest } from '$lib/server/supabaseJwt';

const HOST_ID = '11111111-1111-4111-8111-111111111111';
const GUEST_ID = '22222222-2222-4222-8222-222222222222';
const MATCH_ID = '33333333-3333-4333-8333-333333333333';

interface MockRow {
    id: string;
    host_id: string;
    guest_id: string | null;
    wager: number;
    status: string;
    shells: boolean[];
    state_json: Record<string, any>;
    version: number;
    turn_expires_at: string | null;
    created_at: string;
    updated_at: string;
}

const mockStore = {
    balances: new Map<string, number>(),
    matches: new Map<string, MockRow>(),
    forceVersionConflictNextUpdate: false,
    escrowCalls: [] as Array<{ userId: string; delta: number }>,
    rpcCalls: [] as string[],
    getUserCalls: 0,
    playerBalanceReads: 0
};

function makeFakeAdmin() {
    return {
        auth: {
            getUser: async (token: string) => {
                mockStore.getUserCalls++;
                if (token === 'host-token') return { data: { user: { id: HOST_ID } }, error: null };
                if (token === 'guest-token') return { data: { user: { id: GUEST_ID } }, error: null };
                return { data: { user: null }, error: { message: 'Invalid token' } };
            }
        },
        rpc: async (name: string, args: Record<string, any>) => {
            mockStore.rpcCalls.push(name);
            if (name === 'dojo_cancel_stale_lobbies') {
                return { data: { ok: true, cancelled_count: 0, refunded_amount: 0 }, error: null };
            }
            if (name === 'dojo_create_match_escrow') {
                const hostId = String(args.p_host_id);
                const wager = Number(args.p_wager);
                const cur = mockStore.balances.get(hostId) ?? 0;
                if (cur < wager) {
                    return { data: { ok: false, error: 'Insufficient chips', new_balance: cur }, error: null };
                }
                const nextBal = cur - wager;
                mockStore.balances.set(hostId, nextBal);
                const nowIso = new Date().toISOString();
                const row: MockRow = {
                    id: MATCH_ID,
                    host_id: hostId,
                    guest_id: null,
                    wager,
                    status: 'open',
                    shells: [],
                    state_json: args.p_state_json || {},
                    version: 0,
                    turn_expires_at: null,
                    created_at: nowIso,
                    updated_at: nowIso
                };
                mockStore.matches.set(row.id, row);
                return { data: { ok: true, new_balance: nextBal, match: row }, error: null };
            }
            if (name === 'dojo_cancel_lobby_escrow') {
                const row = mockStore.matches.get(String(args.p_match_id));
                if (!row) return { data: { ok: false, status_code: 404, error: 'Match not found.' }, error: null };
                if (row.host_id !== args.p_host_id) {
                    return { data: { ok: false, status_code: 403, error: 'Only host can cancel.' }, error: null };
                }
                if (row.status !== 'open') {
                    return { data: { ok: false, status_code: 409, error: 'Table is no longer open.' }, error: null };
                }
                row.status = 'cancelled';
                row.version += 1;
                const nextBal = (mockStore.balances.get(row.host_id) ?? 0) + row.wager;
                mockStore.balances.set(row.host_id, nextBal);
                return { data: { ok: true, new_balance: nextBal }, error: null };
            }
            if (name === 'dojo_join_match_escrow') {
                const row = mockStore.matches.get(String(args.p_match_id));
                if (!row || row.status !== 'open' || row.version !== args.p_expected_version) {
                    return { data: { ok: false, status_code: 409, error: 'Table was already taken or cancelled.' }, error: null };
                }
                const guestId = String(args.p_guest_id);
                const cur = mockStore.balances.get(guestId) ?? 0;
                if (cur < row.wager) {
                    return { data: { ok: false, status_code: 400, error: 'Insufficient chips', new_balance: cur }, error: null };
                }
                const nextBal = cur - row.wager;
                mockStore.balances.set(guestId, nextBal);
                row.guest_id = guestId;
                row.status = 'active';
                row.shells = args.p_shells || [];
                row.state_json = args.p_state_json || {};
                row.version += 1;
                row.turn_expires_at = args.p_turn_expires_at ?? null;
                return { data: { ok: true, new_balance: nextBal }, error: null };
            }
            if (name === 'dojo_finish_match_and_payout') {
                if (mockStore.forceVersionConflictNextUpdate) {
                    mockStore.forceVersionConflictNextUpdate = false;
                    return { data: { ok: false, conflict: true, error: 'State conflict — please sync.' }, error: null };
                }
                const row = mockStore.matches.get(String(args.p_match_id));
                if (!row || row.status !== 'active' || row.version !== args.p_expected_version) {
                    return { data: { ok: false, conflict: true, error: 'State conflict — please sync.' }, error: null };
                }
                row.status = 'finished';
                row.shells = args.p_shells || row.shells;
                row.state_json = args.p_state_json || row.state_json;
                row.version += 1;
                row.turn_expires_at = null;
                const winnerId = String(args.p_winner_id);
                const loserId = String(args.p_loser_id);
                const payout = Number(args.p_wager || 0) * 2;
                const winnerBal = (mockStore.balances.get(winnerId) ?? 0) + payout;
                const loserBal = mockStore.balances.get(loserId) ?? 0;
                mockStore.balances.set(winnerId, winnerBal);
                return {
                    data: { ok: true, winner_balance: winnerBal, loser_balance: loserBal },
                    error: null
                };
            }
            if (name !== 'dojo_escrow_transfer') return { data: null, error: { message: 'unknown rpc' } };
            mockStore.escrowCalls.push({ userId: args.p_user_id, delta: args.p_delta });
            const cur = mockStore.balances.get(args.p_user_id) ?? 0;
            const next = cur + args.p_delta;
            if (next < 0) return { data: { ok: false, error: 'Insufficient chips', new_balance: cur }, error: null };
            mockStore.balances.set(args.p_user_id, next);
            return { data: { ok: true, new_balance: next }, error: null };
        },
        from: (table: string) => {
            if (table === 'uwu_world_players') {
                return {
                    select: () => ({
                        eq: (_col: string, val: string) => ({
                            maybeSingle: async () => {
                                mockStore.playerBalanceReads++;
                                return {
                                    data: {
                                        x_username: val === HOST_ID ? 'alice' : 'bob',
                                        avatar_url: '/unicorn.png',
                                        chips: mockStore.balances.get(val) ?? 0,
                                        wins: 0,
                                        losses: 0,
                                        net_profit: 0
                                    },
                                    error: null
                                };
                            }
                        })
                    }),
                    update: () => ({
                        eq: async () => ({ error: null })
                    })
                };
            }

            if (table === 'profiles') {
                return {
                    select: () => ({
                        eq: (_col: string, val: string) => ({
                            maybeSingle: async () => ({
                                data: {
                                    x_username: val === HOST_ID ? 'alice' : 'bob',
                                    avatar_url: '/unicorn.png'
                                },
                                error: null
                            })
                        })
                    })
                };
            }

            // dojo_matches
            return {
                insert: (payload: any) => ({
                    select: () => ({
                        single: async () => {
                            const row: MockRow = {
                                id: MATCH_ID,
                                host_id: payload.host_id,
                                guest_id: null,
                                wager: payload.wager,
                                status: payload.status,
                                shells: payload.shells || [],
                                state_json: payload.state_json || {},
                                version: payload.version ?? 0,
                                turn_expires_at: payload.turn_expires_at ?? null,
                                created_at: payload.created_at,
                                updated_at: payload.updated_at
                            };
                            mockStore.matches.set(row.id, row);
                            return { data: row, error: null };
                        }
                    })
                }),
                select: () => {
                    const filters: Array<(r: MockRow) => boolean> = [];
                    const builder: any = {
                        eq: (col: keyof MockRow, val: any) => {
                            filters.push((r) => r[col] === val);
                            return builder;
                        },
                        gte: () => builder,
                        lt: () => builder,
                        order: () => builder,
                        limit: async () => ({
                            data: Array.from(mockStore.matches.values()).filter((r) => filters.every((f) => f(r))),
                            error: null
                        }),
                        maybeSingle: async () => {
                            const found = Array.from(mockStore.matches.values()).find((r) =>
                                filters.every((f) => f(r))
                            );
                            return { data: found ? structuredClone(found) : null, error: null };
                        },
                        then: (resolve: any) =>
                            resolve({
                                data: Array.from(mockStore.matches.values()).filter((r) => filters.every((f) => f(r))),
                                error: null
                            })
                    };
                    return builder;
                },
                update: (patch: Partial<MockRow>) => {
                    const filters: Array<(r: MockRow) => boolean> = [];
                    const builder: any = {
                        eq: (col: keyof MockRow, val: any) => {
                            filters.push((r) => r[col] === val);
                            return builder;
                        },
                        select: () => ({
                            maybeSingle: async () => {
                                if (mockStore.forceVersionConflictNextUpdate) {
                                    mockStore.forceVersionConflictNextUpdate = false;
                                    return { data: null, error: null };
                                }
                                const found = Array.from(mockStore.matches.values()).find((r) =>
                                    filters.every((f) => f(r))
                                );
                                if (!found) return { data: null, error: null };
                                Object.assign(found, patch);
                                return { data: { id: found.id }, error: null };
                            }
                        })
                    };
                    return builder;
                }
            };
        }
    };
}

vi.mock('$env/dynamic/private', () => ({
    env: {
        PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
        ADMIN_PASSWORD: 'test-admin-secret-1234'
    }
}));

vi.mock('$env/static/public', () => ({
    PUBLIC_SUPABASE_URL: 'https://test.supabase.co'
}));

vi.mock('@supabase/supabase-js', () => ({
    createClient: () => makeFakeAdmin()
}));

import { GET, POST } from '../../routes/api/world/dojo/+server';
import { createAdminCookieValue } from '$lib/server/adminAuth';

function makeReq(
    method: 'GET' | 'POST',
    body?: unknown,
    token?: string,
    qs = '',
    adminCookie?: string
) {
    const url = new URL(`https://example.com/api/world/dojo${qs}`);
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const request = new Request(url.toString(), {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(body) : undefined
    });
    const cookies = adminCookie
        ? { get: (name: string) => (name === 'uwu_editor_token' ? adminCookie : undefined) }
        : undefined;
    return { request, url, cookies } as any;
}

describe('/api/world/dojo server arbiter', () => {
    beforeEach(() => {
        clearJwksCacheForTest();
        mockStore.balances.clear();
        mockStore.matches.clear();
        mockStore.escrowCalls.length = 0;
        mockStore.rpcCalls.length = 0;
        mockStore.getUserCalls = 0;
        mockStore.forceVersionConflictNextUpdate = false;
        mockStore.playerBalanceReads = 0;
        mockStore.balances.set(HOST_ID, 2000);
        mockStore.balances.set(GUEST_ID, 2000);
    });

    it('rejects unauthenticated GET and POST with 401', async () => {
        const g = await GET(makeReq('GET'));
        expect(g.status).toBe(401);

        const p = await POST(makeReq('POST', { action: 'create', wager: 100 }));
        expect(p.status).toBe(401);
    });

    it('rejects invalid wager and unknown actions with 400', async () => {
        const badWager = await POST(makeReq('POST', { action: 'create', wager: 999 }, 'host-token'));
        expect(badWager.status).toBe(400);

        const badAct = await POST(makeReq('POST', { action: 'hack' }, 'host-token'));
        expect(badAct.status).toBe(400);
    });

    it('runs create -> join -> peek -> fire without ever leaking shells array', async () => {
        // 1. Host creates 250 wager table
        const createRes = await POST(makeReq('POST', { action: 'create', wager: 250 }, 'host-token'));
        expect(createRes.status).toBe(200);
        const createJson = await createRes.json();
        expect(createJson.ok).toBe(true);
        expect(createJson.myChips).toBe(1750);
        expect(JSON.stringify(createJson)).not.toContain('"shells"');

        // 2. Guest joins
        const joinRes = await POST(makeReq('POST', { action: 'join', matchId: MATCH_ID }, 'guest-token'));
        expect(joinRes.status).toBe(200);
        const joinJson = await joinRes.json();
        expect(joinJson.ok).toBe(true);
        expect(joinJson.myChips).toBe(1750);
        expect(JSON.stringify(joinJson)).not.toContain('"shells"');
        expect(JSON.stringify(joinJson)).not.toContain('"shellIdx"');

        // Force deterministic chamber + peek item on active match row
        const row = mockStore.matches.get(MATCH_ID)!;
        row.shells = [true, false, true];
        row.state_json.turn = 'host';
        row.state_json.hostItems = ['peek'];
        row.state_json.shellIdx = 0;

        // 3. Host peeks -> privatePeek returned ONLY to host, shells still stripped
        const peekRes = await POST(
            makeReq('POST', { action: 'act', matchId: MATCH_ID, move: 'peek' }, 'host-token')
        );
        expect(peekRes.status).toBe(200);
        const peekJson = await peekRes.json();
        expect(peekJson.privatePeek).toBe(true);
        expect(JSON.stringify(peekJson)).not.toContain('"shells"');

        // 4. GET view for guest must NOT contain shells or privatePeek
        const viewRes = await GET(makeReq('GET', undefined, 'guest-token', `?matchId=${MATCH_ID}`));
        const viewJson = await viewRes.json();
        expect(viewRes.status).toBe(200);
        expect(viewJson.privatePeek).toBeUndefined();
        expect(JSON.stringify(viewJson)).not.toContain('"shells"');

        // 5. Optimistic version conflict returns 409 without double-paying escrow
        const escrowCountBefore = mockStore.escrowCalls.length;
        mockStore.forceVersionConflictNextUpdate = true;
        const conflictRes = await POST(
            makeReq('POST', { action: 'act', matchId: MATCH_ID, move: 'fire', targetRole: 'guest' }, 'host-token')
        );
        expect(conflictRes.status).toBe(409);
        expect(mockStore.escrowCalls.length).toBe(escrowCountBefore);

        // 6. Normal fire succeeds cleanly
        const fireRes = await POST(
            makeReq('POST', { action: 'act', matchId: MATCH_ID, move: 'fire', targetRole: 'guest' }, 'host-token')
        );
        expect(fireRes.status).toBe(200);
        const fireJson = await fireRes.json();
        expect(fireJson.view.guestHp).toBe(3);
        expect(JSON.stringify(fireJson)).not.toContain('"shells"');
    });

    it('forfeit settles escrow atomically to non-quitting opponent', async () => {
        await POST(makeReq('POST', { action: 'create', wager: 500 }, 'host-token'));
        await POST(makeReq('POST', { action: 'join', matchId: MATCH_ID }, 'guest-token'));
        expect(mockStore.balances.get(HOST_ID)).toBe(1500);
        expect(mockStore.balances.get(GUEST_ID)).toBe(1500);

        const fRes = await POST(makeReq('POST', { action: 'forfeit', matchId: MATCH_ID }, 'host-token'));
        expect(fRes.status).toBe(200);
        const fJson = await fRes.json();
        expect(fJson.view.status).toBe('finished');
        expect(fJson.view.winnerRole).toBe('guest');
        expect(mockStore.balances.get(GUEST_ID)).toBe(2500);
        expect(mockStore.balances.get(HOST_ID)).toBe(1500);
    });

    it('emits Server-Timing with Cache-Control: private, no-store ONLY when admin cookie is valid', async () => {
        const pubRes = await GET(makeReq('GET', undefined, 'host-token'));
        expect(pubRes.status).toBe(200);
        expect(pubRes.headers.get('server-timing')).toBeNull();

        const validCookie = createAdminCookieValue('test-admin-secret-1234');
        const adminRes = await GET(makeReq('GET', undefined, 'host-token', '', validCookie));
        expect(adminRes.status).toBe(200);
        const st = adminRes.headers.get('server-timing') || '';
        expect(st).toContain('auth;dur=');
        expect(st).toContain('stale;dur=');
        expect(st).toContain('match;dur=');
        expect(st).toContain('chips;dur=');
        expect(st).toContain('total;dur=');
        expect(adminRes.headers.get('cache-control')).toBe('private, no-store');
    });

    it('[B8-client strict] conditional GET ?sinceVersion=N returns unchanged & skips chip query for active matches, but ALWAYS returns myChips when finished', async () => {
        await POST(makeReq('POST', { action: 'create', wager: 250 }, 'host-token'));
        const joinRes = await POST(makeReq('POST', { action: 'join', matchId: MATCH_ID }, 'guest-token'));
        const joinJson = await joinRes.json();
        const activeVer = joinJson.view.version;

        // Matching sinceVersion while active -> short-circuits without reading uwu_world_players
        mockStore.playerBalanceReads = 0;
        const unchangedRes = await GET(
            makeReq('GET', undefined, 'guest-token', `?matchId=${MATCH_ID}&sinceVersion=${activeVer}`)
        );
        expect(unchangedRes.status).toBe(200);
        const unchangedJson = await unchangedRes.json();
        expect(unchangedJson.ok).toBe(true);
        expect(unchangedJson.unchanged).toBe(true);
        expect(unchangedJson.version).toBe(activeVer);
        expect(mockStore.playerBalanceReads).toBe(0);

        // Finish via forfeit -> even if guest passes exact finished version, server MUST return full view + myChips!
        const fRes = await POST(makeReq('POST', { action: 'forfeit', matchId: MATCH_ID }, 'host-token'));
        const fJson = await fRes.json();
        const finishedVer = fJson.view.version;

        mockStore.playerBalanceReads = 0;
        const finPoll = await GET(
            makeReq('GET', undefined, 'guest-token', `?matchId=${MATCH_ID}&sinceVersion=${finishedVer}`)
        );
        expect(finPoll.status).toBe(200);
        const finJson = await finPoll.json();
        expect(finJson.unchanged).toBeUndefined();
        expect(finJson.view.status).toBe('finished');
        expect(finJson.myChips).toBe(2250);
        expect(mockStore.playerBalanceReads).toBe(1);
    });

    it('[B8-sql strict] uses atomic single-transaction RPCs for create/join/forfeit and verifies ES256 JWT locally on GET with 0 auth.getUser RTTs', async () => {
        await POST(makeReq('POST', { action: 'create', wager: 500 }, 'host-token'));
        await POST(makeReq('POST', { action: 'join', matchId: MATCH_ID }, 'guest-token'));
        expect(mockStore.rpcCalls).toContain('dojo_create_match_escrow');
        expect(mockStore.rpcCalls).toContain('dojo_join_match_escrow');
        expect(mockStore.escrowCalls).toHaveLength(0);

        // Build real ES256 JWT signed with an ephemeral P-256 key primed in JWKS cache
        const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const kid = 'test-es256-kid';
        primeJwksCacheForTest('https://test.supabase.co/auth/v1/.well-known/jwks.json', [
            { kid, key: publicKey, alg: 'ES256' }
        ]);
        const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                sub: GUEST_ID,
                iss: 'https://test.supabase.co/auth/v1',
                aud: 'authenticated',
                exp: Math.floor(Date.now() / 1000) + 300
            })
        ).toString('base64url');
        const sig = sign('sha256', Buffer.from(`${header}.${payload}`), {
            key: privateKey,
            dsaEncoding: 'ieee-p1363'
        }).toString('base64url');
        const jwt = `${header}.${payload}.${sig}`;

        mockStore.getUserCalls = 0;
        const getRes = await GET(makeReq('GET', undefined, jwt, `?matchId=${MATCH_ID}`));
        expect(getRes.status).toBe(200);
        // Local JWKS verified the ES256 JWT -> 0 Supabase Auth HTTP round trips!
        expect(mockStore.getUserCalls).toBe(0);

        // Mutating POST forfeit settles atomically via dojo_finish_match_and_payout (0 legacy dojo_escrow_transfer)
        const fRes = await POST(makeReq('POST', { action: 'forfeit', matchId: MATCH_ID }, 'host-token'));
        expect(fRes.status).toBe(200);
        expect(mockStore.rpcCalls).toContain('dojo_finish_match_and_payout');
        expect(mockStore.escrowCalls).toHaveLength(0);
        expect(mockStore.balances.get(GUEST_ID)).toBe(2500);
    });
});
