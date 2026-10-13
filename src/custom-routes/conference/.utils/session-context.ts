/**
 * Binds a cached `CallContext` to the TAC ConversationRelay session.
 *
 * Timeline on the AI leg (TAC relay-only mode):
 *   1. WebSocket `setup` message  -> carries customParameters.conferenceName and
 *      the AI leg's CallSid. No TAC session exists yet.
 *   2. first `prompt`             -> TAC creates the session (conversationId =
 *      AI leg CallSid) and fires `webSocketConnected`.
 *   3. `onMessageReady`           -> your agent runs with `session`.
 *
 * So we start the cache lookup at (1), keyed by the AI leg CallSid, and copy the
 * result onto `session.metadata.callContext` at (2). `getCallContext(session)`
 * is the read API for agents: it returns the attached context, or waits for
 * the in-flight lookup in the unlikely case it hasn't resolved yet.
 *
 * Note: TAC's VoiceChannel holds one callback per voice event, so this module
 * owns `setup`, `webSocketConnected` and `webSocketDisconnected`. To react to
 * those events yourself, use the hooks on `bindCallContextToSessions()`.
 */
import type { ConversationId, ConversationSession, VoiceChannel } from 'twilio-agent-connect';
import { callContextCache, type CallContext } from '../../../cache/call-context-cache.js';
import { createChildLogger } from '../../../logger/index.js';
import { CONFERENCE_NAME_PARAM } from './call-params.js';

const log = createChildLogger('session-context');

/** Key under `session.metadata` where the call context is stored. */
export const CALL_CONTEXT_METADATA_KEY = 'callContext';

/** In-flight / resolved lookups keyed by the AI leg CallSid. */
const lookups = new Map<string, Promise<CallContext | undefined>>();

export interface SessionContextHooks {
  /** Called once the call context is attached to a TAC session. */
  onAttached?: (session: ConversationSession, context: CallContext | undefined) => void;
}

export function bindCallContextToSessions(voiceChannel: VoiceChannel, hooks: SessionContextHooks = {}): void {
  voiceChannel.on(
    'setup',
    ({ callSid, customParameters }: { callSid: string; customParameters?: Record<string, unknown> }) => {
      const conferenceName = customParameters?.[CONFERENCE_NAME_PARAM];
      if (typeof conferenceName !== 'string' || !conferenceName) {
        log.warn(
          { agentCallSid: callSid, customParameterKeys: Object.keys(customParameters ?? {}) },
          'ConversationRelay setup without conferenceName parameter - no call context will be attached',
        );
        return;
      }

      log.info({ agentCallSid: callSid, conferenceName }, 'ConversationRelay setup received, loading call context');
      const lookup = callContextCache.get(conferenceName).then(
        (context) => {
          if (context) {
            log.info(
              { agentCallSid: callSid, conferenceName, paramKeys: Object.keys(context.params) },
              'Call context loaded for ConversationRelay session',
            );
          } else {
            log.warn({ agentCallSid: callSid, conferenceName }, 'No cached call context for conference');
          }
          return context;
        },
        (err: unknown) => {
          log.error({ err, agentCallSid: callSid, conferenceName }, 'Failed to load call context');
          return undefined;
        },
      );
      lookups.set(callSid, lookup);
    },
  );

  voiceChannel.on('webSocketConnected', ({ conversationId }: { conversationId: string }) => {
    const session = voiceChannel.getConversationSession(conversationId as ConversationId);
    const lookup = session?.callSid ? lookups.get(session.callSid) : undefined;
    if (!session || !lookup) {
      log.debug({ conversationId }, 'WebSocket connected with no pending call context');
      return;
    }
    void lookup.then((context) => {
      if (context) {
        session.metadata[CALL_CONTEXT_METADATA_KEY] = context;
        log.info(
          { conversationId, conferenceName: context.conferenceName },
          'Call context attached to session.metadata',
        );
      }
      hooks.onAttached?.(session, context);
    });
  });

  voiceChannel.on('webSocketDisconnected', ({ conversationId }: { conversationId: string }) => {
    const session = voiceChannel.getConversationSession(conversationId as ConversationId);
    // Relay-only mode: conversationId is the AI leg CallSid.
    const callSid = session?.callSid ?? conversationId;
    if (lookups.delete(callSid)) {
      log.debug({ conversationId, agentCallSid: callSid }, 'Released pending call context lookup');
    }
  });
}

/**
 * Read the call context for a session. Prefer this over reading
 * `session.metadata` directly - it also covers the window between session
 * creation and the cache lookup resolving.
 */
export async function getCallContext(session: ConversationSession): Promise<CallContext | undefined> {
  const attached = session.metadata[CALL_CONTEXT_METADATA_KEY] as CallContext | undefined;
  if (attached) return attached;

  const lookup = session.callSid ? lookups.get(session.callSid) : undefined;
  if (!lookup) return undefined;

  const context = await lookup;
  if (context) session.metadata[CALL_CONTEXT_METADATA_KEY] = context;
  return context;
}
