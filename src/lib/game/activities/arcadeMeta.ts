// src/lib/game/activities/arcadeMeta.ts
/**
 * Lightweight (~0.5 KB) Arcade cabinet constants & daily-period helper so UwUWorldApp
 * does not pull the 19.7 KB Arcade physics/ghost engine (`arcadeEngine.ts`) on Casino entry.
 */

export type ArcadeCabinetId = 'snake' | 'breaker' | 'coin';

export const ARCADE_TOKEN_COST = 100;
export const ARCADE_TARGET_PAYOUT = 200;
export const ARCADE_CHAMPION_BONUS = 150;

export function getDailySeedString(nowMs = Date.now()): string {
    return new Date(nowMs).toISOString().slice(0, 10);
}

export function getDailyPeriodKey(nowMs = Date.now()): string {
    return `daily:${getDailySeedString(nowMs)}`;
}
