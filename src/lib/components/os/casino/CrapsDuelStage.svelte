<script lang="ts">
	import { getContext } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import type { DiceGamePhase, DiceSeat, PlayerScore } from '$lib/game/activities/miniGames';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	interface Props {
		phase: DiceGamePhase;
		mode: 'solo_dealer' | 'pvp';
		round: number;
		activeRollerId: string | null;
		lastRollerId: string | null;
		lastSummary: string;
		potAmount: number;
		scores: PlayerScore[];
		winnerId: string | null;
		winnerIds: string[];
		winnerName: string | null;
		seats: DiceSeat[];
		isShaking: boolean;
		animDice: [number, number, number, number];
		myId: string;
		myUsername: string;
		myAvatarUrl: string;
		amIReady: boolean;
		selectedWager: number;
		spaceTrigger?: number;
		onSitSeat: (seatIdx: number) => void;
		onToggleReady: () => void;
		onStartManualPvP: () => void;
		onStartSolo: () => void;
		onRollTurn: (forceAfk?: boolean) => void;
	}

	let {
		phase,
		mode,
		round,
		activeRollerId,
		lastRollerId,
		lastSummary,
		potAmount,
		scores,
		winnerId,
		winnerIds,
		winnerName,
		seats,
		isShaking,
		animDice,
		myId,
		myUsername,
		myAvatarUrl,
		amIReady,
		selectedWager,
		spaceTrigger = 0,
		onSitSeat,
		onToggleReady,
		onStartManualPvP,
		onStartSolo,
		onRollTurn
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	const DICE_DOT_PATTERNS: Record<number, number[]> = {
		1: [4],
		2: [0, 8],
		3: [0, 4, 8],
		4: [0, 2, 6, 8],
		5: [0, 2, 4, 6, 8],
		6: [0, 2, 3, 5, 6, 8]
	};

	let prevPhase: DiceGamePhase = 'idle';
	let lastHandledSpace = 0;

	const isRolling = $derived(phase !== 'idle' && phase !== 'finished');
	const seatedCount = $derived(seats.filter((s) => s.occupant !== null).length);
	const readyCount = $derived(seats.filter((s) => s.occupant !== null && s.isReady).length);
	const activeRoller = $derived(scores.find((s) => s.id === activeRollerId) || null);
	const isMyTurnToRoll = $derived(isRolling && activeRollerId === myId);
	const didIWin = $derived(
		phase === 'finished' && (winnerIds.includes(myId) || winnerId === myId)
	);

	const arenaParties = $derived.by(() => {
		if (scores.length > 0) return scores;
		if (seatedCount >= 2) {
			return seats
				.filter((s) => s.occupant !== null)
				.map((s) => ({
					id: s.occupant!.id,
					username: s.occupant!.username,
					avatarUrl: s.occupant!.avatarUrl,
					roundRolls: [] as number[],
					roundDicePairs: [] as Array<[number, number]>,
					currentDice: [6, 6] as [number, number],
					totalSum: 0,
					isDealer: false
				}));
		}
		return [
			{
				id: myId,
				username: myUsername || 'You',
				avatarUrl: myAvatarUrl || '/unicorn.png',
				roundRolls: [] as number[],
				roundDicePairs: [] as Array<[number, number]>,
				currentDice: [6, 6] as [number, number],
				totalSum: 0,
				isDealer: false
			},
			{
				id: 'house_dealer',
				username: '🦄 House Dealer',
				avatarUrl: 'dealer_unicorn',
				roundRolls: [] as number[],
				roundDicePairs: [] as Array<[number, number]>,
				currentDice: [5, 5] as [number, number],
				totalSum: 0,
				isDealer: true
			}
		];
	});

	$effect(() => {
		if (isShaking) {
			casinoAudio.playDiceThrow();
		}
	});

	$effect(() => {
		if (isRolling) fx?.setMood('active');
		if (phase !== prevPhase) {
			prevPhase = phase;
			if (phase === 'finished') {
				if (didIWin) {
					const share = Math.round(potAmount / Math.max(1, winnerIds.length));
					casinoAudio.playWinFanfare('big');
					fx?.triggerWinFx('big', share, 'CRAPS DUEL WINNER!');
				} else if (scores.some((s) => s.id === myId)) {
					casinoAudio.playLossThud();
					fx?.triggerLossFx(`${winnerName || 'OPPONENT'} WINS!`);
				}
			}
		}
	});

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (isMyTurnToRoll) onRollTurn(false);
			else if (!isRolling) onStartSolo();
		}
	});
</script>

<div class="craps-stage">
	<!-- Round Progress & Pot Bar -->
	<div class="craps-topbar">
		<div class="round-steps">
			<span class="r-step {round === 1 && isRolling ? 'active' : round > 1 || phase === 'finished' ? 'done' : ''}">R1</span>
			<span class="r-step {round === 2 && isRolling ? 'active' : round > 2 || phase === 'finished' ? 'done' : ''}">R2</span>
			<span class="r-step {round === 3 && isRolling ? 'active' : phase === 'finished' ? 'done' : ''}">R3</span>
			<span class="r-step {phase === 'finished' ? 'winner' : ''}">👑</span>
		</div>

		<div class="craps-pot-badge">
			🏆 POT: <strong>{potAmount.toLocaleString()} $UWU</strong>
		</div>

		<div class="ready-counter">
			{isRolling ? `Round ${round}/3 Live` : `${readyCount}/${Math.max(2, seatedCount)} Ready`}
		</div>
	</div>

	<!-- Padded Velvet Craps Pit -->
	<div class="craps-pit">
		<div class="turn-callout {isMyTurnToRoll ? 'my-turn' : ''}">
			{#if isMyTurnToRoll}
				🎯 YOUR TURN! Throw dice for Round {round} of 3!
			{:else if isRolling && activeRollerId === 'house_dealer'}
				🦄 House Dealer rolling Round {round} of 3...
			{:else if isRolling && activeRoller}
				⏳ Round {round}/3: Waiting for @{activeRoller.username}...
			{:else}
				{lastSummary}
			{/if}
		</div>

		<div class="fighters-grid" class:quad={arenaParties.length >= 3}>
			{#each arenaParties as party, pIdx}
				{@const isPartyShaking = isShaking && (lastRollerId === party.id || (!lastRollerId && pIdx === 0))}
				{@const d1 = isPartyShaking ? animDice[pIdx % 2 === 0 ? 0 : 2] : party.currentDice?.[0] || 6}
				{@const d2 = isPartyShaking ? animDice[pIdx % 2 === 0 ? 1 : 3] : party.currentDice?.[1] || 6}
				{@const isTurn = isRolling && activeRollerId === party.id}
				{@const isWin = phase === 'finished' && (winnerIds.includes(party.id) || winnerId === party.id)}
				{@const pairSum = d1 + d2}
				<div class="pit-fighter {isTurn ? 'active-turn' : ''} {isWin ? 'winner' : ''} {party.isDealer ? 'dealer' : ''}">
					<div class="fighter-top">
						<span class="fighter-id">
							{party.id === myId ? `🧑 @${party.username} (YOU)` : party.isDealer ? party.username : `⚔️ @${party.username}`}
						</span>
						<span class="fighter-total">Σ {party.totalSum}</span>
					</div>

					<div class="dice-tray">
						{#each [d1, d2] as dieVal}
							<div class="pit-die {party.isDealer ? 'gold' : 'ivory'} {isPartyShaking ? 'tumbling' : ''}">
								{#each Array(9) as _, cellIdx}
									<span class="pip {(DICE_DOT_PATTERNS[dieVal] || []).includes(cellIdx) ? 'on' : ''}"></span>
								{/each}
							</div>
						{/each}
						{#if !isPartyShaking && party.roundRolls.length > 0}
							<span class="pair-badge">
								{pairSum === 2 ? '🐍 2' : pairSum === 12 ? '📦 12' : `= ${pairSum}`}
							</span>
						{/if}
					</div>

					<div class="round-chips">
						{#each [0, 1, 2] as rIdx}
							<span class="r-chip {party.roundRolls[rIdx] !== undefined ? 'filled' : ''}">
								R{rIdx + 1}: {party.roundRolls[rIdx] ?? '–'}
							</span>
						{/each}
					</div>
				</div>
			{/each}
		</div>
	</div>

	<!-- 4 Party Seats Rim -->
	<div class="seats-rim">
		{#each seats as seat, sIdx}
			<button
				type="button"
				class="rim-seat {seat.occupant ? 'occupied' : ''} {seat.isReady ? 'ready' : ''}"
				disabled={isRolling}
				onclick={() => {
					casinoAudio.playChipClack(1);
					onSitSeat(sIdx);
				}}
			>
				<strong>{seat.label}</strong>
				{#if seat.occupant}
					<span class="seat-name">@{seat.occupant.username}</span>
					<span class="seat-tag">{seat.isReady ? '✅ READY' : '⏳ Seated'}</span>
				{:else}
					<span class="seat-open">+ Take Seat</span>
				{/if}
			</button>
		{/each}
	</div>

	<!-- Turn / Lobby Action Buttons -->
	<div class="craps-actions">
		{#if isRolling}
			{#if isMyTurnToRoll}
				<button type="button" class="craps-btn throw" onclick={() => onRollTurn(false)}>
					🎲 THROW DICE! (Round {round} of 3) [SPACE]
				</button>
			{:else if activeRollerId === 'house_dealer'}
				<button type="button" class="craps-btn wait" disabled>
					🦄 House Dealer Throwing Round {round}/3...
				</button>
			{:else}
				<button type="button" class="craps-btn wait" disabled>
					⏳ Waiting for @{activeRoller?.username || 'Player'}...
				</button>
				<button type="button" class="craps-btn nudge" onclick={() => onRollTurn(true)}>
					⚡ Nudge AFK Roller
				</button>
			{/if}
		{:else}
			<button type="button" class="craps-btn pvp {amIReady ? 'ready' : ''}" onclick={onToggleReady}>
				{amIReady
					? `✅ READY (${readyCount}/${Math.max(2, seatedCount)}) — Cancel`
					: `⚔️ Ready Up PvP (${selectedWager.toLocaleString()} $UWU)`}
			</button>
			{#if readyCount >= 2 && readyCount < seatedCount}
				<button type="button" class="craps-btn start-pvp" onclick={onStartManualPvP}>
					🚀 Start {readyCount}P Duel
				</button>
			{/if}
			<button type="button" class="craps-btn solo" onclick={onStartSolo}>
				🦄 {phase === 'finished' && mode === 'solo_dealer' ? 'Rematch' : 'Solo'} vs House ({selectedWager.toLocaleString()} $UWU) [SPACE]
			</button>
		{/if}
	</div>
</div>

<style>
	.craps-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.craps-topbar {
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
	}

	.round-steps {
		display: flex;
		gap: 4px;
	}

	.r-step {
		font-size: 9.5px;
		font-weight: 900;
		padding: 1px 7px;
		border-radius: 0;
		background: #1e293b;
		color: #94a3b8;
		border: 1px solid #475569;
	}

	.r-step.active {
		background: #0284c7;
		color: #ffffff;
		border-color: #7dd3fc;
	}

	.r-step.done {
		background: #059669;
		color: #ecfdf5;
		border-color: #6ee7b7;
	}

	.r-step.winner {
		background: #eab308;
		color: #111827;
		border-color: #fef08a;
	}

	.craps-pot-badge {
		font-size: 11px;
		color: #ffd700;
	}

	.ready-counter {
		font-size: 10px;
		font-weight: 800;
		color: #cbd5e1;
	}

	.craps-pit {
		background: radial-gradient(ellipse at 50% 45%, #0c6441, #053521 78%);
		border-top: 3px solid #450a0a;
		border-left: 3px solid #450a0a;
		border-right: 3px solid #991b1b;
		border-bottom: 3px solid #991b1b;
		box-shadow: inset 0 0 0 1.5px rgba(250, 204, 21, 0.45), inset 0 0 26px rgba(0, 0, 0, 0.72);
		border-radius: 0;
		padding: 7px 9px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		color: #ffffff;
	}

	.turn-callout {
		text-align: center;
		font-size: 11px;
		font-weight: 800;
		padding: 3px 8px;
		border-radius: 0;
		background: rgba(2, 6, 23, 0.65);
		border: 1px solid rgba(255, 255, 255, 0.16);
		color: #e2e8f0;
	}

	.turn-callout.my-turn {
		background: rgba(234, 179, 8, 0.25);
		border-color: #fde047;
		color: #fef08a;
	}

	.fighters-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 7px;
	}

	.pit-fighter {
		background: rgba(2, 6, 23, 0.55);
		border-top: 1.5px solid rgba(255, 255, 255, 0.25);
		border-left: 1.5px solid rgba(255, 255, 255, 0.25);
		border-right: 1.5px solid rgba(0, 0, 0, 0.7);
		border-bottom: 1.5px solid rgba(0, 0, 0, 0.7);
		border-radius: 0;
		padding: 5px 8px;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.pit-fighter.active-turn {
		outline: 2px solid #38bdf8;
		box-shadow: 0 0 14px rgba(56, 189, 248, 0.45);
	}

	.pit-fighter.winner {
		outline: 2px solid #ffd700;
		background: rgba(234, 179, 8, 0.16);
		box-shadow: 0 0 18px rgba(250, 204, 21, 0.55);
	}

	.fighter-top {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 10.5px;
		font-weight: 800;
	}

	.fighter-total {
		font-family: 'Courier New', monospace;
		color: #ffd700;
		background: #000000;
		padding: 1px 6px;
		border: 1px solid #ffd700;
		border-radius: 0;
	}

	.dice-tray {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-height: 38px;
	}

	.pit-die {
		width: 34px;
		height: 34px;
		border-radius: 5px;
		padding: 4px;
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		grid-template-rows: repeat(3, 1fr);
		gap: 2px;
		box-shadow: 0 3px 0 rgba(0, 0, 0, 0.5), 0 4px 8px rgba(0, 0, 0, 0.5);
	}

	.pit-die.ivory {
		background: linear-gradient(145deg, #ffffff, #e2e8f0);
		border: 1.5px solid #cbd5e1;
	}

	.pit-die.ivory .pip.on {
		background: #0f172a;
	}

	.pit-die.gold {
		background: linear-gradient(145deg, #fef08a, #d97706);
		border: 1.5px solid #fde047;
	}

	.pit-die.gold .pip.on {
		background: #451a03;
	}

	.pip {
		border-radius: 50%;
		opacity: 0;
	}

	.pip.on {
		opacity: 1;
	}

	.pit-die.tumbling {
		animation: diceTumble 130ms infinite alternate ease-in-out;
	}

	@keyframes diceTumble {
		0% {
			transform: translate(-3px, -4px) rotate(-14deg) scale(1.06);
		}
		100% {
			transform: translate(3px, 2px) rotate(16deg) scale(0.96);
		}
	}

	.pair-badge {
		font-family: 'Courier New', monospace;
		font-size: 10.5px;
		font-weight: 900;
		color: #86efac;
		background: rgba(0, 0, 0, 0.55);
		padding: 1px 5px;
		border-radius: 0;
	}

	.round-chips {
		display: flex;
		justify-content: space-between;
		gap: 4px;
	}

	.r-chip {
		flex: 1;
		text-align: center;
		font-size: 9px;
		font-family: 'Courier New', monospace;
		padding: 1px 0;
		border-radius: 0;
		background: rgba(255, 255, 255, 0.08);
		color: #cbd5e1;
	}

	.r-chip.filled {
		background: rgba(34, 197, 94, 0.25);
		color: #bbf7d0;
		font-weight: 800;
	}

	.seats-rim {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 5px;
	}

	.rim-seat {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
		padding: 4px 3px;
		border-radius: 0;
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		color: #000000;
		font-family: inherit;
		font-size: 9.5px;
		cursor: pointer;
	}

	.rim-seat.occupied {
		background: #fff8e1;
		outline: 1px solid #d97706;
	}

	.rim-seat.ready {
		background: #c8e6c9;
		outline: 1px solid #16a34a;
	}

	.seat-name {
		max-width: 110px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 700;
	}

	.seat-open {
		color: #4b5563;
	}

	.craps-actions {
		display: flex;
		gap: 6px;
	}

	.craps-btn {
		flex: 1;
		padding: 8px 10px;
		border-radius: 0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 900;
		cursor: pointer;
	}

	.craps-btn:active:not(:disabled) {
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.craps-btn.throw {
		background: #16a34a;
		color: #ffffff;
	}

	.craps-btn.solo {
		background: #eab308;
		color: #111827;
	}

	.craps-btn.pvp {
		background: #000080;
		color: #ffffff;
	}

	.craps-btn.pvp.ready {
		background: #15803d;
		color: #ffff00;
	}

	.craps-btn.start-pvp {
		background: #7c3aed;
		color: #ffffff;
	}

	.craps-btn.nudge {
		flex: 0 0 auto;
		background: #d97706;
		color: #ffffff;
	}

	.craps-btn.wait {
		background: #d4d0c8;
		color: #4b5563;
		cursor: not-allowed;
	}
</style>
