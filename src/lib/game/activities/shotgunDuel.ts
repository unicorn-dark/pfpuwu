// src/lib/game/activities/shotgunDuel.ts
/**
 * Pure, isomorphic Sakura Shotgun Duel engine.
 * Shared identically between Solo (vs Shogun Bot) and the server-authoritative
 * PvP arbiter (/api/world/dojo). Zero Node-only imports.
 */

export type ShotgunItem = 'peek' | 'sake' | 'saw' | 'cuffs';
export type DuelRole = 'host' | 'guest';
export type DuelActionKind = 'fire' | 'peek' | 'sake' | 'saw' | 'cuffs';

export const DOJO_VALID_WAGERS = [100, 250, 500, 1000] as const;
export const DUEL_START_HP = 4;
export const DUEL_MAX_HP = 4;
export const DUEL_MAX_ITEMS = 4;
export const DUEL_TURN_TIMEOUT_MS = 22_000;

export const ALL_SHOTGUN_ITEMS: readonly ShotgunItem[] = ['peek', 'sake', 'saw', 'cuffs'];

export interface DuelParticipant {
    id: string;
    username: string;
    avatarUrl: string;
}

export interface DuelLastEvent {
    seq: number;
    kind: 'start' | 'shot' | 'reload' | 'peek' | 'sake' | 'saw' | 'cuffs' | 'forfeit' | 'timeout';
    actorRole?: DuelRole;
    targetRole?: DuelRole;
    isLive?: boolean;
    damage?: number;
    sawedOff?: boolean;
    keepTurn?: boolean;
    skippedCuffedRole?: DuelRole;
    reloadedLive?: number;
    reloadedBlank?: number;
    summary: string;
}

export interface ShotgunMatchState {
    matchId: string;
    host: DuelParticipant;
    guest: DuelParticipant;
    wager: number;
    pot: number;
    status: 'active' | 'finished';
    winnerRole: DuelRole | null;
    endReason: 'ko' | 'forfeit' | 'timeout' | null;
    /** Authoritative shell chamber order (true = LIVE, false = BLANK). NEVER send to PvP clients. */
    shells: boolean[];
    shellIdx: number;
    spentHistory: Array<'live' | 'blank'>;
    hostHp: number;
    guestHp: number;
    maxHp: number;
    turn: DuelRole;
    sawActive: boolean;
    cuffedRole: DuelRole | null;
    roundNumber: number;
    suddenDeath: boolean;
    hostItems: ShotgunItem[];
    guestItems: ShotgunItem[];
    version: number;
    eventSeq: number;
    turnExpiresAt: string | null;
    lastEvent: DuelLastEvent | null;
}

export interface PublicShotgunView {
    matchId: string;
    host: DuelParticipant;
    guest: DuelParticipant;
    wager: number;
    pot: number;
    status: 'active' | 'finished';
    winnerRole: DuelRole | null;
    endReason: 'ko' | 'forfeit' | 'timeout' | null;
    liveLeft: number;
    blankLeft: number;
    shellsRemaining: number;
    totalShells: number;
    liveOddsPct: number;
    spentHistory: Array<'live' | 'blank'>;
    hostHp: number;
    guestHp: number;
    maxHp: number;
    turn: DuelRole;
    sawActive: boolean;
    cuffedRole: DuelRole | null;
    roundNumber: number;
    suddenDeath: boolean;
    hostItems: ShotgunItem[];
    guestItems: ShotgunItem[];
    version: number;
    eventSeq: number;
    turnExpiresAt: string | null;
    lastEvent: DuelLastEvent | null;
}

export type DuelActionResult =
    | {
          ok: true;
          nextState: ShotgunMatchState;
          event: DuelLastEvent;
          privatePeek?: boolean;
          reloaded: boolean;
      }
    | {
          ok: false;
          error: string;
      };

export function otherDuelRole(role: DuelRole): DuelRole {
    return role === 'host' ? 'guest' : 'host';
}

export function computeSuddenDeath(hostHp: number, guestHp: number, roundNumber: number): boolean {
    return roundNumber >= 3 || (hostHp <= 1 && guestHp <= 1);
}

export function countRemainingShells(shells: boolean[], shellIdx: number): {
    liveLeft: number;
    blankLeft: number;
    shellsRemaining: number;
} {
    let liveLeft = 0;
    let blankLeft = 0;
    const start = Math.max(0, shellIdx);
    for (let i = start; i < shells.length; i++) {
        if (shells[i]) liveLeft++;
        else blankLeft++;
    }
    return { liveLeft, blankLeft, shellsRemaining: liveLeft + blankLeft };
}

/**
 * Generates a shuffled magazine with at least 1 LIVE and 1 BLANK shell.
 * - Round 1: 4–5 shells (balanced)
 * - Round 2: 5–6 shells (balanced)
 * - Round 3+ (Sudden Death): 4–6 shells tilted deadlier (live >= blank)
 */
export function generateMagazine(roundNumber: number, rng: () => number = Math.random): boolean[] {
    let total: number;
    let liveCount: number;

    if (roundNumber <= 1) {
        total = rng() < 0.5 ? 4 : 5;
        liveCount = total === 4 ? 2 : rng() < 0.5 ? 2 : 3;
    } else if (roundNumber === 2) {
        total = rng() < 0.5 ? 5 : 6;
        liveCount = total === 5 ? (rng() < 0.5 ? 2 : 3) : 3;
    } else {
        total = 4 + Math.floor(rng() * 3); // 4, 5, or 6
        const minLive = Math.ceil(total / 2);
        const maxLive = Math.min(total - 1, minLive + 1);
        liveCount = minLive + (maxLive > minLive && rng() < 0.55 ? 1 : 0);
    }

    const blankCount = Math.max(1, total - liveCount);
    const safeLive = Math.max(1, liveCount);
    const shells: boolean[] = [
        ...Array.from({ length: safeLive }, () => true),
        ...Array.from({ length: blankCount }, () => false)
    ];

    // Fisher-Yates shuffle
    for (let i = shells.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = shells[i];
        shells[i] = shells[j];
        shells[j] = tmp;
    }

    return shells;
}

export function refillItems(
    current: ShotgunItem[],
    count = 2,
    rng: () => number = Math.random
): ShotgunItem[] {
    const next = current.slice(0, DUEL_MAX_ITEMS);
    for (let i = 0; i < count && next.length < DUEL_MAX_ITEMS; i++) {
        const pickIdx = Math.floor(rng() * ALL_SHOTGUN_ITEMS.length) % ALL_SHOTGUN_ITEMS.length;
        next.push(ALL_SHOTGUN_ITEMS[pickIdx]);
    }
    return next;
}

function makeExpiryIso(nowMs: number): string {
    return new Date(nowMs + DUEL_TURN_TIMEOUT_MS).toISOString();
}

export function createInitialMatchState(
    params: {
        matchId: string;
        host: DuelParticipant;
        guest: DuelParticipant;
        wager: number;
        pot?: number;
        firstTurn?: DuelRole;
        startHp?: number;
        nowMs?: number;
    },
    rng: () => number = Math.random
): ShotgunMatchState {
    const nowMs = params.nowMs ?? Date.now();
    const startHp = Math.max(1, Math.min(DUEL_MAX_HP, params.startHp ?? DUEL_START_HP));
    const roundNumber = 1;
    const shells = generateMagazine(roundNumber, rng);
    const { liveLeft, blankLeft } = countRemainingShells(shells, 0);
    const firstTurn: DuelRole = params.firstTurn ?? (rng() < 0.5 ? 'host' : 'guest');
    const hostItems = refillItems([], 2, rng);
    const guestItems = refillItems([], 2, rng);
    const firstName = firstTurn === 'host' ? params.host.username : params.guest.username;

    const startEvent: DuelLastEvent = {
        seq: 1,
        kind: 'start',
        reloadedLive: liveLeft,
        reloadedBlank: blankLeft,
        summary: `Loaded ${liveLeft} LIVE & ${blankLeft} BLANK. @${firstName} draws first!`
    };

    return {
        matchId: params.matchId,
        host: { ...params.host },
        guest: { ...params.guest },
        wager: Math.round(params.wager),
        pot: Math.round(params.pot ?? params.wager * 2),
        status: 'active',
        winnerRole: null,
        endReason: null,
        shells,
        shellIdx: 0,
        spentHistory: [],
        hostHp: startHp,
        guestHp: startHp,
        maxHp: DUEL_MAX_HP,
        turn: firstTurn,
        sawActive: false,
        cuffedRole: null,
        roundNumber,
        suddenDeath: computeSuddenDeath(startHp, startHp, roundNumber),
        hostItems,
        guestItems,
        version: 1,
        eventSeq: 1,
        turnExpiresAt: makeExpiryIso(nowMs),
        lastEvent: startEvent
    };
}

export function reloadChamber(
    state: ShotgunMatchState,
    rng: () => number = Math.random,
    nowMs = Date.now()
): ShotgunMatchState {
    const nextRound = state.roundNumber + 1;
    const nextShells = generateMagazine(nextRound, rng);
    const nextSuddenDeath = computeSuddenDeath(state.hostHp, state.guestHp, nextRound);
    return {
        ...state,
        roundNumber: nextRound,
        shells: nextShells,
        shellIdx: 0,
        spentHistory: [],
        sawActive: false,
        hostItems: refillItems(state.hostItems, 2, rng),
        guestItems: refillItems(state.guestItems, 2, rng),
        suddenDeath: nextSuddenDeath,
        turnExpiresAt: state.status === 'active' ? makeExpiryIso(nowMs) : null
    };
}

/**
 * Strips authoritative `shells` and `shellIdx` so clients can NEVER inspect chamber order.
 */
export function toPublicView(state: ShotgunMatchState): PublicShotgunView {
    const { liveLeft, blankLeft, shellsRemaining } = countRemainingShells(
        state.shells,
        state.shellIdx
    );
    const liveOddsPct = shellsRemaining > 0 ? Math.round((liveLeft / shellsRemaining) * 100) : 0;

    return {
        matchId: state.matchId,
        host: { ...state.host },
        guest: { ...state.guest },
        wager: state.wager,
        pot: state.pot,
        status: state.status,
        winnerRole: state.winnerRole,
        endReason: state.endReason,
        liveLeft,
        blankLeft,
        shellsRemaining,
        totalShells: state.shells.length,
        liveOddsPct,
        spentHistory: [...state.spentHistory],
        hostHp: state.hostHp,
        guestHp: state.guestHp,
        maxHp: state.maxHp,
        turn: state.turn,
        sawActive: state.sawActive,
        cuffedRole: state.cuffedRole,
        roundNumber: state.roundNumber,
        suddenDeath: state.suddenDeath,
        hostItems: [...state.hostItems],
        guestItems: [...state.guestItems],
        version: state.version,
        eventSeq: state.eventSeq,
        turnExpiresAt: state.turnExpiresAt,
        lastEvent: state.lastEvent ? { ...state.lastEvent } : null
    };
}

function removeOneItem(items: ShotgunItem[], target: ShotgunItem): ShotgunItem[] | null {
    const idx = items.indexOf(target);
    if (idx === -1) return null;
    const next = [...items];
    next.splice(idx, 1);
    return next;
}

export function applyDuelAction(
    state: ShotgunMatchState,
    actorRole: DuelRole,
    action: DuelActionKind,
    targetRole?: DuelRole,
    rng: () => number = Math.random,
    nowMs = Date.now()
): DuelActionResult {
    if (state.status !== 'active') {
        return { ok: false, error: 'Duel has already ended.' };
    }
    if (state.turn !== actorRole) {
        return { ok: false, error: 'It is not your turn.' };
    }

    const otherRole = otherDuelRole(actorRole);
    const actor = actorRole === 'host' ? state.host : state.guest;
    const actorItems = actorRole === 'host' ? state.hostItems : state.guestItems;
    const actorHp = actorRole === 'host' ? state.hostHp : state.guestHp;
    const nextVersion = state.version + 1;
    const nextSeq = state.eventSeq + 1;

    if (action === 'peek') {
        const consumed = removeOneItem(actorItems, 'peek');
        if (!consumed) return { ok: false, error: 'No Peek lens remaining.' };
        if (state.shellIdx >= state.shells.length) {
            return { ok: false, error: 'Chamber is empty.' };
        }
        const isLive = Boolean(state.shells[state.shellIdx]);
        const event: DuelLastEvent = {
            seq: nextSeq,
            kind: 'peek',
            actorRole,
            summary: `@${actor.username} secretly peeked at the chamber...`
        };
        const nextState: ShotgunMatchState = {
            ...state,
            hostItems: actorRole === 'host' ? consumed : [...state.hostItems],
            guestItems: actorRole === 'guest' ? consumed : [...state.guestItems],
            version: nextVersion,
            eventSeq: nextSeq,
            turnExpiresAt: makeExpiryIso(nowMs),
            lastEvent: event
        };
        return { ok: true, nextState, event, privatePeek: isLive, reloaded: false };
    }

    if (action === 'sake') {
        if (actorHp >= state.maxHp) {
            return { ok: false, error: 'Already at full HP.' };
        }
        const consumed = removeOneItem(actorItems, 'sake');
        if (!consumed) return { ok: false, error: 'No Sake remaining.' };
        const nextHostHp = actorRole === 'host' ? Math.min(state.maxHp, state.hostHp + 1) : state.hostHp;
        const nextGuestHp = actorRole === 'guest' ? Math.min(state.maxHp, state.guestHp + 1) : state.guestHp;
        const event: DuelLastEvent = {
            seq: nextSeq,
            kind: 'sake',
            actorRole,
            summary: `@${actor.username} drank Sake (+1 ❤️)!`
        };
        const nextState: ShotgunMatchState = {
            ...state,
            hostHp: nextHostHp,
            guestHp: nextGuestHp,
            hostItems: actorRole === 'host' ? consumed : [...state.hostItems],
            guestItems: actorRole === 'guest' ? consumed : [...state.guestItems],
            suddenDeath: computeSuddenDeath(nextHostHp, nextGuestHp, state.roundNumber),
            version: nextVersion,
            eventSeq: nextSeq,
            turnExpiresAt: makeExpiryIso(nowMs),
            lastEvent: event
        };
        return { ok: true, nextState, event, reloaded: false };
    }

    if (action === 'saw') {
        if (state.sawActive) {
            return { ok: false, error: 'Barrel is already sawed off for this shot.' };
        }
        const consumed = removeOneItem(actorItems, 'saw');
        if (!consumed) return { ok: false, error: 'No Saw remaining.' };
        const event: DuelLastEvent = {
            seq: nextSeq,
            kind: 'saw',
            actorRole,
            sawedOff: true,
            summary: `@${actor.username} SAWED OFF the barrel! Next LIVE shell deals 2 DMG!`
        };
        const nextState: ShotgunMatchState = {
            ...state,
            sawActive: true,
            hostItems: actorRole === 'host' ? consumed : [...state.hostItems],
            guestItems: actorRole === 'guest' ? consumed : [...state.guestItems],
            version: nextVersion,
            eventSeq: nextSeq,
            turnExpiresAt: makeExpiryIso(nowMs),
            lastEvent: event
        };
        return { ok: true, nextState, event, reloaded: false };
    }

    if (action === 'cuffs') {
        if (state.cuffedRole === otherRole) {
            return { ok: false, error: 'Opponent is already cuffed.' };
        }
        const consumed = removeOneItem(actorItems, 'cuffs');
        if (!consumed) return { ok: false, error: 'No Cuffs remaining.' };
        const target = otherRole === 'host' ? state.host : state.guest;
        const event: DuelLastEvent = {
            seq: nextSeq,
            kind: 'cuffs',
            actorRole,
            targetRole: otherRole,
            summary: `@${actor.username} cuffed @${target.username}! Their next turn is skipped.`
        };
        const nextState: ShotgunMatchState = {
            ...state,
            cuffedRole: otherRole,
            hostItems: actorRole === 'host' ? consumed : [...state.hostItems],
            guestItems: actorRole === 'guest' ? consumed : [...state.guestItems],
            version: nextVersion,
            eventSeq: nextSeq,
            turnExpiresAt: makeExpiryIso(nowMs),
            lastEvent: event
        };
        return { ok: true, nextState, event, reloaded: false };
    }

    if (action === 'fire') {
        if (targetRole !== 'host' && targetRole !== 'guest') {
            return { ok: false, error: 'Select a valid target.' };
        }
        if (state.shellIdx >= state.shells.length) {
            return { ok: false, error: 'Chamber is empty.' };
        }

        const isLive = Boolean(state.shells[state.shellIdx]);
        const wasSawedOff = state.sawActive;
        const damage = isLive ? (wasSawedOff ? 2 : 1) : 0;
        const nextShellIdx = state.shellIdx + 1;
        const nextSpentHistory: Array<'live' | 'blank'> = [
            ...state.spentHistory,
            isLive ? 'live' : 'blank'
        ];

        const nextHostHp =
            targetRole === 'host' ? Math.max(0, state.hostHp - damage) : state.hostHp;
        const nextGuestHp =
            targetRole === 'guest' ? Math.max(0, state.guestHp - damage) : state.guestHp;

        const targetName = targetRole === 'host' ? state.host.username : state.guest.username;
        const isSelfTarget = targetRole === actorRole;
        const isKo = nextHostHp <= 0 || nextGuestHp <= 0;

        let nextTurn: DuelRole = otherRole;
        let nextCuffedRole: DuelRole | null = state.cuffedRole;
        let keepTurn = false;
        let skippedCuffedRole: DuelRole | undefined;

        if (!isKo) {
            if (!isLive && isSelfTarget) {
                keepTurn = true;
                nextTurn = actorRole;
            } else if (state.cuffedRole === otherRole) {
                keepTurn = true;
                nextTurn = actorRole;
                nextCuffedRole = null;
                skippedCuffedRole = otherRole;
            }
        }

        const winnerRole: DuelRole | null = isKo
            ? nextHostHp <= 0
                ? 'guest'
                : 'host'
            : null;

        let summary: string;
        if (isLive) {
            const dmgTag = wasSawedOff ? '-2 ❤️ SAWED-OFF!' : '-1 ❤️';
            summary = isSelfTarget
                ? `💥 BOOM! @${actor.username} blasted themselves (${dmgTag})!`
                : `💥 BOOM! @${actor.username} hit @${targetName} (${dmgTag})!`;
            if (isKo) summary += ` K.O.!`;
            else if (skippedCuffedRole) summary += ` @${targetName} is cuffed — extra turn!`;
        } else {
            summary = isSelfTarget
                ? `💨 *click* BLANK! @${actor.username} keeps their turn!`
                : `💨 *click* BLANK on @${targetName}.`;
            if (skippedCuffedRole) {
                summary += ` @${targetName} is cuffed — extra turn!`;
            }
        }

        let nextState: ShotgunMatchState = {
            ...state,
            shellIdx: nextShellIdx,
            spentHistory: nextSpentHistory,
            hostHp: nextHostHp,
            guestHp: nextGuestHp,
            sawActive: false,
            cuffedRole: isKo ? null : nextCuffedRole,
            turn: isKo ? actorRole : nextTurn,
            status: isKo ? 'finished' : 'active',
            winnerRole,
            endReason: isKo ? 'ko' : null,
            suddenDeath: computeSuddenDeath(nextHostHp, nextGuestHp, state.roundNumber),
            version: nextVersion,
            eventSeq: nextSeq,
            turnExpiresAt: isKo ? null : makeExpiryIso(nowMs),
            lastEvent: null
        };

        let reloaded = false;
        let reloadedLive: number | undefined;
        let reloadedBlank: number | undefined;

        if (!isKo && nextShellIdx >= state.shells.length) {
            reloaded = true;
            nextState = reloadChamber(nextState, rng, nowMs);
            const counts = countRemainingShells(nextState.shells, 0);
            reloadedLive = counts.liveLeft;
            reloadedBlank = counts.blankLeft;
            summary += ` Reloading ${reloadedLive} LIVE / ${reloadedBlank} BLANK!`;
        }

        const event: DuelLastEvent = {
            seq: nextSeq,
            kind: 'shot',
            actorRole,
            targetRole,
            isLive,
            damage,
            sawedOff: wasSawedOff,
            keepTurn,
            skippedCuffedRole,
            reloadedLive,
            reloadedBlank,
            summary
        };

        nextState = {
            ...nextState,
            lastEvent: event
        };

        return { ok: true, nextState, event, reloaded };
    }

    return { ok: false, error: 'Unsupported action.' };
}

export function applyForfeitOrTimeout(
    state: ShotgunMatchState,
    loserRole: DuelRole,
    reason: 'forfeit' | 'timeout'
): ShotgunMatchState {
    if (state.status !== 'active') return state;
    const winnerRole = otherDuelRole(loserRole);
    const loser = loserRole === 'host' ? state.host : state.guest;
    const winner = winnerRole === 'host' ? state.host : state.guest;
    const nextSeq = state.eventSeq + 1;
    const event: DuelLastEvent = {
        seq: nextSeq,
        kind: reason,
        actorRole: loserRole,
        summary:
            reason === 'timeout'
                ? `⏱️ @${loser.username} ran out of time! @${winner.username} takes the pot!`
                : `🏳️ @${loser.username} forfeited! @${winner.username} takes the pot!`
    };
    return {
        ...state,
        status: 'finished',
        winnerRole,
        endReason: reason,
        sawActive: false,
        cuffedRole: null,
        version: state.version + 1,
        eventSeq: nextSeq,
        turnExpiresAt: null,
        lastEvent: event
    };
}

/**
 * Smart probability & item-combo AI for Solo mode (Shogun Bot plays as `guest`).
 */
export function chooseSoloBotAction(
    state: ShotgunMatchState,
    knownNextShell: boolean | null
): { action: DuelActionKind; targetRole?: DuelRole } {
    const items = state.guestItems;
    const { liveLeft, blankLeft, shellsRemaining } = countRemainingShells(
        state.shells,
        state.shellIdx
    );
    const pLive = shellsRemaining > 0 ? liveLeft / shellsRemaining : 0;

    // 1. Heal when wounded
    if (state.guestHp <= 2 && state.guestHp < state.maxHp && items.includes('sake')) {
        return { action: 'sake' };
    }

    // 2. Lock down opponent when enough shells remain to capitalize
    if (state.cuffedRole !== 'host' && items.includes('cuffs') && shellsRemaining >= 2) {
        return { action: 'cuffs' };
    }

    // 3. Peek when chamber is uncertain
    if (knownNextShell === null && liveLeft > 0 && blankLeft > 0 && items.includes('peek')) {
        return { action: 'peek' };
    }

    // 4. Saw off barrel when live is confirmed or strongly favored
    if (!state.sawActive && items.includes('saw') && (knownNextShell === true || pLive >= 0.65)) {
        return { action: 'saw' };
    }

    // 5. Act on confirmed intel
    if (knownNextShell === true) {
        return { action: 'fire', targetRole: 'host' };
    }
    if (knownNextShell === false) {
        return { action: 'fire', targetRole: 'guest' };
    }

    // 6. Probabilistic shot choice
    if (pLive >= 0.5) {
        return { action: 'fire', targetRole: 'host' };
    }
    return { action: 'fire', targetRole: 'guest' };
}
