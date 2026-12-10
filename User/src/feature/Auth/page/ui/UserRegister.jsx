import { useState } from "react";
import { Link } from "react-router";

import { useAuthForm } from "../../hook/useAuthForm.jsx";
import AuthCloseButton from "../components/AuthCloseButton.jsx";
import PasswordField from "../components/PasswordField.jsx";

const passwordRequirementsMessage = "Password must be at least 12 characters with uppercase, lowercase, a number, and a special character.";

const UserRegister = ({ onClose }) => {
    const { error, isSubmitting, submit } = useAuthForm("user-register", "/profile");
    const [formData, setFormData] = useState({ username: "", email: "", password: "" });

    const updateField = (event) => {
        const { name, value } = event.target;
        setFormData((current) => ({ ...current, [name]: value }));
    };

    const handleSubmit = (event) => {
        event?.preventDefault?.();

        const payload = {
            username: formData.username.trim(),
            email: formData.email.trim().toLowerCase(),
            password: formData.password,
        };

        void submit(payload);
    };

    const handleSubmitClick = (event) => {
        const form = event?.currentTarget?.form;
        if (!form || typeof form.requestSubmit !== "function") {
            return;
        }

        event.preventDefault();
        form.requestSubmit();
    };

    return (
        <main className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top,_rgba(16,185,129,0.12),_transparent_38%),linear-gradient(135deg,#f0fdf4_0%,#ffffff_48%,#f8fafc_100%)] px-4 py-10">
            <div className="w-full max-w-5xl overflow-hidden rounded-[32px] border border-emerald-100 bg-white shadow-[0_24px_70px_rgba(15,23,42,0.10)]">
                <div className="grid lg:grid-cols-[1.1fr_0.9fr]">
                    <div className="hidden bg-gradient-to-br from-emerald-100 via-white to-emerald-50 p-10 lg:flex lg:flex-col lg:justify-between">
                        <div>
                            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.25em] text-emerald-700">
                                Join CRT
                            </div>
                            <h2 className="mt-8 text-4xl font-black leading-tight text-slate-900">Your next great experience starts here.</h2>
                            <p className="mt-4 max-w-md text-base text-slate-700">Create your profile, discover new events, and become part of an active community built around participation and creativity.</p>
                        </div>

                        <div className="space-y-4">
                            <div className="rounded-2xl border border-slate-200 bg-white/80 p-4 text-sm text-slate-700">
                                <div className="font-semibold text-emerald-700">Fast setup</div>
                                <div className="mt-2 text-slate-500">Set up your account in under a minute.</div>
                            </div>
                            <div className="rounded-2xl border border-slate-200 bg-white/80 p-4 text-sm text-slate-700">
                                <div className="font-semibold text-emerald-700">Live access</div>
                                <div className="mt-2 text-slate-500">Get instant access to events, updates, and opportunities.</div>
                            </div>
                        </div>
                    </div>

                    <form
                        onSubmit={handleSubmit}
                        className="relative space-y-5 bg-white p-6 sm:p-8 lg:p-10"
                    >
                        <AuthCloseButton onClose={onClose} />
                        <div>
                            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-emerald-700">Create account</p>
                            <h1 className="mt-3 text-3xl font-black text-slate-900">Join the community</h1>
                            <p className="mt-2 text-sm text-slate-500">Sign up to start exploring events and competitions.</p>
                        </div>

                        <label className="block text-sm font-medium text-slate-700">
                            Username
                            <input
                                name="username"
                                required
                                minLength={3}
                                maxLength={30}
                                value={formData.username}
                                onChange={updateField}
                                autoComplete="username"
                                placeholder="Enter your username"
                                className="mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-slate-800 placeholder:text-slate-500 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                            />
                        </label>

                        <label className="block text-sm font-medium text-slate-700">
                            Email
                            <input
                                name="email"
                                type="email"
                                required
                                value={formData.email}
                                onChange={updateField}
                                autoComplete="email"
                                placeholder="name@example.com"
                                className="mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-slate-800 placeholder:text-slate-500 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                            />
                        </label>

                        <PasswordField
                            label="Password"
                            name="password"
                            value={formData.password}
                            onChange={updateField}
                            minLength={12}
                            pattern="^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{12,128}$"
                            title={passwordRequirementsMessage}
                            autoComplete="new-password"
                            className="bg-white"
                        />

                        {error && <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
                        <button
                            type="submit"
                            onClick={handleSubmitClick}
                            disabled={isSubmitting}
                            className="h-12 w-full rounded-xl bg-gradient-to-r from-emerald-400 to-emerald-500 font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:opacity-60"
                        >
                            {isSubmitting ? "Creating account..." : "Create account"}
                        </button>
                        <p className="text-center text-sm text-slate-500">Already registered? <Link to="/login" className="font-semibold text-emerald-700 transition hover:text-emerald-700">Sign in</Link></p>
                    </form>
                </div>
            </div>
        </main>
    );
};

export default UserRegister;
