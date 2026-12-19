import { describe, expect, it, vi } from 'vitest';
import { WorldSimulation } from '$lib/game/isometric/worldSimulation';
import { CASINO_STATIONS } from '$lib/game/isometric/stationRegistry';

describe('WorldSimulation discrete HUD emission', () => {
    it('emits onHudChange only when zone, station, prompt, zone name, or dancing changes', () => {
        const sim = new WorldSimulation();
        const onHudChange = vi.fn();
        sim.onHudChange = onHudChange;

        // Initial spawn at (11,11) inside Casino Lounge matches initial lastHud -> 0 emissions
        expect(sim.emitHudIfChanged()).toBe(false);
        expect(onHudChange).toHaveBeenCalledTimes(0);

        // Walk slightly within the same Casino sub-district away from stations -> 0 emissions
        sim.x = 11.2;
        sim.y = 11.3;
        expect(sim.emitHudIfChanged()).toBe(false);
        sim.x = 11.4;
        sim.y = 11.1;
        expect(sim.emitHudIfChanged()).toBe(false);
        expect(onHudChange).toHaveBeenCalledTimes(0);

        // Walk right onto the Craps station -> 1 emission
        sim.x = CASINO_STATIONS.dice.teleport.x;
        sim.y = CASINO_STATIONS.dice.teleport.y;
        expect(sim.emitHudIfChanged()).toBe(true);
        expect(onHudChange).toHaveBeenCalledTimes(1);
        expect(onHudChange.mock.calls[0][0].activeStation).toBe('dice');

        // Keep fidgeting inside the same Craps station -> 0 extra emissions
        sim.x += 0.1;
        expect(sim.emitHudIfChanged()).toBe(false);
        expect(onHudChange).toHaveBeenCalledTimes(1);

        // Start dancing -> 1 emission
        sim.isDancing = true;
        expect(sim.emitHudIfChanged()).toBe(true);
        expect(onHudChange).toHaveBeenCalledTimes(2);
    });
});
