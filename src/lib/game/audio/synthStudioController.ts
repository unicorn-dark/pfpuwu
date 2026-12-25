// src/lib/game/audio/synthStudioController.ts
/**
 * Headless Synth Studio v2 Controller (S1 + C9):
 * - Owns `GrooveboxProjectV2`, dirty flag, 40-step structural-sharing Undo/Redo (`~0.5 MB`),
 *   400ms coalescing keys (dragging a knob or rolling scroll-wheel = 1 Undo checkpoint),
 *   library handle, and revision-counter subscriptions (keeps `UwUWorldApp.svelte` tiny!).
 */

import type { GrooveboxDrumTrackId, GrooveboxKitId, GrooveboxScaleId, GrooveboxWireSnap2 } from '../activities/grooveboxModel';
import {
	GROOVEBOX_PATTERN_LABELS,
	GROOVEBOX_V2_MAX_ARRANGEMENT,
	GROOVEBOX_V2_MAX_BPM,
	GROOVEBOX_V2_MAX_PATTERNS,
	GROOVEBOX_V2_MIN_BPM,
	clonePatternV2,
	createEmptyPatternV2,
	defaultFactoryProjectV2,
	projectV2ToSnap2,
	projectV2ToV1Snapshot,
	replacePatternInProject,
	sanitizeTitle,
	type DrumStepV2,
	type GlobalKnobsV2,
	type GrooveboxProjectV2,
	type GrooveboxV2MelodicTrackId,
	type GrooveboxV2TrackId,
	type MelodicStepV2,
	type PatternV2,
	type SongRepeatCount,
	type TrackMixV2
} from '../activities/grooveboxProjectV2';
import {
	clearPattern,
	doubleToNextSlot,
	fillEveryN,
	generateEuclidean,
	humanizeVelocities,
	pastePattern,
	pasteTrack,
	reverseBank,
	rotateBank,
	shiftSteps,
	transposeMelodic,
	type CopiedTrackData
} from '../activities/grooveboxTools';
import { GrooveboxLibrary, grooveboxLibrary, type LibraryTrackMeta, type LibraryUsage } from '../activities/grooveboxLibrary';
import type { BankQuantizeMode } from './clubMusicController';
import type { GrooveboxPattern } from '../activities/grooveboxModel';

export const UNDO_MAX_STEPS = 40;
export const UNDO_COALESCE_MS = 400;

export interface StudioControllerView {
	project: GrooveboxProjectV2;
	activePattern: PatternV2;
	activeEditIdx: number;
	playingPatternIdx: number;
	dirty: boolean;
	canUndo: boolean;
	canRedo: boolean;
	tracks: LibraryTrackMeta[];
	usage: LibraryUsage;
	rev: number;
	hasPatternClipboard: boolean;
	hasTrackClipboard: boolean;
}

export class SynthStudioController {
	private project: GrooveboxProjectV2;
	private library: GrooveboxLibrary;
	private now: () => number;
	private getPlayhead: (() => { bar?: number; step: number; patternIdx: number; playing?: boolean }) | null;

	private playingPatternIdx = 0;
	private dirty = false;
	private viewRev = 0;

	// C9: Structural-sharing 40-step Undo/Redo stacks with 400ms coalescing
	private undoStack: GrooveboxProjectV2[] = [];
	private redoStack: GrooveboxProjectV2[] = [];
	private lastUndoKey = '';
	private lastUndoMs = -Infinity;

	private patternClipboard: PatternV2 | null = null;
	private trackClipboard: CopiedTrackData | null = null;
	private cachedTracks: LibraryTrackMeta[] = [];
	private cachedUsage: LibraryUsage = {
		trackCount: 0,
		maxTracks: 48,
		utf16Bytes: 0,
		maxUtf16Bytes: 512 * 1024,
		pct: 0
	};
	private unsubLibraryExternal: (() => void) | null = null;
	private listeners = new Set<(view: StudioControllerView) => void>();
	private onProjectSync: ((v1: GrooveboxPattern, snap2: GrooveboxWireSnap2, kind: 'step' | 'knob' | 'instant') => void) | null = null;

	constructor(deps?: {
		library?: GrooveboxLibrary;
		initialProject?: GrooveboxProjectV2;
		now?: () => number;
		getPlayhead?: () => { bar?: number; step: number; patternIdx: number; playing?: boolean };
	}) {
		this.library = deps?.library ?? grooveboxLibrary;
		this.now = deps?.now ?? (() => Date.now());
		this.getPlayhead = deps?.getPlayhead ?? null;
		this.project = deps?.initialProject ?? defaultFactoryProjectV2('berlin_acid');
		this.playingPatternIdx = this.project.activeEditIdx;
		this.refreshLibraryCache();
		if (typeof this.library.onExternalChange === 'function') {
			this.unsubLibraryExternal = this.library.onExternalChange(() => {
				this.refreshLibraryCache();
				this.emit();
			});
		}
	}

	public refreshLibraryCache(): void {
		const summary = this.library.getSummary();
		this.cachedTracks = summary.tracks;
		this.cachedUsage = summary.usage;
	}

	public dispose(): void {
		this.unsubLibraryExternal?.();
		this.unsubLibraryExternal = null;
		this.listeners.clear();
	}

	public getPlayingPatternIdx(): number {
		return this.playingPatternIdx;
	}

	public setSyncCallback(
		cb: ((v1: GrooveboxPattern, snap2: GrooveboxWireSnap2, kind: 'step' | 'knob' | 'instant') => void) | null
	): void {
		this.onProjectSync = cb;
	}

	public subscribe(listener: (view: StudioControllerView) => void): () => void {
		this.listeners.add(listener);
		listener(this.getView());
		return () => this.listeners.delete(listener);
	}

	public getProject(): GrooveboxProjectV2 {
		return this.project;
	}

	public getCurrentSnap2(bar = 0, step = 0): GrooveboxWireSnap2 {
		return projectV2ToSnap2(this.project, this.playingPatternIdx, bar, step);
	}

	public getCurrentV1Snapshot(): GrooveboxPattern {
		const bIdx = Math.min(this.project.patterns.length - 1, this.playingPatternIdx === 0 ? 1 : 0);
		return projectV2ToV1Snapshot(this.project, this.playingPatternIdx, bIdx, 'A');
	}

	public getView(): StudioControllerView {
		const idx = Math.max(0, Math.min(this.project.patterns.length - 1, this.project.activeEditIdx));
		return {
			project: this.project,
			activePattern: this.project.patterns[idx],
			activeEditIdx: idx,
			playingPatternIdx: this.playingPatternIdx,
			dirty: this.dirty,
			canUndo: this.undoStack.length > 0,
			canRedo: this.redoStack.length > 0,
			tracks: this.cachedTracks,
			usage: this.cachedUsage,
			rev: this.viewRev,
			hasPatternClipboard: this.patternClipboard !== null,
			hasTrackClipboard: this.trackClipboard !== null
		};
	}

	private emit(kind?: 'step' | 'knob' | 'instant'): void {
		this.viewRev++;
		if (kind && this.onProjectSync) {
			const ph = this.getPlayhead?.();
			const liveIdx = ph?.playing ? ph.patternIdx : this.playingPatternIdx;
			const liveBar = ph?.playing ? (ph.bar ?? 0) : 0;
			const liveStep = ph?.playing ? ph.step : 0;
			const snap2 = projectV2ToSnap2(this.project, liveIdx, liveBar, liveStep);
			const v1 = this.getCurrentV1Snapshot();
			this.onProjectSync(v1, snap2, kind);
		}
		if (this.listeners.size === 0) return;
		const view = this.getView();
		for (const fn of this.listeners) fn(view);
	}

	private pushUndo(coalesceKey?: string): void {
		const t = this.now();
		if (coalesceKey && coalesceKey === this.lastUndoKey && t - this.lastUndoMs < UNDO_COALESCE_MS) {
			this.lastUndoMs = t;
			return;
		}
		this.undoStack.push(this.project);
		if (this.undoStack.length > UNDO_MAX_STEPS) {
			this.undoStack.shift();
		}
		this.redoStack.length = 0;
		this.lastUndoKey = coalesceKey ?? '';
		this.lastUndoMs = t;
	}

	public undo(): boolean {
		const prev = this.undoStack.pop();
		if (!prev) return false;
		this.redoStack.push(this.project);
		this.project = prev;
		this.lastUndoKey = '';
		this.dirty = true;
		this.emit('instant');
		return true;
	}

	public redo(): boolean {
		const next = this.redoStack.pop();
		if (!next) return false;
		this.undoStack.push(this.project);
		this.project = next;
		this.lastUndoKey = '';
		this.dirty = true;
		this.emit('instant');
		return true;
	}

	// --- Project Metadata / Global Controls ---

	public setTitle(title: string): void {
		this.pushUndo('title');
		this.project = { ...this.project, title: sanitizeTitle(title, 'Untitled Beat', 40), updatedAt: this.now() };
		this.dirty = true;
		this.emit();
	}

	public setBpm(bpm: number, coalesce = true): void {
		const next = Math.max(GROOVEBOX_V2_MIN_BPM, Math.min(GROOVEBOX_V2_MAX_BPM, Math.round(bpm)));
		if (next === this.project.bpm) return;
		this.pushUndo(coalesce ? 'bpm' : undefined);
		this.project = { ...this.project, bpm: next, updatedAt: this.now() };
		this.dirty = true;
		this.emit('knob');
	}

	public setKit(kit: GrooveboxKitId): void {
		this.pushUndo();
		this.project = { ...this.project, kit, updatedAt: this.now() };
		this.dirty = true;
		this.emit('instant');
	}

	public setScale(scaleId: GrooveboxScaleId): void {
		this.pushUndo();
		this.project = { ...this.project, scaleId, updatedAt: this.now() };
		this.dirty = true;
		this.emit('instant');
	}

	public setKnob<K extends keyof GlobalKnobsV2>(key: K, val: number): void {
		const clamped = Math.max(0, Math.min(100, Math.round(val)));
		if (this.project.knobs[key] === clamped) return;
		this.pushUndo(`knob_${key}`);
		this.project = {
			...this.project,
			knobs: { ...this.project.knobs, [key]: clamped },
			updatedAt: this.now()
		};
		this.dirty = true;
		this.emit('knob');
	}

	public setTrackMix<K extends keyof TrackMixV2>(tr: GrooveboxV2TrackId, key: K, val: TrackMixV2[K]): void {
		if (this.project.mix[tr][key] === val) return;
		this.pushUndo(`mix_${tr}_${String(key)}`);
		this.project = {
			...this.project,
			mix: {
				...this.project.mix,
				[tr]: { ...this.project.mix[tr], [key]: val }
			},
			updatedAt: this.now()
		};
		this.dirty = true;
		this.emit(key === 'mute' || key === 'solo' ? 'instant' : 'knob');
	}

	public setGhostKick(enabled: boolean): void {
		this.pushUndo();
		this.project = { ...this.project, ghostKick: enabled, updatedAt: this.now() };
		this.dirty = true;
		this.emit('instant');
	}

	// --- Pattern Bank Management (A–H) ---

	public selectEditPattern(idx: number): void {
		if (idx < 0 || idx >= this.project.patterns.length) return;
		this.project = { ...this.project, activeEditIdx: idx };
		this.emit();
	}

	public setPlayingPattern(idx: number, _quantize?: BankQuantizeMode): void {
		if (idx < 0 || idx >= this.project.patterns.length) return;
		this.playingPatternIdx = idx;
		this.emit('instant');
	}

	public addPattern(): number {
		if (this.project.patterns.length >= GROOVEBOX_V2_MAX_PATTERNS) return this.project.activeEditIdx;
		this.pushUndo();
		const idx = this.project.patterns.length;
		const pat = createEmptyPatternV2(GROOVEBOX_PATTERN_LABELS[idx] ?? `P${idx + 1}`, `p_${this.now().toString(36)}_${idx}`);
		this.project = {
			...this.project,
			patterns: [...this.project.patterns, pat],
			activeEditIdx: idx,
			updatedAt: this.now()
		};
		this.dirty = true;
		this.emit();
		return idx;
	}

	public duplicateActivePattern(): number {
		this.pushUndo();
		const { project, newIdx } = doubleToNextSlot(this.project, this.project.activeEditIdx);
		this.project = { ...project, activeEditIdx: newIdx };
		this.dirty = true;
		this.emit();
		return newIdx;
	}

	// --- Step Edits (Structural-Sharing Undo!) ---

	private mutateActivePattern(fn: (pat: PatternV2) => PatternV2, kind: 'step' | 'knob' | 'instant' = 'step', coalesceKey?: string): void {
		const idx = this.project.activeEditIdx;
		const cur = this.project.patterns[idx];
		if (!cur) return;
		this.pushUndo(coalesceKey);
		this.project = replacePatternInProject(this.project, idx, fn(cur));
		this.dirty = true;
		// Suppress outbound live broadcast when editing a non-playing bank (dual-row PLAY/EDIT)
		const ph = this.getPlayhead?.();
		const activePlayIdx = ph?.playing ? ph.patternIdx : this.playingPatternIdx;
		this.emit(idx === activePlayIdx ? kind : undefined);
	}

	public setDrumStep(tr: GrooveboxDrumTrackId, stepIdx: number, patch: Partial<DrumStepV2>, coalesceKey?: string): void {
		this.mutateActivePattern((pat) => {
			const next = clonePatternV2(pat);
			const cur = next.drums[tr][stepIdx];
			if (!cur) return pat;
			next.drums[tr][stepIdx] = { ...cur, ...patch };
			return next;
		}, 'step', coalesceKey);
	}

	public setMelodicStep(tr: GrooveboxV2MelodicTrackId, stepIdx: number, patch: Partial<MelodicStepV2>, coalesceKey?: string): void {
		this.mutateActivePattern((pat) => {
			const next = clonePatternV2(pat);
			const cur = next[tr][stepIdx];
			if (!cur) return pat;
			next[tr][stepIdx] = { ...cur, ...patch };
			return next;
		}, 'step', coalesceKey);
	}

	public setPatternOctave(oct: -1 | 0 | 1): void {
		this.mutateActivePattern((pat) => ({ ...clonePatternV2(pat), octaveOffset: oct }), 'instant');
	}

	// --- Tools ---

	public applyEuclidean(tr: GrooveboxV2TrackId, pulses: number, rotation = 0): void {
		this.mutateActivePattern((p) => generateEuclidean(p, tr, pulses, rotation), 'instant');
	}

	public applyFillEveryN(tr: GrooveboxV2TrackId, n: number): void {
		this.mutateActivePattern((p) => fillEveryN(p, tr, n), 'instant');
	}

	public applyShift(tr: GrooveboxV2TrackId, delta: number): void {
		this.mutateActivePattern((p) => shiftSteps(p, tr, delta), 'instant');
	}

	public applyRotateBank(delta: number): void {
		this.mutateActivePattern((p) => rotateBank(p, delta), 'instant');
	}

	public applyReverse(tr?: GrooveboxV2TrackId): void {
		this.mutateActivePattern((p) => reverseBank(p, tr), 'instant');
	}

	public applyHumanize(amount = 16): void {
		this.mutateActivePattern((p) => humanizeVelocities(p, amount, this.project.seed + Math.floor(this.now() % 997)), 'instant');
	}

	public applyTranspose(tr: GrooveboxV2MelodicTrackId, delta: number): void {
		this.mutateActivePattern((p) => transposeMelodic(p, tr, delta), 'instant');
	}

	public applyClearPattern(): void {
		this.mutateActivePattern((p) => clearPattern(p), 'instant');
	}

	public copyActivePattern(): void {
		const cur = this.project.patterns[this.project.activeEditIdx];
		if (cur) this.patternClipboard = clonePatternV2(cur);
		this.emit();
	}

	public pasteToActivePattern(): boolean {
		if (!this.patternClipboard) return false;
		const src = this.patternClipboard;
		this.mutateActivePattern((p) => pastePattern(p, src), 'instant');
		return true;
	}

	public copyActiveTrack(tr: GrooveboxV2TrackId): void {
		const cur = this.project.patterns[this.project.activeEditIdx];
		if (!cur) return;
		this.trackClipboard = (tr === 'bass' || tr === 'lead' || tr === 'chord')
			? { kind: 'melodic', steps: cur[tr].map((s) => ({ ...s })) }
			: { kind: 'drum', steps: cur.drums[tr].map((s) => ({ ...s })) };
		this.emit();
	}

	public pasteToActiveTrack(tr: GrooveboxV2TrackId): boolean {
		if (!this.trackClipboard) return false;
		const data = this.trackClipboard;
		this.mutateActivePattern((p) => pasteTrack(p, tr, data), 'instant');
		return true;
	}

	// --- Song Arrangement Chain ---

	public addArrangementEntry(patternIdx: number, repeats: SongRepeatCount = 1): void {
		if (this.project.arrangement.length >= GROOVEBOX_V2_MAX_ARRANGEMENT) return;
		this.pushUndo();
		this.project = {
			...this.project,
			arrangement: [...this.project.arrangement, { patternIdx, repeats }],
			updatedAt: this.now()
		};
		this.dirty = true;
		this.emit();
	}

	public cycleArrangementRepeat(entryIdx: number): void {
		const entry = this.project.arrangement[entryIdx];
		if (!entry) return;
		this.pushUndo();
		const nextRep: SongRepeatCount = entry.repeats === 1 ? 2 : entry.repeats === 2 ? 4 : 1;
		const arr = this.project.arrangement.slice();
		arr[entryIdx] = { ...entry, repeats: nextRep };
		this.project = { ...this.project, arrangement: arr, updatedAt: this.now() };
		this.dirty = true;
		this.emit();
	}

	public removeArrangementEntry(entryIdx: number): void {
		if (this.project.arrangement.length <= 1) return;
		this.pushUndo();
		this.project = {
			...this.project,
			arrangement: this.project.arrangement.filter((_, i) => i !== entryIdx),
			updatedAt: this.now()
		};
		this.dirty = true;
		this.emit();
	}

	// --- Library Persistence ---

	public saveCurrent(saveAsCopy = false): LibraryTrackMeta {
		const target = saveAsCopy
			? {
					...this.project,
					id: `trk_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
					rev: 1
				}
			: this.project;
		const meta = this.library.saveTrack(target, saveAsCopy ? undefined : this.project.rev);
		this.project = { ...target, rev: meta.rev, updatedAt: meta.updatedAt };
		this.dirty = false;
		this.refreshLibraryCache();
		this.emit();
		return meta;
	}

	public loadProject(proj: GrooveboxProjectV2, markDirty = false): void {
		this.pushUndo();
		this.project = proj;
		this.playingPatternIdx = 0;
		this.dirty = markDirty;
		this.emit('instant');
	}

	public loadTrackById(id: string): boolean {
		const loaded = this.library.loadTrack(id);
		if (!loaded) return false;
		this.refreshLibraryCache();
		this.loadProject(loaded, false);
		return true;
	}

	public renameTrackById(id: string, newTitle: string): LibraryTrackMeta | null {
		const renamed = this.library.renameTrack(id, newTitle);
		if (renamed) {
			if (this.project.id === id) {
				this.project = { ...this.project, title: sanitizeTitle(newTitle, this.project.title, 40) };
			}
			this.refreshLibraryCache();
			this.emit();
		}
		return renamed;
	}

	public deleteTrackById(id: string): boolean {
		const ok = this.library.deleteTrack(id);
		if (ok) {
			this.refreshLibraryCache();
			this.emit();
		}
		return ok;
	}

	public duplicateTrackById(id: string): GrooveboxProjectV2 | null {
		const copy = this.library.duplicateTrack(id);
		if (copy) {
			this.refreshLibraryCache();
			this.emit();
		}
		return copy;
	}

	public loadFactoryPreset(presetId: string): void {
		this.loadProject(defaultFactoryProjectV2(presetId), false);
	}
}
