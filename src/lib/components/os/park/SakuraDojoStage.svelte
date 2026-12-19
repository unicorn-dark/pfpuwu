<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import type { DojoLeaderboardEntry } from '$lib/game/economy/worldEconomy';
	import type { DojoPvPEvent, DojoPvPLobby } from '$lib/game/network/worldNetwork';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';
	import ShotgunPovArena from './ShotgunPovArena.svelte';

	type DojoTab = 'revolver' | 'gomoku' | 'ranks';

	interface Props {
		chips: number;
		myId: string;
		myUsername: string;
		myAvatarUrl: string;
		onlinePlayers: Array<{ id: string; username: string; avatarUrl: string; zone?: string }>;
		openPvpTables: DojoPvPLobby[];
		incomingPvpEvent: { seq: number; event: DojoPvPEvent } | null;
		dojoLeaderboard: DojoLeaderboardEntry[];
		spaceTrigger?: number;
		forceForfeitTrigger?: number;
		onDeductWager: (wager: number) => boolean;
		onSettleDojoWin: (game: 'revolver' | 'gomoku', payout: number, wager: number, headline: string) => void;
		onSettlePvPWin: (payout: number, wager: number, opponentUsername: string, serverChips?: number) => void;
		onSyncChipsFromServer?: (nextChips: number) => void;
		onSettleDojoLoss: (skipLocalChipUpdate?: boolean) => void;
		onBroadcastPvP: (payload: DojoPvPEvent) => void;
		onRoundLockChange?: (locked: boolean) => void;
	}

	let {
		chips,
		myId,
		myUsername,
		myAvatarUrl,
		onlinePlayers,
		openPvpTables,
		incomingPvpEvent,
		dojoLeaderboard,
		spaceTrigger = 0,
		forceForfeitTrigger = 0,
		onDeductWager,
		onSettleDojoWin,
		onSettlePvPWin,
		onSyncChipsFromServer,
		onSettleDojoLoss,
		onBroadcastPvP,
		onRoundLockChange
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	let activeSubTab = $state<DojoTab>('revolver');
	let wager = $state(100);
	let lastHandledSpace = 0;
	let shotgunLocked = $state(false);

	$effect(() => {
		onRoundLockChange?.(shotgunLocked || gomokuPhase === 'playing');
	});

	// =========================================================================
	// 2. SPEED GOMOKU (11x11 Wooden Goban vs Smart AI)
	// =========================================================================
	const BOARD_N = 11;
	type GomokuDiff = 'ronin' | 'master' | 'shogun';
	const DIFF_MULT: Record<GomokuDiff, number> = { ronin: 1.5, master: 2.1, shogun: 3.0 };

	let gomokuBoard = $state<number[]>(Array(BOARD_N * BOARD_N).fill(0)); // 0 empty, 1 player (black), 2 ai (white)
	let gomokuPhase = $state<'idle' | 'playing' | 'won' | 'lost' | 'draw'>('idle');
	let gomokuDiff = $state<GomokuDiff>('master');
	let gomokuStake = $state(100);
	let gomokuTurn = $state<1 | 2>(1);
	let gomokuLastMove = $state<number | null>(null);
	let gomokuWinLine = $state<number[]>([]);
	let gomokuMsg = $state('Align 5 Black Stones in a row to defeat the Dojo Master!');
	let gomokuTimer: number | null = null;

	function startGomokuMatch() {
		if (gomokuPhase === 'playing') return;
		if (!onDeductWager(wager)) return;
		if (gomokuTimer) clearTimeout(gomokuTimer);

		gomokuStake = wager;
		gomokuBoard = Array(BOARD_N * BOARD_N).fill(0);
		gomokuWinLine = [];
		gomokuLastMove = null;
		gomokuTurn = 1;
		gomokuPhase = 'playing';
		gomokuMsg = 'Your move (⚫ Black) — Place 5 in a row!';
		fx?.setMood('active');
	}

	function findFiveInARow(board: number[], who: number): number[] | null {
		const dirs = [
			[1, 0],
			[0, 1],
			[1, 1],
			[1, -1]
		];
		for (let y = 0; y < BOARD_N; y++) {
			for (let x = 0; x < BOARD_N; x++) {
				if (board[y * BOARD_N + x] !== who) continue;
				for (const [dx, dy] of dirs) {
					const line = [y * BOARD_N + x];
					for (let k = 1; k < 5; k++) {
						const nx = x + dx * k;
						const ny = y + dy * k;
						if (nx < 0 || ny < 0 || nx >= BOARD_N || ny >= BOARD_N) break;
						if (board[ny * BOARD_N + nx] !== who) break;
						line.push(ny * BOARD_N + nx);
					}
					if (line.length === 5) return line;
				}
			}
		}
		return null;
	}

	function scoreGomokuCell(board: number[], idx: number, who: number): number {
		const x = idx % BOARD_N;
		const y = Math.floor(idx / BOARD_N);
		const dirs = [
			[1, 0],
			[0, 1],
			[1, 1],
			[1, -1]
		];
		let total = 0;
		for (const [dx, dy] of dirs) {
			let count = 1;
			let openEnds = 0;
			for (const sign of [1, -1]) {
				let step = 1;
				while (step < 5) {
					const nx = x + dx * sign * step;
					const ny = y + dy * sign * step;
					if (nx < 0 || ny < 0 || nx >= BOARD_N || ny >= BOARD_N) break;
					const v = board[ny * BOARD_N + nx];
					if (v === who) count++;
					else {
						if (v === 0) openEnds++;
						break;
					}
					step++;
				}
			}
			if (count >= 5) total += 100000;
			else if (count === 4 && openEnds === 2) total += 12000;
			else if (count === 4 && openEnds === 1) total += 3500;
			else if (count === 3 && openEnds === 2) total += 1400;
			else if (count === 3 && openEnds === 1) total += 240;
			else if (count === 2 && openEnds === 2) total += 90;
			else if (openEnds > 0) total += count * 12;
		}
		// Subtle center bias
		const distCenter = Math.abs(x - 5) + Math.abs(y - 5);
		return total + (10 - distCenter);
	}

	function pickAiGomokuMove(board: number[]): number {
		let bestIdx = 60;
		let bestScore = -Infinity;
		const offenseWeight = gomokuDiff === 'shogun' ? 1.15 : gomokuDiff === 'master' ? 1.0 : 0.72;
		const defenseWeight = gomokuDiff === 'shogun' ? 1.2 : gomokuDiff === 'master' ? 1.05 : 0.65;

		for (let i = 0; i < board.length; i++) {
			if (board[i] !== 0) continue;
			const atk = scoreGomokuCell(board, i, 2) * offenseWeight;
			const def = scoreGomokuCell(board, i, 1) * defenseWeight;
			const noise = gomokuDiff === 'ronin' ? Math.random() * 180 : Math.random() * 8;
			const sc = Math.max(atk, def) + Math.min(atk, def) * 0.25 + noise;
			if (sc > bestScore) {
				bestScore = sc;
				bestIdx = i;
			}
		}
		return bestIdx;
	}

	function clickGomokuCell(idx: number) {
		if (gomokuPhase !== 'playing' || gomokuTurn !== 1 || gomokuBoard[idx] !== 0) return;
		const next = [...gomokuBoard];
		next[idx] = 1;
		gomokuBoard = next;
		gomokuLastMove = idx;
		casinoAudio.playGomokuStone();

		const winLine = findFiveInARow(next, 1);
		if (winLine) {
			gomokuWinLine = winLine;
			gomokuPhase = 'won';
			const mult = DIFF_MULT[gomokuDiff];
			const payout = Math.round(gomokuStake * mult);
			casinoAudio.playWinFanfare(mult >= 3 ? 'jackpot' : 'big');
			fx?.triggerWinFx(mult >= 3 ? 'jackpot' : 'big', payout, '5-IN-A-ROW VICTORY!');
			gomokuMsg = `🏆 VICTORY! 5 Black Stones aligned — Won +${payout.toLocaleString()} $UWU (${mult}×)!`;
			onSettleDojoWin('gomoku', payout, gomokuStake, `Gomoku vs ${gomokuDiff.toUpperCase()}`);
			return;
		}
		if (!next.includes(0)) {
			gomokuPhase = 'draw';
			gomokuMsg = '🤝 Draw board! Stake forfeited to the house.';
			onSettleDojoLoss();
			return;
		}

		gomokuTurn = 2;
		gomokuMsg = '⚪ Master thinking...';
		gomokuTimer = window.setTimeout(() => {
			if (gomokuPhase !== 'playing') return;
			const aiIdx = pickAiGomokuMove(gomokuBoard);
			const b2 = [...gomokuBoard];
			b2[aiIdx] = 2;
			gomokuBoard = b2;
			gomokuLastMove = aiIdx;
			casinoAudio.playGomokuStone();

			const aiWin = findFiveInARow(b2, 2);
			if (aiWin) {
				gomokuWinLine = aiWin;
				gomokuPhase = 'lost';
				casinoAudio.playLossThud();
				fx?.triggerLossFx('MASTER ALIGNED 5!');
				gomokuMsg = `💀 Dojo Master completed 5 White Stones! Challenge again.`;
				onSettleDojoLoss();
			} else if (!b2.includes(0)) {
				gomokuPhase = 'draw';
				gomokuMsg = '🤝 Draw board!';
				onSettleDojoLoss();
			} else {
				gomokuTurn = 1;
				gomokuMsg = 'Your move (⚫ Black)!';
			}
		}, 360);
	}

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (activeSubTab === 'gomoku' && gomokuPhase !== 'playing') {
				startGomokuMatch();
			}
		}
	});

	onDestroy(() => {
		if (gomokuTimer) clearTimeout(gomokuTimer);
	});
</script>

<div class="dojo-stage">
	<!-- Sub-Navigation + Stakes Row -->
	<div class="dojo-top">
		<div class="sub-tabs">
			<button
				type="button"
				class="sub-btn {activeSubTab === 'revolver' ? 'active' : ''}"
				onclick={() => {
					casinoAudio.playChipClack(1);
					activeSubTab = 'revolver';
				}}
			>
				🔫 Buckshot Duel
			</button>
			<button
				type="button"
				class="sub-btn {activeSubTab === 'gomoku' ? 'active' : ''}"
				disabled={shotgunLocked}
				onclick={() => {
					casinoAudio.playChipClack(1);
					activeSubTab = 'gomoku';
				}}
			>
				⚫⚪ Speed Gomoku 11×11
			</button>
			<button
				type="button"
				class="sub-btn {activeSubTab === 'ranks' ? 'active' : ''}"
				disabled={shotgunLocked}
				onclick={() => {
					casinoAudio.playChipClack(1);
					activeSubTab = 'ranks';
				}}
			>
				🏆 Dojo Ranks
			</button>
		</div>

		{#if activeSubTab !== 'ranks'}
			<div class="stake-pills">
				<span class="st-lbl">STAKE:</span>
				{#each [100, 250, 500, 1000] as s}
					<button
						type="button"
						class="st-btn {wager === s ? 'active' : ''}"
						disabled={shotgunLocked || gomokuPhase === 'playing'}
						onclick={() => {
							casinoAudio.playChipClack(1);
							wager = s;
						}}
					>
						{s >= 1000 ? '1K' : s}
					</button>
				{/each}
			</div>
		{/if}
	</div>

	<!-- TAB 1: FIRST-PERSON POV BUCKSHOT DUEL (SOLO & LIVE PVP) -->
	{#if activeSubTab === 'revolver'}
		<ShotgunPovArena
			{chips}
			{wager}
			{myId}
			{myUsername}
			{myAvatarUrl}
			{onlinePlayers}
			{openPvpTables}
			{incomingPvpEvent}
			{spaceTrigger}
			{forceForfeitTrigger}
			{onDeductWager}
			onSettleSoloWin={(payout, stake, headline) =>
				onSettleDojoWin('revolver', payout, stake, headline)}
			{onSettlePvPWin}
			onSyncChipsFromServer={(nextChips) => onSyncChipsFromServer?.(nextChips)}
			onSettleLoss={(skipLocal) => onSettleDojoLoss(skipLocal)}
			{onBroadcastPvP}
			onLockChange={(locked) => (shotgunLocked = locked)}
		/>

	<!-- TAB 2: SPEED GOMOKU 11x11 -->
	{:else if activeSubTab === 'gomoku'}
		<div class="gomoku-layout">
			<div class="goban-frame">
				<div class="goban-grid">
					{#each gomokuBoard as cell, idx}
						<button
							type="button"
							class="goban-cell {gomokuWinLine.includes(idx) ? 'win-cell' : ''}"
							disabled={gomokuPhase !== 'playing' || gomokuTurn !== 1 || cell !== 0}
							onclick={() => clickGomokuCell(idx)}
						>
							{#if cell === 1}
								<span class="stone black {gomokuLastMove === idx ? 'last' : ''}"></span>
							{:else if cell === 2}
								<span class="stone white {gomokuLastMove === idx ? 'last' : ''}"></span>
							{/if}
						</button>
					{/each}
				</div>
			</div>

			<div class="gomoku-side">
				<div class="diff-card">
					<span class="st-lbl">OPPONENT RANK</span>
					<div class="diff-pills">
						{#each [
							{ id: 'ronin' as const, label: 'Ronin', mult: '1.5×' },
							{ id: 'master' as const, label: 'Master', mult: '2.1×' },
							{ id: 'shogun' as const, label: 'Shogun', mult: '3.0×' }
						] as d}
							<button
								type="button"
								class="diff-btn {gomokuDiff === d.id ? 'active' : ''}"
								disabled={gomokuPhase === 'playing'}
								onclick={() => (gomokuDiff = d.id)}
							>
								<strong>{d.label}</strong>
								<small>{d.mult}</small>
							</button>
						{/each}
					</div>
				</div>

				<div class="gomoku-info">
					<div>⚫ You: Black Stones</div>
					<div>⚪ AI: White Stones</div>
					<div>🏆 Win Payout: <strong>+{Math.round(wager * DIFF_MULT[gomokuDiff]).toLocaleString()} $UWU</strong></div>
				</div>

				<button
					type="button"
					class="rev-btn draw"
					disabled={gomokuPhase === 'playing' || chips < wager}
					onclick={startGomokuMatch}
				>
					{gomokuPhase === 'playing' ? '⚔️ MATCH IN PROGRESS' : `⚫ START GOMOKU (${wager} $UWU) [SPACE]`}
				</button>

				<div class="dojo-status">{gomokuMsg}</div>
			</div>
		</div>

	<!-- TAB 3: DOJO RANKS -->
	{:else}
		<div class="ranks-frame">
			<div class="ranks-head">🏆 SAKURA DOJO ALL-TIME WARRIORS</div>
			<div class="ranks-list">
				{#if dojoLeaderboard.length === 0}
					<div class="ranks-empty">No Dojo victories recorded yet — defeat the Shogun first!</div>
				{:else}
					<table class="ranks-tbl">
						<thead>
							<tr>
								<th>#</th>
								<th>Samurai</th>
								<th>Discipline</th>
								<th>Wins</th>
								<th>Best Streak</th>
								<th>Total Won</th>
							</tr>
						</thead>
						<tbody>
							{#each dojoLeaderboard as row, i}
								<tr class={row.username === myUsername.replace(/^@/, '').toLowerCase() ? 'me' : ''}>
									<td>{i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`}</td>
									<td>@{row.username}</td>
									<td>{row.favorite_game === 'revolver' ? '🔫 Revolver' : '⚫ Gomoku'}</td>
									<td><strong>{row.wins}</strong></td>
									<td>🔥 {row.best_streak}</td>
									<td class="won-col">+{row.total_won_uwu.toLocaleString()}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.dojo-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
		flex: 1 1 auto;
		min-height: 360px;
	}

	@container mmo (max-width: 640px) {
		.dojo-stage {
			min-height: 320px;
		}
	}

	.dojo-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.sub-tabs {
		display: flex;
		gap: 3px;
	}

	.sub-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: bold;
		padding: 3px 8px;
		cursor: pointer;
	}

	.sub-btn.active {
		background: #7f1d1d;
		color: #fef08a;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.stake-pills {
		display: flex;
		align-items: center;
		gap: 3px;
	}

	.st-lbl {
		font-size: 9.5px;
		font-weight: 900;
		color: #1e293b;
	}

	.st-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10px;
		font-weight: bold;
		padding: 2px 7px;
		cursor: pointer;
	}

	.st-btn.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.st-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.rev-btn {
		flex: 1;
		padding: 8px 10px;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 12px;
		font-weight: 900;
		cursor: pointer;
	}

	.rev-btn.draw {
		background: #b91c1c;
		color: #fef08a;
	}

	.rev-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.dojo-status {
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

	/* SPEED GOMOKU 11x11 */
	.gomoku-layout {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 268px 1fr;
		gap: 10px;
		align-items: center;
	}

	.goban-frame {
		background: #d9a05b;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 7px;
		box-shadow: inset 0 0 14px rgba(92, 50, 12, 0.55);
	}

	.goban-grid {
		display: grid;
		grid-template-columns: repeat(11, 1fr);
		gap: 1px;
		background: #6b3f16;
		border: 1px solid #4a280a;
	}

	.goban-cell {
		aspect-ratio: 1;
		background: #e2ad6c;
		border: none;
		padding: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}

	.goban-cell:hover:not(:disabled) {
		background: #efc288;
	}

	.goban-cell.win-cell {
		background: #fef08a;
	}

	.stone {
		width: 80%;
		height: 80%;
		border-radius: 50%;
		box-shadow: 0 1.5px 2px rgba(0, 0, 0, 0.65);
		position: relative;
	}

	.stone.black {
		background: radial-gradient(circle at 30% 30%, #475569, #020617);
	}

	.stone.white {
		background: radial-gradient(circle at 30% 30%, #ffffff, #cbd5e1);
	}

	.stone.last::after {
		content: '';
		position: absolute;
		inset: 35%;
		border-radius: 50%;
		background: #ef4444;
	}

	.gomoku-side {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.diff-card {
		background: #d4d0c8;
		border: 2px groove #ffffff;
		padding: 6px 8px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.diff-pills {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 4px;
	}

	.diff-btn {
		display: flex;
		flex-direction: column;
		align-items: center;
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		color: #000000;
		padding: 4px;
		cursor: pointer;
		font-family: inherit;
		font-size: 10.5px;
	}

	.diff-btn.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.gomoku-info {
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 7px 10px;
		font-size: 11px;
		color: #e2e8f0;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.gomoku-info strong {
		color: #ffd700;
	}

	/* DOJO RANKS */
	.ranks-frame {
		flex: 1;
		min-height: 0;
		background: #060b19;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		color: #f8fafc;
	}

	.ranks-head {
		font-size: 11px;
		font-weight: 900;
		color: #ffd700;
	}

	.ranks-list {
		flex: 1;
		overflow-y: auto;
	}

	.ranks-empty {
		text-align: center;
		color: #94a3b8;
		padding: 40px 10px;
		font-size: 11.5px;
	}

	.ranks-tbl {
		width: 100%;
		border-collapse: collapse;
		font-size: 11px;
	}

	.ranks-tbl th {
		text-align: left;
		color: #ffb7c5;
		border-bottom: 1px solid #334155;
		padding: 4px 6px;
	}

	.ranks-tbl td {
		padding: 4px 6px;
		border-bottom: 1px solid rgba(255, 255, 255, 0.06);
	}

	.ranks-tbl tr.me {
		background: rgba(250, 204, 21, 0.14);
	}

	.won-col {
		font-family: 'Courier New', monospace;
		color: #4ade80;
		font-weight: bold;
	}

	@media (max-width: 700px) {
		.gomoku-layout {
			grid-template-columns: 1fr;
		}
	}
</style>
