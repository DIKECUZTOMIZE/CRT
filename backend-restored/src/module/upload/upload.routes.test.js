import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.ACCESS_TOKEN_SECRET = "upload-route-test-access-secret-0123456789";
process.env.REFRESH_TOKEN_SECRET = "upload-route-test-refresh-secret-0123456789";
process.env.CLOUDINARY_CLOUD_NAME = "crt-upload-test";
process.env.CLOUDINARY_API_KEY = "crt-upload-test-key";
process.env.CLOUDINARY_API_SECRET = "crt-upload-test-secret";

const [
  { default: express },
  { v2: cloudinary },
  { default: jwt },
  { default: uploadRouter },
  { default: errorHandleMiddleware },
  { default: SessionModel },
  { default: config },
] = await Promise.all([
  import("express"),
  import("cloudinary"),
  import("jsonwebtoken"),
  import("./upload.routes.js"),
  import("../../middleware/errorHandle.middleware.js"),
  import("../../model/session.model.js"),
  import("../../config/config.js"),
]);

const sessionId = "upload-test-session";

const accessToken = jwt.sign(
  { sub: "upload-test-user", sid: sessionId, role: "USER", roles: ["USER"] },
  config.auth.accessTokenSecret
);

const startTestServer = async (t) => {
  t.mock.method(SessionModel, "findOne", async () => ({ sessionIds: { user: sessionId } }));
  const app = express();
  app.use(uploadRouter);
  app.use(errorHandleMiddleware);

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  }));

  return `http://127.0.0.1:${server.address().port}`;
};

const mockCloudinaryUploads = (t, upload) => {
  let callCount = 0;
  t.mock.method(cloudinary.uploader, "upload_stream", (options, callback) => {
    const uploadIndex = callCount;
    callCount += 1;
    return {
      end(buffer) {
        upload({ options, callback, buffer, uploadIndex });
      },
    };
  });

  return () => callCount;
};

const makeForm = (fieldName, files) => {
  const form = new FormData();
  for (const file of files) {
    form.append(
      fieldName,
      new Blob([file.contents], { type: file.type }),
      file.name
    );
  }
  return form;
};

const sendUpload = (baseUrl, path, form) => fetch(`${baseUrl}${path}`, {
  method: "POST",
  headers: { authorization: `Bearer ${accessToken}` },
  body: form,
});

const imageFile = (name = "image.png", contents = "image-data") => ({
  name,
  type: "image/png",
  contents,
});

test("file size limit returns HTTP 413", async (t) => {
  const baseUrl = await startTestServer(t);
  const uploadCount = mockCloudinaryUploads(t, () => {
    assert.fail("oversized input must not reach storage");
  });
  const response = await sendUpload(
    baseUrl,
    "/image",
    makeForm("image", [imageFile("large.png", Buffer.alloc(5 * 1024 * 1024 + 1))])
  );

  assert.equal(response.status, 413);
  assert.equal(uploadCount(), 0);
});

test("too many image files returns HTTP 400", async (t) => {
  const baseUrl = await startTestServer(t);
  mockCloudinaryUploads(t, () => {
    assert.fail("too many files must not reach storage");
  });
  const files = Array.from({ length: 11 }, (_, index) =>
    imageFile(`image-${index}.png`)
  );
  const response = await sendUpload(baseUrl, "/images", makeForm("images", files));

  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, "Invalid image upload");
});

test("invalid image type returns HTTP 400", async (t) => {
  const baseUrl = await startTestServer(t);
  mockCloudinaryUploads(t, () => {
    assert.fail("invalid image type must not reach storage");
  });
  const response = await sendUpload(
    baseUrl,
    "/image",
    makeForm("image", [{ name: "document.txt", type: "text/plain", contents: "text" }])
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, "Invalid image upload");
});

test("missing single image returns HTTP 400", async (t) => {
  const baseUrl = await startTestServer(t);
  mockCloudinaryUploads(t, () => {
    assert.fail("missing image must not reach storage");
  });
  const response = await sendUpload(baseUrl, "/image", makeForm("other", []));

  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, "Image is required");
});

test("unexpected storage errors are forwarded without leaking details in production", async (t) => {
  const baseUrl = await startTestServer(t);
  mockCloudinaryUploads(t, ({ callback }) => {
    callback(new Error("private storage diagnostic"));
  });
  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";

  try {
    const response = await sendUpload(
      baseUrl,
      "/image",
      makeForm("image", [imageFile()])
    );
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.equal(body.message, "Internal server error");
    assert.doesNotMatch(JSON.stringify(body), /private storage diagnostic/);
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
  }
});

test("single image upload preserves its success response", async (t) => {
  const baseUrl = await startTestServer(t);
  const expectedUrl = "https://images.example.test/single.png";
  const uploadCount = mockCloudinaryUploads(t, ({ callback, buffer, options }) => {
    assert.equal(buffer.toString(), "image-data");
    assert.deepEqual(options, { folder: "crt-uploads", resource_type: "image" });
    callback(null, { secure_url: expectedUrl });
  });
  const response = await sendUpload(
    baseUrl,
    "/image",
    makeForm("image", [imageFile()])
  );

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { url: expectedUrl });
  assert.equal(uploadCount(), 1);
});

test("multiple image upload preserves its success response", async (t) => {
  const baseUrl = await startTestServer(t);
  const expectedUrls = [
    "https://images.example.test/first.png",
    "https://images.example.test/second.png",
  ];
  const uploadCount = mockCloudinaryUploads(t, ({ callback, uploadIndex }) => {
    callback(null, { secure_url: expectedUrls[uploadIndex] });
  });
  const response = await sendUpload(
    baseUrl,
    "/images",
    makeForm("images", [imageFile("first.png"), imageFile("second.png")])
  );

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { urls: expectedUrls });
  assert.equal(uploadCount(), 2);
});
