import test from "node:test";
import assert from "node:assert/strict";

import {
    generateAccessToken,
    generateRefreshToken,
    verifyAccessToken,
    verifyRefreshToken,
} from "./token.js";

test("multi-role access tokens retain the portal-specific primary role", () => {
    const roles = ["USER", "ORGANIZER"];

    const userToken = generateAccessToken("dual-user-1", "USER", roles);
    const organizerToken = generateAccessToken("dual-user-1", "ORGANIZER", roles);

    assert.notEqual(userToken, organizerToken);
    assert.equal(verifyAccessToken(userToken).role, "USER");
    assert.equal(verifyAccessToken(organizerToken).role, "ORGANIZER");
    assert.deepEqual(verifyAccessToken(organizerToken).roles, ["ORGANIZER", "USER"]);
});

test("multi-role refresh tokens are distinct and portal-bound", () => {
    const roles = ["USER", "ORGANIZER"];

    const userToken = generateRefreshToken("dual-user-1", "USER", roles);
    const organizerToken = generateRefreshToken("dual-user-1", "ORGANIZER", roles);

    assert.notEqual(userToken, organizerToken);
    assert.equal(verifyRefreshToken(userToken).role, "USER");
    assert.equal(verifyRefreshToken(organizerToken).role, "ORGANIZER");
    assert.deepEqual(verifyRefreshToken(organizerToken).roles, ["ORGANIZER", "USER"]);
});


test("access tokens include the supplied session id", () => {
    const token = generateAccessToken(
        "dual-user-1",
        "USER",
        ["USER", "ORGANIZER"],
        "session-user-123"
    );

    const decoded = verifyAccessToken(token);

    assert.equal(decoded.sid, "session-user-123");
    assert.equal(decoded.role, "USER");
});
