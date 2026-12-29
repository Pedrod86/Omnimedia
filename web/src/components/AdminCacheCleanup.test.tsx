// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminCacheCleanup from "./AdminCacheCleanup";

const run = vi.fn();
let tasks: Array<{ key: string; name: string; state: string }> = [];

vi.mock("@/api/v2/request", () => ({
  v2: (...args: unknown[]) => run(...args),
  V2ProblemError: class extends Error {},
}));
vi.mock("@/hooks/queries/admin/tasks", () => ({
  useTasks: () => ({ data: tasks, isLoading: false, refetch: vi.fn() }),
  taskMutationMessage: () => "failed",
}));

describe("AdminCacheCleanup", () => {
  beforeEach(() => run.mockReset().mockResolvedValue(undefined));

  it("runs only the clean-up jobs this server has", async () => {
    tasks = [
      { key: "scan_libraries", name: "Scan", state: "idle" },
      { key: "database_maintenance", name: "Database Maintenance", state: "idle" },
      { key: "clean_cache_files", name: "Clean Cache Files and Folders", state: "idle" },
    ];
    render(<AdminCacheCleanup />);
    await userEvent.click(screen.getByRole("button", { name: "Clean cache" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls.map(([, options]) => options.path.key)).toEqual([
      "clean_cache_files",
      "database_maintenance",
    ]);
  });

  it("cannot be pressed when there is nothing to run", () => {
    tasks = [{ key: "scan_libraries", name: "Scan", state: "idle" }];
    render(<AdminCacheCleanup />);
    expect(screen.getByRole("button", { name: "Clean cache" })).toBeDisabled();
  });
});
