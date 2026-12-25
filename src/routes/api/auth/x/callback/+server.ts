// src/routes/api/auth/x/callback/+server.ts
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { createClient } from '@supabase/supabase-js';
import {
    getOAuth1AccessToken,
    getOAuth1UserProfile,
    getCachedOAuth1TokenSecret,
    decryptOAuth1Secret,
    consumeOAuth1TokenSecret,
    verifyStatelessOAuth2StatePayload,
    type TwitterUser
} from '$lib/server/twitterOAuth';
import { resolveAppOrigin, resolveCookieDomain } from '$lib/server/origin';

export const GET: RequestHandler = async ({ url, cookies, request, setHeaders }) => {
    setHeaders({
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
    });

    const { origin } = resolveAppOrigin(url, request);
    const cookieDomain = resolveCookieDomain(url, request);
    const redirectUri = `${origin}/api/auth/x/callback`;

    const clearCookieEverywhere = (name: string) => {
        cookies.delete(name, { path: '/' });
        if (cookieDomain) {
            cookies.delete(name, { path: '/', domain: cookieDomain });
        }
    };

    const denied = url.searchParams.get('denied');
    if (denied) {
        throw redirect(302, '/?auth_error=Sign+in+cancelled');
    }

    const oauthToken = url.searchParams.get('oauth_token');
    const oauthVerifier = url.searchParams.get('oauth_verifier');

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const errorParam = url.searchParams.get('error');
    const errorDescription = url.searchParams.get('error_description');

    if (errorParam) {
        console.error('X OAuth callback error:', errorParam, errorDescription);
        throw redirect(302, `/?auth_error=${encodeURIComponent(errorDescription || errorParam)}`);
    }

    const supabaseUrl = env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
        console.error('Missing Supabase Service Role Key');
        throw redirect(302, '/?auth_error=Missing+Supabase+Service+Role+Key');
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });

    let twitterUser: TwitterUser;

    // FLOW A: OAuth 1.0a (X-verified user_id & screen_name returned directly by /oauth/access_token)
    if (oauthToken && oauthVerifier) {
        const apiKey = env.X_API_KEY;
        const apiSecret = env.X_API_SECRET;

        if (!apiKey || !apiSecret) {
            console.error('X_API_KEY or X_API_SECRET is missing in environment');
            throw redirect(302, '/?auth_error=Server+missing+X_API_KEY');
        }

        const cookieSecretKey = `x_secret_${oauthToken}`;
        const rawCookieSecret = cookies.get(cookieSecretKey) || cookies.get('x_oauth1_secret') || '';
        const decryptedCookieSecret = rawCookieSecret
            ? decryptOAuth1Secret(rawCookieSecret, apiSecret) || (rawCookieSecret.includes('.') ? null : rawCookieSecret)
            : null;

        const oauthTokenSecret =
            (await consumeOAuth1TokenSecret(supabaseAdmin, oauthToken)) ||
            decryptedCookieSecret ||
            getCachedOAuth1TokenSecret(oauthToken) ||
            '';

        if (!oauthTokenSecret) {
            throw redirect(
                302,
                `/?auth_error=${encodeURIComponent(
                    'X sign-in session expired. Please try clicking Sign In with X again.'
                )}`
            );
        }

        try {
            const tokenRes = await getOAuth1AccessToken(
                apiKey,
                apiSecret,
                oauthToken,
                oauthVerifier,
                oauthTokenSecret
            );

            twitterUser = await getOAuth1UserProfile(
                apiKey,
                apiSecret,
                tokenRes.oauthToken,
                tokenRes.oauthTokenSecret,
                tokenRes.userId,
                tokenRes.screenName
            );

            clearCookieEverywhere(cookieSecretKey);
            clearCookieEverywhere('x_oauth1_secret');
        } catch (err: any) {
            console.error('OAuth 1.0a token exchange failed:', err);
            clearCookieEverywhere(cookieSecretKey);
            clearCookieEverywhere('x_oauth1_secret');
            throw redirect(
                302,
                `/?auth_error=${encodeURIComponent(
                    'X OAuth 1.0a session expired or was rejected. Please try signing in again.'
                )}`
            );
        }
    }
    // FLOW B: OAuth 2.0 PKCE (FAIL CLOSED if /2/users/me does not return 200 OK — never accept unverified handles)
    else if (code && state) {
        const clientId = env.X_CLIENT_ID;
        const clientSecret = env.X_CLIENT_SECRET;
        const apiSecret = env.X_API_SECRET;

        if (!clientId || !clientSecret) {
            throw redirect(302, '/?auth_error=Server+misconfigured+X_CLIENT_ID');
        }

        const stateSecret = clientSecret || apiSecret || clientId;
        const statelessPayload = verifyStatelessOAuth2StatePayload(state, stateSecret);
        const savedState = cookies.get('x_oauth_state');
        const cookieVerifier = cookies.get('x_oauth_verifier');

        const codeVerifier =
            statelessPayload?.codeVerifier ||
            (savedState && state === savedState ? cookieVerifier : null);

        if (!codeVerifier) {
            console.error('X OAuth 2.0 state mismatch or missing verifier');
            throw redirect(302, '/?auth_error=State+mismatch+or+expired+session.+Please+try+again.');
        }

        const tokenParams = new URLSearchParams({
            code,
            grant_type: 'authorization_code',
            client_id: clientId,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier
        });

        const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        const tokenRes = await fetch('https://api.x.com/2/oauth2/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Authorization: `Basic ${basicAuth}`
            },
            body: tokenParams.toString()
        });

        clearCookieEverywhere('x_oauth_state');
        clearCookieEverywhere('x_oauth_verifier');

        if (!tokenRes.ok) {
            const errText = await tokenRes.text();
            console.error('Failed to exchange X token:', tokenRes.status, errText);
            throw redirect(302, '/?auth_error=Failed+to+exchange+token+with+X');
        }

        const tokenData = await tokenRes.json();
        const accessToken = tokenData.access_token;

        const userRes = await fetch(
            'https://api.x.com/2/users/me?user.fields=profile_image_url,name,username',
            { headers: { Authorization: `Bearer ${accessToken}` } }
        );

        if (!userRes.ok) {
            const errText = await userRes.text();
            console.warn('X /2/users/me returned non-200 status (failing closed):', userRes.status, errText);
            throw redirect(
                302,
                `/?auth_error=${encodeURIComponent(
                    'X OAuth 2.0 profile verification is unavailable for this app. Please use Sign In with X (OAuth 1.0a).'
                )}`
            );
        }

        const userJson = await userRes.json();
        const xUser = userJson?.data;
        if (!xUser?.id || !xUser?.username) {
            throw redirect(
                302,
                `/?auth_error=${encodeURIComponent('X returned an incomplete profile. Please try again.')}`
            );
        }

        twitterUser = {
            id: String(xUser.id),
            username: String(xUser.username).toLowerCase().replace(/^@/, ''),
            name: String(xUser.name || xUser.username),
            profileImageUrl: '/unicorn.png'
        };
    } else {
        throw redirect(302, '/?auth_error=Invalid+authentication+callback');
    }

    const xUserId = twitterUser.id;
    const xUsername = twitterUser.username;
    const xDisplayName = twitterUser.name;

    const { data: existingProfile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('x_user_id', xUserId)
        .maybeSingle();

    const syntheticEmail = `x_${xUsername}_${xUserId.slice(-6)}@x.pfpuwu.local`;
    let authUserId: string;

    if (existingProfile?.id) {
        authUserId = existingProfile.id;
    } else {
        const { data: newUser, error: createErr } = await supabaseAdmin.auth.admin.createUser({
            email: syntheticEmail,
            email_confirm: true,
            user_metadata: {
                provider_id: xUserId,
                user_name: xUsername,
                screen_name: xUsername,
                full_name: xDisplayName,
                avatar_url: '/unicorn.png'
            }
        });

        if (createErr || !newUser?.user) {
            // B10-sql: O(1) indexed auth.users lookup RPC (works beyond 1,000 users!)
            let resolvedUid: string | null = null;
            try {
                const { data: rpcUid, error: rpcErr } = await supabaseAdmin.rpc(
                    'lookup_auth_user_by_email',
                    {
                        p_email: syntheticEmail,
                        p_provider_id: xUserId
                    }
                );
                if (!rpcErr && typeof rpcUid === 'string' && rpcUid.length > 0) {
                    resolvedUid = rpcUid;
                }
            } catch {}

            if (!resolvedUid) {
                const { data: userList } = await supabaseAdmin.auth.admin.listUsers({
                    page: 1,
                    perPage: 1000
                });
                const matched = userList?.users?.find(
                    (u) => u.email === syntheticEmail || u.user_metadata?.provider_id === xUserId
                );
                resolvedUid = matched?.id ?? null;
            }

            if (!resolvedUid) {
                console.error('Error creating user in Supabase:', createErr);
                throw redirect(302, '/?auth_error=Failed+to+create+user+record');
            }
            authUserId = resolvedUid;
        } else {
            authUserId = newUser.user.id;
        }
    }

    // Strictly prevent any external X profile image or oversized base64 data URL in the database
    const avatarTraits = existingProfile?.avatar_traits || {};
    const hasCustomTraits = Object.keys(avatarTraits).length > 0;
    const layerOrder = ['body', 'face', 'eyes', 'head', 'costume', 'accessory', 'horn'];
    const encodedTraitUrl = hasCustomTraits
        ? `/unicorn.png?t=${layerOrder.map((l) => (typeof avatarTraits[l] === 'number' && avatarTraits[l] >= 0 ? Math.floor(avatarTraits[l]) : 0)).join('.')}`
        : '/unicorn.png';
    const finalAvatar = encodedTraitUrl;

    await supabaseAdmin.from('profiles').upsert(
        {
            id: authUserId,
            x_user_id: xUserId,
            x_username: xUsername,
            x_display_name: xDisplayName,
            avatar_url: finalAvatar,
            avatar_traits: avatarTraits,
            updated_at: new Date().toISOString()
        },
        { onConflict: 'id' }
    );

    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
        type: 'magiclink',
        email: syntheticEmail,
        options: {
            redirectTo: `${origin}/`
        }
    });

    if (linkErr || !linkData?.properties?.action_link) {
        console.error('Failed to generate auth magiclink:', linkErr);
        throw redirect(302, '/?auth_error=Failed+to+authenticate+session');
    }

    let destinationUrl = linkData.properties.action_link;
    try {
        const verifyRes = await fetch(linkData.properties.action_link, {
            method: 'GET',
            redirect: 'manual'
        });

        const location = verifyRes.headers.get('location');
        if (location && location.includes('#access_token=')) {
            const hashIndex = location.indexOf('#');
            if (hashIndex !== -1) {
                const hashPart = location.slice(hashIndex);
                destinationUrl = `${origin}/${hashPart}`;
            }
        } else if (location && location.startsWith('http')) {
            try {
                const parsedLoc = new URL(location);
                if (parsedLoc.hash) {
                    destinationUrl = `${origin}/${parsedLoc.hash}`;
                }
            } catch {}
        }
    } catch (e) {
        console.warn('Server-side verify probe failed, using direct action_link:', e);
    }

    throw redirect(302, destinationUrl);
};
