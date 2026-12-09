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
export const createSession = async ({ userId, refreshToken, portalRole = "USER" }) => {
    const roleKey = String(portalRole).trim().toLowerCase();
    if (!["user", "organizer", "admin"].includes(roleKey)) {
        throw new Error("Invalid session portal role");
    }

    const session = await SessionModel.create({
        userId,
        refreshToken,
        refreshTokens: { [roleKey]: refreshToken },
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
export const updateSessionByUserId = async (userId, { refreshToken, portalRole = "USER" }) => {
    const roleKey = String(portalRole).trim().toLowerCase();
    if (!["user", "organizer", "admin"].includes(roleKey)) {
        throw new Error("Invalid session portal role");
    }

    if (typeof refreshToken !== "string" || !refreshToken) {
        throw new Error("Refresh token is required");
    }

    // findOneAndUpdate does not execute save hooks, so hash explicitly.
    // Atomic field-level updates prevent concurrent portal logins/refreshes
    // from overwriting another portal's refresh token.
    const hashedRefreshToken = await hashRefreshToken(refreshToken);
    const setFields = {
        [`refreshTokens.${roleKey}`]: hashedRefreshToken,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    };

    // The legacy field remains the USER token when present. On first creation,
    // initialize it to the first portal token because the schema requires it.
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
        // Concurrent first logins can race on the unique userId index. Retry
        // the losing operation as an update so both portal slots are retained.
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

    const session = await SessionModel.findOne({ userId });
    if (!session) return null;

    session.set(`refreshTokens.${roleKey}`, undefined);

    if (session.refreshToken && refreshToken) {
        const legacyTokenMatches = await bcrypt.compare(
            refreshToken,
            session.refreshToken
        );

        if (legacyTokenMatches) {
            session.refreshToken = undefined;
        }
    }

    const remainingPortalToken = ["user", "organizer", "admin"]
        .map((key) => session.get(`refreshTokens.${key}`))
        .find(Boolean);

    // refreshToken is required by the legacy schema. If the matching legacy
    // token was removed but another portal remains, retain that portal's hash
    // in the legacy field rather than saving an invalid document.
    if (!session.refreshToken && remainingPortalToken) {
        session.refreshToken = remainingPortalToken;
    }

    if (!remainingPortalToken && !session.refreshToken) {
        return SessionModel.findOneAndDelete({ userId });
    }

    await session.save();
    return session;
};
export const deleteSessionByUserId = async (userId) => {
    const session = await SessionModel.findOneAndDelete({ userId });
    return session;
}