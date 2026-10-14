const RC = require('twilio/lib/base/RequestClient'); const o = RC.prototype.request;
RC.prototype.request = function (x) { x.uri = x.uri.replace(/https:\/\/(api|lookups|verify)\.twilio\.com/, 'http://127.0.0.1:18099'); return o.call(this, x); };
