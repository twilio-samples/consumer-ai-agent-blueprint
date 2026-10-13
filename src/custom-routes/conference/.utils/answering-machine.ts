/**
 * What to do when outbound AMD says a machine answered.
 *
 * Synchronous AMD: Twilio holds the `/twiml` answer webhook until it has
 * classified the answerer, so this runs INSTEAD of creating the conference.
 * Whatever TwiML the handler returns is what the machine gets.
 *
 * Current behaviour: do nothing - hang up silently.
 *
 * Extending it (e.g. leave a voicemail), call `setAnsweringMachineHandler()`
 * from `src/index.ts` before `server.start()`:
 *
 *   setAnsweringMachineHandler(async ({ context }) => {
 *     const vr = new twilio.twiml.VoiceResponse();
 *     vr.say(`Hi, this is Owl Loans calling about ${context.params.campaign}. Please call us back.`);
 *     vr.hangup();
 *     return vr.toString();
 *   });
 *
 * For voicemail, also set OUTBOUND_AMD_MODE=DetectMessageEnd so the message
 * starts after the beep instead of over the greeting.
 */
import type { CallContext } from '../../../cache/call-context-cache.js';
import { createChildLogger } from '../../../logger/index.js';
import { hangupTwiml } from '../../common/.utils/twiml.js';

const log = createChildLogger('answering-machine');

/** `AnsweredBy` values that mean a machine (or fax) picked up. */
const MACHINE_RESULTS = new Set([
  'machine_start',
  'machine_end_beep',
  'machine_end_silence',
  'machine_end_other',
  'fax',
]);

/**
 * True if AMD classified the answerer as a machine/fax. `human`, `unknown` and
 * a missing value (AMD off) all count as "attach the AI" - hanging up on a real
 * person is worse than the AI greeting a voicemail.
 */
export function isMachineAnswer(answeredBy: string | undefined): boolean {
  return !!answeredBy && MACHINE_RESULTS.has(answeredBy);
}

export interface AnsweringMachineEvent {
  /** Customer leg CallSid (also the would-be conference name). */
  callSid: string;
  /** Raw Twilio `AnsweredBy` value, e.g. `machine_end_beep`. */
  answeredBy: string;
  /** Cached call context (params, external number, direction). */
  context: CallContext;
}

/** Returns the TwiML to play to the machine. */
export type AnsweringMachineHandler = (event: AnsweringMachineEvent) => Promise<string> | string;

/** Default: no-op. Hang up without saying anything. */
const defaultHandler: AnsweringMachineHandler = ({ callSid, answeredBy }) => {
  log.info({ callSid, answeredBy }, 'Answering machine detected - default handler hangs up (no-op)');
  return hangupTwiml();
};

let handler: AnsweringMachineHandler = defaultHandler;

/** Replace the answering-machine behaviour. Call before `server.start()`. */
export function setAnsweringMachineHandler(next: AnsweringMachineHandler): void {
  handler = next;
}

/** Invoked by `twiml.ts`. Falls back to a silent hangup if the handler throws. */
export async function handleAnsweringMachine(event: AnsweringMachineEvent): Promise<string> {
  try {
    return await handler(event);
  } catch (err) {
    log.error({ err, callSid: event.callSid }, 'Answering machine handler failed; hanging up');
    return hangupTwiml();
  }
}
