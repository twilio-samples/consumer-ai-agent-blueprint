/**
 * Import FIRST in interactive scripts: keeps app logs (e.g. "SQLite database
 * ready") out of the prompts. Set LOG_LEVEL yourself to see them.
 */
process.env.LOG_LEVEL ??= 'warn';
import '../../quiet-warnings.js';
