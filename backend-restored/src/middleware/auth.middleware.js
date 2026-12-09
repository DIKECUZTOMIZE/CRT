import jwt from "jsonwebtoken";
import { StatusCodes } from "http-status-codes";

import config from "../config/config.js";
import * as sessionDao from "../dao/session.dao.js";
import { UnauthorizedError } from "../shared/error/unAuthorize.error.js";

const normalizeRoles = (value) => {
    const entries = Array.isArray(value) ? value : [value];
    const normalized = entries
        .map((entry) => String(entry ?? "").trim().toUpperCase())
        .filter(Boolean)
        .filter((entry) => ["USER", "ORGANIZER", "ADMIN"].includes(entry));

    return [...new Set(normalized)];
};

const getCookieValue = (req, cookieName) => {
    if (req.cookies?.[cookieName]) {
        return req.cookies[cookieName];
    }

    const rawCookieHeader = String(req.headers?.cookie || "");
    if (!rawCookieHeader) {
        return null;
    }

    const match = rawCookieHeader.match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`));
    return match ? decodeURIComponent(match[1]) : null;
};

const getRequestPath = (req) =>
    String(req.originalUrl || req.path || req.url || "").toLowerCase();

const isCurrentUserRequest = (req) =>
    /^\/api\/auth\/current-user\/?(?:\?.*)?$/.test(getRequestPath(req));

const getCurrentUserPortalRole = (req) => {
    if (!isCurrentUserRequest(req)) return null;

    const rawPortal = req.query?.portal ?? req.headers?.["x-portal"];
    if (rawPortal == null || String(rawPortal).trim() === "") return null;

    const portal = String(rawPortal).trim().toUpperCase();
    return ["USER", "ORGANIZER", "ADMIN"].includes(portal)
        ? portal
        : "INVALID";
};

const isCurrentUserWithoutRoleContext = (req) =>
    !getCurrentUserPortalRole(req) &&
    !req.headers?.origin &&
    !req.headers?.referer &&
    isCurrentUserRequest(req);

const getSingleRoleCookieSelection = (req) => {
    const cookieOptions = [
        { name: "userAccessToken", role: "USER" },
        { name: "organizerAccessToken", role: "ORGANIZER" },
        { name: "adminAccessToken", role: "ADMIN" },
    ].filter(({ name }) => getCookieValue(req, name));

    if (cookieOptions.length !== 1) {
        return null;
    }

    const [{ name, role }] = cookieOptions;
    return { token: getCookieValue(req, name), role };
};

const getExpectedRoleFromRequest = (req) => {
    const currentUserPortalRole = getCurrentUserPortalRole(req);
    if (currentUserPortalRole) return currentUserPortalRole;
    const origin = String(req.headers?.origin || req.headers?.referer || "").toLowerCase();
    const requestPath = String(req.originalUrl || req.path || req.url || "").toLowerCase();

    if (/\/organizer-handoff\/?(?:\?.*)?$/.test(requestPath)) {
        return "USER";
    }
    if (/\/admin(?:\/|$)|5174|admin/i.test(requestPath) || /\/admin(?:\/|$)|5174|admin/i.test(origin)) {
        return "ADMIN";
    }

    if (/\/organizer(?:\/|$)|5175|organizer/i.test(requestPath) || /\/organizer(?:\/|$)|5175|organizer/i.test(origin)) {
        return "ORGANIZER";
    }

    if (isCurrentUserWithoutRoleContext(req)) {
        return null;
    }

    if (!origin && !requestPath) {
        return null;
    }

    return "USER";
};

const getRoleSpecificCookieToken = (req, expectedRole) => {
    if (!expectedRole) {
        const requestPath = String(req.originalUrl || req.path || "").toLowerCase();
        const hasAdminPath = /\/admin\b|\/api\/admin\b/i.test(requestPath);
        const hasOrganizerPath = /\/organizer\b|\/api\/events\b|\/api\/profile\b|\/api\/organizer\b/i.test(requestPath);

        const cookieOrder = hasAdminPath
            ? ["adminAccessToken", "organizerAccessToken", "userAccessToken"]
            : hasOrganizerPath
                ? ["organizerAccessToken", "userAccessToken", "adminAccessToken"]
                : ["userAccessToken", "organizerAccessToken", "adminAccessToken"];

        for (const cookieName of cookieOrder) {
            const token = getCookieValue(req, cookieName);
            if (token) return token;
        }
        return null;
    }

    const cookieName = expectedRole === "ADMIN"
        ? "adminAccessToken"
        : expectedRole === "ORGANIZER"
            ? "organizerAccessToken"
            : "userAccessToken";

    return getCookieValue(req, cookieName);
};

const getUserRoles = (payload) => {
    if (!payload || typeof payload !== "object") {
        return [];
    }

    return [...new Set([
        ...normalizeRoles(payload.roles),
        ...normalizeRoles(payload.role),
    ])];
};

export const createAuthMiddleware = ({
    getSessionByUserId = sessionDao.getSessionByUserId,
} = {}) => async (req, res, next) => {
    try {
        const bearerToken = req.headers.authorization?.startsWith("Bearer ")
            ? req.headers.authorization.split(" ")[1]
            : null;
        const expectedRole = getExpectedRoleFromRequest(req);
        const currentUserWithoutRoleContext = isCurrentUserWithoutRoleContext(req);
        const cookieSelection = currentUserWithoutRoleContext
            ? getSingleRoleCookieSelection(req)
            : null;
        const roleSpecificToken = cookieSelection?.token || getRoleSpecificCookieToken(req, expectedRole);
        const token = bearerToken || roleSpecificToken || null;

        if (!token || (currentUserWithoutRoleContext && !cookieSelection)) {
            throw new UnauthorizedError(
                "Authentication required",
                StatusCodes.UNAUTHORIZED
            );
        }

        const payload = jwt.verify(
            token,
            config.auth.accessTokenSecret
        );

        const normalizedRoles = getUserRoles(payload);
        const authorizationRole = expectedRole ||
            (currentUserWithoutRoleContext ? cookieSelection.role : null);

        if (authorizationRole && !normalizedRoles.includes(authorizationRole)) {
            throw new UnauthorizedError("Role mismatch for this app");
        }

        const sessionRole = authorizationRole ||
            String(payload.role || normalizedRoles[0] || "").trim().toUpperCase();
        const roleKey = sessionRole.toLowerCase();

        if (!payload.sid || !payload.sub || !["user", "organizer", "admin"].includes(roleKey)) {
            throw new UnauthorizedError("Invalid access session");
        }

        const session = await getSessionByUserId(payload.sub);

        if (!session) {
            throw new UnauthorizedError("Session not found");
        }

        const activeSessionId =
            session.get?.(`sessionIds.${roleKey}`) ??
            session.sessionIds?.[roleKey];

        if (!activeSessionId || activeSessionId !== payload.sid) {
            throw new UnauthorizedError("Access session is no longer active");
        }

        req.user = {
            ...payload,
            roles: normalizedRoles,
            role: authorizationRole && normalizedRoles.includes(authorizationRole)
                ? authorizationRole
                : payload.role || normalizedRoles[0] || "USER",
        };
        next();
    } catch (error) {
        if (error instanceof UnauthorizedError) {
            return next(error);
        }

        if (error.name === "TokenExpiredError") {
            return next(
                new UnauthorizedError("Access token expired")
            );
        }

        if (error.name === "JsonWebTokenError") {
            return next(
                new UnauthorizedError("Invalid access token")
            );
        }

        if (error.name === "NotBeforeError") {
            return next(
                new UnauthorizedError("Access token is not active")
            );
        }

        return next(error);
    }
};

export const authMiddleware = createAuthMiddleware();

export const requireRole = (...roles) => (req, res, next) => {
    const allowedRoles = roles.map((role) => String(role).trim().toUpperCase());
    const userRoles = getUserRoles(req.user);

    if (!allowedRoles.some((role) => userRoles.includes(role))) {
        return next(
            new UnauthorizedError("You do not have permission for this action")
        );
    }

    return next();
};