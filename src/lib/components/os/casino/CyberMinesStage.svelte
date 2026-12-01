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
		gap: 6px;
	}

	.mines-layout {
		display: grid;
		grid-template-columns: 248px 1fr;
		gap: 10px;
		align-items: stretch;
	}

	.vault-frame {
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		border-radius: 0;
		padding: 7px;
		box-shadow: inset 0 0 22px rgba(0, 0, 0, 0.9);
		transition: outline-color 200ms ease, box-shadow 200ms ease;
	}

	.vault-frame.danger-1 {
		outline: 2px solid #00e5ff;
		box-shadow: 0 0 14px rgba(0, 229, 255, 0.35), inset 0 0 18px rgba(0, 229, 255, 0.14);
	}

	.vault-frame.danger-2 {
		outline: 2px solid #f59e0b;
		box-shadow: 0 0 20px rgba(245, 158, 11, 0.45), inset 0 0 18px rgba(245, 158, 11, 0.18);
	}

	.vault-frame.danger-3 {
		outline: 2px solid #ff1744;
		box-shadow: 0 0 24px rgba(255, 23, 68, 0.65), inset 0 0 20px rgba(255, 23, 68, 0.22);
	}

	.vault-frame.phase-exploded {
		outline: 2px solid #ef4444;
		box-shadow: 0 0 28px rgba(239, 68, 68, 0.75);
	}

	.vault-grid {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 4px;
	}

	.vault-tile {
		position: relative;
		aspect-ratio: 1;
		border-radius: 0;
		border-top: 2px solid #94a3b8;
		border-left: 2px solid #94a3b8;
		border-right: 2px solid #0f172a;
		border-bottom: 2px solid #0f172a;
		background: #1e293b;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.vault-tile.state-hidden:hover:not(:disabled) {
		background: #27364f;
		outline: 1px solid #38bdf8;
	}

	.vault-tile.scanning {
		background: #713f12;
		outline: 2px solid #fde047;
	}

	.vault-tile.state-gem {
		background: #064e3b;
		border-top: 2px solid #022c22;
		border-left: 2px solid #022c22;
		border-right: 2px solid #4ade80;
		border-bottom: 2px solid #4ade80;
	}

	.vault-tile.state-bomb {
		background: #7f1d1d;
		border-top: 2px solid #450a0a;
		border-left: 2px solid #450a0a;
		border-right: 2px solid #fca5a5;
		border-bottom: 2px solid #fca5a5;
	}

	.vault-tile:disabled:not(.state-gem):not(.state-bomb) {
		cursor: default;
		opacity: 0.78;
	}

	.tile-core {
		width: 8px;
		height: 8px;
		border-radius: 0;
		background: rgba(56, 189, 248, 0.28);
		border: 1px solid rgba(56, 189, 248, 0.5);
	}

	.scan-ring {
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: 2px solid #fde047;
		border-top-color: transparent;
		animation: spinScan 0.3s linear infinite;
	}

	@keyframes spinScan {
		to {
			transform: rotate(360deg);
		}
	}

	.tile-emoji {
		font-size: 20px;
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
			transform: scale(1.3);
		}
		100% {
			transform: scale(1);
		}
	}

	.telemetry-col {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 7px;
	}

	.risk-card {
		background: #d4d0c8;
		border: 2px groove #ffffff;
		border-radius: 0;
		padding: 7px 9px;
		color: #000000;
	}

	.ladder-card {
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		border-radius: 0;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.card-cap {
		display: block;
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #000080;
		margin-bottom: 4px;
	}

	.risk-pills {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 5px;
	}

	.risk-pill {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 5px 4px;
		border-radius: 0;
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		color: #000000;
		cursor: pointer;
		font-family: inherit;
	}

	.risk-pill strong {
		font-size: 10.5px;
	}

	.risk-pill span {
		font-size: 8.5px;
		color: #4b5563;
		margin-top: 1px;
	}

	.risk-pill.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.risk-pill.active span {
		color: #bae6fd;
	}

	.risk-pill:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.ladder-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 10.5px;
		color: #cbd5e1;
	}

	.mult-val {
		font-family: 'Courier New', monospace;
		font-size: 15px;
		color: #38bdf8;
	}

	.gems-val {
		font-family: 'Courier New', monospace;
		font-size: 13px;
		color: #4ade80;
	}

	.ladder-divider {
		height: 1px;
		background: rgba(255, 255, 255, 0.14);
	}

	.ladder-row.highlight strong {
		color: #ffd700;
		font-family: 'Courier New', monospace;
	}

	.vault-action-btn {
		padding: 10px 12px;
		border-radius: 0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 12.5px;
		font-weight: 900;
		cursor: pointer;
	}

	.vault-action-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.vault-action-btn.arm {
		background: #000080;
		color: #ffff00;
	}

	.vault-action-btn.cashout {
		background: #16a34a;
		color: #ffffff;
	}

	.vault-action-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.mines-status {
		text-align: center;
		font-size: 11px;
		font-weight: bold;
		padding: 4px 8px;
		border-radius: 0;
		background: #ffffe1;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		color: #111111;
	}

	.mines-status.phase-exploded {
		background: #ffebee;
		color: #b71c1c;
	}

	.mines-status.phase-cashed_out {
		background: #e8f5e9;
		color: #1b5e20;
	}

	@media (max-width: 720px) {
		.mines-layout {
			grid-template-columns: 1fr;
		}
	}
</style>
