// Configuration — env parsing and validation

export interface InstanceConfig {
  name: string;
  url: string;
  token: string;
  default?: boolean;
}

export interface AppConfig {
  port: number;
  host: string;
  debug: boolean;
  publicUrl: string;
  model: string;
  instances: InstanceConfig[];
  /** Bearer token required on the /a2a endpoint. When unset, the endpoint is public. */
  authToken?: string;
  /** PEM-encoded Ed25519 private key used to sign Agent Cards. When unset, an ephemeral key is generated. */
  cardSigningKey?: string;
  /** Allowlist of webhook hosts for push notifications. When set, only these hosts are accepted. */
  pushAllowedHosts?: string[];
  /**
   * Explicit opt-out of the bind guard: allow a non-loopback bind without a token
   * (e.g. when an authenticating reverse proxy sits in front). Off by default.
   */
  allowUnauthenticated?: boolean;
}

function parseInstances(): InstanceConfig[] {
  const raw = process.env.OPENCLAW_INSTANCES;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('OPENCLAW_INSTANCES must be a non-empty JSON array');
      }
      for (const inst of parsed) {
        if (!inst.name || !inst.url) {
          throw new Error(`Each instance must have "name" and "url". Got: ${JSON.stringify(inst)}`);
        }
      }
      // Ensure exactly one default
      const defaults = parsed.filter((i: any) => i.default);
      if (defaults.length === 0) {
        parsed[0].default = true;
      }
      return parsed;
    } catch (e: any) {
      if (e.message.includes('OPENCLAW_INSTANCES')) throw e;
      throw new Error(`Failed to parse OPENCLAW_INSTANCES: ${e.message}`);
    }
  }

  // Single instance fallback
  const url = process.env.OPENCLAW_URL;
  if (!url) {
    throw new Error('OPENCLAW_URL or OPENCLAW_INSTANCES must be set');
  }

  return [
    {
      name: 'default',
      url: url.replace(/\/+$/, ''),
      token: process.env.OPENCLAW_GATEWAY_TOKEN ?? '',
      default: true,
    },
  ];
}

export function loadConfig(): AppConfig {
  const port = parseInt(process.env.PORT ?? '3100', 10);
  const host = process.env.HOST ?? '127.0.0.1';
  const debug = process.env.DEBUG === 'true';
  const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  const model = process.env.OPENCLAW_MODEL ?? 'openclaw';
  const instances = parseInstances();
  const authToken = process.env.A2A_AUTH_TOKEN || undefined;
  const cardSigningKey = process.env.A2A_CARD_SIGNING_KEY || undefined;
  const pushAllowedHosts = process.env.A2A_PUSH_ALLOWED_HOSTS
    ? process.env.A2A_PUSH_ALLOWED_HOSTS.split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    : undefined;
  const allowUnauthenticated = process.env.A2A_DANGEROUSLY_ALLOW_NO_AUTH === 'true';

  return {
    port,
    host,
    debug,
    publicUrl,
    model,
    instances,
    authToken,
    cardSigningKey,
    pushAllowedHosts,
    allowUnauthenticated,
  };
}

export function getDefaultInstance(config: AppConfig): InstanceConfig {
  return config.instances.find((i) => i.default) ?? config.instances[0];
}

export function getInstanceByName(config: AppConfig, name: string): InstanceConfig | undefined {
  return config.instances.find((i) => i.name === name);
}
