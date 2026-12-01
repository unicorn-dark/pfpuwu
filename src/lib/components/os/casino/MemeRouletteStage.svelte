<script lang="ts">
	import { getContext, onDestroy, onMount } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		BETTABLE_ROULETTE_SECTORS,
		ROULETTE_SECTORS,
		type RouletteSector
	} from '$lib/game/activities/rouletteGame';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	interface RouletteOutcome {
		seq: number;
		hadBet: boolean;
		won: boolean;
		payout: number;
		winner: RouletteSector;
	}

	interface Props {
		currentAngle: number;
		isSpinning: boolean;
		countdownSeconds: number;
		activeBetId: string;
		lockedBetId: string | null;
		lockedWager: number;
		selectedWager: number;
		history: RouletteSector[];
		lastWinner: RouletteSector | null;
		lastOutcome?: RouletteOutcome | null;
		spaceTrigger?: number;
		onSelectSector: (id: string) => void;
		onSpin: () => void;
	}

	let {
		currentAngle,
		isSpinning,
		countdownSeconds,
		activeBetId,
		lockedBetId,
		lockedWager,
		selectedWager,
		history,
		lastWinner,
		lastOutcome = null,
		spaceTrigger = 0,
		onSelectSector,
		onSpin
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	let wheelCanvas = $state<HTMLCanvasElement | null>(null);
	let rafId: number | null = null;
	let spinStartedAt = 0;
	let prevSpinning = false;
	let lastFretBucket = -1;
	let lastHandledSpace = 0;
	let lastOutcomeSeq = 0;

	const SPIN_DURATION_MS = 3600;

	$effect(() => {
		if (isSpinning && !prevSpinning) {
			prevSpinning = true;
			spinStartedAt = performance.now();
			lastFretBucket = -1;
			fx?.setMood('active');
		} else if (!isSpinning && prevSpinning) {
			prevSpinning = false;
			casinoAudio.playRoulettePocketDrop();
		}
	});

	$effect(() => {
		if (!lastOutcome || lastOutcome.seq === lastOutcomeSeq) return;
		lastOutcomeSeq = lastOutcome.seq;
		const { hadBet, won, payout, winner } = lastOutcome;
		if (hadBet) {
			if (won && payout > 0) {
				const tier = winner.multiplier >= 12 ? 'jackpot' : 'big';
				casinoAudio.playWinFanfare(tier);
				fx?.triggerWinFx(tier, payout, `${winner.icon} ${winner.multiplier}× HIT!`);
			} else {
				casinoAudio.playLossThud();
				fx?.triggerLossFx(`${winner.icon} ${winner.name}`);
			}
		} else {
			fx?.setMood('idle');
		}
	});

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (!isSpinning) onSpin();
		}
	});

	onMount(() => {
		const render = (now: number) => {
			if (wheelCanvas) {
				const dpr = Math.min(2, window.devicePixelRatio || 1);
				const size = 230;
				if (wheelCanvas.width !== Math.floor(size * dpr)) {
					wheelCanvas.width = Math.floor(size * dpr);
					wheelCanvas.height = Math.floor(size * dpr);
				}

				const ctx = wheelCanvas.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, size, size);

					const cx = size / 2;
					const cy = size / 2;
					const outerR = size * 0.47;
					const wheelR = size * 0.39;
					const innerR = size * 0.16;

					// Outer mahogany wood bowl
					const bowlGrad = ctx.createRadialGradient(cx, cy, wheelR, cx, cy, outerR);
					bowlGrad.addColorStop(0, '#3b150e');
					bowlGrad.addColorStop(0.65, '#6b2514');
					bowlGrad.addColorStop(1, '#260b07');
					ctx.fillStyle = bowlGrad;
					ctx.beginPath();
					ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
					ctx.fill();

					// Outer gold rim
					ctx.strokeStyle = '#fbbf24';
					ctx.lineWidth = 3;
					ctx.beginPath();
					ctx.arc(cx, cy, outerR - 1.5, 0, Math.PI * 2);
					ctx.stroke();

					// 8 Brass Diamond Deflectors on stationary mahogany track
					for (let d = 0; d < 8; d++) {
						const da = (d / 8) * Math.PI * 2;
						const dx = cx + Math.cos(da) * (wheelR + 12);
						const dy = cy + Math.sin(da) * (wheelR + 12);
						ctx.fillStyle = '#fde047';
						ctx.save();
						ctx.translate(dx, dy);
						ctx.rotate(da);
						ctx.fillRect(-3.5, -2, 7, 4);
						ctx.restore();
					}

					// Rotating 7-sector Meme Wheel
					const count = ROULETTE_SECTORS.length;
					const sliceAngle = (Math.PI * 2) / count;
					ctx.save();
					ctx.translate(cx, cy);
					ctx.rotate(currentAngle);

					for (let i = 0; i < count; i++) {
						const sec = ROULETTE_SECTORS[i];
						const a0 = i * sliceAngle;
						const a1 = a0 + sliceAngle;
						const mid = a0 + sliceAngle / 2;

						ctx.beginPath();
						ctx.moveTo(0, 0);
						ctx.arc(0, 0, wheelR, a0, a1);
						ctx.closePath();
						ctx.fillStyle = sec.color;
						ctx.fill();

						// Spotlight highlight if settled winner
						if (!isSpinning && lastWinner?.id === sec.id) {
							ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
							ctx.fill();
						}

						// Brass pocket frets
						ctx.strokeStyle = '#fde68a';
						ctx.lineWidth = 2;
						ctx.stroke();

						// Icon + multiplier radial label
						ctx.save();
						ctx.rotate(mid);
						ctx.fillStyle = '#ffffff';
						ctx.font = '18px sans-serif';
						ctx.textAlign = 'center';
						ctx.textBaseline = 'middle';
						ctx.fillText(sec.icon, wheelR * 0.72, 0);

						ctx.font = 'bold 9.5px monospace';
						ctx.fillStyle = '#fef08a';
						ctx.fillText(`${sec.multiplier}×`, wheelR * 0.48, 0);
						ctx.restore();
					}

					// Center spun-brass cone & 4-spoke turret
					const cone = ctx.createRadialGradient(-4, -4, 2, 0, 0, innerR);
					cone.addColorStop(0, '#fef08a');
					cone.addColorStop(0.55, '#d97706');
					cone.addColorStop(1, '#78350f');
					ctx.fillStyle = cone;
					ctx.beginPath();
					ctx.arc(0, 0, innerR, 0, Math.PI * 2);
					ctx.fill();
					ctx.strokeStyle = '#fef08a';
					ctx.lineWidth = 2;
					ctx.stroke();

					for (let k = 0; k < 4; k++) {
						ctx.rotate(Math.PI / 2);
						ctx.strokeStyle = '#fef9c3';
						ctx.lineWidth = 2.5;
						ctx.beginPath();
						ctx.moveTo(0, 0);
						ctx.lineTo(innerR * 0.85, 0);
						ctx.stroke();
					}
					ctx.restore();

					// Orbiting Ivory Ball Physics (counter-rotates on wood rim then spirals into top winning pocket)
					if (isSpinning) {
						const progress = Math.min(1, Math.max(0, (now - spinStartedAt) / SPIN_DURATION_MS));
						const decel = 1 - Math.pow(1 - progress, 3.2);
						const ballTrackR = wheelR + 14;
						const ballSettleR = wheelR * 0.86;
						const dropFactor = progress < 0.55 ? 0 : Math.min(1, (progress - 0.55) / 0.35);
						const bounce =
							progress > 0.78 && progress < 0.96
								? Math.abs(Math.sin((progress - 0.78) * 32)) * (1 - (progress - 0.78) / 0.18) * 6
								: 0;
						const r = ballTrackR - (ballTrackR - ballSettleR) * dropFactor + bounce;

						// Counter-clockwise orbit landing cleanly at -PI/2 (top pointer pocket) at progress=1
						const totalBallRot = -Math.PI * 2 * 9;
						const ballAngle = -Math.PI / 2 - totalBallRot * (1 - decel);

						// Fret clack audio synced to ball angular crossings
						const fretBucket = Math.floor(Math.abs(ballAngle) / (Math.PI / 10));
						if (fretBucket !== lastFretBucket && progress < 0.94) {
							lastFretBucket = fretBucket;
							casinoAudio.playRouletteBallTick(1 - progress);
						}

						const bx = cx + Math.cos(ballAngle) * r;
						const by = cy + Math.sin(ballAngle) * r;

						ctx.save();
						ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
						ctx.beginPath();
						ctx.arc(bx + 2, by + 3, 5.5, 0, Math.PI * 2);
						ctx.fill();

						const ballGrad = ctx.createRadialGradient(bx - 1.8, by - 1.8, 1, bx, by, 5.5);
						ballGrad.addColorStop(0, '#ffffff');
						ballGrad.addColorStop(0.65, '#f1f5f9');
						ballGrad.addColorStop(1, '#94a3b8');
						ctx.fillStyle = ballGrad;
						ctx.beginPath();
						ctx.arc(bx, by, 5.5, 0, Math.PI * 2);
						ctx.fill();
						ctx.restore();
					}

					// Top brass pointer diamond
					ctx.fillStyle = '#fde047';
					ctx.strokeStyle = '#1e293b';
					ctx.lineWidth = 1.5;
					ctx.beginPath();
					ctx.moveTo(cx, 18);
					ctx.lineTo(cx - 8, 3);
					ctx.lineTo(cx + 8, 3);
					ctx.closePath();
					ctx.fill();
					ctx.stroke();
				}
			}

			rafId = requestAnimationFrame(render);
		};

		rafId = requestAnimationFrame(render);
	});

	onDestroy(() => {
		if (rafId !== null) cancelAnimationFrame(rafId);
	});
</script>

<div class="roulette-stage">
	<!-- History Beads Bar -->
	<div class="roulette-history">
		<span class="hist-cap">WHEEL HISTORY</span>
		<div class="beads-row">
			{#if history.length === 0}
				<span class="bead-empty">No spins recorded yet</span>
			{:else}
				{#each history.slice(0, 10) as sec}
					<span class="bead" style="background: {sec.color};" title="{sec.name} ({sec.multiplier}x)">
						{sec.icon} {sec.multiplier}×
					</span>
				{/each}
			{/if}
		</div>
		<span class="countdown-tag">
			{isSpinning ? '🎡 SPINNING!' : `NEXT AUTO-SPIN: ${countdownSeconds}s`}
		</span>
	</div>

	<div class="roulette-split">
		<!-- Left: Real 60FPS Wheel -->
		<div class="wheel-pedestal">
			<canvas bind:this={wheelCanvas} class="wheel-canvas"></canvas>
			<div class="winner-callout">
				{#if isSpinning}
					<span class="spin-live">NO MORE BETS — BALL IN FLIGHT!</span>
				{:else if lastWinner}
					<span>
						LAST RESULT: <strong>{lastWinner.icon} {lastWinner.name} ({lastWinner.multiplier}×)</strong>
					</span>
				{:else}
					<span>Select a meme square on the emerald felt →</span>
				{/if}
			</div>
		</div>

		<!-- Right: Emerald Betting Felt + Stacked Poker Chips -->
		<div class="felt-column">
			<div class="felt-table">
				<div class="felt-grid">
					{#each BETTABLE_ROULETTE_SECTORS as sec}
						{@const isSelected = activeBetId === sec.id}
						{@const isWinner = !isSpinning && lastWinner?.id === sec.id}
						<button
							type="button"
							class="felt-square {isSelected ? 'selected' : ''} {isWinner ? 'winner' : ''}"
							style="--sec-color: {sec.color};"
							disabled={isSpinning}
							onclick={() => {
								casinoAudio.playChipClack(2);
								onSelectSector(sec.id);
							}}
						>
							<div class="sq-top">
								<span class="sq-icon">{sec.icon}</span>
								<span class="sq-mult">{sec.multiplier}×</span>
							</div>
							<span class="sq-name">{sec.name}</span>

							{#if isSelected}
								<div class="chip-stack-badge" title="Your bet chip stack">
									<span class="stack-disc"></span>
									<span class="stack-val">{(isSpinning && lockedWager ? lockedWager : selectedWager)}</span>
								</div>
							{/if}
						</button>
					{/each}
				</div>
				<div class="zero-warning">💀 House Zero (0× Rug): 12% wheel pocket</div>
			</div>

			<button type="button" class="spin-wheel-btn" disabled={isSpinning} onclick={onSpin}>
				{#if isSpinning}
					🎡 BALL ROLLING ON TRACK...
				{:else}
					🎡 SPIN ROULETTE ON {BETTABLE_ROULETTE_SECTORS.find((s) => s.id === activeBetId)?.icon || '🐸'} ({selectedWager.toLocaleString()} $UWU) [SPACE]
				{/if}
			</button>
		</div>
	</div>
</div>

<style>
	.roulette-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.roulette-history {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		border-radius: 0;
		padding: 3px 8px;
		flex-wrap: wrap;
	}

	.hist-cap {
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #94a3b8;
	}

	.beads-row {
		display: flex;
		align-items: center;
		gap: 4px;
		flex: 1;
		overflow-x: auto;
	}

	.bead {
		font-size: 10px;
		font-weight: 800;
		color: #ffffff;
		padding: 1px 6px;
		border-radius: 0;
		white-space: nowrap;
		text-shadow: 0 1px 2px #000;
		border: 1px solid rgba(255, 255, 255, 0.35);
	}

	.bead-empty {
		font-size: 10px;
		color: #64748b;
	}

	.countdown-tag {
		font-family: 'Courier New', monospace;
		font-size: 10px;
		font-weight: 900;
		color: #ffd700;
	}

	.roulette-split {
		display: grid;
		grid-template-columns: 248px 1fr;
		gap: 8px;
		align-items: stretch;
	}

	.wheel-pedestal {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 5px;
		background: #0a0714;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		border-radius: 0;
		padding: 6px;
	}

	.wheel-canvas {
		width: 230px;
		height: 230px;
		display: block;
		filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.8));
	}

	.winner-callout {
		font-size: 10px;
		color: #e2e8f0;
		text-align: center;
		min-height: 14px;
	}

	.winner-callout strong {
		color: #ffd700;
	}

	.spin-live {
		color: #00e5ff;
		font-weight: 900;
		letter-spacing: 0.04em;
	}

	.felt-column {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 6px;
	}

	.felt-table {
		flex: 1;
		background: radial-gradient(circle at 50% 35%, #0b5d3b, #053521 82%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		outline: 1.5px solid #ca8a04;
		border-radius: 0;
		padding: 8px;
		box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.65);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
	}

	.felt-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 6px;
	}

	.felt-square {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 7px 9px;
		border-radius: 0;
		background: rgba(0, 0, 0, 0.34);
		border-top: 2px solid rgba(255, 255, 255, 0.3);
		border-left: 2px solid rgba(255, 255, 255, 0.3);
		border-right: 2px solid rgba(0, 0, 0, 0.65);
		border-bottom: 2px solid rgba(0, 0, 0, 0.65);
		color: #f8fafc;
		cursor: pointer;
		font-family: inherit;
		text-align: left;
	}

	.felt-square:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.12);
	}

	.felt-square.selected {
		background: color-mix(in srgb, var(--sec-color) 32%, rgba(0, 0, 0, 0.5));
		outline: 2px solid #ffd700;
		box-shadow: inset 0 0 12px rgba(250, 204, 21, 0.35);
	}

	.felt-square.winner {
		outline: 2px solid #00ff88;
		box-shadow: 0 0 18px #4ade80, inset 0 0 12px rgba(74, 222, 128, 0.45);
	}

	.felt-square:disabled {
		cursor: not-allowed;
	}

	.sq-top {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.sq-icon {
		font-size: 18px;
	}

	.sq-mult {
		font-family: 'Courier New', monospace;
		font-size: 11.5px;
		font-weight: 900;
		color: #ffd700;
		background: rgba(0, 0, 0, 0.55);
		padding: 1px 6px;
		border-radius: 0;
	}

	.sq-name {
		font-size: 10.5px;
		font-weight: 800;
		color: #e2e8f0;
	}

	.chip-stack-badge {
		position: absolute;
		right: 6px;
		bottom: 5px;
		display: inline-flex;
		align-items: center;
		gap: 3px;
		background: #dc2626;
		border: 2px dashed #fef08a;
		color: #ffffff;
		border-radius: 999px;
		padding: 1px 6px;
		font-family: 'Courier New', monospace;
		font-size: 9.5px;
		font-weight: 900;
		box-shadow: 0 2px 0 #7f1d1d, 0 4px 8px rgba(0, 0, 0, 0.6);
		animation: chipSlam 170ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	@keyframes chipSlam {
		from {
			transform: scale(1.35) translateY(-6px);
		}
		to {
			transform: scale(1) translateY(0);
		}
	}

	.zero-warning {
		margin-top: 6px;
		text-align: center;
		font-size: 9.5px;
		font-weight: 700;
		color: rgba(254, 240, 138, 0.8);
	}

	.spin-wheel-btn {
		padding: 9px 12px;
		border-radius: 0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		background: #16a34a;
		color: #ffffff;
		font-family: inherit;
		font-size: 12.5px;
		font-weight: 900;
		cursor: pointer;
	}

	.spin-wheel-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.spin-wheel-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	@media (max-width: 720px) {
		.roulette-split {
			grid-template-columns: 1fr;
		}
		.wheel-canvas {
			width: 190px;
			height: 190px;
		}
	}
</style>
