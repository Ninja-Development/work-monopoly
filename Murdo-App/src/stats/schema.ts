// Times are epoch milliseconds; minutes are to one decimal place.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  game_id TEXT PRIMARY KEY,
  engine_url TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- practice | tournament
  status TEXT NOT NULL DEFAULT 'playing',    -- playing | finished | aborted | gone
  my_id TEXT NOT NULL,
  strategy TEXT NOT NULL,
  left_game INTEGER NOT NULL DEFAULT 0,
  player_count INTEGER,
  winner_id TEXT,
  first_seen_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  duration_minutes REAL,
  turns INTEGER,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS players (
  game_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  piece TEXT NOT NULL,
  is_me INTEGER NOT NULL,
  is_engine_bot INTEGER NOT NULL,
  turn_order INTEGER,
  place INTEGER,
  points INTEGER,
  final_cash INTEGER,
  final_properties INTEGER,
  final_buildings INTEGER,
  minutes_survived REAL,
  PRIMARY KEY (game_id, player_id)
);
CREATE TABLE IF NOT EXISTS events (
  game_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  player_id TEXT,                            -- who did it (rent: the payer)
  other_id TEXT,                             -- the other side (rent: the owner)
  space_index INTEGER,
  amount INTEGER,
  data TEXT NOT NULL,                        -- the whole event as JSON
  PRIMARY KEY (game_id, seq)
);
CREATE INDEX IF NOT EXISTS events_type ON events (type, game_id);
CREATE TABLE IF NOT EXISTS moves (
  id INTEGER PRIMARY KEY,
  game_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  body TEXT,
  cash INTEGER                               -- the bot's cash after the move
);
CREATE TABLE IF NOT EXISTS snapshots (
  game_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  cash INTEGER NOT NULL,
  properties INTEGER NOT NULL,
  buildings INTEGER NOT NULL,
  net_worth INTEGER NOT NULL,
  PRIMARY KEY (game_id, seq, player_id)
);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  setting TEXT NOT NULL,
  opponents INTEGER NOT NULL,
  games_per_value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS batch_games (
  batch_id INTEGER NOT NULL,
  game_id TEXT NOT NULL,
  value TEXT NOT NULL,
  completed INTEGER NOT NULL,                -- 0 = given up on as endless
  PRIMARY KEY (batch_id, game_id)
);
CREATE TABLE IF NOT EXISTS spaces (space_index INTEGER PRIMARY KEY, name TEXT NOT NULL, grp TEXT, price INTEGER);
`;
