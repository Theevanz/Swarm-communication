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
    ? "bg-sky-50 text-slate-900 rounded-2xl rounded-br-sm border border-sky-200"
    : isKaren
      ? "bg-rose-50 text-slate-900 rounded-2xl rounded-br-sm border border-rose-200"
      : "bg-white text-slate-900 rounded-2xl rounded-bl-sm border border-slate-200 shadow-2xs";

  return (
    <div className={`group flex ${alignment}`}>
      <div className={`relative max-w-[85%] px-3 py-2 text-[13px] leading-snug ${bubbleClasses}`}>
        <div className="mb-0.5 flex items-center justify-between gap-3">
          <span
            className="text-xs font-semibold"
            style={{ color: isHuman ? "#0369a1" : message.avatar_color }}
          >
            {message.sender}
            {isKaren && (
              <span className="ml-1.5 rounded bg-rose-100 px-1 py-0.5 text-[9px] font-bold uppercase tracking-wider text-rose-700 border border-rose-200">
                Karen
              </span>
            )}
          </span>

          <button
            type="button"
            onClick={() => onReplySelect(message)}
            title="Reply to this message"
            className="opacity-0 transition group-hover:opacity-100 text-slate-400 hover:text-sky-600 cursor-pointer"
          >
            <CornerUpLeft className="h-3 w-3" />
          </button>
        </div>

        {message.reply_preview && (
          <div className="mb-1.5 rounded border-l-2 border-sky-500 bg-slate-100/80 px-2 py-1 text-[11px] text-slate-600">
            <div className="font-semibold text-sky-700">{message.reply_preview.sender}</div>
            <div className="line-clamp-1">{message.reply_preview.text}</div>
          </div>
        )}

        <p className="whitespace-pre-wrap break-words text-slate-800">{message.text}</p>

        <div className="mt-1 flex items-center justify-end gap-1.5 font-mono text-[10px] text-slate-400">
          <span>{message.message_id}</span>
          <span>·</span>
          <span>{formatTime(message.timestamp)}</span>
        </div>
      </div>
    </div>
  );
}
