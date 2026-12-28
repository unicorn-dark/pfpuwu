// src/lib/game/isometric/worldSimulation.ts
/**
 * Non-Reactive 60 FPS Simulation Container
 * Holds hot-loop spatial/camera/animation state OUTSIDE Svelte `$state` so walking
 * around produces ZERO Svelte DOM reconciliations per frame. Emits a discrete
 * `HudSnapshot` only when a visible HUD value actually transitions.
 */

import { gridToScreen, type IsoDirection } from './isoMath';
import type { Point } from './pathfinding';
import type { DanceMoveType } from './avatarSprite';
import {
    ZONE_SPAWNS,
    ZONE_META,
    WILD_FIREFLY_ANCHORS,
    findNearestStation,
    getNearestMuseumPedestal,
    type WorldZone
} from './stationRegistry';
import { getCurrentZone } from './worldMap';

export type ActiveStationId =
    | 'none'
    | 'dice'
    | 'roulette'
    | 'blackjack'
    | 'slots'
    | 'crash'
    | 'mines'
    | 'campfire'
    | 'picnic'
    | 'fishing'
    | 'fireflies';

export interface WorldParticle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    color: string;
    size: number;
    life: number;
    maxLife: number;
}

export interface WildFireflyEntity {
    id: number;
    anchorX: number;
    anchorY: number;
    x: number;
    y: number;
    phase: number;
    speed: number;
    color: string;
    respawnUntil: number;
}

export interface HudSnapshot {
    zone: WorldZone;
    activeStation: ActiveStationId;
    nearbyPrompt: string;
    currentZoneName: string;
    isDancing: boolean;
}

export class WorldSimulation {
    public zone: WorldZone = 'casino';
    public x: number = ZONE_SPAWNS.casino.x;
    public y: number = ZONE_SPAWNS.casino.y;
    public dir: IsoDirection = 'NW';
    public isWalking = false;
    public isDancing = false;
    public danceMove: DanceMoveType = 'disco';
    public isSpeaking = false;
    public walkAnimTick = 0;

    public cameraX = 0;
    public cameraY = 0;
    public cameraZoom = 1.0;

    public hoveredTile: { x: number; y: number } | null = null;
    public hoveredObjectId: string | null = null;
    public activeWaypoints: Point[] = [];
    public pendingInteractionTarget: string | null = null;
    public waypointStuckFrames = 0;
    public waypointStuckSec = 0;
    public waypointBestDist = Infinity;
    public waypointRepathed = false;
    public waypointGoal: Point | null = null;

    public particles: WorldParticle[] = [];
    public wildFireflies: WildFireflyEntity[] = WILD_FIREFLY_ANCHORS.map((f) => ({
        ...f,
        x: f.anchorX,
        y: f.anchorY,
        respawnUntil: 0
    }));

    public onHudChange: (snap: HudSnapshot) => void = () => {};

    private lastHud: HudSnapshot = {
        zone: 'casino',
        activeStation: 'none',
        nearbyPrompt: '',
        currentZoneName: getCurrentZone(ZONE_SPAWNS.casino.x, ZONE_SPAWNS.casino.y, 'casino')?.name || ZONE_META.casino.name,
        isDancing: false
    };

    public getLastHud(): HudSnapshot {
        return this.lastHud;
    }

    public setWaypoints(pts: Point[], pendingTarget: string | null = null) {
        this.activeWaypoints = pts;
        this.pendingInteractionTarget = pendingTarget;
        this.waypointStuckFrames = 0;
        this.waypointStuckSec = 0;
        this.waypointBestDist = Infinity;
        this.waypointRepathed = false;
        this.waypointGoal = pts.length > 0 ? { ...pts[pts.length - 1] } : null;
    }

    public clearWaypoints() {
        this.activeWaypoints = [];
        this.pendingInteractionTarget = null;
        this.waypointStuckFrames = 0;
        this.waypointStuckSec = 0;
        this.waypointBestDist = Infinity;
        this.waypointRepathed = false;
        this.waypointGoal = null;
    }

    public snapCamera(canvasW: number, canvasH: number, camOffsetY = 0) {
        const pt = gridToScreen(this.x, this.y, 0, 0, 0, canvasW, canvasH);
        this.cameraX = pt.x - canvasW / 2;
        this.cameraY = pt.y - canvasH / 2 + camOffsetY;
    }

    public stepCamera(canvasW: number, canvasH: number, factor = 0.14, camOffsetY = 0, deltaSec?: number) {
        const pt = gridToScreen(this.x, this.y, 0, 0, 0, canvasW, canvasH);
        const k = deltaSec !== undefined ? 1 - Math.exp(-Math.max(0.001, Math.min(0.1, deltaSec)) * 9) : factor;
        this.cameraX += (pt.x - canvasW / 2 - this.cameraX) * k;
        this.cameraY += (pt.y - canvasH / 2 + camOffsetY - this.cameraY) * k;
    }

    public setZoneAndSpawn(zone: WorldZone, x: number, y: number, canvasW: number, canvasH: number) {
        this.zone = zone;
        this.x = x;
        this.y = y;
        this.clearWaypoints();
        this.snapCamera(canvasW, canvasH);
    }

    public computeActiveStation(): ActiveStationId {
        if (this.zone === 'museum') return 'none';
        const nearest = findNearestStation(this.zone, this.x, this.y, true);
        if (!nearest) return 'none';
        return nearest.id as ActiveStationId;
    }

    public computeNearbyPrompt(
        museumSpots?: Record<number, { title: string } | undefined>
    ): string {
        if (this.zone === 'museum') {
            const nearPed = getNearestMuseumPedestal(this.x, this.y, 3.1);
            if (!nearPed) return '';
            const art = museumSpots?.[nearPed.spotNumber];
            return art
                ? `🏛️ Inspect "${art.title}" (#${nearPed.spotNumber})`
                : `✨ Exhibit on Spot #${nearPed.spotNumber}`;
        }
        const st = findNearestStation(this.zone, this.x, this.y, false);
        return st ? st.promptLabel : '';
    }

    public computeZoneName(): string {
        const trigger = getCurrentZone(this.x, this.y, this.zone);
        return trigger ? trigger.name : ZONE_META[this.zone].name;
    }

    /**
     * Emits a discrete HUD snapshot ONLY when at least one UI-visible field changes.
     */
    public emitHudIfChanged(
        museumSpots?: Record<number, { title: string } | undefined>
    ): boolean {
        const activeStation = this.computeActiveStation();
        const nearbyPrompt = this.computeNearbyPrompt(museumSpots);
        const currentZoneName = this.computeZoneName();
        const prev = this.lastHud;

        if (
            prev.zone === this.zone &&
            prev.activeStation === activeStation &&
            prev.nearbyPrompt === nearbyPrompt &&
            prev.currentZoneName === currentZoneName &&
            prev.isDancing === this.isDancing
        ) {
            return false;
        }

        const next: HudSnapshot = {
            zone: this.zone,
            activeStation,
            nearbyPrompt,
            currentZoneName,
            isDancing: this.isDancing
        };
        this.lastHud = next;
        this.onHudChange(next);
        return true;
    }
}
