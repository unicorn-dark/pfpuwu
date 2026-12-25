-- supabase/migrations/20261225_slice3_chips_guard_trigger.sql
-- Slice 3 Phase B (CONTRACT — RUN ONLY *AFTER* 20261225_slice3_atomic_rpcs.sql AND Slice 3 App Deploy!)
--
-- Enforces that authenticated browser clients CANNOT directly forge or overwrite
-- `chips`, `wins`, `losses`, `net_profit`, or `last_daily_claim` on `public.uwu_world_players`.
-- Cosmetic updates (`avatar_url`, `display_name`, `x_username`, `updated_at`) remain permitted.
-- All SECURITY DEFINER RPCs (`transfer_uwu_chips`, `claim_daily_reward`, `record_solo_delta`,
-- `dojo_*`) and `service_role` calls bypass this guard cleanly.

CREATE OR REPLACE FUNCTION public.guard_uwu_world_player_economy()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    -- Only restrict direct PostgREST `anon` / `authenticated` table writes (not SECURITY DEFINER / service_role)
    IF current_user IN ('anon', 'authenticated')
       AND current_setting('app.allow_chips_mutation', true) IS DISTINCT FROM '1'
    THEN
        IF TG_OP = 'INSERT' THEN
            -- First-time onboarding insert always starts with exact house grant
            NEW.chips := 2500;
            NEW.wins := 0;
            NEW.losses := 0;
            NEW.net_profit := 0;
            NEW.high_score := 0;
            NEW.last_daily_claim := NULL;
            RETURN NEW;
        END IF;

        IF TG_OP = 'UPDATE' THEN
            IF NEW.chips IS DISTINCT FROM OLD.chips
               OR NEW.wins IS DISTINCT FROM OLD.wins
               OR NEW.losses IS DISTINCT FROM OLD.losses
               OR NEW.net_profit IS DISTINCT FROM OLD.net_profit
               OR NEW.last_daily_claim IS DISTINCT FROM OLD.last_daily_claim
            THEN
                RAISE EXCEPTION 'Direct economy mutation forbidden; use atomic RPC.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_uwu_world_player_economy ON public.uwu_world_players;
CREATE TRIGGER trg_guard_uwu_world_player_economy
    BEFORE INSERT OR UPDATE ON public.uwu_world_players
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_uwu_world_player_economy();
