// src/lib/game/audio/audioHub.ts
/**
 * Single shared Web Audio AudioContext singleton & sub-bus mixer for the entire app.
 * Prevents hitting iOS Safari's 4-AudioContext hardware cap and provides:
 * - Separate Music / SFX / UI buses (muting music never kills game/UI SFX)
 * - Smooth PTT voice auto-ducking on the music bus
 * - Shared DynamicsCompressorNode limiter
 */

export class AudioHub {
    private ctx: AudioContext | null = null;
    private masterGain: GainNode | null = null;
    private compressor: DynamicsCompressorNode | null = null;
    private musicGain: GainNode | null = null;
    private djFilter: BiquadFilterNode | null = null;
    private musicAnalyser: AnalyserNode | null = null;
    private fftBins = new Uint8Array(32);
    private voiceDuckGain: GainNode | null = null;
    private sfxGain: GainNode | null = null;
    private uiGain: GainNode | null = null;

    private _musicMuted = false;
    private _sfxMuted = false;
    private _masterVolume = 1;
    private _djFilterNorm = 0;
    private _isVoiceDucking = false;
    private unlockBound = false;

    public get isMusicMuted(): boolean {
        return this._musicMuted;
    }

    public get isSfxMuted(): boolean {
        return this._sfxMuted;
    }

    public get musicBus(): AudioNode | null {
        this.ensureGraph();
        return this.musicGain;
    }

    public get sfxBus(): AudioNode | null {
        this.ensureGraph();
        return this.sfxGain;
    }

    public get uiBus(): AudioNode | null {
        this.ensureGraph();
        return this.uiGain;
    }

    public getContext(): AudioContext | null {
        return this.ensureGraph();
    }

    private bindGestureUnlock() {
        if (this.unlockBound || typeof window === 'undefined') return;
        this.unlockBound = true;
        const onGesture = () => {
            this.unlock();
            if (this.ctx && this.ctx.state === 'running') {
                window.removeEventListener('pointerdown', onGesture, true);
                window.removeEventListener('keydown', onGesture, true);
            }
        };
        window.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
        window.addEventListener('keydown', onGesture, { capture: true, passive: true });
    }

    private ensureGraph(): AudioContext | null {
        if (typeof window === 'undefined') return null;
        this.bindGestureUnlock();

        if (!this.ctx) {
            const Ctx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            if (!Ctx) return null;

            this.ctx = new Ctx();

            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.value = this._masterVolume;

            this.compressor = this.ctx.createDynamicsCompressor();
            this.compressor.threshold.setValueAtTime(-16, this.ctx.currentTime);
            this.compressor.knee.setValueAtTime(12, this.ctx.currentTime);
            this.compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
            this.compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
            this.compressor.release.setValueAtTime(0.12, this.ctx.currentTime);

            this.voiceDuckGain = this.ctx.createGain();
            this.voiceDuckGain.gain.value = this._isVoiceDucking ? 0.25 : 1.0;

            this.musicGain = this.ctx.createGain();
            this.musicGain.gain.value = this._musicMuted ? 0 : 1;

            if (typeof this.ctx.createBiquadFilter === 'function') {
                this.djFilter = this.ctx.createBiquadFilter();
                this.djFilter.type = 'allpass';
                this.djFilter.frequency.value = 1000;
                this.djFilter.Q.value = 0.7;
            }

            if (typeof this.ctx.createAnalyser === 'function') {
                this.musicAnalyser = this.ctx.createAnalyser();
                this.musicAnalyser.fftSize = 64;
                this.musicAnalyser.smoothingTimeConstant = 0.78;
                this.fftBins = new Uint8Array(this.musicAnalyser.frequencyBinCount);
            }

            this.sfxGain = this.ctx.createGain();
            this.sfxGain.gain.value = this._sfxMuted ? 0 : 1;

            this.uiGain = this.ctx.createGain();
            this.uiGain.gain.value = 1;

            // Signal graph:
            // musicGain -> djFilter -> musicAnalyser -> voiceDuckGain -> compressor -> masterGain -> destination
            // sfxGain   -> compressor
            // uiGain    -> compressor
            let musicTail: AudioNode = this.musicGain;
            if (this.djFilter) {
                musicTail.connect(this.djFilter);
                musicTail = this.djFilter;
            }
            if (this.musicAnalyser) {
                musicTail.connect(this.musicAnalyser);
                musicTail = this.musicAnalyser;
            }
            musicTail.connect(this.voiceDuckGain);
            this.voiceDuckGain.connect(this.compressor);
            this.sfxGain.connect(this.compressor);
            this.uiGain.connect(this.compressor);
            this.compressor.connect(this.masterGain);
            this.masterGain.connect(this.ctx.destination);

            if (this._djFilterNorm !== 0) {
                this.applyDjFilterNode(this._djFilterNorm);
            }
        }

        return this.ctx;
    }

    public unlock(): void {
        const ctx = this.ensureGraph();
        if (ctx && ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
    }

    public setMasterVolume(vol: number): void {
        this._masterVolume = Math.max(0, Math.min(1, vol));
        if (this.masterGain && this.ctx) {
            this.masterGain.gain.setTargetAtTime(this._masterVolume, this.ctx.currentTime, 0.015);
        }
    }

    public setMusicMuted(muted: boolean): void {
        this._musicMuted = muted;
        if (this.musicGain && this.ctx) {
            this.musicGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.025);
        }
    }

    public setSfxMuted(muted: boolean): void {
        this._sfxMuted = muted;
        if (this.sfxGain && this.ctx) {
            this.sfxGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.015);
        }
    }

    public setVoiceDucking(active: boolean): void {
        if (this._isVoiceDucking === active) return;
        this._isVoiceDucking = active;
        if (this.voiceDuckGain && this.ctx) {
            const target = active ? 0.25 : 1.0;
            const timeConst = active ? 0.08 : 0.35;
            this.voiceDuckGain.gain.setTargetAtTime(target, this.ctx.currentTime, timeConst);
        }
    }

    private applyDjFilterNode(norm: number): void {
        if (!this.djFilter || !this.ctx) return;
        const now = this.ctx.currentTime;
        if (Math.abs(norm) < 0.04) {
            this.djFilter.type = 'allpass';
            this.djFilter.Q.setTargetAtTime(0.7, now, 0.02);
            return;
        }
        if (norm < 0) {
            const t = Math.abs(norm); // 0..1
            const freq = 14000 * Math.pow(220 / 14000, t);
            this.djFilter.type = 'lowpass';
            this.djFilter.Q.setTargetAtTime(2.6, now, 0.02);
            this.djFilter.frequency.setTargetAtTime(freq, now, 0.025);
        } else {
            const t = norm; // 0..1
            const freq = 70 * Math.pow(3800 / 70, t);
            this.djFilter.type = 'highpass';
            this.djFilter.Q.setTargetAtTime(2.4, now, 0.02);
            this.djFilter.frequency.setTargetAtTime(freq, now, 0.025);
        }
    }

    public setDjFilter(norm: number): void {
        const clamped = Math.max(-1, Math.min(1, Number.isFinite(norm) ? norm : 0));
        this._djFilterNorm = clamped;
        this.applyDjFilterNode(clamped);
    }

    public getDjFilter(): number {
        return this._djFilterNorm;
    }

    public getMusicBins(): Uint8Array {
        if (
            !this.musicAnalyser ||
            !this.ctx ||
            this.ctx.state !== 'running' ||
            this._musicMuted
        ) {
            this.fftBins.fill(0);
            return this.fftBins;
        }
        this.musicAnalyser.getByteFrequencyData(this.fftBins);
        return this.fftBins;
    }

    public getBeatEnergy(): number {
        const bins = this.getMusicBins();
        if (bins.length === 0) return 0;
        const count = Math.min(5, bins.length);
        let sum = 0;
        for (let i = 0; i < count; i++) {
            sum += bins[i];
        }
        return sum / (count * 255);
    }

    public pulseMusicDuck(durationMs = 120, floor = 0.2): void {
        if (!this.musicGain || !this.ctx || this._musicMuted) return;
        const now = this.ctx.currentTime;
        const safeFloor = Math.max(0.05, Math.min(1, floor));
        this.musicGain.gain.cancelScheduledValues(now);
        this.musicGain.gain.setTargetAtTime(safeFloor, now, 0.01);
        this.musicGain.gain.setTargetAtTime(1, now + durationMs / 1000, 0.06);
    }
}

export const audioHub = new AudioHub();
