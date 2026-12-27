import { useState, type FormEvent } from "react";
import { Paperclip, SendHorizontal, X } from "lucide-react";
import type { UiChatMessage } from "../../types/simulation";

interface TelegramInputBarProps {
  replyTarget: UiChatMessage | null;
  onClearReply: () => void;
  onSend: (text: string, replyToMessageId?: string | null) => Promise<void>;
  disabled?: boolean;
}

export function TelegramInputBar({
  replyTarget,
  onClearReply,
  onSend,
  disabled,
}: TelegramInputBarProps) {
  const [text, setText] = useState("");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    setText("");
    const replyId = replyTarget?.message_id ?? null;
    onClearReply();
    await onSend(trimmed, replyId);
  };

  return (
    <div className="shrink-0 border-t border-slate-200 bg-white">
      {replyTarget && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px]">
          <div className="min-w-0 flex-1 border-l-2 border-sky-500 pl-2">
            <div className="font-semibold text-sky-700">Replying to {replyTarget.sender}</div>
            <div className="truncate text-slate-500">{replyTarget.text}</div>
          </div>
          <button
            type="button"
            onClick={onClearReply}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-center gap-1.5 px-2 py-2">
        <button
          type="button"
          title="Attachment placeholder"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition hover:text-slate-700"
        >
          <Paperclip className="h-3.5 w-3.5" />
        </button>

        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled}
          placeholder="Message group as You..."
          className="h-8 min-w-0 flex-1 rounded-full border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-sky-500 focus:bg-white"
        />

        <button
          type="submit"
          disabled={!text.trim() || disabled}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-600 text-white shadow-2xs transition hover:bg-sky-500 disabled:bg-slate-200 disabled:text-slate-400 cursor-pointer"
          aria-label="Send message"
        >
          <SendHorizontal className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
