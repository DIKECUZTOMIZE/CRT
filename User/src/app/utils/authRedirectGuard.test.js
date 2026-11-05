import assert from "node:assert/strict";
import { test } from "vitest";
import { vi } from "vitest";

import { getPortalBaseUrl } from "./roleUtils.js";
import { getTrustedRedirectOrigins, resolveSafeRedirectTarget } from "./authRedirectGuard.js";

vi.stubEnv("VITE_ADMIN_URL", "https://admin.crtcompete.com/admin/dashboard");
vi.stubEnv("VITE_ORGANIZER_URL", "https://organizer.crtcompete.com/organizer/dashboard");

const currentOrigin = "https://crtcompete.com";
const trustedPortalUrls = [
  getPortalBaseUrl("ADMIN"),
  getPortalBaseUrl("ORGANIZER"),
];
const trustedOrigins = getTrustedRedirectOrigins({ currentOrigin, portalUrls: trustedPortalUrls });

const resolveInTest = (target) => resolveSafeRedirectTarget(target, {
  currentOrigin,
  trustedOrigins,
});

test("allows a same-origin profile path", () => {
  assert.equal(resolveInTest("/profile"), "/profile");
});

test("allows a profile path with query and hash", () => {
  assert.equal(resolveInTest("/profile?source=login#section"), "/profile?source=login#section");
});

test("allows configured admin portal origin", () => {
  assert.equal(resolveInTest(getPortalBaseUrl("ADMIN")), getPortalBaseUrl("ADMIN"));
});

test("allows configured organizer portal origin", () => {
  assert.equal(resolveInTest(getPortalBaseUrl("ORGANIZER")), getPortalBaseUrl("ORGANIZER"));
});

test("rejects untrusted external URL", () => {
  assert.equal(resolveInTest("https://evil.example"), null);
});

test("rejects protocol-relative external URL", () => {
  assert.equal(resolveInTest("//evil.example"), null);
});

test("rejects javascript scheme URLs", () => {
  assert.equal(resolveInTest("javascript:alert(1)"), null);
});

test("rejects malformed URLs", () => {
  assert.equal(resolveInTest("https://"), null);
});

test("rejects trusted-origin prefix attack", () => {
  assert.equal(resolveInTest("https://admin.crtcompete.com.evil.example"), null);
});
