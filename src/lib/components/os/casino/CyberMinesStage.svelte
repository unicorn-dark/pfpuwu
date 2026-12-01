<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	interface Props {
		bombCount: 5 | 8 | 12;
		phase: 'idle' | 'playing' | 'cashed_out' | 'exploded';
		betAmount: number;
		selectedWager: number;
		revealed: Array<'hidden' | 'gem' | 'bomb'>;
		safeClicks: number;
		currentMultiplier: number;
		nextMultiplier: number;
		message: string;
		spaceTrigger?: number;
		onSelectBombs: (count: 5 | 8 | 12) => void;
		onStart: () => void;
		onRevealTile: (idx: number) => void;
		onCashOut: () => void;
	}

	let {
		bombCount,
		phase,
		betAmount,
		selectedWager,
		revealed,
		safeClicks,
		currentMultiplier,
		nextMultiplier,
		message,
		spaceTrigger = 0,
		onSelectBombs,
		onStart,
		onRevealTile,
		onCashOut
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	let pendingIdx = $state<number | null>(null);
	let pendingTimer: number | null = null;
	let prevPhase: Props['phase'] = 'idle';
	let prevSafeClicks = 0;
	let lastHandledSpace = 0;

	const currentPayout = $derived(Math.round(betAmount * currentMultiplier));
	const nextPayout = $derived(Math.round(betAmount * nextMultiplier));
	const dangerLevel = $derived(
		phase !== 'playing' ? 0 : Math.min(3, Math.floor(safeClicks / 3))
	);

	function handleTileClick(idx: number) {
		if (phase !== 'playing' || revealed[idx] !== 'hidden' || pendingIdx !== null) return;
		pendingIdx = idx;
		casinoAudio.playMinesAnticipate();
		if (pendingTimer) clearTimeout(pendingTimer);
		pendingTimer = window.setTimeout(() => {
			pendingIdx = null;
			pendingTimer = null;
			onRevealTile(idx);
		}, 115);
	}

	$effect(() => {
		if (phase === 'playing') {
			fx?.setMood(safeClicks >= 4 ? 'tension' : 'active');
		}

		if (safeClicks > prevSafeClicks && phase === 'playing') {
			casinoAudio.playMinesGem(safeClicks);
		}
		prevSafeClicks = safeClicks;

		if (phase !== prevPhase) {
			const old = prevPhase;
			prevPhase = phase;
			if (phase === 'exploded' && old === 'playing') {
				casinoAudio.playMinesBlast();
				fx?.triggerLossFx('MINE DETONATED!');
			} else if (phase === 'cashed_out' && old === 'playing') {
				const payout = Math.round(betAmount * currentMultiplier);
				const tier = currentMultiplier >= 4 ? 'jackpot' : currentMultiplier >= 1.8 ? 'big' : 'small';
				casinoAudio.playWinFanfare(tier);
				fx?.triggerWinFx(tier, payout, `VAULT CLEARED ${currentMultiplier.toFixed(2)}×!`);
			}
		}
	});

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (phase === 'playing' && safeClicks > 0) onCashOut();
			else if (phase !== 'playing') onStart();
		}
	});

	onDestroy(() => {
		if (pendingTimer) clearTimeout(pendingTimer);
	});
</script>

<div class="mines-stage">
	<div class="mines-layout">
		<!-- Left: 5x5 Neon Cyber Vault Grid -->
		<div class="vault-frame danger-{dangerLevel} phase-{phase}">
			<div class="vault-grid">
				{#each revealed as cellState, idx}
					{@const isPending = pendingIdx === idx}
					<button
						type="button"
						class="vault-tile state-{cellState} {isPending ? 'scanning' : ''}"
						disabled={phase !== 'playing' || cellState !== 'hidden'}
						onmouseenter={() => {
							if (phase === 'playing' && cellState === 'hidden') casinoAudio.playMinesHover();
						}}
						onclick={() => handleTileClick(idx)}
					>
						{#if cellState === 'gem'}
							<span class="tile-emoji gem-pop">💎</span>
						{:else if cellState === 'bomb'}
							<span class="tile-emoji bomb-pop">💣</span>
						{:else if isPending}
							<span class="scan-ring"></span>
						{:else}
							<span class="tile-core"></span>
						{/if}
					</button>
				{/each}
			</div>
		</div>

		<!-- Right: Risk Selector & Payout Telemetry -->
		<div class="telemetry-col">
			<div class="risk-card">
				<span class="card-cap">MINE DENSITY RISK</span>
				<div class="risk-pills">
					{#each [
						{ count: 5 as const, label: '5 MINES', tag: 'LOW' },
						{ count: 8 as const, label: '8 MINES', tag: 'HIGH' },
						{ count: 12 as const, label: '12 MINES', tag: 'DEGEN' }
					] as opt}
						<button
							type="button"
							class="risk-pill {bombCount === opt.count ? 'active' : ''}"
							disabled={phase === 'playing'}
							onclick={() => {
								casinoAudio.playChipClack(1);
								onSelectBombs(opt.count);
							}}
						>
							<strong>{opt.label}</strong>
							<span>{opt.tag}</span>
						</button>
					{/each}
				</div>
			</div>

			<div class="ladder-card">
				<div class="ladder-row">
					<span>CURRENT MULTIPLIER</span>
					<strong class="mult-val">{currentMultiplier.toFixed(2)}×</strong>
				</div>
				<div class="ladder-row">
					<span>SAFE GEMS FOUND</span>
					<strong class="gems-val">{safeClicks} / {25 - bombCount} 💎</strong>
				</div>
				<div class="ladder-divider"></div>
				<div class="ladder-row highlight">
					<span>NEXT GEM PAYOUT</span>
					<strong class="next-val">{nextMultiplier.toFixed(2)}× (+{nextPayout.toLocaleString()})</strong>
				</div>
			</div>

			{#if phase === 'playing'}
				<button
					type="button"
					class="vault-action-btn cashout"
					disabled={safeClicks === 0}
					onclick={onCashOut}
				>
					{safeClicks === 0
						? '💎 PICK AT LEAST 1 GEM TO CASH OUT'
						: `💰 CASH OUT +${currentPayout.toLocaleString()} $UWU (${currentMultiplier.toFixed(2)}×) [SPACE]`}
				</button>
			{:else}
				<button type="button" class="vault-action-btn arm" onclick={onStart}>
					💣 {phase === 'idle' ? 'ARM VAULT & START' : 'PLAY NEW VAULT'} ({selectedWager.toLocaleString()} $UWU) [SPACE]
				</button>
			{/if}
		</div>
	</div>

	<div class="mines-status phase-{phase}">{message}</div>
</div>

<style>
	.mines-stage {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.mines-layout {
		display: grid;
		grid-template-columns: 310px 1fr;
		gap: 14px;
		align-items: stretch;
	}

	.vault-frame {
		background: linear-gradient(180deg, #0b1324, #050914);
		border: 2.5px solid #334155;
		border-radius: 14px;
		padding: 10px;
		box-shadow: inset 0 0 28px rgba(0, 0, 0, 0.9);
		transition: border-color 240ms ease, box-shadow 240ms ease;
	}

	.vault-frame.danger-1 {
		border-color: #22d3ee;
		box-shadow: 0 0 20px rgba(34, 211, 238, 0.35), inset 0 0 24px rgba(34, 211, 238, 0.14);
	}

	.vault-frame.danger-2 {
		border-color: #f59e0b;
		box-shadow: 0 0 26px rgba(245, 158, 11, 0.45), inset 0 0 24px rgba(245, 158, 11, 0.18);
	}

	.vault-frame.danger-3 {
		border-color: #f43f5e;
		box-shadow: 0 0 32px rgba(244, 63, 94, 0.65), inset 0 0 28px rgba(244, 63, 94, 0.22);
	}

	.vault-frame.phase-exploded {
		border-color: #ef4444;
		box-shadow: 0 0 38px rgba(239, 68, 68, 0.75);
	}

	.vault-grid {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 6px;
	}

	.vault-tile {
		position: relative;
		aspect-ratio: 1;
		border-radius: 8px;
		border: 1.5px solid rgba(56, 189, 248, 0.25);
		background: linear-gradient(145deg, #1e293b, #0f172a);
		box-shadow: 0 3px 0 #020617, inset 0 1px 0 rgba(255, 255, 255, 0.12);
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		transition: transform 110ms ease, border-color 120ms ease, box-shadow 120ms ease;
	}

	.vault-tile.state-hidden:hover:not(:disabled) {
		transform: translateY(-2px);
		border-color: #38bdf8;
		box-shadow: 0 5px 0 #020617, 0 0 14px rgba(56, 189, 248, 0.45);
	}

	.vault-tile.scanning {
		border-color: #fde047;
		background: #422006;
		box-shadow: 0 0 16px rgba(250, 204, 21, 0.7);
		transform: scale(0.94);
	}

	.vault-tile.state-gem {
		background: radial-gradient(circle at 50% 40%, #059669, #064e3b);
		border-color: #4ade80;
		box-shadow: 0 0 16px rgba(74, 222, 128, 0.45), inset 0 0 10px rgba(167, 243, 208, 0.35);
	}

	.vault-tile.state-bomb {
		background: radial-gradient(circle at 50% 40%, #dc2626, #7f1d1d);
		border-color: #fca5a5;
		box-shadow: 0 0 18px rgba(239, 68, 68, 0.7);
	}

	.vault-tile:disabled:not(.state-gem):not(.state-bomb) {
		cursor: default;
		opacity: 0.75;
	}

	.tile-core {
		width: 10px;
		height: 10px;
		border-radius: 3px;
		background: rgba(56, 189, 248, 0.24);
		border: 1px solid rgba(56, 189, 248, 0.45);
	}

	.scan-ring {
		width: 22px;
		height: 22px;
		border-radius: 50%;
		border: 2.5px solid #fde047;
		border-top-color: transparent;
		animation: spinScan 0.3s linear infinite;
	}

	@keyframes spinScan {
		to {
			transform: rotate(360deg);
		}
	}

	.tile-emoji {
		font-size: 24px;
		line-height: 1;
	}

	.gem-pop {
		animation: popSpring 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.bomb-pop {
		animation: blastPop 260ms ease-out;
	}

	@keyframes popSpring {
		from {
			transform: scale(0.3);
		}
		to {
			transform: scale(1);
		}
	}

	@keyframes blastPop {
		0% {
			transform: scale(0.4);
		}
		55% {
			transform: scale(1.32);
		}
		100% {
			transform: scale(1);
		}
	}

	.telemetry-col {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 10px;
	}

	.risk-card,
	.ladder-card {
		background: rgba(15, 23, 42, 0.85);
		border: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 10px;
		padding: 10px 12px;
	}

	.card-cap {
		display: block;
		font-size: 9.5px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: #94a3b8;
		margin-bottom: 6px;
	}

	.risk-pills {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 6px;
	}

	.risk-pill {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 7px 6px;
		border-radius: 8px;
		background: rgba(255, 255, 255, 0.05);
		border: 1.5px solid rgba(255, 255, 255, 0.12);
		color: #cbd5e1;
		cursor: pointer;
		font-family: inherit;
	}

	.risk-pill strong {
		font-size: 11px;
	}

	.risk-pill span {
		font-size: 9px;
		color: #94a3b8;
		margin-top: 2px;
	}

	.risk-pill.active {
		background: rgba(245, 158, 11, 0.22);
		border-color: #fbbf24;
		color: #fef08a;
	}

	.risk-pill:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.ladder-card {
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.ladder-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 11px;
		color: #94a3b8;
	}

	.mult-val {
		font-family: 'Courier New', monospace;
		font-size: 16px;
		color: #38bdf8;
	}

	.gems-val {
		font-family: 'Courier New', monospace;
		font-size: 14px;
		color: #4ade80;
	}

	.ladder-divider {
		height: 1px;
		background: rgba(255, 255, 255, 0.1);
	}

	.ladder-row.highlight strong {
		color: #fde047;
		font-family: 'Courier New', monospace;
	}

	.vault-action-btn {
		padding: 14px 16px;
		border-radius: 10px;
		border: 2px solid transparent;
		font-family: inherit;
		font-size: 13px;
		font-weight: 900;
		cursor: pointer;
	}

	.vault-action-btn.arm {
		background: linear-gradient(135deg, #2563eb, #0284c7);
		border-color: #93c5fd;
		color: #ffffff;
	}

	.vault-action-btn.cashout {
		background: linear-gradient(135deg, #16a34a, #22c55e);
		border-color: #bbf7d0;
		color: #052e16;
		box-shadow: 0 0 26px rgba(34, 197, 94, 0.6);
	}

	.vault-action-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.mines-status {
		text-align: center;
		font-size: 11.5px;
		font-weight: 800;
		padding: 6px 10px;
		border-radius: 8px;
		background: rgba(15, 23, 42, 0.8);
		border: 1px solid rgba(255, 255, 255, 0.1);
		color: #e2e8f0;
	}

	.mines-status.phase-exploded {
		background: rgba(127, 29, 29, 0.55);
		border-color: #f87171;
		color: #fecaca;
	}

	.mines-status.phase-cashed_out {
		background: rgba(6, 78, 59, 0.6);
		border-color: #4ade80;
		color: #bbf7d0;
	}

	@media (max-width: 720px) {
		.mines-layout {
			grid-template-columns: 1fr;
		}
	}
</style>
