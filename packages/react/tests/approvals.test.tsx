// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import {
    type AgentaAgent,
    type AgentaApproval,
    AgentaProvider,
    AgentaStatus,
    useAgenta,
    useAgentaApproval,
} from "../src/index.js";

const originalFetch = globalThis.fetch;

let agent: AgentaAgent | null = null;
let approvals: AgentaApproval[] = [];

// The arguments ADK's confirmation call carries for a code block's changes.
const parameters = (tool: string, approveAll: boolean) => ({
    originalFunctionCall: { id: "call-1", name: "execute_code", args: {} },
    toolConfirmation: {
        hint: "Approve this change?",
        payload: {
            writes: [
                {
                    tool,
                    action: "create",
                    args: { title: "Fix login" },
                    summary: `Runs ${tool}.`,
                },
            ],
            approveAll,
        },
    },
});

function Probe(): ReactNode {
    agent = useAgenta().agent;
    approvals = [
        useAgentaApproval("confirm-1", parameters("create_issue", true)),
        useAgentaApproval("confirm-2", parameters("delete_task", false)),
    ];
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

/**
 * Mounts an agent whose first run ends waiting on two approvals, and returns each run's `resume`.
 * The first `failures` runs after it can't start.
 */
async function ask(failures = 0): Promise<unknown[]> {
    const resumes: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/info")) {
            return Response.json({ version: "1.0.0", agents: {} });
        }
        const { threadId, runId, resume } = JSON.parse(String(init?.body));
        resumes.push(resume);
        if (resumes.length > 1 && resumes.length <= 1 + failures) {
            return new Response("Service unavailable", { status: 503 });
        }
        const interrupts = ["confirm-1", "confirm-2"].map((id) => ({
            id,
            reason: "confirmation",
        }));
        const events = [
            { type: "RUN_STARTED", threadId, runId },
            {
                type: "RUN_FINISHED",
                threadId,
                runId,
                ...(resumes.length === 1 && { outcome: { type: "interrupt", interrupts } }),
            },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
            headers: { "Content-Type": "text/event-stream" },
        });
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
    await say("File the bug");
    await waitFor(() => expect(waiting()).toEqual([true, true]));
    return resumes;
}

async function say(content: string): Promise<void> {
    await act(async () => {
        agent?.addMessage({ id: crypto.randomUUID(), role: "user", content });
        await agent?.runAgent();
    });
}

const waiting = (): boolean[] => approvals.map((approval) => approval.waiting);

afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    agent = null;
    approvals = [];
});

describe("useAgentaApproval", () => {
    test("shows the changes, and resumes once every approval is answered", async () => {
        const resumes = await ask();
        expect(approvals[0]?.writes).toEqual([
            {
                tool: "create_issue",
                action: "create",
                args: { title: "Fix login" },
                summary: "Runs create_issue.",
            },
        ]);
        expect(approvals[0]?.answers).toEqual([
            "Approve",
            "Reject",
            "Approve all for this session",
        ]);
        // Every change it lists always needs approval, so there's no session to approve.
        expect(approvals[1]?.answers).toEqual(["Approve", "Reject"]);

        await act(() => approvals[0]?.answer("Approve"));
        expect(waiting()).toEqual([false, true]);
        expect(resumes).toHaveLength(1);

        await act(() => approvals[1]?.answer("Reject"));
        expect(waiting()).toEqual([false, false]);
        expect(resumes[1]).toEqual([
            { interruptId: "confirm-1", status: "resolved", payload: { confirmed: true } },
            { interruptId: "confirm-2", status: "resolved", payload: { confirmed: false } },
        ]);
    });

    test("approves every waiting approval for the session", async () => {
        const resumes = await ask();

        await act(() => approvals[0]?.answer("Approve all for this session"));

        const payload = { confirmed: true, payload: { approveAll: true } };
        expect(resumes[1]).toEqual([
            { interruptId: "confirm-1", status: "resolved", payload },
            { interruptId: "confirm-2", status: "resolved", payload },
        ]);
    });

    test("takes only the first answer of a double click", async () => {
        const resumes = await ask();
        await act(async () => {
            await Promise.all([
                approvals[0]?.answer("Approve all for this session"),
                approvals[0]?.answer("Reject"),
            ]);
        });
        const approveAll = { confirmed: true, payload: { approveAll: true } };
        expect(resumes.slice(1)).toEqual([
            [
                { interruptId: "confirm-1", status: "resolved", payload: approveAll },
                { interruptId: "confirm-2", status: "resolved", payload: approveAll },
            ],
        ]);
    });

    test("lets the person answer again when an answer can't be sent", async () => {
        const resumes = await ask(1);

        await act(() => approvals[0]?.answer("Approve"));
        await act(() => approvals[1]?.answer("Approve"));
        expect(resumes).toHaveLength(2);
        expect(waiting()).toEqual([false, true]);

        await act(() => approvals[1]?.answer("Reject"));
        expect(waiting()).toEqual([false, false]);
        expect(resumes[2]).toEqual([
            { interruptId: "confirm-1", status: "resolved", payload: { confirmed: true } },
            { interruptId: "confirm-2", status: "resolved", payload: { confirmed: false } },
        ]);
    });

    test("lets the person answer again when Approve all for this session can't be sent", async () => {
        const resumes = await ask(1);

        await act(() => approvals[0]?.answer("Approve all for this session"));
        expect(resumes).toHaveLength(2);
        expect(waiting()).toEqual([true, true]);

        await act(() => approvals[0]?.answer("Approve all for this session"));
        expect(waiting()).toEqual([false, false]);
        expect(resumes[2]).toEqual(resumes[1]);
    });

    test("cancels the changes when the person sends a new message", async () => {
        const resumes = await ask();

        await say("Use the other repo");

        expect(waiting()).toEqual([false, false]);
        expect(resumes[1]).toEqual([
            { interruptId: "confirm-1", status: "cancelled" },
            { interruptId: "confirm-2", status: "cancelled" },
        ]);
    });
});
