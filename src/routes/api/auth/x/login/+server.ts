// src/routes/api/auth/x/login/+server.ts
import { redirect, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import crypto from 'node:crypto';
import { env } from '$env/dynamic/private';
import { createClient } from '@supabase/supabase-js';
import {
    getOAuth1RequestToken,
    createStatelessOAuth2State,
    encryptOAuth1Secret,
    persistOAuth1TokenSecret
} from '$lib/server/twitterOAuth';
import { resolveAppOrigin, resolveCookieDomain } from '$lib/server/origin';

export const GET: RequestHandler = async ({ url, cookies, request, setHeaders }) => {
    // Prevent browsers, mobile WebViews, and proxies from ever caching a 302 redirect with a used token
    setHeaders({
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
    });

    const { origin, isHttps } = resolveAppOrigin(url, request);
    const cookieDomain = resolveCookieDomain(url, request);
    const redirectUri = `${origin}/api/auth/x/callback`;
    const isProd = isHttps;
    const requestedFlow = url.searchParams.get('flow'); // 'oauth1' | 'oauth2' | 'authorize' | 'force' | 'twitter'

    const apiKey = env.X_API_KEY;
    const apiSecret = env.X_API_SECRET;
    const clientId = env.X_CLIENT_ID;
    const clientSecret = env.X_CLIENT_SECRET;

    const setCookieWithDomainFallback = (name: string, value: string, maxAge: number) => {
        cookies.set(name, value, {
            path: '/',
            httpOnly: true,
            secure: isProd,
            sameSite: 'lax',
            maxAge
        });
        if (cookieDomain) {
            cookies.set(name, value, {
                path: '/',
                domain: cookieDomain,
                httpOnly: true,
                secure: isProd,
                sameSite: 'lax',
                maxAge
            });
        }
    };

    const preferOAuth2 =
        Boolean(clientId) &&
        (requestedFlow === 'oauth2' || requestedFlow === 'authorize' || requestedFlow === 'force');

    // 1. OAuth 1.0a flow (persisted in oauth_pending_tokens + AES-GCM encrypted cookie)
    let oauth1Url: string | null = null;
    if (!preferOAuth2 && apiKey && apiSecret) {
        try {
            const { oauthToken, oauthTokenSecret } = await getOAuth1RequestToken(
                apiKey,
                apiSecret,
                redirectUri
            );

            // Persist single-use token secret in Supabase so serverless cold starts / lambda hops never drop it
            const supabaseUrl = env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
            const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
            if (supabaseUrl && serviceRoleKey) {
                const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
                    auth: { autoRefreshToken: false, persistSession: false }
                });
                await persistOAuth1TokenSecret(supabaseAdmin, oauthToken, oauthTokenSecret);
            }

            // Also store AES-GCM encrypted cookie fallback (host-only + cookie domain)
            const encryptedSecret = encryptOAuth1Secret(oauthTokenSecret, apiSecret);
            setCookieWithDomainFallback(`x_secret_${oauthToken}`, encryptedSecret, 60 * 15);
            setCookieWithDomainFallback('x_oauth1_secret', encryptedSecret, 60 * 15);

            if (requestedFlow === 'twitter') {
                oauth1Url = `https://api.twitter.com/oauth/authenticate?oauth_token=${encodeURIComponent(oauthToken)}`;
            } else if (requestedFlow === 'oauth1_authorize') {
                oauth1Url = `https://x.com/oauth/authorize?oauth_token=${encodeURIComponent(oauthToken)}`;
            } else {
                oauth1Url = `https://x.com/oauth/authenticate?oauth_token=${encodeURIComponent(oauthToken)}`;
            }
        } catch (err: any) {
            console.error('OAuth 1.0a initiation failed, falling back to OAuth 2.0:', err);
        }
    }

    if (oauth1Url) {
        if (url.searchParams.get('format') === 'json') {
            return json({ url: oauth1Url });
        }
        throw redirect(302, oauth1Url);
    }

    // 2. OAuth 2.0 PKCE flow (strictly requires /2/users/me verification in callback)
    if (!clientId) {
        return json({ error: 'X credentials (API Key or Client ID) not configured' }, { status: 500 });
    }

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const stateSecret = clientSecret || apiSecret || clientId;
    const state = createStatelessOAuth2State(codeVerifier, stateSecret);
    const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');

    setCookieWithDomainFallback('x_oauth_state', state, 60 * 15);
    setCookieWithDomainFallback('x_oauth_verifier', codeVerifier, 60 * 15);

    const scope = 'users.read tweet.read';
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
    });

    const authUrl = `https://x.com/i/oauth2/authorize?${params.toString().replace(/\+/g, '%20')}`;

    if (url.searchParams.get('format') === 'json') {
        return json({ url: authUrl });
    }

    throw redirect(302, authUrl);
};
