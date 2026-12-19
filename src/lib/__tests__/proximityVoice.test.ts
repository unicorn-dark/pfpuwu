import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    ProximityVoiceManager,
    MAX_VOICE_PEERS,
    VOICE_CONNECT_RADIUS
} from '$lib/game/audio/proximityVoice';

describe('ProximityVoiceManager', () => {
    const origRTC = (globalThis as any).RTCPeerConnection;

    afterEach(() => {
        (globalThis as any).RTCPeerConnection = origRTC;
        vi.restoreAllMocks();
    });

    function installMockRTC() {
        class MockRTCPeerConnection {
            connectionState = 'connected';
            signalingState = 'stable';
            localDescription = { type: 'offer', sdp: 'mock' };
            remoteDescription = null;
            onicecandidate: any = null;
            onconnectionstatechange: any = null;
            ontrack: any = null;
            addTrack = vi.fn();
            addTransceiver = vi.fn();
            getTransceivers = vi.fn(() => []);
            getSenders = vi.fn(() => []);
            createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'mock' }));
            setLocalDescription = vi.fn(async () => {});
            close = vi.fn(() => {
                this.connectionState = 'closed';
            });
        }
        (globalThis as any).RTCPeerConnection = MockRTCPeerConnection;
    }

    it('caps active peers at MAX_VOICE_PEERS (6) choosing the closest same-zone peers', () => {
        installMockRTC();
        const mgr = new ProximityVoiceManager('me');
        const positions = new Map<string, { x: number; y: number }>();

        // 10 peers at distances 1..10 tiles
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

    it('disconnects peers that leave the zone or move past hysteresis radius', () => {
        installMockRTC();
        const mgr = new ProximityVoiceManager('me');
        const positions = new Map<string, { x: number; y: number }>([
            ['near', { x: 3, y: 0 }],
            ['leaving', { x: 4, y: 0 }],
            ['far', { x: 5, y: 0 }]
        ]);

        mgr.reconcileProximityPeers({ x: 0, y: 0 }, positions);
        expect(mgr.peers.size).toBe(3);

        // Remove `leaving` (changed zone) and push `far` beyond VOICE_CONNECT_RADIUS + 2 (16 tiles)
        const updated = new Map<string, { x: number; y: number }>([
            ['near', { x: 3, y: 0 }],
            ['far', { x: VOICE_CONNECT_RADIUS + 3, y: 0 }]
        ]);
        mgr.reconcileProximityPeers({ x: 0, y: 0 }, updated);

        expect(mgr.peers.has('near')).toBe(true);
        expect(mgr.peers.has('leaving')).toBe(false);
        expect(mgr.peers.has('far')).toBe(false);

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
});
