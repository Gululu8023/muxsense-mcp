// Only automated tests enable HTTP signed storage; the public CLI never does.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from '../dist/server.js';
await createServer(undefined, { allowHttpStorageLoopback: true }).connect(new StdioServerTransport());
