<script lang="ts">
    import { isBooting } from '$lib/stores/os';
    import BiosLoader from '$lib/components/os/BiosLoader.svelte';
    import Desktop from '$lib/components/os/Desktop.svelte';
</script>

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
