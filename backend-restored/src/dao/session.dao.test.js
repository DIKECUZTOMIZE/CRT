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

const makeLogoutQuery = (session) => ({
  select() {
    return this;
  },
  lean() {
    return Promise.resolve(session);
  },
});

test('Organizer logout atomically removes only the matching Organizer token', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const originals = {
    findOne: SessionModel.findOne,
    findOneAndUpdate: SessionModel.findOneAndUpdate,
    findOneAndDelete: SessionModel.findOneAndDelete,
  };

  try {
    const organizerHash = await bcrypt.hash('organizer-token', 4);
    const session = {
      refreshToken: 'legacy-user-hash',
      refreshTokens: {
        user: 'user-token-hash',
        organizer: organizerHash,
      },
      sessionIds: {
        organizer: 'organizer-session',
      },
    };

    let captured;
    SessionModel.findOne = () => makeLogoutQuery(session);
    SessionModel.findOneAndUpdate = (filter, update, options) => {
      captured = { filter, update, options };
      return {
        lean: async () => ({
          refreshToken: 'legacy-user-hash',
          refreshTokens: { user: 'user-token-hash' },
        }),
      };
    };
    SessionModel.findOneAndDelete = async () => {
      throw new Error('Session must not be deleted');
    };

    const result = await sessionDao.deletePortalRefreshTokenByUserId(
      'user-789',
      'ORGANIZER',
      'organizer-token'
    );

    assert.ok(result);
    assert.equal(captured.filter.userId, 'user-789');
    assert.equal(captured.filter['refreshTokens.organizer'], organizerHash);
    assert.equal(captured.update[0].$set['refreshTokens.organizer'], '$$REMOVE');
    assert.equal(captured.update[0].$set['sessionIds.organizer'], '$$REMOVE');
    assert.equal(captured.update[0].$set.refreshToken, undefined);
    assert.equal(captured.options.new, true);
  } finally {
    SessionModel.findOne = originals.findOne;
    SessionModel.findOneAndUpdate = originals.findOneAndUpdate;
    SessionModel.findOneAndDelete = originals.findOneAndDelete;
  }
});

test('User logout atomically preserves Organizer token and promotes it from legacy field', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const originals = {
    findOne: SessionModel.findOne,
    findOneAndUpdate: SessionModel.findOneAndUpdate,
    findOneAndDelete: SessionModel.findOneAndDelete,
  };

  try {
    const legacyUserHash = await bcrypt.hash('legacy-user-token', 4);
    const organizerHash = await bcrypt.hash('organizer-token', 4);
    const session = {
      refreshToken: legacyUserHash,
      refreshTokens: { organizer: organizerHash },
      sessionIds: { user: 'user-session' },
    };

    let captured;
    SessionModel.findOne = () => makeLogoutQuery(session);
    SessionModel.findOneAndUpdate = (filter, update) => {
      captured = { filter, update };
      return {
        lean: async () => ({
          refreshToken: organizerHash,
          refreshTokens: { organizer: organizerHash },
        }),
      };
    };
    SessionModel.findOneAndDelete = async () => {
      throw new Error('Session must not be deleted');
    };

    const result = await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-1',
      'USER',
      'legacy-user-token'
    );

    assert.ok(result);
    assert.deepEqual(captured.filter['refreshTokens.user'], { $in: [null] });
    assert.equal(captured.filter.refreshToken, legacyUserHash);
    assert.equal(captured.update[0].$set['refreshTokens.user'], '$$REMOVE');
    assert.ok(
      JSON.stringify(captured.update[0].$set.refreshToken)
        .includes('$refreshTokens.organizer')
    );
  } finally {
    SessionModel.findOne = originals.findOne;
    SessionModel.findOneAndUpdate = originals.findOneAndUpdate;
    SessionModel.findOneAndDelete = originals.findOneAndDelete;
  }
});

test('Logout rejects a refresh token that does not match the selected portal', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const originals = {
    findOne: SessionModel.findOne,
    findOneAndUpdate: SessionModel.findOneAndUpdate,
    findOneAndDelete: SessionModel.findOneAndDelete,
  };

  try {
    const organizerHash = await bcrypt.hash('real-organizer-token', 4);
    const session = {
      refreshToken: organizerHash,
      refreshTokens: { organizer: organizerHash },
      sessionIds: { organizer: 'organizer-session' },
    };

    let updateCalled = false;
    SessionModel.findOne = () => makeLogoutQuery(session);
    SessionModel.findOneAndUpdate = async () => {
      updateCalled = true;
      return session;
    };
    SessionModel.findOneAndDelete = async () => null;

    const result = await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-2',
      'ORGANIZER',
      'wrong-token'
    );

    assert.equal(result, null);
    assert.equal(updateCalled, false);
  } finally {
    SessionModel.findOne = originals.findOne;
    SessionModel.findOneAndUpdate = originals.findOneAndUpdate;
    SessionModel.findOneAndDelete = originals.findOneAndDelete;
  }
});

test('Organizer logout cannot clear a non-matching legacy User token', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const originals = {
    findOne: SessionModel.findOne,
    findOneAndUpdate: SessionModel.findOneAndUpdate,
    findOneAndDelete: SessionModel.findOneAndDelete,
  };

  try {
    const legacyUserHash = await bcrypt.hash('legacy-user-token-2', 4);
    const session = {
      refreshToken: legacyUserHash,
      refreshTokens: {},
      sessionIds: {},
    };

    let updateCalled = false;
    SessionModel.findOne = () => makeLogoutQuery(session);
    SessionModel.findOneAndUpdate = async () => {
      updateCalled = true;
      return session;
    };
    SessionModel.findOneAndDelete = async () => null;

    const result = await sessionDao.deletePortalRefreshTokenByUserId(
      'user-legacy-3',
      'ORGANIZER',
      'different-organizer-token'
    );

    assert.equal(result, null);
    assert.equal(updateCalled, false);
  } finally {
    SessionModel.findOne = originals.findOne;
    SessionModel.findOneAndUpdate = originals.findOneAndUpdate;
    SessionModel.findOneAndDelete = originals.findOneAndDelete;
  }
});

test('Last-portal logout uses a conditional delete that cannot delete a newly refreshed session', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const originals = {
    findOne: SessionModel.findOne,
    findOneAndUpdate: SessionModel.findOneAndUpdate,
    findOneAndDelete: SessionModel.findOneAndDelete,
  };

  try {
    const organizerHash = await bcrypt.hash('last-organizer-token', 4);
    const session = {
      refreshToken: organizerHash,
      refreshTokens: { organizer: organizerHash },
      sessionIds: { organizer: 'organizer-session' },
    };

    let deleteFilter;
    const updatedSession = {
      refreshTokens: {},
      sessionIds: {},
    };

    SessionModel.findOne = () => makeLogoutQuery(session);
    SessionModel.findOneAndUpdate = () => ({
      lean: async () => updatedSession,
    });

    // Simulate a concurrent refresh: the conditional delete no longer matches.
    SessionModel.findOneAndDelete = async (filter) => {
      deleteFilter = filter;
      return null;
    };

    const result = await sessionDao.deletePortalRefreshTokenByUserId(
      'user-last-session',
      'ORGANIZER',
      'last-organizer-token'
    );

    assert.equal(result, updatedSession);
    assert.ok(deleteFilter);
    assert.equal(deleteFilter.userId, 'user-last-session');

    for (const role of ['user', 'organizer', 'admin']) {
      assert.deepEqual(deleteFilter[`refreshTokens.${role}`], { $in: [null] });
    }

    assert.deepEqual(deleteFilter.refreshToken, { $in: [null] });
  } finally {
    SessionModel.findOne = originals.findOne;
    SessionModel.findOneAndUpdate = originals.findOneAndUpdate;
    SessionModel.findOneAndDelete = originals.findOneAndDelete;
  }
});
