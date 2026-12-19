import { describe, expect, it } from 'vitest';
import { isAuthenticatedWorldUser } from '$lib/game/economy/worldEconomy';
import * as twitterOAuth from '$lib/server/twitterOAuth';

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
});
