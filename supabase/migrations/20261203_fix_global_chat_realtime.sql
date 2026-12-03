-- Ensure public.chat_messages is in the supabase_realtime publication for live INSERT delivery
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'chat_messages'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_messages;
    END IF;
END $$;

-- Optimize RLS INSERT check with initPlan (select auth.uid())
DROP POLICY IF EXISTS "X-authenticated users can post chat messages" ON public.chat_messages;
CREATE POLICY "X-authenticated users can post chat messages"
    ON public.chat_messages FOR INSERT
    WITH CHECK ((SELECT auth.uid()) = user_id);
