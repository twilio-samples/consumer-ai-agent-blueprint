/**
 * Request body validation for onboarding routes (zod, already a TAC dependency).
 */
import { z } from 'zod';
import { LEGACY_TIERS, ONBOARDING_TIERS } from './types.js';

const E164 = /^\+[1-9]\d{6,14}$/;

export const externalCustomerIdSchema = z.string().trim().min(1).max(128);

const identitySchema = z
  .object({
    firstName: z.string().trim().max(128).optional(),
    lastName: z.string().trim().max(128).optional(),
    addressLine1: z.string().trim().max(256).optional(),
    addressLine2: z.string().trim().max(256).optional(),
    city: z.string().trim().max(128).optional(),
    state: z.string().trim().max(128).optional(),
    postalCode: z.string().trim().max(10).optional(),
    countryCode: z.string().trim().length(2).toUpperCase().optional(),
    nationalId: z.string().trim().max(128).optional(),
    dateOfBirth: z
      .string()
      .trim()
      .regex(/^\d{4}-?\d{2}-?\d{2}$/, 'dateOfBirth must be YYYYMMDD or YYYY-MM-DD')
      .optional(),
  })
  .strict();

export const newUserSchema = z
  .object({
    externalCustomerId: externalCustomerIdSchema,
    phoneNumber: z.string().trim().regex(E164, 'phoneNumber must be E.164, e.g. +15551234567'),
    // Old names (trial / full) are mapped to the current ones.
    tier: z.preprocess((v) => (typeof v === 'string' && LEGACY_TIERS[v]) || v, z.enum(ONBOARDING_TIERS)),
    termsVersion: z.string().trim().min(1).max(64),
    termsAcceptedAt: z.iso.datetime({ offset: true }),
    identity: identitySchema.optional(),
    otpChannel: z.enum(['sms', 'call']).default('sms'),
    /** Reserved for Device Intelligence (not implemented). */
    deviceIntelligenceToken: z.string().max(4096).optional(),
  })
  .strict();

export const verifyOtpSchema = z
  .object({
    externalCustomerId: externalCustomerIdSchema,
    code: z.string().trim().regex(/^\d{4,10}$/, 'code must be 4-10 digits'),
  })
  .strict();

export const resendOtpSchema = z
  .object({
    externalCustomerId: externalCustomerIdSchema,
    otpChannel: z.enum(['sms', 'call']).optional(),
  })
  .strict();

export type NewUserInput = z.infer<typeof newUserSchema>;

/** Flatten zod issues into a compact 400 payload. */
export function formatIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}
