import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";

import * as authService from "./auth.service.js";
import * as sessionDao from "../../dao/session.dao.js";
import * as token from "../../shared/utils/token.js";
import UserModel from "../../model/user.model.js";
import SessionModel from "../../model/session.model.js";
import { ROLES } from "../../constant/model.constant.js";

const USER_ID = "507f1f77bcf86cd799439011";

test("legacy USER refresh token bootstraps into portal-specific session", async (t) => {
    const legacyToken = token.generateRefreshToken(
        USER_ID,
        ROLES.USER,
        [ROLES.USER, ROLES.ORGANIZER]
    );

    const legacyHash = await bcrypt.hash(legacyToken, 4);

    // Real Mongoose document: exercises the actual comparePortalRefreshToken method.
    const session = new SessionModel({
        userId: USER_ID,
        refreshToken: legacyHash,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const user = {
        _id: USER_ID,
        role: ROLES.USER,
        roles: [ROLES.USER, ROLES.ORGANIZER],
    };

    let rotationArgs;

    t.mock.method(sessionDao, "getSessionByUserId", async () => session);

    t.mock.method(sessionDao, "updateSessionByUserId", async (userId, args) => {
        rotationArgs = { userId, ...args };
        return session;
    });

    t.mock.method(UserModel, "findById", () => ({
        lean: async () => user,
    }));

    const result = await authService.refreshService(legacyToken, ROLES.USER);

    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.notEqual(result.refreshToken, legacyToken);

    assert.equal(rotationArgs.userId, USER_ID);
    assert.equal(rotationArgs.portalRole, ROLES.USER);
    assert.equal(rotationArgs.expectedRefreshToken, legacyToken);

    assert.equal(
        token.verifyRefreshToken(result.refreshToken).role,
        ROLES.USER
    );
});
