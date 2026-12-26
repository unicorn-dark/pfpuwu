// src/lib/game/audio/lazyPocketGroovebox.ts
/**
 * S7: Lightweight lazy proxy for `pocketGroovebox.ts` + `grooveboxSynth.ts` (~52 KB src / ~18 KB gz).
 * Keeps Casino entry fast when Club Neon is in default Deck mode or idle, and seamlessly
 * loads & replays state on first PO-98 Dock/Studio open, pad preview, or incoming live `gb_snap`/`gb_snap2`.
 */

import type {
    GrooveboxPattern,
    GrooveboxPunchFxId,
    GrooveboxTrackId
} from '$lib/game/activities/grooveboxModel';
import type {
    GrooveboxProjectV2,
    GrooveboxV2TrackId
} from '$lib/game/activities/grooveboxProjectV2';
import type { BankQuantizeMode, IGrooveboxAudio } from './clubMusicController';
import type { PlayheadState, PocketGrooveboxEngine } from './pocketGroovebox';

const IDLE_PLAYHEAD: PlayheadState = {
    step: 0,
    bank: 0,
    patternIdx: 0,
    queuedIdx: null,
    songEntryIdx: 0,
    playing: false
};

export class LazyPocketGrooveboxProxy implements IGrooveboxAudio {
    private real: PocketGrooveboxEngine | null = null;
    private loading: Promise<PocketGrooveboxEngine> | null = null;

    private pendingV1Pattern: GrooveboxPattern | null = null;
    private pendingV2Project: GrooveboxProjectV2 | null = null;
    private pendingPunchFx: GrooveboxPunchFxId | null = null;
    private pendingStart:
        | { kind: 'v1'; pat?: GrooveboxPattern }
        | { kind: 'v2'; proj: GrooveboxProjectV2; idx: number; songMode: boolean }
        | null = null;
    private pendingSync:
        | { kind: 'v1'; beatPos: number }
        | { kind: 'v2'; patternIdx: number; stepFrac: number; force: boolean }
        | null = null;
    private pendingPreview: { trackId: GrooveboxTrackId | GrooveboxV2TrackId; degree?: number } | null = null;
    private pendingExtNodeBudget = 0;

    public preload(): Promise<PocketGrooveboxEngine | null> {
        if (this.real) return Promise.resolve(this.real);
        if (!this.loading) {
            this.loading = import('./pocketGroovebox')
                .then((mod) => {
                    const engine = mod.pocketGroovebox;
                    this.real = engine;
                    engine.setExternalNodeBudget(this.pendingExtNodeBudget);
                    if (this.pendingPunchFx !== null) {
                        engine.setPunchFx(this.pendingPunchFx);
                    }
                    if (this.pendingStart) {
                        const s = this.pendingStart;
                        this.pendingStart = null;
                        if (s.kind === 'v2') {
                            engine.startV2(s.proj, s.idx, s.songMode);
                        } else {
                            engine.start(s.pat ?? this.pendingV1Pattern ?? undefined);
                        }
                        if (this.pendingSync) {
                            const sy = this.pendingSync;
                            this.pendingSync = null;
                            if (sy.kind === 'v2') {
                                engine.syncPatternPhase(sy.patternIdx, sy.stepFrac, sy.force);
                            } else {
                                engine.syncPhase(sy.beatPos);
                            }
                        }
                    } else {
                        if (this.pendingV2Project) engine.setV2Project(this.pendingV2Project);
                        else if (this.pendingV1Pattern) engine.setPattern(this.pendingV1Pattern);
                    }
                    if (this.pendingPreview) {
                        const pr = this.pendingPreview;
                        this.pendingPreview = null;
                        engine.previewTrack(pr.trackId, pr.degree);
                    }
                    return engine;
                })
                .catch((err) => {
                    this.loading = null;
                    throw err;
                });
        }
        return this.loading;
    }

    public start(pat?: GrooveboxPattern): void {
        if (this.real) {
            this.real.start(pat);
            return;
        }
        this.pendingStart = { kind: 'v1', pat };
        if (pat) this.pendingV1Pattern = pat;
        void this.preload();
    }

    public startV2(proj: GrooveboxProjectV2, startPatternIdx = 0, songMode = false): void {
        if (this.real) {
            this.real.startV2(proj, startPatternIdx, songMode);
            return;
        }
        this.pendingV2Project = proj;
        this.pendingStart = { kind: 'v2', proj, idx: startPatternIdx, songMode };
        void this.preload();
    }

    public stop(): void {
        this.pendingStart = null;
        this.pendingSync = null;
        this.pendingPreview = null;
        this.real?.stop();
    }

    public isPlaying(): boolean {
        return this.real ? this.real.isPlaying() : this.pendingStart !== null;
    }

    public setPattern(pat: GrooveboxPattern): void {
        if (this.real) {
            this.real.setPattern(pat);
            return;
        }
        this.pendingV1Pattern = pat;
    }

    public setV2Project(proj: GrooveboxProjectV2): void {
        if (this.real) {
            this.real.setV2Project(proj);
            return;
        }
        this.pendingV2Project = proj;
    }

    public setPunchFx(fx: GrooveboxPunchFxId | null): void {
        if (this.real) {
            this.real.setPunchFx(fx);
            return;
        }
        this.pendingPunchFx = fx;
    }

    public getBeatPosition(): number {
        return this.real ? this.real.getBeatPosition() : 0;
    }

    public syncPhase(beatPos: number): void {
        if (this.real) {
            this.real.syncPhase(beatPos);
            return;
        }
        this.pendingSync = { kind: 'v1', beatPos };
    }

    public syncPatternPhase(patternIdx: number, stepFrac: number, force = false): void {
        if (this.real) {
            this.real.syncPatternPhase(patternIdx, stepFrac, force);
            return;
        }
        this.pendingSync = { kind: 'v2', patternIdx, stepFrac, force };
    }

    public getPlayheadState(audioTime?: number): PlayheadState {
        return this.real ? this.real.getPlayheadState(audioTime) : IDLE_PLAYHEAD;
    }

    public requestBankJump(bankIdx: number, quantize: BankQuantizeMode): void {
        this.real?.requestBankJump(bankIdx, quantize);
    }

    public previewTrack(trackId: GrooveboxTrackId | GrooveboxV2TrackId, degree = 0): void {
        if (this.real) {
            this.real.previewTrack(trackId, degree);
            return;
        }
        this.pendingPreview = { trackId, degree };
        void this.preload();
    }

    public teardownIfIdle(delayMs = 150): void {
        this.real?.teardownIfIdle(delayMs);
    }

    public setExternalNodeBudget(nodes: number): void {
        const clamped = Math.max(0, Math.round(Number.isFinite(nodes) ? nodes : 0));
        this.pendingExtNodeBudget = clamped;
        this.real?.setExternalNodeBudget(clamped);
    }

    public dispose(): void {
        this.pendingStart = null;
        this.pendingSync = null;
        this.pendingPreview = null;
        this.real?.dispose();
    }
}

export const lazyPocketGroovebox = new LazyPocketGrooveboxProxy();
