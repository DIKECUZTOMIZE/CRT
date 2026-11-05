import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { io as Client } from 'socket.io-client';

import setupSocket from './socket.server.js';
import { generateAccessToken } from '../shared/utils/token.js';

const closeHttpServer = async (server) => {
  if (!server || !server.listening) {
    return;
  }

  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
};

test('anonymous clients can connect without auth and public pages do not get rejected', async () => {
  let httpServer;
  let io;
  let anonymousClient;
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

    anonymousClient.emit('user:join', { userId: 'public-user' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(io.sockets.adapter.rooms.has('user:public-user'), false);

  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const step of [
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
      () => closeHttpServer(httpServer),
    ]) {
      try {
        await step();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Anonymous socket test cleanup failed');
      if (testFailed) {
        console.error('Socket cleanup failed after the original test error:', cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
});

test('authenticated clients still join only their trusted room', async () => {
  let httpServer;
  let io;
  let client;
  let testFailed = false;

  try {
    httpServer = createServer();
    io = setupSocket(httpServer);
    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;
    const authToken = generateAccessToken('room-user', 'USER', ['USER']);

    client = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 2000,
      auth: { token: authToken },
    });

    await once(client, 'connect');
    client.emit('user:join', { userId: 'room-user' });
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.ok(io.sockets.adapter.rooms.has('user:room-user'));
    client.emit('user:join', { userId: 'other-user' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(io.sockets.adapter.rooms.has('user:other-user'), false);

  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const step of [
      () => client?.disconnect(),
      () => client?.close(),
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
      () => closeHttpServer(httpServer),
    ]) {
      try {
        await step();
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
