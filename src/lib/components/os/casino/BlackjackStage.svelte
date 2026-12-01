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
		<!-- Compact Top Strip: Unicorn Dealer + Pot + Shoe -->
		<div class="dealer-row">
			<div class="dealer-medallion">
				<img src={dealerAvatarSrc || '/unicorn.png'} alt="Unicorn Dealer" class="dealer-img" />
				<div class="dealer-bubble">
					<strong>🦄 HOUSE DEALER</strong>
					<span>{message}</span>
				</div>
			</div>

			<div class="bet-circle {phase !== 'betting' ? 'active' : ''}">
				<span class="bet-circle-label">POT:</span>
				<strong class="bet-circle-val">
					{(phase === 'betting' ? selectedWager : currentBet).toLocaleString()} $UWU
				</strong>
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

		<!-- Slim Printed Felt Rule Divider -->
		<div class="felt-rule-line">BLACKJACK PAYS 2.2× &nbsp;•&nbsp; DEALER STANDS ON ALL 17s</div>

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

	<!-- Classic Win98 Casino Action Strip -->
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
		gap: 6px;
	}

	.felt-table {
		position: relative;
		background: radial-gradient(ellipse at 50% 35%, #0f6844 0%, #063d27 70%, #032215 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		box-shadow: inset 0 0 0 2px rgba(250, 204, 21, 0.35), inset 0 0 28px rgba(0, 0, 0, 0.72);
		border-radius: 0;
		padding: 7px 10px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.dealer-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.dealer-medallion {
		display: flex;
		align-items: center;
		gap: 8px;
		background: rgba(2, 6, 23, 0.72);
		border-top: 1px solid #404040;
		border-left: 1px solid #404040;
		border-right: 1px solid #9ca3af;
		border-bottom: 1px solid #9ca3af;
		border-radius: 0;
		padding: 3px 8px 3px 5px;
		flex: 1;
		min-width: 0;
	}

	.dealer-img {
		width: 32px;
		height: 32px;
		object-fit: contain;
		image-rendering: pixelated;
		filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7));
		flex-shrink: 0;
	}

	.dealer-bubble {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.dealer-bubble strong {
		font-size: 9px;
		letter-spacing: 0.05em;
		color: #ffd700;
	}

	.dealer-bubble span {
		font-size: 11px;
		font-weight: 700;
		color: #f8fafc;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bet-circle {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border-radius: 0;
		border: 2px dashed rgba(253, 224, 71, 0.55);
		background: rgba(0, 0, 0, 0.45);
		flex-shrink: 0;
	}

	.bet-circle.active {
		border-style: solid;
		border-color: #ffd700;
	}

	.bet-circle-label {
		font-size: 9px;
		font-weight: bold;
		color: #cbd5e1;
	}

	.bet-circle-val {
		font-family: 'Courier New', monospace;
		font-size: 11.5px;
		color: #ffd700;
	}

	.card-shoe {
		display: flex;
		align-items: center;
		gap: 5px;
		background: rgba(15, 23, 42, 0.85);
		border: 1.5px solid rgba(250, 204, 21, 0.45);
		border-radius: 0;
		padding: 4px 7px;
		font-size: 8.5px;
		font-weight: 900;
		color: #fde047;
		letter-spacing: 0.06em;
		flex-shrink: 0;
	}

	.shoe-deck {
		width: 22px;
		height: 14px;
		border-radius: 0;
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
		gap: 4px;
	}

	.zone-header {
		display: flex;
		align-items: center;
		gap: 7px;
	}

	.zone-title {
		font-size: 9.5px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: rgba(254, 240, 138, 0.82);
	}

	.score-pill {
		font-family: 'Courier New', monospace;
		font-size: 11px;
		font-weight: 900;
		padding: 1px 7px;
		border-radius: 0;
		background: #060b19;
		border: 1px solid rgba(255, 255, 255, 0.35);
		color: #f8fafc;
	}

	.score-pill.player {
		border-color: #38bdf8;
		color: #7dd3fc;
	}

	.score-pill.bj {
		background: #eab308;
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
		gap: 8px;
		min-height: 78px;
		flex-wrap: wrap;
	}

	.card-ghost {
		width: 54px;
		height: 76px;
		border-radius: 3px;
		border: 1.5px dashed rgba(254, 240, 138, 0.28);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: rgba(254, 240, 138, 0.32);
	}

	/* 3D Playing Cards — Crisp Compact Casino Ratio */
	.playing-card-wrap {
		width: 54px;
		height: 76px;
		perspective: 700px;
		animation: cardSlideIn 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	@keyframes cardSlideIn {
		from {
			opacity: 0;
			transform: translate(26px, -20px) scale(0.75) rotate(8deg);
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
		transition: transform 400ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.playing-card-wrap.flipped-back .playing-card-inner {
		transform: rotateY(180deg);
	}

	.card-face {
		position: absolute;
		inset: 0;
		backface-visibility: hidden;
		border-radius: 3px;
		box-shadow: 2px 3px 6px rgba(0, 0, 0, 0.65);
	}

	.card-face.front {
		background: linear-gradient(160deg, #ffffff 0%, #f1f5f9 100%);
		border: 1.5px solid #334155;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 3px;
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
		line-height: 0.92;
		font-size: 10.5px;
		font-weight: 900;
	}

	.corner.tl {
		top: 3px;
		left: 4px;
	}

	.corner.br {
		bottom: 3px;
		right: 4px;
		transform: rotate(180deg);
	}

	.center-pip {
		font-size: 22px;
		line-height: 1;
	}

	.card-face.back {
		transform: rotateY(180deg);
		background: repeating-linear-gradient(
			45deg,
			#000080 0px,
			#000080 5px,
			#1e40af 5px,
			#1e40af 10px
		);
		border: 2px solid #ffd700;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.back-filigree {
		width: 30px;
		height: 42px;
		border: 1px solid rgba(254, 240, 138, 0.7);
		background: rgba(15, 23, 42, 0.65);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 16px;
	}

	.felt-rule-line {
		text-align: center;
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.12em;
		color: rgba(254, 240, 138, 0.72);
		border-top: 1px solid rgba(253, 224, 71, 0.25);
		border-bottom: 1px solid rgba(253, 224, 71, 0.25);
		padding: 2px 0;
	}

	.bj-controls {
		display: flex;
		gap: 6px;
	}

	.bj-btn {
		flex: 1;
		padding: 8px 10px;
		border-radius: 0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 12px;
		font-weight: 900;
		letter-spacing: 0.03em;
		cursor: pointer;
	}

	.bj-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.bj-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.bj-btn.deal {
		background: linear-gradient(135deg, #ca8a04, #eab308);
		color: #111827;
	}

	.bj-btn.hit {
		background: #0284c7;
		color: #ffffff;
	}

	.bj-btn.stand {
		background: #16a34a;
		color: #ffffff;
	}

	.bj-btn.double {
		background: #7c3aed;
		color: #ffffff;
	}

	.bj-btn.dealer-wait {
		background: #d4d0c8;
		color: #000080;
	}
</style>
