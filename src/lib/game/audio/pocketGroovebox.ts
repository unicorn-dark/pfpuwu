// src/lib/game/audio/pocketGroovebox.ts
/**
 * Live PO-98 / Volca Neon Groovebox engine backed by `grooveboxSynth.ts` (D4 + D6 + D7):
 * - Single shared AudioContext via `audioHub.musicBus` (D6 single dynamics stage).
 * - Exact node ceiling: 53 persistent + 23 transient drum nodes = 76 <= 80 nodes!
 * - Quantized `BAR | 1/16` jumps (D2, zero node-kill registry), 12ms tick / 45ms lookahead.
 * - Reused persistent inline Blob Worker (zero Blob URL churn across Play/Pause toggles).
 * - Ring buffer flush, `activeDrumNodes = 0`, and 8ms isolated fade-out on stop.
 * - Plays both legacy v1 `GrooveboxPattern` (A/B/AB) and v2 `GrooveboxProjectV2` (A–H + Song Chain).
 */

import {
	GROOVEBOX_STEPS_PER_BANK,
	GROOVEBOX_TOTAL_STEPS,
	clonePattern,
	getGrooveboxPreset,
	type GrooveboxPattern,
	type GrooveboxPunchFxId,
	type GrooveboxTrackId
} from '$lib/game/activities/grooveboxModel';
import {
	GROOVEBOX_V2_STEPS,
	computeEffectiveMuteMask,
	upgradeV1ToV2,
	type GrooveboxProjectV2,
	type GrooveboxV2TrackId
} from '$lib/game/activities/grooveboxProjectV2';
import { audioHub } from './audioHub';
import {
	GB_OUT_TRIM,
	applyGraphMixAndKnobs,
	buildSharedSynthBuffers,
	createGrooveboxGraph,
	createStepSchedulerState,
	destroyGrooveboxGraph,
	scheduleV2Step,
	type GrooveboxGraphNodes,
	type SharedSynthBuffers,
	type StepSchedulerState
} from './grooveboxSynth';

const SCHEDULER_INTERVAL_MS = 12;
const LOOKAHEAD_SEC = 0.045;
const PLAYHEAD_RING_SIZE = 16;

interface PlayheadEntry {
	step: number; // 0..15 within bank
	bank: 0 | 1;
	patternIdx: number;
	songEntryIdx: number;
	audioTime: number;
}

export interface PlayheadState {
	step: number; // 0..15 within active bank
	bank: 0 | 1;
	patternIdx: number;
	queuedIdx: number | null;
	songEntryIdx: number;
	playing: boolean;
}

export class PocketGrooveboxEngine {
	private ctx: AudioContext | null = null;
	private graph: GrooveboxGraphNodes | null = null;
	private buffers: SharedSynthBuffers | null = null;
	private schedState: StepSchedulerState = createStepSchedulerState();

	private pattern: GrooveboxPattern = getGrooveboxPreset('berlin_acid');
	private projectV2: GrooveboxProjectV2 | null = null;
	private songMode = false;
	private playing = false;
	private activePunchFx: GrooveboxPunchFxId | null = null;

	// Persistent scheduler state (reused Blob Worker)
	private worker: Worker | null = null;
	private workerUrl: string | null = null;
	private workerActive = false;
	private intervalTimer: ReturnType<typeof setInterval> | null = null;

	private nextStepTime = 0;
	private stepCursor = 0; // 0..15 within playbackSlot
	private playbackSlot = 0; // 0..7
	private songEntryIdx = 0;
	private barInEntry = 0;
	private barCounter = 0;
	private pendingJump: { targetIdx: number; quantize: 'bar' | 'step16' } | null = null;
	private lastLatchedSlot = 0;
	private lastLatchedStep = 0;
	private lastAppliedKey = '';

	// 16-slot speaker-synced playhead ring buffer
	private ring: PlayheadEntry[] = Array.from({ length: PLAYHEAD_RING_SIZE }, () => ({
		step: 0,
		bank: 0 as 0 | 1,
		patternIdx: 0,
		songEntryIdx: 0,
		audioTime: -1
	}));
	private ringWriteIdx = 0;

	private getActiveProject(): GrooveboxProjectV2 {
		if (this.projectV2) return this.projectV2;
		const up = upgradeV1ToV2(this.pattern, 'v1_live');
		this.projectV2 = up;
		return up;
	}

	private clearPlayheadRing(): void {
		for (let i = 0; i < PLAYHEAD_RING_SIZE; i++) this.ring[i].audioTime = -1;
		this.ringWriteIdx = 0;
	}

	private flushFutureRingEntries(cutoffTime: number): void {
		for (let i = 0; i < PLAYHEAD_RING_SIZE; i++) {
			if (this.ring[i].audioTime > cutoffTime) this.ring[i].audioTime = -1;
		}
	}

	private ensureContext(): AudioContext | null {
		const shared = audioHub.getContext();
		if (!shared) return null;
		if (this.ctx !== shared) {
			this.teardownBus(false);
			this.ctx = shared;
			this.buffers = null;
		}
		if (!this.buffers) {
			this.buffers = buildSharedSynthBuffers(shared, 0.35, this.getActiveProject().seed);
		}
		return shared;
	}

	private ensureBus(ctx: AudioContext): GrooveboxGraphNodes | null {
		if (this.graph) return this.graph;
		const out = audioHub.musicBus || ctx.destination;
		if (!out || !this.buffers) return null;
		const proj = this.getActiveProject();
		this.graph = createGrooveboxGraph(ctx, out, this.buffers, proj.bpm);
		this.lastAppliedKey = '';
		this.applyMixKnobsIfChanged(ctx, proj);
		if (this.activePunchFx) this.applyPunchFxNodes(this.activePunchFx);
		return this.graph;
	}

	private applyMixKnobsIfChanged(ctx: AudioContext, proj: GrooveboxProjectV2): void {
		if (!this.graph) return;
		const key = `${proj.bpm}|${proj.kit}|${proj.knobs.tilt}|${proj.knobs.revDecay}|${proj.mix.bd.pan}|${proj.mix.sd.pan}|${proj.mix.hh.pan}|${proj.mix.cp.pan}|${proj.mix.bass.pan}|${proj.mix.lead.pan}|${proj.mix.chord.pan}`;
		if (key === this.lastAppliedKey) return;
		this.lastAppliedKey = key;
		applyGraphMixAndKnobs(this.graph, ctx.currentTime, proj.bpm, proj.kit, proj.knobs, proj.mix);
	}

	private idleTeardownTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingDestroyTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingDestroyGraph: GrooveboxGraphNodes | null = null;
	private previewScratchPat: GrooveboxProjectV2['patterns'][number] | null = null;

	private clearIdleAndDestroyTimers(destroyPendingImmediately = false): void {
		if (this.idleTeardownTimer !== null) {
			clearTimeout(this.idleTeardownTimer);
			this.idleTeardownTimer = null;
		}
		if (this.pendingDestroyTimer !== null) {
			clearTimeout(this.pendingDestroyTimer);
			this.pendingDestroyTimer = null;
			if (destroyPendingImmediately && this.pendingDestroyGraph) {
				const g = this.pendingDestroyGraph;
				this.pendingDestroyGraph = null;
				destroyGrooveboxGraph(g);
			}
		}
	}

	private armIdleReaper(delayMs = 4_000): void {
		if (this.playing) return;
		if (this.idleTeardownTimer !== null) {
			clearTimeout(this.idleTeardownTimer);
		}
		this.idleTeardownTimer = setTimeout(() => {
			this.idleTeardownTimer = null;
			if (!this.playing && this.graph) {
				this.teardownBus(true);
			}
		}, delayMs);
	}

	/** Click-free teardown for stopped preview graphs (leaves active playback untouched). */
	public teardownIfIdle(delayMs = 150): void {
		if (this.playing || !this.graph) return;
		this.armIdleReaper(delayMs);
	}

	private teardownBus(gracefulFade = false): void {
		this.clearIdleAndDestroyTimers(true);
		const g = this.graph;
		if (!g) return;
		this.graph = null;
		this.lastAppliedKey = '';
		const prevExt = this.schedState.externalNodeBudget;
		this.schedState = createStepSchedulerState();
		this.schedState.externalNodeBudget = prevExt;

		const destroy = () => {
			if (this.pendingDestroyGraph === g) {
				this.pendingDestroyGraph = null;
			}
			destroyGrooveboxGraph(g);
		};
		if (gracefulFade && this.ctx && (this.ctx.state as string) === 'running') {
			const now = this.ctx.currentTime;
			try {
				g.gbOutTrim.gain.cancelScheduledValues(now);
				g.gbOutTrim.gain.setValueAtTime(g.gbOutTrim.gain.value, now);
				g.gbOutTrim.gain.linearRampToValueAtTime(0.0001, now + 0.02);
			} catch {}
			this.pendingDestroyGraph = g;
			this.pendingDestroyTimer = setTimeout(() => {
				this.pendingDestroyTimer = null;
				destroy();
			}, 25);
		} else {
			destroy();
		}
	}

	public setPattern(pat: GrooveboxPattern): void {
		this.pattern = clonePattern(pat);
		this.projectV2 = upgradeV1ToV2(this.pattern, 'v1_live');
		if (this.ctx && this.graph) {
			this.applyMixKnobsIfChanged(this.ctx, this.projectV2);
		}
	}

	public setV2Project(proj: GrooveboxProjectV2): void {
		this.projectV2 = proj;
		if (this.playbackSlot >= proj.patterns.length) {
			this.playbackSlot = 0;
		}
		if (this.ctx && this.graph) {
			this.applyMixKnobsIfChanged(this.ctx, proj);
		}
	}

	public setSongMode(enabled: boolean): void {
		this.songMode = enabled;
		if (enabled) {
			this.songEntryIdx = 0;
			this.barInEntry = 0;
		}
	}

	public getPattern(): GrooveboxPattern {
		return this.pattern;
	}

	public isPlaying(): boolean {
		return this.playing;
	}

	public setExternalNodeBudget(nodes: number): void {
		this.schedState.externalNodeBudget = Math.max(0, Math.round(Number.isFinite(nodes) ? nodes : 0));
	}

	public setPunchFx(fx: GrooveboxPunchFxId | null): void {
		this.activePunchFx = fx;
		this.applyPunchFxNodes(fx);
	}

	public getPunchFx(): GrooveboxPunchFxId | null {
		return this.activePunchFx;
	}

	private applyPunchFxNodes(fx: GrooveboxPunchFxId | null): void {
		if (!this.graph || !this.ctx) return;
		const now = this.ctx.currentTime;
		if (fx === 'dive') {
			this.graph.gbFxLpf.frequency.setTargetAtTime(260, now, 0.025);
			this.graph.gbFxLpf.Q.setTargetAtTime(4.6, now, 0.025);
			this.graph.gbFxHpf.frequency.setTargetAtTime(20, now, 0.03);
			this.graph.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.03);
			this.graph.dubSend.gain.setTargetAtTime(0.16, now, 0.04);
			this.graph.dubFeedback.gain.setTargetAtTime(0.32, now, 0.04);
		} else if (fx === 'echo') {
			this.graph.dubSend.gain.setTargetAtTime(0.62, now, 0.02);
			this.graph.dubFeedback.gain.setTargetAtTime(0.72, now, 0.02);
			this.graph.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
			this.graph.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
			this.graph.gbFxHpf.frequency.setTargetAtTime(20, now, 0.04);
			this.graph.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.04);
		} else if (fx === 'break') {
			this.graph.gbFxHpf.frequency.setTargetAtTime(420, now, 0.02);
			this.graph.gbFxHpf.Q.setTargetAtTime(2.2, now, 0.02);
			this.graph.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
			this.graph.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
			this.graph.dubSend.gain.setTargetAtTime(0.16, now, 0.04);
			this.graph.dubFeedback.gain.setTargetAtTime(0.32, now, 0.04);
		} else {
			this.graph.gbFxLpf.frequency.setTargetAtTime(20000, now, 0.04);
			this.graph.gbFxLpf.Q.setTargetAtTime(0.707, now, 0.04);
			this.graph.gbFxHpf.frequency.setTargetAtTime(20, now, 0.04);
			this.graph.gbFxHpf.Q.setTargetAtTime(0.707, now, 0.04);
			this.graph.dubSend.gain.setTargetAtTime(0.16, now, 0.05);
			this.graph.dubFeedback.gain.setTargetAtTime(0.32, now, 0.05);
		}
	}

	public start(pat?: GrooveboxPattern): void {
		if (pat) {
			this.pattern = clonePattern(pat);
			this.projectV2 = upgradeV1ToV2(this.pattern, 'v1_live');
			this.songMode = this.pattern.chainMode === 'AB';
		}
		this.startInternal(this.pattern.chainMode === 'B' ? 1 : 0);
	}

	public startV2(proj: GrooveboxProjectV2, startPatternIdx = 0, songMode = false): void {
		this.projectV2 = proj;
		this.songMode = songMode;
		this.startInternal(Math.max(0, Math.min(proj.patterns.length - 1, startPatternIdx)));
	}

	private startInternal(startSlot: number): void {
		if (typeof window === 'undefined') return;
		// Cancel idle reaper & immediately destroy any fading old graph so live node count stays <= 80
		this.clearIdleAndDestroyTimers(true);
		const ctx = this.ensureContext();
		if (!ctx) return;
		audioHub.unlock();
		const graph = this.ensureBus(ctx);
		if (!graph) return;
		try {
			const now = ctx.currentTime;
			graph.gbOutTrim.gain.cancelScheduledValues(now);
			graph.gbOutTrim.gain.setValueAtTime(GB_OUT_TRIM, now);
		} catch {}

		this.stopScheduler();
		this.clearPlayheadRing();
		this.schedState.activeDrumNodes = 0;
		this.schedState.bassPrevFreq = 0;
		this.schedState.leadPrevFreq = 0;
		this.schedState.lastSidechainEndTime = -1;
		this.pendingJump = null;
		this.playing = true;
		this.playbackSlot = startSlot;
		this.stepCursor = 0;
		this.songEntryIdx = 0;
		this.barInEntry = 0;
		this.barCounter = 0;
		this.lastLatchedSlot = startSlot;
		this.lastLatchedStep = 0;
		this.nextStepTime = ctx.currentTime + 0.025;

		audioHub.setKickImpulseProvider(() => this.getKickImpulse());
		this.startScheduler();
	}

	public stop(): void {
		this.playing = false;
		this.activePunchFx = null;
		this.pendingJump = null;
		this.schedState.activeDrumNodes = 0;
		this.clearPlayheadRing();
		this.stopScheduler();
		audioHub.setKickImpulseProvider(null);
		this.teardownBus(true);
	}

	public dispose(): void {
		this.playing = false;
		this.activePunchFx = null;
		this.pendingJump = null;
		this.schedState.activeDrumNodes = 0;
		this.clearPlayheadRing();
		this.stopScheduler();
		this.cleanupWorker();
		audioHub.setKickImpulseProvider(null);
		this.teardownBus(false);
		this.ctx = null;
	}

	public requestBankJump(bankIdx: number, quantize: 'bar' | 'step16' = 'bar'): void {
		const proj = this.getActiveProject();
		const clamped = Math.max(0, Math.min(proj.patterns.length - 1, Math.round(bankIdx)));
		if (!this.playing) {
			this.playbackSlot = clamped;
			this.stepCursor = 0;
			this.pendingJump = null;
			return;
		}
		if (this.playbackSlot === clamped && !this.pendingJump) return;
		this.pendingJump = { targetIdx: clamped, quantize };
		if (this.ctx) this.flushFutureRingEntries(this.ctx.currentTime + 0.005);
	}

	private ensurePersistentWorker(): boolean {
		if (this.worker) return true;
		if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
			try {
				const src = `let t=null;onmessage=(e)=>{if(e.data==='start'){if(t)clearInterval(t);t=setInterval(()=>postMessage('tick'),${SCHEDULER_INTERVAL_MS});}else if(e.data==='stop'){if(t){clearInterval(t);t=null;}}};`;
				const blob = new Blob([src], { type: 'application/javascript' });
				this.workerUrl = URL.createObjectURL(blob);
				this.worker = new Worker(this.workerUrl);
				this.worker.onmessage = () => this.schedulePendingSteps();
				return true;
			} catch {
				this.cleanupWorker();
			}
		}
		return false;
	}

	private startScheduler(): void {
		if (this.ensurePersistentWorker() && this.worker) {
			this.workerActive = true;
			this.worker.postMessage('start');
			return;
		}
		this.intervalTimer = setInterval(() => this.schedulePendingSteps(), SCHEDULER_INTERVAL_MS);
	}

	private cleanupWorker(): void {
		this.workerActive = false;
		if (this.worker) {
			try {
				this.worker.postMessage('stop');
				this.worker.terminate();
			} catch {}
			this.worker = null;
		}
		if (this.workerUrl) {
			try {
				URL.revokeObjectURL(this.workerUrl);
			} catch {}
			this.workerUrl = null;
		}
	}

	private stopScheduler(): void {
		if (this.worker && this.workerActive) {
			this.workerActive = false;
			try {
				this.worker.postMessage('stop');
			} catch {}
		}
		if (this.intervalTimer !== null) {
			clearInterval(this.intervalTimer);
			this.intervalTimer = null;
		}
	}

	public getBeatPosition(): number {
		const ctx = this.ctx;
		const proj = this.getActiveProject();
		const globalStep = (this.playbackSlot % 2) * GROOVEBOX_STEPS_PER_BANK + this.stepCursor;
		if (!this.playing || !ctx) return globalStep;
		const sixteenthSec = 60 / Math.max(60, proj.bpm) / 4;
		const frac = Math.max(-2, Math.min(2, (this.nextStepTime - ctx.currentTime) / sixteenthSec));
		return (((globalStep - frac) % GROOVEBOX_TOTAL_STEPS) + GROOVEBOX_TOTAL_STEPS) % GROOVEBOX_TOTAL_STEPS;
	}

	public syncPhase(beatPos: number): void {
		if (!this.ctx || !this.playing || !Number.isFinite(beatPos)) return;
		const wrapped = ((beatPos % GROOVEBOX_TOTAL_STEPS) + GROOVEBOX_TOTAL_STEPS) % GROOVEBOX_TOTAL_STEPS;
		const cur = this.getBeatPosition();
		const drift = Math.min(Math.abs(wrapped - cur), GROOVEBOX_TOTAL_STEPS - Math.abs(wrapped - cur));
		if (drift <= 0.35) return;
		const nextIdx = Math.floor(wrapped) % GROOVEBOX_TOTAL_STEPS;
		const frac = wrapped - Math.floor(wrapped);
		const sixteenthSec = 60 / Math.max(60, this.getActiveProject().bpm) / 4;
		this.playbackSlot = nextIdx >= GROOVEBOX_STEPS_PER_BANK ? 1 : 0;
		this.stepCursor = nextIdx % GROOVEBOX_STEPS_PER_BANK;
		this.nextStepTime = this.ctx.currentTime + Math.max(0.004, (1 - frac) * sixteenthSec);
		this.flushFutureRingEntries(this.ctx.currentTime);
	}

	public syncPatternPhase(patternIdx: number, stepFrac: number, force = false): void {
		if (!this.ctx || !this.playing || !Number.isFinite(stepFrac)) return;
		const proj = this.getActiveProject();
		const targetIdx = Math.max(0, Math.min(proj.patterns.length - 1, Math.round(patternIdx)));
		const wrappedStep = ((stepFrac % GROOVEBOX_V2_STEPS) + GROOVEBOX_V2_STEPS) % GROOVEBOX_V2_STEPS;
		const drift = Math.min(
			Math.abs(wrappedStep - this.stepCursor),
			GROOVEBOX_V2_STEPS - Math.abs(wrappedStep - this.stepCursor)
		);
		if (!force && this.playbackSlot === targetIdx && drift <= 0.35) return;
		const nextStep = Math.floor(wrappedStep) % GROOVEBOX_V2_STEPS;
		const frac = wrappedStep - Math.floor(wrappedStep);
		const sixteenthSec = 60 / Math.max(60, proj.bpm) / 4;
		this.playbackSlot = targetIdx;
		this.stepCursor = nextStep;
		this.nextStepTime = this.ctx.currentTime + Math.max(0.004, (1 - frac) * sixteenthSec);
		this.flushFutureRingEntries(this.ctx.currentTime);
	}

	public getPlayheadState(audioTime?: number): PlayheadState {
		if (!this.playing || !this.ctx) {
			return {
				step: this.stepCursor % GROOVEBOX_V2_STEPS,
				bank: (this.playbackSlot % 2) as 0 | 1,
				patternIdx: this.playbackSlot,
				queuedIdx: this.pendingJump ? this.pendingJump.targetIdx : null,
				songEntryIdx: this.songEntryIdx,
				playing: false
			};
		}
		const now = audioTime ?? this.ctx.currentTime;
		let best: PlayheadEntry | null = null;
		for (let i = 0; i < PLAYHEAD_RING_SIZE; i++) {
			const e = this.ring[i];
			if (e.audioTime >= 0 && e.audioTime <= now) {
				if (!best || e.audioTime > best.audioTime) best = e;
			}
		}
		if (best) {
			return {
				step: best.step,
				bank: best.bank,
				patternIdx: best.patternIdx,
				queuedIdx: this.pendingJump ? this.pendingJump.targetIdx : null,
				songEntryIdx: best.songEntryIdx,
				playing: true
			};
		}
		return {
			step: this.stepCursor % GROOVEBOX_V2_STEPS,
			bank: (this.playbackSlot % 2) as 0 | 1,
			patternIdx: this.playbackSlot,
			queuedIdx: this.pendingJump ? this.pendingJump.targetIdx : null,
			songEntryIdx: this.songEntryIdx,
			playing: true
		};
	}

	public getKickImpulse(): number {
		if (!this.playing || !this.ctx) return 0;
		const dt = this.ctx.currentTime - this.schedState.lastKickAudioTime;
		if (dt < 0 || dt > 0.24) return 0;
		return Math.exp(-dt * 14);
	}

	private pushRing(step: number, patternIdx: number, songEntryIdx: number, audioTime: number): void {
		this.ring[this.ringWriteIdx] = {
			step,
			bank: (patternIdx % 2) as 0 | 1,
			patternIdx,
			songEntryIdx,
			audioTime
		};
		this.ringWriteIdx = (this.ringWriteIdx + 1) % PLAYHEAD_RING_SIZE;
	}

	private schedulePendingSteps(): void {
		if (!this.playing) return;
		const ctx = this.ctx;
		const graph = this.graph;
		const buffers = this.buffers;
		if (!ctx || !graph || !buffers || (ctx.state as string) !== 'running') return;

		if (this.nextStepTime < ctx.currentTime - 0.15) {
			this.nextStepTime = ctx.currentTime + 0.02;
		}

		const proj = this.getActiveProject();
		this.applyMixKnobsIfChanged(ctx, proj);

		while (this.nextStepTime < ctx.currentTime + LOOKAHEAD_SEC) {
			if (this.pendingJump) {
				const hitBoundary = this.pendingJump.quantize === 'step16' || this.stepCursor === 0;
				if (hitBoundary) {
					this.playbackSlot = Math.max(0, Math.min(proj.patterns.length - 1, this.pendingJump.targetIdx));
					this.pendingJump = null;
				}
			}

			const sixteenthSec = 60 / Math.max(60, proj.bpm) / 4;
			const isStutter = this.activePunchFx === 'stutter';
			const slotIdx = isStutter ? this.lastLatchedSlot : this.playbackSlot;
			const stepIdx = isStutter ? this.lastLatchedStep : this.stepCursor;
			if (!isStutter) {
				this.lastLatchedSlot = slotIdx;
				this.lastLatchedStep = stepIdx;
			}

			const pat = proj.patterns[Math.max(0, Math.min(proj.patterns.length - 1, slotIdx))] ?? proj.patterns[0];
			const isOdd = stepIdx % 2 === 1;
			const swingOffset = isOdd ? (proj.knobs.swing / 100) * 0.42 * sixteenthSec : 0;
			const t = Math.max(ctx.currentTime + 0.004, this.nextStepTime + swingOffset);

			const isBreak = this.activePunchFx === 'break';
			const rawMute = computeEffectiveMuteMask(proj.mix);
			const effMute = isBreak ? rawMute | (1 << 0) | (1 << 4) : rawMute;

			this.pushRing(stepIdx, slotIdx, this.songEntryIdx, t);
			scheduleV2Step(
				ctx,
				graph,
				buffers,
				this.schedState,
				pat,
				proj.mix,
				proj.knobs,
				proj.kit,
				proj.scaleId,
				effMute,
				proj.ghostKick,
				proj.seed,
				this.barCounter,
				stepIdx,
				t,
				sixteenthSec
			);

			if (isStutter) {
				const stutterT = Math.max(t + 0.004, this.nextStepTime + sixteenthSec * 0.5 + swingOffset * 0.5);
				scheduleV2Step(
					ctx,
					graph,
					buffers,
					this.schedState,
					pat,
					proj.mix,
					proj.knobs,
					proj.kit,
					proj.scaleId,
					effMute,
					proj.ghostKick,
					proj.seed,
					this.barCounter,
					stepIdx,
					stutterT,
					sixteenthSec * 0.5
				);
			}

			this.nextStepTime += sixteenthSec;
			this.stepCursor++;
			if (this.stepCursor >= GROOVEBOX_V2_STEPS) {
				this.stepCursor = 0;
				this.barCounter++;
				if (this.songMode && proj.arrangement.length > 0) {
					const entry = proj.arrangement[this.songEntryIdx] ?? proj.arrangement[0];
					this.barInEntry++;
					if (this.barInEntry >= entry.repeats) {
						this.barInEntry = 0;
						this.songEntryIdx = (this.songEntryIdx + 1) % proj.arrangement.length;
						this.playbackSlot = Math.max(
							0,
							Math.min(proj.patterns.length - 1, proj.arrangement[this.songEntryIdx].patternIdx)
						);
					}
				}
			}
		}
	}

	public previewTrack(trackId: GrooveboxTrackId | GrooveboxV2TrackId, degree = 0): void {
		// Cancel idle reaper & flush any fading destroy so rapid pad taps never stack 43+43 nodes (>80 cap)
		this.clearIdleAndDestroyTimers(true);
		const ctx = this.ensureContext();
		if (!ctx) return;
		audioHub.unlock();
		const graph = this.ensureBus(ctx);
		if (!graph || !this.buffers) return;
		try {
			const now = ctx.currentTime;
			graph.gbOutTrim.gain.cancelScheduledValues(now);
			graph.gbOutTrim.gain.setValueAtTime(GB_OUT_TRIM, now);
		} catch {}

		const proj = this.getActiveProject();
		const stepDur = 60 / Math.max(60, proj.bpm) / 4;

		if (!this.previewScratchPat) {
			const mkDrum = () =>
				Array.from({ length: GROOVEBOX_V2_STEPS }, () => ({
					v: 0 as 0 | 1 | 2,
					vel: 112,
					prob: 100,
					ratchet: 1 as 1 | 2 | 3 | 4
				}));
			const mkMel = (gate: number, vel = 112) =>
				Array.from({ length: GROOVEBOX_V2_STEPS }, () => ({
					on: false,
					degree: 0,
					accent: false,
					slide: false,
					vel,
					prob: 100,
					ratchet: 1 as 1 | 2 | 3 | 4,
					gate
				}));
			this.previewScratchPat = {
				id: 'preview_scratch',
				name: 'Preview',
				octaveOffset: 0,
				drums: { bd: mkDrum(), sd: mkDrum(), hh: mkDrum(), cp: mkDrum() },
				bass: mkMel(2),
				lead: mkMel(2),
				chord: mkMel(3, 104)
			};
		}
		const scratch = this.previewScratchPat;
		scratch.octaveOffset = proj.patterns[0]?.octaveOffset ?? 0;
		scratch.drums.bd[0].v = 0;
		scratch.drums.sd[0].v = 0;
		scratch.drums.hh[0].v = 0;
		scratch.drums.cp[0].v = 0;
		scratch.bass[0].on = false;
		scratch.lead[0].on = false;
		scratch.chord[0].on = false;

		if (trackId === 'bd' || trackId === 'sd' || trackId === 'hh' || trackId === 'cp') {
			scratch.drums[trackId][0].v = trackId === 'hh' ? 1 : 2;
		} else {
			scratch[trackId][0].on = true;
			scratch[trackId][0].degree = degree;
			scratch[trackId][0].accent = true;
			scratch[trackId][0].gate = trackId === 'chord' ? 3 : 2;
		}
		scheduleV2Step(
			ctx,
			graph,
			this.buffers,
			this.schedState,
			scratch,
			proj.mix,
			proj.knobs,
			proj.kit,
			proj.scaleId,
			0,
			false,
			proj.seed,
			0,
			0,
			ctx.currentTime + 0.005,
			stepDur
		);
		if (!this.playing) {
			this.armIdleReaper(4_000);
		}
	}
}

export const pocketGroovebox = new PocketGrooveboxEngine();
