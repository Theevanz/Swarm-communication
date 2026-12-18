import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type {
  SessionSnapshot,
  TelemetryEvent,
} from "../types/simulation";

interface SimulationContextValue {
  snapshot: SessionSnapshot | null;
  connected: boolean;
  busy: boolean;
  error: string | null;
  expandedAgentId: string | null;
  setExpandedAgentId: (agentId: string | null) => void;
  toggleExpandedAgent: (agentId: string) => void;
  sendHumanMessage: (text: string, replyToMessageId?: string | null) => Promise<void>;
  clearError: () => void;
}

const SimulationContext = createContext<SimulationContextValue | null>(null);

export function SimulationProvider({ children }: { children: React.ReactNode }) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const handleTelemetryEvent = useCallback((event: TelemetryEvent) => {
    switch (event.type) {
      case "session_snapshot": {
        setSnapshot(event.payload);
        setExpandedAgentId((prev) =>
          event.payload.agents.some((a) => a.agent_id === prev) ? prev : null
        );
        break;
      }
      case "chat_message": {
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (prev.messages.some((m) => m.message_id === event.payload.message_id)) {
            return prev;
          }
          const nextMsgCount = prev.messages.length + 1;
          return {
            ...prev,
            messages: [...prev.messages, event.payload],
            karen_metrics: {
              ...prev.karen_metrics,
              total_public_messages: nextMsgCount,
            },
            karens_metrics: prev.karens_metrics?.map((km) => ({
              ...km,
              total_public_messages: nextMsgCount,
            })),
          };
        });
        break;
      }
      case "agent_status": {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const agents = prev.agents.map((a) =>
            a.agent_id === event.payload.agent_id
              ? {
                  ...a,
                  status: event.payload.status,
                  thought_preview: event.payload.thought_preview || a.thought_preview,
                }
              : a
          );
          const typing_agents = agents
            .filter((a) => a.status === "TYPING")
            .map((a) => a.name);
          return { ...prev, agents, typing_agents };
        });
        break;
      }
      case "agent_thought": {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const agents = prev.agents.map((a) => {
            if (a.agent_id !== event.payload.agent_id) return a;
            if (a.thoughts.some((t) => t.entry_id === event.payload.entry_id)) {
              return a;
            }
            return {
              ...a,
              thought_preview: event.payload.thought_preview,
              thoughts: [...a.thoughts, event.payload],
            };
          });
          return { ...prev, agents };
        });
        break;
      }
      case "karen_metrics": {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const updatedList = prev.karens_metrics?.map((km) => {
            const matches =
              km.karen_id === event.payload.karen_id ||
              km.karen_name.toLowerCase() === event.payload.karen_name.toLowerCase();
            return matches
              ? event.payload
              : {
                  ...km,
                  turn: event.payload.turn,
                  turns_survived: event.payload.turns_survived,
                  total_public_messages: event.payload.total_public_messages,
                  simulation_status: event.payload.simulation_status,
                };
          });
          return {
            ...prev,
            status: event.payload.simulation_status,
            karen_metrics:
              prev.karen_metrics.karen_id === event.payload.karen_id ||
              prev.karen_metrics.karen_name.toLowerCase() ===
                event.payload.karen_name.toLowerCase()
                ? event.payload
                : {
                    ...prev.karen_metrics,
                    turn: event.payload.turn,
                    turns_survived: event.payload.turns_survived,
                    total_public_messages: event.payload.total_public_messages,
                    simulation_status: event.payload.simulation_status,
                  },
            karens_metrics: updatedList,
          };
        });
        break;
      }
    }
  }, []);

  useEffect(() => {
    fetch("/api/state")
      .then((r) => r.json())
      .then((snap: SessionSnapshot) => setSnapshot(snap))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let closed = false;
    let retryTimer: number | undefined;

    const connectWs = () => {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!closed) setConnected(true);
      };
      ws.onclose = () => {
        if (!closed) {
          setConnected(false);
          retryTimer = window.setTimeout(connectWs, 1500);
        }
      };
      ws.onerror = () => {
        ws.close();
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as TelemetryEvent;
          handleTelemetryEvent(parsed);
        } catch {
          // ignore invalid frame
        }
      };
    };

    connectWs();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      wsRef.current?.close();
    };
  }, [handleTelemetryEvent]);

  const callAction = useCallback(async (url: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      if (data.session_id) {
        setSnapshot(data as SessionSnapshot);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const toggleExpandedAgent = useCallback((agentId: string) => {
    setExpandedAgentId((prev) => (prev === agentId ? null : agentId));
  }, []);

  const sendHumanMessage = useCallback(
    async (text: string, replyToMessageId?: string | null) => {
      await callAction("/api/chat/human", {
        text,
        reply_to_message_id: replyToMessageId ?? null,
      });
    },
    [callAction]
  );

  return (
    <SimulationContext.Provider
      value={{
        snapshot,
        connected,
        busy,
        error,
        expandedAgentId,
        setExpandedAgentId,
        toggleExpandedAgent,
        sendHumanMessage,
        clearError: () => setError(null),
      }}
    >
      {children}
    </SimulationContext.Provider>
  );
}

export function useSimulation(): SimulationContextValue {
  const ctx = useContext(SimulationContext);
  if (!ctx) {
    throw new Error("useSimulation must be used inside SimulationProvider");
  }
  return ctx;
}
