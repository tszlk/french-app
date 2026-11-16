// Validates seed/ without a database: `node scripts/validate-seed.js [substring]` prints the errors
// containing the substring (all of them when omitted), or `ok`, and exits 1 when it printed any.
import { SEED_DIR } from '../server/config.js';
import { loadSeed, validateSeed } from '../server/seed.js';

const filter = process.argv[2] ?? '';

let seed;
try {
  seed = await loadSeed(SEED_DIR);
} catch (err) {
  console.error(`Cannot load seed: ${err.message}`);
  process.exit(1);
}

const errors = validateSeed(seed).filter((error) => error.includes(filter));
if (errors.length) {
  for (const error of errors) console.log(error);
  console.log(`${errors.length} error(s)`);
  process.exitCode = 1;
} else {
  console.log('ok');
}
