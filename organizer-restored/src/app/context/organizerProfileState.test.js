import test from "node:test";
import assert from "node:assert/strict";

import { profileStateForUser, updateProfileStateForUser } from "./organizerProfileState.js";

test("profile state switches to the initial profile when the authenticated user changes", () => {
  const initialProfile = { personal: { email: "" } };
  const previousProfile = { personal: { email: "previous@example.test" } };
  const state = { userId: "previous-user", profile: previousProfile };

  assert.deepEqual(profileStateForUser(state, "current-user", initialProfile), {
    userId: "current-user",
    profile: initialProfile,
  });
});

test("profile updates for a new user do not reuse the previous user's profile", () => {
  const initialProfile = { personal: { email: "" } };
  const previousProfile = { personal: { email: "previous@example.test" } };
  const state = { userId: "previous-user", profile: previousProfile };

  const updatedState = updateProfileStateForUser(
    state,
    "current-user",
    (currentProfile) => ({
      ...currentProfile,
      personal: { ...currentProfile.personal, email: "current@example.test" },
    }),
    initialProfile
  );

  assert.deepEqual(updatedState, {
    userId: "current-user",
    profile: { personal: { email: "current@example.test" } },
  });
});

test("profile state remains available while the authenticated user is unchanged", () => {
  const profile = { personal: { email: "current@example.test" } };
  const state = { userId: "current-user", profile };

  assert.equal(profileStateForUser(state, "current-user", {}), state);
});
