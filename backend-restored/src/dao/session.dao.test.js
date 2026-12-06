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

test('updateSessionByUserId atomically hashes and stores only the selected portal token', async () => {
  const originalFindOneAndUpdate = SessionModel.findOneAndUpdate;

  try {
    let captured;
    const fakeSession = { _id: 'session-1' };
    SessionModel.findOneAndUpdate = async (filter, update, options) => {
      captured = { filter, update, options };
      return fakeSession;
    };

    const updated = await sessionDao.updateSessionByUserId('user-123', {
      refreshToken: 'new-organizer-token',
      portalRole: 'ORGANIZER',
    });

    assert.equal(updated, fakeSession);
    assert.deepEqual(captured.filter, { userId: 'user-123' });
    assert.ok(captured.update.$set['refreshTokens.organizer']);
    assert.equal(captured.update.$set['refreshTokens.user'], undefined);
    assert.equal(captured.update.$set.refreshToken, undefined);
    assert.equal(captured.update.$setOnInsert.userId, 'user-123');
    assert.equal(captured.options.upsert, true);
    assert.equal(
      await (await import('bcryptjs')).default.compare(
        'new-organizer-token',
        captured.update.$set['refreshTokens.organizer']
      ),
      true
    );
  } finally {
    SessionModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('concurrent USER and ORGANIZER rotations update separate atomic fields', async () => {
  const originalFindOneAndUpdate = SessionModel.findOneAndUpdate;

  try {
    const document = { userId: 'user-dual', refreshTokens: {} };
    let insertCreated = false;

    SessionModel.findOneAndUpdate = async (_filter, update, options) => {
      if (options.upsert && !insertCreated) {
        insertCreated = true;
        Object.assign(document, update.$setOnInsert);
      }
      for (const [path, value] of Object.entries(update.$set)) {
        const parts = path.split(".");
        if (parts.length === 1) {
          document[path] = value;
        } else {
          document[parts[0]] ??= {};
          document[parts[0]][parts[1]] = value;
        }
      }
      return document;
    };

    await Promise.all([
      sessionDao.updateSessionByUserId('user-dual', {
        refreshToken: 'user-refresh',
        portalRole: 'USER',
      }),
      sessionDao.updateSessionByUserId('user-dual', {
        refreshToken: 'organizer-refresh',
        portalRole: 'ORGANIZER',
      }),
    ]);

    const bcrypt = (await import('bcryptjs')).default;
    assert.equal(
      await bcrypt.compare('user-refresh', document.refreshTokens.user),
      true
    );
    assert.equal(
      await bcrypt.compare('organizer-refresh', document.refreshTokens.organizer),
      true
    );
    assert.equal(
      await bcrypt.compare('user-refresh', document.refreshToken),
      true
    );
  } finally {
    SessionModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('updateSessionByUserId retries duplicate-key first-login races without upsert', async () => {
  const originalFindOneAndUpdate = SessionModel.findOneAndUpdate;

  try {
    const calls = [];
    SessionModel.findOneAndUpdate = async (_filter, update, options) => {
      calls.push({ update, options });
      if (calls.length === 1) {
        const error = new Error('duplicate key');
        error.code = 11000;
        throw error;
      }
      return { userId: 'user-race' };
    };

    const result = await sessionDao.updateSessionByUserId('user-race', {
      refreshToken: 'organizer-refresh',
      portalRole: 'ORGANIZER',
    });

    assert.equal(result.userId, 'user-race');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.upsert, true);
    assert.equal(calls[1].options.upsert, false);
    assert.ok(calls[1].update.$set['refreshTokens.organizer']);
  } finally {
    SessionModel.findOneAndUpdate = originalFindOneAndUpdate;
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

test('Organizer refresh rotation atomically preserves the User and legacy refresh tokens', async () => {
  const originalFindOneAndUpdate = SessionModel.findOneAndUpdate;

  try {
    let captured;
    SessionModel.findOneAndUpdate = async (filter, update, options) => {
      captured = { filter, update, options };
      return { userId: 'user-789' };
    };

    await sessionDao.updateSessionByUserId('user-789', {
      refreshToken: 'new-organizer-token',
      portalRole: 'ORGANIZER',
    });

    assert.deepEqual(captured.filter, { userId: 'user-789' });
    assert.ok(captured.update.$set['refreshTokens.organizer']);
    assert.equal(captured.update.$set['refreshTokens.user'], undefined);
    assert.equal(captured.update.$set.refreshToken, undefined);
    assert.equal(captured.update.$setOnInsert.refreshToken.startsWith('$2'), true);
    assert.equal(captured.options.upsert, true);
  } finally {
    SessionModel.findOneAndUpdate = originalFindOneAndUpdate;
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
      refreshTokens: {
        organizer: await (await import('bcryptjs')).default.hash('organizer-token', 4),
      },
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

    assert.equal(
      session.refreshToken,
      session.refreshTokens.organizer
    );
    assert.ok(session.refreshTokens.organizer);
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
