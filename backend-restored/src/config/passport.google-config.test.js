import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const baseEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: "test",
    MONGO_URI: "mongodb://localhost:27017/CRT_UNIT_TEST_NOT_CONNECTED",
    ACCESS_TOKEN_SECRET: "0123456789abcdef0123456789abcdef",
    REFRESH_TOKEN_SECRET: "fedcba9876543210fedcba9876543210",
    ORGANIZER_FRONTEND_URL: "http://localhost:5175",
    FRONTEND_URL: "http://localhost:5173",
};

const runScenario = (extraEnv, script) => {
    const result = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        { cwd: process.cwd(), env: { ...baseEnv, ...extraEnv }, encoding: "utf8", timeout: 30000 }
    );

    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split("\n").pop());
};

const strategyProbe = `
    const { default: passport } = await import("./src/config/passport.js");
    console.log(JSON.stringify({ registered: Boolean(passport._strategy("google")) }));
    process.exit(0);
`;

const verificationProbe = `
    const args = JSON.parse(process.env.PROBE_ARGS);
    const { default: passport } = await import("./src/config/passport.js");
    const UserModel = (await import("./src/model/user.model.js")).default;
    let createCount = 0;
    const existingUser = args.existingUser
        ? { ...args.existingUser, save: async function () { return this; } }
        : null;

    UserModel.findOne = async (query) => {
        if (!existingUser) return null;
        if (query.googleId && existingUser.googleId === query.googleId) return existingUser;
        if (query.$or?.some((condition) => condition.email === existingUser.email)) return existingUser;
        return null;
    };
    UserModel.create = async (payload) => {
        createCount += 1;
        return { ...payload, _id: "new-user", save: async function () { return this; } };
    };

    const strategy = passport._strategy("google");
    let error = null;
    let user = null;
    try {
        user = await new Promise((resolve, reject) => {
            Promise.resolve(strategy._verify(
                { googleOAuthStateValidation: { valid: true, portal: args.portal } },
                null,
                null,
                {
                    id: "test-google-id",
                    displayName: "Test User",
                    emails: [{ value: args.email }],
                    photos: [],
                    _json: { email_verified: true },
                },
                (verificationError, verifiedUser) => {
                    if (verificationError) reject(verificationError);
                    else resolve(verifiedUser);
                }
            )).catch(reject);
        });
    } catch (verificationError) {
        error = verificationError.message;
    }

    console.log(JSON.stringify({
        error,
        role: user?.role ?? null,
        roles: user?.roles ?? null,
        createCount,
    }));
    process.exit(0);
`;

const runVerification = (args) => runScenario(
    {
        GOOGLE_CLIENT_ID: "unit-test-client-id",
        GOOGLE_CLIENT_SECRET: "unit-test-client-secret",
        GOOGLE_CALLBACK_URL: "http://localhost:3000/api/auth/google/callback",
        PROBE_ARGS: JSON.stringify(args),
    },
    verificationProbe
);

test("backend loads without a Google strategy when GOOGLE_CLIENT_ID is not configured", () => {
    const outcome = runScenario({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" }, strategyProbe);
    assert.equal(outcome.registered, false);
});

test("Google strategy is still registered when GOOGLE_CLIENT_ID is configured", () => {
    const outcome = runScenario(
        {
            GOOGLE_CLIENT_ID: "unit-test-client-id",
            GOOGLE_CLIENT_SECRET: "unit-test-client-secret",
            GOOGLE_CALLBACK_URL: "http://localhost:3000/api/auth/google/callback",
        },
        strategyProbe
    );
    assert.equal(outcome.registered, true);
});

test("Google callback fails explicitly and safely when Google OAuth is not configured", () => {
    const outcome = runScenario(
        { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" },
        `
        const { googleCallbackController } = await import("./src/module/auth/auth.controller.js");
        let redirectUrl = "";
        let cookiesSet = 0;
        const res = {
            redirect: (url) => { redirectUrl = url; return res; },
            cookie: () => { cookiesSet += 1; },
        };
        await googleCallbackController({ query: { state: "forged", portal: "organizer" }, headers: {} }, res, () => {});
        console.log(JSON.stringify({ redirectUrl, cookiesSet }));
        process.exit(0);
        `
    );

    assert.match(outcome.redirectUrl, /\/organizer\/login\?error=google_auth_failed$/);
    assert.equal(outcome.cookiesSet, 0);
});

test("Google User login keeps new and existing ordinary accounts User-only", () => {
    const newUser = runVerification({
        portal: "user",
        email: "new-user@example.test",
    });
    const existingUser = runVerification({
        portal: "user",
        email: "existing-user@example.test",
        existingUser: {
            _id: "existing-user",
            email: "existing-user@example.test",
            role: "USER",
            roles: ["USER"],
        },
    });

    assert.deepEqual(newUser.roles, ["USER"]);
    assert.equal(newUser.role, "USER");
    assert.deepEqual(existingUser.roles, ["USER"]);
    assert.equal(existingUser.role, "USER");
});

test("Google User login preserves an explicitly provisioned Organizer role", () => {
    const outcome = runVerification({
        portal: "user",
        email: "organizer@example.test",
        existingUser: {
            _id: "organizer-user",
            email: "organizer@example.test",
            role: "ORGANIZER",
            roles: ["ORGANIZER"],
        },
    });

    assert.deepEqual(outcome.roles, ["ORGANIZER"]);
    assert.equal(outcome.role, "ORGANIZER");
});

test("new Google Organizer signup is rejected without creating an account", () => {
    const outcome = runVerification({
        portal: "organizer",
        email: "new-organizer@example.test",
    });

    assert.equal(outcome.error, "Organizer access required");
    assert.equal(outcome.role, null);
    assert.equal(outcome.roles, null);
    assert.equal(outcome.createCount, 0);
});

test("existing Google User cannot gain Organizer membership through OAuth", () => {
    const outcome = runVerification({
        portal: "organizer",
        email: "existing-user@example.test",
        existingUser: {
            _id: "existing-user",
            email: "existing-user@example.test",
            role: "USER",
            roles: ["USER"],
        },
    });

    assert.equal(outcome.error, "Organizer access required");
    assert.equal(outcome.role, null);
    assert.equal(outcome.roles, null);
    assert.equal(outcome.createCount, 0);
});

test("provisioned Organizer can use Google OAuth on Organizer portal", () => {
    const outcome = runVerification({
        portal: "organizer",
        email: "organizer@example.test",
        existingUser: {
            _id: "organizer-user",
            email: "organizer@example.test",
            role: "ORGANIZER",
            roles: ["ORGANIZER"],
        },
    });

    assert.equal(outcome.error, null);
    assert.equal(outcome.role, "ORGANIZER");
    assert.deepEqual(outcome.roles, ["ORGANIZER"]);
    assert.equal(outcome.createCount, 0);
});

test("Google OAuth rejects Admin membership even when Admin is only in roles array", () => {
    const outcome = runVerification({
        portal: "user",
        email: "admin@example.test",
        existingUser: {
            _id: "admin-user",
            email: "admin@example.test",
            role: "USER",
            roles: ["USER", "ADMIN"],
        },
    });

    assert.equal(outcome.error, "Admin accounts cannot use Google OAuth");
    assert.equal(outcome.role, null);
    assert.equal(outcome.roles, null);
    assert.equal(outcome.createCount, 0);
});