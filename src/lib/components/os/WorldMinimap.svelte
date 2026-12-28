<!-- src/lib/components/os/WorldMinimap.svelte -->
<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import {
        WORLD_TILES,
        FOREST_TILES,
        MUSEUM_TILES,
        TileType,
        type WorldZone
    } from "$lib/game/isometric/worldMap";
    import {
        ZONE_META,
        getZoneMapSize,
        getStationMapPins,
        ZONE_SPAWNS
    } from "$lib/game/isometric/stationRegistry";
    import type { WorldSimulation } from "$lib/game/isometric/worldSimulation";

    interface AtlasPlayer {
        id: string;
        username: string;
        avatarUrl: string;
        x: number;
        y: number;
        zone: WorldZone;
        layoutVersion?: number;
    }

    let {
        sim,
        currentZone,
        cameraZoom,
        containerWidth,
        containerHeight,
        zoneCounts,
        remotePlayers = [],
        getRemotePlayers,
        isDjLive = false,
        openDojoPvpCount = 0,
        museumExhibitCount = 0,
        isAtlasOpen = false,
        isSuspended = false,
        onToggleAtlas,
        onSetZoom,
        onStepZoom,
        onTeleport,
        onWalkTo,
        onJoinPlayer
    }: {
        sim: WorldSimulation;
        currentZone: WorldZone;
        cameraZoom: number;
        containerWidth: number;
        containerHeight: number;
        zoneCounts: { casino: number; forest: number; museum: number };
        remotePlayers?: AtlasPlayer[];
        getRemotePlayers?: () => AtlasPlayer[];
        isDjLive?: boolean;
        openDojoPvpCount?: number;
        museumExhibitCount?: number;
        isAtlasOpen?: boolean;
        isSuspended?: boolean;
        onToggleAtlas: (open: boolean) => void;
        onSetZoom: (z: number) => void;
        onStepZoom?: (dir: -1 | 1) => void;
        onTeleport: (x: number, y: number, label: string, zone: WorldZone) => void;
        onWalkTo: (x: number, y: number) => void;
        onJoinPlayer: (p: AtlasPlayer) => void;
    } = $props();

    let radarCanvas: HTMLCanvasElement | null = $state(null);
    let atlasCanvas: HTMLCanvasElement | null = $state(null);
    let atlasZone = $state<WorldZone>("casino");
    let userCollapsedOverride = $state<boolean | null>(null);
    let atlasIntervalId: number | null = null;
    let lastRadarSig = "";

    const RADAR_W = 136;
    const RADAR_H = 88;
    const ATLAS_W = 360;
    const ATLAS_H = 216;

    const isWideEnough = $derived(containerWidth >= 1060 && containerHeight >= 560);
    const isRadarExpanded = $derived(
        userCollapsedOverride !== null ? !userCollapsedOverride : isWideEnough
    );

    const staticRadarBases = new Map<string, HTMLCanvasElement>();

    function getLivePeers(): AtlasPlayer[] {
        return getRemotePlayers ? getRemotePlayers() : remotePlayers;
    }

    function getCanvasDpr(): number {
        return typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
    }

    $effect(() => {
        if (isAtlasOpen) {
            atlasZone = currentZone;
            requestAnimationFrame(() => drawAtlasMap());
        }
    });

    function getTilesForZone(zone: WorldZone): number[][] {
        return zone === "forest" ? FOREST_TILES : zone === "museum" ? MUSEUM_TILES : WORLD_TILES;
    }

    function getTileMinimapColor(t: number, zone: WorldZone): string {
        switch (t) {
            case TileType.WATER:
                return "#06a8e0";
            case TileType.CHECKER_LIGHT:
            case TileType.CHECKER_DARK:
                return "#00e5ff";
            case TileType.VIP_WALKWAY:
                return "#c2185b";
            case TileType.GOLD_BORDER:
                return "#6c5218";
            case TileType.CASINO_FELT:
                return "#6e1328";
            case TileType.CARPET_TEAL:
                return "#114d57";
            case TileType.CARPET_PURPLE:
                return "#371952";
            case TileType.STEEL_GRID:
                return "#3b4657";
            case TileType.WOOD_PARQUET:
                return "#9c6835";
            case TileType.MARBLE_WHITE:
                return "#d9d2c5";
            case TileType.GRASS_LUSH:
                return "#246e38";
            case TileType.GRASS_MEADOW:
                return "#328749";
            case TileType.FLOWER_PATCH:
                return "#469c5b";
            case TileType.STONE_PATH:
                return "#8a8275";
            case TileType.FOREST_PORTAL:
                return "#00ff88";
            case TileType.MUSEUM_PORTAL:
                return "#ffd700";
            case TileType.DICE_SEAT:
                return "#00ffff";
            case TileType.ROULETTE_MAT:
                return "#1a8a4e";
            case TileType.WALL_BRICK:
                return zone === "museum" ? "#6e627a" : "#1c1530";
            default:
                return "#11111f";
        }
    }

    function projectDiamond(gx: number, gy: number, size: number, w: number, h: number) {
        const halfW = w * 0.46;
        const halfH = h * 0.46;
        const nx = gx / size;
        const ny = gy / size;
        return {
            px: w / 2 + (nx - ny) * halfW,
            py: h * 0.06 + (nx + ny) * halfH
        };
    }

    function unprojectDiamond(px: number, py: number, size: number, w: number, h: number) {
        const halfW = w * 0.46;
        const halfH = h * 0.46;
        const rx = (px - w / 2) / halfW;
        const ry = (py - h * 0.06) / halfH;
        const nx = (rx + ry) / 2;
        const ny = (ry - rx) / 2;
        return {
            gx: nx * size,
            gy: ny * size
        };
    }

    function getStaticZoneBase(zone: WorldZone, w: number, h: number, dpr = 1): HTMLCanvasElement | null {
        if (typeof document === "undefined") return null;
        const size = getZoneMapSize(zone);
        const key = `${zone}:${size}:${w}x${h}:${dpr}`;
        const existing = staticRadarBases.get(key);
        if (existing) return existing;

        const c = document.createElement("canvas");
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        const ctx = c.getContext("2d");
        if (!ctx) return null;
        ctx.scale(dpr, dpr);

        const tiles = getTilesForZone(zone);

        ctx.clearRect(0, 0, w, h);
        // Subtle diamond backing frame
        const pTop = projectDiamond(0, 0, size, w, h);
        const pRight = projectDiamond(size, 0, size, w, h);
        const pBot = projectDiamond(size, size, size, w, h);
        const pLeft = projectDiamond(0, size, size, w, h);
        ctx.fillStyle = "rgba(8, 10, 24, 0.9)";
        ctx.beginPath();
        ctx.moveTo(pTop.px, pTop.py);
        ctx.lineTo(pRight.px, pRight.py);
        ctx.lineTo(pBot.px, pBot.py);
        ctx.lineTo(pLeft.px, pLeft.py);
        ctx.closePath();
        ctx.fill();

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const t = tiles[y]?.[x] ?? 0;
                if (!t) continue;
                const c0 = projectDiamond(x, y, size, w, h);
                const c1 = projectDiamond(x + 1, y, size, w, h);
                const c2 = projectDiamond(x + 1, y + 1, size, w, h);
                const c3 = projectDiamond(x, y + 1, size, w, h);
                ctx.fillStyle = getTileMinimapColor(t, zone);
                ctx.beginPath();
                ctx.moveTo(c0.px, c0.py);
                ctx.lineTo(c1.px, c1.py);
                ctx.lineTo(c2.px, c2.py);
                ctx.lineTo(c3.px, c3.py);
                ctx.closePath();
                ctx.fill();
            }
        }

        ctx.strokeStyle = ZONE_META[zone].accent;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(pTop.px, pTop.py);
        ctx.lineTo(pRight.px, pRight.py);
        ctx.lineTo(pBot.px, pBot.py);
        ctx.lineTo(pLeft.px, pLeft.py);
        ctx.closePath();
        ctx.stroke();

        staticRadarBases.set(key, c);
        return c;
    }

    function drawRadarOverlay(force = false) {
        if (!radarCanvas || !isRadarExpanded || isSuspended) return;
        const size = getZoneMapSize(currentZone);
        const peers = getLivePeers();
        let sig = `${currentZone}|${Math.round(sim.x * 4)},${Math.round(sim.y * 4)}`;
        for (const peer of peers) {
            if (peer.zone !== currentZone) continue;
            sig += `|${Math.round(peer.x * 2)},${Math.round(peer.y * 2)}`;
        }
        if (!force && sig === lastRadarSig) return;
        lastRadarSig = sig;

        // Radar is a tiny 136x88 HUD canvas: DPR=1 saves 4x fill & VRAM with crisp pixels.
        const dpr = 1;
        if (radarCanvas.width !== RADAR_W || radarCanvas.height !== RADAR_H) {
            radarCanvas.width = RADAR_W;
            radarCanvas.height = RADAR_H;
        }
        const ctx = radarCanvas.getContext("2d");
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const base = getStaticZoneBase(currentZone, RADAR_W, RADAR_H, dpr);
        ctx.clearRect(0, 0, RADAR_W, RADAR_H);
        if (base) ctx.drawImage(base, 0, 0, RADAR_W, RADAR_H);

        // POI dots
        const pins = getStationMapPins(currentZone);
        for (const pin of pins) {
            const p = projectDiamond(pin.x, pin.y, size, RADAR_W, RADAR_H);
            ctx.fillStyle = pin.color;
            ctx.beginPath();
            ctx.arc(p.px, p.py, 2.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // Same-zone live remote peers (clamped inside diamond)
        for (const peer of peers) {
            if (peer.zone !== currentZone) continue;
            const px = Math.max(0, Math.min(size, peer.x));
            const py = Math.max(0, Math.min(size, peer.y));
            const p = projectDiamond(px, py, size, RADAR_W, RADAR_H);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(p.px - 1.5, p.py - 1.5, 3, 3);
        }

        // Static cyan local-player reticle (zero idle pulse repaint)
        const me = projectDiamond(sim.x, sim.y, size, RADAR_W, RADAR_H);
        ctx.strokeStyle = "rgba(0, 255, 255, 0.85)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(me.px, me.py, 4.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = "#00ffff";
        ctx.beginPath();
        ctx.arc(me.px, me.py, 2.4, 0, Math.PI * 2);
        ctx.fill();
    }

    export function drawRadar(force = false) {
        drawRadarOverlay(force);
    }

    function drawAtlasMap() {
        if (!atlasCanvas || !isAtlasOpen) return;
        const dpr = getCanvasDpr();
        const bw = Math.round(ATLAS_W * dpr);
        const bh = Math.round(ATLAS_H * dpr);
        if (atlasCanvas.width !== bw || atlasCanvas.height !== bh) {
            atlasCanvas.width = bw;
            atlasCanvas.height = bh;
        }
        const ctx = atlasCanvas.getContext("2d");
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const base = getStaticZoneBase(atlasZone, ATLAS_W, ATLAS_H, dpr);
        ctx.clearRect(0, 0, ATLAS_W, ATLAS_H);
        if (base) ctx.drawImage(base, 0, 0, ATLAS_W, ATLAS_H);

        const size = getZoneMapSize(atlasZone);
        const pins = getStationMapPins(atlasZone);

        for (const pin of pins) {
            const p = projectDiamond(pin.x, pin.y, size, ATLAS_W, ATLAS_H);
            ctx.fillStyle = "rgba(8, 10, 24, 0.85)";
            ctx.beginPath();
            ctx.arc(p.px, p.py, 6.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = pin.color;
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.font = "9px sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(pin.icon, p.px, p.py + 0.5);
        }

        // Players in viewed atlas zone
        const peers = getLivePeers();
        for (const peer of peers) {
            if (peer.zone !== atlasZone) continue;
            const p = projectDiamond(Math.max(0, Math.min(size, peer.x)), Math.max(0, Math.min(size, peer.y)), size, ATLAS_W, ATLAS_H);
            ctx.fillStyle = "#00ff88";
            ctx.beginPath();
            ctx.arc(p.px, p.py, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        if (atlasZone === currentZone) {
            const me = projectDiamond(sim.x, sim.y, size, ATLAS_W, ATLAS_H);
            ctx.fillStyle = "#00ffff";
            ctx.beginPath();
            ctx.arc(me.px, me.py, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
    }

    function handleAtlasCanvasClick(e: MouseEvent) {
        if (!atlasCanvas) return;
        const rect = atlasCanvas.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * ATLAS_W;
        const py = ((e.clientY - rect.top) / rect.height) * ATLAS_H;
        const size = getZoneMapSize(atlasZone);

        // Pin-first nearest picking in CSS px BEFORE floor bounds check (so North-wall pins never drop top clicks!)
        const pins = getStationMapPins(atlasZone);
        let bestPin = null;
        let bestPinDist = 11;
        for (const pin of pins) {
            const pp = projectDiamond(pin.x, pin.y, size, ATLAS_W, ATLAS_H);
            const d = Math.hypot(px - pp.px, py - pp.py);
            if (d <= bestPinDist) {
                bestPinDist = d;
                bestPin = pin;
            }
        }
        if (bestPin) {
            onToggleAtlas(false);
            onTeleport(bestPin.teleportX, bestPin.teleportY, bestPin.label, bestPin.zone);
            return;
        }

        const { gx, gy } = unprojectDiamond(px, py, size, ATLAS_W, ATLAS_H);
        if (gx < 1 || gy < 1 || gx >= size - 1 || gy >= size - 1) return;

        onToggleAtlas(false);
        if (atlasZone === currentZone) {
            onWalkTo(gx, gy);
        } else {
            onTeleport(gx, gy, ZONE_META[atlasZone].name, atlasZone);
        }
    }

    $effect(() => {
        void currentZone;
        void isRadarExpanded;
        void isSuspended;
        if (radarCanvas && isRadarExpanded && !isSuspended) {
            drawRadarOverlay(true);
        }
    });

    $effect(() => {
        if (!isAtlasOpen) return;
        drawAtlasMap();
        atlasIntervalId = window.setInterval(() => {
            if (typeof document !== "undefined" && document.hidden) return;
            drawAtlasMap();
        }, 125);
        return () => {
            if (atlasIntervalId !== null) {
                clearInterval(atlasIntervalId);
                atlasIntervalId = null;
            }
        };
    });

    onMount(() => {
        drawRadarOverlay(true);
    });

    onDestroy(() => {
        if (atlasIntervalId !== null) clearInterval(atlasIntervalId);
        // Zero all cached DPR radar/atlas backing canvases (~4.11 MiB @ DPR 2) on unmount for Safari VRAM safety
        for (const c of staticRadarBases.values()) {
            c.width = 0;
            c.height = 0;
        }
        staticRadarBases.clear();
    });
</script>

<!-- HUD-3: Compact 28px Top-Center Zone-Population Strip -->
<div class="hud-zone-strip" role="navigation" aria-label="World Zones">
    {#each ["casino", "forest", "museum"] as const as z (z)}
        {@const meta = ZONE_META[z]}
        {@const count = zoneCounts[z]}
        <button
            type="button"
            class="zone-chip"
            class:active={currentZone === z}
            onclick={(e) => {
                e.stopPropagation();
                if (currentZone !== z) {
                    const sp = ZONE_SPAWNS[z];
                    onTeleport(sp.x, sp.y, meta.name, z);
                } else {
                    onToggleAtlas(true);
                }
            }}
            title="Jump to {meta.name} ({count} online)"
        >
            <span class="zc-ico">{meta.icon}</span>
            <span class="zc-name">{meta.shortName}</span>
            <span class="zc-count">{count}</span>
            {#if z === "casino" && isDjLive}
                <span class="zc-pip" title="DJ Live">🪩</span>
            {:else if z === "forest" && openDojoPvpCount > 0}
                <span class="zc-pip" title="Open Dojo Duel">⚔️</span>
            {:else if z === "museum" && museumExhibitCount > 0}
                <span class="zc-pip" title="{museumExhibitCount} Exhibits">✨</span>
            {/if}
        </button>
    {/each}
</div>

<!-- Top-Right Collapsible Isometric Diamond Radar (clears top Hub/Audio bar) -->
<div class="hud-radar-dock" role="region" aria-label="Minimap Radar">
    {#if isRadarExpanded}
        <div class="radar-card">
            <canvas
                bind:this={radarCanvas}
                width={RADAR_W}
                height={RADAR_H}
                class="radar-canvas"
                onclick={() => onToggleAtlas(true)}
                title="Click to open 3-Zone Visual Atlas (M)"
            ></canvas>
            <div class="radar-footer">
                <button type="button" class="rf-btn" onclick={() => (onStepZoom ? onStepZoom(-1) : onSetZoom(cameraZoom - 0.25))} title="Zoom Out">−</button>
                <button type="button" class="rf-zoom" onclick={() => onSetZoom(1.0)} title="Reset Zoom">{Math.round(cameraZoom * 100)}%</button>
                <button type="button" class="rf-btn" onclick={() => (onStepZoom ? onStepZoom(1) : onSetZoom(cameraZoom + 0.25))} title="Zoom In">+</button>
                <button type="button" class="rf-btn" onclick={() => onToggleAtlas(true)} title="Open Atlas (M)">⤢</button>
                <button type="button" class="rf-btn" onclick={() => (userCollapsedOverride = true)} title="Collapse Radar">–</button>
            </div>
        </div>
    {:else}
        <button
            type="button"
            class="radar-pill-btn"
            onclick={() => (userCollapsedOverride = false)}
            title="Show Minimap Radar"
        >
            🗺️ Radar
        </button>
    {/if}
</div>

<!-- HUD-2: Pop-Out Visual 3-Zone Atlas Modal -->
{#if isAtlasOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="atlas-overlay" onclick={() => onToggleAtlas(false)}>
        <div class="atlas-window win98-window" onclick={(e) => e.stopPropagation()}>
            <div class="win98-title-bar">
                <span class="win98-title">🗺️ UwU World Atlas — Click floor to walk or pin to warp</span>
                <button type="button" class="win98-close" onclick={() => onToggleAtlas(false)}>X</button>
            </div>
            <div class="atlas-tabs">
                {#each ["casino", "forest", "museum"] as const as z (z)}
                    <button
                        type="button"
                        class="win98-btn atlas-tab"
                        class:active={atlasZone === z}
                        onclick={() => {
                            atlasZone = z;
                            requestAnimationFrame(() => drawAtlasMap());
                        }}
                    >
                        {ZONE_META[z].icon} {ZONE_META[z].shortName} ({zoneCounts[z]})
                    </button>
                {/each}
            </div>
            <div class="atlas-body">
                <div class="atlas-map-col">
                    <canvas
                        bind:this={atlasCanvas}
                        width={ATLAS_W}
                        height={ATLAS_H}
                        class="atlas-canvas"
                        onclick={handleAtlasCanvasClick}
                    ></canvas>
                    <div class="atlas-hint">
                        Click any floor tile to walk • Click any pin to warp • Press <strong>M</strong> to toggle
                    </div>
                </div>
                <div class="atlas-side-col">
                    <div class="atlas-sec-title">📍 Locations</div>
                    <div class="atlas-pin-list">
                        {#each getStationMapPins(atlasZone) as pin (pin.id)}
                            <button
                                type="button"
                                class="atlas-pin-btn"
                                onclick={() => {
                                    onToggleAtlas(false);
                                    onTeleport(pin.teleportX, pin.teleportY, pin.label, pin.zone);
                                }}
                            >
                                <span>{pin.icon}</span>
                                <span>{pin.label}</span>
                            </button>
                        {/each}
                    </div>

                    <div class="atlas-sec-title" style="margin-top: 8px;">👥 Players Online ({remotePlayers.length})</div>
                    <div class="atlas-player-list">
                        {#if remotePlayers.length === 0}
                            <div class="atlas-empty">Solo preview — invite friends!</div>
                        {:else}
                            {#each remotePlayers as p (p.id)}
                                <div class="atlas-player-row">
                                    <span class="ap-name">{ZONE_META[p.zone]?.icon || "🎲"} @{p.username}</span>
                                    <button
                                        type="button"
                                        class="win98-btn ap-join"
                                        onclick={() => {
                                            onToggleAtlas(false);
                                            onJoinPlayer(p);
                                        }}
                                    >
                                        Join
                                    </button>
                                </div>
                            {/each}
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    </div>
{/if}

<style>
    .hud-zone-strip {
        position: absolute;
        top: 8px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 29;
        height: 28px;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 4px;
        background: rgba(8, 12, 42, 0.86);
        border: 1px solid rgba(0, 229, 255, 0.42);
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.5);
        pointer-events: auto;
        white-space: nowrap;
    }

    .zone-chip {
        height: 22px;
        padding: 0 7px;
        border: 1px solid transparent;
        background: transparent;
        color: #cbd5e1;
        font-size: 10.5px;
        font-weight: bold;
        font-family: inherit;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        cursor: pointer;
    }

    .zone-chip:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
    }

    .zone-chip.active {
        background: rgba(0, 229, 255, 0.18);
        border-color: rgba(0, 229, 255, 0.72);
        color: #ffffff;
    }

    .zc-count {
        font-size: 9.5px;
        color: #69f0ae;
        background: rgba(0, 0, 0, 0.45);
        padding: 0 4px;
        border-radius: 2px;
    }

    .zc-pip {
        font-size: 10px;
        animation: pipPulse 1.4s ease-in-out infinite;
    }

    @keyframes pipPulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.55; transform: scale(1.15); }
    }

    .hud-radar-dock {
        position: absolute;
        top: 44px;
        right: 8px;
        z-index: 24;
        pointer-events: auto;
    }

    .radar-card {
        width: 142px;
        padding: 3px;
        background: rgba(8, 12, 36, 0.88);
        border: 1px solid rgba(0, 229, 255, 0.55);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .radar-canvas {
        width: 136px;
        height: 88px;
        display: block;
        cursor: pointer;
    }

    .radar-footer {
        height: 18px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 2px;
    }

    .rf-btn,
    .rf-zoom {
        height: 18px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background: rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        font-size: 10px;
        font-weight: bold;
        font-family: monospace;
        cursor: pointer;
        padding: 0 4px;
        line-height: 1;
    }

    .rf-zoom {
        flex: 1;
        font-size: 9px;
        color: #00e5ff;
    }

    .rf-btn:hover,
    .rf-zoom:hover {
        background: rgba(0, 229, 255, 0.25);
        color: #ffffff;
    }

    .radar-pill-btn {
        background: rgba(8, 12, 36, 0.88);
        color: #00e5ff;
        border: 1px solid rgba(0, 229, 255, 0.6);
        padding: 3px 8px;
        font-size: 10px;
        font-weight: bold;
        font-family: inherit;
        cursor: pointer;
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.5);
    }

    /* HUD-2 Visual Atlas Modal */
    .atlas-overlay {
        position: absolute;
        inset: 0;
        z-index: 70;
        background: rgba(4, 6, 18, 0.72);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 12px;
    }

    .atlas-window {
        width: min(590px, 100%);
        max-height: 100%;
        display: flex;
        flex-direction: column;
        background: #c0c0c0;
        border: 2px solid;
        border-color: #ffffff #000000 #000000 #ffffff;
        box-shadow: 4px 4px 0 rgba(0, 0, 0, 0.65);
    }

    .win98-title-bar {
        background: linear-gradient(90deg, #000080, #1084d0);
        color: #ffffff;
        padding: 3px 5px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: bold;
    }

    .win98-close {
        background: #c0c0c0;
        border: 1px solid;
        border-color: #ffffff #000000 #000000 #ffffff;
        color: #000000;
        font-size: 10px;
        font-weight: bold;
        padding: 0 5px;
        cursor: pointer;
    }

    .atlas-tabs {
        display: flex;
        gap: 4px;
        padding: 6px 6px 0;
    }

    .atlas-tab {
        flex: 1;
        font-size: 11px;
        font-weight: bold;
        padding: 4px 6px;
        background: #d4d0c8;
        color: #000000;
        border: 2px solid;
        border-color: #ffffff #808080 #808080 #ffffff;
        cursor: pointer;
    }

    .atlas-tab.active {
        background: #000080;
        color: #ffff80;
    }

    .atlas-body {
        padding: 8px;
        display: flex;
        gap: 8px;
        min-height: 0;
        overflow: auto;
    }

    .atlas-map-col {
        flex: 1 1 360px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
    }

    .atlas-canvas {
        width: 100%;
        max-width: 360px;
        height: auto;
        background: #090b1a;
        border: 2px inset #808080;
        cursor: crosshair;
        image-rendering: pixelated;
    }

    .atlas-hint {
        font-size: 10px;
        color: #222222;
        text-align: center;
    }

    .atlas-side-col {
        flex: 0 0 185px;
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .atlas-sec-title {
        font-size: 10.5px;
        font-weight: bold;
        color: #000080;
        border-bottom: 1px solid #808080;
        padding-bottom: 2px;
        margin-bottom: 4px;
    }

    .atlas-pin-list,
    .atlas-player-list {
        display: flex;
        flex-direction: column;
        gap: 3px;
        max-height: 120px;
        overflow-y: auto;
    }

    .atlas-pin-btn {
        display: flex;
        align-items: center;
        gap: 5px;
        text-align: left;
        font-size: 10.5px;
        font-weight: bold;
        font-family: inherit;
        background: #dfdfdf;
        color: #111111;
        border: 1px solid #808080;
        padding: 3px 6px;
        cursor: pointer;
    }

    .atlas-pin-btn:hover {
        background: #000080;
        color: #ffffff;
    }

    .atlas-player-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        font-size: 10px;
        background: #efefef;
        border: 1px solid #a0a0a0;
        padding: 2px 5px;
    }

    .ap-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: #111111;
        font-weight: bold;
    }

    .ap-join {
        font-size: 9.5px;
        padding: 1px 5px;
        cursor: pointer;
    }

    .atlas-empty {
        font-size: 10px;
        color: #555555;
        font-style: italic;
        padding: 4px;
    }

    @container mmo (max-width: 1060px) {
        .zc-name {
            display: none;
        }
    }

    @container mmo (max-width: 780px) {
        .hud-zone-strip {
            top: 40px;
            height: 24px;
        }
        .hud-radar-dock {
            top: 40px;
        }
        .atlas-body {
            flex-direction: column;
        }
        .atlas-side-col {
            flex: none;
            width: 100%;
        }
    }
</style>
