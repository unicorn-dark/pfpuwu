// src/lib/game/audio/pocketGroovebox.ts
/**
 * High-craft Web Audio PO-98 / Volca Neon Groovebox engine.
 * - Shares `audioHub.getContext()`, routed through `audioHub.musicBus` (`gbOutTrim = 0.72`).
 * - Pre-baked micro-buffers (<4ms, ~50 KB RAM): 6-osc TR-808 metallic cymbal, presence noise,
 *   woody kick click, and asymmetric warm tanh soft-clip curve.
 * - Persistent sub-bus (<= 47 nodes peak): mono 303 acid voice with true portamento slide,
 *   2-op FM/chip lead, tempo-synced 3/16 dub feedback delay, click-free dual-biquad Punch-In FX.
 * - 8-voice capped one-shot drum pool with 4ms CH->OH choke and `onended` `.disconnect()`.
 * - 25ms lookahead (100ms window) using inline Blob Worker with `setInterval` fallback.
 * - 16-slot circular `(step, bank, audioTime)` ring buffer for speaker-synced playhead LEDs.
 */

import {
    GROOVEBOX_STEPS_PER_BANK,
    GROOVEBOX_TOTAL_STEPS,
    clonePattern,
    getGrooveboxPreset,
    isTrackMuted,
    scaleDegreeToFreq,
    type DrumStepVal,
    type GrooveboxPattern,
    type GrooveboxPunchFxId,
    type GrooveboxTrackId,
    type MelodicStep
} from '$lib/game/activities/grooveboxModel';
import { audioHub } from './audioHub';

const SCHEDULER_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;
const MAX_DRUM_VOICES = 8;
const PLAYHEAD_RING_SIZE = 16;
const GB_OUT_TRIM = 0.72;

interface PlayheadEntry {
    step: number; // 0..15 within bank
    bank: 0 | 1;
    audioTime: number;
}

export interface PlayheadState {
    step: number; // 0..15 within active bank
    bank: 0 | 1;
    playing: boolean;
}

interface SubBusNodes {
    gbBusIn: GainNode;
    gbFxLpf: BiquadFilterNode;
    gbFxHpf: BiquadFilterNode;
    gbOutTrim: GainNode;

    dubSend: GainNode;
    dubDelay: DelayNode;
    dubHpf: BiquadFilterNode;
    dubLpf: BiquadFilterNode;
    dubFeedback: GainNode;
    dubReturn: GainNode;

    // Persistent mono 303 acid voice
    bassOsc: OscillatorNode;
    bassSubOsc: OscillatorNode;
    bassSubGain: GainNode;
    bassVcf: BiquadFilterNode;
    bassDrive: WaveShaperNode;
    bassVca: GainNode;

    // Persistent 2-op FM / chip lead voice
    leadModOsc: OscillatorNode;
    leadModGain: GainNode;
    leadCarOsc: OscillatorNode;
    leadVcf: BiquadFilterNode;
    leadVca: GainNode;
}

export class PocketGrooveboxEngine {
    private ctx: AudioContext | null = null;
    private bus: SubBusNodes | null = null;

    // Pre-baked micro-buffers cached per AudioContext
    private metalCymbalBuf: AudioBuffer | null = null;
    private noiseBuf: AudioBuffer | null = null;
    private kickClickBuf: AudioBuffer | null = null;
    private softClipCurve: Float32Array<ArrayBuffer> | null = null;

    private pattern: GrooveboxPattern = getGrooveboxPreset('berlin_acid');
    private playing = false;
    private activePunchFx: GrooveboxPunchFxId | null = null;

    // Scheduler state
    private worker: Worker | null = null;
    private workerUrl: string | null = null;
    private intervalTimer: ReturnType<typeof setInterval> | null = null;
    private nextStepTime = 0;
    private stepCursor = 0; // 0..31 global step index
    private lastLatchedStep = 0;
    private bassPrevFreq = 0;
    private leadPrevFreq = 0;
    private activeDrumVoices = 0;
    private activeOhGain: GainNode | null = null;
    private lastKickAudioTime = -10;

    // 16-slot speaker-synced playhead ring buffer
    private ring: PlayheadEntry[] = Array.from({ length: PLAYHEAD_RING_SIZE }, () => ({
        step: 0,
        bank: 0 as 0 | 1,
        audioTime: -1
    }));
    private ringWriteIdx = 0;

    private ensureContext(): AudioContext | null {
        const shared = audioHub.getContext();
        if (!shared) return null;
        if (this.ctx !== shared) {
            this.teardownBus();
            this.ctx = shared;
            this.metalCymbalBuf = null;
            this.noiseBuf = null;
            this.kickClickBuf = null;
        }
        this.ensureBuffers(shared);
        return shared;
    }

    private ensureBuffers(ctx: AudioContext): void {
        if (!this.softClipCurve) {
            const n = 1024;
            const buf = new ArrayBuffer(n * 4);
            const curve = new Float32Array(buf);
            for (let i = 0; i < n; i++) {
                const x = (i / (n - 1)) * 2 - 1;
                // Slight asymmetric warm tanh saturation
                const bias = x >= 0 ? 1.5 : 1.25;
                curve[i] = Math.tanh(x * bias) / Math.tanh(1.5);
            }
            this.softClipCurve = curve;
        }

        if (typeof ctx.createBuffer !== 'function') return;
        const sr = ctx.sampleRate || 44100;

        // 1. TR-808 6-oscillator inharmonic metallic cymbal buffer (0.42s)
        if (!this.metalCymbalBuf) {
            const freqs = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
            const len = Math.max(1, Math.floor(sr * 0.42));
            const buf = ctx.createBuffer(1, len, sr);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < len; i++) {
                const t = i / sr;
                let s = 0;
                for (let f = 0; f < freqs.length; f++) {
                    s += Math.sin(2 * Math.PI * freqs[f] * t) >= 0 ? 1 : -1;
                }
                ch[i] = (s / freqs.length) * 0.72;
            }
            this.metalCymbalBuf = buf;
        }

        // 2. Presence-tilted white noise buffer (0.6s)
        if (!this.noiseBuf) {
            const len = Math.max(1, Math.floor(sr * 0.6));
            const buf = ctx.createBuffer(1, len, sr);
            const ch = buf.getChannelData(0);
            let prev = 0;
            for (let i = 0; i < len; i++) {
                const white = Math.random() * 2 - 1;
                // Gentle high-frequency presence tilt
                ch[i] = Math.max(-1, Math.min(1, white * 0.78 - prev * 0.22));
                prev = white;
            }
            this.noiseBuf = buf;
        }

        // 3. Woody kick beater click buffer (18ms)
        if (!this.kickClickBuf) {
            const len = Math.max(1, Math.floor(sr * 0.018));
            const buf = ctx.createBuffer(1, len, sr);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < len; i++) {
                const t = i / len;
                const env = Math.pow(1 - t, 3.2);
                const sig = Math.sin(2 * Math.PI * (1650 - 1100 * t) * (i / sr)) * 0.6 + (Math.random() * 2 - 1) * 0.4;
                ch[i] = sig * env;
            }
            this.kickClickBuf = buf;
        }
    }

    private ensureBus(ctx: AudioContext): SubBusNodes | null {
        if (this.bus) return this.bus;
        const out = audioHub.musicBus || ctx.destination;
        if (!out) return null;

        const gbBusIn = ctx.createGain();
        gbBusIn.gain.value = 1;

        const gbFxLpf = ctx.createBiquadFilter();
        gbFxLpf.type = 'lowpass';
        gbFxLpf.frequency.value = 20000;
        gbFxLpf.Q.value = 0.707;

        const gbFxHpf = ctx.createBiquadFilter();
        gbFxHpf.type = 'highpass';
        gbFxHpf.frequency.value = 20;
        gbFxHpf.Q.value = 0.707;

        const gbOutTrim = ctx.createGain();
        gbOutTrim.gain.value = GB_OUT_TRIM;

        gbBusIn.connect(gbFxLpf);
        gbFxLpf.connect(gbFxHpf);
        gbFxHpf.connect(gbOutTrim);
        gbOutTrim.connect(out);

        // Tempo-synced 3/16 Dub Feedback Delay parallel bus
        const dubSend = ctx.createGain();
        dubSend.gain.value = 0.16;

        const dubDelay = ctx.createDelay(2.0);
        dubDelay.delayTime.value = Math.min(1.8, (60 / this.pattern.bpm) * 0.75);

        const dubHpf = ctx.createBiquadFilter();
        dubHpf.type = 'highpass';
        dubHpf.frequency.value = 280;
        dubHpf.Q.value = 0.7;

        const dubLpf = ctx.createBiquadFilter();
        dubLpf.type = 'lowpass';
        dubLpf.frequency.value = 2400;
        dubLpf.Q.value = 0.8;

        const dubFeedback = ctx.createGain();
        dubFeedback.gain.value = 0.32;

        const dubReturn = ctx.createGain();
        dubReturn.gain.value = 0.55;

        dubSend.connect(dubDelay);
        dubDelay.connect(dubHpf);
        dubHpf.connect(dubLpf);
        dubLpf.connect(dubFeedback);
        dubFeedback.connect(dubDelay);
        dubLpf.connect(dubReturn);
        dubReturn.connect(gbOutTrim);

        // Persistent Mono 303 Acid Voice
        const bassOsc = ctx.createOscillator();
        bassOsc.type = 'sawtooth';
        bassOsc.frequency.value = 110;

        const bassSubOsc = ctx.createOscillator();
        bassSubOsc.type = 'triangle';
        bassSubOsc.frequency.value = 55;

        const bassSubGain = ctx.createGain();
        bassSubGain.gain.value = 0.32;

        const bassVcf = ctx.createBiquadFilter();
        bassVcf.type = 'lowpass';
        bassVcf.frequency.value = 520;
        bassVcf.Q.value = 6.5;

        const bassDrive = ctx.createWaveShaper();
        if (this.softClipCurve) {
            bassDrive.curve = this.softClipCurve;
        }
        bassDrive.oversample = 'none';

        const bassVca = ctx.createGain();
        bassVca.gain.value = 0.0001;

        bassOsc.connect(bassVcf);
        bassSubOsc.connect(bassSubGain);
        bassSubGain.connect(bassVcf);
        bassVcf.connect(bassDrive);
        bassDrive.connect(bassVca);
        bassVca.connect(gbBusIn);

        bassOsc.start();
        bassSubOsc.start();

        // Persistent 2-Op FM / Chip Lead Voice
        const leadModOsc = ctx.createOscillator();
        leadModOsc.type = 'sine';
        leadModOsc.frequency.value = 440;

        const leadModGain = ctx.createGain();
        leadModGain.gain.value = 90;

        const leadCarOsc = ctx.createOscillator();
        leadCarOsc.type = 'triangle';
        leadCarOsc.frequency.value = 220;

        const leadVcf = ctx.createBiquadFilter();
        leadVcf.type = 'lowpass';
        leadVcf.frequency.value = 3200;
        leadVcf.Q.value = 1.4;

        const leadVca = ctx.createGain();
        leadVca.gain.value = 0.0001;

        leadModOsc.connect(leadModGain);
        leadModGain.connect(leadCarOsc.frequency);
        leadCarOsc.connect(leadVcf);
        leadVcf.connect(leadVca);
        leadVca.connect(gbBusIn);
        leadVca.connect(dubSend);

        leadModOsc.start();
        leadCarOsc.start();

        this.bus = {
            gbBusIn,
            gbFxLpf,
            gbFxHpf,
            gbOutTrim,
            dubSend,
            dubDelay,
            dubHpf,
            dubLpf,
            dubFeedback,
            dubReturn,
            bassOsc,
            bassSubOsc,
            bassSubGain,
            bassVcf,
            bassDrive,
            bassVca,
            leadModOsc,
            leadModGain,
            leadCarOsc,
            leadVcf,
            leadVca
        };

        this.applyKitWaveforms();
        if (this.activePunchFx) {
            this.applyPunchFxNodes(this.activePunchFx);
        }
        return this.bus;
    }

    private teardownBus(): void {
        const b = this.bus;
        if (!b) return;
        this.bus = null;
        this.activeOhGain = null;
        this.bassPrevFreq = 0;
        this.leadPrevFreq = 0;

        const oscs = [b.bassOsc, b.bassSubOsc, b.leadModOsc, b.leadCarOsc];
        for (const osc of oscs) {
            try {
                osc.stop();
                osc.disconnect();
            } catch {}
        }
        const nodes: AudioNode[] = [
            b.gbBusIn,
            b.gbFxLpf,
            b.gbFxHpf,
            b.gbOutTrim,
            b.dubSend,
            b.dubDelay,
            b.dubHpf,
            b.dubLpf,
            b.dubFeedback,
            b.dubReturn,
            b.bassSubGain,
            b.bassVcf,
            b.bassDrive,
            b.bassVca,
            b.leadModGain,
            b.leadVcf,
            b.leadVca
        ];
        for (const n of nodes) {
            try {
                n.disconnect();
            } catch {}
        }
    }

    private applyKitWaveforms(): void {
        if (!this.bus || !this.ctx) return;
        const kit = this.pattern.kit;
        if (kit === 'acid303') {
            this.bus.bassOsc.type = 'sawtooth';
            this.bus.bassSubOsc.type = 'triangle';
            this.bus.leadCarOsc.type = 'sawtooth';
            this.bus.leadModOsc.type = 'sine';
        } else if (kit === 'chip8bit') {
            this.bus.bassOsc.type = 'square';
            this.bus.bassSubOsc.type = 'square';
            this.bus.leadCarOsc.type = 'square';
            this.bus.leadModOsc.type = 'square';
        } else if (kit === 'phonk808') {
            this.bus.bassOsc.type = 'sawtooth';
            this.bus.bassSubOsc.type = 'sine';
            this.bus.leadCarOsc.type = 'triangle';
            this.bus.leadModOsc.type = 'sine';
        } else if (kit === 'lofi') {
            this.bus.bassOsc.type = 'triangle';
            this.bus.bassSubOsc.type = 'sine';
            this.bus.leadCarOsc.type = 'sine';
            this.bus.leadModOsc.type = 'triangle';
        } else {
            this.bus.bassOsc.type = 'sawtooth';
            this.bus.bassSubOsc.type = 'triangle';
            this.bus.leadCarOsc.type = 'triangle';
            this.bus.leadModOsc.type = 'sine';
        }

        const now = this.ctx.currentTime;
        const delaySec = Math.max(0.08, Math.min(1.8, (60 / this.pattern.bpm) * 0.75));
        this.bus.dubDelay.delayTime.setTargetAtTime(delaySec, now, 0.04);
    }

    public setPattern(pat: GrooveboxPattern): void {
        this.pattern = clonePattern(pat);
        this.applyKitWaveforms();
    }

    public getPattern(): GrooveboxPattern {
        return this.pattern;
    }

    public isPlaying(): boolean {
        return this.playing;
    }

    public setPunchFx(fx: GrooveboxPunchFxId | null): void {
        this.activePunchFx = fx;
        this.applyPunchFxNodes(fx);
    }

    public getPunchFx(): GrooveboxPunchFxId | null {
        return this.activePunchFx;
    }

    private applyPunchFxNodes(fx: GrooveboxPunchFxId | null): void {
        if (!this.bus || !this.ctx) return;
        const now = this.ctx.currentTime;
        if (fx === 'dive') {
            this.bus.gbFxLpf.frequency.setTargetAtTime(260, now, 0.025);
            this.bus.gbFxLpf.Q.setTargetAtTime(4.6, now, 0.025);
            this.bus.gbFxHpf.frequency.setTargetAtTime(20, now, 0.03);
            this.bus.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.03);
            this.bus.dubSend.gain.setTargetAtTime(0.16, now, 0.04);
            this.bus.dubFeedback.gain.setTargetAtTime(0.32, now, 0.04);
        } else if (fx === 'echo') {
            this.bus.dubSend.gain.setTargetAtTime(0.62, now, 0.02);
            this.bus.dubFeedback.gain.setTargetAtTime(0.76, now, 0.02);
            this.bus.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
            this.bus.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
            this.bus.gbFxHpf.frequency.setTargetAtTime(20, now, 0.04);
            this.bus.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.04);
        } else if (fx === 'break') {
            this.bus.gbFxHpf.frequency.setTargetAtTime(420, now, 0.02);
            this.bus.gbFxHpf.Q.setTargetAtTime(2.2, now, 0.02);
            this.bus.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
            this.bus.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
            this.bus.dubSend.gain.setTargetAtTime(0.16, now, 0.04);
            this.bus.dubFeedback.gain.setTargetAtTime(0.32, now, 0.04);
        } else {
            this.bus.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
            this.bus.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
            this.bus.gbFxHpf.frequency.setTargetAtTime(20, now, 0.04);
            this.bus.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.04);
            this.bus.dubSend.gain.setTargetAtTime(0.16, now, 0.05);
            this.bus.dubFeedback.gain.setTargetAtTime(0.32, now, 0.05);
        }
    }

    public start(pat?: GrooveboxPattern): void {
        if (pat) this.pattern = clonePattern(pat);
        if (typeof window === 'undefined') return;
        const ctx = this.ensureContext();
        if (!ctx) return;
        audioHub.unlock();
        if (!this.ensureBus(ctx)) return;

        this.stopScheduler();
        this.playing = true;
        this.stepCursor = this.pattern.chainMode === 'B' ? GROOVEBOX_STEPS_PER_BANK : 0;
        this.nextStepTime = ctx.currentTime + 0.035;
        this.lastLatchedStep = this.stepCursor;
        this.bassPrevFreq = 0;
        this.leadPrevFreq = 0;

        audioHub.setKickImpulseProvider(() => this.getKickImpulse());
        this.startScheduler();
    }

    public stop(): void {
        this.playing = false;
        this.activePunchFx = null;
        this.stopScheduler();
        audioHub.setKickImpulseProvider(null);
        this.teardownBus();
    }

    public dispose(): void {
        this.stop();
        this.ctx = null;
    }

    private startScheduler(): void {
        // Prefer inline Blob Worker so background tab timer throttling doesn't stutter audio
        if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
            try {
                const src = `let t=null;onmessage=(e)=>{if(e.data==='start'){if(t)clearInterval(t);t=setInterval(()=>postMessage('tick'),${SCHEDULER_INTERVAL_MS});}else if(e.data==='stop'){if(t){clearInterval(t);t=null;}}};`;
                const blob = new Blob([src], { type: 'application/javascript' });
                this.workerUrl = URL.createObjectURL(blob);
                this.worker = new Worker(this.workerUrl);
                this.worker.onmessage = () => this.schedulePendingSteps();
                this.worker.postMessage('start');
                return;
            } catch {
                this.cleanupWorker();
            }
        }
        this.intervalTimer = setInterval(() => this.schedulePendingSteps(), SCHEDULER_INTERVAL_MS);
    }

    private cleanupWorker(): void {
        if (this.worker) {
            try {
                this.worker.postMessage('stop');
                this.worker.terminate();
            } catch {}
            this.worker = null;
        }
        if (this.workerUrl) {
            try {
                URL.revokeObjectURL(this.workerUrl);
            } catch {}
            this.workerUrl = null;
        }
    }

    private stopScheduler(): void {
        this.cleanupWorker();
        if (this.intervalTimer !== null) {
            clearInterval(this.intervalTimer);
            this.intervalTimer = null;
        }
    }

    public getBeatPosition(): number {
        const ctx = this.ctx;
        if (!this.playing || !ctx) return this.stepCursor;
        const sixteenthSec = 60 / Math.max(60, this.pattern.bpm) / 4;
        const frac = Math.max(-1, Math.min(1, (this.nextStepTime - ctx.currentTime) / sixteenthSec));
        return ((this.stepCursor - frac) % GROOVEBOX_TOTAL_STEPS + GROOVEBOX_TOTAL_STEPS) % GROOVEBOX_TOTAL_STEPS;
    }

    public syncPhase(beatPos: number): void {
        if (!this.ctx || !this.playing || !Number.isFinite(beatPos)) return;
        const wrapped = ((beatPos % GROOVEBOX_TOTAL_STEPS) + GROOVEBOX_TOTAL_STEPS) % GROOVEBOX_TOTAL_STEPS;
        const nextIdx = Math.floor(wrapped) % GROOVEBOX_TOTAL_STEPS;
        const frac = wrapped - Math.floor(wrapped);
        const sixteenthSec = 60 / Math.max(60, this.pattern.bpm) / 4;
        this.stepCursor = nextIdx;
        this.nextStepTime = this.ctx.currentTime + (1 - frac) * sixteenthSec;
    }

    public getPlayheadState(audioTime?: number): PlayheadState {
        if (!this.playing || !this.ctx) {
            return {
                step: this.stepCursor % GROOVEBOX_STEPS_PER_BANK,
                bank: (Math.floor(this.stepCursor / GROOVEBOX_STEPS_PER_BANK) % 2) as 0 | 1,
                playing: false
            };
        }
        const now = audioTime ?? this.ctx.currentTime;
        let best: PlayheadEntry | null = null;
        for (let i = 0; i < PLAYHEAD_RING_SIZE; i++) {
            const e = this.ring[i];
            if (e.audioTime >= 0 && e.audioTime <= now) {
                if (!best || e.audioTime > best.audioTime) best = e;
            }
        }
        if (best) {
            return { step: best.step, bank: best.bank, playing: true };
        }
        return {
            step: this.stepCursor % GROOVEBOX_STEPS_PER_BANK,
            bank: (Math.floor(this.stepCursor / GROOVEBOX_STEPS_PER_BANK) % 2) as 0 | 1,
            playing: true
        };
    }

    public getKickImpulse(): number {
        if (!this.playing || !this.ctx) return 0;
        const dt = this.ctx.currentTime - this.lastKickAudioTime;
        if (dt < 0 || dt > 0.24) return 0;
        return Math.exp(-dt * 14);
    }

    private advanceCursor(current: number): number {
        const mode = this.pattern.chainMode;
        if (mode === 'A') {
            return (current + 1) % GROOVEBOX_STEPS_PER_BANK;
        }
        if (mode === 'B') {
            return GROOVEBOX_STEPS_PER_BANK + ((current + 1) % GROOVEBOX_STEPS_PER_BANK);
        }
        return (current + 1) % GROOVEBOX_TOTAL_STEPS;
    }

    private pushRing(step: number, bank: 0 | 1, audioTime: number): void {
        this.ring[this.ringWriteIdx] = { step, bank, audioTime };
        this.ringWriteIdx = (this.ringWriteIdx + 1) % PLAYHEAD_RING_SIZE;
    }

    private schedulePendingSteps(): void {
        if (!this.playing) return;
        const ctx = this.ctx;
        const bus = this.bus;
        if (!ctx || !bus || (ctx.state as string) !== 'running') return;

        // Monotonic skip-ahead on wake / background freeze
        if (this.nextStepTime < ctx.currentTime - 0.15) {
            this.nextStepTime = ctx.currentTime + 0.03;
        }

        while (this.nextStepTime < ctx.currentTime + LOOKAHEAD_SEC) {
            const sixteenthSec = 60 / Math.max(60, this.pattern.bpm) / 4;
            const isStutter = this.activePunchFx === 'stutter';
            const stepIdx = isStutter ? this.lastLatchedStep : this.stepCursor;
            if (!isStutter) {
                this.lastLatchedStep = stepIdx;
            }

            const isOdd = stepIdx % 2 === 1;
            const swingOffset = isOdd ? (this.pattern.knobs.swing / 100) * 0.42 * sixteenthSec : 0;
            const t = this.nextStepTime + swingOffset;

            const stepInBank = stepIdx % GROOVEBOX_STEPS_PER_BANK;
            const bank = (stepIdx >= GROOVEBOX_STEPS_PER_BANK ? 1 : 0) as 0 | 1;
            this.pushRing(stepInBank, bank, t);

            this.scheduleStepVoices(ctx, bus, stepIdx, t, sixteenthSec);

            if (isStutter) {
                // Re-trigger latched step at 1/32 speed
                this.scheduleStepVoices(ctx, bus, stepIdx, t + sixteenthSec * 0.5, sixteenthSec * 0.5);
            }

            this.nextStepTime += sixteenthSec;
            this.stepCursor = this.advanceCursor(this.stepCursor);
        }
    }

    private scheduleStepVoices(
        ctx: AudioContext,
        bus: SubBusNodes,
        stepIdx: number,
        t: number,
        stepDur: number
    ): void {
        const pat = this.pattern;
        const isBreak = this.activePunchFx === 'break';

        if (!isBreak && !isTrackMuted(pat.muteMask, 'bd')) {
            const v = pat.drums.bd[stepIdx] ?? 0;
            if (v > 0) this.triggerKick(ctx, bus.gbBusIn, t, v);
        }
        if (!isTrackMuted(pat.muteMask, 'sd')) {
            const v = pat.drums.sd[stepIdx] ?? 0;
            if (v > 0) this.triggerSnare(ctx, bus.gbBusIn, t, v);
        }
        if (!isTrackMuted(pat.muteMask, 'hh')) {
            const v = pat.drums.hh[stepIdx] ?? 0;
            if (v > 0) this.triggerHat(ctx, bus.gbBusIn, t, v);
        }
        if (!isTrackMuted(pat.muteMask, 'cp')) {
            const v = pat.drums.cp[stepIdx] ?? 0;
            if (v > 0) this.triggerClapOrCowbell(ctx, bus.gbBusIn, bus.dubSend, t, v);
        }
        if (!isBreak && !isTrackMuted(pat.muteMask, 'bass')) {
            const step = pat.bass[stepIdx];
            if (step?.on) this.triggerBass303(ctx, bus, step, t, stepDur);
        }
        if (!isTrackMuted(pat.muteMask, 'lead')) {
            const step = pat.lead[stepIdx];
            if (step?.on) this.triggerLeadFm(ctx, bus, step, t, stepDur);
        }
    }

    public previewTrack(trackId: GrooveboxTrackId, degree = 0): void {
        const ctx = this.ensureContext();
        if (!ctx) return;
        audioHub.unlock();
        const bus = this.ensureBus(ctx);
        if (!bus) return;
        const t = ctx.currentTime + 0.005;
        const stepDur = 60 / Math.max(60, this.pattern.bpm) / 4;

        if (trackId === 'bd') this.triggerKick(ctx, bus.gbBusIn, t, 2);
        else if (trackId === 'sd') this.triggerSnare(ctx, bus.gbBusIn, t, 2);
        else if (trackId === 'hh') this.triggerHat(ctx, bus.gbBusIn, t, 1);
        else if (trackId === 'cp') this.triggerClapOrCowbell(ctx, bus.gbBusIn, bus.dubSend, t, 2);
        else if (trackId === 'bass') {
            this.triggerBass303(ctx, bus, { on: true, degree, accent: true, slide: false }, t, stepDur * 1.4);
        } else if (trackId === 'lead') {
            this.triggerLeadFm(ctx, bus, { on: true, degree, accent: true, slide: false }, t, stepDur * 1.5);
        }
    }

    private canSpawnDrumVoice(): boolean {
        if (this.activeDrumVoices >= MAX_DRUM_VOICES) return false;
        this.activeDrumVoices++;
        return true;
    }

    private releaseDrumVoice(): void {
        this.activeDrumVoices = Math.max(0, this.activeDrumVoices - 1);
    }

    private triggerKick(ctx: AudioContext, out: AudioNode, t: number, vel: DrumStepVal): void {
        if (!this.canSpawnDrumVoice()) return;
        const kit = this.pattern.kit;
        const decayNorm = this.pattern.knobs.decay / 100;
        const accentGain = vel === 2 ? 1.0 : 0.78;
        const dur =
            kit === 'phonk808'
                ? 0.28 + decayNorm * 0.34
                : kit === 'chip8bit'
                  ? 0.09 + decayNorm * 0.07
                  : 0.16 + decayNorm * 0.19;
        const startFreq = kit === 'acid303' ? 185 : kit === 'lofi' ? 120 : 158;
        const endFreq = kit === 'phonk808' ? 32 : kit === 'chip8bit' ? 48 : 38;

        this.lastKickAudioTime = t;

        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = kit === 'chip8bit' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(startFreq, t);
        osc.frequency.exponentialRampToValueAtTime(76, t + 0.045);
        osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur * 0.72);

        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(0.36 * accentGain, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

        osc.connect(g);
        g.connect(out);
        osc.onended = () => {
            try { osc.disconnect(); g.disconnect(); } catch {}
            this.releaseDrumVoice();
        };
        osc.start(t);
        osc.stop(t + dur + 0.02);

        // Pre-baked woody beater click
        if (this.kickClickBuf && kit !== 'lofi') {
            const click = ctx.createBufferSource();
            click.buffer = this.kickClickBuf;
            const cg = ctx.createGain();
            cg.gain.setValueAtTime(0.16 * accentGain, t);
            click.connect(cg);
            cg.connect(out);
            click.onended = () => {
                try { click.disconnect(); cg.disconnect(); } catch {}
            };
            click.start(t);
            click.stop(t + 0.02);
        }
    }

    private triggerSnare(ctx: AudioContext, out: AudioNode, t: number, vel: DrumStepVal): void {
        if (!this.canSpawnDrumVoice()) return;
        const kit = this.pattern.kit;
        const decayNorm = this.pattern.knobs.decay / 100;
        const accentGain = vel === 2 ? 1.0 : 0.7;
        const dur = 0.08 + decayNorm * (kit === 'lofi' ? 0.14 : 0.19);

        const body = ctx.createOscillator();
        const bg = ctx.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(kit === 'lofi' ? 190 : 230, t);
        body.frequency.exponentialRampToValueAtTime(98, t + 0.065);
        bg.gain.setValueAtTime(0.0008, t);
        bg.gain.linearRampToValueAtTime(0.14 * accentGain, t + 0.002);
        bg.gain.exponentialRampToValueAtTime(0.0008, t + 0.08);
        body.connect(bg);
        bg.connect(out);

        if (this.noiseBuf) {
            const n = ctx.createBufferSource();
            n.buffer = this.noiseBuf;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(kit === 'lofi' ? 1400 : 2100, t);
            bp.Q.setValueAtTime(kit === 'chip8bit' ? 0.6 : 1.3, t);
            const ng = ctx.createGain();
            ng.gain.setValueAtTime(0.0008, t);
            ng.gain.linearRampToValueAtTime(0.18 * accentGain, t + 0.002);
            ng.gain.exponentialRampToValueAtTime(0.0008, t + dur);
            n.connect(bp);
            bp.connect(ng);
            ng.connect(out);
            n.onended = () => {
                try { n.disconnect(); bp.disconnect(); ng.disconnect(); } catch {}
                this.releaseDrumVoice();
            };
            n.start(t);
            n.stop(t + dur + 0.02);
        } else {
            this.releaseDrumVoice();
        }

        body.onended = () => {
            try { body.disconnect(); bg.disconnect(); } catch {}
        };
        body.start(t);
        body.stop(t + 0.09);
    }

    private triggerHat(ctx: AudioContext, out: AudioNode, t: number, vel: DrumStepVal): void {
        if (!this.canSpawnDrumVoice()) return;
        const buf = this.metalCymbalBuf || this.noiseBuf;
        if (!buf) {
            this.releaseDrumVoice();
            return;
        }
        const isOpen = vel === 2;
        const decayNorm = this.pattern.knobs.decay / 100;
        const dur = isOpen ? 0.14 + decayNorm * 0.24 : 0.032 + decayNorm * 0.03;

        // 4ms linear CH -> OH choke
        if (!isOpen && this.activeOhGain) {
            try {
                this.activeOhGain.gain.cancelScheduledValues(t);
                this.activeOhGain.gain.setTargetAtTime(0.0001, t, 0.004);
            } catch {}
            this.activeOhGain = null;
        }

        const src = ctx.createBufferSource();
        src.buffer = buf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(this.pattern.kit === 'lofi' ? 5200 : 7200, t);
        hp.Q.setValueAtTime(0.9, t);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(isOpen ? 0.11 : 0.075, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

        src.connect(hp);
        hp.connect(g);
        g.connect(out);

        if (isOpen) {
            this.activeOhGain = g;
        }

        src.onended = () => {
            if (this.activeOhGain === g) this.activeOhGain = null;
            try { src.disconnect(); hp.disconnect(); g.disconnect(); } catch {}
            this.releaseDrumVoice();
        };
        src.start(t);
        src.stop(t + dur + 0.02);
    }

    private triggerClapOrCowbell(
        ctx: AudioContext,
        out: AudioNode,
        dubSend: AudioNode,
        t: number,
        vel: DrumStepVal
    ): void {
        if (!this.canSpawnDrumVoice()) return;
        const accentGain = vel === 2 ? 1.0 : 0.72;

        // Phonk 808 Kit switches CP track to authentic TR-808 540/800Hz Cowbell!
        if (this.pattern.kit === 'phonk808') {
            const osc1 = ctx.createOscillator();
            const osc2 = ctx.createOscillator();
            osc1.type = 'square';
            osc2.type = 'square';
            osc1.frequency.setValueAtTime(540, t);
            osc2.frequency.setValueAtTime(800, t);
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(850, t);
            bp.Q.setValueAtTime(2.6, t);
            const g = ctx.createGain();
            const dur = 0.18 + (this.pattern.knobs.decay / 100) * 0.16;
            g.gain.setValueAtTime(0.0008, t);
            g.gain.linearRampToValueAtTime(0.11 * accentGain, t + 0.002);
            g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
            osc1.connect(bp);
            osc2.connect(bp);
            bp.connect(g);
            g.connect(out);
            g.connect(dubSend);
            let done = 0;
            const onEnd = () => {
                done++;
                if (done >= 2) {
                    try { osc1.disconnect(); osc2.disconnect(); bp.disconnect(); g.disconnect(); } catch {}
                    this.releaseDrumVoice();
                }
            };
            osc1.onended = onEnd;
            osc2.onended = onEnd;
            osc1.start(t);
            osc2.start(t);
            osc1.stop(t + dur + 0.02);
            osc2.stop(t + dur + 0.02);
            return;
        }

        // 4-tap TR-808 Handclap on a single buffer source
        if (!this.noiseBuf) {
            this.releaseDrumVoice();
            return;
        }
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1650, t);
        bp.Q.setValueAtTime(1.4, t);
        const g = ctx.createGain();
        const tail = 0.12 + (this.pattern.knobs.decay / 100) * 0.14;
        const peak = 0.18 * accentGain;
        g.gain.setValueAtTime(0.0008, t);
        for (const off of [0, 0.011, 0.022]) {
            g.gain.linearRampToValueAtTime(peak, t + off + 0.0015);
            g.gain.exponentialRampToValueAtTime(0.02, t + off + 0.01);
        }
        g.gain.linearRampToValueAtTime(peak * 0.85, t + 0.034);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.034 + tail);

        src.connect(bp);
        bp.connect(g);
        g.connect(out);
        g.connect(dubSend);
        src.onended = () => {
            try { src.disconnect(); bp.disconnect(); g.disconnect(); } catch {}
            this.releaseDrumVoice();
        };
        src.start(t);
        src.stop(t + 0.06 + tail);
    }

    private triggerBass303(
        ctx: AudioContext,
        bus: SubBusNodes,
        step: MelodicStep,
        t: number,
        stepDur: number
    ): void {
        const freq = scaleDegreeToFreq(this.pattern.scaleId, step.degree, 0);
        const cutNorm = this.pattern.knobs.cutoff / 100;
        const resoNorm = this.pattern.knobs.reso / 100;
        const decNorm = this.pattern.knobs.decay / 100;

        // True portamento SLIDE on persistent mono oscillator
        if (step.slide && this.bassPrevFreq > 0) {
            bus.bassOsc.frequency.cancelScheduledValues(t);
            bus.bassSubOsc.frequency.cancelScheduledValues(t);
            bus.bassOsc.frequency.setValueAtTime(this.bassPrevFreq, t);
            bus.bassOsc.frequency.exponentialRampToValueAtTime(freq, t + 0.065);
            bus.bassSubOsc.frequency.setValueAtTime(this.bassPrevFreq * 0.5, t);
            bus.bassSubOsc.frequency.exponentialRampToValueAtTime(freq * 0.5, t + 0.065);
        } else {
            bus.bassOsc.frequency.setValueAtTime(freq, t);
            bus.bassSubOsc.frequency.setValueAtTime(freq * 0.5, t);
        }
        this.bassPrevFreq = freq;

        const baseCut = 130 * Math.pow(3800 / 130, cutNorm);
        const peakCut = Math.min(12000, baseCut * (step.accent ? 4.4 : 2.5));
        const qVal = 0.8 + resoNorm * 14.2 + (step.accent ? 2.2 : 0);
        const envDur = stepDur * (0.6 + decNorm * 1.45);

        bus.bassVcf.Q.setTargetAtTime(Math.min(18, qVal), t, 0.01);
        bus.bassVcf.frequency.cancelScheduledValues(t);
        bus.bassVcf.frequency.setValueAtTime(Math.max(80, peakCut), t);
        bus.bassVcf.frequency.exponentialRampToValueAtTime(Math.max(70, baseCut * 0.72), t + envDur);

        const vol = step.accent ? 0.22 : 0.16;
        bus.bassVca.gain.cancelScheduledValues(t);
        if (!step.slide) {
            bus.bassVca.gain.setValueAtTime(0.0008, t);
        }
        bus.bassVca.gain.linearRampToValueAtTime(vol, t + 0.003);
        bus.bassVca.gain.exponentialRampToValueAtTime(0.0008, t + envDur);
    }

    private triggerLeadFm(
        ctx: AudioContext,
        bus: SubBusNodes,
        step: MelodicStep,
        t: number,
        stepDur: number
    ): void {
        const freq = scaleDegreeToFreq(this.pattern.scaleId, step.degree, 1);
        const cutNorm = this.pattern.knobs.cutoff / 100;
        const decNorm = this.pattern.knobs.decay / 100;
        const kit = this.pattern.kit;

        const fmRatio = kit === 'chip8bit' ? 2.0 : kit === 'acid303' ? 3.0 : kit === 'lofi' ? 1.5 : 2.0;
        if (step.slide && this.leadPrevFreq > 0) {
            bus.leadCarOsc.frequency.cancelScheduledValues(t);
            bus.leadModOsc.frequency.cancelScheduledValues(t);
            bus.leadCarOsc.frequency.setValueAtTime(this.leadPrevFreq, t);
            bus.leadCarOsc.frequency.exponentialRampToValueAtTime(freq, t + 0.055);
            bus.leadModOsc.frequency.setValueAtTime(this.leadPrevFreq * fmRatio, t);
            bus.leadModOsc.frequency.exponentialRampToValueAtTime(freq * fmRatio, t + 0.055);
        } else {
            bus.leadCarOsc.frequency.setValueAtTime(freq, t);
            bus.leadModOsc.frequency.setValueAtTime(freq * fmRatio, t);
        }
        this.leadPrevFreq = freq;

        const envDur = stepDur * (0.55 + decNorm * 1.65);
        const modIndex = kit === 'lofi' ? 40 : kit === 'chip8bit' ? 180 : 140;
        bus.leadModGain.gain.cancelScheduledValues(t);
        bus.leadModGain.gain.setValueAtTime(step.accent ? modIndex * 1.7 : modIndex, t);
        bus.leadModGain.gain.exponentialRampToValueAtTime(8, t + envDur * 0.8);

        const baseCut = 320 * Math.pow(7600 / 320, cutNorm);
        bus.leadVcf.frequency.cancelScheduledValues(t);
        bus.leadVcf.frequency.setValueAtTime(Math.min(12000, baseCut * (step.accent ? 2.2 : 1.35)), t);
        bus.leadVcf.frequency.exponentialRampToValueAtTime(Math.max(220, baseCut * 0.7), t + envDur);

        const vol = step.accent ? 0.13 : 0.095;
        bus.leadVca.gain.cancelScheduledValues(t);
        bus.leadVca.gain.setValueAtTime(0.0008, t);
        bus.leadVca.gain.linearRampToValueAtTime(vol, t + 0.004);
        bus.leadVca.gain.exponentialRampToValueAtTime(0.0008, t + envDur);
    }
}

export const pocketGroovebox = new PocketGrooveboxEngine();
