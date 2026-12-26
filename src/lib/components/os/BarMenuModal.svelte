<!-- src/lib/components/os/BarMenuModal.svelte -->
<script lang="ts">
    import { onDestroy } from "svelte";
    import {
        BAR_SUBSTANCE_CATALOG,
        BAR_SUBSTANCE_ORDER
    } from "$lib/game/activities/barState";
    import type {
        BarFxSnapshot,
        BarMenuActionId,
        BarSubstanceId
    } from "$lib/game/activities/barTypes";

    let {
        snapshot,
        cheersCooldownSec = 0,
        onConsume,
        onToggleSoftFx,
        onCheers,
        onClose
    }: {
        snapshot: BarFxSnapshot;
        cheersCooldownSec?: number;
        onConsume: (id: BarMenuActionId) => void;
        onToggleSoftFx: () => void;
        onCheers: () => void;
        onClose: () => void;
    } = $props();

    let consumingId = $state<BarSubstanceId | null>(null);
    let ritualTimer: ReturnType<typeof setTimeout> | null = null;
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;

    function cancelAutoDismiss() {
        if (dismissTimer !== null) {
            clearTimeout(dismissTimer);
            dismissTimer = null;
        }
    }

    function scheduleAutoDismiss() {
        cancelAutoDismiss();
        dismissTimer = setTimeout(() => {
            dismissTimer = null;
            onClose();
        }, 1400);
    }

    function handlePick(id: BarSubstanceId) {
        cancelAutoDismiss();
        consumingId = id;
        if (ritualTimer !== null) clearTimeout(ritualTimer);
        ritualTimer = setTimeout(() => {
            consumingId = null;
            ritualTimer = null;
        }, 350);
        onConsume(id);
        scheduleAutoDismiss();
    }

    function handleWater() {
        cancelAutoDismiss();
        onConsume("water");
    }

    function getActiveTier(id: BarSubstanceId): 0 | 1 | 2 | 3 {
        const slot = snapshot.slots.find((s) => s.id === id);
        return slot ? slot.tier : 0;
    }

    onDestroy(() => {
        cancelAutoDismiss();
        if (ritualTimer !== null) clearTimeout(ritualTimer);
    });
</script>

<!-- Translucent bottom-anchored Neon Bartop Tray (NO backdrop-filter, live Casino visible!) -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="bar-tray-shell"
    onpointerenter={cancelAutoDismiss}
    onpointerdown={cancelAutoDismiss}
>
    <div class="bar-tray-header">
        <div class="bar-tray-title">
            <span class="neon-badge">FREE OPEN BAR</span>
            <strong>🍸 NEON BAR &amp; STASH</strong>
            <span class="sub-note">On the House • FX persist across all 3 zones</span>
        </div>
        <div class="bar-tray-status">
            {#if snapshot.comboName}
                <span class="combo-pill">{snapshot.comboIcon} {snapshot.comboName}</span>
            {/if}
            {#if snapshot.alcoholTier >= 2}
                <span class="risk-pill">⚠️ 10% Blackout / 10% Puke</span>
            {/if}
            <button type="button" class="tray-close-btn" onclick={onClose} aria-label="Close Bar">✕</button>
        </div>
    </div>

    <div class="bar-props-row">
        {#each BAR_SUBSTANCE_ORDER as id (id)}
            {@const spec = BAR_SUBSTANCE_CATALOG[id]}
            {@const tier = getActiveTier(id)}
            <button
                type="button"
                class="bar-prop-card"
                class:active-slot={tier > 0}
                class:ritual-pop={consumingId === id}
                style="--accent:{spec.accent}"
                onclick={() => handlePick(id)}
            >
                <div class="prop-top-row">
                    {#if tier > 0}
                        <span class="tier-chip">T{tier}</span>
                    {:else}
                        <span class="free-chip">FREE</span>
                    {/if}
                    <span class="dur-chip">{Math.round(spec.durationMs / 1000)}s</span>
                </div>

                <div class="prop-svg-wrap" aria-hidden="true">
                    {#if id === "alcohol"}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <rect x="11" y="12" width="18" height="22" rx="3" fill="rgba(255,145,0,0.22)" stroke="#ff9100" stroke-width="2" />
                            <rect x="13" y="20" width="14" height="12" rx="1.5" fill="#ff9100" opacity="0.82" />
                            <rect x="15" y="21" width="5" height="5" rx="1" fill="#fff3e0" opacity="0.85" />
                            <rect x="21" y="24" width="4" height="4" rx="1" fill="#fff3e0" opacity="0.7" />
                            <line x1="22" y1="6" x2="18" y2="18" stroke="#00f0ff" stroke-width="2" stroke-linecap="round" />
                        </svg>
                    {:else if id === "cocaine"}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <rect x="6" y="24" width="28" height="8" rx="2" fill="rgba(0,240,255,0.16)" stroke="#00f0ff" stroke-width="1.6" />
                            <line x1="10" y1="28" x2="22" y2="28" stroke="#ffffff" stroke-width="3" stroke-linecap="round" />
                            <line x1="26" y1="28" x2="31" y2="28" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" />
                            <path d="M12 10 L20 18 L28 10" stroke="#00f0ff" stroke-width="2" fill="none" stroke-linecap="round" />
                            <circle cx="20" cy="11" r="2" fill="#e0f7fa" />
                        </svg>
                    {:else if id === "lsd"}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <rect x="9" y="9" width="22" height="22" rx="2" fill="url(#lsdGrad)" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="3 2" />
                            <circle cx="20" cy="20" r="6" fill="none" stroke="#ffea00" stroke-width="1.8" />
                            <circle cx="20" cy="20" r="2" fill="#ffffff" />
                            <defs>
                                <linearGradient id="lsdGrad" x1="0" y1="0" x2="1" y2="1">
                                    <stop offset="0%" stop-color="#ff00aa" />
                                    <stop offset="50%" stop-color="#7c4dff" />
                                    <stop offset="100%" stop-color="#00f0ff" />
                                </linearGradient>
                            </defs>
                        </svg>
                    {:else if id === "lean"}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <path d="M12 10 H28 L25 33 H15 Z" fill="rgba(156,39,176,0.28)" stroke="#e1bee7" stroke-width="2" />
                            <path d="M14 20 H26 L24.5 32 H15.5 Z" fill="#9c27b0" />
                            <rect x="13" y="8" width="14" height="4" rx="2" fill="#f3e5f5" />
                            <circle cx="19" cy="25" r="2" fill="#e1bee7" opacity="0.8" />
                            <circle cx="22" cy="28" r="1.4" fill="#e1bee7" opacity="0.7" />
                        </svg>
                    {:else if id === "nitrous"}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <ellipse cx="20" cy="16" rx="10" ry="11" fill="rgba(118,255,3,0.28)" stroke="#76ff03" stroke-width="2" />
                            <path d="M16 11 Q20 8 24 12" stroke="#ffffff" stroke-width="1.8" fill="none" opacity="0.85" />
                            <path d="M20 27 L17 30 H23 Z" fill="#76ff03" />
                            <path d="M20 30 Q22 33 19 36" stroke="#b2ff59" stroke-width="1.5" fill="none" />
                        </svg>
                    {:else}
                        <svg viewBox="0 0 40 40" width="34" height="34">
                            <path d="M13 11 H27 C27 21 23 24 20 24 C17 24 13 21 13 11 Z" fill="rgba(0,230,118,0.26)" stroke="#00e676" stroke-width="2" />
                            <line x1="20" y1="24" x2="20" y2="33" stroke="#b9f6ca" stroke-width="2" />
                            <line x1="14" y1="33" x2="26" y2="33" stroke="#b9f6ca" stroke-width="2" stroke-linecap="round" />
                            <circle cx="18" cy="16" r="2" fill="#69f0ae" />
                            <circle cx="23" cy="18" r="1.5" fill="#ccff90" />
                        </svg>
                    {/if}
                </div>

                <div class="prop-name">{spec.icon} {spec.name}</div>
                <div class="prop-tag">{tier > 0 ? spec.tierLabels[tier - 1] : spec.tagline}</div>
            </button>
        {/each}
    </div>

    <div class="bar-tray-footer">
        <button type="button" class="tray-btn water-btn" onclick={handleWater}>
            💧 Ice Water (Sober Up — Free)
        </button>
        <button type="button" class="tray-btn" class:soft-on={snapshot.softFx} onclick={onToggleSoftFx}>
            🛡️ Soft FX: {snapshot.softFx ? "ON" : "OFF"}
        </button>
        <button
            type="button"
            class="tray-btn cheers-btn"
            disabled={cheersCooldownSec > 0}
            onclick={onCheers}
        >
            🥂 Cheers!{cheersCooldownSec > 0 ? ` (${cheersCooldownSec}s)` : ""}
        </button>
    </div>
</div>

<style>
    .bar-tray-shell {
        position: absolute;
        left: 50%;
        bottom: 54px;
        transform: translateX(-50%);
        width: min(740px, calc(100% - 16px));
        z-index: 34;
        background: rgba(12, 8, 24, 0.86);
        border: 2px solid #ff2a85;
        border-radius: 10px;
        box-shadow: 0 8px 26px rgba(0, 0, 0, 0.65), 0 0 18px rgba(255, 42, 133, 0.35);
        padding: 8px 10px;
        color: #f8fafc;
        pointer-events: auto;
        font-family: "MS Sans Serif", Tahoma, sans-serif;
    }

    .bar-tray-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 7px;
        flex-wrap: wrap;
    }

    .bar-tray-title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        flex-wrap: wrap;
    }

    .neon-badge {
        background: #ff2a85;
        color: #ffffff;
        font-size: 9px;
        font-weight: bold;
        padding: 2px 5px;
        border-radius: 3px;
        letter-spacing: 0.04em;
    }

    .sub-note {
        color: #cbd5e1;
        font-size: 10px;
    }

    .bar-tray-status {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }

    .combo-pill {
        background: rgba(213, 0, 249, 0.28);
        border: 1px solid #e040fb;
        color: #f5d0fe;
        font-size: 10px;
        font-weight: bold;
        padding: 2px 6px;
        border-radius: 999px;
    }

    .risk-pill {
        background: rgba(255, 145, 0, 0.24);
        border: 1px solid #ff9100;
        color: #ffe0b2;
        font-size: 10px;
        font-weight: bold;
        padding: 2px 6px;
        border-radius: 999px;
    }

    .tray-close-btn {
        background: #1e1b2e;
        color: #ffffff;
        border: 1px solid #94a3b8;
        border-radius: 4px;
        width: 24px;
        height: 22px;
        font-size: 12px;
        cursor: pointer;
    }

    .tray-close-btn:hover {
        background: #ff2a85;
    }

    .bar-props-row {
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
        gap: 6px;
    }

    .bar-prop-card {
        background: rgba(22, 16, 40, 0.92);
        border: 1px solid color-mix(in srgb, var(--accent) 55%, #334155);
        border-radius: 7px;
        padding: 5px 5px 6px;
        color: #f1f5f9;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        cursor: pointer;
        transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
    }

    .bar-prop-card:hover {
        transform: translateY(-2px);
        border-color: var(--accent);
        box-shadow: 0 0 12px color-mix(in srgb, var(--accent) 55%, transparent);
    }

    .bar-prop-card.active-slot {
        border-width: 2px;
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 18%, #130e26);
    }

    .bar-prop-card.ritual-pop {
        animation: barRitualPop 0.35s ease;
    }

    @keyframes barRitualPop {
        0% { transform: scale(1); }
        40% { transform: scale(1.12) rotate(-3deg); }
        100% { transform: scale(1); }
    }

    .prop-top-row {
        width: 100%;
        display: flex;
        justify-content: space-between;
        font-size: 9px;
        font-family: monospace;
    }

    .free-chip {
        color: #4ade80;
        font-weight: bold;
    }

    .tier-chip {
        background: var(--accent);
        color: #09090b;
        font-weight: bold;
        padding: 0 4px;
        border-radius: 3px;
    }

    .dur-chip {
        color: #94a3b8;
    }

    .prop-svg-wrap {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 36px;
    }

    .prop-name {
        font-size: 10px;
        font-weight: bold;
        text-align: center;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
    }

    .prop-tag {
        font-size: 9px;
        color: #cbd5e1;
        text-align: center;
        line-height: 1.15;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .bar-tray-footer {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 7px;
        flex-wrap: wrap;
    }

    .tray-btn {
        background: #1e293b;
        color: #f1f5f9;
        border: 1px solid #64748b;
        border-radius: 5px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: bold;
        cursor: pointer;
    }

    .tray-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
    }

    .water-btn {
        flex: 1.4;
        background: #0c4a6e;
        border-color: #38bdf8;
        color: #e0f2fe;
    }

    .soft-on {
        background: #14532d;
        border-color: #4ade80;
        color: #dcfce7;
    }

    .cheers-btn {
        background: #701a75;
        border-color: #e879f9;
        color: #fae8ff;
    }

    @media (max-width: 768px) {
        .bar-tray-shell {
            bottom: 48px;
            padding: 7px;
        }
        .bar-props-row {
            grid-template-columns: repeat(3, minmax(0, 1fr));
        }
        .sub-note {
            display: none;
        }
    }
</style>
