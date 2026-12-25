import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    UwuPerfProbe,
    computePercentiles,
    parsePerfQueryConfig
} from '$lib/utils/perfProbe';
import {
    ServerTimingCollector,
    isServerTimingAuthorized
} from '$lib/server/serverTiming';
import { createAdminCookieValue } from '$lib/server/adminAuth';
import {
    GrooveboxLibrary,
    LibraryConflictError,
    MAX_LIBRARY_TRACKS,
    type StorageLike
} from '$lib/game/activities/grooveboxLibrary';
import {
    PocketGrooveboxEngine
} from '$lib/game/audio/pocketGroovebox';
import { audioHub } from '$lib/game/audio/audioHub';
import { GB_OUT_TRIM } from '$lib/game/audio/grooveboxSynth';
import { sliceUtf8Bytes } from '$lib/game/activities/grooveboxModel';
import {
    defaultFactoryProjectV2,
    snap2ToProjectV2,
    type GrooveboxProjectV2
} from '$lib/game/activities/grooveboxProjectV2';
import { decodeGrooveboxSnap2 } from '$lib/game/activities/grooveboxModel';
import { SynthStudioController } from '$lib/game/audio/synthStudioController';
import {
    ClubMusicController,
    type IAudioHubControl,
    type IClubAudio,
    type IClubNetwork,
    type IGrooveboxAudio
} from '$lib/game/audio/clubMusicController';
import {
    ProximityVoiceManager,
    MAX_VOICE_PEERS
} from '$lib/game/audio/proximityVoice';
import {
    MAX_TRAIT_CACHE_BYTES,
    clearTraitImageCache,
    getTraitCacheRgbaBytes,
    lruSetTraitImage,
    traitImageCache
} from '$lib/utils/traits';
import {
    persistLocalProfileSafely,
    serializeCompactLocalProfile,
    type UserProfile
} from '$lib/stores/auth';
import {
    compactMuseumSnapshotForNetwork,
    createEmptyMuseumState,
    normalizeArtworkItem
} from '$lib/game/activities/museumArt';

function createCountingStorage(): {
    storage: StorageLike;
    counts: { get: number; set: number; del: number };
} {
    const map = new Map<string, string>();
    const counts = { get: 0, set: 0, del: 0 };
    const storage: StorageLike = {
        getItem(key: string) {
            counts.get++;
            return map.get(key) ?? null;
        },
        setItem(key: string, value: string) {
            counts.set++;
            map.set(key, value);
        },
        removeItem(key: string) {
            counts.del++;
            map.delete(key);
        }
    };
    return { storage, counts };
}

function makeFakeMusicDeps() {
    let gbPlaying = false;
    let lastV2: GrooveboxProjectV2 | null = null;
    const setPatternSpy = vi.fn();
    const setV2ProjectSpy = vi.fn((proj: GrooveboxProjectV2) => {
        lastV2 = proj;
    });
    const startV2Spy = vi.fn((proj: GrooveboxProjectV2) => {
        gbPlaying = true;
        lastV2 = proj;
    });
    const syncPatternPhaseSpy = vi.fn();
    const broadcastClubFx = vi.fn();

    const clubAudio: IClubAudio = {
        playTrack: vi.fn(),
        stop: vi.fn(),
        isPlaying: () => false,
        setTempoRatio: vi.fn(),
        setMusicMute: vi.fn(),
        onBarCompleted: null
    };
    const groovebox: IGrooveboxAudio = {
        start: vi.fn(() => {
            gbPlaying = true;
        }),
        stop: vi.fn(() => {
            gbPlaying = false;
        }),
        isPlaying: () => gbPlaying,
        setPattern: setPatternSpy,
        setV2Project: setV2ProjectSpy,
        startV2: startV2Spy,
        setPunchFx: vi.fn(),
        getBeatPosition: () => 2.25,
        syncPhase: vi.fn(),
        getPlayheadState: () => ({
            step: 9,
            bank: 0,
            patternIdx: 0,
            queuedIdx: null,
            songEntryIdx: 0,
            playing: gbPlaying
        }),
        syncPatternPhase: syncPatternPhaseSpy
    };
    const audioHub: IAudioHubControl = {
        setDjFilter: vi.fn(),
        getDjFilter: () => 0,
        setMusicMuted: vi.fn(),
        isMusicMuted: false
    };
    const network: IClubNetwork = {
        broadcastDJTrack: vi.fn(),
        broadcastClubFx
    };

    return {
        clubAudio,
        groovebox,
        audioHub,
        network,
        broadcastClubFx,
        setPatternSpy,
        setV2ProjectSpy,
        startV2Spy,
        syncPatternPhaseSpy,
        getLastV2: () => lastV2
    };
}

describe('S2 perfProbe & Server-Timing instrumentation', () => {
    it('keeps perfProbe disabled by default and bounds ?perfPeers to 50', () => {
        expect(parsePerfQueryConfig('')).toEqual({ enabled: false, peerCount: 0 });
        expect(parsePerfQueryConfig('?foo=bar')).toEqual({ enabled: false, peerCount: 0 });
        expect(parsePerfQueryConfig('?perf=1')).toEqual({ enabled: true, peerCount: 0 });
        expect(parsePerfQueryConfig('?perf=1&perfPeers=30')).toEqual({ enabled: true, peerCount: 30 });
        expect(parsePerfQueryConfig('?perfPeers=999')).toEqual({ enabled: true, peerCount: 50 });
    });

    it('computes accurate rolling percentiles and render-only synthetic peers', () => {
        const stats = computePercentiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(stats.count).toBe(10);
        expect(stats.p50).toBe(5);
        expect(stats.max).toBe(10);
        expect(stats.mean).toBe(5.5);

        const probe = new UwuPerfProbe({ enabled: true, peerCount: 30 });
        probe.recordPhase('renderTotal', 4.2);
        probe.recordPhase('renderTotal', 8.4);
        probe.registerOffscreenCanvas('floor', () => ({ width: 2496, height: 1482 }));

        const peers = probe.getSyntheticPeers('casino', 1000);
        expect(peers).toHaveLength(30);
        expect(peers.filter((p) => Boolean(p.speechBubble))).toHaveLength(5);

        const snap = probe.getSnapshot();
        expect(snap.enabled).toBe(true);
        expect(snap.syntheticPeers).toBe(30);
        expect(snap.phases.renderTotal.count).toBe(2);
        expect(snap.canvas.totalRgbaMiB).toBeCloseTo((2496 * 1482 * 4) / (1024 * 1024), 2);

        probe.reset();
        expect(probe.getSnapshot().phases.renderTotal.count).toBe(0);
    });

    it('fails closed on Server-Timing and forces private, no-store on authorized requests (CDN safety)', async () => {
        const secret = 'super-secret-admin-pass-123';
        const validToken = createAdminCookieValue(secret);
        const publicCache = {
            'Cache-Control': 'public, max-age=60, s-maxage=180, stale-while-revalidate=600'
        };

        expect(isServerTimingAuthorized(undefined, secret)).toBe(false);
        expect(isServerTimingAuthorized({ get: () => 'wrong-token' }, secret)).toBe(false);
        const disabled = new ServerTimingCollector(false);
        const pubHeaders = disabled.applyHeaders(publicCache);
        expect(pubHeaders['Server-Timing']).toBeUndefined();
        expect(pubHeaders['Cache-Control']).toBe(publicCache['Cache-Control']);

        expect(isServerTimingAuthorized({ get: () => validToken }, secret)).toBe(true);
        const enabled = new ServerTimingCollector(true);
        await enabled.timeAsync('kw', async () => 42);
        enabled.mark('cache', 0, 'miss');
        const adminHeaders = enabled.applyHeaders(publicCache);
        expect(adminHeaders['Server-Timing']).toContain('kw;dur=');
        expect(adminHeaders['Server-Timing']).toContain('cache;dur=0.00;desc="miss"');
        expect(adminHeaders['Server-Timing']).toContain('total;dur=');
        expect(adminHeaders['Cache-Control']).toBe('private, no-store');
    });
});

describe('Slice 1 strict regression guards (R1, N1, B10, Museum P0)', () => {
    afterEach(() => {
        vi.useRealTimers();
        clearTraitImageCache();
        vi.restoreAllMocks();
    });

    it('[R1 strict] enforces <= 32 MiB traitImageCache byte cap and refuses to cache >512px HD PNG fallbacks', () => {
        clearTraitImageCache();
        // Cache 96 runtime 256x256 WebPs = 24.0 MiB (< 32 MiB)
        for (let i = 0; i < 96; i++) {
            const ok = lruSetTraitImage(`/traits-256/body/t_${i}.webp`, {
                naturalWidth: 256,
                naturalHeight: 256
            } as HTMLImageElement);
            expect(ok).toBe(true);
        }
        expect(traitImageCache.size).toBe(96);
        expect(getTraitCacheRgbaBytes()).toBe(96 * 256 * 256 * 4);
        expect(getTraitCacheRgbaBytes()).toBeLessThanOrEqual(MAX_TRAIT_CACHE_BYTES);

        // Two missing-WebP 404 fallbacks to 2048x2048 PNG (16 MiB each) MUST NOT cache or evict any WebPs!
        const hd1 = lruSetTraitImage('/traits/body/fallback1.png', {
            naturalWidth: 2048,
            naturalHeight: 2048
        } as HTMLImageElement);
        const hd2 = lruSetTraitImage('/traits/body/fallback2.png', {
            naturalWidth: 2048,
            naturalHeight: 2048
        } as HTMLImageElement);
        expect(hd1).toBe(false);
        expect(hd2).toBe(false);
        expect(traitImageCache.size).toBe(96);
        expect(getTraitCacheRgbaBytes()).toBe(24 * 1024 * 1024);
    });

    it('[N1 strict] preserves V2 audio, throttles 60 live edits to <=2 gb_snap2 / 0 gb_snap, and plays real V2 on receiver without step-0 stutter', () => {
        vi.useFakeTimers();
        let nowMs = 10_000;
        const djDeps = makeFakeMusicDeps();
        const djCtrl = new ClubMusicController({
            clubAudio: djDeps.clubAudio,
            groovebox: djDeps.groovebox,
            audioHub: djDeps.audioHub,
            now: () => nowMs
        });
        djCtrl.setIdentity('dj-1', 'dj_alice', false);
        djCtrl.setNetwork(djDeps.network);

        const { storage } = createCountingStorage();
        const lib = new GrooveboxLibrary(() => storage);
        const proj = defaultFactoryProjectV2('berlin_acid');
        proj.bpm = 185;
        proj.knobs.sidechain = 88;
        proj.mix.bass.pan = -80;
        proj.patterns[0].chord[0].on = true;
        proj.patterns.push({ ...proj.patterns[0], id: 'p_c', name: 'C' });

        const studio = new SynthStudioController({
            library: lib,
            initialProject: proj,
            now: () => nowMs,
            getPlayhead: () => djDeps.groovebox.getPlayheadState()
        });
        studio.setSyncCallback((_v1, _snap2, kind) => {
            djCtrl.updateV2Project(studio.getProject(), studio.getPlayingPatternIdx(), kind);
        });

        // Go live in V2 mode (never downgrading to V1 setPattern!)
        const liveRes = djCtrl.goLiveV2(studio.getProject(), 0, false);
        expect(liveRes.ok).toBe(true);
        expect(djDeps.setPatternSpy).not.toHaveBeenCalled();
        expect(djDeps.startV2Spy).toHaveBeenCalledTimes(1);

        // Reset broadcast spy after initial goLiveV2 frame
        djDeps.broadcastClubFx.mockClear();

        // 60 rapid knob edits inside 100ms
        for (let i = 0; i < 60; i++) {
            studio.setKnob('cutoff', 20 + (i % 60));
            nowMs += 1;
        }
        vi.advanceTimersByTime(250);

        const events = djDeps.broadcastClubFx.mock.calls.map((c) => c[0]);
        const snap2Events = events.filter((e) => e.kind === 'gb_snap2');
        const snap1Events = events.filter((e) => e.kind === 'gb_snap');

        // Strict N1 invariants: <=2 throttled gb_snap2, 0 redundant gb_snap, live playhead step=9 preserved!
        expect(snap1Events).toHaveLength(0);
        expect(snap2Events.length).toBeGreaterThanOrEqual(1);
        expect(snap2Events.length).toBeLessThanOrEqual(2);
        expect(JSON.stringify(snap2Events[0].s).length).toBeLessThanOrEqual(345);
        const decodedWire = decodeGrooveboxSnap2(snap2Events[0].s)!;
        expect(decodedWire.step).toBe(9);
        expect(decodedWire.bpm).toBe(185);
        expect(decodedWire.knobs[4]).toBe(88);
        expect(decodedWire.trackPan[4]).toBeLessThan(-60); // 4-bit wire pan quantization (-80 -> -73, vs 0 under V1 overwrite!)
        expect(decodedWire.chord[0].on).toBe(true);

        // DJ's own V2 project stayed intact (patterns.length=3, bpm=185, chord on)
        expect(djDeps.setPatternSpy).not.toHaveBeenCalled();
        expect(djDeps.getLastV2()?.patterns.length).toBe(3);
        expect(djDeps.getLastV2()?.bpm).toBe(185);

        // Identical setTrackMix calls produce 0 redundant emits after the 1st
        djDeps.broadcastClubFx.mockClear();
        studio.setTrackMix('bass', 'vol', 77);
        vi.advanceTimersByTime(250);
        const afterFirst = djDeps.broadcastClubFx.mock.calls.length;
        for (let i = 0; i < 10; i++) {
            studio.setTrackMix('bass', 'vol', 77);
        }
        vi.advanceTimersByTime(250);
        expect(djDeps.broadcastClubFx.mock.calls.length).toBe(afterFirst);

        // Editing a non-playing pattern (bank 1 while bank 0 plays) suppresses outbound live broadcast!
        djDeps.broadcastClubFx.mockClear();
        studio.selectEditPattern(1);
        studio.setDrumStep('bd', 0, { v: 2 });
        vi.advanceTimersByTime(250);
        expect(djDeps.broadcastClubFx).not.toHaveBeenCalled();

        // Remote listener receives gb_snap2 -> plays real V2 audio, and subsequent same-bank edit does NOT stutter playhead!
        const rxDeps = makeFakeMusicDeps();
        const rxCtrl = new ClubMusicController({
            clubAudio: rxDeps.clubAudio,
            groovebox: rxDeps.groovebox,
            audioHub: rxDeps.audioHub,
            now: () => nowMs
        });
        rxCtrl.setIdentity('listener-2', 'bob', false);
        rxCtrl.handleRemoteClubFx(snap2Events[0]);
        expect(rxDeps.startV2Spy).toHaveBeenCalledTimes(1);
        expect(rxDeps.getLastV2()?.bpm).toBe(185);
        expect(rxDeps.getLastV2()?.patterns[0].chord[0].on).toBe(true);
        expect(rxDeps.getLastV2()?.mix.bass.pan).toBeLessThan(-60);
        expect(rxDeps.syncPatternPhaseSpy).toHaveBeenCalledTimes(1);

        // Same-bank update while already playing: updates V2 project WITHOUT calling syncPatternPhase!
        rxDeps.syncPatternPhaseSpy.mockClear();
        rxCtrl.handleRemoteClubFx(snap2Events[0]);
        expect(rxDeps.setV2ProjectSpy).toHaveBeenCalledTimes(1);
        expect(rxDeps.syncPatternPhaseSpy).not.toHaveBeenCalled();

        // Verify snap2ToProjectV2 round-trip preserves V2 fields directly
        const reconstructed = snap2ToProjectV2(decodedWire);
        expect(reconstructed.bpm).toBe(185);
        expect(reconstructed.knobs.sidechain).toBe(88);

        djCtrl.dispose();
        rxCtrl.dispose();
    });

    it('[B10 strict] serializes compact <512 B localStorage profile and survives QuotaExceededError without throwing', () => {
        const bloatedProfile: UserProfile = {
            id: '11111111-1111-4111-8111-111111111111',
            x_user_id: '99999',
            x_username: 'alice',
            x_display_name: 'Alice',
            avatar_url: 'data:image/png;base64,' + 'A'.repeat(45_000),
            avatar_traits: { body: 1, eyes: 2, head: 3, horn: 1 }
        };

        const compact = serializeCompactLocalProfile(bloatedProfile);
        expect(compact.avatar_url.startsWith('/unicorn.png?t=')).toBe(true);
        const serializedBytes = JSON.stringify(compact).length;
        expect(serializedBytes).toBeLessThan(512);

        const quotaStorage = {
            setItem() {
                throw new DOMException('Quota exceeded', 'QuotaExceededError');
            }
        };
        expect(() => persistLocalProfileSafely(bloatedProfile, quotaStorage)).not.toThrow();
        expect(persistLocalProfileSafely(bloatedProfile, quotaStorage)).toBe(false);
    });

    it('[Museum P0 strict] preserves https:// Storage URLs on 3D artworks while stripping inline data: URIs', () => {
        const snap = createEmptyMuseumState();
        snap.artworksById['art_https'] = {
            id: 'art_https',
            title: 'Gold Trophy',
            artType: '3d',
            frameStyle: 'gold',
            imageDataUrl: 'https://zodyqbsxcihojdqidgjd.supabase.co/storage/v1/object/public/museum-art/trophy.webp',
            voxels: [{ x: 0, y: 0, z: 0, color: '#ffd700', material: 'gold' }],
            artistId: 'u_alice',
            artistUsername: 'alice',
            artistDisplayName: 'Alice',
            artistAvatarUrl: '/unicorn.png?t=1.2',
            likes: [],
            submissionStatus: 'exhibited',
            createdAt: '2026-12-25T00:00:00Z',
            updatedAt: '2026-12-25T00:00:00Z'
        };
        snap.artworksById['art_b64'] = {
            ...snap.artworksById['art_https'],
            id: 'art_b64',
            imageDataUrl: 'data:image/webp;base64,UklGRkYAAABXRUJQ'
        };
        snap.spots[1] = snap.artworksById['art_https'];
        snap.spots[2] = snap.artworksById['art_b64'];

        const compacted = compactMuseumSnapshotForNetwork(snap);
        expect(compacted.artworksById['art_https'].imageDataUrl).toBe(
            'https://zodyqbsxcihojdqidgjd.supabase.co/storage/v1/object/public/museum-art/trophy.webp'
        );
        expect(compacted.artworksById['art_b64'].imageDataUrl).toBe('');
    });
});

describe('Slice 2 strict regression guards (N5, N7, N9, R9)', () => {
    const origRTC = (globalThis as any).RTCPeerConnection;

    afterEach(() => {
        (globalThis as any).RTCPeerConnection = origRTC;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('[N7 strict] performs 0 storage.getItem reads across 60 Studio edits while preserving library rev CAS and controller rename', () => {
        const { storage, counts } = createCountingStorage();
        const lib = new GrooveboxLibrary(() => storage);
        for (let i = 0; i < MAX_LIBRARY_TRACKS; i++) {
            const p = defaultFactoryProjectV2();
            p.id = `trk_${String(i).padStart(2, '0')}`;
            p.title = `Track ${i}`;
            lib.saveTrack(p);
        }

        const studio = new SynthStudioController({
            library: lib,
            initialProject: defaultFactoryProjectV2()
        });
        const unsub = studio.subscribe(() => {});
        counts.get = 0;
        for (let i = 0; i < 60; i++) {
            studio.setKnob('cutoff', 20 + (i % 60));
        }
        expect(counts.get).toBe(0);

        // Controller-routed rename refreshes cached list
        const renamed = studio.renameTrackById('trk_00', 'Neon Acid VIP');
        expect(renamed?.title).toBe('Neon Acid VIP');
        expect(studio.getView().tracks.find((t) => t.id === 'trk_00')?.title).toBe('Neon Acid VIP');

        // Underlying GrooveboxLibrary.saveTrack STILL reads live storage and enforces optimistic rev CAS!
        const loaded = lib.loadTrack('trk_00')!;
        expect(renamed!.rev).toBeGreaterThanOrEqual(2);
        const bumped = lib.saveTrack(loaded, renamed!.rev);
        expect(bumped.rev).toBe(renamed!.rev + 1);
        expect(() => lib.saveTrack(loaded, renamed!.rev)).toThrow(LibraryConflictError);

        unsub();
        studio.dispose();
    });

    it('[N5 strict] suppresses boundary oscillation (0 closes) and drops orphaned ICE to enforce <= 6 peers', async () => {
        let createdPcs = 0;
        let closedPcs = 0;
        class MockRTC {
            connectionState = 'connected';
            signalingState = 'stable';
            localDescription: any = null;
            remoteDescription: any = null;
            onicecandidate: any = null;
            onconnectionstatechange: any = null;
            ontrack: any = null;
            constructor() {
                createdPcs++;
            }
            addTrack = vi.fn();
            addTransceiver = vi.fn();
            getTransceivers = vi.fn(() => []);
            getSenders = vi.fn(() => []);
            createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'mock' }));
            setLocalDescription = vi.fn(async (d: any) => {
                this.localDescription = d;
            });
            addIceCandidate = vi.fn(async () => {});
            close = vi.fn(() => {
                closedPcs++;
                this.connectionState = 'closed';
            });
        }
        (globalThis as any).RTCPeerConnection = MockRTC;

        const mgr = new ProximityVoiceManager('a_me');
        for (let tick = 0; tick < 10; tick++) {
            const dist = tick % 2 === 0 ? 13.9 : 14.1;
            mgr.reconcileProximityPeers({ x: 0, y: 0 }, new Map([['p_edge', { x: dist, y: 0 }]]));
        }
        // Dual hysteresis (14/16 tile exit) must keep the peer alive with 0 closes!
        expect(closedPcs).toBe(0);
        expect(mgr.peers.size).toBe(1);
        mgr.destroy();

        const mgr2 = new ProximityVoiceManager('a_me');
        const crowd = new Map<string, { x: number; y: number }>();
        for (let i = 1; i <= 7; i++) {
            crowd.set(`p_${i}`, { x: i, y: 0 });
        }
        mgr2.reconcileProximityPeers({ x: 0, y: 0 }, crowd);
        expect(mgr2.peers.size).toBe(MAX_VOICE_PEERS);
        await mgr2.handleSignalingMessage('p_7', {
            type: 'ice',
            candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 1234 typ host' }
        });
        expect(mgr2.peers.size).toBe(MAX_VOICE_PEERS);
        mgr2.destroy();

        expect(createdPcs).toBeGreaterThanOrEqual(1);
    });

    it('[N9 strict] reaps stopped PO-98 preview graph after 4s idle & teardownIfIdle, cancels reaper on rapid preview, and keeps <= 80 nodes', () => {
        vi.useFakeTimers();

        let liveNodes = 0;
        let peakNodes = 0;
        const trackNode = <T extends Record<string, any>>(node: T): T => {
            liveNodes++;
            if (liveNodes > peakNodes) peakNodes = liveNodes;
            let disconnected = false;
            return Object.assign(node, {
                connect: vi.fn((dest: any) => dest),
                disconnect: vi.fn(() => {
                    if (!disconnected) {
                        disconnected = true;
                        liveNodes = Math.max(0, liveNodes - 1);
                    }
                })
            });
        };
        const mkParam = (v = 0) => ({
            value: v,
            setValueAtTime: vi.fn(function (this: any, val: number) {
                this.value = val;
            }),
            linearRampToValueAtTime: vi.fn(function (this: any, val: number) {
                this.value = val;
            }),
            exponentialRampToValueAtTime: vi.fn(function (this: any, val: number) {
                this.value = val;
            }),
            setTargetAtTime: vi.fn(function (this: any, val: number) {
                this.value = val;
            }),
            cancelScheduledValues: vi.fn()
        });

        const fakeDest = { connect: vi.fn(), disconnect: vi.fn() };
        const fakeCtx: any = {
            state: 'running',
            currentTime: 1.0,
            sampleRate: 44100,
            destination: fakeDest,
            createGain: () => trackNode({ gain: mkParam(1) }),
            createBiquadFilter: () =>
                trackNode({ type: 'lowpass', frequency: mkParam(1000), Q: mkParam(1), gain: mkParam(0) }),
            createDelay: () => trackNode({ delayTime: mkParam(0.25) }),
            createWaveShaper: () => trackNode({ curve: null, oversample: 'none' }),
            createConvolver: () => trackNode({ buffer: null }),
            createStereoPanner: () => trackNode({ pan: mkParam(0) }),
            createOscillator: () =>
                trackNode({
                    type: 'sine',
                    frequency: mkParam(440),
                    detune: mkParam(0),
                    start: vi.fn(),
                    stop: vi.fn(),
                    onended: null
                }),
            createBufferSource: () =>
                trackNode({
                    buffer: null,
                    loop: false,
                    playbackRate: mkParam(1),
                    start: vi.fn(),
                    stop: vi.fn(),
                    onended: null
                }),
            createBuffer: (_ch: number, len: number, sr: number) => ({
                length: len,
                sampleRate: sr,
                getChannelData: () => new Float32Array(len)
            })
        };

        vi.spyOn(audioHub, 'getContext').mockReturnValue(fakeCtx);
        vi.spyOn(audioHub, 'unlock').mockImplementation(() => {});
        vi.spyOn(audioHub, 'musicBus', 'get').mockReturnValue(fakeDest as any);

        const engine = new PocketGrooveboxEngine();
        engine.previewTrack('bd');
        expect((engine as any).graph).not.toBeNull();
        expect(peakNodes).toBeLessThanOrEqual(80);
        const nodesAfterPreview = liveNodes;
        expect(nodesAfterPreview).toBeGreaterThan(20);

        // Close UI -> teardownIfIdle(150), then tap again at 100ms before reap fires -> graph reused + GB_OUT_TRIM restored!
        engine.teardownIfIdle(150);
        vi.advanceTimersByTime(100);
        expect((engine as any).graph).not.toBeNull();
        engine.previewTrack('bass', 2);
        expect((engine as any).graph.gbOutTrim.gain.value).toBeCloseTo(GB_OUT_TRIM, 4);
        expect(peakNodes).toBeLessThanOrEqual(80);

        // Wait full 4s idle reaper + 25ms click-free fade -> graph reaped cleanly!
        vi.advanceTimersByTime(4100);
        expect((engine as any).graph).toBeNull();
        expect(peakNodes).toBeLessThanOrEqual(80);

        // Verify zero-alloc UTF-8 byte slicing preserves multi-byte emoji safely
        expect(sliceUtf8Bytes('hi🔥world', 4)).toBe('hi');
        expect(sliceUtf8Bytes('hi🔥world', 6)).toBe('hi🔥');

        engine.dispose();
    });

    it('[R9 strict] normalizeArtworkItem does NOT synchronously generate 3D voxel preview PNGs on boot', () => {
        const createElSpy =
            typeof document !== 'undefined' ? vi.spyOn(document, 'createElement') : null;
        const item = normalizeArtworkItem({
            id: 'art_legacy_3d',
            artType: '3d',
            title: 'Legacy Cube',
            artistUsername: 'alice',
            imageDataUrl: '',
            voxels: [{ x: 2, y: 2, z: 0, color: '#00ffff', material: 'neon' }]
        });
        expect(item.imageDataUrl).toBe('');
        if (createElSpy) {
            expect(createElSpy).not.toHaveBeenCalledWith('canvas');
        }
    });
});
