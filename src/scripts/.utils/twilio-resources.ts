/**
 * Twilio resources the app needs, each find-or-create (safe to re-run).
 * Shared by `npm run setup`, `npm run provision` and `npm run update-domain`.
 */
import twilio, { type Twilio } from 'twilio';
import { CONFERENCE_PATHS } from '../../custom-routes/conference/.utils/paths.js';
import { searchNumbers } from '../../custom-routes/provisioning/.utils/numbers.js';

export const DEFAULT_TWIML_APP_NAME = 'tac-conference-agent';
export const API_KEY_FRIENDLY_NAME = 'consumer-ai-agent-blueprint';

export const callerTwimlUrl = (domain: string) => `https://${domain}${CONFERENCE_PATHS.callerTwiml}`;
export const agentTwimlUrl = (domain: string) => `https://${domain}${CONFERENCE_PATHS.agentTwiml}`;

/** Check the Account SID + Auth Token; returns the account's name and type. */
export async function checkAccount(accountSid: string, authToken: string) {
  const client = twilio(accountSid, authToken);
  const account = await client.api.v2010.accounts(accountSid).fetch();
  return { client, friendlyName: account.friendlyName, type: account.type, status: account.status };
}

/**
 * Does this API key + secret still work on the account? Checked with a call the
 * app really makes (listing numbers). Not the Account resource: Standard API
 * keys aren't allowed to read it (70004), so that would reject a good key.
 */
export async function apiKeyWorks(accountSid: string, key: string, secret: string): Promise<boolean> {
  try {
    await twilio(key, secret, { accountSid }).incomingPhoneNumbers.list({ limit: 1 });
    return true;
  } catch {
    return false;
  }
}

/** Create a Standard API key. The secret is only ever returned here. */
export async function createApiKey(client: Twilio): Promise<{ sid: string; secret: string }> {
  const key = await client.newKeys.create({ friendlyName: API_KEY_FRIENDLY_NAME });
  return { sid: key.sid, secret: key.secret };
}

/** TwiML App for the AI's conference leg, matched by name. */
export async function provisionTwimlApp(client: Twilio, domain: string, friendlyName = DEFAULT_TWIML_APP_NAME) {
  const settings = { friendlyName, voiceUrl: agentTwimlUrl(domain), voiceMethod: 'POST' } as const;
  const [existing] = await client.applications.list({ friendlyName, limit: 1 });
  const app = existing ? await client.applications(existing.sid).update(settings) : await client.applications.create(settings);
  return { sid: app.sid, created: !existing };
}

/**
 * Verify Service for onboarding OTPs. Its friendly name is the brand users see:
 * "Your <brand> verification code is ...". `existingSid` is updated in place so
 * changing the brand doesn't create a second service; otherwise matched by name.
 */
export async function provisionVerifyService(client: Twilio, brand: string, existingSid?: string) {
  const settings = {
    friendlyName: brand,
    codeLength: 6,
    // Don't burn SMS on numbers that can't receive them. Twilio requires
    // lookupEnabled for this: create tolerates it missing, update rejects it (60200).
    lookupEnabled: true,
    skipSmsToLandlines: true,
    doNotShareWarningEnabled: true,
  };
  let sid = existingSid;
  if (sid) {
    // The configured service may have been deleted; fall back to name matching.
    sid = await client.verify.v2.services(sid).fetch().then((s) => s.sid, () => undefined);
  }
  sid ??= (await client.verify.v2.services.list()).find((s) => s.friendlyName === brand)?.sid;
  const service = sid ? await client.verify.v2.services(sid).update(settings) : await client.verify.v2.services.create(settings);
  return { sid: service.sid, created: !sid };
}

/** Voice-capable numbers on the account. */
export async function listVoiceNumbers(client: Twilio) {
  const numbers = await client.incomingPhoneNumbers.list({ limit: 200 });
  return numbers
    .filter((n) => n.capabilities?.voice)
    .map((n) => ({ sid: n.sid, phoneNumber: n.phoneNumber, friendlyName: n.friendlyName, voiceUrl: n.voiceUrl, voiceApplicationSid: n.voiceApplicationSid }));
}

/** Point a number's inbound calls at this app's /twiml. */
export async function setNumberVoiceUrl(client: Twilio, numberSid: string, domain: string): Promise<void> {
  await client.incomingPhoneNumbers(numberSid).update({ voiceUrl: callerTwimlUrl(domain), voiceMethod: 'POST', voiceApplicationSid: '' });
}

/** Buy one local voice number (US by default) pointed at this app. */
export async function buyMainNumber(client: Twilio, domain: string, country = 'US', areaCode?: string) {
  const [candidate] = await searchNumbers(client, { country, count: 1, areaCode });
  if (!candidate) throw new Error(`No ${country} numbers available${areaCode ? ` in area code ${areaCode}` : ''}`);
  const bought = await client.incomingPhoneNumbers.create({
    phoneNumber: candidate.phoneNumber,
    voiceUrl: callerTwimlUrl(domain),
    voiceMethod: 'POST',
    friendlyName: 'consumer-ai-agent-blueprint:main',
  });
  return { sid: bought.sid, phoneNumber: bought.phoneNumber };
}

/** Monthly price of a local number, for showing what pools will cost. undefined if unknown. */
export async function localNumberPrice(client: Twilio, country = 'US'): Promise<{ price: number; unit: string } | undefined> {
  try {
    const c = await client.pricing.v1.phoneNumbers.countries(country).fetch();
    const local = c.phoneNumberPrices.find((p) => (p.numberType ?? (p as { number_type?: string }).number_type) === 'local');
    const price = Number(local?.currentPrice ?? (local as { current_price?: number } | undefined)?.current_price);
    return Number.isFinite(price) && price > 0 ? { price, unit: c.priceUnit } : undefined;
  } catch {
    return undefined;
  }
}

/** Running ngrok tunnels (public host -> local port), if ngrok's local API answers. Never starts ngrok. */
export async function listTunnels(): Promise<{ domain: string; port?: number }[]> {
  try {
    const res = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as { tunnels?: { public_url?: string; config?: { addr?: string } }[] };
    return (body.tunnels ?? [])
      .filter((t) => t.public_url?.startsWith('https://'))
      .map((t) => ({
        domain: t.public_url!.replace(/^https:\/\//, '').replace(/\/$/, ''),
        port: Number(/:(\d+)$/.exec(t.config?.addr ?? '')?.[1]) || undefined,
      }));
  } catch {
    return [];
  }
}

/** The public host of a running ngrok tunnel, if any. */
export async function detectTunnelDomain(): Promise<string | undefined> {
  return (await listTunnels())[0]?.domain;
}

/** The port the app listens on (PORT, default 8000). */
export const appPort = (env: Record<string, string | undefined>) => Number(env.PORT || 8000);

/** If a running tunnel for `domain` forwards to a different port than the app, say so. */
export async function tunnelPortMismatch(domain: string, env: Record<string, string | undefined>): Promise<string | undefined> {
  const tunnel = (await listTunnels()).find((t) => t.domain === domain);
  const port = appPort(env);
  if (tunnel?.port && tunnel.port !== port) {
    return `the tunnel for ${domain} forwards to port ${tunnel.port}, but this app listens on ${port}. Restart the tunnel on ${port} (e.g. ngrok http --url=${domain} ${port}) or set PORT=${tunnel.port} in .env`;
  }
  return undefined;
}
