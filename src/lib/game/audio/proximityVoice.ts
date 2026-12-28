// src/lib/game/audio/proximityVoice.ts
/**
 * Cross-Device WebRTC Mesh & Spatial Proximity Audio Manager for UwU World.
 * Engineered for macOS, iPadOS, and iOS Safari + Chrome compatibility:
 * - Uses real <audio autoplay playsinline> elements for remote stream output (avoiding WebKit silent MediaStreamAudioSourceNode bug).
 * - Pre-allocates 'sendrecv' audio transceivers so WebRTC handshakes complete immediately on room join.
 * - Dual hysteresis (14/16 tile distance + 1.5-tile / 3s rank dwell) prevents boundary PC churn.
 * - Lazy non-initiator PCs, guarded inbound offers, serialized per-peer signalChain w/ polite rollback,
 *   2 STUN servers, and full MediaStreamAudioSourceNode/AnalyserNode teardown.
 */

import { gridDistance } from '../isometric/isoMath';
import { audioHub } from './audioHub';

export type VoiceSignalType = 'offer' | 'answer' | 'ice' | 'ice_batch' | 'busy';

export interface PeerAudioNode {
    userId: string;
    connection: RTCPeerConnection;
    audioEl?: HTMLAudioElement;
    sourceNode?: MediaStreamAudioSourceNode;
    gainNode?: GainNode;
    pannerNode?: StereoPannerNode;
    analyser?: AnalyserNode;
    freqData?: Uint8Array<ArrayBuffer>;
    stream?: MediaStream;
    isSpeaking: boolean;
    pendingCandidates: RTCIceCandidateInit[];
    pendingOutboundIce: RTCIceCandidateInit[];
    iceBatchTimer?: ReturnType<typeof setTimeout> | null;
    makingOffer: boolean;
    connectedAtMs: number;
    lastGain: number;
    lastSpeakingMs: number;
    signalChain: Promise<void>;
    disconnectedTimer?: ReturnType<typeof setTimeout> | null;
}

const RTC_CONFIG: RTCConfiguration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ]
};

export const MAX_VOICE_DISTANCE = 12; // Grid tiles radius for proximity voice
export const VOICE_CONNECT_RADIUS = MAX_VOICE_DISTANCE + 2; // 14 tiles connect radius
export const VOICE_DISCONNECT_RADIUS = VOICE_CONNECT_RADIUS + 2; // 16 tiles disconnect hysteresis
export const RANK_HYSTERESIS_TILES = 1.5; // Candidate must be strictly closer by >= 1.5 tiles to evict incumbent
export const MIN_INCUMBENT_DWELL_MS = 3_000; // Incumbent dwells at least 3s before rank eviction
export const MAX_VOICE_PEERS = 6; // Hard cap on active WebRTC peer connections
const MAX_PENDING_CANDIDATES = 32;
const DISCONNECTED_GRACE_MS = 4_000;
const ICE_BATCH_MS = 100;
const IDLE_SILENT_REAP_MS = 90_000;
const BUSY_BACKOFF_STEPS_MS = [10_000, 20_000, 30_000];

export class ProximityVoiceManager {
    private audioCtx: AudioContext | null = null;
    private localStream: MediaStream | null = null;
    private localSourceNode: MediaStreamAudioSourceNode | null = null;
    private localAnalyser: AnalyserNode | null = null;
    private localFreqData: Uint8Array<ArrayBuffer> | null = null;
    public peers = new Map<string, PeerAudioNode>();
    public desiredPeerIds = new Set<string>();

    public isPttActive = false;
    public isMicInitialized = false;
    public isLocalSpeaking = false;
    public isAllMuted = false;
    public micError = '';
    public mutedPeerIds = new Set<string>();

    public onLocalSpeakingChange: (speaking: boolean) => void = () => {};
    public onSignalingMessage: (
        toUserId: string,
        payload: { type: VoiceSignalType; data: any }
    ) => void = () => {};

    private myUserId: string;
    private sendSignal?: (targetUserId: string, type: VoiceSignalType, data: any) => void;
    private onStateChange: () => void;
    private initPromise: Promise<boolean> | null = null;
    private lastMyPos: { x: number; y: number } | null = null;
    private lastSameZonePositions = new Map<string, { x: number; y: number }>();
    private peerBackoff = new Map<string, { until: number; attempts: number }>();

    constructor(
        myUserId: string,
        sendSignal?: (targetUserId: string, type: VoiceSignalType, data: any) => void,
        onStateChange: () => void = () => {}
    ) {
        this.myUserId = myUserId;
        this.sendSignal = sendSignal;
        this.onStateChange = onStateChange;
    }

    private emitSignal(targetUserId: string, type: VoiceSignalType, data: any) {
        this.sendSignal?.(targetUserId, type, data);
        this.onSignalingMessage(targetUserId, { type, data });
    }

    private ensureAudioContext(): AudioContext | null {
        if (typeof window === 'undefined') return null;
        this.audioCtx = audioHub.getContext();
        audioHub.unlock();
        return this.audioCtx;
    }

    public isAnySpeaking(): boolean {
        if (this.isLocalSpeaking) return true;
        for (const peer of this.peers.values()) {
            if (peer.isSpeaking) return true;
        }
        return false;
    }

    /**
     * Call on any user pointer/touch/key interaction so iOS/iPadOS Safari unlocks audio playback
     */
    public unlockAudio() {
        this.ensureAudioContext();
        for (const [, peer] of this.peers) {
            if (peer.audioEl && peer.audioEl.paused) {
                peer.audioEl.play().catch(() => {});
            }
        }
    }

    /**
     * Request microphone access and attach the audio track to any already-connected peers.
     */
    public async init(): Promise<boolean> {
        if (this.isMicInitialized && this.localStream) return true;
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            try {
                if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
                    this.micError = 'Mic requires HTTPS or localhost';
                    this.onStateChange();
                    return false;
                }

                this.ensureAudioContext();

                this.localStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true
                    },
                    video: false
                });

                // Mute tracks by default (Push-To-Talk mode)
                const audioTrack = this.localStream.getAudioTracks()[0];
                if (audioTrack) {
                    audioTrack.enabled = this.isPttActive;
                }

                if (this.audioCtx) {
                    try {
                        this.localSourceNode = this.audioCtx.createMediaStreamSource(this.localStream);
                        this.localAnalyser = this.audioCtx.createAnalyser();
                        this.localAnalyser.fftSize = 256;
                        this.localSourceNode.connect(this.localAnalyser);
                    } catch {}
                }

                this.isMicInitialized = true;
                this.micError = '';

                // Attach newly acquired audio track to all existing peer connections
                if (audioTrack) {
                    for (const [remoteUserId, peer] of this.peers) {
                        await this.attachLocalTrackToPeer(remoteUserId, peer, audioTrack);
                    }
                }

                this.onStateChange();
                return true;
            } catch (err: any) {
                this.micError = err?.message || 'Mic permission denied';
                this.isMicInitialized = false;
                this.onStateChange();
                return false;
            } finally {
                this.initPromise = null;
            }
        })();

        return this.initPromise;
    }

    private enqueuePeerSignalOp(peer: PeerAudioNode, op: () => Promise<void>): Promise<void> {
        const next = peer.signalChain.then(op).catch(() => {});
        peer.signalChain = next;
        return next;
    }

    private attachLocalTrackToPeer(
        remoteUserId: string,
        peer: PeerAudioNode,
        audioTrack: MediaStreamTrack
    ): Promise<void> {
        return this.enqueuePeerSignalOp(peer, async () => {
            const pc = peer.connection;
            if (pc.signalingState === 'closed') return;

            try {
                const transceivers = pc.getTransceivers ? pc.getTransceivers() : [];
                const audioTransceiver = transceivers.find(
                    (t) =>
                        t.sender?.track?.kind === 'audio' ||
                        t.receiver?.track?.kind === 'audio'
                );

                if (audioTransceiver && audioTransceiver.sender) {
                    if (audioTransceiver.direction === 'recvonly') {
                        try {
                            audioTransceiver.direction = 'sendrecv';
                        } catch {}
                    }
                    await audioTransceiver.sender.replaceTrack(audioTrack);
                } else {
                    const existingSender = pc
                        .getSenders()
                        .find((s) => s.track?.kind === 'audio' || s.track === null);
                    if (existingSender) {
                        await existingSender.replaceTrack(audioTrack);
                    } else if (this.localStream) {
                        pc.addTrack(audioTrack, this.localStream);
                    }
                }

                // Renegotiate through serialized signalChain ONLY when transceiver is not already sendrecv/sendonly
                // (preserves Safari recvonly -> sendrecv renegotiation while avoiding needless SDP offers).
                const dir = audioTransceiver?.currentDirection ?? audioTransceiver?.direction;
                const needsOffer = dir !== 'sendrecv' && dir !== 'sendonly';
                if (needsOffer && pc.signalingState === 'stable' && !peer.makingOffer) {
                    peer.makingOffer = true;
                    try {
                        const offer = await pc.createOffer();
                        if (pc.signalingState === 'stable') {
                            await pc.setLocalDescription(offer);
                            this.emitSignal(remoteUserId, 'offer', pc.localDescription);
                        }
                    } finally {
                        peer.makingOffer = false;
                    }
                }
            } catch {}
        });
    }

    public startTransmitting() {
        this.setPushToTalk(true);
    }

    public stopTransmitting() {
        this.setPushToTalk(false);
    }

    /**
     * Activate or deactivate Push-To-Talk (Spacebar / Mobile Mic Button)
     */
    public setPushToTalk(active: boolean) {
        this.unlockAudio();

        if (!this.isMicInitialized) {
            if (active) {
                this.isPttActive = true;
                this.onLocalSpeakingChange(true);
                this.onStateChange();
                this.init().then((ok) => {
                    if (ok && this.localStream) {
                        this.localStream.getAudioTracks().forEach((t) => {
                            t.enabled = this.isPttActive;
                        });
                        this.onLocalSpeakingChange(this.isPttActive);
                        this.onStateChange();
                    } else {
                        this.isPttActive = false;
                        this.onLocalSpeakingChange(false);
                        this.onStateChange();
                    }
                });
            } else {
                this.isPttActive = false;
                this.onLocalSpeakingChange(false);
                this.onStateChange();
            }
            return;
        }

        this.isPttActive = active;
        if (this.localStream) {
            this.localStream.getAudioTracks().forEach((track) => {
                track.enabled = active;
            });
        }

        this.onLocalSpeakingChange(active);
        this.onStateChange();
    }

    private getPeerDistance(peerId: string): number {
        if (!this.lastMyPos) return Infinity;
        const pos = this.lastSameZonePositions.get(peerId);
        if (!pos) return Infinity;
        return gridDistance(this.lastMyPos.x, this.lastMyPos.y, pos.x, pos.y);
    }

    private recordBusyBackoff(peerId: string) {
        const prev = this.peerBackoff.get(peerId);
        const attempts = (prev?.attempts || 0) + 1;
        const waitMs =
            BUSY_BACKOFF_STEPS_MS[Math.min(BUSY_BACKOFF_STEPS_MS.length - 1, attempts - 1)];
        this.peerBackoff.set(peerId, { until: Date.now() + waitMs, attempts });
    }

    /**
     * Establish WebRTC peer connection with a remote player
     */
    public async connectToPeer(remoteUserId: string, initiator: boolean): Promise<PeerAudioNode | null> {
        if (!remoteUserId || remoteUserId === this.myUserId) return null;

        const existing = this.peers.get(remoteUserId);
        if (existing) {
            const state = existing.connection.connectionState;
            if (state !== 'failed' && state !== 'closed' && state !== 'disconnected') {
                return existing;
            }
            this.removePeer(remoteUserId);
        }

        const pc = new RTCPeerConnection(RTC_CONFIG);
        const peerNode: PeerAudioNode = {
            userId: remoteUserId,
            connection: pc,
            isSpeaking: false,
            pendingCandidates: [],
            pendingOutboundIce: [],
            iceBatchTimer: null,
            makingOffer: false,
            connectedAtMs: Date.now(),
            lastGain: -1,
            lastSpeakingMs: Date.now(),
            signalChain: Promise.resolve(),
            disconnectedTimer: null
        };

        this.peers.set(remoteUserId, peerNode);

        // Attach local audio track if already initialized, otherwise pre-allocate a sendrecv audio transceiver
        const localTrack = this.localStream?.getAudioTracks()[0];
        if (localTrack && this.localStream) {
            pc.addTrack(localTrack, this.localStream);
        } else if (typeof pc.addTransceiver === 'function') {
            try {
                pc.addTransceiver('audio', { direction: 'sendrecv' });
            } catch {}
        }

        // ICE Candidate Handler (100ms batching reduces Supabase broadcast frames per connection)
        pc.onicecandidate = (event) => {
            if (!event.candidate) return;
            const json = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
            peerNode.pendingOutboundIce.push(json);
            if (!peerNode.iceBatchTimer) {
                peerNode.iceBatchTimer = setTimeout(() => {
                    peerNode.iceBatchTimer = null;
                    if (this.peers.get(remoteUserId) !== peerNode) return;
                    if (peerNode.pendingOutboundIce.length === 0) return;
                    const batch = peerNode.pendingOutboundIce.splice(0);
                    if (batch.length === 1) {
                        this.emitSignal(remoteUserId, 'ice', batch[0]);
                    } else {
                        this.emitSignal(remoteUserId, 'ice_batch', batch);
                    }
                }, ICE_BATCH_MS);
            }
        };

        pc.onconnectionstatechange = () => {
            const st = pc.connectionState;
            if (st === 'connected') {
                this.peerBackoff.delete(remoteUserId);
                if (peerNode.disconnectedTimer) {
                    clearTimeout(peerNode.disconnectedTimer);
                    peerNode.disconnectedTimer = null;
                }
            } else if (st === 'disconnected') {
                if (!peerNode.disconnectedTimer) {
                    peerNode.disconnectedTimer = setTimeout(() => {
                        peerNode.disconnectedTimer = null;
                        if (this.peers.get(remoteUserId) !== peerNode) return;
                        if (pc.connectionState !== 'disconnected') return;
                        if (this.myUserId < remoteUserId && pc.signalingState === 'stable') {
                            void this.enqueuePeerSignalOp(peerNode, async () => {
                                if (pc.connectionState !== 'disconnected') return;
                                try {
                                    peerNode.makingOffer = true;
                                    const offer = await pc.createOffer({ iceRestart: true });
                                    await pc.setLocalDescription(offer);
                                    this.emitSignal(remoteUserId, 'offer', pc.localDescription);
                                } catch {
                                    this.removePeer(remoteUserId);
                                } finally {
                                    peerNode.makingOffer = false;
                                }
                            });
                        } else {
                            this.removePeer(remoteUserId);
                        }
                    }, DISCONNECTED_GRACE_MS);
                }
            } else if (st === 'failed' || st === 'closed') {
                this.removePeer(remoteUserId);
            }
        };

        // Remote Track Handler
        pc.ontrack = (event) => {
            const remoteStream = event.streams?.[0] || new MediaStream([event.track]);
            this.setupRemoteAudioPipeline(peerNode, remoteStream);
        };

        if (initiator) {
            await this.enqueuePeerSignalOp(peerNode, async () => {
                if (this.peers.get(remoteUserId) !== peerNode || pc.signalingState === 'closed') return;
                try {
                    peerNode.makingOffer = true;
                    const offer = await pc.createOffer();
                    if (pc.signalingState === 'stable') {
                        await pc.setLocalDescription(offer);
                        this.emitSignal(remoteUserId, 'offer', pc.localDescription);
                    }
                } catch (err) {
                    console.warn('WebRTC Offer Error:', err);
                } finally {
                    peerNode.makingOffer = false;
                }
            });
        }

        return peerNode;
    }

    /**
     * Handle incoming signaling messages (Offer, Answer, ICE, Busy) from Supabase Realtime Broadcast
     */
    public async handleSignalingMessage(
        fromUserId: string,
        typeOrPayload:
            | VoiceSignalType
            | { type: VoiceSignalType; data?: any; sdp?: any; candidate?: any },
        maybeData?: any
    ) {
        if (!fromUserId || fromUserId === this.myUserId || !typeOrPayload) return;

        let type: VoiceSignalType;
        let data: any;
        if (typeof typeOrPayload === 'string') {
            type = typeOrPayload;
            data = maybeData;
        } else {
            type = typeOrPayload.type;
            data = typeOrPayload.data ?? typeOrPayload.sdp ?? typeOrPayload.candidate;
        }
        if (!type) return;

        if (type === 'busy') {
            this.recordBusyBackoff(fromUserId);
            const cur = this.peers.get(fromUserId);
            if (cur && cur.connection.connectionState !== 'connected') {
                this.removePeer(fromUserId);
            }
            return;
        }
        if (!data) return;

        let peer = this.peers.get(fromUserId);
        // Never resurrect zombie RTCPeerConnections on orphaned late ICE or Answer packets!
        if (!peer && type !== 'offer') {
            return;
        }

        if (!peer && type === 'offer') {
            // Admission guard for inbound offers: check zone/radius & MAX_VOICE_PEERS cap
            const hasPositionTable = this.lastSameZonePositions.size > 0 && this.lastMyPos !== null;
            if (hasPositionTable) {
                const dist = this.getPeerDistance(fromUserId);
                if (!Number.isFinite(dist) || dist > VOICE_DISCONNECT_RADIUS) {
                    this.emitSignal(fromUserId, 'busy', { reason: 'out_of_range' });
                    return;
                }
                if (this.peers.size >= MAX_VOICE_PEERS) {
                    // Find farthest current incumbent; admit only if strictly closer by RANK_HYSTERESIS_TILES
                    let farthestId: string | null = null;
                    let farthestDist = -1;
                    for (const [id] of this.peers) {
                        const d = this.getPeerDistance(id);
                        if (d > farthestDist) {
                            farthestDist = d;
                            farthestId = id;
                        }
                    }
                    if (farthestId && dist + RANK_HYSTERESIS_TILES < farthestDist) {
                        this.removePeer(farthestId);
                    } else {
                        this.emitSignal(fromUserId, 'busy', { reason: 'cap_full' });
                        return;
                    }
                }
            } else if (this.peers.size >= MAX_VOICE_PEERS) {
                this.emitSignal(fromUserId, 'busy', { reason: 'cap_full' });
                return;
            }

            peer = (await this.connectToPeer(fromUserId, false)) || undefined;
        }
        if (!peer) return;

        const targetPeer = peer;
        await this.enqueuePeerSignalOp(targetPeer, async () => {
            if (this.peers.get(fromUserId) !== targetPeer) return;
            const pc = targetPeer.connection;
            if (pc.signalingState === 'closed') return;

            try {
                if (type === 'offer') {
                    // Perfect Negotiation polite peer resolution with explicit rollback
                    const isPolite = this.myUserId > fromUserId;
                    const offerCollision = targetPeer.makingOffer || pc.signalingState !== 'stable';
                    if (offerCollision && !isPolite) {
                        return;
                    }
                    if (offerCollision && isPolite && pc.signalingState === 'have-local-offer') {
                        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
                    }

                    const desc =
                        typeof RTCSessionDescription !== 'undefined'
                            ? new RTCSessionDescription(data)
                            : data;
                    await pc.setRemoteDescription(desc);
                    await this.flushPendingCandidates(targetPeer);

                    const localTrack = this.localStream?.getAudioTracks()[0];
                    if (localTrack) {
                        const sender = pc
                            .getSenders()
                            .find((s) => s.track?.kind === 'audio' || s.track === null);
                        if (sender && sender.track !== localTrack) {
                            await sender.replaceTrack(localTrack).catch(() => {});
                        }
                    }

                    const answer = await pc.createAnswer();
                    await pc.setLocalDescription(answer);
                    this.emitSignal(fromUserId, 'answer', pc.localDescription);
                } else if (type === 'answer') {
                    if (pc.signalingState === 'have-local-offer') {
                        const desc =
                            typeof RTCSessionDescription !== 'undefined'
                                ? new RTCSessionDescription(data)
                                : data;
                        await pc.setRemoteDescription(desc);
                        await this.flushPendingCandidates(targetPeer);
                    }
                } else if (type === 'ice') {
                    if (pc.remoteDescription && pc.remoteDescription.type) {
                        const cand =
                            typeof RTCIceCandidate !== 'undefined'
                                ? new RTCIceCandidate(data)
                                : data;
                        await pc.addIceCandidate(cand).catch(() => {});
                    } else if (targetPeer.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
                        targetPeer.pendingCandidates.push(data);
                    }
                } else if (type === 'ice_batch' && Array.isArray(data)) {
                    for (const item of data) {
                        if (!item) continue;
                        if (pc.remoteDescription && pc.remoteDescription.type) {
                            const cand =
                                typeof RTCIceCandidate !== 'undefined'
                                    ? new RTCIceCandidate(item)
                                    : item;
                            await pc.addIceCandidate(cand).catch(() => {});
                        } else if (targetPeer.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
                            targetPeer.pendingCandidates.push(item);
                        }
                    }
                }
            } catch (err) {
                console.warn('Signaling message error:', err);
            }
        });
    }

    private async flushPendingCandidates(peer: PeerAudioNode) {
        if (!peer.connection.remoteDescription) return;
        while (peer.pendingCandidates.length > 0) {
            const candidate = peer.pendingCandidates.shift();
            if (candidate) {
                try {
                    const cand =
                        typeof RTCIceCandidate !== 'undefined'
                            ? new RTCIceCandidate(candidate)
                            : candidate;
                    await peer.connection.addIceCandidate(cand);
                } catch {}
            }
        }
    }

    /**
     * Attach remote MediaStream to an HTML5 <audio autoplay playsinline> element
     * for reliable playback across iOS, iPadOS, and macOS, plus WebAudio Analyser for speaking rings.
     */
    private setupRemoteAudioPipeline(peer: PeerAudioNode, stream: MediaStream) {
        if (typeof document === 'undefined') return;
        peer.stream = stream;

        if (!peer.audioEl) {
            const audio = document.createElement('audio');
            audio.autoplay = true;
            (audio as any).playsInline = true;
            audio.setAttribute('playsinline', 'true');
            audio.setAttribute('webkit-playsinline', 'true');
            audio.controls = false;
            audio.style.display = 'none';
            document.body.appendChild(audio);
            peer.audioEl = audio;
        }

        if (peer.audioEl.srcObject !== stream) {
            peer.audioEl.srcObject = stream;
            peer.audioEl.volume = 1.0;
            peer.audioEl.play().catch(() => {});
        }

        const ctx = this.ensureAudioContext();
        if (ctx && !peer.analyser) {
            try {
                const source = ctx.createMediaStreamSource(stream);
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 256;
                source.connect(analyser);
                peer.sourceNode = source;
                peer.analyser = analyser;
            } catch {}
        }
    }

    /**
     * Update spatial volume for all connected peers based on 2D grid distance & zone match
     */
    public updateSpatialVolumes(
        myPosOrX: { x: number; y: number } | number,
        remotePositionsOrY: Map<string, { x: number; y: number }> | number,
        maybeRemotePositions?: Map<string, { x: number; y: number }>,
        myMuteAll = false
    ) {
        let myX: number;
        let myY: number;
        let remotePositions: Map<string, { x: number; y: number }>;

        if (typeof myPosOrX === 'object') {
            myX = myPosOrX.x;
            myY = myPosOrX.y;
            remotePositions = remotePositionsOrY as Map<string, { x: number; y: number }>;
        } else {
            myX = myPosOrX;
            myY = remotePositionsOrY as number;
            remotePositions = maybeRemotePositions || new Map();
        }

        const effectiveMute = myMuteAll || this.isAllMuted;
        const nowMs = Date.now();

        if (this.isPttActive && this.localAnalyser) {
            if (!this.localFreqData || this.localFreqData.length !== this.localAnalyser.frequencyBinCount) {
                this.localFreqData = new Uint8Array(new ArrayBuffer(this.localAnalyser.frequencyBinCount));
            }
            this.localAnalyser.getByteFrequencyData(this.localFreqData);
            let sum = 0;
            for (let i = 0; i < this.localFreqData.length; i++) sum += this.localFreqData[i];
            const avg = sum / this.localFreqData.length;
            this.isLocalSpeaking = avg > 8;
        } else {
            this.isLocalSpeaking = this.isPttActive;
        }

        for (const [userId, peer] of Array.from(this.peers.entries())) {
            const pos = remotePositions.get(userId);

            if (!pos || effectiveMute || this.mutedPeerIds.has(userId)) {
                if (peer.audioEl && peer.lastGain !== 0) {
                    peer.audioEl.volume = 0;
                    peer.lastGain = 0;
                }
                peer.isSpeaking = false;
                continue;
            }

            const dist = gridDistance(myX, myY, pos.x, pos.y);
            let targetGain = 0;

            if (dist < MAX_VOICE_DISTANCE) {
                targetGain = Math.max(0, Math.min(1, Math.pow(1 - dist / MAX_VOICE_DISTANCE, 1.35)));
            }

            if (peer.audioEl && Math.abs(targetGain - peer.lastGain) > 0.01) {
                peer.audioEl.volume = targetGain;
                peer.lastGain = targetGain;
            }

            const isConnected = peer.connection.connectionState === 'connected';
            if (peer.analyser && targetGain > 0.02 && isConnected) {
                if (!peer.freqData || peer.freqData.length !== peer.analyser.frequencyBinCount) {
                    peer.freqData = new Uint8Array(new ArrayBuffer(peer.analyser.frequencyBinCount));
                }
                peer.analyser.getByteFrequencyData(peer.freqData);
                let sum = 0;
                for (let i = 0; i < peer.freqData.length; i++) sum += peer.freqData[i];
                const avg = sum / peer.freqData.length;
                peer.isSpeaking = avg > 8;
            } else {
                peer.isSpeaking = false;
            }

            if (peer.isSpeaking || this.isLocalSpeaking) {
                peer.lastSpeakingMs = nowMs;
            } else if (isConnected && nowMs - peer.lastSpeakingMs > IDLE_SILENT_REAP_MS) {
                this.removePeer(userId);
            }
        }

        audioHub.setVoiceDucking(this.isAnySpeaking());
    }

    public toggleUserMute(userId?: string): boolean {
        if (!userId) {
            this.isAllMuted = !this.isAllMuted;
            if (this.isAllMuted) {
                for (const [, peer] of this.peers) {
                    if (peer.audioEl) peer.audioEl.volume = 0;
                }
            }
            return this.isAllMuted;
        }
        if (this.mutedPeerIds.has(userId)) {
            this.mutedPeerIds.delete(userId);
            return false;
        }
        this.mutedPeerIds.add(userId);
        const peer = this.peers.get(userId);
        if (peer?.audioEl) {
            peer.audioEl.volume = 0;
        }
        return true;
    }

    public removePeer(userId: string) {
        const peer = this.peers.get(userId);
        if (peer) {
            if (peer.disconnectedTimer) {
                clearTimeout(peer.disconnectedTimer);
                peer.disconnectedTimer = null;
            }
            if (peer.iceBatchTimer) {
                clearTimeout(peer.iceBatchTimer);
                peer.iceBatchTimer = null;
            }
            peer.pendingOutboundIce.length = 0;
            try {
                peer.sourceNode?.disconnect();
            } catch {}
            try {
                peer.analyser?.disconnect();
            } catch {}
            peer.sourceNode = undefined;
            peer.analyser = undefined;
            try {
                peer.connection.close();
            } catch {}
            if (peer.audioEl) {
                try {
                    peer.audioEl.pause();
                    peer.audioEl.srcObject = null;
                    peer.audioEl.remove();
                } catch {}
            }
            this.peers.delete(userId);
        }
    }

    /**
     * Reconcile active WebRTC peers with dual hysteresis:
     * 1. Distance hysteresis: admit <= 14 tiles, keep incumbents <= 16 tiles.
     * 2. Rank hysteresis: when at MAX_VOICE_PEERS (6), only evict farthest incumbent if candidate
     *    is strictly closer by >= 1.5 tiles AND incumbent dwelled >= 3s.
     * 3. Lazy non-initiator PCs: only the initiator (`myUserId < peerId`) opens an outbound PC;
     *    non-initiators wait for the initiator's offer (eliminating stuck passive 'new' zombie slots).
     */
    public reconcileProximityPeers(
        myPos: { x: number; y: number },
        sameZonePositions: Map<string, { x: number; y: number }>,
        forceOutbound = false
    ) {
        const now = Date.now();
        this.lastMyPos = myPos;
        this.lastSameZonePositions = new Map(sameZonePositions);

        // 1. Collect surviving incumbents (same zone AND within VOICE_DISCONNECT_RADIUS = 16 tiles)
        const incumbents: Array<{ userId: string; dist: number; connectedAtMs: number }> = [];
        for (const [peerId, peer] of Array.from(this.peers.entries())) {
            const pos = sameZonePositions.get(peerId);
            if (!pos) {
                this.removePeer(peerId);
                continue;
            }
            const dist = gridDistance(myPos.x, myPos.y, pos.x, pos.y);
            if (dist > VOICE_DISCONNECT_RADIUS) {
                this.removePeer(peerId);
                continue;
            }
            incumbents.push({ userId: peerId, dist, connectedAtMs: peer.connectedAtMs });
        }
        incumbents.sort((a, b) => a.dist - b.dist);

        // 2. Collect fresh candidates within VOICE_CONNECT_RADIUS (14 tiles) not already connected
        const incumbentIds = new Set(incumbents.map((i) => i.userId));
        const candidates: Array<{ userId: string; dist: number }> = [];
        for (const [peerId, pos] of sameZonePositions.entries()) {
            if (!peerId || peerId === this.myUserId || incumbentIds.has(peerId)) continue;
            const dist = gridDistance(myPos.x, myPos.y, pos.x, pos.y);
            if (dist <= VOICE_CONNECT_RADIUS) {
                candidates.push({ userId: peerId, dist });
            }
        }
        candidates.sort((a, b) => a.dist - b.dist);

        // 3. Build desired set preserving incumbents (capped at MAX_VOICE_PEERS)
        const selected = incumbents.slice(0, MAX_VOICE_PEERS);
        let candIdx = 0;
        while (selected.length < MAX_VOICE_PEERS && candIdx < candidates.length) {
            selected.push({ ...candidates[candIdx++], connectedAtMs: now });
        }

        // 4. Rank hysteresis swap: replace farthest eligible incumbent only if candidate beats it by >= 1.5 tiles & >= 3s dwell
        while (candIdx < candidates.length && selected.length === MAX_VOICE_PEERS) {
            selected.sort((a, b) => a.dist - b.dist);
            const cand = candidates[candIdx++];
            let evictIdx = -1;
            for (let i = selected.length - 1; i >= 0; i--) {
                const inc = selected[i];
                if (
                    cand.dist + RANK_HYSTERESIS_TILES < inc.dist &&
                    now - inc.connectedAtMs >= MIN_INCUMBENT_DWELL_MS
                ) {
                    evictIdx = i;
                    break;
                }
            }
            if (evictIdx === -1) break;
            selected[evictIdx] = { ...cand, connectedAtMs: now };
        }

        const desired = new Set(selected.map((s) => s.userId));
        this.desiredPeerIds = desired;

        // 5. Disconnect any incumbent evicted from desired
        for (const [peerId] of Array.from(this.peers.entries())) {
            if (!desired.has(peerId)) {
                this.removePeer(peerId);
            }
        }

        // 6. Initiator-only outbound connect unless forceOutbound (PTT pressed: avoids 50% deadlock with lazy peers)
        for (const peerId of desired) {
            if (this.peers.has(peerId)) continue;
            if (!forceOutbound && this.myUserId >= peerId) continue;
            const backoff = this.peerBackoff.get(peerId);
            if (backoff && now < backoff.until) continue;
            void this.connectToPeer(peerId, true);
        }
    }

    public destroy() {
        for (const [userId] of Array.from(this.peers.keys())) {
            this.removePeer(userId);
        }
        this.peers.clear();
        this.desiredPeerIds.clear();
        this.lastSameZonePositions.clear();
        this.peerBackoff.clear();

        try {
            this.localSourceNode?.disconnect();
        } catch {}
        try {
            this.localAnalyser?.disconnect();
        } catch {}
        this.localSourceNode = null;
        this.localAnalyser = null;

        if (this.localStream) {
            this.localStream.getTracks().forEach((t) => t.stop());
            this.localStream = null;
        }

        // Never close the shared audioHub AudioContext! Just release our reference.
        this.audioCtx = null;
    }
}
