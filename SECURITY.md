# Security policy

## Supported versions

Only the `main` branch receives security fixes.

## Reporting a vulnerability

This is a personal project. Please don't open a public issue for a security problem.

Use GitHub's private vulnerability reporting: go to the repository's **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, and what you think the impact is. Expect an initial reply within a week.

## Scope

In scope:

- The Worker API (`worker/index.js`): authentication, input validation, and feed integrity.
- The web app (`public/`): script injection, framing, and content security policy.
- The ingestion pipeline (`ingest/`): secret handling and unsafe handling of fetched content.
- The GitHub Actions workflows (`.github/workflows/`).

Out of scope: third-party sources and their content, the Groq and Cloudflare services themselves, and findings that need access to your own secrets.

## Handling secrets

- Never commit `.dev.vars`, `.env` files, or tokens. `.gitignore` covers the common paths.
- Rotate a secret by setting a new value with `npx wrangler secret put <NAME>`, and updating the matching GitHub secret.
- Treat `DROP_SECRET` like a password. It lets anyone holding it add links to your feed.
