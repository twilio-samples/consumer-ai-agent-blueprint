# Security policy

## This is not a production-ready solution

This blueprint is example code. It runs as a single process with a local SQLite database, has no LLM connected, and its defaults are demo defaults. Before you use any of it with real users, review it against your own security, compliance and legal requirements, including consent for calls made on a user's behalf, call recording, AI disclosure and data retention. The design and its controls are described in [docs/concepts/security.md](docs/concepts/security.md).

## Reporting a problem

This is example code, not a supported product. It has no security SLA and no private reporting channel. If you find a security problem in this repository, open a GitHub issue that describes the file or route, the steps to reproduce it and the impact you expect. Don't include real phone numbers, personal data or credentials, and don't publish a working exploit.

To report a vulnerability in a Twilio product or service itself, use Twilio's [Vulnerability Disclosure Program](https://www.twilio.com/en-us/security/vulnerability-disclosure-program).

## Scope

In scope: the code in this repository (the routes, the dashboard, the scripts, the Claude Code skills and plugin), and insecure patterns a reader might copy into their own product.

Out of scope: Twilio products and services themselves (use the Vulnerability Disclosure Program), findings that need a configuration different from the documented defaults, and denial of service by traffic volume.
