<script lang="ts">
	import { onDestroy, setContext, type Snippet } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		CASINO_FX_CONTEXT_KEY,
		CASINO_TABLES,
		type CasinoFxContext,
		type CasinoGameId,
		type CasinoMood
	} from './casinoTypes';

	interface Props {
		activeGame: CasinoGameId;
		chips: number;
		selectedWager: number;
		roundLocked?: boolean;
		showChipRack?: boolean;
		onSelectWager: (wager: number) => void;
		onSwitchGame: (game: CasinoGameId) => void;
		onClose: () => void;
		children?: Snippet;
	}

	let {
		activeGame,
		chips,
		selectedWager,
		roundLocked = false,
		showChipRack = true,
		onSelectWager,
		onSwitchGame,
		onClose,
		children
	}: Props = $props();

	let mood = $state<CasinoMood>('idle');
	let sfxMuted = $state(false);
	let shakePower = $state(0);
	let shakeOffset = $state({ x: 0, y: 0 });
	let pressedChip = $state<number | null>(null);

	// Smooth rolling odometer balance + delta popups
	let displayChips = $state(0);
	let prevChips = 0;
	let hasInitializedChips = false;
	let odometerRaf: number | null = null;
	let deltaPops = $state<Array<{ id: number; amount: number }>>([]);
	let nextDeltaId = 1;

	// Kinetic splash banner state
	let splashBanner = $state<{
		id: number;
		kind: 'win' | 'jackpot' | 'loss';
		headline: string;
		subline: string;
	} | null>(null);
	let splashTimer: number | null = null;
	let moodResetTimer: number | null = null;

	// FX Canvas particle system (gold coins, confetti, shockwaves)
	let stageEl = $state<HTMLDivElement | null>(null);
	let fxCanvas = $state<HTMLCanvasElement | null>(null);
	let fxRaf: number | null = null;

	interface FxParticle {
		kind: 'coin' | 'confetti' | 'ring';
		x: number;
		y: number;
		vx: number;
		vy: number;
		size: number;
		rot: number;
		vRot: number;
		color: string;
		life: number;
		maxLife: number;
	}
	let particles: FxParticle[] = [];

	const currentMeta = $derived(CASINO_TABLES.find((t) => t.id === activeGame) || CASINO_TABLES[0]);

	// Reset mood cleanly when switching tables
	$effect(() => {
		activeGame;
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = 'idle';
	});

	// Odometer animation + floating +/- delta popups whenever chips changes
	$effect(() => {
		const target = Math.max(0, Math.round(chips));
		if (!hasInitializedChips) {
			hasInitializedChips = true;
			prevChips = target;
			displayChips = target;
			return;
		}
		const diff = target - prevChips;
		prevChips = target;
		if (diff !== 0) {
			const popId = nextDeltaId++;
			deltaPops = [...deltaPops.slice(-3), { id: popId, amount: diff }];
			window.setTimeout(() => {
				deltaPops = deltaPops.filter((d) => d.id !== popId);
			}, 1150);
		}

		const startVal = displayChips;
		if (startVal === target) return;
		if (odometerRaf) cancelAnimationFrame(odometerRaf);
		const startTs = performance.now();
		const dur = 360;
		const tick = (now: number) => {
			const p = Math.min(1, (now - startTs) / dur);
			const ease = 1 - Math.pow(1 - p, 3);
			displayChips = Math.round(startVal + (target - startVal) * ease);
			if (p < 1) {
				odometerRaf = requestAnimationFrame(tick);
			} else {
				odometerRaf = null;
				displayChips = target;
			}
		};
		odometerRaf = requestAnimationFrame(tick);
	});

	function ensureFxLoop() {
		if (fxRaf !== null || typeof window === 'undefined') return;
		let lastTs = performance.now();

		const loop = (now: number) => {
			const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
			lastTs = now;

			// Screen shake decay
			if (shakePower > 0.25) {
				shakeOffset = {
					x: (Math.random() - 0.5) * shakePower * 2,
					y: (Math.random() - 0.5) * shakePower * 2
				};
				shakePower *= Math.pow(0.06, dt);
			} else if (shakePower > 0) {
				shakePower = 0;
				shakeOffset = { x: 0, y: 0 };
			}

			// Render particles on HiDPI overlay canvas
			if (fxCanvas && stageEl) {
				const dpr = Math.min(2, window.devicePixelRatio || 1);
				const rect = stageEl.getBoundingClientRect();
				const w = Math.max(100, Math.floor(rect.width));
				const h = Math.max(100, Math.floor(rect.height));
				if (fxCanvas.width !== Math.floor(w * dpr) || fxCanvas.height !== Math.floor(h * dpr)) {
					fxCanvas.width = Math.floor(w * dpr);
					fxCanvas.height = Math.floor(h * dpr);
				}
				const ctx = fxCanvas.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, w, h);

					const next: FxParticle[] = [];
					for (const pt of particles) {
						pt.life += dt;
						if (pt.life >= pt.maxLife) continue;
						const t = pt.life / pt.maxLife;
						const alpha = Math.max(0, 1 - Math.pow(t, 1.8));

						if (pt.kind === 'ring') {
							pt.size += pt.vx * dt;
							ctx.save();
							ctx.globalAlpha = alpha * 0.85;
							ctx.strokeStyle = pt.color;
							ctx.lineWidth = Math.max(1.5, 6 * (1 - t));
							ctx.beginPath();
							ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2);
							ctx.stroke();
							ctx.restore();
						} else if (pt.kind === 'coin') {
							pt.vy += 880 * dt;
							pt.x += pt.vx * dt;
							pt.y += pt.vy * dt;
							pt.rot += pt.vRot * dt;
							const spinScale = Math.max(0.22, Math.abs(Math.cos(pt.rot)));

							ctx.save();
							ctx.globalAlpha = alpha;
							ctx.translate(pt.x, pt.y);
							ctx.scale(spinScale, 1);
							// Gold rim
							ctx.fillStyle = '#f59e0b';
							ctx.beginPath();
							ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
							ctx.fill();
							// Inner gleam
							ctx.fillStyle = '#fef08a';
							ctx.beginPath();
							ctx.arc(0, 0, pt.size * 0.72, 0, Math.PI * 2);
							ctx.fill();
							ctx.fillStyle = '#b45309';
							ctx.font = `bold ${Math.round(pt.size * 1.1)}px monospace`;
							ctx.textAlign = 'center';
							ctx.textBaseline = 'middle';
							ctx.fillText('$', 0, 0.5);
							ctx.restore();
						} else {
							pt.vy += 520 * dt;
							pt.vx *= 0.992;
							pt.x += pt.vx * dt;
							pt.y += pt.vy * dt;
							pt.rot += pt.vRot * dt;

							ctx.save();
							ctx.globalAlpha = alpha;
							ctx.translate(pt.x, pt.y);
							ctx.rotate(pt.rot);
							ctx.fillStyle = pt.color;
							ctx.fillRect(-pt.size * 0.6, -pt.size * 0.35, pt.size * 1.2, pt.size * 0.7);
							ctx.restore();
						}
						next.push(pt);
					}
					particles = next;
				}
			}

			if (particles.length > 0 || shakePower > 0) {
				fxRaf = requestAnimationFrame(loop);
			} else {
				fxRaf = null;
			}
		};

		fxRaf = requestAnimationFrame(loop);
	}

	function showSplash(kind: 'win' | 'jackpot' | 'loss', headline: string, subline: string, holdMs = 1750) {
		if (splashTimer) clearTimeout(splashTimer);
		splashBanner = { id: Date.now(), kind, headline, subline };
		splashTimer = window.setTimeout(() => {
			splashBanner = null;
		}, holdMs);
	}

	function triggerShake(intensity = 8) {
		shakePower = Math.max(shakePower, intensity);
		ensureFxLoop();
	}

	function triggerWinFx(tier: 'small' | 'big' | 'jackpot', payout: number, headline?: string) {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = tier === 'jackpot' ? 'jackpot' : 'win';
		moodResetTimer = window.setTimeout(() => {
			if (mood === 'win' || mood === 'jackpot') mood = 'idle';
		}, 2400);

		const rect = stageEl?.getBoundingClientRect();
		const w = rect ? rect.width : 800;
		const h = rect ? rect.height : 520;
		const cx = w * 0.5;
		const cy = h * 0.44;

		const coinCount = tier === 'small' ? 14 : tier === 'big' ? 34 : 62;
		const confCount = tier === 'small' ? 12 : tier === 'big' ? 32 : 68;
		const colors = ['#00ffff', '#ffd700', '#ff00aa', '#00ff88', '#a855f7', '#ffffff'];

		particles.push({
			kind: 'ring',
			x: cx,
			y: cy,
			vx: tier === 'jackpot' ? 620 : 440,
			vy: 0,
			size: 18,
			rot: 0,
			vRot: 0,
			color: tier === 'jackpot' ? '#ffd700' : '#00ff88',
			life: 0,
			maxLife: 0.65
		});

		for (let i = 0; i < coinCount; i++) {
			const angle = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.9;
			const speed = 260 + Math.random() * (tier === 'jackpot' ? 460 : 320);
			particles.push({
				kind: 'coin',
				x: cx + (Math.random() - 0.5) * 120,
				y: h * 0.62 + (Math.random() - 0.5) * 40,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - 120,
				size: 7 + Math.random() * 5,
				rot: Math.random() * Math.PI * 2,
				vRot: 7 + Math.random() * 9,
				color: '#ffd700',
				life: 0,
				maxLife: 1.5 + Math.random() * 0.6
			});
		}

		for (let i = 0; i < confCount; i++) {
			const angle = Math.random() * Math.PI * 2;
			const speed = 150 + Math.random() * 380;
			particles.push({
				kind: 'confetti',
				x: cx + (Math.random() - 0.5) * 80,
				y: cy + (Math.random() - 0.5) * 40,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - 160,
				size: 6 + Math.random() * 6,
				rot: Math.random() * Math.PI * 2,
				vRot: (Math.random() - 0.5) * 14,
				color: colors[i % colors.length],
				life: 0,
				maxLife: 1.4 + Math.random() * 0.8
			});
		}

		if (tier !== 'small') {
			triggerShake(tier === 'jackpot' ? 11 : 6);
		}
		if (tier === 'big' || tier === 'jackpot') {
			showSplash(
				tier === 'jackpot' ? 'jackpot' : 'win',
				headline || (tier === 'jackpot' ? 'MEGA JACKPOT!' : 'BIG WIN!'),
				`+${payout.toLocaleString()} $UWU`,
				tier === 'jackpot' ? 2300 : 1700
			);
		}
		ensureFxLoop();
	}

	function triggerLossFx(headline = 'BUSTED!') {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = 'loss';
		moodResetTimer = window.setTimeout(() => {
			if (mood === 'loss') mood = 'idle';
		}, 1600);

		const rect = stageEl?.getBoundingClientRect();
		const w = rect ? rect.width : 800;
		const h = rect ? rect.height : 520;
		particles.push({
			kind: 'ring',
			x: w * 0.5,
			y: h * 0.45,
			vx: 500,
			vy: 0,
			size: 20,
			rot: 0,
			vRot: 0,
			color: '#ff2e55',
			life: 0,
			maxLife: 0.55
		});
		triggerShake(10);
		showSplash('loss', headline, 'HOUSE COLLECTS', 1350);
		ensureFxLoop();
	}

	function setMood(nextMood: CasinoMood) {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = nextMood;
	}

	setContext<CasinoFxContext>(CASINO_FX_CONTEXT_KEY, {
		triggerWinFx,
		triggerLossFx,
		triggerShake,
		setMood
	});

	const CHIP_DENOMS = [
		{ value: 50, color: '#2563eb', rim: '#93c5fd', label: '50' },
		{ value: 100, color: '#dc2626', rim: '#fca5a5', label: '100' },
		{ value: 250, color: '#059669', rim: '#6ee7b7', label: '250' },
		{ value: 500, color: '#d97706', rim: '#fde68a', label: '500' },
		{ value: 1000, color: '#7c3aed', rim: '#ddd6fe', label: '1K' }
	];

	function pickWager(val: number) {
		if (roundLocked) return;
		const clamped = Math.max(10, Math.min(5000, Math.round(val)));
		pressedChip = clamped;
		window.setTimeout(() => {
			if (pressedChip === clamped) pressedChip = null;
		}, 200);
		casinoAudio.playChipClack(clamped >= 500 ? 3 : 1);
		onSelectWager(clamped);
	}

	function toggleSfxMute() {
		sfxMuted = !sfxMuted;
		casinoAudio.setMuted(sfxMuted);
		if (!sfxMuted) casinoAudio.playChipClack(1);
	}

	const topBulbs = Array.from({ length: 24 }, (_, i) => i);

	onDestroy(() => {
		if (fxRaf !== null) cancelAnimationFrame(fxRaf);
		if (odometerRaf !== null) cancelAnimationFrame(odometerRaf);
		if (splashTimer) clearTimeout(splashTimer);
		if (moodResetTimer) clearTimeout(moodResetTimer);
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="casino-backdrop"
	onclick={(e) => {
		e.stopPropagation();
		if (e.target === e.currentTarget && !roundLocked) onClose();
	}}
>
	<div
		bind:this={stageEl}
		class="casino-cabinet mood-{mood}"
		style="transform: translate3d({shakeOffset.x}px, {shakeOffset.y}px, 0);"
		onclick={(e) => e.stopPropagation()}
	>
		<!-- Classic Windows 98 Title Bar -->
		<div class="win98-title-bar casino-title-bar">
			<div class="title-left">
				<span class="title-icon">{currentMeta.icon}</span>
				<span class="win98-title-txt">{currentMeta.title}</span>
				<span class="title-badge-sep">—</span>
				<span class="title-rule-tag">{currentMeta.badge}</span>
			</div>
			<div class="title-actions">
				<button
					type="button"
					class="win98-title-btn {sfxMuted ? 'muted' : ''}"
					title={sfxMuted ? 'Unmute Casino SFX' : 'Mute Casino SFX'}
					onclick={toggleSfxMute}
				>
					{sfxMuted ? '🔇' : '🔊'}
				</button>
				<button
					type="button"
					class="win98-title-btn close-x"
					title="Stand up from table (ESC)"
					onclick={onClose}
				>
					✕
				</button>
			</div>
		</div>

		<!-- Recessed Pixel Marquee LED Crown -->
		<div class="marquee-rail" aria-hidden="true">
			{#each topBulbs as b}
				<span class="led-bulb {b % 2 === 0 ? 'even' : 'odd'}" style="--idx: {b};"></span>
			{/each}
		</div>

		<!-- Single-Row Win98 Table Switcher + Sunken LCD Bankroll -->
		<header class="win98-toolbar">
			<nav class="table-hop-nav" aria-label="Switch Casino Table">
				{#each CASINO_TABLES as t}
					<button
						type="button"
						class="win98-tab-btn {activeGame === t.id ? 'active' : ''}"
						disabled={roundLocked && activeGame !== t.id}
						title={roundLocked && activeGame !== t.id ? 'Finish current round first' : t.title}
						onclick={() => {
							if (roundLocked || activeGame === t.id) return;
							casinoAudio.playChipClack(1);
							onSwitchGame(t.id);
						}}
					>
						<span>{t.icon}</span>
						<span class="hop-label">{t.shortName}</span>
					</button>
				{/each}
			</nav>

			<div class="bankroll-cluster">
				<div class="odometer-lcd" title="Your $UWU Casino Bankroll">
					<span class="coin-dot">🪙</span>
					<span class="odometer-val">{displayChips.toLocaleString()}</span>
					<span class="odometer-unit">$UWU</span>
					{#each deltaPops as pop (pop.id)}
						<span class="delta-pop {pop.amount >= 0 ? 'pos' : 'neg'}">
							{pop.amount >= 0 ? `+${pop.amount.toLocaleString()}` : pop.amount.toLocaleString()}
						</span>
					{/each}
				</div>
				<button
					type="button"
					class="standup-win98-btn"
					title="Stand up (ESC)"
					onclick={onClose}
				>
					Stand Up [ESC]
				</button>
			</div>
		</header>

		<!-- Main Game Stage Slot -->
		<main class="stage-body">
			{@render children?.()}
		</main>

		<!-- Compact Win98 Clay Poker Chip Rack Footer -->
		{#if showChipRack}
			<footer class="chip-rack-footer {roundLocked ? 'locked' : ''}">
				<div class="wager-lcd">
					<span class="wager-cap">BET:</span>
					<strong class="wager-num">{selectedWager.toLocaleString()} $UWU</strong>
				</div>

				<div class="poker-chips-row">
					{#each CHIP_DENOMS as chip}
						<button
							type="button"
							class="clay-chip {selectedWager === chip.value ? 'selected' : ''} {pressedChip === chip.value ? 'bouncing' : ''}"
							style="--chip-bg: {chip.color}; --chip-rim: {chip.rim};"
							disabled={roundLocked}
							onclick={() => pickWager(chip.value)}
						>
							<span class="chip-inner">{chip.label}</span>
						</button>
					{/each}
				</div>

				<div class="quick-mults">
					<button
						type="button"
						class="q-mult-btn"
						disabled={roundLocked}
						onclick={() => pickWager(Math.max(10, Math.floor(selectedWager / 2)))}
					>
						½×
					</button>
					<button
						type="button"
						class="q-mult-btn"
						disabled={roundLocked}
						onclick={() => pickWager(Math.min(5000, Math.max(10, chips), selectedWager * 2))}
					>
						2×
					</button>
					<button
						type="button"
						class="q-mult-btn max"
						disabled={roundLocked}
						onclick={() => pickWager(Math.min(5000, Math.max(10, chips)))}
					>
						MAX
					</button>
				</div>
			</footer>
		{/if}

		<!-- Full-Stage 60FPS Particle FX Overlay -->
		<canvas bind:this={fxCanvas} class="fx-overlay-canvas"></canvas>

		<!-- Kinetic Splash Banner -->
		{#if splashBanner}
			{#key splashBanner.id}
				<div class="kinetic-splash kind-{splashBanner.kind}">
					<div class="splash-headline">{splashBanner.headline}</div>
					<div class="splash-subline">{splashBanner.subline}</div>
				</div>
			{/key}
		{/if}
	</div>
</div>

<style>
	.casino-backdrop {
		position: absolute;
		inset: 0;
		z-index: 45;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 6px;
		background: rgba(4, 6, 18, 0.72);
		backdrop-filter: blur(2px);
		animation: backdropFadeIn 140ms ease-out;
	}

	@keyframes backdropFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	/* Authentic Windows 98 Window Chrome */
	.casino-cabinet {
		position: relative;
		width: min(820px, 98%);
		max-height: 97%;
		display: flex;
		flex-direction: column;
		border-radius: 0;
		background: #c0c0c0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		box-shadow:
			0 0 0 1px #000000,
			8px 10px 28px rgba(0, 0, 0, 0.85);
		overflow: hidden;
		color: #000000;
		will-change: transform;
		transition: box-shadow 180ms ease;
	}

	.casino-cabinet.mood-active {
		box-shadow:
			0 0 0 1px #000000,
			0 0 28px rgba(0, 229, 255, 0.45),
			8px 10px 28px rgba(0, 0, 0, 0.85);
	}

	.casino-cabinet.mood-tension {
		box-shadow:
			0 0 0 1px #000000,
			0 0 38px rgba(255, 23, 68, 0.7),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	.casino-cabinet.mood-win {
		box-shadow:
			0 0 0 1px #000000,
			0 0 38px rgba(0, 230, 118, 0.65),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	.casino-cabinet.mood-jackpot {
		box-shadow:
			0 0 0 1px #000000,
			0 0 54px rgba(255, 215, 0, 0.85),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	.casino-cabinet.mood-loss {
		box-shadow:
			0 0 0 1px #000000,
			0 0 32px rgba(213, 0, 0, 0.65),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	/* Classic Win98 Title Bar */
	.casino-title-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 3px 6px;
		background: linear-gradient(90deg, #000080 0%, #1084d0 100%);
		color: #ffffff;
		flex-shrink: 0;
		user-select: none;
	}

	.mood-tension .casino-title-bar,
	.mood-loss .casino-title-bar {
		background: linear-gradient(90deg, #7f0000 0%, #d32f2f 100%);
	}

	.mood-jackpot .casino-title-bar {
		background: linear-gradient(90deg, #7c2d12 0%, #ca8a04 100%);
	}

	.mood-win .casino-title-bar {
		background: linear-gradient(90deg, #004d40 0%, #00897b 100%);
	}

	.title-left {
		display: flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
	}

	.title-icon {
		font-size: 13px;
		line-height: 1;
	}

	.win98-title-txt {
		font-size: 11.5px;
		font-weight: bold;
		letter-spacing: 0.02em;
		color: #ffffff;
	}

	.title-badge-sep {
		opacity: 0.6;
		font-size: 10px;
	}

	.title-rule-tag {
		font-size: 10px;
		font-weight: bold;
		color: #ffff80;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.title-actions {
		display: flex;
		align-items: center;
		gap: 3px;
		flex-shrink: 0;
	}

	.win98-title-btn {
		width: 20px;
		height: 18px;
		padding: 0;
		background: #c0c0c0;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		border-radius: 0;
		font-size: 10px;
		font-weight: bold;
		line-height: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}

	.win98-title-btn:active {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.win98-title-btn.muted {
		color: #b71c1c;
	}

	/* Sunken Pixel Marquee Strip */
	.marquee-rail {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin: 4px 6px 0;
		padding: 3px 8px;
		background: #0a0714;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		flex-shrink: 0;
	}

	.led-bulb {
		width: 6px;
		height: 6px;
		border-radius: 0;
		background: #ffd166;
		box-shadow: 0 0 5px #fbbf24;
		opacity: 0.42;
		animation: bulbChase 1.2s infinite ease-in-out;
		animation-delay: calc(var(--idx) * 0.05s);
	}

	.mood-active .led-bulb {
		background: #00e5ff;
		box-shadow: 0 0 7px #00e5ff;
		animation-duration: 0.65s;
	}

	.mood-tension .led-bulb {
		background: #ff1744;
		box-shadow: 0 0 10px #ff1744;
		animation-duration: 0.25s;
	}

	.mood-win .led-bulb,
	.mood-jackpot .led-bulb {
		background: #ffea00;
		box-shadow: 0 0 10px #ffea00;
		animation: jackpotStrobe 0.32s infinite alternate;
		animation-delay: calc(var(--idx) * 0.03s);
	}

	.mood-loss .led-bulb {
		background: #ef4444;
		box-shadow: 0 0 5px #991b1b;
		animation-duration: 1.6s;
	}

	@keyframes bulbChase {
		0%, 100% {
			opacity: 0.28;
		}
		50% {
			opacity: 1;
		}
	}

	@keyframes jackpotStrobe {
		0% {
			opacity: 0.45;
			background: #ffea00;
		}
		50% {
			opacity: 1;
			background: #00e5ff;
		}
		100% {
			opacity: 1;
			background: #ff4081;
		}
	}

	/* Single-Row Win98 Table Switcher + Bankroll LCD */
	.win98-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 5px 6px 2px;
		background: #c0c0c0;
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.table-hop-nav {
		display: flex;
		align-items: center;
		gap: 3px;
	}

	.win98-tab-btn {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 3px 7px;
		border-radius: 0;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 11px;
		font-weight: bold;
		cursor: pointer;
	}

	.win98-tab-btn:hover:not(:disabled):not(.active) {
		background: #e4e0d8;
	}

	.win98-tab-btn.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.win98-tab-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.bankroll-cluster {
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.odometer-lcd {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		background: #050a18;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 2px 8px;
	}

	.odometer-val {
		font-family: 'Courier New', monospace;
		font-size: 13px;
		font-weight: 900;
		color: #00ff88;
		font-variant-numeric: tabular-nums;
	}

	.odometer-unit {
		font-size: 9.5px;
		font-weight: 800;
		color: #ffd700;
	}

	.delta-pop {
		position: absolute;
		right: 6px;
		bottom: -15px;
		font-family: 'Courier New', monospace;
		font-size: 11.5px;
		font-weight: 900;
		pointer-events: none;
		animation: deltaFloat 1.1s ease-out forwards;
		text-shadow: 0 2px 4px #000;
		z-index: 20;
	}

	.delta-pop.pos {
		color: #00ff88;
	}

	.delta-pop.neg {
		color: #ff5252;
	}

	@keyframes deltaFloat {
		0% {
			opacity: 0;
			transform: translateY(-4px) scale(0.85);
		}
		20% {
			opacity: 1;
			transform: translateY(4px) scale(1.08);
		}
		100% {
			opacity: 0;
			transform: translateY(16px) scale(0.95);
		}
	}

	.standup-win98-btn {
		background: #d4d0c8;
		color: #8b0000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		border-radius: 0;
		padding: 3px 7px;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: bold;
		cursor: pointer;
	}

	.standup-win98-btn:hover {
		background: #ffebee;
	}

	.standup-win98-btn:active {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	/* Body */
	.stage-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 5px 6px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	/* Compact Win98 Clay Poker Chip Rack Footer */
	.chip-rack-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 4px 8px;
		background: #c0c0c0;
		border-top: 2px groove #ffffff;
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.chip-rack-footer.locked {
		opacity: 0.6;
	}

	.wager-lcd {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 3px 8px;
	}

	.wager-cap {
		font-size: 9.5px;
		font-weight: bold;
		color: #94a3b8;
	}

	.wager-num {
		font-family: 'Courier New', monospace;
		font-size: 12px;
		font-weight: 900;
		color: #ffd700;
	}

	.poker-chips-row {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.clay-chip {
		position: relative;
		width: 32px;
		height: 32px;
		border-radius: 50%;
		border: 3px dashed var(--chip-rim);
		background: radial-gradient(circle at 32% 30%, rgba(255, 255, 255, 0.35), transparent 55%),
			var(--chip-bg);
		color: #ffffff;
		font-family: 'Courier New', monospace;
		font-size: 9.5px;
		font-weight: 900;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow:
			0 3px 0 rgba(0, 0, 0, 0.72),
			0 4px 8px rgba(0, 0, 0, 0.45),
			inset 0 0 0 1.5px rgba(0, 0, 0, 0.35);
		transition: transform 110ms ease, box-shadow 110ms ease;
	}

	.clay-chip:hover:not(:disabled) {
		transform: translateY(-2px) scale(1.06);
	}

	.clay-chip.selected {
		transform: translateY(-3px) scale(1.1);
		box-shadow:
			0 4px 0 rgba(0, 0, 0, 0.8),
			0 0 12px #ffd700,
			inset 0 0 0 2px #fde047;
	}

	.clay-chip.bouncing {
		animation: chipDrop 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	@keyframes chipDrop {
		0% {
			transform: translateY(-7px) scale(1.14);
		}
		60% {
			transform: translateY(2px) scale(0.95);
		}
		100% {
			transform: translateY(-3px) scale(1.1);
		}
	}

	.clay-chip:disabled {
		cursor: not-allowed;
	}

	.chip-inner {
		background: rgba(0, 0, 0, 0.45);
		border: 1px solid rgba(255, 255, 255, 0.35);
		border-radius: 50%;
		width: 20px;
		height: 20px;
		display: flex;
		align-items: center;
		justify-content: center;
		text-shadow: 0 1px 2px #000;
	}

	.quick-mults {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.q-mult-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		border-radius: 0;
		font-family: inherit;
		font-size: 11px;
		font-weight: bold;
		padding: 3px 8px;
		cursor: pointer;
	}

	.q-mult-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.q-mult-btn.max {
		background: #000080;
		color: #ffff00;
	}

	.q-mult-btn:disabled {
		cursor: not-allowed;
		opacity: 0.45;
	}

	/* FX Overlay Canvas & Retro Splash Plaque */
	.fx-overlay-canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		z-index: 30;
	}

	.kinetic-splash {
		position: absolute;
		left: 50%;
		top: 46%;
		transform: translate(-50%, -50%);
		z-index: 32;
		pointer-events: none;
		text-align: center;
		padding: 10px 22px;
		border-radius: 0;
		animation: splashPop 1.6s cubic-bezier(0.22, 1, 0.36, 1) forwards;
	}

	.kinetic-splash.kind-win {
		background: #064e3b;
		border: 3px ridge #00ff88;
		box-shadow: 4px 4px 0 #000000, 0 0 28px rgba(0, 255, 136, 0.7);
	}

	.kinetic-splash.kind-jackpot {
		background: #78350f;
		border: 3px ridge #ffd700;
		box-shadow: 4px 4px 0 #000000, 0 0 42px rgba(255, 215, 0, 0.9);
	}

	.kinetic-splash.kind-loss {
		background: #7f1d1d;
		border: 3px ridge #ff5252;
		box-shadow: 4px 4px 0 #000000, 0 0 28px rgba(255, 23, 68, 0.75);
	}

	.splash-headline {
		font-size: 21px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #ffffff;
		text-shadow: 2px 2px 0 #000000;
	}

	.splash-subline {
		font-family: 'Courier New', monospace;
		font-size: 14px;
		font-weight: 900;
		color: #ffff00;
		margin-top: 2px;
	}

	@keyframes splashPop {
		0% {
			opacity: 0;
			transform: translate(-50%, -50%) scale(0.55);
		}
		15% {
			opacity: 1;
			transform: translate(-50%, -50%) scale(1.08);
		}
		26% {
			transform: translate(-50%, -50%) scale(1);
		}
		80% {
			opacity: 1;
			transform: translate(-50%, -52%) scale(1);
		}
		100% {
			opacity: 0;
			transform: translate(-50%, -62%) scale(0.95);
		}
	}

	@media (max-width: 720px) {
		.hop-label,
		.title-rule-tag,
		.title-badge-sep {
			display: none;
		}
		.clay-chip {
			width: 28px;
			height: 28px;
			font-size: 8.5px;
		}
		.chip-inner {
			width: 17px;
			height: 17px;
		}
	}
</style>
