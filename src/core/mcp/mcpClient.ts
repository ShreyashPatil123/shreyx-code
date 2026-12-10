import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import type { McpResourceSchema, McpToolSchema } from './types';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpConnectionHandle {
  serverInfo: { name: string; version: string };
  tools: McpToolSchema[];
  resources: McpResourceSchema[];
  callTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; raw?: unknown }>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const CLIENT_INFO = {
  name: 'ShreyX Code',
  version: '1.0.0',
};

const PROTOCOL_VERSION = '2025-03-26';

function formatToolCallContent(result: Record<string, unknown> | undefined): string {
  if (!result) return '';
  const content = result.content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const obj = part as Record<string, unknown>;
          if (typeof obj.text === 'string') return obj.text;
          return JSON.stringify(obj);
        }
        return String(part);
      })
      .join('\n');
  }
  return JSON.stringify(result, null, 2);
}

/**
 * Real Local Stdio MCP Client using child_process.spawn (shell: false)
 * and newline-delimited JSON-RPC 2.0 over stdin/stdout.
 */
export class StdioMcpClient implements McpConnectionHandle {
  private child: ChildProcessWithoutNullStreams;
  private command: string;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private closed = false;
  private fatalError: string | null = null;
  private stderrTail: string[] = [];

  serverInfo = { name: 'unknown', version: '0.0.0' };
  tools: McpToolSchema[] = [];
  resources: McpResourceSchema[] = [];

  private constructor(child: ChildProcessWithoutNullStreams, command: string) {
    this.child = child;
    this.command = command;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) return;
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse;
        if (typeof msg.id === 'number') {
          const waiter = this.pending.get(msg.id);
          if (waiter) {
            clearTimeout(waiter.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              waiter.reject(new Error(`MCP JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
            } else {
              waiter.resolve(msg.result ?? {});
            }
          }
        }
      } catch {
        // Ignore non-JSON log lines emitted on stdout
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        this.stderrTail.push(text.slice(0, 300));
        if (this.stderrTail.length > 10) this.stderrTail.shift();
      }
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      const reason =
        err.code === 'ENOENT'
          ? `Local MCP command "${this.command}" is not installed or not available on PATH in this environment.`
          : `Failed to start local MCP command "${this.command}": ${err.message}`;
      this.failAllPending(reason);
    });

    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      const reason =
        this.fatalError ??
        (err.code === 'EPIPE' || err.code === 'ENOENT'
          ? `Local MCP process "${this.command}" closed stdin before responding.`
          : `MCP stdio stdin error: ${err.message}`);
      this.failAllPending(reason);
    });

    child.stdout.on('error', (err: NodeJS.ErrnoException) => {
      this.failAllPending(this.fatalError ?? `MCP stdio stdout error: ${err.message}`);
    });

    child.stderr.on('error', () => {
      // Prevent unhandled stream errors from crashing the server process
    });

    child.on('exit', (code, signal) => {
      const reason =
        this.fatalError ??
        `MCP stdio process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})${
          this.stderrTail.length > 0 ? `: ${this.stderrTail.slice(-2).join(' | ')}` : ''
        }`;
      this.failAllPending(reason);
    });
  }

  private failAllPending(reason: string): void {
    this.closed = true;
    if (!this.fatalError) {
      this.fatalError = reason;
    }
    const err = new Error(this.fatalError);
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
  }

  static async connect(options: {
    command: string;
    args: string[];
    env?: Record<string, string>;
    cwd?: string;
    timeoutMs?: number;
  }): Promise<StdioMcpClient> {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd ?? process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: process.env.HOME ?? '/tmp',
        NODE_ENV: process.env.NODE_ENV ?? 'production',
        ...(options.env ?? {}),
      },
    });

    const client = new StdioMcpClient(child, options.command);
    try {
      const initResult = await client.sendRequest(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          clientInfo: CLIENT_INFO,
        },
        options.timeoutMs ?? 12000
      );

      const info = initResult.serverInfo as { name?: string; version?: string } | undefined;
      client.serverInfo = {
        name: info?.name || options.command,
        version: info?.version || '1.0.0',
      };

      client.sendNotification('notifications/initialized', {});

      // Discover tools
      try {
        const toolsRes = await client.sendRequest('tools/list', {}, 8000);
        const rawTools = Array.isArray(toolsRes.tools) ? toolsRes.tools : [];
        client.tools = rawTools.map((t: Record<string, unknown>) => ({
          name: String(t.name ?? ''),
          description: String(t.description ?? ''),
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
        }));
      } catch {
        client.tools = [];
      }

      // Discover resources (optional capability)
      try {
        const resRes = await client.sendRequest('resources/list', {}, 5000);
        const rawResources = Array.isArray(resRes.resources) ? resRes.resources : [];
        client.resources = rawResources.map((r: Record<string, unknown>) => ({
          uri: String(r.uri ?? ''),
          name: String(r.name ?? r.uri ?? ''),
          description: r.description ? String(r.description) : undefined,
          mimeType: r.mimeType ? String(r.mimeType) : undefined,
        }));
      } catch {
        client.resources = [];
      }

      return client;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  private sendNotification(method: string, params?: Record<string, unknown>): void {
    if (this.closed || this.child.stdin.destroyed || !this.child.stdin.writable) return;
    const payload: JsonRpcRequest = { jsonrpc: '2.0', method, ...(params ? { params } : {}) };
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
        if (err) {
          this.failAllPending(this.fatalError ?? `Failed to write notification to MCP stdin: ${err.message}`);
        }
      });
    } catch {
      // Ignore write failures on shutting-down pipes
    }
  }

  private sendRequest(method: string, params?: Record<string, unknown>, timeoutMs = 15000): Promise<Record<string, unknown>> {
    if (this.closed || this.child.stdin.destroyed || !this.child.stdin.writable) {
      return Promise.reject(new Error(this.fatalError ?? 'MCP stdio process is not running.'));
    }
    const id = this.nextId++;
    const payload: JsonRpcRequest = { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio request "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
          if (err) {
            const waiter = this.pending.get(id);
            if (waiter) {
              clearTimeout(waiter.timer);
              this.pending.delete(id);
              waiter.reject(new Error(this.fatalError ?? `Failed to write to MCP stdin: ${err.message}`));
            }
          }
        });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error('Failed to write to MCP stdin.'));
      }
    });
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; raw?: unknown }> {
    const result = await this.sendRequest('tools/call', { name, arguments: args }, 30000);
    const isError = Boolean(result.isError);
    return {
      ok: !isError,
      content: formatToolCallContent(result),
      raw: result,
    };
  }

  async ping(): Promise<boolean> {
    if (this.closed) return false;
    try {
      await this.sendRequest('ping', {}, 4000);
      return true;
    } catch {
      return !this.closed;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

/**
 * Real Remote Streamable HTTP MCP Client (JSON-RPC over HTTP POST supporting both
 * application/json and text/event-stream responses, with Mcp-Session-Id persistence).
 */
export class StreamableHttpMcpClient implements McpConnectionHandle {
  private nextId = 1;
  private sessionId: string | null = null;
  private fetchImpl: typeof fetch;
  private endpointUrl: string;
  private headers: Record<string, string>;

  serverInfo = { name: 'remote-mcp', version: '1.0.0' };
  tools: McpToolSchema[] = [];
  resources: McpResourceSchema[] = [];

  private constructor(endpointUrl: string, headers: Record<string, string>, fetchImpl?: typeof fetch) {
    this.endpointUrl = endpointUrl;
    this.headers = headers;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  static async connect(options: {
    url: string;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  }): Promise<StreamableHttpMcpClient> {
    const client = new StreamableHttpMcpClient(options.url, options.headers ?? {}, options.fetchImpl);
    const initRes = await client.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {}, resources: {} },
      clientInfo: CLIENT_INFO,
    });

    const info = initRes.serverInfo as { name?: string; version?: string } | undefined;
    client.serverInfo = {
      name: info?.name || new URL(options.url).hostname,
      version: info?.version || '1.0.0',
    };

    // Send initialized notification (best effort)
    await client.notify('notifications/initialized', {}).catch(() => {});

    // Discover tools
    try {
      const toolsRes = await client.rpc('tools/list', {});
      const rawTools = Array.isArray(toolsRes.tools) ? toolsRes.tools : [];
      client.tools = rawTools.map((t: Record<string, unknown>) => ({
        name: String(t.name ?? ''),
        description: String(t.description ?? ''),
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
      }));
    } catch {
      client.tools = [];
    }

    // Discover resources
    try {
      const resRes = await client.rpc('resources/list', {});
      const rawResources = Array.isArray(resRes.resources) ? resRes.resources : [];
      client.resources = rawResources.map((r: Record<string, unknown>) => ({
        uri: String(r.uri ?? ''),
        name: String(r.name ?? r.uri ?? ''),
        description: r.description ? String(r.description) : undefined,
        mimeType: r.mimeType ? String(r.mimeType) : undefined,
      }));
    } catch {
      client.resources = [];
    }

    return client;
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': 'ShreyX-Code/1.0',
      ...this.headers,
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    };
  }

  private async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
  }

  private async rpc(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const res = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(15000),
    });

    const sessHeader = res.headers.get('mcp-session-id');
    if (sessHeader) {
      this.sessionId = sessHeader;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Remote MCP HTTP ${res.status}: ${body.slice(0, 260) || res.statusText}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();

    let parsed: JsonRpcResponse | null = null;
    if (contentType.includes('text/event-stream') || rawText.includes('\ndata:') || rawText.startsWith('data:')) {
      // Parse SSE stream frames to locate JSON-RPC response matching our id
      const lines = rawText.split('\n');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const candidate = JSON.parse(payload) as JsonRpcResponse;
          if (candidate.id === id || candidate.result || candidate.error) {
            parsed = candidate;
          }
        } catch {
          // skip non-JSON SSE chunks
        }
      }
    } else if (rawText.trim()) {
      parsed = JSON.parse(rawText) as JsonRpcResponse;
    }

    if (!parsed) {
      throw new Error(`Remote MCP server returned an empty or unreadable response for "${method}".`);
    }
    if (parsed.error) {
      throw new Error(`MCP JSON-RPC error ${parsed.error.code}: ${parsed.error.message}`);
    }
    return parsed.result ?? {};
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; raw?: unknown }> {
    const result = await this.rpc('tools/call', { name, arguments: args });
    return {
      ok: !Boolean(result.isError),
      content: formatToolCallContent(result),
      raw: result,
    };
  }

  async ping(): Promise<boolean> {
    try {
      await this.rpc('tools/list', {});
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.sessionId = null;
  }
}
