<script lang="ts">
	import { getContext, onDestroy, onMount } from 'svelte';
	import { supabase } from '$lib/supabaseClient';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		applyDuelAction,
		applyForfeitOrTimeout,
		chooseSoloBotAction,
		createInitialMatchState,
		toPublicView,
		type DuelActionKind,
		type DuelLastEvent,
		type DuelRole,
		type PublicShotgunView,
		type ShotgunItem,
		type ShotgunMatchState
	} from '$lib/game/activities/shotgunDuel';
	import type { DojoPvPEvent, DojoPvPLobby } from '$lib/game/network/worldNetwork';
	import { decodeAvatarTraitsUrl, renderTransparentAvatar } from '$lib/utils/avatar';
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
		forceForfeitTrigger?: number;
		onDeductWager: (wager: number) => boolean;
		onSettleSoloWin: (payout: number, wager: number, headline: string) => void;
		onSettlePvPWin: (payout: number, wager: number, opponentUsername: string, serverChips?: number) => void;
		onSyncChipsFromServer: (nextChips: number) => void;
		onSettleLoss: (skipLocalChipUpdate?: boolean) => void;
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
		forceForfeitTrigger = 0,
		onDeductWager,
		onSettleSoloWin,
		onSettlePvPWin,
		onSyncChipsFromServer,
		onSettleLoss,
		onBroadcastPvP,
		onLockChange
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	const SHOGUN_AVATAR = '/images/dojo_shogun_bot.png';
	const FALLBACK_AVATAR = '/unicorn.png';

	/**
	 * Hydrates compact `/unicorn.png?t=...` PvP trait URLs while preserving static assets
	 * like `/images/dojo_shogun_bot.png` untouched.
	 */
	function hydrateDojoPortrait(node: HTMLImageElement, initialUrl?: string | null) {
		let currentUrl = initialUrl;

		function update(url?: string | null) {
			currentUrl = url;
			if (!url) {
				node.src = FALLBACK_AVATAR;
				return;
			}
			const decoded = decodeAvatarTraitsUrl(url);
			if (!decoded) {
				node.src = url;
				return;
			}
			renderTransparentAvatar(decoded, 128, false).then(({ dataUrl }) => {
				if (currentUrl === url && dataUrl) {
					node.src = dataUrl;
				}
			});
		}

		update(initialUrl);
		return { update };
	}

	function handleAvatarError(e: Event) {
		const img = e.currentTarget as HTMLImageElement | null;
		if (img && !img.src.endsWith(FALLBACK_AVATAR)) {
			img.src = FALLBACK_AVATAR;
		}
	}

	const ITEM_META: Record<ShotgunItem, { icon: string; label: string; tip: string }> = {
		peek: { icon: '🔍', label: 'Peek', tip: 'Secretly inspect the next shell in the chamber' },
		sake: { icon: '🍶', label: 'Sake', tip: 'Restore +1 ❤️ (max 4 HP)' },
		saw: { icon: '🪚', label: 'Saw', tip: 'Saw off barrel: next LIVE shell deals 2 DMG' },
		cuffs: { icon: '⛓️', label: 'Cuffs', tip: 'Skip rival’s next turn' }
	};

	type ArenaMode = 'solo' | 'pvp';
	type ArenaPhase = 'idle' | 'hosting' | 'loading' | 'playing' | 'ko_hold' | 'ended';

	let arenaMode = $state<ArenaMode>('solo');
	let phase = $state<ArenaPhase>('idle');
	let statusBanner = $state('Select Solo vs Shogun or challenge an online player in escrowed PvP.');
	let privateIntel = $state<{ isLive: boolean; seq: number } | null>(null);
	let showEndOverlay = $state(false);
	let apiBusy = $state(false);

	// Authoritative public view (shared by Solo & PvP)
	let view = $state<PublicShotgunView | null>(null);

	// Solo-only full engine state (kept private inside this component)
	let soloState: ShotgunMatchState | null = null;
	let soloBotKnownNext: boolean | null = null;
	let soloBaseWager = $state(100);
	let unbankedSoloWin = $state(0);
	let doubleStreak = $state(0);
	let soloWinClaimed = false;

	// PvP server state
	let myRole = $state<DuelRole>('host');
	let activeMatchId = $state<string | null>(null);
	let hostingLobby = $state<DojoPvPLobby | null>(null);
	let serverLobbies = $state<DojoPvPLobby[]>([]);
	let lastAppliedVersion = -1;
	let lastServerSyncAt = 0;
	let lastPvpChips: number | undefined;
	let pvpSettledMatchId: string | null = null;
	let turnSecondsLeft = $state(22);
	let timeoutClaimedForVersion = -1;
	let myChallengeTargetId = $state<string | null>(null);

	// 3-Beat Firing Choreography & Visual FX
	let aimTarget = $state<'opponent' | 'self' | 'none'>('none');
	let remoteAim = $state<'opponent' | 'self' | 'none'>('none');
	let isSqueezing = $state(false);
	let squeezeKind = $state<'opponent' | 'self' | null>(null);
	let isReloadAnimating = $state(false);
	let trayShells = $state<Array<{ id: number; isLive: boolean; dropped: boolean }>>([]);
	let gunKick = $state(false);
	let muzzleKind = $state<'live' | 'blank' | null>(null);
	let ejectShell = $state<{ id: number; isLive: boolean } | null>(null);
	let viewportShake = $state(false);
	let selfHitFlash = $state(false);
	let selfBlankGlow = $state(false);
	let oppReaction = $state<'idle' | 'nervous' | 'smirk' | 'hit' | 'ko'>('idle');
	let oppDmgPop = $state<string | null>(null);
	let playerDmgPop = $state<string | null>(null);
	let extraTurnBadge = $state<string | null>(null);
	let botThinking = $state(false);

	// Tracked timers for zero leaks
	const trackedTimeouts = new Set<number>();
	let pollInterval: number | null = null;
	let countdownInterval: number | null = null;
	let lastHandledSpace = 0;
	let lastHandledPvpSeq = 0;
	let lastHandledForfeitTrigger = 0;
	let destroyed = false;

	function scheduleTimeout(fn: () => void, ms: number): number {
		const id = window.setTimeout(() => {
			trackedTimeouts.delete(id);
			if (!destroyed) fn();
		}, ms);
		trackedTimeouts.add(id);
		return id;
	}

	function clearAllTimeouts() {
		for (const id of trackedTimeouts) {
			window.clearTimeout(id);
		}
		trackedTimeouts.clear();
	}

	function clearIntervals() {
		if (pollInterval !== null) {
			window.clearInterval(pollInterval);
			pollInterval = null;
		}
		if (countdownInterval !== null) {
			window.clearInterval(countdownInterval);
			countdownInterval = null;
		}
	}

	// Derived convenience getters
	const cleanMyUsername = $derived(myUsername.replace(/^@/, '').toLowerCase() || 'you');
	const isMyTurn = $derived(
		phase === 'playing' &&
			view !== null &&
			view.status === 'active' &&
			view.turn === myRole &&
			!isSqueezing &&
			!isReloadAnimating &&
			!botThinking &&
			!apiBusy
	);
	const oppRole = $derived<DuelRole>(myRole === 'host' ? 'guest' : 'host');
	const myHp = $derived(view ? (myRole === 'host' ? view.hostHp : view.guestHp) : 4);
	const oppHp = $derived(view ? (myRole === 'host' ? view.guestHp : view.hostHp) : 4);
	const maxHp = $derived(view?.maxHp ?? 4);
	const myItems = $derived<ShotgunItem[]>(
		view ? (myRole === 'host' ? view.hostItems : view.guestItems) : []
	);
	const oppItems = $derived<ShotgunItem[]>(
		view ? (myRole === 'host' ? view.guestItems : view.hostItems) : []
	);
	const oppName = $derived(
		view
			? myRole === 'host'
				? view.guest.username
				: view.host.username
			: arenaMode === 'solo'
				? 'shogun_bot'
				: 'challenger'
	);
	const oppAvatar = $derived(
		view
			? myRole === 'host'
				? view.guest.avatarUrl || FALLBACK_AVATAR
				: view.host.avatarUrl || FALLBACK_AVATAR
			: arenaMode === 'solo'
				? SHOGUN_AVATAR
				: FALLBACK_AVATAR
	);
	const isSawActive = $derived(Boolean(view?.sawActive));
	const isOppCuffed = $derived(view?.cuffedRole === oppRole);
	const isMeCuffed = $derived(view?.cuffedRole === myRole);
	const isSuddenDeath = $derived(Boolean(view?.suddenDeath && phase !== 'idle'));
	const didWin = $derived(Boolean(view?.status === 'finished' && view.winnerRole === myRole));
	const oddsTier = $derived<'safe' | 'even' | 'danger' | 'lethal'>(
		!view || view.liveOddsPct === 0
			? 'safe'
			: view.liveOddsPct === 100
				? 'lethal'
				: view.liveOddsPct >= 66
					? 'danger'
					: 'even'
	);

	// Merge authoritative DB lobbies with instant Realtime lobby events (unified 90s TTL!)
	const mergedLobbies = $derived.by(() => {
		const byId = new Map<string, DojoPvPLobby>();
		const now = Date.now();
		for (const l of serverLobbies) {
			if (now - l.ts < 90_000) byId.set(l.matchId, l);
		}
		for (const l of openPvpTables) {
			if (now - l.ts < 90_000 && !byId.has(l.matchId)) byId.set(l.matchId, l);
		}
		return Array.from(byId.values())
			.filter((l) => l.hostId !== myId && (!l.targetUserId || l.targetUserId === myId))
			.sort((a, b) => b.ts - a.ts);
	});

	const otherOnlinePlayers = $derived(onlinePlayers.filter((p) => p.id !== myId));

	$effect(() => {
		const locked =
			phase === 'playing' || phase === 'loading' || phase === 'ko_hold' || phase === 'hosting';
		onLockChange?.(locked);
	});

	$effect(() => {
		if (phase === 'idle' || phase === 'ended') {
			return;
		}
		if (isSuddenDeath) {
			fx?.setMood('tension');
		}
	});

	// --- API HELPER (PvP Server Arbiter) ---
	async function getAuthToken(): Promise<string | null> {
		try {
			const { data } = await supabase.auth.getSession();
			return data.session?.access_token || null;
		} catch {
			return null;
		}
	}

	async function callDojoApi(
		method: 'GET' | 'POST',
		body?: Record<string, unknown>,
		query = '',
		keepalive = false
	): Promise<{ ok: boolean; status: number; data: any }> {
		const token = await getAuthToken();
		if (!token) {
			return { ok: false, status: 401, data: { error: 'Please sign in with 𝕏 first.' } };
		}
		try {
			const res = await fetch(`/api/world/dojo${query}`, {
				method,
				keepalive,
				headers: {
					Authorization: `Bearer ${token}`,
					...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
				},
				body: method === 'POST' ? JSON.stringify(body || {}) : undefined
			});
			const data = await res.json().catch(() => ({}));
			if (typeof data?.myChips === 'number') {
				lastPvpChips = data.myChips;
				onSyncChipsFromServer(data.myChips);
			}
			return { ok: res.ok && data?.ok !== false, status: res.status, data };
		} catch (err: any) {
			return { ok: false, status: 0, data: { error: err?.message || 'Network error.' } };
		}
	}

	async function refreshServerLobbies() {
		const res = await callDojoApi('GET');
		if (res.ok && Array.isArray(res.data?.lobbies)) {
			serverLobbies = res.data.lobbies;
		}
	}

	// --- VISUAL HELPERS ---
	function triggerReloadTray(liveCount: number, blankCount: number) {
		isReloadAnimating = true;
		const shells: Array<{ id: number; isLive: boolean; dropped: boolean }> = [];
		const baseId = Date.now();
		let idx = 0;
		for (let i = 0; i < liveCount; i++) shells.push({ id: baseId + idx++, isLive: true, dropped: false });
		for (let i = 0; i < blankCount; i++) shells.push({ id: baseId + idx++, isLive: false, dropped: false });
		trayShells = shells;

		shells.forEach((s, i) => {
			scheduleTimeout(() => {
				trayShells = trayShells.map((item) => (item.id === s.id ? { ...item, dropped: true } : item));
				casinoAudio.playShellDrop(s.isLive);
			}, 90 + i * 105);
		});

		const totalMs = 90 + shells.length * 105 + 320;
		scheduleTimeout(() => {
			casinoAudio.playShotgunPump();
		}, totalMs - 180);
		scheduleTimeout(() => {
			trayShells = [];
			isReloadAnimating = false;
		}, totalMs + 140);
	}

	function triggerShotImpactVisuals(ev: DuelLastEvent) {
		const targetIsOpp = ev.targetRole === oppRole;
		const dmg = ev.damage || 1;

		if (ev.isLive) {
			gunKick = true;
			muzzleKind = 'live';
			viewportShake = true;
			ejectShell = { id: Date.now(), isLive: true };
			casinoAudio.playRevolverBlast();
			if (ev.sawedOff) {
				scheduleTimeout(() => casinoAudio.playRevolverBlast(), 55);
			}
			fx?.triggerShake(ev.sawedOff ? 18 : 12);

			const label = ev.sawedOff ? `-${dmg} ❤️ SAWED-OFF!` : `-${dmg} ❤️`;
			if (targetIsOpp) {
				oppReaction = 'hit';
				oppDmgPop = label;
			} else {
				selfHitFlash = true;
				playerDmgPop = label;
			}
		} else {
			muzzleKind = 'blank';
			ejectShell = { id: Date.now(), isLive: false };
			casinoAudio.playRevolverDryFire();
			if (ev.targetRole === myRole) {
				selfBlankGlow = true;
			}
			if (ev.keepTurn) {
				extraTurnBadge = ev.skippedCuffedRole
					? '⛓️ CUFFED — EXTRA TURN!'
					: '⚡ EXTRA TURN!';
			}
		}

		if (ev.isLive && ev.skippedCuffedRole) {
			extraTurnBadge = '⛓️ CUFFED — EXTRA TURN!';
		}

		scheduleTimeout(() => {
			gunKick = false;
			muzzleKind = null;
			viewportShake = false;
			selfHitFlash = false;
			selfBlankGlow = false;
			oppDmgPop = null;
			playerDmgPop = null;
			extraTurnBadge = null;
			if (view?.status !== 'finished' && oppReaction === 'hit') {
				oppReaction = 'idle';
			}
		}, 560);

		scheduleTimeout(() => {
			ejectShell = null;
		}, 820);
	}

	function enterKoHold(finalView: PublicShotgunView, didIWin: boolean) {
		phase = 'ko_hold';
		showEndOverlay = false;
		view = finalView;
		oppReaction = didIWin ? 'ko' : 'smirk';
		fx?.setMood(didIWin ? 'win' : 'loss');

		if (didIWin) {
			fx?.triggerWinFx('big', finalView.pot, 'K.O. VICTORY!');
		} else {
			fx?.triggerLossFx(finalView.endReason === 'timeout' ? 'TIME EXPIRED!' : 'K.O. DEFEAT!');
		}

		scheduleTimeout(() => {
			phase = 'ended';
			showEndOverlay = true;
		}, 950);
	}

	// --- SOLO MODE (shotgunDuel.ts) ---
	function bankSoloWinningsIfPending() {
		if (arenaMode === 'solo' && unbankedSoloWin > 0 && !soloWinClaimed) {
			soloWinClaimed = true;
			const payout = unbankedSoloWin;
			const baseStake = soloBaseWager;
			unbankedSoloWin = 0;
			onSettleSoloWin(
				payout,
				baseStake,
				doubleStreak > 0
					? `Buckshot Duel (${doubleStreak}× Double-or-Nothing!)`
					: 'Buckshot Duel vs Shogun'
			);
			statusBanner = `💰 Banked +${payout.toLocaleString()} $UWU!`;
		}
	}

	function startSoloDuel(escalatedPot?: number) {
		clearAllTimeouts();
		clearIntervals();
		arenaMode = 'solo';
		privateIntel = null;
		showEndOverlay = false;
		oppReaction = 'idle';
		aimTarget = 'none';
		remoteAim = 'none';
		isSqueezing = false;
		squeezeKind = null;
		soloBotKnownNext = null;
		soloWinClaimed = false;

		if (escalatedPot === undefined) {
			if (unbankedSoloWin > 0) bankSoloWinningsIfPending();
			if (!onDeductWager(wager)) return;
			soloBaseWager = wager;
			doubleStreak = 0;
		} else {
			doubleStreak += 1;
			unbankedSoloWin = 0;
		}

		const pot = escalatedPot ?? wager * 2;
		const match = createInitialMatchState({
			matchId: `solo_${Date.now()}`,
			host: { id: myId || 'me', username: cleanMyUsername, avatarUrl: myAvatarUrl },
			guest: { id: 'shogun_bot', username: 'shogun_bot', avatarUrl: SHOGUN_AVATAR },
			wager: soloBaseWager,
			pot,
			firstTurn: 'host'
		});
		soloState = match;
		myRole = 'host';
		view = toPublicView(match);
		phase = 'loading';
		fx?.setMood('active');
		statusBanner = match.lastEvent?.summary || 'Loading shells...';

		triggerReloadTray(view.liveLeft, view.blankLeft);
		const readyDelay = 90 + view.totalShells * 105 + 480;
		scheduleTimeout(() => {
			if (soloState?.status === 'active') {
				phase = 'playing';
			}
		}, readyDelay);
	}

	function handleBankSoloWin() {
		bankSoloWinningsIfPending();
		casinoAudio.playChipClack(2);
	}

	function handleDoubleOrNothing() {
		if (unbankedSoloWin <= 0) return;
		casinoAudio.playShotgunPump();
		startSoloDuel(unbankedSoloWin * 2);
	}

	function runSoloPlayerAction(action: DuelActionKind, targetRole?: DuelRole) {
		if (!soloState || soloState.status !== 'active' || soloState.turn !== 'host') return;
		if (isSqueezing || isReloadAnimating || botThinking) return;

		if (action === 'fire' && targetRole) {
			const targetIsOpp = targetRole === 'guest';
			const isLethal =
				(targetIsOpp && soloState.guestHp <= (soloState.sawActive ? 2 : 1)) ||
				(!targetIsOpp && soloState.hostHp <= (soloState.sawActive ? 2 : 1)) ||
				soloState.sawActive;
			aimTarget = targetIsOpp ? 'opponent' : 'self';
			isSqueezing = true;
			squeezeKind = aimTarget;
			casinoAudio.playHammerCock();
			casinoAudio.playHeartbeatThump(isLethal ? 1.35 : 0.95);
			statusBanner = isLethal ? '💓 SQUEEZING TRIGGER... LETHAL!' : '⏳ SQUEEZING TRIGGER...';

			const squeezeMs = isLethal ? 740 : 560;
			scheduleTimeout(() => {
				if (!soloState) return;
				const res = applyDuelAction(soloState, 'host', 'fire', targetRole);
				isSqueezing = false;
				squeezeKind = null;
				aimTarget = 'none';
				if (!res.ok) {
					statusBanner = res.error;
					return;
				}
				const prevEvent = res.event;
				soloState = res.nextState;
				soloBotKnownNext = null;
				privateIntel = null;

				// Self-blank bonus pot escalation in Solo!
				if (!prevEvent.isLive && prevEvent.targetRole === 'host') {
					const bonus = Math.round(soloBaseWager * 0.5);
					soloState = { ...soloState, pot: soloState.pot + bonus };
				}

				const nextView = toPublicView(soloState);
				view = nextView;
				statusBanner = prevEvent.summary;
				triggerShotImpactVisuals(prevEvent);

				if (soloState.status === 'finished') {
					const iWon = soloState.winnerRole === 'host';
					if (iWon) {
						unbankedSoloWin = soloState.pot;
						soloWinClaimed = false;
					} else {
						unbankedSoloWin = 0;
						onSettleLoss(false);
					}
					enterKoHold(nextView, iWon);
					return;
				}

				if (res.reloaded && prevEvent.reloadedLive != null && prevEvent.reloadedBlank != null) {
					scheduleTimeout(() => {
						triggerReloadTray(prevEvent.reloadedLive!, prevEvent.reloadedBlank!);
						if (soloState?.turn === 'guest') {
							scheduleTimeout(() => runSoloBotTurn(), 1100);
						}
					}, 620);
				} else if (soloState.turn === 'guest') {
					scheduleTimeout(() => runSoloBotTurn(), 860);
				}
			}, squeezeMs);
			return;
		}

		// Item action
		const res = applyDuelAction(soloState, 'host', action);
		if (!res.ok) {
			statusBanner = res.error;
			return;
		}
		soloState = res.nextState;
		view = toPublicView(soloState);
		statusBanner = res.event.summary;

		if (action === 'peek' && typeof res.privatePeek === 'boolean') {
			privateIntel = { isLive: res.privatePeek, seq: res.event.seq };
			casinoAudio.playAimLock();
		} else if (action === 'sake') {
			casinoAudio.playChipClack(2);
			fx?.triggerSakuraPetals(10);
		} else if (action === 'saw') {
			casinoAudio.playSawBarrel();
			fx?.triggerShake(5);
		} else if (action === 'cuffs') {
			casinoAudio.playCuffsLock();
		}
	}

	function runSoloBotTurn() {
		if (!soloState || soloState.status !== 'active' || soloState.turn !== 'guest') return;
		if (phase !== 'playing') return;

		botThinking = true;
		const move = chooseSoloBotAction(soloState, soloBotKnownNext);

		if (move.action !== 'fire') {
			statusBanner = `🤖 Shogun Bot is reaching for ${ITEM_META[move.action].label}...`;
			scheduleTimeout(() => {
				if (!soloState || soloState.status !== 'active') {
					botThinking = false;
					return;
				}
				const res = applyDuelAction(soloState, 'guest', move.action);
				botThinking = false;
				if (!res.ok) {
					scheduleTimeout(() => runSoloBotTurn(), 400);
					return;
				}
				soloState = res.nextState;
				view = toPublicView(soloState);
				statusBanner = res.event.summary;

				if (move.action === 'peek' && typeof res.privatePeek === 'boolean') {
					soloBotKnownNext = res.privatePeek;
					casinoAudio.playAimLock();
				} else if (move.action === 'sake') {
					casinoAudio.playChipClack(2);
				} else if (move.action === 'saw') {
					casinoAudio.playSawBarrel();
					fx?.triggerShake(5);
				} else if (move.action === 'cuffs') {
					casinoAudio.playCuffsLock();
				}

				scheduleTimeout(() => runSoloBotTurn(), 720);
			}, 700);
			return;
		}

		const targetRole = move.targetRole || 'host';
		remoteAim = targetRole === 'host' ? 'opponent' : 'self';
		const isLethal =
			(targetRole === 'host' && soloState.hostHp <= (soloState.sawActive ? 2 : 1)) ||
			soloState.sawActive;
		statusBanner =
			targetRole === 'host'
				? '🤖 Shogun Bot aims at YOUR FACE...'
				: '🤖 Shogun Bot turns the barrel on itself...';
		casinoAudio.playHammerCock();
		casinoAudio.playHeartbeatThump(isLethal ? 1.3 : 0.9);

		scheduleTimeout(() => {
			if (!soloState || soloState.status !== 'active') {
				botThinking = false;
				remoteAim = 'none';
				return;
			}
			const res = applyDuelAction(soloState, 'guest', 'fire', targetRole);
			botThinking = false;
			remoteAim = 'none';
			if (!res.ok) return;

			soloState = res.nextState;
			soloBotKnownNext = null;
			const nextView = toPublicView(soloState);
			view = nextView;
			statusBanner = res.event.summary;
			triggerShotImpactVisuals(res.event);

			if (soloState.status === 'finished') {
				const iWon = soloState.winnerRole === 'host';
				if (iWon) {
					unbankedSoloWin = soloState.pot;
					soloWinClaimed = false;
				} else {
					unbankedSoloWin = 0;
					onSettleLoss(false);
				}
				enterKoHold(nextView, iWon);
				return;
			}

			if (res.reloaded && res.event.reloadedLive != null && res.event.reloadedBlank != null) {
				scheduleTimeout(() => {
					triggerReloadTray(res.event.reloadedLive!, res.event.reloadedBlank!);
					if (soloState?.turn === 'guest') {
						scheduleTimeout(() => runSoloBotTurn(), 1100);
					}
				}, 620);
			} else if (soloState.turn === 'guest') {
				scheduleTimeout(() => runSoloBotTurn(), 920);
			}
		}, isLethal ? 880 : 720);
	}

	// --- PVP MODE (/api/world/dojo Server Arbiter) ---
	function applyServerView(nextView: PublicShotgunView, event?: DuelLastEvent | null, fromLocalAction = false) {
		if (!nextView || nextView.version < lastAppliedVersion) return;
		if (nextView.version === lastAppliedVersion && phase !== 'hosting' && phase !== 'idle') return;

		const isInitialStart =
			phase === 'hosting' || phase === 'idle' || lastAppliedVersion === -1;
		lastAppliedVersion = nextView.version;
		lastServerSyncAt = Date.now();
		activeMatchId = nextView.matchId;
		myRole = nextView.host.id === myId ? 'host' : 'guest';
		hostingLobby = null;

		const ev = event || nextView.lastEvent;
		view = nextView;
		if (ev?.summary) statusBanner = ev.summary;

		if (ev?.kind === 'shot' && !isInitialStart) {
			privateIntel = null;
			triggerShotImpactVisuals(ev);
		} else if (ev?.kind === 'saw' && !isInitialStart) {
			casinoAudio.playSawBarrel();
			fx?.triggerShake(5);
		} else if (ev?.kind === 'cuffs' && !isInitialStart) {
			casinoAudio.playCuffsLock();
		} else if (ev?.kind === 'sake' && !isInitialStart) {
			casinoAudio.playChipClack(2);
		} else if (ev?.kind === 'peek' && !fromLocalAction && !isInitialStart) {
			casinoAudio.playAimLock();
		}

		if (nextView.status === 'finished') {
			if (pvpSettledMatchId !== nextView.matchId) {
				pvpSettledMatchId = nextView.matchId;
				const iWon = nextView.winnerRole === myRole;
				if (iWon) {
					if (fromLocalAction) {
						onSettlePvPWin(nextView.pot, nextView.wager, oppName, lastPvpChips);
					} else {
						// Opponent made the losing/self-blast move: fetch authoritative post-payout
						// myChips from server so we never overwrite the winner's HUD with stale pre-payout chips!
						const finishedMatchId = nextView.matchId;
						const finishedPot = nextView.pot;
						const finishedWager = nextView.wager;
						const finishedOpp = oppName;
						void (async () => {
							const res = await callDojoApi(
								'GET',
								undefined,
								`?matchId=${encodeURIComponent(finishedMatchId)}`
							);
							const authoritativeChips =
								res.ok && typeof res.data?.myChips === 'number'
									? res.data.myChips
									: undefined;
							onSettlePvPWin(finishedPot, finishedWager, finishedOpp, authoritativeChips);
						})();
					}
				} else {
					onSettleLoss(true);
				}
			}
			enterKoHold(nextView, nextView.winnerRole === myRole);
			return;
		}

		if (isInitialStart) {
			phase = 'loading';
			fx?.setMood('active');
			triggerReloadTray(nextView.liveLeft, nextView.blankLeft);
			const readyDelay = 90 + nextView.totalShells * 105 + 480;
			scheduleTimeout(() => {
				if (view?.status === 'active') phase = 'playing';
			}, readyDelay);
			startPvpIntervals();
		} else if (ev?.kind === 'shot' && ev.reloadedLive != null && ev.reloadedBlank != null) {
			scheduleTimeout(() => {
				triggerReloadTray(ev.reloadedLive!, ev.reloadedBlank!);
			}, 620);
		} else if (phase !== 'ko_hold' && phase !== 'ended') {
			phase = 'playing';
		}
	}

	let pendingWakeupRefresh = false;
	let lastWakeupFetchMs = 0;
	let wakeupDebounceTimer: ReturnType<typeof setTimeout> | null = null;

	async function fetchAuthoritativeMatchUpdate(force = false) {
		const targetMatchId = activeMatchId || hostingLobby?.matchId;
		if (!targetMatchId || arenaMode !== 'pvp') return;
		if (apiBusy) {
			pendingWakeupRefresh = true;
			return;
		}
		const now = Date.now();
		const elapsed = now - lastWakeupFetchMs;
		if (!force && elapsed < 400) {
			if (wakeupDebounceTimer === null) {
				wakeupDebounceTimer = setTimeout(() => {
					wakeupDebounceTimer = null;
					void fetchAuthoritativeMatchUpdate(true);
				}, 400 - elapsed);
			}
			return;
		}
		lastWakeupFetchMs = now;
		const qs =
			phase === 'playing' && lastAppliedVersion >= 0
				? `?matchId=${encodeURIComponent(targetMatchId)}&sinceVersion=${lastAppliedVersion}`
				: `?matchId=${encodeURIComponent(targetMatchId)}`;
		const res = await callDojoApi('GET', undefined, qs);
		if (!res.ok) return;
		if (res.data?.unchanged) {
			lastServerSyncAt = Date.now();
			return;
		}
		if (res.data?.view) {
			applyServerView(res.data.view, res.data.view.lastEvent, false);
		} else if (phase === 'hosting' && res.data?.status === 'cancelled') {
			hostingLobby = null;
			activeMatchId = null;
			phase = 'idle';
			statusBanner = 'Open table expired & wager was refunded.';
		}
	}

	function flushPendingWakeupIfNeeded() {
		if (!pendingWakeupRefresh) return;
		pendingWakeupRefresh = false;
		void fetchAuthoritativeMatchUpdate(false);
	}

	function startPvpIntervals() {
		clearIntervals();
		countdownInterval = window.setInterval(() => {
			if (arenaMode !== 'pvp' || !view || view.status !== 'active' || !view.turnExpiresAt) return;
			const leftMs = Date.parse(view.turnExpiresAt) - Date.now();
			turnSecondsLeft = Math.max(0, Math.ceil(leftMs / 1000));
			if (
				leftMs <= -1500 &&
				view.turn !== myRole &&
				activeMatchId &&
				timeoutClaimedForVersion !== view.version
			) {
				timeoutClaimedForVersion = view.version;
				claimPvpTimeout();
			}
		}, 250);

		// Widened 6s safety fallback poll (Realtime pvp_server_sync wakes immediate rate-limited GET!)
		pollInterval = window.setInterval(async () => {
			if (arenaMode !== 'pvp' || apiBusy) return;
			if (phase === 'hosting' && activeMatchId) {
				await fetchAuthoritativeMatchUpdate(true);
			} else if (phase === 'playing' && activeMatchId && Date.now() - lastServerSyncAt >= 5500) {
				await fetchAuthoritativeMatchUpdate(true);
			}
		}, 6000);
	}

	async function claimPvpTimeout() {
		if (!activeMatchId) return;
		const res = await callDojoApi('POST', { action: 'timeout', matchId: activeMatchId });
		if (res.ok && res.data?.view) {
			applyServerView(res.data.view, res.data.event, false);
			onBroadcastPvP({
				kind: 'pvp_server_sync',
				matchId: activeMatchId,
				view: res.data.view,
				event: res.data.event,
				senderId: myId
			});
		}
	}

	async function hostPvpTable(targetUserId: string | null = null) {
		if (apiBusy) return;
		if (chips < wager) {
			statusBanner = `💸 Need ${wager.toLocaleString()} $UWU to host this table!`;
			return;
		}
		clearAllTimeouts();
		clearIntervals();
		arenaMode = 'pvp';
		apiBusy = true;
		pvpSettledMatchId = null;
		lastAppliedVersion = -1;
		privateIntel = null;
		myChallengeTargetId = targetUserId;

		const res = await callDojoApi('POST', {
			action: 'create',
			wager,
			targetUserId,
			avatarUrl: myAvatarUrl
		});
		apiBusy = false;

		if (!res.ok || !res.data?.lobby) {
			statusBanner = res.data?.error || 'Could not open PvP table.';
			return;
		}
		const lobby: DojoPvPLobby = res.data.lobby;
		hostingLobby = lobby;
		activeMatchId = lobby.matchId;
		phase = 'hosting';
		statusBanner = targetUserId
			? '⏳ Escrow locked — waiting for your challenged rival...'
			: `⏳ Escrow locked (${wager} $UWU) — waiting for any challenger...`;
		onBroadcastPvP({ ...lobby, kind: 'pvp_lobby_open' });
		startPvpIntervals();
	}

	async function cancelHostingTable(keepalive = false) {
		if (!hostingLobby && !activeMatchId) return;
		const matchId = hostingLobby?.matchId || activeMatchId!;
		hostingLobby = null;
		activeMatchId = null;
		clearIntervals();
		if (!keepalive) phase = 'idle';
		onBroadcastPvP({ kind: 'pvp_lobby_cancel', matchId, hostId: myId });
		const res = await callDojoApi('POST', { action: 'cancel', matchId }, '', keepalive);
		if (!keepalive) {
			statusBanner = res.ok ? 'Table cancelled — wager refunded.' : res.data?.error || 'Table closed.';
		}
	}

	async function joinPvpTable(lobby: DojoPvPLobby) {
		if (apiBusy) return;
		if (chips < lobby.wager) {
			statusBanner = `💸 Need ${lobby.wager.toLocaleString()} $UWU to join @${lobby.hostUsername}!`;
			return;
		}
		clearAllTimeouts();
		clearIntervals();
		arenaMode = 'pvp';
		apiBusy = true;
		pvpSettledMatchId = null;
		lastAppliedVersion = -1;
		privateIntel = null;
		showEndOverlay = false;

		const res = await callDojoApi('POST', {
			action: 'join',
			matchId: lobby.matchId,
			avatarUrl: myAvatarUrl
		});
		apiBusy = false;

		if (!res.ok || !res.data?.view) {
			statusBanner = res.data?.error || 'Could not join table.';
			refreshServerLobbies();
			return;
		}
		applyServerView(res.data.view, res.data.event, true);
		onBroadcastPvP({
			kind: 'pvp_server_sync',
			matchId: lobby.matchId,
			view: res.data.view,
			event: res.data.event,
			senderId: myId
		});
	}

	async function runPvpAction(action: DuelActionKind, targetRole?: DuelRole) {
		if (!activeMatchId || !view || view.status !== 'active' || view.turn !== myRole) return;
		if (isSqueezing || isReloadAnimating || apiBusy) return;

		if (action === 'fire' && targetRole) {
			const targetIsOpp = targetRole === oppRole;
			const isLethal =
				(targetIsOpp && oppHp <= (view.sawActive ? 2 : 1)) ||
				(!targetIsOpp && myHp <= (view.sawActive ? 2 : 1)) ||
				view.sawActive;

			aimTarget = targetIsOpp ? 'opponent' : 'self';
			isSqueezing = true;
			squeezeKind = aimTarget;
			onBroadcastPvP({
				kind: 'pvp_aim',
				matchId: activeMatchId,
				shooterId: myId,
				aim: aimTarget
			});
			casinoAudio.playHammerCock();
			casinoAudio.playHeartbeatThump(isLethal ? 1.35 : 0.95);
			statusBanner = isLethal ? '💓 SQUEEZING TRIGGER... LETHAL!' : '⏳ SQUEEZING TRIGGER...';

			const squeezeMs = isLethal ? 740 : 560;
			const [_, res] = await Promise.all([
				new Promise<void>((resolve) => scheduleTimeout(resolve, squeezeMs)),
				callDojoApi('POST', {
					action: 'act',
					matchId: activeMatchId,
					move: 'fire',
					targetRole
				})
			]);

			isSqueezing = false;
			squeezeKind = null;
			aimTarget = 'none';
			onBroadcastPvP({
				kind: 'pvp_aim',
				matchId: activeMatchId,
				shooterId: myId,
				aim: 'none'
			});

			if (!res.ok) {
				statusBanner = res.data?.error || 'Shot rejected by server.';
				if (res.data?.view) applyServerView(res.data.view, res.data.view.lastEvent, false);
				return;
			}
			applyServerView(res.data.view, res.data.event, true);
			onBroadcastPvP({
				kind: 'pvp_server_sync',
				matchId: activeMatchId,
				view: res.data.view,
				event: res.data.event,
				senderId: myId
			});
			return;
		}

		apiBusy = true;
		let res: { ok: boolean; status: number; data: any };
		try {
			res = await callDojoApi('POST', {
				action: 'act',
				matchId: activeMatchId,
				move: action
			});
		} finally {
			apiBusy = false;
		}

		if (!res.ok) {
			statusBanner = res.data?.error || 'Action failed.';
			if (res.data?.view) applyServerView(res.data.view, res.data.view.lastEvent, false);
			flushPendingWakeupIfNeeded();
			return;
		}

		if (action === 'peek' && typeof res.data?.privatePeek === 'boolean') {
			privateIntel = { isLive: res.data.privatePeek, seq: res.data.event?.seq || Date.now() };
			casinoAudio.playAimLock();
		}
		applyServerView(res.data.view, res.data.event, true);
		onBroadcastPvP({
			kind: 'pvp_server_sync',
			matchId: activeMatchId,
			view: res.data.view,
			event: res.data.event,
			senderId: myId
		});
		flushPendingWakeupIfNeeded();
	}

	async function forfeitActiveMatch(keepalive = false) {
		if (arenaMode === 'solo') {
			if (soloState && soloState.status === 'active') {
				soloState = applyForfeitOrTimeout(soloState, 'host', 'forfeit');
				unbankedSoloWin = 0;
				onSettleLoss(false);
			}
			phase = 'idle';
			return;
		}
		if (phase === 'hosting') {
			await cancelHostingTable(keepalive);
			return;
		}
		if (!activeMatchId || !view || view.status !== 'active') return;
		const matchId = activeMatchId;
		clearIntervals();
		const res = await callDojoApi('POST', { action: 'forfeit', matchId }, '', keepalive);
		if (res.ok && res.data?.view) {
			onBroadcastPvP({
				kind: 'pvp_server_sync',
				matchId,
				view: res.data.view,
				event: res.data.event,
				senderId: myId
			});
			if (!keepalive) applyServerView(res.data.view, res.data.event, true);
		}
	}

	function handleAimHover(target: 'opponent' | 'self' | 'none') {
		if (!isMyTurn) return;
		if (aimTarget === target) return;
		aimTarget = target;
		if (target !== 'none') casinoAudio.playAimLock();
		if (arenaMode === 'pvp' && activeMatchId) {
			onBroadcastPvP({
				kind: 'pvp_aim',
				matchId: activeMatchId,
				shooterId: myId,
				aim: target
			});
		}
	}

	function handleFire(target: 'opponent' | 'self') {
		if (!isMyTurn) return;
		const targetRole: DuelRole = target === 'opponent' ? oppRole : myRole;
		if (arenaMode === 'solo') {
			runSoloPlayerAction('fire', targetRole);
		} else {
			runPvpAction('fire', targetRole);
		}
	}

	function handleUseItem(item: ShotgunItem) {
		if (!isMyTurn) return;
		if (item === 'sake' && myHp >= maxHp) {
			statusBanner = 'Already at full HP!';
			return;
		}
		if (item === 'saw' && isSawActive) {
			statusBanner = 'Barrel is already sawed off!';
			return;
		}
		if (item === 'cuffs' && isOppCuffed) {
			statusBanner = 'Opponent is already cuffed!';
			return;
		}
		if (arenaMode === 'solo') runSoloPlayerAction(item);
		else runPvpAction(item);
	}

	function switchMode(next: ArenaMode) {
		if (phase === 'playing' || phase === 'loading' || phase === 'ko_hold' || phase === 'hosting') {
			return;
		}
		if (unbankedSoloWin > 0) bankSoloWinningsIfPending();
		arenaMode = next;
		phase = 'idle';
		showEndOverlay = false;
		view = null;
		privateIntel = null;
		casinoAudio.playChipClack(1);
		if (next === 'pvp') {
			refreshServerLobbies();
		}
	}

	// Listen to Realtime PvP events (treat pvp_server_sync as untrusted rate-limited wake-up!)
	$effect(() => {
		if (!incomingPvpEvent || incomingPvpEvent.seq <= lastHandledPvpSeq) return;
		lastHandledPvpSeq = incomingPvpEvent.seq;
		const ev = incomingPvpEvent.event;
		if (ev.kind === 'pvp_aim') {
			if (
				activeMatchId &&
				ev.matchId === activeMatchId &&
				ev.shooterId !== myId &&
				(!view || ev.shooterId === view.host.id || ev.shooterId === view.guest?.id)
			) {
				remoteAim = ev.aim;
			}
		} else if (ev.kind === 'pvp_server_sync') {
			const expectedMatchId = activeMatchId || hostingLobby?.matchId;
			const isParticipant =
				!view ||
				ev.senderId === view.host.id ||
				ev.senderId === view.guest?.id ||
				phase === 'hosting';
			if (expectedMatchId && ev.senderId !== myId && ev.matchId === expectedMatchId && isParticipant) {
				remoteAim = 'none';
				// Never trust client-relayed version/view directly (prevents version:999999 DoS);
				// trigger rate-limited authoritative GET ?sinceVersion instead!
				void fetchAuthoritativeMatchUpdate(false);
			}
			// Remove started lobbies immediately from local serverLobbies cache
			if (ev.view?.status === 'active' || ev.view?.status === 'finished') {
				serverLobbies = serverLobbies.filter((l) => l.matchId !== ev.matchId);
			}
		} else if (ev.kind === 'pvp_lobby_open') {
			if (ev.hostId !== myId) {
				serverLobbies = [ev, ...serverLobbies.filter((l) => l.matchId !== ev.matchId)];
			}
		} else if (ev.kind === 'pvp_lobby_cancel') {
			serverLobbies = serverLobbies.filter((l) => l.matchId !== ev.matchId);
		}
	});

	// Listen to parent ESC-confirmed Force Forfeit
	$effect(() => {
		if (forceForfeitTrigger > lastHandledForfeitTrigger) {
			lastHandledForfeitTrigger = forceForfeitTrigger;
			if (phase === 'playing' || phase === 'loading' || phase === 'hosting') {
				forfeitActiveMatch(true);
			}
		}
	});

	// Listen to Space shortcut for quick Solo start/rematch
	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (arenaMode === 'solo' && (phase === 'idle' || phase === 'ended') && chips >= wager) {
				startSoloDuel();
			}
		}
	});

	onMount(() => {
		refreshServerLobbies();
	});

	onDestroy(() => {
		destroyed = true;
		if (wakeupDebounceTimer !== null) {
			clearTimeout(wakeupDebounceTimer);
			wakeupDebounceTimer = null;
		}
		clearAllTimeouts();
		clearIntervals();
		// Auto-bank unbanked Solo victory so chips are never lost on close
		if (arenaMode === 'solo' && unbankedSoloWin > 0 && !soloWinClaimed) {
			bankSoloWinningsIfPending();
		} else if (arenaMode === 'pvp' && (phase === 'playing' || phase === 'loading') && activeMatchId) {
			forfeitActiveMatch(true);
		} else if (arenaMode === 'pvp' && phase === 'hosting' && activeMatchId) {
			cancelHostingTable(true);
		}
	});
</script>

<div class="arena-root {isSuddenDeath ? 'sudden-death' : ''}">
	<!-- TOP MODE BAR & LIVE CHAMBER RACK -->
	<div class="arena-hud-top">
		<div class="mode-pills">
			<button
				type="button"
				class="mode-btn {arenaMode === 'solo' ? 'active' : ''}"
				disabled={phase === 'playing' || phase === 'loading' || phase === 'ko_hold' || phase === 'hosting'}
				onclick={() => switchMode('solo')}
			>
				🤖 Solo Shogun
			</button>
			<button
				type="button"
				class="mode-btn {arenaMode === 'pvp' ? 'active' : ''}"
				disabled={phase === 'playing' || phase === 'loading' || phase === 'ko_hold' || phase === 'hosting'}
				onclick={() => switchMode('pvp')}
			>
				⚔️ Live PvP
				{#if mergedLobbies.length > 0}
					<span class="live-dot-count">{mergedLobbies.length}</span>
				{/if}
			</button>
		</div>

		{#if view && phase !== 'idle' && phase !== 'hosting'}
			<div class="chamber-rack">
				<span class="rack-pill live" title="Remaining LIVE shells">🔴 {view.liveLeft}</span>
				<span class="rack-pill blank" title="Remaining BLANK shells">⚪ {view.blankLeft}</span>
				<div class="hidden-pips" aria-label="{view.shellsRemaining} shells left in chamber">
					{#each Array(view.shellsRemaining) as _, i (i)}
						<span class="brass-pip"></span>
					{/each}
				</div>
				<span class="odds-pill tier-{oddsTier}">
					{#if view.liveOddsPct === 0}
						✅ 0% SAFE
					{:else if view.liveOddsPct === 100}
						☠️ 100% LIVE
					{:else}
						{view.liveOddsPct}% LIVE
					{/if}
				</span>
				<span class="pot-pill">🏆 {view.pot.toLocaleString()}</span>
			</div>
		{/if}
	</div>

	<!-- SPENT SHELL HISTORY RAIL (G1) -->
	{#if view && phase !== 'idle' && phase !== 'hosting'}
		<div class="spent-rail">
			<span class="rail-lbl">ROUND {view.roundNumber} FIRED:</span>
			{#if view.spentHistory.length === 0}
				<span class="rail-empty">Fresh magazine</span>
			{:else}
				{#each view.spentHistory as sh, i (i)}
					<span class="spent-chip {sh}" title={sh === 'live' ? 'LIVE shell fired' : 'BLANK shell fired'}>
						{sh === 'live' ? '💥' : '💨'}
					</span>
				{/each}
			{/if}
			{#if isSuddenDeath}
				<span class="sd-chip">⚡ SUDDEN DEATH</span>
			{/if}
			{#if arenaMode === 'pvp' && view.status === 'active'}
				<span class="turn-clock {turnSecondsLeft <= 5 ? 'urgent' : ''}">⏱️ {turnSecondsLeft}s</span>
			{/if}
		</div>
	{/if}

	<!-- MAIN FIRST-PERSON DUEL VIEWPORT -->
	<div
		class="duel-viewport {viewportShake ? 'viewport-shake' : ''} {isSqueezing ? 'squeezing' : ''} {selfHitFlash ? 'hit-flash' : ''} {selfBlankGlow ? 'blank-glow' : ''}"
	>
		<div class="lantern-hang left" aria-hidden="true">🏮</div>
		<div class="lantern-hang right" aria-hidden="true">🏮</div>
		<div class="vignette-overlay {isSqueezing || isSuddenDeath ? 'active' : ''} {squeezeKind === 'self' ? 'self-aim' : ''}"></div>
		<div class="wood-table-top"></div>

		<!-- PRIVATE PEEK INTEL BANNER (never leaves caller) -->
		{#if privateIntel && phase === 'playing'}
			<div class="intel-banner {privateIntel.isLive ? 'is-live' : 'is-blank'}">
				🔍 PRIVATE INTEL: NEXT SHELL IS {privateIntel.isLive ? '🔴 LIVE!' : '⚪ BLANK!'}
			</div>
		{/if}

		<!-- EXTRA TURN / SQUEEZE CALLOUTS -->
		{#if isSqueezing}
			<div class="squeeze-banner">💓 SQUEEZING TRIGGER...</div>
		{:else if extraTurnBadge}
			<div class="extra-turn-banner">{extraTurnBadge}</div>
		{/if}

		<!-- OPPONENT SEAT -->
		{#if view && phase !== 'idle' && phase !== 'hosting'}
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="opponent-seat {isMyTurn ? 'targetable' : ''} {aimTarget === 'opponent' && isMyTurn ? 'locked-on' : ''} react-{oppReaction}"
				onmouseenter={() => handleAimHover('opponent')}
				onmouseleave={() => handleAimHover('none')}
				onclick={() => handleFire('opponent')}
			>
				<div class="opp-avatar-wrap">
					<img
						src={oppAvatar}
						use:hydrateDojoPortrait={oppAvatar}
						onerror={handleAvatarError}
						alt="@{oppName}"
						class="opp-avatar-img"
					/>
					{#if isOppCuffed}
						<div class="cuffs-badge" title="Cuffed — next turn skipped">⛓️ CUFFED</div>
					{/if}
					{#if isMyTurn && aimTarget === 'opponent'}
						<span class="sweat-drop">💦</span>
						<div class="crosshair-reticle">
							<span class="ret-tl"></span><span class="ret-tr"></span>
							<span class="ret-bl"></span><span class="ret-br"></span>
							<span class="ret-tag">FIRE ({isSawActive ? '2 DMG' : '1 DMG'})</span>
						</div>
					{/if}
					{#if oppDmgPop}
						<div class="opp-dmg-pop">{oppDmgPop}</div>
					{/if}
				</div>
				<div class="opp-name-row">
					<span class="opp-name">@{oppName}</span>
					<span class="hp-row" aria-label="Opponent HP {oppHp}/{maxHp}">
						{#each Array(maxHp) as _, i (i)}
							<span class="hp-pip {i < oppHp ? 'full' : 'empty'}"></span>
						{/each}
					</span>
				</div>

				<!-- Opponent gun aiming back at you -->
				{#if remoteAim !== 'none' && view.turn === oppRole}
					<div class="opp-gun-pov {remoteAim === 'opponent' ? 'at-you' : 'at-self'}">
						<span class="opp-aim-tag">
							{remoteAim === 'opponent' ? '⚠️ AIMING AT YOU!' : 'TURNED ON SELF'}
						</span>
					</div>
				{/if}
			</div>

			<!-- OPPONENT ITEMS (small visible rack) -->
			{#if oppItems.length > 0}
				<div class="opp-items-strip" title="Opponent's tactical items">
					{#each oppItems as it, i (i)}
						<span class="opp-item-pip" title={ITEM_META[it].tip}>{ITEM_META[it].icon}</span>
					{/each}
				</div>
			{/if}
		{/if}

		<!-- STAGGERED SHELL LOADING TRAY (G1) -->
		{#if isReloadAnimating && trayShells.length > 0}
			<div class="reload-tray">
				<div class="tray-title">🔄 LOADING CHAMBER...</div>
				<div class="tray-slots">
					{#each trayShells as s (s.id)}
						<div class="tray-shell {s.isLive ? 'live' : 'blank'} {s.dropped ? 'dropped' : ''}">
							{s.isLive ? '🔴' : '⚪'}
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<!-- SPINNING EJECTED SHELL CASING -->
		{#if ejectShell}
			{#key ejectShell.id}
				<div class="eject-casing {ejectShell.isLive ? 'live' : 'blank'}"></div>
			{/key}
		{/if}

		<!-- FIRST-PERSON SHOTGUN POV (with Sawed-Off jagged barrel visual!) -->
		{#if view && phase !== 'idle' && phase !== 'hosting'}
			<div
				class="pov-gun-rig aim-{aimTarget} {gunKick ? 'kicking' : ''} {isSawActive ? 'sawed-off' : ''}"
				aria-hidden="true"
			>
				{#if muzzleKind}
					<div class="muzzle-burst {muzzleKind}"></div>
				{/if}
				<div class="barrel-twin">
					<div class="barrel left"></div>
					<div class="barrel right"></div>
					{#if isSawActive}
						<div class="sawed-badge">2× DMG</div>
					{/if}
				</div>
				<div class="shotgun-receiver">
					<div class="pump-grip"></div>
				</div>
			</div>
		{/if}

		<!-- IDLE / LOBBY OVERLAY -->
		{#if phase === 'idle'}
			<div class="idle-overlay">
				{#if arenaMode === 'solo'}
					<div class="solo-card">
						<img
							src={SHOGUN_AVATAR}
							onerror={handleAvatarError}
							alt="Shogun Bot"
							class="solo-bot-img"
						/>
						<div class="solo-copy">
							<h3>🔫 BUCKSHOT DUEL — SOLO</h3>
							<p>4 HP · 4 Tactical Items · Self-Blank = <strong>+0.5× Pot &amp; Extra Turn</strong> · Win to risk <strong>🔥 Double or Nothing</strong>!</p>
							<button
								type="button"
								class="cta-primary"
								disabled={chips < wager}
								onclick={() => startSoloDuel()}
							>
								⚔️ START DUEL ({wager.toLocaleString()} $UWU) [SPACE]
							</button>
						</div>
					</div>
				{:else}
					<div class="pvp-lobby-card">
						<div class="pvp-head-row">
							<h3>⚔️ ESCROWED PVP TABLES</h3>
							<button type="button" class="mini-refresh-btn" onclick={refreshServerLobbies}>🔄 Refresh</button>
						</div>
						<p class="pvp-note">
							🔒 Server-authoritative shells · Escrow locked atomically · Private peeks never leave the server.
						</p>
						<div class="pvp-actions-row">
							<button
								type="button"
								class="cta-primary"
								disabled={apiBusy || chips < wager}
								onclick={() => hostPvpTable(myChallengeTargetId)}
							>
								+ HOST {wager.toLocaleString()} $UWU TABLE
							</button>
							{#if otherOnlinePlayers.length > 0}
								<select class="target-select" bind:value={myChallengeTargetId}>
									<option value={null}>Open to anyone</option>
									{#each otherOnlinePlayers as p (p.id)}
										<option value={p.id}>Challenge @{p.username}</option>
									{/each}
								</select>
							{/if}
						</div>

						<div class="lobby-list">
							{#if mergedLobbies.length === 0}
								<div class="lobby-empty">No open tables right now — host one to light up the Dojo beacon!</div>
							{:else}
								{#each mergedLobbies as tbl (tbl.matchId)}
									<div class="lobby-row">
										<img
											src={tbl.hostAvatarUrl || FALLBACK_AVATAR}
											use:hydrateDojoPortrait={tbl.hostAvatarUrl || FALLBACK_AVATAR}
											onerror={handleAvatarError}
											alt=""
											class="lobby-ava"
										/>
										<div class="lobby-meta">
											<strong>@{tbl.hostUsername}</strong>
											<span>{tbl.wager.toLocaleString()} $UWU · Pot {(tbl.wager * 2).toLocaleString()}</span>
										</div>
										<button
											type="button"
											class="join-btn"
											disabled={apiBusy || chips < tbl.wager}
											onclick={() => joinPvpTable(tbl)}
										>
											JOIN ⚔️
										</button>
									</div>
								{/each}
							{/if}
						</div>
					</div>
				{/if}
			</div>
		{/if}

		<!-- HOSTING WAIT OVERLAY -->
		{#if phase === 'hosting'}
			<div class="idle-overlay">
				<div class="hosting-card">
					<div class="hosting-pulse">⚔️ WAITING FOR CHALLENGER...</div>
					<p>Your <strong>{hostingLobby?.wager.toLocaleString()} $UWU</strong> is safely locked in escrow. The Sakura Duel Table beacon is glowing live!</p>
					<button type="button" class="cancel-btn" onclick={() => cancelHostingTable(false)}>
						Cancel &amp; Refund Wager
					</button>
				</div>
			</div>
		{/if}

		<!-- KO / ENDED OVERLAY (delayed 950ms via ko_hold so fatal shot lands cleanly!) -->
		{#if phase === 'ended' && showEndOverlay && view}
			<div class="idle-overlay end-state">
				<div class="end-card {didWin ? 'won' : 'lost'}">
					<div class="end-title">
						{#if didWin}
							🏆 {view.endReason === 'timeout' ? 'VICTORY BY TIMEOUT!' : view.endReason === 'forfeit' ? 'OPPONENT FORFEITED!' : 'K.O. VICTORY!'}
						{:else}
							💀 {view.endReason === 'timeout' ? 'TIME EXPIRED!' : view.endReason === 'forfeit' ? 'FORFEITED' : 'DEFEATED'}
						{/if}
					</div>
					<div class="end-sub">
						{#if didWin}
							Pot: <strong>+{view.pot.toLocaleString()} $UWU</strong>
							{#if arenaMode === 'solo' && doubleStreak > 0}
								<span class="streak-tag">🔥 {doubleStreak}× STREAK</span>
							{/if}
						{:else}
							Lost {view.wager.toLocaleString()} $UWU — regroup and rematch!
						{/if}
					</div>

					<div class="end-btns">
						{#if arenaMode === 'solo' && didWin && unbankedSoloWin > 0}
							<button type="button" class="bank-btn" onclick={handleBankSoloWin}>
								💰 BANK +{unbankedSoloWin.toLocaleString()} $UWU
							</button>
							<button type="button" class="double-btn" onclick={handleDoubleOrNothing}>
								🔥 DOUBLE OR NOTHING ({(unbankedSoloWin * 2).toLocaleString()}!)
							</button>
						{:else if arenaMode === 'solo'}
							<button
								type="button"
								class="cta-primary"
								disabled={chips < wager}
								onclick={() => startSoloDuel()}
							>
								🔁 REMATCH ({wager.toLocaleString()} $UWU)
							</button>
						{:else}
							<button type="button" class="cta-primary" onclick={() => { phase = 'idle'; showEndOverlay = false; view = null; refreshServerLobbies(); }}>
								⚔️ BACK TO PVP LOBBY
							</button>
						{/if}
					</div>
				</div>
			</div>
		{/if}
	</div>

	<!-- BOTTOM ACTION & ITEM TRAY -->
	<div class="arena-controls">
		<div class="status-strip">
			{#if isMeCuffed && phase === 'playing'}
				<span class="me-cuffed">⛓️ CUFFED</span>
			{/if}
			{#if playerDmgPop}
				<span class="me-dmg-pop">{playerDmgPop}</span>
			{/if}
			<span class="status-text">{statusBanner}</span>
			{#if view && phase !== 'idle' && phase !== 'hosting'}
				<span class="my-hp-bar" aria-label="Your HP {myHp}/{maxHp}">
					YOU:
					{#each Array(maxHp) as _, i (i)}
						<span class="hp-pip me {i < myHp ? 'full' : 'empty'}"></span>
					{/each}
				</span>
			{/if}
		</div>

		{#if view && (phase === 'playing' || phase === 'loading' || phase === 'ko_hold')}
			<div class="action-row">
				<button
					type="button"
					class="fire-btn opp"
					disabled={!isMyTurn}
					onmouseenter={() => handleAimHover('opponent')}
					onmouseleave={() => handleAimHover('none')}
					onclick={() => handleFire('opponent')}
				>
					🎯 SHOOT RIVAL ({isSawActive ? '2 DMG' : '1 DMG'})
				</button>

				<button
					type="button"
					class="fire-btn self"
					disabled={!isMyTurn}
					onmouseenter={() => handleAimHover('self')}
					onmouseleave={() => handleAimHover('none')}
					onclick={() => handleFire('self')}
				>
					🎲 SHOOT SELF
					<small>{arenaMode === 'solo' ? 'Blank = +0.5× & Extra Turn' : 'Blank = Extra Turn'}</small>
				</button>

				<div class="items-tray" aria-label="Tactical Items">
					{#each myItems as it, i (`${it}_${i}`)}
						<button
							type="button"
							class="item-btn"
							disabled={
								!isMyTurn ||
								(it === 'sake' && myHp >= maxHp) ||
								(it === 'saw' && isSawActive) ||
								(it === 'cuffs' && isOppCuffed)
							}
							title={ITEM_META[it].tip}
							onclick={() => handleUseItem(it)}
						>
							<span class="it-ico">{ITEM_META[it].icon}</span>
							<span class="it-lbl">{ITEM_META[it].label}</span>
						</button>
					{/each}
					{#if myItems.length === 0}
						<span class="no-items">No items left</span>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	.arena-root {
		flex: 1 1 auto;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.arena-root.sudden-death .duel-viewport {
		border-color: #ef4444;
		box-shadow: inset 0 0 36px rgba(239, 68, 68, 0.45);
	}

	/* TOP BAR */
	.arena-hud-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-wrap: wrap;
		flex-shrink: 0;
	}

	.mode-pills {
		display: flex;
		gap: 3px;
	}

	.mode-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 800;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.mode-btn.active {
		background: #1e1b4b;
		color: #fef08a;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.mode-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.live-dot-count {
		background: #dc2626;
		color: #ffffff;
		font-size: 9px;
		padding: 0 4px;
		font-weight: 900;
	}

	.chamber-rack {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 2px 8px;
		background: #0d0917;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		flex-wrap: wrap;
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

	.odds-pill {
		font-size: 9.5px;
		font-weight: 900;
		padding: 1px 5px;
		font-family: 'Courier New', monospace;
	}

	.odds-pill.tier-safe {
		background: #064e3b;
		color: #6ee7b7;
	}

	.odds-pill.tier-even {
		background: #451a03;
		color: #fcd34d;
	}

	.odds-pill.tier-danger {
		background: #7f1d1d;
		color: #fecaca;
		animation: pulseWarn 0.9s infinite alternate;
	}

	.odds-pill.tier-lethal {
		background: #dc2626;
		color: #fef08a;
		animation: pulseWarn 0.35s infinite alternate;
	}

	@keyframes pulseWarn {
		from { filter: brightness(0.95); }
		to { filter: brightness(1.3); }
	}

	.pot-pill {
		font-size: 10.5px;
		font-weight: 900;
		color: #fde047;
		padding-left: 4px;
		border-left: 1px solid #334155;
	}

	/* SPENT SHELL RAIL */
	.spent-rail {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 2px 7px;
		background: #140f1e;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-size: 9.5px;
		font-weight: 800;
		flex-shrink: 0;
		flex-wrap: wrap;
	}

	.rail-lbl {
		color: #94a3b8;
		letter-spacing: 0.04em;
	}

	.rail-empty {
		color: #64748b;
		font-style: italic;
	}

	.spent-chip {
		font-size: 11px;
		padding: 0 2px;
	}

	.sd-chip {
		margin-left: auto;
		background: #b91c1c;
		color: #fef08a;
		padding: 1px 5px;
		font-weight: 900;
		animation: pulseWarn 0.45s infinite alternate;
	}

	.turn-clock {
		margin-left: auto;
		font-family: 'Courier New', monospace;
		font-weight: 900;
		color: #38bdf8;
	}

	.turn-clock.urgent {
		color: #ff5252;
		animation: pulseWarn 0.3s infinite alternate;
	}

	/* MAIN VIEWPORT */
	.duel-viewport {
		flex: 1 1 auto;
		min-height: 220px;
		position: relative;
		overflow: hidden;
		background:
			radial-gradient(circle at 50% 24%, rgba(244, 63, 94, 0.24), transparent 56%),
			linear-gradient(180deg, #12091d 0%, #240f1f 53%, #331a10 54%, #180c07 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		transition: transform 220ms ease;
	}

	.duel-viewport.squeezing {
		transform: scale(1.045);
	}

	.duel-viewport.viewport-shake {
		animation: vpShake 220ms linear 2;
	}

	@keyframes vpShake {
		0%, 100% { transform: translate(0, 0); }
		25% { transform: translate(-6px, 4px); }
		50% { transform: translate(6px, -4px); }
		75% { transform: translate(-4px, -3px); }
	}

	.duel-viewport.hit-flash::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(220, 38, 38, 0.55);
		pointer-events: none;
		z-index: 25;
	}

	.duel-viewport.blank-glow::after {
		content: '';
		position: absolute;
		inset: 0;
		background: rgba(56, 189, 248, 0.22);
		pointer-events: none;
		z-index: 25;
	}

	.vignette-overlay {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: radial-gradient(circle at 50% 45%, transparent 45%, rgba(0, 0, 0, 0.72) 100%);
		opacity: 0.45;
		transition: opacity 220ms ease, background 220ms ease;
		z-index: 2;
	}

	.vignette-overlay.active {
		opacity: 0.92;
		background: radial-gradient(circle at 50% 45%, transparent 32%, rgba(127, 29, 29, 0.85) 100%);
	}

	.vignette-overlay.self-aim {
		background: radial-gradient(circle at 50% 70%, transparent 25%, rgba(153, 27, 27, 0.9) 100%);
	}

	.lantern-hang {
		position: absolute;
		top: 6px;
		font-size: 20px;
		opacity: 0.82;
		filter: drop-shadow(0 0 9px rgba(251, 146, 60, 0.8));
		pointer-events: none;
		z-index: 3;
	}

	.lantern-hang.left { left: 16px; }
	.lantern-hang.right { right: 16px; }

	.wood-table-top {
		position: absolute;
		left: 6%;
		right: 6%;
		top: 53%;
		bottom: -10px;
		background: linear-gradient(180deg, #522b19 0%, #2a140b 100%);
		border-top: 3px solid #8a4f30;
		box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.72);
		transform: perspective(260px) rotateX(18deg);
		pointer-events: none;
		z-index: 1;
	}

	/* BANNERS */
	.intel-banner {
		position: absolute;
		top: 8px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 16;
		padding: 3px 10px;
		font-size: 11px;
		font-weight: 900;
		border: 2px solid #ffffff;
		white-space: nowrap;
	}

	.intel-banner.is-live {
		background: #991b1b;
		color: #fef08a;
	}

	.intel-banner.is-blank {
		background: #0c4a6e;
		color: #e0f2fe;
	}

	.squeeze-banner,
	.extra-turn-banner {
		position: absolute;
		top: 44%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 18;
		padding: 5px 14px;
		font-size: 13px;
		font-weight: 900;
		letter-spacing: 0.05em;
		border: 2px solid #ffffff;
		pointer-events: none;
		white-space: nowrap;
	}

	.squeeze-banner {
		background: rgba(127, 29, 29, 0.94);
		color: #fef08a;
		animation: pulseWarn 0.3s infinite alternate;
	}

	.extra-turn-banner {
		background: #0369a1;
		color: #fef08a;
	}

	/* OPPONENT */
	.opponent-seat {
		position: absolute;
		top: 12px;
		left: 50%;
		transform: translateX(-50%);
		width: 170px;
		display: flex;
		flex-direction: column;
		align-items: center;
		z-index: 5;
		transition: transform 140ms ease, filter 140ms ease;
	}

	.opponent-seat.targetable { cursor: crosshair; }

	.opponent-seat.locked-on .opp-avatar-img {
		animation: nervousShake 140ms infinite linear;
		filter: drop-shadow(0 0 14px rgba(244, 63, 94, 0.9));
	}

	.opponent-seat.react-hit {
		transform: translateX(-50%) translateY(-10px) rotate(12deg);
		filter: brightness(2.2) drop-shadow(0 0 16px #ef4444);
	}

	.opponent-seat.react-smirk {
		transform: translateX(-50%) scale(1.08);
	}

	.opponent-seat.react-ko {
		transform: translateX(-50%) translateY(28px) rotate(72deg);
		filter: grayscale(1) opacity(0.5);
	}

	@keyframes nervousShake {
		0%, 100% { transform: translate(0, 0); }
		50% { transform: translate(1.5px, -1px); }
	}

	.opp-avatar-wrap {
		position: relative;
		width: 112px;
		height: 112px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.opp-avatar-img {
		width: 108px;
		height: 108px;
		object-fit: contain;
		image-rendering: auto;
		filter: drop-shadow(0 6px 10px rgba(0, 0, 0, 0.85));
	}

	.cuffs-badge {
		position: absolute;
		bottom: 4px;
		left: 50%;
		transform: translateX(-50%);
		background: #334155;
		color: #e2e8f0;
		border: 1px solid #cbd5e1;
		font-size: 9px;
		font-weight: 900;
		padding: 1px 5px;
		white-space: nowrap;
	}

	.sweat-drop {
		position: absolute;
		top: 6px;
		right: 4px;
		font-size: 16px;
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
		bottom: -9px;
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
		top: 2px;
		left: 50%;
		transform: translateX(-50%);
		background: #dc2626;
		color: #fef08a;
		font-size: 13px;
		font-weight: 900;
		padding: 2px 7px;
		border: 2px solid #ffffff;
		white-space: nowrap;
		z-index: 12;
	}

	.opp-name-row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 2px;
		background: rgba(10, 6, 18, 0.85);
		padding: 2px 8px;
		border: 1px solid #475569;
	}

	.opp-name {
		font-size: 10.5px;
		font-weight: 900;
		color: #fde68a;
	}

	.hp-row,
	.my-hp-bar {
		display: inline-flex;
		align-items: center;
		gap: 3px;
	}

	.hp-pip {
		width: 10px;
		height: 10px;
		border: 1px solid #000000;
		background: #334155;
	}

	.hp-pip.full {
		background: #ef4444;
		box-shadow: 0 0 6px rgba(239, 68, 68, 0.8);
	}

	.hp-pip.me.full {
		background: #22c55e;
		box-shadow: 0 0 6px rgba(34, 197, 94, 0.8);
	}

	.opp-gun-pov {
		position: absolute;
		bottom: -22px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 9;
	}

	.opp-aim-tag {
		background: #991b1b;
		color: #fef08a;
		border: 1px solid #ffffff;
		padding: 2px 6px;
		font-size: 9px;
		font-weight: 900;
		white-space: nowrap;
	}

	.opp-items-strip {
		position: absolute;
		top: 12px;
		right: 46px;
		display: flex;
		gap: 3px;
		background: rgba(10, 6, 18, 0.72);
		border: 1px solid #475569;
		padding: 2px 5px;
		z-index: 6;
	}

	.opp-item-pip {
		font-size: 12px;
	}

	/* RELOAD TRAY */
	.reload-tray {
		position: absolute;
		top: 54%;
		left: 50%;
		transform: translate(-50%, -50%);
		background: rgba(10, 6, 18, 0.94);
		border: 2px solid #f59e0b;
		padding: 8px 14px;
		z-index: 20;
		text-align: center;
	}

	.tray-title {
		color: #fef08a;
		font-size: 11px;
		font-weight: 900;
		margin-bottom: 6px;
	}

	.tray-slots {
		display: flex;
		gap: 6px;
		justify-content: center;
	}

	.tray-shell {
		width: 24px;
		height: 30px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid #475569;
		opacity: 0.2;
		transform: translateY(-10px);
		transition: transform 120ms ease, opacity 120ms ease;
	}

	.tray-shell.dropped {
		opacity: 1;
		transform: translateY(0);
	}

	.tray-shell.live { background: #450a0a; border-color: #ef4444; }
	.tray-shell.blank { background: #1e293b; border-color: #94a3b8; }

	/* EJECTED CASING */
	.eject-casing {
		position: absolute;
		right: 42%;
		bottom: 84px;
		width: 14px;
		height: 7px;
		border: 1px solid #000000;
		z-index: 15;
		animation: casingArc 680ms ease-out forwards;
	}

	.eject-casing.live { background: #ef4444; }
	.eject-casing.blank { background: #cbd5e1; }

	@keyframes casingArc {
		0% { transform: translate(0, 0) rotate(0deg); opacity: 1; }
		45% { transform: translate(75px, -68px) rotate(320deg); opacity: 1; }
		100% { transform: translate(130px, 34px) rotate(720deg); opacity: 0; }
	}

	/* FIRST-PERSON SHOTGUN RIG */
	.pov-gun-rig {
		position: absolute;
		bottom: -8px;
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		flex-direction: column;
		align-items: center;
		pointer-events: none;
		z-index: 10;
		transition: transform 180ms ease;
	}

	.pov-gun-rig.aim-opponent {
		transform: translateX(-50%) translateY(-12px) scale(1.06);
	}

	.pov-gun-rig.aim-self {
		transform: translateX(-50%) rotate(180deg) translateY(8px) scale(0.95);
	}

	.pov-gun-rig.kicking {
		transform: translateX(-50%) translateY(22px) scale(1.12);
	}

	.barrel-twin {
		position: relative;
		display: flex;
		gap: 3px;
		align-items: flex-end;
	}

	.barrel {
		width: 16px;
		height: 72px;
		background: linear-gradient(90deg, #1e293b 0%, #64748b 45%, #0f172a 100%);
		border: 2px solid #020617;
		transition: height 160ms ease, box-shadow 160ms ease;
	}

	.pov-gun-rig.sawed-off .barrel {
		height: 44px;
		border-top: 3px dashed #f97316;
		box-shadow: 0 0 14px rgba(249, 115, 22, 0.85);
	}

	.sawed-badge {
		position: absolute;
		top: -18px;
		left: 50%;
		transform: translateX(-50%);
		background: #ea580c;
		color: #fef08a;
		font-size: 9px;
		font-weight: 900;
		padding: 1px 5px;
		border: 1px solid #ffffff;
		white-space: nowrap;
	}

	.shotgun-receiver {
		width: 48px;
		height: 36px;
		background: linear-gradient(180deg, #475569 0%, #1e293b 100%);
		border: 2px solid #020617;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.pump-grip {
		width: 34px;
		height: 16px;
		background: #7c2d12;
		border: 1px solid #020617;
	}

	.muzzle-burst {
		position: absolute;
		top: -42px;
		left: 50%;
		transform: translateX(-50%);
		width: 78px;
		height: 54px;
		border-radius: 50%;
		pointer-events: none;
	}

	.muzzle-burst.live {
		background: radial-gradient(circle, #ffffff 0%, #fde047 35%, #f97316 65%, transparent 100%);
	}

	.muzzle-burst.blank {
		background: radial-gradient(circle, rgba(226, 232, 240, 0.9) 0%, rgba(148, 163, 184, 0.45) 55%, transparent 100%);
	}

	/* OVERLAYS */
	.idle-overlay {
		position: absolute;
		inset: 0;
		z-index: 22;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 12px;
		background: rgba(10, 6, 18, 0.72);
	}

	.idle-overlay.end-state {
		background: rgba(10, 6, 18, 0.78);
	}

	.solo-card,
	.pvp-lobby-card,
	.hosting-card,
	.end-card {
		background: #140f1e;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		padding: 12px 14px;
		color: #f8fafc;
		max-width: 520px;
		width: 100%;
	}

	.solo-card {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.solo-bot-img {
		width: 84px;
		height: 84px;
		object-fit: contain;
		image-rendering: auto;
		flex-shrink: 0;
	}

	.solo-copy h3,
	.pvp-head-row h3 {
		margin: 0 0 4px;
		font-size: 13px;
		color: #fde047;
	}

	.solo-copy p,
	.pvp-note,
	.hosting-card p {
		margin: 0 0 8px;
		font-size: 11px;
		line-height: 1.38;
		color: #cbd5e1;
	}

	.pvp-head-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.mini-refresh-btn {
		background: #d4d0c8;
		color: #000000;
		font-size: 10px;
		font-weight: 800;
		padding: 2px 7px;
		cursor: pointer;
	}

	.pvp-actions-row {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		margin-bottom: 8px;
	}

	.target-select {
		background: #0f172a;
		color: #f8fafc;
		border: 1px solid #64748b;
		font-size: 11px;
		padding: 3px 6px;
	}

	.lobby-list {
		max-height: 130px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.lobby-empty {
		font-size: 11px;
		color: #94a3b8;
		text-align: center;
		padding: 10px 6px;
		border: 1px dashed #475569;
	}

	.lobby-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 8px;
		background: #1e293b;
		border: 1px solid #475569;
	}

	.lobby-ava {
		width: 28px;
		height: 28px;
		object-fit: cover;
		border: 1px solid #fde047;
	}

	.lobby-meta {
		flex: 1;
		display: flex;
		flex-direction: column;
		font-size: 10.5px;
	}

	.hosting-card,
	.end-card {
		text-align: center;
	}

	.hosting-pulse {
		font-size: 14px;
		font-weight: 900;
		color: #fde047;
		margin-bottom: 6px;
		animation: pulseWarn 0.8s infinite alternate;
	}

	.end-card.won { border-color: #22c55e; }
	.end-card.lost { border-color: #ef4444; }

	.end-title {
		font-size: 18px;
		font-weight: 900;
		color: #fef08a;
		margin-bottom: 4px;
	}

	.end-sub {
		font-size: 12px;
		color: #e2e8f0;
		margin-bottom: 10px;
	}

	.streak-tag {
		margin-left: 6px;
		background: #ea580c;
		color: #ffffff;
		padding: 1px 5px;
		font-size: 10px;
		font-weight: 900;
	}

	.end-btns {
		display: flex;
		gap: 8px;
		justify-content: center;
		flex-wrap: wrap;
	}

	.cta-primary,
	.join-btn,
	.bank-btn,
	.double-btn,
	.cancel-btn {
		font-family: inherit;
		font-size: 11px;
		font-weight: 900;
		padding: 6px 12px;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.cta-primary { background: #b91c1c; color: #fef08a; }
	.join-btn { background: #15803d; color: #ffffff; padding: 4px 10px; }
	.bank-btn { background: #15803d; color: #ffffff; }
	.double-btn { background: #ea580c; color: #fef08a; animation: pulseWarn 0.7s infinite alternate; }
	.cancel-btn { background: #d4d0c8; color: #7f1d1d; }

	.cta-primary:disabled,
	.join-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	/* BOTTOM CONTROLS */
	.arena-controls {
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex-shrink: 0;
	}

	.status-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 3px 8px;
		background: #0a0616;
		border: 1px solid #475569;
		color: #f8fafc;
		font-size: 11px;
		font-weight: 700;
	}

	.status-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.me-cuffed {
		background: #334155;
		color: #fef08a;
		padding: 1px 5px;
		font-size: 9.5px;
		font-weight: 900;
	}

	.me-dmg-pop {
		background: #dc2626;
		color: #fef08a;
		padding: 1px 5px;
		font-size: 10px;
		font-weight: 900;
	}

	.my-hp-bar {
		font-size: 10px;
		font-weight: 900;
		color: #86efac;
		flex-shrink: 0;
	}

	.action-row {
		display: flex;
		align-items: stretch;
		gap: 5px;
		flex-wrap: wrap;
	}

	.fire-btn {
		flex: 1 1 140px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 6px 8px;
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 900;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.fire-btn.opp { background: #991b1b; color: #fef08a; }
	.fire-btn.self { background: #1e3a8a; color: #e0f2fe; }
	.fire-btn small { font-size: 9px; font-weight: 700; opacity: 0.9; }
	.fire-btn:disabled { opacity: 0.42; cursor: not-allowed; }

	.items-tray {
		display: flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}

	.item-btn {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		min-width: 48px;
		padding: 4px 6px;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		cursor: pointer;
	}

	.item-btn:disabled { opacity: 0.38; cursor: not-allowed; }
	.it-ico { font-size: 13px; line-height: 1; }
	.it-lbl { font-size: 9px; font-weight: 800; }

	.no-items {
		font-size: 10px;
		color: #475569;
		font-style: italic;
		padding: 0 6px;
	}

	@container mmo (max-width: 640px) {
		.solo-card {
			flex-direction: column;
			text-align: center;
		}
		.opp-avatar-wrap {
			width: 88px;
			height: 88px;
		}
		.opp-avatar-img {
			width: 84px;
			height: 84px;
		}
		.duel-viewport {
			min-height: 185px;
		}
		.fire-btn {
			flex: 1 1 46%;
			font-size: 10.5px;
		}
	}
</style>
