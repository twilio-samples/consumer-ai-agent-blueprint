/**
 * API client. Reads go to /dashboard/api/*; writes go to the real product
 * endpoints so the dashboard exercises exactly what an AI integration would.
 *
 * The DASHBOARD_API_KEY is held in sessionStorage (cleared when the tab
 * closes) and sent as a Bearer token on every request.
 */
const KEY_STORAGE = 'dashboard.apiKey';

export const auth = {
  get: () => sessionStorage.getItem(KEY_STORAGE),
  set: (key) => sessionStorage.setItem(KEY_STORAGE, key),
  clear: () => sessionStorage.removeItem(KEY_STORAGE),
};

/** Raised for non-2xx responses; carries the parsed body so callers can show `error` / `issues`. */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || body?.message || `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      authorization: `Bearer ${auth.get() ?? ''}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({}));
  // 2xx and 202 (pending verification) are both "the request worked".
  if (!res.ok) throw new ApiError(res.status, data);
  return { status: res.status, data };
}

const get = (path) => request('GET', path).then((r) => r.data);

export const api = {
  // --- reads (dashboard) ---------------------------------------------------
  stats: () => get('/dashboard/api/stats'),
  users: () => get('/dashboard/api/users'),
  auditSelections: () => get('/dashboard/api/audit/selections?limit=300'),
  auditCalls: () => get('/dashboard/api/audit/calls?limit=300'),
  auditLeases: () => get('/dashboard/api/audit/leases'),
  traceback: (query) => get(`/dashboard/api/traceback?${new URLSearchParams(query)}`),
  auditEvents: (filter = {}) => get(`/dashboard/api/audit/events?${new URLSearchParams({ limit: '300', ...filter })}`),
  activeCalls: () => get('/dashboard/api/calls/active'),
  pools: () => get('/provisioning/pools'),

  // --- writes (product endpoints) -------------------------------------------
  onboard: (body) => request('POST', '/onboarding/new-user', body),
  verifyOtp: (externalCustomerId, code) => request('POST', '/onboarding/verify-otp', { externalCustomerId, code }),
  resendOtp: (externalCustomerId, otpChannel) =>
    request('POST', '/onboarding/resend-otp', { externalCustomerId, ...(otpChannel && { otpChannel }) }),
  getUser: (externalCustomerId) => request('GET', `/onboarding/users/${encodeURIComponent(externalCustomerId)}`),
  deleteUser: (externalCustomerId) => request('DELETE', `/onboarding/users/${encodeURIComponent(externalCustomerId)}`),
  selectCallerId: (body) => request('POST', '/caller-id/selection', body),
  setSelectionGreetings: (selectionId, body) =>
    request('PATCH', `/caller-id/selection/${encodeURIComponent(selectionId)}/greetings`, body),
  placeCall: (body) => request('POST', '/functions/place-outbound-call', body),
  release: (body) => request('POST', '/caller-id/release', body),
  addPoolNumbers: (pool, body) => request('POST', `/provisioning/pools/${pool}/numbers`, body),
  deactivatePoolNumbers: (pool, phoneNumbers) =>
    request('POST', `/provisioning/pools/${pool}/numbers/deactivate`, { phoneNumbers }),
};
