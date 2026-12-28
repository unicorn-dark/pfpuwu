<script lang="ts">
    import { isBooting } from '$lib/stores/os';
    import BiosLoader from '$lib/components/os/BiosLoader.svelte';
    import Desktop from '$lib/components/os/Desktop.svelte';

    let { data } = $props();
</script>

<svelte:head>
    {#if data?.isWorld}
        <link
            rel="preload"
            as="image"
            type="image/webp"
            href="/assets/iso/atlas.webp"
            fetchpriority="high"
        />
        <link rel="preload" as="fetch" href="/assets/iso/atlas.json" crossorigin="anonymous" />
    {/if}
</svelte:head>

<!-- Mount Desktop immediately so initAuth() & /api/memes run in parallel with BIOS overlay -->
<div class="desktop-boot-host" inert={$isBooting || undefined}>
    <Desktop />
</div>

{#if $isBooting}
    <BiosLoader />
{/if}

<style>
    .desktop-boot-host {
        display: contents;
    }
</style>
