// Names of all registered tools (built server, no network).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
const { createMcpServer } = await import(new URL("../../dist/server.js", import.meta.url));
const server = createMcpServer({ getAgendaGuid: () => undefined });
const [a, b] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "names", version: "0" });
await Promise.all([server.connect(b), client.connect(a)]);
export const tools = (await client.listTools()).tools.map((t) => t.name);
await client.close();
