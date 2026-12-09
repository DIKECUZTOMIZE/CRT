import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import * as sessionDao from './session.dao.js';
import SessionModel from '../model/session.model.js';
import config from '../config/config.js';

test('auth cookies are configured for localhost refresh requests without breaking http development', () => {
  assert.equal(config.auth.cookie.user.refreshToken.sameSite, 'lax');
  assert.equal(config.auth.cookie.user.accessToken.sameSite, 'lax');
  assert.equal(config.auth.cookie.user.refreshToken.secure, false);
  assert.equal(config.auth.cookie.user.accessToken.secure, false);
  assert.equal(config.auth.cookie.user.refreshToken.domain, undefined);
  assert.equal(config.auth.cookie.user.accessToken.domain, undefined);
});

test('production auth cookies are shared across crtcompete.com subdomains', () => {
  const result = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    "import config from './src/config/config.js'; console.log(JSON.stringify(config.auth.cookie));",
  ], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://crtcompete.com',
      ACCESS_TOKEN_SECRET: '0123456789abcdef0123456789abcdef',
      REFRESH_TOKEN_SECRET: 'fedcba9876543210fedcba9876543210',
      CLOUDINARY_CLOUD_NAME: 'crtcompete',
      CLOUDINARY_API_KEY: 'test-cloudinary-key',
      CLOUDINARY_API_SECRET: 'test-cloudinary-secret',
    },
  });

  assert.equal(result.status, 0, result.stderr);
  const cookie = JSON.parse(result.stdout);
  for (const role of ['user', 'organizer', 'admin']) {
    assert.equal(cookie[role].accessToken.domain, '.crtcompete.com');
    assert.equal(cookie[role].refreshToken.domain, '.crtcompete.com');
  }
});

test('updateSessionByUserId saves the document instead of double-hashing the refresh token', async () => {
  let saveCalled = false;

  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndUpdate = SessionModel.findOneAndUpdate;

  try {
    SessionModel.findOne = async () => ({
      refreshToken: 'old-token',
      async save() {
        saveCalled = true;
        assert.equal(this.refreshToken, 'new-token');
        return this;
      },
    });

    SessionModel.findOneAndUpdate = async () => {
      throw new Error('findOneAndUpdate should not be used for refresh token rotation');
    };

    const updated = await sessionDao.updateSessionByUserId('user-123', {
      refreshToken: 'new-token',
    });

    assert.equal(saveCalled, true);
    assert.equal(updated.refreshToken, 'new-token');
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('updateSessionByUserId refreshes the session expiry time when the refresh token rotates', async () => {
  const originalFindOne = SessionModel.findOne;

  try {
    const previousExpiry = new Date(Date.now() - 60_000);

    SessionModel.findOne = async () => ({
      refreshToken: 'old-token',
      expiresAt: previousExpiry,
      async save() {
        assert.ok(this.expiresAt instanceof Date);
        assert.ok(this.expiresAt.getTime() > Date.now());
        assert.ok(this.expiresAt.getTime() > previousExpiry.getTime());
        return this;
      },
    });

    const updated = await sessionDao.updateSessionByUserId('user-456', {
      refreshToken: 'new-token',
    });

    assert.equal(updated.refreshToken, 'new-token');
  } finally {
    SessionModel.findOne = originalFindOne;
  }
});

test('createSession stores the selected portal token and legacy refresh token', async () => {
  const originalCreate = SessionModel.create;

  try {
    let captured;
    SessionModel.create = async (data) => {
      captured = data;
      return data;
    };

    await sessionDao.createSession({
      userId: 'user-789',
      refreshToken: 'organizer-token',
      portalRole: 'ORGANIZER',
    });

    assert.equal(captured.userId, 'user-789');
    assert.equal(captured.refreshToken, 'organizer-token');
    assert.equal(captured.refreshTokens.organizer, 'organizer-token');
    assert.ok(captured.expiresAt instanceof Date);
  } finally {
    SessionModel.create = originalCreate;
  }
});

test('Organizer refresh rotation preserves the User and legacy refresh tokens', async () => {
  const originalFindOne = SessionModel.findOne;

  try {
    const session = {
      refreshToken: 'legacy-user-token',
      refreshTokens: {
        user: 'user-token',
        organizer: 'old-organizer-token',
      },
      async save() {
        return this;
      },
    };

    SessionModel.findOne = async () => session;

    await sessionDao.updateSessionByUserId('user-789', {
      refreshToken: 'new-organizer-token',
      portalRole: 'ORGANIZER',
    });

    assert.equal(session.refreshToken, 'legacy-user-token');
    assert.equal(session.refreshTokens.user, 'user-token');
    assert.equal(session.refreshTokens.organizer, 'new-organizer-token');
  } finally {
    SessionModel.findOne = originalFindOne;
  }
});

test('Organizer logout removes only Organizer token while User session remains', async () => {
  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndDelete = SessionModel.findOneAndDelete;

  try {
    let deleted = false;
    let saved = false;

    const session = {
      refreshTokens: {
        user: 'user-token',
        organizer: 'organizer-token',
      },
      get(path) {
        return path.split('.').reduce((value, key) => value?.[key], this);
      },
      set(path, value) {
        const [parent, key] = path.split('.');
        this[parent][key] = value;
      },
      async save() {
        saved = true;
        return this;
      },
    };

    SessionModel.findOne = async () => session;
    SessionModel.findOneAndDelete = async () => {
      deleted = true;
      return null;
    };

    await sessionDao.deletePortalRefreshTokenByUserId('user-789', 'ORGANIZER');

    assert.equal(saved, true);
    assert.equal(deleted, false);
    assert.equal(session.refreshTokens.organizer, undefined);
    assert.equal(session.refreshTokens.user, 'user-token');
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndDelete = originalFindOneAndDelete;
  }
});

test('User logout removes only User token while Organizer session remains', async () => {
  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndDelete = SessionModel.findOneAndDelete;

  try {
    let deleted = false;
    const session = {
      refreshTokens: {
        user: 'user-token',
        organizer: 'organizer-token',
      },
      get(path) {
        return path.split('.').reduce((value, key) => value?.[key], this);
      },
      set(path, value) {
        const [parent, key] = path.split('.');
        this[parent][key] = value;
      },
      async save() {
        return this;
      },
    };

    SessionModel.findOne = async () => session;
    SessionModel.findOneAndDelete = async () => {
      deleted = true;
      return null;
    };

    await sessionDao.deletePortalRefreshTokenByUserId('user-789', 'USER');

    assert.equal(deleted, false);
    assert.equal(session.refreshTokens.user, undefined);
    assert.equal(session.refreshTokens.organizer, 'organizer-token');
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndDelete = originalFindOneAndDelete;
  }
});
 
test('User logout clears matching legacy User token but preserves Organizer token', async () => {
  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndDelete = SessionModel.findOneAndDelete;

  try {
    const session = {
      refreshToken: await (await import('bcryptjs')).default.hash('legacy-user-token', 4),
      refreshTokens: { organizer: 'organizer-token' },
      get(path) {
        return path.split('.').reduce((value, key) => value?.[key], this);
      },
      set(path, value) {
        const [parent, key] = path.split('.');
        this[parent][key] = value;
      },
      async save() { return this; },
    };

    SessionModel.findOne = async () => session;
    SessionModel.findOneAndDelete = async () => {
      throw new Error('Session must not be deleted');
    };

    await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-1', 'USER', 'legacy-user-token'
    );

    assert.equal(session.refreshToken, undefined);
    assert.equal(session.refreshTokens.organizer, 'organizer-token');
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndDelete = originalFindOneAndDelete;
  }
});

test('User logout preserves a legacy Organizer token that does not match', async () => {
  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndDelete = SessionModel.findOneAndDelete;

  try {
    const legacyHash = await (await import('bcryptjs')).default.hash('legacy-organizer-token', 4);
    const session = {
      refreshToken: legacyHash,
      refreshTokens: {},
      get(path) {
        return path.split('.').reduce((value, key) => value?.[key], this);
      },
      set(path, value) {
        const [parent, key] = path.split('.');
        this[parent][key] = value;
      },
      async save() { return this; },
    };

    SessionModel.findOne = async () => session;
    SessionModel.findOneAndDelete = async () => {
      throw new Error('Session must not be deleted');
    };

    await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-2', 'USER', 'different-user-token'
    );

    assert.equal(session.refreshToken, legacyHash);
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndDelete = originalFindOneAndDelete;
  }
});

test('Organizer logout preserves a legacy User token that does not match', async () => {
  const originalFindOne = SessionModel.findOne;
  const originalFindOneAndDelete = SessionModel.findOneAndDelete;

  try {
    const legacyHash = await (await import('bcryptjs')).default.hash('legacy-user-token-2', 4);
    const session = {
      refreshToken: legacyHash,
      refreshTokens: {},
      get(path) {
        return path.split('.').reduce((value, key) => value?.[key], this);
      },
      set(path, value) {
        const [parent, key] = path.split('.');
        this[parent][key] = value;
      },
      async save() { return this; },
    };

    SessionModel.findOne = async () => session;
    SessionModel.findOneAndDelete = async () => {
      throw new Error('Session must not be deleted');
    };

    await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-3', 'ORGANIZER', 'different-organizer-token'
    );

    assert.equal(session.refreshToken, legacyHash);
  } finally {
    SessionModel.findOne = originalFindOne;
    SessionModel.findOneAndDelete = originalFindOneAndDelete;
  }
});
