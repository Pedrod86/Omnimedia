import { useEffect, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { TaskInfo } from "@/api/types";
import { v2 } from "@/api/v2/request";
import { Button } from "@/components/ui/button";
import { taskMutationMessage, useTasks } from "@/hooks/queries/admin/tasks";
import { formatRelativeTime } from "@/lib/date";

// The server's own clean-up jobs, most useful first. A server only lists the
// ones it has: a Silo server behind the pass-through has no clean_cache_files.
const CLEANUP_TASKS = [
  "clean_cache_files",
  "cleanup_artwork_revisions",
  "sweep_artwork_storage",
  "database_maintenance",
];

function taskOutcome(task: TaskInfo): string {
  if (task.state !== "idle") return "Cleaning now";
  const last = task.last_execution;
  if (!last) return "Not run yet";
  const when = formatRelativeTime(last.completed_at);
  return last.status === "completed" ? `Cleaned ${when}` : `Did not finish ${when}`;
}

/** One button that empties the server's leftover cache files and folders. */
export default function AdminCacheCleanup() {
  const { data: tasks = [], isLoading, refetch } = useTasks();
  const [starting, setStarting] = useState(false);
  const available = CLEANUP_TASKS.flatMap((key) => tasks.filter((task) => task.key === key));
  const running = available.some((task) => task.state !== "idle");

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void refetch(), 2_000);
    return () => window.clearInterval(timer);
  }, [running, refetch]);

  async function clean() {
    setStarting(true);
    const failures: string[] = [];
    let started = 0;
    for (const task of available.filter((entry) => entry.state === "idle")) {
      try {
        await v2("POST /api/v2/admin/tasks/{key}/run", {
          path: { key: task.key },
          retryAuthentication: false,
        });
        started += 1;
      } catch (error) {
        failures.push(`${task.name}: ${taskMutationMessage(error)}`);
      }
    }
    setStarting(false);
    void refetch();
    if (failures.length > 0) toast.error(failures.join("\n"));
    if (started > 0) toast.success("Cleaning started");
  }

  return (
    <section className="surface-panel space-y-4 rounded-[1.4rem] border-0 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-1">
          <h2 className="text-lg font-semibold">Clean cache</h2>
          <p className="text-muted-foreground text-sm">
            Deletes leftover files and folders this server can make again, such as finished
            transcodes, extracted subtitles and unused artwork. Your media, accounts and watch
            history are not touched, and anything in use is kept.
          </p>
        </div>
        <Button
          onClick={() => void clean()}
          disabled={isLoading || starting || running || available.length === 0}
        >
          {starting || running ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
          )}
          {running ? "Cleaning…" : "Clean cache"}
        </Button>
      </div>
      {!isLoading && available.length === 0 ? (
        <p className="text-muted-foreground text-sm">This server has no clean-up jobs to run.</p>
      ) : (
        <ul className="divide-border divide-y text-sm">
          {available.map((task) => (
            <li key={task.key} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
              <span className="font-medium">{task.name}</span>
              <span className="text-muted-foreground">{taskOutcome(task)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
