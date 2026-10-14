/**
 * Repository for `onboarding_users`. Routes never write SQL directly, so the
 * storage backend can be swapped (see `src/db/index.ts`) without touching them.
 */
import type { OnboardingUser } from '../custom-routes/onboarding/.utils/types.js';
import { getDb } from './index.js';

interface Row {
  external_customer_id: string;
  phone_number: string;
  tier: string;
  possession_status: string;
  ownership_status: string;
  sim_swap_status: string;
  device_intel_status: string;
  line_type: string | null;
  line_type_carrier: string | null;
  check_details: string;
  terms_version: string | null;
  terms_accepted_at: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

function fromRow(row: Row): OnboardingUser {
  return {
    externalCustomerId: row.external_customer_id,
    phoneNumber: row.phone_number,
    tier: row.tier as OnboardingUser['tier'],
    possessionStatus: row.possession_status as OnboardingUser['possessionStatus'],
    ownershipStatus: row.ownership_status as OnboardingUser['ownershipStatus'],
    simSwapStatus: row.sim_swap_status as OnboardingUser['simSwapStatus'],
    deviceIntelStatus: row.device_intel_status as OnboardingUser['deviceIntelStatus'],
    lineType: row.line_type,
    lineTypeCarrier: row.line_type_carrier,
    checkDetails: JSON.parse(row.check_details) as OnboardingUser['checkDetails'],
    termsVersion: row.terms_version,
    termsAcceptedAt: row.terms_accepted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

export const onboardingUsers = {
  get(externalCustomerId: string): OnboardingUser | undefined {
    const row = getDb()
      .prepare('SELECT * FROM onboarding_users WHERE external_customer_id = ?')
      .get(externalCustomerId) as Row | undefined;
    return row ? fromRow(row) : undefined;
  },

  /** All records, newest first (dashboard). */
  list(): OnboardingUser[] {
    const rows = getDb().prepare('SELECT * FROM onboarding_users ORDER BY created_at DESC').all() as unknown as Row[];
    return rows.map(fromRow);
  },

  /** Hard-delete a record. Returns false if it didn't exist. */
  delete(externalCustomerId: string): boolean {
    const result = getDb().prepare('DELETE FROM onboarding_users WHERE external_customer_id = ?').run(externalCustomerId);
    return Number(result.changes) > 0;
  },

  /** Insert or fully replace a record (create, re-onboard, or upgrade). */
  upsert(user: OnboardingUser): void {
    getDb()
      .prepare(
        `INSERT INTO onboarding_users (
           external_customer_id, phone_number, tier,
           possession_status, ownership_status, sim_swap_status, device_intel_status,
           line_type, line_type_carrier, check_details,
           terms_version, terms_accepted_at, created_at, updated_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (external_customer_id) DO UPDATE SET
           phone_number = excluded.phone_number,
           tier = excluded.tier,
           possession_status = excluded.possession_status,
           ownership_status = excluded.ownership_status,
           sim_swap_status = excluded.sim_swap_status,
           device_intel_status = excluded.device_intel_status,
           line_type = excluded.line_type,
           line_type_carrier = excluded.line_type_carrier,
           check_details = excluded.check_details,
           terms_version = excluded.terms_version,
           terms_accepted_at = excluded.terms_accepted_at,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at`,
      )
      .run(
        user.externalCustomerId,
        user.phoneNumber,
        user.tier,
        user.possessionStatus,
        user.ownershipStatus,
        user.simSwapStatus,
        user.deviceIntelStatus,
        user.lineType,
        user.lineTypeCarrier,
        JSON.stringify(user.checkDetails),
        user.termsVersion,
        user.termsAcceptedAt,
        user.createdAt,
        user.updatedAt,
        user.expiresAt,
      );
  },
};
