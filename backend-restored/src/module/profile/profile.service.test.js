import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://localhost:27017/CRT_TEST";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.ACCESS_TOKEN_SECRET = "profile-test-access-secret-0123456789";
process.env.REFRESH_TOKEN_SECRET = "profile-test-refresh-secret-0123456789";

const [{ default: EventModel }, { default: UserModel }, { default: SessionModel }, profileService, authService, jwt, config] =
  await Promise.all([
    import("../../model/event.model.js"),
    import("../../model/user.model.js"),
    import("../../model/session.model.js"),
    import("./profile.service.js"),
    import("../auth/auth.service.js"),
    import("jsonwebtoken"),
    import("../../config/config.js"),
  ]);

const createUser = (overrides = {}) => ({
  _id: "64b000000000000000000001",
  role: "ORGANIZER",
  roles: ["ORGANIZER", "USER"],
  fullName: "Original Organizer",
  email: "organizer@example.test",
  roleTitle: "Organizer",
  phone: "555-0100",
  avatar: "https://example.test/avatar.png",
  isVerified: false,
  organizationName: "Original Organization",
  organizationType: "Community",
  website: "https://example.test",
  address: "Original Address",
  bio: "Original bio",
  kycStatus: "pending",
  kycDocumentType: "identity",
  kycVerifiedAt: "",
  socials: { instagram: "", twitter: "", linkedin: "" },
  settings: { emailNotifications: true, publicProfile: true },
  stats: { totalEvents: 0, activeEvents: 0, totalAttendees: "", rating: 0 },
  savedEvents: [],
  comparePassword: async () => true,
  save: async () => {},
  ...overrides,
});

const validProfilePayload = (overrides = {}) => {
  const { personal = {}, organization = {}, ...rest } = overrides;

  return {
    personal: {
      fullName: "Updated Organizer",
      email: "updated@example.test",
      ...personal,
    },
    organization: {
      name: "Updated Organization",
      ...organization,
    },
    ...rest,
  };
};

const mockProfileQueries = (t, user) => {
  let lookupCount = 0;
  t.mock.method(UserModel, "findById", () => {
    lookupCount += 1;
    if (lookupCount === 1) {
      return user;
    }

    return { lean: async () => ({ ...user }) };
  });
  t.mock.method(EventModel, "find", () => ({ lean: async () => [] }));
};

test("organizer profile updates cannot promote the account to ADMIN", async (t) => {
  const user = createUser();
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload({ personal: { role: "ADMIN" } })
  );

  assert.equal(user.role, "ORGANIZER");
  assert.deepEqual(user.roles, ["ORGANIZER", "USER"]);
});

test("organizer profile updates cannot add ADMIN to account roles", async (t) => {
  const user = createUser();
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload({
      personal: { roles: ["ORGANIZER", "ADMIN"] },
      roles: ["ORGANIZER", "ADMIN"],
    })
  );

  assert.equal(user.role, "ORGANIZER");
  assert.deepEqual(user.roles, ["ORGANIZER", "USER"]);
});

test("organizer profile updates cannot modify verification or KYC approval fields", async (t) => {
  const user = createUser({ kycVerifiedAt: "2026-01-01T00:00:00.000Z" });
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload({
      personal: { isVerified: true },
      kyc: {
        status: "approved",
        verifiedAt: "2026-11-02T00:00:00.000Z",
        documentType: "passport",
      },
    })
  );

  assert.equal(user.isVerified, false);
  assert.equal(user.kycStatus, "pending");
  assert.equal(user.kycVerifiedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(user.kycDocumentType, "passport");
});

test("organizers can still update ordinary profile fields", async (t) => {
  const user = createUser();
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload({
      personal: { roleTitle: "Community Lead", phone: "555-0199" },
      organization: {
        name: "Updated Organization",
        type: "Nonprofit",
        website: "https://updated.example.test",
        address: "12 Main St",
        bio: "Updated bio",
      },
      socials: { instagram: "@updated", twitter: "", linkedin: "" },
    })
  );

  assert.equal(user.fullName, "Updated Organizer");
  assert.equal(user.email, "updated@example.test");
  assert.equal(user.roleTitle, "Community Lead");
  assert.equal(user.phone, "555-0199");
  assert.equal(user.organizationName, "Updated Organization");
  assert.equal(user.organizationType, "Nonprofit");
  assert.equal(user.website, "https://updated.example.test");
  assert.equal(user.address, "12 Main St");
  assert.equal(user.bio, "Updated bio");
  assert.equal(user.socials.instagram, "@updated");
});

test("profile updates preserve existing legitimate mixed-role accounts", async (t) => {
  const user = createUser({
    role: "USER",
    roles: ["USER", "ORGANIZER"],
  });
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload()
  );

  assert.equal(user.role, "USER");
  assert.deepEqual(user.roles, ["USER", "ORGANIZER"]);
});

test("rejected profile role input cannot grant ADMIN in login JWTs", async (t) => {
  const user = createUser();
  mockProfileQueries(t, user);

  await profileService.updateOrganizerProfileService(
    user._id,
    validProfilePayload({
      personal: { role: "ADMIN", roles: ["ORGANIZER", "ADMIN"], isVerified: true },
    })
  );

  t.mock.method(UserModel, "findOne", async () => user);
  t.mock.method(SessionModel, "findOne", async () => null);
  t.mock.method(SessionModel, "create", async () => ({ _id: "mock-session-id" }));
  t.mock.method(SessionModel, "findOneAndUpdate", async () => ({ _id: "mock-session-id" }));

  const login = await authService.loginUserService(
    {
      email: user.email,
      password: "unused-test-password",
    },
    { portalRole: "ORGANIZER" }
  );
  const accessTokenPayload = jwt.default.verify(
    login.accessToken,
    config.default.auth.accessTokenSecret
  );
  const refreshTokenPayload = jwt.default.verify(
    login.refreshToken,
    config.default.auth.refreshTokenSecret
  );

  assert.equal(user.role, "ORGANIZER");
  assert.deepEqual(user.roles, ["ORGANIZER", "USER"]);
  assert.equal(accessTokenPayload.role, "ORGANIZER");
  assert.deepEqual(accessTokenPayload.roles, ["ORGANIZER", "USER"]);
  assert.equal(refreshTokenPayload.role, "ORGANIZER");
  assert.deepEqual(refreshTokenPayload.roles, ["ORGANIZER", "USER"]);
});
