import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';
import { seedAdmin } from '../server/src/cli/seedAdmin.js';

export { seedAdmin };

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  dotenv.config({ path: path.resolve(__dirname, '../server/.env') });
  await seedAdmin(process.argv.slice(2));
}
