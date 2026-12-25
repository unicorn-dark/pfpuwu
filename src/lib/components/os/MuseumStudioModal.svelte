<!-- src/lib/components/os/MuseumStudioModal.svelte -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		MUSEUM_GALLERY_FEE,
		MUSEUM_PEDESTAL_LOCATIONS,
		MUSEUM_SPOT_COUNT,
		cleanMuseumUsername,
		findFirstOpenSpot,
		findPlayerActiveSpot,
		getMyPersonalArtworks,
		isMuseumCuratorAdmin,
		renderVoxelSculptureToCanvas,
		type ArtworkItem,
		type FrameStyle,
		type MuseumStateSnapshot,
		type VoxelBrick
	} from '$lib/game/activities/museumArt';
	import { uploadMuseumWebp } from '$lib/game/activities/studioTools';
	import PixelCanvasEditor from './museum/PixelCanvasEditor.svelte';
	import ReliefSculptEditor from './museum/ReliefSculptEditor.svelte';

	interface Props {
		museumState: MuseumStateSnapshot;
		initialTab?: 'inspect' | 'studio' | 'vault' | 'queue';
		initialSpotNumber?: number;
		myUserId: string;
		myUsername: string;
		myDisplayName: string;
		myAvatarUrl: string;
		myChips: number;
		onClose: () => void;
		onSaveToVault: (artwork: ArtworkItem) => Promise<void>;
		onExhibitOnSpot: (artwork: ArtworkItem, spotNumber: number) => Promise<void>;
		onSubmitToQueue: (artwork: ArtworkItem) => Promise<void>;
		onCuratorApproveToSpot: (artworkId: string, spotNumber: number) => Promise<void>;
		onRemoveFromQueue: (artworkId: string) => Promise<void>;
		onVacateSpot: (spotNumber: number) => Promise<void>;
		onDeleteFromVault: (artworkId: string) => Promise<void>;
		onToggleLike: (artworkId: string) => Promise<void>;
		onTipArtist: (artistUsername: string) => void;
	}

	let {
		museumState,
		initialTab = 'inspect',
		initialSpotNumber = 1,
		myUserId,
		myUsername,
		myDisplayName,
		myAvatarUrl,
		myChips,
		onClose,
		onSaveToVault,
		onExhibitOnSpot,
		onSubmitToQueue,
		onCuratorApproveToSpot,
		onRemoveFromQueue,
		onVacateSpot,
		onDeleteFromVault,
		onToggleLike,
		onTipArtist
	}: Props = $props();

	let activeTab = $state<'inspect' | 'studio' | 'vault' | 'queue'>('inspect');
	let selectedSpotNumber = $state(1);
	let studioMode = $state<'2d' | '3d'>('2d');
	let artTitle = $state('');
	let frameStyle = $state<FrameStyle>('gold');
	let statusBanner = $state('');
	let isBusy = $state(false);
	let inspectRot = $state<0 | 1 | 2 | 3>(0);
	let inspect3dCanvas = $state<HTMLCanvasElement | null>(null);
	let editingVoxels = $state<VoxelBrick[] | undefined>(undefined);
	let queueTargetSpots = $state<Record<string, number>>({});

	let pixelEditor = $state<PixelCanvasEditor | null>(null);
	let reliefEditor = $state<ReliefSculptEditor | null>(null);

	// R9: Lazy rAF-paced 3D voxel thumbnail renderer for legacy artworks lacking a Storage URL
	type VoxelThumbTask = { canvas: HTMLCanvasElement; art: ArtworkItem };
	let voxelThumbQueue: VoxelThumbTask[] = [];
	let voxelThumbRafId: number | null = null;

	function drainVoxelThumbQueue() {
		voxelThumbRafId = null;
		let budget = 2;
		while (budget > 0 && voxelThumbQueue.length > 0) {
			const task = voxelThumbQueue.shift()!;
			if (!task.canvas.isConnected) continue;
			const voxels = task.art.voxels;
			if (!voxels?.length) continue;
			const ctx = task.canvas.getContext('2d');
			if (!ctx) continue;
			renderVoxelSculptureToCanvas(
				ctx,
				task.canvas.width,
				task.canvas.height,
				voxels,
				{ rotation: 0, zoom: 1.0, showBaseplate: true, bgColor: '#101426' },
				false
			);
			budget--;
		}
		if (voxelThumbQueue.length > 0 && typeof requestAnimationFrame !== 'undefined') {
			voxelThumbRafId = requestAnimationFrame(drainVoxelThumbQueue);
		}
	}

	function scheduleVoxelThumb(canvas: HTMLCanvasElement, art: ArtworkItem) {
		voxelThumbQueue = voxelThumbQueue.filter((t) => t.canvas !== canvas);
		voxelThumbQueue.push({ canvas, art });
		if (voxelThumbRafId === null && typeof requestAnimationFrame !== 'undefined') {
			voxelThumbRafId = requestAnimationFrame(drainVoxelThumbQueue);
		}
	}

	function renderLazyVoxelThumb(node: HTMLCanvasElement, art: ArtworkItem) {
		scheduleVoxelThumb(node, art);
		return {
			update(nextArt: ArtworkItem) {
				scheduleVoxelThumb(node, nextArt);
			},
			destroy() {
				voxelThumbQueue = voxelThumbQueue.filter((t) => t.canvas !== node);
				node.width = 0;
				node.height = 0;
			}
		};
	}

	const isCurator = $derived(isMuseumCuratorAdmin(myUsername));
	const cleanMe = $derived(cleanMuseumUsername(myUsername));
	const myVaultEntries = $derived(getMyPersonalArtworks(myUsername, museumState));
	const myCurrentSpot = $derived(findPlayerActiveSpot(myUsername, museumState));
	const firstOpenSpot = $derived(findFirstOpenSpot(museumState));
	const targetExhibitSpot = $derived(selectedSpotNumber || firstOpenSpot || 1);
	const occupiedCount = $derived(Object.keys(museumState.spots).length);
	const inspectedArtwork = $derived(museumState.spots[selectedSpotNumber] || null);
	const inspectedWing = $derived(
		MUSEUM_PEDESTAL_LOCATIONS.find((l) => l.spotNumber === selectedSpotNumber)?.wingName || 'Grand Rotunda'
	);
	const needsFee = $derived(!isCurator && myCurrentSpot === null);
	const iLikedInspected = $derived(
		Boolean(inspectedArtwork?.likes?.includes(cleanMe))
	);

	$effect(() => {
		if (!inspect3dCanvas || !inspectedArtwork || inspectedArtwork.artType !== '3d' || !inspectedArtwork.voxels?.length) return;
		const ctx = inspect3dCanvas.getContext('2d');
		if (!ctx) return;
		renderVoxelSculptureToCanvas(
			ctx,
			240,
			240,
			inspectedArtwork.voxels,
			{ rotation: inspectRot, zoom: 1.15, showBaseplate: true, bgColor: '#101426' },
			false
		);
	});

	async function buildArtworkFromStudio(): Promise<ArtworkItem | null> {
		const cleanTitle = artTitle.trim() || (studioMode === '2d' ? 'Untitled Pixel Piece' : 'Untitled 3D Relief');
		const nowIso = new Date().toISOString();

		if (studioMode === '2d') {
			const canvas = pixelEditor?.exportCanvas();
			if (!canvas) {
				statusBanner = '⚠️ Draw something on the canvas first.';
				return null;
			}
			const imageUrl = await uploadMuseumWebp(canvas, cleanTitle);
			return {
				id: `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
				artType: '2d',
				title: cleanTitle.slice(0, 44),
				description: 'Created in the 32×32 Pixel Studio',
				artistId: myUserId || cleanMe,
				artistUsername: cleanMe,
				artistDisplayName: myDisplayName || cleanMe,
				artistAvatarUrl: myAvatarUrl || '/unicorn.png',
				frameStyle,
				imageDataUrl: imageUrl,
				likes: [],
				submissionStatus: 'vault',
				createdAt: nowIso,
				updatedAt: nowIso
			};
		}

		const exp = reliefEditor?.exportSculpture();
		if (!exp || exp.voxels.length === 0) {
			statusBanner = '⚠️ Add at least one brick to the 3D relief.';
			return null;
		}
		const previewUrl = exp.canvas ? await uploadMuseumWebp(exp.canvas, cleanTitle) : '';
		return {
			id: `art3d_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
			artType: '3d',
			title: cleanTitle.slice(0, 44),
			description: `3D Front-Relief (${exp.voxels.length} voxels)`,
			artistId: myUserId || cleanMe,
			artistUsername: cleanMe,
			artistDisplayName: myDisplayName || cleanMe,
			artistAvatarUrl: myAvatarUrl || '/unicorn.png',
			frameStyle,
			imageDataUrl: previewUrl,
			voxels: exp.voxels,
			gridSize: 16,
			likes: [],
			submissionStatus: 'vault',
			createdAt: nowIso,
			updatedAt: nowIso
		};
	}

	async function runStudioAction(kind: 'vault' | 'exhibit' | 'queue') {
		if (isBusy) return;
		isBusy = true;
		statusBanner = 'Uploading crisp WebP artwork...';
		try {
			const art = await buildArtworkFromStudio();
			if (!art) return;
			if (kind === 'vault') {
				await onSaveToVault(art);
				statusBanner = `💾 Saved "${art.title}" to My Vault!`;
			} else if (kind === 'exhibit') {
				await onExhibitOnSpot(art, targetExhibitSpot);
				selectedSpotNumber = targetExhibitSpot;
				activeTab = 'inspect';
				statusBanner = `🏛️ Exhibited on Spot #${targetExhibitSpot}!`;
			} else {
				await onSubmitToQueue(art);
				statusBanner = `⏳ Submitted "${art.title}" to Curator Queue!`;
			}
		} finally {
			isBusy = false;
		}
	}

	function editVaultItem(art: ArtworkItem) {
		artTitle = art.title;
		frameStyle = art.frameStyle;
		if (art.artType === '3d' && art.voxels) {
			editingVoxels = art.voxels;
			studioMode = '3d';
		} else {
			studioMode = '2d';
		}
		activeTab = 'studio';
	}

	function handleKeyDown(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		if (e.code === 'Escape') {
			e.preventDefault();
			onClose();
		}
	}

	onMount(() => {
		activeTab = initialTab;
		selectedSpotNumber = initialSpotNumber || 1;
		window.addEventListener('keydown', handleKeyDown);
	});

	onDestroy(() => {
		window.removeEventListener('keydown', handleKeyDown);
		if (voxelThumbRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
			cancelAnimationFrame(voxelThumbRafId);
			voxelThumbRafId = null;
		}
		voxelThumbQueue = [];
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="mus-overlay" onclick={onClose}>
	<div class="mus-window win98-window" onclick={(e) => e.stopPropagation()}>
		<div class="mus-titlebar">
			<div class="tb-left">
				<span>🏛️ GRAND ART MUSEUM</span>
				<span class="pill">{occupiedCount}/{MUSEUM_SPOT_COUNT} Exhibited</span>
				{#if isCurator}<span class="pill gold">👑 CURATOR</span>{/if}
			</div>
			<button type="button" class="win98-close-btn" onclick={onClose} title="Close (ESC)">✕</button>
		</div>

		<nav class="mus-tabs">
			<button type="button" class="tab-btn {activeTab === 'inspect' ? 'active' : ''}" onclick={() => (activeTab = 'inspect')}>🖼️ Inspect (#{selectedSpotNumber})</button>
			<button type="button" class="tab-btn {activeTab === 'studio' ? 'active' : ''}" onclick={() => (activeTab = 'studio')}>🎨 Art Studio</button>
			<button type="button" class="tab-btn {activeTab === 'vault' ? 'active' : ''}" onclick={() => (activeTab = 'vault')}>🗂️ My Vault ({myVaultEntries.length})</button>
			<button type="button" class="tab-btn {activeTab === 'queue' ? 'active' : ''}" onclick={() => (activeTab = 'queue')}>👑 Queue ({museumState.pendingQueue.length})</button>
		</nav>

		{#if statusBanner}
			<div class="mus-status">{statusBanner}</div>
		{/if}

		<div class="mus-body">
			{#if activeTab === 'inspect'}
				<div class="inspect-bar">
					<button type="button" class="nav-btn" onclick={() => (selectedSpotNumber = selectedSpotNumber > 1 ? selectedSpotNumber - 1 : MUSEUM_SPOT_COUNT)}>◀</button>
					<select bind:value={selectedSpotNumber} class="spot-sel">
						{#each MUSEUM_PEDESTAL_LOCATIONS as loc (loc.spotNumber)}
							<option value={loc.spotNumber}>
								Spot #{loc.spotNumber} — {loc.wingName} {museumState.spots[loc.spotNumber] ? `(${museumState.spots[loc.spotNumber].title})` : '(Open)'}
							</option>
						{/each}
					</select>
					<button type="button" class="nav-btn" onclick={() => (selectedSpotNumber = (selectedSpotNumber % MUSEUM_SPOT_COUNT) + 1)}>▶</button>
				</div>

				{#if inspectedArtwork}
					<div class="inspect-card">
						<div class="art-stage frame-{inspectedArtwork.frameStyle}">
							{#if inspectedArtwork.artType === '3d' && inspectedArtwork.voxels?.length}
								<canvas bind:this={inspect3dCanvas} width={240} height={240} class="art-canvas"></canvas>
								<div class="rot-bar">
									<button type="button" class="nav-btn" onclick={() => (inspectRot = ((inspectRot + 3) % 4) as 0 | 1 | 2 | 3)}>⟲</button>
									<button type="button" class="nav-btn" onclick={() => (inspectRot = ((inspectRot + 1) % 4) as 0 | 1 | 2 | 3)}>⟳</button>
								</div>
							{:else}
								<img src={inspectedArtwork.imageDataUrl} alt={inspectedArtwork.title} class="art-img" />
							{/if}
						</div>

						<div class="placard">
							<h3>{inspectedArtwork.title}</h3>
							<div class="pl-meta">@{inspectedArtwork.artistUsername} · {inspectedWing} · {inspectedArtwork.artType.toUpperCase()}</div>
							{#if inspectedArtwork.description}
								<p class="pl-desc">{inspectedArtwork.description}</p>
							{/if}
							<div class="pl-actions">
								<button type="button" class="act-btn {iLikedInspected ? 'liked' : ''}" onclick={() => onToggleLike(inspectedArtwork.id)}>
									👏 Applaud ({inspectedArtwork.likes?.length || 0})
								</button>
								{#if cleanMuseumUsername(inspectedArtwork.artistUsername) !== cleanMe}
									<button type="button" class="act-btn tip" onclick={() => onTipArtist(inspectedArtwork.artistUsername)}>💸 Tip Artist</button>
								{/if}
								{#if isCurator || cleanMuseumUsername(inspectedArtwork.artistUsername) === cleanMe}
									<button type="button" class="act-btn danger" onclick={() => onVacateSpot(selectedSpotNumber)}>📦 Vacate Spot</button>
								{/if}
							</div>
						</div>
					</div>
				{:else}
					<div class="empty-spot">
						<div class="es-title">Spot #{selectedSpotNumber} ({inspectedWing}) is open!</div>
						<button type="button" class="act-btn primary" onclick={() => (activeTab = 'studio')}>
							🎨 Paint or Sculpt for Spot #{selectedSpotNumber}
						</button>
					</div>
				{/if}

			{:else if activeTab === 'studio'}
				<div class="studio-head">
					<button type="button" class="mode-btn {studioMode === '2d' ? 'active' : ''}" onclick={() => (studioMode = '2d')}>🎨 2D Pixel (32×32)</button>
					<button type="button" class="mode-btn {studioMode === '3d' ? 'active' : ''}" onclick={() => (studioMode = '3d')}>🧱 3D Relief (5 Slices)</button>
				</div>

				{#if studioMode === '2d'}
					<PixelCanvasEditor bind:this={pixelEditor} />
				{:else}
					<ReliefSculptEditor bind:this={reliefEditor} initialVoxels={editingVoxels} />
				{/if}

				<div class="publish-strip">
					<input type="text" class="title-in" maxlength="44" placeholder="Artwork title..." bind:value={artTitle} />
					<select class="frame-sel" bind:value={frameStyle}>
						<option value="gold">Gold Frame</option>
						<option value="obsidian">Obsidian</option>
						<option value="neon">Neon</option>
						<option value="frameless">Frameless</option>
					</select>
					<button type="button" class="act-btn" disabled={isBusy} onclick={() => runStudioAction('vault')}>💾 Save Draft</button>
					<button
						type="button"
						class="act-btn primary"
						disabled={isBusy || (needsFee && myChips < MUSEUM_GALLERY_FEE)}
						onclick={() => runStudioAction('exhibit')}
					>
						🏛️ Exhibit #{targetExhibitSpot} {needsFee ? `(${MUSEUM_GALLERY_FEE} $UWU)` : '(Free)'}
					</button>
					<button type="button" class="act-btn" disabled={isBusy} onclick={() => runStudioAction('queue')}>⏳ Queue</button>
				</div>

			{:else if activeTab === 'vault'}
				{#if myVaultEntries.length === 0}
					<div class="empty-spot">
						<div class="es-title">Your Art Vault is empty.</div>
						<button type="button" class="act-btn primary" onclick={() => (activeTab = 'studio')}>🎨 Create First Piece</button>
					</div>
				{:else}
					<div class="vault-grid">
						{#each myVaultEntries as entry (entry.artwork.id)}
							<div class="v-card">
								{#if entry.artwork.artType === '3d' && !entry.artwork.imageDataUrl && entry.artwork.voxels?.length}
									<canvas width={140} height={140} class="v-thumb" use:renderLazyVoxelThumb={entry.artwork}></canvas>
								{:else}
									<img src={entry.artwork.imageDataUrl || '/unicorn.png'} alt={entry.artwork.title} class="v-thumb" />
								{/if}
								<div class="v-title">{entry.artwork.title}</div>
								<div class="v-badge">
									{#if entry.activeSpotNumber}🏛️ Spot #{entry.activeSpotNumber}{:else if entry.inPendingQueue}⏳ Pending{:else}💾 Draft{/if}
								</div>
								<div class="v-btns">
									<button type="button" class="mini-btn" onclick={() => editVaultItem(entry.artwork)}>✏️</button>
									<button type="button" class="mini-btn" onclick={() => onExhibitOnSpot(entry.artwork, targetExhibitSpot)}>🏛️</button>
									<button type="button" class="mini-btn danger" onclick={() => onDeleteFromVault(entry.artwork.id)}>🗑️</button>
								</div>
							</div>
						{/each}
					</div>
				{/if}

			{:else}
				{#if museumState.pendingQueue.length === 0}
					<div class="empty-spot"><div class="es-title">No pending submissions in the Curator Queue.</div></div>
				{:else}
					<div class="queue-list">
						{#each museumState.pendingQueue as q (q.id)}
							<div class="q-row">
								{#if q.artType === '3d' && !q.imageDataUrl && q.voxels?.length}
									<canvas width={140} height={140} class="q-thumb" use:renderLazyVoxelThumb={q}></canvas>
								{:else}
									<img src={q.imageDataUrl || '/unicorn.png'} alt={q.title} class="q-thumb" />
								{/if}
								<div class="q-info">
									<strong>{q.title}</strong>
									<small>@{q.artistUsername} · {q.artType.toUpperCase()}</small>
								</div>
								<div class="q-actions">
									{#if isCurator}
										<select
											class="q-spot"
											value={queueTargetSpots[q.id] ?? firstOpenSpot ?? 1}
											onchange={(e) => (queueTargetSpots = { ...queueTargetSpots, [q.id]: Number((e.currentTarget as HTMLSelectElement).value) })}
										>
											{#each Array(MUSEUM_SPOT_COUNT) as _, i}
												<option value={i + 1}>#{i + 1}</option>
											{/each}
										</select>
										<button type="button" class="act-btn primary" onclick={() => onCuratorApproveToSpot(q.id, queueTargetSpots[q.id] ?? firstOpenSpot ?? 1)}>👑 Approve</button>
									{/if}
									{#if isCurator || cleanMuseumUsername(q.artistUsername) === cleanMe}
										<button type="button" class="act-btn danger" onclick={() => onRemoveFromQueue(q.id)}>🗑️</button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			{/if}
		</div>
	</div>
</div>

<style>
	.mus-overlay { position: absolute; inset: 0; z-index: 49; background: rgba(5, 3, 14, 0.8); display: flex; align-items: center; justify-content: center; padding: 8px; }
	.mus-window { width: min(880px, 98%); max-height: 95%; display: flex; flex-direction: column; background: #c0c0c0; border-top: 2px solid #fff; border-left: 2px solid #fff; border-right: 2px solid #404040; border-bottom: 2px solid #404040; overflow: hidden; }
	.mus-titlebar { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px; background: linear-gradient(90deg, #3b0764, #7c3aed); color: #fef08a; font-size: 11.5px; font-weight: 900; }
	.tb-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
	.pill { font-size: 9.5px; padding: 1px 5px; background: rgba(0,0,0,0.45); color: #fff; border: 1px solid rgba(255,255,255,0.35); }
	.pill.gold { color: #fde047; border-color: #fde047; }
	.win98-close-btn { width: 20px; height: 18px; background: #c0c0c0; color: #000; border-top: 2px solid #fff; border-left: 2px solid #fff; border-right: 2px solid #404040; border-bottom: 2px solid #404040; font-size: 10px; font-weight: 900; cursor: pointer; }
	.mus-tabs { display: flex; gap: 3px; padding: 5px 7px 0; flex-wrap: wrap; }
	.tab-btn, .mode-btn, .act-btn, .nav-btn, .mini-btn {
		padding: 4px 8px; font-family: inherit; font-size: 10.5px; font-weight: 800; background: #d4d0c8; color: #000;
		border-top: 2px solid #fff; border-left: 2px solid #fff; border-right: 2px solid #404040; border-bottom: 2px solid #404040; cursor: pointer;
	}
	.tab-btn.active, .mode-btn.active { background: #1e1b4b; color: #fde047; }
	.act-btn.primary { background: #15803d; color: #fef08a; }
	.act-btn.liked { background: #be185d; color: #fff; }
	.act-btn.tip { background: #ca8a04; color: #000; }
	.act-btn.danger, .mini-btn.danger { background: #991b1b; color: #fff; }
	.act-btn:disabled { opacity: 0.45; cursor: not-allowed; }
	.mus-status { margin: 5px 7px 0; padding: 3px 8px; background: #0f172a; color: #fde047; font-size: 10.5px; font-weight: 700; }
	.mus-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
	.inspect-bar, .studio-head, .publish-strip, .pl-actions, .q-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
	.spot-sel, .title-in, .frame-sel, .q-spot { padding: 4px 6px; font-family: inherit; font-size: 11px; border: 2px inset #808080; background: #fff; color: #000; }
	.spot-sel, .title-in { flex: 1 1 160px; }
	.inspect-card { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; background: #141224; color: #f8fafc; padding: 12px; border: 2px inset #808080; }
	.art-stage { position: relative; padding: 6px; background: #0f172a; border: 4px solid #ca8a04; }
	.art-stage.frame-obsidian { border-color: #334155; }
	.art-stage.frame-neon { border-color: #00e5ff; box-shadow: 0 0 14px #00e5ff; }
	.art-stage.frame-frameless { border-color: transparent; padding: 0; }
	.art-img, .art-canvas { width: 220px; height: 220px; object-fit: contain; image-rendering: pixelated; display: block; }
	.rot-bar { display: flex; justify-content: center; gap: 6px; margin-top: 4px; }
	.placard { flex: 1 1 200px; display: flex; flex-direction: column; gap: 6px; }
	.placard h3 { margin: 0; color: #fde047; font-size: 16px; }
	.pl-meta { font-size: 11px; color: #bae6fd; font-weight: 700; }
	.pl-desc { margin: 0; font-size: 11px; color: #cbd5e1; }
	.empty-spot { background: #141224; color: #e2e8f0; text-align: center; padding: 28px 16px; border: 2px inset #808080; display: flex; flex-direction: column; align-items: center; gap: 10px; }
	.es-title { font-size: 13px; font-weight: 800; color: #fde047; }
	.vault-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 8px; }
	.v-card { background: #141224; color: #fff; border: 1px solid #475569; padding: 6px; display: flex; flex-direction: column; gap: 4px; align-items: center; text-align: center; }
	.v-thumb { width: 96px; height: 96px; object-fit: contain; image-rendering: pixelated; background: #0f172a; }
	.v-title { font-size: 10.5px; font-weight: 800; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.v-badge { font-size: 9px; color: #fde047; }
	.v-btns { display: flex; gap: 3px; }
	.queue-list { display: flex; flex-direction: column; gap: 6px; }
	.q-row { display: flex; align-items: center; gap: 10px; padding: 6px 8px; background: #141224; color: #fff; border: 1px solid #475569; flex-wrap: wrap; }
	.q-thumb { width: 48px; height: 48px; object-fit: contain; image-rendering: pixelated; background: #0f172a; }
	.q-info { flex: 1; display: flex; flex-direction: column; font-size: 11px; }
	.q-info small { color: #94a3b8; }
	@container mmo (max-width: 640px) {
		.art-img, .art-canvas { width: 170px; height: 170px; }
		.inspect-card { justify-content: center; text-align: center; }
	}
</style>
