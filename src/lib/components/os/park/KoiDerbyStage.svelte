<script lang="ts">
	import { getContext, onDestroy, onMount } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import type { KoiDerbyRecord } from '$lib/game/economy/worldEconomy';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';

	interface KoiRacer {
		id: number;
		name: string;
		icon: string;
		color: string;
		accent: string;
		mult: number;
		weight: number; // Probability weight out of 100 (~90% RTP)
	}

	const KOI_RACERS: KoiRacer[] = [
		{ id: 0, name: 'Cyber Carp', icon: '⚡', color: '#38bdf8', accent: '#bae6fd', mult: 2.2, weight: 41 },
		{ id: 1, name: 'Yakuza Koi', icon: '🔥', color: '#f97316', accent: '#fed7aa', mult: 3.2, weight: 28 },
		{ id: 2, name: 'Jade Emperor', icon: '🐉', color: '#22c55e', accent: '#bbf7d0', mult: 4.8, weight: 19 },
		{ id: 3, name: 'Ghost Koi', icon: '💎', color: '#a855f7', accent: '#e9d5ff', mult: 7.5, weight: 12 },
		{ id: 4, name: 'Drunk Catfish', icon: '🍶', color: '#f43f5e', accent: '#fecdd3', mult: 12.0, weight: 7 },
		{ id: 5, name: 'Golden UwU', icon: '🦄', color: '#facc15', accent: '#fef08a', mult: 20.0, weight: 4 }
	];

	interface Props {
		chips: number;
		records: KoiDerbyRecord[];
		spaceTrigger?: number;
		onDeductWager: (wager: number) => boolean;
		onSettleRace: (won: boolean, payout: number, wager: number, koiName: string, mult: number) => void;
	}

	let { chips, records, spaceTrigger = 0, onDeductWager, onSettleRace }: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	let canvasEl = $state<HTMLCanvasElement | null>(null);
	let selectedKoiId = $state(0);
	let wager = $state(100);
	let phase = $state<'idle' | 'racing' | 'finished'>('idle');
	let winnerId = $state<number | null>(null);
	let statusText = $state('Pick a champion Koi & stake your $UWU!');
	let lastHandledSpace = 0;

	let rafId: number | null = null;
	let koiPositions = [0.06, 0.06, 0.06, 0.06, 0.06, 0.06];
	let raceStartTs = 0;
	let raceDurationMs = 6800;
	let activeWinnerId = 0;
	let koiPaths: Array<{ surges: [number, number, number]; lanePhase: number }> = [];
	let currentRaceWager = 0;
	let currentPickedKoiId = 0;

	function rollWeightedKoiWinner(): number {
		const totalWeight = KOI_RACERS.reduce((acc, k) => acc + k.weight, 0);
		let r = Math.random() * totalWeight;
		for (const k of KOI_RACERS) {
			r -= k.weight;
			if (r <= 0) return k.id;
		}
		return 0;
	}

	function startDerby() {
		if (phase === 'racing') return;
		if (!onDeductWager(wager)) return;

		currentRaceWager = wager;
		currentPickedKoiId = selectedKoiId;
		activeWinnerId = rollWeightedKoiWinner();
		winnerId = null;
		phase = 'racing';
		raceStartTs = performance.now();
		statusText = `🏁 AND THEY'RE OFF! Watching #${currentPickedKoiId + 1} ${KOI_RACERS[currentPickedKoiId].name}...`;

		casinoAudio.playDerbyGong();
		casinoAudio.playKoiSplash();
		fx?.setMood('active');

		// Build dramatic non-linear surge curves so races look tight until the finish stretch
		koiPaths = KOI_RACERS.map((k) => {
			const isWin = k.id === activeWinnerId;
			return {
				surges: [
					0.85 + Math.random() * 0.35,
					0.82 + Math.random() * 0.4,
					isWin ? 1.24 + Math.random() * 0.12 : 0.72 + Math.random() * 0.32
				],
				lanePhase: Math.random() * Math.PI * 2
			};
		});
	}

	function finishDerby() {
		phase = 'finished';
		winnerId = activeWinnerId;
		const winKoi = KOI_RACERS[activeWinnerId];
		const won = currentPickedKoiId === activeWinnerId;
		const payout = won ? Math.round(currentRaceWager * winKoi.mult) : 0;

		if (won) {
			const tier = winKoi.mult >= 7.5 ? 'jackpot' : winKoi.mult >= 3.2 ? 'big' : 'small';
			casinoAudio.playWinFanfare(tier);
			fx?.triggerWinFx(tier, payout, `${winKoi.icon} ${winKoi.name.toUpperCase()} WINS!`);
			statusText = `🏆 PHOTO FINISH! #${winKoi.id + 1} ${winKoi.name} (${winKoi.mult}×) WON +${payout.toLocaleString()} $UWU!`;
		} else {
			casinoAudio.playLossThud();
			fx?.setMood('idle');
			statusText = `🏁 #${winKoi.id + 1} ${winKoi.name} (${winKoi.mult}×) took the crown. Run another heat!`;
		}
		onSettleRace(won, payout, currentRaceWager, winKoi.name, winKoi.mult);
	}

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (phase !== 'racing') startDerby();
		}
	});

	onMount(() => {
		const render = (now: number) => {
			if (phase === 'racing') {
				const t = Math.min(1, (now - raceStartTs) / raceDurationMs);
				for (let i = 0; i < 6; i++) {
					const curve = koiPaths[i];
					const isWin = i === activeWinnerId;
					const endX = isWin ? 0.91 : 0.72 + (i === (activeWinnerId + 1) % 6 ? 0.14 : (i % 3) * 0.04);
					const seg = t < 0.35 ? curve.surges[0] : t < 0.72 ? curve.surges[1] : curve.surges[2];
					const wobble = Math.sin(t * 14 + curve.lanePhase) * 0.015;
					const eased = Math.pow(t, isWin ? 0.92 : 1.03) * (0.85 + 0.15 * seg);
					const nextX = 0.06 + Math.min(1, eased) * (endX - 0.06) + wobble * (1 - t);
					koiPositions[i] = Math.min(0.92, Math.max(0.06, nextX));
				}
				if (t >= 1) {
					koiPositions[activeWinnerId] = 0.92;
					finishDerby();
				}
			}

			if (canvasEl) {
				const dpr = Math.min(2, window.devicePixelRatio || 1);
				const rect = canvasEl.getBoundingClientRect();
				const w = Math.max(300, Math.floor(rect.width));
				const h = Math.max(140, Math.floor(rect.height));
				if (canvasEl.width !== Math.floor(w * dpr) || canvasEl.height !== Math.floor(h * dpr)) {
					canvasEl.width = Math.floor(w * dpr);
					canvasEl.height = Math.floor(h * dpr);
				}

				const ctx = canvasEl.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

					// Moonlit Kyoto koi pond water
					const water = ctx.createLinearGradient(0, 0, 0, h);
					water.addColorStop(0, '#042028');
					water.addColorStop(0.5, '#07313a');
					water.addColorStop(1, '#041b22');
					ctx.fillStyle = water;
					ctx.fillRect(0, 0, w, h);

					// Soft lantern reflection shimmer
					const laneH = h / 6;
					for (let l = 1; l < 6; l++) {
						ctx.strokeStyle = 'rgba(103, 232, 249, 0.14)';
						ctx.setLineDash([6, 6]);
						ctx.beginPath();
						ctx.moveTo(0, l * laneH);
						ctx.lineTo(w, l * laneH);
						ctx.stroke();
					}
					ctx.setLineDash([]);

					// Finish line bamboo checkered gate
					const finishX = w * 0.91;
					for (let y = 0; y < h; y += 8) {
						ctx.fillStyle = Math.floor(y / 8) % 2 === 0 ? '#fef08a' : '#1e293b';
						ctx.fillRect(finishX, y, 5, 8);
					}

					// Draw 6 animated Koi swimmers
					for (let i = 0; i < 6; i++) {
						const koi = KOI_RACERS[i];
						const cy = i * laneH + laneH * 0.5;
						const cx = koiPositions[i] * w;
						const isPicked = selectedKoiId === i;

						// Lane number tag
						ctx.fillStyle = isPicked ? '#fde047' : 'rgba(203, 213, 225, 0.55)';
						ctx.font = 'bold 10px monospace';
						ctx.textAlign = 'left';
						ctx.textBaseline = 'middle';
						ctx.fillText(`#${i + 1}`, 6, cy);

						// Wake ripple behind swimmer
						if (phase === 'racing') {
							ctx.strokeStyle = 'rgba(186, 230, 253, 0.35)';
							ctx.lineWidth = 1.5;
							ctx.beginPath();
							ctx.moveTo(cx - 12, cy);
							ctx.lineTo(cx - 32 - Math.random() * 14, cy - 4);
							ctx.moveTo(cx - 12, cy);
							ctx.lineTo(cx - 32 - Math.random() * 14, cy + 4);
							ctx.stroke();
						}

						// Animated koi body + swishing tail
						const wag = Math.sin(now * (phase === 'racing' ? 0.022 : 0.007) + i) * 4;
						ctx.save();
						ctx.translate(cx, cy);

						if (isPicked) {
							ctx.strokeStyle = '#fde047';
							ctx.lineWidth = 1.5;
							ctx.beginPath();
							ctx.ellipse(0, 0, 17, 10, 0, 0, Math.PI * 2);
							ctx.stroke();
						}

						// Tail fin
						ctx.fillStyle = koi.accent;
						ctx.beginPath();
						ctx.moveTo(-8, 0);
						ctx.lineTo(-18, -5 + wag);
						ctx.lineTo(-18, 5 + wag);
						ctx.closePath();
						ctx.fill();

						// Body
						ctx.fillStyle = koi.color;
						ctx.beginPath();
						ctx.ellipse(0, 0, 11, 5.5, 0, 0, Math.PI * 2);
						ctx.fill();

						// Eye + icon tag
						ctx.fillStyle = '#0f172a';
						ctx.beginPath();
						ctx.arc(6, -1.8, 1.3, 0, Math.PI * 2);
						ctx.fill();

						ctx.restore();
					}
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

<div class="derby-stage">
	<!-- 60FPS Lantern-Lit Koi Pond Track -->
	<div class="pond-track-frame">
		<canvas bind:this={canvasEl} class="pond-canvas"></canvas>
		{#if records.length > 0}
			<div class="top-ticket-badge">
				🏆 Pond Record: <strong>@{records[0].username}</strong> (+{records[0].payout.toLocaleString()} $UWU on {records[0].koi_name})
			</div>
		{/if}
	</div>

	<!-- 6 Koi Odds Cards -->
	<div class="koi-cards-grid">
		{#each KOI_RACERS as koi}
			<button
				type="button"
				class="koi-card {selectedKoiId === koi.id ? 'selected' : ''} {winnerId === koi.id ? 'winner' : ''}"
				disabled={phase === 'racing'}
				style="--k-col: {koi.color};"
				onclick={() => {
					casinoAudio.playChipClack(1);
					selectedKoiId = koi.id;
				}}
			>
				<div class="kc-top">
					<span>{koi.icon} #{koi.id + 1}</span>
					<strong>{koi.mult}×</strong>
				</div>
				<span class="kc-name">{koi.name}</span>
			</button>
		{/each}
	</div>

	<!-- Bet Controls + Start Heat -->
	<div class="derby-controls">
		<div class="wager-pills">
			{#each [50, 100, 250, 500] as w}
				<button
					type="button"
					class="w-pill {wager === w ? 'active' : ''}"
					disabled={phase === 'racing'}
					onclick={() => {
						casinoAudio.playChipClack(1);
						wager = w;
					}}
				>
					{w}
				</button>
			{/each}
		</div>

		<button
			type="button"
			class="start-derby-btn"
			disabled={phase === 'racing' || chips < wager}
			onclick={startDerby}
		>
			{#if phase === 'racing'}
				🌊 KOI RACING TO FINISH...
			{:else}
				🏁 BACK #{selectedKoiId + 1} {KOI_RACERS[selectedKoiId].name.toUpperCase()} ({wager} $UWU) [SPACE]
			{/if}
		</button>
	</div>

	<div class="derby-status {winnerId !== null && winnerId === selectedKoiId ? 'win' : ''}">
		{statusText}
	</div>
</div>

<style>
	.derby-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.pond-track-frame {
		position: relative;
		width: 100%;
		height: 162px;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		overflow: hidden;
	}

	.pond-canvas {
		width: 100%;
		height: 100%;
		display: block;
	}

	.top-ticket-badge {
		position: absolute;
		top: 4px;
		right: 6px;
		background: rgba(2, 6, 23, 0.78);
		border: 1px solid rgba(250, 204, 21, 0.45);
		color: #fde047;
		padding: 2px 7px;
		font-size: 9.5px;
		pointer-events: none;
	}

	.koi-cards-grid {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 5px;
	}

	.koi-card {
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		color: #000000;
		padding: 5px 6px;
		text-align: left;
		cursor: pointer;
		font-family: inherit;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.koi-card.selected {
		background: #000080;
		color: #ffffff;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		outline: 1.5px solid var(--k-col);
	}

	.koi-card.winner {
		outline: 2px solid #00ff88;
		box-shadow: 0 0 12px rgba(0, 255, 136, 0.55);
	}

	.kc-top {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 11px;
		font-weight: 900;
	}

	.kc-top strong {
		font-family: 'Courier New', monospace;
		color: #b45309;
	}

	.koi-card.selected .kc-top strong {
		color: #ffff00;
	}

	.kc-name {
		font-size: 9.5px;
		font-weight: bold;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.derby-controls {
		display: flex;
		gap: 8px;
		align-items: center;
	}

	.wager-pills {
		display: flex;
		gap: 4px;
	}

	.w-pill {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 11px;
		font-weight: bold;
		padding: 6px 9px;
		cursor: pointer;
	}

	.w-pill.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.start-derby-btn {
		flex: 1;
		padding: 7px 12px;
		background: #16a34a;
		color: #ffffff;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 12px;
		font-weight: 900;
		cursor: pointer;
	}

	.start-derby-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.derby-status {
		text-align: center;
		font-size: 11px;
		font-weight: bold;
		padding: 4px 8px;
		background: #ffffe1;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		color: #111111;
	}

	.derby-status.win {
		background: #e8f5e9;
		color: #1b5e20;
	}

	@media (max-width: 700px) {
		.koi-cards-grid {
			grid-template-columns: repeat(3, 1fr);
		}
	}
</style>
