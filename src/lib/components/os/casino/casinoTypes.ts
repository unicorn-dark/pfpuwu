// src/lib/components/os/casino/casinoTypes.ts
export type CasinoGameId = 'crash' | 'slots' | 'roulette' | 'blackjack' | 'mines' | 'dice';

export type CasinoMood = 'idle' | 'active' | 'tension' | 'win' | 'jackpot' | 'loss';

export interface CasinoTableMeta {
	id: CasinoGameId;
	icon: string;
	shortName: string;
	title: string;
	badge: string;
}

export const CASINO_TABLES: CasinoTableMeta[] = [
	{
		id: 'crash',
		icon: '🚀',
		shortName: 'Crash',
		title: 'ROCKET CRASH',
		badge: 'UP TO 50.00× • LIVE BAILOUT'
	},
	{
		id: 'slots',
		icon: '🎰',
		shortName: 'Slots',
		title: 'GOLDEN UWU SLOTS',
		badge: '60× JACKPOT • 1.6× PAIR'
	},
	{
		id: 'roulette',
		icon: '🎡',
		shortName: 'Roulette',
		title: 'MEME ROULETTE',
		badge: '25× WHEEL • LIVE ODDS'
	},
	{
		id: 'blackjack',
		icon: '🃏',
		shortName: '21',
		title: 'CYBER BLACKJACK 21',
		badge: 'BLACKJACK PAYS 2.2×'
	},
	{
		id: 'mines',
		icon: '💣',
		shortName: 'Mines',
		title: 'CYBER MINES 5×5',
		badge: 'UP TO 250× VAULT'
	},
	{
		id: 'dice',
		icon: '🎲',
		shortName: 'Craps',
		title: 'CRAPS DICE DUEL',
		badge: 'SOLO HOUSE OR 4P PVP'
	}
];

export const CASINO_FX_CONTEXT_KEY = Symbol('casino-fx-context');

export interface CasinoFxContext {
	triggerWinFx: (tier: 'small' | 'big' | 'jackpot', payout: number, headline?: string) => void;
	triggerLossFx: (headline?: string) => void;
	triggerShake: (intensity?: number) => void;
	setMood: (mood: CasinoMood) => void;
}
