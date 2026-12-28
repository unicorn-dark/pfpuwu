<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import {
        closeWindow,
        focusWindow,
        minimizeWindow,
        highestZIndex,
        isDraggingAnyWindow,
        updateWindowGeometry,
        clampWindowGeometry,
        layoutResetTick
    } from "$lib/stores/os";

    let {
        id,
        title,
        icon = "",
        zIndex,
        isMinimized,
        initialWidth = 400,
        initialHeight = 300,
        initialLeft = undefined,
        initialTop = undefined,
        minWidth = 250,
        minHeight = 150,
        initialMaximized = false,
        children
    } = $props();

    const isBrowser = typeof window !== "undefined";
    const vw = isBrowser ? window.innerWidth : 1024;
    const vh = isBrowser ? window.innerHeight : 768;

    const restoredWidth = Math.min(initialWidth, Math.max(minWidth, vw - 24));
    const restoredHeight = Math.min(initialHeight, Math.max(minHeight, vh - 48));
    const stagger = ((zIndex % 5) - 2) * 16;
    const fallbackLeft = Math.max(0, Math.floor(vw / 2 - restoredWidth / 2 + stagger));
    const fallbackTop = Math.max(0, Math.floor((vh - 35) / 2 - restoredHeight / 2 + stagger));
    const clampedInit = clampWindowGeometry(
        {
            left: initialLeft ?? fallbackLeft,
            top: initialTop ?? fallbackTop,
            width: restoredWidth,
            height: restoredHeight,
            isMaximized: Boolean(initialMaximized)
        },
        { minWidth, minHeight, defaultWidth: initialWidth, defaultHeight: initialHeight },
        vw,
        vh
    );
    const startMaximized = Boolean(initialMaximized && isBrowser && vw > 768);

    let width = $state(startMaximized ? vw : clampedInit.width);
    let height = $state(startMaximized ? vh - 35 : clampedInit.height);
    let left = $state(startMaximized ? 0 : clampedInit.left);
    let top = $state(startMaximized ? 0 : clampedInit.top);

    // --- MAXIMIZE LOGIC ---
    let isMaximized = $state(startMaximized);
    let preMaxState = {
        top: clampedInit.top,
        left: clampedInit.left,
        width: clampedInit.width,
        height: clampedInit.height
    };

    function commitGeometry() {
        if (typeof window === "undefined" || window.innerWidth <= 768) return;
        updateWindowGeometry(id, {
            left: preMaxState.left,
            top: preMaxState.top,
            width: preMaxState.width,
            height: preMaxState.height,
            isMaximized
        });
    }

    function toggleMaximize() {
        if (!isMaximized) {
            preMaxState = { top, left, width, height };
            top = 0;
            left = 0;
            width = window.innerWidth;
            height = window.innerHeight - 35;
            isMaximized = true;
        } else {
            const clamped = clampWindowGeometry(
                { ...preMaxState, isMaximized: false },
                { minWidth, minHeight, defaultWidth: initialWidth, defaultHeight: initialHeight },
                window.innerWidth,
                window.innerHeight
            );
            preMaxState = {
                top: clamped.top,
                left: clamped.left,
                width: clamped.width,
                height: clamped.height
            };
            top = clamped.top;
            left = clamped.left;
            width = clamped.width;
            height = clamped.height;
            isMaximized = false;
        }
        commitGeometry();
    }

    // --- DRAG LOGIC (rAF-coalesced) ---
    let isDragging = false;
    let dragStartX: number,
        dragStartY: number,
        dragOriginLeft: number,
        dragOriginTop: number;
    let dragRafId: number | null = null;
    let pendingDragX = 0;
    let pendingDragY = 0;
    let dragOffsetX = $state(0);
    let dragOffsetY = $state(0);
    let isActivelyDragging = $state(false);

    function onDragStart(e: MouseEvent) {
        if (e.button !== 0 || isMaximized || window.innerWidth <= 768) return;

        isDragging = true;
        isActivelyDragging = true;
        dragOffsetX = 0;
        dragOffsetY = 0;
        isDraggingAnyWindow.set(true);
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        pendingDragX = e.clientX;
        pendingDragY = e.clientY;
        dragOriginLeft = left;
        dragOriginTop = top;

        focusWindow(id);

        window.addEventListener("mousemove", onDrag);
        window.addEventListener("mouseup", onDragEnd);
    }

    function onDrag(e: MouseEvent) {
        if (!isDragging) return;
        pendingDragX = e.clientX;
        pendingDragY = e.clientY;
        if (dragRafId !== null) return;
        dragRafId = requestAnimationFrame(() => {
            dragRafId = null;
            if (!isDragging) return;
            const nextLeft = dragOriginLeft + (pendingDragX - dragStartX);
            const nextTop = Math.max(0, dragOriginTop + (pendingDragY - dragStartY));
            dragOffsetX = nextLeft - dragOriginLeft;
            dragOffsetY = nextTop - dragOriginTop;
        });
    }

    function onDragEnd() {
        if (dragRafId !== null) {
            cancelAnimationFrame(dragRafId);
            dragRafId = null;
        }
        const wasDragging = isDragging;
        if (wasDragging) {
            left = dragOriginLeft + (pendingDragX - dragStartX);
            top = Math.max(0, dragOriginTop + (pendingDragY - dragStartY));
        }
        dragOffsetX = 0;
        dragOffsetY = 0;
        isActivelyDragging = false;
        isDragging = false;
        isDraggingAnyWindow.set(false);
        window.removeEventListener("mousemove", onDrag);
        window.removeEventListener("mouseup", onDragEnd);
        if (wasDragging && !isMaximized) {
            preMaxState = { top, left, width, height };
            commitGeometry();
        }
    }

    // --- OMNI-RESIZE LOGIC (rAF-coalesced) ---
    let isResizing = false;
    let activeHandle = "";
    let resizeStartW: number, resizeStartH: number;
    let resizeStartLeft: number, resizeStartTop: number;
    let resizeRafId: number | null = null;
    let pendingResizeX = 0;
    let pendingResizeY = 0;

    function onResizeStart(e: MouseEvent, handle: string) {
        e.stopPropagation();
        if (e.button !== 0 || isMaximized || window.innerWidth <= 768) return;

        isResizing = true;
        isDraggingAnyWindow.set(true);
        activeHandle = handle;
        dragStartX = e.clientX;
        dragStartY = e.clientY;

        resizeStartW = width;
        resizeStartH = height;
        resizeStartLeft = left;
        resizeStartTop = top;

        focusWindow(id);

        window.addEventListener("mousemove", onResize);
        window.addEventListener("mouseup", onResizeEnd);
    }

    function applyPendingResize() {
        const deltaX = pendingResizeX - dragStartX;
        const deltaY = pendingResizeY - dragStartY;

        if (activeHandle.includes("e")) {
            width = Math.max(minWidth, resizeStartW + deltaX);
        }
        if (activeHandle.includes("s")) {
            height = Math.max(minHeight, resizeStartH + deltaY);
        }
        if (activeHandle.includes("w")) {
            const newWidth = Math.max(minWidth, resizeStartW - deltaX);
            if (newWidth > minWidth) {
                left = resizeStartLeft + deltaX;
                width = newWidth;
            } else {
                left = resizeStartLeft + (resizeStartW - minWidth);
                width = minWidth;
            }
        }
        if (activeHandle.includes("n")) {
            const newHeight = Math.max(minHeight, resizeStartH - deltaY);
            if (newHeight > minHeight) {
                top = resizeStartTop + deltaY;
                height = newHeight;
            } else {
                top = resizeStartTop + (resizeStartH - minHeight);
                height = minHeight;
            }
        }
    }

    function onResize(e: MouseEvent) {
        if (!isResizing) return;
        pendingResizeX = e.clientX;
        pendingResizeY = e.clientY;
        if (resizeRafId !== null) return;
        resizeRafId = requestAnimationFrame(() => {
            resizeRafId = null;
            if (!isResizing) return;
            applyPendingResize();
        });
    }

    function onResizeEnd() {
        if (resizeRafId !== null) {
            cancelAnimationFrame(resizeRafId);
            resizeRafId = null;
            if (isResizing) applyPendingResize();
        }
        const wasResizing = isResizing;
        isResizing = false;
        isDraggingAnyWindow.set(false);
        activeHandle = "";
        window.removeEventListener("mousemove", onResize);
        window.removeEventListener("mouseup", onResizeEnd);
        if (wasResizing && !isMaximized) {
            preMaxState = { top, left, width, height };
            commitGeometry();
        }
    }

    let lastSeenResetTick = $layoutResetTick;
    $effect(() => {
        const tickVal = $layoutResetTick;
        if (tickVal === lastSeenResetTick || typeof window === "undefined") return;
        lastSeenResetTick = tickVal;
        const curVw = window.innerWidth;
        const curVh = window.innerHeight;
        const nextClamped = clampWindowGeometry(
            {
                left: initialLeft ?? left,
                top: initialTop ?? top,
                width: initialWidth,
                height: initialHeight,
                isMaximized: Boolean(initialMaximized)
            },
            { minWidth, minHeight, defaultWidth: initialWidth, defaultHeight: initialHeight },
            curVw,
            curVh
        );
        preMaxState = {
            top: nextClamped.top,
            left: nextClamped.left,
            width: nextClamped.width,
            height: nextClamped.height
        };
        if (initialMaximized && curVw > 768) {
            isMaximized = true;
            top = 0;
            left = 0;
            width = curVw;
            height = curVh - 35;
        } else {
            isMaximized = false;
            top = nextClamped.top;
            left = nextClamped.left;
            width = nextClamped.width;
            height = nextClamped.height;
        }
    });

    function handleViewportResize() {
        if (isDragging || isResizing || typeof window === "undefined" || window.innerWidth <= 768) return;
        if (isMaximized) {
            width = window.innerWidth;
            height = window.innerHeight - 35;
            return;
        }
        const clamped = clampWindowGeometry(
            { left, top, width, height, isMaximized: false },
            { minWidth, minHeight, defaultWidth: initialWidth, defaultHeight: initialHeight },
            window.innerWidth,
            window.innerHeight
        );
        left = clamped.left;
        top = clamped.top;
        width = clamped.width;
        height = clamped.height;
        preMaxState = { top: clamped.top, left: clamped.left, width: clamped.width, height: clamped.height };
    }

    onMount(() => {
        window.addEventListener("resize", handleViewportResize);
    });

    onDestroy(() => {
        if (typeof window !== "undefined") {
            window.removeEventListener("resize", handleViewportResize);
        }
        if (isDragging) onDragEnd();
        if (isResizing) onResizeEnd();
    });

    const isFocused = $derived(zIndex === $highestZIndex);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="win98-window"
    class:maximized={isMaximized}
    style="
        display: {isMinimized ? 'none' : 'flex'};
        z-index: {zIndex};
        top: {top}px;
        left: {left}px;
        width: {width}px;
        height: {height}px;
        {isActivelyDragging ? `transform: translate3d(${dragOffsetX}px, ${dragOffsetY}px, 0); will-change: transform;` : ''}
    "
    onmousedown={() => focusWindow(id)}
>
    {#if !isMaximized}
        <div class="resize-handle n" onmousedown={(e) => onResizeStart(e, "n")}></div>
        <div class="resize-handle s" onmousedown={(e) => onResizeStart(e, "s")}></div>
        <div class="resize-handle e" onmousedown={(e) => onResizeStart(e, "e")}></div>
        <div class="resize-handle w" onmousedown={(e) => onResizeStart(e, "w")}></div>
        <div class="resize-handle ne" onmousedown={(e) => onResizeStart(e, "ne")}></div>
        <div class="resize-handle nw" onmousedown={(e) => onResizeStart(e, "nw")}></div>
        <div class="resize-handle se" onmousedown={(e) => onResizeStart(e, "se")}></div>
        <div class="resize-handle sw" onmousedown={(e) => onResizeStart(e, "sw")}></div>
    {/if}

    <div
        class="title-bar"
        class:inactive={!isFocused}
        onmousedown={onDragStart}
        ondblclick={toggleMaximize}
    >
        <div class="title-bar-text">{title}</div>
        <div class="title-bar-controls">
            <button
                aria-label="Minimize"
                onmousedown={(e) => e.stopPropagation()}
                onclick={(e) => {
                    e.stopPropagation();
                    minimizeWindow(id);
                }}>_</button
            >

            <button
                aria-label="Maximize"
                onmousedown={(e) => e.stopPropagation()}
                onclick={(e) => {
                    e.stopPropagation();
                    toggleMaximize();
                }}
            >
                {isMaximized ? "❐" : "☐"}
            </button>

            <button
                aria-label="Close"
                onmousedown={(e) => e.stopPropagation()}
                onclick={() => closeWindow(id)}>X</button
            >
        </div>
    </div>

    <div class="window-body" class:iframe-shield={$isDraggingAnyWindow}>
        {@render children?.()}
    </div>
</div>

<style>
    .win98-window {
        position: absolute;
        background: #c0c0c0;
        border: 2px solid;
        border-color: #ffffff #000000 #000000 #ffffff;
        display: flex;
        flex-direction: column;
        box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.5);
    }

    .maximized {
        top: 0 !important;
        left: 0 !important;
        width: 100vw !important;
        height: calc(100dvh - 35px) !important;
        border: 0;
    }

    .maximized .window-body {
        padding: 0;
    }

    /* === RESIZE HANDLES === */
    .resize-handle {
        position: absolute;
        z-index: 100;
        background: transparent;
    }
    .resize-handle.n { top: -4px; left: 4px; right: 4px; height: 8px; cursor: n-resize; }
    .resize-handle.s { bottom: -4px; left: 4px; right: 4px; height: 8px; cursor: s-resize; }
    .resize-handle.e { top: 4px; bottom: 4px; right: -4px; width: 8px; cursor: e-resize; }
    .resize-handle.w { top: 4px; bottom: 4px; left: -4px; width: 8px; cursor: w-resize; }
    .resize-handle.ne { top: -4px; right: -4px; width: 12px; height: 12px; cursor: ne-resize; }
    .resize-handle.nw { top: -4px; left: -4px; width: 12px; height: 12px; cursor: nw-resize; }
    .resize-handle.se { bottom: -4px; right: -4px; width: 12px; height: 12px; cursor: se-resize; }
    .resize-handle.sw { bottom: -4px; left: -4px; width: 12px; height: 12px; cursor: sw-resize; }

    .title-bar {
        background: #000080;
        color: white;
        padding: 3px 2px 3px 4px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-weight: bold;
        cursor: default;
        flex-shrink: 0;
    }

    .title-bar.inactive {
        background: #808080;
        color: #d4d0c8;
    }

    .title-bar-text {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    .title-bar-controls {
        display: flex;
        gap: 2px;
        flex-shrink: 0;
    }

    .title-bar-controls button {
        background: #c0c0c0;
        border: 1px solid;
        border-color: #ffffff #000000 #000000 #ffffff;
        font-weight: bold;
        cursor: pointer;
        padding: 0 4px;
        font-size: 0.8rem;
        color: #000000;
    }

    .title-bar-controls button:active {
        border-color: #000000 #ffffff #ffffff #000000;
        padding: 1px 3px 0 5px;
    }

    .window-body {
        padding: 4px;
        flex-grow: 1;
        min-height: 0;
        overflow: auto;
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
    }

    .window-body.iframe-shield :global(iframe) {
        pointer-events: none !important;
    }

    /* =========================================
       MOBILE OVERRIDES
       ========================================= */
    @media (max-width: 768px) {
        .win98-window {
            top: 0 !important;
            left: 0 !important;
            width: 100vw !important;
            height: calc(100dvh - 35px) !important;
            border: none;
            box-shadow: none;
        }

        .resize-handle {
            display: none !important;
        }

        .title-bar {
            cursor: default;
            padding: 6px 4px 6px 6px !important;
        }

        button[aria-label="Maximize"] {
            display: none !important;
        }

        button[aria-label="Minimize"] {
            padding: 4px 10px !important;
            font-size: 1rem !important;
        }

        button[aria-label="Close"] {
            padding: 4px 14px !important;
            font-size: 1rem !important;
        }

        .maximized {
            width: 100vw !important;
        }
    }
</style>
