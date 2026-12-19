// src/lib/game/audio/casinoAudio.ts
// Procedural Web Audio API Casino Foley & Suspense Synthesizer
import { get } from 'svelte/store';
import { soundEnabled, soundVolume } from '$lib/utils/audio';
import { audioHub } from '$lib/game/audio/audioHub';

export class CasinoAudioEngine {
	private ctx: AudioContext | null = null;
	private master: GainNode | null = null;
	private whiteNoise: AudioBuffer | null = null;
	private localMuted = false;

	public setMuted(muted: boolean) {
		this.localMuted = muted;
	}

	public isMuted(): boolean {
		return this.localMuted || !get(soundEnabled);
	}

	private ensureAudio(): { ctx: AudioContext; out: GainNode } | null {
		if (typeof window === 'undefined' || this.isMuted()) return null;
		const shared = audioHub.getContext();
		if (!shared) return null;

		if (this.ctx !== shared) {
			this.ctx = shared;
			this.master = this.ctx.createGain();
			const vol = Math.min(1.0, Math.max(0.15, get(soundVolume) * 0.85));
			this.master.gain.setValueAtTime(vol, this.ctx.currentTime);
			const sfxBus = audioHub.sfxBus;
			this.master.connect(sfxBus || this.ctx.destination);

			const len = Math.floor(this.ctx.sampleRate * 1.2);
			this.whiteNoise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
			const data = this.whiteNoise.getChannelData(0);
			for (let i = 0; i < len; i++) {
				data[i] = Math.random() * 2 - 1;
			}
		}

		audioHub.unlock();

		if (this.master) {
			const vol = Math.min(1.0, Math.max(0.15, get(soundVolume) * 0.85));
			this.master.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.02);
		}

		return this.master ? { ctx: this.ctx, out: this.master } : null;
	}

	private noiseBurst(
		ctx: AudioContext,
		out: AudioNode,
		when: number,
		dur: number,
		filterType: BiquadFilterType,
		freq: number,
		q: number,
		gainPeak: number
	) {
		if (!this.whiteNoise) return;
		const src = ctx.createBufferSource();
		src.buffer = this.whiteNoise;
		const filter = ctx.createBiquadFilter();
		filter.type = filterType;
		filter.frequency.setValueAtTime(freq, when);
		filter.Q.setValueAtTime(q, when);

		const gain = ctx.createGain();
		gain.gain.setValueAtTime(0.0001, when);
		gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), when + Math.min(0.008, dur * 0.2));
		gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

		src.connect(filter);
		filter.connect(gain);
		gain.connect(out);
		src.start(when);
		src.stop(when + dur + 0.01);
	}

	private tone(
		ctx: AudioContext,
		out: AudioNode,
		when: number,
		dur: number,
		type: OscillatorType,
		fStart: number,
		fEnd: number,
		gainPeak: number
	) {
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = type;
		osc.frequency.setValueAtTime(Math.max(20, fStart), when);
		if (fEnd !== fStart) {
			osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), when + dur);
		}
		gain.gain.setValueAtTime(0.0001, when);
		gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), when + Math.min(0.01, dur * 0.25));
		gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
		osc.connect(gain);
		gain.connect(out);
		osc.start(when);
		osc.stop(when + dur + 0.015);
	}

	/** 1. Clay Poker Chip Click / Stack Slam */
	public playChipClack(count = 1) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const base = ctx.currentTime;
		const hits = Math.max(1, Math.min(6, count));

		for (let i = 0; i < hits; i++) {
			const t = base + i * 0.028;
			const jitter = 1 + (Math.random() - 0.5) * 0.09;
			// Ceramic/clay high transient
			this.noiseBurst(ctx, out, t, 0.028, 'bandpass', 2850 * jitter, 4.2, 0.28);
			// Woody core clink
			this.tone(ctx, out, t, 0.036, 'triangle', 1420 * jitter, 980 * jitter, 0.14);
			this.tone(ctx, out, t, 0.02, 'sine', 3300 * jitter, 2700 * jitter, 0.07);
		}
	}

	/** 2a. Card Shoe Slide / Deal Swoosh */
	public playCardDeal() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.072, 'bandpass', 1900, 1.4, 0.22);
		this.tone(ctx, out, t + 0.018, 0.035, 'triangle', 340, 190, 0.06);
	}

	/** 2b. Crisp Card Flip Snap */
	public playCardFlip() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.045, 'highpass', 2400, 1.2, 0.24);
		this.tone(ctx, out, t + 0.008, 0.042, 'sine', 680, 320, 0.12);
	}

	/** 3a. Roulette Ivory Ball on Brass Fret Clack */
	public playRouletteBallTick(velocityNorm: number) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const v = Math.max(0.1, Math.min(1, velocityNorm));
		const t = ctx.currentTime;
		const pitch = 1750 + v * 1200;
		this.noiseBurst(ctx, out, t, 0.022, 'bandpass', pitch, 5.5, 0.12 + v * 0.16);
		this.tone(ctx, out, t, 0.025, 'triangle', 950 + v * 620, 620, 0.06 + v * 0.08);
	}

	/** 3b. Hollow Wood Pocket Settle Thud */
	public playRoulettePocketDrop() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.09, 'sine', 240, 95, 0.24);
		this.noiseBurst(ctx, out, t, 0.04, 'lowpass', 900, 1.0, 0.16);
		this.tone(ctx, out, t + 0.065, 0.045, 'triangle', 1200, 740, 0.08);
	}

	/** 4. Mechanical Chrome Slot Lever Ratchet */
	public playSlotLeverPull() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		for (let i = 0; i < 3; i++) {
			this.noiseBurst(ctx, out, t + i * 0.045, 0.024, 'bandpass', 2100 + i * 320, 4.0, 0.22);
			this.tone(ctx, out, t + i * 0.045, 0.03, 'square', 280 + i * 70, 160, 0.07);
		}
		this.tone(ctx, out, t + 0.15, 0.11, 'sine', 165, 82, 0.2);
	}

	/** 5. Mechanical Slot Reel Spin Detent Tick */
	public playSlotReelTick(pitch = 380) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.02, 'triangle', pitch, pitch * 0.72, 0.065);
		this.noiseBurst(ctx, out, t, 0.015, 'bandpass', 1800, 3.0, 0.055);
	}

	/** 6. Weighty Staggered Slot Reel Lock Clunk */
	public playSlotReelLock(reelIndex: 0 | 1 | 2) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const rootFreqs = [392, 493.88, 587.33]; // G4, B4, D5
		this.tone(ctx, out, t, 0.095, 'sine', 185, 58, 0.34);
		this.noiseBurst(ctx, out, t, 0.045, 'lowpass', 1100, 1.2, 0.24);
		this.tone(ctx, out, t + 0.01, 0.14, 'triangle', rootFreqs[reelIndex], rootFreqs[reelIndex] * 1.01, 0.14);
	}

	/** 7. Golden Slots Near-Miss Suspense Riser & Heartbeat */
	public playNearMissSuspense() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const dur = 1.1;

		// Dual rising tension oscillators
		this.tone(ctx, out, t, dur, 'sawtooth', 260, 780, 0.075);
		this.tone(ctx, out, t, dur, 'triangle', 520, 1180, 0.06);

		// Rapid escalating heart-pulse
		const beatOffsets = [0.0, 0.26, 0.48, 0.68, 0.85, 0.99];
		for (const off of beatOffsets) {
			this.tone(ctx, out, t + off, 0.09, 'sine', 96, 44, 0.24);
		}
	}

	/** 8. Rocket Crash Ignition Rumble */
	public playRocketIgnition() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.36, 'sawtooth', 75, 190, 0.16);
		this.noiseBurst(ctx, out, t, 0.38, 'lowpass', 720, 0.9, 0.26);
		this.tone(ctx, out, t + 0.06, 0.22, 'triangle', 320, 640, 0.12);
	}

	/** 9. Escalating Rocket Climb Telemetry + Heartbeat >= 2x */
	public playRocketClimbPulse(mult: number) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const clamped = Math.min(18, Math.max(1, mult));
		const pitch = 290 + Math.log2(clamped) * 230;
		this.tone(ctx, out, t, 0.085, 'sine', pitch, pitch * 1.16, 0.11);
		this.tone(ctx, out, t, 0.06, 'triangle', pitch * 1.5, pitch * 1.55, 0.045);

		if (mult >= 2.0) {
			const intensity = Math.min(0.28, 0.14 + (mult - 2) * 0.02);
			this.tone(ctx, out, t, 0.09, 'sine', 92, 42, intensity);
		}
	}

	/** 10. Rocket Crash Explosion (Sub-bass + Noise + Shrapnel) */
	public playRocketExplosion() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		// Deep sub-bass drop
		this.tone(ctx, out, t, 0.62, 'sine', 115, 24, 0.5);
		this.tone(ctx, out, t, 0.38, 'sawtooth', 88, 28, 0.25);
		// Detonation roar
		this.noiseBurst(ctx, out, t, 0.65, 'lowpass', 1450, 0.7, 0.44);
		// Debris crackles
		for (let i = 0; i < 4; i++) {
			this.noiseBurst(ctx, out, t + 0.08 + i * 0.075, 0.055, 'bandpass', 2400 - i * 320, 2.5, 0.16);
		}
	}

	/** 11. Cyber Mines Subtle Sonar Hover Ping */
	public playMinesHover() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.045, 'sine', 1240, 1480, 0.032);
	}

	/** 12. Cyber Mines 110ms Anticipation Lock Pulse */
	public playMinesAnticipate() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.09, 'sine', 170, 120, 0.16);
		this.noiseBurst(ctx, out, t, 0.04, 'bandpass', 1600, 3.0, 0.08);
	}

	/** 13. Cyber Mines Ascending Pentatonic Crystal Gem Chime */
	public playMinesGem(streak: number) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const scale = [
			523.25, 587.33, 659.25, 783.99, 880.0,
			1046.5, 1174.66, 1318.51, 1567.98, 1760.0,
			2093.0, 2349.32
		];
		const idx = Math.max(0, Math.min(scale.length - 1, streak - 1));
		const root = scale[idx];
		this.tone(ctx, out, t, 0.22, 'sine', root, root * 1.005, 0.18);
		this.tone(ctx, out, t + 0.035, 0.24, 'triangle', root * 1.5, root * 1.5, 0.1);
		this.tone(ctx, out, t + 0.06, 0.18, 'sine', root * 2, root * 2, 0.06);
	}

	/** 14. Cyber Mines Detonation Blast */
	public playMinesBlast() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.5, 'sine', 120, 26, 0.45);
		this.tone(ctx, out, t, 0.28, 'sawtooth', 95, 32, 0.22);
		this.noiseBurst(ctx, out, t, 0.48, 'lowpass', 1200, 0.8, 0.38);
	}

	/** 15. Craps Dice Multi-Bounce Wood-Rail Clatter */
	public playDiceThrow() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const base = ctx.currentTime;
		const bounces = [0, 0.065, 0.135, 0.22, 0.31];
		bounces.forEach((off, idx) => {
			const amp = Math.max(0.06, 0.26 - idx * 0.045);
			const f = 1400 + (idx % 2 === 0 ? 320 : -140) + Math.random() * 180;
			this.noiseBurst(ctx, out, base + off, 0.025, 'bandpass', f, 3.8, amp);
			this.tone(ctx, out, base + off, 0.03, 'triangle', f * 0.55, f * 0.4, amp * 0.55);
		});
	}

	/** 16. Cashout Vault Bell & Register Chime */
	public playCashoutChime() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.18, 'triangle', 987.77, 987.77, 0.2); // B5
		this.tone(ctx, out, t + 0.09, 0.32, 'sine', 1318.51, 1318.51, 0.22); // E6
		this.tone(ctx, out, t + 0.14, 0.22, 'sine', 2637.02, 2637.02, 0.08);
	}

	/** 17. Tiered Vegas Win Fanfare + Cascading Coin Shower */
	public playWinFanfare(tier: 'small' | 'big' | 'jackpot' = 'big') {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;

		const notes =
			tier === 'small'
				? [523.25, 659.25, 783.99]
				: tier === 'big'
					? [523.25, 659.25, 783.99, 1046.5, 1318.51]
					: [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093.0];

		notes.forEach((f, idx) => {
			const at = t + idx * 0.07;
			const hold = idx === notes.length - 1 ? 0.45 : 0.18;
			this.tone(ctx, out, at, hold, 'triangle', f, f, 0.17);
			this.tone(ctx, out, at, hold, 'sine', f * 2, f * 2, 0.06);
		});

		const coinCount = tier === 'small' ? 3 : tier === 'big' ? 8 : 16;
		const coinStart = t + notes.length * 0.06;
		for (let i = 0; i < coinCount; i++) {
			const at = coinStart + i * 0.052 + Math.random() * 0.015;
			const cf = 2400 + (i % 4) * 380 + Math.random() * 220;
			this.tone(ctx, out, at, 0.08, 'sine', cf, cf * 1.03, 0.09);
			this.noiseBurst(ctx, out, at, 0.018, 'highpass', 3600, 2.0, 0.06);
		}
	}

	/** 18. Muffled Velvet Loss Thud */
	public playLossThud() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.18, 'sine', 160, 72, 0.22);
		this.tone(ctx, out, t + 0.08, 0.22, 'triangle', 120, 64, 0.12);
	}

	/** 19. Samurai Revolver: Metallic Cylinder Spin Ratchet */
	public playRevolverSpin() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const base = ctx.currentTime;
		let offset = 0;
		for (let i = 0; i < 8; i++) {
			const pitch = 2100 + (i % 2) * 350 - i * 45;
			this.noiseBurst(ctx, out, base + offset, 0.022, 'bandpass', pitch, 5.5, 0.22 - i * 0.015);
			this.tone(ctx, out, base + offset, 0.024, 'triangle', 760 - i * 30, 420, 0.08);
			offset += 0.032 + i * 0.008;
		}
	}

	/** 20. Samurai Revolver: Chilling Dry-Fire Metallic Hammer Click */
	public playRevolverDryFire() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.025, 'highpass', 3200, 3.0, 0.28);
		this.tone(ctx, out, t, 0.032, 'triangle', 1850, 820, 0.16);
		this.tone(ctx, out, t + 0.025, 0.04, 'sine', 540, 260, 0.09);
	}

	/** 21. Samurai Revolver: Heavy Gunpowder Live Shot Blast */
	public playRevolverBlast() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		// Punchy supersonic crack
		this.noiseBurst(ctx, out, t, 0.055, 'highpass', 1800, 0.9, 0.52);
		// Deep gunpowder boom & sub-drop
		this.tone(ctx, out, t, 0.45, 'sine', 140, 26, 0.55);
		this.tone(ctx, out, t, 0.24, 'sawtooth', 105, 34, 0.28);
		this.noiseBurst(ctx, out, t + 0.01, 0.42, 'lowpass', 1350, 0.7, 0.44);
	}

	/** 22. Samurai Dojo Relic Chime (Peek / Spin / Sake) */
	public playRevolverRelic() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.22, 'sine', 880, 880, 0.15);
		this.tone(ctx, out, t + 0.06, 0.28, 'triangle', 1318.51, 1318.51, 0.12);
	}

	/** 23. Speed Gomoku: Crisp Wooden Goban Stone Clack */
	public playGomokuStone() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const jitter = 1 + (Math.random() - 0.5) * 0.08;
		this.noiseBurst(ctx, out, t, 0.024, 'bandpass', 2400 * jitter, 4.0, 0.26);
		this.tone(ctx, out, t, 0.055, 'sine', 380 * jitter, 145 * jitter, 0.22);
		this.tone(ctx, out, t, 0.025, 'triangle', 1480 * jitter, 920 * jitter, 0.12);
	}

	/** 24. Koi Derby Start Gong & Water Splash */
	public playDerbyGong() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.tone(ctx, out, t, 0.75, 'triangle', 220, 214, 0.24);
		this.tone(ctx, out, t, 0.65, 'sine', 440, 434, 0.14);
		this.tone(ctx, out, t, 0.5, 'sine', 659.25, 650, 0.08);
	}

	public playKoiSplash() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.14, 'bandpass', 1100, 1.5, 0.18);
		this.tone(ctx, out, t + 0.02, 0.09, 'sine', 420, 680, 0.08);
	}

	/** 25. Sky Wish Lantern Koto / Chime Arpeggio */
	public playLanternRelease(tier: 'paper' | 'gold' | 'aurora' = 'paper') {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const scale =
			tier === 'aurora'
				? [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98]
				: tier === 'gold'
					? [523.25, 659.25, 783.99, 1046.5]
					: [523.25, 659.25, 783.99];
		scale.forEach((f, idx) => {
			this.tone(ctx, out, t + idx * 0.085, 0.34, 'sine', f, f * 1.004, 0.14);
			this.tone(ctx, out, t + idx * 0.085, 0.24, 'triangle', f * 2, f * 2, 0.04);
		});
	}

	/** 26. Shotgun Slide Pump ("CHICK-CHACK") */
	public playShotgunPump() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.032, 'bandpass', 2400, 4.2, 0.28);
		this.tone(ctx, out, t, 0.03, 'triangle', 680, 410, 0.12);
		this.noiseBurst(ctx, out, t + 0.115, 0.036, 'bandpass', 2800, 4.5, 0.32);
		this.tone(ctx, out, t + 0.115, 0.035, 'triangle', 840, 490, 0.14);
	}

	/** 27. First-Person Iron-Sight Aim Lock Click */
	public playAimLock() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.014, 'highpass', 3800, 3.0, 0.08);
		this.tone(ctx, out, t, 0.022, 'sine', 1400, 900, 0.05);
	}

	/** 28. Heartbeat Lub-Dub Thump (trigger squeeze & Sudden Death tension) */
	public playHeartbeatThump(intensity = 1) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const gain = Math.max(0.5, Math.min(1.5, intensity)) * 0.24;
		this.tone(ctx, out, t, 0.14, 'sine', 62, 36, gain);
		this.tone(ctx, out, t + 0.17, 0.16, 'sine', 56, 32, gain * 0.78);
	}

	/** 29. Crisp Hammer Cock (twin metallic sear clicks) */
	public playHammerCock() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.018, 'highpass', 2200, 4.0, 0.16);
		this.tone(ctx, out, t, 0.018, 'triangle', 1200, 820, 0.08);
		this.noiseBurst(ctx, out, t + 0.042, 0.024, 'highpass', 3100, 4.5, 0.2);
		this.tone(ctx, out, t + 0.042, 0.022, 'triangle', 1550, 980, 0.09);
	}

	/** 30. Sawed-Off Barrel Rasp + Steel Snap */
	public playSawBarrel() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		this.noiseBurst(ctx, out, t, 0.09, 'bandpass', 950, 3.0, 0.22);
		this.noiseBurst(ctx, out, t + 0.08, 0.11, 'bandpass', 1800, 3.5, 0.24);
		this.tone(ctx, out, t + 0.18, 0.09, 'sawtooth', 240, 75, 0.18);
		this.noiseBurst(ctx, out, t + 0.18, 0.04, 'highpass', 2800, 2.5, 0.2);
	}

	/** 31. Handcuffs Metallic Ratchet Lock */
	public playCuffsLock() {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		const freqs = [1650, 1900, 2150];
		freqs.forEach((f, idx) => {
			const at = t + idx * 0.036;
			this.noiseBurst(ctx, out, at, 0.022, 'bandpass', f, 5.0, 0.18);
			this.tone(ctx, out, at, 0.025, 'square', f * 0.55, f * 0.4, 0.05);
		});
	}

	/** 32. Staggered Brass/Plastic Shell Drop Clink */
	public playShellDrop(isLive: boolean) {
		const audio = this.ensureAudio();
		if (!audio) return;
		const { ctx, out } = audio;
		const t = ctx.currentTime;
		if (isLive) {
			this.tone(ctx, out, t, 0.06, 'triangle', 740, 520, 0.11);
			this.tone(ctx, out, t, 0.045, 'sine', 1480, 1180, 0.06);
		} else {
			this.tone(ctx, out, t, 0.055, 'triangle', 1120, 860, 0.09);
			this.tone(ctx, out, t, 0.04, 'sine', 2240, 1780, 0.05);
		}
	}
}

export const casinoAudio = new CasinoAudioEngine();
