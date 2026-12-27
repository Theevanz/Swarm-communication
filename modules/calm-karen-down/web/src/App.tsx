import { X } from "lucide-react";
import { MindStackPanel } from "./components/mindstack/MindStackPanel";
import { TelegramPhonePanel } from "./components/telegram/TelegramPhonePanel";
import { TopControlBar } from "./components/TopControlBar";
import { SimulationProvider, useSimulation } from "./context/SimulationContext";

function WorkspaceLayout() {
  const { error, clearError } = useSimulation();

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      <TopControlBar />

      {error && (
        <div className="flex shrink-0 items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-700">
          <span>{error}</span>
          <button
            type="button"
            onClick={clearError}
            className="rounded p-0.5 hover:bg-rose-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-[minmax(240px,25%)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden">
        <TelegramPhonePanel />
        <MindStackPanel />
      </main>
    </div>
  );
}

export default function App() {
  return (
    <SimulationProvider>
      <WorkspaceLayout />
    </SimulationProvider>
  );
}
