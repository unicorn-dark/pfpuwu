<!-- src/lib/components/os/ClubStreamMonitor.svelte -->
<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { ClubStreamState } from "$lib/game/activities/clubStreamTypes";
    import { getProviderBadge } from "$lib/game/activities/clubStreamUrl";
    import { ClubStreamPlayer } from "$lib/game/audio/clubStreamPlayer";

    let {
        streamState,
        djUser = "Club Neon",
        isGuest = false,
        onTogglePlayPause,
        onSkip,
        onOpenDeck,
        onRegisterPosProvider,
        onTrackEnded,
        onErrorSkip
    }: {
        streamState: ClubStreamState;
        djUser?: string;
        isGuest?: boolean;
        onTogglePlayPause: () => void;
        onSkip: () => void;
        onOpenDeck: () => void;
        onRegisterPosProvider: (fn: (() => number) | null) => void;
        onTrackEnded: () => void;
        onErrorSkip: (msg: string) => void;
    } = $props();

    let hostEl = $state<HTMLDivElement | null>(null);
    let collapsed = $state(false);
    let autoplayBlocked = $state(false);
    let localVol = $state(0.85);
    let posSec = $state(0);
    let durSec = $state(0);
    let player: ClubStreamPlayer | null = null;

    const active = $derived(streamState.active);
    const badge = $derived(active ? getProviderBadge(active.provider) : null);

    function fmtTime(sec: number): string {
        if (!Number.isFinite(sec) || sec <= 0) return "0:00";
        const s = Math.floor(sec);
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${String(r).padStart(2, "0")}`;
    }

    function handleSyncTap() {
        const target =
            streamState.isPlaying && streamState.updatedAtMs > 0
                ? Math.max(0, streamState.posSec + (Date.now() - streamState.updatedAtMs) / 1000)
                : Math.max(0, streamState.posSec);
        player?.userUnlockAndSync(target);
    }

    $effect(() => {
        if (!player || !hostEl) return;
        const snapshot: ClubStreamState = {
            ...streamState,
            active: streamState.active ? { ...streamState.active } : null,
            queue: streamState.queue.map((t) => ({ ...t }))
        };
        void player.syncTo(snapshot, Date.now());
    });

    $effect(() => {
        player?.setLocalVolume(localVol);
    });

    onMount(() => {
        player = new ClubStreamPlayer({
            onTrackEnded: () => onTrackEnded(),
            onAutoplayBlocked: (blocked) => (autoplayBlocked = blocked),
            onError: (msg) => onErrorSkip(msg),
            onProgress: (p, d) => {
                posSec = p;
                durSec = d;
            }
        });
        if (hostEl) player.mount(hostEl);
        player.setLocalVolume(localVol);
        onRegisterPosProvider(() => player?.getCurrentPositionSec() ?? 0);
        void player.syncTo(streamState, Date.now());
    });

    onDestroy(() => {
        onRegisterPosProvider(null);
        player?.dispose();
        player = null;
    });
</script>

{#if active}
    <div class="stream-monitor" class:is-collapsed={collapsed}>
        <div class="sm-head">
            <span class="sm-badge" style="background:{badge?.color || '#ff2a85'}">
                {badge?.icon} {badge?.label}
            </span>
            <div class="sm-meta">
                <strong class="sm-title" title={active.title}>{active.title}</strong>
                <span class="sm-sub">@{djUser} • {fmtTime(posSec)}{durSec > 0 ? ` / ${fmtTime(durSec)}` : ""}</span>
            </div>
            <button
                type="button"
                class="sm-icon-btn"
                onclick={() => (collapsed = !collapsed)}
                title={collapsed ? "Show player" : "Minimize monitor"}
            >
                {collapsed ? "▴" : "▾"}
            </button>
        </div>

        <!-- NEVER use display:none on iframe host (YouTube/Safari halt audio!) -->
        <div class="sm-stage-wrap" class:sm-slim={collapsed}>
            <div class="sm-player-host" bind:this={hostEl}></div>
            {#if autoplayBlocked && !collapsed}
                <button type="button" class="sm-unlock-overlay" onclick={handleSyncTap}>
                    🔊 Tap to Sync Club Audio
                </button>
            {/if}
        </div>

        {#if active.provider === "spotify" && !collapsed}
            <div class="sm-spotify-note">
                Spotify: Log in to Spotify in your browser for full tracks (30s preview otherwise).
            </div>
        {/if}

        <div class="sm-controls">
            {#if autoplayBlocked && collapsed}
                <button
                    type="button"
                    class="sm-btn"
                    style="color:#fde047;border-color:#fde047;"
                    onclick={handleSyncTap}
                    title="Tap to Sync Club Audio"
                >
                    🔊 Sync
                </button>
            {/if}
            <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                class="sm-vol"
                bind:value={localVol}
                aria-label="Stream volume"
                title="Local volume"
            />
            {#if !isGuest}
                <button type="button" class="sm-btn" onclick={onTogglePlayPause} title="Play / Pause">
                    {streamState.isPlaying ? "⏸️" : "▶️"}
                </button>
                <button type="button" class="sm-btn" onclick={onSkip} title="Next track / Stop">
                    ⏭️
                </button>
            {/if}
            <button type="button" class="sm-btn" onclick={onOpenDeck} title="Open DJ Deck">
                🪩
            </button>
        </div>
    </div>
{/if}

<style>
    .stream-monitor {
        position: absolute;
        right: 10px;
        bottom: 58px;
        width: 260px;
        max-width: calc(100% - 20px);
        z-index: 33;
        background: rgba(10, 7, 22, 0.94);
        border: 2px solid #00f0ff;
        border-radius: 6px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.72), 0 0 12px rgba(0, 240, 255, 0.25);
        color: #f8fafc;
        font-family: "MS Sans Serif", Tahoma, sans-serif;
        overflow: hidden;
        pointer-events: auto;
    }

    .sm-head {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 6px;
        background: linear-gradient(90deg, #1b0b36 0%, #0a2a42 100%);
        border-bottom: 1px solid rgba(0, 240, 255, 0.35);
    }

    .sm-badge {
        font-size: 9px;
        font-weight: 900;
        color: #ffffff;
        padding: 2px 5px;
        border-radius: 3px;
        flex-shrink: 0;
    }

    .sm-meta {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }

    .sm-title {
        font-size: 10.5px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .sm-sub {
        font-size: 9px;
        color: #93c5fd;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .sm-icon-btn {
        background: #1e293b;
        color: #ffffff;
        border: 1px solid #64748b;
        border-radius: 3px;
        width: 22px;
        height: 20px;
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        flex-shrink: 0;
    }

    .sm-stage-wrap {
        position: relative;
        width: 100%;
        height: 146px;
        background: #000000;
        overflow: hidden;
    }

    /* Collapse visually to a tiny strip without display:none so audio keeps running */
    .sm-stage-wrap.sm-slim {
        height: 2px;
        opacity: 0.05;
        pointer-events: none;
    }

    .sm-player-host {
        width: 100%;
        height: 146px;
    }

    .sm-unlock-overlay {
        position: absolute;
        inset: 0;
        background: rgba(8, 6, 20, 0.86);
        color: #fde047;
        border: 2px dashed #fde047;
        font-weight: bold;
        font-size: 12px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
    }

    .sm-spotify-note {
        background: rgba(29, 185, 84, 0.16);
        color: #bbf7d0;
        font-size: 9px;
        padding: 3px 6px;
        border-top: 1px solid rgba(29, 185, 84, 0.4);
    }

    .sm-controls {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px 6px;
        background: #0f0a1f;
    }

    .sm-vol {
        flex: 1;
        min-width: 60px;
        accent-color: #00f0ff;
        cursor: pointer;
    }

    .sm-btn {
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid #64748b;
        border-radius: 3px;
        padding: 2px 6px;
        font-size: 11px;
        cursor: pointer;
    }

    .sm-btn:hover {
        background: #334155;
        border-color: #00f0ff;
    }

    @media (max-width: 768px) {
        .stream-monitor {
            right: 6px;
            bottom: 52px;
            width: 224px;
        }
        .sm-stage-wrap,
        .sm-player-host {
            height: 126px;
        }
    }
</style>
