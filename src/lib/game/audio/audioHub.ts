// src/lib/game/audio/audioHub.ts
/**
 * Single shared Web Audio AudioContext singleton & sub-bus mixer for the entire app.
 * Prevents hitting iOS Safari's 4-AudioContext hardware cap and provides:
 * - Separate Music / SFX / UI buses (muting music never kills game/UI SFX)
 * - Smooth PTT voice auto-ducking on the music bus
 * - Shared DynamicsCompressorNode limiter
 */

export const AUDIO_HUB_COMP_PARAMS = {
    threshold: -16,
    knee: 12,
    ratio: 6,
    attack: 0.003,
    release: 0.12
} as const;

export class AudioHub {
    private ctx: AudioContext | null = null;
    private masterGain: GainNode | null = null;
    private compressor: DynamicsCompressorNode | null = null;
    private musicMuteGain: GainNode | null = null;
    private musicDuckGain: GainNode | null = null;
    private djLpf: BiquadFilterNode | null = null;
    private djHpf: BiquadFilterNode | null = null;
    private musicAnalyser: AnalyserNode | null = null;
    private fftBins = new Uint8Array(128);
    private voiceDuckGain: GainNode | null = null;
    private sfxGain: GainNode | null = null;
    private uiGain: GainNode | null = null;

    private _musicMuted = false;
    private _sfxMuted = false;
    private _masterVolume = 1;
    private _djFilterNorm = 0;
    private _isVoiceDucking = false;
    private musicTail: AudioNode | null = null;
    private barFilterHook: (() => { lpfHz: number; lpfQ: number; hpfHz: number; hpfQ: number } | null) | null = null;
    private controlListeners = new Set<() => void>();

    public onControlChange(cb: () => void): () => void {
        this.controlListeners.add(cb);
        return () => this.controlListeners.delete(cb);
    }

    public getEffectiveStreamVolume(): number {
        return this._musicMuted
            ? 0
            : Math.max(0, Math.min(1, this._masterVolume * (this._isVoiceDucking ? 0.25 : 1)));
    }

    private emitControlChange(): void {
        for (const cb of this.controlListeners) cb();
    }
    private unlockBound = false;
    private visibilityBound = false;
    private gestureHandler: (() => void) | null = null;
    private kickImpulseProvider: (() => number) | null = null;

    public get isMusicMuted(): boolean {
        return this._musicMuted;
    }

    public get isSfxMuted(): boolean {
        return this._sfxMuted;
    }

    public get musicBus(): AudioNode | null {
        this.ensureGraph();
        return this.musicMuteGain;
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

    public setKickImpulseProvider(provider: (() => number) | null): void {
        this.kickImpulseProvider = provider;
    }

    private isCtxRunning(ctx: AudioContext | null): boolean {
        return Boolean(ctx && (ctx.state as string) === 'running');
    }

    private bindGestureUnlock() {
        if (this.unlockBound || typeof window === 'undefined') return;
        this.unlockBound = true;
        if (!this.gestureHandler) {
            this.gestureHandler = () => {
                this.unlock();
                if (this.isCtxRunning(this.ctx)) {
                    this.unbindGestureUnlock();
                }
            };
        }
        window.addEventListener('pointerdown', this.gestureHandler, { capture: true, passive: true });
        window.addEventListener('keydown', this.gestureHandler, { capture: true, passive: true });
    }

    private unbindGestureUnlock() {
        if (!this.unlockBound || typeof window === 'undefined' || !this.gestureHandler) return;
        this.unlockBound = false;
        window.removeEventListener('pointerdown', this.gestureHandler, true);
        window.removeEventListener('keydown', this.gestureHandler, true);
    }

    private bindVisibilityRecovery() {
        if (this.visibilityBound || typeof document === 'undefined') return;
        this.visibilityBound = true;
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && this.ctx && !this.isCtxRunning(this.ctx) && (this.ctx.state as string) !== 'closed') {
                this.bindGestureUnlock();
                this.ctx.resume().catch(() => {});
            }
        });
    }

    private ensureGraph(): AudioContext | null {
        if (typeof window === 'undefined') return null;
        this.bindGestureUnlock();
        this.bindVisibilityRecovery();

        if (!this.ctx) {
            const Ctx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            if (!Ctx) return null;

            this.ctx = new Ctx();
            this.ctx.onstatechange = () => {
                if (this.ctx && !this.isCtxRunning(this.ctx) && (this.ctx.state as string) !== 'closed') {
                    this.bindGestureUnlock();
                }
            };

            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.value = this._masterVolume;

            this.compressor = this.ctx.createDynamicsCompressor();
            this.compressor.threshold.setValueAtTime(AUDIO_HUB_COMP_PARAMS.threshold, this.ctx.currentTime);
            this.compressor.knee.setValueAtTime(AUDIO_HUB_COMP_PARAMS.knee, this.ctx.currentTime);
            this.compressor.ratio.setValueAtTime(AUDIO_HUB_COMP_PARAMS.ratio, this.ctx.currentTime);
            this.compressor.attack.setValueAtTime(AUDIO_HUB_COMP_PARAMS.attack, this.ctx.currentTime);
            this.compressor.release.setValueAtTime(AUDIO_HUB_COMP_PARAMS.release, this.ctx.currentTime);

            this.voiceDuckGain = this.ctx.createGain();
            this.voiceDuckGain.gain.value = this._isVoiceDucking ? 0.25 : 1.0;

            this.musicMuteGain = this.ctx.createGain();
            this.musicMuteGain.gain.value = this._musicMuted ? 0 : 1;
            try {
                this.musicMuteGain.channelCount = 2;
                this.musicMuteGain.channelCountMode = 'explicit';
            } catch {}

            this.musicDuckGain = this.ctx.createGain();
            this.musicDuckGain.gain.value = 1;

            if (typeof this.ctx.createBiquadFilter === 'function') {
                this.djLpf = this.ctx.createBiquadFilter();
                this.djLpf.type = 'lowpass';
                this.djLpf.frequency.value = 20000;
                this.djLpf.Q.value = 0.707;

                this.djHpf = this.ctx.createBiquadFilter();
                this.djHpf.type = 'highpass';
                this.djHpf.frequency.value = 20;
                this.djHpf.Q.value = 0.707;
            }

            if (typeof this.ctx.createAnalyser === 'function') {
                this.musicAnalyser = this.ctx.createAnalyser();
                this.musicAnalyser.fftSize = 256;
                this.musicAnalyser.smoothingTimeConstant = 0.68;
                if (this.fftBins.length !== this.musicAnalyser.frequencyBinCount) {
                    this.fftBins = new Uint8Array(this.musicAnalyser.frequencyBinCount);
                }
            }

            this.sfxGain = this.ctx.createGain();
            this.sfxGain.gain.value = this._sfxMuted ? 0 : 1;

            this.uiGain = this.ctx.createGain();
            this.uiGain.gain.value = 1;

            // Signal graph (D6 single dynamics stage; click-free dual-biquad cascade; never mutates .type):
            // musicMuteGain -> musicDuckGain -> djLpf -> djHpf -> musicAnalyser -> voiceDuckGain -> compressor -> masterGain -> destination
            // sfxGain -> masterGain (bypasses compressor so SFX never pump music!)
            // uiGain  -> masterGain
            this.musicMuteGain.connect(this.musicDuckGain);
            let musicTail: AudioNode = this.musicDuckGain;
            if (this.djLpf) {
                musicTail.connect(this.djLpf);
                musicTail = this.djLpf;
            }
            if (this.djHpf) {
                musicTail.connect(this.djHpf);
                musicTail = this.djHpf;
            }
            if (this.musicAnalyser) {
                musicTail.connect(this.musicAnalyser);
                musicTail = this.musicAnalyser;
            }
            this.musicTail = musicTail;
            musicTail.connect(this.voiceDuckGain);
            this.voiceDuckGain.connect(this.compressor);
            this.sfxGain.connect(this.masterGain);
            this.uiGain.connect(this.masterGain);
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
        if (ctx && (ctx.state as string) !== 'running' && (ctx.state as string) !== 'closed') {
            ctx.resume().catch(() => {});
        }
    }

    public setMasterVolume(vol: number): void {
        this._masterVolume = Math.max(0, Math.min(1, vol));
        if (this.masterGain && this.ctx) {
            this.masterGain.gain.setTargetAtTime(this._masterVolume, this.ctx.currentTime, 0.015);
        }
        this.emitControlChange();
    }

    public setMusicMuted(muted: boolean): void {
        this._musicMuted = muted;
        if (this.musicMuteGain && this.ctx) {
            const now = this.ctx.currentTime;
            this.musicMuteGain.gain.cancelScheduledValues(now);
            this.musicMuteGain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.025);
        }
        this.emitControlChange();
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
        this.emitControlChange();
    }

    private applyDjFilterNode(norm: number): void {
        if (!this.ctx || !this.djLpf || !this.djHpf) return;
        const now = this.ctx.currentTime;
        let lpfHz = 20000;
        let lpfQ = 0.707;
        let hpfHz = 20;
        let hpfQ = 0.707;
        if (Math.abs(norm) >= 0.04) {
            if (norm < 0) {
                const t = Math.abs(norm); // 0..1
                lpfHz = 14000 * Math.pow(220 / 14000, t);
                lpfQ = 2.6;
            } else {
                const t = norm; // 0..1
                hpfHz = 70 * Math.pow(3800 / 70, t);
                hpfQ = 2.4;
            }
        }
        const bar = this.barFilterHook?.();
        if (bar) {
            if (bar.lpfHz < lpfHz) {
                lpfHz = bar.lpfHz;
                lpfQ = bar.lpfQ;
            }
            if (bar.hpfHz > hpfHz) {
                hpfHz = bar.hpfHz;
                hpfQ = bar.hpfQ;
            }
        }
        this.djLpf.frequency.setTargetAtTime(lpfHz, now, 0.025);
        this.djLpf.Q.setTargetAtTime(lpfQ, now, 0.02);
        this.djHpf.frequency.setTargetAtTime(hpfHz, now, 0.025);
        this.djHpf.Q.setTargetAtTime(hpfQ, now, 0.02);
    }

    public getMusicRoute(): { src: AudioNode; dst: AudioNode } | null {
        this.ensureGraph();
        return this.musicTail && this.voiceDuckGain
            ? { src: this.musicTail, dst: this.voiceDuckGain }
            : null;
    }

    public setBarFilterHook(
        hook: (() => { lpfHz: number; lpfQ: number; hpfHz: number; hpfQ: number } | null) | null
    ): void {
        this.barFilterHook = hook;
        this.applyDjFilterNode(this._djFilterNorm);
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
            !this.isCtxRunning(this.ctx) ||
            this._musicMuted
        ) {
            this.fftBins.fill(0);
            return this.fftBins;
        }
        this.musicAnalyser.getByteFrequencyData(this.fftBins);
        return this.fftBins;
    }

    public getBeatEnergy(): number {
        if (!this.ctx || !this.isCtxRunning(this.ctx) || this._musicMuted) {
            return 0;
        }
        const bins = this.getMusicBins();
        let fftEnergy = 0;
        if (bins.length > 0) {
            const count = Math.min(3, bins.length);
            let sum = 0;
            for (let i = 0; i < count; i++) {
                sum += bins[i];
            }
            fftEnergy = sum / (count * 255);
        }
        const rawKick = this.kickImpulseProvider ? this.kickImpulseProvider() : 0;
        const kick = Number.isFinite(rawKick) ? Math.max(0, Math.min(1, rawKick)) : 0;
        return Math.min(1, Math.max(fftEnergy, kick * 0.85));
    }

    public pulseMusicDuck(durationMs = 120, floor = 0.2): void {
        if (!this.musicDuckGain || !this.ctx || this._musicMuted) return;
        const now = this.ctx.currentTime;
        const safeFloor = Math.max(0.05, Math.min(1, floor));
        this.musicDuckGain.gain.cancelScheduledValues(now);
        this.musicDuckGain.gain.setTargetAtTime(safeFloor, now, 0.01);
        this.musicDuckGain.gain.setTargetAtTime(1, now + durationMs / 1000, 0.06);
    }
}

export const audioHub = new AudioHub();
