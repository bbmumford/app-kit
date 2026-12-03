/**
 * @bbmumford/mcp - Model Context Protocol for apps and agents: a server (Streamable HTTP, protected-resource metadata,
 * origin guard, sessions bound to the person), a client with write support, an app's MCP server as an agent's tool
 * source (called on behalf of the person), tool sources made from functions, the one confirmation-receipt protocol,
 * the risk ↔ annotation mapping, and the untrusted-content fence. A write through MCP stays a confirmed action: a
 * client confirming is presenting a receipt bound to the person, the tool and the exact input.
 */
export { DATA_NOT_INSTRUCTIONS, untrusted, fenceToolResult } from '@bbmumford/core';
export * from './protocol.js';
export * from './receipts.js';
export * from './tools.js';
export * from './server.js';
export * from './client.js';
