import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { v2Problem } from "@/api/v2/problems.test-support";
import ProfileCustomSectionsSwitch from "./ProfileCustomSectionsSwitch";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/api/v2/request", async () => ({
  ...(await vi.importActual<typeof import("@/api/v2/request")>("@/api/v2/request")),
  v2: mocks.request,
}));

it("saves the setting against the version it read", async () => {
  let allowed = false;
  mocks.request.mockImplementation(
    async (
      op: string,
      args: {
        onResponse?: (r: Response) => void;
        body?: { allow_profile_custom_sections: boolean };
      },
    ) => {
      if (op.startsWith("PUT")) allowed = args.body!.allow_profile_custom_sections;
      args.onResponse?.(new Response(null, { headers: { ETag: '"v1"' } }));
      return { allow_profile_custom_sections: allowed };
    },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProfileCustomSectionsSwitch />
    </QueryClientProvider>,
  );
  const toggle = await screen.findByRole("switch");
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(mocks.request).toHaveBeenCalledWith("PUT /api/v2/admin/settings/sections", {
    headers: { "If-Match": '"v1"' },
    body: { allow_profile_custom_sections: true },
  });
});

it("is not shown on a server without the setting", async () => {
  mocks.request.mockRejectedValue(
    v2Problem(404, "not_found", "No operation is registered at this path."),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProfileCustomSectionsSwitch />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByRole("switch")).toBeNull());
});
