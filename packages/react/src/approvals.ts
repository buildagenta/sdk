// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

import type { AbstractAgent } from "@ag-ui/client";
import { useAgent, useCopilotKit } from "@copilotkit/react-core/v2";
import { useCallback } from "react";

import { useAgenta } from "./provider.js";

// The call a run that wants to make a change pauses on, and the answers it waits for, which are
// ADK's `ToolConfirmation`. Keep in sync with a2anet-agent-run's `approvals.py`.
export const AGENTA_APPROVAL_TOOL_NAME = "adk_request_confirmation";
const APPROVE_ALL = "Approve all for this session" as const;
const CONFIRMATIONS = {
    Approve: { confirmed: true },
    Reject: { confirmed: false },
    [APPROVE_ALL]: { confirmed: true, payload: { approveAll: true } },
};

/** One of the answers to an approval. */
export type AgentaApprovalAnswer = keyof typeof CONFIRMATIONS;

/** One call the agent wants to make, exactly as it will run. */
export interface AgentaWrite {
    tool: string;
    /** What the call does. An owner can make reads need approval too. */
    action: "read" | "create" | "update" | "delete";
    args: Record<string, unknown>;
    /** One sentence saying what the call does. */
    summary: string;
}

/** An approval's state, and how to answer it. */
export interface AgentaApproval {
    writes: AgentaWrite[];
    /** Without "Approve all for this session" when every change needs approval every time. */
    answers: AgentaApprovalAnswer[];
    /** False once it's answered, or the person has sent another message. */
    waiting: boolean;
    answer: (answer: AgentaApprovalAnswer) => Promise<void>;
}

/** The arguments of the approval's call, which are empty while they stream in. */
interface ConfirmationArgs {
    toolConfirmation?: { payload: { writes: AgentaWrite[]; approveAll: boolean } };
}

/** The approvals the last run is waiting on that have no answer yet. */
function unanswered(agent: AbstractAgent): string[] {
    if (agent.isRunning) return [];
    return agent.pendingInterrupts
        .map(({ id }) => id)
        .filter(
            (id) =>
                !agent.messages.some(
                    (message) => message.role === "tool" && message.toolCallId === id,
                ),
        );
}

/**
 * Show and answer an approval, from a renderer for {@link AGENTA_APPROVAL_TOOL_NAME}.
 *
 * When an agent wants to make changes that need approval in a live chat, its run ends with an
 * interrupt for that tool call. An answer resumes it, once every other approval from the same
 * run is answered too, and a new message cancels the changes. An answer that can't be sent leaves
 * the approval waiting, so the person can try again. Pass it the call's id and
 * arguments from a renderer in CopilotKit's `renderToolCalls`.
 */
export function useAgentaApproval(toolCallId: string, args: unknown): AgentaApproval {
    const { agent } = useAgent({ agentId: useAgenta().copilotKitProps.agent });
    const { copilotkit } = useCopilotKit();

    const answer = useCallback(
        async (word: AgentaApprovalAnswer): Promise<void> => {
            // A double click answers twice before the first answer renders.
            if (!unanswered(agent).includes(toolCallId)) return;
            const answered = word === APPROVE_ALL ? unanswered(agent) : [toolCallId];
            for (const id of answered) {
                agent.addMessage({
                    id: crypto.randomUUID(),
                    role: "tool",
                    toolCallId: id,
                    content: JSON.stringify(CONFIRMATIONS[word]),
                });
            }
            if (unanswered(agent).length > 0) return;

            let received = false;
            const { unsubscribe } = agent.subscribe({
                onRunStartedEvent: () => {
                    received = true;
                },
            });
            await copilotkit.runAgent({ agent });
            unsubscribe();
            if (received) return;
            // CopilotKit reports a run that couldn't start, but doesn't throw. The approval is
            // still waiting, so take the answer back.
            agent.setMessages(
                agent.messages.filter(
                    (message) => message.role !== "tool" || !answered.includes(message.toolCallId),
                ),
            );
        },
        [agent, copilotkit, toolCallId],
    );

    const { writes = [], approveAll = false } =
        (args as ConfirmationArgs).toolConfirmation?.payload ?? {};

    return {
        writes,
        answers: ["Approve", "Reject", ...(approveAll ? [APPROVE_ALL] : [])],
        waiting: unanswered(agent).includes(toolCallId),
        answer,
    };
}
