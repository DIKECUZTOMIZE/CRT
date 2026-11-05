import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sourcePath = path.join(__dirname, 'useCreateEventForm.jsx');
const source = fs.readFileSync(sourcePath, 'utf8');
const blockStart = source.indexOf('const collectErrorFieldNames = (errorTree, parentPath = []) => {');
const blockEnd = source.indexOf('const sanitizeEventPayload = (formData) => {');
const extracted = source.slice(blockStart, blockEnd);
const runtime = new Function(
  `${extracted}; return { getFirstInvalidFieldName, getSectionKeyForField };`
)();
const { getFirstInvalidFieldName, getSectionKeyForField } = runtime;

test('first invalid field detection resolves the first error in source order', () => {
  const firstError = getFirstInvalidFieldName({
    title: { type: 'required', message: 'Event title is required' },
    eventDate: { type: 'required', message: 'Date is required' },
  });

  assert.equal(firstError, 'title');
});

test('basic information validation maps to the basic information section', () => {
  assert.equal(getSectionKeyForField('eventDate'), 'basic-information');
  assert.equal(getSectionKeyForField('title'), 'basic-information');
});

test('participation and prize validations map to their respective sections', () => {
  assert.equal(getSectionKeyForField('participationMode'), 'participation-format');
  assert.equal(getSectionKeyForField('prizes.0.category'), 'prizes-rewards');
  assert.equal(getSectionKeyForField('organizerContact.whatsapp'), 'organizer-contact-details');
});

test('multiple section errors still return the first invalid field name', () => {
  const firstError = getFirstInvalidFieldName({
    participationMode: { type: 'required', message: 'Please select a format' },
    prizes: { 0: { category: { type: 'required', message: 'Category is required' } } },
    organizerContact: { whatsapp: { type: 'required', message: 'Official WhatsApp number is required' } },
  });

  assert.equal(firstError, 'participationMode');
  assert.equal(getSectionKeyForField(firstError), 'participation-format');
});
