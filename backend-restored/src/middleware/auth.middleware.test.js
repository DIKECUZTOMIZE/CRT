process.env.CORS_ORIGIN = 'http://localhost:5174';
process.env.ACCESS_TOKEN_SECRET = '0123456789abcdef0123456789abcdef';
process.env.REFRESH_TOKEN_SECRET = 'fedcba9876543210fedcba9876543210';

const test = (await import('node:test')).default;
const assert = (await import('node:assert/strict')).default;
const jwt = (await import('jsonwebtoken')).default;

const { createAuthMiddleware } = await import('./auth.middleware.js');
const { default: config } = await import('../config/config.js');

const signAccessToken = (payload) => {
  const roleKey = String(payload.role || payload.roles?.[0] || 'USER').toLowerCase();
  return jwt.sign(
    { ...payload, sid: `${payload.sub}-${roleKey}` },
    config.auth.accessTokenSecret
  );
};

const authMiddleware = createAuthMiddleware({
  getSessionByUserId: async (userId) => ({
    sessionIds: {
      user: `${userId}-user`,
      organizer: `${userId}-organizer`,
      admin: `${userId}-admin`,
    },
  }),
});

const makeReq = ({ role, origin = 'http://localhost:5174', cookieName = 'adminAccessToken' }) => ({
  headers: { origin },
  cookies: { [cookieName]: signAccessToken({ sub: 'admin-1', role }, config.auth.accessTokenSecret) },
  user: undefined,
});

const makeCurrentUserReq = ({ headers = {}, cookies = {}, query = {} } = {}) => ({
  originalUrl: '/api/auth/current-user',
  path: '/api/auth/current-user',
  headers,
  cookies,
  query,
  user: undefined,
});

const makeRes = () => ({
  statusCode: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json() {
    return this;
  },
});

test('admin requests accept ADMIN tokens from the admin client', async () => {
  let called = false;
  const req = makeReq({ role: 'ADMIN' });
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'ADMIN');
});

test('admin tokens are rejected on the organizer client', async () => {
  let nextArg = null;
  const req = makeReq({ role: 'ADMIN', origin: 'http://localhost:5175', cookieName: 'organizerAccessToken' });
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Role mismatch for this app');
});

test('admin bearer tokens are rejected on the organizer client even without cookies', async () => {
  let nextArg = null;
  const req = {
    headers: {
      origin: 'http://localhost:5175',
      authorization: `Bearer ${signAccessToken({ sub: 'admin-1', role: 'ADMIN' }, config.auth.accessTokenSecret)}`,
    },
    cookies: {},
  };
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Role mismatch for this app');
});

test('valid admin bearer tokens are accepted even without an Origin header', async () => {
  let called = false;
  const req = {
    headers: {
      authorization: `Bearer ${signAccessToken({ sub: 'admin-1', role: 'ADMIN' }, config.auth.accessTokenSecret)}`,
    },
    cookies: {},
  };
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'ADMIN');
});

test('user requests ignore stale organizer cookies and return authentication required', async () => {
  let nextArg = null;
  const req = {
    headers: { origin: 'http://localhost:5173' },
    cookies: {
      organizerAccessToken: signAccessToken({ sub: 'organizer-1', role: 'ORGANIZER' }, config.auth.accessTokenSecret),
    },
  };
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Authentication required');
});

test('cookie header fallback works when req.cookies is not populated', async () => {
  let called = false;
  const token = signAccessToken({ sub: 'user-123', role: 'USER' }, config.auth.accessTokenSecret);
  const req = {
    headers: { origin: 'http://localhost:5173', cookie: `userAccessToken=${encodeURIComponent(token)}` },
    cookies: {},
  };
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'USER');
});

test('current-user accepts an organizer cookie with an organizer Origin', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    headers: { origin: 'http://localhost:5175' },
    cookies: {
      organizerAccessToken: signAccessToken({ sub: 'organizer-123', role: 'ORGANIZER' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = (error) => {
    nextArg = error || null;
  };

  await authMiddleware(req, res, next);

  assert.equal(nextArg, null);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('current-user accepts an organizer cookie with an organizer Referer only', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    headers: { referer: 'http://localhost:5175/organizer/dashboard' },
    cookies: {
      organizerAccessToken: signAccessToken({ sub: 'organizer-123', role: 'ORGANIZER' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = (error) => {
    nextArg = error || null;
  };

  await authMiddleware(req, res, next);

  assert.equal(nextArg, null);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('current-user accepts an organizer cookie when Origin and Referer are absent', async () => {
  let called = false;
  const token = signAccessToken({ sub: 'organizer-123', role: 'ORGANIZER' }, config.auth.accessTokenSecret);
  const req = makeCurrentUserReq({ cookies: { organizerAccessToken: token } });
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('current-user accepts a user cookie when Origin and Referer are absent', async () => {
  let called = false;
  const req = makeCurrentUserReq({
    cookies: {
      userAccessToken: signAccessToken({ sub: 'user-123', role: 'USER' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'USER');
});

test('current-user accepts an admin cookie when Origin and Referer are absent', async () => {
  let called = false;
  const req = makeCurrentUserReq({
    cookies: {
      adminAccessToken: signAccessToken({ sub: 'admin-123', role: 'ADMIN' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.equal(req.user.role, 'ADMIN');
});

test('current-user rejects missing role cookies when Origin and Referer are absent', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq();
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.equal(nextArg.message, 'Authentication required');
});

test('current-user rejects multiple role cookies when Origin and Referer are absent', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    cookies: {
      userAccessToken: signAccessToken({ sub: 'user-123', role: 'USER' }, config.auth.accessTokenSecret),
      organizerAccessToken: signAccessToken({ sub: 'organizer-123', role: 'ORGANIZER' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.equal(nextArg.message, 'Authentication required');
});

test('current-user query portal selects organizer cookie when both portal cookies exist', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    query: { portal: 'organizer' },
    cookies: {
      userAccessToken: signAccessToken({ sub: 'account-1', role: 'USER' }),
      organizerAccessToken: signAccessToken({ sub: 'account-1', role: 'ORGANIZER' }),
    },
  });
  await authMiddleware(req, makeRes(), (error) => { nextArg = error || null; });
  assert.equal(nextArg, null);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('current-user x-portal selects organizer cookie when both portal cookies exist', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    headers: { 'x-portal': 'organizer' },
    cookies: {
      userAccessToken: signAccessToken({ sub: 'account-1', role: 'USER' }),
      organizerAccessToken: signAccessToken({ sub: 'account-1', role: 'ORGANIZER' }),
    },
  });
  await authMiddleware(req, makeRes(), (error) => { nextArg = error || null; });
  assert.equal(nextArg, null);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('current-user organizer portal never falls back to a user cookie', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    query: { portal: 'organizer' },
    cookies: {
      userAccessToken: signAccessToken({ sub: 'account-1', role: 'USER' }),
    },
  });
  await authMiddleware(req, makeRes(), (error) => { nextArg = error || null; });
  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Authentication required');
});

test('current-user rejects a token whose role does not match its cookie when headers are absent', async () => {
  let nextArg = null;
  const req = makeCurrentUserReq({
    cookies: {
      organizerAccessToken: signAccessToken({ sub: 'user-123', role: 'USER' }, config.auth.accessTokenSecret),
    },
  });
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.equal(nextArg.message, 'Role mismatch for this app');
});

test('multi-access tokens allow organizer access when the account has both USER and ORGANIZER roles', async () => {
  let called = false;
  const token = signAccessToken({ sub: 'user-123', role: 'ORGANIZER', roles: ['USER', 'ORGANIZER'] }, config.auth.accessTokenSecret);
  const req = {
    headers: { origin: 'http://localhost:5175' },
    cookies: { organizerAccessToken: token },
  };
  const res = makeRes();
  const next = () => {
    called = true;
  };

  await authMiddleware(req, res, next);

  assert.equal(called, true);
  assert.deepEqual(req.user.roles, ['USER', 'ORGANIZER']);
  assert.equal(req.user.role, 'ORGANIZER');
});

test('multi-access tokens reject organizer access when the account does not have ORGANIZER access', async () => {
  let nextArg = null;
  const token = signAccessToken({ sub: 'user-123', role: 'USER', roles: ['USER'] }, config.auth.accessTokenSecret);
  const req = {
    headers: { origin: 'http://localhost:5175' },
    cookies: { organizerAccessToken: token },
  };
  const res = makeRes();
  const next = (error) => {
    nextArg = error;
  };

  await authMiddleware(req, res, next);

  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Role mismatch for this app');
});
test('rejects an access token from a replaced portal session', async () => {
  let nextArg = null;
  const staleToken = jwt.sign(
    { sub: 'user-123', role: 'USER', sid: 'old-device-session' },
    config.auth.accessTokenSecret
  );
  const middleware = createAuthMiddleware({
    getSessionByUserId: async () => ({
      sessionIds: { user: 'user-123-user' },
    }),
  });
  const req = {
    headers: { origin: 'http://localhost:5173' },
    cookies: { userAccessToken: staleToken },
  };

  await middleware(req, makeRes(), (error) => {
    nextArg = error || null;
  });

  assert.ok(nextArg);
  assert.equal(nextArg.message, 'Access session is no longer active');
});

test('database errors propagate without being converted to Unauthorized', async () => {
  const databaseError = new Error('Database temporarily unavailable');
  let nextArg = null;
  const middleware = createAuthMiddleware({
    getSessionByUserId: async () => {
      throw databaseError;
    },
  });
  const req = {
    headers: { origin: 'http://localhost:5173' },
    cookies: {
      userAccessToken: signAccessToken({ sub: 'user-123', role: 'USER' }),
    },
  };

  await middleware(req, makeRes(), (error) => {
    nextArg = error;
  });

  assert.equal(nextArg, databaseError);
  assert.equal(nextArg.message, 'Database temporarily unavailable');
});
