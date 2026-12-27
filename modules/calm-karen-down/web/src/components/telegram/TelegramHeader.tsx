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
    <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2.5 py-2">
      <button
        type="button"
        aria-label="Back"
        className="rounded-full p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
      >
        <ArrowLeft className="h-4 w-4" />
      </button>

      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sky-200 bg-sky-50 text-sky-700">
        <Users className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-900">{groupName}</div>
        <div
          className={`truncate text-[11px] ${
            typingAgents.length > 0 ? "font-medium text-sky-600 animate-pulse" : "text-slate-500"
          }`}
        >
          {subtitle || "Waiting for members..."}
        </div>
      </div>
    </div>
  );
}
