-- Slice 0 Consolidated World Hardening & Normalized Schema Migration
-- Idempotent migration: safe to run multiple times in Supabase SQL Editor.
-- Covers:
--   1. Chat/Social indexes & (SELECT auth.uid()) initPlan RLS optimizations + Space-owner sticky note delete fix.
--   2. Locked uwu_world_players & uwu_transfers RLS + atomic SECURITY DEFINER economy RPCs.
--   3. Transitional authenticated allowlist lock on uwu_graffiti_wall (preserving DesktopNamecard & Slices 1-5 compatibility).
--      NOTE: Slices 4-5 will narrow this allowlist strictly to ('main') OR ('namecard_' || uid) with <=65536 byte cap once migrated.
--   4. Normalized tables: oauth_pending_tokens, museum_artworks, arcade_scores, park_ephemeral_items, dojo_matches + Storage buckets.

-- ============================================================================
-- 1. SOCIAL LAYER INDEXES & RLS OPTIMIZATIONS
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_created
    ON public.chat_messages (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sticky_notes_author_id
    ON public.sticky_notes (author_id);

-- profiles: separate write policies so SELECT has only one permissive policy
DROP POLICY IF EXISTS "Users can insert or update their own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
    ON public.profiles FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = id);

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
    ON public.profiles FOR UPDATE TO authenticated
    USING ((SELECT auth.uid()) = id)
    WITH CHECK ((SELECT auth.uid()) = id);

DROP POLICY IF EXISTS "Users can delete their own profile" ON public.profiles;
CREATE POLICY "Users can delete their own profile"
    ON public.profiles FOR DELETE TO authenticated
    USING ((SELECT auth.uid()) = id);

-- spaces: separate write policies so SELECT has only one permissive policy
DROP POLICY IF EXISTS "Authenticated X users can save their own Space" ON public.spaces;
DROP POLICY IF EXISTS "Authenticated X users can insert their own Space" ON public.spaces;
CREATE POLICY "Authenticated X users can insert their own Space"
    ON public.spaces FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Authenticated X users can update their own Space" ON public.spaces;
CREATE POLICY "Authenticated X users can update their own Space"
    ON public.spaces FOR UPDATE TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Authenticated X users can delete their own Space" ON public.spaces;
CREATE POLICY "Authenticated X users can delete their own Space"
    ON public.spaces FOR DELETE TO authenticated
    USING ((SELECT auth.uid()) = user_id);

-- chat_messages: wrap auth.uid() in (SELECT auth.uid())
DROP POLICY IF EXISTS "X-authenticated users can post chat messages" ON public.chat_messages;
CREATE POLICY "X-authenticated users can post chat messages"
    ON public.chat_messages FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id);

-- sticky_notes: wrap auth.uid() and fix Space-owner DELETE policy
DROP POLICY IF EXISTS "X-authenticated users can stick notes" ON public.sticky_notes;
CREATE POLICY "X-authenticated users can stick notes"
    ON public.sticky_notes FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = author_id);

DROP POLICY IF EXISTS "Authors or Space owners can remove sticky notes" ON public.sticky_notes;
CREATE POLICY "Authors or Space owners can remove sticky notes"
    ON public.sticky_notes FOR DELETE TO authenticated
    USING (
        (SELECT auth.uid()) = author_id
        OR EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.id = (SELECT auth.uid())
              AND LOWER(p.x_username) = LOWER(sticky_notes.target_username)
        )
    );

-- ============================================================================
-- 2. LOCK uwu_world_players & uwu_transfers + ATOMIC ECONOMY RPCs
-- ============================================================================

DROP POLICY IF EXISTS "Players can upsert world stats" ON public.uwu_world_players;
CREATE POLICY "Players can upsert world stats"
    ON public.uwu_world_players FOR INSERT TO authenticated
    WITH CHECK (
        (SELECT auth.uid())::text = user_id
        AND user_id NOT LIKE 'dev-%'
        AND user_id NOT LIKE 'user_%'
        AND LOWER(x_username) !~ '^(anon|guest)[0-9]*$'
    );

DROP POLICY IF EXISTS "Players can update world stats" ON public.uwu_world_players;
CREATE POLICY "Players can update world stats"
    ON public.uwu_world_players FOR UPDATE TO authenticated
    USING (
        (SELECT auth.uid())::text = user_id
        AND user_id NOT LIKE 'dev-%'
        AND user_id NOT LIKE 'user_%'
        AND LOWER(x_username) !~ '^(anon|guest)[0-9]*$'
    )
    WITH CHECK (
        (SELECT auth.uid())::text = user_id
        AND user_id NOT LIKE 'dev-%'
        AND user_id NOT LIKE 'user_%'
        AND LOWER(x_username) !~ '^(anon|guest)[0-9]*$'
    );

-- Transfers must only be inserted via SECURITY DEFINER RPC
DROP POLICY IF EXISTS "Players can insert transfers" ON public.uwu_transfers;

-- Atomic P2P chip transfer with deterministic row-locking order (deadlock-free)
CREATE OR REPLACE FUNCTION public.transfer_uwu_chips(
    p_recipient_username TEXT,
    p_amount BIGINT,
    p_note TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sender_uid TEXT := auth.uid()::text;
    v_clean_recipient TEXT := LOWER(TRIM(LEADING '@' FROM COALESCE(p_recipient_username, '')));
    v_clean_note TEXT := LEFT(TRIM(COALESCE(p_note, '')), 100);
    v_sender public.uwu_world_players%ROWTYPE;
    v_recipient public.uwu_world_players%ROWTYPE;
    v_recipient_uid TEXT;
    v_new_sender_balance BIGINT;
    v_new_recipient_balance BIGINT;
    v_tx public.uwu_transfers%ROWTYPE;
BEGIN
    IF v_sender_uid IS NULL OR v_sender_uid = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    IF v_clean_recipient = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Please enter a valid @username.');
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Enter a positive $UWU amount.');
    END IF;

    IF p_amount > 1000000 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Maximum single transfer is 1,000,000 $UWU.');
    END IF;

    -- Resolve recipient user_id first so we can lock both rows in deterministic order
    SELECT user_id INTO v_recipient_uid
    FROM public.uwu_world_players
    WHERE LOWER(x_username) = v_clean_recipient
    LIMIT 1;

    IF v_recipient_uid IS NOT NULL AND v_recipient_uid = v_sender_uid THEN
        RETURN jsonb_build_object('ok', false, 'error', 'You cannot send $UWU to yourself.');
    END IF;

    IF v_recipient_uid IS NOT NULL THEN
        IF v_sender_uid < v_recipient_uid THEN
            SELECT * INTO v_sender FROM public.uwu_world_players WHERE user_id = v_sender_uid FOR UPDATE;
            SELECT * INTO v_recipient FROM public.uwu_world_players WHERE user_id = v_recipient_uid FOR UPDATE;
        ELSE
            SELECT * INTO v_recipient FROM public.uwu_world_players WHERE user_id = v_recipient_uid FOR UPDATE;
            SELECT * INTO v_sender FROM public.uwu_world_players WHERE user_id = v_sender_uid FOR UPDATE;
        END IF;
    ELSE
        SELECT * INTO v_sender FROM public.uwu_world_players WHERE user_id = v_sender_uid FOR UPDATE;
    END IF;

    IF NOT FOUND OR v_sender.user_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Sender economy profile not found.');
    END IF;

    IF LOWER(v_sender.x_username) = v_clean_recipient THEN
        RETURN jsonb_build_object('ok', false, 'error', 'You cannot send $UWU to yourself.');
    END IF;

    IF v_sender.chips < p_amount THEN
        RETURN jsonb_build_object(
            'ok', false,
            'error', format('Insufficient balance (You have %s $UWU).', v_sender.chips),
            'new_balance', v_sender.chips
        );
    END IF;

    v_new_sender_balance := v_sender.chips - p_amount;

    UPDATE public.uwu_world_players
    SET chips = v_new_sender_balance,
        updated_at = now()
    WHERE user_id = v_sender_uid;

    IF v_recipient_uid IS NOT NULL AND v_recipient.user_id IS NOT NULL THEN
        v_new_recipient_balance := v_recipient.chips + p_amount;
        UPDATE public.uwu_world_players
        SET chips = v_new_recipient_balance,
            updated_at = now()
        WHERE user_id = v_recipient_uid;
    END IF;

    INSERT INTO public.uwu_transfers (sender_id, sender_username, recipient_username, amount, note)
    VALUES (v_sender_uid, LOWER(v_sender.x_username), v_clean_recipient, p_amount, v_clean_note)
    RETURNING * INTO v_tx;

    RETURN jsonb_build_object(
        'ok', true,
        'new_balance', v_new_sender_balance,
        'transfer', to_jsonb(v_tx)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.transfer_uwu_chips(TEXT, BIGINT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.transfer_uwu_chips(TEXT, BIGINT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.transfer_uwu_chips(TEXT, BIGINT, TEXT) TO authenticated;

-- Atomic 24-hour daily reward claim RPC
CREATE OR REPLACE FUNCTION public.claim_daily_reward()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid TEXT := auth.uid()::text;
    v_player public.uwu_world_players%ROWTYPE;
    v_reward CONSTANT BIGINT := 1000;
    v_new_balance BIGINT;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF v_uid IS NULL OR v_uid = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT * INTO v_player
    FROM public.uwu_world_players
    WHERE user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Player economy profile not found.');
    END IF;

    IF v_player.last_daily_claim IS NOT NULL AND (v_now - v_player.last_daily_claim) < interval '24 hours' THEN
        RETURN jsonb_build_object(
            'ok', false,
            'error', 'Daily reward already claimed. Come back after cooldown.',
            'new_balance', v_player.chips,
            'last_daily_claim', v_player.last_daily_claim
        );
    END IF;

    v_new_balance := v_player.chips + v_reward;

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        last_daily_claim = v_now,
        updated_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
        'ok', true,
        'reward', v_reward,
        'new_balance', v_new_balance,
        'last_daily_claim', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_daily_reward() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.claim_daily_reward() FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_daily_reward() TO authenticated;

-- Bounded atomic solo game outcome delta RPC
CREATE OR REPLACE FUNCTION public.record_solo_delta(
    p_delta BIGINT,
    p_is_win BOOLEAN,
    p_high_score BIGINT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid TEXT := auth.uid()::text;
    v_player public.uwu_world_players%ROWTYPE;
    v_clamped_delta BIGINT := GREATEST(-50000, LEAST(50000, COALESCE(p_delta, 0)));
    v_new_balance BIGINT;
BEGIN
    IF v_uid IS NULL OR v_uid = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT * INTO v_player
    FROM public.uwu_world_players
    WHERE user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Player economy profile not found.');
    END IF;

    v_new_balance := GREATEST(0, v_player.chips + v_clamped_delta);

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        wins = wins + CASE WHEN COALESCE(p_is_win, false) THEN 1 ELSE 0 END,
        losses = losses + CASE WHEN COALESCE(p_is_win, false) THEN 0 ELSE 1 END,
        net_profit = net_profit + v_clamped_delta,
        high_score = GREATEST(high_score, COALESCE(p_high_score, 0)),
        updated_at = now()
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
        'ok', true,
        'new_balance', v_new_balance
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT) TO authenticated;

-- ============================================================================
-- 3. LOCK uwu_graffiti_wall (TRANSITIONAL ALLOWLIST, BLOCKS ANON WIPES & SPAM)
-- ============================================================================
-- NOTE: Once Slices 4-5 migrate museum/arcade/park off uwu_graffiti_wall, narrow
-- this allowlist strictly to id = 'main' OR id = 'namecard_' || (SELECT auth.uid())::text
-- and enforce pg_column_size(pixels) <= 65536.

DROP POLICY IF EXISTS "Anyone can upsert uwu_graffiti_wall" ON public.uwu_graffiti_wall;
DROP POLICY IF EXISTS "Anyone can update uwu_graffiti_wall" ON public.uwu_graffiti_wall;
DROP POLICY IF EXISTS "Players can upsert graffiti wall" ON public.uwu_graffiti_wall;
CREATE POLICY "Players can upsert graffiti wall"
    ON public.uwu_graffiti_wall FOR INSERT TO authenticated
    WITH CHECK (
        id IN (
            'main',
            'wish_lanterns_v1',
            'arcade_leaderboards_v1',
            'sakura_debates_v1',
            'sakura_dojo_board_v1',
            'sakura_derby_records_v1',
            'museum_exhibits_v1'
        )
        OR id = 'namecard_' || (SELECT auth.uid())::text
    );

DROP POLICY IF EXISTS "Players can update graffiti wall" ON public.uwu_graffiti_wall;
CREATE POLICY "Players can update graffiti wall"
    ON public.uwu_graffiti_wall FOR UPDATE TO authenticated
    USING (
        id IN (
            'main',
            'wish_lanterns_v1',
            'arcade_leaderboards_v1',
            'sakura_debates_v1',
            'sakura_dojo_board_v1',
            'sakura_derby_records_v1',
            'museum_exhibits_v1'
        )
        OR id = 'namecard_' || (SELECT auth.uid())::text
    )
    WITH CHECK (
        id IN (
            'main',
            'wish_lanterns_v1',
            'arcade_leaderboards_v1',
            'sakura_debates_v1',
            'sakura_dojo_board_v1',
            'sakura_derby_records_v1',
            'museum_exhibits_v1'
        )
        OR id = 'namecard_' || (SELECT auth.uid())::text
    );

-- ============================================================================
-- 4. NORMALIZED TABLES FOR SLICES 0-5 + STORAGE BUCKETS
-- ============================================================================

-- 4a. OAuth 1.0a pending request-token secrets (service-role only)
CREATE TABLE IF NOT EXISTS public.oauth_pending_tokens (
    oauth_token TEXT PRIMARY KEY,
    oauth_token_secret TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '15 minutes')
);

CREATE INDEX IF NOT EXISTS idx_oauth_pending_tokens_expires
    ON public.oauth_pending_tokens (expires_at);

ALTER TABLE public.oauth_pending_tokens ENABLE ROW LEVEL SECURITY;
-- Intentionally NO public policies: service-role server endpoints only.

-- 4b. Normalized Museum Artworks
CREATE TABLE IF NOT EXISTS public.museum_artworks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    artist_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    artist_username TEXT NOT NULL,
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
    art_type TEXT NOT NULL CHECK (art_type IN ('2d', '3d')),
    image_url TEXT,
    voxels_json JSONB,
    frame_style TEXT NOT NULL DEFAULT 'gold',
    spot_number INTEGER UNIQUE CHECK (spot_number BETWEEN 1 AND 25),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'exhibited')),
    likes_count INTEGER NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_museum_artworks_status_spot
    ON public.museum_artworks (status, spot_number);
CREATE INDEX IF NOT EXISTS idx_museum_artworks_artist
    ON public.museum_artworks (artist_id, updated_at DESC);

ALTER TABLE public.museum_artworks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Museum artworks are publicly readable" ON public.museum_artworks;
CREATE POLICY "Museum artworks are publicly readable"
    ON public.museum_artworks FOR SELECT
    USING (status = 'exhibited' OR (SELECT auth.uid()) = artist_id OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = (SELECT auth.uid()) AND LOWER(p.x_username) = '0xsha3'
    ));

DROP POLICY IF EXISTS "Artists can insert their own artworks" ON public.museum_artworks;
CREATE POLICY "Artists can insert their own artworks"
    ON public.museum_artworks FOR INSERT TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) = artist_id
        AND status IN ('draft', 'pending')
        AND spot_number IS NULL
    );

DROP POLICY IF EXISTS "Artists update own drafts or Curator moderates" ON public.museum_artworks;
CREATE POLICY "Artists update own drafts or Curator moderates"
    ON public.museum_artworks FOR UPDATE TO authenticated
    USING (
        ((SELECT auth.uid()) = artist_id AND status IN ('draft', 'pending'))
        OR EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = (SELECT auth.uid()) AND LOWER(p.x_username) = '0xsha3'
        )
    )
    WITH CHECK (
        ((SELECT auth.uid()) = artist_id AND status IN ('draft', 'pending') AND spot_number IS NULL)
        OR EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = (SELECT auth.uid()) AND LOWER(p.x_username) = '0xsha3'
        )
    );

DROP POLICY IF EXISTS "Artists delete own drafts or Curator deletes" ON public.museum_artworks;
CREATE POLICY "Artists delete own drafts or Curator deletes"
    ON public.museum_artworks FOR DELETE TO authenticated
    USING (
        ((SELECT auth.uid()) = artist_id AND status IN ('draft', 'pending'))
        OR EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = (SELECT auth.uid()) AND LOWER(p.x_username) = '0xsha3'
        )
    );

-- 4c. Normalized Arcade Scores + compact ghost replay
CREATE TABLE IF NOT EXISTS public.arcade_scores (
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    x_username TEXT NOT NULL,
    game_id TEXT NOT NULL CHECK (char_length(game_id) BETWEEN 1 AND 32),
    period TEXT NOT NULL CHECK (char_length(period) BETWEEN 1 AND 24),
    score INTEGER NOT NULL CHECK (score >= 0),
    ghost_json JSONB CHECK (ghost_json IS NULL OR pg_column_size(ghost_json) <= 2048),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, game_id, period)
);

CREATE INDEX IF NOT EXISTS idx_arcade_scores_leaderboard
    ON public.arcade_scores (game_id, period, score DESC);

ALTER TABLE public.arcade_scores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Arcade scores are publicly readable" ON public.arcade_scores;
CREATE POLICY "Arcade scores are publicly readable"
    ON public.arcade_scores FOR SELECT
    USING (true);

CREATE OR REPLACE FUNCTION public.upsert_arcade_score(
    p_game_id TEXT,
    p_period TEXT,
    p_score INTEGER,
    p_ghost_json JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_best INTEGER;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    IF p_score IS NULL OR p_score < 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid score.');
    END IF;

    IF p_ghost_json IS NOT NULL AND pg_column_size(p_ghost_json) > 2048 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Ghost payload exceeds 2KB cap.');
    END IF;

    SELECT x_username INTO v_username FROM public.profiles WHERE id = v_uid;
    IF v_username IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    INSERT INTO public.arcade_scores (user_id, x_username, game_id, period, score, ghost_json, updated_at)
    VALUES (v_uid, LOWER(v_username), p_game_id, p_period, p_score, p_ghost_json, now())
    ON CONFLICT (user_id, game_id, period) DO UPDATE
    SET score = GREATEST(public.arcade_scores.score, EXCLUDED.score),
        ghost_json = CASE
            WHEN EXCLUDED.score >= public.arcade_scores.score THEN COALESCE(EXCLUDED.ghost_json, public.arcade_scores.ghost_json)
            ELSE public.arcade_scores.ghost_json
        END,
        x_username = EXCLUDED.x_username,
        updated_at = CASE
            WHEN EXCLUDED.score >= public.arcade_scores.score THEN now()
            ELSE public.arcade_scores.updated_at
        END
    RETURNING score INTO v_best;

    RETURN jsonb_build_object('ok', true, 'best_score', v_best, 'is_new_best', (p_score >= v_best));
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) TO authenticated;

-- 4d. Ephemeral Park Items (Wish Lanterns & Bonfire Debates)
CREATE TABLE IF NOT EXISTS public.park_ephemeral_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('lantern', 'debate')),
    author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    author_username TEXT NOT NULL,
    payload JSONB NOT NULL CHECK (pg_column_size(payload) <= 8192),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours')
);

CREATE INDEX IF NOT EXISTS idx_park_ephemeral_active
    ON public.park_ephemeral_items (kind, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_park_ephemeral_author_id
    ON public.park_ephemeral_items (author_id);

ALTER TABLE public.park_ephemeral_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read active park ephemeral items" ON public.park_ephemeral_items;
CREATE POLICY "Read active park ephemeral items"
    ON public.park_ephemeral_items FOR SELECT
    USING (expires_at > now());

DROP POLICY IF EXISTS "Authors insert own park ephemeral items" ON public.park_ephemeral_items;
CREATE POLICY "Authors insert own park ephemeral items"
    ON public.park_ephemeral_items FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = author_id);

DROP POLICY IF EXISTS "Authors delete own park ephemeral items" ON public.park_ephemeral_items;
CREATE POLICY "Authors delete own park ephemeral items"
    ON public.park_ephemeral_items FOR DELETE TO authenticated
    USING ((SELECT auth.uid()) = author_id);

-- 4e. Server-authoritative Sakura Dojo Matches (service-role /api/world/dojo arbiter only)
CREATE TABLE IF NOT EXISTS public.dojo_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    host_id UUID NOT NULL REFERENCES public.profiles(id),
    guest_id UUID REFERENCES public.profiles(id),
    wager BIGINT NOT NULL CHECK (wager >= 0),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'active', 'finished', 'cancelled')),
    shells BOOLEAN[] NOT NULL DEFAULT '{}',
    state_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    version INTEGER NOT NULL DEFAULT 0,
    turn_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dojo_matches_status
    ON public.dojo_matches (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_dojo_matches_host_id
    ON public.dojo_matches (host_id);

CREATE INDEX IF NOT EXISTS idx_dojo_matches_guest_id
    ON public.dojo_matches (guest_id);

ALTER TABLE public.dojo_matches ENABLE ROW LEVEL SECURITY;
-- Intentionally NO public policies: service-role /api/world/dojo arbiter only.

-- Atomic escrow helper for Slice 2 service-role arbiter
CREATE OR REPLACE FUNCTION public.dojo_escrow_transfer(
    p_user_id TEXT,
    p_delta BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_player public.uwu_world_players%ROWTYPE;
    v_new_balance BIGINT;
BEGIN
    SELECT * INTO v_player
    FROM public.uwu_world_players
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Player economy profile not found.');
    END IF;

    v_new_balance := v_player.chips + p_delta;
    IF v_new_balance < 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Insufficient chips for wager.', 'new_balance', v_player.chips);
    END IF;

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        updated_at = now()
    WHERE user_id = p_user_id;

    RETURN jsonb_build_object('ok', true, 'new_balance', v_new_balance);
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_escrow_transfer(TEXT, BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dojo_escrow_transfer(TEXT, BIGINT) FROM anon;
REVOKE ALL ON FUNCTION public.dojo_escrow_transfer(TEXT, BIGINT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_escrow_transfer(TEXT, BIGINT) TO service_role;

-- 4f. Storage Buckets (public read; writes go through JWT-verified /api/storage/upload)
INSERT INTO storage.buckets (id, name, public)
VALUES ('museum-art', 'museum-art', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public)
VALUES ('space-backgrounds', 'space-backgrounds', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Museum art images are publicly accessible" ON storage.objects;
CREATE POLICY "Museum art images are publicly accessible"
    ON storage.objects FOR SELECT
    USING (bucket_id = 'museum-art');

DROP POLICY IF EXISTS "Space backgrounds are publicly accessible" ON storage.objects;
CREATE POLICY "Space backgrounds are publicly accessible"
    ON storage.objects FOR SELECT
    USING (bucket_id = 'space-backgrounds');
