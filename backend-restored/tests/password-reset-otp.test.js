import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPasswordResetOtp,
  verifyPasswordResetOtp,
  isPasswordResetEmailConfigured,
  resetPasswordWithOtpService,
} from '../src/module/auth/auth.service.js';
import * as userDao from '../src/dao/user.dao.js';
import * as sessionDao from '../src/dao/session.dao.js';
import { passwordResetConfirmSchema } from '../src/schema/auth.schema.js';
import { getOtpCountdown } from '../../User/src/shared/utils/passwordResetTimer.js';
import authRouter from '../src/module/auth/auth.routes.js';

test('getOtpCountdown formats expiry while the OTP is still valid and marks expired state after timeout', () => {
  const validState = getOtpCountdown(Date.now() + 65000);
  assert.equal(validState.isExpired, false);
  assert.equal(validState.text.includes('01:'), true);

  const expiredState = getOtpCountdown(Date.now() - 1000);
  assert.equal(expiredState.isExpired, true);
  assert.equal(expiredState.text, 'OTP expired');
});

test('createPasswordResetOtp generates a valid 6 digit OTP and expiry window', () => {
  const result = createPasswordResetOtp('user@example.com');

  assert.ok(result, 'otp entry should be created');
  assert.match(String(result.otp), /^\d{6}$/);
  assert.ok(Number.isFinite(result.expiresAt));
  assert.ok(result.expiresAt > Date.now());
});

test('verifyPasswordResetOtp rejects expired or incorrect OTP values', () => {
  const valid = createPasswordResetOtp('user@example.com');

  assert.equal(verifyPasswordResetOtp('user@example.com', valid.otp).valid, true);
  assert.equal(verifyPasswordResetOtp('user@example.com', '000000').valid, false);

  const expired = {
    otp: '123456',
    expiresAt: Date.now() - 1000,
  };

  assert.equal(verifyPasswordResetOtp('user@example.com', '123456', expired).valid, false);
});

test('password reset confirm schema accepts numeric OTP values and normalizes email', () => {
  const result = passwordResetConfirmSchema.safeParse({
    body: {
      email: 'ADMIN@CRT.COM',
      otp: 123456,
      newPassword: 'Admin@123456',
    },
  });

  assert.equal(result.success, true);
  assert.deepEqual(result.data.body, {
    email: 'admin@crt.com',
    otp: '123456',
    newPassword: 'Admin@123456',
  });
});

test('resetPasswordWithOtpService rejects reusing the current password', async () => {
  const createdOtp = createPasswordResetOtp('user@example.com');

  await assert.rejects(
    () => resetPasswordWithOtpService({
      email: 'user@example.com',
      otp: createdOtp.otp,
      newPassword: 'OldPass@12345',
    }, {
      getUserByEmailOrUsername: async () => ({
        email: 'user@example.com',
        comparePassword: async (incomingPassword) => incomingPassword === 'OldPass@12345',
        save: async () => {},
      }),
      deleteSessionByUserId: async () => {},
    }),
    /New password must be different from your current password/
  );
});

test('password reset request returns the same generic response for registered and unknown emails', async () => {
  const { requestPasswordResetService } = await import('../src/module/auth/auth.service.js');
  const responses = [];
  let queuedEmail = null;
  let otpCreated = false;

  responses.push(await requestPasswordResetService('known@example.com', {
    findUserByEmailFn: async () => ({ email: 'known@example.com' }),
    createPasswordResetOtpFn: () => {
      otpCreated = true;
      return { otp: '123456', expiresAt: Date.now() + 5 * 60 * 1000 };
    },
    enqueuePasswordResetEmailFn: async (email) => {
      queuedEmail = email;
    },
  }));
  responses.push(await requestPasswordResetService('unknown@example.com', {
    findUserByEmailFn: async () => null,
    createPasswordResetOtpFn: () => {
      throw new Error('OTP generation must be skipped for unknown emails');
    },
    enqueuePasswordResetEmailFn: async () => {
      throw new Error('Email must not be queued for unknown emails');
    },
  }));

  const expectedResponse = {
    message: 'If an account exists for this email, you may receive password reset instructions.',
  };
  assert.deepEqual(responses, [expectedResponse, expectedResponse]);
  assert.equal(queuedEmail, 'known@example.com');
  assert.equal(otpCreated, true);
  assert.equal('otpSent' in responses[0], false);
  assert.equal('email' in responses[0], false);
});

test('password reset request returns the generic response after queue failure and SMTP fallback', async (t) => {
  const { requestPasswordResetService } = await import('../src/module/auth/auth.service.js');
  const queueLog = t.mock.method(console, 'warn', () => {});
  const queueCalls = [];
  const smtpCalls = [];

  const result = await requestPasswordResetService('known@example.com', {
    findUserByEmailFn: async () => ({ email: 'known@example.com' }),
    createPasswordResetOtpFn: () => ({ otp: '123456', expiresAt: Date.now() + 5 * 60 * 1000 }),
    enqueuePasswordResetEmailFn: async (...args) => {
      queueCalls.push(args);
      throw new Error('Queue unavailable');
    },
    sendPasswordResetEmailFn: async (...args) => {
      smtpCalls.push(args);
    },
  });

  assert.deepEqual(result, {
    message: 'If an account exists for this email, you may receive password reset instructions.',
  });
  assert.deepEqual(queueCalls, [['known@example.com', '123456']]);
  assert.deepEqual(smtpCalls, [['known@example.com', '123456']]);
  assert.equal(queueLog.mock.callCount(), 1);
});

test('password reset request returns the generic response and logs SMTP failure', async (t) => {
  const { requestPasswordResetService } = await import('../src/module/auth/auth.service.js');
  const queueLog = t.mock.method(console, 'warn', () => {});
  const smtpLog = t.mock.method(console, 'error', () => {});

  const result = await requestPasswordResetService('known@example.com', {
    findUserByEmailFn: async () => ({ email: 'known@example.com' }),
    createPasswordResetOtpFn: () => ({ otp: '123456', expiresAt: Date.now() + 5 * 60 * 1000 }),
    enqueuePasswordResetEmailFn: async () => {
      throw new Error('Queue unavailable');
    },
    sendPasswordResetEmailFn: async () => {
      throw new Error('SMTP unavailable');
    },
  });

  assert.deepEqual(result, {
    message: 'If an account exists for this email, you may receive password reset instructions.',
  });
  assert.equal(queueLog.mock.callCount(), 1);
  assert.equal(smtpLog.mock.callCount(), 1);
});

test('placeholder Gmail SMTP config is treated as unconfigured', () => {
  assert.equal(
    isPasswordResetEmailConfigured('smtp.gmail.com', 'your-email@gmail.com', 'your-16-digit-gmail-app-password'),
    false,
  );

  assert.equal(
    isPasswordResetEmailConfigured('smtp.gmail.com', 'realuser@gmail.com', 'abcdefghijklmnop'),
    true,
  );
});

test('auth router does not expose a registered-email listing endpoint', () => {
  const registeredEmailsRoute = authRouter.stack.find(({ route }) =>
    route?.path === '/password-reset/emails' && route.methods.get
  );

  assert.equal(registeredEmailsRoute, undefined);
});
