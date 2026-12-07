# Environment & Store Credentials

Everything `extkit publish` reads from the environment, plus `SOURCE_DATE_EPOCH` for reproducible archives.

Credentials are read from `process.env` only - there are no secret flags, and extkit never writes a value back. Export them in your shell or inject them from your CI secret store. `extkit publish` targets Chrome by default; the credential group for the selected `--target` must be complete.

## Chrome Web Store (`--target chrome`)

| Variable | Purpose |
| :--- | :--- |
| `CWS_EXTENSION_ID` | The store item ID of the extension (the ID in its Chrome Web Store dashboard URL) |
| `CWS_CLIENT_ID` | OAuth 2.0 client ID for the Chrome Web Store API |
| `CWS_CLIENT_SECRET` | Secret for that OAuth client |
| `CWS_REFRESH_TOKEN` | Refresh token for the Google account that owns the item |

extkit exchanges the refresh token at `https://oauth2.googleapis.com/token`, uploads the archive to `chromewebstore/v1.1/items/<id>`, then submits it for publishing. `--channel unlisted` publishes to `trustedTesters`; every other channel uses `default`. The OAuth client needs the `https://www.googleapis.com/auth/chromewebstore` scope.

Missing values produce:

```text
Missing Chrome Web Store credentials (extensionId, clientId, clientSecret, refreshToken).
```

## Firefox AMO (`--target firefox`)

| Variable | Purpose |
| :--- | :--- |
| `AMO_ADDON_ID` | The add-on slug or GUID on addons.mozilla.org |
| `AMO_JWT_ISSUER` | JWT issuer from the AMO API keys page |
| `AMO_JWT_SECRET` | JWT secret paired with that issuer |

extkit signs a short-lived HS256 JWT (`iss` = issuer, 5-minute expiry, unique `jti`) and sends it as `Authorization: JWT <token>` to the AMO v5 API. It uploads to `/api/v5/addons/upload/` and, with `--poll`, creates the version once AMO finishes validating.

`--against-store firefox` also uses this group: it fetches the currently published permissions from AMO and audits the new archive against them. Chrome has no equivalent because the Web Store API does not return `manifest.json`; use `--prev <manifest.json>` instead.

Missing values produce:

```text
Missing Firefox AMO credentials (addonId, jwtIssuer, jwtSecret).
```

## Microsoft Edge Add-ons (`--target edge`)

| Variable | Purpose |
| :--- | :--- |
| `EDGE_PRODUCT_ID` | Product ID from Partner Center |
| `EDGE_CLIENT_ID` | API client ID from Partner Center |
| `EDGE_API_KEY` | API key from Partner Center |

extkit uploads the archive to `api.addons.microsoftedge.microsoft.com/v1.1/products/<productId>/submissions/draft/package` with `Authorization: ApiKey <key>` and `X-ClientID: <clientId>`. With `--poll` it waits for the package operation to succeed, then submits the draft for review.

Missing values produce:

```text
Missing Edge Add-ons credentials (productId, clientId, apiKey).
```

## What `publish` does before uploading

1. **Build and pack when `--zip` is omitted.** extkit builds the archive target (`firefox` for `--target firefox`, otherwise `chrome`), then zips it to `<outDir>.zip` / `<outDir>.xpi`.
2. **Audit the archive.** The previous manifest is taken from `--prev`, then `--against-store`, then `.extkit/last-published-manifest-<target>[-<channel>].json`, then the legacy `.extkit/last-published-manifest.json`.
3. **Apply the gate.** Any `error` finding blocks the upload. Any permission escalation (API or host) also blocks it unless you pass `--allow-escalation`. See [Audit & Doctor Finding Codes](/guide/essentials/finding-codes).
4. **Validate credentials.** The credential check runs inside the publish call. `--dry-run` makes no network requests, but it still requires the complete credential group for the target.
5. **Record the release.** When the store reports `published` or `in_review`, the uploaded `manifest.json` is saved under `.extkit/` so the next publish audits against it automatically.

A full CI-style invocation:

```bash
# chrome
export CWS_EXTENSION_ID="<item-id>"
export CWS_CLIENT_ID="<oauth-client-id>"
export CWS_CLIENT_SECRET="<oauth-client-secret>"
export CWS_REFRESH_TOKEN="<refresh-token>"
bunx extkitjs publish --target chrome --zip dist/chrome-mv3.zip --poll

# firefox
export AMO_ADDON_ID="<addon-id>"
export AMO_JWT_ISSUER="<jwt-issuer>"
export AMO_JWT_SECRET="<jwt-secret>"
bunx extkitjs publish --target firefox --zip dist/firefox-mv3.xpi --poll

# edge
export EDGE_PRODUCT_ID="<product-id>"
export EDGE_CLIENT_ID="<client-id>"
export EDGE_API_KEY="<api-key>"
bunx extkitjs publish --target edge --zip dist/chrome-mv3.zip --poll
```

To check the pipeline without uploading, use `--dry-run`; it still audits the archive and validates that every required variable for the target is present.

## Reproducible archives (`SOURCE_DATE_EPOCH`)

`SOURCE_DATE_EPOCH` is the [reproducible-builds](https://reproducible-builds.org/specs/source-date-epoch/) timestamp variable. extkit's zip writer reads it when creating any archive:

- `extkit pack` (`.zip`, `.xpi`, `.crx`)
- the automatic pack step in `extkit publish`
- `extkit bundle` (the packaged archive and the optional source archive)

The value is an integer number of seconds since the Unix epoch. It becomes the DOS timestamp on every entry in the archive, so two packs of identical files produce byte-identical archives:

```bash
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) bunx extkitjs pack --browser chrome
```

Details:

- When the variable is unset or not purely digits, extkit uses its fixed default timestamp (1980-01-01), so archives are deterministic either way; setting it records the real source date.
- The year is clamped to the ZIP range, 1980-2107.
- DOS timestamps have two-second resolution.
- It changes archive metadata only, not the built file contents. Use `extkit verify-determinism` to check the build output itself.

## Security notes

- Treat the refresh token, AMO JWT secret and Edge API key as publishing credentials: store them in a CI secret manager, never in the repository, and rotate them if they leak.
- extkit never echoes credential values; errors name only the missing variables.
- Keep `.extkit/` out of version control - it holds session files and saved release manifests, not credentials.
- `extkit pack` refuses to include `key.pem` or `.env*` files in an archive.
