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
    <div className="shrink-0 border-t border-slate-800/90 bg-[#17212b]">
      {replyTarget && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#1c2936] px-3 py-1.5 text-[11px]">
          <div className="min-w-0 flex-1 border-l-2 border-sky-400 pl-2">
            <div className="font-semibold text-sky-300">Replying to {replyTarget.sender}</div>
            <div className="truncate text-slate-400">{replyTarget.text}</div>
          </div>
          <button
            type="button"
            onClick={onClearReply}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          title="Attachment placeholder"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800/80 text-slate-400 transition hover:text-slate-200"
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled}
          placeholder="Message group as You..."
          className="h-9 flex-1 rounded-full border border-slate-700/70 bg-[#0e1621] px-3.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
        />

        <button
          type="submit"
          disabled={!text.trim() || disabled}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-500 text-white shadow-sm transition hover:bg-sky-400 disabled:bg-slate-700 disabled:text-slate-500 cursor-pointer"
          aria-label="Send message"
        >
          <SendHorizontal className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
