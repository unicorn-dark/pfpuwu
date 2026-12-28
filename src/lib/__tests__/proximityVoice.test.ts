import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    ProximityVoiceManager,
    MAX_VOICE_PEERS,
    VOICE_CONNECT_RADIUS,
    VOICE_DISCONNECT_RADIUS
} from '$lib/game/audio/proximityVoice';

describe('ProximityVoiceManager', () => {
    const origRTC = (globalThis as any).RTCPeerConnection;

    afterEach(() => {
        (globalThis as any).RTCPeerConnection = origRTC;
        vi.restoreAllMocks();
    });

    function installMockRTC(counters?: { creates: number; closes: number; rollbacks: number }) {
        class MockRTCPeerConnection {
            connectionState = 'connected';
            signalingState: RTCSignalingState = 'stable';
            localDescription: any = null;
            remoteDescription: any = null;
            onicecandidate: any = null;
            onconnectionstatechange: any = null;
            ontrack: any = null;
            constructor() {
                if (counters) counters.creates++;
            }
            addTrack = vi.fn();
            addTransceiver = vi.fn();
            getTransceivers = vi.fn(() => []);
            getSenders = vi.fn(() => []);
            createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'mock-offer' }));
            createAnswer = vi.fn(async () => ({ type: 'answer', sdp: 'mock-answer' }));
            setLocalDescription = vi.fn(async (desc: any) => {
                if (desc?.type === 'rollback') {
                    if (counters) counters.rollbacks++;
                    this.signalingState = 'stable';
                    this.localDescription = null;
                } else {
                    this.localDescription = desc;
                    if (desc?.type === 'offer') this.signalingState = 'have-local-offer';
                    if (desc?.type === 'answer') this.signalingState = 'stable';
                }
            });
            setRemoteDescription = vi.fn(async (desc: any) => {
                this.remoteDescription = desc;
                if (desc?.type === 'offer') this.signalingState = 'have-remote-offer';
                if (desc?.type === 'answer') this.signalingState = 'stable';
            });
            addIceCandidate = vi.fn(async () => {});
            close = vi.fn(() => {
                if (counters) counters.closes++;
                this.connectionState = 'closed';
                this.signalingState = 'closed';
            });
        }
        (globalThis as any).RTCPeerConnection = MockRTCPeerConnection;
    }

    it('caps active peers at MAX_VOICE_PEERS (6) choosing the closest same-zone peers', () => {
        installMockRTC();
        const mgr = new ProximityVoiceManager('me');
        const positions = new Map<string, { x: number; y: number }>();

        // 10 peers at distances 1..10 tiles ('me' < 'p01'..'p10' so 'me' initiates)
        for (let i = 1; i <= 10; i++) {
            positions.set(`p${String(i).padStart(2, '0')}`, { x: i, y: 0 });
        }

        mgr.reconcileProximityPeers({ x: 0, y: 0 }, positions);

        expect(MAX_VOICE_PEERS).toBe(6);
        expect(mgr.peers.size).toBe(6);
        for (let i = 1; i <= 6; i++) {
            expect(mgr.peers.has(`p${String(i).padStart(2, '0')}`)).toBe(true);
        }
        for (let i = 7; i <= 10; i++) {
            expect(mgr.peers.has(`p${String(i).padStart(2, '0')}`)).toBe(false);
        }

        mgr.destroy();
    });

    it('uses lazy passive PCs for non-initiators and disconnects peers leaving zone or hysteresis radius', async () => {
        installMockRTC();
        const mgr = new ProximityVoiceManager('me');
        const positions = new Map<string, { x: number; y: number }>([
            ['near', { x: 3, y: 0 }], // 'near' > 'me' -> initiator
            ['leaving', { x: 4, y: 0 }], // 'leaving' < 'me' -> non-initiator waits for inbound offer!
            ['p_far', { x: 5, y: 0 }] // 'p_far' > 'me' -> initiator
        ]);

        mgr.reconcileProximityPeers({ x: 0, y: 0 }, positions);
        expect(mgr.desiredPeerIds.size).toBe(3);
        expect(mgr.peers.has('near')).toBe(true);
        expect(mgr.peers.has('p_far')).toBe(true);
        // Lazy non-initiator PC: no passive 'new' zombie PC allocated before 'leaving' sends an offer
        expect(mgr.peers.has('leaving')).toBe(false);

        // Once 'leaving' sends an inbound offer, 'me' accepts it cleanly
        await mgr.handleSignalingMessage('leaving', 'offer', { type: 'offer', sdp: 'leaving-offer' });
        expect(mgr.peers.size).toBe(3);
        expect(mgr.peers.has('leaving')).toBe(true);

        // Remove `leaving` (changed zone) and push `p_far` beyond VOICE_DISCONNECT_RADIUS (16 tiles)
        const updated = new Map<string, { x: number; y: number }>([
            ['near', { x: 3, y: 0 }],
            ['p_far', { x: VOICE_DISCONNECT_RADIUS + 1, y: 0 }]
        ]);
        mgr.reconcileProximityPeers({ x: 0, y: 0 }, updated);

        expect(mgr.peers.has('near')).toBe(true);
        expect(mgr.peers.has('leaving')).toBe(false);
        expect(mgr.peers.has('p_far')).toBe(false);

        mgr.destroy();
    });

    it('holds boundary oscillation (13.9 <-> 14.1) with 0 churn and blocks orphaned ICE & cap-exceeding offers', async () => {
        const counters = { creates: 0, closes: 0, rollbacks: 0 };
        installMockRTC(counters);
        const signals: Array<{ to: string; type: string }> = [];
        const mgr = new ProximityVoiceManager('a_me', (to, type) => {
            signals.push({ to, type });
        });

        // Oscillate 13.9 <-> 14.1 tiles (inside 16-tile disconnect hysteresis)
        for (let tick = 0; tick < 10; tick++) {
            const dist = tick % 2 === 0 ? VOICE_CONNECT_RADIUS - 0.1 : VOICE_CONNECT_RADIUS + 0.1;
            mgr.reconcileProximityPeers({ x: 0, y: 0 }, new Map([['p_edge', { x: dist, y: 0 }]]));
        }
        expect(counters.creates).toBe(1);
        expect(counters.closes).toBe(0);
        mgr.destroy();

        // Fill 6 peers, then send orphaned ICE and a farther peer #7 offer
        const mgr2 = new ProximityVoiceManager('a_me', (to, type) => {
            signals.push({ to, type });
        });
        const crowd = new Map<string, { x: number; y: number }>();
        for (let i = 1; i <= 7; i++) {
            crowd.set(`p_${i}`, { x: i, y: 0 });
        }
        mgr2.reconcileProximityPeers({ x: 0, y: 0 }, crowd);
        expect(mgr2.peers.size).toBe(MAX_VOICE_PEERS);

        await mgr2.handleSignalingMessage('p_7', {
            type: 'ice',
            candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 1234 typ host' }
        });
        expect(mgr2.peers.size).toBe(MAX_VOICE_PEERS);

        await mgr2.handleSignalingMessage('p_7', 'offer', { type: 'offer', sdp: 'farther-offer' });
        expect(mgr2.peers.size).toBe(MAX_VOICE_PEERS);
        expect(signals.some((s) => s.to === 'p_7' && s.type === 'busy')).toBe(true);

        mgr2.destroy();
    });

    it('rolls back politely on glare and disconnects sourceNode & analyser on removePeer()', async () => {
        const counters = { creates: 0, closes: 0, rollbacks: 0 };
        installMockRTC(counters);
        // 'z_me' > 'a_peer' -> 'z_me' is polite
        const mgr = new ProximityVoiceManager('z_me');
        const peer = (await mgr.connectToPeer('a_peer', true))!;
        expect(peer.connection.signalingState).toBe('have-local-offer');

        // Inbound offer collides while in have-local-offer -> polite rollback then answer
        await mgr.handleSignalingMessage('a_peer', 'offer', { type: 'offer', sdp: 'remote-offer' });
        expect(counters.rollbacks).toBe(1);
        expect(peer.connection.signalingState).toBe('stable');

        // Verify sourceNode + analyser disconnect on removePeer
        const srcDisconnect = vi.fn();
        const anaDisconnect = vi.fn();
        peer.sourceNode = { disconnect: srcDisconnect } as any;
        peer.analyser = { disconnect: anaDisconnect } as any;
        mgr.removePeer('a_peer');
        expect(srcDisconnect).toHaveBeenCalledTimes(1);
        expect(anaDisconnect).toHaveBeenCalledTimes(1);

        mgr.destroy();
    });

    it('never closes the shared audioHub AudioContext on destroy()', () => {
        installMockRTC();
        const mgr = new ProximityVoiceManager('me');
        const closeSpy = vi.fn(async () => {});
        (mgr as any).audioCtx = { close: closeSpy };

        mgr.destroy();

        expect(closeSpy).not.toHaveBeenCalled();
        expect((mgr as any).audioCtx).toBeNull();
    });

    it('initiates outbound when forceOutbound=true even if myUserId >= peerId, gates Safari recvonly renegotiation, and handles ice_batch', async () => {
        installMockRTC();
        // 'z_me' >= 'a_peer' -> normally passive, but forceOutbound=true breaks 50% deadlock on PTT!
        const mgr = new ProximityVoiceManager('z_me');
        const positions = new Map<string, { x: number; y: number }>([['a_peer', { x: 2, y: 0 }]]);
        mgr.reconcileProximityPeers({ x: 0, y: 0 }, positions, false);
        expect(mgr.peers.has('a_peer')).toBe(false);

        mgr.reconcileProximityPeers({ x: 0, y: 0 }, positions, true);
        expect(mgr.peers.has('a_peer')).toBe(true);

        const peer = mgr.peers.get('a_peer')!;
        await peer.signalChain;
        const fakeTrack = { kind: 'audio', enabled: true } as MediaStreamTrack;
        const replaceTrack = vi.fn(async () => {});

        // Case 1: sendrecv already active -> skip redundant createOffer
        (peer.connection.getTransceivers as any).mockReturnValue([
            { sender: { track: fakeTrack, replaceTrack }, receiver: { track: { kind: 'audio' } }, direction: 'sendrecv', currentDirection: 'sendrecv' }
        ]);
        (peer.connection.createOffer as any).mockClear();
        (peer.connection as any).signalingState = 'stable';
        await (mgr as any).attachLocalTrackToPeer('a_peer', peer, fakeTrack);
        expect(replaceTrack).toHaveBeenCalledWith(fakeTrack);
        expect(peer.connection.createOffer).not.toHaveBeenCalled();

        // Case 2: Safari recvonly -> MUST renegotiate with createOffer
        (peer.connection.getTransceivers as any).mockReturnValue([
            { sender: { track: null, replaceTrack }, receiver: { track: { kind: 'audio' } }, direction: 'recvonly', currentDirection: 'recvonly' }
        ]);
        (peer.connection as any).signalingState = 'stable';
        await (mgr as any).attachLocalTrackToPeer('a_peer', peer, fakeTrack);
        expect(peer.connection.createOffer).toHaveBeenCalledTimes(1);

        // Inbound ice_batch queues all candidates cleanly when remoteDescription is absent
        (peer.connection as any).remoteDescription = null;
        await mgr.handleSignalingMessage('a_peer', 'ice_batch', [
            { candidate: 'candidate:1 1 udp 1 127.0.0.1 1001 typ host' },
            { candidate: 'candidate:2 1 udp 1 127.0.0.1 1002 typ host' }
        ]);
        expect(peer.pendingCandidates.length).toBe(2);

        mgr.destroy();
    });
});
