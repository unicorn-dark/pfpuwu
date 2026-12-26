<!-- src/lib/components/os/WorldLeaderboardModal.svelte -->
<script lang="ts">
    import type { PlayerEconomyStats } from "$lib/game/economy/worldEconomy";

    let {
        chips,
        myWins,
        myLosses,
        myNetProfit,
        myHighScore,
        myUsername,
        leaderboardSortBy,
        isLoadingLeaderboard,
        sortedLeaderboard,
        onSortChange,
        onRefresh,
        onTip,
        onClose
    }: {
        chips: number;
        myWins: number;
        myLosses: number;
        myNetProfit: number;
        myHighScore: number;
        myUsername: string;
        leaderboardSortBy: "chips" | "wins" | "profit";
        isLoadingLeaderboard: boolean;
        sortedLeaderboard: PlayerEconomyStats[];
        onSortChange: (sort: "chips" | "wins" | "profit") => void;
        onRefresh: () => void;
        onTip: (username: string) => void;
        onClose: () => void;
    } = $props();
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="modal-overlay" onclick={onClose}>
    <div class="win98-window leaderboard-window" onclick={(e) => e.stopPropagation()}>
        <div class="win98-title-bar">
            <span class="win98-title">🏆 UwU World High Rollers — Leaderboard &amp; Stats</span>
            <button class="win98-close" onclick={onClose}>X</button>
        </div>
        <div class="win98-body">
            <div class="my-stats-banner">
                <div class="stat-box">
                    <span class="stat-label">Your Balance</span>
                    <span class="stat-val gold">🪙 {chips.toLocaleString()} $UWU</span>
                </div>
                <div class="stat-box">
                    <span class="stat-label">Win / Loss Record</span>
                    <span class="stat-val">{myWins}W – {myLosses}L ({myWins + myLosses > 0 ? Math.round((myWins / (myWins + myLosses)) * 100) : 0}%)</span>
                </div>
                <div class="stat-box">
                    <span class="stat-label">Net Profit</span>
                    <span class="stat-val" class:pos={myNetProfit >= 0} class:neg={myNetProfit < 0}>
                        {myNetProfit >= 0 ? `+${myNetProfit.toLocaleString()}` : myNetProfit.toLocaleString()} $UWU
                    </span>
                </div>
                <div class="stat-box">
                    <span class="stat-label">Best Single Win</span>
                    <span class="stat-val">🔥 {myHighScore.toLocaleString()} $UWU</span>
                </div>
            </div>

            <div class="lb-toolbar">
                <div class="lb-tabs">
                    <button
                        class="win98-btn"
                        class:active-wager={leaderboardSortBy === "chips"}
                        onclick={() => onSortChange("chips")}
                    >
                        🪙 Richest ($UWU)
                    </button>
                    <button
                        class="win98-btn"
                        class:active-wager={leaderboardSortBy === "wins"}
                        onclick={() => onSortChange("wins")}
                    >
                        🏆 Most Wins
                    </button>
                    <button
                        class="win98-btn"
                        class:active-wager={leaderboardSortBy === "profit"}
                        onclick={() => onSortChange("profit")}
                    >
                        📈 Net Profit
                    </button>
                </div>

                <button class="win98-btn" onclick={onRefresh}>
                    🔄 Refresh
                </button>
            </div>

            <div class="lb-table-wrap">
                {#if isLoadingLeaderboard}
                    <div class="lb-empty">Loading leaderboard stats...</div>
                {:else}
                    <table class="lb-table">
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Player</th>
                                <th>Balance ($UWU)</th>
                                <th>Wins / Losses</th>
                                <th>Win %</th>
                                <th>Net Profit</th>
                                <th>Tip</th>
                            </tr>
                        </thead>
                        <tbody>
                            {#each sortedLeaderboard as row, idx}
                                {@const totalGames = row.wins + row.losses}
                                {@const winPct = totalGames > 0 ? Math.round((row.wins / totalGames) * 100) : 0}
                                {@const isMe = row.x_username.toLowerCase() === myUsername.replace(/^@/, "").toLowerCase()}
                                <tr class:is-me={isMe}>
                                    <td class="rank-col">
                                        {idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : idx + 1}
                                    </td>
                                    <td class="user-col">
                                        <span class="online-dot" class:on={row.isOnline}></span>
                                        <strong>@{row.x_username}</strong>
                                        {#if isMe}<span class="you-tag">(You)</span>{/if}
                                    </td>
                                    <td class="chips-col">🪙 {row.chips.toLocaleString()}</td>
                                    <td><span class="w-txt">{row.wins}W</span> – <span class="l-txt">{row.losses}L</span></td>
                                    <td>{winPct}%</td>
                                    <td class:pos={row.net_profit >= 0} class:neg={row.net_profit < 0}>
                                        {row.net_profit >= 0 ? `+${row.net_profit.toLocaleString()}` : row.net_profit.toLocaleString()}
                                    </td>
                                    <td>
                                        {#if !isMe}
                                            <button
                                                class="win98-btn tip-mini-btn"
                                                onclick={() => {
                                                    onClose();
                                                    onTip(row.x_username);
                                                }}
                                            >
                                                💸 Send
                                            </button>
                                        {:else}
                                            <span>—</span>
                                        {/if}
                                    </td>
                                </tr>
                            {/each}
                        </tbody>
                    </table>
                {/if}
            </div>
        </div>
    </div>
</div>

<style>
    .leaderboard-window {
        width: 640px;
        max-width: 96vw;
    }

    .my-stats-banner {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 6px;
        background: #10182c;
        color: #ffffff;
        padding: 8px;
        border: 2px inset #808080;
        margin-bottom: 8px;
    }

    .stat-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
    }

    .stat-label {
        font-size: 9px;
        color: #b0c4de;
        text-transform: uppercase;
    }

    .stat-val {
        font-size: 12px;
        font-weight: bold;
        margin-top: 2px;
    }

    .stat-val.gold {
        color: #ffd700;
    }

    .pos {
        color: #00aa44;
        font-weight: bold;
    }

    .my-stats-banner .pos {
        color: #00ff88;
    }

    .neg {
        color: #cc0033;
        font-weight: bold;
    }

    .my-stats-banner .neg {
        color: #ff6680;
    }

    .lb-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 6px;
    }

    .lb-tabs {
        display: flex;
        gap: 4px;
    }

    .lb-table-wrap {
        max-height: 280px;
        overflow-y: auto;
        background: #ffffff;
        border: 2px inset #808080;
    }

    .lb-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
    }

    .lb-table th {
        background: #dfdfdf;
        border-bottom: 1px solid #808080;
        padding: 5px 6px;
        text-align: left;
        position: sticky;
        top: 0;
    }

    .lb-table td {
        padding: 5px 6px;
        border-bottom: 1px solid #eeeeee;
    }

    .lb-table tr.is-me {
        background: #fff9c4;
    }

    .online-dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #999999;
        margin-right: 4px;
    }

    .online-dot.on {
        background: #00cc44;
    }

    .you-tag {
        font-size: 9px;
        color: #000080;
        font-weight: bold;
        margin-left: 3px;
    }

    .chips-col {
        font-weight: bold;
        color: #004d40;
    }

    .w-txt {
        color: #007a3d;
        font-weight: bold;
    }

    .l-txt {
        color: #b71c1c;
    }

    .tip-mini-btn {
        padding: 1px 6px;
        font-size: 10px;
        background: #e8f5e9;
    }

    .lb-empty {
        padding: 20px;
        text-align: center;
        color: #555555;
        font-size: 12px;
    }

    @media (max-width: 640px) {
        .my-stats-banner {
            grid-template-columns: repeat(1, 1fr);
        }
    }
</style>
