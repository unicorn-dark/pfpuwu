// src/lib/game/activities/grooveboxProjectV2.ts
/**
 * Pure, zero-dependency v2 multi-pattern project model for PO-98 Synth Studio:
 * - Up to 8 patterns (A–H), 16 steps each, 7 tracks (bd, sd, hh, cp, bass, lead, chord)
 * - Per-step velocity (0..127), probability (0..100), ratchet (1..4), melodic gate (1..4)
 * - Per-track vol/pan/dubSend/revSend/tune/decay/mute/solo + 8 global knobs
 * - Arrangement chain with x1/x2/x4 repeats
 * - Defensive `sanitizeProjectV2` (strict finite checks, -0 norm, Object.create(null), control/bidi strip)
 * - Lossless v1 <-> v2 upgrades and `projectV2ToSnap2` wire projection
 */

import {
	GROOVEBOX_DRUM_TRACKS,
	GROOVEBOX_KITS,
	GROOVEBOX_MAX_BPM,
	GROOVEBOX_MIN_BPM,
	GROOVEBOX_SCALES,
	GROOVEBOX_STEPS_PER_BANK,
	encodeGrooveboxSnap2,
	getGrooveboxPreset,
	sliceUtf8Bytes,
	stripUnsafeNameChars,
	type DrumStepVal,
	type GrooveboxDrumTrackId,
	type GrooveboxKitId,
	type GrooveboxPattern,
	type GrooveboxScaleId,
	type GrooveboxSnap2Input,
	type GrooveboxWireSnap2,
	type MelodicStep
} from './grooveboxModel';

export const GROOVEBOX_V2_TRACKS = ['bd', 'sd', 'hh', 'cp', 'bass', 'lead', 'chord'] as const;
export const GROOVEBOX_V2_MELODIC_TRACKS = ['bass', 'lead', 'chord'] as const;
export const GROOVEBOX_V2_MAX_PATTERNS = 8;
export const GROOVEBOX_V2_MIN_PATTERNS = 2;
export const GROOVEBOX_V2_MIN_BPM = 60;
export const GROOVEBOX_V2_MAX_BPM = 200;
export const GROOVEBOX_V2_MAX_ARRANGEMENT = 64;
export const GROOVEBOX_V2_STEPS = GROOVEBOX_STEPS_PER_BANK; // 16
export const GROOVEBOX_PATTERN_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;

export type GrooveboxV2TrackId = (typeof GROOVEBOX_V2_TRACKS)[number];
export type GrooveboxV2MelodicTrackId = (typeof GROOVEBOX_V2_MELODIC_TRACKS)[number];
export type RatchetCount = 1 | 2 | 3 | 4;
export type SongRepeatCount = 1 | 2 | 4;

export interface DrumStepV2 {
	v: DrumStepVal; // 0 = off, 1 = normal/CH, 2 = accent/OH
	vel: number; // 1..127
	prob: number; // 0..100
	ratchet: RatchetCount; // 1..4
}

export interface MelodicStepV2 {
	on: boolean;
	degree: number; // 0..14 (chord row uses 0..7 = I..vii° + I↑)
	accent: boolean;
	slide: boolean;
	vel: number; // 1..127
	prob: number; // 0..100
	ratchet: RatchetCount; // 1..4
	gate: number; // 1..4 sixteenth steps
}

export interface TrackMixV2 {
	vol: number; // 0..100
	pan: number; // -100..100
	dubSend: number; // 0..100
	revSend: number; // 0..100
	tune: number; // -12..12 semitones
	decay: number; // 0..100
	mute: boolean;
	solo: boolean;
}

export interface GlobalKnobsV2 {
	cutoff: number; // 0..100
	reso: number; // 0..100
	decay: number; // 0..100
	swing: number; // 0..100
	sidechain: number; // 0..100
	drive: number; // 0..100
	tilt: number; // 0..100 (50 = flat)
	revDecay: number; // 0..100
}

export interface PatternV2 {
	id: string;
	name: string;
	octaveOffset: -1 | 0 | 1;
	drums: Record<GrooveboxDrumTrackId, DrumStepV2[]>;
	bass: MelodicStepV2[];
	lead: MelodicStepV2[];
	chord: MelodicStepV2[];
}

export interface SongEntryV2 {
	patternIdx: number; // 0..7
	repeats: SongRepeatCount; // 1 | 2 | 4
}

export interface GrooveboxProjectV2 {
	v: 2;
	id: string;
	title: string;
	presetId: string;
	bpm: number; // 60..200
	kit: GrooveboxKitId;
	scaleId: GrooveboxScaleId;
	knobs: GlobalKnobsV2;
	mix: Record<GrooveboxV2TrackId, TrackMixV2>;
	patterns: PatternV2[]; // 2..8
	activeEditIdx: number;
	arrangement: SongEntryV2[];
	ghostKick: boolean;
	seed: number;
	updatedAt: number;
	rev: number;
}

const VALID_KITS = new Set<string>(GROOVEBOX_KITS.map((k) => k.id));

function isStrictNum(v: unknown): v is number {
	return typeof v === 'number' && Number.isFinite(v);
}

function normZero(n: number): number {
	return Object.is(n, -0) ? 0 : n;
}

function clampStrict(v: unknown, min: number, max: number, fallback: number): number {
	if (!isStrictNum(v)) return fallback;
	return normZero(Math.max(min, Math.min(max, Math.round(v))));
}

function sanitizeId(raw: unknown, fallback: string): string {
	if (typeof raw !== 'string') return fallback;
	const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
	return clean || fallback;
}

export function sanitizeTitle(raw: unknown, fallback = 'Untitled Beat', maxBytes = 40): string {
	if (typeof raw !== 'string') return fallback;
	const clean = sliceUtf8Bytes(stripUnsafeNameChars(raw), maxBytes);
	return clean || fallback;
}

export function defaultTrackMix(): Record<GrooveboxV2TrackId, TrackMixV2> {
	return {
		bd: { vol: 92, pan: 0, dubSend: 0, revSend: 0, tune: 0, decay: 55, mute: false, solo: false },
		sd: { vol: 84, pan: -6, dubSend: 8, revSend: 16, tune: 0, decay: 52, mute: false, solo: false },
		hh: { vol: 70, pan: 16, dubSend: 16, revSend: 10, tune: 0, decay: 45, mute: false, solo: false },
		cp: { vol: 78, pan: -14, dubSend: 28, revSend: 24, tune: 0, decay: 54, mute: false, solo: false },
		bass: { vol: 86, pan: 0, dubSend: 8, revSend: 4, tune: 0, decay: 58, mute: false, solo: false },
		lead: { vol: 74, pan: 20, dubSend: 34, revSend: 30, tune: 0, decay: 56, mute: false, solo: false },
		chord: { vol: 62, pan: -18, dubSend: 22, revSend: 44, tune: 0, decay: 68, mute: false, solo: false }
	};
}

export function emptyDrumStepV2(): DrumStepV2 {
	return { v: 0, vel: 100, prob: 100, ratchet: 1 };
}

export function emptyMelodicStepV2(): MelodicStepV2 {
	return { on: false, degree: 0, accent: false, slide: false, vel: 100, prob: 100, ratchet: 1, gate: 1 };
}

export function createEmptyPatternV2(name = 'Pattern', id?: string): PatternV2 {
	return {
		id: id || `p_${Math.random().toString(36).slice(2, 8)}`,
		name: sanitizeTitle(name, 'Pattern', 24),
		octaveOffset: 0,
		drums: {
			bd: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyDrumStepV2),
			sd: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyDrumStepV2),
			hh: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyDrumStepV2),
			cp: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyDrumStepV2)
		},
		bass: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyMelodicStepV2),
		lead: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyMelodicStepV2),
		chord: Array.from({ length: GROOVEBOX_V2_STEPS }, emptyMelodicStepV2)
	};
}

export function cloneDrumStepV2(s: DrumStepV2): DrumStepV2 {
	return { v: s.v, vel: s.vel, prob: s.prob, ratchet: s.ratchet };
}

export function cloneMelodicStepV2(s: MelodicStepV2): MelodicStepV2 {
	return {
		on: s.on,
		degree: s.degree,
		accent: s.accent,
		slide: s.slide,
		vel: s.vel,
		prob: s.prob,
		ratchet: s.ratchet,
		gate: s.gate
	};
}

export function clonePatternV2(pat: PatternV2): PatternV2 {
	return {
		id: pat.id,
		name: pat.name,
		octaveOffset: pat.octaveOffset,
		drums: {
			bd: pat.drums.bd.map(cloneDrumStepV2),
			sd: pat.drums.sd.map(cloneDrumStepV2),
			hh: pat.drums.hh.map(cloneDrumStepV2),
			cp: pat.drums.cp.map(cloneDrumStepV2)
		},
		bass: pat.bass.map(cloneMelodicStepV2),
		lead: pat.lead.map(cloneMelodicStepV2),
		chord: pat.chord.map(cloneMelodicStepV2)
	};
}

/** Structural-sharing clone: replaces only `replacedIdx` so 40-step Undo stays ~0.5 MB. */
export function replacePatternInProject(
	proj: GrooveboxProjectV2,
	idx: number,
	nextPat: PatternV2
): GrooveboxProjectV2 {
	if (idx < 0 || idx >= proj.patterns.length) return proj;
	const patterns = proj.patterns.slice();
	patterns[idx] = nextPat;
	return {
		...proj,
		patterns,
		updatedAt: Date.now()
	};
}

export function cloneProjectV2(proj: GrooveboxProjectV2): GrooveboxProjectV2 {
	const mix = {} as Record<GrooveboxV2TrackId, TrackMixV2>;
	for (const tr of GROOVEBOX_V2_TRACKS) {
		mix[tr] = { ...proj.mix[tr] };
	}
	return {
		...proj,
		knobs: { ...proj.knobs },
		mix,
		patterns: proj.patterns.map(clonePatternV2),
		arrangement: proj.arrangement.map((e) => ({ patternIdx: e.patternIdx, repeats: e.repeats }))
	};
}

/** Computes effective 7-bit muteMask with `solo` baked in for live wire & audio engine. */
export function computeEffectiveMuteMask(mix: Record<GrooveboxV2TrackId, TrackMixV2>): number {
	const anySolo = GROOVEBOX_V2_TRACKS.some((tr) => mix[tr]?.solo);
	let mask = 0;
	for (let i = 0; i < GROOVEBOX_V2_TRACKS.length; i++) {
		const m = mix[GROOVEBOX_V2_TRACKS[i]];
		const muted = anySolo ? !m.solo : m.mute;
		if (muted) mask |= 1 << i;
	}
	return mask & 0x7f;
}

export function upgradeV1ToV2(pat: GrooveboxPattern, id?: string): GrooveboxProjectV2 {
	const mix = defaultTrackMix();
	for (let i = 0; i < 6; i++) {
		const tr = GROOVEBOX_V2_TRACKS[i];
		mix[tr].mute = (pat.muteMask & (1 << i)) !== 0;
	}

	const buildBank = (bankIdx: 0 | 1, label: string): PatternV2 => {
		const off = bankIdx * GROOVEBOX_V2_STEPS;
		const p = createEmptyPatternV2(label, `p_${bankIdx}`);
		for (const tr of GROOVEBOX_DRUM_TRACKS) {
			for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
				const v = (pat.drums[tr][off + s] ?? 0) as DrumStepVal;
				p.drums[tr][s] = {
					v,
					vel: v === 2 ? 124 : v === 1 ? 96 : 100,
					prob: 100,
					ratchet: 1
				};
			}
		}
		for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
			const b = pat.bass[off + s];
			if (b?.on) {
				p.bass[s] = {
					on: true,
					degree: clampStrict(b.degree, 0, 14, 0),
					accent: Boolean(b.accent),
					slide: Boolean(b.slide),
					vel: b.accent ? 122 : 96,
					prob: 100,
					ratchet: 1,
					gate: 1
				};
			}
			const l = pat.lead[off + s];
			if (l?.on) {
				p.lead[s] = {
					on: true,
					degree: clampStrict(l.degree, 0, 14, 7),
					accent: Boolean(l.accent),
					slide: Boolean(l.slide),
					vel: l.accent ? 118 : 92,
					prob: 100,
					ratchet: 1,
					gate: 1
				};
			}
		}
		return p;
	};

	const patA = buildBank(0, 'A');
	const patB = buildBank(1, 'B');
	const arrangement: SongEntryV2[] =
		pat.chainMode === 'A'
			? [{ patternIdx: 0, repeats: 1 }]
			: pat.chainMode === 'B'
				? [{ patternIdx: 1, repeats: 1 }]
				: [
						{ patternIdx: 0, repeats: 1 },
						{ patternIdx: 1, repeats: 1 }
					];

	return {
		v: 2,
		id: sanitizeId(id, `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
		title: sanitizeTitle(pat.name || 'Custom Pattern', 'Custom Pattern', 40),
		presetId: pat.presetId || 'custom',
		bpm: clampStrict(pat.bpm, GROOVEBOX_V2_MIN_BPM, GROOVEBOX_V2_MAX_BPM, 128),
		kit: pat.kit,
		scaleId: pat.scaleId,
		knobs: {
			cutoff: clampStrict(pat.knobs.cutoff, 0, 100, 50),
			reso: clampStrict(pat.knobs.reso, 0, 100, 40),
			decay: clampStrict(pat.knobs.decay, 0, 100, 55),
			swing: clampStrict(pat.knobs.swing, 0, 100, 10),
			sidechain: 35,
			drive: 18,
			tilt: 50,
			revDecay: 42
		},
		mix,
		patterns: [patA, patB],
		activeEditIdx: pat.chainMode === 'B' ? 1 : 0,
		arrangement,
		ghostKick: false,
		seed: 1337,
		updatedAt: Date.now(),
		rev: 1
	};
}

export function defaultFactoryProjectV2(presetId = 'berlin_acid'): GrooveboxProjectV2 {
	const v1 = getGrooveboxPreset(presetId);
	const proj = upgradeV1ToV2(v1, `factory_${v1.presetId}`);
	// Seed gentle diatonic chord stabs on Pattern A & B so Chord track shines out of the box
	proj.patterns[0].chord[0] = { ...emptyMelodicStepV2(), on: true, degree: 0, vel: 88, gate: 4 };
	proj.patterns[0].chord[8] = { ...emptyMelodicStepV2(), on: true, degree: 5, vel: 82, gate: 4 };
	proj.patterns[1].chord[0] = { ...emptyMelodicStepV2(), on: true, degree: 3, vel: 90, gate: 4 };
	proj.patterns[1].chord[8] = { ...emptyMelodicStepV2(), on: true, degree: 4, vel: 86, gate: 4 };
	return proj;
}

/** Projects a pair of V2 patterns back to a frozen v1 2-bank GrooveboxPattern for legacy tabs/engines. */
export function projectV2ToV1Snapshot(
	proj: GrooveboxProjectV2,
	slotAIdx = 0,
	slotBIdx = Math.min(1, proj.patterns.length - 1),
	chainMode: 'A' | 'B' | 'AB' = 'AB'
): GrooveboxPattern {
	const pA = proj.patterns[Math.max(0, Math.min(proj.patterns.length - 1, slotAIdx))] ?? proj.patterns[0];
	const pB = proj.patterns[Math.max(0, Math.min(proj.patterns.length - 1, slotBIdx))] ?? pA;

	const mergeDrum = (tr: GrooveboxDrumTrackId): DrumStepVal[] => [
		...pA.drums[tr].map((s) => s.v),
		...pB.drums[tr].map((s) => s.v)
	];
	const mergeMel = (tr: 'bass' | 'lead'): MelodicStep[] => [
		...pA[tr].map((s) => ({ on: s.on, degree: s.degree, accent: s.accent, slide: s.slide })),
		...pB[tr].map((s) => ({ on: s.on, degree: s.degree, accent: s.accent, slide: s.slide }))
	];

	return {
		presetId: proj.presetId || 'custom',
		name: proj.title,
		bpm: Math.max(GROOVEBOX_MIN_BPM, Math.min(GROOVEBOX_MAX_BPM, proj.bpm)),
		kit: proj.kit,
		scaleId: proj.scaleId,
		chainMode,
		muteMask: computeEffectiveMuteMask(proj.mix) & 0x3f,
		knobs: {
			cutoff: proj.knobs.cutoff,
			reso: proj.knobs.reso,
			decay: proj.knobs.decay,
			swing: proj.knobs.swing
		},
		drums: {
			bd: mergeDrum('bd'),
			sd: mergeDrum('sd'),
			hh: mergeDrum('hh'),
			cp: mergeDrum('cp')
		},
		bass: mergeMel('bass'),
		lead: mergeMel('lead')
	};
}

export function projectV2ToSnap2(
	proj: GrooveboxProjectV2,
	bankIdx: number,
	bar = 0,
	step = 0
): GrooveboxWireSnap2 {
	const safeIdx = Math.max(0, Math.min(proj.patterns.length - 1, bankIdx));
	const pat = proj.patterns[safeIdx] ?? proj.patterns[0];
	return encodeGrooveboxSnap2({
		bankIndex: safeIdx,
		name: pat.name || proj.title,
		bpm: proj.bpm,
		kit: proj.kit,
		scaleId: proj.scaleId,
		muteMask: computeEffectiveMuteMask(proj.mix),
		bar,
		step,
		octaveOffset: pat.octaveOffset,
		knobs: [
			proj.knobs.cutoff,
			proj.knobs.reso,
			proj.knobs.decay,
			proj.knobs.swing,
			proj.knobs.sidechain,
			proj.knobs.drive,
			proj.knobs.tilt,
			proj.knobs.revDecay
		],
		drums: {
			bd: pat.drums.bd.map((s) => s.v),
			sd: pat.drums.sd.map((s) => s.v),
			hh: pat.drums.hh.map((s) => s.v),
			cp: pat.drums.cp.map((s) => s.v)
		},
		bass: pat.bass,
		lead: pat.lead,
		chord: pat.chord,
		trackVol: GROOVEBOX_V2_TRACKS.map((tr) => proj.mix[tr].vol) as unknown as [
			number,
			number,
			number,
			number,
			number,
			number,
			number
		],
		trackPan: GROOVEBOX_V2_TRACKS.map((tr) => proj.mix[tr].pan) as unknown as [
			number,
			number,
			number,
			number,
			number,
			number,
			number
		],
		dubSend: GROOVEBOX_V2_TRACKS.map((tr) => proj.mix[tr].dubSend) as unknown as [
			number,
			number,
			number,
			number,
			number,
			number,
			number
		],
		revSend: GROOVEBOX_V2_TRACKS.map((tr) => proj.mix[tr].revSend) as unknown as [
			number,
			number,
			number,
			number,
			number,
			number,
			number
		]
	});
}

/**
 * Reconstructs a playable GrooveboxProjectV2 from a decoded `gb_snap2` wire frame,
 * preserving full V2 audio (chords, 8 knobs, per-track vol/pan/dubSend/revSend/mute, 60–200 BPM).
 */
export function snap2ToProjectV2(
	decoded: GrooveboxSnap2Input,
	prevProj?: GrooveboxProjectV2 | null
): GrooveboxProjectV2 {
	const safeBank = Math.max(
		0,
		Math.min(GROOVEBOX_V2_MAX_PATTERNS - 1, Math.round(decoded.bankIndex || 0))
	);
	const base = prevProj ? cloneProjectV2(prevProj) : defaultFactoryProjectV2('berlin_acid');

	while (base.patterns.length <= safeBank) {
		const idx = base.patterns.length;
		base.patterns.push(
			createEmptyPatternV2(GROOVEBOX_PATTERN_LABELS[idx] ?? `P${idx + 1}`, `p_live_${idx}`)
		);
	}

	const drumVel = (v: DrumStepVal): DrumStepV2 => ({
		v,
		vel: v === 2 ? 120 : 96,
		prob: 100,
		ratchet: 1
	});

	const pat: PatternV2 = {
		id: base.patterns[safeBank]?.id || `p_live_${safeBank}`,
		name: sanitizeTitle(decoded.name || GROOVEBOX_PATTERN_LABELS[safeBank] || 'A', 'A', 20),
		octaveOffset: decoded.octaveOffset === -1 || decoded.octaveOffset === 1 ? decoded.octaveOffset : 0,
		drums: {
			bd: decoded.drums.bd.map(drumVel),
			sd: decoded.drums.sd.map(drumVel),
			hh: decoded.drums.hh.map(drumVel),
			cp: decoded.drums.cp.map(drumVel)
		},
		bass: decoded.bass.map((s) => ({
			on: s.on,
			degree: s.degree,
			accent: s.accent,
			slide: s.slide,
			vel: s.accent ? 120 : 96,
			prob: 100,
			ratchet: 1,
			gate: 1
		})),
		lead: decoded.lead.map((s) => ({
			on: s.on,
			degree: s.degree,
			accent: s.accent,
			slide: s.slide,
			vel: s.accent ? 120 : 96,
			prob: 100,
			ratchet: 1,
			gate: 1
		})),
		chord: decoded.chord.map((s) => ({
			on: s.on,
			degree: s.degree,
			accent: s.accent,
			slide: s.slide,
			vel: s.accent ? 116 : 92,
			prob: 100,
			ratchet: 1,
			gate: 1
		}))
	};

	const nextPatterns = base.patterns.map((p, idx) => (idx === safeBank ? pat : p));
	const mix = { ...base.mix };
	for (let i = 0; i < GROOVEBOX_V2_TRACKS.length; i++) {
		const tr = GROOVEBOX_V2_TRACKS[i];
		const isMuted = Boolean((decoded.muteMask >> i) & 1);
		mix[tr] = {
			...mix[tr],
			vol: decoded.trackVol?.[i] ?? mix[tr].vol,
			pan: decoded.trackPan?.[i] ?? mix[tr].pan,
			dubSend: decoded.dubSend?.[i] ?? mix[tr].dubSend,
			revSend: decoded.revSend?.[i] ?? mix[tr].revSend,
			mute: isMuted,
			solo: false
		};
	}

	return {
		...base,
		title: sanitizeTitle(decoded.name || base.title, 'PO-98 Live', 40),
		bpm: Math.max(GROOVEBOX_V2_MIN_BPM, Math.min(GROOVEBOX_V2_MAX_BPM, Math.round(decoded.bpm))),
		kit: decoded.kit,
		scaleId: decoded.scaleId,
		knobs: {
			cutoff: decoded.knobs[0] ?? base.knobs.cutoff,
			reso: decoded.knobs[1] ?? base.knobs.reso,
			decay: decoded.knobs[2] ?? base.knobs.decay,
			swing: decoded.knobs[3] ?? base.knobs.swing,
			sidechain: decoded.knobs[4] ?? base.knobs.sidechain,
			drive: decoded.knobs[5] ?? base.knobs.drive,
			tilt: decoded.knobs[6] ?? base.knobs.tilt,
			revDecay: decoded.knobs[7] ?? base.knobs.revDecay
		},
		mix,
		patterns: nextPatterns,
		activeEditIdx: safeBank,
		updatedAt: Date.now()
	};
}

/**
 * Lightweight V1 display snapshot derived from `gb_snap2` for ClubDeckModal / PocketSynthDock.
 */
export function snap2ToV1DisplayPattern(decoded: GrooveboxSnap2Input): GrooveboxPattern {
	const proj = snap2ToProjectV2(decoded);
	const idx = Math.max(0, Math.min(proj.patterns.length - 1, decoded.bankIndex || 0));
	return projectV2ToV1Snapshot(proj, idx, idx, 'A');
}

function sanitizeDrumStep(raw: unknown): DrumStepV2 {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyDrumStepV2();
	const o = raw as Record<string, unknown>;
	const v = clampStrict(o.v, 0, 2, 0) as DrumStepVal;
	const vel = clampStrict(o.vel, 1, 127, v === 2 ? 124 : 96);
	const prob = clampStrict(o.prob, 0, 100, 100);
	const ratchet = clampStrict(o.ratchet, 1, 4, 1) as RatchetCount;
	return { v, vel, prob, ratchet };
}

function sanitizeMelStep(raw: unknown): MelodicStepV2 {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyMelodicStepV2();
	const o = raw as Record<string, unknown>;
	const on = o.on === true;
	return {
		on,
		degree: clampStrict(o.degree, 0, 14, 0),
		accent: o.accent === true,
		slide: o.slide === true,
		vel: clampStrict(o.vel, 1, 127, 100),
		prob: clampStrict(o.prob, 0, 100, 100),
		ratchet: clampStrict(o.ratchet, 1, 4, 1) as RatchetCount,
		gate: clampStrict(o.gate, 1, 4, 1)
	};
}

function sanitizeMix(raw: unknown): Record<GrooveboxV2TrackId, TrackMixV2> {
	const base = defaultTrackMix();
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
	const safeMap = Object.create(null) as Record<string, unknown>;
	for (const k of GROOVEBOX_V2_TRACKS) {
		if (Object.prototype.hasOwnProperty.call(raw, k)) {
			safeMap[k] = (raw as Record<string, unknown>)[k];
		}
	}
	for (const tr of GROOVEBOX_V2_TRACKS) {
		const item = safeMap[tr];
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		const m = item as Record<string, unknown>;
		const d = base[tr];
		base[tr] = {
			vol: clampStrict(m.vol, 0, 100, d.vol),
			pan: clampStrict(m.pan, -100, 100, d.pan),
			dubSend: clampStrict(m.dubSend, 0, 100, d.dubSend),
			revSend: clampStrict(m.revSend, 0, 100, d.revSend),
			tune: clampStrict(m.tune, -12, 12, d.tune),
			decay: clampStrict(m.decay, 0, 100, d.decay),
			mute: m.mute === true,
			solo: m.solo === true
		};
	}
	return base;
}

function sanitizePatternV2(raw: unknown, idx: number): PatternV2 | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	const rawDrums = o.drums && typeof o.drums === 'object' && !Array.isArray(o.drums) ? (o.drums as Record<string, unknown>) : null;
	if (!rawDrums) return null;

	const drums = {} as Record<GrooveboxDrumTrackId, DrumStepV2[]>;
	for (const tr of GROOVEBOX_DRUM_TRACKS) {
		const arr = Object.prototype.hasOwnProperty.call(rawDrums, tr) ? rawDrums[tr] : null;
		drums[tr] = Array.from({ length: GROOVEBOX_V2_STEPS }, (_, s) =>
			Array.isArray(arr) ? sanitizeDrumStep(arr[s]) : emptyDrumStepV2()
		);
	}

	const readMel = (key: GrooveboxV2MelodicTrackId): MelodicStepV2[] => {
		const arr = Object.prototype.hasOwnProperty.call(o, key) ? o[key] : null;
		return Array.from({ length: GROOVEBOX_V2_STEPS }, (_, s) =>
			Array.isArray(arr) ? sanitizeMelStep(arr[s]) : emptyMelodicStepV2()
		);
	};

	const rawOct = isStrictNum(o.octaveOffset) ? Math.max(-1, Math.min(1, Math.round(o.octaveOffset))) : 0;
	return {
		id: sanitizeId(o.id, `p_${idx}`),
		name: sanitizeTitle(o.name, GROOVEBOX_PATTERN_LABELS[idx] ?? `P${idx + 1}`, 24),
		octaveOffset: normZero(rawOct) as -1 | 0 | 1,
		drums,
		bass: readMel('bass'),
		lead: readMel('lead'),
		chord: readMel('chord')
	};
}

/**
 * Defensive sanitizer for untrusted JSON / localStorage / share-code imports:
 * - Rejects non-objects, arrays, prototype-polluting keys, wrong version.
 * - Strictly requires `typeof === 'number' && Number.isFinite` (blocks `Number(null/""/false/[])`).
 * - Normalizes `-0` to `0`, strips C0/C1/bidi/zero-width chars from strings.
 */
export function sanitizeProjectV2(raw: unknown): GrooveboxProjectV2 | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (o.v !== 2) return null;
	if (!Array.isArray(o.patterns) || o.patterns.length < 1 || o.patterns.length > GROOVEBOX_V2_MAX_PATTERNS) {
		return null;
	}
	if (!isStrictNum(o.bpm)) return null;

	const patterns: PatternV2[] = [];
	for (let i = 0; i < o.patterns.length; i++) {
		const p = sanitizePatternV2(o.patterns[i], i);
		if (!p) return null;
		patterns.push(p);
	}
	while (patterns.length < GROOVEBOX_V2_MIN_PATTERNS) {
		patterns.push(createEmptyPatternV2(GROOVEBOX_PATTERN_LABELS[patterns.length] ?? 'B', `p_${patterns.length}`));
	}

	const rawKnobs = o.knobs && typeof o.knobs === 'object' && !Array.isArray(o.knobs) ? (o.knobs as Record<string, unknown>) : {};
	const knobs: GlobalKnobsV2 = {
		cutoff: clampStrict(rawKnobs.cutoff, 0, 100, 50),
		reso: clampStrict(rawKnobs.reso, 0, 100, 40),
		decay: clampStrict(rawKnobs.decay, 0, 100, 55),
		swing: clampStrict(rawKnobs.swing, 0, 100, 10),
		sidechain: clampStrict(rawKnobs.sidechain, 0, 100, 35),
		drive: clampStrict(rawKnobs.drive, 0, 100, 18),
		tilt: clampStrict(rawKnobs.tilt, 0, 100, 50),
		revDecay: clampStrict(rawKnobs.revDecay, 0, 100, 42)
	};

	const kit: GrooveboxKitId =
		typeof o.kit === 'string' && VALID_KITS.has(o.kit) ? (o.kit as GrooveboxKitId) : 'club909';
	const scaleId = clampStrict(o.scaleId, 0, GROOVEBOX_SCALES.length - 1, 0) as GrooveboxScaleId;

	const arrangement: SongEntryV2[] = [];
	if (Array.isArray(o.arrangement)) {
		for (const item of o.arrangement.slice(0, GROOVEBOX_V2_MAX_ARRANGEMENT)) {
			if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
			const e = item as Record<string, unknown>;
			if (!isStrictNum(e.patternIdx)) continue;
			const pi = clampStrict(e.patternIdx, 0, patterns.length - 1, 0);
			const repRaw = isStrictNum(e.repeats) ? Math.round(e.repeats) : 1;
			const repeats: SongRepeatCount = repRaw === 4 ? 4 : repRaw === 2 ? 2 : 1;
			arrangement.push({ patternIdx: pi, repeats });
		}
	}
	if (arrangement.length === 0) {
		arrangement.push({ patternIdx: 0, repeats: 1 });
	}

	return {
		v: 2,
		id: sanitizeId(o.id, `trk_${Date.now().toString(36)}`),
		title: sanitizeTitle(o.title, 'Imported Beat', 40),
		presetId: sanitizeId(o.presetId, 'custom').slice(0, 16),
		bpm: clampStrict(o.bpm, GROOVEBOX_V2_MIN_BPM, GROOVEBOX_V2_MAX_BPM, 128),
		kit,
		scaleId,
		knobs,
		mix: sanitizeMix(o.mix),
		patterns,
		activeEditIdx: clampStrict(o.activeEditIdx, 0, patterns.length - 1, 0),
		arrangement,
		ghostKick: o.ghostKick === true,
		seed: clampStrict(o.seed, 1, 0x7fffffff, 1337),
		updatedAt: isStrictNum(o.updatedAt) && o.updatedAt >= 0 ? normZero(Math.floor(o.updatedAt)) : Date.now(),
		rev: clampStrict(o.rev, 1, 0x7fffffff, 1)
	};
}

/** Returns chord triad semitone offsets for diatonic degree `0..7` (`I..vii° + I↑`). */
export function getDiatonicChordMidis(scaleId: GrooveboxScaleId, degree: number, octaveOffset = 0): [number, number, number] {
	const sc = GROOVEBOX_SCALES[scaleId] ?? GROOVEBOX_SCALES[0];
	const len = sc.intervals.length;
	const safeDeg = Math.max(0, Math.min(14, Math.round(degree)));
	const tone = (offsetDeg: number): number => {
		const d = safeDeg + offsetDeg;
		const oct = Math.floor(d / len);
		const idx = ((d % len) + len) % len;
		return sc.rootMidi + (oct + 1 + octaveOffset) * 12 + sc.intervals[idx];
	};
	return [tone(0), tone(2), tone(4)];
}

export function getDiatonicChordRoman(degree: number): string {
	const labels = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°', 'I↑'];
	return labels[((degree % labels.length) + labels.length) % labels.length];
}
