export type Route = { page: 'docs'; anchor: string | null } | { page: 'leaderboard' } | { page: 'admin' } | { page: 'game'; id: string | null };

/** What the address (`location.hash`) asks for: `#/docs`, `#/docs/<section>`, `#/leaderboard` or `#/game/<id>`. Anything else is the game page with no game chosen. */
export function parseRoute(hash: string): Route {
  const docs = /^#\/docs(?:\/(.+))?$/.exec(hash);
  if (docs) return { page: 'docs', anchor: docs[1] ? decodeURIComponent(docs[1]) : null };
  if (/^#\/leaderboard\/?$/.test(hash)) return { page: 'leaderboard' };
  if (/^#\/admin\/?$/.test(hash)) return { page: 'admin' };
  const game = /^#\/game\/([^/]+)/.exec(hash)?.[1];
  return { page: 'game', id: game ? decodeURIComponent(game) : null };
}
