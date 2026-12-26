<!-- src/lib/components/os/park/FireflyCatcherModal.svelte -->
<script lang="ts">
    import { onMount, onDestroy } from "svelte";

    let {
        fireflyJarCount,
        onCaptured,
        onGoToShrine,
        onClose,
        onPlayChime,
        onPlayMiss,
        onPlayEscape
    }: {
        fireflyJarCount: number;
        onCaptured: () => void;
        onGoToShrine: () => void;
        onClose: () => void;
        onPlayChime?: () => void;
        onPlayMiss?: () => void;
        onPlayEscape?: () => void;
    } = $props();

    const CATCHER_REQUIRED_HITS = 3;

    let catcherPhase = $state<"idle" | "playing" | "won" | "escaped">("idle");
    let catcherHits = $state(0);
    let catcherTimeLeft = $state(10);
    let catcherNetPos = $state({ x: 160, y: 105 });
    let catcherSwingCooldownUntil = $state(0);
    let catcherSwingAnimUntil = $state(0);
    let catcherStatusMsg = $state(
        "Move your net over the darting firefly and click / press SPACE to swing!"
    );
    let catcherTarget = $state({
        x: 160,
        y: 95,
        vx: 4.2,
        vy: 3.1,
        isSweetSpot: false,
        nextBurstAt: 0
    });
    let catcherDecoys = $state<
        Array<{ id: number; x: number; y: number; vx: number; vy: number; icon: string }>
    >([]);

    let catcherTimerId: number | null = null;
    let catcherCountdownId: number | null = null;

    function stopTimers() {
        if (catcherTimerId !== null) {
            clearInterval(catcherTimerId);
            catcherTimerId = null;
        }
        if (catcherCountdownId !== null) {
            clearInterval(catcherCountdownId);
            catcherCountdownId = null;
        }
    }

    function startGame() {
        stopTimers();
        onPlayChime?.();
        catcherHits = 0;
        catcherTimeLeft = 10;
        catcherPhase = "playing";
        catcherSwingCooldownUntil = 0;
        catcherSwingAnimUntil = 0;
        catcherStatusMsg =
            "Aim your net over the darting ✨ Firefly and click / press SPACE (3x to capture)!";
        catcherTarget = {
            x: 60 + Math.random() * 200,
            y: 45 + Math.random() * 110,
            vx: (Math.random() > 0.5 ? 1 : -1) * 4.4,
            vy: (Math.random() > 0.5 ? 1 : -1) * 3.5,
            isSweetSpot: false,
            nextBurstAt: Date.now() + 450
        };
        catcherDecoys = [
            { id: 1, x: 70, y: 60, vx: 3.1, vy: -2.4, icon: "🐝" },
            { id: 2, x: 240, y: 140, vx: -3.4, vy: 2.7, icon: "🐝" },
            { id: 3, x: 160, y: 165, vx: 2.8, vy: -3.2, icon: "🦇" }
        ];

        catcherTimerId = window.setInterval(() => {
            if (catcherPhase !== "playing") return;
            const now = Date.now();
            const speedMult = 1 + catcherHits * 0.34;

            let tx = catcherTarget.x + catcherTarget.vx;
            let ty = catcherTarget.y + catcherTarget.vy;
            let tvx = catcherTarget.vx;
            let tvy = catcherTarget.vy;
            let isSweetSpot = catcherTarget.isSweetSpot;
            let nextBurstAt = catcherTarget.nextBurstAt;

            if (now >= nextBurstAt) {
                if (!isSweetSpot && Math.random() < 0.28) {
                    isSweetSpot = true;
                    tvx *= 0.22;
                    tvy *= 0.22;
                    nextBurstAt = now + 460;
                } else {
                    isSweetSpot = false;
                    const angle = Math.random() * Math.PI * 2;
                    const baseSpd = (4.1 + Math.random() * 2.2) * speedMult;
                    tvx = Math.cos(angle) * baseSpd;
                    tvy = Math.sin(angle) * baseSpd;
                    nextBurstAt = now + 380 + Math.random() * 340;
                }
            }

            if (tx <= 22 || tx >= 298) {
                tvx = -tvx;
                tx = Math.max(22, Math.min(298, tx));
            }
            if (ty <= 22 || ty >= 188) {
                tvy = -tvy;
                ty = Math.max(22, Math.min(188, ty));
            }

            catcherTarget = { x: tx, y: ty, vx: tvx, vy: tvy, isSweetSpot, nextBurstAt };

            catcherDecoys = catcherDecoys.map((d) => {
                let dx = d.x + d.vx;
                let dy = d.y + d.vy;
                let dvx = d.vx;
                let dvy = d.vy;
                if (dx <= 18 || dx >= 302) {
                    dvx = -dvx;
                    dx = Math.max(18, Math.min(302, dx));
                }
                if (dy <= 18 || dy >= 192) {
                    dvy = -dvy;
                    dy = Math.max(18, Math.min(192, dy));
                }
                return { ...d, x: dx, y: dy, vx: dvx, vy: dvy };
            });
        }, 22);

        catcherCountdownId = window.setInterval(() => {
            if (catcherPhase !== "playing") return;
            catcherTimeLeft--;
            if (catcherTimeLeft <= 0) {
                catcherPhase = "escaped";
                stopTimers();
                onPlayEscape?.();
                catcherStatusMsg =
                    "✨ Whoosh! The wild firefly darted up into the forest canopy! Try again.";
            }
        }, 1000);
    }

    function handlePointerMove(e: MouseEvent | TouchEvent) {
        const el = e.currentTarget as HTMLElement;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
        const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
        const relX = ((clientX - rect.left) / rect.width) * 320;
        const relY = ((clientY - rect.top) / rect.height) * 210;
        catcherNetPos = {
            x: Math.max(20, Math.min(300, relX)),
            y: Math.max(20, Math.min(190, relY))
        };
    }

    function swingNet(e?: MouseEvent | TouchEvent) {
        if (e) {
            handlePointerMove(e);
        }
        if (catcherPhase !== "playing") return;
        const now = Date.now();
        if (now < catcherSwingCooldownUntil) return;

        catcherSwingAnimUntil = now + 220;

        const hitDecoy = catcherDecoys.find(
            (d) => Math.hypot(d.x - catcherNetPos.x, d.y - catcherNetPos.y) <= 22
        );
        if (hitDecoy) {
            onPlayEscape?.();
            catcherTimeLeft = Math.max(1, catcherTimeLeft - 1);
            catcherSwingCooldownUntil = now + 650;
            catcherStatusMsg = `🐝 Ouch! Netted a ${hitDecoy.icon} decoy (-1s & brief net stun)!`;
            return;
        }

        const dist = Math.hypot(
            catcherTarget.x - catcherNetPos.x,
            catcherTarget.y - catcherNetPos.y
        );
        const catchRadius = catcherTarget.isSweetSpot ? 32 : 25;

        if (dist <= catchRadius) {
            catcherHits++;
            onPlayChime?.();
            if (catcherHits >= CATCHER_REQUIRED_HITS) {
                catcherPhase = "won";
                stopTimers();
                onCaptured();
                const nextCount = fireflyJarCount + 1;
                catcherStatusMsg = `🫙 CAPTURED! You now have ${nextCount} ✨ Firefly${nextCount === 1 ? "" : "s"} in your jar!`;
            } else {
                const angle = Math.random() * Math.PI * 2;
                const spd = 5.4 + catcherHits * 1.4;
                catcherTarget = {
                    x: 40 + Math.random() * 240,
                    y: 35 + Math.random() * 140,
                    vx: Math.cos(angle) * spd,
                    vy: Math.sin(angle) * spd,
                    isSweetSpot: false,
                    nextBurstAt: now + 360
                };
                catcherStatusMsg = `✨ Netted (${catcherHits}/${CATCHER_REQUIRED_HITS})! It broke free and sped up — catch it again!`;
            }
        } else {
            onPlayMiss?.();
            catcherSwingCooldownUntil = now + 520;
            catcherStatusMsg = "💨 Missed! Wait 0.5s for net recovery and time your swing!";
        }
    }

    function handleKeyDown(e: KeyboardEvent) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
        const code = e.code;
        const key = e.key.toLowerCase();
        if (code === "Escape") {
            e.preventDefault();
            handleClose();
        } else if (code === "ArrowLeft" || code === "KeyA" || key === "a") {
            e.preventDefault();
            catcherNetPos = { ...catcherNetPos, x: Math.max(24, catcherNetPos.x - 22) };
        } else if (code === "ArrowRight" || code === "KeyD" || key === "d") {
            e.preventDefault();
            catcherNetPos = { ...catcherNetPos, x: Math.min(296, catcherNetPos.x + 22) };
        } else if (code === "ArrowUp" || code === "KeyW" || key === "w") {
            e.preventDefault();
            catcherNetPos = { ...catcherNetPos, y: Math.max(24, catcherNetPos.y - 22) };
        } else if (code === "ArrowDown" || code === "KeyS" || key === "s") {
            e.preventDefault();
            catcherNetPos = { ...catcherNetPos, y: Math.min(186, catcherNetPos.y + 22) };
        } else if (code === "Space" || code === "Enter" || key === "e") {
            e.preventDefault();
            if (catcherPhase === "playing") swingNet();
            else startGame();
        }
    }

    function handleClose() {
        stopTimers();
        onClose();
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeyDown);
        startGame();
    });

    onDestroy(() => {
        stopTimers();
        if (typeof window !== "undefined") {
            window.removeEventListener("keydown", handleKeyDown);
        }
    });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="modal-overlay" onclick={handleClose}>
    <div class="win98-window firefly-catcher-window" onclick={(e) => e.stopPropagation()}>
        <div class="win98-title-bar">
            <span class="win98-title">🦋 Sakura Park — Firefly Net Catcher</span>
            <button class="win98-close" onclick={handleClose}>X</button>
        </div>
        <div class="win98-body fc-body">
            <div class="fc-status-bar">
                <span>🎯 Catches: <strong>{catcherHits} / {CATCHER_REQUIRED_HITS}</strong></span>
                <span>⏱️ Time: <strong>{catcherTimeLeft.toFixed(1)}s</strong></span>
                <span>🫙 Jar: <strong>{fireflyJarCount} ✨</strong></span>
            </div>

            <div
                class="fc-stage"
                onmousemove={handlePointerMove}
                ontouchmove={handlePointerMove}
                onmousedown={swingNet}
            >
                <div class="catcher-moon">🌙</div>

                {#each catcherDecoys as decoy (decoy.id)}
                    <div
                        class="catcher-decoy-sprite"
                        style="left:{decoy.x - 12}px; top:{decoy.y - 12}px;"
                    >
                        {decoy.icon}
                    </div>
                {/each}

                <div
                    class="catcher-firefly-sprite"
                    style="left:{catcherTarget.x - 14}px; top:{catcherTarget.y - 14}px;"
                >
                    <span class="catcher-firefly-core">✨</span>
                </div>

                <div
                    class="catcher-net-reticle"
                    class:net-swinging={catcherSwingAnimUntil > Date.now()}
                    style="left:{catcherNetPos.x - 22}px; top:{catcherNetPos.y - 22}px;"
                >
                    🦋
                </div>

                {#if catcherStatusMsg}
                    <div class="catcher-feedback-banner">{catcherStatusMsg}</div>
                {/if}

                {#if catcherPhase !== "playing"}
                    <div class="fc-overlay">
                        <div class="fc-title">
                            {catcherPhase === "won"
                                ? "🫙✨ WILD FIREFLY CAPTURED!"
                                : "💨 THE FIREFLY DARTED INTO THE TREES!"}
                        </div>
                        <p class="fc-sub">
                            {catcherPhase === "won"
                                ? `You now have ${fireflyJarCount} firefl${fireflyJarCount === 1 ? "y" : "ies"} in your jar to light a 24h Sky Wish Lantern!`
                                : "Track the darting glow and time 3 net swings while avoiding 🐝 & 🦇."}
                        </p>
                    </div>
                {/if}
            </div>

            <div class="fc-controls">
                {#if catcherPhase === "playing"}
                    <button class="win98-btn fc-swing-btn" onclick={() => swingNet()}>
                        🦋 SWING NET! [Click / Space] ({catcherHits}/{CATCHER_REQUIRED_HITS})
                    </button>
                {:else}
                    <button class="win98-btn" style="flex:1;" onclick={startGame}>
                        🔄 Hunt Another Firefly
                    </button>
                    <button
                        class="win98-btn fc-shrine-btn"
                        onclick={() => {
                            stopTimers();
                            onClose();
                            onGoToShrine();
                        }}
                    >
                        🏮 Go to Sky Lanterns ({fireflyJarCount} ✨)
                    </button>
                {/if}
            </div>
        </div>
    </div>
</div>

<style>
    .firefly-catcher-window {
        width: 400px;
        max-width: 96vw;
    }

    .fc-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 8px;
    }

    .fc-status-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: #0d1f16;
        color: #ccff66;
        border: 2px inset #2e7d32;
        padding: 4px 8px;
        font-size: 11px;
        font-family: monospace;
    }

    .fc-stage {
        position: relative;
        width: 320px;
        height: 210px;
        margin: 0 auto;
        overflow: hidden;
        border: 2px inset #2e7d32;
        background: radial-gradient(circle at 50% 25%, #163324 0%, #07140d 65%, #030906 100%);
        box-shadow: inset 0 0 22px rgba(105, 240, 174, 0.25);
        cursor: crosshair;
        touch-action: none;
    }

    .catcher-moon {
        position: absolute;
        top: 10px;
        right: 16px;
        font-size: 22px;
        opacity: 0.75;
        pointer-events: none;
    }

    .catcher-firefly-sprite {
        position: absolute;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: radial-gradient(
            circle,
            rgba(234, 255, 123, 0.95) 0%,
            rgba(105, 240, 174, 0.45) 55%,
            transparent 100%
        );
        display: flex;
        align-items: center;
        justify-content: center;
        pointer-events: none;
        box-shadow: 0 0 14px #ccff66;
    }

    .catcher-firefly-core {
        font-size: 16px;
        filter: drop-shadow(0 0 4px #ffffff);
    }

    .catcher-decoy-sprite {
        position: absolute;
        width: 24px;
        height: 24px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        pointer-events: none;
        filter: drop-shadow(0 0 5px #ff1744);
    }

    .catcher-net-reticle {
        position: absolute;
        width: 44px;
        height: 44px;
        border: 2px dashed rgba(204, 255, 102, 0.85);
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 20px;
        pointer-events: none;
        transition: transform 0.08s ease;
        background: rgba(204, 255, 102, 0.08);
    }

    .catcher-net-reticle.net-swinging {
        transform: scale(1.25) rotate(-18deg);
        border-style: solid;
        border-color: #ffffff;
        background: rgba(204, 255, 102, 0.32);
        box-shadow: 0 0 14px #ccff66;
    }

    .catcher-feedback-banner {
        position: absolute;
        bottom: 8px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(5, 20, 12, 0.9);
        border: 1px solid #ccff66;
        color: #ccff66;
        padding: 2px 10px;
        font-size: 10px;
        font-weight: bold;
        white-space: nowrap;
        max-width: 96%;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
    }

    .fc-overlay {
        position: absolute;
        inset: 0;
        background: rgba(4, 12, 8, 0.82);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 14px;
        gap: 6px;
    }

    .fc-title {
        color: #ccff66;
        font-weight: bold;
        font-size: 14px;
        font-family: monospace;
    }

    .fc-sub {
        color: #e8f5e9;
        font-size: 11px;
        margin: 0;
        line-height: 1.35;
    }

    .fc-controls {
        display: flex;
        gap: 6px;
    }

    .fc-swing-btn {
        flex: 1;
        background: #1b5e20;
        color: #ffffff;
        font-weight: bold;
    }

    .fc-shrine-btn {
        flex: 1.2;
        background: #000080;
        color: #ffffff;
        font-weight: bold;
    }
</style>
