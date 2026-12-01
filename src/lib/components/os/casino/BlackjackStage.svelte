<script lang="ts">
	import { getContext } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	export interface PlayingCard {
		rank: string;
		suit: string;
		value: number;
	}

	interface Props {
		phase: 'betting' | 'player' | 'dealer' | 'done';
		playerHand: PlayingCard[];
		dealerHand: PlayingCard[];
		currentBet: number;
		selectedWager: number;
		chips: number;
		message: string;
		dealerAvatarSrc: string;
		spaceTrigger?: number;
		onDeal: () => void;
		onHit: () => void;
		onStand: () => void;
		onDoubleDown: () => void;
	}

	let {
		phase,
		playerHand,
		dealerHand,
		currentBet,
		selectedWager,
		chips,
		message,
		dealerAvatarSrc,
		spaceTrigger = 0,
		onDeal,
		onHit,
		onStand,
		onDoubleDown
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	let prevPhase: Props['phase'] = 'betting';
	let lastHandledSpace = 0;

	function calcTotal(hand: PlayingCard[]): { total: number; soft: boolean } {
		let sum = 0;
		let aces = 0;
		for (const c of hand) {
			sum += c.value;
			if (c.rank === 'A') aces++;
		}
		while (sum > 21 && aces > 0) {
			sum -= 10;
			aces--;
		}
		return { total: sum, soft: aces > 0 && sum <= 21 };
	}

	const playerScore = $derived(calcTotal(playerHand));
	const dealerFullScore = $derived(calcTotal(dealerHand));
	const holeHidden = $derived(phase === 'player' && dealerHand.length >= 2);
	const dealerVisibleScore = $derived(
		holeHidden ? (dealerHand[0]?.value || 0) : dealerFullScore.total
	);

	const isNaturalBJ = $derived(playerHand.length === 2 && playerScore.total === 21);
	const canDouble = $derived(phase === 'player' && playerHand.length === 2 && chips >= currentBet);

	function isRedSuit(suit: string): boolean {
		return suit === '♥' || suit === '♦';
	}

	$effect(() => {
		if (phase === 'player' || phase === 'dealer') {
			fx?.setMood('active');
		}
		if (phase !== prevPhase) {
			const old = prevPhase;
			prevPhase = phase;
			if (phase === 'done' && old !== 'betting') {
				const pTot = playerScore.total;
				const dTot = dealerFullScore.total;
				if (isNaturalBJ && dTot !== 21) {
					const win = Math.round(currentBet * 2.2);
					casinoAudio.playWinFanfare('jackpot');
					fx?.triggerWinFx('jackpot', win, 'BLACKJACK 21!');
				} else if (pTot <= 21 && (dTot > 21 || pTot > dTot)) {
					const win = Math.round(currentBet * 1.9);
					casinoAudio.playWinFanfare('big');
					fx?.triggerWinFx('big', win, 'YOU WIN THE HAND!');
				} else if (pTot === dTot && pTot >= 19 && pTot <= 21) {
					casinoAudio.playChipClack(2);
					fx?.setMood('idle');
				} else {
					casinoAudio.playLossThud();
					fx?.triggerLossFx(pTot > 21 ? 'BUSTED!' : 'DEALER WINS');
				}
			}
		}
	});

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (phase === 'betting' || phase === 'done') onDeal();
			else if (phase === 'player') onHit();
		}
	});
</script>

<div class="bj-stage">
	<div class="felt-table">
		<!-- Top Row: Unicorn Dealer + Shoe -->
		<div class="dealer-row">
			<div class="dealer-medallion">
				<img src={dealerAvatarSrc || '/unicorn.png'} alt="Unicorn Dealer" class="dealer-img" />
				<div class="dealer-bubble">
					<strong>🦄 UNICORN HOUSE DEALER</strong>
					<span>{message}</span>
				</div>
			</div>

			<div class="card-shoe" title="6-Deck Casino Shoe">
				<div class="shoe-deck"></div>
				<span>SHOE</span>
			</div>
		</div>

		<!-- Dealer Hand Zone -->
		<div class="hand-zone">
			<div class="zone-header">
				<span class="zone-title">DEALER HAND</span>
				<span class="score-pill {holeHidden ? '' : dealerVisibleScore > 21 ? 'bust' : ''}">
					{#if dealerHand.length === 0}
						–
					{:else if holeHidden}
						{dealerVisibleScore} + ?
					{:else}
						{dealerVisibleScore}
						{dealerVisibleScore > 21 ? ' BUST' : ''}
					{/if}
				</span>
			</div>

			<div class="cards-fan">
				{#if dealerHand.length === 0}
					<div class="card-ghost">DEALER</div>
					<div class="card-ghost">21</div>
				{:else}
					{#each dealerHand as card, idx}
						{@const isHiddenHole = idx === 1 && holeHidden}
						<div
							class="playing-card-wrap {isHiddenHole ? 'flipped-back' : ''}"
							style="animation-delay: {idx * 90}ms;"
						>
							<div class="playing-card-inner">
								<!-- Front Face -->
								<div class="card-face front {isRedSuit(card.suit) ? 'red' : 'black'}">
									<div class="corner tl">
										<span>{card.rank}</span>
										<span>{card.suit}</span>
									</div>
									<div class="center-pip">{card.suit}</div>
									<div class="corner br">
										<span>{card.rank}</span>
										<span>{card.suit}</span>
									</div>
								</div>
								<!-- Gold-Foil Back -->
								<div class="card-face back">
									<div class="back-filigree">🦄</div>
								</div>
							</div>
						</div>
					{/each}
				{/if}
			</div>
		</div>

		<!-- Curved Printed Felt Arc & Center Bet Pot -->
		<div class="felt-arc-band">
			<span class="arc-copy">BLACKJACK PAYS 2.2× &nbsp;•&nbsp; DEALER STANDS ON ALL 17s</span>
			<div class="bet-circle {phase !== 'betting' ? 'active' : ''}">
				<span class="bet-circle-label">POT</span>
				<strong class="bet-circle-val">
					{(phase === 'betting' ? selectedWager : currentBet).toLocaleString()} $UWU
				</strong>
			</div>
		</div>

		<!-- Player Hand Zone -->
		<div class="hand-zone">
			<div class="zone-header">
				<span class="zone-title">YOUR HAND</span>
				<span
					class="score-pill player {playerScore.total > 21
						? 'bust'
						: isNaturalBJ
							? 'bj'
							: ''}"
				>
					{#if playerHand.length === 0}
						–
					{:else if isNaturalBJ}
						🃏 21 BLACKJACK!
					{:else if playerScore.total > 21}
						💥 {playerScore.total} BUST
					{:else}
						{playerScore.soft ? `Soft ${playerScore.total}` : playerScore.total}
					{/if}
				</span>
			</div>

			<div class="cards-fan">
				{#if playerHand.length === 0}
					<div class="card-ghost">YOU</div>
					<div class="card-ghost">21</div>
				{:else}
					{#each playerHand as card, idx}
						<div class="playing-card-wrap" style="animation-delay: {idx * 90}ms;">
							<div class="playing-card-inner">
								<div class="card-face front {isRedSuit(card.suit) ? 'red' : 'black'}">
									<div class="corner tl">
										<span>{card.rank}</span>
										<span>{card.suit}</span>
									</div>
									<div class="center-pip">{card.suit}</div>
									<div class="corner br">
										<span>{card.rank}</span>
										<span>{card.suit}</span>
									</div>
								</div>
								<div class="card-face back">
									<div class="back-filigree">🦄</div>
								</div>
							</div>
						</div>
					{/each}
				{/if}
			</div>
		</div>
	</div>

	<!-- Oversized Action Strip -->
	<div class="bj-controls">
		{#if phase === 'betting' || phase === 'done'}
			<button type="button" class="bj-btn deal" onclick={onDeal}>
				🃏 {phase === 'done' ? 'DEAL NEXT HAND' : 'DEAL CARDS'} ({selectedWager.toLocaleString()} $UWU) [SPACE]
			</button>
		{:else if phase === 'dealer'}
			<button type="button" class="bj-btn dealer-wait" disabled>
				⏳ DEALER REVEALING HAND...
			</button>
		{:else}
			<button type="button" class="bj-btn hit" onclick={onHit}>➕ HIT [SPACE]</button>
			<button type="button" class="bj-btn stand" onclick={onStand}>✋ STAND</button>
			<button type="button" class="bj-btn double" disabled={!canDouble} onclick={onDoubleDown}>
				⚡ DOUBLE 2×
			</button>
		{/if}
	</div>
</div>

<style>
	.bj-stage {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.felt-table {
		position: relative;
		background: radial-gradient(ellipse at 50% 30%, #0f6844 0%, #063d27 65%, #032215 100%);
		border: 4px solid #78350f;
		box-shadow:
			inset 0 0 0 2px rgba(250, 204, 21, 0.35),
			inset 0 0 42px rgba(0, 0, 0, 0.7),
			0 8px 24px rgba(0, 0, 0, 0.6);
		border-radius: 22px;
		padding: 12px 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.dealer-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.dealer-medallion {
		display: flex;
		align-items: center;
		gap: 10px;
		background: rgba(2, 6, 23, 0.58);
		border: 1px solid rgba(250, 204, 21, 0.45);
		border-radius: 12px;
		padding: 6px 12px 6px 8px;
		flex: 1;
	}

	.dealer-img {
		width: 44px;
		height: 44px;
		object-fit: contain;
		image-rendering: pixelated;
		filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.7));
	}

	.dealer-bubble {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.dealer-bubble strong {
		font-size: 10px;
		letter-spacing: 0.06em;
		color: #fde047;
	}

	.dealer-bubble span {
		font-size: 12px;
		font-weight: 700;
		color: #f8fafc;
	}

	.card-shoe {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		background: rgba(15, 23, 42, 0.75);
		border: 1.5px solid rgba(250, 204, 21, 0.4);
		border-radius: 8px;
		padding: 6px 10px;
		font-size: 8.5px;
		font-weight: 900;
		color: #fde047;
		letter-spacing: 0.08em;
	}

	.shoe-deck {
		width: 28px;
		height: 18px;
		border-radius: 3px;
		background: repeating-linear-gradient(
			90deg,
			#7f1d1d 0px,
			#991b1b 3px,
			#fde68a 4px,
			#7f1d1d 5px
		);
		border: 1px solid #fde047;
	}

	.hand-zone {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
	}

	.zone-header {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.zone-title {
		font-size: 10px;
		font-weight: 900;
		letter-spacing: 0.1em;
		color: rgba(254, 240, 138, 0.75);
	}

	.score-pill {
		font-family: 'Courier New', monospace;
		font-size: 12px;
		font-weight: 900;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(2, 6, 23, 0.75);
		border: 1px solid rgba(255, 255, 255, 0.25);
		color: #f8fafc;
	}

	.score-pill.player {
		border-color: #38bdf8;
		color: #7dd3fc;
	}

	.score-pill.bj {
		background: linear-gradient(135deg, #ca8a04, #eab308);
		border-color: #fef08a;
		color: #111827;
	}

	.score-pill.bust {
		background: #991b1b;
		border-color: #fca5a5;
		color: #fecaca;
	}

	.cards-fan {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		min-height: 98px;
		flex-wrap: wrap;
	}

	.card-ghost {
		width: 68px;
		height: 96px;
		border-radius: 9px;
		border: 2px dashed rgba(254, 240, 138, 0.24);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 10px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: rgba(254, 240, 138, 0.28);
	}

	/* 3D Playing Cards */
	.playing-card-wrap {
		width: 68px;
		height: 96px;
		perspective: 700px;
		animation: cardSlideIn 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	@keyframes cardSlideIn {
		from {
			opacity: 0;
			transform: translate(32px, -26px) scale(0.72) rotate(8deg);
		}
		to {
			opacity: 1;
			transform: translate(0, 0) scale(1) rotate(0deg);
		}
	}

	.playing-card-inner {
		position: relative;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
		transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.playing-card-wrap.flipped-back .playing-card-inner {
		transform: rotateY(180deg);
	}

	.card-face {
		position: absolute;
		inset: 0;
		backface-visibility: hidden;
		border-radius: 9px;
		box-shadow: 0 6px 14px rgba(0, 0, 0, 0.55);
	}

	.card-face.front {
		background: linear-gradient(160deg, #ffffff 0%, #f1f5f9 100%);
		border: 1.5px solid #cbd5e1;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 5px;
	}

	.card-face.front.red {
		color: #dc2626;
	}

	.card-face.front.black {
		color: #0f172a;
	}

	.corner {
		position: absolute;
		display: flex;
		flex-direction: column;
		align-items: center;
		line-height: 0.95;
		font-size: 12px;
		font-weight: 900;
	}

	.corner.tl {
		top: 5px;
		left: 6px;
	}

	.corner.br {
		bottom: 5px;
		right: 6px;
		transform: rotate(180deg);
	}

	.center-pip {
		font-size: 30px;
		line-height: 1;
	}

	.card-face.back {
		transform: rotateY(180deg);
		background: repeating-linear-gradient(
			45deg,
			#312e81 0px,
			#312e81 6px,
			#4338ca 6px,
			#4338ca 12px
		);
		border: 2.5px solid #fde047;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.back-filigree {
		width: 40px;
		height: 54px;
		border: 1.5px solid rgba(254, 240, 138, 0.65);
		border-radius: 6px;
		background: rgba(15, 23, 42, 0.65);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 22px;
	}

	.felt-arc-band {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		border-top: 1px solid rgba(253, 224, 71, 0.25);
		border-bottom: 1px solid rgba(253, 224, 71, 0.25);
		padding: 5px 10px;
	}

	.arc-copy {
		font-size: 10px;
		font-weight: 900;
		letter-spacing: 0.1em;
		color: rgba(254, 240, 138, 0.72);
	}

	.bet-circle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 3px 12px;
		border-radius: 999px;
		border: 2px dashed rgba(253, 224, 71, 0.55);
		background: rgba(0, 0, 0, 0.35);
	}

	.bet-circle.active {
		border-style: solid;
		border-color: #fde047;
		box-shadow: 0 0 14px rgba(250, 204, 21, 0.35);
	}

	.bet-circle-label {
		font-size: 9px;
		font-weight: 900;
		color: #94a3b8;
	}

	.bet-circle-val {
		font-family: 'Courier New', monospace;
		font-size: 12px;
		color: #fde047;
	}

	.bj-controls {
		display: flex;
		gap: 10px;
	}

	.bj-btn {
		flex: 1;
		padding: 13px 14px;
		border-radius: 10px;
		border: 2px solid transparent;
		font-family: inherit;
		font-size: 13.5px;
		font-weight: 900;
		letter-spacing: 0.04em;
		cursor: pointer;
		transition: transform 100ms ease, filter 100ms ease;
	}

	.bj-btn:hover:not(:disabled) {
		transform: translateY(-1px);
		filter: brightness(1.08);
	}

	.bj-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.bj-btn.deal {
		background: linear-gradient(135deg, #d97706, #eab308);
		border-color: #fef08a;
		color: #111827;
	}

	.bj-btn.hit {
		background: linear-gradient(135deg, #0284c7, #0ea5e9);
		border-color: #bae6fd;
		color: #ffffff;
	}

	.bj-btn.stand {
		background: linear-gradient(135deg, #16a34a, #22c55e);
		border-color: #bbf7d0;
		color: #052e16;
	}

	.bj-btn.double {
		background: linear-gradient(135deg, #9333ea, #c026d3);
		border-color: #f5d0fe;
		color: #ffffff;
	}

	.bj-btn.dealer-wait {
		background: rgba(15, 23, 42, 0.85);
		border-color: rgba(250, 204, 21, 0.4);
		color: #fde047;
	}
</style>
