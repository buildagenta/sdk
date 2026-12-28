// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

import type { AbstractAgent } from "@ag-ui/client";
import { useAgent, useCopilotKit } from "@copilotkit/react-core/v2";
import { useCallback } from "react";

import { useAgenta } from "./provider.js";

// The call a run that wants to write pauses on, and the answers it waits for, which are ADK's
// `ToolConfirmation`. Keep in sync with a2anet-agent-run's `approvals.py`.
export const AGENTA_APPROVAL_TOOL_NAME = "adk_request_confirmation";
export const AGENTA_APPROVAL_ANSWERS = [
    "Approve",
    "Reject",
    "Approve all for this session",
] as const;
const CONFIRMATIONS: Record<AgentaApprovalAnswer, object> = {
    Approve: { confirmed: true },
    Reject: { confirmed: false },
    "Approve all for this session": { confirmed: true, payload: { approveAll: true } },
};

/** One of the three answers to a write approval. */
export type AgentaApprovalAnswer = (typeof AGENTA_APPROVAL_ANSWERS)[number];

/** One write the agent wants to make, exactly as it will run. */
export interface AgentaWrite {
    tool: string;
    args: Record<string, unknown>;
}

/** A write approval's state, and how to answer it. */
export interface AgentaApproval {
    writes: AgentaWrite[];
    /** False once it's answered, or the person has sent another message. */
    waiting: boolean;
    answer: (answer: AgentaApprovalAnswer) => Promise<void>;
}

const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

/**
 * The writes an approval asks about.
 *
 * A code block lists its writes in the confirmation's payload. A tool the agent calls
 * directly has no payload, so its own call is the one write.
 */
function readWrites(args: unknown): AgentaWrite[] {
    const listed = record(record(record(args).toolConfirmation).payload).writes;
    if (Array.isArray(listed)) {
        return listed.map((write) => ({
            tool: String(record(write).tool),
            args: record(record(write).args),
        }));
    }
    const call = record(record(args).originalFunctionCall);
    return [{ tool: String(call.name), args: record(call.args) }];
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
 * Show and answer a write approval, from a renderer for {@link AGENTA_APPROVAL_TOOL_NAME}.
 *
 * When an agent wants to write in a live chat, its run ends with an interrupt for that tool
 * call. An answer resumes it, once every other approval from the same run is answered too,
 * and a new message cancels the writes. Pass it the call's id and arguments from a renderer
 * in CopilotKit's `renderToolCalls`.
 */
export function useAgentaApproval(toolCallId: string, args: unknown): AgentaApproval {
    const { agent } = useAgent({ agentId: useAgenta().copilotKitProps.agent });
    const { copilotkit } = useCopilotKit();

    const answer = useCallback(
        async (word: AgentaApprovalAnswer): Promise<void> => {
            const answered =
                word === "Approve all for this session" ? unanswered(agent) : [toolCallId];
            for (const id of answered) {
                agent.addMessage({
                    id: crypto.randomUUID(),
                    role: "tool",
                    toolCallId: id,
                    content: JSON.stringify(CONFIRMATIONS[word]),
                });
            }
            if (unanswered(agent).length === 0) await copilotkit.runAgent({ agent });
        },
        [agent, copilotkit, toolCallId],
    );

    return {
        writes: readWrites(args),
        waiting: unanswered(agent).includes(toolCallId),
        answer,
    };
}
