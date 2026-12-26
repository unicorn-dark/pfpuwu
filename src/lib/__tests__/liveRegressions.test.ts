import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AuthCallback = (event: string, session: any) => void | Promise<void>;

// Faithful simulation of @supabase/auth-js@2.110.0 GoTrueClient initializePromise & refreshingDeferred
// where _notifyAllSubscribers awaits callbacks BEFORE releasing the gate that getSession() / from() await.
const mockState = {
    subscribers: new Set<AuthCallback>(),
    initializePromise: Promise.resolve(),
    refreshLockPromise: Promise.resolve(),
    session: null as any,
    profileRow: null as any,
    graffitiRow: null as any,
    profileSelectCount: 0
};

vi.mock('$lib/supabaseClient', () => ({
    supabase: {
        auth: {
            async getSession() {
                await mockState.initializePromise;
                await mockState.refreshLockPromise;
                return { data: { session: mockState.session }, error: null };
            },
            onAuthStateChange(cb: AuthCallback) {
                mockState.subscribers.add(cb);
                // Emit INITIAL_SESSION after initializePromise just like GoTrueClient._emitInitialSession
                void (async () => {
                    await mockState.initializePromise;
                    await cb('INITIAL_SESSION', mockState.session);
                })();
                return {
                    data: {
                        subscription: {
                            unsubscribe: () => mockState.subscribers.delete(cb)
                        }
                    }
                };
            },
            async signOut() {
                mockState.session = null;
                return { error: null };
            }
        },
        from(table: string) {
            return {
                select() {
                    return {
                        eq() {
                            return {
                                async maybeSingle() {
                                    // Mirrors SupabaseClient._getAccessToken() -> auth.getSession()
                                    await mockState.initializePromise;
                                    await mockState.refreshLockPromise;
                                    if (table === 'profiles') {
                                        mockState.profileSelectCount += 1;
                                        return { data: mockState.profileRow, error: null };
                                    }
                                    if (table === 'uwu_graffiti_wall') {
                                        return { data: mockState.graffitiRow, error: null };
                                    }
                                    return { data: null, error: null };
                                }
                            };
                        }
                    };
                },
                update() {
                    return {
                        async eq() {
                            await mockState.initializePromise;
                            await mockState.refreshLockPromise;
                            return { error: null };
                        }
                    };
                }
            };
        }
    }
}));

import { authLoading, initAuth, resetAuthStateForTest, userProfile } from '$lib/stores/auth';
import { loadSavedGraffitiWall } from '$lib/game/economy/worldEconomy';

describe('live regressions: auth deadlock, graffiti wall, ring seams, PFP Maker & Shogun Bot', () => {
    const origWindow = (globalThis as any).window;
    const origLocalStorage = (globalThis as any).localStorage;

    beforeEach(() => {
        mockState.subscribers.clear();
        mockState.initializePromise = Promise.resolve();
        mockState.refreshLockPromise = Promise.resolve();
        mockState.profileSelectCount = 0;

        const store = new Map<string, string>();
        const mockStorage = {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => {
                store.set(k, v);
            },
            removeItem: (k: string) => {
                store.delete(k);
            }
        };
        (globalThis as any).localStorage = mockStorage;
        (globalThis as any).window = {
            location: { search: '', pathname: '/', hash: '', origin: 'https://uwu.meme' },
            history: { replaceState: () => {} },
            addEventListener: () => {},
            localStorage: mockStorage
        };

        resetAuthStateForTest();
    });

    afterEach(() => {
        resetAuthStateForTest();
        if (origWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = origWindow;
        }
        if (origLocalStorage === undefined) {
            delete (globalThis as any).localStorage;
        } else {
            (globalThis as any).localStorage = origLocalStorage;
        }
    });

    it('never deadlocks GoTrueClient initializePromise or TOKEN_REFRESHED when syncing profiles & graffiti wall', async () => {
        const uid = '550e8400-e29b-41d4-a716-446655440000';
        const refreshedSession = {
            access_token: 'fresh-jwt',
            user: {
                id: uid,
                user_metadata: { user_name: 'ellipsistwo_', full_name: 'Ellipsis' }
            }
        };
        mockState.profileRow = {
            id: uid,
            x_user_id: 'x_123',
            x_username: 'ellipsistwo_',
            x_display_name: 'Ellipsis',
            avatar_url: '/unicorn.png?t=0.1.1.1.1.1.1',
            avatar_traits: { body: 0, face: 1, eyes: 1, head: 1, costume: 1, accessory: 1, horn: 1 }
        };
        mockState.graffitiRow = {
            id: 'main',
            pixels: { data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
            updated_at: '2026-12-26T00:00:00Z'
        };

        // Pre-seed cached localStorage profile (exact returning-user scenario with expired JWT)
        localStorage.setItem('pfpuwu_user_profile_v2', JSON.stringify(mockState.profileRow));

        // Simulate expired-JWT _recoverAndRefresh() awaiting _notifyAllSubscribers BEFORE initializePromise resolves
        mockState.initializePromise = (async () => {
            await new Promise((r) => setTimeout(r, 25));
            mockState.session = refreshedSession;
            for (const cb of mockState.subscribers) {
                await cb('TOKEN_REFRESHED', refreshedSession);
            }
        })();

        // Fire initAuth() and loadSavedGraffitiWall() concurrently (exact /world cold boot)
        const deadline = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('DEADLOCK: auth or graffiti hung > 1000ms')), 1000)
        );
        const [, graffitiUrl] = await Promise.race([
            Promise.all([initAuth(), loadSavedGraffitiWall()]),
            deadline
        ]);

        expect(get(authLoading)).toBe(false);
        expect(get(userProfile)?.x_username).toBe('ellipsistwo_');
        expect(graffitiUrl).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');

        // Also verify a subsequent TOKEN_REFRESHED while holding refreshingDeferred NEVER deadlocks!
        let releaseRefresh!: () => void;
        mockState.refreshLockPromise = new Promise<void>((r) => {
            releaseRefresh = r;
        });

        const countBefore = mockState.profileSelectCount;
        const notifyWork = (async () => {
            for (const cb of mockState.subscribers) {
                await cb('TOKEN_REFRESHED', refreshedSession);
            }
            releaseRefresh();
        })();

        await Promise.race([
            notifyWork,
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('DEADLOCK: TOKEN_REFRESHED subscriber blocked refreshLock')), 500)
            )
        ]);

        // Allow deferred setTimeout(..., 0) profile sync to flush cleanly after lock release
        await new Promise((r) => setTimeout(r, 30));
        expect(mockState.profileSelectCount).toBeGreaterThan(countBefore);
    });

    it('renders all 9 downscaled ring pairs with zero subpixel alpha gap across the seam', async () => {
        const root = process.cwd();
        for (let r = 1; r <= 9; r++) {
            const topPath = path.join(root, 'static', 'traits-256', 'ring', `top-ring-${r}.webp`);
            const botPath = path.join(root, 'static', 'traits-256', 'ring', `bottom-ring-${r}.webp`);
            const [tOut, bOut] = await Promise.all([
                sharp(topPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
                sharp(botPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
            ]);
            const sz = tOut.info.width;
            const seamY = 178;
            let interiorCols = 0;
            let dips = 0;
            let minCombAlpha = 255;

            for (let x = 0; x < sz; x++) {
                const aAbove = tOut.data[((seamY - 2) * sz + x) * 4 + 3];
                const aBelow = bOut.data[((seamY + 2) * sz + x) * 4 + 3];
                if (aAbove > 240 && aBelow > 240) {
                    interiorCols++;
                    for (let dy = -1; dy <= 1; dy++) {
                        const i = ((seamY + dy) * sz + x) * 4 + 3;
                        const aT = tOut.data[i] / 255;
                        const aB = bOut.data[i] / 255;
                        const comb = Math.round((aB + aT * (1 - aB)) * 255);
                        if (comb < minCombAlpha) minCombAlpha = comb;
                        if (comb < 245) dips++;
                    }
                }
            }

            expect(interiorCols, `ring-${r} interior columns`).toBeGreaterThan(40);
            expect(dips, `ring-${r} seam dips (<245 alpha)`).toBe(0);
            expect(minCombAlpha, `ring-${r} min combined alpha`).toBeGreaterThanOrEqual(245);
        }
    });

    it('ships a valid transparent 256x256 Shogun Bot PNG at static/images/dojo_shogun_bot.png', async () => {
        const botPath = path.join(process.cwd(), 'static', 'images', 'dojo_shogun_bot.png');
        expect(fs.existsSync(botPath)).toBe(true);
        const decoded = await sharp(botPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        expect(decoded.info.width).toBe(256);
        expect(decoded.info.height).toBe(256);
        // Top-left corner must be transparent (no ugly solid background box)
        expect(decoded.data[3]).toBe(0);
        // Must contain substantial visible opaque sprite pixels
        let opaquePixels = 0;
        for (let i = 3; i < decoded.data.length; i += 4) {
            if (decoded.data[i] > 200) opaquePixels++;
        }
        expect(opaquePixels).toBeGreaterThan(10_000);
    });

    it('keeps PFP Maker focus-gated at original 2048px quality without pinning >512px in shared traitImageCache', () => {
        const root = process.cwd();
        const pfpSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'components', 'os', 'PfpMaker.svelte'), 'utf8');
        const desktopSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'components', 'os', 'Desktop.svelte'), 'utf8');

        expect(desktopSrc).toContain('isFocused={win.zIndex === $highestZIndex}');
        expect(pfpSrc).toContain('hasBeenRevealed');
        expect(pfpSrc).toContain('targetSize: useHd ? 2048 : 256');
        expect(pfpSrc).toContain('getCachedTraitImage(src, { hd: true, cache: false })');
        expect(pfpSrc).not.toContain('filter: blur(6px)');
    });
});
