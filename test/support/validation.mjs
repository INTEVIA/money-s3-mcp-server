// Shared helper for tests of input validation (#46): the MCP SDK client throws
// an McpError with code -32602 (InvalidParams) when the server refuses the
// arguments of a tool. callToolOrInvalid() turns exactly that error into an
// error result, so a test can assert on it like on any other isError result;
// every other error (a bug, a closed transport, …) is rethrown.
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";

/** Call a tool; an input validation error (-32602) becomes `{ isError: true, content: [text] }`. */
export async function callToolOrInvalid(client, name, args) {
  try {
    return await client.callTool({ name, arguments: args });
  } catch (e) {
    if (e?.code !== ErrorCode.InvalidParams) throw e;
    return { isError: true, invalidParams: true, content: [{ type: "text", text: String(e.message) }] };
  }
}
