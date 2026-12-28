// src/lib/game/activities/barBundle.ts
/**
 * Single lazy-loaded Neon Bar & Whole-World Altered-State FX bundle facade.
 * Keeps `UwUWorldApp.svelte` entry chunk lean (~3 KB gz smaller) by consolidating
 * all Bar state, audio DSP, WebGL1/V4 visual FX, modals, and orchestration behind
 * one dynamic `import("$lib/game/activities/barBundle")`.
 */

import BarActiveHud from '$lib/components/os/BarActiveHud.svelte';
import BarMenuModal from '$lib/components/os/BarMenuModal.svelte';
import type { AudioHub } from '../audio/audioHub';
import { BarAudioFxController } from '../audio/barAudioFx';
import type { ClubAudioEngine } from '../audio/clubAudioEngine';
import type { IsoDirection } from '../isometric/isoMath';
import { BarVisualFxController, type BarVisualPerfHook } from '../isometric/barVisualFx';
import type { WorldZone } from '../isometric/stationRegistry';
import { BarStateManager } from './barState';
import type {
    BarFxSnapshot,
    BarMenuActionId,
    BarWildcardEvent,
    BarZoneFxEvent,
    PeerBarFx
} from './barTypes';

export { BarActiveHud, BarMenuModal };

export interface BarHostState {
    zone: WorldZone;
    x: number;
    y: number;
    userId: string;
    username: string;
    isSuppressed: boolean;
    isGrooveboxPlaying: boolean;
    isStreamAudible?: boolean;
}

export interface BarRuntimeDeps {
    audioHub: AudioHub;
    clubAudio: ClubAudioEngine;
    perfHook?: BarVisualPerfHook | null;
    setExternalNodeBudget: (nodes: number) => void;
    getHostState: () => BarHostState;
    onSnapshot: (snap: BarFxSnapshot, nowMs: number) => void;
    onBlackoutStart: () => void;
    onShowToast: (msg: string, ms: number) => void;
    onEmote: (icon: string, ms: number) => void;
    onSpeech: (text: string, ms: number) => void;
    onFloatEmoji: (emoji: string) => void;
    onBroadcastEmote: (icon: string) => void;
    onBroadcastBarFx: (ev: BarZoneFxEvent) => void;
    onSetLocalBarFx: (fx: PeerBarFx | null) => void;
}

export interface BarTickMoveInput {
    nowMs: number;
    deltaSec: number;
    baseSpeed: number;
    rawDirX: number;
    rawDirY: number;
    inputMode: 'wasd' | 'joystick' | 'waypoint' | 'idle';
    joystickMag: number;
    waypointDist: number;
    baseArriveRadius: number;
}

export interface BarTickMoveResult {
    activeMove: boolean;
    dx: number;
    dy: number;
    speedMult: number;
    intendedDir: IsoDirection | null;
}

export class BarRuntime {
    public readonly state: BarStateManager;
    public readonly visual: BarVisualFxController;
    public readonly audio: BarAudioFxController;

    private deps: BarRuntimeDeps;
    private snap: BarFxSnapshot;
    private lastHudSyncMs = 0;
    private lastAudioSyncMs = 0;
    private wasBlackedOut = false;
    private lastStreamAudible = false;
    private lastGrooveboxPlaying = false;
    private cheersCooldownUntil = 0;

    constructor(deps: BarRuntimeDeps) {
        this.deps = deps;
        this.state = new BarStateManager();
        this.visual = new BarVisualFxController(deps.perfHook ?? null);
        this.audio = new BarAudioFxController(deps.audioHub, deps.clubAudio);
        this.audio.onNodeCountChange = (n) => deps.setExternalNodeBudget(n);
        this.audio.prewarmBuffers();
        this.snap = this.state.getSnapshot(Date.now());
        deps.onSnapshot(this.snap, Date.now());
    }

    public getSnapshot(): BarFxSnapshot {
        return this.snap;
    }

    /** Non-reactive getter read directly by renderScene/ClubStreamMonitor (0 Svelte churn). */
    public getRenderSnapshot(): BarFxSnapshot {
        return this.snap;
    }

    public onMusicSourceChanged(isStreamAudible: boolean, isGrooveboxPlaying: boolean): void {
        if (isStreamAudible === this.lastStreamAudible && isGrooveboxPlaying === this.lastGrooveboxPlaying) {
            return;
        }
        this.lastStreamAudible = isStreamAudible;
        this.lastGrooveboxPlaying = isGrooveboxPlaying;
        this.lastAudioSyncMs = Date.now();
        const host = this.deps.getHostState();
        this.audio.sync(
            this.snap,
            host.zone,
            this.deps.clubAudio.getEffectiveBpm(),
            isGrooveboxPlaying,
            isStreamAudible
        );
    }

    public isBlackedOut(): boolean {
        return this.snap.blackoutActive;
    }

    public getCheersCooldownSec(nowMs = Date.now()): number {
        return Math.max(0, Math.ceil((this.cheersCooldownUntil - nowMs) / 1000));
    }

    private applyEvents(events: BarWildcardEvent[], snap: BarFxSnapshot): void {
        const host = this.deps.getHostState();
        for (const ev of events) {
            if (ev.kind === 'combo') {
                this.deps.onShowToast(`${ev.comboIcon} COMBO: ${ev.comboName}!`, 3500);
            } else if (ev.kind === 'blackout_start') {
                this.wasBlackedOut = true;
                this.deps.onBlackoutStart();
                this.audio.playBlackoutSfx();
                this.deps.onShowToast('💤 You passed out for 10s! Tap Wake Up anytime.', 4500);
            } else if (ev.kind === 'blackout_wake') {
                this.wasBlackedOut = false;
                this.audio.playWakeSfx();
                this.deps.onShowToast('☀️ Back from the blackout! Feeling fresh.', 3000);
            } else if (ev.kind === 'puke') {
                this.audio.playPukeSfx();
                this.deps.onEmote('🤮', 4000);
                this.deps.onSpeech('🤮 *URP* boot & rally!', 3600);
                this.deps.onBroadcastEmote('🤮');
                this.deps.onBroadcastBarFx({
                    kind: 'puke',
                    userId: host.userId,
                    username: host.username,
                    zone: ev.puddle.zone,
                    x: ev.puddle.x,
                    y: ev.puddle.y,
                    ts: Date.now()
                });
                this.deps.onShowToast('🤮 Boot & rally! Dropped 1 alcohol tier.', 3200);
            } else if (ev.kind === 'hiccup') {
                this.audio.playHiccupSfx();
                this.deps.onSpeech('*hic*', 1800);
            }
        }
        this.deps.onSetLocalBarFx(snap.wireFx);
    }

    public consume(action: BarMenuActionId, nowMs = Date.now()): void {
        const host = this.deps.getHostState();
        const res = this.state.consume(action, nowMs, {
            zone: host.zone,
            x: host.x,
            y: host.y,
            isSuppressed: host.isSuppressed
        });
        this.snap = res.snapshot;
        this.deps.onSnapshot(res.snapshot, nowMs);
        if (action === 'water') {
            this.audio.soberUp();
            this.wasBlackedOut = false;
        } else {
            this.audio.playConsumeSfx(action);
        }
        this.applyEvents(res.events, res.snapshot);
        this.lastStreamAudible = Boolean(host.isStreamAudible);
        this.lastGrooveboxPlaying = host.isGrooveboxPlaying;
        this.lastAudioSyncMs = nowMs;
        this.audio.sync(
            res.snapshot,
            host.zone,
            this.deps.clubAudio.getEffectiveBpm(),
            host.isGrooveboxPlaying,
            Boolean(host.isStreamAudible)
        );
    }

    public soberUp(nowMs = Date.now()): void {
        const wasBo = this.snap.blackoutActive;
        this.state.soberUp(nowMs);
        this.snap = this.state.getSnapshot(nowMs);
        this.wasBlackedOut = false;
        this.deps.onSnapshot(this.snap, nowMs);
        this.audio.soberUp();
        if (wasBo) this.audio.playWakeSfx();
        this.deps.onSetLocalBarFx(null);
        this.deps.onShowToast('💧 Ice Water! Crystal clear & sober.', 2400);
    }

    public toggleSoftFx(nowMs = Date.now()): void {
        const next = !this.state.getSoftFx();
        this.state.setSoftFx(next);
        this.snap = this.state.getSnapshot(nowMs);
        this.deps.onSnapshot(this.snap, nowMs);
        this.deps.onShowToast(
            next ? '🛡️ Soft FX ON (reduced motion & eye comfort).' : '✨ Full Sensory FX ON!',
            2400
        );
    }

    public cheers(nowMs = Date.now()): void {
        if (nowMs < this.cheersCooldownUntil) return;
        const host = this.deps.getHostState();
        this.cheersCooldownUntil = nowMs + 30_000;
        this.audio.playCheersSfx();
        this.deps.onFloatEmoji('🥂');
        this.deps.onBroadcastEmote('🥂');
        this.deps.onBroadcastBarFx({
            kind: 'cheers',
            userId: host.userId,
            username: host.username || 'player',
            zone: host.zone,
            x: host.x,
            y: host.y,
            ts: nowMs
        });
        this.deps.onShowToast('🥂 Cheers to the room!', 2600);
    }

    public handleRemoteEvent(ev: BarZoneFxEvent, nowMs = Date.now()): void {
        if (ev.kind === 'puke') {
            this.state.addRemotePuddle(ev.zone, ev.x, ev.y, nowMs);
        } else if (ev.kind === 'cheers') {
            this.deps.onFloatEmoji('🥂');
            this.deps.onShowToast(`🥂 @${ev.username} raised a glass at the Neon Bar!`, 3200);
        }
    }

    public onZoneChanged(zone: WorldZone, bpm: number): void {
        this.state.resetInertia();
        this.audio.onZoneChanged(zone, bpm);
    }

    public tickAndMove(input: BarTickMoveInput): BarTickMoveResult {
        const host = this.deps.getHostState();
        const prevActive = this.snap.overallIntensity > 0.001 || this.snap.blackoutActive;
        const barTick = this.state.tick(input.nowMs, {
            zone: host.zone,
            x: host.x,
            y: host.y,
            isSuppressed: host.isSuppressed
        });
        if (barTick.events.length > 0) {
            this.applyEvents(barTick.events, barTick.snapshot);
        }

        const isActive =
            barTick.snapshot.overallIntensity > 0.001 ||
            barTick.snapshot.blackoutActive ||
            barTick.snapshot.waterFadeProgress > 0.001;
        const streamAudible = Boolean(host.isStreamAudible);
        const edgeFlipped =
            streamAudible !== this.lastStreamAudible ||
            host.isGrooveboxPlaying !== this.lastGrooveboxPlaying ||
            barTick.events.length > 0 ||
            barTick.snapshot.blackoutActive !== this.wasBlackedOut;

        if (isActive || prevActive) {
            this.snap = barTick.snapshot;
            if (edgeFlipped || input.nowMs - this.lastHudSyncMs >= 200) {
                this.lastHudSyncMs = input.nowMs;
                this.wasBlackedOut = barTick.snapshot.blackoutActive;
                this.deps.onSnapshot(barTick.snapshot, input.nowMs);
            }
            if (edgeFlipped || input.nowMs - this.lastAudioSyncMs >= 200) {
                this.lastAudioSyncMs = input.nowMs;
                this.lastStreamAudible = streamAudible;
                this.lastGrooveboxPlaying = host.isGrooveboxPlaying;
                this.audio.sync(
                    barTick.snapshot,
                    host.zone,
                    this.deps.clubAudio.getEffectiveBpm(),
                    host.isGrooveboxPlaying,
                    streamAudible
                );
            }
        } else if (this.audio.getLiveNodeCount() > 0 && (edgeFlipped || input.nowMs - this.lastAudioSyncMs >= 200)) {
            this.lastAudioSyncMs = input.nowMs;
            this.lastStreamAudible = streamAudible;
            this.lastGrooveboxPlaying = host.isGrooveboxPlaying;
            this.audio.sync(
                barTick.snapshot,
                host.zone,
                this.deps.clubAudio.getEffectiveBpm(),
                host.isGrooveboxPlaying,
                streamAudible
            );
        }

        const activeMove =
            this.snap.overallIntensity > 0.001 || this.snap.blackoutActive;
        if (!activeMove) {
            return { activeMove: false, dx: 0, dy: 0, speedMult: 1, intendedDir: null };
        }

        const bm = this.state.stepMovement({
            nowMs: input.nowMs,
            deltaSec: input.deltaSec,
            baseSpeed: input.baseSpeed,
            zone: host.zone,
            x: host.x,
            y: host.y,
            rawDirX: input.rawDirX,
            rawDirY: input.rawDirY,
            inputMode: input.inputMode,
            joystickMag: input.joystickMag,
            waypointDist: input.waypointDist,
            baseArriveRadius: input.baseArriveRadius
        });
        // Update non-reactive render snapshot ONLY (NEVER bypass the 200ms Svelte HUD throttle!)
        this.snap = this.state.getSnapshot(input.nowMs);
        return {
            activeMove: true,
            dx: bm.dx,
            dy: bm.dy,
            speedMult: bm.speedMult,
            intendedDir: bm.intendedDir
        };
    }

    public drawGround(
        ctx: CanvasRenderingContext2D,
        params: {
            zone: WorldZone;
            cameraX: number;
            cameraY: number;
            canvasWidth: number;
            canvasHeight: number;
            timeMs: number;
            remotes: Array<{ x: number; y: number; barFx?: PeerBarFx | null }>;
            localX: number;
            localY: number;
        }
    ): void {
        const nowMs = Date.now();
        const puddles = this.state.getPuddlesForZone(params.zone, nowMs);
        if (puddles.length === 0 && !this.snap.wireFx) {
            let anyPeerFx = false;
            for (let i = 0; i < params.remotes.length; i++) {
                if (params.remotes[i].barFx) {
                    anyPeerFx = true;
                    break;
                }
            }
            if (!anyPeerFx) return;
        }
        this.visual.drawGroundLayer(ctx, {
            ...params,
            nowMs,
            puddles,
            localBarFx: this.snap.wireFx
        });
    }

    public drawOverlay(
        ctx: CanvasRenderingContext2D,
        params: {
            zone: WorldZone;
            cameraX: number;
            cameraY: number;
            canvasWidth: number;
            canvasHeight: number;
            timeMs: number;
            localX: number;
            localY: number;
            localAvatarDrawable: HTMLCanvasElement | HTMLImageElement | null;
        }
    ): void {
        if (this.snap.overallIntensity <= 0.005 && !this.snap.pukeActive) return;
        this.visual.drawOverlayLayer(ctx, {
            ...params,
            snapshot: this.snap
        });
    }

    public renderPost(
        mainCanvas: HTMLCanvasElement,
        fxCanvas: HTMLCanvasElement,
        zone: WorldZone,
        timeMs: number,
        opts: { isPaused?: boolean; isDraggingWindow?: boolean }
    ): void {
        this.visual.renderFrame(mainCanvas, fxCanvas, this.snap, zone, timeMs, opts);
    }

    public dispose(): void {
        this.visual.dispose();
        this.audio.dispose();
    }
}
