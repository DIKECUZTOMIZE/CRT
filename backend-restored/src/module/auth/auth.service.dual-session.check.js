import test, { mock } from "node:test";
import assert from "node:assert/strict";

test("auth services keep refresh and logout operations portal-bound", async (t) => {
    const state = {
        session: null,
        user: null,
        rotations: [],
        compareCalls: [],
        logoutCalls: [],
        decoded: {
            "user-refresh": { sub: "user-1", role: "USER" },
            "organizer-refresh": { sub: "user-1", role: "ORGANIZER" },
        },
    };

    const moduleUrl = (relativePath) => new URL(relativePath, import.meta.url).href;

    mock.module(moduleUrl("../../dao/session.dao.js"), {
        namedExports: {
            getSessionByUserId: async () => state.session,
            updateSessionByUserId: async (userId, payload) => {
                state.rotations.push({ userId, ...payload });
                return state.session;
            },
            createSession: async () => state.session,
            deletePortalRefreshTokenByUserId: async (userId, portalRole) => {
                state.logoutCalls.push({ userId, portalRole });
                return state.session;
            },
            deleteSessionByUserId: async () => state.session,
        },
    });

    mock.module(moduleUrl("../../shared/utils/token.js"), {
        namedExports: {
            verifyRefreshToken: (value) => {
                if (!state.decoded[value]) throw new Error("invalid token");
                return state.decoded[value];
            },
            generateAccessToken: (_userId, role) => `access:${role}`,
            generateRefreshToken: (_userId, role) => `refresh:${role}`,
        },
    });

    mock.module(moduleUrl("../../model/user.model.js"), {
        defaultExport: {
            findById: () => ({
                lean: async () => state.user,
            }),
        },
    });

    mock.module(moduleUrl("../../dao/user.dao.js"), {
        namedExports: {
            getUserById: async () => null,
            getUserByEmailOrUsername: async () => state.loginUser,
        },
    });

    mock.module(moduleUrl("./auth.queue.js"), {
        namedExports: {
            enqueuePasswordResetEmail: async () => {},
        },
    });

    const { refreshService, logoutUserService, loginUserService } = await import("./auth.service.js");

    const resetState = () => {
        state.session = {
            expiresAt: new Date(Date.now() + 60_000),
            comparePortalRefreshToken: async (refreshToken, portalRole) => {
                state.compareCalls.push({ refreshToken, portalRole });
                return (
                    (refreshToken === "user-refresh" && portalRole === "USER") ||
                    (refreshToken === "organizer-refresh" && portalRole === "ORGANIZER")
                );
            },
        };
        state.user = {
            _id: "user-1",
            role: "USER",
            roles: ["USER", "ORGANIZER"],
        };
        state.loginUser = {
            _id: "user-1",
            username: "dual-user",
            email: "dual@example.com",
            role: "USER",
            roles: ["USER", "ORGANIZER"],
            comparePassword: async () => true,
        };
        state.rotations = [];
        state.compareCalls = [];
        state.logoutCalls = [];
    };


    await t.test("the same account can log in to USER and ORGANIZER portals", async () => {
        resetState();

        const userLogin = await loginUserService(
            { email: "DUAL@example.com", password: "password" },
            { portalRole: "USER" }
        );
        const organizerLogin = await loginUserService(
            { email: "dual@example.com", password: "password" },
            { portalRole: "ORGANIZER" }
        );

        assert.equal(userLogin.user.email, "dual@example.com");
        assert.equal(organizerLogin.user.email, "dual@example.com");
        assert.deepEqual(
            state.rotations.map(({ portalRole }) => portalRole),
            ["USER", "ORGANIZER"]
        );
    });

    await t.test("USER refresh rotates only the USER slot", async () => {
        resetState();

        const result = await refreshService("user-refresh", "USER");

        assert.equal(result.accessToken, "access:USER");
        assert.equal(result.refreshToken, "refresh:USER");
        assert.deepEqual(state.rotations, [{
            userId: "user-1",
            refreshToken: "refresh:USER",
            portalRole: "USER",
        }]);
    });

    await t.test("ORGANIZER refresh rotates only the ORGANIZER slot", async () => {
        resetState();

        const result = await refreshService("organizer-refresh", "ORGANIZER");

        assert.equal(result.accessToken, "access:ORGANIZER");
        assert.equal(result.refreshToken, "refresh:ORGANIZER");
        assert.deepEqual(state.rotations, [{
            userId: "user-1",
            refreshToken: "refresh:ORGANIZER",
            portalRole: "ORGANIZER",
        }]);
    });

    await t.test("a USER refresh JWT is rejected in the ORGANIZER portal", async () => {
        resetState();
        state.session.comparePortalRefreshToken = async () => true;

        await assert.rejects(
            refreshService("user-refresh", "ORGANIZER"),
            /Refresh token does not belong to this portal/
        );

        assert.equal(state.compareCalls.length, 0);
        assert.equal(state.rotations.length, 0);
    });

    await t.test("an ORGANIZER refresh JWT is rejected in the USER portal", async () => {
        resetState();
        state.session.comparePortalRefreshToken = async () => true;

        await assert.rejects(
            refreshService("organizer-refresh", "USER"),
            /Refresh token does not belong to this portal/
        );

        assert.equal(state.compareCalls.length, 0);
        assert.equal(state.rotations.length, 0);
    });

    await t.test("USER logout removes only the USER portal slot", async () => {
        resetState();

        await logoutUserService("user-refresh", "USER");

        assert.deepEqual(state.logoutCalls, [{
            userId: "user-1",
            portalRole: "USER",
        }]);
    });

    await t.test("a USER refresh JWT cannot log out the ORGANIZER portal", async () => {
        resetState();

        await logoutUserService("user-refresh", "ORGANIZER");

        assert.deepEqual(state.logoutCalls, []);
    });

    await t.test("ORGANIZER logout removes only the ORGANIZER portal slot", async () => {
        resetState();

        await logoutUserService("organizer-refresh", "ORGANIZER");

        assert.deepEqual(state.logoutCalls, [{
            userId: "user-1",
            portalRole: "ORGANIZER",
        }]);
    });
});
