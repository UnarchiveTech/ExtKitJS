# create-extkitjs

Start a browser extension with [ExtKitJS](https://unarchivetech.github.io/ExtKitJS/).

```bash
bun create extkitjs my-ext
cd my-ext
bun install
bun run dev
```

It runs `extkit init` with what you type after the name, so every option of `extkit init` works:

```bash
bun create extkitjs my-ext --template react-ts
```

`npm create extkitjs` and `pnpm create extkitjs` work too, as long as [Bun](https://bun.sh) is installed (the build tool runs on Bun; if it is missing you get instructions).

`extkit init --help` lists the templates.
