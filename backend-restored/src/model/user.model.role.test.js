import test from "node:test";
import assert from "node:assert/strict";

import { normalizeRoleMembership } from "./user.model.js";

test("role normalization does not grant Organizer membership to an ordinary User", () => {
  assert.deepEqual(normalizeRoleMembership("USER", ["USER"]), {
    role: "USER",
    roles: ["USER"],
  });
});

test("role normalization preserves an explicitly assigned Organizer role", () => {
  assert.deepEqual(normalizeRoleMembership("ORGANIZER", ["ORGANIZER"]), {
    role: "ORGANIZER",
    roles: ["ORGANIZER"],
  });
});

test("role normalization retains explicitly assigned mixed roles", () => {
  assert.deepEqual(normalizeRoleMembership("USER", ["USER", "ORGANIZER"]), {
    role: "USER",
    roles: ["USER", "ORGANIZER"],
  });
});
