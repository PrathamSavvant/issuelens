import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.ts';
import { GitHubRepository, sampleRepository } from './repository.ts';

const repository = process.env.GITHUB_REPO ? new GitHubRepository(process.env.GITHUB_REPO, process.env.GITHUB_TOKEN ?? '') : sampleRepository;
await createMcpServer(repository).connect(new StdioServerTransport());
