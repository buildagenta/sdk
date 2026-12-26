// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

import { useAgent, useCopilotKit } from "@copilotkit/react-core/v2";
import { useCallback } from "react";

import { useAgenta } from "./provider.js";

// The call a run that wants to write pauses on, and the answers it waits for. Keep in
// sync with a2anet-agent-run's `approvals.py`.
export const AGENTA_APPROVAL_TOOL_NAME = "adk_request_confirmation";
export const AGENTA_APPROVAL_ANSWERS = ["Approve", "Approve all", "Reject"] as const;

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
    /** False once anything has answered it, or the person has sent another message. */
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

/**
 * Show and answer a write approval, from a renderer for {@link AGENTA_APPROVAL_TOOL_NAME}.
 *
 * When an agent wants to write in a live chat, its run pauses on that tool call until the
 * person answers. An answer is sent as their next message, the same word they could type,
 * and any other message rejects the writes. Pass it the call's id and arguments from a
 * renderer in CopilotKit's `renderToolCalls`.
 */
export function useAgentaApproval(toolCallId: string, args: unknown): AgentaApproval {
    const { agent } = useAgent({ agentId: useAgenta().copilotKitProps.agent });
    const { copilotkit } = useCopilotKit();

    const asked = agent.messages.findIndex(
        (message) =>
            message.role === "assistant" &&
            message.toolCalls?.some((call) => call.id === toolCallId),
    );
    const waiting =
        asked >= 0 &&
        !agent.messages
            .slice(asked + 1)
            .some(
                (message) =>
                    message.role === "user" ||
                    (message.role === "tool" && message.toolCallId === toolCallId),
            );

    const answer = useCallback(
        async (word: AgentaApprovalAnswer): Promise<void> => {
            agent.addMessage({ id: crypto.randomUUID(), role: "user", content: word });
            await copilotkit.runAgent({ agent });
        },
        [agent, copilotkit],
    );

    return { writes: readWrites(args), waiting, answer };
}
