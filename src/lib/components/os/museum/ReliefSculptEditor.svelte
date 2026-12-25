<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { renderVoxelSculptureToCanvas, type BrickMaterial, type VoxelBrick } from '$lib/game/activities/museumArt';
	import {
		RELIEF_SIZE,
		RELIEF_SLICES,
		RELIEF_TEMPLATES,
		STUDIO_PALETTE_16,
		cloneReliefSlices,
		compileReliefToVoxels,
		copyReliefSlice,
		countSliceBricks,
		createEmptyReliefSlices,
		decompileVoxelsToRelief,
		extrudeReliefSlice,
		setReliefCell,
		type ReliefSlices
	} from '$lib/game/activities/studioTools';

	interface Props {
		initialVoxels?: VoxelBrick[];
		onChange?: () => void;
	}

	let { initialVoxels, onChange }: Props = $props();

	const SLICE_LABELS = ['1 Back', '2', '3 Mid', '4', '5 Front'];
	const MATERIALS: Array<{ id: BrickMaterial; ico: string; lbl: string }> = [
		{ id: 'lego', ico: '🧱', lbl: 'Lego' },
		{ id: 'smooth', ico: '✨', lbl: 'Smooth' },
		{ id: 'neon', ico: '⚡', lbl: 'Neon' },
		{ id: 'glass', ico: '💎', lbl: 'Glass' },
		{ id: 'gold', ico: '👑', lbl: 'Gold' }
	];

	const GRID_PX = 240;
	const CELL_PX = GRID_PX / RELIEF_SIZE;

	let slices = $state<ReliefSlices>(RELIEF_TEMPLATES[0].build());
	let activeSlice = $state(2);
	let color = $state('#facc15');
	let material = $state<BrickMaterial>('gold');
	let eraseMode = $state(false);
	let mirrorX = $state(true);
	let onionSkin = $state(true);
	let previewRot = $state<0 | 1 | 2 | 3>(0);
	let history: ReliefSlices[] = [];
	let canUndo = $state(false);

	let sliceCanvas = $state<HTMLCanvasElement | null>(null);
	let previewCanvas = $state<HTMLCanvasElement | null>(null);
	let isDrawing = false;
	let drawButtonRight = false;
	let cachedSliceRect: DOMRect | null = null;
	let lastAppliedCellKey = '';
	let redrawRafId: number | null = null;

	const compiledVoxels = $derived(compileReliefToVoxels(slices, material));

	function scheduleSliceAndPreview() {
		if (typeof requestAnimationFrame === 'undefined') {
			drawSliceAndPreview();
			return;
		}
		if (redrawRafId !== null) return;
		redrawRafId = requestAnimationFrame(() => {
			redrawRafId = null;
			drawSliceAndPreview();
		});
	}

	function pushHistory() {
		history.push(cloneReliefSlices(slices));
		if (history.length > 20) history.shift();
		canUndo = history.length > 0;
	}

	function drawSliceAndPreview() {
		const sctx = sliceCanvas?.getContext('2d');
		if (sctx) {
			sctx.fillStyle = '#0f172a';
			sctx.fillRect(0, 0, GRID_PX, GRID_PX);

			// Onion-skin previous slice for instant depth intuition
			if (onionSkin && activeSlice > 0) {
				const prev = slices[activeSlice - 1];
				sctx.save();
				sctx.globalAlpha = 0.22;
				for (let r = 0; r < RELIEF_SIZE; r++) {
					for (let c = 0; c < RELIEF_SIZE; c++) {
						const col = prev[r * RELIEF_SIZE + c];
						if (!col) continue;
						sctx.fillStyle = col;
						sctx.fillRect(c * CELL_PX, r * CELL_PX, CELL_PX, CELL_PX);
					}
				}
				sctx.restore();
			}

			// Active slice bricks
			const cur = slices[activeSlice];
			for (let r = 0; r < RELIEF_SIZE; r++) {
				for (let c = 0; c < RELIEF_SIZE; c++) {
					const col = cur[r * RELIEF_SIZE + c];
					if (!col) continue;
					sctx.fillStyle = col;
					sctx.fillRect(c * CELL_PX + 1, r * CELL_PX + 1, CELL_PX - 2, CELL_PX - 2);
				}
			}

			// Grid lines
			sctx.strokeStyle = 'rgba(255,255,255,0.12)';
			sctx.lineWidth = 1;
			sctx.beginPath();
			for (let i = 1; i < RELIEF_SIZE; i++) {
				const p = Math.round(i * CELL_PX) + 0.5;
				sctx.moveTo(p, 0); sctx.lineTo(p, GRID_PX);
				sctx.moveTo(0, p); sctx.lineTo(GRID_PX, p);
			}
			sctx.stroke();

			if (mirrorX) {
				sctx.save();
				sctx.strokeStyle = 'rgba(0,229,255,0.7)';
				sctx.setLineDash([4, 4]);
				sctx.beginPath();
				sctx.moveTo(GRID_PX / 2, 0); sctx.lineTo(GRID_PX / 2, GRID_PX);
				sctx.stroke();
				sctx.restore();
			}
		}

		const pctx = previewCanvas?.getContext('2d');
		if (pctx) {
			renderVoxelSculptureToCanvas(
				pctx,
				240,
				240,
				compiledVoxels,
				{ rotation: previewRot, zoom: 1.05, showBaseplate: true, bgColor: '#101426' },
				false
			);
		}
	}

	$effect(() => {
		slices; activeSlice; material; mirrorX; onionSkin; previewRot;
		scheduleSliceAndPreview();
	});

	function cellAt(e: PointerEvent): { col: number; row: number } | null {
		if (!sliceCanvas) return null;
		const rect = cachedSliceRect ?? sliceCanvas.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		const col = Math.floor(((e.clientX - rect.left) / rect.width) * RELIEF_SIZE);
		const row = Math.floor(((e.clientY - rect.top) / rect.height) * RELIEF_SIZE);
		if (col < 0 || col >= RELIEF_SIZE || row < 0 || row >= RELIEF_SIZE) return null;
		return { col, row };
	}

	function applyAt(e: PointerEvent, force = false) {
		const cell = cellAt(e);
		if (!cell) return;
		const remove = eraseMode || drawButtonRight || e.button === 2 || (e.buttons & 2) !== 0;
		const targetVal = remove ? null : color;
		// R7: Same-cell guard prevents redundant slice clones & 3D preview renders during pointer drag
		const cellKey = `${activeSlice}:${cell.col},${cell.row}:${targetVal ?? ''}:${mirrorX ? 1 : 0}`;
		if (!force && cellKey === lastAppliedCellKey) return;
		lastAppliedCellKey = cellKey;
		slices = setReliefCell(slices, activeSlice, cell.col, cell.row, targetVal, mirrorX);
		onChange?.();
	}

	function loadTemplate(id: string) {
		const tpl = RELIEF_TEMPLATES.find((t) => t.id === id);
		if (!tpl) return;
		pushHistory();
		slices = tpl.build();
		material = tpl.material;
		onChange?.();
	}

	function handleExtrude() {
		pushHistory();
		slices = extrudeReliefSlice(slices, activeSlice, 3);
		onChange?.();
	}

	function handleCopyPrev() {
		if (activeSlice <= 0) return;
		pushHistory();
		slices = copyReliefSlice(slices, activeSlice - 1, activeSlice);
		onChange?.();
	}

	function handleClearSlice() {
		pushHistory();
		const next = cloneReliefSlices(slices);
		next[activeSlice] = Array.from({ length: RELIEF_SIZE * RELIEF_SIZE }, () => null);
		slices = next;
		onChange?.();
	}

	function handleUndo() {
		const prev = history.pop();
		if (!prev) return;
		slices = prev;
		canUndo = history.length > 0;
	}

	export function exportSculpture(): { voxels: VoxelBrick[]; canvas: HTMLCanvasElement | null } {
		const voxels = compileReliefToVoxels(slices, material);
		if (typeof document === 'undefined') return { voxels, canvas: null };
		const out = document.createElement('canvas');
		out.width = 256;
		out.height = 256;
		const ctx = out.getContext('2d');
		if (ctx) {
			renderVoxelSculptureToCanvas(
				ctx,
				256,
				256,
				voxels,
				{ rotation: 0, zoom: 1.15, showBaseplate: false, transparentBg: true },
				false
			);
		}
		return { voxels, canvas: out };
	}

	onMount(() => {
		if (initialVoxels && initialVoxels.length > 0) {
			slices = decompileVoxelsToRelief(initialVoxels);
			material = initialVoxels[0].material || 'lego';
		} else {
			slices = createEmptyReliefSlices();
			slices = RELIEF_TEMPLATES[0].build();
			material = RELIEF_TEMPLATES[0].material;
		}
		drawSliceAndPreview();
	});

	onDestroy(() => {
		if (redrawRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
			cancelAnimationFrame(redrawRafId);
			redrawRafId = null;
		}
	});
</script>

<div class="rl-editor">
	<div class="rl-bar">
		{#each Array(RELIEF_SLICES) as _, idx (idx)}
			<button
				type="button"
				class="s-btn {activeSlice === idx ? 'active' : ''}"
				onclick={() => (activeSlice = idx)}
			>
				{SLICE_LABELS[idx]} <small>({countSliceBricks(slices[idx])})</small>
			</button>
		{/each}
		<button type="button" class="s-btn {onionSkin ? 'active-cyan' : ''}" onclick={() => (onionSkin = !onionSkin)} title="Show previous slice ghost">🧅 Onion</button>
		<button type="button" class="s-btn" onclick={handleCopyPrev} disabled={activeSlice === 0} title="Copy previous slice">📋 Copy</button>
		<button type="button" class="s-btn extrude" onclick={handleExtrude} title="Extrude active slice into 3-layer 3D statue">🧊 Extrude 3D</button>
		<button type="button" class="s-btn {mirrorX ? 'active-cyan' : ''}" onclick={() => (mirrorX = !mirrorX)}>🪞</button>
		<button type="button" class="s-btn {eraseMode ? 'active-red' : ''}" onclick={() => (eraseMode = !eraseMode)}>🧼</button>
		<button type="button" class="s-btn" disabled={!canUndo} onclick={handleUndo}>↩️</button>
		<button type="button" class="s-btn" onclick={handleClearSlice} title="Clear active slice">🗑️</button>
	</div>

	<div class="rl-meta-row">
		<div class="mat-group">
			{#each MATERIALS as m (m.id)}
				<button type="button" class="m-btn {material === m.id ? 'active' : ''}" onclick={() => (material = m.id)}>
					{m.ico} {m.lbl}
				</button>
			{/each}
		</div>
		<div class="tpl-group">
			{#each RELIEF_TEMPLATES as tpl (tpl.id)}
				<button type="button" class="tpl-btn" onclick={() => loadTemplate(tpl.id)}>
					{tpl.icon} {tpl.label}
				</button>
			{/each}
		</div>
	</div>

	<div class="rl-workspace">
		<div class="rl-col">
			<span class="col-lbl">Slice {SLICE_LABELS[activeSlice]} (Left-Click Draw · Right-Click Erase)</span>
			<canvas
				bind:this={sliceCanvas}
				width={GRID_PX}
				height={GRID_PX}
				class="rl-canvas"
				oncontextmenu={(e) => e.preventDefault()}
				onpointerdown={(e) => {
					pushHistory();
					isDrawing = true;
					drawButtonRight = e.button === 2;
					cachedSliceRect = sliceCanvas?.getBoundingClientRect() ?? null;
					lastAppliedCellKey = '';
					applyAt(e, true);
				}}
				onpointermove={(e) => { if (isDrawing) applyAt(e); }}
				onpointerup={() => { isDrawing = false; drawButtonRight = false; cachedSliceRect = null; lastAppliedCellKey = ''; }}
				onpointerleave={() => { isDrawing = false; drawButtonRight = false; cachedSliceRect = null; lastAppliedCellKey = ''; }}
			></canvas>
		</div>

		<div class="rl-col">
			<div class="preview-head">
				<span class="col-lbl">3D Preview ({compiledVoxels.length} voxels)</span>
				<div class="rot-btns">
					<button type="button" class="rot-btn" onclick={() => (previewRot = ((previewRot + 3) % 4) as 0 | 1 | 2 | 3)}>⟲</button>
					<button type="button" class="rot-btn" onclick={() => (previewRot = ((previewRot + 1) % 4) as 0 | 1 | 2 | 3)}>⟳</button>
				</div>
			</div>
			<canvas bind:this={previewCanvas} width={240} height={240} class="rl-preview"></canvas>
		</div>
	</div>

	<div class="swatches">
		{#each STUDIO_PALETTE_16 as sw}
			<button
				type="button"
				class="sw {color === sw && !eraseMode ? 'active' : ''}"
				style="background:{sw};"
				aria-label="Color {sw}"
				onclick={() => { color = sw; eraseMode = false; }}
			></button>
		{/each}
	</div>
</div>

<style>
	.rl-editor { display: flex; flex-direction: column; gap: 6px; }
	.rl-bar, .rl-meta-row, .mat-group, .tpl-group { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; }
	.s-btn, .m-btn, .tpl-btn, .rot-btn {
		padding: 3px 6px; font-family: inherit; font-size: 10px; font-weight: 800;
		background: #d4d0c8; color: #000;
		border-top: 2px solid #fff; border-left: 2px solid #fff;
		border-right: 2px solid #404040; border-bottom: 2px solid #404040;
		cursor: pointer;
	}
	.s-btn.active { background: #1e1b4b; color: #fde047; }
	.s-btn.active-cyan { background: #0e7490; color: #fff; }
	.s-btn.active-red { background: #991b1b; color: #fff; }
	.s-btn.extrude { background: #065f46; color: #fef08a; }
	.m-btn.active { background: #312e81; color: #fef08a; }
	.s-btn:disabled { opacity: 0.4; cursor: not-allowed; }
	.rl-workspace { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-start; }
	.rl-col { display: flex; flex-direction: column; gap: 3px; }
	.col-lbl { font-size: 9.5px; font-weight: 900; color: #1e1b4b; }
	.preview-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
	.rl-canvas, .rl-preview {
		width: min(230px, 100%); aspect-ratio: 1; border: 2px inset #808080; background: #0f172a; touch-action: none;
	}
	.rl-canvas { cursor: crosshair; }
	.swatches { display: grid; grid-template-columns: repeat(16, 1fr); gap: 2px; }
	.sw { width: 100%; aspect-ratio: 1; border: 1px solid #000; padding: 0; cursor: pointer; }
	.sw.active { outline: 2px solid #f59e0b; outline-offset: 1px; }
</style>
