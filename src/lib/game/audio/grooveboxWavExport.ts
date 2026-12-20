// src/lib/game/audio/grooveboxWavExport.ts
/**
 * D10 + D11 Seamless Offline WAV Bounce:
 * - Pre-renders via `OfflineAudioContext` (with `webkitOfflineAudioContext` fallback) at live sample rate.
 * - Uses identical `grooveboxSynth.ts` DSP kernel + hashed `(seed, barIdx, stepIdx)` PRNG (`live === offline`).
 * - `1× (loopDur + tailSec)` render WITHOUT compressor -> additive tail fold onto `[0, tailLen]`
 *   -> cloned `audioHub.compressor` (`AUDIO_HUB_COMP_PARAMS`) -> `-1.0 dBTP` 4× oversampled peak norm
 *   -> TPDF dithered 16-bit stereo PCM RIFF/WAVE.
 * - Caps: 64s loop / 120s song; warns on non-3-bar `3/16` dub loops & high echo feedback.
 */

import { GROOVEBOX_V2_STEPS, computeEffectiveMuteMask, type GrooveboxProjectV2 } from '../activities/grooveboxProjectV2';
import { AUDIO_HUB_COMP_PARAMS, audioHub } from './audioHub';
import {
	applyGraphMixAndKnobs,
	buildSharedSynthBuffers,
	createGrooveboxGraph,
	createStepSchedulerState,
	scheduleV2Step
} from './grooveboxSynth';

export const MAX_WAV_LOOP_SEC = 64;
export const MAX_WAV_SONG_SEC = 120;
export const WAV_TAIL_SEC = 1.6;
export const TARGET_TRUE_PEAK_LINEAR = Math.pow(10, -1.0 / 20); // -1.0 dBTP (~0.89125)

export type WavExportMode = 'loop' | 'song';

export interface WavExportEstimate {
	bars: number;
	durationSec: number;
	bytes: number;
	mb: number;
	sampleRate: number;
	warnings: string[];
	exceedsCap: boolean;
}

export function getExportSampleRate(): number {
	const liveCtx = typeof window !== 'undefined' ? audioHub.getContext() : null;
	return liveCtx?.sampleRate && Number.isFinite(liveCtx.sampleRate) ? liveCtx.sampleRate : 44100;
}

export function getExportBarsList(
	proj: GrooveboxProjectV2,
	mode: WavExportMode,
	loopBars = 2
): number[] {
	if (mode === 'song') {
		const out: number[] = [];
		for (const entry of proj.arrangement) {
			const idx = Math.max(0, Math.min(proj.patterns.length - 1, entry.patternIdx));
			for (let r = 0; r < entry.repeats; r++) out.push(idx);
		}
		return out.length > 0 ? out : [0];
	}
	const count = Math.max(1, Math.min(8, Math.round(loopBars)));
	const out: number[] = [];
	for (let b = 0; b < count; b++) {
		out.push((proj.activeEditIdx + b) % proj.patterns.length);
	}
	return out;
}

export function estimateWavExport(
	proj: GrooveboxProjectV2,
	mode: WavExportMode,
	loopBars = 2,
	sampleRate = getExportSampleRate()
): WavExportEstimate {
	const barsList = getExportBarsList(proj, mode, loopBars);
	const barSec = (60 / Math.max(60, proj.bpm)) * 4;
	const durationSec = barsList.length * barSec;
	const cap = mode === 'song' ? MAX_WAV_SONG_SEC : MAX_WAV_LOOP_SEC;
	const totalFrames = Math.ceil(durationSec * sampleRate);
	const bytes = 44 + totalFrames * 4; // 16-bit stereo = 4B/frame
	const warnings: string[] = [];

	if (mode === 'loop' && barsList.length % 3 !== 0) {
		warnings.push('3/16 dub delay wraps cleanly every 3 bars (minor tail seam expected on non-3-bar loop).');
	}
	if (proj.knobs.revDecay > 78) {
		warnings.push('High plate reverb decay (>78%) produces a long wrap tail.');
	}
	if (durationSec > cap) {
		warnings.push(`Exceeds ${cap}s ${mode} export safety cap.`);
	}

	return {
		bars: barsList.length,
		durationSec,
		bytes,
		mb: Math.round((bytes / (1024 * 1024)) * 100) / 100,
		sampleRate,
		warnings,
		exceedsCap: durationSec > cap
	};
}

function getOfflineCtxCtor(): (new (channels: number, length: number, sampleRate: number) => OfflineAudioContext) | null {
	if (typeof window === 'undefined') return null;
	const w = window as unknown as {
		OfflineAudioContext?: typeof OfflineAudioContext;
		webkitOfflineAudioContext?: typeof OfflineAudioContext;
	};
	return w.OfflineAudioContext || w.webkitOfflineAudioContext || null;
}

function startOfflineRender(ctx: OfflineAudioContext): Promise<AudioBuffer> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (buf: AudioBuffer) => {
			if (!settled) {
				settled = true;
				resolve(buf);
			}
		};
		const fail = (err: unknown) => {
			if (!settled) {
				settled = true;
				reject(err);
			}
		};
		ctx.oncomplete = (ev) => finish(ev.renderedBuffer);
		try {
			const maybePromise = ctx.startRendering();
			if (maybePromise && typeof maybePromise.then === 'function') {
				maybePromise.then(finish, fail);
			}
		} catch (err) {
			fail(err);
		}
	});
}

/** 4× linear/cubic inter-sample peak estimate for true-peak `-1.0 dBTP` normalization. */
export function estimateTruePeak4x(left: Float32Array, right: Float32Array): number {
	let peak = 0;
	const scan = (arr: Float32Array) => {
		const n = arr.length;
		for (let i = 0; i < n; i++) {
			const a = arr[i];
			const absA = Math.abs(a);
			if (absA > peak) peak = absA;
			if (i + 1 < n) {
				const b = arr[i + 1];
				const p1 = Math.abs(a * 0.75 + b * 0.25);
				const p2 = Math.abs((a + b) * 0.5);
				const p3 = Math.abs(a * 0.25 + b * 0.75);
				if (p1 > peak) peak = p1;
				if (p2 > peak) peak = p2;
				if (p3 > peak) peak = p3;
			}
		}
	};
	scan(left);
	scan(right);
	return peak;
}

/** Encodes stereo float arrays to TPDF-dithered 16-bit PCM RIFF/WAVE bytes. */
export function encodeStereoWav16(
	left: Float32Array,
	right: Float32Array,
	sampleRate: number,
	seed = 42
): Uint8Array {
	const frames = Math.min(left.length, right.length);
	const dataBytes = frames * 4;
	const buf = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buf);

	const writeAscii = (off: number, str: string) => {
		for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
	};

	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true); // PCM chunk size
	view.setUint16(20, 1, true); // PCM format
	view.setUint16(22, 2, true); // stereo
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 4, true); // byte rate
	view.setUint16(32, 4, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	writeAscii(36, 'data');
	view.setUint32(40, dataBytes, true);

	// -1.0 dBTP 4× peak normalization
	const peak = estimateTruePeak4x(left, right);
	const gain = peak > 0.0001 ? Math.min(4.0, TARGET_TRUE_PEAK_LINEAR / peak) : 1.0;

	// Deterministic TPDF dither
	let rng = seed >>> 0;
	const nextRand = () => {
		rng = (rng + 0x6d2b79f5) >>> 0;
		let r = Math.imul(rng ^ (rng >>> 15), 1 | rng);
		r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
		return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
	};

	let offset = 44;
	const scale = 32767;
	for (let i = 0; i < frames; i++) {
		const ditherL = (nextRand() - nextRand()) / 32768;
		const ditherR = (nextRand() - nextRand()) / 32768;
		const sL = Math.max(-1, Math.min(1, left[i] * gain + ditherL));
		const sR = Math.max(-1, Math.min(1, right[i] * gain + ditherR));
		view.setInt16(offset, Math.round(sL * scale), true);
		view.setInt16(offset + 2, Math.round(sR * scale), true);
		offset += 4;
	}

	return new Uint8Array(buf);
}

/**
 * Performs the full D10 + D11 bounce:
 * 1. Render `1× (loopDur + tailSec)` without compressor.
 * 2. Fold tail onto `[0, tailLen]` (seamless loop!) when `mode === 'loop'`.
 * 3. Run folded audio through a cloned `audioHub.compressor` pass (`live === offline`).
 * 4. Normalize to `-1.0 dBTP` + TPDF dither 16-bit stereo RIFF/WAVE.
 */
export async function renderProjectToWav(
	proj: GrooveboxProjectV2,
	mode: WavExportMode,
	loopBars = 2
): Promise<{ bytes: Uint8Array; estimate: WavExportEstimate }> {
	const OfflineCtor = getOfflineCtxCtor();
	if (!OfflineCtor) {
		throw new Error('OfflineAudioContext is not supported in this browser.');
	}

	const sampleRate = getExportSampleRate();
	const estimate = estimateWavExport(proj, mode, loopBars, sampleRate);
	if (estimate.exceedsCap) {
		throw new Error(estimate.warnings[estimate.warnings.length - 1] || 'Export duration exceeds cap.');
	}

	const barsList = getExportBarsList(proj, mode, loopBars);
	const sixteenthSec = 60 / Math.max(60, proj.bpm) / 4;
	const mainFrames = Math.ceil(estimate.durationSec * sampleRate);
	const tailFrames = Math.ceil(WAV_TAIL_SEC * sampleRate);
	const renderFrames = mainFrames + tailFrames;

	// Pass 1: Pre-compressor render (1× loop + tail)
	const ctx1 = new OfflineCtor(2, renderFrames, sampleRate);
	const buffers = buildSharedSynthBuffers(ctx1, 0.35, proj.seed);
	const graph = createGrooveboxGraph(ctx1, ctx1.destination, buffers, proj.bpm);
	applyGraphMixAndKnobs(graph, 0, proj.bpm, proj.kit, proj.knobs, proj.mix);

	const schedState = createStepSchedulerState();
	const muteMask = computeEffectiveMuteMask(proj.mix);
	let tCursor = 0;
	for (let b = 0; b < barsList.length; b++) {
		const pat = proj.patterns[barsList[b]] ?? proj.patterns[0];
		for (let s = 0; s < GROOVEBOX_V2_STEPS; s++) {
			const isOdd = s % 2 === 1;
			const swing = isOdd ? (proj.knobs.swing / 100) * 0.42 * sixteenthSec : 0;
			scheduleV2Step(
				ctx1,
				graph,
				buffers,
				schedState,
				pat,
				proj.mix,
				proj.knobs,
				proj.kit,
				proj.scaleId,
				muteMask,
				proj.ghostKick,
				proj.seed,
				b,
				s,
				tCursor + swing,
				sixteenthSec
			);
			tCursor += sixteenthSec;
		}
	}

	const rawBuf = await startOfflineRender(ctx1);
	const outFrames = mode === 'loop' ? mainFrames : renderFrames;
	const foldedL = new Float32Array(outFrames);
	const foldedR = new Float32Array(outFrames);
	const rawL = rawBuf.getChannelData(0);
	const rawR = rawBuf.numberOfChannels > 1 ? rawBuf.getChannelData(1) : rawL;

	for (let i = 0; i < mainFrames; i++) {
		foldedL[i] = rawL[i];
		foldedR[i] = rawR[i];
	}
	if (mode === 'loop') {
		// Additive tail fold onto start of loop for seamless wrap!
		const foldLen = Math.min(tailFrames, mainFrames);
		for (let i = 0; i < foldLen; i++) {
			foldedL[i] += rawL[mainFrames + i];
			foldedR[i] += rawR[mainFrames + i];
		}
	} else {
		for (let i = mainFrames; i < renderFrames; i++) {
			foldedL[i] = rawL[i];
			foldedR[i] = rawR[i];
		}
	}

	// Pass 2: Identical cloned `audioHub.compressor` stage (`live === offline`)
	const ctx2 = new OfflineCtor(2, outFrames, sampleRate);
	const inBuf = ctx2.createBuffer(2, outFrames, sampleRate);
	inBuf.copyToChannel(foldedL, 0);
	inBuf.copyToChannel(foldedR, 1);

	const src = ctx2.createBufferSource();
	src.buffer = inBuf;
	const comp = ctx2.createDynamicsCompressor();
	comp.threshold.setValueAtTime(AUDIO_HUB_COMP_PARAMS.threshold, 0);
	comp.knee.setValueAtTime(AUDIO_HUB_COMP_PARAMS.knee, 0);
	comp.ratio.setValueAtTime(AUDIO_HUB_COMP_PARAMS.ratio, 0);
	comp.attack.setValueAtTime(AUDIO_HUB_COMP_PARAMS.attack, 0);
	comp.release.setValueAtTime(AUDIO_HUB_COMP_PARAMS.release, 0);

	src.connect(comp);
	comp.connect(ctx2.destination);
	src.start(0);

	const finalBuf = await startOfflineRender(ctx2);
	const finalL = finalBuf.getChannelData(0);
	const finalR = finalBuf.numberOfChannels > 1 ? finalBuf.getChannelData(1) : finalL;

	return {
		bytes: encodeStereoWav16(finalL, finalR, sampleRate, proj.seed),
		estimate
	};
}
