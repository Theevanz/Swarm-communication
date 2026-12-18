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
    <div className="rounded-xl border border-slate-800/90 bg-slate-950/75 p-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
            Turn {entry.turn}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide ${
              isSpeak
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                : "bg-slate-700/50 text-slate-300 border border-slate-600/40"
            }`}
          >
            {isSpeak ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
            {entry.decision}
          </span>
          <span className="text-[10px] text-slate-400">Urgency {entry.urgency}/5</span>
        </div>
        <span className="font-mono text-[10px] text-slate-500">{formatTime(entry.timestamp)}</span>
      </div>

      {/* Internal Thought Monologue */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-300">
          <Brain className="h-3.5 w-3.5" />
          Internal Monologue
        </div>
        <p className="leading-relaxed text-slate-200">{entry.full_thought_process}</p>
      </div>

      {/* Planned Draft or Pass Reason */}
      {entry.planned_message_draft && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
            <MessageSquareQuote className="h-3 w-3" />
            Planned Message Draft
          </div>
          <p className="text-slate-200 italic">&ldquo;{entry.planned_message_draft}&rdquo;</p>
        </div>
      )}

      {!isSpeak && entry.pass_reason && (
        <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-1.5 text-[11px] text-amber-200/90">
          <ArrowDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>
            <strong className="font-semibold">Why silent:</strong> {entry.pass_reason}
          </span>
        </div>
      )}

      {/* Karen Per-Turn Persistence Snapshot */}
      {karenSnap && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-950/25 p-2.5 space-y-1">
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <span className="font-semibold text-rose-200">
              Conviction: {karenSnap.conviction_score}%{" "}
              <span
                className={
                  karenSnap.conviction_delta < 0
                    ? "text-emerald-300"
                    : karenSnap.conviction_delta > 0
                      ? "text-rose-400"
                      : "text-slate-400"
                }
              >
                ({karenSnap.conviction_delta >= 0 ? "+" : ""}
                {karenSnap.conviction_delta})
              </span>
            </span>
            <span className="font-semibold text-amber-200">
              Anger: {karenSnap.anger_level}/10{" "}
              <span
                className={
                  karenSnap.anger_delta > 0
                    ? "text-rose-400"
                    : karenSnap.anger_delta < 0
                      ? "text-emerald-300"
                      : "text-slate-400"
                }
              >
                ({karenSnap.anger_delta >= 0 ? "+" : ""}
                {karenSnap.anger_delta})
              </span>
            </span>
          </div>
          <p className="text-[11px] text-slate-300">{karenSnap.state_reason}</p>
          {karenSnap.triggers_hit.length > 0 && (
            <div className="text-[10px] font-semibold text-rose-300">
              Escalation triggers hit: {karenSnap.triggers_hit.join(", ")}
            </div>
          )}
        </div>
      )}

      {entry.reflection_note && (
        <div className="text-[11px] text-slate-400">
          <span className="font-semibold text-slate-300">Memory note:</span> {entry.reflection_note}
        </div>
      )}
    </div>
  );
}
