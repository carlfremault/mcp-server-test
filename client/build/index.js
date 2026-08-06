import { GoogleGenAI, Type, } from "@google/genai";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import readline from "readline/promises";
import dotenv from "dotenv";
dotenv.config();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set");
}
class MCPClient {
    mcp;
    googleGenAI;
    transport = null;
    functionDeclarations = [];
    constructor() {
        this.googleGenAI = new GoogleGenAI({
            apiKey: GEMINI_API_KEY,
        });
        this.mcp = new Client({ name: "mcp-client-cli", version: "1.0.0" });
    }
    async connectToServer(serverScriptPath) {
        try {
            const isJs = serverScriptPath.endsWith(".js");
            const isPy = serverScriptPath.endsWith(".py");
            if (!isJs && !isPy) {
                throw new Error("Server script must be a .js or .py file");
            }
            const command = isPy
                ? process.platform === "win32"
                    ? "python"
                    : "python3"
                : process.execPath;
            this.transport = new StdioClientTransport({
                command,
                args: [serverScriptPath],
            });
            await this.mcp.connect(this.transport);
            const toolsResult = await this.mcp.listTools();
            this.functionDeclarations = toolsResult.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: {
                    type: Type.OBJECT,
                    properties: tool.inputSchema.properties,
                    required: tool.inputSchema.required,
                },
            }));
            console.log("Connected to server with tools:", this.functionDeclarations.map(({ name }) => name));
        }
        catch (e) {
            console.log("Failed to connect to MCP server: ", e);
            throw e;
        }
    }
    async processQuery(query) {
        const chat = this.googleGenAI.chats.create({
            model: "gemini-3.5-flash-lite",
            config: {
                tools: [{ functionDeclarations: this.functionDeclarations }],
            },
        });
        let response = await chat.sendMessage({ message: query });
        const finalText = [];
        if (response.text) {
            finalText.push(response.text);
        }
        while (response.functionCalls && response.functionCalls.length > 0) {
            for (const call of response.functionCalls) {
                const toolName = call.name;
                if (!toolName)
                    continue;
                const toolArgs = call.args;
                finalText.push(`[Calling tool ${toolName} with args ${JSON.stringify(toolArgs)}]`);
                const result = await this.mcp.callTool({
                    name: toolName,
                    arguments: toolArgs,
                });
                const toolOutputText = result.content
                    .filter((block) => block.type === "text")
                    .map((block) => block.text)
                    .join("\n");
                response = await chat.sendMessage({
                    message: [
                        {
                            functionResponse: {
                                name: toolName,
                                response: { output: toolOutputText },
                            },
                        },
                    ],
                });
                if (response.text) {
                    finalText.push(response.text);
                }
            }
        }
        return finalText.join("\n");
    }
    async chatLoop() {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
        });
        try {
            console.log("\nMCP Client Started!");
            console.log("Type your queries or 'quit' to exit.");
            while (true) {
                const message = await rl.question("\nQuery: ");
                if (message.toLowerCase() === "quit") {
                    break;
                }
                const response = await this.processQuery(message);
                console.log("\n" + response);
            }
        }
        finally {
            rl.close();
        }
    }
    async cleanup() {
        await this.mcp.close();
    }
}
async function main() {
    if (process.argv.length < 3) {
        console.log("Usage: node index.ts <path_to_server_script>");
        return;
    }
    const mcpClient = new MCPClient();
    try {
        await mcpClient.connectToServer(process.argv[2]);
        await mcpClient.chatLoop();
    }
    catch (e) {
        console.error("Error:", e);
        await mcpClient.cleanup();
        process.exit(1);
    }
    finally {
        await mcpClient.cleanup();
        process.exit(0);
    }
}
main();
