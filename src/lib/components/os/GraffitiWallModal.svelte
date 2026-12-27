<!-- src/lib/components/os/GraffitiWallModal.svelte -->
<script lang="ts">
    import { onMount } from "svelte";

    let {
        palette,
        selectedColor = $bindable("#00ffff"),
        brushSize = $bindable(1),
        onClose,
        onCanvasReady,
        onClear,
        onPointerDown,
        onPointerMove,
        onPointerUp
    }: {
        palette: readonly string[];
        selectedColor?: string;
        brushSize?: number;
        onClose: () => void;
        onCanvasReady: (canvas: HTMLCanvasElement | null) => void;
        onClear: () => void;
        onPointerDown: (e: MouseEvent | TouchEvent) => void;
        onPointerMove: (e: MouseEvent | TouchEvent) => void;
        onPointerUp: () => void;
    } = $props();

    let canvasEl: HTMLCanvasElement | null = $state(null);

    onMount(() => {
        onCanvasReady(canvasEl);
        return () => onCanvasReady(null);
    });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-overlay" onclick={onClose}>
    <div class="win98-window graffiti-window" onclick={(e) => e.stopPropagation()}>
        <div class="win98-title-bar">
            <span class="win98-title">🎨 Graffiti Wall</span>
            <button class="win98-close" onclick={onClose}>X</button>
        </div>
        <div class="win98-body">
            <div class="graffiti-toolbar">
                <div class="palette-bar">
                    {#each palette as color}
                        <button
                            class="color-swatch"
                            class:selected={selectedColor === color}
                            style="background-color: {color}"
                            onclick={() => (selectedColor = color)}
                            aria-label="Select color {color}"
                        ></button>
                    {/each}
                </div>

                <div class="brush-size-row">
                    <button
                        class="win98-btn tool-btn"
                        class:active-tool={brushSize === 1}
                        onclick={() => (brushSize = 1)}
                    >1px</button>
                    <button
                        class="win98-btn tool-btn"
                        class:active-tool={brushSize === 2}
                        onclick={() => (brushSize = 2)}
                    >2px</button>
                    <button class="win98-btn tool-btn" onclick={onClear}>Clear</button>
                </div>
            </div>

            <div class="canvas-paint-wrapper">
                <canvas
                    bind:this={canvasEl}
                    width="384"
                    height="256"
                    class="graffiti-interactive-canvas"
                    onmousedown={onPointerDown}
                    onmousemove={onPointerMove}
                    onmouseup={onPointerUp}
                    ontouchstart={onPointerDown}
                    ontouchmove={onPointerMove}
                    ontouchend={onPointerUp}
                ></canvas>
            </div>
        </div>
    </div>
</div>

<style>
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
</style>
