// src/lib/game/activities/grooveboxBinaryCodec.ts
/**
 * Shared sparse-binary codec for GrooveboxProjectV2:
 * - Used by both `grooveboxLibrary.ts` (C5 sharded localStorage) and `grooveboxShareV2.ts` (C8 PO98V2: codes).
 * - Typical 2–4 pattern track = ~600B–2.5KB; full 8-pattern dense track stays well under 9 KB UTF-16.
 * - Strict bounds checking on every read; rejects truncated, trailing-garbage, or malformed payloads.
 */

import { GROOVEBOX_DRUM_TRACKS, GROOVEBOX_KITS, type DrumStepVal, type GrooveboxKitId, type GrooveboxScaleId } from './grooveboxModel';
import {
	GROOVEBOX_V2_MAX_ARRANGEMENT,
	GROOVEBOX_V2_MAX_BPM,
	GROOVEBOX_V2_MAX_PATTERNS,
	GROOVEBOX_V2_MIN_BPM,
	GROOVEBOX_V2_STEPS,
	GROOVEBOX_V2_TRACKS,
	createEmptyPatternV2,
	defaultTrackMix,
	sanitizeProjectV2,
	type GrooveboxProjectV2,
	type GrooveboxV2TrackId,
	type RatchetCount,
	type SongRepeatCount
} from './grooveboxProjectV2';

const MAGIC_0 = 0x50; // 'P'
const MAGIC_1 = 0x39; // '9'
const FORMAT_VER = 2;
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < B64URL.length; i++) B64URL_REV[B64URL.charCodeAt(i)] = i;

const MAX_BINARY_BYTES = 16 * 1024;

class ByteWriter {
	private bytes: number[] = [];
	u8(v: number): void {
		this.bytes.push(v & 0xff);
	}
	u16(v: number): void {
		const n = v & 0xffff;
		this.bytes.push((n >> 8) & 0xff, n & 0xff);
	}
	u32(v: number): void {
		const n = v >>> 0;
		this.bytes.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
	}
	str8(s: string, maxBytes: number): void {
		const enc = new TextEncoder().encode(s).subarray(0, maxBytes);
		this.u8(enc.length);
		for (let i = 0; i < enc.length; i++) this.bytes.push(enc[i]);
	}
	finish(): Uint8Array {
		return new Uint8Array(this.bytes);
	}
}

class ByteReader {
	pos = 0;
	constructor(private data: Uint8Array) {}
	remaining(): number {
		return this.data.length - this.pos;
	}
	u8(): number | null {
		if (this.pos + 1 > this.data.length) return null;
		return this.data[this.pos++];
	}
	u16(): number | null {
		if (this.pos + 2 > this.data.length) return null;
		const hi = this.data[this.pos++];
		const lo = this.data[this.pos++];
		return (hi << 8) | lo;
	}
	u32(): number | null {
		if (this.pos + 4 > this.data.length) return null;
		const v =
			((this.data[this.pos] << 24) |
				(this.data[this.pos + 1] << 16) |
				(this.data[this.pos + 2] << 8) |
				this.data[this.pos + 3]) >>>
			0;
		this.pos += 4;
		return v;
	}
	str8(maxBytes: number): string | null {
		const len = this.u8();
		if (len === null || len > maxBytes || this.pos + len > this.data.length) return null;
		const slice = this.data.subarray(this.pos, this.pos + len);
		this.pos += len;
		return new TextDecoder().decode(slice);
	}
}

export function encodeBytesToB64Url(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i += 3) {
		const b0 = bytes[i];
		const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
		const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
		const t = (b0 << 16) | (b1 << 8) | b2;
		out += B64URL[(t >> 18) & 63];
		out += B64URL[(t >> 12) & 63];
		if (i + 1 < bytes.length) out += B64URL[(t >> 6) & 63];
		if (i + 2 < bytes.length) out += B64URL[t & 63];
	}
	return out;
}

export function decodeB64UrlToBytes(str: string, maxBytes = MAX_BINARY_BYTES): Uint8Array | null {
	if (!str || str.length % 4 === 1) return null;
	const estLen = Math.floor((str.length * 3) / 4);
	if (estLen > maxBytes) return null;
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
		const t = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
		out.push((t >> 16) & 0xff);
		if (c2 >= 0) out.push((t >> 8) & 0xff);
		if (c3 >= 0) out.push(t & 0xff);
	}
	return new Uint8Array(out);
}

/** Encodes a `GrooveboxProjectV2` into compact sparse binary bytes. */
export function encodeProjectV2Binary(proj: GrooveboxProjectV2): Uint8Array {
	const w = new ByteWriter();
	w.u8(MAGIC_0);
	w.u8(MAGIC_1);
	w.u8(FORMAT_VER);
	w.str8(proj.id, 36);
	w.str8(proj.title, 40);
	w.str8(proj.presetId, 16);
	w.u8(Math.max(GROOVEBOX_V2_MIN_BPM, Math.min(GROOVEBOX_V2_MAX_BPM, proj.bpm)));
	const kitIdx = Math.max(0, GROOVEBOX_KITS.findIndex((k) => k.id === proj.kit));
	w.u8((kitIdx << 4) | (proj.scaleId & 0x0f));
	w.u8((proj.ghostKick ? 0x80 : 0) | (proj.activeEditIdx & 0x07));
	w.u32(proj.seed >>> 0);

	// 8 global knobs
	w.u8(proj.knobs.cutoff);
	w.u8(proj.knobs.reso);
	w.u8(proj.knobs.decay);
	w.u8(proj.knobs.swing);
	w.u8(proj.knobs.sidechain);
	w.u8(proj.knobs.drive);
	w.u8(proj.knobs.tilt);
	w.u8(proj.knobs.revDecay);

	// 7-track mix (7 * 7 = 49B)
	for (const tr of GROOVEBOX_V2_TRACKS) {
		const m = proj.mix[tr];
		w.u8(m.vol);
		w.u8(m.pan + 100);
		w.u8(m.dubSend);
		w.u8(m.revSend);
		w.u8(m.tune + 12);
		w.u8(m.decay);
		w.u8((m.mute ? 1 : 0) | (m.solo ? 2 : 0));
	}

	// Sparse patterns
	const patCount = Math.min(GROOVEBOX_V2_MAX_PATTERNS, proj.patterns.length);
	w.u8(patCount);
	for (let p = 0; p < patCount; p++) {
		const pat = proj.patterns[p];
		w.str8(pat.name, 24);
		w.u8(pat.octaveOffset + 1);

		// 4 drum tracks: 16-bit mask + only active steps (3 bytes each)
		for (const tr of GROOVEBOX_DRUM_TRACKS) {
			let mask = 0;
			const active: Array<{ v: DrumStepVal; vel: number; prob: number; ratchet: RatchetCount }> = [];
			for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
				const st = pat.drums[tr][s];
				if (st.v > 0) {
					mask |= 1 << s;
					active.push(st);
				}
			}
			w.u16(mask);
			for (const st of active) {
				const isDefault = st.prob === 100 && st.ratchet === 1;
				w.u8(((st.v & 3) << 5) | (((st.ratchet - 1) & 3) << 3) | (isDefault ? 0 : 1));
				w.u8(st.vel);
				if (!isDefault) w.u8(st.prob);
			}
		}

		// 3 melodic tracks: 16-bit mask + only active steps (2..4 bytes each)
		for (const tr of ['bass', 'lead', 'chord'] as const) {
			let mask = 0;
			const active = [];
			for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
				const st = pat[tr][s];
				if (st.on) {
					mask |= 1 << s;
					active.push(st);
				}
			}
			w.u16(mask);
			for (const st of active) {
				const hasExtra = st.prob !== 100 || st.ratchet !== 1 || st.gate !== 1;
				w.u8(
					(st.degree & 0x0f) |
						(st.accent ? 0x10 : 0) |
						(st.slide ? 0x20 : 0) |
						(hasExtra ? 0x40 : 0)
				);
				w.u8(st.vel);
				if (hasExtra) {
					w.u8(st.prob);
					w.u8((((st.ratchet - 1) & 3) << 4) | ((st.gate - 1) & 3));
				}
			}
		}
	}

	// Arrangement chain (1 byte per entry: patternIdx 0..7 in low 3b, repeat code 0/1/2 in bits 4..5)
	const arr = proj.arrangement.slice(0, GROOVEBOX_V2_MAX_ARRANGEMENT);
	w.u8(arr.length);
	for (const e of arr) {
		const repCode = e.repeats === 4 ? 2 : e.repeats === 2 ? 1 : 0;
		w.u8((e.patternIdx & 0x07) | (repCode << 4));
	}

	return w.finish();
}

export function decodeProjectV2Binary(bytes: Uint8Array, fallbackId?: string): GrooveboxProjectV2 | null {
	if (!bytes || bytes.length < 20 || bytes.length > MAX_BINARY_BYTES) return null;
	const r = new ByteReader(bytes);
	if (r.u8() !== MAGIC_0 || r.u8() !== MAGIC_1 || r.u8() !== FORMAT_VER) return null;

	const id = r.str8(36);
	const title = r.str8(40);
	const presetId = r.str8(16);
	const bpm = r.u8();
	const kitScale = r.u8();
	const flags = r.u8();
	const seed = r.u32();
	if (id === null || title === null || presetId === null || bpm === null || kitScale === null || flags === null || seed === null) {
		return null;
	}

	const kitIdx = (kitScale >> 4) & 0x0f;
	const scaleId = (kitScale & 0x0f) as GrooveboxScaleId;
	const kit: GrooveboxKitId = GROOVEBOX_KITS[Math.min(GROOVEBOX_KITS.length - 1, kitIdx)]?.id ?? 'club909';

	const kVals: number[] = [];
	for (let i = 0; i < 8; i++) {
		const v = r.u8();
		if (v === null) return null;
		kVals.push(v);
	}

	const mix = defaultTrackMix();
	for (const tr of GROOVEBOX_V2_TRACKS as readonly GrooveboxV2TrackId[]) {
		const vol = r.u8();
		const pan = r.u8();
		const dubSend = r.u8();
		const revSend = r.u8();
		const tune = r.u8();
		const decay = r.u8();
		const ms = r.u8();
		if (vol === null || pan === null || dubSend === null || revSend === null || tune === null || decay === null || ms === null) {
			return null;
		}
		mix[tr] = {
			vol,
			pan: pan - 100,
			dubSend,
			revSend,
			tune: tune - 12,
			decay,
			mute: (ms & 1) !== 0,
			solo: (ms & 2) !== 0
		};
	}

	const patCount = r.u8();
	if (patCount === null || patCount < 1 || patCount > GROOVEBOX_V2_MAX_PATTERNS) return null;
	const patterns = [];
	for (let p = 0; p < patCount; p++) {
		const pName = r.str8(24);
		const octRaw = r.u8();
		if (pName === null || octRaw === null) return null;
		const pat = createEmptyPatternV2(pName, `p_${p}`);
		pat.octaveOffset = Math.max(-1, Math.min(1, octRaw - 1)) as -1 | 0 | 1;

		for (const tr of GROOVEBOX_DRUM_TRACKS) {
			const mask = r.u16();
			if (mask === null) return null;
			for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
				if ((mask & (1 << s)) === 0) continue;
				const f = r.u8();
				const vel = r.u8();
				if (f === null || vel === null) return null;
				const hasProb = (f & 1) !== 0;
				const prob = hasProb ? r.u8() : 100;
				if (prob === null) return null;
				pat.drums[tr][s] = {
					v: Math.min(2, (f >> 5) & 3) as DrumStepVal,
					vel,
					prob,
					ratchet: (((f >> 3) & 3) + 1) as RatchetCount
				};
			}
		}

		for (const tr of ['bass', 'lead', 'chord'] as const) {
			const mask = r.u16();
			if (mask === null) return null;
			for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
				if ((mask & (1 << s)) === 0) continue;
				const f = r.u8();
				const vel = r.u8();
				if (f === null || vel === null) return null;
				let prob = 100;
				let ratchet: RatchetCount = 1;
				let gate = 1;
				if ((f & 0x40) !== 0) {
					const pr = r.u8();
					const rg = r.u8();
					if (pr === null || rg === null) return null;
					prob = pr;
					ratchet = (((rg >> 4) & 3) + 1) as RatchetCount;
					gate = (rg & 3) + 1;
				}
				pat[tr][s] = {
					on: true,
					degree: f & 0x0f,
					accent: (f & 0x10) !== 0,
					slide: (f & 0x20) !== 0,
					vel,
					prob,
					ratchet,
					gate
				};
			}
		}
		patterns.push(pat);
	}

	const arrLen = r.u8();
	if (arrLen === null || arrLen > GROOVEBOX_V2_MAX_ARRANGEMENT) return null;
	const arrangement = [];
	for (let i = 0; i < arrLen; i++) {
		const b = r.u8();
		if (b === null) return null;
		const repCode = (b >> 4) & 3;
		const repeats: SongRepeatCount = repCode === 2 ? 4 : repCode === 1 ? 2 : 1;
		arrangement.push({ patternIdx: b & 0x07, repeats });
	}
	if (r.remaining() !== 0) return null;

	return sanitizeProjectV2({
		v: 2,
		id: id || fallbackId || `trk_${Date.now().toString(36)}`,
		title,
		presetId,
		bpm,
		kit,
		scaleId,
		knobs: {
			cutoff: kVals[0],
			reso: kVals[1],
			decay: kVals[2],
			swing: kVals[3],
			sidechain: kVals[4],
			drive: kVals[5],
			tilt: kVals[6],
			revDecay: kVals[7]
		},
		mix,
		patterns,
		activeEditIdx: flags & 0x07,
		arrangement,
		ghostKick: (flags & 0x80) !== 0,
		seed: seed || 1337,
		updatedAt: Date.now(),
		rev: 1
	});
}

export function encodeProjectV2ToCompactString(proj: GrooveboxProjectV2): string {
	return encodeBytesToB64Url(encodeProjectV2Binary(proj));
}

export function decodeProjectV2FromCompactString(str: string, fallbackId?: string): GrooveboxProjectV2 | null {
	const bytes = decodeB64UrlToBytes(str);
	if (!bytes) return null;
	return decodeProjectV2Binary(bytes, fallbackId);
}
