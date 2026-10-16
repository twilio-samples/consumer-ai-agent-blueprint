/**
 * Every tool the AI agent can call, in one list. Give these to your LLM:
 *
 *   const tools = createAgentTools({ twilioClient, voiceChannel, config });
 *   openai.chat.completions.create({ tools: Object.values(tools).map((t) => t.toOpenAIFormat()), ... })
 *   // or t.toAnthropicFormat() / t.toRealtimeFormat()
 *
 * Each takes `conferenceName` from the call context (getCallContext(session));
 * everything else is looked up server-side, so a tool can't touch another call.
 *
 *   bridge_primary_user - dial the person the agent acts for into this call
 *   end_call            - say goodbye and hang up; the call ends for everyone
 *   leave_call          - say goodbye and drop off; the others keep talking
 *
 * To run a tool yourself (as the demo does): `tools.leave_call.implementation({...})`.
 */
import type { Twilio } from 'twilio';
import type { VoiceChannel } from 'twilio-agent-connect';
import type { AppConfig } from '../config.js';
import { createBridgePrimaryUserTool } from '../custom-routes/functions/bridge-primary-user/index.js';
import { createEndCallTool } from '../custom-routes/functions/end-call/index.js';
import { createLeaveCallTool } from '../custom-routes/functions/leave-call/index.js';

export function createAgentTools(deps: { twilioClient: Twilio; voiceChannel: VoiceChannel; config: AppConfig }) {
  return {
    bridge_primary_user: createBridgePrimaryUserTool(deps.twilioClient, deps.config),
    end_call: createEndCallTool(deps.voiceChannel),
    leave_call: createLeaveCallTool(deps.twilioClient, deps.voiceChannel),
  };
}

export type AgentTools = ReturnType<typeof createAgentTools>;
