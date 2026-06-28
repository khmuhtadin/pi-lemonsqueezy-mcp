import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const LEMONSQUEEZY_BIN = process.env.LEMONSQUEEZY_MCP_BIN ?? "npx";
const LEMONSQUEEZY_ARGS = (process.env.LEMONSQUEEZY_MCP_ARGS ?? "-y @yawlabs/lemonsqueezy-mcp@latest").split(/\s+/).filter(Boolean);
const REQUEST_TIMEOUT_MS = Number(process.env.LEMONSQUEEZY_MCP_TIMEOUT_MS ?? 30_000);

type JsonObject = Record<string, unknown>;

type McpTool = {
	name: string;
	description?: string;
	inputSchema?: JsonObject;
};

let clientPromise: Promise<Client> | undefined;
let transport: StdioClientTransport | undefined;

function asErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function toolText(text: string, details: JsonObject = {}) {
	return {
		content: [{ type: "text" as const, text }],
		details,
	};
}

function stringifyMcpContent(result: unknown): string {
	const value = result as { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
	const parts: string[] = [];

	if (Array.isArray(value.content)) {
		for (const item of value.content) {
			const content = item as Record<string, unknown>;
			if (content.type === "text" && typeof content.text === "string") {
				parts.push(content.text);
			} else {
				parts.push(JSON.stringify(content, null, 2));
			}
		}
	}

	if (value.structuredContent !== undefined) {
		parts.push(JSON.stringify(value.structuredContent, null, 2));
	}

	if (parts.length === 0) {
		parts.push(JSON.stringify(result, null, 2));
	}

	return parts.join("\n\n");
}

function buildEnv(): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("LEMONSQUEEZY_") && key !== "LEMONSQUEEZY_MCP_BIN" && key !== "LEMONSQUEEZY_MCP_ARGS" && key !== "LEMONSQUEEZY_MCP_TIMEOUT_MS") {
			env[key] = value;
		}
	}
	return env;
}

async function connectClient(signal?: AbortSignal): Promise<Client> {
	if (clientPromise) return clientPromise;

	clientPromise = (async () => {
		const client = new Client(
			{ name: "pi-lemonsqueezy-mcp", version: "0.1.0" },
			{ capabilities: {} },
		);

		transport = new StdioClientTransport({
			command: LEMONSQUEEZY_BIN,
			args: LEMONSQUEEZY_ARGS,
			env: buildEnv() as Record<string, string>,
			stderr: "pipe",
		});

		transport.onerror = (err) => {
			console.error("[lemonsqueezy-mcp] transport error:", err.message);
		};

		if (transport.stderr) {
			const decoder = new TextDecoder();
			let stderrBuffer = "";
			transport.stderr.on("data", (chunk: Buffer) => {
				stderrBuffer += decoder.decode(chunk, { stream: true });
				const lines = stderrBuffer.split("\n");
				stderrBuffer = lines.pop() ?? "";
				for (const line of lines) {
					if (line.trim()) console.error("[lemonsqueezy-mcp]", line.trim());
				}
			});
		}

		try {
			await client.connect(transport, { signal, timeout: REQUEST_TIMEOUT_MS });
			return client;
		} catch (error) {
			clientPromise = undefined;
			throw error;
		}
	})();

	return clientPromise;
}

async function reconnect(signal?: AbortSignal): Promise<Client> {
	try {
		await transport?.close();
	} catch {
		// Ignore close errors.
	}
	transport = undefined;
	clientPromise = undefined;
	return connectClient(signal);
}

async function listAllTools(signal?: AbortSignal): Promise<McpTool[]> {
	const client = await connectClient(signal);
	const tools: McpTool[] = [];
	let cursor: string | undefined;

	do {
		const response = await client.listTools(cursor ? { cursor } : undefined, { signal, timeout: REQUEST_TIMEOUT_MS });
		tools.push(...(response.tools as McpTool[]));
		cursor = response.nextCursor;
	} while (cursor);

	return tools;
}

function isConnectionError(error: unknown): boolean {
	const msg = asErrorMessage(error).toLowerCase();
	return msg.includes("spawn") || msg.includes("enoent") || msg.includes("connection") || msg.includes("not found");
}

export default function lemonSqueezyMcpExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "lemonsqueezy_mcp_list_tools",
		label: "LemonSqueezy MCP: List Tools",
		description: "List tools exposed by the LemonSqueezy remote MCP server.",
		promptSnippet: "List LemonSqueezy MCP tools available on the remote server",
		promptGuidelines: ["Use lemonsqueezy_mcp_list_tools to discover available LemonSqueezy actions before calling lemonsqueezy_mcp_call_tool."],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, signal) {
			try {
				const tools = await listAllTools(signal);
				return toolText(
					JSON.stringify(
						tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
						null,
						2,
					),
					{ count: tools.length },
				);
			} catch (error) {
				const hint = isConnectionError(error) ? "\n\nMake sure npx and @yawlabs/lemonsqueezy-mcp are available. Set LEMONSQUEEZY_API_KEY in env." : "";
				return toolText(`Failed to list LemonSqueezy MCP tools: ${asErrorMessage(error)}${hint}`, { error: asErrorMessage(error) });
			}
		},
	});

	pi.registerTool({
		name: "lemonsqueezy_mcp_call_tool",
		label: "LemonSqueezy MCP: Call Tool",
		description: "Call any tool exposed by the LemonSqueezy remote MCP server by name with JSON arguments.",
		promptSnippet: "Call a LemonSqueezy MCP tool by name with JSON arguments",
		promptGuidelines: [
			"Use lemonsqueezy_mcp_call_tool only after knowing the LemonSqueezy MCP tool name and argument schema.",
			"For LemonSqueezy operations, call lemonsqueezy_mcp_list_tools first if the required tool name or arguments are unknown.",
		],
		parameters: Type.Object({
			name: Type.String({ description: "LemonSqueezy MCP tool name" }),
			arguments: Type.Optional(Type.Any({ description: "JSON arguments for the MCP tool" })),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const client = await connectClient(signal);
				const result = await client.callTool(
					{ name: params.name, arguments: (params.arguments ?? {}) as JsonObject },
					undefined,
					{ signal, timeout: REQUEST_TIMEOUT_MS },
				);
				return toolText(stringifyMcpContent(result), { result: result as JsonObject });
			} catch (error) {
				const hint = isConnectionError(error) ? "\n\nMake sure npx and @yawlabs/lemonsqueezy-mcp are available. Set LEMONSQUEEZY_API_KEY in env." : "";
				return toolText(`Failed to call LemonSqueezy MCP tool: ${asErrorMessage(error)}${hint}`, { error: asErrorMessage(error) });
			}
		},
	});

	pi.registerCommand("lemonsqueezy-mcp-status", {
		description: "Check LemonSqueezy MCP connection and API key status",
		handler: async (_args, ctx) => {
			try {
				const tools = await listAllTools();
				ctx.ui.notify(`LemonSqueezy MCP connected (${tools.length} tools).`, "info");
			} catch (error) {
				const level = isConnectionError(error) ? "warning" : "error";
				const hint = isConnectionError(error) ? " Set LEMONSQUEEZY_API_KEY in env." : "";
				ctx.ui.notify(`LemonSqueezy MCP not connected: ${asErrorMessage(error)}.${hint}`, level);
			}
		},
	});

	pi.registerCommand("lemonsqueezy-mcp-register", {
		description: "Register selected LemonSqueezy MCP tools as native pi tools. Usage: /lemonsqueezy-mcp-register or /lemonsqueezy-mcp-register tool1,tool2",
		handler: async (args, ctx) => {
			try {
				const tools = await listAllTools();
				const requested = args?.trim() || "*";
				const selectedNames = requested === "*"
					? tools.map((t) => t.name)
					: requested.split(",").map((n) => n.trim()).filter(Boolean);
				let count = 0;
				for (const tool of tools.filter((item) => selectedNames.includes(item.name))) {
					registerMcpTool(pi, tool);
					count++;
				}
				ctx.ui.notify(`Registered ${count} LemonSqueezy MCP tool(s).`, "info");
			} catch (error) {
				const hint = isConnectionError(error) ? " Set LEMONSQUEEZY_API_KEY in env." : "";
				ctx.ui.notify(`Could not register LemonSqueezy MCP tools: ${asErrorMessage(error)}.${hint}`, "error");
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		ctx.ui.setStatus("lemonsqueezy-mcp", "LemonSqueezy MCP");
		try {
			const tools = await listAllTools();
			ctx.ui.notify(`LemonSqueezy MCP connected (${tools.length} tools).`, "info");
		} catch (error) {
			const level = isConnectionError(error) ? "warning" : "error";
			const hint = isConnectionError(error) ? " Set LEMONSQUEEZY_API_KEY in env." : "";
			ctx.ui.notify(`LemonSqueezy MCP not connected: ${asErrorMessage(error)}.${hint}`, level);
		}
	});

	pi.on("session_shutdown", async () => {
		try {
			await transport?.close();
		} catch {
			// Ignore close errors.
		}
		clientPromise = undefined;
		transport = undefined;
	});
}

function registerMcpTool(pi: ExtensionAPI, tool: McpTool): void {
	const name = `ls_${tool.name.replace(/^ls_/, "").replace(/[^a-zA-Z0-9_]/g, "_")}`;
	pi.registerTool({
		name,
		label: `LemonSqueezy: ${tool.name}`,
		description: tool.description ?? `Call LemonSqueezy MCP tool ${tool.name}`,
		promptSnippet: `Call LemonSqueezy MCP tool ${tool.name}`,
		promptGuidelines: [`Use ${name} for LemonSqueezy MCP tool ${tool.name}.`],
		parameters: Type.Object({
			arguments: Type.Optional(Type.Any({ description: `Arguments matching this MCP input schema: ${JSON.stringify(tool.inputSchema ?? {})}` })),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const client = await connectClient(signal);
				const result = await client.callTool(
					{ name: tool.name, arguments: (params.arguments ?? {}) as JsonObject },
					undefined,
					{ signal, timeout: REQUEST_TIMEOUT_MS },
				);
				return toolText(stringifyMcpContent(result), { result: result as JsonObject });
			} catch (error) {
				const hint = isConnectionError(error) ? "\n\nSet LEMONSQUEEZY_API_KEY in env." : "";
				return toolText(`Failed to call LemonSqueezy MCP tool ${tool.name}: ${asErrorMessage(error)}${hint}`, { error: asErrorMessage(error) });
			}
		},
	});
}
