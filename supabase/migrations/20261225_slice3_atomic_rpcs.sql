-- supabase/migrations/20261225_slice3_atomic_rpcs.sql
-- Slice 3 Phase A (EXPAND — 100% additive & backward-compatible; safe to run BEFORE code deploy!)
-- Idempotent: safe to re-run in Supabase SQL Editor.
--
-- Covers:
--   1. B3-sql:  match_memes_v2 (drops 4,698 B vector(384) wire payload, 2x oversample + hnsw.iterative_scan)
--   2. B6-sql:  record_solo_delta (p_outcome fix + [-50000, 1250000] clamp for 5K Cyber Mines 250x)
--   3. B6-sql:  get_arcade_leaderboards (adds p_include_ghosts DEFAULT true) + submit_arcade_score (1-RTT)
--   4. B6-sql:  get_world_leaderboard (1-RTT LEFT JOIN uwu_world_players + profiles)
--   5. B6-sql:  park_mutate_lantern, park_mutate_debate, park_record_dojo_victory, park_record_derby_win (FOR UPDATE)
--   6. B8-sql:  Atomic service-role Dojo RPCs (cancel stale, create, cancel, join, finish+payout) + partial indexes
--   7. B10-sql: lookup_auth_user_by_email (O(1) >1,000-user OAuth lookup, service_role only)

-- ============================================================================
-- 1. B3-sql: match_memes_v2 (ZERO vector(384) wire payload, recall-safe)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.match_memes_v2(
    query_embedding public.vector(384),
    match_threshold DOUBLE PRECISION DEFAULT 0.15,
    match_count INTEGER DEFAULT 100,
    filter_type TEXT DEFAULT 'photo'
)
RETURNS TABLE (
    id UUID,
    url TEXT,
    type TEXT,
    caption TEXT,
    tags TEXT[],
    created_at TIMESTAMPTZ,
    score BIGINT,
    upvotes BIGINT,
    downvotes BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(match_count, 100), 1), 200);
    v_oversample INTEGER := LEAST(v_limit * 2, 400);
BEGIN
    -- Enable pgvector >= 0.8 iterative HNSW scan + high ef_search when available so type filtering never loses recall
    BEGIN
        PERFORM set_config('hnsw.iterative_scan', 'relaxed_order', true);
    EXCEPTION WHEN OTHERS THEN
        NULL;
    END;
    BEGIN
        PERFORM set_config('hnsw.ef_search', GREATEST(v_oversample, 100)::text, true);
    EXCEPTION WHEN OTHERS THEN
        NULL;
    END;

    RETURN QUERY
    WITH nearest AS (
        SELECT
            m.id,
            m.type,
            (1.0 - (m.embedding <=> query_embedding)) AS sim
        FROM public.memes AS m
        WHERE m.embedding IS NOT NULL
        ORDER BY m.embedding <=> query_embedding ASC
        LIMIT v_oversample
    ),
    filtered AS (
        SELECT n.id, n.sim
        FROM nearest AS n
        WHERE (filter_type IS NULL OR n.type = filter_type)
          AND n.sim > COALESCE(match_threshold, 0.15)
        ORDER BY n.sim DESC
        LIMIT v_limit
    )
    SELECT
        ms.id,
        ms.url,
        ms.type,
        ms.caption,
        ms.tags,
        ms.created_at,
        ms.score,
        ms.upvotes,
        ms.downvotes
    FROM filtered AS f
    JOIN public.memes_with_scores AS ms ON ms.id = f.id
    ORDER BY f.sim DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.match_memes_v2(public.vector(384), DOUBLE PRECISION, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_memes_v2(public.vector(384), DOUBLE PRECISION, INTEGER, TEXT) TO anon, authenticated;

-- ============================================================================
-- 2. B6-sql: record_solo_delta (p_outcome fix + upper clamp 1,250,000)
-- ============================================================================

DROP FUNCTION IF EXISTS public.record_solo_delta(BIGINT, BOOLEAN, BIGINT);
DROP FUNCTION IF EXISTS public.record_solo_delta(BIGINT, BOOLEAN, BIGINT, TEXT);

CREATE OR REPLACE FUNCTION public.record_solo_delta(
    p_delta BIGINT,
    p_is_win BOOLEAN DEFAULT NULL,
    p_high_score BIGINT DEFAULT 0,
    p_outcome TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid TEXT := auth.uid()::text;
    v_player public.uwu_world_players%ROWTYPE;
    -- Lower bound -50,000 covers max wagers; upper bound 1,250,000 covers 5K-bet Cyber Mines 250x & Rocket Crash 50x
    v_clamped_delta BIGINT := GREATEST(-50000, LEAST(1250000, COALESCE(p_delta, 0)));
    v_outcome TEXT := COALESCE(
        NULLIF(LOWER(TRIM(COALESCE(p_outcome, ''))), ''),
        CASE
            WHEN p_is_win IS TRUE THEN 'win'
            WHEN p_is_win IS FALSE THEN 'loss'
            ELSE 'neutral'
        END
    );
    v_new_balance BIGINT;
    v_new_wins INTEGER;
    v_new_losses INTEGER;
    v_new_profit BIGINT;
    v_new_high BIGINT;
BEGIN
    IF v_uid IS NULL OR v_uid = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    IF v_outcome NOT IN ('win', 'loss', 'neutral') THEN
        v_outcome := 'neutral';
    END IF;

    PERFORM set_config('app.allow_chips_mutation', '1', true);

    SELECT * INTO v_player
    FROM public.uwu_world_players
    WHERE user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Player economy profile not found.');
    END IF;

    v_new_balance := GREATEST(0, v_player.chips + v_clamped_delta);
    v_new_wins := v_player.wins + CASE WHEN v_outcome = 'win' THEN 1 ELSE 0 END;
    v_new_losses := v_player.losses + CASE WHEN v_outcome = 'loss' THEN 1 ELSE 0 END;
    v_new_profit := v_player.net_profit + v_clamped_delta;
    v_new_high := GREATEST(v_player.high_score, GREATEST(0, LEAST(1250000, COALESCE(p_high_score, 0))));

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        wins = v_new_wins,
        losses = v_new_losses,
        net_profit = v_new_profit,
        high_score = v_new_high,
        updated_at = now()
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
        'ok', true,
        'new_balance', v_new_balance,
        'wins', v_new_wins,
        'losses', v_new_losses,
        'net_profit', v_new_profit,
        'high_score', v_new_high
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_solo_delta(BIGINT, BOOLEAN, BIGINT, TEXT) TO authenticated;

-- ============================================================================
-- 3. B6-sql: get_arcade_leaderboards (p_include_ghosts) + submit_arcade_score (1-RTT)
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER);
DROP FUNCTION IF EXISTS public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER, BOOLEAN);

CREATE OR REPLACE FUNCTION public.get_arcade_leaderboards(
    p_daily_period TEXT,
    p_game_ids TEXT[] DEFAULT ARRAY['snake', 'breaker', 'coin'],
    p_limit INTEGER DEFAULT 10,
    p_include_ghosts BOOLEAN DEFAULT true
)
RETURNS TABLE (
    user_id UUID,
    x_username TEXT,
    game_id TEXT,
    period TEXT,
    score INTEGER,
    ghost_json JSONB,
    updated_at TIMESTAMPTZ,
    profile_avatar_url TEXT,
    profile_avatar_traits JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT
        lb.user_id,
        lb.x_username,
        lb.game_id,
        lb.period,
        lb.score,
        lb.ghost_json,
        lb.updated_at,
        lb.profile_avatar_url,
        lb.profile_avatar_traits
    FROM (
        SELECT DISTINCT g
        FROM unnest(COALESCE(p_game_ids, ARRAY['snake', 'breaker', 'coin'])) AS g
        WHERE g IS NOT NULL AND char_length(g) BETWEEN 1 AND 32
    ) AS games
    CROSS JOIN (
        SELECT DISTINCT p
        FROM unnest(ARRAY[p_daily_period, 'alltime']) AS p
        WHERE p IS NOT NULL AND char_length(p) BETWEEN 1 AND 24
    ) AS periods
    CROSS JOIN LATERAL (
        SELECT
            s.user_id,
            s.x_username,
            s.game_id,
            s.period,
            s.score,
            CASE
                WHEN COALESCE(p_include_ghosts, true) THEN s.ghost_json
                WHEN s.ghost_json IS NOT NULL AND s.ghost_json ? 'a' THEN jsonb_build_object('a', s.ghost_json->'a')
                ELSE NULL
            END AS ghost_json,
            s.updated_at,
            pr.avatar_url AS profile_avatar_url,
            pr.avatar_traits AS profile_avatar_traits
        FROM public.arcade_scores AS s
        LEFT JOIN public.profiles AS pr ON pr.id = s.user_id
        WHERE s.game_id = games.g
          AND s.period = periods.p
        ORDER BY s.score DESC, s.updated_at ASC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25)
    ) AS lb;
$$;

REVOKE ALL ON FUNCTION public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER, BOOLEAN) TO anon, authenticated;

-- Single-RTT atomic submission: upserts both daily and alltime + returns updated top-N boards
CREATE OR REPLACE FUNCTION public.submit_arcade_score(
    p_game_id TEXT,
    p_daily_period TEXT,
    p_score INTEGER,
    p_ghost_json JSONB DEFAULT NULL,
    p_limit INTEGER DEFAULT 10
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_daily_best INTEGER;
    v_alltime_best INTEGER;
    v_boards JSONB;
    v_safe_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
    v_period TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    IF p_game_id IS NULL OR char_length(p_game_id) NOT BETWEEN 1 AND 32 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid game_id.');
    END IF;

    IF p_daily_period IS NULL OR char_length(p_daily_period) NOT BETWEEN 1 AND 24 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid period.');
    END IF;

    IF p_score IS NULL OR p_score < 0 OR p_score > 500000 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid score.');
    END IF;

    IF p_ghost_json IS NOT NULL AND pg_column_size(p_ghost_json) > 2048 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Ghost payload exceeds 2KB cap.');
    END IF;

    SELECT x_username INTO v_username FROM public.profiles WHERE id = v_uid;
    IF v_username IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    FOREACH v_period IN ARRAY ARRAY[p_daily_period, 'alltime'] LOOP
        INSERT INTO public.arcade_scores (user_id, x_username, game_id, period, score, ghost_json, updated_at)
        VALUES (v_uid, LOWER(v_username), p_game_id, v_period, p_score, p_ghost_json, now())
        ON CONFLICT (user_id, game_id, period) DO UPDATE
        SET score = GREATEST(public.arcade_scores.score, EXCLUDED.score),
            ghost_json = CASE
                WHEN EXCLUDED.score >= public.arcade_scores.score THEN
                    COALESCE(EXCLUDED.ghost_json, public.arcade_scores.ghost_json)
                WHEN EXCLUDED.ghost_json IS NOT NULL
                     AND jsonb_typeof(EXCLUDED.ghost_json) = 'object'
                     AND COALESCE(EXCLUDED.ghost_json->>'a', '') <> ''
                     AND EXCLUDED.ghost_json->>'a' <> '/unicorn.png'
                     AND EXCLUDED.ghost_json->>'a' NOT LIKE 'data:image/%'
                     AND char_length(EXCLUDED.ghost_json->>'a') <= 200
                     AND pg_column_size(
                         jsonb_set(
                             CASE
                                 WHEN public.arcade_scores.ghost_json IS NOT NULL
                                      AND jsonb_typeof(public.arcade_scores.ghost_json) = 'object'
                                 THEN public.arcade_scores.ghost_json
                                 ELSE jsonb_build_object('v', 1, 'u', EXCLUDED.x_username)
                             END,
                             '{a}',
                             to_jsonb(EXCLUDED.ghost_json->>'a'),
                             true
                         )
                     ) <= 2048
                THEN
                    jsonb_set(
                        CASE
                            WHEN public.arcade_scores.ghost_json IS NOT NULL
                                 AND jsonb_typeof(public.arcade_scores.ghost_json) = 'object'
                            THEN public.arcade_scores.ghost_json
                            ELSE jsonb_build_object('v', 1, 'u', EXCLUDED.x_username)
                        END,
                        '{a}',
                        to_jsonb(EXCLUDED.ghost_json->>'a'),
                        true
                    )
                ELSE public.arcade_scores.ghost_json
            END,
            x_username = EXCLUDED.x_username,
            updated_at = CASE
                WHEN EXCLUDED.score >= public.arcade_scores.score THEN now()
                ELSE public.arcade_scores.updated_at
            END
        RETURNING score INTO v_alltime_best;

        IF v_period = p_daily_period THEN
            v_daily_best := v_alltime_best;
        END IF;
    END LOOP;

    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_boards
    FROM public.get_arcade_leaderboards(
        p_daily_period,
        ARRAY['snake', 'breaker', 'coin'],
        v_safe_limit,
        true
    ) AS r;

    RETURN jsonb_build_object(
        'ok', true,
        'daily_best', v_daily_best,
        'alltime_best', v_alltime_best,
        'is_new_daily_best', (p_score >= v_daily_best),
        'is_new_alltime_best', (p_score >= v_alltime_best),
        'boards', v_boards
    );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_arcade_score(TEXT, TEXT, INTEGER, JSONB, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.submit_arcade_score(TEXT, TEXT, INTEGER, JSONB, INTEGER) FROM anon;
GRANT EXECUTE ON FUNCTION public.submit_arcade_score(TEXT, TEXT, INTEGER, JSONB, INTEGER) TO authenticated;

-- ============================================================================
-- 4. B6-sql: get_world_leaderboard (1-RTT LEFT JOIN uwu_world_players + profiles)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_world_leaderboard(
    p_limit INTEGER DEFAULT 60
)
RETURNS TABLE (
    user_id TEXT,
    x_username TEXT,
    display_name TEXT,
    avatar_url TEXT,
    profile_avatar_url TEXT,
    profile_avatar_traits JSONB,
    chips BIGINT,
    wins INTEGER,
    losses INTEGER,
    net_profit BIGINT,
    high_score BIGINT,
    last_daily_claim TIMESTAMPTZ,
    updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    (
        SELECT
            w.user_id,
            LOWER(w.x_username) AS x_username,
            COALESCE(NULLIF(w.display_name, ''), NULLIF(p.x_display_name, ''), LOWER(w.x_username)) AS display_name,
            w.avatar_url,
            p.avatar_url AS profile_avatar_url,
            p.avatar_traits AS profile_avatar_traits,
            w.chips,
            w.wins,
            w.losses,
            w.net_profit,
            w.high_score,
            w.last_daily_claim,
            w.updated_at
        FROM public.uwu_world_players AS w
        LEFT JOIN public.profiles AS p ON p.id::text = w.user_id
        WHERE w.user_id NOT LIKE 'user_%'
          AND w.user_id NOT LIKE 'dev-%'
          AND w.user_id NOT LIKE 'visitor-%'
          AND LOWER(w.x_username) !~ '^(anon|guest)[0-9]*$'
        ORDER BY w.chips DESC, w.wins DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 60), 1), 100)
    )
    UNION ALL
    (
        SELECT
            p.id::text AS user_id,
            LOWER(p.x_username) AS x_username,
            COALESCE(NULLIF(p.x_display_name, ''), LOWER(p.x_username)) AS display_name,
            COALESCE(p.avatar_url, '/unicorn.png') AS avatar_url,
            p.avatar_url AS profile_avatar_url,
            p.avatar_traits AS profile_avatar_traits,
            2500::BIGINT AS chips,
            0::INTEGER AS wins,
            0::INTEGER AS losses,
            0::BIGINT AS net_profit,
            0::BIGINT AS high_score,
            NULL::TIMESTAMPTZ AS last_daily_claim,
            COALESCE(p.updated_at, p.created_at, now()) AS updated_at
        FROM public.profiles AS p
        WHERE p.x_username IS NOT NULL
          AND LOWER(p.x_username) !~ '^(anon|guest)[0-9]*$'
          AND NOT EXISTS (
              SELECT 1 FROM public.uwu_world_players AS w WHERE w.user_id = p.id::text
          )
        ORDER BY COALESCE(p.updated_at, p.created_at) DESC NULLS LAST
        LIMIT 30
    );
$$;

REVOKE ALL ON FUNCTION public.get_world_leaderboard(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_world_leaderboard(INTEGER) TO anon, authenticated;

-- ============================================================================
-- 5. B6-sql: Atomic FOR UPDATE Sakura Park Mutation RPCs (0 Lost Updates)
-- ============================================================================

-- 5a. Wish Lanterns: add / toggle_glow / tip
CREATE OR REPLACE FUNCTION public.park_mutate_lantern(
    p_op TEXT,
    p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_pixels JSONB;
    v_cur JSONB;
    v_elem JSONB;
    v_next JSONB := '[]'::jsonb;
    v_now TIMESTAMPTZ := now();
    v_target_id TEXT;
    v_likes JSONB;
    v_has_like BOOLEAN;
    v_tip_amt INTEGER;
    v_new_lantern JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT LOWER(TRIM(LEADING '@' FROM x_username)) INTO v_username
    FROM public.profiles
    WHERE id = v_uid;

    IF v_username IS NULL OR v_username = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    INSERT INTO public.uwu_graffiti_wall (id, pixels, updated_by, updated_at)
    VALUES ('wish_lanterns_v1', jsonb_build_object('lanterns', '[]'::jsonb), v_username, v_now)
    ON CONFLICT (id) DO NOTHING;

    SELECT pixels INTO v_pixels
    FROM public.uwu_graffiti_wall
    WHERE id = 'wish_lanterns_v1'
    FOR UPDATE;

    v_cur := CASE
        WHEN jsonb_typeof(v_pixels->'lanterns') = 'array' THEN v_pixels->'lanterns'
        WHEN jsonb_typeof(v_pixels) = 'array' THEN v_pixels
        ELSE '[]'::jsonb
    END;

    -- Prune expired lanterns first
    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
        BEGIN
            IF (v_elem->>'expires_at')::timestamptz > v_now THEN
                v_next := v_next || jsonb_build_array(v_elem);
            END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END LOOP;

    IF p_op = 'add' THEN
        v_new_lantern := jsonb_build_object(
            'id', COALESCE(NULLIF(p_payload->>'id', ''), 'lantern_' || extract(epoch from v_now)::bigint::text),
            'user_id', v_uid::text,
            'username', v_username,
            'wish', LEFT(COALESCE(p_payload->>'wish', ''), 140),
            'color', CASE WHEN (p_payload->>'color') IN ('gold','sakura','cyan','emerald','violet') THEN p_payload->>'color' ELSE 'gold' END,
            'tier', CASE WHEN (p_payload->>'tier') IN ('paper','gold','aurora') THEN p_payload->>'tier' ELSE 'paper' END,
            'tips_total', 0,
            'created_at', COALESCE(NULLIF(p_payload->>'created_at', ''), to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            'expires_at', COALESCE(NULLIF(p_payload->>'expires_at', ''), to_char((v_now + interval '24 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            'likes', '[]'::jsonb
        );
        v_next := jsonb_build_array(v_new_lantern) || v_next;
    ELSIF p_op = 'toggle_glow' THEN
        v_target_id := COALESCE(p_payload->>'lanternId', '');
        v_cur := v_next;
        v_next := '[]'::jsonb;
        FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
            IF v_elem->>'id' = v_target_id THEN
                v_likes := COALESCE(v_elem->'likes', '[]'::jsonb);
                SELECT EXISTS(SELECT 1 FROM jsonb_array_elements_text(v_likes) AS t(u) WHERE u = v_username)
                INTO v_has_like;
                IF v_has_like THEN
                    SELECT COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
                    INTO v_likes
                    FROM jsonb_array_elements_text(v_likes) AS t(u)
                    WHERE u <> v_username;
                ELSE
                    v_likes := v_likes || to_jsonb(v_username);
                END IF;
                v_elem := jsonb_set(v_elem, '{likes}', v_likes, true);
            END IF;
            v_next := v_next || jsonb_build_array(v_elem);
        END LOOP;
    ELSIF p_op = 'tip' THEN
        v_target_id := COALESCE(p_payload->>'lanternId', '');
        v_tip_amt := GREATEST(0, LEAST(1000000, COALESCE((p_payload->>'amount')::integer, 0)));
        v_cur := v_next;
        v_next := '[]'::jsonb;
        FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
            IF v_elem->>'id' = v_target_id THEN
                v_elem := jsonb_set(
                    v_elem,
                    '{tips_total}',
                    to_jsonb(COALESCE((v_elem->>'tips_total')::integer, 0) + v_tip_amt),
                    true
                );
            END IF;
            v_next := v_next || jsonb_build_array(v_elem);
        END LOOP;
    ELSE
        RETURN jsonb_build_object('ok', false, 'error', 'Unknown lantern op.');
    END IF;

    -- Sort by tier rank DESC, created_at DESC and cap at 50
    SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
    INTO v_next
    FROM (
        SELECT value AS item
        FROM jsonb_array_elements(v_next)
        ORDER BY
            CASE value->>'tier' WHEN 'aurora' THEN 3 WHEN 'gold' THEN 2 ELSE 1 END DESC,
            COALESCE(value->>'created_at', '') DESC
        LIMIT 50
    ) s;

    UPDATE public.uwu_graffiti_wall
    SET pixels = jsonb_build_object('lanterns', v_next),
        updated_by = v_username,
        updated_at = v_now
    WHERE id = 'wish_lanterns_v1';

    RETURN jsonb_build_object('ok', true, 'lanterns', v_next);
END;
$$;

REVOKE ALL ON FUNCTION public.park_mutate_lantern(TEXT, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.park_mutate_lantern(TEXT, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_mutate_lantern(TEXT, JSONB) TO authenticated;

-- 5b. Bonfire Debates: create / vote_stake / reply / react (returns full debates + single mutated debate delta!)
CREATE OR REPLACE FUNCTION public.park_mutate_debate(
    p_op TEXT,
    p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_pixels JSONB;
    v_cur JSONB;
    v_elem JSONB;
    v_next JSONB := '[]'::jsonb;
    v_now TIMESTAMPTZ := now();
    v_mutated JSONB := NULL;
    v_debate_id TEXT;
    v_side TEXT;
    v_stake INTEGER;
    v_votes_a JSONB;
    v_votes_b JSONB;
    v_replies JSONB;
    v_reply JSONB;
    v_new_replies JSONB;
    v_reply_id TEXT;
    v_kind TEXT;
    v_react_arr JSONB;
    v_has_react BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT LOWER(TRIM(LEADING '@' FROM x_username)) INTO v_username
    FROM public.profiles
    WHERE id = v_uid;

    IF v_username IS NULL OR v_username = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    INSERT INTO public.uwu_graffiti_wall (id, pixels, updated_by, updated_at)
    VALUES ('sakura_debates_v1', jsonb_build_object('debates', '[]'::jsonb), v_username, v_now)
    ON CONFLICT (id) DO NOTHING;

    SELECT pixels INTO v_pixels
    FROM public.uwu_graffiti_wall
    WHERE id = 'sakura_debates_v1'
    FOR UPDATE;

    v_cur := CASE
        WHEN jsonb_typeof(v_pixels->'debates') = 'array' THEN v_pixels->'debates'
        ELSE '[]'::jsonb
    END;

    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
        BEGIN
            IF (v_elem->>'expires_at')::timestamptz > v_now THEN
                v_next := v_next || jsonb_build_array(v_elem);
            END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END LOOP;

    IF p_op = 'create' THEN
        v_mutated := jsonb_build_object(
            'id', COALESCE(NULLIF(p_payload->>'id', ''), 'debate_' || extract(epoch from v_now)::bigint::text),
            'author', v_username,
            'prompt', LEFT(COALESCE(p_payload->>'prompt', ''), 120),
            'sideA', LEFT(COALESCE(NULLIF(p_payload->>'sideA', ''), 'BASED'), 24),
            'sideB', LEFT(COALESCE(NULLIF(p_payload->>'sideB', ''), 'COPE'), 24),
            'votesA', jsonb_build_array(v_username),
            'votesB', '[]'::jsonb,
            'stakeA', GREATEST(0, LEAST(100000, COALESCE((p_payload->>'stakeA')::integer, 100))),
            'stakeB', 0,
            'replies', '[]'::jsonb,
            'created_at', COALESCE(NULLIF(p_payload->>'created_at', ''), to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            'expires_at', COALESCE(NULLIF(p_payload->>'expires_at', ''), to_char((v_now + interval '24 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );
        v_next := jsonb_build_array(v_mutated) || v_next;
    ELSIF p_op = 'vote_stake' THEN
        v_debate_id := COALESCE(p_payload->>'debateId', '');
        v_side := CASE WHEN (p_payload->>'side') = 'B' THEN 'B' ELSE 'A' END;
        v_stake := GREATEST(0, LEAST(100000, COALESCE((p_payload->>'stakeAmount')::integer, 0)));
        v_cur := v_next;
        v_next := '[]'::jsonb;
        FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
            IF v_elem->>'id' = v_debate_id THEN
                SELECT COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb) INTO v_votes_a
                FROM jsonb_array_elements_text(COALESCE(v_elem->'votesA', '[]'::jsonb)) AS t(u)
                WHERE u <> v_username;

                SELECT COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb) INTO v_votes_b
                FROM jsonb_array_elements_text(COALESCE(v_elem->'votesB', '[]'::jsonb)) AS t(u)
                WHERE u <> v_username;

                IF v_side = 'A' THEN
                    v_votes_a := v_votes_a || to_jsonb(v_username);
                    v_elem := jsonb_set(v_elem, '{stakeA}', to_jsonb(COALESCE((v_elem->>'stakeA')::integer, 0) + v_stake), true);
                ELSE
                    v_votes_b := v_votes_b || to_jsonb(v_username);
                    v_elem := jsonb_set(v_elem, '{stakeB}', to_jsonb(COALESCE((v_elem->>'stakeB')::integer, 0) + v_stake), true);
                END IF;
                v_elem := jsonb_set(v_elem, '{votesA}', v_votes_a, true);
                v_elem := jsonb_set(v_elem, '{votesB}', v_votes_b, true);
                v_mutated := v_elem;
            END IF;
            v_next := v_next || jsonb_build_array(v_elem);
        END LOOP;
    ELSIF p_op = 'reply' THEN
        v_debate_id := COALESCE(p_payload->>'debateId', '');
        v_side := CASE WHEN (p_payload->>'side') = 'B' THEN 'B' ELSE 'A' END;
        v_reply := jsonb_build_object(
            'id', COALESCE(NULLIF(p_payload->>'id', ''), 'rep_' || extract(epoch from v_now)::bigint::text),
            'username', v_username,
            'side', v_side,
            'text', LEFT(COALESCE(p_payload->>'text', ''), 140),
            'created_at', COALESCE(NULLIF(p_payload->>'created_at', ''), to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            'based', '[]'::jsonb,
            'ratio', '[]'::jsonb
        );
        v_cur := v_next;
        v_next := '[]'::jsonb;
        FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
            IF v_elem->>'id' = v_debate_id THEN
                v_replies := jsonb_build_array(v_reply) || COALESCE(v_elem->'replies', '[]'::jsonb);
                SELECT COALESCE(jsonb_agg(r), '[]'::jsonb) INTO v_replies
                FROM (SELECT value AS r FROM jsonb_array_elements(v_replies) LIMIT 25) s;
                v_elem := jsonb_set(v_elem, '{replies}', v_replies, true);
                v_mutated := v_elem;
            END IF;
            v_next := v_next || jsonb_build_array(v_elem);
        END LOOP;
    ELSIF p_op = 'react' THEN
        v_debate_id := COALESCE(p_payload->>'debateId', '');
        v_reply_id := COALESCE(p_payload->>'replyId', '');
        v_kind := CASE WHEN (p_payload->>'kind') = 'ratio' THEN 'ratio' ELSE 'based' END;
        v_cur := v_next;
        v_next := '[]'::jsonb;
        FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
            IF v_elem->>'id' = v_debate_id THEN
                v_new_replies := '[]'::jsonb;
                FOR v_reply IN SELECT value FROM jsonb_array_elements(COALESCE(v_elem->'replies', '[]'::jsonb)) LOOP
                    IF v_reply->>'id' = v_reply_id THEN
                        v_react_arr := COALESCE(v_reply->v_kind, '[]'::jsonb);
                        SELECT EXISTS(SELECT 1 FROM jsonb_array_elements_text(v_react_arr) AS t(u) WHERE u = v_username)
                        INTO v_has_react;
                        IF v_has_react THEN
                            SELECT COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb) INTO v_react_arr
                            FROM jsonb_array_elements_text(v_react_arr) AS t(u)
                            WHERE u <> v_username;
                        ELSE
                            v_react_arr := v_react_arr || to_jsonb(v_username);
                        END IF;
                        v_reply := jsonb_set(v_reply, ARRAY[v_kind], v_react_arr, true);
                    END IF;
                    v_new_replies := v_new_replies || jsonb_build_array(v_reply);
                END LOOP;
                v_elem := jsonb_set(v_elem, '{replies}', v_new_replies, true);
                v_mutated := v_elem;
            END IF;
            v_next := v_next || jsonb_build_array(v_elem);
        END LOOP;
    ELSE
        RETURN jsonb_build_object('ok', false, 'error', 'Unknown debate op.');
    END IF;

    -- Sort by total stake DESC and cap at 20
    SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
    INTO v_next
    FROM (
        SELECT value AS item
        FROM jsonb_array_elements(v_next)
        ORDER BY (COALESCE((value->>'stakeA')::integer, 0) + COALESCE((value->>'stakeB')::integer, 0)) DESC,
                 COALESCE(value->>'created_at', '') DESC
        LIMIT 20
    ) s;

    UPDATE public.uwu_graffiti_wall
    SET pixels = jsonb_build_object('debates', v_next),
        updated_by = v_username,
        updated_at = v_now
    WHERE id = 'sakura_debates_v1';

    RETURN jsonb_build_object('ok', true, 'debates', v_next, 'debate', v_mutated);
END;
$$;

REVOKE ALL ON FUNCTION public.park_mutate_debate(TEXT, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.park_mutate_debate(TEXT, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_mutate_debate(TEXT, JSONB) TO authenticated;

-- 5c. Sakura Dojo Win-Streak Leaderboard (FOR UPDATE)
CREATE OR REPLACE FUNCTION public.park_record_dojo_victory(
    p_game TEXT,
    p_streak INTEGER,
    p_net_won BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_pixels JSONB;
    v_cur JSONB;
    v_elem JSONB;
    v_others JSONB := '[]'::jsonb;
    v_existing JSONB := NULL;
    v_updated JSONB;
    v_next JSONB;
    v_now TIMESTAMPTZ := now();
    v_clean_game TEXT := CASE WHEN p_game = 'gomoku' THEN 'gomoku' ELSE 'revolver' END;
    v_clean_streak INTEGER := GREATEST(1, LEAST(1000, COALESCE(p_streak, 1)));
    v_clean_won BIGINT := GREATEST(0, LEAST(1000000, COALESCE(p_net_won, 0)));
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT LOWER(TRIM(LEADING '@' FROM x_username)) INTO v_username
    FROM public.profiles
    WHERE id = v_uid;

    IF v_username IS NULL OR v_username = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    INSERT INTO public.uwu_graffiti_wall (id, pixels, updated_by, updated_at)
    VALUES ('sakura_dojo_board_v1', jsonb_build_object('entries', '[]'::jsonb), v_username, v_now)
    ON CONFLICT (id) DO NOTHING;

    SELECT pixels INTO v_pixels
    FROM public.uwu_graffiti_wall
    WHERE id = 'sakura_dojo_board_v1'
    FOR UPDATE;

    v_cur := CASE
        WHEN jsonb_typeof(v_pixels->'entries') = 'array' THEN v_pixels->'entries'
        ELSE '[]'::jsonb
    END;

    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_cur) LOOP
        IF LOWER(TRIM(LEADING '@' FROM COALESCE(v_elem->>'username', ''))) = v_username THEN
            v_existing := v_elem;
        ELSE
            v_others := v_others || jsonb_build_array(v_elem);
        END IF;
    END LOOP;

    v_updated := jsonb_build_object(
        'username', v_username,
        'wins', COALESCE((v_existing->>'wins')::integer, 0) + 1,
        'best_streak', GREATEST(COALESCE((v_existing->>'best_streak')::integer, 0), v_clean_streak),
        'total_won_uwu', COALESCE((v_existing->>'total_won_uwu')::bigint, 0) + v_clean_won,
        'favorite_game', v_clean_game,
        'updated_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    );

    SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
    INTO v_next
    FROM (
        SELECT value AS item
        FROM jsonb_array_elements(v_others || jsonb_build_array(v_updated))
        ORDER BY
            COALESCE((value->>'wins')::integer, 0) DESC,
            COALESCE((value->>'best_streak')::integer, 0) DESC,
            COALESCE((value->>'total_won_uwu')::bigint, 0) DESC
        LIMIT 15
    ) s;

    UPDATE public.uwu_graffiti_wall
    SET pixels = jsonb_build_object('entries', v_next),
        updated_by = v_username,
        updated_at = v_now
    WHERE id = 'sakura_dojo_board_v1';

    RETURN jsonb_build_object('ok', true, 'entries', v_next);
END;
$$;

REVOKE ALL ON FUNCTION public.park_record_dojo_victory(TEXT, INTEGER, BIGINT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.park_record_dojo_victory(TEXT, INTEGER, BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_record_dojo_victory(TEXT, INTEGER, BIGINT) TO authenticated;

-- 5d. Midnight Koi Derby Records (FOR UPDATE)
CREATE OR REPLACE FUNCTION public.park_record_derby_win(
    p_record JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_username TEXT;
    v_pixels JSONB;
    v_cur JSONB;
    v_new_rec JSONB;
    v_next JSONB;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
    END IF;

    SELECT LOWER(TRIM(LEADING '@' FROM x_username)) INTO v_username
    FROM public.profiles
    WHERE id = v_uid;

    IF v_username IS NULL OR v_username = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Profile not found.');
    END IF;

    INSERT INTO public.uwu_graffiti_wall (id, pixels, updated_by, updated_at)
    VALUES ('sakura_derby_records_v1', jsonb_build_object('records', '[]'::jsonb), v_username, v_now)
    ON CONFLICT (id) DO NOTHING;

    SELECT pixels INTO v_pixels
    FROM public.uwu_graffiti_wall
    WHERE id = 'sakura_derby_records_v1'
    FOR UPDATE;

    v_cur := CASE
        WHEN jsonb_typeof(v_pixels->'records') = 'array' THEN v_pixels->'records'
        ELSE '[]'::jsonb
    END;

    v_new_rec := jsonb_build_object(
        'id', COALESCE(NULLIF(p_record->>'id', ''), 'derby_' || extract(epoch from v_now)::bigint::text),
        'username', v_username,
        'koi_name', LEFT(COALESCE(NULLIF(p_record->>'koi_name', ''), 'Koi'), 40),
        'multiplier', GREATEST(1, LEAST(100, COALESCE((p_record->>'multiplier')::numeric, 1))),
        'payout', GREATEST(0, LEAST(1000000, COALESCE((p_record->>'payout')::bigint, 0))),
        'created_at', COALESCE(NULLIF(p_record->>'created_at', ''), to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    );

    SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
    INTO v_next
    FROM (
        SELECT value AS item
        FROM jsonb_array_elements(jsonb_build_array(v_new_rec) || v_cur)
        ORDER BY
            COALESCE((value->>'payout')::bigint, 0) DESC,
            COALESCE((value->>'multiplier')::numeric, 0) DESC
        LIMIT 10
    ) s;

    UPDATE public.uwu_graffiti_wall
    SET pixels = jsonb_build_object('records', v_next),
        updated_by = v_username,
        updated_at = v_now
    WHERE id = 'sakura_derby_records_v1';

    RETURN jsonb_build_object('ok', true, 'records', v_next);
END;
$$;

REVOKE ALL ON FUNCTION public.park_record_derby_win(JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.park_record_derby_win(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_record_derby_win(JSONB) TO authenticated;

-- ============================================================================
-- 6. B8-sql: Atomic Service-Role Dojo Escrow RPCs (Zero Pot-Burn Window)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_dojo_matches_open_host_created
    ON public.dojo_matches (host_id, created_at DESC)
    WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_dojo_matches_open_created
    ON public.dojo_matches (created_at DESC)
    WHERE status = 'open';

-- 6a. Atomically cancel & refund stale (or all) open lobbies for a host using FOR UPDATE SKIP LOCKED
CREATE OR REPLACE FUNCTION public.dojo_cancel_stale_lobbies(
    p_host_id UUID,
    p_cutoff TIMESTAMPTZ,
    p_cancel_all BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_refund BIGINT := 0;
    v_count INTEGER := 0;
    v_new_balance BIGINT := NULL;
BEGIN
    PERFORM set_config('app.allow_chips_mutation', '1', true);

    WITH targets AS (
        SELECT id, wager
        FROM public.dojo_matches
        WHERE host_id = p_host_id
          AND status = 'open'
          AND (COALESCE(p_cancel_all, false) OR created_at < p_cutoff)
        FOR UPDATE SKIP LOCKED
    ),
    cancelled AS (
        UPDATE public.dojo_matches m
        SET status = 'cancelled',
            version = m.version + 1,
            updated_at = now()
        FROM targets t
        WHERE m.id = t.id
        RETURNING t.wager
    )
    SELECT COUNT(*)::integer, COALESCE(SUM(wager), 0)::bigint
    INTO v_count, v_refund
    FROM cancelled;

    IF v_refund > 0 THEN
        UPDATE public.uwu_world_players
        SET chips = chips + v_refund,
            updated_at = now()
        WHERE user_id = p_host_id::text
        RETURNING chips INTO v_new_balance;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'cancelled_count', v_count,
        'refunded_amount', v_refund,
        'new_balance', v_new_balance
    );
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_cancel_stale_lobbies(UUID, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.dojo_cancel_stale_lobbies(UUID, TIMESTAMPTZ, BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_cancel_stale_lobbies(UUID, TIMESTAMPTZ, BOOLEAN) TO service_role;

-- 6b. Atomically cancel prior host lobbies + debit new wager + insert open match
CREATE OR REPLACE FUNCTION public.dojo_create_match_escrow(
    p_host_id UUID,
    p_wager BIGINT,
    p_state_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_refund BIGINT := 0;
    v_player public.uwu_world_players%ROWTYPE;
    v_new_balance BIGINT;
    v_inserted public.dojo_matches%ROWTYPE;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF p_wager IS NULL OR p_wager <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid wager.');
    END IF;

    PERFORM set_config('app.allow_chips_mutation', '1', true);

    -- Lock player row FIRST for consistent lock ordering
    SELECT * INTO v_player
    FROM public.uwu_world_players
    WHERE user_id = p_host_id::text
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Player economy profile not found.');
    END IF;

    -- Cancel & collect refunds from any prior open lobbies owned by this host
    WITH targets AS (
        SELECT id, wager
        FROM public.dojo_matches
        WHERE host_id = p_host_id AND status = 'open'
        FOR UPDATE SKIP LOCKED
    ),
    cancelled AS (
        UPDATE public.dojo_matches m
        SET status = 'cancelled',
            version = m.version + 1,
            updated_at = v_now
        FROM targets t
        WHERE m.id = t.id
        RETURNING t.wager
    )
    SELECT COALESCE(SUM(wager), 0)::bigint INTO v_refund FROM cancelled;

    IF (v_player.chips + v_refund) < p_wager THEN
        IF v_refund > 0 THEN
            UPDATE public.uwu_world_players
            SET chips = v_player.chips + v_refund, updated_at = v_now
            WHERE user_id = p_host_id::text;
        END IF;
        RETURN jsonb_build_object(
            'ok', false,
            'error', 'Insufficient chips for wager.',
            'new_balance', v_player.chips + v_refund
        );
    END IF;

    v_new_balance := v_player.chips + v_refund - p_wager;

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        updated_at = v_now
    WHERE user_id = p_host_id::text;

    INSERT INTO public.dojo_matches (
        host_id, wager, status, shells, state_json, version, created_at, updated_at
    )
    VALUES (
        p_host_id, p_wager, 'open', '{}', COALESCE(p_state_json, '{}'::jsonb), 0, v_now, v_now
    )
    RETURNING * INTO v_inserted;

    RETURN jsonb_build_object(
        'ok', true,
        'new_balance', v_new_balance,
        'match', jsonb_build_object(
            'id', v_inserted.id,
            'host_id', v_inserted.host_id,
            'wager', v_inserted.wager,
            'state_json', v_inserted.state_json,
            'created_at', v_inserted.created_at
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_create_match_escrow(UUID, BIGINT, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.dojo_create_match_escrow(UUID, BIGINT, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_create_match_escrow(UUID, BIGINT, JSONB) TO service_role;

-- 6c. Atomically cancel a specific open lobby & refund host
CREATE OR REPLACE FUNCTION public.dojo_cancel_lobby_escrow(
    p_match_id UUID,
    p_host_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_match public.dojo_matches%ROWTYPE;
    v_new_balance BIGINT;
BEGIN
    PERFORM set_config('app.allow_chips_mutation', '1', true);

    SELECT * INTO v_match
    FROM public.dojo_matches
    WHERE id = p_match_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 404, 'error', 'Match not found.');
    END IF;

    IF v_match.host_id <> p_host_id THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 403, 'error', 'Only host can cancel.');
    END IF;

    IF v_match.status <> 'open' THEN
        SELECT chips INTO v_new_balance FROM public.uwu_world_players WHERE user_id = p_host_id::text;
        RETURN jsonb_build_object(
            'ok', false,
            'status_code', 409,
            'error', 'Table is no longer open.',
            'new_balance', v_new_balance
        );
    END IF;

    UPDATE public.dojo_matches
    SET status = 'cancelled',
        version = version + 1,
        updated_at = now()
    WHERE id = p_match_id;

    UPDATE public.uwu_world_players
    SET chips = chips + v_match.wager,
        updated_at = now()
    WHERE user_id = p_host_id::text
    RETURNING chips INTO v_new_balance;

    RETURN jsonb_build_object('ok', true, 'new_balance', v_new_balance);
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_cancel_lobby_escrow(UUID, UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.dojo_cancel_lobby_escrow(UUID, UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_cancel_lobby_escrow(UUID, UUID) TO service_role;

-- 6d. Atomically join open match + debit guest wager + write shells/state in 1 transaction
CREATE OR REPLACE FUNCTION public.dojo_join_match_escrow(
    p_match_id UUID,
    p_guest_id UUID,
    p_expected_version INTEGER,
    p_shells BOOLEAN[],
    p_state_json JSONB,
    p_turn_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_match public.dojo_matches%ROWTYPE;
    v_guest public.uwu_world_players%ROWTYPE;
    v_target_uid TEXT;
    v_new_balance BIGINT;
BEGIN
    PERFORM set_config('app.allow_chips_mutation', '1', true);

    SELECT * INTO v_match
    FROM public.dojo_matches
    WHERE id = p_match_id
    FOR UPDATE;

    IF NOT FOUND OR v_match.status <> 'open' OR v_match.version <> p_expected_version THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 409, 'error', 'Table was already taken or cancelled.');
    END IF;

    IF v_match.host_id = p_guest_id THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 400, 'error', 'Cannot join your own table.');
    END IF;

    v_target_uid := NULLIF(v_match.state_json->>'targetUserId', '');
    IF v_target_uid IS NOT NULL AND v_target_uid <> p_guest_id::text THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 403, 'error', 'This duel is reserved for another challenger.');
    END IF;

    SELECT * INTO v_guest
    FROM public.uwu_world_players
    WHERE user_id = p_guest_id::text
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'status_code', 400, 'error', 'Player economy profile not found.');
    END IF;

    IF v_guest.chips < v_match.wager THEN
        RETURN jsonb_build_object(
            'ok', false,
            'status_code', 400,
            'error', 'Insufficient chips for wager.',
            'new_balance', v_guest.chips
        );
    END IF;

    v_new_balance := v_guest.chips - v_match.wager;

    UPDATE public.uwu_world_players
    SET chips = v_new_balance,
        updated_at = now()
    WHERE user_id = p_guest_id::text;

    UPDATE public.dojo_matches
    SET guest_id = p_guest_id,
        status = 'active',
        shells = p_shells,
        state_json = p_state_json,
        version = v_match.version + 1,
        turn_expires_at = p_turn_expires_at,
        updated_at = now()
    WHERE id = p_match_id;

    RETURN jsonb_build_object('ok', true, 'new_balance', v_new_balance);
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_join_match_escrow(UUID, UUID, INTEGER, BOOLEAN[], JSONB, TIMESTAMPTZ) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.dojo_join_match_escrow(UUID, UUID, INTEGER, BOOLEAN[], JSONB, TIMESTAMPTZ) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_join_match_escrow(UUID, UUID, INTEGER, BOOLEAN[], JSONB, TIMESTAMPTZ) TO service_role;

-- 6e. Atomically finish match + pay 2x wager pot + record wins/losses/net_profit in 1 transaction
CREATE OR REPLACE FUNCTION public.dojo_finish_match_and_payout(
    p_match_id UUID,
    p_expected_version INTEGER,
    p_shells BOOLEAN[],
    p_state_json JSONB,
    p_winner_id UUID,
    p_loser_id UUID,
    p_wager BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_match public.dojo_matches%ROWTYPE;
    v_winner_uid TEXT := p_winner_id::text;
    v_loser_uid TEXT := p_loser_id::text;
    v_winner_balance BIGINT;
    v_loser_balance BIGINT;
    v_payout BIGINT := GREATEST(0, COALESCE(p_wager, 0)) * 2;
    v_net BIGINT := GREATEST(0, COALESCE(p_wager, 0));
    v_now TIMESTAMPTZ := now();
BEGIN
    PERFORM set_config('app.allow_chips_mutation', '1', true);

    SELECT * INTO v_match
    FROM public.dojo_matches
    WHERE id = p_match_id
    FOR UPDATE;

    IF NOT FOUND OR v_match.status <> 'active' OR v_match.version <> p_expected_version THEN
        RETURN jsonb_build_object('ok', false, 'conflict', true, 'error', 'State conflict — please sync.');
    END IF;

    UPDATE public.dojo_matches
    SET status = 'finished',
        shells = COALESCE(p_shells, shells),
        state_json = p_state_json,
        version = v_match.version + 1,
        turn_expires_at = NULL,
        updated_at = v_now
    WHERE id = p_match_id;

    -- Lock winner and loser in deterministic user_id order (deadlock-free)
    IF v_winner_uid < v_loser_uid THEN
        PERFORM 1 FROM public.uwu_world_players WHERE user_id = v_winner_uid FOR UPDATE;
        PERFORM 1 FROM public.uwu_world_players WHERE user_id = v_loser_uid FOR UPDATE;
    ELSE
        PERFORM 1 FROM public.uwu_world_players WHERE user_id = v_loser_uid FOR UPDATE;
        PERFORM 1 FROM public.uwu_world_players WHERE user_id = v_winner_uid FOR UPDATE;
    END IF;

    UPDATE public.uwu_world_players
    SET chips = chips + v_payout,
        wins = wins + 1,
        net_profit = net_profit + v_net,
        updated_at = v_now
    WHERE user_id = v_winner_uid
    RETURNING chips INTO v_winner_balance;

    UPDATE public.uwu_world_players
    SET losses = losses + 1,
        net_profit = net_profit - v_net,
        updated_at = v_now
    WHERE user_id = v_loser_uid
    RETURNING chips INTO v_loser_balance;

    RETURN jsonb_build_object(
        'ok', true,
        'winner_balance', v_winner_balance,
        'loser_balance', v_loser_balance
    );
END;
$$;

REVOKE ALL ON FUNCTION public.dojo_finish_match_and_payout(UUID, INTEGER, BOOLEAN[], JSONB, UUID, UUID, BIGINT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.dojo_finish_match_and_payout(UUID, INTEGER, BOOLEAN[], JSONB, UUID, UUID, BIGINT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dojo_finish_match_and_payout(UUID, INTEGER, BOOLEAN[], JSONB, UUID, UUID, BIGINT) TO service_role;

-- ============================================================================
-- 7. B10-sql: O(1) Auth User Lookup for X OAuth (>1,000 Users Safe)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.lookup_auth_user_by_email(
    p_email TEXT,
    p_provider_id TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = auth, public
AS $$
DECLARE
    v_uid UUID;
BEGIN
    IF p_email IS NOT NULL AND TRIM(p_email) <> '' THEN
        SELECT u.id INTO v_uid
        FROM auth.users AS u
        WHERE LOWER(u.email) = LOWER(TRIM(p_email))
        LIMIT 1;
        IF v_uid IS NOT NULL THEN
            RETURN v_uid;
        END IF;
    END IF;

    IF p_provider_id IS NOT NULL AND TRIM(p_provider_id) <> '' THEN
        SELECT u.id INTO v_uid
        FROM auth.users AS u
        WHERE u.raw_user_meta_data->>'provider_id' = TRIM(p_provider_id)
        LIMIT 1;
        RETURN v_uid;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.lookup_auth_user_by_email(TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.lookup_auth_user_by_email(TEXT, TEXT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_auth_user_by_email(TEXT, TEXT) TO service_role;
