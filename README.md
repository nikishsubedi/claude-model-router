# model-router

A Claude Code plugin that picks Haiku, Sonnet or Opus for each subagent and, if you turn it on, for the main session. It uses local rules, so it needs no Jev key, no paid API and no extra model call. Needs Node 18 or later. Tested on Claude Code 2.1.358. Main-session routing needs Claude Code 2.1.309 or later.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install model-router --marketplace nikishsubedi/claude-model-router
```

Answer `y` to add the marketplace, then pick a scope. From a shell instead:

```bash
claude plugin install model-router --marketplace nikishsubedi/claude-model-router
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `nikishsubedi/claude-model-router`, then Add plugin.

To remove it: `claude plugin uninstall model-router`.

### What the install review shows

Claude Code lists what a plugin can do when you install it. For this one:

- **"stats" runs a node command.** Only `node <plugin>/src/stats.mjs`, and only when you type `/model-router:stats`. Claude can't call it on its own.
- **A hook can rewrite every Agent call.** It sets the subagent's model and adds the escalation note. It never approves anything, so your permission settings still apply.
- **A hook reads every prompt you send.** It classifies the prompt on your machine. The text is never sent anywhere, and it's stored in the local log only if you turn on `logPromptText`.
- **"Hook tool.check (couldn't be checked, so it may approve or rewrite)".** Claude Code's install review doesn't read hooks modules yet, so it shows this for any plugin that has one. It even appears for a module that does nothing. This plugin's module (`hooks/register.ts`) hooks `prompt.submit`, `turn.step`, `turn.complete`, `session.compact` and `tool.call`. The `tool.call` hook only counts calls and failures in the main conversation: every call and its result pass through unchanged, and it never checks, approves or rewrites one. `claude plugin validate` reads the module and lists exactly what it hooks and calls.

## Main session

The main session usually uses most of your tokens. The router can pick its model for each turn, from the prompt you type. It ships in **shadow mode**: it logs what it would pick and changes nothing. To let it switch models, put this in `~/.claude/model-router/policy.json`:

```json
{ "mainSession": { "mode": "on" } }
```

The model you select with `/model` is the baseline. A prompt cache belongs to one model, so every switch re-reads the whole context at full price. The rules are built around that:

- It picks once per turn, from the prompt that started it, and never switches during a turn.
- It moves up straight away when a prompt needs a higher tier than the current one.
- It moves down only after 3 smaller prompts in a row, to the highest of the three, and only with room to spare: the context must be at least 20,000 tokens under that tier's limit. The limits are 90,000 tokens for Haiku and 120,000 for Sonnet, so it moves down to Haiku below 70,000 and to Sonnet below 100,000. Without that margin it could move down only to be forced back a turn later. If it can't read the context size, it doesn't move down. These limits apply only below the model you selected: after a hard prompt moved it up, 3 smaller prompts bring it back to your model at any context size.
- A short reply with no clear action ("yes", "continue", "do it", up to 200 characters) is rated by what it answers. If Claude's last reply ended by offering a next step ("Want me to fix the race condition?"), the reply takes that step's rating. Otherwise it takes the rating of your last clear request. Only the rating is kept, never Claude's text.
- An unclear prompt that can't be rated that way never moves it down: a reply that turns something down or pauses ("no", "wait", "hmm"), a long unclear prompt, or a "yes" with nothing before it. If the router had moved below your model, such a prompt brings it back to your model. It doesn't count towards the 3 in a row, and doesn't break the run either.
- If the router moved above your model and 2 unclear prompts in a row follow, with no clear prompt between, it goes back to your model. Set `unclearAfter` to 0 to turn this off.
- After a turn that struggled (3 failed tool calls, or 2 failed test, type-check, build or lint runs), the next turn goes at least one tier up. Interrupted turns and subagents' failures don't count.
- Right after the conversation is compacted, one smaller prompt is enough to move down: the prompt cache is being rebuilt anyway, so the switch costs nothing extra. The context limits still apply.
- If the router is on Haiku only because of routing and the context grows past 90,000 tokens, the next turn goes back to your model.
- When the chosen tier is your model's tier, the request goes out untouched, so a pinned version such as `claude-sonnet-5-5-20261001` is kept.
- Slash commands, background-task notifications and messages sent into a running turn are not classified. Those turns keep the current model.
- A model the policy doesn't name (Fable, for example) is left alone.
- If a routed request fails, routing stops for the rest of the session, and one line in the transcript says so. Anything else that goes wrong leaves your selected model in place.

Subagents are routed as before. The router also adds a note to some prompts, to get work done on the right model without switching the main session (a switch rebuilds the prompt cache):

- A complex prompt gets a note telling a smaller main model to hand the hard part to an Opus subagent.
- A clear read-only prompt (search, explain, summarise) gets a note telling the main model to hand it to a Haiku subagent when it means reading several files, and to answer directly when it is one small lookup. The subagent reads in a fresh, small context and reports back a short answer. It is skipped when the main model is already Haiku. Set `"hintOffloadSimple": false` to turn it off.

`/model-router:stats` counts these notes and the subagent runs sent to Haiku, so you can see whether the main model follows them.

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

Shadow mode logs what it would have picked and changes nothing. `off` disables it. Either one also covers the main session, whatever `mainSession.mode` says. Run `/model-router:stats` for subagent runs, blocked rate, time and cost by route, and for main-session turns by model, how often the model changed between turns, and what the turns cost. The main-session cost is priced from Claude Code's own session transcripts at the list prices in `policy.json`, so it covers only sessions whose transcript is still on disk. It shows the cost of the turns where the router changed the model, against the same tokens on the model you selected, and an estimate of the cache rebuilds the changes caused. Subagents the router leaves alone, such as forks (they share the parent's prompt cache, so they stay on its model), appear as `(not routed)` rows.

Subagent routes are logged to `~/.claude/model-router/log.jsonl`, with a hash of each task, not the text. Main-session choices go to `~/.claude/model-router/main/<session-id>.jsonl`: the selected and chosen model, the tier, the classifier's reasons, the context size, and whether a short reply was rated from context, a struggle raised the turn or a compaction allowed a move down. The prompt is logged only if you set `"logPromptText": true`; it stays on your machine.

To see what other settings would have chosen in your own sessions:

```bash
node <plugin>/src/replay.mjs --down-after=2
node <plugin>/src/replay.mjs --no-follow-ups --no-struggle --no-compaction
node <plugin>/src/replay.mjs --estimate-follow-ups   # for sessions logged before 0.3.0: an upper bound
```

## Configure

Put only the keys you want to change in `~/.claude/model-router/policy.json`:

```json
{ "models": { "complex": "sonnet" }, "routeAgents": ["general-purpose", "Explore", "my-agent"] }
```

Main-session keys, with their defaults:

```json
{ "mainSession": {
    "mode": "shadow", "downAfter": 3, "downLimits": { "simple": 90000, "standard": 120000 }, "downHeadroom": 20000,
    "unclearAfter": 2, "followUps": true, "followUpMaxLength": 200, "struggle": { "errors": 3, "failedChecks": 2 }, "logPromptText": false } }
```

`downAfter` is how many smaller prompts in a row it takes to move down. `downLimits` is the largest context, in tokens, a tier is used at after moving down. `downHeadroom` is how far under that limit the context must be to move down at all. The Haiku limit also decides when routed Haiku goes back to your model; the headroom doesn't apply to that. `followUps: false` treats every short reply as unclear, as before 0.3.0. `struggle` sets how many failures raise the next turn.

`policy.json` in this folder lists every key. Prices there are Anthropic's list prices as of 29 December 2026.

### Optional: ask a local model about unclear tasks

```json
{ "provider": { "type": "ollama", "url": "http://127.0.0.1:11434", "model": "qwen3:4b" } }
```

It is asked only when the rules are unsure, and Sonnet is used if it doesn't answer in 2.5 seconds. Only subagent routing asks it: it would add a delay before every main-session turn. To use Jev later, add it in `src/provider.mjs`. The Jev API is not free.

## Limits

- The rules read English keywords. They will get some tasks wrong. When a route looks wrong, add the task to `test/cases.mjs` and adjust `src/classify.mjs`.
- The router does not run your build or tests. A subagent that wrongly believes it succeeded will not be escalated.
- Setting `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` overrides the router.
- In the main session, the router chooses from the prompt that starts a turn, the end of Claude's last reply and how the last turn went. It doesn't see plan mode, so it can't tell planning from carrying out a plan.

## Test

```bash
node --test test/*.test.mjs   # rules, hook, main-session decisions, stats, failure cases
node test/holdout.mjs         # first run scored 16 of 18; two rules were fixed after that
claude plugin test .          # main-session routing through Claude Code's own engine
claude plugin validate .
```

`src/classify.mjs` has no dependencies or I/O, so another tool can import `classify(text)` directly.

## License

MIT. See [LICENSE](LICENSE).
