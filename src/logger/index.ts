/**
 * Application logger.
 *
 * A single pino instance shared by:
 *   - the Fastify server (passed as `loggerInstance`, replacing Fastify's default logger)
 *   - TAC (passed as `TAC.create({ logger })`, replacing TAC's internal logger)
 *   - every module in this app (via `createChildLogger('module-name')`)
 *
 * Output format:
 *   - development (NODE_ENV !== 'production'): human-readable, coloured output via pino-pretty
 *   - production: newline-delimited JSON, suitable for log shippers
 *
 * PII: TAC's `scrubObject` is applied to every log call (same hook TAC's own
 * logger uses), so phone numbers / emails are masked while SIDs stay readable.
 *
 * Environment:
 *   LOG_LEVEL        - pino level (falls back to TWILIO_LOG_LEVEL, then 'info')
 *   NODE_ENV         - 'production' disables pino-pretty
 *   LOG_PRETTY       - 'true' / 'false' to force pretty output on or off
 */
import { pino, type Logger, type LoggerOptions } from 'pino';
import { scrubObject } from 'twilio-agent-connect';

const isProduction = process.env.NODE_ENV === 'production';
const prettyOverride = process.env.LOG_PRETTY;
const usePretty = prettyOverride !== undefined ? prettyOverride === 'true' : !isProduction;

const level = process.env.LOG_LEVEL || process.env.TWILIO_LOG_LEVEL || 'info';

const options: LoggerOptions = {
  level,
  base: { service: 'consumer-ai-agent' },
  // Mask PII in every argument before pino serialises it.
  hooks: {
    logMethod(args, method) {
      const scrubbed = args.map((arg) =>
        typeof arg === 'object' && arg !== null ? scrubObject(arg) : arg,
      ) as Parameters<typeof method>;
      return method.apply(this, scrubbed);
    },
  },
  // Never let credentials reach the logs, even if an object containing them is logged.
  redact: {
    paths: [
      'authToken',
      'apiSecret',
      '*.authToken',
      '*.apiSecret',
      'req.headers.authorization',
      'req.headers["x-twilio-signature"]',
      // Onboarding identity inputs (sent to Twilio, never logged or stored)
      'identity',
      '*.identity',
      '*.nationalId',
      '*.dateOfBirth',
      '*.addressLine1',
      '*.addressLine2',
    ],
    censor: '[REDACTED]',
  },
  ...(usePretty && {
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:HH:MM:ss.l',
        ignore: 'pid,hostname,service',
        messageFormat: '{if module}[{module}] {end}{msg}',
        singleLine: false,
      },
    },
  }),
};

/** Root application logger. Prefer `createChildLogger` in modules. */
export const logger: Logger = pino(options);

/**
 * Create a logger scoped to a module. The `module` binding is rendered as a
 * `[module]` prefix in pretty mode and as a field in JSON mode.
 */
export function createChildLogger(module: string, bindings: Record<string, unknown> = {}): Logger {
  return logger.child({ module, ...bindings });
}

export type { Logger };
