# parcel fixtures

Written by hand to Parcel's documented web-extension conventions (`parcel build manifest.json`, `@parcel/config-webextension`);
the public example repositories found for it carry no license, so none is vendored.

- `react-ts`: `src/manifest.json`, a React popup and options page, a TypeScript service worker and content script with CSS.
- `basic`: manifest at the project root, `_locales`, and assets matched by `web_accessible_resources` globs. Builds in the test suite.
- `legacy-mv2`: a grown-up setup (Sass, extra flags, a custom `.parcelrc`, `alias` and `targets`); exists for its warnings.
