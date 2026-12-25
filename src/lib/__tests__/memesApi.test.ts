import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearAllMemeCaches, getCachedMemeQuery } from '$lib/server/memeCache';
import { createAdminCookieValue } from '$lib/server/adminAuth';

let xenovaLoaded = false;
let failSemantic = false;
let simulateMissingMatchV2 = false;
let lastKeywordLimit: number | null = null;
const rpcNamesCalled: string[] = [];

function makeUuid(idx: number): string {
    return `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`;
}

const fakeMemes = Array.from({ length: 250 }, (_, i) => ({
    id: makeUuid(i + 1),
    url: `https://cdn.example.com/m_${i + 1}.jpg`,
    type: 'photo',
    caption: `meme ${i + 1}`,
    tags: i % 10 === 0 ? ['unicorn'] : ['cat'],
    created_at: new Date(1700000000000 + i * 1000).toISOString(),
    score: i,
    upvotes: i,
    downvotes: 0
}));

vi.mock('@xenova/transformers', () => {
    xenovaLoaded = true;
    return {
        pipeline: vi.fn(async () => {
            if (failSemantic) throw new Error('ONNX cold start failure');
            return async () => ({ data: new Float32Array(384).fill(0.01) });
        })
    };
});

vi.mock('$env/dynamic/private', () => ({
    env: {
        ADMIN_PASSWORD: 'test-admin-secret-1234'
    }
}));

vi.mock('$lib/supabaseClient', () => ({
    supabase: {
        from: (table: string) => {
            if (table === 'memes') {
                return {
                    select: (_cols: string, opts?: any) => ({
                        eq: (_col: string, val: string) =>
                            Promise.resolve({
                                count: opts?.head ? (val === 'photo' ? fakeMemes.length : 10) : null,
                                data: null,
                                error: null
                            })
                    })
                };
            }
            // memes_with_scores
            const state = {
                type: 'photo',
                afterId: null as string | null,
                tag: null as string | null,
                asc: false,
                limitVal: null as number | null,
                rangeStart: 0,
                rangeEnd: 29
            };
            const builder: any = {
                select: () => builder,
                eq: (col: string, val: string) => {
                    if (col === 'type') state.type = val;
                    return builder;
                },
                gt: (col: string, val: string) => {
                    if (col === 'id') state.afterId = val;
                    return builder;
                },
                contains: (col: string, vals: string[]) => {
                    if (col === 'tags') state.tag = vals[0];
                    return builder;
                },
                order: (col: string, opts?: { ascending?: boolean }) => {
                    if (col === 'id') state.asc = Boolean(opts?.ascending);
                    return builder;
                },
                limit: (n: number) => {
                    state.limitVal = n;
                    if (state.tag) lastKeywordLimit = n;
                    return builder;
                },
                range: (start: number, end: number) => {
                    state.rangeStart = start;
                    state.rangeEnd = end;
                    return builder;
                },
                then: (resolve: any) => {
                    let rows = fakeMemes.filter((m) => m.type === state.type);
                    if (state.tag) {
                        rows = rows.filter((m) => m.tags.includes(state.tag!));
                    }
                    if (state.afterId) {
                        rows = rows.filter((m) => m.id > state.afterId!);
                    }
                    rows = [...rows].sort((a, b) =>
                        state.asc ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id)
                    );
                    if (state.limitVal !== null) {
                        rows = rows.slice(0, state.limitVal);
                    } else {
                        rows = rows.slice(state.rangeStart, state.rangeEnd + 1);
                    }
                    resolve({ data: rows, error: null });
                }
            };
            return builder;
        },
        rpc: vi.fn(async (name: string) => {
            rpcNamesCalled.push(name);
            if (name === 'match_memes_v2') {
                if (simulateMissingMatchV2) {
                    return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.match_memes_v2' } };
                }
                return { data: [{ ...fakeMemes[0] }], error: null };
            }
            return {
                data: [{ ...fakeMemes[0], embedding: '[0.1,0.2]' }],
                error: null
            };
        })
    }
}));

import { GET } from '../../routes/api/memes/+server';

describe('Slice 1 /api/memes (S6 lazy ONNX + B1 keyset + B3-app search + S2 CDN-safe Server-Timing)', () => {
    beforeEach(() => {
        clearAllMemeCaches();
        failSemantic = false;
        simulateMissingMatchV2 = false;
        lastKeywordLimit = null;
        rpcNamesCalled.length = 0;
    });

    it('does NOT eagerly import @xenova/transformers on module load or browse GET', async () => {
        expect(xenovaLoaded).toBe(false);
        const res = await GET({
            url: new URL('https://example.com/api/memes?type=photo&sort=newest&limit=30&offset=0')
        });
        expect(res.status).toBe(200);
        const rows = await res.json();
        expect(rows).toHaveLength(30);
        expect(xenovaLoaded).toBe(false);
        expect(res.headers.get('server-timing')).toBeNull();
        expect(res.headers.get('cache-control')).toContain('public');
    });

    it('paginates all 250 UUID memes via sort=id_asc&afterId in ceil(250/100)=3 requests with 0 dupes', async () => {
        const seen = new Set<string>();
        let afterId = '';
        let requests = 0;

        while (requests < 10) {
            const qs = afterId ? `&afterId=${afterId}` : '';
            const res = await GET({
                url: new URL(`https://example.com/api/memes?type=photo&sort=id_asc&limit=100${qs}`)
            });
            expect(res.status).toBe(200);
            const batch = await res.json();
            requests++;
            for (const row of batch) {
                expect(seen.has(row.id)).toBe(false);
                seen.add(row.id);
            }
            if (batch.length < 100) break;
            afterId = batch[batch.length - 1].id;
        }

        expect(requests).toBe(3);
        expect(seen.size).toBe(250);

        // Rejects invalid afterId cursor
        const badRes = await GET({
            url: new URL('https://example.com/api/memes?type=photo&sort=id_asc&afterId=not-a-uuid')
        });
        expect(badRes.status).toBe(400);
    });

    it('stops sort=random cleanly past catalog end instead of wrapping infinitely', async () => {
        const res = await GET({
            url: new URL('https://example.com/api/memes?type=photo&sort=random&limit=100&offset=300&seed=42')
        });
        expect(res.status).toBe(200);
        const rows = await res.json();
        expect(rows).toEqual([]);
    });

    it('bounds keyword search to limit(100), degrades cleanly on ONNX error without caching, and recovers after rejection', async () => {
        failSemantic = true;
        const degradedRes = await GET({
            url: new URL('https://example.com/api/memes?type=photo&search=unicorn')
        });
        expect(degradedRes.status).toBe(200);
        const degradedRows = await degradedRes.json();
        expect(degradedRows.length).toBeGreaterThan(0);
        expect(lastKeywordLimit).toBe(100);
        // Must NOT cache degraded result in memeCache
        expect(getCachedMemeQuery('memes:search:photo:unicorn')).toBeNull();
        expect(degradedRes.headers.get('cache-control')).toContain('no-store');

        // Next search recovers because extractorPromise reset on rejection
        failSemantic = false;
        const recoveredRes = await GET({
            url: new URL('https://example.com/api/memes?type=photo&search=unicorn')
        });
        expect(recoveredRes.status).toBe(200);
        expect(getCachedMemeQuery('memes:search:photo:unicorn')).not.toBeNull();
    });

    it('forces Cache-Control: private, no-store on admin-authenticated Server-Timing responses', async () => {
        const validCookie = createAdminCookieValue('test-admin-secret-1234');
        const res = await GET({
            url: new URL('https://example.com/api/memes?type=photo&sort=newest&limit=10&offset=0'),
            cookies: { get: (name) => (name === 'uwu_editor_token' ? validCookie : undefined) }
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('server-timing')).toContain('db;dur=');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
    });

    it('[B3-sql strict] uses match_memes_v2 (no vector(384) wire payload) and falls back cleanly only when PGRST202', async () => {
        const v2Res = await GET({
            url: new URL('https://example.com/api/memes?type=photo&search=unicorn')
        });
        expect(v2Res.status).toBe(200);
        const v2Rows = await v2Res.json();
        expect(rpcNamesCalled).toEqual(['match_memes_v2']);
        expect(v2Rows[0].embedding).toBeUndefined();

        clearAllMemeCaches();
        rpcNamesCalled.length = 0;
        simulateMissingMatchV2 = true;

        const fbRes = await GET({
            url: new URL('https://example.com/api/memes?type=photo&search=unicorn')
        });
        expect(fbRes.status).toBe(200);
        const fbRows = await fbRes.json();
        expect(rpcNamesCalled).toEqual(['match_memes_v2', 'match_memes']);
        expect(fbRows[0].embedding).toBeUndefined();
    });
});
