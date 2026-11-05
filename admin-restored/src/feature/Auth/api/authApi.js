import { normalizeAuthResponse } from "./responseUtils.js";
import { API_BASE_URL } from "../../../app/config/apiBase.js";
import { apiClient, API_ENDPOINTS } from "../../../app/config/axios.js";

const jsonFetch = async (url, options = {}) => {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data?.message || "Request failed");
    error.status = response.status;
    throw error;
  }

  return data;
};

export const loginAdmin = async (payload) => {
  const data = await jsonFetch(`${API_BASE_URL}/api/auth/login`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  return normalizeAuthResponse(data);
};

export const logoutAdmin = async () => jsonFetch(`${API_BASE_URL}/api/auth/logout`, {
  method: "POST",
});

export const getCurrentAdmin = async ({ skipAuthRefresh = false } = {}) => {
  const { data } = await apiClient.get(API_ENDPOINTS.currentUser, {
    skipAuthRefresh,
    headers: { Accept: "application/json" },
  });

  return data?.data?.user || data?.user || null;
};

export const requestPasswordReset = async (payload) => {
  const data = await jsonFetch(`${API_BASE_URL}/api/auth/password-reset/request`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  return normalizeAuthResponse(data);
};

export const resetPasswordWithOtp = async (payload) => {
  const data = await jsonFetch(`${API_BASE_URL}/api/auth/password-reset/confirm`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  return normalizeAuthResponse(data);
};
