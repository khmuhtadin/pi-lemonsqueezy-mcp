# Security Policy

This pi extension spawns the `@yawlabs/lemonsqueezy-mcp` server as a child process via stdio transport.

## Credential handling

- The LemonSqueezy API key is read from the `LEMONSQUEEZY_API_KEY` environment variable at process start and forwarded to the child process.
- No credentials are written to disk by this extension.
- The child MCP server may log to stderr; configure `LEMONSQUEEZY_LOG` to control verbosity.

## Guardrails

Use the upstream guardrails via environment variables to limit the blast radius:

- `LEMONSQUEEZY_ALLOWED_STORE_IDS` — restrict which stores can be accessed
- `LEMONSQUEEZY_MAX_REFUND_AMOUNT_CENTS` — cap per-call refund amounts
- `LEMONSQUEEZY_DISABLE_CLASSES` — block entire authority classes (e.g. `money,recurring`)
- `LEMONSQUEEZY_DESTRUCTIVE_RATE_LIMIT` — rate limit destructive calls per minute

## Reporting vulnerabilities

Please report security issues privately through GitHub Security Advisories if available, or by contacting the maintainer.

Do not open public issues that include API keys, access tokens, npm tokens, or other secrets.
