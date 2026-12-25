// src/lib/server/serverTiming.ts
// S2 Admin-gated Server-Timing header utility with CDN cache-safety helpers.

import { verifyAdminCookieValue } from '$lib/server/adminAuth';

export interface ServerTimingMetric {
    name: string;
    durMs: number;
    desc?: string;
}

export interface CookieReader {
    get(name: string): string | undefined;
}

/**
 * Only exposes Server-Timing in local development (`NODE_ENV === 'development'`)
 * or when a valid HMAC admin session cookie (`uwu_editor_token`) is present.
 * Fails closed in production and test environments without a valid admin cookie.
 */
export function isServerTimingAuthorized(
    cookies: CookieReader | undefined,
    configuredAdminPassword: string | undefined
): boolean {
    if (process.env.NODE_ENV === 'development') return true;
    const token = cookies?.get?.('uwu_editor_token');
    return verifyAdminCookieValue(token, configuredAdminPassword);
}

export class ServerTimingCollector {
    readonly enabled: boolean;
    private readonly startedAt: number;
    private readonly metrics: ServerTimingMetric[] = [];

    constructor(enabled: boolean) {
        this.enabled = enabled;
        this.startedAt = enabled ? performance.now() : 0;
    }

    mark(name: string, durMs: number, desc?: string) {
        if (!this.enabled) return;
        this.metrics.push({ name, durMs: Math.max(0, durMs), desc });
    }

    async timeAsync<T>(name: string, fn: () => Promise<T>, desc?: string): Promise<T> {
        if (!this.enabled) return fn();
        const t0 = performance.now();
        try {
            return await fn();
        } finally {
            this.mark(name, performance.now() - t0, desc);
        }
    }

    toHeaderValue(includeTotal = true): string | null {
        if (!this.enabled) return null;
        const list = [...this.metrics];
        if (includeTotal) {
            list.push({ name: 'total', durMs: Math.max(0, performance.now() - this.startedAt) });
        }
        return list
            .map((m) => {
                const safeName = m.name.replace(/[^a-zA-Z0-9_-]/g, '_');
                const dur = (Math.round(m.durMs * 100) / 100).toFixed(2);
                if (m.desc) {
                    const safeDesc = m.desc.replace(/["\\]/g, '');
                    return `${safeName};dur=${dur};desc="${safeDesc}"`;
                }
                return `${safeName};dur=${dur}`;
            })
            .join(', ');
    }

    /**
     * Merges Server-Timing into response headers AND forces `Cache-Control: private, no-store`
     * whenever Server-Timing is active so admin timing headers NEVER poison public CDN caches!
     */
    applyHeaders(baseHeaders: Record<string, string> = {}): Record<string, string> {
        const headerVal = this.toHeaderValue(true);
        if (!headerVal) return baseHeaders;
        return {
            ...baseHeaders,
            'Server-Timing': headerVal,
            'Cache-Control': 'private, no-store'
        };
    }
}
