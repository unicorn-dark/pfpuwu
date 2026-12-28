<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import {
        APP_REGISTRY,
        activeWindows,
        openWindow,
        openChatDrawer,
        highestZIndex,
        hydrateDesktopLayout,
        armDesktopLayoutPersistence,
        flushDesktopLayoutPersistence
    } from "$lib/stores/os";
    import { initAuth } from "$lib/stores/auth";
    import Window from "./Window.svelte";
    import Taskbar from "./Taskbar.svelte";
    import PfpMaker from "./PfpMaker.svelte";
    import ChatboxApp from "./ChatboxApp.svelte";
    import MemeExplorerApp from "./MemeExplorerApp.svelte";
    import SoundManager from "./SoundManager.svelte";
    import {
        userProfile,
        showAuthModal,
        authModalReason,
        showAvatarCustomizer
    } from "$lib/stores/auth";
    import type { AsyncAppId } from "./asyncApps";

    let loadedAsyncApps = $state<Partial<Record<AsyncAppId, any>>>({});
    const pendingAppLoads = new Set<AsyncAppId>();

    async function ensureAsyncAppLoaded(appId: string) {
        if (
            appId !== "uwu-world" &&
            appId !== "namecard" &&
            appId !== "roadmap" &&
            appId !== "minesweeper" &&
            appId !== "privateers-blog" &&
            appId !== "x-auth-modal" &&
            appId !== "avatar-customizer-modal"
        ) {
            return;
        }
        const key = appId as AsyncAppId;
        if (loadedAsyncApps[key] || pendingAppLoads.has(key)) return;
        pendingAppLoads.add(key);
        try {
            // Depth-2 dynamic loader prevents SvelteKit from hoisting lazy app CSS into `/` index.html
            const { loadAsyncApp } = await import("./asyncApps");
            const comp = await loadAsyncApp(key);
            if (comp) {
                loadedAsyncApps = { ...loadedAsyncApps, [key]: comp };
            }
        } finally {
            pendingAppLoads.delete(key);
        }
    }

    const launchApp = (appId: string) => {
        if (appId === "chatbox") {
            openChatDrawer();
            return;
        }
        const def = APP_REGISTRY.find((a) => a.id === appId);
        if (!def) return;
        void ensureAsyncAppLoaded(appId);
        openWindow(def.id, def.title, def.defaultWidth, def.defaultHeight);
    };

    // Also pre-load any async window or on-demand auth/avatar modal when opened
    $effect(() => {
        for (const win of $activeWindows) {
            if (win.isOpen) {
                void ensureAsyncAppLoaded(win.id);
            }
        }
        if ($showAuthModal) {
            void ensureAsyncAppLoaded("x-auth-modal");
        }
        if ($showAvatarCustomizer) {
            void ensureAsyncAppLoaded("avatar-customizer-modal");
        }
    });

    const handlePageHide = () => {
        flushDesktopLayoutPersistence();
    };

    onMount(() => {
        initAuth();
        window.addEventListener("pagehide", handlePageHide);

        let path = window.location.pathname.toLowerCase();
        if (path.length > 1 && path.endsWith("/")) {
            path = path.slice(0, -1);
        }

        if (path.startsWith("/space/")) {
            // MySpace is temporarily disabled per user request
            return;
        }

        const routeApp = APP_REGISTRY.find((a) => a.route === path);
        if (routeApp) {
            // Deep-link routes open ONLY the requested window (using any saved position/size)
            // without mounting unrelated `/` windows or overwriting the user's `/` open-window set.
            hydrateDesktopLayout({ restoreOpenWindows: false });
            armDesktopLayoutPersistence(false);
            launchApp(routeApp.id);
            return;
        }

        // Default `/` route: restore persisted open/minimized windows, z-order & geometry if present
        const restored = hydrateDesktopLayout({ restoreOpenWindows: true });
        if (!restored) {
            // First-time visitor: Meme Explorer on top, PFP Maker underneath
            launchApp("pfp-app");
            launchApp("meme-explorer");
        }
        armDesktopLayoutPersistence(true);
    });

    onDestroy(() => {
        flushDesktopLayoutPersistence();
        if (typeof window !== "undefined") {
            window.removeEventListener("pagehide", handlePageHide);
        }
    });
</script>

<div class="desktop">
    <SoundManager />
    {#if loadedAsyncApps["x-auth-modal"]}
        {@const AuthModalComp = loadedAsyncApps["x-auth-modal"]}
        <AuthModalComp />
    {/if}
    {#if loadedAsyncApps["avatar-customizer-modal"]}
        {@const AvatarModalComp = loadedAsyncApps["avatar-customizer-modal"]}
        <AvatarModalComp />
    {/if}

    <div class="workspace">
        <div class="shortcuts">
            <!-- Dedicated X Identity & Persona Avatar Shortcuts -->
            {#if !$userProfile}
                <button
                    class="shortcut shortcut-login"
                    onclick={() => {
                        authModalReason.set("Sign in with X (Twitter) to choose your Persona Avatar and unlock Global Chat.");
                        showAuthModal.set(true);
                    }}
                    ondblclick={() => {
                        authModalReason.set("Sign in with X (Twitter) to choose your Persona Avatar and unlock Global Chat.");
                        showAuthModal.set(true);
                    }}
                    title="Sign in with X (Twitter)"
                >
                    <div class="icon-placeholder x-login-icon">𝕏</div>
                    <span class="x-badge-title">Sign In (𝕏)</span>
                </button>
            {:else}
                <button
                    class="shortcut shortcut-avatar"
                    onclick={() => showAvatarCustomizer.set(true)}
                    ondblclick={() => showAvatarCustomizer.set(true)}
                    title="Customize your transparent Persona Avatar"
                >
                    <div class="icon-placeholder avatar-icon-box">
                        <img
                            src={$userProfile.avatar_url || "/unicorn.png"}
                            alt="Persona Avatar"
                            class="desktop-persona-img"
                            onerror={(e: any) => (e.currentTarget.src = "/unicorn.png")}
                        />
                    </div>
                    <span>My Avatar</span>
                </button>
            {/if}

            {#each APP_REGISTRY as app (app.id)}
                <button
                    class="shortcut"
                    onclick={() => launchApp(app.id)}
                    ondblclick={() => launchApp(app.id)}
                >
                    <div class="icon-placeholder">{app.icon}</div>
                    <span>{app.title}</span>
                </button>
            {/each}
        </div>

        {#each $activeWindows as win (win.id)}
            {#if win.isOpen}
                {@const appDef = APP_REGISTRY.find((a) => a.id === win.appId)}
                <Window
                    id={win.id}
                    title={win.title}
                    icon={win.icon}
                    zIndex={win.zIndex}
                    initialWidth={win.width}
                    initialHeight={win.height}
                    initialLeft={win.left}
                    initialTop={win.top}
                    isMinimized={win.isMinimized}
                    minWidth={appDef?.minWidth || 250}
                    minHeight={appDef?.minHeight || 150}
                    initialMaximized={win.isMaximized ?? appDef?.initialMaximized ?? false}
                >
                    {#if win.id === "pfp-app"}
                        <div class="app-content">
                            <PfpMaker
                                isMinimized={win.isMinimized}
                                isFocused={win.zIndex === $highestZIndex}
                            />
                        </div>
                    {:else if win.id === "namecard"}
                        <div class="app-content">
                            {#if loadedAsyncApps["namecard"]}
                                {@const NamecardComp = loadedAsyncApps["namecard"]}
                                <NamecardComp
                                    isMinimized={win.isMinimized}
                                    isFocused={win.zIndex === $highestZIndex}
                                />
                            {:else}
                                <div class="app-chunk-loading">⌛ Loading My Namecard...</div>
                            {/if}
                        </div>
                    {:else if win.id === "meme-explorer"}
                        <div class="app-content">
                            <MemeExplorerApp />
                        </div>
                    {:else if win.id === "jspaint"}
                        <iframe
                            src="https://jspaint.app"
                            title="JS Paint"
                            class="app-iframe"
                        ></iframe>
                    {:else if win.id === "minesweeper"}
                        <div class="app-content">
                            {#if loadedAsyncApps["minesweeper"]}
                                {@const MinesweeperComp = loadedAsyncApps["minesweeper"]}
                                <MinesweeperComp />
                            {:else}
                                <div class="app-chunk-loading">⌛ Loading Minesweeper...</div>
                            {/if}
                        </div>
                    {:else if win.id === "privateers-blog"}
                        <div class="app-content">
                            {#if loadedAsyncApps["privateers-blog"]}
                                {@const BlogComp = loadedAsyncApps["privateers-blog"]}
                                <BlogComp />
                            {:else}
                                <div class="app-chunk-loading">⌛ Loading Privateer Blog...</div>
                            {/if}
                        </div>
                    {:else if win.id === "roadmap"}
                        <div class="app-content">
                            {#if loadedAsyncApps["roadmap"]}
                                {@const RoadmapComp = loadedAsyncApps["roadmap"]}
                                <RoadmapComp />
                            {:else}
                                <div class="app-chunk-loading">⌛ Loading UwU Roadmap...</div>
                            {/if}
                        </div>
                    {:else if win.id === "uwu-world"}
                        <div class="app-content">
                            {#if loadedAsyncApps["uwu-world"]}
                                {@const WorldComp = loadedAsyncApps["uwu-world"]}
                                <WorldComp
                                    isMinimized={win.isMinimized}
                                    isFocused={win.zIndex === $highestZIndex}
                                />
                            {:else}
                                <div class="app-chunk-loading">⌛ Entering UwU World (MMO)...</div>
                            {/if}
                        </div>
                    {/if}
                </Window>
            {/if}
        {/each}
    </div>

    <Taskbar />
    <ChatboxApp />
</div>

<style>
    .desktop {
        width: 100%;
        height: 100%;
        height: 100dvh;
        background-color: #008080;
        position: relative;
        overflow: hidden;
        box-sizing: border-box;
    }

    .workspace {
        position: absolute;
        top: 0;
        left: 0;
        bottom: 35px;
        right: 0;
        overflow: hidden;
    }

    .shortcuts {
        height: 100%;
        box-sizing: border-box;
        padding: 20px;
        display: flex;
        flex-direction: column;
        flex-wrap: wrap;
        align-content: flex-start;
        gap: 20px 30px;
    }

    .shortcut {
        width: 80px;
        background: transparent;
        border: none;
        color: white;
        display: flex;
        flex-direction: column;
        align-items: center;
        cursor: pointer;
        font-family: inherit;
    }

    .icon-placeholder {
        font-size: 2rem;
        margin-bottom: 5px;
    }

    .shortcut span {
        background-color: #000080;
        padding: 2px 4px;
        border: 1px dotted transparent;
        font-size: 11px;
        text-align: center;
    }

    .shortcut:focus span,
    .shortcut:hover span {
        border: 1px dotted yellow;
    }

    .x-login-icon {
        background: #000000;
        color: #ffffff;
        width: 36px;
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px solid #ffffff;
        box-shadow: 2px 2px 0px rgba(0, 0, 0, 0.4);
        font-weight: 900;
        font-size: 1.3rem;
        margin-bottom: 5px;
        box-sizing: border-box;
    }

    .x-badge-title {
        background-color: #000080 !important;
        font-weight: bold;
        color: #ffff00 !important;
    }

    .avatar-icon-box {
        width: 36px;
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(255, 255, 255, 0.2);
        border: 1px dotted #ffffff;
        margin-bottom: 5px;
        box-sizing: border-box;
    }

    .desktop-persona-img {
        width: 32px;
        height: 32px;
        object-fit: contain;
        image-rendering: pixelated;
        filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.5));
    }

    .app-content {
        height: 100%;
        width: 100%;
        color: black;
        display: flex;
        flex-direction: column;
        min-height: 0;
    }

    .app-iframe {
        width: 100%;
        height: 100%;
        border: none;
        background: #c0c0c0;
        display: block;
    }

    .app-chunk-loading {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #c0c0c0;
        color: #000080;
        font-weight: bold;
        font-size: 13px;
    }
</style>
