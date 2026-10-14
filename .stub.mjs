import http from 'node:http';
let n = 0;
http.createServer((req, res) => { let b=''; req.on('data', c => b += c); req.on('end', () => {
  const url = new URL(req.url, 'http://x'); const form = new URLSearchParams(b); const p = url.pathname.replace(/\/2010-04-01\/Accounts\/AC0+/, '');
  console.log('TWILIO', req.method, p.split('?')[0]);
  res.setHeader('content-type', 'application/json'); const send = (s, body) => { res.statusCode = s; res.end(JSON.stringify(body)); };
  if (p.startsWith('/v2/PhoneNumbers/')) return send(200, { phone_number: '+13125550100', valid: true, validation_errors: [], country_code: 'US', line_type_intelligence: { type: 'mobile', carrier_name: 'T-Mobile USA, Inc.', error_code: null }, identity_match: { first_name_match: 'exact_match', last_name_match: 'exact_match', summary_score: 100, error_code: null }, sim_swap: { error_code: 60606 } });
  if (p.endsWith('/Verifications')) return send(201, { sid: 'VE' + 'a'.repeat(32), status: 'pending' });
  if (p.endsWith('/VerificationCheck')) return send(200, { sid: 'VE' + 'a'.repeat(32), status: form.get('Code') === '123456' ? 'approved' : 'pending' });
  if (p.startsWith('/AvailablePhoneNumbers')) return send(200, { available_phone_numbers: [{ phone_number: '+15550009999' }], uri: '' });
  if (p === '/IncomingPhoneNumbers.json') return send(201, { sid: 'PN' + '9'.repeat(32), phone_number: form.get('PhoneNumber') });
  if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); }
  if (p === '/Calls.json') { n++; return send(201, { sid: 'CA' + String(n).padStart(32, '0'), status: 'queued' }); }
  send(404, { message: p });
}); }).listen(18099);
