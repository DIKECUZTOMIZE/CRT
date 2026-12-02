import React from "react";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  updateUserProfile: vi.fn(),
  toggleSavedEvent: vi.fn(),
  useUserProfile: vi.fn(),
}));

vi.mock("../api/userProfile.api.js", () => ({
  updateUserProfile: mocks.updateUserProfile,
  toggleSavedEvent: mocks.toggleSavedEvent,
}));

vi.mock("./useUserProfile.jsx", () => ({
  useUserProfile: mocks.useUserProfile,
}));

import { useUserProfilePage } from "./useUserProfilePage.js";

const createProfilePageHarness = () => {
  const queryClient = new QueryClient();
  let hook;

  function Probe() {
    hook = useUserProfilePage();
    return null;
  }

  renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(Probe)
    )
  );

  return { hook, queryClient };
};

const assertBothInvalidationsRan = (queryClient) => {
  assert.deepEqual(
    queryClient.invalidateQueries.mock.calls.map(([filters]) => filters.queryKey),
    [["user-profile"], ["user-saved-events"]]
  );
};

beforeEach(() => {
  mocks.updateUserProfile.mockReset();
  mocks.toggleSavedEvent.mockReset();
  mocks.useUserProfile.mockReset();
  mocks.useUserProfile.mockReturnValue({
    user: null,
    savedEvents: [],
    isSavedEventsLoading: false,
    isSavedEventsError: false,
    refetchSavedEvents: vi.fn(),
  });
});

test("updates the profile cache for a current session and runs both invalidations", async () => {
  const { hook, queryClient } = createProfilePageHarness();
  const formData = {
    personal: {
      fullName: "CRT User",
      email: "user@example.com",
      phone: "12345",
      avatar: "avatar.jpg",
      city: "Guwahati",
    },
  };
  const updatedUser = { id: "user-1", fullName: "CRT User" };
  queryClient.invalidateQueries = vi.fn().mockResolvedValue(undefined);
  mocks.updateUserProfile.mockResolvedValue(updatedUser);

  try {
    await hook.handleProfileSave(formData, { isCurrent: () => true });

    assert.equal(queryClient.getQueryData(["user-profile"]), updatedUser);
    assert.deepEqual(mocks.updateUserProfile.mock.calls, [[{
      fullName: "CRT User",
      email: "user@example.com",
      phone: "12345",
      avatar: "avatar.jpg",
      address: "Guwahati",
    }]]);
    assertBothInvalidationsRan(queryClient);
  } finally {
    queryClient.clear();
  }
});

test("skips the direct cache write for a stale session and still runs both invalidations", async () => {
  const { hook, queryClient } = createProfilePageHarness();
  const cachedUser = { id: "user-1", fullName: "Newer profile" };
  queryClient.setQueryData(["user-profile"], cachedUser);
  queryClient.invalidateQueries = vi.fn().mockResolvedValue(undefined);
  mocks.updateUserProfile.mockResolvedValue({ id: "user-1", fullName: "Older save" });

  try {
    await hook.handleProfileSave(
      { personal: { fullName: "Older save" } },
      { isCurrent: () => false }
    );

    assert.equal(queryClient.getQueryData(["user-profile"]), cachedUser);
    assertBothInvalidationsRan(queryClient);
  } finally {
    queryClient.clear();
  }
});

test("supports calling handleProfileSave with only formData", async () => {
  const { hook, queryClient } = createProfilePageHarness();
  const updatedUser = { id: "user-1", fullName: "Single argument" };
  queryClient.invalidateQueries = vi.fn().mockResolvedValue(undefined);
  mocks.updateUserProfile.mockResolvedValue(updatedUser);

  try {
    await hook.handleProfileSave({
      personal: { fullName: "Single argument" },
    });

    assert.equal(queryClient.getQueryData(["user-profile"]), updatedUser);
    assertBothInvalidationsRan(queryClient);
  } finally {
    queryClient.clear();
  }
});
