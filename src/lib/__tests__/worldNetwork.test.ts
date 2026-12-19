import { describe, expect, it, vi, afterEach } from 'vitest';
import { WorldNetworkManager } from '$lib/game/network/worldNetwork';

describe('WorldNetworkManager', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    function createManager() {
        const mgr = new WorldNetworkManager('u-1', {
            id: 'u-1',
            username: 'alice',
            avatarUrl: '/unicorn.png',
            x: 11,
            y: 11,
            dir: 'SE',
            isWalking: false,
            isDancing: false,
            isSpeaking: false,
            walkAnimTick: 0,
            zone: 'casino'
        });
        const send = vi.fn();
        (mgr as any).channel = { send, unsubscribe: vi.fn() };
        return { mgr, send };
    }

    it('suppresses idle duplicate frames, sends on delta > 0.02 or state change, and sends 15s keepalive', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-19T00:00:00Z'));

        const { mgr, send } = createManager();

        // First call sends
        mgr.broadcastPosition(11, 11, 'SE', false, false, false, 'disco', false, 'casino');
        expect(send).toHaveBeenCalledTimes(1);

        // Idle duplicate frames suppressed across 5 seconds
        for (let i = 0; i < 20; i++) {
            vi.advanceTimersByTime(250);
            mgr.broadcastPosition(11.01, 11.01, 'SE', false, false, false, 'disco', false, 'casino');
        }
        expect(send).toHaveBeenCalledTimes(1);

        // Meaningful movement sends immediately
        vi.advanceTimersByTime(200);
        mgr.broadcastPosition(11.5, 11, 'SE', true, false, false, 'disco', false, 'casino');
        expect(send).toHaveBeenCalledTimes(2);

        // State change (dancing) sends immediately
        vi.advanceTimersByTime(200);
        mgr.broadcastPosition(11.5, 11, 'SE', false, true, false, 'spin', false, 'casino');
        expect(send).toHaveBeenCalledTimes(3);

        // Idle keepalive fires at 15s
        vi.advanceTimersByTime(15000);
        mgr.broadcastPosition(11.5, 11, 'SE', false, true, false, 'spin', false, 'casino');
        expect(send).toHaveBeenCalledTimes(4);

        mgr.destroy();
    });

    it('adapts broadcast interval between 8Hz (<=15 peers) and 5Hz (>15 peers)', () => {
        const { mgr } = createManager();
        const remotes = (mgr as any).remotePlayers as Map<string, any>;

        for (let i = 0; i < 15; i++) {
            remotes.set(`p-${i}`, {
                id: `p-${i}`,
                username: `u${i}`,
                avatarUrl: '/unicorn.png',
                x: 10,
                y: 10,
                targetX: 10,
                targetY: 10,
                dir: 'SE',
                isWalking: false,
                isDancing: false,
                isSpeaking: false,
                walkAnimTick: 0,
                zone: 'casino',
                lastNetworkTs: Date.now()
            });
        }
        expect(mgr.getAdaptiveBroadcastIntervalMs('casino')).toBe(125);

        // 16th same-zone peer drops rate to 5Hz (200ms)
        remotes.set('p-15', { ...remotes.get('p-0'), id: 'p-15' });
        expect(mgr.getAdaptiveBroadcastIntervalMs('casino')).toBe(200);

        // Other zone remains at 8Hz
        expect(mgr.getAdaptiveBroadcastIntervalMs('museum')).toBe(125);
        mgr.destroy();
    });

    it('clears lastSentPos on setZone so next broadcastPosition sends immediately', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-19T00:00:00Z'));

        const { mgr, send } = createManager();
        mgr.broadcastPosition(11, 11, 'SE', false, false, false, 'disco', false, 'casino');
        expect(send).toHaveBeenCalledTimes(1);

        mgr.setZone('museum');
        // Even at the exact same coords immediately after zone change, broadcast must fire
        mgr.broadcastPosition(11, 11, 'SE', false, false, false, 'disco', false, 'museum');
        expect(send).toHaveBeenCalledTimes(2);
        expect((mgr as any).currentZoneName).toBe('museum');
        mgr.destroy();
    });

    it('broadcastClubFx emits club_fx payload on global channel', () => {
        const { mgr, send } = createManager();
        const payload = { kind: 'pad' as const, padId: 'airhorn' as const, user: 'alice', ts: 123 };
        mgr.broadcastClubFx(payload);
        expect(send).toHaveBeenCalledWith({
            type: 'broadcast',
            event: 'club_fx',
            payload
        });
        mgr.destroy();
    });
});
