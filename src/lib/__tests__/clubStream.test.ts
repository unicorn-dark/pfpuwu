import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    MAX_STREAM_QUEUE,
    parseStreamUrl,
    sanitizeStreamTrack
} from '$lib/game/activities/clubStreamUrl';
import type { ClubStreamTrack } from '$lib/game/activities/clubStreamTypes';
import { ClubMusicController, SYNC_REPLY_COALESCE_MS } from '$lib/game/audio/clubMusicController';
import { shouldSeekForDrift } from '$lib/game/audio/clubStreamPlayer';

function makeTrack(overrides: Partial<ClubStreamTrack> = {}): ClubStreamTrack {
    return {
        uid: 'yt_dQw4w9WgXcQ_1',
        provider: 'youtube',
        mediaId: 'dQw4w9WgXcQ',
        canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'Never Gonna Give You Up',
        author: 'Rick Astley',
        addedBy: 'alice',
        addedById: 'u-1',
        ...overrides
    };
}

function createFakeControllerDeps() {
    let nowMs = 10_000;
    const clubAudio = {
        playing: false,
        playTrack: vi.fn(() => { clubAudio.playing = true; }),
        stop: vi.fn(() => { clubAudio.playing = false; }),
        isPlaying: () => clubAudio.playing,
        setTempoRatio: vi.fn(),
        setMusicMute: vi.fn(),
        onBarCompleted: null as ((n: number) => void) | null
    };
    const groovebox = {
        playing: false,
        start: vi.fn(() => { groovebox.playing = true; }),
        stop: vi.fn(() => { groovebox.playing = false; }),
        isPlaying: () => groovebox.playing,
        setPattern: vi.fn(),
        setPunchFx: vi.fn(),
        getBeatPosition: () => 0,
        syncPhase: vi.fn(),
        getPlayheadState: () => ({ step: 0, bank: 0 as const, patternIdx: 0, queuedIdx: null, songEntryIdx: 0, playing: groovebox.playing })
    };
    const audioHub = {
        isMusicMuted: false,
        djFilter: 0,
        setDjFilter: vi.fn((n: number) => { audioHub.djFilter = n; }),
        getDjFilter: () => audioHub.djFilter,
        setMusicMuted: vi.fn((m: boolean) => { audioHub.isMusicMuted = m; })
    };
    const network = {
        broadcastDJTrack: vi.fn(),
        broadcastClubFx: vi.fn()
    };
    const ctrl = new ClubMusicController({ clubAudio, groovebox, audioHub, now: () => nowMs });
    ctrl.setIdentity('u-1', 'alice', false);
    ctrl.setNetwork(network);
    return {
        ctrl,
        clubAudio,
        groovebox,
        audioHub,
        network,
        advance: (ms: number) => { nowMs += ms; }
    };
}

describe('Club Neon Live Link DJ — URL parser, sanitizer, drift & controller', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('parses valid YouTube, SoundCloud & Spotify URLs and blocks SSRF/invalid targets', () => {
        // YouTube variants
        expect(parseStreamUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123')).toEqual({
            ok: true,
            provider: 'youtube',
            mediaId: 'dQw4w9WgXcQ',
            canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
        });
        expect(parseStreamUrl('https://youtu.be/dQw4w9WgXcQ?t=42')).toMatchObject({ ok: true, provider: 'youtube', mediaId: 'dQw4w9WgXcQ' });
        expect(parseStreamUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toMatchObject({ ok: true, provider: 'youtube', mediaId: 'dQw4w9WgXcQ' });
        expect(parseStreamUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toMatchObject({ ok: true, provider: 'youtube', mediaId: 'dQw4w9WgXcQ' });
        expect(parseStreamUrl('youtu.be/dQw4w9WgXcQ')).toMatchObject({ ok: true, provider: 'youtube', mediaId: 'dQw4w9WgXcQ' });

        // SoundCloud variants
        expect(parseStreamUrl('https://soundcloud.com/forss/flickermood?si=abc')).toMatchObject({
            ok: true,
            provider: 'soundcloud',
            canonicalUrl: 'https://soundcloud.com/forss/flickermood'
        });
        expect(parseStreamUrl('https://on.soundcloud.com/abc123XY')).toMatchObject({
            ok: true,
            provider: 'soundcloud',
            needsRedirect: true
        });
        expect(parseStreamUrl('https://soundcloud.com/discover').ok).toBe(false);

        // Spotify variants
        expect(parseStreamUrl('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=xyz')).toEqual({
            ok: true,
            provider: 'spotify',
            mediaId: '4uLU6hMCjMI75M1A2tKUQC',
            canonicalUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'
        });
        expect(parseStreamUrl('https://open.spotify.com/intl-es/track/4uLU6hMCjMI75M1A2tKUQC')).toMatchObject({
            ok: true,
            provider: 'spotify',
            mediaId: '4uLU6hMCjMI75M1A2tKUQC'
        });
        expect(parseStreamUrl('https://spotify.link/xyz123AB')).toMatchObject({
            ok: true,
            provider: 'spotify',
            needsRedirect: true
        });
        expect(parseStreamUrl('https://open.spotify.com/playlist/4uLU6hMCjMI75M1A2tKUQC').ok).toBe(false);

        // Reject unsafe / disallowed URLs
        expect(parseStreamUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ').ok).toBe(false);
        expect(parseStreamUrl('javascript:alert(1)').ok).toBe(false);
        expect(parseStreamUrl('https://127.0.0.1/watch?v=dQw4w9WgXcQ').ok).toBe(false);
        expect(parseStreamUrl('https://evil.com/watch?v=dQw4w9WgXcQ').ok).toBe(false);
        expect(parseStreamUrl('https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ').ok).toBe(false);
        expect(parseStreamUrl('https://www.youtube.com:8080/watch?v=dQw4w9WgXcQ').ok).toBe(false);
    });

    it('sanitizes wire tracks and applies 2.0s drift threshold', () => {
        expect(sanitizeStreamTrack({ provider: 'youtube', canonicalUrl: 'https://evil.com' })).toBeNull();
        const clean = sanitizeStreamTrack({
            provider: 'youtube',
            canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            title: 'A'.repeat(200),
            author: 'Artist\nName',
            thumbnailUrl: 'http://insecure.example/x.jpg'
        });
        expect(clean?.title.length).toBe(120);
        expect(clean?.author).toBe('Artist Name');
        expect(clean?.thumbnailUrl).toBeUndefined();

        expect(shouldSeekForDrift(10, 11.8)).toBe(false);
        expect(shouldSeekForDrift(10, 12.1)).toBe(true);
    });

    it('handles Free-for-All stream takeover, queue cap (8), auto-advance, late-join sync & zone exit', () => {
        vi.useFakeTimers();
        const { ctrl, clubAudio, groovebox, network } = createFakeControllerDeps();

        // Start built-in deck first
        ctrl.dropDeckTrack(1, true);
        expect(ctrl.getView().sourceMode).toBe('deck');

        // Dropping stream stops deck + groovebox and broadcasts stream_play
        const t1 = makeTrack();
        expect(ctrl.dropStreamTrack(t1).ok).toBe(true);
        expect(ctrl.getView().sourceMode).toBe('stream');
        expect(clubAudio.stop).toHaveBeenCalled();
        expect(groovebox.stop).toHaveBeenCalled();
        expect(network.broadcastClubFx).toHaveBeenCalledWith(expect.objectContaining({ kind: 'stream_play' }));

        // Free-for-All: remote DJ with higher epoch immediately replaces song
        const t2 = makeTrack({
            uid: 'sc_forss_1',
            provider: 'soundcloud',
            mediaId: 'forss/flickermood',
            canonicalUrl: 'https://soundcloud.com/forss/flickermood',
            title: 'Flickermood',
            addedBy: 'bob',
            addedById: 'u-2'
        });
        ctrl.handleRemoteClubFx({
            kind: 'stream_play',
            djId: 'u-2',
            djUser: 'bob',
            ep: 99,
            track: t2,
            posSec: 12,
            isPlaying: true,
            queue: [],
            ts: 10_500
        });
        expect(ctrl.getView().roomState.streamState.active?.uid).toBe('sc_forss_1');
        expect(ctrl.getView().roomState.djUser).toBe('bob');

        // Local user can still take over Free-for-All (ep > 99!)
        ctrl.dropStreamTrack(t1);
        expect(ctrl.getView().roomState.djLease!.ep).toBeGreaterThan(99);
        expect(ctrl.getView().roomState.streamState.active?.uid).toBe(t1.uid);

        // Queue caps strictly at 8
        for (let i = 0; i < 12; i++) {
            ctrl.enqueueStreamTrack(
                makeTrack({
                    uid: `q_${i}`,
                    mediaId: `vid${String(i).padStart(8, '0')}`,
                    canonicalUrl: `https://www.youtube.com/watch?v=vid${String(i).padStart(8, '0')}`,
                    title: `Track ${i}`
                })
            );
        }
        expect(ctrl.getView().roomState.streamState.queue.length).toBe(MAX_STREAM_QUEUE);

        // Late-joiner gb_sync_req replies with live stream_play + streamPosProvider playhead
        ctrl.setStreamPosProvider(() => 42.5);
        network.broadcastClubFx.mockClear();
        ctrl.handleRemoteClubFx({ kind: 'gb_sync_req', requesterId: 'u-late', v: 2, ts: 11_000 });
        vi.advanceTimersByTime(SYNC_REPLY_COALESCE_MS + 10);
        expect(network.broadcastClubFx).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'stream_play', posSec: 42.5 })
        );

        // Track end auto-advances queue
        ctrl.handleStreamTrackEnded();
        expect(ctrl.getView().roomState.streamState.active?.uid).toBe('q_0');
        expect(ctrl.getView().roomState.streamState.queue.length).toBe(MAX_STREAM_QUEUE - 1);

        // Leaving Casino clears stream and releases lease
        ctrl.setZone('forest');
        expect(ctrl.getView().roomState.streamState.active).toBeNull();
        expect(ctrl.getView().sourceMode).toBe('deck');

        ctrl.dispose();
    });

    it('never restarts base clubAudio over an active stream on clicks, mute toggles, or zone sync', () => {
        const { ctrl, clubAudio, groovebox } = createFakeControllerDeps();
        const t1 = makeTrack();

        expect(ctrl.dropStreamTrack(t1).ok).toBe(true);
        expect(ctrl.getView().isPlaying).toBe(true);
        expect(ctrl.getView().isRoomPlaying).toBe(true);

        clubAudio.playTrack.mockClear();
        groovebox.start.mockClear();

        // Click / keydown autoplay hook must NOT start base synth track over stream
        ctrl.ensureWorldMusicStarted();
        expect(clubAudio.playTrack).not.toHaveBeenCalled();
        expect(groovebox.start).not.toHaveBeenCalled();

        // Guest preview hook must NOT start base synth track over stream
        ctrl.startLocalPreviewIfIdle();
        expect(clubAudio.playTrack).not.toHaveBeenCalled();

        // Mute then unmute must keep stream exclusive (never fall back to base deck)
        ctrl.toggleWorldMusic();
        expect(ctrl.getView().isPlaying).toBe(false);
        ctrl.toggleWorldMusic();
        expect(clubAudio.playTrack).not.toHaveBeenCalled();
        expect(ctrl.getView().isPlaying).toBe(true);

        // Re-syncing Casino zone must preserve stream mode without starting base deck
        ctrl.setZone('casino', 1);
        expect(clubAudio.playTrack).not.toHaveBeenCalled();
        expect(ctrl.getView().sourceMode).toBe('stream');

        // Remote switch back to deck clears streamState.active cleanly
        ctrl.handleRemoteDjTrack(2, 'bob');
        expect(ctrl.getView().sourceMode).toBe('deck');
        expect(ctrl.getView().roomState.streamState.active).toBeNull();

        ctrl.dispose();
    });

    it('supports Custodian handoff, ranked gb_sync_req reply, epoch fencing, endedUid/Spotify guard, carryStream & RPC circuit breaker', async () => {
        vi.useFakeTimers();
        const { ctrl, clubAudio, network, advance } = createFakeControllerDeps();
        const store = new Map<string, string>();
        const origWindow = (globalThis as any).window;
        (globalThis as any).window = {
            localStorage: {
                getItem: (k: string) => store.get(k) ?? null,
                setItem: (k: string, v: string) => { store.set(k, v); },
                removeItem: (k: string) => { store.delete(k); }
            }
        };

        try {
            // Custodian election: lowest authenticated Casino peer when lease absent/departed
            ctrl.setIdentity('u-b', 'bob', false);
            ctrl.setCasinoPeerIdsProvider(() => ['u-c', 'u-a']);
            expect(ctrl.getCustodianRank()).toBe(1);
            ctrl.setCasinoPeerIdsProvider(() => ['u-c']);
            expect(ctrl.getCustodianRank()).toBe(0);

            // Start remote stream held by 'u-a' at ep=10; 'u-b' is NOT lease holder
            const t1 = makeTrack({
                uid: 'sp_1',
                provider: 'spotify',
                mediaId: '4uLU6hMCjMI75M1A2tKUQC',
                canonicalUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
                durationSec: 30
            });
            const t2 = makeTrack({
                uid: 'yt_2',
                mediaId: 'vid00000002',
                canonicalUrl: 'https://www.youtube.com/watch?v=vid00000002',
                title: 'Next Up',
                durationSec: 180
            });
            ctrl.handleRemoteClubFx({
                kind: 'stream_play',
                djId: 'u-a',
                djUser: 'alice',
                ep: 10,
                track: t1,
                posSec: 5,
                isPlaying: true,
                queue: [t2],
                ts: 10_000
            });
            expect(ctrl.getCustodianRank()).toBe(-1);

            // Stale stream_stop (ep=9) & stale handleRemoteDjTrack (ep=9) MUST be rejected!
            ctrl.handleRemoteClubFx({ kind: 'stream_stop', djId: 'u-x', ep: 9, ts: 10_100 });
            expect(ctrl.getView().roomState.streamState.active?.uid).toBe('sp_1');
            ctrl.handleRemoteDjTrack(2, 'stale', { djId: 'u-x', ep: 9 });
            expect(ctrl.getView().sourceMode).toBe('stream');

            // When 'u-a' leaves Casino, departedDjIds promotes 'u-b' to Custodian rank 0 immediately
            ctrl.handlePeerLeft('u-a');
            expect(ctrl.getCustodianRank()).toBe(0);

            // Ranked gb_sync_req reply fires even when 'u-b' is NOT active lease holder
            network.broadcastClubFx.mockClear();
            ctrl.handleRemoteClubFx({ kind: 'gb_sync_req', requesterId: 'u-late', v: 2, ts: 10_200 });
            vi.advanceTimersByTime(SYNC_REPLY_COALESCE_MS + 100);
            expect(network.broadcastClubFx).toHaveBeenCalledWith(
                expect.objectContaining({ kind: 'stream_play', track: expect.objectContaining({ uid: 'sp_1' }) })
            );

            // Buffering posSec=0 guard keeps projected elapsed position (> 0.25s)
            advance(5_000);
            ctrl.setStreamPosProvider(() => 0);
            network.broadcastClubFx.mockClear();
            ctrl.handleRemoteClubFx({ kind: 'gb_sync_req', requesterId: 'u-late2', v: 2, ts: 15_200 });
            vi.advanceTimersByTime(SYNC_REPLY_COALESCE_MS + 100);
            const sentPlay = network.broadcastClubFx.mock.calls.find((c) => c[0]?.kind === 'stream_play')?.[0];
            expect(sentPlay.posSec).toBeGreaterThan(1);

            // Wrong endedUid and Spotify 30s preview false-end are ignored; real track end advances queue cleanly
            ctrl.handleStreamTrackEnded('wrong_uid', 10);
            expect(ctrl.getView().roomState.streamState.active?.uid).toBe('sp_1');
            ctrl.handleStreamTrackEnded('sp_1', 30);
            expect(ctrl.getView().roomState.streamState.active?.uid).toBe('sp_1');
            ctrl.handleStreamTrackEnded('sp_1', 180);
            expect(ctrl.getView().roomState.streamState.active?.uid).toBe('yt_2');

            // toggleStreamPlayPause updates playing state and restarts keepalive
            ctrl.toggleStreamPlayPause();
            expect(ctrl.getView().roomState.streamState.isPlaying).toBe(false);
            ctrl.toggleStreamPlayPause();
            expect(ctrl.getView().roomState.streamState.isPlaying).toBe(true);

            // carryStream suppresses ambient zone deck playback when leaving Casino
            ctrl.setCarryStream(true);
            clubAudio.playTrack.mockClear();
            ctrl.setZone('forest');
            expect(ctrl.getView().sourceMode).toBe('stream');
            expect(ctrl.getView().roomState.streamState.active?.uid).toBe('yt_2');
            expect(clubAudio.playTrack).not.toHaveBeenCalled();

            // Turning carryStream OFF clears stream outside Casino
            ctrl.setCarryStream(false);
            expect(ctrl.getView().roomState.streamState.active).toBeNull();
            expect(ctrl.getView().sourceMode).toBe('deck');

            // Verify stopped tombstone & RPC circuit breaker (42883)
            const persistence = await import('$lib/game/audio/clubStreamPersistence');
            const { supabase } = await import('$lib/supabaseClient');
            persistence.resetStreamRpcCircuitBreakerForTest();
            const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: { code: '42883', message: 'missing fn' } } as any);

            persistence.saveLocalStreamMirror(
                { active: t2, isPlaying: true, posSec: 12, updatedAtMs: 10_000, queue: [] },
                15,
                'u-b',
                'bob',
                false,
                10_000
            );
            const restored = await persistence.loadClubStreamRemote(15_000);
            expect(restored?.state.active?.uid).toBe('yt_2');
            expect(restored?.state.posSec).toBeCloseTo(17, 1);
            // Second read skips supabase.rpc because circuit breaker tripped on 42883
            const callsAfterTrip = rpcSpy.mock.calls.length;
            await persistence.loadClubStreamRemote(16_000);
            expect(rpcSpy.mock.calls.length).toBe(callsAfterTrip);

            // Stopped tombstone prevents resurrection
            persistence.saveLocalStreamMirror(
                { active: null, isPlaying: false, posSec: 0, updatedAtMs: 16_000, queue: [] },
                16,
                'u-b',
                'bob',
                true,
                16_000
            );
            expect(persistence.loadLocalStreamMirror(16_500).result).toBeNull();
            expect(persistence.loadLocalStreamMirror(16_500).stoppedEp).toBe(16);

            rpcSpy.mockRestore();
        } finally {
            ctrl.dispose();
            (globalThis as any).window = origWindow;
        }
    });
});
