-- Run once in Supabase SQL Editor, using the same DB as the existing site.
-- Stores SHA-256 hashes of personal Agent API keys (ck_live_*) mapped to public.users(id).
-- Raw keys are never persisted; shown once at creation time in the web UI.
CREATE TABLE IF NOT EXISTS public.agent_api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '我的 Agent 密钥',
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['read:market', 'read:backtest', 'read:watch'],
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_api_keys_user_active
    ON public.agent_api_keys(user_id, created_at DESC)
    WHERE revoked_at IS NULL;

ALTER TABLE public.agent_api_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_api_keys FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_api_keys TO service_role;
