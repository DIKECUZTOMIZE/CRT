import test from "node:test";
import assert from "node:assert/strict";

import {
  createAdminAuthStore,
  getAdminAuthErrorMessage,
} from "./adminAuthStore.js";

const admin = { id: "admin-1", role: "admin" };

const deferred = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

test("shared bootstrap makes one current-user request and publishes the Admin user", async () => {
  const response = deferred();
  let calls = 0;
  const store = createAdminAuthStore({
    getCurrentAdmin: () => {
      calls += 1;
      return response.promise;
    },
    loginAdmin: async () => {},
    logoutAdmin: async () => {},
  });

  const first = store.bootstrap();
  const second = store.bootstrap();
  assert.equal(calls, 0);
  response.resolve(admin);
  await Promise.all([first, second]);

  assert.equal(calls, 1);
  assert.equal(store.getSnapshot().user, admin);
  assert.equal(store.getSnapshot().status, "authenticated");
  await store.bootstrap();
  assert.equal(calls, 1);
});

test("login verifies the session through current-user before authenticating", async () => {
  const calls = [];
  const store = createAdminAuthStore({
    loginAdmin: async () => calls.push("login"),
    getCurrentAdmin: async () => {
      calls.push("current-user");
      return admin;
    },
    logoutAdmin: async () => {},
  });

  const result = await store.login({ email: "admin@example.com", password: "pass" });

  assert.equal(result, admin);
  assert.deepEqual(calls, ["login", "current-user"]);
  assert.equal(store.getSnapshot().status, "authenticated");
});

test("concurrent login submissions share one login and verification request", async () => {
  const response = deferred();
  let loginCalls = 0;
  let currentUserCalls = 0;
  const store = createAdminAuthStore({
    loginAdmin: () => {
      loginCalls += 1;
      return response.promise;
    },
    getCurrentAdmin: async () => {
      currentUserCalls += 1;
      return admin;
    },
    logoutAdmin: async () => {},
  });

  const first = store.login({});
  const second = store.login({});
  assert.equal(first, second);
  assert.equal(loginCalls, 1);
  response.resolve();
  assert.equal(await first, admin);
  assert.equal(currentUserCalls, 1);
});

test("failed current-user verification rejects login without authenticating", async () => {
  const store = createAdminAuthStore({
    loginAdmin: async () => {},
    getCurrentAdmin: async () => {
      throw Object.assign(new Error("Unauthenticated"), { status: 401 });
    },
    logoutAdmin: async () => {},
  });

  await assert.rejects(store.login({}), /Authentication failed \(401\)/);
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().status, "unauthenticated");
  assert.match(store.getSnapshot().error, /401/);
});

test("non-Admin current-user responses are rejected", async () => {
  const store = createAdminAuthStore({
    loginAdmin: async () => {},
    getCurrentAdmin: async () => ({ id: "user-1", role: "USER" }),
    logoutAdmin: async () => {},
  });

  await assert.rejects(store.login({}), /not authorized.*403/i);
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().status, "forbidden");
});

test("concurrent bootstrap calls share one current-user request", async () => {
  const response = deferred();
  let calls = 0;
  const store = createAdminAuthStore({
    getCurrentAdmin: () => {
      calls += 1;
      return response.promise;
    },
    loginAdmin: async () => {},
    logoutAdmin: async () => {},
  });

  const requests = [store.bootstrap(), store.bootstrap(), store.bootstrap()];
  await Promise.resolve();
  assert.equal(calls, 1);
  response.resolve(null);
  await Promise.all(requests);
  assert.equal(store.getSnapshot().status, "unauthenticated");
});

test("successful logout calls the server and clears the Admin runtime state", async () => {
  let logoutCalls = 0;
  const store = createAdminAuthStore({
    getCurrentAdmin: async () => admin,
    loginAdmin: async () => {},
    logoutAdmin: async () => {
      logoutCalls += 1;
    },
  });
  await store.login({});

  const result = await store.logout();

  assert.equal(logoutCalls, 1);
  assert.deepEqual(result, { serverInvalidated: true, error: "" });
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().status, "unauthenticated");
});

test("logout failure clears runtime auth but reports unconfirmed invalidation", async () => {
  const store = createAdminAuthStore({
    getCurrentAdmin: async () => admin,
    loginAdmin: async () => {},
    logoutAdmin: async () => {
      throw Object.assign(new Error("Service unavailable"), { status: 503 });
    },
  });
  await store.login({});

  const result = await store.logout();

  assert.equal(result.serverInvalidated, false);
  assert.match(result.error, /server-side session invalidation could not be confirmed/i);
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().status, "unauthenticated");
});

test("authentication errors retain useful status distinctions", () => {
  assert.match(getAdminAuthErrorMessage({ status: 401 }), /401/);
  assert.match(getAdminAuthErrorMessage({ status: 403 }), /403/);
  assert.match(getAdminAuthErrorMessage({ status: 429 }), /429/);
  assert.match(getAdminAuthErrorMessage({ status: 503 }), /unavailable \(503\)/);
  assert.match(getAdminAuthErrorMessage(new Error("Network Error")), /Unable to reach/);
});
