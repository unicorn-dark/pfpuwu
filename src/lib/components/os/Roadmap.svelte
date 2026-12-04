<script lang="ts">
    import { onMount, onDestroy, tick } from "svelte";
    import { fade } from "svelte/transition";
    import { userProfile } from "$lib/stores/auth";
    import { getTransparentAvatarDataUrl } from "$lib/game/isometric/avatarSprite";
    import { playClick, playDetent, playSuccess } from "$lib/utils/audio";

    // --- CORE INVESTMENT & MARKET CAP STATE ---
    let initialInvestment = $state<number>(100);
    let currentUwUMc = $state<number>(50_000_000);
    let targetMarketCap = $state<number>(50_000_000);
    let lockedMarketCap = $state<number | null>(null);
    let isLiveLoaded = $state(false);

    // --- VISUAL THEME & UI FEEDBACK ---
    let theme = $state<"crt" | "classic">("crt");
    let copyFeedback = $state(false);
    let riderAvatarSrc = $state("/traits/body/classic.png");
    let cardImgFailed = $state(false);

    // --- GRAPH DIMENSIONS & HOVER ---
    let svgWidth = $state(800);
    let svgHeight = $state(400);
    let mouseX = $state<number | null>(null);
    let isHovering = $state(false);
    let lastDetentId = "";

    // --- MOBILE TIMELINE STATE ---
    let mobileScrollContainer: HTMLDivElement | null = $state(null);
    let mobileViewHeight = $state(0);
    let spineY = $state(0);
    let nodeOffsets = $state<number[]>([]);

    // --- MILESTONES ---
    type Milestone = {
        id: string;
        name: string;
        short: string;
        icon: string;
        mc: number;
        type: "tier" | "asset" | "current";
        desc: string;
    };

    let milestones = $state<Milestone[]>([
        {
            id: "minicorn",
            name: "Minicorn",
            short: "$1M",
            icon: "🌱",
            mc: 1_000_000,
            type: "tier",
            desc: "Day-one believers gathering at the launchpad.",
        },
        {
            id: "soonicorn",
            name: "Soonicorn",
            short: "$900M",
            icon: "⚡",
            mc: 900_000_000,
            type: "tier",
            desc: "Final approach before the billion-dollar gate.",
        },
        {
            id: "unicorn",
            name: "Unicorn",
            short: "$1B",
            icon: "🦄",
            mc: 1_000_000_000,
            type: "tier",
            desc: "Three-comma Unicorn status unlocked.",
        },
        {
            id: "pepe",
            name: "Pepe",
            short: "PEPE",
            icon: "🐸",
            mc: 4_000_000_000,
            type: "asset",
            desc: "Matching elite frog-coin liquidity.",
        },
        {
            id: "decacorn",
            name: "Decacorn",
            short: "$10B",
            icon: "💎",
            mc: 10_000_000_000,
            type: "tier",
            desc: "Top-tier meme culture powerhouse ($10B).",
        },
        {
            id: "doge",
            name: "Doge",
            short: "DOGE",
            icon: "🐕",
            mc: 20_000_000_000,
            type: "asset",
            desc: "Much wow. Overtaking the original dog coin.",
        },
        {
            id: "sol",
            name: "Solana",
            short: "SOL",
            icon: "⚡",
            mc: 70_000_000_000,
            type: "asset",
            desc: "Flipping a heavyweight Layer-1 ecosystem.",
        },
        {
            id: "hectacorn",
            name: "Hectocorn",
            short: "$100B",
            icon: "👑",
            mc: 100_000_000_000,
            type: "tier",
            desc: "Centibillion stratosphere territory.",
        },
        {
            id: "eth",
            name: "Ethereum",
            short: "ETH",
            icon: "♦️",
            mc: 400_000_000_000,
            type: "asset",
            desc: "Entering global settlement-layer altitude.",
        },
        {
            id: "kilocorn",
            name: "Kilocorn",
            short: "$1T",
            icon: "🌌",
            mc: 1_000_000_000_000,
            type: "tier",
            desc: "One Trillion club — pure cosmic fantasy.",
        },
        {
            id: "btc",
            name: "Bitcoin",
            short: "BTC",
            icon: "₿",
            mc: 1_300_000_000_000,
            type: "asset",
            desc: "Sovereign digital-gold singularity.",
        },
    ]);

    const INVEST_PRESETS = [100, 500, 1000, 5000, 10000];
    const STAR_POINTS = [
        { x: 64, y: 12, r: 1.4 },
        { x: 71, y: 24, r: 1.1 },
        { x: 76, y: 8, r: 1.8 },
        { x: 82, y: 19, r: 1.3 },
        { x: 87, y: 11, r: 2.0 },
        { x: 91, y: 28, r: 1.2 },
        { x: 94, y: 15, r: 1.5 },
        { x: 58, y: 17, r: 1.1 },
        { x: 68, y: 34, r: 1.2 },
        { x: 85, y: 35, r: 1.6 },
        { x: 96, y: 7, r: 1.4 },
        { x: 79, y: 41, r: 1.1 },
    ];

    const orderedMilestones = $derived.by(() => {
        const combined: Milestone[] = [
            {
                id: "current",
                name: "UwU Current",
                short: "NOW",
                icon: "📍",
                mc: currentUwUMc,
                type: "current",
                desc: "Launchpad coordinates — you are early.",
            },
            ...milestones,
        ];
        return combined.sort((a, b) => a.mc - b.mc);
    });

    // --- DERIVED TELEMETRY ---
    const effectiveTargetMc = $derived(
        Math.max(
            currentUwUMc,
            lockedMarketCap !== null && !isHovering
                ? lockedMarketCap
                : targetMarketCap,
        ),
    );
    const roiMultiplier = $derived(
        currentUwUMc > 0 ? effectiveTargetMc / currentUwUMc : 1,
    );
    const currentValue = $derived(
        roiMultiplier * Math.max(0, Number(initialInvestment) || 0),
    );
    const altitudeTier = $derived<"emerald" | "gold" | "cosmic">(
        roiMultiplier >= 100
            ? "cosmic"
            : roiMultiplier >= 10
              ? "gold"
              : "emerald",
    );

    function getLifestyleTag(val: number): string {
        if (val >= 5_000_000) return "🏝️ Private Island";
        if (val >= 1_500_000) return "🛥️ Superyacht";
        if (val >= 500_000) return "🏡 Kyoto Villa";
        if (val >= 180_000) return "🏎️ Porsche 911 GT3";
        if (val >= 50_000) return "🚗 JDM Classic";
        if (val >= 12_000) return "⌚ Rolex Submariner";
        if (val >= 3_500) return "🎮 RTX 5090 Rig";
        if (val >= 600) return "🎧 Studio Setup";
        return "☕ Iced Matcha";
    }

    const lifestyleTag = $derived(getLifestyleTag(currentValue));

    // --- CURVE GEOMETRY (LOG-X + ACCELERATING ROCKET CURVE-Y) ---
    const PAD_X = 56;
    const PAD_TOP = 32;
    const PAD_BOTTOM = 36;

    const MIN_LOG = $derived(
        Math.min(
            Math.log10(400_000),
            Math.log10(Math.max(10_000, currentUwUMc * 0.5)),
        ),
    );
    const MAX_LOG = Math.log10(3_000_000_000_000);

    function clamp01(v: number): number {
        return Math.max(0, Math.min(1, v));
    }

    function getRatio(mc: number): number {
        return clamp01(
            (Math.log10(Math.max(1, mc)) - MIN_LOG) / (MAX_LOG - MIN_LOG),
        );
    }

    function getXFromRatio(ratio: number, w: number): number {
        return PAD_X + clamp01(ratio) * Math.max(60, w - PAD_X * 2);
    }

    function getYFromRatio(ratio: number, h: number): number {
        const curved = Math.pow(clamp01(ratio), 1.22);
        return h - PAD_BOTTOM - curved * Math.max(60, h - PAD_TOP - PAD_BOTTOM);
    }

    function getX(mc: number, w: number): number {
        return getXFromRatio(getRatio(mc), w);
    }

    function getY(mc: number, h: number): number {
        return getYFromRatio(getRatio(mc), h);
    }

    // Smooth curve paths
    const fullCurvePath = $derived.by(() => {
        const steps = 64;
        const pts: string[] = [];
        for (let i = 0; i <= steps; i++) {
            const r = i / steps;
            const px = getXFromRatio(r, svgWidth).toFixed(1);
            const py = getYFromRatio(r, svgHeight).toFixed(1);
            pts.push(`${i === 0 ? "M" : "L"} ${px} ${py}`);
        }
        return pts.join(" ");
    });

    const activeProjectionPath = $derived.by(() => {
        const rStart = getRatio(currentUwUMc);
        const rEnd = Math.max(rStart, getRatio(effectiveTargetMc));
        const steps = 36;
        const pts: string[] = [];
        for (let i = 0; i <= steps; i++) {
            const r = rStart + (rEnd - rStart) * (i / steps);
            const px = getXFromRatio(r, svgWidth).toFixed(1);
            const py = getYFromRatio(r, svgHeight).toFixed(1);
            pts.push(`${i === 0 ? "M" : "L"} ${px} ${py}`);
        }
        return pts.join(" ");
    });

    const activeAreaPath = $derived.by(() => {
        const rStart = getRatio(currentUwUMc);
        const rEnd = Math.max(rStart, getRatio(effectiveTargetMc));
        if (rEnd <= rStart + 0.002) return "";
        const baselineY = Math.max(PAD_TOP, svgHeight - PAD_BOTTOM);
        const xStart = getXFromRatio(rStart, svgWidth).toFixed(1);
        const xEnd = getXFromRatio(rEnd, svgWidth).toFixed(1);
        return `${activeProjectionPath} L ${xEnd} ${baselineY} L ${xStart} ${baselineY} Z`;
    });

    // Collision-free milestone label staggering
    const nodeLayouts = $derived.by(() => {
        let lastAboveX = -999;
        let lastBelowX = -999;
        return orderedMilestones.map((m) => {
            const x = getX(m.mc, svgWidth);
            const y = getY(m.mc, svgHeight);
            let placeAbove = true;

            if (m.type === "current") {
                placeAbove = false;
                lastBelowX = x;
            } else if (x - lastAboveX < 68 && x - lastBelowX >= 64) {
                placeAbove = false;
                lastBelowX = x;
            } else if (x - lastBelowX < 64 && x - lastAboveX >= 68) {
                placeAbove = true;
                lastAboveX = x;
            } else if (y < PAD_TOP + 34) {
                placeAbove = false;
                lastBelowX = x;
            } else {
                lastAboveX = x;
            }

            const labelY = placeAbove
                ? Math.max(14, y - 18)
                : Math.min(svgHeight - PAD_BOTTOM + 14, y + 20);
            const stemY = placeAbove ? y - 10 : y + 10;

            return {
                milestone: m,
                x,
                y,
                placeAbove,
                labelY,
                stemY,
            };
        });
    });

    const riderX = $derived(getX(effectiveTargetMc, svgWidth));
    const riderY = $derived(getY(effectiveTargetMc, svgHeight));

    const closestMilestoneToTarget = $derived.by(() => {
        const list = orderedMilestones;
        if (list.length === 0) return null;
        return list.reduce((prev, curr) =>
            Math.abs(Math.log10(curr.mc) - Math.log10(effectiveTargetMc)) <
            Math.abs(Math.log10(prev.mc) - Math.log10(effectiveTargetMc))
                ? curr
                : prev,
        );
    });

    const showcaseMilestone = $derived.by(() => {
        if (!isHovering && lockedMarketCap === null) {
            return (
                orderedMilestones.find((m) => m.id === "current") ||
                orderedMilestones[0]
            );
        }
        return (
            closestMilestoneToTarget ||
            orderedMilestones.find((m) => m.id === "current") ||
            orderedMilestones[0]
        );
    });

    const cardInTopLeft = $derived(
        riderX > svgWidth * 0.56 && riderY > svgHeight * 0.42,
    );

    // Resolve transparent pixel-art Unicorn rider avatar
    $effect(() => {
        let cancelled = false;
        getTransparentAvatarDataUrl($userProfile?.avatar_url).then((src) => {
            if (!cancelled && src) riderAvatarSrc = src;
        });
        return () => {
            cancelled = true;
        };
    });

    // Reset image failure flag when showcase milestone switches
    $effect(() => {
        showcaseMilestone?.id;
        cardImgFailed = false;
    });

    // --- FORMATTERS ---
    function formatNumber(num: number): string {
        if (num >= 1e12)
            return "$" + (num / 1e12).toFixed(2).replace(/\.?0+$/, "") + "T";
        if (num >= 1e9)
            return "$" + (num / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
        if (num >= 1e6)
            return "$" + (num / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
        if (num >= 1e3)
            return "$" + (num / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
        return "$" + Math.round(num).toLocaleString();
    }

    function formatCurrency(num: number): string {
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 0,
        }).format(num);
    }

    function formatMultiplier(mult: number): string {
        if (mult >= 1000) return `${Math.round(mult).toLocaleString()}×`;
        if (mult >= 100) return `${mult.toFixed(0)}×`;
        if (mult >= 10) return `${mult.toFixed(1)}×`;
        return `${mult.toFixed(2).replace(/\.00$/, "")}×`;
    }

    // --- DESKTOP INTERACTIONS ---
    function handleGraphHover(e: MouseEvent) {
        if (!e.currentTarget) return;
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const rawX = e.clientX - rect.left;
        const span = Math.max(60, svgWidth - PAD_X * 2);
        const ratio = clamp01((rawX - PAD_X) / span);
        mouseX = getXFromRatio(ratio, svgWidth);
        isHovering = true;

        const logMC = MIN_LOG + ratio * (MAX_LOG - MIN_LOG);
        const nextMc = Math.max(currentUwUMc, Math.pow(10, logMC));
        targetMarketCap = nextMc;

        const nearest = orderedMilestones.reduce((prev, curr) =>
            Math.abs(Math.log10(curr.mc) - logMC) <
            Math.abs(Math.log10(prev.mc) - logMC)
                ? curr
                : prev,
        );
        if (Math.abs(Math.log10(nearest.mc) - logMC) < 0.085) {
            if (lastDetentId !== nearest.id) {
                lastDetentId = nearest.id;
                playDetent();
            }
        } else {
            lastDetentId = "";
        }
    }

    function handleGraphClick() {
        playClick("primary");
        if (
            lockedMarketCap !== null &&
            Math.abs(Math.log10(lockedMarketCap) - Math.log10(targetMarketCap)) <
                0.04
        ) {
            lockedMarketCap = null;
        } else {
            lockedMarketCap = Math.max(currentUwUMc, targetMarketCap);
        }
    }

    function handleGraphLeave() {
        isHovering = false;
        mouseX = null;
        targetMarketCap =
            lockedMarketCap !== null ? lockedMarketCap : currentUwUMc;
    }

    function jumpToMilestone(m: Milestone) {
        playDetent();
        lastDetentId = m.id;
        if (m.id === "current") {
            lockedMarketCap = null;
            targetMarketCap = currentUwUMc;
        } else {
            const clamped = Math.max(currentUwUMc, m.mc);
            lockedMarketCap = clamped;
            targetMarketCap = clamped;
        }
    }

    function setInvestmentPreset(amount: number) {
        playClick("soft");
        initialInvestment = amount;
    }

    async function copyFlexSummary() {
        const inv = Math.max(0, Number(initialInvestment) || 0);
        const text = `🦄 $${inv.toLocaleString()} in $UWU (${formatNumber(currentUwUMc)} MCap) → ${formatCurrency(currentValue)} (${formatMultiplier(roiMultiplier)}) at ${formatNumber(effectiveTargetMc)} ${showcaseMilestone?.name || "Target"}! (${lifestyleTag}) — pfpuwu.com`;
        try {
            await navigator.clipboard.writeText(text);
        } catch {}
        playSuccess();
        copyFeedback = true;
        window.setTimeout(() => {
            copyFeedback = false;
        }, 2000);
    }

    // --- MOBILE SCROLL INTERPOLATION ---
    async function updateNodeOffsets() {
        if (!mobileScrollContainer) return;
        const nodes = mobileScrollContainer.querySelectorAll(".timeline-node");
        nodeOffsets = Array.from(nodes).map(
            (n) =>
                (n as HTMLElement).offsetTop +
                (n as HTMLElement).offsetHeight / 2,
        );
        handleMobileScroll();
    }

    function handleMobileScroll() {
        if (!mobileScrollContainer || nodeOffsets.length === 0) return;
        spineY = mobileScrollContainer.scrollTop;

        if (spineY <= nodeOffsets[0]) {
            targetMarketCap = orderedMilestones[0].mc;
        } else if (spineY >= nodeOffsets[nodeOffsets.length - 1]) {
            targetMarketCap =
                orderedMilestones[orderedMilestones.length - 1].mc;
        } else {
            for (let i = 0; i < nodeOffsets.length - 1; i++) {
                const y1 = nodeOffsets[i];
                const y2 = nodeOffsets[i + 1];

                if (spineY >= y1 && spineY <= y2) {
                    const progress = (spineY - y1) / Math.max(1, y2 - y1);
                    const log1 = Math.log10(orderedMilestones[i].mc);
                    const log2 = Math.log10(orderedMilestones[i + 1].mc);
                    const currentLog = log1 + progress * (log2 - log1);
                    targetMarketCap = Math.max(
                        currentUwUMc,
                        Math.pow(10, currentLog),
                    );
                    break;
                }
            }
        }
    }

    // --- FETCH LIVE DATA ---
    onMount(async () => {
        try {
            const uwuRes = await fetch(
                "https://api.dexscreener.com/latest/dex/tokens/UWUy7J86LUiBv5SjAUZ53LMGhtnqvbQ7QNSSkyupump",
            );
            const uwuData = await uwuRes.json();
            if (uwuData?.pairs?.length > 0) {
                const fetchedMc =
                    uwuData.pairs[0].fdv || uwuData.pairs[0].marketCap;
                if (fetchedMc) {
                    currentUwUMc = fetchedMc;
                    isLiveLoaded = true;
                    if (!isHovering && lockedMarketCap === null) {
                        targetMarketCap = currentUwUMc;
                    }
                }
            }
        } catch (e) {
            console.warn("Failed to fetch UwU MC", e);
        }

        try {
            const cgRes = await fetch(
                "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana,dogecoin,pepe&vs_currencies=usd&include_market_cap=true",
            );
            const cgData = await cgRes.json();

            milestones = milestones.map((m) => {
                let liveMc = null;
                if (m.id === "btc" && cgData.bitcoin)
                    liveMc = cgData.bitcoin.usd_market_cap;
                if (m.id === "eth" && cgData.ethereum)
                    liveMc = cgData.ethereum.usd_market_cap;
                if (m.id === "sol" && cgData.solana)
                    liveMc = cgData.solana.usd_market_cap;
                if (m.id === "doge" && cgData.dogecoin)
                    liveMc = cgData.dogecoin.usd_market_cap;
                if (m.id === "pepe" && cgData.pepe)
                    liveMc = cgData.pepe.usd_market_cap;

                if (liveMc) m.mc = liveMc;
                return m;
            });
        } catch (e) {
            console.warn("Failed to fetch CoinGecko Data", e);
        }

        await tick();
        setTimeout(updateNodeOffsets, 150);
        window.addEventListener("resize", updateNodeOffsets);
    });

    onDestroy(() => {
        if (typeof window !== "undefined") {
            window.removeEventListener("resize", updateNodeOffsets);
        }
    });
</script>

<div class="roadmap-shell theme-{theme}">
    <!-- BAND 1: FLIGHT DECK TELEMETRY HEADER -->
    <header class="telemetry-header win-panel">
        <!-- Left: Investment Input + Tactile Presets -->
        <div class="invest-cluster">
            <label for="invest-amount" class="cluster-cap">INVEST BAG</label>
            <div class="invest-row">
                <div class="currency-field win-inset">
                    <span class="dollar-sign">$</span>
                    <input
                        id="invest-amount"
                        type="number"
                        class="bag-input"
                        bind:value={initialInvestment}
                        min="1"
                    />
                </div>
                <div class="preset-strip">
                    {#each INVEST_PRESETS as amt}
                        <button
                            type="button"
                            class="win98-chip {Number(initialInvestment) === amt
                                ? 'active'
                                : ''}"
                            onclick={() => setInvestmentPreset(amt)}
                        >
                            {amt >= 1000 ? `$${amt / 1000}K` : `$${amt}`}
                        </button>
                    {/each}
                </div>
            </div>
        </div>

        <!-- Center: Obsidian CRT Odometer LCD -->
        <div class="odometer-deck tier-{altitudeTier}">
            <div class="odo-top">
                <span class="odo-lbl">PROJECTED VALUE</span>
                <span class="lifestyle-pill">{lifestyleTag}</span>
            </div>
            <div class="odo-readout">
                <span class="odo-currency">{formatCurrency(currentValue)}</span>
                <span class="roi-badge">{formatMultiplier(roiMultiplier)}</span>
            </div>
        </div>

        <!-- Right: Live UwU MCap + Target + Theme Toggle -->
        <div class="target-cluster">
            <div class="target-top-row">
                <span class="live-mc-pill">
                    <span class="live-dot {isLiveLoaded ? 'online' : ''}"></span>
                    UWU {formatNumber(currentUwUMc)}
                </span>
                <button
                    type="button"
                    class="win98-chip theme-btn"
                    title="Switch between CRT Dark Flight Deck and Classic 98 Light"
                    onclick={() => {
                        playClick("soft");
                        theme = theme === "crt" ? "classic" : "crt";
                    }}
                >
                    {theme === "crt" ? "☀️ 98" : "🌌 CRT"}
                </button>
            </div>
            <div class="target-mc-lcd">
                <span class="t-lbl">TARGET MCAP</span>
                <strong class="t-val">{formatNumber(effectiveTargetMc)}</strong>
            </div>
        </div>
    </header>

    <!-- BAND 2: QUICK-JUMP MILESTONE RAIL -->
    <nav class="milestone-rail win-panel" aria-label="Jump to market cap milestone">
        {#each orderedMilestones as m}
            {@const isActive = showcaseMilestone?.id === m.id}
            <button
                type="button"
                class="rail-btn type-{m.type} {isActive ? 'active' : ''}"
                onclick={() => jumpToMilestone(m)}
            >
                <span>{m.icon}</span>
                <span>{m.short}</span>
            </button>
        {/each}
    </nav>

    <!-- BAND 3: DESKTOP FLIGHT-DECK CHART CANVAS -->
    <div class="pc-view win-panel">
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
            class="graph-container win-inset"
            bind:clientWidth={svgWidth}
            bind:clientHeight={svgHeight}
            onmousemove={handleGraphHover}
            onmouseleave={handleGraphLeave}
            onclick={handleGraphClick}
            role="application"
            aria-label="Interactive UwU Market Cap Flight Deck"
        >
            {#if theme === "crt"}
                <div class="crt-scanlines" aria-hidden="true"></div>
            {/if}

            <svg
                width="100%"
                height="100%"
                class="flight-svg"
            >
                <defs>
                    <linearGradient id="uwuCurveGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                        <stop offset="0%" stop-color="#00e676" />
                        <stop offset="52%" stop-color="#ffd700" />
                        <stop offset="100%" stop-color="#ff6ec7" />
                    </linearGradient>
                    <linearGradient id="uwuAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                        <stop offset="0%" stop-color="#00ff9d" stop-opacity="0.34" />
                        <stop offset="65%" stop-color="#ffd700" stop-opacity="0.12" />
                        <stop offset="100%" stop-color="#00e676" stop-opacity="0.02" />
                    </linearGradient>
                    <filter id="neonGlow" x="-20%" y="-20%" width="140%" height="140%">
                        <feGaussianBlur stdDeviation="3" result="blur" />
                        <feMerge>
                            <feMergeNode in="blur" />
                            <feMergeNode in="SourceGraphic" />
                        </feMerge>
                    </filter>
                </defs>

                <!-- Cosmic Stars (Upper Sky in CRT mode) -->
                {#if theme === "crt"}
                    {#each STAR_POINTS as st}
                        <circle
                            cx={(st.x / 100) * svgWidth}
                            cy={(st.y / 100) * svgHeight}
                            r={st.r}
                            fill="#f8fafc"
                            opacity="0.55"
                        />
                    {/each}
                {/if}

                <!-- Altitude Zone Labels -->
                <text
                    x={svgWidth - 14}
                    y="18"
                    text-anchor="end"
                    class="zone-watermark"
                >
                    COSMOS ALTITUDE ($1T+)
                </text>
                <text
                    x={PAD_X + 6}
                    y="18"
                    text-anchor="start"
                    class="zone-watermark"
                >
                    LAUNCHPAD → STRATOSPHERE
                </text>

                <!-- Logarithmic Gridlines ($1M, $10M, $100M, $1B, $10B, $100B, $1T) -->
                {#each [1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12] as lineMC}
                    {@const gx = getX(lineMC, svgWidth)}
                    {@const gy = getY(lineMC, svgHeight)}
                    {@const isMajor =
                        lineMC === 1e6 || lineMC === 1e9 || lineMC === 1e12}
                    <line
                        x1={gx}
                        y1={PAD_TOP}
                        x2={gx}
                        y2={svgHeight - PAD_BOTTOM}
                        class="grid-line {isMajor ? 'major' : ''}"
                    />
                    <line
                        x1={PAD_X}
                        y1={gy}
                        x2={svgWidth - PAD_X}
                        y2={gy}
                        class="grid-line {isMajor ? 'major' : ''}"
                    />
                    {#if isMajor}
                        <text
                            x={gx}
                            y={svgHeight - 12}
                            text-anchor="middle"
                            class="axis-tick-text"
                        >
                            {formatNumber(lineMC)}
                        </text>
                    {/if}
                {/each}

                <!-- Full Baseline Curve -->
                <path
                    d={fullCurvePath}
                    fill="none"
                    class="horizon-curve"
                />

                <!-- Illuminated Active Projection Area + Gradient Ribbon -->
                {#if activeAreaPath}
                    <path d={activeAreaPath} fill="url(#uwuAreaGrad)" />
                {/if}
                <path
                    d={activeProjectionPath}
                    fill="none"
                    stroke={theme === "crt" ? "url(#uwuCurveGrad)" : "#000080"}
                    stroke-width="4.5"
                    stroke-linecap="round"
                    filter={theme === "crt" ? "url(#neonGlow)" : undefined}
                />

                <!-- Milestone Beacons & Collision-Free Staggered Labels -->
                {#each nodeLayouts as item (item.milestone.id)}
                    {@const m = item.milestone}
                    {@const isSelected = showcaseMilestone?.id === m.id}
                    <line
                        x1={item.x}
                        y1={item.y}
                        x2={item.x}
                        y2={item.stemY}
                        class="label-stem {isSelected ? 'selected' : ''}"
                    />

                    {#if m.type === "current"}
                        <circle
                            cx={item.x}
                            cy={item.y}
                            r="13"
                            class="radar-pulse"
                        />
                        <circle
                            cx={item.x}
                            cy={item.y}
                            r="6.5"
                            fill="#ff1744"
                            stroke="#ffffff"
                            stroke-width="2"
                        />
                    {:else if m.type === "tier"}
                        <polygon
                            points="{item.x},{item.y - 7} {item.x + 7},{item.y} {item.x},{item.y + 7} {item.x - 7},{item.y}"
                            fill={isSelected ? "#00ff9d" : "#10b981"}
                            stroke={theme === "crt" ? "#ffffff" : "#000000"}
                            stroke-width={isSelected ? 2.5 : 1.5}
                        />
                    {:else}
                        <circle
                            cx={item.x}
                            cy={item.y}
                            r={isSelected ? 7.5 : 5.5}
                            fill="#ffd700"
                            stroke={theme === "crt" ? "#0f172a" : "#000000"}
                            stroke-width="2"
                        />
                    {/if}

                    <text
                        x={item.x}
                        y={item.labelY}
                        text-anchor="middle"
                        class="node-svg-label type-{m.type} {isSelected
                            ? 'selected'
                            : ''}"
                    >
                        {m.name}
                    </text>
                {/each}

                <!-- Crosshair Telemetry & Edge Axis Readouts -->
                <line
                    x1={PAD_X}
                    y1={riderY}
                    x2={riderX}
                    y2={riderY}
                    class="crosshair-line"
                />
                <line
                    x1={riderX}
                    y1={riderY}
                    x2={riderX}
                    y2={svgHeight - PAD_BOTTOM}
                    class="crosshair-line"
                />

                <!-- Y-Axis Value Pill -->
                <rect
                    x="4"
                    y={Math.max(8, Math.min(svgHeight - 36, riderY - 11))}
                    width="48"
                    height="22"
                    class="axis-badge-bg"
                />
                <text
                    x="28"
                    y={Math.max(8, Math.min(svgHeight - 36, riderY - 11)) + 14}
                    text-anchor="middle"
                    class="axis-badge-txt"
                >
                    {formatMultiplier(roiMultiplier)}
                </text>

                <!-- X-Axis MCap Pill -->
                <rect
                    x={Math.max(PAD_X - 24, Math.min(svgWidth - 78, riderX - 30))}
                    y={svgHeight - 28}
                    width="60"
                    height="20"
                    class="axis-badge-bg"
                />
                <text
                    x={Math.max(PAD_X - 24, Math.min(svgWidth - 78, riderX - 30)) + 30}
                    y={svgHeight - 14}
                    text-anchor="middle"
                    class="axis-badge-txt"
                >
                    {formatNumber(effectiveTargetMc)}
                </text>
            </svg>

            <!-- UNICORN AVATAR RIDER GLIDING ON THE CURVE -->
            <div
                class="unicorn-rider-wrap {isHovering || lockedMarketCap !== null
                    ? 'active'
                    : ''}"
                style="left: {riderX}px; top: {riderY}px;"
                aria-hidden="true"
            >
                <div class="rider-glow"></div>
                <img
                    src={riderAvatarSrc}
                    alt="Your Unicorn Rider"
                    class="rider-img"
                />
            </div>

            <!-- ALWAYS-ON WIN98 COLLECTOR'S SHOWCASE CARD (Smart Corner Avoidance) -->
            {#if showcaseMilestone}
                <div
                    class="collector-card win-panel {cardInTopLeft
                        ? 'pos-top-left'
                        : 'pos-bottom-right'}"
                    in:fade={{ duration: 90 }}
                >
                    <div class="card-titlebar type-{showcaseMilestone.type}">
                        <span class="card-title-txt">
                            {showcaseMilestone.icon} {showcaseMilestone.name}
                        </span>
                        <span class="card-type-pill">
                            {showcaseMilestone.type === "current"
                                ? "LIVE"
                                : showcaseMilestone.type === "asset"
                                  ? "BENCHMARK"
                                  : "TIER"}
                        </span>
                    </div>

                    <div class="card-art-stage win-inset">
                        {#if !cardImgFailed}
                            <img
                                src={`/images/roadmap/${showcaseMilestone.id}.png`}
                                alt={showcaseMilestone.name}
                                onerror={() => (cardImgFailed = true)}
                            />
                        {:else}
                            <span class="art-fallback">
                                {showcaseMilestone.icon} {showcaseMilestone.name}
                            </span>
                        {/if}
                    </div>

                    <div class="card-metrics">
                        <div class="metric-cell">
                            <span class="m-k">TARGET MCAP</span>
                            <strong class="m-v">{formatNumber(effectiveTargetMc)}</strong>
                        </div>
                        <div class="metric-cell">
                            <span class="m-k">UPSIDE</span>
                            <strong class="m-v gold">{formatMultiplier(roiMultiplier)}</strong>
                        </div>
                    </div>

                    <div class="card-bag-line">
                        Bag Worth: <strong>{formatCurrency(currentValue)}</strong>
                    </div>
                    <div class="card-desc">{showcaseMilestone.desc}</div>
                </div>
            {/if}
        </div>
    </div>

    <!-- BAND 4: MOBILE FLIGHT TIMELINE VIEW -->
    <div
        class="mobile-view win-inset"
        bind:this={mobileScrollContainer}
        bind:clientHeight={mobileViewHeight}
        onscroll={handleMobileScroll}
    >
        <div class="mobile-reader-line"></div>

        <div
            class="timeline-bounds"
            style="padding-top: {mobileViewHeight / 2}px; padding-bottom: {mobileViewHeight / 2}px;"
        >
            <div class="timeline-spine-container">
                <div class="timeline-spine-bg"></div>
                <div
                    class="timeline-spine-fill"
                    style="height: {spineY}px;"
                ></div>

                <div class="timeline-nodes-list">
                    {#each orderedMilestones as milestone, i}
                        {@const nodeMult =
                            currentUwUMc > 0
                                ? Math.max(1, milestone.mc / currentUwUMc)
                                : 1}
                        <div
                            class="timeline-node {milestone.type} {spineY >=
                            (nodeOffsets[i] || 0)
                                ? 'passed'
                                : ''}"
                        >
                            <div
                                class="node-marker {milestone.type === 'current'
                                    ? 'blinking-dot'
                                    : ''}"
                            ></div>
                            <div class="node-content win-panel">
                                <div class="mobile-node-head">
                                    <span class="node-title">
                                        {milestone.icon} {milestone.name}
                                    </span>
                                    <span class="mobile-roi-pill">
                                        {formatMultiplier(nodeMult)}
                                    </span>
                                </div>
                                <div class="node-mc">
                                    {formatNumber(milestone.mc)} Market Cap
                                </div>

                                <div class="mobile-image-box win-inset">
                                    <img
                                        src={`/images/roadmap/${milestone.id}.png`}
                                        alt={milestone.name}
                                        onload={(e) =>
                                            ((
                                                e.currentTarget as HTMLElement
                                            ).style.display = "")}
                                        onerror={(e) =>
                                            ((
                                                e.currentTarget as HTMLElement
                                            ).style.display = "none")}
                                    />
                                    <span class="placeholder-text">
                                        {milestone.icon} {milestone.name}
                                    </span>
                                </div>
                                <div class="node-desc">{milestone.desc}</div>
                            </div>
                        </div>
                    {/each}
                </div>
            </div>
        </div>
    </div>

    <!-- BAND 5: WIN98 FLIGHT STATUS BAR -->
    <footer class="flight-statusbar win-panel">
        <div class="status-left">
            {#if lockedMarketCap !== null}
                <span>
                    📌 Locked at <strong>{formatNumber(lockedMarketCap)}</strong>
                </span>
                <button
                    type="button"
                    class="win98-chip unlock-btn"
                    onclick={() => {
                        playClick("soft");
                        lockedMarketCap = null;
                        targetMarketCap = currentUwUMc;
                    }}
                >
                    Unlock
                </button>
            {:else}
                <span>
                    🖱️ Hover trajectory to simulate • Click graph or milestones above to pin
                </span>
            {/if}
        </div>
        <button
            type="button"
            class="win98-chip copy-flex-btn {copyFeedback ? 'copied' : ''}"
            onclick={copyFlexSummary}
        >
            {copyFeedback ? "✅ Copied Flex!" : "📋 Copy Flex"}
        </button>
    </footer>
</div>

<style>
    .roadmap-shell {
        display: flex;
        flex-direction: column;
        height: 100%;
        width: 100%;
        background: #c0c0c0;
        font-family: "Pixelated MS Sans Serif", Tahoma, Arial, sans-serif;
        gap: 4px;
        padding: 4px;
        box-sizing: border-box;
        overflow: hidden;
    }

    .win-panel {
        background: #c0c0c0;
        border-top: 2px solid #ffffff;
        border-left: 2px solid #ffffff;
        border-right: 2px solid #808080;
        border-bottom: 2px solid #808080;
    }

    .win-inset {
        border-top: 2px solid #808080;
        border-left: 2px solid #808080;
        border-right: 2px solid #ffffff;
        border-bottom: 2px solid #ffffff;
    }

    .win98-chip {
        background: #d4d0c8;
        color: #000000;
        border-top: 2px solid #ffffff;
        border-left: 2px solid #ffffff;
        border-right: 2px solid #404040;
        border-bottom: 2px solid #404040;
        font-family: inherit;
        font-size: 10px;
        font-weight: bold;
        padding: 2px 6px;
        cursor: pointer;
        border-radius: 0;
        white-space: nowrap;
    }

    .win98-chip:active,
    .win98-chip.active {
        background: #000080;
        color: #ffff00;
        border-top: 2px solid #404040;
        border-left: 2px solid #404040;
        border-right: 2px solid #ffffff;
        border-bottom: 2px solid #ffffff;
    }

    /* === BAND 1: FLIGHT DECK TELEMETRY HEADER === */
    .telemetry-header {
        display: grid;
        grid-template-columns: auto 1fr auto;
        align-items: center;
        gap: 10px;
        padding: 6px 8px;
        flex-shrink: 0;
    }

    .invest-cluster {
        display: flex;
        flex-direction: column;
        gap: 3px;
    }

    .cluster-cap {
        font-size: 9px;
        font-weight: 900;
        color: #1e293b;
        letter-spacing: 0.06em;
    }

    .invest-row {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .currency-field {
        display: flex;
        align-items: center;
        background: #ffffff;
        padding: 1px 4px;
        width: 74px;
    }

    .dollar-sign {
        font-family: monospace;
        font-weight: bold;
        font-size: 13px;
        color: #008000;
    }

    .bag-input {
        width: 100%;
        border: none;
        background: transparent;
        font-family: monospace;
        font-size: 13px;
        font-weight: bold;
        color: #000000;
        outline: none;
        padding: 1px 2px;
    }

    .preset-strip {
        display: flex;
        gap: 2px;
    }

    /* CENTER OBSIDIAN CRT ODOMETER */
    .odometer-deck {
        background: linear-gradient(180deg, #070b14 0%, #0d1324 100%);
        border-top: 2px solid #404040;
        border-left: 2px solid #404040;
        border-right: 2px solid #ffffff;
        border-bottom: 2px solid #ffffff;
        padding: 4px 10px;
        display: flex;
        flex-direction: column;
        align-items: center;
        min-width: 220px;
        box-shadow: inset 0 0 14px rgba(0, 0, 0, 0.8);
    }

    .odo-top {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 9px;
    }

    .odo-lbl {
        color: #94a3b8;
        font-weight: bold;
        letter-spacing: 0.08em;
    }

    .lifestyle-pill {
        color: #fde68a;
        font-weight: bold;
    }

    .odo-readout {
        display: flex;
        align-items: baseline;
        gap: 8px;
        font-family: "Courier New", monospace;
        font-variant-numeric: tabular-nums;
    }

    .odo-currency {
        font-size: 22px;
        font-weight: 900;
        letter-spacing: 0.5px;
    }

    .tier-emerald .odo-currency {
        color: #00ff9d;
        text-shadow: 0 0 10px rgba(0, 255, 157, 0.45);
    }

    .tier-gold .odo-currency {
        color: #ffd700;
        text-shadow: 0 0 12px rgba(255, 215, 0, 0.5);
    }

    .tier-cosmic .odo-currency {
        color: #ff6ec7;
        text-shadow: 0 0 14px rgba(255, 110, 199, 0.65);
    }

    .roi-badge {
        font-size: 11px;
        font-weight: 900;
        padding: 1px 6px;
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid #475569;
    }

    .tier-gold .roi-badge {
        background: #78350f;
        color: #fef08a;
        border-color: #f59e0b;
    }

    .tier-cosmic .roi-badge {
        background: #701a75;
        color: #f5d0fe;
        border-color: #e879f9;
    }

    /* RIGHT LIVE TARGET CLUSTER */
    .target-cluster {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 3px;
    }

    .target-top-row {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .live-mc-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: #0f172a;
        color: #cbd5e1;
        font-family: monospace;
        font-size: 10px;
        font-weight: bold;
        padding: 2px 6px;
        border: 1px solid #334155;
    }

    .live-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #f59e0b;
    }

    .live-dot.online {
        background: #22c55e;
        box-shadow: 0 0 6px #22c55e;
    }

    .target-mc-lcd {
        display: flex;
        align-items: baseline;
        gap: 6px;
        background: #070b14;
        border: 1px solid #334155;
        padding: 2px 8px;
    }

    .t-lbl {
        font-size: 9px;
        color: #94a3b8;
        font-weight: bold;
    }

    .t-val {
        font-family: "Courier New", monospace;
        font-size: 14px;
        color: #fef08a;
        font-variant-numeric: tabular-nums;
    }

    /* === BAND 2: QUICK-JUMP MILESTONE RAIL === */
    .milestone-rail {
        display: flex;
        align-items: center;
        gap: 3px;
        padding: 3px 5px;
        overflow-x: auto;
        flex-shrink: 0;
    }

    .rail-btn {
        flex: 1;
        min-width: fit-content;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 3px;
        background: #d4d0c8;
        color: #0f172a;
        border-top: 2px solid #ffffff;
        border-left: 2px solid #ffffff;
        border-right: 2px solid #404040;
        border-bottom: 2px solid #404040;
        font-family: inherit;
        font-size: 10px;
        font-weight: bold;
        padding: 2px 5px;
        cursor: pointer;
    }

    .rail-btn.type-current {
        color: #991b1b;
    }

    .rail-btn.active {
        background: #000080;
        color: #ffff00;
        border-top: 2px solid #404040;
        border-left: 2px solid #404040;
        border-right: 2px solid #ffffff;
        border-bottom: 2px solid #ffffff;
    }

    /* === BAND 3: FLIGHT DECK CHART CANVAS === */
    .pc-view {
        flex: 1;
        min-height: 0;
        display: flex;
        padding: 4px;
    }

    .graph-container {
        flex: 1;
        position: relative;
        overflow: hidden;
        cursor: crosshair;
    }

    .theme-crt .graph-container {
        background: linear-gradient(
            180deg,
            #050714 0%,
            #0b1128 45%,
            #111c36 100%
        );
    }

    .theme-classic .graph-container {
        background: #ffffff;
    }

    .crt-scanlines {
        position: absolute;
        inset: 0;
        z-index: 2;
        pointer-events: none;
        background: repeating-linear-gradient(
            0deg,
            rgba(255, 255, 255, 0.025) 0px,
            rgba(255, 255, 255, 0.025) 1px,
            transparent 1px,
            transparent 3px
        );
    }

    .flight-svg {
        position: absolute;
        inset: 0;
        z-index: 1;
    }

    .zone-watermark {
        font-family: monospace;
        font-size: 9.5px;
        font-weight: bold;
        letter-spacing: 0.1em;
    }

    .theme-crt .zone-watermark {
        fill: rgba(148, 163, 184, 0.35);
    }

    .theme-classic .zone-watermark {
        fill: rgba(100, 116, 139, 0.45);
    }

    .grid-line {
        stroke-width: 1;
        stroke-dasharray: 3 4;
    }

    .theme-crt .grid-line {
        stroke: rgba(148, 163, 184, 0.14);
    }

    .theme-crt .grid-line.major {
        stroke: rgba(56, 189, 248, 0.25);
    }

    .theme-classic .grid-line {
        stroke: #ececec;
    }

    .theme-classic .grid-line.major {
        stroke: #d4d4d8;
    }

    .axis-tick-text {
        font-family: monospace;
        font-size: 10px;
        font-weight: bold;
    }

    .theme-crt .axis-tick-text {
        fill: #64748b;
    }

    .theme-classic .axis-tick-text {
        fill: #64748b;
    }

    .horizon-curve {
        stroke-width: 2;
        stroke-dasharray: 5 5;
    }

    .theme-crt .horizon-curve {
        stroke: rgba(148, 163, 184, 0.32);
    }

    .theme-classic .horizon-curve {
        stroke: #cbd5e1;
    }

    .label-stem {
        stroke-width: 1;
        stroke-dasharray: 2 2;
    }

    .theme-crt .label-stem {
        stroke: rgba(203, 213, 225, 0.35);
    }

    .theme-classic .label-stem {
        stroke: rgba(15, 23, 42, 0.3);
    }

    .label-stem.selected {
        stroke: #fde047;
        stroke-width: 1.5;
    }

    .radar-pulse {
        fill: rgba(255, 23, 68, 0.22);
        stroke: #ff1744;
        stroke-width: 1.5;
        animation: radarPulse 1.8s infinite ease-out;
    }

    @keyframes radarPulse {
        0% {
            opacity: 0.95;
        }
        70% {
            opacity: 0.25;
        }
        100% {
            opacity: 0.95;
        }
    }

    .node-svg-label {
        font-family: monospace;
        font-size: 10.5px;
        font-weight: bold;
    }

    .theme-crt .node-svg-label.type-tier {
        fill: #6ee7b7;
    }

    .theme-crt .node-svg-label.type-asset {
        fill: #fde047;
    }

    .theme-crt .node-svg-label.type-current {
        fill: #ff5277;
    }

    .theme-classic .node-svg-label {
        fill: #0f172a;
    }

    .theme-classic .node-svg-label.type-current {
        fill: #dc2626;
    }

    .node-svg-label.selected {
        font-size: 11.5px;
        text-decoration: underline;
    }

    .crosshair-line {
        stroke-width: 1.5;
        stroke-dasharray: 4 3;
    }

    .theme-crt .crosshair-line {
        stroke: rgba(253, 224, 71, 0.72);
    }

    .theme-classic .crosshair-line {
        stroke: rgba(0, 0, 128, 0.55);
    }

    .axis-badge-bg {
        fill: #000080;
        stroke: #ffffff;
        stroke-width: 1;
    }

    .axis-badge-txt {
        fill: #ffffff;
        font-family: monospace;
        font-size: 10px;
        font-weight: bold;
    }

    /* UNICORN RIDER ALONG THE CURVE */
    .unicorn-rider-wrap {
        position: absolute;
        width: 40px;
        height: 40px;
        transform: translate(-50%, -86%);
        z-index: 4;
        pointer-events: none;
        transition: transform 120ms ease;
    }

    .unicorn-rider-wrap.active {
        transform: translate(-50%, -94%) scale(1.08);
    }

    .rider-glow {
        position: absolute;
        bottom: 2px;
        left: 50%;
        width: 24px;
        height: 8px;
        transform: translateX(-50%);
        background: radial-gradient(
            ellipse,
            rgba(0, 255, 157, 0.75) 0%,
            transparent 75%
        );
    }

    .rider-img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        image-rendering: pixelated;
        filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.85));
    }

    /* WIN98 COLLECTOR'S SHOWCASE CARD */
    .collector-card {
        position: absolute;
        width: 218px;
        z-index: 10;
        padding: 3px;
        box-shadow: 4px 5px 16px rgba(0, 0, 0, 0.55);
        pointer-events: none;
    }

    .collector-card.pos-bottom-right {
        right: 10px;
        bottom: 10px;
    }

    .collector-card.pos-top-left {
        left: 10px;
        top: 10px;
    }

    .card-titlebar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        padding: 2px 5px;
        color: #ffffff;
        font-size: 10.5px;
        font-weight: bold;
        margin-bottom: 3px;
        background: linear-gradient(90deg, #000080, #1084d0);
    }

    .card-titlebar.type-current {
        background: linear-gradient(90deg, #7f1d1d, #dc2626);
    }

    .card-titlebar.type-tier {
        background: linear-gradient(90deg, #065f46, #059669);
    }

    .card-type-pill {
        background: rgba(0, 0, 0, 0.45);
        padding: 0 4px;
        font-size: 8.5px;
        color: #fef08a;
    }

    .card-art-stage {
        height: 86px;
        background: radial-gradient(circle at 50% 45%, #1e293b, #090d16);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        margin-bottom: 4px;
    }

    .card-art-stage img {
        width: 100%;
        height: 100%;
        object-fit: contain;
    }

    .art-fallback {
        color: #94a3b8;
        font-size: 11px;
        font-weight: bold;
    }

    .card-metrics {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 3px;
        margin-bottom: 3px;
    }

    .metric-cell {
        background: #0f172a;
        color: #f8fafc;
        padding: 2px 5px;
        display: flex;
        flex-direction: column;
    }

    .m-k {
        font-size: 8px;
        color: #94a3b8;
        font-weight: bold;
    }

    .m-v {
        font-family: monospace;
        font-size: 11.5px;
    }

    .m-v.gold {
        color: #ffd700;
    }

    .card-bag-line {
        background: #ffffe1;
        border: 1px solid #808080;
        padding: 2px 5px;
        font-size: 10.5px;
        color: #000000;
        margin-bottom: 3px;
    }

    .card-desc {
        font-size: 10px;
        color: #111827;
        line-height: 1.25;
        padding: 0 2px 2px;
    }

    /* === BAND 5: BOTTOM FLIGHT STATUS BAR === */
    .flight-statusbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 3px 8px;
        font-size: 10.5px;
        color: #000000;
        flex-shrink: 0;
    }

    .status-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .copy-flex-btn.copied {
        background: #15803d;
        color: #ffffff;
    }

    /* === MOBILE TIMELINE VIEW === */
    .mobile-view {
        display: none;
    }

    @media (max-width: 768px) {
        .telemetry-header {
            grid-template-columns: 1fr;
            gap: 6px;
            padding: 6px;
        }

        .invest-row {
            justify-content: space-between;
        }

        .target-cluster {
            flex-direction: row;
            align-items: center;
            justify-content: space-between;
        }

        .pc-view {
            display: none !important;
        }

        .mobile-view {
            display: block;
            flex: 1;
            overflow-y: auto;
            position: relative;
        }

        .theme-crt .mobile-view {
            background: linear-gradient(180deg, #050714 0%, #0f172a 100%);
        }

        .theme-classic .mobile-view {
            background: #ffffff;
        }

        .mobile-reader-line {
            position: sticky;
            top: 50%;
            left: 0;
            width: 100%;
            height: 2px;
            background: #ff1744;
            z-index: 20;
            pointer-events: none;
            box-shadow: 0 0 8px rgba(255, 23, 68, 0.7);
            transform: translateY(-50%);
        }

        .mobile-reader-line::before {
            content: "►";
            position: absolute;
            left: 2px;
            top: -9px;
            color: #ff1744;
            font-size: 16px;
        }

        .timeline-spine-container {
            position: relative;
            margin-left: 20px;
            width: calc(100% - 40px);
        }

        .timeline-spine-bg {
            position: absolute;
            top: 0;
            bottom: 0;
            left: 0;
            width: 4px;
            background: #475569;
        }

        .timeline-spine-fill {
            position: absolute;
            top: 0;
            left: 0;
            width: 4px;
            background: linear-gradient(180deg, #00e676, #ffd700);
        }

        .timeline-nodes-list {
            display: flex;
            flex-direction: column;
            gap: 56px;
        }

        .timeline-node {
            position: relative;
            width: calc(100% - 24px);
            margin-left: 24px;
            opacity: 0.68;
            transition: opacity 0.25s;
        }

        .timeline-node.passed {
            opacity: 1;
        }

        .node-marker {
            position: absolute;
            left: -30px;
            top: 50%;
            transform: translateY(-50%);
            width: 12px;
            height: 12px;
            background: #94a3b8;
            border: 2px solid #000000;
            border-radius: 50%;
        }

        .timeline-node.passed.tier .node-marker {
            background: #10b981;
        }

        .timeline-node.passed.asset .node-marker {
            background: #ffd700;
        }

        .timeline-node.current .node-marker {
            background: #ff1744;
            border-radius: 0;
        }

        .mobile-node-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
        }

        .node-title {
            font-weight: bold;
            font-size: 13.5px;
            color: #000080;
        }

        .mobile-roi-pill {
            background: #0f172a;
            color: #00ff9d;
            font-family: monospace;
            font-size: 11px;
            font-weight: bold;
            padding: 1px 6px;
        }

        .node-mc {
            font-family: monospace;
            font-size: 11px;
            margin-bottom: 5px;
        }

        .mobile-image-box {
            width: 100%;
            height: 92px;
            background: #0f172a;
            display: flex;
            align-items: center;
            justify-content: center;
            margin-bottom: 4px;
            overflow: hidden;
            position: relative;
        }

        .mobile-image-box img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            position: relative;
            z-index: 2;
        }

        .placeholder-text {
            color: #94a3b8;
            font-size: 10px;
            position: absolute;
            z-index: 1;
        }

        .node-desc {
            font-size: 11px;
        }

        .node-content {
            padding: 6px;
        }

        .blinking-dot {
            animation: radarPulse 1.4s infinite;
        }
    }
</style>
