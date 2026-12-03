<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		getTransparentAvatarDataUrl,
		getTransparentShogunDataUrl
	} from '$lib/game/isometric/avatarSprite';
	import type {
		DojoPvPEvent,
		DojoPvPItem,
		DojoPvPLobby
	} from '$lib/game/network/worldNetwork';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';

	interface OnlinePlayerInfo {
		id: string;
		username: string;
		avatarUrl: string;
		zone?: string;
	}

	interface Props {
		chips: number;
		wager: number;
		myId: string;
		myUsername: string;
		myAvatarUrl: string;
		onlinePlayers: OnlinePlayerInfo[];
		openPvpTables: DojoPvPLobby[];
		incomingPvpEvent: { seq: number; event: DojoPvPEvent } | null;
		spaceTrigger?: number;
		onDeductWager: (wager: number) => boolean;
		onSettleSoloWin: (payout: number, wager: number, headline: string) => void;
		onSettlePvPWin: (payout: number, wager: number, opponentUsername: string) => void;
		onSettleLoss: () => void;
		onBroadcastPvP: (payload: DojoPvPEvent) => void;
		onLockChange?: (locked: boolean) => void;
	}

	let {
		chips,
		wager,
		myId,
		myUsername,
		myAvatarUrl,
		onlinePlayers,
		openPvpTables,
		incomingPvpEvent,
		spaceTrigger = 0,
		onDeductWager,
		onSettleSoloWin,
		onSettlePvPWin,
		onSettleLoss,
		onBroadcastPvP,
		onLockChange
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	// Mode & Lobby state
	let lobbyMode = $state<'solo' | 'pvp'>('solo');
	let matchMode = $state<'solo' | 'pvp'>('solo');
	let phase = $state<'idle' | 'loading' | 'my_turn' | 'opp_turn' | 'ended'>('idle');
	let roundSeq = 0;
	let timers: number[] = [];

	// Resolved transparent pixel-art Unicorn avatar data URLs
	let myAvatarSrc = $state('/traits/body/classic.png');
	let shogunAvatarSrc = $state('/traits/body/black.png');
	let pvpOppAvatarSrc = $state('/traits/body/classic.png');
	let lobbyAvatarCache = $state<Record<string, string>>({});

	// Core match state
	let myHp = $state(3);
	let oppHp = $state(3);
	let currentStake = $state(100);
	let soloPotMult = $state(1.8);
	let shells = $state<boolean[]>([]); // Solo/Host private shells (true = LIVE)
	let shellIdx = $state(0);
	let displayTotalShells = $state(0);
	let displayLiveLeft = $state(0);
	let displayBlankLeft = $state(0);
	let loadingFanShells = $state<boolean[]>([]);
	let isLoadingShells = $state(false);

	let myItems = $state<DojoPvPItem[]>([]);
	let oppItems = $state<DojoPvPItem[]>([]);
	let aiKnownNext: boolean | null = null;
	let peekedShell = $state<boolean | null>(null);
	let peekBannerTimer: number | null = null;

	// POV Aiming & Action FX state
	let myAimPose = $state<'rest' | 'opponent' | 'self'>('rest');
	let oppAimPose = $state<'none' | 'you' | 'self'>('none');
	let gunKick = $state(false);
	let muzzleKind = $state<'none' | 'blast' | 'dry'>('none');
	let ejectedShell = $state<'none' | 'live' | 'blank'>('none');
	let oppReact = $state<'idle' | 'hit' | 'smirk' | 'ko'>('idle');
	let oppDmgPop = $state<string>('');
	let selfHitFlash = $state(false);
	let centerPopText = $state('');
	let centerPopKind = $state<'blast' | 'blank' | 'extra' | 'item'>('blank');
	let statusText = $state('Ready to draw! Aim at opponent or risk yourself on a Blank.');
	let endedHeadline = $state('');
	let endedWon = $state(false);

	// Live PvP Match State
	let hostedMatchId = $state<string | null>(null);
	let hostedTargetUser = $state<string | null>(null);
	let hostedWager = $state(100);
	let pvpHostPulseId: number | null = null;

	let pvpMatchId = $state<string | null>(null);
	let pvpRole = $state<'host' | 'guest'>('host');
	let pvpOpponent = $state<{ id: string; username: string; avatarUrl: string } | null>(null);
	let pvpPot = $state(200);
	let pvpTurnSec = $state(15);
	let pvpTurnIntervalId: number | null = null;
	let lastAimSentAt = 0;

	let lastHandledSpace = 0;
	let lastProcessedPvpSeq = 0;

	const isMatchActive = $derived(phase === 'loading' || phase === 'my_turn' || phase === 'opp_turn');
	const myCleanName = $derived(myUsername.replace(/^@/, '') || 'player');
	const oppDisplayName = $derived(
		matchMode === 'pvp' && pvpOpponent ? `@${pvpOpponent.username}` : 'SHOGUN BOT'
	);
	const oppShortName = $derived(
		matchMode === 'pvp' && pvpOpponent ? `@${pvpOpponent.username.slice(0, 10)}` : 'SHOGUN'
	);
	const oppAvatarActiveSrc = $derived(
		matchMode === 'pvp' && pvpOpponent ? pvpOppAvatarSrc : shogunAvatarSrc
	);
	const currentPotAmount = $derived(
		matchMode === 'pvp' ? pvpPot : Math.round(currentStake * soloPotMult)
	);
	const peekCount = $derived(myItems.filter((i) => i === 'peek').length);
	const sakeCount = $derived(myItems.filter((i) => i === 'sake').length);

	const visiblePeerList = $derived(
		onlinePlayers
			.filter((p) => p.id !== myId && p.username)
			.slice(0, 5)
	);
	const visibleOpenTables = $derived(
		openPvpTables
			.filter((t) => t.hostId !== myId && (!t.targetUserId || t.targetUserId === myId))
			.slice(0, 4)
	);

	// Resolve transparent avatars
	$effect(() => {
		let cancelled = false;
		getTransparentAvatarDataUrl(myAvatarUrl).then((src) => {
			if (!cancelled) myAvatarSrc = src;
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		let cancelled = false;
		getTransparentShogunDataUrl().then((src) => {
			if (!cancelled) shogunAvatarSrc = src;
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const rawUrl = pvpOpponent?.avatarUrl;
		if (!rawUrl) return;
		let cancelled = false;
		getTransparentAvatarDataUrl(rawUrl).then((src) => {
			if (!cancelled) pvpOppAvatarSrc = src;
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		for (const tbl of visibleOpenTables) {
			if (!lobbyAvatarCache[tbl.hostId]) {
				getTransparentAvatarDataUrl(tbl.hostAvatarUrl).then((src) => {
					lobbyAvatarCache = { ...lobbyAvatarCache, [tbl.hostId]: src };
				});
			}
		}
		for (const pl of visiblePeerList) {
			if (!lobbyAvatarCache[pl.id]) {
				getTransparentAvatarDataUrl(pl.avatarUrl).then((src) => {
					lobbyAvatarCache = { ...lobbyAvatarCache, [pl.id]: src };
				});
			}
		}
	});

	$effect(() => {
		onLockChange?.(isMatchActive);
	});

	function clearTimers() {
		for (const t of timers) clearTimeout(t);
		timers = [];
		if (peekBannerTimer) {
			clearTimeout(peekBannerTimer);
			peekBannerTimer = null;
		}
		if (pvpTurnIntervalId) {
			clearInterval(pvpTurnIntervalId);
			pvpTurnIntervalId = null;
		}
	}

	function stopHostingLobby(broadcastCancel = true) {
		if (pvpHostPulseId) {
			clearInterval(pvpHostPulseId);
			pvpHostPulseId = null;
		}
		if (hostedMatchId && broadcastCancel) {
			onBroadcastPvP({ kind: 'pvp_lobby_cancel', matchId: hostedMatchId, hostId: myId });
		}
		hostedMatchId = null;
		hostedTargetUser = null;
	}

	function shuffleArray<T>(arr: T[]): T[] {
		const copy = [...arr];
		for (let i = copy.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[copy[i], copy[j]] = [copy[j], copy[i]];
		}
		return copy;
	}

	function generateMagazine(): { list: boolean[]; liveCount: number; blankCount: number } {
		const liveCount = Math.random() < 0.5 ? 2 : 3;
		const blankCount = liveCount === 2 ? (Math.random() < 0.5 ? 2 : 3) : 2;
		const list = shuffleArray([
			...Array(liveCount).fill(true),
			...Array(blankCount).fill(false)
		]);
		return { list, liveCount, blankCount };
	}

	function randomItem(): DojoPvPItem {
		return Math.random() < 0.55 ? 'peek' : 'sake';
	}

	function refillItems(current: DojoPvPItem[], firstLoad: boolean): DojoPvPItem[] {
		if (firstLoad) return ['peek', randomItem()];
		if (current.length >= 2) return current.slice(0, 2);
		return [...current, randomItem()].slice(0, 2);
	}

	function setPopCallout(text: string, kind: 'blast' | 'blank' | 'extra' | 'item') {
		centerPopText = text;
		centerPopKind = kind;
		timers.push(
			window.setTimeout(() => {
				if (centerPopText === text) centerPopText = '';
			}, 1150)
		);
	}

	function triggerShotVisuals(
		isLive: boolean,
		target: 'me' | 'opp',
		keepTurn: boolean
	) {
		gunKick = true;
		muzzleKind = isLive ? 'blast' : 'dry';
		ejectedShell = isLive ? 'live' : 'blank';

		if (isLive) {
			casinoAudio.playRevolverBlast();
			fx?.triggerShake(11);
			if (target === 'opp') {
				oppReact = 'hit';
				oppDmgPop = '-1 ❤️';
				fx?.triggerSakuraPetals(18);
				setPopCallout('💥 BANG!', 'blast');
			} else {
				selfHitFlash = true;
				setPopCallout('💥 HIT YOU! -1 ❤️', 'blast');
			}
		} else {
			casinoAudio.playRevolverDryFire();
			if (target === 'opp') {
				oppReact = 'smirk';
			}
			setPopCallout(keepTurn ? '😤 SAFE! EXTRA TURN!' : '*CLICK* BLANK', keepTurn ? 'extra' : 'blank');
		}

		timers.push(
			window.setTimeout(() => {
				gunKick = false;
				muzzleKind = 'none';
				selfHitFlash = false;
				if (oppReact !== 'ko') oppReact = 'idle';
				oppDmgPop = '';
			}, 440),
			window.setTimeout(() => {
				ejectedShell = 'none';
			}, 640)
		);
	}

	function showLoadSequence(
		liveCount: number,
		blankCount: number,
		nextPhase: 'my_turn' | 'opp_turn',
		onReady?: () => void
	) {
		phase = 'loading';
		isLoadingShells = true;
		myAimPose = 'rest';
		oppAimPose = 'none';
		peekedShell = null;
		displayLiveLeft = liveCount;
		displayBlankLeft = blankCount;
		displayTotalShells = liveCount + blankCount;
		loadingFanShells = [...Array(liveCount).fill(true), ...Array(blankCount).fill(false)];
		statusText = `Loading ${liveCount} 🔴 LIVE & ${blankCount} ⚪ BLANK shells into breech...`;
		casinoAudio.playShotgunPump();

		const seq = roundSeq;
		timers.push(
			window.setTimeout(() => {
				if (seq !== roundSeq) return;
				isLoadingShells = false;
				loadingFanShells = [];
				phase = nextPhase;
				fx?.setMood(nextPhase === 'my_turn' ? 'tension' : 'active');
				onReady?.();
			}, 1250)
		);
	}

	// =========================================================================
	// SOLO VS SHOGUN UNICORN BOT
	// =========================================================================
	function startSoloDuel() {
		if (isMatchActive) return;
		if (!onDeductWager(wager)) return;

		stopHostingLobby(true);
		clearTimers();
		const seq = ++roundSeq;
		matchMode = 'solo';
		currentStake = wager;
		soloPotMult = 1.8;
		myHp = 3;
		oppHp = 3;
		oppReact = 'idle';
		oppDmgPop = '';
		endedHeadline = '';
		myItems = refillItems([], true);
		oppItems = refillItems([], true);

		reloadSoloMagazine(seq, 'my_turn', true);
	}

	function reloadSoloMagazine(seq: number, nextPhase: 'my_turn' | 'opp_turn', firstLoad = false) {
		const mag = generateMagazine();
		shells = mag.list;
		shellIdx = 0;
		aiKnownNext = null;
		if (!firstLoad) {
			myItems = refillItems(myItems, false);
			oppItems = refillItems(oppItems, false);
		}
		showLoadSequence(mag.liveCount, mag.blankCount, nextPhase, () => {
			if (nextPhase === 'my_turn') {
				statusText = `YOUR TURN — Click Shogun to shoot, or Shoot Self (Blank = +0.5× & Extra Turn)`;
			} else {
				statusText = `Shogun takes the shotgun...`;
				scheduleSoloAiTurn(seq);
			}
		});
	}

	function resolveSoloShot(shooter: 'me' | 'opp', target: 'me' | 'opp') {
		const seq = roundSeq;
		const isLive = shells[shellIdx];
		shellIdx++;
		peekedShell = null;
		aiKnownNext = null;
		displayTotalShells = Math.max(0, shells.length - shellIdx);
		displayLiveLeft = shells.slice(shellIdx).filter(Boolean).length;
		displayBlankLeft = shells.slice(shellIdx).filter((s) => !s).length;

		if (isLive) {
			if (target === 'opp') oppHp = Math.max(0, oppHp - 1);
			else myHp = Math.max(0, myHp - 1);
		}

		const keepTurn = shooter === target && !isLive;
		triggerShotVisuals(isLive, target, keepTurn);
		myAimPose = 'rest';
		oppAimPose = 'none';

		if (oppHp <= 0) {
			oppReact = 'ko';
			phase = 'ended';
			endedWon = true;
			const payout = Math.round(currentStake * soloPotMult);
			endedHeadline = `🏆 SHOGUN DOWN! WON +${payout.toLocaleString()} $UWU (${soloPotMult.toFixed(1)}×)`;
			statusText = endedHeadline;
			casinoAudio.playWinFanfare(soloPotMult >= 2.5 ? 'jackpot' : 'big');
			fx?.triggerWinFx(soloPotMult >= 2.5 ? 'jackpot' : 'big', payout, 'SHOGUN DEFEATED!');
			onSettleSoloWin(payout, currentStake, `Shotgun vs Shogun (${soloPotMult.toFixed(1)}×)`);
			return;
		}

		if (myHp <= 0) {
			phase = 'ended';
			endedWon = false;
			endedHeadline = `💀 SHOT FATAL! Lost ${currentStake.toLocaleString()} $UWU to Shogun.`;
			statusText = endedHeadline;
			casinoAudio.playLossThud();
			fx?.triggerLossFx('SHOGUN CLAIMS THE POT');
			onSettleLoss();
			return;
		}

		let nextTurn: 'my_turn' | 'opp_turn' = shooter === 'me' ? 'opp_turn' : 'my_turn';
		if (keepTurn) {
			nextTurn = shooter === 'me' ? 'my_turn' : 'opp_turn';
			if (shooter === 'me') {
				soloPotMult = Math.min(3.5, Number((soloPotMult + 0.5).toFixed(1)));
				statusText = `😤 NERVES OF STEEL! Blank on self → Extra Turn & Pot is ${soloPotMult.toFixed(1)}×!`;
			} else {
				statusText = `👺 Shogun drew a Blank on himself — shoots again!`;
			}
		} else if (shooter === 'me') {
			statusText = isLive
				? `💥 DIRECT HIT on Shogun (-1 ❤️)! Shogun picks up the gun...`
				: `*CLICK* Blank chamber. Shogun picks up the gun...`;
		} else {
			statusText = isLive
				? `💥 BANG! ${target === 'me' ? 'You took -1 ❤️!' : 'Shogun shot himself!'}`
				: `*CLICK* Blank chamber! Your turn!`;
		}

		if (shellIdx >= shells.length) {
			timers.push(
				window.setTimeout(() => {
					if (seq !== roundSeq) return;
					reloadSoloMagazine(seq, nextTurn, false);
				}, 750)
			);
			return;
		}

		phase = nextTurn;
		if (nextTurn === 'opp_turn') {
			scheduleSoloAiTurn(seq);
		}
	}

	function scheduleSoloAiTurn(seq: number) {
		timers.push(
			window.setTimeout(() => {
				if (seq !== roundSeq || phase !== 'opp_turn') return;

				if (oppHp === 1 && oppItems.includes('sake')) {
					const idx = oppItems.indexOf('sake');
					oppItems = oppItems.filter((_, i) => i !== idx);
					oppHp = Math.min(3, oppHp + 1);
					casinoAudio.playRevolverRelic();
					setPopCallout('🍶 SHOGUN +1 ❤️', 'item');
					statusText = `👺 Shogun drinks Sake (+1 ❤️)!`;
					scheduleSoloAiTurn(seq);
					return;
				}

				if (
					aiKnownNext === null &&
					oppItems.includes('peek') &&
					displayLiveLeft > 0 &&
					displayBlankLeft > 0
				) {
					const idx = oppItems.indexOf('peek');
					oppItems = oppItems.filter((_, i) => i !== idx);
					aiKnownNext = shells[shellIdx];
					casinoAudio.playRevolverRelic();
					statusText = `👺 Shogun inspects the breech...`;
					scheduleSoloAiTurn(seq);
					return;
				}

				const totalRem = Math.max(1, displayLiveLeft + displayBlankLeft);
				const pLive = displayLiveLeft / totalRem;
				let shootSelf = false;
				if (aiKnownNext === false) shootSelf = true;
				else if (aiKnownNext === true) shootSelf = false;
				else if (pLive < 0.36) shootSelf = true;

				// Telegraph opponent barrel POV right at the camera or self!
				oppAimPose = shootSelf ? 'self' : 'you';
				casinoAudio.playAimLock();
				statusText = shootSelf
					? `👺 Shogun turns the barrel toward himself...`
					: `⚠️ Shogun levels the barrels AT YOUR FACE...`;

				timers.push(
					window.setTimeout(() => {
						if (seq !== roundSeq || phase !== 'opp_turn') return;
						resolveSoloShot('opp', shootSelf ? 'opp' : 'me');
					}, 650)
				);
			}, 700)
		);
	}

	// =========================================================================
	// LIVE PVP (AVATAR VS AVATAR OVER SUPABASE REALTIME)
	// =========================================================================
	function hostPvPLobby(targetUser: OnlinePlayerInfo | null = null) {
		if (isMatchActive) return;
		if (chips < wager) return;
		stopHostingLobby(false);

		const matchId = `pvp_${myId}_${Date.now().toString(36)}`;
		hostedMatchId = matchId;
		hostedTargetUser = targetUser ? targetUser.username : null;
		hostedWager = wager;
		casinoAudio.playChipClack(1);

		const emitLobby = () => {
			if (!hostedMatchId) return;
			onBroadcastPvP({
				kind: 'pvp_lobby_open',
				matchId: hostedMatchId,
				hostId: myId,
				hostUsername: myCleanName,
				hostAvatarUrl: myAvatarUrl,
				wager: hostedWager,
				targetUserId: targetUser ? targetUser.id : null,
				ts: Date.now()
			});
		};
		emitLobby();
		pvpHostPulseId = window.setInterval(emitLobby, 4000);
	}

	function acceptPvPLobby(lobby: DojoPvPLobby) {
		if (isMatchActive || chips < lobby.wager) return;
		stopHostingLobby(true);
		casinoAudio.playChipClack(2);
		statusText = `Joining @${lobby.hostUsername}'s ${lobby.wager} $UWU table...`;
		onBroadcastPvP({
			kind: 'pvp_accept',
			matchId: lobby.matchId,
			hostId: lobby.hostId,
			guestId: myId,
			guestUsername: myCleanName,
			guestAvatarUrl: myAvatarUrl,
			wager: lobby.wager
		});
	}

	function startPvPTurnCountdown() {
		if (pvpTurnIntervalId) clearInterval(pvpTurnIntervalId);
		pvpTurnSec = 15;
		const activeSeq = roundSeq;
		pvpTurnIntervalId = window.setInterval(() => {
			if (!isMatchActive || matchMode !== 'pvp' || activeSeq !== roundSeq) {
				if (pvpTurnIntervalId) clearInterval(pvpTurnIntervalId);
				return;
			}
			if (phase !== 'my_turn' && phase !== 'opp_turn') return;
			pvpTurnSec = Math.max(0, pvpTurnSec - 1);
			if (pvpTurnSec === 0) {
				// Host auto-resolves timed-out turn by forcing shooter to shoot self
				if (pvpRole === 'host') {
					const actorRole: 'host' | 'guest' = phase === 'my_turn' ? 'host' : 'guest';
					hostExecuteAction(actorRole, 'fire', actorRole);
				}
			}
		}, 1000);
	}

	function hostExecuteAction(
		actorRole: 'host' | 'guest',
		action: 'fire' | 'peek' | 'sake',
		targetRole?: 'host' | 'guest'
	) {
		if (matchMode !== 'pvp' || pvpRole !== 'host' || !pvpMatchId || !pvpOpponent) return;
		const currentTurnRole: 'host' | 'guest' = phase === 'my_turn' ? 'host' : 'guest';
		if (actorRole !== currentTurnRole) return;

		const actorItems = actorRole === 'host' ? myItems : oppItems;
		const actorId = actorRole === 'host' ? myId : pvpOpponent.id;

		if (action === 'sake') {
			const idx = actorItems.indexOf('sake');
			if (idx === -1) return;
			const nextItems = actorItems.filter((_, i) => i !== idx);
			if (actorRole === 'host') {
				myItems = nextItems;
				myHp = Math.min(3, myHp + 1);
			} else {
				oppItems = nextItems;
				oppHp = Math.min(3, oppHp + 1);
			}
			onBroadcastPvP({
				kind: 'pvp_state_update',
				matchId: pvpMatchId,
				event: 'sake',
				shooterId: actorId,
				hostHp: myHp,
				guestHp: oppHp,
				turn: actorRole,
				liveCount: displayLiveLeft,
				blankCount: displayBlankLeft,
				shellsRemaining: displayTotalShells,
				hostItems: myItems,
				guestItems: oppItems
			});
			applyPvpStateLocally({
				kind: 'pvp_state_update',
				matchId: pvpMatchId,
				event: 'sake',
				shooterId: actorId,
				hostHp: myHp,
				guestHp: oppHp,
				turn: actorRole,
				liveCount: displayLiveLeft,
				blankCount: displayBlankLeft,
				shellsRemaining: displayTotalShells,
				hostItems: myItems,
				guestItems: oppItems
			});
			return;
		}

		if (action === 'peek') {
			const idx = actorItems.indexOf('peek');
			if (idx === -1) return;
			const nextItems = actorItems.filter((_, i) => i !== idx);
			if (actorRole === 'host') myItems = nextItems;
			else oppItems = nextItems;

			const isLive = Boolean(shells[shellIdx]);
			onBroadcastPvP({
				kind: 'pvp_peek_result',
				matchId: pvpMatchId,
				recipientId: actorId,
				isLive
			});
			if (actorRole === 'host') {
				revealPeekBanner(isLive);
			}
			onBroadcastPvP({
				kind: 'pvp_state_update',
				matchId: pvpMatchId,
				event: 'peek',
				shooterId: actorId,
				hostHp: myHp,
				guestHp: oppHp,
				turn: actorRole,
				liveCount: displayLiveLeft,
				blankCount: displayBlankLeft,
				shellsRemaining: displayTotalShells,
				hostItems: myItems,
				guestItems: oppItems
			});
			return;
		}

		// FIRE
		const finalTargetRole = targetRole || (actorRole === 'host' ? 'guest' : 'host');
		const targetId = finalTargetRole === 'host' ? myId : pvpOpponent.id;
		const isLive = Boolean(shells[shellIdx]);
		shellIdx++;
		const shellsRemaining = Math.max(0, shells.length - shellIdx);
		const liveLeft = shells.slice(shellIdx).filter(Boolean).length;
		const blankLeft = shells.slice(shellIdx).filter((s) => !s).length;

		let nextHostHp = myHp;
		let nextGuestHp = oppHp;
		if (isLive) {
			if (finalTargetRole === 'host') nextHostHp = Math.max(0, nextHostHp - 1);
			else nextGuestHp = Math.max(0, nextGuestHp - 1);
		}

		const keepTurn = actorRole === finalTargetRole && !isLive;
		const nextTurn: 'host' | 'guest' = keepTurn
			? actorRole
			: actorRole === 'host'
				? 'guest'
				: 'host';

		const winnerId =
			nextHostHp <= 0 ? pvpOpponent.id : nextGuestHp <= 0 ? myId : undefined;

		const updateEv: DojoPvPEvent = {
			kind: 'pvp_state_update',
			matchId: pvpMatchId,
			event: winnerId ? 'end' : 'shot',
			shooterId: actorId,
			targetId,
			isLive,
			keepTurn,
			hostHp: nextHostHp,
			guestHp: nextGuestHp,
			turn: nextTurn,
			liveCount: liveLeft,
			blankCount: blankLeft,
			shellsRemaining,
			hostItems: myItems,
			guestItems: oppItems,
			winnerId
		};

		onBroadcastPvP(updateEv);
		applyPvpStateLocally(updateEv);

		if (!winnerId && shellsRemaining === 0) {
			const seq = roundSeq;
			const mId = pvpMatchId;
			timers.push(
				window.setTimeout(() => {
					if (seq !== roundSeq || pvpMatchId !== mId || phase === 'ended') return;
					const mag = generateMagazine();
					shells = mag.list;
					shellIdx = 0;
					myItems = refillItems(myItems, false);
					oppItems = refillItems(oppItems, false);
					const reloadEv: DojoPvPEvent = {
						kind: 'pvp_state_update',
						matchId: mId,
						event: 'reload',
						hostHp: myHp,
						guestHp: oppHp,
						turn: nextTurn,
						liveCount: mag.liveCount,
						blankCount: mag.blankCount,
						shellsRemaining: mag.list.length,
						hostItems: myItems,
						guestItems: oppItems
					};
					onBroadcastPvP(reloadEv);
					applyPvpStateLocally(reloadEv);
				}, 820)
			);
		}
	}

	function applyPvpStateLocally(ev: Extract<DojoPvPEvent, { kind: 'pvp_state_update' }>) {
		if (!pvpMatchId || ev.matchId !== pvpMatchId) return;

		myHp = pvpRole === 'host' ? ev.hostHp : ev.guestHp;
		oppHp = pvpRole === 'host' ? ev.guestHp : ev.hostHp;
		myItems = pvpRole === 'host' ? ev.hostItems : ev.guestItems;
		oppItems = pvpRole === 'host' ? ev.guestItems : ev.hostItems;
		displayLiveLeft = ev.liveCount;
		displayBlankLeft = ev.blankCount;
		displayTotalShells = ev.shellsRemaining;

		const isMyTurnNext =
			(pvpRole === 'host' && ev.turn === 'host') ||
			(pvpRole === 'guest' && ev.turn === 'guest');

		if (ev.event === 'sake') {
			casinoAudio.playRevolverRelic();
			setPopCallout('🍶 +1 ❤️ SAKE!', 'item');
			statusText = ev.shooterId === myId ? 'You drank Sake (+1 ❤️)!' : `${oppDisplayName} drank Sake (+1 ❤️)!`;
			return;
		}

		if (ev.event === 'peek') {
			casinoAudio.playRevolverRelic();
			if (ev.shooterId !== myId) {
				statusText = `${oppDisplayName} peeked into the chamber...`;
			}
			return;
		}

		if (ev.event === 'reload') {
			showLoadSequence(
				ev.liveCount,
				ev.blankCount,
				isMyTurnNext ? 'my_turn' : 'opp_turn',
				() => {
					statusText = isMyTurnNext
						? `YOUR TURN — Fire or risk yourself!`
						: `${oppDisplayName}'s turn...`;
					startPvPTurnCountdown();
				}
			);
			return;
		}

		if (ev.event === 'shot' || ev.event === 'end') {
			myAimPose = 'rest';
			oppAimPose = 'none';
			peekedShell = null;
			const targetWasOpp = ev.targetId !== myId;
			triggerShotVisuals(Boolean(ev.isLive), targetWasOpp ? 'opp' : 'me', Boolean(ev.keepTurn));

			if (ev.event === 'end' || ev.winnerId) {
				phase = 'ended';
				if (pvpTurnIntervalId) clearInterval(pvpTurnIntervalId);
				if (ev.winnerId === myId) {
					oppReact = 'ko';
					endedWon = true;
					endedHeadline = `🏆 PVP VICTORY! Won +${pvpPot.toLocaleString()} $UWU vs ${oppDisplayName}!`;
					statusText = endedHeadline;
					casinoAudio.playWinFanfare('jackpot');
					fx?.triggerWinFx('jackpot', pvpPot, 'DUEL WON!');
					onSettlePvPWin(pvpPot, currentStake, pvpOpponent?.username || 'rival');
				} else {
					endedWon = false;
					endedHeadline = `💀 DEFEATED! ${oppDisplayName} claimed ${pvpPot.toLocaleString()} $UWU.`;
					statusText = endedHeadline;
					casinoAudio.playLossThud();
					fx?.triggerLossFx('RIVAL CLAIMED THE POT');
					onSettleLoss();
				}
				return;
			}

			phase = isMyTurnNext ? 'my_turn' : 'opp_turn';
			startPvPTurnCountdown();
			statusText = ev.keepTurn
				? isMyTurnNext
					? `😤 SAFE BLANK! Keep your turn!`
					: `${oppDisplayName} survived a Blank on self — goes again!`
				: isMyTurnNext
					? `YOUR TURN! Aim at ${oppDisplayName} or yourself.`
					: `${oppDisplayName} is aiming...`;
		}
	}

	function revealPeekBanner(isLive: boolean) {
		peekedShell = isLive;
		casinoAudio.playRevolverRelic();
		statusText = isLive
			? '🔍 PEEK: RED LIVE SHELL NEXT!'
			: '🔍 PEEK: GRAY BLANK SHELL NEXT!';
		if (peekBannerTimer) clearTimeout(peekBannerTimer);
		peekBannerTimer = window.setTimeout(() => {
			peekedShell = null;
		}, 2400);
	}

	// Process incoming PvP Realtime events safely once per seq
	$effect(() => {
		const pkt = incomingPvpEvent;
		if (!pkt || pkt.seq <= lastProcessedPvpSeq) return;
		lastProcessedPvpSeq = pkt.seq;
		const ev = pkt.event;

		if (ev.kind === 'pvp_accept') {
			if (!hostedMatchId || ev.matchId !== hostedMatchId || ev.hostId !== myId) return;
			stopHostingLobby(false);
			if (!onDeductWager(hostedWager)) {
				onBroadcastPvP({ kind: 'pvp_forfeit', matchId: ev.matchId, quitterId: myId });
				return;
			}
			clearTimers();
			roundSeq++;
			matchMode = 'pvp';
			pvpRole = 'host';
			pvpMatchId = ev.matchId;
			currentStake = hostedWager;
			pvpPot = hostedWager * 2;
			pvpOpponent = { id: ev.guestId, username: ev.guestUsername, avatarUrl: ev.guestAvatarUrl };
			myHp = 3;
			oppHp = 3;
			oppReact = 'idle';
			endedHeadline = '';
			const mag = generateMagazine();
			shells = mag.list;
			shellIdx = 0;
			myItems = refillItems([], true);
			oppItems = refillItems([], true);

			onBroadcastPvP({
				kind: 'pvp_start',
				matchId: ev.matchId,
				host: { id: myId, username: myCleanName, avatarUrl: myAvatarUrl },
				guest: { id: ev.guestId, username: ev.guestUsername, avatarUrl: ev.guestAvatarUrl },
				wager: hostedWager,
				pot: pvpPot,
				hostHp: 3,
				guestHp: 3,
				turn: 'host',
				liveCount: mag.liveCount,
				blankCount: mag.blankCount,
				totalShells: mag.list.length,
				hostItems: myItems,
				guestItems: oppItems
			});

			showLoadSequence(mag.liveCount, mag.blankCount, 'my_turn', () => {
				statusText = `PVP LIVE vs @${ev.guestUsername}! YOUR TURN — Pick your target!`;
				startPvPTurnCountdown();
			});
			return;
		}

		if (ev.kind === 'pvp_start') {
			if (ev.guest.id !== myId) return;
			stopHostingLobby(true);
			if (!onDeductWager(ev.wager)) {
				onBroadcastPvP({ kind: 'pvp_forfeit', matchId: ev.matchId, quitterId: myId });
				statusText = `Insufficient $UWU (${ev.wager}) for PvP duel.`;
				return;
			}
			clearTimers();
			roundSeq++;
			matchMode = 'pvp';
			pvpRole = 'guest';
			pvpMatchId = ev.matchId;
			currentStake = ev.wager;
			pvpPot = ev.pot;
			pvpOpponent = ev.host;
			myHp = ev.guestHp;
			oppHp = ev.hostHp;
			oppReact = 'idle';
			endedHeadline = '';
			myItems = ev.guestItems;
			oppItems = ev.hostItems;

			const isMyTurn = ev.turn === 'guest';
			showLoadSequence(
				ev.liveCount,
				ev.blankCount,
				isMyTurn ? 'my_turn' : 'opp_turn',
				() => {
					statusText = isMyTurn
						? `PVP LIVE vs @${ev.host.username}! YOUR TURN!`
						: `PVP LIVE! @${ev.host.username} goes first...`;
					startPvPTurnCountdown();
				}
			);
			return;
		}

		if (ev.kind === 'pvp_aim') {
			if (!pvpMatchId || ev.matchId !== pvpMatchId || ev.shooterId === myId) return;
			oppAimPose = ev.aim === 'opponent' ? 'you' : ev.aim === 'self' ? 'self' : 'none';
			if (ev.aim !== 'none') casinoAudio.playAimLock();
			return;
		}

		if (ev.kind === 'pvp_action') {
			if (pvpRole !== 'host' || !pvpMatchId || ev.matchId !== pvpMatchId) return;
			if (!pvpOpponent || ev.actorId !== pvpOpponent.id) return;
			hostExecuteAction('guest', ev.action, ev.target);
			return;
		}

		if (ev.kind === 'pvp_peek_result') {
			if (!pvpMatchId || ev.matchId !== pvpMatchId || ev.recipientId !== myId) return;
			revealPeekBanner(ev.isLive);
			return;
		}

		if (ev.kind === 'pvp_state_update') {
			if (pvpRole === 'host') return; // Host already applied locally
			applyPvpStateLocally(ev);
			return;
		}

		if (ev.kind === 'pvp_forfeit') {
			const matchesActiveOpp =
				pvpMatchId &&
				pvpOpponent &&
				ev.quitterId === pvpOpponent.id &&
				(ev.matchId === pvpMatchId || ev.matchId === '*');
			if (!matchesActiveOpp || !isMatchActive || matchMode !== 'pvp') return;
			clearTimers();
			phase = 'ended';
			oppReact = 'ko';
			endedWon = true;
			endedHeadline = `🏆 OPPONENT FLED! Won +${pvpPot.toLocaleString()} $UWU!`;
			statusText = endedHeadline;
			casinoAudio.playWinFanfare('big');
			fx?.triggerWinFx('big', pvpPot, 'OPPONENT FORFEIT!');
			onSettlePvPWin(pvpPot, currentStake, pvpOpponent?.username || 'rival');
		}
	});

	// =========================================================================
	// UNIFIED PLAYER INPUT HANDLERS (BOTH SOLO & PVP)
	// =========================================================================
	function setMyAim(next: 'rest' | 'opponent' | 'self') {
		if (phase !== 'my_turn' || myAimPose === next) return;
		myAimPose = next;
		if (next !== 'rest') casinoAudio.playAimLock();

		if (matchMode === 'pvp' && pvpMatchId) {
			const now = Date.now();
			if (now - lastAimSentAt > 160 || next === 'rest') {
				lastAimSentAt = now;
				onBroadcastPvP({
					kind: 'pvp_aim',
					matchId: pvpMatchId,
					shooterId: myId,
					aim: next === 'rest' ? 'none' : next
				});
			}
		}
	}

	function handleFire(targetChoice: 'opp' | 'me') {
		if (phase !== 'my_turn') return;
		if (matchMode === 'solo') {
			resolveSoloShot('me', targetChoice);
			return;
		}
		if (!pvpMatchId) return;
		const targetRole: 'host' | 'guest' =
			targetChoice === 'me'
				? pvpRole
				: pvpRole === 'host'
					? 'guest'
					: 'host';

		if (pvpRole === 'host') {
			hostExecuteAction('host', 'fire', targetRole);
		} else {
			phase = 'opp_turn'; // prevent double clicks until host replies
			statusText = 'Pulling trigger...';
			onBroadcastPvP({
				kind: 'pvp_action',
				matchId: pvpMatchId,
				actorId: myId,
				action: 'fire',
				target: targetRole
			});
		}
	}

	function handleUseItem(kind: DojoPvPItem) {
		if (phase !== 'my_turn') return;
		if (!myItems.includes(kind)) return;
		if (kind === 'sake' && myHp >= 3) return;

		if (matchMode === 'solo') {
			const idx = myItems.indexOf(kind);
			myItems = myItems.filter((_, i) => i !== idx);
			if (kind === 'peek') {
				revealPeekBanner(Boolean(shells[shellIdx]));
			} else {
				myHp = Math.min(3, myHp + 1);
				casinoAudio.playRevolverRelic();
				setPopCallout('🍶 +1 ❤️ SAKE!', 'item');
				fx?.triggerSakuraPetals(10);
				statusText = `Drank Kyoto Sake — Restored HP to ${myHp}/3 ❤️!`;
			}
			return;
		}

		if (!pvpMatchId) return;
		if (pvpRole === 'host') {
			hostExecuteAction('host', kind);
		} else {
			onBroadcastPvP({
				kind: 'pvp_action',
				matchId: pvpMatchId,
				actorId: myId,
				action: kind
			});
		}
	}

	function handleForfeitMatch() {
		if (!isMatchActive) return;
		clearTimers();
		if (matchMode === 'pvp' && pvpMatchId) {
			onBroadcastPvP({ kind: 'pvp_forfeit', matchId: pvpMatchId, quitterId: myId });
		}
		phase = 'ended';
		endedWon = false;
		endedHeadline = '🏳️ Forfeited match.';
		statusText = endedHeadline;
		onSettleLoss();
	}

	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (!isMatchActive && lobbyMode === 'solo' && chips >= wager) {
				startSoloDuel();
			}
		}
	});

	onDestroy(() => {
		if (isMatchActive && matchMode === 'pvp' && pvpMatchId) {
			onBroadcastPvP({ kind: 'pvp_forfeit', matchId: pvpMatchId, quitterId: myId });
		}
		stopHostingLobby(true);
		clearTimers();
		onLockChange?.(false);
	});
</script>

<div class="pov-arena {selfHitFlash ? 'self-hit-shake' : ''}">
	<!-- 1. TOP MINIMAL HUD STRIP (Avatars + Hearts + Shell Rack + Pot) -->
	<div class="hud-strip">
		<div class="fighter-pill {phase === 'my_turn' ? 'active-turn' : ''}">
			<img src={myAvatarSrc} alt={myCleanName} class="hud-avatar-thumb" />
			<span class="fp-name">@{myCleanName}</span>
			<span class="fp-hearts" title="Your HP ({myHp}/3)">
				{#each [0, 1, 2] as h}
					<span class="hp-dot {h < myHp ? 'on' : 'off'}">❤️</span>
				{/each}
			</span>
		</div>

		<div class="shell-rack">
			<span class="rack-pill live" title="Live Red Shells Remaining">🔴 {phase === 'idle' ? '?' : displayLiveLeft}</span>
			<span class="rack-pill blank" title="Blank Gray Shells Remaining">⚪ {phase === 'idle' ? '?' : displayBlankLeft}</span>
			<div class="hidden-pips" aria-label="Shells in chamber">
				{#each Array(Math.min(6, displayTotalShells)) as _}
					<span class="brass-pip"></span>
				{/each}
			</div>
			<span class="pot-pill">
				{matchMode === 'pvp' ? '2×' : `${soloPotMult.toFixed(1)}×`} {currentPotAmount.toLocaleString()} $UWU
			</span>
		</div>

		<div class="fighter-pill right {phase === 'opp_turn' ? 'active-turn danger' : ''}">
			<span class="fp-hearts" title="Opponent HP ({oppHp}/3)">
				{#each [0, 1, 2] as h}
					<span class="hp-dot {h < oppHp ? 'on' : 'off'}">❤️</span>
				{/each}
			</span>
			<span class="fp-name">{oppDisplayName}</span>
			{#if isMatchActive && matchMode === 'pvp'}
				<span class="pvp-clock" class:urgent={pvpTurnSec <= 5}>{pvpTurnSec}s</span>
				<button type="button" class="forfeit-mini" title="Forfeit Match" onclick={handleForfeitMatch}>🏳️</button>
			{/if}
		</div>
	</div>

	<!-- 2. FIRST-PERSON DUEL TABLE VIEWPORT -->
	<div class="duel-viewport">
		<!-- Hanging Paper Lanterns + Sakura Night Glow -->
		<div class="lantern-hang left">🏮</div>
		<div class="lantern-hang right">🏮</div>
		<div class="wood-table-top"></div>

		<!-- OPPONENT AVATAR SITTING ACROSS THE TABLE -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="opponent-seat {phase === 'my_turn' ? 'targetable' : ''} {myAimPose === 'opponent' ? 'locked-on' : ''} react-{oppReact}"
			onmouseenter={() => setMyAim('opponent')}
			onmouseleave={() => setMyAim('rest')}
			onclick={() => {
				if (phase === 'my_turn') handleFire('opp');
			}}
		>
			<div class="opp-avatar-wrap">
				<img src={oppAvatarActiveSrc} alt={oppDisplayName} class="opp-avatar-img" />

				{#if myAimPose === 'opponent' && phase === 'my_turn'}
					<div class="sweat-drop">💧</div>
					<div class="crosshair-reticle">
						<span class="ret-tl"></span><span class="ret-tr"></span>
						<span class="ret-bl"></span><span class="ret-br"></span>
						<span class="ret-tag">CLICK TO SHOOT</span>
					</div>
				{/if}

				{#if oppDmgPop}
					<div class="opp-dmg-pop">{oppDmgPop}</div>
				{/if}
			</div>

			<!-- OPPONENT HOLDING THE SHOTGUN POINTED AT CAMERA OR SELF! -->
			{#if phase === 'opp_turn' && oppAimPose !== 'none'}
				<div class="opp-gun-pov {oppAimPose === 'you' ? 'point-at-you' : 'point-at-self'}">
					{#if oppAimPose === 'you'}
						<svg viewBox="0 0 90 48" class="twin-muzzle-svg">
							<!-- Stock receding back to opponent -->
							<rect x="24" y="6" width="42" height="14" rx="4" fill="#3f2718" stroke="#1c110a" stroke-width="2" />
							<!-- Twin staring bores facing YOU -->
							<circle cx="33" cy="26" r="14" fill="#1e293b" stroke="#94a3b8" stroke-width="2.5" />
							<circle cx="57" cy="26" r="14" fill="#1e293b" stroke="#94a3b8" stroke-width="2.5" />
							<circle cx="33" cy="26" r="9.5" fill="#020617" />
							<circle cx="57" cy="26" r="9.5" fill="#020617" />
							<!-- Red bead sight between barrels -->
							<circle cx="45" cy="11" r="3" fill="#ff1744" />
						</svg>
						<div class="danger-aim-tag">⚠️ AIMING AT YOU!</div>
					{:else}
						<div class="opp-self-tag">🪞 AIMING AT SELF...</div>
					{/if}
				</div>
			{/if}
		</div>

		<!-- VISUAL SHELL LOADING TRAY OVERLAY -->
		{#if isLoadingShells}
			<div class="shell-load-banner">
				<div class="load-title">
					LOADING {loadingFanShells.filter(Boolean).length} 🔴 LIVE • {loadingFanShells.filter((s) => !s).length} ⚪ BLANK
				</div>
				<div class="fan-shells">
					{#each loadingFanShells as isLive, idx}
						<div class="shell-cartridge {isLive ? 'live' : 'blank'}" style="animation-delay:{idx * 70}ms;">
							<span class="shell-brass"></span>
							<span class="shell-body"></span>
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<!-- PEEK BREECH REVEAL -->
		{#if peekedShell !== null}
			<div class="peek-reveal-card {peekedShell ? 'live' : 'blank'}">
				<span>🔍 NEXT SHELL IN BREECH:</span>
				<strong>{peekedShell ? '🔴 LIVE ROUND!' : '⚪ BLANK ROUND (SAFE)!'}</strong>
			</div>
		{/if}

		<!-- CENTER COMIC SHOT CALLOUT -->
		{#if centerPopText}
			<div class="center-callout kind-{centerPopKind}">{centerPopText}</div>
		{/if}

		<!-- EJECTED SPINNING SHOTGUN SHELL CASING -->
		{#if ejectedShell !== 'none'}
			<div class="ejected-casing {ejectedShell}"></div>
		{/if}

		<!-- FOREGROUND: FIRST-PERSON SHOTGUN BARRELS HELD BY PLAYER -->
		<div
			class="fp-shotgun-rig pose-{phase === 'opp_turn' ? 'away' : myAimPose} {gunKick ? 'recoil' : ''}"
			aria-hidden="true"
		>
			{#if muzzleKind === 'blast'}
				<svg viewBox="0 0 140 120" class="muzzle-flash-svg">
					<polygon
						points="70,2 84,38 124,20 96,54 138,70 94,82 114,116 74,90 48,118 52,82 8,74 44,50 18,18 58,36"
						fill="#fef08a"
						stroke="#f97316"
						stroke-width="3"
					/>
					<circle cx="70" cy="60" r="22" fill="#ffffff" />
				</svg>
			{:else if muzzleKind === 'dry'}
				<div class="dry-spark">*CLICK*</div>
			{/if}

			<svg viewBox="0 0 160 150" class="fp-shotgun-svg">
				<!-- Rear Gunmetal Receiver & Sakura Wood Stock -->
				<polygon points="56,148 104,148 94,94 66,94" fill="#5c2b1e" stroke="#1e0d08" stroke-width="2.5" />
				<rect x="64" y="64" width="32" height="36" rx="2" fill="#334155" stroke="#0f172a" stroke-width="2" />
				<!-- Pump Forend -->
				<rect x="67" y="34" width="26" height="30" rx="2" fill="#7c2d12" stroke="#1e0d08" stroke-width="2" />
				<!-- Twin Blued-Steel Barrels tapering in 1st-person perspective -->
				<polygon points="69,34 79,34 78,6 71,6" fill="#475569" stroke="#0f172a" stroke-width="1.5" />
				<polygon points="81,34 91,34 89,6 82,6" fill="#475569" stroke="#0f172a" stroke-width="1.5" />
				<!-- Rear Sight Notch & Glowing Crimson Front Bead -->
				<rect x="75" y="65" width="10" height="4" fill="#0f172a" />
				<circle cx="80" cy="7" r="3" fill={myAimPose === 'opponent' ? '#ff1744' : '#fbbf24'} />
			</svg>
		</div>

		<!-- ERGONOMIC FLANKING DIRECT CONTROLS (Zero Clutter) -->
		{#if phase === 'my_turn' || phase === 'opp_turn' || phase === 'loading'}
			<div class="table-controls-left">
				<button
					type="button"
					class="pov-action-btn shoot-opp"
					disabled={phase !== 'my_turn'}
					onmouseenter={() => setMyAim('opponent')}
					onmouseleave={() => setMyAim('rest')}
					onclick={() => handleFire('opp')}
				>
					<span class="act-main">🎯 SHOOT {oppShortName}</span>
					<small>Blast opponent (-1 ❤️ if Live)</small>
				</button>

				{#if peekCount > 0}
					<button
						type="button"
						class="prop-btn peek"
						disabled={phase !== 'my_turn'}
						title="Peek at the next shell inside the breech"
						onclick={() => handleUseItem('peek')}
					>
						🔍 PEEK <span class="prop-cnt">×{peekCount}</span>
					</button>
				{/if}
			</div>

			<div class="table-controls-right">
				<button
					type="button"
					class="pov-action-btn shoot-self"
					disabled={phase !== 'my_turn'}
					onmouseenter={() => setMyAim('self')}
					onmouseleave={() => setMyAim('rest')}
					onclick={() => handleFire('me')}
				>
					<span class="act-main">🪞 SHOOT SELF</span>
					<small>Blank = Extra Turn {matchMode === 'solo' ? '+0.5×' : ''}</small>
				</button>

				{#if sakeCount > 0}
					<button
						type="button"
						class="prop-btn sake"
						disabled={phase !== 'my_turn' || myHp >= 3}
						title="Drink Kyoto Sake to restore +1 ❤️ HP"
						onclick={() => handleUseItem('sake')}
					>
						🍶 SAKE +1❤️ <span class="prop-cnt">×{sakeCount}</span>
					</button>
				{/if}
			</div>
		{/if}

		<!-- IDLE / MATCHMAKING OVERLAY (Solo vs Shogun OR Live PvP Lobby) -->
		{#if phase === 'idle' || phase === 'ended'}
			<div class="idle-overlay">
				<div class="mode-switch-bar">
					<button
						type="button"
						class="mode-pill {lobbyMode === 'solo' ? 'active' : ''}"
						onclick={() => {
							casinoAudio.playChipClack(1);
							lobbyMode = 'solo';
						}}
					>
						⚔️ SOLO VS SHOGUN
					</button>
					<button
						type="button"
						class="mode-pill {lobbyMode === 'pvp' ? 'active' : ''}"
						onclick={() => {
							casinoAudio.playChipClack(1);
							lobbyMode = 'pvp';
						}}
					>
						🥊 LIVE PVP (2× POT)
						{#if visibleOpenTables.length > 0}
							<span class="open-dot">{visibleOpenTables.length}</span>
						{/if}
					</button>
				</div>

				<!-- 1-LINE VISUAL RULE STRIP -->
				<div class="rule-strip">
					<span>🔴 Red = <b>-1 ❤️</b></span>
					<span>•</span>
					<span>⚪ Gray = <b>Safe</b></span>
					<span>•</span>
					<span>🪞 Shoot Self + Blank = <b>Extra Turn</b></span>
				</div>

				{#if endedHeadline}
					<div class="result-banner {endedWon ? 'won' : 'lost'}">{endedHeadline}</div>
				{/if}

				{#if lobbyMode === 'solo'}
					<div class="solo-matchup-box">
						<div class="vs-fighter">
							<img src={myAvatarSrc} alt={myCleanName} class="vs-avatar" />
							<span>@{myCleanName}</span>
						</div>
						<div class="vs-center">
							<div class="vs-badge">VS</div>
							<button
								type="button"
								class="start-duel-btn"
								disabled={chips < wager}
								onclick={startSoloDuel}
							>
								🔫 {phase === 'ended' ? 'REMATCH' : 'START DUEL'} ({wager} $UWU) [SPACE]
							</button>
						</div>
						<div class="vs-fighter">
							<img src={shogunAvatarSrc} alt="Shogun Unicorn" class="vs-avatar" />
							<span>👺 Shogun</span>
						</div>
					</div>
				{:else}
					<div class="pvp-lobby-box">
						{#if hostedMatchId}
							<div class="hosting-banner">
								<span>
									⏳ Waiting for rival at <strong>{hostedWager} $UWU</strong>
									{hostedTargetUser ? ` (Challenged @${hostedTargetUser})` : ' (Open Table)'}...
								</span>
								<button
									type="button"
									class="win98-mini-btn cancel"
									onclick={() => stopHostingLobby(true)}
								>
									Cancel
								</button>
							</div>
						{:else}
							<div class="pvp-cols">
								<div class="pvp-col">
									<div class="pvp-col-head">
										<span>🔥 Open Tables</span>
										<button
											type="button"
											class="host-btn"
											disabled={chips < wager}
											onclick={() => hostPvPLobby(null)}
										>
											+ Host ({wager} $UWU)
										</button>
									</div>
									<div class="pvp-scroll-list">
										{#if visibleOpenTables.length === 0}
											<div class="pvp-empty">No open tables — Host one or challenge someone!</div>
										{:else}
											{#each visibleOpenTables as tbl (tbl.matchId)}
												<div class="pvp-row">
													<img
														src={lobbyAvatarCache[tbl.hostId] || '/traits/body/classic.png'}
														alt={tbl.hostUsername}
														class="row-avatar"
													/>
													<span class="row-user">@{tbl.hostUsername}</span>
													<span class="row-stake">{tbl.wager} $UWU</span>
													<button
														type="button"
														class="accept-btn"
														disabled={chips < tbl.wager}
														onclick={() => acceptPvPLobby(tbl)}
													>
														⚔️ Accept
													</button>
												</div>
											{/each}
										{/if}
									</div>
								</div>

								<div class="pvp-col">
									<div class="pvp-col-head">
										<span>👥 Online Players ({visiblePeerList.length})</span>
									</div>
									<div class="pvp-scroll-list">
										{#if visiblePeerList.length === 0}
											<div class="pvp-empty">No other players online right now. Play Solo vs Shogun!</div>
										{:else}
											{#each visiblePeerList as pl (pl.id)}
												<div class="pvp-row">
													<img
														src={lobbyAvatarCache[pl.id] || '/traits/body/classic.png'}
														alt={pl.username}
														class="row-avatar"
													/>
													<span class="row-user">@{pl.username}</span>
													<button
														type="button"
														class="chal-btn"
														disabled={chips < wager}
														onclick={() => hostPvPLobby(pl)}
													>
														⚡ Challenge ({wager})
													</button>
												</div>
											{/each}
										{/if}
									</div>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</div>

	<!-- 3. CRISP PLAIN-ENGLISH STATUS TICKER -->
	<div class="status-ticker">{statusText}</div>
</div>

<style>
	.pov-arena {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		overflow: hidden;
		user-select: none;
	}

	.pov-arena.self-hit-shake {
		animation: hitShake 280ms linear;
		box-shadow: inset 0 0 36px rgba(239, 68, 68, 0.85);
	}

	@keyframes hitShake {
		0%, 100% { transform: translate(0, 0); }
		25% { transform: translate(-6px, 3px); }
		50% { transform: translate(6px, -4px); }
		75% { transform: translate(-4px, -2px); }
	}

	/* 1. TOP HUD STRIP */
	.hud-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-shrink: 0;
	}

	.fighter-pill {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 2px 7px;
		background: #141022;
		color: #e2e8f0;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		font-size: 10.5px;
		min-width: 0;
	}

	.fighter-pill.active-turn {
		background: #142c1a;
		outline: 2px solid #4ade80;
	}

	.fighter-pill.active-turn.danger {
		background: #361016;
		outline: 2px solid #f43f5e;
	}

	.hud-avatar-thumb {
		width: 20px;
		height: 20px;
		image-rendering: pixelated;
		flex-shrink: 0;
	}

	.fp-name {
		font-weight: bold;
		max-width: 92px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.fp-hearts {
		display: inline-flex;
		gap: 1px;
		font-size: 10px;
	}

	.hp-dot.off {
		opacity: 0.2;
		filter: grayscale(1);
	}

	.pvp-clock {
		font-family: 'Courier New', monospace;
		font-weight: 900;
		font-size: 10px;
		background: #0f172a;
		color: #fde047;
		padding: 1px 4px;
		border: 1px solid #475569;
	}

	.pvp-clock.urgent {
		background: #991b1b;
		color: #ffffff;
	}

	.forfeit-mini {
		background: #d4d0c8;
		border: 1px solid #404040;
		font-size: 10px;
		padding: 0 3px;
		cursor: pointer;
	}

	.shell-rack {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 2px 8px;
		background: #0d0917;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.rack-pill {
		font-size: 10px;
		font-weight: 900;
		padding: 1px 5px;
	}

	.rack-pill.live {
		background: #450a0a;
		color: #fca5a5;
		border: 1px solid #ef4444;
	}

	.rack-pill.blank {
		background: #1e293b;
		color: #e2e8f0;
		border: 1px solid #94a3b8;
	}

	.hidden-pips {
		display: flex;
		gap: 2px;
	}

	.brass-pip {
		width: 6px;
		height: 11px;
		background: linear-gradient(180deg, #94a3b8 0%, #94a3b8 65%, #f59e0b 65%, #b45309 100%);
		border: 1px solid #020617;
	}

	.pot-pill {
		font-size: 10.5px;
		font-weight: 900;
		color: #fde047;
		padding-left: 4px;
		border-left: 1px solid #334155;
	}

	/* 2. FIRST-PERSON DUEL TABLE VIEWPORT */
	.duel-viewport {
		flex: 1;
		min-height: 0;
		position: relative;
		overflow: hidden;
		background:
			radial-gradient(circle at 50% 24%, rgba(244, 63, 94, 0.22), transparent 55%),
			linear-gradient(180deg, #12091d 0%, #1f0e1c 54%, #2e1810 55%, #1a0d08 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.lantern-hang {
		position: absolute;
		top: 4px;
		font-size: 18px;
		opacity: 0.78;
		filter: drop-shadow(0 0 8px rgba(251, 146, 60, 0.8));
		pointer-events: none;
	}

	.lantern-hang.left { left: 16px; }
	.lantern-hang.right { right: 16px; }

	.wood-table-top {
		position: absolute;
		left: 8%;
		right: 8%;
		top: 52%;
		bottom: -10px;
		background: linear-gradient(180deg, #4b2818 0%, #2b150c 100%);
		border-top: 3px solid #7c472b;
		box-shadow: 0 -6px 22px rgba(0, 0, 0, 0.65);
		transform: perspective(260px) rotateX(18deg);
		pointer-events: none;
	}

	/* OPPONENT SEAT */
	.opponent-seat {
		position: absolute;
		top: 8px;
		left: 50%;
		transform: translateX(-50%);
		width: 150px;
		height: 122px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		z-index: 4;
		transition: transform 140ms ease, filter 140ms ease;
	}

	.opponent-seat.targetable {
		cursor: crosshair;
	}

	.opponent-seat.locked-on .opp-avatar-img {
		animation: nervousShake 140ms infinite linear;
		filter: drop-shadow(0 0 12px rgba(244, 63, 94, 0.85));
	}

	.opponent-seat.react-hit {
		transform: translateX(-50%) translateY(-10px) rotate(12deg);
		filter: brightness(2.2) drop-shadow(0 0 16px #ef4444);
	}

	.opponent-seat.react-smirk {
		transform: translateX(-50%) scale(1.07);
	}

	.opponent-seat.react-ko {
		transform: translateX(-50%) translateY(20px) rotate(68deg);
		filter: grayscale(1) opacity(0.55);
	}

	@keyframes nervousShake {
		0%, 100% { transform: translate(0, 0); }
		50% { transform: translate(1.5px, -1px); }
	}

	.opp-avatar-wrap {
		position: relative;
		width: 108px;
		height: 108px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.opp-avatar-img {
		width: 104px;
		height: 104px;
		object-fit: contain;
		image-rendering: pixelated;
		filter: drop-shadow(0 6px 10px rgba(0, 0, 0, 0.8));
	}

	.sweat-drop {
		position: absolute;
		top: 6px;
		right: 6px;
		font-size: 16px;
		animation: sweatBounce 0.55s infinite alternate;
	}

	@keyframes sweatBounce {
		from { transform: translateY(0); }
		to { transform: translateY(4px); }
	}

	.crosshair-reticle {
		position: absolute;
		inset: 2px;
		pointer-events: none;
	}

	.crosshair-reticle span[class^='ret-t'],
	.crosshair-reticle span[class^='ret-b'] {
		position: absolute;
		width: 14px;
		height: 14px;
		border-color: #ff1744;
		border-style: solid;
	}

	.ret-tl { top: 0; left: 0; border-width: 3px 0 0 3px; }
	.ret-tr { top: 0; right: 0; border-width: 3px 3px 0 0; }
	.ret-bl { bottom: 0; left: 0; border-width: 0 0 3px 3px; }
	.ret-br { bottom: 0; right: 0; border-width: 0 3px 3px 0; }

	.ret-tag {
		position: absolute;
		bottom: -8px;
		left: 50%;
		transform: translateX(-50%);
		background: #b91c1c;
		color: #ffffff;
		font-size: 9px;
		font-weight: 900;
		padding: 1px 6px;
		white-space: nowrap;
		border: 1px solid #fecaca;
	}

	.opp-dmg-pop {
		position: absolute;
		top: 4px;
		left: 50%;
		transform: translateX(-50%);
		background: #dc2626;
		color: #fef08a;
		font-size: 14px;
		font-weight: 900;
		padding: 2px 8px;
		border: 2px solid #ffffff;
		z-index: 10;
	}

	/* OPPONENT AIMING AT YOUR FACE */
	.opp-gun-pov {
		position: absolute;
		bottom: -14px;
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		flex-direction: column;
		align-items: center;
		z-index: 8;
		pointer-events: none;
	}

	.twin-muzzle-svg {
		width: 78px;
		height: 42px;
		filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.9));
		animation: muzzleLoom 320ms ease-out;
	}

	@keyframes muzzleLoom {
		from { transform: scale(0.65); opacity: 0.3; }
		to { transform: scale(1); opacity: 1; }
	}

	.danger-aim-tag {
		background: #991b1b;
		color: #fef08a;
		font-size: 9.5px;
		font-weight: 900;
		padding: 1px 6px;
		border: 1px solid #fca5a5;
		white-space: nowrap;
	}

	.opp-self-tag {
		background: #78350f;
		color: #fde68a;
		font-size: 9.5px;
		font-weight: 900;
		padding: 2px 7px;
		border: 1px solid #fbbf24;
		white-space: nowrap;
	}

	/* VISUAL SHELL LOADING OVERLAY */
	.shell-load-banner {
		position: absolute;
		left: 50%;
		top: 52%;
		transform: translate(-50%, -50%);
		z-index: 12;
		background: rgba(10, 6, 18, 0.94);
		border: 2px solid #fbbf24;
		padding: 8px 14px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.85);
	}

	.load-title {
		font-size: 11px;
		font-weight: 900;
		color: #fef08a;
		letter-spacing: 0.4px;
	}

	.fan-shells {
		display: flex;
		gap: 6px;
	}

	.shell-cartridge {
		width: 14px;
		height: 32px;
		display: flex;
		flex-direction: column;
		border: 1px solid #000000;
		animation: shellSlide 620ms ease-in-out forwards;
	}

	.shell-cartridge .shell-brass {
		height: 9px;
		background: linear-gradient(90deg, #b45309, #fde047, #b45309);
	}

	.shell-cartridge.live .shell-body {
		flex: 1;
		background: linear-gradient(90deg, #991b1b, #ef4444, #991b1b);
	}

	.shell-cartridge.blank .shell-body {
		flex: 1;
		background: linear-gradient(90deg, #475569, #cbd5e1, #475569);
	}

	@keyframes shellSlide {
		0% { transform: translateY(-10px) scale(0.9); opacity: 0; }
		40% { transform: translateY(0) scale(1.08); opacity: 1; }
		100% { transform: translateY(16px) scale(0.85); opacity: 0.35; }
	}

	/* PEEK REVEAL CARD */
	.peek-reveal-card {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		z-index: 14;
		padding: 6px 12px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		font-size: 10px;
		color: #ffffff;
		border: 2px solid #ffffff;
		box-shadow: 0 6px 18px rgba(0, 0, 0, 0.85);
	}

	.peek-reveal-card.live {
		background: #991b1b;
		border-color: #fecaca;
	}

	.peek-reveal-card.blank {
		background: #334155;
		border-color: #e2e8f0;
	}

	.peek-reveal-card strong {
		font-size: 12px;
	}

	/* CENTER CALLOUT & EJECTED CASING */
	.center-callout {
		position: absolute;
		left: 50%;
		top: 40%;
		transform: translate(-50%, -50%);
		z-index: 15;
		padding: 4px 12px;
		font-size: 13px;
		font-weight: 900;
		border: 2px solid #ffffff;
		box-shadow: 0 4px 14px rgba(0, 0, 0, 0.8);
		pointer-events: none;
		animation: popScale 220ms ease-out;
	}

	.center-callout.kind-blast { background: #dc2626; color: #fef08a; }
	.center-callout.kind-blank { background: #334155; color: #f8fafc; }
	.center-callout.kind-extra { background: #15803d; color: #fef08a; }
	.center-callout.kind-item { background: #7e22ce; color: #fef08a; }

	@keyframes popScale {
		from { transform: translate(-50%, -50%) scale(0.6); }
		to { transform: translate(-50%, -50%) scale(1); }
	}

	.ejected-casing {
		position: absolute;
		left: 52%;
		bottom: 58px;
		width: 10px;
		height: 22px;
		border: 1px solid #020617;
		z-index: 9;
		pointer-events: none;
		animation: ejectArc 620ms ease-out forwards;
	}

	.ejected-casing.live {
		background: linear-gradient(180deg, #f59e0b 35%, #dc2626 35%);
	}

	.ejected-casing.blank {
		background: linear-gradient(180deg, #f59e0b 35%, #94a3b8 35%);
	}

	@keyframes ejectArc {
		0% { transform: translate(0, 0) rotate(0deg); opacity: 1; }
		45% { transform: translate(62px, -46px) rotate(190deg); opacity: 1; }
		100% { transform: translate(118px, 24px) rotate(420deg); opacity: 0; }
	}

	/* FIRST-PERSON SHOTGUN POV RIG (FOREGROUND) */
	.fp-shotgun-rig {
		position: absolute;
		left: 50%;
		bottom: -14px;
		width: 122px;
		height: 112px;
		transform-origin: 50% 88%;
		transform: translateX(-50%) rotate(22deg) translateY(10px);
		transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
		z-index: 6;
		pointer-events: none;
	}

	.fp-shotgun-rig.pose-opponent {
		transform: translateX(-50%) rotate(0deg) translateY(-10px) scale(1.06);
	}

	.fp-shotgun-rig.pose-self {
		transform: translateX(-50%) rotate(154deg) translateY(-4px) scale(0.94);
	}

	.fp-shotgun-rig.pose-away {
		transform: translateX(-50%) translateY(42px) scale(0.75);
		opacity: 0.25;
	}

	.fp-shotgun-rig.recoil {
		transform: translateX(-50%) translateY(16px) scale(1.14);
	}

	.fp-shotgun-svg {
		width: 100%;
		height: 100%;
		filter: drop-shadow(0 8px 14px rgba(0, 0, 0, 0.9));
	}

	.muzzle-flash-svg {
		position: absolute;
		top: -36px;
		left: 50%;
		transform: translateX(-50%);
		width: 78px;
		height: 68px;
		z-index: 10;
	}

	.dry-spark {
		position: absolute;
		top: -12px;
		left: 50%;
		transform: translateX(-50%);
		background: #1e293b;
		color: #e2e8f0;
		font-size: 9px;
		font-weight: 900;
		padding: 1px 5px;
		border: 1px solid #cbd5e1;
	}

	/* FLANKING CONTROLS */
	.table-controls-left,
	.table-controls-right {
		position: absolute;
		bottom: 8px;
		width: 186px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		z-index: 10;
	}

	.table-controls-left { left: 10px; }
	.table-controls-right { right: 10px; }

	.pov-action-btn {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 5px 8px;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		cursor: pointer;
	}

	.pov-action-btn .act-main {
		font-size: 11px;
		font-weight: 900;
	}

	.pov-action-btn small {
		font-size: 9px;
		opacity: 0.9;
	}

	.pov-action-btn.shoot-opp {
		background: #991b1b;
		color: #fef08a;
	}

	.pov-action-btn.shoot-opp:hover:not(:disabled) {
		background: #b91c1c;
	}

	.pov-action-btn.shoot-self {
		background: #b45309;
		color: #ffffff;
	}

	.pov-action-btn.shoot-self:hover:not(:disabled) {
		background: #d97706;
	}

	.pov-action-btn:disabled {
		opacity: 0.48;
		cursor: not-allowed;
	}

	.prop-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 3px 6px;
		background: #d4d0c8;
		color: #0f172a;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 900;
		cursor: pointer;
	}

	.prop-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.prop-cnt {
		background: #1e293b;
		color: #fde047;
		font-size: 9px;
		padding: 0 4px;
	}

	/* IDLE / MATCHMAKING OVERLAY */
	.idle-overlay {
		position: absolute;
		inset: 0;
		z-index: 20;
		background: rgba(12, 8, 22, 0.9);
		padding: 8px 12px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.mode-switch-bar {
		display: flex;
		justify-content: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.mode-pill {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 900;
		padding: 3px 10px;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.mode-pill.active {
		background: #000080;
		color: #ffff00;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.open-dot {
		background: #dc2626;
		color: #ffffff;
		font-size: 9px;
		padding: 0 4px;
	}

	.rule-strip {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		background: #090612;
		border: 1px solid #334155;
		color: #e2e8f0;
		font-size: 10px;
		padding: 3px 8px;
		flex-shrink: 0;
	}

	.result-banner {
		text-align: center;
		font-size: 11px;
		font-weight: 900;
		padding: 3px 8px;
		flex-shrink: 0;
	}

	.result-banner.won { background: #14532d; color: #fef08a; border: 1px solid #4ade80; }
	.result-banner.lost { background: #7f1d1d; color: #fecaca; border: 1px solid #f87171; }

	.solo-matchup-box {
		flex: 1;
		min-height: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 4px 18px;
	}

	.vs-fighter {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		color: #f8fafc;
		font-size: 10.5px;
		font-weight: bold;
	}

	.vs-avatar {
		width: 82px;
		height: 82px;
		object-fit: contain;
		image-rendering: pixelated;
		filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.8));
	}

	.vs-center {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
	}

	.vs-badge {
		font-size: 18px;
		font-weight: 900;
		color: #fbbf24;
		text-shadow: 0 2px 6px rgba(0, 0, 0, 0.8);
	}

	.start-duel-btn {
		background: #008000;
		color: #ffffff;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 12px;
		font-weight: 900;
		padding: 7px 14px;
		cursor: pointer;
	}

	.start-duel-btn:hover:not(:disabled) {
		background: #009900;
	}

	.start-duel-btn:disabled {
		opacity: 0.48;
		cursor: not-allowed;
	}

	/* LIVE PVP LOBBY */
	.pvp-lobby-box {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.hosting-banner {
		margin: auto;
		background: #1e1b4b;
		color: #fde047;
		border: 2px solid #818cf8;
		padding: 12px 16px;
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 11px;
	}

	.win98-mini-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: bold;
		padding: 3px 9px;
		cursor: pointer;
	}

	.pvp-cols {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}

	.pvp-col {
		background: #090612;
		border: 1px solid #334155;
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding: 5px;
		gap: 4px;
	}

	.pvp-col-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 10.5px;
		font-weight: 900;
		color: #f8fafc;
		flex-shrink: 0;
	}

	.host-btn,
	.accept-btn,
	.chal-btn {
		background: #991b1b;
		color: #fef08a;
		border-top: 1px solid #ffffff;
		border-left: 1px solid #ffffff;
		border-right: 1px solid #404040;
		border-bottom: 1px solid #404040;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: 900;
		padding: 2px 6px;
		cursor: pointer;
	}

	.chal-btn {
		background: #000080;
		color: #ffffff;
	}

	.accept-btn {
		background: #008000;
		color: #ffffff;
	}

	.host-btn:disabled,
	.accept-btn:disabled,
	.chal-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.pvp-scroll-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.pvp-empty {
		margin: auto;
		text-align: center;
		font-size: 10px;
		color: #94a3b8;
		padding: 8px;
	}

	.pvp-row {
		display: flex;
		align-items: center;
		gap: 5px;
		background: #131126;
		border: 1px solid #2e2a4a;
		padding: 3px 5px;
		font-size: 10px;
		color: #f1f5f9;
	}

	.row-avatar {
		width: 18px;
		height: 18px;
		image-rendering: pixelated;
		flex-shrink: 0;
	}

	.row-user {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: bold;
	}

	.row-stake {
		color: #fde047;
		font-weight: 900;
		font-size: 9.5px;
	}

	/* 3. STATUS TICKER */
	.status-ticker {
		background: #0f0714;
		color: #fde68a;
		border: 1px solid #475569;
		padding: 3px 8px;
		font-size: 10.5px;
		font-weight: bold;
		text-align: center;
		flex-shrink: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
