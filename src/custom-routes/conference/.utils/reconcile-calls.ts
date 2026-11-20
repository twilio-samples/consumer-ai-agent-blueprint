/**
 * Close calls the app still thinks are active but Twilio says are over.
 *
 * Calls are "active" from `call.received` until a `conference.ended` (see
 * events.activeCalls). If the server dies mid-call, it never gets that event
 * and the call shows as active for hours. This asks Twilio for the business
 * leg's real status (the conference name IS its CallSid):
 *
 *   still queued / ringing / in-progress -> left alone (e.g. tsx watch restarted mid-call)
 *   completed / busy / failed / no-answer / canceled, or unknown to Twilio
 *     -> record `conference.ended` with data.source = 'reconcile' (append-only:
 *        nothing is deleted), and set the outbound attempt's final call_status
 *
 * Run at server startup (src/index.ts) and by `npm run reconcile`.
 */
import type { Twilio } from 'twilio';
import { callAttempts } from '../../../db/caller-id-inventory.js';
import { events, recordEvent } from '../../../db/events.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('reconcile-calls');

const LIVE_STATUSES = new Set(['queued', 'initiated', 'ringing', 'in-progress']);

export interface ReconcileResult {
  checked: number;
  closed: { conferenceName: string; twilioStatus: string }[];
  stillLive: string[];
  errors: { conferenceName: string; error: string }[];
}

export async function reconcileActiveCalls(twilioClient: Twilio, opts: { dryRun?: boolean } = {}): Promise<ReconcileResult> {
  const active = events.activeCalls();
  const result: ReconcileResult = { checked: active.length, closed: [], stillLive: [], errors: [] };

  for (const call of active) {
    const conferenceName = call.conferenceName;
    if (!conferenceName) continue;

    let twilioStatus: string;
    let endTime: string | undefined;
    try {
      const c = await twilioClient.calls(conferenceName).fetch();
      twilioStatus = c.status;
      endTime = c.endTime?.toISOString();
    } catch (err) {
      // Twilio doesn't know the call: it can't still be live.
      if ((err as { status?: number }).status === 404) twilioStatus = 'not_found';
      else {
        result.errors.push({ conferenceName, error: (err as Error).message });
        continue;
      }
    }

    if (LIVE_STATUSES.has(twilioStatus)) {
      result.stillLive.push(conferenceName);
      continue;
    }

    result.closed.push({ conferenceName, twilioStatus });
    if (opts.dryRun) continue;
    recordEvent({
      type: 'conference.ended',
      callSid: conferenceName,
      conferenceName,
      externalCustomerId: call.externalCustomerId,
      direction: call.direction,
      leaseId: call.leaseId,
      selectionId: call.selectionId,
      data: { source: 'reconcile', twilioStatus, twilioEndTime: endTime },
    });
    if (call.direction === 'outbound' && twilioStatus !== 'not_found') callAttempts.updateStatus(conferenceName, twilioStatus);
  }

  if (result.checked) {
    log.info(
      { checked: result.checked, closed: result.closed.length, stillLive: result.stillLive.length, errors: result.errors.length, dryRun: !!opts.dryRun },
      'Reconciled calls marked active against Twilio',
    );
  }
  return result;
}
