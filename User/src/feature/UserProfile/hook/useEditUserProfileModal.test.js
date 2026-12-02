import React from "react";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { test, vi } from "vitest";

const { uploadUserAvatar } = vi.hoisted(() => ({
  uploadUserAvatar: vi.fn(),
}));

vi.mock("../api/userProfile.api.js", () => ({
  uploadUserAvatar,
}));

import { useEditUserProfileModal } from "./useEditUserProfileModal.js";

const renderModalHook = (props) => {
  let hook;

  function Probe() {
    hook = useEditUserProfileModal(props);
    return null;
  }

  renderToStaticMarkup(React.createElement(Probe));
  return hook;
};

test("provides an isCurrent callback and invalidates it when the modal closes", async () => {
  let resolveSave;
  let saveContext;
  const onSave = vi.fn((_formData, context) => {
    saveContext = context;
    return new Promise((resolve) => {
      resolveSave = resolve;
    });
  });
  const onClose = vi.fn();
  const hook = renderModalHook({
    isOpen: true,
    profile: {
      personal: {
        fullName: "CRT User",
        email: "user@example.com",
      },
    },
    onSave,
    onClose,
  });

  const submitPromise = hook.handleSubmit({ preventDefault: vi.fn() });

  assert.equal(onSave.mock.calls.length, 1);
  assert.equal(typeof saveContext.isCurrent, "function");
  assert.equal(saveContext.isCurrent(), true);

  hook.handleClose();

  assert.equal(saveContext.isCurrent(), false);
  assert.equal(onClose.mock.calls.length, 1);

  resolveSave();
  await submitPromise;

  assert.equal(onClose.mock.calls.length, 1);
});
