import { CornerUpLeft } from "lucide-react";
import type { UiChatMessage } from "../../types/simulation";

interface MessageBubbleProps {
  message: UiChatMessage;
  onReplySelect: (message: UiChatMessage) => void;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function MessageBubble({ message, onReplySelect }: MessageBubbleProps) {
  const isKaren = message.sender_role === "karen";
  const isHuman = message.sender_role === "human";

  const alignment = isKaren || isHuman ? "justify-end" : "justify-start";

  const bubbleClasses = isHuman
    ? "bg-[#2b5278] text-slate-50 rounded-2xl rounded-br-sm border border-sky-400/20"
    : isKaren
      ? "bg-[#3d1c24] text-rose-50 rounded-2xl rounded-br-sm border border-rose-500/40 shadow-sm shadow-rose-950/40"
      : "bg-[#182533] text-slate-100 rounded-2xl rounded-bl-sm border border-slate-700/60";

  return (
    <div className={`group flex ${alignment}`}>
      <div className={`relative max-w-[85%] px-3 py-2 text-[13px] leading-snug ${bubbleClasses}`}>
        <div className="mb-0.5 flex items-center justify-between gap-3">
          <span
            className="text-xs font-semibold"
            style={{ color: isHuman ? "#7dd3fc" : message.avatar_color }}
          >
            {message.sender}
            {isKaren && (
              <span className="ml-1.5 rounded bg-rose-500/20 px-1 py-0.5 text-[9px] font-bold uppercase tracking-wider text-rose-300">
                Karen
              </span>
            )}
          </span>

          <button
            type="button"
            onClick={() => onReplySelect(message)}
            title="Reply to this message"
            className="opacity-0 transition group-hover:opacity-100 text-slate-400 hover:text-sky-300 cursor-pointer"
          >
            <CornerUpLeft className="h-3 w-3" />
          </button>
        </div>

        {message.reply_preview && (
          <div className="mb-1.5 rounded border-l-2 border-sky-400/80 bg-black/25 px-2 py-1 text-[11px] text-slate-300">
            <div className="font-semibold text-sky-300">{message.reply_preview.sender}</div>
            <div className="line-clamp-1 opacity-85">{message.reply_preview.text}</div>
          </div>
        )}

        <p className="whitespace-pre-wrap break-words">{message.text}</p>

        <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-slate-400/85">
          <span>{message.message_id}</span>
          <span>·</span>
          <span>{formatTime(message.timestamp)}</span>
        </div>
      </div>
    </div>
  );
}
