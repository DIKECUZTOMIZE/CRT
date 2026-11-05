import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';

import UserModel from '../src/model/user.model.js';
import EventModel from '../src/model/event.model.js';
import NotificationModel from '../src/model/notification.model.js';
import {
  createEventService as originalCreateEventService,
  updateEventService as originalUpdateEventService,
} from '../src/module/event/event.service.js';

const mongoUri = process.env.MONGO_URI;

if (!mongoUri || !mongoUri.trim()) {
  throw new Error('MONGO_URI is required');
}

if (mongoUri !== 'mongodb://mongo:27017/CRT_LIVE_TEST') {
  throw new Error('MONGO_URI must be mongodb://mongo:27017/CRT_LIVE_TEST');
}

before(async () => {
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
});

after(async () => {
  await mongoose.disconnect();
});

async function deleteTrackedIds({ model, ids, label }) {
  const uniqueIds = [...new Set((ids ?? []).filter(Boolean).map((id) => String(id)))];
  const cleanupFailures = [];

  for (const id of uniqueIds) {
    try {
      await model.findByIdAndDelete(id);
    } catch (cleanupError) {
      cleanupFailures.push(new Error(`${label} cleanup failed for exact ID ${id}`, { cause: cleanupError }));
    }
  }

  return cleanupFailures;
}

const fixtureStorage = new AsyncLocalStorage();
let activeInstallation;
let isolationBlocked = false;

async function drainPendingWrites(scope) {
  while (scope.pending.size) {
    const batch = [...scope.pending];
    await Promise.allSettled(batch);
    for (const write of batch) {
      scope.pending.delete(write);
    }
  }
}

async function runEventOperation(service, args) {
  const scope = fixtureStorage.getStore()?.scope;
  assert.ok(scope && scope.open, 'event operations require an active fixture scope');
  assert.ok(!scope.operationActive, 'event operations must not overlap');
  if (service === originalUpdateEventService) {
    assert.ok(scope.organizerIds.has(String(args[0])), 'updates require a fixture organizer');
    assert.ok(scope.eventIds.some((id) => String(id) === String(args[1])),
      'updates must target a confirmed fixture event');
  }
  scope.operationActive = true;
  const token = Symbol('event-operation');
  scope.tokens.add(token);
  let operationFailed = false;
  try {
    return await fixtureStorage.run({ scope, token }, () => service(...args));
  } catch (error) {
    operationFailed = true;
    if (service === originalUpdateEventService) {
      scope.ambiguous.set(`events:${args[1]}`, String(args[1]));
    }
    throw error;
  } finally {
    await drainPendingWrites(scope);
    scope.operationActive = false;
    if (!operationFailed && scope.failures.length) {
      throw new AggregateError(scope.failures, 'Event operation contained persistence/isolation failures');
    }
  }
}

const createEventService = (...args) => runEventOperation(originalCreateEventService, args);
const updateEventService = (...args) => runEventOperation(originalUpdateEventService, args);

async function withIsolatedFixtures(operation) {
  if (activeInstallation || isolationBlocked) {
    throw new Error('BLOCKED: overlapping or unrestored event-test interception');
  }
  const records = {
    createdUserIds: [],
    createdEventIds: [],
    createdNotificationIds: [],
  };
  const scope = {
    tokens: new Set(),
    pending: new Set(),
    failures: [],
    attempted: new Map(),
    confirmed: new Map(),
    ambiguous: new Map(),
    organizerIds: new Set(),
    eventIds: records.createdEventIds,
    open: true,
  };
  const snapshots = [];
  let testFailed = false;
  const ownsScope = () => {
    const owner = fixtureStorage.getStore();
    return owner?.scope === scope && scope.tokens.has(owner.token);
  };
  const fixtureIds = () => {
    assert.ok(scope.open, 'fixture scope must still be open');
    assert.ok(records.createdUserIds.length, 'fixture recipient IDs must not be empty');
    const ids = records.createdUserIds.map(String);
    assert.ok(ids.every((id) => /^[a-f\d]{24}$/i.test(id)), 'fixture recipient IDs must be valid');
    return ids;
  };
  const guard = (check) => {
    try {
      check();
    } catch (error) {
      scope.failures.push(error);
      throw error;
    }
  };
  const install = (model, method, wrapper) => {
    const descriptor = Object.getOwnPropertyDescriptor(model, method);
    const original = model[method];
    assert.equal(typeof original, 'function');
    if (descriptor) {
      assert.ok('value' in descriptor && (descriptor.writable || descriptor.configurable),
        'model method must be replaceable');
    } else {
      assert.ok(Object.isExtensible(model), 'model must permit an own interception');
    }
    const replacement = wrapper(original);
    Object.defineProperty(model, method, descriptor
      ? { ...descriptor, value: replacement }
      : { value: replacement, writable: true, configurable: true, enumerable: false });
    snapshots.push({ model, method, descriptor, replacement });
  };
  const creationWrapper = (model, ids, validate, capture = () => {}) => (original) => function (...args) {
    if (!ownsScope()) {
      return original.apply(this, args);
    }
    guard(() => {
      assert.ok(scope.open, 'fixture scope must still be open');
      assert.equal(args.length, 1, 'only single-document fixture creates are supported');
      assert.ok(args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]));
      validate(args[0]);
      assert.equal(args[0]._id, undefined, 'fixture creates must not reuse an existing ID');
    });
    const document = new model(args[0]);
    const key = `${model.modelName}:${document._id}`;
    scope.attempted.set(key, String(document._id));
    // Register before invoking persistence; rejection does not prove server-side absence.
    const write = Promise.resolve().then(() => original.call(this, document)).then((created) => {
      assert.equal(String(created._id), String(document._id), 'persisted ID must match attempted ID');
      scope.confirmed.set(key, String(created._id));
      ids.push(created._id);
      capture(created);
      return created;
    });
    const observed = write.catch((error) => {
      if (!scope.confirmed.has(key)) {
        scope.ambiguous.set(key, String(document._id));
      }
      scope.failures.push(error);
      throw error;
    });
    // Observe immediately even if a production caller abandons another concurrent write.
    observed.catch(() => {});
    scope.pending.add(observed);
    return observed;
  };

  activeInstallation = scope;
  try {
    install(NotificationModel, 'create', creationWrapper(NotificationModel,
      records.createdNotificationIds, (payload) => {
        assert.ok(fixtureIds().includes(String(payload.userId)), 'notification recipient must be fixture-owned');
        assert.ok(records.createdEventIds.some((id) => String(id) === String(payload.metadata?.eventId)),
          'notification event must be fixture-owned');
      }, (created) => {
        assert.ok(fixtureIds().includes(String(created.userId)), 'persisted recipient must be fixture-owned');
        assert.ok(records.createdEventIds.some((id) => String(id) === String(created.metadata?.eventId)),
          'persisted notification must reference its fixture event');
      }));
    install(EventModel, 'create', creationWrapper(EventModel, records.createdEventIds, (payload) => {
      assert.ok(scope.organizerIds.has(String(payload.organizerId)), 'event organizer must be fixture-owned');
    }));
    install(UserModel, 'create', creationWrapper(UserModel, records.createdUserIds, () => {}, (created) => {
      if (created.role === 'ORGANIZER' || created.roles?.includes('ORGANIZER')) {
        scope.organizerIds.add(String(created._id));
      }
    }));
    install(UserModel, 'find', (original) => function (filter, ...args) {
      if (!ownsScope()) {
        return original.call(this, filter, ...args);
      }
      let ids;
      guard(() => { ids = fixtureIds(); });
      return original.call(this, { $and: [filter ?? {}, { _id: { $in: ids } }] }, ...args);
    });
    install(UserModel, 'findById', (original) => function (id, ...args) {
      if (ownsScope()) {
        guard(() => assert.ok(fixtureIds().includes(String(id)), 'recipient lookup must be fixture-owned'));
      }
      return original.call(this, id, ...args);
    });
    const token = Symbol('event-test-fixtures');
    scope.tokens.add(token);
    return await fixtureStorage.run({ scope, token }, () => operation(records));
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    await drainPendingWrites(scope);
    scope.open = false;
    for (const { model, method, descriptor, replacement } of snapshots.reverse()) {
      try {
        assert.equal(model[method], replacement, 'interception ownership changed');
        if (descriptor) {
          Object.defineProperty(model, method, descriptor);
        } else {
          assert.ok(delete model[method], 'inherited method must be restored');
        }
      } catch (error) {
        isolationBlocked = true;
        scope.failures.push(error);
      }
    }
    activeInstallation = undefined;
    if (scope.ambiguous.size || isolationBlocked) {
      isolationBlocked = true;
      scope.failures.push(new Error(
        `BLOCKED: cleanup withheld; ambiguous attempted IDs: ${[...scope.ambiguous.keys()].join(', ')}`
      ));
    } else {
      try {
        await finalizeCleanup(records);
      } catch (error) {
        scope.failures.push(error);
      }
    }
    if (scope.failures.length) {
      const failure = new AggregateError(scope.failures, 'Event test persistence/restoration/cleanup failed');
      if (testFailed) {
        console.error('Additional failures after the original test error:', failure);
      } else {
        throw failure;
      }
    }
  }
}

async function finalizeCleanup({ createdNotificationIds, createdEventIds, createdUserIds }) {
  const failures = [];
  for (const [model, ids, label] of [
    [NotificationModel, createdNotificationIds, 'Notification'],
    [EventModel, createdEventIds, 'Event'],
    [UserModel, createdUserIds, 'User'],
  ]) {
    try {
      failures.push(...await deleteTrackedIds({ model, ids, label }));
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, 'Exact fixture cleanup failed');
  }
}

test('create event notifies only users in the same selected state', { concurrency: false }, async () =>
  withIsolatedFixtures(async ({ createdUserIds }) => {
    const organizer = await UserModel.create({
      username: `org-create-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `org-create-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ORGANIZER',
      fullName: 'Organizer',
    });

    const assamUser = await UserModel.create({
      username: `assam-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `assam-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Assam User',
      location: {
        country: 'India',
        state: 'Assam',
        city: 'Guwahati',
        district: 'Kamrup',
        isSelected: true,
      },
    });

    const otherStateUser = await UserModel.create({
      username: `meghalaya-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `meghalaya-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Meghalaya User',
      location: {
        country: 'India',
        state: 'Meghalaya',
        city: 'Shillong',
        district: 'East Khasi Hills',
        isSelected: true,
      },
    });

    const event = await createEventService(String(organizer._id), {
      title: 'Assam Tech Fest',
      category: 'Technology',
      eventMode: 'Offline',
      state: 'Assam',
      city: 'Guwahati',
      district: 'Kamrup',
      location: 'Guwahati, Assam',
    });

    const eventNotifications = await NotificationModel.find({
      userId: { $in: createdUserIds.map((id) => String(id)) },
      'metadata.eventId': String(event._id),
    }).select('_id userId').lean();

    const assamNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(assamUser._id));
    const otherStateNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(otherStateUser._id));

    assert.equal(assamNotifications.length, 1, 'same-state user should receive the new event notification');
    assert.equal(otherStateNotifications.length, 0, 'different-state user should not receive the notification');
  })
);

test('create event does not notify users without selected state or admin users', { concurrency: false }, async () =>
  withIsolatedFixtures(async ({ createdUserIds }) => {
    const organizer = await UserModel.create({
      username: `org-admin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `org-admin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ORGANIZER',
      fullName: 'Organizer',
    });

    const adminUser = await UserModel.create({
      username: `admin-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `admin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ADMIN',
      fullName: 'Admin',
      location: {
        country: 'India',
        state: 'Assam',
        city: 'Guwahati',
        isSelected: true,
      },
    });

    const noStateUser = await UserModel.create({
      username: `nostate-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `nostate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'No State User',
      location: {
        country: 'India',
        state: 'India',
        city: 'All India',
        isSelected: false,
      },
    });

    const event = await createEventService(String(organizer._id), {
      title: 'Assam Create Admin Check',
      category: 'Technology',
      eventMode: 'Offline',
      state: 'Assam',
      city: 'Guwahati',
      location: 'Guwahati, Assam',
    });

    const eventNotifications = await NotificationModel.find({
      userId: { $in: createdUserIds.map((id) => String(id)) },
      'metadata.eventId': String(event._id),
    }).select('_id userId').lean();

    const adminNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(adminUser._id));
    const noStateNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(noStateUser._id));

    assert.equal(adminNotifications.length, 0, 'admin should never receive organizer event notifications');
    assert.equal(noStateNotifications.length, 0, 'user without selected state should not receive a state-targeted notification');
  })
);

test('update event with same state notifies the same state only once', { concurrency: false }, async () =>
  withIsolatedFixtures(async ({ createdUserIds }) => {
    const organizer = await UserModel.create({
      username: `org-update-same-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `org-update-same-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ORGANIZER',
      fullName: 'Organizer',
    });

    const event = await createEventService(String(organizer._id), {
      title: 'Same State Update Event',
      category: 'Technology',
      eventMode: 'Offline',
      state: 'Assam',
      city: 'Guwahati',
      location: 'Guwahati, Assam',
    });

    const assamUser = await UserModel.create({
      username: `assam-update-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `assam-update-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Assam Updater',
      location: {
        country: 'India',
        state: 'Assam',
        city: 'Guwahati',
        isSelected: true,
      },
    });

    await updateEventService(String(organizer._id), String(event._id), {
      title: 'Same State Update Event',
      description: 'Changed description',
      state: 'Assam',
    });

    const updatedNotifications = await NotificationModel.find({
      userId: { $in: createdUserIds.map((id) => String(id)) },
      'metadata.eventId': String(event._id),
    }).select('_id userId').lean();

    const notifications = updatedNotifications.filter((notification) => String(notification.userId) === String(assamUser._id));
    assert.equal(notifications.length, 1, 'same-state update should notify only once for the target user');

    await updateEventService(String(organizer._id), String(event._id), {
      title: 'Same State Update Event',
      description: 'Changed description',
      state: 'Assam',
    });

    const afterIdenticalNotifications = await NotificationModel.find({
      userId: { $in: createdUserIds.map((id) => String(id)) },
      'metadata.eventId': String(event._id),
    }).select('_id userId').lean();

    const afterIdentical = afterIdenticalNotifications.filter((notification) => String(notification.userId) === String(assamUser._id));
    assert.equal(afterIdentical.length, 1, 'saving identical values should not create another notification');
  })
);

test('update event notifies both old-state and new-state users without notifying other states', { concurrency: false }, async () =>
  withIsolatedFixtures(async ({ createdUserIds }) => {
    const organizer = await UserModel.create({
      username: `org-update-state-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `org-update-state-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ORGANIZER',
      fullName: 'Organizer',
    });

    const event = await createEventService(String(organizer._id), {
      title: 'State Move Event',
      category: 'Technology',
      eventMode: 'Offline',
      state: 'Assam',
      city: 'Guwahati',
      location: 'Guwahati, Assam',
    });

    const assamUser = await UserModel.create({
      username: `assam-old-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `assam-old-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Assam Old User',
      location: { country: 'India', state: 'Assam', city: 'Guwahati', isSelected: true },
    });

    const meghalayaUser = await UserModel.create({
      username: `meghalaya-new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `meghalaya-new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Meghalaya New User',
      location: { country: 'India', state: 'Meghalaya', city: 'Shillong', isSelected: true },
    });

    const nagalandUser = await UserModel.create({
      username: `nagaland-other-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `nagaland-other-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Nagaland Other User',
      location: { country: 'India', state: 'Nagaland', city: 'Kohima', isSelected: true },
    });

    await updateEventService(String(organizer._id), String(event._id), {
      title: 'State Move Event',
      state: 'Meghalaya',
      city: 'Shillong',
      location: 'Shillong, Meghalaya',
    });

    const eventNotifications = await NotificationModel.find({
      userId: { $in: createdUserIds.map((id) => String(id)) },
      'metadata.eventId': String(event._id),
    }).select('_id userId').lean();

    const assamNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(assamUser._id));
    const meghalayaNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(meghalayaUser._id));
    const nagalandNotifications = eventNotifications.filter((notification) => String(notification.userId) === String(nagalandUser._id));

    assert.equal(assamNotifications.length >= 1, true, 'old-state users should receive the state-update notification');
    assert.equal(meghalayaNotifications.length >= 1, true, 'new-state users should receive the new-state notification');
    assert.equal(nagalandNotifications.length, 0, 'other states should not receive any notification');
  })
);

test('saving identical values on an event with participationSteps does not create a new notification', { concurrency: false }, async () =>
  withIsolatedFixtures(async ({ createdUserIds }) => {
    const organizer = await UserModel.create({
      username: `org-steps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `org-steps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'ORGANIZER',
      fullName: 'Organizer',
    });

    const participationSteps = [
      { title: 'Register', text: 'Sign up online' },
      { title: 'Attend', text: 'Come to the venue' },
    ];

    const event = await createEventService(String(organizer._id), {
      title: 'Steps Event',
      category: 'Technology',
      eventMode: 'Offline',
      state: 'Assam',
      city: 'Guwahati',
      location: 'Guwahati, Assam',
      participationSteps,
    });

    const assamUser = await UserModel.create({
      username: `assam-steps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: `assam-steps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      password: 'Password123!',
      role: 'USER',
      fullName: 'Assam Steps User',
      location: { country: 'India', state: 'Assam', city: 'Guwahati', isSelected: true },
    });

    const countNotifications = async () => {
      const notifications = await NotificationModel.find({
        userId: { $in: createdUserIds.map((id) => String(id)) },
        'metadata.eventId': String(event._id),
      }).select('_id userId').lean();

      return notifications.filter((notification) => String(notification.userId) === String(assamUser._id)).length;
    };

    await updateEventService(String(organizer._id), String(event._id), { participationSteps });
    assert.equal(await countNotifications(), 0, 'identical save should not notify');

    await updateEventService(String(organizer._id), String(event._id), {
      participationSteps: [{ title: 'Register', text: 'Sign up at the desk' }],
    });
    assert.equal(await countNotifications(), 1, 'changing a participation step should notify once');
  })
);
