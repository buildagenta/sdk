// SPDX-FileCopyrightText: 2026-present Agenta <hello@buildagenta.com>
//
// SPDX-License-Identifier: Apache-2.0

/**
 * The provider that holds the agent, and the CopilotKit it feeds.
 *
 * Mount `AssistantProvider` above anything that can unmount — a drawer, a modal,
 * a route — because it owns the conversation. Closing the UI then leaves the
 * thread alone rather than starting a new one.
 */

import {
    AGENTA_APPROVAL_ANSWERS,
    AGENTA_APPROVAL_TOOL_NAME,
    type AgentaCredentials,
    AgentaProvider,
    type AgentaRunContext,
    AgentaStatus,
    useAgenta,
    useAgentaApproval,
} from "@buildagenta/react";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type ReactElement, type ReactNode, useCallback } from "react";

/** The `POST /api/token` endpoint from `server/agent-token.ts`. */
const TOKEN_URL = "/api/token";

/** The writes the agent is waiting on the user to approve, in place of its tool call. */
function Approval({ toolCallId, args }: { toolCallId: string; args: unknown }): ReactElement {
    const { writes, waiting, answer } = useAgentaApproval(toolCallId, args);

    return (
        <div className="approval">
            <p>{writes.length === 1 ? "Approve this write?" : "Approve these writes?"}</p>
            {writes.map((write, index) => (
                <details key={`${index}-${write.tool}`}>
                    <summary>{`${index + 1}. ${write.tool}`}</summary>
                    <pre>{JSON.stringify(write.args, null, 2)}</pre>
                </details>
            ))}
            {waiting && (
                <div className="actions">
                    {AGENTA_APPROVAL_ANSWERS.map((word) => (
                        <button
                            key={word}
                            type="button"
                            onClick={() => {
                                answer(word).catch((error: unknown) => {
                                    console.error("[assistant]", error);
                                });
                            }}
                        >
                            {word}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

const RENDER_TOOL_CALLS = [{ name: AGENTA_APPROVAL_TOOL_NAME, render: Approval }];

/**
 * Mounts CopilotKit once the SDK has a credential.
 *
 * Children render either way, so your own loading and error UI stays visible and
 * the conversation survives a failed token refresh.
 */
function AssistantConversation({ children }: { children: ReactNode }) {
    const { copilotKitProps, status } = useAgenta();

    if (status !== AgentaStatus.Ready) return <>{children}</>;

    return (
        <CopilotKitProvider
            {...copilotKitProps}
            renderToolCalls={RENDER_TOOL_CALLS}
            onError={({ error }) => {
                console.error("[assistant]", error);
            }}
        >
            {children}
        </CopilotKitProvider>
    );
}

export function AssistantProvider({ children }: { children: ReactNode }) {
    // Send whatever your backend needs to authenticate the user, exactly as any
    // other request from your app does.
    const getCredentials = useCallback(async (): Promise<AgentaCredentials> => {
        const response = await fetch(TOKEN_URL, { method: "POST" });
        if (!response.ok) {
            throw new Error(`Agent token request failed with ${response.status}`);
        }
        return (await response.json()) as AgentaCredentials;
    }, []);

    // Read once per run, so the agent always sees the page the user is on now
    // rather than the page they were on when the provider mounted.
    const getContext = useCallback(
        (): AgentaRunContext => ({ today: new Date().toISOString().slice(0, 10) }),
        [],
    );

    return (
        <AgentaProvider getCredentials={getCredentials} getContext={getContext}>
            <AssistantConversation>{children}</AssistantConversation>
        </AgentaProvider>
    );
}
