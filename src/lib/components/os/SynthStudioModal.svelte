<!-- src/lib/components/os/SynthStudioModal.svelte -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		GROOVEBOX_DRUM_TRACKS,
		GROOVEBOX_KITS,
		GROOVEBOX_PRESETS,
		GROOVEBOX_SCALES,
		scaleDegreeToNoteName,
		type GrooveboxDrumTrackId,
		type GrooveboxKitId,
		type GrooveboxScaleId
	} from '$lib/game/activities/grooveboxModel';
	import {
		GROOVEBOX_PATTERN_LABELS,
		GROOVEBOX_V2_MAX_PATTERNS,
		GROOVEBOX_V2_STEPS,
		GROOVEBOX_V2_TRACKS,
		getDiatonicChordRoman,
		type GlobalKnobsV2,
		type GrooveboxProjectV2,
		type GrooveboxV2MelodicTrackId,
		type GrooveboxV2TrackId,
		type RatchetCount,
		type TrackMixV2
	} from '$lib/game/activities/grooveboxProjectV2';
	import {
		decodeAnyShareCode,
		exportProjectJson,
		importProjectJson,
		triggerBinaryDownload
	} from '$lib/game/activities/grooveboxShareV2';
	import { exportProjectToMidi } from '$lib/game/activities/grooveboxMidi';
	import { grooveboxLibrary, LibraryConflictError, LibraryQuotaError } from '$lib/game/activities/grooveboxLibrary';
	import { estimateWavExport, renderProjectToWav, type WavExportMode } from '$lib/game/audio/grooveboxWavExport';
	import type { SynthStudioController, StudioControllerView } from '$lib/game/audio/synthStudioController';
	import type { PlayheadState } from '$lib/game/audio/pocketGroovebox';
	import type { BankQuantizeMode } from '$lib/game/audio/clubMusicController';
	import { wheelStep } from '$lib/utils/wheelStep';

	interface Props {
		studio: SynthStudioController;
		isPlaying: boolean;
		cueMode: 'local' | 'live';
		isGuest?: boolean;
		canGoLive?: boolean;
		bankQuantize?: BankQuantizeMode;
		getPlayheadState: () => PlayheadState;
		onTogglePlay: (songMode: boolean) => void;
		onPlayPattern: (patternIdx: number, quantize: BankQuantizeMode) => void;
		onQuantizeChange: (q: BankQuantizeMode) => void;
		onPreviewTrack: (trackId: GrooveboxV2TrackId, degree?: number) => void;
		onGoLive: () => void;
		onStopLive: () => void;
		onDock: () => void;
		onClose: () => void;
	}

	let {
		studio,
		isPlaying,
		cueMode,
		isGuest = false,
		canGoLive = false,
		bankQuantize = 'bar',
		getPlayheadState,
		onTogglePlay,
		onPlayPattern,
		onQuantizeChange,
		onPreviewTrack,
		onGoLive,
		onStopLive,
		onDock,
		onClose
	}: Props = $props();

	const TRACK_META: Record<GrooveboxV2TrackId, { label: string; color: string; isMelodic: boolean }> = {
		bd: { label: 'BD', color: '#f43f5e', isMelodic: false },
		sd: { label: 'SD', color: '#fb923c', isMelodic: false },
		hh: { label: 'HH', color: '#facc15', isMelodic: false },
		cp: { label: 'CP', color: '#a3e635', isMelodic: false },
		bass: { label: '303', color: '#00e5ff', isMelodic: true },
		lead: { label: 'FM', color: '#e879f9', isMelodic: true },
		chord: { label: 'CHD', color: '#60a5fa', isMelodic: true }
	};

	const GLOBAL_KNOB_META: readonly { key: keyof GlobalKnobsV2; label: string; color: string }[] = [
		{ key: 'cutoff', label: 'CUTOFF', color: '#00e5ff' },
		{ key: 'reso', label: 'RESO', color: '#a3e635' },
		{ key: 'decay', label: 'DECAY', color: '#fbbf24' },
		{ key: 'swing', label: 'SWING', color: '#e879f9' },
		{ key: 'sidechain', label: 'SIDECH', color: '#f43f5e' },
		{ key: 'drive', label: 'DRIVE', color: '#fb923c' },
		{ key: 'tilt', label: 'TILT', color: '#38bdf8' },
		{ key: 'revDecay', label: 'REVERB', color: '#c084fc' }
	];

	let view = $state<StudioControllerView>(studio.getView());
	let activeTab = $state<'beats' | 'melodic' | 'mix'>('beats');
	let selectedTrack = $state<GrooveboxV2TrackId>('bd');
	let selectedStep = $state(0);
	let melodicTrack = $state<GrooveboxV2MelodicTrackId>('bass');
	let songMode = $state(false);
	let showLibrary = $state(false);
	let statusMsg = $state('Ready — click or scroll any parameter');
	let statusTone = $state<'info' | 'ok' | 'err'>('info');
	let statusTimer: ReturnType<typeof setTimeout> | null = null;

	// Euclidean controls
	let eucPulses = $state(5);
	let eucRot = $state(0);

	// Share / Export / Import UI state
	let shareCodeText = $state('');
	let pendingImport = $state<GrooveboxProjectV2 | null>(null);
	let wavMode = $state<WavExportMode>('loop');
	let wavLoopBars = $state(2);
	let isExportingWav = $state(false);
	let renamingId = $state<string | null>(null);
	let renameText = $state('');

	// Drag-paint state on step matrix
	let paintActive = $state(false);
	let paintValue = $state(true);

	// Direct DOM rAF playhead LED refs (zero 60Hz Svelte churn!)
	const stepColRefs = new Map<string, HTMLElement>();
	const playRowRefs = new Map<number, HTMLElement>();
	let lastCol = -1;
	let lastPlaySlot = -1;
	let lastQueueSlot = -1;
	let playheadRaf: number | null = null;

	const currentScale = $derived(GROOVEBOX_SCALES[view.project.scaleId] ?? GROOVEBOX_SCALES[0]);
	const isMelodicSelected = $derived(
		selectedTrack === 'bass' || selectedTrack === 'lead' || selectedTrack === 'chord'
	);
	const wavEstimate = $derived(estimateWavExport(view.project, wavMode, wavLoopBars));
	const safeProjFileSlug = $derived(
		(view.project.title || 'po98-beat').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 32) || 'po98-beat'
	);

	function flashStatus(msg: string, tone: 'info' | 'ok' | 'err' = 'info', ms = 3600) {
		statusMsg = msg;
		statusTone = tone;
		if (statusTimer) clearTimeout(statusTimer);
		statusTimer = setTimeout(() => {
			statusMsg = `${view.project.title} • ${view.project.bpm} BPM • ${currentScale.name}`;
			statusTone = 'info';
		}, ms);
	}

	function registerStepNode(node: HTMLElement, key: string) {
		stepColRefs.set(key, node);
		return {
			destroy() {
				if (stepColRefs.get(key) === node) stepColRefs.delete(key);
			}
		};
	}

	function registerPlayBtn(node: HTMLElement, idx: number) {
		playRowRefs.set(idx, node);
		return {
			destroy() {
				if (playRowRefs.get(idx) === node) playRowRefs.delete(idx);
			}
		};
	}

	function clearPlayheadDom() {
		if (lastCol >= 0) {
			for (const tr of GROOVEBOX_V2_TRACKS) {
				stepColRefs.get(`${tr}_${lastCol}`)?.classList.remove('is-playhead');
			}
			stepColRefs.get(`mel_${lastCol}`)?.classList.remove('is-playhead');
			lastCol = -1;
		}
		if (lastPlaySlot >= 0) {
			playRowRefs.get(lastPlaySlot)?.classList.remove('is-live-play');
			lastPlaySlot = -1;
		}
		if (lastQueueSlot >= 0) {
			playRowRefs.get(lastQueueSlot)?.classList.remove('is-live-queued');
			lastQueueSlot = -1;
		}
	}

	function startPlayheadLoop() {
		if (playheadRaf !== null) return;
		const tick = () => {
			if (!isPlaying) {
				clearPlayheadDom();
				playheadRaf = null;
				return;
			}
			const ph = getPlayheadState();
			const onEditPat = ph.patternIdx === view.activeEditIdx;
			const col = ph.playing && onEditPat ? ph.step : -1;
			if (col !== lastCol) {
				if (lastCol >= 0) {
					for (const tr of GROOVEBOX_V2_TRACKS) {
						stepColRefs.get(`${tr}_${lastCol}`)?.classList.remove('is-playhead');
					}
					stepColRefs.get(`mel_${lastCol}`)?.classList.remove('is-playhead');
				}
				if (col >= 0) {
					for (const tr of GROOVEBOX_V2_TRACKS) {
						stepColRefs.get(`${tr}_${col}`)?.classList.add('is-playhead');
					}
					stepColRefs.get(`mel_${col}`)?.classList.add('is-playhead');
				}
				lastCol = col;
			}
			if (ph.patternIdx !== lastPlaySlot) {
				if (lastPlaySlot >= 0) playRowRefs.get(lastPlaySlot)?.classList.remove('is-live-play');
				playRowRefs.get(ph.patternIdx)?.classList.add('is-live-play');
				lastPlaySlot = ph.patternIdx;
			}
			const q = ph.queuedIdx ?? -1;
			if (q !== lastQueueSlot) {
				if (lastQueueSlot >= 0) playRowRefs.get(lastQueueSlot)?.classList.remove('is-live-queued');
				if (q >= 0) playRowRefs.get(q)?.classList.add('is-live-queued');
				lastQueueSlot = q;
			}
			playheadRaf = requestAnimationFrame(tick);
		};
		playheadRaf = requestAnimationFrame(tick);
	}

	$effect(() => {
		if (isPlaying) startPlayheadLoop();
		else {
			if (playheadRaf !== null) {
				cancelAnimationFrame(playheadRaf);
				playheadRaf = null;
			}
			clearPlayheadDom();
		}
	});

	// --- Step Painting ---
	function applyBeatStep(tr: GrooveboxV2TrackId, col: number, forceVal?: boolean) {
		selectedTrack = tr;
		selectedStep = col;
		const pat = view.activePattern;
		if (GROOVEBOX_DRUM_TRACKS.includes(tr as GrooveboxDrumTrackId)) {
			const dtr = tr as GrooveboxDrumTrackId;
			const cur = pat.drums[dtr][col];
			const nextV = forceVal === undefined ? (((cur.v + 1) % 3) as 0 | 1 | 2) : forceVal ? (cur.v === 0 ? 1 : cur.v) : 0;
			studio.setDrumStep(dtr, col, { v: nextV, vel: nextV === 2 ? 124 : nextV === 1 ? 98 : cur.vel }, `paint_${dtr}`);
			if (nextV > 0 && !isPlaying) onPreviewTrack(tr);
		} else {
			const mtr = tr as GrooveboxV2MelodicTrackId;
			const cur = pat[mtr][col];
			const nextOn = forceVal === undefined ? !cur.on : forceVal;
			studio.setMelodicStep(mtr, col, { on: nextOn, degree: cur.on ? cur.degree : mtr === 'lead' ? 7 : 0 }, `paint_${mtr}`);
			if (nextOn && !isPlaying) onPreviewTrack(tr, cur.degree);
		}
	}

	function handleMatrixPointerDown(e: PointerEvent, tr: GrooveboxV2TrackId, col: number) {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		e.preventDefault();
		const pat = view.activePattern;
		const isDrum = GROOVEBOX_DRUM_TRACKS.includes(tr as GrooveboxDrumTrackId);
		const currentlyOn = isDrum
			? pat.drums[tr as GrooveboxDrumTrackId][col].v > 0
			: pat[tr as GrooveboxV2MelodicTrackId][col].on;
		if (isDrum) {
			applyBeatStep(tr, col);
			paintValue = !currentlyOn;
		} else {
			applyBeatStep(tr, col, !currentlyOn);
			paintValue = !currentlyOn;
		}
		paintActive = true;
	}

	function handleMatrixPointerEnter(tr: GrooveboxV2TrackId, col: number) {
		if (!paintActive) return;
		applyBeatStep(tr, col, paintValue);
	}

	function stopPaint() {
		paintActive = false;
	}

	function handleMelodicWheel(tr: GrooveboxV2MelodicTrackId, col: number, delta: number) {
		selectedTrack = tr;
		selectedStep = col;
		const cur = view.activePattern[tr][col];
		const base = cur.on ? cur.degree : tr === 'lead' ? 7 : 0;
		const maxDeg = tr === 'chord' ? 7 : 14;
		const nextDeg = Math.max(0, Math.min(maxDeg, base + delta));
		studio.setMelodicStep(tr, col, { on: true, degree: nextDeg }, `pitch_${tr}_${col}`);
		if (!isPlaying) onPreviewTrack(tr, nextDeg);
	}

	function handleMelodicGridCell(col: number, deg: number) {
		selectedTrack = melodicTrack;
		selectedStep = col;
		const cur = view.activePattern[melodicTrack][col];
		const nextOn = !(cur.on && cur.degree === deg);
		studio.setMelodicStep(melodicTrack, col, { on: nextOn, degree: deg }, `mel_${melodicTrack}`);
		if (nextOn && !isPlaying) onPreviewTrack(melodicTrack, deg);
	}

	function handleSave(saveAsCopy = false) {
		try {
			const meta = studio.saveCurrent(saveAsCopy);
			flashStatus(`Saved "${meta.title}" (${(meta.utf16Bytes / 1024).toFixed(1)} KB)`, 'ok');
		} catch (err) {
			if (err instanceof LibraryQuotaError || err instanceof LibraryConflictError) {
				flashStatus(err.message, 'err', 6000);
			} else {
				flashStatus('Save failed — export JSON backup to keep your track.', 'err', 6000);
			}
		}
	}

	function handleBackupAllJson() {
		const json = exportProjectJson(view.project);
		triggerBinaryDownload(new TextEncoder().encode(json), `${safeProjFileSlug}.po98.json`, 'application/json');
		flashStatus('Exported .po98.json backup', 'ok');
	}

	function handleImportJsonFile(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		if (file.size > 256 * 1024) {
			flashStatus('File exceeds 256 KB .po98.json safety limit', 'err');
			return;
		}
		file.text().then((txt) => {
			const proj = importProjectJson(txt);
			if (!proj) {
				flashStatus('Invalid .po98.json file', 'err');
				return;
			}
			pendingImport = proj;
		});
	}

	async function handleCopyShareV2() {
		const { encodeShareCodeV2 } = await import('$lib/game/activities/grooveboxShareV2');
		const code = encodeShareCodeV2(view.project);
		shareCodeText = code;
		try {
			await navigator.clipboard?.writeText(code);
			flashStatus(`Copied Paste / Discord Code (${code.length} chars)`, 'ok');
		} catch {
			flashStatus(`Generated Paste / Discord Code (${code.length} chars) — copy below`, 'info');
		}
	}

	function handleParseShareCode() {
		const proj = decodeAnyShareCode(shareCodeText);
		if (!proj) {
			flashStatus('Invalid PO98V2: / PO98: share code', 'err');
			return;
		}
		pendingImport = proj;
	}

	function applyPendingImport(asCopy: boolean) {
		if (!pendingImport) return;
		const next: GrooveboxProjectV2 = asCopy
			? { ...pendingImport, id: `trk_${Date.now().toString(36)}`, rev: 1 }
			: pendingImport;
		studio.loadProject(next, true);
		pendingImport = null;
		flashStatus(`Loaded "${next.title}" (${next.patterns.length} patterns)`, 'ok');
	}

	async function handleExportWav() {
		if (isExportingWav) return;
		isExportingWav = true;
		flashStatus(`Rendering ${wavMode.toUpperCase()} WAV (${wavEstimate.durationSec.toFixed(1)}s)...`, 'info', 8000);
		try {
			const { bytes, estimate } = await renderProjectToWav(view.project, wavMode, wavLoopBars);
			triggerBinaryDownload(bytes, `${safeProjFileSlug}-${wavMode}.wav`, 'audio/wav');
			flashStatus(`Exported ${estimate.mb} MB WAV (-1.0 dBTP, TPDF 16-bit)`, 'ok', 5000);
		} catch (err) {
			flashStatus(err instanceof Error ? err.message : 'WAV export failed', 'err', 5000);
		} finally {
			isExportingWav = false;
		}
	}

	function handleExportMidi(mode: 'pattern' | 'song') {
		const bytes = exportProjectToMidi(view.project, mode);
		triggerBinaryDownload(bytes, `${safeProjFileSlug}-${mode}.mid`, 'audio/midi');
		flashStatus(`Exported ${mode} MIDI (SMF Type 1, PPQ 480)`, 'ok');
	}

	function handleWindowKeyDown(e: KeyboardEvent) {
		const target = e.target as HTMLElement | null;
		const tag = target?.tagName;
		const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
		if (typing) return;

		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
			e.preventDefault();
			const ok = e.shiftKey ? studio.redo() : studio.undo();
			if (ok) flashStatus(e.shiftKey ? 'Redid last change' : 'Undid last change', 'info', 1400);
			return;
		}
		if (e.code === 'Escape') {
			e.preventDefault();
			if (pendingImport) pendingImport = null;
			else if (showLibrary) showLibrary = false;
			else onDock();
			return;
		}
		if (e.code === 'Space' && !e.repeat) {
			e.preventDefault();
			onTogglePlay(songMode);
		}
	}

	onMount(() => {
		const mig = grooveboxLibrary.migrateLegacyV1Slots();
		if (mig.migrated > 0) {
			flashStatus(`Migrated ${mig.migrated} legacy v1 slot(s) into Library`, 'ok');
		}
		const unsub = studio.subscribe((v) => {
			view = v;
		});
		const unsubExt = grooveboxLibrary.onExternalChange(() => {
			view = studio.getView();
		});
		window.addEventListener('pointerup', stopPaint);
		window.addEventListener('keydown', handleWindowKeyDown);
		return () => {
			unsub();
			unsubExt();
			window.removeEventListener('pointerup', stopPaint);
			window.removeEventListener('keydown', handleWindowKeyDown);
		};
	});

	onDestroy(() => {
		if (playheadRaf !== null) cancelAnimationFrame(playheadRaf);
		if (statusTimer) clearTimeout(statusTimer);
	});

	const selectedDrumObj = $derived(
		GROOVEBOX_DRUM_TRACKS.includes(selectedTrack as GrooveboxDrumTrackId)
			? view.activePattern.drums[selectedTrack as GrooveboxDrumTrackId][selectedStep]
			: null
	);
	const selectedMelObj = $derived(
		isMelodicSelected ? view.activePattern[selectedTrack as GrooveboxV2MelodicTrackId][selectedStep] : null
	);
	const melodicRows = $derived(
		melodicTrack === 'chord'
			? [7, 6, 5, 4, 3, 2, 1, 0]
			: [14, 12, 10, 8, 7, 5, 3, 0]
	);

	function knobAngle(val: number): number {
		return -135 + (Math.max(0, Math.min(100, val)) / 100) * 270;
	}

	function handleGlobalKnobKey(e: KeyboardEvent, key: keyof GlobalKnobsV2) {
		let d = 0;
		if (e.key === 'ArrowUp' || e.key === 'ArrowRight') d = e.shiftKey ? 10 : 2;
		else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') d = e.shiftKey ? -10 : -2;
		if (!d) return;
		e.preventDefault();
		studio.setKnob(key, view.project.knobs[key] + d);
	}

	function handleMixKnobKey(e: KeyboardEvent, tr: GrooveboxV2TrackId, key: 'vol' | 'pan' | 'dubSend' | 'revSend' | 'tune' | 'decay', min: number, max: number) {
		let d = 0;
		if (e.key === 'ArrowUp' || e.key === 'ArrowRight') d = e.shiftKey ? 10 : 2;
		else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') d = e.shiftKey ? -10 : -2;
		if (!d) return;
		e.preventDefault();
		const cur = view.project.mix[tr][key];
		studio.setTrackMix(tr, key, Math.max(min, Math.min(max, cur + d)) as TrackMixV2[typeof key]);
	}

	let knobDrag: {
		pointerId: number;
		startY: number;
		startVal: number;
		min: number;
		max: number;
		apply: (val: number) => void;
	} | null = null;

	function startKnobDrag(e: PointerEvent, startVal: number, min: number, max: number, apply: (v: number) => void) {
		e.stopPropagation();
		try {
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		} catch {}
		knobDrag = { pointerId: e.pointerId, startY: e.clientY, startVal, min, max, apply };
	}

	function moveKnobDrag(e: PointerEvent) {
		if (!knobDrag || e.pointerId !== knobDrag.pointerId) return;
		const dy = knobDrag.startY - e.clientY;
		const span = knobDrag.max - knobDrag.min;
		const val = Math.max(knobDrag.min, Math.min(knobDrag.max, Math.round(knobDrag.startVal + dy * (span / 140))));
		knobDrag.apply(val);
	}

	function endKnobDrag(e: PointerEvent) {
		if (knobDrag && e.pointerId === knobDrag.pointerId) knobDrag = null;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="studio-backdrop" data-sfx="none" onpointerdown={(e) => e.stopPropagation()} onclick={(e) => e.stopPropagation()}>
	<div class="studio-rack" role="dialog" aria-label="PO-98 Synth Studio">
		<!-- PERSISTENT HEADER (ALL 3 TABS) -->
		<header class="studio-header">
			<div class="hdr-left">
				<span class="brand-badge">PO-98 VOLCA RACK</span>
				<input
					type="text"
					class="title-input"
					value={view.project.title}
					maxlength="40"
					onchange={(e) => studio.setTitle((e.currentTarget as HTMLInputElement).value)}
					aria-label="Track title"
				/>
				{#if view.dirty}
					<span class="dirty-dot" title="Unsaved changes">●</span>
				{/if}
				<button type="button" class="rack-btn save-btn" onclick={() => handleSave(false)}>💾 Save</button>
				<button type="button" class="rack-btn {showLibrary ? 'on' : ''}" onclick={() => (showLibrary = !showLibrary)}>
					📂 Lib ({view.tracks.length})
				</button>
			</div>

			<div class="hdr-right">
				<button
					type="button"
					class="rack-btn play-btn {isPlaying ? 'playing' : ''}"
					onclick={() => onTogglePlay(songMode)}
					title="Play / Stop (Space)"
				>
					{isPlaying ? '■ STOP' : '▶ PLAY'}
				</button>
				<button
					type="button"
					class="rack-btn {songMode ? 'song-on' : ''}"
					onclick={() => (songMode = !songMode)}
					title="Toggle Pattern Loop vs Song Chain"
				>
					{songMode ? 'SONG' : 'PAT'}
				</button>

				<div
					class="bpm-box"
					title="Scroll wheel: ±1 BPM (Shift ±5)"
					use:wheelStep={{ step: 1, shiftStep: 5, onStep: (d) => studio.setBpm(view.project.bpm + d) }}
				>
					<button type="button" class="tiny-btn" onclick={() => studio.setBpm(view.project.bpm - 1)}>−</button>
					<span class="bpm-num">{view.project.bpm}</span>
					<button type="button" class="tiny-btn" onclick={() => studio.setBpm(view.project.bpm + 1)}>+</button>
				</div>

				<select
					class="rack-select"
					value={view.project.kit}
					onchange={(e) => studio.setKit((e.currentTarget as HTMLSelectElement).value as GrooveboxKitId)}
					aria-label="Kit"
				>
					{#each GROOVEBOX_KITS as k (k.id)}
						<option value={k.id}>{k.label}</option>
					{/each}
				</select>
				<select
					class="rack-select"
					value={view.project.scaleId}
					onchange={(e) => studio.setScale(Number((e.currentTarget as HTMLSelectElement).value) as GrooveboxScaleId)}
					aria-label="Scale"
				>
					{#each GROOVEBOX_SCALES as sc (sc.id)}
						<option value={sc.id}>{sc.short}</option>
					{/each}
				</select>

				<button type="button" class="rack-btn" disabled={!view.canUndo} onclick={() => studio.undo()} title="Undo (Ctrl/Cmd+Z)">↶</button>
				<button type="button" class="rack-btn" disabled={!view.canRedo} onclick={() => studio.redo()} title="Redo (Ctrl/Cmd+Shift+Z)">↷</button>

				{#if cueMode === 'live'}
					<button type="button" class="rack-btn live-on" onclick={onStopLive}>🔴 LIVE</button>
				{:else}
					<button
						type="button"
						class="rack-btn"
						onclick={onGoLive}
						title={isGuest ? 'Sign in to broadcast live' : canGoLive ? 'Go Live at Club Neon' : 'Enter Casino/Club to broadcast'}
					>
						{isGuest ? '🎧 CUE' : '📡 LIVE'}
					</button>
				{/if}
				<button type="button" class="rack-btn" onclick={onDock} title="Minimize to Dock">▼</button>
				<button type="button" class="rack-btn close-btn" onclick={onClose} title="Close Studio">✕</button>
			</div>
		</header>

		<!-- INLINE STATUS BAR (NEVER OCCLUDED BY z-index:26!) -->
		<div class="status-bar tone-{statusTone}">
			<span>{statusMsg}</span>
			<span class="usage-pill">{view.usage.trackCount}/{view.usage.maxTracks} tracks • {(view.usage.utf16Bytes / 1024).toFixed(1)}/512 KB</span>
		</div>

		<!-- DUAL-ROW PLAY / EDIT MATRIX (A–H) + SONG CHAIN -->
		<section class="bank-section">
			<div class="bank-row">
				<span class="row-tag play-tag">PLAY</span>
				{#each view.project.patterns as pat, i (pat.id)}
					<button
						type="button"
						class="bank-btn {view.playingPatternIdx === i ? 'is-live-play' : ''}"
						use:registerPlayBtn={i}
						onclick={() => {
							studio.setPlayingPattern(i, bankQuantize);
							onPlayPattern(i, bankQuantize);
						}}
						title="Launch pattern {GROOVEBOX_PATTERN_LABELS[i] ?? i + 1}"
					>
						{GROOVEBOX_PATTERN_LABELS[i] ?? i + 1}
					</button>
				{/each}
				<button
					type="button"
					class="tiny-btn quant-btn"
					onclick={() => onQuantizeChange(bankQuantize === 'bar' ? 'step16' : 'bar')}
					title="Jump quantization"
				>
					{bankQuantize === 'bar' ? 'BAR' : '1/16'}
				</button>
			</div>
			<div class="bank-row">
				<span class="row-tag edit-tag">EDIT</span>
				{#each view.project.patterns as pat, i (pat.id)}
					<button
						type="button"
						class="bank-btn edit-btn {view.activeEditIdx === i ? 'is-edit' : ''}"
						onclick={() => studio.selectEditPattern(i)}
						title="Edit pattern {GROOVEBOX_PATTERN_LABELS[i] ?? i + 1} silently"
					>
						{GROOVEBOX_PATTERN_LABELS[i] ?? i + 1}
					</button>
				{/each}
				{#if view.project.patterns.length < GROOVEBOX_V2_MAX_PATTERNS}
					<button type="button" class="tiny-btn" onclick={() => studio.addPattern()} title="Add blank pattern">+</button>
					<button type="button" class="tiny-btn" onclick={() => studio.duplicateActivePattern()} title="Duplicate active pattern into next slot">⧉</button>
				{/if}

				<div class="chain-strip">
					<span class="chain-lbl">CHAIN:</span>
					{#each view.project.arrangement as entry, idx (idx)}
						<span class="chain-chip">
							<button type="button" class="chain-main" onclick={() => studio.cycleArrangementRepeat(idx)} title="Click to cycle ×1 / ×2 / ×4">
								{GROOVEBOX_PATTERN_LABELS[entry.patternIdx] ?? entry.patternIdx + 1}×{entry.repeats}
							</button>
							{#if view.project.arrangement.length > 1}
								<button type="button" class="chain-x" onclick={() => studio.removeArrangementEntry(idx)} aria-label="Remove chain entry">×</button>
							{/if}
						</span>
					{/each}
					<button type="button" class="tiny-btn" onclick={() => studio.addArrangementEntry(view.activeEditIdx, 1)} title="Append edited pattern to Song Chain">+Chain</button>
				</div>
			</div>
		</section>

		<!-- INLINE LIBRARY DRAWER -->
		{#if showLibrary}
			<section class="lib-drawer">
				<div class="lib-head">
					<strong>Track Library</strong>
					<div class="lib-bar-wrap">
						<div class="lib-bar-fill" style="width: {view.usage.pct}%;"></div>
					</div>
					<span class="lib-meta">{view.usage.pct}% of 512 KB cap</span>
					<select
						class="rack-select"
						value=""
						onchange={(e) => {
							const pid = (e.currentTarget as HTMLSelectElement).value;
							if (pid) {
								studio.loadFactoryPreset(pid);
								flashStatus(`Loaded preset ${pid}`, 'ok');
							}
						}}
					>
						<option value="">Load Factory Preset…</option>
						{#each GROOVEBOX_PRESETS as p (p.presetId)}
							<option value={p.presetId}>{p.name}</option>
						{/each}
					</select>
					<button type="button" class="tiny-btn" onclick={handleBackupAllJson}>Backup JSON</button>
					<button type="button" class="tiny-btn" onclick={() => handleSave(true)}>Save as Copy</button>
				</div>
				<div class="lib-list">
					{#if view.tracks.length === 0}
						<div class="lib-empty">No saved tracks yet — click <strong>💾 Save</strong> to store your first beat.</div>
					{:else}
						{#each view.tracks as t (t.id)}
							<div class="lib-item {t.id === view.project.id ? 'active' : ''}">
								{#if renamingId === t.id}
									<input
										type="text"
										class="rename-input"
										bind:value={renameText}
										onkeydown={(e) => {
											if (e.key === 'Enter') {
												grooveboxLibrary.renameTrack(t.id, renameText);
												renamingId = null;
												view = studio.getView();
											}
										}}
									/>
									<button
										type="button"
										class="tiny-btn"
										onclick={() => {
											grooveboxLibrary.renameTrack(t.id, renameText);
											renamingId = null;
											view = studio.getView();
										}}
									>OK</button>
								{:else}
									<span class="lib-title">{t.title}</span>
									<span class="lib-sub">{t.bpm} BPM • {t.patCount}p • {(t.utf16Bytes / 1024).toFixed(1)} KB</span>
								{/if}
								<button type="button" class="tiny-btn" onclick={() => { studio.loadTrackById(t.id); flashStatus(`Loaded "${t.title}"`, 'ok'); }}>Load</button>
								<button type="button" class="tiny-btn" onclick={() => { renamingId = t.id; renameText = t.title; }}>Ren</button>
								<button type="button" class="tiny-btn" onclick={() => { studio.duplicateTrackById(t.id); flashStatus(`Duplicated "${t.title}"`, 'ok'); }}>Dup</button>
								<button type="button" class="tiny-btn danger" onclick={() => { studio.deleteTrackById(t.id); flashStatus(`Deleted "${t.title}"`, 'info'); }}>Del</button>
							</div>
						{/each}
					{/if}
				</div>
			</section>
		{/if}

		<!-- IMPORT CONFIRMATION SUMMARY CARD -->
		{#if pendingImport}
			<section class="import-card">
				<div>
					<strong>Import Ready:</strong> "{pendingImport.title}" — {pendingImport.bpm} BPM • {pendingImport.kit} • {pendingImport.patterns.length} pattern(s) • {pendingImport.arrangement.length} chain step(s)
				</div>
				<div class="import-actions">
					<button type="button" class="rack-btn save-btn" onclick={() => applyPendingImport(false)}>Replace Current</button>
					<button type="button" class="rack-btn" onclick={() => applyPendingImport(true)}>Save as Copy</button>
					<button type="button" class="rack-btn" onclick={() => (pendingImport = null)}>Cancel</button>
				</div>
			</section>
		{/if}

		<!-- TAB BAR (TOP ON DESKTOP, BOTTOM ON MOBILE <= 640px) -->
		<nav class="studio-tabs" aria-label="Studio Sections">
			<button type="button" class="tab-btn {activeTab === 'beats' ? 'active' : ''}" onclick={() => (activeTab = 'beats')}>
				1. Patterns &amp; Beats
			</button>
			<button type="button" class="tab-btn {activeTab === 'melodic' ? 'active' : ''}" onclick={() => (activeTab = 'melodic')}>
				2. Melodic &amp; Chords
			</button>
			<button type="button" class="tab-btn {activeTab === 'mix' ? 'active' : ''}" onclick={() => (activeTab = 'mix')}>
				3. Mix &amp; Export
			</button>
		</nav>

		<!-- MAIN TAB BODY -->
		<main class="studio-body">
			{#if activeTab === 'beats'}
				<div class="beats-tab">
					<div class="tools-strip">
						<span class="tools-lbl">{TRACK_META[selectedTrack].label}:</span>
						<label class="euc-ctl">
							Euc
							<input type="number" min="0" max="16" bind:value={eucPulses} />
							R<input type="number" min="0" max="15" bind:value={eucRot} />
							<button type="button" class="tiny-btn" onclick={() => studio.applyEuclidean(selectedTrack, eucPulses, eucRot)}>Gen</button>
						</label>
						<button type="button" class="tiny-btn" onclick={() => studio.applyFillEveryN(selectedTrack, 4)}>/4</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyShift(selectedTrack, -1)}>←</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyShift(selectedTrack, 1)}>→</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyReverse(selectedTrack)}>Rev</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyHumanize(16)}>Humanize</button>
						<button type="button" class="tiny-btn" onclick={() => studio.copyActiveTrack(selectedTrack)}>CpTrk</button>
						<button type="button" class="tiny-btn" disabled={!view.hasTrackClipboard} onclick={() => studio.pasteToActiveTrack(selectedTrack)}>PsTrk</button>
						<button type="button" class="tiny-btn" onclick={() => studio.copyActivePattern()}>CpPat</button>
						<button type="button" class="tiny-btn" disabled={!view.hasPatternClipboard} onclick={() => studio.pasteToActivePattern()}>PsPat</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyRotateBank(1)}>Rot+1</button>
						<button type="button" class="tiny-btn danger" onclick={() => studio.applyClearPattern()}>Clear</button>
					</div>

					<div class="matrix-scroll">
						<div class="matrix-ruler">
							<span></span>
							{#each Array(GROOVEBOX_V2_STEPS) as _, col}
								<span class="r-num {col % 4 === 0 ? 'beat' : ''}">{col + 1}</span>
							{/each}
						</div>
						{#each GROOVEBOX_V2_TRACKS as tr (tr)}
							{@const meta = TRACK_META[tr]}
							{@const mix = view.project.mix[tr]}
							<div class="s-row {mix.mute ? 'muted' : ''}">
								<div class="s-head">
									<button
										type="button"
										class="s-tr-btn {selectedTrack === tr ? 'sel' : ''}"
										style="--tr-color: {meta.color};"
										onclick={() => {
											selectedTrack = tr;
											if (!isPlaying) onPreviewTrack(tr, tr === 'lead' ? 7 : 0);
										}}
									>{meta.label}</button>
									<button type="button" class="ms-btn {mix.mute ? 'm-on' : ''}" onclick={() => studio.setTrackMix(tr, 'mute', !mix.mute)}>M</button>
									<button type="button" class="ms-btn {mix.solo ? 's-on' : ''}" onclick={() => studio.setTrackMix(tr, 'solo', !mix.solo)}>S</button>
								</div>
								<div class="s-steps">
									{#each Array(GROOVEBOX_V2_STEPS) as _, col}
										{@const isDrum = !meta.isMelodic}
										{@const ds = isDrum ? view.activePattern.drums[tr as GrooveboxDrumTrackId][col] : null}
										{@const ms = meta.isMelodic ? view.activePattern[tr as GrooveboxV2MelodicTrackId][col] : null}
										{@const isOn = isDrum ? Boolean(ds && ds.v > 0) : Boolean(ms?.on)}
										{@const isAcc = isDrum ? ds?.v === 2 : Boolean(ms?.accent)}
										<button
											type="button"
											class="s-cell {col % 4 === 0 ? 'beat' : ''} {isOn ? 'on' : ''} {isAcc ? 'acc' : ''} {selectedTrack === tr && selectedStep === col ? 'sel' : ''}"
											style="--tr-color: {meta.color}; opacity: {isOn ? Math.max(0.42, (isDrum ? ds!.vel : ms!.vel) / 127) : 1};"
											use:registerStepNode={`${tr}_${col}`}
											use:wheelStep={{
												step: 1,
												shiftStep: tr === 'chord' ? 4 : currentScale.intervals.length,
												disabled: isDrum,
												onStep: (d) => {
													if (!isDrum) handleMelodicWheel(tr as GrooveboxV2MelodicTrackId, col, d);
												}
											}}
											onpointerdown={(e) => handleMatrixPointerDown(e, tr, col)}
											onpointerenter={() => handleMatrixPointerEnter(tr, col)}
											aria-label="{meta.label} step {col + 1}"
										>
											{#if isOn && !isDrum && ms}
												{tr === 'chord' ? getDiatonicChordRoman(ms.degree) : ms.degree}
											{:else if isOn && ds && ds.ratchet > 1}
												{ds.ratchet}x
											{/if}
										</button>
									{/each}
								</div>
							</div>
						{/each}
					</div>

					<!-- Selected-Step Velocity / Probability / Ratchet Inspector -->
					<div class="step-inspector">
						<strong style="color: {TRACK_META[selectedTrack].color};">
							{TRACK_META[selectedTrack].label} #{selectedStep + 1}
						</strong>
						{#if selectedDrumObj}
							<label use:wheelStep={{ step: 4, shiftStep: 16, onStep: (d) => studio.setDrumStep(selectedTrack as GrooveboxDrumTrackId, selectedStep, { vel: Math.max(1, Math.min(127, selectedDrumObj.vel + d)) }, 'vel') }}>
								Vel <input type="range" min="1" max="127" value={selectedDrumObj.vel} oninput={(e) => studio.setDrumStep(selectedTrack as GrooveboxDrumTrackId, selectedStep, { vel: Number((e.currentTarget as HTMLInputElement).value) }, 'vel')} /> {selectedDrumObj.vel}
							</label>
							<label use:wheelStep={{ step: 5, shiftStep: 20, onStep: (d) => studio.setDrumStep(selectedTrack as GrooveboxDrumTrackId, selectedStep, { prob: Math.max(0, Math.min(100, selectedDrumObj.prob + d)) }, 'prob') }}>
								Prob <input type="range" min="0" max="100" value={selectedDrumObj.prob} oninput={(e) => studio.setDrumStep(selectedTrack as GrooveboxDrumTrackId, selectedStep, { prob: Number((e.currentTarget as HTMLInputElement).value) }, 'prob')} /> {selectedDrumObj.prob}%
							</label>
							<span class="ratchet-group">
								Ratchet:
								{#each [1, 2, 3, 4] as r (r)}
									<button type="button" class="tiny-btn {selectedDrumObj.ratchet === r ? 'on' : ''}" onclick={() => studio.setDrumStep(selectedTrack as GrooveboxDrumTrackId, selectedStep, { ratchet: r as RatchetCount })}>{r}×</button>
								{/each}
							</span>
						{:else if selectedMelObj}
							<span
								class="pitch-pill"
								use:wheelStep={{ step: 1, shiftStep: currentScale.intervals.length, onStep: (d) => handleMelodicWheel(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, d) }}
								title="Scroll wheel: ±1 scale degree (Shift octave)"
							>
								{selectedTrack === 'chord'
									? getDiatonicChordRoman(selectedMelObj.degree)
									: scaleDegreeToNoteName(view.project.scaleId, selectedMelObj.degree, (selectedTrack === 'lead' ? 1 : 0) + view.activePattern.octaveOffset)}
							</span>
							<label use:wheelStep={{ step: 4, shiftStep: 16, onStep: (d) => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { vel: Math.max(1, Math.min(127, selectedMelObj.vel + d)) }, 'vel') }}>
								Vel <input type="range" min="1" max="127" value={selectedMelObj.vel} oninput={(e) => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { vel: Number((e.currentTarget as HTMLInputElement).value) }, 'vel')} /> {selectedMelObj.vel}
							</label>
							<label use:wheelStep={{ step: 5, shiftStep: 20, onStep: (d) => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { prob: Math.max(0, Math.min(100, selectedMelObj.prob + d)) }, 'prob') }}>
								Prob <input type="range" min="0" max="100" value={selectedMelObj.prob} oninput={(e) => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { prob: Number((e.currentTarget as HTMLInputElement).value) }, 'prob')} /> {selectedMelObj.prob}%
							</label>
							<button type="button" class="tiny-btn {selectedMelObj.accent ? 'on' : ''}" onclick={() => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { accent: !selectedMelObj.accent })}>ACC</button>
							<button type="button" class="tiny-btn {selectedMelObj.slide ? 'on' : ''}" onclick={() => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { slide: !selectedMelObj.slide })}>SLD</button>
							<span class="ratchet-group">
								Gate:
								{#each [1, 2, 3, 4] as gt (gt)}
									<button type="button" class="tiny-btn {selectedMelObj.gate === gt ? 'on' : ''}" onclick={() => studio.setMelodicStep(selectedTrack as GrooveboxV2MelodicTrackId, selectedStep, { gate: gt })}>{gt}</button>
								{/each}
							</span>
						{/if}
					</div>
				</div>
			{:else if activeTab === 'melodic'}
				<div class="melodic-tab">
					<div class="mel-toolbar">
						{#each ['bass', 'lead', 'chord'] as const as tr (tr)}
							<button
								type="button"
								class="rack-btn {melodicTrack === tr ? 'on' : ''}"
								style="border-color: {TRACK_META[tr].color};"
								onclick={() => {
									melodicTrack = tr;
									selectedTrack = tr;
								}}
							>
								{TRACK_META[tr].label}
							</button>
						{/each}
						<span class="oct-ctl">
							Oct:
							<button type="button" class="tiny-btn {view.activePattern.octaveOffset === -1 ? 'on' : ''}" onclick={() => studio.setPatternOctave(-1)}>−1</button>
							<button type="button" class="tiny-btn {view.activePattern.octaveOffset === 0 ? 'on' : ''}" onclick={() => studio.setPatternOctave(0)}>0</button>
							<button type="button" class="tiny-btn {view.activePattern.octaveOffset === 1 ? 'on' : ''}" onclick={() => studio.setPatternOctave(1)}>+1</button>
						</span>
						<button type="button" class="tiny-btn" onclick={() => studio.applyTranspose(melodicTrack, -1)}>−Deg</button>
						<button type="button" class="tiny-btn" onclick={() => studio.applyTranspose(melodicTrack, 1)}>+Deg</button>
					</div>

					<div class="mel-grid-wrap">
						{#each melodicRows as deg (deg)}
							<div class="mel-grid-row">
								<span class="mel-row-lbl" style="color: {TRACK_META[melodicTrack].color};">
									{melodicTrack === 'chord'
										? getDiatonicChordRoman(deg)
										: scaleDegreeToNoteName(view.project.scaleId, deg, (melodicTrack === 'lead' ? 1 : 0) + view.activePattern.octaveOffset)}
								</span>
								<div class="mel-row-cells">
									{#each Array(GROOVEBOX_V2_STEPS) as _, col}
										{@const st = view.activePattern[melodicTrack][col]}
										{@const hit = st.on && st.degree === deg}
										<button
											type="button"
											class="mel-cell {col % 4 === 0 ? 'beat' : ''} {hit ? 'on' : ''} {hit && st.accent ? 'acc' : ''}"
											style="--tr-color: {TRACK_META[melodicTrack].color};"
											use:registerStepNode={deg === melodicRows[0] ? `mel_${col}` : `mel_${deg}_${col}`}
											onclick={() => handleMelodicGridCell(col, deg)}
											aria-label="{melodicTrack} step {col + 1} degree {deg}"
										>
											{#if hit && st.slide}→{/if}
										</button>
									{/each}
								</div>
							</div>
						{/each}
					</div>

					<!-- Mobile 7-Pad Scale-Locked Audition Ribbon (>= 44px targets!) -->
					<div class="audition-ribbon" aria-label="Scale-locked audition pads">
						{#each [0, 1, 2, 3, 4, 5, 6] as deg (deg)}
							<button
								type="button"
								class="aud-pad"
								style="border-color: {TRACK_META[melodicTrack].color};"
								onpointerdown={(e) => {
									e.stopPropagation();
									onPreviewTrack(melodicTrack, deg);
								}}
							>
								{melodicTrack === 'chord'
									? getDiatonicChordRoman(deg)
									: scaleDegreeToNoteName(view.project.scaleId, deg, (melodicTrack === 'lead' ? 1 : 0) + view.activePattern.octaveOffset)}
							</button>
						{/each}
					</div>
				</div>
			{:else}
				<div class="mix-tab">
					<!-- Global Synth & Dynamics Knobs (ALL wheelStep ±2 / Shift ±10!) -->
					<div class="global-knobs-card">
						<div class="card-title">
							<span>Master Synth, Sidechain &amp; Plate Reverb</span>
							<label class="ghost-chk">
								<input type="checkbox" checked={view.project.ghostKick} onchange={(e) => studio.setGhostKick((e.currentTarget as HTMLInputElement).checked)} />
								Ghost Kick Sidechain
							</label>
						</div>
						<div class="g-knob-grid">
							{#each GLOBAL_KNOB_META as km (km.key)}
								{@const val = view.project.knobs[km.key]}
								<div class="k-item">
									<div
										class="s-knob"
										role="slider"
										tabindex="0"
										aria-label={km.label}
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={val}
										use:wheelStep={{ step: 2, shiftStep: 10, onStep: (d) => studio.setKnob(km.key, val + d) }}
										onpointerdown={(e) => startKnobDrag(e, val, 0, 100, (v) => studio.setKnob(km.key, v))}
										onpointermove={moveKnobDrag}
										onpointerup={endKnobDrag}
										onpointercancel={endKnobDrag}
										onlostpointercapture={endKnobDrag}
										onkeydown={(e) => handleGlobalKnobKey(e, km.key)}
										title="{km.label}: drag, arrows, or scroll wheel (±2, Shift ±10)"
									>
										<svg viewBox="0 0 40 40">
											<circle cx="20" cy="20" r="15" class="kr" />
											<g transform="rotate({knobAngle(val)} 20 20)">
												<circle cx="20" cy="20" r="11" class="kc" />
												<line x1="20" y1="20" x2="20" y2="8" stroke={km.color} stroke-width="2.5" stroke-linecap="round" />
											</g>
										</svg>
									</div>
									<span class="k-lbl">{km.label}</span>
									<span class="k-val">{val}</span>
								</div>
							{/each}
						</div>
					</div>

					<!-- 7-Track Mixer Strips (ALL knobs wired to wheelStep!) -->
					<div class="mixer-strips">
						{#each GROOVEBOX_V2_TRACKS as tr (tr)}
							{@const meta = TRACK_META[tr]}
							{@const m = view.project.mix[tr]}
							<div class="mix-strip" style="--tr-color: {meta.color};">
								<div class="strip-hdr">
									<strong style="color: {meta.color};">{meta.label}</strong>
									<div class="ms-pair">
										<button type="button" class="ms-btn {m.mute ? 'm-on' : ''}" onclick={() => studio.setTrackMix(tr, 'mute', !m.mute)}>M</button>
										<button type="button" class="ms-btn {m.solo ? 's-on' : ''}" onclick={() => studio.setTrackMix(tr, 'solo', !m.solo)}>S</button>
									</div>
								</div>
								{#each [
									{ key: 'vol' as const, label: 'VOL', min: 0, max: 100 },
									{ key: 'pan' as const, label: 'PAN', min: -100, max: 100 },
									{ key: 'dubSend' as const, label: 'DUB', min: 0, max: 100 },
									{ key: 'revSend' as const, label: 'REV', min: 0, max: 100 },
									{ key: 'tune' as const, label: 'TUNE', min: -12, max: 12 },
									{ key: 'decay' as const, label: 'DEC', min: 0, max: 100 }
								] as ctl (ctl.key)}
									{@const v = m[ctl.key]}
									{@const norm = ((v - ctl.min) / (ctl.max - ctl.min)) * 100}
									<div class="mini-k-row">
										<span class="mk-lbl">{ctl.label}</span>
										<div
											class="s-knob sm"
											role="slider"
											tabindex="0"
											aria-label="{meta.label} {ctl.label}"
											aria-valuemin={ctl.min}
											aria-valuemax={ctl.max}
											aria-valuenow={v}
											use:wheelStep={{
												step: ctl.key === 'tune' ? 1 : 2,
												shiftStep: ctl.key === 'tune' ? 12 : 10,
												onStep: (d) => studio.setTrackMix(tr, ctl.key, Math.max(ctl.min, Math.min(ctl.max, v + d)))
											}}
											onpointerdown={(e) => startKnobDrag(e, v, ctl.min, ctl.max, (nv) => studio.setTrackMix(tr, ctl.key, nv))}
											onpointermove={moveKnobDrag}
											onpointerup={endKnobDrag}
											onpointercancel={endKnobDrag}
											onlostpointercapture={endKnobDrag}
											onkeydown={(e) => handleMixKnobKey(e, tr, ctl.key, ctl.min, ctl.max)}
										>
											<svg viewBox="0 0 40 40">
												<circle cx="20" cy="20" r="15" class="kr" />
												<g transform="rotate({knobAngle(norm)} 20 20)">
													<circle cx="20" cy="20" r="11" class="kc" />
													<line x1="20" y1="20" x2="20" y2="8" stroke={meta.color} stroke-width="2.5" stroke-linecap="round" />
												</g>
											</svg>
										</div>
										<span class="mk-val">{v}</span>
									</div>
								{/each}
							</div>
						{/each}
					</div>

					<!-- Export & Share Cards -->
					<div class="export-grid">
						<div class="exp-card">
							<div class="card-title">Seamless WAV Bounce (−1.0 dBTP, 16-bit TPDF)</div>
							<div class="exp-row">
								<select class="rack-select" bind:value={wavMode}>
									<option value="loop">Seamless Loop</option>
									<option value="song">Full Song Chain</option>
								</select>
								{#if wavMode === 'loop'}
									<select class="rack-select" bind:value={wavLoopBars}>
										<option value={2}>2 bars</option>
										<option value={3}>3 bars (3/16 dub exact!)</option>
										<option value={4}>4 bars</option>
									</select>
								{/if}
								<span class="est-pill">{wavEstimate.durationSec.toFixed(1)}s • {wavEstimate.mb} MB</span>
								<button type="button" class="rack-btn save-btn" disabled={isExportingWav || wavEstimate.exceedsCap} onclick={handleExportWav}>
									{isExportingWav ? 'Rendering…' : '⬇ Render WAV'}
								</button>
							</div>
							{#each wavEstimate.warnings as warn (warn)}
								<div class="warn-line">⚠ {warn}</div>
							{/each}
						</div>

						<div class="exp-card">
							<div class="card-title">Export MIDI &amp; Project JSON</div>
							<div class="exp-row">
								<button type="button" class="rack-btn" onclick={() => handleExportMidi('pattern')}>⬇ Pattern .mid</button>
								<button type="button" class="rack-btn" onclick={() => handleExportMidi('song')}>⬇ Song .mid</button>
								<button type="button" class="rack-btn" onclick={handleBackupAllJson}>⬇ .po98.json</button>
								<label class="rack-btn file-lbl">
									⬆ Import JSON
									<input type="file" accept=".json,application/json" onchange={handleImportJsonFile} hidden />
								</label>
							</div>
						</div>

						<div class="exp-card full-span">
							<div class="card-title">Paste / Discord Code (PO98V2: binary • also reads legacy PO98:)</div>
							<div class="exp-row">
								<button type="button" class="rack-btn" onclick={handleCopyShareV2}>Copy Code</button>
								<input type="text" class="share-input" bind:value={shareCodeText} placeholder="Paste PO98V2:... or PO98:... code" />
								<button type="button" class="rack-btn" onclick={handleParseShareCode}>Decode &amp; Preview</button>
							</div>
						</div>
					</div>
				</div>
			{/if}
		</main>
	</div>
</div>

<style>
	.studio-backdrop {
		position: absolute;
		inset: 0;
		z-index: 60;
		background: rgba(5, 7, 14, 0.86);
		display: flex;
		align-items: stretch;
		justify-content: center;
		padding: 8px;
		box-sizing: border-box;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		color: #e2e8f0;
		user-select: none;
	}
	.studio-rack {
		width: min(1160px, 100%);
		display: flex;
		flex-direction: column;
		background: linear-gradient(180deg, #161a27 0%, #0b0d14 100%);
		border: 2px solid #475569;
		box-shadow: 0 18px 48px rgba(0, 0, 0, 0.8);
		min-height: 0;
		overflow: hidden;
	}
	.studio-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 6px 8px;
		background: #0f131f;
		border-bottom: 1px solid #334155;
	}
	.hdr-left, .hdr-right {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.brand-badge {
		font-size: 10px;
		font-weight: 900;
		color: #00e5ff;
		background: #082f49;
		border: 1px solid #0284c7;
		padding: 2px 6px;
	}
	.title-input {
		background: #060910;
		color: #f8fafc;
		border: 1px solid #475569;
		padding: 3px 6px;
		font-family: inherit;
		font-size: 11px;
		font-weight: 800;
		width: 165px;
	}
	.dirty-dot { color: #fbbf24; font-size: 14px; line-height: 1; }
	.rack-btn, .tiny-btn, .rack-select {
		font-family: inherit;
		font-size: 10px;
		font-weight: 800;
		background: #1e2536;
		color: #e2e8f0;
		border: 1px solid #475569;
		padding: 3px 7px;
		cursor: pointer;
		white-space: nowrap;
	}
	.tiny-btn { padding: 2px 5px; min-width: 22px; }
	.rack-btn:hover, .tiny-btn:hover { background: #29334a; }
	.rack-btn.on, .tiny-btn.on { background: #0e7490; border-color: #00e5ff; color: #fff; }
	.save-btn { background: #065f46; border-color: #34d399; color: #ecfdf5; }
	.play-btn.playing { background: #be123c; border-color: #fb7185; color: #fff; }
	.song-on { background: #5b21b6; border-color: #a78bfa; color: #fff; }
	.live-on { background: #b91c1c; border-color: #fca5a5; color: #fff; }
	.close-btn { background: #334155; }
	.danger { color: #fca5a5; border-color: #7f1d1d; }
	.rack-btn:disabled, .tiny-btn:disabled { opacity: 0.4; cursor: not-allowed; }
	.bpm-box { display: inline-flex; align-items: center; gap: 2px; background: #060910; border: 1px solid #334155; padding: 1px 2px; cursor: ns-resize; }
	.bpm-num { min-width: 28px; text-align: center; color: #fbbf24; font-weight: 900; font-size: 11px; }
	.status-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		padding: 3px 8px;
		font-size: 10px;
		border-bottom: 1px solid #1e293b;
		background: #0a0d16;
		color: #94a3b8;
	}
	.status-bar.tone-ok { background: #052e16; color: #86efac; }
	.status-bar.tone-err { background: #450a0a; color: #fca5a5; }
	.usage-pill { color: #38bdf8; white-space: nowrap; }
	.bank-section {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 5px 8px;
		background: #0d111d;
		border-bottom: 1px solid #334155;
	}
	.bank-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
	.row-tag { width: 34px; font-size: 9px; font-weight: 900; text-align: center; padding: 2px 0; }
	.play-tag { color: #34d399; }
	.edit-tag { color: #38bdf8; }
	.bank-btn {
		min-width: 28px;
		padding: 2px 6px;
		background: #1a2030;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-family: inherit;
		font-size: 10px;
		font-weight: 900;
		cursor: pointer;
	}
	.bank-btn.is-edit { border-color: #00e5ff; box-shadow: inset 0 0 0 1px #00e5ff; color: #e0f2fe; }
	:global(.studio-rack .bank-btn.is-live-play) { background: #065f46; border-color: #34d399; color: #ecfdf5; }
	:global(.studio-rack .bank-btn.is-live-queued) { animation: st-blink 0.45s steps(2, start) infinite; border-color: #fbbf24; }
	@keyframes st-blink { to { background: #92400e; } }
	.quant-btn { color: #fde047; border-color: #ca8a04; }
	.chain-strip { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-left: 8px; }
	.chain-lbl { font-size: 9px; color: #64748b; font-weight: 900; }
	.chain-chip { display: inline-flex; background: #1e1b4b; border: 1px solid #6366f1; }
	.chain-main, .chain-x { background: transparent; border: 0; color: #e0e7ff; font-family: inherit; font-size: 9px; font-weight: 900; padding: 1px 4px; cursor: pointer; }
	.chain-x { color: #fca5a5; padding: 1px 3px; }
	.lib-drawer { background: #0a0d16; border-bottom: 1px solid #334155; padding: 6px 8px; max-height: 180px; overflow-y: auto; }
	.lib-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 5px; font-size: 10px; }
	.lib-bar-wrap { width: 90px; height: 7px; background: #1e293b; border: 1px solid #334155; }
	.lib-bar-fill { height: 100%; background: #00e5ff; }
	.lib-meta { color: #94a3b8; font-size: 9px; }
	.lib-list { display: flex; flex-direction: column; gap: 3px; }
	.lib-item { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; background: #121726; border: 1px solid #1e293b; padding: 3px 6px; font-size: 10px; }
	.lib-item.active { border-color: #00e5ff; }
	.lib-title { font-weight: 900; color: #f1f5f9; }
	.lib-sub { color: #94a3b8; margin-right: auto; font-size: 9px; }
	.lib-empty { color: #64748b; font-size: 10px; padding: 4px; }
	.rename-input { background: #060910; color: #fff; border: 1px solid #00e5ff; font-family: inherit; font-size: 10px; padding: 2px 4px; }
	.import-card { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px; padding: 6px 8px; background: #172554; border-bottom: 1px solid #3b82f6; font-size: 10px; }
	.import-actions { display: flex; gap: 5px; }
	.studio-tabs { display: flex; border-bottom: 1px solid #334155; background: #0f131f; }
	.tab-btn { flex: 1; background: transparent; border: 0; border-right: 1px solid #1e293b; color: #94a3b8; font-family: inherit; font-size: 11px; font-weight: 900; padding: 7px 6px; cursor: pointer; }
	.tab-btn.active { background: #1e293b; color: #00e5ff; box-shadow: inset 0 -2px 0 #00e5ff; }
	.studio-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px; }
	.tools-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 6px; font-size: 10px; }
	.tools-lbl { font-weight: 900; color: #38bdf8; }
	.euc-ctl { display: inline-flex; align-items: center; gap: 3px; background: #0b0e17; border: 1px solid #334155; padding: 1px 4px; }
	.euc-ctl input { width: 34px; background: #06080f; color: #fbbf24; border: 1px solid #475569; font-family: inherit; font-size: 10px; text-align: center; }
	.matrix-scroll { overflow-x: auto; }
	.matrix-ruler, .s-row { display: grid; grid-template-columns: 82px minmax(520px, 1fr); gap: 4px; align-items: center; margin-bottom: 3px; }
	.matrix-ruler { grid-template-columns: 82px repeat(16, minmax(28px, 1fr)); font-size: 9px; color: #64748b; text-align: center; }
	.r-num.beat { color: #fbbf24; font-weight: 900; }
	.s-row.muted { opacity: 0.45; }
	.s-head { display: flex; gap: 2px; align-items: center; }
	.s-tr-btn { flex: 1; background: #0c101a; border: 1px solid #334155; border-left: 3px solid var(--tr-color); color: var(--tr-color); font-family: inherit; font-size: 10px; font-weight: 900; padding: 4px 2px; cursor: pointer; }
	.s-tr-btn.sel { background: #1e293b; }
	.ms-btn { width: 18px; height: 24px; background: #141824; border: 1px solid #334155; color: #64748b; font-family: inherit; font-size: 8.5px; font-weight: 900; padding: 0; cursor: pointer; }
	.ms-btn.m-on { background: #7f1d1d; border-color: #f87171; color: #fff; }
	.ms-btn.s-on { background: #854d0e; border-color: #facc15; color: #fef9c3; }
	.s-steps { display: grid; grid-template-columns: repeat(16, minmax(28px, 1fr)); gap: 3px; }
	.s-cell { height: 26px; background: #1b2232; border: 1px solid #334155; color: #020617; font-family: inherit; font-size: 8.5px; font-weight: 900; padding: 0; cursor: pointer; }
	.s-cell.beat { border-top: 2px solid #64748b; }
	.s-cell.on { background: color-mix(in srgb, var(--tr-color) 75%, #090b12); border-color: var(--tr-color); }
	.s-cell.acc { background: var(--tr-color); box-shadow: 0 0 8px var(--tr-color); }
	.s-cell.sel { outline: 1px solid #fff; outline-offset: -2px; }
	:global(.studio-rack .s-cell.is-playhead), :global(.studio-rack .mel-cell.is-playhead) {
		box-shadow: inset 0 0 0 2px #fde047, 0 0 10px rgba(253, 224, 71, 0.75) !important;
	}
	.step-inspector { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; padding: 6px; background: #0c101a; border: 1px solid #334155; font-size: 10px; }
	.step-inspector label { display: inline-flex; align-items: center; gap: 4px; }
	.pitch-pill { background: #1e293b; border: 1px solid #00e5ff; color: #fde047; padding: 2px 7px; font-weight: 900; cursor: ns-resize; }
	.ratchet-group { display: inline-flex; align-items: center; gap: 2px; }
	.mel-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-bottom: 6px; }
	.oct-ctl { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; margin-left: 6px; }
	.mel-grid-wrap { overflow-x: auto; display: flex; flex-direction: column; gap: 3px; }
	.mel-grid-row { display: grid; grid-template-columns: 44px minmax(500px, 1fr); gap: 4px; align-items: center; }
	.mel-row-lbl { font-size: 10px; font-weight: 900; text-align: right; padding-right: 4px; }
	.mel-row-cells { display: grid; grid-template-columns: repeat(16, minmax(26px, 1fr)); gap: 3px; }
	.mel-cell { height: 24px; background: #171d2c; border: 1px solid #334155; color: #020617; font-weight: 900; font-size: 10px; padding: 0; cursor: pointer; }
	.mel-cell.beat { border-top: 2px solid #475569; }
	.mel-cell.on { background: color-mix(in srgb, var(--tr-color) 76%, #0b0e17); border-color: var(--tr-color); }
	.mel-cell.acc { background: var(--tr-color); }
	.audition-ribbon { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin-top: 8px; }
	.aud-pad { min-height: 44px; background: #111726; border: 2px solid #38bdf8; color: #f8fafc; font-family: inherit; font-size: 11px; font-weight: 900; cursor: pointer; }
	.global-knobs-card, .exp-card { background: #0c101a; border: 1px solid #334155; padding: 7px; margin-bottom: 8px; }
	.card-title { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px; font-size: 10px; font-weight: 900; color: #38bdf8; margin-bottom: 6px; }
	.ghost-chk { display: inline-flex; align-items: center; gap: 4px; color: #cbd5e1; font-weight: 700; }
	.g-knob-grid { display: grid; grid-template-columns: repeat(8, minmax(56px, 1fr)); gap: 6px; }
	.k-item { display: flex; flex-direction: column; align-items: center; gap: 2px; }
	.s-knob { width: 42px; height: 42px; cursor: ns-resize; touch-action: none; }
	.s-knob.sm { width: 26px; height: 26px; }
	.kr { fill: #090b12; stroke: #334155; stroke-width: 1.5; }
	.kc { fill: #1e293b; stroke: #475569; stroke-width: 1; }
	.k-lbl { font-size: 8.5px; color: #94a3b8; font-weight: 800; }
	.k-val { font-size: 9px; color: #fde047; font-weight: 900; }
	.mixer-strips { display: grid; grid-template-columns: repeat(7, minmax(96px, 1fr)); gap: 5px; margin-bottom: 8px; overflow-x: auto; }
	.mix-strip { background: #0c101a; border: 1px solid #334155; border-top: 3px solid var(--tr-color); padding: 5px; display: flex; flex-direction: column; gap: 4px; }
	.strip-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 10px; }
	.ms-pair { display: flex; gap: 2px; }
	.mini-k-row { display: grid; grid-template-columns: 32px 26px 1fr; align-items: center; gap: 3px; font-size: 8.5px; }
	.mk-lbl { color: #94a3b8; font-weight: 800; }
	.mk-val { text-align: right; color: #fde047; font-weight: 900; }
	.export-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
	.full-span { grid-column: 1 / -1; }
	.exp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 10px; }
	.est-pill { color: #fde047; font-weight: 800; }
	.warn-line { margin-top: 4px; font-size: 9.5px; color: #fbbf24; }
	.file-lbl { display: inline-flex; align-items: center; }
	.share-input { flex: 1 1 200px; min-width: 0; background: #060910; color: #e2e8f0; border: 1px solid #475569; font-family: inherit; font-size: 10px; padding: 4px 6px; }

	@media (max-width: 640px) {
		.studio-backdrop { padding: 0; }
		.studio-rack { border-width: 0; }
		.studio-tabs { order: 10; border-top: 1px solid #334155; border-bottom: 0; padding-bottom: env(safe-area-inset-bottom, 0px); }
		.tab-btn { min-height: 44px; font-size: 10px; }
		.rack-btn, .tiny-btn { min-height: 38px; }
		.g-knob-grid { grid-template-columns: repeat(4, 1fr); }
		.export-grid { grid-template-columns: 1fr; }
		.title-input { width: 120px; }
	}
</style>
