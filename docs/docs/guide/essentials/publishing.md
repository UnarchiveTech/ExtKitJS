# Publishing

This is the path from a working extension to a release in the stores, in order. The environment variables, flags and gate rules are in [Environment & Store Credentials](/guide/essentials/environment-and-credentials); this page tells you what to do and when.

## Before the first release

extkit updates an extension that already exists in a store. It does not create the store entry. Do these once by hand in each store's dashboard:

1. Create the item (Chrome Web Store developer dashboard, Firefox Add-on Developer Hub, Edge Partner Center). Upload a first package through the web form, and fill in the listing: description, screenshots, privacy answers, category.
2. Create API credentials for that item and keep them in your password manager or CI secrets. [Environment & Store Credentials](/guide/essentials/environment-and-credentials) lists the variables each store needs.
3. For Safari, create the app record in App Store Connect with the same bundle ID as your Xcode project. See [Safari](/guide/essentials/safari).

Listing text and screenshots stay in the dashboard; `extkit publish` uploads the package only.

## Every release

### 1. Raise the version

Every store refuses an upload whose `version` is not higher than the published one. Set it in `package.json` (or in `manifest.version` in `extkit.config.ts`) before you build. When extkit knows the published manifest, the audit warns with `VERSION_NOT_INCREASED` if you forgot.

### 2. Build and check

```bash
bunx extkitjs build --all
bunx extkitjs audit
```

`build` already runs the [build checks](/guide/essentials/build-checks) and stops on a missing permission. `audit` adds the release diff against the last version you published: new permissions, new sites, and what users will be asked on update. A new permission or site on an update can disable the extension for existing users until they accept it, so read the diff before you ship.

### 3. Pack

```bash
bunx extkitjs pack --browser chrome     # .zip, also used for Edge
bunx extkitjs pack --browser firefox    # .xpi
```

`pack` refuses to include `key.pem` or `.env*` files. Set `SOURCE_DATE_EPOCH` if you want two packs of the same files to be byte-identical.

### 4. Try it without uploading

```bash
bunx extkitjs publish --target chrome --dry-run
```

A dry run builds, packs, audits and checks that every credential variable is set. It sends nothing.

### 5. Publish

```bash
bunx extkitjs publish --target chrome --poll
bunx extkitjs publish --target firefox --poll
bunx extkitjs publish --target edge --poll
```

All stores in one run:

```bash
bunx extkitjs publish --targets chrome,firefox,edge --poll
bunx extkitjs publish --all --poll   # every store whose credentials are set
```

Each store is built, checked and uploaded in turn. A store that fails (an audit error, a rejected upload, missing credentials) does not stop the others; the run ends with a summary and exits with `1` if any store failed. `--zip` cannot be combined with several stores, and Safari is published on its own with `--target safari`.

Without `--zip`, `publish` builds and packs for you. `--poll` waits for the store to finish validating the package. The store's own review follows, and you cannot speed that up from here. `--channel unlisted` or `beta` uploads to a testers-only track where the store has one (Chrome: trusted testers). Firefox has only listed and unlisted, so `--channel beta` stops there with an error instead of publishing to everyone.

Two things stop an upload before it starts: any error-level audit finding, and any new permission or site. If the new permission is intended, pass `--allow-escalation`.

When the store accepts the package, extkit saves its `manifest.json` under `.extkit/`. The next release diffs against it, so keep `.extkit/` out of git but do not delete it on your release machine. (In CI, cache it or pass `--prev <manifest.json>`.)

### Firefox: source code review

If your Firefox build is not plain files you wrote (it is bundled or minified), AMO asks for the source. Run `extkit bundle` to create a reproducible source bundle. AMO builds it with the `build-for-amo` script in `package.json`, which `extkit init` adds, and compares the result with your package. See [Source code review](/guide/essentials/environment-and-credentials#source-code-review).

### Safari

Safari ships as an app, so it has its own command and needs macOS:

```bash
bunx extkitjs publish --target safari --team ABCDE12345
```

Run it with `--no-upload` first to check that archiving works. After the upload, finish in App Store Connect: attach the build to a version and submit it for review. See [Environment & Store Credentials](/guide/essentials/environment-and-credentials#safari-app-store-connect-target-safari).

## Publish from CI

```bash
bunx extkitjs publish --init-ci
```

This writes `.github/workflows/store-publish.yml`. It builds, packs and audits on every pull request and uploads the packages as an artifact, so you can install them before merging. Pushing a tag that starts with `v` publishes to each store whose secrets you added; a store with no secrets is skipped. The credentials are only given to the publish step, not to `bun install` or the build. For Safari use `publish --init-ci --target safari`, which writes a separate workflow that runs on a macOS runner.

A release then looks like this:

```bash
# raise the version in package.json, commit, then
git tag v1.4.0
git push origin v1.4.0
```

## Checking an update before users get it

Before you publish, install the packed archive in a clean browser profile as a user would: `extkit install-browser chrome` downloads a test browser, and `extkit start` launches it with your production build. To test an update (not a fresh install), install the previous release first, then the new one, and check that stored data and permissions behave. The release diff tells you what to expect.

## See also

- [Environment & Store Credentials](/guide/essentials/environment-and-credentials): every variable, flag and gate rule
- [Build Checks](/guide/essentials/build-checks) and [Finding Codes](/guide/essentials/finding-codes)
- [Safari](/guide/essentials/safari)
- [Dev Server & Live Reload](/guide/essentials/dev-and-testing)
