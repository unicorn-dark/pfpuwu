// src/lib/components/os/asyncApps.ts
// Depth-2 dynamic loader indirection so SvelteKit's `find_deps` (dynamic_import_depth <= 1)
// does not hoist unmounted lazy-app stylesheets (71.8 KB raw / 15.7 KB gz) into `index.html`.
// Vite's `__vitePreload` still fetches each app's CSS before resolving its JS chunk (0 FOUC).

export type AsyncAppId =
    | 'uwu-world'
    | 'namecard'
    | 'roadmap'
    | 'minesweeper'
    | 'privateers-blog'
    | 'x-auth-modal'
    | 'avatar-customizer-modal';

export async function loadAsyncApp(key: AsyncAppId): Promise<any> {
    if (key === 'uwu-world') {
        void import('$lib/game/isometric/isoAssetLoader').then((m) => m.preloadIsoAssets());
        return (await import('./UwUWorldApp.svelte')).default;
    }
    if (key === 'namecard') return (await import('./DesktopNamecard.svelte')).default;
    if (key === 'roadmap') return (await import('./Roadmap.svelte')).default;
    if (key === 'minesweeper') return (await import('./MinesweeperApp.svelte')).default;
    if (key === 'privateers-blog') return (await import('./PrivateersApp.svelte')).default;
    if (key === 'x-auth-modal') return (await import('./XAuthModal.svelte')).default;
    if (key === 'avatar-customizer-modal') return (await import('./AvatarCustomizerModal.svelte')).default;
    return null;
}
