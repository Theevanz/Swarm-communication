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
    <section className="flex h-full min-h-0 flex-col overflow-hidden border-r border-slate-200 bg-slate-50 p-2.5">
      <div className="mb-1.5 flex w-full shrink-0 items-center justify-between gap-1.5 px-0.5 text-[10px] text-slate-500">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-semibold uppercase tracking-wider text-sky-700">
            Group Chat
          </span>
          {roomId && (
            <span
              title={`Isolated MCP room_id: ${roomId}`}
              className="truncate rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
            >
              #{roomId}
            </span>
          )}
        </div>
        <span className="shrink-0">
          {memberNames.length === 0 ? "Waiting" : `${memberNames.length} bots`}
        </span>
      </div>

      {/* Smartphone Frame */}
      <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[24px] border-[4px] border-slate-200 bg-white shadow-sm ring-1 ring-slate-200">
        {/* Top Phone Speaker Notch */}
        <div className="flex shrink-0 items-center justify-between bg-slate-100 px-4 pt-1.5 pb-1 text-[10px] font-mono text-slate-500">
          <span>11:10</span>
          <div className="h-2.5 w-16 rounded-full border border-slate-200 bg-white" />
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
