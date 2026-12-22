# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0-beta.3] - 2026-12-22

### Breaking

- The server listens on `127.0.0.1` by default (was `0.0.0.0`).
- On any non-loopback `HOST` the server refuses to start without `A2A_AUTH_TOKEN`.
  The Docker image sets `HOST=0.0.0.0`, so containers need `A2A_AUTH_TOKEN`.
  `A2A_DANGEROUSLY_ALLOW_NO_AUTH=true` restores the old behaviour for setups where
  a reverse proxy authenticates requests.
- `SendMessage` returns `{ "task": { … } }` as the A2A v1.0 spec requires
  (the task used to be returned unwrapped).
- The Agent Card advertises `<PUBLIC_URL>/a2a` in `supportedInterfaces[].url`
  (was the bare `PUBLIC_URL`, where nothing answers).
- `GET /instances` returns instance names and the default flag only; gateway URLs
  are no longer included.

### Fixed

- The official `@a2a-js/sdk` v1.0 client can now discover the bridge and call
  `SendMessage` and `SendStreamingMessage`. Covered by a test that runs the real client.
- The `tenant` request parameter is honoured, so a client built from a tenant-scoped
  card (`/.well-known/{instance}/agent-card.json`) reaches that instance instead of
  the default one. `metadata.instance` on a message still takes precedence.
- Messages in the same `contextId` continue the same OpenClaw conversation: the
  context is sent to the gateway as `x-openclaw-session-key`.
- A streaming response that hits the gateway timeout is reported as `TASK_STATE_FAILED`
  instead of `TASK_STATE_COMPLETED` with partial text.
- `docker-compose.yml` passes `A2A_AUTH_TOKEN`, `A2A_CARD_SIGNING_KEY`,
  `A2A_PUSH_ALLOWED_HOSTS` and `OPENCLAW_INSTANCES` into the container.

### Security

- Push notification webhook validation covers more address forms and reserved ranges,
  and webhook delivery no longer follows redirects.

### Changed

- In the global multi-instance Agent Card the default instance's interface is listed
  first and the tenant-less interface last.
- README no longer lists the `INPUT_REQUIRED` task state as implemented.

## [0.2.0-beta.2]

- Security dependency updates, vitest 4, Node 24 in CI.
