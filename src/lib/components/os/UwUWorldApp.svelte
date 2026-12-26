<!-- src/lib/components/os/UwUWorldApp.svelte -->
<script lang="ts">
    import { onMount, onDestroy, tick } from "svelte";
    import {
        userProfile,
        authLoading,
        loginWithX,
        showAuthModal,
        authModalReason,
        type UserProfile
    } from "$lib/stores/auth";
    import { toCompactAvatarUrl } from "$lib/utils/avatar";
    import { getPerfProbe } from "$lib/utils/perfProbe";
    import { openChatDrawer, isDraggingAnyWindow } from "$lib/stores/os";
    import {
        gridToScreen,
        screenToGrid,
        calculateDepth,
        gridDistance,
        getIsoDirection,
        TILE_WIDTH,
        TILE_HEIGHT,
        snapPx,
        type IsoDirection
    } from "$lib/game/isometric/isoMath";
    import {
        WORLD_TILES,
        WORLD_OBJECTS,
        COLLISION_MAP,
        ANIMATED_TILE_COORDS,
        FOREST_TILES,
        FOREST_OBJECTS,
        FOREST_COLLISION_MAP,
        FOREST_ANIMATED_TILE_COORDS,
        MUSEUM_TILES,
        MUSEUM_OBJECTS,
        MUSEUM_COLLISION_MAP,
        MUSEUM_ANIMATED_TILE_COORDS,
        PLAYER_COLLISION_RADIUS,
        StaticFloorCache,
        TileType,
        drawRichIsometricTile,
        resolveMoveWithSliding,
        type WorldObject,
        type WorldZone
    } from "$lib/game/isometric/worldMap";
    import {
        ZONE_SPAWNS,
        ZONE_META,
        CLUB_NEON_BOUNDS,
        ARCADE_CABINETS,
        findNearestArcadeCabinet,
        CASINO_STATIONS,
        CASINO_DICE_SEATS,
        FOREST_STATIONS,
        FOREST_POND_BOUNDS,
        HOUSE_DEALERS,
        getVisualElevationPx,
        getZoneMapSize,
        getPortalTransition,
        findStationAtTile,
        findNearestStation,
        getNearestMuseumPedestal as findNearestMuseumPed,
        getDistanceToStation,
        getHoverLabelForTile
    } from "$lib/game/isometric/stationRegistry";
    import { WorldSimulation, type ActiveStationId } from "$lib/game/isometric/worldSimulation";
    import {
        drawWorldObject,
        drawClubNeonDropLasers,
        drawKoiDockLanternPost,
        getPropVisualRect,
        getPropFadeAlpha,
        clearPropFadeCache
    } from "$lib/game/isometric/worldRenderer";
    import WorldMinimap from "./WorldMinimap.svelte";
    import { playPaperFlick, playPop } from "$lib/utils/audio";
    import {
        MUSEUM_GALLERY_FEE,
        isMuseumCuratorAdmin,
        createEmptyMuseumState,
        isValidArtworkItem,
        type ArtworkItem,
        type MuseumStateSnapshot
    } from "$lib/game/activities/museumLite";
    import { findPath } from "$lib/game/isometric/pathfinding";
    import { preloadIsoAssets } from "$lib/game/isometric/isoAssetLoader";
    import {
        drawCachedGlow,
        drawCachedBackdrop,
        disposeBackdropCache,
        drawZoneAtmosphere
    } from "$lib/game/isometric/atmosphere";
    import {
        renderPlayerAvatar,
        getCachedAvatarImage,
        getTransparentDealerDataUrl,
        type PlayerAvatarState,
        type DanceMoveType
    } from "$lib/game/isometric/avatarSprite";
    import { WorldNetworkManager, type DojoPvPEvent, type DojoPvPLobby } from "$lib/game/network/worldNetwork";
    import { ProximityVoiceManager } from "$lib/game/audio/proximityVoice";
    import { lazyCasinoAudio as casinoAudio } from "$lib/game/audio/lazyCasinoAudio";
    import { audioHub } from "$lib/game/audio/audioHub";
    import { clubAudio } from "$lib/game/audio/clubAudioEngine";
    import { lazyPocketGroovebox } from "$lib/game/audio/lazyPocketGroovebox";
    import {
        ClubMusicController,
        type ClubControllerView
    } from "$lib/game/audio/clubMusicController";
    import type { SynthStudioController } from "$lib/game/audio/synthStudioController";
    import { upgradeV1ToV2 } from "$lib/game/activities/grooveboxProjectV2";
    import {
        CLUB_HYPE_EMOJIS,
        DJ_TIP_AMOUNT,
        NEON_DROP_COST,
        NEON_DROP_DURATION_MS,
        applyHypeBoost,
        decayHype,
        getClubPadDef,
        isNeonDropActive,
        isPointOnDancefloor,
        type ClubPadId
    } from "$lib/game/activities/clubNeon";
    import {
        ARCADE_CHAMPION_BONUS,
        ARCADE_TARGET_PAYOUT,
        ARCADE_TOKEN_COST,
        getDailyPeriodKey,
        type ArcadeCabinetId
    } from "$lib/game/activities/arcadeMeta";
    import type { CasinoGameId } from "./casino/casinoTypes";
    import {
        RetroSynthesizer,
        DiceDuelManager,
        RouletteGameManager,
        ROULETTE_SECTORS,
        BETTABLE_ROULETTE_SECTORS,
        DJ_TRACKS,
        RETRO_PALETTE_16,
        type MusicGenre,
        type DiceSeat,
        type PlayerScore,
        type DiceGamePhase,
        type RouletteSector
    } from "$lib/game/activities/miniGames";
    import {
        DAILY_REWARD_AMOUNT,
        getDailyRewardStatus,
        loadOrInitPlayerStats,
        saveLocalPlayerStats,
        syncPlayerStatsToSupabase,
        recordSoloOutcomeRpc,
        upsertPlayerInLocalLeaderboardCache,
        fetchLeaderboard,
        executeUwuTransfer,
        claimDailyRewardRpc,
        loadSavedGraffitiWall,
        readCachedLocalGraffitiWall,
        saveGraffitiWallState,
        loadActiveWishLanterns,
        saveNewWishLantern,
        toggleWishLanternGlow,
        recordWishLanternTip,
        loadActiveBonfireDebates,
        saveNewBonfireDebate,
        voteOrStakeBonfireDebate,
        addBonfireDebateReply,
        toggleDebateReplyReaction,
        loadDojoLeaderboard,
        recordDojoVictory,
        loadKoiDerbyRecords,
        saveKoiDerbyRecord,
        loadAllParkDataBatched,
        formatLanternTimeRemaining,
        WISH_LANTERN_TTL_MS,
        loadArcadeLeaderboards,
        submitArcadeHighScore,
        mergeArcadeLeaderboardMaps,
        createEmptyCabinetBoards,
        loadCabinetBoards,
        mergeCabinetBoards,
        patchCabinetBoardAvatar,
        submitCabinetScore,
        type ArcadeCabinetBoards,
        type PlayerEconomyStats,
        type WishLanternRecord,
        type LanternColor,
        type LanternTier,
        type BonfireDebateRecord,
        type DebateReply,
        type DojoLeaderboardEntry,
        type KoiDerbyRecord,
        type ArcadeScoreGameId,
        type ArcadeLeaderboardMap
    } from "$lib/game/economy/worldEconomy";
    import type { ParkStationId } from "./park/parkTypes";

    let {
        isMinimized = false,
        isFocused = true
    }: { isMinimized?: boolean; isFocused?: boolean } = $props();

    let cachedCtx: CanvasRenderingContext2D | null = null;
    let currentCanvasDpr = 1;
    let floorCacheDpr = 1;
    let lastBuiltFloorCacheDpr = 0;
    let floorResizeTimer: number | null = null;
    let lastMobileDockFrameMs = 0;
    let lastSyncedAvatarUrl = "";
    let arcadeReloadTimer: number | null = null;
    let lastVoiceUpdateMs = 0;
    let lastGraffitiSyncReplyMs = 0;
    let dojoBoardDirty = false;
    let derbyRecordsDirty = false;

    function detectTouchOrIos(): boolean {
        if (typeof window === "undefined") return false;
        const nav = typeof navigator !== "undefined" ? navigator : null;
        const ua = nav?.userAgent || "";
        const isIos =
            /iPad|iPhone|iPod/.test(ua) ||
            Boolean(nav && nav.platform === "MacIntel" && (nav.maxTouchPoints || 0) > 1);
        const isCoarseOnly =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(pointer: coarse) and (hover: none)").matches;
        // Capability-only DPR detection: never flip floorCacheDpr on desktop window drag across 768px!
        return isIos || isCoarseOnly;
    }

    const musicController = new ClubMusicController({
        clubAudio,
        groovebox: lazyPocketGroovebox,
        audioHub
    });

    // S7: Lazy-instantiated SynthStudioController (saves 18.4 KB GrooveboxLibrary/Tools on World entry)
    let studioController = $state<SynthStudioController | null>(null);
    musicController.setLiveSnap2Provider((bar, step) => {
        if (!studioController) return null;
        const ph = lazyPocketGroovebox.getPlayheadState();
        return studioController.getCurrentSnap2(bar, ph.playing ? ph.step : step);
    });

    let SynthStudioModalComp = $state<any>(null);
    let isLoadingSynthStudio = $state(false);
    let synthStudioLoadFailed = $state(false);
    let synthStudioLoadGen = 0;
    let hasOpenedSynthStudio = false;

    async function ensureSynthStudioLoaded() {
        if (SynthStudioModalComp && studioController) return;
        if (isLoadingSynthStudio) return;
        const myGen = ++synthStudioLoadGen;
        isLoadingSynthStudio = true;
        synthStudioLoadFailed = false;
        try {
            const [modalMod, ctrlMod] = await Promise.all([
                import("./SynthStudioModal.svelte"),
                import("$lib/game/audio/synthStudioController"),
                lazyPocketGroovebox.preload()
            ]);
            if (myGen !== synthStudioLoadGen) return;
            if (!studioController) {
                const ctrl = new ctrlMod.SynthStudioController({
                    getPlayhead: () => lazyPocketGroovebox.getPlayheadState()
                });
                ctrl.setSyncCallback((_v1, _snap2, kind) => {
                    // Unified V2 pipeline: updates pocketGroovebox V2 directly and throttles gb_snap2 (never downgrading to V1!)
                    musicController.updateV2Project(
                        ctrl.getProject(),
                        ctrl.getPlayingPatternIdx(),
                        kind
                    );
                });
                const curView = musicController.getView();
                // Seed Studio from V1 Dock cue on very first open if user edited Dock cue
                if (!hasOpenedSynthStudio && curView.localCueDirty && curView.localCuePattern) {
                    ctrl.loadProject(upgradeV1ToV2(curView.localCuePattern, ctrl.getProject().id), false);
                }
                studioController = ctrl;
            }
            hasOpenedSynthStudio = true;
            SynthStudioModalComp = modalMod.default;
        } catch {
            if (myGen === synthStudioLoadGen) {
                synthStudioLoadFailed = true;
                showToast("⚠ Failed to load Synth Studio — click Retry.", 4000);
            }
        } finally {
            if (myGen === synthStudioLoadGen) {
                isLoadingSynthStudio = false;
            }
        }
    }

    function openSynthStudio() {
        for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
        if (studioController) {
            const curView = musicController.getView();
            if (!hasOpenedSynthStudio && !studioController.getView().dirty && curView.localCueDirty && curView.localCuePattern) {
                studioController.loadProject(
                    upgradeV1ToV2(curView.localCuePattern, studioController.getProject().id),
                    false
                );
            }
            hasOpenedSynthStudio = true;
        }
        musicController.openSynthStudio();
        void ensureSynthStudioLoaded();
    }

    function handleStudioTogglePlay(songMode: boolean) {
        if (!studioController) return;
        const ctrl = studioController;
        audioHub.unlock();
        musicController.toggleStudioPlay(() => {
            lazyPocketGroovebox.startV2(
                ctrl.getProject(),
                ctrl.getView().playingPatternIdx,
                songMode
            );
        });
    }

    let musicView = $state<ClubControllerView>(musicController.getView());
    const synthKeysArmed = $derived(
        musicView.uiMode === "synth_dock" || musicView.uiMode === "synth_studio"
    );

    $effect(() => {
        if (synthKeysArmed) {
            voiceManager?.stopTransmitting();
        }
    });

    function autoMinimizeSynthIfOpen() {
        if (musicView.uiMode === "synth_dock" || musicView.uiMode === "synth_studio") {
            musicController.minimizeSynth();
        }
    }

    function ensureWorldMusicStarted() {
        musicController.ensureWorldMusicStarted(
            currentZone !== "casino" ? currentTrackId : undefined
        );
    }

    let canvasElement: HTMLCanvasElement | null = $state(null);
    let canvasWrapperElement: HTMLDivElement | null = $state(null);
    let containerElement: HTMLDivElement | null = $state(null);
    let isDancingState = $state(false);
    let lastDeltaSec = 1 / 60;
    const ZOOM_PRESETS = [0.75, 1.0, 1.25, 1.5] as const;

    // Lazy-loaded Museum Studio Modal (3,657 lines split out until needed)
    // S7: Dynamic-imported 96 KB Museum engine (loaded only on Museum zone entry or Studio open)
    type MuseumArtModule = typeof import("$lib/game/activities/museumArt");
    let museumArtMod: MuseumArtModule | null = null;
    let museumArtModPromise: Promise<MuseumArtModule> | null = null;
    function loadMuseumArtMod(): Promise<MuseumArtModule> {
        if (museumArtMod) return Promise.resolve(museumArtMod);
        if (!museumArtModPromise) {
            museumArtModPromise = import("$lib/game/activities/museumArt")
                .then((mod) => {
                    museumArtMod = mod;
                    return mod;
                })
                .catch((err) => {
                    museumArtModPromise = null;
                    throw err;
                });
        }
        return museumArtModPromise;
    }

    // S7: Lazy-loaded modal components (Arcade, Club Deck, shared PocketSynthDock for mini + dock)
    let ArcadeCabinetsModalComp = $state<typeof import("./ArcadeCabinetsModal.svelte").default | null>(null);
    let isLoadingArcadeModal = false;
    async function ensureArcadeModalLoaded() {
        if (ArcadeCabinetsModalComp || isLoadingArcadeModal) return;
        isLoadingArcadeModal = true;
        try {
            const mod = await import("./ArcadeCabinetsModal.svelte");
            ArcadeCabinetsModalComp = mod.default;
        } finally {
            isLoadingArcadeModal = false;
        }
    }

    let ClubDeckModalComp = $state<typeof import("./ClubDeckModal.svelte").default | null>(null);
    let isLoadingClubDeckModal = false;
    async function ensureClubDeckModalLoaded() {
        if (ClubDeckModalComp || isLoadingClubDeckModal) return;
        isLoadingClubDeckModal = true;
        try {
            const mod = await import("./ClubDeckModal.svelte");
            ClubDeckModalComp = mod.default;
        } finally {
            isLoadingClubDeckModal = false;
        }
    }

    let PocketSynthDockComp = $state<typeof import("./PocketSynthDock.svelte").default | null>(null);
    let isLoadingPocketSynthDock = false;
    async function ensurePocketSynthDockLoaded() {
        if (PocketSynthDockComp || isLoadingPocketSynthDock) return;
        isLoadingPocketSynthDock = true;
        try {
            const [mod] = await Promise.all([
                import("./PocketSynthDock.svelte"),
                lazyPocketGroovebox.preload()
            ]);
            PocketSynthDockComp = mod.default;
        } finally {
            isLoadingPocketSynthDock = false;
        }
    }

    let MuseumStudioModalComp = $state<any>(null);
    let isLoadingMuseumModal = $state(false);
    async function ensureMuseumModalLoaded() {
        if (MuseumStudioModalComp || isLoadingMuseumModal) return;
        isLoadingMuseumModal = true;
        try {
            const [mod] = await Promise.all([
                import("./MuseumStudioModal.svelte"),
                loadMuseumArtMod()
            ]);
            MuseumStudioModalComp = mod.default;
        } finally {
            isLoadingMuseumModal = false;
        }
    }

    // S7: Per-stage lazy-loaded First-Person Casino Suite Modal & 6 Game Stages
    let CasinoStageModalComp = $state<any>(null);
    let RocketCrashStageComp = $state<any>(null);
    let GoldenSlotsStageComp = $state<any>(null);
    let MemeRouletteStageComp = $state<any>(null);
    let BlackjackStageComp = $state<any>(null);
    let CyberMinesStageComp = $state<any>(null);
    let CrapsDuelStageComp = $state<any>(null);
    const loadingCasinoStages = new Set<string>();

    async function ensureCasinoStageLoaded(game: CasinoGameId) {
        const tasks: Promise<void>[] = [];
        if (!CasinoStageModalComp && !loadingCasinoStages.has("modal")) {
            loadingCasinoStages.add("modal");
            tasks.push(
                import("./casino/CasinoStageModal.svelte")
                    .then((m) => {
                        CasinoStageModalComp = m.default;
                    })
                    .finally(() => loadingCasinoStages.delete("modal"))
            );
        }
        if (!loadingCasinoStages.has(game)) {
            if (game === "crash" && !RocketCrashStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/RocketCrashStage.svelte")
                        .then((m) => {
                            RocketCrashStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            } else if (game === "slots" && !GoldenSlotsStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/GoldenSlotsStage.svelte")
                        .then((m) => {
                            GoldenSlotsStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            } else if (game === "roulette" && !MemeRouletteStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/MemeRouletteStage.svelte")
                        .then((m) => {
                            MemeRouletteStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            } else if (game === "blackjack" && !BlackjackStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/BlackjackStage.svelte")
                        .then((m) => {
                            BlackjackStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            } else if (game === "mines" && !CyberMinesStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/CyberMinesStage.svelte")
                        .then((m) => {
                            CyberMinesStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            } else if (game === "dice" && !CrapsDuelStageComp) {
                loadingCasinoStages.add(game);
                tasks.push(
                    import("./casino/CrapsDuelStage.svelte")
                        .then((m) => {
                            CrapsDuelStageComp = m.default;
                        })
                        .finally(() => loadingCasinoStages.delete(game))
                );
            }
        }
        if (tasks.length > 0) await Promise.all(tasks);
    }

    // S7: Per-stage lazy-loaded Sakura Park Stage Modal & 4 Stations (never pulls 70KB Dojo on Wish Shrine!)
    let ParkStageModalComp = $state<any>(null);
    let WishShrineStageComp = $state<any>(null);
    let BonfireDebatesStageComp = $state<any>(null);
    let SakuraDojoStageComp = $state<any>(null);
    let KoiDerbyStageComp = $state<any>(null);
    const loadingParkStages = new Set<string>();

    async function ensureParkStageLoaded(station: ParkStationId) {
        const tasks: Promise<void>[] = [];
        if (!ParkStageModalComp && !loadingParkStages.has("modal")) {
            loadingParkStages.add("modal");
            tasks.push(
                import("./park/ParkStageModal.svelte")
                    .then((m) => {
                        ParkStageModalComp = m.default;
                    })
                    .finally(() => loadingParkStages.delete("modal"))
            );
        }
        if (!loadingParkStages.has(station)) {
            if (station === "wishes" && !WishShrineStageComp) {
                loadingParkStages.add(station);
                tasks.push(
                    import("./park/WishShrineStage.svelte")
                        .then((m) => {
                            WishShrineStageComp = m.default;
                        })
                        .finally(() => loadingParkStages.delete(station))
                );
            } else if (station === "debates" && !BonfireDebatesStageComp) {
                loadingParkStages.add(station);
                tasks.push(
                    import("./park/BonfireDebatesStage.svelte")
                        .then((m) => {
                            BonfireDebatesStageComp = m.default;
                        })
                        .finally(() => loadingParkStages.delete(station))
                );
            } else if (station === "dojo" && !SakuraDojoStageComp) {
                loadingParkStages.add(station);
                tasks.push(
                    import("./park/SakuraDojoStage.svelte")
                        .then((m) => {
                            SakuraDojoStageComp = m.default;
                        })
                        .finally(() => loadingParkStages.delete(station))
                );
            } else if (station === "derby" && !KoiDerbyStageComp) {
                loadingParkStages.add(station);
                tasks.push(
                    import("./park/KoiDerbyStage.svelte")
                        .then((m) => {
                            KoiDerbyStageComp = m.default;
                        })
                        .finally(() => loadingParkStages.delete(station))
                );
            }
        }
        if (tasks.length > 0) await Promise.all(tasks);
    }

    // R5: Memoized compact avatar URL so 60Hz renderScene & diceManager never re-encode traits every frame
    const localCompactAvatarUrl = $derived(
        toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)
    );

    // Activity, Floor Cache & Sound Managers
    let networkManager = $state<WorldNetworkManager | null>(null);
    let voiceManager: ProximityVoiceManager | null = null;
    const synth = new RetroSynthesizer();
    const diceManager = new DiceDuelManager();
    const rouletteManager = new RouletteGameManager();
    // Single-active-zone floor cache (evicts previous zone backing canvas on switch -> -66% peak VRAM!)
    const activeFloorCache = new StaticFloorCache();

    // Non-Reactive 60 FPS Simulation Container (zero Svelte DOM reconciliations while walking!)
    const sim = new WorldSimulation();
    let zoneCounts = $state<{ casino: number; forest: number; museum: number }>({
        casino: 1,
        forest: 0,
        museum: 0
    });
    let showAtlasModal = $state(false);
    let districtRibbonText = $state("");
    let districtRibbonTimer: number | null = null;
    let lastVoiceReconcileMs = 0;

    // Active World Zone ('casino' | 'forest' | 'museum') — discrete snapshot synced from sim
    let currentZone = $state<WorldZone>("casino");

    // Svelte 5 Reactivity Version Counters
    let diceTick = $state(0);
    let rouletteTick = $state(0);

    // Local Player Identity & Discrete Social State (hot coords live on `sim`!)
    let isWorldMounted = $state(false);
    let activeSessionUserId = $state("");
    let isLoggingInWithX = $state(false);
    let myId = $state("");
    let myUsername = $state("");
    let currentDanceIndex = $state(0);
    let isSpeaking = $state(false);
    let speechBubble = $state<{ text: string; expiresAt: number } | undefined>(undefined);
    let currentEmote = $state<{ icon: string; expiresAt: number } | undefined>(undefined);
    let hasVaultCrown = $state(false);
    let hasHighRollerCrown = $state(false);

    function showDistrictRibbon(name: string) {
        districtRibbonText = name;
        if (districtRibbonTimer) clearTimeout(districtRibbonTimer);
        districtRibbonTimer = window.setTimeout(() => {
            districtRibbonText = "";
        }, 2100);
    }

    function refreshZoneCounts() {
        if (networkManager) {
            zoneCounts = networkManager.getZonePlayerCounts(sim.zone);
        } else {
            zoneCounts = {
                casino: sim.zone === "casino" ? 1 : 0,
                forest: sim.zone === "forest" ? 1 : 0,
                museum: sim.zone === "museum" ? 1 : 0
            };
        }
    }

    function requireXAuth(reason?: string): boolean {
        if ($userProfile) return true;
        authModalReason.set(
            reason ||
                "Sign in with 𝕏 to join live players, chat, save your $UWU balance, and play stations."
        );
        showAuthModal.set(true);
        return false;
    }

    // Economy, Balances, Wins/Losses & 24h Daily Reward State
    let chips = $state(2500);
    let myWins = $state(0);
    let myLosses = $state(0);
    let myNetProfit = $state(0);
    let myHighScore = $state(0);
    let lastDailyClaimIso = $state<string | null>(null);
    let dailyStatus = $state({ canClaim: true, remainingMs: 0, formattedRemaining: "Ready!" });
    let dailyClockInterval: number | null = null;

    let selectedWager = $state(100);
    const WAGER_OPTIONS = [50, 100, 250, 500];

    // Leaderboard & P2P Transfer Modal State
    let showLeaderboardModal = $state(false);
    let leaderboardSortBy = $state<"chips" | "wins" | "profit">("chips");
    let leaderboardRows = $state<PlayerEconomyStats[]>([]);
    let isLoadingLeaderboard = $state(false);

    let showTransferModal = $state(false);
    let transferRecipient = $state("");
    let transferAmount = $state(100);
    let transferNote = $state("");
    let transferError = $state("");
    let isSendingTransfer = $state(false);

    // Transparent Unicorn House Dealer Avatar Data URL
    let dealerAvatarSrc = $state("/traits/body/classic.png");

    // Camera Zoom & Viewport (hot cameraX/cameraY live on `sim`!)
    let cameraZoom = $state(1.0);
    let canvasWidth = $state(860);
    let canvasHeight = $state(580);
    let resizeObserver: ResizeObserver | null = null;
    let lastProximityCheckMs = 0;
    let lastProxX = -999;
    let lastProxY = -999;

    // UI & Status
    let onlineCount = $state(1);
    let currentZoneName = $state(ZONE_META.casino.name);
    let nearbyPrompt = $state("");
    let chatInput = $state("");
    let chatInputEl: HTMLInputElement | null = $state(null);
    let isChatFocused = $state(false);
    let recentChatLog = $state<Array<{ user: string; text: string; ts: number }>>([]);
    let isMusicPlaying = $state(true);
    let currentTrackId = $state(5); // Start on Ibiza Terrace Deep Organ Groove
    let activeDjUser = $state("Club Neon");
    let clubHype = $state(24);
    let clubTrackQueue = $state<number[]>([]);
    let neonDropEndsAt = $state(0);
    let djFilterNorm = $state(0);
    let djTempoRatio = $state(1);
    let lastClubShockwaveMs = 0;
    let clubFloatingReacts: Array<{ x: number; y: number; emoji: string; bornMs: number }> = [];
    let isMuted = $state(false);
    let hasMicPermission = $state(false);
    let statusNotice = $state("");
    let noticeTimeout: number | null = null;

    // Modals & HUD Popovers
    let showGuideModal = $state(false);
    let showGraffitiModal = $state(false);
    let showDJModal = $state(false);
    let showArcadeModal = $state(false);
    let showHubMenu = $state(false);
    let showAudioMenu = $state(false);
    let showEmoteMenu = $state(false);
    let showMuseumModal = $state(false);
    let museumModalTab = $state<"inspect" | "studio" | "vault" | "queue">("inspect");
    let activeMuseumSpot = $state(1);
    let museumState = $state<MuseumStateSnapshot>(createEmptyMuseumState());

    // Persistent Offscreen Graffiti Canvas (48x32)
    let persistentGraffitiCanvas: HTMLCanvasElement | null = null;
    let persistentGraffitiCtx: CanvasRenderingContext2D | null = null;
    let defaultGraffitiDataUrl = "";
    let isGraffitiReady = false;
    let hasLiveGraffitiState = false;
    let graffitiSnapshotSeq = 0;
    let isApplyingGraffitiSnapshot = false;
    let pendingGraffitiPixelsDuringDecode: Array<{ x: number; y: number; color: string; brush: number }> = [];
    let graffitiReplyTimer: number | null = null;
    let lastLocalGraffitiPaintMs = 0;
    let graffitiCachedRect: DOMRect | null = null;
    let lastPaintedGraffitiKey = "";
    let graffitiBatchQueue: Array<{ x: number; y: number; color: string; brush: number }> = [];
    let graffitiBatchTimer: number | null = null;
    let graffitiCanvas: HTMLCanvasElement | null = $state(null);
    let graffitiCtx: CanvasRenderingContext2D | null = null;
    let selectedGraffitiColor = $state("#00ffff");
    let graffitiBrushSize = $state(1);
    let isGraffitiPainting = false;
    let graffitiSaveTimeout: number | null = null;

    // Active Proximity Game Station (Strictly ONE station active at a time)
    let activeStation = $state<ActiveStationId>("none");
    let isSeatedAtDiceTable = $state(false);
    let myDiceSeatIndex = $state(-1);
    let amIReady = $state(false);
    let activeDiceWager = $state(100);
    let hasPendingReadyEscrow = $state(false);
    const settledDiceMatchIds = new Set<string>();

    // Reactive Svelte 5 Mirrors for Craps Dice Duel
    let dicePhaseState = $state<DiceGamePhase>("idle");
    let diceModeState = $state<"solo_dealer" | "pvp">("solo_dealer");
    let diceRoundState = $state(0);
    let diceTurnIndexState = $state(0);
    let diceActiveRollerIdState = $state<string | null>(null);
    let diceLastRollerIdState = $state<string | null>(null);
    let diceLastSummaryState = $state<string>(diceManager.lastRollSummary);
    let dicePotAmountState = $state(180);
    let diceScoresState = $state<PlayerScore[]>([]);
    let diceWinnerIdState = $state<string | null>(null);
    let diceWinnerIdsState = $state<string[]>([]);
    let diceWinnerNameState = $state<string | null>(null);
    let diceSeatsState = $state<DiceSeat[]>([...diceManager.seats]);
    let isDiceShaking = $state(false);
    let rollingAnimDice = $state<[number, number, number, number]>([6, 6, 5, 5]);

    // Reactive Svelte 5 Mirrors for Meme Roulette
    let activeRouletteBet = $state<string>("pepe");
    let lockedRouletteBetId = $state<string | null>(null);
    let lockedRouletteWager = $state(0);
    let rouletteSpinningState = $state(false);
    let rouletteCountdownState = $state(12);
    let rouletteHistoryState = $state<RouletteSector[]>([]);
    let rouletteAngleState = $state(0);
    let rouletteLastWinner = $state<RouletteSector | null>(null);
    let rouletteOutcomeSeq = 0;
    let rouletteLastOutcome = $state<{
        seq: number;
        hadBet: boolean;
        won: boolean;
        payout: number;
        winner: RouletteSector;
    } | null>(null);

    // --- CYBER BLACKJACK 21 STATE ---
    interface PlayingCard {
        rank: string;
        suit: string;
        value: number;
    }
    let bjPhase = $state<"betting" | "player" | "dealer" | "done">("betting");
    let bjPlayerHand = $state<PlayingCard[]>([]);
    let bjDealerHand = $state<PlayingCard[]>([]);
    let bjMessage = $state("Place your wager and deal!");
    let bjCurrentBet = $state(100);
    let bjRoundSeq = 0;
    let bjDealerTimers: number[] = [];

    // --- GOLDEN UWU SLOTS STATE ---
    const SLOT_REEL_STRIP = [
        "💀", "💀", "💀", "💀", "💀", "💀", "💀",
        "🍒", "🍒", "🍒", "🍒", "🍒",
        "🐸", "🐸", "🐸", "🐸",
        "🚀", "🚀", "🚀",
        "💎",
        "🦄"
    ];
    let slotReels = $state<[string, string, string]>(["🍒", "🐸", "🚀"]);
    let isSlotSpinning = $state(false);
    let slotMessage = $state("Pull the lever to spin!");
    let slotSpinSeq = 0;
    let settledSlotSpinSeq = 0;
    let slotFallbackTimer: number | null = null;
    let activeSlotSpin = $state<{ seq: number; bet: number; reels: [string, string, string] } | null>(null);

    // --- ROCKET CRASH MULTIPLIER STATE ---
    let crashPhase = $state<"idle" | "flying" | "crashed" | "cashed_out">("idle");
    let crashMultiplier = $state(1.0);
    let crashTargetPoint = 1.0;
    let crashBetAmount = $state(100);
    let crashMessage = $state("Cash out before the rocket explodes!");
    let crashTimerId: number | null = null;
    let crashHistory = $state<number[]>([1.42, 2.85, 1.0, 4.12, 1.18]);
    let crashLastAudioMs = 0;
    let casinoAutoCashout = $state<number | null>(null);

    // First-Person Casino Stage Modal State
    const CASINO_STATION_SET = new Set<string>(["dice", "roulette", "blackjack", "slots", "crash", "mines"]);
    let openCasinoTable = $state<CasinoGameId | null>(null);
    let casinoSpaceTrigger = $state(0);

    function isCasinoStationId(st: string): st is CasinoGameId {
        return CASINO_STATION_SET.has(st);
    }

    const isCasinoRoundLocked = $derived.by(() => {
        if (openCasinoTable === "crash") return crashPhase === "flying";
        if (openCasinoTable === "slots") return isSlotSpinning;
        if (openCasinoTable === "roulette") return rouletteSpinningState;
        if (openCasinoTable === "blackjack") return bjPhase === "player" || bjPhase === "dealer";
        if (openCasinoTable === "mines") return minesPhase === "playing";
        if (openCasinoTable === "dice") return dicePhaseState !== "idle" && dicePhaseState !== "finished";
        return false;
    });

    function openCasinoSeat(game: CasinoGameId) {
        if (!requireXAuth("Sign in with 𝕏 to sit at Casino tables and wager $UWU.")) return;
        autoMinimizeSynthIfOpen();
        if (!dealerAvatarSrc) dealerAvatarSrc = getTransparentDealerDataUrl();
        void ensureCasinoStageLoaded(game);
        openCasinoTable = game;
        sim.clearWaypoints();
        for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
        casinoAudio.playChipClack(1);
    }

    function closeCasinoSeat() {
        if (openCasinoTable === "crash" && crashPhase === "flying") {
            showToast("🚀 Cash out your rocket before standing up!", 2400);
            return;
        }
        if (openCasinoTable === "slots" && isSlotSpinning) {
            showToast("🎰 Wait for the reels to finish locking!", 1800);
            return;
        }
        openCasinoTable = null;
    }

    // --- SAKURA PARK STAGE MODAL STATE ---
    const PAPER_WISH_COOLDOWN_MS = 20 * 60 * 1000;
    let openParkStation = $state<ParkStationId | null>(null);
    let parkSpaceTrigger = $state(0);
    let parkEscTrigger = $state(0);
    let parkForceForfeitTrigger = $state(0);
    let parkRoundLocked = $state(false);
    let sakuraDebates = $state<BonfireDebateRecord[]>([]);
    let dojoLeaderboard = $state<DojoLeaderboardEntry[]>([]);
    let derbyRecords = $state<KoiDerbyRecord[]>([]);
    let dojoWinStreak = $state(0);
    let lastPaperWishAtMs = $state(0);
    let parkClockNowMs = $state(Date.now());
    let openDojoPvpTables = $state<DojoPvPLobby[]>([]);
    let incomingDojoPvpEvent = $state<{ seq: number; event: DojoPvPEvent } | null>(null);
    let dojoPvpSeq = 0;
    let onlineWorldPlayers = $state<Array<{ id: string; username: string; avatarUrl: string; zone?: string }>>([]);

    function refreshOnlineWorldPlayers() {
        const list = networkManager?.getRemotePlayers() || [];
        onlineWorldPlayers = list.map((p) => ({
            id: p.id,
            username: p.username,
            avatarUrl: p.avatarUrl,
            zone: p.zone
        }));
        refreshZoneCounts();
    }

    const paperCooldownRemainingSec = $derived.by(() => {
        const remMs = lastPaperWishAtMs + PAPER_WISH_COOLDOWN_MS - parkClockNowMs;
        return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
    });

    $effect(() => {
        if (openParkStation !== "wishes") return;
        parkClockNowMs = Date.now();
        const id = window.setInterval(() => {
            parkClockNowMs = Date.now();
        }, 1000);
        return () => window.clearInterval(id);
    });

    function openParkSeat(station: ParkStationId) {
        if (!requireXAuth("Sign in with 𝕏 to join Sakura Park stations & duels.")) return;
        autoMinimizeSynthIfOpen();
        void ensureParkStageLoaded(station);
        openParkStation = station;
        sim.clearWaypoints();
        for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
        casinoAudio.playChipClack(1);
        if (station === "dojo") {
            refreshOnlineWorldPlayers();
            const cutoff = Date.now() - 90000;
            openDojoPvpTables = openDojoPvpTables.filter((t) => t.ts >= cutoff);
        }
        if (zoneLoadState.park === "idle") {
            if (station === "wishes") parkClockNowMs = Date.now();
            ensureParkDataLoaded();
        } else if (station === "wishes") {
            parkClockNowMs = Date.now();
            loadActiveWishLanterns().then((l) => (wishLanterns = l));
        } else if (station === "debates") {
            loadActiveBonfireDebates().then((d) => (sakuraDebates = d));
        } else if (station === "dojo") {
            if (dojoBoardDirty || dojoLeaderboard.length === 0) {
                dojoBoardDirty = false;
                loadDojoLeaderboard().then((b) => (dojoLeaderboard = b));
            }
        } else if (station === "derby") {
            if (derbyRecordsDirty || derbyRecords.length === 0) {
                derbyRecordsDirty = false;
                loadKoiDerbyRecords().then((r) => (derbyRecords = r));
            }
        }
    }

    function closeParkSeat(force = false) {
        if (parkRoundLocked && !force) {
            parkEscTrigger++;
            return;
        }
        openParkStation = null;
        parkRoundLocked = false;
    }

    // --- CYBER MINES 5x5 STATE ---
    let minesBombCount = $state<5 | 8 | 12>(5);
    let minesPhase = $state<"idle" | "playing" | "cashed_out" | "exploded">("idle");
    let minesBetAmount = $state(100);
    let minesBombLocations = $state<number[]>([]);
    let minesRevealed = $state<Array<"hidden" | "gem" | "bomb">>(Array(25).fill("hidden"));
    let minesSafeClicks = $state(0);
    let minesMessage = $state("Uncover glowing gems and cash out anytime!");

    // --- 3-CABINET ANTI-SATURATION ARCADE STATE ---
    let activeArcadeCabinet = $state<ArcadeCabinetId>("snake");
    let arcadeBoards = $state<ArcadeCabinetBoards>(createEmptyCabinetBoards(getDailyPeriodKey()));
    const arcadeChampions = $derived({
        snake: (() => {
            const top = arcadeBoards.daily.snake[0] || arcadeBoards.alltime.snake[0];
            return top ? { username: top.username, avatarUrl: top.avatar_url, score: top.score } : null;
        })(),
        breaker: (() => {
            const top = arcadeBoards.daily.breaker[0] || arcadeBoards.alltime.breaker[0];
            return top ? { username: top.username, avatarUrl: top.avatar_url, score: top.score } : null;
        })(),
        coin: (() => {
            const top = arcadeBoards.daily.coin?.[0] || arcadeBoards.alltime.coin?.[0];
            return top ? { username: top.username, avatarUrl: top.avatar_url, score: top.score } : null;
        })()
    });

    // --- SAKURA PARK / WILD FIREFLY HUNTING, NET CATCHER MINIGAME & 24-HOUR SKY WISH LANTERN SANCTUARY ---
    // (wildFireflies live on non-reactive `sim`!)
    let activeWildFireflyId = $state<number | null>(null);
    let fireflyJarCount = $state(0);

    // Interactive Firefly Net Catcher Minigame State
    let showFireflyCatcherModal = $state(false);
    let catcherPhase = $state<"idle" | "playing" | "won" | "escaped">("idle");
    let catcherHits = $state(0);
    const CATCHER_REQUIRED_HITS = 3;
    let catcherTimeLeft = $state(10);
    let catcherNetPos = $state({ x: 160, y: 105 });
    let catcherSwingCooldownUntil = $state(0);
    let catcherSwingAnimUntil = $state(0);
    let catcherStatusMsg = $state("Move your net over the darting firefly and click / press SPACE to swing!");
    let catcherTarget = $state({
        x: 160,
        y: 95,
        vx: 4.2,
        vy: 3.1,
        isSweetSpot: false,
        nextBurstAt: 0
    });
    let catcherDecoys = $state<Array<{ id: number; x: number; y: number; vx: number; vy: number; icon: string }>>([]);
    let catcherTimerId: number | null = null;
    let catcherCountdownId: number | null = null;

    // 24-Hour Persistent Sky Wish Lanterns State
    let showLanternModal = $state(false);
    let wishLanterns = $state<WishLanternRecord[]>([]);
    let selectedLanternColor = $state<LanternColor>("gold");
    let fireflyWishInput = $state("");
    let isReleasingLantern = $state(false);
    const LANTERN_COLOR_OPTIONS: Array<{ id: LanternColor; label: string; hex: string; border: string }> = [
        { id: "gold", label: "🏮 Amber Gold", hex: "#ffd700", border: "#ff9900" },
        { id: "sakura", label: "🌸 Sakura Pink", hex: "#ff80bf", border: "#ff3399" },
        { id: "cyan", label: "💎 Moonlit Cyan", hex: "#00e5ff", border: "#0099cc" },
        { id: "emerald", label: "🌿 Forest Glow", hex: "#66ff99", border: "#00cc66" },
        { id: "violet", label: "🔮 Mystic Violet", hex: "#cc88ff", border: "#9933ff" }
    ];

    const keysPressed: Record<string, boolean> = {};
    let isJoystickActive = $state(false);
    let joystickOrigin = { x: 0, y: 0 };
    let joystickOffset = $state({ x: 0, y: 0 });

    let animationFrameId: number;
    let lastFrameTime = performance.now();

    const DANCE_MOVES: Array<{ id: DanceMoveType; label: string; icon: string }> = [
        { id: "disco", label: "Disco Hop", icon: "🕺" },
        { id: "spin", label: "Salsa Spin", icon: "💃" },
        { id: "robot", label: "The Robot", icon: "🤖" },
        { id: "wave", label: "Body Wave", icon: "🌊" },
        { id: "windmill", label: "Windmill", icon: "🌀" },
        { id: "headbang", label: "Headbang", icon: "🤘" }
    ];

    const DICE_PIP_ICONS = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
    const DICE_DOT_PATTERNS: Record<number, number[]> = {
        1: [4],
        2: [0, 8],
        3: [0, 4, 8],
        4: [0, 2, 6, 8],
        5: [0, 2, 4, 6, 8],
        6: [0, 2, 3, 5, 6, 8]
    };

    function syncDiceReactiveState() {
        dicePhaseState = diceManager.phase;
        diceModeState = diceManager.mode;
        diceRoundState = diceManager.currentRound;
        diceTurnIndexState = diceManager.currentTurnIndex;
        diceActiveRollerIdState = diceManager.activeRollerId;
        diceLastRollerIdState = diceManager.lastRollerId;
        diceLastSummaryState = diceManager.lastRollSummary;
        dicePotAmountState = diceManager.potAmount || Math.round(selectedWager * 1.8);
        diceScoresState = Array.from(diceManager.scores.values()).map((s) => ({
            ...s,
            currentDice: [...s.currentDice] as [number, number],
            roundRolls: [...s.roundRolls],
            roundDicePairs: (s.roundDicePairs || []).map((pair) => [...pair] as [number, number])
        }));
        diceWinnerIdState = diceManager.winnerId;
        diceWinnerIdsState = [...diceManager.winnerIds];
        diceWinnerNameState = diceManager.winnerName;
        diceSeatsState = diceManager.seats.map((s) => ({ ...s }));
        const idx = diceManager.getSeatedPlayerSeat(myId);
        myDiceSeatIndex = idx;
        isSeatedAtDiceTable = idx !== -1;
        amIReady = idx !== -1 ? diceManager.seats[idx].isReady : false;
        if (diceManager.phase !== "idle" && diceManager.phase !== "finished") {
            hasPendingReadyEscrow = false;
        }
    }

    function settleFinishedDiceDuelIfNeeded() {
        if (diceManager.phase !== "finished" || !diceManager.matchId) return;
        if (settledDiceMatchIds.has(diceManager.matchId)) return;
        settledDiceMatchIds.add(diceManager.matchId);
        hasPendingReadyEscrow = false;

        const amInMatch = diceManager.scores.has(myId);
        if (!amInMatch) return;

        const winnerIds = diceManager.winnerIds.length > 0
            ? diceManager.winnerIds
            : diceManager.winnerId
            ? [diceManager.winnerId]
            : [];

        if (winnerIds.includes(myId)) {
            triggerConfettiCelebration();
            if (openCasinoTable !== "dice") synth.playWinFanfare();
            hasHighRollerCrown = true;
            const pot = diceManager.potAmount || Math.round(activeDiceWager * 1.8);
            const share = Math.round(pot / Math.max(1, winnerIds.length));
            recordGameOutcome(share, "win", share - activeDiceWager);
            if (winnerIds.length > 1) {
                showToast(`🤝 TIE WINNER! You split the pot for +${share} $UWU!`, 7000);
            } else {
                showToast(`👑 YOU WON THE DICE DUEL! Payout: +${share} $UWU!`, 7500);
            }
        } else {
            recordGameOutcome(0, "loss", 0);
            showToast(
                `🎲 ${diceManager.winnerName || "Opponent"} won the Dice Duel (${diceManager.scores.get(diceManager.winnerId || "")?.totalSum || 0} pts)!`,
                5500
            );
        }
    }

    function triggerDiceShakeAnim() {
        isDiceShaking = true;
        let ticks = 0;
        const animTimer = window.setInterval(() => {
            ticks++;
            rollingAnimDice = [
                Math.floor(Math.random() * 6) + 1,
                Math.floor(Math.random() * 6) + 1,
                Math.floor(Math.random() * 6) + 1,
                Math.floor(Math.random() * 6) + 1
            ];
            if (ticks >= 7) {
                clearInterval(animTimer);
                isDiceShaking = false;
                syncDiceReactiveState();
            }
        }, 70);
    }

    function syncRouletteReactiveState() {
        rouletteSpinningState = rouletteManager.isSpinning;
        rouletteCountdownState = rouletteManager.countdownSeconds;
        rouletteHistoryState = [...rouletteManager.history];
        rouletteAngleState = rouletteManager.currentAngle;
        if (rouletteManager.winningSector) {
            rouletteLastWinner = rouletteManager.winningSector;
        }
    }

    $effect(() => {
        if (typeof window === "undefined") return;
        const unsub = musicController.subscribe((view) => {
            musicView = view;
            activeDjUser = view.roomState.djUser;
            clubTrackQueue = view.roomState.trackQueue;
            djFilterNorm = view.roomState.filterNorm;
            djTempoRatio = view.roomState.tempoRatio;
            if (view.zone === "casino" && view.roomState.sourceMode === "deck") {
                currentTrackId = view.roomState.trackId;
            }
            showDJModal = view.uiMode === "deck";
            isMusicPlaying = !view.isMusicMuted;
            if (view.uiMode === "deck") {
                void ensureClubDeckModalLoaded();
            } else if (view.uiMode === "synth_mini" || view.uiMode === "synth_dock") {
                void ensurePocketSynthDockLoaded();
            }
        });
        clubAudio.onBarCompleted = () => {
            musicController.handleBarCompleted();
        };
        const timer = window.setInterval(() => {
            const dropLive = isNeonDropActive(neonDropEndsAt, Date.now());
            let dancers = 0;
            if (currentZone === "casino") {
                if (sim.isDancing && isPointOnDancefloor(sim.x, sim.y)) dancers++;
                const remotes = networkManager?.getRemotePlayers("casino") || [];
                for (const r of remotes) {
                    if (r.isDancing && isPointOnDancefloor(r.x, r.y)) dancers++;
                }
            }
            clubHype = decayHype(clubHype, 1.0, dancers, dropLive);
        }, 1000);
        return () => {
            unsub();
            window.clearInterval(timer);
            clubAudio.onBarCompleted = null;
        };
    });

    function spawnClubFloatEmoji(emoji: string) {
        const dj = CLUB_NEON_BOUNDS.djCenter;
        clubFloatingReacts.push({
            x: dj.x + (Math.random() - 0.5) * 3.6,
            y: dj.y + 1.4 + (Math.random() - 0.5) * 1.1,
            emoji,
            bornMs: performance.now()
        });
        if (clubFloatingReacts.length > 24) {
            clubFloatingReacts = clubFloatingReacts.slice(-24);
        }
    }

    function openDjOrSynthUi(preferSynth = false) {
        if (preferSynth) {
            void ensurePocketSynthDockLoaded();
            musicController.openSynthDock();
        } else {
            void ensureClubDeckModalLoaded();
            musicController.openDeck();
        }
        for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
    }

    function handleClubDropTrack(trackId: number) {
        if (!requireXAuth("Sign in with 𝕏 to drop live tracks at Club Neon.")) return;
        audioHub.unlock();
        audioHub.setMusicMuted(false);
        isMusicPlaying = true;
        currentTrackId = trackId;
        musicController.dropDeckTrack(trackId, true);
        clubHype = applyHypeBoost(clubHype, 6);
        spawnClubFloatEmoji("🪩");
    }

    function handleClubTogglePlay() {
        audioHub.unlock();
        musicController.toggleWorldMusic(
            currentZone !== "casino" ? currentTrackId : undefined
        );
    }

    function handleClubEnqueueTrack(trackId: number) {
        musicController.enqueueDeckTrack(trackId);
    }

    function handleClubRemoveQueuedTrack(idx: number) {
        musicController.removeDeckQueuedTrack(idx);
    }

    function handleClubPlayNextQueued() {
        musicController.playNextQueuedTrack();
    }

    function handleClubTriggerPad(padId: ClubPadId) {
        const def = getClubPadDef(padId);
        clubAudio.triggerPad(padId);
        lastClubShockwaveMs = performance.now();
        clubHype = applyHypeBoost(clubHype, def.hypeBoost);
        spawnClubFloatEmoji(def.icon);
        networkManager?.broadcastClubFx({
            kind: "pad",
            padId,
            user: myUsername,
            ts: Date.now()
        });
    }

    function handleClubVinylScratch() {
        clubAudio.triggerVinylScratch();
        lastClubShockwaveMs = performance.now();
        clubHype = applyHypeBoost(clubHype, 4);
        spawnClubFloatEmoji("💿");
    }

    function handleClubFilterChange(norm: number) {
        musicController.setDeckFilter(norm, djTempoRatio);
    }

    function handleClubTempoChange(ratio: number) {
        musicController.setDeckFilter(djFilterNorm, ratio);
    }

    function handleSynthGoLive() {
        if (!requireXAuth("Sign in with 𝕏 to broadcast PO-98 live to Club Neon.")) return;
        const res =
            musicView.uiMode === "synth_studio" && studioController
                ? musicController.goLiveV2(
                      studioController.getProject(),
                      studioController.getPlayingPatternIdx(),
                      false
                  )
                : musicController.goLive();
        if (!res.ok) {
            if (res.reason === "wrong_zone") {
                showToast("🪩 Head inside the Casino / Club Neon to broadcast live!", 3200);
            }
            return;
        }
        clubHype = applyHypeBoost(clubHype, 8);
        spawnClubFloatEmoji("🎛️");
        showToast(`🎛️ @${myUsername} is LIVE on PO-98 at Club Neon!`, 4000);
    }

    function handleTriggerNeonDrop() {
        if (!requireXAuth("Sign in with 𝕏 to launch a Club Neon Drop.")) return;
        if (isNeonDropActive(neonDropEndsAt)) return;
        if (chips < NEON_DROP_COST) {
            showToast(`💸 Need ${NEON_DROP_COST} $UWU to unleash a Neon Drop!`, 3000);
            return;
        }
        recordGameOutcome(-NEON_DROP_COST, "neutral", 0);
        neonDropEndsAt = Date.now() + NEON_DROP_DURATION_MS;
        clubHype = 100;
        activeDjUser = myUsername || activeDjUser;
        lastClubShockwaveMs = performance.now();
        clubAudio.triggerPad("drop");
        triggerConfettiCelebration();
        spawnClubFloatEmoji("⚡");
        showToast(`⚡ @${myUsername} unleashed a 15s NEON DROP at Club Neon!`, 5000);
        networkManager?.broadcastClubFx({
            kind: "neon_drop",
            user: myUsername,
            trackId: currentTrackId,
            durationMs: NEON_DROP_DURATION_MS,
            ts: Date.now()
        });
    }

    function handleClubSendHype() {
        const emoji = CLUB_HYPE_EMOJIS[Math.floor(Math.random() * CLUB_HYPE_EMOJIS.length)];
        clubHype = applyHypeBoost(clubHype, 7);
        spawnClubFloatEmoji(emoji);
        networkManager?.broadcastClubFx({
            kind: "hype",
            user: myUsername,
            emoji,
            ts: Date.now()
        });
    }

    async function handleClubTipDj() {
        if (!requireXAuth("Sign in with 𝕏 to tip the DJ.")) return;
        const target = activeDjUser.replace(/^@/, "").toLowerCase();
        if (!target || target === myUsername.replace(/^@/, "").toLowerCase()) return;
        if (chips < DJ_TIP_AMOUNT) {
            showToast(`💸 Need ${DJ_TIP_AMOUNT} $UWU to tip @${target}!`, 3000);
            return;
        }
        const res = await executeUwuTransfer(
            buildMyEconomySnapshot(),
            target,
            DJ_TIP_AMOUNT,
            "Club Neon DJ Tip 🪩"
        );
        if (!res.ok) {
            showToast(res.error || "Could not send DJ tip.", 3200);
            return;
        }
        chips = Math.max(0, Math.round(res.newBalance));
        if (res.record) networkManager?.broadcastUwuTransfer(res.record);
        showToast(`💸 Tipped @${target} ${DJ_TIP_AMOUNT} $UWU for the set!`, 4000);
        handleClubSendHype();
    }

    function showToast(msg: string, duration = 4500) {
        statusNotice = msg;
        if (noticeTimeout) clearTimeout(noticeTimeout);
        noticeTimeout = window.setTimeout(() => {
            statusNotice = "";
        }, duration);
    }

    function buildMyEconomySnapshot(): PlayerEconomyStats {
        return {
            user_id: myId,
            x_username: myUsername.replace(/^@/, "").toLowerCase(),
            display_name: $userProfile?.x_display_name || myUsername,
            avatar_url: localCompactAvatarUrl,
            chips,
            wins: myWins,
            losses: myLosses,
            net_profit: myNetProfit,
            high_score: myHighScore,
            last_daily_claim: lastDailyClaimIso,
            updated_at: new Date().toISOString(),
            isOnline: true
        };
    }

    let soloOutcomeSeq = 0;

    function recordGameOutcome(chipDelta: number, outcome: "win" | "loss" | "neutral", scoreEarned = 0) {
        chips = Math.max(0, Math.round(chips + chipDelta));
        myNetProfit = Math.round(myNetProfit + chipDelta);
        if (outcome === "win") {
            myWins++;
        } else if (outcome === "loss") {
            myLosses++;
        }
        const bestCandidate = Math.max(scoreEarned, chipDelta > 0 ? chipDelta : 0);
        if (bestCandidate > myHighScore) {
            myHighScore = Math.round(bestCandidate);
        }
        const snap = buildMyEconomySnapshot();
        const seq = ++soloOutcomeSeq;
        networkManager?.broadcastStats(snap);
        recordSoloOutcomeRpc(snap, chipDelta, outcome, bestCandidate).then((res) => {
            if (!res?.ok || res.usedFallback || seq !== soloOutcomeSeq) return;
            chips = res.stats.chips;
            myWins = res.stats.wins;
            myLosses = res.stats.losses;
            myNetProfit = res.stats.net_profit;
            myHighScore = res.stats.high_score;
        });
    }

    function refreshDailyRewardStatus() {
        dailyStatus = getDailyRewardStatus(lastDailyClaimIso);
        const url = getTransparentDealerDataUrl();
        if (url) dealerAvatarSrc = url;
    }

    async function claimDailyReward() {
        if (!requireXAuth("Sign in with 𝕏 to claim your daily 1,000 $UWU reward.")) return;
        refreshDailyRewardStatus();
        if (!dailyStatus.canClaim) {
            showToast(`⏳ Daily Reward (+1,000 $UWU) resets in ${dailyStatus.formattedRemaining}!`, 4000);
            return;
        }
        const res = await claimDailyRewardRpc(chips);
        if (!res.ok) {
            if (res.lastDailyClaim) {
                lastDailyClaimIso = res.lastDailyClaim;
                refreshDailyRewardStatus();
            }
            showToast(res.error || "⏳ Daily Reward is not ready yet.", 4000);
            return;
        }
        synth.playWinFanfare();
        triggerConfettiCelebration();
        lastDailyClaimIso = res.lastDailyClaim || new Date().toISOString();
        chips = res.newBalance;
        refreshDailyRewardStatus();

        const snap = buildMyEconomySnapshot();
        if (res.usedFallback) {
            syncPlayerStatsToSupabase(snap);
        }
        networkManager?.broadcastStats(snap);
        showToast(`🎁 Claimed Daily Reward: +${DAILY_REWARD_AMOUNT.toLocaleString()} $UWU Chips!`, 5000);
    }

    async function openLeaderboard() {
        showLeaderboardModal = true;
        isLoadingLeaderboard = true;
        const snap = buildMyEconomySnapshot();
        const peers = networkManager?.getOnlinePeerEconomyStats() || [];
        leaderboardRows = await fetchLeaderboard(snap, peers);
        isLoadingLeaderboard = false;
    }

    const sortedLeaderboard = $derived.by(() => {
        const copy = [...leaderboardRows];
        if (leaderboardSortBy === "wins") {
            copy.sort((a, b) => b.wins - a.wins || b.chips - a.chips);
        } else if (leaderboardSortBy === "profit") {
            copy.sort((a, b) => b.net_profit - a.net_profit || b.chips - a.chips);
        } else {
            copy.sort((a, b) => b.chips - a.chips || b.wins - a.wins);
        }
        return copy;
    });

    function openSendUwuModal(prefillUsername = "") {
        if (!requireXAuth("Sign in with 𝕏 to tip $UWU chips to other players.")) return;
        transferRecipient = prefillUsername ? prefillUsername.replace(/^@/, "") : "";
        transferAmount = 100;
        transferNote = "";
        transferError = "";
        showTransferModal = true;
    }

    async function handleSendUwuSubmit() {
        if (isSendingTransfer) return;
        transferError = "";
        isSendingTransfer = true;

        const snap = buildMyEconomySnapshot();
        const res = await executeUwuTransfer(snap, transferRecipient, transferAmount, transferNote);
        isSendingTransfer = false;

        if (!res.ok || !res.record) {
            transferError = res.error || "Failed to send $UWU.";
            return;
        }

        chips = res.newBalance;
        const updatedSnap = buildMyEconomySnapshot();
        // transfer_uwu_chips already updated Postgres atomically; never clobber concurrent incoming transfers with a full-row UPSERT!
        saveLocalPlayerStats(updatedSnap);
        networkManager?.broadcastStats(updatedSnap);
        networkManager?.broadcastUwuTransfer(res.record);

        synth.playWinFanfare();
        showTransferModal = false;
        showToast(
            `💸 Sent ${res.record.amount.toLocaleString()} $UWU to @${res.record.recipient_username}${res.record.note ? ` ("${res.record.note}")` : ""}!`,
            5500
        );

        if (showLeaderboardModal) {
            openLeaderboard();
        }
    }

    async function handleWorldXLogin(flow: "oauth1" | "authorize" | "force" | "oauth2" = "oauth1") {
        isLoggingInWithX = true;
        const res = await loginWithX(flow);
        isLoggingInWithX = false;
        if (!res.ok) {
            openGlobalXAuthModal();
        }
    }

    function openGlobalXAuthModal() {
        authModalReason.set(
            "Sign in with 𝕏 to enter UwU World MMO, save your $UWU balance, and paint on the Global Graffiti Wall."
        );
        showAuthModal.set(true);
    }

    function stopAuthenticatedWorldSession() {
        musicController.closeUi();
        musicController.releaseLease();
        musicController.setNetwork(null);
        musicController.setIdentity("", "guest", true);
        activeSessionUserId = "";
        myId = "";
        myUsername = "";
        lastSyncedAvatarUrl = "";
        voiceManager?.destroy();
        voiceManager = null;
        networkManager?.destroy();
        networkManager = null;
    }

    let hasLoadedInitialWorldData = false;
    const zoneLoadState: { park: "idle" | "loading" | "loaded"; museum: "idle" | "loading" | "loaded" } = {
        park: "idle",
        museum: "idle"
    };
    let pendingParkEvents: any[] = [];
    let pendingMuseumEvents: any[] = [];
    let museumLoadedForUser = "";

    function applyParkForestEvent(payload: any) {
        if (!payload) return;
        if (payload.kind === "firefly_wish") {
            if (payload.lantern) {
                const exists = wishLanterns.some((l) => l.id === payload.lantern.id);
                if (!exists) {
                    wishLanterns = [payload.lantern, ...wishLanterns].slice(0, 50);
                }
            }
        } else if (payload.kind === "lantern_glow") {
            if (payload.lanternId && payload.user) {
                const u = String(payload.user).replace(/^@/, "").toLowerCase();
                wishLanterns = wishLanterns.map((l) => {
                    if (l.id !== payload.lanternId) return l;
                    const has = l.likes.includes(u);
                    return {
                        ...l,
                        likes: has ? l.likes.filter((x) => x !== u) : [...l.likes, u]
                    };
                });
            }
        } else if (payload.kind === "lantern_tip") {
            if (payload.lanternId && payload.amount) {
                wishLanterns = wishLanterns.map((l) =>
                    l.id === payload.lanternId
                        ? { ...l, tips_total: (l.tips_total || 0) + Number(payload.amount || 0) }
                        : l
                );
            }
        } else if (payload.kind === "debate_update") {
            if (Array.isArray(payload.debates)) {
                sakuraDebates = payload.debates;
            } else if (payload.debate?.id) {
                const idx = sakuraDebates.findIndex((d) => d.id === payload.debate.id);
                sakuraDebates =
                    idx === -1
                        ? [payload.debate, ...sakuraDebates]
                        : sakuraDebates.map((d, i) => (i === idx ? payload.debate : d));
            } else {
                loadActiveBonfireDebates().then((d) => (sakuraDebates = d));
            }
        } else if (payload.kind === "dojo_win") {
            dojoBoardDirty = true;
        } else if (payload.kind === "koi_derby_win") {
            derbyRecordsDirty = true;
        }
    }

    function ensureParkDataLoaded() {
        if (zoneLoadState.park !== "idle") return;
        zoneLoadState.park = "loading";
        loadAllParkDataBatched()
            .then((park) => {
                wishLanterns = park.wishLanterns;
                sakuraDebates = park.sakuraDebates;
                dojoLeaderboard = park.dojoLeaderboard;
                derbyRecords = park.derbyRecords;
                dojoBoardDirty = false;
                derbyRecordsDirty = false;
                zoneLoadState.park = "loaded";
                if (pendingParkEvents.length > 0) {
                    const queued = pendingParkEvents.splice(0, pendingParkEvents.length);
                    for (const ev of queued) {
                        applyParkForestEvent(ev);
                    }
                }
            })
            .catch(() => {
                zoneLoadState.park = "idle";
                pendingParkEvents = [];
            });
    }

    function ensureMuseumDataLoaded(username = myUsername, forceRefresh = false) {
        if (zoneLoadState.museum === "loading") return;
        if (!forceRefresh && zoneLoadState.museum === "loaded") {
            if (username && museumLoadedForUser !== username && museumArtMod) {
                museumLoadedForUser = username;
                const personalVault = museumArtMod.loadLocalPersonalVault(username);
                if (Object.keys(personalVault).length > 0) {
                    museumState = museumArtMod.mergeMuseumSnapshots(museumState, {
                        spots: {},
                        pendingQueue: [],
                        artworksById: personalVault
                    });
                }
            }
            return;
        }
        zoneLoadState.museum = "loading";
        const requestedUser = username || myUsername || "";
        loadMuseumArtMod()
            .then(async (m) => {
                const mState = await m.loadMuseumState(requestedUser);
                let nextState = mState;
                // Guard against auth-session race: merge authenticated personal vault if auth completed while loading
                const activeUser = myUsername || requestedUser;
                if (activeUser && activeUser !== requestedUser) {
                    const personalVault = m.loadLocalPersonalVault(activeUser);
                    if (Object.keys(personalVault).length > 0) {
                        nextState = m.mergeMuseumSnapshots(nextState, {
                            spots: {},
                            pendingQueue: [],
                            artworksById: personalVault
                        });
                    }
                }
                museumLoadedForUser = activeUser;
                museumState = nextState;
                zoneLoadState.museum = "loaded";
                if (pendingMuseumEvents.length > 0) {
                    const queued = pendingMuseumEvents.splice(0, pendingMuseumEvents.length);
                    for (const ev of queued) {
                        museumState = m.applyMuseumDeltaEvent(museumState, ev);
                    }
                }
            })
            .catch(() => {
                zoneLoadState.museum = "idle";
                pendingMuseumEvents = [];
            });
    }

    function ensureInitialWorldDataLoaded(username = "") {
        if (hasLoadedInitialWorldData) {
            if (username && zoneLoadState.museum === "loaded" && museumLoadedForUser !== username && museumArtMod) {
                museumLoadedForUser = username;
                const personalVault = museumArtMod.loadLocalPersonalVault(username);
                if (Object.keys(personalVault).length > 0) {
                    museumState = museumArtMod.mergeMuseumSnapshots(museumState, {
                        spots: {},
                        pendingQueue: [],
                        artworksById: personalVault
                    });
                }
            }
            return;
        }
        hasLoadedInitialWorldData = true;
        initPersistentGraffitiCanvas();

        // Instant frame-1 cached wall while authoritative Supabase row refreshes in background
        const cachedWall = readCachedLocalGraffitiWall();
        if (cachedWall) {
            applyGraffitiDataUrl(cachedWall, true);
        }

        // B4 + B6-sql: 2-query Casino boot ONLY (graffiti + top-1 arcade champions without 1.5KB ghost payloads)
        loadSavedGraffitiWall().then((savedDataUrl) => {
            if (savedDataUrl) {
                applyGraffitiDataUrl(savedDataUrl, true);
            }
        });
        loadCabinetBoards(getDailyPeriodKey(), 1, false).then((boards) => {
            arcadeBoards = boards;
        });

        if (currentZone === "forest") {
            ensureParkDataLoaded();
        } else if (currentZone === "museum") {
            ensureMuseumDataLoaded(username);
        }
    }

    function startAuthenticatedWorldSession(profile: UserProfile) {
        if (!profile?.id || !profile?.x_username) return;
        if (activeSessionUserId === profile.id && networkManager) return;

        // Clean up any previous session
        voiceManager?.destroy();
        networkManager?.destroy();

        activeSessionUserId = profile.id;
        myId = profile.id;
        myUsername = profile.x_username.replace(/^@/, "");
        const avatarUrl = toCompactAvatarUrl(profile.avatar_url, profile.avatar_traits);

        ensureInitialWorldDataLoaded(myUsername);
        try {
            const savedJar = localStorage.getItem(`pfpuwu_firefly_jar_${myUsername.toLowerCase()}`);
            if (savedJar !== null) {
                fireflyJarCount = Math.max(0, parseInt(savedJar, 10) || 0);
            }
            const savedWishTs = localStorage.getItem(`pfpuwu_last_paper_wish_${myUsername.toLowerCase()}`);
            if (savedWishTs !== null) {
                lastPaperWishAtMs = Math.max(0, parseInt(savedWishTs, 10) || 0);
            }
        } catch {}

        loadOrInitPlayerStats(myId, myUsername, avatarUrl, profile.x_display_name).then((loaded) => {
            chips = loaded.chips;
            myWins = loaded.wins;
            myLosses = loaded.losses;
            myNetProfit = loaded.net_profit;
            myHighScore = loaded.high_score;
            lastDailyClaimIso = loaded.last_daily_claim;
            refreshDailyRewardStatus();
            networkManager?.broadcastStats(loaded);
        });

        const initialAvatar: PlayerAvatarState = {
            id: myId,
            username: myUsername,
            avatarUrl,
            x: sim.x,
            y: sim.y,
            dir: sim.dir,
            isWalking: false,
            isDancing: false,
            danceMove: DANCE_MOVES[currentDanceIndex].id,
            isSpeaking: false,
            walkAnimTick: 0,
            chips,
            wins: myWins,
            losses: myLosses,
            zone: sim.zone
        };

        networkManager = new WorldNetworkManager(myId, initialAvatar);
        musicController.setIdentity(myId, myUsername, false);
        musicController.setNetwork(networkManager);
        lastSyncedAvatarUrl = avatarUrl;
        networkManager.onOnlineCountChanged = (count) => {
            onlineCount = count;
            refreshOnlineWorldPlayers();
        };
        networkManager.onPeerJoined = (_peerId, _isNewArrival) => {
            // Proximity-gated WebRTC (max 6 same-zone peers within 14 tiles) reconciles automatically
            refreshOnlineWorldPlayers();
            if (voiceManager && networkManager) {
                voiceManager.reconcileProximityPeers(
                    { x: sim.x, y: sim.y },
                    networkManager.getRemotePositions(sim.zone)
                );
            }
        };
        networkManager.onGraffitiSyncRequested = () => {
            if (!isGraffitiReady || !persistentGraffitiCanvas) return;
            const now = Date.now();
            if (now - lastGraffitiSyncReplyMs < 2500) return;
            if (graffitiReplyTimer !== null) return;
            // Jittered cancellable responder: bias 50-120 ms if local user painted recently, else 100-450 ms
            const paintedRecently = now - lastLocalGraffitiPaintMs < 60_000;
            const delayMs = paintedRecently
                ? 50 + Math.floor(Math.random() * 70)
                : 100 + Math.floor(Math.random() * 350);
            graffitiReplyTimer = window.setTimeout(() => {
                graffitiReplyTimer = null;
                lastGraffitiSyncReplyMs = Date.now();
                broadcastAuthoritativeGraffitiIfReady();
            }, delayMs);
        };
        networkManager.onPeerLeft = (peerId) => {
            musicController.handlePeerLeft(peerId);
            voiceManager?.removePeer(peerId);
            refreshOnlineWorldPlayers();
            openDojoPvpTables = openDojoPvpTables.filter((t) => t.hostId !== peerId);
            incomingDojoPvpEvent = {
                seq: ++dojoPvpSeq,
                event: { kind: "pvp_forfeit", matchId: "*", quitterId: peerId }
            };
        };
        networkManager.onPeerZoneChanged = (peerId, prevZone, nextZone) => {
            musicController.handlePeerZoneChanged(peerId, prevZone, nextZone);
            refreshZoneCounts();
            if (voiceManager && networkManager) {
                voiceManager.reconcileProximityPeers(
                    { x: sim.x, y: sim.y },
                    networkManager.getRemotePositions(sim.zone)
                );
            }
        };
        networkManager.onChatReceived = (_senderId, senderName, text) => {
            recentChatLog = [...recentChatLog.slice(-14), { user: senderName, text, ts: Date.now() }];
        };
        networkManager.onStatsUpdated = (peerStats) => {
            upsertPlayerInLocalLeaderboardCache(peerStats);
            if (showLeaderboardModal) {
                const idx = leaderboardRows.findIndex(
                    (r) => r.x_username.toLowerCase() === peerStats.x_username.toLowerCase()
                );
                if (idx !== -1) {
                    leaderboardRows[idx] = { ...peerStats, isOnline: true };
                } else {
                    leaderboardRows = [...leaderboardRows, { ...peerStats, isOnline: true }];
                }
            }
        };
        networkManager.onUwuTransferReceived = (rec) => {
            const amt = Number(rec?.amount || 0);
            if (!Number.isFinite(amt) || amt <= 0) return;
            const myClean = myUsername.replace(/^@/, "").toLowerCase();
            if (rec.recipient_username.toLowerCase() === myClean) {
                // Never mutate balance directly from untrusted Realtime broadcast: refresh authoritative DB row
                const avatarUrl = toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits);
                loadOrInitPlayerStats(myId, myUsername, avatarUrl, $userProfile?.x_display_name).then((loaded) => {
                    chips = loaded.chips;
                    myWins = loaded.wins;
                    myLosses = loaded.losses;
                    myNetProfit = loaded.net_profit;
                    myHighScore = loaded.high_score;
                    lastDailyClaimIso = loaded.last_daily_claim;
                });
                triggerConfettiCelebration();
                synth.playWinFanfare();
                showToast(
                    `💸 You received +${amt.toLocaleString()} $UWU from @${rec.sender_username}${rec.note ? `: "${rec.note}"` : ""}!`,
                    7000
                );
            } else {
                showToast(
                    `💸 @${rec.sender_username} tipped @${rec.recipient_username} +${amt.toLocaleString()} $UWU!`,
                    4500
                );
            }
        };
        networkManager.onForestEventReceived = (payload) => {
            if (!payload) return;
            if (payload.kind === "arcade_highscore") {
                if (payload.gameId && payload.entry) {
                    const gId = payload.gameId as ArcadeCabinetId;
                    if (gId === "snake" || gId === "breaker" || gId === "coin") {
                        const period = getDailyPeriodKey();
                        const patchBoards = createEmptyCabinetBoards(period);
                        patchBoards.daily[gId] = [payload.entry];
                        patchBoards.alltime[gId] = [payload.entry];
                        arcadeBoards = mergeCabinetBoards(arcadeBoards, patchBoards);
                    }
                    if (currentZone === "casino" && showArcadeModal) {
                        if (arcadeReloadTimer !== null) clearTimeout(arcadeReloadTimer);
                        const delayMs = 600 + Math.floor(Math.random() * 1000);
                        arcadeReloadTimer = window.setTimeout(() => {
                            arcadeReloadTimer = null;
                            if (!showArcadeModal) return;
                            loadCabinetBoards(getDailyPeriodKey(), 10).then((boards) => {
                                arcadeBoards = boards;
                            });
                        }, delayMs);
                    }
                    if (payload.isRecord) {
                        showToast(
                            `🕹️ NEW ARCADE #1 RECORD: @${payload.entry.username} scored ${payload.entry.score} PTS on ${payload.gameLabel || payload.gameId}!`,
                            5500
                        );
                    }
                }
                return;
            }

            // Global toasts always show immediately regardless of Park lazy-load state
            if (payload.kind === "firefly_wish") {
                const tier = payload.lantern?.tier || "paper";
                if (tier === "aurora") {
                    showToast(`🌌 AURORA WISH by @${payload.user}: "${payload.wish}" ✨`, 6500);
                } else {
                    showToast(`🏮 @${payload.user} released a 24h Sky Wish Lantern at the Shrine!`, 4500);
                }
            } else if (payload.kind === "debate_update") {
                if (payload.notice) showToast(payload.notice, 4200);
            } else if (payload.kind === "dojo_win") {
                if (payload.headline) {
                    showToast(`⚔️ SAKURA DOJO: @${payload.user} — ${payload.headline}!`, 4500);
                }
            } else if (payload.kind === "koi_derby_win") {
                showToast(`🏁 KOI DERBY: @${payload.user} cashed ${Number(payload.payout || 0).toLocaleString()} $UWU on ${payload.koiName}!`, 4500);
            }

            // Arrival-ordered state-machine buffer: skip unloaded mutations; buffer during DB SELECT; replay after
            if (zoneLoadState.park === "idle") return;
            if (zoneLoadState.park === "loading") {
                if (pendingParkEvents.length < 64) {
                    pendingParkEvents.push(payload);
                }
                return;
            }
            applyParkForestEvent(payload);
        };
        networkManager.onDojoPvPReceived = (payload) => {
            if (!payload) return;
            const now = Date.now();
            if (payload.kind === "pvp_lobby_open") {
                const alreadyKnown = openDojoPvpTables.some((t) => t.matchId === payload.matchId);
                const fresh = openDojoPvpTables.filter(
                    (t) => t.matchId !== payload.matchId && now - t.ts < 90000
                );
                openDojoPvpTables = [
                    {
                        matchId: payload.matchId,
                        hostId: payload.hostId,
                        hostUsername: payload.hostUsername,
                        hostAvatarUrl: payload.hostAvatarUrl,
                        wager: payload.wager,
                        targetUserId: payload.targetUserId,
                        ts: now
                    },
                    ...fresh
                ];
                if (!alreadyKnown && payload.hostId !== myId) {
                    if (payload.targetUserId === myId) {
                        showToast(
                            `🔫 @${payload.hostUsername} challenged YOU to a ${payload.wager} $UWU Shotgun Duel in Sakura Park!`,
                            5500
                        );
                    } else if (!payload.targetUserId) {
                        showToast(
                            `🔫 @${payload.hostUsername} opened a ${payload.wager} $UWU PvP Shotgun Table in Sakura Park!`,
                            4200
                        );
                    }
                }
            } else if (payload.kind === "pvp_lobby_cancel") {
                openDojoPvpTables = openDojoPvpTables.filter((t) => t.matchId !== payload.matchId);
            } else if (payload.kind === "pvp_server_sync") {
                if (payload.view?.status === "active" || payload.view?.status === "finished") {
                    openDojoPvpTables = openDojoPvpTables.filter((t) => t.matchId !== payload.matchId);
                }
            }
            incomingDojoPvpEvent = { seq: ++dojoPvpSeq, event: payload };
        };
        networkManager.onMuseumEventReceived = (payload) => {
            if (!payload) return;
            if (payload.kind === "exhibit_published" && payload.user) {
                showToast(
                    `🏛️ @${payload.user} exhibited "${payload.title || "Artwork"}" on Spot #${payload.spotNumber}!`,
                    5000
                );
            } else if (payload.kind === "curator_approved" && payload.user) {
                showToast(
                    `👑 Curator @0xsha3 exhibited @${payload.user}'s "${payload.title || "Artwork"}" on Spot #${payload.spotNumber}!`,
                    5500
                );
            } else if (payload.kind === "queue_submitted" && payload.user) {
                showToast(
                    `⏳ @${payload.user} submitted "${payload.title || "Artwork"}" to the Museum Curator Queue!`,
                    4500
                );
            } else if (payload.kind === "exhibit_applauded" && payload.user) {
                showToast(
                    `❤️ @${payload.user} applauded "${payload.title || "an artwork"}" in the Museum!`,
                    3500
                );
            }

            if (zoneLoadState.museum === "idle") return;
            if (zoneLoadState.museum === "loading") {
                if (pendingMuseumEvents.length < 64) {
                    pendingMuseumEvents.push(payload);
                }
                return;
            }
            if (museumArtMod) {
                museumState = museumArtMod.applyMuseumDeltaEvent(museumState, payload);
            }
        };
        networkManager.onDJTrackChanged = (trackId, djUser, meta) => {
            musicController.handleRemoteDjTrack(trackId, djUser, meta);
            const tr = DJ_TRACKS.find((t) => t.id === trackId);
            showToast(`🪩 DJ @${djUser} dropped [${tr?.genre || "Club"}] ${tr?.title || ""}!`, 4500);
        };
        networkManager.onClubFxReceived = (ev) => {
            if (!ev) return;
            musicController.handleRemoteClubFx(ev);
            if (ev.kind === "pad") {
                if (ev.user !== myUsername && currentZone === "casino") {
                    clubAudio.triggerPad(ev.padId);
                    lastClubShockwaveMs = performance.now();
                    spawnClubFloatEmoji(getClubPadDef(ev.padId).icon);
                }
                clubHype = applyHypeBoost(clubHype, getClubPadDef(ev.padId).hypeBoost);
            } else if (ev.kind === "neon_drop") {
                neonDropEndsAt = Date.now() + ev.durationMs;
                clubHype = 100;
                lastClubShockwaveMs = performance.now();
                if (currentZone === "casino") {
                    clubAudio.triggerPad("drop");
                    triggerConfettiCelebration();
                    spawnClubFloatEmoji("⚡");
                }
                showToast(`⚡ DJ @${ev.user} unleashed a 15s NEON DROP at Club Neon!`, 5000);
            } else if (ev.kind === "hype") {
                clubHype = applyHypeBoost(clubHype, 7);
                if (currentZone === "casino") spawnClubFloatEmoji(ev.emoji || "🔥");
            }
        };
        networkManager.onGraffitiPixel = (x, y, color, brush = 1) => {
            hasLiveGraffitiState = true;
            if (isApplyingGraffitiSnapshot) {
                if (pendingGraffitiPixelsDuringDecode.length < 512) {
                    pendingGraffitiPixelsDuringDecode.push({ x, y, color, brush });
                }
                return;
            }
            paintGraffitiPixelLocal(x, y, color, brush, false);
        };
        networkManager.onGraffitiSnapshot = (dataUrl) => {
            if (graffitiReplyTimer !== null) {
                clearTimeout(graffitiReplyTimer);
                graffitiReplyTimer = null;
            }
            lastGraffitiSyncReplyMs = Date.now();
            applyGraffitiDataUrl(dataUrl, false);
        };
        networkManager.onDiceStateSync = (snapshot) => {
            const { isNewRoll, justFinished } = diceManager.applySnapshot(snapshot);
            diceTick++;
            syncDiceReactiveState();
            if (isNewRoll) {
                synth.playDiceRollSfx();
                triggerDiceShakeAnim();
            }
            if (justFinished) {
                settleFinishedDiceDuelIfNeeded();
            }
        };
        networkManager.onDiceSeatsUpdate = (seats) => {
            diceManager.mergeRemoteSeats(seats);
            diceTick++;
            syncDiceReactiveState();
        };
        networkManager.onDiceRollRound = (round, scores) => {
            synth.playDiceRollSfx();
            scores.forEach((s) => diceManager.scores.set(s.id, s));
            diceManager.currentRound = round;
            diceManager.lastRollTimestamp = performance.now();
            diceTick++;
            syncDiceReactiveState();
            triggerDiceShakeAnim();
        };
        networkManager.onDiceTournamentWon = (winner) => {
            diceManager.phase = "finished";
            diceManager.winnerId = winner.id;
            diceManager.winnerName = winner.username;
            diceManager.winnerIds = [winner.id];
            diceTick++;
            syncDiceReactiveState();
            settleFinishedDiceDuelIfNeeded();
        };
        networkManager.onRouletteSpinResult = (winner) => {
            if (!rouletteManager.isSpinning) {
                const targetIdx = ROULETTE_SECTORS.findIndex((s) => s.id === winner.id);
                // Mark as remote sync so clients never re-broadcast and trigger an infinite ping-pong loop
                rouletteManager.spin(targetIdx !== -1 ? targetIdx : undefined, true);
                syncRouletteReactiveState();
            }
        };
        networkManager.onCasinoJackpot = (user, game, amount) => {
            showToast(`🎰 HIGH ROLLER ALERT: @${user} won +${amount} $UWU on ${game}!`, 5500);
        };
        networkManager.onWebRTCSignal = (fromUserId, payload) => {
            voiceManager?.handleSignalingMessage(fromUserId, payload);
        };

        networkManager.init();

        voiceManager = new ProximityVoiceManager(myId);
        voiceManager.onLocalSpeakingChange = (speaking) => {
            isSpeaking = speaking;
            sim.isSpeaking = speaking;
            networkManager?.broadcastPosition(
                sim.x,
                sim.y,
                sim.dir,
                sim.isWalking,
                sim.isDancing,
                isSpeaking,
                DANCE_MOVES[currentDanceIndex].id,
                true,
                sim.zone
            );
        };
        voiceManager.onSignalingMessage = (toUserId, payload) => {
            networkManager?.sendWebRTCSignal(toUserId, payload);
        };
    }

    $effect(() => {
        const mounted = isWorldMounted;
        const profile = $userProfile;
        const loading = $authLoading;
        if (!mounted || loading) return;
        if (profile && profile.id && profile.x_username) {
            if (activeSessionUserId !== profile.id) {
                startAuthenticatedWorldSession(profile);
            } else {
                const compact = toCompactAvatarUrl(profile.avatar_url, profile.avatar_traits);
                if (compact && compact !== lastSyncedAvatarUrl) {
                    lastSyncedAvatarUrl = compact;
                    networkManager?.updateLocalAvatar(compact);
                    arcadeBoards = patchCabinetBoardAvatar(arcadeBoards, myUsername, compact);
                }
            }
        } else if (activeSessionUserId !== "" || networkManager !== null) {
            stopAuthenticatedWorldSession();
        }
    });

    $effect(() => {
        if (synthKeysArmed) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
        }
    });

    $effect(() => {
        if (!isFocused || isMinimized) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
        }
    });

    $effect(() => {
        rouletteManager.setActive(
            currentZone === "casino" && !isMinimized && isFocused && Boolean($userProfile)
        );
    });

    onMount(() => {
        // Wire discrete non-reactive simulation -> Svelte HUD snapshot emitter
        sim.onHudChange = (snap) => {
            const zoneChanged = snap.currentZoneName !== currentZoneName;
            currentZone = snap.zone;
            activeStation = snap.activeStation;
            nearbyPrompt = snap.nearbyPrompt;
            currentZoneName = snap.currentZoneName;
            isDancingState = snap.isDancing;
            if (zoneChanged) {
                showDistrictRibbon(snap.currentZoneName);
            }
        };

        // Preload isometric atlas; build static floor cache ONCE (terrainBaker never reads atlas.webp)
        updateCanvasDimensions();
        activeFloorCache.build(sim.zone, floorCacheDpr);
        lastBuiltFloorCacheDpr = floorCacheDpr;
        preloadIsoAssets();
        initPersistentGraffitiCanvas();
        dealerAvatarSrc = getTransparentDealerDataUrl();

        const perfProbe = getPerfProbe();
        if (perfProbe.enabled) {
            perfProbe.registerOffscreenCanvas("staticFloorCache", () => activeFloorCache.canvas);
            perfProbe.registerOffscreenCanvas("persistentGraffiti", () => persistentGraffitiCanvas);
        }

        // Load persistent world state once on mount (read-only preview data, zero WebSockets!)
        ensureInitialWorldDataLoaded(myUsername);
        isWorldMounted = true;

        diceManager.onStateChanged = () => {
            diceTick++;
            syncDiceReactiveState();
        };
        rouletteManager.onStateChanged = () => {
            rouletteTick++;
            syncRouletteReactiveState();
        };

        dailyClockInterval = window.setInterval(() => {
            refreshDailyRewardStatus();
        }, 15000);

        sim.snapCamera(canvasWidth, canvasHeight);
        refreshZoneCounts();

        if (typeof ResizeObserver !== "undefined" && canvasWrapperElement) {
            resizeObserver = new ResizeObserver((entries) => {
                const cr = entries[0]?.contentRect;
                updateCanvasDimensions(cr ? { width: cr.width, height: cr.height } : undefined);
            });
            resizeObserver.observe(canvasWrapperElement);
        }
        window.addEventListener("resize", handleWindowResize);
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);

        lastFrameTime = performance.now();
        animationFrameId = requestAnimationFrame(gameLoop);

        // Local Dice & Roulette Manager Callbacks
        diceManager.onRoundRoll = (round, scores) => {
            if (openCasinoTable !== "dice") synth.playDiceRollSfx();
            diceTick++;
            syncDiceReactiveState();
            triggerDiceShakeAnim();
            networkManager?.broadcastDiceState(diceManager.getSnapshot());
            networkManager?.broadcastDiceRollRound(round, scores);
        };
        diceManager.onTournamentWon = (winner) => {
            diceTick++;
            syncDiceReactiveState();
            networkManager?.broadcastDiceState(diceManager.getSnapshot());
            networkManager?.broadcastDiceTournamentWon(winner);
            settleFinishedDiceDuelIfNeeded();
        };

        rouletteManager.onSpinStarted = () => {
            casinoAudio.playChipClack(1);
            rouletteTick++;
            syncRouletteReactiveState();
        };

        rouletteManager.onSpinFinished = (winner, isRemoteSync) => {
            rouletteTick++;
            rouletteLastWinner = winner;
            syncRouletteReactiveState();
            if (!isRemoteSync) {
                networkManager?.broadcastRouletteSpin(winner);
            }

            if (lockedRouletteBetId && lockedRouletteWager > 0) {
                const betId = lockedRouletteBetId;
                const wagerAmt = lockedRouletteWager;
                lockedRouletteBetId = null;
                lockedRouletteWager = 0;

                if (winner.id === betId && winner.multiplier > 0) {
                    const winAmount = wagerAmt * winner.multiplier;
                    rouletteLastOutcome = {
                        seq: ++rouletteOutcomeSeq,
                        hadBet: true,
                        won: true,
                        payout: winAmount,
                        winner
                    };
                    recordGameOutcome(winAmount, "win", winAmount - wagerAmt);
                    triggerConfettiCelebration();
                    hasHighRollerCrown = true;
                    networkManager?.broadcastCasinoJackpot(myUsername, "Meme Roulette", winAmount);
                    showToast(
                        `🎉 ROULETTE HIT! Landed on ${winner.icon} ${winner.name} (${winner.multiplier}x)! Won +${winAmount} $UWU!`,
                        7500
                    );
                } else {
                    rouletteLastOutcome = {
                        seq: ++rouletteOutcomeSeq,
                        hadBet: true,
                        won: false,
                        payout: 0,
                        winner
                    };
                    recordGameOutcome(0, "loss", 0);
                    showToast(
                        `🎡 Landed on ${winner.icon} ${winner.name} (${winner.multiplier}x).`,
                        5000
                    );
                }
            } else {
                rouletteLastOutcome = {
                    seq: ++rouletteOutcomeSeq,
                    hadBet: false,
                    won: false,
                    payout: 0,
                    winner
                };
                showToast(`🎡 Roulette landed on ${winner.icon} ${winner.name} (${winner.multiplier}x)!`, 3500);
            }
        };
    });

    onDestroy(() => {
        const perfProbe = getPerfProbe();
        if (perfProbe.enabled) {
            perfProbe.unregisterOffscreenCanvas("staticFloorCache");
            perfProbe.unregisterOffscreenCanvas("persistentGraffiti");
        }
        if (typeof window !== "undefined") {
            window.removeEventListener("resize", handleWindowResize);
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            cancelAnimationFrame(animationFrameId);
        }
        resizeObserver?.disconnect();
        if (noticeTimeout) clearTimeout(noticeTimeout);
        if (districtRibbonTimer) clearTimeout(districtRibbonTimer);
        if (dailyClockInterval) clearInterval(dailyClockInterval);
        if (crashTimerId) cancelAnimationFrame(crashTimerId);
        if (slotFallbackTimer) clearTimeout(slotFallbackTimer);
        for (const t of bjDealerTimers) clearTimeout(t);
        bjDealerTimers = [];
        if (graffitiSaveTimeout) clearTimeout(graffitiSaveTimeout);
        if (graffitiReplyTimer !== null) clearTimeout(graffitiReplyTimer);
        if (graffitiBatchTimer !== null) clearTimeout(graffitiBatchTimer);
        if (persistentGraffitiCanvas) {
            persistentGraffitiCanvas.width = 0;
            persistentGraffitiCanvas.height = 0;
        }
        if (floorResizeTimer) clearTimeout(floorResizeTimer);
        if (arcadeReloadTimer) clearTimeout(arcadeReloadTimer);
        stopFireflyCatcherTimers();
        clubAudio.onBarCompleted = null;
        clubAudio.stop();
        studioController?.dispose();
        musicController.dispose();
        lazyPocketGroovebox.dispose();
        synth.stop();
        if (hoverPickRafId !== null) {
            cancelAnimationFrame(hoverPickRafId);
            hoverPickRafId = null;
        }
        activeFloorCache.dispose();
        disposeBackdropCache();
        museumArtMod?.clearPedestalCanvasCache();
        clearPropFadeCache();
        diceManager.destroy();
        rouletteManager.destroy();
        voiceManager?.destroy();
        networkManager?.destroy();
    });

    let pendingDeferredCanvasResize = false;

    function handleWindowResize() {
        updateCanvasDimensions();
    }

    $effect(() => {
        if (!$isDraggingAnyWindow && pendingDeferredCanvasResize) {
            pendingDeferredCanvasResize = false;
            updateCanvasDimensions();
        }
    });

    function updateCanvasDimensions(observedRect?: { width: number; height: number }) {
        const targetEl = canvasWrapperElement || containerElement;
        if (!targetEl || !canvasElement) return;
        const rect = observedRect ?? targetEl.getBoundingClientRect();
        const nextW = Math.max(320, Math.floor(rect.width));
        const nextH = Math.max(240, Math.floor(rect.height));

        // During active window drag/resize, CSS-scale smoothly and defer 10–30 MiB backing-store realloc to drag-end
        if ($isDraggingAnyWindow && canvasElement.width > 0 && canvasElement.height > 0) {
            canvasElement.style.width = `${nextW}px`;
            canvasElement.style.height = `${nextH}px`;
            pendingDeferredCanvasResize = true;
            return;
        }

        canvasWidth = nextW;
        canvasHeight = nextH;

        // Cap DPR (1.5x touch/iOS / 2x desktop) and share with floor cache + renderScene
        const rawDpr = window.devicePixelRatio || 1;
        currentCanvasDpr = Math.min(rawDpr, detectTouchOrIos() ? 1.5 : 2);
        floorCacheDpr = currentCanvasDpr;
        canvasElement.style.width = `${canvasWidth}px`;
        canvasElement.style.height = `${canvasHeight}px`;

        const targetBackingW = Math.round(canvasWidth * currentCanvasDpr);
        const targetBackingH = Math.round(canvasHeight * currentCanvasDpr);
        if (canvasElement.width !== targetBackingW || canvasElement.height !== targetBackingH) {
            canvasElement.width = targetBackingW;
            canvasElement.height = targetBackingH;
            cachedCtx = canvasElement.getContext("2d");
        } else if (!cachedCtx) {
            cachedCtx = canvasElement.getContext("2d");
        }

        if (lastBuiltFloorCacheDpr > 0 && Math.abs(floorCacheDpr - lastBuiltFloorCacheDpr) > 0.01) {
            if (floorResizeTimer !== null) clearTimeout(floorResizeTimer);
            floorResizeTimer = window.setTimeout(() => {
                floorResizeTimer = null;
                if (activeFloorCache.zone) {
                    activeFloorCache.build(sim.zone, floorCacheDpr);
                    lastBuiltFloorCacheDpr = floorCacheDpr;
                }
            }, 200);
        }
    }

    function setCameraZoom(nextZoom: number) {
        let closest: number = ZOOM_PRESETS[1];
        let bestDiff = Infinity;
        for (const preset of ZOOM_PRESETS) {
            const diff = Math.abs(preset - nextZoom);
            if (diff < bestDiff) {
                bestDiff = diff;
                closest = preset;
            }
        }
        cameraZoom = closest;
        sim.cameraZoom = closest;
    }

    function stepCameraZoom(delta: -1 | 1) {
        let idx = ZOOM_PRESETS.findIndex((p) => Math.abs(p - cameraZoom) < 0.01);
        if (idx === -1) idx = 1;
        const nextIdx = Math.max(0, Math.min(ZOOM_PRESETS.length - 1, idx + delta));
        cameraZoom = ZOOM_PRESETS[nextIdx];
        sim.cameraZoom = cameraZoom;
    }

    function handleCanvasWheel(e: WheelEvent) {
        e.preventDefault();
        stepCameraZoom(e.deltaY < 0 ? 1 : -1);
    }

    function closeAllHudPopovers() {
        showHubMenu = false;
        showAudioMenu = false;
        showEmoteMenu = false;
    }

    async function ensureVoiceInitialized() {
        if (!voiceManager) return;
        voiceManager.unlockAudio();
        if (!hasMicPermission) {
            hasMicPermission = await voiceManager.init();
        }
    }

    function isTypingInTextInput(e?: KeyboardEvent): boolean {
        if (isChatFocused || showTransferModal) return true;
        const checkEl = (el: EventTarget | Element | null): boolean => {
            if (!el || !(el instanceof HTMLElement)) return false;
            const tag = el.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
            if (el.isContentEditable) return true;
            return false;
        };
        return checkEl(e?.target || null) || checkEl(typeof document !== "undefined" ? document.activeElement : null);
    }

    function handleKeyDown(e: KeyboardEvent) {
        if (!isFocused || isMinimized) return;
        ensureWorldMusicStarted();
        if (isTypingInTextInput(e)) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
            return;
        }

        if ((e.key === "m" || e.key === "M") && openCasinoTable === null && openParkStation === null && !showMuseumModal && !showArcadeModal && !showDJModal && !synthKeysArmed && !showGraffitiModal) {
            e.preventDefault();
            showAtlasModal = !showAtlasModal;
            return;
        }

        // If Firefly Net Catcher Modal is open, route arrow/WASD keys to aim the net and Space/Enter to swing!
        if (showFireflyCatcherModal) {
            const code = e.code;
            const key = e.key.toLowerCase();
            if (code === "ArrowLeft" || code === "KeyA" || key === "a") {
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
                if (catcherPhase === "playing") swingFireflyNet();
                else startFireflyCatcherGame();
            }
            return;
        }

        // Arcade / DJ Deck / PO-98 Dock manage their own keyboard loops
        if (showArcadeModal || showDJModal || synthKeysArmed) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
            return;
        }

        if (showAtlasModal && e.code === "Escape" && openCasinoTable === null && openParkStation === null) {
            e.preventDefault();
            showAtlasModal = false;
            return;
        }

        // If First-Person Casino Stage Modal is open, route ESC to Stand Up and SPACE to primary table action
        if (openCasinoTable !== null) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
            if (e.code === "Escape") {
                e.preventDefault();
                closeCasinoSeat();
            } else if (e.code === "Space" && !e.repeat) {
                e.preventDefault();
                casinoSpaceTrigger++;
            }
            return;
        }

        // If Sakura Park Stage Modal is open, route ESC to Leave Station and SPACE to primary station action
        if (openParkStation !== null) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
            if (e.code === "Escape") {
                e.preventDefault();
                closeParkSeat(false);
            } else if (e.code === "Space" && !e.repeat) {
                e.preventDefault();
                parkSpaceTrigger++;
            }
            return;
        }

        voiceManager?.unlockAudio();

        if (e.code === "Space" && !e.repeat) {
            e.preventDefault();
            if (!requireXAuth("Sign in with 𝕏 to use Push-To-Talk proximity voice.")) return;
            ensureVoiceInitialized().then(() => voiceManager?.startTransmitting());
            return;
        }

        if (["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6"].includes(e.code)) {
            e.preventDefault();
            const idx = parseInt(e.code.replace("Digit", "")) - 1;
            setDanceByIndex(idx);
            return;
        }

        if (e.key === "e" || e.key === "E") {
            e.preventDefault();
            handleInteraction();
            return;
        }

        const code = e.code;
        const key = e.key.toLowerCase();
        keysPressed[code] = true;
        keysPressed[key] = true;

        if (
            ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(code) ||
            ["w", "a", "s", "d"].includes(key)
        ) {
            e.preventDefault();
            sim.clearWaypoints();
        }
    }

    function handleKeyUp(e: KeyboardEvent) {
        if (isTypingInTextInput(e) || showDJModal || synthKeysArmed) {
            for (const k of Object.keys(keysPressed)) keysPressed[k] = false;
            return;
        }
        if (e.code === "Space") {
            voiceManager?.stopTransmitting();
            return;
        }
        keysPressed[e.code] = false;
        keysPressed[e.key.toLowerCase()] = false;
    }

    function cycleDanceMove() {
        currentDanceIndex = (currentDanceIndex + 1) % DANCE_MOVES.length;
        setDanceByIndex(currentDanceIndex);
    }

    function stopDancing() {
        sim.isDancing = false;
        isDancingState = false;
        networkManager?.broadcastPosition(
            sim.x,
            sim.y,
            sim.dir,
            sim.isWalking,
            false,
            isSpeaking,
            DANCE_MOVES[currentDanceIndex].id,
            true,
            sim.zone
        );
    }

    function setDanceByIndex(idx: number) {
        currentDanceIndex = idx;
        const move = DANCE_MOVES[idx];
        sim.isDancing = true;
        isDancingState = true;
        sim.danceMove = move.id;
        clubHype = applyHypeBoost(clubHype, 8);
        showToast(`✨ Dance Move: ${move.icon} ${move.label} (Keys 1-6)`, 2500);

        networkManager?.broadcastPosition(
            sim.x,
            sim.y,
            sim.dir,
            sim.isWalking,
            sim.isDancing,
            isSpeaking,
            move.id,
            true,
            sim.zone
        );
    }

    function triggerEmote(emote: string) {
        if (!requireXAuth("Sign in with 𝕏 to broadcast emotes to other players.")) return;
        synth.playChipSfx();
        currentEmote = { icon: emote, expiresAt: Date.now() + 5000 };
        networkManager?.broadcastEmote(emote);
    }

    function switchWorldZone(targetZone: WorldZone, spawnX: number, spawnY: number, notice?: string) {
        const prevZone = sim.zone;
        const roomTrack = musicView.roomState.trackId;
        const nextTrackId =
            targetZone === "forest"
                ? 11
                : targetZone === "museum"
                  ? 10
                  : roomTrack >= 9 || currentTrackId >= 9
                    ? roomTrack < 9
                        ? roomTrack
                        : 5
                    : currentTrackId;
        currentTrackId = nextTrackId;
        // Release DJ lease & switch audio via musicController BEFORE networkManager leaves Casino channel!
        musicController.setZone(targetZone, nextTrackId);

        const resolved = resolveMoveWithSliding(spawnX, spawnY, 0, 0, PLAYER_COLLISION_RADIUS, targetZone);
        sim.setZoneAndSpawn(targetZone, resolved.x, resolved.y, canvasWidth, canvasHeight);
        sim.hoveredObjectId = null;
        currentZone = targetZone;
        activeStation = "none";
        openCasinoTable = null;
        openParkStation = null;

        // Single-active-zone eviction releases previous backing canvas immediately
        clearPropFadeCache();
        if (prevZone === "museum" && targetZone !== "museum") {
            museumArtMod?.clearPedestalCanvasCache();
        }
        if (activeFloorCache.zone !== targetZone || Math.abs(lastBuiltFloorCacheDpr - floorCacheDpr) > 0.01) {
            activeFloorCache.build(targetZone, floorCacheDpr);
            lastBuiltFloorCacheDpr = floorCacheDpr;
        }

        if (targetZone === "forest") {
            ensureParkDataLoaded();
            showDistrictRibbon("🌸 Sakura Park");
            if (notice) showToast(notice, 3500);
        } else if (targetZone === "museum") {
            ensureMuseumDataLoaded(myUsername);
            showDistrictRibbon("🏛️ Grand Art Museum");
            if (notice) showToast(notice, 3500);
        } else {
            showDistrictRibbon("🎲 High Roller Casino");
            if (notice) showToast(notice, 3000);
        }

        // Two-tier Realtime: swap active zone channel cleanly + reconcile voice mesh
        networkManager?.setZone(targetZone);
        refreshZoneCounts();
        if (voiceManager && networkManager) {
            voiceManager.reconcileProximityPeers(
                { x: sim.x, y: sim.y },
                networkManager.getRemotePositions(targetZone)
            );
        }
        networkManager?.broadcastPosition(
            sim.x,
            sim.y,
            sim.dir,
            false,
            sim.isDancing,
            isSpeaking,
            DANCE_MOVES[currentDanceIndex].id,
            true,
            targetZone
        );
    }

    function teleportTo(gx: number, gy: number, zoneTitle: string, targetZone: WorldZone = "casino") {
        showGuideModal = false;
        showAtlasModal = false;
        if (sim.zone !== targetZone) {
            switchWorldZone(targetZone, gx, gy, `⚡ Teleported to ${zoneTitle}!`);
            return;
        }
        const resolved = resolveMoveWithSliding(gx, gy, 0, 0, PLAYER_COLLISION_RADIUS, sim.zone);
        sim.x = resolved.x;
        sim.y = resolved.y;
        sim.clearWaypoints();
        sim.snapCamera(canvasWidth, canvasHeight);
        showDistrictRibbon(zoneTitle);
        networkManager?.broadcastPosition(
            sim.x,
            sim.y,
            sim.dir,
            false,
            sim.isDancing,
            isSpeaking,
            DANCE_MOVES[currentDanceIndex].id,
            true,
            sim.zone
        );
    }

    function handleInteraction() {
        if (sim.zone === "casino") {
            const nearest = findNearestStation("casino", sim.x, sim.y, false);
            if (!nearest) return;
            if (nearest.id === "dj") {
                openDjOrSynthUi(false);
                return;
            }
            if (nearest.id === "arcade") {
                openArcadeModal(findNearestArcadeCabinet(sim.x, sim.y));
                return;
            }
            if (nearest.id === "graffiti") {
                openGraffitiModal();
                return;
            }
            if (openCasinoTable === null && isCasinoStationId(nearest.id)) {
                openCasinoSeat(nearest.id);
                return;
            }
            if (activeStation === "dice") startInstantSoloDiceDuel();
            else if (activeStation === "roulette") spinRouletteWithBet();
            else if (activeStation === "blackjack" && (bjPhase === "betting" || bjPhase === "done")) dealBlackjackHand();
            else if (activeStation === "slots") spinSlotMachine();
            else if (activeStation === "crash") {
                if (crashPhase === "flying") cashOutRocketCrash();
                else startRocketCrash();
            } else if (activeStation === "mines") {
                if (minesPhase === "playing" && minesSafeClicks > 0) cashOutCyberMines();
                else if (minesPhase !== "playing") startCyberMines();
            }
        } else if (sim.zone === "museum") {
            const nearestPed = findNearestMuseumPed(sim.x, sim.y, 3.3);
            if (nearestPed) {
                openMuseumSpotInspector(nearestPed.spotNumber, "inspect");
                return;
            }
            openMuseumSpotInspector(activeMuseumSpot || 1, "studio");
        } else {
            if (activeStation === "campfire") openParkSeat("debates");
            else if (activeStation === "picnic") openParkSeat("dojo");
            else if (activeStation === "fishing") openParkSeat("derby");
            else if (activeStation === "fireflies") openParkSeat("wishes");
        }
    }

    function openMuseumSpotInspector(
        spotNumber: number,
        tab: "inspect" | "studio" | "vault" | "queue" = "inspect"
    ) {
        if (tab !== "inspect" && !requireXAuth("Sign in with 𝕏 to create or exhibit art in the Museum.")) {
            return;
        }
        autoMinimizeSynthIfOpen();
        activeMuseumSpot = spotNumber;
        museumModalTab = tab;
        void ensureMuseumModalLoaded();
        showMuseumModal = true;
        synth.playNatureChimeSfx();
        ensureMuseumDataLoaded(myUsername, zoneLoadState.museum === "loaded");
    }

    async function handleSaveArtworkToVault(artwork: ArtworkItem) {
        if (!requireXAuth("Sign in with 𝕏 to save artwork to your Personal Vault.")) return;
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        const res = await m.saveArtworkToPersonalVault(artwork, museumState);
        museumState = res.snapshot;
        synth.playNatureChimeSfx();
        showToast(`💾 Saved "${artwork.title}" to your permanent Personal Art Vault!`, 4000);
    }

    async function handleExhibitArtworkOnSpot(artwork: ArtworkItem, spotNumber: number) {
        if (!requireXAuth("Sign in with 𝕏 to exhibit artwork on a Museum pedestal.")) return;
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        const isCurator = isMuseumCuratorAdmin(myUsername);
        const currentMySpot = m.findPlayerActiveSpot(myUsername, museumState);
        const needsFee = !isCurator && currentMySpot === null;

        if (needsFee && !ensureEnoughChips(MUSEUM_GALLERY_FEE)) {
            return;
        }

        const res = await m.exhibitArtworkOnSpot(artwork, spotNumber, myUsername, museumState);
        if (!res.ok) {
            showToast(`⚠️ ${res.error || "Could not exhibit on this spot."}`, 4500);
            return;
        }

        if (res.chargedFee) {
            recordGameOutcome(-MUSEUM_GALLERY_FEE, "neutral", 0);
        }

        museumState = res.snapshot;
        const exhibitedArt = museumState.spots[spotNumber] || artwork;
        void m.syncArtworkRowToNormalizedTable(exhibitedArt, "exhibited", spotNumber, myUsername);
        synth.playWinFanfare();
        triggerConfettiCelebration();
        networkManager?.broadcastMuseumEvent({
            kind: "exhibit_published",
            user: myUsername,
            spotNumber,
            title: artwork.title,
            artwork: exhibitedArt
        });
        showToast(
            `🏛️ "${artwork.title}" is now exhibited on Museum Pedestal Spot #${spotNumber}!`,
            5500
        );
    }

    async function handleSubmitArtworkToQueue(artwork: ArtworkItem) {
        if (!requireXAuth("Sign in with 𝕏 to submit artwork to the Curator Queue.")) return;
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        museumState = await m.submitArtworkToCuratorQueue(artwork, museumState);
        void m.syncArtworkRowToNormalizedTable(artwork, "pending", null, myUsername);
        synth.playNatureChimeSfx();
        networkManager?.broadcastMuseumEvent({
            kind: "queue_submitted",
            user: myUsername,
            title: artwork.title,
            artwork: museumState.artworksById[artwork.id] || artwork
        });
        showToast(
            `⏳ Submitted "${artwork.title}" to the Undecided Queue for Curator @0xsha3!`,
            5000
        );
    }

    async function handleCuratorApproveToSpot(artworkId: string, spotNumber: number) {
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        const res = await m.curatorApproveSubmissionToSpot(
            artworkId,
            spotNumber,
            myUsername,
            museumState
        );
        if (!res.ok) {
            showToast(`⚠️ ${res.error || "Could not approve submission."}`, 4500);
            return;
        }
        museumState = res.snapshot;
        const approvedArt = museumState.spots[spotNumber];
        if (approvedArt) {
            void m.syncArtworkRowToNormalizedTable(approvedArt, "exhibited", spotNumber, myUsername);
        }
        synth.playWinFanfare();
        triggerConfettiCelebration();
        networkManager?.broadcastMuseumEvent({
            kind: "curator_approved",
            user: approvedArt?.artistUsername || myUsername,
            spotNumber,
            title: approvedArt?.title || "Artwork",
            artwork: approvedArt
        });
        showToast(
            `👑 Approved & placed "${approvedArt?.title || "Artwork"}" onto Spot #${spotNumber}!`,
            5000
        );
    }

    async function handleRemoveFromCuratorQueue(artworkId: string) {
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        museumState = await m.removeArtworkFromCuratorQueue(artworkId, myUsername, museumState);
        networkManager?.broadcastMuseumEvent({
            kind: "queue_updated",
            artworkId
        });
    }

    async function handleVacateMuseumSpot(spotNumber: number) {
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        museumState = await m.vacateMuseumSpot(spotNumber, myUsername, museumState);
        synth.playChipSfx();
        networkManager?.broadcastMuseumEvent({
            kind: "spot_vacated",
            spotNumber
        });
        showToast(
            `📦 Vacated Spot #${spotNumber} — Artwork remains safely in its creator's Personal Art Vault!`,
            4500
        );
    }

    async function handleDeleteArtworkFromVault(artworkId: string) {
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        museumState = await m.deleteArtworkFromPersonalVault(artworkId, myUsername, museumState);
        synth.playChipSfx();
        networkManager?.broadcastMuseumEvent({
            kind: "vault_updated",
            artworkId
        });
    }

    async function handleToggleMuseumLike(artworkId: string) {
        if (!requireXAuth("Sign in with 𝕏 to applaud Museum exhibits.")) return;
        if (!myUsername) return;
        const m = await loadMuseumArtMod();
        const res = await m.toggleMuseumArtworkLike(artworkId, myUsername, museumState);
        museumState = res.snapshot;
        synth.playNatureChimeSfx();
        const art = museumState.artworksById[artworkId];
        networkManager?.broadcastMuseumEvent({
            kind: "exhibit_applauded",
            user: myUsername,
            title: art?.title,
            artworkId,
            likes: art?.likes || []
        });
    }

    function ensureEnoughChips(wager: number): boolean {
        if (chips >= wager) return true;
        refreshDailyRewardStatus();
        if (dailyStatus.canClaim) {
            showToast(`🪙 Low on $UWU! Click "🎁 Daily +1,000" in the top bar to claim your daily reward!`, 4500);
        } else {
            showToast(`🪙 Insufficient $UWU (Need ${wager} $UWU). Wait for your Daily Reward or ask a friend!`, 4500);
        }
        return false;
    }

    // --- 1. TURN-BASED 3-ROUND DICE DUEL ACTIONS (2-4 Player Party PvP & Solo vs House) ---
    function syncLocalPlayerIntoDiceRoster() {
        const myCompactAvatar = toCompactAvatarUrl(
            $userProfile?.avatar_url,
            $userProfile?.avatar_traits
        );
        const allPlayers = [
            {
                id: myId,
                username: myUsername,
                avatarUrl: myCompactAvatar,
                x: sim.x,
                y: sim.y
            },
            ...(networkManager?.getRemotePlayers("casino") || [])
        ];
        diceManager.updateOccupants(allPlayers, myId);
        diceTick++;
        syncDiceReactiveState();
    }

    function sitAtDiceSeat(seatIndex: number) {
        if (diceManager.phase !== "idle" && diceManager.phase !== "finished") return;
        const seat = diceManager.seats[seatIndex];
        if (!seat) return;

        // Clicking your own seat toggles Ready!
        if (seat.occupant?.id === myId) {
            toggleDicePvPReady();
            return;
        }
        if (seat.occupant && seat.occupant.id !== myId) {
            showToast(`🎲 ${seat.label} is taken by @${seat.occupant.username}!`, 2200);
            return;
        }

        sim.x = seat.coord.x;
        sim.y = seat.coord.y;
        sim.clearWaypoints();
        diceManager.assignPlayerToSeat(
            {
                id: myId,
                username: myUsername,
                avatarUrl: toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)
            },
            seatIndex,
            selectedWager
        );
        synth.playChipSfx();
        diceTick++;
        syncDiceReactiveState();
        networkManager?.broadcastDiceState(diceManager.getSnapshot());
        networkManager?.broadcastDiceSeats(diceManager.seats);
        showToast(`🎲 Seated at ${seat.label}! Click "Ready Up" when your party is set.`, 2500);
    }

    function startInstantSoloDiceDuel() {
        if (diceManager.phase !== "idle" && diceManager.phase !== "finished") return;
        if (!hasPendingReadyEscrow) {
            if (!ensureEnoughChips(selectedWager)) return;
            activeDiceWager = selectedWager;
            recordGameOutcome(-activeDiceWager, "neutral", 0);
        }
        hasPendingReadyEscrow = false;

        // Snap player onto the nearest open seat around the Craps table if not already seated
        if (!diceManager.isPlayerSeated(myId)) {
            const firstOpen = diceManager.seats.find((s) => !s.occupant);
            if (firstOpen) {
                sim.x = firstOpen.coord.x;
                sim.y = firstOpen.coord.y;
                sim.clearWaypoints();
            }
        }
        syncLocalPlayerIntoDiceRoster();
        synth.playChipSfx();

        diceManager.startSoloDuelVsHouse(
            {
                id: myId,
                username: myUsername,
                avatarUrl: toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)
            },
            activeDiceWager
        );
        diceTick++;
        syncDiceReactiveState();
        // Roll Round 1 immediately on click so the first click throws Round 1 dice right away!
        diceManager.rollForCurrentTurn(myId);
    }

    function toggleDicePvPReady() {
        if (diceManager.phase !== "idle" && diceManager.phase !== "finished") return;
        const myCompactAvatar = toCompactAvatarUrl(
            $userProfile?.avatar_url,
            $userProfile?.avatar_traits
        );

        // Auto-seat player onto first available seat if not seated yet
        if (!diceManager.isPlayerSeated(myId)) {
            const firstOpenIdx = diceManager.seats.findIndex((s) => !s.occupant);
            if (firstOpenIdx === -1) {
                showToast("⚠️ All 4 Party Seats at the Craps Table are currently full!", 3000);
                return;
            }
            const targetSeat = diceManager.seats[firstOpenIdx];
            sim.x = targetSeat.coord.x;
            sim.y = targetSeat.coord.y;
            sim.clearWaypoints();
            diceManager.assignPlayerToSeat(
                {
                    id: myId,
                    username: myUsername,
                    avatarUrl: myCompactAvatar
                },
                firstOpenIdx,
                selectedWager
            );
        }

        if (!amIReady) {
            if (!ensureEnoughChips(selectedWager)) return;
            activeDiceWager = selectedWager;
            recordGameOutcome(-activeDiceWager, "neutral", 0);
            hasPendingReadyEscrow = true;
            synth.playChipSfx();
        } else if (hasPendingReadyEscrow) {
            // Refund wager escrow if unreadying before the duel starts
            recordGameOutcome(activeDiceWager, "neutral", 0);
            hasPendingReadyEscrow = false;
            synth.playChipSfx();
        }

        amIReady = diceManager.toggleReady(
            myId,
            {
                username: myUsername,
                avatarUrl: myCompactAvatar
            },
            activeDiceWager
        );
        diceTick++;
        syncDiceReactiveState();
        networkManager?.broadcastDiceState(diceManager.getSnapshot());
        networkManager?.broadcastDiceSeats(diceManager.seats);
    }

    function startManualPvPDuel() {
        if (diceManager.phase !== "idle" && diceManager.phase !== "finished") return;
        if (!diceManager.canManualStartPvP()) return;
        const started = diceManager.startPvPDuel(activeDiceWager);
        if (started) {
            synth.playChipSfx();
            diceTick++;
            syncDiceReactiveState();
            networkManager?.broadcastDiceState(diceManager.getSnapshot());
        }
    }

    function rollMyDiceTurn(forceAfk = false) {
        const targetRollerId = forceAfk ? diceManager.activeRollerId || myId : myId;
        const ok = diceManager.rollForCurrentTurn(targetRollerId, forceAfk);
        if (ok) {
            diceTick++;
            syncDiceReactiveState();
            networkManager?.broadcastDiceState(diceManager.getSnapshot());
        }
    }

    // --- 2. MEME ROULETTE ACTIONS ---
    function selectRouletteSector(betId: string, fromCanvasTile = false) {
        activeRouletteBet = betId;
        synth.playChipSfx();
        if (fromCanvasTile) {
            const rx = CASINO_STATIONS.roulette.interactX ?? CASINO_STATIONS.roulette.x;
            const ry = CASINO_STATIONS.roulette.interactY ?? CASINO_STATIONS.roulette.y;
            if (gridDistance(sim.x, sim.y, rx, ry) > 2.3) {
                sim.setWaypoints(
                    findPath(sim.x, sim.y, rx, ry + 0.2, COLLISION_MAP, getZoneMapSize("casino")),
                    "roulette"
                );
            } else {
                sim.clearWaypoints();
            }
        }
    }

    function spinRouletteWithBet() {
        if (rouletteManager.isSpinning) return;
        if (!ensureEnoughChips(selectedWager)) return;
        if (!activeRouletteBet) activeRouletteBet = "pepe";

        lockedRouletteBetId = activeRouletteBet;
        lockedRouletteWager = selectedWager;
        recordGameOutcome(-lockedRouletteWager, "neutral", 0);

        rouletteManager.spin();
        rouletteTick++;
        syncRouletteReactiveState();
    }

    // --- 3. CYBER BLACKJACK 21 ENGINE (House Edge: 6:5 Blackjack = 2.2x, Dealer wins ties on 17) ---
    const CARD_SUITS = ["♠", "♥", "♦", "♣"];
    const CARD_RANKS = [
        { r: "A", v: 11 },
        { r: "2", v: 2 },
        { r: "3", v: 3 },
        { r: "4", v: 4 },
        { r: "5", v: 5 },
        { r: "6", v: 6 },
        { r: "7", v: 7 },
        { r: "8", v: 8 },
        { r: "9", v: 9 },
        { r: "10", v: 10 },
        { r: "J", v: 10 },
        { r: "Q", v: 10 },
        { r: "K", v: 10 }
    ];

    function drawRandomCard(): PlayingCard {
        const suit = CARD_SUITS[Math.floor(Math.random() * CARD_SUITS.length)];
        const rankObj = CARD_RANKS[Math.floor(Math.random() * CARD_RANKS.length)];
        return { rank: rankObj.r, suit, value: rankObj.v };
    }

    function calculateHandTotal(hand: PlayingCard[]): number {
        let sum = 0;
        let aces = 0;
        for (const c of hand) {
            sum += c.value;
            if (c.rank === "A") aces++;
        }
        while (sum > 21 && aces > 0) {
            sum -= 10;
            aces--;
        }
        return sum;
    }

    function clearBlackjackTimers() {
        for (const t of bjDealerTimers) clearTimeout(t);
        bjDealerTimers = [];
    }

    function dealBlackjackHand() {
        if (!ensureEnoughChips(selectedWager)) return;
        clearBlackjackTimers();
        bjRoundSeq++;
        dealerAvatarSrc = getTransparentDealerDataUrl();
        bjCurrentBet = selectedWager;
        recordGameOutcome(-bjCurrentBet, "neutral", 0);
        casinoAudio.playCardDeal();

        bjPlayerHand = [drawRandomCard(), drawRandomCard()];
        bjDealerHand = [drawRandomCard(), drawRandomCard()];
        bjPhase = "player";

        const pTotal = calculateHandTotal(bjPlayerHand);
        if (pTotal === 21) {
            finishBlackjackHand(true);
        } else {
            bjMessage = `Your total is ${pTotal}. Hit, Stand, or Double Down!`;
        }
    }

    function blackjackHit() {
        if (bjPhase !== "player") return;
        casinoAudio.playCardDeal();
        bjPlayerHand = [...bjPlayerHand, drawRandomCard()];
        const total = calculateHandTotal(bjPlayerHand);
        if (total > 21) {
            bjPhase = "done";
            recordGameOutcome(0, "loss", 0);
            bjMessage = `💥 BUST (${total})! Unicorn House Dealer wins.`;
        } else if (total === 21) {
            blackjackStand();
        } else {
            bjMessage = `Your total is ${total}. Hit or Stand?`;
        }
    }

    function blackjackDoubleDown() {
        if (bjPhase !== "player" || bjPlayerHand.length !== 2) return;
        if (chips >= bjCurrentBet) {
            recordGameOutcome(-bjCurrentBet, "neutral", 0);
            bjCurrentBet *= 2;
        }
        casinoAudio.playCardDeal();
        bjPlayerHand = [...bjPlayerHand, drawRandomCard()];
        const total = calculateHandTotal(bjPlayerHand);
        if (total > 21) {
            bjPhase = "done";
            recordGameOutcome(0, "loss", 0);
            bjMessage = `💥 BUST on Double Down (${total})!`;
        } else {
            blackjackStand();
        }
    }

    function blackjackStand() {
        if (bjPhase !== "player") return;
        clearBlackjackTimers();
        const mySeq = ++bjRoundSeq;
        bjPhase = "dealer";
        bjMessage = "🃏 Dealer flips hole card...";
        casinoAudio.playCardFlip();

        const stepDealerDraw = () => {
            if (mySeq !== bjRoundSeq || bjPhase !== "dealer") return;
            const curTotal = calculateHandTotal(bjDealerHand);
            if (curTotal < 17) {
                casinoAudio.playCardDeal();
                bjDealerHand = [...bjDealerHand, drawRandomCard()];
                const nextTotal = calculateHandTotal(bjDealerHand);
                bjMessage =
                    nextTotal > 21
                        ? `💥 Dealer busts with ${nextTotal}!`
                        : `🦄 Dealer draws to ${nextTotal}...`;
                bjDealerTimers.push(window.setTimeout(stepDealerDraw, 550));
            } else {
                bjDealerTimers.push(
                    window.setTimeout(() => {
                        if (mySeq !== bjRoundSeq || bjPhase !== "dealer") return;
                        finishBlackjackHand(false);
                    }, 360)
                );
            }
        };

        bjDealerTimers.push(window.setTimeout(stepDealerDraw, 520));
    }

    function finishBlackjackHand(isNaturalBlackjack: boolean) {
        bjPhase = "done";
        const pTotal = calculateHandTotal(bjPlayerHand);
        const dTotal = calculateHandTotal(bjDealerHand);

        if (isNaturalBlackjack && dTotal !== 21) {
            const win = Math.round(bjCurrentBet * 2.2); // 6:5 Vegas Blackjack payout
            recordGameOutcome(win, "win", win - bjCurrentBet);
            triggerConfettiCelebration();
            hasHighRollerCrown = true;
            bjMessage = `🃏 BLACKJACK 21! You won +${win} $UWU (2.2x)!`;
            networkManager?.broadcastCasinoJackpot(myUsername, "Cyber Blackjack", win);
        } else if (dTotal > 21 || pTotal > dTotal) {
            const win = Math.round(bjCurrentBet * 1.9); // 5% House commission
            recordGameOutcome(win, "win", win - bjCurrentBet);
            bjMessage = `🏆 YOU WIN! (${pTotal} vs Dealer ${dTotal}) — Payout: +${win} $UWU!`;
        } else if (pTotal === dTotal && pTotal >= 19) {
            recordGameOutcome(bjCurrentBet, "neutral", 0);
            bjMessage = `🤝 PUSH (${pTotal} vs ${dTotal}) — Your ${bjCurrentBet} $UWU bet is returned.`;
        } else {
            recordGameOutcome(0, "loss", 0);
            bjMessage = `House Dealer wins (${dTotal} vs your ${pTotal}). Deal again!`;
        }
    }

    // --- 4. GOLDEN UWU SLOTS ENGINE (Weighted Reel Strip with ~9% House Edge) ---
    function drawWeightedSlotSymbol(): string {
        return SLOT_REEL_STRIP[Math.floor(Math.random() * SLOT_REEL_STRIP.length)];
    }

    function settleSlotSpin(seq: number) {
        if (seq <= settledSlotSpinSeq || !activeSlotSpin || activeSlotSpin.seq !== seq) return;
        settledSlotSpinSeq = seq;
        if (slotFallbackTimer) {
            clearTimeout(slotFallbackTimer);
            slotFallbackTimer = null;
        }
        const { bet, reels } = activeSlotSpin;
        slotReels = reels;
        isSlotSpinning = false;
        const [r1, r2, r3] = reels;

        if (r1 !== "💀" && r1 === r2 && r2 === r3) {
            const multMap: Record<string, number> = { "🍒": 4, "🐸": 8, "🚀": 15, "💎": 30, "🦄": 60 };
            const mult = multMap[r1] || 5;
            const win = bet * mult;
            recordGameOutcome(win, "win", win - bet);
            triggerConfettiCelebration();
            hasHighRollerCrown = true;
            slotMessage = `🎉 TRIPLE ${r1} JACKPOT! Won +${win} $UWU (${mult}x)!`;
            networkManager?.broadcastCasinoJackpot(myUsername, "Golden UwU Slots", win);
        } else if (r1 !== "💀" && r1 === r2) {
            // Only first 2 reels matching non-skull pays 1.6x (keeps overall RTP ~91%)
            const win = Math.round(bet * 1.6);
            recordGameOutcome(win, "win", win - bet);
            slotMessage = `✨ Front Pair [${r1} ${r2}]! Payout: +${win} $UWU (1.6x)!`;
        } else {
            recordGameOutcome(0, "loss", 0);
            slotMessage = `No payline match [${r1} ${r2} ${r3}]. House takes ${bet} $UWU!`;
        }
    }

    function spinSlotMachine() {
        if (isSlotSpinning) return;
        if (!ensureEnoughChips(selectedWager)) return;
        const bet = selectedWager;
        recordGameOutcome(-bet, "neutral", 0);
        const targetReels: [string, string, string] = [
            drawWeightedSlotSymbol(),
            drawWeightedSlotSymbol(),
            drawWeightedSlotSymbol()
        ];
        const seq = ++slotSpinSeq;
        activeSlotSpin = { seq, bet, reels: targetReels };
        isSlotSpinning = true;
        slotMessage = "🎰 Pulling Chrome Lever — Locking Reels...";

        if (slotFallbackTimer) clearTimeout(slotFallbackTimer);
        slotFallbackTimer = window.setTimeout(() => {
            settleSlotSpin(seq);
        }, 3300);
    }

    // --- 5. NEW GAME: ROCKET CRASH (8% House Edge Pareto Crash Curve, 60FPS RAF) ---
    function generateCrashPoint(): number {
        const r = Math.random();
        // 8% chance of immediate 1.00x launchpad explosion (House Edge!)
        if (r < 0.08) return 1.0;
        const raw = 0.92 / (1 - Math.random());
        return Math.min(50.0, Math.max(1.01, Math.floor(raw * 100) / 100));
    }

    function startRocketCrash() {
        if (crashPhase === "flying") return;
        if (!ensureEnoughChips(selectedWager)) return;

        crashBetAmount = selectedWager;
        recordGameOutcome(-crashBetAmount, "neutral", 0);
        crashTargetPoint = generateCrashPoint();
        crashMultiplier = 1.0;
        crashPhase = "flying";
        crashMessage = "🚀 ROCKET CLIMBING! Press SPACE or CASH OUT before explosion!";
        crashLastAudioMs = performance.now();
        casinoAudio.playRocketIgnition();

        if (crashTimerId) cancelAnimationFrame(crashTimerId);
        const startTs = performance.now();

        const stepFlight = (nowMs: number) => {
            if (crashPhase !== "flying") return;
            const elapsedSec = Math.max(0, (nowMs - startTs) / 1000);
            const nextMult = Math.floor(Math.pow(1.085, elapsedSec * 10) * 100) / 100;

            if (casinoAutoCashout !== null && nextMult >= casinoAutoCashout && casinoAutoCashout <= crashTargetPoint) {
                crashMultiplier = casinoAutoCashout;
                cashOutRocketCrash();
                return;
            }

            if (nextMult >= crashTargetPoint) {
                crashTimerId = null;
                crashMultiplier = crashTargetPoint;
                crashPhase = "crashed";
                crashHistory = [crashTargetPoint, ...crashHistory.slice(0, 9)];
                casinoAudio.playRocketExplosion();
                recordGameOutcome(0, "loss", 0);
                crashMessage = `💥 EXPLODED at ${crashTargetPoint.toFixed(2)}x!`;
            } else {
                crashMultiplier = nextMult;
                const pulseIntervalMs = Math.max(95, 300 - Math.min(200, (nextMult - 1) * 40));
                if (nowMs - crashLastAudioMs >= pulseIntervalMs) {
                    crashLastAudioMs = nowMs;
                    casinoAudio.playRocketClimbPulse(nextMult);
                }
                crashTimerId = requestAnimationFrame(stepFlight);
            }
        };

        crashTimerId = requestAnimationFrame(stepFlight);
    }

    function cashOutRocketCrash() {
        if (crashPhase !== "flying") return;
        if (crashTimerId) {
            cancelAnimationFrame(crashTimerId);
            crashTimerId = null;
        }
        crashPhase = "cashed_out";
        const win = Math.round(crashBetAmount * crashMultiplier);
        crashHistory = [crashTargetPoint, ...crashHistory.slice(0, 9)];
        recordGameOutcome(win, "win", win - crashBetAmount);
        casinoAudio.playCashoutChime();
        if (crashMultiplier >= 2.5) {
            casinoAudio.playWinFanfare(crashMultiplier >= 5 ? "jackpot" : "big");
            triggerConfettiCelebration();
        }
        crashMessage = `💰 CASHED OUT at ${crashMultiplier.toFixed(2)}x! Won +${win} $UWU! (Crashed at ${crashTargetPoint.toFixed(2)}x)`;
    }

    // --- 6. BALANCED CYBER MINES 5x5 (Strict 10% House Edge Hypergeometric Multiplier) ---
    function computeMinesMultiplier(bombs: number, safePicks: number): number {
        if (safePicks <= 0) return 1.0;
        let survivalProb = 1.0;
        for (let i = 0; i < safePicks; i++) {
            survivalProb *= (25 - bombs - i) / (25 - i);
        }
        // Strict 10% House Edge (90% RTP) at every pick count
        const rawMult = 0.9 / Math.max(0.0001, survivalProb);
        return Math.min(250, Math.max(1.08, Math.floor(rawMult * 100) / 100));
    }

    const minesCurrentMultiplier = $derived(computeMinesMultiplier(minesBombCount, minesSafeClicks));
    const minesNextMultiplier = $derived(
        minesSafeClicks < 25 - minesBombCount
            ? computeMinesMultiplier(minesBombCount, minesSafeClicks + 1)
            : minesCurrentMultiplier
    );

    function startCyberMines() {
        if (minesPhase === "playing") return;
        if (!ensureEnoughChips(selectedWager)) return;

        minesBetAmount = selectedWager;
        recordGameOutcome(-minesBetAmount, "neutral", 0);
        casinoAudio.playChipClack(2);

        // Generate unique random bomb positions on the 25-tile grid
        const indices = Array.from({ length: 25 }, (_, i) => i);
        for (let i = indices.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [indices[i], indices[j]] = [indices[j], indices[i]];
        }
        minesBombLocations = indices.slice(0, minesBombCount);
        minesRevealed = Array(25).fill("hidden");
        minesSafeClicks = 0;
        minesPhase = "playing";
        minesMessage = `💎 Uncover gems! Next safe pick pays ${computeMinesMultiplier(minesBombCount, 1).toFixed(2)}x (${minesBombCount} Mines hidden).`;
    }

    function clickMinesTile(idx: number) {
        if (minesPhase !== "playing") return;
        if (minesRevealed[idx] !== "hidden") return;

        const nextGrid = [...minesRevealed];
        if (minesBombLocations.includes(idx)) {
            // Hit a Cyber Mine — House wins the wager, reveal all bombs
            for (let i = 0; i < 25; i++) {
                if (minesBombLocations.includes(i)) nextGrid[i] = "bomb";
            }
            minesRevealed = nextGrid;
            minesPhase = "exploded";
            recordGameOutcome(0, "loss", 0);
            minesMessage = `💥 BOOM! Hit a Cyber Mine on tile #${idx + 1}. House takes ${minesBetAmount} $UWU!`;
        } else {
            nextGrid[idx] = "gem";
            minesRevealed = nextGrid;
            minesSafeClicks++;
            const curMult = computeMinesMultiplier(minesBombCount, minesSafeClicks);
            const maxSafe = 25 - minesBombCount;
            if (minesSafeClicks >= maxSafe) {
                cashOutCyberMines();
            } else {
                const nxtMult = computeMinesMultiplier(minesBombCount, minesSafeClicks + 1);
                minesMessage = `💎 ${minesSafeClicks} Gem${minesSafeClicks > 1 ? "s" : ""} found (${curMult.toFixed(2)}x)! Cash out +${Math.round(minesBetAmount * curMult)} $UWU or risk for ${nxtMult.toFixed(2)}x!`;
            }
        }
    }

    function cashOutCyberMines() {
        if (minesPhase !== "playing" || minesSafeClicks <= 0) return;
        const mult = computeMinesMultiplier(minesBombCount, minesSafeClicks);
        const payout = Math.round(minesBetAmount * mult);
        const nextGrid = [...minesRevealed];
        for (let i = 0; i < 25; i++) {
            if (minesBombLocations.includes(i) && nextGrid[i] === "hidden") {
                nextGrid[i] = "bomb";
            }
        }
        minesRevealed = nextGrid;
        minesPhase = "cashed_out";
        recordGameOutcome(payout, "win", payout - minesBetAmount);
        if (mult >= 2.2) {
            triggerConfettiCelebration();
            hasHighRollerCrown = true;
            networkManager?.broadcastCasinoJackpot(myUsername, "Cyber Mines", payout);
        }
        minesMessage = `💰 CASHED OUT at ${mult.toFixed(2)}x! Won +${payout} $UWU (${minesSafeClicks} Gems)!`;
    }

    // --- 7. 3-CABINET ANTI-SATURATION ARCADE HANDLERS ---
    function openArcadeModal(defaultCab?: ArcadeCabinetId) {
        if (!requireXAuth("Sign in with 𝕏 to play Retro Arcade & climb leaderboards.")) return;
        autoMinimizeSynthIfOpen();
        void ensureArcadeModalLoaded();
        activeArcadeCabinet = defaultCab ?? findNearestArcadeCabinet(sim.x, sim.y);
        showArcadeModal = true;
        loadCabinetBoards(getDailyPeriodKey(), 10).then((boards) => {
            arcadeBoards = boards;
        });
    }

    function closeArcadeModal() {
        showArcadeModal = false;
    }

    function payArcadeEntryIfTokenMode(): boolean {
        if (!ensureEnoughChips(ARCADE_TOKEN_COST)) return false;
        recordGameOutcome(-ARCADE_TOKEN_COST, "neutral", 0);
        return true;
    }

    async function handleArcadeRunCompleted(result: {
        gameId: ArcadeCabinetId;
        score: number;
        targetScore: number;
        playMode: "free" | "token";
        ghostJson: Record<string, unknown> | null;
    }) {
        const gameLabel =
            result.gameId === "snake"
                ? "Hyper Snake '98"
                : result.gameId === "breaker"
                  ? "Neon Breaker Overdrive"
                  : "Coin Rush '98";
        const compactAvatar = toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits);
        const res = await submitCabinetScore({
            gameId: result.gameId,
            dailyPeriod: getDailyPeriodKey(),
            userId: myId || myUsername,
            username: myUsername,
            avatarUrl: compactAvatar,
            avatarTraits: $userProfile?.avatar_traits,
            score: result.score,
            ghostJson: result.ghostJson
        });
        arcadeBoards = res.boards;

        if (result.playMode === "token") {
            if (result.score >= result.targetScore) {
                const bounty = res.beatDailyChampion || res.isNewDailyRecord ? ARCADE_CHAMPION_BONUS : 0;
                const payout = ARCADE_TARGET_PAYOUT + bounty;
                recordGameOutcome(payout, "win", result.score);
                synth.playWinFanfare();
                triggerConfettiCelebration();
                showToast(
                    bounty > 0
                        ? `👑 ${gameLabel} CHAMPION BOUNTY! Won +${payout} $UWU (${result.score} pts)!`
                        : `🕹️ ${gameLabel} TARGET BEAT (${result.score} >= ${result.targetScore})! Won +${payout} $UWU!`,
                    6000
                );
            } else {
                recordGameOutcome(0, "loss", result.score);
                showToast(
                    `🕹️ ${gameLabel} Score: ${result.score}/${result.targetScore}. Needed ${result.targetScore} pts for ${ARCADE_TARGET_PAYOUT} $UWU.`,
                    4500
                );
            }
        } else if (res.isNewDailyRecord && result.score > 0) {
            synth.playWinFanfare();
            showToast(`👑 NEW DAILY #1 on ${gameLabel}: ${result.score} PTS!`, 4500);
        }

        if (res.isNewPersonalBest && result.score > 0 && myUsername) {
            networkManager?.broadcastForestEvent({
                kind: "arcade_highscore",
                gameId: result.gameId,
                gameLabel,
                entry: {
                    user_id: myId || myUsername,
                    username: myUsername.replace(/^@/, "").toLowerCase(),
                    avatar_url: compactAvatar,
                    score: Math.round(result.score),
                    updated_at: new Date().toISOString()
                },
                isRecord: res.isNewDailyRecord
            });
        }
    }

    // --- INTERACTIVE WILD FIREFLY NET CATCHER MINIGAME & 24-HOUR SKY WISH LANTERNS ---
    function persistFireflyJarCount(nextCount: number) {
        fireflyJarCount = Math.max(0, nextCount);
        if (typeof window !== "undefined" && myUsername) {
            try {
                localStorage.setItem(
                    `pfpuwu_firefly_jar_${myUsername.toLowerCase()}`,
                    String(fireflyJarCount)
                );
            } catch {}
        }
    }

    function stopFireflyCatcherTimers() {
        if (catcherTimerId) {
            clearInterval(catcherTimerId);
            catcherTimerId = null;
        }
        if (catcherCountdownId) {
            clearInterval(catcherCountdownId);
            catcherCountdownId = null;
        }
    }

    function openFireflyCatcher(wildFlyId: number | null = null) {
        activeWildFireflyId = wildFlyId;
        showFireflyCatcherModal = true;
        startFireflyCatcherGame();
    }

    function closeFireflyCatcher() {
        stopFireflyCatcherTimers();
        showFireflyCatcherModal = false;
    }

    function startFireflyCatcherGame() {
        stopFireflyCatcherTimers();
        synth.playNatureChimeSfx();
        catcherHits = 0;
        catcherTimeLeft = 10;
        catcherPhase = "playing";
        catcherSwingCooldownUntil = 0;
        catcherSwingAnimUntil = 0;
        catcherStatusMsg = "Aim your net over the darting ✨ Firefly and click / press SPACE (3x to capture)!";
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
                // 28% chance of brief 0.45s Sweet-Spot hover, otherwise erratic high-speed dart!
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
                stopFireflyCatcherTimers();
                synth.playDiceRollSfx();
                catcherStatusMsg = "✨ Whoosh! The wild firefly darted up into the forest canopy! Try again.";
            }
        }, 1000);
    }

    function handleCatcherPointerMove(e: MouseEvent | TouchEvent) {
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

    function swingFireflyNet(e?: MouseEvent | TouchEvent) {
        if (e) {
            handleCatcherPointerMove(e);
        }
        if (catcherPhase !== "playing") return;
        const now = Date.now();
        if (now < catcherSwingCooldownUntil) return;

        catcherSwingAnimUntil = now + 220;

        // Check if player hit a stinging wasp/bat decoy first
        const hitDecoy = catcherDecoys.find(
            (d) => Math.hypot(d.x - catcherNetPos.x, d.y - catcherNetPos.y) <= 22
        );
        if (hitDecoy) {
            synth.playDiceRollSfx();
            catcherTimeLeft = Math.max(1, catcherTimeLeft - 1);
            catcherSwingCooldownUntil = now + 650;
            catcherStatusMsg = `🐝 Ouch! Netted a ${hitDecoy.icon} decoy (-1s & brief net stun)!`;
            return;
        }

        const dist = Math.hypot(catcherTarget.x - catcherNetPos.x, catcherTarget.y - catcherNetPos.y);
        const catchRadius = catcherTarget.isSweetSpot ? 32 : 25;

        if (dist <= catchRadius) {
            catcherHits++;
            synth.playNatureChimeSfx();
            if (catcherHits >= CATCHER_REQUIRED_HITS) {
                catcherPhase = "won";
                stopFireflyCatcherTimers();
                persistFireflyJarCount(fireflyJarCount + 1);
                if (activeWildFireflyId !== null) {
                    const wf = sim.wildFireflies.find((f) => f.id === activeWildFireflyId);
                    if (wf) wf.respawnUntil = Date.now() + 14000;
                }
                triggerEmote("✨");
                for (let i = 0; i < 20; i++) {
                    sim.particles.push({
                        x: sim.x + (Math.random() - 0.5) * 3,
                        y: sim.y + (Math.random() - 0.5) * 3,
                        vx: (Math.random() - 0.5) * 0.09,
                        vy: (Math.random() - 0.5) * 0.09,
                        color: "#ccff66",
                        size: 4,
                        life: 0,
                        maxLife: 60
                    });
                }
                catcherStatusMsg = `🫙 CAPTURED! You now have ${fireflyJarCount} ✨ Firefly${fireflyJarCount === 1 ? "" : "s"} in your jar!`;
                showToast(`🦋 Caught a wild Firefly! (🫙 ${fireflyJarCount} in Jar — Visit the Shrine to light a 24h Lantern!)`, 5000);
            } else {
                // Firefly darts to a new spot and speeds up!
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
            synth.playCardSfx();
            catcherSwingCooldownUntil = now + 520;
            catcherStatusMsg = "💨 Missed! Wait 0.5s for net recovery and time your swing!";
        }
    }

    function openLanternSanctuary() {
        openParkSeat("wishes");
    }

    async function handleReleaseParkWish(wishText: string, color: LanternColor, tier: LanternTier) {
        if (isReleasingLantern) return;
        const wish = wishText.trim();
        if (!wish) {
            showToast("🏮 Write a message for your 24-hour Sky Wish Lantern first!", 3500);
            return;
        }

        const tierCost = tier === "aurora" ? 1000 : tier === "gold" ? 250 : 0;
        let usedFireflySkip = false;
        if (tier === "paper") {
            if (paperCooldownRemainingSec > 0) {
                if (fireflyJarCount > 0) {
                    persistFireflyJarCount(fireflyJarCount - 1);
                    usedFireflySkip = true;
                } else {
                    showToast("⏳ Paper Wish on cooldown — catch a Firefly or light a Gold/Aurora Wish!", 4000);
                    return;
                }
            }
        } else if (chips < tierCost) {
            showToast(`💸 Need ${tierCost.toLocaleString()} $UWU chips for a ${tier.toUpperCase()} Wish!`, 3500);
            return;
        }

        isReleasingLantern = true;
        if (tierCost > 0) {
            recordGameOutcome(-tierCost, "neutral", 0);
        } else if (!usedFireflySkip) {
            const nowTs = Date.now();
            lastPaperWishAtMs = nowTs;
            parkClockNowMs = nowTs;
            if (typeof window !== "undefined" && myUsername) {
                try {
                    localStorage.setItem(`pfpuwu_last_paper_wish_${myUsername.toLowerCase()}`, String(nowTs));
                } catch {}
            }
        }

        casinoAudio.playLanternRelease(tier);
        if (tier !== "paper") triggerConfettiCelebration();

        const nowMs = Date.now();
        const newLantern: WishLanternRecord = {
            id: `lantern_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
            user_id: myId || myUsername,
            username: myUsername.replace(/^@/, "").toLowerCase(),
            wish: wish.slice(0, 120),
            color,
            tier,
            tips_total: 0,
            created_at: new Date(nowMs).toISOString(),
            expires_at: new Date(nowMs + WISH_LANTERN_TTL_MS).toISOString(),
            likes: []
        };

        wishLanterns = await saveNewWishLantern(newLantern);
        isReleasingLantern = false;

        speechBubble = { text: `🏮 ${wish}`, expiresAt: Date.now() + 7000 };
        networkManager?.broadcastForestEvent({
            kind: "firefly_wish",
            user: myUsername,
            wish,
            lantern: newLantern
        });
        showToast(
            tier === "aurora"
                ? "🌌 AURORA WISH broadcast across Sakura Park & the Casino!"
                : tier === "gold"
                  ? "🪙 Gold Imperial Wish pinned to the 24h Sky Shrine!"
                  : usedFireflySkip
                    ? "🦋 Used 1 Firefly to bypass cooldown — Paper Wish released!"
                    : "🏮 Sky Wish Lantern released into the Sakura night!",
            5000
        );
    }

    async function handleGlowLantern(lanternId: string) {
        if (!myUsername) return;
        casinoAudio.playChipClack(1);
        wishLanterns = await toggleWishLanternGlow(lanternId, myUsername);
        networkManager?.broadcastForestEvent({
            kind: "lantern_glow",
            lanternId,
            user: myUsername
        });
    }

    async function handleTipLanternAuthor(lantern: WishLanternRecord, amount: number) {
        const cleanMe = myUsername.replace(/^@/, "").toLowerCase();
        if (!cleanMe || lantern.username === cleanMe) {
            showToast("🏮 You cannot tip your own wish lantern!", 3000);
            return;
        }
        if (chips < amount) {
            showToast(`💸 Need ${amount.toLocaleString()} $UWU to tip @${lantern.username}!`, 3000);
            return;
        }

        const snap = buildMyEconomySnapshot();
        const res = await executeUwuTransfer(snap, lantern.username, amount, `🏮 Tip on wish`);
        if (!res.ok) {
            showToast(res.error || "Failed to send tip.", 3200);
            return;
        }

        chips = res.newBalance;
        const updatedSnap = buildMyEconomySnapshot();
        // transfer_uwu_chips already committed atomically; avoid clobbering concurrent transfers via full-row UPSERT
        saveLocalPlayerStats(updatedSnap);
        networkManager?.broadcastStats(updatedSnap);
        if (res.record) networkManager?.broadcastUwuTransfer(res.record);

        casinoAudio.playCashoutChime();
        wishLanterns = await recordWishLanternTip(lantern.id, amount, myUsername);
        networkManager?.broadcastForestEvent({
            kind: "lantern_tip",
            lanternId: lantern.id,
            amount,
            user: myUsername
        });
        showToast(`🪙 Tipped +${amount} $UWU to @${lantern.username}'s Sky Wish!`, 4200);
    }

    async function handleCreateDebate(prompt: string, sideA: string, sideB: string) {
        const cleanPrompt = prompt.trim();
        if (!cleanPrompt) return;
        const CREATE_COST = 100;
        if (chips < CREATE_COST) {
            showToast(`💸 Need ${CREATE_COST} $UWU to ignite a new 24h Hot Take!`, 3500);
            return;
        }
        recordGameOutcome(-CREATE_COST, "neutral", 0);
        casinoAudio.playLanternRelease("gold");

        const nowMs = Date.now();
        const cleanUser = myUsername.replace(/^@/, "").toLowerCase() || "anon";
        const newDebate: BonfireDebateRecord = {
            id: `debate_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
            author: cleanUser,
            prompt: cleanPrompt.slice(0, 120),
            sideA: (sideA.trim() || "BASED").slice(0, 22).toUpperCase(),
            sideB: (sideB.trim() || "COPE").slice(0, 22).toUpperCase(),
            votesA: [cleanUser],
            votesB: [],
            stakeA: CREATE_COST,
            stakeB: 0,
            replies: [],
            created_at: new Date(nowMs).toISOString(),
            expires_at: new Date(nowMs + WISH_LANTERN_TTL_MS).toISOString()
        };

        sakuraDebates = await saveNewBonfireDebate(newDebate);
        const createdDebate = sakuraDebates.find((d) => d.id === newDebate.id) || newDebate;
        networkManager?.broadcastForestEvent({
            kind: "debate_update",
            debate: createdDebate,
            notice: `🔥 @${myUsername} ignited a Bonfire Hot Take: "${newDebate.prompt}"`
        });
        showToast("🔥 Ignited new 24h Bonfire Hot Take!", 4000);
    }

    async function handleVoteOrStakeDebate(debateId: string, side: "A" | "B", stakeAmount: number) {
        if (stakeAmount > 0) {
            if (chips < stakeAmount) {
                showToast(`💸 Need ${stakeAmount} $UWU to back Side ${side}!`, 3000);
                return;
            }
            recordGameOutcome(-stakeAmount, "neutral", 0);
            casinoAudio.playChipClack(2);
        } else {
            casinoAudio.playChipClack(1);
        }
        sakuraDebates = await voteOrStakeBonfireDebate(debateId, myUsername, side, stakeAmount);
        const updatedDebate = sakuraDebates.find((d) => d.id === debateId);
        networkManager?.broadcastForestEvent({
            kind: "debate_update",
            ...(updatedDebate ? { debate: updatedDebate } : {})
        });
    }

    async function handlePostDebateReply(debateId: string, side: "A" | "B", text: string) {
        const cleanText = text.trim();
        if (!cleanText) return;
        casinoAudio.playGomokuStone();
        const reply: DebateReply = {
            id: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            username: myUsername.replace(/^@/, "").toLowerCase() || "anon",
            side,
            text: cleanText.slice(0, 140),
            created_at: new Date().toISOString(),
            based: [],
            ratio: []
        };
        sakuraDebates = await addBonfireDebateReply(debateId, reply);
        speechBubble = { text: `🔥 ${cleanText.slice(0, 80)}`, expiresAt: Date.now() + 6000 };
        const updatedDebate = sakuraDebates.find((d) => d.id === debateId);
        networkManager?.broadcastForestEvent({
            kind: "debate_update",
            ...(updatedDebate ? { debate: updatedDebate } : {})
        });
    }

    async function handleReactDebateReply(debateId: string, replyId: string, kind: "based" | "ratio") {
        casinoAudio.playChipClack(1);
        sakuraDebates = await toggleDebateReplyReaction(debateId, replyId, myUsername, kind);
        const updatedDebate = sakuraDebates.find((d) => d.id === debateId);
        networkManager?.broadcastForestEvent({
            kind: "debate_update",
            ...(updatedDebate ? { debate: updatedDebate } : {})
        });
    }

    function handleParkDeductWager(wager: number): boolean {
        if (wager <= 0 || chips < wager) {
            showToast(`💸 Need ${wager.toLocaleString()} $UWU to enter this round!`, 3000);
            return false;
        }
        recordGameOutcome(-wager, "neutral", 0);
        return true;
    }

    async function handleSettleDojoWin(
        game: "revolver" | "gomoku",
        payout: number,
        wager: number,
        headline: string
    ) {
        const net = Math.max(0, Math.round(payout - wager));
        recordGameOutcome(payout, "win", net);
        dojoWinStreak += 1;
        triggerConfettiCelebration();
        if (myUsername) {
            dojoLeaderboard = await recordDojoVictory(myUsername, game, dojoWinStreak, net);
        }
        networkManager?.broadcastForestEvent({
            kind: "dojo_win",
            user: myUsername,
            game,
            payout,
            headline
        });
    }

    function handleSyncChipsFromServer(nextChips: number) {
        if (!Number.isFinite(nextChips)) return;
        const rounded = Math.max(0, Math.round(nextChips));
        if (rounded === chips) return;
        chips = rounded;
        const snap = buildMyEconomySnapshot();
        saveLocalPlayerStats(snap);
        networkManager?.broadcastStats(snap);
    }

    function handleSettleDojoLoss(skipLocalChipUpdate = false) {
        dojoWinStreak = 0;
        if (skipLocalChipUpdate) {
            myLosses++;
            const snap = buildMyEconomySnapshot();
            saveLocalPlayerStats(snap);
            networkManager?.broadcastStats(snap);
            return;
        }
        recordGameOutcome(0, "loss", 0);
    }

    async function handleSettlePvPWin(
        payout: number,
        wager: number,
        opponentUsername: string,
        serverChips?: number
    ) {
        if (typeof serverChips === "number") {
            const net = Math.max(0, Math.round(payout - wager));
            chips = Math.max(0, Math.round(serverChips));
            myWins++;
            myNetProfit = Math.round(myNetProfit + net);
            if (net > myHighScore) myHighScore = net;
            const snap = buildMyEconomySnapshot();
            saveLocalPlayerStats(snap);
            networkManager?.broadcastStats(snap);
            dojoWinStreak += 1;
            triggerConfettiCelebration();
            if (myUsername) {
                dojoLeaderboard = await recordDojoVictory(myUsername, "revolver", dojoWinStreak, net);
            }
            networkManager?.broadcastForestEvent({
                kind: "dojo_win",
                user: myUsername,
                game: "revolver",
                payout,
                headline: `PvP Duel vs @${opponentUsername}`
            });
            return;
        }
        await handleSettleDojoWin("revolver", payout, wager, `PvP Duel vs @${opponentUsername}`);
    }

    async function handleSettleRace(
        won: boolean,
        payout: number,
        wager: number,
        koiName: string,
        mult: number
    ) {
        if (won && payout > 0) {
            const net = Math.max(0, Math.round(payout - wager));
            recordGameOutcome(payout, "win", net);
            if (mult >= 5) triggerConfettiCelebration();
            const rec: KoiDerbyRecord = {
                id: `derby_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                username: myUsername.replace(/^@/, "").toLowerCase() || "anon",
                koi_name: koiName,
                multiplier: mult,
                payout,
                created_at: new Date().toISOString()
            };
            derbyRecords = await saveKoiDerbyRecord(rec);
            if (payout >= 300) {
                networkManager?.broadcastForestEvent({
                    kind: "koi_derby_win",
                    user: myUsername,
                    koiName,
                    payout
                });
            }
        } else {
            recordGameOutcome(0, "loss", 0);
        }
    }

    // --- K7 UNIFIED INTERACTIVE SCREEN-SPACE PICKER (Click & Hover Share One Source!) ---
    function isInteractiveObject(obj: WorldObject): boolean {
        switch (obj.type) {
            case 'dice_table':
            case 'roulette_wheel':
            case 'blackjack_table':
            case 'slot_machine':
            case 'crash_rocket':
            case 'mines_table':
            case 'dj_booth':
            case 'arcade_cabinet':
            case 'graffiti_wall':
            case 'museum_pedestal':
            case 'campfire_pit':
            case 'picnic_table':
            case 'koi_dock':
            case 'canoe_prop':
            case 'firefly_shrine':
                return true;
            default:
                return false;
        }
    }

    function getMuseumApproachPoint(ped: { x: number; y: number }): { x: number; y: number } {
        const size = getZoneMapSize('museum');
        if (ped.y >= size - 2.0) return { x: ped.x, y: ped.y - 1.2 };
        if (ped.y <= 2.0) return { x: ped.x, y: ped.y + 1.2 };
        if (ped.x >= size - 2.0) return { x: ped.x - 1.2, y: ped.y };
        if (ped.x <= 2.0) return { x: ped.x + 1.2, y: ped.y };
        // Rotunda pedestal: pick closest side facing the player
        const candidates = [
            { x: ped.x, y: ped.y + 1.15 },
            { x: ped.x, y: ped.y - 1.15 },
            { x: ped.x + 1.15, y: ped.y },
            { x: ped.x - 1.15, y: ped.y }
        ];
        candidates.sort((a, b) => gridDistance(sim.x, sim.y, a.x, a.y) - gridDistance(sim.x, sim.y, b.x, b.y));
        return candidates[0];
    }

    function pickInteractiveAtScreen(screenX: number, screenY: number): WorldObject | null {
        const zone = sim.zone;
        const objectsList =
            zone === "forest" ? FOREST_OBJECTS : zone === "museum" ? MUSEUM_OBJECTS : WORLD_OBJECTS;
        const interactive = objectsList
            .filter(isInteractiveObject)
            .sort(
                (a, b) =>
                    calculateDepth(b.x, b.y, b.z || 0, b.depthOffset || 0) -
                    calculateDepth(a.x, a.y, a.z || 0, a.depthOffset || 0)
            );
        const dpr = currentCanvasDpr || 1;
        for (const obj of interactive) {
            const sc = gridToScreen(obj.x, obj.y, 0, sim.cameraX, sim.cameraY, canvasWidth, canvasHeight);
            const elev = getVisualElevationPx(zone, obj.x, obj.y, false);
            const sx = snapPx(sc.x, dpr);
            const sy = snapPx(sc.y + elev, dpr);
            const hasArt =
                obj.type === "museum_pedestal" &&
                Boolean(
                    museumState.spots[obj.data?.spotNumber || 1] &&
                        isValidArtworkItem(museumState.spots[obj.data?.spotNumber || 1])
                );
            const rect = getPropVisualRect(obj, sx, sy, zone, hasArt);
            // Slightly tighten horizontal hit box on wide tables so adjacent floor clicks walk cleanly
            const padX = obj.type === "museum_pedestal" || obj.type === "graffiti_wall" ? 0 : Math.round((rect.right - rect.left) * 0.07);
            if (screenX < rect.left + padX || screenX > rect.right - padX || screenY < rect.top || screenY > rect.bottom) {
                continue;
            }
            // Faded-canopy click-through strictly for non-museum props beyond interactRadius
            if (obj.type !== "museum_pedestal" && getPropFadeAlpha(obj.id) < 0.7) {
                const dist = gridDistance(sim.x, sim.y, obj.x, obj.y);
                if (dist > 3.2 && screenY < sy - 26) continue;
            }
            return obj;
        }
        return null;
    }

    function dispatchPickedObject(obj: WorldObject) {
        const activeSize = getZoneMapSize(sim.zone);
        const activeCollision =
            sim.zone === "forest"
                ? FOREST_COLLISION_MAP
                : sim.zone === "museum"
                  ? MUSEUM_COLLISION_MAP
                  : COLLISION_MAP;

        if (sim.zone === "museum" && obj.type === "museum_pedestal") {
            const spotNum = obj.data?.spotNumber || 1;
            if (gridDistance(sim.x, sim.y, obj.x, obj.y) <= 3.3) {
                openMuseumSpotInspector(spotNum, "inspect");
                return;
            }
            const dest = getMuseumApproachPoint(obj);
            sim.setWaypoints(
                findPath(sim.x, sim.y, dest.x, dest.y, MUSEUM_COLLISION_MAP, activeSize, "museum"),
                `museum_spot_${spotNum}`
            );
            return;
        }

        if (sim.zone === "casino") {
            if (obj.type === "arcade_cabinet") {
                const cabId: ArcadeCabinetId = obj.id.endsWith("3")
                    ? "coin"
                    : obj.id.endsWith("2")
                      ? "breaker"
                      : "snake";
                const cab = ARCADE_CABINETS[cabId];
                if (gridDistance(sim.x, sim.y, cab.x, cab.y) <= 3.6) {
                    openArcadeModal(cabId);
                    return;
                }
                sim.setWaypoints(
                    findPath(sim.x, sim.y, cab.approach.x, cab.approach.y, activeCollision, activeSize, "casino"),
                    `arcade_${cabId}`
                );
                return;
            }
            const mapTypeToStation: Partial<Record<WorldObject["type"], keyof typeof CASINO_STATIONS>> = {
                dj_booth: "dj",
                graffiti_wall: "graffiti",
                dice_table: "dice",
                roulette_wheel: "roulette",
                crash_rocket: "crash",
                blackjack_table: "blackjack",
                slot_machine: "slots",
                mines_table: "mines"
            };
            const stKey = mapTypeToStation[obj.type];
            if (!stKey) return;
            const st = CASINO_STATIONS[stKey];
            const dist = getDistanceToStation(st, sim.x, sim.y);
            if (dist <= st.interactRadius + 0.8) {
                if (st.id === "graffiti") openGraffitiModal();
                else if (st.id === "dj") {
                    openDjOrSynthUi(false);
                } else if (isCasinoStationId(st.id)) {
                    openCasinoSeat(st.id);
                }
                return;
            }
            sim.setWaypoints(
                findPath(sim.x, sim.y, st.teleport.x, st.teleport.y, activeCollision, activeSize, "casino"),
                st.pendingTarget
            );
            return;
        }

        if (sim.zone === "forest") {
            const mapTypeToForest: Partial<Record<WorldObject["type"], keyof typeof FOREST_STATIONS>> = {
                campfire_pit: "campfire",
                picnic_table: "picnic",
                koi_dock: "fishing",
                canoe_prop: "fishing",
                firefly_shrine: "fireflies"
            };
            const stKey = mapTypeToForest[obj.type];
            if (!stKey) return;
            const st = FOREST_STATIONS[stKey];
            const dist = getDistanceToStation(st, sim.x, sim.y);
            if (dist <= st.interactRadius + 0.7) {
                if (st.id === "campfire") openParkSeat("debates");
                else if (st.id === "picnic") openParkSeat("dojo");
                else if (st.id === "fishing") openParkSeat("derby");
                else if (st.id === "fireflies") openParkSeat("wishes");
                return;
            }
            sim.setWaypoints(
                findPath(sim.x, sim.y, st.teleport.x, st.teleport.y, activeCollision, activeSize, "forest"),
                st.pendingTarget
            );
        }
    }

    // --- POINTER & PATHFINDING NAVIGATION (R7: drag-safe offsetX/Y + rAF coalesced hover picking) ---
    let hoverPickRafId: number | null = null;
    let pendingHoverRawX = 0;
    let pendingHoverRawY = 0;

    function runPendingHoverPick() {
        hoverPickRafId = null;
        if (!canvasElement) return;
        const screenX = (pendingHoverRawX - canvasWidth / 2) / cameraZoom + canvasWidth / 2;
        const screenY = (pendingHoverRawY - canvasHeight / 2) / cameraZoom + canvasHeight / 2;
        const hitObj = pickInteractiveAtScreen(screenX, screenY);
        sim.hoveredObjectId = hitObj?.id ?? null;

        const grid = screenToGrid(screenX, screenY, sim.cameraX, sim.cameraY, canvasWidth, canvasHeight);
        const gx = Math.floor(grid.x);
        const gy = Math.floor(grid.y);
        const size = getZoneMapSize(sim.zone);
        if (gx >= 0 && gx < size && gy >= 0 && gy < size) {
            sim.hoveredTile = { x: gx, y: gy };
        } else {
            sim.hoveredTile = null;
        }
    }

    function handleCanvasPointerMove(e: MouseEvent) {
        if (!canvasElement || $isDraggingAnyWindow) return;
        // e.offsetX/Y avoids synchronous getBoundingClientRect() reflow on every mousemove!
        pendingHoverRawX = e.offsetX;
        pendingHoverRawY = e.offsetY;
        if (hoverPickRafId === null) {
            hoverPickRafId = requestAnimationFrame(runPendingHoverPick);
        }
    }

    function handleCanvasPointerLeave() {
        if (hoverPickRafId !== null) {
            cancelAnimationFrame(hoverPickRafId);
            hoverPickRafId = null;
        }
        sim.hoveredTile = null;
        sim.hoveredObjectId = null;
    }

    function handleCanvasPointerDown(e: MouseEvent | TouchEvent) {
        if (!canvasElement || e.target !== canvasElement) return;

        closeAllHudPopovers();
        if (openCasinoTable !== null || openParkStation !== null) return;

        voiceManager?.unlockAudio();

        if (isChatFocused || document.activeElement === chatInputEl) {
            chatInputEl?.blur();
            isChatFocused = false;
        }

        const rect = canvasElement.getBoundingClientRect();
        const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
        const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

        const rawX = clientX - rect.left;
        const rawY = clientY - rect.top;
        const screenX = (rawX - canvasWidth / 2) / cameraZoom + canvasWidth / 2;
        const screenY = (rawY - canvasHeight / 2) / cameraZoom + canvasHeight / 2;

        // Stage 1: Front-to-back interactive screen-space sprite picking
        const hitObj = pickInteractiveAtScreen(screenX, screenY);
        if (hitObj) {
            dispatchPickedObject(hitObj);
            return;
        }

        // Stage 2: Ground-plane mats, dice seats (walk-then-sit if distant!), pond water, or walk
        const gridPos = screenToGrid(screenX, screenY, sim.cameraX, sim.cameraY, canvasWidth, canvasHeight);
        const gx = Math.floor(gridPos.x);
        const gy = Math.floor(gridPos.y);
        const activeSize = getZoneMapSize(sim.zone);
        const activeCollision =
            sim.zone === "forest"
                ? FOREST_COLLISION_MAP
                : sim.zone === "museum"
                  ? MUSEUM_COLLISION_MAP
                  : COLLISION_MAP;

        if (sim.zone === "casino") {
            const clickedSector = BETTABLE_ROULETTE_SECTORS.find((s) => s.tile.x === gx && s.tile.y === gy);
            if (clickedSector) {
                selectRouletteSector(clickedSector.id, true);
                const rx = CASINO_STATIONS.roulette.interactX ?? CASINO_STATIONS.roulette.x;
                const ry = CASINO_STATIONS.roulette.interactY ?? CASINO_STATIONS.roulette.y;
                if (gridDistance(sim.x, sim.y, rx, ry) <= CASINO_STATIONS.roulette.interactRadius + 0.5) {
                    openCasinoSeat("roulette");
                }
                return;
            }

            const clickedSeatIdx = diceManager.seats.findIndex((s) => s.tile.x === gx && s.tile.y === gy);
            if (clickedSeatIdx !== -1) {
                if (!requireXAuth("Sign in with 𝕏 to sit at the Craps table.")) return;
                const seat = diceManager.seats[clickedSeatIdx];
                if (gridDistance(sim.x, sim.y, seat.coord.x, seat.coord.y) <= 2.35) {
                    sitAtDiceSeat(clickedSeatIdx);
                    openCasinoSeat("dice");
                } else {
                    sim.setWaypoints(
                        findPath(sim.x, sim.y, seat.coord.x, seat.coord.y, activeCollision, activeSize, "casino"),
                        `dice_seat_${clickedSeatIdx}`
                    );
                }
                return;
            }
        } else if (sim.zone === "forest") {
            if (
                gx >= FOREST_POND_BOUNDS.minX &&
                gx <= FOREST_POND_BOUNDS.maxX &&
                gy >= FOREST_POND_BOUNDS.minY &&
                gy <= FOREST_POND_BOUNDS.maxY
            ) {
                const st = FOREST_STATIONS.fishing;
                if (getDistanceToStation(st, sim.x, sim.y) <= st.interactRadius + 0.8) {
                    openParkSeat("derby");
                } else {
                    sim.setWaypoints(
                        findPath(sim.x, sim.y, st.teleport.x, st.teleport.y, activeCollision, activeSize, "forest"),
                        st.pendingTarget
                    );
                }
                return;
            }
        }

        sim.setWaypoints(findPath(sim.x, sim.y, gridPos.x, gridPos.y, activeCollision, activeSize, sim.zone), null);
    }

    // Mobile Virtual Joystick
    function handleJoystickStart(e: TouchEvent) {
        e.stopPropagation();
        const touch = e.touches[0];
        isJoystickActive = true;
        joystickOrigin = { x: touch.clientX, y: touch.clientY };
        joystickOffset = { x: 0, y: 0 };
        sim.clearWaypoints();
    }

    function handleJoystickMove(e: TouchEvent) {
        e.stopPropagation();
        if (!isJoystickActive) return;
        const touch = e.touches[0];
        const dx = touch.clientX - joystickOrigin.x;
        const dy = touch.clientY - joystickOrigin.y;
        const maxDist = 45;
        const dist = Math.hypot(dx, dy);

        if (dist > maxDist) {
            joystickOffset = {
                x: (dx / dist) * maxDist,
                y: (dy / dist) * maxDist
            };
        } else {
            joystickOffset = { x: dx, y: dy };
        }
    }

    function handleJoystickEnd(e: TouchEvent) {
        e.stopPropagation();
        isJoystickActive = false;
        joystickOffset = { x: 0, y: 0 };
    }

    // --- PERSISTENT LIVE GRAFFITI ENGINE (Never resets on join!) ---
    function initPersistentGraffitiCanvas() {
        if (typeof document === "undefined") return;
        if (persistentGraffitiCanvas && persistentGraffitiCtx) return;
        persistentGraffitiCanvas = document.createElement("canvas");
        persistentGraffitiCanvas.width = 48;
        persistentGraffitiCanvas.height = 32;
        persistentGraffitiCtx = persistentGraffitiCanvas.getContext("2d");
        if (!persistentGraffitiCtx) return;

        const g = persistentGraffitiCtx;
        g.fillStyle = "#090418";
        g.fillRect(0, 0, 48, 32);

        g.fillStyle = "#ff007f";
        g.fillRect(0, 22, 48, 2);
        g.fillStyle = "#00ffff";
        for (let x = 2; x < 46; x += 6) {
            g.fillRect(x, 24, 2, 8);
        }
        g.fillStyle = "#ffcc00";
        g.fillRect(18, 6, 12, 10);
        g.fillStyle = "#ff00aa";
        g.fillRect(16, 10, 16, 4);
        g.fillStyle = "#00ff88";
        g.fillRect(6, 8, 6, 6);
        g.fillRect(36, 8, 6, 6);

        // Record fallback template data URL so it is NEVER broadcasted or saved over user artwork
        defaultGraffitiDataUrl = persistentGraffitiCanvas.toDataURL("image/png");
        isGraffitiReady = false;
    }

    function applyGraffitiDataUrl(dataUrl: string, fromDbLoad = false) {
        if (!dataUrl || typeof window === "undefined") return;
        initPersistentGraffitiCanvas();
        if (fromDbLoad && hasLiveGraffitiState) return;
        // Ignore the untouched default procedural template so a newly joined peer can never reset the wall
        if (defaultGraffitiDataUrl && dataUrl === defaultGraffitiDataUrl) return;
        const seq = ++graffitiSnapshotSeq;
        isApplyingGraffitiSnapshot = true;
        const img = new Image();
        img.onload = () => {
            if (seq !== graffitiSnapshotSeq) return;
            if (persistentGraffitiCtx) {
                persistentGraffitiCtx.imageSmoothingEnabled = false;
                persistentGraffitiCtx.clearRect(0, 0, 48, 32);
                persistentGraffitiCtx.drawImage(img, 0, 0, 48, 32);
            }
            if (graffitiCtx && graffitiCanvas) {
                graffitiCtx.imageSmoothingEnabled = false;
                graffitiCtx.clearRect(0, 0, graffitiCanvas.width, graffitiCanvas.height);
                graffitiCtx.drawImage(img, 0, 0, graffitiCanvas.width, graffitiCanvas.height);
            }
            isApplyingGraffitiSnapshot = false;
            isGraffitiReady = true;
            if (!fromDbLoad) {
                hasLiveGraffitiState = true;
            }
            if (pendingGraffitiPixelsDuringDecode.length > 0) {
                const queued = pendingGraffitiPixelsDuringDecode.splice(
                    0,
                    pendingGraffitiPixelsDuringDecode.length
                );
                for (const px of queued) {
                    paintGraffitiPixelLocal(px.x, px.y, px.color, px.brush, false);
                }
            }
        };
        img.onerror = () => {
            if (seq !== graffitiSnapshotSeq) return;
            isApplyingGraffitiSnapshot = false;
            if (pendingGraffitiPixelsDuringDecode.length > 0) {
                const queued = pendingGraffitiPixelsDuringDecode.splice(
                    0,
                    pendingGraffitiPixelsDuringDecode.length
                );
                for (const px of queued) {
                    paintGraffitiPixelLocal(px.x, px.y, px.color, px.brush, false);
                }
            }
        };
        img.src = dataUrl;
    }

    function broadcastAuthoritativeGraffitiIfReady() {
        if (!isGraffitiReady || !persistentGraffitiCanvas) return;
        const dataUrl = persistentGraffitiCanvas.toDataURL("image/png");
        if (!dataUrl || (defaultGraffitiDataUrl && dataUrl === defaultGraffitiDataUrl)) return;
        networkManager?.broadcastGraffitiSnapshot(dataUrl);
    }

    function schedulePersistGraffiti() {
        if (!$userProfile || !myUsername) return;
        if (graffitiSaveTimeout) clearTimeout(graffitiSaveTimeout);
        graffitiSaveTimeout = window.setTimeout(() => {
            graffitiSaveTimeout = null;
            if (!persistentGraffitiCanvas || !isGraffitiReady) return;
            const dataUrl = persistentGraffitiCanvas.toDataURL("image/png");
            if (!dataUrl || (defaultGraffitiDataUrl && dataUrl === defaultGraffitiDataUrl)) return;
            saveGraffitiWallState(dataUrl, myUsername);
        }, 600);
    }

    function flushGraffitiPixelBatch() {
        if (graffitiBatchTimer !== null) {
            clearTimeout(graffitiBatchTimer);
            graffitiBatchTimer = null;
        }
        if (graffitiBatchQueue.length === 0) return;
        const batch = graffitiBatchQueue.splice(0, graffitiBatchQueue.length);
        if (batch.length === 1) {
            const p = batch[0];
            networkManager?.broadcastGraffitiPixel(p.x, p.y, p.color, p.brush);
        } else {
            networkManager?.broadcastGraffitiPixels(batch);
        }
    }

    async function openGraffitiModal() {
        if (!requireXAuth("Sign in with 𝕏 to paint on the Global Graffiti Wall.")) return;
        initPersistentGraffitiCanvas();
        autoMinimizeSynthIfOpen();
        showGraffitiModal = true;
        await tick();
        if (!graffitiCanvas || !persistentGraffitiCanvas) return;
        graffitiCtx = graffitiCanvas.getContext("2d");
        if (!graffitiCtx) return;
        graffitiCtx.imageSmoothingEnabled = false;
        graffitiCtx.clearRect(0, 0, graffitiCanvas.width, graffitiCanvas.height);
        graffitiCtx.drawImage(persistentGraffitiCanvas, 0, 0, graffitiCanvas.width, graffitiCanvas.height);
        graffitiCachedRect = graffitiCanvas.getBoundingClientRect();
    }

    function clearGraffitiCanvas() {
        if (!$userProfile) return;
        // Bump sequence to cancel any in-flight async snapshot decode
        graffitiSnapshotSeq++;
        isApplyingGraffitiSnapshot = false;
        pendingGraffitiPixelsDuringDecode = [];
        graffitiBatchQueue = [];
        lastPaintedGraffitiKey = "";
        if (graffitiBatchTimer !== null) {
            clearTimeout(graffitiBatchTimer);
            graffitiBatchTimer = null;
        }
        if (persistentGraffitiCtx) {
            persistentGraffitiCtx.fillStyle = "#090418";
            persistentGraffitiCtx.fillRect(0, 0, 48, 32);
        }
        if (graffitiCtx && graffitiCanvas) {
            graffitiCtx.fillStyle = "#090418";
            graffitiCtx.fillRect(0, 0, graffitiCanvas.width, graffitiCanvas.height);
        }
        hasLiveGraffitiState = true;
        isGraffitiReady = true;
        lastLocalGraffitiPaintMs = Date.now();
        // Clear Wall still broadcasts a single authoritative snapshot immediately
        broadcastAuthoritativeGraffitiIfReady();
        schedulePersistGraffiti();
    }

    function handleGraffitiPointerDown(e: MouseEvent | TouchEvent) {
        if (!$userProfile) return;
        isGraffitiPainting = true;
        graffitiCachedRect = graffitiCanvas?.getBoundingClientRect() ?? null;
        lastPaintedGraffitiKey = "";
        paintAtPointer(e);
    }

    function handleGraffitiPointerMove(e: MouseEvent | TouchEvent) {
        if (!isGraffitiPainting) return;
        paintAtPointer(e);
    }

    function handleGraffitiPointerUp() {
        if (isGraffitiPainting) {
            isGraffitiPainting = false;
            graffitiCachedRect = null;
            lastPaintedGraffitiKey = "";
            flushGraffitiPixelBatch();
            schedulePersistGraffiti();
        }
    }

    function paintAtPointer(e: MouseEvent | TouchEvent) {
        if (!graffitiCanvas || !$userProfile) return;
        const rect = graffitiCachedRect ?? graffitiCanvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
        const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

        const x = Math.floor(((clientX - rect.left) / rect.width) * 48);
        const y = Math.floor(((clientY - rect.top) / rect.height) * 32);

        if (x >= 0 && x < 48 && y >= 0 && y < 32) {
            const paintKey = `${x},${y},${selectedGraffitiColor},${graffitiBrushSize}`;
            if (paintKey === lastPaintedGraffitiKey) return;
            lastPaintedGraffitiKey = paintKey;
            hasLiveGraffitiState = true;
            lastLocalGraffitiPaintMs = Date.now();
            paintGraffitiPixelLocal(x, y, selectedGraffitiColor, graffitiBrushSize, true);
            graffitiBatchQueue.push({
                x,
                y,
                color: selectedGraffitiColor,
                brush: graffitiBrushSize
            });
            if (graffitiBatchQueue.length >= 64) {
                flushGraffitiPixelBatch();
            } else if (graffitiBatchTimer === null) {
                graffitiBatchTimer = window.setTimeout(() => {
                    flushGraffitiPixelBatch();
                }, 50);
            }
        }
    }

    function paintGraffitiPixelLocal(x: number, y: number, color: string, brush = 1, persist = false) {
        if (persistentGraffitiCtx) {
            persistentGraffitiCtx.fillStyle = color;
            persistentGraffitiCtx.fillRect(x, y, brush, brush);
        }
        if (graffitiCanvas && graffitiCtx) {
            const cellW = graffitiCanvas.width / 48;
            const cellH = graffitiCanvas.height / 32;
            graffitiCtx.fillStyle = color;
            graffitiCtx.fillRect(x * cellW, y * cellH, cellW * brush, cellH * brush);
        }
        isGraffitiReady = true;
        if (persist) {
            schedulePersistGraffiti();
        }
    }

    function triggerConfettiCelebration() {
        for (let i = 0; i < 85; i++) {
            sim.particles.push({
                x: sim.x + (Math.random() - 0.5) * 5,
                y: sim.y + (Math.random() - 0.5) * 5,
                vx: (Math.random() - 0.5) * 0.16,
                vy: (Math.random() - 0.5) * 0.16,
                color: ["#ff00ff", "#00ffff", "#ffff00", "#00ff88", "#ff3366", "#ffffff", "#ffd700"][
                    Math.floor(Math.random() * 7)
                ],
                size: 4 + Math.random() * 4,
                life: 0,
                maxLife: 65 + Math.random() * 40
            });
        }
    }

    function sendChatMessage() {
        if (!requireXAuth("Sign in with 𝕏 to chat with nearby players.")) return;
        if (!chatInput.trim()) return;
        const text = chatInput.trim();
        chatInput = "";

        speechBubble = { text, expiresAt: Date.now() + 6500 };
        recentChatLog = [...recentChatLog.slice(-14), { user: myUsername, text, ts: Date.now() }];
        networkManager?.broadcastChat(text);
    }

    // --- 60 FPS PHYSICS & RENDER LOOP ---
    function gameLoop(now: number) {
        const deltaSec = Math.min(0.1, (now - lastFrameTime) / 1000);
        lastFrameTime = now;

        const isOpaqueStageOpen =
            openCasinoTable !== null ||
            openParkStation !== null ||
            showMuseumModal ||
            showArcadeModal ||
            showDJModal ||
            showGraffitiModal ||
            showAtlasModal ||
            musicView.uiMode === "synth_studio";
        const hidden =
            isMinimized ||
            isOpaqueStageOpen ||
            (typeof document !== "undefined" && document.hidden);
        if (!hidden) {
            const throttleMobileSynth =
                canvasWidth <= 640 && musicView.uiMode === "synth_dock";
            if (!throttleMobileSynth || now - lastMobileDockFrameMs >= 32) {
                if (throttleMobileSynth) lastMobileDockFrameMs = now;
                lastDeltaSec = deltaSec;
                const perfProbe = getPerfProbe();
                if (perfProbe.enabled) {
                    const tFrame = performance.now();
                    updatePhysics(deltaSec);
                    const tRender = performance.now();
                    perfProbe.recordPhase("update", tRender - tFrame);
                    renderScene(now);
                    const tEnd = performance.now();
                    perfProbe.recordPhase("renderTotal", tEnd - tRender);
                    perfProbe.recordPhase("frame", tEnd - tFrame);
                } else {
                    updatePhysics(deltaSec);
                    renderScene(now);
                }
            }
        }

        animationFrameId = requestAnimationFrame(gameLoop);
    }

    function updatePhysics(deltaSec: number) {
        let moveX = 0;
        let moveY = 0;
        const speed = 4.8;

        if (
            isFocused &&
            !isMinimized &&
            !isTypingInTextInput() &&
            !showArcadeModal &&
            !showGraffitiModal &&
            !showDJModal &&
            !synthKeysArmed &&
            !showGuideModal &&
            !showLeaderboardModal &&
            !showFireflyCatcherModal &&
            !showAtlasModal &&
            openParkStation === null &&
            !showMuseumModal
        ) {
            if (keysPressed["KeyW"] || keysPressed["ArrowUp"] || keysPressed["w"]) {
                moveX -= 1;
                moveY -= 1;
            }
            if (keysPressed["KeyS"] || keysPressed["ArrowDown"] || keysPressed["s"]) {
                moveX += 1;
                moveY += 1;
            }
            if (keysPressed["KeyA"] || keysPressed["ArrowLeft"] || keysPressed["a"]) {
                moveX -= 1;
                moveY += 1;
            }
            if (keysPressed["KeyD"] || keysPressed["ArrowRight"] || keysPressed["d"]) {
                moveX += 1;
                moveY -= 1;
            }
            if (moveX !== 0 || moveY !== 0) {
                sim.clearWaypoints();
            }
        }

        if (isJoystickActive && (Math.abs(joystickOffset.x) > 4 || Math.abs(joystickOffset.y) > 4)) {
            const jx = joystickOffset.x / 45;
            const jy = joystickOffset.y / 45;
            moveX = (jx + jy) * 0.95;
            moveY = (jy - jx) * 0.95;
            sim.clearWaypoints();
        }

        if (sim.activeWaypoints.length > 0 && moveX === 0 && moveY === 0) {
            const nextPt = sim.activeWaypoints[0];
            const dx = nextPt.x - sim.x;
            const dy = nextPt.y - sim.y;
            const dist = Math.hypot(dx, dy);
            const isFinal = sim.activeWaypoints.length === 1;
            const arriveRadius = isFinal ? 0.16 : 0.1;

            if (dist <= arriveRadius) {
                sim.activeWaypoints.shift();
                sim.waypointStuckSec = 0;
                sim.waypointBestDist = Infinity;
                if (sim.activeWaypoints.length === 0 && sim.pendingInteractionTarget) {
                    const target = sim.pendingInteractionTarget;
                    sim.pendingInteractionTarget = null;
                    if (target === "graffiti") openGraffitiModal();
                    else if (target === "arcade_snake") openArcadeModal("snake");
                    else if (target === "arcade_breaker") openArcadeModal("breaker");
                    else if (target === "arcade_coin") openArcadeModal("coin");
                    else if (target === "arcade") openArcadeModal(findNearestArcadeCabinet(sim.x, sim.y));
                    else if (target.startsWith("dice_seat_")) {
                        const sIdx = parseInt(target.replace("dice_seat_", ""), 10);
                        if (!Number.isNaN(sIdx)) {
                            sitAtDiceSeat(sIdx);
                            openCasinoSeat("dice");
                        }
                    } else if (target === "dj") {
                        openDjOrSynthUi(false);
                    } else if (isCasinoStationId(target)) openCasinoSeat(target);
                    else if (target === "catch_firefly") openFireflyCatcher(activeWildFireflyId);
                    else if (target === "lantern_shrine" || target === "park_wishes") openParkSeat("wishes");
                    else if (target === "park_debates") openParkSeat("debates");
                    else if (target === "park_dojo") openParkSeat("dojo");
                    else if (target === "park_derby") openParkSeat("derby");
                    else if (target.startsWith("museum_spot_")) {
                        const sNum = parseInt(target.replace("museum_spot_", ""), 10) || 1;
                        openMuseumSpotInspector(sNum, "inspect");
                    }
                }
            } else {
                moveX = dx / dist;
                moveY = dy / dist;
                // Time-based progress monitor (120Hz-safe, repaths instead of deleting corner turns!)
                if (dist < sim.waypointBestDist - 0.015) {
                    sim.waypointBestDist = dist;
                    sim.waypointStuckSec = 0;
                } else {
                    sim.waypointStuckSec += deltaSec;
                    if (!sim.waypointRepathed && sim.waypointStuckSec >= 0.25 && sim.waypointGoal) {
                        const col =
                            sim.zone === "forest"
                                ? FOREST_COLLISION_MAP
                                : sim.zone === "museum"
                                  ? MUSEUM_COLLISION_MAP
                                  : COLLISION_MAP;
                        const pending = sim.pendingInteractionTarget;
                        const goal = sim.waypointGoal;
                        const newPath = findPath(sim.x, sim.y, goal.x, goal.y, col, getZoneMapSize(sim.zone), sim.zone);
                        sim.activeWaypoints = newPath;
                        sim.pendingInteractionTarget = pending;
                        sim.waypointRepathed = true;
                        sim.waypointStuckSec = 0;
                        sim.waypointBestDist = Infinity;
                    } else if (sim.waypointRepathed && sim.waypointStuckSec >= 0.35) {
                        sim.clearWaypoints();
                    }
                }
            }
        }

        const len = Math.hypot(moveX, moveY);
        if (len > 0.04) {
            const oldX = sim.x;
            const oldY = sim.y;
            const stepX = (moveX / len) * speed * deltaSec;
            const stepY = (moveY / len) * speed * deltaSec;

            const res = resolveMoveWithSliding(sim.x, sim.y, stepX, stepY, PLAYER_COLLISION_RADIUS, sim.zone);
            sim.x = res.x;
            sim.y = res.y;

            const rdx = res.x - oldX;
            const rdy = res.y - oldY;
            sim.dir = getIsoDirection(res.moved ? rdx : stepX, res.moved ? rdy : stepY, sim.dir);
            sim.isWalking = true;
            if (sim.isDancing) {
                sim.isDancing = false;
                isDancingState = false;
            }
            sim.walkAnimTick += deltaSec * 6.5;
        } else {
            sim.isWalking = false;
            if (sim.isDancing) {
                sim.walkAnimTick += deltaSec * 5.8;
            }
        }

        // Portal edge walking transitions driven by STATION_REGISTRY
        const portal = getPortalTransition(sim.zone, sim.x, sim.y);
        if (portal) {
            switchWorldZone(portal.toZone, portal.arrival.x, portal.arrival.y);
            return;
        }

        const dockShiftPx =
            musicView.uiMode === "synth_dock"
                ? (canvasWidth <= 640 ? 150 : canvasHeight <= 650 ? 96 : 112)
                : 0;
        const dockCamOffsetY = dockShiftPx / Math.max(0.75, cameraZoom);
        sim.stepCamera(canvasWidth, canvasHeight, 0.14, dockCamOffsetY);

        if (networkManager) {
            networkManager.broadcastPosition(
                sim.x,
                sim.y,
                sim.dir,
                sim.isWalking,
                sim.isDancing,
                isSpeaking,
                DANCE_MOVES[currentDanceIndex].id,
                false,
                sim.zone
            );
            networkManager.tickInterpolation(deltaSec);
        }

        const nowProxMs = performance.now();
        if (voiceManager && networkManager) {
            if (nowProxMs - lastVoiceReconcileMs >= 1000) {
                lastVoiceReconcileMs = nowProxMs;
                voiceManager.reconcileProximityPeers(
                    { x: sim.x, y: sim.y },
                    networkManager.getRemotePositions(sim.zone)
                );
            }
            if (nowProxMs - lastVoiceUpdateMs >= 100) {
                lastVoiceUpdateMs = nowProxMs;
                voiceManager.updateSpatialVolumes(
                    { x: sim.x, y: sim.y },
                    networkManager.getRemotePositions(sim.zone)
                );
            }
        }

        const movedEnough =
            Math.abs(sim.x - lastProxX) > 0.03 || Math.abs(sim.y - lastProxY) > 0.03;
        const shouldCheckProximity = movedEnough || nowProxMs - lastProximityCheckMs >= 180;

        if (sim.zone === "casino") {
            if (shouldCheckProximity && networkManager) {
                const allPlayers = [
                    {
                        id: myId,
                        username: myUsername,
                        avatarUrl: localCompactAvatarUrl,
                        x: sim.x,
                        y: sim.y
                    },
                    ...networkManager.getRemotePlayers("casino")
                ];
                diceManager.updateOccupants(allPlayers, myId);
            }
            myDiceSeatIndex = diceManager.getSeatedPlayerSeat(myId);
            isSeatedAtDiceTable = myDiceSeatIndex !== -1;
            if (isSeatedAtDiceTable) {
                amIReady = diceManager.seats[myDiceSeatIndex].isReady;
            }
            if (rouletteManager.isSpinning) {
                rouletteAngleState = rouletteManager.currentAngle;
                rouletteSpinningState = true;
            }
        } else if (sim.zone === "forest") {
            const nowMs = Date.now();
            for (const wf of sim.wildFireflies) {
                if (wf.respawnUntil > nowMs) continue;
                wf.phase += deltaSec * wf.speed;
                wf.x = wf.anchorX + Math.sin(wf.phase) * 0.48;
                wf.y = wf.anchorY + Math.cos(wf.phase * 1.3) * 0.42;
            }
        }

        if (shouldCheckProximity) {
            lastProximityCheckMs = nowProxMs;
            lastProxX = sim.x;
            lastProxY = sim.y;
            sim.emitHudIfChanged(museumState.spots);
        }

        for (let i = sim.particles.length - 1; i >= 0; i--) {
            const p = sim.particles[i];
            p.x += p.vx;
            p.y += p.vy;
            p.life++;
            if (p.life >= p.maxLife) sim.particles.splice(i, 1);
        }
    }

    const renderEntities: Array<{ depth: number; type: "obj" | "remote" | "local"; payload: any }> = [];

    function renderScene(timeMs: number) {
        if (!canvasElement) return;
        if (!cachedCtx) {
            cachedCtx = canvasElement.getContext("2d");
        }
        const ctx = cachedCtx;
        if (!ctx) return;

        const dpr = currentCanvasDpr || 1;
        const effectiveScale = dpr * cameraZoom;
        const zone = sim.zone;
        const camX = snapPx(sim.cameraX, effectiveScale);
        const camY = snapPx(sim.cameraY, effectiveScale);

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const perfProbe = getPerfProbe();
        const perfOn = perfProbe.enabled;
        const tBackdrop = perfOn ? performance.now() : 0;

        // 1. Pre-rendered Zone Backdrop
        drawCachedBackdrop(ctx, zone, canvasWidth, canvasHeight);
        if (perfOn) perfProbe.recordPhase("backdrop", performance.now() - tBackdrop);

        const halfW = canvasWidth / 2;
        const halfH = canvasHeight / 2;
        ctx.save();
        if (cameraZoom !== 1) {
            ctx.translate(halfW, halfH);
            ctx.scale(cameraZoom, cameraZoom);
            ctx.translate(-halfW, -halfH);
        }

        const viewLeft = halfW - halfW / cameraZoom - TILE_WIDTH * 2;
        const viewRight = halfW + halfW / cameraZoom + TILE_WIDTH * 2;
        const viewTop = halfH - halfH / cameraZoom - TILE_HEIGHT * 4;
        const viewBottom = halfH + halfH / cameraZoom + TILE_HEIGHT * 3;

        const tFloor = perfOn ? performance.now() : 0;
        // 2. Viewport-Clipped Single-Active-Zone HiDPI StaticFloorCache Blit (smooth 2x downscale!)
        if (activeFloorCache.zone !== zone || !activeFloorCache.canvas) {
            activeFloorCache.build(zone, floorCacheDpr);
            lastBuiltFloorCacheDpr = floorCacheDpr;
        }
        if (activeFloorCache.canvas) {
            const mapOriginScreenX = halfW - camX;
            const mapOriginScreenY = halfH - camY;
            const drawX = snapPx(mapOriginScreenX - activeFloorCache.originX, effectiveScale);
            const drawY = snapPx(mapOriginScreenY - activeFloorCache.originY, effectiveScale);

            const fs = activeFloorCache.scale || 1;
            // R3: Integer source crop alignment in backing buffer prevents half-pixel .5 blits on dpr=1.5 mobile
            const srcX = Math.max(0, Math.floor((viewLeft - drawX) * fs));
            const srcY = Math.max(0, Math.floor((viewTop - drawY) * fs));
            const srcX2 = Math.min(activeFloorCache.canvas.width, Math.ceil((viewRight - drawX) * fs));
            const srcY2 = Math.min(activeFloorCache.canvas.height, Math.ceil((viewBottom - drawY) * fs));
            const srcW = srcX2 - srcX;
            const srcH = srcY2 - srcY;

            if (srcW > 0 && srcH > 0) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = "high";
                ctx.drawImage(
                    activeFloorCache.canvas,
                    srcX,
                    srcY,
                    srcW,
                    srcH,
                    drawX + srcX / fs,
                    drawY + srcY / fs,
                    srcW / fs,
                    srcH / fs
                );
            }
        }
        if (perfOn) perfProbe.recordPhase("floorBlit", performance.now() - tFloor);

        const tAnimTiles = perfOn ? performance.now() : 0;

        const musicBins = zone === "casino" ? audioHub.getMusicBins() : null;
        const musicBeatEnergy = zone === "casino" ? audioHub.getBeatEnergy() : 0;
        const neonDropActive = zone === "casino" && isNeonDropActive(neonDropEndsAt, Date.now());
        const animCoords =
            zone === "forest"
                ? FOREST_ANIMATED_TILE_COORDS
                : zone === "museum"
                  ? MUSEUM_ANIMATED_TILE_COORDS
                  : ANIMATED_TILE_COORDS;
        for (let i = 0; i < animCoords.length; i++) {
            const t = animCoords[i];
            const screen = gridToScreen(t.x + 0.5, t.y + 0.5, 0, camX, camY, canvasWidth, canvasHeight);
            if (screen.x < viewLeft || screen.x > viewRight || screen.y < viewTop || screen.y > viewBottom) {
                continue;
            }
            drawRichIsometricTile(
                ctx,
                snapPx(screen.x, effectiveScale),
                snapPx(screen.y, effectiveScale),
                t.type,
                t.x,
                t.y,
                timeMs,
                musicBeatEnergy,
                neonDropActive
            );
        }

        const activeCollision =
            zone === "forest" ? FOREST_COLLISION_MAP : zone === "museum" ? MUSEUM_COLLISION_MAP : COLLISION_MAP;

        if (sim.hoveredTile) {
            const hx = sim.hoveredTile.x;
            const hy = sim.hoveredTile.y;
            const sc = gridToScreen(hx + 0.5, hy + 0.5, 0, camX, camY, canvasWidth, canvasHeight);
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(sc.x, sc.y - TILE_HEIGHT / 2);
            ctx.lineTo(sc.x + TILE_WIDTH / 2, sc.y);
            ctx.lineTo(sc.x, sc.y + TILE_HEIGHT / 2);
            ctx.lineTo(sc.x - TILE_WIDTH / 2, sc.y);
            ctx.closePath();

            const isSolid = activeCollision[hy]?.[hx];
            ctx.strokeStyle = isSolid ? "rgba(255, 180, 0, 0.9)" : "rgba(0, 255, 255, 0.95)";
            ctx.fillStyle = isSolid ? "rgba(255, 180, 0, 0.14)" : "rgba(0, 255, 255, 0.16)";
            ctx.lineWidth = 2;
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isSolid ? "#ffb400" : "#00ffff";
            ctx.beginPath();
            ctx.ellipse(sc.x, sc.y, 4, 2, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        if (zone === "casino") {
            if (activeRouletteBet) {
                const sec = BETTABLE_ROULETTE_SECTORS.find((s) => s.id === activeRouletteBet);
                if (sec) {
                    const sc = gridToScreen(sec.tile.x + 0.5, sec.tile.y + 0.5, 0, camX, camY, canvasWidth, canvasHeight);
                    ctx.save();
                    const pulse = Math.sin(timeMs / 180) * 2;
                    ctx.strokeStyle = "#ffd700";
                    ctx.lineWidth = 2.5;
                    ctx.beginPath();
                    ctx.ellipse(sc.x, sc.y, 17 + pulse, 8.5 + pulse / 2, 0, 0, Math.PI * 2);
                    ctx.stroke();
                    for (let c = 0; c < 4; c++) {
                        ctx.fillStyle = c % 2 === 0 ? "#ffd700" : "#ff0055";
                        ctx.beginPath();
                        ctx.ellipse(sc.x, sc.y - 3 - c * 3.5, 10, 5, 0, 0, Math.PI * 2);
                        ctx.fill();
                        ctx.strokeStyle = "#ffffff";
                        ctx.lineWidth = 0.8;
                        ctx.stroke();
                    }
                    ctx.restore();
                }
            }

            for (let i = 0; i < diceManager.seats.length; i++) {
                const seat = diceManager.seats[i];
                if (seat.occupant) {
                    const sc = gridToScreen(seat.coord.x, seat.coord.y, 0, camX, camY, canvasWidth, canvasHeight);
                    ctx.save();
                    ctx.strokeStyle = seat.isReady || diceManager.phase !== "idle" ? "#00ff88" : "#ffff00";
                    ctx.lineWidth = 3;
                    ctx.beginPath();
                    ctx.ellipse(sc.x, sc.y, 18, 9, 0, 0, Math.PI * 2);
                    ctx.stroke();
                    ctx.restore();
                }
            }
        }

        if (perfOn) perfProbe.recordPhase("animTiles", performance.now() - tAnimTiles);
        const tEntities = perfOn ? performance.now() : 0;

        // 3. Layer 0 floor props (walkable bridge decks, canoes, flat pond rocks) + Layer 1 standing entities
        renderEntities.length = 0;
        const objectsList =
            zone === "forest" ? FOREST_OBJECTS : zone === "museum" ? MUSEUM_OBJECTS : WORLD_OBJECTS;

        const localSc = gridToScreen(sim.x, sim.y, 0, camX, camY, canvasWidth, canvasHeight);
        const localElev = getVisualElevationPx(zone, sim.x, sim.y, false);
        const localScreenX = snapPx(localSc.x, effectiveScale);
        const localScreenY = snapPx(localSc.y + localElev, effectiveScale);
        const localDepth = calculateDepth(sim.x, sim.y, 0, 1);

        const worldRenderCtx = {
            zone,
            cameraX: camX,
            cameraY: camY,
            canvasWidth,
            canvasHeight,
            dpr,
            deltaSec: lastDeltaSec,
            localX: sim.x,
            localY: sim.y,
            localDepth,
            localScreenX,
            localScreenY,
            hoveredObjectId: sim.hoveredObjectId,
            dicePhase: diceManager.phase,
            diceLastRollTs: diceManager.lastRollTimestamp,
            diceTableDice: diceManager.tableDice,
            rouletteAngle: rouletteManager.currentAngle,
            isSlotSpinning,
            crashPhase,
            crashMultiplier,
            minesPhase,
            persistentGraffitiCanvas,
            wishLanterns,
            openDojoPvpCount: openDojoPvpTables.length,
            musicBeatEnergy,
            musicBins,
            neonDropActive,
            activeDjUser,
            clubHype,
            clubShockwaveAgeMs: lastClubShockwaveMs > 0 ? timeMs - lastClubShockwaveMs : -1,
            arcadeChampions,
            museumSpots: museumState.spots,
            isValidArtworkItem,
            getCachedPedestalArtworkCanvas: (art: ArtworkItem) =>
                museumArtMod ? museumArtMod.getCachedPedestalArtworkCanvas(art) : null,
            getCachedAvatarImage
        };

        for (let i = 0; i < objectsList.length; i++) {
            const obj = objectsList[i];
            const objSc = gridToScreen(obj.x, obj.y, 0, camX, camY, canvasWidth, canvasHeight);
            if (
                objSc.x < viewLeft - 220 ||
                objSc.x > viewRight + 220 ||
                objSc.y < viewTop - 220 ||
                objSc.y > viewBottom + 220
            ) {
                continue;
            }
            if (obj.renderLayer === "floor_prop") {
                drawWorldObject(ctx, obj, timeMs, worldRenderCtx);
                if (obj.type === "koi_dock") {
                    renderEntities.push({
                        depth: calculateDepth(obj.x - 0.5, obj.y + 0.3, 0, 0),
                        type: "koi_post" as any,
                        payload: obj
                    });
                }
                continue;
            }
            renderEntities.push({
                depth: calculateDepth(obj.x, obj.y, obj.z || 0, obj.depthOffset || 0),
                type: "obj",
                payload: obj
            });
        }

        if (zone === "casino") {
            renderEntities.push({
                depth: calculateDepth(HOUSE_DEALERS.craps.x, HOUSE_DEALERS.craps.y, 0, 1),
                type: "remote",
                payload: {
                    id: "craps_house_dealer",
                    username: "🦄 Craps Dealer",
                    avatarUrl: "dealer_unicorn",
                    isHouseDealer: true,
                    x: HOUSE_DEALERS.craps.x,
                    y: HOUSE_DEALERS.craps.y,
                    dir: "SE",
                    isWalking: false,
                    isDancing: diceManager.phase !== "idle",
                    danceMove: "disco",
                    isSpeaking: false,
                    walkAnimTick: timeMs / 250
                }
            });
            renderEntities.push({
                depth: calculateDepth(HOUSE_DEALERS.blackjack.x, HOUSE_DEALERS.blackjack.y, 0, 1),
                type: "remote",
                payload: {
                    id: "blackjack_house_dealer",
                    username: "🦄 House Dealer",
                    avatarUrl: "dealer_unicorn",
                    isHouseDealer: true,
                    x: HOUSE_DEALERS.blackjack.x,
                    y: HOUSE_DEALERS.blackjack.y,
                    dir: "SE",
                    isWalking: false,
                    isDancing: bjPhase === "dealer",
                    danceMove: "wave",
                    isSpeaking: false,
                    walkAnimTick: timeMs / 250
                }
            });
        }

        const liveRemotes = networkManager?.getRemotePlayers(zone) || [];
        const remotes =
            perfOn && perfProbe.config.peerCount > 0
                ? [...liveRemotes, ...perfProbe.getSyntheticPeers(zone, timeMs)]
                : liveRemotes;
        for (let i = 0; i < remotes.length; i++) {
            const p = remotes[i];
            const pSc = gridToScreen(p.x, p.y, 0, camX, camY, canvasWidth, canvasHeight);
            if (
                pSc.x < viewLeft - 140 ||
                pSc.x > viewRight + 140 ||
                pSc.y < viewTop - 160 ||
                pSc.y > viewBottom + 140
            ) {
                continue;
            }
            renderEntities.push({
                depth: calculateDepth(p.x, p.y, 0, 1),
                type: "remote",
                payload: p
            });
        }

        renderEntities.push({
            depth: localDepth,
            type: "local",
            payload: null
        });

        renderEntities.sort((a, b) => a.depth - b.depth);

        const isGhost = !$userProfile;
        let avatarsMs = 0;
        for (let i = 0; i < renderEntities.length; i++) {
            const ent = renderEntities[i];
            if (ent.type === "obj") {
                drawWorldObject(ctx, ent.payload, timeMs, worldRenderCtx);
            } else if ((ent.type as string) === "koi_post") {
                drawKoiDockLanternPost(ctx, ent.payload, worldRenderCtx);
            } else if (ent.type === "remote") {
                const tAv = perfOn ? performance.now() : 0;
                const p = ent.payload;
                let nearCount = 0;
                if (!p.isHouseDealer && !p.isSpeaking) {
                    for (let j = 0; j < remotes.length; j++) {
                        if (remotes[j].id !== p.id && gridDistance(p.x, p.y, remotes[j].x, remotes[j].y) <= 2.2) {
                            nearCount++;
                        }
                    }
                    if (gridDistance(p.x, p.y, sim.x, sim.y) <= 2.2) nearCount++;
                }
                renderPlayerAvatar(ctx, p, camX, camY, canvasWidth, canvasHeight, false, zone, dpr, nearCount >= 3);
                if (perfOn) avatarsMs += performance.now() - tAv;
            } else {
                const tAv = perfOn ? performance.now() : 0;
                const resolvedLocalUsername = isGhost
                    ? "👻 Preview"
                    : myUsername || $userProfile?.x_username?.replace(/^@/, "") || "player";
                renderPlayerAvatar(
                    ctx,
                    {
                        id: myId || $userProfile?.id || "ghost_preview",
                        username: resolvedLocalUsername,
                        avatarUrl: localCompactAvatarUrl,
                        x: sim.x,
                        y: sim.y,
                        dir: sim.dir,
                        isWalking: sim.isWalking,
                        isDancing: sim.isDancing,
                        danceMove: DANCE_MOVES[currentDanceIndex].id,
                        isSpeaking,
                        walkAnimTick: sim.walkAnimTick,
                        speechBubble,
                        currentEmote,
                        hasVaultCrown,
                        hasHighRollerCrown
                    },
                    camX,
                    camY,
                    canvasWidth,
                    canvasHeight,
                    true,
                    zone,
                    dpr,
                    false
                );
                if (perfOn) avatarsMs += performance.now() - tAv;
            }
        }
        if (perfOn) {
            perfProbe.recordPhase("entities", performance.now() - tEntities);
            perfProbe.recordPhase("avatars", avatarsMs);
        }

        const tLighting = perfOn ? performance.now() : 0;
        // Post-entity additive Club Neon Drop laser sweep
        drawClubNeonDropLasers(ctx, timeMs, worldRenderCtx);

        // Dual-pass hover ring overlay when hovered tile is behind a foreground prop
        if (sim.hoveredTile && !activeCollision[sim.hoveredTile.y]?.[sim.hoveredTile.x]) {
            const hx = sim.hoveredTile.x;
            const hy = sim.hoveredTile.y;
            const sc = gridToScreen(hx + 0.5, hy + 0.5, 0, camX, camY, canvasWidth, canvasHeight);
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = "rgba(0, 255, 255, 0.36)";
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(sc.x, sc.y - TILE_HEIGHT / 2);
            ctx.lineTo(sc.x + TILE_WIDTH / 2, sc.y);
            ctx.lineTo(sc.x, sc.y + TILE_HEIGHT / 2);
            ctx.lineTo(sc.x - TILE_WIDTH / 2, sc.y);
            ctx.closePath();
            ctx.stroke();
            ctx.restore();
        }

        if (sim.activeWaypoints.length > 0) {
            ctx.save();
            ctx.strokeStyle = "rgba(0, 255, 255, 0.65)";
            ctx.lineWidth = 2;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            const startSc = gridToScreen(sim.x, sim.y, 0, camX, camY, canvasWidth, canvasHeight);
            ctx.moveTo(startSc.x, startSc.y);
            for (const pt of sim.activeWaypoints) {
                const sc = gridToScreen(pt.x, pt.y, 0, camX, camY, canvasWidth, canvasHeight);
                ctx.lineTo(sc.x, sc.y);
            }
            ctx.stroke();

            const lastPt = sim.activeWaypoints[sim.activeWaypoints.length - 1];
            const destSc = gridToScreen(lastPt.x, lastPt.y, 0, camX, camY, canvasWidth, canvasHeight);
            const ringPulse = (timeMs % 900) / 900;
            ctx.fillStyle = "#00ffff";
            ctx.beginPath();
            ctx.ellipse(destSc.x, destSc.y, 6, 3, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = `rgba(0, 255, 255, ${(1 - ringPulse) * 0.85})`;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.ellipse(destSc.x, destSc.y, 7 + ringPulse * 12, 3.5 + ringPulse * 6, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        for (let i = 0; i < sim.particles.length; i++) {
            const p = sim.particles[i];
            const sc = gridToScreen(p.x, p.y, 0.5, camX, camY, canvasWidth, canvasHeight);
            ctx.fillStyle = p.color;
            ctx.fillRect(sc.x, sc.y, p.size, p.size);
        }

        if (zone === "casino" && clubFloatingReacts.length > 0) {
            ctx.save();
            ctx.font = "18px sans-serif";
            ctx.textAlign = "center";
            const kept: typeof clubFloatingReacts = [];
            for (const fr of clubFloatingReacts) {
                const age = timeMs - fr.bornMs;
                if (age >= 1600) continue;
                kept.push(fr);
                const p = age / 1600;
                const sc = gridToScreen(fr.x, fr.y, 0, camX, camY, canvasWidth, canvasHeight);
                ctx.globalAlpha = 1 - p;
                ctx.fillText(fr.emoji, sc.x, sc.y - 52 - p * 46);
            }
            clubFloatingReacts = kept;
            ctx.restore();
        }

        if (zone === "forest") {
            const nowMs = Date.now();
            for (const wf of sim.wildFireflies) {
                if (wf.respawnUntil > nowMs) continue;
                const bobZ = 0.42 + Math.sin(timeMs / 240 + wf.phase) * 0.14;
                const sc = gridToScreen(wf.x, wf.y, bobZ, camX, camY, canvasWidth, canvasHeight);
                const pulse = 0.65 + Math.sin(timeMs / 170 + wf.phase) * 0.35;
                drawCachedGlow(ctx, "emerald", sc.x, sc.y, 18, 18, 0.85 * pulse);

                ctx.save();
                const wingSpread = 4 + Math.sin(timeMs / 45 + wf.phase) * 2.5;
                ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
                ctx.beginPath();
                ctx.ellipse(sc.x - 3.5, sc.y - 2, wingSpread, 2.2, -0.4, 0, Math.PI * 2);
                ctx.ellipse(sc.x + 3.5, sc.y - 2, wingSpread, 2.2, 0.4, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = "#eaff7b";
                ctx.beginPath();
                ctx.arc(sc.x, sc.y, 3.4, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }
        }

        if (sim.hoveredObjectId) {
            const list = zone === "forest" ? FOREST_OBJECTS : zone === "museum" ? MUSEUM_OBJECTS : WORLD_OBJECTS;
            const hObj = list.find((o) => o.id === sim.hoveredObjectId);
            if (hObj) {
                renderHoverTooltip(ctx, Math.floor(hObj.x), Math.floor(hObj.y));
            }
        } else if (sim.hoveredTile) {
            renderHoverTooltip(ctx, sim.hoveredTile.x, sim.hoveredTile.y);
        }

        ctx.restore();

        // Ambient Zone Lighting Beams & Dust/Petals
        drawZoneAtmosphere(ctx, zone, canvasWidth, canvasHeight, camX, camY, timeMs);
        if (perfOn) perfProbe.recordPhase("lighting", performance.now() - tLighting);

        ctx.restore();
    }

    function renderHoverTooltip(ctx: CanvasRenderingContext2D, hx: number, hy: number) {
        const hoverLabel = getHoverLabelForTile(sim.zone, hx, hy, {
            museumSpots: museumState.spots,
            rouletteSectors: BETTABLE_ROULETTE_SECTORS
        });

        if (hoverLabel) {
            const sc = gridToScreen(hx + 0.5, hy + 0.5, 0, sim.cameraX, sim.cameraY, canvasWidth, canvasHeight);
            ctx.save();
            ctx.font = 'bold 11px "MS Sans Serif", Tahoma, sans-serif';
            const tw = ctx.measureText(hoverLabel).width + 16;
            const tx = sc.x - tw / 2;
            const ty = sc.y - 28;
            ctx.fillStyle = "rgba(0, 0, 0, 0.88)";
            ctx.fillRect(tx, ty, tw, 20);
            ctx.strokeStyle = "#ffd700";
            ctx.lineWidth = 1;
            ctx.strokeRect(tx, ty, tw, 20);
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(hoverLabel, sc.x, ty + 10);
            ctx.restore();
        }
    }

</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="mmo-container" bind:this={containerElement} onpointerdown={ensureWorldMusicStarted}>
    <!-- Central Game Canvas + Streamlined Game-First Floating HUD -->
    <div class="canvas-wrapper" bind:this={canvasWrapperElement} role="application" aria-label="Isometric World View">
        <canvas
            bind:this={canvasElement}
            onmousedown={handleCanvasPointerDown}
            ontouchstart={handleCanvasPointerDown}
            onmousemove={handleCanvasPointerMove}
            onmouseleave={handleCanvasPointerLeave}
            onwheel={handleCanvasWheel}
        ></canvas>

        <!-- FLOATING TOP HUD (Clean Game-First Triad Layout) -->
        <div class="mmo-floating-hud">
            <!-- Top-Left: Location Pill + $UWU Economy & Inline Daily Claim -->
            <div class="hud-cluster-left">
                <button
                    type="button"
                    class="win98-btn hud-zone-pill"
                    onclick={(e) => {
                        e.stopPropagation();
                        closeAllHudPopovers();
                        showAtlasModal = true;
                        playPaperFlick();
                    }}
                    title="Current Location & Online Players — Click to open 3-Zone Atlas (M)"
                >
                    <span class="room-name-text">{currentZoneName}</span>
                    <span class="online-inline">🟢 {onlineCount}</span>
                </button>

                <div class="hud-chips-pill" title="Record: {myWins}W - {myLosses}L">
                    <span>🪙 {chips.toLocaleString()}</span>
                    <button
                        type="button"
                        class="win98-btn hud-daily-mini"
                        class:daily-ready={dailyStatus.canClaim}
                        onclick={(e) => {
                            e.stopPropagation();
                            claimDailyReward();
                        }}
                        title="Claim 1,000 $UWU Daily Reward"
                    >
                        {dailyStatus.canClaim ? "🎁 +1k" : `⏳ ${dailyStatus.formattedRemaining}`}
                    </button>
                </div>
            </div>

            <!-- Top-Right: Compact 3-Control Cluster (Atlas / Hub / Audio) -->
            <div class="hud-cluster-right">
                <button
                    type="button"
                    class="win98-btn hud-action-pill {showAtlasModal ? 'active-wager' : ''}"
                    onclick={(e) => {
                        e.stopPropagation();
                        closeAllHudPopovers();
                        showAtlasModal = !showAtlasModal;
                        playPaperFlick();
                    }}
                    title="Open 3-Zone Visual Atlas (M)"
                >
                    🗺️ Map
                </button>

                <!-- 2. World Hub Menu -->
                <div class="hud-popover-anchor">
                    <button
                        type="button"
                        class="win98-btn hud-action-pill {showHubMenu ? 'active-wager' : ''}"
                        onclick={(e) => {
                            e.stopPropagation();
                            const next = !showHubMenu;
                            closeAllHudPopovers();
                            showHubMenu = next;
                            playPaperFlick();
                        }}
                    >
                        ☰ Hub
                    </button>

                    {#if showHubMenu}
                        <div class="hub-popover win98-window" onclick={(e) => e.stopPropagation()}>
                            <div class="win98-title-bar">
                                <span class="win98-title">☰ World Hub</span>
                                <button type="button" class="win98-close" onclick={() => (showHubMenu = false)}>X</button>
                            </div>
                            <div class="hub-grid">
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn museum"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openMuseumSpotInspector(activeMuseumSpot || 1, currentZone === "museum" ? "inspect" : "studio");
                                    }}
                                >
                                    <span>🏛️</span>
                                    <strong>Art Studio</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openArcadeModal("snake");
                                    }}
                                >
                                    <span>🕹️</span>
                                    <strong>Arcade</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        if (sim.zone !== "casino") {
                                            teleportTo(12.0, 4.5, "Club Neon", "casino");
                                        }
                                        openDjOrSynthUi(false);
                                    }}
                                >
                                    <span>🪩</span>
                                    <strong>DJ Deck</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openDjOrSynthUi(true);
                                    }}
                                >
                                    <span>🎛️</span>
                                    <strong>PO-98</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openSynthStudio();
                                    }}
                                    title="Open Synth Studio"
                                >
                                    <span>🎹</span>
                                    <strong>Studio</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openLeaderboard();
                                    }}
                                >
                                    <span>🏆</span>
                                    <strong>Ranks</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        openSendUwuModal("");
                                    }}
                                >
                                    <span>💸</span>
                                    <strong>Tip $UWU</strong>
                                </button>
                                <button
                                    type="button"
                                    class="win98-btn hub-tile-btn"
                                    onclick={() => {
                                        closeAllHudPopovers();
                                        showGuideModal = true;
                                    }}
                                >
                                    <span>📖</span>
                                    <strong>Guide</strong>
                                </button>
                            </div>
                        </div>
                    {/if}
                </div>

                <!-- 3. Audio & Camera Zoom Popover -->
                <div class="hud-popover-anchor">
                    <button
                        type="button"
                        class="win98-btn hud-action-pill {showAudioMenu ? 'active-wager' : ''}"
                        onclick={(e) => {
                            e.stopPropagation();
                            const next = !showAudioMenu;
                            closeAllHudPopovers();
                            showAudioMenu = next;
                            playPaperFlick();
                        }}
                        title="Music, Voice Mic & Camera Zoom"
                    >
                        {isMusicPlaying ? "🔊" : "🔇"}
                    </button>

                    {#if showAudioMenu}
                        <div class="audio-popover win98-window" onclick={(e) => e.stopPropagation()}>
                            <div class="win98-title-bar">
                                <span class="win98-title">🎛️ Audio & Camera</span>
                                <button type="button" class="win98-close" onclick={() => (showAudioMenu = false)}>X</button>
                            </div>
                            <div class="audio-pop-body">
                                <button
                                    type="button"
                                    class="win98-btn audio-pop-row"
                                    data-sfx={isMusicPlaying ? "pop-down" : "pop-up"}
                                    onclick={() => handleClubTogglePlay()}
                                >
                                    <span>{isMusicPlaying ? "🔊" : "🔇"} World Music</span>
                                    <strong>{isMusicPlaying ? "ON" : "OFF"}</strong>
                                </button>

                                <button
                                    type="button"
                                    class="win98-btn audio-pop-row"
                                    onclick={async () => {
                                        await ensureVoiceInitialized();
                                        if (voiceManager) {
                                            isMuted = voiceManager.toggleUserMute();
                                        }
                                    }}
                                >
                                    <span>{isMuted ? "🔇" : "🎙️"} Proximity Mic</span>
                                    <strong>{isMuted ? "MUTED" : "LIVE"}</strong>
                                </button>

                                <div class="zoom-control-row">
                                    <span>🔍 Zoom:</span>
                                    <div class="zoom-btns">
                                        <button type="button" class="win98-btn" onclick={() => stepCameraZoom(-1)}>−</button>
                                        <button type="button" class="win98-btn" onclick={() => setCameraZoom(1.0)}>{Math.round(cameraZoom * 100)}%</button>
                                        <button type="button" class="win98-btn" onclick={() => stepCameraZoom(1)}>+</button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    {/if}
                </div>
            </div>
        </div>

        <!-- HUD-3 Zone Strip + Collapsible Top-Right Diamond Radar + HUD-2 Visual 3-Zone Atlas -->
        <WorldMinimap
            {sim}
            {currentZone}
            {cameraZoom}
            containerWidth={canvasWidth}
            containerHeight={canvasHeight}
            {zoneCounts}
            getRemotePlayers={() =>
                (networkManager?.getRemotePlayers() || []).map((p) => ({
                    id: p.id,
                    username: p.username,
                    avatarUrl: p.avatarUrl,
                    x: p.x,
                    y: p.y,
                    zone: p.zone,
                    layoutVersion: p.layoutVersion
                }))
            }
            isDjLive={musicView.isRoomPlaying}
            openDojoPvpCount={openDojoPvpTables.length}
            museumExhibitCount={Object.keys(museumState.spots).length}
            isAtlasOpen={showAtlasModal}
            isSuspended={isMinimized || openCasinoTable !== null || openParkStation !== null || showMuseumModal || showArcadeModal || showDJModal || showGraffitiModal || showFireflyCatcherModal || showAtlasModal || musicView.uiMode === "synth_studio"}
            onToggleAtlas={(open) => (showAtlasModal = open)}
            onSetZoom={setCameraZoom}
            onStepZoom={stepCameraZoom}
            onTeleport={teleportTo}
            onWalkTo={(gx, gy) => {
                const col =
                    sim.zone === "forest"
                        ? FOREST_COLLISION_MAP
                        : sim.zone === "museum"
                          ? MUSEUM_COLLISION_MAP
                          : COLLISION_MAP;
                sim.setWaypoints(findPath(sim.x, sim.y, gx, gy, col, getZoneMapSize(sim.zone), sim.zone), null);
            }}
            onJoinPlayer={(peer) => {
                const target =
                    peer.layoutVersion && peer.layoutVersion !== 2
                        ? ZONE_SPAWNS[peer.zone]
                        : { x: peer.x, y: peer.y };
                teleportTo(target.x, target.y, `@${peer.username}`, peer.zone);
            }}
        />

        {#if districtRibbonText}
            <div class="district-ribbon" role="status" aria-live="polite">
                {districtRibbonText}
            </div>
        {/if}

        {#if statusNotice}
            <div class="status-notice">
                {statusNotice}
            </div>
        {/if}

        {#if nearbyPrompt && openCasinoTable === null && openParkStation === null}
            <button
                type="button"
                class="contextual-e-pill"
                onclick={(e) => {
                    e.stopPropagation();
                    handleInteraction();
                }}
            >
                <span class="e-key-badge">E</span>
                <span>{nearbyPrompt}</span>
            </button>
        {/if}

        <!-- FIRST-PERSON CASINO STAGE OVERLAY (z-index: 45 above top HUD) -->
        {#if openCasinoTable !== null && CasinoStageModalComp}
            <CasinoStageModalComp
                activeGame={openCasinoTable}
                {chips}
                {selectedWager}
                roundLocked={isCasinoRoundLocked}
                onSelectWager={(w: number) => (selectedWager = w)}
                onSwitchGame={(nextGame: CasinoGameId) => openCasinoSeat(nextGame)}
                onClose={closeCasinoSeat}
            >
                {#if openCasinoTable === "crash" && RocketCrashStageComp}
                    <RocketCrashStageComp
                        phase={crashPhase}
                        multiplier={crashMultiplier}
                        betAmount={crashBetAmount}
                        {selectedWager}
                        history={crashHistory}
                        message={crashMessage}
                        autoCashoutTarget={casinoAutoCashout}
                        spaceTrigger={casinoSpaceTrigger}
                        onChangeAutoCashout={(v: number | null) => (casinoAutoCashout = v)}
                        onStart={startRocketCrash}
                        onCashOut={cashOutRocketCrash}
                    />
                {:else if openCasinoTable === "slots" && GoldenSlotsStageComp}
                    <GoldenSlotsStageComp
                        displayReels={slotReels}
                        isSpinning={isSlotSpinning}
                        {selectedWager}
                        message={slotMessage}
                        activeSpin={activeSlotSpin}
                        spaceTrigger={casinoSpaceTrigger}
                        onRequestSpin={spinSlotMachine}
                        onResolveSpin={settleSlotSpin}
                    />
                {:else if openCasinoTable === "roulette" && MemeRouletteStageComp}
                    <MemeRouletteStageComp
                        currentAngle={rouletteAngleState}
                        isSpinning={rouletteSpinningState}
                        countdownSeconds={rouletteCountdownState}
                        activeBetId={activeRouletteBet}
                        lockedBetId={lockedRouletteBetId}
                        lockedWager={lockedRouletteWager}
                        {selectedWager}
                        history={rouletteHistoryState}
                        lastWinner={rouletteLastWinner}
                        lastOutcome={rouletteLastOutcome}
                        spaceTrigger={casinoSpaceTrigger}
                        onSelectSector={(id: string) => selectRouletteSector(id, false)}
                        onSpin={spinRouletteWithBet}
                    />
                {:else if openCasinoTable === "blackjack" && BlackjackStageComp}
                    <BlackjackStageComp
                        phase={bjPhase}
                        playerHand={bjPlayerHand}
                        dealerHand={bjDealerHand}
                        currentBet={bjCurrentBet}
                        {selectedWager}
                        {chips}
                        message={bjMessage}
                        {dealerAvatarSrc}
                        spaceTrigger={casinoSpaceTrigger}
                        onDeal={dealBlackjackHand}
                        onHit={blackjackHit}
                        onStand={blackjackStand}
                        onDoubleDown={blackjackDoubleDown}
                    />
                {:else if openCasinoTable === "mines" && CyberMinesStageComp}
                    <CyberMinesStageComp
                        bombCount={minesBombCount}
                        phase={minesPhase}
                        betAmount={minesBetAmount}
                        {selectedWager}
                        revealed={minesRevealed}
                        safeClicks={minesSafeClicks}
                        currentMultiplier={minesCurrentMultiplier}
                        nextMultiplier={minesNextMultiplier}
                        message={minesMessage}
                        spaceTrigger={casinoSpaceTrigger}
                        onSelectBombs={(c: 5 | 8 | 12) => (minesBombCount = c)}
                        onStart={startCyberMines}
                        onRevealTile={clickMinesTile}
                        onCashOut={cashOutCyberMines}
                    />
                {:else if openCasinoTable === "dice" && CrapsDuelStageComp}
                    <CrapsDuelStageComp
                        phase={dicePhaseState}
                        mode={diceModeState}
                        round={diceRoundState}
                        activeRollerId={diceActiveRollerIdState}
                        lastRollerId={diceLastRollerIdState}
                        lastSummary={diceLastSummaryState}
                        potAmount={dicePotAmountState}
                        scores={diceScoresState}
                        winnerId={diceWinnerIdState}
                        winnerIds={diceWinnerIdsState}
                        winnerName={diceWinnerNameState}
                        seats={diceSeatsState}
                        isShaking={isDiceShaking}
                        animDice={rollingAnimDice}
                        {myId}
                        {myUsername}
                        myAvatarUrl={toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)}
                        {amIReady}
                        {selectedWager}
                        spaceTrigger={casinoSpaceTrigger}
                        onSitSeat={sitAtDiceSeat}
                        onToggleReady={toggleDicePvPReady}
                        onStartManualPvP={startManualPvPDuel}
                        onStartSolo={startInstantSoloDiceDuel}
                        onRollTurn={rollMyDiceTurn}
                    />
                {/if}
            </CasinoStageModalComp>
        {/if}

        <!-- Casino HUDs replaced by lazy-loaded First-Person CasinoStageModalComp -->

        <!-- SAKURA PARK STAGE OVERLAY (z-index: 45, 4 Adult Arcade/Social Stations) -->
        {#if openParkStation !== null && ParkStageModalComp}
            <ParkStageModalComp
                activeStation={openParkStation}
                {chips}
                roundLocked={parkRoundLocked}
                escTrigger={parkEscTrigger}
                onSwitchStation={(nextStation: ParkStationId) => openParkSeat(nextStation)}
                onClose={() => closeParkSeat(false)}
                onForceLeave={() => {
                    parkForceForfeitTrigger++;
                    closeParkSeat(true);
                }}
            >
                {#if openParkStation === "wishes" && WishShrineStageComp}
                    <WishShrineStageComp
                        {wishLanterns}
                        {fireflyJarCount}
                        {myUsername}
                        {chips}
                        isReleasing={isReleasingLantern}
                        {paperCooldownRemainingSec}
                        onReleaseWish={handleReleaseParkWish}
                        onGlowLantern={handleGlowLantern}
                        onTipLanternAuthor={handleTipLanternAuthor}
                        onOpenFireflyHunt={() => {
                            closeParkSeat();
                            openFireflyCatcher();
                        }}
                    />
                {:else if openParkStation === "debates" && BonfireDebatesStageComp}
                    <BonfireDebatesStageComp
                        debates={sakuraDebates}
                        {myUsername}
                        {chips}
                        onCreateDebate={handleCreateDebate}
                        onVoteOrStake={handleVoteOrStakeDebate}
                        onPostReply={handlePostDebateReply}
                        onReactReply={handleReactDebateReply}
                    />
                {:else if openParkStation === "dojo" && SakuraDojoStageComp}
                    <SakuraDojoStageComp
                        {chips}
                        {myId}
                        {myUsername}
                        myAvatarUrl={toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)}
                        onlinePlayers={onlineWorldPlayers}
                        openPvpTables={openDojoPvpTables}
                        incomingPvpEvent={incomingDojoPvpEvent}
                        {dojoLeaderboard}
                        spaceTrigger={parkSpaceTrigger}
                        forceForfeitTrigger={parkForceForfeitTrigger}
                        onDeductWager={handleParkDeductWager}
                        onSettleDojoWin={handleSettleDojoWin}
                        onSettlePvPWin={handleSettlePvPWin}
                        onSyncChipsFromServer={handleSyncChipsFromServer}
                        onSettleDojoLoss={handleSettleDojoLoss}
                        onBroadcastPvP={(ev: DojoPvPEvent) => networkManager?.broadcastDojoPvP(ev)}
                        onRoundLockChange={(locked: boolean) => (parkRoundLocked = locked)}
                    />
                {:else if openParkStation === "derby" && KoiDerbyStageComp}
                    <KoiDerbyStageComp
                        {chips}
                        records={derbyRecords}
                        spaceTrigger={parkSpaceTrigger}
                        onDeductWager={handleParkDeductWager}
                        onSettleRace={handleSettleRace}
                    />
                {/if}
            </ParkStageModalComp>
        {/if}

        <!-- Mobile Touch Virtual Joystick (hidden while PO-98 dock or Studio is open) -->
        {#if musicView.uiMode !== "synth_dock" && musicView.uiMode !== "synth_studio"}
        <div
            class="touch-joystick-zone"
            ontouchstart={handleJoystickStart}
            ontouchmove={handleJoystickMove}
            ontouchend={handleJoystickEnd}
            ontouchcancel={handleJoystickEnd}
            role="region"
            aria-label="Touch Joystick"
        >
            <div class="joystick-base">
                <div
                    class="joystick-knob"
                    style="transform: translate({joystickOffset.x}px, {joystickOffset.y}px)"
                ></div>
            </div>
        </div>

        <!-- Push-To-Talk Button -->
        <button
            class="mobile-ptt-btn"
            class:active={isSpeaking}
            onmousedown={(e) => {
                e.stopPropagation();
                if (!requireXAuth("Sign in with 𝕏 to use Push-To-Talk proximity voice.")) return;
                ensureVoiceInitialized().then(() => voiceManager?.startTransmitting());
            }}
            onmouseup={(e) => {
                e.stopPropagation();
                voiceManager?.stopTransmitting();
            }}
            ontouchstart={(e) => {
                e.stopPropagation();
                e.preventDefault();
                if (!requireXAuth("Sign in with 𝕏 to use Push-To-Talk proximity voice.")) return;
                ensureVoiceInitialized().then(() => voiceManager?.startTransmitting());
            }}
            ontouchend={(e) => {
                e.stopPropagation();
                e.preventDefault();
                voiceManager?.stopTransmitting();
            }}
            title="Hold to speak (Push-To-Talk)"
        >
            <span class="ptt-icon">🎙️</span>
            <span class="ptt-label">{isSpeaking ? "LIVE MIC" : "HOLD TALK"}</span>
        </button>
        {/if}
    </div>

    {#if musicView.uiMode === "synth_mini" && PocketSynthDockComp}
        <PocketSynthDockComp
            mode="mini"
            pattern={musicView.cueMode === "live" && musicView.roomState.grooveboxPattern
                ? musicView.roomState.grooveboxPattern
                : musicView.localCuePattern}
            isPlaying={musicView.isGrooveboxPlaying}
            cueMode={musicView.cueMode}
            activePunchFx={musicView.activePunchFx}
            {activeDjUser}
            isGuest={!$userProfile}
            canGoLive={musicView.canGoLive}
            bankQuantize={musicView.bankQuantize}
            getPlayheadState={() => musicController.getPlayheadState()}
            onPatternChange={(next, kind) => musicController.updatePattern(next, kind)}
            onTogglePlay={() => musicController.toggleSynthPlay()}
            onSelectBank={(bank, q) => musicController.selectPatternBank(bank, q)}
            onQuantizeChange={(q) => musicController.setBankQuantize(q)}
            onPunchFx={(fx) => musicController.setPunchFx(fx)}
            onGoLive={handleSynthGoLive}
            onStopLive={() => musicController.stopLive()}
            onPreviewTrack={(tr, deg) => lazyPocketGroovebox.previewTrack(tr, deg)}
            onMinimize={() => musicController.minimizeSynth()}
            onExpand={() => musicController.expandSynth()}
            onOpenDeck={() => musicController.openDeck()}
            onOpenStudio={openSynthStudio}
            onClose={() => musicController.closeUi()}
            onNotify={(msg) => showToast(msg, 2800)}
        />
    {/if}

    <!-- Compact Bottom Social Dock (34px, with 1-click Dance button!) -->
    <div class="mmo-action-bar">
        <button
            type="button"
            class="win98-btn dance-toggle-btn {isDancingState ? 'dancing-live' : ''}"
            onclick={() => {
                if (isDancingState) {
                    stopDancing();
                } else {
                    setDanceByIndex(currentDanceIndex);
                }
            }}
            title="Toggle Dancing (Keys 1-6 switch dance moves)"
        >
            🕺<span class="dance-btn-text"> Dance</span>
        </button>

        <div class="hud-popover-anchor">
            <button
                type="button"
                class="win98-btn dance-cycle-btn {showEmoteMenu ? 'active-wager' : ''}"
                onclick={(e) => {
                    e.stopPropagation();
                    const next = !showEmoteMenu;
                    closeAllHudPopovers();
                    showEmoteMenu = next;
                    playPaperFlick();
                }}
                title="Dance Moves & Quick Emotes"
            >
                ✨ Emotes ▴
            </button>

            {#if showEmoteMenu}
                <div class="emote-popover win98-window" onclick={(e) => e.stopPropagation()}>
                    <div class="emote-pop-section">
                        <button
                            type="button"
                            class="win98-btn dance-cycle-btn"
                            style="width:100%;"
                            onclick={() => {
                                cycleDanceMove();
                                showEmoteMenu = false;
                            }}
                        >
                            {DANCE_MOVES[currentDanceIndex].icon} Cycle Dance ({DANCE_MOVES[currentDanceIndex].label})
                        </button>
                    </div>
                    <div class="quick-emotes">
                        {#each ["✨", "💎", "❤️", "👑", "🔥"] as em (em)}
                            <button
                                type="button"
                                class="win98-btn emote-btn"
                                data-sfx="pop-up"
                                onclick={() => {
                                    triggerEmote(em);
                                    showEmoteMenu = false;
                                }}
                            >
                                {em}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}
        </div>

        <form
            class="chat-form"
            onsubmit={(e) => {
                e.preventDefault();
                sendChatMessage();
            }}
        >
            <input
                bind:this={chatInputEl}
                type="text"
                class="win98-input chat-input"
                placeholder="Say something nearby... (Enter)"
                bind:value={chatInput}
                onfocus={() => (isChatFocused = true)}
                onblur={() => (isChatFocused = false)}
                maxlength="120"
            />
            <button type="submit" class="win98-btn send-btn">Send</button>
        </form>

        <button
            type="button"
            class="win98-btn global-chat-dock-btn"
            onclick={() => openChatDrawer()}
            title="Open 24h Global Chat Drawer"
        >
            💬 Global
        </button>

        <div class="desktop-ptt-hint">
            <span>[WASD/Click: Move • E: Use • Wheel: Zoom • Space: Mic]</span>
        </div>
    </div>

    <!-- Modal A: 🏆 GLOBAL & ROOM LEADERBOARD -->
    {#if showLeaderboardModal}
        <div class="modal-overlay" onclick={() => (showLeaderboardModal = false)}>
            <div class="win98-window leaderboard-window" onclick={(e) => e.stopPropagation()}>
                <div class="win98-title-bar">
                    <span class="win98-title">🏆 UwU World High Rollers — Leaderboard & Stats</span>
                    <button class="win98-close" onclick={() => (showLeaderboardModal = false)}>X</button>
                </div>
                <div class="win98-body">
                    <div class="my-stats-banner">
                        <div class="stat-box">
                            <span class="stat-label">Your Balance</span>
                            <span class="stat-val gold">🪙 {chips.toLocaleString()} $UWU</span>
                        </div>
                        <div class="stat-box">
                            <span class="stat-label">Win / Loss Record</span>
                            <span class="stat-val">{myWins}W – {myLosses}L ({myWins + myLosses > 0 ? Math.round((myWins / (myWins + myLosses)) * 100) : 0}%)</span>
                        </div>
                        <div class="stat-box">
                            <span class="stat-label">Net Profit</span>
                            <span class="stat-val" class:pos={myNetProfit >= 0} class:neg={myNetProfit < 0}>
                                {myNetProfit >= 0 ? `+${myNetProfit.toLocaleString()}` : myNetProfit.toLocaleString()} $UWU
                            </span>
                        </div>
                        <div class="stat-box">
                            <span class="stat-label">Best Single Win</span>
                            <span class="stat-val">🔥 {myHighScore.toLocaleString()} $UWU</span>
                        </div>
                    </div>

                    <div class="lb-toolbar">
                        <div class="lb-tabs">
                            <button
                                class="win98-btn"
                                class:active-wager={leaderboardSortBy === "chips"}
                                onclick={() => (leaderboardSortBy = "chips")}
                            >
                                🪙 Richest ($UWU)
                            </button>
                            <button
                                class="win98-btn"
                                class:active-wager={leaderboardSortBy === "wins"}
                                onclick={() => (leaderboardSortBy = "wins")}
                            >
                                🏆 Most Wins
                            </button>
                            <button
                                class="win98-btn"
                                class:active-wager={leaderboardSortBy === "profit"}
                                onclick={() => (leaderboardSortBy = "profit")}
                            >
                                📈 Net Profit
                            </button>
                        </div>

                        <button class="win98-btn" onclick={openLeaderboard}>
                            🔄 Refresh
                        </button>
                    </div>

                    <div class="lb-table-wrap">
                        {#if isLoadingLeaderboard}
                            <div class="lb-empty">Loading leaderboard stats...</div>
                        {:else}
                            <table class="lb-table">
                                <thead>
                                    <tr>
                                        <th>#</th>
                                        <th>Player</th>
                                        <th>Balance ($UWU)</th>
                                        <th>Wins / Losses</th>
                                        <th>Win %</th>
                                        <th>Net Profit</th>
                                        <th>Tip</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {#each sortedLeaderboard as row, idx}
                                        {@const totalGames = row.wins + row.losses}
                                        {@const winPct = totalGames > 0 ? Math.round((row.wins / totalGames) * 100) : 0}
                                        {@const isMe = row.x_username.toLowerCase() === myUsername.replace(/^@/, "").toLowerCase()}
                                        <tr class:is-me={isMe}>
                                            <td class="rank-col">
                                                {idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : idx + 1}
                                            </td>
                                            <td class="user-col">
                                                <span class="online-dot" class:on={row.isOnline}></span>
                                                <strong>@{row.x_username}</strong>
                                                {#if isMe}<span class="you-tag">(You)</span>{/if}
                                            </td>
                                            <td class="chips-col">🪙 {row.chips.toLocaleString()}</td>
                                            <td><span class="w-txt">{row.wins}W</span> – <span class="l-txt">{row.losses}L</span></td>
                                            <td>{winPct}%</td>
                                            <td class:pos={row.net_profit >= 0} class:neg={row.net_profit < 0}>
                                                {row.net_profit >= 0 ? `+${row.net_profit.toLocaleString()}` : row.net_profit.toLocaleString()}
                                            </td>
                                            <td>
                                                {#if !isMe}
                                                    <button
                                                        class="win98-btn tip-mini-btn"
                                                        onclick={() => {
                                                            showLeaderboardModal = false;
                                                            openSendUwuModal(row.x_username);
                                                        }}
                                                    >
                                                        💸 Send
                                                    </button>
                                                {:else}
                                                    <span>—</span>
                                                {/if}
                                            </td>
                                        </tr>
                                    {/each}
                                </tbody>
                            </table>
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Modal B: 💸 SEND $UWU TO PLAYERS -->
    {#if showTransferModal}
        <div class="modal-overlay" onclick={() => (showTransferModal = false)}>
            <div class="win98-window transfer-window" onclick={(e) => e.stopPropagation()}>
                <div class="win98-title-bar">
                    <span class="win98-title">💸 Send $UWU Chips to a Player</span>
                    <button class="win98-close" onclick={() => (showTransferModal = false)}>X</button>
                </div>
                <div class="win98-body transfer-body">
                    <div class="transfer-balance-row">
                        Your Available Balance: <strong>🪙 {chips.toLocaleString()} $UWU</strong>
                    </div>

                    {#if (networkManager?.getRemotePlayers() || []).length > 0}
                        <div class="quick-recipients">
                            <span class="field-label">Online in Room (Click to select):</span>
                            <div class="recipient-pills">
                                {#each networkManager?.getRemotePlayers() || [] as peer}
                                    <button
                                        type="button"
                                        class="win98-btn"
                                        class:active-wager={transferRecipient.toLowerCase() === peer.username.replace(/^@/, "").toLowerCase()}
                                        onclick={() => (transferRecipient = peer.username.replace(/^@/, ""))}
                                    >
                                        🟢 @{peer.username.replace(/^@/, "")}
                                    </button>
                                {/each}
                            </div>
                        </div>
                    {/if}

                    <label class="field-col">
                        <span class="field-label">Recipient X Username (@handle):</span>
                        <input
                            type="text"
                            class="win98-input transfer-input"
                            placeholder="e.g. satoshi"
                            bind:value={transferRecipient}
                        />
                    </label>

                    <div class="field-col">
                        <span class="field-label">Amount ($UWU):</span>
                        <div class="preset-amounts">
                            {#each [50, 100, 250, 500, 1000] as amt}
                                <button
                                    type="button"
                                    class="win98-btn"
                                    class:active-wager={transferAmount === amt}
                                    onclick={() => (transferAmount = amt)}
                                >
                                    {amt}
                                </button>
                            {/each}
                        </div>
                        <input
                            type="number"
                            min="1"
                            max={chips}
                            class="win98-input transfer-input"
                            bind:value={transferAmount}
                        />
                    </div>

                    <label class="field-col">
                        <span class="field-label">Message / Note (Optional):</span>
                        <input
                            type="text"
                            class="win98-input transfer-input"
                            placeholder="GG at the Craps table!"
                            maxlength="80"
                            bind:value={transferNote}
                        />
                    </label>

                    {#if transferError}
                        <div class="transfer-error">⚠️ {transferError}</div>
                    {/if}

                    <div class="transfer-actions">
                        <button class="win98-btn" onclick={() => (showTransferModal = false)}>Cancel</button>
                        <button
                            class="win98-btn primary-start-btn"
                            disabled={isSendingTransfer}
                            onclick={handleSendUwuSubmit}
                        >
                            {isSendingTransfer ? "Sending..." : `💸 Send ${Number(transferAmount || 0).toLocaleString()} $UWU`}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Modal 1: World Directory -->
    {#if showGuideModal}
        <div class="modal-overlay" onclick={() => (showGuideModal = false)}>
            <div class="win98-window guide-window" onclick={(e) => e.stopPropagation()}>
                <div class="win98-title-bar">
                    <span class="win98-title">📖 World Map & Directory</span>
                    <button class="win98-close" onclick={() => (showGuideModal = false)}>X</button>
                </div>
                <div class="win98-body guide-body">
                    <div class="guide-grid">
                        <div class="guide-card">
                            <div class="guide-card-title">🎲 Craps Dice Duel</div>
                            <p>3-round dice showdown vs the Unicorn Dealer or PvP players.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.dice.teleport.x, CASINO_STATIONS.dice.teleport.y, "Craps Table", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🎡 Meme Roulette</div>
                            <p>Pick your favorite meme sector and spin the wheel.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.roulette.teleport.x, CASINO_STATIONS.roulette.teleport.y, "Meme Roulette", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🃏 Blackjack 21</div>
                            <p>Hit, Stand, or Double Down against the House Dealer.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.blackjack.teleport.x, CASINO_STATIONS.blackjack.teleport.y, "Blackjack 21", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🎰 Golden UwU Slots</div>
                            <p>Pull the lever for 3-of-a-kind jackpots up to 60x.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.slots.teleport.x, CASINO_STATIONS.slots.teleport.y, "Golden Slots", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🚀 Rocket Crash</div>
                            <p>Ride the rocket trajectory and cash out before it explodes.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.crash.teleport.x, CASINO_STATIONS.crash.teleport.y, "Rocket Crash", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">💣 Cyber Mines</div>
                            <p>Uncover glowing gems across the 5×5 grid and cash out anytime.</p>
                            <button class="win98-btn" onclick={() => teleportTo(CASINO_STATIONS.mines.teleport.x, CASINO_STATIONS.mines.teleport.y, "Cyber Mines", "casino")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🕹️ Retro Arcade</div>
                            <p>Hyper Snake (w/ ghost!) & Neon Breaker CRT cabinets.</p>
                            <button class="win98-btn" onclick={() => { showGuideModal = false; openArcadeModal("snake"); }}>Open Arcade</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🌸 Sakura Park</div>
                            <p>24h Sky Wish Shrine (tip authors!), Samurai Revolver & Speed Gomoku Dojo, Bonfire Hot-Takes & Koi Derby.</p>
                            <button class="win98-btn" onclick={() => teleportTo(ZONE_SPAWNS.forest.x, ZONE_SPAWNS.forest.y, "Sakura Park", "forest")}>Teleport</button>
                        </div>
                        <div class="guide-card">
                            <div class="guide-card-title">🏛️ Grand Art Museum</div>
                            <p>25 Exhibition Pedestals, 2D Gallery Easel, 3D IsoBrick Lego Builder & Personal Art Vault.</p>
                            <button class="win98-btn" onclick={() => teleportTo(ZONE_SPAWNS.museum.x, ZONE_SPAWNS.museum.y, "Grand Art Museum", "museum")}>Teleport</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Modal 2: 🕹️ 3-CABINET ANTI-SATURATION CRT ARCADE -->
    {#if showArcadeModal && ArcadeCabinetsModalComp}
        <ArcadeCabinetsModalComp
            {chips}
            {myId}
            {myUsername}
            myAvatarUrl={localCompactAvatarUrl}
            initialCabinet={activeArcadeCabinet}
            boards={arcadeBoards}
            onClose={closeArcadeModal}
            onPayTokenEntry={payArcadeEntryIfTokenMode}
            onRunCompleted={handleArcadeRunCompleted}
        />
    {/if}

    <!-- Modal 3: Live Pixel Graffiti Billboard -->
    {#if showGraffitiModal}
        <div class="modal-overlay" onclick={() => (showGraffitiModal = false)}>
            <div class="win98-window graffiti-window" onclick={(e) => e.stopPropagation()}>
                <div class="win98-title-bar">
                    <span class="win98-title">🎨 Graffiti Wall</span>
                    <button class="win98-close" onclick={() => (showGraffitiModal = false)}>X</button>
                </div>
                <div class="win98-body">
                    <div class="graffiti-toolbar">
                        <div class="palette-bar">
                            {#each RETRO_PALETTE_16 as color}
                                <button
                                    class="color-swatch"
                                    class:selected={selectedGraffitiColor === color}
                                    style="background-color: {color}"
                                    onclick={() => (selectedGraffitiColor = color)}
                                    aria-label="Select color {color}"
                                ></button>
                            {/each}
                        </div>

                        <div class="brush-size-row">
                            <button
                                class="win98-btn tool-btn"
                                class:active-tool={graffitiBrushSize === 1}
                                onclick={() => (graffitiBrushSize = 1)}
                            >1px</button>
                            <button
                                class="win98-btn tool-btn"
                                class:active-tool={graffitiBrushSize === 2}
                                onclick={() => (graffitiBrushSize = 2)}
                            >2px</button>
                            <button class="win98-btn tool-btn" onclick={clearGraffitiCanvas}>Clear</button>
                        </div>
                    </div>

                    <div class="canvas-paint-wrapper">
                        <canvas
                            bind:this={graffitiCanvas}
                            width="384"
                            height="256"
                            class="graffiti-interactive-canvas"
                            onmousedown={handleGraffitiPointerDown}
                            onmousemove={handleGraffitiPointerMove}
                            onmouseup={handleGraffitiPointerUp}
                            ontouchstart={handleGraffitiPointerDown}
                            ontouchmove={handleGraffitiPointerMove}
                            ontouchend={handleGraffitiPointerUp}
                        ></canvas>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Modal 4: 🪩 CLUB NEON LIVE DJ DECK -->
    {#if showDJModal && ClubDeckModalComp}
        <ClubDeckModalComp
            {currentTrackId}
            {isMusicPlaying}
            {activeDjUser}
            {myUsername}
            {chips}
            {clubHype}
            trackQueue={clubTrackQueue}
            {neonDropEndsAt}
            filterNorm={djFilterNorm}
            tempoRatio={djTempoRatio}
            isDancing={isDancingState}
            musicSource={musicView.sourceMode}
            grooveboxTitle={musicView.roomState.grooveboxSnap2?.name ?? musicView.roomState.grooveboxPattern?.name ?? "PO-98 Live"}
            grooveboxBpm={musicView.roomState.grooveboxSnap2?.bpm ?? musicView.roomState.grooveboxPattern?.bpm ?? 128}
            isGuest={!$userProfile}
            onOpenSynth={() => musicController.openSynthDock()}
            onOpenStudio={openSynthStudio}
            onClose={() => musicController.closeUi()}
            onTogglePlay={handleClubTogglePlay}
            onDropTrack={handleClubDropTrack}
            onEnqueueTrack={handleClubEnqueueTrack}
            onRemoveQueuedTrack={handleClubRemoveQueuedTrack}
            onPlayNextQueued={handleClubPlayNextQueued}
            onTriggerPad={handleClubTriggerPad}
            onVinylScratch={handleClubVinylScratch}
            onFilterChange={handleClubFilterChange}
            onTempoChange={handleClubTempoChange}
            onTriggerNeonDrop={handleTriggerNeonDrop}
            onSendHype={handleClubSendHype}
            onTipDj={handleClubTipDj}
            onToggleDance={() => {
                if (isDancingState) {
                    stopDancing();
                } else {
                    setDanceByIndex(currentDanceIndex);
                }
            }}
        />
    {/if}

    <!-- Bottom-Docked PO-98 Pocket Synth / Drum Machine (Live Dancefloor Visible!) -->
    {#if musicView.uiMode === "synth_dock" && PocketSynthDockComp}
        <PocketSynthDockComp
            mode="dock"
            pattern={musicView.cueMode === "live" && musicView.roomState.grooveboxPattern
                ? musicView.roomState.grooveboxPattern
                : musicView.localCuePattern}
            isPlaying={musicView.isGrooveboxPlaying}
            cueMode={musicView.cueMode}
            activePunchFx={musicView.activePunchFx}
            {activeDjUser}
            isGuest={!$userProfile}
            canGoLive={musicView.canGoLive}
            bankQuantize={musicView.bankQuantize}
            getPlayheadState={() => musicController.getPlayheadState()}
            onPatternChange={(next, kind) => musicController.updatePattern(next, kind)}
            onTogglePlay={() => musicController.toggleSynthPlay()}
            onSelectBank={(bank, q) => musicController.selectPatternBank(bank, q)}
            onQuantizeChange={(q) => musicController.setBankQuantize(q)}
            onPunchFx={(fx) => musicController.setPunchFx(fx)}
            onGoLive={handleSynthGoLive}
            onStopLive={() => musicController.stopLive()}
            onPreviewTrack={(tr, deg) => lazyPocketGroovebox.previewTrack(tr, deg)}
            onMinimize={() => musicController.minimizeSynth()}
            onExpand={() => musicController.expandSynth()}
            onOpenDeck={() => musicController.openDeck()}
            onOpenStudio={openSynthStudio}
            onClose={() => musicController.closeUi()}
            onNotify={(msg) => showToast(msg, 2800)}
        />
    {/if}

    <!-- Lazy-Loaded 3-Tab PO-98 Synth Studio (Volca Rack) -->
    {#if musicView.uiMode === "synth_studio"}
        {#if SynthStudioModalComp && studioController}
            <SynthStudioModalComp
                studio={studioController}
                isPlaying={musicView.isGrooveboxPlaying}
                cueMode={musicView.cueMode}
                isGuest={!$userProfile}
                canGoLive={musicView.canGoLive}
                bankQuantize={musicView.bankQuantize}
                getPlayheadState={() => musicController.getPlayheadState()}
                onTogglePlay={handleStudioTogglePlay}
                onPlayPattern={(idx: number, q: 'bar' | 'step16') => lazyPocketGroovebox.requestBankJump(idx, q)}
                onQuantizeChange={(q: 'bar' | 'step16') => musicController.setBankQuantize(q)}
                onPreviewTrack={(tr: any, deg?: number) => lazyPocketGroovebox.previewTrack(tr, deg)}
                onGoLive={handleSynthGoLive}
                onStopLive={() => musicController.stopLive()}
                onDock={() => musicController.expandSynth()}
                onClose={() => musicController.closeUi()}
            />
        {:else}
            <div class="modal-overlay" data-sfx="none">
                <div class="win98-window" style="padding:14px; text-align:center;">
                    {#if synthStudioLoadFailed}
                        <p>Failed to load Synth Studio.</p>
                        <button type="button" class="win98-btn" onclick={() => ensureSynthStudioLoaded()}>Retry</button>
                        <button type="button" class="win98-btn" onclick={() => musicController.expandSynth()}>Open Dock</button>
                    {:else}
                        <p>Loading PO-98 Synth Studio…</p>
                    {/if}
                </div>
            </div>
        {/if}
    {/if}

    <!-- Modal 5: 🦋 WILD FIREFLY NET CATCHER CHALLENGE -->
    {#if showFireflyCatcherModal}
        <div class="modal-overlay" onclick={closeFireflyCatcher}>
            <div class="win98-window firefly-catcher-window" onclick={(e) => e.stopPropagation()}>
                <div class="win98-title-bar">
                    <span class="win98-title">🦋 Sakura Park — Firefly Net Catcher</span>
                    <button class="win98-close" onclick={closeFireflyCatcher}>X</button>
                </div>
                <div class="win98-body arcade-body">
                    <div class="roulette-status-bar" style="background:#0d1f16; color:#ccff66; border-color:#2e7d32;">
                        <span>🎯 Catches: <strong>{catcherHits} / {CATCHER_REQUIRED_HITS}</strong></span>
                        <span>⏱️ Time: <strong>{catcherTimeLeft.toFixed(1)}s</strong></span>
                        <span>🫙 Jar: <strong>{fireflyJarCount} ✨</strong></span>
                    </div>

                    <div
                        class="arcade-crt-stage firefly-catcher-stage"
                        onmousemove={handleCatcherPointerMove}
                        ontouchmove={handleCatcherPointerMove}
                        onmousedown={swingFireflyNet}
                    >
                        <!-- Moonlit forest atmosphere -->
                        <div class="catcher-moon">🌙</div>

                        <!-- Decoy hazards (Wasps & Bats) -->
                        {#each catcherDecoys as decoy (decoy.id)}
                            <div
                                class="catcher-decoy-sprite"
                                style="left:{decoy.x - 12}px; top:{decoy.y - 12}px;"
                            >
                                {decoy.icon}
                            </div>
                        {/each}

                        <!-- Erratic Wild Firefly Target -->
                        <div
                            class="catcher-firefly-sprite"
                            style="left:{catcherTarget.x - 14}px; top:{catcherTarget.y - 14}px;"
                        >
                            <span class="catcher-firefly-core">✨</span>
                        </div>

                        <!-- Player Bamboo Net Reticle -->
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
                            <div class="arcade-crt-overlay">
                                <div class="crt-title" style="color:#ccff66;">
                                    {catcherPhase === "won"
                                        ? "🫙✨ WILD FIREFLY CAPTURED!"
                                        : "💨 THE FIREFLY DARTED INTO THE TREES!"}
                                </div>
                                <p class="crt-sub">
                                    {catcherPhase === "won"
                                        ? `You now have ${fireflyJarCount} firefl${fireflyJarCount === 1 ? "y" : "ies"} in your jar to light a 24h Sky Wish Lantern!`
                                        : "Track the darting glow and time 3 net swings while avoiding 🐝 & 🦇."}
                                </p>
                            </div>
                        {/if}
                    </div>

                    <div class="arcade-controls-row">
                        {#if catcherPhase === "playing"}
                            <button class="win98-btn cashout-btn" style="flex:1;" onclick={() => swingFireflyNet()}>
                                🦋 SWING NET! [Click / Space] ({catcherHits}/{CATCHER_REQUIRED_HITS})
                            </button>
                        {:else}
                            <button class="win98-btn" style="flex:1;" onclick={startFireflyCatcherGame}>
                                🔄 Hunt Another Firefly
                            </button>
                            <button
                                class="win98-btn primary-start-btn"
                                style="flex:1.2;"
                                onclick={() => {
                                    closeFireflyCatcher();
                                    openLanternSanctuary();
                                }}
                            >
                                🏮 Go to Sky Lanterns ({fireflyJarCount} ✨)
                            </button>
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Modal 7: 🏛️ UWU GRAND ART MUSEUM — Lazy Loaded on Demand -->
    {#if showMuseumModal}
        {#if MuseumStudioModalComp}
            {@const StudioComp = MuseumStudioModalComp}
            <StudioComp
                {museumState}
                initialTab={museumModalTab}
                initialSpotNumber={activeMuseumSpot}
                myUserId={myId}
                myUsername={myUsername}
                myDisplayName={$userProfile?.x_display_name || myUsername}
                myAvatarUrl={toCompactAvatarUrl($userProfile?.avatar_url, $userProfile?.avatar_traits)}
                myChips={chips}
                onClose={() => (showMuseumModal = false)}
                onSaveToVault={handleSaveArtworkToVault}
                onExhibitOnSpot={handleExhibitArtworkOnSpot}
                onSubmitToQueue={handleSubmitArtworkToQueue}
                onCuratorApproveToSpot={handleCuratorApproveToSpot}
                onRemoveFromQueue={handleRemoveFromCuratorQueue}
                onVacateSpot={handleVacateMuseumSpot}
                onDeleteFromVault={handleDeleteArtworkFromVault}
                onToggleLike={handleToggleMuseumLike}
                onTipArtist={(artistUsername: string) => {
                    showMuseumModal = false;
                    openSendUwuModal(artistUsername);
                }}
            />
        {:else}
            <div class="modal-overlay" onclick={() => (showMuseumModal = false)}>
                <div class="win98-window" style="padding: 16px 24px; font-weight: bold;" onclick={(e) => e.stopPropagation()}>
                    🏛️ Loading 2D/3D Art Studio...
                </div>
            </div>
        {/if}
    {/if}

    <!-- Non-Blocking Zero-WebSocket Ghost Walk-In Preview Bar (S3) -->
    {#if !$userProfile && !$authLoading}
        <div class="ghost-preview-bar" class:has-prompt={Boolean(nearbyPrompt)} role="region" aria-label="Preview Mode Notice">
            <span class="ghost-preview-text">
                👻 <strong>Preview Mode</strong> — Walk all 3 rooms & inspect exhibits freely. Sign in with 𝕏 to join live players, chat & wager <code>$UWU</code>.
            </span>
            <button
                type="button"
                class="win98-btn ghost-signin-btn"
                onclick={() => openGlobalXAuthModal()}
            >
                𝕏 Sign In
            </button>
        </div>
    {/if}
</div>

<style>
    .mmo-container {
        position: relative;
        container-type: size;
        container-name: mmo;
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        background-color: #c0c0c0;
        overflow: hidden;
        user-select: none;
        font-family: "MS Sans Serif", Tahoma, Arial, sans-serif;
    }

    .mmo-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 4px 8px;
        background: linear-gradient(90deg, #000080, #1034a6);
        color: #ffffff;
        font-size: 11px;
        font-weight: bold;
        flex-shrink: 0;
        border-bottom: 2px solid #808080;
        gap: 6px;
        flex-wrap: nowrap;
        min-height: 32px;
        box-sizing: border-box;
    }

    .toolbar-left,
    .toolbar-right,
    .quick-travel-bar {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .toolbar-left {
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
    }

    .toolbar-right {
        flex-shrink: 0;
        white-space: nowrap;
    }

    .quick-travel-bar {
        background: rgba(0, 0, 0, 0.32);
        padding: 2px 6px;
        border: 1px solid rgba(255, 255, 255, 0.25);
    }

    .qt-label {
        font-size: 11px;
        color: #ffff00;
    }

    .qt-btn {
        padding: 2px 6px;
        font-size: 10px;
    }

    .room-pill,
    .online-pill,
    .chips-pill {
        background: rgba(0, 0, 0, 0.45);
        padding: 2px 7px;
        border-radius: 2px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        display: inline-flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
        flex-shrink: 0;
    }

    .room-pill {
        width: 195px;
        max-width: 195px;
        min-width: 0;
        flex: 0 1 195px;
        justify-content: space-between;
        overflow: hidden;
        box-sizing: border-box;
    }

    /* FLOATING GAME-FIRST TOP HUD OVERLAY */
    .mmo-floating-hud {
        position: absolute;
        top: 8px;
        left: 8px;
        right: 8px;
        z-index: 30;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        pointer-events: none;
    }

    .hud-cluster-left,
    .hud-cluster-right {
        display: flex;
        align-items: center;
        gap: 6px;
        pointer-events: auto;
        min-width: 0;
    }

    .hud-zone-pill {
        background: rgba(8, 12, 48, 0.88);
        color: #ffffff;
        border: 1px solid rgba(0, 229, 255, 0.55);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
        padding: 4px 9px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: bold;
        max-width: 220px;
    }

    .hud-caret {
        font-size: 9px;
        opacity: 0.75;
    }

    .hud-chips-pill {
        background: rgba(8, 12, 48, 0.88);
        color: #ffd700;
        border: 1px solid rgba(255, 215, 0, 0.55);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
        padding: 2px 4px 2px 8px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: bold;
        white-space: nowrap;
    }

    .hud-daily-mini {
        padding: 2px 6px;
        font-size: 10px;
        font-weight: bold;
    }

    .hud-daily-mini.daily-ready {
        background: #007a3d;
        color: #ffff80;
    }

    .hud-popover-anchor {
        position: relative;
        display: inline-flex;
    }

    .hud-action-pill {
        padding: 4px 9px;
        font-size: 11px;
        font-weight: bold;
        box-shadow: 2px 2px 8px rgba(0, 0, 0, 0.45);
        white-space: nowrap;
    }

    .hub-popover {
        position: absolute;
        top: calc(100% + 5px);
        right: 0;
        width: 228px;
        z-index: 65;
    }

    .hub-grid {
        padding: 6px;
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 5px;
    }

    .hub-tile-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 7px 8px;
        text-align: left;
        font-size: 11px;
    }

    .hub-tile-btn.museum {
        background: #4a148c;
        color: #ffd700;
    }

    .audio-popover {
        position: absolute;
        top: calc(100% + 5px);
        right: 0;
        width: 210px;
        z-index: 65;
    }

    .audio-pop-body {
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .audio-pop-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        padding: 5px 8px;
    }

    .zoom-control-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: bold;
        color: #000000;
        padding-top: 2px;
    }

    .zoom-btns {
        display: flex;
        gap: 3px;
    }

    .contextual-e-pill {
        position: absolute;
        bottom: 12px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 25;
        background: rgba(6, 16, 68, 0.94);
        color: #ffffff;
        border: 1.5px solid #00ffff;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.65);
        padding: 5px 12px;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 11.5px;
        font-weight: bold;
        font-family: inherit;
        cursor: pointer;
        white-space: nowrap;
        max-width: calc(100% - 24px);
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .contextual-e-pill:hover {
        background: #000080;
    }

    .e-key-badge {
        background: #00ffff;
        color: #000033;
        padding: 1px 5px;
        font-size: 10px;
        font-weight: 900;
    }

    .emote-popover {
        position: absolute;
        bottom: calc(100% + 6px);
        left: 0;
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        z-index: 65;
        width: 210px;
    }

    .global-chat-dock-btn {
        font-weight: bold;
        white-space: nowrap;
    }

    .room-name-text {
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .chips-pill {
        color: #ffd700;
        border-color: rgba(255, 215, 0, 0.5);
    }

    .wl-badge {
        color: #a0e8ff;
        font-size: 10px;
    }

    .daily-reward-btn {
        padding: 2px 7px;
        font-size: 10px;
        font-weight: bold;
        background: #d4d0c8;
        color: #333333;
    }

    .daily-reward-btn.daily-ready {
        background: #007a3d;
        color: #ffff80;
        box-shadow: 0 0 6px rgba(0, 255, 136, 0.7);
    }

    .leaderboard-btn {
        background: #ffd700;
        color: #000000;
        font-weight: bold;
        padding: 2px 7px;
    }

    .museum-open-btn {
        background: #4a148c;
        color: #ffd700;
        font-weight: bold;
        padding: 2px 7px;
    }

    .museum-item {
        color: #4a148c;
        font-weight: bold;
    }

    .send-uwu-btn {
        background: #004d40;
        color: #ffffff;
        font-weight: bold;
        padding: 2px 7px;
    }

    .guide-btn {
        padding: 2px 7px;
        font-weight: bold;
    }

    .canvas-wrapper {
        position: relative;
        flex: 1;
        width: 100%;
        height: 100%;
        background: #050510;
        overflow: hidden;
        cursor: pointer;
    }

    canvas {
        display: block;
    }

    .status-notice {
        position: absolute;
        top: 58px;
        left: 50%;
        transform: translateX(-50%);
        background: #000080;
        color: #ffff00;
        border: 2px solid #00ffff;
        padding: 6px 14px;
        font-size: 12px;
        font-weight: bold;
        box-shadow: 3px 3px 0px #000000;
        pointer-events: none;
        z-index: 26;
        white-space: nowrap;
    }

    /* Interactive Game HUD Overlay (Whispering Woods social stations clear floating top bar) */
    .game-hud {
        position: absolute;
        top: 58px;
        left: 12px;
        width: 355px;
        max-width: calc(100vw - 24px);
        z-index: 25;
        box-shadow: 4px 4px 12px rgba(0, 0, 0, 0.85);
    }

    .hud-body {
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        color: #000000;
    }

    .hud-instructions {
        background: #ffffe1;
        border: 1px solid #808080;
        padding: 5px 7px;
        font-size: 11px;
        line-height: 1.35;
        color: #111111;
    }

    .bj-dealer-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        background: linear-gradient(90deg, #1b0c30, #0d2b4e);
        border: 1px solid #ffd700;
        padding: 4px 8px;
        color: #ffffff;
    }

    .bj-dealer-sprite {
        width: 44px;
        height: 44px;
        object-fit: contain;
        image-rendering: pixelated;
        background: transparent !important;
        filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.6));
        flex-shrink: 0;
    }

    .bj-dealer-info {
        display: flex;
        flex-direction: column;
        font-size: 10px;
        line-height: 1.3;
    }

    .wager-selector {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: bold;
    }

    .wager-btn {
        padding: 2px 7px;
        font-size: 11px;
    }

    .wager-btn.active-wager {
        background: #000080;
        color: #ffff00;
        font-weight: bold;
    }

    .round-steps-row {
        display: flex;
        justify-content: space-between;
        gap: 4px;
        margin-bottom: 5px;
    }

    .r-pill {
        flex: 1;
        text-align: center;
        background: #222842;
        color: #8892b0;
        font-size: 10px;
        padding: 2px 0;
        border: 1px solid #444c6e;
    }

    .r-pill.active {
        background: #007a3d;
        color: #ffff80;
        font-weight: bold;
        border-color: #00ff88;
    }

    .dice-seats-row {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 4px;
    }

    .seat-badge {
        display: flex;
        flex-direction: column;
        align-items: center;
        background: #d4d0c8;
        border: 1px solid #808080;
        padding: 4px 2px;
        font-size: 10px;
        cursor: pointer;
        font-family: inherit;
    }

    .seat-badge.occupied {
        background: #fff8e1;
        border-color: #ff9900;
    }

    .seat-badge.ready {
        background: #c8e6c9;
        border-color: #008000;
    }

    .seat-title {
        font-weight: bold;
        color: #000080;
    }

    .seat-user {
        font-size: 9px;
        max-width: 70px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .seat-status {
        font-size: 9px;
        font-weight: bold;
    }

    .seat-empty {
        font-size: 9px;
        color: #555555;
    }

    .dice-tournament-banner {
        background: #101426;
        color: #ffffff;
        padding: 6px;
        border: 1px solid #00ffff;
        font-size: 11px;
    }

    .tournament-winner {
        font-weight: bold;
        color: #ffd700;
        text-align: center;
        margin-top: 4px;
    }

    .scores-table {
        display: flex;
        flex-direction: column;
        gap: 3px;
    }

    .player-score-row {
        display: flex;
        justify-content: space-between;
        font-size: 10px;
        padding: 3px 5px;
        background: rgba(255, 255, 255, 0.08);
    }

    .player-score-row.is-winner {
        background: rgba(255, 215, 0, 0.28);
        color: #ffff00;
        font-weight: bold;
    }

    .hud-actions-col {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .bot-test-btn {
        background: #004d40;
        color: #ffffff;
        font-weight: bold;
    }

    .primary-start-btn {
        background: #008000;
        color: #ffffff;
        font-weight: bold;
        padding: 6px;
    }

    .cashout-btn {
        background: #ffd700;
        color: #000000;
        font-weight: bold;
        padding: 7px;
        font-size: 12px;
    }

    /* Roulette Grid */
    .roulette-status-bar {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        background: #e0e0e0;
        padding: 3px 6px;
        border: 1px inset #ffffff;
    }

    .roulette-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 4px;
    }

    .meme-tile-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 4px;
        font-size: 10px;
    }

    .meme-tile-btn.active-bet {
        background: #fff9c4;
        outline: 2px solid #ff9900;
    }

    .meme-icon {
        font-size: 15px;
    }

    .meme-title {
        font-size: 9px;
        max-width: 85px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .meme-multiplier {
        font-weight: bold;
    }

    /* Blackjack, Slots, Crash & Mines HUD */
    .bj-table-box {
        background: #094a28;
        color: #ffffff;
        padding: 6px;
        border: 2px inset #808080;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .bj-hand-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
    }

    .bj-cards {
        display: flex;
        gap: 4px;
    }

    .playing-card {
        background: #ffffff;
        color: #000000;
        padding: 2px 5px;
        border-radius: 2px;
        font-weight: bold;
        font-size: 11px;
        border: 1px solid #000000;
    }

    .playing-card.red-suit {
        color: #d50000;
    }

    .bj-status-msg {
        font-size: 11px;
        font-weight: bold;
        text-align: center;
        padding: 3px;
        background: #eaeaea;
        border: 1px inset #ffffff;
    }

    .bj-actions-row {
        display: flex;
        gap: 5px;
    }

    .bj-btn {
        flex: 1;
        font-weight: bold;
    }

    .slot-reels-display {
        display: flex;
        justify-content: center;
        gap: 8px;
        background: #140a24;
        padding: 8px;
        border: 2px inset #ffd700;
    }

    .slot-reel-cell {
        width: 52px;
        height: 46px;
        background: #ffffff;
        border: 2px solid #ffd700;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 26px;
    }

    .slot-reel-cell.spinning {
        filter: blur(1px);
        transform: scale(0.96);
    }

    .crash-display {
        background: #0d1326;
        color: #00ff88;
        border: 2px inset #808080;
        padding: 10px;
        display: flex;
        flex-direction: column;
        align-items: center;
    }

    .crash-display.crashed {
        color: #ff3355;
    }

    .crash-mult {
        font-size: 24px;
        font-weight: bold;
        font-family: monospace;
    }

    .crash-sub {
        font-size: 10px;
        color: #d0d8e8;
    }

    .mines-grid {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 3px;
        background: #141c2b;
        padding: 5px;
        border: 2px inset #808080;
    }

    .mines-cell {
        height: 30px;
        font-weight: bold;
        font-size: 13px;
        padding: 0;
        display: flex;
        align-items: center;
        justify-content: center;
    }

    .mines-cell.revealed {
        background: #e0f2f1;
    }

    /* Leaderboard Modal */
    .leaderboard-window {
        width: 640px;
        max-width: 96vw;
    }

    .my-stats-banner {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 6px;
        background: #10182c;
        color: #ffffff;
        padding: 8px;
        border: 2px inset #808080;
        margin-bottom: 8px;
    }

    .stat-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
    }

    .stat-label {
        font-size: 9px;
        color: #b0c4de;
        text-transform: uppercase;
    }

    .stat-val {
        font-size: 12px;
        font-weight: bold;
        margin-top: 2px;
    }

    .stat-val.gold {
        color: #ffd700;
    }

    .pos {
        color: #00aa44;
        font-weight: bold;
    }

    .my-stats-banner .pos {
        color: #00ff88;
    }

    .neg {
        color: #cc0033;
        font-weight: bold;
    }

    .my-stats-banner .neg {
        color: #ff6680;
    }

    .lb-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 6px;
    }

    .lb-tabs {
        display: flex;
        gap: 4px;
    }

    .lb-table-wrap {
        max-height: 280px;
        overflow-y: auto;
        background: #ffffff;
        border: 2px inset #808080;
    }

    .lb-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
    }

    .lb-table th {
        background: #dfdfdf;
        border-bottom: 1px solid #808080;
        padding: 5px 6px;
        text-align: left;
        position: sticky;
        top: 0;
    }

    .lb-table td {
        padding: 5px 6px;
        border-bottom: 1px solid #eeeeee;
    }

    .lb-table tr.is-me {
        background: #fff9c4;
    }

    .online-dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #999999;
        margin-right: 4px;
    }

    .online-dot.on {
        background: #00cc44;
    }

    .you-tag {
        font-size: 9px;
        color: #000080;
        font-weight: bold;
        margin-left: 3px;
    }

    .chips-col {
        font-weight: bold;
        color: #004d40;
    }

    .w-txt {
        color: #007a3d;
        font-weight: bold;
    }

    .l-txt {
        color: #b71c1c;
    }

    .tip-mini-btn {
        padding: 1px 6px;
        font-size: 10px;
        background: #e8f5e9;
    }

    .lb-empty {
        padding: 20px;
        text-align: center;
        color: #555555;
        font-size: 12px;
    }

    /* Send $UWU Transfer Modal */
    .transfer-window {
        width: 380px;
        max-width: 94vw;
    }

    .transfer-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .transfer-balance-row {
        background: #10182c;
        color: #ffd700;
        padding: 6px 8px;
        font-size: 12px;
        border: 1px inset #808080;
        text-align: center;
    }

    .quick-recipients,
    .field-col {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .field-label {
        font-size: 11px;
        font-weight: bold;
    }

    .recipient-pills,
    .preset-amounts {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }

    .transfer-input {
        padding: 5px 7px;
        font-size: 12px;
    }

    .transfer-error {
        background: #ffebee;
        color: #b71c1c;
        border: 1px solid #b71c1c;
        padding: 4px 6px;
        font-size: 11px;
        font-weight: bold;
    }

    .transfer-actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
        margin-top: 4px;
    }

    /* Guide & Arcade Modals */
    .guide-window {
        width: 580px;
        max-width: 94vw;
    }

    .guide-intro {
        font-size: 12px;
        margin: 0 0 8px 0;
        line-height: 1.4;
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

    /* Mobile Virtual Joystick & PTT (hidden on fine-pointer desktops) */
    @media (hover: hover) and (pointer: fine) {
        .touch-joystick-zone,
        .mobile-ptt-btn {
            display: none !important;
        }
    }

    .touch-joystick-zone {
        position: absolute;
        bottom: 14px;
        left: 14px;
        width: 90px;
        height: 90px;
        z-index: 5;
        touch-action: none;
    }

    .joystick-base {
        width: 82px;
        height: 82px;
        border-radius: 50%;
        background: rgba(0, 0, 0, 0.4);
        border: 2px solid rgba(255, 255, 255, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
    }

    .joystick-knob {
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: #008080;
        border: 2px solid #00ffff;
        pointer-events: none;
    }

    .mobile-ptt-btn {
        position: absolute;
        bottom: 14px;
        right: 14px;
        width: 72px;
        height: 72px;
        border-radius: 50%;
        background: #000080;
        border: 2px solid #c0c0c0;
        color: #ffffff;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        z-index: 6;
    }

    .mobile-ptt-btn.active {
        background: #008000;
        border-color: #00ff00;
    }

    .ptt-icon {
        font-size: 22px;
    }

    .ptt-label {
        font-size: 8px;
        font-weight: bold;
    }

    /* Bottom Action Bar (compact 34px dock) */
    .mmo-action-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 3px 6px;
        background: #c0c0c0;
        border-top: 2px solid #ffffff;
        flex-shrink: 0;
        min-height: 34px;
    }

    .dance-toggle-btn {
        font-weight: bold;
        white-space: nowrap;
        padding: 2px 7px;
    }

    .dance-toggle-btn.dancing-live {
        background: #0e7490;
        color: #ffffff;
        border-color: #00ffff #004455 #004455 #00ffff;
    }

    @container mmo (max-width: 600px) {
        .dance-btn-text {
            display: none;
        }
    }

    .dance-cycle-btn {
        font-weight: bold;
        background: #000080;
        color: #ffffff;
        white-space: nowrap;
    }

    .quick-emotes {
        display: flex;
        gap: 3px;
    }

    .chat-form {
        display: flex;
        flex: 1;
        gap: 5px;
    }

    .chat-input {
        flex: 1;
        padding: 4px 6px;
        font-size: 12px;
    }

    .desktop-ptt-hint {
        font-size: 10px;
        color: #333333;
        white-space: nowrap;
    }

    /* Windows 98 Controls */
    .win98-btn {
        background: #c0c0c0;
        border: none;
        box-shadow: inset -1px -1px 0px #000000, inset 1px 1px 0px #ffffff, inset -2px -2px 0px #808080;
        padding: 4px 8px;
        font-size: 11px;
        cursor: pointer;
        font-family: inherit;
        color: #000000;
    }

    .win98-btn:active {
        box-shadow: inset 1px 1px 0px #000000, inset -1px -1px 0px #ffffff;
    }

    .win98-input {
        background: #ffffff;
        border: none;
        box-shadow: inset 1px 1px 0px #808080, inset -1px -1px 0px #ffffff, inset 2px 2px 0px #000000;
        outline: none;
        font-family: inherit;
    }

    .modal-overlay {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.65);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 50;
    }

    .win98-window {
        background: #c0c0c0;
        border: 2px solid #ffffff;
        box-shadow: inset -1px -1px 0px #000000, inset 1px 1px 0px #dfdfdf, 3px 3px 10px rgba(0, 0, 0, 0.8);
    }

    .win98-title-bar {
        background: linear-gradient(90deg, #000080, #1084d0);
        color: #ffffff;
        padding: 3px 6px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-weight: bold;
        font-size: 12px;
    }

    .win98-close {
        background: #c0c0c0;
        border: 1px solid #000000;
        font-weight: bold;
        cursor: pointer;
        padding: 0 5px;
    }

    .win98-body {
        padding: 10px;
        color: #000000;
    }

    /* Graffiti & DJ Modals */
    .graffiti-window {
        width: 420px;
        max-width: 94vw;
    }

    .graffiti-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 8px;
    }

    .palette-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 3px;
        max-width: 240px;
    }

    .color-swatch {
        width: 16px;
        height: 16px;
        border: 1px solid #000000;
        cursor: pointer;
    }

    .color-swatch.selected {
        outline: 2px solid #ffffff;
    }

    .brush-size-row {
        display: flex;
        gap: 4px;
    }

    .tool-btn.active-tool {
        background: #000080;
        color: #ffffff;
    }

    .canvas-paint-wrapper {
        display: flex;
        justify-content: center;
        background: #000000;
        border: 2px inset #808080;
    }

    .graffiti-interactive-canvas {
        width: 384px;
        height: 256px;
        image-rendering: pixelated;
        cursor: crosshair;
    }

    .graffiti-footer {
        margin-top: 6px;
        font-size: 11px;
        text-align: center;
    }

    /* (DJ modal styles moved to ClubDeckModal.svelte) */

    /* --- SLEEK TOP BAR DROPDOWN, 3D DICE, ROULETTE WHEEL & LSD CRASH STAGE --- */
    .online-inline {
        margin-left: 4px;
        padding-left: 5px;
        border-left: 1px solid rgba(255, 255, 255, 0.25);
        font-size: 10px;
        color: #80ffaa;
    }

    .travel-dropdown-wrap {
        position: relative;
    }

    .map-menu-btn {
        font-weight: bold;
        padding: 2px 7px;
        background: #d4d0c8;
    }

    .travel-popover.grouped-map {
        position: absolute;
        top: calc(100% + 5px);
        right: 0;
        width: 256px;
        padding: 0;
        display: flex;
        flex-direction: column;
        z-index: 65;
    }

    .map-groups-body {
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .map-group-title {
        font-size: 10px;
        font-weight: bold;
        color: #000080;
        border-bottom: 1px solid #808080;
        padding-bottom: 2px;
    }

    .map-group-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 4px;
    }

    .travel-item {
        background: #dfdfdf;
        border: 1px solid transparent;
        padding: 5px 8px;
        text-align: left;
        font-size: 11px;
        font-weight: bold;
        font-family: inherit;
        cursor: pointer;
        color: #000000;
    }

    .travel-item:hover {
        background: #000080;
        color: #ffff00;
    }

    .travel-item.woods-item {
        border-top: 1px solid #808080;
        color: #1b5e20;
    }

    .travel-item.woods-item:hover {
        background: #1b5e20;
        color: #ffffff;
    }

    .dj-open-btn {
        background: #311b92;
        color: #00ffff;
        font-weight: bold;
        padding: 2px 7px;
    }

    .icon-only-btn {
        padding: 2px 6px;
        font-size: 11px;
    }

    .hud-payout-tag {
        background: rgba(0, 0, 0, 0.45);
        color: #ffd700;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 2px;
        border: 1px solid rgba(255, 215, 0, 0.5);
    }

    /* 3D Visual Craps Dice Arena (2-to-4 Party Turn-Based Grid) */
    .dice-turn-banner {
        background: #102027;
        color: #e0f7fa;
        border: 1px solid #4fc3f7;
        padding: 5px 8px;
        font-size: 11px;
        text-align: center;
        border-radius: 2px;
        line-height: 1.3;
    }

    .dice-turn-banner.my-turn {
        background: linear-gradient(90deg, #004d40, #1b5e20);
        color: #ffff00;
        border-color: #00ff88;
        box-shadow: 0 0 8px rgba(0, 255, 136, 0.45);
    }

    .dice-turn-banner.finished {
        background: #311b92;
        color: #ffd700;
        border-color: #ffd700;
    }

    .dice-arena-box {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
        background: radial-gradient(circle at 50% 50%, #0d4228 0%, #062315 100%);
        border: 2px inset #808080;
        padding: 8px;
        color: #ffffff;
    }

    .dice-fighter-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
        background: rgba(0, 0, 0, 0.38);
        border: 1px solid rgba(255, 255, 255, 0.22);
        padding: 6px;
        border-radius: 3px;
        transition: border-color 0.15s, box-shadow 0.15s;
    }

    .dice-fighter-card.active-turn-glow {
        border-color: #00ff88;
        box-shadow: inset 0 0 10px rgba(0, 255, 136, 0.38), 0 0 6px rgba(0, 255, 136, 0.35);
        background: rgba(0, 255, 136, 0.12);
    }

    .dice-fighter-card.winner-glow {
        border-color: #ffd700;
        box-shadow: inset 0 0 12px rgba(255, 215, 0, 0.5);
        background: rgba(255, 215, 0, 0.16);
    }

    .fighter-header {
        width: 100%;
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 10px;
        font-weight: bold;
        gap: 4px;
    }

    .fighter-name {
        color: #e0f7fa;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 110px;
    }

    .fighter-sum {
        background: #000000;
        color: #ffd700;
        font-size: 12px;
        font-family: monospace;
        padding: 1px 5px;
        border: 1px solid #ffd700;
        border-radius: 2px;
        flex-shrink: 0;
    }

    .party-turn-pill-row {
        width: 100%;
        display: flex;
        justify-content: center;
    }

    .party-state-tag {
        font-size: 9px;
        font-weight: bold;
        padding: 1px 6px;
        border-radius: 2px;
        background: rgba(255, 255, 255, 0.12);
        color: #cfd8dc;
    }

    .party-state-tag.active {
        background: #00e676;
        color: #002211;
    }

    .party-state-tag.done {
        background: rgba(0, 229, 255, 0.22);
        color: #84ffff;
        border: 1px solid rgba(0, 229, 255, 0.45);
    }

    .party-state-tag.win {
        background: #ffd700;
        color: #000000;
    }

    .dice-pair-row {
        display: flex;
        gap: 8px;
        margin: 2px 0;
    }

    .visual-die-3d {
        width: 38px;
        height: 38px;
        background: linear-gradient(135deg, #ffffff 0%, #e6e9f0 100%);
        border: 2px solid #111111;
        border-radius: 6px;
        box-shadow:
            inset -2px -2px 0px #b0b8c8,
            inset 2px 2px 0px #ffffff,
            2px 3px 5px rgba(0, 0, 0, 0.65);
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        grid-template-rows: repeat(3, 1fr);
        padding: 4px;
        place-items: center;
    }

    .visual-die-3d.dealer-die {
        background: linear-gradient(135deg, #fff8e1 0%, #ffe082 100%);
        border-color: #5d4037;
    }

    .visual-die-3d.shaking {
        animation: dieTumble 0.14s linear infinite;
    }

    @keyframes dieTumble {
        0% {
            transform: rotate(-10deg) scale(1.04);
        }
        50% {
            transform: rotate(10deg) translateY(-2px);
        }
        100% {
            transform: rotate(-6deg) scale(0.98);
        }
    }

    .die-pip {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: transparent;
    }

    .fighter-rounds {
        display: flex;
        gap: 3px;
        flex-wrap: wrap;
        justify-content: center;
    }

    .mini-r-chip {
        font-size: 9px;
        padding: 1px 4px;
        background: rgba(255, 255, 255, 0.1);
        color: #b0bec5;
        border-radius: 2px;
        border: 1px solid transparent;
    }

    .mini-r-chip.current {
        border-color: #ffd700;
        color: #ffff00;
    }

    .mini-r-chip.filled {
        background: rgba(0, 255, 136, 0.22);
        color: #ffffff;
        font-weight: bold;
    }

    .dice-lobby-btns {
        display: flex;
        flex-direction: column;
        gap: 4px;
        width: 100%;
    }

    .roll-my-turn-btn {
        background: linear-gradient(90deg, #00c853, #009624) !important;
        color: #ffffff !important;
        font-size: 12px !important;
        padding: 7px 10px !important;
        box-shadow: 0 0 8px rgba(0, 230, 118, 0.5);
    }

    .pvp-ready-btn.is-ready {
        background: #1b5e20 !important;
        color: #ffff00 !important;
    }

    .start-ready-now-btn {
        background: #ff6f00 !important;
        color: #ffffff !important;
    }

    .dice-result-banner {
        background: #263238;
        color: #ffffff;
        font-weight: bold;
        font-size: 11px;
        text-align: center;
        padding: 5px;
        border: 1px solid #90a4ae;
    }

    .dice-result-banner.win {
        background: #004d40;
        color: #ffff00;
        border-color: #00ff88;
    }

    /* Meme Roulette Wheel Banner */
    .roulette-wheel-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        background: linear-gradient(90deg, #140826, #0b2438);
        border: 2px inset #808080;
        padding: 6px 8px;
        color: #ffffff;
    }

    .wheel-disc-wrap {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: radial-gradient(circle, #ffd700 0%, #b71c1c 60%, #111 100%);
        border: 2px solid #ffd700;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .wheel-disc {
        font-size: 22px;
        line-height: 1;
        transition: transform 0.08s linear;
    }

    .wheel-info-col {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 11px;
    }

    .spinning-badge {
        color: #00ffff;
        font-weight: bold;
    }

    .wheel-history-row {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        color: #b0bec5;
    }

    .hist-pip {
        font-size: 13px;
    }

    .slot-paytable-strip {
        display: flex;
        justify-content: space-around;
        background: #1a102c;
        color: #ffd700;
        font-size: 10px;
        font-weight: bold;
        padding: 3px 6px;
        border: 1px solid #4a148c;
    }

    /* Rocket Crash LSD Trip Stage */
    .crash-history-pills {
        display: flex;
        gap: 3px;
    }

    .ch-tag {
        font-size: 9px;
        padding: 1px 4px;
        background: rgba(183, 28, 28, 0.85);
        color: #ffffff;
        border-radius: 2px;
        font-family: monospace;
    }

    .ch-tag.high {
        background: rgba(0, 122, 61, 0.9);
        color: #ffff80;
    }

    .crash-lsd-stage {
        position: relative;
        width: 100%;
        height: 148px;
        background: radial-gradient(circle at 30% 70%, #12072b 0%, #05030d 100%);
        border: 2px inset #808080;
        overflow: hidden;
    }

    .crash-lsd-stage.tripping {
        filter: hue-rotate(var(--lsd-hue, 0deg)) saturate(var(--lsd-sat, 1.5));
        animation: lsdJitter 0.12s infinite alternate;
    }

    .crash-lsd-stage.crashed {
        background: radial-gradient(circle at 50% 50%, #6a001d 0%, #1a0006 100%);
        filter: none;
    }

    @keyframes lsdJitter {
        0% {
            transform: translate(calc(var(--shake-px, 0px) * -1), calc(var(--shake-px, 0px) * 0.5));
        }
        100% {
            transform: translate(var(--shake-px, 0px), calc(var(--shake-px, 0px) * -0.5));
        }
    }

    /* (2-Cabinet Arcade styles moved to ArcadeCabinetsModal.svelte) */

    /* Wild Firefly Net Catcher Mini-Game Modal */
    .firefly-catcher-window {
        width: 400px;
        max-width: 96vw;
    }

    .firefly-catcher-stage {
        background: radial-gradient(circle at 50% 25%, #163324 0%, #07140d 65%, #030906 100%);
        box-shadow: inset 0 0 22px rgba(105, 240, 174, 0.25);
        cursor: crosshair;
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
        background: radial-gradient(circle, rgba(234, 255, 123, 0.95) 0%, rgba(105, 240, 174, 0.45) 55%, transparent 100%);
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
        font-size: 11px;
        font-weight: bold;
        white-space: nowrap;
        pointer-events: none;
    }

    /* 24-Hour Sky Wish Lantern Sanctuary Modal */
    .lantern-sanctuary-window {
        width: 560px;
        max-width: 96vw;
    }

    .lantern-sanctuary-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .lantern-compose-card {
        background: linear-gradient(180deg, #0d1f17 0%, #07120d 100%);
        border: 2px inset #2e7d32;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 7px;
        color: #e8f5e9;
    }

    .lantern-compose-top {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }

    .jar-status-badge {
        display: flex;
        flex-direction: column;
        font-size: 11px;
        color: #ffd54f;
    }

    .jar-status-badge.has-firefly {
        color: #ccff66;
    }

    .lantern-color-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 11px;
    }

    .lantern-color-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }

    .lantern-color-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        padding: 3px 7px;
    }

    .color-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        border: 1px solid #000;
        display: inline-block;
    }

    .lantern-input-row {
        display: flex;
        gap: 6px;
        align-items: center;
    }

    .lantern-need-firefly-notice {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        background: rgba(255, 213, 79, 0.12);
        border: 1px dashed #ffd54f;
        padding: 6px 8px;
        font-size: 11px;
        color: #fff8e1;
    }

    .lantern-sky-header {
        font-size: 11px;
        font-weight: bold;
        color: #1b5e20;
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .lantern-sky-grid {
        max-height: 250px;
        overflow-y: auto;
        background: radial-gradient(circle at 50% 15%, #162238 0%, #090d18 75%, #05070e 100%);
        border: 3px inset #808080;
        padding: 8px;
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
    }

    .lantern-sky-empty {
        grid-column: 1 / -1;
        text-align: center;
        padding: 28px 12px;
        color: #b0bec5;
        font-size: 11.5px;
    }

    .sky-lantern-card {
        background: rgba(14, 22, 38, 0.88);
        border: 1px solid var(--lantern-accent, #ffd54f);
        box-shadow: 0 0 10px rgba(255, 213, 79, 0.15);
        border-radius: 4px;
        padding: 7px 9px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 5px;
        color: #ffffff;
    }

    .sky-lantern-card-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
    }

    .sky-lantern-author {
        color: var(--lantern-accent, #ffd54f);
        display: flex;
        align-items: center;
        gap: 4px;
    }

    .sky-lantern-ttl {
        font-size: 9.5px;
        color: #90caf9;
        background: rgba(0, 0, 0, 0.45);
        padding: 1px 5px;
        border-radius: 3px;
    }

    .sky-lantern-wish {
        margin: 2px 0;
        font-size: 11.5px;
        line-height: 1.35;
        color: #fffde7;
        word-break: break-word;
    }

    .sky-lantern-card-foot {
        display: flex;
        justify-content: flex-end;
    }

    .lantern-glow-btn {
        font-size: 10px;
        padding: 2px 7px;
        background: #1c2838;
        color: #ffe082;
    }

    .lantern-glow-btn.glowed {
        background: #ffd54f;
        color: #1a1200;
        font-weight: bold;
    }

    .district-ribbon {
        position: absolute;
        top: 42px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 27;
        background: linear-gradient(90deg, rgba(10, 12, 42, 0), rgba(10, 12, 42, 0.92) 18%, rgba(10, 12, 42, 0.92) 82%, rgba(10, 12, 42, 0));
        color: #ffe57f;
        padding: 4px 28px;
        font-size: 12px;
        font-weight: bold;
        letter-spacing: 0.6px;
        border-top: 1px solid rgba(255, 215, 0, 0.5);
        border-bottom: 1px solid rgba(255, 215, 0, 0.5);
        pointer-events: none;
        white-space: nowrap;
        animation: ribbonFade 2.1s ease-out forwards;
    }

    @keyframes ribbonFade {
        0% { opacity: 0; transform: translateX(-50%) translateY(-4px); }
        12% { opacity: 1; transform: translateX(-50%) translateY(0); }
        78% { opacity: 1; transform: translateX(-50%) translateY(0); }
        100% { opacity: 0; transform: translateX(-50%) translateY(-6px); }
    }

    .ghost-preview-bar {
        position: absolute;
        bottom: 44px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 36;
        max-width: calc(100% - 20px);
        background: rgba(12, 16, 46, 0.94);
        border: 1.5px solid #00e5ff;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.65);
        color: #e2e8f0;
        padding: 5px 10px;
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 11px;
        flex-wrap: nowrap;
    }

    .ghost-preview-bar.has-prompt {
        bottom: 84px;
    }

    .ghost-preview-text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .ghost-preview-text code {
        color: #ffd700;
        font-weight: bold;
    }

    .ghost-signin-btn {
        background: #000000;
        color: #00e5ff;
        border: 1px solid #00e5ff;
        font-size: 11px;
        font-weight: bold;
        padding: 3px 9px;
        white-space: nowrap;
        flex-shrink: 0;
    }

    @container mmo (max-width: 768px) {
        .mmo-floating-hud {
            flex-direction: row;
            flex-wrap: wrap;
            align-items: center;
            gap: 4px;
            top: 6px;
            left: 6px;
            right: 6px;
        }
        .hud-cluster-left,
        .hud-cluster-right {
            min-width: 0;
            gap: 4px;
        }
        .hud-zone-pill {
            max-width: 150px;
            padding: 3px 6px;
        }
        .hub-popover,
        .audio-popover {
            right: 0;
            max-width: calc(100cqw - 16px);
        }
        .ghost-preview-bar {
            bottom: 48px;
            font-size: 10px;
        }
        .ghost-preview-text {
            white-space: normal;
            line-height: 1.25;
        }
        .desktop-ptt-hint {
            display: none;
        }
        .mmo-action-bar {
            flex-wrap: nowrap;
            padding: 4px 6px;
            padding-bottom: calc(4px + env(safe-area-inset-bottom, 0px));
            z-index: 25;
        }
        .guide-grid,
        .my-stats-banner,
        .lantern-sky-grid {
            grid-template-columns: repeat(1, 1fr);
        }
    }
</style>
