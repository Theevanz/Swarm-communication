import { ArrowLeft, Users } from "lucide-react";

interface TelegramHeaderProps {
  groupName: string;
  memberNames: string[];
  typingAgents: string[];
}

export function TelegramHeader({ groupName, memberNames, typingAgents }: TelegramHeaderProps) {
  const subtitle =
    typingAgents.length > 0
      ? `${typingAgents.join(", ")} ${typingAgents.length === 1 ? "is" : "are"} typing...`
      : memberNames.join(", ");

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-slate-800/90 bg-[#17212b] px-3.5 py-2.5">
      <button
        type="button"
        aria-label="Back"
        className="rounded-full p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
      >
        <ArrowLeft className="h-4 w-4" />
      </button>

      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow-sm">
        <Users className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-100">{groupName}</div>
        <div
          className={`truncate text-[11px] ${
            typingAgents.length > 0 ? "font-medium text-sky-400 animate-pulse" : "text-slate-400"
          }`}
        >
          {subtitle || "Waiting for members..."}
        </div>
      </div>
    </div>
  );
}
