import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { io as Client } from 'socket.io-client';

import NotificationModel from '../src/model/notification.model.js';
import {
  createNotificationService,
  getUserNotificationsService,
  markAllNotificationsReadService,
  markNotificationReadService,
} from '../src/module/notification/notification.service.js';
import { matchesSelectedState } from '../../User/src/feature/Notification/utils/notificationStateMatcher.js';
import setupSocket from '../src/socket/socket.server.js';
import { generateAccessToken } from '../src/shared/utils/token.js';

const restoreReadyState = (previousDescriptor) => {
  if (previousDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', previousDescriptor);
    return;
  }

  delete mongoose.connection.readyState;
};

async function createTrackedNotification(ids, payload) {
  const originalCreate = NotificationModel.create;
  const previousDescriptor = Object.getOwnPropertyDescriptor(NotificationModel, 'create');
  let operationFailed = false;

  try {
    // Capture the persisted ID before service normalization or socket emission can throw.
    NotificationModel.create = async function (...args) {
      const created = await originalCreate.apply(this, args);
      ids.push(created._id);
      return created;
    };

    return await createNotificationService(payload);
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    try {
      if (previousDescriptor) {
        Object.defineProperty(NotificationModel, 'create', previousDescriptor);
      } else {
        delete NotificationModel.create;
      }
    } catch (restorationError) {
      if (!operationFailed) {
        throw restorationError;
      }
      console.error('Notification create interception restoration failed after the original error:', restorationError);
    }
  }
}

async function deleteTrackedNotificationIds(ids, testError) {
  const uniqueIds = [...new Set((ids ?? []).filter(Boolean).map((id) => String(id)))];
  const failures = [];

  for (const id of uniqueIds) {
    try {
      await NotificationModel.findByIdAndDelete(id);
    } catch (cleanupError) {
      failures.push({ id, message: cleanupError.message });
    }
  }

  if (!failures.length) {
    return;
  }

  if (testError) {
    try {
      if (Object.isExtensible(testError)) {
        testError.cleanupErrors = [
          ...(testError.cleanupErrors ?? []),
          { label: 'Notification', failures },
        ];
        return;
      }
    } catch (attachError) {
      console.error('Cleanup diagnostics attachment failed:', attachError);
    }

    console.error('Cleanup diagnostics not attached to the original error:', { label: 'Notification', failures });
    return;
  }

  throw new Error(
    failures.map(({ id, message }) => `Notification cleanup failed: ${id}: ${message}`).join('; ')
  );
}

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

test('state-based notification matcher includes real event metadata for selected state', () => {
  const notification = {
    metadata: {
      state: 'Assam',
      city: 'Guwahati',
      location: 'Guwahati, Assam',
    },
    title: 'New event is live',
    message: 'Notification Check Live is now live in Guwahati, Assam. Explore it now.',
  };

  assert.equal(matchesSelectedState(notification, 'Assam'), true);
  assert.equal(matchesSelectedState(notification, 'Guwahati'), true);
  assert.equal(matchesSelectedState(notification, 'India'), true);
});

test('notification service persists and marks user notifications as read', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdNotificationIds = [];
  let testError;

  try {
    const notification = await createTrackedNotification(createdNotificationIds, {
      userId,
      title: 'New event update',
      message: 'A competition near you has been updated.',
      type: 'event',
    });

    assert.ok(notification && notification._id, 'notification should be created');
    assert.equal(String(notification.userId), String(userId));

    const list = await getUserNotificationsService(userId, { limit: 10 });
    assert.ok(Array.isArray(list.notifications), 'notifications list should be returned');
    assert.ok(list.notifications.some((item) => String(item._id) === String(notification._id)));

    const result = await markAllNotificationsReadService(userId);
    assert.ok(result && typeof result.modifiedCount === 'number');
    assert.ok(result.modifiedCount >= 1, 'at least one notification should be updated');
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedNotificationIds(createdNotificationIds, testError);
  }
});

test('authenticated socket can connect and join only its trusted user room', async () => {
  let httpServer;
  let io;
  let client;
  let testFailed = false;

  try {
    httpServer = createServer();
    io = setupSocket(httpServer);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;
    const token = generateAccessToken('socket-user-123', 'USER', ['USER']);
    client = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token },
    });

    await once(client, 'connect');

    client.emit('user:join', { userId: 'socket-user-123' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.ok(io.sockets.adapter.rooms.has('user:socket-user-123'));

    client.emit('user:join', { userId: 'socket-user-999' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(io.sockets.adapter.rooms.has('user:socket-user-999'), false);
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    if (client) {
      try {
        client.disconnect();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        client.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (io) {
      try {
        const wasListening = Boolean(httpServer?.listening);
        await new Promise((resolve, reject) => {
          io.close((error) => {
            if (error && (wasListening || error.code !== 'ERR_SERVER_NOT_RUNNING')) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (httpServer?.listening) {
      try {
        await new Promise((resolve, reject) => {
          httpServer.close((error) => error ? reject(error) : resolve());
        });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Authenticated socket test cleanup failed');
      if (testFailed) {
        console.error('Socket cleanup failed after the original test error:', cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
});

test('organizer socket can connect from the organizer cookie and join its trusted room', async () => {
  let httpServer;
  let io;
  let client;
  let testFailed = false;

  try {
    httpServer = createServer();
    io = setupSocket(httpServer);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;
    const token = generateAccessToken('organizer-live-42', 'ORGANIZER', ['ORGANIZER']);
    client = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 2000,
      extraHeaders: {
        Cookie: `organizerAccessToken=${encodeURIComponent(token)}`,
      },
    });

    const [connectedEvent] = await Promise.race([
      once(client, 'connect').then(([value]) => ['connected', value]),
      once(client, 'connect_error').then(([error]) => ['error', error]),
    ]);
    assert.equal(connectedEvent, 'connected', 'organizer cookie token should authenticate the socket');

    client.emit('user:join', {});
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.ok(io.sockets.adapter.rooms.has('user:organizer-live-42'));
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    if (client) {
      try {
        client.disconnect();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        client.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (io) {
      try {
        const wasListening = Boolean(httpServer?.listening);
        await new Promise((resolve, reject) => {
          io.close((error) => {
            if (error && (wasListening || error.code !== 'ERR_SERVER_NOT_RUNNING')) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (httpServer?.listening) {
      try {
        await new Promise((resolve, reject) => {
          httpServer.close((error) => error ? reject(error) : resolve());
        });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Organizer socket test cleanup failed');
      if (testFailed) {
        console.error('Socket cleanup failed after the original test error:', cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
});

test('anonymous socket can connect, avoid user room join, and still receive broadcasts', async () => {
  let httpServer;
  let io;
  let anonymousClient = null;
  let authenticatedClient = null;
  let testFailed = false;

  try {
    httpServer = createServer();
    io = setupSocket(httpServer);
    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;

    anonymousClient = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 2000,
    });

    await once(anonymousClient, 'connect');
    assert.equal(anonymousClient.connected, true);
    anonymousClient.emit('user:join', { userId: 'anonymous-user' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(io.sockets.adapter.rooms.has('user:anonymous-user'), false);

    authenticatedClient = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 2000,
      auth: { token: generateAccessToken('room-user', 'USER', ['USER']) },
    });

    await once(authenticatedClient, 'connect');
    authenticatedClient.emit('user:join', {});

    await new Promise((resolve) => setTimeout(resolve, 100));

    const eventPromise = once(authenticatedClient, 'event:updated');
    const locationPromise = once(authenticatedClient, 'user:location-updated');

    io.emit('event:updated', { eventId: 'evt-1', status: 'updated' });
    io.emit('user:location-updated', { state: 'Tamil Nadu', city: 'Chennai' });

    const [eventPayload] = await eventPromise;
    const [locationPayload] = await locationPromise;

    assert.equal(eventPayload.eventId, 'evt-1');
    assert.equal(locationPayload.city, 'Chennai');
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const step of [
      () => authenticatedClient?.disconnect(),
      () => authenticatedClient?.close(),
      () => anonymousClient?.disconnect(),
      () => anonymousClient?.close(),
      async () => {
        if (!io) {
          return;
        }
        const wasListening = Boolean(httpServer?.listening);
        await new Promise((resolve, reject) => {
          io.close((error) => {
            if (error && (wasListening || error.code !== 'ERR_SERVER_NOT_RUNNING')) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      },
      async () => {
        if (httpServer?.listening) {
          await new Promise((resolve, reject) => {
            httpServer.close((error) => error ? reject(error) : resolve());
          });
        }
      },
    ]) {
      try {
        await step();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Notification broadcast test cleanup failed');
      if (testFailed) {
        console.error('Socket cleanup failed after the original test error:', cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
});

test('notifications are delivered only to the intended user and no unread count helpers remain', async () => {
  let httpServer;
  let io;
  const userAId = `user-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const userBId = `user-b-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const createdNotificationIds = [];
  let userAClient;
  let userBClient;
  let testFailed = false;

  try {
    httpServer = createServer();
    io = setupSocket(httpServer);
    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;

    userAClient = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token: generateAccessToken(userAId, 'USER', ['USER']) },
    });
    userBClient = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token: generateAccessToken(userBId, 'USER', ['USER']) },
    });

    await Promise.all([once(userAClient, 'connect'), once(userBClient, 'connect')]);
    userAClient.emit('user:join', {});
    userBClient.emit('user:join', {});

    await new Promise((resolve) => setTimeout(resolve, 150));

    const created = await createTrackedNotification(createdNotificationIds, {
      userId: userAId,
      title: 'Private event notice',
      message: 'Only user A should receive this.',
      type: 'system',
    });

    const userAEvent = await once(userAClient, 'notifications:updated');
    const userBEvent = await Promise.race([
      once(userBClient, 'notifications:updated').then(([value]) => value),
      new Promise((resolve) => setTimeout(() => resolve(null), 250)),
    ]);

    assert.ok(userAEvent[0]?.notification?._id === created._id || userAEvent[0]?.notification?.id === created.id);
    assert.equal(userBEvent, null, 'user B must not receive user A notifications');

    const serviceModule = await import('../src/module/notification/notification.service.js');
    assert.equal('getUnreadNotificationCountService' in serviceModule, false, 'unread-count helper must not exist');

    const list = await getUserNotificationsService(userAId, { limit: 10 });
    assert.equal(Object.prototype.hasOwnProperty.call(list, 'unreadCount'), false, 'notification list must not expose unread count');

    const notificationListFile = readFileSync(new URL('../../User/src/feature/Notification/components/NotificationList.jsx', import.meta.url), 'utf8');
    assert.equal(notificationListFile.includes('hasUnreadNotifications'), true, 'notification UI should keep the unread-dot state');
    assert.equal(notificationListFile.includes('unreadCount'), false, 'numeric unread count helper/badge must not be present');
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const step of [
      () => userBClient?.disconnect(),
      () => userBClient?.close(),
      () => userAClient?.disconnect(),
      () => userAClient?.close(),
      async () => {
        if (!io) {
          return;
        }
        const wasListening = Boolean(httpServer?.listening);
        await new Promise((resolve, reject) => {
          io.close((error) => {
            if (error && (wasListening || error.code !== 'ERR_SERVER_NOT_RUNNING')) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      },
      async () => {
        if (httpServer?.listening) {
          await new Promise((resolve, reject) => {
            httpServer.close((error) => error ? reject(error) : resolve());
          });
        }
      },
      () => deleteTrackedNotificationIds(createdNotificationIds),
    ]) {
      try {
        await step();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Notification delivery test cleanup failed');
      if (testFailed) {
        console.error('Cleanup failed after the original test error:', cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
});

test('notification service refuses to silently store notifications in memory in production', async () => {
  const userId = new mongoose.Types.ObjectId();
  const previousNodeEnvDescriptor = Object.getOwnPropertyDescriptor(process.env, 'NODE_ENV');
  const previousDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  const createdNotificationIds = [];
  let testError;

  try {
    process.env.NODE_ENV = 'production';
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      enumerable: true,
      get: () => 0,
    });

    await assert.rejects(
      () => createTrackedNotification(createdNotificationIds, {
        userId,
        title: 'Production-safe notification',
        message: 'This write must fail rather than fall back to memory.',
        type: 'system',
      }),
      /MongoDB.*required|notification.*persist|production/i
    );
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    const restorationErrors = [];
    try {
      if (previousNodeEnvDescriptor) {
        Object.defineProperty(process.env, 'NODE_ENV', previousNodeEnvDescriptor);
      } else {
        delete process.env.NODE_ENV;
      }
    } catch (error) {
      restorationErrors.push(error);
    }

    try {
      restoreReadyState(previousDescriptor);
    } catch (error) {
      restorationErrors.push(error);
    }

    const restorationError = restorationErrors.length
      ? new AggregateError(restorationErrors, 'Notification test state restoration failed')
      : undefined;
    if (restorationError && testError) {
      console.error('State restoration failed after the original test error:', restorationError);
    }

    await deleteTrackedNotificationIds(createdNotificationIds, testError || restorationError);
    if (restorationError && !testError) {
      throw restorationError;
    }
  }
});

test('user A sees only their notifications and user B cannot see them', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const createdNotificationIds = [];
  let testError;

  try {
    const ownedNotification = await createTrackedNotification(createdNotificationIds, {
      userId: userA,
      title: 'User A private notice',
      message: 'Only user A should see this notification.',
      type: 'system',
    });

    const userBNotification = await createTrackedNotification(createdNotificationIds, {
      userId: userB,
      title: 'User B private notice',
      message: 'User B should not see user A notifications.',
      type: 'system',
    });

    const userAList = await getUserNotificationsService(userA, { limit: 20 });
    const userBList = await getUserNotificationsService(userB, { limit: 20 });

    assert.ok(userAList.notifications.some((item) => String(item._id) === String(ownedNotification._id)));
    assert.equal(
      userBList.notifications.some((item) => String(item._id) === String(ownedNotification._id)),
      false,
      'user B must not receive user A notification rows'
    );
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedNotificationIds(createdNotificationIds, testError);
  }
});

test('user B cannot mark user A notification as read', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const createdNotificationIds = [];
  let testError;

  try {
    const notification = await createTrackedNotification(createdNotificationIds, {
      userId: userA,
      title: 'Protected notification',
      message: 'This one must stay owned by user A.',
      type: 'system',
    });

    const result = await markNotificationReadService(notification._id, userB);

    assert.equal(result.modifiedCount, 0, 'user B should not be able to mark user A notification as read');

    const stored = await NotificationModel.findById(notification._id).lean();
    assert.equal(Boolean(stored?.isRead), false, 'notification must remain unread after user B update attempt');
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedNotificationIds(createdNotificationIds, testError);
  }
});

test('user A read-all affects only their notifications', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const createdNotificationIds = [];
  let testError;

  try {
    const userANotification = await createTrackedNotification(createdNotificationIds, {
      userId: userA,
      title: 'A unread 1',
      message: 'User A notification should be marked read.',
      type: 'system',
    });

    const userBNotification = await createTrackedNotification(createdNotificationIds, {
      userId: userB,
      title: 'B unread 1',
      message: 'User B notification should remain unread.',
      type: 'system',
    });

    const result = await markAllNotificationsReadService(userA);

    assert.ok(result.modifiedCount >= 1, 'user A read-all should affect at least one notification');

    const userANotificationAfter = await NotificationModel.findById(userANotification._id).lean();
    const userBNotificationAfter = await NotificationModel.findById(userBNotification._id).lean();

    assert.equal(Boolean(userANotificationAfter?.isRead), true, 'user A notification should be marked read');
    assert.equal(Boolean(userBNotificationAfter?.isRead), false, 'user B notification must remain unread');
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    await deleteTrackedNotificationIds(createdNotificationIds, testError);
  }
});
