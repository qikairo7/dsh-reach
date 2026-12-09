# Vulnerability reporting

English | [中文](SECURITY.md)

Report security issues through GitHub private vulnerability reporting. Do not open a public issue.

## Channel

The repository has GitHub private vulnerability reporting turned on. On the repository's Security page, click **Report a vulnerability** to submit a report. Only you and the maintainers can see the report.

## What to report

- A bypass of the private-network block on direct fetch: an internal address, a redirect, or DNS rebinding sends a request into the internal network.
- A credential leak: a key or a cookie reaches logs, cache keys, configuration files, or the packaged artifact.
- Data egress beyond the list in [Security boundaries](../docs/requirements/SAFETY.en.md): a host that the page does not list receives a query or a URL.
- Page content treated as an instruction: a body, a title, or a summary affects tool behavior.
- A known vulnerability in a dependency or in the packaged artifact.

## What to include in a report

Include the affected version (the `version` field in `package.json`), the DSH version, steps to reproduce, the actual output, and the scope of impact. Post the smallest reproduction. Do not post real keys, cookies, or session records.

## What happens next

Confirmation and discussion stay in the private channel, and details stay private until a fix ships. There is no published response time.
