import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ComparisonRecord, IssueRecord, PullRecord, ToolInput, toolDescriptions } from './contracts.ts';
import type { Evidence, ReadTool } from './contracts.ts';
import type { Repository } from './repository.ts';

const identity = { name: 'issuelens', version: '1.0.0' };
const ToolOutput = { read_issue: IssueRecord, search_issues: z.array(IssueRecord), read_pull: PullRecord, check_release: ComparisonRecord };

function result<T>(schema: z.ZodType<T>, value: unknown) {
  const data = schema.parse(value);
  return { structuredContent: { data }, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

export function createMcpServer(repository: Repository, signal?: AbortSignal) {
  const server = new McpServer(identity);
  server.registerTool('read_issue', { description: toolDescriptions.read_issue, inputSchema: ToolInput.read_issue, annotations: { readOnlyHint: true } },
    async ({ issue }) => result(IssueRecord, await repository.issue(issue, signal)));
  server.registerTool('search_issues', { description: toolDescriptions.search_issues, inputSchema: ToolInput.search_issues, annotations: { readOnlyHint: true } },
    async ({ query }) => result(ToolOutput.search_issues, await repository.search(query, signal)));
  server.registerTool('read_pull', { description: toolDescriptions.read_pull, inputSchema: ToolInput.read_pull, annotations: { readOnlyHint: true } },
    async ({ pull }) => result(PullRecord, await repository.pull(pull, signal)));
  server.registerTool('check_release', { description: toolDescriptions.check_release, inputSchema: ToolInput.check_release, annotations: { readOnlyHint: true } },
    async ({ pull, tag }) => result(ComparisonRecord, await repository.release(pull, tag, signal)));
  return server;
}

export async function connectTools(repository: Repository, signal?: AbortSignal) {
  const server = createMcpServer(repository, signal);
  const client = new Client({ name: 'investigation-agent', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    async call(name: ReadTool, input: unknown): Promise<Evidence | Evidence[]> {
      const args = ToolInput[name].parse(input);
      const response = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 20000 });
      if (response.isError) {
        const content = response.content;
        const message = Array.isArray(content) && typeof content[0]?.text === 'string' ? content[0].text.slice(0, 180) : 'MCP tool failed.';
        throw new Error(message);
      }
      const envelope = z.object({ data: ToolOutput[name] }).parse(response.structuredContent);
      return envelope.data;
    },
    async close() { await client.close(); await server.close(); },
  };
}
