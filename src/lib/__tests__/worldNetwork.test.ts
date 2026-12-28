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

    it('broadcastClubFx emits club_fx payload on Casino zone channel and no-ops outside Casino', () => {
        const { mgr, send } = createManager();
        const payload = { kind: 'pad' as const, padId: 'airhorn' as const, user: 'alice', ts: 123 };
        mgr.broadcastClubFx(payload);
        expect(send).toHaveBeenCalledWith({
            type: 'broadcast',
            event: 'club_fx',
            payload
        });

        send.mockClear();
        mgr.setZone('museum');
        mgr.broadcastClubFx(payload);
        mgr.broadcastDJTrack(2, 'alice');
        expect(send).not.toHaveBeenCalled();

        mgr.destroy();
    });

    it('updates local avatar compactly and fires presence/pos sync', () => {
        const { mgr, send } = createManager();
        const track = vi.fn();
        (mgr as any).globalChannel = { track, unsubscribe: vi.fn() };

        mgr.updateLocalAvatar('/unicorn.png');
        expect((mgr as any).localPlayerState.avatarUrl).toBe('/unicorn.png');
        expect(track).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'broadcast',
                event: 'pos',
                payload: expect.objectContaining({ avatarUrl: '/unicorn.png' })
            })
        );
        mgr.destroy();
    });

    it('[N3 strict] broadcastGraffitiPixels batches multi-pixel strokes into 1 graffiti_pixels message and ignores empty batches', () => {
        const { mgr, send } = createManager();

        mgr.broadcastGraffitiPixels([]);
        expect(send).not.toHaveBeenCalled();

        mgr.broadcastGraffitiPixels([
            { x: 4, y: 8, color: '#00ffff', brush: 1 },
            { x: 5, y: 8, color: '#ff00aa', brush: 2 }
        ]);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith({
            type: 'broadcast',
            event: 'graffiti_pixels',
            payload: {
                pixels: [
                    { x: 4, y: 8, color: '#00ffff', brush: 1 },
                    { x: 5, y: 8, color: '#ff00aa', brush: 2 }
                ]
            }
        });
        mgr.destroy();
    });

    it('syncs local barFx via presence + forced pos, clamps boRemMs, keeps 0Hz idle, and emits same-zone bar_fx', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));

        const { mgr, send } = createManager();
        const track = vi.fn();
        (mgr as any).globalChannel = { track, unsubscribe: vi.fn() };

        // Idle baseline send
        mgr.broadcastPosition(11, 11, 'SE', false, false, false, 'disco', false, 'casino');
        expect(send).toHaveBeenCalledTimes(1);

        // Set barFx with oversized boEndsAtMs -> clamped to <= 10000ms
        mgr.setLocalBarFx({ s: ['a'], t: 2, boEndsAtMs: Date.now() + 99999 });
        expect(track).toHaveBeenCalledTimes(1);
        const trackedPayload = track.mock.calls[0][0];
        expect(trackedPayload.fx.s).toEqual(['a']);
        expect(trackedPayload.fx.t).toBe(2);
        expect(trackedPayload.fx.boRemMs).toBe(10000);
        expect(send).toHaveBeenCalledTimes(2);

        // Re-setting identical fxSig does NOT spam presence or pos
        mgr.setLocalBarFx({ s: ['a'], t: 2, boEndsAtMs: Date.now() + 8000 });
        expect(track).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(2);

        // Same-zone bar_fx broadcast
        const cheers = {
            kind: 'cheers' as const,
            userId: 'u-1',
            username: 'alice',
            zone: 'casino' as const,
            x: 11,
            y: 11,
            ts: Date.now()
        };
        mgr.broadcastBarFxEvent(cheers);
        expect(send).toHaveBeenCalledWith({
            type: 'broadcast',
            event: 'bar_fx',
            payload: cheers
        });

        mgr.destroy();
    });

    it('supports >30 crowd tier (333ms), <=8-key Presence payload, 6.5s throttle, cached getRemotePlayers(), monotonic snapshot interpolation, and removeChannel cleanup', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-28T00:00:00Z'));

        const { supabase } = await import('$lib/supabaseClient');
        const removeSpy = vi.spyOn(supabase, 'removeChannel').mockResolvedValue('ok' as any);
        const { mgr } = createManager();
        const remotes = (mgr as any).remotePlayers as Map<string, any>;

        // 31 same-zone peers triggers 3rd crowd tier (333ms)
        for (let i = 0; i < 31; i++) {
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
        (mgr as any).invalidateRemotesCache();
        expect(mgr.getAdaptiveBroadcastIntervalMs('casino')).toBe(333);

        // Cached getRemotePlayers() returns identical array reference while clean
        const ref1 = mgr.getRemotePlayers('casino');
        const ref2 = mgr.getRemotePlayers('casino');
        expect(ref1).toBe(ref2);
        expect(ref1.length).toBe(31);

        // Presence payload <= 8 keys preserving lv & fx
        mgr.setLocalBarFx({ s: ['l'], t: 1, boEndsAtMs: 0 });
        const payload = (mgr as any).buildPresencePayload();
        expect(Object.keys(payload).length).toBeLessThanOrEqual(8);
        expect(payload.lv).toBeDefined();
        expect(payload.fx).toEqual({ s: ['l'], t: 1 });

        // 6.5s leading+trailing Presence throttle
        const track = vi.fn();
        (mgr as any).globalChannel = { track, unsubscribe: vi.fn() };
        (mgr as any).schedulePresenceTrack(false); // leading
        (mgr as any).schedulePresenceTrack(false); // throttled
        (mgr as any).schedulePresenceTrack(false); // throttled
        expect(track).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(6500);
        expect(track).toHaveBeenCalledTimes(2);

        // Monotonic 3-slot snapshot interpolation
        const interpPeer: any = {
            id: 'walker',
            username: 'bob',
            avatarUrl: '/unicorn.png',
            x: 0,
            y: 0,
            targetX: 2,
            targetY: 0,
            dir: 'SE',
            isWalking: true,
            isDancing: false,
            isSpeaking: false,
            walkAnimTick: 0,
            zone: 'casino',
            lastNetworkTs: Date.now(),
            snaps: [
                { x: 0, y: 0, ts: Date.now() - 250 },
                { x: 1, y: 0, ts: Date.now() - 125 },
                { x: 2, y: 0, ts: Date.now() }
            ],
            emaDeltaMs: 125
        };
        remotes.clear();
        remotes.set('walker', interpPeer);
        (mgr as any).invalidateRemotesCache();
        let prevX = interpPeer.x;
        for (let step = 0; step < 5; step++) {
            vi.advanceTimersByTime(32);
            mgr.tickInterpolation(0.032);
            expect(interpPeer.x).toBeGreaterThanOrEqual(prevX);
            prevX = interpPeer.x;
        }
        expect(prevX).toBeGreaterThan(0.5);

        // destroy() invokes supabase.removeChannel
        const ch = (mgr as any).channel;
        mgr.destroy();
        expect(removeSpy).toHaveBeenCalledWith(ch);
        removeSpy.mockRestore();
    });
});
