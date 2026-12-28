// src/lib/game/network/worldNetwork.ts
/**
 * Supabase Realtime network synchronization for UwU World
 * Handles:
 * - Presence tracking (who is online in the room & which zone they are in)
 * - Position broadcasting with dead-reckoning interpolation (16Hz -> 60FPS)
 * - 6 Dance moves sync
 * - Text chat speech bubbles
 * - Economy, Leaderboard stats sync, P2P $UWU Chip Transfers & Persistent Graffiti Wall Sync (Broadcast + Postgres Changes)
 * - Mini-game state synchronization (Dice Duel, Roulette, Casino Jackpot, DJ, Forest Social Games)
 * - WebRTC mesh signaling & automatic peer connection lifecycle for proximity voice chat
 */

import { supabase } from '$lib/supabaseClient';
import { toCompactAvatarUrl } from '$lib/utils/avatar';
import type { PlayerAvatarState, DanceMoveType } from '../isometric/avatarSprite';
import type { IsoDirection } from '../isometric/isoMath';
import { lerp, clamp } from '../isometric/isoMath';
import { LAYOUT_VERSION, ZONE_SPAWNS, getZoneMapSize } from '../isometric/stationRegistry';
import type { PlayerScore, DiceSeat, DiceDuelSnapshot } from '../activities/diceDuel';
import type { RouletteSector } from '../activities/rouletteGame';
import type { PlayerEconomyStats, UwuTransferRecord } from '../economy/worldEconomy';
import type { PublicShotgunView, DuelLastEvent, ShotgunItem } from '../activities/shotgunDuel';
import type { ClubFxEvent } from '../activities/clubNeon';
import type { BarWireCode, BarZoneFxEvent, PeerBarFx } from '../activities/barTypes';

const VALID_BAR_CODES = new Set<string>(['a', 'c', 'l', 'p', 'n', 'g']);

function hydratePeerBarFx(raw: unknown, nowMs: number): PeerBarFx | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.s)) return null;
    const s: BarWireCode[] = [];
    for (let i = 0; i < obj.s.length && s.length < 2; i++) {
        const code = obj.s[i];
        if (typeof code === 'string' && VALID_BAR_CODES.has(code) && !s.includes(code as BarWireCode)) {
            s.push(code as BarWireCode);
        }
    }
    const rawTier = typeof obj.t === 'number' && Number.isFinite(obj.t) ? Math.round(obj.t) : 1;
    const t: 1 | 2 | 3 = rawTier >= 3 ? 3 : rawTier === 2 ? 2 : 1;
    const boRemMs =
        typeof obj.boRemMs === 'number' && Number.isFinite(obj.boRemMs) && obj.boRemMs > 0
            ? Math.min(10000, Math.round(obj.boRemMs))
            : 0;
    if (s.length === 0 && boRemMs <= 0) return null;
    const out: PeerBarFx = { s, t };
    if (boRemMs > 0) {
        out.boRemMs = boRemMs;
        out.boEndsAtMs = nowMs + boRemMs;
    }
    return out;
}

function getBarFxSig(fx: PeerBarFx | null | undefined): string {
    if (!fx) return '';
    const boActive = Boolean(
        (typeof fx.boEndsAtMs === 'number' && fx.boEndsAtMs > Date.now()) ||
            ((fx.boRemMs ?? 0) > 0 && typeof fx.boEndsAtMs !== 'number')
    );
    return `${fx.s.join('')}:${fx.t}:${boActive ? 1 : 0}`;
}

function dataSafeNum(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export interface PosSnapshot {
    x: number;
    y: number;
    t: number;
}

export interface RemotePlayer extends PlayerAvatarState {
    targetX: number;
    targetY: number;
    lastNetworkTs: number;
    zone: 'casino' | 'forest' | 'museum';
    layoutVersion?: number;
    snapshots?: PosSnapshot[];
    emaDeltaMs?: number;
}

export type DojoPvPItem = ShotgunItem;

export interface DojoPvPLobby {
    matchId: string;
    hostId: string;
    hostUsername: string;
    hostAvatarUrl: string;
    wager: number;
    targetUserId?: string | null;
    ts: number;
}

export type DojoPvPEvent =
    | (DojoPvPLobby & { kind: 'pvp_lobby_open' })
    | { kind: 'pvp_lobby_cancel'; matchId: string; hostId: string }
    | {
          kind: 'pvp_aim';
          matchId: string;
          shooterId: string;
          aim: 'opponent' | 'self' | 'none';
      }
    | {
          kind: 'pvp_server_sync';
          matchId: string;
          view: PublicShotgunView;
          event?: DuelLastEvent | null;
          senderId: string;
      }
    | { kind: 'pvp_forfeit'; matchId: string; quitterId: string };

export class WorldNetworkManager {
    private channel: any = null;
    private globalChannel: any = null;
    private dbChannel: any = null;
    private globalChannelName = 'uwu_world:global_v1';
    private currentZoneName: 'casino' | 'forest' | 'museum' = 'casino';
    private localUserId: string;
    private localPlayerState: PlayerAvatarState;
    private localBarFx: PeerBarFx | null = null;
    private remotePlayers = new Map<string, RemotePlayer>();
    private peerEconomyStats = new Map<string, PlayerEconomyStats>();
    private remotesCacheDirty = true;
    private cachedRemotesAll: RemotePlayer[] = [];
    private cachedRemotesByZone: Record<'casino' | 'forest' | 'museum', RemotePlayer[]> = {
        casino: [],
        forest: [],
        museum: []
    };
    private presenceTrackLastMs = -Infinity;
    private presenceTrackTimer: ReturnType<typeof setTimeout> | null = null;
    private presenceTrackPending = false;

    private lastBroadcastTime = 0;
    private broadcastIntervalMs = 125; // Adaptive: 8Hz when N<=15, 5Hz when 16..30, 3Hz when >30
    private hasInitialPresenceSynced = false;
    private gbSyncReqTimer: ReturnType<typeof setTimeout> | null = null;
    private lastSentPos: {
        x: number;
        y: number;
        dir: IsoDirection;
        isWalking: boolean;
        isDancing: boolean;
        danceMove: DanceMoveType;
        isSpeaking: boolean;
        zone: 'casino' | 'forest' | 'museum';
        fxSig: string;
        sentAt: number;
    } | null = null;

    // Event callbacks
    public onChatReceived: (senderId: string, username: string, text: string) => void = () => {};
    public onEmoteReceived: (senderId: string, emote: string) => void = () => {};
    public onDJTrackChanged: (trackId: number, djUser: string, meta?: { djId?: string; ep?: number }) => void = () => {};
    public onClubFxReceived: (payload: ClubFxEvent) => void = () => {};
    public onGraffitiPixel: (x: number, y: number, color: string, brush?: number) => void = () => {};
    public onGraffitiSnapshot: (dataUrl: string) => void = () => {};
    public onGraffitiSyncRequested: (requesterId: string) => void = () => {};
    public onWebRTCSignal: (fromUserId: string, payload: any) => void = () => {};
    public onPeerJoined: (peerId: string, isNewArrival: boolean) => void = () => {};
    public onPeerLeft: (peerId: string) => void = () => {};
    public onPeerZoneChanged: (
        peerId: string,
        prevZone: 'casino' | 'forest' | 'museum',
        nextZone: 'casino' | 'forest' | 'museum'
    ) => void = () => {};
    public onOnlineCountChanged: (count: number) => void = () => {};
    public onCasinoJackpot: (username: string, game: string, amount: number) => void = () => {};
    public onForestEventReceived: (payload: any) => void = () => {};
    public onMuseumEventReceived: (payload: any) => void = () => {};
    public onDojoPvPReceived: (payload: DojoPvPEvent) => void = () => {};
    public onBarFxReceived: (payload: BarZoneFxEvent) => void = () => {};

    // Economy & P2P Transfer Callbacks
    public onStatsUpdated: (stats: PlayerEconomyStats) => void = () => {};
    public onUwuTransferReceived: (record: UwuTransferRecord) => void = () => {};

    // Casino Callbacks
    public onDiceStateSync: (snapshot: DiceDuelSnapshot) => void = () => {};
    public onDiceSeatsUpdate: (seats: DiceSeat[]) => void = () => {};
    public onDiceRollRound: (round: number, scores: PlayerScore[]) => void = () => {};
    public onDiceTournamentWon: (winner: PlayerScore) => void = () => {};
    public onRouletteSpinResult: (winner: RouletteSector) => void = () => {};

    constructor(localUserId: string, initialPlayer: PlayerAvatarState) {
        this.localUserId = localUserId;
        this.currentZoneName = (initialPlayer.zone as 'casino' | 'forest' | 'museum') || 'casino';
        this.localPlayerState = {
            zone: this.currentZoneName,
            ...initialPlayer,
            avatarUrl: toCompactAvatarUrl(initialPlayer.avatarUrl)
        };
    }

    private getGlobalChannel(): any {
        return this.globalChannel || this.channel;
    }

    private getZoneChannelName(zone: 'casino' | 'forest' | 'museum'): string {
        return `uwu_world:zone_${zone}_v${LAYOUT_VERSION}`;
    }

    public getAdaptiveBroadcastIntervalMs(zone: 'casino' | 'forest' | 'museum' = this.currentZoneName): number {
        let zonePeerCount = 0;
        this.remotePlayers.forEach((p) => {
            if ((p.zone || 'casino') === zone) zonePeerCount++;
        });
        if (zonePeerCount > 30) return 333;
        return zonePeerCount > 15 ? 200 : 125;
    }

    private invalidateRemotesCache(): void {
        this.remotesCacheDirty = true;
    }

    private rebuildRemotesCacheIfDirty(): void {
        if (!this.remotesCacheDirty) return;
        this.remotesCacheDirty = false;
        const all: RemotePlayer[] = [];
        const casino: RemotePlayer[] = [];
        const forest: RemotePlayer[] = [];
        const museum: RemotePlayer[] = [];
        this.remotePlayers.forEach((p) => {
            all.push(p);
            const z = p.zone || 'casino';
            if (z === 'forest') forest.push(p);
            else if (z === 'museum') museum.push(p);
            else casino.push(p);
        });
        this.cachedRemotesAll = all;
        this.cachedRemotesByZone = { casino, forest, museum };
    }

    private schedulePresenceTrack(immediate = false): void {
        if (!this.globalChannel || typeof this.globalChannel.track !== 'function') return;
        const now = Date.now();
        const elapsed = now - this.presenceTrackLastMs;
        if (immediate || elapsed >= 6500) {
            if (this.presenceTrackTimer !== null) {
                clearTimeout(this.presenceTrackTimer);
                this.presenceTrackTimer = null;
            }
            this.presenceTrackPending = false;
            this.presenceTrackLastMs = now;
            try {
                void this.globalChannel.track(this.buildPresencePayload());
            } catch {}
            return;
        }
        this.presenceTrackPending = true;
        if (this.presenceTrackTimer === null) {
            this.presenceTrackTimer = setTimeout(() => {
                this.presenceTrackTimer = null;
                if (this.presenceTrackPending) {
                    this.presenceTrackPending = false;
                    this.presenceTrackLastMs = Date.now();
                    try {
                        void this.globalChannel?.track(this.buildPresencePayload());
                    } catch {}
                }
            }, Math.max(0, 6500 - elapsed));
        }
    }

    private serializeWireBarFx(now = Date.now()): PeerBarFx | null {
        const fx = this.localBarFx;
        if (!fx) return null;
        const wire: PeerBarFx = { s: fx.s.slice(0, 2), t: fx.t };
        const rem =
            typeof fx.boEndsAtMs === 'number'
                ? Math.max(0, Math.min(10000, Math.round(fx.boEndsAtMs - now)))
                : typeof fx.boRemMs === 'number'
                  ? Math.max(0, Math.min(10000, Math.round(fx.boRemMs)))
                  : 0;
        if (rem > 0) wire.boRemMs = rem;
        if (wire.s.length === 0 && !wire.boRemMs) return null;
        return wire;
    }

    private buildPresencePayload() {
        const fx = this.serializeWireBarFx();
        // Strict <= 8 keys (Supabase Realtime Presence cap is 10 keys/object; preserves lv & fx!)
        const payload: Record<string, any> = {
            id: this.localUserId,
            username: this.localPlayerState.username,
            avatarUrl: toCompactAvatarUrl(this.localPlayerState.avatarUrl),
            x: Math.round(this.localPlayerState.x * 10) / 10,
            y: Math.round(this.localPlayerState.y * 10) / 10,
            zone: this.localPlayerState.zone || this.currentZoneName,
            lv: LAYOUT_VERSION
        };
        if (fx) payload.fx = fx;
        return payload;
    }

    private safeRemoveChannel(ch: any): void {
        if (!ch) return;
        try {
            if (typeof (supabase as any).removeChannel === 'function') {
                void supabase.removeChannel(ch);
            } else {
                ch.unsubscribe?.();
            }
        } catch {}
    }

    private cancelPendingGbSyncReq() {
        if (this.gbSyncReqTimer !== null) {
            clearTimeout(this.gbSyncReqTimer);
            this.gbSyncReqTimer = null;
        }
    }

    private subscribeZoneChannel(zone: 'casino' | 'forest' | 'museum') {
        this.cancelPendingGbSyncReq();
        if (this.channel) {
            this.safeRemoveChannel(this.channel);
            this.channel = null;
        }

        const chName = this.getZoneChannelName(zone);
        this.channel = supabase.channel(chName, {
            config: {
                broadcast: { ack: false, self: false }
            }
        });

        this.channel
            .on('broadcast', { event: 'pos' }, ({ payload }: any) => {
                if (!payload || payload.id === this.localUserId) return;
                if (String(payload.id).startsWith('user_') || /^anon\d*$/i.test(payload.username || '')) return;
                const p = this.remotePlayers.get(payload.id);
                const nowMs = Date.now();
                if (p) {
                    const prevZone = p.zone;
                    const zoneChanged = Boolean(payload.zone && payload.zone !== p.zone);
                    const zName = (payload.zone || p.zone || zone) as 'casino' | 'forest' | 'museum';
                    const maxCoord = getZoneMapSize(zName) - 0.5;
                    const clampedX = clamp(dataSafeNum(payload.x, ZONE_SPAWNS[zName].x), 0.5, maxCoord);
                    const clampedY = clamp(dataSafeNum(payload.y, ZONE_SPAWNS[zName].y), 0.5, maxCoord);
                    const dtMs = p.lastNetworkTs > 0 ? clamp(nowMs - p.lastNetworkTs, 40, 600) : 125;
                    p.emaDeltaMs = p.emaDeltaMs ? lerp(p.emaDeltaMs, dtMs, 0.25) : dtMs;
                    p.targetX = clampedX;
                    p.targetY = clampedY;
                    if (zoneChanged || Math.hypot(clampedX - p.x, clampedY - p.y) > 4.5) {
                        p.x = clampedX;
                        p.y = clampedY;
                        p.snapshots = [{ x: clampedX, y: clampedY, t: nowMs }];
                        if (zoneChanged) {
                            p.zone = zName;
                            this.invalidateRemotesCache();
                            this.onPeerZoneChanged(p.id, prevZone, zName);
                        }
                    } else {
                        const buf = p.snapshots ?? (p.snapshots = []);
                        buf.push({ x: clampedX, y: clampedY, t: nowMs });
                        if (buf.length > 3) buf.shift();
                    }
                    p.layoutVersion = LAYOUT_VERSION;
                    p.dir = payload.dir;
                    p.isWalking = payload.isWalking;
                    p.isDancing = payload.isDancing;
                    if (payload.danceMove) p.danceMove = payload.danceMove;
                    p.isSpeaking = payload.isSpeaking;
                    if (typeof payload.chips === 'number') p.chips = payload.chips;
                    if (typeof payload.wins === 'number') p.wins = payload.wins;
                    if (typeof payload.losses === 'number') p.losses = payload.losses;
                    if ('fx' in payload) {
                        p.barFx = hydratePeerBarFx(payload.fx, nowMs);
                    }
                    p.lastNetworkTs = nowMs;
                } else {
                    const zName = (payload.zone || zone) as 'casino' | 'forest' | 'museum';
                    const maxCoord = getZoneMapSize(zName) - 0.5;
                    const clampedX = clamp(dataSafeNum(payload.x, ZONE_SPAWNS[zName].x), 0.5, maxCoord);
                    const clampedY = clamp(dataSafeNum(payload.y, ZONE_SPAWNS[zName].y), 0.5, maxCoord);
                    this.remotePlayers.set(payload.id, {
                        id: payload.id,
                        username: payload.username || 'player',
                        avatarUrl: payload.avatarUrl || '/unicorn.png',
                        x: clampedX,
                        y: clampedY,
                        targetX: clampedX,
                        targetY: clampedY,
                        snapshots: [{ x: clampedX, y: clampedY, t: nowMs }],
                        emaDeltaMs: 125,
                        dir: payload.dir,
                        isWalking: payload.isWalking,
                        isDancing: payload.isDancing,
                        danceMove: payload.danceMove || 'disco',
                        isSpeaking: payload.isSpeaking,
                        walkAnimTick: 0,
                        chips: dataSafeNum(payload.chips, 2500),
                        wins: dataSafeNum(payload.wins, 0),
                        losses: dataSafeNum(payload.losses, 0),
                        zone: zName,
                        layoutVersion: LAYOUT_VERSION,
                        barFx: 'fx' in payload ? hydratePeerBarFx(payload.fx, nowMs) : null,
                        lastNetworkTs: nowMs
                    });
                    this.invalidateRemotesCache();
                    this.onPeerJoined(payload.id, this.hasInitialPresenceSynced);
                    this.onOnlineCountChanged(this.remotePlayers.size + 1);
                }
            })
            .on('broadcast', { event: 'chat' }, ({ payload }: any) => {
                if (!payload) return;
                const p = this.remotePlayers.get(payload.id);
                const senderName = payload.username || p?.username || 'player';
                this.onChatReceived(payload.id, senderName, payload.text);
                if (p) {
                    p.speechBubble = { text: payload.text, expiresAt: Date.now() + 6500 };
                }
            })
            .on('broadcast', { event: 'emote' }, ({ payload }: any) => {
                if (!payload) return;
                this.onEmoteReceived(payload.id, payload.emote);
                const p = this.remotePlayers.get(payload.id);
                if (p) {
                    p.currentEmote = { icon: payload.emote, expiresAt: Date.now() + 5000 };
                }
            })
            .on('broadcast', { event: 'graffiti_pixel' }, ({ payload }: any) => {
                if (!payload) return;
                this.onGraffitiPixel(payload.x, payload.y, payload.color, payload.brush || 1);
            })
            .on('broadcast', { event: 'graffiti_pixels' }, ({ payload }: any) => {
                if (!payload || !Array.isArray(payload.pixels)) return;
                for (const px of payload.pixels) {
                    if (px && typeof px.x === 'number' && typeof px.y === 'number' && typeof px.color === 'string') {
                        this.onGraffitiPixel(px.x, px.y, px.color, px.brush || 1);
                    }
                }
            })
            .on('broadcast', { event: 'graffiti_snapshot' }, ({ payload }: any) => {
                if (!payload || !payload.dataUrl) return;
                this.onGraffitiSnapshot(payload.dataUrl);
            })
            .on('broadcast', { event: 'graffiti_request' }, ({ payload }: any) => {
                if (!payload || !payload.requesterId || payload.requesterId === this.localUserId) return;
                this.onGraffitiSyncRequested(payload.requesterId);
            })
            .on('broadcast', { event: 'dice_state_sync' }, ({ payload }: any) => {
                if (!payload || !payload.snapshot) return;
                this.onDiceStateSync(payload.snapshot);
            })
            .on('broadcast', { event: 'dice_seat_update' }, ({ payload }: any) => {
                if (!payload) return;
                this.onDiceSeatsUpdate(payload.seats);
            })
            .on('broadcast', { event: 'dice_round_roll' }, ({ payload }: any) => {
                if (!payload) return;
                this.onDiceRollRound(payload.round, payload.scores);
            })
            .on('broadcast', { event: 'dice_tournament_won' }, ({ payload }: any) => {
                if (!payload) return;
                this.onDiceTournamentWon(payload.winner);
            })
            .on('broadcast', { event: 'roulette_spin' }, ({ payload }: any) => {
                if (!payload) return;
                this.onRouletteSpinResult(payload.winner);
            })
            .on('broadcast', { event: 'bar_fx' }, ({ payload }: any) => {
                if (!payload || typeof payload !== 'object') return;
                if (payload.kind !== 'puke' && payload.kind !== 'cheers') return;
                if (payload.zone && payload.zone !== this.currentZoneName) return;
                if (payload.userId === this.localUserId) return;
                this.onBarFxReceived(payload as BarZoneFxEvent);
            })
            .on('broadcast', { event: 'webrtc_signal' }, ({ payload }: any) => {
                if (!payload || payload.to !== this.localUserId) return;
                this.onWebRTCSignal(payload.from, payload.data);
            });

        if (zone === 'casino') {
            this.channel
                .on('broadcast', { event: 'dj_track' }, ({ payload }: any) => {
                    if (!payload || typeof payload.trackId !== 'number' || !Number.isFinite(payload.trackId)) return;
                    this.cancelPendingGbSyncReq();
                    const meta =
                        typeof payload.djId === 'string' || typeof payload.ep === 'number'
                            ? {
                                  djId: typeof payload.djId === 'string' ? payload.djId : undefined,
                                  ep: typeof payload.ep === 'number' && Number.isFinite(payload.ep) ? payload.ep : undefined
                              }
                            : undefined;
                    this.onDJTrackChanged(payload.trackId, typeof payload.djUser === 'string' ? payload.djUser : 'Club Neon', meta);
                })
                .on('broadcast', { event: 'club_fx' }, ({ payload }: any) => {
                    if (!payload || typeof payload !== 'object' || typeof payload.kind !== 'string') return;
                    if (payload.kind.length > 24) return;
                    if (
                        payload.kind === 'gb_snap' ||
                        payload.kind === 'gb_snap2' ||
                        payload.kind === 'stream_play' ||
                        payload.kind === 'stream_state'
                    ) {
                        this.cancelPendingGbSyncReq();
                    }
                    this.onClubFxReceived(payload as ClubFxEvent);
                });
        }

        this.channel.subscribe((status: string) => {
            if (status === 'SUBSCRIBED') {
                if (zone === 'casino') {
                    this.channel?.send({
                        type: 'broadcast',
                        event: 'graffiti_request',
                        payload: { requesterId: this.localUserId }
                    });
                    // Cancellable 150-450ms jittered request for live PO-98 / DJ deck state
                    this.cancelPendingGbSyncReq();
                    const delayMs = 150 + Math.floor(Math.random() * 300);
                    this.gbSyncReqTimer = setTimeout(() => {
                        this.gbSyncReqTimer = null;
                        if (this.currentZoneName === 'casino' && this.channel) {
                            this.broadcastClubFx({
                                kind: 'gb_sync_req',
                                requesterId: this.localUserId,
                                v: 2,
                                ts: Date.now()
                            });
                        }
                    }, delayMs);
                }
                this.broadcastPosition(
                    this.localPlayerState.x,
                    this.localPlayerState.y,
                    this.localPlayerState.dir,
                    this.localPlayerState.isWalking,
                    this.localPlayerState.isDancing,
                    this.localPlayerState.isSpeaking,
                    this.localPlayerState.danceMove || 'disco',
                    true,
                    zone
                );
            }
        });
    }

    public setZone(nextZone: 'casino' | 'forest' | 'museum') {
        if (this.currentZoneName === nextZone && this.channel) return;
        this.cancelPendingGbSyncReq();
        this.currentZoneName = nextZone;
        this.localPlayerState.zone = nextZone;
        this.lastSentPos = null;
        this.lastBroadcastTime = 0;
        if (typeof window === 'undefined') return;
        if (this.globalChannel) {
            this.subscribeZoneChannel(nextZone);
            this.schedulePresenceTrack(false);
        }
    }

    public init() {
        if (typeof window === 'undefined') return;

        // Tier 1: Lightweight Global Presence + rare room-wide events channel
        this.globalChannel = supabase.channel(this.globalChannelName, {
            config: {
                presence: { key: this.localUserId },
                broadcast: { ack: false, self: false }
            }
        });

        this.globalChannel
            .on('presence', { event: 'sync' }, () => {
                const isNewArrival = this.hasInitialPresenceSynced;
                this.hasInitialPresenceSynced = true;

                const presenceState = this.globalChannel.presenceState();
                const activeIds = new Set<string>();
                const newlyJoined: string[] = [];

                for (const key of Object.keys(presenceState)) {
                    const presences = presenceState[key];
                    if (presences && presences.length > 0) {
                        const data = presences[0];
                        if (!data?.id || String(data.id).startsWith('user_') || /^anon\d*$/i.test(data.username || '')) {
                            continue;
                        }
                        activeIds.add(data.id);

                        if (data.id !== this.localUserId) {
                            const peerZone = (data.zone || 'casino') as 'casino' | 'forest' | 'museum';
                            const sp = ZONE_SPAWNS[peerZone] || ZONE_SPAWNS.casino;
                            const maxCoord = getZoneMapSize(peerZone) - 0.5;
                            const px = clamp(typeof data.x === 'number' ? data.x : sp.x, 0.5, maxCoord);
                            const py = clamp(typeof data.y === 'number' ? data.y : sp.y, 0.5, maxCoord);
                            const peerLv = typeof data.lv === 'number' ? data.lv : 1;
                            if (!this.remotePlayers.has(data.id)) {
                                this.remotePlayers.set(data.id, {
                                    id: data.id,
                                    username: data.username || 'player',
                                    displayName: data.displayName,
                                    avatarUrl: data.avatarUrl || '/unicorn.png',
                                    x: px,
                                    y: py,
                                    targetX: px,
                                    targetY: py,
                                    snapshots: [{ x: px, y: py, t: Date.now() }],
                                    emaDeltaMs: 125,
                                    dir: data.dir || 'SE',
                                    isWalking: false,
                                    isDancing: false,
                                    danceMove: 'disco',
                                    isSpeaking: false,
                                    walkAnimTick: 0,
                                    chips: data.chips ?? 2500,
                                    wins: data.wins ?? 0,
                                    losses: data.losses ?? 0,
                                    zone: peerZone,
                                    layoutVersion: peerLv,
                                    barFx: hydratePeerBarFx(data.fx, Date.now()),
                                    lastNetworkTs: Date.now()
                                });
                                newlyJoined.push(data.id);
                                this.invalidateRemotesCache();
                            } else {
                                const existing = this.remotePlayers.get(data.id)!;
                                const prevZone = existing.zone;
                                if (data.zone) {
                                    existing.zone = peerZone;
                                    if (prevZone !== peerZone) {
                                        this.invalidateRemotesCache();
                                        this.onPeerZoneChanged(data.id, prevZone, peerZone);
                                    }
                                }
                                existing.layoutVersion = peerLv;
                                existing.barFx = hydratePeerBarFx(data.fx, Date.now());
                            }
                        }
                    }
                }

                for (const [id] of this.remotePlayers.entries()) {
                    if (!activeIds.has(id)) {
                        this.remotePlayers.delete(id);
                        this.invalidateRemotesCache();
                        this.onPeerLeft(id);
                    }
                }

                for (const peerId of newlyJoined) {
                    this.onPeerJoined(peerId, isNewArrival);
                }

                this.onOnlineCountChanged(this.remotePlayers.size + 1);
            })
            .on('broadcast', { event: 'forest_event' }, ({ payload }: any) => {
                if (!payload) return;
                this.onForestEventReceived(payload);
            })
            .on('broadcast', { event: 'museum_event' }, ({ payload }: any) => {
                if (!payload) return;
                this.onMuseumEventReceived(payload);
            })
            .on('broadcast', { event: 'dojo_pvp' }, ({ payload }: any) => {
                if (!payload) return;
                this.onDojoPvPReceived(payload as DojoPvPEvent);
            })
            .on('broadcast', { event: 'casino_jackpot' }, ({ payload }: any) => {
                if (!payload) return;
                this.onCasinoJackpot(payload.username, payload.game, payload.amount);
            })
            .on('broadcast', { event: 'stats_sync' }, ({ payload }: any) => {
                if (!payload || !payload.stats) return;
                const st: PlayerEconomyStats = payload.stats;
                const key = (st.x_username || '').replace(/^@/, '').toLowerCase();
                if (key && !/^anon\d*$/i.test(key)) {
                    this.peerEconomyStats.set(key, st);
                    const p = this.remotePlayers.get(st.user_id);
                    if (p) {
                        p.chips = st.chips;
                        p.wins = st.wins;
                        p.losses = st.losses;
                    }
                    this.onStatsUpdated(st);
                }
            })
            .on('broadcast', { event: 'uwu_transfer' }, ({ payload }: any) => {
                if (!payload || !payload.record) return;
                this.onUwuTransferReceived(payload.record);
            });

        this.globalChannel.subscribe(async (status: string) => {
            if (status === 'SUBSCRIBED') {
                await this.globalChannel.track(this.buildPresencePayload());
            }
        });

        // Tier 2: Active zone channel for movement, chat, emotes, table sync & WebRTC signaling
        this.subscribeZoneChannel(this.currentZoneName);
    }

    public broadcastPosition(
        x: number,
        y: number,
        dir: IsoDirection,
        isWalking: boolean,
        isDancing: boolean,
        isSpeaking: boolean,
        danceMove: DanceMoveType = 'disco',
        force = false,
        zone: 'casino' | 'forest' | 'museum' = 'casino'
    ) {
        this.localPlayerState.x = x;
        this.localPlayerState.y = y;
        this.localPlayerState.dir = dir;
        this.localPlayerState.isWalking = isWalking;
        this.localPlayerState.isDancing = isDancing;
        this.localPlayerState.danceMove = danceMove;
        this.localPlayerState.isSpeaking = isSpeaking;
        this.localPlayerState.zone = zone;

        const now = Date.now();
        this.broadcastIntervalMs = this.getAdaptiveBroadcastIntervalMs(zone);
        // Bypass interval throttle immediately when stopping so peers don't freeze short of stop tile
        const isStopTransition = Boolean(this.lastSentPos?.isWalking && !isWalking);
        if (!force && !isStopTransition && now - this.lastBroadcastTime < this.broadcastIntervalMs) {
            return;
        }

        // Dirty/delta check: suppress idle duplicate frames (send only on meaningful change or 15s keepalive)
        const wireFx = this.serializeWireBarFx(now);
        const fxSig = getBarFxSig(wireFx);
        const fxChanged = !this.lastSentPos || this.lastSentPos.fxSig !== fxSig;
        if (!force && this.lastSentPos) {
            const p = this.lastSentPos;
            const unchanged =
                Math.abs(x - p.x) <= 0.02 &&
                Math.abs(y - p.y) <= 0.02 &&
                dir === p.dir &&
                isWalking === p.isWalking &&
                isDancing === p.isDancing &&
                danceMove === p.danceMove &&
                isSpeaking === p.isSpeaking &&
                zone === p.zone &&
                fxSig === p.fxSig;
            if (unchanged && now - p.sentAt < 15000) {
                return;
            }
        }

        this.lastBroadcastTime = now;
        this.lastSentPos = { x, y, dir, isWalking, isDancing, danceMove, isSpeaking, zone, fxSig, sentAt: now };

        if (this.channel) {
            const payload: Record<string, any> = {
                id: this.localUserId,
                username: this.localPlayerState.username,
                x: Math.round(x * 100) / 100,
                y: Math.round(y * 100) / 100,
                dir,
                isWalking,
                isDancing,
                danceMove,
                isSpeaking,
                zone
            };
            if (force || fxChanged) {
                payload.fx = wireFx;
            }
            // Only attach compact avatar & stats on forced state transitions (never send base64 in 10Hz movement packets!)
            if (force) {
                payload.avatarUrl = toCompactAvatarUrl(this.localPlayerState.avatarUrl);
                payload.chips = this.localPlayerState.chips;
                payload.wins = this.localPlayerState.wins;
                payload.losses = this.localPlayerState.losses;
            }
            this.channel.send({
                type: 'broadcast',
                event: 'pos',
                payload
            });
        }
    }

    public broadcastStats(stats: PlayerEconomyStats) {
        this.localPlayerState.chips = stats.chips;
        this.localPlayerState.wins = stats.wins;
        this.localPlayerState.losses = stats.losses;

        const ch = this.getGlobalChannel();
        if (!ch) return;
        ch.send({
            type: 'broadcast',
            event: 'stats_sync',
            payload: {
                stats: {
                    ...stats,
                    avatar_url: toCompactAvatarUrl(stats.avatar_url)
                }
            }
        });
    }

    public broadcastUwuTransfer(record: UwuTransferRecord) {
        const ch = this.getGlobalChannel();
        if (!ch) return;
        ch.send({
            type: 'broadcast',
            event: 'uwu_transfer',
            payload: { record }
        });
    }

    public broadcastChat(text: string) {
        if (!this.channel) return;
        this.localPlayerState.speechBubble = {
            text,
            expiresAt: Date.now() + 6500
        };

        this.channel.send({
            type: 'broadcast',
            event: 'chat',
            payload: {
                id: this.localUserId,
                username: this.localPlayerState.username,
                text
            }
        });
    }

    public broadcastEmote(emote: string) {
        if (!this.channel) return;
        this.localPlayerState.currentEmote = {
            icon: emote,
            expiresAt: Date.now() + 5000
        };

        this.channel.send({
            type: 'broadcast',
            event: 'emote',
            payload: {
                id: this.localUserId,
                emote
            }
        });
    }

    public updateLocalAvatar(avatarUrl: string) {
        const compact = toCompactAvatarUrl(avatarUrl);
        this.localPlayerState.avatarUrl = compact;
        this.schedulePresenceTrack(false);
        if (this.channel) {
            this.broadcastPosition(
                this.localPlayerState.x,
                this.localPlayerState.y,
                this.localPlayerState.dir,
                this.localPlayerState.isWalking,
                this.localPlayerState.isDancing,
                this.localPlayerState.isSpeaking,
                this.localPlayerState.danceMove || 'disco',
                true,
                this.currentZoneName
            );
        }
    }

    public broadcastDJTrack(trackId: number, djUser: string, meta?: { djId?: string; ep?: number }) {
        if (this.currentZoneName !== 'casino' || !this.channel) return;
        const payload: Record<string, unknown> = { trackId, djUser };
        if (meta?.djId) payload.djId = meta.djId;
        if (typeof meta?.ep === 'number' && Number.isFinite(meta.ep)) payload.ep = meta.ep;
        this.channel.send({
            type: 'broadcast',
            event: 'dj_track',
            payload
        });
    }

    public broadcastClubFx(payload: ClubFxEvent) {
        if (this.currentZoneName !== 'casino' || !this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'club_fx',
            payload
        });
    }

    public broadcastGraffitiPixel(x: number, y: number, color: string, brush = 1) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'graffiti_pixel',
            payload: { x, y, color, brush }
        });
    }

    public broadcastGraffitiPixels(pixels: Array<{ x: number; y: number; color: string; brush: number }>) {
        if (!this.channel || pixels.length === 0) return;
        if (pixels.length === 1) {
            const p = pixels[0];
            this.broadcastGraffitiPixel(p.x, p.y, p.color, p.brush);
            return;
        }
        this.channel.send({
            type: 'broadcast',
            event: 'graffiti_pixels',
            payload: { pixels }
        });
    }

    public broadcastGraffitiSnapshot(dataUrl: string) {
        if (!this.channel || !dataUrl) return;
        this.channel.send({
            type: 'broadcast',
            event: 'graffiti_snapshot',
            payload: { dataUrl }
        });
    }

    public broadcastForestEvent(payload: any) {
        const ch = this.getGlobalChannel();
        if (!ch || !payload) return;
        ch.send({
            type: 'broadcast',
            event: 'forest_event',
            payload
        });
    }

    public broadcastMuseumEvent(payload: any) {
        const ch = this.getGlobalChannel();
        if (!ch || !payload) return;
        ch.send({
            type: 'broadcast',
            event: 'museum_event',
            payload
        });
    }

    public broadcastDiceState(snapshot: DiceDuelSnapshot) {
        if (!this.channel || !snapshot) return;
        this.channel.send({
            type: 'broadcast',
            event: 'dice_state_sync',
            payload: { snapshot }
        });
    }

    public broadcastDiceSeats(seats: DiceSeat[]) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'dice_seat_update',
            payload: { seats }
        });
    }

    public broadcastDiceRollRound(round: number, scores: PlayerScore[]) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'dice_round_roll',
            payload: { round, scores }
        });
    }

    public broadcastDiceTournamentWon(winner: PlayerScore) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'dice_tournament_won',
            payload: { winner }
        });
    }

    public broadcastRouletteSpin(winner: RouletteSector) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'roulette_spin',
            payload: { winner }
        });
    }

    public broadcastCasinoJackpot(username: string, game: string, amount: number) {
        const ch = this.getGlobalChannel();
        if (!ch) return;
        ch.send({
            type: 'broadcast',
            event: 'casino_jackpot',
            payload: { username, game, amount }
        });
    }

    public setLocalBarFx(fx: PeerBarFx | null): void {
        const prevSig = getBarFxSig(this.serializeWireBarFx());
        this.localBarFx = fx;
        const nextWire = this.serializeWireBarFx();
        const nextSig = getBarFxSig(nextWire);
        if (prevSig === nextSig) return;
        this.schedulePresenceTrack(false);
        if (this.channel) {
            this.broadcastPosition(
                this.localPlayerState.x,
                this.localPlayerState.y,
                this.localPlayerState.dir,
                this.localPlayerState.isWalking,
                this.localPlayerState.isDancing,
                this.localPlayerState.isSpeaking,
                this.localPlayerState.danceMove || 'disco',
                true,
                this.currentZoneName
            );
        }
    }

    public broadcastBarFxEvent(ev: BarZoneFxEvent): void {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'bar_fx',
            payload: ev
        });
    }

    public broadcastDojoPvP(payload: DojoPvPEvent) {
        const ch = this.getGlobalChannel();
        if (!ch) return;
        ch.send({
            type: 'broadcast',
            event: 'dojo_pvp',
            payload
        });
    }

    public sendWebRTCSignal(toUserId: string, data: any) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'webrtc_signal',
            payload: {
                from: this.localUserId,
                to: toUserId,
                data
            }
        });
    }

    public tickInterpolation(deltaSec: number) {
        const now = Date.now();
        const fallbackLerp = Math.min(1, deltaSec * 12);

        this.remotePlayers.forEach((p) => {
            const buf = p.snapshots;
            if (buf && buf.length >= 2) {
                const ema = p.emaDeltaMs || 125;
                const interpDelayMs = clamp(ema * 1.15, 90, 460);
                const renderTs = now - interpDelayMs;
                const last = buf[buf.length - 1];
                const prev = buf[buf.length - 2];
                if (renderTs <= prev.t) {
                    p.x = prev.x;
                    p.y = prev.y;
                } else if (renderTs <= last.t) {
                    const span = Math.max(1, last.t - prev.t);
                    const u = clamp((renderTs - prev.t) / span, 0, 1);
                    p.x = lerp(prev.x, last.x, u);
                    p.y = lerp(prev.y, last.y, u);
                } else if (p.isWalking && renderTs - last.t <= 100) {
                    const span = Math.max(1, last.t - prev.t);
                    const vx = (last.x - prev.x) / span;
                    const vy = (last.y - prev.y) / span;
                    const dtExtrap = renderTs - last.t;
                    p.x = last.x + vx * dtExtrap;
                    p.y = last.y + vy * dtExtrap;
                } else {
                    p.x = lerp(p.x, last.x, fallbackLerp);
                    p.y = lerp(p.y, last.y, fallbackLerp);
                }
            } else {
                p.x = lerp(p.x, p.targetX, fallbackLerp);
                p.y = lerp(p.y, p.targetY, fallbackLerp);
            }

            if (p.isWalking || p.isDancing) {
                p.walkAnimTick += deltaSec * 6;
            }
        });
    }

    public getRemotePlayers(zoneFilter?: 'casino' | 'forest' | 'museum'): RemotePlayer[] {
        this.rebuildRemotesCacheIfDirty();
        if (!zoneFilter) return this.cachedRemotesAll;
        return this.cachedRemotesByZone[zoneFilter];
    }

    public getZonePlayerCounts(myZone: 'casino' | 'forest' | 'museum'): {
        casino: number;
        forest: number;
        museum: number;
    } {
        let casino = myZone === 'casino' ? 1 : 0;
        let forest = myZone === 'forest' ? 1 : 0;
        let museum = myZone === 'museum' ? 1 : 0;
        this.remotePlayers.forEach((p) => {
            if ((p.zone || 'casino') === 'forest') forest++;
            else if (p.zone === 'museum') museum++;
            else casino++;
        });
        return { casino, forest, museum };
    }

    public getOnlinePeerEconomyStats(): PlayerEconomyStats[] {
        const list: PlayerEconomyStats[] = [];
        this.remotePlayers.forEach((p) => {
            const key = (p.username || '').replace(/^@/, '').toLowerCase();
            const cached = this.peerEconomyStats.get(key);
            list.push({
                user_id: p.id,
                x_username: key || 'anon',
                display_name: p.displayName || key,
                avatar_url: p.avatarUrl || '/unicorn.png',
                chips: cached?.chips ?? p.chips ?? 2500,
                wins: cached?.wins ?? p.wins ?? 0,
                losses: cached?.losses ?? p.losses ?? 0,
                net_profit: cached?.net_profit ?? 0,
                high_score: cached?.high_score ?? 0,
                last_daily_claim: cached?.last_daily_claim ?? null,
                updated_at: new Date().toISOString(),
                isOnline: true
            });
        });
        return list;
    }

    public getRemotePositions(zoneFilter?: 'casino' | 'forest' | 'museum'): Map<string, { x: number; y: number }> {
        const map = new Map<string, { x: number; y: number }>();
        this.remotePlayers.forEach((p, id) => {
            if (!zoneFilter || (p.zone || 'casino') === zoneFilter) {
                map.set(id, { x: p.x, y: p.y });
            }
        });
        return map;
    }

    public destroy() {
        this.cancelPendingGbSyncReq();
        if (this.presenceTrackTimer !== null) {
            clearTimeout(this.presenceTrackTimer);
            this.presenceTrackTimer = null;
        }
        if (this.channel) {
            this.safeRemoveChannel(this.channel);
            this.channel = null;
        }
        if (this.globalChannel) {
            this.safeRemoveChannel(this.globalChannel);
            this.globalChannel = null;
        }
        if (this.dbChannel) {
            this.safeRemoveChannel(this.dbChannel);
            this.dbChannel = null;
        }
        this.remotePlayers.clear();
        this.peerEconomyStats.clear();
        this.invalidateRemotesCache();
    }
}
