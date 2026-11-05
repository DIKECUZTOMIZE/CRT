import { isAdminUser } from "../../../utils/adminAuth.js";

const getErrorStatus = (error) => Number(error?.status || error?.response?.status) || 0;

export const getAdminAuthErrorMessage = (error) => {
  const status = getErrorStatus(error);
  const detail = error?.message || "Please try again.";

  if (status === 401) return "Authentication failed (401). Please sign in again.";
  if (status === 403) return "This account is not authorized to access the Admin portal (403).";
  if (status === 429) return "Too many requests (429). Please wait before trying again.";
  if (status >= 500) return `The authentication service is unavailable (${status}). ${detail}`;
  if (status > 0) return `Authentication request failed (${status}). ${detail}`;
  return `Unable to reach the authentication service. ${detail}`;
};

const createAuthError = (status, message) => Object.assign(new Error(message), { status });

export const createAdminAuthStore = (api, isAdmin = isAdminUser) => {
  let state = {
    user: null,
    loading: true,
    error: "",
    status: "loading",
  };
  let bootstrapComplete = false;
  let bootstrapRequest = null;
  let currentUserRequest = null;
  let loginRequest = null;
  let logoutRequest = null;
  let authRevision = 0;
  const listeners = new Set();

  const publish = (nextState) => {
    state = nextState;
    listeners.forEach((listener) => listener());
  };

  const setUnauthenticated = ({ error = "", status = "unauthenticated", loading = false } = {}) => {
    publish({ user: null, loading, error, status });
  };

  const setError = (error) => {
    publish({ ...state, error: error || "" });
  };

  const requestCurrentUser = () => {
    if (!currentUserRequest) {
      currentUserRequest = Promise.resolve()
        .then(() => api.getCurrentAdmin())
        .finally(() => {
          currentUserRequest = null;
        });
    }

    return currentUserRequest;
  };

  const verifyAdmin = async () => {
    const user = await requestCurrentUser();
    if (!user) {
      throw createAuthError(401, "The current session could not be verified.");
    }
    if (!isAdmin(user)) {
      throw createAuthError(403, "The current account does not have the Admin role.");
    }
    return user;
  };

  const bootstrap = () => {
    if (bootstrapComplete) return Promise.resolve(state);
    if (bootstrapRequest) return bootstrapRequest;

    const revision = authRevision;
    publish({ user: null, loading: true, error: "", status: "loading" });

    const request = (async () => {
      try {
        const user = await verifyAdmin();
        if (revision === authRevision) {
          publish({ user, loading: false, error: "", status: "authenticated" });
        }
      } catch (error) {
        if (revision === authRevision) {
          const status = getErrorStatus(error);
          setUnauthenticated({
            error: status === 401 ? "" : getAdminAuthErrorMessage(error),
            status: status === 403 ? "forbidden" : "unauthenticated",
          });
        }
      } finally {
        if (revision === authRevision) bootstrapComplete = true;
      }

      return state;
    })();

    const trackedRequest = request.finally(() => {
      if (bootstrapRequest === trackedRequest) bootstrapRequest = null;
    });
    bootstrapRequest = trackedRequest;

    return bootstrapRequest;
  };

  const refreshUser = async ({ skipAuthRefresh = false } = {}) => {
    const revision = authRevision;
    publish({ ...state, loading: true, error: "" });

    try {
      const user = await api.getCurrentAdmin({ skipAuthRefresh });
      if (!user) throw createAuthError(401, "The current session could not be verified.");
      if (!isAdmin(user)) {
        throw createAuthError(403, "The current account does not have the Admin role.");
      }
      if (revision === authRevision) {
        bootstrapComplete = true;
        publish({ user, loading: false, error: "", status: "authenticated" });
      }
      return user;
    } catch (error) {
      if (revision === authRevision) {
        const status = getErrorStatus(error);
        setUnauthenticated({
          error: getAdminAuthErrorMessage(error),
          status: status === 403 ? "forbidden" : "unauthenticated",
        });
      }
      throw error;
    }
  };

  const login = (form) => {
    if (loginRequest) return loginRequest;

    loginRequest = (async () => {
      if (bootstrapRequest) await bootstrapRequest;
      const revision = ++authRevision;
      bootstrapComplete = true;
      publish({ user: null, loading: true, error: "", status: "loading" });

      try {
        await api.loginAdmin(form);
        const user = await verifyAdmin();
        if (revision !== authRevision) return null;
        publish({ user, loading: false, error: "", status: "authenticated" });
        return user;
      } catch (error) {
        const message = getAdminAuthErrorMessage(error);
        if (revision === authRevision) {
          setUnauthenticated({
            error: message,
            status: getErrorStatus(error) === 403 ? "forbidden" : "unauthenticated",
          });
        }
        throw Object.assign(new Error(message), { status: getErrorStatus(error), cause: error });
      } finally {
        loginRequest = null;
      }
    })();

    return loginRequest;
  };

  const logout = () => {
    if (logoutRequest) return logoutRequest;

    ++authRevision;
    bootstrapComplete = true;
    setUnauthenticated();

    logoutRequest = (async () => {
      try {
        await api.logoutAdmin();
        return { serverInvalidated: true, error: "" };
      } catch (error) {
        return {
          serverInvalidated: false,
          error: `Server-side session invalidation could not be confirmed. ${getAdminAuthErrorMessage(error)}`,
        };
      } finally {
        setUnauthenticated();
      }
    })().finally(() => {
      logoutRequest = null;
    });

    return logoutRequest;
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    bootstrap,
    login,
    logout,
    refreshUser,
    setError,
  };
};
