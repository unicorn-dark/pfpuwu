import { describe, expect, it, vi, afterEach } from 'vitest';
import { toRuntimeTraitUrl } from '$lib/utils/traits';
import { audioHub, AudioHub } from '$lib/game/audio/audioHub';

function createFakeAudioContext(initialState = 'suspended') {
    const createParam = (v = 0) => ({
        value: v,
        setValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn()
    });
    const filters: Array<{ type: string; frequency: ReturnType<typeof createParam>; Q: ReturnType<typeof createParam>; connect: ReturnType<typeof vi.fn> }> = [];
    const gains: Array<{ gain: ReturnType<typeof createParam>; connect: ReturnType<typeof vi.fn> }> = [];
    const ctx = {
        state: initialState,
        currentTime: 1.5,
        onstatechange: null as null | (() => void),
        resume: vi.fn(async () => {
            ctx.state = 'running';
        }),
        createGain: vi.fn(() => {
            const g = { gain: createParam(1), connect: vi.fn() };
            gains.push(g);
            return g;
        }),
        createDynamicsCompressor: vi.fn(() => ({
            threshold: createParam(-16),
            knee: createParam(12),
            ratio: createParam(6),
            attack: createParam(0.003),
            release: createParam(0.12),
            connect: vi.fn()
        })),
        createBiquadFilter: vi.fn(() => {
            const f = { type: 'lowpass', frequency: createParam(1000), Q: createParam(0.7), connect: vi.fn() };
            filters.push(f);
            return f;
        }),
        createAnalyser: vi.fn(() => ({
            fftSize: 0,
            smoothingTimeConstant: 0,
            frequencyBinCount: 128,
            getByteFrequencyData: vi.fn((arr: Uint8Array) => arr.fill(0)),
            connect: vi.fn()
        })),
        destination: {}
    };
    return { ctx, filters, gains };
}

describe('traits runtime URL mapping & AudioHub', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('maps /traits/**/*.png to /traits-256/**/*.webp and preserves non-trait URLs', () => {
        expect(toRuntimeTraitUrl('/traits/body/classic.png')).toBe('/traits-256/body/classic.webp');
        expect(toRuntimeTraitUrl('/traits/eyes/deal with it.png')).toBe('/traits-256/eyes/deal with it.webp');
        expect(toRuntimeTraitUrl('/unicorn.png')).toBe('/unicorn.png');
        expect(toRuntimeTraitUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    });

    it('keeps independent music and sfx mute states on AudioHub singleton', () => {
        expect(audioHub).toBeInstanceOf(AudioHub);
        const hub = new AudioHub();
        expect(hub.isMusicMuted).toBe(false);
        expect(hub.isSfxMuted).toBe(false);

        hub.setMusicMuted(true);
        expect(hub.isMusicMuted).toBe(true);
        expect(hub.isSfxMuted).toBe(false);

        hub.setSfxMuted(true);
        expect(hub.isSfxMuted).toBe(true);
    });

    it('uses 128 FFT bins, dual-biquad filters without type mutation, split mute/duck gains, and recovers interrupted iOS state', async () => {
        const fake = createFakeAudioContext('interrupted');
        const fakeWindow = {
            AudioContext: function () {
                return fake.ctx;
            },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        };
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn() });

        const hub = new AudioHub();
        const bins = hub.getMusicBins();
        expect(bins.length).toBe(128);

        hub.unlock();
        expect(fake.ctx.resume).toHaveBeenCalledTimes(1);

        // Dual-biquad filter cascade: one lowpass, one highpass; types never mutate
        expect(fake.filters.length).toBe(2);
        expect(fake.filters[0].type).toBe('lowpass');
        expect(fake.filters[1].type).toBe('highpass');

        hub.setDjFilter(-0.8);
        hub.setDjFilter(0.8);
        hub.setDjFilter(0);
        expect(fake.filters[0].type).toBe('lowpass');
        expect(fake.filters[1].type).toBe('highpass');

        // Split musicMuteGain -> musicDuckGain: muting during a duck cannot be overwritten
        hub.pulseMusicDuck(280, 0.2);
        hub.setMusicMuted(true);
        // Find musicMuteGain (gains[2]) and musicDuckGain (gains[3])
        const musicMuteGain = fake.gains[2];
        const musicDuckGain = fake.gains[3];
        expect(musicDuckGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.2, expect.any(Number), 0.01);
        expect(musicDuckGain.gain.setTargetAtTime).toHaveBeenCalledWith(1, expect.any(Number), 0.06);
        expect(musicMuteGain.gain.setTargetAtTime).toHaveBeenCalledWith(0, expect.any(Number), 0.025);
        expect(hub.getBeatEnergy()).toBe(0);

        // Unmuted kick impulse drives beat energy when running
        hub.setMusicMuted(false);
        fake.ctx.state = 'running';
        hub.setKickImpulseProvider(() => 1);
        expect(hub.getBeatEnergy()).toBeCloseTo(0.85, 2);

        // Bar filter hook composes min(djLpf, barLpf) / max(djHpf, barHpf) with ZERO extra filter nodes
        expect(hub.getMusicRoute()).not.toBeNull();
        hub.setBarFilterHook(() => ({ lpfHz: 620, lpfQ: 1.4, hpfHz: 115, hpfQ: 1.1 }));
        expect(fake.filters.length).toBe(2);
        expect(fake.filters[0].frequency.setTargetAtTime).toHaveBeenCalledWith(620, expect.any(Number), 0.025);
        expect(fake.filters[1].frequency.setTargetAtTime).toHaveBeenCalledWith(115, expect.any(Number), 0.025);
        hub.setBarFilterHook(null);
        expect(fake.filters.length).toBe(2);

        // Stream control listener mirrors mute, master volume & 25% PTT ducking
        const onCtrl = vi.fn();
        const unsub = hub.onControlChange(onCtrl);
        hub.setMasterVolume(0.8);
        expect(hub.getEffectiveStreamVolume()).toBeCloseTo(0.8, 2);
        hub.setVoiceDucking(true);
        expect(hub.getEffectiveStreamVolume()).toBeCloseTo(0.2, 2);
        hub.setMusicMuted(true);
        expect(hub.getEffectiveStreamVolume()).toBe(0);
        expect(onCtrl).toHaveBeenCalledTimes(3);
        unsub();
    });
});
