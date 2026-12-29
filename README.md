# model-router

A Claude Code plugin that picks Haiku, Sonnet or Opus for each subagent. It uses local rules, so it needs no Jev key, no paid API and no extra model call. Needs Node 18 or later. Tested on Claude Code 2.1.358.

## Install

Unzip it somewhere permanent, then:

```bash
claude plugin marketplace add /path/to/model-router
claude plugin install model-router@model-router-local
```

Restart Claude Code. To remove it: `claude plugin uninstall model-router@model-router-local`.

## Set your main session to Sonnet

A plugin hook cannot change the main session's model, and that session usually uses most of your tokens. The default there is Opus on most plans. Run `/model sonnet`, and the router will tell it to send hard diagnosis and design work to an Opus subagent.

## What it does

| Task | Model |
|---|---|
| Search, explain, summarise, typo, rename, docs | Haiku |
| Features, known bugs, tests, contained refactors, anything unclear | Sonnet |
| Unknown cause, concurrency, architecture, security review, risky changes across modules | Opus |

- An edit touching billing, auth, migrations, tenants or production never goes to Haiku.
- `Explore` is capped at Sonnet. `Plan` always gets Opus.
- If you or Claude name a model for a subagent, that choice stands. Agents you wrote yourself are not touched.
- Each routed task carries a note telling the subagent to stop and report `ROUTER_BLOCKED` if it can't finish or verify the work. The line names the next model up and asks for its findings to be passed on.
- If the router fails for any reason, Claude Code picks the model as it normally would.

## Try it safely first

```bash
MODEL_ROUTER_MODE=shadow claude
```

Shadow mode logs what it would have picked and changes nothing. `off` disables it. Run `/model-router:stats` for runs, blocked rate, time and cost by route.

The log is `~/.claude/model-router/log.jsonl`. It holds a hash of each task, not the text.

## Configure

Put only the keys you want to change in `~/.claude/model-router/policy.json`:

```json
{ "models": { "complex": "sonnet" }, "routeAgents": ["general-purpose", "Explore", "my-agent"] }
```

`policy.json` in this folder lists every key. Prices there are Anthropic's list prices as of 29 December 2026.

### Optional: ask a local model about unclear tasks

```json
{ "provider": { "type": "ollama", "url": "http://127.0.0.1:11434", "model": "qwen3:4b" } }
```

It is asked only when the rules are unsure, and Sonnet is used if it doesn't answer in 2.5 seconds. To use Jev later, add it in `src/provider.mjs`. The Jev API is not free.

## Limits

- The rules read English keywords. They will get some tasks wrong. When a route looks wrong, add the task to `test/cases.mjs` and adjust `src/classify.mjs`.
- The router does not run your build or tests. A subagent that wrongly believes it succeeded will not be escalated.
- Setting `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` overrides the router.

## Test

```bash
node --test test/*.test.mjs   # rules, hook, failure cases
node test/holdout.mjs         # first run scored 16 of 18; two rules were fixed after that
```

`src/classify.mjs` has no dependencies or I/O, so another tool can import `classify(text)` directly.
