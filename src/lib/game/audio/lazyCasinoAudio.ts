// src/lib/game/audio/lazyCasinoAudio.ts
/**
 * S7: Lightweight lazy proxy for `casinoAudio.ts` (~19.6 KB src / ~4.5 KB gz).
 * Preloaded on first Casino table or Park station open so World entry avoids pulling
 * procedural table/station SFX until the player interacts with a game station.
 */

type CasinoAudioEngine = typeof import('./casinoAudio').casinoAudio;

let realAudio: CasinoAudioEngine | null = null;
let loadingPromise: Promise<CasinoAudioEngine> | null = null;

function loadCasinoAudio(): Promise<CasinoAudioEngine> {
    if (realAudio) return Promise.resolve(realAudio);
    if (!loadingPromise) {
        loadingPromise = import('./casinoAudio')
            .then((mod) => {
                realAudio = mod.casinoAudio;
                return realAudio;
            })
            .catch((err) => {
                loadingPromise = null;
                throw err;
            });
    }
    return loadingPromise;
}

function invoke(fn: (a: CasinoAudioEngine) => void): void {
    if (realAudio) {
        fn(realAudio);
    } else {
        void loadCasinoAudio().then(fn);
    }
}

export const lazyCasinoAudio = {
    preload(): void {
        void loadCasinoAudio();
    },
    playChipClack(count = 1): void {
        invoke((a) => a.playChipClack(count));
    },
    playCardDeal(): void {
        invoke((a) => a.playCardDeal());
    },
    playCardFlip(): void {
        invoke((a) => a.playCardFlip());
    },
    playRocketIgnition(): void {
        invoke((a) => a.playRocketIgnition());
    },
    playRocketExplosion(): void {
        invoke((a) => a.playRocketExplosion());
    },
    playRocketClimbPulse(mult: number): void {
        invoke((a) => a.playRocketClimbPulse(mult));
    },
    playCashoutChime(): void {
        invoke((a) => a.playCashoutChime());
    },
    playWinFanfare(tier: 'small' | 'big' | 'jackpot' = 'big'): void {
        invoke((a) => a.playWinFanfare(tier));
    },
    playLanternRelease(tier: 'paper' | 'gold' | 'aurora' = 'paper'): void {
        invoke((a) => a.playLanternRelease(tier));
    },
    playGomokuStone(): void {
        invoke((a) => a.playGomokuStone());
    }
};
