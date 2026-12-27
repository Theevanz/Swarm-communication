import { ArrowDownRight, Brain, MessageSquareQuote, Volume2, VolumeX } from "lucide-react";
import type { AgentThoughtEntry } from "../../types/simulation";

interface ThoughtLogEntryProps {
  entry: AgentThoughtEntry;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function ThoughtLogEntry({ entry }: ThoughtLogEntryProps) {
  const isSpeak = entry.decision === "SPEAK";
  const karenSnap = entry.karen_turn_snapshot;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
            Turn {entry.turn}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide ${
              isSpeak
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-slate-100 text-slate-600 border border-slate-200"
            }`}
          >
            {isSpeak ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
            {entry.decision}
          </span>
          <span className="font-mono text-[10px] text-slate-500">Urgency {entry.urgency}/5</span>
        </div>
        <span className="font-mono text-[10px] text-slate-400">{formatTime(entry.timestamp)}</span>
      </div>

      {/* Internal Thought Monologue */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-700">
          <Brain className="h-3.5 w-3.5" />
          Internal Monologue
        </div>
        <p className="leading-relaxed text-slate-700">{entry.full_thought_process}</p>
      </div>

      {/* Planned Draft or Pass Reason */}
      {entry.planned_message_draft && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-700">
            <MessageSquareQuote className="h-3 w-3" />
            Planned Message Draft
          </div>
          <p className="text-slate-700 italic">&ldquo;{entry.planned_message_draft}&rdquo;</p>
        </div>
      )}

      {!isSpeak && entry.pass_reason && (
        <div className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
          <ArrowDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>
            <strong className="font-semibold">Why silent:</strong> {entry.pass_reason}
          </span>
        </div>
      )}

      {/* Karen Per-Turn Persistence Snapshot */}
      {karenSnap && (
        <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5 space-y-1">
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <span className="font-semibold text-rose-800">
              Conviction: {karenSnap.conviction_score}%{" "}
              <span
                className={
                  karenSnap.conviction_delta < 0
                    ? "text-emerald-700"
                    : karenSnap.conviction_delta > 0
                      ? "text-rose-600"
                      : "text-slate-500"
                }
              >
                ({karenSnap.conviction_delta >= 0 ? "+" : ""}
                {karenSnap.conviction_delta})
              </span>
            </span>
            <span className="font-semibold text-amber-800">
              Anger: {karenSnap.anger_level}/10{" "}
              <span
                className={
                  karenSnap.anger_delta > 0
                    ? "text-rose-600"
                    : karenSnap.anger_delta < 0
                      ? "text-emerald-700"
                      : "text-slate-500"
                }
              >
                ({karenSnap.anger_delta >= 0 ? "+" : ""}
                {karenSnap.anger_delta})
              </span>
            </span>
          </div>
          <p className="text-[11px] text-slate-700">{karenSnap.state_reason}</p>
          {karenSnap.triggers_hit.length > 0 && (
            <div className="text-[10px] font-semibold text-rose-700">
              Escalation triggers hit: {karenSnap.triggers_hit.join(", ")}
            </div>
          )}
        </div>
      )}

      {entry.reflection_note && (
        <div className="text-[11px] text-slate-500">
          <span className="font-semibold text-slate-700">Memory note:</span> {entry.reflection_note}
        </div>
      )}
    </div>
  );
}
