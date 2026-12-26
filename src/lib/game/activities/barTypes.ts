// src/lib/game/activities/barTypes.ts
/**
 * Types-only module for the Interactive Neon Bar & Whole-World Altered-State FX system.
 * Compiles to 0 B runtime JS in entry chunks.
 */

import type { IsoDirection } from '../isometric/isoMath';
import type { WorldZone } from '../isometric/stationRegistry';

export type BarSubstanceId =
    | 'alcohol'
    | 'cocaine'
    | 'lsd'
    | 'lean'
    | 'nitrous'
    | 'absinthe';

export type BarWireCode = 'a' | 'c' | 'l' | 'p' | 'n' | 'g';

export type BarMenuActionId = BarSubstanceId | 'water';

export interface BarSubstanceSpec {
    id: BarSubstanceId;
    code: BarWireCode;
    name: string;
    icon: string;
    tagline: string;
    accent: string;
    durationMs: number;
    tierLabels: readonly [string, string, string];
    riskNote?: string;
}

export interface PeerBarFx {
    s: BarWireCode[];
    t: 1 | 2 | 3;
    boRemMs?: number;
    boEndsAtMs?: number;
}

export type BarZoneFxEvent =
    | {
          kind: 'puke';
          userId: string;
          username: string;
          zone: WorldZone;
          x: number;
          y: number;
          ts: number;
      }
    | {
          kind: 'cheers';
          userId: string;
          username: string;
          zone: WorldZone;
          x: number;
          y: number;
          ts: number;
      };

export interface BarPuddle {
    id: string;
    zone: WorldZone;
    x: number;
    y: number;
    bornAtMs: number;
    expiresAtMs: number;
    seed: number;
}

export interface BarActiveSlot {
    id: BarSubstanceId;
    code: BarWireCode;
    tier: 1 | 2 | 3;
    startedAtMs: number;
    expiresAtMs: number;
    durationMs: number;
    intensity: number;
}

export type BarWildcardEvent =
    | {
          kind: 'blackout_start';
          endsAtMs: number;
          newAlcoholTier: 0 | 1 | 2 | 3;
      }
    | {
          kind: 'blackout_wake';
      }
    | {
          kind: 'puke';
          puddle: BarPuddle;
          newAlcoholTier: 0 | 1 | 2 | 3;
      }
    | {
          kind: 'hiccup';
      }
    | {
          kind: 'combo';
          comboId: string;
          comboName: string;
          comboIcon: string;
      };

export interface BarFxSnapshot {
    slots: BarActiveSlot[];
    weights: Record<BarSubstanceId, number>;
    overallIntensity: number;
    comboId: string | null;
    comboName: string | null;
    comboIcon: string | null;
    alcoholTier: 0 | 1 | 2 | 3;
    blackoutActive: boolean;
    blackoutElapsedMs: number;
    blackoutRemainingMs: number;
    blackoutEndsAtMs: number;
    pukeActive: boolean;
    pukeProgress: number;
    waterFadeProgress: number;
    softFx: boolean;
    camSwayX: number;
    camSwayY: number;
    staggerTiltRad: number;
    jitterX: number;
    jitterY: number;
    hopOffsetPx: number;
    leanTiltRad: number;
    velUvX: number;
    velUvY: number;
    wireFx: PeerBarFx | null;
}

export interface BarMoveStepInput {
    nowMs: number;
    deltaSec: number;
    baseSpeed: number;
    zone: WorldZone;
    x: number;
    y: number;
    rawDirX: number;
    rawDirY: number;
    inputMode: 'wasd' | 'joystick' | 'waypoint' | 'idle';
    joystickMag?: number;
    waypointDist?: number;
    baseArriveRadius?: number;
}

export interface BarMoveStepResult {
    dx: number;
    dy: number;
    speedMult: number;
    intendedDir: IsoDirection | null;
    arriveRadius: number;
    stuckThresholdSec: number;
    staggerTiltRad: number;
    camSwayX: number;
    camSwayY: number;
    velUvX: number;
    velUvY: number;
    isHovering: boolean;
    hopOffsetPx: number;
    jitterX: number;
    jitterY: number;
    leanTiltRad: number;
}

export interface BarTickContext {
    zone: WorldZone;
    x: number;
    y: number;
    isSuppressed?: boolean;
}
