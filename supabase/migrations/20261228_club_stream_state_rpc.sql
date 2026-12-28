-- Optional 1-row server durability for Club Neon Live Link DJ (YouTube / SoundCloud / Spotify).
-- Storage footprint: 1 row forever (~16 KB total). Leaves `public.uwu_graffiti_wall` untouched.
-- Accessed strictly through SECURITY DEFINER RPCs with server-computed elapsed_sec (0 clock skew).

CREATE TABLE IF NOT EXISTS public.club_stream_state (
    id TEXT PRIMARY KEY CHECK (id = 'casino'),
    ep BIGINT NOT NULL DEFAULT 0,
    dj_id TEXT NOT NULL DEFAULT '',
    dj_user TEXT NOT NULL DEFAULT 'Club Neon',
    state JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.club_stream_state ENABLE ROW LEVEL SECURITY;

-- Zero direct client policies: all reads/writes go through guarded RPCs below.
DROP POLICY IF EXISTS "No direct writes" ON public.club_stream_state;
DROP POLICY IF EXISTS "No direct reads" ON public.club_stream_state;

INSERT INTO public.club_stream_state (id, ep, dj_id, dj_user, state, updated_at)
VALUES ('casino', 0, '', 'Club Neon', '{"stopped":true}'::jsonb, now())
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.club_stream_mutate(
    p_op TEXT,
    p_ep BIGINT,
    p_dj_user TEXT,
    p_state JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_existing public.club_stream_state%ROWTYPE;
    v_safe_ep BIGINT := GREATEST(0, COALESCE(p_ep, 0));
    v_safe_user TEXT := LEFT(COALESCE(NULLIF(BTRIM(p_dj_user), ''), 'Club Neon'), 40);
    v_next_state JSONB;
    v_provider TEXT;
    v_url TEXT;
    v_queue JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'auth_required');
    END IF;

    IF p_op NOT IN ('play', 'state', 'queue', 'stop', 'duration') THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_op');
    END IF;

    IF p_state IS NULL OR pg_column_size(p_state) > 8192 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'payload_too_large');
    END IF;

    -- Validate queue cap if provided
    v_queue := p_state->'queue';
    IF v_queue IS NOT NULL AND jsonb_typeof(v_queue) = 'array' AND jsonb_array_length(v_queue) > 8 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'queue_too_long');
    END IF;

    -- Validate active track provider & HTTPS URL when not stopped
    IF COALESCE((p_state->>'stopped')::boolean, false) = false AND p_state->'active' IS NOT NULL AND jsonb_typeof(p_state->'active') = 'object' THEN
        v_provider := COALESCE(p_state->'active'->>'provider', '');
        v_url := COALESCE(p_state->'active'->>'canonicalUrl', '');
        IF v_provider NOT IN ('youtube', 'soundcloud', 'spotify') OR v_url NOT LIKE 'https://%' THEN
            RETURN jsonb_build_object('ok', false, 'error', 'invalid_track');
        END IF;
    END IF;

    SELECT * INTO v_existing
    FROM public.club_stream_state
    WHERE id = 'casino'
    FOR UPDATE;

    -- Enforce monotonic epoch on play/state/stop mutations (prevents stale overwrites/resurrection)
    IF p_op IN ('play', 'state', 'stop') AND v_existing.id IS NOT NULL AND v_safe_ep < v_existing.ep THEN
        RETURN jsonb_build_object('ok', false, 'error', 'stale_epoch', 'ep', v_existing.ep);
    END IF;

    IF p_op = 'stop' THEN
        v_next_state := jsonb_build_object('active', NULL, 'queue', '[]'::jsonb, 'isPlaying', false, 'posSec', 0, 'stopped', true);
        UPDATE public.club_stream_state
        SET ep = GREATEST(v_existing.ep, v_safe_ep),
            dj_id = v_uid::text,
            dj_user = v_safe_user,
            state = v_next_state,
            updated_at = now()
        WHERE id = 'casino';
    ELSIF p_op IN ('queue', 'duration') THEN
        -- Do not overwrite updated_at on metadata-only patches unless queue/duration change is safe
        UPDATE public.club_stream_state
        SET state = p_state
        WHERE id = 'casino';
    ELSE
        UPDATE public.club_stream_state
        SET ep = GREATEST(v_existing.ep, v_safe_ep),
            dj_id = v_uid::text,
            dj_user = v_safe_user,
            state = p_state,
            updated_at = now()
        WHERE id = 'casino';
    END IF;

    RETURN jsonb_build_object('ok', true, 'ep', GREATEST(COALESCE(v_existing.ep, 0), v_safe_ep));
END;
$$;

REVOKE ALL ON FUNCTION public.club_stream_mutate(TEXT, BIGINT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.club_stream_mutate(TEXT, BIGINT, TEXT, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.club_stream_read()
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'ep', ep,
        'djId', dj_id,
        'djUser', dj_user,
        'state', state,
        'elapsedSec', GREATEST(0, EXTRACT(EPOCH FROM (now() - updated_at)))
    )
    FROM public.club_stream_state
    WHERE id = 'casino';
$$;

REVOKE ALL ON FUNCTION public.club_stream_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.club_stream_read() TO anon, authenticated;
