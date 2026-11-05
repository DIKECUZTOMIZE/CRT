import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiClient } = vi.hoisted(() => ({
    apiClient: {
        post: vi.fn(),
    },
}));

vi.mock("../../../app/config/axios.js", () => ({
    default: apiClient,
    API_ENDPOINTS: {
        login: "/api/auth/login",
        register: "/api/auth/register",
        organizerRegister: "/api/auth/organizer/register",
        requestPasswordReset: "/api/auth/password-reset/request",
        resetPasswordWithOtp: "/api/auth/password-reset/confirm",
        logout: "/api/auth/logout",
        organizerHandoff: "/api/auth/organizer-handoff",
        currentUser: "/api/auth/current-user",
    },
    normalizeError: (error) => error,
}));

import * as authApi from "./auth.api.js";

describe("auth API password reset", () => {
    beforeEach(() => {
        apiClient.post.mockReset();
        apiClient.post.mockResolvedValue({ data: { success: true } });
    });

    it("does not export a registered-email listing caller", () => {
        expect(authApi.getRegisteredEmails).toBeUndefined();
    });

    it("keeps password reset request and confirmation calls", async () => {
        const request = { email: "user@example.com" };
        const confirmation = {
            email: "user@example.com",
            otp: "123456",
            newPassword: "SecurePass@123",
        };

        await authApi.requestPasswordReset(request);
        await authApi.resetPasswordWithOtp(confirmation);

        expect(apiClient.post).toHaveBeenNthCalledWith(
            1,
            "/api/auth/password-reset/request",
            request,
        );
        expect(apiClient.post).toHaveBeenNthCalledWith(
            2,
            "/api/auth/password-reset/confirm",
            confirmation,
        );
    });
});
