/**
 * Interactive prompts with defaults, for the setup scripts. No dependencies.
 *
 * Every question has a default (shown in brackets); Enter accepts it.
 * `--yes` accepts every default without asking (questions with no default fail
 * with a hint), so scripts can also run unattended, e.g. from a Claude skill.
 */
import { createInterface, type Interface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

export const acceptDefaults = process.argv.includes('--yes');

let rl: Interface | undefined;
function readline(): Interface {
  if (!stdin.isTTY && !acceptDefaults) {
    throw new Error('This script is interactive. Run it in a terminal, or pass --yes to accept every default.');
  }
  rl ??= createInterface({ input: stdin, output: stdout });
  return rl;
}

export function closePrompts(): void {
  rl?.close();
  rl = undefined;
}

/** Ask for text. `validate` returns an error message, or undefined if fine. */
export async function ask(
  question: string,
  opts: { default?: string; validate?: (v: string) => string | undefined } = {},
): Promise<string> {
  for (;;) {
    let answer: string;
    if (acceptDefaults) {
      if (opts.default === undefined) throw new Error(`No default for "${question}" - run without --yes, or set it in .env first.`);
      answer = opts.default;
    } else {
      const hint = opts.default ? ` [${opts.default}]` : '';
      answer = (await readline().question(`${question}${hint}: `)).trim() || opts.default || '';
    }
    const error = opts.validate?.(answer);
    if (!error) return answer;
    if (acceptDefaults) throw new Error(`${question}: ${error}`);
    console.log(`  ${error}`);
  }
}

/** Ask for a secret without echoing it. An existing value can be kept with Enter. */
export async function askSecret(question: string, opts: { existing?: string } = {}): Promise<string> {
  if (acceptDefaults) {
    if (!opts.existing) throw new Error(`No value for "${question}" - run without --yes, or set it in .env first.`);
    return opts.existing;
  }
  // Read raw keystrokes so nothing is echoed. Release readline first so it
  // doesn't also consume the input.
  closePrompts();
  const hint = opts.existing ? ` [keep current ${mask(opts.existing)}]` : '';
  stdout.write(`${question}${hint}: `);
  const answer = await new Promise<string>((resolve, reject) => {
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          done();
          return resolve(value);
        }
        if (ch === '\u0003') {
          done();
          return reject(new Error('Cancelled'));
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    const done = () => {
      stdin.off('data', onData);
      stdin.setRawMode?.(false);
      stdin.pause();
      stdout.write('\n');
    };
    stdin.on('data', onData);
  });
  return answer.trim() || opts.existing || '';
}

export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const answer = await ask(`${question} (${defaultYes ? 'Y/n' : 'y/N'})`, {
    default: defaultYes ? 'y' : 'n',
    validate: (v) => (/^(y|yes|n|no)$/i.test(v) ? undefined : 'Answer y or n'),
  });
  return /^y/i.test(answer);
}

/** Pick one of `choices` by number. Returns the chosen value. */
export async function choose<T>(question: string, choices: { label: string; value: T }[], defaultIndex = 0): Promise<T> {
  choices.forEach((c, i) => console.log(`  ${i + 1}) ${c.label}`));
  const answer = await ask(question, {
    default: String(defaultIndex + 1),
    validate: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= choices.length ? undefined : `Enter 1-${choices.length}`),
  });
  return choices[Number(answer) - 1]!.value;
}

/** "abcd…wxyz" style masking for showing which secret is set. */
export function mask(secret: string): string {
  return secret.length <= 8 ? '****' : `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

export const step = (n: number, total: number, title: string) => console.log(`\n[${n}/${total}] ${title}`);
export const ok = (msg: string) => console.log(`  ✓ ${msg}`);
export const warn = (msg: string) => console.log(`  ! ${msg}`);
