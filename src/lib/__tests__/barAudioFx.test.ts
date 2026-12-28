import { describe, expect, it, vi, afterEach } from 'vitest';
import { AudioHub } from '$lib/game/audio/audioHub';
import {
    BAR_CORE_NODES,
    BarAudioFxController,
    MAX_BAR_FEEDBACK,
    computeSafeDelayBase
} from '$lib/game/audio/barAudioFx';
import { BarStateManager } from '$lib/game/activities/barState';
import { ClubAudioEngine } from '$lib/game/audio/clubAudioEngine';

function createFakeAudioContext(sampleRate = 48000) {
    const createParam = (v = 0) => ({
        value: v,
        setValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn()
    });
    const nodes: any[] = [];
    const track = <T extends Record<string, any>>(n: T): T => {
        nodes.push(n);
        return n;
    };
    const ctx: any = {
        state: 'running',
        sampleRate,
        currentTime: 2.0,
        resume: vi.fn(async () => {}),
        createGain: vi.fn(() => track({ gain: createParam(1), connect: vi.fn(), disconnect: vi.fn() })),
        createBiquadFilter: vi.fn(() =>
            track({ type: 'lowpass', frequency: createParam(1000), Q: createParam(0.7), connect: vi.fn(), disconnect: vi.fn() })
        ),
        createDelay: vi.fn(() => track({ delayTime: createParam(0.02), connect: vi.fn(), disconnect: vi.fn() })),
        createStereoPanner: vi.fn(() => track({ pan: createParam(0), connect: vi.fn(), disconnect: vi.fn() })),
        createDynamicsCompressor: vi.fn(() =>
            track({
                threshold: createParam(-16),
                knee: createParam(12),
                ratio: createParam(6),
                attack: createParam(0.003),
                release: createParam(0.12),
                connect: vi.fn(),
                disconnect: vi.fn()
            })
        ),
        createAnalyser: vi.fn(() =>
            track({
                fftSize: 0,
                smoothingTimeConstant: 0,
                frequencyBinCount: 128,
                getByteFrequencyData: vi.fn((a: Uint8Array) => a.fill(0)),
                connect: vi.fn(),
                disconnect: vi.fn()
            })
        ),
        createOscillator: vi.fn(() => {
            const o: any = track({
                type: 'sine',
                frequency: createParam(440),
                detune: createParam(0),
                connect: vi.fn(),
                disconnect: vi.fn(),
                start: vi.fn(),
                stop: vi.fn(),
                onended: null
            });
            return o;
        }),
        createBuffer: vi.fn((ch: number, len: number) => ({
            duration: len / sampleRate,
            getChannelData: () => new Float32Array(len)
        })),
        createBufferSource: vi.fn(() =>
            track({ buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null })
        ),
        destination: {}
    };
    return { ctx, nodes };
}

describe('BarAudioFxController & ClubAudioEngine FX rate', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('enforces BIBO feedback <= 0.45 and Bluetooth HFP 16kHz delay floor', () => {
        expect(MAX_BAR_FEEDBACK).toBeLessThanOrEqual(0.45);
        // 16 kHz HFP: 128 / 16000 + 0.002 = 0.010s minimum delay
        const base16 = computeSafeDelayBase(16000, 0.004, 0.0022);
        expect(base16 - 0.0022).toBeGreaterThanOrEqual(0.01 - 1e-6);

        const base48 = computeSafeDelayBase(48000, 0.002, 0.002);
        expect(base48 - 0.002).toBeGreaterThanOrEqual(0.006 - 1e-6);
    });

    it('splices 9-node unity core, keeps live nodes within <= 80 PO-98 budget, disables ear-hum in Soft FX, and tears down to 0', () => {
        vi.useFakeTimers();
        const fake = createFakeAudioContext(48000);
        vi.stubGlobal('window', {
            AudioContext: function () { return fake.ctx; },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        });
        vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });

        const hub = new AudioHub();
        const club = new ClubAudioEngine();
        const fx = new BarAudioFxController(hub, club);
        const reportedBudgets: number[] = [];
        fx.onNodeCountChange = (n) => reportedBudgets.push(n);

        // Sober = 0 bar nodes
        expect(fx.getLiveNodeCount()).toBe(0);

        // Consume LSD + Nitrous combo while PO-98 plays in Casino -> 0 micro-bed nodes!
        const mgr = new BarStateManager({ rng: () => 0.99, initialSoftFx: false });
        mgr.consume('lsd', 1000);
        const comboSnap = mgr.consume('nitrous', 2500).snapshot;
        fx.sync(comboSnap, 'casino', 128, true);

        const comboNodes = fx.getLiveNodeCount();
        expect(comboNodes).toBeGreaterThanOrEqual(BAR_CORE_NODES);
        expect(comboNodes).toBeLessThanOrEqual(15);
        // With PO-98: 10 hub + 43 synth + max(10, min(23, 27 - comboNodes)) + comboNodes <= 80
        const effDrumCap = Math.max(10, Math.min(23, 27 - comboNodes));
        expect(10 + 43 + effDrumCap + comboNodes).toBeLessThanOrEqual(80);
        expect(reportedBudgets[reportedBudgets.length - 1]).toBe(comboNodes);

        // Puke SFX adds <= 4 simultaneous transient nodes and releases them on ended
        fx.playPukeSfx();
        expect(fx.getLiveNodeCount()).toBeLessThanOrEqual(comboNodes + 4);
        const pukeSrc = fake.ctx.createBufferSource.mock.results[fake.ctx.createBufferSource.mock.results.length - 1]?.value;
        pukeSrc?.onended?.();
        expect(fx.getLiveNodeCount()).toBe(comboNodes);

        // Blackout evicts substance LFOs; Soft FX skips ear-hum completely
        const mSoft = new BarStateManager({ rng: () => 0.05, initialSoftFx: true });
        mSoft.consume('alcohol', 1000);
        const boSoft = mSoft.consume('alcohol', 1000).snapshot;
        fx.sync(boSoft, 'casino', 128, true);
        expect(fx.getLiveNodeCount()).toBe(BAR_CORE_NODES);

        // Full FX blackout adds 2-node warm ear-hum (still <= 11 nodes!)
        mSoft.setSoftFx(false);
        fx.sync(mSoft.getSnapshot(1100), 'casino', 128, true);
        expect(fx.getLiveNodeCount()).toBe(BAR_CORE_NODES + 2);

        // Sobering up unmounts cleanly back to 0 bar nodes after 180ms dry fade
        fx.sync(null, 'casino', 128, false);
        vi.advanceTimersByTime(220);
        expect(fx.getLiveNodeCount()).toBe(0);

        fx.dispose();
    });

    it('supports ClubAudioEngine local FX rate down to 42 BPM floor', () => {
        const club = new ClubAudioEngine();
        club.setLocalFxRate(0.78, 0.82);
        expect(club.getLocalFxRate()).toEqual({ tempoMult: 0.78, pitchMult: 0.82 });
        club.setLocalFxRate(0.1, 2.0);
        expect(club.getLocalFxRate()).toEqual({ tempoMult: 0.65, pitchMult: 1.35 });
        club.setLocalFxRate(0.65, 1);
        expect(club.getEffectiveBpm()).toBeGreaterThanOrEqual(42);
    });

    it('uses <= 6-node atonal foley (no BarDspCore) on external streams, >= 2.0s noise buffer, and tears down synchronously for PO-98', () => {
        vi.useFakeTimers();
        const fake = createFakeAudioContext(48000);
        vi.stubGlobal('window', {
            AudioContext: function () { return fake.ctx; },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        });
        vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });

        const hub = new AudioHub();
        const club = new ClubAudioEngine();
        const fx = new BarAudioFxController(hub, club);
        const mgr = new BarStateManager({ rng: () => 0.99, initialSoftFx: false });
        mgr.consume('nitrous', 1000);
        const snap = mgr.consume('lsd', 1500).snapshot;

        // External stream active & PO-98 idle -> bypasses 9-node BarDspCore, mounts <= 6-node foley only
        fx.sync(snap, 'casino', 128, false, true);
        const streamNodes = fx.getLiveNodeCount();
        expect(streamNodes).toBeGreaterThan(0);
        expect(streamNodes).toBeLessThanOrEqual(6);

        const noiseBuf = (fx as any).foleyNoiseBuffer as { duration: number } | null;
        expect(noiseBuf).not.toBeNull();
        expect(noiseBuf!.duration).toBeGreaterThanOrEqual(2.0);

        // Switching back to PO-98 synchronously tears down foley before mounting BarDspCore (<= 80 budget!)
        fx.sync(snap, 'casino', 128, true, false);
        const po98BarNodes = fx.getLiveNodeCount();
        expect(po98BarNodes).toBeGreaterThanOrEqual(BAR_CORE_NODES);
        expect(po98BarNodes).toBeLessThanOrEqual(15);
        expect(10 + 43 + Math.max(10, Math.min(23, 27 - po98BarNodes)) + po98BarNodes).toBeLessThanOrEqual(80);
        expect((fx as any).foleyNodes?.length ?? 0).toBe(0);

        fx.dispose();
    });
});
