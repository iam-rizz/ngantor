# @ngantor/claude-code

Claude Code hook adapter for [Ngantor](https://github.com/iam-rizz/ngantor), a pixel-art office where your AI agents go to work.

It sends what your Claude Code sessions are doing (coding, research, running commands, waiting for you) to your own Ngantor hub. The hook never slows Claude Code down: it uses a short timeout and always exits 0.

## Requirements

- Node.js 22 or newer
- A running Ngantor hub and an ingest token (`ngt_live_...`); see the [main README](https://github.com/iam-rizz/ngantor#readme)

## Install

```sh
npx @ngantor/claude-code install --url https://YOUR_HUB.workers.dev --token ngt_live_...
```

Options:

- `--detail none|basic|full` (default `basic`): how much task detail the hook sends. Detail is only shown to the signed-in admin; public visitors never see it.

The installer copies the hook to `~/.ngantor/hook.mjs`, writes `~/.ngantor/config.json` (mode 0600), and adds hook entries to `~/.claude/settings.json`. The first install saves the old file as `settings.json.ngantor-backup`. Your own hooks are left alone. Restart running Claude Code sessions afterwards.

## Uninstall

```sh
npx @ngantor/claude-code uninstall
```

This removes only the Ngantor entries. `~/.ngantor/hook.log` is kept.

## License

MIT
