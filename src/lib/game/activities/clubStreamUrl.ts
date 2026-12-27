// src/lib/game/activities/clubStreamUrl.ts
/**
 * Pure zero-dependency URL parser, SSRF allowlist validator, wire sanitizer,
 * and client-local Recent Drops storage for Club Neon Live Link DJ.
 */

import type { ClubStreamTrack, StreamProvider } from './clubStreamTypes';

export const MAX_STREAM_QUEUE = 8;
export const RECENT_DROPS_KEY = 'pfpuwu_dj_recent_links_v1';
export const RECENT_DROPS_MAX = 12;

export type ParsedStreamUrlResult =
    | {
          ok: true;
          provider: StreamProvider;
          mediaId: string;
          canonicalUrl: string;
          needsRedirect?: boolean;
      }
    | { ok: false; error: string };

const YT_HOSTS = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtu.be'
]);
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const SC_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const SC_SHORT_HOSTS = new Set(['on.soundcloud.com']);
const SC_SYSTEM_SEGMENTS = new Set([
    'discover',
    'stream',
    'search',
    'you',
    'upload',
    'pages',
    'terms-of-use',
    'settings',
    'messages',
    'notifications',
    'charts',
    'popular',
    'people',
    'stations',
    'pro'
]);

const SPOTIFY_TRACK_ID_RE = /^[A-Za-z0-9]{22}$/;
const IP_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[.*\]$/;

function normalizeInputUrl(raw: string): URL | { error: string } {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { error: 'Paste a YouTube, SoundCloud, or Spotify link.' };
    if (trimmed.length > 1024) return { error: 'Link is too long.' };

    // Auto-prepend https:// ONLY when user omits scheme on a known allowed host
    let candidate = trimmed;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
        const hostPrefix = candidate.split('/')[0].toLowerCase();
        if (
            YT_HOSTS.has(hostPrefix) ||
            SC_HOSTS.has(hostPrefix) ||
            SC_SHORT_HOSTS.has(hostPrefix) ||
            hostPrefix === 'open.spotify.com' ||
            hostPrefix === 'spotify.link'
        ) {
            candidate = `https://${candidate}`;
        } else {
            return { error: 'Unsupported link. Paste a YouTube, SoundCloud, or Spotify track link.' };
        }
    }

    let parsed: URL;
    try {
        parsed = new URL(candidate);
    } catch {
        return { error: 'That does not look like a valid URL.' };
    }

    if (parsed.protocol !== 'https:') {
        return { error: 'Only HTTPS YouTube, SoundCloud, and Spotify links are allowed.' };
    }
    if (parsed.username || parsed.password) {
        return { error: 'URLs with credentials are not allowed.' };
    }
    if (parsed.port && parsed.port !== '443') {
        return { error: 'Non-standard ports are not allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (IP_LITERAL_RE.test(host) || host === 'localhost' || host.endsWith('.local')) {
        return { error: 'Host not allowed.' };
    }
    return parsed;
}

export function parseStreamUrl(rawUrl: string): ParsedStreamUrlResult {
    const parsed = normalizeInputUrl(rawUrl);
    if ('error' in parsed) {
        return { ok: false, error: parsed.error };
    }

    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);

    // 1. YouTube
    if (YT_HOSTS.has(host)) {
        let videoId = '';
        if (host === 'youtu.be') {
            videoId = parts[0] || '';
        } else if (parts[0] === 'watch' || parsed.searchParams.has('v')) {
            videoId = parsed.searchParams.get('v') || '';
        } else if (
            parts.length >= 2 &&
            (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live')
        ) {
            videoId = parts[1];
        }
        if (!YT_ID_RE.test(videoId)) {
            return { ok: false, error: 'Could not find a valid YouTube video ID in that link.' };
        }
        return {
            ok: true,
            provider: 'youtube',
            mediaId: videoId,
            canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`
        };
    }

    // 2. SoundCloud
    if (SC_SHORT_HOSTS.has(host)) {
        const token = parts[0] || '';
        if (!token || !/^[A-Za-z0-9_-]{3,48}$/.test(token)) {
            return { ok: false, error: 'Invalid SoundCloud short link.' };
        }
        return {
            ok: true,
            provider: 'soundcloud',
            mediaId: token,
            canonicalUrl: `https://on.soundcloud.com/${token}`,
            needsRedirect: true
        };
    }
    if (SC_HOSTS.has(host)) {
        const artist = (parts[0] || '').toLowerCase();
        if (parts.length < 2 || SC_SYSTEM_SEGMENTS.has(artist)) {
            return { ok: false, error: 'Paste a specific SoundCloud track or set link.' };
        }
        const cleanPath = parts.slice(0, 3).map((p) => encodeURIComponent(decodeURIComponent(p))).join('/');
        return {
            ok: true,
            provider: 'soundcloud',
            mediaId: cleanPath,
            canonicalUrl: `https://soundcloud.com/${cleanPath}`
        };
    }

    // 3. Spotify
    if (host === 'spotify.link') {
        const token = parts[0] || '';
        if (!token || !/^[A-Za-z0-9_-]{3,48}$/.test(token)) {
            return { ok: false, error: 'Invalid Spotify short link.' };
        }
        return {
            ok: true,
            provider: 'spotify',
            mediaId: token,
            canonicalUrl: `https://spotify.link/${token}`,
            needsRedirect: true
        };
    }
    if (host === 'open.spotify.com') {
        const offset = parts[0] && /^intl-[a-z]{2}(?:-[a-z]{2})?$/i.test(parts[0]) ? 1 : 0;
        const kind = parts[offset] || '';
        const id = parts[offset + 1] || '';
        if (kind !== 'track' || !SPOTIFY_TRACK_ID_RE.test(id)) {
            return { ok: false, error: 'Paste a Spotify track link (open.spotify.com/track/...).' };
        }
        return {
            ok: true,
            provider: 'spotify',
            mediaId: id,
            canonicalUrl: `https://open.spotify.com/track/${id}`
        };
    }

    return { ok: false, error: 'Unsupported link. Use YouTube, SoundCloud, or Spotify.' };
}

function cleanText(v: unknown, fallback: string, maxLen: number): string {
    if (typeof v !== 'string') return fallback;
    const t = v.replace(/[\r\n\t]+/g, ' ').trim();
    return t ? t.slice(0, maxLen) : fallback;
}

export function sanitizeStreamTrack(raw: unknown): ClubStreamTrack | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const provider = obj.provider;
    if (provider !== 'youtube' && provider !== 'soundcloud' && provider !== 'spotify') {
        return null;
    }
    const rawUrl = typeof obj.canonicalUrl === 'string' ? obj.canonicalUrl : '';
    const parsed = parseStreamUrl(rawUrl);
    if (!parsed.ok || parsed.needsRedirect || parsed.provider !== provider) {
        return null;
    }
    const uid = cleanText(obj.uid, `${provider}_${parsed.mediaId}`, 80);
    const title = cleanText(obj.title, `${provider.toUpperCase()} Track`, 120);
    const author = cleanText(obj.author, provider, 80);
    const addedBy = cleanText(obj.addedBy, 'DJ', 40);
    const addedById = cleanText(obj.addedById, '', 80);
    let thumbnailUrl: string | undefined;
    if (typeof obj.thumbnailUrl === 'string' && obj.thumbnailUrl.startsWith('https://')) {
        thumbnailUrl = obj.thumbnailUrl.slice(0, 300);
    }
    const durationSec =
        typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec > 0
            ? Math.min(43200, Math.round(obj.durationSec))
            : undefined;

    return {
        uid,
        provider,
        mediaId: parsed.mediaId,
        canonicalUrl: parsed.canonicalUrl,
        title,
        author,
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        addedBy,
        addedById,
        ...(durationSec ? { durationSec } : {})
    };
}

export function getProviderBadge(provider: StreamProvider): { icon: string; label: string; color: string } {
    if (provider === 'youtube') return { icon: '▶️', label: 'YT', color: '#ff3d3d' };
    if (provider === 'soundcloud') return { icon: '☁️', label: 'SC', color: '#ff7700' };
    return { icon: '🟢', label: 'SP', color: '#1db954' };
}

export function loadRecentDrops(): ClubStreamTrack[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(RECENT_DROPS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: ClubStreamTrack[] = [];
        for (const item of parsed) {
            const clean = sanitizeStreamTrack(item);
            if (clean) out.push(clean);
            if (out.length >= RECENT_DROPS_MAX) break;
        }
        return out;
    } catch {
        return [];
    }
}

export function saveRecentDrop(track: ClubStreamTrack): ClubStreamTrack[] {
    const existing = loadRecentDrops();
    const key = `${track.provider}:${track.mediaId}`;
    const next = [track, ...existing.filter((t) => `${t.provider}:${t.mediaId}` !== key)].slice(
        0,
        RECENT_DROPS_MAX
    );
    if (typeof window !== 'undefined') {
        try {
            window.localStorage.setItem(RECENT_DROPS_KEY, JSON.stringify(next));
        } catch {}
    }
    return next;
}
