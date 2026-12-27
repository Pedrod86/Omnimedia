import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeQueryDefinition } from "@/api/types";
import SaveToHomeButton from "./SaveToHomeButton";

const mocks = vi.hoisted(() => ({ request: vi.fn(), role: "user", allowed: true }));
vi.mock("@/api/v2/request", async () => ({
  ...(await vi.importActual<typeof import("@/api/v2/request")>("@/api/v2/request")),
  v2: mocks.request,
}));
vi.mock("@/hooks/useAuth", () => ({ useOptionalAuth: () => ({ user: { role: mocks.role } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const stored = {
  id: "o1",
  section_id: "admin-1",
  position: 3,
  hidden: true,
  removed: false,
  title: "Kept",
  created_at: "2026-01-02T03:04:05.000Z",
};

function show() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SaveToHomeButton
        queryDefinition={normalizeQueryDefinition({
          library_ids: [7],
          media_scope: "movie",
          match: "all",
          groups: [
            { match: "all", rules: [{ field: "genre", op: "is", value: "Science Fiction" }] },
          ],
          sort: { field: "title", order: "asc" },
        })}
      />
    </QueryClientProvider>,
  );
}

describe("SaveToHomeButton", () => {
  beforeEach(() => {
    mocks.role = "user";
    mocks.allowed = true;
    mocks.request.mockReset();
    mocks.request.mockImplementation(async (op: string) => {
      if (op.endsWith("/flags")) return { allow_profile_custom_sections: mocks.allowed };
      if (op.endsWith("/settings")) return { items: [{ position: 0 }, { position: 3 }] };
      if (op.startsWith("GET")) return { items: [stored] };
    });
  });

  it("appends the filtered view as the last row and keeps saved rows", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Save to Home" }));
    expect(screen.getByText("Genre: Science Fiction")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Row name"), { target: { value: " Sci-Fi Night " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const put = mocks.request.mock.calls.find(([op]) => op.startsWith("PUT"))!;
    const { overrides } = put[1].body;
    expect(overrides).toHaveLength(2);
    expect(overrides[0]).toMatchObject({ id: "o1", hidden: true, title: "Kept", position: 3 });
    expect(overrides[0]).not.toHaveProperty("created_at");
    expect(overrides[1]).toMatchObject({
      is_user_added: true,
      user_section_type: "custom_filter",
      user_title: "Sci-Fi Night",
      position: 4,
      user_config: { library_ids: [7], media_scope: "movie" },
    });
  });

  it("is hidden when the server does not allow custom rows, except for administrators", async () => {
    mocks.allowed = false;
    show();
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Save to Home" })).toBeNull();
    mocks.role = "admin";
    show();
    expect(await screen.findByRole("button", { name: "Save to Home" })).toBeTruthy();
  });
});
