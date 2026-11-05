import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sourceFile = path.join(__dirname, 'ImageWithFallback.jsx');
const sourceText = fs.readFileSync(sourceFile, 'utf8');
const helperSource = sourceText
  .replace(/^import .*?;\r?\n/gm, '')
  .split('export const ImageWithFallback =')[0]
  .replace(/export const /g, 'const ')
  .replace(/import\.meta\.env/g, 'env');

const createNormalizeImageSource = (envOverrides = {}, windowOverrides = {}) => {
  const env = {
    VITE_API_URL: 'https://api.crtcompete.com',
    ...envOverrides,
  };

  const windowObject = {
    location: {
      hostname: 'localhost',
      origin: 'http://localhost:5173',
      ...windowOverrides.location,
    },
    ...windowOverrides,
  };

  const runtime = new Function(
    'env',
    'window',
    `${helperSource}; return { normalizeImageSource };`
  );

  return runtime(env, windowObject).normalizeImageSource;
};

test('accepts valid relative upload paths against the configured API host', () => {
  const normalizeImageSource = createNormalizeImageSource();

  assert.equal(normalizeImageSource('/uploads/test-banner.jpg'), 'https://api.crtcompete.com/uploads/test-banner.jpg');
  assert.equal(normalizeImageSource('uploads/test-banner.jpg'), 'https://api.crtcompete.com/uploads/test-banner.jpg');
});

test('accepts known production API URLs and Cloudinary secure URLs', () => {
  const normalizeImageSource = createNormalizeImageSource();

  assert.equal(
    normalizeImageSource('https://api.crtcompete.com/uploads/abc.jpg'),
    'https://api.crtcompete.com/uploads/abc.jpg'
  );

  assert.equal(
    normalizeImageSource('https://res.cloudinary.com/demo/image/upload/v123/test.jpg'),
    'https://res.cloudinary.com/demo/image/upload/v123/test.jpg'
  );
});

test('accepts localhost development URLs while preserving the existing local API port mapping', () => {
  const normalizeImageSource = createNormalizeImageSource(
    { VITE_API_URL: undefined },
    { location: { hostname: 'localhost', origin: 'http://localhost:5173' } }
  );

  assert.equal(normalizeImageSource('http://localhost:3000/uploads/demo.jpg'), 'http://localhost:3000/uploads/demo.jpg');
  assert.equal(normalizeImageSource('/uploads/demo.jpg'), 'http://localhost:3000/uploads/demo.jpg');
});

test('rejects lookalike hosts, malformed URLs, javascript: and other untrusted external URLs', () => {
  const normalizeImageSource = createNormalizeImageSource();

  assert.equal(normalizeImageSource('https://api.crtcompete.com.evil.example/path.jpg'), '');
  assert.equal(normalizeImageSource('https://evil.example/image.jpg'), '');
  assert.equal(normalizeImageSource('//evil.example/image.jpg'), '');
  assert.equal(normalizeImageSource('javascript:alert(1)'), '');
  assert.equal(normalizeImageSource('https://'), '');
});

test('keeps broken upload names blocked and leaves trusted relative uploads intact', () => {
  const normalizeImageSource = createNormalizeImageSource();

  assert.equal(normalizeImageSource('/uploads/banner_test.jpg'), '');
  assert.equal(normalizeImageSource('/uploads/valid-image.jpg'), 'https://api.crtcompete.com/uploads/valid-image.jpg');
});
