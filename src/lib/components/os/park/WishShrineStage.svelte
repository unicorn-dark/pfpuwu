<script lang="ts">
	import { getContext } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		formatLanternTimeRemaining,
		type LanternColor,
		type LanternTier,
		type WishLanternRecord
	} from '$lib/game/economy/worldEconomy';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';

	interface Props {
		wishLanterns: WishLanternRecord[];
		fireflyJarCount: number;
		myUsername: string;
		chips: number;
		isReleasing: boolean;
		paperCooldownRemainingSec: number;
		onReleaseWish: (wish: string, color: LanternColor, tier: LanternTier) => void;
		onGlowLantern: (lanternId: string) => void;
		onTipLanternAuthor: (lantern: WishLanternRecord, amount: number) => void;
		onOpenFireflyHunt: () => void;
	}

	let {
		wishLanterns,
		fireflyJarCount,
		myUsername,
		chips,
		isReleasing,
		paperCooldownRemainingSec,
		onReleaseWish,
		onGlowLantern,
		onTipLanternAuthor,
		onOpenFireflyHunt
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	let wishText = $state('');
	let selectedColor = $state<LanternColor>('sakura');
	let selectedTier = $state<LanternTier>('paper');

	const COLORS: Array<{ id: LanternColor; hex: string; label: string }> = [
		{ id: 'sakura', hex: '#ffb7c5', label: 'Sakura' },
		{ id: 'gold', hex: '#ffd166', label: 'Imperial Gold' },
		{ id: 'cyan', hex: '#00e5ff', label: 'Neon Cyan' },
		{ id: 'emerald', hex: '#4ade80', label: 'Jade' },
		{ id: 'violet', hex: '#c084fc', label: 'Twilight' }
	];

	const cleanMe = $derived(myUsername.replace(/^@/, '').toLowerCase());
	const paperBlockedByCooldown = $derived(
		selectedTier === 'paper' && paperCooldownRemainingSec > 0 && fireflyJarCount <= 0
	);

	function submitWish() {
		const trimmed = wishText.trim();
		if (!trimmed || isReleasing || paperBlockedByCooldown) return;
		const cost = selectedTier === 'aurora' ? 1000 : selectedTier === 'gold' ? 250 : 0;
		if (cost > 0 && chips < cost) return;
		casinoAudio.playLanternRelease(selectedTier);
		fx?.triggerSakuraPetals(selectedTier === 'aurora' ? 48 : selectedTier === 'gold' ? 26 : 14);
		if (selectedTier === 'aurora') {
			fx?.triggerWinFx('jackpot', 0, '🌸 AURORA LANTERN RELEASED!');
		}
		onReleaseWish(trimmed, selectedColor, selectedTier);
		wishText = '';
	}
</script>

<div class="wish-stage">
	<!-- Compact Compose Shrine Box -->
	<div class="compose-panel">
		<div class="tier-row">
			<button
				type="button"
				class="tier-btn {selectedTier === 'paper' ? 'active' : ''}"
				onclick={() => {
					casinoAudio.playChipClack(1);
					selectedTier = 'paper';
				}}
			>
				<span>🏮 Paper Wish</span>
				<strong>{fireflyJarCount > 0 ? '✨ 1 Firefly' : 'FREE'}</strong>
			</button>

			<button
				type="button"
				class="tier-btn gold {selectedTier === 'gold' ? 'active' : ''}"
				onclick={() => {
					casinoAudio.playChipClack(1);
					selectedTier = 'gold';
					selectedColor = 'gold';
				}}
			>
				<span>✨ Gold Imperial</span>
				<strong>250 $UWU</strong>
			</button>

			<button
				type="button"
				class="tier-btn aurora {selectedTier === 'aurora' ? 'active' : ''}"
				onclick={() => {
					casinoAudio.playChipClack(1);
					selectedTier = 'aurora';
					selectedColor = 'sakura';
				}}
			>
				<span>🌸 Park Aurora</span>
				<strong>1,000 $UWU</strong>
			</button>

			<div class="color-dots" title="Lantern Glow">
				{#each COLORS as c}
					<button
						type="button"
						class="c-dot {selectedColor === c.id ? 'selected' : ''}"
						style="background: {c.hex};"
						aria-label={c.label}
						onclick={() => (selectedColor = c.id)}
					></button>
				{/each}
			</div>

			{#if paperCooldownRemainingSec > 0 && fireflyJarCount <= 0}
				<button
					type="button"
					class="hunt-skip-btn"
					title="Catch a firefly to skip the free cooldown"
					onclick={onOpenFireflyHunt}
				>
					🦋 {Math.ceil(paperCooldownRemainingSec / 60)}m / Hunt
				</button>
			{/if}
		</div>

		<div class="input-row">
			<input
				type="text"
				class="wish-input"
				placeholder={selectedTier === 'aurora'
					? 'Broadcast a 24h wish across the entire park & casino (1,000 $UWU)...'
					: selectedTier === 'gold'
						? 'Pin a Golden Imperial wish at the top for 24h (250 $UWU)...'
						: 'Leave a 24h wish or message under your @handle...'}
				bind:value={wishText}
				maxlength="120"
				onkeydown={(e) => {
					if (e.key === 'Enter') submitWish();
				}}
			/>
			<button
				type="button"
				class="release-btn tier-{selectedTier}"
				disabled={isReleasing || !wishText.trim() || paperBlockedByCooldown}
				onclick={submitWish}
			>
				{#if paperBlockedByCooldown}
					⏳ {Math.ceil(paperCooldownRemainingSec / 60)}m Cooldown
				{:else if isReleasing}
					Lighting...
				{:else}
					🏮 Release Wish
				{/if}
			</button>
		</div>
	</div>

	<!-- 24h Sky Wish Wall (Two-Column Sunken Night Sky Grid) -->
	<div class="wish-feed-frame">
		<div class="feed-topbar">
			<span>🌌 24-HOUR NIGHT SKY LANTERNS ({wishLanterns.length})</span>
			<span>Gold &amp; Aurora wishes stay pinned at the top</span>
		</div>

		<div class="wish-grid">
			{#if wishLanterns.length === 0}
				<div class="empty-sky">
					The night sky is clear — light the first lantern above!
				</div>
			{:else}
				{#each wishLanterns as lantern (lantern.id)}
					{@const col = COLORS.find((c) => c.id === lantern.color)?.hex || '#ffd166'}
					{@const hasLiked = lantern.likes.some((u) => u.toLowerCase() === cleanMe)}
					{@const tier = lantern.tier || 'paper'}
					{@const isMine = lantern.username.toLowerCase() === cleanMe}
					<div class="wish-card tier-{tier}" style="--glow-col: {col};">
						<div class="wc-head">
							<span class="wc-author">
								{tier === 'aurora' ? '🌸' : tier === 'gold' ? '✨' : '🏮'}
								<strong>@{lantern.username}</strong>
								{#if tier !== 'paper'}
									<small class="tier-pill">{tier === 'aurora' ? 'AURORA' : 'GOLD'}</small>
								{/if}
							</span>
							<span class="wc-ttl">⏳ {formatLanternTimeRemaining(lantern.expires_at)}</span>
						</div>

						<p class="wc-text">"{lantern.wish}"</p>

						<div class="wc-foot">
							<button
								type="button"
								class="wc-btn {hasLiked ? 'liked' : ''}"
								onclick={() => {
									casinoAudio.playLanternRelease('paper');
									onGlowLantern(lantern.id);
								}}
							>
								✨ Glow {lantern.likes.length > 0 ? `(${lantern.likes.length})` : ''}
							</button>

							{#if !isMine}
								<button
									type="button"
									class="wc-btn tip"
									disabled={chips < 100}
									title="Send 100 $UWU directly to @{lantern.username}"
									onclick={() => {
										casinoAudio.playChipClack(2);
										fx?.triggerSakuraPetals(12);
										onTipLanternAuthor(lantern, 100);
									}}
								>
									🪙 Tip 100
								</button>
							{/if}

							{#if (lantern.tips_total || 0) > 0}
								<span class="tips-earned">🪙 {lantern.tips_total?.toLocaleString()}</span>
							{/if}
						</div>
					</div>
				{/each}
			{/if}
		</div>
	</div>
</div>

<style>
	.wish-stage {
		display: flex;
		flex-direction: column;
		gap: 6px;
		height: 332px;
	}

	.compose-panel {
		background: #d4d0c8;
		border: 2px groove #ffffff;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 5px;
		flex-shrink: 0;
	}

	.tier-row {
		display: flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}

	.tier-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 7px;
		background: #d4d0c8;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		color: #000000;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: bold;
		cursor: pointer;
	}

	.tier-btn strong {
		font-size: 9.5px;
		color: #1e3a8a;
	}

	.tier-btn.active {
		background: #000080;
		color: #ffffff;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
	}

	.tier-btn.active strong {
		color: #ffff00;
	}

	.tier-btn.gold.active {
		background: #78350f;
		color: #fef08a;
	}

	.tier-btn.aurora.active {
		background: #831843;
		color: #fbcfe8;
	}

	.color-dots {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
		background: #060b19;
		padding: 3px 6px;
		border-top: 1px solid #404040;
		border-left: 1px solid #404040;
		border-right: 1px solid #ffffff;
		border-bottom: 1px solid #ffffff;
	}

	.c-dot {
		width: 12px;
		height: 12px;
		border: 1px solid rgba(255, 255, 255, 0.45);
		cursor: pointer;
		padding: 0;
	}

	.c-dot.selected {
		outline: 2px solid #ffffff;
		transform: scale(1.15);
	}

	.hunt-skip-btn {
		background: #14532d;
		color: #ccff66;
		border-top: 2px solid #86efac;
		border-left: 2px solid #86efac;
		border-right: 2px solid #052e16;
		border-bottom: 2px solid #052e16;
		font-family: inherit;
		font-size: 10px;
		font-weight: bold;
		padding: 3px 6px;
		cursor: pointer;
	}

	.input-row {
		display: flex;
		gap: 5px;
	}

	.wish-input {
		flex: 1;
		background: #ffffff;
		color: #000000;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 4px 7px;
		font-family: inherit;
		font-size: 11.5px;
	}

	.release-btn {
		padding: 4px 12px;
		background: #16a34a;
		color: #ffffff;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 11px;
		font-weight: 900;
		cursor: pointer;
		white-space: nowrap;
	}

	.release-btn.tier-gold {
		background: #ca8a04;
		color: #111827;
	}

	.release-btn.tier-aurora {
		background: #be185d;
		color: #ffffff;
	}

	.release-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.wish-feed-frame {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: linear-gradient(180deg, #070818 0%, #0d0822 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 6px;
		gap: 6px;
	}

	.feed-topbar {
		display: flex;
		justify-content: space-between;
		font-size: 9.5px;
		font-weight: 900;
		color: #ffb7c5;
		border-bottom: 1px solid rgba(255, 183, 197, 0.22);
		padding-bottom: 3px;
		flex-shrink: 0;
	}

	.feed-topbar span:last-child {
		color: #94a3b8;
		font-weight: 700;
	}

	.wish-grid {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 6px;
		align-content: start;
	}

	.empty-sky {
		grid-column: 1 / -1;
		text-align: center;
		padding: 40px 12px;
		color: #94a3b8;
		font-size: 11.5px;
	}

	.wish-card {
		background: rgba(15, 20, 42, 0.85);
		border: 1px solid color-mix(in srgb, var(--glow-col) 55%, transparent);
		box-shadow: inset 0 0 12px color-mix(in srgb, var(--glow-col) 14%, transparent);
		padding: 6px 8px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.wish-card.tier-gold {
		border: 1.5px solid #ffd700;
		background: linear-gradient(135deg, rgba(66, 32, 6, 0.72), rgba(20, 16, 36, 0.92));
	}

	.wish-card.tier-aurora {
		border: 1.5px solid #ff85a2;
		background: linear-gradient(135deg, rgba(131, 24, 67, 0.65), rgba(30, 16, 56, 0.92));
	}

	.wc-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 10px;
		color: var(--glow-col);
	}

	.tier-pill {
		background: #ffd700;
		color: #111827;
		font-size: 8px;
		font-weight: 900;
		padding: 0 4px;
		margin-left: 4px;
	}

	.tier-aurora .tier-pill {
		background: #ff85a2;
	}

	.wc-ttl {
		font-size: 9px;
		color: #94a3b8;
	}

	.wc-text {
		margin: 0;
		font-size: 11px;
		line-height: 1.3;
		color: #f8fafc;
		word-break: break-word;
	}

	.wc-foot {
		display: flex;
		align-items: center;
		gap: 5px;
		margin-top: 2px;
	}

	.wc-btn {
		background: #1e293b;
		border: 1px solid #475569;
		color: #e2e8f0;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: bold;
		padding: 2px 6px;
		cursor: pointer;
	}

	.wc-btn.liked {
		background: rgba(255, 183, 197, 0.2);
		border-color: #ffb7c5;
		color: #ffb7c5;
	}

	.wc-btn.tip {
		background: rgba(234, 179, 8, 0.16);
		border-color: #eab308;
		color: #fde047;
	}

	.wc-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.tips-earned {
		margin-left: auto;
		font-family: 'Courier New', monospace;
		font-size: 10px;
		font-weight: 900;
		color: #fde047;
	}

	@media (max-width: 680px) {
		.wish-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
