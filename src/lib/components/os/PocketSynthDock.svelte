<!-- src/lib/components/os/PocketSynthDock.svelte -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		GROOVEBOX_DRUM_TRACKS,
		GROOVEBOX_KITS,
		GROOVEBOX_MAX_BPM,
		GROOVEBOX_MIN_BPM,
		GROOVEBOX_PRESETS,
		GROOVEBOX_PUNCH_FX,
		GROOVEBOX_SCALES,
		GROOVEBOX_STEPS_PER_BANK,
		GROOVEBOX_TRACKS,
		clearBank,
		clearGrooveboxSlot,
		copyBankAToB,
		cycleDrumStep,
		decodeGrooveboxSnapshot,
		decodeShareCode,
		encodeShareCode,
		getGrooveboxPreset,
		isTrackMuted,
		loadSavedGrooveboxSlots,
		mutatePattern,
		saveGrooveboxSlot,
		scaleDegreeToNoteName,
		setMelodicStep,
		toggleMelodicStep,
		toggleTrackMute,
		type GrooveboxChainMode,
		type GrooveboxDrumTrackId,
		type GrooveboxKitId,
		type GrooveboxKnobs,
		type GrooveboxPattern,
		type GrooveboxPunchFxId,
		type GrooveboxScaleId,
		type GrooveboxTrackId,
		type SavedGrooveboxSlots
	} from '$lib/game/activities/grooveboxModel';
	import type { PlayheadState } from '$lib/game/audio/pocketGroovebox';
	import type { BankQuantizeMode } from '$lib/game/audio/clubMusicController';
	import { wheelStep } from '$lib/utils/wheelStep';

	interface Props {
		mode: 'dock' | 'mini';
		pattern: GrooveboxPattern;
		isPlaying: boolean;
		cueMode: 'local' | 'live';
		activePunchFx: GrooveboxPunchFxId | null;
		activeDjUser: string;
		isGuest?: boolean;
		canGoLive?: boolean;
		bankQuantize?: BankQuantizeMode;
		getPlayheadState: () => PlayheadState;
		onPatternChange: (next: GrooveboxPattern, kind: 'step' | 'knob' | 'instant') => void;
		onTogglePlay: () => void;
		onSelectBank?: (bank: 0 | 1, quantize: BankQuantizeMode) => void;
		onQuantizeChange?: (q: BankQuantizeMode) => void;
		onPunchFx: (fx: GrooveboxPunchFxId | null) => void;
		onGoLive: () => void;
		onStopLive: () => void;
		onPreviewTrack?: (trackId: GrooveboxTrackId, degree?: number) => void;
		onMinimize: () => void;
		onExpand: () => void;
		onOpenDeck: () => void;
		onOpenStudio?: () => void;
		onClose: () => void;
		onNotify?: (msg: string) => void;
	}

	let {
		mode,
		pattern,
		isPlaying,
		cueMode,
		activePunchFx,
		activeDjUser,
		isGuest = false,
		canGoLive = false,
		bankQuantize = 'bar',
		getPlayheadState,
		onPatternChange,
		onTogglePlay,
		onSelectBank,
		onQuantizeChange,
		onPunchFx,
		onGoLive,
		onStopLive,
		onPreviewTrack,
		onMinimize,
		onExpand,
		onOpenDeck,
		onOpenStudio,
		onClose,
		onNotify
	}: Props = $props();

	const TRACK_META: Record<GrooveboxTrackId, { label: string; color: string; isMelodic: boolean }> = {
		bd: { label: 'BD', color: '#f43f5e', isMelodic: false },
		sd: { label: 'SD', color: '#fb923c', isMelodic: false },
		hh: { label: 'HH', color: '#facc15', isMelodic: false },
		cp: { label: 'CP', color: '#a3e635', isMelodic: false },
		bass: { label: '303', color: '#00e5ff', isMelodic: true },
		lead: { label: 'FM', color: '#e879f9', isMelodic: true }
	};

	const KNOB_META: readonly { key: keyof GrooveboxKnobs; label: string; color: string }[] = [
		{ key: 'cutoff', label: 'CUTOFF', color: '#00e5ff' },
		{ key: 'reso', label: 'RESO', color: '#a3e635' },
		{ key: 'decay', label: 'DECAY', color: '#fbbf24' },
		{ key: 'swing', label: 'SWING', color: '#e879f9' }
	];

	let activeBank = $state<0 | 1>(0);
	let selectedTrack = $state<GrooveboxTrackId>('bd');
	let selectedStep = $state(0); // 0..15 inside activeBank
	let mobileSubView = $state<'steps' | 'knobs'>('steps');
	let showSlotsDrawer = $state(false);
	let savedSlots = $state<SavedGrooveboxSlots>([null, null, null, null]);
	let shareInput = $state('');

	// Cached DOM refs for zero-60Hz-Svelte-churn playhead LED updates
	const desktopStepRefs = new Map<string, HTMLElement>();
	const mobileStepRefs = new Map<number, HTMLElement>();
	const bankBtnRefs = new Map<number, HTMLElement>();
	let lastHighlightedCol = -1;
	let lastPlayingBank = -1;
	let lastQueuedBank = -1;
	let playheadRaf: number | null = null;
	let heldFxPointerId: number | null = null;
	let lastMode: 'dock' | 'mini' = mode;
	let playingBankState = $state<0 | 1>(pattern.chainMode === 'B' ? 1 : 0);
	let queuedBankState = $state<0 | 1 | null>(null);
	const isKnownPreset = $derived(GROOVEBOX_PRESETS.some((p) => p.presetId === pattern.presetId));

	// Pointer-capture rotary knob drag state
	let draggingKnob: {
		key: keyof GrooveboxKnobs;
		pointerId: number;
		startY: number;
		startVal: number;
	} | null = null;

	const bankOffset = $derived(activeBank * GROOVEBOX_STEPS_PER_BANK);
	const currentScale = $derived(GROOVEBOX_SCALES[pattern.scaleId] ?? GROOVEBOX_SCALES[0]);
	const selectedMelodicTrack = $derived<'bass' | 'lead' | null>(
		selectedTrack === 'bass' || selectedTrack === 'lead' ? selectedTrack : null
	);
	const selectedMelStepObj = $derived(
		selectedMelodicTrack ? pattern[selectedMelodicTrack][bankOffset + selectedStep] : null
	);

	function notify(msg: string) {
		onNotify?.(msg);
	}

	function registerDesktopStep(node: HTMLElement, key: string) {
		desktopStepRefs.set(key, node);
		return {
			destroy() {
				if (desktopStepRefs.get(key) === node) desktopStepRefs.delete(key);
			}
		};
	}

	function registerMobileStep(node: HTMLElement, idx: number) {
		mobileStepRefs.set(idx, node);
		return {
			destroy() {
				if (mobileStepRefs.get(idx) === node) mobileStepRefs.delete(idx);
			}
		};
	}

	function registerBankBtn(node: HTMLElement, idx: number) {
		bankBtnRefs.set(idx, node);
		return {
			destroy() {
				if (bankBtnRefs.get(idx) === node) bankBtnRefs.delete(idx);
			}
		};
	}

	function clearPlayheadHighlights() {
		if (lastHighlightedCol >= 0) {
			for (const tr of GROOVEBOX_TRACKS) {
				desktopStepRefs.get(`${tr}_${lastHighlightedCol}`)?.classList.remove('is-playhead');
			}
			mobileStepRefs.get(lastHighlightedCol)?.classList.remove('is-playhead');
			lastHighlightedCol = -1;
		}
		if (lastPlayingBank >= 0) {
			bankBtnRefs.get(lastPlayingBank)?.classList.remove('is-playing-bank');
			lastPlayingBank = -1;
		}
		if (lastQueuedBank >= 0) {
			bankBtnRefs.get(lastQueuedBank)?.classList.remove('is-queued-bank');
			lastQueuedBank = -1;
		}
	}

	function startPlayheadLoop() {
		if (playheadRaf !== null) return;
		const tick = () => {
			if (!isPlaying || mode === 'mini') {
				clearPlayheadHighlights();
				playheadRaf = null;
				return;
			}
			const ph = getPlayheadState();
			const col = ph.playing && ph.bank === activeBank ? ph.step : -1;
			if (col !== lastHighlightedCol) {
				if (lastHighlightedCol >= 0) {
					for (const tr of GROOVEBOX_TRACKS) {
						desktopStepRefs.get(`${tr}_${lastHighlightedCol}`)?.classList.remove('is-playhead');
					}
					mobileStepRefs.get(lastHighlightedCol)?.classList.remove('is-playhead');
				}
				if (col >= 0 && col < GROOVEBOX_STEPS_PER_BANK) {
					for (const tr of GROOVEBOX_TRACKS) {
						desktopStepRefs.get(`${tr}_${col}`)?.classList.add('is-playhead');
					}
					mobileStepRefs.get(col)?.classList.add('is-playhead');
				}
				lastHighlightedCol = col;
			}
			if (ph.bank !== lastPlayingBank) {
				if (lastPlayingBank >= 0) bankBtnRefs.get(lastPlayingBank)?.classList.remove('is-playing-bank');
				bankBtnRefs.get(ph.bank)?.classList.add('is-playing-bank');
				lastPlayingBank = ph.bank;
				playingBankState = ph.bank;
			}
			const qBank = ph.queuedIdx !== undefined && ph.queuedIdx !== null ? ph.queuedIdx : -1;
			if (qBank !== lastQueuedBank) {
				if (lastQueuedBank >= 0) bankBtnRefs.get(lastQueuedBank)?.classList.remove('is-queued-bank');
				if (qBank >= 0) bankBtnRefs.get(qBank)?.classList.add('is-queued-bank');
				lastQueuedBank = qBank;
				queuedBankState = qBank === 0 || qBank === 1 ? qBank : null;
			}
			playheadRaf = requestAnimationFrame(tick);
		};
		playheadRaf = requestAnimationFrame(tick);
	}

	$effect(() => {
		if (mode !== lastMode) {
			lastMode = mode;
			releasePunchFx();
		}
		if (isPlaying && mode === 'dock') {
			startPlayheadLoop();
		} else {
			if (playheadRaf !== null) {
				cancelAnimationFrame(playheadRaf);
				playheadRaf = null;
			}
			clearPlayheadHighlights();
			playingBankState = pattern.chainMode === 'B' ? 1 : 0;
			queuedBankState = null;
		}
	});

	// --- Pattern Mutations ---
	function handlePresetSelect(presetId: string) {
		const next = getGrooveboxPreset(presetId);
		onPatternChange(next, 'instant');
	}

	function handleBpmDelta(delta: number) {
		const nextBpm = Math.max(GROOVEBOX_MIN_BPM, Math.min(GROOVEBOX_MAX_BPM, pattern.bpm + delta));
		if (nextBpm === pattern.bpm) return;
		onPatternChange({ ...pattern, bpm: nextBpm }, 'knob');
	}

	function handleKitChange(kit: GrooveboxKitId) {
		onPatternChange({ ...pattern, kit }, 'instant');
	}

	function handleScaleChange(scaleId: GrooveboxScaleId) {
		onPatternChange({ ...pattern, scaleId }, 'instant');
	}

	function handleChainMode(chainMode: GrooveboxChainMode) {
		onPatternChange({ ...pattern, chainMode }, 'instant');
		if (chainMode === 'A') {
			activeBank = 0;
			onSelectBank?.(0, bankQuantize);
		} else if (chainMode === 'B') {
			activeBank = 1;
			onSelectBank?.(1, bankQuantize);
		}
	}

	/** Context-aware A/B bank tap (zero hidden Shift/Alt modifiers):
	 * - Stopped: immediate Play + Edit switch.
	 * - Playing Local Cue: FOLLOW (switches active playback + edit).
	 * - Playing Live: auto-PEEK (changes edit view only; Launch button pushes live).
	 */
	function handleBankTap(bank: 0 | 1) {
		activeBank = bank;
		if (!isPlaying || cueMode === 'local') {
			playingBankState = bank;
			if (onSelectBank) {
				onSelectBank(bank, bankQuantize);
			} else {
				onPatternChange({ ...pattern, chainMode: bank === 0 ? 'A' : 'B' }, 'instant');
			}
		}
	}

	function handleLaunchEditedBank() {
		if (onSelectBank) {
			onSelectBank(activeBank, bankQuantize);
		} else {
			onPatternChange({ ...pattern, chainMode: activeBank === 0 ? 'A' : 'B' }, 'instant');
		}
		queuedBankState = activeBank;
	}

	function handleKnobWheelDelta(key: keyof GrooveboxKnobs, delta: number) {
		const nextVal = Math.max(0, Math.min(100, pattern.knobs[key] + delta));
		if (nextVal === pattern.knobs[key]) return;
		onPatternChange({ ...pattern, knobs: { ...pattern.knobs, [key]: nextVal } }, 'knob');
	}

	function handleMelodicStepWheel(trackId: 'bass' | 'lead', col: number, delta: number) {
		selectedTrack = trackId;
		selectedStep = col;
		const globalIdx = bankOffset + col;
		const cur = pattern[trackId][globalIdx];
		const baseDeg = cur?.on ? cur.degree : trackId === 'lead' ? 7 : 0;
		const nextDeg = Math.max(0, Math.min(14, baseDeg + delta));
		if (cur?.on && nextDeg === cur.degree) return;
		const next = setMelodicStep(pattern, trackId, globalIdx, { on: true, degree: nextDeg });
		onPatternChange(next, 'step');
		if (!isPlaying) onPreviewTrack?.(trackId, nextDeg);
	}

	function handleMutate() {
		onPatternChange(mutatePattern(pattern), 'instant');
		notify('🎲 Pattern mutated!');
	}

	function handleCopyAToB() {
		onPatternChange(copyBankAToB(pattern), 'instant');
		activeBank = 1;
		notify('Copied Bank A → Bank B');
	}

	function handleClearBank() {
		onPatternChange(clearBank(pattern, activeBank), 'instant');
		notify(`Cleared Bank ${activeBank === 0 ? 'A' : 'B'}`);
	}

	function handleToggleMute(trackId: GrooveboxTrackId) {
		onPatternChange(toggleTrackMute(pattern, trackId), 'instant');
	}

	function handleStepTap(trackId: GrooveboxTrackId, col: number) {
		selectedTrack = trackId;
		selectedStep = col;
		const globalIdx = bankOffset + col;
		if (trackId === 'bass' || trackId === 'lead') {
			const wasOn = pattern[trackId][globalIdx]?.on;
			const next = toggleMelodicStep(pattern, trackId, globalIdx, trackId === 'lead' ? 7 : 0);
			onPatternChange(next, 'step');
			if (!wasOn && !isPlaying) {
				onPreviewTrack?.(trackId, next[trackId][globalIdx].degree);
			}
		} else {
			const next = cycleDrumStep(pattern, trackId as GrooveboxDrumTrackId, globalIdx);
			onPatternChange(next, 'step');
			if (next.drums[trackId as GrooveboxDrumTrackId][globalIdx] > 0 && !isPlaying) {
				onPreviewTrack?.(trackId);
			}
		}
	}

	function handleMelodicPitchDelta(delta: number) {
		if (!selectedMelodicTrack) return;
		const globalIdx = bankOffset + selectedStep;
		const cur = pattern[selectedMelodicTrack][globalIdx];
		const nextDeg = Math.max(0, Math.min(14, (cur?.degree ?? 0) + delta));
		const next = setMelodicStep(pattern, selectedMelodicTrack, globalIdx, {
			on: true,
			degree: nextDeg
		});
		onPatternChange(next, 'step');
		if (!isPlaying) onPreviewTrack?.(selectedMelodicTrack, nextDeg);
	}

	function handleMelodicToggleFlag(flag: 'accent' | 'slide') {
		if (!selectedMelodicTrack) return;
		const globalIdx = bankOffset + selectedStep;
		const cur = pattern[selectedMelodicTrack][globalIdx];
		if (!cur) return;
		const next = setMelodicStep(pattern, selectedMelodicTrack, globalIdx, {
			on: true,
			[flag]: !cur[flag]
		});
		onPatternChange(next, 'step');
	}

	// --- Pointer-Capture SVG Rotary Knobs ---
	function handleKnobPointerDown(e: PointerEvent, key: keyof GrooveboxKnobs) {
		e.stopPropagation();
		const target = e.currentTarget as HTMLElement;
		try {
			target.setPointerCapture(e.pointerId);
		} catch {}
		draggingKnob = {
			key,
			pointerId: e.pointerId,
			startY: e.clientY,
			startVal: pattern.knobs[key]
		};
	}

	function handleKnobPointerMove(e: PointerEvent) {
		if (!draggingKnob || e.pointerId !== draggingKnob.pointerId) return;
		e.stopPropagation();
		const dy = draggingKnob.startY - e.clientY;
		const nextVal = Math.max(0, Math.min(100, Math.round(draggingKnob.startVal + dy * 0.65)));
		if (nextVal !== pattern.knobs[draggingKnob.key]) {
			onPatternChange(
				{ ...pattern, knobs: { ...pattern.knobs, [draggingKnob.key]: nextVal } },
				'knob'
			);
		}
	}

	function handleKnobPointerUp(e: PointerEvent) {
		if (!draggingKnob || e.pointerId !== draggingKnob.pointerId) return;
		draggingKnob = null;
	}

	function handleKnobDoubleClick(key: keyof GrooveboxKnobs) {
		const defPreset = GROOVEBOX_PRESETS.find((p) => p.presetId === pattern.presetId) ?? GROOVEBOX_PRESETS[0];
		onPatternChange(
			{ ...pattern, knobs: { ...pattern.knobs, [key]: defPreset.knobs[key] } },
			'knob'
		);
	}

	function handleKnobKeyDown(e: KeyboardEvent, key: keyof GrooveboxKnobs) {
		let delta = 0;
		if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = e.shiftKey ? 10 : 3;
		else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = e.shiftKey ? -10 : -3;
		else if (e.key === 'Home') delta = -100;
		else if (e.key === 'End') delta = 100;
		if (delta === 0) return;
		e.preventDefault();
		const nextVal = Math.max(0, Math.min(100, pattern.knobs[key] + delta));
		onPatternChange({ ...pattern, knobs: { ...pattern.knobs, [key]: nextVal } }, 'knob');
	}

	function knobAngle(val: number): number {
		// 270-degree sweep from -135deg to +135deg
		return -135 + (Math.max(0, Math.min(100, val)) / 100) * 270;
	}

	// --- Hold-to-Trigger Punch-In FX with auto-release safety ---
	function handleFxDown(e: PointerEvent, fx: GrooveboxPunchFxId) {
		e.stopPropagation();
		heldFxPointerId = e.pointerId;
		try {
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		} catch {}
		onPunchFx(fx);
	}

	function releasePunchFx() {
		heldFxPointerId = null;
		if (activePunchFx !== null) {
			onPunchFx(null);
		}
	}

	function handleFxUp(e: PointerEvent) {
		if (heldFxPointerId !== null && e.pointerId !== heldFxPointerId) return;
		releasePunchFx();
	}

	// --- Slots & Share Codes ---
	function handleSaveSlot(idx: number) {
		savedSlots = saveGrooveboxSlot(idx, pattern);
		notify(`Saved to Slot ${idx + 1}`);
	}

	function handleLoadSlot(idx: number) {
		const raw = savedSlots[idx];
		if (!raw) return;
		const decoded = decodeGrooveboxSnapshot(raw);
		if (decoded) {
			onPatternChange(decoded, 'instant');
			notify(`Loaded Slot ${idx + 1}`);
		}
	}

	function handleClearSlot(idx: number) {
		savedSlots = clearGrooveboxSlot(idx);
		notify(`Cleared Slot ${idx + 1}`);
	}

	async function handleCopyShare() {
		const code = encodeShareCode(pattern);
		shareInput = code;
		try {
			await navigator.clipboard?.writeText(code);
			notify('Share code copied!');
		} catch {
			notify('Share code generated below — copy it manually');
		}
	}

	function handleImportShare() {
		const decoded = decodeShareCode(shareInput);
		if (!decoded) {
			notify('Invalid PO98: share code');
			return;
		}
		onPatternChange(decoded, 'instant');
		notify(`Imported: ${decoded.name}`);
		showSlotsDrawer = false;
	}

	// --- Scoped Keyboard Handling ---
	function handleWindowKeyDown(e: KeyboardEvent) {
		const target = e.target as HTMLElement | null;
		const tag = target?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
		if (e.code === 'Escape' && mode === 'dock') {
			e.preventDefault();
			onMinimize();
			return;
		}
		if (e.code === 'Space' && !e.repeat && mode === 'dock') {
			e.preventDefault();
			onTogglePlay();
		}
	}

	function handleVisibilityChange() {
		if (document.hidden) releasePunchFx();
	}

	onMount(() => {
		savedSlots = loadSavedGrooveboxSlots();
		window.addEventListener('blur', releasePunchFx);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		window.addEventListener('keydown', handleWindowKeyDown);
	});

	onDestroy(() => {
		releasePunchFx();
		if (playheadRaf !== null) {
			cancelAnimationFrame(playheadRaf);
			playheadRaf = null;
		}
		window.removeEventListener('blur', releasePunchFx);
		document.removeEventListener('visibilitychange', handleVisibilityChange);
		window.removeEventListener('keydown', handleWindowKeyDown);
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="po98-dock {mode === 'mini' ? 'is-mini' : 'is-dock'} {cueMode === 'live' ? 'is-live' : ''}"
	data-sfx="none"
	onpointerdown={(e) => e.stopPropagation()}
	onmousedown={(e) => e.stopPropagation()}
	onclick={(e) => e.stopPropagation()}
>
	{#if mode === 'mini'}
		<!-- COMPACT 42px WALK-AND-DANCE LIVE PERFORMANCE BAR -->
		<div class="mini-bar">
			<button
				type="button"
				class="hw-btn play-btn {isPlaying ? 'active' : ''}"
				onclick={onTogglePlay}
				aria-label={isPlaying ? 'Stop groovebox' : 'Play groovebox'}
			>
				{isPlaying ? '■' : '▶'}
			</button>

			<div class="mini-lcd">
				<span class="mini-name">{pattern.name}</span>
				<span class="mini-bpm">{pattern.bpm}</span>
				{#if cueMode === 'live'}
					<span class="live-dot">LIVE</span>
				{:else}
					<span class="cue-dot">CUE</span>
				{/if}
			</div>

			<div class="mini-fx-row">
				{#each GROOVEBOX_PUNCH_FX as fx (fx.id)}
					<button
						type="button"
						class="fx-pad mini-fx {activePunchFx === fx.id ? 'engaged' : ''}"
						style="--fx-color: {fx.color};"
						onpointerdown={(e) => handleFxDown(e, fx.id)}
						onpointerup={handleFxUp}
						onpointercancel={handleFxUp}
						onlostpointercapture={handleFxUp}
						aria-label={fx.label}
					>
						{fx.short}
					</button>
				{/each}
			</div>

			<div class="mini-actions">
				<button type="button" class="hw-btn" onclick={onExpand} title="Expand PO-98" aria-label="Expand PO-98">▲</button>
				<button type="button" class="hw-btn close-x" onclick={onClose} title="Close PO-98" aria-label="Close PO-98">✕</button>
			</div>
		</div>
	{:else}
		<!-- FULL DOCKED PO-98 / VOLCA NEON UNIT -->
		<div class="po98-topbar">
			<div class="mode-switcher">
				<button type="button" class="mode-tab" onclick={onOpenDeck}>🪩 Deck</button>
				<button type="button" class="mode-tab active">🎛️ PO-98</button>
			</div>

			<button
				type="button"
				class="hw-btn play-btn {isPlaying ? 'active' : ''}"
				onclick={onTogglePlay}
				title="Play / Stop (Space)"
				aria-label={isPlaying ? 'Stop' : 'Play'}
			>
				{isPlaying ? '■ STOP' : '▶ PLAY'}
			</button>

			<div class="bpm-box" aria-label="Tempo BPM" title="Scroll wheel: ±1 BPM (Shift ±5)" use:wheelStep={{ step: 1, shiftStep: 5, onStep: (d) => handleBpmDelta(d) }}>
				<button type="button" class="tiny-btn" onclick={() => handleBpmDelta(-1)} aria-label="Decrease BPM">−</button>
				<span class="bpm-val">{pattern.bpm}</span>
				<button type="button" class="tiny-btn" onclick={() => handleBpmDelta(1)} aria-label="Increase BPM">+</button>
			</div>

			<select
				class="hw-select preset-select"
				value={isKnownPreset ? pattern.presetId : 'custom'}
				onchange={(e) => {
					const val = (e.currentTarget as HTMLSelectElement).value;
					if (val !== 'custom') handlePresetSelect(val);
				}}
				aria-label="Factory Preset"
			>
				{#if !isKnownPreset}
					<option value="custom">Custom: {pattern.name}</option>
				{/if}
				{#each GROOVEBOX_PRESETS as pr (pr.presetId)}
					<option value={pr.presetId}>{pr.name}</option>
				{/each}
			</select>

			<button type="button" class="hw-btn hide-sm" onclick={handleMutate} title="Euclidean Mutate">🎲 Mut</button>

			<div class="bank-group" role="group" aria-label="Pattern Bank">
				<button
					type="button"
					class="tiny-btn bank-pill {activeBank === 0 ? 'is-edit-bank' : ''} {isPlaying && playingBankState === 0 ? 'is-playing-bank' : ''} {queuedBankState === 0 ? 'is-queued-bank' : ''}"
					use:registerBankBtn={0}
					onclick={() => handleBankTap(0)}
					title={isPlaying && cueMode === 'live' ? 'Peek Bank A (use Launch to switch live)' : 'Select Bank A'}
				>
					A
				</button>
				<button
					type="button"
					class="tiny-btn bank-pill {activeBank === 1 ? 'is-edit-bank' : ''} {isPlaying && playingBankState === 1 ? 'is-playing-bank' : ''} {queuedBankState === 1 ? 'is-queued-bank' : ''}"
					use:registerBankBtn={1}
					onclick={() => handleBankTap(1)}
					title={isPlaying && cueMode === 'live' ? 'Peek Bank B (use Launch to switch live)' : 'Select Bank B'}
				>
					B
				</button>
				<button
					type="button"
					class="tiny-btn {pattern.chainMode === 'AB' ? 'chain-on' : ''}"
					onclick={() => handleChainMode(pattern.chainMode === 'AB' ? (activeBank === 0 ? 'A' : 'B') : 'AB')}
					title="Toggle A/B Chain"
				>
					A↔B
				</button>
				{#if isPlaying && cueMode === 'live'}
					<span class="peek-tag" title="Live mode peeks silently until you click Launch">PEEK</span>
					<button
						type="button"
						class="tiny-btn quant-btn"
						onclick={() => onQuantizeChange?.(bankQuantize === 'bar' ? 'step16' : 'bar')}
						title="Bank launch quantization"
					>
						{bankQuantize === 'bar' ? 'BAR' : '1/16'}
					</button>
					{#if activeBank !== playingBankState}
						<button
							type="button"
							class="tiny-btn launch-chip"
							onclick={handleLaunchEditedBank}
							title="Launch Bank {activeBank === 0 ? 'A' : 'B'} live"
						>
							▶ {activeBank === 0 ? 'A' : 'B'}
						</button>
					{/if}
				{/if}
			</div>

			{#if onOpenStudio}
				<button type="button" class="hw-btn studio-btn" onclick={onOpenStudio} title="Open full Synth Studio (8 patterns, Mixer, WAV/MIDI Export)">
					🎹 Studio
				</button>
			{/if}

			{#if cueMode === 'live'}
				<button type="button" class="hw-btn live-btn on" onclick={onStopLive} title="Stop Broadcasting">
					🔴 LIVE
				</button>
			{:else}
				<button
					type="button"
					class="hw-btn live-btn"
					onclick={onGoLive}
					title={isGuest ? 'Sign in with X to broadcast live to Club Neon' : canGoLive ? 'Broadcast PO-98 to Club Neon' : 'Enter Casino/Club to go live'}
				>
					{isGuest ? '🎧 CUE (Sign In)' : '📡 GO LIVE'}
				</button>
			{/if}

			<button
				type="button"
				class="hw-btn {showSlotsDrawer ? 'active' : ''}"
				onclick={() => (showSlotsDrawer = !showSlotsDrawer)}
				title="Save Slots & Share Code"
				aria-label="Save Slots and Share Code"
			>
				💾
			</button>

			<button type="button" class="hw-btn" onclick={onMinimize} title="Minimize to Live Bar (ESC)" aria-label="Minimize">▼</button>
			<button type="button" class="hw-btn close-x" onclick={onClose} title="Close PO-98" aria-label="Close">✕</button>
		</div>

		{#if showSlotsDrawer}
			<div class="slots-drawer">
				<div class="slots-list">
					{#each savedSlots as slot, idx (idx)}
						<div class="slot-chip">
							<span class="slot-lbl">S{idx + 1}{slot ? ` ${slot.bpm}` : ''}</span>
							<button type="button" class="tiny-btn" onclick={() => handleSaveSlot(idx)}>Save</button>
							<button type="button" class="tiny-btn" disabled={!slot} onclick={() => handleLoadSlot(idx)}>Load</button>
							{#if slot}
								<button type="button" class="tiny-btn" onclick={() => handleClearSlot(idx)} aria-label="Clear slot {idx + 1}">×</button>
							{/if}
						</div>
					{/each}
				</div>
				<div class="share-row">
					<button type="button" class="tiny-btn" onclick={handleCopyShare}>Copy Code</button>
					<input
						type="text"
						class="share-input"
						bind:value={shareInput}
						placeholder="Paste PO98:... code"
						aria-label="Pattern share code"
					/>
					<button type="button" class="tiny-btn" onclick={handleImportShare}>Import</button>
					<button type="button" class="tiny-btn" onclick={handleCopyAToB}>A→B</button>
					<button type="button" class="tiny-btn" onclick={handleClearBank}>Clr</button>
				</div>
			</div>
		{/if}

		<!-- Mobile sub-view toggle (only visible @ <= 640px) -->
		<div class="mobile-subbar">
			<div class="mobile-track-pills">
				{#each GROOVEBOX_TRACKS as tr (tr)}
					<button
						type="button"
						class="tr-pill {selectedTrack === tr ? 'sel' : ''} {isTrackMuted(pattern.muteMask, tr) ? 'muted' : ''}"
						style="--tr-color: {TRACK_META[tr].color};"
						onclick={() => (selectedTrack = tr)}
					>
						{TRACK_META[tr].label}
					</button>
				{/each}
			</div>
			<button
				type="button"
				class="hw-btn subview-btn"
				onclick={() => (mobileSubView = mobileSubView === 'steps' ? 'knobs' : 'steps')}
			>
				{mobileSubView === 'steps' ? 'KNOBS' : 'PADS'}
			</button>
		</div>

		<!-- Main Hardware Body -->
		<div class="po98-body">
			<!-- DESKTOP 6x16 STEP MATRIX -->
			<div class="desktop-matrix-wrap">
				<div class="step-ruler">
					<div class="ruler-spacer">
						<span class="dj-badge">@{activeDjUser || 'Auto-DJ'}</span>
					</div>
					{#each Array(GROOVEBOX_STEPS_PER_BANK) as _, col}
						<span class="ruler-num {col % 4 === 0 ? 'beat' : ''}">{col + 1}</span>
					{/each}
				</div>

				{#each GROOVEBOX_TRACKS as tr (tr)}
					{@const meta = TRACK_META[tr]}
					{@const muted = isTrackMuted(pattern.muteMask, tr)}
					<div class="matrix-row {selectedTrack === tr ? 'is-selected' : ''} {muted ? 'is-muted' : ''}">
						<div class="track-head">
							<button
								type="button"
								class="tr-name-btn"
								style="--tr-color: {meta.color};"
								onclick={() => {
									selectedTrack = tr;
									if (!isPlaying) onPreviewTrack?.(tr, tr === 'lead' ? 7 : 0);
								}}
							>
								{meta.label}
							</button>
							<button
								type="button"
								class="mute-btn {muted ? 'on' : ''}"
								onclick={() => handleToggleMute(tr)}
								title="Mute {meta.label}"
								aria-label="Mute {meta.label}"
							>
								M
							</button>
						</div>

						<div class="steps-line">
							{#each Array(GROOVEBOX_STEPS_PER_BANK) as _, col}
								{@const gIdx = bankOffset + col}
								{@const isDrum = GROOVEBOX_DRUM_TRACKS.includes(tr as GrooveboxDrumTrackId)}
								{@const drumVal = isDrum ? pattern.drums[tr as GrooveboxDrumTrackId][gIdx] : 0}
								{@const melStep = !isDrum ? pattern[tr as 'bass' | 'lead'][gIdx] : null}
								{@const isOn = isDrum ? drumVal > 0 : Boolean(melStep?.on)}
								{@const isAccent = isDrum ? drumVal === 2 : Boolean(melStep?.accent)}
								{@const isSlide = Boolean(melStep?.slide)}
								<button
									type="button"
									class="step-led {col % 4 === 0 ? 'beat-start' : ''} {isOn ? 'on' : ''} {isAccent ? 'accent' : ''} {isSlide ? 'slide' : ''} {selectedTrack === tr && selectedStep === col ? 'focused' : ''}"
									style="--tr-color: {meta.color};"
									use:registerDesktopStep={`${tr}_${col}`}
									use:wheelStep={{
										step: 1,
										shiftStep: currentScale.intervals.length,
										disabled: isDrum,
										onStep: (d) => {
											if (!isDrum) handleMelodicStepWheel(tr as 'bass' | 'lead', col, d);
										}
									}}
									onclick={() => handleStepTap(tr, col)}
									title={!isDrum ? 'Click to toggle • Scroll wheel: pitch (Shift octave)' : undefined}
									aria-label="{meta.label} step {col + 1}{isOn ? (isAccent ? ' accent' : ' active') : ''}"
								>
									{#if isOn && !isDrum && melStep}
										<span class="step-note">{melStep.degree}</span>
									{:else if isAccent}
										<span class="acc-pip"></span>
									{/if}
								</button>
							{/each}
						</div>
					</div>
				{/each}

				<!-- Inline Melodic / Bank Helper Strip -->
				<div class="mel-bar">
					{#if selectedMelodicTrack && selectedMelStepObj}
						<span class="mel-tag" style="color: {TRACK_META[selectedMelodicTrack].color};">
							{TRACK_META[selectedMelodicTrack].label} #{selectedStep + 1}
						</span>
						<span
							class="mel-note-name wheelable"
							title="Scroll wheel: ±1 scale degree (Shift octave)"
							use:wheelStep={{
								step: 1,
								shiftStep: currentScale.intervals.length,
								onStep: (d) => handleMelodicPitchDelta(d)
							}}
						>
							{scaleDegreeToNoteName(
								pattern.scaleId,
								selectedMelStepObj.degree,
								selectedMelodicTrack === 'lead' ? 1 : 0
							)}
						</span>
						<button type="button" class="tiny-btn" onclick={() => handleMelodicPitchDelta(-1)} aria-label="Pitch down">−</button>
						<button type="button" class="tiny-btn" onclick={() => handleMelodicPitchDelta(1)} aria-label="Pitch up">+</button>
						<button
							type="button"
							class="tiny-btn {selectedMelStepObj.accent ? 'on' : ''}"
							onclick={() => handleMelodicToggleFlag('accent')}
						>
							ACC
						</button>
						<button
							type="button"
							class="tiny-btn {selectedMelStepObj.slide ? 'on' : ''}"
							onclick={() => handleMelodicToggleFlag('slide')}
						>
							SLD
						</button>
					{:else}
						<span class="mel-hint">Tap BD/SD/HH/CP (off → hit → accent/OH) • Tap 303/FM for pitch, ACC & SLD</span>
					{/if}
				</div>
			</div>

			<!-- MOBILE 4x4 POCKET OPERATOR TOUCH GRID (<= 640px) -->
			<div class="mobile-po-grid {mobileSubView === 'steps' ? 'show' : ''}">
				<div class="po-pad-grid">
					{#each Array(GROOVEBOX_STEPS_PER_BANK) as _, col}
						{@const gIdx = bankOffset + col}
						{@const meta = TRACK_META[selectedTrack]}
						{@const isDrum = GROOVEBOX_DRUM_TRACKS.includes(selectedTrack as GrooveboxDrumTrackId)}
						{@const drumVal = isDrum ? pattern.drums[selectedTrack as GrooveboxDrumTrackId][gIdx] : 0}
						{@const melStep = !isDrum ? pattern[selectedTrack as 'bass' | 'lead'][gIdx] : null}
						{@const isOn = isDrum ? drumVal > 0 : Boolean(melStep?.on)}
						{@const isAccent = isDrum ? drumVal === 2 : Boolean(melStep?.accent)}
						<button
							type="button"
							class="po-touch-pad {col % 4 === 0 ? 'beat-start' : ''} {isOn ? 'on' : ''} {isAccent ? 'accent' : ''}"
							style="--tr-color: {meta.color};"
							use:registerMobileStep={col}
							onclick={() => handleStepTap(selectedTrack, col)}
							aria-label="{meta.label} pad {col + 1}"
						>
							<span class="po-pad-num">{col + 1}</span>
							{#if isOn && !isDrum && melStep}
								<span class="po-pad-sub">{scaleDegreeToNoteName(pattern.scaleId, melStep.degree, selectedTrack === 'lead' ? 1 : 0)}</span>
							{:else if isAccent}
								<span class="po-pad-sub">{selectedTrack === 'hh' ? 'OH' : 'ACC'}</span>
							{:else if isOn}
								<span class="po-pad-sub">●</span>
							{/if}
						</button>
					{/each}
				</div>
				{#if selectedMelodicTrack && selectedMelStepObj}
					<div class="mobile-mel-row">
						<span class="mel-note-name">
							#{selectedStep + 1}: {scaleDegreeToNoteName(pattern.scaleId, selectedMelStepObj.degree, selectedMelodicTrack === 'lead' ? 1 : 0)}
						</span>
						<button type="button" class="tiny-btn" onclick={() => handleMelodicPitchDelta(-1)}>−</button>
						<button type="button" class="tiny-btn" onclick={() => handleMelodicPitchDelta(1)}>+</button>
						<button type="button" class="tiny-btn {selectedMelStepObj.accent ? 'on' : ''}" onclick={() => handleMelodicToggleFlag('accent')}>ACC</button>
						<button type="button" class="tiny-btn {selectedMelStepObj.slide ? 'on' : ''}" onclick={() => handleMelodicToggleFlag('slide')}>SLD</button>
					</div>
				{/if}
			</div>

			<!-- RIGHT PANEL: KIT/SCALE, 4 ROTARY KNOBS & 4 PUNCH-IN FX -->
			<div class="controls-rail {mobileSubView === 'knobs' ? 'show-mobile' : ''}">
				<div class="selectors-row">
					<select
						class="hw-select"
						value={pattern.kit}
						onchange={(e) => handleKitChange((e.currentTarget as HTMLSelectElement).value as GrooveboxKitId)}
						aria-label="Synth Kit"
					>
						{#each GROOVEBOX_KITS as k (k.id)}
							<option value={k.id}>{k.label}</option>
						{/each}
					</select>
					<select
						class="hw-select"
						value={pattern.scaleId}
						onchange={(e) => handleScaleChange(Number((e.currentTarget as HTMLSelectElement).value) as GrooveboxScaleId)}
						aria-label="Musical Scale"
					>
						{#each GROOVEBOX_SCALES as sc (sc.id)}
							<option value={sc.id}>{sc.short}</option>
						{/each}
					</select>
				</div>

				<div class="knobs-row">
					{#each KNOB_META as km (km.key)}
						{@const val = pattern.knobs[km.key]}
						{@const ang = knobAngle(val)}
						<div class="knob-cell">
							<div
								class="rotary-knob"
								role="slider"
								tabindex="0"
								aria-label={km.label}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={val}
								style="--knob-color: {km.color};"
								onpointerdown={(e) => handleKnobPointerDown(e, km.key)}
								onpointermove={handleKnobPointerMove}
								onpointerup={handleKnobPointerUp}
								onpointercancel={handleKnobPointerUp}
								onlostpointercapture={handleKnobPointerUp}
								ondblclick={() => handleKnobDoubleClick(km.key)}
								onkeydown={(e) => handleKnobKeyDown(e, km.key)}
								use:wheelStep={{ step: 2, shiftStep: 10, onStep: (d) => handleKnobWheelDelta(km.key, d) }}
								title="{km.label}: drag, arrow keys, or scroll wheel (±2, Shift ±10)"
							>
								<svg viewBox="0 0 40 40" class="knob-svg" aria-hidden="true">
									<circle cx="20" cy="20" r="15" class="knob-ring" />
									<g transform="rotate({ang} 20 20)">
										<circle cx="20" cy="20" r="11" class="knob-cap" />
										<line x1="20" y1="20" x2="20" y2="8" stroke={km.color} stroke-width="2.5" stroke-linecap="round" />
									</g>
								</svg>
							</div>
							<span class="knob-lbl">{km.label}</span>
							<span class="knob-val">{val}</span>
						</div>
					{/each}
				</div>

				<div class="fx-pads-grid" aria-label="Hold Punch-In FX">
					{#each GROOVEBOX_PUNCH_FX as fx (fx.id)}
						<button
							type="button"
							class="fx-pad {activePunchFx === fx.id ? 'engaged' : ''}"
							style="--fx-color: {fx.color};"
							onpointerdown={(e) => handleFxDown(e, fx.id)}
							onpointerup={handleFxUp}
							onpointercancel={handleFxUp}
							onlostpointercapture={handleFxUp}
							title="Hold: {fx.label}"
						>
							{fx.short}
						</button>
					{/each}
				</div>
				<div class="scale-readout">{currentScale.name} • {pattern.kit.toUpperCase()}</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.po98-dock {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 44;
		background: linear-gradient(180deg, #171a26 0%, #0e1018 100%);
		border-top: 2px solid #475569;
		box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.72);
		color: #e2e8f0;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		padding: 5px 8px max(6px, env(safe-area-inset-bottom, 0px));
		display: flex;
		flex-direction: column;
		gap: 5px;
		box-sizing: border-box;
		user-select: none;
	}

	.po98-dock.is-live {
		border-top-color: #f43f5e;
		box-shadow: 0 -6px 26px rgba(244, 63, 94, 0.35);
	}

	.po98-dock.is-dock {
		height: 250px;
	}

	.po98-dock.is-mini {
		position: relative;
		left: auto;
		right: auto;
		bottom: auto;
		flex-shrink: 0;
		min-height: 44px;
		height: auto;
		padding: 4px 8px max(4px, env(safe-area-inset-bottom, 0px));
		justify-content: center;
	}

	/* Mini Performance Bar */
	.mini-bar {
		display: flex;
		align-items: center;
		gap: 6px;
		height: 32px;
		min-width: 0;
	}

	.mini-lcd {
		display: flex;
		align-items: center;
		gap: 6px;
		background: #070b12;
		border: 1px solid #334155;
		padding: 2px 7px;
		font-size: 10px;
		min-width: 0;
		flex: 0 1 190px;
	}

	.mini-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: #bae6fd;
		font-weight: 700;
	}

	.mini-bpm {
		color: #fbbf24;
		font-weight: 900;
	}

	.live-dot,
	.cue-dot {
		font-size: 9px;
		font-weight: 900;
		padding: 0 4px;
		border-radius: 2px;
	}
	.live-dot { background: #dc2626; color: #fff; }
	.cue-dot { background: #1e293b; color: #94a3b8; }

	.mini-fx-row {
		display: flex;
		gap: 4px;
		flex: 1 1 auto;
		min-width: 0;
	}

	.mini-actions {
		display: flex;
		gap: 4px;
		flex-shrink: 0;
	}

	/* Top Bar */
	.po98-topbar {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-wrap: nowrap;
		overflow-x: auto;
		scrollbar-width: none;
		flex-shrink: 0;
	}
	.po98-topbar::-webkit-scrollbar { display: none; }

	.mode-switcher {
		display: inline-flex;
		border: 1px solid #475569;
		background: #090b12;
		flex-shrink: 0;
	}

	.mode-tab {
		border: 0;
		background: transparent;
		color: #94a3b8;
		font-family: inherit;
		font-size: 10px;
		font-weight: 800;
		padding: 3px 7px;
		cursor: pointer;
		white-space: nowrap;
	}

	.mode-tab.active {
		background: #1e293b;
		color: #00e5ff;
	}

	.hw-btn,
	.tiny-btn,
	.hw-select {
		font-family: inherit;
		font-size: 10px;
		font-weight: 800;
		background: #1e2433;
		color: #e2e8f0;
		border: 1px solid #475569;
		border-radius: 2px;
		padding: 3px 7px;
		cursor: pointer;
		white-space: nowrap;
		flex-shrink: 0;
	}

	.tiny-btn {
		padding: 2px 5px;
		min-width: 22px;
	}

	.hw-btn:hover,
	.tiny-btn:hover {
		border-color: #94a3b8;
		background: #273046;
	}

	.hw-btn.active,
	.tiny-btn.on {
		background: #0e7490;
		border-color: #00e5ff;
		color: #ffffff;
	}

	.tiny-btn.chain-on {
		background: #4d7c0f;
		border-color: #a3e635;
		color: #f7fee7;
	}

	.bank-pill {
		position: relative;
	}
	.bank-pill.is-edit-bank {
		border-color: #00e5ff;
		box-shadow: inset 0 0 0 1px #00e5ff;
		color: #e0f2fe;
	}
	:global(.po98-dock .bank-pill.is-playing-bank) {
		background: #065f46;
		border-color: #34d399;
		color: #ecfdf5;
	}
	:global(.po98-dock .bank-pill.is-queued-bank) {
		animation: po98-blink-amber 0.45s steps(2, start) infinite;
		border-color: #fbbf24;
		color: #fef3c7;
	}
	@keyframes po98-blink-amber {
		to {
			background: #92400e;
		}
	}
	.peek-tag {
		font-size: 8px;
		font-weight: 900;
		color: #38bdf8;
		padding: 0 3px;
		letter-spacing: 0.4px;
	}
	.quant-btn {
		color: #fde047;
		border-color: #ca8a04;
		font-size: 9px;
	}
	.launch-chip {
		background: #b91c1c;
		border-color: #fca5a5;
		color: #fff;
		animation: po98-blink-amber 0.7s ease-in-out infinite alternate;
	}
	.studio-btn {
		background: #312e81;
		border-color: #818cf8;
		color: #e0e7ff;
	}
	.wheelable {
		cursor: ns-resize;
	}

	.play-btn.active {
		background: #be123c;
		border-color: #fb7185;
		color: #ffffff;
	}

	.live-btn.on {
		background: #b91c1c;
		border-color: #fca5a5;
		color: #ffffff;
	}

	.close-x {
		background: #334155;
		color: #f8fafc;
	}

	.bpm-box,
	.bank-group {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		background: #090c14;
		border: 1px solid #334155;
		padding: 1px 2px;
		flex-shrink: 0;
	}

	.bpm-val {
		min-width: 26px;
		text-align: center;
		color: #fbbf24;
		font-weight: 900;
		font-size: 11px;
	}

	.preset-select {
		max-width: 155px;
	}

	.hw-select {
		padding: 2px 4px;
		background: #0b0e18;
		color: #bae6fd;
	}

	/* Save Slots Drawer */
	.slots-drawer {
		background: #0a0d16;
		border: 1px solid #334155;
		padding: 4px 6px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex-shrink: 0;
	}

	.slots-list,
	.share-row {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-wrap: wrap;
	}

	.slot-chip {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		background: #141a29;
		border: 1px solid #334155;
		padding: 1px 4px;
		font-size: 9.5px;
	}

	.slot-lbl {
		color: #fbbf24;
		font-weight: 900;
	}

	.share-input {
		flex: 1 1 140px;
		min-width: 0;
		background: #06080f;
		color: #e2e8f0;
		border: 1px solid #475569;
		font-family: inherit;
		font-size: 10px;
		padding: 2px 5px;
	}

	/* Main Body */
	.po98-body {
		flex: 1 1 auto;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 224px;
		gap: 8px;
		align-items: stretch;
	}

	.desktop-matrix-wrap {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 3px;
		min-width: 0;
	}

	.step-ruler {
		display: grid;
		grid-template-columns: 58px repeat(16, minmax(0, 1fr));
		gap: 3px;
		align-items: center;
		font-size: 8.5px;
		color: #64748b;
	}

	.ruler-spacer {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dj-badge {
		color: #38bdf8;
		font-size: 8px;
		font-weight: 800;
	}

	.ruler-num {
		text-align: center;
		font-weight: 700;
	}
	.ruler-num.beat {
		color: #fbbf24;
		font-weight: 900;
	}

	.matrix-row {
		display: grid;
		grid-template-columns: 58px minmax(0, 1fr);
		gap: 4px;
		align-items: center;
	}

	.matrix-row.is-muted {
		opacity: 0.42;
	}

	.track-head {
		display: flex;
		align-items: center;
		gap: 2px;
	}

	.tr-name-btn {
		flex: 1;
		background: #0c101a;
		border: 1px solid #334155;
		border-left: 3px solid var(--tr-color);
		color: var(--tr-color);
		font-family: inherit;
		font-size: 9.5px;
		font-weight: 900;
		padding: 3px 2px;
		cursor: pointer;
	}

	.mute-btn {
		width: 17px;
		height: 22px;
		background: #141824;
		border: 1px solid #334155;
		color: #64748b;
		font-family: inherit;
		font-size: 8.5px;
		font-weight: 900;
		padding: 0;
		cursor: pointer;
	}

	.mute-btn.on {
		background: #7f1d1d;
		border-color: #f87171;
		color: #fff;
	}

	.steps-line {
		display: grid;
		grid-template-columns: repeat(16, minmax(0, 1fr));
		gap: 3px;
	}

	.step-led {
		position: relative;
		height: 22px;
		background: #1e2432;
		border: 1px solid #334155;
		border-radius: 2px;
		cursor: pointer;
		padding: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: #020617;
		font-family: inherit;
		font-size: 8.5px;
		font-weight: 900;
	}

	.step-led.beat-start {
		border-top: 2px solid #475569;
	}

	.step-led.on {
		background: color-mix(in srgb, var(--tr-color) 72%, #0b0d14);
		border-color: var(--tr-color);
		box-shadow: 0 0 6px color-mix(in srgb, var(--tr-color) 45%, transparent);
	}

	.step-led.on.accent {
		background: var(--tr-color);
		box-shadow: 0 0 9px var(--tr-color);
	}

	.step-led.slide::after {
		content: '';
		position: absolute;
		right: -3px;
		top: 50%;
		width: 4px;
		height: 2px;
		background: #fde047;
		transform: translateY(-50%);
		z-index: 2;
	}

	.step-led.focused {
		outline: 1px solid #ffffff;
		outline-offset: -2px;
	}

	/* Direct DOM playhead class toggled at rAF rate (zero Svelte re-renders!) */
	:global(.po98-dock .step-led.is-playhead),
	:global(.po98-dock .po-touch-pad.is-playhead) {
		box-shadow: inset 0 0 0 2px #fde047, 0 0 10px rgba(253, 224, 71, 0.75) !important;
	}

	.acc-pip {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: #0f172a;
	}

	.step-note {
		font-size: 8px;
		line-height: 1;
	}

	.mel-bar {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 2px 5px;
		background: #0b0e17;
		border: 1px solid #1e293b;
		min-height: 22px;
		font-size: 9.5px;
	}

	.mel-tag { font-weight: 900; }
	.mel-note-name {
		color: #fde047;
		font-weight: 900;
		min-width: 28px;
	}
	.mel-hint {
		color: #64748b;
		font-size: 9px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Right Controls Rail */
	.controls-rail {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 5px;
		background: #0d111a;
		border: 1px solid #334155;
		padding: 6px;
	}

	.selectors-row {
		display: grid;
		grid-template-columns: 1fr 56px;
		gap: 4px;
	}

	.knobs-row {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 3px;
		align-items: center;
	}

	.knob-cell {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
	}

	.rotary-knob {
		width: 40px;
		height: 40px;
		touch-action: none;
		cursor: ns-resize;
		outline: none;
	}

	.rotary-knob:focus-visible .knob-ring {
		stroke: #fde047;
		stroke-width: 2;
	}

	.knob-svg {
		width: 100%;
		height: 100%;
	}

	.knob-ring {
		fill: #090b12;
		stroke: #334155;
		stroke-width: 1.5;
	}

	.knob-cap {
		fill: #1e293b;
		stroke: #475569;
		stroke-width: 1;
	}

	.knob-lbl {
		font-size: 8px;
		font-weight: 800;
		color: #94a3b8;
	}

	.knob-val {
		font-size: 8.5px;
		color: #fde047;
		font-weight: 900;
	}

	.fx-pads-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 4px;
	}

	.fx-pad {
		background: #141926;
		border: 2px solid var(--fx-color);
		color: var(--fx-color);
		font-family: inherit;
		font-size: 10px;
		font-weight: 900;
		padding: 6px 4px;
		border-radius: 3px;
		cursor: pointer;
		touch-action: none;
	}

	.fx-pad.mini-fx {
		padding: 3px 6px;
		font-size: 9px;
		border-width: 1px;
		flex: 1 1 0;
		min-width: 36px;
	}

	.fx-pad.engaged {
		background: var(--fx-color);
		color: #020617;
		box-shadow: 0 0 12px var(--fx-color);
	}

	.scale-readout {
		text-align: center;
		font-size: 8px;
		color: #64748b;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Mobile Elements hidden on Desktop */
	.mobile-subbar,
	.mobile-po-grid {
		display: none;
	}

	/* Laptop height compaction (<= 650px container height) */
	@container mmo (max-height: 650px) {
		.po98-dock.is-dock {
			height: 218px;
		}
		.step-led {
			height: 18px;
		}
		.mute-btn {
			height: 18px;
		}
		.rotary-knob {
			width: 34px;
			height: 34px;
		}
		.fx-pad {
			padding: 4px 3px;
		}
	}

	/* Mobile Pocket Operator 4x4 Touch Grid (<= 640px container width) */
	@container mmo (max-width: 640px) {
		.po98-dock.is-dock {
			height: auto;
			max-height: 360px;
			overflow-y: auto;
		}
		.po98-topbar {
			flex-wrap: wrap;
			overflow-x: visible;
			gap: 4px;
		}
		.po98-topbar .hw-btn,
		.po98-topbar .tiny-btn {
			min-height: 34px;
		}
		.hide-sm {
			display: none;
		}
		.preset-select {
			max-width: 112px;
		}
		.mobile-subbar {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 5px;
		}
		.mobile-track-pills {
			display: flex;
			gap: 3px;
			flex: 1 1 auto;
			overflow-x: auto;
		}
		.tr-pill {
			flex: 1 0 38px;
			padding: 4px 2px;
			background: #0d111b;
			border: 1px solid #334155;
			color: var(--tr-color);
			font-family: inherit;
			font-size: 9.5px;
			font-weight: 900;
			cursor: pointer;
		}
		.tr-pill.sel {
			background: var(--tr-color);
			color: #020617;
		}
		.tr-pill.muted {
			opacity: 0.4;
		}
		.subview-btn {
			background: #312e81;
			border-color: #818cf8;
			color: #fff;
		}
		.po98-body {
			grid-template-columns: 1fr;
		}
		.desktop-matrix-wrap {
			display: none;
		}
		.mobile-po-grid.show {
			display: flex;
			flex-direction: column;
			gap: 5px;
		}
		.po-pad-grid {
			display: grid;
			grid-template-columns: repeat(4, 1fr);
			gap: 5px;
		}
		.po-touch-pad {
			min-height: 44px;
			background: #1a2030;
			border: 1px solid #334155;
			border-radius: 3px;
			color: #94a3b8;
			font-family: inherit;
			cursor: pointer;
			display: flex;
			flex-direction: column;
			align-items: center;
			justify-content: center;
			gap: 1px;
		}
		.po-touch-pad.beat-start {
			border-top: 2px solid #fbbf24;
		}
		.po-touch-pad.on {
			background: color-mix(in srgb, var(--tr-color) 70%, #090c14);
			border-color: var(--tr-color);
			color: #020617;
		}
		.po-touch-pad.accent {
			background: var(--tr-color);
			color: #020617;
		}
		.po-pad-num {
			font-size: 10px;
			font-weight: 900;
		}
		.po-pad-sub {
			font-size: 8.5px;
			font-weight: 800;
		}
		.mobile-mel-row {
			display: flex;
			align-items: center;
			gap: 5px;
			justify-content: center;
		}
		.controls-rail {
			display: none;
		}
		.controls-rail.show-mobile {
			display: flex;
		}
		.rotary-knob {
			width: 44px;
			height: 44px;
		}
		.fx-pad {
			min-height: 44px;
		}
	}
</style>
