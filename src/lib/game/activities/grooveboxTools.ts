// src/lib/game/activities/grooveboxTools.ts
/**
 * Pure pattern generation & editing tools for PO-98 Synth Studio v2:
 * Euclidean rhythms, fill every N, shift/rotate, reverse, copy/paste,
 * velocity humanize (seeded), transpose melodic, double-to-next-slot, clear.
 */

import { GROOVEBOX_DRUM_TRACKS, type DrumStepVal, type GrooveboxDrumTrackId } from './grooveboxModel';
import {
	GROOVEBOX_PATTERN_LABELS,
	GROOVEBOX_V2_MAX_PATTERNS,
	GROOVEBOX_V2_STEPS,
	cloneDrumStepV2,
	cloneMelodicStepV2,
	clonePatternV2,
	createEmptyPatternV2,
	emptyDrumStepV2,
	emptyMelodicStepV2,
	type DrumStepV2,
	type GrooveboxProjectV2,
	type GrooveboxV2MelodicTrackId,
	type GrooveboxV2TrackId,
	type MelodicStepV2,
	type PatternV2
} from './grooveboxProjectV2';

function makeMulberry32(seed: number): () => number {
	let t = seed >>> 0;
	return () => {
		t = (t + 0x6d2b79f5) >>> 0;
		let r = Math.imul(t ^ (t >>> 15), 1 | t);
		r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
		return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
	};
}

/** Bjorklund-style Euclidean pulse generator distributed across `steps`. */
export function euclidean(steps: number, pulses: number, rotation = 0): boolean[] {
	const safeSteps = Math.max(1, Math.round(steps));
	const out = new Array<boolean>(safeSteps).fill(false);
	const p = Math.max(0, Math.min(safeSteps, Math.round(pulses)));
	if (p === 0) return out;
	for (let i = 0; i < safeSteps; i++) {
		const hit = Math.floor((i * p) / safeSteps) !== Math.floor(((i - 1) * p) / safeSteps);
		const idx = (((i + rotation) % safeSteps) + safeSteps) % safeSteps;
		out[idx] = hit;
	}
	return out;
}

function isDrumTrack(tr: GrooveboxV2TrackId): tr is GrooveboxDrumTrackId {
	return (GROOVEBOX_DRUM_TRACKS as readonly string[]).includes(tr);
}

export function generateEuclidean(
	pat: PatternV2,
	trackId: GrooveboxV2TrackId,
	pulses: number,
	rotation = 0,
	accent = false
): PatternV2 {
	const next = clonePatternV2(pat);
	const hits = euclidean(GROOVEBOX_V2_STEPS, pulses, rotation);
	if (isDrumTrack(trackId)) {
		next.drums[trackId] = hits.map((on) => ({
			v: (on ? (accent ? 2 : 1) : 0) as DrumStepVal,
			vel: on ? (accent ? 124 : 96) : 100,
			prob: 100,
			ratchet: 1
		}));
	} else {
		const defaultDeg = trackId === 'lead' ? 7 : 0;
		next[trackId] = hits.map((on, i) =>
			on
				? {
						...emptyMelodicStepV2(),
						on: true,
						degree: defaultDeg + (i % 4 === 0 ? 0 : 2),
						accent: accent && i % 4 === 0,
						vel: accent ? 118 : 96,
						gate: trackId === 'chord' ? 2 : 1
					}
				: emptyMelodicStepV2()
		);
	}
	return next;
}

export function fillEveryN(
	pat: PatternV2,
	trackId: GrooveboxV2TrackId,
	n: number,
	offset = 0,
	accent = false
): PatternV2 {
	const next = clonePatternV2(pat);
	const step = Math.max(1, Math.min(GROOVEBOX_V2_STEPS, Math.round(n)));
	const off = ((Math.round(offset) % step) + step) % step;
	for (let i = 0; i < GROOVEBOX_V2_STEPS; i++) {
		const on = i % step === off;
		if (isDrumTrack(trackId)) {
			next.drums[trackId][i] = on
				? { v: accent ? 2 : 1, vel: accent ? 122 : 98, prob: 100, ratchet: 1 }
				: emptyDrumStepV2();
		} else {
			next[trackId][i] = on
				? {
						...emptyMelodicStepV2(),
						on: true,
						degree: trackId === 'lead' ? 7 : 0,
						accent,
						vel: accent ? 118 : 96,
						gate: trackId === 'chord' ? 2 : 1
					}
				: emptyMelodicStepV2();
		}
	}
	return next;
}

function rotateArray<T>(arr: readonly T[], delta: number): T[] {
	const len = arr.length;
	const shift = (((Math.round(delta) % len) + len) % len);
	return arr.map((_, i) => arr[(i - shift + len) % len]);
}

export function shiftSteps(pat: PatternV2, trackId: GrooveboxV2TrackId, delta: number): PatternV2 {
	const next = clonePatternV2(pat);
	if (isDrumTrack(trackId)) {
		next.drums[trackId] = rotateArray(next.drums[trackId], delta);
	} else {
		next[trackId] = rotateArray(next[trackId], delta);
	}
	return next;
}

export function rotateBank(pat: PatternV2, delta: number): PatternV2 {
	const next = clonePatternV2(pat);
	for (const tr of GROOVEBOX_DRUM_TRACKS) {
		next.drums[tr] = rotateArray(next.drums[tr], delta);
	}
	next.bass = rotateArray(next.bass, delta);
	next.lead = rotateArray(next.lead, delta);
	next.chord = rotateArray(next.chord, delta);
	return next;
}

export function reverseBank(pat: PatternV2, trackId?: GrooveboxV2TrackId): PatternV2 {
	const next = clonePatternV2(pat);
	const targets: GrooveboxV2TrackId[] = trackId
		? [trackId]
		: [...GROOVEBOX_DRUM_TRACKS, 'bass', 'lead', 'chord'];
	for (const tr of targets) {
		if (isDrumTrack(tr)) next.drums[tr].reverse();
		else next[tr].reverse();
	}
	return next;
}

export function copyPattern(pat: PatternV2): PatternV2 {
	return clonePatternV2(pat);
}

export function pastePattern(dest: PatternV2, src: PatternV2): PatternV2 {
	const cloned = clonePatternV2(src);
	return { ...cloned, id: dest.id, name: dest.name };
}

export type CopiedTrackData =
	| { kind: 'drum'; steps: DrumStepV2[] }
	| { kind: 'melodic'; steps: MelodicStepV2[] };

export function copyTrack(pat: PatternV2, trackId: GrooveboxV2TrackId): CopiedTrackData {
	if (isDrumTrack(trackId)) {
		return { kind: 'drum', steps: pat.drums[trackId].map(cloneDrumStepV2) };
	}
	return { kind: 'melodic', steps: pat[trackId].map(cloneMelodicStepV2) };
}

export function pasteTrack(dest: PatternV2, trackId: GrooveboxV2TrackId, data: CopiedTrackData): PatternV2 {
	const next = clonePatternV2(dest);
	if (isDrumTrack(trackId) && data.kind === 'drum') {
		next.drums[trackId] = data.steps.slice(0, GROOVEBOX_V2_STEPS).map(cloneDrumStepV2);
	} else if (!isDrumTrack(trackId) && data.kind === 'melodic') {
		next[trackId] = data.steps.slice(0, GROOVEBOX_V2_STEPS).map(cloneMelodicStepV2);
	}
	return next;
}

export function humanizeVelocities(pat: PatternV2, amount = 18, seed = 42): PatternV2 {
	const rng = makeMulberry32(seed);
	const amt = Math.max(0, Math.min(60, Math.round(amount)));
	const next = clonePatternV2(pat);
	const jitter = (vel: number) => Math.max(24, Math.min(127, Math.round(vel + (rng() * 2 - 1) * amt)));
	for (const tr of GROOVEBOX_DRUM_TRACKS) {
		for (const s of next.drums[tr]) {
			if (s.v > 0) s.vel = jitter(s.vel);
		}
	}
	for (const tr of ['bass', 'lead', 'chord'] as const) {
		for (const s of next[tr]) {
			if (s.on) s.vel = jitter(s.vel);
		}
	}
	return next;
}

export function transposeMelodic(
	pat: PatternV2,
	trackId: GrooveboxV2MelodicTrackId,
	delta: number
): PatternV2 {
	const next = clonePatternV2(pat);
	for (const s of next[trackId]) {
		if (s.on) {
			s.degree = Math.max(0, Math.min(14, s.degree + Math.round(delta)));
		}
	}
	return next;
}

/** Clones pattern `srcIdx` into the next free slot (expanding up to 8 slots `A–H`). */
export function doubleToNextSlot(
	proj: GrooveboxProjectV2,
	srcIdx: number
): { project: GrooveboxProjectV2; newIdx: number } {
	const safeSrc = Math.max(0, Math.min(proj.patterns.length - 1, srcIdx));
	const src = proj.patterns[safeSrc];
	if (proj.patterns.length >= GROOVEBOX_V2_MAX_PATTERNS) {
		const targetIdx = (safeSrc + 1) % proj.patterns.length;
		const patterns = proj.patterns.slice();
		patterns[targetIdx] = { ...clonePatternV2(src), id: patterns[targetIdx].id, name: patterns[targetIdx].name };
		return { project: { ...proj, patterns, updatedAt: Date.now() }, newIdx: targetIdx };
	}
	const newIdx = proj.patterns.length;
	const label = GROOVEBOX_PATTERN_LABELS[newIdx] ?? `P${newIdx + 1}`;
	const copy: PatternV2 = {
		...clonePatternV2(src),
		id: `p_${Date.now().toString(36)}_${newIdx}`,
		name: label
	};
	return {
		project: {
			...proj,
			patterns: [...proj.patterns, copy],
			updatedAt: Date.now()
		},
		newIdx
	};
}

export function clearPattern(pat: PatternV2): PatternV2 {
	return createEmptyPatternV2(pat.name, pat.id);
}
