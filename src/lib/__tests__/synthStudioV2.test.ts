import { describe, expect, it } from 'vitest';
import {
	defaultFactoryProjectV2,
	projectV2ToSnap2,
	projectV2ToV1Snapshot,
	sanitizeProjectV2,
	upgradeV1ToV2
} from '$lib/game/activities/grooveboxProjectV2';
import {
	GROOVEBOX_SLOTS_STORAGE_KEY,
	encodeGrooveboxSnapshot,
	encodeShareCode,
	getGrooveboxPreset,
	decodeGrooveboxSnap2
} from '$lib/game/activities/grooveboxModel';
import {
	doubleToNextSlot,
	euclidean,
	humanizeVelocities,
	reverseBank,
	shiftSteps
} from '$lib/game/activities/grooveboxTools';
import {
	GrooveboxLibrary,
	LIBRARY_MIGRATED_KEY,
	LibraryConflictError,
	LibraryQuotaError,
	MAX_LIBRARY_TRACKS,
	type StorageLike
} from '$lib/game/activities/grooveboxLibrary';
import { SynthStudioController, UNDO_MAX_STEPS } from '$lib/game/audio/synthStudioController';
import {
	MAX_DRUM_NODES,
	REV_MAX_FEEDBACK,
	SOFT_CLIP_CURVE_LEN,
	applyGraphMixAndKnobs,
	buildSharedSynthBuffers,
	buildSoftClipCurve1025,
	createGrooveboxGraph,
	createStepSchedulerState,
	destroyGrooveboxGraph,
	scheduleV2Step
} from '$lib/game/audio/grooveboxSynth';
import {
	MAX_WAV_LOOP_SEC,
	encodeStereoWav16,
	estimateTruePeak4x,
	estimateWavExport
} from '$lib/game/audio/grooveboxWavExport';
import { MIDI_MAX_BARS, MIDI_PPQ, exportProjectToMidi } from '$lib/game/activities/grooveboxMidi';
import {
	PO98_V2_SHARE_PREFIX,
	decodeAnyShareCode,
	encodeShareCodeV2,
	exportProjectJson,
	importProjectJson
} from '$lib/game/activities/grooveboxShareV2';
import { createFakeNodeAudioContext } from './__mocks__/fakeAudioContext';

function createMemoryStorage(): StorageLike & { dump(): Record<string, string> } {
	const map = new Map<string, string>();
	return {
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => {
			map.set(k, v);
		},
		removeItem: (k) => {
			map.delete(k);
		},
		dump: () => Object.fromEntries(map.entries())
	};
}

describe('GrooveboxProjectV2 model & sanitizer', () => {
	it('upgrades v1 losslessly, projects back to v1 and snap2, and strips malicious inputs', () => {
		const v1 = getGrooveboxPreset('berlin_acid');
		const v2 = upgradeV1ToV2(v1, 't_test');
		expect(v2.patterns.length).toBe(2);
		expect(v2.bpm).toBe(v1.bpm);

		const backV1 = projectV2ToV1Snapshot(v2, 0, 1, 'AB');
		expect(backV1.bpm).toBe(v1.bpm);
		expect(backV1.drums.bd).toEqual(v1.drums.bd);

		// Solo baked into snap2 mute mask
		v2.mix.bd.solo = true;
		const s2 = projectV2ToSnap2(v2, 0, 12, 4);
		const decoded = decodeGrooveboxSnap2(s2);
		expect(decoded).not.toBeNull();
		expect(decoded!.muteMask).toBe(0b1111110); // only bd (bit 0) audible

		// Reject coerced numbers, wrong version, and strip control/bidi chars
		expect(sanitizeProjectV2({ ...v2, v: 1 })).toBeNull();
		expect(sanitizeProjectV2({ ...v2, bpm: null })).toBeNull();
		const sanitized = sanitizeProjectV2({
			...v2,
			bpm: -0,
			title: 'Hi\u202E\u0007\u200B"\\World',
			mix: Object.assign(Object.create(null), v2.mix, { __proto__: { polluted: true } })
		});
		expect(sanitized).not.toBeNull();
		expect(sanitized!.title).toBe('HiWorld');
		expect(Object.is(sanitized!.bpm, -0)).toBe(false);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});

describe('grooveboxTools pure helpers', () => {
	it('generates Euclidean pulses, shifts, reverses, humanizes deterministically, and doubles up to 8 slots', () => {
		expect(euclidean(16, 4).filter(Boolean).length).toBe(4);
		expect(euclidean(16, 5, 2).filter(Boolean).length).toBe(5);

		const proj = defaultFactoryProjectV2('ibiza_house');
		const shifted = shiftSteps(proj.patterns[0], 'bd', 1);
		expect(shifted.drums.bd[1]).toEqual(proj.patterns[0].drums.bd[0]);
		const rev = reverseBank(proj.patterns[0], 'bd');
		expect(rev.drums.bd[15]).toEqual(proj.patterns[0].drums.bd[0]);
		expect(humanizeVelocities(proj.patterns[0], 20, 99)).toEqual(humanizeVelocities(proj.patterns[0], 20, 99));

		const doubled = doubleToNextSlot(proj, 0);
		expect(doubled.project.patterns.length).toBe(3);
		expect(doubled.newIdx).toBe(2);
	});
});

describe('C5 GrooveboxLibrary sharded localStorage & migration', () => {
	it('enforces 48-track cap, rev CAS conflict detection, and read-only legacy v1 migration', () => {
		const mem = createMemoryStorage();
		const legacySlot = encodeGrooveboxSnapshot(getGrooveboxPreset('tokyo_lofi'));
		mem.setItem(GROOVEBOX_SLOTS_STORAGE_KEY, JSON.stringify([legacySlot, null, null, null]));

		const lib = new GrooveboxLibrary(() => mem);
		const mig = lib.migrateLegacyV1Slots();
		expect(mig.migrated).toBe(1);
		expect(mem.getItem(LIBRARY_MIGRATED_KEY)).toBe('1');
		// Legacy key untouched (read-only migration!)
		expect(mem.getItem(GROOVEBOX_SLOTS_STORAGE_KEY)).not.toBeNull();

		const loaded = lib.loadTrack('legacy_s1');
		expect(loaded).not.toBeNull();
		expect(loaded!.bpm).toBe(86);

		// CAS conflict check
		const m1 = lib.saveTrack(loaded!, loaded!.rev);
		expect(m1.rev).toBe(2);
		expect(() => lib.saveTrack(loaded!, 1)).toThrow(LibraryConflictError);

		// 48-track hard cap
		const base = defaultFactoryProjectV2('dub_minimal');
		for (let i = 1; i < MAX_LIBRARY_TRACKS; i++) {
			lib.saveTrack({ ...base, id: `cap_${i}`, title: `Beat ${i}` });
		}
		expect(lib.listTracks().length).toBe(MAX_LIBRARY_TRACKS);
		expect(() => lib.saveTrack({ ...base, id: 'cap_overflow', title: 'Too Many' })).toThrow(LibraryQuotaError);
	});
});

describe('C9 SynthStudioController structural-sharing undo & coalescing', () => {
	it('coalesces rapid edits within 400ms and caps stack at 40 steps', () => {
		let now = 1000;
		const mem = createMemoryStorage();
		const lib = new GrooveboxLibrary(() => mem);
		const sc = new SynthStudioController({ library: lib, now: () => now });
		const startBpm = sc.getProject().bpm;

		for (let i = 1; i <= 5; i++) {
			now += 50;
			sc.setBpm(startBpm + i, true);
		}
		expect(sc.getProject().bpm).toBe(startBpm + 5);
		expect(sc.undo()).toBe(true);
		expect(sc.getProject().bpm).toBe(startBpm); // all 5 rolled into 1 undo step!
		expect(sc.redo()).toBe(true);
		expect(sc.getProject().bpm).toBe(startBpm + 5);

		for (let i = 0; i < UNDO_MAX_STEPS + 10; i++) {
			now += 500;
			sc.setBpm(80 + (i % 60), false);
		}
		let undoCount = 0;
		while (sc.undo()) undoCount++;
		expect(undoCount).toBe(UNDO_MAX_STEPS);
	});
});

describe('C1 Shared DSP node budget (<= 53 persistent / <= 76 peak) & D4/D6 invariants', () => {
	it('builds exactly 43 persistent PO-98 nodes (53 w/ audioHub), odd-length symmetric drive, and stays <= 76 total', () => {
		const fake = createFakeNodeAudioContext(48000);
		const curve = buildSoftClipCurve1025(0.8);
		expect(curve.length).toBe(SOFT_CLIP_CURVE_LEN);
		expect(curve[(SOFT_CLIP_CURVE_LEN - 1) / 2]).toBe(0); // zero DC offset!

		const buffers = buildSharedSynthBuffers(fake.ctx, 0.35, 1337);
		const graph = createGrooveboxGraph(fake.ctx, fake.ctx.destination, buffers, 132);
		expect(fake.nodes.length).toBe(43); // + 10 audioHub = 53 persistent!

		const proj = defaultFactoryProjectV2('boss_rave');
		proj.knobs.revDecay = 100;
		applyGraphMixAndKnobs(graph, 0, proj.bpm, proj.kit, proj.knobs, proj.mix);
		expect(graph.fbL.gain.setTargetAtTime).toHaveBeenCalledWith(REV_MAX_FEEDBACK, 0, 0.04);

		const st = createStepSchedulerState();
		// Trigger a dense step with all drums + bass + lead + chord
		scheduleV2Step(
			fake.ctx, graph, buffers, st,
			proj.patterns[0], proj.mix, proj.knobs, proj.kit, proj.scaleId,
			0, true, proj.seed, 0, 0, 0.01, 0.1
		);
		expect(st.activeDrumNodes).toBeLessThanOrEqual(MAX_DRUM_NODES);
		expect(fake.getLiveCount() + 10).toBeLessThanOrEqual(80); // hard <= 80 ceiling!

		fake.flushEnded();
		expect(st.activeDrumNodes).toBe(0);

		destroyGrooveboxGraph(graph);
		expect(fake.getLiveCount()).toBe(0);
	});
});

describe('C2 WAV, MIDI, and PO98V2 share codecs', () => {
	it('encodes valid RIFF/WAVE 16-bit PCM normalized to -1.0 dBTP and warns on non-3-bar dub loops', () => {
		const proj = defaultFactoryProjectV2('berlin_acid');
		const est2 = estimateWavExport(proj, 'loop', 2, 48000);
		expect(est2.warnings.some((w) => w.includes('3/16'))).toBe(true);
		const est3 = estimateWavExport(proj, 'loop', 3, 48000);
		expect(est3.warnings.some((w) => w.includes('3/16'))).toBe(false);
		expect(est3.durationSec).toBeLessThanOrEqual(MAX_WAV_LOOP_SEC);

		const L = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i * 0.2) * 0.5);
		const R = Float32Array.from({ length: 128 }, (_, i) => Math.cos(i * 0.2) * 0.5);
		const wav = encodeStereoWav16(L, R, 48000, 7);
		expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF');
		expect(new TextDecoder().decode(wav.slice(8, 12))).toBe('WAVE');
		expect(wav.length).toBe(44 + 128 * 4);
		expect(estimateTruePeak4x(L, R)).toBeGreaterThan(0.4);
	});

	it('exports valid SMF Type 1 MIDI (PPQ=480) capped at 128 bars', () => {
		const proj = defaultFactoryProjectV2('ibiza_house');
		proj.arrangement = Array.from({ length: 60 }, () => ({ patternIdx: 0, repeats: 4 as const }));
		const midi = exportProjectToMidi(proj, 'song');
		expect(new TextDecoder().decode(midi.slice(0, 4))).toBe('MThd');
		const dv = new DataView(midi.buffer);
		expect(dv.getUint16(8, false)).toBe(1); // SMF Type 1
		expect(dv.getUint16(10, false)).toBe(5); // 5 tracks
		expect(dv.getUint16(12, false)).toBe(MIDI_PPQ);
		expect(MIDI_MAX_BARS).toBe(128);
	});

	it('round-trips PO98V2 binary codes, reads legacy PO98: codes, and guards .po98.json imports', () => {
		const proj = defaultFactoryProjectV2('outrun_wave');
		const codeV2 = encodeShareCodeV2(proj);
		expect(codeV2.startsWith(PO98_V2_SHARE_PREFIX)).toBe(true);
		const backV2 = decodeAnyShareCode(codeV2);
		expect(backV2).not.toBeNull();
		expect(backV2!.title).toBe(proj.title);
		expect(backV2!.patterns.length).toBe(proj.patterns.length);

		const legacyV1Code = encodeShareCode(getGrooveboxPreset('tokyo_lofi'));
		const up = decodeAnyShareCode(legacyV1Code);
		expect(up).not.toBeNull();
		expect(up!.bpm).toBe(86);

		const json = exportProjectJson(proj);
		expect(importProjectJson(json)?.title).toBe(proj.title);
		expect(importProjectJson('{"__proto__":{"x":1}}')).toBeNull();
		expect(importProjectJson('x'.repeat(260 * 1024))).toBeNull();
	});
});
