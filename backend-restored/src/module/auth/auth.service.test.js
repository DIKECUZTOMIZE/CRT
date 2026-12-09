import { test } from "node:test";
import assert from "node:assert/strict";

import * as authService from "./auth.service.js";
import * as token from "../../shared/utils/token.js";
import UserModel from "../../model/user.model.js";
import SessionModel from "../../model/session.model.js";
import { ROLES } from "../../constant/model.constant.js";

const USER_ID = "507f1f77bcf86cd799439011";

const createFixture = async (t) => {
    const bcrypt = (await import("bcryptjs")).default;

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

    const userHash = await bcrypt.hash(userToken, 4);
    const organizerHash = await bcrypt.hash(organizerToken, 4);

    const session = {
        userId: USER_ID,
        refreshToken: userHash,
        refreshTokens: {
            user: userHash,
            organizer: organizerHash,
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),

        comparePortalRefreshToken: async (candidate, role) =>
            bcrypt.compare(
                candidate,
                session.refreshTokens[String(role).toLowerCase()]
            ),

        save: async () => session,
    };

    const user = {
        _id: USER_ID,
        role: ROLES.USER,
        roles: [ROLES.USER, ROLES.ORGANIZER],
    };

    let findOneCalls = 0;

    t.mock.method(SessionModel, "findOne", () => {
        findOneCalls += 1;

        if (findOneCalls === 1) {
            return Promise.resolve(session);
        }

        return {
            select() {
                return this;
            },
            lean: async () => session,
        };
    });

    t.mock.method(SessionModel, "findOneAndUpdate", async (_filter, update) => {
        for (const [path, value] of Object.entries(update.$set)) {
            const parts = path.split(".");
            if (parts.length === 1) {
                session[path] = value;
            } else {
                session[parts[0]] ??= {};
                session[parts[0]][parts[1]] = value;
            }
        }
        return session;
    });

    t.mock.method(UserModel, "findById", () => ({
        lean: async () => user,
    }));

    return { session, userToken, organizerToken };
};
test("USER refresh rotates only USER token", async (t) => {
    const { session, userToken, organizerToken } = await createFixture(t);

    const result = await authService.refreshService(
        userToken,
        ROLES.USER
    );

    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.notEqual(result.refreshToken, userToken);

    const bcrypt = (await import("bcryptjs")).default;
    assert.equal(await bcrypt.compare(result.refreshToken, session.refreshTokens.user), true);
    assert.equal(await bcrypt.compare(organizerToken, session.refreshTokens.organizer), true);
    assert.equal(await bcrypt.compare(result.refreshToken, session.refreshToken), true);

    assert.equal(
        token.verifyRefreshToken(result.refreshToken).role,
        ROLES.USER
    );
});

test("ORGANIZER refresh preserves USER token", async (t) => {
    const { session, userToken, organizerToken } = await createFixture(t);

    const result = await authService.refreshService(
        organizerToken,
        ROLES.ORGANIZER
    );

    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.notEqual(result.refreshToken, organizerToken);

    const bcrypt = (await import("bcryptjs")).default;
    assert.equal(await bcrypt.compare(result.refreshToken, session.refreshTokens.organizer), true);
    assert.equal(await bcrypt.compare(userToken, session.refreshTokens.user), true);
    assert.equal(await bcrypt.compare(userToken, session.refreshToken), true);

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
