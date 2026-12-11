# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/HuginnIndustries/MailMinder/security/advisories/new)
("Report a vulnerability" on the repository's **Security** tab). Include:

- what is affected (component, endpoint, or file) and the version or commit;
- steps to reproduce, or a proof of concept;
- the impact you expect (data exposure, unintended mail actions, code execution, ...).

You should get an acknowledgement within a week. Fixes are released on `main`,
and the advisory is published once a fix is available.

## Scope notes

MailMinder is self-hosted software that reads untrusted email with an LLM agent.
Reports that are especially welcome:

- ways to make the agent take destructive mail actions without passing the
  approval gate (prompt injection through message content included);
- authentication bypasses on the API server (`MAILMINDER_TOKEN`) or the MCP
  server;
- leaks of stored secrets (IMAP password, LLM API key) through any API or log.

The server warns at startup when `MAILMINDER_TOKEN` is unset. Exposing it
beyond loopback without a token is a misconfiguration, not a vulnerability.

## Supported versions

Only the latest commit on `main` is supported.
