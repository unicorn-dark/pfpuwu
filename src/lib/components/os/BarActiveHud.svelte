<!-- src/lib/components/os/BarActiveHud.svelte -->
<script lang="ts">
    import { BAR_SUBSTANCE_CATALOG } from "$lib/game/activities/barState";
    import type { BarFxSnapshot } from "$lib/game/activities/barTypes";

    let {
        snapshot,
        nowMs = Date.now(),
        onSoberUp,
        onToggleSoftFx
    }: {
        snapshot: BarFxSnapshot;
        nowMs?: number;
        onSoberUp: () => void;
        onToggleSoftFx: () => void;
    } = $props();

    const active = $derived(snapshot.slots.length > 0 || snapshot.blackoutActive);
    const wakeSec = $derived(Math.max(1, Math.ceil(snapshot.blackoutRemainingMs / 1000)));
</script>

{#if snapshot.blackoutActive}
    <!-- Centered unfiltered Blackout Escape Hatch (z: 38, bottom: 22%) -->
    <div class="bar-blackout-pill" role="status" aria-live="polite">
        <div class="bo-text">💤 Passed Out — Waking in {wakeSec}s</div>
        <button type="button" class="bo-wake-btn" onclick={onSoberUp}>
            ☀️ Wake Up / Sober
        </button>
    </div>
{:else if active}
    <!-- Unfiltered Active FX Pill (desktop: top 44px left 8px; mobile: top 70px left 6px; z: 32) -->
    <div class="bar-active-hud">
        <div class="hud-slots">
            {#each snapshot.slots as slot (slot.id)}
                {@const spec = BAR_SUBSTANCE_CATALOG[slot.id]}
                {@const rem = Math.max(0, (slot.expiresAtMs - nowMs) / 1000)}
                {@const pct = Math.max(0, Math.min(100, ((slot.expiresAtMs - nowMs) / Math.max(1, slot.durationMs)) * 100))}
                <div class="hud-chip" style="--accent:{spec.accent}">
                    <span class="chip-line">
                        {spec.icon} <strong>T{slot.tier}</strong> {rem.toFixed(0)}s
                    </span>
                    <span class="chip-bar"><span class="chip-fill" style="width:{pct.toFixed(0)}%"></span></span>
                </div>
            {/each}
            {#if snapshot.comboName}
                <span class="hud-combo">{snapshot.comboIcon} {snapshot.comboName}</span>
            {/if}
        </div>
        <div class="hud-actions">
            <button
                type="button"
                class="hud-mini-btn"
                title="Ice Water (Sober Up)"
                aria-label="Sober up"
                onclick={onSoberUp}
            >💧</button>
            <button
                type="button"
                class="hud-mini-btn"
                class:soft-active={snapshot.softFx}
                title="Toggle Soft FX"
                aria-label="Toggle Soft FX"
                onclick={onToggleSoftFx}
            >🛡️</button>
        </div>
    </div>
{/if}

<style>
    .bar-active-hud {
        position: absolute;
        top: 44px;
        left: 8px;
        z-index: 32;
        display: flex;
        align-items: center;
        gap: 6px;
        background: rgba(12, 8, 24, 0.88);
        border: 1.5px solid #ff2a85;
        border-radius: 7px;
        padding: 3px 6px;
        color: #f8fafc;
        font-family: "MS Sans Serif", Tahoma, sans-serif;
        font-size: 10px;
        pointer-events: auto;
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.5);
    }

    .hud-slots {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .hud-chip {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 52px;
    }

    .chip-line {
        white-space: nowrap;
        font-family: monospace;
    }

    .chip-bar {
        display: block;
        height: 3px;
        background: rgba(255, 255, 255, 0.16);
        border-radius: 2px;
        overflow: hidden;
    }

    .chip-fill {
        display: block;
        height: 100%;
        background: var(--accent);
    }

    .hud-combo {
        color: #f5d0fe;
        font-weight: bold;
        white-space: nowrap;
        padding: 0 3px;
    }

    .hud-actions {
        display: flex;
        gap: 3px;
    }

    .hud-mini-btn {
        width: 22px;
        height: 22px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #1e293b;
        border: 1px solid #64748b;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
        padding: 0;
    }

    .hud-mini-btn.soft-active {
        background: #14532d;
        border-color: #4ade80;
    }

    .bar-blackout-pill {
        position: absolute;
        left: 50%;
        bottom: 22%;
        transform: translateX(-50%);
        z-index: 38;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        background: rgba(15, 10, 30, 0.92);
        border: 2px solid #c084fc;
        border-radius: 12px;
        padding: 10px 18px;
        color: #f5f3ff;
        font-family: "MS Sans Serif", Tahoma, sans-serif;
        pointer-events: auto;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.8);
    }

    .bo-text {
        font-size: 12px;
        font-weight: bold;
    }

    .bo-wake-btn {
        background: #facc15;
        color: #18181b;
        border: 2px solid #fef08a;
        border-radius: 6px;
        padding: 6px 14px;
        font-size: 12px;
        font-weight: bold;
        cursor: pointer;
    }

    .bo-wake-btn:hover {
        background: #fde047;
    }

    @media (max-width: 768px) {
        .bar-active-hud {
            top: 70px;
            left: 6px;
        }
    }
</style>
