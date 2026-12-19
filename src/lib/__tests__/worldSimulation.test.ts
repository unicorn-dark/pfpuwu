import { describe, expect, it, vi } from 'vitest';
import { WorldSimulation } from '$lib/game/isometric/worldSimulation';
import { CASINO_STATIONS, ZONE_SPAWNS } from '$lib/game/isometric/stationRegistry';

describe('WorldSimulation discrete HUD emission', () => {
    it('emits onHudChange only when zone, station, prompt, zone name, or dancing changes', () => {
        const sim = new WorldSimulation();
        const onHudChange = vi.fn();
        sim.onHudChange = onHudChange;

        // Initial spawn inside Casino matches initial lastHud -> 0 emissions
        expect(sim.emitHudIfChanged()).toBe(false);
        expect(onHudChange).toHaveBeenCalledTimes(0);

        // Walk slightly within the same Casino sub-district away from stations -> 0 emissions
        sim.x = ZONE_SPAWNS.casino.x + 0.2;
        sim.y = ZONE_SPAWNS.casino.y + 0.3;
        expect(sim.emitHudIfChanged()).toBe(false);
        sim.x = ZONE_SPAWNS.casino.x + 0.4;
        sim.y = ZONE_SPAWNS.casino.y + 0.1;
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
