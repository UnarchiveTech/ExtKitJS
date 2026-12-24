# extkit install-browser and install-device

Two commands: `install-browser` downloads a browser to develop and test with, and `install-device` puts a build on a connected phone or tablet.

## Download a browser

```bash
extkit install-browser chrome
extkit install-browser chrome@stable
extkit install-browser firefox@<version>
```

Downloads a browser into extkit's own cache, a folder under your user cache directory. It is [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) for `chrome`. `extkit dev --open`, `extkit start` and `extkit test` use it without being told, unless a flag, your config or an environment variable names another browser, and they download it themselves when it is missing. Run `install-browser` yourself to download it ahead of time, for example in a CI image.

Chrome takes `stable`, `beta`, `dev`, `canary` or an exact version such as `137.0.7151.68`. Any other value is rejected with exit code `1`. Progress goes to stderr, so `--json` keeps stdout parseable. On a terminal the download shows a progress bar with the percent and megabytes; in a pipe, in CI (`CI` is set), under `TERM=dumb` or with `--json` it prints plain lines instead. `--force` downloads again.

Where each browser comes from and how the download is checked:

| | Where it comes from | How it is checked | Unpacked with |
| --- | --- | --- | --- |
| Chrome | [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) | HTTPS from Google's hosts only, download length, and the executable must exist | Bun (zip, nothing else needed) |
| Firefox | Mozilla's release server | HTTPS from Mozilla's hosts only, and the file's SHA-256 against Mozilla's `SHA256SUMS` (no match, no install) | `tar` (Linux, needs xz), `hdiutil` (macOS), `7z` (Windows) |

The cache is `~/Library/Caches/extkit/browsers` (macOS), `%LOCALAPPDATA%\extkit\browsers` (Windows) or `$XDG_CACHE_HOME/extkit/browsers` (Linux, `~/.cache` by default). Set `EXTKIT_BROWSERS_DIR` to put it elsewhere, for example a CI cache folder. Delete a version's folder to remove it. Running the command again for a version you have does nothing. Chrome for Testing publishes no checksums, so its download is trusted on Google's HTTPS hosts and the checks above, not verified against a hash.

## Install a build on a device

```bash
extkit install-device --browser firefox-android
extkit install-device --browser firefox-android --device <id> --dry-run
```

Installs a build on a connected device. It builds first when `.extension/` has no build. Only some targets have a device hook: `firefox-android` (through `adb`), `safari` and `huawei-desktop`. For any other target it exits with `1` and says which are supported:

```text
Target "chrome" does not have a mobile/device install hook (supported: firefox-android, safari, huawei-desktop).
```

For Android, install the Android Platform Tools. Without `adb` in your `PATH` the command exits with `1` and says so. `--dry-run` prints what it would run without running it. `--device` picks a device when more than one is connected. To list them, use `extkit devices`.

| Flag | Meaning |
| :--- | :--- |
| `--browser, -b` | Target browser |
| `--device [id]` | The device to install on |
| `--from-build <dir>` | Install a build you already made |
| `--dry-run` | Show the commands only |
| `--force` | Download again (browser downloads) |
| `--json` | Machine-readable output |
