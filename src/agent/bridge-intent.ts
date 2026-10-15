/**
 * DEMO ONLY: spot "please bring the customer into this call" without an LLM.
 *
 * In production the LLM decides when to call the `bridge_primary_user` tool.
 * This blueprint isn't wired to an LLM, so `onMessageReady` (src/index.ts)
 * uses this matcher to stand in for that decision. Delete it once a model
 * is plugged in.
 *
 * How the match works (lightweight and local; no model, no API calls):
 *   1. normalise: lower-case, expand contractions, strip punctuation
 *   2. rewrite multi-word phrases to one token ("account holder" -> person)
 *   3. map synonyms to a concept (connect / transfer / add -> CONNECT,
 *      bridge / patch / loop -> BRIDGE, customer / client / caller -> PERSON,
 *      talk / speak -> SPEAK)
 *   4. drop filler words (can, you, please, the, ...)
 *   5. gate: must ask to connect AND name the customer, or use an explicit
 *      bridge verb ("can you bridge?") - so "connect me to billing" never fires
 *   6. score each example phrase: mostly concept overlap (Dice), plus a little
 *      character-trigram similarity for wording that's close but not exact
 * The best score has to clear BRIDGE_INTENT_THRESHOLD.
 *
 * To teach it new wording, add an example to BRIDGE_INTENT_PHRASES. If the
 * new wording uses a new word, add it to SYNONYMS too.
 */

/** Example requests. Add to this list freely; the matcher is phrase-driven. */
export const BRIDGE_INTENT_PHRASES: readonly string[] = [
  'can you connect me to the customer you represent',
  'can you bridge in the original caller',
  'can you bridge',
  'can you bridge them in',
  'can I speak to the customer directly',
  'can I talk to the person you are calling for',
  'can I speak to the person you are calling on behalf of',
  'can you put the customer on the line',
  'can you add the customer to this call',
  'please bring the customer into the call',
  'I need to talk to your client',
  'can you patch them in',
  'can you loop in the customer',
  'can you conference in the customer',
  'transfer me to the account holder',
  'I need the account holder on the line',
  'get the customer on the phone',
];

/** Minimum score (0-1) to treat a message as a bridge request. */
export const BRIDGE_INTENT_THRESHOLD = 0.75;

/** Multi-word phrases rewritten to a single token before splitting. */
const MULTI_WORD: [RegExp, string][] = [
  [/\baccount holder\b/g, 'customer'],
  [/\bon behalf of\b/g, 'for'],
  [/\bperson you (?:are|re) (?:calling|acting) for\b/g, 'customer'],
  [/\b(?:customer|person|client) you represent\b/g, 'customer'],
  [/\bon the (?:line|phone|call)\b/g, 'join'],
  [/\binto (?:the|this) call\b/g, 'join'],
  [/\bto (?:the|this) call\b/g, 'join'],
];

/** Word -> concept. Unlisted words stay as themselves. */
const SYNONYMS: Record<string, string> = {
  // bring someone into the call: only means "bridge" when a person is named
  connect: 'CONNECT', transfer: 'CONNECT', put: 'CONNECT', add: 'CONNECT', bring: 'CONNECT',
  get: 'CONNECT', join: 'CONNECT', dial: 'CONNECT', ring: 'CONNECT', conference: 'CONNECT',
  // ...these mean "bridge" on their own ("can you bridge?", "patch them in")
  bridge: 'BRIDGE', patch: 'BRIDGE', loop: 'BRIDGE',
  // talk to someone
  speak: 'SPEAK', talk: 'SPEAK', chat: 'SPEAK',
  // the person the agent acts for
  customer: 'PERSON', client: 'PERSON', caller: 'PERSON', consumer: 'PERSON', user: 'PERSON',
  person: 'PERSON', them: 'PERSON', him: 'PERSON', her: 'PERSON', principal: 'PERSON',
  // qualifiers that don't change the meaning
  original: '', directly: '', direct: '', yourself: '', actual: '', real: '',
};

/** Filler words removed before scoring. */
const STOPWORDS = new Set(
  ('a an the to in into on of for with me my i we us you your can could would will please just ' +
    'is are be do does need want like let it this that now here there so okay ok hi hey also too ' +
    'possible able maybe quickly mind if').split(' '),
);

/** SPEAK + PERSON means the same as CONNECT + PERSON here ("can I talk to the customer"). */
function canonicalTokens(text: string): Set<string> {
  let s = text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\b(\w+)'re\b/g, '$1 are')
    .replace(/\b(\w+)'ll\b/g, '$1 will')
    .replace(/\bcan't\b/g, 'can not')
    .replace(/[^a-z\s]/g, ' ');
  for (const [pattern, replacement] of MULTI_WORD) s = s.replace(pattern, replacement);

  const tokens = new Set<string>();
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const mapped = word in SYNONYMS ? SYNONYMS[word] : word;
    if (mapped && !STOPWORDS.has(mapped)) tokens.add(mapped);
  }
  if (tokens.has('SPEAK')) {
    tokens.delete('SPEAK');
    tokens.add('CONNECT');
  }
  if (tokens.has('BRIDGE')) {
    tokens.delete('BRIDGE');
    tokens.add('CONNECT');
    tokens.add('EXPLICIT');
  }
  return tokens;
}

function dice<T>(a: Set<T>, b: Set<T>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const x of a) if (b.has(x)) shared++;
  return (2 * shared) / (a.size + b.size);
}

function trigrams(text: string): Set<string> {
  const s = ` ${text.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim()} `;
  const grams = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) grams.add(s.slice(i, i + 3));
  return grams;
}

export interface BridgeIntentMatch {
  matched: boolean;
  /** Best score across all phrases, 0-1. */
  score: number;
  /** The example phrase that scored best. */
  phrase: string;
}

// Pre-compute once: the phrases don't change at runtime.
const PREPARED = BRIDGE_INTENT_PHRASES.map((phrase) => ({
  phrase,
  tokens: canonicalTokens(phrase),
  grams: trigrams(phrase),
}));

/** Score a caller utterance against every example phrase and keep the best. */
export function matchBridgeIntent(message: string): BridgeIntentMatch {
  const tokens = canonicalTokens(message);
  const grams = trigrams(message);
  let best = { phrase: '', score: 0 };

  // Gate: it's only a bridge request if it asks to connect AND names the
  // customer, or uses an explicit bridge verb ("bridge", "patch", "loop in").
  // This keeps "connect me to billing" and "who is the customer?" out.
  const explicit = tokens.has('EXPLICIT');
  if (tokens.has('CONNECT') && (tokens.has('PERSON') || explicit)) {
    // EXPLICIT is a gate flag, not content; score on the rest.
    tokens.delete('EXPLICIT');
    for (const p of PREPARED) {
      const phraseTokens = new Set([...p.tokens].filter((t) => t !== 'EXPLICIT'));
      const score = 0.8 * dice(tokens, phraseTokens) + 0.2 * dice(grams, p.grams);
      if (score > best.score) best = { phrase: p.phrase, score };
    }
  }
  return { matched: best.score >= BRIDGE_INTENT_THRESHOLD, score: Number(best.score.toFixed(3)), phrase: best.phrase };
}
