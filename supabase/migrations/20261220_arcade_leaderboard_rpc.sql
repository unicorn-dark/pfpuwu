-- supabase/migrations/20261220_arcade_leaderboard_rpc.sql
-- Idempotent Slice 1 migration:
-- 1. Single-round-trip `get_arcade_leaderboards` RPC (zero cross-game/period starvation + live UUID-joined profile avatars)
-- 2. Hardened `upsert_arcade_score` RPC (upper sanity cap + replay-safe `ghost_json.a` avatar healing on lower scores)

CREATE OR REPLACE FUNCTION public.get_arcade_leaderboards(
    p_daily_period TEXT,
    p_game_ids TEXT[] DEFAULT ARRAY['snake', 'breaker', 'coin'],
    p_limit INTEGER DEFAULT 10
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
            s.ghost_json,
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

REVOKE ALL ON FUNCTION public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_arcade_leaderboards(TEXT, TEXT[], INTEGER) TO anon, authenticated;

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

    INSERT INTO public.arcade_scores (user_id, x_username, game_id, period, score, ghost_json, updated_at)
    VALUES (v_uid, LOWER(v_username), p_game_id, p_period, p_score, p_ghost_json, now())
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
    RETURNING score INTO v_best;

    RETURN jsonb_build_object('ok', true, 'best_score', v_best, 'is_new_best', (p_score >= v_best));
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_arcade_score(TEXT, TEXT, INTEGER, JSONB) TO authenticated;
