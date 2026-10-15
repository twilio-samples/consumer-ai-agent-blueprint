/**
 * Plain-English meanings for the Twilio error codes the onboarding checks can
 * return (Lookup 606xx, Verify 60xxx, REST 20404). Source: twilio.com/docs/api/errors.
 * Unknown codes still render; the tooltip just links to Twilio's page.
 */
export const TWILIO_ERRORS = {
  20404: { title: 'Not found', detail: 'No pending verification for this number: the code expired (10 minutes) or was already used. Resend a code.' },
  60200: { title: 'Invalid parameter', detail: 'Verify rejected a request parameter, usually a badly formatted phone number.' },
  60202: { title: 'Max check attempts reached', detail: 'Too many wrong codes were entered for this verification. Send a new code to try again.' },
  60203: { title: 'Max send attempts reached', detail: 'Too many codes were sent to this number in a short time. Wait before resending.' },
  60205: { title: 'SMS not supported by landline', detail: 'The number is a landline and can’t receive SMS. Use the call channel instead.' },
  60410: { title: 'Verification delivery blocked', detail: 'Verify blocked delivery to this number or prefix, typically fraud protection. Contact Twilio Support if it’s a genuine user.' },
  60600: { title: 'Unprovisioned or out of coverage', detail: 'The number isn’t provisioned, or is outside the coverage of the requested check.' },
  60601: { title: 'Authorization required for Canada', detail: 'Lookups on Canadian numbers need NPAC approval on the account.' },
  60605: { title: 'Verification delivery blocked', detail: 'Delivery to this destination was blocked, for example by Geo Permissions or fraud protection.' },
  60606: { title: 'Lookup package not enabled', detail: 'This Twilio account isn’t enabled for this Lookup package (for example SIM Swap or Identity Match). The check couldn’t run, so the result is unavailable rather than failed. Some packages need an approval form before use.' },
  60607: { title: 'Unsupported country', detail: 'This check isn’t available for numbers in this country.' },
  60608: { title: 'Lookup provider error', detail: 'A downstream data provider returned an error. Usually transient; try again later.' },
  60610: { title: 'Outside coverage', detail: 'The number is outside the coverage of this check, for example an unsupported carrier.' },
  60611: { title: 'Package quota reached', detail: 'The account has used its quota for this Lookup package (common during pilots). Contact Twilio Support to raise it.' },
  60612: { title: 'Not a mobile number', detail: 'This check only works on mobile numbers.' },
  60613: { title: 'Provider degradation', detail: 'The data provider for this check is degraded. Try again later.' },
  60616: { title: 'Rate limit exceeded', detail: 'Too many Lookup requests in a short time.' },
  60617: { title: 'Not enough parameters', detail: 'Identity Match needs at least one identity field (such as first name) to compare.' },
  60618: { title: 'Malformed parameter', detail: 'One of the identity fields was in the wrong format.' },
  60620: { title: 'SIM swap data incomplete', detail: 'The carrier didn’t return enough data to tell whether the SIM was swapped. Don’t retry; treat as unknown and use another check.' },
  60621: { title: 'Carrier information unavailable', detail: 'SIM swap data was returned, but the carrier name wasn’t.' },
  60624: { title: 'Trial account rate limit', detail: 'Trial accounts have a lower Lookup rate limit. Upgrade the account to remove it.' },
  60625: { title: 'Phone number cancelled', detail: 'The carrier reports the number as cancelled or deactivated. Ask the user to confirm their number.' },
  60626: { title: 'Phone number rate limit', detail: 'Too many lookups for this one number in a short time.' },
  60627: { title: 'Trial lookup quota exceeded', detail: 'The trial account has used its free Lookup quota.' },
  60699: { title: 'Lookup usage disabled', detail: 'Lookup has been disabled on this account. Contact Twilio Support.' },
};

export const twilioErrorUrl = (code) => `https://www.twilio.com/docs/api/errors/${code}`;
