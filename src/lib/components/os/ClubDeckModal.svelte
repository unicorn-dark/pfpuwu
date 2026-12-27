<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DJ_TRACKS, type MusicGenre } from '$lib/game/activities/miniGames';
	import {
		CLUB_HYPE_COOLDOWN_MS,
		CLUB_PAD_COOLDOWN_MS,
		CLUB_QUEUE_MAX,
		CLUB_SOUND_PADS,
		DJ_TIP_AMOUNT,
		NEON_DROP_COST,
		getNeonDropRemainingSec,
		isNeonDropActive,
		type ClubPadId
	} from '$lib/game/activities/clubNeon';
	import { audioHub } from '$lib/game/audio/audioHub';
	import type { ClubStreamState, ClubStreamTrack } from '$lib/game/activities/clubStreamTypes';
	import {
		MAX_STREAM_QUEUE,
		getProviderBadge,
		loadRecentDrops,
		saveRecentDrop
	} from '$lib/game/activities/clubStreamUrl';

	interface Props {
		currentTrackId: number;
		isMusicPlaying: boolean;
		activeDjUser: string;
		myUsername: string;
		chips: number;
		clubHype: number;
		trackQueue: number[];
		neonDropEndsAt: number;
		filterNorm: number;
		tempoRatio: number;
		isDancing: boolean;
		onClose: () => void;
		onTogglePlay: () => void;
		onDropTrack: (trackId: number) => void;
		onEnqueueTrack: (trackId: number) => void;
		onRemoveQueuedTrack: (index: number) => void;
		onPlayNextQueued: () => void;
		onTriggerPad: (padId: ClubPadId) => void;
		onVinylScratch: () => void;
		onFilterChange: (norm: number) => void;
		onTempoChange: (ratio: number) => void;
		onTriggerNeonDrop: () => void;
		onSendHype: () => void;
		onTipDj: () => void;
		onToggleDance: () => void;
		onOpenSynth?: () => void;
		onOpenStudio?: () => void;
		musicSource?: 'deck' | 'groovebox' | 'stream';
		grooveboxTitle?: string;
		grooveboxBpm?: number;
		isGuest?: boolean;
		myUserId?: string;
		streamState?: ClubStreamState;
		onDropStreamTrack?: (track: ClubStreamTrack) => void;
		onEnqueueStreamTrack?: (track: ClubStreamTrack) => void;
		onRemoveQueuedStreamTrack?: (index: number) => void;
		onSkipStreamTrack?: () => void;
		onStopStream?: () => void;
	}

	let {
		currentTrackId,
		isMusicPlaying,
		activeDjUser,
		myUsername,
		chips,
		clubHype,
		trackQueue,
		neonDropEndsAt,
		filterNorm,
		tempoRatio,
		isDancing,
		onClose,
		onTogglePlay,
		onDropTrack,
		onEnqueueTrack,
		onRemoveQueuedTrack,
		onPlayNextQueued,
		onTriggerPad,
		onVinylScratch,
		onFilterChange,
		onTempoChange,
		onTriggerNeonDrop,
		onSendHype,
		onTipDj,
		onToggleDance,
		onOpenSynth,
		onOpenStudio,
		musicSource = 'deck',
		grooveboxTitle = 'PO-98 Live',
		grooveboxBpm = 128,
		isGuest = false,
		myUserId = '',
		streamState = { active: null, isPlaying: false, posSec: 0, updatedAtMs: 0, queue: [] },
		onDropStreamTrack,
		onEnqueueStreamTrack,
		onRemoveQueuedStreamTrack,
		onSkipStreamTrack,
		onStopStream
	}: Props = $props();

	const GENRES: Array<MusicGenre | 'All'> = [
		'All',
		'Lo-Fi',
		'Synthwave',
		'House',
		'Techno',
		'DnB',
		'Chiptune',
		'Classical',
		'Ambient'
	];

	let selectedGenre = $state<MusicGenre | 'All'>('All');
	let scratchJolt = $state(false);
	let activePadFlash = $state<ClubPadId | null>(null);
	let padCooldownUntil = 0;
	let hypeCooldownUntil = $state(0);
	let clockNowMs = $state(Date.now());
	let fftCanvas = $state<HTMLCanvasElement | null>(null);

	// Strictly monotonic 24-bar bin table for fftSize=256 (128 frequency bins)
	const FFT_BAR_BINS = [
		0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 19, 22, 26, 30, 35, 41, 47, 53, 59, 65
	] as const;

	let fftRaf: number | null = null;
	let clockInterval: number | null = null;
	let cachedNormalGrad: CanvasGradient | null = null;
	let cachedGradHeight = 0;
	let backdropPressStarted = false;
	let linkInput = $state('');
	let isResolvingLink = $state(false);
	let linkError = $state('');
	let recentDrops = $state<ClubStreamTrack[]>(loadRecentDrops());

	async function resolveAndSubmitLink(mode: 'play' | 'queue') {
		const raw = linkInput.trim();
		if (!raw || isResolvingLink) return;
		if (isGuest) {
			linkError = 'Sign in with 𝕏 to drop live links.';
			return;
		}
		linkError = '';
		isResolvingLink = true;
		try {
			const res = await fetch(`/api/world/dj/resolve?url=${encodeURIComponent(raw)}`);
			const data = (await res.json()) as {
				ok?: boolean;
				error?: string;
				track?: Omit<ClubStreamTrack, 'uid' | 'addedBy' | 'addedById'>;
			};
			if (!res.ok || !data.ok || !data.track) {
				linkError = data.error || 'Could not resolve that link.';
				return;
			}
			const fullTrack: ClubStreamTrack = {
				...data.track,
				uid: `${data.track.provider}_${data.track.mediaId}_${Date.now().toString(36)}`,
				addedBy: myUsername || 'DJ',
				addedById: myUserId || ''
			};
			recentDrops = saveRecentDrop(fullTrack);
			linkInput = '';
			if (mode === 'play') onDropStreamTrack?.(fullTrack);
			else onEnqueueStreamTrack?.(fullTrack);
		} catch {
			linkError = 'Network error resolving link. Try again.';
		} finally {
			isResolvingLink = false;
		}
	}

	function replayRecentDrop(item: ClubStreamTrack, mode: 'play' | 'queue') {
		const fresh: ClubStreamTrack = {
			...item,
			uid: `${item.provider}_${item.mediaId}_${Date.now().toString(36)}`,
			addedBy: myUsername || 'DJ',
			addedById: myUserId || ''
		};
		recentDrops = saveRecentDrop(fresh);
		if (mode === 'play') onDropStreamTrack?.(fresh);
		else onEnqueueStreamTrack?.(fresh);
	}
	const peakHold = new Float32Array(24);
	const cleanTimers = new Set<number>();

	const DROP_HUE_PALETTE = Array.from({ length: 360 }, (_, h) => `hsl(${h}, 95%, 56%)`);

	const activeTrack = $derived(DJ_TRACKS.find((t) => t.id === currentTrackId) || DJ_TRACKS[0]);
	const effectiveBpm = $derived(
		musicSource === 'groovebox' ? grooveboxBpm : Math.round(activeTrack.bpm * tempoRatio)
	);
	const filteredTracks = $derived(
		selectedGenre === 'All'
			? DJ_TRACKS
			: DJ_TRACKS.filter((t) => t.genre === selectedGenre)
	);
	const neonDropLive = $derived(isNeonDropActive(neonDropEndsAt, clockNowMs));
	const neonDropLeftSec = $derived(getNeonDropRemainingSec(neonDropEndsAt, clockNowMs));
	const cleanMyUser = $derived(myUsername.replace(/^@/, '').toLowerCase());
	const cleanDjUser = $derived(activeDjUser.replace(/^@/, '').toLowerCase());
	const canTipDj = $derived(
		Boolean(
			cleanDjUser &&
				cleanDjUser !== 'club neon' &&
				cleanDjUser !== 'auto-dj' &&
				cleanDjUser !== cleanMyUser
		)
	);
	const hypeOnCooldown = $derived(clockNowMs < hypeCooldownUntil);
	const filterLabel = $derived(
		Math.abs(filterNorm) < 0.04
			? 'FLAT'
			: filterNorm < 0
				? `LPF ${Math.round(Math.abs(filterNorm) * 100)}%`
				: `HPF ${Math.round(filterNorm * 100)}%`
	);

	function trackTimeout(fn: () => void, ms: number) {
		const id = window.setTimeout(() => {
			cleanTimers.delete(id);
			fn();
		}, ms);
		cleanTimers.add(id);
	}

	function pressPad(padId: ClubPadId) {
		const now = Date.now();
		if (now < padCooldownUntil) return;
		padCooldownUntil = now + CLUB_PAD_COOLDOWN_MS;
		activePadFlash = padId;
		onTriggerPad(padId);
		trackTimeout(() => {
			if (activePadFlash === padId) activePadFlash = null;
		}, 240);
	}

	function pressVinylScratch() {
		scratchJolt = true;
		onVinylScratch();
		trackTimeout(() => (scratchJolt = false), 220);
	}

	function pressHype() {
		const now = Date.now();
		if (now < hypeCooldownUntil) return;
		hypeCooldownUntil = now + CLUB_HYPE_COOLDOWN_MS;
		onSendHype();
	}

	function handleKeyDown(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		if (e.code === 'Escape') {
			e.preventDefault();
			onClose();
			return;
		}
		if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
		const pad = CLUB_SOUND_PADS.find((p) => p.key === e.key);
		if (pad) {
			e.preventDefault();
			pressPad(pad.id);
		}
	}

	function handleOverlayPointerDown(e: PointerEvent) {
		backdropPressStarted = e.target === e.currentTarget;
	}

	function handleOverlayClick(e: MouseEvent) {
		if (backdropPressStarted && e.target === e.currentTarget) {
			onClose();
		}
		backdropPressStarted = false;
	}

	function stopFftLoop() {
		if (fftRaf !== null) {
			cancelAnimationFrame(fftRaf);
			fftRaf = null;
		}
	}

	function drawFftStaticIdle() {
		if (!fftCanvas) return;
		const ctx = fftCanvas.getContext('2d');
		if (!ctx) return;
		const w = fftCanvas.width;
		const h = fftCanvas.height;
		ctx.fillStyle = '#070511';
		ctx.fillRect(0, 0, w, h);
		ctx.strokeStyle = 'rgba(0, 255, 255, 0.1)';
		ctx.lineWidth = 1;
		for (let y = 14; y < h; y += 14) {
			ctx.beginPath();
			ctx.moveTo(0, y);
			ctx.lineTo(w, y);
			ctx.stroke();
		}
		const barCount = FFT_BAR_BINS.length;
		const gap = 2;
		const barW = Math.floor((w - gap * (barCount - 1) - 8) / barCount);
		const startX = Math.floor((w - (barW * barCount + gap * (barCount - 1))) / 2);
		ctx.fillStyle = '#1e293b';
		for (let i = 0; i < barCount; i++) {
			ctx.fillRect(startX + i * (barW + gap), h - 6, barW, 3);
		}
	}

	function startFftLoop() {
		if (fftRaf !== null) return;
		const draw = () => {
			if (!isMusicPlaying || (typeof document !== 'undefined' && document.hidden)) {
				stopFftLoop();
				drawFftStaticIdle();
				return;
			}
			if (fftCanvas) {
				const ctx = fftCanvas.getContext('2d');
				if (ctx) {
					const w = fftCanvas.width;
					const h = fftCanvas.height;
					ctx.clearRect(0, 0, w, h);

					// Cache normal vertical gradient once per height (zero per-frame allocations)
					if (!cachedNormalGrad || cachedGradHeight !== h) {
						const g = ctx.createLinearGradient(0, h, 0, 0);
						g.addColorStop(0, '#00ff88');
						g.addColorStop(0.55, '#00e5ff');
						g.addColorStop(1, '#ff00aa');
						cachedNormalGrad = g;
						cachedGradHeight = h;
					}

					// Subtle CRT grid
					ctx.fillStyle = '#070511';
					ctx.fillRect(0, 0, w, h);
					ctx.strokeStyle = 'rgba(0, 255, 255, 0.1)';
					ctx.lineWidth = 1;
					for (let y = 14; y < h; y += 14) {
						ctx.beginPath();
						ctx.moveTo(0, y);
						ctx.lineTo(w, y);
						ctx.stroke();
					}

					const bins = audioHub.getMusicBins();
					const barCount = FFT_BAR_BINS.length;
					const gap = 2;
					const barW = Math.floor((w - gap * (barCount - 1) - 8) / barCount);
					const startX = Math.floor((w - (barW * barCount + gap * (barCount - 1))) / 2);
					const dropLive = isNeonDropActive(neonDropEndsAt, Date.now());
					const nowTs = performance.now();

					for (let i = 0; i < barCount; i++) {
						const binIdx = Math.min(bins.length - 1, FFT_BAR_BINS[i]);
						const raw = bins[binIdx] / 255;
						const val =
							raw > 0.01
								? raw
								: 0.08 + 0.06 * Math.abs(Math.sin(nowTs * 0.005 + i * 0.5));

						if (val > peakHold[i]) peakHold[i] = val;
						else peakHold[i] = Math.max(val, peakHold[i] - 0.016);

						const barH = Math.max(3, Math.round(val * (h - 8)));
						const x = startX + i * (barW + gap);
						const y = h - 3 - barH;

						if (dropLive) {
							const hueIdx = Math.floor(nowTs * 0.25 + i * 16) % 360;
							ctx.fillStyle = DROP_HUE_PALETTE[hueIdx];
						} else {
							ctx.fillStyle = cachedNormalGrad;
						}
						ctx.fillRect(x, y, barW, barH);

						// Peak-hold cap
						const peakY = Math.max(2, h - 5 - Math.round(peakHold[i] * (h - 8)));
						ctx.fillStyle = dropLive ? '#ffffff' : '#fde047';
						ctx.fillRect(x, peakY, barW, 2);
					}
				}
			}
			fftRaf = requestAnimationFrame(draw);
		};
		fftRaf = requestAnimationFrame(draw);
	}

	function handleVisibilityChange() {
		if (document.hidden) {
			stopFftLoop();
		} else if (isMusicPlaying) {
			startFftLoop();
		}
	}

	$effect(() => {
		if (isMusicPlaying && (typeof document === 'undefined' || !document.hidden)) {
			startFftLoop();
		} else {
			stopFftLoop();
			drawFftStaticIdle();
		}
	});

	onMount(() => {
		window.addEventListener('keydown', handleKeyDown);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		clockInterval = window.setInterval(() => {
			clockNowMs = Date.now();
		}, 250);
		if (isMusicPlaying && !document.hidden) startFftLoop();
		else drawFftStaticIdle();
	});

	onDestroy(() => {
		window.removeEventListener('keydown', handleKeyDown);
		document.removeEventListener('visibilitychange', handleVisibilityChange);
		stopFftLoop();
		if (clockInterval !== null) window.clearInterval(clockInterval);
		for (const id of cleanTimers) window.clearTimeout(id);
		cleanTimers.clear();
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="club-overlay" onpointerdown={handleOverlayPointerDown} onclick={handleOverlayClick}>
	<div class="club-window win98-window {neonDropLive ? 'neon-drop-live' : ''}" onclick={(e) => e.stopPropagation()}>
		<!-- TITLE BAR -->
		<div class="club-titlebar">
			<div class="title-left">
				<span class="title-main">🪩 CLUB NEON</span>
				{#if onOpenSynth}
					<div class="deck-mode-switch" data-sfx="none">
						<button type="button" class="dm-tab active">🪩 DJ Deck</button>
						<button type="button" class="dm-tab" onclick={onOpenSynth}>🎛️ Pocket Synth</button>
						{#if onOpenStudio}
							<button type="button" class="dm-tab" onclick={onOpenStudio}>🎹 Studio</button>
						{/if}
					</div>
				{/if}
				{#if musicSource === 'stream' && streamState.active}
					{@const sBadge = getProviderBadge(streamState.active.provider)}
					<span class="on-air-pill stream-live-pill">{sBadge.icon} LIVE: {streamState.active.title}</span>
				{:else if musicSource === 'groovebox'}
					<span class="on-air-pill po-live-pill">PO-98: {grooveboxTitle} ({effectiveBpm} BPM)</span>
				{:else}
					<span class="on-air-pill">🎧 ON AIR: @{activeDjUser || 'Auto-DJ'}</span>
				{/if}
				{#if isGuest}
					<span class="guest-pill">GUEST</span>
				{/if}
			</div>
			<div class="title-right">
				<div class="hype-meter-pill" title="Room Hype Meter">
					<span>🔥 {Math.round(clubHype)}%</span>
					<div class="hype-track">
						<div class="hype-fill" style="width: {Math.round(clubHype)}%;"></div>
					</div>
				</div>
				<button type="button" class="win98-close-btn" onclick={onClose} title="Close (ESC)">✕</button>
			</div>
		</div>

		<div class="club-body">
			<!-- TOP CONSOLE: DUAL PLATTERS + REAL FFT ANALYZER -->
			<div class="deck-console">
				<button
					type="button"
					class="vinyl-platter {isMusicPlaying ? 'spinning' : ''} {scratchJolt ? 'scratching' : ''}"
					data-sfx="none"
					title="Click to Vinyl Scratch!"
					onclick={pressVinylScratch}
				>
					<div class="vinyl-grooves">
						<span class="vinyl-center">💿</span>
					</div>
					<span class="platter-tip">SCRATCH</span>
				</button>

				<div class="console-center">
					{#if musicSource === 'stream' && streamState.active}
						{@const b = getProviderBadge(streamState.active.provider)}
						<div class="now-title">{b.icon} {streamState.active.title}</div>
						<div class="now-meta">
							<span class="meta-artist">{streamState.active.author}</span>
							<span>•</span>
							<span class="meta-genre">{b.label} LIVE</span>
							<span>•</span>
							<span class="meta-bpm">@{streamState.active.addedBy}</span>
						</div>
					{:else}
						<div class="now-title">{activeTrack.title}</div>
						<div class="now-meta">
							<span class="meta-artist">{activeTrack.artist}</span>
							<span>•</span>
							<span class="meta-bpm">{effectiveBpm} BPM</span>
							<span>•</span>
							<span class="meta-genre">{activeTrack.genre}</span>
						</div>
					{/if}
					<canvas bind:this={fftCanvas} width="280" height="58" class="fft-canvas"></canvas>
					<div class="transport-row">
						<button type="button" class="club-btn primary" onclick={onTogglePlay}>
							{isMusicPlaying ? '⏸️ Pause' : '▶️ Play'}
						</button>
						{#if musicSource === 'stream'}
							<button type="button" class="club-btn" onclick={() => onSkipStreamTrack?.()}>
								⏭️ Skip ({streamState.queue.length})
							</button>
							<button type="button" class="club-btn" onclick={() => onStopStream?.()}>
								⏹️ Synth
							</button>
						{:else}
							<button
								type="button"
								class="club-btn"
								disabled={trackQueue.length === 0}
								onclick={onPlayNextQueued}
							>
								⏭️ Next ({trackQueue.length})
							</button>
						{/if}
						<button
							type="button"
							class="club-btn {isDancing ? 'active-cyan' : ''}"
							onclick={onToggleDance}
						>
							{isDancing ? '🕺 Dancing!' : '💃 Dance'}
						</button>
					</div>
				</div>

				<div class="vinyl-platter right-platter {isMusicPlaying ? 'spinning' : ''} {neonDropLive ? 'drop-glow' : ''}">
					<div class="vinyl-grooves">
						<span class="vinyl-center">{neonDropLive ? '⚡' : '🎛️'}</span>
					</div>
					{#if neonDropLive}
						<span class="platter-tip drop-tip">{neonDropLeftSec}s</span>
					{:else}
						<span class="platter-tip">SYNC</span>
					{/if}
				</div>
			</div>

			<!-- MIXER SLIDERS + 6-PAD SOUNDBOARD -->
			<div class="fx-grid">
				<div class="mixer-box" data-sfx="none">
					<div class="slider-row">
						<span class="sl-label">FILTER</span>
						<input
							type="range"
							min="-1"
							max="1"
							step="0.02"
							value={filterNorm}
							oninput={(e) => onFilterChange(parseFloat((e.currentTarget as HTMLInputElement).value))}
							ondblclick={() => onFilterChange(0)}
							aria-label="DJ Low/High Pass Filter"
						/>
						<button type="button" class="mini-reset" onclick={() => onFilterChange(0)} title="Reset filter">
							{filterLabel}
						</button>
					</div>
					<div class="slider-row">
						<span class="sl-label">TEMPO</span>
						<input
							type="range"
							min="0.9"
							max="1.15"
							step="0.01"
							value={tempoRatio}
							oninput={(e) => onTempoChange(parseFloat((e.currentTarget as HTMLInputElement).value))}
							ondblclick={() => onTempoChange(1)}
							aria-label="Deck Tempo Pitch"
						/>
						<button type="button" class="mini-reset" onclick={() => onTempoChange(1)} title="Reset tempo">
							{tempoRatio.toFixed(2)}×
						</button>
					</div>
				</div>

				<div class="pads-grid" data-sfx="none" aria-label="Soundboard Pads (Keys 1 to 6)">
					{#each CLUB_SOUND_PADS as pad (pad.id)}
						<button
							type="button"
							class="pad-btn {activePadFlash === pad.id ? 'flashing' : ''}"
							style="--pad-color: {pad.color};"
							onclick={() => pressPad(pad.id)}
						>
							<span class="pad-key">{pad.key}</span>
							<span class="pad-ico">{pad.icon}</span>
							<span class="pad-lbl">{pad.label}</span>
						</button>
					{/each}
				</div>
			</div>

			<!-- SHOWSTOPPER BAR -->
			<div class="showstopper-row">
				<button
					type="button"
					class="neon-drop-btn {neonDropLive ? 'is-live' : ''}"
					disabled={neonDropLive || chips < NEON_DROP_COST}
					onclick={onTriggerNeonDrop}
				>
					{#if neonDropLive}
						⚡ NEON DROP LIVE ({neonDropLeftSec}s)
					{:else}
						⚡ NEON DROP ({NEON_DROP_COST} $UWU)
					{/if}
				</button>

				<button
					type="button"
					class="hype-btn"
					disabled={hypeOnCooldown}
					onclick={pressHype}
				>
					🙌 Hype Crowd (+🔥)
				</button>

				{#if canTipDj}
					<button
						type="button"
						class="tip-dj-btn"
						disabled={chips < DJ_TIP_AMOUNT}
						onclick={onTipDj}
					>
						💸 Tip @{cleanDjUser} ({DJ_TIP_AMOUNT} $UWU)
					</button>
				{/if}
			</div>

			<!-- LIVE LINK DJ (YOUTUBE / SOUNDCLOUD / SPOTIFY — FREE FOR ALL, 0 DB!) -->
			<div class="link-dj-box" data-sfx="none">
				<div class="link-dj-row">
					<span class="link-dj-lbl">🔗 LIVE LINK</span>
					<input
						type="url"
						class="link-dj-input"
						placeholder="Paste YouTube, SoundCloud, or Spotify track link..."
						bind:value={linkInput}
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								void resolveAndSubmitLink('play');
							}
						}}
					/>
					<button
						type="button"
						class="link-btn play"
						disabled={isResolvingLink || !linkInput.trim()}
						onclick={() => resolveAndSubmitLink('play')}
					>
						{isResolvingLink ? '⏳...' : '▶️ Play Now'}
					</button>
					<button
						type="button"
						class="link-btn queue"
						disabled={isResolvingLink || !linkInput.trim() || streamState.queue.length >= MAX_STREAM_QUEUE}
						onclick={() => resolveAndSubmitLink('queue')}
					>
						+ Queue
					</button>
				</div>
				{#if linkError}
					<div class="link-dj-err">⚠️ {linkError}</div>
				{/if}
				{#if streamState.queue.length > 0}
					<div class="link-queue-list">
						<span class="lq-hdr">LINK QUEUE ({streamState.queue.length}/{MAX_STREAM_QUEUE}):</span>
						{#each streamState.queue as qItem, idx (qItem.uid)}
							{@const qb = getProviderBadge(qItem.provider)}
							<span class="lq-chip">
								<span>{qb.icon}</span>
								<span class="lq-title" title={`${qItem.title} — ${qItem.author}`}>{qItem.title}</span>
								<span class="lq-by">@{qItem.addedBy}</span>
								{#if !isGuest}
									<button type="button" class="q-rm" onclick={() => onRemoveQueuedStreamTrack?.(idx)}>×</button>
								{/if}
							</span>
						{/each}
					</div>
				{/if}
				{#if recentDrops.length > 0}
					<div class="recent-drops-row">
						<span class="lq-hdr">🕒 RECENT:</span>
						{#each recentDrops.slice(0, 6) as rec (`${rec.provider}_${rec.mediaId}`)}
							{@const rb = getProviderBadge(rec.provider)}
							<button
								type="button"
								class="recent-chip"
								title={`Re-drop ${rec.title} (${rec.author})`}
								onclick={() => replayRecentDrop(rec, 'play')}
							>
								{rb.icon} {rec.title}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<!-- UP NEXT QUEUE STRIP -->
			<div class="queue-strip">
				<span class="q-lbl">UP NEXT ({trackQueue.length}/{CLUB_QUEUE_MAX}):</span>
				{#if trackQueue.length === 0}
					<span class="q-empty">Queue empty — click [+ Queue] on any track below</span>
				{:else}
					<div class="q-items">
						{#each trackQueue as qId, idx (`${qId}_${idx}`)}
							{@const qTrack = DJ_TRACKS.find((t) => t.id === qId)}
							{#if qTrack}
								<span class="q-chip">
									<span class="q-name">{qTrack.title}</span>
									<button
										type="button"
										class="q-rm"
										onclick={() => onRemoveQueuedTrack(idx)}
										title="Remove from queue"
									>
										×
									</button>
								</span>
							{/if}
						{/each}
					</div>
				{/if}
			</div>

			<!-- GENRE TABS -->
			<div class="genre-row">
				{#each GENRES as g}
					<button
						type="button"
						class="genre-btn {selectedGenre === g ? 'active' : ''}"
						onclick={() => (selectedGenre = g)}
					>
						{g}
					</button>
				{/each}
			</div>

			<!-- TRACK CRATE -->
			<div class="crate-list">
				{#each filteredTracks as tr (tr.id)}
					<div class="crate-row {currentTrackId === tr.id ? 'active-track' : ''}">
						<div class="crate-left">
							<span class="crate-genre">{tr.genre}</span>
							<div class="crate-text">
								<span class="crate-title">{tr.title}</span>
								<span class="crate-sub">{tr.artist} — {tr.vibe}</span>
							</div>
						</div>
						<div class="crate-right">
							<span class="crate-bpm">{tr.bpm} BPM</span>
							<button
								type="button"
								class="crate-q-btn"
								disabled={trackQueue.length >= CLUB_QUEUE_MAX}
								onclick={() => onEnqueueTrack(tr.id)}
							>
								+ Queue
							</button>
							<button
								type="button"
								class="crate-drop-btn"
								onclick={() => onDropTrack(tr.id)}
							>
								{currentTrackId === tr.id && isMusicPlaying ? '🔊 Live' : '▶️ Drop'}
							</button>
						</div>
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

<style>
	.club-overlay {
		position: absolute;
		inset: 0;
		z-index: 48;
		background: rgba(5, 3, 14, 0.78);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 8px;
	}

	.club-window {
		width: min(760px, 97%);
		max-height: 94%;
		display: flex;
		flex-direction: column;
		background: #c0c0c0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		box-shadow: 0 0 0 1px #000000, 0 14px 36px rgba(0, 0, 0, 0.85);
		overflow: hidden;
	}

	.club-window.neon-drop-live {
		box-shadow: 0 0 0 2px #fde047, 0 0 36px rgba(255, 0, 170, 0.75);
	}

	.club-titlebar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 4px 7px;
		background: linear-gradient(90deg, #0b0724 0%, #6b11a8 55%, #0e7490 100%);
		color: #ffffff;
		flex-shrink: 0;
	}

	.neon-drop-live .club-titlebar {
		background: linear-gradient(90deg, #7f1d1d 0%, #db2777 50%, #ca8a04 100%);
	}

	.title-left,
	.title-right {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.title-main {
		font-size: 11.5px;
		font-weight: 900;
		white-space: nowrap;
	}

	.on-air-pill {
		font-size: 10px;
		font-weight: 800;
		color: #00ff88;
		background: rgba(0, 0, 0, 0.45);
		padding: 1px 6px;
		border: 1px solid rgba(0, 255, 136, 0.45);
		white-space: nowrap;
	}

	.po-live-pill {
		color: #fbbf24;
		border-color: rgba(251, 191, 36, 0.65);
	}

	.guest-pill {
		font-size: 9px;
		font-weight: 900;
		color: #cbd5e1;
		background: rgba(15, 23, 42, 0.7);
		border: 1px solid #64748b;
		padding: 1px 5px;
		white-space: nowrap;
	}

	.deck-mode-switch {
		display: inline-flex;
		border: 1px solid rgba(255, 255, 255, 0.45);
		background: rgba(0, 0, 0, 0.45);
		flex-shrink: 0;
	}

	.dm-tab {
		border: 0;
		background: transparent;
		color: #cbd5e1;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: 800;
		padding: 2px 6px;
		cursor: pointer;
		white-space: nowrap;
	}

	.dm-tab.active {
		background: #0e7490;
		color: #ffffff;
	}

	.hype-meter-pill {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 10px;
		font-weight: 900;
		color: #fde047;
		background: rgba(0, 0, 0, 0.5);
		padding: 2px 6px;
		border: 1px solid rgba(253, 224, 71, 0.45);
	}

	.hype-track {
		width: 48px;
		height: 7px;
		background: #1e293b;
		border: 1px solid #000000;
		overflow: hidden;
	}

	.hype-fill {
		height: 100%;
		background: linear-gradient(90deg, #00e5ff, #ff00aa, #fde047);
		transition: width 180ms ease;
	}

	.win98-close-btn {
		width: 20px;
		height: 18px;
		background: #c0c0c0;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-size: 10px;
		font-weight: 900;
		cursor: pointer;
	}

	.club-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 7px;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	/* CONSOLE */
	.deck-console {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 9px 12px;
		background: linear-gradient(135deg, #0b0719 0%, #170b32 50%, #091d2b 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		color: #ffffff;
	}

	.vinyl-platter {
		position: relative;
		width: 78px;
		height: 78px;
		border-radius: 50%;
		background: radial-gradient(circle, #222 0%, #090909 55%, #2e2e2e 58%, #070707 100%);
		border: 2px solid #00ffff;
		box-shadow: 0 0 12px rgba(0, 255, 255, 0.35);
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		cursor: pointer;
		padding: 0;
	}

	.vinyl-platter.right-platter {
		cursor: default;
		border-color: #ff00aa;
	}

	.vinyl-platter.drop-glow {
		border-color: #fde047;
		box-shadow: 0 0 20px rgba(253, 224, 71, 0.85);
	}

	.vinyl-platter.spinning .vinyl-grooves {
		animation: spinVinyl 2.8s linear infinite;
	}

	.vinyl-platter.scratching {
		transform: scale(0.92) rotate(-25deg);
		border-color: #fde047;
	}

	@keyframes spinVinyl {
		from { transform: rotate(0deg); }
		to { transform: rotate(360deg); }
	}

	.vinyl-grooves {
		width: 54px;
		height: 54px;
		border-radius: 50%;
		border: 1px dashed rgba(255, 0, 170, 0.65);
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.vinyl-center { font-size: 22px; }

	.platter-tip {
		position: absolute;
		bottom: -7px;
		left: 50%;
		transform: translateX(-50%);
		background: #0f172a;
		border: 1px solid #00ffff;
		color: #00ffff;
		font-size: 8px;
		font-weight: 900;
		padding: 0 4px;
		white-space: nowrap;
	}

	.platter-tip.drop-tip {
		border-color: #fde047;
		color: #fde047;
	}

	.console-center {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		text-align: center;
	}

	.now-title {
		font-size: 13px;
		font-weight: 900;
		color: #ffffff;
		text-shadow: 0 0 8px #ff00aa;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.now-meta {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 10px;
		color: #bae6fd;
		flex-wrap: wrap;
		justify-content: center;
	}

	.meta-artist { color: #fde047; font-weight: 800; }
	.meta-bpm {
		background: rgba(0, 255, 255, 0.16);
		border: 1px solid rgba(0, 255, 255, 0.45);
		padding: 0 4px;
		color: #00ffff;
		font-family: monospace;
	}

	.fft-canvas {
		width: 100%;
		max-width: 280px;
		height: 52px;
		border: 1px solid #334155;
		background: #070511;
	}

	.transport-row {
		display: flex;
		gap: 5px;
		flex-wrap: wrap;
		justify-content: center;
	}

	.club-btn {
		padding: 3px 9px;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 800;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.club-btn.primary { background: #1e3a8a; color: #fef08a; }
	.club-btn.active-cyan { background: #0e7490; color: #ffffff; }
	.club-btn:disabled { opacity: 0.45; cursor: not-allowed; }

	/* MIXER + PADS */
	.fx-grid {
		display: grid;
		grid-template-columns: 1fr 1.35fr;
		gap: 7px;
	}

	.mixer-box {
		background: #141224;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 7px 9px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 8px;
	}

	.slider-row {
		display: flex;
		align-items: center;
		gap: 6px;
		color: #e2e8f0;
		font-size: 10px;
		font-weight: 800;
	}

	.sl-label { width: 44px; color: #00ffff; }
	.slider-row input[type='range'] { flex: 1; accent-color: #ff00aa; }

	.mini-reset {
		min-width: 62px;
		font-family: monospace;
		font-size: 9.5px;
		font-weight: 800;
		background: #0f172a;
		color: #fde047;
		border: 1px solid #475569;
		padding: 2px 4px;
		cursor: pointer;
	}

	.pads-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 5px;
	}

	.pad-btn {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1px;
		padding: 6px 4px;
		background: #111827;
		color: #f8fafc;
		border: 2px solid var(--pad-color);
		box-shadow: inset 0 0 8px rgba(0, 0, 0, 0.7);
		cursor: pointer;
		font-family: inherit;
	}

	.pad-btn.flashing {
		background: var(--pad-color);
		color: #000000;
		box-shadow: 0 0 18px var(--pad-color);
		transform: translateY(1px);
	}

	.pad-key {
		position: absolute;
		top: 2px;
		left: 4px;
		font-size: 8px;
		font-family: monospace;
		opacity: 0.7;
	}

	.pad-ico { font-size: 14px; line-height: 1.1; }
	.pad-lbl { font-size: 9px; font-weight: 900; white-space: nowrap; }

	/* SHOWSTOPPER */
	.showstopper-row {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}

	.neon-drop-btn,
	.hype-btn,
	.tip-dj-btn {
		flex: 1 1 150px;
		padding: 6px 10px;
		font-family: inherit;
		font-size: 11px;
		font-weight: 900;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.neon-drop-btn { background: linear-gradient(90deg, #a21caf, #db2777); color: #fef08a; }
	.neon-drop-btn.is-live { background: #ca8a04; color: #000000; }
	.hype-btn { background: #0e7490; color: #ffffff; }
	.tip-dj-btn { background: #15803d; color: #fef08a; }

	.neon-drop-btn:disabled,
	.hype-btn:disabled,
	.tip-dj-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	/* QUEUE */
	.queue-strip {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 7px;
		background: #0f172a;
		border: 1px solid #334155;
		font-size: 10px;
		color: #e2e8f0;
		flex-wrap: wrap;
	}

	.q-lbl { font-weight: 900; color: #00ffff; white-space: nowrap; }
	.q-empty { color: #64748b; font-style: italic; }
	.q-items { display: flex; gap: 5px; flex-wrap: wrap; }
	.q-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		background: #1e293b;
		border: 1px solid #64748b;
		padding: 1px 5px;
		font-weight: 700;
	}
	.q-name { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.q-rm {
		background: transparent;
		border: 0;
		color: #fca5a5;
		cursor: pointer;
		font-weight: 900;
		padding: 0 2px;
	}

	/* GENRES + CRATE */
	.genre-row {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}

	.genre-btn {
		padding: 2px 7px;
		font-family: inherit;
		font-size: 10px;
		font-weight: 800;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.genre-btn.active {
		background: #1e1b4b;
		color: #fef08a;
	}

	.crate-list {
		max-height: 190px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 5px;
		background: #0d101b;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.crate-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 5px 7px;
		background: #171c2e;
		border: 1px solid #2e3654;
		color: #e2e8f0;
	}

	.crate-row.active-track {
		border-color: #00ffff;
		background: #11243a;
	}

	.crate-left {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
		flex: 1;
	}

	.crate-genre {
		font-size: 9px;
		font-weight: 900;
		background: #312e81;
		color: #fde047;
		padding: 2px 5px;
		white-space: nowrap;
	}

	.crate-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.crate-title {
		font-size: 11px;
		font-weight: 800;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.crate-sub {
		font-size: 9.5px;
		color: #94a3b8;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.crate-right {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
	}

	.crate-bpm {
		font-size: 9.5px;
		font-family: monospace;
		color: #00ffff;
	}

	.crate-q-btn,
	.crate-drop-btn {
		padding: 3px 6px;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: 900;
		border-top: 1px solid #ffffff;
		border-left: 1px solid #ffffff;
		border-right: 1px solid #404040;
		border-bottom: 1px solid #404040;
		cursor: pointer;
	}

	.crate-q-btn { background: #334155; color: #f8fafc; }
	.crate-drop-btn { background: #d4d0c8; color: #000000; }
	.crate-q-btn:disabled { opacity: 0.4; cursor: not-allowed; }

	.stream-live-pill {
		background: rgba(255, 42, 133, 0.35);
		border-color: #ff2a85;
		color: #fde047;
		max-width: 240px;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.link-dj-box {
		background: #0d0720;
		border: 1.5px solid #00e5ff;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 5px;
		border-radius: 3px;
	}

	.link-dj-row {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-wrap: wrap;
	}

	.link-dj-lbl {
		font-size: 9.5px;
		font-weight: 900;
		color: #00f0ff;
		white-space: nowrap;
	}

	.link-dj-input {
		flex: 1;
		min-width: 180px;
		background: #050311;
		color: #f8fafc;
		border: 1px inset #64748b;
		padding: 4px 7px;
		font-size: 11px;
		font-family: inherit;
	}

	.link-btn {
		padding: 4px 8px;
		font-size: 10px;
		font-weight: 900;
		border: 1px solid #ffffff;
		cursor: pointer;
		white-space: nowrap;
	}

	.link-btn.play {
		background: #ff2a85;
		color: #ffffff;
	}

	.link-btn.queue {
		background: #0e7490;
		color: #ffffff;
	}

	.link-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.link-dj-err {
		color: #fca5a5;
		font-size: 10px;
		font-weight: bold;
	}

	.link-queue-list,
	.recent-drops-row {
		display: flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}

	.lq-hdr {
		font-size: 9px;
		font-weight: 900;
		color: #93c5fd;
		white-space: nowrap;
	}

	.lq-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		background: #1e1b38;
		border: 1px solid #a855f7;
		color: #f5f3ff;
		font-size: 9.5px;
		padding: 1px 5px;
		border-radius: 3px;
		max-width: 220px;
	}

	.lq-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 120px;
	}

	.lq-by {
		color: #94a3b8;
		font-size: 8.5px;
	}

	.recent-chip {
		background: #111827;
		border: 1px solid #475569;
		color: #e2e8f0;
		font-size: 9.5px;
		padding: 2px 6px;
		border-radius: 999px;
		cursor: pointer;
		max-width: 160px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.recent-chip:hover {
		border-color: #00f0ff;
		color: #00f0ff;
	}

	@container mmo (max-width: 640px) {
		.fx-grid {
			grid-template-columns: 1fr;
		}
		.on-air-pill {
			display: none;
		}
		.vinyl-platter {
			width: 58px;
			height: 58px;
		}
		.vinyl-grooves {
			width: 40px;
			height: 40px;
		}
		.crate-bpm {
			display: none;
		}
	}
</style>
