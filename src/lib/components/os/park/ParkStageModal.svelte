<script lang="ts">
	import { onDestroy, setContext, type Snippet } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		PARK_FX_CONTEXT_KEY,
		PARK_STATIONS,
		type ParkFxContext,
		type ParkMood,
		type ParkStationId
	} from './parkTypes';

	interface Props {
		activeStation: ParkStationId;
		chips: number;
		roundLocked?: boolean;
		escTrigger?: number;
		onSwitchStation: (station: ParkStationId) => void;
		onClose: () => void;
		onForceLeave?: () => void;
		children?: Snippet;
	}

	let {
		activeStation,
		chips,
		roundLocked = false,
		escTrigger = 0,
		onSwitchStation,
		onClose,
		onForceLeave,
		children
	}: Props = $props();

	let showLeaveConfirm = $state(false);
	let lastHandledEscTrigger = 0;

	$effect(() => {
		if (!roundLocked) showLeaveConfirm = false;
	});

	$effect(() => {
		if (escTrigger > lastHandledEscTrigger) {
			lastHandledEscTrigger = escTrigger;
			if (roundLocked) {
				showLeaveConfirm = !showLeaveConfirm;
			} else {
				onClose();
			}
		}
	});

	function requestClose() {
		if (roundLocked) {
			showLeaveConfirm = true;
			return;
		}
		onClose();
	}

	function confirmForfeitLeave() {
		showLeaveConfirm = false;
		onForceLeave?.();
		onClose();
	}

	let mood = $state<ParkMood>('idle');
	let sfxMuted = $state(false);
	let shakePower = $state(0);
	let shakeOffset = $state({ x: 0, y: 0 });

	// Smooth rolling odometer balance + floating +/- delta popups
	let displayChips = $state(0);
	let prevChips = 0;
	let hasInitializedChips = false;
	let odometerRaf: number | null = null;
	let deltaPops = $state<Array<{ id: number; amount: number }>>([]);
	let nextDeltaId = 1;

	let splashBanner = $state<{
		id: number;
		kind: 'win' | 'jackpot' | 'loss';
		headline: string;
		subline: string;
	} | null>(null);
	let splashTimer: number | null = null;
	let moodResetTimer: number | null = null;

	let stageEl = $state<HTMLDivElement | null>(null);
	let fxCanvas = $state<HTMLCanvasElement | null>(null);
	let fxRaf: number | null = null;

	interface FxParticle {
		kind: 'coin' | 'petal' | 'ring';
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

	const currentMeta = $derived(
		PARK_STATIONS.find((s) => s.id === activeStation) || PARK_STATIONS[0]
	);

	$effect(() => {
		activeStation;
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = 'idle';
	});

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
		if (displayChips === target) return;
		if (odometerRaf) cancelAnimationFrame(odometerRaf);
		const startVal = displayChips;
		const startTs = performance.now();
		const tick = (now: number) => {
			const p = Math.min(1, (now - startTs) / 340);
			const ease = 1 - Math.pow(1 - p, 3);
			displayChips = Math.round(startVal + (target - startVal) * ease);
			if (p < 1) odometerRaf = requestAnimationFrame(tick);
			else {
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
							pt.vy += 860 * dt;
							pt.x += pt.vx * dt;
							pt.y += pt.vy * dt;
							pt.rot += pt.vRot * dt;
							const spinScale = Math.max(0.22, Math.abs(Math.cos(pt.rot)));
							ctx.save();
							ctx.globalAlpha = alpha;
							ctx.translate(pt.x, pt.y);
							ctx.scale(spinScale, 1);
							ctx.fillStyle = '#f59e0b';
							ctx.beginPath();
							ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
							ctx.fill();
							ctx.fillStyle = '#fef08a';
							ctx.beginPath();
							ctx.arc(0, 0, pt.size * 0.7, 0, Math.PI * 2);
							ctx.fill();
							ctx.restore();
						} else {
							// Sakura petal drift
							pt.vy += 120 * dt;
							pt.vx += Math.sin(now * 0.004 + pt.rot) * 28 * dt;
							pt.x += pt.vx * dt;
							pt.y += pt.vy * dt;
							pt.rot += pt.vRot * dt;
							ctx.save();
							ctx.globalAlpha = alpha;
							ctx.translate(pt.x, pt.y);
							ctx.rotate(pt.rot);
							ctx.fillStyle = pt.color;
							ctx.beginPath();
							ctx.ellipse(0, 0, pt.size * 0.75, pt.size * 0.42, 0, 0, Math.PI * 2);
							ctx.fill();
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

	function showSplash(kind: 'win' | 'jackpot' | 'loss', headline: string, subline: string, holdMs = 1700) {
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

	function triggerSakuraPetals(burst = 26) {
		const rect = stageEl?.getBoundingClientRect();
		const w = rect ? rect.width : 800;
		const h = rect ? rect.height : 480;
		const colors = ['#ffb7c5', '#ff85a2', '#ffd6e0', '#fde68a'];
		for (let i = 0; i < burst; i++) {
			particles.push({
				kind: 'petal',
				x: Math.random() * w,
				y: Math.random() * h * 0.35,
				vx: (Math.random() - 0.5) * 90,
				vy: 45 + Math.random() * 85,
				size: 5 + Math.random() * 5,
				rot: Math.random() * Math.PI * 2,
				vRot: (Math.random() - 0.5) * 6,
				color: colors[i % colors.length],
				life: 0,
				maxLife: 1.7 + Math.random() * 0.9
			});
		}
		ensureFxLoop();
	}

	function triggerWinFx(tier: 'small' | 'big' | 'jackpot', payout: number, headline?: string) {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = tier === 'jackpot' ? 'win' : 'win';
		moodResetTimer = window.setTimeout(() => {
			if (mood === 'win') mood = 'idle';
		}, 2200);

		const rect = stageEl?.getBoundingClientRect();
		const w = rect ? rect.width : 800;
		const h = rect ? rect.height : 480;
		const cx = w * 0.5;
		const cy = h * 0.44;

		particles.push({
			kind: 'ring',
			x: cx,
			y: cy,
			vx: tier === 'jackpot' ? 560 : 400,
			vy: 0,
			size: 16,
			rot: 0,
			vRot: 0,
			color: tier === 'jackpot' ? '#ffd700' : '#ffb7c5',
			life: 0,
			maxLife: 0.62
		});

		const coinCount = tier === 'small' ? 10 : tier === 'big' ? 28 : 50;
		for (let i = 0; i < coinCount; i++) {
			const angle = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.9;
			const speed = 240 + Math.random() * (tier === 'jackpot' ? 420 : 300);
			particles.push({
				kind: 'coin',
				x: cx + (Math.random() - 0.5) * 100,
				y: h * 0.65,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - 110,
				size: 6 + Math.random() * 4.5,
				rot: Math.random() * Math.PI * 2,
				vRot: 7 + Math.random() * 9,
				color: '#ffd700',
				life: 0,
				maxLife: 1.4 + Math.random() * 0.5
			});
		}
		triggerSakuraPetals(tier === 'jackpot' ? 42 : 20);
		if (tier !== 'small') triggerShake(tier === 'jackpot' ? 10 : 5);
		if (tier === 'big' || tier === 'jackpot' || headline) {
			showSplash(
				tier === 'jackpot' ? 'jackpot' : 'win',
				headline || (tier === 'jackpot' ? 'SAKURA JACKPOT!' : 'VICTORY!'),
				payout > 0 ? `+${payout.toLocaleString()} $UWU` : 'SHOGUN HONOR',
				tier === 'jackpot' ? 2200 : 1650
			);
		}
		ensureFxLoop();
	}

	function triggerLossFx(headline = 'DEFEATED!') {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = 'loss';
		moodResetTimer = window.setTimeout(() => {
			if (mood === 'loss') mood = 'idle';
		}, 1500);

		const rect = stageEl?.getBoundingClientRect();
		const w = rect ? rect.width : 800;
		const h = rect ? rect.height : 480;
		particles.push({
			kind: 'ring',
			x: w * 0.5,
			y: h * 0.45,
			vx: 480,
			vy: 0,
			size: 18,
			rot: 0,
			vRot: 0,
			color: '#ef4444',
			life: 0,
			maxLife: 0.55
		});
		triggerShake(11);
		showSplash('loss', headline, 'BETTER LUCK NEXT ROUND', 1350);
		ensureFxLoop();
	}

	function setMood(nextMood: ParkMood) {
		if (moodResetTimer) clearTimeout(moodResetTimer);
		mood = nextMood;
	}

	setContext<ParkFxContext>(PARK_FX_CONTEXT_KEY, {
		triggerWinFx,
		triggerLossFx,
		triggerSakuraPetals,
		triggerShake,
		setMood
	});

	function toggleSfxMute() {
		sfxMuted = !sfxMuted;
		casinoAudio.setMuted(sfxMuted);
		if (!sfxMuted) casinoAudio.playChipClack(1);
	}

	const lanternBulbs = Array.from({ length: 24 }, (_, i) => i);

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
	class="park-backdrop"
	onclick={(e) => {
		e.stopPropagation();
		if (e.target === e.currentTarget) requestClose();
	}}
>
	<div
		bind:this={stageEl}
		class="park-cabinet station-{activeStation} mood-{mood}"
		style="transform: translate3d({shakeOffset.x}px, {shakeOffset.y}px, 0);"
		onclick={(e) => e.stopPropagation()}
	>
		<!-- Classic Windows 98 Title Bar (Twilight Kyoto Purple) -->
		<div class="park-title-bar">
			<div class="title-left">
				<span class="title-icon">{currentMeta.icon}</span>
				<span class="win98-title-txt">🌸 SAKURA PARK — {currentMeta.title}</span>
				<span class="title-badge-sep">|</span>
				<span class="title-rule-tag">{currentMeta.badge}</span>
			</div>
			<div class="title-actions">
				<button
					type="button"
					class="win98-title-btn {sfxMuted ? 'muted' : ''}"
					title={sfxMuted ? 'Unmute Park SFX' : 'Mute Park SFX'}
					onclick={toggleSfxMute}
				>
					{sfxMuted ? '🔇' : '🔊'}
				</button>
				<button
					type="button"
					class="win98-title-btn"
					title="Leave station (ESC)"
					onclick={requestClose}
				>
					✕
				</button>
			</div>
		</div>

		<!-- Sunken Sakura Lantern LED Strip -->
		<div class="lantern-rail" aria-hidden="true">
			{#each lanternBulbs as b}
				<span class="sakura-bulb {b % 2 === 0 ? 'pink' : 'amber'}" style="--idx: {b};"></span>
			{/each}
		</div>

		<!-- Single-Row Win98 Park Station Switcher + Sunken LCD Bankroll -->
		<header class="park-toolbar">
			<nav class="station-nav" aria-label="Switch Sakura Park Station">
				{#each PARK_STATIONS as st}
					<button
						type="button"
						class="win98-tab-btn {activeStation === st.id ? 'active' : ''}"
						disabled={roundLocked && activeStation !== st.id}
						title={roundLocked && activeStation !== st.id ? 'Finish current match first' : st.title}
						onclick={() => {
							if (roundLocked || activeStation === st.id) return;
							casinoAudio.playChipClack(1);
							onSwitchStation(st.id);
						}}
					>
						<span>{st.icon}</span>
						<span class="tab-label">{st.shortName}</span>
					</button>
				{/each}
			</nav>

			<div class="bankroll-cluster">
				<div class="odometer-lcd" title="Your $UWU Balance">
					<span>🪙</span>
					<span class="odometer-val">{displayChips.toLocaleString()}</span>
					<span class="odometer-unit">$UWU</span>
					{#each deltaPops as pop (pop.id)}
						<span class="delta-pop {pop.amount >= 0 ? 'pos' : 'neg'}">
							{pop.amount >= 0 ? `+${pop.amount.toLocaleString()}` : pop.amount.toLocaleString()}
						</span>
					{/each}
				</div>
				<button type="button" class="leave-btn" onclick={requestClose}>Leave [ESC]</button>
			</div>
		</header>

		{#if showLeaveConfirm && roundLocked}
			<div class="leave-confirm-bar" role="alert">
				<span>⚠️ Duel in progress — leaving forfeits your active wager!</span>
				<div class="leave-confirm-actions">
					<button
						type="button"
						class="confirm-stay-btn"
						onclick={() => (showLeaveConfirm = false)}
					>
						Keep Fighting
					</button>
					<button type="button" class="confirm-leave-btn" onclick={confirmForfeitLeave}>
						Forfeit &amp; Leave
					</button>
				</div>
			</div>
		{/if}

		<!-- Main Park Station Content -->
		<main class="park-stage-body">
			{@render children?.()}
		</main>

		<!-- Full-Stage 60FPS Particle FX Canvas -->
		<canvas bind:this={fxCanvas} class="fx-overlay-canvas"></canvas>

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
	.park-backdrop {
		position: absolute;
		inset: 0;
		z-index: 45;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 6px;
		background: rgba(6, 5, 16, 0.80);
		animation: fadeIn 140ms ease-out;
	}

	@keyframes fadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.park-cabinet {
		position: relative;
		width: min(840px, 98%);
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
	}

	.park-cabinet.station-dojo {
		width: min(880px, 98%);
		height: min(620px, 96%);
	}

	@container mmo (max-width: 640px) {
		.park-cabinet.station-dojo {
			width: 99%;
			height: 98%;
		}
	}

	.leave-confirm-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		margin: 4px 6px 0;
		padding: 5px 8px;
		background: #7f1d1d;
		color: #fef08a;
		border: 2px solid #ff5252;
		font-size: 11px;
		font-weight: 800;
		flex-shrink: 0;
	}

	.leave-confirm-actions {
		display: flex;
		gap: 5px;
	}

	.confirm-stay-btn,
	.confirm-leave-btn {
		padding: 3px 8px;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 900;
		cursor: pointer;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
	}

	.confirm-stay-btn {
		background: #d4d0c8;
		color: #000000;
	}

	.confirm-leave-btn {
		background: #dc2626;
		color: #ffffff;
	}

	.park-cabinet.mood-tension {
		box-shadow:
			0 0 0 1px #000000,
			0 0 36px rgba(255, 23, 68, 0.65),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	.park-cabinet.mood-win {
		box-shadow:
			0 0 0 1px #000000,
			0 0 36px rgba(255, 183, 197, 0.75),
			8px 10px 28px rgba(0, 0, 0, 0.9);
	}

	.park-title-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 3px 6px;
		background: linear-gradient(90deg, #1b0a36 0%, #7b1fa2 100%);
		color: #ffffff;
		flex-shrink: 0;
		user-select: none;
	}

	.mood-tension .park-title-bar,
	.mood-loss .park-title-bar {
		background: linear-gradient(90deg, #7f0000 0%, #c62828 100%);
	}

	.mood-win .park-title-bar {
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
	}

	.win98-title-txt {
		font-size: 11.5px;
		font-weight: bold;
		color: #ffffff;
	}

	.title-badge-sep {
		opacity: 0.55;
		font-size: 10px;
	}

	.title-rule-tag {
		font-size: 10px;
		font-weight: bold;
		color: #ffb7c5;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.title-actions {
		display: flex;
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
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.win98-title-btn.muted {
		color: #b71c1c;
	}

	.lantern-rail {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin: 4px 6px 0;
		padding: 3px 8px;
		background: #0a0616;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		flex-shrink: 0;
	}

	.sakura-bulb {
		width: 6px;
		height: 6px;
		opacity: 0.45;
		animation: lanternPulse 1.6s infinite ease-in-out;
		animation-delay: calc(var(--idx) * 0.06s);
	}

	.sakura-bulb.pink {
		background: #ffb7c5;
		box-shadow: 0 0 6px #ff85a2;
	}

	.sakura-bulb.amber {
		background: #ffd166;
		box-shadow: 0 0 6px #fbbf24;
	}

	.mood-tension .sakura-bulb {
		background: #ff1744;
		box-shadow: 0 0 9px #ff1744;
		animation-duration: 0.3s;
	}

	@keyframes lanternPulse {
		0%, 100% {
			opacity: 0.35;
		}
		50% {
			opacity: 1;
		}
	}

	.park-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 5px 6px 2px;
		background: #c0c0c0;
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.station-nav {
		display: flex;
		align-items: center;
		gap: 3px;
	}

	.win98-tab-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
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

	.win98-tab-btn.active {
		background: #4a148c;
		color: #ffb7c5;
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
		background: #060b19;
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

	.leave-btn {
		background: #d4d0c8;
		color: #7f1d1d;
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

	.park-stage-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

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
		box-shadow: 4px 4px 0 #000000, 0 0 40px rgba(255, 215, 0, 0.9);
	}

	.kinetic-splash.kind-loss {
		background: #7f1d1d;
		border: 3px ridge #ff5252;
		box-shadow: 4px 4px 0 #000000, 0 0 28px rgba(255, 23, 68, 0.75);
	}

	.splash-headline {
		font-size: 20px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #ffffff;
		text-shadow: 2px 2px 0 #000000;
	}

	.splash-subline {
		font-family: 'Courier New', monospace;
		font-size: 13px;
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

	@media (max-width: 700px) {
		.tab-label,
		.title-rule-tag,
		.title-badge-sep {
			display: none;
		}
	}
</style>
