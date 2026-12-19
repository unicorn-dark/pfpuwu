import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    escrowCalls: [] as Array<{ userId: string; delta: number }>
};

function makeFakeAdmin() {
    return {
        auth: {
            getUser: async (token: string) => {
                if (token === 'host-token') return { data: { user: { id: HOST_ID } }, error: null };
                if (token === 'guest-token') return { data: { user: { id: GUEST_ID } }, error: null };
                return { data: { user: null }, error: { message: 'Invalid token' } };
            }
        },
        rpc: async (name: string, args: { p_user_id: string; p_delta: number }) => {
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
                            maybeSingle: async () => ({
                                data: {
                                    x_username: val === HOST_ID ? 'alice' : 'bob',
                                    avatar_url: '/unicorn.png',
                                    chips: mockStore.balances.get(val) ?? 0,
                                    wins: 0,
                                    losses: 0,
                                    net_profit: 0
                                },
                                error: null
                            })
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
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
    }
}));

vi.mock('$env/static/public', () => ({
    PUBLIC_SUPABASE_URL: 'https://test.supabase.co'
}));

vi.mock('@supabase/supabase-js', () => ({
    createClient: () => makeFakeAdmin()
}));

import { GET, POST } from '../../routes/api/world/dojo/+server';

function makeReq(method: 'GET' | 'POST', body?: unknown, token?: string, qs = '') {
    const url = new URL(`https://example.com/api/world/dojo${qs}`);
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const request = new Request(url.toString(), {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(body) : undefined
    });
    return { request, url } as any;
}

describe('/api/world/dojo server arbiter', () => {
    beforeEach(() => {
        mockStore.balances.clear();
        mockStore.matches.clear();
        mockStore.escrowCalls.length = 0;
        mockStore.forceVersionConflictNextUpdate = false;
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
});
