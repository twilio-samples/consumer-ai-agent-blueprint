/**
 * Entry point.
 *
 * Wiring order matters:
 *   1. one pino logger, shared by Fastify (`loggerInstance`) and TAC (`logger`)
 *   2. TAC in ConversationRelay-only mode + VoiceChannel
 *   3. our own Fastify instance handed to TACServer (`fastifyInstance`)
 *   4. TAC's built-in TwiML route moved off `/twiml` so the conference route
 *      can own it (TAC still serves /ws, the relay action callback and call events)
 *   5. an `onRoute` hook that adds auth to custom routes - registered BEFORE them:
 *        `config.twilioWebhook` -> Twilio signature validation
 *        `config.requireApiKey` -> Bearer DASHBOARD_API_KEY
 *   6. custom routes from `src/custom-routes`
 *   7. the agent's `onMessageReady` handler (placeholder reply + a DEMO stand-in
 *      for the LLM's bridge_primary_user tool call - see the fenced block)
 *   8. after start: close calls left "active" by a previous run that died mid-call
 */
import './quiet-warnings.js';
import 'dotenv/config';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import twilio from 'twilio';
import { TAC, TACConfig, TACServer, VoiceChannel } from 'twilio-agent-connect';
import { loadAppConfig } from './config.js';
import { customRoutes } from './custom-routes/index.js';
import { createApiKeyValidator } from './custom-routes/common/.utils/api-key-auth.js';
import { createTwilioSignatureValidator } from './custom-routes/common/.utils/twilio-signature.js';
import { getCallContext } from './custom-routes/conference/index.js';
import { createAgentTools } from './agent/tools.js';
import { matchBridgeIntent } from './agent/bridge-intent.js';
import { callContextCache } from './cache/call-context-cache.js';
import { removeExpired as removeExpiredCallerIds } from './custom-routes/caller-id/.utils/verified-caller-id.js';
import { leasedPool } from './db/caller-id-inventory.js';
import { reconcileActiveCalls } from './custom-routes/conference/.utils/reconcile-calls.js';
import { createChildLogger, logger } from './logger/index.js';

const log = createChildLogger('bootstrap');

/** TAC's default inbound TwiML route, relocated so it doesn't collide with `/twiml`. */
const TAC_DEFAULT_TWIML_PATH = '/tac/twiml';

async function main(): Promise<void> {
  const config = loadAppConfig();
  log.info(
    {
      publicDomain: config.publicDomain,
      twimlAppSid: config.twimlAppSid,
      outboundAmd: config.outboundAmd.enabled ? config.outboundAmd.mode : 'off',
    },
    'Configuration loaded',
  );

  // --- TAC (relay-only: no TWILIO_CONVERSATION_CONFIGURATION_ID) -----------
  const tac = await TAC.create({ config: TACConfig.fromEnv(), logger: createChildLogger('tac') });
  const voiceChannel = new VoiceChannel(tac);
  tac.registerChannel(voiceChannel);
  log.info({ orchestrator: tac.isOrchestratorEnabled() }, 'TAC initialised with voice channel');

  // --- Fastify with the custom logger --------------------------------------
  // Typed as FastifyBaseLogger so the instance matches TACServer's expected generics.
  const app = Fastify({ loggerInstance: logger as FastifyBaseLogger });
  // TAC registers formbody only if missing; registering it ourselves makes the
  // parsed body available to our signature preHandler on custom routes.
  await app.register(formbody);

  const validateTwilioSignature = createTwilioSignatureValidator({
    authToken: config.authToken,
    publicDomain: config.publicDomain,
    disabled: config.disableSignatureValidation,
  });

  const validateApiKey = createApiKeyValidator(config.dashboardApiKey);

  // Attach auth declared in route config. TAC's own routes validate internally
  // and set neither flag.
  app.addHook('onRoute', (route) => {
    const auth = route.config?.twilioWebhook
      ? { handler: validateTwilioSignature, kind: 'twilio-signature' }
      : route.config?.requireApiKey
        ? { handler: validateApiKey, kind: 'api-key' }
        : undefined;
    if (!auth) return;
    const existing = route.preHandler ? [route.preHandler].flat() : [];
    route.preHandler = [auth.handler, ...existing];
    log.info({ method: route.method, url: route.url, auth: auth.kind }, 'Route auth attached');
  });

  const server = new TACServer(tac, {
    fastifyInstance: app,
    port: config.port,
    host: config.host,
    webhookPaths: { twiml: TAC_DEFAULT_TWIML_PATH },
  });

  // --- Custom routes ---------------------------------------------------------
  const twilioClient = twilio(config.apiKey, config.apiSecret, { accountSid: config.accountSid });
  for (const module of customRoutes) {
    await module.register(app, { tac, voiceChannel, twilioClient, config });
    log.info({ module: module.name }, 'Custom route module registered');
  }

  // --- Agent -----------------------------------------------------------------
  // Placeholder agent: no LLM is connected, so every reply is a fixed message that
  // says so (apart from the DEMO bridge block below). Replace it with your LLM call;
  // `callContext.params` holds every /twiml query param (their keys are logged below).
  //
  // The agent's tools (bridge_primary_user, end_call, leave_call), created once and
  // shared by every call. With a real LLM, pass them in the request's tool list:
  // Object.values(tools).map((t) => t.toOpenAIFormat()). See src/agent/tools.ts.
  const tools = createAgentTools({ twilioClient, voiceChannel, config });
  const bridgeTool = tools.bridge_primary_user;

  tac.onMessageReady(async ({ conversationId, message, session }) => {
    const callContext = await getCallContext(session);
    log.info(
      {
        conversationId,
        conferenceName: callContext?.conferenceName,
        direction: callContext?.direction,
        externalCustomerId: callContext?.externalCustomerId,
        scenario: callContext?.callerIdScenario,
        paramKeys: Object.keys(callContext?.params ?? {}),
      },
      'Message ready',
    );

    // ========================================================================
    // DEMO ONLY: STAND-IN FOR AN LLM TOOL CALL (bridge_primary_user)
    // ------------------------------------------------------------------------
    // This blueprint is LLM-agnostic and is NOT connected to a model. With a
    // real LLM, the caller's message goes to the model together with the
    // `bridge_primary_user` tool, and the MODEL decides whether to call it,
    // for example when the business says "can I speak to the customer?".
    //
    // To show that flow end to end without a model, we do what the model
    // would do: match the caller's words against example bridge requests
    // (src/agent/bridge-intent.ts; add new wording to BRIDGE_INTENT_PHRASES).
    // On a confident match we invoke the SAME tool object the LLM would call,
    // with the same arguments. Everything after that is real: the bridge
    // logic dials the onboarded user into this conference.
    //
    // Once an LLM is connected, delete this block and the bridge-intent
    // module, and register `tools` with the model instead.
    // ========================================================================
    const intent = matchBridgeIntent(message);
    if (intent.matched && callContext) {
      log.info(
        { conferenceName: callContext.conferenceName, score: intent.score, matchedPhrase: intent.phrase },
        'DEMO: bridge intent matched - invoking bridge_primary_user as an LLM would',
      );

      // An LLM would see the call history and not bridge twice; the demo needs an explicit guard.
      // Read the cache, not `callContext`: the session holds a copy taken at call setup.
      const latest = await callContextCache.get(callContext.conferenceName);
      if (latest?.primaryUserBridgeRequestedAt) {
        return "I've already asked them to join. They should be on the line shortly.";
      }

      const result = (await bridgeTool.implementation({ conferenceName: callContext.conferenceName })) as {
        success: boolean;
        error?: string;
      };
      log.info({ conferenceName: callContext.conferenceName, result }, 'DEMO: bridge_primary_user tool result');

      if (result.success) {
        await callContextCache.patch(callContext.conferenceName, {
          primaryUserBridgeRequestedAt: new Date().toISOString(),
        });
        // If their leg then fails (busy, no answer, account limits), the bridge's
        // status callback tells the business; see bridge-primary-user/.utils/bridge-outcome.ts.
        return "Of course. I'm calling them now to bring them into this call. Please hold for a moment.";
      }
      // What the LLM would say back after reading the tool's error.
      return "I'm sorry, I wasn't able to reach them just now. Can I help with anything else, or take a message?";
    }
    // ===================== END DEMO: bridge tool stand-in =====================

    // No LLM connected: tell the caller what this demo can do.
    return (
      'This is a demo app and is not connected to an LLM. ' +
      'You can, however, ask me to bridge the customer I represent into the call.'
    );
  });

  // Expire business-with-proxy leases and remove expired on-behalf-of caller IDs
  // from the Twilio account. Single-process only (same constraint as SQLite).
  let sweeping = false;
  const leaseSweeper = setInterval(() => {
    if (sweeping) return; // caller ID removal makes API calls; don't overlap runs
    sweeping = true;
    void (async () => {
      try {
        const expired = leasedPool.expireDue();
        if (expired > 0) log.info({ expired }, 'Expired leases swept');
        const removed = await removeExpiredCallerIds(twilioClient);
        if (removed > 0) log.info({ removed }, 'Expired verified caller IDs removed');
      } catch (err) {
        log.error({ err }, 'Caller ID sweep failed');
      } finally {
        sweeping = false;
      }
    })();
  }, config.callerId.leaseSweepIntervalMs);
  leaseSweeper.unref();

  await server.start();
  log.info(
    {
      callerTwiml: `https://${config.publicDomain}/twiml`,
      agentTwiml: `https://${config.publicDomain}/conference/agent-twiml`,
      placeOutboundCall: `https://${config.publicDomain}/functions/place-outbound-call`,
    },
    'Server ready - point your phone number Voice URL at callerTwiml',
  );

  // If the last run died mid-call it never got `conference-end`, so those calls
  // still look active. Ask Twilio and close the ones that are over. Background:
  // it must never delay or break startup.
  void reconcileActiveCalls(twilioClient).catch((err: unknown) => log.error({ err }, 'Startup call reconcile failed'));
}

main().catch((err: unknown) => {
  log.fatal({ err }, 'Failed to start');
  process.exit(1);
});
