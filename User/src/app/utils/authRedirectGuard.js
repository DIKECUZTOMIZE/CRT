export const DEFAULT_SAFE_REDIRECT_PATH = "/profile";

export const getTrustedRedirectOrigins = ({ currentOrigin, portalUrls = [] } = {}) => {
  const trustedOrigins = new Set();

  if (typeof currentOrigin === "string") {
    const trimmedCurrentOrigin = currentOrigin.trim();
    if (trimmedCurrentOrigin) {
      try {
        trustedOrigins.add(new URL(trimmedCurrentOrigin).origin);
      } catch {
        // Ignore invalid current origins.
      }
    }
  }

  for (const portalUrl of portalUrls) {
    if (typeof portalUrl !== "string") {
      continue;
    }

    const trimmedPortalUrl = portalUrl.trim();
    if (!trimmedPortalUrl) {
      continue;
    }

    try {
      trustedOrigins.add(new URL(trimmedPortalUrl).origin);
    } catch {
      // Ignore invalid portal URLs.
    }
  }

  return trustedOrigins;
};

export const resolveSafeRedirectTarget = (target, { currentOrigin, trustedOrigins = new Set() } = {}) => {
  if (typeof target !== "string") {
    return null;
  }

  const candidate = target.trim();
  if (!candidate) {
    return null;
  }

  if (candidate.startsWith("/")) {
    if (candidate.startsWith("//")) {
      return null;
    }

    return candidate;
  }

  const normalizedTrustedOrigins = trustedOrigins instanceof Set
    ? trustedOrigins
    : new Set(Array.isArray(trustedOrigins) ? trustedOrigins : []);

  if (typeof currentOrigin === "string") {
    const trimmedCurrentOrigin = currentOrigin.trim();
    if (trimmedCurrentOrigin) {
      try {
        normalizedTrustedOrigins.add(new URL(trimmedCurrentOrigin).origin);
      } catch {
        // Ignore invalid current origin values.
      }
    }
  }

  try {
    const parsedUrl = new URL(candidate);
    if (normalizedTrustedOrigins.has(parsedUrl.origin)) {
      return parsedUrl.href;
    }
  } catch {
    // Reject malformed or untrusted URLs.
  }

  return null;
};
