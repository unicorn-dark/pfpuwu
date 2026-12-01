<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	interface SlotOutcome {
		seq: number;
		bet: number;
		reels: [string, string, string];
	}

	interface Props {
		displayReels: [string, string, string];
		isSpinning: boolean;
		selectedWager: number;
		message: string;
		activeSpin: SlotOutcome | null;
		spaceTrigger?: number;
		onRequestSpin: () => void;
		onResolveSpin: (seq: number) => void;
	}

	let {
		displayReels,
		isSpinning,
		selectedWager,
		message,
		activeSpin,
		spaceTrigger = 0,
		onRequestSpin,
		onResolveSpin
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	const PAYTABLE = [
		{ icon: '🦄', label: 'TRIPLE UNICORN', mult: '60×', key: '🦄' },
		{ icon: '💎', label: 'TRIPLE DIAMOND', mult: '30×', key: '💎' },
		{ icon: '🚀', label: 'TRIPLE ROCKET', mult: '15×', key: '🚀' },
		{ icon: '🐸', label: 'TRIPLE PEPE', mult: '8×', key: '🐸' },
		{ icon: '🍒', label: 'TRIPLE CHERRY', mult: '4×', key: '🍒' },
		{ icon: '✨', label: 'FRONT PAIR (NO 💀)', mult: '1.6×', key: 'PAIR' }
	];

	const STRIP_POOL = ['🦄', '🍒', '💀', '🐸', '🚀', '💎', '💀', '🍒', '🐸', '💀', '🚀', '🍒'];
	const CELL_H = 56;

	let reelStrips = $state<[string[], string[], string[]]>([
		['🚀', '🍒', '🐸'],
		['💎', '🐸', '🍒'],
		['🦄', '🚀', '🍒']
	]);
	let reelOffsets = $state<[number, number, number]>([0, 0, 0]);
	let reelDurations = $state<[number, number, number]>([0, 0, 0]);
	let reelRolling = $state<[boolean, boolean, boolean]>([false, false, false]);
	let leverPulled = $state(false);
	let nearMissActive = $state(false);
	let winningKey = $state<string | null>(null);
	let lastHandledSeq = 0;
	let lastHandledSpace = 0;
	let timers: number[] = [];

	// Keep initial idle payline synced to displayReels when returning to Slots tab
	$effect(() => {
		const [r0, r1, r2] = displayReels;
		if (lastHandledSeq === 0 && !isSpinning) {
			reelDurations = [0, 0, 0];
			reelOffsets = [0, 0, 0];
			reelStrips = [
				['🚀', r0, '🍒'],
				['💎', r1, '🐸'],
				['🦄', r2, '💀']
			];
		}
	});

	function clearAllTimers() {
		for (const t of timers) clearTimeout(t);
		timers = [];
	}

	function buildStripForTarget(targetSymbol: string, cycles: number): string[] {
		const arr: string[] = [];
		for (let i = 0; i < cycles; i++) {
			arr.push(STRIP_POOL[Math.floor(Math.random() * STRIP_POOL.length)]);
		}
		// Neighbor above, exact centered target, neighbor below
		arr.push(STRIP_POOL[Math.floor(Math.random() * STRIP_POOL.length)]);
		arr.push(targetSymbol);
		arr.push(STRIP_POOL[Math.floor(Math.random() * STRIP_POOL.length)]);
		return arr;
	}

	$effect(() => {
		if (!activeSpin || activeSpin.seq === lastHandledSeq) return;
		lastHandledSeq = activeSpin.seq;
		const { seq, bet, reels } = activeSpin;
		const isNearMiss = reels[0] !== '💀' && reels[0] === reels[1];

		clearAllTimers();
		winningKey = null;
		nearMissActive = false;
		leverPulled = true;
		casinoAudio.playSlotLeverPull();
		fx?.setMood('active');

		timers.push(
			window.setTimeout(() => {
				leverPulled = false;
			}, 340)
		);

		const strip1 = buildStripForTarget(reels[0], 14);
		const strip2 = buildStripForTarget(reels[1], 22);
		const strip3 = buildStripForTarget(reels[2], isNearMiss ? 36 : 29);

		// Reset transforms immediately to top of each strip
		reelDurations = [0, 0, 0];
		reelStrips = [strip1, strip2, strip3];
		reelOffsets = [0, 0, 0];
		reelRolling = [true, true, true];

		const d1 = 840;
		const d2 = 1440;
		const d3 = isNearMiss ? 2680 : 2040;

		// Tick cadence while spinning
		for (let ms = 90; ms < d3 - 140; ms += 95) {
			timers.push(
				window.setTimeout(() => {
					casinoAudio.playSlotReelTick(340 + (ms % 400) * 0.4);
				}, ms)
			);
		}

		// Kick off CSS vertical reel glide on next frame
		timers.push(
			window.setTimeout(() => {
				reelDurations = [d1, d2, d3];
				reelOffsets = [
					-(strip1.length - 3) * CELL_H,
					-(strip2.length - 3) * CELL_H,
					-(strip3.length - 3) * CELL_H
				];
			}, 25)
		);

		// Lock Reel 1
		timers.push(
			window.setTimeout(() => {
				reelRolling = [false, reelRolling[1], reelRolling[2]];
				casinoAudio.playSlotReelLock(0);
			}, d1)
		);

		// Lock Reel 2 + check Near-Miss Suspense!
		timers.push(
			window.setTimeout(() => {
				reelRolling = [false, false, reelRolling[2]];
				casinoAudio.playSlotReelLock(1);
				if (isNearMiss) {
					nearMissActive = true;
					fx?.setMood('tension');
					casinoAudio.playNearMissSuspense();
				}
			}, d2)
		);

		// Lock Reel 3 + Resolve Payout!
		timers.push(
			window.setTimeout(() => {
				reelRolling = [false, false, false];
				nearMissActive = false;
				casinoAudio.playSlotReelLock(2);
				onResolveSpin(seq);

				const [r1, r2, r3] = reels;
				if (r1 !== '💀' && r1 === r2 && r2 === r3) {
					const multMap: Record<string, number> = {
						'🍒': 4,
						'🐸': 8,
						'🚀': 15,
						'💎': 30,
						'🦄': 60
					};
					const mult = multMap[r1] || 5;
					const payout = bet * mult;
					winningKey = r1;
					const tier = mult >= 15 ? 'jackpot' : 'big';
					casinoAudio.playWinFanfare(tier);
					fx?.triggerWinFx(tier, payout, `TRIPLE ${r1} ${mult}×!`);
				} else if (r1 !== '💀' && r1 === r2) {
					const payout = Math.round(bet * 1.6);
					winningKey = 'PAIR';
					casinoAudio.playWinFanfare('small');
					fx?.triggerWinFx('small', payout);
				} else {
					casinoAudio.playLossThud();
					fx?.setMood('idle');
				}
			}, d3)
		);
	});

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (!isSpinning) onRequestSpin();
		}
	});

	onDestroy(() => {
		clearAllTimers();
	});
</script>

<div class="slots-stage">
	<!-- Backlit Vegas Paytable Glass -->
	<div class="paytable-glass">
		{#each PAYTABLE as row}
			<div class="pay-card {winningKey === row.key ? 'lit' : ''}">
				<span class="pay-icon">{row.icon}</span>
				<span class="pay-label">{row.label}</span>
				<strong class="pay-mult">{row.mult}</strong>
			</div>
		{/each}
	</div>

	<!-- Chrome Slot Machine Deck + Pullable Side Lever -->
	<div class="machine-deck-row">
		<div class="reels-chassis {nearMissActive ? 'suspense' : ''} {winningKey ? 'winner' : ''}">
			<!-- Horizontal Laser Payline -->
			<div class="payline-beam {winningKey ? 'blazing' : ''}"></div>

			<div class="reels-trio">
				{#each [0, 1, 2] as idx}
					<div
						class="reel-window {reelRolling[idx] ? 'rolling' : 'locked'} {idx === 2 && nearMissActive ? 'nearmiss-reel' : ''}"
					>
						<div
							class="reel-strip"
							style="transform: translateY({reelOffsets[idx]}px); transition: transform {reelDurations[idx]}ms cubic-bezier(0.14, 0.94, 0.28, 1);"
						>
							{#each reelStrips[idx] as sym}
								<div class="reel-cell">{sym}</div>
							{/each}
						</div>
						<div class="cylinder-shade"></div>
					</div>
				{/each}
			</div>

			{#if nearMissActive}
				<div class="nearmiss-banner">⚡ JACKPOT NEAR-MISS! COME ON REEL 3! ⚡</div>
			{/if}
		</div>

		<!-- Interactive 3D Chrome Side Lever -->
		<button
			type="button"
			class="chrome-lever-mount {leverPulled ? 'pulled' : ''}"
			disabled={isSpinning}
			title="Pull Slot Lever"
			onclick={() => {
				if (!isSpinning) onRequestSpin();
			}}
		>
			<div class="lever-shaft"></div>
			<div class="lever-ball"></div>
			<span class="lever-tag">PULL</span>
		</button>
	</div>

	<button
		type="button"
		class="spin-big-btn"
		disabled={isSpinning}
		onclick={onRequestSpin}
	>
		{#if isSpinning}
			{nearMissActive ? '🔥 LOCKING FINAL REEL...' : '🎰 REELS SPINNING...'}
		{:else}
			🎰 PULL LEVER &amp; SPIN ({selectedWager.toLocaleString()} $UWU) [SPACE]
		{/if}
	</button>

	<div class="slot-status {winningKey ? 'win' : ''}">{message}</div>
</div>

<style>
	.slots-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.paytable-glass {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 4px;
		background: #0a0714;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		border-radius: 0;
		padding: 4px;
	}

	.pay-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		padding: 3px 2px;
		border-radius: 0;
		background: rgba(255, 255, 255, 0.04);
		border: 1px solid rgba(255, 255, 255, 0.1);
		transition: transform 140ms ease, box-shadow 140ms ease;
	}

	.pay-card.lit {
		background: rgba(250, 204, 21, 0.25);
		border-color: #fde047;
		box-shadow: 0 0 12px rgba(250, 204, 21, 0.7);
		animation: payFlash 0.35s infinite alternate;
	}

	@keyframes payFlash {
		from {
			filter: brightness(1);
		}
		to {
			filter: brightness(1.35);
		}
	}

	.pay-icon {
		font-size: 14px;
		line-height: 1;
	}

	.pay-label {
		font-size: 7.5px;
		font-weight: 800;
		color: #cbd5e1;
		margin-top: 1px;
		white-space: nowrap;
	}

	.pay-mult {
		font-family: 'Courier New', monospace;
		font-size: 11px;
		color: #ffd700;
	}

	.machine-deck-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.reels-chassis {
		position: relative;
		flex: 1;
		background: linear-gradient(180deg, #1b1208 0%, #09060e 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		outline: 2px solid #ca8a04;
		border-radius: 0;
		padding: 10px 14px;
		box-shadow: inset 0 0 28px rgba(0, 0, 0, 0.95);
	}

	.reels-chassis.suspense {
		outline-color: #ff1744;
		box-shadow: inset 0 0 32px rgba(255, 23, 68, 0.45), 0 0 24px rgba(255, 23, 68, 0.65);
	}

	.reels-chassis.winner {
		outline-color: #ffd700;
		box-shadow: inset 0 0 32px rgba(255, 215, 0, 0.28), 0 0 24px rgba(255, 215, 0, 0.55);
	}

	.payline-beam {
		position: absolute;
		left: 6px;
		right: 6px;
		top: 50%;
		height: 2px;
		background: rgba(250, 204, 21, 0.4);
		transform: translateY(-50%);
		z-index: 6;
		pointer-events: none;
	}

	.payline-beam.blazing {
		height: 3px;
		background: #fde047;
		box-shadow: 0 0 14px #fde047, 0 0 24px #00e5ff;
	}

	.reels-trio {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 10px;
	}

	.reel-window {
		position: relative;
		box-sizing: content-box;
		height: 168px; /* 3 * 56px CELL_H -> middle row centered pixel-exact */
		overflow: hidden;
		border-radius: 0;
		background: linear-gradient(180deg, #e2e8f0, #ffffff 50%, #cbd5e1);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		box-shadow: inset 0 12px 16px rgba(0, 0, 0, 0.45), inset 0 -12px 16px rgba(0, 0, 0, 0.45);
	}

	.reel-window.nearmiss-reel {
		outline: 2px solid #ff1744;
		box-shadow: 0 0 18px rgba(255, 23, 68, 0.9), inset 0 0 18px rgba(250, 204, 21, 0.5);
	}

	.reel-strip {
		display: flex;
		flex-direction: column;
		will-change: transform;
	}

	.reel-window.rolling .reel-cell {
		filter: blur(0.6px);
	}

	.reel-cell {
		box-sizing: border-box;
		flex-shrink: 0;
		height: 56px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 36px;
		user-select: none;
		border-bottom: 1px dashed rgba(15, 23, 42, 0.14);
	}

	.cylinder-shade {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: linear-gradient(
			180deg,
			rgba(2, 6, 23, 0.78) 0%,
			rgba(2, 6, 23, 0.15) 30%,
			rgba(255, 255, 255, 0) 50%,
			rgba(2, 6, 23, 0.15) 70%,
			rgba(2, 6, 23, 0.78) 100%
		);
	}

	.nearmiss-banner {
		position: absolute;
		bottom: 4px;
		left: 50%;
		transform: translateX(-50%);
		background: #b71c1c;
		color: #ffff00;
		padding: 2px 10px;
		border: 1px solid #ffff00;
		border-radius: 0;
		font-size: 10px;
		font-weight: 900;
		letter-spacing: 0.05em;
		white-space: nowrap;
		z-index: 8;
		animation: payFlash 0.24s infinite alternate;
	}

	/* Classic Win98 Chrome Side Lever */
	.chrome-lever-mount {
		position: relative;
		width: 44px;
		height: 152px;
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		border-radius: 0;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		padding-bottom: 6px;
		flex-shrink: 0;
	}

	.chrome-lever-mount:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.lever-shaft {
		position: absolute;
		bottom: 36px;
		width: 7px;
		height: 82px;
		border-radius: 0;
		background: linear-gradient(90deg, #64748b, #f8fafc, #475569);
		transform-origin: bottom center;
		transition: transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.lever-ball {
		position: absolute;
		top: 14px;
		width: 24px;
		height: 24px;
		border-radius: 50%;
		background: radial-gradient(circle at 32% 28%, #fecaca, #dc2626 58%, #7f1d1d);
		box-shadow: 0 3px 8px rgba(0, 0, 0, 0.65);
		transition: transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.chrome-lever-mount.pulled .lever-shaft {
		transform: scaleY(0.35) rotateX(40deg);
	}

	.chrome-lever-mount.pulled .lever-ball {
		transform: translateY(62px) scale(1.08);
	}

	.lever-tag {
		font-size: 9px;
		font-weight: 900;
		color: #000080;
		letter-spacing: 0.05em;
	}

	.spin-big-btn {
		padding: 9px 14px;
		border-radius: 0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		background: linear-gradient(135deg, #ca8a04, #eab308);
		color: #111827;
		font-family: inherit;
		font-size: 13px;
		font-weight: 900;
		letter-spacing: 0.03em;
		cursor: pointer;
	}

	.spin-big-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.spin-big-btn:disabled {
		opacity: 0.65;
		cursor: not-allowed;
	}

	.slot-status {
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

	.slot-status.win {
		background: #e8f5e9;
		color: #1b5e20;
	}

	@media (max-width: 680px) {
		.paytable-glass {
			grid-template-columns: repeat(3, 1fr);
		}
		.chrome-lever-mount {
			display: none;
		}
	}
</style>
