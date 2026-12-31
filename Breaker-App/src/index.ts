import { createDashboard } from './server.js';

const port = Number(process.env.UI_PORT ?? 4100);
createDashboard(port).listen(port, '127.0.0.1', () => console.log(`Breaker dashboard: http://localhost:${port}`));
