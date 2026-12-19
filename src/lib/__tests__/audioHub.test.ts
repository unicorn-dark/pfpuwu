import { describe, expect, it } from 'vitest';
import { toRuntimeTraitUrl } from '$lib/utils/traits';
import { audioHub, AudioHub } from '$lib/game/audio/audioHub';

describe('traits runtime URL mapping & AudioHub', () => {
    it('maps /traits/**/*.png to /traits-256/**/*.webp and preserves non-trait URLs', () => {
        expect(toRuntimeTraitUrl('/traits/body/classic.png')).toBe('/traits-256/body/classic.webp');
        expect(toRuntimeTraitUrl('/traits/eyes/deal with it.png')).toBe('/traits-256/eyes/deal with it.webp');
        expect(toRuntimeTraitUrl('/unicorn.png')).toBe('/unicorn.png');
        expect(toRuntimeTraitUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    });

    it('keeps independent music and sfx mute states on AudioHub singleton', () => {
        expect(audioHub).toBeInstanceOf(AudioHub);
        const hub = new AudioHub();
        expect(hub.isMusicMuted).toBe(false);
        expect(hub.isSfxMuted).toBe(false);

        hub.setMusicMuted(true);
        expect(hub.isMusicMuted).toBe(true);
        expect(hub.isSfxMuted).toBe(false);

        hub.setSfxMuted(true);
        expect(hub.isSfxMuted).toBe(true);
    });
});
