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
 *        `config.requireApiKey` -> Bearer FUNCTIONS_API_KEY
 *   6. custom routes from `src/custom-routes`
 *   7. the agent's `onMessageReady` handler
 */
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
import { removeExpired as removeExpiredCallerIds } from './custom-routes/caller-id/.utils/verified-caller-id.js';
import { leasedPool } from './db/caller-id-inventory.js';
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

  const validateApiKey = createApiKeyValidator(config.functionsApiKey);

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
  // Echo stub: proves the per-call params reached the ConversationRelay session.
  // Replace with your LLM call; `callContext.params` holds every /twiml query param.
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

    const paramSummary = Object.entries(callContext?.params ?? {})
      .map(([key, value]) => `${key} is ${value}`)
      .join(', ');
    return paramSummary
      ? `You said: ${message}. This call's parameters are: ${paramSummary}.`
      : `You said: ${message}.`;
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
}

main().catch((err: unknown) => {
  log.fatal({ err }, 'Failed to start');
  process.exit(1);
});
