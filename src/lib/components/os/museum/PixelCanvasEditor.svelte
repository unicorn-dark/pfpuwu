<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		PIXEL_GRID_SIZE,
		PIXEL_STAMPS,
		STUDIO_PALETTE_16,
		applyPixelStamp,
		clonePixelGrid,
		createEmptyPixelGrid,
		floodFillPixels,
		paintPixelCell,
		renderPixelGridToCanvas,
		tracePixelLine,
		type PixelStampId,
		type PixelTool
	} from '$lib/game/activities/studioTools';

	interface Props {
		onChange?: () => void;
	}

	let { onChange }: Props = $props();

	const DISPLAY_SIZE = 320;
	const CELL_PX = DISPLAY_SIZE / PIXEL_GRID_SIZE;

	let canvasEl = $state<HTMLCanvasElement | null>(null);
	let grid = createEmptyPixelGrid();
	let history: Array<Array<string | null>> = [];
	let redoStack: Array<Array<string | null>> = [];

	let tool = $state<PixelTool>('pencil');
	let color = $state<string>('#ec4899');
	let brushSize = $state<1 | 2>(1);
	let mirrorX = $state(false);
	let showGrid = $state(true);
	let selectedStamp = $state<PixelStampId>('crown');
	let canUndo = $state(false);
	let canRedo = $state(false);

	let isPointerDown = false;
	let lineStart: { x: number; y: number } | null = null;
	let hoverCell: { x: number; y: number } | null = null;
	let cachedCanvasRect: DOMRect | null = null;
	let lastPaintKey = '';
	let redrawRafId: number | null = null;

	function scheduleRedraw() {
		if (typeof requestAnimationFrame === 'undefined') {
			redraw();
			return;
		}
		if (redrawRafId !== null) return;
		redrawRafId = requestAnimationFrame(() => {
			redrawRafId = null;
			redraw();
		});
	}

	onDestroy(() => {
		if (redrawRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
			cancelAnimationFrame(redrawRafId);
			redrawRafId = null;
		}
	});

	function syncHistoryFlags() {
		canUndo = history.length > 0;
		canRedo = redoStack.length > 0;
	}

	function pushHistory() {
		history.push(clonePixelGrid(grid));
		if (history.length > 25) history.shift();
		redoStack = [];
		syncHistoryFlags();
	}

	function redraw() {
		const ctx = canvasEl?.getContext('2d');
		if (!ctx) return;
		renderPixelGridToCanvas(ctx, grid, DISPLAY_SIZE, DISPLAY_SIZE, PIXEL_GRID_SIZE, '#111827');

		if (tool === 'line' && isPointerDown && lineStart && hoverCell) {
			ctx.fillStyle = color;
			for (const pt of tracePixelLine(lineStart.x, lineStart.y, hoverCell.x, hoverCell.y)) {
				ctx.fillRect(pt.x * CELL_PX, pt.y * CELL_PX, CELL_PX * brushSize, CELL_PX * brushSize);
			}
		}

		if (showGrid) {
			ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
			ctx.lineWidth = 1;
			ctx.beginPath();
			for (let i = 1; i < PIXEL_GRID_SIZE; i++) {
				const p = Math.round(i * CELL_PX) + 0.5;
				ctx.moveTo(p, 0);
				ctx.lineTo(p, DISPLAY_SIZE);
				ctx.moveTo(0, p);
				ctx.lineTo(DISPLAY_SIZE, p);
			}
			ctx.stroke();
		}

		if (mirrorX) {
			ctx.save();
			ctx.strokeStyle = 'rgba(0, 229, 255, 0.65)';
			ctx.setLineDash([4, 4]);
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(DISPLAY_SIZE / 2, 0);
			ctx.lineTo(DISPLAY_SIZE / 2, DISPLAY_SIZE);
			ctx.stroke();
			ctx.restore();
		}

		if (hoverCell) {
			ctx.strokeStyle = '#fde047';
			ctx.lineWidth = 1.5;
			ctx.strokeRect(
				hoverCell.x * CELL_PX,
				hoverCell.y * CELL_PX,
				CELL_PX * (tool === 'stamp' ? 1 : brushSize),
				CELL_PX * (tool === 'stamp' ? 1 : brushSize)
			);
		}
	}

	function cellFromEvent(e: PointerEvent): { x: number; y: number } | null {
		if (!canvasEl) return null;
		const rect = cachedCanvasRect ?? canvasEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		const x = Math.floor(((e.clientX - rect.left) / rect.width) * PIXEL_GRID_SIZE);
		const y = Math.floor(((e.clientY - rect.top) / rect.height) * PIXEL_GRID_SIZE);
		if (x < 0 || x >= PIXEL_GRID_SIZE || y < 0 || y >= PIXEL_GRID_SIZE) return null;
		return { x, y };
	}

	function handlePointerDown(e: PointerEvent) {
		cachedCanvasRect = canvasEl?.getBoundingClientRect() ?? null;
		lastPaintKey = '';
		const cell = cellFromEvent(e);
		if (!cell) return;
		hoverCell = cell;
		isPointerDown = true;

		if (tool === 'eyedropper') {
			const picked = grid[cell.y * PIXEL_GRID_SIZE + cell.x];
			if (picked) color = picked;
			tool = 'pencil';
			isPointerDown = false;
			scheduleRedraw();
			return;
		}
		if (tool === 'fill') {
			pushHistory();
			grid = floodFillPixels(grid, cell.x, cell.y, color);
			isPointerDown = false;
			onChange?.();
			scheduleRedraw();
			return;
		}
		if (tool === 'stamp') {
			pushHistory();
			grid = applyPixelStamp(grid, selectedStamp, cell.x, cell.y, mirrorX);
			isPointerDown = false;
			onChange?.();
			scheduleRedraw();
			return;
		}
		if (tool === 'line') {
			lineStart = cell;
			scheduleRedraw();
			return;
		}
		pushHistory();
		const targetColor = tool === 'eraser' ? null : color;
		lastPaintKey = `${cell.x},${cell.y}:${targetColor ?? ''}:${brushSize}:${mirrorX ? 1 : 0}`;
		grid = paintPixelCell(grid, cell.x, cell.y, targetColor, brushSize, mirrorX);
		onChange?.();
		scheduleRedraw();
	}

	function handlePointerMove(e: PointerEvent) {
		const cell = cellFromEvent(e);
		const hoverChanged =
			(cell === null) !== (hoverCell === null) ||
			(cell !== null && hoverCell !== null && (cell.x !== hoverCell.x || cell.y !== hoverCell.y));
		hoverCell = cell;

		let painted = false;
		if (cell && isPointerDown && (tool === 'pencil' || tool === 'eraser')) {
			const targetColor = tool === 'eraser' ? null : color;
			const key = `${cell.x},${cell.y}:${targetColor ?? ''}:${brushSize}:${mirrorX ? 1 : 0}`;
			if (key !== lastPaintKey) {
				lastPaintKey = key;
				grid = paintPixelCell(grid, cell.x, cell.y, targetColor, brushSize, mirrorX);
				onChange?.();
				painted = true;
			}
		}
		// R7: Skip full 1,024-cell + 62-line redraw when cursor remains in the same cell
		if (hoverChanged || painted) {
			scheduleRedraw();
		}
	}

	function handlePointerUp() {
		if (tool === 'line' && isPointerDown && lineStart && hoverCell) {
			pushHistory();
			for (const pt of tracePixelLine(lineStart.x, lineStart.y, hoverCell.x, hoverCell.y)) {
				grid = paintPixelCell(grid, pt.x, pt.y, color, brushSize, mirrorX);
			}
			onChange?.();
		}
		isPointerDown = false;
		lineStart = null;
		cachedCanvasRect = null;
		lastPaintKey = '';
		scheduleRedraw();
	}

	function undo() {
		const prev = history.pop();
		if (!prev) return;
		redoStack.push(clonePixelGrid(grid));
		grid = prev;
		syncHistoryFlags();
		redraw();
	}

	function redo() {
		const next = redoStack.pop();
		if (!next) return;
		history.push(clonePixelGrid(grid));
		grid = next;
		syncHistoryFlags();
		redraw();
	}

	function clearCanvas() {
		pushHistory();
		grid = createEmptyPixelGrid();
		onChange?.();
		redraw();
	}

	export function exportCanvas(): HTMLCanvasElement | null {
		if (typeof document === 'undefined') return null;
		const out = document.createElement('canvas');
		out.width = 256;
		out.height = 256;
		const ctx = out.getContext('2d');
		if (!ctx) return null;
		renderPixelGridToCanvas(ctx, grid, 256, 256, PIXEL_GRID_SIZE, '#111827');
		return out;
	}

	onMount(() => {
		// Seed a tiny friendly sparkle corner so canvas feels inviting immediately
		grid = applyPixelStamp(grid, 'star', 16, 15, false);
		redraw();
	});
</script>

<div class="px-editor">
	<div class="px-toolbar">
		{#each [
			{ id: 'pencil' as const, ico: '✏️', lbl: 'Draw' },
			{ id: 'eraser' as const, ico: '🧼', lbl: 'Erase' },
			{ id: 'fill' as const, ico: '🪣', lbl: 'Fill' },
			{ id: 'line' as const, ico: '📏', lbl: 'Line' },
			{ id: 'eyedropper' as const, ico: '💧', lbl: 'Pick' }
		] as t (t.id)}
			<button
				type="button"
				class="tool-btn {tool === t.id ? 'active' : ''}"
				onclick={() => (tool = t.id)}
				title={t.lbl}
			>
				{t.ico} {t.lbl}
			</button>
		{/each}
		<button type="button" class="tool-btn {brushSize === 2 ? 'active' : ''}" onclick={() => (brushSize = brushSize === 1 ? 2 : 1)}>
			{brushSize}×
		</button>
		<button type="button" class="tool-btn {mirrorX ? 'active' : ''}" onclick={() => { mirrorX = !mirrorX; redraw(); }} title="Mirror horizontally">
			🪞
		</button>
		<button type="button" class="tool-btn {showGrid ? 'active' : ''}" onclick={() => { showGrid = !showGrid; redraw(); }} title="Toggle pixel grid">
			#
		</button>
		<button type="button" class="tool-btn" disabled={!canUndo} onclick={undo} title="Undo">↩️</button>
		<button type="button" class="tool-btn" disabled={!canRedo} onclick={redo} title="Redo">↪️</button>
		<button type="button" class="tool-btn danger" onclick={clearCanvas} title="Clear canvas">🗑️</button>
	</div>

	<div class="px-workspace">
		<canvas
			bind:this={canvasEl}
			width={DISPLAY_SIZE}
			height={DISPLAY_SIZE}
			class="px-canvas"
			onpointerdown={handlePointerDown}
			onpointermove={handlePointerMove}
			onpointerup={handlePointerUp}
			onpointerleave={() => { hoverCell = null; handlePointerUp(); }}
		></canvas>

		<div class="px-side">
			<div class="sec-lbl">🎨 PALETTE</div>
			<div class="swatches">
				{#each STUDIO_PALETTE_16 as sw}
					<button
						type="button"
						class="swatch {color === sw && tool !== 'eraser' ? 'active' : ''}"
						style="background:{sw};"
						aria-label="Color {sw}"
						onclick={() => { color = sw; if (tool === 'eraser') tool = 'pencil'; }}
					></button>
				{/each}
				<input type="color" class="color-picker" bind:value={color} title="Custom color" />
			</div>

			<div class="sec-lbl">✨ TRAIT STAMPS (click canvas to drop)</div>
			<div class="stamps-grid">
				{#each PIXEL_STAMPS as st (st.id)}
					<button
						type="button"
						class="stamp-btn {tool === 'stamp' && selectedStamp === st.id ? 'active' : ''}"
						onclick={() => { selectedStamp = st.id; tool = 'stamp'; }}
					>
						<span>{st.icon}</span>
						<small>{st.label}</small>
					</button>
				{/each}
			</div>
		</div>
	</div>
</div>

<style>
	.px-editor { display: flex; flex-direction: column; gap: 6px; }
	.px-toolbar { display: flex; flex-wrap: wrap; gap: 3px; }
	.tool-btn {
		padding: 3px 6px; font-family: inherit; font-size: 10px; font-weight: 800;
		background: #d4d0c8; color: #000;
		border-top: 2px solid #fff; border-left: 2px solid #fff;
		border-right: 2px solid #404040; border-bottom: 2px solid #404040;
		cursor: pointer;
	}
	.tool-btn.active { background: #1e1b4b; color: #fde047; }
	.tool-btn.danger { color: #991b1b; }
	.tool-btn:disabled { opacity: 0.4; cursor: not-allowed; }
	.px-workspace { display: flex; gap: 10px; align-items: flex-start; flex-wrap: wrap; }
	.px-canvas {
		width: min(300px, 100%); aspect-ratio: 1 / 1; background: #111827;
		border: 2px inset #808080; cursor: crosshair; touch-action: none; image-rendering: pixelated;
	}
	.px-side { flex: 1 1 200px; display: flex; flex-direction: column; gap: 7px; }
	.sec-lbl { font-size: 10px; font-weight: 900; color: #1e1b4b; }
	.swatches { display: grid; grid-template-columns: repeat(9, 1fr); gap: 3px; }
	.swatch { width: 100%; aspect-ratio: 1; border: 1px solid #000; cursor: pointer; padding: 0; }
	.swatch.active { outline: 2px solid #f59e0b; outline-offset: 1px; z-index: 2; }
	.color-picker { width: 100%; height: 22px; padding: 0; border: 1px solid #000; cursor: pointer; }
	.stamps-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
	.stamp-btn {
		display: flex; flex-direction: column; align-items: center; padding: 4px 2px;
		background: #e5e7eb; border: 1px solid #475569; cursor: pointer; font-family: inherit;
	}
	.stamp-btn.active { background: #1e1b4b; color: #fde047; border-color: #fde047; }
	.stamp-btn span { font-size: 14px; line-height: 1.1; }
	.stamp-btn small { font-size: 9px; font-weight: 800; }
</style>
