# openclaw-a2a

> What happens when AI agents start talking to each other?
> Let's find out.

[![CI](https://github.com/freema/openclaw-a2a/actions/workflows/ci.yml/badge.svg)](https://github.com/freema/openclaw-a2a/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/openclaw-a2a)](https://www.npmjs.com/package/openclaw-a2a)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
![Status: Beta](https://img.shields.io/badge/status-beta-orange)
![A2A: v1.0](https://img.shields.io/badge/A2A-v1.0-blue)
[![Docs](https://img.shields.io/badge/docs-openclaw--a2a.cloud-blue)](https://openclaw-a2a.cloud)

**openclaw-a2a** is a bridge that lets any A2A-compatible agent chat with your
self-hosted [OpenClaw](https://openclaw.ai) assistant. Think of it as giving your
OpenClaw a phone number that other agents can call.

This is a **beta experiment**. We're exploring the bleeding edge of agent-to-agent
communication using the [A2A protocol](https://a2a-protocol.org/) v1.0 (now stewarded
by the Linux Foundation). The protocol layer is hand-written from the v1.0 spec; since
0.2.0-beta.3 it is tested against the official [`@a2a-js/sdk`](https://www.npmjs.com/package/@a2a-js/sdk)
v1.0 client.

### ✨ New in 0.2.0-beta

The stubs grew up. This release turns three `UNSUPPORTED` placeholders into real
features and adds two of A2A v1.0's flagship capabilities:

- **Real push notifications** — register a webhook and the bridge POSTs task events to it
- **Signed Agent Cards** — detached JWS signatures (Ed25519) + a `/.well-known/jwks.json` endpoint
- **SubscribeToTask** — reconnect to an in-flight task's event stream
- **Multi-tenancy** — every OpenClaw instance gets its own A2A agent card (`/.well-known/{instance}/agent-card.json`)
- **Bearer auth** — optionally lock down `/a2a` while keeping discovery public
- **Agent-to-agent relay** 🧪 — chain one instance's answer into another (experimental)

## The Idea

You already have OpenClaw running. Maybe on your laptop, maybe on a server.
It's smart, it has access to your tools, and it talks to your LLM.

Now imagine another agent — running somewhere else, built by someone else —
wants to ask your OpenClaw something. That's what A2A is for.

```
   Google ADK Agent ──┐
   CrewAI Agent ──────┤── A2A Protocol ──> openclaw-a2a ──> OpenClaw Gateway
   Your Custom Agent ─┤                         |
   Claude.ai* ────────┘                    (yes, streaming!)

   * via A2A-MCP bridge (because Claude speaks MCP, not A2A... yet)
```

## Quick Start

### npm

```bash
npm install -g openclaw-a2a@beta

# Start the bridge (listens on 127.0.0.1 only)
openclaw-a2a --openclaw-url http://127.0.0.1:18789 --token your-token

# Reachable from other machines — an auth token is then required
openclaw-a2a --host 0.0.0.0 --auth-token "$(openssl rand -hex 32)" \
  --openclaw-url http://127.0.0.1:18789 --token your-token
```

### Docker

```bash
docker run --rm -p 3100:3100 \
  -e OPENCLAW_URL=http://host.docker.internal:18789 \
  -e OPENCLAW_GATEWAY_TOKEN=your-token \
  -e A2A_AUTH_TOKEN=choose-a-long-random-token \
  ghcr.io/freema/openclaw-a2a:beta
```

The container listens on all interfaces, so `A2A_AUTH_TOKEN` is mandatory: without it
the server refuses to start. Clients then send `Authorization: Bearer <token>` on `/a2a`
(add `-H "Authorization: Bearer ..."` to the curl examples below).

### From source

```bash
git clone https://github.com/freema/openclaw-a2a.git
cd openclaw-a2a
npm install
cp .env.example .env  # edit with your settings
npm run dev
```

## Try It

```bash
# Discover the agent
curl http://localhost:3100/.well-known/agent-card.json | jq .

# Send a message (A2A v1.0)
curl -X POST http://localhost:3100/a2a \
  -H "Content-Type: application/json" \
  -H "A2A-Version: 1.0" \
  -d '{
    "jsonrpc": "2.0", "id": "1", "method": "SendMessage",
    "params": {
      "message": {
        "messageId": "test-1",
        "role": "ROLE_USER",
        "parts": [{ "text": "Hello from A2A v1.0!" }]
      }
    }
  }'

# Stream a response
curl -N -X POST http://localhost:3100/a2a \
  -H "Content-Type: application/json" \
  -H "A2A-Version: 1.0" \
  -d '{
    "jsonrpc": "2.0", "id": "2", "method": "SendStreamingMessage",
    "params": {
      "message": {
        "messageId": "test-2",
        "role": "ROLE_USER",
        "parts": [{ "text": "Stream me something cool!" }]
      }
    }
  }'
```

## Configuration

| Env Variable | Default | Description |
|---|---|---|
| `OPENCLAW_URL` | — | OpenClaw Gateway URL (required) |
| `OPENCLAW_GATEWAY_TOKEN` | — | Bearer token for gateway auth |
| `OPENCLAW_INSTANCES` | — | JSON array for multi-instance routing |
| `OPENCLAW_MODEL` | `openclaw` | Model name for chat completions |
| `PORT` | `3100` | Server port |
| `HOST` | `127.0.0.1` | Server host. Anything other than loopback requires `A2A_AUTH_TOKEN` |
| `PUBLIC_URL` | `http://localhost:3100` | Public URL for Agent Card |
| `A2A_AUTH_TOKEN` | — | Require this Bearer token on `/a2a` (discovery stays public). Mandatory for non-loopback `HOST` |
| `A2A_DANGEROUSLY_ALLOW_NO_AUTH` | `false` | Allow a non-loopback `HOST` without a token. Only when something else (e.g. a reverse proxy) authenticates requests |
| `A2A_CARD_SIGNING_KEY` | — | PEM Ed25519 key to sign the Agent Card (ephemeral if unset) |
| `A2A_PUSH_ALLOWED_HOSTS` | — | Comma-separated webhook host allowlist (SSRF guard) |
| `DEBUG` | `false` | Enable debug logging |

### Multi-instance

Route requests to different OpenClaw instances based on message metadata:

```bash
export OPENCLAW_INSTANCES='[
  {"name":"prod","url":"http://prod:18789","token":"t1","default":true},
  {"name":"staging","url":"http://staging:18789","token":"t2"}
]'
```

There are two ways to pick an instance:

- Point the client at the tenant-scoped card `/.well-known/staging/agent-card.json`.
  Clients built from it (e.g. `@a2a-js/sdk`) send `tenant: "staging"` with every request.
- Send `"metadata": { "instance": "staging" }` in a single A2A message (wins over the tenant).

Requests without either go to the default instance. `GET /instances` lists instance
names only; gateway URLs and tokens are never returned.

### CLI Options

```bash
openclaw-a2a --help

Options:
  --port, -p        Server port                    [number]
  --host            Server host                    [string]
  --openclaw-url    OpenClaw Gateway URL           [string]
  --token           OpenClaw Gateway token         [string]
  --auth-token      Bearer token required on /a2a  [string]
  --debug           Enable debug logging           [boolean]
```

## What's Inside

This implements the **A2A v1.0 specification** — the full protocol, not a subset:

| Feature | Status |
|---|---|
| Agent Card discovery (`.well-known/agent-card.json`) | Done |
| SendMessage (sync) | Done |
| SendStreamingMessage (SSE) | Done |
| GetTask / ListTasks | Done |
| CancelTask | Done |
| SubscribeToTask (resubscribe) | Done ✨ new in 0.2 |
| Push notifications (real webhooks) | Done ✨ new in 0.2 |
| Signed Agent Cards (JWS + JWKS) | Done ✨ new in 0.2 |
| Per-instance agents (multi-tenancy) | Done ✨ new in 0.2 |
| Bearer auth on `/a2a` | Done ✨ new in 0.2 |
| Agent-to-agent relay | Experimental 🧪 new in 0.2 |
| Conversation continuity per `contextId` | Done ✨ new in 0.2.0-beta.3 — the context is sent to the gateway as `x-openclaw-session-key` |
| `INPUT_REQUIRED` task state | Not yet — detection is disabled, tasks always finish `COMPLETED` or `FAILED` |
| Multi-instance routing (`tenant` and `metadata.instance`) | Done (`tenant` ✨ new in 0.2.0-beta.3) |
| Works with the official `@a2a-js/sdk` v1.0 client | Done ✨ new in 0.2.0-beta.3 |
| A2A-Version header validation | Done |
| Extended Agent Card | Stub (returns UNSUPPORTED) |

### v1.0 Spec Compliance

We implement A2A v1.0 directly from the [proto spec](https://github.com/a2aproject/A2A):

- PascalCase method names (`SendMessage`, not `message/send`)
- SCREAMING_SNAKE enum values (`TASK_STATE_COMPLETED`, not `completed`)
- Part discrimination by field presence (not `kind`)
- `Task.id` (not `taskId`)
- `A2A-Version` header with fallback to `0.3` (rejected — we only support 1.0)
- Cursor-based pagination for ListTasks
- `supportedInterfaces[]` in Agent Card (not top-level `url`), pointing at the `/a2a` endpoint
- `SendMessage` returns the `{ "task": { … } }` wrapper

## Who Can Talk To This?

### Native A2A clients

| Client | Notes |
|---|---|
| [Google ADK](https://google.github.io/adk-docs/) | `RemoteA2aAgent` — most mature |
| [CrewAI](https://crewai.com/) >= v1.10 | Built-in A2A support |
| [Microsoft Agent Framework](https://github.com/microsoft/agents) | .NET + Python |
| [BeeAI](https://beeai.dev/) | A2A adapter |
| [LangGraph](https://langchain-ai.github.io/langgraph/) | Server + client |
| curl / any HTTP client | JSON-RPC over HTTP |

### Via A2A-MCP bridge (for Claude)

Claude doesn't speak A2A natively (it speaks MCP). But there's a bridge:

1. Run `openclaw-a2a` (this project) — gives OpenClaw an A2A interface
2. Add an [A2A-MCP bridge](https://github.com/GongRzhe/A2A-MCP-Server) to Claude
3. Claude discovers and chats with your OpenClaw through A2A

Is this useful? Maybe. Is it cool? Definitely.

## Development

```bash
# Dev server (hot reload)
npm run dev

# Run tests (watch mode)
npm run test

# Full quality check
npm run check:all    # lint + typecheck + test + build

# Format
npm run format
```

### Testing

- **84 unit + integration tests** — run without external dependencies
- **E2E tests** — require a real OpenClaw Gateway (optional)

```bash
# Unit + integration (no gateway needed)
npm run test:run

# E2E (requires gateway on localhost:18789)
export OPENCLAW_URL=http://127.0.0.1:18789
export OPENCLAW_GATEWAY_TOKEN=your-token
npm run test:e2e
```

## Docker Deployment

```bash
# Build locally
docker build -t openclaw-a2a .

# Or use Docker Compose
cp .env.example .env
docker compose up -d

# Dev mode (build from source)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

## Sister Project

This is the A2A sibling of [openclaw-mcp](https://github.com/freema/openclaw-mcp),
which bridges OpenClaw to Claude via MCP. Different protocols, same OpenClaw.

| | openclaw-mcp | openclaw-a2a |
|---|---|---|
| Protocol | MCP (Anthropic) | A2A v1.0 (Google/Linux Foundation) |
| For | Claude.ai, Claude Desktop | Any A2A agent |
| Port | 3000 | 3100 |
| Status | Stable | Beta |

```
MCP  = how an agent talks to TOOLS    (vertical: agent → tools)
A2A  = how AGENTS talk to EACH OTHER  (horizontal: agent ↔ agent)
```

They're complementary, not competing.

## Documentation

Full docs at **[openclaw-a2a.cloud](https://openclaw-a2a.cloud)**

- [Installation](https://openclaw-a2a.cloud/installation.md)
- [Configuration](https://openclaw-a2a.cloud/configuration.md)
- [Deployment](https://openclaw-a2a.cloud/deployment.md)
- [Development](https://openclaw-a2a.cloud/development.md)
- [A2A Protocol](https://openclaw-a2a.cloud/a2a-protocol.md)

## Author

**Tomas Grasl** — [tomasgrasl.cz](https://www.tomasgrasl.cz)

## License

MIT
