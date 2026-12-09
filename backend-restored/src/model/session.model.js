import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

const sessionSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'users',
        required: true,
        index: true,
        unique: true,
    },
    refreshToken: {
        type: String,
        required: true
    },
    refreshTokens: {
        user: { type: String, default: undefined },
        organizer: { type: String, default: undefined },
        admin: { type: String, default: undefined },
    },
        sessionIds: {
        user: { type: String, default: undefined },
        organizer: { type: String, default: undefined },
        admin: { type: String, default: undefined },
    },
    expiresAt: {
        type: Date,
        default: () => new Date(Date.now() + SESSION_TTL_MS),
        expires: 0,
    }
}, {
    timestamps: true
})

sessionSchema.pre('save', async function () {
    const tokenPaths = [
        'refreshToken',
        'refreshTokens.user',
        'refreshTokens.organizer',
        'refreshTokens.admin',
    ];

    let tokenChanged = false;

    for (const path of tokenPaths) {
        if (!this.isModified(path)) continue;

        const token = this.get(path);
        if (typeof token === 'string' && token && !token.startsWith('$2')) {
            const salt = await bcrypt.genSalt(10);
            this.set(path, await bcrypt.hash(token, salt));
        }
        tokenChanged = true;
    }

    if (tokenChanged || !this.expiresAt || this.expiresAt <= new Date()) {
        this.expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    }
})

sessionSchema.methods.compareRefreshToken = async function (refreshToken) {
    return await bcrypt.compare(refreshToken, this.refreshToken);
}

sessionSchema.methods.comparePortalRefreshToken = async function (refreshToken, portalRole = 'USER') {
    const roleKey = String(portalRole).trim().toLowerCase();
    if (!['user', 'organizer', 'admin'].includes(roleKey)) return false;

    const storedToken = this.get(`refreshTokens.${roleKey}`);

    if (storedToken) {
        return bcrypt.compare(refreshToken, storedToken);
    }

    if (this.refreshToken) {
        return bcrypt.compare(refreshToken, this.refreshToken);
    }

    return false;
}

const SessionModel = mongoose.model('Session', sessionSchema);

export default SessionModel;