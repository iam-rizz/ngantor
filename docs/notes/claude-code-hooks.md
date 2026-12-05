# Claude Code hook payloads (spike)

Claude Code version: `2.1.337 (Claude Code)`. Captured with `scripts/capture-hook.mjs` via `claude -p --model haiku` in a throwaway dir.
Fixtures: `packages/core/test/fixtures/claude-code/` (sanitized: home path `/home/user`, fake session id, field names untouched).
All 9 hooks fired except `Notification`, which is synthetic (`"_synthetic": true`; shape from https://code.claude.com/docs/en/hooks, `message` field not verified against the full reference). Every other fixture is a real capture.

## Common fields
`session_id`, `transcript_path`, `cwd`, `hook_event_name`; most also `prompt_id`, `permission_mode`, `effort` (`{level}`).

## 1. How is a failed tool signalled?
A separate hook: `PostToolUseFailure` (fires instead of `PostToolUse`). Fields: `tool_name`, `tool_input`, `tool_use_id`, `error` (string, e.g. `"Exit code 2\nls: cannot access ..."`), `is_interrupt` (boolean), `duration_ms`. There is no `tool_response`. A failing Bash does NOT produce `PostToolUse`. Successful `PostToolUse` carries `tool_response` (shape depends on tool) and `duration_ms`.

## 2. Subagent id at start and end?
Yes. `SubagentStart` and `SubagentStop` both carry `agent_id` (e.g. `a151f2f9ac96042ce`) and `agent_type` (`Explore`). `SubagentStart` has only: session_id, transcript_path, cwd, prompt_id, agent_id, agent_type (no tool_use_id, no description). `SubagentStop` adds `agent_transcript_path`, `last_assistant_message`, `stop_hook_active`, `background_tasks`, `session_crons`.
Link to the parent Agent tool call: `PostToolUse` of the `Agent` tool has `tool_response.agentId` (== `agent_id`) and `tool_use_id` (== the `PreToolUse` one). `PreToolUse` Agent has no agent id yet.
Parallel subagents: each gets its own distinct `agent_id`; start/stop events interleave. (Seen in raw capture only, no fixture.)

## 3. Subagent tool name
`Agent` (not `Task`). `tool_input`: `description`, `prompt`, `subagent_type` (e.g. `Explore`), optional `run_in_background`. `tool_response` (sync): `status: "completed"`, `agentId`, `agentType`, `content`, `toolsUsed`, usage fields.
Background subagent (when `run_in_background` omitted the model may still run it async): `PostToolUse` fires immediately with `tool_response.isAsync: true`, `status: "async_launched"`, `agentId`, and `SubagentStop` fires LATER (after the parent's next steps). So `PostToolUse Agent` does not always mean the subagent finished; `SubagentStop` is the reliable end.

## 4. Tool hooks inside a subagent
They carry the PARENT's `session_id` (only one session id seen across the whole run) and are distinguishable by extra fields `agent_id` and `agent_type` (present on PreToolUse/PostToolUse of tools run by a subagent, absent on the parent's own tool calls). Same `transcript_path` as parent. So without filtering, subagent tool calls would look like the parent's.

## Other
- `SessionStart`: `source` (`startup`). `SessionEnd`: `reason` (`other` in -p mode). `Stop`: `last_assistant_message`, `background_tasks`.
- `Notification` (docs): `notification_type` (`permission_prompt`, `idle_prompt`, ...), `message`.
- Raw hooks on subagent stop also include `background_tasks[].status` e.g. `running` for the async one. (Seen in raw capture only, no fixture.)

## Recommendation for Task 7
Strategy A. Child agent = `cc:<h>:<agent_id>`, created on `SubagentStart`, ended on `SubagentStop` (same `agent_id`). Tool hooks with `agent_id` present must NOT update the parent character (route to the child with that id, or ignore for 0.1a). `PreToolUse/PostToolUse` of tool `Agent` on the parent: treat as a parent "delegating" activity only; do not use PostToolUse Agent as end signal (async case).
