# rollup-plugin-chrome-extension fixtures

The plugin's own example extensions (`packages/rollup-plugin/__fixtures__/extensions` in https://github.com/crxjs/chrome-extension-tools, MIT, see `LICENSE.rollup-plugin-chrome-extension`), unchanged except:

- each has a `package.json` added (`rollup -c`, `rollup -c -w`, the plugin as a dev dependency), because the originals live inside the plugin's repository and a user project has one;
- the font files of `mv3-kitchen-sink` (1 MB) were left out.

Their `rollup.config.js` files use the plugin's test helpers for `input`, so the migrator finds the manifest by convention (`manifest.json`, `src/manifest.json`, `src/manifest.ts`).
