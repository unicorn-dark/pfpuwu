// src/lib/utils/wheelStep.ts
/**
 * Reusable non-passive Svelte action for precision mouse-wheel & trackpad stepping
 * on BPM readouts, melodic step cells, pitch controls, and rotary knobs.
 * - Uses `{ passive: false }` so `preventDefault()` blocks canvas zoom / page scroll.
 * - Ignores `ctrlKey` pinch-to-zoom gestures.
 * - Normalizes `deltaMode` and accumulates fine trackpad deltas into clean detents.
 */

export interface WheelStepOptions {
	step: number;
	shiftStep?: number;
	disabled?: boolean;
	thresholdPx?: number;
	maxTicksPerEvent?: number;
	onStep: (delta: number, event: WheelEvent) => void;
}

const DEFAULT_THRESHOLD_PX = 28;
const DEFAULT_MAX_TICKS = 4;

export function wheelStep(node: HTMLElement, initial: WheelStepOptions) {
	let opts = initial;
	let accumPx = 0;
	let lastTs = 0;

	function handler(e: WheelEvent) {
		if (opts.disabled || e.ctrlKey) return;
		const dominant = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
		if (!Number.isFinite(dominant) || dominant === 0) return;

		// Prevent canvas zoom / parent scroll whenever pointer is over a wheelable control
		e.preventDefault();
		e.stopPropagation();

		const now = e.timeStamp || Date.now();
		if (now - lastTs > 260) {
			accumPx = 0;
		}
		lastTs = now;

		const threshold = opts.thresholdPx ?? DEFAULT_THRESHOLD_PX;
		const scale =
			e.deltaMode === 1
				? threshold
				: e.deltaMode === 2
					? threshold * 4
					: 1;
		// Standard audio UI convention: wheel up (negative deltaY) increases value
		const deltaPx = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? -e.deltaY : e.deltaX) * scale;
		accumPx += deltaPx;

		if (Math.abs(accumPx) < threshold) return;

		const rawTicks = Math.trunc(accumPx / threshold);
		accumPx -= rawTicks * threshold;
		const maxTicks = opts.maxTicksPerEvent ?? DEFAULT_MAX_TICKS;
		const ticks = Math.max(-maxTicks, Math.min(maxTicks, rawTicks));
		if (ticks === 0) return;

		const unit = e.shiftKey && opts.shiftStep !== undefined ? opts.shiftStep : opts.step;
		opts.onStep(ticks * unit, e);
	}

	node.addEventListener('wheel', handler, { passive: false });

	return {
		update(next: WheelStepOptions) {
			opts = next;
		},
		destroy() {
			node.removeEventListener('wheel', handler);
		}
	};
}
