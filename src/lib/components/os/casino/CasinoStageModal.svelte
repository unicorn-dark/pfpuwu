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
		<!-- Marquee Chasing LED Bulb Crown -->
		<div class="marquee-rail top" aria-hidden="true">
			{#each topBulbs as b}
				<span class="led-bulb {b % 2 === 0 ? 'even' : 'odd'}" style="--idx: {b};"></span>
			{/each}
		</div>

		<!-- Stage Header -->
		<header class="stage-header">
			<div class="title-cluster">
				<span class="game-emblem">{currentMeta.icon}</span>
				<div class="title-texts">
					<h2>{currentMeta.title}</h2>
					<span class="rule-badge">{currentMeta.badge}</span>
				</div>
			</div>

			<nav class="table-hop-nav" aria-label="Switch Casino Table">
				{#each CASINO_TABLES as t}
					<button
						type="button"
						class="hop-pill {activeGame === t.id ? 'active' : ''}"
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
				<div class="odometer-pill" title="Your $UWU Casino Bankroll">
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
					class="stage-icon-btn {sfxMuted ? 'muted' : ''}"
					title={sfxMuted ? 'Unmute Casino SFX' : 'Mute Casino SFX'}
					onclick={toggleSfxMute}
				>
					{sfxMuted ? '🔇' : '🔊'}
				</button>

				<button
					type="button"
					class="standup-btn"
					title="Stand up from table (ESC)"
					onclick={onClose}
				>
					<span>ESC</span>
					<span>Stand Up</span>
				</button>
			</div>
		</header>

		<!-- Main Game Stage Slot -->
		<main class="stage-body">
			{@render children?.()}
		</main>

		<!-- Shared Tactile Clay Poker Chip Rack -->
		{#if showChipRack}
			<footer class="chip-rack-footer {roundLocked ? 'locked' : ''}">
				<div class="wager-readout">
					<span class="wager-cap">BET WAGER</span>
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

		<!-- Bottom Marquee Strip -->
		<div class="marquee-rail bottom" aria-hidden="true">
			{#each topBulbs as b}
				<span class="led-bulb {b % 2 === 1 ? 'even' : 'odd'}" style="--idx: {b};"></span>
			{/each}
		</div>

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
		padding: 10px;
		background: radial-gradient(circle at 50% 42%, rgba(16, 10, 36, 0.78), rgba(4, 4, 12, 0.9));
		backdrop-filter: blur(5px);
		animation: backdropFadeIn 180ms ease-out;
	}

	@keyframes backdropFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.casino-cabinet {
		position: relative;
		width: min(880px, 98%);
		max-height: 95%;
		display: flex;
		flex-direction: column;
		border-radius: 14px;
		background: linear-gradient(180deg, #161326 0%, #0b0a16 100%);
		border: 2px solid #c99a3c;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.88),
			0 0 36px rgba(255, 200, 70, 0.22),
			inset 0 1px 0 rgba(255, 238, 170, 0.28);
		overflow: hidden;
		color: #f8fafc;
		transition: box-shadow 220ms ease, border-color 220ms ease;
		will-change: transform;
	}

	.casino-cabinet.mood-active {
		border-color: #22d3ee;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.9),
			0 0 42px rgba(34, 211, 238, 0.34);
	}

	.casino-cabinet.mood-tension {
		border-color: #ff3b5c;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.92),
			0 0 54px rgba(255, 59, 92, 0.55);
	}

	.casino-cabinet.mood-win {
		border-color: #22c55e;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.9),
			0 0 52px rgba(34, 197, 94, 0.55);
	}

	.casino-cabinet.mood-jackpot {
		border-color: #fde047;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.92),
			0 0 70px rgba(250, 204, 21, 0.72);
	}

	.casino-cabinet.mood-loss {
		border-color: #b91c1c;
		box-shadow:
			0 24px 60px rgba(0, 0, 0, 0.92),
			0 0 40px rgba(185, 28, 28, 0.5);
	}

	/* Animated Marquee Bulbs */
	.marquee-rail {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 4px 14px;
		background: linear-gradient(90deg, #1b132b, #281b3a, #1b132b);
		border-bottom: 1px solid rgba(255, 215, 100, 0.25);
		flex-shrink: 0;
	}

	.marquee-rail.bottom {
		border-bottom: none;
		border-top: 1px solid rgba(255, 215, 100, 0.25);
	}

	.led-bulb {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #ffd166;
		box-shadow: 0 0 6px #fbbf24;
		opacity: 0.45;
		animation: bulbChase 1.4s infinite ease-in-out;
		animation-delay: calc(var(--idx) * 0.06s);
	}

	.mood-active .led-bulb {
		background: #38bdf8;
		box-shadow: 0 0 8px #0ea5e9;
		animation-duration: 0.7s;
	}

	.mood-tension .led-bulb {
		background: #ff2e55;
		box-shadow: 0 0 11px #ff2e55;
		animation-duration: 0.28s;
	}

	.mood-win .led-bulb,
	.mood-jackpot .led-bulb {
		background: #fde047;
		box-shadow: 0 0 12px #facc15;
		animation: jackpotStrobe 0.35s infinite alternate;
		animation-delay: calc(var(--idx) * 0.03s);
	}

	.mood-loss .led-bulb {
		background: #ef4444;
		box-shadow: 0 0 6px #991b1b;
		animation-duration: 1.8s;
	}

	@keyframes bulbChase {
		0%, 100% {
			opacity: 0.28;
			transform: scale(0.85);
		}
		50% {
			opacity: 1;
			transform: scale(1.2);
		}
	}

	@keyframes jackpotStrobe {
		0% {
			opacity: 0.4;
			background: #facc15;
			transform: scale(0.9);
		}
		50% {
			opacity: 1;
			background: #22d3ee;
			transform: scale(1.3);
		}
		100% {
			opacity: 1;
			background: #f472b6;
			transform: scale(1.15);
		}
	}

	/* Header */
	.stage-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 12px;
		background: linear-gradient(90deg, rgba(24, 18, 44, 0.98), rgba(14, 18, 36, 0.98));
		border-bottom: 1px solid rgba(255, 255, 255, 0.1);
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.title-cluster {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.game-emblem {
		font-size: 22px;
		filter: drop-shadow(0 0 8px rgba(255, 215, 0, 0.5));
	}

	.title-texts {
		display: flex;
		flex-direction: column;
		line-height: 1.1;
	}

	.title-texts h2 {
		margin: 0;
		font-size: 13.5px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #fef08a;
		text-shadow: 0 1px 8px rgba(250, 204, 21, 0.4);
	}

	.rule-badge {
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.05em;
		color: #94a3b8;
		margin-top: 2px;
	}

	.table-hop-nav {
		display: flex;
		align-items: center;
		gap: 4px;
		background: rgba(5, 6, 15, 0.65);
		padding: 3px;
		border-radius: 999px;
		border: 1px solid rgba(255, 255, 255, 0.1);
	}

	.hop-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 4px 8px;
		border-radius: 999px;
		border: none;
		background: transparent;
		color: #cbd5e1;
		font-size: 11px;
		font-weight: 700;
		cursor: pointer;
		font-family: inherit;
		transition: background 140ms ease, color 140ms ease, transform 100ms ease;
	}

	.hop-pill:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.12);
		color: #ffffff;
	}

	.hop-pill.active {
		background: linear-gradient(135deg, #f59e0b, #eab308);
		color: #111827;
		box-shadow: 0 0 12px rgba(245, 158, 11, 0.45);
	}

	.hop-pill:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.bankroll-cluster {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.odometer-pill {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: linear-gradient(180deg, #091326, #040914);
		border: 1.5px solid rgba(250, 204, 21, 0.6);
		border-radius: 8px;
		padding: 4px 10px;
		box-shadow: inset 0 1px 6px rgba(0, 0, 0, 0.8), 0 0 12px rgba(250, 204, 21, 0.16);
	}

	.odometer-val {
		font-family: 'Courier New', monospace;
		font-size: 14px;
		font-weight: 900;
		color: #fde047;
		font-variant-numeric: tabular-nums;
	}

	.odometer-unit {
		font-size: 10px;
		font-weight: 800;
		color: #f59e0b;
	}

	.delta-pop {
		position: absolute;
		right: 6px;
		bottom: -16px;
		font-family: 'Courier New', monospace;
		font-size: 11.5px;
		font-weight: 900;
		pointer-events: none;
		animation: deltaFloat 1.1s ease-out forwards;
		text-shadow: 0 2px 6px #000;
		z-index: 10;
	}

	.delta-pop.pos {
		color: #4ade80;
	}

	.delta-pop.neg {
		color: #fb7185;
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
			transform: translateY(18px) scale(0.95);
		}
	}

	.stage-icon-btn {
		background: rgba(255, 255, 255, 0.08);
		border: 1px solid rgba(255, 255, 255, 0.16);
		color: #ffffff;
		border-radius: 7px;
		padding: 5px 8px;
		font-size: 13px;
		cursor: pointer;
		line-height: 1;
	}

	.stage-icon-btn:hover {
		background: rgba(255, 255, 255, 0.18);
	}

	.stage-icon-btn.muted {
		opacity: 0.55;
		border-color: rgba(248, 113, 113, 0.5);
	}

	.standup-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: rgba(220, 38, 38, 0.22);
		border: 1px solid rgba(248, 113, 113, 0.55);
		color: #fecaca;
		border-radius: 7px;
		padding: 5px 9px;
		font-size: 11px;
		font-weight: 800;
		cursor: pointer;
		font-family: inherit;
		transition: background 120ms ease, transform 100ms ease;
	}

	.standup-btn:hover {
		background: rgba(220, 38, 38, 0.45);
		color: #ffffff;
	}

	.standup-btn span:first-child {
		background: rgba(0, 0, 0, 0.45);
		padding: 1px 4px;
		border-radius: 3px;
		font-size: 9px;
		color: #fca5a5;
	}

	/* Body */
	.stage-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	/* Clay Poker Chip Rack Footer */
	.chip-rack-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 14px;
		background: linear-gradient(180deg, #1b142a 0%, #100b1a 100%);
		border-top: 1px solid rgba(255, 215, 100, 0.2);
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.chip-rack-footer.locked {
		opacity: 0.55;
	}

	.wager-readout {
		display: flex;
		flex-direction: column;
		line-height: 1.15;
	}

	.wager-cap {
		font-size: 9px;
		font-weight: 800;
		letter-spacing: 0.08em;
		color: #94a3b8;
	}

	.wager-num {
		font-family: 'Courier New', monospace;
		font-size: 13.5px;
		font-weight: 900;
		color: #fde047;
	}

	.poker-chips-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.clay-chip {
		position: relative;
		width: 40px;
		height: 40px;
		border-radius: 50%;
		border: 3.5px dashed var(--chip-rim);
		background: radial-gradient(circle at 32% 30%, rgba(255, 255, 255, 0.35), transparent 55%),
			var(--chip-bg);
		color: #ffffff;
		font-family: 'Courier New', monospace;
		font-size: 10.5px;
		font-weight: 900;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow:
			0 4px 0 rgba(0, 0, 0, 0.72),
			0 6px 12px rgba(0, 0, 0, 0.5),
			inset 0 0 0 2px rgba(0, 0, 0, 0.35);
		transition: transform 120ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 120ms ease;
	}

	.clay-chip:hover:not(:disabled) {
		transform: translateY(-4px) scale(1.06);
		box-shadow:
			0 7px 0 rgba(0, 0, 0, 0.7),
			0 10px 18px rgba(255, 215, 0, 0.35),
			inset 0 0 0 2px rgba(255, 255, 255, 0.4);
	}

	.clay-chip.selected {
		transform: translateY(-5px) scale(1.1);
		box-shadow:
			0 7px 0 rgba(0, 0, 0, 0.75),
			0 0 18px #fde047,
			inset 0 0 0 2px #fde047;
	}

	.clay-chip.bouncing {
		animation: chipDrop 200ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	@keyframes chipDrop {
		0% {
			transform: translateY(-10px) scale(1.16);
		}
		60% {
			transform: translateY(2px) scale(0.95);
		}
		100% {
			transform: translateY(-5px) scale(1.1);
		}
	}

	.clay-chip:disabled {
		cursor: not-allowed;
	}

	.chip-inner {
		background: rgba(0, 0, 0, 0.45);
		border: 1px solid rgba(255, 255, 255, 0.35);
		border-radius: 50%;
		width: 26px;
		height: 26px;
		display: flex;
		align-items: center;
		justify-content: center;
		text-shadow: 0 1px 2px #000;
	}

	.quick-mults {
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.q-mult-btn {
		background: rgba(255, 255, 255, 0.08);
		border: 1px solid rgba(255, 255, 255, 0.22);
		color: #e2e8f0;
		font-family: inherit;
		font-size: 11px;
		font-weight: 800;
		padding: 6px 10px;
		border-radius: 6px;
		cursor: pointer;
	}

	.q-mult-btn:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.2);
		color: #ffffff;
	}

	.q-mult-btn.max {
		background: rgba(245, 158, 11, 0.24);
		border-color: rgba(251, 191, 36, 0.6);
		color: #fde047;
	}

	.q-mult-btn:disabled {
		cursor: not-allowed;
		opacity: 0.45;
	}

	/* FX Overlay Canvas & Splash */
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
		padding: 12px 26px;
		border-radius: 14px;
		backdrop-filter: blur(4px);
		animation: splashPop 1.65s cubic-bezier(0.22, 1, 0.36, 1) forwards;
	}

	.kinetic-splash.kind-win {
		background: linear-gradient(135deg, rgba(6, 78, 59, 0.92), rgba(21, 128, 61, 0.92));
		border: 2px solid #4ade80;
		box-shadow: 0 0 40px rgba(74, 222, 128, 0.65);
	}

	.kinetic-splash.kind-jackpot {
		background: linear-gradient(135deg, rgba(120, 53, 15, 0.95), rgba(161, 98, 7, 0.95));
		border: 2.5px solid #fde047;
		box-shadow: 0 0 56px rgba(250, 204, 21, 0.85);
	}

	.kinetic-splash.kind-loss {
		background: linear-gradient(135deg, rgba(127, 29, 29, 0.92), rgba(69, 10, 10, 0.94));
		border: 2px solid #f87171;
		box-shadow: 0 0 40px rgba(239, 68, 68, 0.65);
	}

	.splash-headline {
		font-size: 24px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: #ffffff;
		text-shadow: 0 3px 12px rgba(0, 0, 0, 0.8);
	}

	.splash-subline {
		font-family: 'Courier New', monospace;
		font-size: 15px;
		font-weight: 900;
		color: #fef08a;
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
		.hop-label {
			display: none;
		}
		.clay-chip {
			width: 34px;
			height: 34px;
			font-size: 9.5px;
		}
		.chip-inner {
			width: 22px;
			height: 22px;
		}
	}
</style>
