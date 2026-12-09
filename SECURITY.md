# Security policy

## This is not a production-ready solution

This blueprint is example code. It runs as a single process with a local SQLite database, has no LLM connected, and its defaults are demo defaults. Before you use any of it with real users, review it against your own security, compliance and legal requirements, including consent for calls made on a user's behalf, call recording, AI disclosure and data retention. The design and its controls are described in [docs/concepts/security.md](docs/concepts/security.md).

## Reporting a vulnerability

**Please don't report security vulnerabilities through public GitHub issues, pull requests or discussions.**

Report them, whether they're in this repository or in a Twilio product or service, through Twilio's [Vulnerability Disclosure Program](https://www.twilio.com/en-us/security/vulnerability-disclosure-program). Reports there reach Twilio's Product Security team, who triage them. Include the file or route affected, the steps to reproduce it and the impact you expect. Don't include real phone numbers, personal data or credentials.

This is example code, not a supported product: response times are set by the Vulnerability Disclosure Program, not by this repository. Give Twilio reasonable time to investigate before you disclose an issue publicly, and test only against your own Twilio account.

## Scope

In scope: the code in this repository (the routes, the dashboard, the scripts, the Claude Code skills and plugin), and insecure patterns a reader might copy into their own product.

Out of scope: findings that need a configuration different from the documented defaults, and denial of service by traffic volume.
