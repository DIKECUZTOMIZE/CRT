import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import passport from "../../config/passport.js";
import config from "../../config/config.js";
import { logger } from "../../config/logger.js";
import UserModel from "../../model/user.model.js";
import { googleCallbackController, loginUserController, resolvePortalCookieRole } from "./auth.controller.js";
import { registerUserService } from "./auth.service.js";
import { createGoogleOAuthState, OAUTH_PORTALS } from "./oauth.state.js";

test("google callback disables passport session persistence", async () => {
    const originalAuthenticate = passport.authenticate;
    const originalLoggerError = logger.error;
    let capturedOptions = null;
    let loggedFields = null;
    let loggedMessage = null;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.USER);

    passport.authenticate = (strategy, options, callback) => {
        capturedOptions = options;

        assert.equal(strategy, "google");
        assert.equal(options.session, false);
        assert.equal(typeof callback, "function");

        return (req, res, next) => {
            const error = new Error("SENSITIVE_TEST_MARKER");
            error.code = "invalid_grant";
            callback(error, null);
        };
    };
    logger.error = (fields, message) => {
        loggedFields = fields;
        loggedMessage = message;
    };

    try {
        let redirectUrl = "";
        const req = { query: { state }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: () => {},
        };

        await googleCallbackController(req, res, () => {});

        assert.ok(capturedOptions);
        assert.equal(capturedOptions.session, false);
        assert.match(redirectUrl, /\/login\?error=google_auth_failed$/);
        assert.deepEqual(loggedFields, {
            stage: "google_oauth_passport",
            outcome: "error",
            errorClass: "Error",
            errorCode: "invalid_grant",
        });
        assert.equal(loggedMessage, "Google OAuth callback rejected");
        assert.equal(JSON.stringify(loggedFields).includes("SENSITIVE_TEST_MARKER"), false);
    } finally {
        passport.authenticate = originalAuthenticate;
        logger.error = originalLoggerError;
    }
});

test("google callback logs only an allowlisted state rejection reason", async () => {
    const originalLoggerWarn = logger.warn;
    let loggedFields = null;
    let loggedMessage = null;
    const sensitiveState = "SENSITIVE_STATE_MARKER";

    logger.warn = (fields, message) => {
        loggedFields = fields;
        loggedMessage = message;
    };

    try {
        let redirectUrl = "";
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
        };

        await googleCallbackController({ query: { state: sensitiveState }, headers: {} }, res, () => {});

        assert.match(redirectUrl, /\/login\?error=google_auth_failed$/);
        assert.deepEqual(loggedFields, {
            stage: "google_oauth_state",
            outcome: "rejected",
            reason: "Invalid or expired OAuth state",
            portal: "user",
        });
        assert.equal(loggedMessage, "Google OAuth callback rejected");
        assert.equal(JSON.stringify(loggedFields).includes(sensitiveState), false);
    } finally {
        logger.warn = originalLoggerWarn;
    }
});

test("google callback logs safe metadata when login session processing fails", async () => {
    const originalAuthenticate = passport.authenticate;
    const originalGoogleLoginService = globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
    const originalLoggerError = logger.error;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.ORGANIZER);
    let loggedFields = null;
    let loggedMessage = null;

    globalThis.__CRT_GOOGLE_LOGIN_SERVICE = async () => {
        const error = new Error("SENSITIVE_TEST_MARKER");
        error.code = "ECONNRESET";
        throw error;
    };
    passport.authenticate = (strategy, options, callback) => (req, res, next) => {
        req.googleOAuthStateValidation = { valid: true, portal: OAUTH_PORTALS.ORGANIZER };
        callback(null, {
            _id: "organizer-google-1",
            role: "ORGANIZER",
            roles: ["USER", "ORGANIZER"],
        });
    };
    logger.error = (fields, message) => {
        loggedFields = fields;
        loggedMessage = message;
    };

    try {
        let redirectUrl = "";
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: () => res,
        };

        await googleCallbackController({ query: { state }, headers: {} }, res, () => {});

        assert.match(redirectUrl, /\/organizer\/login\?error=google_auth_failed$/);
        assert.deepEqual(loggedFields, {
            stage: "google_oauth_login",
            errorClass: "Error",
            errorCode: "ECONNRESET",
        });
        assert.equal(loggedMessage, "Google OAuth callback failed");
        assert.equal(JSON.stringify(loggedFields).includes("SENSITIVE_TEST_MARKER"), false);
    } finally {
        passport.authenticate = originalAuthenticate;
        logger.error = originalLoggerError;
        if (typeof originalGoogleLoginService === "undefined") {
            delete globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
        } else {
            globalThis.__CRT_GOOGLE_LOGIN_SERVICE = originalGoogleLoginService;
        }
    }
});

test("user callback without portal query param follows the state-bound user portal", async () => {
    const originalAuthenticate = passport.authenticate;
    const originalGoogleLoginService = globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.USER);

    globalThis.__CRT_GOOGLE_LOGIN_SERVICE = async () => ({
        accessToken: "user-access-token",
        refreshToken: "user-refresh-token",
    });

    passport.authenticate = (strategy, options, callback) => {
        assert.equal(strategy, "google");
        assert.equal(options.session, false);
        return (req, res, next) => {
            req.googleOAuthStateValidation = { valid: true, portal: OAUTH_PORTALS.USER };
            callback(null, {
                _id: "user-google-1",
                role: "USER",
                roles: ["USER"],
                email: "state-user@example.com",
                fullName: "State User",
                phone: "",
                address: "",
                organizationName: "",
                website: "",
                bio: "",
            });
        };
    };

    try {
        let redirectUrl = "";
        const req = { query: { state }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: () => {},
            cookie: () => {},
        };

        await googleCallbackController(req, res, () => {});
        assert.equal(new URL(redirectUrl).pathname, "/");
    } finally {
        passport.authenticate = originalAuthenticate;
        if (typeof originalGoogleLoginService === "undefined") {
            delete globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
        } else {
            globalThis.__CRT_GOOGLE_LOGIN_SERVICE = originalGoogleLoginService;
        }
    }
});

test("organizer callback without portal query param follows the state-bound organizer portal", async () => {
    const originalAuthenticate = passport.authenticate;
    const originalGoogleLoginService = globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.ORGANIZER);

    globalThis.__CRT_GOOGLE_LOGIN_SERVICE = async () => ({
        accessToken: "organizer-access-token",
        refreshToken: "organizer-refresh-token",
    });

    passport.authenticate = (strategy, options, callback) => {
        assert.equal(strategy, "google");
        assert.equal(options.session, false);
        return (req, res, next) => {
            req.googleOAuthStateValidation = { valid: true, portal: OAUTH_PORTALS.ORGANIZER };
            callback(null, {
                _id: "organizer-google-1",
                role: "ORGANIZER",
                roles: ["ORGANIZER"],
                email: "state-organizer@example.com",
                fullName: "State Organizer",
                phone: "",
                address: "",
                organizationName: "",
                website: "",
                bio: "",
            });
        };
    };

    try {
        let redirectUrl = "";
        const req = { query: { state }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: () => {},
            cookie: () => {},
        };

        await googleCallbackController(req, res, () => {});
        assert.match(redirectUrl, /\/organizer\/dashboard$/);
    } finally {
        passport.authenticate = originalAuthenticate;
        if (typeof originalGoogleLoginService === "undefined") {
            delete globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
        } else {
            globalThis.__CRT_GOOGLE_LOGIN_SERVICE = originalGoogleLoginService;
        }
    }
});

test("mixed-role owner login resolves to organizer cookies when the organizer portal initiates login", () => {
    const req = {
        headers: { origin: "http://localhost:5175" },
        body: { email: "organizer@crt.com", password: "Organizer@123456" },
    };

    assert.equal(resolvePortalCookieRole(req, "USER"), "ORGANIZER");
    assert.equal(resolvePortalCookieRole(req, "ORGANIZER"), "ORGANIZER");
});

test("user portal login stays on user cookies even for mixed-role accounts", () => {
    const req = {
        headers: { origin: "http://localhost:5173" },
        body: { email: "organizer@crt.com", password: "Organizer@123456" },
    };

    assert.equal(resolvePortalCookieRole(req, "USER"), "USER");
});

test("user login without an explicit portal keeps USER cookies even for mixed-role accounts", () => {
    const req = {
        headers: {},
        body: { email: "organizer@crt.com", password: "Organizer@123456" },
    };

    assert.equal(resolvePortalCookieRole(req, "USER"), "USER");
    assert.equal(resolvePortalCookieRole(req, "ORGANIZER"), "ORGANIZER");
});

test("organizer login requests without origin still resolve to organizer cookies via route path", () => {
    const req = {
        headers: {},
        path: "/organizer/login",
        body: { email: "organizer@crt.com", password: "Organizer@123456" },
    };

    assert.equal(resolvePortalCookieRole(req, "USER"), "ORGANIZER");
});

test("mixed-role organizer registration keeps ORGANIZER in the JWT role list", async () => {
    const email = `mixed-role-${Date.now()}@example.com`;
    const user = {
        _id: "mixed-role-user",
        role: "USER",
        roles: ["USER", "ORGANIZER"],
    };
    const result = await registerUserService(
        { username: `mixed-role-${Date.now()}`, email, password: "StrongPass!123" },
        "USER",
        ["USER", "ORGANIZER"],
        {
            getUserByEmailOrUsername: async () => null,
            createUser: async () => user,
            createSession: async () => {},
        }
    );

    const payload = jwt.verify(result.accessToken, config.auth.accessTokenSecret);

    assert.deepEqual(payload.roles, ["USER", "ORGANIZER"]);
    assert.equal(payload.role, "USER");
    assert.ok(payload.roles.includes("ORGANIZER"));
});

test("organizer callback without portal query param rejects a plain-user Google account with an organizer access error", async () => {
    const originalAuthenticate = passport.authenticate;
    const originalGoogleLoginService = globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.ORGANIZER);

    globalThis.__CRT_GOOGLE_LOGIN_SERVICE = async () => ({
        accessToken: "organizer-access-token",
        refreshToken: "organizer-refresh-token",
    });

    passport.authenticate = (strategy, options, callback) => {
        assert.equal(strategy, "google");
        assert.equal(options.session, false);
        return (req, res, next) => {
            req.googleOAuthStateValidation = { valid: true, portal: OAUTH_PORTALS.ORGANIZER };
            callback(null, {
                _id: "plain-user-google-1",
                role: "USER",
                roles: ["USER"],
                email: "plain-google-organizer@example.com",
                fullName: "Plain Google User",
                phone: "",
                address: "",
                organizationName: "",
                website: "",
                bio: "",
            });
        };
    };

    try {
        let redirectUrl = "";
        const req = { query: { state }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: () => {},
            cookie: () => {},
        };

        await googleCallbackController(req, res, () => {});
        assert.match(redirectUrl, /\/organizer\/login\?error=organizer_access_required$/);
    } finally {
        passport.authenticate = originalAuthenticate;
        if (typeof originalGoogleLoginService === "undefined") {
            delete globalThis.__CRT_GOOGLE_LOGIN_SERVICE;
        } else {
            globalThis.__CRT_GOOGLE_LOGIN_SERVICE = originalGoogleLoginService;
        }
    }
});

test("unprovisioned Organizer OAuth clears the old Organizer session and returns onboarding guidance", async () => {
    const originalAuthenticate = passport.authenticate;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.ORGANIZER);
    const clearedCookies = [];
    let cookiesSet = 0;

    passport.authenticate = (strategy, options, callback) => (req, res, next) => {
        callback(new Error("Organizer account not provisioned"), null);
    };

    try {
        let redirectUrl = "";
        const req = { query: { state }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: (name, options) => clearedCookies.push({ name, options }),
            cookie: () => { cookiesSet += 1; },
        };

        await googleCallbackController(req, res, () => {});

        assert.match(redirectUrl, /\/organizer\/login\?error=organizer_account_not_provisioned$/);
        assert.deepEqual(clearedCookies.map(({ name }) => name), [
            "organizerAccessToken",
            "organizerRefreshToken",
        ]);
        assert.deepEqual(clearedCookies[0].options, {
            ...config.auth.cookie.organizer.accessToken,
            path: "/",
        });
        assert.equal(cookiesSet, 0);
    } finally {
        passport.authenticate = originalAuthenticate;
    }
});

test("Google OAuth cancellation preserves the existing Organizer session", async () => {
    const originalAuthenticate = passport.authenticate;
    const state = await createGoogleOAuthState(OAUTH_PORTALS.ORGANIZER);
    const clearedCookies = [];

    passport.authenticate = (strategy, options, callback) => (req, res, next) => {
        callback(new Error("access_denied"), null);
    };

    try {
        let redirectUrl = "";
        const req = { query: { state, error: "access_denied" }, headers: {} };
        const res = {
            redirect: (url) => {
                redirectUrl = url;
                return res;
            },
            clearCookie: (name) => clearedCookies.push(name),
        };

        await googleCallbackController(req, res, () => {});

        assert.match(redirectUrl, /\/organizer\/login\?error=google_auth_cancelled$/);
        assert.deepEqual(clearedCookies, []);
    } finally {
        passport.authenticate = originalAuthenticate;
    }
});

test("Organizer email login rejects a User before setting authentication cookies", async (t) => {
    t.mock.method(UserModel, "findOne", async () => ({
        _id: "ordinary-user",
        email: "ordinary-user@example.test",
        role: "USER",
        roles: ["USER"],
        comparePassword: async () => true,
    }));
    const cookieCalls = [];
    const res = {
        cookie: (...args) => cookieCalls.push(args),
        clearCookie: (...args) => cookieCalls.push(args),
    };

    await assert.rejects(
        loginUserController({
            body: {
                email: "ordinary-user@example.test",
                password: "valid-test-password",
                portal: "organizer",
            },
            headers: {},
        }, res),
        (error) => error.statusCode === 403 && error.message === "Organizer access required"
    );

    assert.deepEqual(cookieCalls, []);
});

test("plain Google user creation does not auto-grant organizer access", async () => {
    const UserModel = (await import("../../model/user.model.js")).default;
    const originalCreate = UserModel.create;
    let capturedPayload = null;

    UserModel.create = async (payload) => {
        capturedPayload = payload;
        return {
            ...payload,
            _id: "google-user-1",
            toObject: () => ({ ...payload, _id: "google-user-1" }),
            save: async function () { return this; },
        };
    };

    try {
        const { createUser } = await import("../../dao/user.dao.js");
        await createUser({
            username: "plain-google-user",
            email: "plain-google-user@example.com",
            password: "",
            role: "USER",
            roles: ["USER"],
            googleId: "google-user-id-123",
            fullName: "Plain Google User",
            avatar: "",
        });

        assert.deepEqual(capturedPayload.roles, ["USER"]);
        assert.equal(capturedPayload.role, "USER");
        assert.ok(!capturedPayload.roles.includes("ORGANIZER"));
    } finally {
        UserModel.create = originalCreate;
    }
});
