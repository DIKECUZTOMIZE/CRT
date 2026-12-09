import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/auth.api.js", () => ({
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  registerOrganizer: vi.fn(),
  registerUser: vi.fn(),
}));

vi.mock("../../../app/config/socket.js", () => ({
  connectSocketIfAuthenticated: vi.fn(),
  disconnectSocket: vi.fn(),
  socket: {
    connected: false,
    disconnect: vi.fn(),
  },
}));

import authReducer, { logoutUser } from "./auth.slice.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("User portal logout isolation", () => {
  it("resets only User Redux state and does not clear browser cookies or Admin session storage", () => {
    const cookieWrites = vi.fn();
    const sessionStorageRemove = vi.fn();
    const documentStub = {};
    Object.defineProperty(documentStub, "cookie", {
      configurable: true,
      set: cookieWrites,
    });

    vi.stubGlobal("document", documentStub);
    vi.stubGlobal("window", {
      sessionStorage: {
        removeItem: sessionStorageRemove,
      },
    });

    const state = authReducer(
      {
        user: { id: "user-1", roles: ["USER", "ORGANIZER"] },
        status: "authenticated",
        error: null,
      },
      logoutUser.fulfilled(undefined, "logout-request")
    );

    expect(state).toEqual({
      user: null,
      status: "unauthenticated",
      error: null,
    });
    expect(cookieWrites).not.toHaveBeenCalled();
    expect(sessionStorageRemove).not.toHaveBeenCalled();
  });
});
