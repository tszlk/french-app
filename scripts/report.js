import 'dotenv/config';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { createLlmClient } from '../server/llm.js';
import { writeReport } from '../server/report.js';

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  await migrate(pool);
  const llm = createLlmClient(config.llm);
  const { jsonPath, mdPath } = await writeReport(pool, llm, { now: new Date(), tz: config.tz, dir: config.reportsDir });
  console.log(mdPath);
  console.log(jsonPath);
} catch (err) {
  console.error(`Report failed on ${maskUrl(config.databaseUrl)}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
