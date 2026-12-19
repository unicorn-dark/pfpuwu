import { describe, expect, it } from 'vitest';
import {
    createAdminCookieValue,
    verifyAdminCookieValue,
    verifyAdminPassword
} from '$lib/server/adminAuth';

describe('adminAuth', () => {
    const validSecret = 'super-secret-admin-pass-2026';

    it('fails closed when ADMIN_PASSWORD is missing, empty, or too short', () => {
        expect(verifyAdminPassword('anything', undefined)).toBe(false);
        expect(verifyAdminPassword('', '')).toBe(false);
        expect(verifyAdminPassword('short', 'short')).toBe(false);
        expect(verifyAdminCookieValue('anything', undefined)).toBe(false);
        expect(verifyAdminCookieValue('', '')).toBe(false);
        expect(verifyAdminCookieValue('tok', '1234567')).toBe(false);
    });

    it('verifies exact matching password and rejects mismatches', () => {
        expect(verifyAdminPassword(validSecret, validSecret)).toBe(true);
        expect(verifyAdminPassword('wrong-password', validSecret)).toBe(false);
        expect(verifyAdminPassword(null, validSecret)).toBe(false);
    });

    it('round-trips HMAC cookie without exposing raw password', () => {
        const token = createAdminCookieValue(validSecret);
        expect(token).not.toBe(validSecret);
        expect(verifyAdminCookieValue(token, validSecret)).toBe(true);
        expect(verifyAdminCookieValue(token + 'x', validSecret)).toBe(false);
        expect(verifyAdminCookieValue(validSecret, validSecret)).toBe(false);
        expect(verifyAdminCookieValue(token, 'different-secret-999')).toBe(false);
    });
});
