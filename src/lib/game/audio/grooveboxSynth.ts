// src/lib/game/audio/grooveboxSynth.ts
/**
 * Shared BaseAudioContext DSP Kernel for PO-98 Synth Studio v2 (D4 + D6 + D7):
 * - Identical signal graph for live `AudioContext` AND offline `OfflineAudioContext` WAV export.
 * - Exact node budget:
 *   - 43 persistent PO-98 nodes (+ 10 `audioHub` nodes = 53 persistent)
 *   - `MAX_DRUM_NODES = 23` transient pool (counting kick `click+cg` & snare `body+bg`)
 *   - Peak live total: 76 <= 80 nodes!
 * - Single dynamics stage (`D6`): NO internal glue/limiter; odd-length 1025 symmetric tanh drive pre-HPF.
 * - `D4` 2-tap stereo cross-plate reverb (`fb <= 0.72`, `<20 KB` RAM, zero FFT/SR mismatch).
 * - Deterministic hashed `(seed, barIdx, stepIdx, salt)` PRNG so live & offline renders match identically.
 */

import { scaleDegreeToFreq, type DrumStepVal, type GrooveboxDrumTrackId, type GrooveboxKitId, type GrooveboxScaleId } from '../activities/grooveboxModel';
import { getDiatonicChordMidis, type GlobalKnobsV2, type GrooveboxV2TrackId, type PatternV2, type TrackMixV2 } from '../activities/grooveboxProjectV2';

export const GB_OUT_TRIM = 0.72;
export const MAX_DRUM_NODES = 23;
export const SOFT_CLIP_CURVE_LEN = 1025; // odd length -> exact zero at midpoint (no DC offset!)
export const REV_MAX_FEEDBACK = 0.72;
export const SIDECHAIN_MIN_SPACING_SEC = 0.08;

export function midiToFreq(midi: number): number {
	return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Deterministic per-step PRNG hash (0..1) so offline loop passes stay 100% identical. */
export function stepHashRand(seed: number, barIdx: number, stepIdx: number, salt = 0): number {
	let h = (seed ^ Math.imul(barIdx + 1, 0x9e3779b1) ^ Math.imul(stepIdx + 1, 0x85ebca77) ^ Math.imul(salt + 1, 0xc2b2ae3d)) >>> 0;
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Odd-length 1025 symmetric tanh saturation curve (zero DC leak). */
export function buildSoftClipCurve1025(driveNorm = 0.35): Float32Array<ArrayBuffer> {
	const buf = new ArrayBuffer(SOFT_CLIP_CURVE_LEN * 4);
	const curve = new Float32Array(buf);
	const k = 1.0 + Math.max(0, Math.min(1, driveNorm)) * 5.0;
	const norm = Math.tanh(k) || 1;
	const mid = (SOFT_CLIP_CURVE_LEN - 1) / 2;
	for (let i = 0; i < SOFT_CLIP_CURVE_LEN; i++) {
		const x = (i - mid) / mid;
		curve[i] = Math.tanh(x * k) / norm;
	}
	return curve;
}

export interface SharedSynthBuffers {
	metalCymbalBuf: AudioBuffer | null;
	noiseBuf: AudioBuffer | null;
	kickClickBuf: AudioBuffer | null;
	softClipCurve: Float32Array<ArrayBuffer>;
}

export function buildSharedSynthBuffers(ctx: BaseAudioContext, driveNorm = 0.35, seed = 1337): SharedSynthBuffers {
	const softClipCurve = buildSoftClipCurve1025(driveNorm);
	if (typeof ctx.createBuffer !== 'function') {
		return { metalCymbalBuf: null, noiseBuf: null, kickClickBuf: null, softClipCurve };
	}
	const sr = ctx.sampleRate || 44100;

	// 1. TR-808 6-osc inharmonic metallic cymbal buffer (0.42s)
	const freqs = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
	const metalLen = Math.max(1, Math.floor(sr * 0.42));
	const metalCymbalBuf = ctx.createBuffer(1, metalLen, sr);
	const mCh = metalCymbalBuf.getChannelData(0);
	for (let i = 0; i < metalLen; i++) {
		const t = i / sr;
		let s = 0;
		for (let f = 0; f < freqs.length; f++) {
			s += Math.sin(2 * Math.PI * freqs[f] * t) >= 0 ? 1 : -1;
		}
		mCh[i] = (s / freqs.length) * 0.72;
	}

	// 2. Presence-tilted seeded noise buffer (0.6s)
	const noiseLen = Math.max(1, Math.floor(sr * 0.6));
	const noiseBuf = ctx.createBuffer(1, noiseLen, sr);
	const nCh = noiseBuf.getChannelData(0);
	let prev = 0;
	for (let i = 0; i < noiseLen; i++) {
		const white = stepHashRand(seed, 0, i, 7) * 2 - 1;
		nCh[i] = Math.max(-1, Math.min(1, white * 0.78 - prev * 0.22));
		prev = white;
	}

	// 3. Woody kick beater click buffer (18ms)
	const clickLen = Math.max(1, Math.floor(sr * 0.018));
	const kickClickBuf = ctx.createBuffer(1, clickLen, sr);
	const kCh = kickClickBuf.getChannelData(0);
	for (let i = 0; i < clickLen; i++) {
		const t = i / clickLen;
		const env = Math.pow(1 - t, 3.2);
		const sig =
			Math.sin(2 * Math.PI * (1650 - 1100 * t) * (i / sr)) * 0.6 +
			(stepHashRand(seed, 1, i, 3) * 2 - 1) * 0.4;
		kCh[i] = sig * env;
	}

	return { metalCymbalBuf, noiseBuf, kickClickBuf, softClipCurve };
}

/** Exact 43 persistent PO-98 audio nodes (+ 10 audioHub = 53 persistent). */
export interface GrooveboxGraphNodes {
	// PO-98 Bus & FX (4)
	gbBusIn: GainNode;
	gbFxLpf: BiquadFilterNode;
	gbFxHpf: BiquadFilterNode;
	gbOutTrim: GainNode;
	// Sidechain & Tilt EQ (3)
	sidechainGain: GainNode;
	lowShelf: BiquadFilterNode;
	highShelf: BiquadFilterNode;
	// Dub Delay 3/16 (6)
	dubSend: GainNode;
	dubDelay: DelayNode;
	dubHpf: BiquadFilterNode;
	dubLpf: BiquadFilterNode;
	dubFeedback: GainNode;
	dubReturn: GainNode;
	// D4 2-tap Stereo Cross-Plate Reverb (7)
	revSend: GainNode;
	revLpf: BiquadFilterNode;
	delayL: DelayNode;
	delayR: DelayNode;
	fbL: GainNode;
	fbR: GainNode;
	revReturn: GainNode;
	// Mono 303 Bass (7)
	bassOsc: OscillatorNode;
	bassSubOsc: OscillatorNode;
	bassSubGain: GainNode;
	bassVcf: BiquadFilterNode;
	bassDrive: WaveShaperNode;
	bassVca: GainNode;
	bassPan: AudioNode;
	// 2-Op FM Lead (6)
	leadModOsc: OscillatorNode;
	leadModGain: GainNode;
	leadCarOsc: OscillatorNode;
	leadVcf: BiquadFilterNode;
	leadVca: GainNode;
	leadPan: AudioNode;
	// Paraphonic 3-Note Chord (6)
	chOsc1: OscillatorNode;
	chOsc2: OscillatorNode;
	chOsc3: OscillatorNode;
	chVcf: BiquadFilterNode;
	chVca: GainNode;
	chPan: AudioNode;
	// Drum Panners (4)
	bdPan: AudioNode;
	sdPan: AudioNode;
	hhPan: AudioNode;
	cpPan: AudioNode;
}

function makePanNode(ctx: BaseAudioContext): AudioNode {
	if (typeof ctx.createStereoPanner === 'function') {
		return ctx.createStereoPanner();
	}
	const g = ctx.createGain();
	g.gain.value = 1;
	return g;
}

function setPanValue(node: AudioNode, panNorm: number, time: number): void {
	const p = (node as StereoPannerNode).pan;
	if (p && typeof p.setTargetAtTime === 'function') {
		p.setTargetAtTime(Math.max(-1, Math.min(1, panNorm)), time, 0.015);
	}
}

export function createGrooveboxGraph(
	ctx: BaseAudioContext,
	destination: AudioNode,
	buffers: SharedSynthBuffers,
	bpm = 128
): GrooveboxGraphNodes {
	// PO-98 Bus & FX (4)
	const gbBusIn = ctx.createGain();
	gbBusIn.gain.value = 1;

	const gbFxLpf = ctx.createBiquadFilter();
	gbFxLpf.type = 'lowpass';
	gbFxLpf.frequency.value = 20000;
	gbFxLpf.Q.value = 0.707;

	const gbFxHpf = ctx.createBiquadFilter();
	gbFxHpf.type = 'highpass';
	gbFxHpf.frequency.value = 20;
	gbFxHpf.Q.value = 0.707;

	const gbOutTrim = ctx.createGain();
	gbOutTrim.gain.value = GB_OUT_TRIM;

	// Sidechain & Tilt EQ (3)
	const sidechainGain = ctx.createGain();
	sidechainGain.gain.value = 1;

	const lowShelf = ctx.createBiquadFilter();
	lowShelf.type = 'lowshelf';
	lowShelf.frequency.value = 90;
	lowShelf.gain.value = 0;

	const highShelf = ctx.createBiquadFilter();
	highShelf.type = 'highshelf';
	highShelf.frequency.value = 8000;
	highShelf.gain.value = 0;

	gbBusIn.connect(lowShelf);
	lowShelf.connect(highShelf);
	highShelf.connect(gbFxLpf);
	gbFxLpf.connect(gbFxHpf);
	gbFxHpf.connect(gbOutTrim);
	gbOutTrim.connect(destination);

	// Dub Delay 3/16 (6)
	const dubSend = ctx.createGain();
	dubSend.gain.value = 0.16;
	const dubDelay = ctx.createDelay(2.0);
	dubDelay.delayTime.value = Math.max(0.08, Math.min(1.8, (60 / Math.max(60, bpm)) * 0.75));
	const dubHpf = ctx.createBiquadFilter();
	dubHpf.type = 'highpass';
	dubHpf.frequency.value = 280;
	dubHpf.Q.value = 0.7;
	const dubLpf = ctx.createBiquadFilter();
	dubLpf.type = 'lowpass';
	dubLpf.frequency.value = 2400;
	dubLpf.Q.value = 0.8;
	const dubFeedback = ctx.createGain();
	dubFeedback.gain.value = 0.32;
	const dubReturn = ctx.createGain();
	dubReturn.gain.value = 0.55;

	dubSend.connect(dubDelay);
	dubDelay.connect(dubHpf);
	dubHpf.connect(dubLpf);
	dubLpf.connect(dubFeedback);
	dubFeedback.connect(dubDelay);
	dubLpf.connect(dubReturn);
	dubReturn.connect(gbOutTrim);

	// D4 2-tap Stereo Cross-Plate Reverb (7 nodes, <20 KB RAM, fb <= 0.72)
	const revSend = ctx.createGain();
	revSend.gain.value = 0.18;
	const revLpf = ctx.createBiquadFilter();
	revLpf.type = 'lowpass';
	revLpf.frequency.value = 4200;
	revLpf.Q.value = 0.7;
	const delayL = ctx.createDelay(0.15);
	delayL.delayTime.value = 0.037; // prime-ish plate tap
	const delayR = ctx.createDelay(0.15);
	delayR.delayTime.value = 0.053;
	const fbL = ctx.createGain();
	fbL.gain.value = 0.42;
	const fbR = ctx.createGain();
	fbR.gain.value = 0.42;
	const revReturn = ctx.createGain();
	revReturn.gain.value = 0.45;

	revSend.connect(revLpf);
	revLpf.connect(delayL);
	revLpf.connect(delayR);
	delayL.connect(fbL);
	fbL.connect(delayR); // cross-coupled plate diffusion
	delayR.connect(fbR);
	fbR.connect(delayL);
	delayL.connect(revReturn);
	delayR.connect(revReturn);
	revReturn.connect(gbOutTrim);

	// Mono 303 Acid Bass (7)
	const bassOsc = ctx.createOscillator();
	bassOsc.type = 'sawtooth';
	bassOsc.frequency.value = 110;
	const bassSubOsc = ctx.createOscillator();
	bassSubOsc.type = 'triangle';
	bassSubOsc.frequency.value = 55;
	const bassSubGain = ctx.createGain();
	bassSubGain.gain.value = 0.32;
	const bassVcf = ctx.createBiquadFilter();
	bassVcf.type = 'lowpass';
	bassVcf.frequency.value = 520;
	bassVcf.Q.value = 6.5;
	const bassDrive = ctx.createWaveShaper();
	bassDrive.curve = buffers.softClipCurve;
	bassDrive.oversample = 'none';
	const bassVca = ctx.createGain();
	bassVca.gain.value = 0.0001;
	const bassPan = makePanNode(ctx);

	bassOsc.connect(bassVcf);
	bassSubOsc.connect(bassSubGain);
	bassSubGain.connect(bassVcf);
	bassVcf.connect(bassDrive);
	bassDrive.connect(bassVca);
	bassVca.connect(bassPan);
	bassPan.connect(sidechainGain);
	sidechainGain.connect(gbBusIn);

	bassOsc.start(0);
	bassSubOsc.start(0);

	// 2-Op FM Lead (6)
	const leadModOsc = ctx.createOscillator();
	leadModOsc.type = 'sine';
	leadModOsc.frequency.value = 440;
	const leadModGain = ctx.createGain();
	leadModGain.gain.value = 90;
	const leadCarOsc = ctx.createOscillator();
	leadCarOsc.type = 'triangle';
	leadCarOsc.frequency.value = 220;
	const leadVcf = ctx.createBiquadFilter();
	leadVcf.type = 'lowpass';
	leadVcf.frequency.value = 3200;
	leadVcf.Q.value = 1.4;
	const leadVca = ctx.createGain();
	leadVca.gain.value = 0.0001;
	const leadPan = makePanNode(ctx);

	leadModOsc.connect(leadModGain);
	leadModGain.connect(leadCarOsc.frequency);
	leadCarOsc.connect(leadVcf);
	leadVcf.connect(leadVca);
	leadVca.connect(leadPan);
	leadPan.connect(sidechainGain);
	leadPan.connect(dubSend);
	leadPan.connect(revSend);

	leadModOsc.start(0);
	leadCarOsc.start(0);

	// Paraphonic 3-Note Chord (6) — HPF keeps <200 Hz clean for crisp beat energy!
	const chOsc1 = ctx.createOscillator();
	const chOsc2 = ctx.createOscillator();
	const chOsc3 = ctx.createOscillator();
	chOsc1.type = 'triangle';
	chOsc2.type = 'triangle';
	chOsc3.type = 'sawtooth';
	const chVcf = ctx.createBiquadFilter();
	chVcf.type = 'highpass';
	chVcf.frequency.value = 220;
	chVcf.Q.value = 0.7;
	const chVca = ctx.createGain();
	chVca.gain.value = 0.0001;
	const chPan = makePanNode(ctx);

	chOsc1.connect(chVcf);
	chOsc2.connect(chVcf);
	chOsc3.connect(chVcf);
	chVcf.connect(chVca);
	chVca.connect(chPan);
	chPan.connect(sidechainGain);
	chPan.connect(dubSend);
	chPan.connect(revSend);

	chOsc1.start(0);
	chOsc2.start(0);
	chOsc3.start(0);

	// Drum Panners (4)
	const bdPan = makePanNode(ctx);
	const sdPan = makePanNode(ctx);
	const hhPan = makePanNode(ctx);
	const cpPan = makePanNode(ctx);
	bdPan.connect(gbBusIn);
	sdPan.connect(gbBusIn);
	hhPan.connect(gbBusIn);
	cpPan.connect(gbBusIn);

	return {
		gbBusIn,
		gbFxLpf,
		gbFxHpf,
		gbOutTrim,
		sidechainGain,
		lowShelf,
		highShelf,
		dubSend,
		dubDelay,
		dubHpf,
		dubLpf,
		dubFeedback,
		dubReturn,
		revSend,
		revLpf,
		delayL,
		delayR,
		fbL,
		fbR,
		revReturn,
		bassOsc,
		bassSubOsc,
		bassSubGain,
		bassVcf,
		bassDrive,
		bassVca,
		bassPan,
		leadModOsc,
		leadModGain,
		leadCarOsc,
		leadVcf,
		leadVca,
		leadPan,
		chOsc1,
		chOsc2,
		chOsc3,
		chVcf,
		chVca,
		chPan,
		bdPan,
		sdPan,
		hhPan,
		cpPan
	};
}

export function applyGraphMixAndKnobs(
	g: GrooveboxGraphNodes,
	time: number,
	bpm: number,
	kit: GrooveboxKitId,
	knobs: GlobalKnobsV2,
	mix: Record<GrooveboxV2TrackId, TrackMixV2>
): void {
	const delaySec = Math.max(0.08, Math.min(1.8, (60 / Math.max(60, bpm)) * 0.75));
	g.dubDelay.delayTime.setTargetAtTime(delaySec, time, 0.04);

	// Tilt EQ around 50
	const tiltNorm = (knobs.tilt - 50) / 50; // -1..+1
	g.lowShelf.gain.setTargetAtTime(-tiltNorm * 5.0, time, 0.025);
	g.highShelf.gain.setTargetAtTime(tiltNorm * 5.0, time, 0.025);

	// D4 cross-plate feedback strictly clamped <= 0.72 (zero runaway oscillation)
	const revFb = Math.min(REV_MAX_FEEDBACK, 0.18 + (knobs.revDecay / 100) * 0.54);
	g.fbL.gain.setTargetAtTime(revFb, time, 0.04);
	g.fbR.gain.setTargetAtTime(revFb, time, 0.04);

	// Kit waveforms
	if (kit === 'chip8bit') {
		g.bassOsc.type = 'square';
		g.bassSubOsc.type = 'square';
		g.leadCarOsc.type = 'square';
		g.leadModOsc.type = 'square';
		g.chOsc1.type = 'square';
		g.chOsc2.type = 'square';
		g.chOsc3.type = 'triangle';
	} else if (kit === 'lofi') {
		g.bassOsc.type = 'triangle';
		g.bassSubOsc.type = 'sine';
		g.leadCarOsc.type = 'sine';
		g.leadModOsc.type = 'triangle';
		g.chOsc1.type = 'sine';
		g.chOsc2.type = 'triangle';
		g.chOsc3.type = 'sine';
	} else {
		g.bassOsc.type = 'sawtooth';
		g.bassSubOsc.type = kit === 'phonk808' ? 'sine' : 'triangle';
		g.leadCarOsc.type = kit === 'acid303' ? 'sawtooth' : 'triangle';
		g.leadModOsc.type = 'sine';
		g.chOsc1.type = 'triangle';
		g.chOsc2.type = 'triangle';
		g.chOsc3.type = 'sawtooth';
	}

	setPanValue(g.bdPan, mix.bd.pan / 100, time);
	setPanValue(g.sdPan, mix.sd.pan / 100, time);
	setPanValue(g.hhPan, mix.hh.pan / 100, time);
	setPanValue(g.cpPan, mix.cp.pan / 100, time);
	setPanValue(g.bassPan, mix.bass.pan / 100, time);
	setPanValue(g.leadPan, mix.lead.pan / 100, time);
	setPanValue(g.chPan, mix.chord.pan / 100, time);
}

/** Destroys all 43 persistent nodes cleanly. */
export function destroyGrooveboxGraph(g: GrooveboxGraphNodes): void {
	const oscs = [g.bassOsc, g.bassSubOsc, g.leadModOsc, g.leadCarOsc, g.chOsc1, g.chOsc2, g.chOsc3];
	for (const o of oscs) {
		try {
			o.stop();
			o.disconnect();
		} catch {}
	}
	const rest: AudioNode[] = [
		g.gbBusIn, g.gbFxLpf, g.gbFxHpf, g.gbOutTrim,
		g.sidechainGain, g.lowShelf, g.highShelf,
		g.dubSend, g.dubDelay, g.dubHpf, g.dubLpf, g.dubFeedback, g.dubReturn,
		g.revSend, g.revLpf, g.delayL, g.delayR, g.fbL, g.fbR, g.revReturn,
		g.bassSubGain, g.bassVcf, g.bassDrive, g.bassVca, g.bassPan,
		g.leadModGain, g.leadVcf, g.leadVca, g.leadPan,
		g.chVcf, g.chVca, g.chPan,
		g.bdPan, g.sdPan, g.hhPan, g.cpPan
	];
	for (const n of rest) {
		try {
			n.disconnect();
		} catch {}
	}
}

export interface StepSchedulerState {
	bassPrevFreq: number;
	leadPrevFreq: number;
	lastSidechainEndTime: number;
	activeDrumNodes: number;
	activeOhGain: GainNode | null;
	lastKickAudioTime: number;
	externalNodeBudget: number;
}

export function createStepSchedulerState(): StepSchedulerState {
	return {
		bassPrevFreq: 0,
		leadPrevFreq: 0,
		lastSidechainEndTime: -1,
		activeDrumNodes: 0,
		activeOhGain: null,
		lastKickAudioTime: -10,
		externalNodeBudget: 0
	};
}

function triggerSidechainDuck(
	g: GrooveboxGraphNodes,
	st: StepSchedulerState,
	t: number,
	amountNorm: number
): void {
	if (amountNorm <= 0.02) return;
	// Guard against ratchet ring-modulation (80ms minimum spacing)
	if (t < st.lastSidechainEndTime) return;
	const floor = Math.max(0.2, 1 - amountNorm * 0.72);
	st.lastSidechainEndTime = t + SIDECHAIN_MIN_SPACING_SEC;
	g.sidechainGain.gain.cancelScheduledValues(t);
	g.sidechainGain.gain.setValueAtTime(1, t);
	g.sidechainGain.gain.linearRampToValueAtTime(floor, t + 0.008);
	g.sidechainGain.gain.exponentialRampToValueAtTime(1.0, t + 0.14);
}

/** Schedules one 16th-step of a `PatternV2` (supports velocity, probability, ratchets, chords, pan, sends). */
export function scheduleV2Step(
	ctx: BaseAudioContext,
	g: GrooveboxGraphNodes,
	buffers: SharedSynthBuffers,
	st: StepSchedulerState,
	pat: PatternV2,
	mix: Record<GrooveboxV2TrackId, TrackMixV2>,
	knobs: GlobalKnobsV2,
	kit: GrooveboxKitId,
	scaleId: GrooveboxScaleId,
	muteMask: number,
	ghostKick: boolean,
	seed: number,
	barIdx: number,
	stepIdx: number,
	t: number,
	stepDur: number
): void {
	const isMuted = (idx: number) => (muteMask & (1 << idx)) !== 0;
	const extBudget = Math.max(0, st.externalNodeBudget || 0);
	const effDrumCap = Math.max(10, Math.min(MAX_DRUM_NODES, 27 - extBudget));

	const kickStep = pat.drums.bd[stepIdx];
	const kickFired =
		kickStep && kickStep.v > 0 && stepHashRand(seed, barIdx, stepIdx, 1) * 100 <= kickStep.prob;
	if ((ghostKick && stepIdx % 4 === 0) || (kickFired && !isMuted(0))) {
		triggerSidechainDuck(g, st, t, knobs.sidechain / 100);
	}

	const triggerDrumSub = (
		tr: GrooveboxDrumTrackId,
		subT: number,
		v: DrumStepVal,
		vel: number,
		trackMix: TrackMixV2
	) => {
		const velScale = Math.max(0.15, Math.min(1.15, (vel / 127) * (trackMix.vol / 100) * 1.15));
		const tuneRatio = Math.pow(2, trackMix.tune / 12);
		const decNorm = ((trackMix.decay + knobs.decay) / 200);
		if (tr === 'bd') {
			const useClick = Boolean(buffers.kickClickBuf) && kit !== 'lofi' && extBudget === 0;
			const needed = useClick ? 4 : 2;
			if (st.activeDrumNodes + needed > effDrumCap) return;
			st.activeDrumNodes += needed;
			st.lastKickAudioTime = subT;
			const dur = kit === 'phonk808' ? 0.28 + decNorm * 0.34 : kit === 'chip8bit' ? 0.09 + decNorm * 0.07 : 0.16 + decNorm * 0.19;
			const osc = ctx.createOscillator();
			const gn = ctx.createGain();
			osc.type = kit === 'chip8bit' ? 'triangle' : 'sine';
			osc.frequency.setValueAtTime((kit === 'acid303' ? 185 : kit === 'lofi' ? 120 : 158) * tuneRatio, subT);
			osc.frequency.exponentialRampToValueAtTime(76 * tuneRatio, subT + 0.045);
			osc.frequency.exponentialRampToValueAtTime((kit === 'phonk808' ? 32 : 38) * tuneRatio, subT + dur * 0.72);
			gn.gain.setValueAtTime(0.0008, subT);
			gn.gain.linearRampToValueAtTime(0.38 * velScale * (v === 2 ? 1 : 0.8), subT + 0.002);
			gn.gain.exponentialRampToValueAtTime(0.0008, subT + dur);
			osc.connect(gn);
			gn.connect(g.bdPan);
			osc.onended = () => {
				st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 2);
				try { osc.disconnect(); gn.disconnect(); } catch {}
			};
			osc.start(subT);
			osc.stop(subT + dur + 0.02);

			if (useClick && buffers.kickClickBuf) {
				const click = ctx.createBufferSource();
				click.buffer = buffers.kickClickBuf;
				const cg = ctx.createGain();
				cg.gain.setValueAtTime(0.16 * velScale, subT);
				click.connect(cg);
				cg.connect(g.bdPan);
				click.onended = () => {
					st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 2);
					try { click.disconnect(); cg.disconnect(); } catch {}
				};
				click.start(subT);
				click.stop(subT + 0.02);
			}
			return;
		}
		if (tr === 'sd') {
			const hasNoise = Boolean(buffers.noiseBuf);
			const needed = hasNoise ? 5 : 2;
			if (st.activeDrumNodes + needed > effDrumCap) return;
			st.activeDrumNodes += needed;
			const dur = 0.08 + decNorm * (kit === 'lofi' ? 0.14 : 0.19);
			const body = ctx.createOscillator();
			const bg = ctx.createGain();
			body.type = 'triangle';
			body.frequency.setValueAtTime((kit === 'lofi' ? 190 : 230) * tuneRatio, subT);
			body.frequency.exponentialRampToValueAtTime(98 * tuneRatio, subT + 0.065);
			bg.gain.setValueAtTime(0.0008, subT);
			bg.gain.linearRampToValueAtTime(0.15 * velScale, subT + 0.002);
			bg.gain.exponentialRampToValueAtTime(0.0008, subT + 0.08);
			body.connect(bg);
			bg.connect(g.sdPan);
			body.onended = () => {
				st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 2);
				try { body.disconnect(); bg.disconnect(); } catch {}
			};
			body.start(subT);
			body.stop(subT + 0.09);

			if (buffers.noiseBuf) {
				const n = ctx.createBufferSource();
				n.buffer = buffers.noiseBuf;
				const bp = ctx.createBiquadFilter();
				bp.type = 'bandpass';
				bp.frequency.setValueAtTime((kit === 'lofi' ? 1400 : 2100) * tuneRatio, subT);
				bp.Q.setValueAtTime(kit === 'chip8bit' ? 0.6 : 1.3, subT);
				const ng = ctx.createGain();
				ng.gain.setValueAtTime(0.0008, subT);
				ng.gain.linearRampToValueAtTime(0.2 * velScale, subT + 0.002);
				ng.gain.exponentialRampToValueAtTime(0.0008, subT + dur);
				n.connect(bp);
				bp.connect(ng);
				ng.connect(g.sdPan);
				n.onended = () => {
					st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 3);
					try { n.disconnect(); bp.disconnect(); ng.disconnect(); } catch {}
				};
				const off = Math.min(0.25, stepHashRand(seed, barIdx, stepIdx, 11) * 0.2);
				n.start(subT, off, dur + 0.02);
			}
			return;
		}
		if (tr === 'hh') {
			const buf = buffers.metalCymbalBuf || buffers.noiseBuf;
			if (!buf || st.activeDrumNodes + 3 > effDrumCap) return;
			st.activeDrumNodes += 3;
			const isOpen = v === 2;
			const dur = isOpen ? 0.14 + decNorm * 0.24 : 0.032 + decNorm * 0.03;
			if (!isOpen && st.activeOhGain) {
				try {
					st.activeOhGain.gain.cancelScheduledValues(subT);
					st.activeOhGain.gain.setTargetAtTime(0.0001, subT, 0.004);
				} catch {}
				st.activeOhGain = null;
			}
			const src = ctx.createBufferSource();
			src.buffer = buf;
			const hp = ctx.createBiquadFilter();
			hp.type = 'highpass';
			hp.frequency.setValueAtTime((kit === 'lofi' ? 5200 : 7200) * tuneRatio, subT);
			hp.Q.setValueAtTime(0.9, subT);
			const gn = ctx.createGain();
			gn.gain.setValueAtTime(0.0008, subT);
			gn.gain.linearRampToValueAtTime((isOpen ? 0.12 : 0.08) * velScale, subT + 0.002);
			gn.gain.exponentialRampToValueAtTime(0.0008, subT + dur);
			src.connect(hp);
			hp.connect(gn);
			gn.connect(g.hhPan);
			if (isOpen) st.activeOhGain = gn;
			src.onended = () => {
				if (st.activeOhGain === gn) st.activeOhGain = null;
				st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 3);
				try { src.disconnect(); hp.disconnect(); gn.disconnect(); } catch {}
			};
			// Clamp start offset safely within 0.42s metalCymbalBuf!
			const maxOff = Math.max(0, buf.duration - dur - 0.03);
			const off = Math.min(maxOff, stepHashRand(seed, barIdx, stepIdx, 19) * maxOff);
			src.start(subT, off, dur + 0.02);
			return;
		}
		if (tr === 'cp') {
			if (!buffers.noiseBuf || st.activeDrumNodes + 3 > effDrumCap) return;
			st.activeDrumNodes += 3;
			const src = ctx.createBufferSource();
			src.buffer = buffers.noiseBuf;
			const bp = ctx.createBiquadFilter();
			bp.type = 'bandpass';
			bp.frequency.setValueAtTime(1650 * tuneRatio, subT);
			bp.Q.setValueAtTime(1.4, subT);
			const gn = ctx.createGain();
			const tail = 0.12 + decNorm * 0.14;
			const peak = 0.19 * velScale;
			gn.gain.setValueAtTime(0.0008, subT);
			for (const off of [0, 0.011, 0.022]) {
				gn.gain.linearRampToValueAtTime(peak, subT + off + 0.0015);
				gn.gain.exponentialRampToValueAtTime(0.02, subT + off + 0.01);
			}
			gn.gain.linearRampToValueAtTime(peak * 0.85, subT + 0.034);
			gn.gain.exponentialRampToValueAtTime(0.0008, subT + 0.034 + tail);
			src.connect(bp);
			bp.connect(gn);
			gn.connect(g.cpPan);
			src.onended = () => {
				st.activeDrumNodes = Math.max(0, st.activeDrumNodes - 3);
				try { src.disconnect(); bp.disconnect(); gn.disconnect(); } catch {}
			};
			src.start(subT, 0, 0.06 + tail);
		}
	};

	// Drums with probability & ratchets (2x–4x)
	const drumList: Array<[GrooveboxDrumTrackId, number]> = [['bd', 0], ['sd', 1], ['hh', 2], ['cp', 3]];
	for (const [tr, idx] of drumList) {
		if (isMuted(idx)) continue;
		const ds = pat.drums[tr][stepIdx];
		if (!ds || ds.v === 0) continue;
		if (tr !== 'bd' && stepHashRand(seed, barIdx, stepIdx, 20 + idx) * 100 > ds.prob) continue;
		if (tr === 'bd' && !kickFired) continue;
		const rCount = Math.max(1, Math.min(4, ds.ratchet));
		for (let r = 0; r < rCount; r++) {
			triggerDrumSub(tr, t + (stepDur / rCount) * r, ds.v, r === 0 ? ds.vel : Math.round(ds.vel * 0.82), mix[tr]);
		}
	}

	// Mono 303 Bass
	if (!isMuted(4)) {
		const bs = pat.bass[stepIdx];
		if (bs?.on && stepHashRand(seed, barIdx, stepIdx, 40) * 100 <= bs.prob) {
			const rCount = Math.max(1, Math.min(4, bs.ratchet));
			for (let r = 0; r < rCount; r++) {
				const stTime = t + (stepDur / rCount) * r;
				const subDur = (stepDur * bs.gate) / rCount;
				const freq = scaleDegreeToFreq(scaleId, bs.degree, pat.octaveOffset) * Math.pow(2, mix.bass.tune / 12);
				if (bs.slide && st.bassPrevFreq > 0 && r === 0) {
					g.bassOsc.frequency.cancelScheduledValues(stTime);
					g.bassSubOsc.frequency.cancelScheduledValues(stTime);
					g.bassOsc.frequency.setValueAtTime(st.bassPrevFreq, stTime);
					g.bassOsc.frequency.exponentialRampToValueAtTime(freq, stTime + 0.065);
					g.bassSubOsc.frequency.setValueAtTime(st.bassPrevFreq * 0.5, stTime);
					g.bassSubOsc.frequency.exponentialRampToValueAtTime(freq * 0.5, stTime + 0.065);
				} else {
					g.bassOsc.frequency.setValueAtTime(freq, stTime);
					g.bassSubOsc.frequency.setValueAtTime(freq * 0.5, stTime);
				}
				st.bassPrevFreq = freq;
				const cutNorm = knobs.cutoff / 100;
				const resoNorm = knobs.reso / 100;
				const decNorm = (mix.bass.decay + knobs.decay) / 200;
				const baseCut = 130 * Math.pow(3800 / 130, cutNorm);
				const peakCut = Math.min(12000, baseCut * (bs.accent ? 4.4 : 2.5));
				const envDur = subDur * (0.65 + decNorm * 1.4);
				g.bassVcf.Q.setTargetAtTime(Math.min(18, 0.8 + resoNorm * 14.2 + (bs.accent ? 2.2 : 0)), stTime, 0.01);
				g.bassVcf.frequency.cancelScheduledValues(stTime);
				g.bassVcf.frequency.setValueAtTime(Math.max(80, baseCut * 0.72), stTime);
				g.bassVcf.frequency.linearRampToValueAtTime(Math.max(80, peakCut), stTime + 0.002);
				g.bassVcf.frequency.exponentialRampToValueAtTime(Math.max(70, baseCut * 0.72), stTime + envDur);
				const vol = ((bs.accent ? 0.24 : 0.17) * (bs.vel / 127) * (mix.bass.vol / 100));
				g.bassVca.gain.cancelScheduledValues(stTime);
				if (!bs.slide || r > 0) {
					g.bassVca.gain.setValueAtTime(0.0008, stTime);
					g.bassVca.gain.linearRampToValueAtTime(Math.max(0.001, vol), stTime + 0.003);
				} else {
					g.bassVca.gain.setTargetAtTime(Math.max(0.001, vol), stTime, 0.004);
				}
				g.bassVca.gain.exponentialRampToValueAtTime(0.0008, stTime + envDur);
			}
		}
	}

	// 2-Op FM Lead
	if (!isMuted(5)) {
		const ls = pat.lead[stepIdx];
		if (ls?.on && stepHashRand(seed, barIdx, stepIdx, 50) * 100 <= ls.prob) {
			const freq = scaleDegreeToFreq(scaleId, ls.degree, 1 + pat.octaveOffset) * Math.pow(2, mix.lead.tune / 12);
			const fmRatio = kit === 'acid303' ? 3.0 : kit === 'lofi' ? 1.5 : 2.0;
			if (ls.slide && st.leadPrevFreq > 0) {
				g.leadCarOsc.frequency.cancelScheduledValues(t);
				g.leadModOsc.frequency.cancelScheduledValues(t);
				g.leadCarOsc.frequency.setValueAtTime(st.leadPrevFreq, t);
				g.leadCarOsc.frequency.exponentialRampToValueAtTime(freq, t + 0.055);
				g.leadModOsc.frequency.setValueAtTime(st.leadPrevFreq * fmRatio, t);
				g.leadModOsc.frequency.exponentialRampToValueAtTime(freq * fmRatio, t + 0.055);
			} else {
				g.leadCarOsc.frequency.setValueAtTime(freq, t);
				g.leadModOsc.frequency.setValueAtTime(freq * fmRatio, t);
			}
			st.leadPrevFreq = freq;
			const decNorm = (mix.lead.decay + knobs.decay) / 200;
			const envDur = stepDur * ls.gate * (0.55 + decNorm * 1.6);
			const modIdx = kit === 'lofi' ? 40 : kit === 'chip8bit' ? 180 : 140;
			g.leadModGain.gain.cancelScheduledValues(t);
			g.leadModGain.gain.setValueAtTime(ls.accent ? modIdx * 1.7 : modIdx, t);
			g.leadModGain.gain.exponentialRampToValueAtTime(8, t + envDur * 0.8);
			const vol = ((ls.accent ? 0.14 : 0.10) * (ls.vel / 127) * (mix.lead.vol / 100));
			g.leadVca.gain.cancelScheduledValues(t);
			g.leadVca.gain.setValueAtTime(0.0008, t);
			g.leadVca.gain.linearRampToValueAtTime(Math.max(0.001, vol), t + 0.004);
			g.leadVca.gain.exponentialRampToValueAtTime(0.0008, t + envDur);
		}
	}

	// Paraphonic 3-Note Chord (HPF keeps <200 Hz clean!)
	if (!isMuted(6)) {
		const cs = pat.chord[stepIdx];
		if (cs?.on && stepHashRand(seed, barIdx, stepIdx, 60) * 100 <= cs.prob) {
			const [m1, m2, m3] = getDiatonicChordMidis(scaleId, cs.degree, pat.octaveOffset);
			const ratio = Math.pow(2, mix.chord.tune / 12);
			g.chOsc1.frequency.setValueAtTime(midiToFreq(m1) * ratio, t);
			g.chOsc2.frequency.setValueAtTime(midiToFreq(m2) * ratio, t);
			g.chOsc3.frequency.setValueAtTime(midiToFreq(m3) * ratio, t);
			const decNorm = (mix.chord.decay + knobs.decay) / 200;
			const envDur = stepDur * cs.gate * (0.9 + decNorm * 1.8);
			const vol = ((cs.accent ? 0.085 : 0.062) * (cs.vel / 127) * (mix.chord.vol / 100));
			g.chVca.gain.cancelScheduledValues(t);
			g.chVca.gain.setValueAtTime(0.0008, t);
			g.chVca.gain.linearRampToValueAtTime(Math.max(0.001, vol), t + 0.014);
			g.chVca.gain.exponentialRampToValueAtTime(0.0008, t + envDur);
		}
	}
}
