// Applies pending schema migrations and exits. The server also does this on boot.
// Image: `npm run migrate`. Dev: `npx tsx src/database/migrate.ts`.
import { closePool, initDatabase } from './index.js';

await initDatabase();
await closePool();
