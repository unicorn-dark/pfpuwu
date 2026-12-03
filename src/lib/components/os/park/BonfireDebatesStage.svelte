<script lang="ts">
	import { getContext } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		formatLanternTimeRemaining,
		type BonfireDebateRecord
	} from '$lib/game/economy/worldEconomy';
	import { PARK_FX_CONTEXT_KEY, type ParkFxContext } from './parkTypes';

	interface Props {
		debates: BonfireDebateRecord[];
		myUsername: string;
		chips: number;
		onCreateDebate: (prompt: string, sideA: string, sideB: string) => void;
		onVoteOrStake: (debateId: string, side: 'A' | 'B', stakeAmount: number) => void;
		onPostReply: (debateId: string, side: 'A' | 'B', text: string) => void;
		onReactReply: (debateId: string, replyId: string, kind: 'based' | 'ratio') => void;
	}

	let {
		debates,
		myUsername,
		chips,
		onCreateDebate,
		onVoteOrStake,
		onPostReply,
		onReactReply
	}: Props = $props();

	const fx = getContext<ParkFxContext | undefined>(PARK_FX_CONTEXT_KEY);

	let selectedDebateId = $state<string>('');
	let showCreateForm = $state(false);
	let newPrompt = $state('');
	let newSideA = $state('');
	let newSideB = $state('');
	let replySide = $state<'A' | 'B'>('A');
	let replyText = $state('');

	const cleanMe = $derived(myUsername.replace(/^@/, '').toLowerCase());

	$effect(() => {
		if (debates.length > 0 && !debates.some((d) => d.id === selectedDebateId)) {
			selectedDebateId = debates[0].id;
		}
	});

	const activeDebate = $derived(
		debates.find((d) => d.id === selectedDebateId) || debates[0] || null
	);

	const convictionPctA = $derived.by(() => {
		if (!activeDebate) return 50;
		const total = activeDebate.stakeA + activeDebate.stakeB;
		if (total <= 0) {
			const vTot = activeDebate.votesA.length + activeDebate.votesB.length;
			return vTot <= 0 ? 50 : Math.round((activeDebate.votesA.length / vTot) * 100);
		}
		return Math.min(92, Math.max(8, Math.round((activeDebate.stakeA / total) * 100)));
	});

	function submitNewDebate() {
		const p = newPrompt.trim();
		const a = newSideA.trim() || 'BASED';
		const b = newSideB.trim() || 'COPE';
		if (!p || chips < 100) return;
		casinoAudio.playChipClack(2);
		fx?.triggerSakuraPetals(18);
		onCreateDebate(p, a, b);
		newPrompt = '';
		newSideA = '';
		newSideB = '';
		showCreateForm = false;
	}

	function submitReply() {
		if (!activeDebate) return;
		const t = replyText.trim();
		if (!t) return;
		casinoAudio.playGomokuStone();
		onPostReply(activeDebate.id, replySide, t);
		replyText = '';
	}
</script>

<div class="bonfire-stage">
	<!-- Left: Active Hot-Take Topics + Ignite Take -->
	<aside class="topics-col">
		<div class="topics-head">
			<span>🔥 24H HOT TAKES ({debates.length})</span>
			<button
				type="button"
				class="ignite-btn {showCreateForm ? 'open' : ''}"
				onclick={() => {
					casinoAudio.playChipClack(1);
					showCreateForm = !showCreateForm;
				}}
			>
				{showCreateForm ? 'Cancel' : '+ Take (100)'}
			</button>
		</div>

		{#if showCreateForm}
			<div class="create-box">
				<input
					type="text"
					class="w98-in"
					placeholder="Spicy debate topic..."
					bind:value={newPrompt}
					maxlength="100"
				/>
				<div class="sides-in-row">
					<input type="text" class="w98-in" placeholder="Side A" bind:value={newSideA} maxlength="18" />
					<input type="text" class="w98-in" placeholder="Side B" bind:value={newSideB} maxlength="18" />
				</div>
				<button
					type="button"
					class="launch-take-btn"
					disabled={!newPrompt.trim() || chips < 100}
					onclick={submitNewDebate}
				>
					🔥 Ignite on Fire (100 $UWU)
				</button>
			</div>
		{/if}

		<div class="topics-list">
			{#each debates as d (d.id)}
				<button
					type="button"
					class="topic-row {activeDebate?.id === d.id ? 'active' : ''}"
					onclick={() => {
						casinoAudio.playChipClack(1);
						selectedDebateId = d.id;
					}}
				>
					<span class="topic-q">{d.prompt}</span>
					<span class="topic-meta">
						<strong>🪙 {(d.stakeA + d.stakeB).toLocaleString()}</strong>
						<small>💬 {d.replies.length}</small>
					</span>
				</button>
			{/each}
		</div>
	</aside>

	<!-- Right: Active Bonfire Arena -->
	<section class="arena-col">
		{#if activeDebate}
			{@const mySide = activeDebate.votesA.includes(cleanMe)
				? 'A'
				: activeDebate.votesB.includes(cleanMe)
					? 'B'
					: null}
			<div class="arena-card">
				<div class="arena-head">
					<span class="arena-author">🔥 @{activeDebate.author} asked:</span>
					<span class="arena-ttl">⏳ {formatLanternTimeRemaining(activeDebate.expires_at)}</span>
				</div>
				<h3 class="arena-prompt">"{activeDebate.prompt}"</h3>

				<!-- Conviction Tug-Of-War Bar -->
				<div class="tug-wrap">
					<div class="tug-bar">
						<div class="tug-a" style="width: {convictionPctA}%;"></div>
						<div class="tug-b" style="width: {100 - convictionPctA}%;"></div>
					</div>
					<div class="tug-stats">
						<span class="s-a">{activeDebate.sideA}: <strong>{activeDebate.stakeA.toLocaleString()} $UWU</strong> ({activeDebate.votesA.length})</span>
						<span class="s-b">({activeDebate.votesB.length}) <strong>{activeDebate.stakeB.toLocaleString()} $UWU</strong> :{activeDebate.sideB}</span>
					</div>
				</div>

				<!-- Two Conviction Panels -->
				<div class="sides-grid">
					<div class="side-box a {mySide === 'A' ? 'picked' : ''}">
						<div class="side-name">🐂 {activeDebate.sideA}</div>
						<div class="side-btns">
							<button
								type="button"
								class="s-btn"
								onclick={() => {
									casinoAudio.playChipClack(1);
									replySide = 'A';
									onVoteOrStake(activeDebate.id, 'A', 0);
								}}
							>
								Vote
							</button>
							<button
								type="button"
								class="s-btn stake"
								disabled={chips < 100}
								onclick={() => {
									casinoAudio.playChipClack(2);
									fx?.triggerSakuraPetals(10);
									replySide = 'A';
									onVoteOrStake(activeDebate.id, 'A', 100);
								}}
							>
								+100 $UWU
							</button>
						</div>
					</div>

					<div class="side-box b {mySide === 'B' ? 'picked' : ''}">
						<div class="side-name">🐻 {activeDebate.sideB}</div>
						<div class="side-btns">
							<button
								type="button"
								class="s-btn"
								onclick={() => {
									casinoAudio.playChipClack(1);
									replySide = 'B';
									onVoteOrStake(activeDebate.id, 'B', 0);
								}}
							>
								Vote
							</button>
							<button
								type="button"
								class="s-btn stake"
								disabled={chips < 100}
								onclick={() => {
									casinoAudio.playChipClack(2);
									fx?.triggerSakuraPetals(10);
									replySide = 'B';
									onVoteOrStake(activeDebate.id, 'B', 100);
								}}
							>
								+100 $UWU
							</button>
						</div>
					</div>
				</div>

				<!-- Live Roast Replies -->
				<div class="replies-feed">
					{#if activeDebate.replies.length === 0}
						<div class="no-replies">No roasts yet — drop the first take below!</div>
					{:else}
						{#each activeDebate.replies as rep (rep.id)}
							<div class="reply-row">
								<span class="rep-side side-{rep.side}">{rep.side === 'A' ? activeDebate.sideA : activeDebate.sideB}</span>
								<span class="rep-txt"><strong>@{rep.username}:</strong> {rep.text}</span>
								<div class="rep-reacts">
									<button
										type="button"
										class="react-btn {rep.based.includes(cleanMe) ? 'on' : ''}"
										onclick={() => onReactReply(activeDebate.id, rep.id, 'based')}
									>
										🔥 {rep.based.length}
									</button>
									<button
										type="button"
										class="react-btn {rep.ratio.includes(cleanMe) ? 'on-r' : ''}"
										onclick={() => onReactReply(activeDebate.id, rep.id, 'ratio')}
									>
										💀 {rep.ratio.length}
									</button>
								</div>
							</div>
						{/each}
					{/if}
				</div>

				<!-- Drop Reply Input -->
				<div class="reply-form">
					<button
						type="button"
						class="side-toggle side-{replySide}"
						onclick={() => (replySide = replySide === 'A' ? 'B' : 'A')}
					>
						{replySide === 'A' ? activeDebate.sideA : activeDebate.sideB}
					</button>
					<input
						type="text"
						class="w98-in"
						style="flex:1;"
						placeholder="Drop a 1-liner argument..."
						bind:value={replyText}
						maxlength="120"
						onkeydown={(e) => {
							if (e.key === 'Enter') submitReply();
						}}
					/>
					<button
						type="button"
						class="post-rep-btn"
						disabled={!replyText.trim()}
						onclick={submitReply}
					>
						Post
					</button>
				</div>
			</div>
		{/if}
	</section>
</div>

<style>
	.bonfire-stage {
		display: grid;
		grid-template-columns: 230px 1fr;
		gap: 8px;
		height: 332px;
	}

	.topics-col {
		display: flex;
		flex-direction: column;
		gap: 5px;
		background: #0a0714;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 6px;
		min-height: 0;
	}

	.topics-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 9.5px;
		font-weight: 900;
		color: #ffd166;
		flex-shrink: 0;
	}

	.ignite-btn {
		background: #b45309;
		color: #ffffff;
		border-top: 1.5px solid #fde68a;
		border-left: 1.5px solid #fde68a;
		border-right: 1.5px solid #451a03;
		border-bottom: 1.5px solid #451a03;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: bold;
		padding: 2px 6px;
		cursor: pointer;
	}

	.create-box {
		background: #d4d0c8;
		border: 2px groove #ffffff;
		padding: 5px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex-shrink: 0;
	}

	.sides-in-row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 4px;
	}

	.w98-in {
		background: #ffffff;
		color: #000000;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 3px 5px;
		font-family: inherit;
		font-size: 11px;
		min-width: 0;
	}

	.launch-take-btn {
		background: #c2410c;
		color: #ffffff;
		border-top: 2px solid #fdba74;
		border-left: 2px solid #fdba74;
		border-right: 2px solid #431407;
		border-bottom: 2px solid #431407;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 900;
		padding: 4px;
		cursor: pointer;
	}

	.launch-take-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.topics-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.topic-row {
		text-align: left;
		background: #14192e;
		border: 1px solid #334155;
		color: #e2e8f0;
		padding: 5px 6px;
		cursor: pointer;
		font-family: inherit;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.topic-row.active {
		background: #27153d;
		border-color: #ffb7c5;
	}

	.topic-q {
		font-size: 10.5px;
		font-weight: bold;
		line-height: 1.25;
	}

	.topic-meta {
		display: flex;
		justify-content: space-between;
		font-size: 9.5px;
		color: #ffd166;
	}

	.arena-col {
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.arena-card {
		flex: 1;
		min-height: 0;
		background: linear-gradient(180deg, #160c18 0%, #090714 100%);
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		color: #f8fafc;
	}

	.arena-head {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #ffb7c5;
	}

	.arena-ttl {
		color: #94a3b8;
	}

	.arena-prompt {
		margin: 0;
		font-size: 13px;
		font-weight: 900;
		color: #fde047;
		line-height: 1.2;
	}

	.tug-wrap {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.tug-bar {
		height: 10px;
		display: flex;
		border: 1px solid #ffffff;
		background: #000000;
	}

	.tug-a {
		background: linear-gradient(90deg, #16a34a, #4ade80);
		transition: width 260ms ease;
	}

	.tug-b {
		background: linear-gradient(90deg, #f43f5e, #dc2626);
		transition: width 260ms ease;
	}

	.tug-stats {
		display: flex;
		justify-content: space-between;
		font-size: 9.5px;
	}

	.s-a {
		color: #86efac;
	}

	.s-b {
		color: #fda4af;
	}

	.sides-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 6px;
	}

	.side-box {
		background: rgba(15, 23, 42, 0.85);
		border: 1.5px solid #334155;
		padding: 5px 7px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
	}

	.side-box.a.picked {
		border-color: #4ade80;
	}

	.side-box.b.picked {
		border-color: #fb7185;
	}

	.side-name {
		font-size: 10.5px;
		font-weight: 900;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.side-btns {
		display: flex;
		gap: 3px;
	}

	.s-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 1.5px solid #ffffff;
		border-left: 1.5px solid #ffffff;
		border-right: 1.5px solid #404040;
		border-bottom: 1.5px solid #404040;
		font-family: inherit;
		font-size: 9.5px;
		font-weight: bold;
		padding: 2px 6px;
		cursor: pointer;
	}

	.s-btn.stake {
		background: #000080;
		color: #ffff00;
	}

	.s-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.replies-feed {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		background: #060914;
		border: 1px solid #1e293b;
		padding: 5px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.no-replies {
		text-align: center;
		color: #64748b;
		font-size: 10.5px;
		padding: 24px 8px;
	}

	.reply-row {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 10.5px;
		background: rgba(255, 255, 255, 0.04);
		padding: 3px 5px;
	}

	.rep-side {
		font-size: 8.5px;
		font-weight: 900;
		padding: 1px 4px;
		flex-shrink: 0;
	}

	.rep-side.side-A {
		background: #14532d;
		color: #86efac;
	}

	.rep-side.side-B {
		background: #7f1d1d;
		color: #fecaca;
	}

	.rep-txt {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rep-reacts {
		display: flex;
		gap: 3px;
		flex-shrink: 0;
	}

	.react-btn {
		background: #1e293b;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-size: 9px;
		padding: 1px 4px;
		cursor: pointer;
	}

	.react-btn.on {
		border-color: #f97316;
		color: #fdba74;
	}

	.react-btn.on-r {
		border-color: #f43f5e;
		color: #fda4af;
	}

	.reply-form {
		display: flex;
		gap: 4px;
		flex-shrink: 0;
	}

	.side-toggle {
		font-family: inherit;
		font-size: 10px;
		font-weight: 900;
		padding: 3px 7px;
		cursor: pointer;
		border: 1px solid #ffffff;
	}

	.side-toggle.side-A {
		background: #15803d;
		color: #ffffff;
	}

	.side-toggle.side-B {
		background: #b91c1c;
		color: #ffffff;
	}

	.post-rep-btn {
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: bold;
		padding: 3px 10px;
		cursor: pointer;
	}

	@media (max-width: 680px) {
		.bonfire-stage {
			grid-template-columns: 1fr;
			height: auto;
		}
	}
</style>
