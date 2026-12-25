// src/lib/server/supabaseJwt.ts
/**
 * Zero-dependency local ES256/RS256 Supabase JWT verifier using Node built-in `node:crypto` + JWKS.
 * Used as an optional low-latency fast-path on read-only endpoints (e.g. GET /api/world/dojo)
 * so polling skips the Supabase Auth HTTP RTT; returns `null` on any uncertainty so callers
 * fail-safe to `admin.auth.getUser(token)`.
 */

import { createPublicKey, verify, type KeyObject, type JsonWebKeyInput } from 'node:crypto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWKS_TTL_MS = 15 * 60 * 1000;
const JWKS_MIN_REFRESH_GAP_MS = 30 * 1000;

interface JwksCacheEntry {
    keysByKid: Map<string, { key: KeyObject; alg?: string }>;
    fetchedAt: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();

function decodeBase64UrlJson<T = Record<string, unknown>>(seg: string): T | null {
    try {
        const raw = Buffer.from(seg, 'base64url').toString('utf8');
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

export function clearJwksCacheForTest(): void {
    jwksCache.clear();
}

export function primeJwksCacheForTest(
    jwksUrl: string,
    keys: Array<{ kid: string; key: KeyObject; alg?: string }>
): void {
    const keysByKid = new Map<string, { key: KeyObject; alg?: string }>();
    for (const k of keys) {
        keysByKid.set(k.kid, { key: k.key, alg: k.alg });
    }
    jwksCache.set(jwksUrl, { keysByKid, fetchedAt: Date.now() });
}

async function loadJwksKeys(jwksUrl: string, forceRefresh = false): Promise<JwksCacheEntry | null> {
    const now = Date.now();
    const existing = jwksCache.get(jwksUrl);
    if (existing && !forceRefresh && now - existing.fetchedAt < JWKS_TTL_MS) {
        return existing;
    }
    if (existing && forceRefresh && now - existing.fetchedAt < JWKS_MIN_REFRESH_GAP_MS) {
        return existing;
    }

    try {
        const res = await fetch(jwksUrl, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(2500)
        });
        if (!res.ok) return existing ?? null;
        const body = (await res.json()) as {
            keys?: Array<JsonWebKeyInput['key'] & { kid?: string; alg?: string }>;
        };
        if (!Array.isArray(body?.keys)) return existing ?? null;

        const keysByKid = new Map<string, { key: KeyObject; alg?: string }>();
        for (const jwk of body.keys) {
            if (!jwk?.kid) continue;
            try {
                const key = createPublicKey({ key: jwk, format: 'jwk' });
                keysByKid.set(String(jwk.kid), { key, alg: typeof jwk.alg === 'string' ? jwk.alg : undefined });
            } catch {}
        }
        const entry: JwksCacheEntry = { keysByKid, fetchedAt: now };
        jwksCache.set(jwksUrl, entry);
        return entry;
    } catch {
        return existing ?? null;
    }
}

/**
 * Verifies a Supabase access JWT locally against the project's JWKS endpoint.
 * Returns `{ userId }` on verified ES256/RS256 authenticated JWTs, or `null` to fall back to `auth.getUser`.
 */
export async function verifySupabaseJwtLocally(
    accessToken: string,
    opts: { supabaseUrl?: string; jwksUrl?: string; nowSec?: number }
): Promise<{ userId: string } | null> {
    const parts = accessToken.split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
    const payload = decodeBase64UrlJson<{
        sub?: string;
        iss?: string;
        aud?: string | string[];
        role?: string;
        exp?: number;
        nbf?: number;
    }>(payloadB64);

    if (!header || !payload) return null;
    const alg = header.alg;
    if (alg !== 'ES256' && alg !== 'RS256') return null;
    if (!header.kid || !payload.sub || !UUID_RE.test(payload.sub)) return null;

    const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || nowSec >= payload.exp) return null;
    if (typeof payload.nbf === 'number' && nowSec < payload.nbf - 30) return null;

    const baseSupabaseUrl = (opts.supabaseUrl || '').replace(/\/+$/, '');
    if (baseSupabaseUrl) {
        const expectedIss = `${baseSupabaseUrl}/auth/v1`;
        if (payload.iss !== expectedIss) return null;
    }

    const audOk =
        payload.aud === 'authenticated' ||
        (Array.isArray(payload.aud) && payload.aud.includes('authenticated'));
    if (!audOk) return null;

    const jwksUrl =
        (opts.jwksUrl || '').trim() ||
        (baseSupabaseUrl ? `${baseSupabaseUrl}/auth/v1/.well-known/jwks.json` : '');
    if (!jwksUrl) return null;

    let entry = await loadJwksKeys(jwksUrl, false);
    let keyRecord = entry?.keysByKid.get(header.kid);
    if (!keyRecord) {
        entry = await loadJwksKeys(jwksUrl, true);
        keyRecord = entry?.keysByKid.get(header.kid);
    }
    if (!keyRecord) return null;
    if (keyRecord.alg && keyRecord.alg !== alg) return null;

    try {
        const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
        const sigBuf = Buffer.from(sigB64, 'base64url');
        const valid =
            alg === 'ES256'
                ? verify('sha256', signingInput, { key: keyRecord.key, dsaEncoding: 'ieee-p1363' }, sigBuf)
                : verify('sha256', signingInput, keyRecord.key, sigBuf);
        if (!valid) return null;
        return { userId: payload.sub };
    } catch {
        return null;
    }
}
