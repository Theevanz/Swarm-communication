import { useEffect, useRef } from "react";
import type { UiChatMessage } from "../../types/simulation";
import { MessageBubble } from "./MessageBubble";

interface TelegramMessageFeedProps {
  messages: UiChatMessage[];
  typingAgents: string[];
  claim: string;
  onReplySelect: (msg: UiChatMessage) => void;
}

export function TelegramMessageFeed({
  messages,
  typingAgents,
  claim,
  onReplySelect,
}: TelegramMessageFeedProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, typingAgents.length]);

  return (
    <div className="telegram-wallpaper custom-scrollbar min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5 space-y-2">
      {/* Pinned topic pill */}
      <div className="sticky top-0 z-10 flex justify-center pb-1">
        <div className="max-w-[96%] truncate rounded-full border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] text-slate-700 shadow-xs backdrop-blur">
          <span className="font-semibold text-amber-700">Topic:</span> {claim}
        </div>
      </div>

      {messages.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-slate-500 px-6">
          <p className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            Public group chat is empty. Press <strong className="text-emerald-700">Start</strong>{" "}
            or <strong className="text-sky-700">Step 1 Turn</strong> to watch Karen kick off the
            argument.
          </p>
        </div>
      ) : (
        messages.map((msg) => (
          <MessageBubble key={msg.message_id} message={msg} onReplySelect={onReplySelect} />
        ))
      )}

      {typingAgents.length > 0 && (
        <div className="flex items-center gap-2 px-1 py-1 text-xs text-sky-700">
          <span className="inline-flex gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce [animation-delay:-0.2s]" />
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce [animation-delay:-0.1s]" />
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce" />
          </span>
          <span>
            {typingAgents.join(", ")} {typingAgents.length === 1 ? "is" : "are"} typing...
          </span>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
}
