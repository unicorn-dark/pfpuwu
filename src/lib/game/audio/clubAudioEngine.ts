// src/lib/game/audio/clubAudioEngine.ts
/**
 * High-craft sample-accurate lookahead Club Neon audio engine & 6-pad soundboard.
 * Strictly shares the single AudioContext inside `audioHub.ts`:
 * - Music routed to `audioHub.musicBus` (through DJ filter + FFT analyser + voice ducking)
 * - Soundboard pads & vinyl scratch routed to `audioHub.sfxBus`
 * - Supports optional drop-in curated audio files in `static/assets/audio/` via `CURATED_TRACK_URLS`
 */

import { DJ_TRACKS, type DJTrack } from '$lib/game/activities/miniGames';
import { clampTempoRatio, type ClubPadId } from '$lib/game/activities/clubNeon';
import { audioHub } from './audioHub';

/**
 * Optional drop-in curated CC0 `.mp3`/`.m4a` override URLs (keyed by DJTrack.id).
 * Left empty by default so zero 404 requests fire when files aren't staged yet.
 */
export const CURATED_TRACK_URLS: Partial<Record<number, string>> = {};

const SCHEDULER_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;

export class ClubAudioEngine {
    private ctx: AudioContext | null = null;
    private noiseBuffer: AudioBuffer | null = null;
    private schedulerTimer: number | null = null;
    private nextStepTime = 0;
    private stepIdx = 0;
    private barCount = 0;

    private activeTrack: DJTrack = DJ_TRACKS[0];
    private currentTrackId = DJ_TRACKS[0].id;
    private tempoRatio = 1;
    private fxTempoMult = 1;
    private fxPitchMult = 1;
    private musicMuted = false;
    private playing = false;

    // Optional curated <audio> element hook
    private mediaEl: HTMLAudioElement | null = null;
    private mediaSource: MediaElementAudioSourceNode | null = null;
    private usingCuratedAudio = false;
    private playGen = 0;

    /** Fired at the end of every 4/4 bar (useful for auto-advancing the DJ queue). */
    public onBarCompleted: ((barCount: number) => void) | null = null;

    private ensureContext(): AudioContext | null {
        const shared = audioHub.getContext();
        if (!shared) return null;
        if (this.ctx !== shared) {
            this.ctx = shared;
            this.noiseBuffer = null;
            this.mediaSource = null;
        }
        return this.ctx;
    }

    private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
        if (this.noiseBuffer) return this.noiseBuffer;
        if (typeof ctx.createBuffer !== 'function') return null;
        const len = Math.max(1, Math.floor(ctx.sampleRate * 1.0));
        const buf = ctx.createBuffer(2, len, ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
            const data = buf.getChannelData(ch);
            for (let i = 0; i < len; i++) {
                data[i] = Math.random() * 2 - 1;
            }
        }
        this.noiseBuffer = buf;
        return buf;
    }

    public isPlaying(): boolean {
        return this.playing;
    }

    public getCurrentTrackId(): number {
        return this.currentTrackId;
    }

    public getTempoRatio(): number {
        return this.tempoRatio;
    }

    public getEffectiveBpm(): number {
        return Math.max(42, Math.round(this.activeTrack.bpm * this.tempoRatio * this.fxTempoMult));
    }

    public setLocalFxRate(tempoMult: number, pitchMult: number): void {
        const ct = Number.isFinite(tempoMult) ? Math.max(0.65, Math.min(1.35, tempoMult)) : 1;
        const cp = Number.isFinite(pitchMult) ? Math.max(0.65, Math.min(1.35, pitchMult)) : 1;
        this.fxTempoMult = ct;
        this.fxPitchMult = cp;
    }

    public getLocalFxRate(): { tempoMult: number; pitchMult: number } {
        return { tempoMult: this.fxTempoMult, pitchMult: this.fxPitchMult };
    }

    public setTempoRatio(ratio: number): void {
        this.tempoRatio = clampTempoRatio(ratio);
        if (this.mediaEl && this.usingCuratedAudio) {
            try {
                this.mediaEl.playbackRate = this.tempoRatio;
            } catch {}
        }
    }

    private autoDisconnect(src: AudioScheduledSourceNode, nodes: AudioNode[]): void {
        src.onended = () => {
            for (const n of nodes) {
                try {
                    n.disconnect();
                } catch {}
            }
        };
    }

    public setMusicMute(muted: boolean): void {
        this.musicMuted = muted;
        audioHub.setMusicMuted(muted);
        if (muted) {
            this.stop();
        }
    }

    public playTrack(trackId: number): void {
        const track = DJ_TRACKS.find((t) => t.id === trackId) || DJ_TRACKS[0];
        this.activeTrack = track;
        this.currentTrackId = track.id;
        this.stop();

        if (this.musicMuted || typeof window === 'undefined') return;

        const ctx = this.ensureContext();
        if (!ctx) return;
        audioHub.unlock();

        this.playing = true;
        this.stepIdx = 0;
        this.barCount = 0;
        const myGen = ++this.playGen;

        // Check optional curated audio override first
        const curatedUrl = CURATED_TRACK_URLS[track.id];
        if (curatedUrl) {
            this.tryPlayCurated(ctx, curatedUrl, myGen);
            return;
        }

        this.startLookaheadScheduler(ctx);
    }

    private tryPlayCurated(ctx: AudioContext, url: string, myGen: number): void {
        try {
            if (!this.mediaEl) {
                this.mediaEl = new Audio();
                this.mediaEl.crossOrigin = 'anonymous';
                this.mediaEl.loop = true;
            }
            if (!this.mediaSource && typeof ctx.createMediaElementSource === 'function') {
                this.mediaSource = ctx.createMediaElementSource(this.mediaEl);
                const out = audioHub.musicBus || ctx.destination;
                this.mediaSource.connect(out);
            }
            this.mediaEl.src = url;
            this.mediaEl.playbackRate = this.tempoRatio;
            this.usingCuratedAudio = true;
            this.mediaEl.play().catch(() => {
                // Ignore stale promise rejection after subsequent stop/playTrack
                if (this.playGen !== myGen) return;
                this.usingCuratedAudio = false;
                if (this.playing && !this.musicMuted) {
                    this.startLookaheadScheduler(ctx);
                }
            });
        } catch {
            if (this.playGen !== myGen) return;
            this.usingCuratedAudio = false;
            this.startLookaheadScheduler(ctx);
        }
    }

    private startLookaheadScheduler(ctx: AudioContext): void {
        if (this.schedulerTimer !== null) {
            window.clearInterval(this.schedulerTimer);
        }
        this.nextStepTime = ctx.currentTime + 0.04;
        this.schedulerTimer = window.setInterval(() => {
            this.schedulePendingSteps();
        }, SCHEDULER_INTERVAL_MS);
    }

    public stop(): void {
        this.playGen++;
        this.playing = false;
        if (this.schedulerTimer !== null) {
            window.clearInterval(this.schedulerTimer);
            this.schedulerTimer = null;
        }
        if (this.mediaEl && this.usingCuratedAudio) {
            try {
                this.mediaEl.pause();
            } catch {}
            this.usingCuratedAudio = false;
        }
    }

    private schedulePendingSteps(): void {
        if (!this.playing || this.musicMuted) return;
        const ctx = this.ctx;
        if (!ctx || (ctx.state as string) !== 'running') return;
        const out = audioHub.musicBus;
        if (!out) return;

        // Avoid scheduling a storm after background tab freeze
        if (this.nextStepTime < ctx.currentTime - 0.15) {
            this.nextStepTime = ctx.currentTime + 0.03;
        }

        while (this.nextStepTime < ctx.currentTime + LOOKAHEAD_SEC) {
            const effBpm = Math.max(42, this.activeTrack.bpm * this.tempoRatio * this.fxTempoMult);
            const sixteenthSec = 60 / effBpm / 4;
            this.scheduleSixteenth(ctx, out, this.activeTrack, this.stepIdx, this.nextStepTime, sixteenthSec);

            this.nextStepTime += sixteenthSec;
            this.stepIdx++;

            if (this.stepIdx % 16 === 0) {
                this.barCount++;
                this.onBarCompleted?.(this.barCount);
            }
        }
    }

    private scheduleSixteenth(
        ctx: AudioContext,
        out: AudioNode,
        track: DJTrack,
        sixteenth: number,
        at: number,
        stepDur: number
    ): void {
        const isEighth = sixteenth % 2 === 0;
        const eighthIdx = Math.floor(sixteenth / 2);
        const barStep16 = sixteenth % 16;
        const barStep8 = eighthIdx % 8;

        // Apply slight Lo-Fi swing feel on odd 16th/8th subdivisions
        const swingOffset =
            track.drumPattern === 'lofi_swing' && !isEighth ? stepDur * 0.22 : 0;
        const t = at + swingOffset;

        // 1. AMBIENT / FOREST / CLASSICAL CHORDS & ARPS
        if (track.genre === 'Ambient') {
            if (isEighth) {
                const noteFreq = track.notes[eighthIdx % track.notes.length];
                if (noteFreq > 0) {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = track.wave;
                    osc.frequency.setValueAtTime(noteFreq * this.fxPitchMult, t);
                    gain.gain.setValueAtTime(0.0008, t);
                    gain.gain.linearRampToValueAtTime(0.038, t + 0.035);
                    gain.gain.exponentialRampToValueAtTime(0.0006, t + 0.72);
                    osc.connect(gain);
                    gain.connect(out);
                    this.autoDisconnect(osc, [osc, gain]);
                    osc.start(t);
                    osc.stop(t + 0.76);
                }
                if (eighthIdx % 4 === 0) {
                    const bassFreq = track.bassNotes[Math.floor(eighthIdx / 2) % track.bassNotes.length];
                    this.playWarmPad(ctx, out, t, bassFreq * 2 * this.fxPitchMult, 1.35, 0.024);
                }
            }
            return;
        }

        // 2. POLYPHONIC CHORDS / STABS
        if (isEighth && track.chords && track.chords.length > 0) {
            const triggerChord =
                track.genre === 'House'
                    ? barStep8 % 2 === 1
                    : track.genre === 'Lo-Fi'
                      ? barStep8 === 0 || barStep8 === 3
                      : barStep8 === 0 || barStep8 === 4;

            if (triggerChord) {
                const chord = track.chords[Math.floor(eighthIdx / 4) % track.chords.length];
                const filter = ctx.createBiquadFilter();
                filter.type = 'lowpass';
                const baseCut = track.filterCutoff || 1800;
                filter.frequency.setValueAtTime(
                    track.genre === 'House' ? baseCut * (0.75 + 0.35 * Math.sin(eighthIdx * 0.45)) : baseCut,
                    t
                );
                filter.Q.setValueAtTime(track.genre === 'House' ? 2.2 : 0.9, t);
                filter.connect(out);

                const dur = track.genre === 'House' ? 0.16 : track.genre === 'Lo-Fi' ? 0.56 : 0.42;
                const vol = track.genre === 'Lo-Fi' ? 0.024 : 0.017;

                let remaining = chord.length;
                for (const freq of chord) {
                    const osc = ctx.createOscillator();
                    const g = ctx.createGain();
                    osc.type = track.genre === 'Lo-Fi' ? 'triangle' : 'sawtooth';
                    osc.frequency.setValueAtTime(freq * this.fxPitchMult, t);
                    g.gain.setValueAtTime(0.0008, t);
                    g.gain.linearRampToValueAtTime(vol, t + 0.012);
                    g.gain.exponentialRampToValueAtTime(0.0006, t + dur);
                    osc.connect(g);
                    g.connect(filter);
                    osc.onended = () => {
                        try { osc.disconnect(); g.disconnect(); } catch {}
                        remaining--;
                        if (remaining === 0) {
                            try { filter.disconnect(); } catch {}
                        }
                    };
                    osc.start(t);
                    osc.stop(t + dur + 0.03);
                }
            }
        }

        // 3. LEAD / TB-303 ACID / ARPEGGIO
        if (isEighth) {
            const noteFreq = track.notes[eighthIdx % track.notes.length];
            if (noteFreq > 0) {
                const filter = ctx.createBiquadFilter();
                filter.type = 'lowpass';
                if (track.genre === 'Techno') {
                    filter.Q.setValueAtTime(10.5, t);
                    filter.frequency.setValueAtTime(barStep8 % 3 === 0 ? 3100 : 1050, t);
                    filter.frequency.exponentialRampToValueAtTime(240, t + 0.16);
                } else {
                    filter.frequency.setValueAtTime(track.filterCutoff || 2600, t);
                }
                filter.connect(out);

                const accent = barStep8 % 4 === 0 ? 1.18 : 0.92;
                const vol =
                    (track.genre === 'Classical'
                        ? 0.044
                        : track.genre === 'Lo-Fi'
                          ? 0.028
                          : 0.035) * accent;
                const dur =
                    track.genre === 'Synthwave' || track.genre === 'Classical'
                        ? 0.28
                        : track.genre === 'Chiptune'
                          ? 0.11
                          : 0.18;

                let remaining = track.detuneCents ? 2 : 1;
                const onLeadEnded = (o: OscillatorNode, gn: GainNode) => {
                    try { o.disconnect(); gn.disconnect(); } catch {}
                    remaining--;
                    if (remaining === 0) {
                        try { filter.disconnect(); } catch {}
                    }
                };

                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = track.wave;
                osc.frequency.setValueAtTime(noteFreq, t);
                g.gain.setValueAtTime(0.0008, t);
                g.gain.linearRampToValueAtTime(vol, t + 0.002);
                g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
                osc.connect(g);
                g.connect(filter);
                osc.onended = () => onLeadEnded(osc, g);
                osc.start(t);
                osc.stop(t + dur + 0.02);

                if (track.detuneCents) {
                    const osc2 = ctx.createOscillator();
                    const g2 = ctx.createGain();
                    osc2.type = track.wave;
                    osc2.frequency.setValueAtTime(noteFreq, t);
                    osc2.detune.setValueAtTime(track.detuneCents, t);
                    g2.gain.setValueAtTime(0.0008, t);
                    g2.gain.linearRampToValueAtTime(vol * 0.65, t + 0.002);
                    g2.gain.exponentialRampToValueAtTime(0.0008, t + dur);
                    osc2.connect(g2);
                    g2.connect(filter);
                    osc2.onended = () => onLeadEnded(osc2, g2);
                    osc2.start(t);
                    osc2.stop(t + dur + 0.02);
                }
            }
        }

        // 4. SUB-BASS & ROLLING OCTAVE BASS
        const bassTrigger =
            track.genre === 'Synthwave' || track.genre === 'Techno' || track.genre === 'Chiptune'
                ? isEighth
                : isEighth && eighthIdx % 2 === 0;
        if (bassTrigger) {
            const rawBass = track.bassNotes[Math.floor(eighthIdx / 2) % track.bassNotes.length];
            if (rawBass > 0) {
                const freq =
                    track.genre === 'Synthwave' && eighthIdx % 2 === 1 ? rawBass * 2 : rawBass;
                const bass = ctx.createOscillator();
                const bf = ctx.createBiquadFilter();
                const bg = ctx.createGain();
                bass.type = track.bassWave;
                bass.frequency.setValueAtTime(freq * this.fxPitchMult, t);
                bf.type = 'lowpass';
                bf.frequency.setValueAtTime(track.genre === 'DnB' ? 380 : 720, t);
                const dur = track.genre === 'DnB' ? 0.3 : 0.2;
                bg.gain.setValueAtTime(0.0008, t);
                bg.gain.linearRampToValueAtTime(0.068, t + 0.002);
                bg.gain.exponentialRampToValueAtTime(0.0008, t + dur);
                bass.connect(bf);
                bf.connect(bg);
                bg.connect(out);
                this.autoDisconnect(bass, [bass, bf, bg]);
                bass.start(t);
                bass.stop(t + dur + 0.02);
            }
        }

        // 5. NOISE-BASED 909/808 DRUM GROOVES
        const dp = track.drumPattern;
        if (dp === 'none') return;

        if (dp === 'four_floor') {
            if (barStep16 % 4 === 0) this.playKick(ctx, out, t, 145, 36, 0.24, 0.16);
            if (barStep16 === 4 || barStep16 === 12) this.playClapOrSnare(ctx, out, t, 0.09, 0.14);
            if (barStep16 % 4 === 2) this.playHat(ctx, out, t, 0.055, 0.11, 7200);
            else if (barStep16 % 2 === 1) this.playHat(ctx, out, t, 0.02, 0.035, 9200);
        } else if (dp === 'techno') {
            if (barStep16 % 4 === 0) this.playKick(ctx, out, t, 165, 32, 0.28, 0.2);
            if (barStep16 % 4 === 2) this.playHat(ctx, out, t, 0.065, 0.095, 6800);
            else this.playHat(ctx, out, t, 0.022, 0.028, 9800);
            if (barStep16 === 12) this.playClapOrSnare(ctx, out, t, 0.08, 0.11);
        } else if (dp === 'synthwave') {
            if (barStep16 === 0 || barStep16 === 8) this.playKick(ctx, out, t, 132, 34, 0.25, 0.18);
            if (barStep16 === 4 || barStep16 === 12) this.playClapOrSnare(ctx, out, t, 0.13, 0.24);
            if (isEighth) this.playHat(ctx, out, t, 0.028, 0.045, 7600);
        } else if (dp === 'lofi_swing') {
            if (barStep16 === 0 || barStep16 === 7 || barStep16 === 10) {
                this.playKick(ctx, out, t, 108, 38, 0.2, 0.14);
            }
            if (barStep16 === 4 || barStep16 === 12) this.playClapOrSnare(ctx, out, t, 0.075, 0.11);
            if (isEighth) this.playHat(ctx, out, t, 0.022, 0.04, 4800);
        } else if (dp === 'dnb_break') {
            if (barStep16 === 0 || barStep16 === 10) this.playKick(ctx, out, t, 145, 42, 0.22, 0.14);
            if (barStep16 === 4 || barStep16 === 12 || barStep16 === 14) {
                this.playClapOrSnare(ctx, out, t, barStep16 === 14 ? 0.05 : 0.11, 0.1);
            }
            this.playHat(ctx, out, t, isEighth ? 0.032 : 0.016, 0.035, 8600);
        } else if (dp === 'chiptune') {
            if (barStep16 % 4 === 0) this.playKick(ctx, out, t, 150, 48, 0.16, 0.09);
            if (barStep16 === 4 || barStep16 === 12) this.playClapOrSnare(ctx, out, t, 0.06, 0.08);
        }
    }

    private playWarmPad(
        ctx: AudioContext,
        out: AudioNode,
        t: number,
        freq: number,
        dur: number,
        vol: number
    ): void {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.16);
        g.gain.exponentialRampToValueAtTime(0.0006, t + dur);
        osc.connect(g);
        g.connect(out);
        this.autoDisconnect(osc, [osc, g]);
        osc.start(t);
        osc.stop(t + dur + 0.03);
    }

    private playKick(
        ctx: AudioContext,
        out: AudioNode,
        t: number,
        startFreq: number,
        endFreq: number,
        vol: number,
        dur: number
    ): void {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(startFreq, t);
        osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur * 0.72);
        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
        osc.connect(g);
        g.connect(out);
        this.autoDisconnect(osc, [osc, g]);
        osc.start(t);
        osc.stop(t + dur + 0.02);

        // Subtle beater click
        const click = ctx.createOscillator();
        const cg = ctx.createGain();
        click.type = 'triangle';
        click.frequency.setValueAtTime(1100, t);
        click.frequency.exponentialRampToValueAtTime(180, t + 0.014);
        cg.gain.setValueAtTime(0.0008, t);
        cg.gain.linearRampToValueAtTime(vol * 0.25, t + 0.0015);
        cg.gain.exponentialRampToValueAtTime(0.0008, t + 0.016);
        click.connect(cg);
        cg.connect(out);
        this.autoDisconnect(click, [click, cg]);
        click.start(t);
        click.stop(t + 0.02);
    }

    private playNoiseBurst(
        ctx: AudioContext,
        out: AudioNode,
        t: number,
        dur: number,
        filterType: BiquadFilterType,
        freq: number,
        q: number,
        vol: number
    ): void {
        const buf = this.ensureNoiseBuffer(ctx);
        if (!buf) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.setValueAtTime(freq, t);
        filter.Q.setValueAtTime(q, t);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
        src.connect(filter);
        filter.connect(g);
        g.connect(out);
        this.autoDisconnect(src, [src, filter, g]);
        src.start(t);
        src.stop(t + dur + 0.02);
    }

    private playClapOrSnare(
        ctx: AudioContext,
        out: AudioNode,
        t: number,
        vol: number,
        dur: number
    ): void {
        this.playNoiseBurst(ctx, out, t, dur, 'bandpass', 1850, 1.3, vol);
        const body = ctx.createOscillator();
        const bg = ctx.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(215, t);
        body.frequency.exponentialRampToValueAtTime(98, t + 0.07);
        bg.gain.setValueAtTime(0.0008, t);
        bg.gain.linearRampToValueAtTime(vol * 0.55, t + 0.002);
        bg.gain.exponentialRampToValueAtTime(0.0008, t + 0.08);
        body.connect(bg);
        bg.connect(out);
        this.autoDisconnect(body, [body, bg]);
        body.start(t);
        body.stop(t + 0.09);
    }

    private playHat(
        ctx: AudioContext,
        out: AudioNode,
        t: number,
        vol: number,
        dur: number,
        freq: number
    ): void {
        this.playNoiseBurst(ctx, out, t, dur, 'highpass', freq, 0.8, vol);
    }

    /**
     * 6 interactive Club Neon DJ Soundboard Pads routed to `audioHub.sfxBus`.
     */
    public triggerPad(padId: ClubPadId): void {
        const ctx = this.ensureContext();
        if (!ctx || audioHub.isSfxMuted) return;
        audioHub.unlock();
        const out = audioHub.sfxBus || ctx.destination;
        const t = ctx.currentTime;

        if (padId === 'airhorn') {
            const offsets = [0, 0.14, 0.28];
            const chord = [466.16, 587.33, 698.46];
            for (const off of offsets) {
                const dur = off === 0.28 ? 0.52 : 0.12;
                const f = ctx.createBiquadFilter();
                f.type = 'lowpass';
                f.frequency.setValueAtTime(3400, t + off);
                f.frequency.exponentialRampToValueAtTime(1400, t + off + dur);
                f.connect(out);
                let remaining = chord.length;
                for (const freq of chord) {
                    const osc = ctx.createOscillator();
                    const g = ctx.createGain();
                    osc.type = 'sawtooth';
                    osc.frequency.setValueAtTime(freq, t + off);
                    g.gain.setValueAtTime(0.001, t + off);
                    g.gain.linearRampToValueAtTime(0.065, t + off + 0.01);
                    g.gain.exponentialRampToValueAtTime(0.001, t + off + dur);
                    osc.connect(g);
                    g.connect(f);
                    osc.onended = () => {
                        try { osc.disconnect(); g.disconnect(); } catch {}
                        remaining--;
                        if (remaining === 0) {
                            try { f.disconnect(); } catch {}
                        }
                    };
                    osc.start(t + off);
                    osc.stop(t + off + dur + 0.02);
                }
            }
            return;
        }

        if (padId === 'drop') {
            const sub = ctx.createOscillator();
            const g = ctx.createGain();
            sub.type = 'sine';
            sub.frequency.setValueAtTime(145, t);
            sub.frequency.exponentialRampToValueAtTime(26, t + 0.65);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.32, t + 0.003);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.72);
            sub.connect(g);
            g.connect(out);
            this.autoDisconnect(sub, [sub, g]);
            sub.start(t);
            sub.stop(t + 0.76);
            this.playNoiseBurst(ctx, out, t, 0.45, 'lowpass', 900, 1.5, 0.18);
            audioHub.pulseMusicDuck(220, 0.18);
            return;
        }

        if (padId === 'laser') {
            [0, 0.09, 0.18].forEach((off) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(2600, t + off);
                osc.frequency.exponentialRampToValueAtTime(180, t + off + 0.085);
                g.gain.setValueAtTime(0.001, t + off);
                g.gain.linearRampToValueAtTime(0.11, t + off + 0.002);
                g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.09);
                osc.connect(g);
                g.connect(out);
                this.autoDisconnect(osc, [osc, g]);
                osc.start(t + off);
                osc.stop(t + off + 0.1);
            });
            return;
        }

        if (padId === 'rewind') {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(220, t);
            osc.frequency.exponentialRampToValueAtTime(1650, t + 0.16);
            osc.frequency.exponentialRampToValueAtTime(140, t + 0.42);
            g.gain.setValueAtTime(0.001, t);
            g.gain.linearRampToValueAtTime(0.12, t + 0.003);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
            osc.connect(g);
            g.connect(out);
            this.autoDisconnect(osc, [osc, g]);
            osc.start(t);
            osc.stop(t + 0.48);
            this.playNoiseBurst(ctx, out, t, 0.36, 'bandpass', 2200, 2.2, 0.14);
            audioHub.pulseMusicDuck(280, 0.12);
            return;
        }

        if (padId === 'crowd') {
            this.playNoiseBurst(ctx, out, t, 0.58, 'bandpass', 1200, 1.8, 0.16);
            this.playNoiseBurst(ctx, out, t + 0.04, 0.46, 'bandpass', 2400, 2.0, 0.09);
            [329.63, 392.0, 493.88].forEach((freq) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(freq, t);
                g.gain.setValueAtTime(0.001, t);
                g.gain.linearRampToValueAtTime(0.04, t + 0.06);
                g.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
                osc.connect(g);
                g.connect(out);
                this.autoDisconnect(osc, [osc, g]);
                osc.start(t);
                osc.stop(t + 0.55);
            });
            return;
        }

        if (padId === 'clap') {
            [0, 0.012, 0.024].forEach((off) => {
                this.playNoiseBurst(ctx, out, t + off, 0.04, 'bandpass', 1950, 1.4, 0.16);
            });
            this.playNoiseBurst(ctx, out, t + 0.028, 0.2, 'bandpass', 1600, 1.1, 0.14);
        }
    }

    /** Tactile vinyl scratch / platter flick sound + micro duck on the music bus. */
    public triggerVinylScratch(): void {
        const ctx = this.ensureContext();
        if (!ctx || audioHub.isSfxMuted) return;
        audioHub.unlock();
        const out = audioHub.sfxBus || ctx.destination;
        const t = ctx.currentTime;

        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(480, t);
        osc.frequency.exponentialRampToValueAtTime(1400, t + 0.045);
        osc.frequency.exponentialRampToValueAtTime(220, t + 0.11);
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.11, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
        osc.connect(g);
        g.connect(out);
        this.autoDisconnect(osc, [osc, g]);
        osc.start(t);
        osc.stop(t + 0.14);

        this.playNoiseBurst(ctx, out, t, 0.11, 'bandpass', 2600, 3.2, 0.12);
        audioHub.pulseMusicDuck(120, 0.22);
    }
}

export const clubAudio = new ClubAudioEngine();
