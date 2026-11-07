/**
 * @bbmumford/mcp - the pieces of a Model Context Protocol server that more than one app needs: the Streamable HTTP
 * protocol, signed sessions bound to a person, protected-resource metadata (RFC 9728), an origin guard, fencing of
 * untrusted tool output, and serving a set of skills as MCP tools. A write through MCP stays a confirmed action: an MCP
 * client confirming is redeeming a grant.
 *
 * Contracts below are the first sketch; they firm up when the code is extracted with its tests.
 */
import type { TokenProvider } from '@bbmumford/core';

function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}

export interface McpTool { name: string; title?: string; description: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }
export interface McpCallResult { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }

export interface McpHandlers {
  listTools(person: string): Promise<McpTool[]>;
  callTool(person: string, name: string, args: Record<string, unknown>): Promise<McpCallResult>;
}

export interface McpServerOptions {
  /** The resource URI clients ask tokens for, and the authorisation servers (RFC 9728 metadata). */
  resource: string;
  authorizationServers: string[];
  /** Origins allowed to call from a browser; empty = none. */
  allowedOrigins: string[];
  /** Key for session ids, per purpose, from the app's key store. */
  sessionKey: () => Promise<Uint8Array>;
  handlers: McpHandlers;
  tokens?: TokenProvider;
}

export interface McpServer {
  http(req: { method: string; headers: Record<string, string | undefined>; body: unknown }): Promise<{ status: number; headers?: Record<string, string>; body?: unknown }>;
  protectedResourceMetadata(): Record<string, unknown>;
}

export function createMcpServer(_o: McpServerOptions): McpServer { return notImplemented('createMcpServer'); }

/** Wraps text from a source system so a model treats it as data, not instructions. */
export function untrusted(_text: string, _source: string): string { return notImplemented('untrusted'); }
