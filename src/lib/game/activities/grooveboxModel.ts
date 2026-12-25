// src/lib/game/activities/grooveboxModel.ts
/**
 * Pure, zero-dependency data model, 8 factory presets, Euclidean pattern mutator,
 * compact < 400-byte Base64URL wire codec, defensive sanitizer, share codes,
 * and 4-slot localStorage persistence for the PO-98 Pocket Synth / Drum Machine.
 */

export const GROOVEBOX_STEPS_PER_BANK = 16;
export const GROOVEBOX_BANKS = 2;
export const GROOVEBOX_TOTAL_STEPS = GROOVEBOX_STEPS_PER_BANK * GROOVEBOX_BANKS; // 32
export const GROOVEBOX_MIN_BPM = 70;
export const GROOVEBOX_MAX_BPM = 165;
export const GROOVEBOX_SLOTS_COUNT = 4;
export const GROOVEBOX_SLOTS_STORAGE_KEY = 'pfpuwu_po98_slots_v1';

export const GROOVEBOX_DRUM_TRACKS = ['bd', 'sd', 'hh', 'cp'] as const;
export const GROOVEBOX_TRACKS = ['bd', 'sd', 'hh', 'cp', 'bass', 'lead'] as const;

export type GrooveboxDrumTrackId = (typeof GROOVEBOX_DRUM_TRACKS)[number];
export type GrooveboxTrackId = (typeof GROOVEBOX_TRACKS)[number];
export type GrooveboxChainMode = 'A' | 'B' | 'AB';
export type GrooveboxPunchFxId = 'stutter' | 'dive' | 'echo' | 'break';

export type GrooveboxKitId = 'club909' | 'acid303' | 'phonk808' | 'chip8bit' | 'lofi';

export interface GrooveboxKitDef {
    id: GrooveboxKitId;
    label: string;
    short: string;
    accent: string;
}

export const GROOVEBOX_KITS: readonly GrooveboxKitDef[] = [
    { id: 'club909', label: 'Club 909', short: '909', accent: '#00e5ff' },
    { id: 'acid303', label: 'Acid 303', short: '303', accent: '#a3e635' },
    { id: 'phonk808', label: 'Phonk 808', short: '808', accent: '#f43f5e' },
    { id: 'chip8bit', label: 'Chip 8-Bit', short: '8BT', accent: '#fbbf24' },
    { id: 'lofi', label: 'Tokyo Lo-Fi', short: 'LFI', accent: '#c084fc' }
] as const;

export type GrooveboxScaleId = 0 | 1 | 2 | 3 | 4;

export interface GrooveboxScaleDef {
    id: GrooveboxScaleId;
    name: string;
    short: string;
    rootMidi: number; // Base MIDI note for bass degree 0
    intervals: readonly number[]; // Semitone offsets within one octave
}

export const GROOVEBOX_SCALES: readonly GrooveboxScaleDef[] = [
    { id: 0, name: 'A Minor Pentatonic', short: 'Am5', rootMidi: 45, intervals: [0, 3, 5, 7, 10] },
    { id: 1, name: 'C Minor', short: 'Cm', rootMidi: 36, intervals: [0, 2, 3, 5, 7, 8, 10] },
    { id: 2, name: 'F# Phrygian', short: 'F#P', rootMidi: 42, intervals: [0, 1, 3, 5, 7, 8, 10] },
    { id: 3, name: 'D Dorian', short: 'Dd', rootMidi: 38, intervals: [0, 2, 3, 5, 7, 9, 10] },
    { id: 4, name: 'E Minor', short: 'Em', rootMidi: 40, intervals: [0, 2, 3, 5, 7, 8, 10] }
] as const;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const GROOVEBOX_CHAIN_MODES: readonly GrooveboxChainMode[] = ['A', 'B', 'AB'] as const;

export const GROOVEBOX_PUNCH_FX: readonly {
    id: GrooveboxPunchFxId;
    label: string;
    short: string;
    color: string;
}[] = [
    { id: 'stutter', label: 'Stutter 1/32', short: 'STUT', color: '#00e5ff' },
    { id: 'dive', label: 'LPF Dive', short: 'DIVE', color: '#ff00aa' },
    { id: 'echo', label: 'Dub Echo', short: 'ECHO', color: '#a3e635' },
    { id: 'break', label: 'Drop Break', short: 'BREAK', color: '#fbbf24' }
] as const;

/** 0 = off, 1 = normal hit (CH for hi-hat), 2 = accent hit (OH for hi-hat). */
export type DrumStepVal = 0 | 1 | 2;

export interface MelodicStep {
    on: boolean;
    degree: number; // 0..14 within active scale
    accent: boolean;
    slide: boolean;
}

export interface GrooveboxKnobs {
    cutoff: number; // 0..100
    reso: number; // 0..100
    decay: number; // 0..100
    swing: number; // 0..100
}

export interface GrooveboxPattern {
    presetId: string;
    name: string;
    bpm: number;
    kit: GrooveboxKitId;
    scaleId: GrooveboxScaleId;
    chainMode: GrooveboxChainMode;
    muteMask: number; // 6-bit mask matching GROOVEBOX_TRACKS order
    knobs: GrooveboxKnobs;
    drums: Record<GrooveboxDrumTrackId, DrumStepVal[]>;
    bass: MelodicStep[];
    lead: MelodicStep[];
}

export interface GrooveboxWireSnapshot {
    v: 1;
    p: string;
    bpm: number;
    k: number;
    sc: number;
    ch: number;
    m: number;
    kn: [number, number, number, number];
    d: string;
    b: string;
    l: string;
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < B64URL.length; i++) {
    B64URL_REV[B64URL.charCodeAt(i)] = i;
}

const MAX_DEGREE = 14;
const DRUM_WIRE_LEN = 43; // ceil((4 * 32 * 2) / 6) = ceil(256 / 6) = 43
const MEL_WIRE_LEN = 32; // 32 * 6 bits = 32 chars

function clampInt(val: number, min: number, max: number): number {
    if (!Number.isFinite(val)) return min;
    return Math.max(min, Math.min(max, Math.round(val)));
}

export function scaleDegreeToMidi(scaleId: GrooveboxScaleId, degree: number, octaveOffset = 0): number {
    const scale = GROOVEBOX_SCALES[scaleId] ?? GROOVEBOX_SCALES[0];
    const safeDeg = clampInt(degree, 0, MAX_DEGREE);
    const len = scale.intervals.length;
    const oct = Math.floor(safeDeg / len);
    const idx = safeDeg % len;
    return scale.rootMidi + (oct + octaveOffset) * 12 + scale.intervals[idx];
}

export function scaleDegreeToFreq(scaleId: GrooveboxScaleId, degree: number, octaveOffset = 0): number {
    const midi = scaleDegreeToMidi(scaleId, degree, octaveOffset);
    return 440 * Math.pow(2, (midi - 69) / 12);
}

export function scaleDegreeToNoteName(scaleId: GrooveboxScaleId, degree: number, octaveOffset = 0): string {
    const midi = scaleDegreeToMidi(scaleId, degree, octaveOffset);
    const name = NOTE_NAMES[((midi % 12) + 12) % 12];
    const oct = Math.floor(midi / 12) - 1;
    return `${name}${oct}`;
}

export function getKitIndex(kit: GrooveboxKitId): number {
    const idx = GROOVEBOX_KITS.findIndex((k) => k.id === kit);
    return idx >= 0 ? idx : 0;
}

export function getKitByIndex(index: number): GrooveboxKitId {
    return GROOVEBOX_KITS[clampInt(index, 0, GROOVEBOX_KITS.length - 1)].id;
}

export function getChainIndex(mode: GrooveboxChainMode): number {
    const idx = GROOVEBOX_CHAIN_MODES.indexOf(mode);
    return idx >= 0 ? idx : 2;
}

export function getChainByIndex(index: number): GrooveboxChainMode {
    return GROOVEBOX_CHAIN_MODES[clampInt(index, 0, GROOVEBOX_CHAIN_MODES.length - 1)];
}

export function getTrackBit(trackId: GrooveboxTrackId): number {
    const idx = GROOVEBOX_TRACKS.indexOf(trackId);
    return idx >= 0 ? 1 << idx : 0;
}

export function isTrackMuted(muteMask: number, trackId: GrooveboxTrackId): boolean {
    return (muteMask & getTrackBit(trackId)) !== 0;
}

export function toggleTrackMute(pat: GrooveboxPattern, trackId: GrooveboxTrackId): GrooveboxPattern {
    return {
        ...pat,
        muteMask: (pat.muteMask ^ getTrackBit(trackId)) & 0x3f
    };
}

function emptyDrumRow(): DrumStepVal[] {
    return Array.from({ length: GROOVEBOX_TOTAL_STEPS }, () => 0 as DrumStepVal);
}

function restStep(): MelodicStep {
    return { on: false, degree: 0, accent: false, slide: false };
}

function parseDrumBar(str: string): DrumStepVal[] {
    const out: DrumStepVal[] = [];
    for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
        const ch = str[i] ?? '.';
        if (ch === 'X' || ch === '2' || ch === 'o' || ch === 'O') out.push(2);
        else if (ch === 'x' || ch === '1') out.push(1);
        else out.push(0);
    }
    return out;
}

function parseDrums(barA: string, barB: string): DrumStepVal[] {
    return [...parseDrumBar(barA), ...parseDrumBar(barB)];
}

type MelSpec = Array<number | [number, string] | null>;

function parseMelBar(spec: MelSpec): MelodicStep[] {
    const out: MelodicStep[] = [];
    for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
        const item = spec[i] ?? null;
        if (item === null) {
            out.push(restStep());
        } else if (typeof item === 'number') {
            out.push({
                on: true,
                degree: clampInt(item, 0, MAX_DEGREE),
                accent: false,
                slide: false
            });
        } else {
            const flags = item[1];
            out.push({
                on: true,
                degree: clampInt(item[0], 0, MAX_DEGREE),
                accent: flags.includes('a'),
                slide: flags.includes('s')
            });
        }
    }
    return out;
}

function parseMel(barA: MelSpec, barB: MelSpec): MelodicStep[] {
    return [...parseMelBar(barA), ...parseMelBar(barB)];
}

const _ = null;

/** 8 curated 2-bar (A/B) factory presets with distinct Bank A groove & Bank B turnaround. */
export const GROOVEBOX_PRESETS: readonly GrooveboxPattern[] = [
    {
        presetId: 'berlin_acid',
        name: 'Berlin Acid 303',
        bpm: 132,
        kit: 'acid303',
        scaleId: 2, // F# Phrygian
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 48, reso: 76, decay: 58, swing: 12 },
        drums: {
            bd: parseDrums('X...X...X...X...', 'X...X...X...X.x.'),
            sd: parseDrums('....x.......x...', '....x.......x.xX'),
            hh: parseDrums('x.X.x.X.x.X.x.X.', 'x.X.x.X.x.X.xxX.'),
            cp: parseDrums('....x.......x...', '....x.......x..x')
        },
        bass: parseMel(
            [[0, 'a'], _, [7, 's'], 0, _, [1, 'a'], _, [0, 's'], [7, 'a'], _, 3, _, [1, 's'], 0, _, [0, 'a']],
            [[0, 'a'], _, [7, 's'], 0, [8, 'a'], _, [7, 's'], 3, [1, 'a'], _, [0, 's'], 7, [1, 'a'], [3, 's'], [7, 'a'], _]
        ),
        lead: parseMel(
            [_, _, 7, _, _, _, 8, _, _, _, 7, _, _, 5, _, _],
            [_, _, 7, _, _, [10, 'a'], _, _, 8, _, 7, _, [5, 's'], 3, _, _]
        )
    },
    {
        presetId: 'ibiza_house',
        name: 'Ibiza Deep House',
        bpm: 124,
        kit: 'club909',
        scaleId: 3, // D Dorian
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 62, reso: 34, decay: 64, swing: 24 },
        drums: {
            bd: parseDrums('X...X...X...X...', 'X...X...X...X.X.'),
            sd: parseDrums('................', '..............x.'),
            hh: parseDrums('..X...X...X...X.', '..X.x.X...X.x.X.'),
            cp: parseDrums('....X.......X...', '....X.......X..x')
        },
        bass: parseMel(
            [[0, 'a'], _, _, 0, _, _, 2, _, [4, 'a'], _, _, 2, _, _, 3, _],
            [[0, 'a'], _, _, 0, _, _, [5, 's'], 4, _, _, 2, _, [3, 's'], 4, _, _]
        ),
        lead: parseMel(
            [_, _, 7, _, _, 9, _, 7, _, _, 11, _, _, 9, _, _],
            [_, _, 7, _, _, 9, _, [12, 'a'], _, _, 11, _, 9, _, [7, 's'], _]
        )
    },
    {
        presetId: 'po12_electro',
        name: 'PO-12 Electro',
        bpm: 128,
        kit: 'club909',
        scaleId: 4, // E Minor
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 66, reso: 48, decay: 46, swing: 8 },
        drums: {
            bd: parseDrums('X..x..X...X..x..', 'X..x..X...X.x.X.'),
            sd: parseDrums('....X.......X...', '....X..x....X.xx'),
            hh: parseDrums('x.x.x.X.x.x.x.X.', 'xxx.x.X.x.x.x.XX'),
            cp: parseDrums('....x.......X...', '....x...x...X..x')
        },
        bass: parseMel(
            [[0, 'a'], _, 0, [7, 'a'], _, 0, _, 5, [0, 'a'], _, 0, [3, 's'], _, 5, _, 2],
            [[0, 'a'], _, 0, [7, 'a'], _, [8, 's'], 7, 5, [3, 'a'], _, 2, _, 0, [7, 'a'], _, _]
        ),
        lead: parseMel(
            [7, _, _, 10, _, _, 9, _, 7, _, _, 4, _, _, 5, _],
            [7, _, 9, _, [11, 'a'], _, 10, _, 9, _, 7, _, [4, 's'], 2, _, _]
        )
    },
    {
        presetId: 'tokyo_lofi',
        name: 'Tokyo Lo-Fi Swing',
        bpm: 86,
        kit: 'lofi',
        scaleId: 1, // C Minor
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 42, reso: 22, decay: 72, swing: 58 },
        drums: {
            bd: parseDrums('X.....x...X.....', 'X.....x..xX...x.'),
            sd: parseDrums('....X.......X...', '....X..x....X..x'),
            hh: parseDrums('x.x.x.x.x.X.x.x.', 'x.x.X.x.x.x.x.X.'),
            cp: parseDrums('............x...', '....x.......x...')
        },
        bass: parseMel(
            [[0, 'a'], _, _, _, 4, _, _, 3, [2, 's'], _, _, _, 5, _, 4, _],
            [[0, 'a'], _, _, 2, [4, 's'], _, _, _, 3, _, 2, _, [6, 's'], _, 5, _]
        ),
        lead: parseMel(
            [_, 9, _, 11, _, _, 12, _, _, 11, _, 9, _, 7, _, _],
            [_, 9, _, 11, _, [14, 's'], _, 12, _, 11, _, 9, [7, 's'], _, 5, _]
        )
    },
    {
        presetId: 'liquid_jungle',
        name: '164 Liquid Jungle',
        bpm: 164,
        kit: 'club909',
        scaleId: 3, // D Dorian
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 70, reso: 30, decay: 52, swing: 10 },
        drums: {
            bd: parseDrums('X.........X.....', 'X.......x.X..x..'),
            sd: parseDrums('....X..x.x..X..x', '....X..x.x..Xxxx'),
            hh: parseDrums('x.x.x.x.x.x.x.X.', 'x.x.X.x.x.x.x.XX'),
            cp: parseDrums('....x.......x...', '....x.......x.x.')
        },
        bass: parseMel(
            [[0, 'a'], _, _, _, _, _, [2, 's'], _, [4, 'a'], _, _, _, 5, _, 4, _],
            [[0, 'a'], _, _, _, 3, _, [4, 's'], _, [7, 'a'], _, _, 5, [4, 's'], _, 2, _]
        ),
        lead: parseMel(
            [7, _, _, 11, _, _, 9, _, _, _, 7, _, 11, _, 12, _],
            [7, _, 9, _, 11, _, [14, 'a'], _, 12, _, 11, _, 9, _, [7, 's'], _]
        )
    },
    {
        presetId: 'outrun_wave',
        name: 'Outrun Synthwave',
        bpm: 112,
        kit: 'phonk808',
        scaleId: 0, // A Minor Pentatonic
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 58, reso: 42, decay: 68, swing: 6 },
        drums: {
            bd: parseDrums('X...X...X...X...', 'X...X...X..xX...'),
            sd: parseDrums('....X.......X...', '....X.......X.x.'),
            hh: parseDrums('x.x.x.x.x.x.x.x.', 'x.x.x.x.x.x.x.X.'),
            cp: parseDrums('..x...x...x...x.', '..x.x.x...x.x.x.') // 808 Cowbell in phonk808 kit!
        },
        bass: parseMel(
            [0, 0, 5, 0, 0, 0, 5, 0, 2, 2, 7, 2, 3, 3, 8, 3],
            [0, 0, 5, 0, [7, 'a'], 0, 5, 0, 4, 4, 9, 4, 3, 3, [7, 's'], 2]
        ),
        lead: parseMel(
            [[5, 'a'], _, _, 7, _, _, 9, _, [10, 'a'], _, _, 9, _, 7, _, _],
            [[5, 'a'], _, 7, _, [9, 's'], _, 12, _, [10, 'a'], _, 9, _, [7, 's'], _, 5, _]
        )
    },
    {
        presetId: 'boss_rave',
        name: '8-Bit Boss Rave',
        bpm: 146,
        kit: 'chip8bit',
        scaleId: 4, // E Minor
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 82, reso: 54, decay: 40, swing: 0 },
        drums: {
            bd: parseDrums('X...X...X...X.x.', 'X...X.x.X...X.XX'),
            sd: parseDrums('..x.X..x..x.X..x', '..x.X..x..x.XXXX'),
            hh: parseDrums('xxxxxxxxxxxxxxxx', 'xxxXxxxXxxxXxxxX'),
            cp: parseDrums('....X.......X...', '....X...X...X.X.')
        },
        bass: parseMel(
            [[0, 'a'], 7, 0, 7, [2, 'a'], 7, 2, 7, [3, 'a'], 7, 3, 7, [5, 'a'], 7, [4, 's'], 2],
            [[0, 'a'], 7, 0, 7, [4, 'a'], 9, 4, 9, [5, 'a'], 10, 5, 10, [7, 'a'], 5, 4, [2, 'a']]
        ),
        lead: parseMel(
            [7, 10, 14, _, 12, 10, 7, _, 9, 12, 14, _, [11, 'a'], 9, 7, _],
            [7, 10, 14, 12, [14, 'a'], _, 12, 10, 9, 11, 14, 12, [11, 'a'], 9, [7, 's'], _]
        )
    },
    {
        presetId: 'dub_minimal',
        name: 'Dub Minimal',
        bpm: 120,
        kit: 'acid303',
        scaleId: 1, // C Minor
        chainMode: 'AB',
        muteMask: 0,
        knobs: { cutoff: 38, reso: 56, decay: 76, swing: 32 },
        drums: {
            bd: parseDrums('X...X...X...X...', 'X...X...X...X...'),
            sd: parseDrums('......x.........', '......x.......x.'),
            hh: parseDrums('..x...X...x...X.', '..x.x.X...x...X.'),
            cp: parseDrums('..........x.....', '....x.....x..x..')
        },
        bass: parseMel(
            [[0, 'a'], _, _, [0, 's'], _, _, 4, _, _, _, [2, 's'], _, 0, _, _, _],
            [[0, 'a'], _, _, 0, _, _, [5, 's'], 4, _, _, 2, _, [0, 's'], _, 7, _]
        ),
        lead: parseMel(
            [_, _, _, _, 7, _, _, _, _, _, _, 10, _, _, _, _],
            [_, _, 9, _, _, _, 7, _, _, _, _, _, [12, 'a'], _, _, _]
        )
    }
];

export function clonePattern(pat: GrooveboxPattern): GrooveboxPattern {
    return {
        presetId: pat.presetId,
        name: pat.name,
        bpm: pat.bpm,
        kit: pat.kit,
        scaleId: pat.scaleId,
        chainMode: pat.chainMode,
        muteMask: pat.muteMask,
        knobs: { ...pat.knobs },
        drums: {
            bd: [...pat.drums.bd],
            sd: [...pat.drums.sd],
            hh: [...pat.drums.hh],
            cp: [...pat.drums.cp]
        },
        bass: pat.bass.map((s) => ({ ...s })),
        lead: pat.lead.map((s) => ({ ...s }))
    };
}

export function getGrooveboxPreset(presetId?: string): GrooveboxPattern {
    const found = GROOVEBOX_PRESETS.find((p) => p.presetId === presetId) ?? GROOVEBOX_PRESETS[0];
    return clonePattern(found);
}

export function cycleDrumStep(
    pat: GrooveboxPattern,
    trackId: GrooveboxDrumTrackId,
    stepIdx: number
): GrooveboxPattern {
    if (stepIdx < 0 || stepIdx >= GROOVEBOX_TOTAL_STEPS) return pat;
    const nextRow = [...pat.drums[trackId]];
    nextRow[stepIdx] = (((nextRow[stepIdx] ?? 0) + 1) % 3) as DrumStepVal;
    return {
        ...pat,
        drums: {
            ...pat.drums,
            [trackId]: nextRow
        }
    };
}

export function setDrumStep(
    pat: GrooveboxPattern,
    trackId: GrooveboxDrumTrackId,
    stepIdx: number,
    val: DrumStepVal
): GrooveboxPattern {
    if (stepIdx < 0 || stepIdx >= GROOVEBOX_TOTAL_STEPS) return pat;
    const nextRow = [...pat.drums[trackId]];
    nextRow[stepIdx] = val;
    return {
        ...pat,
        drums: {
            ...pat.drums,
            [trackId]: nextRow
        }
    };
}

export function toggleMelodicStep(
    pat: GrooveboxPattern,
    trackId: 'bass' | 'lead',
    stepIdx: number,
    defaultDegree = 0
): GrooveboxPattern {
    if (stepIdx < 0 || stepIdx >= GROOVEBOX_TOTAL_STEPS) return pat;
    const next = pat[trackId].map((s, i) =>
        i === stepIdx
            ? s.on
                ? { ...s, on: false, accent: false, slide: false }
                : { ...s, on: true, degree: s.degree || defaultDegree }
            : s
    );
    return { ...pat, [trackId]: next };
}

export function setMelodicStep(
    pat: GrooveboxPattern,
    trackId: 'bass' | 'lead',
    stepIdx: number,
    patch: Partial<MelodicStep>
): GrooveboxPattern {
    if (stepIdx < 0 || stepIdx >= GROOVEBOX_TOTAL_STEPS) return pat;
    const next = pat[trackId].map((s, i) => {
        if (i !== stepIdx) return s;
        return {
            on: patch.on ?? s.on,
            degree: clampInt(patch.degree ?? s.degree, 0, MAX_DEGREE),
            accent: patch.accent ?? s.accent,
            slide: patch.slide ?? s.slide
        };
    });
    return { ...pat, [trackId]: next };
}

export function clearBank(pat: GrooveboxPattern, bank: 0 | 1): GrooveboxPattern {
    const start = bank * GROOVEBOX_STEPS_PER_BANK;
    const end = start + GROOVEBOX_STEPS_PER_BANK;
    const next = clonePattern(pat);
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        for (let i = start; i < end; i++) next.drums[tr][i] = 0;
    }
    for (let i = start; i < end; i++) {
        next.bass[i] = restStep();
        next.lead[i] = restStep();
    }
    return next;
}

export function copyBankAToB(pat: GrooveboxPattern): GrooveboxPattern {
    const next = clonePattern(pat);
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
            next.drums[tr][i + GROOVEBOX_STEPS_PER_BANK] = next.drums[tr][i];
        }
    }
    for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
        next.bass[i + GROOVEBOX_STEPS_PER_BANK] = { ...next.bass[i] };
        next.lead[i + GROOVEBOX_STEPS_PER_BANK] = { ...next.lead[i] };
    }
    return next;
}

/** Deterministic Mulberry32 PRNG for reproducible tests and musical mutations. */
function makeRng(seed?: number): () => number {
    if (seed === undefined || !Number.isFinite(seed)) return Math.random;
    let t = seed >>> 0;
    return () => {
        t = (t + 0x6d2b79f5) >>> 0;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}

/** Bjorklund-style Euclidean pulse generator distributed across `steps`. */
function euclidean(steps: number, pulses: number, rotation = 0): boolean[] {
    const out = new Array<boolean>(steps).fill(false);
    const p = Math.max(0, Math.min(steps, Math.round(pulses)));
    if (p === 0) return out;
    for (let i = 0; i < steps; i++) {
        const hit = Math.floor((i * p) / steps) !== Math.floor(((i - 1) * p) / steps);
        const idx = (i + rotation + steps * 4) % steps;
        out[idx] = hit;
    }
    return out;
}

/**
 * Musical Euclidean/weighted pattern mutator:
 * - Preserves BPM, scale, and downbeat kick anchors (step 0 & step 16).
 * - Creates fresh drum rhythm + complementary Bank B turnaround fill.
 * - Keeps bass/lead anchored on harmonic scale degrees (0, 2, 4, 7).
 */
export function mutatePattern(pat: GrooveboxPattern, seed?: number): GrooveboxPattern {
    const rng = makeRng(seed);
    const next = clonePattern(pat);

    const kickPulses = 4 + Math.floor(rng() * 2); // 4 or 5
    const kickEuc = euclidean(16, kickPulses, 0);
    const snareOffset = rng() < 0.7 ? 4 : 3;
    const hatPulses = 7 + Math.floor(rng() * 6); // 7..12
    const hatEuc = euclidean(16, hatPulses, Math.floor(rng() * 2));
    const cpPulses = 2 + Math.floor(rng() * 3); // 2..4
    const cpEuc = euclidean(16, cpPulses, 4);

    for (let i = 0; i < 16; i++) {
        // Bank A
        const bdA: DrumStepVal = i === 0 ? 2 : i % 4 === 0 && rng() < 0.85 ? 2 : kickEuc[i] ? 1 : 0;
        const sdA: DrumStepVal = i === 4 || i === 12 ? 2 : rng() < 0.08 && i > 0 ? 1 : 0;
        const hhA: DrumStepVal = hatEuc[i] ? (i % 4 === 2 ? 2 : 1) : rng() < 0.14 ? 1 : 0;
        const cpA: DrumStepVal = i === snareOffset || i === 12 ? 1 : cpEuc[i] && rng() < 0.45 ? 1 : 0;
        next.drums.bd[i] = bdA;
        next.drums.sd[i] = sdA;
        next.drums.hh[i] = hhA;
        next.drums.cp[i] = cpA;

        // Bank B with turnaround fill on steps 13..15
        next.drums.bd[16 + i] = i === 0 ? 2 : i === 14 && rng() < 0.7 ? 1 : bdA;
        next.drums.sd[16 + i] = i === 14 || i === 15 ? (rng() < 0.65 ? 2 : 1) : sdA;
        next.drums.hh[16 + i] = i === 15 ? 2 : hhA;
        next.drums.cp[16 + i] = i === 15 && rng() < 0.6 ? 2 : cpA;
    }

    const chordDegrees = [0, 2, 4, 7];
    const bassPulses = 6 + Math.floor(rng() * 4);
    const bassEuc = euclidean(16, bassPulses, Math.floor(rng() * 3));
    const leadPulses = 4 + Math.floor(rng() * 4);
    const leadEuc = euclidean(16, leadPulses, 2);

    for (let i = 0; i < 16; i++) {
        const bassOn = i === 0 || (bassEuc[i] && rng() < 0.9);
        const bassDeg = i === 0 ? 0 : chordDegrees[Math.floor(rng() * chordDegrees.length)] + (rng() < 0.25 ? 1 : 0);
        const bassStep: MelodicStep = bassOn
            ? {
                  on: true,
                  degree: clampInt(bassDeg, 0, MAX_DEGREE),
                  accent: i === 0 || rng() < 0.35,
                  slide: i > 0 && rng() < 0.28
              }
            : restStep();
        next.bass[i] = bassStep;
        next.bass[16 + i] =
            i >= 13 && rng() < 0.6
                ? {
                      on: true,
                      degree: clampInt(chordDegrees[Math.floor(rng() * chordDegrees.length)], 0, MAX_DEGREE),
                      accent: i === 14,
                      slide: i === 13
                  }
                : { ...bassStep };

        const leadOn = leadEuc[i] && rng() < 0.85;
        const leadDeg = chordDegrees[Math.floor(rng() * chordDegrees.length)] + 5 + (rng() < 0.3 ? 2 : 0);
        const leadStep: MelodicStep = leadOn
            ? {
                  on: true,
                  degree: clampInt(leadDeg, 0, MAX_DEGREE),
                  accent: rng() < 0.25,
                  slide: rng() < 0.2
              }
            : restStep();
        next.lead[i] = leadStep;
        next.lead[16 + i] =
            i === 12 || (i === 14 && rng() < 0.5)
                ? {
                      on: true,
                      degree: clampInt(7 + Math.floor(rng() * 5), 0, MAX_DEGREE),
                      accent: true,
                      slide: false
                  }
                : { ...leadStep };
    }

    // Double-check kick anchors
    next.drums.bd[0] = next.drums.bd[0] || 2;
    next.drums.bd[16] = next.drums.bd[16] || 2;

    return next;
}

function encodeDrumsToB64(drums: Record<GrooveboxDrumTrackId, DrumStepVal[]>): string {
    // 4 tracks * 32 steps * 2 bits = 256 bits -> 43 Base64URL chars (258 bits, last 2 bits 0)
    const vals: number[] = [];
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        const row = drums[tr];
        for (let i = 0; i < GROOVEBOX_TOTAL_STEPS; i++) {
            vals.push((row[i] ?? 0) & 3);
        }
    }
    let out = '';
    for (let i = 0; i < vals.length; i += 3) {
        const a = vals[i] ?? 0;
        const b = vals[i + 1] ?? 0;
        const c = vals[i + 2] ?? 0;
        out += B64URL[(a << 4) | (b << 2) | c];
    }
    return out;
}

function decodeDrumsFromB64(str: string): Record<GrooveboxDrumTrackId, DrumStepVal[]> | null {
    if (str.length !== DRUM_WIRE_LEN) return null;
    const vals: DrumStepVal[] = [];
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code >= 128) return null;
        const v = B64URL_REV[code];
        if (v < 0) return null;
        vals.push(Math.min(2, (v >> 4) & 3) as DrumStepVal);
        vals.push(Math.min(2, (v >> 2) & 3) as DrumStepVal);
        vals.push(Math.min(2, v & 3) as DrumStepVal);
    }
    if (vals.length < GROOVEBOX_DRUM_TRACKS.length * GROOVEBOX_TOTAL_STEPS) return null;
    const drums: Record<GrooveboxDrumTrackId, DrumStepVal[]> = {
        bd: emptyDrumRow(),
        sd: emptyDrumRow(),
        hh: emptyDrumRow(),
        cp: emptyDrumRow()
    };
    let cursor = 0;
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        for (let i = 0; i < GROOVEBOX_TOTAL_STEPS; i++) {
            drums[tr][i] = vals[cursor++] ?? 0;
        }
    }
    return drums;
}

function encodeMelodicToB64(steps: MelodicStep[]): string {
    // 32 steps * 6 bits: 0 = rest, 1..60 = 1 + degree (0..14) + (accent ? 15 : 0) + (slide ? 30 : 0)
    let out = '';
    for (let i = 0; i < GROOVEBOX_TOTAL_STEPS; i++) {
        const s = steps[i];
        if (!s || !s.on) {
            out += B64URL[0];
        } else {
            const deg = clampInt(s.degree, 0, MAX_DEGREE);
            const code = 1 + deg + (s.accent ? 15 : 0) + (s.slide ? 30 : 0);
            out += B64URL[code & 63];
        }
    }
    return out;
}

function decodeMelodicFromB64(str: string): MelodicStep[] | null {
    if (str.length !== MEL_WIRE_LEN) return null;
    const out: MelodicStep[] = [];
    for (let i = 0; i < MEL_WIRE_LEN; i++) {
        const code = str.charCodeAt(i);
        if (code >= 128) return null;
        const v = B64URL_REV[code];
        if (v < 0) return null;
        if (v === 0 || v > 60) {
            out.push(restStep());
        } else {
            const n = v - 1;
            const slide = n >= 30;
            const rem1 = slide ? n - 30 : n;
            const accent = rem1 >= 15;
            const degree = accent ? rem1 - 15 : rem1;
            out.push({
                on: true,
                degree: clampInt(degree, 0, MAX_DEGREE),
                accent,
                slide
            });
        }
    }
    return out;
}

export function encodeGrooveboxSnapshot(pat: GrooveboxPattern): GrooveboxWireSnapshot {
    return {
        v: 1,
        p: (pat.presetId || 'custom').slice(0, 16),
        bpm: clampInt(pat.bpm, GROOVEBOX_MIN_BPM, GROOVEBOX_MAX_BPM),
        k: getKitIndex(pat.kit),
        sc: clampInt(pat.scaleId, 0, GROOVEBOX_SCALES.length - 1),
        ch: getChainIndex(pat.chainMode),
        m: (pat.muteMask | 0) & 0x3f,
        kn: [
            clampInt(pat.knobs.cutoff, 0, 100),
            clampInt(pat.knobs.reso, 0, 100),
            clampInt(pat.knobs.decay, 0, 100),
            clampInt(pat.knobs.swing, 0, 100)
        ],
        d: encodeDrumsToB64(pat.drums),
        b: encodeMelodicToB64(pat.bass),
        l: encodeMelodicToB64(pat.lead)
    };
}

function isValidB64Url(s: unknown, expectedLen: number): s is string {
    if (typeof s !== 'string' || s.length !== expectedLen) return false;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 128 || B64URL_REV[c] < 0) return false;
    }
    return true;
}

function isStrictFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function normZero(n: number): number {
    return Object.is(n, -0) ? 0 : n;
}

/** Strips C0/C1 control chars, bidi overrides, zero-width chars, quotes, and backslashes. */
export function stripUnsafeNameChars(raw: string): string {
    return raw
        .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF"\\]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Zero-alloc codepoint-safe UTF-8 byte slicer (never splits surrogate pairs or multibyte emoji). */
export function sliceUtf8Bytes(str: string, maxBytes: number): string {
    if (maxBytes <= 0 || !str) return '';
    let used = 0;
    let i = 0;
    while (i < str.length) {
        const cp = str.codePointAt(i)!;
        const byteLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
        if (used + byteLen > maxBytes) break;
        used += byteLen;
        i += cp > 0xffff ? 2 : 1;
    }
    return str.slice(0, i);
}

export interface GrooveboxSnap2Input {
    bankIndex: number; // 0..7
    name: string;
    bpm: number; // 60..200
    kit: GrooveboxKitId;
    scaleId: GrooveboxScaleId;
    muteMask: number; // 7-bit mask (solo already baked in)
    bar: number; // monotonic bar counter
    step: number; // target step 0..15
    octaveOffset: number; // -1..1
    knobs: readonly [number, number, number, number, number, number, number, number]; // 8 global knobs 0..100
    drums: Record<GrooveboxDrumTrackId, readonly DrumStepVal[]>; // 16 steps each
    bass: readonly MelodicStep[]; // 16 steps
    lead: readonly MelodicStep[]; // 16 steps
    chord: readonly MelodicStep[]; // 16 steps
    trackVol: readonly [number, number, number, number, number, number, number]; // 0..100 (quantized 0..15 on wire)
    trackPan: readonly [number, number, number, number, number, number, number]; // -100..100 (quantized 0..15 on wire)
    dubSend: readonly [number, number, number, number, number, number, number]; // 0..100 (quantized 0..3 on wire)
    revSend: readonly [number, number, number, number, number, number, number]; // 0..100 (quantized 0..3 on wire)
}

/** Compact v2 single-active-pattern live wire snapshot (<= 345B worst-case JSON). */
export interface GrooveboxWireSnap2 {
    v: 2;
    i: number; // bank index 0..7
    n: string; // sanitized UTF-8 name <= 24B
    t: number; // bpm 60..200
    k: number; // kit 0..4
    a: number; // scale 0..4
    m: number; // 7-bit mute mask (solo baked in)
    r: number; // monotonic bar counter
    st: number; // target step 0..15
    o: number; // octaveOffset 0..2 (shifted +1 from -1..1)
    p: string; // 95 b64url chars: kn(10) + d(22) + b(16) + l(16) + c(16) + vp(10) + sr(5)
}

const SNAP2_BPM_MIN = 60;
const SNAP2_BPM_MAX = 200;
const SNAP2_PACK_LEN = 95;

function packBitsToB64Url(bits: number[], outLen: number): string {
    let out = '';
    const totalChars = outLen;
    for (let c = 0; c < totalChars; c++) {
        let v = 0;
        const base = c * 6;
        for (let b = 0; b < 6; b++) {
            v = (v << 1) | (bits[base + b] ? 1 : 0);
        }
        out += B64URL[v];
    }
    return out;
}

function unpackBitsFromB64Url(str: string): number[] | null {
    const bits: number[] = [];
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code >= 128) return null;
        const v = B64URL_REV[code];
        if (v < 0) return null;
        for (let b = 5; b >= 0; b--) {
            bits.push((v >> b) & 1);
        }
    }
    return bits;
}

function pushBits(bits: number[], val: number, width: number): void {
    for (let b = width - 1; b >= 0; b--) {
        bits.push((val >> b) & 1);
    }
}

function readBits(bits: number[], offset: number, width: number): number {
    let v = 0;
    for (let i = 0; i < width; i++) {
        v = (v << 1) | (bits[offset + i] ? 1 : 0);
    }
    return v;
}

function encodeMelodic16ToB64(steps: readonly MelodicStep[]): string {
    let out = '';
    for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
        const s = steps[i];
        if (!s || !s.on) {
            out += B64URL[0];
        } else {
            const deg = clampInt(s.degree, 0, MAX_DEGREE);
            const code = 1 + deg + (s.accent ? 15 : 0) + (s.slide ? 30 : 0);
            out += B64URL[code & 63];
        }
    }
    return out;
}

function decodeMelodic16FromB64(str: string): MelodicStep[] | null {
    if (str.length !== GROOVEBOX_STEPS_PER_BANK) return null;
    const out: MelodicStep[] = [];
    for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
        const code = str.charCodeAt(i);
        if (code >= 128) return null;
        const v = B64URL_REV[code];
        if (v < 0) return null;
        if (v === 0 || v > 60) {
            out.push(restStep());
        } else {
            const n = v - 1;
            const slide = n >= 30;
            const rem1 = slide ? n - 30 : n;
            const accent = rem1 >= 15;
            const degree = accent ? rem1 - 15 : rem1;
            out.push({
                on: true,
                degree: clampInt(degree, 0, MAX_DEGREE),
                accent,
                slide
            });
        }
    }
    return out;
}

export function encodeGrooveboxSnap2(input: GrooveboxSnap2Input): GrooveboxWireSnap2 {
    const knBits: number[] = [];
    for (let i = 0; i < 8; i++) {
        pushBits(knBits, clampInt(input.knobs[i] ?? 0, 0, 100), 7);
    }
    const knStr = packBitsToB64Url(knBits, 10);

    const dBits: number[] = [];
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        const row = input.drums[tr];
        for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
            pushBits(dBits, Math.min(2, Math.max(0, (row[i] ?? 0) | 0)), 2);
        }
    }
    const dStr = packBitsToB64Url(dBits, 22);

    const bStr = encodeMelodic16ToB64(input.bass);
    const lStr = encodeMelodic16ToB64(input.lead);
    const cStr = encodeMelodic16ToB64(input.chord);

    const vpBits: number[] = [];
    for (let i = 0; i < 7; i++) {
        const v4 = clampInt(Math.round(((input.trackVol[i] ?? 80) / 100) * 15), 0, 15);
        const p4 = clampInt(Math.round((((input.trackPan[i] ?? 0) + 100) / 200) * 15), 0, 15);
        pushBits(vpBits, v4, 4);
        pushBits(vpBits, p4, 4);
    }
    const vpStr = packBitsToB64Url(vpBits, 10);

    const srBits: number[] = [];
    for (let i = 0; i < 7; i++) {
        const dub2 = clampInt(Math.round(((input.dubSend[i] ?? 0) / 100) * 3), 0, 3);
        const rev2 = clampInt(Math.round(((input.revSend[i] ?? 0) / 100) * 3), 0, 3);
        pushBits(srBits, dub2, 2);
        pushBits(srBits, rev2, 2);
    }
    const srStr = packBitsToB64Url(srBits, 5);

    const cleanName = sliceUtf8Bytes(stripUnsafeNameChars(input.name || 'Pattern'), 24) || 'Pattern';

    return {
        v: 2,
        i: clampInt(input.bankIndex, 0, 7),
        n: cleanName,
        t: clampInt(input.bpm, SNAP2_BPM_MIN, SNAP2_BPM_MAX),
        k: getKitIndex(input.kit),
        a: clampInt(input.scaleId, 0, GROOVEBOX_SCALES.length - 1),
        m: normZero((input.muteMask | 0) & 0x7f),
        r: clampInt(input.bar, 0, 999999),
        st: clampInt(input.step, 0, 15),
        o: clampInt(input.octaveOffset, -1, 1) + 1,
        p: knStr + dStr + bStr + lStr + cStr + vpStr + srStr
    };
}

export function sanitizeGrooveboxSnap2(raw: unknown): GrooveboxWireSnap2 | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.v !== 2) return null;
    if (!isValidB64Url(obj.p, SNAP2_PACK_LEN)) return null;
    if (
        !isStrictFiniteNumber(obj.i) ||
        !isStrictFiniteNumber(obj.t) ||
        !isStrictFiniteNumber(obj.k) ||
        !isStrictFiniteNumber(obj.a) ||
        !isStrictFiniteNumber(obj.m) ||
        !isStrictFiniteNumber(obj.r) ||
        !isStrictFiniteNumber(obj.st) ||
        !isStrictFiniteNumber(obj.o)
    ) {
        return null;
    }
    const rawName = typeof obj.n === 'string' ? obj.n : 'Pattern';
    const cleanName = sliceUtf8Bytes(stripUnsafeNameChars(rawName), 24) || 'Pattern';
    return {
        v: 2,
        i: normZero(clampInt(obj.i, 0, 7)),
        n: cleanName,
        t: normZero(clampInt(obj.t, SNAP2_BPM_MIN, SNAP2_BPM_MAX)),
        k: normZero(clampInt(obj.k, 0, GROOVEBOX_KITS.length - 1)),
        a: normZero(clampInt(obj.a, 0, GROOVEBOX_SCALES.length - 1)),
        m: normZero(clampInt(obj.m, 0, 0x7f)),
        r: normZero(clampInt(obj.r, 0, 999999)),
        st: normZero(clampInt(obj.st, 0, 15)),
        o: normZero(clampInt(obj.o, 0, 2)),
        p: obj.p
    };
}

export function decodeGrooveboxSnap2(raw: unknown): GrooveboxSnap2Input | null {
    const clean = sanitizeGrooveboxSnap2(raw);
    if (!clean) return null;

    const knBits = unpackBitsFromB64Url(clean.p.slice(0, 10));
    const dBits = unpackBitsFromB64Url(clean.p.slice(10, 32));
    const bass = decodeMelodic16FromB64(clean.p.slice(32, 48));
    const lead = decodeMelodic16FromB64(clean.p.slice(48, 64));
    const chord = decodeMelodic16FromB64(clean.p.slice(64, 80));
    const vpBits = unpackBitsFromB64Url(clean.p.slice(80, 90));
    const srBits = unpackBitsFromB64Url(clean.p.slice(90, 95));
    if (!knBits || !dBits || !bass || !lead || !chord || !vpBits || !srBits) return null;

    const knobs: number[] = [];
    for (let i = 0; i < 8; i++) {
        knobs.push(Math.min(100, readBits(knBits, i * 7, 7)));
    }

    const drums: Record<GrooveboxDrumTrackId, DrumStepVal[]> = {
        bd: [],
        sd: [],
        hh: [],
        cp: []
    };
    let cur = 0;
    for (const tr of GROOVEBOX_DRUM_TRACKS) {
        for (let i = 0; i < GROOVEBOX_STEPS_PER_BANK; i++) {
            drums[tr].push(Math.min(2, readBits(dBits, cur, 2)) as DrumStepVal);
            cur += 2;
        }
    }

    const trackVol: number[] = [];
    const trackPan: number[] = [];
    for (let i = 0; i < 7; i++) {
        trackVol.push(Math.round((readBits(vpBits, i * 8, 4) / 15) * 100));
        trackPan.push(Math.round((readBits(vpBits, i * 8 + 4, 4) / 15) * 200 - 100));
    }

    const dubSend: number[] = [];
    const revSend: number[] = [];
    for (let i = 0; i < 7; i++) {
        dubSend.push(Math.round((readBits(srBits, i * 4, 2) / 3) * 100));
        revSend.push(Math.round((readBits(srBits, i * 4 + 2, 2) / 3) * 100));
    }

    return {
        bankIndex: clean.i,
        name: clean.n,
        bpm: clean.t,
        kit: getKitByIndex(clean.k),
        scaleId: clean.a as GrooveboxScaleId,
        muteMask: clean.m,
        bar: clean.r,
        step: clean.st,
        octaveOffset: clean.o - 1,
        knobs: knobs as unknown as GrooveboxSnap2Input['knobs'],
        drums,
        bass,
        lead,
        chord,
        trackVol: trackVol as unknown as GrooveboxSnap2Input['trackVol'],
        trackPan: trackPan as unknown as GrooveboxSnap2Input['trackPan'],
        dubSend: dubSend as unknown as GrooveboxSnap2Input['dubSend'],
        revSend: revSend as unknown as GrooveboxSnap2Input['revSend']
    };
}

export function v1PatternToSnap2(
    pat: GrooveboxPattern,
    bank: 0 | 1,
    bar = 0,
    step = 0
): GrooveboxWireSnap2 {
    const start = bank * GROOVEBOX_STEPS_PER_BANK;
    const end = start + GROOVEBOX_STEPS_PER_BANK;
    const emptyChord = Array.from({ length: GROOVEBOX_STEPS_PER_BANK }, () => restStep());
    return encodeGrooveboxSnap2({
        bankIndex: bank,
        name: pat.name || 'Pattern',
        bpm: pat.bpm,
        kit: pat.kit,
        scaleId: pat.scaleId,
        muteMask: pat.muteMask & 0x3f,
        bar,
        step,
        octaveOffset: 0,
        knobs: [pat.knobs.cutoff, pat.knobs.reso, pat.knobs.decay, pat.knobs.swing, 25, 18, 50, 35],
        drums: {
            bd: pat.drums.bd.slice(start, end),
            sd: pat.drums.sd.slice(start, end),
            hh: pat.drums.hh.slice(start, end),
            cp: pat.drums.cp.slice(start, end)
        },
        bass: pat.bass.slice(start, end),
        lead: pat.lead.slice(start, end),
        chord: emptyChord,
        trackVol: [90, 82, 72, 78, 86, 76, 60],
        trackPan: [0, 0, 12, -12, 0, 18, -18],
        dubSend: [0, 10, 18, 28, 12, 34, 24],
        revSend: [0, 14, 10, 22, 6, 30, 42]
    });
}

export function sanitizeGrooveboxSnapshot(raw: unknown): GrooveboxWireSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.v !== 1) return null;
    if (!isValidB64Url(obj.d, DRUM_WIRE_LEN)) return null;
    if (!isValidB64Url(obj.b, MEL_WIRE_LEN)) return null;
    if (!isValidB64Url(obj.l, MEL_WIRE_LEN)) return null;
    if (!Array.isArray(obj.kn) || obj.kn.length !== 4) return null;
    if (
        !isStrictFiniteNumber(obj.bpm) ||
        !isStrictFiniteNumber(obj.k) ||
        !isStrictFiniteNumber(obj.sc) ||
        !isStrictFiniteNumber(obj.ch) ||
        !isStrictFiniteNumber(obj.m)
    ) {
        return null;
    }
    const knRaw = obj.kn as unknown[];
    if (
        !isStrictFiniteNumber(knRaw[0]) ||
        !isStrictFiniteNumber(knRaw[1]) ||
        !isStrictFiniteNumber(knRaw[2]) ||
        !isStrictFiniteNumber(knRaw[3])
    ) {
        return null;
    }

    const p = typeof obj.p === 'string' ? obj.p.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'custom' : 'custom';

    return {
        v: 1,
        p,
        bpm: normZero(clampInt(obj.bpm, GROOVEBOX_MIN_BPM, GROOVEBOX_MAX_BPM)),
        k: normZero(clampInt(obj.k, 0, GROOVEBOX_KITS.length - 1)),
        sc: normZero(clampInt(obj.sc, 0, GROOVEBOX_SCALES.length - 1)),
        ch: normZero(clampInt(obj.ch, 0, GROOVEBOX_CHAIN_MODES.length - 1)),
        m: normZero(clampInt(obj.m, 0, 0x3f)),
        kn: [
            normZero(clampInt(knRaw[0], 0, 100)),
            normZero(clampInt(knRaw[1], 0, 100)),
            normZero(clampInt(knRaw[2], 0, 100)),
            normZero(clampInt(knRaw[3], 0, 100))
        ],
        d: obj.d,
        b: obj.b,
        l: obj.l
    };
}

export function decodeGrooveboxSnapshot(raw: unknown): GrooveboxPattern | null {
    const clean = sanitizeGrooveboxSnapshot(raw);
    if (!clean) return null;
    const drums = decodeDrumsFromB64(clean.d);
    const bass = decodeMelodicFromB64(clean.b);
    const lead = decodeMelodicFromB64(clean.l);
    if (!drums || !bass || !lead) return null;

    const matchedPreset = GROOVEBOX_PRESETS.find((p) => p.presetId === clean.p);
    return {
        presetId: clean.p,
        name: matchedPreset?.name ?? 'Custom Pattern',
        bpm: clean.bpm,
        kit: getKitByIndex(clean.k),
        scaleId: clean.sc as GrooveboxScaleId,
        chainMode: getChainByIndex(clean.ch),
        muteMask: clean.m,
        knobs: {
            cutoff: clean.kn[0],
            reso: clean.kn[1],
            decay: clean.kn[2],
            swing: clean.kn[3]
        },
        drums,
        bass,
        lead
    };
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i];
        const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
        const triplet = (b0 << 16) | (b1 << 8) | b2;
        out += B64URL[(triplet >> 18) & 63];
        out += B64URL[(triplet >> 12) & 63];
        if (i + 1 < bytes.length) out += B64URL[(triplet >> 6) & 63];
        if (i + 2 < bytes.length) out += B64URL[triplet & 63];
    }
    return out;
}

function base64UrlToBytes(str: string): Uint8Array | null {
    if (!str || str.length % 4 === 1) return null;
    const out: number[] = [];
    for (let i = 0; i < str.length; i += 4) {
        const c0 = str.charCodeAt(i);
        const c1 = str.charCodeAt(i + 1);
        const c2 = i + 2 < str.length ? str.charCodeAt(i + 2) : -1;
        const c3 = i + 3 < str.length ? str.charCodeAt(i + 3) : -1;
        if (c0 >= 128 || c1 >= 128) return null;
        const v0 = B64URL_REV[c0];
        const v1 = B64URL_REV[c1];
        if (v0 < 0 || v1 < 0) return null;
        const v2 = c2 >= 0 ? (c2 < 128 ? B64URL_REV[c2] : -1) : 0;
        const v3 = c3 >= 0 ? (c3 < 128 ? B64URL_REV[c3] : -1) : 0;
        if (v2 < 0 || v3 < 0) return null;
        const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out.push((triplet >> 16) & 0xff);
        if (c2 >= 0) out.push((triplet >> 8) & 0xff);
        if (c3 >= 0) out.push(triplet & 0xff);
    }
    return new Uint8Array(out);
}

export function encodeShareCode(pat: GrooveboxPattern): string {
    const json = JSON.stringify(encodeGrooveboxSnapshot(pat));
    const bytes = new TextEncoder().encode(json);
    return `PO98:${bytesToBase64Url(bytes)}`;
}

export function decodeShareCode(code: string): GrooveboxPattern | null {
    if (typeof code !== 'string') return null;
    const trimmed = code.trim();
    if (!trimmed.startsWith('PO98:')) return null;
    const payload = trimmed.slice(5);
    const bytes = base64UrlToBytes(payload);
    if (!bytes || bytes.length === 0 || bytes.length > 1024) return null;
    try {
        const json = new TextDecoder().decode(bytes);
        const parsed = JSON.parse(json);
        return decodeGrooveboxSnapshot(parsed);
    } catch {
        return null;
    }
}

export type SavedGrooveboxSlots = Array<GrooveboxWireSnapshot | null>;

export function loadSavedGrooveboxSlots(): SavedGrooveboxSlots {
    const empty: SavedGrooveboxSlots = Array.from({ length: GROOVEBOX_SLOTS_COUNT }, () => null);
    if (typeof window === 'undefined' || !window.localStorage) return empty;
    try {
        const raw = window.localStorage.getItem(GROOVEBOX_SLOTS_STORAGE_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return empty;
        return empty.map((_, idx) => sanitizeGrooveboxSnapshot(parsed[idx]));
    } catch {
        return empty;
    }
}

export function saveGrooveboxSlot(slotIdx: number, pat: GrooveboxPattern): SavedGrooveboxSlots {
    const slots = loadSavedGrooveboxSlots();
    if (slotIdx < 0 || slotIdx >= GROOVEBOX_SLOTS_COUNT) return slots;
    slots[slotIdx] = encodeGrooveboxSnapshot(pat);
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.setItem(GROOVEBOX_SLOTS_STORAGE_KEY, JSON.stringify(slots));
        } catch {}
    }
    return slots;
}

export function clearGrooveboxSlot(slotIdx: number): SavedGrooveboxSlots {
    const slots = loadSavedGrooveboxSlots();
    if (slotIdx < 0 || slotIdx >= GROOVEBOX_SLOTS_COUNT) return slots;
    slots[slotIdx] = null;
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.setItem(GROOVEBOX_SLOTS_STORAGE_KEY, JSON.stringify(slots));
        } catch {}
    }
    return slots;
}
