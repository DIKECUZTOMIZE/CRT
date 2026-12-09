import bcrypt from "bcryptjs";
import SessionModel, { SESSION_TTL_MS } from "../model/session.model.js";

const hashRefreshToken = async (refreshToken) => {
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(refreshToken, salt);
};

/**
 * Creates a new session for a user with the provided userId and refreshToken.
 * @param {Object} params - The parameters for creating a session.
 * @param {string} params.userId - The ID of the user for whom the session is being created.
 * @param {string} params.refreshToken - The refresh token associated with the session.
 * @returns {Promise<Object>} - The created session object.
 */
export const createSession = async ({ userId, refreshToken, portalRole = "USER", sessionId = null }) => {
    const roleKey = String(portalRole).trim().toLowerCase();
    if (!["user", "organizer", "admin"].includes(roleKey)) {
        throw new Error("Invalid session portal role");
    }

    const session = await SessionModel.create({
        userId,
        refreshToken,
        refreshTokens: { [roleKey]: refreshToken },
        sessionIds: sessionId ? { [roleKey]: sessionId } : {},
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    return session;
}

/**
 * Retrieves a session by the provided userId.
 * @param {string} userId - The ID of the user for whom to retrieve the session.
 * @returns {Promise<Object|null>} - The retrieved session object or null if not found.
 */
export const getSessionByUserId = async (userId) => {
    const session = await SessionModel.findOne({ userId });
    return session;
};



/**
 * update refresh token for a session by userId
 * @param {string} userId - The ID of the user for whom to update the session.
 * @param {string} params.refreshToken - The new refresh token associated with the session.
 * @returns {Promise<Object|null>} - The updated session object or null if not found.
 */
export const updateSessionByUserId = async (
    userId,
    {
        refreshToken,
        portalRole = "USER",
        sessionId = null,
        expectedRefreshToken = null,
    }
) => {
    const roleKey = String(portalRole).trim().toLowerCase();

    if (!["user", "organizer", "admin"].includes(roleKey)) {
        throw new Error("Invalid session portal role");
    }

    if (typeof refreshToken !== "string" || !refreshToken) {
        throw new Error("Refresh token is required");
    }

    const hashedRefreshToken = await hashRefreshToken(refreshToken);
    const portalTokenPath = `refreshTokens.${roleKey}`;
    const now = new Date();

    const setFields = {
        [portalTokenPath]: hashedRefreshToken,
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
        ...(sessionId ? { [`sessionIds.${roleKey}`]: sessionId } : {}),
    };

    // Refresh rotation uses compare-and-swap against the exact old token hash.
    if (expectedRefreshToken !== null) {
        if (typeof expectedRefreshToken !== "string" || !expectedRefreshToken) {
            throw new Error("Expected refresh token is invalid");
        }

        const currentSession = await SessionModel.findOne({ userId })
            .select({ refreshToken: 1, refreshTokens: 1, expiresAt: 1 })
            .lean();

        if (!currentSession || !currentSession.expiresAt ||
            currentSession.expiresAt <= now) {
            return null;
        }

        const portalHash = currentSession.refreshTokens?.[roleKey];
        const legacyHash = currentSession.refreshToken;

        let matchedHash;
        let matchedLegacy = false;

        if (portalHash) {
            if (!await bcrypt.compare(expectedRefreshToken, portalHash)) {
                return null;
            }
            matchedHash = portalHash;
        } else if (legacyHash &&
            await bcrypt.compare(expectedRefreshToken, legacyHash)) {
            matchedHash = legacyHash;
            matchedLegacy = true;
        } else {
            return null;
        }

        const filter = {
            userId,
            expiresAt: { $gt: now },
            ...(matchedLegacy
                ? {
                    refreshToken: matchedHash,
                    [portalTokenPath]: { $exists: false },
                }
                : {
                    [portalTokenPath]: matchedHash,
                }),
        };

        if (roleKey === "user") {
            setFields.refreshToken = hashedRefreshToken;
        }

        return SessionModel.findOneAndUpdate(
            filter,
            { $set: setFields },
            { new: true, upsert: false, runValidators: true }
        );
    }

    // Login/initial session path retains existing upsert behavior.
    const setOnInsert = {
        userId,
        ...(roleKey === "user" ? {} : { refreshToken: hashedRefreshToken }),
    };

    if (roleKey === "user") {
        setFields.refreshToken = hashedRefreshToken;
    }

    const update = { $set: setFields, $setOnInsert: setOnInsert };
    const options = {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
    };

    try {
        return await SessionModel.findOneAndUpdate({ userId }, update, options);
    } catch (error) {
        if (error?.code !== 11000) throw error;

        return SessionModel.findOneAndUpdate(
            { userId },
            { $set: setFields },
            { ...options, upsert: false }
        );
    }
};


/**
 * Deletes a session by the provided userId.
 * @param {string} userId - The ID of the user for whom to delete the session.
 * @returns {Promise<Object|null>} - The deleted session object or null if not found.
 */
export const deletePortalRefreshTokenByUserId = async (
    userId,
    portalRole = "USER",
    refreshToken
) => {
    const roleKey = String(portalRole).trim().toLowerCase();

    if (!["user", "organizer", "admin"].includes(roleKey)) {
        throw new Error("Invalid session portal role");
    }

    const session = await SessionModel.findOne({ userId })
        .select({ refreshToken: 1, refreshTokens: 1, sessionIds: 1 })
        .lean();

    if (!session) return null;

    const portalTokenPath = `refreshTokens.${roleKey}`;
    const sessionIdPath = `sessionIds.${roleKey}`;
    const portalHash = session.refreshTokens?.[roleKey];

    // Reject stale logout requests. Never remove a newer portal token.
    if (refreshToken) {
        const currentHash = portalHash || session.refreshToken;

        if (!currentHash) return null;

        const matches = await bcrypt.compare(refreshToken, currentHash);

        if (!matches) return null;
    }

    const legacyTokenMatches = Boolean(
        refreshToken &&
        session.refreshToken &&
        await bcrypt.compare(refreshToken, session.refreshToken)
    );

    // Match the exact portal token observed above.
    // Concurrent refreshes of this portal cannot be accidentally deleted.
    const filter = {
        userId,
        [portalTokenPath]: portalHash || { $in: [null] },
        ...(legacyTokenMatches ? { refreshToken: session.refreshToken } : {}),
    };

    const updateFields = {
        [portalTokenPath]: "$$REMOVE",
        [sessionIdPath]: "$$REMOVE",
        updatedAt: new Date(),
    };

    if (legacyTokenMatches) {
        // Select another portal's latest token atomically.
        const remainingPortalPaths = ["user", "organizer", "admin"]
            .filter((key) => key !== roleKey)
            .map((key) => `$refreshTokens.${key}`);

        const fallbackToken = remainingPortalPaths.reduceRight(
            (fallback, path) => ({ $ifNull: [path, fallback] }),
            "$$REMOVE"
        );

        // Clear the legacy token only if it still matches
        // the hash observed before this atomic update.
        updateFields.refreshToken = {
            $cond: [
                { $eq: ["$refreshToken", session.refreshToken] },
                fallbackToken,
                "$refreshToken",
            ],
        };
    }

    const updated = await SessionModel.findOneAndUpdate(
        filter,
        [{ $set: updateFields }],
        { new: true, updatePipeline: true }
    ).lean();

    if (!updated) return null;

    const hasRemainingPortalToken = [
        "user",
        "organizer",
        "admin",
    ].some((key) => Boolean(updated.refreshTokens?.[key]));

    // Delete only if every portal token and the legacy token
    // are still absent at the instant MongoDB executes the delete.
    if (!hasRemainingPortalToken && !updated.refreshToken) {
        const deleted = await SessionModel.findOneAndDelete({
            userId,
            "refreshTokens.user": { $in: [null] },
            "refreshTokens.organizer": { $in: [null] },
            "refreshTokens.admin": { $in: [null] },
            refreshToken: { $in: [null] },
        });

        return deleted || updated;
    }

    return updated;
};
export const deleteSessionByUserId = async (userId) => {
    const session = await SessionModel.findOneAndDelete({ userId });
    return session;
}