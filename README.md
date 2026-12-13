# claude-code-mods

Function-hook mods for [Claude Code](https://claude.com/claude-code): shell safety, secret guarding, session telemetry, context panels, and workflow tools. Each mod is an isolated plugin with its own tests, and you enable only the ones you want.

## Mods

### Security

| Mod | Description |
|---|---|
| `guarda` | Intercepts risky Bash commands (`rm -rf`, `git reset --hard`, force push, new dependencies) and asks for confirmation explaining the impact. |
| `lixeira` | Sends `rm` / `Remove-Item` targets to the trash instead of deleting them permanently (Windows Recycle Bin; `gio trash` on Linux). |
| `cofre` | Keeps API keys out of the conversation: `/chave` stores them in `.env`, secret file reads display only variable names, outputs are masked, and pasted keys are quarantined. |
| `colisao` | Asks before editing a file that another Claude session wrote in the last 30 minutes. |
| `atomic-commit-guard` | Blocks commits that mix top-level directories, violate Conventional Commits, or lack a `Co-Authored-By` trailer. |
| `universal-audit-log` | A hook on `*` that logs every event (tool calls, prompts, turns, fs/http/process calls from other plugins) with secret redaction. |

### Session & Context

| Mod | Description |
|---|---|
| `context-monitor` | Context weather and token usage above the prompt, replay and activity panels, plain-language explanation before each edit, and ai-memory notes. |
| `cache-frio` | Confirms before submitting a prompt to a large conversation whose prompt cache has gone cold. |
| `session-telemetry` | Timestamp on each response, TTFT and tok/s per step, and visual notice whenever the responding model switches. |
| `session-time-machine` | `/timemachine`: renders the session as a timeline of prompts, tool calls, and turn completions. |
| `turn-inspector` | Side pane displaying the session turn-by-turn: every model request and what it carried. |
| `clean-view` | Collapses each successful tool call into a single concise line (`Edit file +12 −3`); errors and in-flight calls retain the full block. |
| `webfetch-cache` | Serves repeated WebFetch requests (identical URL and prompt) directly from the session cache. |
| `reflexo` | Detects corrections and constraints in prompts, offering to save them as rules in `CLAUDE.md`. |

### Agents & Workflow

| Mod | Description |
|---|---|
| `agent-flow` | Live diagram of agent flow: main loop context, subagent tree, and context passed/returned by each agent. |
| `agent-radar` | One live line per running subagent above the prompt; `/radar` opens a pane with messages from each. |
| `delegation-dock` | Status line showing in-flight delegations (agy/codex/ollama) and any background command, a toast when each finishes, and an alert when agy returns empty. |
| `phase-tracker` | Tracks and displays the current development phase (Spec → Red Test → Surgical Code → Verification). |
| `next-prompts` | Band with 3 next-step suggestions from the local model on the ZimaOS server (Qwen4 35B-A3B on CPU on llama-server, OpenAI `/v1/chat/completions`, through the Vaio loopback proxy `127.0.0.1:11435`, Bearer key in `~/.config/next-prompts/ollama-key`; the transcript never leaves our machines; secrets redacted first: labelled ones such as `KEY=`, `Bearer`, `sk-`, `ghp_`, `--token`; a bare unlabelled token is not caught); click one to draft. |
| `git-sidebar` | Lazygit-style side pane: worktrees, local branches, branch switching, and worktree checkout. |
| `wait-quiz` | Quizzes a flashcard in a band above the prompt while Claude is working. |
| `meus-mods` | Central hub: quick-access bar above the prompt and `/mods` command displaying the status of each mod. |

## Installation

Requires Claude Code with function-hook mods support.

```bash
git clone https://github.com/Covre81/claude-code-mods.git ~/.claude/mods
```

Enable the mods by listing their absolute paths in `CLAUDE_CODE_PLUGIN_DIRS` inside `~/.claude/settings.json`. On Windows, paths are separated by `;`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "C:/Users/me/.claude/mods/guarda;C:/Users/me/.claude/mods/cofre;C:/Users/me/.claude/mods/session-telemetry"
  }
}
```

Order matters: the last plugin in the list sits closest to the engine. For instance, `lixeira` should come after `guarda` so `guarda` inspects the original `rm -rf` first.

Several mods include a command to toggle them on or off without restarting (`/webfetch-cache on|off`, `/radar-toggle`, `/telemetria`…); `/mods` displays the status of all mods.

## Development

Each mod follows the same structure:

```
<mod>/
  .claude-plugin/plugin.json   manifest
  .claude-plugin/types/        engine types (git-ignored, see below)
  hooks/hooks.json             hooks registered by the mod
  hooks/register.ts(x)         code
  hooks/*.test.ts(x)           tests
```

Engine types are not committed to the repository. To typecheck and test a mod, copy `.claude-plugin/types` from an existing mod or generate them with your Claude Code instance.

Tests run directly within Claude Code, not via vitest/jest:

```bash
claude plugin test guarda               # single mod
for d in */hooks/hooks.json; do claude plugin test "${d%%/*}"; done   # all mods
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), scoped to one mod per commit (enforced by `atomic-commit-guard`).

## Credits

Six mods (`agent-flow`, `git-sidebar`, `session-time-machine`, `turn-inspector`, `universal-audit-log`, `webfetch-cache`) originate from [davila7/claude-code-templates](https://github.com/davila7/claude-code-templates), and `agent-radar` originates from [hamzafer/claude-code-mods](https://github.com/hamzafer/claude-code-mods), both under the MIT License and adapted here. Copyright notices are preserved in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
