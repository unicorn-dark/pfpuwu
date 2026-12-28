// src/lib/game/activities/miniGames.ts
/**
 * Collaborative activities, multi-genre Web Audio synthesizer (Ambient Forest, Classical, House, Electronic, Techno, Rave),
 * casino & nature sound effects, and Forest Social Game banks (Campfire Trivia/Icebreakers, Koi Pond Fishing, Picnic Gomoku).
 */

export { DiceDuelManager, type DiceSeat, type PlayerScore, type DiceGamePhase } from './diceDuel';
export { RouletteGameManager, ROULETTE_SECTORS, BETTABLE_ROULETTE_SECTORS, type RouletteSector } from './rouletteGame';

export type MusicGenre = 'Lo-Fi' | 'Synthwave' | 'House' | 'Techno' | 'DnB' | 'Chiptune' | 'Classical' | 'Ambient';

export interface DJTrack {
    id: number;
    genre: MusicGenre;
    title: string;
    artist: string;
    vibe: string;
    bpm: number;
    wave: OscillatorType;
    bassWave: OscillatorType;
    notes: number[];
    bassNotes: number[];
    chords?: number[][];
    drumPattern: 'none' | 'lofi_swing' | 'synthwave' | 'four_floor' | 'techno' | 'dnb_break' | 'chiptune';
    filterCutoff?: number;
    detuneCents?: number;
}

export const DJ_TRACKS: DJTrack[] = [
    // --- LO-FI CHILLHOP / JAZZ HOP ---
    {
        id: 1,
        genre: 'Lo-Fi',
        title: '☕ Midnight Tokyo Rain & Rhodes',
        artist: 'UwU Beats Collective',
        vibe: 'Warm Rhodes 9th Chords • Vinyl Boom-Bap',
        bpm: 84,
        wave: 'triangle',
        bassWave: 'sine',
        notes: [523.25, 0, 659.25, 587.33, 493.88, 0, 440.0, 392.0, 523.25, 587.33, 659.25, 0, 493.88, 440.0, 392.0, 0],
        bassNotes: [130.81, 130.81, 110.0, 110.0, 146.83, 146.83, 98.0, 98.0],
        chords: [
            [261.63, 329.63, 392.0, 493.88], // Cmaj7
            [220.0, 261.63, 329.63, 392.0],  // Am7
            [293.66, 349.23, 440.0, 523.25], // Dm7
            [196.0, 246.94, 293.66, 349.23]  // G7
        ],
        drumPattern: 'lofi_swing',
        filterCutoff: 1100
    },
    {
        id: 2,
        genre: 'Lo-Fi',
        title: '🌙 Rooftop Cassette Dreams',
        artist: 'Neko Vinyl',
        vibe: 'Mellow Jazz Guitar • Dusty Snare',
        bpm: 78,
        wave: 'sine',
        bassWave: 'triangle',
        notes: [440.0, 523.25, 0, 659.25, 587.33, 0, 523.25, 440.0, 392.0, 440.0, 523.25, 0, 392.0, 349.23, 329.63, 0],
        bassNotes: [146.83, 146.83, 196.0, 196.0, 130.81, 130.81, 110.0, 110.0],
        chords: [
            [293.66, 349.23, 440.0, 523.25],
            [196.0, 246.94, 329.63, 392.0],
            [261.63, 329.63, 392.0, 493.88],
            [220.0, 261.63, 329.63, 440.0]
        ],
        drumPattern: 'lofi_swing',
        filterCutoff: 950
    },

    // --- SYNTHWAVE / OUTRUN ---
    {
        id: 3,
        genre: 'Synthwave',
        title: '🌆 Miami 1986 Testarossa Sunset',
        artist: 'Kavinsky Cyber',
        vibe: 'Detuned Analog Brass • Gated 80s Snare',
        bpm: 108,
        wave: 'sawtooth',
        bassWave: 'sawtooth',
        notes: [440.0, 0, 523.25, 587.33, 659.25, 0, 587.33, 523.25, 493.88, 0, 440.0, 392.0, 440.0, 0, 329.63, 0],
        bassNotes: [110.0, 220.0, 110.0, 220.0, 87.31, 174.61, 130.81, 196.0],
        chords: [
            [220.0, 261.63, 329.63],
            [174.61, 220.0, 261.63],
            [261.63, 329.63, 392.0],
            [196.0, 246.94, 293.66]
        ],
        drumPattern: 'synthwave',
        filterCutoff: 2400,
        detuneCents: 14
    },
    {
        id: 4,
        genre: 'Synthwave',
        title: '🌌 Cyber Blade Runner 2049',
        artist: 'Vangelis Protocol',
        vibe: 'Wide CS-80 Lead • Rolling Arpeggio',
        bpm: 102,
        wave: 'sawtooth',
        bassWave: 'triangle',
        notes: [293.66, 349.23, 440.0, 587.33, 523.25, 440.0, 349.23, 293.66, 261.63, 329.63, 392.0, 523.25, 440.0, 392.0, 329.63, 261.63],
        bassNotes: [73.42, 146.83, 73.42, 146.83, 58.27, 116.54, 65.41, 130.81],
        drumPattern: 'synthwave',
        filterCutoff: 1900,
        detuneCents: 18
    },

    // --- HOUSE ---
    {
        id: 5,
        genre: 'House',
        title: '🏝️ Ibiza Terrace Deep Organ Groove',
        artist: 'Solomun UwU',
        vibe: 'M1 Organ Chords • 4x4 Club Kick',
        bpm: 124,
        wave: 'triangle',
        bassWave: 'sine',
        notes: [329.63, 0, 392.0, 493.88, 0, 587.33, 493.88, 392.0, 369.99, 0, 440.0, 523.25, 0, 440.0, 392.0, 329.63],
        bassNotes: [82.41, 82.41, 98.0, 110.0, 73.42, 73.42, 87.31, 98.0],
        chords: [
            [329.63, 392.0, 493.88],
            [293.66, 369.99, 440.0],
            [261.63, 329.63, 392.0],
            [293.66, 369.99, 440.0]
        ],
        drumPattern: 'four_floor',
        filterCutoff: 1800
    },
    {
        id: 6,
        genre: 'House',
        title: '🥂 French Touch Filter Disco',
        artist: 'Stardust 98',
        vibe: 'Funky Slap Bass • Sweeping Filter Chords',
        bpm: 126,
        wave: 'sawtooth',
        bassWave: 'triangle',
        notes: [440.0, 554.37, 659.25, 880.0, 0, 659.25, 554.37, 493.88, 587.33, 739.99, 659.25, 0, 587.33, 493.88, 440.0, 0],
        bassNotes: [110.0, 220.0, 146.83, 164.81, 98.0, 196.0, 146.83, 123.47],
        chords: [
            [440.0, 554.37, 659.25],
            [392.0, 493.88, 587.33],
            [369.99, 440.0, 554.37],
            [329.63, 415.3, 493.88]
        ],
        drumPattern: 'four_floor',
        filterCutoff: 2200,
        detuneCents: 8
    },

    // --- TECHNO ---
    {
        id: 7,
        genre: 'Techno',
        title: '🔊 Berghain 4AM Acid 303 Squelch',
        artist: 'Kobosil 303',
        vibe: 'Resonant TB-303 Acid Line • Dark Rumble',
        bpm: 136,
        wave: 'sawtooth',
        bassWave: 'square',
        notes: [146.83, 293.66, 155.56, 146.83, 220.0, 146.83, 311.13, 293.66, 146.83, 174.61, 293.66, 146.83, 220.0, 311.13, 293.66, 146.83],
        bassNotes: [73.42, 73.42, 73.42, 77.78, 73.42, 73.42, 73.42, 65.41],
        drumPattern: 'techno',
        filterCutoff: 2800
    },

    // --- JUNGLE / DRUM & BASS ---
    {
        id: 8,
        genre: 'DnB',
        title: '💿 1997 Liquid Jungle Breakbeat',
        artist: 'LTJ Bukem UwU',
        vibe: '166 BPM Amen Break • Deep Reese Sub & Pads',
        bpm: 164,
        wave: 'sine',
        bassWave: 'sawtooth',
        notes: [587.33, 0, 698.46, 880.0, 0, 783.99, 698.46, 587.33, 523.25, 0, 659.25, 783.99, 0, 659.25, 587.33, 0],
        bassNotes: [73.42, 73.42, 58.27, 58.27, 65.41, 65.41, 82.41, 82.41],
        chords: [
            [293.66, 349.23, 440.0, 523.25],
            [233.08, 293.66, 349.23, 440.0],
            [261.63, 329.63, 392.0, 493.88],
            [329.63, 392.0, 493.88, 587.33]
        ],
        drumPattern: 'dnb_break',
        filterCutoff: 1400,
        detuneCents: 12
    },

    // --- 8-BIT CHIPTUNE ---
    {
        id: 9,
        genre: 'Chiptune',
        title: '🕹️ Mega Boss Stage 1992 (8-Bit NES)',
        artist: ' Famitracker Hero',
        vibe: 'Fast Square Arpeggios • Triangle Bass',
        bpm: 144,
        wave: 'square',
        bassWave: 'triangle',
        notes: [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25, 587.33, 698.46, 880.0, 1174.66, 880.0, 698.46, 659.25, 783.99, 987.77, 1318.5],
        bassNotes: [130.81, 261.63, 146.83, 293.66, 164.81, 329.63, 196.0, 392.0],
        drumPattern: 'chiptune',
        filterCutoff: 4200
    },

    // --- CLASSICAL ---
    {
        id: 10,
        genre: 'Classical',
        title: '🎻 Vivaldi — Winter Allegro Chamber',
        artist: 'Venice Strings',
        vibe: 'Baroque Harpsichord & Cello Counterpoint',
        bpm: 116,
        wave: 'triangle',
        bassWave: 'sawtooth',
        notes: [698.46, 659.25, 698.46, 523.25, 440.0, 466.16, 523.25, 349.23, 523.25, 587.33, 622.25, 587.33, 523.25, 466.16, 440.0, 392.0],
        bassNotes: [174.61, 174.61, 130.81, 130.81, 116.54, 130.81, 174.61, 130.81],
        chords: [
            [349.23, 415.3, 523.25],
            [261.63, 329.63, 392.0],
            [233.08, 293.66, 349.23],
            [261.63, 329.63, 400.0]
        ],
        drumPattern: 'none',
        filterCutoff: 2200
    },

    // --- AMBIENT / WHISPERING WOODS ---
    {
        id: 11,
        genre: 'Ambient',
        title: '🌲 Whispering Pine Kalimba & Stream',
        artist: 'Forest Sanctuary',
        vibe: 'Pentatonic Kalimba Plucks • Warm Choir Pad',
        bpm: 72,
        wave: 'sine',
        bassWave: 'triangle',
        notes: [329.63, 392.0, 440.0, 523.25, 587.33, 523.25, 440.0, 392.0, 293.66, 349.23, 440.0, 523.25, 493.88, 440.0, 392.0, 329.63],
        bassNotes: [130.81, 164.81, 146.83, 196.0, 110.0, 146.83, 130.81, 164.81],
        chords: [
            [261.63, 329.63, 392.0],
            [220.0, 293.66, 349.23]
        ],
        drumPattern: 'none',
        filterCutoff: 1200
    },
    {
        id: 12,
        genre: 'Ambient',
        title: '🌸 Sakura Moonlight Harp',
        artist: 'Kyoto Garden',
        vibe: 'Crystal Harp Harmonics • Firefly Shimmer',
        bpm: 66,
        wave: 'triangle',
        bassWave: 'sine',
        notes: [523.25, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25, 440.0, 523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 440.0],
        bassNotes: [130.81, 130.81, 174.61, 174.61, 110.0, 110.0, 146.83, 196.0],
        drumPattern: 'none',
        filterCutoff: 1400
    }
];

export const RETRO_PALETTE_16 = [
    '#000000', '#808080', '#c0c0c0', '#ffffff',
    '#800000', '#ff0000', '#808000', '#ffff00',
    '#008000', '#00ff00', '#008080', '#00ffff',
    '#000080', '#0000ff', '#800080', '#ff00ff'
];

import { audioHub } from '$lib/game/audio/audioHub';

/**
 * Lightweight Casino & Nature SFX Engine (legacy music loop removed — superseded by ClubAudioEngine).
 * Shares the app-wide single AudioContext from AudioHub.
 */
export class RetroSynthesizer {
    private ctx: AudioContext | null = null;
    private isMuted = false;

    private initContext() {
        const shared = audioHub.getContext();
        if (shared) {
            this.ctx = shared;
        }
        audioHub.unlock();
    }

    private getSfxOut(): AudioNode | null {
        if (!this.ctx) return null;
        return audioHub.sfxBus || this.ctx.destination;
    }

    public playNatureChimeSfx() {
        this.initContext();
        if (this.isMuted || !this.ctx) return;

        try {
            const notes = [523.25, 659.25, 783.99, 1046.5];
            notes.forEach((freq, idx) => {
                const osc = this.ctx!.createOscillator();
                const gain = this.ctx!.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, this.ctx!.currentTime + idx * 0.09);

                gain.gain.setValueAtTime(0.05, this.ctx!.currentTime + idx * 0.09);
                gain.gain.exponentialRampToValueAtTime(0.0008, this.ctx!.currentTime + idx * 0.09 + 0.45);

                osc.connect(gain);
                gain.connect(this.getSfxOut() || this.ctx!.destination);
                osc.start(this.ctx!.currentTime + idx * 0.09);
                osc.stop(this.ctx!.currentTime + idx * 0.09 + 0.48);
            });
        } catch {}
    }

    public playDiceRollSfx() {
        this.initContext();
        if (this.isMuted || !this.ctx) return;

        try {
            for (let i = 0; i < 4; i++) {
                const osc = this.ctx.createOscillator();
                const gain = this.ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(220 + Math.random() * 320, this.ctx.currentTime + i * 0.04);

                gain.gain.setValueAtTime(0.08, this.ctx.currentTime + i * 0.04);
                gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + i * 0.04 + 0.06);

                osc.connect(gain);
                gain.connect(this.getSfxOut() || this.ctx.destination);
                osc.start(this.ctx.currentTime + i * 0.04);
                osc.stop(this.ctx.currentTime + i * 0.04 + 0.07);
            }
        } catch {}
    }

    public playChipSfx() {
        this.initContext();
        if (this.isMuted || !this.ctx) return;

        try {
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, this.ctx.currentTime);
            osc.frequency.setValueAtTime(1320, this.ctx.currentTime + 0.04);

            gain.gain.setValueAtTime(0.07, this.ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.12);

            osc.connect(gain);
            gain.connect(this.getSfxOut() || this.ctx.destination);
            osc.start();
            osc.stop(this.ctx.currentTime + 0.13);
        } catch {}
    }

    public playCardSfx() {
        this.initContext();
        if (this.isMuted || !this.ctx) return;

        try {
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(480, this.ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(180, this.ctx.currentTime + 0.06);

            gain.gain.setValueAtTime(0.08, this.ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.07);

            osc.connect(gain);
            gain.connect(this.getSfxOut() || this.ctx.destination);
            osc.start();
            osc.stop(this.ctx.currentTime + 0.08);
        } catch {}
    }

    public playWinFanfare() {
        this.initContext();
        if (this.isMuted || !this.ctx) return;

        try {
            const notes = [523.25, 659.25, 783.99, 1046.5];
            notes.forEach((freq, idx) => {
                const osc = this.ctx!.createOscillator();
                const gain = this.ctx!.createGain();
                osc.type = 'square';
                osc.frequency.setValueAtTime(freq, this.ctx!.currentTime + idx * 0.11);

                gain.gain.setValueAtTime(0.09, this.ctx!.currentTime + idx * 0.11);
                gain.gain.exponentialRampToValueAtTime(0.001, this.ctx!.currentTime + idx * 0.11 + 0.32);

                osc.connect(gain);
                gain.connect(this.getSfxOut() || this.ctx!.destination);
                osc.start(this.ctx!.currentTime + idx * 0.11);
                osc.stop(this.ctx!.currentTime + idx * 0.11 + 0.35);
            });
        } catch {}
    }

    public stop() {}
}
