// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import {
    AGENTA_APPROVAL_TOOL_NAME,
    type AgentaAgent,
    type AgentaApproval,
    AgentaProvider,
    AgentaStatus,
    useAgenta,
    useAgentaApproval,
} from "../src/index.js";

const originalFetch = globalThis.fetch;

let agent: AgentaAgent | null = null;
let approval: AgentaApproval | undefined;

const writes = [{ tool: "create_issue", args: { title: "Fix login" } }];

// The arguments ADK's confirmation call carries for a code block's writes.
const parameters = {
    originalFunctionCall: { id: "call-1", name: "execute_code", args: {} },
    toolConfirmation: { hint: "Approve these writes?", payload: { writes } },
};

function Probe(): ReactNode {
    agent = useAgenta().agent;
    approval = useAgentaApproval("confirm-1", parameters);
    return null;
}

function CopilotBridge(): ReactNode {
    const { copilotKitProps, status } = useAgenta();
    if (status !== AgentaStatus.Ready) return null;
    return (
        <CopilotKitProvider {...copilotKitProps}>
            <Probe />
        </CopilotKitProvider>
    );
}

afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    agent = null;
    approval = undefined;
});

describe("useAgentaApproval", () => {
    test("shows the writes, and answers with the word a person could type", async () => {
        const sent: unknown[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.endsWith("/info")) return Response.json({ version: "1.0.0", agents: {} });
            sent.push(JSON.parse(String(init?.body)));
            const events = [
                { type: "RUN_STARTED", threadId: "thread-1", runId: "run-2" },
                { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-2" },
            ];
            return new Response(
                events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
                { headers: { "Content-Type": "text/event-stream" } },
            );
        }) as typeof globalThis.fetch;
        render(
            <AgentaProvider
                getCredentials={() =>
                    Promise.resolve({
                        token: "customer-token",
                        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                        agentId: "agent-1",
                    })
                }
                runtimeUrl="https://runtime.buildagenta.test"
            >
                <CopilotBridge />
            </AgentaProvider>,
        );
        await waitFor(() => expect(agent).not.toBeNull());
        act(() => {
            agent?.addMessage({
                id: "message-1",
                role: "assistant",
                toolCalls: [
                    {
                        id: "confirm-1",
                        type: "function",
                        function: {
                            name: AGENTA_APPROVAL_TOOL_NAME,
                            arguments: JSON.stringify(parameters),
                        },
                    },
                ],
            });
        });
        await waitFor(() => expect(approval?.waiting).toBe(true));
        expect(approval?.writes).toEqual(writes);

        await act(() => approval?.answer("Approve all"));

        expect(approval?.waiting).toBe(false);
        const messages = (sent[0] as { messages: Array<{ role: string; content: unknown }> })
            .messages;
        expect(messages.at(-1)).toMatchObject({ role: "user", content: "Approve all" });
    });
});
