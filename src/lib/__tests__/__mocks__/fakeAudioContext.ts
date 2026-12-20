// src/lib/__tests__/__mocks__/fakeAudioContext.ts
/**
 * S7 Minimal Fake BaseAudioContext for Node/Vitest DSP tests:
 * Tracks live node count, parameter automation events, and `onended` cleanup.
 */

import { vi } from 'vitest';

export interface FakeAudioParam {
	value: number;
	setValueAtTime: ReturnType<typeof vi.fn>;
	setTargetAtTime: ReturnType<typeof vi.fn>;
	cancelScheduledValues: ReturnType<typeof vi.fn>;
	linearRampToValueAtTime: ReturnType<typeof vi.fn>;
	exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
}

export interface FakeNode {
	kind: string;
	connected: boolean;
	stopped: boolean;
	onended: (() => void) | null;
	connect: ReturnType<typeof vi.fn>;
	disconnect: ReturnType<typeof vi.fn>;
	start: ReturnType<typeof vi.fn>;
	stop: ReturnType<typeof vi.fn>;
	type?: string;
	oversample?: string;
	curve?: Float32Array | null;
	buffer?: unknown;
	gain?: FakeAudioParam;
	frequency?: FakeAudioParam;
	Q?: FakeAudioParam;
	delayTime?: FakeAudioParam;
	pan?: FakeAudioParam;
}

export function createFakeNodeAudioContext(sampleRate = 48000) {
	const nodes: FakeNode[] = [];
	const createParam = (v = 0): FakeAudioParam => ({
		value: v,
		setValueAtTime: vi.fn(),
		setTargetAtTime: vi.fn(),
		cancelScheduledValues: vi.fn(),
		linearRampToValueAtTime: vi.fn(),
		exponentialRampToValueAtTime: vi.fn()
	});

	const makeNode = (kind: string, extra: Partial<FakeNode> = {}): FakeNode => {
		const n: FakeNode = {
			kind,
			connected: true,
			stopped: false,
			onended: null,
			connect: vi.fn(),
			disconnect: vi.fn(() => {
				n.connected = false;
			}),
			start: vi.fn(),
			stop: vi.fn(() => {
				n.stopped = true;
			}),
			...extra
		};
		nodes.push(n);
		return n;
	};

	const ctx = {
		state: 'running',
		currentTime: 0,
		sampleRate,
		destination: { kind: 'destination', connect: vi.fn(), disconnect: vi.fn() },
		createGain: vi.fn(() => makeNode('gain', { gain: createParam(1) })),
		createBiquadFilter: vi.fn(() =>
			makeNode('biquad', { type: 'lowpass', frequency: createParam(1000), Q: createParam(0.7), gain: createParam(0) })
		),
		createDelay: vi.fn(() => makeNode('delay', { delayTime: createParam(0.1) })),
		createOscillator: vi.fn(() =>
			makeNode('osc', { type: 'sine', frequency: createParam(440) })
		),
		createWaveShaper: vi.fn(() => makeNode('shaper', { oversample: 'none', curve: null })),
		createStereoPanner: vi.fn(() => makeNode('panner', { pan: createParam(0) })),
		createBufferSource: vi.fn(() => makeNode('bufsrc', { buffer: null })),
		createDynamicsCompressor: vi.fn(() =>
			makeNode('comp', {
				threshold: createParam(-16),
				knee: createParam(12),
				ratio: createParam(6),
				attack: createParam(0.003),
				release: createParam(0.12)
			} as Partial<FakeNode>)
		),
		createBuffer: vi.fn((channels: number, length: number, sr: number) => {
			const data = Array.from({ length: channels }, () => new Float32Array(length));
			return {
				numberOfChannels: channels,
				length,
				sampleRate: sr,
				duration: length / sr,
				getChannelData: (c: number) => data[c] ?? data[0],
				copyToChannel: (src: Float32Array, c: number) => {
					data[c]?.set(src.subarray(0, length));
				}
			};
		})
	};

	return {
		ctx: ctx as unknown as BaseAudioContext,
		nodes,
		getLiveCount: () => nodes.filter((n) => n.connected).length,
		flushEnded: () => {
			for (const n of nodes) {
				if (n.onended && (n.stopped || n.kind === 'bufsrc')) {
					const cb = n.onended;
					n.onended = null;
					cb();
				}
			}
		}
	};
}
