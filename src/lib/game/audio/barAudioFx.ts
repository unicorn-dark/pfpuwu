// src/lib/game/audio/barAudioFx.ts
/**
 * Lazy-loaded zero-click WebAudio master DSP & procedural SFX for the Interactive Neon Bar.
 * - Stateless-unity 9-node core spliced synchronously at exact unity (0 timers, 0 musicDuckGain mutation).
 * - Composes LPF/HPF through `audioHub.setBarFilterHook` (0 extra EQ nodes).
 * - Slotted <= 4 LFO nodes (2 osc + 2 gain max). Blackout evicts substance LFOs before ear-hum.
 * - Total worst-case live nodes <= 80 when coordinated with `pocketGroovebox.setExternalNodeBudget()`.
 * - Bluetooth HFP safe delay floor: delayBase - |lfoDepth| >= max(6ms, 128/sampleRate + 2ms).
 */

import type { BarFxSnapshot, BarMenuActionId } from '../activities/barTypes';
import type { WorldZone } from '../isometric/stationRegistry';
import { audioHub, type AudioHub } from './audioHub';
import type { ClubAudioEngine } from './clubAudioEngine';

export const MAX_BAR_FEEDBACK = 0.45;
export const BAR_CORE_NODES = 9;

export function computeSafeDelayBase(
    sampleRate: number,
    requestedBaseSec: number,
    lfoDepthSec: number
): number {
    const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
    const minDelay = Math.max(0.006, 128 / sr + 0.002);
    const minBase = minDelay + Math.abs(lfoDepthSec);
    return Math.max(minBase, Math.min(0.52, requestedBaseSec));
}

export interface BarFilterTarget {
    lpfHz: number;
    lpfQ: number;
    hpfHz: number;
    hpfQ: number;
}

interface BarDspCore {
    routeSrc: AudioNode;
    routeDst: AudioNode;
    dryGain: GainNode;
    ap1: BiquadFilterNode;
    phaserWet: GainNode;
    delay: DelayNode;
    fbLpf: BiquadFilterNode;
    fbGain: GainNode;
    delayWet: GainNode;
    modVca: GainNode;
    stereoPan: AudioNode;
}

interface SlottedLfo {
    osc: OscillatorNode;
    gain: GainNode;
    target: AudioParam | null;
    kind: string;
}

interface FoleyChain {
    src: AudioBufferSourceNode;
    filter: BiquadFilterNode;
    gain: GainNode;
    pan: AudioNode;
    lfoOsc?: OscillatorNode;
    lfoGain?: GainNode;
    kind: string;
}

export class BarAudioFxController {
    private hub: AudioHub;
    private clubAudio: ClubAudioEngine | null;
    private ctx: AudioContext | null = null;
    private core: BarDspCore | null = null;
    private foley: FoleyChain | null = null;
    private lfos: Array<SlottedLfo | undefined> = []; // max 2 slots = 4 nodes!
    private earHumNodes: { osc1: OscillatorNode; gain1: GainNode } | null = null;
    private microBedNodes: { osc: OscillatorNode; gain: GainNode } | null = null;
    private noiseBuffer: AudioBuffer | null = null;
    private foleyNoiseBuffer: AudioBuffer | null = null;

    private activeFilterTarget: BarFilterTarget | null = null;
    private currentZone: WorldZone = 'casino';
    private currentBpm = 124;
    private lastSnapshot: BarFxSnapshot | null = null;
    private isGrooveboxPlaying = false;
    private isExternalStream = false;
    private lastEmittedNodeCount = -1;
    private unmountTimer: ReturnType<typeof setTimeout> | null = null;
    private visibilityHandler: (() => void) | null = null;
    private lastHeartbeatAtMs = 0;
    private lastChimeAtMs = 0;
    private pukeNodesActive = 0;

    public onNodeCountChange: ((count: number) => void) | null = null;

    constructor(hub: AudioHub = audioHub, clubAudio: ClubAudioEngine | null = null) {
        this.hub = hub;
        this.clubAudio = clubAudio;
        if (typeof document !== 'undefined') {
            this.visibilityHandler = () => {
                if (!document.hidden && this.lastSnapshot) {
                    this.resyncClock();
                }
            };
            document.addEventListener('visibilitychange', this.visibilityHandler);
        }
    }

    public setClubAudio(engine: ClubAudioEngine | null): void {
        this.clubAudio = engine;
    }

    public getLiveNodeCount(): number {
        let count = 0;
        if (this.core) count += BAR_CORE_NODES;
        if (this.foley) {
            count += 4;
            if (this.foley.lfoOsc) count += 2;
        }
        for (let i = 0; i < this.lfos.length; i++) {
            if (this.lfos[i]) count += 2;
        }
        if (this.earHumNodes) count += 2;
        if (this.microBedNodes) count += 2;
        count += this.pukeNodesActive;
        return count;
    }

    private emitNodeCount(): void {
        const next = this.getLiveNodeCount();
        if (next === this.lastEmittedNodeCount) return;
        this.lastEmittedNodeCount = next;
        this.onNodeCountChange?.(next);
    }

    public prewarmBuffers(): void {
        const ctx = this.hub.getContext();
        if (!ctx) return;
        this.ensureNoiseBuffer(ctx);
    }

    private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
        if (this.noiseBuffer && this.ctx === ctx) return this.noiseBuffer;
        if (typeof ctx.createBuffer !== 'function') return null;
        this.ctx = ctx;
        const len = Math.max(1, Math.floor((ctx.sampleRate || 44100) * 0.6));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate || 44100);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this.noiseBuffer = buf;
        return buf;
    }

    private cancelUnmountTimer(): void {
        if (this.unmountTimer !== null) {
            clearTimeout(this.unmountTimer);
            this.unmountTimer = null;
        }
    }

    /** Synchronously splice 9-node core at exact unity (dry=1, wet=0, vca=1, pan=0). */
    private mountCoreIfNeeded(ctx: AudioContext): BarDspCore | null {
        if (this.core && this.ctx === ctx) return this.core;
        this.unmountCoreImmediate();

        const route = this.hub.getMusicRoute();
        if (!route) return null;
        this.ctx = ctx;

        const dryGain = ctx.createGain();
        dryGain.gain.value = 1;

        const ap1 = ctx.createBiquadFilter();
        ap1.type = 'allpass';
        ap1.frequency.value = 900;
        ap1.Q.value = 1.4;

        const phaserWet = ctx.createGain();
        phaserWet.gain.value = 0;

        const delay = ctx.createDelay(0.55);
        delay.delayTime.value = computeSafeDelayBase(ctx.sampleRate, 0.025, 0.002);

        const fbLpf = ctx.createBiquadFilter();
        fbLpf.type = 'lowpass';
        fbLpf.frequency.value = 2600;
        fbLpf.Q.value = 0.7;

        const fbGain = ctx.createGain();
        fbGain.gain.value = 0;

        const delayWet = ctx.createGain();
        delayWet.gain.value = 0;

        const modVca = ctx.createGain();
        modVca.gain.value = 1;

        let stereoPan: AudioNode;
        if (typeof ctx.createStereoPanner === 'function') {
            const p = ctx.createStereoPanner();
            p.pan.value = 0;
            stereoPan = p;
        } else {
            const g = ctx.createGain();
            g.gain.value = 1;
            stereoPan = g;
        }

        // Exact unity splice in 1 synchronous JS tick (zero setTimeout, zero musicDuckGain mutation!)
        try {
            if (typeof route.src.disconnect === 'function') {
                route.src.disconnect(route.dst);
            }
        } catch {}

        route.src.connect(dryGain);
        route.src.connect(ap1);
        route.src.connect(delay);

        ap1.connect(phaserWet);

        delay.connect(fbLpf);
        fbLpf.connect(fbGain);
        fbGain.connect(delay);
        fbLpf.connect(delayWet);

        dryGain.connect(modVca);
        phaserWet.connect(modVca);
        delayWet.connect(modVca);
        modVca.connect(stereoPan);
        stereoPan.connect(route.dst);

        this.core = {
            routeSrc: route.src,
            routeDst: route.dst,
            dryGain,
            ap1,
            phaserWet,
            delay,
            fbLpf,
            fbGain,
            delayWet,
            modVca,
            stereoPan
        };

        this.hub.setBarFilterHook(() => this.activeFilterTarget);
        this.emitNodeCount();
        return this.core;
    }

    private clearLfoSlot(slotIdx: 0 | 1): void {
        const l = this.lfos[slotIdx];
        if (!l) return;
        this.lfos[slotIdx] = undefined;
        try { l.osc.stop(); } catch {}
        try { l.osc.disconnect(); } catch {}
        try { l.gain.disconnect(); } catch {}
    }

    private clearLfos(): void {
        this.clearLfoSlot(0);
        this.clearLfoSlot(1);
    }

    private setLfoSlot(
        ctx: AudioContext,
        slotIdx: 0 | 1,
        kind: string,
        freqHz: number,
        depth: number,
        target: AudioParam | undefined
    ): void {
        if (!target) return;
        const clampedHz = Math.max(0.05, Math.min(4.8, freqHz));
        const existing = this.lfos[slotIdx];
        if (existing && existing.kind === kind && existing.target === target) {
            const now = ctx.currentTime;
            existing.osc.frequency.setTargetAtTime(clampedHz, now, 0.04);
            existing.gain.gain.setTargetAtTime(depth, now, 0.04);
            return;
        }
        if (existing) {
            try { existing.osc.stop(); } catch {}
            try { existing.osc.disconnect(); } catch {}
            try { existing.gain.disconnect(); } catch {}
        }
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = clampedHz;
        const gain = ctx.createGain();
        gain.gain.value = depth;
        osc.connect(gain);
        gain.connect(target);
        osc.start();
        this.lfos[slotIdx] = { osc, gain, target, kind };
    }

    private stopEarHum(): void {
        if (!this.earHumNodes) return;
        try { this.earHumNodes.osc1.stop(); } catch {}
        try { this.earHumNodes.osc1.disconnect(); } catch {}
        try { this.earHumNodes.gain1.disconnect(); } catch {}
        this.earHumNodes = null;
    }

    private startEarHum(ctx: AudioContext): void {
        if (this.earHumNodes) return;
        const out = this.hub.sfxBus || ctx.destination;
        const osc1 = ctx.createOscillator();
        osc1.type = 'sine';
        osc1.frequency.value = 172;
        const gain1 = ctx.createGain();
        gain1.gain.value = 0.0005;
        osc1.connect(gain1);
        gain1.connect(out);
        osc1.start();
        gain1.gain.setTargetAtTime(0.022, ctx.currentTime, 0.25);
        this.earHumNodes = { osc1, gain1 };
    }

    private stopMicroBed(): void {
        if (!this.microBedNodes) return;
        try { this.microBedNodes.osc.stop(); } catch {}
        try { this.microBedNodes.osc.disconnect(); } catch {}
        try { this.microBedNodes.gain.disconnect(); } catch {}
        this.microBedNodes = null;
    }

    private ensureMicroBed(ctx: AudioContext, freqHz: number, level: number): void {
        if (this.hub.isSfxMuted) {
            this.stopMicroBed();
            return;
        }
        if (this.microBedNodes) {
            const now = ctx.currentTime;
            this.microBedNodes.osc.frequency.setTargetAtTime(freqHz, now, 0.08);
            this.microBedNodes.gain.gain.setTargetAtTime(level, now, 0.08);
            return;
        }
        const out = this.hub.sfxBus || ctx.destination;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = freqHz;
        const gain = ctx.createGain();
        gain.gain.value = 0.0005;
        osc.connect(gain);
        gain.connect(out);
        osc.start();
        gain.gain.setTargetAtTime(level, ctx.currentTime, 0.12);
        this.microBedNodes = { osc, gain };
    }

    /** Seamless >= 2.0s crossfaded pink/brown noise loop (zero 1.67 Hz seam click!). */
    private ensureFoleyNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
        if (this.foleyNoiseBuffer && this.ctx === ctx) return this.foleyNoiseBuffer;
        if (typeof ctx.createBuffer !== 'function') return null;
        this.ctx = ctx;
        const sr = ctx.sampleRate || 44100;
        const len = Math.max(1, Math.floor(sr * 2.2));
        const buf = ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
            const white = Math.random() * 2 - 1;
            b0 = 0.997 * b0 + white * 0.029;
            b1 = 0.985 * b1 + white * 0.032;
            b2 = 0.950 * b2 + white * 0.048;
            data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.015) * 1.4));
        }
        // 80ms equal-power loop crossfade at boundary
        const fade = Math.min(Math.floor(sr * 0.08), Math.floor(len / 6));
        for (let i = 0; i < fade; i++) {
            const t = i / fade;
            const tailIdx = len - fade + i;
            const blended = data[i] * t + data[tailIdx] * (1 - t);
            data[i] = blended;
            data[tailIdx] = blended;
        }
        this.foleyNoiseBuffer = buf;
        return buf;
    }

    private stopFoley(): void {
        const f = this.foley;
        if (!f) return;
        this.foley = null;
        try { f.lfoOsc?.stop(); } catch {}
        try { f.lfoOsc?.disconnect(); } catch {}
        try { f.lfoGain?.disconnect(); } catch {}
        try { f.src.stop(); } catch {}
        try { f.src.disconnect(); } catch {}
        try { f.filter.disconnect(); } catch {}
        try { f.gain.disconnect(); } catch {}
        try { f.pan.disconnect(); } catch {}
    }

    private ensureFoleyForStream(ctx: AudioContext, snap: BarFxSnapshot): void {
        const wt = snap.weights;
        const kind =
            wt.nitrous > 0.1
                ? 'nitrous'
                : wt.lean > 0.1
                  ? 'lean'
                  : wt.cocaine > 0.1
                    ? 'cocaine'
                    : wt.lsd > 0.1
                      ? 'lsd'
                      : wt.absinthe > 0.1
                        ? 'absinthe'
                        : 'alcohol';

        try {
            if (typeof navigator !== 'undefined' && (navigator as any).audioSession) {
                (navigator as any).audioSession.type = 'playback';
            }
        } catch {}

        const buf = this.ensureFoleyNoiseBuffer(ctx);
        if (!buf) return;
        const out = this.hub.sfxBus || ctx.destination;
        const now = ctx.currentTime;
        const intensity = Math.max(0.05, Math.min(1, snap.overallIntensity));

        if (!this.foley || this.foley.kind !== kind) {
            this.stopFoley();
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.loop = true;

            const filter = ctx.createBiquadFilter();
            const gain = ctx.createGain();
            gain.gain.value = 0.0005;

            let pan: AudioNode;
            if (typeof ctx.createStereoPanner === 'function') {
                const sp = ctx.createStereoPanner();
                sp.pan.value = 0;
                pan = sp;
            } else {
                const pg = ctx.createGain();
                pg.gain.value = 1;
                pan = pg;
            }

            let lfoOsc: OscillatorNode | undefined;
            let lfoGain: GainNode | undefined;

            if (kind === 'nitrous') {
                filter.type = 'bandpass';
                filter.frequency.value = 720;
                filter.Q.value = 5.5;
                lfoOsc = ctx.createOscillator();
                lfoOsc.type = 'sine';
                lfoOsc.frequency.value = 2.4;
                lfoGain = ctx.createGain();
                lfoGain.gain.value = 420 * intensity;
                lfoOsc.connect(lfoGain);
                lfoGain.connect(filter.frequency);
                lfoOsc.start();
            } else if (kind === 'lean') {
                filter.type = 'lowpass';
                filter.frequency.value = 160;
                filter.Q.value = 1.6;
            } else if (kind === 'cocaine') {
                filter.type = 'highpass';
                filter.frequency.value = 5500;
                filter.Q.value = 0.9;
            } else if (kind === 'lsd' || kind === 'absinthe') {
                filter.type = 'bandpass';
                filter.frequency.value = kind === 'absinthe' ? 1400 : 2800;
                filter.Q.value = 2.2;
                lfoOsc = ctx.createOscillator();
                lfoOsc.type = 'sine';
                lfoOsc.frequency.value = 0.25;
                lfoGain = ctx.createGain();
                lfoGain.gain.value = 600 * intensity;
                lfoOsc.connect(lfoGain);
                lfoGain.connect(filter.frequency);
                lfoOsc.start();
            } else {
                filter.type = 'lowpass';
                filter.frequency.value = 340;
                filter.Q.value = 1.1;
                lfoOsc = ctx.createOscillator();
                lfoOsc.type = 'sine';
                lfoOsc.frequency.value = 0.35;
                lfoGain = ctx.createGain();
                lfoGain.gain.value = 120 * intensity;
                lfoOsc.connect(lfoGain);
                lfoGain.connect(filter.frequency);
                lfoOsc.start();
            }

            src.connect(filter);
            filter.connect(gain);
            gain.connect(pan);
            pan.connect(out);
            src.start();
            this.foley = { src, filter, gain, pan, lfoOsc, lfoGain, kind };
        }

        const level =
            kind === 'cocaine'
                ? 0.025 * intensity
                : kind === 'lean'
                  ? 0.08 * intensity
                  : kind === 'nitrous'
                    ? 0.055 * intensity
                    : 0.04 * intensity;
        this.foley.gain.gain.setTargetAtTime(snap.softFx ? level * 0.4 : level, now, 0.08);
        const panParam = (this.foley.pan as StereoPannerNode).pan;
        if (panParam && kind === 'alcohol') {
            panParam.setTargetAtTime(Math.max(-0.6, Math.min(0.6, snap.camSwayX * 0.05)), now, 0.12);
        }
    }

    private unmountCoreImmediate(): void {
        this.clearLfos();
        this.stopFoley();
        this.stopEarHum();
        this.stopMicroBed();
        this.activeFilterTarget = null;
        this.hub.setBarFilterHook(null);
        this.clubAudio?.setLocalFxRate(1, 1);

        const c = this.core;
        if (!c) {
            this.emitNodeCount();
            return;
        }
        this.core = null;
        const all: AudioNode[] = [
            c.dryGain, c.ap1, c.phaserWet, c.delay, c.fbLpf, c.fbGain, c.delayWet, c.modVca, c.stereoPan
        ];
        try {
            if (typeof c.routeSrc.disconnect === 'function') {
                c.routeSrc.disconnect(c.dryGain);
                c.routeSrc.disconnect(c.ap1);
                c.routeSrc.disconnect(c.delay);
            }
        } catch {}
        for (const n of all) {
            try { n.disconnect(); } catch {}
        }
        try {
            c.routeSrc.connect(c.routeDst);
        } catch {}
        this.emitNodeCount();
    }

    public resyncClock(): void {
        if (!this.lastSnapshot) return;
        this.sync(this.lastSnapshot, this.currentZone, this.currentBpm, this.isGrooveboxPlaying, this.isExternalStream);
    }

    public onZoneChanged(zone: WorldZone, bpm: number): void {
        this.currentZone = zone;
        this.currentBpm = Math.max(42, bpm || 124);
        if (this.lastSnapshot) {
            this.sync(this.lastSnapshot, zone, this.currentBpm, this.isGrooveboxPlaying, this.isExternalStream);
        }
    }

    public sync(
        snap: BarFxSnapshot | null,
        zone: WorldZone,
        bpm: number,
        isGrooveboxPlaying: boolean,
        isExternalStream = false
    ): void {
        this.lastSnapshot = snap;
        this.currentZone = zone;
        this.currentBpm = Math.max(42, bpm || 124);
        this.isGrooveboxPlaying = isGrooveboxPlaying;
        this.isExternalStream = isExternalStream;

        const isActive = Boolean(snap && (snap.overallIntensity > 0.005 || snap.blackoutActive));
        if (!isActive || !snap) {
            this.stopFoley();
            if (this.core && this.ctx && this.unmountTimer === null) {
                const now = this.ctx.currentTime;
                this.core.dryGain.gain.setTargetAtTime(1, now, 0.04);
                this.core.phaserWet.gain.setTargetAtTime(0, now, 0.04);
                this.core.delayWet.gain.setTargetAtTime(0, now, 0.04);
                this.core.fbGain.gain.setTargetAtTime(0, now, 0.03);
                this.core.modVca.gain.setTargetAtTime(1, now, 0.04);
                this.clearLfos();
                this.stopEarHum();
                this.stopMicroBed();
                this.activeFilterTarget = null;
                this.hub.setBarFilterHook(null);
                this.clubAudio?.setLocalFxRate(1, 1);
                this.unmountTimer = setTimeout(() => {
                    this.unmountTimer = null;
                    this.unmountCoreImmediate();
                }, 180);
            } else if (!this.core) {
                this.emitNodeCount();
            }
            return;
        }

        const ctx = this.hub.getContext();
        if (!ctx) return;
        this.cancelUnmountTimer();

        // A1 + A2: During cross-origin external streams (YT/SC/Spotify), bypass dead 9-node BarDspCore
        // and mount strictly mutually-exclusive <= 6-node atonal psychoacoustic foley on sfxBus!
        if (isExternalStream && !isGrooveboxPlaying) {
            if (this.core) {
                this.unmountCoreImmediate();
            }
            this.clearLfos();
            this.stopMicroBed();
            if (snap.blackoutActive) {
                this.stopFoley();
                if (!snap.softFx) this.startEarHum(ctx);
                else this.stopEarHum();
                const nowMs = Date.now();
                if (nowMs - this.lastHeartbeatAtMs >= 1350) {
                    this.lastHeartbeatAtMs = nowMs;
                    this.playHeartbeatPulse(ctx);
                }
            } else {
                this.stopEarHum();
                if (!this.hub.isSfxMuted && !this.hub.isMusicMuted) {
                    this.ensureFoleyForStream(ctx, snap);
                } else {
                    this.stopFoley();
                }
            }
            this.emitNodeCount();
            return;
        }

        // Switching back to WebAudio music / PO-98: tear down stream foley SYNCHRONOUSLY before mounting core!
        this.stopFoley();

        const core = this.mountCoreIfNeeded(ctx);
        if (!core) return;

        const now = ctx.currentTime;
        const nowMs = Date.now();
        const wt = snap.weights;
        const sr = ctx.sampleRate || 44100;

        // Strictly 0-node micro-bed whenever PO-98 plays in Casino!
        const wantsMicroBed =
            !isGrooveboxPlaying && (this.hub.isMusicMuted || zone !== 'casino') && !snap.blackoutActive;
        if (wantsMicroBed) {
            const bedHz = wt.lean > 0.2 ? 58 : wt.absinthe > 0.2 ? 185 : wt.lsd > 0.2 ? 130.8 : wt.nitrous > 0.2 ? 96 : 82.4;
            this.ensureMicroBed(ctx, bedHz, 0.018 * snap.overallIntensity);
        } else {
            this.stopMicroBed();
        }

        // BLACKOUT profile takes priority (evicts substance LFOs BEFORE mounting 2-node ear-hum!)
        if (snap.blackoutActive) {
            this.clearLfos();
            this.activeFilterTarget = { lpfHz: 190, lpfQ: 1.1, hpfHz: 20, hpfQ: 0.707 };
            this.hub.setBarFilterHook(() => this.activeFilterTarget);
            core.dryGain.gain.setTargetAtTime(0.75, now, 0.08);
            core.phaserWet.gain.setTargetAtTime(0, now, 0.06);
            core.delayWet.gain.setTargetAtTime(0, now, 0.06);
            core.fbGain.gain.setTargetAtTime(0, now, 0.05);
            core.modVca.gain.setTargetAtTime(0.82, now, 0.08);
            this.clubAudio?.setLocalFxRate(0.76, 0.92);

            if (!snap.softFx) {
                this.startEarHum(ctx);
            } else {
                this.stopEarHum();
            }

            if (nowMs - this.lastHeartbeatAtMs >= 1350) {
                this.lastHeartbeatAtMs = nowMs;
                this.playHeartbeatPulse(ctx);
            }
            this.emitNodeCount();
            return;
        }

        this.stopEarHum();

        // Compose filter targets (single pair of warm hub filters -> 0 extra EQ nodes!)
        let lpfHz = 20000;
        let lpfQ = 0.707;
        let hpfHz = 20;
        let hpfQ = 0.707;

        if (wt.alcohol > 0.02) {
            const alcCut = snap.alcoholTier >= 3 ? 500 : snap.alcoholTier === 2 ? 620 : 780;
            const target = 20000 * Math.pow(alcCut / 20000, wt.alcohol);
            if (target < lpfHz) { lpfHz = target; lpfQ = 1.4; }
        }
        if (wt.lean > 0.02) {
            const target = 20000 * Math.pow(1250 / 20000, wt.lean);
            if (target < lpfHz) { lpfHz = target; lpfQ = 1.25; }
        }
        if (wt.cocaine > 0.02) {
            const target = 20 * Math.pow(115 / 20, wt.cocaine);
            if (target > hpfHz) { hpfHz = target; hpfQ = 1.1; }
        }
        if (wt.nitrous > 0.02) {
            const nLpf = 20000 * Math.pow(3100 / 20000, wt.nitrous);
            const nHpf = 20 * Math.pow(180 / 20, wt.nitrous);
            if (nLpf < lpfHz) { lpfHz = nLpf; lpfQ = 2.4; }
            if (nHpf > hpfHz) { hpfHz = nHpf; hpfQ = 2.2; }
        }

        this.activeFilterTarget = { lpfHz, lpfQ, hpfHz, hpfQ };
        this.hub.setDjFilter(this.hub.getDjFilter());

        // Local deck tempo/pitch rate (procedural tracks only — NEVER touches PO-98 BPM!)
        let tempoMult = 1;
        let pitchMult = 1;
        if (wt.lean > 0.05) {
            tempoMult *= 1 + (0.78 - 1) * wt.lean;
            pitchMult *= 1 + (0.82 - 1) * wt.lean;
        } else if (wt.cocaine > 0.05) {
            tempoMult *= 1 + (1.12 - 1) * wt.cocaine;
            pitchMult *= 1 + (1.02 - 1) * wt.cocaine;
        } else if (wt.alcohol > 0.05) {
            tempoMult *= 1 + (0.95 - 1) * wt.alcohol;
        }
        this.clubAudio?.setLocalFxRate(tempoMult, pitchMult);

        // Delay, feedback (strictly <= 0.45 BIBO-stable), and phaser mix
        let delayReq = 0.025;
        let lfoDepth = 0;
        let delayWet = 0;
        let fb = 0;
        let phaserWet = 0;

        let usedSlot0 = false;
        let usedSlot1 = false;

        if (wt.lsd > 0.05) {
            const threeSixteenth = (60 / this.currentBpm) * 0.75;
            delayReq = Math.min(0.5, threeSixteenth);
            delayWet = Math.max(delayWet, 0.38 * wt.lsd);
            fb = Math.max(fb, 0.42 * wt.lsd);
            phaserWet = Math.max(phaserWet, 0.55 * wt.lsd);
            this.setLfoSlot(ctx, 0, 'lsd_ap', 0.21, 680 * wt.lsd, core.ap1.frequency);
            usedSlot0 = true;
            if (nowMs - this.lastChimeAtMs >= 3200) {
                this.lastChimeAtMs = nowMs;
                this.playAmbientChime(ctx, [587.33, 739.99, 880, 1108.73]); // D Lydian
            }
        } else if (wt.lean > 0.05) {
            delayReq = 0.42;
            delayWet = Math.max(delayWet, 0.44 * wt.lean);
            fb = Math.max(fb, 0.42 * wt.lean);
            core.fbLpf.frequency.setTargetAtTime(1400, now, 0.06);
        } else if (wt.nitrous > 0.05) {
            delayReq = 0.0095;
            lfoDepth = 0.0022 * wt.nitrous;
            delayWet = Math.max(delayWet, 0.52 * wt.nitrous);
            fb = Math.max(fb, 0.42 * wt.nitrous);
            this.setLfoSlot(ctx, 0, 'nit_flange', 1.2, lfoDepth, core.delay.delayTime);
            usedSlot0 = true;
            // 4.8 Hz wah-wah locked 2:1 to 2.4 Hz visual shockwave rings!
            this.setLfoSlot(ctx, 1, 'nit_wah', 4.8, 0.28 * wt.nitrous, core.modVca.gain);
            usedSlot1 = true;
        } else if (wt.absinthe > 0.05) {
            delayReq = 0.018;
            lfoDepth = 0.0024 * wt.absinthe;
            delayWet = Math.max(delayWet, 0.36 * wt.absinthe);
            fb = Math.max(fb, 0.28 * wt.absinthe);
            phaserWet = Math.max(phaserWet, 0.42 * wt.absinthe);
            this.setLfoSlot(ctx, 0, 'abs_vib', 1.45, lfoDepth, core.delay.delayTime);
            usedSlot0 = true;
            if (nowMs - this.lastChimeAtMs >= 3600) {
                this.lastChimeAtMs = nowMs;
                this.playAmbientChime(ctx, [369.99, 440, 554.37, 698.46]); // F#m(maj7)
            }
        } else if (wt.cocaine > 0.05) {
            delayReq = 0.014;
            delayWet = Math.max(delayWet, 0.24 * wt.cocaine);
            fb = Math.max(fb, 0.34 * wt.cocaine);
            this.setLfoSlot(ctx, 1, 'coke_pump', 2.35, 0.16 * wt.cocaine, core.modVca.gain);
            usedSlot1 = true;
        } else if (wt.alcohol > 0.05) {
            delayReq = 0.024;
            lfoDepth = 0.003 * wt.alcohol;
            delayWet = Math.max(delayWet, 0.22 * wt.alcohol);
            fb = Math.max(fb, 0.18 * wt.alcohol);
            const panParam = (core.stereoPan as StereoPannerNode).pan;
            if (panParam) {
                this.setLfoSlot(ctx, 0, 'alc_pan', 0.38, 0.45 * wt.alcohol, panParam);
                usedSlot0 = true;
            }
        }

        if (!usedSlot0) this.clearLfoSlot(0);
        if (!usedSlot1) this.clearLfoSlot(1);

        const safeDelay = computeSafeDelayBase(sr, delayReq, lfoDepth);
        core.delay.delayTime.setTargetAtTime(safeDelay, now, 0.05);
        core.fbGain.gain.setTargetAtTime(Math.min(MAX_BAR_FEEDBACK, Math.max(0, fb)), now, 0.05);
        core.delayWet.gain.setTargetAtTime(delayWet, now, 0.05);
        core.phaserWet.gain.setTargetAtTime(phaserWet, now, 0.05);
        core.dryGain.gain.setTargetAtTime(1 - Math.min(0.32, delayWet * 0.4 + phaserWet * 0.3), now, 0.05);
        if (wt.nitrous <= 0.05 && wt.cocaine <= 0.05) {
            core.modVca.gain.setTargetAtTime(1, now, 0.05);
        }
        this.emitNodeCount();
    }

    public soberUp(): void {
        this.lastSnapshot = null;
        this.sync(null, this.currentZone, this.currentBpm, this.isGrooveboxPlaying);
        this.playConsumeSfx('water');
    }

    private playTone(
        ctx: AudioContext,
        out: AudioNode,
        type: OscillatorType,
        startHz: number,
        endHz: number,
        at: number,
        dur: number,
        vol: number
    ): void {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(startHz, at);
        if (endHz !== startHz) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endHz), at + dur);
        g.gain.setValueAtTime(0.0008, at);
        g.gain.linearRampToValueAtTime(vol, at + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0008, at + dur);
        osc.connect(g);
        g.connect(out);
        osc.onended = () => {
            try { osc.disconnect(); g.disconnect(); } catch {}
        };
        osc.start(at);
        osc.stop(at + dur + 0.02);
    }

    private playHeartbeatPulse(ctx: AudioContext): void {
        if (this.hub.isSfxMuted) return;
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;
        this.playTone(ctx, out, 'sine', 66, 36, t, 0.14, 0.16);
        this.playTone(ctx, out, 'sine', 58, 34, t + 0.22, 0.16, 0.12);
    }

    private playAmbientChime(ctx: AudioContext, freqs: number[]): void {
        if (this.hub.isSfxMuted) return;
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;
        const f = freqs[Math.floor(Math.random() * freqs.length)];
        this.playTone(ctx, out, 'sine', f, f, t, 0.65, 0.035);
    }

    public playConsumeSfx(id: BarMenuActionId): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;

        if (id === 'alcohol') {
            this.playTone(ctx, out, 'sine', 1950, 2100, t, 0.08, 0.09); // ice clink 1
            this.playTone(ctx, out, 'sine', 2400, 2250, t + 0.07, 0.09, 0.07); // ice clink 2
            this.playTone(ctx, out, 'triangle', 320, 140, t + 0.16, 0.18, 0.1); // gulp
        } else if (id === 'cocaine') {
            this.playTone(ctx, out, 'triangle', 1200, 300, t, 0.04, 0.1); // card tap
            this.playTone(ctx, out, 'sawtooth', 420, 1850, t + 0.12, 0.16, 0.08); // neon zip
            this.playTone(ctx, out, 'sine', 72, 42, t + 0.3, 0.12, 0.16); // heartbeat
        } else if (id === 'lsd') {
            [523.25, 659.25, 739.99, 987.77].forEach((hz, i) => {
                this.playTone(ctx, out, 'sine', hz, hz * 1.01, t + i * 0.06, 0.48, 0.06);
            });
        } else if (id === 'lean') {
            this.playTone(ctx, out, 'sine', 260, 110, t, 0.32, 0.12); // thick pour
            this.playTone(ctx, out, 'triangle', 165, 82, t + 0.18, 0.38, 0.09); // sub sigh
        } else if (id === 'nitrous') {
            this.playTone(ctx, out, 'sawtooth', 980, 240, t, 0.22, 0.07); // hiss/squeak
            this.playTone(ctx, out, 'sine', 180, 620, t + 0.14, 0.3, 0.09); // whoosh
        } else if (id === 'absinthe') {
            this.playTone(ctx, out, 'sine', 2780, 2760, t, 0.18, 0.08); // silver spoon clink
            this.playTone(ctx, out, 'sine', 1480, 1108, t + 0.14, 0.24, 0.05); // louche drop
        } else if (id === 'water') {
            [523.25, 659.25, 783.99, 1174.66].forEach((hz, i) => {
                this.playTone(ctx, out, 'sine', hz, hz, t + i * 0.035, 0.32, 0.06); // Cmaj9 clarity
            });
        }
    }

    /** Staggered comedic retch/splat SFX strictly <= 4 simultaneous transient nodes. */
    public playPukeSfx(): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        this.hub.pulseMusicDuck(450, 0.28);
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;

        const buf = this.ensureNoiseBuffer(ctx);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(480, t);
        bp.frequency.exponentialRampToValueAtTime(210, t + 0.42);
        bp.Q.value = 3.2;
        bp.connect(out);

        const gn = ctx.createGain();
        gn.gain.setValueAtTime(0.001, t);
        gn.gain.linearRampToValueAtTime(0.22, t + 0.04);
        gn.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
        gn.connect(bp);

        this.pukeNodesActive = Math.min(4, buf ? 3 : 3);
        this.emitNodeCount();

        if (buf) {
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(gn);
            src.onended = () => {
                this.pukeNodesActive = 0;
                try { src.disconnect(); gn.disconnect(); bp.disconnect(); } catch {}
                this.emitNodeCount();
            };
            src.start(t, 0, 0.45);
        } else {
            const osc = ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(140, t);
            osc.frequency.exponentialRampToValueAtTime(62, t + 0.42);
            osc.connect(gn);
            osc.onended = () => {
                this.pukeNodesActive = 0;
                try { osc.disconnect(); gn.disconnect(); bp.disconnect(); } catch {}
                this.emitNodeCount();
            };
            osc.start(t);
            osc.stop(t + 0.45);
        }
    }

    public playBlackoutSfx(): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        this.playTone(ctx, this.hub.sfxBus || ctx.destination, 'sine', 135, 32, ctx.currentTime, 0.42, 0.24);
    }

    public playWakeSfx(): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;
        this.playTone(ctx, out, 'sine', 392, 523.25, t, 0.28, 0.08);
        this.playTone(ctx, out, 'sine', 659.25, 783.99, t + 0.1, 0.36, 0.07);
    }

    public playHiccupSfx(): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        this.playTone(ctx, this.hub.sfxBus || ctx.destination, 'triangle', 260, 520, ctx.currentTime, 0.09, 0.09);
    }

    public playCheersSfx(): void {
        if (this.hub.isSfxMuted) return;
        const ctx = this.hub.getContext();
        if (!ctx) return;
        const out = this.hub.sfxBus || ctx.destination;
        const t = ctx.currentTime;
        this.playTone(ctx, out, 'sine', 2217, 2210, t, 0.22, 0.08);
        this.playTone(ctx, out, 'sine', 2637, 2630, t + 0.04, 0.26, 0.06);
    }

    public dispose(): void {
        this.cancelUnmountTimer();
        this.unmountCoreImmediate();
        if (typeof document !== 'undefined' && this.visibilityHandler) {
            document.removeEventListener('visibilitychange', this.visibilityHandler);
            this.visibilityHandler = null;
        }
        this.lastSnapshot = null;
        this.noiseBuffer = null;
        this.foleyNoiseBuffer = null;
        this.ctx = null;
    }
}
