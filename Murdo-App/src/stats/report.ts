// The statistics shown on the dashboard. The bot's record counts every game it has a place in. Comparisons
// between players count only games that reached a winner, or the players still in would be missing.
import type { StatsDb } from './db.js';

/** The bot's own row in each game it has a place in. */
const MINE = `FROM players p JOIN games g USING (game_id) WHERE p.is_me = 1 AND p.place IS NOT NULL`;
const SCORE = `COUNT(*) AS games, SUM(p.place = 1) AS wins, ROUND(100.0 * SUM(p.place = 1) / COUNT(*), 1) AS winRate,
  ROUND(AVG(p.place), 2) AS avgPlace, ROUND(AVG(p.points), 2) AS avgPoints`;

const WON_GAMES = `SELECT game_id FROM games WHERE status = 'finished'`;

/** Each property a player got hold of in a game, matched with where that player finished. */
const ACQUIRED = `SELECT DISTINCT game_id, player_id, space_index FROM events
  WHERE type IN ('property_bought', 'auction_won')`;

export function report(db: StatsDb) {
  return {
    overall: db.all(
      `SELECT g.kind, ${SCORE}, ROUND(AVG(g.duration_minutes), 1) AS avgGameMinutes,
         ROUND(AVG(p.minutes_survived), 1) AS avgMinutesSurvived, ROUND(AVG(g.turns)) AS avgTurns ${MINE} GROUP BY g.kind`,
    ),
    byStrategy: db.all(`SELECT g.strategy, g.kind, ${SCORE} ${MINE} GROUP BY g.strategy, g.kind ORDER BY winRate DESC`),
    byTurnOrder: db.all(
      `SELECT turn_order AS turnOrder, COUNT(*) AS players, ROUND(100.0 * SUM(place = 1) / COUNT(*), 1) AS winRate
       FROM players WHERE game_id IN (${WON_GAMES}) AND turn_order IS NOT NULL GROUP BY turn_order ORDER BY turn_order`,
    ),
    // Across all players, not just the bot: what tends to belong to whoever wins.
    properties: db.all(
      `WITH rent AS (SELECT space_index, SUM(amount) AS total FROM events e
          WHERE type = 'rent_paid' AND e.game_id IN (${WON_GAMES})
          GROUP BY space_index),
        games_scored AS (SELECT COUNT(*) AS n FROM games WHERE status = 'finished')
       SELECT s.name, s.grp AS "group", COUNT(*) AS acquired,
         ROUND(100.0 * SUM(p.place = 1) / COUNT(*), 1) AS winRate,
         ROUND(1.0 * COALESCE(rent.total, 0) / games_scored.n) AS rentPerGame
       FROM (${ACQUIRED}) a JOIN players p USING (game_id, player_id) JOIN spaces s USING (space_index)
         LEFT JOIN rent USING (space_index), games_scored
       WHERE a.game_id IN (${WON_GAMES}) GROUP BY s.space_index ORDER BY winRate DESC, rentPerGame DESC`,
    ),
    built: db.all(
      `SELECT grp AS "group", COUNT(*) AS builders, ROUND(100.0 * SUM(place = 1) / COUNT(*), 1) AS winRate
       FROM (SELECT DISTINCT e.game_id, e.player_id, s.grp, p.place FROM events e
          JOIN spaces s USING (space_index) JOIN players p USING (game_id, player_id)
          WHERE e.type = 'building_built' AND e.game_id IN (${WON_GAMES}))
       GROUP BY grp ORDER BY winRate DESC`,
    ),
  };
}

export function recentGames(db: StatsDb, limit = 15) {
  return db.all(
    `SELECT g.game_id AS gameId, g.kind, g.status, g.left_game AS leftGame, g.player_count AS players,
       p.place, p.points, g.duration_minutes AS gameMinutes, p.minutes_survived AS myMinutes,
       w.name AS winner, g.first_seen_at AS firstSeenAt
     FROM games g LEFT JOIN players p ON p.game_id = g.game_id AND p.is_me = 1
       LEFT JOIN players w ON w.game_id = g.game_id AND w.player_id = g.winner_id
     ORDER BY g.first_seen_at DESC LIMIT ?`,
    limit,
  );
}

export function totals(db: StatsDb) {
  return db.one(`SELECT COUNT(*) AS games, COALESCE(SUM(p.place = 1), 0) AS wins, COALESCE(SUM(p.points), 0) AS points ${MINE}`);
}

/** The range the true win rate is 95% likely to lie in (Wilson score interval), in percent. */
export function winRange(wins: number, games: number): [number, number] {
  if (games === 0) return [0, 100];
  const z = 1.96;
  const rate = wins / games;
  const scale = 1 + (z * z) / games;
  const centre = (rate + (z * z) / (2 * games)) / scale;
  const half = (z * Math.sqrt((rate * (1 - rate)) / games + (z * z) / (4 * games * games))) / scale;
  return [Math.max(0, Math.round(100 * (centre - half))), Math.min(100, Math.round(100 * (centre + half)))];
}

export function batches(db: StatsDb, limit = 5) {
  return db.all('SELECT * FROM batches ORDER BY id DESC LIMIT ?', limit).map((batch) => {
    const rows = db.all(
      `SELECT b.value, COALESCE(SUM(b.completed), 0) AS games, COALESCE(SUM(p.place = 1), 0) AS wins,
         SUM(b.completed = 0) AS unfinished, ROUND(AVG(p.place), 2) AS avgPlace, ROUND(AVG(g.turns)) AS avgTurns
       FROM batch_games b LEFT JOIN games g USING (game_id)
         LEFT JOIN players p ON p.game_id = b.game_id AND p.is_me = 1
       WHERE b.batch_id = ? GROUP BY b.value ORDER BY MIN(b.rowid)`,
      batch.id as number,
    );
    const results = rows.map((row) => {
      const games = Number(row.games);
      const wins = Number(row.wins);
      const [low, high] = winRange(wins, games);
      return {
        value: String(row.value), games, wins, winRate: games ? Math.round((100 * wins) / games) : null,
        low, high, avgPlace: row.avgPlace, avgTurns: row.avgTurns, unfinished: row.unfinished,
      };
    });
    const [best, next] = [...results].sort((a, b) => (b.winRate ?? -1) - (a.winRate ?? -1));
    // Ranges that do not overlap are a cautious sign of a real difference.
    const verdict = best && next && best.low > next.high
      ? `${best.value} is ahead by more than chance would explain`
      : 'No clear difference yet: the likely ranges overlap';
    return { id: batch.id, createdAt: batch.created_at, setting: batch.setting, opponents: batch.opponents, verdict, results };
  });
}
