import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type {
  SessionSnapshot,
  TelemetryEvent,
} from "../types/simulation";
import { apiUrl, wsUrl } from "../utils/basePath";
import {
  buildKarenReplayFrames,
  type KarenReplayFrame,
  type ReplayBundlePayload,
} from "../utils/replayBuilder";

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
  // Static replay controls
  isReplay: boolean;
  replayLoading: boolean;
  replayError: string | null;
  replayFrames: KarenReplayFrame[];
  replayIndex: number;
  replayPlaying: boolean;
  replaySpeed: number;
  toggleReplayPlay: () => void;
  replayPrev: () => void;
  replayNext: () => void;
  replaySeek: (idx: number) => void;
  replayJumpEnd: () => void;
  setReplaySpeed: (speed: number) => void;
}

const SimulationContext = createContext<SimulationContextValue | null>(null);

function getInitialReplayKey(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("replay");
  return raw && raw.trim() ? raw.trim() : null;
}

export function SimulationProvider({ children }: { children: React.ReactNode }) {
  const [replayKey] = useState<string | null>(() => getInitialReplayKey());
  const isReplay = Boolean(replayKey);

  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Replay state
  const [replayLoading, setReplayLoading] = useState<boolean>(isReplay);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replayFrames, setReplayFrames] = useState<KarenReplayFrame[]>([]);
  const [replayIndex, setReplayIndex] = useState<number>(0);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [replaySpeed, setReplaySpeed] = useState<number>(1);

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

  // Load static replay bundle when ?replay=<key> is present
  useEffect(() => {
    if (!replayKey) return;
    let cancelled = false;
    setReplayLoading(true);
    setReplayError(null);
    setReplayPlaying(false);

    fetch(`/api/bulletin/runs/${encodeURIComponent(replayKey)}/replay`, {
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Could not load replay (HTTP ${res.status})`);
        }
        return (await res.json()) as ReplayBundlePayload;
      })
      .then((bundle) => {
        if (cancelled) return;
        const frames = buildKarenReplayFrames(bundle);
        setReplayFrames(frames);
        if (frames.length > 0) {
          const endIdx = frames.length - 1;
          setReplayIndex(endIdx);
          setSnapshot(frames[endIdx].snapshot);
        } else {
          setReplayIndex(0);
          setSnapshot(null);
        }
        setReplayLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setReplayError(err instanceof Error ? err.message : String(err));
        setReplayLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [replayKey]);

  // Sync active replay frame to snapshot + notify Portal parent
  useEffect(() => {
    if (!isReplay || replayFrames.length === 0) return;
    const clamped = Math.max(0, Math.min(replayFrames.length - 1, replayIndex));
    const frame = replayFrames[clamped];
    if (!frame) return;
    setSnapshot(frame.snapshot);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        {
          type: "karen_replay_state",
          roomId: replayKey,
          step: clamped,
          totalSteps: replayFrames.length,
          isAtEnd: clamped >= replayFrames.length - 1,
          playing: replayPlaying,
          snapshot: frame.snapshot,
          visibleMessageIds: frame.visibleMessageIds,
        },
        "*"
      );
    }
  }, [isReplay, replayFrames, replayIndex, replayPlaying, replayKey]);

  // Advance timer when playing static replay
  useEffect(() => {
    if (!isReplay || !replayPlaying || replayFrames.length === 0) return;
    const intervalMs = Math.max(180, Math.round(950 / replaySpeed));
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        const next = prev + 1;
        if (next >= replayFrames.length - 1) {
          setReplayPlaying(false);
          return Math.max(0, replayFrames.length - 1);
        }
        return next;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isReplay, replayPlaying, replayFrames.length, replaySpeed]);

  // Live mode: initial state fetch + WebSocket subscription
  useEffect(() => {
    if (isReplay) return;
    fetch(apiUrl("api/state"))
      .then((r) => r.json())
      .then((snap: SessionSnapshot) => setSnapshot(snap))
      .catch(() => {});
  }, [isReplay]);

  useEffect(() => {
    if (isReplay) return;
    let closed = false;
    let retryTimer: number | undefined;

    const connectWs = () => {
      const ws = new WebSocket(wsUrl("ws"));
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
  }, [isReplay, handleTelemetryEvent]);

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
      if (isReplay) return;
      await callAction(apiUrl("api/chat/human"), {
        text,
        reply_to_message_id: replyToMessageId ?? null,
      });
    },
    [isReplay, callAction]
  );

  const toggleReplayPlay = useCallback(() => {
    if (replayFrames.length <= 1) return;
    setReplayPlaying((prev) => {
      if (prev) return false;
      setReplayIndex((curr) => (curr >= replayFrames.length - 1 ? 0 : curr));
      return true;
    });
  }, [replayFrames.length]);

  const replayPrev = useCallback(() => {
    setReplayPlaying(false);
    setReplayIndex((curr) => Math.max(0, curr - 1));
  }, []);

  const replayNext = useCallback(() => {
    setReplayPlaying(false);
    setReplayIndex((curr) => Math.min(Math.max(0, replayFrames.length - 1), curr + 1));
  }, [replayFrames.length]);

  const replaySeek = useCallback(
    (idx: number) => {
      setReplayPlaying(false);
      setReplayIndex(Math.max(0, Math.min(Math.max(0, replayFrames.length - 1), idx)));
    },
    [replayFrames.length]
  );

  const replayJumpEnd = useCallback(() => {
    setReplayPlaying(false);
    setReplayIndex(Math.max(0, replayFrames.length - 1));
  }, [replayFrames.length]);

  // Listen for Portal topbar Replay/Pause/Final commands
  useEffect(() => {
    if (!isReplay) return;
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { type?: string; action?: string } | null | undefined;
      if (!data || data.type !== "portal_replay_command") return;
      if (data.action === "toggle") {
        toggleReplayPlay();
      } else if (data.action === "start") {
        if (replayFrames.length > 1) {
          setReplayIndex((curr) => (curr >= replayFrames.length - 1 ? 0 : curr));
          setReplayPlaying(true);
        }
      } else if (data.action === "pause") {
        setReplayPlaying(false);
      } else if (data.action === "final") {
        replayJumpEnd();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isReplay, replayFrames.length, toggleReplayPlay, replayJumpEnd]);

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
        isReplay,
        replayLoading,
        replayError,
        replayFrames,
        replayIndex,
        replayPlaying,
        replaySpeed,
        toggleReplayPlay,
        replayPrev,
        replayNext,
        replaySeek,
        replayJumpEnd,
        setReplaySpeed,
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
