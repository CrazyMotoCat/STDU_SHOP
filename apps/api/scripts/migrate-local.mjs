import { runOperator } from './operator-database.mjs';

await runOperator(process.argv[2], process.argv.slice(3));
