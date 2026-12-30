import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';
import {
  parseReindexCliArgs,
  runMigrateMultilingualCli,
} from '../server/src/cli/migrateIndexMultilingual.js';

export { parseReindexCliArgs, runMigrateMultilingualCli };

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  dotenv.config({ path: path.resolve(__dirname, '../server/.env') });
  await runMigrateMultilingualCli(process.argv.slice(2));
}
