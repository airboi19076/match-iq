
-- MATCH IQ DATABASE
-- Neon PostgreSQL

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL,
    provider_fixture_id TEXT,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    competition TEXT,
    kickoff TIMESTAMPTZ,
    status TEXT DEFAULT 'scheduled',
    home_score INTEGER,
    away_score INTEGER,
    last_provider_update TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(provider, provider_fixture_id)
);

CREATE TABLE IF NOT EXISTS predictions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    match_id UUID REFERENCES matches(id)
        ON DELETE SET NULL,

    prediction_type TEXT NOT NULL
        CHECK (
            prediction_type IN (
                'real',
                'virtual',
                'instant_virtual'
            )
        ),

    market TEXT NOT NULL,
    selection TEXT NOT NULL,

    probability NUMERIC(6,3)
        CHECK (
            probability IS NULL OR
            (probability >= 0 AND probability <= 100)
        ),

    decimal_odds NUMERIC(10,3),

    model_version TEXT,

    evidence JSONB DEFAULT '{}'::JSONB,

    outcome TEXT DEFAULT 'pending'
        CHECK (
            outcome IN (
                'won',
                'lost',
                'void',
                'pending'
            )
        ),

    created_at TIMESTAMPTZ DEFAULT NOW(),
    settled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_team_id BIGINT UNIQUE,
    name TEXT NOT NULL,
    country TEXT,
    logo TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS players (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_player_id BIGINT UNIQUE,
    name TEXT NOT NULL,
    team_id UUID REFERENCES teams(id)
        ON DELETE SET NULL,
    position TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS match_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID REFERENCES matches(id)
        ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    team_name TEXT,
    player_name TEXT,
    event_minute INTEGER,
    event_detail TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prediction_performance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_id UUID REFERENCES predictions(id)
        ON DELETE CASCADE,
    actual_result TEXT,
    was_correct BOOLEAN,
    evaluated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_matches_kickoff
ON matches(kickoff DESC);

CREATE INDEX IF NOT EXISTS idx_matches_status
ON matches(status);

CREATE INDEX IF NOT EXISTS idx_predictions_created
ON predictions(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_predictions_market
ON predictions(market);

CREATE INDEX IF NOT EXISTS idx_match_events_match
ON match_events(match_id);

CREATE INDEX IF NOT EXISTS idx_players_team
ON players(team_id);
