// src/lib/components/os/park/parkTypes.ts
export type ParkStationId = 'wishes' | 'debates' | 'dojo' | 'derby';

export type ParkMood = 'idle' | 'active' | 'tension' | 'win' | 'loss';

export interface ParkStationMeta {
	id: ParkStationId;
	icon: string;
	shortName: string;
	title: string;
	badge: string;
}

export const PARK_STATIONS: ParkStationMeta[] = [
	{
		id: 'wishes',
		icon: '🏮',
		shortName: 'Wishes',
		title: 'SKY WISH SHRINE',
		badge: '24H WISHES • IMPERIAL GOLD • TIP AUTHORS'
	},
	{
		id: 'debates',
		icon: '🔥',
		shortName: 'Hot Takes',
		title: 'BONFIRE HOT-TAKE ARENA',
		badge: '24H DEBATES • $UWU CONVICTION • ROASTS'
	},
	{
		id: 'dojo',
		icon: '⚔️',
		shortName: 'Dojo',
		title: 'SAKURA DUEL DOJO',
		badge: 'SAMURAI REVOLVER • SPEED GOMOKU 11×11'
	},
	{
		id: 'derby',
		icon: '🏁',
		shortName: 'Koi Derby',
		title: 'MIDNIGHT KOI DERBY',
		badge: '6-KOI LIVE RACES • UP TO 20× ODDS'
	}
];

export const PARK_FX_CONTEXT_KEY = Symbol('park-fx-context');

export interface ParkFxContext {
	triggerWinFx: (tier: 'small' | 'big' | 'jackpot', payout: number, headline?: string) => void;
	triggerLossFx: (headline?: string) => void;
	triggerSakuraPetals: (burst?: number) => void;
	triggerShake: (intensity?: number) => void;
	setMood: (mood: ParkMood) => void;
}
