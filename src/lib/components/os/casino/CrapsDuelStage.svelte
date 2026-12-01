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
		gap: 9px;
	}

	.craps-topbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		background: rgba(15, 23, 42, 0.85);
		border: 1px solid rgba(250, 204, 21, 0.25);
		border-radius: 8px;
		padding: 6px 10px;
	}

	.round-steps {
		display: flex;
		gap: 4px;
	}

	.r-step {
		font-size: 10px;
		font-weight: 900;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.06);
		color: #64748b;
	}

	.r-step.active {
		background: #0284c7;
		color: #ffffff;
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.6);
	}

	.r-step.done {
		background: #059669;
		color: #ecfdf5;
	}

	.r-step.winner {
		background: #eab308;
		color: #111827;
	}

	.craps-pot-badge {
		font-size: 11.5px;
		color: #fde047;
	}

	.ready-counter {
		font-size: 10.5px;
		font-weight: 800;
		color: #94a3b8;
	}

	.craps-pit {
		background: radial-gradient(ellipse at 50% 45%, #0c6441, #053521 75%);
		border: 5px solid #7f1d1d;
		box-shadow:
			inset 0 0 0 2px rgba(250, 204, 21, 0.4),
			inset 0 0 34px rgba(0, 0, 0, 0.72);
		border-radius: 18px;
		padding: 10px 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.turn-callout {
		text-align: center;
		font-size: 11.5px;
		font-weight: 800;
		padding: 5px 10px;
		border-radius: 8px;
		background: rgba(2, 6, 23, 0.55);
		color: #e2e8f0;
	}

	.turn-callout.my-turn {
		background: rgba(234, 179, 8, 0.25);
		border: 1px solid #fde047;
		color: #fef08a;
	}

	.fighters-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 10px;
	}

	.pit-fighter {
		background: rgba(2, 6, 23, 0.48);
		border: 1.5px solid rgba(255, 255, 255, 0.14);
		border-radius: 12px;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.pit-fighter.active-turn {
		border-color: #38bdf8;
		box-shadow: 0 0 20px rgba(56, 189, 248, 0.45);
	}

	.pit-fighter.winner {
		border-color: #fde047;
		background: rgba(234, 179, 8, 0.14);
		box-shadow: 0 0 24px rgba(250, 204, 21, 0.55);
	}

	.fighter-top {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 11px;
		font-weight: 800;
	}

	.fighter-total {
		font-family: 'Courier New', monospace;
		color: #fde047;
		background: rgba(0, 0, 0, 0.45);
		padding: 1px 7px;
		border-radius: 999px;
	}

	.dice-tray {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		min-height: 48px;
	}

	.pit-die {
		width: 42px;
		height: 42px;
		border-radius: 8px;
		padding: 5px;
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		grid-template-rows: repeat(3, 1fr);
		gap: 2px;
		box-shadow: 0 4px 0 rgba(0, 0, 0, 0.45), 0 6px 12px rgba(0, 0, 0, 0.5);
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
			transform: translate(-3px, -5px) rotate(-14deg) scale(1.06);
		}
		100% {
			transform: translate(3px, 2px) rotate(16deg) scale(0.96);
		}
	}

	.pair-badge {
		font-family: 'Courier New', monospace;
		font-size: 11px;
		font-weight: 900;
		color: #86efac;
		background: rgba(0, 0, 0, 0.45);
		padding: 2px 6px;
		border-radius: 6px;
	}

	.round-chips {
		display: flex;
		justify-content: space-between;
		gap: 4px;
	}

	.r-chip {
		flex: 1;
		text-align: center;
		font-size: 9.5px;
		font-family: 'Courier New', monospace;
		padding: 2px 0;
		border-radius: 5px;
		background: rgba(255, 255, 255, 0.05);
		color: #94a3b8;
	}

	.r-chip.filled {
		background: rgba(34, 197, 94, 0.22);
		color: #bbf7d0;
		font-weight: 800;
	}

	.seats-rim {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 6px;
	}

	.rim-seat {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 6px 4px;
		border-radius: 8px;
		background: rgba(15, 23, 42, 0.8);
		border: 1px solid rgba(255, 255, 255, 0.14);
		color: #cbd5e1;
		font-family: inherit;
		font-size: 10px;
		cursor: pointer;
	}

	.rim-seat.occupied {
		border-color: #f59e0b;
		color: #fef08a;
	}

	.rim-seat.ready {
		background: rgba(6, 78, 59, 0.6);
		border-color: #4ade80;
		color: #bbf7d0;
	}

	.seat-name {
		max-width: 110px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 700;
	}

	.seat-open {
		color: #64748b;
	}

	.craps-actions {
		display: flex;
		gap: 8px;
	}

	.craps-btn {
		flex: 1;
		padding: 12px 12px;
		border-radius: 10px;
		border: 2px solid transparent;
		font-family: inherit;
		font-size: 12.5px;
		font-weight: 900;
		cursor: pointer;
	}

	.craps-btn.throw {
		background: linear-gradient(135deg, #16a34a, #22c55e);
		border-color: #bbf7d0;
		color: #052e16;
	}

	.craps-btn.solo {
		background: linear-gradient(135deg, #d97706, #eab308);
		border-color: #fef08a;
		color: #111827;
	}

	.craps-btn.pvp {
		background: linear-gradient(135deg, #2563eb, #4f46e5);
		border-color: #93c5fd;
		color: #ffffff;
	}

	.craps-btn.pvp.ready {
		background: linear-gradient(135deg, #059669, #10b981);
		border-color: #6ee7b7;
	}

	.craps-btn.start-pvp {
		background: linear-gradient(135deg, #9333ea, #c026d3);
		border-color: #f5d0fe;
		color: #ffffff;
	}

	.craps-btn.nudge {
		flex: 0 0 auto;
		background: rgba(245, 158, 11, 0.25);
		border-color: #f59e0b;
		color: #fde047;
	}

	.craps-btn.wait {
		background: rgba(15, 23, 42, 0.8);
		border-color: rgba(255, 255, 255, 0.14);
		color: #94a3b8;
		cursor: not-allowed;
	}
</style>
