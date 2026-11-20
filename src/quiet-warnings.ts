/**
 * Import FIRST in src/index.ts. Hides Node's ExperimentalWarning for
 * `node:sqlite` (harmless, and printed on some Node versions at startup).
 * Every other warning is still printed.
 */
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  console.warn(`${w.name}: ${w.message}`);
});
