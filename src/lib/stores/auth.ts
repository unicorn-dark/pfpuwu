// src/lib/stores/auth.ts
import { writable, derived, get } from 'svelte/store';
import { supabase } from '$lib/supabaseClient';
import {
    renderTransparentAvatar,
    getDefaultAvatarTraits,
    encodeAvatarTraitsUrl,
    decodeAvatarTraitsUrl
} from '$lib/utils/avatar';
import { LAYER_ORDER } from '$lib/utils/traits';

export interface UserProfile {
    id: string;
    x_user_id: string;
    x_username: string;
    x_display_name: string;
    avatar_url: string; // In-memory: rendered transparent PNG dataUrl; in DB/network: compact 28-byte `/unicorn.png?t=...`
    avatar_traits?: Record<string, number>; // Custom persona traits (only LAYER_ORDER keys)
    updated_at?: string;
}

export const authLoading = writable<boolean>(true);
export const userProfile = writable<UserProfile | null>(null);
export const showAuthModal = writable<boolean>(false);
export const authError = writable<string>('');
export const oauth2VerifiedProof = writable<string>('');
export const authModalReason = writable<string>(
    'Sign in with X (Twitter) to unlock social features and prevent spam.'
);
export const showAvatarCustomizer = writable<boolean>(false);

export const hasAvatarChosen = derived(
    userProfile,
    ($profile) =>
        Boolean(
            $profile?.avatar_traits &&
            Object.keys($profile.avatar_traits).length > 0 &&
            $profile.avatar_url &&
            $profile.avatar_url !== '/unicorn.png' &&
            !$profile.avatar_url.includes('twimg.com')
        )
);

const LOCAL_PROFILE_STORAGE_KEY = 'pfpuwu_user_profile_v2';

let authInitialized = false;
let authSubscription: { unsubscribe: () => void } | null = null;
let inFlightProfileSync: { userId: string; promise: Promise<void> } | null = null;

/**
 * Resets internal auth singleton flags (used by unit tests).
 */
export function resetAuthStateForTest() {
    authInitialized = false;
    inFlightProfileSync = null;
    if (authSubscription) {
        try {
            authSubscription.unsubscribe();
        } catch {}
        authSubscription = null;
    }
    authLoading.set(true);
    userProfile.set(null);
    authError.set('');
}

/**
 * Strips any ring or background keys from a traits object so only valid transparent character layers remain
 */
export function sanitizeAvatarTraits(rawTraits?: Record<string, any>): Record<string, number> {
    const clean: Record<string, number> = {};
    if (!rawTraits || typeof rawTraits !== 'object') return clean;
    for (const layer of LAYER_ORDER) {
        if (typeof rawTraits[layer] === 'number' && rawTraits[layer] >= 0) {
            clean[layer] = Math.floor(rawTraits[layer]);
        }
    }
    return clean;
}

/**
 * Serializes a compact (~300 B) profile for localStorage without ever storing 35–60 KB base64 PNGs.
 */
export function serializeCompactLocalProfile(profile: UserProfile): UserProfile {
    const cleanTraits = sanitizeAvatarTraits(profile.avatar_traits);
    const hasTraits = Object.keys(cleanTraits).length > 0;
    const compactAvatarUrl = hasTraits
        ? encodeAvatarTraitsUrl(cleanTraits)
        : profile.avatar_url && !profile.avatar_url.startsWith('data:image/')
          ? profile.avatar_url
          : '/unicorn.png';
    return {
        id: profile.id,
        x_user_id: profile.x_user_id,
        x_username: profile.x_username,
        x_display_name: profile.x_display_name,
        avatar_url: compactAvatarUrl,
        avatar_traits: cleanTraits,
        updated_at: profile.updated_at
    };
}

/**
 * Persists compact profile JSON inside an isolated try/catch so QuotaExceededError or
 * Safari Private Mode never interrupts auth hydration or wipes user traits.
 */
export function persistLocalProfileSafely(
    profile: UserProfile,
    storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null
): boolean {
    if (!storage) return false;
    try {
        storage.setItem(
            LOCAL_PROFILE_STORAGE_KEY,
            JSON.stringify(serializeCompactLocalProfile(profile))
        );
        return true;
    } catch {
        return false;
    }
}

function removeLocalProfileSafely() {
    if (typeof window === 'undefined') return;
    try {
        localStorage.removeItem(LOCAL_PROFILE_STORAGE_KEY);
    } catch {}
}

/**
 * Ensures a profile in client memory has its 100% transparent character PNG rendered from traits
 */
async function enforceCleanTransparentProfile(profile: UserProfile): Promise<UserProfile> {
    let cleanTraits = sanitizeAvatarTraits(profile.avatar_traits);
    if (Object.keys(cleanTraits).length === 0) {
        const fromUrl = decodeAvatarTraitsUrl(profile.avatar_url);
        if (fromUrl) {
            cleanTraits = sanitizeAvatarTraits(fromUrl);
        }
    }
    const hasTraits = Object.keys(cleanTraits).length > 0;
    const alreadyRenderedDataUrl = Boolean(profile.avatar_url?.startsWith('data:image/'));
    const needsRender =
        !profile.avatar_url ||
        profile.avatar_url === '/unicorn.png' ||
        profile.avatar_url.includes('twimg.com') ||
        profile.avatar_url.includes('?t=') ||
        (!alreadyRenderedDataUrl && hasTraits);

    if (needsRender) {
        const traitsToRender = hasTraits ? cleanTraits : getDefaultAvatarTraits();
        const { dataUrl } = await renderTransparentAvatar(traitsToRender, 256);
        profile = {
            ...profile,
            avatar_url: dataUrl || '/unicorn.png',
            avatar_traits: cleanTraits
        };
    } else {
        profile = {
            ...profile,
            avatar_traits: cleanTraits
        };
    }
    return profile;
}

async function notifyAuthPopupParentIfApplicable(profile: UserProfile | null) {
    if (typeof window === 'undefined' || !profile) return;
    try {
        if (window.opener && window.opener !== window && window.name === 'uwu_x_oauth_popup') {
            let sessionTokens: { access_token: string; refresh_token: string } | null = null;
            try {
                const {
                    data: { session }
                } = await supabase.auth.getSession();
                if (session?.access_token && session?.refresh_token) {
                    sessionTokens = {
                        access_token: session.access_token,
                        refresh_token: session.refresh_token
                    };
                }
            } catch {}
            window.opener.postMessage(
                { type: 'UWU_X_AUTH_SUCCESS', profile, session: sessionTokens },
                window.location.origin
            );
            setTimeout(() => {
                try {
                    window.close();
                } catch {}
            }, 150);
        }
    } catch {}
}

/**
 * Initialize auth listener & restore session from Supabase / localStorage
 */
export async function initAuth() {
    if (typeof window === 'undefined') return;
    if (authInitialized) return;
    authInitialized = true;
    authLoading.set(true);

    // Listen for popup completion messages or localStorage sync from popup window
    window.addEventListener('message', async (ev: MessageEvent) => {
        if (ev.origin !== window.location.origin) return;
        if (ev.data?.type === 'UWU_X_AUTH_SUCCESS' && ev.data?.profile) {
            if (ev.data.session?.access_token && ev.data.session?.refresh_token) {
                try {
                    await supabase.auth.setSession({
                        access_token: ev.data.session.access_token,
                        refresh_token: ev.data.session.refresh_token
                    });
                } catch {}
            } else {
                try {
                    await supabase.auth.getSession();
                } catch {}
            }
            const clean = await enforceCleanTransparentProfile(ev.data.profile as UserProfile);
            userProfile.set(clean);
            persistLocalProfileSafely(clean);
            authError.set('');
            oauth2VerifiedProof.set('');
            showAuthModal.set(false);
            if (!clean.avatar_traits || Object.keys(clean.avatar_traits).length === 0) {
                showAvatarCustomizer.set(true);
            }
        }
    });

    window.addEventListener('storage', async (ev: StorageEvent) => {
        if (ev.key === LOCAL_PROFILE_STORAGE_KEY && ev.newValue) {
            try {
                const parsed = JSON.parse(ev.newValue) as UserProfile;
                const clean = await enforceCleanTransparentProfile(parsed);
                userProfile.set(clean);
                authError.set('');
                oauth2VerifiedProof.set('');
                showAuthModal.set(false);
            } catch {}
        }
    });

    try {
        // 0. Check if redirected back with ?auth_error=... (strip legacy ?oauth2_verified= if present)
        const urlParams = new URLSearchParams(window.location.search);
        const verifiedProofFromUrl = urlParams.get('oauth2_verified');
        const errFromUrl = urlParams.get('auth_error');
        if (verifiedProofFromUrl || errFromUrl) {
            if (verifiedProofFromUrl) {
                urlParams.delete('oauth2_verified');
                oauth2VerifiedProof.set('');
            }
            if (errFromUrl) {
                authError.set(errFromUrl);
                urlParams.delete('auth_error');
            }
            showAuthModal.set(true);
            const newQuery = urlParams.toString();
            const cleanUrl =
                window.location.pathname + (newQuery ? `?${newQuery}` : '') + window.location.hash;
            window.history.replaceState({}, '', cleanUrl);
        }

        // 1. Hydrate cached compact profile synchronously first (never block session resolution on image fetches!)
        let cached: string | null = null;
        try {
            cached = localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY);
        } catch {}
        if (cached) {
            try {
                const parsed = JSON.parse(cached) as UserProfile;
                if (parsed?.id && parsed?.x_username) {
                    const cleanTraits = sanitizeAvatarTraits(parsed.avatar_traits);
                    const immediateProfile: UserProfile = {
                        ...parsed,
                        avatar_traits: cleanTraits
                    };
                    userProfile.set(immediateProfile);
                    void enforceCleanTransparentProfile(immediateProfile)
                        .then((rendered) => {
                            const current = get(userProfile);
                            if (
                                current &&
                                current.id === rendered.id &&
                                !current.avatar_url?.startsWith('data:image/')
                            ) {
                                userProfile.set({ ...current, avatar_url: rendered.avatar_url });
                            }
                        })
                        .catch(() => {});
                }
            } catch {}
        }

        // 2. Settle initial Supabase session BEFORE registering onAuthStateChange.
        //    This lets GoTrueClient.initializePromise (including any expired-JWT _recoverAndRefresh
        //    or #access_token= redirect) complete with zero subscribers waiting on DB calls.
        let session: any = null;
        let sessionTimedOut = false;
        const sessionRes = await Promise.race([
            supabase.auth.getSession().then((res) => ({ timedOut: false, res })),
            new Promise<{ timedOut: true; res: null }>((resolve) =>
                setTimeout(() => resolve({ timedOut: true, res: null }), 4000)
            )
        ]);
        if (sessionRes.timedOut) {
            sessionTimedOut = true;
        } else {
            session = sessionRes.res?.data?.session ?? null;
        }

        if (session?.user) {
            await syncSupabaseUserProfile(session.user);
            authError.set('');
            showAuthModal.set(false);
            await notifyAuthPopupParentIfApplicable(get(userProfile));
        } else if (!sessionTimedOut) {
            // Confirmed no active Supabase session on boot (never fire anonymous refreshSession() RTT)
            userProfile.set(null);
            removeLocalProfileSafely();
        }

        // 3. Register strictly non-blocking onAuthStateChange listener.
        //    CRITICAL: Never `await` supabase.from(...) or supabase.auth.* directly inside this
        //    callback — GoTrueClient awaits all subscribers inside _notifyAllSubscribers while
        //    holding initializePromise / refreshingDeferred, which deadlocks any nested getSession().
        const { data: listenerData } = supabase.auth.onAuthStateChange((event, nextSession) => {
            if (event === 'SIGNED_OUT') {
                userProfile.set(null);
                removeLocalProfileSafely();
                return;
            }
            if (event === 'INITIAL_SESSION') {
                // Initial session was already settled in step 2; only reconcile if step 2 timed out.
                if (!sessionTimedOut) return;
                if (!nextSession?.user) {
                    userProfile.set(null);
                    removeLocalProfileSafely();
                    return;
                }
            }
            if (nextSession?.user) {
                const nextUser = nextSession.user;
                const isSignIn = event === 'SIGNED_IN';
                setTimeout(() => {
                    void (async () => {
                        try {
                            await syncSupabaseUserProfile(nextUser);
                            authError.set('');
                            if (isSignIn) {
                                showAuthModal.set(false);
                            }
                            await notifyAuthPopupParentIfApplicable(get(userProfile));
                        } catch {}
                    })();
                }, 0);
            }
        });
        authSubscription = listenerData?.subscription ?? null;
    } catch (err) {
        console.warn('Auth initialization warning:', err);
    } finally {
        authLoading.set(false);
    }
}

async function syncSupabaseUserProfile(user: any): Promise<void> {
    if (!user?.id) return;
    // Deduplicate overlapping INITIAL_SESSION / SIGNED_IN / fallback syncs for the same user
    if (inFlightProfileSync && inFlightProfileSync.userId === user.id) {
        return inFlightProfileSync.promise;
    }

    const work = (async () => {
        const meta = user.user_metadata || {};
        const rawUsername =
            meta.user_name ||
            meta.preferred_username ||
            meta.screen_name ||
            user.email?.split('@')[0] ||
            `uwu_${user.id.slice(0, 6)}`;
        const cleanUsername = rawUsername.replace(/^@/, '').toLowerCase();
        const displayName = meta.full_name || meta.name || cleanUsername;

        try {
            const { data: existing } = await supabase
                .from('profiles')
                .select('id, x_user_id, x_username, x_display_name, avatar_url, avatar_traits, updated_at')
                .eq('id', user.id)
                .maybeSingle();

            if (existing) {
                let profile = existing as UserProfile;
                const cleanTraits = sanitizeAvatarTraits(profile.avatar_traits);
                const expectedCompactUrl = encodeAvatarTraitsUrl(cleanTraits);
                const needsDbCompactSync =
                    profile.avatar_url?.includes('twimg.com') ||
                    profile.avatar_url?.startsWith('data:image/') ||
                    (Object.keys(cleanTraits).length > 0 && profile.avatar_url !== expectedCompactUrl);

                // Keep Supabase DB `avatar_url` strictly synced to the compact 28-byte trait URL
                if (needsDbCompactSync) {
                    await supabase
                        .from('profiles')
                        .update({
                            avatar_url: expectedCompactUrl,
                            avatar_traits: cleanTraits,
                            updated_at: new Date().toISOString()
                        })
                        .eq('id', user.id);
                    profile.avatar_url = expectedCompactUrl;
                }

                // Publish authoritative identity immediately so consumers never wait on PNG rendering
                const prevInMem = get(userProfile);
                const sameTraitsAsPrev =
                    prevInMem &&
                    prevInMem.id === profile.id &&
                    prevInMem.avatar_url?.startsWith('data:image/') &&
                    encodeAvatarTraitsUrl(prevInMem.avatar_traits) === expectedCompactUrl;
                const immediateProfile: UserProfile = {
                    ...profile,
                    avatar_traits: cleanTraits,
                    avatar_url: sameTraitsAsPrev ? prevInMem.avatar_url : profile.avatar_url
                };
                userProfile.set(immediateProfile);
                persistLocalProfileSafely(immediateProfile);

                if (!profile.avatar_traits || Object.keys(profile.avatar_traits).length === 0) {
                    showAvatarCustomizer.set(true);
                }

                if (!sameTraitsAsPrev) {
                    void enforceCleanTransparentProfile(immediateProfile)
                        .then((rendered) => {
                            const cur = get(userProfile);
                            if (cur && cur.id === rendered.id) {
                                userProfile.set({ ...cur, avatar_url: rendered.avatar_url });
                            }
                        })
                        .catch(() => {});
                }
                return;
            }

            const newProfile: UserProfile = {
                id: user.id,
                x_user_id: meta.provider_id || meta.sub || user.id,
                x_username: cleanUsername,
                x_display_name: displayName,
                avatar_url: '/unicorn.png',
                avatar_traits: {},
                updated_at: new Date().toISOString()
            };

            const { data: inserted, error } = await supabase
                .from('profiles')
                .upsert(newProfile)
                .select('id, x_user_id, x_username, x_display_name, avatar_url, avatar_traits, updated_at')
                .single();

            let finalProfile = !error && inserted ? (inserted as UserProfile) : newProfile;
            finalProfile = await enforceCleanTransparentProfile(finalProfile);
            userProfile.set(finalProfile);
            persistLocalProfileSafely(finalProfile);

            showAvatarCustomizer.set(true);
        } catch {
            const fallbackProfile: UserProfile = {
                id: user.id,
                x_user_id: user.id,
                x_username: cleanUsername,
                x_display_name: displayName,
                avatar_url: '/unicorn.png',
                avatar_traits: {}
            };
            userProfile.set(fallbackProfile);
            persistLocalProfileSafely(fallbackProfile);
            showAvatarCustomizer.set(true);
        }
    })();

    inFlightProfileSync = { userId: user.id, promise: work };
    try {
        await work;
    } finally {
        if (inFlightProfileSync?.promise === work) {
            inFlightProfileSync = null;
        }
    }
}

export function requireXLogin(
    reason = 'Log in with X (Twitter) to access social features and prevent bot spam.'
): boolean {
    const current = get(userProfile);
    if (current) return true;
    authModalReason.set(reason);
    showAuthModal.set(true);
    return false;
}

export function requireSocialAccess(
    reason = 'Sign in with X and choose your Persona Avatar to participate.'
): boolean {
    if (!requireXLogin(reason)) return false;
    const current = get(userProfile);
    if (!current?.avatar_traits || Object.keys(current.avatar_traits).length === 0) {
        showAvatarCustomizer.set(true);
        return false;
    }
    return true;
}

export async function loginWithX(
    flow: 'oauth1' | 'authorize' | 'force' | 'twitter' | 'oauth2' = 'oauth1',
    usePopup = false
): Promise<{ ok: boolean; error?: string }> {
    try {
        authError.set('');
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams({
                _t: String(Date.now()),
                flow
            });
            const targetUrl = `/api/auth/x/login?${params.toString()}`;

            if (usePopup && window.innerWidth >= 700) {
                const w = 540;
                const h = 660;
                const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
                const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
                const popup = window.open(
                    targetUrl,
                    'uwu_x_oauth_popup',
                    `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
                );
                if (popup) {
                    popup.focus();
                    return { ok: true };
                }
            }

            window.location.href = targetUrl;
        }
        return { ok: true };
    } catch (err: any) {
        return {
            ok: false,
            error: err?.message || 'Failed to initiate X login'
        };
    }
}

export async function logoutX() {
    try {
        await supabase.auth.signOut();
    } catch {}
    userProfile.set(null);
    removeLocalProfileSafely();
}

/**
 * Save the user's transparent Avatar persona (strictly traits without ring and without background).
 * Stores a compact 28-byte `/unicorn.png?t=...` URL in Supabase DB while keeping the rendered PNG in local state!
 */
export async function savePersonaAvatar(
    traits: Record<string, number>
): Promise<{ ok: boolean; avatarUrl: string }> {
    const current = get(userProfile);
    if (!current) {
        requireXLogin('Sign in with X to save your Persona Avatar!');
        return { ok: false, avatarUrl: '' };
    }

    const cleanTraits = sanitizeAvatarTraits(traits);

    // 1. Render 100% transparent PNG composite for immediate local UI display
    const { dataUrl } = await renderTransparentAvatar(cleanTraits, 256, false);
    // 2. Encode compact 28-byte trait URL (`/unicorn.png?t=0.1.2.1.0.1.1`) for Supabase DB & Realtime (0 base64 bloat!)
    const compactDbAvatarUrl = encodeAvatarTraitsUrl(cleanTraits);

    const updatedLocalProfile: UserProfile = {
        ...current,
        avatar_url: dataUrl || compactDbAvatarUrl,
        avatar_traits: cleanTraits,
        updated_at: new Date().toISOString()
    };

    try {
        await supabase.from('profiles').upsert(
            {
                id: current.id,
                x_user_id: current.x_user_id,
                x_username: current.x_username,
                x_display_name: current.x_display_name,
                avatar_url: compactDbAvatarUrl,
                avatar_traits: cleanTraits,
                updated_at: updatedLocalProfile.updated_at
            },
            { onConflict: 'id' }
        );
    } catch {}

    try {
        await supabase
            .from('uwu_world_players')
            .update({
                avatar_url: compactDbAvatarUrl,
                updated_at: updatedLocalProfile.updated_at
            })
            .eq('user_id', current.id);
    } catch {}

    userProfile.set(updatedLocalProfile);
    persistLocalProfileSafely(updatedLocalProfile);
    showAvatarCustomizer.set(false);

    try {
        const rawSpaces = localStorage.getItem('pfpuwu_spaces_v1');
        const spacesMap = rawSpaces ? JSON.parse(rawSpaces) : {};
        if (spacesMap[current.x_username]) {
            spacesMap[current.x_username].avatar_url = dataUrl || compactDbAvatarUrl;
            localStorage.setItem('pfpuwu_spaces_v1', JSON.stringify(spacesMap));
        }
    } catch {}

    return { ok: true, avatarUrl: dataUrl || compactDbAvatarUrl };
}

/**
 * Updates the logged-in user's Display Name across the auth store, localStorage,
 * Supabase `public.profiles`, and `public.uwu_world_players`.
 */
export async function updateUserDisplayName(newDisplayName: string): Promise<boolean> {
    const current = get(userProfile);
    if (!current) return false;
    const cleaned = newDisplayName.trim().slice(0, 28) || current.x_username;

    const updatedProfile: UserProfile = {
        ...current,
        x_display_name: cleaned,
        updated_at: new Date().toISOString()
    };

    userProfile.set(updatedProfile);
    persistLocalProfileSafely(updatedProfile);

    try {
        await supabase
            .from('profiles')
            .update({
                x_display_name: cleaned,
                updated_at: updatedProfile.updated_at
            })
            .eq('id', current.id);
    } catch {}

    try {
        await supabase
            .from('uwu_world_players')
            .update({
                display_name: cleaned,
                updated_at: updatedProfile.updated_at
            })
            .eq('user_id', current.id);
    } catch {}

    return true;
}

/**
 * Verifies an active Supabase Auth session (trying refreshSession once if missing)
 * so authenticated DB writes do not silently fail RLS as `anon`.
 */
export async function ensureValidSupabaseSession(): Promise<string | null> {
    try {
        const {
            data: { session }
        } = await supabase.auth.getSession();
        if (session?.user?.id) return session.user.id;
        const { data: refreshed } = await supabase.auth.refreshSession();
        if (refreshed?.session?.user?.id) return refreshed.session.user.id;
    } catch {}
    userProfile.set(null);
    if (typeof window !== 'undefined') {
        try {
            localStorage.removeItem(LOCAL_PROFILE_STORAGE_KEY);
        } catch {}
    }
    return null;
}
