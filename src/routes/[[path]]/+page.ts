// src/routes/[[path]]/+page.ts
import type { EntryGenerator, PageLoad } from './$types';

export const load: PageLoad = ({ params }) => ({
    isWorld: params.path === 'world'
});

export const entries: EntryGenerator = () => [
    { path: '' },
    { path: 'pfp' },
    { path: 'world' },
    { path: 'namecard' },
    { path: 'chat' },
    { path: 'explorer' },
    { path: 'roadmap' },
    { path: 'blog' },
    { path: 'paint' },
    { path: 'minesweeper' }
];
