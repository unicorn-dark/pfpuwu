// src/lib/game/activities/grooveboxMidi.ts
/**
 * C10 Pure Export-Only Standard MIDI File (SMF Type 1) writer:
 * - PPQ = 480, Track 0 tempo/time-sig/title meta track.
 * - Ch 10 GM Drums (bd=36, sd=38, hh=42/46, cp=39), Ch 1 bass, Ch 2 lead, Ch 3 chord.
 * - Velocity, legato CC65 (portamento slide), subdivided ratchets (2x–4x).
 * - Hard safety cap: 128 bars max. (.mid import is intentionally out of scope for v2.0.)
 */

import { scaleDegreeToMidi } from './grooveboxModel';
import { GROOVEBOX_V2_STEPS, getDiatonicChordMidis, type GrooveboxProjectV2 } from './grooveboxProjectV2';

export const MIDI_PPQ = 480;
export const MIDI_MAX_BARS = 128;
const TICKS_PER_16TH = MIDI_PPQ / 4; // 120

interface MidiEvent {
	tick: number;
	bytes: number[];
}

function writeVarLen(out: number[], val: number): void {
	let v = Math.max(0, Math.floor(val));
	const stack = [v & 0x7f];
	while ((v >>= 7) > 0) stack.push((v & 0x7f) | 0x80);
	for (let i = stack.length - 1; i >= 0; i--) out.push(stack[i]);
}

function u16be(n: number): number[] {
	return [(n >> 8) & 0xff, n & 0xff];
}

function u32be(n: number): number[] {
	return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function asciiBytes(s: string): number[] {
	const enc = new TextEncoder().encode(s);
	return Array.from(enc);
}

function buildTrackChunk(events: MidiEvent[]): number[] {
	const sorted = events.slice().sort((a, b) => a.tick - b.tick);
	const data: number[] = [];
	let prevTick = 0;
	for (const ev of sorted) {
		const dt = Math.max(0, Math.round(ev.tick) - prevTick);
		prevTick = Math.max(prevTick, Math.round(ev.tick));
		writeVarLen(data, dt);
		for (const b of ev.bytes) data.push(b & 0xff);
	}
	// End of track meta event
	writeVarLen(data, 0);
	data.push(0xff, 0x2f, 0x00);
	return [...asciiBytes('MTrk'), ...u32be(data.length), ...data];
}

export function exportProjectToMidi(
	proj: GrooveboxProjectV2,
	mode: 'pattern' | 'song' = 'song'
): Uint8Array {
	const barsList: number[] = [];
	if (mode === 'pattern') {
		barsList.push(Math.max(0, Math.min(proj.patterns.length - 1, proj.activeEditIdx)));
	} else {
		for (const e of proj.arrangement) {
			const idx = Math.max(0, Math.min(proj.patterns.length - 1, e.patternIdx));
			for (let r = 0; r < e.repeats; r++) {
				if (barsList.length >= MIDI_MAX_BARS) break;
				barsList.push(idx);
			}
			if (barsList.length >= MIDI_MAX_BARS) break;
		}
	}
	if (barsList.length === 0) barsList.push(0);

	const bpm = Math.max(60, Math.min(200, Math.round(proj.bpm)));
	const usPerBeat = Math.round(60_000_000 / bpm);

	// Track 0: Tempo, 4/4 Time Sig, Track Name
	const titleBytes = asciiBytes(proj.title.slice(0, 40));
	const metaEvents: MidiEvent[] = [
		{ tick: 0, bytes: [0xff, 0x03, titleBytes.length, ...titleBytes] },
		{ tick: 0, bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 24, 8] },
		{ tick: 0, bytes: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff] }
	];

	const drumEvents: MidiEvent[] = []; // Ch 10 (0x99 / 0x89)
	const bassEvents: MidiEvent[] = []; // Ch 1 (0x90 / 0x80)
	const leadEvents: MidiEvent[] = []; // Ch 2 (0x91 / 0x81)
	const chordEvents: MidiEvent[] = []; // Ch 3 (0x92 / 0x82)

	const pushNote = (list: MidiEvent[], ch: number, tick: number, note: number, vel: number, durTicks: number) => {
		const n = Math.max(0, Math.min(127, Math.round(note)));
		const v = Math.max(1, Math.min(127, Math.round(vel)));
		const d = Math.max(12, Math.round(durTicks));
		list.push({ tick, bytes: [0x90 | ch, n, v] });
		list.push({ tick: tick + d, bytes: [0x80 | ch, n, 0] });
	};

	let barTick = 0;
	for (const patIdx of barsList) {
		const pat = proj.patterns[patIdx] ?? proj.patterns[0];
		for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
			const swingTicks = s % 2 === 1 ? Math.round((proj.knobs.swing / 100) * 0.42 * TICKS_PER_16TH) : 0;
			const baseTick = barTick + s * TICKS_PER_16TH + swingTicks;

			// Drums (GM Ch 10 = index 9)
			const drumMap: Array<['bd' | 'sd' | 'hh' | 'cp', number]> = [
				['bd', 36],
				['sd', 38],
				['hh', 42],
				['cp', 39]
			];
			for (const [tr, defaultNote] of drumMap) {
				const ds = pat.drums[tr][s];
				if (!ds || ds.v === 0) continue;
				const note = tr === 'hh' && ds.v === 2 ? 46 : defaultNote;
				const rCount = Math.max(1, Math.min(4, ds.ratchet));
				const subDur = Math.floor(TICKS_PER_16TH / rCount);
				for (let r = 0; r < rCount; r++) {
					pushNote(drumEvents, 9, baseTick + r * subDur, note, r === 0 ? ds.vel : Math.round(ds.vel * 0.8), subDur - 8);
				}
			}

			// Bass (Ch 1 = 0) with CC65 legato/portamento slide
			const bs = pat.bass[s];
			if (bs?.on) {
				const note = scaleDegreeToMidi(proj.scaleId, bs.degree, pat.octaveOffset) + proj.mix.bass.tune;
				bassEvents.push({ tick: Math.max(0, baseTick - 1), bytes: [0xb0, 65, bs.slide ? 127 : 0] });
				const rCount = Math.max(1, Math.min(4, bs.ratchet));
				const subDur = Math.floor((TICKS_PER_16TH * bs.gate) / rCount);
				for (let r = 0; r < rCount; r++) {
					pushNote(bassEvents, 0, baseTick + r * subDur, note, bs.vel, subDur - 10);
				}
			}

			// Lead (Ch 2 = 1)
			const ls = pat.lead[s];
			if (ls?.on) {
				const note = scaleDegreeToMidi(proj.scaleId, ls.degree, 1 + pat.octaveOffset) + proj.mix.lead.tune;
				leadEvents.push({ tick: Math.max(0, baseTick - 1), bytes: [0xb1, 65, ls.slide ? 127 : 0] });
				pushNote(leadEvents, 1, baseTick, note, ls.vel, TICKS_PER_16TH * ls.gate - 10);
			}

			// Chords (Ch 3 = 2)
			const cs = pat.chord[s];
			if (cs?.on) {
				const midis = getDiatonicChordMidis(proj.scaleId, cs.degree, pat.octaveOffset);
				for (const m of midis) {
					pushNote(chordEvents, 2, baseTick, m + proj.mix.chord.tune, cs.vel, TICKS_PER_16TH * cs.gate - 12);
				}
			}
		}
		barTick += GROOVEBOX_V2_STEPS * TICKS_PER_16TH;
	}

	const tracks = [
		buildTrackChunk(metaEvents),
		buildTrackChunk(drumEvents),
		buildTrackChunk(bassEvents),
		buildTrackChunk(leadEvents),
		buildTrackChunk(chordEvents)
	];

	const header = [
		...asciiBytes('MThd'),
		...u32be(6),
		...u16be(1), // SMF Type 1
		...u16be(tracks.length),
		...u16be(MIDI_PPQ)
	];

	const allBytes = [...header];
	for (const tr of tracks) allBytes.push(...tr);
	return new Uint8Array(allBytes);
}
