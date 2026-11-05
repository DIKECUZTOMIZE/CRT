import { useState } from "react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router";

import {
  loginUser,
  logoutUser,
  registerOrganizerAccount,
  registerUserAccount,
} from "../state/auth.slice.js";
import {
  DEFAULT_SAFE_REDIRECT_PATH,
  getTrustedRedirectOrigins,
  resolveSafeRedirectTarget,
} from "../../../app/utils/authRedirectGuard.js";
import { getPortalBaseUrl, hasRoleAccess } from "../../../app/utils/roleUtils.js";

const getTrustedRedirectOriginsForBrowser = () => {
  const currentOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const portalUrls = ["ADMIN", "ORGANIZER"]
    .map((portal) => {
      try {
        return getPortalBaseUrl(portal);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  return getTrustedRedirectOrigins({ currentOrigin, portalUrls });
};

export const useAuthForm = (mode, redirectPath, allowedRoles) => {
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async (formData) => {
    setError("");
    setIsSubmitting(true);

    try {
      const action =
        mode === "user-register"
          ? registerUserAccount(formData)
          : mode === "organizer-register"
            ? registerOrganizerAccount(formData)
            : loginUser(formData);
      const user = await dispatch(action).unwrap();

      if (typeof window !== "undefined") {
        sessionStorage.removeItem("crt-admin-auth");
        sessionStorage.removeItem("crt-admin-user");
      }

      if (allowedRoles && Array.isArray(allowedRoles)) {
        if (!allowedRoles.some((role) => hasRoleAccess(user, role))) {
          await dispatch(logoutUser()).unwrap();
          throw new Error("Your account type is not authorized to log in here.");
        }
      }

      if (redirectPath) {
        const trustedOrigins = getTrustedRedirectOriginsForBrowser();
        const safeRedirectTarget = resolveSafeRedirectTarget(redirectPath, {
          currentOrigin: typeof window !== "undefined" ? window.location.origin : "",
          trustedOrigins,
        });

        if (!safeRedirectTarget) {
          navigate(DEFAULT_SAFE_REDIRECT_PATH, { replace: true });
          return;
        }

        if (mode === "login" && safeRedirectTarget === DEFAULT_SAFE_REDIRECT_PATH) {
          navigate(safeRedirectTarget, { replace: true });
          return;
        }

        if (typeof window !== "undefined" && /^https?:\/\//i.test(safeRedirectTarget)) {
          window.location.replace(safeRedirectTarget);
          return;
        }

        navigate(safeRedirectTarget, { replace: true });
      }
    } catch (requestError) {
      // Safely extract error message regardless of object or string payload
      const errorMessage =
        typeof requestError === "string"
          ? requestError
          : requestError?.message || requestError?.error || "Authentication failed. Please try again.";

      setError(errorMessage);
    } finally {
      setIsSubmitting(false);
    }
  };

  return { error, setError, isSubmitting, submit };
};