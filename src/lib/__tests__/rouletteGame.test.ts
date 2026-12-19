import { describe, expect, it, vi } from 'vitest';
import {
    BETTABLE_ROULETTE_SECTORS,
    ROULETTE_SECTORS,
    RouletteGameManager
} from '$lib/game/activities/rouletteGame';

describe('RouletteGameManager', () => {
    it('has sector weights summing to 100 and EV < 1.0 for every bettable sector', () => {
        const totalWeight = ROULETTE_SECTORS.reduce((sum, s) => sum + s.weight, 0);
        expect(totalWeight).toBe(100);

        for (const sector of BETTABLE_ROULETTE_SECTORS) {
            const ev = (sector.weight / 100) * sector.multiplier;
            expect(ev).toBeLessThan(1.0);
        }
    });

    it('passes isRemoteSync=true to onSpinFinished so remote spins never re-broadcast', () => {
        const origRaf = globalThis.requestAnimationFrame;
        const origPerf = globalThis.performance;
        let nowVal = 0;
        const rafQueue: Array<(t: number) => void> = [];

        globalThis.performance = { now: () => nowVal } as any;
        globalThis.requestAnimationFrame = ((cb: (t: number) => void) => {
            rafQueue.push(cb);
            return rafQueue.length;
        }) as any;

        try {
            const mgr = new RouletteGameManager();
            mgr.setActive(false);
            const spy = vi.fn();
            mgr.onSpinFinished = spy;

            mgr.spin(1, true);
            nowVal = 4000;
            while (rafQueue.length > 0) {
                const fn = rafQueue.shift()!;
                fn(nowVal);
            }

            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0][1]).toBe(true);
            mgr.destroy();
        } finally {
            globalThis.requestAnimationFrame = origRaf;
            globalThis.performance = origPerf;
        }
    });
});
