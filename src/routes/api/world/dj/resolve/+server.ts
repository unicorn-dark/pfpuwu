// src/routes/api/world/dj/resolve/+server.ts
/**
 * Stateless, zero-DB metadata resolver for Club Neon Live Link DJ.
 * Supports YouTube, SoundCloud (including on.soundcloud.com), and Spotify
 * (including spotify.link) with strict SSRF allowlist validation & CDN caching.
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { parseStreamUrl } from '$lib/game/activities/clubStreamUrl';

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;
const ipHits = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
    const now = Date.now();
    const prev = ipHits.get(ip) || [];
    const fresh = prev.filter((ts) => now - ts < RATE_WINDOW_MS);
    if (fresh.length >= RATE_LIMIT_MAX) {
        ipHits.set(ip, fresh);
        return true;
    }
    fresh.push(now);
    ipHits.set(ip, fresh);
    if (ipHits.size > 500) {
        for (const [k, list] of ipHits.entries()) {
            if (list.length === 0 || now - list[list.length - 1] >= RATE_WINDOW_MS) {
                ipHits.delete(k);
            }
        }
    }
    return false;
}

function cleanStr(v: unknown, fallback: string, maxLen: number): string {
    if (typeof v !== 'string') return fallback;
    const t = v.replace(/[\r\n\t]+/g, ' ').trim();
    return t ? t.slice(0, maxLen) : fallback;
}

function sanitizeThumb(v: unknown): string | undefined {
    if (typeof v !== 'string') return undefined;
    try {
        const u = new URL(v);
        if (u.protocol !== 'https:') return undefined;
        return u.toString().slice(0, 300);
    } catch {
        return undefined;
    }
}

async function expandShortLink(url: string): Promise<string | null> {
    try {
        const head = await fetch(url, {
            method: 'HEAD',
            redirect: 'follow',
            signal: AbortSignal.timeout(5000)
        });
        if (head.url && head.status !== 405) return head.url;
    } catch {
        // Fallback to GET below
    }
    try {
        const get = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(5000)
        });
        return get.url || null;
    } catch {
        return null;
    }
}

export const GET: RequestHandler = async ({ url, getClientAddress }) => {
    const rawUrl = url.searchParams.get('url') || '';
    if (!rawUrl) {
        return json({ ok: false, error: 'Missing url parameter.' }, { status: 400 });
    }

    let ip = 'anon';
    try {
        ip = getClientAddress() || 'anon';
    } catch {}
    if (isRateLimited(ip)) {
        return json({ ok: false, error: 'Slow down a bit! Too many link lookups.' }, { status: 429 });
    }

    let parsed = parseStreamUrl(rawUrl);
    if (!parsed.ok) {
        return json({ ok: false, error: parsed.error }, { status: 400 });
    }

    // Safely expand short links (on.soundcloud.com / spotify.link) and re-validate against allowlist!
    if (parsed.needsRedirect) {
        const expanded = await expandShortLink(parsed.canonicalUrl);
        if (!expanded) {
            return json({ ok: false, error: 'Could not expand that short link.' }, { status: 502 });
        }
        const reParsed = parseStreamUrl(expanded);
        if (!reParsed.ok || reParsed.needsRedirect || reParsed.provider !== parsed.provider) {
            return json(
                { ok: false, error: 'Short link did not resolve to a supported track.' },
                { status: 400 }
            );
        }
        parsed = reParsed;
    }

    const oembedUrl =
        parsed.provider === 'youtube'
            ? `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.canonicalUrl)}&format=json`
            : parsed.provider === 'soundcloud'
              ? `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(parsed.canonicalUrl)}`
              : `https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.canonicalUrl)}`;

    let title =
        parsed.provider === 'youtube'
            ? `YouTube (${parsed.mediaId})`
            : parsed.provider === 'soundcloud'
              ? 'SoundCloud Track'
              : 'Spotify Track';
    let author: string = parsed.provider;
    let thumbnailUrl: string | undefined =
        parsed.provider === 'youtube'
            ? `https://i.ytimg.com/vi/${parsed.mediaId}/mqdefault.jpg`
            : undefined;

    try {
        const res = await fetch(oembedUrl, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(5500)
        });
        if (parsed.provider === 'youtube' && (res.status === 401 || res.status === 403 || res.status === 404)) {
            return json(
                { ok: false, error: 'This YouTube video is private or cannot be embedded.' },
                { status: 422 }
            );
        }
        if (res.ok) {
            const data = (await res.json()) as Record<string, unknown>;
            title = cleanStr(data.title, title, 120);
            author = cleanStr(data.author_name, author, 80);
            thumbnailUrl = sanitizeThumb(data.thumbnail_url) ?? thumbnailUrl;
        }
    } catch {
        // Timeout fallback keeps valid YouTube/SoundCloud/Spotify URLs playable
    }

    return json(
        {
            ok: true,
            track: {
                provider: parsed.provider,
                mediaId: parsed.mediaId,
                canonicalUrl: parsed.canonicalUrl,
                title,
                author,
                ...(thumbnailUrl ? { thumbnailUrl } : {})
            }
        },
        {
            headers: {
                'Cache-Control': 'public, max-age=3600, s-maxage=86400'
            }
        }
    );
};
