---
description: Show which models subagents were routed to, blocked runs, and token cost
disable-model-invocation: true
allowed-tools: Bash(node:*)
---
Show this report to the user as is. Add nothing except a one-line comment if a blocked rate is above 15%.

!`node "${CLAUDE_PLUGIN_ROOT}/src/stats.mjs"`
