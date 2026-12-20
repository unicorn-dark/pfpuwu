// src/lib/game/audio/clubMusicController.ts
/**
 * Headless, Vitest-testable Club Neon music state machine & sync controller.
 * - Exclusive audio authority: `sourceMode: 'deck' | 'groovebox'` (never both live at once).
 * - Strict separation between `roomState` (continuously updated from Casino broadcasts)
 *   and `localCuePattern` (guest/pre-live headphone sketchpad).
 * - Soft DJ lease with deterministic `(epoch, djId)` tie-break, 45s idle expiry,
 *   and immediate release on peer leave / zone exit.
 * - Rate-limited broadcasts: 100ms step coalesce, 180ms leading+trailing knob/filter throttle,
 *   250ms coalesced single-responder `gb_sync_req` reply.
 */

import {
    clampFilterNorm,
    clampTempoRatio,
    dequeueNextTrack,
    enqueueTrack,
    removeQueuedTrack,
    type ClubFxEvent
} from '$lib/game/activities/clubNeon';
import {
    clonePattern,
    decodeGrooveboxSnapshot,
    encodeGrooveboxSnapshot,
    getGrooveboxPreset,
    type GrooveboxPattern,
    type GrooveboxPunchFxId
} from '$lib/game/activities/grooveboxModel';
import { audioHub } from './audioHub';
import { clubAudio } from './clubAudioEngine';
import { pocketGroovebox, type PlayheadState } from './pocketGroovebox';

export const DJ_LEASE_TTL_MS = 45_000;
export const STEP_COALESCE_MS = 100;
export const KNOB_THROTTLE_MS = 180;
export const SYNC_REPLY_COALESCE_MS = 250;

export type MusicSourceMode = 'deck' | 'groovebox';
export type MusicCueMode = 'local' | 'live';
export type MusicUiMode = 'closed' | 'deck' | 'synth_dock' | 'synth_mini';
export type WorldZoneName = 'casino' | 'forest' | 'museum';

export interface DjLease {
    djId: string;
    djUsername: string;
    ep: number;
    lastActivityMs: number;
}

export interface ClubRoomState {
    sourceMode: MusicSourceMode;
    trackId: number;
    djUser: string;
    trackQueue: number[];
    filterNorm: number;
    tempoRatio: number;
    grooveboxPattern: GrooveboxPattern | null;
    grooveboxFx: GrooveboxPunchFxId | null;
    djLease: DjLease | null;
}

export interface ClubControllerView {
    uiMode: MusicUiMode;
    sourceMode: MusicSourceMode;
    cueMode: MusicCueMode;
    isPlaying: boolean;
    localPreviewPlaying: boolean;
    isMusicMuted: boolean;
    isGuest: boolean;
    zone: WorldZoneName;
    roomState: ClubRoomState;
    localCuePattern: GrooveboxPattern;
    activePunchFx: GrooveboxPunchFxId | null;
    amILeaseHolder: boolean;
    canGoLive: boolean;
}

export interface IClubAudio {
    playTrack(trackId: number): void;
    stop(): void;
    isPlaying(): boolean;
    setTempoRatio(ratio: number): void;
    setMusicMute(muted: boolean): void;
    onBarCompleted: ((barCount: number) => void) | null;
}

export interface IGrooveboxAudio {
    start(pat?: GrooveboxPattern): void;
    stop(): void;
    isPlaying(): boolean;
    setPattern(pat: GrooveboxPattern): void;
    setPunchFx(fx: GrooveboxPunchFxId | null): void;
    getBeatPosition(): number;
    syncPhase(beatPos: number): void;
    getPlayheadState(audioTime?: number): PlayheadState;
}

export interface IAudioHubControl {
    setDjFilter(norm: number): void;
    getDjFilter(): number;
    setMusicMuted(muted: boolean): void;
    readonly isMusicMuted: boolean;
}

export interface IClubNetwork {
    broadcastDJTrack(trackId: number, djUser: string): void;
    broadcastClubFx(payload: ClubFxEvent): void;
}

export interface ClubControllerDeps {
    clubAudio?: IClubAudio;
    groovebox?: IGrooveboxAudio;
    audioHub?: IAudioHubControl;
    now?: () => number;
}

export class ClubMusicController {
    private clubAudio: IClubAudio;
    private groovebox: IGrooveboxAudio;
    private hub: IAudioHubControl;
    private now: () => number;
    private network: IClubNetwork | null = null;

    private localUserId = '';
    private localUsername = 'guest';
    private isGuest = true;
    private zone: WorldZoneName = 'casino';

    private uiMode: MusicUiMode = 'closed';
    private cueMode: MusicCueMode = 'local';
    private localPreviewPlaying = false;
    private activePunchFx: GrooveboxPunchFxId | null = null;
    private myEpoch = 0;

    private roomState: ClubRoomState = {
        sourceMode: 'deck',
        trackId: 1,
        djUser: 'Club Neon',
        trackQueue: [],
        filterNorm: 0,
        tempoRatio: 1,
        grooveboxPattern: null,
        grooveboxFx: null,
        djLease: null
    };

    private localCuePattern: GrooveboxPattern = getGrooveboxPreset('berlin_acid');

    // Rate-limit / coalesce timers
    private stepCoalesceTimer: ReturnType<typeof setTimeout> | null = null;
    private knobThrottleTimer: ReturnType<typeof setTimeout> | null = null;
    private knobTrailingPending = false;
    private knobLastSentMs = -Infinity;
    private filterThrottleTimer: ReturnType<typeof setTimeout> | null = null;
    private filterTrailingPending = false;
    private filterLastSentMs = -Infinity;
    private syncReplyTimer: ReturnType<typeof setTimeout> | null = null;

    private listeners = new Set<(view: ClubControllerView) => void>();

    constructor(deps: ClubControllerDeps = {}) {
        this.clubAudio = deps.clubAudio ?? clubAudio;
        this.groovebox = deps.groovebox ?? pocketGroovebox;
        this.hub = deps.audioHub ?? audioHub;
        this.now = deps.now ?? (() => Date.now());
    }

    public setIdentity(userId: string, username: string, isGuest: boolean): void {
        this.localUserId = userId;
        this.localUsername = username || 'guest';
        this.isGuest = isGuest;
        this.emit();
    }

    public setNetwork(network: IClubNetwork | null): void {
        this.network = network;
    }

    public subscribe(listener: (view: ClubControllerView) => void): () => void {
        this.listeners.add(listener);
        listener(this.getView());
        return () => this.listeners.delete(listener);
    }

    private emit(): void {
        if (this.listeners.size === 0) return;
        const view = this.getView();
        for (const fn of this.listeners) {
            fn(view);
        }
    }

    public getView(): ClubControllerView {
        const amIHolder = this.amILeaseHolder();
        const isPlaying = this.clubAudio.isPlaying() || this.groovebox.isPlaying();
        return {
            uiMode: this.uiMode,
            sourceMode: this.roomState.sourceMode,
            cueMode: this.cueMode,
            isPlaying,
            localPreviewPlaying: this.localPreviewPlaying,
            isMusicMuted: this.hub.isMusicMuted,
            isGuest: this.isGuest,
            zone: this.zone,
            roomState: {
                ...this.roomState,
                trackQueue: [...this.roomState.trackQueue],
                grooveboxPattern: this.roomState.grooveboxPattern
                    ? clonePattern(this.roomState.grooveboxPattern)
                    : null,
                djLease: this.roomState.djLease ? { ...this.roomState.djLease } : null
            },
            localCuePattern: clonePattern(this.localCuePattern),
            activePunchFx: this.activePunchFx,
            amILeaseHolder: amIHolder,
            canGoLive: !this.isGuest && this.zone === 'casino'
        };
    }

    public getPlayheadState(audioTime?: number): PlayheadState {
        return this.groovebox.getPlayheadState(audioTime);
    }

    public isLeaseActive(lease: DjLease | null = this.roomState.djLease): boolean {
        if (!lease) return false;
        return this.now() - lease.lastActivityMs < DJ_LEASE_TTL_MS;
    }

    public amILeaseHolder(): boolean {
        if (!this.localUserId || this.isGuest) return false;
        const lease = this.roomState.djLease;
        return Boolean(lease && lease.djId === this.localUserId && this.isLeaseActive(lease));
    }

    /** Deterministic conflict resolution: higher epoch wins, then lexicographically greater djId. */
    private shouldAcceptLease(incomingDjId: string, incomingEp: number): boolean {
        const cur = this.roomState.djLease;
        if (!cur || !this.isLeaseActive(cur)) return true;
        if (cur.djId === incomingDjId) return incomingEp >= cur.ep;
        if (incomingEp > cur.ep) return true;
        if (incomingEp < cur.ep) return false;
        return incomingDjId > cur.djId;
    }

    private claimLocalLease(): DjLease {
        const curEp = this.roomState.djLease?.ep ?? 0;
        this.myEpoch = Math.max(this.myEpoch, curEp) + 1;
        const lease: DjLease = {
            djId: this.localUserId,
            djUsername: this.localUsername,
            ep: this.myEpoch,
            lastActivityMs: this.now()
        };
        this.roomState.djLease = lease;
        this.roomState.djUser = this.localUsername;
        return lease;
    }

    private clearTimers(): void {
        if (this.stepCoalesceTimer !== null) {
            clearTimeout(this.stepCoalesceTimer);
            this.stepCoalesceTimer = null;
        }
        if (this.knobThrottleTimer !== null) {
            clearTimeout(this.knobThrottleTimer);
            this.knobThrottleTimer = null;
        }
        this.knobTrailingPending = false;
        if (this.filterThrottleTimer !== null) {
            clearTimeout(this.filterThrottleTimer);
            this.filterThrottleTimer = null;
        }
        this.filterTrailingPending = false;
        if (this.syncReplyTimer !== null) {
            clearTimeout(this.syncReplyTimer);
            this.syncReplyTimer = null;
        }
    }

    // -------------------------------------------------------------------------
    // UI Mode Transitions
    // -------------------------------------------------------------------------

    public openDeck(): void {
        this.uiMode = 'deck';
        this.emit();
    }

    /** Opens PO-98 in Local Cue without interrupting room audio until user presses Play/Step. */
    public openSynthDock(): void {
        this.uiMode = 'synth_dock';
        if (!this.amILeaseHolder()) {
            this.cueMode = 'local';
            // Seed cue sketchpad from live groovebox if one is playing & local cue hasn't been touched
            if (this.roomState.grooveboxPattern && !this.localPreviewPlaying) {
                this.localCuePattern = clonePattern(this.roomState.grooveboxPattern);
            }
        }
        this.emit();
    }

    public minimizeSynth(): void {
        if (this.uiMode === 'synth_dock') {
            this.uiMode = 'synth_mini';
            this.emit();
        }
    }

    public expandSynth(): void {
        if (this.uiMode === 'synth_mini' || this.uiMode === 'deck') {
            this.uiMode = 'synth_dock';
            this.emit();
        }
    }

    public closeUi(): void {
        this.uiMode = 'closed';
        this.setPunchFx(null);
        if (this.cueMode === 'local' && this.localPreviewPlaying) {
            this.localPreviewPlaying = false;
            this.groovebox.stop();
            this.restoreRoomPlayback();
        }
        this.emit();
    }

    private restoreRoomPlayback(): void {
        if (this.zone !== 'casino' || this.hub.isMusicMuted) return;
        if (this.roomState.sourceMode === 'groovebox' && this.roomState.grooveboxPattern) {
            this.clubAudio.stop();
            this.hub.setDjFilter(0);
            this.groovebox.start(this.roomState.grooveboxPattern);
            this.groovebox.setPunchFx(this.roomState.grooveboxFx);
        } else {
            this.groovebox.stop();
            this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
            this.hub.setDjFilter(this.roomState.filterNorm);
            this.clubAudio.playTrack(this.roomState.trackId);
        }
    }

    // -------------------------------------------------------------------------
    // Local Cue & Live Groovebox Actions
    // -------------------------------------------------------------------------

    public toggleSynthPlay(): void {
        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            if (this.groovebox.isPlaying()) {
                this.groovebox.stop();
                this.releaseLease();
            } else {
                this.clubAudio.stop();
                this.hub.setDjFilter(0);
                this.roomState.sourceMode = 'groovebox';
                this.groovebox.start(this.roomState.grooveboxPattern ?? this.localCuePattern);
                this.sendGrooveboxSnapshotNow();
            }
            this.emit();
            return;
        }

        // Local Cue preview
        if (this.localPreviewPlaying) {
            this.localPreviewPlaying = false;
            this.groovebox.stop();
            this.restoreRoomPlayback();
        } else {
            this.localPreviewPlaying = true;
            this.clubAudio.stop();
            this.hub.setDjFilter(0);
            this.groovebox.start(this.localCuePattern);
        }
        this.emit();
    }

    public updatePattern(next: GrooveboxPattern, kind: 'step' | 'knob' | 'instant' = 'step'): void {
        const cloned = clonePattern(next);
        this.localCuePattern = cloned;

        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            this.roomState.grooveboxPattern = clonePattern(cloned);
            this.roomState.djLease!.lastActivityMs = this.now();
            this.groovebox.setPattern(cloned);
            if (kind === 'instant') {
                this.sendGrooveboxSnapshotNow();
            } else if (kind === 'knob') {
                this.scheduleKnobBroadcast();
            } else {
                this.scheduleStepBroadcast();
            }
        } else if (this.localPreviewPlaying) {
            this.groovebox.setPattern(cloned);
        }
        this.emit();
    }

    public setPunchFx(fx: GrooveboxPunchFxId | null): void {
        if (this.activePunchFx === fx) return;
        this.activePunchFx = fx;
        if (this.groovebox.isPlaying() || this.localPreviewPlaying) {
            this.groovebox.setPunchFx(fx);
        }
        if (this.cueMode === 'live' && this.amILeaseHolder() && this.zone === 'casino') {
            this.roomState.grooveboxFx = fx;
            this.roomState.djLease!.lastActivityMs = this.now();
            this.network?.broadcastClubFx({
                kind: 'gb_fx',
                djId: this.localUserId,
                fx,
                ts: this.now()
            });
        }
        this.emit();
    }

    public goLive(): { ok: true } | { ok: false; reason: 'auth_required' | 'wrong_zone' } {
        if (this.isGuest || !this.localUserId) {
            return { ok: false, reason: 'auth_required' };
        }
        if (this.zone !== 'casino') {
            return { ok: false, reason: 'wrong_zone' };
        }
        const lease = this.claimLocalLease();
        this.cueMode = 'live';
        this.localPreviewPlaying = false;
        this.roomState.sourceMode = 'groovebox';
        this.roomState.grooveboxPattern = clonePattern(this.localCuePattern);
        this.roomState.djUser = lease.djUsername;

        // Exclusive authority: stop DJ deck & flatten deck filter
        this.clubAudio.stop();
        this.hub.setDjFilter(0);
        this.groovebox.setPattern(this.roomState.grooveboxPattern);
        if (!this.groovebox.isPlaying()) {
            this.groovebox.start(this.roomState.grooveboxPattern);
        }
        this.sendGrooveboxSnapshotNow();
        this.emit();
        return { ok: true };
    }

    public stopLive(): void {
        this.releaseLease();
        this.cueMode = 'local';
        this.emit();
    }

    public releaseLease(): void {
        const lease = this.roomState.djLease;
        if (lease && lease.djId === this.localUserId) {
            if (this.zone === 'casino') {
                this.network?.broadcastClubFx({
                    kind: 'dj_lease_release',
                    djId: this.localUserId,
                    ep: lease.ep,
                    ts: this.now()
                });
            }
            this.roomState.djLease = null;
        }
        this.clearTimers();
    }

    // -------------------------------------------------------------------------
    // DJ Deck Actions (Exclusive with Groovebox)
    // -------------------------------------------------------------------------

    public dropDeckTrack(trackId: number, claimBroadcast = true): void {
        this.groovebox.stop();
        this.localPreviewPlaying = false;
        this.activePunchFx = null;
        this.cueMode = 'local';
        this.roomState.sourceMode = 'deck';
        this.roomState.trackId = trackId;
        this.roomState.grooveboxFx = null;

        if (claimBroadcast && !this.isGuest && this.zone === 'casino') {
            const lease = this.claimLocalLease();
            this.roomState.djUser = lease.djUsername;
            this.network?.broadcastDJTrack(trackId, lease.djUsername);
        }
        if (!this.hub.isMusicMuted) {
            this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
            this.hub.setDjFilter(this.roomState.filterNorm);
            this.clubAudio.playTrack(trackId);
        }
        this.emit();
    }

    public setDeckFilter(norm: number, tempoRatio?: number): void {
        const clampedFilter = clampFilterNorm(norm);
        const clampedTempo = tempoRatio !== undefined ? clampTempoRatio(tempoRatio) : this.roomState.tempoRatio;
        this.roomState.filterNorm = clampedFilter;
        this.roomState.tempoRatio = clampedTempo;

        if (this.roomState.sourceMode === 'deck' && !this.localPreviewPlaying) {
            this.hub.setDjFilter(clampedFilter);
            this.clubAudio.setTempoRatio(clampedTempo);
        }
        if (this.amILeaseHolder() && this.zone === 'casino') {
            this.roomState.djLease!.lastActivityMs = this.now();
            this.scheduleFilterBroadcast();
        }
        this.emit();
    }

    public enqueueDeckTrack(trackId: number): void {
        this.roomState.trackQueue = enqueueTrack(this.roomState.trackQueue, trackId);
        if (this.zone === 'casino') {
            this.network?.broadcastClubFx({
                kind: 'queue_sync',
                queue: [...this.roomState.trackQueue],
                djUser: this.localUsername,
                ts: this.now()
            });
        }
        this.emit();
    }

    public removeDeckQueuedTrack(idx: number): void {
        this.roomState.trackQueue = removeQueuedTrack(this.roomState.trackQueue, idx);
        if (this.zone === 'casino') {
            this.network?.broadcastClubFx({
                kind: 'queue_sync',
                queue: [...this.roomState.trackQueue],
                djUser: this.localUsername,
                ts: this.now()
            });
        }
        this.emit();
    }

    public playNextQueuedTrack(): boolean {
        const { nextTrackId, remaining } = dequeueNextTrack(this.roomState.trackQueue);
        if (nextTrackId === null) return false;
        this.roomState.trackQueue = remaining;
        this.dropDeckTrack(nextTrackId, !this.isGuest);
        if (this.zone === 'casino') {
            this.network?.broadcastClubFx({
                kind: 'queue_sync',
                queue: [...this.roomState.trackQueue],
                djUser: this.localUsername,
                ts: this.now()
            });
        }
        return true;
    }

    /** Lease-gated bar-complete auto-advance (prevents 15-client split-brain!). */
    public handleBarCompleted(): boolean {
        if (this.roomState.sourceMode !== 'deck') return false;
        if (!this.amILeaseHolder()) return false;
        if (this.roomState.trackQueue.length === 0) return false;
        return this.playNextQueuedTrack();
    }

    // -------------------------------------------------------------------------
    // Throttled / Coalesced Outbound Sync
    // -------------------------------------------------------------------------

    private sendGrooveboxSnapshotNow(): void {
        if (this.zone !== 'casino' || !this.network || !this.roomState.grooveboxPattern) return;
        const lease = this.roomState.djLease;
        if (!lease || lease.djId !== this.localUserId) return;
        lease.lastActivityMs = this.now();
        this.network.broadcastClubFx({
            kind: 'gb_snap',
            djId: this.localUserId,
            djUser: this.localUsername,
            ep: lease.ep,
            beat: Math.round(this.groovebox.getBeatPosition() * 100) / 100,
            snap: encodeGrooveboxSnapshot(this.roomState.grooveboxPattern),
            ts: this.now()
        });
    }

    private scheduleStepBroadcast(): void {
        if (this.stepCoalesceTimer !== null) return;
        this.stepCoalesceTimer = setTimeout(() => {
            this.stepCoalesceTimer = null;
            this.sendGrooveboxSnapshotNow();
        }, STEP_COALESCE_MS);
    }

    private scheduleKnobBroadcast(): void {
        const now = this.now();
        const elapsed = now - this.knobLastSentMs;
        if (elapsed >= KNOB_THROTTLE_MS && this.knobThrottleTimer === null) {
            this.knobLastSentMs = now;
            this.sendGrooveboxSnapshotNow();
            return;
        }
        this.knobTrailingPending = true;
        if (this.knobThrottleTimer === null) {
            const wait = Math.max(0, KNOB_THROTTLE_MS - elapsed);
            this.knobThrottleTimer = setTimeout(() => {
                this.knobThrottleTimer = null;
                if (this.knobTrailingPending) {
                    this.knobTrailingPending = false;
                    this.knobLastSentMs = this.now();
                    this.sendGrooveboxSnapshotNow();
                }
            }, wait);
        }
    }

    private sendFilterNow(): void {
        if (this.zone !== 'casino' || !this.network) return;
        this.network.broadcastClubFx({
            kind: 'filter',
            filterNorm: this.roomState.filterNorm,
            tempoRatio: this.roomState.tempoRatio,
            user: this.localUsername,
            ts: this.now()
        });
    }

    private scheduleFilterBroadcast(): void {
        const now = this.now();
        const elapsed = now - this.filterLastSentMs;
        if (elapsed >= KNOB_THROTTLE_MS && this.filterThrottleTimer === null) {
            this.filterLastSentMs = now;
            this.sendFilterNow();
            return;
        }
        this.filterTrailingPending = true;
        if (this.filterThrottleTimer === null) {
            const wait = Math.max(0, KNOB_THROTTLE_MS - elapsed);
            this.filterThrottleTimer = setTimeout(() => {
                this.filterThrottleTimer = null;
                if (this.filterTrailingPending) {
                    this.filterTrailingPending = false;
                    this.filterLastSentMs = this.now();
                    this.sendFilterNow();
                }
            }, wait);
        }
    }

    private scheduleCoalescedSyncReply(): void {
        if (this.syncReplyTimer !== null) return;
        this.syncReplyTimer = setTimeout(() => {
            this.syncReplyTimer = null;
            if (!this.amILeaseHolder() || this.zone !== 'casino') return;
            if (this.roomState.sourceMode === 'groovebox' && this.roomState.grooveboxPattern) {
                this.sendGrooveboxSnapshotNow();
            } else {
                this.network?.broadcastDJTrack(this.roomState.trackId, this.localUsername);
                if (this.roomState.trackQueue.length > 0) {
                    this.network?.broadcastClubFx({
                        kind: 'queue_sync',
                        queue: [...this.roomState.trackQueue],
                        djUser: this.localUsername,
                        ts: this.now()
                    });
                }
            }
        }, SYNC_REPLY_COALESCE_MS);
    }

    // -------------------------------------------------------------------------
    // Inbound Network Events
    // -------------------------------------------------------------------------

    public handleRemoteDjTrack(trackId: number, djUser: string): void {
        this.roomState.sourceMode = 'deck';
        this.roomState.trackId = trackId;
        this.roomState.djUser = djUser || 'Club Neon';
        this.roomState.grooveboxFx = null;

        // If user is in Local Cue auditioning their own sketchpad, update roomState silently
        if (!this.localPreviewPlaying && this.zone === 'casino') {
            this.groovebox.stop();
            this.cueMode = 'local';
            if (!this.hub.isMusicMuted) {
                this.hub.setDjFilter(this.roomState.filterNorm);
                this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
                this.clubAudio.playTrack(trackId);
            }
        }
        this.emit();
    }

    public handleRemoteClubFx(ev: ClubFxEvent): void {
        if (ev.kind === 'gb_sync_req') {
            if (this.amILeaseHolder() && this.zone === 'casino' && ev.requesterId !== this.localUserId) {
                this.scheduleCoalescedSyncReply();
            }
            return;
        }

        if (ev.kind === 'dj_lease_release') {
            const cur = this.roomState.djLease;
            if (cur && cur.djId === ev.djId && ev.ep >= cur.ep) {
                this.roomState.djLease = null;
                this.roomState.grooveboxFx = null;
                if (!this.localPreviewPlaying && this.roomState.sourceMode === 'groovebox') {
                    this.groovebox.setPunchFx(null);
                }
                this.emit();
            }
            return;
        }

        if (ev.kind === 'gb_snap') {
            const decoded = decodeGrooveboxSnapshot(ev.snap);
            if (!decoded) return;
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;

            this.roomState.djLease = {
                djId: ev.djId,
                djUsername: ev.djUser || 'DJ',
                ep: ev.ep,
                lastActivityMs: this.now()
            };
            this.roomState.sourceMode = 'groovebox';
            this.roomState.djUser = ev.djUser || 'DJ';
            this.roomState.grooveboxPattern = decoded;

            // Keep local cue playback uninterrupted; only update engine if following room
            if (!this.localPreviewPlaying && this.zone === 'casino') {
                if (this.cueMode === 'live' && ev.djId !== this.localUserId) {
                    this.cueMode = 'local';
                }
                this.clubAudio.stop();
                this.hub.setDjFilter(0);
                if (!this.hub.isMusicMuted) {
                    if (this.groovebox.isPlaying()) {
                        this.groovebox.setPattern(decoded);
                    } else {
                        this.groovebox.start(decoded);
                    }
                    if (Number.isFinite(ev.beat)) {
                        this.groovebox.syncPhase(ev.beat);
                    }
                }
            }
            this.emit();
            return;
        }

        if (ev.kind === 'gb_fx') {
            const cur = this.roomState.djLease;
            if (!cur || cur.djId !== ev.djId) return;
            cur.lastActivityMs = this.now();
            this.roomState.grooveboxFx = ev.fx;
            if (!this.localPreviewPlaying && this.roomState.sourceMode === 'groovebox') {
                this.groovebox.setPunchFx(ev.fx);
            }
            this.emit();
            return;
        }

        if (ev.kind === 'filter') {
            this.roomState.filterNorm = clampFilterNorm(ev.filterNorm);
            this.roomState.tempoRatio = clampTempoRatio(ev.tempoRatio);
            if (!this.localPreviewPlaying && this.roomState.sourceMode === 'deck') {
                this.hub.setDjFilter(this.roomState.filterNorm);
                this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
            }
            this.emit();
            return;
        }

        if (ev.kind === 'queue_sync') {
            if (Array.isArray(ev.queue)) {
                this.roomState.trackQueue = ev.queue.slice(0, 3);
                this.emit();
            }
        }
    }

    public handlePeerLeft(peerId: string): void {
        if (this.roomState.djLease && this.roomState.djLease.djId === peerId) {
            this.roomState.djLease = null;
            this.roomState.grooveboxFx = null;
            if (!this.localPreviewPlaying && this.roomState.sourceMode === 'groovebox') {
                this.groovebox.setPunchFx(null);
            }
            this.emit();
        }
    }

    public handlePeerZoneChanged(peerId: string, prevZone: WorldZoneName, nextZone: WorldZoneName): void {
        if (prevZone === 'casino' && nextZone !== 'casino') {
            this.handlePeerLeft(peerId);
        }
    }

    // -------------------------------------------------------------------------
    // Zone Transitions & Cleanup
    // -------------------------------------------------------------------------

    public setZone(nextZone: WorldZoneName): void {
        const prev = this.zone;
        if (prev === 'casino' && nextZone !== 'casino') {
            if (this.amILeaseHolder()) {
                this.releaseLease();
            }
            this.groovebox.stop();
            this.hub.setDjFilter(0);
            this.localPreviewPlaying = false;
            this.activePunchFx = null;
            this.cueMode = 'local';
            this.uiMode = 'closed';
            this.clearTimers();
        }
        this.zone = nextZone;
        this.emit();
    }

    public dispose(): void {
        this.clearTimers();
        this.groovebox.stop();
        this.hub.setDjFilter(0);
        this.localPreviewPlaying = false;
        this.activePunchFx = null;
        this.uiMode = 'closed';
        this.listeners.clear();
    }
}
