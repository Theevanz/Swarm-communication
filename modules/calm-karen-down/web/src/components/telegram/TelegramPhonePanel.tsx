import { useState } from "react";
import { useSimulation } from "../../context/SimulationContext";
import type { UiChatMessage } from "../../types/simulation";
import { TelegramHeader } from "./TelegramHeader";
import { TelegramInputBar } from "./TelegramInputBar";
import { TelegramMessageFeed } from "./TelegramMessageFeed";

export function TelegramPhonePanel() {
  const { snapshot, sendHumanMessage, busy } = useSimulation();
  const [replyTarget, setReplyTarget] = useState<UiChatMessage | null>(null);

  const groupName = snapshot?.scenario.group_name ?? "Neighborhood Group Chat";
  const memberNames = snapshot?.agents.map((a) => a.name) ?? [];
  const messages = snapshot?.messages ?? [];
  const typingAgents = snapshot?.typing_agents ?? [];
  const claim = snapshot?.scenario.claim ?? "";
  const roomId = snapshot?.room_id ?? null;

  return (
    <section className="flex h-full min-h-0 flex-col items-center justify-center bg-slate-950/60 p-4 border-r border-slate-800/80">
      <div className="mb-2 flex w-full max-w-[420px] items-center justify-between gap-2 px-1 text-[11px] text-slate-400">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-semibold uppercase tracking-wider text-sky-400">
            Public Group Chat (MCP Only)
          </span>
          {roomId && (
            <span
              title={`Isolated MCP room_id: ${roomId}`}
              className="truncate rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 ring-1 ring-slate-800"
            >
              #{roomId}
            </span>
          )}
        </div>
        <span className="shrink-0">
          {memberNames.length === 0
            ? "Waiting for /swarm"
            : `Visible to all ${memberNames.length} bots`}
        </span>
      </div>

      {/* Smartphone Frame */}
      <div className="flex min-h-0 w-full max-w-[420px] flex-1 flex-col overflow-hidden rounded-[36px] border-[6px] border-slate-800 bg-[#0e1621] shadow-[0_24px_60px_-15px_rgba(0,0,0,0.85)] ring-1 ring-slate-700/60">
        {/* Top Phone Speaker Notch */}
        <div className="flex shrink-0 items-center justify-between bg-[#17212b] px-6 pt-2 pb-1 text-[10px] text-slate-400">
          <span>11:10</span>
          <div className="h-3 w-20 rounded-full bg-slate-950/90 border border-slate-800" />
          <span>5G</span>
        </div>

        <TelegramHeader
          groupName={groupName}
          memberNames={memberNames}
          typingAgents={typingAgents}
        />

        <TelegramMessageFeed
          messages={messages}
          typingAgents={typingAgents}
          claim={claim}
          onReplySelect={setReplyTarget}
        />

        <TelegramInputBar
          replyTarget={replyTarget}
          onClearReply={() => setReplyTarget(null)}
          onSend={sendHumanMessage}
          disabled={busy}
        />
      </div>
    </section>
  );
}
