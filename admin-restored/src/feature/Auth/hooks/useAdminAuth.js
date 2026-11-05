import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";

import { getCurrentAdmin, loginAdmin, logoutAdmin } from "../api/authApi.js";
import { createAdminAuthStore } from "../state/adminAuthStore.js";

const AdminAuthContext = createContext(null);
const adminAuthStore = createAdminAuthStore({ getCurrentAdmin, loginAdmin, logoutAdmin });

export const AdminAuthProvider = ({ children }) => {
  useEffect(() => {
    void adminAuthStore.bootstrap();
  }, []);

  return createElement(AdminAuthContext.Provider, { value: adminAuthStore }, children);
};

export const useAdminAuth = ({ skipRefresh = false } = {}) => {
  const store = useContext(AdminAuthContext);
  if (!store) {
    throw new Error("useAdminAuth must be used within AdminAuthProvider.");
  }

  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  return {
    ...state,
    setError: store.setError,
    login: store.login,
    logout: store.logout,
    refreshUser: (options = {}) => store.refreshUser({
      skipAuthRefresh: options.skipAuthRefresh ?? skipRefresh,
    }),
  };
};
