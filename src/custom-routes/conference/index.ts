/**
 * Conference-mode call orchestration (inbound and outbound).
 *
 * The customer is placed in a conference and the AI agent joins as a second
 * participant via a TwiML App. This keeps the customer's leg free for later
 * orchestration (warm transfer, supervisor barge, hold) without dropping the AI.
 *
 *   Customer ─► POST /twiml?welcomeGreeting=...                 twiml.ts
 *                 │  cache params (direction, externalPhoneNumber) under CallSid
 *                 │  outbound + machine -> .utils/answering-machine.ts (no conference)
 *                 │  <Dial><Conference>CallSid</Conference></Dial>
 *                 ▼
 *   Twilio   ─► POST /conference/status  participant-join          status.ts
 *                 │  participants.create(to = app:AP...?conferenceName=CallSid)
 *                 ▼                                                .utils/agent-participant.ts
 *   Twilio   ─► POST /conference/agent-twiml?conferenceName=...    agent-twiml.ts
 *                 │  cached params -> TAC <ConversationRelay> + <Parameter conferenceName>
 *                 ▼
 *   Twilio   ═► WS /ws (TAC) setup.customParameters.conferenceName  .utils/session-context.ts
 *                 │  cache -> session.metadata.callContext
 *                 ▼
 *   Twilio   ─► POST /conference/status  conference-end -> evict     status.ts
 *
 * Every route here is a Twilio webhook (`config.twilioWebhook = true`), so
 * `src/index.ts` validates X-Twilio-Signature on each one, query string included.
 */
import type { CustomRouteModule } from '../types.js';
import { createAgentParticipantManager } from './.utils/agent-participant.js';
import { registerAgentTwimlRoute } from './agent-twiml.js';
import { bindCallContextToSessions } from './.utils/session-context.js';
import { registerStatusRoute } from './status.js';
import { registerTwimlRoute } from './twiml.js';

export { CONFERENCE_PATHS } from './.utils/paths.js';
export { setAnsweringMachineHandler, type AnsweringMachineHandler } from './.utils/answering-machine.js';
export { getCallContext } from './.utils/session-context.js';

export const conferenceRoutes: CustomRouteModule = {
  name: 'conference',

  register(app, ctx) {
    // Hand cached context to ConversationRelay sessions on the AI leg.
    bindCallContextToSessions(ctx.voiceChannel);

    const agentParticipant = createAgentParticipantManager(ctx);
    registerTwimlRoute(app, ctx);
    registerStatusRoute(app, ctx, agentParticipant);
    registerAgentTwimlRoute(app, ctx);
  },
};
