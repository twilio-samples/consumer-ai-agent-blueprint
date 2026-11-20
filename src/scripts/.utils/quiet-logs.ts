/**
 * Import FIRST in interactive scripts: keeps app logs (e.g. "SQLite database
 * ready") out of the prompts. Set LOG_LEVEL yourself to see them.
 */
process.env.LOG_LEVEL ??= 'warn';
// node:sqlite prints an ExperimentalWarning on some Node versions; it's harmless here.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});
