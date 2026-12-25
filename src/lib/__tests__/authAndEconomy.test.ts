import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
    createEmptyCabinetBoards,
    isAuthenticatedWorldUser,
    isDefaultAvatarUrl,
    mergeCabinetBoards,
    normalizeCabinetList,
    patchCabinetBoardAvatar,
    resolveCabinetAvatarUrl,
    type ArcadeCabinetBoards
} from '$lib/game/economy/worldEconomy';
import { toCompactAvatarUrl } from '$lib/utils/avatar';
import * as twitterOAuth from '$lib/server/twitterOAuth';
import {
    clearJwksCacheForTest,
    primeJwksCacheForTest,
    verifySupabaseJwtLocally
} from '$lib/server/supabaseJwt';

describe('auth & economy security invariants', () => {
    it('rejects dev, anon, guest, and visitor IDs', () => {
        expect(isAuthenticatedWorldUser('dev-1700000000', '0xsha3')).toBe(false);
        expect(isAuthenticatedWorldUser('user_abc123', 'alice')).toBe(false);
        expect(isAuthenticatedWorldUser('visitor-999', 'bob')).toBe(false);
        expect(isAuthenticatedWorldUser('anon-1', 'alice')).toBe(false);
        expect(isAuthenticatedWorldUser('550e8400-e29b-41d4-a716-446655440000', 'anon12')).toBe(false);
        expect(isAuthenticatedWorldUser('550e8400-e29b-41d4-a716-446655440000', 'guest')).toBe(false);
    });

    it('accepts authenticated Supabase UUID with valid handle', () => {
        expect(isAuthenticatedWorldUser('550e8400-e29b-41d4-a716-446655440000', 'uwuplayer')).toBe(true);
    });

    it('removed unverified OAuth 2.0 handle takeover helpers', () => {
        expect((twitterOAuth as any).createOAuth2VerifiedProof).toBeUndefined();
        expect((twitterOAuth as any).verifyOAuth2VerifiedProof).toBeUndefined();
        expect((twitterOAuth as any).resolvePublicXUserByHandle).toBeUndefined();
    });

    it('encrypts and decrypts OAuth 1.0a token secrets safely and rejects tampering', () => {
        const key = 'test-api-secret-key';
        const secret = 'oauth_tok_secret_value_12345';
        const encrypted = twitterOAuth.encryptOAuth1Secret(secret, key);
        expect(encrypted).not.toContain(secret);
        expect(twitterOAuth.decryptOAuth1Secret(encrypted, key)).toBe(secret);
        expect(twitterOAuth.decryptOAuth1Secret(encrypted, 'wrong-key')).toBeNull();
        expect(twitterOAuth.decryptOAuth1Secret(encrypted.slice(0, -2) + 'AA', key)).toBeNull();
    });

    it('detects default avatars and resolves live profile traits over ghost/default fallbacks', () => {
        expect(isDefaultAvatarUrl('')).toBe(true);
        expect(isDefaultAvatarUrl('/unicorn.png')).toBe(true);
        expect(isDefaultAvatarUrl('data:image/png;base64,abc')).toBe(true);
        expect(isDefaultAvatarUrl('https://pbs.twimg.com/profile_images/foo.png')).toBe(true);
        expect(isDefaultAvatarUrl('/unicorn.png?t=1.2.3.4')).toBe(false);

        const compact = toCompactAvatarUrl('data:image/png;base64,abc', { body: 1, eyes: 2 });
        expect(compact.startsWith('/unicorn.png?t=')).toBe(true);

        // Live profile traits take priority over stale ghost/default URLs
        expect(
            resolveCabinetAvatarUrl('/unicorn.png', { a: '/unicorn.png?t=0.0' }, 'data:image/png;base64,abc', {
                body: 1,
                eyes: 2
            })
        ).toBe(compact);
        // Falls back to ghost `a` when primary is default
        expect(resolveCabinetAvatarUrl('/unicorn.png', { a: '/unicorn.png?t=2.1' })).toBe('/unicorn.png?t=2.1');
        // Falls back to `/unicorn.png` when everything is missing/unsafe
        expect(resolveCabinetAvatarUrl('data:image/png;base64,abc', { a: 'data:image/png;base64,xyz' })).toBe(
            '/unicorn.png'
        );
    });

    it('normalizeCabinetList falls back to ghost_json.a and upgrades ties from /unicorn.png', () => {
        const list = normalizeCabinetList([
            {
                user_id: 'u1',
                username: 'Alice',
                avatar_url: '/unicorn.png',
                score: 1200,
                ghost_json: null,
                updated_at: '2026-12-19T00:00:00Z'
            },
            {
                user_id: 'u1',
                username: '@alice',
                avatar_url: '/unicorn.png',
                score: 1200,
                ghost_json: { v: 1, u: 'alice', a: '/unicorn.png?t=3.2.1' },
                updated_at: '2026-12-20T00:00:00Z'
            }
        ]);
        expect(list.length).toBe(1);
        expect(list[0].username).toBe('alice');
        expect(list[0].avatar_url).toBe('/unicorn.png?t=3.2.1');
    });

    it('mergeCabinetBoards tolerates missing .coin arrays and patchCabinetBoardAvatar updates all games', () => {
        const partial = {
            dailyPeriod: 'daily:2026-12-20',
            daily: {
                snake: [
                    {
                        user_id: 'u1',
                        username: 'bob',
                        avatar_url: '/unicorn.png',
                        score: 500,
                        updated_at: '2026-12-20T00:00:00Z'
                    }
                ],
                breaker: []
            },
            alltime: { snake: [], breaker: [] }
        } as unknown as ArcadeCabinetBoards;

        const merged = mergeCabinetBoards(createEmptyCabinetBoards('daily:2026-12-20'), partial);
        expect(merged.daily.coin).toEqual([]);
        expect(merged.daily.snake[0].username).toBe('bob');

        const patched = patchCabinetBoardAvatar(merged, '@Bob', '/unicorn.png?t=5.4.3');
        expect(patched.daily.snake[0].avatar_url).toBe('/unicorn.png?t=5.4.3');
    });

    it('[B8-sql] verifies valid ES256 Supabase JWTs locally and rejects expired/wrong-iss/tampered tokens', async () => {
        clearJwksCacheForTest();
        const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const jwksUrl = 'https://unit.supabase.co/auth/v1/.well-known/jwks.json';
        primeJwksCacheForTest(jwksUrl, [{ kid: 'k1', key: publicKey, alg: 'ES256' }]);

        const signJwt = (payloadObj: Record<string, unknown>) => {
            const h = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'k1' })).toString('base64url');
            const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
            const s = sign('sha256', Buffer.from(`${h}.${p}`), {
                key: privateKey,
                dsaEncoding: 'ieee-p1363'
            }).toString('base64url');
            return `${h}.${p}.${s}`;
        };

        const uid = '550e8400-e29b-41d4-a716-446655440000';
        const nowSec = 2_000_000_000;
        const valid = signJwt({
            sub: uid,
            iss: 'https://unit.supabase.co/auth/v1',
            aud: 'authenticated',
            exp: nowSec + 600
        });
        expect(
            await verifySupabaseJwtLocally(valid, {
                supabaseUrl: 'https://unit.supabase.co',
                jwksUrl,
                nowSec
            })
        ).toEqual({ userId: uid });

        // Expired
        const expired = signJwt({
            sub: uid,
            iss: 'https://unit.supabase.co/auth/v1',
            aud: 'authenticated',
            exp: nowSec - 1
        });
        expect(
            await verifySupabaseJwtLocally(expired, {
                supabaseUrl: 'https://unit.supabase.co',
                jwksUrl,
                nowSec
            })
        ).toBeNull();

        // Wrong issuer
        const wrongIss = signJwt({
            sub: uid,
            iss: 'https://evil.supabase.co/auth/v1',
            aud: 'authenticated',
            exp: nowSec + 600
        });
        expect(
            await verifySupabaseJwtLocally(wrongIss, {
                supabaseUrl: 'https://unit.supabase.co',
                jwksUrl,
                nowSec
            })
        ).toBeNull();

        // Tampered signature
        expect(
            await verifySupabaseJwtLocally(`${valid.slice(0, -4)}AAAA`, {
                supabaseUrl: 'https://unit.supabase.co',
                jwksUrl,
                nowSec
            })
        ).toBeNull();
    });
});
