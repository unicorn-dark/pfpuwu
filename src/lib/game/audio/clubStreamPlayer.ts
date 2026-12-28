// src/lib/game/audio/clubStreamPlayer.ts
/**
 * 100% lazy-loaded unified external stream adapter for Club Neon Live Link DJ.
 * Supports YouTube IFrame Player API, SoundCloud Widget API, and Spotify IFrame Embed API.
 * - Singleton third-party script loaders (loaded only when that provider plays).
 * - Smooth drift correction (only seeks when |current - target| > 2.0s).
 * - Autoplay-block detection -> surfaces one-click "Tap to Sync Club Audio".
 * - Mirrors `audioHub` Master Volume, Music Mute, and 25% PTT Voice Ducking.
 */

import type { ClubStreamState, ClubStreamTrack, StreamProvider } from '../activities/clubStreamTypes';
import type { BarFxSnapshot } from '../activities/barTypes';
import { audioHub } from './audioHub';

export const STREAM_DRIFT_THRESHOLD_SEC = 2.0;

export function shouldSeekForDrift(currentSec: number, targetSec: number): boolean {
    if (!Number.isFinite(currentSec) || !Number.isFinite(targetSec)) return false;
    return Math.abs(currentSec - targetSec) > STREAM_DRIFT_THRESHOLD_SEC;
}

export interface StreamPlayerCallbacks {
    onTrackEnded: (endedUid: string, durationSec: number) => void;
    onAutoplayBlocked: (blocked: boolean) => void;
    onError: (message: string, failedUid: string) => void;
    onProgress?: (posSec: number, durationSec: number) => void;
    getBarRenderState?: () => BarFxSnapshot | null;
}

let ytApiPromise: Promise<any> | null = null;
let scApiPromise: Promise<any> | null = null;
let spotifyApiPromise: Promise<any> | null = null;

function loadScriptOnce(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
        if (typeof document === 'undefined') {
            reject(new Error('No document'));
            return;
        }
        const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
        if (existing) {
            if (existing.dataset.loaded === '1') {
                resolve();
                return;
            }
            existing.addEventListener('load', () => resolve(), { once: true });
            existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
            return;
        }
        const s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = () => {
            s.dataset.loaded = '1';
            resolve();
        };
        s.onerror = () => reject(new Error(`Failed to load ${src}`));
        document.head.appendChild(s);
    });
}

function ensureYouTubeApi(): Promise<any> {
    if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
    const w = window as any;
    if (w.YT && w.YT.Player) return Promise.resolve(w.YT);
    if (!ytApiPromise) {
        ytApiPromise = new Promise((resolve, reject) => {
            const prevReady = w.onYouTubeIframeAPIReady;
            w.onYouTubeIframeAPIReady = () => {
                if (typeof prevReady === 'function') prevReady();
                resolve(w.YT);
            };
            loadScriptOnce('https://www.youtube.com/iframe_api').catch((err) => {
                ytApiPromise = null;
                reject(err);
            });
        });
    }
    return ytApiPromise;
}

function ensureSoundCloudApi(): Promise<any> {
    if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
    const w = window as any;
    if (w.SC && w.SC.Widget) return Promise.resolve(w.SC);
    if (!scApiPromise) {
        scApiPromise = loadScriptOnce('https://w.soundcloud.com/player/api.js')
            .then(() => {
                if (!w.SC || !w.SC.Widget) throw new Error('SC.Widget unavailable');
                return w.SC;
            })
            .catch((err) => {
                scApiPromise = null;
                throw err;
            });
    }
    return scApiPromise;
}

function ensureSpotifyApi(): Promise<any> {
    if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
    const w = window as any;
    if (w.__uwuSpotifyIFrameApi) return Promise.resolve(w.__uwuSpotifyIFrameApi);
    if (!spotifyApiPromise) {
        spotifyApiPromise = new Promise((resolve, reject) => {
            const prevReady = w.onSpotifyIframeApiReady;
            w.onSpotifyIframeApiReady = (IFrameAPI: any) => {
                w.__uwuSpotifyIFrameApi = IFrameAPI;
                if (typeof prevReady === 'function') prevReady(IFrameAPI);
                resolve(IFrameAPI);
            };
            loadScriptOnce('https://open.spotify.com/embed/iframe-api/v1').catch((err) => {
                spotifyApiPromise = null;
                reject(err);
            });
        });
    }
    return spotifyApiPromise;
}

export class ClubStreamPlayer {
    private hostEl: HTMLElement | null = null;
    private callbacks: StreamPlayerCallbacks;
    private activeProvider: StreamProvider | null = null;
    private activeUid = '';
    private localVolume = 0.85;
    private barStreamGain = 1.0;
    private lastAppliedEff01 = -1;
    private isPlayingTarget = false;
    private currentPosSec = 0;
    private durationSec = 0;
    private endedFiredForUid = '';
    private lastSyncState: ClubStreamState | null = null;
    private autoplayTimer: ReturnType<typeof setTimeout> | null = null;
    private progressTimer: ReturnType<typeof setInterval> | null = null;
    private unsubAudioHub: (() => void) | null = null;
    private disposed = false;

    // Provider handles
    private ytPlayer: any = null;
    private ytReady = false;
    private scWidget: any = null;
    private scReady = false;
    private spController: any = null;
    private spReady = false;

    constructor(callbacks: StreamPlayerCallbacks) {
        this.callbacks = callbacks;
        this.unsubAudioHub = audioHub.onControlChange(() => this.applyVolume());
        this.progressTimer = setInterval(() => this.pollProgress(), 400);
    }

    public mount(hostEl: HTMLElement): void {
        this.hostEl = hostEl;
    }

    public getCurrentPositionSec(): number {
        if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
            try {
                const p = this.ytPlayer.getCurrentTime?.();
                if (Number.isFinite(p) && p >= 0) this.currentPosSec = p;
            } catch {}
        }
        return this.currentPosSec;
    }

    public getDurationSec(): number {
        return this.durationSec;
    }

    public setLocalVolume(vol: number): void {
        this.localVolume = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0.85));
        this.applyVolume();
    }

    private computeBarMacroGain(snap: BarFxSnapshot | null): number {
        if (!snap) return 1.0;
        if (snap.blackoutActive) return 0.18;
        if (snap.pukeActive) return 0.28;
        if (snap.weights.alcohol > 0.2 || snap.weights.lean > 0.2) return 0.8;
        return 1.0;
    }

    private computeEffectiveVolume01(): number {
        // Never duck to 0 solely from bar FX (keeps Spotify from pausing/rebuffering!)
        const barGain = Math.max(0.18, Math.min(1, this.barStreamGain));
        return Math.max(0, Math.min(1, this.localVolume * barGain * audioHub.getEffectiveStreamVolume()));
    }

    private applyVolume(force = false): void {
        const eff01 = this.computeEffectiveVolume01();
        if (!force && this.lastAppliedEff01 >= 0 && Math.abs(eff01 - this.lastAppliedEff01) < 0.02) {
            return;
        }
        this.lastAppliedEff01 = eff01;
        const eff100 = Math.round(eff01 * 100);
        if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
            try {
                this.ytPlayer.setVolume?.(eff100);
                if (eff100 === 0) this.ytPlayer.mute?.();
                else this.ytPlayer.unMute?.();
            } catch {}
        } else if (this.activeProvider === 'soundcloud' && this.scReady && this.scWidget) {
            try {
                this.scWidget.setVolume?.(eff100);
            } catch {}
        } else if (this.activeProvider === 'spotify' && this.spReady && this.spController) {
            try {
                // Only pause Spotify on actual AudioHub mute (never on bar macro duck!)
                if (audioHub.getEffectiveStreamVolume() <= 0) {
                    this.spController.pause?.();
                } else if (this.isPlayingTarget) {
                    const desiredPos = this.computeDesiredPosSec();
                    if (shouldSeekForDrift(this.currentPosSec, desiredPos)) {
                        this.spController.seek?.(Math.floor(desiredPos));
                    }
                    this.spController.play?.();
                }
            } catch {}
        }
    }

    private setKickVisualPulse(active: boolean): void {
        if (active) {
            audioHub.setKickImpulseProvider(() => {
                const snap = this.callbacks.getBarRenderState?.() ?? null;
                if (snap?.blackoutActive) return 0.08;
                const wt = snap?.weights;
                const bpmHz = wt
                    ? wt.lean > 0.2
                        ? 1.55
                        : wt.cocaine > 0.2
                          ? 2.45
                          : 2.03
                    : 2.03;
                const t = performance.now() * 0.001;
                const beat = (t * bpmHz) % 1;
                return Math.exp(-beat * 6.5) * 0.72;
            });
        } else {
            audioHub.setKickImpulseProvider(null);
        }
    }

    private clearAutoplayTimer(): void {
        if (this.autoplayTimer !== null) {
            clearTimeout(this.autoplayTimer);
            this.autoplayTimer = null;
        }
    }

    private computeDesiredPosSec(nowMs = Date.now()): number {
        const st = this.lastSyncState;
        if (!st) return 0;
        return st.isPlaying && st.updatedAtMs > 0
            ? Math.max(0, st.posSec + (nowMs - st.updatedAtMs) / 1000)
            : Math.max(0, st.posSec);
    }

    private armAutoplayCheck(): void {
        this.clearAutoplayTimer();
        if (!this.isPlayingTarget) return;
        this.autoplayTimer = setTimeout(() => {
            this.autoplayTimer = null;
            if (this.disposed || !this.isPlayingTarget) return;
            if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
                try {
                    const st = this.ytPlayer.getPlayerState?.();
                    if (st !== 1) {
                        this.callbacks.onAutoplayBlocked(true);
                    }
                } catch {}
            } else if (this.activeProvider === 'soundcloud') {
                this.callbacks.onAutoplayBlocked(true);
            } else if (this.activeProvider === 'spotify') {
                this.callbacks.onAutoplayBlocked(true);
            }
        }, 1600);
    }

    private destroyProvider(): void {
        this.clearAutoplayTimer();
        this.ytReady = false;
        this.scReady = false;
        this.spReady = false;
        if (this.ytPlayer) {
            try { this.ytPlayer.destroy?.(); } catch {}
            this.ytPlayer = null;
        }
        if (this.spController) {
            try { this.spController.destroy?.(); } catch {}
            this.spController = null;
        }
        this.scWidget = null;
        this.activeProvider = null;
        if (this.hostEl) {
            this.hostEl.innerHTML = '';
        }
    }

    private fireEndedOnce(uid: string): void {
        if (this.endedFiredForUid === uid) return;
        this.endedFiredForUid = uid;
        this.setKickVisualPulse(false);
        this.callbacks.onTrackEnded(uid, this.durationSec);
    }

    private pollProgress(): void {
        if (this.disposed || !this.activeProvider) return;
        // A1: Macro-only volume envelope (<= 2.5 Hz, >= 2% hysteresis, floor >= 0.18)
        const nextBarGain = this.computeBarMacroGain(this.callbacks.getBarRenderState?.() ?? null);
        if (Math.abs(nextBarGain - this.barStreamGain) >= 0.02) {
            this.barStreamGain = nextBarGain;
            this.applyVolume();
        }
        if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
            try {
                const pos = Number(this.ytPlayer.getCurrentTime?.() ?? 0);
                const dur = Number(this.ytPlayer.getDuration?.() ?? 0);
                if (Number.isFinite(pos) && pos >= 0) this.currentPosSec = pos;
                if (Number.isFinite(dur) && dur > 0) this.durationSec = dur;
                this.callbacks.onProgress?.(this.currentPosSec, this.durationSec);
            } catch {}
        } else if (this.activeProvider === 'soundcloud' && this.scReady && this.scWidget) {
            try {
                this.scWidget.getPosition?.((ms: number) => {
                    if (Number.isFinite(ms) && ms >= 0) {
                        this.currentPosSec = ms / 1000;
                        this.callbacks.onProgress?.(this.currentPosSec, this.durationSec);
                    }
                });
            } catch {}
        }
    }

    public async syncTo(state: ClubStreamState, nowMs = Date.now()): Promise<void> {
        if (this.disposed || !this.hostEl) return;
        const track = state.active;
        if (!track) {
            this.lastSyncState = null;
            this.activeUid = '';
            this.isPlayingTarget = false;
            this.setKickVisualPulse(false);
            this.destroyProvider();
            return;
        }

        this.lastSyncState = state;
        const targetPos = this.computeDesiredPosSec(nowMs);
        const trackChanged = track.uid !== this.activeUid || track.provider !== this.activeProvider;
        this.isPlayingTarget = state.isPlaying;
        this.setKickVisualPulse(state.isPlaying);

        if (trackChanged) {
            this.activeUid = track.uid;
            this.endedFiredForUid = '';
            this.currentPosSec = targetPos;
            this.durationSec = track.durationSec || 0;
            this.callbacks.onAutoplayBlocked(false);

            const providerReady =
                (track.provider === 'youtube' && this.ytReady) ||
                (track.provider === 'soundcloud' && this.scReady) ||
                (track.provider === 'spotify' && this.spReady);
            if (track.provider !== this.activeProvider || !providerReady) {
                this.destroyProvider();
                this.activeProvider = track.provider;
                await this.mountProvider(track, targetPos);
                return;
            }
            this.loadSameProvider(track, targetPos);
            return;
        }

        // Same track: apply play/pause and drift correction (> 2.0s only!)
        this.applyStateSameTrack(targetPos, state.isPlaying);
    }

    private async mountProvider(track: ClubStreamTrack, startSec: number): Promise<void> {
        if (!this.hostEl || this.disposed) return;

        if (track.provider === 'youtube') {
            try {
                const YT = await ensureYouTubeApi();
                if (this.disposed || this.activeUid !== track.uid || !this.hostEl) return;
                const el = document.createElement('div');
                el.style.width = '100%';
                el.style.height = '100%';
                this.hostEl.appendChild(el);
                this.ytPlayer = new YT.Player(el, {
                    width: '100%',
                    height: '100%',
                    videoId: track.mediaId,
                    playerVars: {
                        autoplay: this.isPlayingTarget ? 1 : 0,
                        playsinline: 1,
                        controls: 1,
                        rel: 0,
                        modestbranding: 1,
                        enablejsapi: 1,
                        start: Math.floor(startSec)
                    },
                    events: {
                        onReady: (ev: any) => {
                            if (this.disposed) return;
                            this.ytReady = true;
                            this.applyVolume();
                            const desiredPos = this.computeDesiredPosSec();
                            if (desiredPos > 1) ev.target.seekTo?.(desiredPos, true);
                            if (this.isPlayingTarget) {
                                ev.target.playVideo?.();
                                this.armAutoplayCheck();
                            }
                        },
                        onStateChange: (ev: any) => {
                            if (this.disposed) return;
                            if (ev.data === 1) {
                                this.clearAutoplayTimer();
                                this.callbacks.onAutoplayBlocked(false);
                                this.setKickVisualPulse(true);
                            } else if (ev.data === 0) {
                                this.fireEndedOnce(this.activeUid);
                            } else if (ev.data === 2) {
                                this.setKickVisualPulse(false);
                            }
                        },
                        onError: (ev: any) => {
                            if (this.disposed) return;
                            const code = Number(ev?.data);
                            const msg =
                                code === 101 || code === 150
                                    ? 'Owner disabled embedding for this YouTube video — skipping.'
                                    : 'Could not play this YouTube video — skipping.';
                            this.callbacks.onError(msg, this.activeUid);
                        }
                    }
                });
            } catch {
                this.callbacks.onError('Failed to load YouTube player.', this.activeUid);
            }
            return;
        }

        if (track.provider === 'soundcloud') {
            try {
                const SC = await ensureSoundCloudApi();
                if (this.disposed || this.activeUid !== track.uid || !this.hostEl) return;
                const iframe = document.createElement('iframe');
                iframe.width = '100%';
                iframe.height = '100%';
                iframe.frameBorder = '0';
                iframe.allow = 'autoplay; encrypted-media';
                iframe.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(track.canonicalUrl)}&color=%23ff2a85&auto_play=${this.isPlayingTarget ? 'true' : 'false'}&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=true`;
                this.hostEl.appendChild(iframe);
                const widget = SC.Widget(iframe);
                this.scWidget = widget;
                widget.bind(SC.Widget.Events.READY, () => {
                    if (this.disposed) return;
                    this.scReady = true;
                    this.applyVolume();
                    widget.getDuration?.((ms: number) => {
                        if (Number.isFinite(ms) && ms > 0) this.durationSec = ms / 1000;
                    });
                    const desiredPos = this.computeDesiredPosSec();
                    if (desiredPos > 1) widget.seekTo?.(Math.floor(desiredPos * 1000));
                    if (this.isPlayingTarget) {
                        widget.play?.();
                        this.armAutoplayCheck();
                    }
                });
                widget.bind(SC.Widget.Events.PLAY, () => {
                    this.clearAutoplayTimer();
                    this.callbacks.onAutoplayBlocked(false);
                    this.setKickVisualPulse(true);
                });
                widget.bind(SC.Widget.Events.FINISH, () => {
                    this.fireEndedOnce(this.activeUid);
                });
                widget.bind(SC.Widget.Events.ERROR, () => {
                    this.callbacks.onError('Could not play this SoundCloud track — skipping.', this.activeUid);
                });
            } catch {
                this.callbacks.onError('Failed to load SoundCloud player.', this.activeUid);
            }
            return;
        }

        // Spotify IFrame Embed API
        try {
            const IFrameAPI = await ensureSpotifyApi();
            if (this.disposed || this.activeUid !== track.uid || !this.hostEl) return;
            const el = document.createElement('div');
            this.hostEl.appendChild(el);
            IFrameAPI.createController(
                el,
                {
                    uri: `spotify:track:${track.mediaId}`,
                    width: '100%',
                    height: 152
                },
                (controller: any) => {
                    if (this.disposed) {
                        try { controller.destroy?.(); } catch {}
                        return;
                    }
                    this.spController = controller;
                    this.spReady = true;
                    controller.addListener?.('playback_update', (e: any) => {
                        const d = e?.data;
                        if (!d) return;
                        if (Number.isFinite(d.position)) this.currentPosSec = d.position / 1000;
                        if (Number.isFinite(d.duration) && d.duration > 0) this.durationSec = d.duration / 1000;
                        this.callbacks.onProgress?.(this.currentPosSec, this.durationSec);
                        if (!d.isPaused) {
                            this.clearAutoplayTimer();
                            this.callbacks.onAutoplayBlocked(false);
                        }
                        if (d.duration > 0 && d.position >= d.duration - 600 && !d.isPaused) {
                            this.fireEndedOnce(this.activeUid);
                        }
                    });
                    const desiredPos = this.computeDesiredPosSec();
                    if (desiredPos > 1) controller.seek?.(Math.floor(desiredPos));
                    if (this.isPlayingTarget) {
                        controller.play?.();
                        this.armAutoplayCheck();
                    }
                }
            );
        } catch {
            this.callbacks.onError('Failed to load Spotify embed player.', this.activeUid);
        }
    }

    private loadSameProvider(track: ClubStreamTrack, startSec: number): void {
        if (track.provider === 'youtube' && this.ytReady && this.ytPlayer) {
            if (this.isPlayingTarget) {
                this.ytPlayer.loadVideoById?.({ videoId: track.mediaId, startSeconds: Math.floor(startSec) });
                this.armAutoplayCheck();
            } else {
                this.ytPlayer.cueVideoById?.({ videoId: track.mediaId, startSeconds: Math.floor(startSec) });
            }
            return;
        }
        if (track.provider === 'soundcloud' && this.scReady && this.scWidget) {
            this.scWidget.load?.(track.canonicalUrl, {
                auto_play: this.isPlayingTarget,
                visual: true,
                show_teaser: false,
                callback: () => {
                    this.applyVolume();
                    const desiredPos = this.computeDesiredPosSec();
                    if (desiredPos > 1) this.scWidget?.seekTo?.(Math.floor(desiredPos * 1000));
                    if (this.isPlayingTarget) this.armAutoplayCheck();
                }
            });
            return;
        }
        if (track.provider === 'spotify' && this.spReady && this.spController) {
            this.spController.loadUri?.(`spotify:track:${track.mediaId}`);
            if (startSec > 1) this.spController.seek?.(Math.floor(startSec));
            if (this.isPlayingTarget) {
                this.spController.play?.();
                this.armAutoplayCheck();
            }
        }
    }

    private applyStateSameTrack(targetSec: number, isPlaying: boolean): void {
        if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
            try {
                const cur = Number(this.ytPlayer.getCurrentTime?.() ?? 0);
                if (shouldSeekForDrift(cur, targetSec)) {
                    this.ytPlayer.seekTo?.(targetSec, true);
                }
                if (isPlaying) this.ytPlayer.playVideo?.();
                else this.ytPlayer.pauseVideo?.();
            } catch {}
        } else if (this.activeProvider === 'soundcloud' && this.scReady && this.scWidget) {
            try {
                if (shouldSeekForDrift(this.currentPosSec, targetSec)) {
                    this.scWidget.seekTo?.(Math.floor(targetSec * 1000));
                }
                if (isPlaying) this.scWidget.play?.();
                else this.scWidget.pause?.();
            } catch {}
        } else if (this.activeProvider === 'spotify' && this.spReady && this.spController) {
            try {
                if (shouldSeekForDrift(this.currentPosSec, targetSec)) {
                    this.spController.seek?.(Math.floor(targetSec));
                }
                if (isPlaying) this.spController.play?.();
                else this.spController.pause?.();
            } catch {}
        }
    }

    public userUnlockAndSync(targetSec: number): void {
        this.callbacks.onAutoplayBlocked(false);
        this.applyVolume();
        if (this.activeProvider === 'youtube' && this.ytReady && this.ytPlayer) {
            try {
                this.ytPlayer.unMute?.();
                this.ytPlayer.seekTo?.(targetSec, true);
                this.ytPlayer.playVideo?.();
            } catch {}
        } else if (this.activeProvider === 'soundcloud' && this.scReady && this.scWidget) {
            try {
                this.scWidget.seekTo?.(Math.floor(targetSec * 1000));
                this.scWidget.play?.();
            } catch {}
        } else if (this.activeProvider === 'spotify' && this.spReady && this.spController) {
            try {
                this.spController.seek?.(Math.floor(targetSec));
                this.spController.play?.();
            } catch {}
        }
    }

    public dispose(): void {
        this.disposed = true;
        this.lastSyncState = null;
        this.clearAutoplayTimer();
        if (this.progressTimer !== null) {
            clearInterval(this.progressTimer);
            this.progressTimer = null;
        }
        this.unsubAudioHub?.();
        this.unsubAudioHub = null;
        this.setKickVisualPulse(false);
        this.destroyProvider();
    }
}
