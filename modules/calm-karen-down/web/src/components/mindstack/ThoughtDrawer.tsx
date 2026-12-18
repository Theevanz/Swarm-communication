import { useEffect, useRef } from "react";
import type { AgentThoughtEntry } from "../../types/simulation";
import { ThoughtLogEntry } from "./ThoughtLogEntry";

interface ThoughtDrawerProps {
  drawerTitle: string;
  archetypeLabel: string;
  isKaren: boolean;
  thoughts: AgentThoughtEntry[];
}

export function ThoughtDrawer({
  drawerTitle,
  archetypeLabel,
  isKaren,
  thoughts,
}: ThoughtDrawerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [thoughts.length]);

  return (
    <div className="flex h-[45vh] min-h-[260px] max-h-[480px] flex-col border-t border-slate-800/90 bg-slate-900/70">
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800/80 px-4 py-2">
        <div className="flex items-center gap-2">
          <span
            className={`text-xs font-bold uppercase tracking-wider ${
              isKaren ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            {drawerTitle}
          </span>
          <span className="text-[11px] text-slate-400">· {archetypeLabel}</span>
        </div>
        <span className="text-[11px] text-slate-400">
          {thoughts.length} {thoughts.length === 1 ? "thought" : "thoughts"} logged
        </span>
      </div>

      <div ref={scrollRef} className="custom-scrollbar flex-1 overflow-y-auto p-3 space-y-2.5">
        {thoughts.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-500">
            No internal thoughts recorded yet for this agent.
          </div>
        ) : (
          thoughts.map((entry) => <ThoughtLogEntry key={entry.entry_id} entry={entry} />)
        )}
      </div>
    </div>
  );
}
