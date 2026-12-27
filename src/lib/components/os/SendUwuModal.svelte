<!-- src/lib/components/os/SendUwuModal.svelte -->
<script lang="ts">
    let {
        chips,
        onlinePeers = [],
        initialRecipient = "",
        isSending = false,
        errorMsg = "",
        onSubmit,
        onClose
    }: {
        chips: number;
        onlinePeers?: Array<{ username: string }>;
        initialRecipient?: string;
        isSending?: boolean;
        errorMsg?: string;
        onSubmit: (recipient: string, amount: number, note: string) => void;
        onClose: () => void;
    } = $props();

    // Initialize form from initialRecipient prop on mount
    let recipient = $state("");
    let amount = $state(100);
    let note = $state("");

    $effect(() => {
        if (initialRecipient) {
            recipient = initialRecipient.replace(/^@/, "");
        }
    });

    function handleSubmit() {
        onSubmit(recipient, Number(amount || 0), note);
    }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="modal-overlay" onclick={onClose}>
    <div class="win98-window transfer-window" onclick={(e) => e.stopPropagation()}>
        <div class="win98-title-bar">
            <span class="win98-title">💸 Send $UWU Chips to a Player</span>
            <button class="win98-close" onclick={onClose}>X</button>
        </div>
        <div class="win98-body transfer-body">
            <div class="transfer-balance-row">
                Your Available Balance: <strong>🪙 {chips.toLocaleString()} $UWU</strong>
            </div>

            {#if onlinePeers.length > 0}
                <div class="quick-recipients">
                    <span class="field-label">Online in Room (Click to select):</span>
                    <div class="recipient-pills">
                        {#each onlinePeers as peer}
                            <button
                                type="button"
                                class="win98-btn"
                                class:active-wager={recipient.toLowerCase() === peer.username.replace(/^@/, "").toLowerCase()}
                                onclick={() => (recipient = peer.username.replace(/^@/, ""))}
                            >
                                🟢 @{peer.username.replace(/^@/, "")}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}

            <label class="field-col">
                <span class="field-label">Recipient X Username (@handle):</span>
                <input
                    type="text"
                    class="win98-input transfer-input"
                    placeholder="e.g. satoshi"
                    bind:value={recipient}
                />
            </label>

            <div class="field-col">
                <span class="field-label">Amount ($UWU):</span>
                <div class="preset-amounts">
                    {#each [50, 100, 250, 500, 1000] as amt}
                        <button
                            type="button"
                            class="win98-btn"
                            class:active-wager={amount === amt}
                            onclick={() => (amount = amt)}
                        >
                            {amt}
                        </button>
                    {/each}
                </div>
                <input
                    type="number"
                    min="1"
                    max={chips}
                    class="win98-input transfer-input"
                    bind:value={amount}
                />
            </div>

            <label class="field-col">
                <span class="field-label">Message / Note (Optional):</span>
                <input
                    type="text"
                    class="win98-input transfer-input"
                    placeholder="GG at the Craps table!"
                    maxlength="80"
                    bind:value={note}
                />
            </label>

            {#if errorMsg}
                <div class="transfer-error">⚠️ {errorMsg}</div>
            {/if}

            <div class="transfer-actions">
                <button class="win98-btn" onclick={onClose}>Cancel</button>
                <button
                    class="win98-btn primary-start-btn"
                    disabled={isSending}
                    onclick={handleSubmit}
                >
                    {isSending ? "Sending..." : `💸 Send ${Number(amount || 0).toLocaleString()} $UWU`}
                </button>
            </div>
        </div>
    </div>
</div>

<style>
    .transfer-window {
        width: 380px;
        max-width: 94vw;
    }

    .transfer-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .transfer-balance-row {
        background: #10182c;
        color: #ffd700;
        padding: 6px 8px;
        font-size: 12px;
        border: 1px inset #808080;
        text-align: center;
    }

    .quick-recipients,
    .field-col {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .field-label {
        font-size: 11px;
        font-weight: bold;
    }

    .recipient-pills,
    .preset-amounts {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }

    .transfer-input {
        padding: 5px 7px;
        font-size: 12px;
    }

    .transfer-error {
        background: #ffebee;
        color: #b71c1c;
        border: 1px solid #b71c1c;
        padding: 4px 6px;
        font-size: 11px;
        font-weight: bold;
    }

    .transfer-actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
        margin-top: 4px;
    }
</style>
