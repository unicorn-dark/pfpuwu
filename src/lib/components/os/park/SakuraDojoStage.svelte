<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import type { DojoLeaderboardEntry } from '$lib/game/economy/worldEconomy';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';

	type DojoTab = 'revolver' | 'gomoku' | 'ranks';
	type RelicKind = 'peek' | 'spin' | 'sake';

	export interface PvPInvite {
		id: string;
		hostId: string;
		hostUsername: string;
		wager: number;
		createdAt: number;
	}

	interface Props {
		chips: number;
		myId: string;
		myUsername: string;
		dojoLeaderboard: DojoLeaderboardEntry[];
		spaceTrigger?: number;
		onDeductWager: (wager: number) => boolean;
		onSettleDojoWin: (game: 'revolver' | 'gomoku', payout: number, wager: number, headline: string) => void;
		onSettleDojoLoss: () => void;
	}

	let {
		chips,
		myId,
		myUsername,
		dojoLeaderboard,
		spaceTrigger = 0,
		onDeductWager,
		onSettleDojoWin,
		onSettleDojoLoss
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	let activeSubTab = $state<DojoTab>('revolver');
	let wager = $state(100);
	let lastHandledSpace = 0;

	// =========================================================================
	// 1. SAMURAI REVOLVER ENGINE (Buckshot-Style Psychological Duel)
	// =========================================================================
	let revPhase = $state<'idle' | 'loading' | 'player_turn' | 'ai_turn' | 'ended'>('idle');
	let revRoundSeq = 0;
	let revTimers: number[] = [];

	let playerHp = $state(3);
	let aiHp = $state(3);
	let potMult = $state(1.8);
	let currentStake = $state(100);
	let cylinder = $state<boolean[]>([]); // true = LIVE, false = BLANK
	let chamberIdx = $state(0);
	let cylinderAngle = $state(0);
	let isCylinderSpinning = $state(false);
	let flashKind = $state<'none' | 'blast' | 'dry'>('none');
	let peekedNext = $state<boolean | null>(null);
	let loadPreviewText = $state('');
	let revStatus = $state('6-chamber iron revolver. Survive Blanks on self for +0.5× Pot!');

	let playerRelics = $state<RelicKind[]>([]);
	let aiRelics = $state<RelicKind[]>([]);
	let aiKnownNext: boolean | null = null;

	const RELIC_META: Record<RelicKind, { icon: string; name: string; tip: string }> = {
		peek: { icon: '🔍', name: 'Peek', tip: 'Reveal current chamber (Live/Blank)' },
		spin: { icon: '🔄', name: 'Spin', tip: 'Re-shuffle remaining shells' },
		sake: { icon: '🍶', name: 'Sake', tip: 'Drink to restore +1 ❤️ HP' }
	};

	const liveRemaining = $derived(cylinder.slice(chamberIdx).filter(Boolean).length);
	const blankRemaining = $derived(cylinder.slice(chamberIdx).filter((s) => !s).length);
	const currentPotentialPayout = $derived(Math.round(currentStake * potMult));

	function clearRevTimers() {
		for (const t of revTimers) clearTimeout(t);
		revTimers = [];
	}

	function randomRelics(count: number): RelicKind[] {
		const pool: RelicKind[] = ['peek', 'spin', 'sake'];
		return Array.from({ length: count }, () => pool[Math.floor(Math.random() * pool.length)]);
	}

	function shuffleArray<T>(arr: T[]): T[] {
		const copy = [...arr];
		for (let i = copy.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[copy[i], copy[j]] = [copy[j], copy[i]];
		}
		return copy;
	}

	function reloadCylinder(seq: number, nextTurn: 'player_turn' | 'ai_turn') {
		const liveCount = Math.random() < 0.5 ? 2 : 3;
		const blankCount = 6 - liveCount;
		const shells = shuffleArray([
			...Array(liveCount).fill(true),
			...Array(blankCount).fill(false)
		]);

		cylinder = shells;
		chamberIdx = 0;
		peekedNext = null;
		aiKnownNext = null;
		playerRelics = Array.from(new Set([...playerRelics, ...randomRelics(2)])).slice(0, 3);
		if (playerRelics.length < 2) {
			playerRelics = [...playerRelics, ...randomRelics(2 - playerRelics.length)].slice(0, 3);
		}
		aiRelics = [...aiRelics, ...randomRelics(1)].slice(0, 3);

		revPhase = 'loading';
		isCylinderSpinning = true;
		cylinderAngle += 720;
		loadPreviewText = `LOADED: ${liveCount} LIVE 🔴 / ${blankCount} BLANK ⚪`;
		revStatus = `🔄 Reloading 6 chambers (${liveCount} LIVE, ${blankCount} BLANK) — Spinning cylinder...`;
		casinoAudio.playRevolverSpin();

		revTimers.push(
			window.setTimeout(() => {
				if (seq !== revRoundSeq) return;
				isCylinderSpinning = false;
				loadPreviewText = '';
				revPhase = nextTurn;
				fx?.setMood(nextTurn === 'player_turn' ? 'tension' : 'active');
				if (nextTurn === 'player_turn') {
					revStatus = `Your move! 🔴 ${liveCount} LIVE / ⚪ ${blankCount} BLANK left.`;
				} else {
					revStatus = `👺 Shogun eyes the cylinder...`;
					scheduleAiTurn(seq);
				}
			}, 950)
		);
	}

	function startRevolverDuel() {
		if (revPhase === 'loading' || revPhase === 'player_turn' || revPhase === 'ai_turn') return;
		if (!onDeductWager(wager)) return;

		clearRevTimers();
		const seq = ++revRoundSeq;
		currentStake = wager;
		playerHp = 3;
		aiHp = 3;
		potMult = 1.8;
		playerRelics = [];
		aiRelics = randomRelics(1);
		flashKind = 'none';
		reloadCylinder(seq, 'player_turn');
	}

	function triggerShotFlash(kind: 'blast' | 'dry') {
		flashKind = kind;
		revTimers.push(
			window.setTimeout(() => {
				flashKind = 'none';
			}, 380)
		);
	}

	function useRelic(idx: number) {
		if (revPhase !== 'player_turn') return;
		const relic = playerRelics[idx];
		if (!relic) return;

		const next = [...playerRelics];
		next.splice(idx, 1);
		playerRelics = next;

		if (relic === 'peek') {
			const isLive = cylinder[chamberIdx];
			peekedNext = isLive;
			casinoAudio.playRevolverRelic();
			revStatus = isLive
				? '🔍 PEEK REVEALS: 🔴 LIVE SHELL IN CURRENT CHAMBER!'
				: '🔍 PEEK REVEALS: ⚪ BLANK SHELL IN CURRENT CHAMBER!';
		} else if (relic === 'spin') {
			const rem = shuffleArray(cylinder.slice(chamberIdx));
			cylinder = [...cylinder.slice(0, chamberIdx), ...rem];
			peekedNext = null;
			aiKnownNext = null;
			cylinderAngle += 540;
			isCylinderSpinning = true;
			casinoAudio.playRevolverSpin();
			revStatus = '🔄 Spun remaining chambers — order randomized!';
			const seq = revRoundSeq;
			revTimers.push(
				window.setTimeout(() => {
					if (seq === revRoundSeq) isCylinderSpinning = false;
				}, 420)
			);
		} else if (relic === 'sake') {
			if (playerHp < 3) playerHp++;
			casinoAudio.playRevolverRelic();
			fx?.triggerSakuraPetals(12);
			revStatus = `🍶 Drank Kyoto Sake — Restored HP to ${playerHp}/3 ❤️!`;
		}
	}

	function resolveShot(shooter: 'player' | 'ai', target: 'player' | 'ai') {
		const seq = revRoundSeq;
		const isLive = cylinder[chamberIdx];
		chamberIdx++;
		cylinderAngle += 60;
		peekedNext = null;
		aiKnownNext = null;

		if (isLive) {
			casinoAudio.playRevolverBlast();
			fx?.triggerShake(10);
			triggerShotFlash('blast');
			if (target === 'ai') {
				aiHp = Math.max(0, aiHp - 1);
				fx?.triggerSakuraPetals(20);
			} else {
				playerHp = Math.max(0, playerHp - 1);
			}
		} else {
			casinoAudio.playRevolverDryFire();
			triggerShotFlash('dry');
		}

		// Check Victory / Defeat
		if (aiHp <= 0) {
			revPhase = 'ended';
			const payout = Math.round(currentStake * potMult);
			casinoAudio.playWinFanfare(potMult >= 2.5 ? 'jackpot' : 'big');
			fx?.triggerWinFx(potMult >= 2.5 ? 'jackpot' : 'big', payout, 'SHOGUN DEFEATED!');
			revStatus = `🏆 SHOGUN DOWN! You claimed +${payout.toLocaleString()} $UWU (${potMult.toFixed(1)}×)!`;
			onSettleDojoWin('revolver', payout, currentStake, `Defeated Shogun (${potMult.toFixed(1)}×)`);
			return;
		}
		if (playerHp <= 0) {
			revPhase = 'ended';
			casinoAudio.playLossThud();
			fx?.triggerLossFx('SHOGUN CLAIMS THE POT');
			revStatus = `💀 Shot fatal! Shogun collects ${currentStake.toLocaleString()} $UWU.`;
			onSettleDojoLoss();
			return;
		}

		// Determine next turn (Shooting SELF with a BLANK keeps turn & boosts pot +0.5x!)
		let nextTurn: 'player_turn' | 'ai_turn' = shooter === 'player' ? 'ai_turn' : 'player_turn';
		if (shooter === target && !isLive) {
			nextTurn = shooter === 'player' ? 'player_turn' : 'ai_turn';
			if (shooter === 'player') {
				potMult = Math.min(3.5, Number((potMult + 0.5).toFixed(1)));
				fx?.triggerSakuraPetals(16);
				revStatus = `😤 NERVES OF STEEL! *CLICK* BLANK — Keep turn & Pot is now ${potMult.toFixed(1)}×!`;
			} else {
				revStatus = `👺 Shogun risked self-fire and drew a BLANK — goes again!`;
			}
		} else if (shooter === 'player') {
			revStatus = isLive
				? `💥 BANG! Direct hit on Shogun (-1 ❤️)! Shogun's turn...`
				: `*CLICK* Blank chamber! Shogun's turn...`;
		} else {
			revStatus = isLive
				? `💥 BANG! Shogun hit ${target === 'player' ? 'YOU (-1 ❤️)' : 'HIMSELF (-1 ❤️)'}! Your turn.`
				: `*CLICK* Blank chamber! Your turn!`;
		}

		// Check if cylinder empty -> reload
		if (chamberIdx >= cylinder.length) {
			revTimers.push(
				window.setTimeout(() => {
					if (seq !== revRoundSeq) return;
					reloadCylinder(seq, nextTurn);
				}, 700)
			);
			return;
		}

		revPhase = nextTurn;
		if (nextTurn === 'ai_turn') {
			scheduleAiTurn(seq);
		}
	}

	function scheduleAiTurn(seq: number) {
		revTimers.push(
			window.setTimeout(() => {
				if (seq !== revRoundSeq || revPhase !== 'ai_turn') return;

				// AI relic usage
				if (aiHp === 1 && aiRelics.includes('sake')) {
					aiRelics = aiRelics.filter((r, i) => i !== aiRelics.indexOf('sake'));
					aiHp = Math.min(3, aiHp + 1);
					casinoAudio.playRevolverRelic();
					revStatus = `👺 Shogun drinks 🍶 Sake (+1 ❤️)!`;
					scheduleAiTurn(seq);
					return;
				}
				if (aiKnownNext === null && aiRelics.includes('peek') && liveRemaining > 0 && blankRemaining > 0) {
					aiRelics = aiRelics.filter((r, i) => i !== aiRelics.indexOf('peek'));
					aiKnownNext = cylinder[chamberIdx];
					casinoAudio.playRevolverRelic();
					revStatus = `👺 Shogun uses 🔍 Peek...`;
					scheduleAiTurn(seq);
					return;
				}

				const totalRem = Math.max(1, liveRemaining + blankRemaining);
				const pLive = liveRemaining / totalRem;
				let shootSelf = false;
				if (aiKnownNext === false) shootSelf = true;
				else if (aiKnownNext === true) shootSelf = false;
				else if (pLive < 0.34) shootSelf = true;

				resolveShot('ai', shootSelf ? 'ai' : 'player');
			}, 900)
		);
	}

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
			if (activeSubTab === 'revolver' && (revPhase === 'idle' || revPhase === 'ended')) {
				startRevolverDuel();
			} else if (activeSubTab === 'gomoku' && gomokuPhase !== 'playing') {
				startGomokuMatch();
			}
		}
	});

	onDestroy(() => {
		clearRevTimers();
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
				🔫 Samurai Revolver
			</button>
			<button
				type="button"
				class="sub-btn {activeSubTab === 'gomoku' ? 'active' : ''}"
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
						disabled={revPhase === 'loading' || revPhase === 'player_turn' || revPhase === 'ai_turn' || gomokuPhase === 'playing'}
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

	<!-- TAB 1: SAMURAI REVOLVER -->
	{#if activeSubTab === 'revolver'}
		<div class="revolver-arena flash-{flashKind}">
			<!-- Fighters + Live Pot Row -->
			<div class="duel-hud">
				<div class="fighter-box me {revPhase === 'player_turn' ? 'turn' : ''}">
					<span class="f-name">🥷 @{myUsername}</span>
					<div class="hp-hearts">
						{#each [0, 1, 2] as h}
							<span class="heart {h < playerHp ? 'full' : 'empty'}">❤️</span>
						{/each}
					</div>
				</div>

				<div class="pot-banner">
					<span class="pot-mult">{potMult.toFixed(1)}× POT</span>
					<strong>+{currentPotentialPayout.toLocaleString()} $UWU</strong>
				</div>

				<div class="fighter-box ai {revPhase === 'ai_turn' ? 'turn' : ''}">
					<span class="f-name">👺 SHOGUN AI</span>
					<div class="hp-hearts">
						{#each [0, 1, 2] as h}
							<span class="heart {h < aiHp ? 'full' : 'empty'}">❤️</span>
						{/each}
					</div>
				</div>
			</div>

			<!-- Centerpiece Iron 6-Chamber Cylinder + Shell Counter + Relics -->
			<div class="cylinder-center">
				<div class="cylinder-visual">
					<svg
						viewBox="0 0 100 100"
						class="cyl-svg {isCylinderSpinning ? 'spinning' : ''}"
						style="transform: rotate({cylinderAngle}deg);"
					>
						<circle cx="50" cy="50" r="46" fill="#1e293b" stroke="#94a3b8" stroke-width="3" />
						<circle cx="50" cy="50" r="40" fill="#0f172a" stroke="#475569" stroke-width="1.5" />
						{#each [0, 1, 2, 3, 4, 5] as ch}
							{@const ang = (ch / 6) * Math.PI * 2 - Math.PI / 2}
							{@const cx = 50 + Math.cos(ang) * 26}
							{@const cy = 50 + Math.sin(ang) * 26}
							{@const fired = revPhase !== 'idle' && ch < chamberIdx}
							<circle
								{cx}
								{cy}
								r="10"
								fill={fired ? '#020617' : '#334155'}
								stroke={fired ? '#1e293b' : '#cbd5e1'}
								stroke-width="1.5"
							/>
							{#if !fired && revPhase !== 'idle'}
								<circle {cx} {cy} r="4.5" fill="#d97706" />
							{/if}
						{/each}
						<circle cx="50" cy="50" r="9" fill="#64748b" stroke="#e2e8f0" stroke-width="1.5" />
					</svg>

					<div class="shells-count-col">
						<div class="shell-stat live">🔴 {revPhase === 'idle' ? '?' : liveRemaining} LIVE</div>
						<div class="shell-stat blank">⚪ {revPhase === 'idle' ? '?' : blankRemaining} BLANK</div>
						{#if peekedNext !== null}
							<div class="peek-alert {peekedNext ? 'live' : 'blank'}">
								NEXT: {peekedNext ? '🔴 LIVE!' : '⚪ BLANK!'}
							</div>
						{/if}
					</div>
				</div>

				<!-- Tactical Dojo Relics -->
				<div class="relics-panel">
					<span class="relics-cap">DOJO RELICS</span>
					<div class="relics-row">
						{#if playerRelics.length === 0}
							<span class="no-relics">Dealt on cylinder load</span>
						{:else}
							{#each playerRelics as rel, idx}
								{@const meta = RELIC_META[rel]}
								<button
									type="button"
									class="relic-btn"
									disabled={revPhase !== 'player_turn'}
									title={meta.tip}
									onclick={() => useRelic(idx)}
								>
									<span>{meta.icon}</span>
									<small>{meta.name}</small>
								</button>
							{/each}
						{/if}
					</div>
					{#if loadPreviewText}
						<div class="reload-flash">{loadPreviewText}</div>
					{/if}
				</div>
			</div>

			<!-- Trigger Action Strip -->
			<div class="revolver-actions">
				{#if revPhase === 'idle' || revPhase === 'ended'}
					<button
						type="button"
						class="rev-btn draw"
						disabled={chips < wager}
						onclick={startRevolverDuel}
					>
						🔫 {revPhase === 'ended' ? 'REMATCH SHOGUN' : 'DRAW STEEL vs SHOGUN'} ({wager} $UWU) [SPACE]
					</button>
				{:else if revPhase === 'player_turn'}
					<button
						type="button"
						class="rev-btn shoot-ai"
						onclick={() => resolveShot('player', 'ai')}
					>
						🎯 SHOOT SHOGUN
					</button>
					<button
						type="button"
						class="rev-btn shoot-self"
						onclick={() => resolveShot('player', 'player')}
					>
						😤 SHOOT SELF (+0.5× POT!)
					</button>
				{:else}
					<button type="button" class="rev-btn wait" disabled>
						{revPhase === 'loading' ? '🔄 SPINNING CYLINDER...' : '👺 SHOGUN AIMING...'}
					</button>
				{/if}
			</div>

			<div class="dojo-status">{revStatus}</div>
		</div>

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
		height: 332px;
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

	/* SAMURAI REVOLVER ARENA */
	.revolver-arena {
		flex: 1;
		min-height: 0;
		background: radial-gradient(circle at 50% 45%, #2a1215, #0e0712 85%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 8px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 6px;
		color: #f8fafc;
	}

	.revolver-arena.flash-blast {
		background: radial-gradient(circle at 50% 45%, #991b1b, #450a0a 80%);
		box-shadow: inset 0 0 42px rgba(255, 255, 255, 0.45);
	}

	.revolver-arena.flash-dry {
		box-shadow: inset 0 0 24px rgba(56, 189, 248, 0.35);
	}

	.duel-hud {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		gap: 8px;
		align-items: center;
	}

	.fighter-box {
		background: rgba(2, 6, 23, 0.72);
		border: 1.5px solid #334155;
		padding: 5px 8px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.fighter-box.turn {
		border-color: #fde047;
		box-shadow: 0 0 12px rgba(250, 204, 21, 0.45);
	}

	.f-name {
		font-size: 11px;
		font-weight: 900;
		color: #f8fafc;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.hp-hearts {
		display: flex;
		gap: 2px;
		font-size: 13px;
	}

	.heart.empty {
		opacity: 0.22;
		filter: grayscale(1);
	}

	.pot-banner {
		background: #060b19;
		border: 1.5px solid #ffd700;
		padding: 4px 12px;
		text-align: center;
		display: flex;
		flex-direction: column;
		line-height: 1.1;
	}

	.pot-mult {
		font-size: 9px;
		font-weight: 900;
		color: #ffb7c5;
	}

	.pot-banner strong {
		font-family: 'Courier New', monospace;
		font-size: 12px;
		color: #ffd700;
	}

	.cylinder-center {
		display: grid;
		grid-template-columns: 1.1fr 1fr;
		gap: 10px;
		align-items: center;
	}

	.cylinder-visual {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 12px;
		background: rgba(2, 6, 23, 0.55);
		border: 1px solid rgba(255, 255, 255, 0.14);
		padding: 7px 10px;
	}

	.cyl-svg {
		width: 96px;
		height: 96px;
		transition: transform 620ms cubic-bezier(0.22, 1, 0.36, 1);
		filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.8));
	}

	.shells-count-col {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.shell-stat {
		font-family: 'Courier New', monospace;
		font-size: 11.5px;
		font-weight: 900;
		padding: 2px 7px;
		border: 1px solid rgba(255, 255, 255, 0.2);
	}

	.shell-stat.live {
		background: rgba(153, 27, 27, 0.55);
		color: #fecaca;
	}

	.shell-stat.blank {
		background: rgba(30, 41, 59, 0.85);
		color: #e2e8f0;
	}

	.peek-alert {
		font-size: 10px;
		font-weight: 900;
		padding: 2px 6px;
		animation: pulseAlert 0.4s infinite alternate;
	}

	.peek-alert.live {
		background: #dc2626;
		color: #ffffff;
	}

	.peek-alert.blank {
		background: #0284c7;
		color: #ffffff;
	}

	@keyframes pulseAlert {
		from {
			opacity: 0.7;
		}
		to {
			opacity: 1;
		}
	}

	.relics-panel {
		background: rgba(2, 6, 23, 0.65);
		border: 1px solid rgba(255, 255, 255, 0.14);
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-height: 96px;
		justify-content: center;
	}

	.relics-cap {
		font-size: 9px;
		font-weight: 900;
		color: #ffb7c5;
		letter-spacing: 0.08em;
	}

	.relics-row {
		display: flex;
		gap: 5px;
		flex-wrap: wrap;
	}

	.no-relics {
		font-size: 10.5px;
		color: #94a3b8;
	}

	.relic-btn {
		flex: 1;
		min-width: 68px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		padding: 5px 7px;
		font-family: inherit;
		font-weight: bold;
		cursor: pointer;
	}

	.relic-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.reload-flash {
		font-size: 10px;
		font-weight: 900;
		color: #fde047;
	}

	.revolver-actions {
		display: flex;
		gap: 8px;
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

	.rev-btn.shoot-ai {
		background: #dc2626;
		color: #ffffff;
	}

	.rev-btn.shoot-self {
		background: #ca8a04;
		color: #111827;
	}

	.rev-btn.wait {
		background: #334155;
		color: #cbd5e1;
		cursor: not-allowed;
	}

	.rev-btn:disabled:not(.wait) {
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
		.cylinder-center,
		.gomoku-layout {
			grid-template-columns: 1fr;
		}
	}
</style>
