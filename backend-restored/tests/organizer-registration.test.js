import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import UserModel from '../src/model/user.model.js';
import SessionModel from '../src/model/session.model.js';
import {
  assertOrganizerAccess,
  organizerHandoffService,
  verifyOrganizerAccess,
} from '../src/module/auth/auth.service.js';

before(async () => {
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri || !mongoUri.trim()) {
    throw new Error('MONGO_URI is required');
  }

  if (mongoUri !== 'mongodb://mongo:27017/CRT_LIVE_TEST') {
    throw new Error('MONGO_URI must be mongodb://mongo:27017/CRT_LIVE_TEST');
  }

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
});

after(async () => {
  await mongoose.disconnect();
});

async function runCleanupSteps(steps, originalError) {
  const failures = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length) {
    const cleanupError = new AggregateError(failures, 'Organizer test cleanup/restoration failed');
    if (originalError) {
      console.error('Cleanup failed after the original test error:', cleanupError);
    } else {
      throw cleanupError;
    }
  }
}

async function withTrackedCreations({ createdUserIds, createdSessionIds }, operation) {
  const restorations = [];
  let operationError;
  try {
    for (const [model, ids] of [
      [UserModel, createdUserIds],
      [SessionModel, createdSessionIds],
    ]) {
      if (!ids) {
        continue;
      }
      const originalCreate = model.create;
      const descriptor = Object.getOwnPropertyDescriptor(model, 'create');
      restorations.push(() => {
        if (descriptor) {
          Object.defineProperty(model, 'create', descriptor);
        } else {
          delete model.create;
        }
      });
      // Track the persisted document before downstream service work can fail.
      model.create = async function (...args) {
        const created = await originalCreate.apply(this, args);
        ids.push(created._id);
        return created;
      };
    }
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    await runCleanupSteps(restorations.reverse(), operationError);
  }
}

async function cleanupCreatedRecords({ createdSessionIds, createdUserIds = [], restoreMock }, testError) {
  const sessionIds = [...new Set(createdSessionIds.filter(Boolean).map((id) => String(id)))];
  await runCleanupSteps([
    ...sessionIds.map((id) => () => SessionModel.findByIdAndDelete(id)),
    () => deleteTrackedUserIds(createdUserIds),
    ...(restoreMock ? [restoreMock] : []),
  ], testError);
}

async function deleteTrackedUserIds(createdUserIds, testError) {
  const cleanupFailures = [];
  const uniqueIds = [...new Set(createdUserIds.filter(Boolean).map((id) => String(id)))];

  for (const id of uniqueIds) {

    try {
      await UserModel.findByIdAndDelete(id);
    } catch (cleanupError) {
      cleanupFailures.push({ id: String(id), message: cleanupError.message });
    }
  }

  if (!cleanupFailures.length) {
    return;
  }

  if (testError) {
    testError.cleanupErrors = [
      ...(testError.cleanupErrors ?? []),
      ...cleanupFailures.map(({ id, message }) => ({ id, message })),
    ];
    return;
  }

  throw new Error(
    `Cleanup failed for tracked user IDs: ${cleanupFailures.map(({ id, message }) => `${id}: ${message}`).join('; ')}`
  );
}

test('normal users can be created without a googleId without colliding on the unique index', async () => {
  const createdUserIds = [];
  let testError;

  try {
    const first = await UserModel.create({
      username: `org-reg-${Date.now()}-a`,
      email: `org-reg-${Date.now()}-a@example.com`,
      password: 'StrongPass!123',
      role: 'ORGANIZER',
    });
    createdUserIds.push(first._id);

    const second = await UserModel.create({
      username: `org-reg-${Date.now()}-b`,
      email: `org-reg-${Date.now()}-b@example.com`,
      password: 'StrongPass!123',
      role: 'ORGANIZER',
    });
    createdUserIds.push(second._id);

    assert.ok(first._id);
    assert.ok(second._id);
    assert.equal(first.googleId, undefined);
    assert.equal(second.googleId, undefined);
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedUserIds(createdUserIds, testError);
  }
});

test('duplicate organizer registration is rejected when the email matches ignoring case and whitespace', async () => {
  const createdUserIds = [];
  let testError;
  const username = `OrgCase${Date.now()}`;
  const email = `org-case-${Date.now()}@example.com`;

  try {
    const createdUser = await UserModel.create({
      username,
      email,
      password: 'StrongPass!123',
      role: 'ORGANIZER',
    });
    createdUserIds.push(createdUser._id);

    await assert.rejects(
      async () => {
        await import('../src/module/auth/auth.service.js').then(({ registerUserService }) =>
          registerUserService({
            username: `${username}-copy`,
            email: `  ${email.toUpperCase()}  `,
            password: 'StrongPass!123',
          }, 'ORGANIZER')
        );
      },
      /User already exists/
    );
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedUserIds(createdUserIds, testError);
  }
});

test('fresh user registration assigns USER as primary role and includes ORGANIZER in roles', async () => {
  const createdUserIds = [];
  const createdSessionIds = [];
  let testError;
  const username = `user-role-${Date.now()}`;
  const email = `user-role-${Date.now()}@example.com`;

  try {
    const result = await withTrackedCreations({ createdUserIds, createdSessionIds }, () =>
      import('../src/module/auth/auth.service.js').then(({ registerUserService }) =>
        registerUserService({
          username,
          email,
          password: 'StrongPass!123',
        })
      )
    );

    if (!result?.user?.id) {
      throw new Error('Registration result missing user id');
    }

    assert.equal(result.user.role, 'USER');
    assert.ok(result.user.roles.includes('USER'));
    assert.ok(result.user.roles.includes('ORGANIZER'));

    const saved = await UserModel.findOne({ email }).lean();
    assert.equal(saved.role, 'USER');
    assert.ok(saved.roles.includes('USER'));
    assert.ok(saved.roles.includes('ORGANIZER'));
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await cleanupCreatedRecords({ createdUserIds, createdSessionIds }, testError);
  }
});

test('fresh organizer registration keeps both USER and ORGANIZER available in the same account', async () => {
  const createdUserIds = [];
  const createdSessionIds = [];
  let testError;
  const username = `organizer-role-${Date.now()}`;
  const email = `organizer-role-${Date.now()}@example.com`;

  try {
    const result = await withTrackedCreations({ createdUserIds, createdSessionIds }, () =>
      import('../src/module/auth/auth.service.js').then(({ registerOrganizerService }) =>
        registerOrganizerService({
          username,
          email,
          password: 'StrongPass!123',
        })
      )
    );

    if (!result?.user?.id) {
      throw new Error('Registration result missing user id');
    }

    assert.ok(result.user.roles.includes('USER'));
    assert.ok(result.user.roles.includes('ORGANIZER'));

    const saved = await UserModel.findOne({ email }).lean();
    assert.ok(saved.roles.includes('USER'));
    assert.ok(saved.roles.includes('ORGANIZER'));
    assert.equal(saved.role, 'USER');
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await cleanupCreatedRecords({ createdUserIds, createdSessionIds }, testError);
  }
});

test('google-linked accounts normalize to the unified USER + ORGANIZER role policy', async () => {
  const createdUserIds = [];
  let testError;
  const username = `google-role-${Date.now()}`;
  const email = `google-role-${Date.now()}@example.com`;

  try {
    const user = await UserModel.create({
      username,
      email,
      password: 'StrongPass!123',
      role: 'USER',
      roles: ['USER'],
      googleId: `google-${Date.now()}`,
    });
    createdUserIds.push(user._id);

    user.googleId = `google-${Date.now() + 1}`;
    await user.save();

    assert.equal(user.role, 'USER');
    assert.ok(user.roles.includes('USER'));
    assert.ok(user.roles.includes('ORGANIZER'));
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedUserIds(createdUserIds, testError);
  }
});

test('verifyOrganizerAccess passes when the authenticated user has ORGANIZER in roles', async () => {
  const originalFindById = UserModel.findById;
  UserModel.findById = async () => ({
    _id: 'user-with-organizer',
    role: 'USER',
    roles: ['USER', 'ORGANIZER'],
  });

  try {
    await assert.doesNotReject(async () => {
      const result = await verifyOrganizerAccess('user-with-organizer');
      assert.deepEqual(result, { authorized: true });
    });
  } finally {
    UserModel.findById = originalFindById;
  }
});

test('verifyOrganizerAccess rejects a user who is only USER', async () => {
  const originalFindById = UserModel.findById;
  UserModel.findById = async () => ({
    _id: 'user-without-organizer',
    role: 'USER',
    roles: ['USER'],
  });

  try {
    await assert.rejects(
      () => verifyOrganizerAccess('user-without-organizer'),
      { message: 'Organizer access required' }
    );
  } finally {
    UserModel.findById = originalFindById;
  }
});

test('assertOrganizerAccess throws a not-found error for a missing authenticated user', async () => {
  const originalFindById = UserModel.findById;
  UserModel.findById = async () => null;

  try {
    await assert.rejects(
      () => assertOrganizerAccess('missing-user'),
      /User not found/
    );
  } finally {
    UserModel.findById = originalFindById;
  }
});

test('organizerHandoffService creates organizer session for the current authenticated user when organizer access exists', async () => {
  const originalFindById = UserModel.findById;
  const createdSessionIds = [];
  let testError;
  const userId = new mongoose.Types.ObjectId();
  UserModel.findById = async () => ({
    _id: userId,
    username: 'handoff-user',
    email: 'handoff@example.com',
    role: 'USER',
    roles: ['USER', 'ORGANIZER'],
    fullName: 'Handoff User',
    roleTitle: '',
    phone: '',
    address: '',
    avatar: '',
    organizationName: '',
    website: '',
    bio: '',
    location: {},
    isVerified: false,
    kycStatus: '',
    kycDocumentType: '',
    kycVerifiedAt: '',
    socials: { instagram: '', twitter: '', linkedin: '' },
    settings: { emailNotifications: true, publicProfile: true },
    stats: { totalEvents: 0, activeEvents: 0, totalAttendees: '', rating: 0 },
    savedEvents: [],
  });

  try {
    const result = await withTrackedCreations({ createdSessionIds }, () => organizerHandoffService(userId.toString()));
    assert.equal(result.authorized, true);
    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.equal(result.user.roles.includes('ORGANIZER'), true);
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await cleanupCreatedRecords({
      createdSessionIds,
      restoreMock: () => { UserModel.findById = originalFindById; },
    }, testError);
  }
});

test('organizerHandoffService rejects a user who only has USER role', async () => {
  const originalFindById = UserModel.findById;
  const userId = new mongoose.Types.ObjectId();
  UserModel.findById = async () => ({
    _id: userId,
    username: 'plain-user',
    email: 'plain@example.com',
    role: 'USER',
    roles: ['USER'],
  });

  try {
    await assert.rejects(
      () => organizerHandoffService(userId.toString()),
      { message: 'Organizer access required' }
    );
  } finally {
    UserModel.findById = originalFindById;
  }
});

test('organizerHandoffService accepts organizer access when roles include ORGANIZER and keeps USER as the primary role', async () => {
  const originalFindById = UserModel.findById;
  const createdSessionIds = [];
  let testError;
  const userId = new mongoose.Types.ObjectId();
  UserModel.findById = async () => ({
    _id: userId,
    username: 'stale-role-user',
    email: 'stale-role@example.com',
    role: 'USER',
    roles: ['USER', 'ORGANIZER'],
    fullName: 'Stale Role User',
    roleTitle: '',
    phone: '',
    address: '',
    avatar: '',
    organizationName: '',
    website: '',
    bio: '',
    location: {},
    isVerified: false,
    kycStatus: '',
    kycDocumentType: '',
    kycVerifiedAt: '',
    socials: { instagram: '', twitter: '', linkedin: '' },
    settings: { emailNotifications: true, publicProfile: true },
    stats: { totalEvents: 0, activeEvents: 0, totalAttendees: '', rating: 0 },
    savedEvents: [],
  });

  try {
    const result = await withTrackedCreations({ createdSessionIds }, () => organizerHandoffService(userId.toString()));
    assert.equal(result.authorized, true);
    assert.ok(result.accessToken);
    assert.ok(result.refreshToken);
    assert.equal(result.user.roles.includes('ORGANIZER'), true);
    assert.equal(result.user.role, 'USER');
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await cleanupCreatedRecords({
      createdSessionIds,
      restoreMock: () => { UserModel.findById = originalFindById; },
    }, testError);
  }
});

test('organizerHandoffService uses the authenticated user account instead of arbitrary email input', async () => {
  const originalFindById = UserModel.findById;
  const createdSessionIds = [];
  let testError;
  const userId = new mongoose.Types.ObjectId();
  UserModel.findById = async () => ({
    _id: userId,
    username: 'same-account',
    email: 'abc@example.com',
    role: 'USER',
    roles: ['USER', 'ORGANIZER'],
    fullName: 'Same Account',
    roleTitle: '',
    phone: '',
    address: '',
    avatar: '',
    organizationName: '',
    website: '',
    bio: '',
    location: {},
    isVerified: false,
    kycStatus: '',
    kycDocumentType: '',
    kycVerifiedAt: '',
    socials: { instagram: '', twitter: '', linkedin: '' },
    settings: { emailNotifications: true, publicProfile: true },
    stats: { totalEvents: 0, activeEvents: 0, totalAttendees: '', rating: 0 },
    savedEvents: [],
  });

  try {
    const result = await withTrackedCreations({ createdSessionIds }, () => organizerHandoffService(userId.toString()));
    assert.equal(result.user.email, 'abc@example.com');
    assert.equal(result.authorized, true);
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await cleanupCreatedRecords({
      createdSessionIds,
      restoreMock: () => { UserModel.findById = originalFindById; },
    }, testError);
  }
});
