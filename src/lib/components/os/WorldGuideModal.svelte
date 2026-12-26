<!-- src/lib/components/os/WorldGuideModal.svelte -->
<script lang="ts">
    import {
        CASINO_STATIONS,
        ZONE_SPAWNS,
        type WorldZone
    } from "$lib/game/isometric/stationRegistry";

    let {
        onTeleport,
        onOpenArcade,
        onClose
    }: {
        onTeleport: (x: number, y: number, label: string, zone: WorldZone) => void;
        onOpenArcade: () => void;
        onClose: () => void;
    } = $props();
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="modal-overlay" onclick={onClose}>
    <div class="win98-window guide-window" onclick={(e) => e.stopPropagation()}>
        <div class="win98-title-bar">
            <span class="win98-title">📖 World Map & Directory</span>
            <button class="win98-close" onclick={onClose}>X</button>
        </div>
        <div class="win98-body guide-body">
            <div class="guide-grid">
                <div class="guide-card">
                    <div class="guide-card-title">🍸 Neon Bar & Stash</div>
                    <p>Free open bar! Sip neon shots, cosmic blotter, syrup, balloons & more with whole-world FX.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.bar.teleport.x, CASINO_STATIONS.bar.teleport.y, "Neon Bar", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🎲 Craps Dice Duel</div>
                    <p>3-round dice showdown vs the Unicorn Dealer or PvP players.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.dice.teleport.x, CASINO_STATIONS.dice.teleport.y, "Craps Table", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🎡 Meme Roulette</div>
                    <p>Pick your favorite meme sector and spin the wheel.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.roulette.teleport.x, CASINO_STATIONS.roulette.teleport.y, "Meme Roulette", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🃏 Blackjack 21</div>
                    <p>Hit, Stand, or Double Down against the House Dealer.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.blackjack.teleport.x, CASINO_STATIONS.blackjack.teleport.y, "Blackjack 21", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🎰 Golden UwU Slots</div>
                    <p>Pull the lever for 3-of-a-kind jackpots up to 60x.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.slots.teleport.x, CASINO_STATIONS.slots.teleport.y, "Golden Slots", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🚀 Rocket Crash</div>
                    <p>Ride the rocket trajectory and cash out before it explodes.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.crash.teleport.x, CASINO_STATIONS.crash.teleport.y, "Rocket Crash", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">💣 Cyber Mines</div>
                    <p>Uncover glowing gems across the 5×5 grid and cash out anytime.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(CASINO_STATIONS.mines.teleport.x, CASINO_STATIONS.mines.teleport.y, "Cyber Mines", "casino"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🕹️ Retro Arcade</div>
                    <p>Hyper Snake (w/ ghost!), Neon Breaker & Coin Rush CRT cabinets.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onOpenArcade(); }}>Open Arcade</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🌸 Sakura Park</div>
                    <p>24h Sky Wish Shrine (tip authors!), Samurai Revolver & Speed Gomoku Dojo, Bonfire Hot-Takes & Koi Derby.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(ZONE_SPAWNS.forest.x, ZONE_SPAWNS.forest.y, "Sakura Park", "forest"); }}>Teleport</button>
                </div>
                <div class="guide-card">
                    <div class="guide-card-title">🏛️ Grand Art Museum</div>
                    <p>25 Exhibition Pedestals, 2D Gallery Easel, 3D IsoBrick Lego Builder & Personal Art Vault.</p>
                    <button class="win98-btn" onclick={() => { onClose(); onTeleport(ZONE_SPAWNS.museum.x, ZONE_SPAWNS.museum.y, "Grand Art Museum", "museum"); }}>Teleport</button>
                </div>
            </div>
        </div>
    </div>
</div>

<style>
    .guide-window {
        width: 580px;
        max-width: 94vw;
    }

    .guide-body {
        max-height: 76vh;
        overflow-y: auto;
    }

    .guide-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
    }

    .guide-card {
        background: #dfdfdf;
        border: 1px solid #808080;
        padding: 7px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 5px;
        font-size: 11px;
    }

    .guide-card p {
        margin: 0;
        color: #222222;
        line-height: 1.3;
    }

    .guide-card-title {
        font-weight: bold;
        color: #000080;
        font-size: 12px;
    }

    @media (max-width: 640px) {
        .guide-grid {
            grid-template-columns: repeat(1, 1fr);
        }
    }
</style>
