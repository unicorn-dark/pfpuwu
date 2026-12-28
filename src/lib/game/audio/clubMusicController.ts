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
    decodeGrooveboxSnap2,
    decodeGrooveboxSnapshot,
    encodeGrooveboxSnapshot,
    getGrooveboxPreset,
    type GrooveboxPattern,
    type GrooveboxPunchFxId,
    type GrooveboxSnap2Input,
    type GrooveboxWireSnap2
} from '$lib/game/activities/grooveboxModel';
import {
    projectV2ToSnap2,
    projectV2ToV1Snapshot,
    snap2ToProjectV2,
    snap2ToV1DisplayPattern,
    type GrooveboxProjectV2
} from '$lib/game/activities/grooveboxProjectV2';
import {
    createEmptyStreamState,
    type ClubStreamState,
    type ClubStreamTrack
} from '$lib/game/activities/clubStreamTypes';
import { audioHub } from './audioHub';

const MAX_STREAM_QUEUE = 8;
const STREAM_ALLOWED_HOSTS: Record<'youtube' | 'soundcloud' | 'spotify', string[]> = {
    youtube: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'],
    soundcloud: ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'],
    spotify: ['open.spotify.com']
};

function cleanStreamStr(v: unknown, fallback: string, maxLen: number): string {
    if (typeof v !== 'string') return fallback;
    const t = v.replace(/[\r\n\t]+/g, ' ').trim();
    return t ? t.slice(0, maxLen) : fallback;
}

function sanitizeStreamTrack(raw: unknown): ClubStreamTrack | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const p = o.provider;
    if (p !== 'youtube' && p !== 'soundcloud' && p !== 'spotify') return null;
    if (typeof o.canonicalUrl !== 'string' || typeof o.mediaId !== 'string') return null;
    let u: URL;
    try {
        u = new URL(o.canonicalUrl);
    } catch {
        return null;
    }
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
    if (!STREAM_ALLOWED_HOSTS[p].includes(u.hostname.toLowerCase())) return null;
    const mediaId = cleanStreamStr(o.mediaId, '', 200);
    if (!mediaId) return null;
    if (p === 'youtube' && !/^[A-Za-z0-9_-]{11}$/.test(mediaId)) return null;
    if (p === 'soundcloud' && u.pathname.split('/').filter(Boolean).length < 2) return null;
    if (p === 'spotify' && (!/^[A-Za-z0-9]{22}$/.test(mediaId) || !u.pathname.includes('/track/'))) return null;
    const thumb =
        typeof o.thumbnailUrl === 'string' && o.thumbnailUrl.startsWith('https://')
            ? o.thumbnailUrl.slice(0, 300)
            : undefined;
    const dur =
        typeof o.durationSec === 'number' && Number.isFinite(o.durationSec) && o.durationSec > 0
            ? Math.min(43200, Math.round(o.durationSec))
            : undefined;
    return {
        uid: cleanStreamStr(o.uid, `${p}_${mediaId}`, 80),
        provider: p,
        mediaId,
        canonicalUrl: u.toString(),
        title: cleanStreamStr(o.title, `${p.toUpperCase()} Track`, 120),
        author: cleanStreamStr(o.author, p, 80),
        ...(thumb ? { thumbnailUrl: thumb } : {}),
        addedBy: cleanStreamStr(o.addedBy, 'DJ', 40),
        addedById: cleanStreamStr(o.addedById, '', 80),
        ...(dur ? { durationSec: dur } : {})
    };
}
import { clubAudio } from './clubAudioEngine';
import { lazyPocketGroovebox } from './lazyPocketGroovebox';
import type { PlayheadState } from './pocketGroovebox';

export const DJ_LEASE_TTL_MS = 45_000;
export const GB_BEAT_KEEPALIVE_MS = 15_000;
export const STEP_COALESCE_MS = 100;
export const KNOB_THROTTLE_MS = 180;
export const SYNC_REPLY_COALESCE_MS = 250;

export type MusicSourceMode = 'deck' | 'groovebox' | 'stream';
export type MusicCueMode = 'local' | 'live';
export type MusicUiMode = 'closed' | 'deck' | 'synth_dock' | 'synth_mini' | 'synth_studio';
export type WorldZoneName = 'casino' | 'forest' | 'museum';
export type BankQuantizeMode = 'bar' | 'step16';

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
    grooveboxSnap2: GrooveboxSnap2Input | null;
    grooveboxFx: GrooveboxPunchFxId | null;
    djLease: DjLease | null;
    streamState: ClubStreamState;
}

export interface ClubControllerView {
    uiMode: MusicUiMode;
    sourceMode: MusicSourceMode;
    cueMode: MusicCueMode;
    isPlaying: boolean;
    isGrooveboxPlaying: boolean;
    isCuePlaying: boolean;
    isRoomPlaying: boolean;
    localPreviewPlaying: boolean;
    localCueDirty: boolean;
    isMusicMuted: boolean;
    isGuest: boolean;
    zone: WorldZoneName;
    roomState: ClubRoomState;
    localCuePattern: GrooveboxPattern;
    activePunchFx: GrooveboxPunchFxId | null;
    amILeaseHolder: boolean;
    canGoLive: boolean;
    bankQuantize: BankQuantizeMode;
    carryStream: boolean;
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
    setV2Project?(proj: GrooveboxProjectV2): void;
    startV2?(proj: GrooveboxProjectV2, startPatternIdx?: number, songMode?: boolean): void;
    teardownIfIdle?(delayMs?: number): void;
    setPunchFx(fx: GrooveboxPunchFxId | null): void;
    getBeatPosition(): number;
    syncPhase(beatPos: number): void;
    getPlayheadState(audioTime?: number): PlayheadState;
    requestBankJump?(bankIdx: number, quantize: BankQuantizeMode): void;
    syncPatternPhase?(patternIdx: number, stepFrac: number, force?: boolean): void;
}

export interface IAudioHubControl {
    setDjFilter(norm: number): void;
    getDjFilter(): number;
    setMusicMuted(muted: boolean): void;
    readonly isMusicMuted: boolean;
}

export interface IClubNetwork {
    broadcastDJTrack(trackId: number, djUser: string, meta?: { djId?: string; ep?: number }): void;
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
    private localCueDirty = false;
    private userPausedSynth = false;
    private bankQuantize: BankQuantizeMode = 'bar';
    private activePunchFx: GrooveboxPunchFxId | null = null;
    private myEpoch = 0;
    private maxSeenEpoch = 0;
    private liveRev = 0;
    private syncReplyWantsV2 = false;
    private liveSnap2Provider: ((bar: number, step: number) => GrooveboxWireSnap2 | null) | null = null;
    private streamPosProvider: (() => number) | null = null;
    private streamKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
    private casinoPeerIdsProvider: (() => string[]) | null = null;
    private departedDjIds = new Map<string, number>();
    private casinoReentryGraceTimer: ReturnType<typeof setTimeout> | null = null;
    private carryStreamAcrossZones = false;
    private lastReportedDurUid = '';
    private selfHealReqTimer: ReturnType<typeof setTimeout> | null = null;
    private liveV2Mode = false;
    private liveV2Project: GrooveboxProjectV2 | null = null;
    private liveV2PatternIdx = 0;
    private roomV2Project: GrooveboxProjectV2 | null = null;

    private roomState: ClubRoomState = {
        sourceMode: 'deck',
        trackId: 1,
        djUser: 'Club Neon',
        trackQueue: [],
        filterNorm: 0,
        tempoRatio: 1,
        grooveboxPattern: null,
        grooveboxSnap2: null,
        grooveboxFx: null,
        djLease: null,
        streamState: createEmptyStreamState()
    };

    private localCuePattern: GrooveboxPattern = getGrooveboxPreset('berlin_acid');

    // Rate-limit / coalesce / keepalive timers
    private stepCoalesceTimer: ReturnType<typeof setTimeout> | null = null;
    private knobThrottleTimer: ReturnType<typeof setTimeout> | null = null;
    private knobTrailingPending = false;
    private knobLastSentMs = -Infinity;
    private filterThrottleTimer: ReturnType<typeof setTimeout> | null = null;
    private filterTrailingPending = false;
    private filterLastSentMs = -Infinity;
    private syncReplyTimer: ReturnType<typeof setTimeout> | null = null;
    private beatKeepaliveTimer: ReturnType<typeof setInterval> | null = null;

    private listeners = new Set<(view: ClubControllerView) => void>();

    constructor(deps: ClubControllerDeps = {}) {
        this.clubAudio = deps.clubAudio ?? clubAudio;
        this.groovebox = deps.groovebox ?? lazyPocketGroovebox;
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

    public setLiveSnap2Provider(provider: ((bar: number, step: number) => GrooveboxWireSnap2 | null) | null): void {
        this.liveSnap2Provider = provider;
    }

    public setStreamPosProvider(provider: (() => number) | null): void {
        this.streamPosProvider = provider;
    }

    public setCasinoPeerIdsProvider(provider: (() => string[]) | null): void {
        this.casinoPeerIdsProvider = provider;
    }

    public setCarryStream(enabled: boolean): void {
        this.carryStreamAcrossZones = enabled;
        if (!enabled && this.zone !== 'casino' && this.roomState.sourceMode === 'stream') {
            this.roomState.streamState.active = null;
            this.roomState.streamState.isPlaying = false;
            this.roomState.streamState.posSec = 0;
            this.roomState.streamState.queue = [];
            this.roomState.sourceMode = 'deck';
            if (!this.hub.isMusicMuted) {
                this.clubAudio.playTrack(this.roomState.trackId);
            }
        }
        this.emit();
    }

    private noteEpoch(ep: number | undefined): void {
        if (typeof ep === 'number' && Number.isFinite(ep) && ep > this.maxSeenEpoch) {
            this.maxSeenEpoch = ep;
        }
    }

    private pruneDepartedDjs(): void {
        const now = this.now();
        for (const [id, until] of this.departedDjIds) {
            if (until <= now) this.departedDjIds.delete(id);
        }
    }

    /**
     * Deterministic Custodian Election in Casino:
     * 0 = active lease holder (or lowest authenticated Casino peer ID when lease is absent/departed)
     * k > 0 = backup responder rank for jittered cancellable sync replies
     * -1 = not eligible (guest, outside Casino, or another active non-departed lease holder exists)
     */
    public getCustodianRank(): number {
        if (this.zone !== 'casino' || !this.localUserId || this.isGuest) return -1;
        this.pruneDepartedDjs();
        if (this.amILeaseHolder()) return 0;
        const cur = this.roomState.djLease;
        if (cur && this.isLeaseActive(cur) && !this.departedDjIds.has(cur.djId)) {
            return -1;
        }
        const remoteIds = this.casinoPeerIdsProvider ? this.casinoPeerIdsProvider() : [];
        const unique = new Set<string>([this.localUserId]);
        for (const id of remoteIds) {
            if (id && !id.startsWith('user_') && !this.departedDjIds.has(id)) {
                unique.add(id);
            }
        }
        const sorted = Array.from(unique).sort();
        return sorted.indexOf(this.localUserId);
    }

    private cancelCasinoReentryGrace(): void {
        if (this.casinoReentryGraceTimer !== null) {
            clearTimeout(this.casinoReentryGraceTimer);
            this.casinoReentryGraceTimer = null;
        }
    }

    private cancelSyncReplyTimer(): void {
        if (this.syncReplyTimer !== null) {
            clearTimeout(this.syncReplyTimer);
            this.syncReplyTimer = null;
        }
    }

    private scheduleSelfHealSyncReq(): void {
        if (this.zone !== 'casino' || this.selfHealReqTimer !== null || !this.network) return;
        this.selfHealReqTimer = setTimeout(() => {
            this.selfHealReqTimer = null;
            if (this.zone !== 'casino' || !this.network) return;
            this.network.broadcastClubFx({
                kind: 'gb_sync_req',
                requesterId: this.localUserId,
                v: 2,
                ts: this.now()
            });
        }, 180 + Math.floor(Math.random() * 240));
    }

    private persistStream(
        op: 'play' | 'state' | 'queue' | 'stop' | 'duration',
        ep: number,
        djUser: string,
        stopped = false
    ): void {
        const snapshot: ClubStreamState = {
            ...this.roomState.streamState,
            active: this.roomState.streamState.active ? { ...this.roomState.streamState.active } : null,
            queue: this.roomState.streamState.queue.map((t) => ({ ...t }))
        };
        const djId = this.localUserId;
        const nowMs = this.now();
        void import('./clubStreamPersistence')
            .then((m) => {
                m.saveLocalStreamMirror(snapshot, ep, djId, djUser, stopped, nowMs);
                if (!this.isGuest && this.localUserId) {
                    m.saveClubStreamRemote(op, ep, djUser, snapshot, stopped);
                }
            })
            .catch(() => {});
    }

    private estimateStreamPosSec(): number {
        const st = this.roomState.streamState;
        if (!st.active) return 0;
        const live = this.streamPosProvider ? this.streamPosProvider() : -1;
        // Guard against unready/buffering players returning 0 and rewinding the whole room!
        if (Number.isFinite(live) && live > 0.25) return Math.round(live * 100) / 100;
        if (!st.isPlaying || st.updatedAtMs <= 0) return Math.max(0, st.posSec);
        return Math.max(0, st.posSec + (this.now() - st.updatedAtMs) / 1000);
    }

    public reportStreamDuration(uid: string, durationSec: number): void {
        const active = this.roomState.streamState.active;
        if (!active || active.uid !== uid) return;
        if (!Number.isFinite(durationSec) || durationSec <= 10 || durationSec > 43200) return;
        if (this.lastReportedDurUid === uid && active.durationSec && Math.abs(active.durationSec - durationSec) < 2) return;
        this.lastReportedDurUid = uid;
        active.durationSec = Math.round(durationSec);
        if (this.getCustodianRank() === 0 && !this.isGuest) {
            const ep = this.roomState.djLease?.ep ?? this.maxSeenEpoch;
            this.persistStream('duration', ep, this.roomState.djUser || this.localUsername, false);
        }
    }

    private stopStreamKeepalive(): void {
        if (this.streamKeepaliveTimer !== null) {
            clearInterval(this.streamKeepaliveTimer);
            this.streamKeepaliveTimer = null;
        }
    }

    private startStreamKeepalive(): void {
        this.stopStreamKeepalive();
        if (this.roomState.sourceMode !== 'stream' || !this.roomState.streamState.active) return;
        this.streamKeepaliveTimer = setInterval(() => {
            if (
                this.zone !== 'casino' ||
                this.roomState.sourceMode !== 'stream' ||
                !this.roomState.streamState.active ||
                this.getCustodianRank() !== 0
            ) {
                this.stopStreamKeepalive();
                return;
            }
            const now = this.now();
            const posSec = this.estimateStreamPosSec();
            const lease = this.roomState.djLease;
            const ep = lease ? lease.ep : Math.max(this.myEpoch, this.maxSeenEpoch) + 1;
            if (lease) {
                lease.lastActivityMs = now;
            } else {
                this.myEpoch = ep;
                this.noteEpoch(ep);
                this.roomState.djLease = {
                    djId: this.localUserId,
                    djUsername: this.roomState.djUser || this.localUsername,
                    ep,
                    lastActivityMs: now
                };
            }
            this.roomState.streamState.posSec = posSec;
            this.roomState.streamState.updatedAtMs = now;
            this.network?.broadcastClubFx({
                kind: 'stream_state',
                djId: this.localUserId,
                ep,
                uid: this.roomState.streamState.active.uid,
                posSec,
                isPlaying: this.roomState.streamState.isPlaying,
                ts: now
            });
        }, GB_BEAT_KEEPALIVE_MS);
    }

    public setBankQuantize(mode: BankQuantizeMode): void {
        this.bankQuantize = mode;
        this.emit();
    }

    private isStreamActiveInCasino(): boolean {
        return (
            this.zone === 'casino' &&
            this.roomState.sourceMode === 'stream' &&
            Boolean(this.roomState.streamState.active)
        );
    }

    public getView(): ClubControllerView {
        this.reconcileLazyLeaseExpiry();
        const amIHolder = this.amILeaseHolder();
        const gbPlaying = this.groovebox.isPlaying();
        const deckPlaying = this.clubAudio.isPlaying();
        const streamPlaying =
            this.isStreamActiveInCasino() &&
            this.roomState.streamState.isPlaying &&
            !this.hub.isMusicMuted;
        const isPlaying = deckPlaying || gbPlaying || streamPlaying;
        const isCuePlaying = this.localPreviewPlaying || (this.cueMode === 'live' && amIHolder && gbPlaying);
        const isRoomPlaying =
            this.isStreamActiveInCasino()
                ? streamPlaying && !this.localPreviewPlaying
                : this.zone === 'casino' && this.roomState.sourceMode === 'groovebox'
                  ? gbPlaying && !this.localPreviewPlaying
                  : deckPlaying;
        return {
            uiMode: this.uiMode,
            sourceMode: this.roomState.sourceMode,
            cueMode: this.cueMode,
            isPlaying,
            isGrooveboxPlaying: gbPlaying,
            isCuePlaying,
            isRoomPlaying,
            localPreviewPlaying: this.localPreviewPlaying,
            localCueDirty: this.localCueDirty,
            isMusicMuted: this.hub.isMusicMuted,
            isGuest: this.isGuest,
            zone: this.zone,
            roomState: {
                ...this.roomState,
                trackQueue: [...this.roomState.trackQueue],
                grooveboxPattern: this.roomState.grooveboxPattern
                    ? clonePattern(this.roomState.grooveboxPattern)
                    : null,
                grooveboxSnap2: this.roomState.grooveboxSnap2
                    ? {
                          ...this.roomState.grooveboxSnap2,
                          drums: {
                              bd: [...this.roomState.grooveboxSnap2.drums.bd],
                              sd: [...this.roomState.grooveboxSnap2.drums.sd],
                              hh: [...this.roomState.grooveboxSnap2.drums.hh],
                              cp: [...this.roomState.grooveboxSnap2.drums.cp]
                          },
                          bass: this.roomState.grooveboxSnap2.bass.map((s) => ({ ...s })),
                          lead: this.roomState.grooveboxSnap2.lead.map((s) => ({ ...s })),
                          chord: this.roomState.grooveboxSnap2.chord.map((s) => ({ ...s }))
                      }
                    : null,
                djLease: this.roomState.djLease ? { ...this.roomState.djLease } : null,
                streamState: {
                    ...this.roomState.streamState,
                    active: this.roomState.streamState.active ? { ...this.roomState.streamState.active } : null,
                    queue: this.roomState.streamState.queue.map((t) => ({ ...t }))
                }
            },
            localCuePattern: clonePattern(this.localCuePattern),
            activePunchFx: this.activePunchFx,
            amILeaseHolder: amIHolder,
            canGoLive: !this.isGuest && this.zone === 'casino',
            bankQuantize: this.bankQuantize,
            carryStream: this.carryStreamAcrossZones
        };
    }

    private reconcileLazyLeaseExpiry(): void {
        const lease = this.roomState.djLease;
        if (lease && !this.isLeaseActive(lease)) {
            const wasMine = lease.djId === this.localUserId && this.cueMode === 'live';
            this.roomState.djLease = null;
            this.stopBeatKeepalive();
            if (wasMine) {
                this.cueMode = 'local';
                if (this.roomState.grooveboxPattern) {
                    this.localCuePattern = clonePattern(this.roomState.grooveboxPattern);
                }
            }
        }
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
        this.myEpoch = Math.max(this.myEpoch, this.maxSeenEpoch, curEp) + 1;
        this.maxSeenEpoch = this.myEpoch;
        const lease: DjLease = {
            djId: this.localUserId,
            djUsername: this.localUsername,
            ep: this.myEpoch,
            lastActivityMs: this.now()
        };
        this.roomState.djLease = lease;
        this.roomState.djUser = this.localUsername;
        this.departedDjIds.delete(this.localUserId);
        return lease;
    }

    private stopBeatKeepalive(): void {
        if (this.beatKeepaliveTimer !== null) {
            clearInterval(this.beatKeepaliveTimer);
            this.beatKeepaliveTimer = null;
        }
    }

    private startBeatKeepalive(): void {
        this.stopBeatKeepalive();
        if (this.cueMode !== 'live' || !this.amILeaseHolder() || !this.groovebox.isPlaying()) return;
        this.beatKeepaliveTimer = setInterval(() => {
            if (
                this.zone !== 'casino' ||
                this.cueMode !== 'live' ||
                !this.amILeaseHolder() ||
                !this.groovebox.isPlaying()
            ) {
                this.stopBeatKeepalive();
                return;
            }
            const lease = this.roomState.djLease;
            if (!lease) {
                this.stopBeatKeepalive();
                return;
            }
            lease.lastActivityMs = this.now();
            const ph = this.groovebox.getPlayheadState();
            this.network?.broadcastClubFx({
                kind: 'gb_beat',
                djId: this.localUserId,
                ep: lease.ep,
                bar: 0,
                step: ph.step,
                rev: this.liveRev,
                ts: this.now()
            });
        }, GB_BEAT_KEEPALIVE_MS);
    }

    private clearTimers(): void {
        this.stopBeatKeepalive();
        this.stopStreamKeepalive();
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
        this.cancelSyncReplyTimer();
        this.cancelCasinoReentryGrace();
        if (this.selfHealReqTimer !== null) {
            clearTimeout(this.selfHealReqTimer);
            this.selfHealReqTimer = null;
        }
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
            // Seed cue sketchpad from live groovebox ONLY if clean & not previewing
            if (this.roomState.grooveboxPattern && !this.localPreviewPlaying && !this.localCueDirty) {
                this.localCuePattern = clonePattern(this.roomState.grooveboxPattern);
            }
        }
        this.emit();
    }

    public openSynthStudio(): void {
        this.uiMode = 'synth_studio';
        if (!this.amILeaseHolder()) {
            this.cueMode = 'local';
            if (this.roomState.grooveboxPattern && !this.localPreviewPlaying && !this.localCueDirty) {
                this.localCuePattern = clonePattern(this.roomState.grooveboxPattern);
            }
        }
        this.emit();
    }

    public minimizeSynth(): void {
        if (this.uiMode === 'synth_dock' || this.uiMode === 'synth_studio') {
            this.uiMode = 'synth_mini';
            this.emit();
        }
    }

    public expandSynth(): void {
        if (this.uiMode === 'synth_mini' || this.uiMode === 'deck' || this.uiMode === 'synth_studio') {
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
        } else {
            // Reclaim any idle 43-node preview graph without interrupting live DJ / room playback
            this.groovebox.teardownIfIdle?.(150);
        }
        this.emit();
    }

    /** Unified World Music Play/Mute toggle (single source of truth for HUD & ClubDeckModal). */
    public toggleWorldMusic(fallbackTrackId?: number): void {
        const nextMuted = !this.hub.isMusicMuted;
        this.hub.setMusicMuted(nextMuted);
        this.clubAudio.setMusicMute(nextMuted);

        if (nextMuted) {
            this.localPreviewPlaying = false;
            this.stopBeatKeepalive();
            if (this.cueMode === 'live' && this.amILeaseHolder() && this.groovebox.isPlaying()) {
                const lease = this.roomState.djLease;
                this.groovebox.stop();
                if (lease && this.zone === 'casino') {
                    this.network?.broadcastClubFx({
                        kind: 'gb_stop',
                        djId: this.localUserId,
                        ep: lease.ep,
                        ts: this.now()
                    });
                }
            } else {
                this.groovebox.stop();
                this.clubAudio.stop();
            }
            this.userPausedSynth = true;
            this.emit();
            return;
        }

        this.userPausedSynth = false;
        this.localPreviewPlaying = false;
        if (this.zone !== 'casino') {
            const tr = fallbackTrackId ?? (this.roomState.trackId || 10);
            this.clubAudio.playTrack(tr);
            this.emit();
            return;
        }
        if (this.cueMode === 'live' && this.amILeaseHolder() && this.roomState.sourceMode === 'groovebox') {
            this.clubAudio.stop();
            this.hub.setDjFilter(0);
            this.groovebox.start(this.roomState.grooveboxPattern ?? this.localCuePattern);
            this.startBeatKeepalive();
            this.sendGrooveboxSnapshotNow();
        } else {
            this.restoreRoomPlayback();
        }
        this.emit();
    }

    /** Safe user-gesture autoplay hook (never restarts stopped Local Cue or guest groovebox). */
    public ensureWorldMusicStarted(ambientTrackId?: number): void {
        if (this.hub.isMusicMuted) return;
        if (this.clubAudio.isPlaying() || this.groovebox.isPlaying()) return;
        if (
            this.uiMode === 'synth_dock' ||
            this.uiMode === 'synth_mini' ||
            this.uiMode === 'synth_studio' ||
            this.userPausedSynth
        ) {
            return;
        }
        if (this.zone !== 'casino') {
            this.clubAudio.playTrack(ambientTrackId ?? this.roomState.trackId);
            this.emit();
            return;
        }
        if (this.isStreamActiveInCasino()) {
            this.clubAudio.stop();
            this.groovebox.stop();
            return;
        }
        if (
            this.roomState.sourceMode === 'groovebox' &&
            this.roomState.grooveboxPattern &&
            this.isLeaseActive()
        ) {
            this.clubAudio.stop();
            this.hub.setDjFilter(0);
            this.groovebox.start(this.roomState.grooveboxPattern);
            this.emit();
            return;
        }
        if (this.isGuest) return;
        this.clubAudio.playTrack(this.roomState.trackId);
        this.emit();
    }

    /** Local non-broadcast deck playback so Preview Guests hear Casino music + Bar DSP. */
    public startLocalPreviewIfIdle(): void {
        if (this.zone !== 'casino' || this.hub.isMusicMuted) return;
        if (this.isStreamActiveInCasino()) {
            this.clubAudio.stop();
            return;
        }
        if (this.clubAudio.isPlaying() || this.groovebox.isPlaying()) return;
        this.clubAudio.playTrack(this.roomState.trackId);
        this.emit();
    }

    private restoreRoomPlayback(): void {
        if (this.zone !== 'casino' || this.hub.isMusicMuted) return;
        if (this.isStreamActiveInCasino()) {
            this.clubAudio.stop();
            this.groovebox.stop();
            this.hub.setDjFilter(0);
            return;
        }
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
                const lease = this.roomState.djLease;
                this.groovebox.stop();
                this.stopBeatKeepalive();
                this.userPausedSynth = true;
                if (lease && this.zone === 'casino') {
                    lease.lastActivityMs = this.now();
                    this.network?.broadcastClubFx({
                        kind: 'gb_stop',
                        djId: this.localUserId,
                        ep: lease.ep,
                        ts: this.now()
                    });
                }
            } else {
                if (this.hub.isMusicMuted) {
                    this.hub.setMusicMuted(false);
                    this.clubAudio.setMusicMute(false);
                }
                this.userPausedSynth = false;
                this.clubAudio.stop();
                this.hub.setDjFilter(0);
                this.roomState.sourceMode = 'groovebox';
                this.groovebox.start(this.roomState.grooveboxPattern ?? this.localCuePattern);
                this.startBeatKeepalive();
                this.sendGrooveboxSnapshotNow();
            }
            this.emit();
            return;
        }

        // Local Cue preview (stopping stays quiet inside PO-98; closeUi restores room audio)
        if (this.localPreviewPlaying) {
            this.localPreviewPlaying = false;
            this.userPausedSynth = true;
            this.groovebox.stop();
        } else {
            if (this.hub.isMusicMuted) {
                this.hub.setMusicMuted(false);
                this.clubAudio.setMusicMute(false);
            }
            this.userPausedSynth = false;
            this.localPreviewPlaying = true;
            this.clubAudio.stop();
            this.hub.setDjFilter(0);
            this.groovebox.start(this.localCuePattern);
        }
        this.emit();
    }

    /** Single-authority transport entry for Studio V2 playback (keeps Local Cue / Live state consistent). */
    public toggleStudioPlay(startEngine: () => void): void {
        if (this.groovebox.isPlaying()) {
            this.toggleSynthPlay();
            return;
        }
        if (this.hub.isMusicMuted) {
            this.hub.setMusicMuted(false);
            this.clubAudio.setMusicMute(false);
        }
        this.userPausedSynth = false;
        this.clubAudio.stop();
        this.hub.setDjFilter(0);
        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            this.roomState.sourceMode = 'groovebox';
            startEngine();
            this.startBeatKeepalive();
            this.sendGrooveboxSnapshotNow();
        } else {
            this.localPreviewPlaying = true;
            startEngine();
        }
        this.emit();
    }

    public selectPatternBank(bankIdx: 0 | 1, quantize: BankQuantizeMode = this.bankQuantize): void {
        const nextChain = bankIdx === 0 ? 'A' : 'B';
        const nextPat = { ...this.localCuePattern, chainMode: nextChain as 'A' | 'B' };
        this.localCuePattern = clonePattern(nextPat);
        this.localCueDirty = true;

        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            this.roomState.grooveboxPattern = clonePattern(nextPat);
            this.roomState.djLease!.lastActivityMs = this.now();
            this.groovebox.setPattern(nextPat);
            this.groovebox.requestBankJump?.(bankIdx, quantize);
            this.sendGrooveboxSnapshotNow();
        } else if (this.localPreviewPlaying) {
            this.groovebox.setPattern(nextPat);
            this.groovebox.requestBankJump?.(bankIdx, quantize);
        }
        this.emit();
    }

    public isLiveLeaseHolder(): boolean {
        return this.cueMode === 'live' && this.amILeaseHolder();
    }

    public sendSnap2Now(snap2: GrooveboxWireSnap2): void {
        if (this.zone !== 'casino' || !this.network || this.cueMode !== 'live') return;
        const lease = this.roomState.djLease;
        if (!lease || lease.djId !== this.localUserId || !this.isLeaseActive(lease)) return;
        lease.lastActivityMs = this.now();
        this.liveRev++;
        this.network.broadcastClubFx({
            kind: 'gb_snap2',
            djId: this.localUserId,
            djUser: this.localUsername,
            ep: lease.ep,
            ts: this.now(),
            s: snap2
        });
    }

    /**
     * First-class V2 Studio edit pipeline: updates `groovebox.setV2Project` WITHOUT calling
     * V1 `setPattern` (which would wipe 3+ patterns, chords, pan, sidechain, and BPM > 165),
     * and rate-limits outbound `gb_snap2` via STEP_COALESCE_MS (100ms) / KNOB_THROTTLE_MS (180ms).
     */
    public updateV2Project(
        proj: GrooveboxProjectV2,
        playingIdx: number,
        kind: 'step' | 'knob' | 'instant' = 'step'
    ): void {
        this.liveV2Project = proj;
        this.liveV2PatternIdx = Math.max(0, Math.min(proj.patterns.length - 1, playingIdx));
        const bIdx = Math.min(proj.patterns.length - 1, this.liveV2PatternIdx === 0 ? 1 : 0);
        const displayV1 = projectV2ToV1Snapshot(proj, this.liveV2PatternIdx, bIdx, 'A');
        this.localCuePattern = displayV1;
        this.localCueDirty = true;

        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            this.liveV2Mode = true;
            this.roomV2Project = proj;
            this.roomState.grooveboxPattern = displayV1;
            this.roomState.djLease!.lastActivityMs = this.now();
            if (this.groovebox.setV2Project) {
                this.groovebox.setV2Project(proj);
            } else {
                this.groovebox.setPattern(displayV1);
            }
            if (kind === 'instant') {
                this.cancelPendingPatternTimers();
                this.sendGrooveboxSnapshotNow();
            } else if (kind === 'knob') {
                this.scheduleKnobBroadcast();
            } else {
                this.scheduleStepBroadcast();
            }
        } else if (this.localPreviewPlaying) {
            if (this.groovebox.setV2Project) {
                this.groovebox.setV2Project(proj);
            } else {
                this.groovebox.setPattern(displayV1);
            }
        }
        this.emit();
    }

    public updatePattern(next: GrooveboxPattern, kind: 'step' | 'knob' | 'instant' = 'step'): void {
        const cloned = clonePattern(next);
        this.localCuePattern = cloned;
        this.localCueDirty = true;
        this.liveV2Mode = false;

        if (this.cueMode === 'live' && this.amILeaseHolder()) {
            this.roomState.grooveboxPattern = clonePattern(cloned);
            this.roomState.djLease!.lastActivityMs = this.now();
            this.groovebox.setPattern(cloned);
            if (kind === 'instant') {
                this.cancelPendingPatternTimers();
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

    public goLiveV2(
        proj: GrooveboxProjectV2,
        playingIdx = 0,
        songMode = false
    ): { ok: true } | { ok: false; reason: 'auth_required' | 'wrong_zone' } {
        if (this.isGuest || !this.localUserId) {
            return { ok: false, reason: 'auth_required' };
        }
        if (this.zone !== 'casino') {
            return { ok: false, reason: 'wrong_zone' };
        }
        if (this.hub.isMusicMuted) {
            this.hub.setMusicMuted(false);
            this.clubAudio.setMusicMute(false);
        }
        this.userPausedSynth = false;
        const lease = this.claimLocalLease();
        this.cueMode = 'live';
        this.localPreviewPlaying = false;
        this.liveV2Mode = true;
        this.liveV2Project = proj;
        this.liveV2PatternIdx = Math.max(0, Math.min(proj.patterns.length - 1, playingIdx));
        this.roomV2Project = proj;

        const bIdx = Math.min(proj.patterns.length - 1, this.liveV2PatternIdx === 0 ? 1 : 0);
        const displayV1 = projectV2ToV1Snapshot(proj, this.liveV2PatternIdx, bIdx, 'A');
        this.localCuePattern = displayV1;
        this.roomState.sourceMode = 'groovebox';
        this.roomState.streamState.active = null;
        this.stopStreamKeepalive();
        this.roomState.grooveboxPattern = displayV1;
        this.roomState.djUser = lease.djUsername;

        // Exclusive authority: stop DJ deck & flatten deck filter
        this.clubAudio.stop();
        this.hub.setDjFilter(0);
        if (this.groovebox.setV2Project) {
            this.groovebox.setV2Project(proj);
        } else {
            this.groovebox.setPattern(displayV1);
        }
        if (!this.groovebox.isPlaying()) {
            if (this.groovebox.startV2) {
                this.groovebox.startV2(proj, this.liveV2PatternIdx, songMode);
            } else {
                this.groovebox.start(displayV1);
            }
        }
        this.startBeatKeepalive();
        this.cancelPendingPatternTimers();
        this.sendGrooveboxSnapshotNow();
        this.emit();
        return { ok: true };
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
                ep: this.roomState.djLease!.ep,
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
        if (this.hub.isMusicMuted) {
            this.hub.setMusicMuted(false);
            this.clubAudio.setMusicMute(false);
        }
        this.userPausedSynth = false;
        const lease = this.claimLocalLease();
        this.cueMode = 'live';
        this.localPreviewPlaying = false;
        this.roomState.sourceMode = 'groovebox';
        this.roomState.streamState.active = null;
        this.stopStreamKeepalive();
        this.roomState.grooveboxPattern = clonePattern(this.localCuePattern);
        this.roomState.djUser = lease.djUsername;

        // Exclusive authority: stop DJ deck & flatten deck filter
        this.clubAudio.stop();
        this.hub.setDjFilter(0);
        this.groovebox.setPattern(this.roomState.grooveboxPattern);
        if (!this.groovebox.isPlaying()) {
            this.groovebox.start(this.roomState.grooveboxPattern);
        }
        this.startBeatKeepalive();
        this.sendGrooveboxSnapshotNow();
        this.emit();
        return { ok: true };
    }

    public stopLive(): void {
        this.stopBeatKeepalive();
        this.releaseLease();
        this.cueMode = 'local';
        this.localPreviewPlaying = false;
        this.groovebox.stop();
        this.restoreRoomPlayback();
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
        if (!Number.isFinite(trackId) || trackId < 1 || trackId > 99) return;
        this.stopBeatKeepalive();
        this.stopStreamKeepalive();
        this.groovebox.stop();
        this.localPreviewPlaying = false;
        this.userPausedSynth = false;
        this.activePunchFx = null;
        this.cueMode = 'local';
        this.roomState.sourceMode = 'deck';
        this.roomState.streamState.active = null;
        this.roomState.streamState.isPlaying = false;
        this.roomState.streamState.posSec = 0;
        this.roomState.trackId = Math.round(trackId);
        this.roomState.grooveboxFx = null;

        if (claimBroadcast && !this.isGuest && this.zone === 'casino') {
            const lease = this.claimLocalLease();
            this.roomState.djUser = lease.djUsername;
            this.network?.broadcastDJTrack(this.roomState.trackId, lease.djUsername, {
                djId: lease.djId,
                ep: lease.ep
            });
        }
        if (!this.hub.isMusicMuted) {
            this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
            this.hub.setDjFilter(this.roomState.filterNorm);
            this.clubAudio.playTrack(this.roomState.trackId);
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
        if (!Number.isFinite(trackId) || trackId < 1 || trackId > 99) return;
        this.roomState.trackQueue = enqueueTrack(this.roomState.trackQueue, Math.round(trackId));
        if (!this.isGuest && this.zone === 'casino') {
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
        if (!this.isGuest && this.zone === 'casino') {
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
        if (!this.isGuest && this.zone === 'casino') {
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

    private cancelPendingPatternTimers(): void {
        if (this.stepCoalesceTimer !== null) {
            clearTimeout(this.stepCoalesceTimer);
            this.stepCoalesceTimer = null;
        }
        if (this.knobThrottleTimer !== null) {
            clearTimeout(this.knobThrottleTimer);
            this.knobThrottleTimer = null;
        }
        this.knobTrailingPending = false;
    }

    private sendGrooveboxSnapshotNow(): void {
        if (this.zone !== 'casino' || !this.network) return;
        const lease = this.roomState.djLease;
        if (!lease || lease.djId !== this.localUserId || !this.isLeaseActive(lease)) return;

        // V2 Studio live path: broadcast ONLY gb_snap2 stamped with live playhead (never redundant gb_snap)
        if (this.liveV2Mode && this.liveV2Project) {
            const ph = this.groovebox.getPlayheadState();
            const liveBank = ph.playing ? ph.patternIdx : this.liveV2PatternIdx;
            const liveStep = ph.playing ? ph.step : 0;
            const snap2 = projectV2ToSnap2(this.liveV2Project, liveBank, 0, liveStep);
            this.sendSnap2Now(snap2);
            return;
        }

        if (!this.roomState.grooveboxPattern) return;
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

    // -------------------------------------------------------------------------
    // Live Link Stream DJ Actions (YouTube / SoundCloud / Spotify — Free-for-All!)
    // -------------------------------------------------------------------------

    public dropStreamTrack(track: ClubStreamTrack): { ok: true } | { ok: false; reason: 'auth_required' | 'wrong_zone' } {
        if (this.isGuest || !this.localUserId) {
            return { ok: false, reason: 'auth_required' };
        }
        if (this.zone !== 'casino') {
            return { ok: false, reason: 'wrong_zone' };
        }
        if (this.hub.isMusicMuted) {
            this.hub.setMusicMuted(false);
            this.clubAudio.setMusicMute(false);
        }
        this.stopBeatKeepalive();
        this.groovebox.stop();
        this.clubAudio.stop();
        this.hub.setDjFilter(0);
        this.localPreviewPlaying = false;
        this.userPausedSynth = false;
        this.activePunchFx = null;
        this.cueMode = 'local';

        const lease = this.claimLocalLease();
        const now = this.now();
        this.roomState.sourceMode = 'stream';
        this.roomState.djUser = lease.djUsername;
        this.roomState.grooveboxFx = null;
        this.roomState.streamState = {
            ...this.roomState.streamState,
            active: { ...track },
            isPlaying: true,
            posSec: 0,
            updatedAtMs: now
        };
        this.cancelCasinoReentryGrace();
        this.startStreamKeepalive();
        this.persistStream('play', lease.ep, lease.djUsername, false);
        this.network?.broadcastClubFx({
            kind: 'stream_play',
            djId: this.localUserId,
            djUser: lease.djUsername,
            ep: lease.ep,
            track: { ...track },
            posSec: 0,
            isPlaying: true,
            queue: [...this.roomState.streamState.queue],
            ts: now
        });
        this.emit();
        return { ok: true };
    }

    public enqueueStreamTrack(track: ClubStreamTrack): void {
        if (this.isGuest || !this.localUserId || this.zone !== 'casino') return;
        const q = this.roomState.streamState.queue;
        if (q.length >= MAX_STREAM_QUEUE) return;
        const last = q[q.length - 1];
        if (last && last.provider === track.provider && last.mediaId === track.mediaId) return;
        this.roomState.streamState.queue = [...q, { ...track }].slice(0, MAX_STREAM_QUEUE);
        this.persistStream('queue', this.roomState.djLease?.ep ?? this.maxSeenEpoch, this.roomState.djUser || this.localUsername, false);
        this.network?.broadcastClubFx({
            kind: 'stream_queue',
            user: this.localUsername,
            queue: [...this.roomState.streamState.queue],
            ts: this.now()
        });
        this.emit();
    }

    public removeQueuedStreamTrack(index: number): void {
        if (this.isGuest || this.zone !== 'casino') return;
        if (index < 0 || index >= this.roomState.streamState.queue.length) return;
        this.roomState.streamState.queue = this.roomState.streamState.queue.filter((_, i) => i !== index);
        this.persistStream('queue', this.roomState.djLease?.ep ?? this.maxSeenEpoch, this.roomState.djUser || this.localUsername, false);
        this.network?.broadcastClubFx({
            kind: 'stream_queue',
            user: this.localUsername,
            queue: [...this.roomState.streamState.queue],
            ts: this.now()
        });
        this.emit();
    }

    public playNextStreamTrack(): boolean {
        if (this.isGuest || !this.localUserId || this.zone !== 'casino') return false;
        const q = this.roomState.streamState.queue;
        if (q.length === 0) return false;
        const [next, ...rest] = q;
        this.roomState.streamState.queue = rest;
        this.dropStreamTrack(next);
        return true;
    }

    public toggleStreamPlayPause(): void {
        if (this.isGuest || !this.localUserId || this.zone !== 'casino') return;
        const st = this.roomState.streamState;
        if (this.roomState.sourceMode !== 'stream' || !st.active) return;
        const lease = this.claimLocalLease();
        const now = this.now();
        const posSec = this.estimateStreamPosSec();
        st.isPlaying = !st.isPlaying;
        st.posSec = posSec;
        st.updatedAtMs = now;
        this.startStreamKeepalive();
        this.persistStream('state', lease.ep, lease.djUsername, false);
        this.network?.broadcastClubFx({
            kind: 'stream_state',
            djId: this.localUserId,
            ep: lease.ep,
            uid: st.active.uid,
            posSec,
            isPlaying: st.isPlaying,
            ts: now
        });
        this.emit();
    }

    public stopStream(): void {
        this.stopStreamKeepalive();
        this.cancelCasinoReentryGrace();
        const prevLease = this.roomState.djLease;
        this.roomState.streamState.active = null;
        this.roomState.streamState.isPlaying = false;
        this.roomState.streamState.posSec = 0;
        const ep = Math.max(this.myEpoch, this.maxSeenEpoch, prevLease?.ep ?? 0) + 1;
        this.myEpoch = ep;
        this.noteEpoch(ep);
        if (!this.isGuest && this.localUserId && this.zone === 'casino') {
            this.network?.broadcastClubFx({
                kind: 'stream_stop',
                djId: this.localUserId,
                ep,
                ts: this.now()
            });
        }
        this.roomState.sourceMode = 'deck';
        this.persistStream('stop', ep, this.localUsername, true);
        if (!this.hub.isMusicMuted && this.zone === 'casino') {
            this.clubAudio.playTrack(this.roomState.trackId);
        }
        this.emit();
    }

    public handleStreamTrackEnded(endedUid?: string, reportedDurSec?: number): void {
        if (this.roomState.sourceMode !== 'stream' || this.zone !== 'casino') return;
        const active = this.roomState.streamState.active;
        if (!active) return;
        if (endedUid && endedUid !== active.uid) return;
        // Ignore Spotify 30s logged-out preview false-ends
        const dur = reportedDurSec ?? active.durationSec ?? 0;
        if (active.provider === 'spotify' && dur > 0 && dur <= 31.5) return;
        // Custodian-gated auto-advance (avoids multi-client double-skip race)
        if (this.getCustodianRank() !== 0) return;
        if (!this.playNextStreamTrack()) {
            this.stopStream();
        }
    }

    public handleStreamErrorSkip(failedUid?: string): void {
        if (this.roomState.sourceMode !== 'stream' || this.zone !== 'casino') return;
        const active = this.roomState.streamState.active;
        if (!active) return;
        if (failedUid && failedUid !== active.uid) return;
        if (this.getCustodianRank() !== 0) return;
        if (!this.playNextStreamTrack()) {
            this.stopStream();
        }
    }

    private scheduleCoalescedSyncReply(delayOverrideMs?: number): void {
        if (this.syncReplyTimer !== null) return;
        const delayMs = delayOverrideMs ?? SYNC_REPLY_COALESCE_MS;
        this.syncReplyTimer = setTimeout(() => {
            this.syncReplyTimer = null;
            const wantsV2 = this.syncReplyWantsV2;
            this.syncReplyWantsV2 = false;
            if (this.zone !== 'casino') return;
            if (this.roomState.sourceMode === 'stream' && this.roomState.streamState.active) {
                if (this.isGuest) return;
                if (this.getCustodianRank() < 0) return;
                const posSec = this.estimateStreamPosSec();
                const ep = Math.max(this.roomState.djLease?.ep ?? 0, this.maxSeenEpoch, this.myEpoch, 1);
                this.noteEpoch(ep);
                this.network?.broadcastClubFx({
                    kind: 'stream_play',
                    djId: this.localUserId,
                    djUser: this.roomState.djUser || this.localUsername,
                    ep,
                    track: { ...this.roomState.streamState.active },
                    posSec,
                    isPlaying: this.roomState.streamState.isPlaying,
                    queue: [...this.roomState.streamState.queue],
                    ts: this.now()
                });
                return;
            }
            if (!this.amILeaseHolder()) return;
            if (this.roomState.sourceMode === 'groovebox' && (this.roomState.grooveboxPattern || this.liveV2Project)) {
                if (this.liveV2Mode && this.liveV2Project) {
                    this.sendGrooveboxSnapshotNow();
                    return;
                }
                if (wantsV2 && this.liveSnap2Provider) {
                    const ph = this.groovebox.getPlayheadState();
                    const s2 = this.liveSnap2Provider(0, ph.step);
                    if (s2) {
                        this.sendSnap2Now(s2);
                        return;
                    }
                }
                this.sendGrooveboxSnapshotNow();
            } else {
                const ep = Math.max(this.roomState.djLease?.ep ?? 0, this.maxSeenEpoch, this.myEpoch, 1);
                this.network?.broadcastDJTrack(this.roomState.trackId, this.localUsername, {
                    djId: this.localUserId,
                    ep
                });
                if (this.roomState.trackQueue.length > 0 && !this.isGuest) {
                    this.network?.broadcastClubFx({
                        kind: 'queue_sync',
                        queue: [...this.roomState.trackQueue],
                        djUser: this.localUsername,
                        ts: this.now()
                    });
                }
            }
        }, delayMs);
    }

    // -------------------------------------------------------------------------
    // Inbound Network Events
    // -------------------------------------------------------------------------

    public handleRemoteDjTrack(
        trackId: number,
        djUser: string,
        meta?: { djId?: string; ep?: number }
    ): void {
        if (!Number.isFinite(trackId) || trackId < 1 || trackId > 99) return;
        if (meta?.ep !== undefined) {
            this.noteEpoch(meta.ep);
            if (meta.djId && !this.shouldAcceptLease(meta.djId, meta.ep)) return;
        }
        this.cancelCasinoReentryGrace();
        this.cancelSyncReplyTimer();
        const cur = this.roomState.djLease;
        if (
            cur &&
            (!this.isLeaseActive(cur) ||
                meta?.ep === undefined ||
                meta.ep >= cur.ep ||
                (meta.djId && meta.djId === cur.djId))
        ) {
            this.roomState.djLease = null;
            this.stopBeatKeepalive();
        }
        this.stopStreamKeepalive();
        this.roomState.streamState.active = null;
        this.roomState.streamState.isPlaying = false;
        this.roomState.streamState.posSec = 0;
        this.roomState.sourceMode = 'deck';
        this.roomState.trackId = Math.round(trackId);
        this.roomState.djUser = djUser || 'Club Neon';
        this.roomState.grooveboxFx = null;
        this.userPausedSynth = false;

        // If user is in Local Cue auditioning their own sketchpad, update roomState silently
        if (!this.localPreviewPlaying && this.zone === 'casino') {
            this.groovebox.stop();
            this.cueMode = 'local';
            if (!this.hub.isMusicMuted) {
                this.hub.setDjFilter(this.roomState.filterNorm);
                this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
                this.clubAudio.playTrack(this.roomState.trackId);
            }
        }
        this.emit();
    }

    private isValidEpochForLease(cur: DjLease | null, djId: string, ep?: number): boolean {
        if (!cur) return false;
        if (cur.djId === djId) {
            return ep === undefined || ep >= cur.ep;
        }
        // Cross-peer epoch takeover allowed (> cur.ep + 1000) ONLY while current lease is active
        return Boolean(
            this.isLeaseActive(cur) &&
                typeof ep === 'number' &&
                Number.isFinite(ep) &&
                ep > cur.ep + 1000
        );
    }

    public handleRemoteClubFx(ev: ClubFxEvent): void {
        if (ev.kind === 'stream_play') {
            this.noteEpoch(ev.ep);
            const cleanTrack = sanitizeStreamTrack(ev.track);
            if (!cleanTrack) return;
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;
            this.cancelCasinoReentryGrace();
            this.cancelSyncReplyTimer();
            const safeQueue = Array.isArray(ev.queue)
                ? ev.queue
                      .map((item) => sanitizeStreamTrack(item))
                      .filter((t): t is ClubStreamTrack => t !== null)
                      .slice(0, MAX_STREAM_QUEUE)
                : this.roomState.streamState.queue;

            this.roomState.djLease = {
                djId: ev.djId,
                djUsername: ev.djUser || 'DJ',
                ep: ev.ep,
                lastActivityMs: this.now()
            };
            this.departedDjIds.delete(ev.djId);
            this.roomState.sourceMode = 'stream';
            this.roomState.djUser = ev.djUser || 'DJ';
            this.roomState.grooveboxFx = null;
            this.roomState.streamState = {
                active: cleanTrack,
                isPlaying: Boolean(ev.isPlaying),
                posSec: Math.max(0, Number.isFinite(ev.posSec) ? ev.posSec : 0),
                updatedAtMs: this.now(),
                queue: safeQueue
            };
            this.stopBeatKeepalive();
            this.stopStreamKeepalive();
            if (!this.localPreviewPlaying && this.zone === 'casino') {
                this.clubAudio.stop();
                this.groovebox.stop();
                this.hub.setDjFilter(0);
                this.cueMode = 'local';
            }
            this.emit();
            return;
        }

        if (ev.kind === 'stream_state') {
            this.noteEpoch(ev.ep);
            const st = this.roomState.streamState;
            if (!st.active || st.active.uid !== ev.uid) {
                // Self-heal: request full stream_play if we missed track drop
                this.scheduleSelfHealSyncReq();
                return;
            }
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;
            this.cancelCasinoReentryGrace();
            this.roomState.djLease = {
                djId: ev.djId,
                djUsername: this.roomState.djLease?.djUsername || this.roomState.djUser,
                ep: ev.ep,
                lastActivityMs: this.now()
            };
            st.posSec = Math.max(0, Number.isFinite(ev.posSec) ? ev.posSec : st.posSec);
            st.isPlaying = Boolean(ev.isPlaying);
            st.updatedAtMs = this.now();
            this.emit();
            return;
        }

        if (ev.kind === 'stream_queue') {
            if (!Array.isArray(ev.queue)) return;
            this.roomState.streamState.queue = ev.queue
                .map((item) => sanitizeStreamTrack(item))
                .filter((t): t is ClubStreamTrack => t !== null)
                .slice(0, MAX_STREAM_QUEUE);
            this.emit();
            return;
        }

        if (ev.kind === 'stream_stop') {
            this.noteEpoch(ev.ep);
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;
            this.cancelCasinoReentryGrace();
            this.stopStreamKeepalive();
            this.roomState.djLease = null;
            this.roomState.streamState.active = null;
            this.roomState.streamState.isPlaying = false;
            this.roomState.streamState.posSec = 0;
            this.roomState.streamState.queue = [];
            this.roomState.sourceMode = 'deck';
            if (!this.localPreviewPlaying && this.zone === 'casino' && !this.hub.isMusicMuted) {
                this.clubAudio.playTrack(this.roomState.trackId);
            }
            this.emit();
            return;
        }

        if (ev.kind === 'gb_sync_req') {
            if (this.zone === 'casino' && ev.requesterId !== this.localUserId) {
                if (this.roomState.sourceMode === 'stream' && this.roomState.streamState.active) {
                    const rank = this.getCustodianRank();
                    if (rank >= 0 && !this.isGuest) {
                        const delayMs = rank === 0 ? 60 : 180 + rank * 140 + Math.floor(Math.random() * 80);
                        this.scheduleCoalescedSyncReply(delayMs);
                    }
                } else if (this.amILeaseHolder()) {
                    if (ev.v === 2) this.syncReplyWantsV2 = true;
                    this.scheduleCoalescedSyncReply();
                }
            }
            return;
        }

        if (ev.kind === 'dj_lease_release') {
            this.noteEpoch(ev.ep);
            this.departedDjIds.set(ev.djId, this.now() + 2000);
            const cur = this.roomState.djLease;
            if (cur && cur.djId === ev.djId && ev.ep >= cur.ep) {
                this.roomState.djLease = null;
                this.roomState.grooveboxFx = null;
                if (!this.localPreviewPlaying && this.roomState.sourceMode === 'groovebox') {
                    this.groovebox.setPunchFx(null);
                }
                if (this.roomState.sourceMode === 'stream' && this.roomState.streamState.active && this.getCustodianRank() === 0) {
                    this.startStreamKeepalive();
                }
                this.emit();
            }
            return;
        }

        if (ev.kind === 'gb_beat') {
            const cur = this.roomState.djLease;
            if (!cur || !this.isValidEpochForLease(cur, ev.djId, ev.ep)) return;
            cur.lastActivityMs = this.now();
            return;
        }

        if (ev.kind === 'gb_stop') {
            const cur = this.roomState.djLease;
            if (!cur || !this.isValidEpochForLease(cur, ev.djId, ev.ep)) return;
            cur.lastActivityMs = this.now();
            this.roomState.grooveboxFx = null;
            if (!this.localPreviewPlaying && this.zone === 'casino') {
                this.groovebox.stop();
            }
            this.emit();
            return;
        }

        if (ev.kind === 'gb_snap2') {
            this.noteEpoch(ev.ep);
            const decoded = decodeGrooveboxSnap2(ev.s);
            if (!decoded) return;
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;
            this.cancelCasinoReentryGrace();
            this.cancelSyncReplyTimer();

            const prevBankIdx = this.roomState.grooveboxSnap2?.bankIndex;
            const bankChanged = prevBankIdx !== undefined && prevBankIdx !== decoded.bankIndex;
            const v2Proj = snap2ToProjectV2(decoded, this.roomV2Project);
            const displayV1 = snap2ToV1DisplayPattern(decoded);

            this.roomState.djLease = {
                djId: ev.djId,
                djUsername: ev.djUser || 'DJ',
                ep: ev.ep,
                lastActivityMs: this.now()
            };
            this.stopStreamKeepalive();
            this.roomState.streamState.active = null;
            this.roomState.streamState.isPlaying = false;
            this.roomState.streamState.posSec = 0;
            this.roomState.sourceMode = 'groovebox';
            this.roomState.djUser = ev.djUser || 'DJ';
            this.roomV2Project = v2Proj;
            this.roomState.grooveboxSnap2 = decoded;
            this.roomState.grooveboxPattern = displayV1;
            this.userPausedSynth = false;

            if (!this.localPreviewPlaying && this.zone === 'casino') {
                if (this.cueMode === 'live' && ev.djId !== this.localUserId) {
                    this.cueMode = 'local';
                    this.liveV2Mode = false;
                    this.stopBeatKeepalive();
                }
                this.clubAudio.stop();
                this.hub.setDjFilter(0);
                if (!this.hub.isMusicMuted) {
                    if (this.groovebox.isPlaying()) {
                        if (this.groovebox.setV2Project) {
                            this.groovebox.setV2Project(v2Proj);
                        } else {
                            this.groovebox.setPattern(displayV1);
                        }
                        // Decouple pattern edits from playhead phase resets: only sync phase on explicit bank change
                        if (bankChanged) {
                            this.groovebox.syncPatternPhase?.(decoded.bankIndex, decoded.step);
                        }
                    } else {
                        if (this.groovebox.startV2) {
                            this.groovebox.startV2(v2Proj, decoded.bankIndex, false);
                        } else {
                            this.groovebox.start(displayV1);
                        }
                        this.groovebox.syncPatternPhase?.(decoded.bankIndex, decoded.step, true);
                    }
                }
            }
            this.emit();
            return;
        }

        if (ev.kind === 'gb_snap') {
            this.noteEpoch(ev.ep);
            const decoded = decodeGrooveboxSnapshot(ev.snap);
            if (!decoded) return;
            if (!this.shouldAcceptLease(ev.djId, ev.ep)) return;
            this.cancelCasinoReentryGrace();
            this.cancelSyncReplyTimer();

            this.roomState.djLease = {
                djId: ev.djId,
                djUsername: ev.djUser || 'DJ',
                ep: ev.ep,
                lastActivityMs: this.now()
            };
            this.stopStreamKeepalive();
            this.roomState.streamState.active = null;
            this.roomState.streamState.isPlaying = false;
            this.roomState.streamState.posSec = 0;
            this.roomState.sourceMode = 'groovebox';
            this.roomState.djUser = ev.djUser || 'DJ';
            this.roomState.grooveboxPattern = decoded;
            this.userPausedSynth = false;

            // Keep local cue playback uninterrupted; only update engine if following room
            if (!this.localPreviewPlaying && this.zone === 'casino') {
                if (this.cueMode === 'live' && ev.djId !== this.localUserId) {
                    this.cueMode = 'local';
                    this.stopBeatKeepalive();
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
            if (!cur || !this.isValidEpochForLease(cur, ev.djId, ev.ep)) return;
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
                this.roomState.trackQueue = ev.queue
                    .filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id >= 1 && id <= 99)
                    .map((id) => Math.round(id))
                    .slice(0, 3);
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

    public setZone(nextZone: WorldZoneName, zoneTrackId?: number): void {
        const prev = this.zone;
        if (prev === 'casino' && nextZone !== 'casino') {
            const wasStreaming = this.roomState.sourceMode === 'stream' && Boolean(this.roomState.streamState.active);
            const keepCarry = this.carryStreamAcrossZones && wasStreaming;
            if (wasStreaming) {
                // Save current position right before exit without wiping room peers!
                const posSec = this.estimateStreamPosSec();
                this.roomState.streamState.posSec = posSec;
                this.roomState.streamState.updatedAtMs = this.now();
            }
            if (this.amILeaseHolder()) {
                this.releaseLease();
            }
            this.groovebox.stop();
            this.stopStreamKeepalive();
            if (!keepCarry) {
                this.roomState.streamState.active = null;
                this.roomState.streamState.isPlaying = false;
                this.roomState.streamState.posSec = 0;
                this.roomState.streamState.queue = [];
                if (this.roomState.sourceMode === 'stream') {
                    this.roomState.sourceMode = 'deck';
                }
            }
            this.hub.setDjFilter(0);
            this.localPreviewPlaying = false;
            this.activePunchFx = null;
            this.cueMode = 'local';
            this.uiMode = 'closed';
            this.clearTimers();
        }
        this.zone = nextZone;
        if (zoneTrackId !== undefined && !this.hub.isMusicMuted) {
            if (nextZone === 'casino') {
                this.roomState.trackId = zoneTrackId;
                if (
                    this.roomState.sourceMode === 'groovebox' &&
                    (this.roomV2Project || this.roomState.grooveboxPattern) &&
                    this.isLeaseActive()
                ) {
                    this.clubAudio.stop();
                    this.hub.setDjFilter(0);
                    if (this.roomV2Project && this.groovebox.startV2) {
                        const startBank = this.roomState.grooveboxSnap2?.bankIndex ?? 0;
                        this.groovebox.startV2(this.roomV2Project, startBank, false);
                    } else if (this.roomState.grooveboxPattern) {
                        this.groovebox.start(this.roomState.grooveboxPattern);
                    }
                } else if (this.roomState.sourceMode === 'stream' && this.roomState.streamState.active) {
                    this.clubAudio.stop();
                    this.groovebox.stop();
                    this.hub.setDjFilter(0);
                } else if (prev !== 'casino') {
                    // Hold a 550ms grace window on Casino re-entry so live sync or lazy persistence restores stream with zero synth blast!
                    this.clubAudio.stop();
                    this.groovebox.stop();
                    this.cancelCasinoReentryGrace();
                    this.casinoReentryGraceTimer = setTimeout(() => {
                        this.casinoReentryGraceTimer = null;
                        if (this.zone !== 'casino' || this.roomState.sourceMode !== 'deck') return;
                        void import('./clubStreamPersistence')
                            .then((m) => m.loadClubStreamRemote(this.now()))
                            .then((restored) => {
                                if (this.zone !== 'casino' || this.roomState.sourceMode !== 'deck') return;
                                if (restored && restored.state.active) {
                                    this.noteEpoch(restored.ep);
                                    this.roomState.sourceMode = 'stream';
                                    this.roomState.djUser = restored.djUser || 'Club Neon';
                                    this.roomState.streamState = restored.state;
                                    this.clubAudio.stop();
                                    this.groovebox.stop();
                                    this.hub.setDjFilter(0);
                                    if (this.getCustodianRank() === 0) {
                                        this.startStreamKeepalive();
                                    }
                                    this.emit();
                                    return;
                                }
                                if (!this.hub.isMusicMuted) {
                                    this.hub.setDjFilter(this.roomState.filterNorm);
                                    this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
                                    this.clubAudio.playTrack(zoneTrackId);
                                }
                            })
                            .catch(() => {
                                if (this.zone === 'casino' && this.roomState.sourceMode === 'deck' && !this.hub.isMusicMuted) {
                                    this.clubAudio.playTrack(zoneTrackId);
                                }
                            });
                    }, 550);
                } else {
                    this.roomState.sourceMode = 'deck';
                    this.groovebox.stop();
                    this.hub.setDjFilter(this.roomState.filterNorm);
                    this.clubAudio.setTempoRatio(this.roomState.tempoRatio);
                    this.clubAudio.playTrack(zoneTrackId);
                }
            } else {
                // Suppress Park/Museum ambient music while opt-in Follow carry stream is active!
                if (this.carryStreamAcrossZones && this.roomState.sourceMode === 'stream' && this.roomState.streamState.active) {
                    this.clubAudio.stop();
                    this.groovebox.stop();
                } else {
                    this.groovebox.stop();
                    this.clubAudio.playTrack(zoneTrackId);
                }
            }
        }
        this.emit();
    }

    public dispose(): void {
        if (this.amILeaseHolder()) {
            this.releaseLease();
        }
        this.clearTimers();
        this.groovebox.stop();
        this.hub.setDjFilter(0);
        this.localPreviewPlaying = false;
        this.activePunchFx = null;
        this.uiMode = 'closed';
        this.listeners.clear();
    }
}
