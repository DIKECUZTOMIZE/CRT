import { test } from "node:test";
import assert from "node:assert/strict";

import * as authService from "./auth.service.js";
import * as token from "../../shared/utils/token.js";
import UserModel from "../../model/user.model.js";
import SessionModel from "../../model/session.model.js";
import { ROLES } from "../../constant/model.constant.js";

const USER_ID = "507f1f77bcf86cd799439011";

const createFixture = (t) => {
    const userToken = token.generateRefreshToken(
        USER_ID,
        ROLES.USER,
        [ROLES.USER, ROLES.ORGANIZER]
    );

    const organizerToken = token.generateRefreshToken(
        USER_ID,
        ROLES.ORGANIZER,
        [ROLES.USER, ROLES.ORGANIZER]
    );

    const session = {
        userId: USER_ID,
        refreshToken: userToken,
        refreshTokens: {
            user: userToken,
            organizer: organizerToken,
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),

        comparePortalRefreshToken: async (candidate, role) =>
            session.refreshTokens[String(role).toLowerCase()] === candidate,

        save: async () => session,
    };

    const user = {
        _id: USER_ID,
        role: ROLES.USER,
        roles: [ROLES.USER, ROLES.ORGANIZER],
    };

    t.mock.method(SessionModel, "findOne", async () => session);

    t.mock.method(UserModel, "findById", () => ({
        lean: async () => user,
    }));

    return { session, userToken, organizerToken };
};

test("USER refresh rotates only USER token", async (t) => {
    const { session, userToken, organizerToken } = createFixture(t);

    const result = await authService.refreshService(
        userToken,
        ROLES.USER
    );

    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.notEqual(result.refreshToken, userToken);

    assert.equal(session.refreshTokens.user, result.refreshToken);
    assert.equal(session.refreshTokens.organizer, organizerToken);
    assert.equal(session.refreshToken, result.refreshToken);

    assert.equal(
        token.verifyRefreshToken(result.refreshToken).role,
        ROLES.USER
    );
});

test("ORGANIZER refresh preserves USER token", async (t) => {
    const { session, userToken, organizerToken } = createFixture(t);

    const result = await authService.refreshService(
        organizerToken,
        ROLES.ORGANIZER
    );

    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.notEqual(result.refreshToken, organizerToken);

    assert.equal(session.refreshTokens.organizer, result.refreshToken);
    assert.equal(session.refreshTokens.user, userToken);
    assert.equal(session.refreshToken, userToken);

    assert.equal(
        token.verifyRefreshToken(result.refreshToken).role,
        ROLES.ORGANIZER
    );
});

test("rejects refresh token belonging to another portal", async () => {
    const organizerToken = token.generateRefreshToken(
        USER_ID,
        ROLES.ORGANIZER,
        [ROLES.USER, ROLES.ORGANIZER]
    );

    await assert.rejects(
        () => authService.refreshService(organizerToken, ROLES.USER),
        /Refresh token does not belong to this portal/
    );
});

test("rejects an unsupported portal role", async () => {
    const userToken = token.generateRefreshToken(
        USER_ID,
        ROLES.USER,
        [ROLES.USER]
    );

    await assert.rejects(
        () => authService.refreshService(userToken, "INVALID_PORTAL"),
        /Invalid authentication portal/
    );
});
