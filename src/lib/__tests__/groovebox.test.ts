import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    GROOVEBOX_MAX_BPM,
    GROOVEBOX_MIN_BPM,
    GROOVEBOX_PRESETS,
    GROOVEBOX_TOTAL_STEPS,
    decodeGrooveboxSnap2,
    decodeGrooveboxSnapshot,
    decodeShareCode,
    encodeGrooveboxSnap2,
    encodeGrooveboxSnapshot,
    encodeShareCode,
    getGrooveboxPreset,
    mutatePattern,
    sanitizeGrooveboxSnap2,
    sanitizeGrooveboxSnapshot,
    sliceUtf8Bytes,
    type GrooveboxPattern
} from '$lib/game/activities/grooveboxModel';
import {
    ClubMusicController,
    DJ_LEASE_TTL_MS,
    GB_BEAT_KEEPALIVE_MS,
    KNOB_THROTTLE_MS,
    STEP_COALESCE_MS,
    SYNC_REPLY_COALESCE_MS,
    type IAudioHubControl,
    type IClubAudio,
    type IClubNetwork,
    type IGrooveboxAudio
} from '$lib/game/audio/clubMusicController';
import type { ClubFxEvent } from '$lib/game/activities/clubNeon';

function createMockController(startNow = 100_000) {
    let now = startNow;
    let deckPlaying = false;
    let gbPlaying = false;
    let djFilter = 0;
    let muted = false;

    const clubAudio: IClubAudio = {
        playTrack: vi.fn(() => {
            deckPlaying = true;
        }),
        stop: vi.fn(() => {
            deckPlaying = false;
        }),
        isPlaying: () => deckPlaying,
        setTempoRatio: vi.fn(),
        setMusicMute: vi.fn((m) => {
            muted = m;
        }),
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
        setPattern: vi.fn(),
        setPunchFx: vi.fn(),
        getBeatPosition: vi.fn(() => 4.25),
        syncPhase: vi.fn(),
        getPlayheadState: vi.fn(() => ({
            step: 0,
            bank: 0 as 0 | 1,
            patternIdx: 0,
            queuedIdx: null,
            songEntryIdx: 0,
            playing: gbPlaying
        }))
    };

    const hub: IAudioHubControl = {
        setDjFilter: vi.fn((n) => {
            djFilter = n;
        }),
        getDjFilter: () => djFilter,
        setMusicMuted: vi.fn((m) => {
            muted = m;
        }),
        get isMusicMuted() {
            return muted;
        }
    };

    const network: IClubNetwork = {
        broadcastDJTrack: vi.fn(),
        broadcastClubFx: vi.fn()
    };

    const ctrl = new ClubMusicController({
        clubAudio,
        groovebox,
        audioHub: hub,
        now: () => now
    });
    ctrl.setNetwork(network);

    return {
        ctrl,
        clubAudio,
        groovebox,
        hub,
        network,
        advanceNow: (ms: number) => {
            now += ms;
            vi.advanceTimersByTime(ms);
        }
    };
}

describe('grooveboxModel pure rules & compact codec', () => {
    it('ships 8 valid 2-bar presets with distinct Bank A and Bank B content', () => {
        expect(GROOVEBOX_PRESETS.length).toBe(8);
        const ids = new Set(GROOVEBOX_PRESETS.map((p) => p.presetId));
        expect(ids.size).toBe(8);

        for (const p of GROOVEBOX_PRESETS) {
            expect(p.bpm).toBeGreaterThanOrEqual(GROOVEBOX_MIN_BPM);
            expect(p.bpm).toBeLessThanOrEqual(GROOVEBOX_MAX_BPM);
            expect(p.drums.bd.length).toBe(GROOVEBOX_TOTAL_STEPS);
            expect(p.drums.sd.length).toBe(GROOVEBOX_TOTAL_STEPS);
            expect(p.drums.hh.length).toBe(GROOVEBOX_TOTAL_STEPS);
            expect(p.drums.cp.length).toBe(GROOVEBOX_TOTAL_STEPS);
            expect(p.bass.length).toBe(GROOVEBOX_TOTAL_STEPS);
            expect(p.lead.length).toBe(GROOVEBOX_TOTAL_STEPS);

            expect(p.drums.bd.some((v) => v > 0)).toBe(true);
            expect(p.bass.some((s) => s.on)).toBe(true);
            expect(p.lead.some((s) => s.on)).toBe(true);

            const snapA = JSON.stringify({
                bd: p.drums.bd.slice(0, 16),
                sd: p.drums.sd.slice(0, 16),
                hh: p.drums.hh.slice(0, 16),
                cp: p.drums.cp.slice(0, 16),
                b: p.bass.slice(0, 16),
                l: p.lead.slice(0, 16)
            });
            const snapB = JSON.stringify({
                bd: p.drums.bd.slice(16),
                sd: p.drums.sd.slice(16),
                hh: p.drums.hh.slice(16),
                cp: p.drums.cp.slice(16),
                b: p.bass.slice(16),
                l: p.lead.slice(16)
            });
            expect(snapA).not.toBe(snapB);
        }
    });

    it('round-trips every drum & melodic state losslessly and stays < 400 bytes worst-case', () => {
        const dense: GrooveboxPattern = {
            presetId: 'longest_preset_id',
            name: 'Dense Stress Test',
            bpm: 165,
            kit: 'phonk808',
            scaleId: 4,
            chainMode: 'AB',
            muteMask: 63,
            knobs: { cutoff: 100, reso: 100, decay: 100, swing: 100 },
            drums: {
                bd: Array.from({ length: 32 }, (_, i) => (i % 3) as 0 | 1 | 2),
                sd: Array.from({ length: 32 }, (_, i) => ((i + 1) % 3) as 0 | 1 | 2),
                hh: Array.from({ length: 32 }, (_, i) => ((i + 2) % 3) as 0 | 1 | 2),
                cp: Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 2 : 1) as 0 | 1 | 2)
            },
            bass: Array.from({ length: 32 }, (_, i) => ({
                on: true,
                degree: i % 15,
                accent: i % 2 === 0,
                slide: i % 3 === 0
            })),
            lead: Array.from({ length: 32 }, (_, i) => ({
                on: i % 5 !== 0,
                degree: (i * 3) % 15,
                accent: i % 4 === 1,
                slide: i % 4 === 2
            }))
        };

        const encoded = encodeGrooveboxSnapshot(dense);
        expect(encoded.d.length).toBe(43);
        expect(encoded.b.length).toBe(32);
        expect(encoded.l.length).toBe(32);

        const decoded = decodeGrooveboxSnapshot(encoded);
        expect(decoded).not.toBeNull();
        expect(decoded!.bpm).toBe(165);
        expect(decoded!.kit).toBe('phonk808');
        expect(decoded!.scaleId).toBe(4);
        expect(decoded!.chainMode).toBe('AB');
        expect(decoded!.muteMask).toBe(63);
        expect(decoded!.knobs).toEqual(dense.knobs);
        expect(decoded!.drums).toEqual(dense.drums);
        expect(decoded!.bass).toEqual(dense.bass);
        expect(
            decoded!.lead.map((s) => (s.on ? s : { on: false, degree: 0, accent: false, slide: false }))
        ).toEqual(
            dense.lead.map((s) => (s.on ? s : { on: false, degree: 0, accent: false, slide: false }))
        );

        const worstWireEvent: ClubFxEvent = {
            kind: 'gb_snap',
            djId: '12345678-1234-1234-1234-1234567890ab',
            djUser: 'super_long_username_20',
            ep: 999999,
            beat: 31.99,
            snap: encoded,
            ts: 1799999999999
        };
        const byteLen = new TextEncoder().encode(JSON.stringify(worstWireEvent)).length;
        expect(byteLen).toBeLessThan(400);
    });

    it('sanitizes out-of-range fields and rejects corrupted/invalid snapshots', () => {
        const base = encodeGrooveboxSnapshot(getGrooveboxPreset('berlin_acid'));
        const clamped = sanitizeGrooveboxSnapshot({
            ...base,
            bpm: 999,
            k: 99,
            sc: -5,
            ch: 42,
            m: 255,
            kn: [-10, 150, 50.6, 0]
        });
        expect(clamped).not.toBeNull();
        expect(clamped!.bpm).toBe(GROOVEBOX_MAX_BPM);
        expect(clamped!.k).toBe(4);
        expect(clamped!.sc).toBe(0);
        expect(clamped!.ch).toBe(2);
        expect(clamped!.m).toBe(63);
        expect(clamped!.kn).toEqual([0, 100, 51, 0]);

        expect(sanitizeGrooveboxSnapshot(null)).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, v: 2 })).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, d: 'short' })).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, b: 'bad!chars'.padEnd(32, 'A') })).toBeNull();
    });

    it('round-trips share codes and rejects malformed strings', () => {
        const pat = getGrooveboxPreset('tokyo_lofi');
        const code = encodeShareCode(pat);
        expect(code.startsWith('PO98:')).toBe(true);
        const restored = decodeShareCode(code);
        expect(restored).not.toBeNull();
        expect(restored!.presetId).toBe(pat.presetId);
        expect(restored!.bpm).toBe(pat.bpm);
        expect(restored!.drums).toEqual(pat.drums);

        expect(decodeShareCode('INVALID')).toBeNull();
        expect(decodeShareCode('PO98:%%%')).toBeNull();
    });

    it('mutates deterministically with seed while preserving BPM, scale, and downbeat kicks', () => {
        const src = getGrooveboxPreset('ibiza_house');
        const m1 = mutatePattern(src, 42);
        const m2 = mutatePattern(src, 42);
        const m3 = mutatePattern(src, 99);

        expect(m1).toEqual(m2);
        expect(m1.drums).not.toEqual(m3.drums);
        expect(m1.bpm).toBe(src.bpm);
        expect(m1.scaleId).toBe(src.scaleId);
        expect(m1.drums.bd[0]).toBeGreaterThan(0);
        expect(m1.drums.bd[16]).toBeGreaterThan(0);
    });
});

describe('ClubMusicController state machine', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('enforces exclusive deck vs groovebox authority and resets djFilter(0) for groovebox', () => {
        vi.useFakeTimers();
        const { ctrl, clubAudio, groovebox, hub } = createMockController();
        ctrl.setIdentity('u1', 'alice', false);

        ctrl.dropDeckTrack(3);
        ctrl.setDeckFilter(-0.7, 1.05);
        expect(clubAudio.isPlaying()).toBe(true);
        expect(groovebox.isPlaying()).toBe(false);
        expect(hub.getDjFilter()).toBeCloseTo(-0.7, 5);

        const res = ctrl.goLive();
        expect(res).toEqual({ ok: true });
        expect(clubAudio.isPlaying()).toBe(false);
        expect(groovebox.isPlaying()).toBe(true);
        expect(hub.getDjFilter()).toBe(0);

        ctrl.dropDeckTrack(5);
        expect(groovebox.isPlaying()).toBe(false);
        expect(clubAudio.isPlaying()).toBe(true);
    });

    it('isolates Local Cue playback from roomState and restores room audio on closeUi', () => {
        vi.useFakeTimers();
        const { ctrl, clubAudio, groovebox } = createMockController();
        ctrl.setIdentity('u1', 'guest1', true);

        // Remote DJ playing track 2
        ctrl.handleRemoteDjTrack(2, 'bob');
        expect(clubAudio.playTrack).toHaveBeenCalledWith(2);

        // Opening dock does NOT interrupt room audio
        ctrl.openSynthDock();
        expect(clubAudio.isPlaying()).toBe(true);
        expect(groovebox.isPlaying()).toBe(false);

        // Starting local cue pauses room deck locally
        ctrl.toggleSynthPlay();
        expect(clubAudio.isPlaying()).toBe(false);
        expect(groovebox.isPlaying()).toBe(true);

        // Remote DJ switches to track 7 while user auditions in Local Cue
        ctrl.handleRemoteDjTrack(7, 'bob');
        expect(ctrl.getView().roomState.trackId).toBe(7);
        expect(groovebox.isPlaying()).toBe(true); // still uninterrupted

        // Closing dock stops local cue and restores room's latest track 7
        ctrl.closeUi();
        expect(groovebox.isPlaying()).toBe(false);
        expect(clubAudio.isPlaying()).toBe(true);
        expect(clubAudio.playTrack).toHaveBeenLastCalledWith(7);
    });

    it('blocks guests from goLive without broadcasting', () => {
        vi.useFakeTimers();
        const { ctrl, network } = createMockController();
        ctrl.setIdentity('', 'anon', true);

        const res = ctrl.goLive();
        expect(res).toEqual({ ok: false, reason: 'auth_required' });
        expect(network.broadcastClubFx).not.toHaveBeenCalled();
    });

    it('resolves soft DJ leases, expires after 45s, releases on peer leave/zone exit, and gates bar advance', () => {
        vi.useFakeTimers();
        const { ctrl, network, advanceNow } = createMockController();
        ctrl.setIdentity('u-a', 'alice', false);

        const remoteSnap = encodeGrooveboxSnapshot(getGrooveboxPreset('berlin_acid'));
        ctrl.handleRemoteClubFx({ kind: 'gb_snap', djId: 'u-b', djUser: 'bob', ep: 2, beat: 0, snap: remoteSnap, ts: 1 });
        expect(ctrl.getView().roomState.djLease?.djId).toBe('u-b');

        // Lower epoch from another peer is ignored while lease is active
        ctrl.handleRemoteClubFx({ kind: 'gb_snap', djId: 'u-c', djUser: 'carl', ep: 1, beat: 0, snap: remoteSnap, ts: 2 });
        expect(ctrl.getView().roomState.djLease?.djId).toBe('u-b');

        // Same epoch tie-break: lexicographically greater djId ('u-c' > 'u-b') wins
        ctrl.handleRemoteClubFx({ kind: 'gb_snap', djId: 'u-c', djUser: 'carl', ep: 2, beat: 0, snap: remoteSnap, ts: 3 });
        expect(ctrl.getView().roomState.djLease?.djId).toBe('u-c');

        // Zone exit from Casino releases lease immediately
        ctrl.handlePeerZoneChanged('u-c', 'casino', 'forest');
        expect(ctrl.getView().roomState.djLease).toBeNull();

        // Peer leave releases lease immediately
        ctrl.handleRemoteClubFx({ kind: 'gb_snap', djId: 'u-d', djUser: 'dan', ep: 3, beat: 0, snap: remoteSnap, ts: 4 });
        expect(ctrl.getView().roomState.djLease?.djId).toBe('u-d');
        ctrl.handlePeerLeft('u-d');
        expect(ctrl.getView().roomState.djLease).toBeNull();

        // Non-holder never auto-advances queue on bar completion
        ctrl.dropDeckTrack(1, false);
        ctrl.enqueueDeckTrack(4);
        expect(ctrl.handleBarCompleted()).toBe(false);

        // Lease holder DOES auto-advance queue on bar completion
        ctrl.dropDeckTrack(1, true);
        expect(ctrl.amILeaseHolder()).toBe(true);
        expect(ctrl.handleBarCompleted()).toBe(true);
        expect(network.broadcastDJTrack).toHaveBeenLastCalledWith(
            4,
            'alice',
            expect.objectContaining({ djId: 'u-a' })
        );

        // Lease expires after 45s idle
        advanceNow(DJ_LEASE_TTL_MS + 10);
        expect(ctrl.amILeaseHolder()).toBe(false);
    });

    it('throttles knob edits (180ms), coalesces step edits (100ms), and coalesces 15 sync requests into 1 reply', () => {
        vi.useFakeTimers();
        const { ctrl, network, advanceNow } = createMockController();
        ctrl.setIdentity('u1', 'alice', false);
        ctrl.goLive();
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();

        // 5 rapid step edits -> 1 broadcast after 100ms
        const pat = ctrl.getView().localCuePattern;
        for (let i = 0; i < 5; i++) {
            ctrl.updatePattern({ ...pat, bpm: 120 + i }, 'step');
        }
        expect(network.broadcastClubFx).not.toHaveBeenCalled();
        advanceNow(STEP_COALESCE_MS + 5);
        expect(network.broadcastClubFx).toHaveBeenCalledTimes(1);

        // 5 rapid knob drags -> leading + single trailing broadcast at 180ms
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();
        for (let i = 0; i < 5; i++) {
            ctrl.updatePattern({ ...pat, knobs: { ...pat.knobs, cutoff: 10 + i * 10 } }, 'knob');
        }
        expect(network.broadcastClubFx).toHaveBeenCalledTimes(1);
        advanceNow(KNOB_THROTTLE_MS + 5);
        expect(network.broadcastClubFx).toHaveBeenCalledTimes(2);

        // 15 burst gb_sync_req -> 1 single coalesced reply after 250ms
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();
        for (let i = 0; i < 15; i++) {
            ctrl.handleRemoteClubFx({ kind: 'gb_sync_req', requesterId: `joiner-${i}`, ts: i });
        }
        expect(network.broadcastClubFx).not.toHaveBeenCalled();
        advanceNow(SYNC_REPLY_COALESCE_MS + 5);
        expect(network.broadcastClubFx).toHaveBeenCalledTimes(1);
    });

    it('stops groovebox, resets filter, releases lease, and closes UI when leaving Casino', () => {
        vi.useFakeTimers();
        const { ctrl, groovebox, hub, network } = createMockController();
        ctrl.setIdentity('u1', 'alice', false);
        ctrl.openSynthDock();
        ctrl.goLive();
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();

        ctrl.setZone('forest');
        expect(groovebox.isPlaying()).toBe(false);
        expect(hub.getDjFilter()).toBe(0);
        expect(ctrl.getView().uiMode).toBe('closed');
        expect(ctrl.amILeaseHolder()).toBe(false);
        expect(network.broadcastClubFx).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'dj_lease_release', djId: 'u1' })
        );
    });

    it('encodes gb_snap2 <= 345B worst-case with UTF-8 emoji name and rejects coerced v1 fields', () => {
        const base = encodeGrooveboxSnapshot(getGrooveboxPreset('berlin_acid'));
        expect(sanitizeGrooveboxSnapshot({ ...base, bpm: null })).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, m: '' })).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, k: false })).toBeNull();
        expect(sanitizeGrooveboxSnapshot({ ...base, kn: [[], 10, 20, 30] })).toBeNull();

        const emojiName = '🔥🎶🎛️🪩🎉💥✨🚀';
        expect(new TextEncoder().encode(sliceUtf8Bytes(emojiName, 24)).length).toBeLessThanOrEqual(24);

        const snap2 = encodeGrooveboxSnap2({
            bankIndex: 7,
            name: emojiName,
            bpm: 200,
            kit: 'phonk808',
            scaleId: 4,
            muteMask: 127,
            bar: 999999,
            step: 15,
            octaveOffset: 1,
            knobs: [100, 100, 100, 100, 100, 100, 100, 100],
            drums: {
                bd: Array.from({ length: 16 }, () => 2 as 0 | 1 | 2),
                sd: Array.from({ length: 16 }, () => 1 as 0 | 1 | 2),
                hh: Array.from({ length: 16 }, () => 2 as 0 | 1 | 2),
                cp: Array.from({ length: 16 }, () => 1 as 0 | 1 | 2)
            },
            bass: Array.from({ length: 16 }, (_, i) => ({ on: true, degree: i % 15, accent: true, slide: true })),
            lead: Array.from({ length: 16 }, (_, i) => ({ on: true, degree: i % 15, accent: false, slide: true })),
            chord: Array.from({ length: 16 }, (_, i) => ({ on: true, degree: i % 15, accent: true, slide: false })),
            trackVol: [100, 100, 100, 100, 100, 100, 100],
            trackPan: [-100, 100, -50, 50, 0, 100, -100],
            dubSend: [100, 100, 100, 100, 100, 100, 100],
            revSend: [100, 100, 100, 100, 100, 100, 100]
        });

        const ev: ClubFxEvent = {
            kind: 'gb_snap2',
            djId: '12345678-1234-1234-1234-1234567890ab',
            djUser: 'super_long_username_20',
            ep: 999999,
            ts: 1799999999999,
            s: snap2
        };
        const byteLen = new TextEncoder().encode(JSON.stringify(ev)).length;
        expect(byteLen).toBeLessThanOrEqual(345);

        const decoded = decodeGrooveboxSnap2(snap2);
        expect(decoded).not.toBeNull();
        expect(decoded!.bankIndex).toBe(7);
        expect(decoded!.bpm).toBe(200);
        expect(decoded!.bar).toBe(999999);
        expect(decoded!.step).toBe(15);
        expect(decoded!.octaveOffset).toBe(1);
        expect(sanitizeGrooveboxSnap2({ ...snap2, v: 1 })).toBeNull();
    });

    it('keeps live groovebox lease alive via 15s gb_beat and fixes play/pause, mute, and dirty cue bugs', () => {
        vi.useFakeTimers();
        const { ctrl, groovebox, hub, network, advanceNow } = createMockController();
        ctrl.setIdentity('u1', 'alice', false);

        // Local Cue dirty guard stops openSynthDock() from wiping edits
        const edited = { ...ctrl.getView().localCuePattern, bpm: 141 };
        ctrl.updatePattern(edited, 'instant');
        const remoteSnap = encodeGrooveboxSnapshot(getGrooveboxPreset('dub_minimal'));
        ctrl.handleRemoteClubFx({ kind: 'gb_snap', djId: 'u-b', djUser: 'bob', ep: 1, beat: 0, snap: remoteSnap, ts: 1 });
        ctrl.openSynthDock();
        expect(ctrl.getView().localCuePattern.bpm).toBe(141);

        // Explicit synth Play unmutes muted hub
        hub.setMusicMuted(true);
        ctrl.toggleSynthPlay();
        expect(hub.isMusicMuted).toBe(false);
        expect(ctrl.getView().isGrooveboxPlaying).toBe(true);

        // Pause Local Cue; ensureWorldMusicStarted must NOT restart it
        ctrl.toggleSynthPlay();
        expect(ctrl.getView().isGrooveboxPlaying).toBe(false);
        ctrl.ensureWorldMusicStarted();
        expect(ctrl.getView().isGrooveboxPlaying).toBe(false);

        // Go Live -> 15s gb_beat keeps lease alive past 45s while playing
        ctrl.goLive();
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();
        for (let i = 0; i < 4; i++) {
            advanceNow(GB_BEAT_KEEPALIVE_MS);
        }
        expect(ctrl.amILeaseHolder()).toBe(true);
        expect(network.broadcastClubFx).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'gb_beat', djId: 'u1' })
        );

        // Live Pause sends gb_stop, keeps cueMode='live' and lease, and stops gb_beat so 45s expires cleanly
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();
        ctrl.toggleSynthPlay();
        expect(groovebox.isPlaying()).toBe(false);
        expect(ctrl.getView().cueMode).toBe('live');
        expect(network.broadcastClubFx).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'gb_stop', djId: 'u1' })
        );
        advanceNow(DJ_LEASE_TTL_MS + 10);
        expect(ctrl.amILeaseHolder()).toBe(false);
        expect(ctrl.getView().cueMode).toBe('local');
    });

    it('toggleWorldMusic silences live groovebox via gb_stop and notifies subscribers', () => {
        vi.useFakeTimers();
        const { ctrl, hub, network } = createMockController();
        ctrl.setIdentity('u1', 'alice', false);
        ctrl.goLive();
        (network.broadcastClubFx as ReturnType<typeof vi.fn>).mockClear();

        ctrl.toggleWorldMusic();
        expect(hub.isMusicMuted).toBe(true);
        expect(ctrl.getView().isGrooveboxPlaying).toBe(false);
        expect(network.broadcastClubFx).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'gb_stop', djId: 'u1' })
        );

        ctrl.toggleWorldMusic();
        expect(hub.isMusicMuted).toBe(false);
        expect(ctrl.getView().isGrooveboxPlaying).toBe(true);
    });
});
