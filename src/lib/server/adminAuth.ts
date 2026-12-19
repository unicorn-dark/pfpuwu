// src/lib/server/adminAuth.ts
import crypto from 'node:crypto';

const ADMIN_SESSION_DOMAIN = 'pfpuwu_admin_session_v1';
const MIN_SECRET_LENGTH = 8;

function isUsableSecret(secret: string | undefined): secret is string {
    return typeof secret === 'string' && secret.trim().length >= MIN_SECRET_LENGTH;
}

function safeEqualUtf8(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies an admin password in constant time. Fails closed if the server
 * secret is missing, empty, or shorter than 8 characters.
 */
export function verifyAdminPassword(
    candidate: unknown,
    configuredSecret: string | undefined
): boolean {
    if (!isUsableSecret(configuredSecret)) return false;
    if (typeof candidate !== 'string' || candidate.length === 0) return false;
    return safeEqualUtf8(candidate, configuredSecret);
}

/**
 * Returns an HMAC-SHA256 cookie token derived from the configured secret so
 * the raw ADMIN_PASSWORD is never stored in cookies.
 */
export function createAdminCookieValue(configuredSecret: string): string {
    if (!isUsableSecret(configuredSecret)) {
        throw new Error('ADMIN_PASSWORD is not securely configured');
    }
    return crypto
        .createHmac('sha256', configuredSecret)
        .update(ADMIN_SESSION_DOMAIN)
        .digest('base64url');
}

/**
 * Verifies an HMAC admin session cookie in constant time. Fails closed if
 * either the secret or cookie value is missing/invalid.
 */
export function verifyAdminCookieValue(
    cookieVal: string | undefined,
    configuredSecret: string | undefined
): boolean {
    if (!isUsableSecret(configuredSecret)) return false;
    if (typeof cookieVal !== 'string' || cookieVal.length === 0) return false;
    const expected = createAdminCookieValue(configuredSecret);
    return safeEqualUtf8(cookieVal, expected);
}
